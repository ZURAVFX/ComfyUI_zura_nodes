import {LTX_FRAME_VIDEO_MODELS,LTX_DISTILLED_SIGMAS} from './ltx_frame_video_recipes.js';
import {applyAvailableAttention} from './studio_attention.js';

export const ALPHA_VIDEO_MODELS=Object.freeze({...LTX_FRAME_VIDEO_MODELS,lora:'ltx-2.5-22b-ic-lora-alpha-gen-0.9.safetensors'});
export const ALPHA_VIDEO_LIMITS=Object.freeze({maxFrames:145,dimensionStep:32,maxDimension:1920,maxPixels:1920*1088});
export const ALPHA_VIDEO_NODES=Object.freeze(['ZuraAlphaVideoInput','ZuraAlphaVideoOutput','UNETLoader','CLIPLoader','VAELoader','LTXICLoRALoaderModelOnly','CLIPTextEncode','LTXVConditioning','EmptyLTXVLatentVideo','LTXAddVideoICLoRAGuide','LTXVEmptyLatentAudio','LTXVConcatAVLatent','CFGGuider','RandomNoise','KSamplerSelect','ManualSigmas','SamplerCustomAdvanced','LTXVSeparateAVLatent','LTXVCropGuides','VAEDecodeTiled']);
const basename=s=>String(s).replaceAll('\\','/').split('/').pop().toLowerCase();
const options=(info,node,key)=>{const field=info?.[node]?.input?.required?.[key];return Array.isArray(field?.[0])?field[0]:field?.[0]==='COMBO'?field[1]?.options||[]:[];};
const choice=(info,node,key,file)=>options(info,node,key).find(value=>basename(value)===basename(file))||file;
// Match Python's pixel rounding before the adapter pads to model alignment.
const roundContent=value=>{const lower=Math.floor(value);return value-lower===.5?lower+lower%2:Math.round(value);};

/** Pad each processing axis upwards. The input adapter never stretches footage. */
export function alphaProcessingSize(width,height,scale=1){
  if(![width,height,scale].every(value=>Number.isFinite(Number(value))&&Number(value)>0)||Number(scale)<.25||Number(scale)>1)throw Error('Choose a processing scale from 25% to 100%.');
  return {width:Math.max(32,Math.ceil(roundContent(Number(width)*Number(scale))/32)*32),height:Math.max(32,Math.ceil(roundContent(Number(height)*Number(scale))/32)*32)};
}

export function alphaVideoValidation(c={}){
  if(typeof c.source!=='string'||!c.source.trim())return 'Add a source video.';
  if(!Number.isSafeInteger(c.startFrame)||c.startFrame<0||!Number.isSafeInteger(c.frameCount)||c.frameCount<1)return 'Select at least one source frame.';
  if(c.frameCount>ALPHA_VIDEO_LIMITS.maxFrames&&(c.passes||c.ae_frame_contract))return 'This workflow supports up to 145 frames. Use Extract alpha in Studio for longer clips.';
  if(Number.isInteger(c.sourceFrames)&&c.startFrame+c.frameCount>c.sourceFrames)return 'The selection extends past the end of the source video.';
  if(!Number.isFinite(c.sequenceFps)||c.sequenceFps<=0||c.sequenceFps>1000)return 'The source video needs a valid constant frame rate.';
  if(![c.sourceWidth,c.sourceHeight].every(v=>Number.isInteger(v)&&v>0))return 'The source video dimensions are unavailable. Load the clip again.';
  let size;try{size=alphaProcessingSize(c.sourceWidth,c.sourceHeight,c.processingScale??1);}catch(error){return error.message;}
  if(size.width>ALPHA_VIDEO_LIMITS.maxDimension||size.height>ALPHA_VIDEO_LIMITS.maxDimension||Math.min(size.width,size.height)>1088||size.width*size.height>ALPHA_VIDEO_LIMITS.maxPixels)return 'Choose a lower processing scale. Alpha supports up to 1920 × 1088 pixels, including portrait orientation.';
  if(!Number.isSafeInteger(c.seed??42)||(c.seed??42)<0)return 'Choose a whole-number seed.';
  return '';
}

export function alphaVideoAvailability(info={}){
  const missing=ALPHA_VIDEO_NODES.filter(name=>!info[name]);
  for(const [node,key,file] of [['UNETLoader','unet_name',ALPHA_VIDEO_MODELS.model],['CLIPLoader','clip_name',ALPHA_VIDEO_MODELS.text],['VAELoader','vae_name',ALPHA_VIDEO_MODELS.videoVae],['VAELoader','vae_name',ALPHA_VIDEO_MODELS.audioVae],['LTXICLoRALoaderModelOnly','lora_name',ALPHA_VIDEO_MODELS.lora]])if(!options(info,node,key).some(value=>basename(value)===basename(file)))missing.push(file);
  if(info.CLIPLoader&&!options(info,'CLIPLoader','type').includes('ltxv'))missing.push('ltxv text support');
  if(info.KSamplerSelect&&!options(info,'KSamplerSelect','sampler_name').includes('euler_ancestral'))missing.push('Euler ancestral sampler');
  return {ready:missing.length===0,missing:[...new Set(missing)]};
}

