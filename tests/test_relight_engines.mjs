import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {RippleWorkspace} from '../web/studio_ripple.js';
import {installRelightEngines} from '../web/studio_relight.js';
import {buildRippleStudioGraph} from '../web/studio_ripple_recipes.js';
const {document,window}=parseHTML('<html><head></head><body><main id="genj-studio"></main></body></html>');
for(const method of ['pause','play','load'])window.HTMLElement.prototype[method]=()=>{};
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(value){for(const option of this.querySelectorAll('option'))option.toggleAttribute('selected',option.value===String(value));}});
let imageDraw=[],bitmapClosed=0;
window.HTMLCanvasElement.prototype.getContext=()=>({drawImage(...args){imageDraw=args;}});
window.HTMLCanvasElement.prototype.toBlob=callback=>callback(new Blob(['source-size-png'],{type:'image/png'}));
globalThis.createImageBitmap=async()=>({width:1280,height:720,close(){bitmapClosed++;}});
const memory=new Map();Object.assign(globalThis,{document,window,localStorage:{getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)}});
const asset={id:'shot-1',file:'shot.mp4',name:'Shot',width:1920,height:1080,duration:4};
const info={path:'C:/shots/shot.mp4',name:'Shot',kind:'video',width:1920,height:1080,frames:120,fps:30,resolved_colour:'srgb_display',media_url:'/source.mp4'};
const calls=[];let imports=0;
const owner={root:document.querySelector('main'),app:{},mode:'video',rippleWorkspaces:new Map(),api:{apiURL:path=>path,addEventListener(){},removeEventListener(){},async fetchApi(path,options){calls.push(path);if(path.includes('import-frame'))return{ok:true,json:async()=>({frame:Number(options.body.get('frame')),file:'C:/edits/light-'+(++imports)+'.png',colour_space:'srgb_display'})};return{ok:true,blob:async()=>new Blob(['image'],{type:'image/png'})};}},
 async fetch(path,body){calls.push(path);if(path.includes('/assets/'))return info;if(path==='/zura/paintout/editor/project')return{id:'project'};if(path.startsWith('/zura/paintout/info'))return info;if(path==='/zura/paintout/export-frame')return{url:'/lighting-export'};return{};},
 show(mode){this.mode=mode;for(const w of this.rippleWorkspaces.values())w.page.hidden=mode!=='ripple'||w!==this.ripple;},
 ensureRippleWorkspace(intent){intent=intent||this.ripple?.intent||'edit';if(!this.rippleWorkspaces.has(intent))this.rippleWorkspaces.set(intent,new RippleWorkspace(this,{intent}));this.ripple=this.rippleWorkspaces.get(intent);return this.ripple;},videoComposer:{syncWorkflow(){}},
 studio:{async reset(){this.source=null;this.readyAsset=null;this.project=null;return true;},source:asset,readyAsset:{id:'light-1',url:'/lighting.png'},config:{workflow_mode:'relight',start:.5,duration:1.5,length_mode:'custom',image_prompt:'Warm afternoon light'},syncForm(){},render(){},invalidateLook(){this.project=null;},async upload(kind,file){assert.equal(kind,'ready');assert.ok(file instanceof File);this.readyAsset={id:'returned-light',url:'/returned.png'};}}};
