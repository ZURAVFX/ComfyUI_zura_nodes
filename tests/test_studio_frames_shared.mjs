import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {FrameVideoWorkspace} from '../web/studio_frames.js';
import {sharedFramePlan} from '../web/studio_frames_shared.js';
import {memoryStorage} from '../web/studio_storage.js';
import {endpointRecipe} from '../web/video_recipe_catalog.js';

const first={file:'zura_frames/start.png',filename:'start.png',subfolder:'zura_frames',width:512,height:288};
const last={...first,file:'zura_frames/end.png',filename:'end.png'};
const sample={first,last,engine:'h3',fps:24,frames:73,steps:8,seed:0,width:512,height:288,hdrOutput:'sdr',prompt:'A rising moon'};
for(const engine of ['h3','ltx','wan']){
  const cap=endpointRecipe(engine);
  for(const end of [null,last]){
    const config={...sample,engine,last:end,frames:cap.defaultFrames,steps:engine==='h3'?8:cap.defaultSteps};
    const {graph,summary}=sharedFramePlan(config);
    assert.deepEqual(graph,cap.build(config,undefined,{shared:true}),'Shared uses the pinned worker recipe before cloud asset binding');
    if(engine==='h3'){
      assert.match(graph.model.inputs.unet_name,/fl2va/);
      assert.equal(graph.turbo.class_type,'LoraLoaderModelOnly');
      assert.equal(graph.sparse,undefined);
      assert.equal(graph.scheduler.inputs.steps,8);
      assert.match(cap.build(config).model.inputs.unet_name,/fl2va/);
      assert.match(cap.build(config).turbo.inputs.lora_name,/768p/);
      assert.doesNotMatch(graph.turbo.inputs.lora_name,/768p/);
    }
    assert.equal(Object.values(graph).filter(node=>node.class_type==='LoadImage').length,end?2:1);
    assert.match(summary,cap.generatesAudio?/Generated audio/:/Silent video/);
  }
}
for(const patch of [{first:null},{last:{...last,width:0}},{first:{...first,filename:'other.png'}},
  {first:{...first,subfolder:'zura_director'}},{first:{...first,file:'zura_frames/foo\\x.png',filename:'foo\\x.png'}},
  {first:{...first,type:'output'}},{first:{...first,asset_kind:'hdr_endpoint'}},{first:{...first,width:20000}},
  {audio:{}},{audioEnabled:true},{custom_loras:[{}]},{engine:'wan',wan_low_loras:[{}],steps:4,frames:81},
  {fast:true},{twoStage:true},{hdrOutput:'hdr'},{frames:109},{fps:25},{prompt:''},
  {engine:'other'},{ae_frame_contract:{}}])assert.throws(()=>sharedFramePlan({...sample,...patch}),JSON.stringify(patch));

