import {isDeploymentJob,isSharedJob,sharedQuality} from './director_deployment.js';
import {verifyCloudWorkflow} from './studio_cloud_build.js';
import {studioRouteId,studioRenderRoute,STUDIO_RENDER_ROUTES} from './studio_render_routes.js';
import {buildRippleStudioGraph} from './studio_ripple_recipes.js';

const submissions=new WeakMap();
const preparedProjects=new WeakMap();
const graphEntry=graph=>graph&&Object.values(graph).some(node=>node?.class_type)?graph:null;
const mediaKey=media=>typeof media==='string'?media:media?.id||media?.path||media?.file||media?.filename||'';
const graphStorage=ui=>ui.storage||ui.w?.storage||ui.owner?.storage;
const storageKey=(ui,kind)=>'zura-graph-receipt-v1:'+kind+(ui.w?.page?.classList.contains('zwm-page')?':watermark':'');

// Director owns a shot timeline, not the single source used by other modes.
// Only rendering inputs matter. Seeking and refreshing preview URLs do not
// invalidate receipts. This local cache key never stores a second copy of
// prompts or paths, and old unscoped receipts cannot match a different shot.
function directorScope(d){
  const clips=(d.clips||[]).map(clip=>{
    const a=clip.asset||{};
    const path=typeof a==='string'?a:a.file||a.path||[a.subfolder,a.filename||a.name].filter(Boolean).join('/');
    return [clip.kind,clip.startFrame,clip.endFrame,clip.trimStart??0,!!clip.useOriginal,
      clip.strength??1,clip.text||'',!!clip.isEndFrame,String(path).replaceAll('\\','/'),
      a.type,a.width,a.height,a.sha256||a.source_sha256];
  }).sort((a,b)=>a[1]-b[1]||(a[0]<b[0]?-1:a[0]>b[0]?1:0));
  const key=JSON.stringify([d.engine,d.fps,d.frames,d.sizePreset,d.width,d.height,d.megapixels,
    d.sourceSize,d.steps,d.seed,d.random,d.prompt?.trim(),clips]);
  return 'director:v2:'+fingerprint(key);
}

// Compact, deterministic local cache fingerprint. No prompts or paths are
// copied into the local receipt. This is not a security check.
function fingerprint(key){
  let hash=0xcbf29ce484222325n;
  for(let i=0;i<key.length;i++)hash=BigInt.asUintN(64,(hash^BigInt(key.charCodeAt(i)))*0x100000001b3n);
  return hash.toString(16);
}

// The selected take and the draft may share a source but differ in every
// other input. A new layer also replaces Image 1 with its conditioning PNG.
// Compare against the UI we expect after that handoff, not the raw layer.
export function imageGraphScope(config,stack){
  const area=config.edit_area,refs=[...(config.references||[])];
  const path=ref=>String(ref?.file||[ref?.subfolder,ref?.filename].filter(Boolean).join('/')).replaceAll('\\','/');
  const input=stack?.conditioningInput;
  if(input)refs[0]={...input,width:stack.width,height:stack.height};
  const key=JSON.stringify([
    config.image_intent||'standard',config.operation,config.ripple_guide,config.outpaint_guide,
    !!config.editMainMissing,config.model,config.prompt,config.shape,config.width,config.height,
    config.processingResolution,config.deliveryResolution,config.sourceMegapixels,
    !!config.random,config.random?null:config.seed,config.openAIQuality,config.openAIBackground,
    refs.map(ref=>[path(ref),ref?.width,ref?.height,ref?.type||'input']),
    (config.loras||[]).map(l=>[l.name,l.strength,l.confirm_unknown]),
    area&&[!!area.enabled,input?path(input):area.source_key,path(area.mask),path(area.guide),area.context,area.feather]
  ]);
  return 'image:v2:'+fingerprint(key);
}

