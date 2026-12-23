import {H3_TURBO} from '../web/studio_h3_quality.js';
import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';

import {DirectorWorkspace} from '../web/studio_director.js';

import {DIRECTOR_ENGINES,buildDirectorGraph,directorAvailability} from '../web/director_recipes.js';
import {FRAME_VIDEO_MODELS} from '../web/frame_video_recipes.js';
import {LTX_FRAME_VIDEO_MODELS} from '../web/ltx_frame_video_recipes.js';

const {document,window}=parseHTML('<html><body></body></html>');
window.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,top:0,width:960,height:540,bottom:540,right:960});
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(value){for(const option of this.querySelectorAll('option'))option.toggleAttribute('selected',option.value===String(value));}});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{configurable:true,get(){return this.hasAttribute('checked');},set(value){this.toggleAttribute('checked',!!value);}});
for(const method of ['pause','play','load'])window.HTMLElement.prototype[method]=()=>{};
let storage={};const localStorage={getItem:key=>storage[key]||null,setItem:(key,value)=>storage[key]=value};
Object.assign(globalThis,{window,document,localStorage,createImageBitmap:async()=>({width:1001,height:563,close(){}})});
const info=Object.fromEntries(['ImageScale','ImageFromBatch','TrimAudioDuration','MiniMaxH3AddGuide','LTXVAudioVAEEncode','SolidMask','SetLatentNoiseMask'].map(type=>[type,{input:{required:{}}}]));
for(const engine of DIRECTOR_ENGINES)for(const node of Object.values(buildDirectorGraph({engine:engine.id,prompt:'Test',width:960,height:544,frames:engine.defaultFrames,steps:8,seed:0,clips:[]})))info[node.class_type]={input:{required:{}}};
info.LoraLoaderModelOnly.input.required.lora_name=[[H3_TURBO]];
info.UNETLoader.input.required.unet_name=[[FRAME_VIDEO_MODELS.model,LTX_FRAME_VIDEO_MODELS.model]];
info.CLIPLoader.input.required.clip_name=[[FRAME_VIDEO_MODELS.text,LTX_FRAME_VIDEO_MODELS.text]];
info.VAELoader.input.required.vae_name=[[FRAME_VIDEO_MODELS.videoVae,FRAME_VIDEO_MODELS.audioVae,LTX_FRAME_VIDEO_MODELS.videoVae,LTX_FRAME_VIDEO_MODELS.audioVae]];
for(const name of ['MiniMaxH3SigmaShift','BlockSparseAttention'])info[name]={input:{required:{}}};
for(const engine of DIRECTOR_ENGINES)assert.equal(directorAvailability(info,{engine:engine.id}).ready,true);
let uploadName='anchor.png';let history={},queue={queue_running:[],queue_pending:[]};const calls=[],listeners=new Map();
const api={clientId:'director-test',apiURL:path=>path,addEventListener(type,handler){if(!listeners.has(type))listeners.set(type,new Set());listeners.get(type).add(handler);},removeEventListener(type,handler){listeners.get(type)?.delete(handler);},fetchApi:async(path,options)=>{calls.push({path,options});assert.equal(path,'/upload/image');return{ok:true,json:async()=>({name:uploadName,subfolder:'zura_director'})};}};
function emit(type,detail){for(const handler of listeners.get(type)||[])handler({detail});}
const owner={api,app:{},studio:{close(){}},root:document.body,async fetch(path,body){calls.push({path,body});if(path==='/object_info')return info;if(path.includes('model-downloads'))return{models:[]};if(path==='/prompt'){queue.queue_pending=[[0,'director-own']];return{prompt_id:'director-own'};}if(path.startsWith('/history'))return history;if(path==='/queue'&&body?.delete){queue={queue_running:[],queue_pending:[]};return{};}if(path==='/queue')return queue;return{};}};
const ui=new DirectorWorkspace(owner);await ui.loadModels();
assert.deepEqual([...ui.page.querySelectorAll('[data-track]')].map(el=>el.dataset.track),['shot','audio']);
assert.equal(ui.draft.frames,49);assert.equal(ui.defaults({engine:'h3'}).frames,73);
assert.equal(ui.defaults({seed:0}).seed,0);
assert.equal(ui.defaults({sizePreset:'custom'}).sizePreset,'custom');
assert.equal(ui.$('generate').disabled,true);
assert.match(ui.$('readiness').textContent,/Describe the shot/);
ui.$('prompt').value='Test direction';ui.$('prompt').oninput();
assert.equal(ui.$('generate').disabled,false);
ui.add('prompt');
ui.editDirection('Move');ui.editDirection('Move left');
assert.equal(ui.$('undo').disabled,false);
ui.restoreTimeline();assert.equal(ui.draft.clips[0].text,'Direction cue','one undo for a typing burst');
ui.restoreTimeline();assert.equal(ui.draft.clips.length,0);
ui.restoreTimeline(true);assert.equal(ui.draft.clips.length,1);
ui.restoreTimeline(true);assert.equal(ui.draft.clips[0].text,'Move left');
ui.changeRate(48);ui.restoreTimeline();assert.equal(ui.draft.fps,24);
ui.selectClip(ui.draft.clips[0].id);ui.deleteClip();assert.equal(ui.$('redo').disabled,true);
assert.equal(ui.draft.prompt,'Test direction');
ui.showResult({file:{filename:'previous.mov'}});
ui.setPlayhead(24);ui.add('prompt');
assert.equal(ui.resultView,false,'Creating a direction returns to the timeline');const direction=ui.clip();assert.equal(direction.startFrame,24);
assert.equal(ui.$('clip-strength-wrap').hidden,true,'Direction cues have no guide strength');
const directionCue=ui.page.querySelector('[data-kind="prompt"]');
ui.$('clip-text').value='Camera moves left';ui.$('clip-text').oninput();
assert.equal(ui.page.querySelector('[data-kind="prompt"]'),directionCue,'Typing leaves the timeline cue in place');
assert.equal(ui.$('empty').querySelector('span').textContent,'Camera moves left');
assert.equal(JSON.parse(localStorage.getItem('zura-director-v1')).config.clips[0].text,'Camera moves left');
ui.showResult({file:{filename:'previous.mov'}});ui.selectClip(direction.id);
assert.equal(ui.resultView,false);assert.equal(ui.draft.playhead,direction.startFrame);
ui.$('frames').value=15;ui.changeFrames();
assert.equal(ui.$('graph').disabled,true);assert.match(ui.$('readiness').textContent,/cue extends/);
ui.$('frames').value=49;ui.changeFrames();assert.equal(ui.$('generate').disabled,false);
ui.setPlayhead(12);await ui.upload('image',new File(['image'],'source.png',{type:'image/png'}));
assert.equal(ui.clip().startFrame,12);assert.equal(ui.clip().asset.file,'zura_director/anchor.png');
assert.match(ui.$('preview').src,/filename=anchor.png&subfolder=zura_director&type=input/);
const sizeChoice=ui.sizePicker.$('shape'),sizeSlider=ui.sizePicker.$('mp');
assert.equal(sizeChoice.value,'source_size');
const size=ui.config();assert.equal(size.outputWidth,1002);assert.equal(size.outputHeight,564);assert.equal(size.width,1024);assert.equal(size.height,576);
sizeChoice.value='source';sizeChoice.onchange();
const sizePopup=ui.page.querySelector('.zdir-size');sizePopup.open=true;
for(const value of [.3,.35,.4]){
  sizeSlider.value=value;sizeSlider.oninput();sizeSlider.onchange();
  assert.equal(sizePopup.open,true);assert.equal(ui.draft.megapixels,value);
}
assert.equal(ui.draft.sourceSize,false);assert.ok(ui.config().outputWidth<1002);
sizeChoice.value='source_size';sizeChoice.onchange();assert.equal(ui.config().outputWidth,1002);
sizeChoice.value='landscape';sizeChoice.onchange();sizeSlider.value=4;sizeSlider.onchange();
assert.ok(ui.config().width>2000,'Director uses the model 4K cap for presets');
sizeChoice.value='source_size';sizeChoice.onchange();
const audioEncoder=info.LTXVAudioVAEEncode;delete info.LTXVAudioVAEEncode;
ui.audioMetadata=async()=>({duration:1.25});uploadName='voice.wav';await ui.upload('audio',new File(['audio'],'Voice over.wav',{type:'audio/wav'}));assert.equal(ui.clip().asset.name,'Voice over.wav');assert.equal(ui.clip().asset.file,'zura_director/voice.wav');assert.equal(ui.clip().endFrame,42);assert.equal(ui.clip().audioDurationFrames,30);
assert.equal(ui.$('generate').disabled,true,'Adding sound immediately checks its extra encoder');
assert.ok(ui.availability.missing.includes('LTXVAudioVAEEncode'));
info.LTXVAudioVAEEncode=audioEncoder;ui.updateModelRequirements();ui.render();
// Real gesture handlers: all tracks move/resize, frame-snap, persist and cancel.
const originalClips=structuredClone(ui.draft.clips);
const image=ui.draft.clips.find(c=>c.kind==='image');
const sound=ui.draft.clips.find(c=>c.kind==='audio');
const x=frame=>14+frame*932/ui.draft.frames;
function pointer(target,frame,id=7){return{target,clientX:x(frame),pointerId:id,button:0,isPrimary:true,altKey:true,preventDefault(){}};}
function dragClip(clip,edge,from,to,cancel=false){
  const element=ui.page.querySelector(`[data-clip="${clip.id}"]`),target=edge==='move'?element:element.querySelector(`[data-edge="${edge}"]`);
  ui.$('timeline-body').onpointerdown(pointer(target,from));
  ui.$('timeline-body').onpointermove(pointer(ui.$('timeline-body'),to));
  if(cancel)ui.$('timeline-body').onpointercancel();else {ui.$('timeline-body').onpointerup(pointer(ui.$('timeline-body'),to));ui.$('timeline-body').onclick(pointer(ui.$('timeline-body'),to));}
}
const audioButton=ui.page.querySelector('[data-kind="audio"]');
ui.$('timeline-body').onpointerdown(pointer(audioButton,sound.startFrame+5));
ui.$('timeline-body').onpointerup(pointer(ui.$('timeline-body'),sound.startFrame+5));
ui.$('timeline-body').onclick(pointer(ui.$('timeline-body'),sound.startFrame+5));
assert.ok(ui.$('stage').querySelector('.zc-media-preview audio'),'A click opens the sound even when pointer capture retargets the click');
assert.equal(ui.draft.playhead,sound.startFrame,'The timeline body does not seek after activating a cue');
ui.attachmentPreview.close();
assert.equal(ui.$('clip-end').disabled,false);
dragClip(image,'end',13,20);assert.equal(image.endFrame,20,'Images have editable durations');
dragClip(image,'move',15,20);assert.deepEqual([image.startFrame,image.endFrame],[16,24],'Image stops at direction');
dragClip(image,'start',16,18);assert.deepEqual([image.startFrame,image.endFrame],[18,24]);
dragClip(image,'move',20,12,true);assert.deepEqual([image.startFrame,image.endFrame],[18,24],'Cancelled drag restores original interval');
dragClip(image,'end',24,40);assert.equal(image.endFrame,24,'Image trim stops at direction');
dragClip(direction,'move',25,0);assert.deepEqual([direction.startFrame,direction.endFrame],[24,32],'Direction stops at image');
dragClip(direction,'move',25,35);assert.deepEqual([direction.startFrame,direction.endFrame],[34,42]);
dragClip(direction,'end',42,48);assert.equal(direction.endFrame,48);
dragClip(sound,'start',12,15);assert.equal(sound.startFrame,15);assert.equal(sound.trimStart,3,'Trimming the left edge advances the audio source offset');
const soundLength=sound.endFrame-sound.startFrame;dragClip(sound,'move',20,100);assert.equal(sound.endFrame,ui.draft.frames);assert.equal(sound.endFrame-sound.startFrame,soundLength);
ui.selectClip(image.id);ui.$('clip-end').value=26;ui.$('clip-end').onchange();assert.equal(image.endFrame,26,'Numeric image duration is no longer forced to one frame');
const timelineGraph=buildDirectorGraph({...ui.config(),prompt:"Gesture test"},info);assert.ok(Object.values(timelineGraph).some(n=>n.inputs?.timeline_data?.includes('"length":8')),'Image duration reaches the native timeline');
ui.save();const gestureReload=new DirectorWorkspace(owner);assert.deepEqual(gestureReload.draft.clips,ui.draft.clips);gestureReload.dispose();
// Add a video at an occupied frame, then fill the remaining space with a direction and an image.
ui.setPlayhead(image.startFrame);
const fetchImage=api.fetchApi;
api.fetchApi=async path=>{
  assert.equal(path,'/zura/studio/upload?kind=video');
  return {ok:true,json:async()=>({id:'video-asset',file:'motion.mp4',duration:1})};
};
await ui.upload('video',new File(['video'],'motion.mp4',{type:'video/mp4'}));
const motion=ui.clip();
motion.asset.previewPending=true;
const videoReply=api.fetchApi;
api.fetchApi=async()=>{throw Error('Connection interrupted');};
ui.playingTimeline=true;globalThis.cancelAnimationFrame??=()=>{};
await ui.refreshVideoPreview(motion);
assert.equal(ui.playingTimeline,false);assert.equal(motion.asset.previewPending,true);
assert.match(ui.$('note').textContent,/Press Play to try again/);
api.fetchApi=async()=>({ok:true,json:async()=>({preview_url:'/view?filename=playback.mp4'})});
await ui.refreshVideoPreview(motion);
assert.equal(motion.asset.previewPending,false);assert.equal(motion.asset.previewURL,'/view?filename=playback.mp4');
api.fetchApi=videoReply;
assert.deepEqual([motion.startFrame,motion.endFrame],[26,34]);
assert.equal(motion.videoDurationFrames,24);
dragClip(motion,'move',27,40);assert.equal(motion.endFrame,34);
ui.updateClip({endFrame:45});assert.equal(motion.endFrame,34,'Numeric video trim respects direction');
api.fetchApi=fetchImage;
ui.add('prompt');assert.deepEqual([ui.clip().startFrame,ui.clip().endFrame],[48,49]);
const fullCount=ui.draft.clips.length;
await ui.upload('image',new File(['image'],'another.png',{type:'image/png'}));
assert.equal(ui.draft.clips.length,fullCount);assert.match(ui.$('note').textContent,/No room/);
ui.setPlayhead(12);await ui.upload('image',new File(['image'],'another.png',{type:'image/png'}));
ui.setPlayhead(12);await ui.upload('image',new File(['image'],'another.png',{type:'image/png'}));
assert.equal(ui.clip().startFrame,13);
const shotRow=ui.page.querySelector('[data-track="shot"]');
assert.deepEqual(new Set([...shotRow.children].map(el=>el.dataset.kind)),new Set(['image','video','prompt']));
assert.equal(ui.page.querySelector('[data-track="audio"]').children.length,1);
const legacy=[
  {...image,startFrame:0,endFrame:4},{...motion,startFrame:0,endFrame:8,trimStart:3},
  {...direction,startFrame:2,endFrame:6},{...sound,startFrame:0,endFrame:30}
];
const migrated=ui.defaults({clips:legacy}).clips;
assert.deepEqual(migrated.map(c=>[c.startFrame,c.endFrame]),[[0,4],[4,12],[12,16],[0,30]]);
assert.equal(migrated[1].trimStart,3);
assert.deepEqual(ui.defaults({clips:migrated}).clips,migrated);
assert.equal(legacy[1].startFrame,0);
ui.draft.clips=structuredClone(originalClips);ui.render();
ui.selectClip(image.id);assert.equal(ui.$('original-wrap').hidden,false);
ui.$('original').checked=true;ui.$('original').onchange();assert.equal(ui.clip().useOriginal,true);
const modeReload=new DirectorWorkspace(owner);assert.equal(modeReload.draft.clips.find(c=>c.id===image.id).useOriginal,true);modeReload.dispose();
ui.selectClip(direction.id);assert.equal(ui.$('original-wrap').hidden,true);
ui.changeRate(30);assert.equal(ui.config().fps,30);assert.equal(ui.draft.frames,61);
ui.changeRate(24);ui.draft.clips=structuredClone(originalClips);ui.selectClip(image.id);
ui.$('original').checked=false;ui.$('original').onchange();
ui.draft.clips=structuredClone(originalClips);ui.render();
const timeline=ui.$('timeline-body');let focusTarget;
timeline.focus=()=>{focusTarget=timeline;};
function pressDelete(target,modifiers={}){
  const event=new window.Event('keydown',{bubbles:true,cancelable:true});
  Object.assign(event,{key:'Delete',...modifiers});
  target.dispatchEvent(event);
  return event.defaultPrevented;
}
const directionButton=timeline.querySelector(`[data-clip="${direction.id}"]`);
timeline.onpointerdown(pointer(directionButton,direction.startFrame));
assert.equal(pressDelete(timeline),false,'Delete does not interrupt an active drag');
timeline.onpointerup(pointer(timeline,direction.startFrame));
assert.equal(focusTarget,timeline,'Clicking a cue keeps keyboard focus on the surviving timeline element');
assert.equal(pressDelete(ui.$('clip-text')),false,'Editing the cue text keeps the native Delete key');
assert.equal(pressDelete(ui.$('clip-end')),false,'Editing a frame number keeps the native Delete key');
assert.equal(pressDelete(ui.$('prompt')),false,'Delete outside the timeline does not remove a cue');
assert.equal(pressDelete(timeline,{ctrlKey:true}),false,'Modified Delete is not handled');
ui.uploading=true;assert.equal(pressDelete(timeline),false,'Delete is disabled during an upload');ui.uploading=false;
assert.equal(pressDelete(focusTarget),true);
assert.equal(ui.clip(),null);
assert.deepEqual(ui.draft.clips.map(c=>c.id),originalClips.filter(c=>c.id!==direction.id).map(c=>c.id));
assert.equal(pressDelete(timeline),false,'A repeated keypress cannot remove another cue');
const deletionReload=new DirectorWorkspace(owner);assert.deepEqual(deletionReload.draft.clips,ui.draft.clips);deletionReload.dispose();
ui.draft.clips=originalClips;ui.render();
// A late H3 readiness reply must never enable the LTX worker.
{
  const original=api.fetchApi,requests=[];
  globalThis.location=new URL('http://127.0.0.1:8188/');
  api.fetchApi=path=>new Promise(resolve=>requests.push({path,reply:configured=>resolve({ok:true,json:async()=>({configured})})}));
  ui.changeEngine('h3');
  ui.selectCloudRoute('private');
  ui.changeEngine('ltx');
  assert.deepEqual(requests.map(r=>r.path),['/zura/studio/director/cloud/config?engine=h3','/zura/studio/director/cloud/config?engine=ltx']);
  requests[1].reply(false);await new Promise(resolve=>setImmediate(resolve));
  requests[0].reply(true);await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.deploymentStatus.configured,false);
  const localInfo=ui.modelInfo, draft=structuredClone(ui.draft);
  const preflights=[];
  api.fetchApi=async(path,options)=>{
    if(path.endsWith('/preflight')){
      preflights.push(JSON.parse(options.body).graph);
      return {ok:false,status:400,json:async()=>({error:'Stop after local preflight'})};
    }
    return {ok:true,json:async()=>({configured:false})};
  };
  for(const engine of ['h3','ltx']){
    // Simulate a clean machine without local model files and a conflicting
    // local node pack. Only the worker's server-side inventory is relevant.
    ui.modelInfo={MiniMaxH3DirectorCS:{python_module:'custom_nodes.other'}};
    ui.draft={...draft,engine,prompt:'Track the orange cube',frames:101,fps:24,
      clips:[{kind:'prompt',text:'Move right',id:'test',startFrame:1,endFrame:70}]};
    await ui.generate();
    assert.equal(preflights.length,engine==='h3'?1:2);
    assert.deepEqual(preflights.at(-1),JSON.parse(JSON.stringify(buildDirectorGraph(ui.config()))));
  }
  // Shared checks send the canonical source plus explicit engine settings.
  const sharedCalls=[];
  api.fetchApi=async(path,opts)=>{
    sharedCalls.push({path,body:opts.body&&JSON.parse(opts.body)});
    if(path.endsWith('/preflight'))
      return {ok:false,status:400,json:async()=>({error:'Missing adapter on shared Cloud'})};
    return {ok:true,json:async()=>({configured:true})};
  };
  ui.selectCloudRoute('full');
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.$('cloud-method').value,'full');
  assert.equal(ui.$('speed-row').hidden,true);
  assert.equal(ui.$('cloud-quality').hidden,false);
  assert.equal(ui.$('precision').value,'match');
  ui.$('precision').value='high';ui.$('precision').onchange();
  assert.equal(ui.$('quality-label').textContent,'BF16');
  assert.match(ui.$('quality-note').textContent,/text encoder/);
  const panel=ui.$('cloud-quality'),summary=panel.querySelector('summary');
  let restoredFocus;
  summary.focus=()=>{restoredFocus=true;};
  panel.setAttribute('open','');panel.open=true;
  const escape=new window.Event('keydown',{bubbles:true,cancelable:true});
  Object.assign(escape,{key:'Escape'});ui.$('precision').dispatchEvent(escape);
  assert.equal(panel.open,false);
  assert.equal(restoredFocus,true,'Escape returns to the quality button');
  await ui.generate();
  assert.match(ui.$('note').textContent,/Missing adapter/);
  assert.equal(sharedCalls.at(-1).path,'/zura/studio/director/shared/preflight');
  assert.deepEqual(sharedCalls.at(-1).body.quality,{precision:'high',speed:'match'});
  assert.deepEqual(sharedCalls.at(-1).body.graph,JSON.parse(JSON.stringify(buildDirectorGraph(ui.config()))));
  const keep=structuredClone(ui.draft.clips);
  ui.changeEngine('h3');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.$('speed-row').hidden,false);
  assert.equal(ui.$('precision').value,'match','H3 has independent settings');
  ui.$('speed').value='quality';ui.$('speed').onchange();
  ui.$('precision').value='high';ui.$('precision').onchange();
  assert.match(ui.$('quality-label').textContent,/20 steps · FP16/);
  await ui.generate();
  assert.deepEqual(sharedCalls.at(-1).body.quality,{precision:'high',speed:'quality'});
  ui.changeEngine('ltx');await new Promise(resolve=>setImmediate(resolve));
  assert.equal(ui.$('precision').value,'high');
  assert.equal(ui.$('speed').value,'match');
  assert.deepEqual(ui.draft.clips,keep);
  assert.ok(sharedCalls.every(row=>!row.path.includes('/jobs/')));
  ui.modelInfo=localInfo;ui.draft=draft;
  ui.useLocal();
  assert.equal(ui.$('cloud-quality').hidden,true);
  api.fetchApi=original;
  delete globalThis.location;
}
const clips=structuredClone(ui.draft.clips),modelElement=ui.$('model');
ui.$('engine').value='h3';ui.$('engine').onchange();assert.equal(ui.draft.engine,'h3');assert.deepEqual(ui.draft.clips,clips);assert.equal(ui.$('model'),modelElement);assert.equal(ui.draft.steps,8);assert.equal(ui.$('steps'),null);
assert.equal(ui.config().steps,10);
const h3Range=ui.h3Quality.querySelector('input');
h3Range.value='16';h3Range.onchange();
assert.equal(ui.config().steps,40);
assert.equal(ui.config().turbo,false);
ui.deploymentMode=true;
assert.equal(ui.config().steps,8);
assert.equal(ui.config().turbo,undefined);
ui.deploymentMode=false;
assert.equal(ui.config().steps,40);
h3Range.value='13';h3Range.onchange();
assert.equal(ui.config().steps,13);
ui.$('engine').value='ltx';ui.$('engine').onchange();assert.deepEqual(ui.draft.clips,clips);
ui.$('playhead-frame').value=31;ui.$('playhead-frame').onchange();assert.equal(ui.draft.playhead,31);
ui.$('timeline-body').onclick({target:ui.$('timeline-body'),clientX:480});assert.equal(ui.draft.playhead,Math.round(ui.draft.frames/2));
let pickerClicks=0;ui.$('image-file').click=()=>pickerClicks++;ui.$('timeline-body').ondblclick({target:ui.$('timeline-body'),clientX:14});assert.equal(ui.draft.playhead,0);assert.equal(pickerClicks,1);
ui.save();const restored=new DirectorWorkspace(owner);assert.deepEqual(restored.draft.clips,ui.draft.clips);assert.equal(restored.draft.engine,'ltx');assert.equal(restored.localH3Steps,13);assert.equal(restored.config().outputWidth,1002);restored.dispose();
ui.draft.prompt='A camera move';ui.draft.seed=0;ui.save();
// History attaches media on demand and keeps the displayed row stable across control changes.
ui.items=[{file:{filename:'existing.mov'}}];ui.render();
assert.equal(ui.$('history').querySelectorAll('video').length,0);
ui.$('history-toggle').click();const thumb=ui.$('history').querySelector('video');assert.ok(thumb);
ui.render();assert.equal(ui.$('history').querySelector('video'),thumb);
ui.$('history-toggle').click();assert.equal(ui.$('history').querySelectorAll('video').length,0);
ui.items=[];
// All generation is a stub; no ComfyUI prompt is sent by this test.
ui.startPolling=()=>{};await ui.generate();assert.ok(ui.job,ui.$('note').textContent);assert.equal(ui.job.id,'director-own');assert.equal(ui.job.config.seed,0);assert.equal(calls.filter(call=>call.path==='/prompt').length,1);
ui.open();
const live=ui.$('stage').querySelector('.zura-live-sample');
assert.ok(live,'Director mounts the same live sampler viewport as the other video modes');
const blob=new Blob(['frame'],{type:'image/jpeg'});
emit('b_preview_with_metadata',{jobId:'foreign',blob});
assert.equal(live.hidden,true);
emit('b_preview_with_metadata',{jobId:ui.job.id,nodeId:'sample',blob});
assert.equal(live.hidden,false);assert.match(live.querySelector('img').src,/^blob:/);
emit('zura_motion_preview',{prompt_id:ui.job.id,node_id:'sample',webp:'UklGRgAA'});
assert.match(live.querySelector('img').src,/^data:image\/webp/);
ui.close();assert.equal(live.hidden,true);
ui.open();emit('progress',{prompt_id:ui.job.id,value:2,max:8});emit('b_preview',blob);
assert.equal(live.hidden,false,'An open Director can resume a running sampler');
assert.equal(calls.find(call=>call.path==='/prompt').body.extra_data.comfy_usage_source,'zura-studio');
emit('progress',{prompt_id:'foreign',node:'sample',value:1,max:8});assert.notEqual(ui.$('bar').value,12.5);
emit('progress',{prompt_id:'director-own',node:'sample',value:4,max:8});assert.equal(ui.$('bar').value,50);
emit('execution_start',{prompt_id:'director-own'});emit('executing','sample');assert.match(ui.$('progress-title').textContent,/Generate LTX Director/);
history={'director-own':{status:{completed:true},outputs:{save:{videos:[{filename:'shot.mp4',subfolder:'director',type:'output'}]}}}};await ui.poll();assert.equal(ui.job,null);assert.equal(ui.items.length,1);assert.equal(ui.$('result').hidden,false);
assert.equal(live.hidden,true,'Polling completion clears the last sample even without a terminal event');
const video=ui.$('result');let srcWrites=0;const setAttribute=video.setAttribute.bind(video);video.setAttribute=(name,value)=>{if(name==='src')srcWrites++;return setAttribute(name,value);};ui.render();ui.setPlayhead(10);assert.equal(srcWrites,0,'Control updates retain current video transport');
const reloaded=new DirectorWorkspace(owner);assert.equal(reloaded.$('result').hidden,true,'Scrubbing returns to the timeline and keeps that view on reopen');assert.equal(reloaded.items[0].file.filename,'shot.mp4');reloaded.dispose();
assert.equal(ui.reset(),true);assert.equal(ui.$('result').hidden,true);assert.equal(ui.$('preview').hidden,true);assert.equal(ui.draft.clips.length,0);assert.equal(ui.draft.prompt,'');assert.equal(ui.items.length,1);ui.$('history-toggle').click();assert.equal(ui.$('history').querySelectorAll('[data-result]').length,1);const resetReload=new DirectorWorkspace(owner);assert.equal(resetReload.$('result').hidden,true,'Reset remains empty after reopening');assert.equal(resetReload.items.length,1);resetReload.dispose();
ui.job={id:'cancel-own',started:Date.now(),config:ui.config()};history={};queue={queue_running:[[0,'cancel-own']],queue_pending:[]};await ui.cancel();assert.equal(ui.job,null);assert.deepEqual(calls.find(call=>call.path==='/interrupt').body,{prompt_id:'cancel-own'});assert.equal(ui.items.length,1);
// A late history response from an old job cannot become the new run's result.
let finishHistory;const originalFetch=ui.fetch.bind(ui);ui.fetch=path=>path.startsWith('/history/')?new Promise(resolve=>finishHistory=resolve):originalFetch(path);ui.job={id:'stale',config:ui.config()};const polling=ui.poll();const current={id:'current',config:ui.config()};ui.job=current;finishHistory({stale:{status:{completed:true},outputs:{save:{videos:[{filename:'stale.mp4'}]}}}});await polling;assert.equal(ui.job,current);assert.equal(ui.items.length,1);
ui.job=null;ui.dispose();assert.equal([...listeners.values()].reduce((sum,value)=>sum+value.size,0),0);
console.log('Director workspace regression checks passed.');
