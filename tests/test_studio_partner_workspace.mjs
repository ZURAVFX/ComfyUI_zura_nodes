import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {memoryStorage} from '../web/studio_storage.js';
import {partnerSwitcher} from '../web/studio_partner_workspace.js';
import {PARTNER_MODES,partnerPlan,verifyPartner} from '../web/studio_partner_recipes.js';
import {studioRenderRoute} from '../web/studio_render_routes.js';

const {document,window}=parseHTML('<html><body><main><header class="gs-top"></header></main></body></html>');
Object.assign(globalThis,{document,window,localStorage:memoryStorage(),location:new URL('http://localhost:8188')});
window.HTMLElement.prototype.pause=()=>{};
const source={file:'genj_studio/test/reference.mp4',name:'Test.mov',width:1280,height:720,frames:180,fps:24,hasAudio:true,sha256:'a'.repeat(64)};
const asset={file:['STRING'],sha256:['STRING']};
const inputs=(required,output,optional={})=>({input:{required,optional},output:[output]});
const spec={
  ZuraPartnerClip:inputs({...asset,start_frame:['INT'],frame_count:['INT'],include_audio:['BOOLEAN']},'VIDEO'),
  ZuraPartnerStill:inputs({...asset,frame:['INT']},'IMAGE'),
  ZuraPartnerDelivery:inputs({video:['VIDEO'],mode:[['hdr','restore','provider']]},'VIDEO',{original:['VIDEO']}),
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
assert.deepEqual(plan.graph.save.inputs.original,['soundtrack',0]);
assert.equal(plan.graph.soundtrack.inputs.include_audio,true);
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
console.log('Partner controls, media boundaries, price, changed review, cancellation and recovery passed.');
