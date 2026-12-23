/** Shared Comfy Cloud runs the original Studio image graph. Never submit via the local queue here. */
import {buildImageGraph,IMAGE_MODELS,imageResolutionPlan} from './image_recipes.js';
import {plateFrameOwner,matchesFrameEdit} from './studio_image_handoff_contract.js';
import {imageGraphScope} from './studio_graph_view.js';

const backend='image-shared-v1';
const imageStorageKey='zura-image-workspace-v1';
function persistReview(ui,job){
  if(!ui.storage||ui.storage!==globalThis.localStorage)throw Error('Allow persistent browser storage before starting a paid render.');
  const read=()=>JSON.parse(ui.storage.getItem(imageStorageKey)||'{}');
  const previous=read();
  if(previous.job||previous.pendingSubmission)throw Error('Check the existing image job before starting another render.');
  ui.job=job;
  try{
    if(ui.save()===false||read().job?.id!==job.id)throw Error();
  }catch{
    ui.job=null;throw Error('Free browser storage before starting a paid render.');
  }
}
const supported=new Map(IMAGE_MODELS.filter(m=>!m.provider).map(m=>[m.id,m]));
const panorama=c=>c.image_intent==='hdri';
const requiresAdapter=id=>['flux2','flux2bf16','klein9b','klein9bbf16'].includes(id);
// Plate already owns a source-sized mask and layer compositor. Cloud receives
// the full frame and guide. The selection and feather stay on the workstation.
const renderInput=c=>c.plateFrame&&c.edit_area?.enabled?{...c,edit_area:{...c.edit_area,enabled:false}}:c;
const actionName=c=>c.ripple_guide?'frame edit':panorama(c)?'panorama':c.operation==='edit'?'edit':'image';
// A first edit gets a fresh layer UUID on every config() read. Compare its contents instead.
const snapshot=(ui,c)=>JSON.stringify([c.image_layer_base?{...c,image_layer_base:{...c.image_layer_base,id:undefined}}:c,
  panorama(c)?[ui.hdri?.editor?.snapshot(),ui.hdri?.source(),ui.hdri?.serial]:null,
  c.ripple_guide?plateFrameOwner(ui):null]);
const validBytes=(count,bytes)=>count?Number.isSafeInteger(bytes)&&bytes>0:bytes===0;
const localHost=ui=>ui.studio?.host?.kind==='comfy'&&!ui.studio.aeSession&&
  ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname);
const busy=ui=>!!(ui.job||ui.pendingSubmission||ui.submitting||ui.uploading||ui.imageLayers?.busy||ui.rippleImage?.importing);
export const isSharedImageJob=job=>job?.backend===backend;