export function studioGraphScope(ui,kind){
  if(kind==='director'&&ui.draft){
    const scope=directorScope(ui.draft);
    // Keep existing local receipts valid. The same timeline on Credits is a
    // distinct paid graph and must never reuse a local history entry.
    if(ui.sharedMode||isSharedJob(ui.job)){
      const {precision,speed}=sharedQuality(ui);
      return scope+':shared:'+precision+':'+speed;
    }
    if(ui.deploymentMode||isDeploymentJob(ui.job))return scope+':deployment';
    // The LTX size field contains both the hosted tier and resolution.
    return ui.creditMode?scope+':credits:'+ui.$?.('cloud-size')?.value:scope+(ui.draft.engine==='h3'&&ui.localH3Steps?':steps:'+ui.localH3Steps:'');
  }
  if(kind==='first_last'){
    // Discard any previous route's receipt when the shot, model, endpoints or
    // hosted tier change. A local workflow must never stand in for a paid graph.
    const config=ui.creditMode?ui.creditConfig:ui.config;
    const c=(typeof config==='function'?config.call(ui):config)||{};
    const endpoint=a=>[mediaKey(a),a?.subfolder,a?.width,a?.height,a?.type,a?.sha256];
    return (ui.sharedMode?'frames:shared:':'frames:v2:')+fingerprint(JSON.stringify([!!ui.creditMode,c.engine,c.cloudResolution,c.fps,c.frames,
      c.width,c.height,c.outputWidth,c.outputHeight,c.sizePreset,c.sourceSize,c.megapixels,c.hdrOutput,c.exr_storage,
      c.audioEnabled,c.steps,c.fast,c.twoStage,c.seed,c.random,c.prompt,endpoint(c.first),endpoint(c.last),
      endpoint(c.audio),c.custom_loras,c.wan_high_loras,c.wan_low_loras]));
  }
  if(['alpha','face_fix','passes','interpolation'].includes(kind)&&typeof ui.config==='function'){
    // These workspaces expose only render inputs in config(). Keep preview
    // state out of the key and never persist a second copy of media paths.
    return kind+':v2:'+fingerprint(JSON.stringify([!!ui.creditMode,ui.config()]));
  }
  if(kind==='audio'){
    const file=ui.$('file').files?.[0];
    return JSON.stringify([kind,!!ui.cloud,file?.name,file?.size,file?.lastModified,String(ui.graphOverlap??ui.$('overlap')?.value??'')]);
  }
  if(kind==='switch_x')return JSON.stringify([kind,ui.config?.method,...(ui.config?.steps?[ui.config.steps]:[]),ui.config?.source,ui.config?.matte,
    ...(ui.environment?[ui.config.mainMegapixels,...(ui.config.mainRatio==='source'?['source']:[]),ui.config.stabiliseFraming,ui.config.subjectDetail,ui.config.detailMegapixels,ui.config.faceGuide,
      ui.config.poseGuide,ui.result?.wide?.master?.filename,ui.result?.dialogue]:[])]);
  if(kind==='project')return ui.cloudViewport?.()?'project:viewport:credits':JSON.stringify([kind,mediaKey(ui.source),ui.$('graph-stage')?.value,...(ui.config?.h3_steps?[ui.config.h3_steps]:[])]);
  if(kind==='image'){
    const config=typeof ui.config==='function'?ui.config():{
      image_intent:ui.imageIntent,operation:ui.imageOperation,references:ui.references,
      ripple_guide:ui.rippleImage?.request?.id,outpaint_guide:ui.outpaintGuide?.request?.id,
    };
    return (ui.sharedImage?.active?'shared:':'')+imageGraphScope(config)+(ui.imageArea?.dirty?':painting:'+ui.imageArea.revision:'');
  }
  if(kind==='hdr'){
    const kind=ui.$('source-kind').value,asset=ui.getSource();
    return JSON.stringify(['hdr',kind,kind==='own'?mediaKey(ui.ownAsset):kind==='sequence'?mediaKey(ui.sequenceAsset):kind==='output'?mediaKey(ui.outputRef):mediaKey(asset)||asset?.projectId]);
  }
  if(kind==='frame'||kind==='mask'){
    return JSON.stringify([kind,ui.w.state.source,ui.w.plate?.action,kind==='frame'?ui.selected()?.frame:ui.activeMaskId?.()]);
  }
  const from=ui.sourceInfo||ui.source||ui.ownAsset||ui.sequenceAsset||ui.getSource?.();
  const quality=ui.extension?.steps??ui.state?.plateH3Steps??ui.state?.h3Steps??ui.state?.steps??ui.h3Quality?.value;
  return JSON.stringify([kind,...(quality?[quality]:[]),mediaKey(from)||mediaKey(ui.state?.source)||mediaKey(ui.outputRef),ui.plate?.action]);
}

