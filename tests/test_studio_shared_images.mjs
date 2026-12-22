import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {matchesFrameEdit} from '../web/studio_image_handoff_contract.js';
import {isSharedImageJob,SharedImage} from '../web/studio_shared_images.js';
import {buildImageGraph,imageResolutionPlan} from '../web/image_recipes.js';

globalThis.location=new URL('http://127.0.0.1:8188/');
const action='/zura/studio/image/shared';
function fixture(model='zimage',saved=null){
  const {document,window}=parseHTML('<html><body><main id="genj-studio"><button id="zc-generate">Generate image</button><p id="zc-image-action-hint"></p><div id="zc-progress"><button id="zc-cancel"></button><progress id="zc-bar"></progress><p id="zc-progress-title"></p><p id="zc-progress-detail"></p></div></main></body></html>');
  const root=document.querySelector('main');
  const controls={};
  const storage=globalThis.localStorage={getItem:()=>JSON.stringify({job:ui.persisted})};
  const $=name=>root.querySelector('#zc-'+name);
  const original=document.createElement.bind(document);
  document.createElement=tag=>{
    const el=original(tag);
    if(tag==='dialog'){
      el.showModal=()=>el.setAttribute('open','');
      el.close=value=>{el.returnValue=value;el.dispatchEvent(new window.Event('close'));};
    }
    return el;
  };
  const config={model,operation:'create',prompt:'A luminous window. <img src=x>',seed:42,shape:'custom',width:800,height:544,random:false,loras:[],references:[],studioDelivery:{output:'sdr'}};
  const requests=[];
  const ui={$,root,storage,job:saved,items:[],mode:'image',studio:{host:{kind:'comfy'}},models:[{id:model,ready:false}],
    api:{apiURL:path=>path,async fetchApi(path,opts){
      assert.ok(path.startsWith(action));assert.equal(opts.skipStatusRetry,true);
      const body=opts.body&&JSON.parse(opts.body);
      requests.push({path,body});
      const response=payload=>({ok:true,status:200,json:async()=>payload});
      if(path.endsWith('/models'))return response({configured:controls.auth!==false,models:controls.models||[model],reason:'Run comfy cloud login.'});
      if(path.endsWith('/preflight')){
        const n=Object.keys(body.graph).length;
        const size=imageResolutionPlan(config).output;
        const count=Object.values(body.graph).filter(n=>n.class_type==='LoadImage').length;
        const layer=body.graph.save_layer?{layered:true,sourceWidth:config.references[0].width,sourceHeight:config.references[0].height}:{};
        const seed=body.graph.noise?.inputs.noise_seed??body.graph.sample.inputs.seed;
        return response({configured:true,model,engine:model,seed,nodeCount:n,sharedNodeCount:n,mediaCount:count,sharedMediaCount:count,bytes:count*1024,sharedBytes:count*2048,...layer,fingerprint:'b'.repeat(64),...size,...controls.invalid});
      }
      if(body?.confirmSpend){
        assert.equal(body.confirmUpload,true);
        assert.equal(ui.persisted.id,ui.job.id);
        assert.ok(path.endsWith(ui.job.id));
        if(controls.lost)throw Error('Network timeout');
      }
      return response({id:ui.job.id,status:controls.state||'queued',file:{filename:'result.png',subfolder:'images',type:'output'},canRecover:controls.state==='unknown'});
    }},
    config:()=>structuredClone(config),save(){if(controls.full)return false;this.persisted=structuredClone(this.job);return true;},
    message(message){this.note=message;},stopPolling(){this.tracking=false;},startPolling(){this.tracking=true;},
    activateImageResult(i){assert.equal(i,0);this.save();this.render();},
    render(){const working=!!this.job||!!this.submitting;if(this.sharedImage.sync(config,working))this.sharedImage.controls(config,working,'');}
  };
  const cloud=ui.sharedImage=new SharedImage(ui);
  ui.render();
  return {ui,cloud,$,config,requests,controls,root};
}

