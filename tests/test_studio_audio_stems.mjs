import assert from 'node:assert/strict';
import {setImmediate as settle} from "node:timers/promises";
import {buildCloudStemGraph,cloudStemRate,buildStemGraph,parseStemOutput,DEFAULT_STEM_OVERLAP,StemWorkspace} from '../web/studio_audio_stems.js';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {studioWorkspaceBusy,resetStudioWorkspace} from '../web/studio_restart.js';
import {inspectStudioGraph} from '../web/studio_graph_view.js';
const graph=buildStemGraph('zura_stem_inputs/source.wav');
assert.equal(DEFAULT_STEM_OVERLAP,8);
assert.equal(graph.split.inputs.overlap,8);
assert.deepEqual(graph.save.inputs.instrumental,['split',1]);
assert.throws(()=>buildStemGraph('source.wav',0));
const files=['vocals.wav','instrumental.wav'].map(filename=>({filename,type:'output',subfolder:'ZURA STUDIO/audio/stems/test'}));
assert.deepEqual(parseStemOutput({outputs:{save:{audio:files}}}),files);
assert.equal(parseStemOutput({outputs:{save:{audio:files.slice(0,1)}}}), null);

const {document}=parseHTML('<html><body><main></main></body></html>');
const owner={mode:'audio',root:document.querySelector('main'),storage:{getItem(){},setItem(){}},api:{apiURL:path=>path}};
const ui=owner.audio=new StemWorkspace(owner);
ui.job={id:'audio-job',cancelPending:true};
ui.fetch=async()=>({'audio-job':{status:{completed:true,status_str:'success'},outputs:{save:{audio:files}}}});
assert.equal(studioWorkspaceBusy(owner),true);
assert.equal(await resetStudioWorkspace(owner),false,'Start over cannot discard a tracked separation');
await ui.poll();
assert.equal(ui.result,files,'An accepted cancellation can race a successful result');
assert.equal(ui.resultPromptId,'audio-job');
const opened=[];
owner.studio={graph:{available:true,openApiGraph:async({graph})=>opened.push(graph)},showComfyGraph(){}};
owner.api.fetchApi=async path=>({ok:true,json:async()=>path==='/history/audio-job'?{'audio-job':{prompt:[0,'audio-job',graph]}}:{}});
await inspectStudioGraph(owner);
assert.deepEqual(opened,[graph],'Audio opens the submitted stems graph');
for(const audio of ui.page.querySelectorAll('audio'))audio.pause=audio.load=()=>{};
assert.equal(await resetStudioWorkspace(owner),true);
assert.equal(ui.result,null);
assert.equal(ui.$('result').hidden,true);
assert.equal(ui.$('overlap'),null,'Studio uses the default without exposing an overlap control');


const partner='ByteDanceSeedAudio15StemSeparation';
const cloudGraph=buildCloudStemGraph('zura_stem_inputs/test.wav',42);
assert.equal(cloudGraph.split.class_type,partner);
assert.deepEqual(cloudGraph.save.inputs,{vocals:['split',0],effects:['split',1],music:['split',2]});
const labels=['vocals','effects','music'];
const cloudFiles=labels.map(role=>({...files[0],filename:role+'.wav'}));
const output={outputs:{save:{audio:cloudFiles,stem_hashes:['1','2','3'].map(x=>x.repeat(64))}}};
assert.equal(parseStemOutput(output,true),cloudFiles);
assert.equal(parseStemOutput(output),null);
assert.equal(parseStemOutput({outputs:{save:{audio:[...cloudFiles].reverse()}}},true),null);
const info={
  [partner]:{api_node:true,input:{required:{audio:['AUDIO'],seed:['INT']}},output:labels.map(()=>'AUDIO'),output_name:labels,
    price_badge:{expr:JSON.stringify({type:'usd',usd:0.2145,format:{suffix:'/minute'}})}},
  LoadAudio:{},ZuraSaveDialogueStems:{output_node:true,input:{required:Object.fromEntries(labels.map(label=>[label,['AUDIO']]))}}
};
assert.equal(cloudStemRate(info),0.2145);
assert.throws(()=>cloudStemRate({...info,[partner]:{...info[partner],price_badge:null}}),/price/);
assert.throws(()=>cloudStemRate({...info,[partner]:{...info[partner],output_name:[...labels].reverse()}}),/Enable/);