export function rememberStudioGraph(ui,kind,graph,id,identity=studioGraphScope(ui,kind)){
  if(!graphEntry(graph)||!id)return;
  const stages=submissions.get(ui)||new Map();
  stages.set(kind,{id,graph,identity});submissions.set(ui,stages);
  try{graphStorage(ui)?.setItem(storageKey(ui,kind),JSON.stringify({id,identity}));}catch{}
}

export function studioGraphReceipt(ui,kind,identity=studioGraphScope(ui,kind)){
  let receipt=submissions.get(ui)?.get(kind);
  if(!receipt)try{receipt=JSON.parse(graphStorage(ui)?.getItem(storageKey(ui,kind))||'null');}catch{}
  return receipt?.identity===identity?receipt:null;
}

export async function readStudioPrompt(api,id){
  if(typeof id!=='string'||!id)return null;
  const read=async path=>{
    const response=await api.fetchApi(path);
    if(!response.ok)return {};
    return response.json();
  };
  const entry=await read('/history/'+encodeURIComponent(id));
  if(entry[id]?.prompt?.[1]===id)return graphEntry(entry[id].prompt[2]);
  const queue=await read('/queue');
  const active=[...(queue.queue_running||[]),...(queue.queue_pending||[])].find(row=>row[1]===id);
  return graphEntry(active?.[2]);
}

