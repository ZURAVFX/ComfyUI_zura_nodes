import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {runCloud} from '../web/studio_h3_cloud.js';
import {memoryStorage} from '../web/studio_storage.js';
import {layoutGuideCount,pendingViewport,recoverViewport,recoverViewportVideo,submitViewport,viewportBlocker} from '../web/studio_viewport_credits.js';

for(const fps of [24000/1001,25,30000/1001]){
  const source={fps,duration:Math.round(fps)*2/fps};
  assert.equal(layoutGuideCount(source,{length_mode:'original'}),48);
  assert.equal(layoutGuideCount(source,{length_mode:'custom',start:3/fps,duration:Math.round(fps)/fps}),24);
}

const {document,window}=parseHTML('<html><body></body></html>');
globalThis.document=document;
globalThis.localStorage=memoryStorage();
globalThis.location=new URL('http://127.0.0.1:8188/');
const choices=[],events=[],reviews=[];
let duringReview=()=>{};

window.HTMLElement.prototype.showModal=function(){
  const buttons=[...this.querySelectorAll('button')];
  const expected=choices.shift(),target=buttons.find(b=>b.textContent===expected);
  assert.ok(target,'No approval expected for '+this.textContent);
  events.push(expected);
  reviews.push(this.textContent);
  duringReview();
  target.click();
};
window.HTMLElement.prototype.close=function(value){
  this.returnValue=value;
  this.dispatchEvent(new window.Event('close'));
};
const fresh={id:'shot',updated:123,phase:'new',actions:[]};
const accepted={id:'shot',phase:'working',actions:[{id:'q',cloud:true}]};
let connectionLost=false,submitted=0;
const api={
  apiURL:path=>'/api'+path,
  getRequestAuthHeaders:async()=>({Authorization:'Bearer session-fixture'}),
  async fetchApi(path,options){
    if(path.endsWith('/quote')){
      events.push('quote');
      assert.deepEqual(JSON.parse(options.body),{mode:'viewport',project:'shot',updated:123,auth_token_comfy_org:'session-fixture'});
      return Response.json({id:'q',duration:4,seconds:2,usd:'0.35',ratio:'16:9',resolution:'768P',size:'1280 × 720'});
    }
    if(path.endsWith('/q/submit')){
      submitted++;
      assert.equal(pendingViewport(studio),'q','persist a recoverable receipt before submitting');
      events.push('submit');
      if(connectionLost)throw Error('Lost connection');
      return Response.json(accepted);
    }
    if(path.endsWith('/q')&&connectionLost)throw Error('Lost receipt');
    assert.fail('Unexpected request '+path);
  }
};
const studio={
  api,project:fresh,storage:localStorage,container:document.body,
  source:{duration:9},references:[{}],viewportStillAsset:()=>null,hasLook:()=>true,render(){},
  config:{seed:28,h3_viewport_guide:'reference',duration:9},
  request:async path=>{assert.equal(path,'/projects/shot');return accepted;}
};
assert.equal(viewportBlocker(studio),'');
studio.viewportFootage={duration:7};
assert.match(viewportBlocker(studio),/15 seconds in total/);
studio.viewportFootage={duration:1};
assert.match(viewportBlocker(studio),/1.8/);
studio.viewportFootage=null;
studio.references=[{width:128,height:128}];
assert.match(viewportBlocker(studio),/256/);
studio.references=[{width:4096,height:1024}];
assert.match(viewportBlocker(studio),/aspect ratio/);
studio.references=[{width:1024,height:512}];
assert.equal(viewportBlocker(studio),'');
const send='Send and check price',spend='Spend credits and render';
const active=()=>true;
const run=()=>submitViewport(studio,runCloud,active);
choices.push('Cancel');
studio.config.viewport_audio='reference';
studio.audio={duration:10};
await run();
assert.deepEqual(events.splice(0),['Cancel']);
assert.match(reviews.at(-1),/soundtrack stays on this computer/);
assert.doesNotMatch(reviews.at(-1),/· soundtrack/);
studio.audio=null;
studio.config.viewport_audio='generate';
choices.push(send);
duringReview=()=>{studio.project={...fresh,updated:124};};
await assert.rejects(run(),/shot changed/);
assert.deepEqual(events.splice(0),[send],'Stale consent cannot upload media from an updated project');
studio.project=fresh;
duringReview=()=>{};
choices.push(send,'Cancel');
await run();
assert.deepEqual(events.splice(0),[send,'quote','Cancel']);
assert.equal(pendingViewport(studio),null);
studio.storage=memoryStorage();
await assert.rejects(run(),/browser storage/);
assert.equal(submitted,0);
studio.storage=localStorage;
choices.push(send,spend);
connectionLost=true;
await assert.rejects(run(),/Check Comfy usage/);
assert.equal(submitted,1);
assert.equal(pendingViewport(studio),'q');
assert.equal(localStorage.length,1);
assert.equal(localStorage.getItem(localStorage.key(0)),'q');
await assert.rejects(run(),/previous request/);
const reopened={...studio};
await recoverViewport(reopened,active);
assert.deepEqual(reopened.project,accepted);
assert.equal(submitted,1);
assert.equal(pendingViewport(studio),null);
connectionLost=false;
choices.push(send,spend);
await run();
assert.equal(submitted,2);
assert.deepEqual(studio.project,accepted);
assert.equal(localStorage.length,0);
assert.equal(document.querySelectorAll('dialog').length,0);
console.log('Viewport verified with simulated requests: transfer consent, price review, durable receipt, recovery and duplicate prevention.');

// A failed download is separate from a lost submit reply. It is never
// permitted to send a quote, references or a second render.
const failed={id:'b'.repeat(32),updated:798,phase:'error',error:'Unexpected cloud video host.',
  actions:[{id:'a'.repeat(32),stage:'h3',state:'failed',paid:true,cloud:true}]};
