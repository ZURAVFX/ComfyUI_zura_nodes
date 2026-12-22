/** Shared LTX Ripple. The server compiles a fixed recipe and strips the audio locally. */
import {confirmShared} from './studio_frames_shared.js';
import {reviewPartnerGraph} from './studio_partner_queue.js';
import {captureResultExports} from './studio_result_exports.js';
import {RIPPLE_PROMPT} from './paintout_studio/ripple_recipes.js';
import {rippleStudioValidation} from './studio_ripple_recipes.js';

const BACKEND='ripple-shared-v1';
const PRIVATE='ripple-private-v1';
export const isPrivateRippleJob=job=>job?.backend===PRIVATE;
export const isSharedRippleJob=job=>job?.backend===BACKEND||isPrivateRippleJob(job);
export const rippleCloudHost=ui=>ui.owner?.studio?.host?.kind==='comfy'&&!ui.owner.studio.aeSession&&
  ['127.0.0.1','localhost','[::1]'].includes(globalThis.location?.hostname)&&typeof ui.api?.fetchApi==='function';

async function request(ui,path,body){
  const privateJob=ui.job?isPrivateRippleJob(ui.job):ui.privateMode;
  const url=(privateJob?'/zura/studio/ripple/private':'/zura/studio/director/shared')+path;
  if(!rippleCloudHost(ui)||new URL(ui.api.apiURL(url),location.href).origin!==location.origin)
    throw Error('Open Studio on the computer running ComfyUI.');
  const res=await ui.api.fetchApi(url,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(path==='/preflight'?{timeoutMs:300000}:{}),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data)throw Object.assign(Error(data?.error?.message||data?.error||'Check the shared Comfy Cloud connection.'),{status:res.status});
  return data;
}

