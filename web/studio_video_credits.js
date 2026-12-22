import {sharedSwitchLightPlan} from './studio_switchlight_shared.js';
import {checkGraph} from './studio_core_setup.js';
import {hasCreditSession} from './studio_credit_session.js';
import {submitPartnerGraph} from './studio_partner_queue.js';
import {recoverCredits} from './director_cloud.js';
import {cancelOwnedJob} from './studio_owned_jobs.js';
import {checkSharedUtility,submitSharedUtility,pollSharedUtility,updateSharedUtility,sharedUtilityJob} from './studio_interpolation_shared.js';

const kind=ui=>ui.kind||ui.mode;
const local=ui=>ui.owner.studio?.host?.kind==='comfy'&&!ui.owner.studio.aeSession&&
  ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname);
const check=(ok,message)=>{if(!ok)throw Error(message);};
const fileID=file=>String(file||'').replaceAll('\\','/').match(/(?:^|\/)genj_studio\/([a-f0-9]{32})\/reference\.(?:mp4|mov|webm|mkv)$/)?.[1];
const sizes={'1080p':[1920,1080,2401],'4k':[3840,2160,601],'8k':[7680,4320,241]};

function alphaSize(c){
  check([1,.75,.5,.25].includes(c.processingScale),'Choose a processing resolution.');
  const even=n=>{
    const x=n*c.processingScale,lower=Math.floor(x);
    const pixels=x-lower===.5?lower+lower%2:Math.round(x);
    return pixels+pixels%2;
  };
  return {width:even(c.sourceWidth),height:even(c.sourceHeight)};
}

function estimate(spec,resolution,seconds){
  const badge=spec.price_badge;
  const error='The installed LTX node cannot confirm pricing. Check your ComfyUI version.';
  check(badge?.engine==='jsonata'&&typeof badge.expr==='string',error);
  const expr=badge.expr.replace(/\s/g,'');
  let low,high;
  try{
    if(resolution){
      const lookup=/^\{"type":"usd","usd":\$lookup\((\{[^{}]+\}),widgets\.resolution\),"format":\{"suffix":"\/second"\}\}$/.exec(expr);
      low=high=JSON.parse(lookup[1])[resolution];
    }else{
      const range=JSON.parse(expr);
      check(range.type==='range_usd'&&range.format?.suffix==='/second',error);
      low=range.min_usd;high=range.max_usd;
    }
  }catch{throw Error(error);}
  check([low,high].every(n=>Number.isFinite(n)&&n>0&&n<1000)&&high>=low,error);
  const amount=n=>'US$'+(n*seconds).toFixed(3);
  return 'Estimated '+amount(low)+(low!==high?' to '+amount(high):'')+' for '+seconds.toFixed(3)+' s.';
}

