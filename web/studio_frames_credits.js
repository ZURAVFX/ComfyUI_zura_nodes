import {isSharedFrameJob,renderSharedFrames} from './studio_frames_shared.js';
/** Native partner nodes run in the current ComfyUI queue. No deployment or API key. */
import {creditPlan,recoverCredits} from './director_cloud.js';
import {ltxCreditSizes,ltxSizeForShot} from './director_ltx_credits.js';
import {hasCreditSession,requireCreditSession,queueCreditPrompt} from './studio_credit_session.js';
import {hasHDREndpoint} from './studio_ltx_hdr_endpoints.js';

const FRAME_KEY='zura-first-last-v1';
export const frameCreditControls=`
<div class="zh3-target" id="zf-target" role="group" aria-label="Render location" hidden>
  <button type="button" id="zf-local" aria-pressed="true">Local</button>
  <button type="button" id="zf-shared" aria-pressed="false" title="Run this recipe on shared Comfy Cloud with your Comfy Credits">Shared Cloud</button>
  <button type="button" id="zf-cloud" aria-pressed="false" title="Use a hosted model with separate timing and output options">Hosted</button>
</div>`;

export const frameCreditOptions=`
<label class="zc-tool zc-model-control" id="zf-cloud-size-control" hidden>
  <select id="zf-cloud-size" aria-label="Cloud model and resolution"></select>
</label>
<label class="zc-tool zc-model-control" id="zf-cloud-length-control" hidden>
  <select id="zf-cloud-length" aria-label="Cloud duration in seconds"></select>
</label>`;

function localHost(ui){
  return ui.studio?.host?.kind==='comfy'&&!ui.studio.aeSession&&
    ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname)&&
    typeof ui.api?.fetchApi==='function';
}

const durations=engine=>engine==='ltx'?[2,3,4,5,6,8,10,12,14,16,18,20]:Array.from({length:11},(_,i)=>5+i);
const supported=engine=>engine==='ltx'||engine==='h3';
function setOptions(el,values,preferred,label=String){
  const key=JSON.stringify(values);
  if(el.dataset.options===key)return;
  el.dataset.options=key;
  el.replaceChildren(...values.map(value=>{
    const item=el.ownerDocument.createElement('option');
    item.value=String(value);item.textContent=label(value);return item;
  }));
  el.value=String(values.includes(preferred)?preferred:values[0]??'');
}

function syncOptions(ui){
  const engine=ui.recipe().id,ltx=engine==='ltx';
  const saved=ui.creditDraft[engine]||{};
  const sizes=ltx?ltxCreditSizes(ui.creditNodes,true,ui.assets.first):['480p','720p'];
  const suggested=ltx?ltxSizeForShot(sizes,saved.resolution):saved.resolution;
  const size=ui.$('cloud-size'),length=ui.$('cloud-length');
  setOptions(size,sizes,suggested);
  const seconds=durations(engine);
  setOptions(length,seconds,saved.seconds||5,s=>s+' s');
  if(ltx){
    const longShot=/^Fast · (1280x720|720x1280|1920x1080|1080x1920)$/;
    const shorter=!longShot.test(size.value);
    for(const option of length.options)option.disabled=shorter&&Number(option.value)>10;
    // Keep the artist's duration visible. A longer shot cannot use Pro or 4K.
    for(const option of size.options)option.disabled=Number(length.value)>10&&!longShot.test(option.value);
  }else for(const option of length.options)option.disabled=false;
}

export function frameCreditConfig(ui){
  const local=ui.config();
  return {...local,comfyCredits:true,fps:24,frames:Number(ui.$('cloud-length').value)*24,
    cloudResolution:ui.$('cloud-size').value};
}

