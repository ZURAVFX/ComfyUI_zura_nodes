import {deploymentReadiness} from './director_deployment.js';
import {creditPlan,localTimelineReason} from './director_cloud.js';

// Select the active render stage only. Never infer an unlisted checkpoint from a
// similar name, or substitute a local render for an unsupported credit request.
export function h3Packages(mode, c = {}) {
  if (c.comfyCredits) {
    if (mode === 'director'||mode === 'frames') return [];
    throw Error('Use Local for this H3 workflow.');
  }
  const ref = ['h3_reference_core'];
  const turbo = [...ref, 'h3_dmd_ref2va'];
  switch (mode) {
    case 'director':
      if (c.timedGuides === true) return ['h3_first_last'];
      break;
    case 'frames': return ['h3_first_last'];
    case 'viewport': {
      const guide = c.h3_viewport_guide ?? 'reference';
      if (!['reference','clay','depth'].includes(guide) ||
          !/^(take|preview)_(quality|fast)$/.test(c.h3_preset ?? 'take_quality')) break;
      const base = c.h3_preset?.endsWith('_fast') ? turbo : ref;
      return c.still || guide === 'reference' ? base : [...base,'h3_control'];
    }
    case 'camera':
      if (c.stage === 'still' && !c.provider) return ['h3_camera_still'];
      if (c.stage === 'video') return [...turbo,'h3_crossview'];
      break;
    case 'references':
      if (c.model === 'viggle') throw Error('Viggle needs a separate verified checkpoint. Do not install the default H3 model instead.');
      if (c.model !== 'ref2va') break;
      if (c.speedup === 'progressive') return ['fasth3_draft'];
      if (c.speedup === 'quality') return ref;
      if (c.speedup === 'turbo') return turbo;
      break;
    case 'extend_length':
      if (['h3_extend_turbo','h3_extend_quality'].includes(c.model)) return [c.model];
  }
  throw Error('Check the selected H3 recipe before installing models.');
}

// Only timed Director accepts the alternate VAE and unique nested loader names.
// Keep first/last, despite its identical file list, off this resolver profile.
function directorSetup(creative) {
  const ui = creative.mode === 'director' && creative.director;
  if(ui?.deploymentMode&&ui.sharedMode)return {id:'director_shared_'+ui.draft.engine,name:'Director · Shared timeline',
    packId:null,missingNodes:[],credits:true,shared:true,...deploymentReadiness(ui)};
  if(ui?.deploymentMode)return {id:'director_deployment_'+ui.draft.engine,name:'Director · Full timeline',
    packId:null,missingNodes:[],credits:true,deployment:true,...deploymentReadiness(ui)};
  if (ui?.draft?.engine !== 'h3'&&!(ui?.draft?.engine==='ltx'&&ui.creditMode)) return null;
  const result = {id:ui.creditMode?(ui.draft.engine==='ltx'?'director_ltx_credits':'director_credits'):'h3_director_local',
    name:ui.creditMode?'Director · Comfy Credits':'Director · Local',credits:!!ui.creditMode,
    packId:null, missingNodes:[], state:'unverified', reason:'Checking Director setup.'};
  if (ui.loadingModels) return result;
  try {
    const localReason=ui.creditMode&&localTimelineReason(ui.draft);
    if(localReason)return {...result,state:'missing',label:'Full timeline required',reason:localReason+' Choose Shared timeline in the cloud menu.'};
    if (ui.creditMode && ui.creditSession !== true) {
      if (ui.creditSession === false || ui.creditError)
        return {...result,state:'missing',signIn:true,label:ui.creditError?'Check sign-in':'Sign in to Comfy',
          reason:ui.creditError || 'Sign in to Comfy from the account menu in ComfyUI, then return here and check again. No local model download is needed.'};
      return {...result,reason:'Checking your Comfy sign-in…'};
    }
    const c = ui.config();
    if (ui.creditMode) {
      const plan = creditPlan(c,ui.modelInfo,ui.$('cloud-size').value);
      return {...result,state:'ready',reason:plan.summary+'. Uses your Comfy sign-in. No local models needed.'};
    }
    result.packId = h3Packages('director',c)[0];
    const check = ui.availability;
    if (!check || !ui.modelInfo) return {...result,reason:check?.error || 'Refresh Director setup.'};
    result.missingNodes = check.missingNodes || [];
    if (check.wrongOwners?.length) {
      const {node,loaded,expected}=check.wrongOwners[0];
      return {...result,label:'Check extension',reason:node+' loaded from '+loaded+'. Enable '+expected+' and restart ComfyUI.'};
    }
    if (check.error) return {...result,reason:check.error};
    return {...result,state:check.ready===true && !result.missingNodes.length?'ready':'missing',
      reason:check.ready ? check.variantLabel || 'Director is ready.' : check.missing.join('; ')};
  } catch (error) {return {...result,reason:error.message};}
}



export function viewportRequirements(status, c, union) {
  const route = union ? 'h3_viewport_union' : 'h3_viewport';
  const quality = ['take_quality','preview_quality'].includes(c.h3_preset);
  const files = status?.model_files?.[route]?.filter(file=>!quality || file.filename !== 'minimax_h3_dmd_ref2va_8step_turbo_pruned.safetensors');
  const nodes = status?.['missing_'+route+'_nodes']?.filter(node=>!quality || node !== 'LoraLoaderModelOnly');
  const ready = quality && files?.length === (union ? 5 : 4) && nodes
    ? !nodes.length && files.every(file=>file.ready === true) : status?.engine_ready?.[route];
  return {ready,model_files:files,missing_nodes:nodes};
}