export function sharedRipplePlan(c,source){
  if(c.engine!=='ltx'||c.plateH3Fill)throw Error('Choose LTX 2.5 for Cloud. H3 Ripple needs the local WepeNerd extension.');
  if(c.processingView||c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr')throw Error('Use an SDR source and SDR output for Cloud.');
  const invalid=rippleStudioValidation(c);if(invalid)throw Error(invalid);
  const edit=c.anchors.find(a=>a.enabled!==false);
  const colour=c.sourceColour&&c.sourceColour!=='auto'?c.sourceColour:c.detectedSourceColour||'rec709_oetf';
  const s={source:c.source,edit:edit.preview_file||edit.file,start:c.startFrame,count:c.frameCount,fps:c.sequenceFps,width:c.width,height:c.height,
    sourceWidth:source?.width,sourceHeight:source?.height,restore:c.returnSourceResolution!==false,
    sourceColour:colour,editColour:(edit.preview_file?edit.preview_colour_space:edit.colour_space)||'srgb_display',prompt:RIPPLE_PROMPT+'\n'+String(c.prompt||'').trim(),
    seed:c.seed??42,strength:Number(c.rippleStrength??1.35),intent:c.intent==='relight'?'relight':c.plateAction||'edit'};
  if(![s.sourceWidth,s.sourceHeight].every(v=>Number.isInteger(v)&&v>0&&v%2===0))throw Error('Choose a video with even dimensions for Cloud.');
  return {ripple:s};
}

export function selectSharedRipple(ui,enabled){
  if(ui.busy()||enabled&&(!rippleCloudHost(ui)||ui.state.engine!=='ltx'))return;
  ui.sharedMode=enabled;
  ui.message(enabled?'Review a silent guide and Comfy Credits before uploading. Original audio stays on this computer.':'');
  if(enabled)ui.setAvailability?.(null);
  else void ui.checkModels?.();
  ui.render();
}

export function privateRipplePlan(c){
  const error=rippleStudioValidation(c);if(error)throw Error(error);
  if(c.processingView||c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr'||!['paint','replace'].includes(c.plateAction))
    throw Error('Choose an SDR source and SDR output for a private plate.');
  const masked=!!c.plateH3Fill,reference=masked&&c.plateH3Reference||null;
  const project=masked&&c.maskProject&&Number.isInteger(c.maskRevision)?c.maskProject:null;
  if(masked&&reference&&(!Number.isInteger(c.plateH3ReferenceFrame)||c.plateH3ReferenceFrame<c.startFrame||c.plateH3ReferenceFrame>=c.startFrame+c.frameCount))
    throw Error('Choose a full-size edited reference inside the trim.');
  const anchors=c.anchors.filter(a=>a.enabled!==false).map(a=>({file:a.file,frame:Number(a.frame),colour_space:a.colour_space||'srgb_display'}));
  return {engine:c.engine,source:c.source,startFrame:c.startFrame,frameCount:c.frameCount,sequenceFps:c.sequenceFps,width:c.width,height:c.height,
    anchors:masked?[]:anchors,prompt:c.prompt||'',seed:c.seed??42,sourceColour:c.sourceColour||'auto',plateAction:c.plateAction,
    rippleStrength:Number(c.rippleStrength??(c.engine==='ltx'?1.35:1)),plateH3Fill:masked,plateH3Reference:reference,
    plateH3ReferenceFrame:reference?c.plateH3ReferenceFrame:null,plateH3LockSurface:masked&&c.plateAction==='paint'&&!!c.plateH3LockSurface,
    mask:masked&&!project?c.mask||null:null,maskProject:project,maskRevision:project?c.maskRevision:null};
}

export async function submitSharedRipple(ui,c){
  const privateJob=!!ui.privateMode;
  if(ui.job||ui.pendingSubmission||ui.submitting||!privateJob&&!ui.sharedMode)return;
  const graph=privateJob?privateRipplePlan(c):sharedRipplePlan(c,ui.source);
  const s=graph.ripple||{intent:c.plateAction,sourceWidth:ui.source?.width,sourceHeight:ui.source?.height};
  const snapshot=JSON.stringify(ui.config()),revision=ui.owner.plate?.revision,opened=ui.owner.paintout?.openRequest;
  const current=()=>(privateJob?ui.privateMode:ui.sharedMode)&&!ui.rippleDisposed&&(s.intent==='paint'||s.intent==='replace'?ui.owner.plate?.active()&&!ui.owner.plate.inline&&revision===ui.owner.plate.revision&&opened===ui.owner.paintout?.openRequest:!ui.closed)
    &&snapshot===JSON.stringify(ui.config())&&ui.source?.width===s.sourceWidth&&ui.source?.height===s.sourceHeight;
  if(!current())throw Error('Open the original workspace before reviewing this clip.');
  ui.submitting=true;ui.message('Preparing the guide locally. Nothing has been uploaded.');
  ui.setProgress({title:'Checking Cloud and the selected clip',detail:'Preparing a silent guide on this computer'});ui.render();
  try{
    const data=await request(ui,'/preflight',{graph});
    if(!current())throw Error('The clip changed. Review it again before uploading.');
    if(data.configured!==true)throw Error(data.reason||'Check your shared Comfy Cloud sign-in.');
    if(data.engine!==c.engine||!Number.isSafeInteger(data.sharedBytes)||data.sharedBytes<1||
      !Number.isSafeInteger(data.sharedMediaCount)||data.sharedMediaCount<1||!/^[0-9a-f]{64}$/.test(data.fingerprint))
      throw Error('Incomplete upload details. Review this clip again.');
    const name=path=>path.replaceAll('\\','/').split('/').pop();
    const range=name(c.source)+' · Frames '+c.startFrame+' to '+(c.startFrame+c.frameCount-1)+' at '+c.sequenceFps+' fps';
    if(privateJob){
      if(data.private!==true||![data.width,data.height].every(v=>Number.isInteger(v)&&v>0)||!/^https:\/\/dep-[a-z0-9-]+\.run\.comfy\.app$/.test(data.endpoint)||
        !Number.isInteger(data.nodeCount)||data.nodeCount<1||data.frames!==c.frameCount||data.fps!==c.sequenceFps)
        throw Error('Check the private worker and reviewed timing.');
      const guides=graph.plateH3Fill?'Source and mask'+(graph.plateH3Reference?' with reference at '+graph.plateH3ReferenceFrame:''):
        'Edited frames '+graph.anchors.map(a=>a.frame).join(', ');
      if(!await reviewPartnerGraph(ui,{title:'Private worker · '+(c.engine==='h3'?'MiniMax H3':'LTX Ripple'),
        summary:range+' · '+guides+' · '+data.width+' × '+data.height+' processing · Seed '+c.seed+' · '+c.prompt,
        media:'Send the workflow, prompt and '+data.sharedMediaCount+' prepared inputs ('+(data.sharedBytes/1048576).toFixed(1)+' MB) to '+data.endpoint+'. Original audio and final compositing stay local.',
        price:'Private GPU and storage charges apply. Storage can still use credits while the worker is idle.'}))return;
    }else{
      if(data.nodeCount!==1||data.sharedMediaCount!==1||!Number.isSafeInteger(data.sharedNodeCount)||data.sharedNodeCount<1)
        throw Error('Incomplete guide details. Review this clip again.');
      ui.sharedLabel=c.intent==='relight'?'Relight':'Ripple';
      if(!await confirmShared(ui,s,{modelLabel:'LTX 2.5 Ripple',summary:range,mediaLabel:'silent guide',
        details:['Edited first frame · '+name(s.edit),'Processing '+s.width+' × '+s.height+' · Output '+(s.restore?s.sourceWidth+' × '+s.sourceHeight:s.width+' × '+s.height)],
        mediaNote:'The guide contains the edited frame and selected footage. Original audio stays on this computer.'},data))return;
    }
    if(!current())throw Error('The clip changed. Review it again before uploading.');
    if(ui.storage!==globalThis.localStorage)throw Error('Allow browser storage to track paid renders.');
    const old=JSON.parse(ui.storage.getItem(ui.storageKey)||'{}');
    if(old.job||old.pendingSubmission)throw Error('Check the previous video job before starting another.');
    const job={backend:privateJob?PRIVATE:BACKEND,id:crypto.randomUUID(),started:Date.now(),config:{...c,sharedCloud:!privateJob,privateWorker:privateJob}};
    ui.job=job;
    try{if(!ui.save()||JSON.parse(ui.storage.getItem(ui.storageKey)||'{}').job?.id!==job.id)throw Error();}
    catch{ui.job=null;throw Error('Free browser storage to track this render before uploading.');}
    ui.setProgress({title:'Submitting Cloud render',detail:'Checking the reviewed guide'});
    try{
      const receipt=await request(ui,'/jobs/'+job.id,{graph,fingerprint:data.fingerprint,confirmSpend:true,confirmUpload:true});
      if(receipt.id!==job.id)throw Error('Missing receipt');
      ui.message(receipt.message||'Cloud render requested.');
    }catch(error){
      if([400,401,403,422].includes(error.status)){ui.job=null;throw error;}
      ui.message('Checking the original request. Studio will not resubmit it.');
    }
  }finally{
    ui.submitting=false;
    if(!ui.job)ui.clearProgress();
    else{ui.save();ui.startPolling();}
    ui.render();
  }
}

export async function pollSharedRipple(ui){
  const job=ui.job;if(!isSharedRippleJob(job)||ui.submitting||ui.polling||ui.recovering)return;
  ui.polling=true;
  try{
    const data=await request(ui,'/jobs/'+encodeURIComponent(job.id));
    if(ui.rippleDisposed||ui.job!==job)return;
    if(data.id!==job.id)throw Error('Missing receipt');
    if(['succeeded','failed','canceled'].includes(data.status)){
      const files=isPrivateRippleJob(job)?data.file?.images:null;
      const master=isPrivateRippleJob(job)?files?.find(f=>/\.mov$/i.test(f.filename)):data.file;
      const playback=files?.find(f=>/\.mp4$/i.test(f.filename))||master;
      if(data.status==='succeeded'&&(!master?.filename||master.type!=='output'))throw Error('Missing result');
      ui.stopPolling();ui.job=null;ui.clearProgress();
      if(data.status==='succeeded')ui.setResult({file:playback,master,config:job.config,sharedId:job.id,...(files?{exports:captureResultExports(data.file)}:{})});
      else{ui.save();ui.render();}
      ui.message(data.message||'Cloud job '+data.status+'.');return;
    }
    job.remoteRunning=!isPrivateRippleJob(job)&&data.status==='running';job.canRecover=data.canRecover===true;
    job.receiptMissing=data.status==='unknown'&&!job.canRecover;
    if(job.canRecover)ui.stopPolling();
    ui.setProgress({title:({preparing:'Preparing media',running:'Rendering on Cloud',queued:'Queued on Cloud',canceling:'Cancelling…'})[data.status]||'Checking original Cloud job',
      detail:data.message||'Waiting for the original result',value:Number.isFinite(data.progress)?data.progress*100:null});
    ui.render();
  }catch(error){
    if(ui.job!==job||ui.rippleDisposed)return;
    if(error.status===404&&Date.now()-job.started>30000)job.receiptMissing=true;
    ui.message('Checking the original job. Check Comfy Cloud history before retrying.');ui.render();
  }finally{ui.polling=false;}
}

export function rippleCancelLabel(job){
  return job?.canRecover?'Retry recovery':job?.receiptMissing?'Stop tracking':job?.remoteRunning?'Open Cloud queue':'Cancel run';
}

export async function cancelSharedRipple(ui){
  const job=ui.job;if(!isSharedRippleJob(job)||ui.submitting||ui.recovering)return;
  if(job.remoteRunning){globalThis.open?.('https://cloud.comfy.org/','_blank','noopener,noreferrer');return;}
  const url='/jobs/'+encodeURIComponent(job.id);
  if(job.receiptMissing&&!job.canRecover){
    if(!globalThis.confirm('Check Comfy Cloud history first. Forget this receipt only if you have accounted for the original render. This will not cancel it or refund any credits. Forget this receipt?'))return;
    if(ui.job!==job)return;
    ui.stopPolling();ui.job=null;ui.clearProgress();ui.save();ui.render();return;
  }
  try{
    if(job.canRecover){
      ui.recovering=true;
      const data=await request(ui,url+'/recover',{});
      if(ui.job!==job||data.id!==job.id)throw Error('Missing receipt');
      job.canRecover=false;ui.startPolling();return;
    }
    if(!globalThis.confirm('Cancel this queued render? Work already done may still use credits.'))return;
    await request(ui,url+'/cancel',{});
    if(ui.job===job)ui.message('Cancellation requested. Waiting for confirmation.');
  }catch{if(ui.job===job)ui.message('Check your original job in Comfy Cloud history before retrying.');}
  finally{ui.recovering=false;ui.render();}
}