export function alphaFusionAvailable(info){
  const guide=info?.LTXAddVideoICLoRAGuide?.input;
  const options=info?.KSamplerSelect?.input?.required?.sampler_name;
  return !!(info?.LTXVTiledFusionSampler?.input?.required?.tile_frames&&
    (guide?.optional?.use_streaming||guide?.required?.use_streaming)&&
    (Array.isArray(options?.[0])?options[0]:options?.[1]?.options||[]).includes('euler'));
}

// The ordinary graph is unchanged for short clips. For longer ones, Comfy owns
// one cancellable prompt and loops over bounded batches without accumulating RGB.
function longAlphaGraph(g,c,info,n,r){
  const fusion=alphaFusionAvailable(info);
  if(info&&!['ZuraAlphaPlan','ZuraAlphaSection','ZuraAlphaStage','ZuraAlphaFinish'].every(k=>info[k]))
    throw Error('Update Zura Nodes and restart ComfyUI to use long alpha ranges.');
  if(info&&(!info.StartLoop||!info.EndLoop||!info.LTXVImgToVideoInplace))
    throw Error('Update ComfyUI for native loop and LTX frame support, then restart it.');
  const {width,height}=alphaProcessingSize(c.sourceWidth,c.sourceHeight,c.processingScale??1);
  const tile=width*height>1050000?33:width*height>550000?49:81;
  n('plan','ZuraAlphaPlan',{...g.source.inputs,fusion},'Checking the complete source range');
  n('loop','StartLoop',{mode:'simple','mode.num_iterations':r('plan',1),cache_iterations:false},'Processing alpha sections');
  n('source','ZuraAlphaSection',{sequence:r('plan'),index:r('loop')},'Reading source frames and matching the preceding matte');
  n('anchor','LTXVImgToVideoInplace',{vae:r('video_vae'),image:r('source',1),latent:r('empty_video'),strength:1,bypass:r('source',6)},'Pinning the same source frame to the preceding matte');
  g.guide.inputs.latent=r('anchor');
  if(fusion){
    // One noise field, fresh RGB guides per window and fusion at every sigma.
    // No spatial split or independent ancestral noise in overlapping frames.
    for(const id of ['empty_audio','av_latent','audio_vae','noise','guider','separate','crop_guides'])delete g[id];
    Object.assign(g.guide.inputs,{use_tiled_encode:false,use_streaming:true,tile_frames:tile});
    g.sampler.inputs.sampler_name='euler';
    n('sample','LTXVTiledFusionSampler',{model:r('attention'),positive:r('guide'),negative:r('guide',1),
      latents:r('guide',2),sigmas:r('sigmas'),sampler:r('sampler'),seed:c.seed??42,cfg:1,
      tile_width:Math.max(256,width),tile_height:Math.max(256,height),overlap_frac:.5,blend_var:.05,
      grid_cycle:1,tile_frames:tile,vae:r('video_vae'),canvas_device:'cpu'},'Fusing overlapping alpha predictions');
    g.decode.inputs.samples=r('sample');
  }
  g.decode.inputs.temporal_overlap=24;
  n('stage','ZuraAlphaStage',{sequence:r('plan'),index:r('loop'),images:r('decode')},'Checking foreground continuity');
  if(c.stabiliseBackground!==false)g.stage.inputs.reference=r('source');
  n('end','EndLoop',{output_value:r('stage'),accumulate:false},'Completing the selected range');
  n('save','ZuraAlphaFinish',{sequence:r('end'),filename_prefix:g.save.inputs.filename_prefix},'Saving the complete matte and transparent video');
}