globalThis.location=new URL('http://127.0.0.1:8188/');
const storage=new Map();
globalThis.localStorage={getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)};
const fake=document.createElement.bind(document);
document.createElement=tag=>{
  const el=fake(tag);
  if(tag==='dialog'){
    el.showModal=()=>el.setAttribute('open','');
    el.close=value=>{el.returnValue=value;el.dispatchEvent(new document.defaultView.Event('close'));};
  }
  return el;
};
const sent=[];
let session='test-session';
const api={apiURL:path=>path,getRequestAuthHeaders:async()=>({authorization:'Bearer '+session}),
  async fetchApi(path,opts){
    const ok=data=>({ok:true,json:async()=>data});
    if(path.startsWith('/object_info/'))return ok(info);
    if(path==='/upload/image')return ok({name:opts.body.get('image').name,type:'input',subfolder:'zura_stem_inputs'});
    if(path==='/zura/audio/stems/inspect')return ok({seconds:60,bytes:4,sha256:'a'.repeat(64)});
    if(path==='/prompt'){sent.push(JSON.parse(opts.body));throw Error('Network failure');}
    if(path==='/queue')return ok({queue_running:[[0,sent[0].prompt_id]],queue_pending:[]});
    if(path.startsWith('/history/'))return ok({[sent[0].prompt_id]:{...output,status:{completed:true,status_str:'success'}}});
    throw Error('Unexpected endpoint '+path);
  }};
const paid=new StemWorkspace({...owner,api,storage:localStorage,studio:{host:{kind:'comfy'}}});
paid.startPolling=()=>{};
assert.equal(paid.cloud,false);
paid.select(true);await settle();
assert.ok(paid.ready,paid.setupReason);
Object.defineProperty(paid.$('file'),'files',{value:[new File(['test'],'dialogue.wav')]});
let run=paid.generate();await settle();
let dialog=document.querySelector('dialog');
assert.match(dialog.textContent,/0.2145/);
assert.match(dialog.textContent,/MP3 copy/);
dialog.close('cancel');await run;
assert.equal(sent.length,0);
run=paid.generate();await settle();
session='changed';document.querySelector('dialog').close('send');await run;
assert.equal(sent.length,0);
await paid.check();
run=paid.generate();await settle();
document.querySelector('dialog').close('send');await run;
assert.equal(sent.length,1);
assert.ok(paid.pendingSubmission?.config.comfyCredits);
assert.ok(!JSON.stringify([...storage]).includes('changed'));
await paid.poll();
assert.equal(paid.job.id,sent[0].prompt_id);
await paid.poll();
assert.equal(sent.length,1);
assert.equal(paid.result,cloudFiles);
assert.equal(paid.$('result').querySelectorAll('section:not([hidden])').length,3);
assert.equal(sent[0].prompt.save.inputs.source_sha256,'a'.repeat(64));
assert.equal(paid.$('refinement').hidden,false);
assert.equal(paid.pair,null);
let refinements=0;
const pair=['dialogue.wav','backing.wav'].map(filename=>({filename,type:'output',subfolder:cloudFiles[0].subfolder+'/original_mix'}));
paid.fetch=async(path,body)=>{
  assert.equal(path,'/zura/audio/stems/refine');
  assert.deepEqual(body,{prompt_id:sent[0].prompt_id});
  if(!refinements++)throw Error('Source has changed');
  return {audio:pair};
};
await paid.refine();
assert.equal(paid.result,cloudFiles);
assert.equal(paid.$('result').querySelectorAll('section:not([hidden])').length,3);
assert.match(paid.$('message').textContent,/changed/);
const pending=paid.refine();assert.equal(paid.busy(),true);
await paid.refine();await pending;
assert.equal(refinements,2);
assert.equal(sent.length,1);
assert.equal(paid.$('result').querySelectorAll('section:not([hidden])').length,5);
assert.equal(paid.$('refinement').hidden,true);
const restored=new StemWorkspace({...owner,api,storage:localStorage,studio:{host:{kind:'comfy'}}});
restored.render();
assert.deepEqual(restored.pair,pair);
assert.equal(restored.$('result').querySelectorAll('section:not([hidden])').length,5);
for(const audio of restored.page.querySelectorAll('audio'))audio.pause=audio.load=()=>{};
assert.equal(restored.reset(),true);
assert.equal(restored.pair,null);
assert.equal(restored.$('refinement').hidden,true);
console.log('Local and Cloud stems, reviewed price, account changes, recovery and three WAVs passed.');
