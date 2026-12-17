/** Comfy Build jobs are distinct from hosted partner models.
 * Inspect locally, require explicit consent and persist the ID before submission.
 */
const root='/zura/studio/director/cloud';
export const isDeploymentJob=job=>job?.backend==='director-deployment-v2';
const unchanged=(ui,key)=>!ui.closed&&ui.deploymentMode&&JSON.stringify(ui.config())===key;
async function request(ui,path,body){
  const url=root+path;
  const endpoint=new URL(ui.api.apiURL?.(url)||url,location.href);
  if(endpoint.origin!==location.origin||!['127.0.0.1','localhost','[::1]'].includes(endpoint.hostname))
    throw Error('Open Studio on the local ComfyUI computer to manage deployments.');
  const r=await ui.api.fetchApi(url,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await r.json().catch(()=>null);
  if(!data||!r.ok)throw Object.assign(Error(data?.error?.message||data?.error||'The Director deployment service is unavailable. Check the running Zura version.'),{status:r.status});
  return data;
}

export async function checkDeployment(ui){
  const token=ui.deploymentCheck={};
  ui.deploymentStatus=null;
  try{
    const config=await request(ui,'/config?engine='+encodeURIComponent(ui.draft.engine));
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
  if(!status)return {state:'unverified',reason:'Checking the local deployment connection…'};
  if(!status.configured)return {state:'missing',label:'Connect deployment',
    reason:status.reason||'Connect a Comfy deployment with the Director nodes and matching models.'};
  return {state:'unverified',label:'Review timeline',reason:'Check the graph, media and worker before uploading this shot.'};
}

function review(ui,config,report){
  const dialog=document.createElement('dialog');
  dialog.className='zh3-confirm zdir-deployment-review';
  dialog.setAttribute('aria-label','Full timeline on Comfy Cloud');
  const add=(tag,text)=>{
    const element=document.createElement(tag);
    element.textContent=text;dialog.append(element);return element;
  };
  const ready=report.configured===true;
  add('strong',(config.engine==='ltx'?'LTX 2.5':'MiniMax H3')+' · Full timeline');
  add('h2',ready?'Review cloud render':'Connect a cloud deployment');
  add('p',config.frames+' frames at '+config.fps+' fps · '+config.clips.length+' cues · '+report.nodeCount+' nodes');
  const cues=add('ol','');
  for(const clip of [...config.clips].sort((a,b)=>a.startFrame-b.startFrame)){
    const item=document.createElement('li');
    const name=({image:'Still',prompt:'Direction',video:'Video',audio:'Sound'})[clip.kind]||'Cue';
    item.textContent=name+' · '+(clip.startFrame+1===clip.endFrame?'Frame '+clip.startFrame:'Frames '+clip.startFrame+'–'+(clip.endFrame-1));
    cues.append(item);
  }
  cues.hidden=!config.clips.length;
  if(ready){
    add('p','This sends your graph, prompt and '+report.mediaCount+' media files ('+(report.bytes/1048576).toFixed(1)+' MB) to the configured Comfy deployment.');
    add('small','GPU time and model storage use Comfy Credits. There is no guaranteed total. Cancelling may still incur charges.');
  }else{
    add('p',report.reason||'Connect a Comfy Build with the same Director nodes, models and codecs.');
    add('p','This graph passed the local checks. The worker must have the same models and nodes to keep every cue.');
    add('small','No media has left this computer. Local rendering needs the matching models and extensions.');
    const link=add('a','Comfy deployment guide');
    link.href='https://docs.comfy.org/development/serverless/overview';
    link.target='_blank';link.rel='noopener noreferrer';
  }
  const actions=add('div','');
  for(const [value,label] of ready?[['cancel','Cancel'],['send','Upload and spend credits']]:[['close','Close'],['local','Use Local']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>dialog.close(value);actions.append(b);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue);},{once:true});
    ui.root.append(dialog);dialog.showModal();
  });
}