function activeTarget(owner){
  const studio=owner.studio,shared=owner.outputSettings?.delivery;
  const delivery=shared?.activeMode===owner.mode&&shared.delivery?.busy?shared.delivery:null;
  const main=owner.mode==='video'?owner.videoComposer?.ltxOutput?.delivery:null;
  const native=owner.mode==='frames'?owner.frames?.hdrOutput:owner.mode==='outpaint'?owner.outpaint?.hdrDelivery:null;
  const hdr=delivery||(main?.busy&&main.take?.projectId===studio.project?.id?main:null)||(native?.busy?native:null);
  if(hdr)return {workspace:hdr,kind:'hdr_delivery',title:'HDR conversion',id:hdr.activePrompt,managed:true,
    draft:()=>{throw Error('The next HDR graph will be available once it reaches the queue.');}};
  switch(owner.mode){
    case 'image':{
      const take=owner.items?.[owner.selectedImage],request=owner.rippleImage?.request?.id,guide=owner.outpaintGuide?.request?.id;
      const reviewing=take?.studio_prompt_id&&!take.image_layer_error&&!owner.imageArea?.editing&&!owner.editInputs?.showSource
        &&(take.studio_view_scope||imageGraphScope(take))===studioGraphScope(owner,'image');
      return {workspace:owner,kind:'image',title:request?'Frame edit':guide?'Frame extension guide':'Image',id:owner.job?.id||(reviewing?take.studio_prompt_id:null)};
    }
    case 'audio':{
      const w=owner.audio;
      return {workspace:w,kind:'audio',title:'Separate stems',id:w?.job?.id||(!w?.pendingSubmission&&!w?.submitting&&!w?.$('file').files?.length?w?.resultPromptId:null)};
    }
    case 'director':return {workspace:owner.director,kind:'director',title:'Director'};
    case 'paint_vfx':return {workspace:owner.paint_vfx,kind:'paint_vfx',title:'Paint VFX'};
    case 'frames':return {workspace:owner.frames,kind:'first_last',title:'First and last frame'};
    case 'switch_x':return {workspace:owner.switchX,kind:'switch_x',title:owner.switchX?.environment?'Environment Swap':'Zura SwitchX',draft:async()=>{
      const graph=await owner.switchX.buildGraph();
      if(owner.mode==='switch_x')await openStudioGraph(studio,graph,owner.switchX.environment?'Environment Swap · Draft graph':'Zura SwitchX · Draft graph','switch_x');
    }};
    case 'references':return {workspace:owner.referencesVideo,kind:'reference_video',title:'Reference video'};
    case 'extend_length':return {workspace:owner.extendLength,kind:'extend_length',title:'Extend length'};
    case 'upscale':return {workspace:owner.upscale,kind:'upscale',title:'Upscale video'};
    case 'alpha':return {workspace:owner.alpha,kind:'alpha',title:'Extract alpha'};
    case 'interpolation':return {workspace:owner.interpolation,kind:'interpolation',title:'Frame interpolation'};
    case 'face_fix':return {workspace:owner.face_fix,kind:'face_fix',title:'Face Fix'};
    case 'passes':return {workspace:owner.passes,kind:'passes',title:'Extract passes'};
    case 'panorama':return {workspace:owner.panorama,kind:'camera',title:'Panorama camera'};
    case 'outpaint':{
      const w=owner.outpaint;
      return {workspace:w,kind:'outpaint',title:'Frame extension',id:w?.hdrDelivery?.activePrompt||w?.job?.active_prompt_id||((w?.job||w?.completedResult)?w.lastGraphPrompt:null),managed:true};
    }
    case 'hdr':{
      const w=studio.hdrTool;
      return {workspace:w,kind:'hdr',title:'Convert to HDR',id:w?.longPrompt||w?.job||(w?.completedResult?w.lastGraphPrompt:null),draft:()=>w.graph(studio)};
    }
    case 'ripple':return {workspace:owner.ripple,kind:'ripple',title:'Ripple'};
    case 'paintout':
    case 'watermark':{
      const w=owner[owner.mode],editor=w?.editor;
      const label=owner.mode==='watermark'?'Remove watermark':owner.plate?.action==='replace'?'Replace':owner.plate?.action==='paint'?'Add':'Remove';
      if(editor&&(editor.toolJob||(!owner.plate?.propagation()||owner.mode==='watermark')&&['clean','mask'].includes(editor.stage))){
        const kind=editor.toolJob?.kind||({clean:'frame',mask:'mask'})[editor.stage];
        return {workspace:editor,kind,title:label+' · '+(kind==='mask'?'Mask':'Clean frame'),id:editor.toolJob?.id,
          draft:()=>{if(!editor.graphViewDraft)throw Error('Make a selection and start the mask or clean-frame step to inspect its graph.');return editor.graphViewDraft();}};
      }
      if(owner.mode==='paintout'&&owner.plate?.usesVideoRunner()){
        const plate=owner.plate,runner=plate.runner;
        return {workspace:runner||w,kind:'ripple',title:label+' · Video',id:runner?.job?.id,draft:async()=>{
          const active=plate.ensureRunner();
          if(!active.modelInfo)await active.checkModels?.();
          const graph=buildRippleStudioGraph(plate.config(),active.modelInfo||{});
          await openStudioGraph(studio,graph,label+' · Current video settings','ripple');
        }};
      }
      return {workspace:w,kind:owner.mode,title:label+' · Video'};
    }
    default:return {workspace:studio,kind:'project',title:'Video',id:studio.$('graph-stage')?.value==='auto'?studio.activeGraphPrompt?.():null};
  }
}

export async function openStudioGraph(studio,graph,title,stage,{exact=false}={}){
  if(studio.graphViewCheck&&!studio.graphViewCheck())return;
  if(!graphEntry(graph))throw Error('This step has no ComfyUI graph yet.');
  await studio.graph.openApiGraph({graph,name:'Zura · '+title,stage,verbatim:exact});
  if(!studio.graphViewCheck||studio.graphViewCheck())studio.showComfyGraph();
}

function notify(studio,message){
  const doc=studio.container?.ownerDocument;
  if(!doc?.createElement){studio.message(message,true);return;}
  const dialog=doc.createElement('dialog');dialog.className='zura-graph-notice';
  dialog.innerHTML='<form method="dialog"><strong>Graph View</strong><p></p><button>Done</button></form>';
  dialog.querySelector('p').textContent=message;
  studio.container.append(dialog);
  if(typeof dialog.showModal!=='function'){dialog.remove();studio.message(message,true);return;}
  dialog.addEventListener('close',()=>dialog.remove(),{once:true});
  dialog.showModal();
}

