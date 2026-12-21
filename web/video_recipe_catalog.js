import {resolutionSize,VIDEO_CANVAS_LIMITS,megapixelMaximum} from './studio_resolution.js';
import {buildFrameVideoGraph,frameVideoAvailability,FRAME_LENGTHS,FRAME_SIZE_PRESETS,FRAME_MEGAPIXELS} from './frame_video_recipes.js';
import {buildWanFrameVideoGraph,wanFrameVideoAvailability,WAN_FRAME_VIDEO_CAPABILITIES} from './wan_frame_video_recipes.js';
import {buildLtxFrameVideoGraph,ltxFrameVideoAvailability,LTX_FRAME_VIDEO_CAPABILITIES} from './ltx_frame_video_recipes.js';

const h3={id:'h3',label:'MiniMax H3',fps:24,dimensionStep:32,...VIDEO_CANVAS_LIMITS,
  minFrames:22,maxFrames:362,frameStep:17,frameOffset:5,defaultFrames:73,defaultSteps:8,minSteps:4,maxSteps:40,
  supportsAudioReference:true,generatesAudio:true,precision:'INT8',
  nodeTypes:['UNETLoader','CLIPLoader','VAELoader','BlockSparseAttention','MiniMaxH3SigmaShift','ModelAttentionBackend','MiniMaxH3ImageToVideo','MiniMaxH3AddGuide','LoadAudio','LoadImage','ImageScale','BasicGuider','BasicScheduler','KSamplerSelect','RandomNoise','SamplerCustomAdvanced','VAEDecode','VAEDecodeAudio','CreateVideo','ZuraSaveProRes4444']};
export const ENDPOINT_RECIPES=[
  {...h3,build:buildFrameVideoGraph,availability:frameVideoAvailability,hint:'OmniRef INT8 · 8 steps'},
  {...WAN_FRAME_VIDEO_CAPABILITIES,build:buildWanFrameVideoGraph,availability:wanFrameVideoAvailability,hint:'FP8 · Lightx2v 4-step · Silent video'},
  {...LTX_FRAME_VIDEO_CAPABILITIES,build:buildLtxFrameVideoGraph,availability:ltxFrameVideoAvailability,hint:'INT8 · Distilled 8-step · Native audio'},
];
export const endpointRecipe=id=>ENDPOINT_RECIPES.find(r=>r.id===id)||ENDPOINT_RECIPES[0];
export function endpointLengths(id){
  const c=endpointRecipe(id);
  if(c.id==='h3')return FRAME_LENGTHS;
  const values=[];for(let n=c.minFrames;n<=c.maxFrames;n+=c.frameStep)values.push(n);
  return values;
}
export function endpointPresetSize(engine,shape,megapixels,cap=null){
  const c=cap||endpointRecipe(engine),preset=FRAME_SIZE_PRESETS.find(p=>p.id===shape),mp=Number(megapixels);
  if(!preset||!(Number.isFinite(mp)&&mp>=.25&&mp<=megapixelMaximum(c)))throw new Error('Choose a shape and megapixel size.');
  return resolutionSize(preset.ratio,mp,{step:c.dimensionStep,min:c.minDimension||256,max:c.maxDimension||1536,maxPixels:c.maxPixels});
}