/** Official native-resolution, single-stage V2V recipe. Alpha is promptless. */
export function buildAlphaVideoGraph(c,info){
  const error=alphaVideoValidation(c);if(error)throw Error(error);
  const g={},r=(id,slot=0)=>[id,slot],n=(id,class_type,inputs,title)=>{g[id]={class_type,inputs,_meta:{title}};};
  n('source','ZuraAlphaVideoInput',{source_path:c.source,start_frame:c.startFrame,frame_count:c.frameCount,processing_scale:Number(c.processingScale??1)},'Reading and padding the selected footage');
  if(c.originalSource)g.source.inputs.original_source=JSON.stringify(c.originalSource);
  n('model','UNETLoader',{unet_name:choice(info,'UNETLoader','unet_name',ALPHA_VIDEO_MODELS.model),weight_dtype:'default'},'Loading LTX 2.5');
  n('adapter','LTXICLoRALoaderModelOnly',{model:r('model'),lora_name:choice(info,'LTXICLoRALoaderModelOnly','lora_name',ALPHA_VIDEO_MODELS.lora),strength_model:1},'Loading Alpha Gen');
  n('attention','ModelAttentionBackend',{model:r('adapter'),attention:'comfy kitchen attention'},'Preparing Comfy Kitchen attention');
  n('text','CLIPLoader',{clip_name:choice(info,'CLIPLoader','clip_name',ALPHA_VIDEO_MODELS.text),type:'ltxv',device:'default'},'Loading the text encoder');
  n('video_vae','VAELoader',{vae_name:choice(info,'VAELoader','vae_name',ALPHA_VIDEO_MODELS.videoVae)},'Loading the video VAE');
  n('audio_vae','VAELoader',{vae_name:choice(info,'VAELoader','vae_name',ALPHA_VIDEO_MODELS.audioVae)},'Loading the audio VAE');
  n('positive','CLIPTextEncode',{clip:r('text'),text:''},'Preparing empty alpha conditioning');
  n('negative','CLIPTextEncode',{clip:r('text'),text:''},'Preparing empty negative conditioning');
  n('conditioning','LTXVConditioning',{positive:r('positive'),negative:r('negative'),frame_rate:r('source',5)},'Matching the source frame rate');
  n('empty_video','EmptyLTXVLatentVideo',{width:r('source',2),height:r('source',3),length:r('source',4),batch_size:1},'Preparing the padded video latent');
  n('guide','LTXAddVideoICLoRAGuide',{positive:r('conditioning'),negative:r('conditioning',1),vae:r('video_vae'),latent:r('empty_video'),image:r('source'),frame_idx:0,strength:1,latent_downscale_factor:r('adapter',1),crop:'disabled',use_tiled_encode:true,tile_size:256,tile_overlap:64},'Encoding the original footage as alpha guidance');
  n('empty_audio','LTXVEmptyLatentAudio',{frames_number:r('source',4),frame_rate:r('source',5),batch_size:1,audio_vae:r('audio_vae')},'Preparing empty audio tokens');
  n('av_latent','LTXVConcatAVLatent',{video_latent:r('guide',2),audio_latent:r('empty_audio')},'Preparing the sampling latent');
  n('guider','CFGGuider',{model:r('attention'),positive:r('guide'),negative:r('guide',1),cfg:1},'Preparing alpha guidance');
  n('sampler','KSamplerSelect',{sampler_name:'euler_ancestral'},'Preparing the native sampler');
  n('sigmas','ManualSigmas',{sigmas:LTX_DISTILLED_SIGMAS},'Preparing the official eight-step schedule');
  n('noise','RandomNoise',{noise_seed:c.seed??42},'Preparing noise');
  n('sample','SamplerCustomAdvanced',{noise:r('noise'),guider:r('guider'),sampler:r('sampler'),sigmas:r('sigmas'),latent_image:r('av_latent')},'Generating the alpha matte');
  n('separate','LTXVSeparateAVLatent',{av_latent:r('sample')},'Separating the video latent');
  n('crop_guides','LTXVCropGuides',{positive:r('guide'),negative:r('guide',1),latent:r('separate')},'Removing conditioning frames');
  n('decode','VAEDecodeTiled',{samples:r('crop_guides',2),vae:r('video_vae'),tile_size:512,overlap:64,temporal_size:64,temporal_overlap:8},'Decoding the alpha matte');
  n('save','ZuraAlphaVideoOutput',{images:r('decode'),info:r('source',1),filename_prefix:c.savePrefix||'ZURA STUDIO/alpha'},'Saving source-sized alpha and transparent video');
  if(c.frameCount>ALPHA_VIDEO_LIMITS.maxFrames)longAlphaGraph(g,c,info,n,r);
  return applyAvailableAttention(g,info);
}

export function alphaVideoOutput(entry,config){
  const output=entry?.outputs?.save||{},files=[...(output.images||[]),...(output.files||[])].filter(f=>f?.filename),find=(role,pattern)=>files.find(f=>f.role===role)||files.find(f=>pattern.test(f.filename));
  const matteFile=find('matte',/matte.*\.(mp4|mov)$/i),mattePreview=files.find(f=>f.role==='matte_preview'),matte=matteFile&&!matteFile.preview&&mattePreview?{...matteFile,preview:mattePreview}:matteFile,preview=files.find(f=>f.role==='preview')||files.find(f=>f.role!=='matte_preview'&&/(checker|preview).*\.mp4$/i.test(f.filename)),alpha=find('alpha',/(alpha|transparent).*\.mov$/i),sequence=find('sequence',/\.zip$/i),ae_float=files.find(f=>f.role==='ae_float'&&f.filename==='manifest.json'),alpha_float=files.find(f=>f.role==='alpha_float'&&f.filename==='alpha_manifest.json');
  if(!matte||!preview||!alpha)return null;
  const native_hdr=files.find(f=>f.role==='native_hdr'&&/\.zip$/i.test(f.filename));
  return {matte,preview,alpha,...(output.alpha_review_frames?.length?{reviewFrames:output.alpha_review_frames}:{}),...(sequence?{sequence}:{}),...(ae_float?{ae_float}:{}),...(alpha_float?{alpha_float}:{}),...(native_hdr?{native_hdr}:{}),config};
}
