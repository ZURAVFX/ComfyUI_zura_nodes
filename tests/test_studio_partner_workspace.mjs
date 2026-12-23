import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {memoryStorage} from '../web/studio_storage.js';
import {partnerSwitcher} from '../web/studio_partner_workspace.js';
import {PARTNER_MODES,partnerPlan,verifyPartner} from '../web/studio_partner_recipes.js';
import {studioRenderRoute,observedPartnerNodes} from '../web/studio_render_routes.js';

const {document,window}=parseHTML('<html><body><main><header class="gs-top"></header></main></body></html>');
Object.assign(globalThis,{document,window,localStorage:memoryStorage(),location:new URL('http://localhost:8188')});
window.HTMLElement.prototype.pause=()=>{};
const source={file:'genj_studio/test/reference.mp4',name:'Test.mov',width:1280,height:720,frames:180,fps:24,hasAudio:true,sha256:'a'.repeat(64)};
const asset={file:['STRING'],sha256:['STRING']};
const inputs=(required,output,optional={})=>({input:{required,optional},output:[output]});
const spec={
  ZuraPartnerClip:{...inputs({...asset,start_frame:['INT'],frame_count:['INT'],include_audio:['BOOLEAN']},'VIDEO'),output:['VIDEO','ZURA_PARTNER_SELECTION']},
  ZuraPartnerStill:inputs({...asset,frame:['INT']},'IMAGE'),
  ZuraPartnerDelivery:inputs({video:['VIDEO'],mode:[['hdr','restore','provider']]},'VIDEO',{selection:['ZURA_PARTNER_SELECTION'],keep_provider_size:['BOOLEAN']}),
  LtxApiVideoSdrToHdr:{...inputs({video:['VIDEO'],seed:['INT']},'VIDEO'),api_node:true,python_module:'comfy_api_nodes.nodes_ltxv',
    price_badge:{engine:'jsonata',expr:'{"type":"range_usd","min_usd":0.572,"max_usd":2.288,"format":{"approximate":true,"suffix":"/second"}}'}}
};
const requests=[];
let approve=false,change,auth='synthetic',remote;
window.HTMLElement.prototype.showModal=function(){
  assert.match(this.textContent,/Frames 12–35/);
  assert.match(this.textContent,/US\$0\.572/);
  change?.();this.returnValue=approve?'send':'cancel';this.dispatchEvent(new window.Event('close'));
};
const data=value=>({ok:true,json:async()=>value});
const owner={mode:'hdr',root:document.querySelector('main'),storage:localStorage,studio:{
  host:{kind:'comfy'},config:{},hdrTool:{ownAsset:source,$:id=>({value:({'source-kind':'own',start:12,count:24})[id]})}
},api:{apiURL:p=>p,getRequestAuthHeaders:async()=>({Authorization:'Bearer '+auth}),async fetchApi(path,options){
  if(path.startsWith('/object_info/')){const k=path.split('/').pop();return data({[k]:spec[k]});}
  if(path==='/zura/studio/partner/probe')return data({...source,preview_url:'/preview'});
  if(path==='/prompt'){
    const request=JSON.parse(options.body);
    assert.equal(JSON.parse(localStorage.getItem('zura-partner-v1:hdr')).pendingSubmission.requestId,request.prompt_id);
    assert.equal(options.skipStatusRetry,true);
    requests.push(request.prompt);remote=request.prompt_id;throw Error('Lost receipt');
  }
  if(path==='/queue')return data({queue_pending:[[1,remote]],queue_running:[]});
  if(path==='/history/'+remote)return data({[remote]:{status:{completed:true,status_str:'success'},outputs:{save:{images:[{
    type:'output',filename:'master.mov',preview:{type:'output',filename:'preview.mp4'}
  }]}}}});
  throw Error(path);
}}};
assert.equal(partnerSwitcher({...owner,studio:{...owner.studio,aeSession:{}}}),null);
owner.partner=partnerSwitcher(owner);owner.partner.sync();
assert.equal(owner.partner.active,null);
owner.partner.open();
const w=owner.partner.active;w.startPolling=()=>{};
await w.check();
assert.equal(w.status().state,'ready',w.status().reason);
assert.equal(studioRenderRoute(owner).label,'Comfy Credits');
const plan=partnerPlan(w.config(),spec);
assert.equal(plan.graph.source.inputs.include_audio,false);
assert.deepEqual(plan.graph.save.inputs.selection,['source',1]);
assert.equal(plan.graph.soundtrack,undefined);
assert.equal(plan.graph.save.inputs.mode,'hdr');
assert.equal(plan.graph.source.inputs.start_frame,12);
assert.equal(plan.graph.source.inputs.frame_count,24);
await w.run();assert.equal(requests.length,0);
approve=true;change=()=>{w.$('count').value='23';};
await w.run();assert.equal(requests.length,0);
w.$('count').value='24';change=()=>{auth='another';};
await w.run();assert.equal(requests.length,0);
change=null;await w.check();await w.run();assert.equal(requests.length,1);
assert.ok(w.pendingSubmission);assert.ok(!localStorage.getItem('zura-partner-v1:hdr').includes('another'));
await w.poll();assert.equal(w.job.id,remote);await w.poll();assert.equal(w.result.filename,'master.mov');
assert.equal(requests.length,1);
owner.partner.close();assert.equal(owner.studio.hdrTool.ownAsset,source);
assert.equal(studioRenderRoute(owner).label,'Local');
const changed=structuredClone(spec);changed.LtxApiVideoSdrToHdr.price_badge.expr='new price';
await assert.rejects(verifyPartner('hdr',changed),/pricing/);
for(const [mode,patch,expected] of [
  ['swap',{count:48,refs:[source]},/5–30/],
  ['camera',{duration:5,distance:1,elevation:100,azimuth:0},/angle/],
  ['watermark',{refs:[{...source,fps:30}]},/matching/],
  ['extend_length',{count:12,duration:4},/1.625/],
  ['hdr',{source:{...source,width:3840,height:2160},count:66},/65 frames/],
  ['switch_x',{source:{...source,frames:300},count:250},/240/],
  ['relight',{refs:[{...source,width:256}],prompt:'warmer'},/aspect ratio/],
  ['outpaint',{ratio:'invalid'},/canvas/],
  ['face_fix',{count:6},/half/],
  ['environment_swap',{prompt:''},/Describe/]
]){
  assert.throws(()=>partnerPlan({mode,source,seed:42,start:0,count:120,size:PARTNER_MODES[mode].sizes?.[0],...patch},spec),expected);
}
const faceSpec={...spec,
  ZuraPartnerClip:{...spec.ZuraPartnerClip,input:{...spec.ZuraPartnerClip.input,optional:{face_fix_hold:['INT',{min:0,max:60}]}}},
  HitPawVideoEnhance:inputs({video:['VIDEO'],model:[['Portrait Restore Model (1x)']],'model.resolution':[['original']]},'VIDEO')
};
const facePlan=(count,fps=24)=>partnerPlan({mode:'face_fix',source:{...source,fps},start:3,count,seed:42},faceSpec);
const short=facePlan(22);
assert.deepEqual(short.graph.source.inputs,{file:source.file,sha256:source.sha256,start_frame:3,frame_count:22,
  include_audio:false,face_fix_hold:2});