async function request(ui,path,body){
  const route='/zura/studio/image/shared'+path;
  const endpoint=new URL(ui.api.apiURL?.(route)||route,location.href);
  if(!localHost(ui)||endpoint.origin!==location.origin)throw Error('Open Studio on the local ComfyUI computer to use Shared Cloud.');
  const r=await ui.api.fetchApi(route,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(path==='/preflight'||path==='/models'?{timeoutMs:120000}:{}),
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
    this.target.innerHTML='<button id="zc-image-local" type="button" aria-pressed="true">Local</button><button id="zc-image-cloud" type="button" aria-pressed="false">Cloud</button>';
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
    const model=supported.get(c.model),request=this.ui.rippleImage?.request;
    const plate=c.ripple_guide&&c.operation==='edit'&&request?.workspace?.platePrimary&&
      request.id===c.ripple_guide&&!request.aeParent&&!request.preparing&&!c.image_layer_base;
    return localHost(this.ui)&&!!model&&(panorama(c)||((!c.image_intent||c.image_intent==='standard')&&
      c.operation===(model.edit?'edit':'create')))&&(!c.ripple_guide||!!plate)&&!c.outpaint_guide&&!c.ae_intermediate_image;
  }
  available(id,c){
    return this.status?.models?.includes(id)&&(!panorama(c)||supported.get(id)?.maxReferences>0&&
      (!requiresAdapter(id)||this.status.panoramaAdapter));
  }
  reason(c=this.ui.config()){
    if(!this.eligible(c))return 'Choose a native Studio image model to use Cloud.';
    if(c.ripple_guide){
      const frame=plateFrameOwner(this.ui);
      if(!frame||!c.retain_layer_context||c.references?.[0]?.file!==frame.input||
        c.references[0].width!==frame.width||c.references[0].height!==frame.height||
        c.deliveryResolution!=='original')return 'Reopen the selected source frame before reviewing this edit.';
    }
    if(c.edit_area?.enabled&&!c.ripple_guide)return 'Choose Whole image or use Local to keep the painted selection.';
    if(c.operation==='edit'&&!panorama(c)&&(c.editMainMissing||!c.references?.length))return 'Add the main image you want to edit.';
    if(c.references?.length>supported.get(c.model).maxReferences)return 'Remove extra references or choose a model with more reference slots.';
    if(c.loras?.length)return 'Remove custom LoRAs or choose Local to keep them.';
    if(c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr'||this.ui.outputSettings?.delivery?.output==='hdr')
      return 'Choose SDR output or use Local for HDR.';
    if(this.status?.models&&!this.available(c.model,c)){
      const alternatives=[...supported.values()].filter(m=>this.available(m.id,c)&&
        (panorama(c)||!!m.edit===(c.operation==='edit'))&&m.maxReferences>=(c.references?.length||0));
      if(panorama(c)&&this.status.qwenPanoramaAdapter&&alternatives.some(m=>m.id==='qwen21edit'))
        return 'This model is unavailable for Cloud panoramas. Choose Qwen Image 2.1 and enable Pano360, or use Local.';
      const suggestion=alternatives.slice(0,2).map(m=>m.name).join(' or ');
      return 'This recipe is unavailable in your Cloud library. '+(suggestion?'Choose '+suggestion+' or use Local.':'Use Local or check Cloud setup.');
    }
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
      const state=await request(this.ui,'/models');
      if(state.configured&&!Array.isArray(state.models))throw Error('Restart ComfyUI to load the current Cloud image catalogue.');
      if(this.revision===revision)this.status={configured:state.configured===true&&Array.isArray(state.models),models:state.configured?state.models:null,panoramaAdapter:state.panoramaAdapter===true,qwenPanoramaAdapter:state.qwenPanoramaAdapter===true,reason:state.reason||(state.configured?'Cloud model files found. Studio checks the complete graph before submission.':'')};
    }catch(error){
      if(this.revision===revision)this.status={configured:false,reason:error.message};
    }
    if(this.revision===revision&&!this.closed)this.ui.render();
  }
  sync(c,working){
    const scope=c.ripple_guide||null;
    if(!working&&!isSharedImageJob(this.ui.job)&&this.scope!==undefined&&this.scope!==scope){
      this.active=false;this.status=null;this.revision++;
    }
    this.scope=scope;
    if(this.active&&!this.eligible(c)&&!isSharedImageJob(this.ui.job)&&!working&&this.ui.models.length){
      this.active=false;this.status=null;this.revision++;
      if(this.ui.mode==='image')this.ui.message('Shared Cloud is off for this selection. Check the render location before generating.');
    }
    this.target.hidden=!this.eligible(c)&&!isSharedImageJob(this.ui.job);
    this.cloud.setAttribute('aria-pressed',String(this.active));
    this.local.setAttribute('aria-pressed',String(!this.active));
    this.local.disabled=this.cloud.disabled=working;
    this.cloud.title='Review your image on Comfy Cloud. Uses Comfy Credits per job.';
    if(this.active||this.wasActive)for(const option of this.ui.$('model')?.options||[]){
      const model=supported.get(option.value);
      if(!model)continue;
      const local=this.ui.models.find(m=>m.id===option.value);
      const suffix=this.active?(this.status?.models?(this.available(model.id,c)?' · Cloud':' · Unavailable'):''):(local?.ready?'':' · Setup needed');
      const label=model.name+suffix;
      if(option.textContent!==label)option.textContent=label;
      option.hidden=!panorama(c)||!this.active?!!model.edit!==(this.ui.imageOperation==='edit'):false;
      if(option.parentElement?.tagName==='OPTGROUP')option.parentElement.label=this.active?'Cloud models':'Local models';
    }
    this.wasActive=this.active;
    this.recovery.hidden=!isSharedImageJob(this.ui.job)||!this.ui.job.uncertain;
    return this.active;
  }
  controls(c,working,reason){
    const ui=this.ui,action=ui.$('generate'),hint=ui.$('image-action-hint');
    const issue=this.reason(c);
    const check=this.status?.configured===false,job=isSharedImageJob(ui.job);
    action.firstChild.textContent=working?(job?'Rendering… ':'Checking… '):check?(this.status.modelError?'Recheck setup ':'Recheck sign-in '):'Review '+actionName(c)+' ';
    action.disabled=working||!!issue||!check&&!!reason||!this.status;
    const text=issue||(check?(this.status.reason||'Run comfy cloud login on this computer. Recheck sign-in when ready.'):
      !this.status?'Checking shared Comfy Cloud…':reason||(c.ripple_guide?'Comfy Credits · Upload the full frame. The selection and feather apply locally. Choose Local for Smart Crop.':'Comfy Credits · Review your prompt, inputs and settings before sending.'));
    hint.hidden=working;hint.textContent=text;action.title=text;
    if(job)this.progress(ui.job);
  }
  graph(){
    const ui=this.ui;
    if(isSharedImageJob(ui.job))return buildImageGraph(renderInput(ui.job.config));
    const c=ui.config(),issue=this.reason(c);
    if(issue)throw Error(issue);
    const take=ui.items?.[ui.selectedImage];
    const match=take?.sharedCloud&&take.studio_view_scope===imageGraphScope(c);
    if(panorama(c))return ui.hdri.prepareConfig(c).then(buildImageGraph);
    if(c.ripple_guide)c.plateFrame=plateFrameOwner(ui);
    return buildImageGraph(renderInput(match?{...c,seed:take.seed,references:take.references}:c));
  }
  review(config,plan,report){
    const ui=this.ui,doc=ui.root.ownerDocument;
    const dialog=doc.createElement('dialog');this.dialog=dialog;
    dialog.className='zh3-confirm zc-shared-image-review';
    dialog.setAttribute('aria-label','Review shared image');
    const add=(tag,value)=>{const el=doc.createElement(tag);el.textContent=value;dialog.append(el);return el;};
    const model=IMAGE_MODELS.find(item=>item.id===config.model);
    add('strong','Shared Comfy Cloud · '+model.name);
    add('h2','Review '+actionName(config));
    const {processing,output}=plan;
    if(processing.width!==output.width||processing.height!==output.height)
      add('p','Processing '+processing.width+' × '+processing.height+(config.image_layer_base?' · compose locally at the requested size':plan.delivery==='custom'?' · centre crop to the requested output':' · restore source proportions'));
    add('p',output.width+' × '+output.height+' px · SDR PNG · '+model.steps+' steps · Seed '+config.seed);
    if(report.sharedMediaCount){
      const names=config.references.map((ref,i)=>(i+1)+'. '+(!i&&config.edit_area?.guide?'Painted guide':ref.name||ref.filename||ref.file));
      add('p',report.sharedMediaCount+' image'+(report.sharedMediaCount===1?'':'s')+' · '+Math.max(1,Math.ceil(report.sharedBytes/1024)).toLocaleString()+' KB to upload').className='zc-shared-image-count';
      add('p',names.join('\n')).className='zc-shared-image-prompt';
    }
    if(config.plateFrame){
      add('p','Frame '+config.plateFrame.frame+' · The full frame and listed references go to Cloud. The video stays local.');
      if(config.edit_area?.enabled)add('p','Studio applies your selection and '+config.edit_area.feather+' px feather to the returned layer locally. Smart Crop and context padding are only available in Local mode.');
    }
    if(config.edit_area?.guide)add('p','The first image includes your painted guide. Studio asks the model to replace the paint with the finished edit.');
    if(config.image_layer_base)add('p','The source-sized edit returns as a new layer. Studio composites it locally.');
    if(panorama(config))add('p','Only the SDR panorama guide and listed references are uploaded. HDR lighting and EXR export stay local.');
    if(config.loras?.length)add('p',(config.model==='qwen21edit'?'Qwen Pano360':'360° panorama')+' adapter · Strength '+config.loras[0].strength);
    add('p',config.prompt).className='zc-shared-image-prompt';
    add('small','Your prompt, workflow and any listed images go to the connected Comfy Cloud workspace. One job uses Comfy Credits. Final cost is unknown and cancelling may still incur charges.');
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
    const revision=this.revision;let initial;
    const same=()=>!this.closed&&this.active&&revision===this.revision&&ui.mode==='image'&&
      !ui.job&&!ui.pendingSubmission&&initial===snapshot(ui,ui.config())&&!this.reason();
    ui.submitting=true;ui.message('');ui.render();
    ui.$('bar').removeAttribute('value');
    ui.$('progress-title').textContent='Checking shared model';
    ui.$('progress-detail').textContent='No image has been queued.';
    try{
      if(!panorama(ui.config())&&ui.config().operation==='edit')await ui.imageArea?.prepare?.();
      const original=ui.config();
      initial=snapshot(ui,original);
      const reason=this.reason(original);
      if(reason)throw Error(reason);
      const config={...original,seed:original.random?crypto.getRandomValues(new Uint32Array(1))[0]:original.seed};
      if(panorama(config))await ui.hdri.prepareConfig(config);
      if(config.ripple_guide){
        config.plateFrame=plateFrameOwner(ui);
        if(config.edit_area?.enabled&&!await ui.imageArea.layerMask(config.edit_area))throw Error('Save the frame selection before reviewing the edit.');
      }
      const input=renderInput(config),graph=buildImageGraph(input),plan=imageResolutionPlan(input);
      if(config.plateFrame&&(plan.output.width!==config.plateFrame.width||plan.output.height!==config.plateFrame.height))
        throw Error('Keep the original frame dimensions for a video edit.');
      if(config.image_layer_base){
        config.image_delivery_size=plan.output;
        await ui.imageLayers.preflight(config);
      }
      if(!same())throw Error('The image changed. Review it again.');
      const report=await request(ui,'/preflight',{graph});
      if(!same())throw Error('The image changed. Review it again.');
      if(report.configured!==true){
        this.status={configured:false,modelError:true,reason:report.reason||'Check the shared model and Comfy CLI sign-in.'};
        throw Error(this.status.reason);
      }
      if(report.model!==config.model||report.seed!==config.seed||report.nodeCount!==Object.keys(graph).length||report.sharedNodeCount!==report.nodeCount||
         report.mediaCount!==config.references.length||report.sharedMediaCount!==report.mediaCount||
         !validBytes(report.mediaCount,report.bytes)||!validBytes(report.mediaCount,report.sharedBytes)||
         !!report.layered!==!!config.image_layer_base||report.layered&&(report.sourceWidth!==plan.original?.width||report.sourceHeight!==plan.original?.height)||
         report.width!==plan.output.width||report.height!==plan.output.height||!/^[a-f0-9]{64}$/.test(report.fingerprint))
        throw Error('The shared workflow did not match your image settings. Nothing was submitted.');
      if(!await this.review(config,plan,report))return;
      if(!same())throw Error('The image changed. Review it again before sending.');
      const job={id:crypto.randomUUID(),backend,started:Date.now(),config};
      persistReview(ui,job);
      ui.$('progress-title').textContent='Submitting image';ui.$('progress-detail').textContent='Waiting for a receipt…';
      try{
        const data=await request(ui,'/jobs/'+job.id,{graph,fingerprint:report.fingerprint,confirmUpload:true,confirmSpend:true});
        if(data.id!==job.id)throw Error('Missing receipt');
        job.message=data.message||'Shared job requested.';
      }catch(error){
        if([400,401,403,422].includes(error.status)){ui.job=null;ui.save();throw error;}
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
          let result={...job.config,file:data.file};
          if(job.config.image_layer_base){
            try{result=await ui.imageLayers.accept(job.config,data.file);}
            catch(error){
              if(ui.job!==job||this.closed)return;
              job.uncertain=true;job.canRecover=false;job.message='Your edit is saved. Retry local composition without another render. '+error.message;
              ui.stopPolling();this.progress(job);return;
            }
            if(ui.job!==job||this.closed)return;
          }
          const item={...result,sharedCloud:true,sharedJobId:job.id,studio_view_scope:imageGraphScope(job.config,result.image_layers)};
          ui.items=[item,...ui.items.filter(t=>t.sharedJobId!==job.id)].slice(0,30);
          if(job.config.plateFrame&&!matchesFrameEdit(ui,ui.rippleImage?.request,item)){
            ui.selectedImage=Math.min(ui.items.length-1,ui.selectedImage<0?-1:ui.selectedImage+1);
            ui.job=null;ui.stopPolling();this.recovery.hidden=true;
            ui.message('Cloud saved the edit to image history. Reopen the original frame to check the source and layers before applying it.');
            ui.save();ui.renderGallery();ui.render();return;
          }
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
