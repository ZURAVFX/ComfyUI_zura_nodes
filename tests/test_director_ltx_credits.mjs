import assert from 'node:assert/strict';
import {ltxCreditPlan,ltxCreditReason,ltxCreditSizes,ltxSizeForShot,nearestLtxSeconds} from '../web/director_ltx_credits.js';

// Reduced native schemas. This file never queues a workflow, reads credentials or uploads media.
const prices={
  'ltx-2.5 (fast)':{'1280x720':0.1287,'720x1280':0.1287,'1920x1080':0.1859,'3840x2160':0.429},
  'ltx-2.5 (pro)':{'1280x720':0.1716,'1920x1080':0.2431}
};
const badge={
  engine:'jsonata',expr:'( $prices := '+JSON.stringify(prices)+';'+
    '$model := $lookup(widgets, "model");'+
    '$table := $type($model) = "string" ? $lookup($prices, $model) : undefined;'+
    '$res := $lookup(widgets, "model.resolution");'+
    '$pps := $type($table) = "object" and $type($res) = "string" ? $lookup($table, $res) : undefined;'+
    '$durRaw := $lookup(widgets, "model.duration");'+
    '$dur := $type($durRaw) in ["string", "number"] ? $number($durRaw) : undefined;'+
    '$type($pps) = "number" and $type($dur) = "number" ? {"type":"usd","usd": $pps * $dur} : undefined )'
};
const combo=options=>['COMBO',{options}];
const dynamic=options=>['COMFY_DYNAMICCOMBO_V3',{options}];
const options=['Fast','Pro'].map(tier=>{
  const key='LTX-2.5 ('+tier+')',fast=tier==='Fast';
  return {key,inputs:{required:{
    duration:combo(fast?['2','3','4','5','6','8','10','12','14','16','18','20']:['2','3','4','5','6','8','10']),
    fps:combo(fast?['24','25','48','50']:['24','25','50']),
    resolution:combo(Object.keys(prices[key.toLowerCase()])),generate_audio:['BOOLEAN',{default:true}]
  }}};
});
const partner=image=>({
  api_node:true,python_module:'comfy_api_nodes.nodes_ltxv',output:['VIDEO'],price_badge:badge,
  input:{required:{model:dynamic(options),prompt:['STRING'],seed:['INT',{min:0,max:4294967295}],
    ...(image?{image:['IMAGE']}:{} )},optional:image?{last_frame:['IMAGE']}:{}}
});
const info={
  LtxApi25TextToVideo:partner(false),LtxApi25ImageToVideo:partner(true),
  LoadImage:{input:{required:{image:[[]]}},output:['IMAGE']},
  ImageFromBatch:{input:{required:{image:['IMAGE'],batch_index:['INT'],length:['INT']}},output:['IMAGE']},
  SaveVideo:{output_node:true,input:{required:{video:['VIDEO'],filename_prefix:['STRING'],
    format:dynamic([{key:'auto',inputs:{required:{codec:dynamic([{key:'auto',inputs:{}}])}}}])}}}
};
const base={engine:'ltx',frames:120,fps:24,width:1280,height:720,prompt:'A moving camera',seed:42,clips:[]};
const first={kind:'image',startFrame:0,endFrame:1,asset:{file:'zura_director/coastal-road.png'}};
const last={kind:'image',startFrame:119,endFrame:120,asset:{file:'zura_director/end.jpg'}};
const fast='Fast · 1280x720',pro='Pro · 1920x1080';
const plan=(patch={},size=fast,schema=info)=>ltxCreditPlan({...base,...patch},schema,size);
assert.deepEqual(ltxCreditSizes(info,true,{width:720,height:1280}),['Fast · 720x1280']);
assert.deepEqual(ltxCreditSizes({...info,LtxApi25ImageToVideo:null},true,base),[]);
assert.deepEqual(ltxCreditSizes(info,true,{...base,sizePreset:'custom'}),['Fast · 1280x720','Pro · 1280x720']);
assert.equal(ltxSizeForShot(['Fast · 720x1280','Pro · 720x1280'],'Pro · 1280x720'),'Pro · 720x1280');
assert.equal(nearestLtxSeconds(49,24),2);
assert.equal(nearestLtxSeconds(101,24),4);
function verify(schema){
  assert.ok(ltxCreditSizes(schema).includes(fast));
  assert.ok(ltxCreditSizes(schema).includes(pro));
  for(const clips of [[],[first],[last,first]]){
    const original=structuredClone(clips);
    const {graph,rate,summary}=plan({clips},fast,schema);
    assert.deepEqual(clips,original);
    assert.equal(graph.render.class_type,clips.length?'LtxApi25ImageToVideo':'LtxApi25TextToVideo');
    assert.deepEqual(graph.render.inputs,{
      model:'LTX-2.5 (Fast)','model.duration':'5','model.resolution':'1280x720',
      'model.fps':'24','model.generate_audio':true,seed:42,prompt:base.prompt,
      ...(clips.length?{image:['still0',0]}:{}),...(clips.length===2?{last_frame:['still1',0]}:{})
    });
    if(clips.length)assert.equal(graph.read0.inputs.image,first.asset.file);
    if(clips.length===2)assert.equal(graph.read1.inputs.image,last.asset.file);
    assert.deepEqual(graph.save.inputs.video,['render',0]);
    assert.equal(graph.save.inputs['format.codec'],'auto');
    assert.match(rate,/^US\$\d/);
    assert.match(summary,/5 s at 24 fps .*estimated/);
  }
  assert.equal(plan({},pro,schema).graph.render.inputs.model,'LTX-2.5 (Pro)');
}
verify(info);
assert.equal(plan().rate,'US$0.1287/second');
assert.match(plan().summary,/US\$0\.6435 estimated/);
assert.match(plan({},pro).summary,/US\$1\.2155 estimated/);
assert.equal(ltxCreditReason(base),'');
const full={...base,frames:101,clips:[first,{kind:'prompt',startFrame:1,endFrame:70,text:'Pan'},
  {kind:'video',startFrame:70,endFrame:101}]};
