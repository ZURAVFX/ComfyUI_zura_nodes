import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {PanoramaCameraWorkspace} from '../web/studio_panorama.js';
import {StudioModelDownloads} from '../web/studio_model_download.js';
import {groupMissingNodes} from '../web/studio_node_setup.js';

const {document,window}=parseHTML('<html><body><div id="root"></div></body></html>');
let stored=null;
Object.assign(globalThis,{document,window,localStorage:{getItem(){return stored;},setItem(key,value){stored=value;}},ResizeObserver:class{observe(){}disconnect(){}}});
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value??this.querySelector('option')?.value??'';},set(value){for(const o of this.querySelectorAll('option'))o.toggleAttribute('selected',o.value===value);}});
window.HTMLCanvasElement.prototype.getContext=()=>({setTransform(){},clearRect(){}});
window.HTMLElement.prototype.getBoundingClientRect=()=>({width:960,height:540});
const geometry={folder:'geometry_estimation',filename:'moge_3_vitg_fp16.safetensors',size_bytes:2501605198,installed:false};
const h3={folder:'diffusion_models',filename:'minimax_h3_ref2va_pruned_int8_convrot.safetensors',size_bytes:20970379616,installed:false};
const packs=[{id:'panorama_geometry',name:'MoGe 3',files:[geometry]},{id:'h3_reference_core',name:'H3',files:[h3]}];
let missingNodes=['PanoramaStudio','LoadMoGeModel'],posts=[];
const fetch=async(path,body)=>{
  if(path==='/zura/studio/panorama/status?product=1')return {ready:true,route:'panorama',files:[{...geometry,ready:true}],missingNodes:[],errors:[]};
  if(path==='/zura/studio/panorama/graph')return body;
  if(path==='/zura/studio/panorama/status')return {ready:!missingNodes.length&&geometry.installed&&h3.installed,route:'panorama',files:[geometry,h3].map(f=>({...f,ready:f.installed})),missingNodes,errors:[]};
  if(path==='/zura/studio/model-downloads'&&!body)return {models:packs};
  if(path==='/zura/studio/model-downloads'&&body){posts.push(body);return {id:'camera-install'};}
  if(path==='/zura/studio/model-downloads/camera-install'){geometry.installed=h3.installed=true;return {phase:'done'};}
  throw Error(path);
};
const savedCamera={ready:true};
const older=new PanoramaCameraWorkspace({root:document.querySelector('#root'),api:{},app:{},studio:{},fetch,storage:{
  getItem:()=>JSON.stringify({state:{cameraRecipe:'temporal-scene-ltx25-v1',geometry:savedCamera,cameraReviewed:true,
    size:'square',megapixels:6,selection:{width:1536,height:1536}}}),setItem(){},
}});
assert.equal(older.sizePicker.$('shape').value,'custom');
assert.deepEqual(older.dimensions(),{width:1536,height:1536},'Prepared legacy geometry reopens at its actual rendered canvas');
assert.deepEqual(older.state.geometry,savedCamera);
older.close();
const camera=new PanoramaCameraWorkspace({root:document.querySelector('#root'),api:{},app:{},studio:{},fetch});
await camera.open();await camera.modelDownloads.load();
assert.equal(camera.config().geometry_mode,'temporal_scene');
assert.equal(camera.$('geometry-mode'),null,'A single fixed geometry method needs no selector');
camera.state.geometry={cached:true};camera.state.cameraReviewed=true;camera.state.result={filename:'old.mp4'};
camera.$('two-stage').checked=true;camera.$('two-stage').onchange();
assert.deepEqual(camera.state.geometry,{cached:true});assert.equal(camera.state.cameraReviewed,true,'The geometry key excludes the upscale stage when output dimensions stay the same');
assert.equal(camera.state.result,undefined,'A changed generation setting needs a new render');
assert.equal(JSON.parse(stored).state.config.two_stage,true);
assert.equal(posts.length,0,'Selecting a mode only checks requirements');
assert.equal(camera.modelDownloads.quick.hidden,false);
assert.match(camera.modelDownloads.quick.textContent,/Change camera angle/);
assert.equal(camera.modelDownloads.workflowPlan().manual.length,0,'MoGe is offered as an automatic install');
camera.modelDownloads.quick.querySelector('[data-quick-details]').onclick();
assert.match(camera.modelDownloads.files.textContent,/Panorama/);
assert.equal(groupMissingNodes(missingNodes).unknown.length,0,'Both extension and core update have specific guidance');
await camera.modelDownloads.startWorkflow();
assert.deepEqual(new Set(posts[0].file_keys),new Set([`geometry_estimation/${geometry.filename}`,`diffusion_models/${h3.filename}`]));
assert.equal(camera.$('generate').disabled,true,'Models alone cannot hide a missing extension');
missingNodes=[];camera.state.source={duration:2};
await camera.modelDownloads.quick.querySelector('[data-quick-refresh]').onclick();
assert.equal(camera.status.ready,true);assert.equal(camera.$('generate').disabled,false);
assert.equal(camera.modelDownloads.quick.hidden,true,'Setup clears after the complete mode is ready');
Object.assign(camera.state,{source:{id:'clip',duration:2,preview_url:'/clip.mp4'},warp:{filename:'view.mp4'},look:{id:'still'}});
camera.$('result').pause=()=>{};
camera.$('method').value='product';await camera.$('method').onchange();
assert.equal(camera.$('generate').textContent,'Render orbit');
assert.equal(camera.$('generate').disabled,false);
assert.equal(camera.$('prompt').hidden,true);
assert.equal(camera.$('look').hidden,true);
assert.equal(camera.status.files.length,1,'Product orbit only checks the DA3 model');
camera.$('direction').value='-1';camera.$('direction').onchange();
camera.$('arc').value='4';camera.$('arc').oninput();
const orbit=await camera.requestGraph(camera.cameraStage());
assert.equal(orbit.config.orbit_arc,-4);
assert.equal(orbit.config.two_stage,false);
assert.equal(orbit.look_id,undefined);
assert.equal(orbit.warp,undefined);
assert.equal(orbit.stage,'render');
camera.$('method').value='ltx';await camera.$('method').onchange();
assert.equal(camera.config().product_orbit,undefined);
assert.equal(camera.config().two_stage,true);
assert.equal(camera.$('prompt').hidden,false);
assert.equal(camera.$('look').hidden,false);
assert.equal(camera.state.warp.filename,'view.mp4','LTX guide was retained');
assert.equal(camera.state.look.id,'still');
camera.close();

const panel=document.createElement('details');document.body.append(panel);
const setup=new StudioModelDownloads(panel,async()=>({models:packs}),()=>{});
setup.packages=packs;setup.setMissingContext('image',['old.safetensors']);
setup.setContext({route:'panorama',files:[{...geometry,ready:false}],missingNodes:[]});
await setup.load();assert.equal(setup.context.route,'panorama','Catalogue refresh must not restore an older mode');

let approve;setup.access.check=()=>new Promise(resolve=>approve=resolve);
let submitted=false;setup.request=async()=>{submitted=true;throw Error('Must not submit after switching modes');};
const waiting=setup.start('panorama_geometry');
setup.setContext({route:'image',files:[],missingNodes:[]});approve(true);await waiting;
assert.equal(submitted,false,'A late access check cannot start an abandoned mode install');
setup.dispose();
console.log('Fresh camera setup, exact-file install, extension recovery, stale-mode and late-access protection passed.');
