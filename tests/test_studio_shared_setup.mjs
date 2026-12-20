import assert from 'node:assert/strict';
import {mountStudioSetup} from '../web/studio_setup.js';

let parts, section;
class Node {
  constructor(){this.children=[];this.dataset={};this.open=false;this.isConnected=true}
  append(...args){this.children.push(...args)}
  setAttribute(){}
  removeAttribute(){}
  toggleAttribute(){}
  replaceChildren(...args){this.children=args}
  before(el){this.beforeChild=el}
  querySelector(key){return key==='section'?section:this.exit}
  querySelectorAll(){return parts}
  addEventListener(){}
  showModal(){this.open=true}
  close(){this.open=false}
  focus(){}
}
global.document={createElement:()=>new Node()};
const file=Array.from({length:10},(_,i)=>({ready:true,filename:'file-'+i+'.safetensors'}));
const sample='H3CharacterSwapPrepareVideo';
async function check(context){
 const root=new Node();
 root.exit=new Node();
 parts=Array.from({length:7},()=>new Node());
 section=new Node();
 let scans=0;
 mountStudioSetup({root,mode:'video',studio:{config:{workflow_mode:'swap',engine:'h3'},
 modelDownloads:{context,onInstalled:async()=>{scans++}},},fetch(){throw Error('Unexpected network request')}});
 root.exit.beforeChild.onclick();
 await new Promise(setImmediate);
 assert.equal(scans,1);
 const [title,,status,,list,note,actions]=parts;
 return {title:title.textContent,status:status.textContent,note:note.children.map(x=>x.textContent??x).join('\n'),list:list.children,actions:actions.children};
}
const open={route:'openjutsu',files:file,missingNodes:[sample,'UnrelatedNode'],ready:true};
const named=await check(open);
assert.equal(named.title,'Setup · H3 Character Replacement · OpenJutsu');
assert.equal(named.status,'2 required nodes not loaded');
assert.match(named.note,/All 10 required model files found. No model download needed./);
assert.match(named.note,/OpenJutsu H3 Character Swap extension is not fully loaded/);
assert.match(named.note,/Not loaded in this ComfyUI session: H3CharacterSwapPrepareVideo, UnrelatedNode/);
assert.equal(named.actions[0].textContent,'Check again');
const unknown=await check({...open,missingNodes:['NewNode']});
assert.doesNotMatch(unknown.note,/H3 Character Swap extension/);
assert.equal(unknown.status,'1 required node not loaded');
const ready=await check({...open,missingNodes:[]});
assert.equal(ready.status,'Ready to start');
assert.doesNotMatch(ready.note,/not fully loaded/);
const wan=await check({...open,route:'wan'});
assert.equal(wan.title,'Setup · Wan 2.2 character replacement');
assert.doesNotMatch(wan.note,/H3 Character Swap extension/);
const missing=await check({...open,files:[...file,{ready:false,filename:'missing.safetensors'}]});
assert.match(missing.status,/model file missing/);
assert.doesNotMatch(missing.note,/No model download needed/);
assert.equal(missing.list[0].textContent,'missing.safetensors');
console.log('PASS five modal cases: named OpenJutsu, precise pack attribution, verified readiness, unrelated route unchanged, model missing.');


import test from 'node:test';
import {setupStatus} from '../web/studio_setup.js';
import {getH3Setup} from '../web/studio_setup_h3.js';
import {providerSetup} from '../web/studio_provider_setup.js';
const settle=()=>new Promise(setImmediate);

function mount(owner){
 const root=new Node();
 root.exit=new Node();
 parts=Array.from({length:7},()=>new Node());
 section=new Node();
 const ui=mountStudioSetup({...owner,root,fetch(){throw Error('Unexpected network request')}});
 const entry=root.exit.beforeChild;
 return {ui,entry,chip:entry.children[0],parts,dialog:root.children[0]};
}