function setup(name,packId,packIds,check,refresh) {
  const missing = check?.missing || [];
  const ready = check?.ready === true && !check.error;
  return {id:packId,name,packId,packIds,ready,refresh,
    missingNodes:check?.missing_nodes || missing.filter(value=>!value.endsWith('.safetensors')),
    state:ready?'ready':check && !check.error?'missing':'unverified',
    reason:ready?'Ready':check?.error || missing.join('; ') || 'Check setup.'};
}
export function getH3Setup(creative) {
  const {mode,studio,frames,referencesVideo:ref,extendLength:ext} = creative;
  if(mode === 'director'){
    const out = directorSetup(creative);
    return out && {...out,ready:out.state==='ready',packIds:out.packId?[out.packId]:[],
      refresh:()=>(out.deployment||out.shared)?creative.director.checkDeployment():out.credits ? creative.director.checkCreditSession() : creative.director.loadModels()};
  }
  if(mode==='frames' && frames?.creditMode){
    // Check the hosted route before either engine's local model installer.
    // During a model switch the previous recipe may still have a ready pack.
    const engine=frames.recipe()?.id;
    const result={id:'frames_credits_'+engine,credits:true,packId:null,packIds:[],missingNodes:[],
      name:'First and last frame · '+(engine==='ltx'?'LTX 2.5':engine==='h3'?'MiniMax H3':'Video')+' · Comfy Credits',
      refresh:()=>frames.checkCreditSession()};
    if(!['h3','ltx'].includes(engine))return {...result,state:'missing',label:'Use Local',
      reason:'This model has no hosted first and last frame workflow. Switch to Local.'};
    try{
      const status=frames.creditStatus();
      const signIn=status.signIn===true||status.state==='missing'&&/^Sign in to Comfy/i.test(status.reason);
      if(signIn)return {...result,state:'missing',signIn:true,label:'Sign in to Comfy',
        reason:status.reason||'Sign in to ComfyUI and check the connection again.'};
      if(status.state==='ready' && frames.creditSession!==true)
        return {...result,state:'unverified',reason:'Checking your Comfy sign-in…'};
      return {...result,state:status.state,ready:status.state==='ready',label:status.state==='ready'?null:status.label,
        reason:status.reason||'Check the selected frames and shot settings.'};
    }catch{
      return {...result,state:'unverified',label:'Check connection',reason:'Could not check Comfy Credits. Reconnect to ComfyUI and try again.'};
    }
  }
  if(mode === 'frames' && frames?.recipe().id === 'h3')
    return setup('First and last frame','h3_frames',h3Packages(mode),frames.modelError?null:frames.availability,()=>frames.refreshSetup());
  if(mode === 'references' && ref) {
    const config = {model:ref.$('model').value,speedup:ref.$('speedup').value};
    if(config.model!=='ref2va' || !['turbo','quality','progressive'].includes(config.speedup))return null;
    const ids = h3Packages(mode,config);
    return setup('Reference video',ids.length===1?ids[0]:'h3_reference_fast',ids,ref.modelError?null:ref.availability,()=>ref.loadModels());
  }
  if(mode === 'extend_length' && ['h3_extend_turbo','h3_extend_quality'].includes(ext?.model))
    return setup('Extend length',ext.model,h3Packages(mode,ext),ext.availability,()=>ext.checkModels());
  if(mode !== 'video') return null;
  if(studio?.config?.workflow_mode==='viewport' && studio.cloudViewport?.()){
    const result={id:'viewport_credits',name:'Viewport · Comfy Credits',credits:true,
      packId:null,packIds:[],missingNodes:[],refresh:()=>studio.checkViewportCredits()};
    try {
      const status=studio.viewportCreditStatus();
      return {...result,state:status.state,reason:status.reason,ready:status.state==='ready',
        signIn:status.state==='missing' && /^Sign in to Comfy/i.test(status.reason)};
    } catch {
      return {...result,state:'unverified',reason:'Could not verify Comfy Credits. Check your ComfyUI connection and try again.'};
    }
  }
  if(studio?.config?.engine !== 'h3') return null;
  const c = studio.config, status = studio.modelStatus;
  const refresh = async()=>{studio.modelStatus=await studio.request('/status');studio.syncForm();studio.render();};
  const opening = !studio.project?.opening_input && studio.lookMode!=='ready';
  if(c.workflow_mode==='camera') {
    if(opening && studio.openingModelStatus()?.provider)return null;
    const stage = opening?'still':'video';
    return setup('Camera / '+stage,'h3_camera_'+stage,h3Packages('camera',{stage}),status?.h3_camera?.[stage],refresh);
  }
  if(c.workflow_mode!=='viewport' || c.delivery_mode==='enhanced1080' || (opening && !studio.directViewport()))return null;
  const union=studio.usesViewportUnion(), fast=c.h3_preset?.endsWith('_fast');
  if(!['reference','depth','clay'].includes(c.h3_viewport_guide??'reference') || !/^(take|preview)_(quality|fast)$/.test(c.h3_preset??'take_quality')) return null;
  const ids=h3Packages('viewport',{...c,still:!!studio.viewportStillAsset()});
  const id=union?(fast?'h3_viewport_union_fast':'h3_viewport_union_quality'):(fast?'h3_reference_fast':'h3_reference_core');
  return setup(union?'Viewport / Follow camera':'Viewport / Flexible camera',id,ids,
    status && viewportRequirements(status,c,union),refresh);
}
