import assert from 'node:assert/strict';
import {AlphaWorkspace} from '../web/studio_alpha.js';
import {FaceFixWorkspace} from '../web/studio_face_fix.js';
import {ExtractPassesWorkspace} from '../web/studio_passes.js';
import {InterpolationWorkspace} from '../web/studio_interpolation.js';
import {inspectStudioGraph,rememberStudioGraph,studioGraphReceipt} from '../web/studio_graph_view.js';

const path='private/shot.mov';
const firstMask={file:'private/mask.png',source:path,frame:0};
const cases=[
  ['face_fix',FaceFixWorkspace,{portrait:{file:'private/portrait.png'}},[
    {startFrame:1},{portrait:{file:'new.png'}},{faceIndex:2},{preserveExpression:true},{steps:12}]],
  ['alpha',AlphaWorkspace,{frameCount:146},[
    {startFrame:1},{frameCount:17},{processingScale:1},{stabiliseBackground:false},{seed:123}]],
  ['passes',ExtractPassesWorkspace,{passes:['depth','roto'],rotoMethod:'matanyone',firstMask},[
    {passes:['depth']},{firstMask:{...firstMask,file:'next.png'}},{rotoMethod:'sam',subject:'ball'},
    {depthMethod:'apple'},{processingScale:.75}]],
  ['interpolation',InterpolationWorkspace,{},[
    {multiplier:4},{multiplyFPS:false},{frameCount:4}]],
];
let edits=0;
for(const [mode,Workspace,defaults,changes] of cases){
  const stored=new Map(),opened=[],reads=[];
  const storage={getItem:key=>stored.get(key),setItem:(key,value)=>stored.set(key,value)};
  const studio={graph:{available:true,openApiGraph:async payload=>opened.push(payload)},showComfyGraph(){},
    message(message){throw Error(message);}};
  const state={startFrame:0,frameCount:12,processingScale:.5,seed:42,...defaults};
  const source={path,width:640,height:360,frames:200,fps:24};
  // Exercise the actual workspace config, draft builder and Graph View entry point.
  const ui=Object.assign(Object.create(Workspace.prototype),{storage,source,state,kind:mode});
  const exact=ui.buildGraph(ui.config());
  const api={async fetchApi(url){
    reads.push(url);
    return {ok:true,json:async()=>({original:{prompt:[0,'original',exact]}})};
  }};
  const owner=ui.owner={mode,studio,api,[mode]:ui};
  const reload=()=>Object.assign(Object.create(Workspace.prototype),ui);
  rememberStudioGraph(ui,mode,exact,'original');
  source.playback_url='/refreshed';
  ui.state={...state,view:'source'};
  assert.equal(studioGraphReceipt(reload(),mode)?.id,'original');
  await inspectStudioGraph(owner);
  assert.equal(opened.pop().verbatim,true);
  assert.deepEqual(reads,['/history/original']);
  for(const change of changes){
    ui.state={...state,...change};
    await inspectStudioGraph(owner);
    const draft=opened.pop();
    assert.equal(draft.verbatim,false,mode+' '+Object.keys(change)[0]+' must open the current draft');
    assert.notDeepEqual(draft.graph,exact);
    assert.deepEqual(draft.graph,ui.buildGraph(ui.config()));
    assert.equal(studioGraphReceipt(reload(),mode),null);
    edits++;
  }
  assert.equal(reads.length,1,'An edited draft must not fetch the previous submission');
  assert.ok(![...stored.values()].join('').includes('private/'));
  ui.state=state;ui.creditMode=true;
  assert.equal(studioGraphReceipt(ui,mode),null);
  ui.creditMode=false;
  assert.equal(studioGraphReceipt(ui,mode)?.id,'original','Undo restores the exact receipt');
  api.fetchApi=async()=>{ui.state={...state,frameCount:6};return {ok:true,json:async()=>({original:{prompt:[0,'original',exact]}})};};
  await inspectStudioGraph(owner);
  assert.equal(opened.length,0,'Discard an in-flight history result after a trim edit');
}
console.log('Graph View verified '+edits+' edits across four video tools, reload, undo and changes during history lookup.');
