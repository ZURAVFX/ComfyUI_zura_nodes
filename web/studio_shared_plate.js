import {buildPaintoutRepairGraph,paintoutColourPipeline} from './paintout_studio/paintout_recipes.js';
import {captureResultExports} from './studio_result_exports.js';
import {paintoutOutputRoles} from './paintout_studio/paintout_outputs.js';

const backend='plate_shared',privateBackend='plate_private';
export const isSharedPlateJob=job=>job?.backend===backend||job?.backend===privateBackend;
const local=w=>w.studio?.host?.kind==='comfy'&&!w.studio.aeSession&&['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname);

export function sharedPlatePlan(config,stock=false){
  if(!['full','targeted'].includes(config.mode)||paintoutColourPipeline(config)!=='sdr_sdr'||config.outputMode!=='SDR video')
    throw Error('Cloud Remove supports SDR video. Use Local for HDR or EXR delivery.');
  if(config.ae_frame_contract||config.custom_loras?.length)
    throw Error('Use Local for After Effects timing or custom LoRAs.');
  const g=buildPaintoutRepairGraph(config),s=g.source.inputs,m=g.mask_source?.inputs;
  return {mode:config.mode,stock:config.mode==='targeted'&&stock,source:config.source,start:s.start_frame,count:s.frame_count,
    width:s.render_width,height:s.render_height,fps:s.sequence_fps,colour:s.colour_space,
    seed:g.sample.inputs.seed,prompt:g.positive.inputs.text,grow:s.repair_grow,feather:s.feather_pixels,
    block:g.block_mask?.inputs.block_size||0,anchors:g.anchors?JSON.parse(g.anchors.inputs.anchors):[],
    mask:m?'':s.mask_path||'',project:m?.project||'',revision:m?.revision??null};
}

async function request(w,path,body){
  const privateWorker=isSharedPlateJob(w.job)?w.job.backend===privateBackend:w.sharedPlate?.privateWorker;
  const route='/zura/studio/plate/'+(privateWorker?'private':'shared')+path;
  if(!local(w)||new URL(w.api.apiURL?.(route)||route,location.href).origin!==location.origin)
    throw Error('Open Studio in local ComfyUI to use Cloud.');
  const r=await w.api.fetchApi(route,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
    ...(path==='/preflight'?{timeoutMs:300000}:{}),
    ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data)throw Object.assign(Error(data?.error?.message||data?.error||'Check the Cloud service and restart ComfyUI.'),{status:r.status});
  return data;
}

export class SharedPlate {
  constructor(surface){
    this.surface=surface;
    const {w,plate:p}=surface,doc=w.page.ownerDocument;
    this.w=w;
    this.active=isSharedPlateJob(w.job);
    this.privateWorker=w.job?.backend===privateBackend;
    this.target=doc.createElement('div');
    this.target.className='zh3-target zpx-render-target';
    this.target.setAttribute('role','group');this.target.setAttribute('aria-label','Video render location');
    this.target.innerHTML='<button type="button" aria-pressed="true">Local</button><button type="button" aria-pressed="false" title="Review a Cloud render using Comfy Credits">Cloud</button>';
    surface.$('side-toggle').before(this.target);
    [this.local,this.cloud]=this.target.children;
    this.menu=doc.createElement('select');this.menu.className='zpx-cloud-menu';this.menu.hidden=true;
    this.menu.setAttribute('aria-label','Cloud render method');
    this.target.append(this.menu);
    const select=method=>{
      if(w.busy()||p.inline)return;
      if(p.usesVideoRunner()){
        if(p.partnerActive?.()&&!['aleph2','ltx_shot'].includes(method))p.selectPartner(null);
        if(p.privateActive?.())p.selectPrivate(false);
        if(p.sharedActive?.())p.selectShared(false);
        if(method==='shared')p.selectShared?.(true);
        else if(method==='private')p.selectPrivate?.(true);
        else if(method)p.selectPartner?.(method);
        return;
      }
      if(method&&!local(w))return;
      this.active=!!method;
      if(method)this.privateWorker=method==='private';
      w.message(method?(w.state.mode==='targeted'?'Cloud applies to the final video. Mask tracking and clean frame editing stay local.':'The final clean plate will run in Cloud after your review.'): '');
      w.render();
    };
    this.local.onclick=()=>select(null);
    this.cloud.onclick=()=>{
      if(this.cloud.getAttribute('aria-pressed')==='true')return this.menu.focus();
      select(this.menu.value);
    };
    this.menu.onchange=()=>select(this.menu.value);
    this.adapter=doc.createElement('label');this.adapter.hidden=true;
    this.adapter.innerHTML='<span>Cloud removal adapter</span><select><option value="stock">Cloud stock Obscura</option><option value="pinned">Studio Obscura v1</option></select>';
    this.adapter.title='Stock Obscura may differ from the Studio adapter.';
    this.adapter.lastChild.onchange=()=>w.message(this.stock()?'Cloud stock Obscura may give different results from Studio Obscura v1.':'');
    surface.$('model').closest('label').after(this.adapter);
    this.recovery=doc.createElement('div');this.recovery.hidden=true;
    this.recovery.innerHTML='<button type="button">Retry recovery</button><button type="button">Stop tracking</button>';
    this.recovery.firstChild.onclick=()=>this.recover();
    this.recovery.lastChild.onclick=()=>this.forget();
    surface.$('stop').after(this.recovery);
  }
  stock(){return !this.privateWorker&&this.adapter.lastChild.value==='stock';}
  sync(removal,busy){
    const {w,surface:s}=this,p=s.plate;
    const job=isSharedPlateJob(w.job)?w.job:null;
    const partner=p.partnerActive?.(),privateOn=p.privateActive?.(),sharedOn=p.sharedActive?.();
    const active=!!job||(removal?this.active:!!(partner||privateOn||sharedOn));
    const methods=[];
    if(!removal&&(p.partnerAvailable?.()||partner))methods.push(['aleph2','Runway Aleph 2'],['ltx_shot','LTX Shot Edit']);
    if(removal||p.sharedAvailable?.()||sharedOn)methods.push(['shared','Shared']);
    if(removal||p.privateAvailable?.()||privateOn)methods.push(['private','Private worker']);
    const key=JSON.stringify(methods);
    if(key!==this.methodsKey){
      this.methodsKey=key;
      this.menu.replaceChildren(...methods.map(([id,label])=>{
        const option=this.menu.ownerDocument.createElement('option');option.value=id;option.textContent=label;return option;
      }));
    }
    const method=removal?(this.privateWorker?'private':'shared'):partner||(privateOn?'private':sharedOn?'shared':methods[0]?.[0]);
    if(method&&this.menu.value!==method)this.menu.value=method;
    this.menu.disabled=busy;
    this.menu.hidden=!active;
    this.target.hidden=!!p.inline||!!p.legacyH3Remove?.()||!(job||(!removal?methods.length:
      local(w)&&['full','targeted'].includes(w.state.mode)));
    this.local.disabled=this.cloud.disabled=busy;
    this.local.setAttribute('aria-pressed',String(!active));this.cloud.setAttribute('aria-pressed',String(active));
    this.adapter.hidden=!(active&&removal&&!this.privateWorker&&w.state.mode==='targeted');
    this.adapter.lastChild.disabled=busy;
    if(job)this.adapter.lastChild.value=job.stock?'stock':'pinned';
    this.recovery.hidden=!job?.uncertain;
    this.recovery.firstChild.disabled=this.recovery.lastChild.disabled=!!this.recovering;
    s.$('setup').hidden=!p.inline&&active&&(!removal||w.editor.stage==='render');
    if(removal&&active&&!busy&&w.editor.stage==='render'){
      s.$('run').textContent='Review Cloud render';
      s.$('run').disabled=false;
    }
    if(removal){
      s.$('stop').textContent=job?.state==='running'&&!this.privateWorker?'Open Cloud queue':'Cancel run';
      s.$('stop').disabled=!!job&&(job.uncertain||job.state==='canceling'||w.submitting);
    }
  }
  review(plan,report){
    const w=this.w,doc=w.page.ownerDocument,dialog=doc.createElement('dialog');
    this.dialog=dialog;
    dialog.className='zh3-confirm';dialog.setAttribute('aria-label','Review Cloud plate');
    const add=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;dialog.append(el);return el;};
    add('strong','Comfy Cloud · LTX 2.5');
    if(report.private)add('p','Private worker at '+report.endpoint);
    add('h2',plan.mode==='full'?'Full clean plate':'Masked removal');
    add('p',plan.source.split(/[\\/]/).at(-1)+' · frames '+plan.start+'–'+(plan.start+plan.count-1)+' · '+Number(plan.fps.toFixed(3))+' fps');
    add('p',plan.width+' × '+plan.height+' processing · SDR · seed '+plan.seed+' · '+report.padded+' inference frames');
    add('p',plan.stock?'Cloud stock Obscura may differ from Studio Obscura v1.':plan.mode==='targeted'?'Studio Obscura v1':'LTX 2.5 Clean Plate');
    add('p',plan.prompt);
    const media=plan.mode==='targeted'?'silent clip, removal mask and '+plan.anchors.length+' clean frame(s)':'silent clip';
    add('p','Upload the '+media+' ('+(report.sharedBytes/1048576).toFixed(1)+' MB), prompt and workflow to '+(report.private?'your private worker as lossless float32 guides':'your shared Comfy workspace as 8-bit guides')+'. Original size and audio are restored locally.');
    if(report.private)add('small','GPU time and model storage use credits. Storage charges can continue when the worker stops.');
    add('small','One job uses Comfy Credits. The final cost is unknown. Cancellation may still incur charges.');
    const actions=add('div','');
    for(const [value,label] of [['cancel','Cancel'],['send','Upload and spend credits']]){
      const button=doc.createElement('button');button.type='button';button.textContent=label;
      button.autofocus=value==='cancel';button.onclick=()=>dialog.close(value);actions.append(button);
    }
    return new Promise(resolve=>{
      dialog.addEventListener('close',()=>{dialog.remove();this.dialog=null;resolve(dialog.returnValue==='send');},{once:true});
      w.page.append(dialog);dialog.showModal();
    });
  }
  async generate(){
    const w=this.w,opened=w.openRequest;
    if(w.busy()||!this.active)return;
    if(w.validationError)return w.message(w.validationError);
    w.submitting=true;w.message('');w.render();
    w.$('progress-title').textContent='Checking Cloud and preparing the clip locally';
    w.$('progress-detail').textContent='Nothing has been uploaded or queued.';w.$('bar').removeAttribute('value');
    try{
      const privateWorker=!!this.privateWorker;
      const config=structuredClone(w.config()),graph=sharedPlatePlan(config,this.stock()),snapshot=JSON.stringify(graph);
      const current=()=>w.openRequest===opened&&privateWorker===!!this.privateWorker&&!w.page.hidden&&this.active&&!w.job&&!w.plate.usesVideoRunner()&&
        w.editor.stage==='render'&&snapshot===JSON.stringify(sharedPlatePlan(w.config(),this.stock()));
      if(!current())throw Error('Open Review and render to check this plate.');
      const report=await request(w,'/preflight',{graph});
      if(!current())throw Error('The plate changed. Review again.');
      if(!report.configured)throw Error(report.reason||'Check Comfy CLI sign-in and the Cloud models.');
      if(!!report.private!==privateWorker||graph.stock!==(report.adapter==='ltx23-obscura_remova.safetensors')||!/^[a-f0-9]{64}$/.test(report.fingerprint)||report.mode!==graph.mode||report.frames!==graph.count||
        report.width!==graph.width||report.height!==graph.height||report.seed!==graph.seed||report.fps!==graph.fps||
        (privateWorker?!(report.sharedMediaCount>=report.mediaCount):report.sharedMediaCount!==1+(graph.mode==='targeted'?1+graph.anchors.length:0))||!(report.sharedBytes>0))
        throw Error('Cloud review did not match the plate. Nothing was sent.');
      if(!await this.review(graph,report))return;
      if(!current())throw Error('The plate changed. Review again before sending.');
      const job={id:crypto.randomUUID(),backend:privateWorker?privateBackend:backend,stock:graph.stock,started:Date.now(),config,phase:'complete'};
      const stored=()=>JSON.parse(w.storage.getItem(w.storageKey)||'{}');
      if(w.storageKey&&(!w.storage||w.storage!==globalThis.localStorage||stored().job))
        throw Error('Check your existing plate render and enable browser storage before submitting.');
      w.job=job;
      try{
        if(w.save()===false||w.storageKey&&stored().job?.id!==job.id)throw Error();
      }catch{w.job=null;throw Error('Free browser storage before starting a paid render.');}
      w.$('progress-title').textContent='Submitting plate';w.$('progress-detail').textContent='Waiting for a receipt…';
      try{
        const result=await request(w,'/jobs/'+job.id,{graph,fingerprint:report.fingerprint,confirmUpload:true,confirmSpend:true});
        if(result.id!==job.id)throw Error('Missing receipt.');
      }catch(error){
        if([400,401,403,422].includes(error.status)){w.job=null;w.save();throw error;}
        job.uncertain=true;w.message('Checking the original receipt. Studio will not resubmit this render.');
      }
      w.save();
    }catch(error){w.message(error.message);}
    finally{w.submitting=false;w.render();if(isSharedPlateJob(w.job)&&!w.page.hidden)w.startPolling();}
  }
  async poll(){
    const w=this.w,job=w.job;
    if(!isSharedPlateJob(job)||w.polling||w.submitting||this.recovering)return;
    w.polling=true;
    try{
      const result=await request(w,'/jobs/'+encodeURIComponent(job.id));
      if(w.job!==job)return;
      if(result.id!==job.id)throw Error('Missing receipt.');
      if(['succeeded','canceled','failed'].includes(result.status)){
        if(result.status==='succeeded'){
          const output=result.file,exports=captureResultExports(output);
          const roles=paintoutOutputRoles({files:output.images,exports,config:job.config});
          if(!roles.sdrMaster)throw Error('Missing plate master.');
          w.result={...roles,file:roles.preview||roles.master,config:job.config,exports,saved:output.text?.join('\n')||'',sharedJobId:job.id};
          w.items=[w.result,...w.items.filter(item=>item.sharedJobId!==job.id)].slice(0,12);
        }
        w.stopPolling();w.job=null;w.save();w.message(result.message||'');w.render();
        if(result.status==='succeeded'&&!w.page.hidden)w.preview('result');
        return;
      }
      job.state=result.status;job.uncertain=result.status==='unknown'||!!result.canRecover;job.canRecover=!!result.canRecover;
      if(job.canRecover)w.stopPolling();
      w.$('progress-title').textContent=job.uncertain?'Check Cloud plate':'Comfy Cloud';
      w.$('progress-detail').textContent=result.message||'Checking receipt…';
      if(Number.isFinite(result.progress))w.$('bar').value=100*result.progress;else w.$('bar').removeAttribute('value');
      w.message(job.uncertain?result.message:'');
    }catch{
      if(w.job!==job)return;
      job.uncertain=true;w.message('Receipt unavailable. Check Cloud history before starting a new render.');
    }finally{w.polling=false;if(w.job===job)this.surface.sync();}
  }
  async recover(){
    const w=this.w,job=w.job;
    if(!isSharedPlateJob(job)||!job.uncertain||this.recovering||w.polling)return;
    this.recovering=true;this.surface.sync();
    try{
      if(job.canRecover)await request(w,'/jobs/'+encodeURIComponent(job.id)+'/recover',{});
      job.uncertain=job.canRecover=false;
    }catch(error){w.message(error.message);}
    finally{this.recovering=false;if(w.job===job){w.startPolling();void this.poll();}}
  }
  forget(){
    const w=this.w;
    if(!isSharedPlateJob(w.job)||!w.job.uncertain||this.recovering||
      !globalThis.confirm('Stop tracking? This job may still use credits. Check Comfy Cloud history before submitting again.'))return;
    w.stopPolling();w.job=null;w.save();w.render();w.message('Tracking stopped. Check Comfy Cloud history.');
  }
  async cancel(){
    const w=this.w,job=w.job;
    if(!isSharedPlateJob(job)||job.uncertain||w.submitting)return;
    if(job.state==='running'&&job.backend!==privateBackend){
      globalThis.open?.('https://cloud.comfy.org/','_blank','noopener,noreferrer');
      w.message('Stop the running job in Comfy Cloud. Closing Studio does not stop billing.');return;
    }
    if(!globalThis.confirm('Request cancellation of this render? Work already done may use credits.'))return;
    try{await request(w,'/jobs/'+encodeURIComponent(job.id)+'/cancel',{});await this.poll();}
    catch{if(w.job===job)w.message('Cancellation unconfirmed. Check Comfy Cloud history.');}
  }
}
