import {PARTNER_MODES,partnerPlan,partnerRecipe,verifyPartner} from './studio_partner_recipes.js';
import {hasCreditSession} from './studio_credit_session.js';
import {recoverCredits} from './director_cloud.js';
import {cancelOwnedJob} from './studio_owned_jobs.js';
import {submitPartnerGraph} from './studio_partner_queue.js';

const supports=owner=>owner.studio.host?.kind==='comfy'&&!owner.studio.aeSession&&
  ['127.0.0.1','localhost','[::1]'].includes(globalThis.location?.hostname);
const basename=path=>String(path||'').split(/[\\/]/).pop();
const fileURL=(api,{filename,subfolder,type})=>api.apiURL('/view?'+new URLSearchParams({filename,subfolder,type}));
const fields=['start','count','size','duration','ratio','azimuth','elevation','distance','prompt','seed'];
const canvasRatios=['16:9','9:16','1:1','4:3','3:4','21:9','9:21'];
function cloudCanvas(workspace){
  const shape=workspace.mode==='black'?'source':workspace.canvasChoice?.shape;
  const preset=({landscape:'16:9',portrait:'9:16',square:'1:1',standard:'4:3',vertical:'3:4'})[shape];
  if(preset)return {ratio:preset};
  const {width,height}=(shape==='source'?workspace.source:workspace.dimensions?.())||{};
  if(!(width>0&&height>0))return {};
  const difference=ratio=>{
    const [w,h]=ratio.split(':');
    return Math.abs(Math.log((width/height)/(w/h)));
  };
  const ratio=canvasRatios.reduce((a,b)=>difference(a)<=difference(b)?a:b);
  return {ratio,approximate:difference(ratio)>.01};
}
const key=mode=>'zura-partner-v1:'+mode;
const saved=(storage,mode)=>{try{return JSON.parse(storage.getItem(key(mode)))||{};}catch{return {};}};
const selected=owner=>owner.mode==='video'?(owner.studio.config.workflow_mode==='motion'?'swap':owner.studio.config.workflow_mode):
  owner.mode==='panorama'?'camera':owner.mode==='switch_x'&&owner.switchX?.environment?'environment_swap':owner.mode;

function localDraft(o,mode){
  const s=o.studio;
  switch(mode){
    case 'swap':case 'relight':return {source:s.source,refs:mode==='swap'?s.references:[s.readyAsset].filter(Boolean),
      prompt:s.$('prompt')?.value||s.config.image_prompt,startTime:s.config.length_mode==='original'?0:s.config.start,
      seconds:s.config.length_mode==='original'?0:s.config.duration};
    case 'camera':{
      const {start,duration,product_orbit,orbit_arc}=o.panorama.config(),source=o.panorama.state.source;
      // The hosted camera's positive azimuth moves right. Local arcs start
      // half a sweep before centre and positive moves left.
      return {source,startTime:start,duration:source?duration:undefined,
        ...(product_orbit?{azimuth:-orbit_arc,prompt:''}:{prompt:o.panorama.$('prompt')?.value})};
    }
    case 'outpaint':return {source:o.outpaint.source,startTime:+o.outpaint.$('start').value,seconds:+o.outpaint.$('duration').value,
      ...cloudCanvas(o.outpaint),prompt:o.outpaint.$('prompt')?.value};
    case 'extend_length':return {source:o.extendLength.source,prompt:o.extendLength.prompt,startTime:o.extendLength.range?.start,
      seconds:o.extendLength.range?.duration,duration:o.extendLength.extension?.seconds};
    case 'hdr':{
      const tool=s.hdrTool,kind=tool.$('source-kind').value;
      return {source:kind==='own'?tool.ownAsset:kind==='upload'?s.source:null,start:+tool.$('start').value,count:+tool.$('count').value};
    }
    case 'switch_x':case 'environment_swap':{
      const c=o.switchX.config;return {source:c.source,refs:c.refs,prompt:c.prompt};
    }
    case 'watermark':{
      const c=o.watermark.state;return {source:c.source,refs:c.mask?[c.mask]:[],start:c.startFrame,count:c.frameCount};
    }
    case 'face_fix':return {source:o.face_fix.source?.path,start:o.face_fix.state.startFrame,count:o.face_fix.state.frameCount};
    default:return {};
  }
}

