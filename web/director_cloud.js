import {h3QualitySlider} from './studio_h3_quality.js';
import {ltxCreditPlan,ltxCreditReason,ltxCreditSizes,ltxSizeForShot,nearestLtxSeconds} from './director_ltx_credits.js';
import {recoverSharedJob,checkDeployment,isDeploymentJob,isSharedJob,cueCount,sharedQuality,qualityDescription} from './director_deployment.js';
import {hasCreditSession,requireCreditSession,queueCreditPrompt} from './studio_credit_session.js';

// A native Comfy partner graph, never a retry or a second queue.
export const cloudControls = `
<div class="zh3-target" id="zdir-target" role="group" aria-label="Render location" hidden>
  <button type="button" id="zdir-local" aria-pressed="true">Local</button>
  <button type="button" id="zdir-cloud-switch" aria-pressed="false" aria-describedby="zdir-cloud-hint">Cloud</button>
</div>
<select class="zdir-tool" id="zdir-cloud-method" aria-label="Cloud workflow" hidden>
  <option value="full">Shared timeline</option><option value="hosted">Hosted model</option>
  <optgroup label="Advanced"><option value="private">Private worker</option></optgroup>
</select>
<details class="zdir-tool-popup zc-tool-popup" id="zdir-local-speed" hidden>
  <summary aria-label="Local H3 sampling"><span id="zdir-local-quality-label">Quality</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></summary>
  <div class="zc-tool-panel" id="zdir-local-quality"></div>
</details>
<details class="zdir-tool-popup zc-tool-popup" id="zdir-cloud-quality" hidden>
  <summary aria-label="Shared render quality"><span id="zdir-quality-label">Quality</span><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" stroke-width="1.6"/></svg></summary>
  <div class="zc-tool-panel">
    <label id="zdir-speed-row">Sampling<select id="zdir-speed">
      <option value="match">Turbo · 8 steps</option><option value="quality">Turbo off · 20 steps</option>
    </select></label>
    <label>Precision<select id="zdir-precision">
      <option id="zdir-precision-match" value="match"></option><option id="zdir-precision-high" value="high"></option>
    </select></label>
    <small id="zdir-quality-note"></small>
  </div>
</details>
<select class="zdir-tool" id="zdir-cloud-size" aria-label="Cloud resolution" hidden><option>480p</option><option>720p</option></select>
<button type="button" class="zdir-tool" id="zdir-fit" hidden>Use hosted timing</button>
<button type="button" class="zdir-tool" id="zdir-recheck" hidden>Check sign-in</button>`;
export const isDirectorCloudJob = job => job?.backend === 'comfy-cloud';
const sessionHost = ui => ui.studio?.host?.kind === 'comfy' && !ui.studio.aeSession &&
  ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname) && typeof ui.api?.fetchApi==='function';
const nodeName = count => 'ComfyCloudMiniMaxH3'+['TextToVideo','ImageToVideo','FirstLastFrameToVideo'][count]+'Node';

