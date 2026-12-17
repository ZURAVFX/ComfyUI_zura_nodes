import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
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
    tag,children:[],setAttribute(k,v){attributes[k]=v;},getAttribute(k){return attributes[k];},
    append(child){this.children.push(child);},remove(){},showModal(){this.open=true;},
    addEventListener(name,fn){this['on'+name]=fn;},
    close(value){this.open=false;this.returnValue=value;this.onclose();},
  };
}
globalThis.document={createElement:element};
function workspace(){
  const dom={}, $=id=>dom[id]??=element(id);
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
assert.equal(blocked.$('generate').textContent,'Check deployment');
assert.equal(blocked.$('fit').hidden,true);
blocked.$('fit').onclick();
assert.deepEqual(blocked.draft,before);
assert.match(blocked.$('readiness').textContent,/101 frames.*3 cues/);
blocked.selectCloudRoute('hosted');
assert.match(blocked.$('readiness').textContent,/video and direction cues.*4.21 seconds/);
assert.equal(blocked.$('generate').textContent,'Use full timeline');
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
