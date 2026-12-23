import {H3_REF2VA,h3QualityMissing,h3QualityModel,h3Steps} from './studio_h3_quality.js';
import {attentionBackend} from './studio_attention.js';
import {installedVideoModel} from './studio_core_video.js';
import {RESOLUTION_SHAPES,resolutionSize,VIDEO_CANVAS_LIMITS} from './studio_resolution.js';

export const EXTEND_DEFAULT='h3_extend_turbo';
export const EXTEND_MODELS={
  h3_extend_turbo:{label:'LightX2V · Turbo',steps:10},
  h3_extend_quality:{label:'MiniMax H3 · Full',steps:40},
};
export const EXTEND_SETTINGS={seconds:2,context:2,megapixels:.25,steps:10,seed:44,audio:true};
export const EXTEND_OUTPUT_LIMITS={step:2,min:64,max:VIDEO_CANVAS_LIMITS.maxDimension,maxPixels:VIDEO_CANVAS_LIMITS.maxPixels};
export const EXTEND_OUTPUT_DEFAULT={shape:'source_size',megapixels:1,width:1920,height:1080};
const models={
  model:['UNETLoader','unet_name',H3_REF2VA],
  clip:['CLIPLoader','clip_name','qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'],
  vae:['VAELoader','vae_name','minimax_h3_video_vae_int8_convrot.safetensors'],
  audioVae:['VAELoader','vae_name','minimax_h3_audio_vae_fp32.safetensors'],
};
const nodes=['LoadVideo','Video Slice','ZuraH3ExtendContext','ImageScale','VAEEncode','VAEEncodeAudio',
  'MiniMaxH3ReferenceToVideo','ZuraH3ExtendLatent','RandomNoise','KSamplerSelect','BasicScheduler','BasicGuider',
  'SamplerCustomAdvanced','VAEDecode','VAEDecodeAudio','ZuraH3ExtendDelivery','ZuraSaveProRes4444'];
const optionList=(info,node,key)=>{
  const spec=info[node]?.input?.required?.[key];
  return Array.isArray(spec?.[0])?spec[0]:spec?.[1]?.options||[];
};
function installed(info,mode){
  return Object.fromEntries(Object.entries(models)
    .map(([id,[node,key,file]])=>[id,installedVideoModel(optionList(info,node,key),file)]));
}
export function extendAvailability(info,mode=EXTEND_DEFAULT,{audio=true,steps=EXTEND_MODELS[mode]?.steps}={}){
  let choices;
  try {choices=installed(info,mode);} catch(error){return {ready:false,missing:[],error:error.message};}
  const missing=[...new Set([...nodes,...Object.keys(choices).map(key=>models[key][0])])].filter(node=>(audio||node!=='VAEDecodeAudio')&&!info[node]);
  for(const [id,choice] of Object.entries(choices))if(!choice)missing.push(models[id][2]);
  missing.push(...h3QualityMissing(info,steps));
  const full=h3Steps(steps)===40;
  if(!full&&!info.MiniMaxH3SigmaShift)missing.push('MiniMaxH3SigmaShift');
  if(info.KSamplerSelect&&!optionList(info,'KSamplerSelect','sampler_name').includes(full?'er_sde':'euler'))missing.push(full?'ER-SDE sampler':'Euler sampler');
  const schedules=optionList(info,'BasicScheduler','scheduler');
  if(schedules.length&&!schedules.includes(full?'beta':'simple'))missing.push(full?'Beta scheduler':'Simple scheduler');
  return {ready:!missing.length,missing};
}

