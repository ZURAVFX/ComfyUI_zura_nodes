import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {isSharedImageJob,SharedImage} from '../web/studio_shared_images.js';
import {buildImageGraph,imageResolutionPlan} from '../web/image_recipes.js';

globalThis.location=new URL('http://127.0.0.1:8188/');
const action='/zura/studio/image/shared';
function fixture(model='zimage',saved=null){
  const {document,window}=parseHTML('<html><body><main id="genj-studio"><button id="zc-generate">Generate image</button><p id="zc-image-action-hint"></p><div id="zc-progress"><button id="zc-cancel"></button><progress id="zc-bar"></progress><p id="zc-progress-title"></p><p id="zc-progress-detail"></p></div></main></body></html>');
  const root=document.querySelector('main');
  const controls={};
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
  const ui={$,root,job:saved,items:[],mode:'image',studio:{host:{kind:'comfy'}},models:[{id:model,ready:false}],
    api:{apiURL:path=>path,async fetchApi(path,opts){
      assert.ok(path.startsWith(action));assert.equal(opts.skipStatusRetry,true);
      const body=opts.body&&JSON.parse(opts.body);
      requests.push({path,body});
      const response=payload=>({ok:true,status:200,json:async()=>payload});
      if(path.endsWith('/config'))return response({configured:controls.auth!==false,reason:'Run comfy cloud login.'});
      if(path.endsWith('/preflight')){
        const n=Object.keys(body.graph).length;
        const size=imageResolutionPlan(config).output;
        const seed=body.graph.noise?.inputs.noise_seed??body.graph.sample.inputs.seed;
        return response({configured:true,model,engine:model,seed,nodeCount:n,sharedNodeCount:n,mediaCount:0,sharedMediaCount:0,bytes:0,sharedBytes:0,fingerprint:'b'.repeat(64),...size,...controls.invalid});
      }
      if(body?.confirmSpend){
        assert.equal(body.confirmUpload,true);
        assert.equal(ui.persisted.id,ui.job.id);
        assert.ok(path.endsWith(ui.job.id));
        if(controls.lost)throw Error('Network timeout');
      }
      return response({id:ui.job.id,status:controls.state||'queued',file:{filename:'result.png',subfolder:'images',type:'output'},canRecover:controls.state==='unknown'});
    }},
    config:()=>structuredClone(config),save(){this.persisted=structuredClone(this.job);return !controls.full;},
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
  for(const patch of [{loras:[{name:'mine'}]},{references:[{file:'x.png'}]},{edit_area:{enabled:true}},{studioDelivery:{output:'hdr'}},{operation:'edit'},{image_intent:'hdri'},{model:'flux3'}]){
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
assert.equal(fixture('flux3').cloud.target.hidden,true);
console.log('Shared image switches, exact graph review, stale consent, blocked controls and recovery passed.');