export async function inspectStudioGraph(owner){
  const studio=owner.studio;
  if(!studio.graph?.available){notify(studio,'Open Studio inside ComfyUI to see editable graphs.');return;}
  if(owner.openingGraph)return;
  owner.openingGraph=true;
  const mode=owner.mode;
  try{
    if(owner.partner?.active)throw Error('Cloud uses a paid partner model. Choose Local to inspect the local workflow.');
    if(mode==='switchlight')return await owner.switchlight.graph();
    if(mode==='references'&&owner.referencesVideo?.sharedMode)return await owner.referencesVideo.graph();
    if(mode==='paint_vfx'&&owner.paint_vfx?.sharedMode)return await owner.paint_vfx.graph();
    if(['paintout','ripple','alpha','upscale','passes','interpolation'].includes(mode)&&
       ['Shared Cloud','Private worker','Comfy Credits'].includes(studioRenderRoute(owner)?.label))
      throw Error('Choose Local to inspect the editable workflow. Cloud renders use the recipe in the review.');
    if(mode==='image'&&!owner.job&&owner.imageOperation==='edit'&&owner.imageArea?.dirty){
      await owner.imageArea.flush();
      if(owner.mode!==mode)return;
    }
    const target=activeTarget(owner),w=target.workspace;
    if(!w)throw Error('This workspace is still loading.');
    const identity=studioGraphScope(w,target.kind);
    let build;
    const isCurrent=exported=>{
      if(owner.mode!==mode||studioGraphScope(w,target.kind)!==identity)return false;
      const now=activeTarget(owner);
      if(now.kind!==target.kind||target.kind==='image'&&now.id!==target.id)return false;
      if(target.kind==='project'&&exported?.project_id===studio.project?.id&&exported?.stage&&graphEntry(exported.graph)){
        // Capture before optional graph layout. An unsupported build export
        // must not interfere with normal Graph View.
        try{
          build={key:projectSnapshot(studio),stage:exported.stage,graph:structuredClone(exported.graph)};
        }catch{build=null;}
      }
      return true;
    };
    studio.graphViewCheck=isCurrent;
    // Router produces a hosted video, with no local graph to inspect. Let the
    // workspace explain that before looking up any previous local queue ID.
    if(target.kind==='project'&&w.cloudViewport?.())return await w.graphView();
    if(target.kind==='first_last'&&(w.sharedMode||w.job?.backend==='frames-shared-v1'))return await w.graph();
    if(target.kind==='image'&&(w.sharedImage?.active||w.job?.backend==='image-shared-v1'))return await w.graph();
    if(target.kind==='director'&&isDeploymentJob(w.job)){
      if(!graphEntry(w.job.graph))throw Error('The source timeline is unavailable. Check the original job receipt.');
      const title=isSharedJob(w.job)?'Director · Timeline source':'Director · Submitted deployment';
      return await openStudioGraph(studio,w.job.graph,title,target.kind,{exact:true});
    }
    const current=studioGraphReceipt(w,target.kind,identity);
    const active=target.id||(!target.managed&&(w.job?.active_prompt_id||w.job?.id));
    if(!active&&(w.pendingSubmission||w.submitting||w.starting))throw Error('ComfyUI is preparing this stage. Open Graph View again once it reaches the queue.');
    const id=active||current?.id;
    let exact=null;
    if(id){
      try{exact=await readStudioPrompt(owner.api,id);}
      catch(error){if(current?.id!==id||!current.graph)throw error;}
      if(!exact&&current?.id===id)exact=current.graph;
    }
    if(!isCurrent())return;
    if(exact){
      await openStudioGraph(studio,exact,target.title+' · Submitted graph',target.kind,{exact:true});
      return;
    }
    if(id&&(target.id||w.job))throw Error('This submitted graph is no longer in the ComfyUI queue or history.');
    if(target.kind==='project'){
      preparedProjects.delete(studio);
      await studio.graphView();
      if(build&&studio.graphReturn&&owner.mode===mode)preparedProjects.set(studio,build);
    }
    else if(target.draft)await target.draft();
    else if(w.graph)await w.graph();
    else throw Error('This stage has no ComfyUI graph yet.');
  }catch(error){
    if(!studio.graphViewCheck||studio.graphViewCheck())notify(studio,error.message||'This stage has no ComfyUI graph yet.');
  }finally{owner.openingGraph=false;studio.graphViewCheck=null;}
}

