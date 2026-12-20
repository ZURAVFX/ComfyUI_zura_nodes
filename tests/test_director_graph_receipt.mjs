// Offline test using synthetic references. Nothing is sent to ComfyUI.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const web=process.argv[2]?pathToFileURL(resolve(process.argv[2])+'/'):new URL('../web/',import.meta.url);
const {studioGraphScope,studioGraphReceipt,rememberStudioGraph,inspectStudioGraph}=await import(new URL('studio_graph_view.js',web));
const first={engine:'h3',fps:24,frames:73,steps:8,seed:40,random:false,width:640,height:384,sizePreset:'custom',prompt:'Synthetic prompt',playhead:1,
  clips:[
    {kind:'video',asset:{file:'fixture/last.mp4',url:'preview',width:640,height:384},startFrame:48,endFrame:70,trimStart:6},
    {kind:'image',asset:{subfolder:'fixture',filename:'first.png'},startFrame:0,endFrame:1},
    {kind:'prompt',text:'Synthetic cue',startFrame:1,endFrame:48},
    {kind:'audio',asset:{file:'sound.wav'},startFrame:0,endFrame:70},
  ]};
const cache=new Map(),opened=[],reads=[];
const storage={getItem:k=>cache.get(k),setItem:(k,v)=>cache.set(k,v)};
const receiptName='zura-graph-receipt-v1:director';
const old={id:'old-id',identity:'["director","",null]'};
storage.setItem(receiptName,JSON.stringify(old));
const submitted={sample:{class_type:'TestFixtureNode',inputs:{}}};
const ui={draft:structuredClone(first),storage,graph(){opened.push('draft');}};
const owner={mode:'director',director:ui,studio:{graph:{available:true,async openApiGraph(e){opened.push(e);}},showComfyGraph(){},message(t){throw Error('Unexpected notification in test');}},
  api:{async fetchApi(path){reads.push(path);return {ok:true,json:async()=>({'new-id':{prompt:[0,'new-id',submitted]},'old-id':{prompt:[0,'old-id',submitted]}})};}}};
assert.equal(studioGraphReceipt(ui,'director'),null,'Legacy receipt must not attach to an unverified draft');
assert.equal(storage.getItem(receiptName),JSON.stringify(old),'Do not delete legacy history');
ui.job={id:'old-id'};
await inspectStudioGraph(owner);
assert.equal(opened.pop().verbatim,true,'Active existing jobs still resolve by id');
ui.job=null;
rememberStudioGraph(ui,'director',submitted,'new-id');
const identity=studioGraphScope(ui,'director');
assert(!cache.get(receiptName).includes('fixture')&&!cache.get(receiptName).includes('Synthetic'),'No prompt or filename duplicate in persisted key');
ui.draft.playhead=17;ui.draft.clips.reverse();ui.draft.clips[3].asset.url='transient';
assert.equal(studioGraphScope(ui,'director'),identity);
assert.equal(studioGraphReceipt({...ui,draft:structuredClone(first)},'director').id,'new-id','Reload preserves the current submitted take');
await inspectStudioGraph(owner);
assert.equal(opened.pop().verbatim,true);
const readCount=reads.length;
const changes=[
  d=>d.engine='ltx',d=>d.fps=30,d=>d.frames=90,d=>d.prompt='Second prompt',d=>d.width=704,d=>d.seed=41,
  d=>d.clips[0].startFrame=45,d=>d.clips[0].endFrame=72,d=>d.clips[0].trimStart=7,d=>d.clips[0].useOriginal=true,d=>d.clips[0].strength=.5,
  d=>d.clips[0].asset.file='other/last.mp4',d=>d.clips[1].asset.subfolder='other',d=>d.clips[1].asset.filename='new.png',
  d=>d.clips[2].text='Other cue',d=>d.clips[3].asset.file='new.wav',d=>d.clips.pop(),
];
for(const change of changes){
  ui.draft=structuredClone(first);change(ui.draft);
  assert.equal(studioGraphReceipt(ui,'director'),null);
  await inspectStudioGraph(owner);
  assert.equal(opened.pop(),'draft');
}
assert.equal(reads.length,readCount,'Changed shots do not look up old submissions');
ui.draft=structuredClone(first);
assert.equal(studioGraphReceipt(ui,'director').id,'new-id','Undo safely reuses the matching submission');
owner.api.fetchApi=async()=>{ui.draft.clips[0].startFrame=44;return {ok:true,json:async()=>({'new-id':{prompt:[0,'new-id',submitted]}})};};
await inspectStudioGraph(owner);
assert.equal(opened.length,0,'Ignore stale graph returned during timeline edits');
assert.equal(studioGraphScope({source:{path:'test.mov'}},'alpha'),'["alpha","test.mov",null]');
console.log('PASS Director receipt identity: '+changes.length+' draft edits, seek/reorder/reload, undo, active legacy history, race protection and non-Director scope.');

// Local H3 changes the submitted sampler configuration from draft steps to 20.
assert.notEqual(studioGraphScope({draft:first},'director'),studioGraphScope({draft:first,localTurboOff:true},'director'));
