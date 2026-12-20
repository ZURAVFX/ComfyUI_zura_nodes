/**
 * Describes the selected route in Setup. This catalogue does not grant permission to
 * submit, infer compatibility from a class name or initiate an account check.
 * A candidate is an engineering lead, never an enabled button.
 */
const rows = {};
function record(ids, detail, {route='local', credits='blocked', deployment='candidate', nodes=[]}={}) {
  for (const id of ids.split(' ')) {
    if (Object.hasOwn(rows,id)) throw Error('Duplicate render route '+id);
    rows[id]=Object.freeze({id,route,credits,deployment,nodes:Object.freeze(nodes),detail});
  }
}
const candidate=(...nodes)=>({credits:'candidate',nodes});
const family={route:'selection',credits:'selection',deployment:'selection'};
const graphOnly={route:'graph',deployment:'blocked'};
const h3Nodes=['ComfyCloudMiniMaxH3TextToVideoNode','ComfyCloudMiniMaxH3ImageToVideoNode','ComfyCloudMiniMaxH3FirstLastFrameToVideoNode'];
const ltxNodes=['LtxApi25TextToVideo','LtxApi25ImageToVideo'];

// The release inventory deliberately includes a parent row and per-engine rows.
record('image:flux2','The local Klein checkpoint and reference controls have no verified hosted match.',candidate('ComfyCloudFlux2TextToImageNode'));
record('image:flux2bf16 image:flux3bf16 image:klein9bbf16 image:flux3editbf16','Keep the selected BF16 weights and precision on this machine.');
record('image:flux3','Hosted Flux 3 has different generation controls. Studio keeps the selected Klein recipe.',candidate('Flux3ImageNode'));
record('image:zimage','The hosted node has a different size and sampling interface.',candidate('ComfyCloudZImageTurboNode'));
record('image:qwen2511 image:qwen21edit','The selected Qwen checkpoint and reference order need the local edit graph.');
record('image:ph3edit','Keep the P-H3 prompt expansion and edit references on this machine.');
record('image:klein9b image:flux2devedit','The selected checkpoint, masks and layers need the local edit graph.');
record('image:flux3edit','Studio uses the local Klein graph to retain the source area, mask and layers.',candidate('Flux3ImageNode'));
for (const [id,name] of [['chatgpt','ChatGPT'],['gemini','Gemini']]) {
  record('image:'+id+' image:'+id+'edit','The unofficial '+name+' connector sends inputs through your browser account and uses its allowance.',
    {route:'browser',deployment:'blocked'});
}
record('image:openai_flare image:openai_flareedit image:openai_sunburst image:openai_sunburstedit',
  'OpenAI bills the configured API account separately. Comfy Credits do not apply.',
  {route:'direct',deployment:'blocked'});

record('video:swap','Character tracking, identity and background controls depend on the selected local engine.',candidate('MinimaxHailuo03MaxRecastNode'));
record('video:plate','Choose Add, Remove or Replace to check the selected edit.',family);
record('video:environment_swap','The scene replacement and subject detail passes require the local workflow.');
record('video:viewport','Choose a viewport engine to check its camera and reference controls.',family);
record('video:camera','The camera path and projection depend on the prepared scene.');
record('video:relight','Choose a relighting engine to check its guide requirements.',family);
record('video:switchlight switchlight:graph_import','Open the workflow in Graph View. Depth and roto remain bypassed.',graphOnly);
record('video:switch_x','Google Colab is a separate experimental option and requires a prepared runtime.');
record('video:face_fix','Face tracking and restoration use the local Face Fix workflow.');
record('video:watermark','Tracked masks and protected frames require the local repair workflow.');
record('video:alpha','Keep the local matte, foreground and alpha exports together.',candidate('LtxApiVideoAlphaGen'));
record('video:passes','The selected passes need their own models and export formats.');
record('video:interpolation','The local FILM workflow controls cadence, cuts and frame count.');
record('video:upscale','The selected weights, tile settings and output size require the local upscaler.',candidate('LtxApiVideoUpscale'));
record('video:extend_length','The selected model, splice frame and soundtrack need the local continuation graph.',candidate('MinimaxHailuo03MaxExtendVideoNode'));
record('video:outpaint','Source protection and extension guides use the local canvas.',candidate('LtxApiVideoReframe'));
record('video:hdr','Keep the working colour space, EXR frames and audio in the local delivery workflow.',candidate('LtxApiVideoSdrToHdr'));
record('video:paint_vfx','Painted guides and effect timing require the local workflow.',candidate('LtxApiVideoCompositing'));
record('video:director','Choose a Director model to check the shot and its timeline cues.',family);
record('video:frames','The selected model, endpoint frames and timing use the local workflow.',
  {credits:'native',nodes:[h3Nodes[2],ltxNodes[1]]});