function projectSnapshot(studio){
  // readConfig also normalises form fields. Read the actual edit controls here
  // without writing them or copying any values into permanent storage.
  const controls=Array.from(studio.container?.querySelectorAll?.(
    '.gs-workspace textarea, .gs-workspace select, .gs-workspace input:not([type=password]):not([type=file])'
  )||[],field=>[field.id,field.value,field.checked]);
  return fingerprint(JSON.stringify([studio.project.id,studio.project.updated,studio.$('graph-stage').value,
    studio.config,controls,studio.source?.id,studio.references?.map(ref=>[ref.id,ref.role])]));
}

function projectBuild(studio){
  const build=preparedProjects.get(studio);
  if(!studio.project?.id||!build||build.key!==projectSnapshot(studio))
    throw Error('Open the current video stage in Graph view first, then return to Studio to export it.');
  const stage=studio.$('graph-stage').value;
  if(!['auto','animate',build.stage].includes(stage))
    throw Error('The project returned a different stage. Choose an explicit stage in Graph view.');
  return {graph:build.graph,title:'Video · '+build.stage,stage:build.stage};
}

// The same draft builders used in Graph View write to a private receiver.
// Never assign a capture hook to the live graph host or replace its active tab.
async function captureDraft(owner,target,info){
  const {workspace:w,title,kind:stage}=target;
  const result=graph=>({graph,title,stage});
  if(stage==='project')return projectBuild(owner.studio);
  if(stage==='director'){
    const {buildDirectorGraph}=await import('./director_recipes.js');
    const {videoPreflight}=await import('./studio_core_video.js');
    const c=w.config();
    return result(videoPreflight(buildDirectorGraph(c,info),info,{timedDirector:c.engine==='h3'}));
  }
  if(stage==='image'){
    if(w.imageArea?.dirty||w.imageArea?.preparing||w.imageLayers?.busy)
      throw Error('Finish saving the current selection and layers before exporting.');
    const c=w.config();
    if(c.image_intent==='hdri')throw Error('Prepare the panorama locally before exporting a submitted graph.');
    if(c.operation==='edit'&&(c.editMainMissing||!c.references?.length))throw Error('Add the main image first.');
    if(c.edit_area?.enabled&&!c.edit_area.mask?.file)throw Error('Finish painting the edit area before exporting.');
    return result(await w.imageGraph(c));
  }
  if(stage==='audio'){
    const file=w.$('file').files?.[0];
    if(!file?.name||/[\\/]/.test(file.name))throw Error('Choose a source track first.');
    // Only reference the filename. Uploading the audio belongs to the render step.
    const {buildStemGraph,buildCloudStemGraph}=await import('./studio_audio_stems.js');
    if(w.cloud)return result(buildCloudStemGraph('zura_stem_inputs/'+file.name));
    return result(buildStemGraph('zura_stem_inputs/'+file.name,w.graphOverlap));
  }
  if(stage==='switch_x')return result(await w.buildGraph());
  if(stage==='ripple'){
    if(owner.mode==='paintout'&&owner.plate?.runner!==w)throw Error('Prepare the selected plate stage first.');
    return result(buildRippleStudioGraph(w.config(),w.modelInfo||{}));
  }
  if(stage==='paint_vfx'){
    if(w.saving||w.dirty||w.state?.keys?.some(k=>k.sketch&&!k.image))
      throw Error('Finish saving all painted frames before exporting.');
    const {buildPaintVfxGraph}=await import('./studio_paint_vfx_recipes.js');
    return result(buildPaintVfxGraph(w.config(),w.info));
  }
  if(stage==='upscale'||stage==='extend_length')return result(await w.prepareGraph(w.config()));
  if(['alpha','face_fix','passes','interpolation','first_last'].includes(stage))
    return result(await w.buildGraph(w.config()));
  if(!['hdr','outpaint','camera','reference_video','frame','mask','paintout','watermark'].includes(stage))
    throw Error('This stage needs an editable native graph before export.');
  let captured;
  const receiver={graph:{async openApiGraph(payload){
    if(captured)throw Error('Export a single workflow stage at a time.');
    captured={graph:payload.graph,title:payload.name,stage:payload.stage};
  }},showComfyGraph(){}};
  if(stage==='hdr')await w.graph(receiver);
  else{
    const scoped=Object.create(w);
    scoped.studio=receiver;
    scoped.owner=Object.assign(Object.create(w.owner||null),{studio:receiver});
    if(stage==='frame'||stage==='mask'){
      scoped.w=Object.assign(Object.create(w.w),{studio:receiver});
      await scoped.graphViewDraft();
    }else await scoped.graph();
  }
  if(!captured)throw Error('This stage did not produce an editable graph.');
  return captured;
}

