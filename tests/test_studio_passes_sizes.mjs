import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {ExtractPassesWorkspace} from '../web/studio_passes.js';
import {buildExtractPassesGraph,passAvailability,passValidation} from '../web/studio_passes_recipes.js';
import {memoryStorage} from '../web/studio_storage.js';
import {videoCreditPlan} from '../web/studio_video_credits.js';

const small='depth_anything_3_small.safetensors',base='depth_anything_3_base.safetensors',large='depth_anything_3_mono_large.safetensors';
const source='genj_studio/'+'b'.repeat(32)+'/reference.mp4';
const config={source,sourceWidth:640,sourceHeight:416,startFrame:0,frameCount:48,sourceFrames:48,
  processingScale:1,sequenceFps:24,passes:['depth'],depthMethod:'da3',rotoMethod:'ltx',screen:'green'};
const info=(files,modern=false)=>({
  LoadDA3Model:{input:{required:{model_name:modern?['COMBO',{options:files}]:[files]}}},
  ZuraAlphaVideoInput:{},ZuraVideoPassFrames:{},ZuraSaveVideoPass:{},NormalCrafterNode:{},
  DA3Inference:{input:{required:{mode:['COMFY_DYNAMICCOMBO_V3',{options:[{key:'mono'},{key:'multiview'}]}]}}},
  DepthPro2Loader:{},DepthPro2Video:{}
});
const path='Depth\\'+base.toUpperCase();
const all=info([small,'nested/'+large,path,'unrelated.safetensors'],true);
for(const [catalogue,choice,expected] of [
  [info([small]),undefined,small],[info([base,small]),undefined,base],
  [all,undefined,path],[all,'small',small],[all,'base',path],
]){
  const c={...config,da3Size:choice};
  assert.equal(passAvailability(c,catalogue).ready,true);
  const graph=buildExtractPassesGraph(c,catalogue);
  assert.equal(graph.depth_model.inputs.model_name,expected);
  assert.equal(graph.depth.inputs.mode,'multiview');
  assert.equal(graph.depth.inputs.resolution,504);
  assert.deepEqual(graph.save_depth.inputs.geometry,['depth',0]);
}
assert.deepEqual(passAvailability(config,info(['other.safetensors'])).missing,[small]);
assert.deepEqual(passAvailability(config,info([large,'depth_anything_3_metric_large.safetensors','depth_anything_3_large.safetensors'])).missing,[small]);
assert.match(passValidation({...config,da3Size:'large'}),/one frame/);
assert.throws(()=>buildExtractPassesGraph({...config,da3Size:'large'},all),/one frame/);
const single={...config,frameCount:1,da3Size:'large'};
assert.equal(buildExtractPassesGraph(single,all).depth_model.inputs.model_name,'nested/'+large);
assert.equal(buildExtractPassesGraph(single,all).depth.inputs.mode,'mono');
assert.equal(passAvailability(single,{...all,DA3Inference:{}}).ready,false,'Do not assume mono support');
assert.deepEqual(passAvailability({...config,da3Size:'base'},info([small])).missing,[base]);
assert.equal(buildExtractPassesGraph({...config,da3Size:'base'},info([small])).depth_model.inputs.model_name,base);
assert.equal(buildExtractPassesGraph({...config,frameCount:1},all).depth.inputs.mode,'mono');
assert.match(passValidation({...config,da3Size:'../other'}),/model size/);
const apple={...config,depthMethod:'apple',appleSize:'depthpro2-h',da3Size:'large'};
assert.equal(passAvailability(apple,info([])).ready,true);
assert.equal(buildExtractPassesGraph(apple,info([])).depth_model.inputs.model,'depthpro2-h');
assert.equal(passAvailability({...config,passes:['normals'],da3Size:'large'},info([])).ready,true);
const cloud=videoCreditPlan('passes',{...config,da3Size:'small'},all);
assert.match(cloud.title,/Depth Anything 3 Base/);
assert.deepEqual(cloud.graph,videoCreditPlan('passes',{...config,da3Size:'base'},all).graph);
assert.equal(cloud.graph.switchlight.pass,'depth');

