import {alphaVideoAvailability,alphaVideoOutput,alphaVideoValidation,buildAlphaVideoGraph} from './studio_alpha_recipes.js';

export const PASS_NAMES={depth:'Depth',normals:'Normals',roto:'Roto'};
export const APPLE_SIZES={'depthpro2-s':'Small','depthpro2-b':'Base','depthpro2-l':'Large','depthpro2-h':'Huge Plus'};
export const DA3_SIZES={small:'Small',base:'Base',large:'Mono Large'};
const usesApple=c=>c.depthMethod==='apple';
const SAM_MODEL='sam3.1_multiplex_fp16.safetensors';
const KEY_MODEL='corridorkey_v2.safetensors';
const weights=(info,node,key)=>{const entry=info?.[node]?.input?.required?.[key];return Array.isArray(entry?.[0])?entry[0]:entry?.[1]?.options||[];};
const weight=(info,node,key,filename)=>weights(info,node,key).find(path=>typeof path==='string'&&path.replaceAll('\\','/').split('/').pop().toLowerCase()===filename);
const ltx=c=>c.passes.includes('roto')&&c.rotoMethod==='ltx';

// Persist a size, never a machine-specific model path. A missing explicit choice
// stays visible so a different workstation cannot silently change a shot.
export function da3Selection(info,requested,frameCount){
  const filename=size=>'depth_anything_3_'+(size==='large'?'mono_large':size)+'.safetensors';
  const paths=Object.fromEntries(Object.keys(DA3_SIZES).map(size=>[size,weight(info,'LoadDA3Model','model_name',filename(size))]));
  // Comfy's native multiview node needs a camera head. Mono Large has none.
  const mono=frameCount===1&&weights(info,'DA3Inference','mode').some(option=>(option?.key??option)==='mono');
  const installed=Object.keys(paths).filter(size=>paths[size]&&(size!=='large'||mono));
  const size=Object.hasOwn(DA3_SIZES,requested)?requested:paths.base?'base':installed[0]??'small';
  return {size,installed,path:installed.includes(size)?paths[size]:undefined,filename:filename(size)};
}

export function passValidation(c){
  if(!Array.isArray(c.passes)||!c.passes.length||new Set(c.passes).size!==c.passes.length||c.passes.some(k=>!Object.hasOwn(PASS_NAMES,k)))return 'Choose one or more passes.';
  if(!['da3','apple'].includes(c.depthMethod??'da3'))return 'Choose a depth model.';
  if(c.passes.includes('depth')&&!usesApple(c)&&c.da3Size!=null&&!Object.hasOwn(DA3_SIZES,c.da3Size))return 'Choose a Depth Anything 3 model size.';
  if(c.passes.includes('depth')&&!usesApple(c)&&c.da3Size==='large'&&c.frameCount>1)return 'Mono Large needs one frame. Choose Small or Base for a video pass.';
  if(usesApple(c)&&!Object.hasOwn(APPLE_SIZES,c.appleSize??'depthpro2-s'))return 'Choose an Apple model size.';
  if(c.passes.includes('roto')&&c.rotoMethod==='matanyone'&&(!c.firstMask?.file||c.firstMask.source!==c.source||c.firstMask.frame!==c.startFrame))return 'Add a black-and-white mask of the first selected frame.';
  if(!['ltx','corridor','sam','matanyone'].includes(c.rotoMethod))return 'Choose a roto method.';
  if(c.passes.includes('roto')&&c.rotoMethod==='sam'&&!String(c.subject||'').trim())return 'Describe the subject to mask.';
  if(!['green','blue'].includes(c.screen))return 'Choose the screen colour.';
  return alphaVideoValidation(c);
}

export function passAvailability(c,info={}){
  const required=new Set(['ZuraAlphaVideoInput']),models=[];
  if(c.passes.some(kind=>kind!=='roto')||c.passes.includes('roto')&&!ltx(c))for(const node of ['ZuraVideoPassFrames','ZuraSaveVideoPass'])required.add(node);
  if(c.passes.includes('depth')&&usesApple(c)){
    required.add('DepthPro2Loader');required.add('DepthPro2Video');
  }else if(c.passes.includes('depth')){
    for(const node of ['LoadDA3Model','DA3Inference'])required.add(node);
    const model=da3Selection(info,c.da3Size,c.frameCount);
    if(!model.path)models.push(model.filename);
  }
  if(c.passes.includes('normals'))required.add('NormalCrafterNode');
  if(c.passes.includes('roto')){
    if(c.rotoMethod==='corridor')for(const node of ['CorridorKey2ModelLoader','CorridorKey2Basic','MaskToImage'])required.add(node);
    if(c.rotoMethod==='matanyone')for(const node of ['MatAnyone','LoadImage','ImageScale','GetImageSize'])required.add(node);
    if(c.rotoMethod==='sam'){
      for(const node of ['CheckpointLoaderSimple','CLIPTextEncode','SAM3_VideoTrack','SAM3_TrackToMask','MaskToImage'])required.add(node);
      if(!weight(info,'CheckpointLoaderSimple','ckpt_name',SAM_MODEL))models.push(SAM_MODEL);
    }
    if(ltx(c))models.push(...alphaVideoAvailability(info).missing);
  }
  const missing=[...new Set([...required].filter(node=>!info[node]).concat(models))];
  return {ready:!missing.length,missing};
}

