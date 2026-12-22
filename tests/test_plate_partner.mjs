import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {PlateWorkspace} from '../web/studio_plate.js';
import {RippleWorkspace} from '../web/studio_ripple.js';
import {installRippleJobs} from '../web/studio_ripple_jobs.js';
import {memoryStorage} from '../web/studio_storage.js';
import {partnerPlatePlan,partnerPlateValidation,submitPlatePartner} from '../web/studio_plate_partner.js';
import {privateRipplePlan,sharedRipplePlan} from '../web/studio_ripple_shared.js';

const node=(output,required,optional={})=>({input:{required,optional},output:[output]});
const timed='RUNWAY_ALEPH2_KEYFRAME';
const choice=options=>['COMFY_DYNAMICCOMBO_V3',{options}];
const option=(key,required)=>({key,inputs:{required}});
const assets={file:['STRING'],sha256:['STRING']};
const base={video:['VIDEO'],seed:['INT'],prompt:['STRING']};
const partner=(publisher,inputs,optional,expr)=>({...node('VIDEO',inputs,optional),api_node:true,python_module:'comfy_api_nodes.nodes_'+publisher,price_badge:{engine:'jsonata',expr}});
const info={
  RunwayAleph2KeyframeNode:{...node(timed,{image:['IMAGE'],timing:choice([option('Absolute time (seconds)',{seconds:['FLOAT']})])},{keyframes:[timed]}),python_module:'comfy_api_nodes.nodes_runway'},
  RunwayAleph2VideoToVideoNode:partner('runway',{...base,public_figure_threshold:[['low','auto']]},{keyframes:[timed]},
    '{"type":"usd","usd": 0.4004, "format":{"suffix":"/second"}}'),
  LtxApiVideoShotEdit:partner('ltxv',{...base,edit_strength:['FLOAT'],stills:choice(Array.from({length:10},(_,i)=>{
    const fields={};for(let n=1;n<=i+1;n++){fields['image_'+n]=['IMAGE'];fields['frame_'+n]=['INT'];}
    return option(String(i+1),fields);
  }))},{},'{"type":"range_usd","min_usd":0.1716,"max_usd":0.2431,"format":{"approximate":true,"suffix":"/second"}}'),
  ZuraPartnerClip:{...node('VIDEO',{...assets,start_frame:['INT'],frame_count:['INT'],include_audio:['BOOLEAN']}),output:['VIDEO','ZURA_PARTNER_SELECTION']},
  ZuraPartnerStill:node('IMAGE',{...assets,frame:['INT']}),
  ZuraPartnerDelivery:node('VIDEO',{video:['VIDEO'],mode:[['restore']]},{selection:['ZURA_PARTNER_SELECTION']}),
};
if(process.env.ZURA_TEST_SHARED_SCHEMA){
  const cloud=JSON.parse(readFileSync(process.env.ZURA_TEST_SHARED_SCHEMA,'utf8').replace(/^\uFEFF/,''));
  for(const key of Object.keys(info))if(cloud[key])info[key]=cloud[key];
}
const anchor=frame=>({frame,file:'C:/shots/'+frame+'.exr',preview_file:'C:/shots/'+frame+'.png',colour_space:'srgb_display'});
const keys=[anchor(84),anchor(20),anchor(38)];
const config={source:'C:/shots/test.mov',width:1280,height:720,sequenceFps:24,startFrame:20,frameCount:65,
  seed:0,prompt:'Add a red kite',anchors:keys,plateAction:'paint',platePartner:'aleph2'};
const probe=async(file,kind)=>({name:file.split('/').at(-1),width:1280,height:720,sha256:'a'.repeat(64),
  ...(kind==='video'?{frames:120,fps:24,hasAudio:true}:{})});