function check(ok, message){if(!ok) throw Error(message);}
function supportsCreditCues(clips,frames){
  return clips.length<=2 && clips.every((v,i)=>v.kind==='image' && v.startFrame===(i?frames-1:0) &&
    v.endFrame===v.startFrame+1 && !v.useOriginal && !v.text?.trim() && Number(v.strength??1)===1);
}
export function localTimelineReason(shot){
  if(shot.engine==='ltx')return ltxCreditReason(shot);
  const clips=[...(shot.clips||[])].sort((a,b)=>a.startFrame-b.startFrame);
  const issues=[];
  if(!supportsCreditCues(clips,shot.frames)){
    const kinds=[['video','video'],['prompt','direction'],['audio','audio']]
      .filter(([kind])=>clips.some(c=>c.kind===kind)).map(([,label])=>label);
    const names=kinds.length>1?kinds.slice(0,-1).join(', ')+' and '+kinds.at(-1):kinds[0];
    issues.push(names?'Hosted H3 can’t use your '+names+' cues.':'Hosted H3 only supports full-strength stills on the first frame or the first and last frames.');
  }
  if(shot.fps!==24)issues.push('This shot uses '+shot.fps+' fps. Hosted H3 requires 24 fps.');
  if(shot.fps>0&&(shot.frames/shot.fps<5||shot.frames/shot.fps>15))
    issues.push('This shot is '+(shot.frames/shot.fps).toFixed(2)+' seconds. Hosted H3 requires 5 to 15 seconds.');
  else if(shot.fps>0&&!Number.isInteger(shot.frames/shot.fps))
    issues.push('Hosted H3 requires whole seconds. Keep the full timeline for exact timing.');
  if(shot.sizePreset==='custom')issues.push('Hosted H3 uses preset dimensions.');
  return issues.join(' ');
}
export function creditPlan(c, info, resolution,assetFolder='zura_director'){
  if(c.engine==='ltx')return ltxCreditPlan(c,info,resolution,assetFolder);
  check(c.engine==='h3' && !c.ae_frame_contract, 'This shot requires Local.');
  const clips=[...c.clips].sort((a,b)=>a.startFrame-b.startFrame);
  check(supportsCreditCues(clips,c.frames),
    'Hosted H3 accepts a prompt and optional first or first and last stills. Use Shared timeline for timed cues.');
  const type=nodeName(clips.length), spec=info?.[type], required=spec?.input?.required;
  check(spec?.api_node===true && spec.python_module==='comfy_api_nodes.nodes_comfy_cloud' && spec.output?.[0]==='VIDEO' &&
    info?.SaveVideo?.output_node && (!clips.length || (info.LoadImage && info.ImageFromBatch && required?.first_frame?.[0]==='IMAGE')) &&
    (clips.length<2 || spec.input.optional?.last_frame?.[0]==='IMAGE'), 'Comfy Cloud H3 is unavailable here. Open an online ComfyUI session with API nodes enabled.');
  const rate=spec.description?.match(/\$[\d.]+\/GPU-second \([\d.]+ credits\)/)?.[0];
  check(rate && required?.resolution?.[1]?.options?.includes(resolution), 'Cannot confirm Cloud pricing or resolution. Use Local.');
  check(c.fps===24 && Number.isInteger(c.frames) && c.frames>=120 && c.frames<=360,
    'Cloud needs 24 fps and 120–360 frames (5–15 seconds). Use Local for exact timing.');
  const seconds=c.frames/24;
  check(Number.isInteger(seconds),'Choose a whole number of seconds for hosted H3.');
  const duration=required.duration_seconds?.[1];
  check(duration && seconds>=duration.min && seconds<=duration.max, 'This ComfyUI version does not support the selected duration.');
  check(Object.keys(required).every(k=>['prompt','seed','aspect_ratio','resolution','duration_seconds','first_frame','last_frame'].includes(k)),
    'The Comfy Cloud inputs have changed. Update Studio before using Credits.');
  const ratio=(c.outputWidth||c.width)/(c.outputHeight||c.height);
  const aspect=required?.aspect_ratio?.[1]?.options?.find(s=>{const [w,h]=s.split(':');return Math.abs(w/h/ratio-1)<0.025;});
  check(aspect && c.sizePreset!=='custom','Select a standard aspect ratio. Hosted H3 uses preset dimensions.');
  check(c.prompt?.trim() && c.prompt.length<=4096,'Describe the shot in 1–4096 characters.');
  check(Number.isSafeInteger(c.seed) && c.seed>=0,'Choose a valid seed.');
  const inputs={prompt:c.prompt.trim(),seed:c.seed,aspect_ratio:aspect,resolution,duration_seconds:seconds};
  const graph={};
  clips.forEach(({asset},i)=>{
    const file=String(asset?.file||'').replaceAll('\\','/');
    check(['zura_director','zura_frames'].includes(assetFolder)&&file.startsWith(assetFolder+'/')&&
      /^[^/:\[\]\x00-\x1f]+\.(png|webp|jpe?g)$/i.test(file.slice(assetFolder.length+1)),
      assetFolder==='zura_frames'?'Re-add this frame from your First & last frame workspace.':'Re-add the still as a Director image.');
    graph['read'+i]={class_type:'LoadImage',inputs:{image:file}};
    graph['still'+i]={class_type:'ImageFromBatch',inputs:{image:['read'+i,0],batch_index:0,length:1}};
    inputs[i?'last_frame':'first_frame']=['still'+i,0];
  });
  graph.render={class_type:type,inputs};
  graph.save={class_type:'SaveVideo',inputs:{video:['render',0],filename_prefix:'video/Zura_H3',format:'auto','format.codec':'auto'}};
  return {graph,rate,summary:aspect+' · '+resolution+' · about '+seconds+'s at 24 fps · '+rate,
    media:['prompt only','prompt and first frame','prompt and first + last frames'][clips.length]};
}


