import {ExtractPassesWorkspace} from '../web/studio_passes.js';
import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {videoCreditPlan} from '../web/studio_video_credits.js';
import {AlphaWorkspace} from '../web/studio_alpha.js';
import {UpscaleWorkspace} from '../web/studio_upscale.js';
import {InterpolationWorkspace} from '../web/studio_interpolation.js';
import {memoryStorage} from '../web/studio_storage.js';

const node=(required,output)=>({input:{required},output});
const partner=(fields,expr)=>({...node({video:['VIDEO'],seed:['INT'],...fields},['VIDEO']),
  api_node:true,python_module:'comfy_api_nodes.nodes_ltxv',price_badge:{engine:'jsonata',expr}});
const info={
  ZuraVideoCreditSource:node({asset_id:['STRING'],start_frame:['INT'],frame_count:['INT'],operation:[['alpha','upscale']],processing_scale:['FLOAT']},['VIDEO','ZURA_CREDIT_SELECTION']),
  ZuraVideoCreditAlphaOutput:node({video:['VIDEO'],selection:['ZURA_CREDIT_SELECTION']},[]),
  ZuraVideoCreditUpscaleOutput:node({video:['VIDEO'],selection:['ZURA_CREDIT_SELECTION'],format:[['mp4','mov']]},[]),
  LtxApiVideoAlphaGen:partner({},'{"type":"range_usd","min_usd":0.143,"max_usd":1.43,"format":{"approximate":true,"suffix":"/second"}}'),
  LtxApiVideoUpscale:partner({resolution:[['1080p','4k','8k']]},'{"type":"usd","usd":$lookup({"1080p":0.1144,"4k":0.429,"8k":1.716},widgets.resolution),"format":{"suffix":"/second"}}'),
  SaveVideo:node({video:['VIDEO'],filename_prefix:['STRING'],format:[['mp4']],'format.codec':[['auto']]},[]),
  ZuraSaveProRes4444:node({video:['VIDEO'],filename_prefix:['STRING']},[])
};
const asset='a'.repeat(32),file='genj_studio/'+asset+'/reference.mov';
const c={source:'C:/ComfyUI/input/'+file,sourceWidth:1920,sourceHeight:1080,sourceFrames:120,startFrame:12,frameCount:24,sequenceFps:24,processingScale:.5};
const clip={file,sourceId:asset,start:.5,frames:24,sourceFrames:120,fps:24,width:1280,height:720,cloudResolution:'4k',cloudDelivery:'mp4'};
const alpha=videoCreditPlan('alpha',c,info);
assert.equal(alpha.graph.source.inputs.start_frame,12);
assert.equal(alpha.graph.render.class_type,'LtxApiVideoAlphaGen');
assert.equal(alpha.graph.save.class_type,'ZuraVideoCreditAlphaOutput');
assert(!JSON.stringify(alpha.graph).includes('C:/'));
const uhd={...c,sourceWidth:3840,sourceHeight:2160,processingScale:1};
assert.match(videoCreditPlan('alpha',uhd,info).summary,/3840 × 2160/);
assert.throws(()=>videoCreditPlan('alpha',{...uhd,frameCount:80},info),/Shorten/);
assert.throws(()=>videoCreditPlan('alpha',{...uhd,sourceHeight:600},info),/32:9/);
assert.match(alpha.price,/0.143 to US\$1.430/);
assert.throws(()=>videoCreditPlan('alpha',{...c,source:'C:/private.mov'},info),/Linked/);
assert.throws(()=>videoCreditPlan('alpha',{...c,originalSource:{}},info),/HDR/);
assert.throws(()=>videoCreditPlan('alpha',{...c,frameCount:146,sourceFrames:300},info),/145/);
assert.throws(()=>videoCreditPlan('alpha',{...c,processingScale:.25},info),/480/);
assert.throws(()=>videoCreditPlan('passes',{...c,passes:['roto','depth'],rotoMethod:'ltx'},info),/only Roto/);
assert.deepEqual(videoCreditPlan('passes',{...c,passes:['roto'],rotoMethod:'ltx'},info).graph,alpha.graph);
const normals=videoCreditPlan('passes',{...c,passes:['normals']},info);
assert.equal(normals.graph.switchlight.source,file);
assert.equal(normals.graph.switchlight.start,12);
assert.equal(normals.config.sharedPass,'normals');
assert(!JSON.stringify(normals.graph).includes('C:/'));
const depth=videoCreditPlan('passes',{...c,passes:['depth'],depthMethod:'da3'},info);
assert.equal(depth.graph.switchlight.pass,'depth');
assert.match(depth.summary,/Relative depth/);
assert.throws(()=>videoCreditPlan('passes',{...c,passes:['depth'],depthMethod:'apple'},info),/Metric/);
assert.throws(()=>videoCreditPlan('passes',{...c,passes:['depth'],depthMethod:'da3',frameCount:49},info),/48/);
const upscale=videoCreditPlan('upscale',clip,info);
assert.equal(upscale.graph.render.inputs.resolution,'4k');
assert.match(upscale.price,/0.429/);
assert.equal(upscale.graph.save.class_type,'ZuraVideoCreditUpscaleOutput');
assert.equal(upscale.graph.save.inputs.format,'mp4');
assert.deepEqual(upscale.graph.save.inputs.selection,['source',1]);
assert.equal(videoCreditPlan('upscale',{...clip,cloudDelivery:'mov'},info).graph.save.inputs.format,'mov');
assert.throws(()=>videoCreditPlan('upscale',{...clip,cloudDelivery:'mov',cloudResolution:'8k'},info),/MP4/);
assert.throws(()=>videoCreditPlan('upscale',{...clip,cloudResolution:'8k',start:0,frames:242,sourceFrames:242},info),/241/);
assert.throws(()=>videoCreditPlan('upscale',clip,{...info,LtxApiVideoUpscale:{...info.LtxApiVideoUpscale,python_module:'custom'}}),/Enable/);
assert.throws(()=>videoCreditPlan('upscale',clip,{...info,LtxApiVideoUpscale:{...info.LtxApiVideoUpscale,price_badge:{}}}),/pricing/);
const interp=videoCreditPlan('interpolation',{...c,cloudModel:'rife',multiplier:2,multiplyFPS:true});
assert.equal(interp.graph.model,'rife_v4.26_heavy.safetensors');
assert(!JSON.stringify(interp.graph).includes('C:/'));

