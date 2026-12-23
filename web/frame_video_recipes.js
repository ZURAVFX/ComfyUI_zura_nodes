import {H3_FL2VA,H3_TURBO,h3Steps,h3QualityModel,h3QualityMissing} from './studio_h3_quality.js';
import {applyAvailableAttention} from './studio_attention.js';
import {resolutionSize,VIDEO_CANVAS_LIMITS,megapixelMaximum} from './studio_resolution.js';
import {frameOutputSize} from './frame_source_resolution.js';
export const FRAME_VIDEO_MODELS={
  model:H3_FL2VA,lora:H3_TURBO,
  text:'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  videoVae:'minimax_h3_video_vae_int8_convrot.safetensors',
  audioVae:'minimax_h3_audio_vae_fp32.safetensors',
};
// Keep the native 17k+5 grid. 362 frames is the trained ~15-second ceiling.
export const FRAME_LENGTHS=Array.from({length:21},(_,i)=>22+i*17);
export const FRAME_SIZE_PRESETS=[
  {id:'landscape',label:'Widescreen · 16:9',width:1344,height:768,ratio:16/9},
  {id:'portrait',label:'Portrait · 9:16',width:768,height:1344,ratio:9/16},
  {id:'square',label:'Square · 1:1',width:960,height:960,ratio:1},
  {id:'standard',label:'Landscape · 4:3',width:1152,height:864,ratio:4/3},
  {id:'vertical',label:'Portrait · 3:4',width:864,height:1152,ratio:3/4},
];
export const FRAME_MEGAPIXELS=[0.25,0.5,0.75,1];
export function frameVideoPresetSize(id,megapixels){
  const preset=FRAME_SIZE_PRESETS.find(p=>p.id===id),mp=Number(megapixels);
  if(!preset||!(Number.isFinite(mp)&&mp>=.25&&mp<=megapixelMaximum(VIDEO_CANVAS_LIMITS)))throw new Error('Choose a shape and megapixel size.');
  return resolutionSize(preset.ratio,mp,{step:32,min:256,max:VIDEO_CANVAS_LIMITS.maxDimension,maxPixels:VIDEO_CANVAS_LIMITS.maxPixels});
}
const ref=id=>[id,0];
export function frameVideoDimensions(c){
  const width=Number(c.width),height=Number(c.height);
  if(![width,height].every(n=>Number.isInteger(n)&&n>=256&&n<=VIDEO_CANVAS_LIMITS.maxDimension&&n%32===0))throw new Error('Use dimensions in 32-pixel increments, from 256 to 4096 pixels.');
  if(width*height>VIDEO_CANVAS_LIMITS.maxPixels)throw new Error('Choose a canvas up to 8.39 MP. This is the Studio canvas limit, not a model limit.');
  return {width,height};
}
export function buildFrameVideoGraph(c,info,{shared=false}={}){
  if(!c.first?.file)throw new Error('Add a first frame to begin. The last frame is optional.');
  if(!String(c.prompt||'').trim())throw new Error('Describe the video you want to generate.');
  const {width,height}=frameVideoDimensions(c),output=frameOutputSize(c),frames=Number(c.frames),steps=shared?Number(c.steps??8):h3Steps(c.steps),seed=Number(c.seed??42);
  if(!FRAME_LENGTHS.includes(frames))throw new Error('Choose a supported H3 clip length.');
  if(!Number.isInteger(steps)||steps<4||steps>40)throw new Error('Sampling steps must be between 4 and 40.');
  if(!Number.isSafeInteger(seed)||seed<0)throw new Error('Seed must be a positive whole number or zero.');
  if(c.audioEnabled&&!c.audio?.file)throw new Error('Add an audio reference, or switch Audio reference off.');
  const g={},node=(id,class_type,inputs)=>{g[id]={class_type,inputs};};
  node('first','LoadImage',{image:c.first.file});
  node('fit_first','ImageScale',{image:ref('first'),upscale_method:'lanczos',width,height,crop:output?'disabled':'center'});
  if(c.last?.file){
    node('last','LoadImage',{image:c.last.file});
    let lastImage=ref('last');
    if(output){
      node('source_last','ImageScale',{image:lastImage,upscale_method:'lanczos',width:output.width,height:output.height,crop:'center'});
      lastImage=ref('source_last');
    }
    node('fit_last','ImageScale',{image:lastImage,upscale_method:'lanczos',width,height,crop:output?'disabled':'center'});
  }
  node('model','UNETLoader',{unet_name:shared?'minimax_h3_fl2va_pruned_int8_convrot.safetensors':FRAME_VIDEO_MODELS.model,weight_dtype:'default'});
  let model;
  if(shared){
    node('turbo','LoraLoaderModelOnly',{model:ref('model'),lora_name:'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors',strength_model:1});
    node('attention','ModelAttentionBackend',{model:ref('turbo'),attention:'comfy kitchen attention'});
    model=ref('attention');
  }else model=h3QualityModel(g,ref('model'),info,steps);
  node('text','CLIPLoader',{clip_name:FRAME_VIDEO_MODELS.text,type:'minimax',device:'default'});
  node('video_vae','VAELoader',{vae_name:FRAME_VIDEO_MODELS.videoVae});node('audio_vae','VAELoader',{vae_name:FRAME_VIDEO_MODELS.audioVae});
  node('endpoints','MiniMaxH3ImageToVideo',{clip:ref('text'),vae:ref('video_vae'),prompt:c.prompt,width,height,length:frames,first_frame:ref('fit_first'),...(c.last?.file?{last_frame:ref('fit_last')}:{})});
  let positive=ref('endpoints');
  if(c.audioEnabled){
    node('audio_ref','LoadAudio',{audio:c.audio.file});
    node('audio_guide','MiniMaxH3AddGuide',{positive,latent:['endpoints',1],audio_vae:ref('audio_vae'),audio:ref('audio_ref'),frame_idx:0});positive=ref('audio_guide');
  }
  node('guider','BasicGuider',{model,conditioning:positive});
  node('scheduler','BasicScheduler',{model,scheduler:'simple',steps,denoise:1});
  node('sampler','KSamplerSelect',{sampler_name:shared?'res_multistep':'euler'});node('noise','RandomNoise',{noise_seed:seed});
  node('sample','SamplerCustomAdvanced',{noise:ref('noise'),guider:ref('guider'),sampler:ref('sampler'),sigmas:ref('scheduler'),latent_image:['endpoints',1]});
  node('decode','VAEDecode',{samples:ref('sample'),vae:ref('video_vae')});node('decode_audio','VAEDecodeAudio',{samples:ref('sample'),vae:ref('audio_vae')});
  let videoImages=ref('decode');
  if(output&&(output.width!==width||output.height!==height)){
    node('restore_output','ImageScale',{image:videoImages,upscale_method:'lanczos',width:output.width,height:output.height,crop:'disabled'});
    videoImages=ref('restore_output');
  }
  node('video','CreateVideo',{images:videoImages,audio:ref('decode_audio'),fps:24,bit_depth:8,color_space:'sRGB',codec:'none'});
  node('save','ZuraSaveProRes4444',{video:ref('video'),filename_prefix:'zura/first_last/result'});
  return applyAvailableAttention(g,info);
}
export function frameVideoAvailability(info,config={}){
  const options=(node,key)=>{const field=info[node]?.input?.required?.[key];return field?.[0]==='COMBO'?field[1]?.options||[]:Array.isArray(field?.[0])?field[0]:[];};
  const names={UNETLoader:['unet_name',FRAME_VIDEO_MODELS.model],CLIPLoader:['clip_name',FRAME_VIDEO_MODELS.text]};
  const missing=h3QualityMissing(info,config.steps);
  for(const [node,[key,file]] of Object.entries(names))if(!options(node,key).includes(file))missing.push(file);
  for(const file of [FRAME_VIDEO_MODELS.videoVae,FRAME_VIDEO_MODELS.audioVae])if(!options('VAELoader','vae_name').includes(file))missing.push(file);
  const nodes=['MiniMaxH3SigmaShift','MiniMaxH3ImageToVideo','LoadImage','ImageScale','BasicGuider','BasicScheduler','KSamplerSelect','RandomNoise','SamplerCustomAdvanced','VAEDecode','VAEDecodeAudio','CreateVideo','ZuraSaveProRes4444'];
  if(config.audioEnabled)nodes.push('MiniMaxH3AddGuide','LoadAudio');
  for(const node of nodes)if(!info[node])missing.push(node);
  return {ready:!missing.length,missing};
}
