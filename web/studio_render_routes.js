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
const native=(...nodes)=>({credits:'native',nodes});
const shared={credits:'shared'};
const family={route:'selection',credits:'selection',deployment:'selection'};
const graphOnly={route:'graph',deployment:'blocked'};
const h3Nodes=['ComfyCloudMiniMaxH3TextToVideoNode','ComfyCloudMiniMaxH3ImageToVideoNode','ComfyCloudMiniMaxH3FirstLastFrameToVideoNode'];
const ltxNodes=['LtxApi25TextToVideo','LtxApi25ImageToVideo'];

// The release inventory deliberately includes a parent row and per-engine rows.
record('image:flux2 image:flux2bf16 image:flux3 image:flux3bf16 image:zimage image:klein9bbf16 image:flux3editbf16 image:qwen2511 image:qwen21edit image:ph3edit image:klein9b image:flux2devedit image:flux3edit',
  'Shared Cloud checks the exact checkpoint and ordered references. Use Local for custom LoRAs and unsupported masks.',shared);
for (const [id,name] of [['chatgpt','ChatGPT'],['gemini','Gemini']]) {
  record('image:'+id+' image:'+id+'edit','The unofficial '+name+' connector sends inputs through your browser account and uses its allowance.',
    {route:'browser',deployment:'blocked'});
}
record('image:openai_flare image:openai_flareedit image:openai_sunburst image:openai_sunburstedit',
  'OpenAI bills the configured API account separately. Comfy Credits do not apply.',
  {route:'direct',deployment:'blocked'});

record('video:swap','Choose MiniMax H3 Recast or MAGI-2 for whole people. Use Local for precise masks or replacement speech.',native('MinimaxHailuo03MaxRecastNode','Magi2ReferenceToVideoApi'));
record('video:plate','Choose Add, Remove or Replace to check the selected edit.',family);
record('video:environment_swap video:switch_x','Beeble SwitchX uses automatic subject isolation and one optional look image.',native('BeebleSwitchXVideoEdit'));
record('video:viewport','Choose a viewport engine to check its camera and reference controls.',family);
record('video:camera','Cloud animates a single source frame. Local uses your video and camera path.',native('MinimaxHailuo03MaxCameraControlNode'));
record('video:relight','Choose a relighting engine to check its guide requirements.',family);
record('switchlight:graph_import','Open the workflow in Graph View. Depth and roto remain bypassed.',graphOnly);
record('video:switchlight','Shared NormalCrafter processes the selected range. Depth and roto stay bypassed.',shared);
record('video:face_fix','HitPaw restores portraits across the shot. Use Local for a specific face track.',native('HitPawVideoEnhance'));
record('video:watermark','Bria Video Eraser takes a source clip and matching mask video.',native('BriaVideoEraser'));
record('video:alpha','Hosted LTX Alpha Gen returns a matte for local delivery. Use Local for longer clips.',native('LtxApiVideoAlphaGen'));
record('video:passes','Cloud can run a single normals, relative depth or roto pass. Use Local for combined outputs.',native('LtxApiVideoAlphaGen'));
record('video:interpolation','Shared FILM and RIFE preserve your frame multiplier and audio timing.',shared);
record('video:upscale','LTX Upscale returns video at the selected size. Local refinement has separate controls.',native('LtxApiVideoUpscale'));
record('video:extend_length','MiniMax H3 Max extends the shot and renders the full clip at your chosen resolution.',native('MinimaxHailuo03MaxExtendVideoNode'));
record('video:outpaint','MiniMax Reframe generates the surroundings with automatic framing.',native('MinimaxHailuo03MaxReframeVideoNode'));
record('video:hdr','LTX converts SDR to 10-bit HLG. Studio restores the source soundtrack.',native('LtxApiVideoSdrToHdr'));
record('video:paint_vfx','Shared LTX uses the painted control frames and the AInVFX fluid adapter.',shared);
record('video:director','Choose a Director model to check the shot and its timeline cues.',family);
record('video:frames','The selected model, endpoint frames and timing use the local workflow.',
  {credits:'native',nodes:[h3Nodes[2],ltxNodes[1]]});
record('video:references','Shared MiniMax H3 uses Ref2VA with ordered references and optional sound guidance.',shared);

record('viewport:h3','Comfy Router can price a direct H3 shot. Keep clay, depth and locked frames on Local.',
  {credits:'router'});
