import {switchLightSetup} from './studio_setup_finish.js';

export async function confirmSwitchLight(root,registry=globalThis.LiteGraph?.registered_node_types){
  const missing=switchLightSetup(registry||{}).missingNodes;
  if(!missing.length)return true;
  const packs=[];
  if(missing.includes('NormalCrafterNode'))packs.push('ComfyUI-NormalCrafterWrapper');
  if(missing.some(name=>name.startsWith('VHS_')))packs.push('ComfyUI-VideoHelperSuite');
  const detail=registry?'Missing from this ComfyUI session':'Could not verify the required extensions';
  const message=detail+' · '+packs.join(' and ')+'.';
  const hint='You can inspect the graph in a separate tab. The normals pass needs these extensions and the NormalCrafter weights. Depth and roto stay bypassed.';
  const doc=root?.ownerDocument;
  if(!doc?.createElement||root.id!=='genj-studio')
    return globalThis.confirm([message,hint,'Open for inspection?'].join('\n\n'));
  const dialog=doc.createElement('dialog');
  dialog.className='zh3-confirm zh3-local-required';
  dialog.setAttribute('aria-label','SwitchLight setup');
  for(const [tag,text] of [['strong','SwitchLight · ComfyUI graph'],['h2','Check setup before running'],
    ['p',message],['p',hint],['small','Opening the graph does not install models or start a render.']]){
    const el=doc.createElement(tag);
    el.textContent=text;
    dialog.append(el);
  }
  const actions=doc.createElement('div');
  for(const [value,text] of [['cancel','Stay in Studio'],['inspect','Open for inspection']]){
    const button=doc.createElement('button');
    button.type='button';button.textContent=text;button.onclick=()=>dialog.close(value);
    actions.append(button);
  }
  dialog.append(actions);
  root.append(dialog);
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{
      dialog.remove();resolve(dialog.returnValue==='inspect');
    },{once:true});
    dialog.showModal();
  });
}

// VHS attempts to decode any connected audio port even for a silent source.
export function silentSwitchLightTemplate(graph){
  const ids=new Set(graph.links.filter(([,from,slot,,,type])=>from===11&&slot===2&&type==='AUDIO').map(link=>link[0]));
  graph.links=graph.links.filter(link=>!ids.has(link[0]));
  for(const node of graph.nodes){
    for(const input of node.inputs||[])if(ids.has(input.link))input.link=null;
    if(node.id===11)node.outputs[2].links=[];
  }
  return graph;
}

export async function openSwitchLightGraph(app,studio,silent=false){
  if(studio.aeSession)throw Error('Open SwitchLight in standalone ComfyUI, not in an After Effects handoff.');
  const service=app?.extensionManager?.workflow,original=service?.activeWorkflow;
  if(!original?.path||!service?.openWorkflows?.some(item=>item.path===original.path)||typeof app.handleFile!=='function')
    throw Error('Open a ComfyUI workflow tab first. SwitchLight will not replace an untracked graph.');
  if(!await confirmSwitchLight(studio.container))return;
  const result=await fetch(new URL('./assets/switchlight-passes-template.json',import.meta.url),{credentials:'same-origin',redirect:'error'});
  if(!result.ok)throw Error('The SwitchLight graph file is missing.');
  const template=silent?JSON.stringify(silentSwitchLightTemplate(await result.json())):await result.blob();
  if(service.activeWorkflow?.path!==original.path)throw Error('The active workflow changed. Open SwitchLight again from the current tab.');
  await app.handleFile(new File([template],'SwitchLight passes '+crypto.randomUUID().slice(0,8)+'.json',{type:'application/json'}));
  for(let i=0;i<50&&service.activeWorkflow?.path===original.path;i++)await new Promise(resolve=>setTimeout(resolve,20));
  if(!service.openWorkflows.some(item=>item.path===original.path)||!service.activeWorkflow?.path||service.activeWorkflow.path===original.path)
    throw Error('ComfyUI did not confirm a separate SwitchLight tab.');
  studio.showComfyGraph();
}
