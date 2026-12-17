import assert from 'node:assert/strict';
import {cloudCredentials, runCloud} from '../web/studio_h3_cloud.js';
import {hasCreditSession, queueCreditPrompt} from '../web/studio_credit_session.js';

globalThis.location=new URL('http://127.0.0.1:18198/?zura=core');
const requestId='741a173e-7b1d-4c90-9ce5-db985b800c01';
const graph={render:{class_type:'ComfyCloudMiniMaxH3TextToVideoNode',inputs:{prompt:'An empty stage'}}};
const workflow={extra:{zuraCreditRequest:requestId}};
const api={
  clientId:'studio-test',apiURL:path=>'/api'+path,
  get authToken(){throw Error('Never read the global queue token');},
  get apiKey(){throw Error('Never read the global API key');},
  getRequestAuthHeaders:async()=>({'x-api-key':'not-a-session'}),
  fetchApi:async()=>assert.fail('Must not request a render without sign-in')
};
assert.equal(await hasCreditSession(api),false);
await assert.rejects(queueCreditPrompt(api,graph,workflow), {status:401});
await assert.rejects(runCloud(api,{mode:'viewport'},()=>true),{status:401});
assert.deepEqual(await cloudCredentials(api,async()=>({
  getWorkspaceAuthHeader:async()=>({Authorization:'Bearer desktop-session'})
})),{auth_token_comfy_org:'desktop-session'});
assert.deepEqual(await cloudCredentials(api,async()=>({getWorkspaceAuthHeader:async()=>null})),{});
let account='current';
api.getRequestAuthHeaders=async()=>({Authorization:'Bearer '+account});
assert.equal(await hasCreditSession(api),true);
const local=api.apiURL;
api.apiURL=path=>'https://example.org/api'+path;
await assert.rejects(queueCreditPrompt(api,graph,workflow),{status:403});
await assert.rejects(runCloud(api,{mode:'viewport'},()=>true),{status:403});
api.apiURL=local;
let posts=0;
api.fetchApi=async(path,opts)=>{
  posts++;
  assert.equal(path,'/prompt');
  assert.equal(opts.skipStatusRetry,true);
  assert.equal(opts.redirect,'error');
  assert.equal(opts.mode,'same-origin');
  assert.deepEqual(JSON.parse(opts.body),{
    client_id:api.clientId,prompt_id:requestId,prompt:graph,
    extra_data:{auth_token_comfy_org:'current',comfy_usage_source:'comfyui-frontend',extra_pnginfo:{workflow}}
  });
  return Response.json({prompt_id:requestId,number:1});
};
assert.deepEqual(await queueCreditPrompt(api,graph,workflow),{prompt_id:requestId});
assert.equal(posts,1);
assert.doesNotMatch(JSON.stringify({graph,workflow}),/current|desktop-session/);
api.fetchApi=async()=>{posts++;throw Error('current');};
await assert.rejects(queueCreditPrompt(api,graph,workflow),e=>!e.message.includes('current')&&!e.status);
assert.equal(posts,2,'a missing receipt must never trigger a second POST');
api.fetchApi=async()=>Response.json({error:'current'},{status:400});
await assert.rejects(queueCreditPrompt(api,graph,workflow),e=>e.status===400&&!e.message.includes('current'));
api.fetchApi=async()=>Response.json({});
await assert.rejects(queueCreditPrompt(api,graph,workflow),/incomplete receipt/);

let choice='cancel',onReview=()=>{};
globalThis.document={
  body:{append(){}},
  createElement:()=>({
    setAttribute(){},append(){},remove(){},addEventListener(event,fn){this[event]=fn;},
    showModal(){onReview();this.returnValue=choice;this.close();}
  })
};
const prefix='/zura/studio/h3-cloud/';
const quote={id:'q',usd:'0.25',duration:5,seconds:5,ratio:'16:9',resolution:'768P',size:'1280 × 720'};
const shot={mode:'viewport',project:'demo'};
const events=[];
api.fetchApi=async(path,opts)=>{
  events.push(path);
  if(path===prefix+'quote'){
    assert.deepEqual(JSON.parse(opts.body),{...shot,auth_token_comfy_org:'current'});
    assert.equal(opts.redirect,'error');
    return Response.json(quote);
  }
  if(path===prefix+'q/submit'){
    assert.equal(opts.skipStatusRetry,true);
    assert.deepEqual(JSON.parse(opts.body),{auth_token_comfy_org:'current'});
    throw Error('Lost response');
  }
  if(path===prefix+'q')return Response.json({id:'q'});
  if(path==='/zura/studio/projects/demo')return Response.json({id:'demo',phase:'working'});
  assert.fail('Unexpected request');
};
const run=()=>runCloud(api,shot,()=>true,id=>events.push('saved-'+id));
assert.equal(await run(),null);
assert.deepEqual(events.splice(0),[prefix+'quote']);
choice='send';
quote.min_usd='0.50';
await assert.rejects(run(),/verify the Comfy quote/);
assert.deepEqual(events.splice(0),[prefix+'quote']);
delete quote.min_usd;
onReview=()=>{account='another';};
await assert.rejects(run(),/session changed/);
assert.deepEqual(events.splice(0),[prefix+'quote']);
account='current';
onReview=()=>{};
assert.deepEqual(await run(),{id:'demo',phase:'working'});
assert.deepEqual(events,[prefix+'quote','saved-q',prefix+'q/submit',prefix+'q','/zura/studio/projects/demo']);
console.log('Verified Comfy sign-in, queue payload, no key fallback, quote cancellation, account changes and single-submit recovery.');
