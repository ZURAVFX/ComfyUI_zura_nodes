import assert from 'node:assert/strict';
import {test} from 'node:test';
import {SwitchXWorkspace} from '../web/studio_switch_x.js';
import {cancelColab} from '../web/studio_switch_x_colab.js';

const root='/zura/colab/switchx';
const graph={save:{class_type:'SaveVideo',inputs:{video:['video',0]}}};

function workspace(respond) {
  const fields=new Map(), calls=[];
  return Object.assign(Object.create(SwitchXWorkspace.prototype), {
    config:{method:'native',source:'source.mov',refs:[],prompt:'Make the room blue'},
    owner:{},calls,
    $(key){if(!fields.has(key))fields.set(key,{});return fields.get(key);},
    async fetch(path,body){calls.push({path,body});return respond(path,body,this);},
    async buildWideGraph(){this.graphBuilds=(this.graphBuilds||0)+1;return graph;},
    message(value){this.lastMessage=value;},render(){},save(){return true;},
    startPolling(){this.timer=true;},stopPolling(){this.timer=false;}
  });
}

test('submits selected SwitchX graph to Colab and adopts locally returned master and preview',async()=>{
  const master={filename:'shot.mov',subfolder:'Zura Colab',type:'output'};
  const preview={filename:'shot.mp4',subfolder:'Zura Colab',type:'output'};
  const ws=workspace((path,body)=>{
    if(path.endsWith('/status'))return {ready:true};
    if(path.endsWith('/jobs'))return {id:body.request_id};
    return {state:'complete',output:master,preview};
  });
  await ws.run(true);
  assert.equal(ws.job.backend,'colab');
  assert.equal(ws.calls[1].path,root+'/jobs');
  assert.deepEqual(ws.calls[1].body.prompt,graph);
  assert.equal(ws.job.prompt,undefined);
  await ws.poll();
  assert.deepEqual(ws.result,{master,preview});
  assert.equal(ws.view,'result');
  assert.equal(ws.job,null);
  assert.equal(ws.timer,false);
  assert.equal(ws.calls.some(c=>c.path==='/prompt'),false);
});

test('unavailable Colab reveals setup and leaves the local queue alone',async()=>{
  const ws=workspace(()=>({ready:false,message:'Sign in on your workstation'}));
  await ws.run(true);
  assert.equal(ws.$('colab-setup').open,true);
  assert.equal(ws.lastMessage,'Sign in on your workstation');
  assert.equal(ws.graphBuilds,undefined);
  assert.deepEqual(ws.calls.map(c=>c.path),[root+'/status']);
});

test('disconnected submission retries the identical UUID and payload after a missing local record',async()=>{
  const ids=[];let polls=0;
  const ws=workspace((path,body)=>{
    if(path.endsWith('/status'))return {ready:true};
    if(path.endsWith('/jobs')){
      ids.push(body.request_id);
      assert.deepEqual(body.prompt,graph);
      if(ids.length===1)throw new TypeError('Network interrupted');
      return {id:body.request_id};
    }
    if(++polls===1)throw Object.assign(new Error('Not found'),{status:404});
    return {state:'failed',message:'Runtime disconnected'};
  });
  await ws.run(true);
  assert.deepEqual(ws.job.prompt,graph);
  await ws.poll();
  assert.deepEqual(ids,[ids[0],ids[0]]);
  await ws.poll();
  assert.equal(ws.job,null);
  assert.equal(ws.lastMessage,'Runtime disconnected');
});

test('a missing record after Cancel retries cancellation across reload without resubmitting',async()=>{
  const missing=()=>{throw Object.assign(new Error('Not found'),{status:404});};
  const ws=workspace(path=>{
    if(path.endsWith('/status'))return {ready:true};
    if(path===root+'/jobs')throw new TypeError('Network interrupted');
    return missing();
  });
  await ws.run(true);
  const id=ws.job.id;
  await cancelColab(ws);
  assert.equal(ws.job.cancelRequested,true);
  assert.equal(ws.job.prompt,undefined);
  assert.match(ws.lastMessage,/Waiting to confirm Colab cancellation/);
  assert.deepEqual(ws.calls.map(call=>call.path),[root+'/status',root+'/jobs',root+'/jobs/'+id+'/cancel']);
  const resumed=workspace(path=>path.endsWith('/cancel') ? {state:'cancelled'} : missing());
  resumed.job=JSON.parse(JSON.stringify(ws.job));
  await resumed.poll();
  assert.deepEqual(resumed.calls.map(call=>call.path),[root+'/jobs/'+id,root+'/jobs/'+id+'/cancel']);
  assert.equal(resumed.job,null);
  assert.match(resumed.lastMessage,/cancelled/);
});

test('a late Submit acknowledgement cannot replace a completed cancellation',async()=>{
  let reply, started;
  const sending=new Promise(resolve=>{started=resolve;});
  const ws=workspace((path,body)=>{
    if(path.endsWith('/status'))return {ready:true};
    if(path.endsWith('/cancel'))return {state:'cancelled'};
    return new Promise(resolve=>{reply=()=>resolve({id:body.request_id});started();});
  });
  const submitting=ws.run(true);
  await sending;
  await cancelColab(ws);
  reply();
  await submitting;
  assert.equal(ws.job,null);
  assert.equal(ws.timer,false);
  assert.match(ws.lastMessage,/cancelled/);
});

test('AE, HDR and Environment Swap cannot accidentally submit an SDR render',async()=>{
  const ws=workspace(()=>{throw Error('Unexpected request');});
  ws.owner.studio={aeSession:{}};
  await ws.run(true);assert.match(ws.lastMessage,/standalone/);
  delete ws.owner.studio;
  ws.owner.outputSettings={delivery:{output:'hdr'}};
  await ws.run(true);assert.match(ws.lastMessage,/SDR/);
  ws.config.method='environment';
  await ws.run(true);assert.match(ws.lastMessage,/Zura SwitchX/);
  assert.equal(ws.calls.length,0);
});