export function buildExtractPassesGraph(c,info={}){
  const error=passValidation(c);if(error)throw Error(error);
  const root='ZURA STUDIO/passes/';
  const g=ltx(c)?buildAlphaVideoGraph({...c,savePrefix:root+'roto'},info):{};
  const r=(id,slot=0)=>[id,slot];
  const n=(id,class_type,inputs,title)=>{g[id]={class_type,inputs,_meta:{title}};return r(id);};
  if(!g.source)n('source','ZuraAlphaVideoInput',{source_path:c.source,start_frame:c.startFrame,frame_count:c.frameCount,processing_scale:c.processingScale??1},'Reading selected frames');
  if(!ltx(c)||c.passes.length>1)n('pass_frames','ZuraVideoPassFrames',{images:r('source'),info:r('source',1)},'Preparing source frames');
  const save=(kind,input)=>n('save_'+kind,'ZuraSaveVideoPass',{info:r('source',1),kind,filename_prefix:root+kind,...input},'Saving '+PASS_NAMES[kind].toLowerCase()+' frames');
  if(c.passes.includes('depth')&&usesApple(c)){
    const model=n('depth_model','DepthPro2Loader',{model:c.appleSize??'depthpro2-s',precision:'auto',device:'auto'},'Loading Apple Depth Pro 2');
    n('depth','DepthPro2Video',{model,images:r('pass_frames'),window:16,overlap:4,focal_length_mm:0,max_size:0,mode:'buffered'},'Estimating metric depth across the clip');
    save('depth',{metric_depth:r('depth',1),filename_prefix:root+'depth_apple_'+(c.appleSize??'depthpro2-s').split('-').pop()});
  }else if(c.passes.includes('depth')){
    const selected=da3Selection(info,c.da3Size,c.frameCount);
    const model=n('depth_model','LoadDA3Model',{model_name:selected.path||selected.filename,weight_dtype:'default'},'Loading Depth Anything 3');
    const mode=c.frameCount===1?{mode:'mono'}:{mode:'multiview','mode.ref_view_strategy':'saddle_balanced','mode.pose_method':'cam_dec'};
    const geometry=n('depth','DA3Inference',{da3_model:model,image:r('pass_frames'),resolution:504,resize_method:'upper_bound_resize',...mode},'Estimating depth across the clip');
    save('depth',{geometry});
  }
  if(c.passes.includes('normals')){
    const images=n('normals','NormalCrafterNode',{images:r('pass_frames'),seed:c.seed??42,max_res_dimension:1024,window_size:14,time_step_size:10,decode_chunk_size:4,offload_pipe_to_cpu_on_finish:true,use_xformers:'auto'},'Estimating surface normals');
    save('normals',{images});
  }
  if(c.passes.includes('roto')&&c.rotoMethod==='matanyone'){
    const image=n('first_mask','LoadImage',{image:c.firstMask.file},'Reading the first-frame mask');
    n('mask_size','GetImageSize',{image:r('pass_frames')},'Matching the processing raster');
    const mask=n('fit_mask','ImageScale',{image,upscale_method:'bilinear',width:r('mask_size'),height:r('mask_size',1),crop:'disabled'},'Sizing the supplied mask');
    const images=n('propagate','MatAnyone',{src_video:r('pass_frames'),foreground_mask:mask,mask_frame:0,n_warmup:10},'Propagating the first-frame matte');
    save('roto',{images});
  }else if(c.passes.includes('roto')&&!ltx(c)){
    let matte;
    if(c.rotoMethod==='corridor'){
      const model=n('key_model','CorridorKey2ModelLoader',{weights:KEY_MODEL,auto_download:true,keep_on_gpu:false,vram_reserve_gb:1},'Loading CorridorKey 2.0');
      n('key','CorridorKey2Basic',{model,images:r('pass_frames'),hint_quality:'clean matte (0.95)',invert_hint:false,despill:.5,screen:c.screen},'Keying the '+c.screen+' screen');
      matte=r('key',1);
    }else{
      const model=n('sam_model','CheckpointLoaderSimple',{ckpt_name:weight(info,'CheckpointLoaderSimple','ckpt_name',SAM_MODEL)||SAM_MODEL},'Loading SAM 3');
      const conditioning=n('sam_text','CLIPTextEncode',{clip:r('sam_model',1),text:c.subject.trim()},'Preparing the subject description');
      const track=n('sam_track','SAM3_VideoTrack',{images:r('pass_frames'),model,conditioning,detection_threshold:.5,max_objects:0,detect_interval:1},'Tracking the subject');
      matte=n('sam_mask','SAM3_TrackToMask',{track_data:track,object_indices:''},'Preparing the tracked mask');
    }
    save('roto',{images:n('matte','MaskToImage',{mask:matte},'Preparing matte frames')});
  }
  return g;
}

export function extractPassesOutput(entry,config){
  const result=ltx(config)?alphaVideoOutput(entry,config)||{}:{};
  result.passFiles={};
  for(const kind of config.passes){
    if(kind==='roto'&&ltx(config))continue;
    const files=entry?.outputs?.['save_'+kind]?.files||[],preview=files.find(f=>f.role==='preview'&&f.filename),sequence=files.find(f=>f.role==='sequence'&&f.filename);
    if(preview&&sequence){result[kind]=preview;result.passFiles[kind]=sequence;}
  }
  return (result.alpha||Object.keys(result.passFiles).length)?{...result,config}:null;
}