export function videoCreditPlan(mode,c,info){
  const upscale=mode==='upscale',interp=mode==='interpolation';
  check(['upscale','alpha','passes','interpolation'].includes(mode),'Choose a supported video tool.');
  const id=fileID(upscale?c.file:c.source);
  check(id&&(!upscale||id===c.sourceId),'Add a video using Studio’s upload button. Linked files stay local.');
  check(!c.ae_frame_contract&&!c.originalSource&&!c.hdr,'Use Local for HDR originals and After Effects shots.');
  const fps=upscale?c.fps:c.sequenceFps,count=upscale?c.frames:c.frameCount,start=upscale?Math.round(c.start*fps):c.startFrame;
  check(Number.isSafeInteger(count)&&count>=2&&Number.isSafeInteger(start)&&start>=0&&
    Number.isFinite(fps)&&fps>0&&start+count<=c.sourceFrames,'Choose at least two frames within the video.');
  const duration=count/fps,range='Frames '+(start+1)+' to '+(start+count);
  const config={...c,comfyCredits:true};
  const pass=mode==='passes'&&c.passes?.length===1?c.passes[0]:'';
  if(pass==='normals'||pass==='depth'){
    const depth=pass==='depth';
    if(depth){
      check(c.depthMethod==='da3','Choose Depth Anything 3 for relative depth. Metric EXRs require Local.');
      check(count<=48,'Choose up to 48 frames for multiview depth.');
      check(Math.max(c.sourceWidth,c.sourceHeight)<=8*Math.min(c.sourceWidth,c.sourceHeight),'Use an aspect ratio up to 8:1 for depth.');
    }
    const file=String(c.source).replaceAll('\\','/').split('/').slice(-3).join('/');
    const source={file,width:c.sourceWidth,height:c.sourceHeight,fps,duration:c.sourceFrames/fps,name:c.sourceName||'Source'};
    const plan=sharedSwitchLightPlan({source,start,frames:count,seed:depth?42:c.seed??42});
    if(depth)plan.graph.switchlight.pass='depth';
    const model=depth?'Depth Anything 3 Large · Relative depth':'NormalCrafter · Normals';
    return {graph:plan.graph,config:{...config,sharedPass:pass},title:model,
      summary:model+' · Frames '+start+' to '+(start+count-1)+' (starting at 0) · '+plan.summary+
        (depth?' · Near is bright. Use Local for float EXR or metric depth.':' · Use Local for 16-bit PNGs.'),
      media:'Comfy Cloud receives the selected silent frames. Studio restores source audio locally.',
      price:'Billed in Comfy Credits for shared GPU time. The total is unknown before rendering.'};
  }
  if(interp){
    check(c.sourceWidth%2===0&&c.sourceHeight%2===0,'Use Local for odd video dimensions.');
    const model=c.cloudModel==='rife'?'rife_v4.26_heavy.safetensors':'film_net_fp16.safetensors';
    const graph={asset:id,start,count,multiplier:c.multiplier,multiplyFPS:c.multiplyFPS,model};
    return {graph,config:{...config,sharedInterpolation:true},title:'Shared Comfy Cloud · '+(c.cloudModel==='rife'?'RIFE 4.26 Heavy':'FILM'),
      summary:range+' · '+c.multiplier+'× · '+count*c.multiplier+' frames at '+Number((fps*(c.multiplyFPS?c.multiplier:1)).toFixed(3))+' fps · ProRes MOV',
      media:'Comfy Cloud receives only the selected silent SDR frames. Studio restores the soundtrack locally at the selected speed.',
      price:'Billed in Comfy Credits for shared GPU time. The total is unknown before rendering.'};
  }
  const type=upscale?'LtxApiVideoUpscale':'LtxApiVideoAlphaGen',spec=info?.[type];
  check(spec?.api_node===true&&spec.python_module==='comfy_api_nodes.nodes_ltxv'&&spec.output?.[0]==='VIDEO'&&
    spec.input?.required?.video?.[0]==='VIDEO'&&spec.input.required.seed?.[0]==='INT',
    'Enable the LTX video partner nodes in an online ComfyUI session.');
  const graph={
    source:{class_type:'ZuraVideoCreditSource',inputs:{asset_id:id,start_frame:start,frame_count:count,
      operation:upscale?'upscale':'alpha',processing_scale:upscale?1:c.processingScale}},
    render:{class_type:type,inputs:{video:['source',0],seed:c.seed??42}}
  };
  let summary=range,media;
  if(upscale){
    const size=sizes[c.cloudResolution];
    check(Array.isArray(size),'Choose a cloud resolution.');
    const [w,h,limit]=size,short=Math.min(c.width,c.height),long=Math.max(c.width,c.height);
    check(short>=480&&short<=4320&&long<=7680&&short%2===0&&long%2===0,'Use an even-sized video from 480p to 8K.');
    check(short<h&&long<w,'Choose a larger output size or switch to Local for refinement.');
    check(count<=limit,'Trim to '+limit+' frames or fewer for this resolution.');
    graph.render.inputs.resolution=c.cloudResolution;
    const mov=c.cloudDelivery==='mov';
    check(!mov||w*h*count<=300000000,'Choose MP4 or shorten the selection for local ProRes conversion.');
    graph.save=mov?{class_type:'ZuraSaveProRes4444',inputs:{video:['render',0],filename_prefix:'ZURA STUDIO/upscale/cloud'}}:
      {class_type:'SaveVideo',inputs:{video:['render',0],filename_prefix:'ZURA STUDIO/upscale/cloud',format:'mp4','format.codec':'auto'}};
    config.model='ltx_cloud';
    summary+=' · Fit within '+(c.width<c.height?h+' × '+w:w+' × '+h)+' · '+(mov?'ProRes MOV':'MP4');
    media='Comfy and LTX receive the selected SDR clip and its audio. LTX preserves the aspect ratio and frame rate.';
  }else{
    check(mode!=='passes'||c.passes?.length===1&&c.passes[0]==='roto'&&c.rotoMethod==='ltx',
      'Choose only Roto with LTX Alpha Gen, Normals or Relative depth. Use Local for multiple passes.');
    const size=alphaSize(c),short=Math.min(size.width,size.height),long=Math.max(size.width,size.height);
    check(short>=480,'Increase the processing resolution to at least 480 pixels on the short side.');
    check(short<=2160&&long<=3840&&long*9<=short*32,'Choose up to 4K with an aspect ratio up to 32:9.');
    check(size.width*size.height*count<=300000000,'Shorten the clip or reduce processing resolution for local matte delivery.');
    check(count<=145&&duration<=10,'Select up to 145 frames and 10 seconds for cloud alpha.');
    graph.save={class_type:'ZuraVideoCreditAlphaOutput',inputs:{video:['render',0],selection:['source',1]}};
    summary+=' · '+size.width+' × '+size.height+' processing · Original-size transparent MOV, matte and PNG sequence';
    media='Comfy and LTX receive only the selected silent SDR frames. Studio combines the matte with your original video and audio locally.';
  }
  const price=estimate(spec,upscale?c.cloudResolution:null,duration);
  const verified=checkGraph(graph,info);
  check(!verified.errors.length,'Check the installed Studio and partner nodes. '+(verified.errors[0]||''));
  return {graph:verified.graph,config,title:upscale?'LTX Video Upscale':'LTX Alpha Gen',summary,media,price};
}

