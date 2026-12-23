import assert from 'node:assert/strict';
import fs from 'node:fs';
import {H3_TURBO,H3_REF2VA,H3_FL2VA} from '../web/studio_h3_quality.js';
import {H3_RIPPLE_FILES,buildRippleStudioGraph,rippleStudioAvailability,rippleStudioProcessingSize,rippleStudioValidation} from '../web/studio_ripple_recipes.js';

const info=JSON.parse(fs.readFileSync(new URL('./fixtures/ripple_nodes.json',import.meta.url),'utf8'));
for(const name of ['ZuraRippleGuide','ZuraRippleH3Guide','WN_RippleApply','BasicGuider','MiniMaxH3SigmaShift'])info[name]={input:{required:{}}};
for(const name of ['ZuraPaintoutCrop','ZuraPaintoutEditorCrop','ZuraPaintoutMaskSource','MiniMaxH3FunControlNetApply','MiniMaxH3ReferenceToVideo','LoadImage','MiniMaxH3AddGuide','ZuraH3AdditionReference'])info[name]={input:{required:{}}};
info.ModelPatchLoader={input:{required:{name:[['minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors']]}}};
const list=(node,key)=>info[node].input.required[key][0];
for(const name of [H3_RIPPLE_FILES.ripple,H3_TURBO])list('LoraLoaderModelOnly','lora_name').push(`H3\\${name}`);
list('UNETLoader','unet_name').push(H3_FL2VA,H3_REF2VA);
list('CLIPLoader','clip_name').push(H3_RIPPLE_FILES.text);
list('CLIPLoader','type').push('minimax');
list('VAELoader','vae_name').push(H3_RIPPLE_FILES.vae,'minimax_h3_video_vae_int8_convrot.safetensors','minimax_h3_audio_vae_fp32.safetensors');

assert.deepEqual(rippleStudioProcessingSize(1921,1081,1,'h3'),{width:1952,height:1088});
assert.deepEqual(rippleStudioProcessingSize(1921,1081,1,'ltx'),{width:1984,height:1088});
assert.deepEqual(rippleStudioProcessingSize(1921,1081,.5,'ltx'),{width:1024,height:576});
assert.deepEqual(rippleStudioProcessingSize(1920,1080,.25,'h3'),{width:480,height:288});
assert.throws(()=>rippleStudioProcessingSize(0,1080,1,'h3'),/source size/);