assert.match(ltxCreditReason(full),/video, direction or sound.*whole-second/);
assert.throws(()=>plan(full),/Local/);
for(const patch of [
  {engine:'h3'},{ae_frame_contract:true},{frames:121},{frames:168},{fps:30},{frames:0},{seed:2**32},
  {prompt:''},{prompt:'x'.repeat(10001)},{clips:[last]},{clips:[first,first]},
  {clips:[{kind:'audio',startFrame:0,endFrame:120}]},{width:720,height:1280},
  {sizePreset:'custom',width:1920,height:1080},
  ...[{endFrame:3},{startFrame:1},{strength:.5},{text:'hold'},{useOriginal:true},
    {asset:{file:'zura_director/../../private.png'}}].map(change=>({clips:[{...first,...change}]}))
])assert.throws(()=>plan(patch),JSON.stringify(patch));
assert.equal(plan({fps:48,frames:240}).graph.render.inputs['model.fps'],'48');
assert.throws(()=>plan({fps:48,frames:240},pro));
assert.throws(()=>plan({frames:288},'Fast · 3840x2160'));
assert.equal(plan({frames:288}).graph.render.inputs['model.duration'],'12');
assert.equal(plan({width:720,height:1280},'Fast · 720x1280').graph.render.inputs['model.resolution'],'720x1280');
assert.throws(()=>plan({},'Unknown · 1280x720'));
assert.throws(()=>plan({clips:[first]},fast,{...info,ImageFromBatch:null}));
assert.deepEqual(ltxCreditSizes({}),[]);
for(const key of ['api_node','python_module','price_badge']){
  const changed=structuredClone(info);delete changed.LtxApi25TextToVideo[key];
  assert.throws(()=>plan({},fast,changed));
}
const changed=structuredClone(info);
changed.LtxApi25TextToVideo.price_badge.expr=badge.expr.replace('0.1287','0.25');
assert.match(plan({},fast,changed).summary,/US\$1\.25 estimated/);
changed.LtxApi25TextToVideo.price_badge.expr=badge.expr.replace('$pps * $dur','$pps * $dur * 2');
assert.throws(()=>plan({},fast,changed),/price/);
const port=process.env.STUDIO_TEST_CLEAN_PORT;
if(port){
  assert.match(port,/^\d{1,5}$/);
  const schema={};
  for(const key of Object.keys(info)){
    const response=await fetch('http://127.0.0.1:'+port+'/object_info/'+key,{redirect:'error'});
    assert.ok(response.ok);Object.assign(schema,await response.json());
  }
  verify(schema);
  console.log('Verified native graph inputs and price structure against installed ComfyUI.');
}
console.log('LTX Credits passed text, first/last frames, price, timing, provider and unsupported-cue checks.');
