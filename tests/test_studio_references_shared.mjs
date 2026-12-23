import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {ReferenceVideoWorkspace} from '../web/studio_references.js';
import {sharedReferencePlan} from '../web/studio_references_shared.js';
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
const key='zura-reference-video-v1';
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
    return response({configured:true,engine,nodeCount:count,sharedNodeCount:count,sharedMediaCount:4,sharedBytes:100,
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
  const ui=new ReferenceVideoWorkspace({...owner,root:document.createElement('section')});
  document.body.append(ui.owner.root);
  ui.startPolling=()=>{};ui.stopPolling=()=>{};
  ui.availability={ready:false,missing:['Local model']};
  return ui;
}
const choose=index=>document.querySelector('dialog').querySelectorAll('button')[index].click();

const ui=workspace();
const asset=filename=>({file:'zura_references/'+filename,filename,subfolder:'zura_references'});
const image=asset('person.png'),audio=asset('song.wav');
ui.assets={images:[image],videos:[{...asset('dance.mp4'),id:'video',start:1.5,duration:2}],audios:[audio]};
ui.audioDriver='audio:'+audio.file;
ui.firstFrame=image.file;
ui.$('prompt').value='Use <Video 1> for the dance.';
ui.$('random').checked=false;
ui.render();
const localRange=ui.h3Quality.querySelector('input');
localRange.value='16';localRange.onchange();
const local=ui.config();
assert.equal(local.steps,40);
assert.equal(ui.$('target').hidden,false);
assert.equal(ui.$('generate').disabled,true);
assert.equal(requests.length,0,'No cloud requests in Local');
configured=false;
await ui.$('shared').onclick();
assert.equal(ui.$('generate').textContent,'Recheck cloud');
configured=true;
await ui.generate();
assert.equal(ui.$('generate').textContent,'Review render');
assert.equal(ui.$('generate').disabled,false);
assert.equal(ui.$('shared').getAttribute('aria-pressed'),'true');
assert.equal(ui.$('cloud-profile').closest('label').hidden,false);
assert.equal(ui.$('model').closest('label').hidden,true);
assert.equal(ui.$('model-downloads').hidden,true);
assert.equal(ui.config().steps,20);
assert.equal(ui.h3Quality.hidden,true);
assert.equal(ui.sharedStatus().state,'ready');
const c=ui.config(),plan=sharedReferencePlan(c);
assert.match(plan.graph.model.inputs.unet_name,/ref2va/);
assert.equal(plan.graph.turbo,undefined);
assert.equal(plan.mediaCount,4);
assert.equal(plan.graph.vocal_guide.inputs.positive[0],'first_guide');
for(const patch of [{model:'viggle'},{custom_loras:[{}]},{speedup:'progressive'},{fps:30},{steps:9},{ae_frame_contract:{}}])
  assert.throws(()=>sharedReferencePlan({...c,...patch}));
ui.$('cloud-profile').value='turbo';ui.$('cloud-profile').onchange();
assert.equal(ui.config().steps,8);
assert.match(sharedReferencePlan(ui.config()).graph.turbo.inputs.lora_name,/ref2va/);
ui.$('cloud-profile').value='quality';ui.$('cloud-profile').onchange();
broken=true;await ui.generate();broken=false;
assert.equal(document.querySelector('dialog'),null);
let promise=ui.generate();await settle();
const review=document.querySelector('dialog').textContent;
for(const pattern of [/Ref2VA/,/First frame/,/1.5s for up to 2s/,/Follow <Audio 1>/,/song.wav/,/4 prepared reference files/,/spend credits/])assert.match(review,pattern);
choose(0);await promise;
promise=ui.generate();await settle();ui.$('prompt').value='Changed';choose(1);await promise;
assert.equal(posts.length,0);
ui.$('prompt').value=c.prompt;
promise=ui.generate();await settle();await ui.generate();choose(1);await promise;
assert.equal(posts.length,1);
assert.deepEqual(posts[0].graph,plan.graph);
const id=ui.job.id;ui.close();
const resumed=workspace();
assert.equal(resumed.sharedMode,true);
remote={id,status:'unknown',canRecover:true,message:'Retry the output'};
await resumed.poll();
assert.equal(resumed.$('recover').hidden,false);
await resumed.$('recover').onclick();
assert.equal(requests.at(-1),root+'/jobs/'+id+'/recover');
remote={id,status:'succeeded',file:{type:'output',subfolder:'director_cloud/test',filename:'director.mov',preview:{filename:'director_preview.mp4',subfolder:'director_cloud/test',type:'output'}}};
await resumed.poll();
assert.equal(resumed.items.length,1);
assert.match(resumed.$('takes').textContent,/Shared cloud/);
assert.match(resumed.$('result').src,/director_preview/);
assert.equal(posts.length,1);
resumed.$('local').click();
assert.deepEqual(resumed.config(),local);
resumed.close();
console.log('Shared reference review, local settings, audio guidance and receipt recovery verified offline.');