// Validate a candidate with the same planner used at review. This is local
// only, and a missing prompt must never force a private deployment.
function hostedSize(ui,c){
  const ltx=c.engine==='ltx';
  const sizes=ltx?ltxCreditSizes(ui.modelInfo,!!c.clips.length,c):['480p','720p'];
  const saved=ui.cloudSizes[c.engine];
  const preferred=ltx?ltxSizeForShot(sizes,saved):saved;
  const candidate=c.prompt?.trim()?c:{...c,prompt:'Check settings'};
  for(const size of new Set([preferred,...sizes])){
    if(!size)continue;
    try{creditPlan(candidate,ui.modelInfo,size);return size;}catch{}
  }
  return null;
}

// A local model's 49 frames at 24 fps, for example, are not a hosted
// two-second request. Only offer to move an endpoint after an explicit review.
function timingOption(ui){
  const c=ui.config(),{frames,fps,clips}=c;
  if(!supportsCreditCues([...clips].sort((a,b)=>a.startFrame-b.startFrame),frames))return null;
  const seconds=c.engine==='ltx'?nearestLtxSeconds(frames,fps):Math.max(5,Math.min(15,Math.round(frames/fps)));
  const target=seconds*fps;
  if(target===frames||target>Math.floor((ui.engine?.().maxFrames??360)*fps/24))return null;
  const retimed={...c,frames:target,clips:clips.map(clip=>clip.startFrame===0?clip:
    {...clip,startFrame:target-1,endFrame:target})};
  if(localTimelineReason(retimed))return null;
  const size=hostedSize(ui,retimed);
  return size?{frames:target,seconds,size,moveLast:clips.length===2}:null;
}