function plan(ui){
  const c=ui.config();
  if(ui.kind==='passes'){
    const selected=ui.$('credit-pass').value;
    check(['roto','normals','depth'].includes(selected),'Choose one cloud pass. Your local pass selections are saved separately.');
    c.passes=[selected];c.rotoMethod='ltx';c.depthMethod='da3';
    if(selected!=='roto')c.processingScale=1;
  }
  if(ui.kind==='interpolation'){
    const error=ui.validation(c);check(!error,error);
  }
  return videoCreditPlan(kind(ui),{...c,sourceFrames:ui.source?.frames,hdr:ui.source?.hdr||ui.source?.native_hdr_video,
    cloudModel:ui.$('credit-model')?.value,cloudResolution:ui.$('credit-resolution')?.value,
    cloudDelivery:ui.$('credit-delivery')?.value},ui.modelInfo);
}

function status(ui){
  if(!local(ui))return {state:'missing',reason:'Open the local ComfyUI window.'};
  if(ui.kind==='passes'&&!ui.$('credit-pass')?.value)return {state:'missing',reason:'Choose one cloud pass. Your local pass selections are saved separately.'};
  if(ui.creditError)return {state:'missing',reason:ui.creditError};
  if(ui.creditSession==null)return {state:'unverified',reason:'Checking Comfy Credits…'};
  if(!ui.creditSession)return {state:'missing',signIn:true,reason:'Sign in to ComfyUI to use your credits.'};
  try{const p=plan(ui);return {state:'ready',reason:p.summary+' · '+p.price};}
  catch(error){return {state:'missing',reason:error.message};}
}

