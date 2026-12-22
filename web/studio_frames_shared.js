/** First & Last Frame submits a native SDR recipe to the shared Comfy queue.
 * Only reviewed jobs can upload. Missing responses are recovered by ID.
 */
import {endpointRecipe} from './video_recipe_catalog.js';
import {hasHDREndpoint} from './studio_ltx_hdr_endpoints.js';

const ROOT='/zura/studio/director/shared';
const KEY='zura-first-last-v1';
const BACKEND='frames-shared-v1';
export const isSharedFrameJob=job=>job?.backend===BACKEND;
export const sharedFrameHostOK=ui=>ui.studio?.host?.kind==='comfy'&&!ui.studio.aeSession&&
  ['127.0.0.1','localhost','[::1]'].includes(globalThis.location?.hostname)&&typeof ui.api?.fetchApi==='function';

async function request(ui,path,body){
  const url=ROOT+path;
  const endpoint=new URL(ui.api.apiURL?.(url)||url,location.href);
  if(!sharedFrameHostOK(ui)||endpoint.origin!==location.origin)throw Error('Open Studio on the computer running ComfyUI.');
  const res=await ui.api.fetchApi(url,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(path==='/preflight'?{timeoutMs:300000}:{}),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await res.json().catch(()=>null);
  if(!res.ok||!data)throw Object.assign(Error(data?.error?.message||data?.error||'Check the running Zura version and your shared Cloud connection.'),{status:res.status});
  return data;
}

export function sharedFramePlan(c){
  const cap=endpointRecipe(c.engine);
  if(cap.id!==c.engine||!['wan','ltx','h3'].includes(c.engine))throw Error('Choose a supported video model.');
  if(hasHDREndpoint(c)||c.hdrOutput!=='sdr'||c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr')
    throw Error('Use Local for EXR or HDR. Shared cloud requires SDR stills and output.');
  if(c.ae_frame_contract)throw Error('Use Local for After Effects frame ranges.');
  if(c.audioEnabled||c.audio)throw Error('Use Local for an audio reference or remove the reference before rendering.');
  if(c.fast||c.twoStage)throw Error('Use Local for Fast or Two-stage, or turn off those options.');
  if(c.engine==='wan'?c.wan_high_loras?.length||c.wan_low_loras?.length:c.custom_loras?.length)
    throw Error('Use Local for custom LoRAs or remove them from the selected model.');
  if(c.fps!=null&&c.fps!==cap.fps)throw Error('This recipe requires '+cap.fps+' fps.');
  if(!c.first?.file)throw Error('Add a first frame. A last frame is optional.');
  for(const asset of [c.first,...(c.last?[c.last]:[])]){
    if(asset.subfolder!=='zura_frames'||asset.file!=='zura_frames/'+asset.filename||
       (asset.type&&asset.type!=='input')||!/^[^/:\x5c\x00-\x1f\[\]]+\.(png|jpe?g|webp)$/i.test(asset.filename))
      throw Error('Re-add the stills as PNG, JPEG or WebP files from First & last frame.');
    if(![asset.width,asset.height].every(n=>Number.isSafeInteger(n)&&n>0))throw Error('Waiting for the still dimensions. If a file is missing, add it again.');
    if(asset.width>16384||asset.height>16384||asset.width*asset.height>64000000)
      throw Error('Choose stills up to 64 MP with each side at most 16,384 px.');
  }
  if(c.sizePreset==='source'&&!c.outputWidth)throw Error('Reading the first frame dimensions…');
  // Resolve models on the worker, independently of local model availability.
  const graph=cap.id==='h3'?cap.build(c,undefined,{shared:true}):cap.build(c);
  const summary=[(c.outputWidth||c.width)+' × '+(c.outputHeight||c.height),c.frames+' frames at '+cap.fps+' fps',
    c.steps+' steps',cap.generatesAudio?'Generated audio':'Silent video'].join(' · ');
  return {graph,summary};
}

export function sharedFrameStatus(ui){
  if(!sharedFrameHostOK(ui))return {state:'missing',label:'Open local ComfyUI',reason:'Open this shot on the computer running ComfyUI.'};
  const status=ui.sharedConnection;
  if(!status)return {state:'unverified',label:'Checking…',reason:'Checking shared Comfy Cloud sign-in…'};
  if(!status.configured)return {state:'missing',label:'Check cloud setup',reason:status.reason||'Run comfy cloud login on this computer, then recheck.'};
  try{
    const {summary}=ui.sharedPlan(ui.config());
    return {state:'ready',reason:summary+' · Comfy Credits per job. No private worker.'};
  }catch(e){return {state:'missing',label:'Check shot',reason:e.message};}
}

export async function checkSharedFrames(ui){
  if(!ui.sharedMode||!sharedFrameHostOK(ui)||ui.closed||ui.busy())return;
  const token=ui.sharedCheck={};
  ui.sharedConnection=null;ui.render();
  let data;
  try{data=await request(ui,'/config?engine='+encodeURIComponent(ui.recipe().id));}
  catch(e){data={configured:false,reason:e.message};}
  if(token!==ui.sharedCheck||ui.closed||!ui.sharedMode)return;
  ui.sharedConnection={configured:data.configured===true,reason:data.reason};
  ui.render();
}

export function bindSharedFrames(ui,{plan=sharedFramePlan,key=KEY,label='First & last frame'}={}){
  ui.sharedPlan=plan;ui.sharedStorageKey=key;ui.sharedLabel=label;
  ui.sharedMode=isSharedFrameJob(ui.job);
  ui.sharedStatus=()=>sharedFrameStatus(ui);
  ui.checkSharedConnection=()=>checkSharedFrames(ui);
  ui.$('shared').onclick=()=>{
    if(ui.busy()||ui.reviewing||ui.closed||!sharedFrameHostOK(ui))return;
    ui.creditMode=false;ui.creditSession=null;ui.frameCreditToken=null;
    ui.sharedMode=true;ui.message('');
    return ui.checkSharedConnection();
  };
  ui.$('recover').onclick=async()=>{
    const job=ui.job;
    if(!isSharedFrameJob(job)||!job.canRecover||ui.recovering||ui.submitting)return;
    ui.recovering=true;ui.$('recover').disabled=true;
    try{
      const data=await request(ui,'/jobs/'+encodeURIComponent(job.id)+'/recover',{});
      if(ui.job!==job||ui.closed)return;
      if(data.id!==job.id)throw Error('Check the original job in Comfy Cloud history.');
      job.canRecover=false;ui.receiptMissing=false;ui.render();ui.message('Recovering the original result. No new render was submitted.');
      ui.startPolling();
    }catch(e){if(ui.job===job)ui.message(e.message);}
    finally{ui.recovering=false;ui.$('recover').disabled=false;}
  };
}

export function bindSharedTracking(ui){
  ui.$('receipt').onclick=()=>{
    if(!isSharedFrameJob(ui.job)||!ui.receiptMissing||ui.submitting||ui.polling||ui.recovering)return;
    if(!globalThis.confirm('Clear local tracking only? The cloud job might still run and use credits. Check Comfy history before starting another render.'))return;
    ui.job=null;ui.receiptMissing=false;ui.stopPolling();ui.save();ui.render();
    ui.message('Tracking cleared. Check Comfy history before starting another render.');
    if(!ui.sharedConnection)void ui.checkSharedConnection();
  };
}

export function renderSharedFrames(ui,c,busy){
  const status=sharedFrameStatus(ui);
  const retry=ui.sharedConnection?.configured===false;
  ui.$('setup').textContent=status.reason;
  ui.$('refresh').hidden=true;ui.$('model-downloads').hidden=true;
  ui.$('prompt').required=false;
  ui.$('generate').textContent=busy?'Processing…':ui.reviewing?'Checking shot…':retry?'Recheck cloud':'Review render';
  ui.$('generate').disabled=busy||!!ui.reviewing||(!retry&&status.state!=='ready');
  ui.$('note').hidden=false;ui.$('note').textContent=status.reason;
  ui.$('fast-control').hidden=!c.fast;
  ui.$('two-stage-control').hidden=!c.twoStage;
  ui.$('audio-enabled').closest('label').hidden=!c.audioEnabled;
  ui.$('audio-slot').hidden=!c.audio;
  ui.$('audio-file-button').disabled=!c.audio;
  ui.$('output-control').hidden=c.hdrOutput==='sdr';
  ui.loras.root.hidden=c.engine==='wan'||!c.custom_loras?.length;
  ui.wanHighLoras.root.hidden=c.engine!=='wan'||!c.wan_high_loras?.length;
  ui.wanLowLoras.root.hidden=c.engine!=='wan'||!c.wan_low_loras?.length;
  if(isSharedFrameJob(ui.job)){
    ui.$('cancel').textContent=ui.job.remoteRunning?'Open Cloud queue':'Cancel run';
    ui.$('cancel').disabled=ui.submitting||!!ui.job.canRecover||!!ui.job.cancelPending;
  }
}

export function confirmShared(ui,c,plan,data){
  const doc=ui.page.ownerDocument,dialog=doc.createElement('dialog');
  dialog.className='zh3-confirm zf-shared-confirm';
  dialog.setAttribute('aria-label','Review shared '+ui.sharedLabel+' render');
  const add=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  add('strong',(plan.modelLabel||endpointRecipe(c.engine).label)+' · Shared Comfy Cloud');
  add('h2','Review cloud render');
  add('p',plan.summary+' · Seed '+c.seed);
  if(c.prompt)add('p',c.prompt).className='zf-shared-prompt';
  for(const line of plan.details||['First frame · '+c.first.filename,...(c.last?['Last frame · '+c.last.filename]:[])])add('p',line);
  const count=data.sharedMediaCount;
  const media=plan.mediaLabel||('full image'+(count===1?'':'s'));
  const size=data.sharedBytes<1048576?Math.ceil(data.sharedBytes/1024)+' KB':(data.sharedBytes/1048576).toFixed(1)+' MB';
  add('p','Upload the workflow'+(c.prompt?', prompt':'')+' and '+count+' '+media+' ('+size+') to shared Comfy Cloud. '+(plan.mediaNote||'Stills are scaled and centre-cropped to the selected ratio.'));
  add('small','This job uses Comfy Credits. The final cost is unknown. Cancelling may still use credits. No private worker or monthly storage fee. Results can vary with the same seed.');
  const actions=add('div','');
  for(const [value,name] of [['cancel','Cancel'],['send','Upload and spend credits']]){
    const button=doc.createElement('button');button.type='button';button.textContent=name;
    if(value==='cancel')button.autofocus=true;
    button.onclick=()=>dialog.close(value);actions.append(button);
  }
  return new Promise(resolve=>{
    ui.sharedDialog=dialog;
    dialog.addEventListener('close',()=>{ui.sharedDialog=null;dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
    ui.owner.root.append(dialog);dialog.showModal();
  });
}

export async function submitSharedFrames(ui){
  if(!ui.sharedMode||ui.closed||ui.busy()||ui.reviewing||!sharedFrameHostOK(ui))return;
  if(!ui.sharedConnection?.configured)return ui.checkSharedConnection();
  ui.reviewing=true;ui.message('Checking your shot and the shared model library. Nothing has been uploaded.');ui.render();
  try{
    const snapshot=JSON.stringify(ui.config());
    const current=()=>ui.sharedMode&&!ui.closed&&!ui.busy()&&(!ui.sharedAdmissionCurrent||ui.sharedAdmissionCurrent())&&snapshot===JSON.stringify(ui.config());
    const c={...JSON.parse(snapshot),sharedCloud:true,fps:ui.recipe().fps};
    if(c.random)c.seed=crypto.getRandomValues(new Uint32Array(1))[0];
    const plan=ui.sharedPlan(c),{graph}=plan;
    const data=await request(ui,'/preflight',{graph});
    if(!current())throw Error('The shot changed. Review it again before uploading.');
    if(data.configured!==true)throw Error(data.reason||'Check your shared Cloud sign-in and models.');
    if(data.engine!==c.engine||data.nodeCount!==Object.keys(graph).length||
       !Number.isSafeInteger(data.sharedNodeCount)||data.sharedNodeCount<1||
       data.sharedMediaCount!==(plan.mediaCount??new Set([c.first.file,...(c.last?[c.last.file]:[])]).size)||
       !Number.isSafeInteger(data.sharedBytes)||data.sharedBytes<1||!/^[0-9a-f]{64}$/.test(data.fingerprint))
      throw Error('The shared workflow returned incomplete upload details. Review the shot again.');
    ui.message('');
    if(!await confirmShared(ui,c,plan,data))return;
    if(!current())throw Error('The shot changed. Check it again before uploading.');
    if(ui.storage!==globalThis.localStorage)throw Error('Allow browser storage to track paid renders.');
    const saved=JSON.parse(ui.storage.getItem(ui.sharedStorageKey)||'{}');
    if(saved.job||saved.pendingSubmission)throw Error('Check your existing '+ui.sharedLabel+' job first.');
    const job={backend:BACKEND,id:crypto.randomUUID(),started:Date.now(),config:c};
    ui.job=job;ui.receiptMissing=false;
    try{if(!ui.save()||JSON.parse(ui.storage.getItem(ui.sharedStorageKey)||'{}').job?.id!==job.id)throw Error();}
    catch{ui.job=null;throw Error('Free browser storage to track this render before uploading.');}
    ui.submitting=true;ui.$('bar').removeAttribute('value');ui.$('progress-title').textContent='Submitting shared render';
    ui.$('progress-detail').textContent='Preparing your media…';ui.render();
    try{
      const receipt=await request(ui,'/jobs/'+job.id,{graph,fingerprint:data.fingerprint,confirmSpend:true,confirmUpload:true});
      if(receipt.id!==job.id)throw Error('Missing receipt');
      ui.message(receipt.message||'Shared render requested.');
    }catch(e){
      if([400,401,403,422].includes(e.status)){ui.job=null;ui.message(e.message);}
      else ui.message('Checking for the original shared job. Studio will not resubmit it.');
    }finally{
      ui.submitting=false;ui.save();ui.render();if(!ui.closed&&ui.job)ui.startPolling();
    }
  }catch(e){if(!ui.closed)ui.message(e.message);}
  finally{ui.reviewing=false;if(!ui.closed)ui.render();}
}

export async function pollSharedFrames(ui){
  const job=ui.job;
  if(!isSharedFrameJob(job)||ui.submitting||ui.polling||ui.recovering)return;
  ui.polling=true;
  try{
    const data=await request(ui,'/jobs/'+encodeURIComponent(job.id));
    if(ui.closed||ui.job!==job)return;
    if(data.id!==job.id)throw Error('Missing receipt');
    if(['succeeded','failed','canceled'].includes(data.status)){
      if(data.status==='succeeded'&&(!data.file?.filename||data.file.type!=='output'))throw Error('Missing output');
      ui.stopPolling();ui.receiptMissing=false;ui.job=null;
      if(data.status==='succeeded'){
        ui.items.unshift({file:data.file,config:job.config,sharedId:job.id});
        ui.items=ui.items.slice(0,12);ui.renderHistory();
      }
      ui.save();ui.render();ui.message(data.message||'Cloud job '+data.status+'.');
      if(!ui.sharedConnection)void ui.checkSharedConnection();
      return;
    }
    job.remoteRunning=data.status==='running';job.cancelPending=data.status==='canceling';
    job.canRecover=data.canRecover===true;
    ui.receiptMissing=data.status==='unknown';
    if(job.canRecover)ui.stopPolling();
    ui.render();
    if(Number.isFinite(data.progress))ui.$('bar').value=Math.max(0,Math.min(100,data.progress*100));
    else ui.$('bar').removeAttribute('value');
    ui.$('progress-title').textContent=({preparing:'Preparing media',running:'Rendering on shared Cloud',queued:'Queued on shared Cloud',canceling:'Cancelling…'})[data.status]||'Checking the original request';
    ui.$('progress-detail').textContent=data.message||ui.elapsed();ui.message('');
  }catch{
    if(!ui.closed&&ui.job===job){
      ui.receiptMissing=Date.now()-job.started>30000;ui.render();
      ui.message('Checking the original shared job. Check Comfy Cloud history before retrying.');
    }
  }finally{ui.polling=false;}
}

export async function cancelSharedFrames(ui){
  const job=ui.job;
  if(!isSharedFrameJob(job)||ui.submitting||job.canRecover)return;
  if(job.remoteRunning){
    globalThis.open?.('https://cloud.comfy.org/','_blank','noopener,noreferrer');
    ui.message('Stop this running shot in the Comfy Cloud queue. Closing Studio does not stop a render.');
    return;
  }
  if(!globalThis.confirm('Cancel the queued shared render? Work already done may still use credits.'))return;
  try{
    await request(ui,'/jobs/'+encodeURIComponent(job.id)+'/cancel',{});
    if(ui.job===job)ui.message('Cancellation requested. Waiting for confirmation.');
  }catch{if(ui.job===job)ui.message('Check the shared job in Comfy Cloud history before resubmitting.');}
}
