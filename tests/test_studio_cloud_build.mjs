import assert from 'node:assert/strict';
import {prepareCloudWorkflow,inspectStudioGraph,studioGraphScope,openStudioGraph} from '../web/studio_graph_view.js';
import {downloadCloudWorkflow,verifyCloudWorkflow} from '../web/studio_cloud_build.js';
import {DirectorWorkspace} from '../web/studio_director.js';

const valid={
  source:{class_type:'LoadImage',inputs:{image:'zura_director/first.png'}},
  save:{class_type:'SaveImage',inputs:{images:['source',0],filename_prefix:'zura_images/shot'}}
};
const info={LoadImage:{output:['IMAGE']},SaveImage:{output_node:true},LoadAudio:{output:['AUDIO']},
  ZuraSplitAudioStems:{output:['AUDIO','AUDIO']},ZuraSaveAudioStems:{output_node:true}};
const calls=[];
const accountFree=async path=>{
  calls.push(path);
  assert.equal(path,'/object_info');
  return {ok:true,json:async()=>info};
};
const api={fetchApi:accountFree,apiURL:path=>'/api'+path};
const studio={api,host:{kind:'comfy'},graph:{available:true,openApiGraph(){throw Error('Forbidden tab change');}},showComfyGraph(){throw Error('Forbidden tab change');}};
globalThis.location=new URL('http://127.0.0.1:18218/');
const image={mode:'image',api,studio,models:[{id:'flux3'}],$:()=>({value:'flux3'}),config:()=>({model:'flux3',operation:'create'}),async imageGraph(){return valid;}};
const prepared=await prepareCloudWorkflow(image);
assert.equal(prepared.stage,'image');assert.notEqual(prepared.graph,valid);
assert.deepEqual(prepared.graph,valid);assert.equal(image.openingGraph,false);
for(const name of ['chatgpt','gemini','openai_flare','openai_sunburstedit']){
  await assert.rejects(prepareCloudWorkflow({...image,$:()=>({value:name})}),/Provider sessions/);
}
assert.deepEqual(calls,['/object_info'],'provider selection must be blocked before any request');
await assert.rejects(prepareCloudWorkflow({...image,imageArea:{dirty:true}}),/Finish saving/);
await assert.rejects(prepareCloudWorkflow({...image,api:{...api,apiURL:()=> 'https://example.invalid/object_info'}}),/local ComfyUI/);
await assert.rejects(prepareCloudWorkflow({...image,studio:{...studio,aeSession:{}}}),/local ComfyUI/);
const race={...image,async imageGraph(){this.mode='director';return valid;}};
await assert.rejects(prepareCloudWorkflow(race),/changed/);assert.equal(race.openingGraph,false);
const audio={mode:'audio',studio,api,audio:{$:()=>({files:[{name:'track.wav',size:123}]}),graphOverlap:8}};
const stems=await prepareCloudWorkflow(audio);
assert.equal(stems.graph.source.inputs.audio,'zura_stem_inputs/track.wav');
assert.equal(stems.graph.split.inputs.overlap,8);
const preview={mode:'outpaint',studio,api,outpaint:{owner:{studio},async graph(){await openStudioGraph(this.owner.studio,valid,'Draft','outpaint');}}};
assert.equal((await prepareCloudWorkflow(preview)).stage,'outpaint');
assert.equal(preview.outpaint.owner.studio,studio);
const provider={...image,async imageGraph(){return {bad:{class_type:'ExternalNode',inputs:{}}};}};
info.ExternalNode={api_node:true,output_node:true};
await assert.rejects(prepareCloudWorkflow(provider),/provider/);

const draft={engine:'h3',prompt:'Continuous shot',clips:[]};
const director={draft,creditMode:false,deploymentMode:false};
const local=studioGraphScope(director,'director');
director.deploymentMode=true;assert.equal(studioGraphScope(director,'director'),local+':deployment');
director.sharedMode=true;
assert.equal(studioGraphScope(director,'director'),local+':shared:match:match');
director.sharedQuality={h3:{speed:'quality',precision:'high'}};
assert.equal(studioGraphScope(director,'director'),local+':shared:high:quality');
director.sharedMode=false;director.deploymentMode=false;director.creditMode=true;
let size='Pro · 1920x1080';director.$=()=>({value:size});draft.engine='ltx';
const pro=studioGraphScope(director,'director');size='Fast · 1920x1080';
assert.notEqual(studioGraphScope(director,'director'),pro);
director.creditMode=false;director.deploymentMode=true;director.job={backend:'director-deployment-v2',id:'remote',graph:valid};
let opened;
const owner={api,mode:'director',director,studio:{...studio,graph:{available:true,async openApiGraph(snapshot){opened=snapshot;}},showComfyGraph(){}}};
await inspectStudioGraph(owner);assert.equal(opened.graph,valid);assert.equal(opened.verbatim,true);
assert.deepEqual((await prepareCloudWorkflow(owner)).graph,valid);
director.job={backend:'director-shared-v1',id:'shared',graph:valid,quality:{precision:'high',speed:'match'}};
await inspectStudioGraph(owner);
assert.equal(opened.graph,valid);
assert.match(opened.name,/Timeline source/);
assert.ok(calls.every(x=>x==='/object_info'),'Deployment IDs are never local history IDs.');