const run=await partnerPlatePlan(config,info,probe),g=run.graph;
assert.equal(g.source.inputs.start_frame,20);assert.equal(g.source.inputs.frame_count,65);
assert.equal(g.source.inputs.include_audio,false);assert.deepEqual(g.save.inputs.selection,['source',1]);
assert.equal(g.soundtrack,undefined);
const silent=await partnerPlatePlan(config,info,async(...args)=>({...await probe(...args),hasAudio:false}));
assert.deepEqual(silent.graph.save.inputs.selection,['source',1]);
assert.deepEqual(g.render.inputs.keyframes,['guide_2',0]);assert.deepEqual(g.guide_2.inputs.keyframes,['guide_1',0]);
assert.equal(g.guide_0.inputs['timing.seconds'],0);assert.equal(g.guide_1.inputs['timing.seconds'],.75);
assert.equal(g.guide_2.inputs['timing.seconds'],64/24);assert.equal(g.edit_2.inputs.file,'C:/shots/84.png');
assert.equal(g.render.inputs.seed,0);assert.match(run.price,/US\$1\.0845/);
const ltx=await partnerPlatePlan({...config,platePartner:'ltx_shot'},info,probe);
assert.equal(ltx.graph.render.inputs.stills,'3');
assert.equal(ltx.graph.render.inputs['stills.frame_3'],64);
assert.match(ltx.price,/to US\$/);
const many=Array.from({length:10},(_,i)=>anchor(20+i));
assert.match(partnerPlateValidation({...config,anchors:many}),/up to 5/);
assert.equal((await partnerPlatePlan({...config,anchors:many,platePartner:'ltx_shot'},info,probe)).graph.render.inputs.stills,'10');
assert.match(partnerPlateValidation({...config,anchors:[anchor(19)]}),/inside the trim/);
assert.match(partnerPlateValidation({...config,frameCount:47}),/2 to 30/);
assert.match(partnerPlateValidation({...config,anchors:[anchor(21),anchor(21)]}),/distinct/);
const changed=structuredClone(info);changed.RunwayAleph2VideoToVideoNode.price_badge.expr='different';
await assert.rejects(partnerPlatePlan(config,changed,probe),/pricing has changed/);
const local={...config,engine:'ltx',anchors:[anchor(20)],width:1280,height:768,sourceColour:'rec709_oetf'};
assert.equal(privateRipplePlan(local).anchors[0].file,'C:/shots/20.exr');
assert.equal(sharedRipplePlan(local,config).ripple.edit,'C:/shots/20.png');

const {document,window}=parseHTML('<html><head></head><body><main></main></body></html>');
const storage=memoryStorage();
Object.assign(globalThis,{document,window,localStorage:storage,location:new URL('http://localhost:8188/')});
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.options[0]?.value||'';},set(value){for(const o of this.options)o.toggleAttribute('selected',o.value===String(value));}});
for(const name of ['pause','load','play'])window.HTMLElement.prototype[name]=()=>{};
let send=false,submitted=[],duringReview,receipt,finished=false;
window.HTMLElement.prototype.showModal=function(){duringReview?.();this.returnValue=send?'send':'cancel';this.dispatchEvent(new window.Event('close'));};
const owner={studio:{host:{kind:'comfy'}},root:document.querySelector('main'),app:{},storage,mode:'paintout',
  api:{apiURL:p=>p,getRequestAuthHeaders:async()=>({Authorization:'Bearer test-only'}),async fetchApi(path,opts){
    assert.equal(path,'/prompt');const body=JSON.parse(opts.body);
    assert.equal(opts.skipStatusRetry,true);submitted.push(body.prompt);receipt=body.prompt_id;throw Error('dropped reply');
  }},
  async fetch(path,body){
    if(path==='/object_info')return info;
    if(path==='/zura/studio/partner/probe')return probe(body.file,body.kind);
    if(path==='/queue')return {queue_running:[[1,receipt]],queue_pending:[]};
    if(path==='/history/'+receipt&&finished)return {[receipt]:{status:{completed:true,status_str:'success'},outputs:{save:{images:[{filename:'result.mov',type:'output'}]}}}};
    return {};
  }};
const runner=new RippleWorkspace(owner);installRippleJobs(runner);runner.startPolling=()=>{};
const plate=owner.plate=new PlateWorkspace(owner);plate.action='paint';plate.runner=runner;
const primary=plate.primary={owner,api:owner.api,state:{source:config.source,startFrame:20,frameCount:65,anchors:keys,plateEngine:'ltx',seed:0,clipTrimConfirmed:true},
  sourceInfo:{width:1280,height:720,name:'test.mov'},fps:()=>24,$:()=>({value:config.prompt}),editor:{stage:'clean'},message(){},preview(){},busy:()=>false,render(){}};
