import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {matchesFrameEdit} from '../web/studio_image_handoff_contract.js';
import {isSharedImageJob,SharedImage} from '../web/studio_shared_images.js';
import {buildImageGraph,imageResolutionPlan} from '../web/image_recipes.js';
import {HDRIBuilder} from '../web/studio_hdri.js';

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
      if(path.endsWith('/models'))return response({configured:controls.auth!==false,models:controls.models||[model],qwenPanoramaAdapter:controls.pano,reason:'Run comfy cloud login.'});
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

{
  const {ui,cloud,config,requests,controls,root}=fixture('klein9bbf16');
  Object.assign(config,{image_intent:'hdri',width:1024,height:512});
  controls.models=['klein9bbf16','qwen21edit'];controls.pano=true;
  const option={checked:false};
  ui.hdri=Object.assign(Object.create(HDRIBuilder.prototype),{
    owner:ui,source:()=>null,editor:{snapshot:()=>'{}'},$:()=>option,
    composeForGeneration:async c=>({...c,operation:'edit',references:[{file:'layout.png',width:1024,height:512}]})
  });
  cloud.select(true);await settle();
  assert.match(cloud.reason(),/Qwen Image 2.1 and enable Pano360/);
  config.model='qwen21edit';
  assert.equal(cloud.reason(),'');
  assert.equal((await cloud.graph()).custom_image_lora_1,undefined);
  option.checked=true;
  const graph=await cloud.graph();
  assert.match(graph.custom_image_lora_1.inputs.lora_name,/pano360_qwen21_edit_v1/);
  assert.equal(graph.custom_image_lora_1.inputs.strength_model,1);
  const prepared=await ui.hdri.prepareConfig(ui.config());
  const dialog=cloud.review(prepared,imageResolutionPlan(prepared),{sharedMediaCount:1,sharedBytes:123});
  assert.match(root.querySelector('dialog').textContent,/Pano360 adapter · Strength 1/);
  root.querySelector('dialog').close('cancel');assert.equal(await dialog,false);
  controls.pano=false;await cloud.check();
  await assert.rejects(cloud.graph(),/Pano360 is unavailable/);
  option.checked=false;
  assert.equal((await cloud.graph()).custom_image_lora_1,undefined);
  assert.equal(requests.filter(r=>r.body).length,0);
  cloud.select(false);
  option.checked=true;
  assert.deepEqual((await ui.hdri.prepareConfig(ui.config())).loras,[],'Cloud adapter never leaks into Local');
  ui.hdri.checkModels=async()=>{};
  ui.hdri.adapter='flux-2-klein-9B-360-erp-outpaint-lora_V1.safetensors';
  config.model='klein9bbf16';
  option.checked=false;
  const ordinary=buildImageGraph(await ui.hdri.prepareConfig(ui.config()));
  assert.equal(ordinary.wrap_sample,undefined);
  option.checked=true;
  const local=await ui.hdri.prepareConfig(ui.config());
  const repaired=buildImageGraph(local);
  assert.deepEqual(repaired.sample,ordinary.sample,'First pass stays untouched');
  assert.equal(repaired.wrap_sample.class_type,'SamplerCustomAdvanced');
  assert.deepEqual(repaired.wrap_sample.inputs.latent_image,['wrap_reference',2]);
  assert.deepEqual(repaired.wrap_reference.inputs['images.image0'],['wrap_guide',0]);
  assert.deepEqual(repaired.save.inputs.images,['wrap_result',0]);
  assert.throws(()=>buildImageGraph({...local,image_intent:'standard'}),/Local Klein panorama/);
  // Use labelled columns to exercise the actual graph's rotation, patch and
  // feather coordinates. A real sampler is unnecessary for a geometry test.
  const width=local.width,half=width/2,original=Array.from({length:width},(_,i)=>i);
  const cache=new Map([['delivery_size',original],['wrap_decode',original.map(n=>n+width)]]);
  function read([key]){
    if(cache.has(key))return cache.get(key);
    const {class_type:type,inputs:i}=repaired[key];
    let row;
    if(type==='ImageCrop')row=read(i.image).slice(i.x,i.x+i.width);
    else if(type==='EmptyImage')row=Array(i.width).fill(i.color);
    else if(type==='SolidMask')row=Array(i.width).fill(i.value);
    else if(type==='FeatherMask'){
      row=read(i.mask).slice();
      for(let x=0;x<i.left;x++)row[x]*=(x+1)/i.left;
      for(let x=0;x<i.right;x++)row[row.length-x-1]*=(x+1)/i.right;
    }else if(type==='ImageCompositeMasked'){
      row=read(i.destination).slice();
      const mask=i.mask&&read(i.mask);
      read(i.source).forEach((v,x)=>{
        const weight=mask?mask[x]:1;
        row[i.x+x]=row[i.x+x]*(1-weight)+v*weight;
      });
    }else assert.fail('Unexpected node '+type);
    cache.set(key,row);return row;
  }
  const guide=read(['wrap_guide']),band=repaired.wrap_green.inputs.width/2;
  for(let x=0;x<width;x++)assert.equal(guide[x],x>=half-band&&x<half+band?0x00ff00:(x+half)%width);
  const output=read(repaired.save.inputs.images),patch=repaired.wrap_head.inputs.width;
  assert.deepEqual(output.slice(patch,-patch),original.slice(patch,-patch));
  assert.deepEqual(output.slice(0,band),original.slice(half,half+band).map(x=>x+width));
  assert.deepEqual(output.slice(-band),original.slice(half-band,half).map(x=>x+width));
  assert.ok(output[patch-1]>patch-1&&output[patch-1]<output[band]);
  cloud.active=true;cloud.status={configured:true,models:['klein9bbf16'],panoramaAdapter:true};
  assert.equal((await cloud.graph()).wrap_sample,undefined,'A Local repair selection cannot trigger a second Cloud pass');
}

