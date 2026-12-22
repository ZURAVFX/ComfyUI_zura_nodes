import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {RippleWorkspace} from '../web/studio_ripple.js';
import {installRippleJobs} from '../web/studio_ripple_jobs.js';
import {sharedRipplePlan} from '../web/studio_ripple_shared.js';
import {PaintVFXWorkspace} from '../web/studio_paint_vfx.js';
import {memoryStorage} from '../web/studio_storage.js';

const {document,window}=parseHTML('<html><head></head><body><main></main></body></html>');
const localStorage=memoryStorage();
Object.assign(globalThis,{document,window,localStorage,location:new URL('http://localhost:8188/')});
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{
  configurable:true,get(){return [...this.options].find(o=>o.selected)?.value||this.options[0]?.value||'';},
  set(value){for(const option of this.options)option.selected=option.value===String(value);},
});
for(const name of ['pause','play','load'])window.HTMLElement.prototype[name]=()=>{};
let confirmed=false,review='',posts=[],status='running',stale;
globalThis.confirm=text=>{review=text;return confirmed;};
window.HTMLElement.prototype.showModal=function(){review=this.textContent;this.close(confirmed?'send':'cancel');};
window.HTMLElement.prototype.close=function(value){this.returnValue=value;this.dispatchEvent(new window.Event('close'));};
const ok=data=>({ok:true,json:async()=>data});
const owner={studio:{host:{kind:'comfy'}},root:document.querySelector('main'),app:{},mode:'relight',
  fetch:async path=>{assert.notEqual(path,'/prompt');return {};},
  api:{apiURL:p=>p,async fetchApi(url,options){
    assert.equal(options.mode,'same-origin');assert.equal(options.skipStatusRetry,true);
    if(url.includes('/config?'))return ok({configured:true});
    if(url.endsWith('/preflight')){
      stale?.();
      return ok({configured:true,engine:'ltx',nodeCount:1,sharedNodeCount:25,sharedBytes:2048,sharedMediaCount:1,fingerprint:'b'.repeat(64)});
    }
    const id=url.split('/').at(-1);
    if(options.method==='POST'){
      const body=JSON.parse(options.body);assert.equal(body.confirmSpend,true);assert.equal(body.confirmUpload,true);
      posts.push(body.graph);throw Error('Receipt lost after submission');
    }
    return ok({id,status,file:{filename:'master.mov',type:'output',preview:{filename:'preview.mp4',type:'output'}}});
  }}};
const w=new RippleWorkspace(owner,{intent:'relight'});installRippleJobs(w);w.startPolling=()=>{};
w.closed=false;w.state.engine='ltx';
w.setSource({kind:'video',path:'C:/shots/test.mov',name:'test.mov',width:512,height:512,fps:25,frames:17,resolved_colour:'rec709_oetf'});
w.state.anchors=[{id:'a',frame:0,file:'C:/shots/edit.png'}];w.render();w.$('render-cloud').click();
assert.equal(w.sharedMode,true);assert.equal(w.$('generate').disabled,false);
assert.throws(()=>sharedRipplePlan({...w.config(),engine:'h3'},w.source),/WepeNerd/);
assert.throws(()=>sharedRipplePlan({...w.config(),processingView:{}},w.source),/SDR/);
await w.generate();assert.equal(posts.length,0);assert.match(review,/Original audio stays/);
confirmed=true;stale=()=>{w.$('prompt').value='changed';};
await w.generate();assert.equal(posts.length,0);stale=null;
await w.generate();assert.equal(posts.length,1);
assert.equal(posts[0].ripple.fps,25);assert.equal(posts[0].ripple.intent,'relight');
assert.equal(JSON.parse(localStorage.getItem(w.storageKey)).job.id,w.job.id);
await w.poll();assert.equal(w.job.remoteRunning,true);status='succeeded';await w.poll();
assert.equal(w.result.master.filename,'master.mov');assert.equal(w.job,null);assert.equal(posts.length,1);
w.dispose();

owner.mode='paint_vfx';const v=new PaintVFXWorkspace(owner);v.startPolling=()=>{};v.active=true;
v.state.prompt='Red smoke';v.state.keys=[0,120].map(frame=>({frame,painted:true,image:{file:'zura_paint_vfx/key_'+frame+'_'+crypto.randomUUID()+'.png'}}));
await v.$('shared').onclick();assert.equal(v.sharedMode,true);assert.equal(v.$('generate').disabled,false);
confirmed=false;await v.generate();assert.equal(posts.length,1);assert.match(review,/flattened background/);
confirmed=true;stale=()=>v.deactivate();await v.generate();assert.equal(posts.length,1);stale=null;v.active=true;
await v.generate();assert.equal(posts.length,2);assert.equal(posts[1].paint_control.prompt,'ainvfxfluid, Red smoke');
await v.poll();assert.equal(v.result.file.filename,'master.mov');assert.equal(v.job,null);
assert.equal(v.items.length,1);assert.equal(posts.length,2);
v.close();
console.log('Shared LTX video reviews, stale edits, dropped receipts and result recovery passed.');