export async function reviewDeployment(ui,buildGraph){
  if(ui.busy()||ui.reviewing||!ui.deploymentMode||ui.loadingModels)return;
  ui.stopTimeline();ui.reviewing=true;
  const key=JSON.stringify(ui.config());
  try{
    const config=JSON.parse(key);
    if(!config.prompt?.trim())throw Error('Describe the shot before reviewing the full graph.');
    if(config.clips.some(c=>c.endFrame>config.frames))throw Error('One or more cues extend beyond the shot.');
    if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];
    // Use the worker recipe's canonical model names and node contract. Local
    // model directories and installed extensions describe a different machine.
    // Server preflight still verifies this graph against the worker inventory.
    const graph=buildGraph(config);
    ui.message('Checking the timeline and source media locally…');
    const report=await request(ui,'/preflight',{graph});
    if(!unchanged(ui,key)||ui.busy())return;
    if(report.engine!==config.engine||!Number.isInteger(report.nodeCount)||report.nodeCount!==Object.keys(graph).length||
       !Number.isSafeInteger(report.bytes)||report.bytes<0||!Number.isSafeInteger(report.mediaCount)||report.mediaCount<0||
       !/^[0-9a-f]{64}$/.test(report.fingerprint))throw Error('The timeline check returned an incomplete receipt.');
    ui.message('');
    const choice=await review(ui,config,report);
    if(!unchanged(ui,key)||ui.busy())return;
    if(choice==='local'){ui.reviewing=false;return ui.useLocal();}
    if(choice!=='send'||report.configured!==true)return;
    const job={backend:'director-deployment-v2',id:crypto.randomUUID(),started:Date.now(),config,graph};
    ui.job=job;ui.resultView=false;
    if(ui.save()===false){ui.job=null;throw Error('Free browser storage to track this render before uploading.');}
    ui.submitting=true;ui.render();
    try{
      const receipt=await request(ui,'/jobs/'+job.id,{graph,fingerprint:report.fingerprint,confirmUpload:true,confirmSpend:true});
      if(receipt.id!==job.id)throw Error('Missing receipt');
      ui.message(receipt.message||'Cloud render requested.');
    }catch(error){
      if([400,401,403,422].includes(error.status)){ui.job=null;ui.message(error.message,true);}
      else ui.message('Checking for the original cloud request. Studio will not resubmit it.',true);
    }finally{
      ui.submitting=false;ui.save();ui.render();if(!ui.closed&&ui.job)ui.startPolling();
    }
  }catch(error){ui.message(error.message,true);}
  finally{ui.reviewing=false;}
}

export async function pollDeployment(ui){
  if(ui.polling||ui.submitting)return;
  const job=ui.job;
  ui.polling=true;
  try{
    const data=await request(ui,'/jobs/'+encodeURIComponent(job.id));
    if(ui.job!==job||ui.closed)return;
    if(data.id!==job.id)throw Error('Missing receipt');
    if(['succeeded','canceled','failed'].includes(data.status)){
      if(data.status==='succeeded'&&(!data.file?.filename||data.file.type!=='output'))throw Error('No local output');
      ui.job=null;ui.stopPolling();
      if(data.status==='succeeded'){
        const item={file:data.file,config:{...job.config,fullCloud:true},deploymentId:job.id};
        ui.items=[item,...ui.items].slice(0,16);ui.showResult(item);
      }
      ui.message(data.message||'Cloud job '+data.status+'.',data.status==='failed');
      ui.save();ui.render();return;
    }
    ui.$('bar').removeAttribute('value');
    ui.$('progress-title').textContent=({preparing:'Preparing media',queued:'Queued on Comfy Cloud',running:'Rendering full timeline',canceling:'Cancelling…'})[data.status]||'Checking the original request';
    ui.$('progress-detail').textContent=data.message||ui.elapsed();
    ui.$('cloud-tracking').hidden=data.status!=='unknown';
  }catch{
    if(ui.job===job){ui.$('cloud-tracking').hidden=false;ui.message('Cloud receipt unavailable. Check Comfy usage before retrying.',true);}
  }finally{ui.polling=false;}
}

export async function cancelDeployment(ui){
  const job=ui.job;
  if(!isDeploymentJob(job)||ui.submitting||!globalThis.confirm('Cancel this deployment job? GPU time already used may still be billed.'))return;
  try{
    await request(ui,'/jobs/'+encodeURIComponent(job.id)+'/cancel',{});
    if(ui.job===job)ui.message('Cancellation requested. Waiting for confirmation.');
  }catch{ui.message('Cancellation was not confirmed. Check the deployment before resubmitting.',true);}
}
