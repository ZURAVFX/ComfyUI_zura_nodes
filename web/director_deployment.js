/** Shared timeline and private worker use separate local receipt stores.
 * Keep the chosen destination with the job, including during reconnects.
 */
const SHARED='director-shared-v1', PRIVATE='director-deployment-v2';
export const isSharedJob=job=>job?.backend===SHARED;
export const isDeploymentJob=job=>isSharedJob(job)||job?.backend===PRIVATE;
export const cueCount=clips=>clips.length+(clips.length===1?' cue':' cues');
export function sharedQuality(ui){
  const engine=ui.draft.engine;
  const selection=isSharedJob(ui.job)?ui.job.quality:ui.sharedQuality?.[engine];
  return {
    precision:selection?.precision==='high'?'high':'match',
    speed:engine==='h3'&&selection?.speed==='quality'?'quality':'match'
  };
}
export function qualityDescription(engine,quality){
  const high=quality.precision==='high';
  if(engine==='ltx')return (high?'BF16':'INT8')+' distilled transformer and text encoder';
  return (quality.speed==='quality'?'Turbo off · 20 steps':'Turbo · 8 steps')+' · '+(high?'FP16':'INT8')+' video VAE · INT8 transformer';
}
const snapshot=ui=>JSON.stringify({config:ui.config(),...(ui.sharedMode?{quality:sharedQuality(ui)}:{})});
const unchanged=(ui,key)=>!ui.closed&&ui.deploymentMode&&snapshot(ui)===key;
async function request(ui,shared,path,body){
  const url='/zura/studio/director/'+(shared?'shared':'cloud')+path;
  const endpoint=new URL(ui.api.apiURL?.(url)||url,location.href);
  if(endpoint.origin!==location.origin||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))
    throw Error('Open Studio on the local ComfyUI computer to check cloud workflows.');
  const r=await ui.api.fetchApi(url,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(shared&&path==='/preflight'?{timeoutMs:300000}:{}),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await r.json().catch(()=>null);
  if(!data||!r.ok)throw Object.assign(Error(data?.error?.message||data?.error||'The Director cloud service is unavailable. Check the running Zura version.'),{status:r.status});
  return data;
}

export async function checkDeployment(ui){
  const token=ui.deploymentCheck={};
  ui.deploymentStatus=null;
  try{
    const config=await request(ui,ui.sharedMode,'/config?engine='+encodeURIComponent(ui.draft.engine));
    if(token!==ui.deploymentCheck)return;
    ui.deploymentStatus={configured:config.configured===true,reason:config.reason};
  }catch(error){
    if(token!==ui.deploymentCheck)return;
    ui.deploymentStatus={configured:false,reason:error.message};
  }
  if(ui.deploymentMode&&!ui.closed){ui.renderReadiness();ui.owner?.sharedSetup?.sync();}
}

export function deploymentReadiness(ui){
  const status=ui.deploymentStatus;
  if(ui.sharedMode){
    if(!status)return {state:'unverified',reason:'Checking your shared Comfy Cloud connection…'};
    if(!status.configured)return {state:'missing',label:'Check cloud setup',
      reason:status.reason||'Run comfy cloud login on this computer, then check again.'};
    return {state:'ready',reason:'Comfy Cloud sign-in found. Select Review timeline to check the files and models for this shot. Each render uses Comfy Credits without a private worker.'};
  }
  if(!status)return {state:'unverified',reason:'Checking the local deployment connection…'};
  if(!status.configured)return {state:'missing',label:'Connect deployment',
    reason:status.reason||'Connect a Comfy deployment with the Director nodes and matching models.'};
  return {state:'unverified',label:'Review timeline',reason:'Check the graph, media and worker before uploading this shot.'};
}