export function bindDirectorCloud(ui){
  const saved=ui.job?.config||ui.pendingSubmission?.config;
  ui.deploymentMode=isDeploymentJob(ui.job);
  ui.sharedMode=isSharedJob(ui.job);
  ui.creditMode=!!saved?.comfyCredits;
  ui.checkDeployment=()=>checkDeployment(ui);
  ui.cloudSizes={};
  ui.sharedQuality={...ui.sharedQuality};
  if(isSharedJob(ui.job))ui.sharedQuality[ui.draft.engine]=sharedQuality(ui);
  ui.h3Quality=h3QualitySlider(ui.localH3Steps,steps=>{
    if(ui.busy()||ui.reviewing||ui.creditMode||ui.deploymentMode||ui.draft.engine!=='h3')return;
    ui.localH3Steps=steps;
    ui.updateModelRequirements();
    ui.save();
    ui.render();
  },ui.$('local-speed').ownerDocument);
  ui.$('local-quality').append(ui.h3Quality);
  ui.$('precision').onchange=ui.$('speed').onchange=()=>{
    if(!ui.sharedMode||ui.busy()||ui.reviewing)return;
    const engine=ui.draft.engine;
    ui.sharedQuality[engine]={
      precision:ui.$('precision').value==='high'?'high':'match',
      speed:engine==='h3'&&ui.$('speed').value==='quality'?'quality':'match'
    };
    ui.save();
    ui.renderReadiness();
  };
  if(ui.creditMode)ui.cloudSizes[saved.engine]=saved.cloudResolution;
  if(ui.creditMode)ui.$('cloud-size').value=saved.cloudResolution;
  let revision=0;
  ui.checkCreditSession=async()=>{
    const current=++revision;
    ui.creditSession=null;
    ui.renderReadiness();
    const valid=await hasCreditSession(ui.api);
    if(current!==revision||!ui.creditMode)return;
    ui.creditSession=valid;
    ui.renderReadiness();
    ui.owner?.sharedSetup?.sync();
  };
  function select(route){
    if(ui.busy()||ui.loadingModels||ui.reviewing)return;
    revision++;
    ui.creditSession=null;
    ui.deploymentCheck=null;
    ui.deploymentStatus=null;
    ui.creditMode=route==='hosted';
    ui.sharedMode=route==='full';
    ui.deploymentMode=ui.sharedMode||route==='private';
    ui.message('');
    if(route==='local')ui.updateModelRequirements();
    ui.render();
    if(ui.creditMode)void ui.checkCreditSession();
    if(ui.deploymentMode)void ui.checkDeployment();
  }
  ui.useLocal=()=>select('local');
  ui.selectCloudRoute=select;
  ui.$('local').onclick=ui.useLocal;
  ui.$('cloud-switch').onclick=()=>{
    if(ui.creditMode||ui.deploymentMode)return;
    const config=ui.config();
    const exact=!localTimelineReason(config);
    const size=exact&&hostedSize(ui,config);
    if(size)ui.cloudSizes[config.engine]=size;
    select(size?'hosted':'full');
  };
  ui.$('cloud-method').onchange=()=>select(ui.$('cloud-method').value);
  ui.$('recheck').onclick=()=>ui.checkCreditSession();
  ui.$('fit').onclick=()=>{
    if(!(ui.creditMode||ui.deploymentMode)||ui.busy()||ui.reviewing||ui.loadingModels)return;
    const fit=timingOption(ui);
    if(!fit)return;
    if(fit.moveLast&&!globalThis.confirm('Change this shot from '+ui.draft.frames+' to '+fit.frames+
      ' frames and move the last still to frame '+(fit.frames-1)+'? No media will be sent.'))return;
    if(fit.moveLast){
      const last=ui.draft.clips.find(clip=>clip.startFrame!==0);
      last.startFrame=fit.frames-1;last.endFrame=fit.frames;
    }
    ui.cloudSizes[ui.draft.engine]=fit.size;
    ui.$('frames').value=String(fit.frames);
    ui.changeFrames();
    if(!ui.creditMode)select('hosted');
  };
  ui.$('cloud-size').onchange=()=>{ui.cloudSizes[ui.draft.engine]=ui.$('cloud-size').value;ui.renderReadiness();ui.owner?.sharedSetup?.sync();};
  ui.$('cloud-recover').onclick=()=>recoverSharedJob(ui);
  ui.$('cloud-dismiss').onclick=()=>{
    if((!ui.pendingSubmission?.config?.comfyCredits&&!isDeploymentJob(ui.job))||ui.submitting)return;
    if(!globalThis.confirm('Stop checking this receipt? This does not cancel the render or any charge. Check Comfy history before submitting again.'))return;
    ui.stopPolling();if(isDeploymentJob(ui.job)){ui.job=null;ui.$('cancel').textContent='Cancel run';ui.$('cancel').title='';}ui.pendingSubmission=null;ui.save();ui.render();ui.message('Tracking stopped. Check Comfy history before trying again.');
  };
}

function hostedAvailable(ui){
  return ui.draft.engine==='ltx'?ltxCreditSizes(ui.modelInfo).length>0:
    [0,1,2].some(count=>ui.modelInfo?.[nodeName(count)]?.api_node);
}

