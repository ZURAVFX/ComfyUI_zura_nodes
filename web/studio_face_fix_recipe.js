import {H3_REF2VA,h3QualityMissing,h3QualityModel,h3Steps} from './studio_h3_quality.js';
const models=[
  ['base','UNETLoader','unet_name',[H3_REF2VA]],
  ['text','CLIPLoader','clip_name',['qwen3vl_32b_minimax_h3_int8_convrot.safetensors','qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors']],
  ['vae','VAELoader','vae_name',['minimax_h3_video_vae_int8_convrot.safetensors','minimax_h3_video_vae_fp16.safetensors']],
  ['audio_vae','VAELoader','vae_name',['minimax_h3_audio_vae_fp32.safetensors']],
  ['sam','CheckpointLoaderSimple','ckpt_name',['sam3.1_multiplex_fp16.safetensors']],
];
const candidates=(info,node,input)=>{
  const spec=info?.[node]?.input?.required?.[input]||info?.[node]?.input?.optional?.[input];
  return Array.isArray(spec?.[0])?spec[0]:spec?.[1]?.options||[];
};
const installed=(info,node,input,options)=>Array.isArray(candidates(info,node,input))?candidates(info,node,input).find(name=>typeof name==='string'&&options.some(basename=>name.split(/[\\/]/).at(-1).toLowerCase()===basename.toLowerCase())):null;

export const FACE_FIX_MAX_FRAMES=120;
// Match the source pixel budget enforced by ZuraInterpolationSource.read_range.
export function faceFixFrameLimit(width,height){
  return Math.min(FACE_FIX_MAX_FRAMES,Math.floor(250_000_000/(width*height)));
}

export function faceFixValidation(c){
  if(!c.source)return 'Add a finished video.';
  if(!c.reference?.file)return 'Add a clear portrait of the face you want to restore.';
  if(!Number.isInteger(c.faceIndex)||c.faceIndex<0||c.faceIndex>7)return 'Choose a face track from 0 to 7.';
  if(![c.sourceWidth,c.sourceHeight].every(n=>Number.isSafeInteger(n)&&n>=64))return 'Choose a source at least 64 pixels wide and high.';
  if(!Number.isSafeInteger(c.sourceFrames)||c.sourceFrames<5)return 'Choose a clip with at least 5 frames.';
  const limit=faceFixFrameLimit(c.sourceWidth,c.sourceHeight);
  if(limit<5)return 'Choose a lower resolution. Five frames exceed the Face Fix limit at this size.';
  if(!Number.isInteger(c.startFrame)||c.startFrame<0||!Number.isInteger(c.frameCount)||c.frameCount<5||
      c.frameCount>limit||c.startFrame+c.frameCount>c.sourceFrames)return `Select 5 to ${limit} frames from a single shot.`;
  return '';
}