const {window,document}=parseHTML('<html><body></body></html>');
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(v){for(const opt of this.options)opt.toggleAttribute('selected',opt.value===String(v));}});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{configurable:true,get(){return this.hasAttribute('checked');},set(v){this.toggleAttribute('checked',!!v);}});
window.HTMLElement.prototype.pause=()=>{};
window.HTMLElement.prototype.showModal=function(){this.open=true;};
window.HTMLElement.prototype.close=function(v){this.returnValue=v;this.open=false;this.dispatchEvent(new window.Event('close'));};
const localStorage=memoryStorage();
Object.assign(globalThis,{window,document,localStorage,location:new URL('http://127.0.0.1:8188/')});
const root='/zura/studio/director/shared';
const key='zura-first-last-v1';
let posts=[],engine='h3',remote={},configured=true,broken=false,requests=[];
const response=payload=>({ok:true,json:async()=>payload});
const api={apiURL:path=>'/api'+path,addEventListener(){},async fetchApi(path,opts){
  const body=opts.body&&JSON.parse(opts.body);
  requests.push(path);
  assert.ok(path.startsWith(root+'/'));
  assert.equal(opts.redirect,'error');
  if(path.startsWith(root+'/config'))return response({configured,reason:'Check your CLI sign-in.'});
  if(path.endsWith('/preflight')){
    const count=Object.keys(body.graph).length;
    return response({configured:true,engine,nodeCount:count,sharedNodeCount:count,sharedMediaCount:2,sharedBytes:100,
      fingerprint:broken?'':'a'.repeat(64)});
  }
  if(path.endsWith('/recover')||path.endsWith('/cancel')){
    assert.deepEqual(body,{});
    return response({id:path.split('/').at(-2),status:'queued'});
  }
  if(opts.method==='POST'){
    assert.ok(body.confirmUpload&&body.confirmSpend);
    assert.equal(body.fingerprint,'a'.repeat(64));
    const saved=JSON.parse(localStorage.getItem(key));
    assert.equal(saved.job.id,path.split('/').at(-1),'Receipt persisted before submission');
    assert.equal(saved.job.config.sharedCloud,true);
    assert.ok(!saved.job.graph);
    posts.push(body);throw Error('Response lost');
  }
  return response(remote);
}};
const owner={api,studio:{host:{kind:'comfy'}},app:{},root:document.body,sharedSetup:{sync(){}},async fetch(){return {};}};
function workspace(){
  const ui=new FrameVideoWorkspace({...owner,root:document.createElement('section')});
  document.body.append(ui.owner.root);
  ui.startPolling=()=>{};ui.stopPolling=()=>{};
  ui.availability={ready:false,missing:['Local model']};
  return ui;
}
const choose=index=>document.querySelector('dialog').querySelectorAll('button')[index].click();
for(engine of ['h3','ltx','wan']){
  localStorage.removeItem(key);posts=[];configured=false;
  const ui=workspace();
  ui.assets={first,last};ui.$('prompt').value=sample.prompt;ui.$('random').checked=false;
  ui.$('engine').value=engine;ui.$('engine').onchange();ui.applyResolutionChoice();
  if(engine==='h3'){
    assert.equal(ui.config().steps,10);
    const slider=ui.h3Quality.querySelector('input');slider.value='16';slider.onchange();
    assert.equal(ui.config().steps,40);
  }
  const before=ui.config(),hosted=engine==='h3'?{...before,steps:8}:before;
  await ui.$('shared').onclick();
  assert.equal(ui.$('target').hidden,false);
  assert.equal(ui.$('cloud').hidden,engine==='wan');
  assert.equal(ui.$('generate').textContent,'Recheck cloud');
  assert.equal(ui.$('generate').disabled,false);
  assert.equal(ui.$('shared').getAttribute('aria-pressed'),'true');
  assert.equal(ui.$('local').getAttribute('aria-pressed'),'false');
  configured=true;
  await ui.generate();
  assert.equal(ui.sharedStatus().state,'ready',ui.sharedStatus().reason);
  assert.equal(ui.$('generate').disabled,false);
  assert.deepEqual(ui.config(),hosted);
  if(engine==='h3'){
    assert.equal(ui.h3Quality.hidden,true);
    assert.equal(ui.$('steps').closest('label').hidden,false);
    ui.$('steps').value='20';assert.equal(ui.config().steps,20);
    ui.$('steps').value='8';
  }
  assert.equal(ui.$('model-downloads').hidden,true);
  assert.equal(ui.$('length').closest('label').hidden,false);
  assert.equal(ui.$('shared-director').hidden,true);
  broken=true;await ui.generate();broken=false;
  assert.ok(!document.querySelector('dialog'));assert.equal(posts.length,0);
  let promise=ui.generate();await settle();
  assert.match(document.querySelector('dialog').textContent,/full images/);
  assert.equal(posts.length,0);
  choose(0);await promise;assert.equal(posts.length,0);
  promise=ui.generate();await settle();ui.$('prompt').value='Changed shot';choose(1);await promise;
  assert.equal(posts.length,0);ui.$('prompt').value=sample.prompt;
  promise=ui.generate();await settle();await ui.generate();
  assert.equal(document.querySelectorAll('dialog').length,1);
  choose(1);await promise;
  assert.equal(posts.length,1);
  assert.deepEqual(posts[0].graph,endpointRecipe(engine).build(hosted,undefined,{shared:true}));
  const id=ui.job.id;ui.close();
  const resumed=workspace();
  assert.equal(resumed.sharedMode,true);assert.equal(resumed.creditMode,false);
  remote={id,status:'unknown',canRecover:true,message:'Retry the output'};
  await resumed.poll();
  assert.equal(resumed.$('recover').hidden,false);
  await resumed.$('recover').onclick();
  assert.equal(requests.at(-1),root+'/jobs/'+id+'/recover');
  remote={id,status:'queued',message:'Queued'};await resumed.poll();
  globalThis.confirm=()=>true;await resumed.cancel();delete globalThis.confirm;
  assert.equal(requests.at(-1),root+'/jobs/'+id+'/cancel');
  remote={id,status:'running',message:'Rendering'};await resumed.poll();
  let opened;globalThis.open=url=>opened=url;await resumed.cancel();delete globalThis.open;
  assert.equal(opened,'https://cloud.comfy.org/');
  remote={id,status:'succeeded',file:{type:'output',subfolder:'director_cloud/test',filename:'director.mov',preview:{filename:'director_preview.mp4',subfolder:'director_cloud/test',type:'output'}}};
  await resumed.poll();
  assert.equal(resumed.items.length,1);assert.equal(resumed.job,null);
  assert.match(resumed.$('takes').textContent,/Shared cloud/);
  assert.match(resumed.$('result').src,/director_preview/);
  assert.equal(posts.length,1,'Recovery never repeats a paid submission');
  resumed.$('local').click();assert.ok(!resumed.sharedMode&&!resumed.creditMode);
  assert.deepEqual(resumed.config(),before);
  resumed.close();
}
console.log('Three native shared frame engines verified offline: graph parity, timing, review, storage, cancel and recovery.');