function syncSizes(ui,size){
  const ltx=ui.draft.engine==='ltx';
  const values=ltx?ltxCreditSizes(ui.modelInfo,!!ui.draft.clips.length,ui.config()):['480p','720p'];
  const saved=ui.cloudSizes[ui.draft.engine];
  const preferred=ltx?ltxSizeForShot(values,saved):saved;
  const key=[...values,preferred].join('|');
  if(ui.sizeOptions===key)return;
  ui.sizeOptions=key;
  if(size.replaceChildren){
    size.replaceChildren(...values.map(value=>{
      const option=document.createElement('option');option.value=option.textContent=value;return option;
    }));
  }
  size.value=values.includes(preferred)?preferred:values[0]||'';
  size.setAttribute('data-engine',ui.draft.engine);
}

function renderSharedQuality(ui,busy){
  const panel=ui.$('cloud-quality');
  panel.hidden=!ui.sharedMode;
  if(busy||panel.hidden)panel.open=false;
  if(panel.hidden)return;
  const engine=ui.draft.engine,h3=engine==='h3',quality=sharedQuality(ui);
  ui.$('speed-row').hidden=!h3;
  ui.$('speed').disabled=!h3||busy;
  ui.$('speed').value=quality.speed;
  ui.$('precision-match').textContent=h3?'INT8 video VAE':'INT8 distilled transformer';
  ui.$('precision-high').textContent=h3?'FP16 video VAE':'BF16 distilled transformer';
  ui.$('precision').disabled=busy;
  ui.$('precision').value=quality.precision;
  const precision=quality.precision==='high'?(h3?'FP16':'BF16'):'INT8';
  ui.$('quality-label').textContent=h3?(quality.speed==='quality'?'20 steps':'Turbo')+' · '+precision:precision;
  const label=qualityDescription(engine,quality);
  panel.querySelector?.('summary')?.setAttribute('aria-label','Shared render quality · '+label);
  ui.$('quality-note').textContent=(h3?'The H3 transformer stays INT8. ':'Precision also applies to the LTX text encoder. ')+'Higher settings can take longer and use more credits.';
}