const {document,window}=parseHTML('<html><head></head><body><main id="genj-studio"></main></body></html>');
for(const method of ['pause','play','load'])window.HTMLElement.prototype[method]=()=>{};
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(value){for(const option of this.querySelectorAll('option')){if(option.value===String(value))option.setAttribute('selected','');else option.removeAttribute('selected');}}});
Object.assign(globalThis,{window,document,localStorage:memoryStorage(),location:new URL('http://localhost:8188')});
let choice='cancel',sent=0,queued=null;
window.HTMLElement.prototype.showModal=function(){
  this.returnValue=choice;this.dispatchEvent(new window.Event('close'));
};
const api=new EventTarget();
api.apiURL=path=>path;
api.getRequestAuthHeaders=async()=>({authorization:'Bearer FAKE'});
api.fetchApi=async(path,opts)=>{
  if(path.endsWith('/config'))return {ok:true,json:async()=>({configured:true})};
  assert.equal(path,'/prompt');sent++;
  const {prompt_id,prompt}=JSON.parse(opts.body);
  assert.equal(prompt.source.inputs.asset_id,asset);
  assert.equal(JSON.parse(localStorage.getItem(ui.storageKey)).pendingSubmission.requestId,prompt_id);
  queued=prompt_id;
  throw Error('Simulated dropped response');
};
const owner={root:document.querySelector('main'),studio:{host:{kind:'comfy'}},app:{},api,fetch:async path=>{
  if(path==='/object_info')return info;
  if(path==='/queue')return {queue_running:[[0,queued]],queue_pending:[]};
  return {};
}};
const input={path:c.source,name:'studio.mov',kind:'video',width:1920,height:1080,frames:120,fps:24,media_url:'/source'};
const ui=new AlphaWorkspace(owner);ui.open();ui.setSource(input);
ui.startPolling=()=>{};
await ui.$('credit-cloud').onclick();
assert.equal(ui.creditStatus().state,'ready',ui.creditStatus().reason);
await ui.generate();assert.equal(sent,0);
choice='send';await ui.generate();assert.equal(sent,1);assert(ui.pendingSubmission);
assert(!localStorage.getItem(ui.storageKey).includes('FAKE'));
await ui.poll();assert.equal(ui.job.id,queued);assert.equal(sent,1);
ui.dispose();
const up=new UpscaleWorkspace(owner);
up.setSourceAsset({id:asset,file,name:'studio.mov',duration:5},input);
await up.$('credit-cloud').onclick();
assert.equal(up.creditStatus().state,'ready',up.creditStatus().reason);
assert.equal(up.$('model').closest('label').hidden,true);
up.useLocal();assert.equal(up.$('model').closest('label').hidden,false);up.close();
const film=new InterpolationWorkspace(owner);film.open();film.setSource(input);
await film.$('credit-cloud').onclick();
assert.equal(film.creditStatus().state,'ready',film.creditStatus().reason);
film.startPolling=()=>{};
let sharedSubmissions=0;
api.fetchApi=async(path,opts)=>{
  const data=value=>({ok:true,json:async()=>value});
  if(path.endsWith('/preflight')){
    const {graph}=JSON.parse(opts.body);
    assert.equal(graph.asset,asset);assert.equal(graph.count,film.config().frameCount);
    assert(!opts.body.includes('C:/'));
    return data({configured:true,fingerprint:'approved',width:1920,height:1080,frames:2*graph.count});
  }
  if(opts.method==='POST'){
    const body=JSON.parse(opts.body);
    assert(body.confirmSpend&&body.confirmUpload&&body.fingerprint==='approved');
    assert.equal(JSON.parse(localStorage.getItem(film.storageKey)).job.id,film.job.id);
    sharedSubmissions++;throw Error('Lost response');
  }
  assert(path.endsWith('/jobs/'+film.job.id));
  return data({id:film.job.id,status:'succeeded',file:{filename:'shared.mov',type:'output',preview:{filename:'preview.mp4',type:'output'}}});
};
choice='cancel';await film.generate();assert.equal(sharedSubmissions,0);
choice='send';await film.generate();assert.equal(sharedSubmissions,1);assert(film.job);
await film.poll();assert.equal(sharedSubmissions,1);assert.equal(film.job,null);
assert.equal(film.result.file.filename,'shared.mov');assert.equal(film.result.preview.filename,'preview.mp4');
assert.match(film.$('download-result').textContent,/ProRes MOV/);
film.dispose();
const passes=new ExtractPassesWorkspace(owner);
passes.open();passes.setSource(input);passes.startPolling=()=>{};
const original=structuredClone(passes.config());
await passes.$('credit-cloud').onclick();
assert.equal(passes.$('pass-controls').hidden,true);
assert.equal(passes.creditStatus().state,'missing');
passes.state.frameCount=24;
let passPosts=0;
api.fetchApi=async(path,opts)=>{
  const data=value=>({ok:true,json:async()=>value});
  assert(path.startsWith('/zura/studio/director/shared/'));
  if(path.endsWith('/config'))return data({configured:true});
  if(path.endsWith('/preflight')){
    const {graph}=JSON.parse(opts.body);
    assert.equal(graph.switchlight.source,file);
    assert.equal(graph.switchlight.count,24);
    const label=graph.switchlight.pass==='depth'?'Depth Anything V3 Large':'NormalCrafter';
    return data({engine:'switchlight',models:[label],sharedMediaCount:1,sharedBytes:256,configured:true,fingerprint:'a'.repeat(64)});
  }
  if(opts.method==='POST'){
    assert.equal(JSON.parse(localStorage.getItem(passes.storageKey)).job.id,passes.job.id);
    assert.equal(JSON.parse(opts.body).confirmSpend,true);
    passPosts++;throw Error('Lost response');
  }
  return data({id:passes.job.id,status:'succeeded',file:{filename:'master.mov',type:'output',preview:{filename:'test.mp4',type:'output'}}});
};
for(const role of ['normals','depth']){
  passes.$('credit-pass').value=role;
  await passes.$('credit-pass').onchange();
  assert.equal(passes.sharedPass,role);
  assert.equal(passes.creditStatus().state,'ready',passes.creditStatus().reason);
  assert.equal(passes.$('scale').closest('label').hidden,true);
  const before=passPosts;
  choice='cancel';await passes.generate();assert.equal(passPosts,before);
  choice='send';await passes.generate();assert.equal(passPosts,before+1);assert(passes.job);
  await passes.poll();assert.equal(passes.job,null);assert.equal(passPosts,before+1);
  assert.equal(passes.state.view,role);assert.equal(passes.result.passFiles[role].filename,'master.mov');
  assert.match(passes.$('save-'+role).textContent,/ProRes MOV/);
}
passes.$('credit-pass').value='roto';await passes.$('credit-pass').onchange();
assert.equal(passes.sharedPass,'');assert.equal(passes.creditStatus().state,'ready',passes.creditStatus().reason);
assert.equal(passes.$('scale').closest('label').hidden,false);
passes.useLocal();assert.equal(passes.$('pass-controls').hidden,false);
assert.deepEqual(passes.config().passes,original.passes);assert.equal(passes.config().processingScale,original.processingScale);
passes.dispose();
console.log('Video utility credits, media boundaries, review, delivery and dropped receipt recovery passed.');