record('video:references','Reference order, strengths and sound need the selected local graph.',candidate('MinimaxHailuo03ReferenceNode'));

record('viewport:h3','Comfy Router can price a direct H3 shot. Keep clay, depth and locked frames on Local.',
  {credits:'router'});
record('viewport:ltx','LTX Layout to Render uses a viewport clip, a finished first frame and up to three extra stills.',{credits:'router'});
for(const [engine,nodes] of [['h3',h3Nodes],['ltx',ltxNodes]]) {
  record('director:'+engine,'Shared timeline checks your cues before submission. Hosted models accept prompts and endpoint stills.',
    {credits:'native',deployment:'adapter',nodes});
}
record('relight:wan21','The Wan 2.1 animation pass uses your approved lighting frame.');
record('relight:ltx relight:h3','The selected relight model propagates your approved lighting frame locally.',candidate('LtxApiVideoShotEdit'));
record('plate:ltx_full','Full clean plate uses the refined LTX workflow without a mask.');
record('plate:ltx_masked','The local clean plate keeps the mask, feathering and anchors together.');
record('plate:add plate:replace','The selected edit graph needs its painted frames, masks and tracking controls.',candidate('LtxApiVideoShotEdit'));
record('audio:gabox_fv4','FV4 separates the whole track locally and handles overlap between sections.');

export const STUDIO_RENDER_ROUTES=Object.freeze(rows);

// These are observations for a diagnostic report only. Readiness belongs to each
// recipe, which checks its full schema, active account, price and shot settings.
export function observedPartnerNodes(id,info) {
  const row=Object.hasOwn(rows,id)&&rows[id];
  return row ? row.nodes.filter(name=>{
    const node=info?.[name];
    const module=name.startsWith('ComfyCloud')?'comfy_cloud':name.startsWith('LtxApi')?'ltxv':
      name.startsWith('Flux')?'bfl':'minimax';
    return node?.api_node===true && node.python_module==='comfy_api_nodes.nodes_'+module &&
      node.output?.[0]===(id.startsWith('image:')?'IMAGE':'VIDEO') && !!node.input?.required;
  }) : [];
}

function plateRoute(creative) {
  const plate=creative.plate;
  const state=plate?.primary?.state||creative.paintout?.state;
  if(plate?.action==='paint')return 'plate:add';
  if(plate?.action==='replace')return 'plate:replace';
  if(plate?.action!=='remove'||!state||state.plateRemoveEngine==='h3_fill'||['inpaint','ripple'].includes(state.mode))
    return 'video:plate';
  if(state.mode==='full'&&state.plateRemoveScope==='full')return 'plate:ltx_full';
  return state.mode==='targeted'?'plate:ltx_masked':'video:plate';
}

export function studioRouteId(creative) {
  if(!creative)return null;
  const {mode,studio}=creative, config=studio?.config||{};
  if(mode==='image') {
    const model=creative.$?.('model')?.value;
    return Object.hasOwn(rows,'image:'+model)?'image:'+model:null;
  }
  if(mode==='audio')return 'audio:gabox_fv4';
  if(mode==='switch_x'&&creative.switchX?.environment)return 'video:environment_swap';
  if(mode==='panorama')return 'video:camera';
  if(mode==='ripple') {
    if(creative.ripple?.intent!=='relight')return plateRoute(creative);
    const engine=creative.ripple?.state?.engine;
    return ['h3','ltx'].includes(engine)?'relight:'+engine:'video:relight';
  }
  const selected=mode==='video'?config.workflow_mode:mode;
  if(selected==='paintout'||selected==='plate')return plateRoute(creative);
  if(selected==='director') {
    const engine=creative.director?.draft?.engine;
    return ['h3','ltx'].includes(engine)?'director:'+engine:'video:director';
  }
  if(selected==='viewport') {
    if(config.engine==='local'||config.engine==='ltx')return 'viewport:ltx';
    return config.engine==='h3'?'viewport:h3':'video:viewport';
  }
  if(selected==='relight') {
    return ['wan21','ltx','h3'].includes(config.relight_engine)?'relight:'+config.relight_engine:'video:relight';
  }
  const id='video:'+(selected==='motion'?'swap':selected);
  return Object.hasOwn(rows,id)?id:null;
}