export function bindVideoCredits(ui){
  if(!['alpha','passes','upscale','interpolation'].includes(kind(ui))||!local(ui))return;
  const active=ui.job?.config||ui.pendingSubmission?.config;
  ui.creditMode=!!active?.comfyCredits;
  const up=kind(ui)==='upscale',interp=kind(ui)==='interpolation';
  const tools=ui.page.querySelector('.zc-prompt-tools');
  tools.insertAdjacentHTML('afterbegin','<div class="zh3-target" role="group" aria-label="Render location">'+
    '<button type="button" data-credit-local>Local</button><button type="button" data-credit-cloud>Cloud</button></div>'+
    '<span data-credit-options class="zc-prompt-tools" hidden>'+
    (up?'<label> LTX Upscale <select data-credit-resolution aria-label="Cloud output size"><option value="1080p">1080p</option><option value="4k" selected>4K</option><option value="8k">8K</option></select></label>'+
      '<select data-credit-delivery aria-label="Cloud delivery format"><option value="mp4">MP4</option><option value="mov">ProRes MOV</option></select>':
      ui.kind==='passes'?'<label>Cloud pass <select data-credit-pass aria-label="Cloud pass"><option value="">Choose one pass</option><option value="normals">Normals · NormalCrafter</option><option value="depth">Relative depth · DA3</option><option value="roto">Roto · LTX Alpha Gen</option></select></label>':
      interp?'<select data-credit-model aria-label="Shared interpolation model"><option value="film">FILM</option><option value="rife">RIFE 4.26 Heavy</option></select>':'')+
    '<button type="button" data-credit-recheck>Recheck</button></span>');
  ui.$('status').insertAdjacentHTML('beforebegin','<p class="zalpha-status" data-credit-note hidden></p>'+
    '<button type="button" data-credit-recover hidden>Retry recovery</button><button type="button" data-credit-release hidden>Stop tracking</button>');
  for(const [control,value] of [['resolution',active?.cloudResolution],['model',active?.cloudModel],['delivery',active?.cloudDelivery]]){
    const input=ui.$('credit-'+control);if(!input)continue;
    if(value)input.value=value;input.onchange=()=>ui.render();
  }
  if(ui.kind==='passes'){
    const select=ui.$('credit-pass');
    if(active?.passes?.length===1)select.value=active.passes[0];
    Object.defineProperty(ui,'sharedPass',{get:()=>ui.creditMode&&['normals','depth'].includes(select.value)?select.value:''});
    select.onchange=()=>{ui.message('');return ui.checkCreditSession();};
  }
  ui.creditStatus=()=>status(ui);
  ui.checkCreditSession=async()=>{
    const token=ui.creditToken={};
    ui.creditSession=null;ui.creditError='';ui.render();
    try{
      if(ui.kind==='passes'&&!ui.$('credit-pass').value)return;
      if(interp||ui.sharedPass){
        const data=await checkSharedUtility(ui);
        if(ui.creditToken!==token)return;
        if(!data.configured)throw Error(data.reason||'Check the shared Comfy Cloud connection.');
        ui.creditSession=true;
      }else{
        const [session]=await Promise.all([hasCreditSession(ui.api),ui.checkModels()]);
        if(ui.creditToken!==token)return;
        ui.creditSession=session;
      }
    }catch(error){if(ui.creditToken===token)ui.creditError=error.message;}
    if(!ui.disposed&&ui.creditToken===token){ui.render();ui.owner.sharedSetup?.sync();}
  };
  ui.useLocal=ui.$('credit-local').onclick=()=>{
    if(ui.busy()||ui.reviewing)return;
    ui.creditToken=null;ui.creditMode=false;ui.message('');ui.render();ui.owner.sharedSetup?.sync();
  };
  ui.$('credit-cloud').onclick=()=>{
    if(ui.busy()||ui.reviewing)return;
    if(ui.kind==='passes'&&!ui.$('credit-pass').value){
      const c=ui.config(),pass=c.passes?.length===1?c.passes[0]:'';
      if(pass==='normals'||pass==='depth'&&c.depthMethod==='da3'||pass==='roto'&&c.rotoMethod==='ltx')ui.$('credit-pass').value=pass;
    }
    ui.creditMode=true;ui.message('');return ui.checkCreditSession();
  };
  ui.$('credit-recheck').onclick=ui.checkCreditSession;
  ui.$('credit-recover').onclick=()=>updateSharedUtility(ui,true);
  ui.$('credit-release').onclick=()=>{
    if(!ui.receiptMissing||ui.submitting||!globalThis.confirm('Stop tracking this request? Check Comfy history first. A running job can still charge credits.'))return;
    ui.job=ui.pendingSubmission=null;ui.receiptMissing=false;ui.stopPolling();ui.save();ui.render();
  };
}