const c={engine:'h3',source:'fixtures/source.mp4',startFrame:10,frameCount:74,sequenceFps:30000/1001,width:1952,height:1088,seed:23,sourceColour:'auto',anchors:[{frame:63,file:'later.png'},{frame:10,file:'start.png'}]};
assert.equal(rippleStudioValidation(c),'');
assert.equal(rippleStudioAvailability(info,'h3').ready,true);
const missing=structuredClone(info);delete missing.WN_RippleApply;
assert.ok(rippleStudioAvailability(missing,'h3').missing.includes('WN_RippleApply'));
const h3=buildRippleStudioGraph(c,info);
assert.equal(h3.source.inputs.framing_mode,'Full frame (stretch to working size)');
assert.equal(h3.source.inputs.sequence_fps,30000/1001);
assert.equal(h3.source.inputs.frame_count,74);
assert.equal(h3.source.inputs.render_width,1952);
assert.deepEqual(JSON.parse(h3.anchors.inputs.anchors).map(a=>[a.frame,a.file,a.colour_space]),[[10,'start.png','srgb_display'],[63,'later.png','srgb_display']]);
assert.equal(h3.model.inputs.unet_name,H3_RIPPLE_FILES.model);
assert.equal(h3.flex,undefined);
assert.deepEqual(h3.turbo.inputs,{model:['model',0],lora_name:`H3\\${H3_TURBO}`,strength_model:1});
assert.deepEqual(h3.lora.inputs.model,['turbo',0]);
assert.deepEqual(h3.shift.inputs,{model:['lora',0],shift_video:12,shift_audio:3});
assert.equal(h3.lora.inputs.lora_name,`H3\\${H3_RIPPLE_FILES.ripple}`);
assert.equal(h3.lora.inputs.strength_model,1);
assert.deepEqual(h3.apply.inputs.ripple,['ripple_guide',0]);
assert.deepEqual(h3.apply.inputs.edited_images,['ripple_guide',1]);
assert.equal(h3.sigmas.inputs.steps,10);assert.equal(h3.sigmas.inputs.scheduler,'simple');
const noTurbo=structuredClone(info);noTurbo.LoraLoaderModelOnly.input.required.lora_name[0].pop();
assert.deepEqual(rippleStudioAvailability(noTurbo,'h3').missing,[H3_TURBO]);
assert.equal(rippleStudioAvailability(noTurbo,'h3',{steps:40}).ready,true);
for(const config of [{intent:'relight'},{plateAction:'paint'},{plateAction:'replace'}]){
  for(const steps of [10,11,12,13,14,15,40]){
    const graph=buildRippleStudioGraph({...c,...config,steps},info);
    assert.equal(graph.model.inputs.unet_name,H3_FL2VA);
    assert.equal(graph.sigmas.inputs.steps,steps);
    assert.equal(graph.sparse,undefined);
    assert.equal(!!graph.turbo,steps!==40);
    assert.deepEqual(graph.lora.inputs.model,[steps===40?'model':'turbo',0]);
    assert.deepEqual(graph.shift.inputs.model,['lora',0]);
    assert.deepEqual(graph.anchors,h3.anchors);
    assert.deepEqual(graph.source,h3.source);
    assert.equal(rippleStudioAvailability(info,'h3',{...config,steps}).route,steps===40?'h3_ripple_full':'h3_ripple');
  }
}
assert.equal(h3.sampler.inputs.sampler_name,'euler');
assert.deepEqual(h3.sample.inputs.latent_image,['apply',1]);
assert.deepEqual(h3.save.inputs.decoded_crop,['decode',0]);
assert.deepEqual(h3.save.inputs.plate,['source',2]);
assert.equal(h3.save.inputs.match_context,false);
for(const node of Object.values(h3))for(const value of Object.values(node.inputs))if(Array.isArray(value))assert.ok(h3[value[0]],`Broken graph link: ${value[0]}`);