assert.deepEqual(short.graph.save.inputs.selection,['source',1]);
assert.equal(short.graph.save.inputs.mode,'restore');
assert.match(short.summary,/2 extra frames.*24 frames \(1 s\).*Deliver 22 frames/);
assert.match(short.media,/Frames 3–24/);
assert.match(short.media,/Source sound restored locally/);
assert.equal(short.price,'Estimated US$0.01 – US$0.198 in Comfy Credits');
assert.equal(facePlan(12).price,short.price);
assert.equal(facePlan(24).price,short.price);
assert.equal(facePlan(48).price,'Estimated US$0.02 – US$0.396 in Comfy Credits');
assert.equal(facePlan(24).graph.source.inputs.face_fix_hold,undefined);
assert.doesNotMatch(facePlan(48).summary,/hold/i);
assert.match(facePlan(24,25).summary,/1 extra frame ·/);
const ntsc=facePlan(22,24000/1001);
assert.match(ntsc.summary,/24 frames \(1.001 s\)/);
assert.equal(ntsc.price,'Estimated US$0.0101 – US$0.1982 in Comfy Credits');
assert.throws(()=>facePlan(11),/half/);
const protectedSpec=structuredClone(faceSpec);
protectedSpec.ZuraPartnerClip.input.optional.protect_face_plate=['BOOLEAN'];
const protectedConfig={mode:'face_fix',source,start:3,count:22,seed:42,protectFacePlate:true};
assert.throws(()=>partnerPlan(protectedConfig,faceSpec),/restart ComfyUI/);
assert.throws(()=>partnerPlan({...protectedConfig,count:121},protectedSpec),/120 frames/);
const protectedPlan=partnerPlan(protectedConfig,protectedSpec);
assert.equal(protectedPlan.graph.source.inputs.protect_face_plate,true);
assert.equal(protectedPlan.graph.source.inputs.face_fix_hold,2);
assert.deepEqual(protectedPlan.graph.render,short.graph.render);
assert.equal(protectedPlan.price,short.price);
assert.match(protectedPlan.summary,/before sending the full clip/);
owner.mode='face_fix';owner.face_fix={source:{path:source.file},state:{startFrame:3,frameCount:22}};
owner.partner.sync();owner.partner.open();
const face=owner.partner.active;
face.startPolling=()=>{};
await face.check();
assert.equal(face.config().protectFacePlate,false);
face.$('protect-plate').checked=true;
assert.equal(face.config().protectFacePlate,true);
const provider={filename:'provider.mp4',type:'output',subfolder:'zura_partner/take'};
const finishFace=async (save,status={completed:true,status_str:'success'})=>{
  face.job={id:'check',config:{protectFacePlate:true}};
  face.fetch=async()=>({check:{status,outputs:{save}}});
  await face.poll();
  assert.equal(face.job,null);
};
await finishFace({zura_provider:[provider],images:[{filename:'fixed.mov',type:'output',preview:{filename:'preview.mp4',type:'output'}}]});
assert.equal(face.result.filename,'fixed.mov');
assert.equal(face.$('provider').hidden,false);
assert.match(face.$('provider').href,/provider.mp4/);
await finishFace({zura_provider:[provider]});
assert.equal(face.result,null);
assert.equal(face.$('download').hidden,true);
assert.equal(face.$('provider').hidden,false);
assert.match(face.$('message').textContent,/Plate protection failed/);
assert.deepEqual(JSON.parse(localStorage.getItem('zura-partner-v1:face_fix')).provider,provider);
await finishFace({}, {status_str:'error',messages:[['execution_error',{node_id:'source',node_type:'ZuraPartnerClip'}]]});
assert.match(face.$('message').textContent,/before sending/);
assert.equal(requests.length,1,'No additional paid submissions.');
face.reset();assert.equal(face.$('provider').hidden,true);
owner.partner.close();
const grow=(kind,prefix,max)=>['COMFY_AUTOGROW_V3',{template:{input:{required:{asset:[kind]}},min:0,
  names:Array.from({length:max},(_,i)=>prefix+'_'+(i+1))}}];
