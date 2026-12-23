import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {reviewDeployment,pollDeployment,cancelDeployment,isSharedJob} from '../web/director_deployment.js';
import {
  bindDirectorCloud, cloudControls, creditPlan, recoverCredits, renderDirectorCloud, startDirectorCloud,
} from '../web/director_cloud.js';

// Reduced from the installed ComfyCloudMiniMaxH3 node schemas. No inventory or session data.
const types=['TextToVideo','ImageToVideo','FirstLastFrameToVideo'].map(k=>'ComfyCloudMiniMaxH3'+k+'Node');
const info={LoadImage:{},ImageFromBatch:{},SaveVideo:{output_node:true}};
for(const [n,type] of types.entries()){
  info[type]={
    api_node:true, python_module:'comfy_api_nodes.nodes_comfy_cloud', output:['VIDEO'],
    description:'Billed at $0.001295/GPU-second (0.27 credits).',
    input:{required:{
      prompt:['STRING',{}],seed:['INT',{min:0}],
      aspect_ratio:['COMBO',{options:['1:1','3:4','2:3','3:2','4:3','16:9','9:16','21:9']}],
      resolution:['COMBO',{options:['480p','720p']}],
      duration_seconds:['INT',{min:5,max:15}],
      ...(n?{first_frame:['IMAGE',{}]}:{}),
    },optional:n===2?{last_frame:['IMAGE',{}]}:{}},
  };
}
const shot={engine:'h3',frames:120,fps:24,width:1280,height:720,prompt:'Empty stage',seed:42,clips:[]};
const first={kind:'image',startFrame:0,endFrame:1,asset:{file:'zura_director/start.png'}};
const last={...first,startFrame:119,endFrame:120,asset:{file:'zura_director/end.jpg'}};
for(const clips of [[],[first],[last,first]]){
  const {graph,summary}=creditPlan({...shot,clips},info,'480p');
  assert.equal(graph.render.class_type,types[clips.length]);
  assert.equal(graph.render.inputs.duration_seconds,5);
  assert.equal(graph.render.inputs.aspect_ratio,'16:9');
  assert.match(summary,/0\.27 credits/);
  for(const key in info[graph.render.class_type].input.required)assert.ok(key in graph.render.inputs,key);
  if(clips.length)assert.equal(graph.read0.inputs.image,first.asset.file);
  if(clips.length===2){
    assert.equal(clips[0],last,'planning must not reorder the draft');
    assert.equal(graph.read1.inputs.image,last.asset.file);
    assert.deepEqual(graph.render.inputs.last_frame,['still1',0]);
  }
  assert.deepEqual(graph.save.inputs.video,['render',0]);
}
assert.equal(creditPlan({...shot,frames:360},info,'720p').graph.render.inputs.duration_seconds,15);
for(const patch of [
  {engine:'ltx'},{ae_frame_contract:true},{sizePreset:'custom'},{fps:30},{frames:119},{frames:121},{frames:361},
  {seed:-1},{prompt:'  '},{clips:[last]},{clips:[first,{...last,startFrame:60,endFrame:61}]},
  ...[{kind:'video'},{kind:'audio'},{strength:0.5},{useOriginal:true},{text:'Cue'},{endFrame:2},
    {asset:{file:'zura_director/../outside.png'}}].map(change=>({clips:[{...first,...change}]})),
]){
  assert.throws(()=>creditPlan({...shot,...patch},info,'720p'),JSON.stringify(patch));
}
assert.throws(()=>creditPlan(shot,info,'1080p'));
assert.throws(()=>creditPlan({...shot,clips:[first]},{...info,LoadImage:null},'480p'));
for(const patch of [{api_node:false},{python_module:'unexpected'},{description:'No rate supplied'}]){
  assert.throws(()=>creditPlan(shot,{...info,[types[0]]:{...info[types[0]],...patch}},'480p'));
}
assert.doesNotMatch(cloudControls,/api.key/i);