{
  const {ui,root}=fixture('qwen21edit');
  const id=crypto.randomUUID(),original={filename:'result.png',subfolder:'zura_images/shared/'+id,type:'output'};
  const corrected={filename:'wrap_001122334455.png',subfolder:'ZURA STUDIO/hdri',type:'output'};
  const item={sharedCloud:true,sharedJobId:id,image_intent:'hdri',width:2048,height:1024,file:original};
  let calls=0;
  Object.assign(ui,{imageIntent:'hdri',selectedImage:0,items:[item],fetch:async(path,body)=>{
    calls++;assert.equal(path,'/zura/studio/hdri/finish-wrap');assert.deepEqual(body,{id});
    return {id,file:corrected,width:2048,height:1024};
  }});
  const button=root.ownerDocument.createElement('button');
  const h=Object.assign(Object.create(HDRIBuilder.prototype),{
    owner:ui,state:{},serial:0,finishButton:button,$:()=>button,save(){},sync(){},syncGenerate(){},
    editor:{snapshot:()=> '{"stickers":[]}'}
  });
  await h.finishWrap();
  assert.deepEqual(h.source().file,corrected);
  assert.deepEqual(item.file,original,'Original master retained');
  assert.equal(h.state.scene.sourceKey,JSON.stringify(h.source()),'Keep current scene with the corrected background');
  await h.finishWrap();assert.deepEqual(h.source().file,original);
  await h.finishWrap();assert.deepEqual(h.source().file,corrected);
  assert.equal(calls,1,'Reusing a correction is free and local');
  const changed={...item,hdri_use_wrap:false,hdri_wrap_file:null};
  ui.items=[changed];ui.fetch=async()=>{ui.items=[item];return {id,file:corrected,width:2048,height:1024};};
  await h.finishWrap();assert.equal(changed.hdri_wrap_file,null,'Ignore stale corrections after switching images');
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