const swapSpec={...spec,
  ZuraPartnerClip:{...spec.ZuraPartnerClip,input:{...spec.ZuraPartnerClip.input,optional:{recast:['BOOLEAN'],magi:['BOOLEAN']}}},
  Magi2ReferenceToVideoApi:{...inputs({reference_images:grow('IMAGE','image',10),reference_videos:grow('VIDEO','video',5),
    reference_audios:grow('AUDIO','audio',5),prompt:['STRING'],duration:['INT'],aspect_ratio:[['16:9','4:3']],
    resolution:[['1080p']],generate_audio:['BOOLEAN'],seed:['INT']},'VIDEO'),api_node:true,python_module:'comfy_api_nodes.nodes_magi',
    price_badge:{engine:'jsonata',expr:'{"type":"usd","usd":0.1144 * widgets.duration}'}},
  ViggleVideoRemixNode:{...inputs({image:['IMAGE'],video:['VIDEO'],model:[['V4']],background:[['original']],seed:['INT']},'VIDEO'),
    api_node:true,python_module:'comfy_api_nodes.nodes_viggle',price_badge:{engine:'jsonata',expr:'{"type":"usd","usd":0.0143,"format":{"suffix":"/second"}}'}}
};
const swapConfig={mode:'swap',source:{...source,width:640,height:416},refs:[source],start:0,count:120,seed:42,swapEngine:'magi2'};
await verifyPartner('swap',swapSpec,'magi2');
const magi=partnerPlan(swapConfig,swapSpec);
assert.equal(magi.graph.source.inputs.magi,true);
assert.equal(magi.graph.render.inputs.aspect_ratio,'4:3');
assert.equal(magi.graph.render.inputs.generate_audio,false);
assert.deepEqual(magi.graph.render.inputs['reference_videos.video_1'],['source',0]);
assert.deepEqual(magi.graph.render.inputs['reference_images.image_1'],['still_0',0]);
assert.match(magi.price,/0\.572 /);
assert.throws(()=>partnerPlan({...swapConfig,count:115},swapSpec),/whole seconds/);
assert.throws(()=>partnerPlan({...swapConfig,prompt:'Use @Video2'},swapSpec),/Video1/);
// Older Comfy installations may still advertise the retired paid node.
assert.deepEqual(observedPartnerNodes('video:swap',swapSpec),['Magi2ReferenceToVideoApi']);
for(const swapEngine of ['viggle','retired-model']){
  await assert.rejects(verifyPartner('swap',swapSpec,swapEngine),/no longer available.*review the cost/);
  assert.throws(()=>partnerPlan({...swapConfig,swapEngine},swapSpec),/no longer available.*review the cost/);
}
// Tracking a previously paid job only reads its receipt and output. It must
// survive retirement of its model without resubmission or a price check on it.
owner.partner.close();
owner.mode='video';
owner.studio.config.workflow_mode='swap';
owner.studio.$=()=>null;
const oldJob={id:'prior-remix',config:{mode:'swap'},stages:{render:'Viggle Remix V4'}};
localStorage.setItem('zura-partner-v1:swap',JSON.stringify({job:oldJob}));
const recovery=[];
owner.api.fetchApi=async path=>{
  recovery.push(path);
  if(path==='/history/prior-remix')return data({'prior-remix':{
    status:{completed:true,status_str:'success'},outputs:{save:{images:[{
      type:'output',filename:'prior-remix.mov',preview:{type:'output',filename:'prior-remix.mp4'}
    }]}}
  }});
  if(path.startsWith('/object_info/'))return data({});
  throw Error(path);
};
owner.partner.sync();
await new Promise(resolve=>setImmediate(resolve));
const recovered=owner.partner.active;
owner.partner.close();
assert.equal(recovered.job,null);
assert.equal(recovered.result.filename,'prior-remix.mov');
assert.equal(JSON.parse(localStorage.getItem('zura-partner-v1:swap')).result.filename,'prior-remix.mov');
assert.equal(recovery.filter(path=>path==='/history/prior-remix').length,1);
assert.ok(!recovery.some(path=>path==='/prompt'||path.includes('Viggle')));
console.log('Partner controls, media boundaries, price, changed review, cancellation and recovery passed.');