const ltx={...c,engine:'ltx',width:1984,anchors:[{frame:10,file:'start.png'}]};
assert.equal(rippleStudioAvailability(info,'ltx').ready,true);
assert.equal(rippleStudioValidation(ltx),'');
const g=buildRippleStudioGraph(ltx,info);
for(const config of [ltx,c]){
  const add=buildRippleStudioGraph({...config,plateAction:'paint'},info);
  const replace=buildRippleStudioGraph({...config,plateAction:'replace'},info);
  assert.equal(add.sample._meta.title,'Adding the object throughout your clip');
  assert.equal(replace.sample._meta.title,'Replacing the object throughout your clip');
  assert.deepEqual(add.sample.inputs,replace.sample.inputs);
}
assert.equal(g.source.inputs.framing_mode,'Full frame (stretch to working size)');
assert.equal(g.source.inputs.render_width,1984);
assert.equal(g.source.inputs.sequence_fps,30000/1001);
for(const graph of [h3,g])for(const [id,node] of Object.entries(graph))for(const [key,value] of Object.entries(node.inputs)){
  if(typeof value!=='number')continue;
  const limits=(info[node.class_type]?.input?.required?.[key]||info[node.class_type]?.input?.optional?.[key])?.[1]||{};
  if(Number.isFinite(limits.min))assert.ok(value>=limits.min,`${id}.${key} is below the native minimum`);
  if(Number.isFinite(limits.max))assert.ok(value<=limits.max,`${id}.${key} is above the native maximum`);
}
assert.equal(g.align.inputs.batch_index,1,'LTX still discards the prepended edited guide');
assert.deepEqual(g.save.inputs.plate,['source',2]);
assert.equal(JSON.parse(g.anchors.inputs.anchors)[0].colour_space,'srgb_display');
const selectedReference={...ltx,startFrame:11,frameCount:34,anchors:[{id:'edit-18',frame:18,file:'edited-18.png',colour_space:'srgb_display'}]};
const originalReference=structuredClone(selectedReference);
assert.match(rippleStudioValidation(selectedReference),/first frame.*source frame 11/);
assert.throws(()=>buildRippleStudioGraph(selectedReference,info),/first frame/);
assert.deepEqual(selectedReference,originalReference);
const referenceGraph=buildRippleStudioGraph({...selectedReference,startFrame:18},info);
assert.equal(referenceGraph.source.inputs.start_frame,18);
assert.deepEqual(JSON.parse(referenceGraph.anchors.inputs.anchors).map(a=>[a.frame,a.file]),[[18,'edited-18.png']]);
assert.equal(referenceGraph.anchors._meta.source_reference_frame,18);
const cinema=buildRippleStudioGraph({...ltx,width:4096,height:2176},info);
assert.equal(cinema.source.inputs.render_width,4096,'The dedicated workspace allows cinema 4K on a supported grid');
assert.equal(cinema.source.inputs.render_height,2176);
for(const change of [
  {anchors:[]},{anchors:[{frame:9,file:'before.png'}]},
  {anchors:[{frame:10,file:'one.png'},{frame:10,file:'two.png'}]},
  {anchors:[{frame:20,file:''}]},{width:1953},{frameCount:994},{sequenceFps:0},
])assert.notEqual(rippleStudioValidation({...c,...change}),'');
assert.match(rippleStudioValidation({...ltx,anchors:[{frame:11,file:'late.png'}]}),/first frame/);
assert.match(rippleStudioValidation({...ltx,anchors:[...ltx.anchors,{frame:15,file:'another.png'}]}),/one visual reference/);
assert.match(rippleStudioValidation({...selectedReference,anchors:[{frame:10,file:'outside.png'}]}),/inside the selected clip/);
assert.match(rippleStudioValidation({...c,anchors:Array.from({length:17},(_,i)=>({frame:10+i,file:`${i}.png`}))}),/up to 16/);

