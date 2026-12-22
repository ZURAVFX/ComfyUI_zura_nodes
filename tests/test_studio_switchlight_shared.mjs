import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {SwitchLightCloud,sharedSwitchLightPlan} from '../web/studio_switchlight_shared.js';
import {memoryStorage} from '../web/studio_storage.js';

const {window,document}=parseHTML('<html><body></body></html>');
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(v){for(const opt of this.options)opt.toggleAttribute('selected',opt.value===String(v));}});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{configurable:true,get(){return this.hasAttribute('checked');},set(v){this.toggleAttribute('checked',!!v);}});
window.HTMLElement.prototype.pause=()=>{};
window.HTMLElement.prototype.showModal=function(){this.open=true;};
window.HTMLElement.prototype.close=function(v){this.returnValue=v;this.open=false;this.dispatchEvent(new window.Event('close'));};
const localStorage=memoryStorage();
Object.assign(globalThis,{window,document,localStorage,location:new URL('http://127.0.0.1:8188/')});
const root='/zura/studio/director/shared';
const key='zura-switchlight-shared-v1';
let posts=[],engine='switchlight',remote={},configured=true,broken=false,requests=[];
const response=payload=>({ok:true,json:async()=>payload});
const api={apiURL:path=>'/api'+path,addEventListener(){},async fetchApi(path,opts){
  if(path==='/zura/studio/upload?kind=video'){
    assert.ok(opts.body instanceof FormData);
    return response({file:'genj_studio/'+'a'.repeat(32)+'/reference.mp4',name:'Demo.mp4',width:1920,height:1080,duration:10,fps:24,has_audio:true});
  }
  const body=opts.body&&JSON.parse(opts.body);
  requests.push(path);
  assert.ok(path.startsWith(root+'/'));
  assert.equal(opts.redirect,'error');
  if(path.startsWith(root+'/config'))return response({configured,reason:'Check your CLI sign-in.'});
  if(path.endsWith('/preflight')){
    const count=Object.keys(body.graph).length;
    return response({configured:true,engine,nodeCount:count,sharedNodeCount:count,sharedMediaCount:1,sharedBytes:100,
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
  const ui=new SwitchLightCloud({...owner,root:document.createElement('section')});
  document.body.append(ui.owner.root);
  ui.startPolling=()=>{};ui.stopPolling=()=>{};
  ui.availability={ready:false,missing:['Local model']};
  return ui;
}
const choose=index=>document.querySelector('dialog').querySelectorAll('button')[index].click();


const ui=workspace();
await ui.checkSharedConnection();
assert.equal(ui.$('generate').disabled,true);
await ui.upload(new File(['local footage'],'Demo.mp4',{type:'video/mp4'}));
assert.equal(ui.$('generate').disabled,false);
assert.equal(Number(ui.$('count').value),200);
ui.$('start').value=10;ui.$('count').value=20;ui.$('start').onchange();
assert.equal(ui.$('video').currentTime,10/24);
const c=ui.config();
const plan=sharedSwitchLightPlan(c);
assert.deepEqual(Object.keys(plan.graph),['switchlight']);
assert.equal(plan.graph.switchlight.start,10);
assert.equal(plan.graph.switchlight.count,20);
assert.equal(plan.mediaCount,1);
assert.ok(!JSON.stringify(plan.graph).includes('Demo.mp4'));
for(const patch of [{frames:0},{frames:201},{start:230},{seed:-1},{source:null}])
  assert.throws(()=>sharedSwitchLightPlan({...c,...patch}));
let promise=ui.generate();await settle();
assert.match(document.querySelector('dialog').textContent,/Frames 10 to 29/);
assert.match(document.querySelector('dialog').textContent,/1 silent clip/);
assert.match(document.querySelector('dialog').textContent,/locally/);
assert.doesNotMatch(document.querySelector('dialog').textContent,/prompt/);
choose(0);await promise;
assert.equal(posts.length,0);
promise=ui.generate();await settle();choose(1);await promise;
assert.equal(posts.length,1);
const id=ui.job.id;ui.close();
const resumed=workspace();
assert.equal(resumed.job.id,id);
remote={id,status:'unknown',canRecover:true};
await resumed.poll();await resumed.$('recover').onclick();
assert.equal(requests.at(-1),root+'/jobs/'+id+'/recover');
remote={id,status:'succeeded',file:{type:'output',subfolder:'test',filename:'normals.mov',preview:{filename:'normals_preview.mp4',subfolder:'test',type:'output'}}};
await resumed.poll();
assert.equal(resumed.items.length,1);
assert.match(resumed.$('download').href,/normals.mov/);
assert.match(resumed.$('video').src,/normals_preview.mp4/);
assert.equal(posts.length,1);
resumed.reset();
assert.equal(resumed.source,null);
resumed.close();
console.log('SwitchLight shared normals review, trim, preview and receipt recovery passed offline.');