plate.selectPartner('aleph2');assert.equal(plate.firstFrameOnly(),false);assert.equal(plate.config().anchors.length,3);
await submitPlatePartner(plate,plate.config());assert.equal(submitted.length,0);
send=true;duringReview=()=>{plate.revision++;};await submitPlatePartner(plate,plate.config());assert.equal(submitted.length,0);
duringReview=null;await submitPlatePartner(plate,plate.config());assert.equal(submitted.length,1);
assert.equal(runner.pendingSubmission.requestId,receipt);await runner.poll();assert.equal(runner.job.id,receipt);
finished=true;await runner.poll();assert.equal(runner.result.master.filename,'result.mov');assert.equal(submitted.length,1);
assert.equal(storage.getItem(runner.storageKey).includes('test-only'),false);
runner.dispose();
console.log('Aleph 2 and LTX Shot Edit retain exact trim-relative guides, review and recover once.');


// Standalone Relight keeps the local model and resolution intact. Both hosted
// models use all active lighting frames, even with Advanced collapsed.
owner.mode='ripple';finished=false;
const relight=owner.ripple=new RippleWorkspace(owner,{intent:'relight'});
installRippleJobs(relight);relight.startPolling=()=>{};
relight.closed=false;relight.page.hidden=false;
relight.setSource({path:config.source,kind:'video',name:'test.mov',width:1280,height:720,fps:24,frames:120});
Object.assign(relight.state,{startFrame:20,frameCount:65,scale:.5,returnSourceResolution:false,relightAdvanced:false,
  anchors:[...keys.map((key,i)=>({...key,id:'light-'+i})),{...anchor(19),id:'outside'},{...anchor(31),id:'disabled',enabled:false},{id:'draft',frame:26,file:''}]});
relight.$('prompt').value='A warm glow from the left';relight.render();
assert.equal(relight.state.engine,'h3');assert.equal(relight.$('render-target').hidden,false);
relight.$('render-cloud').click();
assert.equal(relight.partnerMode,'aleph2');assert.equal(relight.config().width,1280);
assert.equal(relight.config().anchors.length,3);
assert.equal(relight.$('size-summary').closest('details').hidden,true);
assert.match(relight.$('cloud-guides').textContent,/20, 38, 84/);
const choose=id=>{relight.$('render-method').value=id;relight.$('render-method').onchange();};
choose('shared');assert.equal(relight.config().engine,'ltx');assert.equal(relight.firstFrameOnly(),true);
assert.equal(relight.config().anchors.length,1);assert.equal(relight.config().width,640);
relight.$('render-local').click();assert.equal(relight.config().engine,'h3');assert.equal(relight.config().width,640);
relight.state.engine='ltx';relight.render();relight.$('render-cloud').click();choose('ltx_shot');
assert.equal(relight.firstFrameOnly(),false);assert.equal(relight.firstFrameHint.hidden,true);
assert.doesNotMatch(relight.timeline.help.textContent,/One visual reference/);
relight.addAnchor(40);assert.equal(relight.selected().frame,40);
assert.equal(relight.ltxReference().frame,40);assert.equal(relight.config().anchors.length,3);
const otherReceipt=storage.getItem('zura-ripple-workspace-v1');
let dialogText='';
duringReview=()=>{dialogText=relight.partnerDialog.textContent;relight.state.anchors.find(a=>a.frame===84).preview_file='another.png';};
await relight.generate();assert.equal(submitted.length,1);assert.match(dialogText,/84 → frame 64/);
duringReview=null;await relight.generate();assert.equal(submitted.length,2);
assert.equal(submitted[1].render.class_type,'LtxApiVideoShotEdit');
assert.equal(submitted[1].render.inputs.stills,'3');
assert.equal(storage.getItem('zura-ripple-workspace-v1'),otherReceipt);
assert.equal(JSON.parse(storage.getItem('zura-relight-workspace-v1')).pendingSubmission.requestId,receipt);
await relight.poll();finished=true;await relight.poll();assert.equal(relight.result.master.filename,'result.mov');
relight.$('render-local').click();assert.equal(relight.state.engine,'ltx');assert.equal(relight.firstFrameOnly(),true);
assert.equal(relight.config().returnSourceResolution,false);
relight.dispose();owner.mode='paintout';
console.log('Relight keeps the H3 and LTX drafts separate from timed hosted edits and Plate receipts.');