const masked={...c,plateH3Fill:true,anchors:[],maskProject:'project-mask',maskRevision:3,prompt:'Remove the cable'};
{
  const matte={...c,plateAction:'replace',plateReplaceMatte:true,mask:'tracked.mov'};
  const graph=buildRippleStudioGraph(matte,info);
  assert.equal(graph.source.class_type,'ZuraPaintoutCrop');
  assert.deepEqual(graph.source.inputs,{...h3.source.inputs,mask_path:'tracked.mov',feather_pixels:5});
  assert.equal(graph.source.inputs.framing_mode,'Full frame (stretch to working size)');
  assert.deepEqual(graph.save.inputs,{...h3.save.inputs,preserve_source_sdr:true});
  for(const key of Object.keys(h3).filter(key=>!['source','save','sample'].includes(key)))assert.deepEqual(graph[key],h3[key]);
  assert.deepEqual(graph.sample.inputs,h3.sample.inputs);
  assert.equal(graph.inpaint,undefined);
  const available={...info,ZuraPaintoutUncrop:{input:{optional:{preserve_source_sdr:['BOOLEAN']}}},ZuraPaintoutCrop:{}};
  delete available.MiniMaxH3FunControlNetApply;
  delete available.ZuraPaintoutFullFrame;
  assert.deepEqual(rippleStudioAvailability(available,'h3',matte).missing,[]);
  assert.deepEqual(rippleStudioAvailability({...available,ZuraPaintoutCrop:null},'h3',matte).missing,['ZuraPaintoutCrop']);
  const project={...matte,mask:undefined,maskProject:'track',maskRevision:8,maskCoverage:Array.from({length:74},(_,i)=>i+10)};
  const tracked=buildRippleStudioGraph(project,info);
  assert.equal(tracked.source.class_type,'ZuraPaintoutEditorCrop');
  assert.deepEqual(tracked.mask.inputs,{project:'track',revision:8});
  assert.deepEqual(tracked.source.inputs.mask_path,['mask',0]);
  assert.equal(tracked.source.inputs.feather_pixels,5);
  assert.throws(()=>buildRippleStudioGraph({...project,maskCoverage:project.maskCoverage.slice(1)},info),/Track the mask/);
  assert.throws(()=>buildRippleStudioGraph({...matte,mask:''},info),/Select or import/);
  assert.throws(()=>buildRippleStudioGraph({...matte,maskFrames:74},info),/source frame 0/);
  assert.throws(()=>buildRippleStudioGraph({...matte,maskFps:30},info),/source frame rate/);
  assert.equal(rippleStudioValidation({...matte,maskFrames:84,maskFps:c.sequenceFps}),'');
  assert.throws(()=>buildRippleStudioGraph({...matte,anchors:[]},info),/edited frame/);
  for(const option of [{plateAction:'paint'},{plateAction:'remove'},{intent:'relight'},{platePartner:'ltx_shot'},{plateReplaceMatte:false}]){
    const unmasked=buildRippleStudioGraph({...matte,...option},info);
    assert.equal(unmasked.source.class_type,'ZuraPaintoutFullFrame');
    assert.equal(unmasked.save.inputs.preserve_source_sdr,undefined);
  }
}
for(const action of ['paint','remove','replace']){
  const edit={...masked,plateAction:action,plateH3Reference:'reference.png',plateH3ReferenceFrame:10};
  const graph=buildRippleStudioGraph(edit,info);
  const route=action==='paint'?'h3_plate_fill':'h3_ripple_fill';
  const full=buildRippleStudioGraph({...edit,steps:40},noTurbo);
  assert.equal(graph.model.inputs.unet_name,action==='paint'?H3_REF2VA:H3_FL2VA);
  assert.equal(graph.sigmas.inputs.steps,10);
  assert.ok(graph.turbo);
  assert.equal(graph.sparse,undefined);
  assert.equal(full.sigmas.inputs.steps,40);
  assert.equal(full.sparse,undefined);
  assert.equal(full.turbo,undefined);
  assert.deepEqual(full.inpaint.inputs,graph.inpaint.inputs);
  assert.equal(full.inpaint.inputs.strength,action==='paint'?1:.45);
  assert.deepEqual(full.shift.inputs.model,[action==='paint'?'model':'lora',0]);
  assert.equal(rippleStudioAvailability(noTurbo,'h3',edit).route,route);
  assert.equal(rippleStudioAvailability(noTurbo,'h3',{...edit,steps:40}).route,route+'_full');
  assert.equal(rippleStudioAvailability(info,'h3',edit).ready,true);
  assert.deepEqual(rippleStudioAvailability(noTurbo,'h3',edit).missing,[H3_TURBO]);
  assert.equal(rippleStudioAvailability(noTurbo,'h3',{...edit,steps:40}).ready,true);
  if(action!=='paint'){
    const setupOnly={plateAction:action,plateH3TimedGuide:true,plateH3Fill:true};
    assert.deepEqual(rippleStudioAvailability(info,'h3',setupOnly),rippleStudioAvailability(info,'h3',edit));
    assert.equal(rippleStudioAvailability(missing,'h3',edit).route,route);
    assert.ok(rippleStudioAvailability(missing,'h3',edit).missing.includes('WN_RippleApply'));
    assert.deepEqual(full.lora.inputs.model,['model',0]);
    assert.equal(full.lora.inputs.lora_name,graph.lora.inputs.lora_name);
  }
  assert.equal(graph.source.class_type,'ZuraPaintoutEditorCrop');
  assert.deepEqual(graph.mask.inputs,{project:'project-mask',revision:3});
  assert.deepEqual(graph.inpaint.inputs.mask,['source',1]);
  assert.deepEqual(graph.inpaint.inputs.source_video,['source',0]);
  assert.deepEqual(graph.guider.inputs.model,['inpaint',0]);
  assert.deepEqual(graph.save.inputs.plate,['source',2]);
  assert.equal(graph.save.inputs.preserve_source_sdr,true);
  if(action==='paint'){
    assert.equal(graph.anchor.class_type,'MiniMaxH3AddGuide');
    assert.deepEqual(graph.guider.inputs.conditioning,['anchor',0]);
    assert.equal(graph.anchor.inputs.frame_idx,0);
    assert.equal(graph.save.inputs.preserve_add_surrounds,true);
    assert.equal(graph.source.inputs.framing_mode,'Smart crop (experimental)');
    assert.deepEqual(graph.conditioning.inputs.width,['source',3]);
    assert.deepEqual(graph.anchor.inputs.image,['reference',0]);
  }else assert.equal(JSON.parse(graph.anchors.inputs.anchors)[0].frame,10);
}
const savedRemove={...masked,plateAction:'remove',steps:8};
const native=buildRippleStudioGraph(savedRemove,info);
assert.equal(native.sigmas.inputs.steps,10);
assert.equal(native.sparse,undefined);
assert.equal(native.turbo.inputs.lora_name,`H3\\${H3_TURBO}`);
assert.equal(native.model.inputs.unet_name,H3_REF2VA);
assert.equal(rippleStudioAvailability(info,'h3',savedRemove).route,'h3_plate_fill');
assert.equal(rippleStudioAvailability(info,'h3',savedRemove).ready,true);
assert.deepEqual(rippleStudioAvailability(noTurbo,'h3',savedRemove).missing,[H3_TURBO]);
assert.equal(rippleStudioAvailability(noTurbo,'h3',{...savedRemove,steps:40}).ready,true);
const fullRemove=buildRippleStudioGraph({...savedRemove,steps:40},noTurbo);
assert.equal(fullRemove.turbo,undefined);
assert.equal(fullRemove.sigmas.inputs.steps,40);
assert.deepEqual(fullRemove.inpaint.inputs,native.inpaint.inputs);
assert.deepEqual(fullRemove.source,native.source);
const nativeReplace=buildRippleStudioGraph({...masked,plateAction:'replace',steps:40},info);
assert.equal(nativeReplace.model.inputs.unet_name,H3_REF2VA);
assert.equal(nativeReplace.sigmas.inputs.steps,40);
assert.equal(nativeReplace.turbo,undefined);
assert.equal(nativeReplace.inpaint.inputs.strength,1);
assert.equal(native.conditioning.class_type,'MiniMaxH3ReferenceToVideo');
assert.deepEqual(native.inpaint.inputs.mask,['source',1]);
assert.equal(native.save.inputs.preserve_source_sdr,true);
assert.match(rippleStudioValidation({...masked,plateAction:'paint'}),/edited reference frame/);
assert.match(rippleStudioValidation({...masked,plateAction:'paint',plateH3Reference:'cropped.jpg'}),/original footage dimensions/);
assert.match(rippleStudioValidation({...masked,maskCoverage:[10,11]}),/through the selected clip/);
assert.equal(g.save.inputs.preserve_source_sdr,undefined);
const locked=buildRippleStudioGraph({...masked,plateAction:'paint',plateH3LockSurface:true,plateH3Reference:'aligned.png',plateH3ReferenceFrame:23},info);
assert.equal(locked.save.inputs.addition_surface_frame,23);
assert.equal(locked.anchor.inputs.frame_idx,13);
assert.equal(native.save.inputs.addition_surface_frame,undefined);

console.log('Ripple Studio recipes preserve source timing and extent, support ordered H3 anchors, and map one LTX visual reference without changing its saved identity.');
