import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {StudioImageLayers} from '../web/studio_image_layers.js';
import {studioModeAdapter} from '../web/studio_mode_adapters.js';
import {StudioDisplaySettings} from '../web/studio_display_settings.js';
const {document,window}=parseHTML('<html><head></head><body><main id="genj-studio"><section><div id="gallery"></div></section><button id="generate"></button></main></body></html>');Object.assign(globalThis,{document,window});
const source={filename:'original.png',subfolder:'refs',type:'input',file:'refs/original.png',width:512,height:320,processingView:{kind:'sdr8_inference',originalSource:{colour:{encoding:'acescg',sceneLinear:true},precision:{sourceBitDepth:32},native_hdr:{asset_id:'b'.repeat(32)},displaySelector:{imported_frame:'verified-hdr-original'}}}},calls=[];let revision=0,fail=false,delay=null;
const file=(name,type='output')=>({filename:name,subfolder:'layers',type});
const owner={root:document.querySelector('main'),mode:'image',imageOperation:'edit',references:[source],items:[],selectedImage:0,rippleImage:{request:null},outpaintGuide:{request:null},imageArea:{state:{source_key:source.file},disposeViewer(){}},
 $(id){return document.getElementById(id);},api:{apiURL:path=>path},message(value){this.lastMessage=value;},save(){},render(){},renderGallery(){},
 async fetch(path,body){calls.push({path,body});if(delay)await delay;if(fail)throw Error('compose failed');const id=++revision;return {master:file(`master${id}.exr`),preview:file(`preview${id}.png`),conditioningInput:{...file(`condition${id}.png`,'input'),file:`layers/condition${id}.png`},hasAlpha:false,source_sha256:'a'.repeat(64),width:body.delivery?.width||512,height:body.delivery?.height||320,sourceWidth:512,sourceHeight:320,canonicalMaster:file(`canonical${id}.exr`),canonicalPreview:file(`canonical${id}.png`),colour:{encoding:'srgb_display',sceneLinear:false},applied:body.layers.map(layer=>({...layer}))};}};
const controller=new StudioImageLayers(owner);owner.imageLayers=controller;
controller.sync();assert.equal(controller.host.hidden,false,'A normal edit source always exposes a Layers section');assert.match(controller.empty.textContent,/New edits appear/);assert.equal(calls.length,0,'Showing empty layers never fabricates a stack or composes pixels');
const config={operation:'edit',image_intent:'standard',references:[source],width:512,height:320,prompt:'Add a hydrant',edit_area:{enabled:true,mask:{file:'masks/roi.png',filename:'roi.png',subfolder:'masks',type:'input'}}};config.image_layer_base=controller.generationBase(config);assert.equal(config.image_layer_base.layers.length,0);
const first=await controller.accept(config,file('raw1.png'));owner.items=[first];controller.selectInput(first);controller.sync();assert.equal(first.master.filename,'master1.exr');assert.equal(first.file.filename,'preview1.png');assert.equal(first.image_layers.source.filename,'original.png');assert.equal(first.image_layers.layers[0].file.filename,'raw1.png');assert.equal(first.image_layers.layers[0].layer_mask.filename,'roi.png');
const returnMaster=studioModeAdapter('image').getSelectedOutput({...owner,studio:{}});
assert.equal(returnMaster.kind,'image','A receipted SDR Image Layers EXR is an image return, not an HDR sequence');
assert.equal(returnMaster.master.filename,'master1.exr','The FLOAT composite stays the master, not its preview PNG');
assert.equal(studioModeAdapter('image').getSelectedOutput({studio:{},items:[{master:file('hdr.exr'),colour:{encoding:'acescg',sceneLinear:true}}],selectedImage:0}).kind,
  'hdr_sequence','An ordinary HDR EXR does not inherit SDR Image Layers return authority');
