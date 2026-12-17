import assert from 'node:assert/strict';
import {imageGraphScope,inspectStudioGraph,rememberStudioGraph,studioGraphReceipt,studioGraphScope} from '../web/studio_graph_view.js';
import {CreativeWorkspace} from '../web/studio_create.js';

const source={file:'fixtures/source.png',width:1920,height:1080};
const edit={operation:'edit',model:'flux3edit',shape:'auto',prompt:'Change the wall',references:[source,{file:'fixtures/guide.png'}],
  edit_area:{enabled:true,source_key:source.file,mask:{file:'masks/a.png'},feather:3,context:64},random:true,seed:1};
let draft=structuredClone(edit),calls=[];
const submitted={sample:{class_type:'KSampler',inputs:{seed:381}}};
const stored=new Map();
const owner={
 mode:'image',imageOperation:'edit',storage:{setItem:(k,v)=>stored.set(k,v),getItem:k=>stored.get(k)},
 studio:{graph:{available:true,async openApiGraph(value){calls.push(value);}},showComfyGraph(){},message(message){calls.push(message);}},
 api:{async fetchApi(path){assert.equal(path,'/history/shot');return {ok:true,json:async()=>({shot:{prompt:[0,'shot',submitted]}})};}},
 items:[{...edit,studio_prompt_id:'shot'}],selectedImage:0,
 config:()=>structuredClone(draft),async graph(){calls.push('current draft');}
};
rememberStudioGraph(owner,'image',submitted,'shot');
assert.doesNotMatch([...stored.values()].join(''),/Change the wall|fixtures|guide.png/);
await inspectStudioGraph(owner);
assert.equal(calls.pop().graph,submitted);
for(const change of [
 {prompt:'Move the wall'}, {model:'ph3edit'}, {random:false}, {shape:'custom',width:1280,height:720},
 {references:[source,{file:'fixtures/other.png'}]}, {editMainMissing:true}, {loras:[{name:'light',strength:0.4}]},
 {edit_area:{...edit.edit_area,feather:17}}, {edit_area:{...edit.edit_area,mask:{file:'masks/b.png'}}}
]){
 draft={...edit,...change};
 assert.equal(studioGraphReceipt(owner,'image'),null);
 await inspectStudioGraph(owner);
 assert.deepEqual(calls.splice(0),['current draft']);
}
draft=structuredClone(edit);
owner.imageArea={dirty:true,revision:2,async flush(){calls.push('saved mask');draft.edit_area.mask.file='masks/fresh.png';this.dirty=false;}};
await inspectStudioGraph(owner);
assert.deepEqual(calls.splice(0),['saved mask','current draft']);
const stack={width:1920,height:1080,conditioningInput:{file:'layers/composed.png'}};
owner.items[0].studio_view_scope=imageGraphScope(edit,stack);
draft={...edit,references:[{...source,...stack.conditioningInput},edit.references[1]],edit_area:{...edit.edit_area,source_key:stack.conditioningInput.file},seed:987};
assert.equal(studioGraphScope(owner,'image'),owner.items[0].studio_view_scope);
await inspectStudioGraph(owner);
assert.equal(calls.pop().graph,submitted,'The selected layered take reopens its exact submitted graph');
owner.api.fetchApi=async()=>{draft.prompt='Different prompt';return {ok:true,json:async()=>({shot:{prompt:[0,'shot',submitted]}})};};
await inspectStudioGraph(owner);
assert.equal(calls.length,0,'Do not open a graph fetched for a previous draft');
draft.editMainMissing=true;
await assert.rejects(CreativeWorkspace.prototype.graph.call(owner),/main image/);
draft.editMainMissing=false;
owner.imageArea.prepare=async()=>({...draft.edit_area,mask:{file:'masks/fresh.png'}});
owner.imageGraph=async c=>{assert.equal(c.edit_area.mask.file,'masks/fresh.png');return submitted;};
await CreativeWorkspace.prototype.graph.call(owner);
assert.equal(calls.pop().graph,submitted);
console.log('Image Graph View tracks the exact recipe, pending brush work and active layer.');

// A route change must not expose a stale local graph, or a paid one after switching back.
const director={draft:{engine:'h3',clips:[]},creditMode:false,$:()=>({value:'480p'})};
rememberStudioGraph(director,'director',submitted,'local');
director.creditMode=true;
assert.equal(studioGraphReceipt(director,'director'),null);
rememberStudioGraph(director,'director',submitted,'hosted');
director.$=()=>({value:'720p'});
assert.equal(studioGraphReceipt(director,'director'),null);
director.creditMode=false;
assert.equal(studioGraphReceipt(director,'director'),null);
owner.mode='video';
Object.assign(owner.studio,{$:()=>({value:'auto'}),cloudViewport:()=>true,activeGraphPrompt:()=> 'local',
  graphView:async()=>{throw Error('Use Local for an editable graph.');}});
owner.api.fetchApi=async()=>{throw Error('No local request expected');};
await inspectStudioGraph(owner);
assert.deepEqual(calls.splice(0),['Use Local for an editable graph.']);
console.log('Local and Credits do not share graph receipts.');
