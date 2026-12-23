import {buildReferenceVideoGraph,nextReferenceVideoFrameCount} from './reference_video_recipes.js';
import {h3Steps} from './studio_h3_quality.js';

// Keep the native Ref2VA sampler. The reference and delivery nodes are the
// same frame-aware ones used by the continuous SwitchX recipe.
export function nativeSwitchGraph(config,source){
  const duration=source.frames&&source.fps?source.frames/source.fps:source.duration;
  if(!Number.isFinite(duration)||duration>15.05)throw Error('Trim the native H3 reference clip to 15 seconds or less.');
  if(Math.floor(duration*24+1e-6)<5)throw Error('Choose at least five H3 frames of reference footage.');
  const file=config.audioMode==='upload'?config.audioFile:
    config.audioMode==='mute'?'':source.hasAudio?config.source:'';
  if(config.audioMode==='upload'&&!file)throw Error('Choose the audio file to drive the performance.');
  const count=Math.floor(duration*24+.5+1e-8);
  const frames=nextReferenceVideoFrameCount(count);
  const video={file:config.source,start:0,duration:Math.min(15,Math.max(2,duration))};
  if(file)video.audioFile=file;
  const instruction=config.prompt.trim()||'Edit <Video 1> using the supplied location and appearance references.';
  const steps=h3Steps(config.steps);
  const graph=buildReferenceVideoGraph({
    model:'ref2va',speedup:steps===40?'quality':'turbo',width:source.width,height:source.height,
    ...(source.outputWidth&&source.outputHeight?{outputWidth:source.outputWidth,outputHeight:source.outputHeight}:{}),
    frames,steps,seed:config.seed??42,images:config.refs.map(file=>({file})),videos:[video],
    audioDriver:file?'video:'+config.source:'',
    prompt:'Match the performance, screen direction, movement timing and camera framing of <Video 1>. '+instruction,
  });
  // H3 rounds a plain reference down to 17k+5. Supply the whole performance
  // with a held final frame instead, then discard model-only padding on save.
  graph.reference_video_1={class_type:'ZuraSwitchXNativeReference',inputs:{source:config.source,start:0,count},
    _meta:{title:'Sample the source at 24 fps and hold the last frame for H3'}};
  if(file){
    graph.followed_audio={class_type:'ZuraSwitchXAudioWindow',inputs:{
      audio:['video_audio_1',0],start:0,duration:frames/24,source_duration:duration,
    },_meta:{title:'Match the vocal to the padded H3 guide'}};
    graph.references.inputs['ref_video_audios.ref_video_audio_0']=['followed_audio',0];
  }
  graph.finish={class_type:'ZuraSwitchXDeliver',inputs:{
    images:graph.video.inputs.images,source:config.source,side:Math.max(source.width,source.height),
    native:true,generated_canvas:true,lossless:!!config.lossless,audio_file:file,mute:!file,
  },_meta:{title:'Restore source timing and selected soundtrack'}};
  for(const id of ['video_1','video_window_1','components_1','video_audio_window_1','video_audio_guard_1',
    'vocal_window','vocal_stereo','vocal_silence','vocal_tail','decode_audio','video','save'])delete graph[id];
  return graph;
}
