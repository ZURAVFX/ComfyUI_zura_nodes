import assert from 'node:assert/strict';
import {InterpolationWorkspace,buildInterpolationGraph,interpolationAvailability,interpolationValidation} from '../web/studio_interpolation.js';
import {VIDEO_WORKFLOWS} from '../web/studio_composer.js';
import {submitOwnedGraph} from '../web/studio_owned_jobs.js';
import {inspectStudioGraph} from '../web/studio_graph_view.js';

const config={source:'source.mp4',sourceFrames:12,sourceWidth:160,sourceHeight:96,
  sequenceFps:24000/1001,startFrame:2,frameCount:8,multiplier:2,multiplyFPS:true};
const missing=interpolationAvailability();
assert.equal(missing.ready,false);
assert.ok(missing.missing.includes('FrameInterpolate'));
const info={ZuraInterpolationSource:{},FrameInterpolate:{},ZuraSaveInterpolation:{},
  FrameInterpolationModelLoader:{input:{required:{model_name:['COMBO',{options:['other.safetensors']}]}}}};
assert.deepEqual(interpolationAvailability(info).missing,['film_net_fp16.safetensors']);
assert.deepEqual(interpolationAvailability({...info,FrameInterpolationModelLoader:{}}).missing,['film_net_fp16.safetensors']);
info.FrameInterpolationModelLoader.input.required.model_name[1].options.push('models/film_net_fp16.safetensors');
assert.equal(interpolationAvailability(info).ready,true);
for(const fps of [true,false]){
  const graph=buildInterpolationGraph({...config,multiplyFPS:fps},interpolationAvailability(info).weightsPath);
  assert.equal(graph.model.inputs.model_name,'models/film_net_fp16.safetensors');
  assert.equal(graph.interpolate.class_type,'FrameInterpolate');
  assert.deepEqual(graph.interpolate.inputs,{interp_model:['model',0],images:['source',0],multiplier:2});
  assert.equal(graph.source.inputs.multiply_fps,fps);
  assert.deepEqual(graph.save.inputs.selection,['source',1]);
}
assert.match(interpolationValidation({...config,frameCount:1}),/2 to 145/);
assert.match(interpolationValidation({...config,startFrame:6}),/within/);
assert.match(interpolationValidation({...config,multiplier:16}),/120 fps/);
assert.match(interpolationValidation({...config,sourceWidth:3840,sourceHeight:2160,multiplier:16,multiplyFPS:false}),/memory/);
const ui=Object.create(InterpolationWorkspace.prototype);
ui.source={width:3840,height:2160};ui.state={};
assert.equal(ui.initialFrameCount(120),15,'A new 4K shot starts with a usable 2× range');
ui.state.multiplier=4;assert.equal(ui.initialFrameCount(120),7);
assert.match(interpolationValidation({...config,sourceWidth:3840,sourceHeight:2160,sourceFrames:145,frameCount:49,multiplier:4}),/up to 7 frames/);
const valid={filename:'finished.mp4',type:'output'};
assert.equal(ui.parseOutput({outputs:{save:{videos:[{filename:'tmp.mp4',type:'temp'},valid]}}},config).file,valid);
assert.equal(ui.parseOutput({outputs:{save:{videos:[{filename:'original.mov',type:'input'}]}}},config),null);
assert.ok(VIDEO_WORKFLOWS.some(([id])=>id==='interpolation'));

// A late acknowledgement must keep the settings sent with the prompt, even
// when Graph View reopens from persisted storage after the user edits them.
const stored=new Map(), reads=[], opened=[];
const studio={graph:{available:true,openApiGraph:async payload=>opened.push(payload)},
  showComfyGraph(){},message(text){throw Error(text);}};
const owner={mode:'interpolation',studio,api:{clientId:'test',async fetchApi(path){
  reads.push(path);
  return {ok:true,json:async()=>({film:{prompt:[0,'film',submitted]}})};
}}};
const makeUI=state=>Object.assign(Object.create(InterpolationWorkspace.prototype),{
  owner,api:owner.api,kind:'interpolation',state,source:{path:'moving.mp4',width:192,height:128,frames:6,fps:24},
  storage:{setItem:(k,v)=>stored.set(k,v),getItem:k=>stored.get(k)},
  save(){},render(){},startPolling(){},$(){return {};},
});
const original={startFrame:0,frameCount:6,multiplier:2,multiplyFPS:true};
const shot=makeUI(original), sent=shot.config(), submitted=shot.buildGraph(sent);
owner.fetch=async(path,body)=>{
  assert.equal(path,'/prompt');
  assert.deepEqual(body.prompt,submitted);
  shot.state={...original,multiplyFPS:false};
  return {prompt_id:'film'};
};
await submitOwnedGraph(shot,submitted,sent,'auto',{zura_interpolation:true},{prepareDelivery:false});
assert.equal(shot.job.id,'film');
owner.interpolation=makeUI(shot.state);
await inspectStudioGraph(owner);
assert.deepEqual(reads,[],'A changed FPS mode must bypass the old receipt');
const draft=opened.pop();
assert.equal(draft.verbatim,false);
assert.equal(draft.graph.source.inputs.multiply_fps,false);
owner.interpolation.state=original;
await inspectStudioGraph(owner);
assert.deepEqual(reads,['/history/film']);
const exact=opened.pop();
assert.equal(exact.verbatim,true);
assert.deepEqual(exact.graph,submitted);
console.log('Frame interpolation menu, native FILM wiring, FPS choices and setup gates passed.');
