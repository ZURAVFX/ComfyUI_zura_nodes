import {rememberStudioGraph,studioGraphScope} from './studio_graph_view.js';
import {prepareAEFrameGraph} from './studio_ae_frame_contract.js';
const sending=new WeakSet();
const missingSince=new WeakMap();
// Direct Comfy prompts carry an opaque per-submission token in extra_data.
// Comfy stores that data at index 3 in queue entries and history.prompt.
export async function findOwnedSubmission(fetch, requestId, {onMissing}={}) {
  const match=item=>Array.isArray(item)&&typeof item[1]==='string'&&item[3]?.zura_studio_request===requestId?item[1]:null;
  const inQueue=async()=>{
    const queue=await fetch('/queue');
    if(!Array.isArray(queue?.queue_running)||!Array.isArray(queue?.queue_pending))throw Error('ComfyUI queue is unavailable.');
    return [...queue.queue_running,...queue.queue_pending].map(match).filter(Boolean);
  };
  const found=await inQueue();
  const queued=[...new Set(found)];
  if(queued.length>1)return null;
  if(queued.length===1)return queued[0];
  const history=await fetch('/history?max_items=100');
  if(!history||typeof history!=='object'||Array.isArray(history))throw Error('ComfyUI history is unavailable.');
  for(const [id,entry] of Object.entries(history))if(match(entry?.prompt)===id)found.push(id);
  // A request can move from submission to the queue while history is read.
  found.push(...await inQueue());
  const unique=[...new Set(found)];
  if(!unique.length)onMissing?.();
  return unique.length===1?unique[0]:null;
}

export function adoptOwnedSubmission(ui, pending, id) {
  if(!id||ui.pendingSubmission!==pending)return false;
  ui.job={id,started:pending.started,config:pending.config,previewMethod:pending.previewMethod,stages:pending.stages,
    ...(pending.cancelRequested?{cancelRequested:true}:{})};
  ui.pendingSubmission=null;ui.sampleStarted=null;ui.submitting=false;ui.submitAttempt=null;ui.save();
  ui.$('progress-title').textContent='Queued';ui.message('');ui.render();
  return true;
}

export async function recoverOwnedSubmission(ui, {onMissing}={}) {
  if(!ui.pendingSubmission||ui.job||ui.polling)return;
  const pending=ui.pendingSubmission;ui.polling=true;
  try{
    let missing=false;
    const id=await findOwnedSubmission(path=>ui.fetch(path),pending.requestId,{onMissing:()=>{missing=true;}});
    if(ui.disposed||ui.pendingSubmission!==pending)return;
    if(id)adoptOwnedSubmission(ui,pending,id);
    else if(missing&&!sending.has(pending)&&onMissing)onMissing(pending);
    else if(missing&&!sending.has(pending)){
      // Require repeated healthy queue/history checks after the POST settled.
      // A transport error or an ambiguous match starts the observation again.
      if(!missingSince.has(pending))missingSince.set(pending,Date.now());
      if(Date.now()-missingSince.get(pending)>=30_000){
        ui.pendingSubmission=null;ui.stopPolling();ui.save();ui.render();
        ui.message('ComfyUI has no record of this run in its queue or recent history. You can start it again.');
      }else ui.message('Checking the ComfyUI queue and recent history for this run…');
    }else{
      missingSince.delete(pending);
      ui.message('Checking whether the run started. Check the ComfyUI queue; this run will not be submitted again automatically.');
    }
  }catch{
    missingSince.delete(pending);
    if(!ui.disposed&&ui.pendingSubmission===pending)ui.message('Connection interrupted while checking your run. Reconnecting without submitting again…');
  }finally{ui.polling=false;}
}

export async function submitOwnedGraph(ui, graph, config, previewMethod, extra, {assertCurrent,prepareDelivery=true}={}) {
  assertCurrent?.();
  if(prepareDelivery){const prepared=await prepareAEFrameGraph(ui,graph,config);graph=prepared.graph;config=prepared.config;}
  assertCurrent?.();
  if(ui.aeSessionEnded)throw Object.assign(new Error('This AE shot has ended'),{name:'AbortError'});
  const pending={requestId:crypto.randomUUID(),started:Date.now(),config,previewMethod,
    stages:Object.fromEntries(Object.entries(graph).map(([id,node])=>[id,node._meta?.title]).filter(([,title])=>title))};
  const kind=Object.keys(extra).find(key=>key.startsWith('zura_'))?.slice(5);
  const stage=kind==='panorama'?'camera':kind;
  const identity=studioGraphScope(ui,stage);
  ui.pendingSubmission=pending;
  if(ui.save()===false){ui.pendingSubmission=null;throw new Error('Browser storage is unavailable. Free storage before starting a tracked run.');}
  ui.$('progress-title').textContent=extra.zura_audio?'Submitting audio':extra.zura_image?'Submitting image':'Submitting video';
  ui.$('progress-detail').textContent='Checking the ComfyUI queue…';
  sending.add(pending);
  let dispatched=false;
  try{
    ui.startPolling();
    assertCurrent?.();
    dispatched=true;
    const response=await ui.fetch('/prompt',{prompt:graph,client_id:ui.api.clientId,
      extra_data:{...extra,...(config.ae_frame_contract?{ae_frame_contract:config.ae_frame_contract}:{}),...(config.ae_intermediate_image?{ae_intermediate_image:config.ae_intermediate_image}:{}),preview_method:previewMethod,zura_studio_request:pending.requestId}});
    if(response.prompt_id&&ui.pendingSubmission===pending){
      rememberStudioGraph(ui,stage,graph,response.prompt_id,identity);
      adoptOwnedSubmission(ui,pending,response.prompt_id);
      if(pending.cancelRequested)await cancelOwnedJob(ui);
    }
    else if(response.prompt_id&&ui.job?.id===response.prompt_id)rememberStudioGraph(ui,stage,graph,response.prompt_id,identity);
    else if(ui.pendingSubmission===pending)ui.message('Checking whether the run started. This run will not be submitted again automatically.');
  }catch(error){
    if(ui.pendingSubmission!==pending)return;
    // A validation rejection is definitive; transport failures and 5xx are not.
    if(!dispatched||error.status>=400&&error.status<500){ui.pendingSubmission=null;ui.stopPolling();ui.save();throw error;}
    ui.message('Connection interrupted while starting the run. Checking its status without submitting again…');
  }finally{sending.delete(pending);}
}

export async function cancelOwnedJob(ui) {
  const job=ui.job;
  if(!job||(job.cancelPending&&!job.cancelRetryAvailable))return;
  job.cancelPending=true;job.cancelRetryAvailable=false;ui.save();ui.render();
  ui.$('bar').removeAttribute('value');
  ui.$('progress-title').textContent='Cancelling…';
  ui.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';
  try{
    await ui.fetch('/queue',{delete:[job.id]});
    if(ui.job!==job)return;
    await ui.fetch('/interrupt',{prompt_id:job.id});
  }catch{
    if(ui.job===job){job.cancelRetryAvailable=true;ui.save();ui.render();ui.message('Could not confirm cancellation. Retry cancellation or wait for the run to finish.');}
  }
  if(ui.job===job)await ui.poll();
}
