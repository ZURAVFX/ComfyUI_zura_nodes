import {runStudioVMInContext} from './studio_vm_fixture.mjs';
import {recoverViewportVideo} from '../web/studio_viewport_credits.js';
// Exercise the real Studio HTML and render lifecycle. A mocked render misses
// removed DOM elements that can lock the UI before an upload even starts.
// Uses the same external, test-only linkedom install as test_wan_graph.mjs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {ContentDetection} from '../web/studio_content.js';
import {clipLength,recoverClipLength} from '../web/studio_length.js';
import {stageProgress} from '../web/studio_progress.js';
import {ClipTrimmer} from '../web/studio_trim.js';

const {document,window}=parseHTML('<html><body></body></html>');
// linkedom does not implement browser select setters/selectedOptions or media
// playback. Supply those host APIs, without mocking Studio render or binding.
Object.defineProperties(window.HTMLSelectElement.prototype,{
  value:{configurable:true,get(){return this.querySelector('option[selected]')?.value ?? this.querySelector('option')?.value ?? '';},set(value){const options=[...this.querySelectorAll('option')];for(const option of options)option.removeAttribute('selected');options.find(option=>option.value===String(value))?.setAttribute('selected','');}},
  selectedOptions:{configurable:true,get(){return [...this.querySelectorAll('option')].filter(option=>option.selected);}},
});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{
  configurable:true,get(){return this.hasAttribute('checked');},set(value){
    if(value){if(this.type==='radio'&&this.name)for(const other of this.ownerDocument.querySelectorAll('input[type=radio]'))if(other!==this&&other.name===this.name)other.removeAttribute('checked');this.setAttribute('checked','');}
    else this.removeAttribute('checked');
  },
});
for(const method of ['load','pause','play'])window.HTMLElement.prototype[method]=()=>{};
const source=fs.readFileSync(new URL('../web/studio_core.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'').split('app.registerExtension({')[0];
const status={engine_ready:{wan:true,h3:true,local_scene:true,h3_viewport:true},model_files:{wan:[{ready:true,path:'wan-test.safetensors'}],h3:[{ready:true,path:'h3-test.safetensors'}],local_scene:[{ready:true,path:'ltx-test.safetensors'}]}};
const calls=[];let rejectUpload=false;
const api={apiURL:path=>path,fetchApi:async(path,options)=>{
  calls.push(path);
  if(path.endsWith('/status'))return {ok:true,json:async()=>status};
  if(path.endsWith('/projects'))return {ok:true,json:async()=>[]};
  assert.equal(path,'/zura/studio/upload?kind=video');
  if(rejectUpload)throw new Error('Test transfer failed');
  const file=options.body.get('file');
  return {ok:true,json:async()=>({id:'source-video',name:file.name,file:'genj_studio/test/source.mp4',duration:3,width:1280,height:720,thumbnail_url:'/view?test-thumbnail'})};
}};
const savedStorage=new Map();
const context={hasCreditSession:async()=>true,document,window,Event:window.Event,api,ContentDetection,clipLength,recoverClipLength,stageProgress,ClipTrimmer,FormData,URLSearchParams,AbortController,setTimeout,clearTimeout,setInterval:()=>1,clearInterval(){},crypto:globalThis.crypto,localStorage:{getItem:key=>savedStorage.get(key)||null,removeItem:key=>savedStorage.delete(key),setItem:(key,value)=>savedStorage.set(key,String(value))}};
vm.createContext(context);runStudioVMInContext(source+'\nthis.Studio=ArtistStudio;',context);
const ui=new context.Studio(),checklist=ui.$('model-checklist');
ui.config.engine='wan';ui.config.h3_character_method='control';
await ui.open();
assert.equal(ui.$('model-checklist'),checklist,'First render must preserve the model checklist until status arrives');
assert.match(checklist.textContent,/wan-test/);
assert.equal(ui.$('message').hidden,true,'Status arrival must not throw a hidden render error');
for(let i=0;i<3;i++)ui.render();
assert.equal(ui.busy,false);

// The actual bound drop handler must reach the HTTP client after startup/status.
let stopped=false,prevented=false;
const file=new File(['offline video fixture'],'source.mp4',{type:'video/mp4'});
await ui.$('source-drop').ondrop({dataTransfer:{files:[file]},stopPropagation(){stopped=true;},preventDefault(){prevented=true;}});
assert.ok(stopped && prevented);
assert.equal(calls.filter(path=>path.includes('/upload?')).length,1);
assert.equal(ui.source.name,'source.mp4');
assert.equal(ui.$('source-poster').hidden,false);
assert.equal(ui.$('source-poster').getAttribute('src'),'/view?test-thumbnail');
assert.equal(ui.$('player').src,'/view?filename=source.mp4&subfolder=genj_studio%2Ftest&type=input');
assert.equal(ui.$('source').disabled,false);
assert.equal(ui.busy,false);

// Switching model help must preserve the same live checklist, its contents and
// the installation guide, including across repeated renders and later uploads.
for(const engine of ['h3','local','wan']){
  Object.assign(ui.config,{engine,workflow_mode:engine==='local'?'motion':'swap',edit_area:engine==='local'?'scene':'mask'});
  ui.syncForm();ui.render();ui.render();
  assert.equal(ui.$('model-checklist'),checklist);
  assert.match(checklist.textContent,new RegExp(engine==='local'?'ltx-test':engine+'-test'));
  assert.ok(ui.container.querySelector('.gs-model-help a[href*="INSTALL_STUDIO"]'));
}

rejectUpload=true;
await ui.upload('source',file);
assert.equal(ui.busy,false);
assert.match(ui.$('message').textContent,/Test transfer failed/);
assert.equal(ui.$('source').disabled,false);
rejectUpload=false;
await ui.$('source').onchange({target:{files:[file],value:'source.mp4'},stopPropagation(){}});
assert.equal(ui.$('message').hidden,true);
assert.equal(ui.busy,false);

// A future render failure must never leave the busy flag stuck. It must be
// reported, skip the action safely and allow a later healthy upload to succeed.
const render=ui.render;let actionReached=false;
ui.render=()=>{throw new Error('Test rendering failed');};
await ui.perform(()=>{actionReached=true;});
assert.equal(actionReached,false);
assert.equal(ui.busy,false);
assert.match(ui.$('message').textContent,/Test rendering failed/);
ui.render=render;
await ui.upload('source',file);
assert.equal(ui.busy,false);
assert.equal(ui.$('source').disabled,false);
assert.equal(ui.$('message').hidden,true);
console.log('Studio actual-DOM startup/status, repeated render, model switch, drop/picker upload, thumbnail and failure recovery pass.');

// The approved head route is an explicit H3 choice, never inferred from the
// historical selection scope. Test its real controls, render and HTTP action.
ui.project=null;ui.source={...ui.source,has_audio:true,duration:3};
ui.references=[{id:'portrait',name:'portrait.png',url:'/portrait.png'}];
ui.character=ui.references[0];ui.lookMode='build';
ui.modelStatus={...status,engine_ready:{...status.engine_ready,h3_head_swap:true}};
Object.assign(ui.config,{engine:'h3',workflow_mode:'swap',scope:'head',h3_head_swap:false,edit_area:'mask',duration:2,length_mode:'custom'});
ui.syncForm();ui.render();
assert.equal(ui.$('head-replacement').value,'character','Legacy head scope must not opt into a different recipe');
ui.$('head-replacement').value='head';
await ui.$('head-replacement').onchange();
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.h3_head_swap,true);
assert.equal(ui.readConfig().scope,'head');
assert.equal(ui.readConfig().h3_attention,'kitchen');
assert.equal(ui.readConfig().h3_steps,10);
assert.equal(ui.$('h3-steps-setting').hidden,false);
for(const [position,count] of [[15,15],[16,40],[10,10]]){
  const slider=ui.h3QualitySlider.querySelector('input');
  slider.value=String(position);slider.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(ui.readConfig().h3_steps,count);
  assert.equal(ui.config.h3_steps,count);
}
assert.equal(ui.$('audio-settings').hidden,true);
assert.equal(ui.$('quality-setting').hidden,true);
assert.equal(ui.$('image-editor').hidden,true);
assert.equal(ui.$('selection-options').hidden,true);
assert.equal(ui.$('primary').disabled,false);
assert.match(ui.$('primary').textContent,/Generate head swap/);
assert.ok([...ui.$('graph-stage').options].filter(o=>!o.hidden).every(o=>['auto','h3'].includes(o.value)));
for(const [patch,message] of [[{has_audio:false},/original video audio/],[{has_audio:true,duration:3},/0.21 to 2 seconds/]]){
  Object.assign(ui.source,patch);ui.config.length_mode=patch.has_audio?'original':'custom';ui.syncForm();ui.render();
  assert.equal(ui.$('primary').disabled,true);assert.match(ui.$('action-note').textContent,message);
}
delete ui.source.has_audio;ui.config.length_mode='custom';ui.syncForm();ui.render();
assert.equal(ui.$('primary').disabled,false,'Older video metadata is checked by the backend without forcing a reupload');
ui.source.has_audio=true;ui.config.length_mode='custom';ui.config.duration=2;ui.syncForm();
const headCalls=[];api.fetchApi=async(path,options)=>{
  const body=options?.body?JSON.parse(options.body):null;headCalls.push({path,body});
  if(path==='/zura/studio/projects')return {ok:true,json:async()=>({id:'head-project',phase:'new',config:body.config,references:ui.references,source:ui.source})};
  if(path.endsWith('/action'))return {ok:true,json:async()=>({...ui.project,phase:'done',results:[],actions:[]})};
  throw new Error('Unexpected head-swap request '+path);
};
await ui.primary();
assert.equal(ui.busy,false);assert.equal(ui.$('message').hidden,true,ui.$('message').textContent);
assert.deepEqual(headCalls.map(c=>c.body?.action).filter(Boolean),['h3'],'No prepare, approve or image-generation stage');
assert.equal(headCalls[0].body.config.h3_head_swap,true);
assert.equal(headCalls[0].body.character,'portrait');
ui.project=null;ui.$('head-replacement').value='character';await ui.$('head-replacement').onchange();
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.h3_head_swap,false);assert.equal(ui.config.scope,'person');
assert.equal(ui.$('audio-settings').hidden,false);assert.equal(ui.$('quality-setting').hidden,false);
console.log('H3 head-swap actual-DOM opt-in, compatibility reset, audio/length gates, direct render, graph stages and full-character recovery pass.');

// The recommended character path does not demand an image model or generated
// frame. Background replacement instead exposes the normal scene-image review.
ui.project=null;ui.lookMode='build';ui.creative={mode:'video',open(){},close(){}};
Object.assign(ui.config,{engine:'h3',workflow_mode:'swap',scope:'person',h3_head_swap:false,h3_character_method:'openjutsu',openjutsu_background:'keep',openjutsu_direct:true,audio_id:'',lip_sync:false,edit_area:'mask',length_mode:'custom',duration:2});
ui.modelStatus={...status,engine_ready:{...status.engine_ready,openjutsu:true}};
ui.syncForm();ui.render();
assert.equal(ui.directViewport(),false);
assert.equal(ui.$('image-editor').hidden,true);
assert.equal(ui.$('video-options').hidden,true);
assert.equal(ui.$('primary').disabled,false);
assert.match(ui.$('primary').textContent,/Generate subject mask/);
assert.match(ui.$('models').textContent,/OpenJutsu/);
assert.equal(ui.$('h3-steps-setting').hidden,false);
assert.equal(ui.$('sampling-setting').hidden,true);
assert.equal(ui.h3QualitySlider.value,10,'Old eight-step settings migrate to ten');
const steps=ui.$('h3-steps-setting').querySelector('input[type=range]');
const turboStatus=ui.modelStatus;
ui.modelStatus={...turboStatus,engine_ready:{...turboStatus.engine_ready,openjutsu:false},
  h3_full:{engine_ready:{openjutsu:true},model_files:{openjutsu:[{filename:'character.safetensors',ready:true}]}}};
for(const [position,count] of [[15,15],[16,40],[10,10]]){
  steps.value=String(position);steps.onchange();
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(ui.config.h3_steps,count);
  assert.equal(ui.readConfig().h3_steps,count);
  assert.equal(ui.config.quality,count===40?'detailed':'fast');
  assert.equal(ui.modelStatus.engine_ready.openjutsu,count===40,'Full sampling skips the missing Turbo file');
  ui.syncForm();ui.render();
  assert.equal(ui.h3QualitySlider.value,count);
  const popup=ui.h3QualitySlider.closest('.zhq-popup');
  if(popup)assert.equal(popup.querySelector('summary').textContent,(count===40?'Full':'Turbo')+' · '+count+' steps');
}
ui.modelStatus=turboStatus;
const dialogue=ui.referenceAudioConfig({id:'dialogue'});
assert.equal(dialogue.h3_character_method,'control');
assert.equal(dialogue.openjutsu_direct,false);
assert.equal(dialogue.audio_id,'dialogue');
assert.equal(dialogue.lip_sync,true);
assert.equal(ui.$('openjutsu-background-setting').hidden,false);
Object.assign(ui.config,{openjutsu_background:'replace',openjutsu_direct:false,edit_area:'scene'});
ui.syncForm();ui.render();
assert.equal(ui.directViewport(),false);
assert.equal(ui.container.querySelector('input[name="gs-look"][value="direct"]').closest('label').hidden,true);
assert.match(ui.$('look-note').textContent,/complete scene/);
Object.assign(ui.config,{h3_character_method:'control',openjutsu_background:'keep',edit_area:'mask'});ui.syncForm();
console.log('OpenJutsu direct reference, explicit background choice and separate starting-frame review pass.');

// A single forward path: the image prompt stays in the bottom composer, and video tuning
// appears only after an actual frame has been explicitly approved. Selection remains inspectable.
Object.assign(ui.config,{engine:'wan',workflow_mode:'swap',scope:'person',edit_area:'mask',h3_head_swap:false});
ui.project={id:'masked',phase:'approved',review:'mask',approval:'key',prepared_key:'key',actions:[]};ui.lookMode='build';ui.syncForm();ui.render();
assert.ok(ui.$('image-editor').closest('.gs-composer'),'Image prompt belongs to the persistent composer');
assert.equal(ui.$('image-editor').hidden,false);
assert.equal(ui.$('redesign').hidden,true,'No duplicate first-frame action');
assert.equal(ui.$('video-options').hidden,true);
assert.match(ui.$('primary').textContent,/Create starting frame/);
ui.project={id:'flow',phase:'opening',review:'shot',approval:'key',prepared_key:'key',opening_input:{file:'frame.png'},opening_key:'frame',opening_url:'/frame.png',mask_url:'/mask.mp4',guide_url:'/guide.mp4',selected_url:'/source.mp4',actions:[]};
ui.render();
assert.equal(ui.$('video-options').hidden,true);
assert.match(ui.$('primary').textContent,/Use image & continue/);
await ui.primary();
assert.equal(ui.$('video-options').hidden,false);
assert.equal(ui.$('opening').hidden,false);
assert.match(ui.$('primary').textContent,/Generate video/);
assert.equal(ui.$('redesign').hidden,false);
ui.$('preview-tabs').querySelector('[data-view="mask"]').click();
assert.equal(ui.$('player').src,'/mask.mp4');
assert.equal(ui.$('opening').hidden,true);
ui.$('preview-tabs').querySelector('[data-view="look"]').click();
assert.equal(ui.$('opening').hidden,false);
assert.match(ui.$('primary').textContent,/Generate video/);
console.log('One starting-frame action, staged video controls and selection/frame review pass.');

// The newer full-frame Wan model is an explicit choice, not the masked Wan recipe.
ui.project=null;Object.assign(ui.config,{engine:'wan2',workflow_mode:'motion',edit_area:'scene',h3_head_swap:false});
ui.syncForm();ui.render();
const wan2=ui.container.querySelector('input[name="gs-engine"][value="wan2"]');
assert.equal(wan2.closest('label').hidden,false);
const wan2Config=ui.readConfig();
assert.equal(wan2Config.engine,'wan2');assert.equal(wan2Config.workflow_mode,'motion');assert.equal(wan2Config.edit_area,'scene');assert.equal(wan2Config.resolution,832);
assert.equal(ui.$('selection-options').hidden,true);assert.equal(ui.$('audio-settings').hidden,true);
ui.project={id:'wan2',phase:'opening',review:'review',approval:'key',prepared_key:'key',opening_input:{file:'frame.png'},opening_key:'frame2',opening_url:'/frame.png',actions:[]};
ui.render();await ui.primary();assert.equal(ui.$('primary').disabled,true,'Missing Animate 2 weights must gate video generation after image review');
ui.modelStatus={...status,engine_ready:{...status.engine_ready,wan2:true}};ui.render();
assert.equal(ui.$('primary').disabled,false);
console.log('Wan Animate 2 visible full-frame option, safe payload and model setup gate pass.');

// Model handoffs must clear the previous sampler's metrics immediately. The
// operation stays visible while the native substatus explains the current wait.
ui.project={...ui.project,phase:'working',actions:[{id:'video-action',stage:'wan2',state:'running'}],progress:{action_id:'old-frame-action',action_stage:'design',state:'running',stage_label:'Sampling image',stage_percent:80,step:8,total_steps:10,stage_remaining_seconds:12,eta_confidence:'measured'}};
ui.render();
assert.equal(ui.$('working').hidden,false);
assert.match(ui.$('working-title').textContent,/Generating video.*Wan Animate 2/);
assert.equal(ui.$('working-percent').textContent,'');
assert.equal(ui.$('working-progress').hasAttribute('aria-valuenow'),false);
assert.equal(ui.$('working-progress').classList.contains('is-indeterminate'),true);
assert.doesNotMatch(ui.$('working-meta').textContent,/Step/);
assert.doesNotMatch(ui.$('working-detail').textContent,/left/);
ui.project.progress={action_id:'video-action',action_stage:'wan2',state:'preparing',stage_label:'Loading inputs',stage_elapsed_seconds:9,stage_percent:80,step:8,total_steps:10,stage_remaining_seconds:12,eta_confidence:'measured'};
ui.render();
assert.equal(ui.$('working-detail').textContent,'Loading inputs');
assert.equal(ui.$('working-percent').textContent,'');
assert.equal(ui.$('working-meta').textContent,'9s elapsed');
assert.equal(ui.$('live-cancel').hidden,false);
assert.equal(ui.$('live-cancel').disabled,false);
ui.project.progress={...ui.project.progress,state:'running',stage_label:'Generating video',stage_percent:25,step:2,total_steps:8,stage_remaining_seconds:30};
ui.render();
assert.equal(ui.$('working-percent').textContent,'25%');
assert.equal(ui.$('working-progress').getAttribute('aria-valuenow'),'25');
assert.match(ui.$('working-detail').textContent,/About 30s left in this step/);
assert.match(ui.$('working-meta').textContent,/Step 2 of 8/);
console.log('Actual-DOM image-to-video handoffs clear stale progress; loaders and live sampling remain distinct and cancellable.');

// Camera direction is a separate guided task: no mask, no character required,
// and animation waits for the camera still to exist and be reviewed.
ui.project=null;ui.references=[];ui.character=null;ui.readyAsset=null;ui.lookMode='build';
ui.source={...ui.source,has_audio:true,duration:2};
Object.assign(ui.config,{engine:'wan',workflow_mode:'camera',audio_id:'stale-audio',lip_sync:true,remove_text:true});
ui.modelStatus={...status,engine_ready:{...status.engine_ready,h3_camera:true}};
ui.selectWorkflow();ui.syncForm();ui.render();
assert.equal(ui.config.engine,'h3');
assert.equal(ui.hasLook(),true,'A camera preset can create a still without appearance references');
assert.equal(ui.$('camera-look').hidden,false);
assert.equal(ui.$('selection-options').hidden,true);
assert.equal(ui.$('audio-settings').hidden,true);
assert.equal(ui.$('image-editor').hidden,true,'Camera direction replaces the generic image prompt');
assert.equal(ui.$('video-options').hidden,true);
assert.match(ui.$('primary').textContent,/Create camera still/);
assert.match(ui.$('engine-hint').textContent,/H3 CrossView/);
assert.equal(ui.$('model-prompt').hidden,true,'Camera direction is the only prompt field for this task');
for(const engine of ui.container.querySelectorAll('input[name="gs-engine"]'))assert.equal(engine.closest('label').hidden,engine.value!=='h3');
ui.$('camera_preset').value='Custom prompt only';ui.render();
assert.equal(ui.$('primary').disabled,true);
ui.$('camera_prompt').value='A left profile view at eye level.';ui.$('camera_prompt').oninput();
assert.equal(ui.$('primary').disabled,false);
const cameraCalls=[];api.fetchApi=async(path,options)=>{
  const body=options?.body?JSON.parse(options.body):{};cameraCalls.push({path,body});
  if(path==='/zura/studio/projects')return {ok:true,json:async()=>({id:'camera-project',phase:'new',source:ui.source,config:body.config,references:[],actions:[]})};
  if(path.endsWith('/config'))return {ok:true,json:async()=>({...ui.project,config:body.config})};
  if(path.endsWith('/action'))return {ok:true,json:async()=>({...ui.project,phase:body.action==='animate'?'done':'opening',review:null,approval:null,prepared_key:null,opening_key:'camera-frame',opening_input:{file:'camera.png'},opening_url:'/camera.png',actions:[],results:[]})};
  throw new Error('Unexpected camera request '+path);
};
await ui.primary();
assert.equal(ui.$('message').hidden,true,ui.$('message').textContent);
assert.equal(ui.$('opening').hidden,false,JSON.stringify(cameraCalls));
assert.equal(ui.$('camera-regenerate').hidden,false);
assert.match(ui.$('primary').textContent,/Use image & continue/);
assert.match(ui.$('preview-title').textContent,/Review your camera still/);
assert.equal(ui.$('redesign').disabled,false,'Camera still regeneration does not require mask approval');
assert.equal(ui.container.querySelector('[data-step="2"] strong').textContent,'Review & render');
ui.$('camera_prompt').value='A wider profile.';ui.$('camera_prompt').oninput();
assert.match(ui.$('primary').textContent,/Regenerate image/);
assert.equal(ui.$('video-options').hidden,true,'A changed camera direction requires a new still before video options');
ui.$('camera_prompt').value='A left profile view at eye level.';ui.render();
const originalCameraSeed=ui.config.seed;
await ui.$('redesign').onclick();
assert.notEqual(ui.config.seed,originalCameraSeed,'Regenerate creates a new camera still without a mask approval');
assert.equal(cameraCalls.at(-1).body.action,'design');
await ui.primary();
assert.equal(cameraCalls.at(-1).body.action,'design','Approving the image does not start a video');
assert.equal(ui.$('model-prompt').hidden,false,'Video direction appears after camera image approval');
await ui.primary();
assert.deepEqual(cameraCalls.map(c=>c.body.action).filter(Boolean),['create_look','design','animate']);
const cameraConfig=cameraCalls[0].body.config;
assert.equal(cameraConfig.camera_preset,'Custom prompt only');
assert.equal(cameraConfig.camera_prompt,'A left profile view at eye level.');
assert.equal(cameraConfig.edit_area,'scene');assert.equal(cameraConfig.audio_id,'');assert.equal(cameraConfig.lip_sync,false);assert.equal(cameraConfig.remove_text,false);
ui.references=[{id:'room-reference',url:'/room.png',name:'Room',role:'environment'}];ui.render();
const cameraRole=ui.$('reference-gallery').querySelector('[data-reference-role]');
assert.deepEqual([...cameraRole.options].map(option=>option.textContent),['Person','Room']);
assert.equal(cameraRole.value,'environment','Room references remain distinct from identity references');
ui.project=null;ui.source.has_audio=false;ui.render();
assert.equal(ui.$('primary').disabled,true);
assert.match(ui.$('action-note').textContent,/original audio track/);
console.log('Camera actual-DOM optional references, presets, source-audio gate and still-review-before-video flow pass.');

// Step navigation must never scroll the fixed Studio shell or Comfy behind it.
// Emulate a control below its panel and native focus's automatic ancestor scroll.
window.matchMedia=()=>({matches:true});
const controlPanel=ui.container.querySelector('.gs-controls');
const lookPanel=ui.container.querySelector('.gs-look');
const box=(top,height)=>({top,bottom:top+height,height});
controlPanel.getBoundingClientRect=()=>box(100,500);
lookPanel.getBoundingClientRect=()=>box(800,150);
controlPanel.scrollTop=0;ui.container.scrollTop=0;document.body.scrollTop=0;
const focused=[];
const guardFocus=element=>element.focus=options=>{
  if(!options?.preventScroll)ui.container.scrollTop=400;
  focused.push(element);
};
guardFocus(ui.$('ready'));guardFocus(ui.$('source'));guardFocus(ui.$('camera_preset'));
lookPanel.scrollIntoView=()=>{throw new Error('Ancestor-scrolling navigation is forbidden');};
// Backward stage navigation now has its own stateful contract in
// test_studio_restart_navigation.mjs. Check the panel-only focus helper here.
ui.revealControl(lookPanel,ui.$('ready'));
assert.equal(controlPanel.scrollTop,350,'Only the reference panel scrolls to reveal the look section');
assert.equal(ui.container.scrollTop,0,'Step navigation must keep the fixed shell at the top');
assert.equal(document.body.scrollTop,0,'Comfy behind Studio must stay still');
assert.ok(focused.length);
// On mobile, the Studio shell intentionally scrolls, while the host stays fixed.
window.matchMedia=()=>({matches:false});
ui.container.getBoundingClientRect=()=>box(0,600);
ui.revealControl(lookPanel,ui.$('ready'));
assert.equal(ui.container.scrollTop,350);
assert.equal(document.body.scrollTop,0);
// Returning from a scrolled mobile layout must not reopen desktop midway down.
window.matchMedia=()=>({matches:true});
await ui.open();
assert.equal(ui.container.scrollTop,0);
console.log('Desktop step/focus navigation scrolls only its owning panel; mobile scroll and desktop reopening remain safe.');

// Camera has no mask-review record. Its changed angle must still own the preview.
ui.trimSeeking=false;ui.promptStage=null;ui.lookMode='ready';ui.readyAsset={id:'camera-ready',url:'/ready.png'};
Object.assign(ui.config,{engine:'h3',workflow_mode:'camera',edit_area:'scene'});
ui.project={id:'camera-fullscreen',phase:'opening',review:null,opening_input:{file:'new-view.png'},opening_url:'/new-view.png',opening_key:'new-view',actions:[]};
ui.syncForm();ui.render();
assert.equal(ui.$('opening').hidden,false);assert.equal(ui.$('opening').getAttribute('src'),'/new-view.png');
assert.equal(ui.$('player').hidden,true);
assert.equal(ui.$('preview-tabs').hidden,false,'Camera review can switch between the changed still and original');
assert.equal(ui.$('camera-direction-setting').hidden,true,'A finished camera still is reviewed directly without a competing image-generation prompt');
assert.match(ui.$('primary').textContent,/Use image & continue/);
await ui.primary();assert.equal(ui.$('model-prompt').hidden,false,'Uploaded stills unlock video direction after approval');
assert.ok(ui.$('camera_prompt').closest('.gs-composer'));
assert.equal(ui.$('preview-fullscreen').hidden,false);
const canvas=ui.$('canvas');let expanded=0;
canvas.requestFullscreen=async()=>{expanded++;document.fullscreenElement=canvas;canvas.onfullscreenchange();};
document.exitFullscreen=async()=>{document.fullscreenElement=null;canvas.onfullscreenchange();};
await ui.expandPreview();assert.equal(expanded,1);assert.match(ui.$('preview-fullscreen').textContent,/Exit fullscreen/);
await ui.expandPreview();assert.equal(document.fullscreenElement,null);
canvas.requestFullscreen=async()=>{throw new Error('Embedded fullscreen unavailable');};
await ui.expandPreview();assert.equal(canvas.classList.contains('is-expanded'),true,'Embedded clients receive a full-window fallback');
await ui.expandPreview();assert.equal(canvas.classList.contains('is-expanded'),false);

// Exactly one main prompt is visible for each route, with separate image/video text.
ui.lookMode='build';ui.project={id:'prompt-test',phase:'opening',review:'shot',approval:'key',prepared_key:'key',opening_input:{file:'frame.png'},opening_key:'frame',opening_url:'/frame.png',actions:[]};ui.render();
for(const engine of ['wan','wan2','h3','local']){
  Object.assign(ui.config,{engine,workflow_mode:engine==='local'||engine==='wan2'?'motion':'swap',edit_area:engine==='local'||engine==='wan2'?'scene':'mask',h3_head_swap:false});
  ui.promptStage='image';ui.syncForm();ui.render();
  assert.equal(ui.$('image-editor').hidden,false,engine+' image prompt');
  ui.$('image_prompt').value='Keep the blue jacket.';
  ui.$('keep-frame').click();await ui.primary();
  assert.equal(ui.$('model-prompt').hidden,false,engine+' video prompt');
  assert.equal(ui.$('image-editor').hidden,true);
  ui.$('prompt').value='Preserve the gestures.';
  assert.equal(ui.readConfig().prompt,'Preserve the gestures.');
  assert.equal(ui.readConfig().image_prompt,'Keep the blue jacket.');
}
ui.project=null;ui.promptStage=null;ui.syncForm();ui.render();
// Trim commits reuse the existing saved configuration, without queuing generation.
const trimRequests=[];
api.fetchApi=async(path,options)=>{const body=JSON.parse(options.body);trimRequests.push({path,body});return {ok:true,json:async()=>({...ui.project,config:body.config})};};
ui.source={...ui.source,duration:60,url:'/source-long.mp4'};
ui.project={id:'trim-project',phase:'new',config:{start:0},actions:[]};
ui.config={...ui.readConfig(),start:0,duration:2,mask_points:[{x:.5,y:.5,include:true}]};ui.syncForm();
await ui.setTrim({start:10.5,duration:2.5});
assert.equal(trimRequests.length,1);assert.equal(trimRequests[0].path,'/zura/studio/projects/trim-project/config');
assert.equal(trimRequests[0].body.config.start,10.5);assert.equal(trimRequests[0].body.config.duration,2.5);
assert.equal(trimRequests[0].body.config.length_mode,'custom');assert.equal(trimRequests[0].body.config.mask_points.length,0);
assert.equal(ui.$('start').value,'10.5');assert.equal(ui.$('duration').value,'2.5');
console.log('Camera still/fullscreen, persistent stage-aware prompts and saved timeline range handoffs pass.');

// Browser playback for ProRes switches to the asynchronous proxy, while the
// source asset retains its original file for generation.
ui.project=null;
ui.source={id:'b'.repeat(32),file:'genj_studio/original.mov',url:'/view?original',duration:3,width:1920,height:1080,thumbnail_url:'/poster.jpg',preview_file:'genj_studio/preview.mp4',preview_status:'preparing'};
api.fetchApi=async path=>({ok:true,json:async()=>({preview_status:'ready',preview_url:'/view?preview'})});
ui.render();assert.equal(ui.sourcePlayback(),null);assert.equal(ui.$('opening').getAttribute('src'),'/poster.jpg');
await ui.poll();assert.equal(ui.sourcePlayback(),'/view?preview');assert.equal(ui.source.file,'genj_studio/original.mov');
console.log('ProRes preview switches to a browser-compatible copy without changing the generation source.');

// The advanced video LoRA control persists a real selection and makes users
// explicitly confirm compatibility when a file lacks base-model metadata.
ui.project=null;ui.config={...ui.config,engine:'h3',workflow_mode:'swap',scope:'person',custom_loras:[],delivery_mode:'native',lip_sync:false};
ui.loraCatalog=[{name:'custom.safetensors',usable:true,metadata_family:null}];ui.syncForm();
ui.$('lora-picker').value='custom.safetensors';ui.$('lora-add').click();await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.custom_loras[0].name,'custom.safetensors');
assert.equal(ui.config.custom_loras[0].confirm_unknown,false);
const loraConfirm=ui.$('lora-list').querySelector('[data-lora-field="confirm"]');loraConfirm.checked=true;loraConfirm.dispatchEvent(new window.Event('change',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.custom_loras[0].confirm_unknown,true);
ui.config.engine='local';ui.syncForm();assert.match(ui.$('lora-note').textContent,/not.*available|aren't available/i);
ui.$('lora-list').querySelector('[data-lora-remove]').click();await new Promise(resolve=>setTimeout(resolve,0));assert.equal(ui.config.custom_loras.length,0);
console.log('Custom video LoRAs require compatibility confirmation and can be removed on unsupported routes.');

// Viewport keyframes and the optional OpenPose guide use their own uploads,
// frame positions and saved config, without replacing the starting image.
ui.config={...ui.config,engine:'local',workflow_mode:'viewport',edit_area:'scene',duration:2,start:0,
  viewport_character_pose:false,viewport_pose_video:'',viewport_keyframes:[],finished_frame_position:'first',finished_frame_number:1};
ui.source={...ui.source,duration:3,fps:24};ui.lookMode='ready';ui.promptStage=null;
ui.project={id:'ltx-viewport',phase:'opening',opening_input:{file:'start.png'},opening_key:'start',opening_approval:'start',config:ui.config,actions:[]};
ui.modelStatus={...status,ltx_viewport_pose:{ready:true,manual_ready:true,missing:[],manual_missing:[]}};
// A finished frame can be ready before local motion preparation runs.
// The next click actually renders and must say so.
{
  const previous=ui.project;
  ui.project={...previous,opening_needs_preparation:true,opening_approval:null,opening_url:'/review.png'};
  ui.storage.setItem('zura-studio-approved-frame',ui.frameReviewKey());
  ui.syncForm();ui.render();
  assert.match(ui.$('primary').textContent,/Generate video/);
  // Browser focus moves on mousedown, before click. A change handler on
  // prompt blur otherwise saves settings and disables the button mid-click.
  const primary=ui.$('primary'),prompt=ui.$('prompt'),before=prompt.value;
  const oldFocus=Object.getOwnPropertyDescriptor(document,'activeElement');
  const oldRecipe=ui.primaryRecipe, oldProject=ui.project;
  const calls=[];
  try{
    Object.defineProperty(document,'activeElement',{value:prompt,configurable:true});
    ui.primaryRecipe=async()=>calls.push(ui.readConfig().prompt);
    const down=button=>{
      const event=new window.Event('mousedown',{bubbles:true,cancelable:true});
      Object.defineProperty(event,'button',{value:button});
      primary.dispatchEvent(event);
      return event.defaultPrevented;
    };
    prompt.value='A new camera direction';
    assert.equal(down(2),false,'leave secondary clicks alone');
    assert.equal(down(0),true,'do not blur this prompt before the click');
    assert.equal(calls.length,0,'pressing without releasing cannot submit a render');
    primary.click();
    await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(calls,['A new camera direction']);
    ui.project=null;
    assert.equal(down(0),false,'no pending project autosave');
    ui.project=oldProject;
    Object.defineProperty(document,'activeElement',{value:ui.$('source'),configurable:true});
    assert.equal(down(0),false,'other controls keep normal focus behaviour');
  }finally{
    ui.project=oldProject;ui.primaryRecipe=oldRecipe;prompt.value=before;
    if(oldFocus)Object.defineProperty(document,'activeElement',oldFocus);
    else delete document.activeElement;
  }
  const creative=ui.creative, priorStatus=ui.modelStatus;
  let opened=0;
  ui.creative={...creative,sharedSetup:{open(){opened++;},sync(){}}};
  ui.modelStatus={...priorStatus,engine_ready:{local_viewport:false}};
  ui.render();assert.equal(ui.$('primary').textContent,'Check local setup');
  await ui.primary();assert.equal(opened,1);
  ui.creative=creative;ui.modelStatus=priorStatus;
  ui.project=previous;
}
const viewportRequests=[];
api.fetchApi=async(path,options)=>{
  viewportRequests.push(path);
  if(path.includes('/upload?')){
    const name=options.body.get('file').name,id=path.endsWith('=video')?'c'.repeat(32):'d'.repeat(32);
    return {ok:true,json:async()=>({id,name,file:'genj_studio/fixture/'+name})};
  }
  assert.equal(path,'/zura/studio/projects/ltx-viewport/config');
  return {ok:true,json:async()=>({...ui.project,config:JSON.parse(options.body).config})};
};
ui.syncForm();ui.render();
assert.equal(ui.$('viewport-controls').hidden,false);
assert.equal(ui.$('viewport-pose-pass').hidden,true);
const poseSwitch=ui.$('viewport_character_pose');poseSwitch.checked=true;
poseSwitch.dispatchEvent(new window.Event('change',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.viewport_character_pose,true);
assert.equal(ui.$('viewport-pose-pass').hidden,false);
await ui.upload('viewportPose',new File(['pose fixture'],'pose.mp4',{type:'video/mp4'}));
await ui.upload('viewportKeyframe',new File(['frame fixture'],'reveal.png',{type:'image/png'}));
assert.equal(ui.config.viewport_pose_video,'c'.repeat(32));
assert.equal(ui.config.viewport_keyframes[0].asset_id,'d'.repeat(32));
assert.equal(ui.config.viewport_keyframes[0].frame,24);
assert.equal(ui.project.opening_input.file,'start.png');
const frame=ui.$('viewport-keyframe-list').querySelector('[data-keyframe]');frame.value='48';
frame.dispatchEvent(new window.Event('change',{bubbles:true}));await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.viewport_keyframes[0].frame,48);
assert.equal(ui.viewportKeyframeError([{frame:49}]),'Choose a keyframe between 1 and 48.');
assert.equal(ui.viewportKeyframeError([{frame:1}]),'Choose only one finished image for frame 1.');
assert.ok(viewportRequests.includes('/zura/studio/upload?kind=video'));
assert.ok(viewportRequests.includes('/zura/studio/upload?kind=image'));
console.log('LTX viewport guides upload independently, persist their frame numbers and preserve the opening image.');

ui.project=null;ui.source=null;ui.references=[];ui.readyAsset=null;ui.viewportFootage=null;ui.lookMode='build';
ui.config={...ui.config,engine:'h3',workflow_mode:'viewport',edit_area:'scene',viewport_audio:'auto',audio_id:'',lip_sync:false};
ui.modelStatus={...status,h3_viewport_footage:true};
let viewportImagePath;
api.fetchApi=async(path,options)=>{
  viewportImagePath=path;
  return {ok:true,json:async()=>({id:'e'.repeat(32),asset_kind:'image',file:'genj_studio/test/layout.png',name:'layout.png',width:1280,height:720})};
};
ui.syncForm();ui.render();
await ui.upload('source',new File(['layout fixture'],'layout.png',{type:'image/png'}));
assert.equal(viewportImagePath,'/zura/studio/upload?kind=image');
assert.equal(ui.sourcePlayback(),null);
assert.equal(ui.$('opening').hidden,false);
assert.equal(ui.$('audio-settings').hidden,false);
assert.equal(ui.$('audio-mode').value,'generate');
assert.equal(ui.$('primary').disabled,false);
assert.equal(ui.$('duration-setting').hidden,false);
assert.equal(ui.$('trim-precision').open,true);
assert.equal(ui.$('trim-precision').querySelector('summary').hidden,true);
assert.equal(ui.container.querySelector('.gs-length-choice').hidden,true,'still has no empty source range toggle');
assert.equal(ui.$('trim-start').hidden,true);
const savedStill=ui.source;
ui.source={...savedStill,asset_kind:'video',duration:8,fps:24};
ui.render();
assert.equal(ui.container.querySelector('.gs-length-choice').hidden,false);
assert.equal(ui.$('trim-precision').querySelector('summary').hidden,false);
ui.source=savedStill;
ui.render();
assert.equal(ui.projectBody().source,'e'.repeat(32));
ui.viewportFootage={id:'f'.repeat(32),has_audio:true};
ui.render();
ui.$('audio-mode').value='footage';
assert.equal(ui.$('audio-mode').value,'footage');
assert.equal(ui.viewportAudioMode('footage'),'footage');
assert.equal(ui.readConfig().viewport_audio,'footage');
ui.audio={id:'a'.repeat(32)};
ui.$('audio-mode').value='reference';
assert.equal(ui.readConfig().viewport_audio,'reference');
assert.equal(ui.readConfig().audio_id,'a'.repeat(32));
console.log('H3 still source uploads, previews, duration, and soundtrack choices pass in the Studio DOM.');

assert.equal(ui.$('viewport-guide-setting').hidden,true,'Still images do not offer video guidance');
ui.audio=null;ui.viewportFootage=null;
ui.source={id:'guide-video',asset_kind:'video',file:'guide.mp4',duration:3,width:1280,height:720};
ui.references=[{id:'appearance',url:'/reference.png',name:'Appearance'}];
ui.config={...ui.config,h3_viewport_direct:true,viewport_audio:'generate',audio_id:''};
ui.modelStatus={...status,engine_ready:{...status.engine_ready,h3_viewport_union:true}};
ui.syncForm();ui.render();
const guideSelect=ui.$('h3_viewport_guide');
assert.equal(ui.$('viewport-guide-setting').hidden,false);
assert.equal(ui.$('h3-steps-setting').hidden,false);
ui.config.h3_steps=40;ui.syncForm();ui.render();
assert.equal(ui.h3QualitySlider.value,40);
assert.equal(ui.projectBody().config.h3_steps,40);
ui.selectWorkflow();
ui.syncForm();ui.render();
assert.equal(guideSelect.value,'clay','Starting a new viewport workflow prefers installed camera guidance');
const depthToggle=ui.$('viewport-depth');
assert.equal(depthToggle.checked,false,'Depth is an opt-in interpretation of the viewport video');
assert.equal(ui.$('primary').disabled,false,'A viewport and reference image can generate with no original footage');
for(const [value,note] of [['depth',/Z depth or Mist video/],['clay',/shaded or clay viewport/],['reference',/can change the framing/]]){
  depthToggle.checked=value==='depth';
  if(value!=='depth')guideSelect.value=value;
  depthToggle.dispatchEvent(new window.Event('change',{bubbles:true}));
  await new Promise(resolve=>setTimeout(resolve,0));
  assert.equal(ui.projectBody().config.h3_viewport_guide,value);
  assert.match(ui.$('viewport-guide-note').textContent,note);
  assert.deepEqual(Array.from(ui.projectBody().references),['appearance']);
  assert.equal(ui.projectBody().source,'guide-video');
  assert.equal(ui.$('viewport-depth-help').hidden,value!=='depth');
}
depthToggle.checked=true;ui.config=ui.readConfig();
ui.modelStatus={...status,engine_ready:{...status.engine_ready,h3_viewport_union:false}};ui.render();
assert.equal(ui.$('primary').disabled,true);
assert.match(ui.$('primary').textContent,/Union 2.0 setup needed/);
console.log('H3 viewport guidance persists per shot and checks Union availability.');

ui.modelStatus.h3_router={available:true};
ui.viewportCloud=true;await ui.checkViewportCredits(false);
assert.equal(ui.$('h3-steps-setting').hidden,true,'Local quality settings stay hidden on partner renders');
assert.equal(ui.$('primary').disabled,false);
assert.equal(ui.$('primary').textContent,'Use Flexible camera');
assert.equal(ui.config.h3_viewport_guide,'depth','Switching to Credits alone must not remove a guide');
assert.match(ui.$('action-note').textContent,/Flexible camera/);
const beforeCamera=calls.length;
await ui.primary();
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.config.h3_viewport_guide,'reference');
assert.equal(ui.$('viewport-depth').checked,false);
assert.equal(ui.$('h3_viewport_guide').value,'reference');
assert.equal(ui.$('primary').textContent,'Check price');
assert.equal(calls.slice(beforeCamera).some(path=>path.includes('/quote')||path.includes('/submit')),false);
assert.doesNotMatch(ui.$('models').textContent,/missing|setup/i);
depthToggle.checked=false;guideSelect.value='reference';ui.$('seed').value='73';ui.config=ui.readConfig();
ui.modelStatus={...status,h3_router:{available:true},engine_ready:{},missing_h3_viewport_nodes:['H3']};
ui.render();
assert.equal(ui.$('primary').disabled,false);
assert.equal(ui.$('primary').textContent,'Check price');
assert.equal(ui.viewportCreditStatus().state,'ready');
await assert.rejects(ui.graphView(),/no editable graph/);
context.hasCreditSession=async()=>false;
await ui.checkViewportCredits(false);
assert.equal(ui.$('primary').textContent,'Check sign-in');
assert.match(ui.$('action-note').textContent,/Sign in/);
context.hasCreditSession=async()=>true;
ui.modelStatus.h3_router={available:false,reason:'This ComfyUI session is offline.'};
await ui.checkViewportCredits(false);
assert.equal(ui.$('primary').textContent,'Check setup');
assert.match(ui.$('action-note').textContent,/offline/);
ui.modelStatus.h3_router={available:true};
await ui.checkViewportCredits(false);
const originalConfig=ui.config;
for(const [override,hint] of [[{seed:2**32},/seed/i],[{custom_loras:[{}]},/LoRA/],[{duration:1,length_mode:'custom'},/1.8/],[{delivery_mode:'enhanced1080'},/1080/]]){
  ui.config={...originalConfig,...override};ui.render();
  assert.equal(ui.$('primary').disabled,true);
  assert.match(ui.$('action-note').textContent,hint);
}
ui.config=originalConfig;ui.render();
assert.equal(ui.$('primary').disabled,false);

const failedShot={id:'b'.repeat(32),updated:312,phase:'error',error:'Unexpected cloud video host.',
  actions:[{id:'a'.repeat(32),state:'failed',cloud:true,paid:true,stage:'h3'}],results:[]};
const previousShot=ui.project;
ui.project=failedShot;ui.render();
assert.equal(ui.$('primary').textContent,'Recover video');
assert.equal(ui.$('primary').disabled,false);
assert.match(ui.$('action-note').textContent,/without uploading/);
assert.equal(ui.newQuoteButton.hidden,false);
const beforeRecovery=calls.length;
context.confirm=()=>false;
ui.newQuoteButton.click();
assert.equal(ui.$('primary').textContent,'Recover video');
context.confirm=()=>true;
ui.newQuoteButton.click();
assert.equal(ui.$('primary').textContent,'Check price');
assert.equal(ui.newQuoteButton.hidden,true);
assert.equal(calls.length,beforeRecovery,'leaving recovery never requests a price or charges credits');
const savedRequest=ui.request;
ui.request=async path=>{
  assert.equal(path,'/projects/'+failedShot.id);
  return {...failedShot,source:ui.source,config:ui.config,references:ui.references,look_mode:ui.lookMode};
};
await ui.loadProject(failedShot.id);
await new Promise(resolve=>setTimeout(resolve,0));
assert.equal(ui.cloudViewport(),true);
assert.equal(ui.$('primary').textContent,'Recover video','reopening a failed shot restores recovery without uploading');
assert.equal(ui.newQuoteButton.hidden,false);
ui.request=savedRequest;
for(const override of [{cancel_pending:true},{stage:'draft'},{cloud:false},{paid:false},{state:'complete'}]){
  ui.project={...failedShot,actions:[{...failedShot.actions[0],...override}]};
  assert.equal(ui.viewportRecovery(),null);
}
ui.project={...failedShot,actions:[{...failedShot.actions[0],recoverable:false}]};
ui.render();
assert.equal(ui.$('primary').textContent,'Check price','an explicit backend refusal overrides legacy recovery');
ui.message('');
ui.project={...failedShot,actions:[{...failedShot.actions[0],recoverable:true}]};
ui.render();
assert.equal(ui.$('primary').textContent,'Recover video');
const oldFetch=api.fetchApi;
let recovered=0;
api.getRequestAuthHeaders=async()=>({Authorization:'Bearer dom-fixture'});
api.fetchApi=async (path,options)=>{
  assert.equal(path,'/zura/studio/h3-cloud/'+failedShot.actions[0].id+'/recover');
  assert.deepEqual(JSON.parse(options.body),{project:failedShot.id,updated:312,auth_token_comfy_org:'dom-fixture'});
  recovered++;
  return Response.json({...failedShot,phase:'working',error:null,actions:[{...failedShot.actions[0],state:'running'}]});
};
context.recoverViewportVideo=recoverViewportVideo;
await Promise.all([ui.primary(),ui.primary()]);
assert.equal(recovered,1,ui.$('message').textContent);
assert.equal(ui.project.phase,'working');
assert.equal(calls.length,beforeRecovery,'recovery does not touch configuration or request a new price');
api.fetchApi=oldFetch;delete api.getRequestAuthHeaders;
ui.project=previousShot;ui.render();
console.log('Paid Viewport downloads support recovery, deliberate escape, stale drafts and double-click prevention.');
let check;
context.hasCreditSession=()=>new Promise(resolve=>check=resolve);
const checking=ui.checkViewportCredits(false);ui.setViewportCloud(false);check(true);await checking;
assert.equal(ui.viewportSession,null);
assert.equal(ui.cloudViewport(),false);
ui.viewportCloud=true;ui.render();
assert.doesNotMatch(ui.$('model-checklist').textContent,/missing/i);
ui.viewportCloud=false;ui.render();assert.match(ui.$('models').textContent,/setup/i);
const previousRequest=ui.request;
ui.project={id:'cloud-render',phase:'working',actions:[{cloud:true,id:'credit-job',stage:'h3',state:'running'}],progress:{stage_percent:81,step:9,total_steps:12},results:[]};
ui.viewportCloud=true;ui.render();
assert.equal(ui.$('working-percent').textContent,'','Cloud jobs have no local sampler percentage');
assert.equal(ui.$('working-progress').hasAttribute('aria-valuenow'),false);
assert.match(ui.$('working-progress').getAttribute('aria-label'),/cloud/i);
assert.doesNotMatch(ui.$('working-meta').textContent,/Step/);
ui.project.actions[0].cancel_pending=true;ui.render();
assert.equal(ui.$('cancel').disabled,true);assert.equal(ui.$('live-cancel').disabled,true);
assert.match(ui.$('working-title').textContent,/cancellation requested/);
ui.viewportCloud=false;
ui.project={id:'viewport-reconnect',phase:'working',actions:[],results:[]};
let reads=0;
ui.request=async path=>{
  if(path==='/projects/viewport-reconnect'){
    if(++reads===1)throw Error('temporary disconnection');
    return {...ui.project,phase:'done'};
  }
  return previousRequest(path);
};
await ui.poll();
assert.match(ui.$('message').textContent,/Reconnecting to ComfyUI/);
await ui.poll();
assert.equal(ui.project.phase,'done');
assert.doesNotMatch(ui.$('message').textContent,/Reconnecting to ComfyUI/);
console.log('Viewport completion reconnects and clears stale connection messages.');