// Standalone DOM and network doubles. A dialog stays open until the test clicks a button.
globalThis.location=new URL('http://127.0.0.1:8188/');
globalThis.fetch=()=>{throw Error('Unexpected network access');};
function element(tag){
  const attributes={};
  return {
    tag,children:[],removeAttribute(k){delete attributes[k];delete this[k];},setAttribute(k,v){attributes[k]=v;},getAttribute(k){return attributes[k];},
    append(child){this.children.push(child);},remove(){},showModal(){this.open=true;},
    addEventListener(name,fn){this['on'+name]=fn;},
    close(value){this.open=false;this.returnValue=value;this.onclose();},
  };
}
globalThis.document={createElement:element};
function workspace(){
  const dom={}, $=id=>dom[id]??=element(id);
  $('local-speed').ownerDocument=parseHTML('<html><head></head><body></body></html>').document;
  $('cloud-size').value='480p';
  const ui={
    $,root:element('root'),studio:{host:{kind:'comfy'}},draft:structuredClone(shot),modelInfo:info,
    account:'',posts:[],receipts:[],availability:{ready:false},
    api:{
      getRequestAuthHeaders:async()=>ui.account?{Authorization:'Bearer '+ui.account}:{},
      fetchApi:async(path,opts)=>{
        ui.posts.push({path,body:JSON.parse(opts.body)});
        throw Error('Simulated lost reply');
      },
    },
    config(){return structuredClone(this.draft);},
    busy(){return !!(this.job||this.pendingSubmission||this.submitting);},
    render(){renderDirectorCloud(this);},renderReadiness(){this.render();},
    save(){this.receipts.push(JSON.stringify(this.pendingSubmission||this.job));return true;},
    changeFrames(){this.draft.frames=Number($('frames').value);this.render();},
    message(message){this.note=message;},updateModelRequirements(){this.localChecked=true;},
    stopTimeline(){},startPolling(){this.tracking=true;},stopPolling(){this.tracking=false;},
  };
  bindDirectorCloud(ui);
  ui.render();
  return ui;
}
function choose(ui,index){
  const dialog=ui.root.children.at(-1);
  assert.ok(dialog.open);
  dialog.children.at(-1).children[index].onclick();
}
// Both timeline engines must use the shared route for timed cues. Switching
// and preflight alone cannot upload media or submit a render.
for(const engine of ['h3','ltx']){
  const ui=workspace(),paths=[],payloads=[];
  const graph={director:{inputs:{timeline_data:'synthetic'}},save:{inputs:{}}};
  const build=()=>graph;
  const result={ok:true,json:async()=>({configured:true,engine,nodeCount:2,mediaCount:1,bytes:123,
    sharedNodeCount:6,sharedMediaCount:3,sharedBytes:4*1048576,fingerprint:'a'.repeat(64)})};
  let current=result;
  const route=async(path,opts)=>{
    paths.push(path);
    if(path.includes('/config?'))return {ok:true,json:async()=>({configured:true})};
    if(path.endsWith('/preflight')){payloads.push(JSON.parse(opts.body));return current;}
    assert.match(path,/^\/zura\/studio\/director\/shared\/jobs\//);
    if(path.endsWith('/recover')){assert.deepEqual(JSON.parse(opts.body),{});return current;}
    if(opts.method==='POST'&&!path.endsWith('/cancel')){
      assert.equal(JSON.parse(ui.receipts.at(-1)).id,path.split('/').at(-1),'local tracking starts before upload');
      payloads.push(JSON.parse(opts.body));
      throw Error('Lost response');
    }
    return current;
  };
  ui.api.fetchApi=route;
  ui.draft.engine=engine;ui.draft.frames=101;
  ui.draft.clips=[{kind:'prompt',startFrame:1,endFrame:70,text:'Pan right'},first,
    {kind:'video',startFrame:70,endFrame:101,asset:{filename:'clip.mp4'}},
    {kind:'audio',startFrame:5,endFrame:35,asset:{filename:'sound.wav'}}];
  const before=structuredClone(ui.draft);
  ui.$('cloud-switch').onclick();await settle();
  assert.deepEqual(ui.draft,before);
  assert.deepEqual(paths,['/zura/studio/director/shared/config?engine='+engine]);
  assert.equal(ui.$('cloud-method').value,'full');
  assert.equal(ui.$('generate').textContent,'Review timeline');
  assert.equal(ui.$('cloud-quality').hidden,false);
  assert.equal(ui.$('speed-row').hidden,engine==='ltx');
  assert.equal(ui.$('precision').value,'match');
  assert.equal(ui.$('speed').value,'match');
  ui.$('precision').value='high';ui.$('precision').onchange();
  if(engine==='h3'){ui.$('speed').value='quality';ui.$('speed').onchange();}
  const quality={precision:'high',speed:engine==='h3'?'quality':'match'};
  const cancel=reviewDeployment(ui,build);await settle();
  const dialog=ui.root.children.at(-1);
  assert.ok(dialog.open);
  const text=dialog.children.map(row=>row.textContent).join(' ');
  assert.match(text,/Shared timeline.*101 frames.*4 cues/);
  assert.match(text,/3 media files.*4.0 MB.*uploaded in full/);
  assert.match(text,/Comfy Credits.*No private worker.*final cost is unknown/);
  assert.match(text,engine==='h3'?/20 steps.*FP16 video VAE.*INT8 transformer/:/BF16 distilled transformer/);
  assert.deepEqual(dialog.children.find(row=>row.tag==='ol').children.map(row=>row.textContent),
    ['Still · Frame 0','Direction · Frames 1–69 · Pan right','Sound · Frames 5–34 · sound.wav','Video · Frames 70–100 · clip.mp4']);
  assert.equal(dialog.children.at(-1).children[0].autofocus,true);
  assert.deepEqual(payloads,[{graph,quality}]);
  dialog.close('');await cancel; // Escape
  assert.equal(paths.length,2);
  assert.equal(ui.$('generate').disabled,false);
  // A failed preflight cannot silently submit or reroute.
  current={ok:true,json:async()=>({...await result.json(),sharedBytes:null})};
  await reviewDeployment(ui,build);
  assert.match(ui.note,/missing its upload details/);
  current={ok:true,json:async()=>({...await result.json(),configured:false,reason:'Missing a shared node.'})};
  const missing=reviewDeployment(ui,build);await settle();
  assert.deepEqual(ui.root.children.at(-1).children.at(-1).children.map(b=>b.textContent),['Close','Use Local']);
  choose(ui,0);await missing;
  current=result;
  if(engine==='h3'){
    ui.sharedQuality.h3.speed='match';
    current={ok:true,json:async()=>({...await result.json(),configured:false,reason:'Import the eight-step Ref2VA LoRA'})};
    const unavailable=reviewDeployment(ui,build);await settle();
    assert.deepEqual(ui.root.children.at(-1).children.at(-1).children.map(b=>b.textContent),['Close','Use 20 steps']);
    assert.equal(ui.sharedQuality.h3.speed,'match');
    choose(ui,1);await unavailable;
    assert.equal(ui.sharedQuality.h3.speed,'quality');
    assert.equal(ui.sharedMode,true);
    assert.deepEqual(ui.draft,before);
    assert.match(ui.note,/Review your timeline again/);
    assert.ok(paths.every(path=>!path.includes('/jobs/')));
    current=result;
  }
  const stale=reviewDeployment(ui,build);await settle();
  ui.sharedQuality[engine].precision='match';choose(ui,1);await stale;
  assert.match(ui.note,/shot changed/);
  assert.ok(paths.every(path=>!path.includes('/jobs/')));
  ui.sharedQuality[engine].precision='high';
  const start=reviewDeployment(ui,build);await settle();choose(ui,1);await start;
  assert.deepEqual(payloads.at(-1),{graph,quality,fingerprint:'a'.repeat(64),confirmUpload:true,confirmSpend:true});
  assert.ok(isSharedJob(ui.job));
  assert.deepEqual(ui.job.quality,quality);
  assert.ok(ui.tracking);
  assert.deepEqual(ui.draft,before);
  const resumed=workspace();resumed.job=structuredClone(ui.job);resumed.draft=before;
  resumed.api.fetchApi=route;
  bindDirectorCloud(resumed);resumed.render();
  assert.equal(resumed.sharedMode,true);
  assert.equal(resumed.$('precision').value,'high');
  assert.equal(resumed.$('speed').value,quality.speed);
  assert.equal(resumed.$('precision').disabled,true);
  const id=resumed.job.id;
  current={ok:true,json:async()=>({id,status:'unknown',canRecover:true,message:'Check the original receipt'})};
  await pollDeployment(resumed);
  assert.equal(resumed.$('cloud-recover').hidden,false);
  await resumed.$('cloud-recover').onclick();
  assert.equal(paths.at(-1),'/zura/studio/director/shared/jobs/'+id+'/recover');
  assert.equal(resumed.$('cloud-recover').hidden,true);
  assert.equal(payloads.filter(body=>body.confirmSpend).length,1);
  current={ok:true,json:async()=>({id,status:'running',progress:0.5,message:'Halfway'})};
  await pollDeployment(resumed);
  assert.equal(resumed.$('bar').value,50);
  assert.equal(paths.filter(path=>path.endsWith('/jobs/'+id)).length,3);
  assert.equal(payloads.filter(body=>body.confirmSpend).length,1);
  let queueUrl;
  globalThis.open=url=>{queueUrl=url;};
  await cancelDeployment(resumed);delete globalThis.open;
  assert.equal(queueUrl,'https://cloud.comfy.org/');
  assert.ok(!paths.some(path=>path.endsWith('/cancel')));
  current={ok:true,json:async()=>({id,status:'queued',message:'In queue'})};
  await pollDeployment(resumed);
  globalThis.confirm=()=>true;
  await cancelDeployment(resumed);delete globalThis.confirm;
  assert.equal(paths.at(-1),'/zura/studio/director/shared/jobs/'+id+'/cancel');
  assert.ok(resumed.job);
  current={ok:true,json:async()=>({id,status:'succeeded',file:{filename:'take.mov',type:'output'}})};
  resumed.items=[];resumed.showResult=item=>resumed.result=item;
  await pollDeployment(resumed);
  assert.equal(resumed.job,null);
  assert.equal(resumed.result.config.sharedCloud,true);
  assert.deepEqual(resumed.result.config.quality,quality);
  assert.equal(resumed.result.file.filename,'take.mov');
  assert.equal(payloads.filter(body=>body.confirmSpend).length,1);
  resumed.selectCloudRoute('private');await settle();
  assert.equal(resumed.sharedMode,false);assert.equal(resumed.$('cloud-quality').hidden,true);
  assert.equal(paths.at(-1),'/zura/studio/director/cloud/config?engine='+engine);
  current=result;
  const priv=reviewDeployment(resumed,build);await settle();
  assert.deepEqual(payloads.at(-1),{graph},'private route never receives shared quality');
  assert.ok(resumed.root.children.at(-1).children.some(b=>b.textContent?.includes('Private worker')));
  choose(resumed,0);await priv;
  resumed.useLocal();assert.equal(resumed.$('cloud-quality').hidden,true);
  assert.deepEqual(resumed.draft,before);
}
// Valid first/last shots should use partner nodes without a deployment.
for(const clips of [[first],[last,first]]){
  const endpoints=workspace();
  endpoints.draft.clips=structuredClone(clips);
  const snapshot=structuredClone(endpoints.draft);
  endpoints.$('cloud-switch').onclick();await settle();
  assert.equal(endpoints.creditMode,true);
  assert.equal(endpoints.$('cloud-method').value,'hosted');
  assert.equal(endpoints.$('fit').hidden,true);
  assert.deepEqual(endpoints.draft,snapshot);
  assert.equal(endpoints.posts.length,0);
}
const missingPartner=workspace();
missingPartner.modelInfo={...info,[types[2]]:undefined};
missingPartner.draft.clips=[first,last];
missingPartner.$('cloud-switch').onclick();await settle();
assert.equal(missingPartner.deploymentMode,true);
assert.equal(missingPartner.$('fit').hidden,true);

const offGrid=workspace();
offGrid.draft.frames=121;
offGrid.draft.clips=[{...last,startFrame:120,endFrame:121},first];
const prior=structuredClone(offGrid.draft);
offGrid.$('cloud-switch').onclick();await settle();
assert.equal(offGrid.deploymentMode,true);
assert.equal(offGrid.$('fit').hidden,false);
assert.deepEqual(offGrid.draft,prior);
globalThis.confirm=message=>{assert.match(message,/move the last still to frame 119/);return false;};
offGrid.$('fit').onclick();
assert.deepEqual(offGrid.draft,prior);
assert.equal(offGrid.deploymentMode,true);
globalThis.confirm=()=>true;
offGrid.$('fit').onclick();await settle();
delete globalThis.confirm;
assert.equal(offGrid.creditMode,true);
assert.equal(offGrid.draft.frames,120);
assert.deepEqual(offGrid.draft.clips,[last,first]);
assert.equal(offGrid.posts.length,0);
const blocked=workspace();
blocked.draft.frames=101;
blocked.draft.clips=[first,{kind:'prompt',startFrame:1,endFrame:70},{kind:'video',startFrame:70,endFrame:101}];
const before=structuredClone(blocked.draft);
blocked.$('cloud-switch').onclick();await settle();
assert.equal(blocked.$('generate').disabled,false);
assert.equal(blocked.deploymentMode,true);
assert.equal(blocked.sharedMode,true);
assert.equal(blocked.$('cloud-method').value,'full');
assert.equal(blocked.$('generate').textContent,'Check cloud setup');
assert.equal(blocked.$('fit').hidden,true);
blocked.$('fit').onclick();
assert.deepEqual(blocked.draft,before);
assert.match(blocked.$('readiness').textContent,/101 frames.*3 cues/);
blocked.selectCloudRoute('hosted');
assert.match(blocked.$('readiness').textContent,/video and direction cues.*4.21 seconds/);
assert.equal(blocked.$('generate').textContent,'Use shared timeline');
blocked.useLocal();assert.deepEqual(blocked.draft,before);assert.equal(blocked.posts.length,0);
const ui=workspace(),{$}=ui;
assert.equal(ui.creditMode,false);
ui.draft.engine='ltx';ui.render();
assert.equal($('target').hidden,false,'The route control stays discoverable on LTX');
const ltx=workspace();
ltx.draft.engine='ltx';ltx.render();
ltx.$('cloud-switch').onclick();await settle();
assert.equal(ltx.draft.engine,'ltx','never switch engine to access Cloud');
assert.equal(ltx.deploymentMode,true,'full graph remains available without native partner nodes');
assert.equal(ltx.sharedMode,true);
ltx.useLocal();
assert.equal(ltx.posts.length,0);
ui.draft.engine='h3';
ui.studio.aeSession={};ui.render();
assert.equal($('target').hidden,true);
ui.studio.aeSession=null;
ui.modelInfo={};ui.render();
assert.equal($('cloud-switch').disabled,false,'a deployment uses a separate worker');
ui.modelInfo=info;ui.render();
assert.equal($('cloud-switch').disabled,false);
$('cloud-switch').onclick();
await settle();
assert.equal(ui.creditSession,false);
assert.equal($('generate').disabled,true);
assert.equal($('recheck').hidden,false);
await startDirectorCloud(ui);
assert.equal(ui.root.children.length,0);
ui.account='synthetic-session';
await $('recheck').onclick();
assert.equal($('generate').disabled,false,'no local model pack needed for Credits');
assert.equal($('model-downloads').hidden,true);
$('local').onclick();
assert.equal(ui.localChecked,true);
assert.equal($('model-downloads').hidden,false);
assert.deepEqual(ui.draft,shot);

// A stale session check must not turn Credits back on after switching to Local.
$('cloud-switch').onclick();$('local').onclick();
await settle();
assert.equal(ui.creditMode,false);
assert.equal(ui.creditSession,null);
ui.draft.frames=49;
ui.selectCloudRoute('hosted');await settle();
assert.equal(ui.draft.frames,49);
assert.equal($('fit').hidden,false);
$('fit').onclick();
assert.equal(ui.draft.frames,120);
assert.equal($('generate').disabled,false);
ui.draft.clips=[last,first];
const cancelled=startDirectorCloud(ui);
const duplicate=startDirectorCloud(ui);
await settle();
assert.equal(ui.root.children.length,1,'only one review dialog');
assert.equal(ui.posts.length,0,'no upload or submission before consent');
choose(ui,0);await Promise.all([cancelled,duplicate]);
assert.equal(ui.posts.length,0,'cancelled review sends nothing');

const stale=startDirectorCloud(ui);
await settle();
ui.draft.prompt='Changed during review';
choose(ui,1);await stale;
assert.equal(ui.posts.length,0,'changed draft must be reviewed again');
const expired=startDirectorCloud(ui);
await settle();
ui.account='';
choose(ui,1);await expired;
assert.equal(ui.posts.length,0);
assert.equal(ui.creditSession,false);
assert.equal(ui.pendingSubmission,null);

ui.account='synthetic-session';
await ui.checkCreditSession();
const switched=startDirectorCloud(ui);
await settle();
ui.account='other-workspace';
choose(ui,1);await switched;
assert.equal(ui.posts.length,0,'do not charge a different workspace after review');
assert.equal(ui.pendingSubmission,null);

ui.account='synthetic-session';
await ui.checkCreditSession();
const save=ui.save;
ui.save=()=>false;
const full=startDirectorCloud(ui);
await settle();
choose(ui,1);await full;
assert.equal(ui.posts.length,0,'never submit without a durable receipt');
assert.equal(ui.pendingSubmission,null);
ui.save=save;

const run=startDirectorCloud(ui);
await settle();
choose(ui,1);await run;
assert.equal(ui.posts.length,1);
assert.equal($('local').disabled,true);
const {path,body}=ui.posts[0];
assert.equal(path,'/prompt');
assert.equal(body.prompt.render.class_type,types[2]);
assert.equal(body.prompt_id,ui.pendingSubmission.requestId);
assert.ok(ui.tracking);
assert.doesNotMatch(JSON.stringify(ui.receipts),/synthetic-session/);
await startDirectorCloud(ui);
assert.equal(ui.posts.length,1,'unknown outcome must not trigger a retry');
const pending=structuredClone(ui.pendingSubmission);
const empty={queue_pending:[],queue_running:[]};
ui.fetch=async path=>path==='/queue'?empty:{};
await recoverCredits(ui);
assert.equal(ui.pendingSubmission.requestId,pending.requestId,'no receipt yet, keep tracking');
ui.fetch=async()=>({...empty,queue_pending:[[0,'another-job'],[1,body.prompt_id]]});
await recoverCredits(ui);
assert.equal(ui.job.id,body.prompt_id);
assert.equal(ui.pendingSubmission,null);
assert.equal(ui.posts.length,1);

// Older hosts may assign a different ID and move a completed job straight to history.
const resumed=workspace();
resumed.pendingSubmission=pending;
bindDirectorCloud(resumed);
assert.equal(resumed.creditMode,true);
resumed.fetch=async path=>path==='/queue'?empty:path==='/history?max_items=100'?
  {finished:{prompt:[0,'finished',{}, {extra_pnginfo:body.extra_data.extra_pnginfo}]}}:{};
await recoverCredits(resumed);
assert.equal(resumed.job.id,'finished');
assert.equal(resumed.pendingSubmission,null);
assert.equal(resumed.posts.length,0);
console.log('Director Credits verified offline: graph variants, blocked guides, sign-in, consent and receipt recovery.');