record('viewport:ltx','LTX Layout to Render uses a viewport clip, a finished first frame and up to three extra stills.',{credits:'router'});
for(const [engine,nodes] of [['h3',h3Nodes],['ltx',ltxNodes]]) {
  record('director:'+engine,'Shared timeline checks your cues before submission. Hosted models accept prompts and endpoint stills.',
    {credits:'native',deployment:'adapter',nodes});
}
record('relight:wan21','Cloud uses LTX Shot Edit with the relit opening frame. Choose Local for chained Wan.',native('LtxApiVideoShotEdit'));
record('relight:ltx relight:h3','Cloud offers timed lighting frames with Aleph 2 or LTX Shot Edit, plus shared LTX Ripple for a single guide.',native('RunwayAleph2VideoToVideoNode','LtxApiVideoShotEdit'));
record('plate:ltx_full plate:ltx_masked','Review a shared or private clean plate render. Mask work and delivery stay local.',{credits:'shared',deployment:'adapter'});
record('plate:add plate:replace','Runway Aleph 2 and LTX Shot Edit accept timed edits. A private worker can run the Studio recipe.',{...native('RunwayAleph2VideoToVideoNode','LtxApiVideoShotEdit'),deployment:'adapter'});
record('audio:gabox_fv4','Cloud separates vocals, effects and music with Seed Audio. Local uses Gabox FV4.',native('ByteDanceSeedAudio15StemSeparation'));

export const STUDIO_RENDER_ROUTES=Object.freeze(rows);

// These are observations for a diagnostic report only. Readiness belongs to each
// recipe, which checks its full schema, active account, price and shot settings.
export function observedPartnerNodes(id,info) {
  const row=Object.hasOwn(rows,id)&&rows[id];
  return row ? row.nodes.filter(name=>{
    const node=info?.[name];
    const module=name.startsWith('ComfyCloud')?'comfy_cloud':name.startsWith('LtxApi')?'ltxv':
      name.startsWith('Magi2')?'magi':
      name.startsWith('Runway')?'runway':name.startsWith('Bria')?'bria':name.startsWith('Beeble')?'beeble':
      name.startsWith('ByteDance')?'bytedance':name.startsWith('HitPaw')?'hitpaw':'minimax';
    return node?.api_node===true && node.python_module==='comfy_api_nodes.nodes_'+module &&
      node.output?.[0]===(id.startsWith('audio:')?'AUDIO':'VIDEO') && !!node.input?.required;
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
  const page=creative.mode==='references'?creative.referencesVideo:creative[creative.mode];
  if(creative.mode==='references'&&page?.$?.('model')?.value==='magi2_local'&&!page.sharedMode||
      creative.mode==='video'&&studio?.config?.workflow_mode==='viewport'&&studio.config.engine==='magi2_local')
    return describe('MAGI-2 · Local','8 fixed steps · 1080p with MAGI-2 refiner · 25 fps · Silent. Commercial use needs a written Sand AI licence.');

  const plate=creative.mode==='paintout'?creative.plate:null;
  const remove=plate?.action==='remove'&&!plate.legacyH3Remove?.()?creative.paintout?.sharedPlate:null;
  if(creative.mode==='passes'&&page?.creditMode&&page.sharedPass)return describe('Shared Cloud');
  if(plate?.privateActive?.()||remove?.active&&remove.privateWorker)
    return describe('Private worker','Review the configured deployment and its compute and storage charges before sending the shot.');
  if(creative.partner?.active||plate?.partnerActive?.()||creative.mode==='ripple'&&page?.hostedRelight?.()||creative.mode==='audio'&&page?.cloud||
     ['upscale','passes','alpha'].includes(creative.mode)&&page?.creditMode)
    return describe('Comfy Credits',creative.partner?.active?.recipe?.hint||detail);
  if(page?.sharedMode&&['references','switchlight','paint_vfx','ripple'].includes(creative.mode)||
    creative.mode==='interpolation'&&page?.creditMode||plate?.sharedActive?.()||remove?.active)
    return describe('Shared Cloud',detail);
  if(id==='video:switchlight')return describe('Graph only');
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
    return describe('Local','This saved H3 removal uses the updated local model and keeps its mask and timeline.');
  if(route==='selection')return describe('Workflow',detail);
  const localHost=studio?.host?.kind==='comfy'&&!studio.aeSession;
  if((id==='video:frames'&&creative.frames?.sharedMode)||(id.startsWith('image:')&&creative.sharedImage?.active)){
    if(!localHost)return describe('Cloud unavailable','Open this workflow in local ComfyUI.');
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