assert.equal(controller.panel.querySelectorAll('input[type=range]').length,4);assert.ok(controller.panel.querySelector('.zpx-layer-adjustments'));assert.ok(controller.panel.querySelector('.zp-layer-visibility svg'));
assert.deepEqual(first.image_layers.originalSourceMetadata,source,'Original HDR source metadata is retained separately from conditioning PNG');assert.equal(first.image_layers.originalMaster.asset_id,'b'.repeat(32));assert.equal(owner.references[0].colour.encoding,'srgb_display');assert.equal(owner.references[0].colour.sceneLinear,false);assert.equal(owner.references[0].processingView,undefined,'An SDR composite is never falsely tagged as its HDR original');assert.equal(first.hasAlpha,false);
const metadata=controller.originalSourceMetadata();metadata.processingView.originalSource.colour.encoding='mutated';assert.equal(controller.originalSourceMetadata().processingView.originalSource.colour.encoding,'acescg','Provenance readers cannot mutate retained original identity');
const choice=StudioDisplaySettings.prototype.choices.call({owner,delivery:{workspace:()=>owner,source:()=>owner.references[0],input:()=>({input:'sdr',space:'srgb_display'}),inputOverrides:{},sourceKey:()=>'',raw:()=>null,outputFor:()=>null}});assert.deepEqual(choice.original.selector,{imported_frame:'verified-hdr-original'},'Display Original uses retained original HDR authority, not the current SDR PNG');
const secondConfig={...config,references:owner.references,prompt:'Replace sign'};secondConfig.image_layer_base=controller.generationBase(secondConfig);assert.deepEqual(secondConfig.image_layer_base.originalSourceMetadata,source,'Next-edit layer snapshot preserves original HDR provenance');assert.equal(secondConfig.image_layer_base.layers.length,1,'Next edit retains the first layer');assert.equal(secondConfig.references[0].filename,'condition1.png','Next model is conditioned on the verified current composite');
const second=await controller.accept(secondConfig,file('raw2.png'));owner.items.unshift(second);owner.selectedImage=0;controller.selectInput(second);controller.sync();assert.deepEqual(second.image_layers.layers.map(layer=>layer.file.filename),['raw1.png','raw2.png']);assert.equal(calls.at(-1).body.source.filename,'original.png','Each composition starts from immutable original');
const ids=second.image_layers.layers.map(layer=>layer.id);await controller.adjust(ids[0],{opacity:.25,expand_pixels:12,blend_pixels:6,brightness_ev:.5});assert.equal(second.image_layers.layers[0].opacity,.25);assert.equal(second.master.filename,'master3.exr');assert.equal(calls.at(-1).body.expected_source_sha256,'a'.repeat(64));
await controller.move(ids[0],1);assert.deepEqual(second.image_layers.layers.map(layer=>layer.id),[ids[1],ids[0]]);await controller.remove(ids[0]);await controller.remove(ids[1]);assert.equal(second.image_layers.layers.length,0);assert.equal(calls.at(-1).body.layers.length,0,'Deleting final layer recomposes the original');
const priorMaster=second.master;fail=true;await controller.commit([{id:'bad',file:file('raw.png'),colour_space:'srgb_display'}]);assert.equal(second.master,priorMaster,'A failed composition cannot replace verified Save/AE master');fail=false;
let release;delay=new Promise(resolve=>release=resolve);const pending=controller.commit([{id:'stale',file:file('raw.png'),colour_space:'srgb_display'}]);owner.references=[{...source,filename:'different.png',file:'refs/different.png'}];release();await pending;assert.equal(second.master,priorMaster,'A source change fences a late composition');delay=null;
owner.references=[source];delay=new Promise(resolve=>release=resolve);
const beforeClose=controller.commit([{id:'discarded',file:file('raw.png'),colour_space:'srgb_display'}]);
controller.close();controller.open();owner.message('Reopened');release();await beforeClose;
assert.equal(controller.host.hidden,false);assert.equal(second.master,priorMaster);
assert.equal(owner.lastMessage,'Reopened','A result from the closed workspace cannot replace current feedback');
delay=null;
owner.references=[source];const scaledConfig={...config,image_delivery_size:{width:1024,height:640}};scaledConfig.image_layer_base=controller.generationBase(scaledConfig);const scaled=await controller.accept(scaledConfig,file('full-source-context.png'));assert.equal(scaled.width,1024);assert.equal(scaled.image_layers.width,512,'Delivery resizing never changes the layer/mask raster');assert.match(scaled.canonicalMaster.filename,/canonical/);assert.deepEqual(calls.at(-1).body.delivery,{width:1024,height:640});
owner.references=[{filename:'different.png',subfolder:'refs',type:'input',file:'refs/different.png',width:512,height:320}];
const fresh=controller.generationBase({...config,references:owner.references});assert.equal(fresh.layers.length,0);assert.equal(fresh.source.filename,'different.png');assert.equal(controller.current(),null,'A new source cannot inherit the selected history item stack');assert.equal(fresh.originalSourceMetadata.filename,'different.png');assert.equal(fresh.originalSourceMetadata.processingView,undefined,'A new SDR source does not inherit the previous original HDR metadata');owner.references=[];assert.equal(controller.originalSourceMetadata(),null,'Clearing the source exposes no stale original metadata');
console.log('Normal image layers: immutable source, real compose requests, shared controls, current-composite conditioning, ROI, readback, reorder/delete and stale/error master retention pass.');
import {CreativeWorkspace} from '../web/studio_create.js';
const rawCanonical=file('canonical-layer.png'),scaledDelivery=file('scaled-delivery.png'),verified=file('composed.exr'),verifiedPreview=file('composed.png');let acceptedRaw;
const job={id:'normal-edit',config:{...config,image_layer_base:config.image_layer_base}},prior={file:file('prior.png')};
const pollOwner={job,items:[prior],selectedImage:0,imageLayers:{async accept(config,raw){acceptedRaw=raw;return {...config,file:verifiedPreview,preview:verifiedPreview,master:verified};}},async fetch(){return {[job.id]:{status:{completed:true,status_str:'success',messages:[]},outputs:{save:{images:[scaledDelivery]},save_layer:{images:[rawCanonical]}}}};},message(){},stopPolling(){},activateImageResult(index){this.activated=index;},save(){},renderGallery(){},render(){}};
await CreativeWorkspace.prototype.poll.call(pollOwner);assert.equal(acceptedRaw,rawCanonical,'Real image polling sends canonical layer pixels, never scaled delivery, to composition');assert.equal(pollOwner.items[0].master,verified);assert.equal(pollOwner.activated,0);
const failedJob={...job,id:'failed-compose'};pollOwner.job=failedJob;pollOwner.items=[prior];pollOwner.selectedImage=0;delete pollOwner.activated;pollOwner.fetch=async()=>({[failedJob.id]:{status:{completed:true,status_str:'success',messages:[]},outputs:{save_layer:{images:[rawCanonical]}}}});pollOwner.imageLayers.accept=async()=>{throw Error('unsafe composite');};await CreativeWorkspace.prototype.poll.call(pollOwner);assert.equal(pollOwner.items[pollOwner.selectedImage],prior,'A failed new composition leaves the previous result selected');assert.equal(pollOwner.activated,undefined);assert.equal(pollOwner.items[0].image_layer_error,'unsafe composite','Raw generated pixels remain retained without becoming current master');
console.log('Normal image polling: canonical graph output reaches verified composition; failed composition retains prior selection and uncomposited asset.');

