import assert from 'node:assert/strict';
import fs from 'node:fs';
import {memoryStorage,aeStudioStorage,workspaceStorage} from '../web/studio_storage.js';
import {STUDIO_MODE_ADAPTERS,studioModeAdapter,navigateStudioMode,activeStudioMode} from '../web/studio_mode_adapters.js';
import {HDRSourceTool} from '../web/studio_hdr.js';
import {consumeStudioFragment,StudioAEBridge} from '../web/studio_comfylink.js';
const file=(filename='master.mov')=>({filename,subfolder:'finished',type:'output'});
const normal=memoryStorage(),tab1=memoryStorage(),tab2=memoryStorage();globalThis.localStorage=normal;
normal.setItem('draft','normal');const a=aeStudioStorage('one',tab1),b=aeStudioStorage('two',tab1),otherTab=aeStudioStorage('one',tab2);
a.setItem('draft','AE one');b.setItem('draft','AE two');assert.equal(normal.getItem('draft'),'normal');assert.equal(otherTab.getItem('draft'),null);
const lateJob={storage:workspaceStorage({storage:a})};lateJob.storage.setItem('draft','late AE result');assert.equal(normal.getItem('draft'),'normal');assert.equal(a.getItem('draft'),'late AE result');assert.equal(b.getItem('draft'),'AE two');assert.equal(aeStudioStorage('one',tab1).getItem('draft'),'late AE result');
const unavailable=aeStudioStorage('quota',{getItem:()=> 'old',setItem(){throw Error('quota');},removeItem(){throw Error('blocked');}});unavailable.setItem('draft','new');assert.equal(unavailable.getItem('draft'),'new');unavailable.removeItem('draft');assert.equal(unavailable.getItem('draft'),null);
let cleaned='';const credential={broker:'http://127.0.0.1:6553/studio-bridge/test',token:'a'.repeat(64)};
assert.deepEqual(consumeStudioFragment({hash:'#comfylink='+Buffer.from(JSON.stringify(credential)).toString('base64url'),pathname:'/',search:'?zura=1'},{replaceState:(_s,_t,path)=>cleaned=path}),credential);assert.equal(cleaned,'/?zura=1');
assert.equal(consumeStudioFragment({hash:'',pathname:'/',search:''},{}),null);
assert.match(consumeStudioFragment({hash:'#comfylink=broken',pathname:'/',search:''},{replaceState(){}}).error,/invalid/);
assert.equal(STUDIO_MODE_ADAPTERS.length,21);assert.equal(new Set(STUDIO_MODE_ADAPTERS.map(a=>a.id)).size,21);
const calls=[],w=()=>({assets:{images:[]},references:[],draft:{clips:[]},config:{},state:{},items:[],save(){},render(){},preview(){},showMedia(){},selectAvailability(){},flushKey(){},invalidateControls(){},loadKey(){},setSource(v){this.source=v;},setSourceAsset(v){this.source=v;},applySourceInfo(v){this.source=v;},setOwnAsset(v){this.source=v;},setImageOperation(){},clearImageResult(){},syncForm(){}});
const c={...w(),mode:'video',studio:{...w(),config:{workflow_mode:'swap'},hdrTool:w()},frames:w(),referencesVideo:w(),ripple:w(),alpha:w(),passes:w(),outpaint:w(),panorama:w(),paintout:w(),watermark:w(),paint_vfx:w(),face_fix:w(),interpolation:w(),upscale:w(),extendLength:w(),switchX:w(),director:w(),async show(id){this.mode=id;},videoComposer:{selectWorkflow(id){c.mode='video';c.studio.config.workflow_mode=id;}},openHDR(){this.mode='hdr';},selectRelightEngine(){this.mode='video';this.studio.config.workflow_mode='relight';},fetch:async path=>{calls.push(path);return {path:'native-source',frames:2};}};
const source={width:512,height:512,precision:{sourceBitDepth:8},studioAsset:{file:'shot.mp4',id:'asset',duration:1},stills:{first:{file:'first.png'},last:{file:'last.png'}}};
for(const adapter of STUDIO_MODE_ADAPTERS){await adapter.acceptInput(c,source);assert.equal(adapter.isBusy(c),false,adapter.id);assert.ok(adapter.resolveWorkspace(c),adapter.id);}
c.ripple.intent='relight';c.ensureRippleWorkspace=intent=>{c.ripple.intent=intent;};
await navigateStudioMode(c,'ripple');assert.equal(c.ripple.intent,'edit','The AE Ripple adapter leaves a prior relight intent');
assert.ok(calls.some(v=>v.endsWith('/ripple')));assert.ok(calls.every(v=>!v.endsWith('/paintout')),'SDR video uses the shared SDR inspection route, not the HDR-only Paintout endpoint');
await assert.rejects(studioModeAdapter('frames').acceptInput(c,{precision:{sourceBitDepth:32},studioAsset:{id:'float'}}),/floating-point/);
const floatSource={...source,precision:{sourceBitDepth:32},colour:{encoding:'unknown',sceneLinear:false},processingInput:{precision:{sampleType:'uint8',sourceBitDepth:8},studioAsset:{id:'derived',duration:1},stills:{first:{file:'derived.png'}}}};
await studioModeAdapter('image').acceptInput(c,floatSource);assert.equal(c.references[0].file,'derived.png');assert.equal(floatSource.precision.sourceBitDepth,32);
await assert.rejects(studioModeAdapter('image').acceptInput(c,{...floatSource,frameCount:9}),/Current frame/);
const chosen=[];c.plate={action:'paint',select(action){chosen.push(action);c.mode='paintout';}};
await navigateStudioMode(c,'paintout');c.plate.action='replace';await navigateStudioMode(c,'paintout');assert.deepEqual(chosen,['paint','replace']);delete c.plate;
let resumeInfo,active=true;const oldFetch=c.fetch,previous=c.paintout.source;c.fetch=()=>new Promise(resolve=>resumeInfo=resolve);
const lateInput=studioModeAdapter('paintout').acceptInput(c,{...source,studioAsset:{id:'delayed'}},{isActive:()=>active});
await new Promise(resolve=>setImmediate(resolve));active=false;resumeInfo({path:'late-source'});await lateInput;assert.equal(c.paintout.source,previous,'late source callbacks cannot modify a departed workspace');c.fetch=oldFetch;
c.alpha.result={alpha:file('transparent.mov'),preview:file('checkerboard.mp4')};assert.equal(studioModeAdapter('alpha').getSelectedOutput(c).master.filename,'transparent.mov');
c.panorama.state={guidePreview:file('guide.mp4')};assert.equal(studioModeAdapter('camera').getSelectedOutput(c),null);c.panorama.state.result=file();assert.ok(studioModeAdapter('camera').getSelectedOutput(c));
c.studio.hdrTool.completedResult={preview:file('proxy.mp4'),files:[file('hdr.mp4'),file('master.zip')]};assert.equal(studioModeAdapter('hdr').getSelectedOutput(c).master.filename,'master.zip');assert.equal(studioModeAdapter('hdr').getSelectedOutput(c).kind,'hdr_sequence');
c.outpaint.completedResult={artifact:file('complete.mp4')};assert.equal(studioModeAdapter('outpaint').getSelectedOutput(c).master.filename,'complete.mp4');
c.selectedImage=1;c.items=[{file:file('older.png')},{file:file('selected.png')}];assert.equal(studioModeAdapter('image').getSelectedOutput(c).master.filename,'selected.png');c.selectedImage=-1;assert.equal(studioModeAdapter('image').getSelectedOutput(c),null);
c.studio.project={phase:'working',results:[{asset:file()}]};assert.equal(studioModeAdapter('swap').getSelectedOutput(c),null);c.studio.project.phase='done';assert.ok(studioModeAdapter('swap').getSelectedOutput(c));
c.frames.selectedResult=file('proxy.mp4');c.frames.items=[{file:c.frames.selectedResult,hdrFiles:[file('master.zip')]}];assert.equal(studioModeAdapter('frames').getSelectedOutput(c).master.filename,'master.zip');
await navigateStudioMode(c,'panorama');assert.equal(c.mode,'panorama');await navigateStudioMode(c,'inpaint');assert.equal(c.mode,'ripple');
const controls=new Map(),hdr={$(id){if(!controls.has(id))controls.set(id,{});return controls.get(id);},updateMode(){},updateRangeSummary(){},sourceChanged(){},status(){}};
assert.throws(()=>HDRSourceTool.prototype.setSequenceAsset.call(hdr,{id:'exr',count:2},{colour:{encoding:'unknown'}}),/not mapped/);
HDRSourceTool.prototype.setSequenceAsset.call(hdr,{id:'exr',count:2,width:1920,height:1080},{fps:23.976,colour:{encoding:'scene_linear_rec709'}});assert.equal(hdr.$('colour').value,'linear_rec709');assert.equal(hdr.$('sequence-fps').value,'23.976');assert.equal(hdr.$('source-kind').value,'sequence');
class Element {constructor(){this.nodes=new Map();this.classList={add(){},remove(){}};}querySelector(key){if(!this.nodes.has(key))this.nodes.set(key,new Element());return this.nodes.get(key);}setAttribute(){}after(){}remove(){this.removed=true;}}
const container=new Element();container.ownerDocument={createElement:()=>new Element()};c.mode='home';let left=0,resolveSource;const requests=[];
const api={fetchApi:async(path,options)=>{requests.push({path,options});if(path.endsWith('/source'))return new Promise(resolve=>resolveSource=resolve);return {ok:true,json:async()=>({status:'import_pending',diagnostic:'Import pending'})};}};
const bridge=new StudioAEBridge({container,creative:c},api,{id:'session',capability:'b'.repeat(64),context:{target:{label:'Foreground'}}},()=>left++);
assert.match(bridge.label.textContent,/Foreground/);assert.equal(bridge.status.textContent,'Choose a Studio mode');c.mode='alpha';const pending=bridge.loadSource();bridge.leave();assert.equal(left,1);assert.equal(bridge.session.capability,undefined);resolveSource({ok:true,json:async()=>source});await pending;assert.equal(bridge.source,null);assert.equal(requests.at(-1).path.endsWith('/cancel'),true);assert.ok(requests.every(r=>r.path.startsWith('/zura/comfylink/v1/studio/')));
const bridge2=new StudioAEBridge({container,creative:{...c,mode:'home'}},api,{id:'session2',capability:'c'.repeat(64)},()=>{});bridge2.studio.creative.mode='alpha';bridge2.source=source;bridge2.loaded.set('alpha',bridge2.studio.creative.alpha);await bridge2.sendResult();assert.equal(bridge2.status.textContent,'Import pending');bridge2.dispose();
let offlineExit=false;const offline=new StudioAEBridge({container,creative:{...c,mode:'home'}},{fetchApi(){throw Error('offline');}},{id:'offline',capability:'d'.repeat(64)},()=>offlineExit=true);offline.leave();assert.equal(offlineExit,true);
for(const name of ['studio.js','studio_core.js','studio_create.js','studio_alpha.js','studio_director.js','studio_frames.js','studio_hdr.js','studio_hdr_long.js','studio_ltx_delivery.js','studio_main_ltx_delivery.js','studio_outpaint.js','studio_panorama.js','studio_references.js','studio_relight.js','studio_restart.js','studio_ripple.js','studio_ripple_image.js','paintout_studio/studio_paintout.js','paintout_studio/watermark_workspace.js'])assert.equal(/\blocalStorage\./.test(fs.readFileSync(new URL('../web/'+name,import.meta.url),'utf8')),false,name);
console.log('Studio AE bridge: 21 mode adapters, selected masters, scoped requests, pending transfer, immediate exit, fragment consumption and isolated storage passed');

