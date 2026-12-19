/** Shared Comfy Cloud runs the original text-to-image graph. Never submit via the local queue here. */
import {buildImageGraph,IMAGE_MODELS,imageResolutionPlan} from './image_recipes.js';
import {imageGraphScope} from './studio_graph_view.js';

const backend='image-shared-v1';
const supported=new Set(['zimage','flux2bf16']);
const localHost=ui=>ui.studio?.host?.kind==='comfy'&&!ui.studio.aeSession&&
  ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname);
const busy=ui=>!!(ui.job||ui.pendingSubmission||ui.submitting||ui.uploading||ui.imageLayers?.busy||ui.rippleImage?.importing);
export const isSharedImageJob=job=>job?.backend===backend;

async function request(ui,path,body){
  const route='/zura/studio/image/shared'+path;
  const endpoint=new URL(ui.api.apiURL?.(route)||route,location.href);
  if(!localHost(ui)||endpoint.origin!==location.origin)throw Error('Open Studio on the local ComfyUI computer to use Shared Cloud.');
  const r=await ui.api.fetchApi(route,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(path==='/preflight'?{timeoutMs:120000}:{}),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const result=await r.json().catch(()=>null);
  if(!r.ok||!result)throw Object.assign(Error(result?.error?.message||result?.error||
    'Shared image service unavailable. Check the installed Zura version and restart ComfyUI.'),{status:r.status});
  return result;
}

export class SharedImage {
  constructor(ui){
    this.ui=ui;
    this.active=isSharedImageJob(ui.job);
    this.status=null;
    this.revision=0;
    const doc=ui.root.ownerDocument;
    this.target=doc.createElement('div');
    this.target.id='zc-image-target';this.target.className='zh3-target';this.target.hidden=true;
    this.target.setAttribute('role','group');this.target.setAttribute('aria-label','Image render location');
    this.target.innerHTML='<button id="zc-image-local" type="button" aria-pressed="true">Local</button><button id="zc-image-cloud" type="button" aria-pressed="false">Shared Cloud</button>';
    ui.$('generate').before(this.target);
    this.local=ui.$('image-local');this.cloud=ui.$('image-cloud');
    this.local.onclick=()=>this.select(false);
    this.cloud.onclick=()=>this.select(true);
    this.recovery=doc.createElement('div');
    this.recovery.className='zc-shared-image-recovery';this.recovery.hidden=true;
    this.recovery.innerHTML='<button type="button">Retry recovery</button><button type="button">Stop tracking</button>';
    ui.$('progress').append(this.recovery);
    [this.retry,this.stop]=this.recovery.querySelectorAll('button');
    this.retry.onclick=()=>this.recover();
    this.stop.onclick=()=>this.stopTracking();
    // Delivery controls are mounted independently from the image composer.
    // Recompute the eligibility hint immediately on SDR/HDR changes.
    ui.root.addEventListener('change',event=>{
      if(this.active&&ui.mode==='image'&&event.target.matches?.('[data-delivery-input],[data-delivery-output]'))
        ui.render();
    });
  }
  eligible(c){
    return localHost(this.ui)&&supported.has(c.model)&&c.operation==='create'&&(!c.image_intent||c.image_intent==='standard')&&
      !c.ripple_guide&&!c.outpaint_guide&&!c.ae_intermediate_image&&!c.retain_layer_context;
  }
  reason(c=this.ui.config()){
    if(!this.eligible(c))return 'Use Local or select Z-Image Turbo or FLUX.2 Klein 9B BF16 in Create image.';
    if(c.references?.length||c.edit_area?.enabled||c.edit_area?.guide||c.image_layer_base)
      return 'Shared images use a text prompt only. Remove the references and edit controls or choose Local.';
    if(c.loras?.length)return 'Remove custom LoRAs or choose Local to keep them.';
    if(c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr'||this.ui.outputSettings?.delivery?.output==='hdr')
      return 'Choose SDR output or use Local for HDR.';
    return '';
  }
  select(value){
    const ui=this.ui;
    if(busy(ui)||value===this.active||value&&!this.eligible(ui.config()))return;
    this.active=value;this.revision++;this.status=null;
    ui.message('');ui.render();
    if(value)void this.check();
  }
  async check(){
    if(!this.active||this.closed||busy(this.ui))return;
    const revision=++this.revision;
    this.status=null;this.ui.render();
    try{
      const state=await request(this.ui,'/config');
      if(this.revision===revision)this.status={configured:state.configured===true,reason:state.reason};
    }catch(error){
      if(this.revision===revision)this.status={configured:false,reason:error.message};
    }
    if(this.revision===revision&&!this.closed)this.ui.render();
  }
  sync(c,working){
    if(this.active&&!this.eligible(c)&&!isSharedImageJob(this.ui.job)&&!working&&this.ui.models.length){
      this.active=false;this.status=null;this.revision++;
      if(this.ui.mode==='image')this.ui.message('Shared Cloud is off for this selection. Check the render location before generating.');
    }
    this.target.hidden=!this.eligible(c)&&!isSharedImageJob(this.ui.job);
    this.cloud.setAttribute('aria-pressed',String(this.active));
    this.local.setAttribute('aria-pressed',String(!this.active));
    this.local.disabled=this.cloud.disabled=working;
    this.cloud.title='Review a text-only image on shared Comfy Cloud. Uses Comfy Credits per job.';
    this.recovery.hidden=!isSharedImageJob(this.ui.job)||!this.ui.job.uncertain;
    return this.active;
  }
  controls(c,working,reason){
    const ui=this.ui,action=ui.$('generate'),hint=ui.$('image-action-hint');
    const issue=this.reason(c);
    const check=this.status?.configured===false,job=isSharedImageJob(ui.job);
    action.firstChild.textContent=working?(job?'Rendering… ':'Checking… '):check?(this.status.modelError?'Recheck setup ':'Recheck sign-in '):'Review image ';
    action.disabled=working||!!issue||!check&&!!reason||!this.status;
    const text=issue||(check?(this.status.reason||'Run comfy cloud login on this computer. Recheck sign-in when ready.'):
      !this.status?'Checking shared Comfy Cloud…':reason||'Shared Cloud uses Comfy Credits. Review the prompt and settings before sending.');
    hint.hidden=working;hint.textContent=text;action.title=text;
    if(job)this.progress(ui.job);
  }
  graph(){
    const ui=this.ui;
    if(isSharedImageJob(ui.job))return buildImageGraph(ui.job.config);
    const c=ui.config(),issue=this.reason(c);
    if(issue)throw Error(issue);
    const take=ui.items?.[ui.selectedImage];
    const match=take?.sharedCloud&&take.studio_view_scope===imageGraphScope(c);
    return buildImageGraph(match?{...c,seed:take.seed}:c);
  }
  review(config,plan){
    const ui=this.ui,doc=ui.root.ownerDocument;
    const dialog=doc.createElement('dialog');this.dialog=dialog;
    dialog.className='zh3-confirm zc-shared-image-review';
    dialog.setAttribute('aria-label','Review shared image');
    const add=(tag,value)=>{const el=doc.createElement(tag);el.textContent=value;dialog.append(el);return el;};
    const model=IMAGE_MODELS.find(item=>item.id===config.model);
    add('strong','Shared Comfy Cloud · '+model.name);
    add('h2','Review image');
    const {processing,output}=plan;
    if(processing.width!==output.width||processing.height!==output.height)
      add('p','Processing '+processing.width+' × '+processing.height+' · centre crop to the requested output');
    add('p',output.width+' × '+output.height+' px · SDR PNG · '+model.steps+' steps · Seed '+config.seed);
    add('p',config.prompt).className='zc-shared-image-prompt';
    add('small','This sends the prompt and workflow to the Comfy CLI workspace on this computer. One job uses Comfy Credits. No private worker is started. The final cost is unknown and cancellation may still incur charges.');
    const actions=add('div','');
    for(const [value,text] of [['cancel','Cancel'],['send','Send and spend credits']]){
      const button=doc.createElement('button');button.type='button';button.textContent=text;
      button.autofocus=value==='cancel';button.onclick=()=>dialog.close(value);actions.append(button);
    }
    return new Promise(resolve=>{
      dialog.addEventListener('close',()=>{this.dialog=null;dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
      ui.root.append(dialog);dialog.showModal();
    });
  }
  async generate(){
    const ui=this.ui;
    if(!this.active||this.closed||busy(ui)||ui.mode!=='image')return;
    if(!this.status?.configured)return this.check();
    const original=ui.config(),snapshot=JSON.stringify(original),revision=this.revision;
    const same=()=>!this.closed&&this.active&&revision===this.revision&&ui.mode==='image'&&
      !ui.job&&!ui.pendingSubmission&&snapshot===JSON.stringify(ui.config())&&!this.reason();
    ui.submitting=true;ui.message('');ui.render();
    ui.$('bar').removeAttribute('value');
    ui.$('progress-title').textContent='Checking shared model';
    ui.$('progress-detail').textContent='No image has been queued.';
    try{
      const reason=this.reason(original);
      if(reason)throw Error(reason);
      const config={...original,seed:original.random?crypto.getRandomValues(new Uint32Array(1))[0]:original.seed};
      const graph=buildImageGraph(config),plan=imageResolutionPlan(config);
      const report=await request(ui,'/preflight',{graph});
      if(!same())throw Error('The image changed. Review it again.');
      if(report.configured!==true){
        this.status={configured:false,modelError:true,reason:report.reason||'Check the shared model and Comfy CLI sign-in.'};
        throw Error(this.status.reason);
      }
      if(report.model!==config.model||report.seed!==config.seed||report.nodeCount!==Object.keys(graph).length||report.sharedNodeCount!==report.nodeCount||
         report.mediaCount!==0||report.sharedMediaCount!==0||report.bytes!==0||report.sharedBytes!==0||
         report.width!==plan.output.width||report.height!==plan.output.height||!/^[a-f0-9]{64}$/.test(report.fingerprint))
        throw Error('The shared workflow did not match your image settings. Nothing was submitted.');
      if(!await this.review(config,plan))return;
      if(!same())throw Error('The image changed. Review it again before sending.');
      const job={id:crypto.randomUUID(),backend,started:Date.now(),config};
      ui.job=job;
      if(ui.save()===false){ui.job=null;throw Error('Free browser storage before starting a paid render.');}
      ui.$('progress-title').textContent='Submitting image';ui.$('progress-detail').textContent='Waiting for a receipt…';
      try{
        const data=await request(ui,'/jobs/'+job.id,{graph,fingerprint:report.fingerprint,confirmUpload:true,confirmSpend:true});
        if(data.id!==job.id)throw Error('Missing receipt');
        job.message=data.message||'Shared job requested.';
      }catch(error){
        if([400,401,403,422].includes(error.status)){ui.job=null;throw error;}
        job.uncertain=true;job.message='Checking the original request. Studio will not submit it again.';
      }
      ui.save();
    }catch(error){ui.message(error.message);}
    finally{
      ui.submitting=false;ui.render();
      if(!this.closed&&isSharedImageJob(ui.job))ui.startPolling();
    }
  }
  progress(job){
    const ui=this.ui;
    const running=job.state==='running';
    ui.$('cancel').textContent=running?'Open Cloud queue':'Cancel run';
    ui.$('cancel').disabled=ui.submitting||job.state==='canceling'||!!job.uncertain;
    ui.$('progress-title').textContent=job.uncertain?'Check shared image':running?'Rendering on Comfy Cloud':
      job.state==='canceling'?'Cancelling image':'Waiting for Comfy Cloud';
    ui.$('progress-detail').textContent=job.message||'Checking the saved receipt…';
    if(Number.isFinite(job.progress))ui.$('bar').value=Math.min(1,Math.max(0,job.progress))*100;
    else ui.$('bar').removeAttribute('value');
    this.recovery.hidden=!job.uncertain;this.retry.disabled=!!this.recovering;
  }
  async poll(){
    const ui=this.ui,job=ui.job;
    if(!isSharedImageJob(job)||ui.polling||ui.submitting||this.closed||this.recovering)return;
    ui.polling=true;
    try{
      const data=await request(ui,'/jobs/'+encodeURIComponent(job.id));
      if(ui.job!==job||this.closed)return;
      if(data.id!==job.id)throw Error('Missing receipt');
      if(['succeeded','failed','canceled'].includes(data.status)){
        if(data.status==='succeeded'){
          if(data.file?.type!=='output'||!data.file.filename||!/[.]png$/i.test(data.file.filename))throw Error('Missing PNG');
          const item={...job.config,file:data.file,sharedCloud:true,sharedJobId:job.id,studio_view_scope:imageGraphScope(job.config)};
          ui.items=[item,...ui.items.filter(t=>t.sharedJobId!==job.id)].slice(0,30);
          ui.selectedImage=0;
        }
        ui.job=null;ui.stopPolling();ui.message(data.message||'Shared image '+data.status+'.');
        this.recovery.hidden=true;
        if(data.status==='succeeded'){ui.activateImageResult(0);ui.outputSettings?.imageCommitted?.(ui.items[0]);}
        else {ui.save();ui.render();}
        if(!this.status)void this.check();
        return;
      }
      job.state=data.status;job.progress=data.progress;job.message=data.message;
      job.uncertain=data.status==='unknown'||!!data.canRecover;job.canRecover=!!data.canRecover;
      if(job.canRecover)ui.stopPolling();
      this.progress(job);
    }catch{
      if(ui.job!==job||this.closed)return;
      job.uncertain=true;job.message='Receipt unavailable. Check Comfy Cloud history before starting another job.';
      this.progress(job);
    }finally{ui.polling=false;}
  }
  async recover(){
    const ui=this.ui,job=ui.job;
    if(!isSharedImageJob(job)||this.recovering||ui.polling)return;
    this.recovering=true;this.progress(job);
    try{
      if(job.canRecover)await request(ui,'/jobs/'+encodeURIComponent(job.id)+'/recover',{});
      if(ui.job===job&&!this.closed)ui.startPolling();
    }catch(error){if(ui.job===job)job.message=error.message;}
    finally{
      this.recovering=false;
      if(ui.job===job&&!this.closed){this.progress(job);void this.poll();}
    }
  }
  stopTracking(){
    const ui=this.ui;
    if(!isSharedImageJob(ui.job)||!ui.job.uncertain||this.recovering||
      !globalThis.confirm('Stop tracking this shared image? It may still use credits. Check Comfy Cloud before submitting again.'))return;
    ui.stopPolling();ui.job=null;this.recovery.hidden=true;
    ui.message('Tracking stopped. Check Comfy Cloud history before starting another job.');ui.save();ui.render();
    if(!this.status)void this.check();
  }
  async cancel(){
    const ui=this.ui,job=ui.job;
    if(!isSharedImageJob(job)||ui.submitting||job.uncertain)return;
    if(job.state==='running'){
      globalThis.open?.('https://cloud.comfy.org/','_blank','noopener,noreferrer');
      ui.message('Stop the running job in the Comfy Cloud queue. Closing Studio does not stop billing.');
      return;
    }
    if(!globalThis.confirm('Cancel this queued image? Work already done may use credits.'))return;
    try{
      await request(ui,'/jobs/'+encodeURIComponent(job.id)+'/cancel',{});
      if(ui.job===job)ui.message('Cancellation requested. Waiting for confirmation.');
    }catch{if(ui.job===job)ui.message('Cancellation unconfirmed. Check your Comfy Cloud queue.');}
  }
  open(){
    this.closed=false;
    if(this.active&&!busy(this.ui))void this.check();
  }
  close(){this.closed=true;this.revision++;this.dialog?.close('cancel');}
}