/** A short Setup description of the current selection, never a readiness flag. */
export function studioRenderRoute(creative) {
  const id=studioRouteId(creative);
  if(!id)return null;
  const {route,detail}=rows[id], {studio,director}=creative;
  const describe=(label,text=detail)=>({id,label,detail:text});
  if(route==='graph')return describe('Graph only');
  if(route==='browser')return describe('Browser sign-in');
  if(route==='direct')return describe('OpenAI API');
  if(creative.mode==='video'&&studio?.config?.engine==='seedance'&&['video:swap','video:viewport'].includes(id))
    return describe('Seedance · Comfy Credits','This provider uses a separate paid draft and final workflow.');
  // Opening stills may go through a browser connector or an external API,
  // even if the following video stage runs on the artist's own GPU.
  if(creative.mode==='video'&&studio?.lookMode!=='ready'&&studio?.composerStage?.()==='image'){
    const key='image:'+studio.config?.opening_model;
    const source=Object.hasOwn(rows,key)&&rows[key];
    if(source?.route==='browser'||source?.route==='direct')
      return describe(source.route==='browser'?'Starting frame · Browser sign-in':'Starting frame · OpenAI API',source.detail);
  }
  if(id==='video:plate'&&creative.plate?.primary?.state?.plateRemoveEngine==='h3_fill')
    return describe('Local','This saved H3 removal keeps its original engine and timeline.');
  if(route==='selection')return describe('Workflow',detail);
  const localHost=studio?.host?.kind==='comfy'&&!studio.aeSession;
  if((id==='video:frames'&&creative.frames?.sharedMode)||(id.startsWith('image:')&&creative.sharedImage?.active)){
    if(!localHost)return describe('Cloud unavailable','Open this workflow in local ComfyUI.');
    if(id==='video:frames'){
      const status=creative.frames.sharedStatus?.();
      if(!status||status.state==='unverified')return describe('Checking shared Cloud',status?.reason||'Checking shared Comfy Cloud sign-in.');
      if(status.state!=='ready')return describe(status.label,status.reason);
    }
    return describe('Shared Cloud','Review this workflow before sending it to Comfy Cloud. Each job uses credits. No private worker is needed.');
  }
  if(id==='video:frames'&&creative.frames?.creditMode){
    const engine=creative.frames.recipe?.()?.id;
    if(!localHost||!['ltx','h3'].includes(engine))
      return describe('Credits unavailable','Use Local or select a supported model in local ComfyUI.');
    return describe('Comfy Credits', (engine==='h3'?'MiniMax H3':'LTX 2.5')+
      ' uses hosted generation with your endpoint frames. Review the shot before sending it. No deployment is needed.');
  }
  if(id.startsWith('director:')) {
    if(director?.deploymentMode&&director.sharedMode){
      if(!localHost)return describe('Cloud unavailable','Open this shot in local ComfyUI.');
      const ready=director.deploymentStatus;
      if(!ready)return describe('Checking shared Cloud','Checking your Comfy Cloud connection.');
      return ready.configured?describe('Shared timeline','Review every cue before uploading. Each render uses Comfy Credits without a private worker.'):
        describe('Check cloud setup',ready.reason||'Run comfy cloud login on this computer, then check again.');
    }
    if(director?.deploymentMode) {
      if(!localHost)return describe('Deployment unavailable','Open this shot in local ComfyUI.');
      if(director.deploymentStatus==null)return describe('Checking deployment','Waiting for the local connection check.');
      return director.deploymentStatus.configured===true
        ?describe('Cloud deployment','Check the worker for the selected graph, media and models before sending the shot.')
        :describe('Deployment required','Connect a compatible worker before sending the full timeline.');
    }
    if(director?.creditMode) {
      if(!localHost)return describe('Credits unavailable','Open this shot in local ComfyUI.');
      return describe('Comfy Credits','Use a prompt and optional endpoint stills. Choose Shared timeline for timed cues.');
    }
    return describe('Local',localHost?detail:'This workspace uses the local Director graph.');
  }
  if(id==='viewport:ltx'&&studio?.layoutCloud?.())return localHost?describe('Comfy Credits',detail):describe('Credits unavailable','Open this shot in local ComfyUI.');
  if(id==='viewport:h3') {
    if(studio?.cloudViewport?.())return !localHost?describe('Credits unavailable','Open this shot in local ComfyUI.'):
      describe('Comfy Credits','The price check sends references to Comfy Router. You approve the render separately.');
    return describe('Local',localHost&&studio?.directH3Viewport?.()?detail:'This shot uses the local H3 viewport workflow.');
  }
  return describe('Local');
}