export function renderDirectorCloud(ui){
  const enabled=sessionHost(ui);
  const busy=!!(ui.busy()||ui.loadingModels||ui.reviewing&&ui.deploymentMode),full=ui.deploymentMode,credits=ui.creditMode,cloud=full||credits;
  const online=hostedAvailable(ui),toggle=ui.$('cloud-switch'),size=ui.$('cloud-size'),hint=ui.$('cloud-hint');
  const method=ui.$('cloud-method'),note=ui.$('readiness');
  ui.$('target').hidden=!enabled;
  ui.$('local').setAttribute('aria-pressed',String(!cloud));
  ui.$('local').disabled=busy;
  toggle.setAttribute('aria-pressed',String(cloud));
  toggle.disabled=busy;
  toggle.title='Choose Shared timeline, a hosted model or a private worker. Switching sends no media.';
  method.hidden=!cloud;method.disabled=busy;
  method.value=full?(ui.sharedMode?'full':'private'):'hosted';
  ui.$('local-speed').hidden=cloud||ui.draft.engine!=='h3';
  if(ui.$('local-speed').hidden)ui.$('local-speed').open=false;
  ui.$('local-quality-label').textContent=(ui.localH3Steps===40?'Full':'Turbo')+' · '+ui.localH3Steps+' steps';
  ui.h3Quality.value=ui.localH3Steps;
  ui.h3Quality.disabled=busy||!!ui.reviewing;
  renderSharedQuality(ui,busy);
  if(method.options?.[1]){
    method.options[1].textContent=ui.draft.engine==='ltx'?'Hosted LTX 2.5':'Hosted H3';
    method.options[1].disabled=!online;
  }
  size.disabled=busy;size.hidden=!credits;
  if(credits)syncSizes(ui,size);
  ui.$('quick').hidden=cloud;
  const fit=cloud&&online&&!busy?timingOption(ui):null;
  ui.$('fit').hidden=!fit;
  if(fit)ui.$('fit').textContent='Use '+fit.seconds+'s hosted';
  const signIn=ui.creditSession===false&&!!ui.owner?.sharedSetup?.signInToComfy;
  ui.$('recheck').hidden=!credits||busy||signIn||ui.creditSession!==false;
  ui.$('cloud-recover').hidden=!isSharedJob(ui.job)||!ui.job.canRecover;
  ui.$('cloud-tracking').hidden=(!ui.pendingSubmission?.config?.comfyCredits&&!ui.job?.canRecover)||ui.submitting;
  ui.$('model-downloads').hidden=cloud||ui.availability?.ready!==false;
  hint.hidden=busy||!enabled||!credits||ui.creditSession===true;
  hint.textContent=hint.hidden?'':ui.creditSession===false?
    'Sign in to review this shot. Nothing is sent until you confirm.':'Checking your Comfy sign-in…';
  const reason=credits?localTimelineReason(ui.draft):'';
  note.setAttribute('data-local-required',String(!!reason));
  if(!cloud)return false;
  if(full){
    const configured=ui.deploymentStatus?.configured;
    const details=ui.draft.frames+' frames · '+ui.draft.fps+' fps · '+cueCount(ui.draft.clips);
    if(ui.sharedMode){
      const guidance=configured?'Comfy Credits per job. No private worker or monthly storage fee.':
        configured===false?ui.deploymentStatus.reason||'Run comfy cloud login on this computer, then check again.':'Checking shared Comfy Cloud…';
      note.textContent=details+' · '+guidance;
      note.hidden=ui.busy();
      ui.$('graph').disabled=busy;
      ui.$('generate').disabled=busy;
      if(!ui.busy())ui.$('generate').textContent=ui.reviewing?'Checking timeline…':configured===false?'Check cloud setup':'Review timeline';
      return true;
    }
    note.textContent=details+' · '+(configured?'Private worker. GPU time and storage use Comfy Credits.':
      configured===false?'A private worker requires a deployment. Choose Shared timeline to avoid ongoing storage charges.':'Checking your private worker…');
    note.hidden=busy;
    ui.$('graph').disabled=busy;
    ui.$('generate').disabled=busy;
    if(!busy)ui.$('generate').textContent=configured?'Review cloud render':'Check deployment';
    return true;
  }
  if(reason){
    hint.hidden=true;
    ui.$('recheck').hidden=true;
    note.textContent=reason+' Choose Shared timeline to check all cues.';
    note.hidden=busy;
    ui.$('graph').disabled=true;
    ui.$('generate').disabled=busy;
    if(!busy)ui.$('generate').textContent='Use shared timeline';
    return true;
  }
  let plan;
  try{
    plan=creditPlan(ui.config(),ui.modelInfo,size.value);
    note.textContent=plan.summary+(ui.draft.engine==='ltx'?' · Seed results can vary.':' · Billed by GPU time. Timing and dimensions are approximate.');
  }catch(e){note.textContent=e.message;}
  note.hidden=busy;
  ui.$('generate').disabled=busy||(!signIn&&(!plan||ui.creditSession!==true));
  if(!busy)ui.$('generate').textContent=signIn?'Sign in to Comfy':'Review render';
  ui.$('graph').disabled=busy||!plan;
  return true;
}

function reviewShot(ui,plan){
  const dialog=document.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label','Review Comfy Credits render');
  const add=(tag,text)=>{
    const el=document.createElement(tag);el.textContent=text;dialog.append(el);return el;
  };
  add('strong',(ui.draft.engine==='ltx'?'LTX 2.5':'MiniMax H3')+' · Comfy Credits');
  add('h2','Review this shot');
  add('p',plan.summary);
  add('p','Comfy Cloud will receive your '+plan.media+'. The final duration and dimensions may vary.');
  add('small',ui.draft.engine==='ltx'?'The estimate uses the installed LTX rate. An extra endpoint frame may be returned. The same seed can produce different results. Cancellation may still incur charges.':'The rate is per second of GPU processing, not video length. The total is unknown. Stopping a job may still incur a charge.');
  const actions=add('div','');
  for(const [value,label] of [['cancel','Cancel'],['send','Render with credits']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>dialog.close(value);actions.append(b);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
    ui.root.append(dialog);dialog.showModal();
  });
}