const {window,document}=parseHTML('<html><body><main id="genj-studio"></main></body></html>');
Object.assign(globalThis,{window,document,location:new URL('http://localhost:8188'),localStorage:memoryStorage()});
for(const method of ['pause','play','load'])window.HTMLElement.prototype[method]=()=>{};
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{
  configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},
  set(value){for(const option of this.options)option.toggleAttribute('selected',option.value===value);}
});
let catalogue=info([small]);
const api=new EventTarget();
api.apiURL=p=>p;
api.fetchApi=async path=>{
  assert.ok(path.endsWith('/config'));
  return {ok:true,json:async()=>({configured:true})};
};
const owner={root:document.querySelector('main'),studio:{host:{kind:'comfy'}},app:{},api,storage:localStorage,
  fetch:async path=>{assert.equal(path,'/object_info');return catalogue;}};
const clip={kind:'video',name:'example.mp4',path:source,width:640,height:416,frames:48,fps:24,media_url:'/preview'};
let ui=new ExtractPassesWorkspace(owner);
ui.setSource(clip);
const select=ui.$('da3-size');
for(const check of ui.page.querySelectorAll('[data-pass]'))check.checked=check.value==='depth';
ui.$('pass-controls').onchange();
await ui.checkModels();
assert.deepEqual([...select.options].map(o=>o.value),['small']);
assert.equal(select.value,'small');
assert.equal(select.disabled,false);
catalogue=all;
await ui.checkModels();
assert.deepEqual([...select.options].map(o=>o.value),['small','base']);
assert.equal(select.value,'base','Old drafts with no explicit choice can use Base after discovery');
const choose=(name,value)=>{
  const element=ui.$(name);element.value=value;
  element.dispatchEvent(new window.Event('change',{bubbles:true}));
};
ui.setTrim({start:0,duration:1/24});
assert.deepEqual([...select.options].map(o=>o.value),['small','base','large']);
choose('da3-size','large');
assert.equal(ui.config().da3Size,'large');
assert.equal(ui.buildGraph(ui.config()).depth_model.inputs.model_name,'nested/'+large);
ui.fullClip();
assert.equal(select.value,'large');
assert.equal(ui.$('generate').disabled,true);
assert.match(select.textContent,/Single frame only/);
assert.match(ui.$('status').textContent,/Small or Base/);
assert.equal(ui.availability.ready,false);
ui.setTrim({start:0,duration:1/24});
assert.equal(ui.availability.ready,true);
assert.equal(ui.$('generate').disabled,false);
ui.fullClip();
choose('depth-method','apple');
choose('apple-size','depthpro2-b');
assert.equal(select.hidden,true);
assert.equal(ui.buildGraph(ui.config()).depth_model.inputs.model,'depthpro2-b');
choose('depth-method','da3');
assert.equal(ui.$('apple-size').hidden,true);
assert.equal(select.value,'large');
await ui.$('credit-cloud').onclick();
assert.equal(select.hidden,true);
assert.equal(ui.creditStatus().state,'ready');
ui.useLocal();
assert.equal(select.hidden,false);
assert.equal(select.value,'large');
ui.setSource({...clip,name:'next.mp4'});
assert.equal(ui.config().da3Size,'large');
const stored=JSON.parse(localStorage.getItem(ui.storageKey));
assert.equal(stored.da3Size,'large');
assert.equal(stored.appleSize,'depthpro2-b');
assert.ok(!JSON.stringify(stored).includes('.safetensors'),'Only a portable size is saved');
ui.dispose();
ui=new ExtractPassesWorkspace(owner);
ui.setSource({...clip,frames:1});
catalogue=info([base]);
await ui.checkModels();
assert.equal(ui.$('da3-size').value,'large','Unavailable saved sizes must not silently change');
assert.match(ui.$('da3-size').textContent,/Mono Large · Unavailable/);
assert.deepEqual(ui.availability.missing,[large]);
choose('da3-size','base');
assert.equal(ui.availability.ready,true);
assert.equal(ui.config().da3Size,'base');
ui.dispose();
console.log('DA3 size selection, discovery, portability, Apple settings and Shared Cloud isolation passed.');