// Exercise the real Plate header selector and the controller it delegates to.
const {PaintoutWorkspace}=await import('../web/paintout_studio/studio_paintout.js');
window.requestAnimationFrame=()=>{};
window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{get:()=>()=>{}});
Object.assign(globalThis,{Event:window.Event,innerWidth:1300,innerHeight:850,ResizeObserver:class{observe(){}disconnect(){}}});
Object.assign(owner,{items:[],references:[],models:[],selectedImage:-1,rippleImage:{request:null},videoComposer:{syncWorkflow(){}},
  $:()=>({value:'',disabled:false}),ensureRippleWorkspace(){
    if(!this.runner){this.runner=new RippleWorkspace(this);installRippleJobs(this.runner);this.runner.startPolling=()=>{};}
    return this.runner;
  }});
Object.assign(owner.api,{addEventListener(){},removeEventListener(){}});
owner.root.id='genj-studio';owner.root.innerHTML='<div class="gs-workspace"></div>';
const editor=owner.paintout=new PaintoutWorkspace(owner,{paintoutOnly:true});editor.modelInfo={};
const studio=owner.plate=new PlateWorkspace(owner);studio.attach(editor);editor.page.hidden=false;
studio.action='paint';editor.state.plateAction='paint';editor.state.plateEngine='ltx';
Object.assign(editor.state,{source:config.source,startFrame:20,frameCount:65,clipTrimConfirmed:true,sourceColour:'rec709_oetf',anchors:keys});
editor.editor.frameChanged=async()=>{};editor.editor.ensureProject=async()=>{};editor.sourceInfo={kind:'video',path:config.source,width:1280,height:720,fps:24,frames:120};editor.selected=1;editor.playhead=20;editor.editor.stage='clean';
studio.checkVideoModels();studio.syncControls();
const panel=editor.sharedPlate;
assert.equal(panel.target.hidden,false);
panel.cloud.click();assert.equal(panel.menu.hidden,false);
panel.menu.value='aleph2';panel.menu.onchange();
assert.equal(studio.partnerActive(),'aleph2');assert.equal(studio.firstFrameOnly(),false);
assert.equal(studio.config().anchors.length,3);assert.equal(studio.surface.$('processing').hidden,true);
studio.surface.$('prompt').value='';studio.surface.$('prompt').oninput();assert.equal(studio.surface.$('run').disabled,true);
studio.surface.$('prompt').value='Add a red kite';studio.surface.$('prompt').oninput();assert.equal(studio.surface.$('run').disabled,false);
panel.menu.value='ltx_shot';panel.menu.onchange();assert.equal(studio.partnerActive(),'ltx_shot');
panel.menu.value='private';panel.menu.onchange();assert.equal(studio.privateActive(),true);assert.equal(studio.firstFrameOnly(),true);
let privateRequests=0;
owner.api.fetchApi=async(path,opts)=>{
  assert.ok(path.startsWith('/zura/studio/ripple/private/'));
  if(path.endsWith('/preflight')){
    const c=JSON.parse(opts.body).graph;
    assert.equal(c.plateAction,'paint');assert.equal(c.anchors[0].file,'C:/shots/20.exr');
    return {ok:true,json:async()=>({configured:true,private:true,endpoint:'https://dep-fixture.run.comfy.app',engine:'ltx',
      width:c.width,height:c.height,frames:c.frameCount,fps:c.sequenceFps,nodeCount:25,sharedMediaCount:1,sharedBytes:1234,fingerprint:'a'.repeat(64)})};
  }
  const id=path.split('/').at(-1);
  if(opts.method==='POST'){
    privateRequests++;const body=JSON.parse(opts.body);assert.equal(body.confirmSpend,true);assert.equal(body.confirmUpload,true);
    return {ok:true,json:async()=>({id,status:'preparing'})};
  }
  return {ok:true,json:async()=>({id,status:'succeeded',file:{images:[{filename:'master.mov',type:'output'},{filename:'preview.mp4',type:'output'}]}})};
};
editor.preview=()=>{};
await studio.generate();
assert.equal(privateRequests,1);assert.equal(owner.runner.job.backend,'ripple-private-v1');
await owner.runner.poll();assert.equal(editor.result.master.filename,'master.mov');assert.equal(editor.result.file.filename,'preview.mp4');
panel.local.click();assert.equal(studio.privateActive(),false);assert.equal(studio.partnerActive(),null);assert.equal(studio.sharedActive(),false);
owner.runner.dispose();
console.log('Plate Local, Shared, Private, Runway Aleph 2 and LTX Shot Edit selector passed.');
