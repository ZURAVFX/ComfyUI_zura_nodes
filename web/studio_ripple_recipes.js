import {H3_FL2VA,h3Steps,h3QualityMissing,h3TurboModel} from './studio_h3_quality.js';
import {videoPreflight} from './studio_core_video.js';
import {applyAvailableAttention,attentionBackend} from './studio_attention.js';
import {addPlateH3Inpaint, addPlateH3Source, buildPlateH3Graph, plateH3Availability, plateH3Validation, plateMaskValidation} from './studio_plate_h3.js';
// Dedicated Ripple workspace recipes. Keep the artist's source timeline intact;
// model padding and full-resolution delivery happen inside the native nodes.
import {buildRippleGraph, rippleAvailability, rippleValidation} from './paintout_studio/ripple_recipes.js';

export const H3_RIPPLE_FILES = Object.freeze({
  model:H3_FL2VA,
  ripple:'minimax_H3_Ripple-v1.safetensors',
  text:'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors',
  vae:'minimax_h3_video_vae_fp16.safetensors',
});
export const RIPPLE_STUDIO_PACKAGES=Object.freeze({h3:'h3_ripple',ltx:'ltx_ripple'});
export const H3_RIPPLE_PROMPT='Edit propagation: each edited frame shows exactly how that moment of the video should look after the edit. Apply the same changes to every frame of the clip, before, between and after the edited frames, so the edit stays consistent through the whole video. Keep the guide video\'s motion, timing, camera movement, composition and all unedited content unchanged.';

const H3_NODES=['MiniMaxH3SigmaShift','ZuraPaintoutFullFrame','ZuraPaintoutAnchors','ZuraRippleH3Guide','ZuraPaintoutUncrop','UNETLoader','LoraLoaderModelOnly','CLIPLoader','VAELoader','WN_RippleApply','RandomNoise','KSamplerSelect','BasicScheduler','BasicGuider','SamplerCustomAdvanced','VAEDecode'];
const H3_FILES=[['UNETLoader','unet_name',H3_RIPPLE_FILES.model],['LoraLoaderModelOnly','lora_name',H3_RIPPLE_FILES.ripple],['CLIPLoader','clip_name',H3_RIPPLE_FILES.text],['VAELoader','vae_name',H3_RIPPLE_FILES.vae]];
const basename=value=>String(value).replaceAll('\\','/').split('/').pop().toLowerCase();
const choices=(info,node,key)=>{const f=info?.[node]?.input?.required?.[key]||info?.[node]?.input?.optional?.[key];return Array.isArray(f?.[0])?f[0]:f?.[0]==='COMBO'?f[1]?.options||[]:[];};
const choice=(info,node,key,name)=>choices(info,node,key).find(s=>basename(s)===basename(name))||name;
const anchorsOf=c=>(Array.isArray(c.anchors)?c.anchors:[]).filter(a=>a?.enabled!==false);
const replaceMatte=c=>c.plateReplaceMatte===true&&c.plateAction==='replace'&&c.engine==='h3'&&!c.plateH3Fill&&!c.platePartner&&c.intent!=='relight';

/** Round each dimension up independently. Only the AI working canvas changes. */
export function rippleStudioProcessingSize(sourceWidth,sourceHeight,scale=1,engine='h3'){
  if(!['h3','ltx'].includes(engine)||![sourceWidth,sourceHeight,scale].every(v=>Number.isFinite(Number(v))&&Number(v)>0))throw Error('Choose a valid source size and processing scale.');
  const step=engine==='h3'?32:64;
  return {width:Math.max(64,Math.ceil(Number(sourceWidth)*Number(scale)/step)*step),height:Math.max(64,Math.ceil(Number(sourceHeight)*Number(scale)/step)*step)};
}

function maskedTimedGuide(c){
  const frame=c.plateH3ReferenceFrame;
  // Choose conditioning from the saved edit, independent of installed weights.
  return c.plateAction!=='paint'&&c.plateH3Reference&&Number.isInteger(frame)&&frame>=c.startFrame&&frame<c.startFrame+c.frameCount;
}

