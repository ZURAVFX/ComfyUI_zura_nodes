import assert from 'node:assert/strict';
import {SharedPlate,sharedPlatePlan,isSharedPlateJob} from '../web/studio_shared_plate.js';

const config={
  mode:'targeted',source:'Z:/shot.mov',sourceColour:'srgb_display',sequenceFps:24,frameCount:6,startFrame:2,
  mask:'Z:/private-mask.png',maskProject:'a'.repeat(16),maskRevision:1,anchors:[
    {frame:5,file:'Z:/guide.png',layers:[{private:'local'}]},
    {frame:3,file:'Z:/unused.png',enabled:false}
  ],width:128,height:64,seed:42,outputMode:'SDR video',prompt:'Remove the lamp'
};
const graph=sharedPlatePlan(config);
assert.equal(graph.project,config.maskProject);
assert.equal(graph.mask,'');
assert.equal(graph.stock,false);
assert.equal(graph.anchors.length,1);
assert.ok(!JSON.stringify(graph).includes('private'));
assert.equal(sharedPlatePlan({...config,mode:'full'},true).stock,false);
assert.deepEqual(sharedPlatePlan({...config,mode:'full'}).anchors,[]);
assert.throws(()=>sharedPlatePlan({...config,custom_loras:['custom']}),/Local/);
assert.throws(()=>sharedPlatePlan({...config,colourPipeline:'sdr_hdr'}),/Local/);
assert.throws(()=>sharedPlatePlan({...config,ae_frame_contract:'ae'}),/Local/);

globalThis.location=new URL('http://127.0.0.1:8188/');
const log=[],controls={};
let allow=false,changed=false,saved=true,delivery=null;
const w={
  studio:{host:{kind:'comfy'}},page:{hidden:false},job:null,items:[],config:()=>config,plate:{usesVideoRunner:()=>false},
  editor:{stage:'render'},busy(){return !!this.job||this.submitting;},render(){},message(s){this.status=s;},
  $(id){return controls[id]??={removeAttribute(){}};},save(){return saved;},
  startPolling(){this.pollStarted=true;},stopPolling(){this.pollStarted=false;},preview(kind){this.previewKind=kind;},
  api:{fetchApi:async(path,opts)=>{
    const body=opts.body&&JSON.parse(opts.body);log.push({path,body});
    if(path.endsWith('/preflight'))return {ok:true,json:async()=>({
      configured:true,mode:'targeted',width:128,height:64,seed:42,fps:24,frames:6,padded:9,sharedMediaCount:3,sharedBytes:2000,
      adapter:'ltx23-obscura_remova.safetensors',fingerprint:'f'.repeat(64)
    })};
    assert.ok(path.includes('/plate/shared/jobs/'));
    assert.ok(w.job,'Save a receipt before submission');
    if(body)throw Error('Submission response lost');
    return {ok:true,json:async()=>({id:w.job.id,...delivery})};
  }}
};
const controller=Object.assign(Object.create(SharedPlate.prototype),{
  active:true,w,surface:{sync(){}},stock:()=>true,review:async()=>{
    if(changed)config.prompt='New prompt';
    return allow;
  }
});
await controller.generate();
assert.equal(log.length,1,'Cancel before charge');
allow=true;changed=true;await controller.generate();
assert.match(w.status,/changed/);
assert.equal(log.length,2,'Reject edits after review');
changed=false;saved=false;await controller.generate();
assert.match(w.status,/storage/);assert.equal(w.job,null);
saved=true;await controller.generate();
assert.equal(log.length,5);
assert.equal(log.at(-1).body.confirmSpend,true);
assert.equal(log.at(-1).body.confirmUpload,true);
assert.equal(log.at(-1).body.graph.stock,true);
assert.ok(isSharedPlateJob(w.job)&&w.job.uncertain&&w.pollStarted);
delivery={status:'unknown',canRecover:true};
await controller.poll();
assert.ok(w.job.canRecover&&!w.pollStarted);
const file=filename=>({filename,type:'output',subfolder:'paintout/test'});
delivery={status:'succeeded',file:{images:[file('paintout_SDR_ProRes4444.mov'),file('motion_preview.mp4')],
  zura_exports:[{role:'mask',file:file('mask.mov')}]}};
await controller.poll();
assert.equal(w.job,null);assert.equal(w.items.length,1);assert.equal(w.previewKind,'result');
assert.equal(w.result.master.filename,'paintout_SDR_ProRes4444.mov');
assert.equal(w.result.preview.filename,'motion_preview.mp4');
assert.equal(w.result.exports[0].role,'mask');
assert.equal(log.filter(x=>x.body?.confirmSpend).length,1,'Polling never resubmits');
console.log('Plate Cloud review, changed media settings, uncertain receipt and result restoration passed.');