function field(doc,tag,attributes,label){
  const el=doc.createElement(tag);
  for(const [name,value] of Object.entries(attributes))el.setAttribute(name,value);
  const wrap=doc.createElement('label');wrap.textContent=label;wrap.append(el);
  return wrap;
}

class HostedShot{
  constructor(owner,mode){
    this.owner=owner;this.api=owner.api;this.storage=owner.storage;this.mode=mode;
    const r=this.recipe=PARTNER_MODES[mode],doc=owner.root.ownerDocument;
    this.page=doc.createElement('section');this.page.className='zpartner';this.page.hidden=true;
    this.page.innerHTML=`<div class="zpartner-screen">
      <button type="button" data-p="empty">Add source video</button>
      <video controls playsinline data-p="player" hidden></video>
      <div data-p="progress" hidden><strong data-p="progress-title">Checking job</strong>
      <progress data-p="bar"></progress><span data-p="progress-detail"></span>
      <button type="button" data-p="cancel">Cancel run</button><button type="button" data-p="forget" hidden>Stop tracking</button></div>
    </div>
    <form class="zpartner-form zc-prompt-card">
      <div class="zpartner-row"><strong data-p="title"></strong><span data-p="meta"></span>
        <button type="button" data-p="view" hidden>View source</button><a data-p="download" download hidden>Save master</a></div>
      <div class="zpartner-row">
        <input data-p="video" type="file" accept=".mp4,.mov,.mxf,.mkv,.avi,.webm" hidden>
        <button type="button" data-p="source">Add source video</button>
        <input data-p="files" type="file" hidden>
        <button type="button" data-p="add"></button><div data-p="refs"></div>
      </div>
      <textarea data-p="prompt" rows="2" maxlength="2000" aria-label="Direction"></textarea>
      <div class="zpartner-row" data-p="controls"><button class="gs-primary" data-p="run" type="submit">Review render</button></div>
      <p data-p="hint"></p><p data-p="message" role="status" aria-live="polite" hidden></p>
    </form>`;
    this.$('title').textContent=r.title+' · Comfy Credits';
    this.$('hint').textContent=r.hint;
    this.$('files').accept=r.mask?this.$('video').accept:'.png,.jpg,.jpeg,.webp';
    this.$('files').multiple=!!r.multiple;
    this.$('add').textContent=r.mask?'Add mask video':'Add '+r.image?.toLowerCase();
    this.$('add').hidden=!r.mask&&!r.image;
    this.$('prompt').hidden=['face_fix','watermark','hdr'].includes(mode);
    this.$('prompt').placeholder=({swap:'Describe who to replace, e.g. replace the person on the left with @Image1',relight:'Describe the lighting in your first frame',extend_length:'Describe what happens next',outpaint:'Describe the surroundings (optional)',camera:'Describe movement in the scene, or leave blank to freeze it'})[mode]||'Describe the new look or add a reference';
    const add=(id,label,min,max,value,step=1)=>{
      const opts=Array.isArray(min);
      const wrap=field(doc,opts?'select':'input',{'data-p':id,...(opts?{}:{type:'number',min,max,step,required:''})},label);
      if(opts)for(const name of min){
        const option=doc.createElement('option');option.textContent=option.value=name;wrap.lastChild.append(option);
      }else wrap.lastChild.value=value;
      this.$('run').before(wrap);
    };
    if(mode==='swap'){
      add('engine','Model',['MiniMax H3 Recast','MAGI-2']);
      const select=this.$('engine');
      [...select.querySelectorAll('option')].forEach((o,i)=>o.value=['recast','magi2'][i]);
      select.onchange=()=>{
        if(this.busy())return;
        this.swapEngine=select.value;
        this.recipe=partnerRecipe(mode,this.swapEngine);
        this.$('title').textContent=this.recipe.title+' · Comfy Credits';
        this.$('size').parentElement.hidden=this.swapEngine!=='recast';
        this.info=null;this.message('');void this.check();
      };
    }
    add('start',mode==='camera'?'Source frame':'Start frame',0,99999999,0);
    if(mode!=='camera')add('count','Frames',2,7200,120);
    if(mode==='face_fix'){
      this.$('run').insertAdjacentHTML('beforebegin','<label style="display:inline-flex;align-items:center;gap:6px"><input type="checkbox" data-p="protect-plate" style="width:1rem;height:1rem">Protect surrounding plate</label>');
      this.$('download').insertAdjacentHTML('afterend','<a data-p="provider" download hidden>Save original HitPaw video</a>');
    }
    if(r.sizes)add('size','Resolution',r.sizes);
    if(mode==='outpaint')add('ratio','Canvas',canvasRatios);
    if(['camera','extend_length'].includes(mode))add('duration',mode==='camera'?'Seconds':'Add seconds',1,15,5);
    if(mode==='camera'){
      add('azimuth','Orbit °',-360,360,45);add('elevation','Elevation °',-90,90,0);
      add('distance','Distance ×',.1,10,1,.05);
    }
    if(r.publisher==='minimax')add('seed','Seed',0,2147483647,42);
    this.refs=[];
    const previous=saved(this.storage,mode);
    this.job=previous.job;this.pendingSubmission=previous.pendingSubmission;this.result=previous.result;this.resultSelection=previous.resultSelection;
    if(mode==='face_fix')this.provider=previous.provider;
    this.$('empty').onclick=this.$('source').onclick=()=>this.$('video').click();
    this.$('add').onclick=()=>this.$('files').click();
    for(const id of ['video','files'])this.$(id).onchange=e=>{
      const files=Array.from(e.target.files);e.target.value='';
      if(files.length)void this.import(files,id==='video');
    };
    this.page.ondragover=e=>e.preventDefault();
    this.page.ondrop=e=>{
      e.preventDefault();const files=Array.from(e.dataTransfer.files);
      if(files.length)void this.import(files,!this.source||!r.image&&!r.mask||files[0].type.startsWith('video/')&&!r.mask);
    };
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();void this.run();};
    this.$('view').onclick=()=>this.display(!this.showResult);
    this.$('cancel').onclick=()=>this.cancel();
    this.$('forget').onclick=()=>{
      if(!this.pendingSubmission||this.submitting||!confirm('Stop tracking this request? It may still use credits. Check ComfyUI history before starting another.'))return;
      this.pendingSubmission=null;this.stopPolling();this.save();this.render();this.message('Check ComfyUI history before starting a new render.');
    };
    this.page.oninput=e=>{
      if(e.target===this.$('start')&&this.source){
        this.display(false);
      }
      this.render();
    };
    this.$('player').onplay=()=>{
      if(this.showResult||!this.source)return;
      const v=this.$('player'),{start,count}=this.config();
      if(v.currentTime<start/this.source.fps||v.currentTime>=(start+count)/this.source.fps)v.currentTime=start/this.source.fps;
    };
    this.page.querySelector('video').ontimeupdate=()=>{
      const v=this.$('player');if(this.showResult||!this.source||v.paused)return;
      const {start,count}=this.config();
      if(v.currentTime>=(start+count)/this.source.fps){v.pause();v.currentTime=start/this.source.fps;}
    };
    owner.root.append(this.page);
  }
  $(id){return this.page.querySelector('[data-p="'+id+'"]');}
  busy(){return !!(this.job||this.pendingSubmission||this.uploading||this.reviewing||this.submitting);}
  save(){
    try{this.storage.setItem(key(this.mode),JSON.stringify({job:this.job,pendingSubmission:this.pendingSubmission,result:this.result,provider:this.provider,resultSelection:this.resultSelection}));return true;}
    catch{return false;}
  }
  message(text){this.$('message').textContent=text||'';this.$('message').hidden=!text;}
  async fetch(path,body){
    const url=new URL(this.api.apiURL(path),location.href);
    if(!supports(this.owner)||url.origin!==location.origin)throw Error('Open Studio on the computer running ComfyUI.');
    const response=await this.api.fetchApi(path,{mode:'same-origin',redirect:'error',skipStatusRetry:true,
      ...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    const data=await response.json().catch(()=>null);
    if(!response.ok||!data)throw Error(data?.error?.message||data?.error||'Check your local ComfyUI connection.');
    return data;
  }
  async check(){
    const rev=this.checkToken={};this.issue='';this.creditSession=null;this.render();
    try{
      const kinds=[this.recipe.node,'ZuraPartnerClip','ZuraPartnerStill','ZuraPartnerDelivery'];
      const [auth,...rows]=await Promise.all([hasCreditSession(this.api),...kinds.map(k=>this.fetch('/object_info/'+k))]);
      const info=Object.assign({},...rows);
      await verifyPartner(this.mode,info,this.swapEngine);
      if(!kinds.every(k=>info[k]))throw Error('Update Zura Nodes and restart ComfyUI to load the cloud media tools.');
      if(this.checkToken===rev){this.info=info;this.creditSession=auth;}
    }catch(e){if(this.checkToken===rev)this.issue=e.message;}
    if(this.checkToken===rev)this.render();
  }
  async probe(item,kind){
    const file=typeof item==='string'?item:item?.file;
    if(!file)throw Error('Add the '+kind+' from this computer.');
    const data=await this.fetch('/zura/studio/partner/probe',{file,kind});
    return {...data,file,name:item?.name||data.name||basename(file)};
  }
  async upload(file,kind){
    const data=new FormData();data.append('image',file);data.append('type','input');data.append('subfolder','zura_partner');
    const res=await this.api.fetchApi('/upload/image',{method:'POST',body:data,mode:'same-origin',redirect:'error'});
    if(!res.ok)throw Error('ComfyUI could not import '+file.name+'.');
    const asset=await res.json();
    if(asset.type!=='input'||asset.subfolder!=='zura_partner'||!asset.name||/[\\/]/.test(asset.name))throw Error('Check the imported file.');
    return this.probe({name:file.name,file:asset.subfolder+'/'+asset.name},kind);
  }
  async import(files,main){
    if(this.busy())return;
    this.message('Checking media on this computer…');this.uploading=true;this.render();
    try{
      if(main&&files.length!==1)throw Error('Choose one video.');
      if(!main&&files.length+this.refs.length>(this.recipe.multiple?4:1))throw Error('Remove a reference before adding another.');
      const items=[];
      for(const f of files)items.push(await this.upload(f,main||this.recipe.mask?'video':'image'));
      if(main){
        this.setSource(items[0],{});this.retrySource=false;this.retryRefs=false;
        if(this.recipe.mask)this.refs=[];
      }else{this.refs.push(...items);this.retryRefs=false;}
      this.display(false);this.message('');
    }catch(e){this.message(e.message);}
    finally{this.uploading=false;this.render();}
  }
  setSource(s,draft){
    this.source=s;
    const start=draft.start??Math.round((draft.startTime||0)*s.fps);
    this.$('start').value=start;this.$('start').max=s.frames-1;
    if(this.$('count'))this.$('count').value=draft.count??(draft.seconds?Math.round(draft.seconds*s.fps):s.frames-start);
  }
  open(){
    this.page.hidden=false;this.closed=false;
    if(this.job||this.pendingSubmission)this.startPolling();
    void this.check();
    const sig=JSON.stringify(localDraft(this.owner,this.mode));
    if(!this.busy()&&(this.localSignature!==sig||this.retrySource||this.retryRefs)){
      const previous=this.localSignature&&JSON.parse(this.localSignature);
      this.localSignature=sig;
      void this.inherit(JSON.parse(sig),previous);
    }
    this.display(!!this.result&&(!this.source||this.showResult));this.render();
  }
  async inherit(draft,previous){
    // Diff Local snapshots, so a trim edit does not overwrite a Cloud prompt or reference.
    const changed=key=>!previous||JSON.stringify(previous[key])!==JSON.stringify(draft[key]);
    const newShot=changed('source'),loadSource=newShot||this.retrySource;
    // A replacement uploaded in Cloud is a separate shot until Local changes its source.
    if(!newShot&&this.source&&this.source.file!==(draft.source?.file||draft.source)){
      this.retrySource=false;this.retryRefs=false;
      return;
    }
    const loadRefs=newShot||changed('refs')||this.retryRefs;
    this.uploading=true;this.message('');
    if(newShot||changed('prompt'))this.$('prompt').value=draft.prompt||'';
    if(this.mode==='camera'&&Number.isFinite(draft.azimuth)&&(newShot||changed('azimuth'))){
      this.$('azimuth').value=draft.azimuth;
      this.message('Cloud starts from one frame and generates a new move. Check the orbit and product details.');
    }
    if(draft.ratio&&(newShot||changed('ratio')||changed('approximate'))){
      this.$('ratio').value=draft.ratio;
      if(draft.approximate)this.message('Cloud uses the closest available canvas, '+draft.ratio+'. Check the framing before rendering.');
    }
    if(Number.isFinite(draft.duration)&&(newShot||changed('duration'))){
      const seconds=Math.max(1,Math.min(15,Math.round(draft.duration)));
      this.$('duration').value=seconds;
      if(seconds!==draft.duration)this.message('Cloud uses 1–15 whole seconds. Check the adjusted duration of '+seconds+'s before rendering.');
    }
    if(loadSource)this.source=null;
    if(loadRefs)this.refs=[];
    this.retrySource=!!(loadSource&&draft.source);
    this.retryRefs=!!(loadRefs&&draft.refs?.length);
    try{
      if(this.retrySource){
        this.setSource(await this.probe(draft.source,'video'),draft);
        this.retrySource=false;
      }else if(this.source&&this.source.file===(draft.source?.file||draft.source)&&['start','count','startTime','seconds'].some(changed)){
        this.setSource(this.source,draft);
      }
      if(this.retryRefs){
        if(draft.refs.length>(this.recipe.multiple?4:1)){
          this.retryRefs=false;
          throw Error('Choose which references to use in Cloud. The local set is saved.');
        }
        const references=await Promise.all(draft.refs.map(item=>this.probe(item,this.recipe.mask?'video':'image')));
        this.refs=references;this.retryRefs=false;
      }
    }catch(e){this.message(e.message);}
    finally{this.uploading=false;this.display(!this.source&&!!this.result);this.render();}
  }
  selectionKey(){
    const source=this.source;
    if(!source?.sha256)return null;
    return JSON.stringify([source.sha256,this.$('start').value,this.$('count')?.value]);
  }
  labelDownloads(){
    const previous=!!this.source&&(!this.resultSelection||this.resultSelection!==this.selectionKey());
    this.$('download').textContent=previous?'Save previous master':'Save master';
    if(this.mode==='face_fix')this.$('provider').textContent=previous?'Save previous HitPaw video':'Save original HitPaw video';
    this.$('view').textContent=this.showResult?'View source':previous?'View previous result':'View result';
  }
  display(result){
    this.showResult=result&&!!this.result;
    const player=this.$('player'),ref=this.showResult?this.result?.preview:null;
    const url=ref?fileURL(this.api,ref):this.source?.preview_url?this.api.apiURL(this.source.preview_url):'';
    if(player.getAttribute('src')!==url){
      player.pause();if(url)player.src=url;else player.removeAttribute('src');
    }
    player.hidden=!!this.closed||!url;this.$('empty').hidden=!!url;
    this.$('view').hidden=!this.result||!this.source;this.labelDownloads();
    this.$('download').hidden=!this.result;
    if(this.result)this.$('download').href=fileURL(this.api,this.result);
    if(this.mode==='face_fix'){
      const raw=this.$('provider');
      raw.hidden=!this.provider;
      if(this.provider)raw.href=fileURL(this.api,this.provider);else raw.removeAttribute('href');
    }
    if(this.source&&!this.showResult){
      const frame=Number(this.$('start').value);
      if(Number.isInteger(frame)&&frame>=0&&frame<this.source.frames)player.currentTime=frame/this.source.fps;
    }
  }
  config(){
    const c={mode:this.mode,source:this.source,refs:this.refs,seed:42};
    if(this.mode==='face_fix')c.protectFacePlate=!!this.$('protect-plate').checked;
    for(const id of fields){
      const el=this.$(id);
      if(el)c[id]=el.type==='number'?el.value===''?NaN:Number(el.value):el.value;
    }
    if(this.mode==='swap')c.swapEngine=this.swapEngine??'recast';
    return c;
  }
  status(){
    if(this.issue)return {state:'missing',reason:this.issue};
    if(this.creditSession==null)return {state:'unverified',reason:'Checking Comfy Credits…'};
    if(!this.creditSession)return {state:'missing',signIn:true,reason:'Sign in to ComfyUI to use Comfy Credits.'};
    try{const plan=partnerPlan(this.config(),this.info);return {state:'ready',reason:plan.price};}
    catch(e){return {state:'missing',reason:e.message};}
  }
  render(){
    this.labelDownloads();
    const busy=this.busy(),s=this.source,status=this.status();
    const el=this.$('run');
    for(const input of this.page.querySelectorAll('button,input,textarea,select'))input.disabled=busy;
    this.$('source').textContent=s?s.name:'Add source video';
    this.$('meta').textContent=s?s.width+' × '+s.height+' · '+s.frames+' frames · '+Number(s.fps.toFixed(3))+' fps':'';
    this.$('add').hidden=(!this.recipe.image&&!this.recipe.mask)||this.refs.length>=(this.recipe.multiple?4:1);
    const list=this.$('refs');
    if(list.dataset.files!==JSON.stringify(this.refs)){
      list.dataset.files=JSON.stringify(this.refs);list.replaceChildren();
      this.refs.forEach((r,i)=>{
        const button=list.ownerDocument.createElement('button');button.type='button';
        button.textContent=(this.recipe.multiple?'@Image'+(i+1)+' · ':'')+r.name+' ×';
        if(!this.recipe.mask&&r.preview_url){
          const image=list.ownerDocument.createElement('img');image.alt='';image.src=this.api.apiURL(r.preview_url);button.prepend(image);
        }
        button.setAttribute('aria-label','Remove '+r.name);
        button.onclick=()=>{if(!this.busy()){this.refs.splice(i,1);this.render();}};list.append(button);
      });
    }
    el.disabled=busy||(!this.issue&&!status.signIn&&status.state!=='ready');
    el.textContent=this.reviewing?'Reviewing…':this.issue?'Check again':status.signIn?'Sign in to Comfy':'Review render';
    this.$('hint').textContent=busy?this.recipe.hint:this.recipe.hint+' '+status.reason;
    this.$('progress').hidden=!this.job&&!this.pendingSubmission;
    this.$('cancel').hidden=!this.job;this.$('cancel').disabled=!!this.job?.cancelPending&&!this.job?.cancelRetryAvailable;
    this.$('forget').hidden=!this.pendingSubmission||this.submitting;this.$('forget').disabled=this.submitting;
    if(!this.closed)this.owner.sharedSetup?.sync();
  }
  async run(){
    if(this.busy()||this.closed)return;
    if(this.issue)return this.check();
    if(!this.creditSession)return this.owner.sharedSetup.signInToComfy();
    try{
      const c=this.config(),snapshot=JSON.stringify(c),plan=partnerPlan(c,this.info);
      const current=()=>!this.closed&&this.owner.partner?.active===this&&snapshot===JSON.stringify(this.config());
      this.message('');
      await submitPartnerGraph(this,{...plan,config:{mode:this.mode,selectionKey:this.selectionKey(),...(c.protectFacePlate?{protectFacePlate:true}:{})},storageKey:key(this.mode),current});
    }catch(e){this.message(e.message);}
  }
  startPolling(){if(!this.closed&&!this.timer){this.timer=setInterval(()=>void this.poll(),2000);void this.poll();}}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async poll(){
    if(this.polling||this.closed||this.submitting)return;
    if(this.pendingSubmission&&!this.job){
      await recoverCredits(this);
      if(this.job)this.render();
      return;
    }
    const job=this.job;if(!job)return;
    this.polling=true;
    try{
      const entry=(await this.fetch('/history/'+encodeURIComponent(job.id)))?.[job.id];
      if(job!==this.job)return;
      if(!entry?.status?.completed&&entry?.status?.status_str!=='error'){
        this.$('progress-title').textContent=job.cancelPending?'Cancelling…':'Waiting for ComfyUI';
        const queue=await this.fetch('/queue');
        if(this.job!==job)return;
        const matches=row=>row[1]===job.id;
        if(queue.queue_running?.some(matches))this.$('progress-title').textContent=job.config?.protectFacePlate?'Checking the face track and restoring the shot':'Rendering on Cloud';
        else if(queue.queue_pending?.some(matches))this.$('progress-title').textContent='Queued';
        else if(Date.now()-job.started>15000){
          this.pendingSubmission=job;this.job=null;this.save();this.render();
          this.message('Check this render in ComfyUI history. It will not be resubmitted.');
        }
        return;
      }
      const file=entry.outputs?.save?.images?.[0];
      const provider=this.mode==='face_fix'&&entry.outputs?.save?.zura_provider?.[0];
      const raw=provider?.type==='output'&&provider.filename==='provider.mp4'?provider:null;
      this.job=null;this.stopPolling();
      if(entry.status.status_str==='success'&&file?.type==='output'&&file.preview?.type==='output'){
        if(this.mode==='face_fix')this.provider=raw;
        this.resultSelection=job.config?.selectionKey;this.result=file;this.display(true);
        const timing=file.timing;
        const note=timing?.sampling==='nearest'?' The provider changed cadence. Check repeated or skipped frames before tracking.':
          timing?.sampling==='trimmed_tail'?' Extra frames at the end were trimmed.':'';
        this.message((timing?'Saved '+timing.source_frames+' frames at '+timing.source_fps+' fps.':'Master saved to ComfyUI output.')+note);
      }else if(raw){
        this.resultSelection=job.config?.selectionKey;this.provider=raw;this.result=null;this.display(false);
        this.message('Plate protection failed. Save the original HitPaw video here. It may include held frames and has no source audio. No need to pay again.');
      }else if(job.config?.protectFacePlate&&entry.status.messages?.some(([kind,data])=>
        kind==='execution_error'&&data?.node_id==='source'&&data?.node_type==='ZuraPartnerClip')){
        this.message('Face check failed before sending to HitPaw. Try one clear, front-facing face, check the detector or turn off Protect surrounding plate.');
      }else this.message(job.cancelPending?'Cancelled. Check Comfy usage for any charges.':'No master was saved. Check the original job in ComfyUI history before retrying.');
      this.save();this.render();
    }catch{this.message('Reconnecting to the existing job…');}
    finally{this.polling=false;}
  }
  async cancel(){
    if(this.job&&confirm('Stop this job? Work already done may use credits.'))await cancelOwnedJob(this);
  }
  reset(){
    if(this.busy())return false;
    this.retrySource=false;this.retryRefs=false;
    this.result=null;this.resultSelection=null;this.provider=null;this.source=null;this.refs=[];this.$('prompt').value='';
    this.display(false);this.message('');this.save();this.render();return true;
  }
  close(){this.closed=true;this.checkToken=null;this.partnerDialog?.close('cancel');this.stopPolling();this.page.hidden=true;this.$('player').pause();}
}

export function partnerSwitcher(owner){
  if(!supports(owner))return null;
  const root=owner.root,target=root.ownerDocument.createElement('div'),views=new Map();
  target.className='zh3-target zpartner-target';target.hidden=true;
  target.setAttribute('role','group');target.setAttribute('aria-label','Render location');
  target.innerHTML='<button type="button">Local</button><button type="button">Cloud</button>';
  const [local,cloud]=target.children;
  const toolbar=root.ownerDocument.createElement('div');toolbar.className='zpartner-bar';toolbar.hidden=true;
  toolbar.append(target);root.querySelector('.gs-top').after(toolbar);
  const controller={
    sync(){
      const mode=selected(owner);
      const w=({camera:owner.panorama,switch_x:owner.switchX,environment_swap:owner.switchX,extend_length:owner.extendLength,hdr:owner.studio.hdrTool})[mode]||owner[mode];
      local.disabled=!!controller.active?.busy();
      cloud.disabled=!!((owner.mode==='video'&&(owner.studio.busy||owner.studio.project?.phase==='working'))||w?.job||w?.pendingSubmission||w?.uploading||w?.submitting);
      if(controller.mode!==mode){
        controller.close();controller.mode=mode;
        const history=saved(owner.storage,mode);
        if(Object.hasOwn(PARTNER_MODES,mode)&&(history.job||history.pendingSubmission))controller.open();
      }
      toolbar.hidden=target.hidden=!Object.hasOwn(PARTNER_MODES,mode);
      local.setAttribute('aria-pressed',String(!controller.active));cloud.setAttribute('aria-pressed',String(!!controller.active));
    },
    open(){
      const mode=selected(owner);
      if(!supports(owner)||!Object.hasOwn(PARTNER_MODES,mode)||controller.active||cloud.disabled)return;
      if(!views.has(mode))views.set(mode,new HostedShot(owner,mode));
      controller.active=views.get(mode);root.dataset.partner=mode;
      root.querySelectorAll('video,audio').forEach(el=>el.pause());
      controller.active.open();controller.sync();owner.sharedSetup?.sync();
    },
    close(){
      controller.active?.close();controller.active=null;delete root.dataset.partner;
      local.setAttribute('aria-pressed','true');cloud.setAttribute('aria-pressed','false');
    },
    dispose(){controller.close();controller.mode=null;for(const page of views.values())page.close();}
  };
  local.onclick=()=>{if(!controller.active?.busy()){controller.close();owner.sharedSetup?.sync();}};
  cloud.onclick=()=>controller.open();
  return controller;
}