export function frameCreditPlan(config,info){
  const c=config;
  if(!supported(c.engine))throw Error('This model needs Local.');
  if(hasHDREndpoint(c)||c.hdrOutput!=='sdr'||c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr')
    throw Error('Use Local for EXR or HDR. Cloud accepts SDR images and saves SDR video.');
  if(c.ae_frame_contract)throw Error('Use Local for the After Effects frame range.');
  if(c.audioEnabled||c.audio)throw Error('Remove the audio reference or use Local. Cloud generates its own soundtrack.');
  if(c.fast||c.twoStage||c.custom_loras?.length)throw Error('Use Local for custom LoRAs and local sampling options, or turn them off first.');
  if(!c.first?.file)throw Error('Add a first frame. A last frame is optional.');
  if(!c.prompt?.trim())throw Error('Describe the motion before rendering.');
  if(c.fps!==24||!durations(c.engine).includes(c.frames/c.fps))throw Error('Choose a supported cloud duration at 24 fps.');
  if(c.sizePreset==='custom')throw Error('Use Local for custom dimensions or switch back to Source size first.');
  const clips=[c.first,...(c.last?[c.last]:[])].map((asset,i)=>{
    if(!asset?.file||asset.file!==[asset.subfolder,asset.filename].filter(Boolean).join('/')||
       !/^zura_frames\/[^/:\\\[\]\x00-\x1f]+\.(png|webp|jpe?g)$/i.test(asset.file))
      throw Error('Re-add the '+(i?'last':'first')+' frame from this workspace.');
    if(![asset.width,asset.height].every(n=>Number.isSafeInteger(n)&&n>0))
      throw Error('Waiting for the '+(i?'last':'first')+' frame dimensions. If the image is missing, add it again.');
    const ratio=asset.width/asset.height/(c.first.width/c.first.height);
    if(Math.abs(ratio-1)>=.025)throw Error('The first and last frame ratios differ. Match their aspect ratios or use Local.');
    const startFrame=i?c.frames-1:0;
    return {kind:'image',startFrame,endFrame:startFrame+1,asset};
  });
  const shot={...c,clips,width:c.first.width,height:c.first.height,outputWidth:c.first.width,outputHeight:c.first.height};
  const plan=creditPlan(shot,info,c.cloudResolution,'zura_frames');
  plan.graph.save.inputs.filename_prefix='zura/first_last/cloud_'+c.engine;
  return plan;
}

export function frameCreditStatus(ui){
  const missing=(label,reason)=>({state:'missing',reason,label});
  if(!localHost(ui))return missing('Open ComfyUI','Use the local ComfyUI window to check Comfy Credits.');
  if(ui.creditError)return missing('Cloud unavailable',ui.creditError);
  if(!ui.creditNodes||ui.creditSession==null)return {state:'unverified',reason:'Checking Comfy Credits…'};
  const model=ui.recipe().id==='ltx'?'LtxApi25ImageToVideo':
    ui.assets.last?'ComfyCloudMiniMaxH3FirstLastFrameToVideoNode':'ComfyCloudMiniMaxH3ImageToVideoNode';
  if(!ui.creditNodes[model]?.api_node)return missing('Cloud unavailable','Enable partner nodes in an online ComfyUI session and check again.');
  if(!ui.creditSession)return {...missing('Sign in to Comfy','Sign in to ComfyUI to use your credits.'),signIn:true};
  try{
    const plan=frameCreditPlan(frameCreditConfig(ui),ui.creditNodes);
    return {state:'ready',reason:plan.summary+(ui.recipe().id==='h3'?' · Approximate timing and size.':' · Seed results can vary.')};
  }catch(error){return missing(!ui.assets.first?'Add first frame':!ui.$('prompt').value.trim()?'Add a prompt':'Check shot',error.message);}
}

export async function checkFrameCredits(ui){
  if(!ui.creditMode||!localHost(ui))return;
  const token=ui.frameCreditToken={};
  ui.creditError='';ui.creditSession=null;ui.render();
  const types=['LoadImage','ImageFromBatch','SaveVideo','ComfyCloudMiniMaxH3ImageToVideoNode',
    'ComfyCloudMiniMaxH3FirstLastFrameToVideoNode','LtxApi25ImageToVideo'];
  const [parts,session]=await Promise.all([Promise.allSettled(types.map(t=>ui.fetch('/object_info/'+t))),hasCreditSession(ui.api)]);
  if(token!==ui.frameCreditToken||ui.closed||!ui.creditMode)return;
  ui.creditNodes=Object.assign({},...parts.filter(p=>p.status==='fulfilled').map(p=>p.value));
  ui.creditSession=session;
  if(!ui.creditNodes.SaveVideo||!ui.creditNodes.LoadImage||!ui.creditNodes.ImageFromBatch)
    ui.creditError='Check the ComfyUI connection and the native image and video nodes, then open Setup.';
  ui.render();ui.owner.sharedSetup?.sync();
}

export function bindFrameCredits(ui,draft){
  const active=ui.job?.config||ui.pendingSubmission?.config;
  ui.creditMode=!!active?.comfyCredits;
  ui.creditDraft={...draft.creditDraft};
  if(ui.creditMode)ui.creditDraft[active.engine]={seconds:active.frames/24,resolution:active.cloudResolution};
  const change=()=>{
    ui.creditDraft[ui.recipe().id]={resolution:ui.$('cloud-size').value,seconds:Number(ui.$('cloud-length').value)};
    ui.save();ui.render();ui.owner.sharedSetup?.sync();
  };
  ui.$('cloud-size').onchange=ui.$('cloud-length').onchange=change;
  ui.setFrameCloud=enabled=>{
    if(ui.busy()||ui.reviewing||(!ui.sharedMode&&ui.creditMode===enabled)||enabled&&(!localHost(ui)||!supported(ui.recipe().id)))return;
    ui.sharedCheck=null;ui.sharedMode=false;ui.frameCreditToken=null;ui.creditMode=enabled;ui.creditSession=null;ui.creditError='';
    ui.message('');ui.render();ui.owner.sharedSetup?.sync();
    if(enabled)return ui.checkCreditSession();
    ui.selectAvailability();ui.render();ui.owner.sharedSetup?.sync();
    if(!ui.availability)void ui.loadModels();
  };
  ui.$('local').onclick=()=>ui.setFrameCloud(false);
  ui.$('cloud').onclick=()=>ui.setFrameCloud(true);
  ui.$('receipt').onclick=()=>{
    if(!ui.receiptMissing||ui.submitting||ui.polling||ui.recovering||(!isSharedFrameJob(ui.job)&&!(ui.pendingSubmission||ui.job)?.config?.comfyCredits))return;
    if(!globalThis.confirm('Clear local tracking only? The cloud job might still run and use credits. Check Comfy history before starting another render.'))return;
    ui.job=null;ui.pendingSubmission=null;ui.receiptMissing=false;ui.stopPolling();ui.save();ui.render();
    ui.message('Tracking cleared. Check Comfy history before starting another render.');
  };
}

export function renderFrameCredits(ui,c,busy){
  const show=localHost(ui)&&['h3','ltx','wan'].includes(c.engine),credits=ui.creditMode;
  ui.$('target').hidden=!show;
  ui.$('cloud').hidden=!supported(c.engine);
  const active=ui.sharedMode?'shared':credits?'cloud':'local';
  for(const id of ['local','shared','cloud']){
    ui.$(id).disabled=busy||!!ui.reviewing&&ui.sharedMode;
    ui.$(id).setAttribute('aria-pressed',String(id===active));
  }
  ui.$('recover').hidden=!isSharedFrameJob(ui.job)||!ui.job.canRecover;
  ui.$('receipt').hidden=!ui.receiptMissing;
  ui.$('cloud-size-control').hidden=ui.$('cloud-length-control').hidden=!credits;
  ui.$('length').closest('label').hidden=credits;
  ui.$('size-label').closest('details').hidden=credits;
  ui.$('steps').closest('label').hidden=ui.$('refresh').hidden=credits;
  ui.$('model-downloads').hidden=credits||ui.availability?.ready!==false;
  if(ui.$('fast-hint'))ui.$('fast-hint').hidden=credits&&!c.fast;
  if(ui.sharedMode)return renderSharedFrames(ui,c,busy);
  if(!credits){ui.$('prompt').required=true;return;}
  syncOptions(ui);
  ui.$('cloud-size').disabled=ui.$('cloud-length').disabled=busy;
  ui.loras.root.hidden=!c.custom_loras?.length;
  ui.$('fast-control').hidden=!c.fast;
  ui.$('two-stage-control').hidden=!c.twoStage;
  ui.$('audio-enabled').closest('label').hidden=!c.audioEnabled;
  ui.$('audio-slot').hidden=!c.audio;
  ui.$('recipe-hint').textContent='Cloud uses the first frame’s aspect ratio and generates audio. Local size, duration and sampling controls are saved separately.';
  const status=frameCreditStatus(ui);
  ui.$('setup').textContent=status.reason;
  ui.$('generate').disabled=busy||(!status.signIn&&status.state!=='ready');
  ui.$('generate').textContent=busy?'Processing…':status.signIn?'Sign in to Comfy':'Review render';
  ui.$('note').hidden=false;ui.$('note').textContent=status.reason;
  ui.$('prompt').required=!status.signIn;
}

function review(ui,plan,config){
  const doc=ui.page.ownerDocument,dialog=doc.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label','Review first and last frame cloud render');
  const add=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  add('strong',(config.engine==='ltx'?'LTX 2.5':'MiniMax H3')+' · Comfy Credits');
  add('h2','Review cloud render');
  add('p',plan.summary);
  add('p','Comfy will receive your '+plan.media+'. The provider generates a new soundtrack in SDR video.');
  add('small',config.engine==='ltx'?
    'The estimate uses the current LTX rate. The clip can include an extra endpoint frame. Results can vary with the same seed. Cancellation can still incur charges.':
    'Billed by GPU time. The total is unknown and cancellation can still incur charges. Duration and output dimensions are approximate.');
  const actions=add('div','');
  for(const [label,value] of [['Cancel','cancel'],['Render with credits','send']]){
    const button=doc.createElement('button');button.type='button';button.textContent=label;
    button.onclick=()=>dialog.close(value);actions.append(button);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
    ui.owner.root.append(dialog);dialog.showModal();
  });
}

