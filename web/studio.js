import { app } from '../../scripts/app.js';
import { api } from '../../scripts/api.js';
import {coreProfile,coreStorage} from './studio_core_profile.js';
import {normalStudioStorage} from './studio_storage.js';
import {mountStudio} from './studio_core.js';
import {installStudioStyles,createComfyGraphHost} from './studio_host_adapters.js';
import {takeStudioLaunch,createStudioSession,studioLaunchStorage,StudioAEBridge} from './studio_comfylink.js';
import {installDesktopHandoff} from './studio_desktop_handoff.js';
import {navigateStudioMode} from './studio_mode_adapters.js';
import {tidyArtistGraph,trimStageSignals,installArtistLinkRendering} from './artist_graph.js';
import {attachWanGraphControls} from './wan_graph.js';

const ROOT='/zura/studio';
async function request(path,body,method='POST'){
  const response=await api.fetchApi(ROOT+path,body===undefined?{}:{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  let data;
  try{data=await response.json();}catch{throw new Error('ComfyUI is restarting. Wait a moment, then reopen Zura Studio.');}
  if(!response.ok)throw new Error(data.error||'This action could not complete. Try again when ComfyUI is ready.');
  return data;
}
async function tidyWanStage(app,graph,stage){await import('./vendor/elk.bundled.js');return tidyArtistGraph(app,graph,stage,window.ELK);}
const comfyHost={kind:'comfy',api,...(coreProfile()?{storage:coreStorage(normalStudioStorage())}:{}),graph:createComfyGraphHost(app,{request,tidy:tidyWanStage,attach:attachWanGraphControls})};

let registeredStudio;

export function corePreviewURL(href) {
  const url = new URL(href);
  url.searchParams.set('zura','1');
  return url;
}

function launchCorePreview() {
  const studio = registeredStudio, creative = studio?.creative;
  if (coreProfile()) {
    document.getElementById('zura-core-back')?.click();
    return;
  }
  if (studio?.aeSession) { alert('Finish the active After Effects handoff first.'); return; }
  if (studio?.busy || studio?.project?.phase==='working' || creative?.job || creative?.submitting ||
      creative?.pendingSubmission || creative?.director?.busy?.() || creative?.plate?.jobBusy?.()) {
    alert('Let the current Studio job finish before opening Core preview.');
    return;
  }
  const workflows = app.extensionManager?.workflow;
  // Both guards leave the current Desktop session untouched. Users must
  // save open workflows; this button never saves, resets or installs anything.
  const modified = workflows?.activeWorkflow?.isModified || workflows?.openWorkflows?.some(item=>item.isModified);
  const message = modified
    ? 'Core preview reloads this window. Unsaved workflow changes could be lost. Choose Cancel to save first, or OK to open Core preview without saving.'
    : 'Open Core preview in this ComfyUI window? This reloads the interface.';
  if (!confirm(message)) return;
  location.assign(corePreviewURL(location.href).href);
}

function initialStudio(aeSession){return !aeSession&&registeredStudio&&!registeredStudio.aeSession?registeredStudio:mountStudio({host:comfyHost,session:aeSession,storage:aeSession?studioLaunchStorage(aeSession):undefined});}
export async function openZuraStudio(workspace){
  if(!registeredStudio){registeredStudio=mountStudio({host:comfyHost});registeredStudio.container.querySelector(".gs-zura-mark").src=new URL("./assets/zura-logo.png",import.meta.url).href;}
  const studio=registeredStudio;
  if(!studio.container.isConnected)await studio.open();
  else studio.returnFromGraph();
  if(workspace)await navigateStudioMode(studio.creative,workspace);
  return studio;
}


// Core uses the original image workspace and original draft, not a copy with
// missing controls. Only one native Studio is mounted at a time.
export async function openZuraFluxWorkspace(onReturn){
  const previous=registeredStudio;
  if(previous?.aeSession || previous?.container.isConnected)throw Error('Close the active Studio workspace before opening Flux.');
  const host={...comfyHost,storage:normalStudioStorage()};
  const studio=mountStudio({host});
  registeredStudio=studio;
  studio.container.querySelector('.gs-zura-mark').src=new URL('./assets/zura-logo.png',import.meta.url).href;
  studio.onClosed=()=>{if(registeredStudio===studio)registeredStudio=previous;onReturn?.();};
  const button=document.createElement('button');
  button.type='button';
  button.className='gs-quiet';
  button.dataset.coreMenu='true';
  button.textContent='Back to Core modes';
  button.onclick=()=>studio.close();
  studio.container.querySelector('.gs-top-actions').prepend(button);
  try{
    const creative=studio.creative;
    creative.show('image');
    await studio.open();
    await creative.loadModels();
    const select=creative.$('model');
    const desired=creative.imageOperation==='edit'?'flux3edit':'flux3';
    const preserving=select.value===desired||select.value===desired+'bf16';
    if(!preserving&&!creative.job&&!creative.pendingSubmission&&!creative.submitting&&
      !creative.uploading&&!creative.imageLayers?.busy&&creative.models.some(model=>model.id===desired)){
      select.value=desired;
      creative.render();creative.renderImageLoras();
      // Do not write over a draft merely by opening a mode.
    }
    return studio;
  }catch(error){studio.close();throw error;}
}


const coreVideoRoutes=Object.freeze({
  viewport_h3:{workflow:'viewport',accept:c=>c?.workflow_mode==='viewport'&&c.engine==='h3'},
  relight_wan21:{workflow:'relight',accept:c=>c?.workflow_mode==='relight'&&(!c.relight_engine||c.relight_engine==='wan21')},
});
export async function openZuraFullVideo(route,onReturn){
  if(!Object.hasOwn(coreVideoRoutes,route))throw Error('Unknown Core workflow.');
  const spec=coreVideoRoutes[route],previous=registeredStudio;
  if(previous?.aeSession||previous?.container.isConnected)throw Error('Close the active Studio workspace first.');
  const classic=normalStudioStorage(),backing=coreStorage(classic);
  const storage={getItem:key=>backing.getItem(route+':'+key),setItem:(key,value)=>backing.setItem(route+':'+key,value),
    removeItem:key=>backing.removeItem(route+':'+key)};
  const studio=mountStudio({host:{...comfyHost,storage},storage});
  registeredStudio=studio;
  const nativeLoad=studio.loadProject.bind(studio);
  studio.loadProject=async id=>{
    const saved=await studio.request('/projects/'+encodeURIComponent(id)).catch(()=>null);
    if(!spec.accept(saved?.config)||saved?.phase==='working'||saved?.cloud_job||saved?.config?.runner==='cloud'){
      studio.message('Choose an idle local project from this workflow. Other projects remain in classic Studio.',true);
      return;
    }
    await nativeLoad(id);
    studio.viewportCloud=false;
    if(/gemini|openai/i.test(studio.config.opening_model||''))studio.config.opening_model='flux3';
    studio.syncForm();studio.render();
  };
  const change=studio.changeOpeningModel.bind(studio);
  studio.changeOpeningModel=choice=>{
    if(/gemini|openai/i.test(choice)){studio.message('This Core workflow uses a local lighting/look model or an uploaded finished frame.',true);return;}
    return change(choice);
  };
  if(typeof studio.cloudViewport==='function')studio.cloudViewport=()=>false;
  const button=document.createElement('button');
  button.type='button';button.className='gs-quiet';button.dataset.coreMenu='true';button.textContent='Back to Core modes';
  button.onclick=()=>{if(studio.busy){studio.message('Finish the current step before returning to Core.',true);return;}studio.close();};
  studio.container.querySelector('.gs-top-actions').prepend(button);
  studio.container.querySelector('.gs-zura-mark').src=new URL('./assets/zura-logo.png',import.meta.url).href;
  studio.onClosed=()=>{if(registeredStudio===studio)registeredStudio=previous;onReturn?.();};
  try{
    studio.config.workflow_mode=spec.workflow;
    studio.selectWorkflow();
    studio.viewportCloud=false;
    studio.config.opening_model='flux3';
    studio.creative.show('video');
    const fromClassic=classic.getItem('genj-studio-project');
    if(!storage.getItem('genj-studio-project')&&fromClassic&&!storage.getItem('classic-import-checked')){
      const saved=await studio.request('/projects/'+encodeURIComponent(fromClassic)).catch(()=>null);
      if(spec.accept(saved?.config)&&saved.phase!=='working'&&!saved.cloud_job&&saved.config.runner!=='cloud')
        storage.setItem('genj-studio-project',fromClassic);
      storage.setItem('classic-import-checked','1');
    }
    await studio.open();
    return studio;
  }catch(error){studio.close();throw error;}
}

async function openDesktopAESession(credential,{isCurrent=()=>true}={}){
  let previous=registeredStudio;
  const session=await createStudioSession(api,credential);if(session.error)return false;
  const releaseNew=()=>api.fetchApi('/zura/comfylink/v1/studio/sessions/'+encodeURIComponent(session.id)+'/leave',{method:'POST',headers:{'Content-Type':'application/json','X-ComfyLink-Studio-Session':session.capability},body:'{}'}).catch(()=>{});
  if(!isCurrent()){await releaseNew();return false;}
  if(previous?.aeSession){
    await previous.aeBridge?.cancelAndLeave();previous=registeredStudio;
    if(!isCurrent()){await releaseNew();return false;}
  }
  previous?.returnFromGraph?.();
  const wasOpen=!!previous?.container.isConnected,parent=previous?.container.parentNode,next=previous?.container.nextSibling;
  if(wasOpen){previous.container.querySelectorAll('video,audio').forEach(media=>media.pause());previous.container.remove();}
  const studio=mountStudio({host:comfyHost,session,storage:studioLaunchStorage(session)});registeredStudio=studio;
  studio.onClosed=()=>{
    if(registeredStudio&&registeredStudio!==studio)return;
    registeredStudio=previous||null;
    if(wasOpen&&parent){parent.insertBefore(previous.container,next?.parentNode===parent?next:null);document.documentElement.classList.add('genj-open');previous.creative?.show?.('home');}
    else void openZuraStudio('home');
  };
  studio.creative.show(workspaceForAERange(session));studio.aeBridge=new StudioAEBridge(studio,api,session,()=>studio.close());
  studio.container.querySelector('.gs-zura-mark').src=new URL('./assets/zura-logo.png',import.meta.url).href;
  try{
    let immediateError=null;const opening=studio.open().catch(error=>{immediateError=error;studio.aeBridge?.message('Studio could not finish opening. Leave AE mode to return.');});
    await Promise.resolve();if(immediateError||!studio.container.isConnected||!isCurrent())throw immediateError||Error('Desktop handoff ended');
    void opening;return true;
  }catch(error){studio.close();return false;}
}

function workspaceForAERange(session){
  const range=session.context?.range;
  return ['workarea','layer'].includes(range?.mode||range)?'video':'home';
}

app.registerExtension({
  name:"Zura.Artist.Studio",
  commands:[{id:"zura.studio.open",label:"Open Zura Studio",function:()=>openZuraStudio()}],
  menuCommands:[{path:["Zura"],commands:["zura.studio.open"]}],
  afterConfigureGraph(missingNodeTypes,configuredApp){
    installArtistLinkRendering(configuredApp||app);
    attachWanGraphControls(configuredApp||app,{request,tidy:tidyWanStage});
  },
  beforeRegisterNodeDef(nodeType,nodeData){
    if(nodeData.name!=="ZuraStudioSignals")return;
    for(const hook of ["onConfigure","onGraphConfigured"]){
      const previous=nodeType.prototype[hook];
      nodeType.prototype[hook]=function(...args){const result=previous?.apply(this,args);trimStageSignals(this);return result;};
    }
  },
  async setup(){
    installArtistLinkRendering(app);
    installStudioStyles();
    const aeSession=await takeStudioLaunch(api);
    installDesktopHandoff(api,openDesktopAESession);
    // The pilot owns its own lightweight image UI; legacy video is mounted on demand.
    if(!aeSession && coreProfile())return;
    const studio=initialStudio(aeSession);
    registeredStudio=studio;
    if(aeSession)studio.creative.show(workspaceForAERange(aeSession));
    if(aeSession){
      studio.onClosed=()=>{if(registeredStudio===studio){registeredStudio=null;void openZuraStudio('home');}};
      studio.aeBridge=new StudioAEBridge(studio,api,aeSession,()=>studio.close());
    }
    studio.container.querySelector(".gs-zura-mark").src=new URL("./assets/zura-logo.png",import.meta.url).href;
    const studioQuery=new URLSearchParams(location.search);
    attachWanGraphControls(app,{request,tidy:tidyWanStage});
    if(aeSession || ["1","core"].includes(studioQuery.get("zura")) || studioQuery.get("genj")==="1" || studioQuery.get("paintout")==="1")await openZuraStudio(studioQuery.get("paintout")==="1"?'paintout':studioQuery.get("workspace")||undefined);
  },
});
