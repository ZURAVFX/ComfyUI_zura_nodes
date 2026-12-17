import assert from 'node:assert/strict';
import {IMAGE_MODELS, buildImageGraph, imageResolutionPlan} from '../web/image_recipes.js';

// Offline contracts only. These do not license a release or imply a successful inference.
const editors=IMAGE_MODELS.filter(r=>r.edit);
assert.ok(editors.length>=12, 'Expected full native editor catalogue, not only Core');
const source={file:'fixture/source.png',width:1920,height:1080};
const odd={width:1234,height:778};
const alphaRoute=r=>r.apiModel?'Explicit Alpha node + RGBA composite':'RGB model output; source alpha not preserved by standalone Graph View';
const scope=r=>r.apiModel?'OpenAI API':r.provider?'Browser account':'Local';
const caseFor=(model,opts={})=>({
  model:model.id, operation:'edit', prompt:'Change the selected small patch', shape:'auto',seed:163,
  references:[source],deliveryResolution:'original', ...opts
});
const brush=(ref,opts={})=>({enabled:true,source_key:ref.file,mask:{file:'fixture/selection.png'},context:64,feather:16,...opts});
const graphs=new Map();
const expectGeometry=(entry,w,h)=>assert.deepEqual([entry.inputs.width,entry.inputs.height],[w,h]);
function Topology(g,model,variation){
 const nodes=new Set(Object.keys(g));
 for(const [id,node] of Object.entries(g)){
   for(const value of Object.values(node.inputs)){
     if(!Array.isArray(value))continue;
     if(value.length!==2||typeof value[0]!=='string'||typeof value[1]!=='number')continue;
     assert.ok(nodes.has(value[0]),model+': dangling reference '+id+' -> '+value[0]+' in '+variation);
   }
 }
}
for(const r of editors){
 const refs=Array.from({length:r.maxReferences},(_,idx)=>idx===0?source:{file:'fixture/ref_'+idx+'.png',width:800,height:600});
 const config=caseFor(r,{references:refs});
 const original=buildImageGraph(config);
 assert.equal(original.reference_1.inputs.image,source.file,r.id);
 for(const [idx,ref] of refs.entries())assert.equal(original['reference_'+(idx+1)].inputs.image,ref.file,r.id);
 assert.throws(()=>buildImageGraph({...config,references:[...refs,refs[0]]}),/supports .*reference/);
 assert.throws(()=>buildImageGraph({...config,references:[]}),/Add the image/);
 const expectPlan=imageResolutionPlan(config);
 assert.deepEqual(expectPlan.output,{width:source.width,height:source.height});
 if(r.apiModel){
   assert.equal(original.browser_image.class_type,'ZuraOpenAIImage');
   assert.equal(original.browser_image.inputs.model,r.apiModel);
   expectGeometry(original.delivery_size,source.width,source.height);
 }else if(r.provider){
   assert.match(original.browser_image.class_type,/ZuraGeminiImage|ZuraChatGPTImage/);
   assert.equal(original.browser_image.inputs.size,'Auto');
   expectGeometry(original.delivery_size,source.width,source.height);
 }else{
   assert.ok(original.sample);
   assert.equal(original.model.inputs.unet_name,r.model);
   assert.equal(original.vae.inputs.vae_name,r.vae);
   expectGeometry(original.output_size,source.width,source.height);
 }
 const maskedConfig={...config,edit_area:brush(source)};
 const masked=buildImageGraph(maskedConfig);
 assert.deepEqual(masked.zura_area_composite.inputs.mask,['zura_area_mask',1]);
 assert.deepEqual(masked.save.inputs.images,['zura_area_composite',0]);
 assert.deepEqual(masked.zura_area_composite.inputs.destination,r.apiModel?['zura_area_original_rgba',0]:['reference_1',0]);
 assert.deepEqual(masked.zura_area_mask.inputs.image,['reference_1',0]);
 if(r.apiModel)assert.deepEqual(masked.browser_image.inputs.edit_mask,['zura_api_selection',0]);
 else assert.ok(!masked.browser_image?.inputs.edit_mask, r.id+': no native provider pixel lock');
 const layer=buildImageGraph({...maskedConfig,retain_layer_context:true,image_layer_base:{source}});
 for(const key of ['save','save_layer'])assert.match(layer[key].inputs.filename_prefix,/^zura_working_layers\//);
 assert.deepEqual(layer.save_layer.inputs.images,[r.provider?'canonical_layer_size':'zura_area_stitch',0]); // Raw editable pixels, not a protected delivery.
 if(r.provider)assert.deepEqual(layer.canonical_layer_size.inputs.image,['zura_area_stitch',0]);
 assert.equal(layer.zura_area_stitch.inputs.blend_mode,'Hard Paste');
 const exactCfg={...maskedConfig,shape:'custom',processingResolution:'manual',deliveryResolution:'custom',...odd};
 const exact=buildImageGraph(exactCfg);
 assert.deepEqual(imageResolutionPlan(exactCfg).output,odd);
 expectGeometry(exact.delivery_size,odd.width,odd.height);
 assert.equal(exact.delivery_size.inputs.crop,'center','Exact with different aspect center-crops; do not claim unchanged source pixels');
 assert.deepEqual(exact.delivery_size.inputs.image,['zura_area_composite',0]);
 assert.notDeepEqual(buildImageGraph({...exactCfg,deliveryResolution:'original'}).save.inputs.images,['delivery_size',0]);
 assert.throws(()=>buildImageGraph({...maskedConfig,edit_area:brush({file:'stale-source.png'})}),/different main image/);
 assert.throws(()=>buildImageGraph({...maskedConfig,edit_area:brush(source,{feather:-1})}),/valid context/);
 assert.throws(()=>buildImageGraph({...maskedConfig,edit_area:brush(source,{mask:{file:'../escape'}})}),/Paint and save/);
 assert.throws(()=>buildImageGraph({...exactCfg,width:10000,height:10000}),/within the selected model/);
 for(const [i,g] of [original,masked,layer,exact].entries())Topology(g,r.id,i);
 graphs.set(r.id,{scope:scope(r),alpha:alphaRoute(r),cases: [original,masked,layer,exact].length,refLimit:r.maxReferences});
}
const largeSource={file:'fixture/8k.png',width:7680,height:4320};
const probe=(r,opts)=>{try{
 const cfg=caseFor(r,{references:[largeSource],...opts});
 const plan=imageResolutionPlan(cfg);buildImageGraph(cfg);
 return 'graph '+plan.processing.width+'×'+plan.processing.height+'; output '+plan.output.width+'×'+plan.output.height;
 }catch(e){return 'rejected: '+e.message;}};
const native8k=editors.map(r=>({model:r.id,
  auto:probe(r,{}),
  maskedAuto:probe(r,{edit_area:brush(largeSource)}),
  maskedManual:probe(r,{shape:'source',processingResolution:'manual',sourceMegapixels:1,width:1344,height:768,edit_area:brush(largeSource)})}));
for(const r of native8k.filter(({model})=>!editors.find(r=>r.id===model).provider))
 assert.match(r.auto,/rejected:/,'Do not advertise full-frame native 8K without a tested capability contract');
console.log(JSON.stringify({graphCases:[...graphs.values()].reduce((a,c)=>a+c.cases,0),editors:Object.fromEntries(graphs),native8k},null,2));