for(const model of ['zimage','flux2bf16']){
  const {ui,cloud,$,config,requests,controls,root}=fixture(model);
  assert.equal(cloud.active,false);assert.equal(cloud.target.hidden,false);
  assert.equal(requests.length,0);
  controls.auth=false;
  cloud.select(true);await settle();
  assert.equal(cloud.active,true);assert.equal(cloud.status.configured,false);
  assert.match($('generate').textContent,/Recheck/);
  controls.auth=true;await cloud.generate();
  assert.equal(cloud.status.configured,true);
  assert.equal(requests.filter(x=>x.body).length,0,'Checking sign-in never submits a job');
  assert.equal($('generate').disabled,false,'The local weights are not required');
  assert.deepEqual(cloud.graph(),buildImageGraph(config));
  for(const patch of [{loras:[{name:'mine'}]},{references:Array(5).fill({file:'x.png'})},{edit_area:{enabled:true}},{studioDelivery:{output:'hdr'}},{operation:'edit'},{image_intent:'hdri'},{model:'flux3'}]){
    assert.ok(cloud.reason({...config,...patch}));
  }
  controls.invalid={mediaCount:1};
  await cloud.generate();assert.match(ui.note,/did not match/);controls.invalid=null;
  const cancel=cloud.generate();await settle();
  assert.ok(!root.querySelector('dialog img'));assert.match(cloud.dialog.textContent,/Seed 42/);
  cloud.dialog.close('cancel');await cancel;
  const changed=cloud.generate();await settle();config.prompt='Another shot';cloud.dialog.close('send');await changed;
  assert.match(ui.note,/changed/);
  controls.full=true;
  const noStore=cloud.generate();await settle();cloud.dialog.close('send');await noStore;
  assert.match(ui.note,/storage/);assert.equal(ui.job,null);
  assert.equal(requests.filter(r=>r.path.includes('/jobs/')).length,0);
  controls.full=false;controls.lost=true;config.random=true;
  const submit=cloud.generate();await settle();
  const expected=requests.at(-1).body.graph;
  cloud.dialog.close('send');await submit;
  assert.ok(isSharedImageJob(ui.job));assert.deepEqual(cloud.graph(),expected);
  assert.equal(requests.filter(x=>x.body?.confirmSpend).length,1);
  await cloud.generate();assert.equal(requests.filter(x=>x.body?.confirmSpend).length,1);
  const resumed=fixture(model,ui.persisted);
  assert.equal(resumed.cloud.active,true);
  resumed.controls.state='unknown';await resumed.cloud.poll();
  assert.equal(resumed.cloud.recovery.hidden,false);
  resumed.controls.state='running';await resumed.cloud.recover();await settle();
  assert.equal(resumed.requests.filter(x=>x.path.endsWith('/recover')).length,1);
  assert.equal(resumed.$('cancel').textContent,'Open Cloud queue');
  resumed.controls.state='succeeded';await resumed.cloud.poll();
  await settle();
  assert.equal(resumed.ui.job,null);assert.equal(resumed.ui.items.length,1);
  assert.equal(resumed.cloud.status.configured,true);
  assert.equal(resumed.$('generate').disabled,false);
  assert.equal(resumed.ui.items[0].sharedJobId,ui.job.id);
  assert.equal(resumed.requests.filter(x=>x.body?.confirmSpend).length,0);
}
assert.equal(fixture('chatgpt').cloud.target.hidden,true);
{
  const {cloud,controls,config,$,requests}=fixture('flux3');
  controls.models=['zimage','flux2bf16'];
  cloud.select(true);await settle();
  assert.equal($('generate').disabled,true);
  assert.match(cloud.reason(),/Klein/);
  assert.equal(config.model,'flux3');
  assert.equal(requests.length,1);
}
{
  const {cloud,controls,config,$,requests,ui}=fixture('qwen2511');
  Object.assign(config,{operation:'edit',shape:'auto',image_layer_base:{width:801,height:543,layers:[]},
    references:[{file:'main.png',name:'Source.jpg',width:801,height:543},{file:'ref.png',name:'<img src=x>',width:800,height:544}],
    retain_layer_context:true});
  ui.config=()=>{const c=structuredClone(config);c.image_layer_base.id=crypto.randomUUID();return c;};
  let attempts=0;
  ui.imageLayers={async preflight(c){c.image_layer_base.source_sha256='a'.repeat(64);},
    async accept(c,file){if(!attempts++)throw Error('Disk full');return {...c,file,image_layers:{layers:[file]}};}};
  ui.render();cloud.select(true);await settle();
  assert.match($('generate').textContent,/Review edit/);
  const stale=cloud.generate();await settle();
  assert.match(cloud.dialog.textContent,/2 images/);assert.match(cloud.dialog.textContent,/Source.jpg/);
  assert.equal(cloud.dialog.querySelector('img'),null);
  config.references.reverse();cloud.dialog.close('send');await stale;
  assert.equal(requests.filter(x=>x.body?.confirmSpend).length,0);
  config.references.reverse();
  const submit=cloud.generate();await settle();cloud.dialog.close('send');await submit;
  assert.equal(requests.filter(x=>x.body?.confirmSpend).length,1);
  assert.ok(requests.at(-1).body.graph.save_layer);
  controls.state='succeeded';await cloud.poll();
  assert.equal(ui.job.uncertain,true);assert.match(ui.job.message,/local composition/);
  await cloud.recover();await settle();
  assert.equal(ui.items[0].image_layers.layers.length,1);
  assert.equal(requests.filter(x=>x.body?.confirmSpend).length,1);
}
{
  const {cloud,config,ui}=fixture('ph3edit');
  Object.assign(config,{image_intent:'hdri',width:1024,height:512,shape:'custom',processingResolution:'manual',deliveryResolution:'custom'});
  ui.hdri={editor:{snapshot:()=>'{"yaw":0}'},source:()=>null,serial:1,async prepareConfig(c){
    c.operation='edit';c.references=[{name:'Panorama layout.png',file:'guide.png',width:1024,height:512}];return c;
  }};
  ui.render();cloud.select(true);await settle();
  const review=cloud.generate();await settle();
  assert.match(cloud.dialog.textContent,/Panorama layout/);assert.match(cloud.dialog.textContent,/HDR lighting/);
  ui.hdri.serial++;cloud.dialog.close('send');await review;
  assert.equal(ui.job,null);assert.match(ui.note,/changed/);
}
console.log('Shared image switches, exact graph review, stale consent, blocked controls and recovery passed.');