const lattice=n=>Math.max(5,Math.ceil((n-5)/17)*17+5);
export function supportsExtendOutput(info){
  const inputs=info?.ZuraH3ExtendDelivery?.input?.optional;
  return !!(inputs?.output_width&&inputs?.output_height);
}
export function extendOutputSize(width,height,choice=EXTEND_OUTPUT_DEFAULT){
  if(choice.shape==='source_size')return width&&height?{width,height}:null;
  const cap=EXTEND_OUTPUT_LIMITS;
  if(choice.shape==='custom'){
    const size={width:Number(choice.width),height:Number(choice.height)};
    if(!Object.values(size).every(value=>Number.isInteger(value)&&value>=cap.min&&value<=cap.max&&value%cap.step===0)
       ||size.width*size.height>cap.maxPixels)throw Error('Choose even output dimensions from 64 to 4096 pixels and up to 8.39 MP.');
    return size;
  }
  const shape=RESOLUTION_SHAPES.find(([id])=>id===choice.shape);
  if(!shape)throw Error('Choose an output resolution.');
  const megapixels=Number(choice.megapixels);
  if(!Number.isFinite(megapixels)||megapixels<.25||megapixels>8.35)throw Error('Choose 0.25 to 8.35 output megapixels.');
  if(choice.shape==='source'&&!(width>0&&height>0))return null;
  return resolutionSize(shape[2]||width/height,megapixels,cap);
}
export function extendPlan(config){
  const {width,height,seconds,context,megapixels,steps,seed}=config;
  if(![width,height].every(n=>Number.isInteger(n)&&n>0))throw Error('Add a video to extend.');
  if(!Number.isFinite(seconds)||seconds<.25||seconds>10)throw Error('Extend by 0.25 to 10 seconds.');
  if(!Number.isFinite(context)||context<.25||context>4.25)throw Error('Use 0.25 to 4.25 seconds of ending context.');
  if(!Number.isFinite(megapixels)||megapixels<.16||megapixels>1.05)throw Error('Choose a processing size from 0.16 to 1.05 megapixels.');
  if(!Number.isSafeInteger(seed)||seed<0||!Number.isInteger(steps)||steps<4||steps>50)throw Error('Check the seed and sampling steps.');
  const size=resolutionSize(width/height,megapixels,{min:128,max:1536,maxPixels:1_050_000});
  const contextFrames=lattice(Math.round(context*24));
  const frames=lattice(contextFrames+Math.ceil(seconds*24));
  return {...size,contextFrames,frames,output:extendOutputSize(width,height,config.outputSize)};
}
export function buildExtendGraph(config,info){
  const {file,start=0,duration=0,model,prompt='',seed,steps,seconds,audio}=config;
  if(typeof file!=='string'||!file||file.includes('\\')||file.includes(':')||file.split('/').some(part=>!part||part==='.'||part==='..'))
    throw Error('Add a video to extend.');
  if(![start,duration].every(Number.isFinite)||start<0||duration<0)throw Error('Choose a valid clip range.');
  if(!EXTEND_MODELS[model]||!extendAvailability(info,model,config).ready)throw Error('Complete MiniMax H3 setup before extending.');
  const {width,height,contextFrames,frames,output}=extendPlan(config),weights=installed(info,model);
  const resize=output.width!==config.width||output.height!==config.height;
  if(resize&&!supportsExtendOutput(info))throw Error('Restart ComfyUI to enable custom Extend Length output sizes.');
  const graph={};
  const node=(id,class_type,inputs,title)=>{
    graph[id]={class_type,inputs,_meta:{title}};
    return [id,0];
  };
  const source=node('source','LoadVideo',{file},'Reading source video');
  const selected=start||duration?node('trim','Video Slice',{video:source,start_time:start,duration,strict_duration:false},
    'Reading the selected cut'):source;
  const context=node('context','ZuraH3ExtendContext',{video:selected,context_frames:contextFrames},'Preparing the ending context');
  const guide=node('guide','ImageScale',{image:context,width,height,upscale_method:'lanczos',crop:'disabled'},'Sizing the motion reference');
  const vae=node('vae','VAELoader',{vae_name:weights.vae},'Loading the H3 video VAE');
  const audioVae=node('audio_vae','VAELoader',{vae_name:weights.audioVae},'Loading the H3 audio VAE');
  const clip=node('text','CLIPLoader',{clip_name:weights.clip,type:'minimax',device:'default'},'Loading the local text encoder');
  const base=node('model','UNETLoader',{unet_name:weights.model,weight_dtype:'default'},'Loading MiniMax H3');
  // Full uses the native sigma schedule to preserve the handoff from the last source frame.
  const full=h3Steps(steps)===40;
  const attention=full&&attentionBackend(info);
  const modelLink=!full?h3QualityModel(graph,base,info,steps)
    :attention?node('attention','ModelAttentionBackend',{model:base,attention},'Attention backend'):base;
  const description=prompt.trim()||'Continue the same subject, framing, lighting, motion and ambience without a cut.';
  let conditioning=node('reference','MiniMaxH3ReferenceToVideo',{
    clip,vae,audio_vae:audioVae,width,height,length:frames,ref_image_size:'match',
    prompt:'Continue <Video 1> directly from the final frame, keeping its camera motion and direction. '+description,
    'ref_videos.ref_video_0':guide,'ref_video_audios.ref_video_audio_0':['context',1],
  },'Conditioning on the ending picture and audio');
  // The frozen prefix alone can jump straight to the requested pose at the cut.
  // Anchor the last known frame, leaving the entire new tail free to move.
  const guideInputs=info.MiniMaxH3AddGuide?.input;
  if(info.ImageFromBatch&&guideInputs?.required?.frame_idx&&
     (guideInputs.optional?.image||guideInputs.required.image)){
    const at=contextFrames-1;
    const last=node('last','ImageFromBatch',{image:guide,batch_index:at,length:1},'Selecting the last source frame');
    conditioning=node('anchor','MiniMaxH3AddGuide',{positive:conditioning,latent:['reference',1],
      vae,image:last,frame_idx:at},'Matching the final frame at the cut');
  }
  const encoded=node('encode','VAEEncode',{pixels:guide,vae},'Encoding the ending frames');
  const audioEncoded=node('encode_audio','VAEEncodeAudio',{audio:['context',1],vae:audioVae},'Encoding the ending audio');
  const latent=node('prefix','ZuraH3ExtendLatent',{latent:['reference',1],ending_video:encoded,
    ending_audio:audioEncoded,context_frames:contextFrames},'Protecting the encoded context');
  const noise=node('noise','RandomNoise',{noise_seed:seed},'Setting the seed');
  const sampler=node('sampler','KSamplerSelect',{sampler_name:full?'er_sde':'euler'},full?'Selecting ER-SDE sampling':'Selecting Euler sampling');
  const sigmas=node('sigmas','BasicScheduler',{model:modelLink,scheduler:full?'beta':'simple',steps:h3Steps(steps),denoise:1},'Preparing the continuation schedule');
  const guider=node('guider','BasicGuider',{model:modelLink,conditioning},'Guiding the continuation');
  const sample=node('sample','SamplerCustomAdvanced',{noise,sampler,sigmas,guider,latent_image:latent},'Generating the continuation');
  const generated=node('decode','VAEDecode',{vae,samples:sample},'Decoding the continuation');
  const delivery={source:['context',2],generated,context_frames:contextFrames,seconds};
  if(info.ZuraH3ExtendDelivery?.input?.optional?.match_join)delivery.match_join=true;
  if(resize)Object.assign(delivery,{output_width:output.width,output_height:output.height});
  if(audio)delivery.generated_audio=node('decode_audio','VAEDecodeAudio',{samples:sample,vae:audioVae},'Decoding generated audio');
  const video=node('delivery','ZuraH3ExtendDelivery',delivery,'Joining the tail to the original cut');
  node('save','ZuraSaveProRes4444',{video,filename_prefix:'ZURA STUDIO/extend/H3_Extended'},'Saving the extended clip');
  node('save_tail','ZuraSaveProRes4444',{video:['delivery',1],filename_prefix:'ZURA STUDIO/extend/H3_Tail'},'Saving the continuation only');
  return graph;
}