let stagePrompt='First';
const project={...studio,config:{workflow_mode:'viewport',engine:'h3'},project:{id:'saved',updated:42},$:()=>({value:'auto'}),
  container:{querySelectorAll:()=>[{id:'gs-prompt',value:stagePrompt}]},
  async graphView(){
    assert.ok(this.graphViewCheck({project_id:'saved',graph:valid,stage:'h3'}));
    this.graphReturn={};
  },
  async request(){throw Error('Should not rebuild a stored project');}};
const scene={mode:'video',studio:project,api};
await assert.rejects(prepareCloudWorkflow(scene),/Graph view first/);
await inspectStudioGraph(scene);
assert.equal((await prepareCloudWorkflow(scene)).stage,'h3');
stagePrompt='Second';await assert.rejects(prepareCloudWorkflow(scene),/Graph view first/);

const contaminated=inputs=>({node:{class_type:'LoadImage',inputs}});
for(const value of ['C:\\Users\\a\\input.png','/home/artist/source.png','../secret','https://example.invalid/file','\\\\host\\share','Bearer abc123',JSON.stringify({auth_token_comfy_org:'redacted'}),JSON.stringify({filename:'/tmp/private.png'})])
  assert.throws(()=>verifyCloudWorkflow(contaminated({image:value})),/credential|private/);
for(const field of ['api_key','api_key_comfy_org','access_token','Authorization','password','session_id','client_secret'])
  assert.throws(()=>verifyCloudWorkflow(contaminated({[field]:'redacted'})),/credential/);
for(const type of ['ZuraChatGPTImage','LtxApi25ImageToVideo','ComfyCloudMiniMaxH3TextToVideoNode'])
  assert.throws(()=>verifyCloudWorkflow({x:{class_type:type,inputs:{}}}),/provider/);
for(const g of [{},null,[],{bad:{inputs:{}}},contaminated({image:['missing',0]}),contaminated({image:['node',0]}),contaminated({image:Infinity})])
  assert.throws(()=>verifyCloudWorkflow(g),/complete/);
assert.throws(()=>verifyCloudWorkflow(contaminated({image:'input.png'}),info),/output/);
let clicked=false,removed=false;
const doc={body:{append(){}},createElement(){return {click(){clicked=true;},remove(){removed=true;}};}};
assert.throws(()=>downloadCloudWorkflow(doc,contaminated({api_key:'secret'})),/credential/);assert.equal(clicked,false);
const name=downloadCloudWorkflow(doc,valid,'Director / test');assert.equal(name,'Zura-Director-test-api.json');assert.ok(clicked&&removed);

// Optional schema-only integration. Local GET only, no file reads, uploads or jobs.
if(process.env.STUDIO_TEST_CLEAN_PORT){
  const port=Number(process.env.STUDIO_TEST_CLEAN_PORT);
  assert.ok(Number.isInteger(port)&&port>0&&port<=65535);
  const r=await fetch('http://127.0.0.1:'+port+'/object_info',{redirect:'error'});
  assert.ok(r.ok);const inventory=await r.json();
  const source={...api,fetchApi:async path=>{assert.equal(path,'/object_info');return {ok:true,json:async()=>inventory};}};
  for(const engine of ['ltx','h3']){
    const ui=Object.create(DirectorWorkspace.prototype);
    const clips=[
      {id:'first',kind:'image',startFrame:0,endFrame:1,asset:{file:'zura_director/first.png',width:1672,height:942}},
      {id:'middle',kind:'prompt',startFrame:1,endFrame:70,text:'Continue the same shot'},
      {id:'last',kind:'video',startFrame:70,endFrame:101,trimStart:0,asset:{file:'zura_director/end.mp4',duration:5,width:1672,height:942},strength:1}
    ];
    ui.draft=ui.defaults({engine,prompt:'Test',frames:101,fps:24,clips,sizePreset:'source'});
    const snapshot=await prepareCloudWorkflow({studio,api:source,mode:'director',director:ui});
    assert.equal(snapshot.stage,'director');
    assert.ok(JSON.stringify(snapshot.graph).includes('Continue the same shot'));
    assert.ok(JSON.stringify(snapshot.graph).includes('end.mp4'));
    assert.ok(JSON.stringify(snapshot.graph).includes('first.png'));
    console.log(engine,Object.keys(snapshot.graph).length,'nodes, 101 frames, three cues verified');
  }
}
console.log('Cloud Build export: current local graph, safe download, media references, stale stages, provider guards and deployment receipts pass.');

const endpointConfig={engine:'h3',first:{file:'a.png'},last:{file:'end.png'},prompt:'Synthetic shot',fps:24,frames:120,seed:0};
const frameWorkspace={creditMode:false,config:()=>endpointConfig,creditConfig:()=>({...endpointConfig,comfyCredits:true})};
const localScope=studioGraphScope(frameWorkspace,'first_last');
frameWorkspace.creditMode=true;
const paidScope=studioGraphScope(frameWorkspace,'first_last');
assert.notEqual(localScope,paidScope);
const callCount=calls.length;
await assert.rejects(prepareCloudWorkflow({api,studio,mode:'frames',frames:frameWorkspace}),/Provider sessions/);
assert.equal(calls.length,callCount);
for(const patch of [{engine:'ltx'},{cloudResolution:'720p'},{first:{file:'c.png'}},{last:{file:'d.png'}},{frames:144},{seed:42},{prompt:'Revised'}]){
 const updated={...frameWorkspace,creditConfig:()=>({...endpointConfig,...patch})};
 assert.notEqual(studioGraphScope(updated,'first_last'),paidScope);
}
console.log('First and last frame graph receipts are route-specific and protected from hosted-to-local substitution.');