// A frame guide gets the same verified layer stack, scoped to its handoff.
owner.references=[source];owner.items=[first];owner.selectedImage=0;
owner.outpaintGuide.request={id:'guide-a'};
assert.equal(controller.current(),null,'A normal image stack cannot leak into the guide');
const guideConfig={...config,outpaint_guide:'guide-a'};
guideConfig.image_layer_base=controller.generationBase(guideConfig);
assert.equal(guideConfig.image_layer_base.layers.length,0);
const guideItem=await controller.accept(guideConfig,file('guide-layer.png'));
owner.items=[guideItem];controller.selectInput(guideItem);controller.sync();
assert.equal(controller.current(),guideItem);
assert.equal(controller.host.hidden,false);
assert.equal(guideItem.image_layers.layers.length,1);
assert.equal(controller.generationBase({...guideConfig,references:owner.references}).layers.length,1);
owner.outpaintGuide.request={id:'guide-b'};
assert.equal(controller.current(),null,'A second guide cannot inherit the first guide’s layers');
owner.outpaintGuide.request=null;owner.references=[source];

// ComfyUI history can use Windows separators in a stored output subfolder.
// The real accept/request path must send the backend's forward-slash form,
// while refusing traversal before it reaches the compositor.
owner.references=[source];owner.items=[];owner.selectedImage=0;
const ph3Config={...config,image_layer_base:controller.generationBase({...config,references:[source]})};
const ph3Raw={filename:'ph3edit_00008_.png',subfolder:'ZURA STUDIO\\images',type:'output'};
const ph3Accepted=await controller.accept(ph3Config,ph3Raw);
assert.equal(calls.at(-1).path,'/zura/studio/image-layers/compose');
assert.deepEqual(calls.at(-1).body.layers[0].file,{filename:'ph3edit_00008_.png',subfolder:'ZURA STUDIO/images',type:'output'});
assert.equal(ph3Accepted.image_layers.layers[0].file.subfolder,'ZURA STUDIO/images');
const beforeUnsafeRef=calls.length;
await assert.rejects(controller.accept(ph3Config,{...ph3Raw,subfolder:'..\\escape'}),/valid stored media reference/);
assert.equal(calls.length,beforeUnsafeRef,'Traversal is rejected before the compositor request');
console.log('Windows-style P-H3 history output is normalized for real layer composition; traversal stays blocked.');

// Reset only one property of one layer through the normal compositor.
owner.references=[source];owner.items=[first];owner.selectedImage=0;
controller.open();controller.selectInput(first);
const target=first.image_layers.layers[0];
Object.assign(target,{opacity:0.6,expand_pixels:13,blend_pixels:50,brightness_ev:2});
controller.sync();
for(const [i,key,neutral] of [[0,'opacity',1],[1,'expand_pixels',0],[2,'blend_pixels',0],[3,'brightness_ev',0]]){
 const before=structuredClone(first.image_layers.layers[0]);
 const buttons=controller.panel.querySelectorAll('.zp-layer-reset');
 assert.equal(buttons.length,4);
 assert.equal(buttons[i].disabled,false);
 const count=calls.length;
 await buttons[i].onclick();
 assert.equal(calls.length,count+1);
 assert.deepEqual(first.image_layers.layers[0],{...before,[key]:neutral});
 assert.equal(controller.panel.querySelectorAll('.zp-layer-reset')[i].disabled,true);
}