/** Prepare one local API workflow for inspection, without queuing, uploading or opening a tab. */
export async function prepareCloudWorkflow(owner){
  const studio=owner?.studio,api=owner?.api||studio?.api;
  if(studio?.host?.kind!=='comfy'||studio.aeSession||!api?.fetchApi)
    throw Error('Open Studio in local ComfyUI to export an API workflow.');
  if(globalThis.location){
    const url=new URL(api.apiURL?.('/object_info')||'/object_info',location.href);
    if(!['127.0.0.1','localhost','[::1]'].includes(location.hostname)||url.origin!==location.origin||
       !['http:','https:'].includes(url.protocol)||url.username||url.password)
      throw Error('Workflow preparation requires a local ComfyUI session.');
  }
  const mode=owner.mode,id=studioRouteId(owner);
  const route=STUDIO_RENDER_ROUTES[id]?.route;
  if(['Shared Cloud','Private worker','Comfy Credits'].includes(studioRenderRoute(owner)?.label))
    throw Error('Choose a local graph first. Provider sessions and hosted requests cannot be exported as local workflows.');
  if(['browser','direct'].includes(route)||mode==='video'&&(studio.config?.engine==='seedance'||studio.cloudViewport?.())||
     mode==='frames'&&(owner.frames?.creditMode||owner.frames?.sharedMode)||mode==='image'&&owner.sharedImage?.active||mode==='director'&&owner.director?.creditMode)
    throw Error('Choose a local graph first. Provider sessions and hosted requests cannot be exported as local workflows.');
  if(route==='graph'||mode==='home'||!id)
    throw Error('Choose a workflow that produces an editable API graph first.');
  if(owner.openingGraph)throw Error('Finish opening or preparing the current graph first.');
  const target=activeTarget(owner),w=target.workspace;
  if(!w||w.pendingSubmission||w.submitting||w.starting||w.uploading||target.kind==='hdr_delivery')
    throw Error('Wait for this stage to finish preparing before exporting.');
  const scope=studioGraphScope(w,target.kind);
  const changed=()=>{
    const next=activeTarget(owner);
    return owner.mode!==mode||studioRouteId(owner)!==id||next.workspace!==w||next.kind!==target.kind||
      next.id!==target.id||studioGraphScope(w,target.kind)!==scope;
  };
  owner.openingGraph=true;
  try{
    const response=await api.fetchApi('/object_info',{mode:'same-origin',redirect:'error'});
    if(!response.ok)throw Error('ComfyUI could not verify the nodes for this workflow.');
    const info=await response.json();
    if(!plainInventory(info)||changed())throw Error('The workflow changed or the node list is missing. Check Setup and try again.');
    const job=w.job,active=target.id||(!target.managed&&(job?.active_prompt_id||job?.id));
    let snapshot;
    if(active){
      const graph=isDeploymentJob(job)?job.graph:await readStudioPrompt(api,active);
      if(!graphEntry(graph))throw Error('The submitted graph is no longer available. Check ComfyUI history.');
      snapshot={graph,title:target.title+(isSharedJob(job)?' · Timeline source':' · Submitted graph'),stage:target.kind};
    }else{
      if(job||studio.project?.phase==='working'&&target.kind==='project')
        throw Error('The current job has no exportable graph yet. Wait for this stage to finish.');
      snapshot=await captureDraft(owner,target,info);
    }
    if(changed()||job!==w.job)throw Error('Your shot changed while preparing the graph. Check the current settings and try again.');
    verifyCloudWorkflow(snapshot.graph,info);
    return structuredClone(snapshot);
  }finally{owner.openingGraph=false;}
}
function plainInventory(value){
  return !!value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).length>0;
}