export function rippleStudioPackage(c={}){
  if(c.engine==='ltx')return 'ltx_ripple';
  const timed=c.plateH3TimedGuide||maskedTimedGuide(c);
  const route=!c.plateH3Fill?'h3_ripple':timed?'h3_ripple_fill':'h3_plate_fill';
  return route+(h3Steps(c.steps)===40?'_full':'');
}

export function rippleStudioAvailability(info={},engine='h3',config={}){
  const steps=h3Steps(config.steps);
  if(engine==='h3'&&config.plateH3Fill){
    const timed=config.plateH3TimedGuide||maskedTimedGuide(config);
    const missing=plateH3Availability(info,timed,config.plateAction,steps).missing;
    if(timed)missing.push(...rippleStudioAvailability(info,'h3',{plateAction:config.plateAction,steps}).missing);
    return {ready:missing.length===0,missing:[...new Set(missing)],route:rippleStudioPackage(config)};
  }
  if(engine==='ltx')return rippleAvailability(info);
  if(engine!=='h3')return {ready:false,missing:['Choose a Ripple model.']};
  const nodes=replaceMatte(config)?H3_NODES.filter(name=>name!=='ZuraPaintoutFullFrame').concat(
    config.maskProject?['ZuraPaintoutEditorCrop','ZuraPaintoutMaskSource']:['ZuraPaintoutCrop']):H3_NODES;
  const missing=nodes.filter(name=>!info[name]);
  missing.push(...h3QualityMissing(info,steps));
  if(replaceMatte(config)&&info.ZuraPaintoutUncrop?.input&&!info.ZuraPaintoutUncrop.input.optional?.preserve_source_sdr)missing.push('ZuraPaintoutUncrop with SDR source preservation');
  for(const [node,key,name] of H3_FILES){
    if(!choices(info,node,key).some(v=>basename(v)===basename(name)))missing.push(name);
  }
  if(!choices(info,'CLIPLoader','type').includes('minimax'))missing.push('minimax text support');
  return {ready:missing.length===0,missing:[...new Set(missing)],route:rippleStudioPackage(config)};
}

export const ltxFirstFrameNotice=(start,intent)=>`LTX ${intent==='relight'?'Relight':'Ripple'} uses only the first frame of the trimmed clip (source frame ${start}). Edit that frame or move the In point to the frame you edited.`;
export function rippleStudioValidation(c={}){
  if(!['h3','ltx'].includes(c.engine))return 'Choose H3 or LTX Ripple.';
  if(typeof c.source!=='string'||!c.source.trim())return 'Add a source video.';
  if([c.sourceColour,c.detectedSourceColour].some(s=>['hlg_rec2020','pq_rec2020','pq_display_p3','acescg','acescct','linear_rec709'].includes(s)))return 'Ripple currently supports SDR footage.';
  if(c.colourPipeline&&c.colourPipeline!=='sdr_sdr'||c.processingSpace&&c.processingSpace!=='SDR (sRGB)')return 'Ripple currently supports SDR footage.';
  const maxFrames=c.engine==='h3'?993:985,step=c.engine==='h3'?32:64;
  if(!Number.isInteger(c.startFrame)||c.startFrame<0||!Number.isInteger(c.frameCount)||c.frameCount<1||c.frameCount>maxFrames)return `Choose a clip range of 1 to ${maxFrames} frames.`;
  if(!Number.isFinite(c.sequenceFps)||c.sequenceFps<1||c.sequenceFps>120)return 'Choose a valid source frame rate.';
  if(![c.width,c.height].every(v=>Number.isInteger(v)&&v>=64&&v<=4096&&v%step===0))return `Choose processing dimensions from 64 to 4096 px on the ${step}-pixel grid.`;
  if(!Number.isSafeInteger(c.seed??42)||(c.seed??42)<0)return 'Choose a whole-number seed.';
  if(!['SDR video'].includes(c.outputMode||'SDR video'))return 'Choose SDR video for Ripple.';
  if(c.engine==='h3'&&c.plateH3Fill)return plateH3Validation(c);
  if(replaceMatte(c)){
    const error=plateMaskValidation(c);
    if(error)return error;
    if(c.maskFrames!=null&&c.maskFrames<c.startFrame+c.frameCount)return 'Start the mask at source frame 0 and include the entire selected range.';
    if(c.maskFps!=null&&c.maskFps!==c.sequenceFps)return 'Match the mask video to the source frame rate.';
  }
  const anchors=anchorsOf(c);
  if(!anchors.length)return c.engine==='ltx'?ltxFirstFrameNotice(c.startFrame):'Add an edited frame on the timeline.';
  if(c.engine==='ltx'&&anchors.length!==1)return 'LTX Ripple uses one visual reference. Select one edited frame.';
  if(c.engine==='h3'&&anchors.length>16)return 'H3 Ripple supports up to 16 edited frames.';
  if(anchors.some(a=>typeof a.file!=='string'||!a.file.trim()))return 'Add an image for every edited frame.';
  if(anchors.some(a=>!Number.isInteger(Number(a.frame))||Number(a.frame)<c.startFrame||Number(a.frame)>=c.startFrame+c.frameCount))return 'Place every edited frame inside the selected clip.';
  if(c.engine==='ltx'&&Number(anchors[0].frame)!==c.startFrame)return ltxFirstFrameNotice(c.startFrame);
  if(new Set(anchors.map(a=>Number(a.frame))).size!==anchors.length)return 'Use a different timeline frame for each edit.';
  if(c.rippleStrength!=null&&(!Number.isFinite(Number(c.rippleStrength))||Number(c.rippleStrength)<.1||Number(c.rippleStrength)>2))return 'Choose a Ripple strength between 0.1 and 2.';
  return '';
}

