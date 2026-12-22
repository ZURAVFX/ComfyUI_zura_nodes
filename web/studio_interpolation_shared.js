import {reviewPartnerGraph,savePartnerReceipt} from './studio_partner_queue.js';

const sharedPass=job=>['normals','depth'].includes(job?.config?.sharedPass);
export const sharedUtilityJob=job=>job?.config?.sharedInterpolation===true||sharedPass(job);

async function request(ui,path,body){
  const passes=ui.job?sharedPass(ui.job):!!ui.sharedPass;
  const url=(passes?'/zura/studio/director/shared':'/zura/studio/interpolation/shared')+path;
  const endpoint=new URL(ui.api.apiURL?.(url)||url,location.href);
  if(!['localhost','127.0.0.1','[::1]'].includes(location.hostname)||endpoint.origin!==location.origin)
    throw Error('Open Studio in the local ComfyUI window.');
  const response=await ui.api.fetchApi(url,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await response.json().catch(()=>null);
  if(!data||!response.ok)throw Object.assign(Error(data?.error||'Check the shared cloud connection.'),{status:response.status});
  return data;
}

export const checkSharedUtility=ui=>request(ui,'/config');

export async function submitSharedUtility(ui,plan,current){
  if(ui.busy()||ui.reviewing)return;
  ui.reviewing=true;ui.render();
  try{
    const {graph,config}=plan;
    const data=await request(ui,'/preflight',{graph});
    if(!current())return;
    if(!data.configured||!data.fingerprint)throw Error(data.reason||'Check your shared cloud connection.');
    if(config.sharedPass){
      const model=config.sharedPass==='depth'?'Depth Anything V3 Large':'NormalCrafter';
      if(data.engine!=='switchlight'||data.models?.length!==1||data.models[0]!==model||data.sharedMediaCount!==1||
         !Number.isSafeInteger(data.sharedBytes)||data.sharedBytes<=0||!/^[0-9a-f]{64}$/.test(data.fingerprint))
        throw Error('Check the shared pass recipe and the selected media before rendering.');
      plan={...plan,media:plan.media+' Upload size '+(data.sharedBytes/1048576).toFixed(1)+' MB.'};
    }else if(data.width!==config.sourceWidth||data.height!==config.sourceHeight||data.frames!==config.frameCount*config.multiplier)
      throw Error('Source timing or dimensions changed. Reload the clip.');
    if(!await reviewPartnerGraph(ui,plan)||!current())return;
    const id=crypto.randomUUID(),started=Date.now();
    savePartnerReceipt(ui,ui.storageKey,{requestId:id,started,config});
    ui.job={id,started,config};ui.pendingSubmission=null;
    if(!ui.save()){ui.job=null;throw Error('Free storage before submitting a shared render.');}
    ui.submitting=true;ui.setProgress({title:'Preparing selected frames'});ui.render();
    try{
      const receipt=await request(ui,'/jobs/'+id,{graph,fingerprint:data.fingerprint,confirmUpload:true,confirmSpend:true});
      if(receipt.id!==id)throw Error('Missing receipt');
    }catch(error){
      if([400,401,403,422].includes(error.status)){ui.job=null;ui.clearProgress();ui.message(error.message);}
      else ui.message('Checking the original request. Studio will not resubmit it.');
    }finally{
      ui.submitting=false;ui.save();if(!ui.disposed&&ui.job)ui.startPolling();
    }
  }catch(error){ui.message(error.message);}
  finally{ui.reviewing=false;ui.render();}
}

export async function pollSharedUtility(ui){
  if(ui.polling||ui.submitting||ui.disposed)return;
  const job=ui.job;ui.polling=true;
  try{
    const data=await request(ui,'/jobs/'+encodeURIComponent(job.id));
    if(ui.disposed||ui.job!==job)return;
    if(data.id!==job.id)throw Error('Missing receipt');
    ui.receiptMissing=false;
    if(['succeeded','failed','canceled'].includes(data.status)){
      if(data.status==='succeeded'){
        if(!data.file?.filename||data.file.type!=='output')throw Error('Missing output');
        const pass=job.config.sharedPass;
        ui.result=pass?{config:job.config,[pass]:data.file,passFiles:{[pass]:data.file}}:
          {config:job.config,file:data.file,preview:data.file.preview||data.file};
        ui.showView(pass||'preview');
      }
      ui.job=null;ui.stopPolling();ui.clearProgress();ui.message(data.message||'Cloud job '+data.status+'.');
    }else{
      job.remoteRunning=data.status==='running';job.cancelPending=data.status==='canceling';
      job.canRecover=data.canRecover===true;
      if(job.canRecover)ui.stopPolling();
      ui.setProgress({title:'Shared cloud · '+data.status,detail:data.message,value:Number.isFinite(data.progress)?100*data.progress:null});
    }
    ui.save();ui.render();
  }catch{
    if(ui.job===job){
      ui.message('Checking the original job. Studio will not resubmit it.');
      if(Date.now()-job.started>30000){ui.receiptMissing=true;ui.render();}
    }
  }finally{ui.polling=false;}
}

export async function updateSharedUtility(ui,recover=false){
  const job=ui.job;
  if(!sharedUtilityJob(job)||ui.submitting)return;
  if(!recover&&job.remoteRunning){
    globalThis.open('https://cloud.comfy.org/','_blank','noopener,noreferrer');
    ui.message('Stop this running job in the Comfy Cloud queue. Credits may still be used.');
    return;
  }
  if(!recover&&!globalThis.confirm('Cancel this queued job? Work already done may still use credits.'))return;
  try{
    await request(ui,'/jobs/'+encodeURIComponent(job.id)+(recover?'/recover':'/cancel'),{});
    if(ui.job!==job)return;
    job.canRecover=false;ui.receiptMissing=false;ui.startPolling();ui.render();
  }catch(error){ui.message(error.message);}
}