export async function startDirectorCloud(ui){
  if(ui.busy()||ui.reviewing||ui.loadingModels||!ui.creditMode||ui.creditSession!==true||!sessionHost(ui))return;
  ui.stopTimeline();
  try{
    const snapshot=()=>({...ui.config(),comfyCredits:true,cloudResolution:ui.$('cloud-size').value});
    const config=snapshot(), original=JSON.stringify(config);
    if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];
    const plan=creditPlan(config,ui.modelInfo,config.cloudResolution);
    ui.reviewing=true;
    let session;
    try{
      session=await requireCreditSession(ui.api,'/prompt');
      if(ui.closed||!ui.creditMode||ui.busy()||JSON.stringify(snapshot())!==original)return;
      if(!await reviewShot(ui,plan))return;
    }finally{ui.reviewing=false;}
    if(ui.closed||ui.busy()||!ui.creditMode||JSON.stringify(snapshot())!==original)return;
    const requestId=crypto.randomUUID(), pending={requestId,started:Date.now(),config,stages:{render:config.engine==='ltx'?'Rendering LTX 2.5 with Comfy Credits':'Rendering H3 on Comfy Cloud',save:'Saving video'}};
    ui.pendingSubmission=pending;
    if(ui.save()===false){ui.pendingSubmission=null;throw Error('Free browser storage before starting a paid run.');}
    ui.resultView=false;ui.submitting=true;ui.render();ui.message('Submitting to ComfyUI…');
    try{
      const workflow={version:0.4,nodes:[],links:[],groups:[],config:{},last_node_id:0,last_link_id:0,extra:{zuraCreditRequest:requestId}};
      const result=await queueCreditPrompt(ui.api,plan.graph,workflow,session);
      if(result?.prompt_id)adopt(ui,pending,result.prompt_id);
    }catch(e){
      if(e.status===400||e.status===401||e.status===403){
        ui.pendingSubmission=null;
        if(e.status===401||e.status===403)ui.creditSession=false;
        ui.message('ComfyUI rejected the shot. Check your Comfy sign-in and node versions.',true);
      }else ui.message('Checking the queue. Do not resubmit this paid shot.',true);
    }finally{
      ui.submitting=false;ui.save();ui.render();if(!ui.closed&&(ui.job||ui.pendingSubmission))ui.startPolling();
    }
   }catch(e){
    if(e.status===401){ui.creditSession=false;ui.renderReadiness();ui.owner?.sharedSetup?.sync();}
    ui.message(e.message,true);
  }
}
function adopt(ui,pending,id){
  if(ui.pendingSubmission!==pending)return;
  ui.job={...pending,id};ui.pendingSubmission=null;ui.message('Queued with Comfy credits.');ui.save();ui.render();
}
export async function recoverCredits(ui){
  if(ui.polling||ui.submitting)return;
  const pending=ui.pendingSubmission;
  ui.polling=true;
  try{
    const queue=await ui.fetch('/queue');
    const match=row=>row?.[1]===pending.requestId||row?.[3]?.extra_pnginfo?.workflow?.extra?.zuraCreditRequest===pending.requestId;
    let row=[...queue.queue_pending,...queue.queue_running].find(match);
    if(!row)row=Object.values(await ui.fetch('/history/'+encodeURIComponent(pending.requestId))).map(x=>x.prompt).find(match);
    if(!row)row=Object.values(await ui.fetch('/history?max_items=100')).map(x=>x.prompt).find(match);
    if(ui.pendingSubmission!==pending)return;
    if(row)adopt(ui,pending,row[1]);
    else ui.message('Paid run not confirmed. Check Comfy queue and history. Studio will not retry.',true);
  }catch{ui.message('Reconnecting to ComfyUI without resubmitting.');}
  finally{ui.polling=false;}
}
