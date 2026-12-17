import assert from 'node:assert/strict';
import {buildDirectorGraph,directorAvailability} from '../web/director_recipes.js';
import {DIRECTOR_RATES} from '../web/director_timeline.js';
import {DirectorWorkspace} from '../web/studio_director.js';
import {PlateWorkspace} from '../web/studio_plate.js';
import {rippleStudioValidation} from '../web/studio_ripple_recipes.js';
import {videoPreflight} from '../web/studio_core_video.js';
import {MODEL_OPTION_PACKAGES} from '../web/studio_model_download.js';

globalThis.location={search:'?zura=legacy-core'};
const still=(file,startFrame,useOriginal=false,length=1)=>({
  kind:'image',startFrame,endFrame:startFrame+length,asset:{file},useOriginal,
});
const shot=(frames,fps,clips)=>({engine:'h3',timedGuides:true,prompt:'red becomes blue',width:512,height:288,frames,fps,clips});
const timeline=g=>JSON.parse(g.director.inputs.timeline_data);
function guideChain(g){
  const chain=[];
  let [id]=g.guider.inputs.conditioning;
  while(id!=='director'){
    const n=g[id];
    assert.equal(n.class_type,'MiniMaxH3AddGuide');
    let [source]=n.inputs.image;
    while(g[source].class_type!=='LoadImage')[source]=g[source].inputs.image;
    chain.unshift([g[source].inputs.image,n.inputs.frame_idx]);
    [id]=n.inputs.positive;
  }
  return chain;
}
// Insert blue first. Visual order, not upload order, must determine guidance.
for(const fps of DIRECTOR_RATES){
  const n=fps*4;
  const g=buildDirectorGraph(shot(n,fps,[still('blue.png',n-1),still('red.png',0)]));
  assert.deepEqual(guideChain(g),[['red.png',0],['blue.png',Math.floor((n-1)*24/fps)]]);
  assert(!timeline(g).segments.some(s=>s.type==='image'),'No competing automatic endpoint roles');
  if(fps!==24)assert.equal(Number(g.timeline_rate.inputs.indexes.split(',').at(-1)),guideChain(g).at(-1)[1]);
}
for(const n of [5,10,24,120]){
  const g=buildDirectorGraph(shot(n,24,[still('blue.png',n-1)]));
  assert.deepEqual(guideChain(g),[['blue.png',n-1]],'Closing-only image must not become an opening cue or a discarded middle');
}
const native=buildDirectorGraph(shot(39,24,[still('blue.png',38),{...still('red.png',0),isEndFrame:true}]));
assert.deepEqual(timeline(native).segments.filter(s=>s.type==='image').map(s=>[s.imageFile,s.isEndFrame]),[['red.png',false],['blue.png',true]]);
const locked=buildDirectorGraph(shot(5,24,[still('blue.png',2,true,3),still('red.png',0,true,2)]));
assert.deepEqual(Object.values(locked.timeline_join_0.inputs),[['original_0_hold',0],['original_1_hold',0]]);
assert.equal(locked.original_0_read.inputs.image,'red.png');
assert.equal(locked.original_1_read.inputs.image,'blue.png');
const video={kind:'video',startFrame:10,endFrame:32,asset:{file:'synth.mp4'},videoDurationFrames:40,trimStart:7};
const mixed=buildDirectorGraph(shot(40,24,[video,still('red.png',0)]));
assert.equal(mixed.director.inputs.use_custom_motion,false);
assert.equal(mixed.plate_0_guide_10_22.inputs.frame_idx,10);
assert.equal(mixed.plate_0_read.inputs.start_time,7/24);
assert.throws(()=>buildDirectorGraph(shot(48,48,[still('red.png',0),still('blue.png',1)])),/share one H3 sample/);
const schema={
  input:{required:{clip:['CLIP'],vae:['VAE'],timeline_data:['STRING'],start_frame:['INT'],end_frame:['INT'],duration_frames:['INT']},
    optional:{audio_vae:['VAE'],model:['MODEL'],global_prompt:['STRING'],frame_rate:['FLOAT']}},
  output:['MODEL','CONDITIONING','LATENT','AUDIO']
};
for(const owner of ['custom_nodes.minimaxh3-director','custom_nodes.ComfyUI-MiniMaxH3-Director']){
  const info={MiniMaxH3DirectorCS:{python_module:owner,...schema}};
  assert.doesNotThrow(()=>buildDirectorGraph(shot(39,24,[]),info));
  assert.throws(()=>buildDirectorGraph(shot(39,24,[]),{MiniMaxH3DirectorCS:{...info.MiniMaxH3DirectorCS,output:[]}}),/output ports/);
  assert(directorAvailability(info,shot(10,24,[still('blue.png',9)])).missingNodes.includes('MiniMaxH3AddGuide'));
}
const loader={load:{class_type:'UNETLoader',inputs:{unet_name:'model.safetensors'}}};
const models=options=>({UNETLoader:{input:{required:{unet_name:['COMBO',{options}]}}}});
assert.equal(videoPreflight(loader,models(['folder/model.safetensors'])).load.inputs.unet_name,'folder/model.safetensors');
assert.equal(loader.load.inputs.unet_name,'model.safetensors');
assert.throws(()=>videoPreflight(loader,models(['A/model.safetensors','B/model.safetensors'])),/Multiple files/);
assert.throws(()=>videoPreflight(loader,models([])),/model.safetensors/);
assert.throws(()=>videoPreflight(locked,{}),/MiniMax H3 Director/);
assert.deepEqual(MODEL_OPTION_PACKAGES.h3_director_local,['h3_first_last']);
assert.equal(DirectorWorkspace.prototype.defaults({engine:'ltx'}).engine,'h3');
const plate=new PlateWorkspace({});
plate.primary={state:{plateRemoveEngine:'h3_fill',plateEngine:'h3',startFrame:5},busy:()=>false};
plate.action='remove';
await plate.chooseVideoModel('h3_fill');
assert.equal(plate.videoModel(),'remove');
assert.equal(plate.usesVideoRunner(),false);
for(const action of ['paint','replace']){
  plate.action=action;
  assert.equal(plate.videoModel(),'h3');
  assert(plate.usesVideoRunner());
  const config={engine:'ltx',source:'synth.mov',startFrame:5,frameCount:19,sequenceFps:24,width:512,height:320,plateAction:action};
  assert.match(rippleStudioValidation({...config,anchors:[{file:'late.png',frame:8}]}),/first frame/);
  assert.equal(rippleStudioValidation({...config,anchors:[{file:'first.png',frame:5}]}),'');
}
console.log('Core: H3 temporal roles and ordered graph, all frame rates, node compatibility, file resolution and plate routing passed.');