for(const action of ['paint','remove','replace']){
  const {cloud,config,ui,controls,requests}=fixture('qwen2511');
  const anchor={id:'anchor',frame:23,layers:[{id:'earlier',opacity:1}]};
  const primary={},request={id:'handoff',width:801,height:543,anchor,frameInput:'zura_images/ripple/source.png',
    workspace:{platePrimary:primary,state:{engine:'ltx'},selected:()=>anchor,source:{path:'private-source.mov',width:801,height:543}}};
  ui.plate={primary,action,inline:{}};
  ui.rippleImage={request,current:r=>r===request};
  ui.references=[{file:request.frameInput,width:801,height:543}];
  ui.imageArea={async prepare(){},async layerMask(){return 'data:image/png;base64,masked';}};
  Object.assign(config,{operation:'edit',shape:'auto',references:ui.references,ripple_guide:request.id,
    deliveryResolution:'original',retain_layer_context:true,edit_area:{enabled:true,source_key:request.frameInput,
      mask:{file:'mask.png',filename:'mask.png'},feather:17,context:64,guide:{file:'painted.png'}}});
  ui.render();cloud.select(true);await settle();
  assert.equal(cloud.reason(),'');
  const stale=cloud.generate();await settle();
  assert.match(cloud.dialog.textContent,/Frame 23/);
  assert.match(cloud.dialog.textContent,/17 px feather/);
  assert.match(cloud.dialog.textContent,/full frame/);
  const graph=requests.at(-1).body.graph;
  assert.equal(graph.reference_1.inputs.image,'painted.png');
  assert.equal(graph.output_size.inputs.width,801);
  assert.ok(!JSON.stringify(graph).includes('mask.png'));
  assert.ok(!JSON.stringify(graph).includes('private-source.mov'));
  anchor.layers[0].opacity=.5;cloud.dialog.close('send');await stale;
  assert.equal(requests.filter(x=>x.body?.confirmSpend).length,0);
  const run=cloud.generate();await settle();cloud.dialog.close('send');await run;
  controls.state='succeeded';await cloud.poll();
  assert.equal(ui.items[0].edit_area.mask.filename,'mask.png');
  assert.ok(matchesFrameEdit(ui,request,ui.items[0]));
  anchor.plateEditLayerId='another';
  assert.equal(matchesFrameEdit(ui,request,ui.items[0]),false);
  anchor.plateEditLayerId=null;
  request.workspace.source.path='different.mov';
  assert.equal(matchesFrameEdit(ui,request,ui.items[0]),false);
  config.ripple_guide=null;ui.rippleImage.request=null;ui.render();
  assert.equal(cloud.active,false,'Frame settings must not switch the main editor to Cloud');
}
console.log('Add, Remove and Replace full-frame review, local masking, stale shot/layer checks passed.');