assert.equal(activeStudioMode({mode:'image',rippleImage:{request:{workspace:{platePrimary:{}}}}}),'paintout','Editing a video keyframe must not expose an intermediate image as the AE final master');

// A direct ProRes source has timing in its movie descriptor, not a float manifest.
const nativeMovie={width:512,height:320,frameCount:17,fps:30000/1001,precision:{sourceBitDepth:32,transferBitDepth:12,sampleType:'video'},sourceTransfer:{schemaVersion:2,kind:'native_video',frameRate:{numerator:30000,denominator:1001}},studioAsset:{id:'prores-source',duration:17*1001/30000}};
await studioModeAdapter('swap').acceptInput(c,nativeMovie,{sessionId:'native12'});
assert.equal(c.studio.source.id,'prores-source');assert.equal(c.studio.aeFrameBase,undefined,'Native movie returns conform on delivery without imposing the AE clock on H3');
const {sourceAEFrameContract}=await import('../web/studio_ae_frame_contract.js');
assert.deepEqual(sourceAEFrameContract(nativeMovie,'native12').frameRate,{numerator:30000,denominator:1001});

// A native float source must not pass through the SDR-copy metadata helper.
const hdrSource={width:512,height:320,frameCount:17,fps:30000/1001,precision:{sourceBitDepth:32},resolved_colour:'linear_rec709',nativeInputColour:{encoding:'scene_linear_rec709'},studioAsset:{id:'hdr',native_hdr_video:true},mediaInfo:{path:'source.exr',kind:'sequence',resolved_colour:'linear_rec709',fps:25},processingInput:{precision:{sourceBitDepth:8},studioAsset:{id:'sdr-view'}}};
c.outputSettings={delivery:{output:'hdr'}};c.plate={propagation:()=>false,select(){c.mode='paintout';}};
await studioModeAdapter('paintout').acceptInput(c,hdrSource);
assert.equal(c.paintout.state.sourceColour,'linear_rec709');assert.equal(c.paintout.state.colourPipeline,'hdr_hdr');assert.equal(c.paintout.state.sequenceFps,30000/1001);
assert.equal(c.paintout.source.resolved_colour,'linear_rec709');
const {studioSourceMediaInfo}=await import('../web/studio_mode_adapters.js');
assert.equal(studioSourceMediaInfo(hdrSource,hdrSource,hdrSource.mediaInfo,true).resolved_colour,'linear_rec709');

c.outputSettings=null;c.frames.selectedResult=file('old-take.mov');c.frames.$=id=>id==='result'?{hidden:true}:null;
assert.equal(studioModeAdapter('frames').getSelectedOutput(c),null,'An old hidden take must not be returned instead of the visible input');

c.mode='paintout';c.plate={propagation:()=>false};
const clockOwner={studio:{creative:c}},repairKey=StudioAEBridge.prototype.sourceClockKey.call(clockOwner);
c.plate.propagation=()=>true;
assert.notEqual(StudioAEBridge.prototype.sourceClockKey.call(clockOwner),repairKey,'Native HDR repair and SDR guide editing rebind their appropriate source representations');