const recovering={...failed,phase:'working',error:null,actions:[{...failed.actions[0],state:'running'}]};
const attempts=[];
let react=()=>Response.json(recovering),signedIn=true;
const rescue={...studio,project:failed,viewportSession:'active',message(){},
  viewportRecovery(){return this.project?.phase==='error'?this.project.actions.at(-1):null;},
  api:{apiURL:path=>'/api'+path,getRequestAuthHeaders:async()=>signedIn?{Authorization:'Bearer active'}:{},
    async fetchApi(path,options){
      attempts.push(path);
      assert.equal(path,'/zura/studio/h3-cloud/'+failed.actions[0].id+'/recover');
      assert.equal(options.method,'POST');
      assert.equal(options.skipStatusRetry,true);
      assert.equal(options.redirect,'error');
      assert.deepEqual(JSON.parse(options.body),{project:failed.id,updated:798,auth_token_comfy_org:'active'});
      return react();
    }}
};
const fetchVideo=()=>recoverViewportVideo(rescue,active);
await fetchVideo();
assert.deepEqual(rescue.project,recovering);
await fetchVideo();
assert.equal(attempts.length,1,'a working project is never recovered twice');
rescue.project=failed;
signedIn=false;
await assert.rejects(fetchVideo(),/Sign in/);
assert.equal(rescue.viewportSession,'signed-out');
assert.equal(attempts.length,1);
signedIn=true;
rescue.viewportSession='active';
await recoverViewportVideo(rescue,()=>false);
assert.equal(attempts.length,1,'a switched shot cancels recovery before sending');
react=()=>Response.json({...recovering,id:'c'.repeat(32)});
await assert.rejects(fetchVideo(),/saved shot changed/);
assert.equal(rescue.project,failed);
react=()=>{throw Error('lost recovery reply');};
rescue.request=async path=>{assert.equal(path,'/projects/'+failed.id);return recovering;};
await fetchVideo();
assert.deepEqual(rescue.project,recovering);
assert.equal(attempts.length,3,'lost replies are resolved with one local status check');
rescue.project=failed;
react=()=>Response.json({error:'This job cannot be recovered.'},{status:400});
await assert.rejects(fetchVideo(),/cannot be recovered/);
assert.equal(rescue.project,failed);
assert.equal(localStorage.length,0);
console.log('Viewport paid result recovery verifies receipt identity, fresh sign-in and zero resubmissions.');

// Layout to Render uses its own Router model, not the H3 four-second minimum.
// This fixture never contacts a provider.
{
  const shot={...fresh,id:'ltx-shot',actions:[]};
  const layout={...studio,project:shot,source:{asset_kind:'video',width:1280,height:720,duration:2},
    references:[],readyAsset:{asset_kind:'image',width:1280,height:720},lookMode:'ready',audio:null,
    config:{engine:'local',workflow_mode:'viewport',start:0,duration:2,resolution:1280,viewport_keyframes:[]}};
  assert.equal(viewportBlocker(layout),'');
  for(const patch of [{viewport_character_pose:true},{ltx_output:'hdr'},{viewport_keyframes:[1,2,3,4]},
    {custom_loras:[{}]},{finished_frame_position:'last'},{duration:0},{resolution:512},{viewport_footage_id:'extra'}])
    assert.ok(viewportBlocker(layout,{...layout.config,...patch}),JSON.stringify(patch));
  for(const patch of [{audio:{}},{readyAsset:null},{source:null},{references:[{}]},{viewportFootage:{}}])
    assert.ok(viewportBlocker({...layout,...patch}));
  const calls=[];
  const model='ltx/ltx-video-layout-to-render';
  let quote={id:'layout1',model,provider:'',quoted_provider:'ltx',references:1,
    seconds:2,duration:2,ratio:'16:9',size:'1280 × 720',resolution:'1280×720',
    min_usd:'0.4290',usd:'0.858',pricing:'published'};
  layout.api={...api,async fetchApi(path,opts){
    calls.push(path);
    if(path.endsWith('/quote')){
      assert.equal(JSON.parse(opts.body).mode,'ltx_viewport');
      return Response.json(quote);
    }
    assert.equal(path,'/zura/studio/h3-cloud/layout1/submit');
    assert.equal(pendingViewport(layout),'layout1');
    return Response.json({...shot,phase:'working',actions:[{id:'layout1',stage:'restyle',model,cloud:true}]});
  }};
  const submit=()=>submitViewport(layout,runCloud,active);
  choices.push('Cancel');await submit();assert.deepEqual(calls,[]);
  choices.push(send,'Cancel');await submit();
  assert.deepEqual(calls.splice(0),['/zura/studio/h3-cloud/quote']);
  assert.match(reviews.at(-2),/finished first frame/);
  assert.match(reviews.at(-1),/LTX Layout to Render/);
  assert.match(reviews.at(-1),/not a spending cap/);
  assert.match(reviews.at(-1),/91–182 credits/);
  assert.doesNotMatch(reviews.at(-1),/MiniMax|undefined|4 seconds/);
  quote.model='minimax/minimax-h3';
  choices.push(send);await assert.rejects(submit(),/verify the Comfy quote/);
  assert.deepEqual(calls.splice(0),['/zura/studio/h3-cloud/quote']);
  quote.model=model;choices.push(send,spend);await submit();
  assert.deepEqual(calls,['/zura/studio/h3-cloud/quote','/zura/studio/h3-cloud/layout1/submit']);
  assert.equal(layout.project.phase,'working');
  assert.equal(pendingViewport(layout),null);
  console.log('LTX layout validates inputs, confirms uncapped pricing and binds submission to one model and receipt.');
}