export function renderVideoCredits(ui){
  if(!ui.creditStatus)return;
  const active=ui.creditMode,busy=ui.busy()||ui.reviewing;
  for(const key of ['local','cloud']){
    const button=ui.$('credit-'+key);
    button.disabled=!!busy;button.setAttribute('aria-pressed',String(key==='cloud'?active:!active));
  }
  ui.$('credit-note').hidden=ui.$('credit-options').hidden=!active;
  for(const el of ui.$('credit-options').querySelectorAll('select,button'))el.disabled=!!busy;
  ui.$('credit-recover').hidden=!ui.job?.canRecover;
  ui.$('credit-release').hidden=!ui.receiptMissing||(!ui.job&&!ui.pendingSubmission);
  if(kind(ui)==='upscale'){
    ui.$('model').closest('label').hidden=ui.$('refine-output').closest('label').hidden=active;
    if(active)for(const key of ['resolution','h3-size-control','rtx-scale-control','rtx-quality-control','rtx-strength-control',
      'prompt-control','negative-control','refine-scale-control','detail-control','detail-hint','frame-preview','range-hint'])ui.$(key).hidden=true;
  }else if(ui.kind==='interpolation')ui.page.querySelector('.zalpha-model').hidden=active;
  const models=ui.$(kind(ui)==='upscale'?'models':'model-downloads');
  if(active)models.hidden=true;
  else if(ui.availability)models.hidden=!!ui.availability.ready;
  if(ui.kind==='passes'){
    const roto=ui.$('credit-pass').value==='roto';
    ui.$('scale').closest('label').hidden=ui.$('size').hidden=active&&!roto;
    ui.$('credit-recheck').hidden=!ui.$('credit-pass').value;
  }
  if(!active)return;
  if(['alpha','passes'].includes(ui.kind)){
    if(ui.source){
      const size=alphaSize(ui.config());
      ui.$('size').textContent=size.width+' × '+size.height+' processing · '+ui.source.width+' × '+ui.source.height+' output';
    }
    if(!ui.messageText)ui.$('status').hidden=true;
    if(ui.kind==='alpha')ui.$('stabilise').parentElement.hidden=true;
  }
  const s=status(ui);
  ui.$('credit-note').textContent=s.reason;
  ui.$('generate').textContent=ui.reviewing?'Checking…':busy?'Processing…':s.signIn?'Sign in to Comfy':'Review render';
  ui.$('generate').disabled=!!busy||(!s.signIn&&s.state!=='ready');
  if(ui.job||ui.pendingSubmission)ui.$('progress').hidden=false;
  if(sharedUtilityJob(ui.job)){
    ui.$('cancel').textContent=ui.job.remoteRunning?'Open Cloud queue':'Cancel run';
    ui.$('cancel').disabled=!!(ui.submitting||ui.job.canRecover||ui.job.cancelPending);
  }
}

export async function submitVideoCredits(ui){
  if(ui.busy()||ui.reviewing||!local(ui))return;
  if(ui.creditSession===false)return ui.owner.sharedSetup?.signInToComfy?.()||ui.checkCreditSession();
  if(status(ui).state!=='ready')return;
  try{
    const p=plan(ui),snapshot=JSON.stringify(p);
    const current=()=>ui.creditMode&&!ui.disposed&&!ui.closed&&(!ui.owner.mode||ui.owner.mode===kind(ui))&&local(ui)&&snapshot===JSON.stringify(plan(ui));
    ui.receiptMissing=false;
    if(ui.kind==='interpolation'||ui.sharedPass)return await submitSharedUtility(ui,p,current);
    await submitPartnerGraph(ui,{...p,storageKey:ui.storageKey||ui.key,current});
  }catch(error){ui.message(error.message);}
}

export async function recoverVideoCredits(ui){
  if(sharedUtilityJob(ui.job))return pollSharedUtility(ui);
  const pending=ui.pendingSubmission;
  if(sharedUtilityJob(pending)){
    ui.job={...pending,id:pending.requestId};ui.pendingSubmission=null;ui.save();return pollSharedUtility(ui);
  }
  await recoverCredits(ui);
  ui.receiptMissing=!!ui.pendingSubmission&&Date.now()-pending.started>30000;
  if(ui.job&&pending.cancelRequested){delete ui.job.cancelRequested;await cancelOwnedJob(ui);}
  ui.render();
}
export {updateSharedUtility,sharedUtilityJob};