test('Director requires both an active session and a compatible shot',async()=>{
 const shot={engine:'h3',timedGuides:true,fps:24,frames:120,width:1280,height:720,clips:[],prompt:'Fixture',seed:0};
 const modelInfo={
   ComfyCloudMiniMaxH3TextToVideoNode:{
     api_node:true,python_module:'comfy_api_nodes.nodes_comfy_cloud',output:['VIDEO'],
     description:'$0.01/GPU-second (1 credits)',
     input:{required:{resolution:['COMBO',{options:['480p']}],aspect_ratio:['COMBO',{options:['16:9']}],duration_seconds:['INT',{min:5,max:15}]}}
   },SaveVideo:{output_node:true}
 };
 let checks=0;
 const director={creditMode:true,draft:shot,config:()=>shot,modelInfo,$:()=>({value:'480p'}),
   availability:{ready:true,missing:[]},checkCreditSession(){checks++;this.creditSession=checks>1;}};
 const owner={mode:'director',director};
 const {ui,entry,chip,parts,dialog}=mount(owner);
 assert.equal(chip.textContent,'Checking…');
 entry.onclick();await settle();
 assert.equal(parts[2].textContent,'Sign in to Comfy');
 assert.match(parts[5].children[0],/account menu/);
 assert.equal(parts[6].children[0].textContent,'Check again');
 parts[6].children[0].onclick();await settle();
 assert.equal(checks,2);
 assert.equal(chip.textContent,'Ready to start');
 assert.equal(parts[2].textContent,chip.textContent);
 ui.stop();
 shot.clips.push({kind:'video'});ui.sync();
 assert.equal(chip.textContent,'Full timeline required');
 director.creditMode=false;ui.sync();
 assert.equal(getH3Setup(owner).packId,'h3_first_last');
 assert.equal(dialog.open,false);
 assert.equal(chip.textContent,'Ready to start');
});

test('Shared Director checks the CLI connection separately for each engine',async()=>{
  for(const engine of ['h3','ltx']){
    const director={draft:{engine},sharedMode:true,deploymentMode:true,checkDeployment(){
      this.deploymentStatus={configured:true};
    }};
    const owner={mode:'director',director};
    const initial=getH3Setup(owner);
    assert.equal(initial.id,'director_shared_'+engine);
    assert.equal(initial.packId,null);
    assert.equal(initial.signIn,undefined);
    director.deploymentStatus={configured:false,reason:'Run comfy cloud login on this computer.'};
    assert.match(getH3Setup(owner).reason,/comfy cloud login/);
    await initial.refresh();
    assert.equal(getH3Setup(owner).state,'ready');
    director.sharedMode=false;
    assert.equal(getH3Setup(owner).id,'director_deployment_'+engine);
  }
});

test('Viewport never mounts local downloads in Credits, even when the previous local pack is ready',async()=>{
 let cloud=true, release;
 const studio={
   config:{workflow_mode:'viewport',engine:'h3'},cloudViewport:()=>cloud,
   viewportCreditStatus:()=>({state:'missing',reason:'Sign in to ComfyUI.'}),
   checkViewportCredits:()=>new Promise(resolve=>{release=resolve;}),
   modelDownloads:{context:{ready:true,files:[{ready:true}],missingNodes:[]},
      get panel(){throw Error('Credits must not mount the package installer');}},
   directViewport:()=>true,usesViewportUnion:()=>false,viewportStillAsset:()=>null
 };
 const {ui,entry,chip,dialog}=mount({mode:'video',studio});
 assert.equal(chip.textContent,'Sign in to Comfy');
 entry.onclick();
 assert.equal(chip.textContent,'Checking…');
 cloud=false;ui.sync();
 assert.equal(dialog.open,false);
 release();await settle();
 assert.equal(chip.textContent,'Check setup');
 assert.notEqual(chip.dataset.state,'ready');
});

