import {OMNIREF,omniModel} from './studio_omniref.js';
const models=[
  ['base','UNETLoader','unet_name',[OMNIREF]],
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
export function faceFixValidation(c){
  if(!c.source)return 'Add a finished video.';
  if(!c.reference?.file)return 'Add a clear portrait of the face you want to restore.';
  if(!Number.isInteger(c.faceIndex)||c.faceIndex<0||c.faceIndex>7)return 'Choose a face track from 0 to 7.';
  if(!Number.isInteger(c.startFrame)||c.startFrame<0||!Number.isInteger(c.frameCount)||c.frameCount<5||
      c.frameCount>FACE_FIX_MAX_FRAMES||c.startFrame+c.frameCount>c.sourceFrames)return 'Select 5 to 120 frames from a single shot.';
  if(c.sourceWidth*c.sourceHeight*c.frameCount>250_000_000)return 'Shorten the selected range for this source resolution.';
  return '';
}

export function buildFaceFixGraph(c,info={},check=true){
  if(check){const error=faceFixValidation(c);if(error)throw Error(error);}
  const preserveExpression=c.preserveExpression!==false;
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
  const model=omniModel(graph,base,info);
  const diff=node('diff','DifferentialDiffusion',{model,strength:1},'Protecting unmasked pixels');
  const text=load('text',{type:'minimax',device:'default'});
  const vae=load('vae');
  const avae=load('audio_vae');
  const positive=node('condition','MiniMaxH3ReferenceToVideo',{clip:text,vae,audio_vae:avae,prompt:'',width:768,height:768,
    length:ref('crop',3),ref_image_size:'match','ref_images.ref_image_0':portrait},'Conditioning on the reference face');
  const encoded=node('encode','VAEEncode',{pixels:crops,vae},'Encoding tracked crops');
  const masked=node('masked','ZuraH3PreserveBackground',{latent:ref('condition',1),source_latent:encoded,mask:ref('crop',1)},'Preparing masked repair');
  const latent=node('freeze','ZuraFaceFixFreezeAudio',{latent:masked},'Disabling audio generation');
  const guide=node('guide','BasicGuider',{model:diff,conditioning:positive},'Guiding the repair');
  const noise=node('noise','RandomNoise',{noise_seed:c.seed??42},'Preparing noise');
  const sampler=node('sampler','KSamplerSelect',{sampler_name:'euler'},'Preparing H3 sampler');
  const sigmas=node('sigmas','BasicScheduler',{model:diff,scheduler:'simple',steps:8,denoise:.5},'Setting gentle repair strength');
  node('sample','SamplerCustomAdvanced',{noise,guider:guide,sampler,sigmas,latent_image:latent},'Repairing small faces');
  const repaired=node('decode','VAEDecode',{samples:ref('sample'),vae},'Decoding repaired crops');
  const fixed=node('stitch','ZuraFaceFixStitch',{images:source,masks,transform:ref('crop',2),repaired,
    ...(preserveExpression?{preserve_expression:true}:{})},'Blending only the tracked face');
  node('save','ZuraSaveFaceFix',{images:fixed,selection:ref('source',1),filename_prefix:'ZURA STUDIO/face_fix/Face_Fix',report:ref('stitch',1)},'Saving with the original soundtrack');
  return graph;
}
export function faceFixAvailability(info={}){
  const required=[...new Set(Object.values(buildFaceFixGraph({},info,false)).map(node=>node.class_type))];
  const missing=required.filter(node=>!info[node]);
  for(const [,node,input,options] of models)if(info[node]&&!installed(info,node,input,options))missing.push(options[0]);
  return {ready:missing.length===0,missing};
}
export function faceFixOutput(entry,config){
  const file=entry?.outputs?.save?.videos?.find(data=>data.type==='output'&&/\.mp4$/i.test(data.filename||''));
  const report=entry?.outputs?.save?.text?.[0];
  return file?{file,repaired:file,config,report:typeof report==='string'?report:''}:null;
}