/** Build a graph for the selected model without changing source rate or range. */
export function buildRippleStudioGraph(c,info={}){
  return videoPreflight(compileRippleStudioGraph(c,info),info);
}

function compileRippleStudioGraph(c,info){
  const error=rippleStudioValidation(c);if(error)throw Error(error);
  const masked=c.engine==='h3'&&c.plateH3Fill;
  const frame=c.plateH3ReferenceFrame;
  const timedGuide=masked&&maskedTimedGuide(c);
  if(masked&&!timedGuide)return buildPlateH3Graph(c,info);
  const anchors=timedGuide?[{frame,file:c.plateH3Reference}]:anchorsOf(c).sort((a,b)=>Number(a.frame)-Number(b.frame));
  if(c.engine==='ltx'){
    const referenceFrame=Number(anchors[0].frame);
    const ltx={...c,savePrefix:c.savePrefix||'ZURA STUDIO/ripple',seed:c.seed??42,allowLargeWorkingRaster:true,anchors:anchors.map(a=>({...a,rippleReviewedFile:a.file}))};
    const oldError=rippleValidation(ltx);if(oldError)throw Error(oldError);
    const graph=buildRippleGraph(ltx,info);
    graph.source.inputs.framing_mode='Full frame (stretch to working size)';
    graph.source.inputs.render_width=c.width;graph.source.inputs.render_height=c.height;
    graph.anchors.inputs.anchors=JSON.stringify(ltx.anchors.map(a=>({file:a.file,frame:a.frame,strength:1,enabled:true,colour_space:a.colour_space||'srgb_display'})));
    graph.anchors._meta={...graph.anchors._meta,title:`Loading visual reference from source frame ${referenceFrame}`,source_reference_frame:referenceFrame};
    graph.ripple_guide._meta={...graph.ripple_guide._meta,title:'Preparing the whole-clip visual reference'};
    if(c.intent==='relight'){
      graph.conditioning.inputs.frame_rate=24;
      graph.conditioning._meta.title='Conditioning on LTX’s 24 fps model clock';
      graph.audio.inputs.frame_rate=24;
      graph.save.inputs.restore_source_size=c.returnSourceResolution!==false;
      graph.save.inputs.verify_source_clock=true;
    }
    return graph;
  }
  const graph={},r=(id,slot=0)=>[id,slot],n=(id,class_type,inputs,title)=>{graph[id]={class_type,inputs,_meta:{title}};return r(id);};
  // The matte limits the final composite only. H3 sees the full shot and timed guides.
  const matte=replaceMatte(c);
  if(masked||matte)addPlateH3Source(n,c,matte);
  else n('source','ZuraPaintoutFullFrame',{plate_path:c.source,colour_space:c.sourceColour||'auto',start_frame:c.startFrame,frame_count:c.frameCount,sequence_fps:c.sequenceFps,context_pixels:128,max_crop_side:768,repair_grow:0,feather_pixels:0,processing_mode:'SDR (sRGB)',framing_mode:'Full frame (stretch to working size)',render_width:c.width,render_height:c.height},'Reading the selected source frames');
  n('anchors','ZuraPaintoutAnchors',{plate:r('source',2),anchors:JSON.stringify(anchors.map(a=>({file:a.file,frame:Number(a.frame),strength:1,enabled:true,colour_space:a.colour_space||'srgb_display'})))},'Loading edited keyframes');
  n('ripple_guide','ZuraRippleH3Guide',{plate:r('source',2),anchors:r('anchors')},'Preparing source and edited keyframes');
  const steps=h3Steps(c.steps);
  n('model','UNETLoader',{unet_name:choice(info,'UNETLoader','unet_name',H3_RIPPLE_FILES.model),weight_dtype:'default'},'Loading H3');
  const base=h3TurboModel(graph,r('model'),info,steps);
  n('lora','LoraLoaderModelOnly',{model:base,lora_name:choice(info,'LoraLoaderModelOnly','lora_name',H3_RIPPLE_FILES.ripple),strength_model:Number(c.rippleStrength??1)},'Loading H3 Ripple');
  let backbone=n('shift','MiniMaxH3SigmaShift',{model:r('lora'),shift_video:12,shift_audio:3},'H3 video and audio timing');
  const attention=attentionBackend(info);
  if(attention)backbone=n('attention','ModelAttentionBackend',{model:backbone,attention},'Attention backend');
  n('text','CLIPLoader',{clip_name:choice(info,'CLIPLoader','clip_name',H3_RIPPLE_FILES.text),type:'minimax',device:'default'},'Loading H3 text encoder');
  n('video_vae','VAELoader',{vae_name:choice(info,'VAELoader','vae_name',H3_RIPPLE_FILES.vae)},'Loading H3 video VAE');
  n('apply','WN_RippleApply',{clip:r('text'),vae:r('video_vae'),ripple:r('ripple_guide'),edited_images:r('ripple_guide',1),prompt:H3_RIPPLE_PROMPT+(String(c.prompt||'').trim()?'\n'+String(c.prompt).trim():'')},'Applying your edited keyframes');
  n('noise','RandomNoise',{noise_seed:c.seed??42},'Preparing noise');
  n('sampler','KSamplerSelect',{sampler_name:'euler'},'Preparing sampler');
  n('sigmas','BasicScheduler',{model:backbone,scheduler:'simple',steps,denoise:1},`Preparing ${steps} sampling steps`);
  const model=masked?addPlateH3Inpaint(n,info,backbone,r('video_vae'),r('source'),.45):backbone;
  n('guider','BasicGuider',{model,conditioning:r('apply')},'Preparing H3 guidance');
  n('sample','SamplerCustomAdvanced',{noise:r('noise'),guider:r('guider'),sampler:r('sampler'),sigmas:r('sigmas'),latent_image:r('apply',1)},c.plateAction==='paint'?'Adding the object throughout your clip':c.plateAction==='replace'?'Replacing the object throughout your clip':'Propagating edits through the clip');
  n('decode','VAEDecode',{samples:r('sample'),vae:r('video_vae')},'Decoding the video');
  n('save','ZuraPaintoutUncrop',{decoded_crop:r('decode'),plate:r('source',2),output_name:c.savePrefix||'ZURA STUDIO/ripple',precision:'float32',match_context:false,export_format:'SDR video',motion_preview:true},'Restoring source size, frame rate and audio');
  if(masked||matte)graph.save.inputs.preserve_source_sdr=true;
  if(c.intent==='relight')Object.assign(graph.save.inputs,{restore_source_size:c.returnSourceResolution!==false,verify_source_clock:true});
  return applyAvailableAttention(graph,info);
}