test('A missing node overrides downloaded model files and stale availability',()=>{
 const video={ready:true,files:[{ready:true}],missingNodes:['AnotherNode']};
 assert.equal(setupStatus({nativeVideo:true},video).label,'Nodes not loaded');
 const studio={config:{workflow_mode:'viewport',engine:'h3'},cloudViewport:()=>true,viewportCreditStatus:()=>{throw Error('Connection closed')}};
 const spec=getH3Setup({mode:'video',studio});
 assert.equal(spec.packId,null);
 assert.equal(setupStatus(spec,video).kind,'blocked');
});

test('Recheck refreshes the selected browser, and never silently enables a failed model scan',async()=>{
 const gemini={provider:'gemini',id:'gemini',ready:true,name:'Gemini'};
 const state={state:'signed_out',browsers:[{}]};
 const browserConnection={states:{gemini:state},connected:()=>state.state==='connected',
   refresh(provider){assert.equal(provider,'gemini');state.state='connected'}};
 const owner={setupScanOK:true,browserConnection};
 const setup=providerSetup(gemini,owner);
 assert.equal(setupStatus(setup).label,'Sign in');
 await setup.refresh();
 assert.equal(providerSetup(gemini,owner).state,'ready');
 owner.setupScanOK=false;
 assert.equal(providerSetup(gemini,owner).state,'unverified');
});

test('Image provider setup distinguishes API keys, browser login and their allowances',()=>{
 const apiModel={id:'flare',provider:'openai',apiModel:true,ready:true,node:'ZuraOpenAIImage'};
 const openAI={enabled:false,state:{supported:true,source:'none'}};
 const owner={setupScanOK:true,outputSettings:{openAI},browserConnection:{
   states:{gemini:{state:'signed_out'},chatgpt:{state:'signed_out'}},
   connected:()=>false,connect(){assert.fail('Setup inspection must not connect an account');}
 }};
 const missing=providerSetup(apiModel,owner);
 assert.equal(missing.action,'openai');
 assert.match(missing.reason,/Add an OpenAI API key.*ChatGPT browser sign-in does not enable/);
 openAI.state.source='session';
 assert.match(providerSetup(apiModel,owner).reason,/Enable.*OpenAI API credits/);
 openAI.enabled=true;
 assert.match(providerSetup(apiModel,owner).reason,/OpenAI API enabled.*OpenAI API credits/);
 for(const provider of ['gemini','chatgpt']){
   const model={id:provider,provider,ready:true};
   assert.equal(providerSetup(model,owner).action,'browser');
   assert.match(providerSetup(model,owner).reason,/Sign in.*browser/);
   owner.browserConnection.connected=()=>true;
   assert.match(providerSetup(model,owner).reason,/website allowance.*references/);
   owner.browserConnection.connected=()=>false;
 }
});

test('Image model, crop and loading changes clear old readiness',()=>{
 const model={value:'flux3'},camera={edit_area:{enabled:false}};
 const models=[{id:'flux3',ready:true},{id:'flux3bf16',ready:false,missing:['model.safetensors']}];
 const {ui,chip}=mount({mode:'image',$:()=>model,config:()=>camera,setupScanOK:true,models});
 assert.equal(chip.textContent,'Ready to start');
 model.value='flux3bf16';ui.sync();
 assert.equal(chip.textContent,'Missing models');
 model.value='flux3';camera.edit_area.enabled=true;ui.sync();
 assert.equal(chip.textContent,'Check crop tools');
});

