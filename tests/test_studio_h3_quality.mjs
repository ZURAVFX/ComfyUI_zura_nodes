import assert from 'node:assert/strict';
import {h3QualityMissing,h3Steps,H3_TURBO,H3_REF2VA,h3QualityModel} from '../web/studio_h3_quality.js';
import {EXTEND_SETTINGS,EXTEND_DEFAULT,buildExtendGraph,extendAvailability} from '../web/studio_extend_recipes.js';
import {h3Packages} from '../web/studio_setup_h3.js';

for(const [value,steps] of [[undefined,10],[8,10],[14,14],['15',15],[16,15],[39,15],[40,40],['40',40],[41,15]])
  assert.equal(h3Steps(value),steps);
const list=(key,...files)=>({input:{required:{[key]:[files]}}});
const info={
  UNETLoader:list('unet_name',H3_REF2VA),
  VAELoader:list('vae_name','minimax_h3_video_vae_int8_convrot.safetensors','minimax_h3_audio_vae_fp32.safetensors'),
  CLIPLoader:list('clip_name','qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'),
  KSamplerSelect:list('sampler_name','euler','er_sde'),BasicScheduler:list('scheduler','simple','beta'),
  MiniMaxH3AddGuide:{input:{required:{frame_idx:['INT']},optional:{image:['IMAGE']}}},
  ImageFromBatch:{},LoraLoaderModelOnly:list('lora_name','H3/'+H3_TURBO),
};
const config={...EXTEND_SETTINGS,file:'source.mp4',model:EXTEND_DEFAULT,width:640,height:416};
for(const node of extendAvailability(info).missing)info[node]={};
info.ZuraH3ExtendDelivery.input={optional:{match_join:['BOOLEAN']}};
for(const steps of [8,10,11,12,13,14,15,40]){
  const graph=buildExtendGraph({...config,steps},info);
  assert.equal(graph.delivery.inputs.match_join,true);
  assert.equal(graph.sigmas.inputs.steps,Math.max(10,steps));
  assert.equal(graph.last.inputs.batch_index,graph.delivery.inputs.context_frames-1);
  assert.equal(graph.anchor.inputs.frame_idx,graph.last.inputs.batch_index);
  assert.deepEqual(graph.guider.inputs.conditioning,['anchor',0]);
  assert.deepEqual(graph.prefix.inputs.latent,['reference',1]);
  assert.equal(graph.model.inputs.unet_name,H3_REF2VA);
  assert.equal(graph.turbo?.inputs.lora_name,steps===40?undefined:'H3/'+H3_TURBO);
  assert.deepEqual(graph.shift?.inputs.model,steps===40?undefined:['turbo',0]);
  assert.deepEqual(graph.sigmas.inputs.model,steps===40?['model',0]:['shift',0]);
  assert.equal(graph.sampler.inputs.sampler_name,steps===40?'er_sde':'euler');
  assert.equal(graph.sigmas.inputs.scheduler,steps===40?'beta':'simple');
  assert.equal(graph.sparse,undefined);
}
assert.equal(extendAvailability({...info,KSamplerSelect:list('sampler_name','euler')},EXTEND_DEFAULT,{steps:40}).ready,false);
assert.equal(extendAvailability({...info,BasicScheduler:list('scheduler','simple')},EXTEND_DEFAULT,{steps:40}).ready,false);
delete info.MiniMaxH3AddGuide;
delete info.MiniMaxH3SigmaShift;
delete info.LoraLoaderModelOnly;
assert.equal(extendAvailability(info).ready,false);
assert.equal(extendAvailability(info,EXTEND_DEFAULT,{steps:40}).ready,true);
delete info.ZuraH3ExtendDelivery.input;
const legacy=buildExtendGraph({...config,steps:40},info);
assert.deepEqual(legacy.guider.inputs.conditioning,['reference',0]);
assert.equal(legacy.last,undefined);
assert.equal(legacy.delivery.inputs.match_join,undefined);
assert.deepEqual(h3QualityMissing({},40),[]);
assert.ok(h3QualityMissing({},10).includes(H3_TURBO));
const duplicate={LoraLoaderModelOnly:list('lora_name','a/'+H3_TURBO,'b/'+H3_TURBO)};
assert.match(h3QualityMissing(duplicate,10)[0],/Multiple/);
assert.throws(()=>h3QualityModel({},['base',0],duplicate,10),/Multiple/);
assert.deepEqual(h3Packages('director',{timedGuides:true,steps:40}),['h3_first_last_full']);
assert.deepEqual(h3Packages('viewport',{steps:8,h3_steps:40,h3_viewport_guide:'depth'}),['h3_reference_core_full','h3_control']);
assert.deepEqual(h3Packages('frames',{steps:15}),['h3_first_last']);
assert.deepEqual(h3Packages('frames',{steps:40}),['h3_first_last_full']);
assert.deepEqual(h3Packages('references',{model:'ref2va',speedup:'quality',steps:40}),['h3_reference_core_full']);

assert.deepEqual(h3Packages('camera',{stage:'video',steps:10}),['h3_reference_core','h3_crossview']);
assert.deepEqual(h3Packages('camera',{stage:'video',steps:40}),['h3_reference_core_full','h3_crossview']);
assert.throws(()=>h3Packages('references',{model:'ref2va',speedup:'progressive'}));
