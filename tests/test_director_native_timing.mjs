// Run in repo/tests or: node test_director_native_timing.mjs path/to/web
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
const web=process.argv[2]?pathToFileURL(resolve(process.argv[2])+'/'):new URL('../web/',import.meta.url);
const use=file=>import(new URL(file,web));
const {DirectorWorkspace}=await use('studio_director.js');
const {buildDirectorGraph,directorAvailability}=await use('director_recipes.js');
const {DIRECTOR_RATES}=await use('director_timeline.js');
const {videoPreflight}=await use('studio_core_video.js');
const {MODEL_OPTION_PACKAGES}=await use('studio_model_download.js');
const {FRAME_VIDEO_MODELS}=await use('frame_video_recipes.js');
globalThis.location={search:''}; // Normal Studio must work, not just retired pilot.
const footage=(name,startFrame,endFrame,trimStart=3)=>({
  id:name,kind:'video',startFrame,endFrame,trimStart,videoDurationFrames:360,
  asset:{file:name+'.mp4',duration:6,width:640,height:384},strength:1,
});
const image=(name,startFrame)=>({id:name,kind:'image',startFrame,endFrame:startFrame+1,asset:{file:name+'.png',width:640,height:384}});
function fromWorkspace(fps,clips,engine='h3',frames=fps*3){
  const ui=Object.create(DirectorWorkspace.prototype);
  ui.draft=ui.defaults({engine,prompt:'Show opening, then closing plate',frames,fps,clips,sizePreset:'custom',width:640,height:384});
  return ui.config();
}
function chain(g){
  const ordered=[];let [key]=g.guider.inputs.conditioning;
  while(key!=='director'){
    const n=g[key];assert.equal(n.class_type,'MiniMaxH3AddGuide');
    let src=g[n.inputs.image[0]];
    while(!['VHS_LoadVideoFFmpeg','LoadImage'].includes(src.class_type))src=g[(src.inputs.images||src.inputs.image)[0]];
    ordered.unshift([src.inputs.video||src.inputs.image,n.inputs.frame_idx,src.inputs.start_time]);
    [key]=n.inputs.positive;
  }
  return ordered;
}
const original=fromWorkspace(24,[footage('close',48,70,11),footage('open',0,22,2)]);
const base=buildDirectorGraph(original,{});
console.log('Normal H3, reverse-authored clips:',JSON.stringify({timed:original.timedGuides??false,model:base.model.inputs.unet_name,customMotion:base.director.inputs.use_custom_motion,guideChain:chain(base)}));
assert.equal(original.timedGuides,true,'H3 timeline should not silently become untimed Ref2VA');
assert.deepEqual(chain(base),[['open.mp4',0,2/24],['close.mp4',48,11/24]]);
assert.equal(base.model.inputs.unet_name,FRAME_VIDEO_MODELS.model);
assert.equal(base.director.inputs.use_custom_motion,false);
assert.equal(JSON.parse(base.director.inputs.timeline_data).reference_mode,undefined);
for (const fps of DIRECTOR_RATES){
  const frames=fps*3,images=fromWorkspace(fps,[image('close',frames-1),image('open',0)]);
  const g=buildDirectorGraph(images,{}),target=Math.floor((frames-1)*24/fps);
  assert.deepEqual(chain(g).map(([file,frame])=>[file,frame]),[['open.png',0],['close.png',target]]);
  const videos=fromWorkspace(fps,[footage('close',fps*2,fps*3,5),footage('open',0,fps,1)]);
  const shots=chain(buildDirectorGraph(videos,{}));
  assert.equal(shots[0][0],'open.mp4');assert.equal(shots[0][1],0);assert.equal(shots[0][2],1/fps);
  assert.equal(shots.at(-1)[0],'close.mp4');assert.equal(shots.at(-1)[2],5/fps);
  assert.equal(shots.find(([file])=>file==='close.mp4')[1],48);
  assert(shots.every(([,sample],i)=>!i||sample>shots[i-1][1]));
}
assert.throws(()=>buildDirectorGraph(fromWorkspace(60,[image('one',0),image('two',1)]),{}),/share one H3 sample/);
// A one-frame closing still can round to the exclusive shot boundary on an FPS change.
{
  const ui=Object.create(DirectorWorkspace.prototype);
  const draft=()=>ui.defaults({engine:'h3',prompt:'Opening and closing stills',fps:24,frames:72,
    clips:[image('open',0),image('close',71)]});
  Object.assign(ui,{draft:draft(),stopTimeline(){},save(){},render(){}});
  ui.changeRate(12);
  assert.equal(ui.draft.frames,36);
  assert.deepEqual(ui.draft.clips.map(c=>[c.startFrame,c.endFrame]),[[0,1],[35,36]]);
  assert.deepEqual(chain(buildDirectorGraph(ui.config(),{})).map(([file,frame])=>[file,frame]),
    [['open.png',0],['close.png',70]]);

  ui.draft=draft();
  ui.draft.clips.splice(1,0,image('previous',70));
  const before=structuredClone(ui.draft);
  const select={};let warning='';
  ui.$=()=>select;ui.message=text=>{warning=text;};
  ui.changeRate(12);
  assert.match(warning,/share a frame/);
  assert.deepEqual(ui.draft,before,'Reject a collision without moving or dropping either still');
  assert.equal(select.value,'24');
}
// Keep the non-timeline recipe available to callers that explicitly use it.
const reference=buildDirectorGraph({...original,timedGuides:false},{});
assert.equal(reference.director.inputs.use_custom_motion,true);
assert.equal(JSON.parse(reference.director.inputs.timeline_data).reference_mode,'ON');
assert.equal(Object.hasOwn(fromWorkspace(24,[],'ltx'),'timedGuides'),false);
const pinned=buildDirectorGraph({...original,clips:original.clips.map(c=>({...c,useOriginal:true}))},{});
assert.equal(pinned.original_0_read.inputs.video,'open.mp4');assert.equal(pinned.original_1_read.inputs.video,'close.mp4');
const fields=new Set(['unet_name','clip_name','lora_name','vae_name']);
const info={};
for (const n of Object.values(base)){
  const row=info[n.class_type]??={input:{required:{}}};
  for(const [key,file] of Object.entries(n.inputs))if(fields.has(key)){
    row.input.required[key]??=['COMBO',{options:[]}];
    row.input.required[key][1].options.push('h3/subfolder/'+file);
  }
}
const scoped={timedDirector:true};
const available=directorAvailability(info,original);assert.equal(available.ready,true,JSON.stringify(available));
assert.equal(videoPreflight(base,{}),base,'Other modes are unchanged');
const copy=videoPreflight(base,info,scoped);
assert.equal(copy.model.inputs.unet_name,'h3/subfolder/'+FRAME_VIDEO_MODELS.model);
assert.equal(base.model.inputs.unet_name,FRAME_VIDEO_MODELS.model);
for(const helper of ['MiniMaxH3AddGuide','VHS_LoadVideoFFmpeg','GetImagesFromBatchIndexed']){
  const partial={...info};delete partial[helper];
  assert(directorAvailability(partial,original).missingNodes.includes(helper));
  assert.throws(()=>videoPreflight(base,partial,scoped),new RegExp(helper));
}
const alternate=structuredClone(info);alternate.UNETLoader.input.required.unet_name[1].options.push('other/'+FRAME_VIDEO_MODELS.model);
assert.throws(()=>videoPreflight(base,alternate,scoped),/Multiple files named/);
alternate.UNETLoader.input.required.unet_name[1].options=[];
assert.equal(directorAvailability(alternate,original).ready,false);
assert.throws(()=>videoPreflight(base,alternate,scoped),/Missing video requirements/);
const selected=[];
DirectorWorkspace.prototype.setMissingContext.call({draft:{engine:'h3'},availability:{ready:false},modelDownloads:{setMissingContext:key=>selected.push(key)},$:()=>({})});
assert.deepEqual(MODEL_OPTION_PACKAGES[selected[0]],['h3_first_last']);
console.log('PASS normal native H3: timeline/guide chain and trims across '+DIRECTOR_RATES.length+' rates, high-FPS collision, locked order, explicit reference recipe, LTX unchanged, helper and model preflight.');