test('Native sign-in closes Setup first and checks the same account route on return',async()=>{
 let signedIn=false,rechecks=0,signIns=0;
 const command={execute:async id=>{
   assert.equal(id,'Comfy.User.OpenSignInDialog');
   assert.equal(modal.open,false);
   signedIn=true;
   signIns++;
 }};
 const studio={config:{workflow_mode:'viewport',engine:'h3'},cloudViewport:()=>true,
   graph:{app:{extensionManager:{command}}},
   viewportCreditStatus:()=>signedIn?{state:'ready',reason:'Connected'}:{state:'missing',reason:'Sign in to ComfyUI.'},
   checkViewportCredits:()=>{rechecks++;}};
 const {entry,dialog:modal,chip,parts}=mount({mode:'video',studio});
 entry.onclick();await settle();
 const action=parts[6].children.find(item=>item.textContent==='Sign in to Comfy');
 assert.ok(action);
 action.onclick();await settle();
 assert.equal(rechecks,2);
 assert.equal(signIns,1);
 assert.equal(chip.textContent,'Ready to start');
 assert.equal(modal.open,false);
});

test('First and last frame uses native Comfy sign-in and never requires local models for H3 or LTX',async()=>{
 for(const engine of ['h3','ltx']){
  let checks=0,signIns=0;
  const frames={creditMode:true,creditSession:false,recipe:()=>({id:engine}),
   get availability(){throw Error('Never check local model packs on Credits');},
   creditStatus(){return this.creditSession ? {state:'ready',reason:'Native hosted endpoint'} :
      {state:'missing',signIn:true,reason:'Sign in to Comfy.'};},
   checkCreditSession(){checks++;this.creditSession=signIns===1;}
  };
  const command={execute(name){assert.equal(name,'Comfy.User.OpenSignInDialog');signIns++;}};
  const studio={host:{kind:'comfy'},graph:{available:true,app:{extensionManager:{command}}}};
  const owner={mode:'frames',frames,studio};
  const {ui,chip,dialog,parts,entry}=mount(owner);
  const spec=getH3Setup(owner);
  assert.equal(spec.packId,null);
  assert.deepEqual(spec.packIds,[]);
  assert.equal(chip.textContent,'Sign in to Comfy');
  entry.onclick();await settle();
  assert.equal(dialog.open,true);
  assert.match(parts[0].textContent,engine==='ltx'?/LTX 2.5/:/MiniMax H3/);
  const routes=section.children[0];
  assert.ok(routes.children[3].hidden,'Do not offer an invalid local export for a hosted graph');
  assert.match(routes.children[1].textContent,/hosted/);
  assert.ok(!parts[4].children.length);
  assert.deepEqual(parts[6].children.map(x=>x.textContent),['Check again','Sign in to Comfy']);
  parts[6].children[1].onclick();await settle();
  assert.equal(chip.textContent,'Ready to start');
  assert.equal(signIns,1);
  assert.equal(checks,2);
  assert.equal(dialog.open,false);
  frames.creditStatus=()=>({state:'missing',label:'Add last frame',reason:'Choose an ending still.'});
  ui.sync();assert.equal(chip.textContent,'Add last frame');
 }
});

test('First and last frame invalidates old checks on engine and route changes',async()=>{
 let engine='h3',release;
 const frames={creditMode:true,creditSession:null,recipe:()=>({id:engine}),
   availability:{ready:true,missing:[]},creditStatus:()=>({state:'ready',reason:'Previously connected'}),
   checkCreditSession:()=>new Promise(resolve=>{release=resolve;})};
 const owner={mode:'frames',frames,studio:{host:{kind:'comfy'}}};
 const {ui,entry,chip,dialog}=mount(owner);
 assert.equal(chip.textContent,'Checking…');
 entry.onclick();
 engine='ltx';ui.sync();
 assert.equal(dialog.open,false);
 frames.creditStatus=()=>{throw Error('Connection lost');};
 release();await settle();
 ui.sync();assert.equal(chip.textContent,'Check connection');
 engine='wan';ui.sync();assert.equal(chip.textContent,'Use Local');
 engine='h3';frames.creditMode=false;ui.sync();
 assert.equal(chip.textContent,'Ready to start');
 assert.equal(getH3Setup(owner).packId,'h3_frames');
});