export function buildFaceFixGraph(c,info={},check=true){
  if(check){const error=faceFixValidation(c);if(error)throw Error(error);}
  // Keep the portrait-led repair for new shots and older saved workspaces.
  // Performance conditioning and the conservative stitch are an explicit opt-in.
  const preserveExpression=c.preserveExpression===true;
  const stitchInputs=info?.ZuraFaceFixStitch?.input;
  if(check&&preserveExpression&&stitchInputs&&!stitchInputs.optional?.preserve_expression){
    throw Error('Restart ComfyUI after updating Zura Nodes to use Preserve expression, or turn it off for the original blend.');
  }
  const graph={};
  const ref=(key,slot=0)=>[key,slot];
  const node=(key,class_type,inputs,title)=>{graph[key]={class_type,inputs,_meta:{title}};return ref(key);};
  const modelSpec=Object.fromEntries(models.map(([key,nodeType,input,choices])=>[key,[nodeType,input,installed(info,nodeType,input,choices)||choices[0]]]));
  const load=(key,extra={},override={})=>{const [kind,name,value]=modelSpec[key];return node(key,kind,{[name]:value,...extra,...override},'Loading '+key.replace('_',' '));};
  const source=node('source','ZuraFaceFixSource',{source_path:c.source??'',start_frame:c.startFrame??0,frame_count:c.frameCount??48},'Reading source frames');
  const sam=load('sam');
  const face=node('face','CLIPTextEncode',{clip:ref('sam',1),text:'face'},'Finding faces');
  const track=node('track','SAM3_VideoTrack',{images:source,model:sam,conditioning:face,detection_threshold:.5,max_objects:8,detect_interval:1},'Tracking faces');
  const masks=node('masks','SAM3_TrackToMask',{track_data:track,object_indices:String(c.faceIndex??0)},'Selecting face track');
  const crops=node('crop','ZuraFaceFixCrop',{images:source,masks},'Cropping and fading by face size');
  const portrait=node('portrait','LoadImage',{image:c.reference?.file||''},'Reading reference portrait');
  const base=load('base',{weight_dtype:'default'});
  const steps=h3Steps(c.steps);
  const model=h3QualityModel(graph,base,info,steps);
  const diff=node('diff','DifferentialDiffusion',{model,strength:1},'Protecting unmasked pixels');
  const text=load('text',{type:'minimax',device:'default'});
  const vae=load('vae');
  const avae=load('audio_vae');
  // A neutral portrait alone can overwrite a smile before the stitch can
  // protect it. Feed the same padded track to H3, with a smaller reference
  // canvas to limit temporal tokens. The masked latent remains at 768.
  const performance=preserveExpression?node('performance','ImageScale',{image:crops,upscale_method:'area',
    width:320,height:320,crop:'disabled'},'Following the original performance'):null;
  const prompt=preserveExpression?
    'Restore the small face in <Video 1>. Match the exact head movement, gaze, blinks, mouth shape and changes in expression in every frame of <Video 1>. Use <Picture 1> only for identity and fine facial detail. Keep the original lighting, framing and timing.':'';
  const positive=node('condition','MiniMaxH3ReferenceToVideo',{clip:text,vae,audio_vae:avae,prompt,width:768,height:768,
    length:ref('crop',3),ref_image_size:'match','ref_images.ref_image_0':portrait,
    ...(performance?{'ref_videos.ref_video_0':performance}:{})},'Conditioning on the reference face');
  const encoded=node('encode','VAEEncode',{pixels:crops,vae},'Encoding tracked crops');
  const masked=node('masked','ZuraH3PreserveBackground',{latent:ref('condition',1),source_latent:encoded,mask:ref('crop',1)},'Preparing masked repair');
  const latent=node('freeze','ZuraFaceFixFreezeAudio',{latent:masked},'Disabling audio generation');
  const guide=node('guide','BasicGuider',{model:diff,conditioning:positive},'Guiding the repair');
  const noise=node('noise','RandomNoise',{noise_seed:c.seed??42},'Preparing noise');
  const sampler=node('sampler','KSamplerSelect',{sampler_name:'euler'},'Preparing H3 sampler');
  // With H3's video shift of 12, half the simple schedule starts near
  // sigma 0.92. Start around 0.70 when retaining the source performance.
  const sigmas=node('sigmas','BasicScheduler',{model:diff,scheduler:'simple',steps,denoise:preserveExpression ? .16 : .5},'Setting repair strength');
  node('sample','SamplerCustomAdvanced',{noise,guider:guide,sampler,sigmas,latent_image:latent},'Repairing small faces');
  const repaired=node('decode','VAEDecode',{samples:ref('sample'),vae},'Decoding repaired crops');
  const fixed=node('stitch','ZuraFaceFixStitch',{images:source,masks,transform:ref('crop',2),repaired,
    ...(preserveExpression?{preserve_expression:true}:{})},'Blending only the tracked face');
  node('save','ZuraSaveFaceFix',{images:fixed,selection:ref('source',1),filename_prefix:'ZURA STUDIO/face_fix/Face_Fix',report:ref('stitch',1)},'Saving with the original soundtrack');
  return graph;
}
export function faceFixAvailability(info={},steps,preserveExpression=false){
  steps=h3Steps(steps);
  const required=[...new Set(Object.values(buildFaceFixGraph({steps,preserveExpression},info,false)).map(node=>node.class_type))];
  const missing=required.filter(node=>!info[node]);
  for(const [,node,input,options] of models)if(info[node]&&!installed(info,node,input,options))missing.push(options[0]);
  missing.push(...h3QualityMissing(info,steps));
  return {ready:missing.length===0,missing:[...new Set(missing)]};
}
export function faceFixOutput(entry,config){
  const file=entry?.outputs?.save?.videos?.find(data=>data.type==='output'&&/\.mp4$/i.test(data.filename||''));
  const report=entry?.outputs?.save?.text?.[0];
  return file?{file,repaired:file,config,report:typeof report==='string'?report:''}:null;
}