function review(ui,config,report,shared,quality){
  const dialog=document.createElement('dialog');
  dialog.className='zh3-confirm zdir-deployment-review';
  dialog.setAttribute('aria-label',shared?'Shared timeline on Comfy Cloud':'Private worker on Comfy Cloud');
  const add=(tag,text)=>{
    const element=document.createElement(tag);
    element.textContent=text;dialog.append(element);return element;
  };
  const ready=report.configured===true;
  const missingTurbo=shared&&!ready&&config.engine==='h3'&&quality.speed==='match'&&
    /eight-step Ref2VA LoRA/i.test(report.reason||'');
  const engine=config.engine==='ltx'?'LTX 2.5':'MiniMax H3';
  add('strong',engine+(shared?' · Shared timeline':' · Private worker'));
  add('h2',ready?'Review cloud render':missingTurbo?'H3 Turbo needs an adapter':shared?'Check shared cloud setup':'Connect a private worker');
  add('p',config.frames+' frames at '+config.fps+' fps · '+cueCount(config.clips));
  if(shared&&ready){
    add('p',qualityDescription(config.engine,quality));
    if(quality.speed==='quality'||quality.precision==='high')
      add('p','Higher settings can take longer and use more credits.');
  }
  if(ready)add('p',config.prompt).className='zdir-review-prompt';
  const cues=add('ol','');
  for(const clip of [...config.clips].sort((a,b)=>a.startFrame-b.startFrame)){
    const item=document.createElement('li');
    const name=({image:'Still',prompt:'Direction',video:'Video',audio:'Sound'})[clip.kind]||'Cue';
    item.textContent=name+' · '+(clip.startFrame+1===clip.endFrame?'Frame '+clip.startFrame:'Frames '+clip.startFrame+'–'+(clip.endFrame-1));
    const detail=clip.text||clip.asset?.name||clip.asset?.filename;
    if(detail)item.textContent+=' · '+detail;
    cues.append(item);
  }
  cues.hidden=!config.clips.length;
  if(ready){
    const count=shared?report.sharedMediaCount:report.mediaCount, bytes=shared?report.sharedBytes:report.bytes;
    const destination=shared?'shared Comfy Cloud':'the configured private worker';
    const media=count?' and '+count+' media file'+(count===1?'':'s')+' ('+(bytes<1048576?Math.ceil(bytes/1024)+' KB':(bytes/1048576).toFixed(1)+' MB')+')':'';
    add('p','This sends your workflow'+(count?', prompt':' and prompt')+media+' to '+destination+'.'+
      (count?' Original files may be uploaded in full, even if you trimmed them.':''));
    add('small',shared?
      'This job uses Comfy Credits. No private worker or monthly storage fee. The final cost is unknown and cancelled jobs may still use credits.':
      'GPU time and model storage use Comfy Credits. Stopped workers still incur storage charges. The final cost is unknown and cancelled jobs may still use credits.');
  }else if(shared){
    if(missingTurbo)add('p','You can turn off Turbo and keep your cues. Running 20 steps instead of 8 takes longer and can use more credits. Review the shot again after switching.');
    add('p',report.reason||'Run comfy cloud login on this computer, then check again.');
    add('small','The shot stays on your timeline. No media was uploaded and no render was submitted.');
  }else{
    add('p',report.reason||'Connect a Comfy Build with the same Director nodes, models and codecs.');
    add('p','To render privately, configure a matching worker on the ComfyUI server and restart ComfyUI. Signing in alone won’t connect a worker.');
    add('small','This check sent no media and used no credits. A private deployment can incur storage charges even when stopped.');
    const link=add('a','Set up a Zura Director worker');
    link.href='https://github.com/ZURAVFX/ComfyUI_zura_nodes/blob/main/docs/DEPLOY_DIRECTOR.md';
    link.target='_blank';link.rel='noopener noreferrer';
  }
  const actions=add('div','');
  const buttons=ready?[['cancel','Cancel'],['send','Upload and spend credits']]:
    missingTurbo?[['close','Close'],['quality','Use 20 steps']]:[['close','Close'],['local','Use Local']];
  for(const [value,label] of buttons){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    if(value==='cancel'||value==='close')b.autofocus=true;
    b.onclick=()=>dialog.close(value);actions.append(b);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue);},{once:true});
    ui.root.append(dialog);dialog.showModal();
  });
}