test('Clean Director installs surface extension guidance while checking model hashes',async()=>{
 const root=new Node();root.exit=new Node();section=new Node();
 parts=Array.from({length:7},()=>new Node());
 let finish;
 const director={draft:{engine:'ltx'},availability:{ready:false,missingNodes:['LTXDirector','VHS_LoadVideoFFmpeg','UnverifiedNode']},
   loadModels:async()=>{}};
 const ui=mountStudioSetup({root,mode:'director',director,studio:{host:{kind:'comfy'}},
    fetch(path,body){
     assert.equal(path,'/zura/studio/setup-plan/ltx_director');assert.equal(body,undefined);
     return new Promise(resolve=>finish=resolve);
    }});
 root.exit.beforeChild.onclick();
 const status=parts[2],note=parts[5],actions=parts[6];
 const links=()=>note.children.flatMap(n=>n.children||[]).filter(n=>n.href);
 assert.deepEqual(links().map(l=>l.textContent),['WhatDreamsCost-ComfyUI','ComfyUI-VideoHelperSuite']);
 assert.equal(links()[0].href,'https://github.com/WhatDreamsCost/WhatDreamsCost-ComfyUI');
 assert.equal(links()[1].href,'https://github.com/Kosinkadink/ComfyUI-VideoHelperSuite');
 assert.ok(links().every(l=>l.target==='_blank'&&l.rel==='noopener noreferrer'));
 assert.match(note.children.at(-1).textContent,/UnverifiedNode/);
 finish({id:'ltx_director',state:'ready',files:[{filename:'model.safetensors',size_bytes:128,gated:false,state:'ready'}]});
 await settle();
 assert.equal(links().length,2);
 assert.equal(status.textContent,'Required nodes are not loaded');
 assert.deepEqual(actions.children.map(a=>a.textContent),['Check again']);
 ui.stop();
});

test('A busy scan retries only while its own Setup is open and never starts a download',async()=>{
 const prev=global.setTimeout,clear=global.clearTimeout;
 let retry,attempts=0;
 global.setTimeout=fn=>{retry=fn;return 100;};
 global.clearTimeout=()=>{};
 try{
   const root=new Node();root.exit=new Node();section=new Node();
   parts=Array.from({length:7},()=>new Node());
   const ui=mountStudioSetup({root,studio:{host:{kind:'comfy'}},mode:'director',
    director:{draft:{engine:'ltx'},availability:{ready:true},loadModels(){}},
    fetch(path,body){
     assert.equal(path,'/zura/studio/setup-plan/ltx_director');assert.equal(body,undefined);attempts++;
     return {id:'ltx_director',state:'checking',files:[]};
    }});
   root.exit.beforeChild.onclick();await settle();
   assert.equal(attempts,1);assert.match(parts[2].textContent,/Waiting for/);
   retry();await settle();assert.equal(attempts,2);
   ui.stop();retry();await settle();assert.equal(attempts,2);
   root.exit.beforeChild.onclick();await settle();
   for(let i=0;i<3;i++){retry();await settle();}
   assert.equal(attempts,6);
   assert.match(parts[2].textContent,/still running/);
   assert.equal(parts[6].children[0].textContent,'Check again');
   ui.stop();
 }finally{global.setTimeout=prev;global.clearTimeout=clear;}
});

test('local FLUX Setup and Generate agree for restored attached references',()=>{
  let references=[];
  const model={id:'flux3',name:'Flux 3 Klein',ready:true,missing:[],missingReferenceNodes:['BatchImagesNode']};
  const {ui,chip}=mount({mode:'image',$:()=>({value:model.id}),config:()=>({references}),setupScanOK:true,allImageModels:[model]});
  assert.equal(chip.textContent,'Ready to start');
  references=[{file:'retained.png'}];ui.sync();
  assert.equal(chip.textContent,'Check reference tools');
  assert.equal(references[0].file,'retained.png');
  references=[];ui.sync();
  assert.equal(chip.textContent,'Ready to start');
  ui.stop();
});