installRelightEngines(owner);
const original=owner.ensureRippleWorkspace('edit');original.setSource(info);original.addAnchor(0);original.selected().file='C:/other.png';original.save();
await owner.selectRelightEngine('ltx');const lighting=owner.ripple;
assert.deepEqual(imageDraw.slice(1),[0,0,1920,1080],'A 720p Wan lighting image is restored to the original plate without cropping');assert.equal(bitmapClosed,1);assert.notEqual(lighting,original);assert.equal(lighting.intent,'relight');assert.equal(lighting.page.querySelector('h2').textContent,'Relight');assert.doesNotMatch(lighting.page.textContent,/Ripple/);
assert.deepEqual([...lighting.$('engine').querySelectorAll('option')].map(o=>o.value),['wan21','h3','ltx']);
assert.equal(lighting.config().sequenceFps,30);assert.equal(lighting.config().startFrame,15);assert.equal(lighting.config().frameCount,45);assert.equal(lighting.$('prompt').value,'Warm afternoon light');assert.equal(lighting.anchors().length,1);
lighting.$('engine').value='h3';lighting.$('engine').onchange();lighting.addAnchor(30);lighting.selected().file='C:/second-light.png';lighting.state.prompt='Cool blue evening';lighting.$('prompt').value=lighting.state.prompt;lighting.save();
assert.equal(lighting.simpleRelight.advanced.open,false,'LTX and H3 start with the simple relight flow');
assert.equal(lighting.config().anchors.length,1,'Simple H3 relight uses one lighting reference');
assert.equal(lighting.page.querySelector('[data-generate]').textContent,'2. Relight video');
assert.equal(lighting.page.querySelector('[data-timeline]').parentElement,lighting.simpleRelight.advanced,'Timed lighting edits are kept under Advanced');
const quality=lighting.quality;
assert.equal(original.quality.value,10);
assert.equal(lighting.qualityMenu.hidden,false);
assert.equal(quality.value,10);
function selectQuality(control,position){
  const input=control.querySelector('input');
  input.value=String(position);
  input.dispatchEvent(new window.Event('change'));
}
const standard=buildRippleStudioGraph(lighting.config());
assert.equal(standard.sigmas.inputs.steps,10);
selectQuality(quality,14);
const high=buildRippleStudioGraph(lighting.config());
assert.equal(high.sigmas.inputs.steps,14);
assert.equal(standard.save.inputs.verify_source_clock,true);
assert.deepEqual({...high,sigmas:standard.sigmas},standard,'High leaves the trimming, timing, model and reference unchanged');
selectQuality(quality,16);
const full=buildRippleStudioGraph(lighting.config());
assert.equal(full.sigmas.inputs.steps,40);
assert.equal(full.turbo,undefined);
assert.deepEqual(full.lora.inputs.model,['model',0]);
assert.equal(JSON.parse(memory.get(lighting.storageKey)).h3Steps,40);
lighting.submitting=true;lighting.render();assert.equal(quality.disabled,true);
lighting.submitting=false;lighting.render();assert.equal(quality.disabled,false);
owner.studio.host={kind:'comfy'};globalThis.location=new URL('http://localhost:8188/');
for(const method of ['aleph2','ltx_shot','shared']){
  lighting.selectRelightMethod(method);
  assert.equal(lighting.qualityMenu.hidden,true);
  assert.equal(lighting.config().steps,undefined);
}
lighting.selectRelightMethod(null);
assert.equal(quality.value,40);
assert.equal(lighting.config().steps,40);
assert.equal(lighting.qualityMenu.hidden,false);
const before=structuredClone(lighting.anchors());
await owner.selectRelightEngine('wan21');assert.equal(owner.mode,'video');assert.equal(owner.studio.source.id,'shot-1');assert.equal(owner.studio.readyAsset.id,'returned-light');assert.equal(owner.studio.config.image_prompt,'Cool blue evening');
await owner.selectRelightEngine('ltx');assert.equal(owner.ripple,lighting);assert.deepEqual(lighting.anchors(),before);assert.equal(lighting.config().anchors.length,1);assert.equal(lighting.config().anchors[0].frame,15,'LTX uses the trimmed opening lighting frame and retains the other H3 edits');
assert.equal(lighting.qualityMenu.hidden,true);
assert.equal(lighting.config().steps,undefined);
lighting.$('engine').value='h3';lighting.$('engine').onchange();assert.equal(lighting.config().anchors.length,1,'Simple H3 relight uses one lighting frame');lighting.state.relightAdvanced=true;assert.equal(lighting.config().anchors.length,2,'Advanced H3 retains timed references');
for(const engine of ['h3','ltx']){lighting.state.engine=engine;const graph=buildRippleStudioGraph(lighting.config());assert.ok(Object.values(graph).some(n=>n.inputs.output_name==='ZURA STUDIO/relight'||n.inputs.filename_prefix==='ZURA STUDIO/relight'));}
assert.equal(original.anchors()[0].file,'C:/other.png');assert.ok(memory.has('zura-relight-workspace-v1'));assert.ok(memory.has('zura-ripple-workspace-v1'));
const ids=[...document.querySelectorAll('[id]')].map(e=>e.id);assert.equal(new Set(ids).size,ids.length,'Separate drafts keep unique labelled controls');
const restored=new RippleWorkspace(owner,{intent:'relight'});assert.deepEqual(restored.anchors(),lighting.anchors());
assert.equal(restored.quality.value,40);
restored.setSource(info);
assert.equal(restored.config().steps,40);
selectQuality(restored.quality,10);
assert.equal(restored.config().steps,10);
restored.dispose();
assert.ok(!calls.includes('/prompt'),'Switching models never generates anything');
lighting.state.engine='ltx';lighting.reset();assert.equal(lighting.state.engine,'ltx');await owner.selectRelightEngine('wan21');assert.equal(owner.studio.source,null,'Cleared source cannot reappear on returning to Wan');await owner.selectRelightEngine('ltx');assert.equal(lighting.source,null);assert.equal(lighting.anchors().length,0);assert.equal(original.anchors()[0].file,'C:/other.png');for(const w of owner.rippleWorkspaces.values())w.dispose();
console.log('Relight engine switching preserves source, FPS, trim, prompts and lighting frames; native Ripple graphs and independent drafts pass.');