export async function reviewDeployment(ui,buildGraph){
  if(ui.busy()||ui.reviewing||!ui.deploymentMode||ui.loadingModels)return;
  const shared=!!ui.sharedMode;
  ui.stopTimeline();ui.reviewing=true;
  try{
    ui.renderReadiness();
    const key=snapshot(ui);
    const {config,quality}=JSON.parse(key);
    if(!config.prompt?.trim())throw Error('Describe the shot before reviewing the full graph.');
    if(config.clips.some(c=>c.endFrame>config.frames))throw Error('One or more cues extend beyond the shot.');
    if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];
    // The local server validates the canonical graph and prepares the selected route.
    const graph=buildGraph(config);
    ui.message('Checking your timeline and media. No files have been uploaded.');
    const payload=shared?{graph,quality}:{graph};
    const report=await request(ui,shared,'/preflight',payload);
    if(!unchanged(ui,key)||ui.busy()){
      if(!ui.closed&&!ui.busy())ui.message('The shot changed. Review it again before uploading.');
      return;
    }
    if(report.engine!==config.engine||!Number.isInteger(report.nodeCount)||report.nodeCount!==Object.keys(graph).length||
       !Number.isSafeInteger(report.bytes)||report.bytes<0||!Number.isSafeInteger(report.mediaCount)||report.mediaCount<0||
       !/^[0-9a-f]{64}$/.test(report.fingerprint))throw Error('The timeline check returned an incomplete receipt.');
    if(shared&&report.configured===true&&(
      !Number.isSafeInteger(report.sharedNodeCount)||report.sharedNodeCount<1||
      !Number.isSafeInteger(report.sharedMediaCount)||report.sharedMediaCount<0||
      !Number.isSafeInteger(report.sharedBytes)||report.sharedBytes<0))
      throw Error('The shared workflow is missing its upload details. Check the running Zura version.');
    ui.message('');
    const choice=await review(ui,config,report,shared,quality);
    if(choice==='cancel'||choice==='close'||!choice)return;
    if(!unchanged(ui,key)||ui.busy()){
      if(!ui.closed&&!ui.busy())ui.message('The shot changed. Review it again before uploading.');
      return;
    }
    if(choice==='quality'&&shared&&!report.configured&&config.engine==='h3'){
      ui.sharedQuality.h3={...quality,speed:'quality'};
      ui.save();
      ui.message('Turbo is off. Review your timeline again to check the 20-step workflow.');
      return;
    }
    if(choice==='local'){ui.reviewing=false;return ui.useLocal();}
    if(choice!=='send'||report.configured!==true)return;
    const job={backend:shared?SHARED:PRIVATE,id:crypto.randomUUID(),started:Date.now(),config,...payload};
    ui.job=job;ui.resultView=false;
    if(ui.save()===false){ui.job=null;throw Error('Free browser storage to track this render before uploading.');}
    ui.submitting=true;ui.render();
    try{
      const receipt=await request(ui,shared,'/jobs/'+job.id,{...payload,fingerprint:report.fingerprint,confirmUpload:true,confirmSpend:true});
      if(receipt.id!==job.id)throw Error('Missing receipt');
      ui.message(receipt.message||'Cloud render requested.');
    }catch(error){
      if([400,401,403,422].includes(error.status)){ui.job=null;ui.message(error.message,true);}
      else ui.message('Checking for the original cloud request. Studio will not resubmit it.',true);
    }finally{
      ui.submitting=false;ui.save();ui.render();if(!ui.closed&&ui.job)ui.startPolling();
    }
  }catch(error){ui.message(error.message,true);}
  finally{
    ui.reviewing=false;
    if(!ui.closed){
      ui.renderReadiness();
      if(!ui.busy()&&ui.deploymentMode&&document.activeElement===document.body)
        ui.$('generate').focus?.({preventScroll:true});
    }
  }
}

