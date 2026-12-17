/** Route the active workspace, never the last remembered video selection. */
export function getFinishSetup(creative) {
  const {mode,studio} = creative;
  const {config,modelStatus} = studio;
  if(mode === 'audio' && studio.host?.kind === 'comfy' && !studio.aeSession) {
    return {id:'audio_stems', name:'Separate stems · Gabox FV4', packId:'audio_stems',
      missingNodes:[], state:creative.audio?.ready===true?'ready':'unverified',
      reason:'Check the local FV4 checkpoint and audio runtime.'};
  }
  if(mode === 'video' && config?.workflow_mode === 'relight' && config.relight_engine === 'wan21') {
    return {id:'wan21_relight', name:'Relight · Wan 2.1 animation', packId:'wan21_relight',
      missingNodes:modelStatus?.wan21_relight?.missing_nodes ?? [], state:'unverified',
      reason:'Check the animation model. A lighting frame or its image model is also needed.'};
  }
  return null;
}
/** The template has no Studio render endpoint. Inspect, never auto-install. */
export function switchLightSetup(backend={}, frontend={}) {
  const missing = (registry, ids) => ids.filter(id => !Object.hasOwn(registry,id));
  return {
    id:'switchlight', kind:'graph-import', canRun:false, install:null, state:'unverified',
    missingNodes:missing(backend,['NormalCrafterNode','VHS_LoadVideoFFmpeg','VHS_VideoInfo','VHS_VideoCombine']),
    missingFrontend:missing(frontend,['KayGetNode','KaySetNode','Fast Groups Bypasser (rgthree)']),
    disabled:[
      {nodes:['DownloadAndLoadDepthAnythingV3Model','DepthAnythingV3_MultiView'],reason:'Depth model nodes: original release deleted, later releases flagged.'},
      {nodes:['SAM3Segment'],reason:'RMBG segmentation: model and runtime not qualified.'},
      {nodes:['MatAnyoneVideoMatting'],reason:'Video matting: no approved Registry release.'}
    ],
    reason:'Open the editable graph in a separate tab. Depth and roto remain bypassed. NormalCrafter weights and rendering are not verified.'
  };
}