export async function submitFrameCredits(ui){
  if(ui.busy()||ui.closed||ui.reviewing||!ui.creditMode||!localHost(ui))return;
  if(ui.creditSession===false){
    if(ui.owner.sharedSetup?.signInToComfy)return ui.owner.sharedSetup.signInToComfy();
    return ui.checkCreditSession();
  }
  if(ui.creditSession!==true)return;
  ui.reviewing=true;
  try{
    const snapshot=JSON.stringify(frameCreditConfig(ui));
    const current=()=>!ui.closed&&!ui.busy()&&ui.creditMode&&snapshot===JSON.stringify(frameCreditConfig(ui));
    const config=JSON.parse(snapshot);
    if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];
    const plan=frameCreditPlan(config,ui.creditNodes);
    const session=await requireCreditSession(ui.api,'/prompt');
    if(!current()||!await review(ui,plan,config)||!current())return;
    if(ui.storage!==globalThis.localStorage)throw Error('Allow persistent browser storage before rendering with credits.');
    const stored=JSON.parse(ui.storage.getItem(FRAME_KEY)||'{}');
    if(stored.job||stored.pendingSubmission)throw Error('Check the existing First & last frame job before submitting.');
    const requestId=crypto.randomUUID();
    const pending={requestId,started:Date.now(),config,stages:{render:'Rendering on Comfy Cloud',save:'Saving video'}};
    ui.pendingSubmission=pending;ui.receiptMissing=false;
    try{
      if(!ui.save()||JSON.parse(ui.storage.getItem(FRAME_KEY)||'{}').pendingSubmission?.requestId!==requestId)
        throw Error();
    }catch{ui.pendingSubmission=null;throw Error('Free browser storage before starting a paid render.');}
    ui.submitting=true;ui.message('Submitting to ComfyUI…');ui.render();
    try{
      const workflow={version:0.4,nodes:[],links:[],groups:[],config:{},last_node_id:0,last_link_id:0,extra:{zuraCreditRequest:requestId}};
      const receipt=await queueCreditPrompt(ui.api,plan.graph,workflow,session);
      if(ui.pendingSubmission===pending&&receipt.prompt_id){
        ui.job={...pending,id:receipt.prompt_id};ui.pendingSubmission=null;
        ui.$('progress-title').textContent='Queued with Comfy Credits';ui.message('');
      }
    }catch(e){
      if([400,401,403,422].includes(e.status)){
        ui.pendingSubmission=null;
        if([401,403].includes(e.status))ui.creditSession=false;
        ui.message('ComfyUI rejected the shot. Check your sign-in and cloud settings.');
      }else ui.message('Checking for the original paid request. Studio will not resubmit it.');
    }finally{
      ui.submitting=false;ui.save();ui.render();if(!ui.closed&&(ui.job||ui.pendingSubmission))ui.startPolling();
    }
  }catch(e){
    if([401,403].includes(e.status))ui.creditSession=false;
    ui.message(e.message);ui.render();
  }finally{ui.reviewing=false;}
}

export async function recoverFrameCredits(ui){
  if(ui.submitting||ui.polling)return;
  const pending=ui.pendingSubmission;
  await recoverCredits(ui);
  if(ui.pendingSubmission===pending&&Date.now()-pending.started>30000)ui.receiptMissing=true;
  if(!ui.pendingSubmission)ui.receiptMissing=false;
  ui.$('receipt').hidden=!ui.receiptMissing;
}