export async function pollDeployment(ui){
  if(ui.polling||ui.submitting)return;
  const job=ui.job;
  ui.polling=true;
  try{
    const data=await request(ui,isSharedJob(job),'/jobs/'+encodeURIComponent(job.id));
    if(ui.job!==job||ui.closed)return;
    if(data.id!==job.id)throw Error('Missing receipt');
    if(['succeeded','canceled','failed'].includes(data.status)){
      if(data.status==='succeeded'&&(!data.file?.filename||data.file.type!=='output'))throw Error('No local output');
      ui.$('cancel').textContent='Cancel run';ui.$('cancel').title='';
      ui.job=null;ui.stopPolling();
      if(data.status==='succeeded'){
        const item={file:data.file,config:{...job.config,fullCloud:true,...(isSharedJob(job)?{sharedCloud:true,quality:job.quality}:{})},deploymentId:job.id};
        ui.items=[item,...ui.items].slice(0,16);ui.showResult(item);
      }
      ui.message(data.message||'Cloud job '+data.status+'.',data.status==='failed');
      ui.save();ui.render();return;
    }
    if(Number.isFinite(data.progress))ui.$('bar').value=Math.min(1,Math.max(0,data.progress))*100;
    else ui.$('bar').removeAttribute('value');
    job.canRecover=isSharedJob(job)&&data.canRecover===true;
    ui.$('cloud-recover').hidden=!job.canRecover;
    job.remoteRunning=isSharedJob(job)&&data.status==='running';
    ui.$('cancel').disabled=job.canRecover||data.status==='canceling';
    ui.$('cancel').textContent=job.remoteRunning?'Open Cloud queue':'Cancel run';
    ui.$('cancel').title=job.remoteRunning?'Open the Comfy Cloud queue to stop this running job.':'';
    ui.$('progress-title').textContent=({preparing:'Preparing media',queued:'Queued on Comfy Cloud',running:'Rendering full timeline',canceling:'Cancelling…'})[data.status]||'Checking the original request';
    ui.$('progress-detail').textContent=data.message||ui.elapsed();
    ui.$('cloud-tracking').hidden=data.status!=='unknown';
  }catch{
    if(ui.job===job){ui.$('cloud-tracking').hidden=false;ui.message('Cloud receipt unavailable. Check Comfy usage before retrying.',true);}
  }finally{ui.polling=false;}
}

export async function recoverSharedJob(ui){
  const job=ui.job,button=ui.$('cloud-recover');
  if(!isSharedJob(job)||!job.canRecover||button.disabled||ui.submitting)return;
  button.disabled=true;
  try{
    await request(ui,true,'/jobs/'+encodeURIComponent(job.id)+'/recover',{});
    if(ui.job!==job||ui.closed)return;
    job.canRecover=false;button.hidden=true;
    ui.message('Checking the original job. No new render will be submitted.');
    ui.startPolling();
  }catch{
    if(ui.job===job)ui.message('Could not recover this job yet. Check Comfy Cloud history before retrying.',true);
  }finally{button.disabled=false;}
}

export async function cancelDeployment(ui){
  const job=ui.job;
  if(!isDeploymentJob(job)||ui.submitting)return;
  if(isSharedJob(job)&&job.remoteRunning){
    ui.message('Stop this running shot in the Comfy Cloud queue. Closing Studio does not stop a render.');
    globalThis.open?.('https://cloud.comfy.org/','_blank','noopener,noreferrer');
    return;
  }
  if(!globalThis.confirm('Cancel this cloud render? Work already done may still use credits.'))return;
  try{
    await request(ui,isSharedJob(job),'/jobs/'+encodeURIComponent(job.id)+'/cancel',{});
    if(ui.job===job)ui.message('Cancellation requested. Waiting for confirmation.');
  }catch{ui.message('Cancellation was not confirmed. Check Comfy Cloud before resubmitting.',true);}
}
