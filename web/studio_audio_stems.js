import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';

import {hasCreditSession} from './studio_credit_session.js';
import {submitPartnerGraph} from './studio_partner_queue.js';
import {recoverCredits} from './director_cloud.js';

const partner='ByteDanceSeedAudio15StemSeparation';
const cloudRoles=['vocals','effects','music'];
const cloudHost=ui=>ui.owner.studio?.host?.kind==='comfy'&&!ui.owner.studio?.aeSession&&
  ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname)&&
  new URL(ui.api.apiURL('/upload/image'),location.href).origin===location.origin;
export function cloudStemRate(info){
  const node=info?.[partner],save=info?.ZuraSaveDialogueStems;
  if(!node?.api_node||node.input?.required?.audio?.[0]!=='AUDIO'||node.input?.required?.seed?.[0]!=='INT'||
      node.output?.length!==3||node.output_name?.length!==3||!save?.output_node||!info.LoadAudio||
      cloudRoles.some((role,i)=>node.output_name[i]!==role||node.output[i]!=='AUDIO'||save.input?.required?.[role]?.[0]!=='AUDIO'))
    throw Error('Enable partner nodes and update Zura Nodes and ComfyUI to use ByteDance Seed Audio 1.5.');
  let badge;
  try{badge=JSON.parse(node.price_badge?.expr);}catch{}
  if(badge?.type!=='usd'||!Number.isFinite(badge.usd)||badge.usd<=0||badge.format?.suffix!=='/minute')
    throw Error('ComfyUI did not provide a per-minute price. Check setup before using Cloud.');
  return badge.usd;
}
export function buildCloudStemGraph(audio,seed=42,sourceHash){
  if(typeof audio!=='string'||!audio||!Number.isSafeInteger(seed)||seed<0||seed>2147483647)throw Error('Check the source track and run settings.');
  return {
    source:{class_type:'LoadAudio',inputs:{audio},_meta:{title:'Load source audio'}},
    split:{class_type:partner,inputs:{audio:['source',0],seed},_meta:{title:'Separate vocals, effects and music with ByteDance'}},
    save:{class_type:'ZuraSaveDialogueStems',inputs:{vocals:['split',0],effects:['split',1],music:['split',2],
      ...(/^[a-f0-9]{64}$/.test(sourceHash)?{source_sha256:sourceHash}:{})},_meta:{title:'Save three WAV stems'}},
  };
}

const key='zura-stem-separation-v1';
const roles=['vocals','instrumental'];
export const DEFAULT_STEM_OVERLAP=8;
export function buildStemGraph(audio,overlap=DEFAULT_STEM_OVERLAP){
  if(typeof audio!=='string'||!audio||!Number.isInteger(overlap)||overlap<1||overlap>16)throw Error('Choose audio and an overlap from 1 to 16.');
  return {
    source:{class_type:'LoadAudio',inputs:{audio},_meta:{title:'Load source audio'}},
    split:{class_type:'ZuraSplitAudioStems',inputs:{audio:['source',0],overlap},_meta:{title:'Separate vocals and instrumental'}},
    save:{class_type:'ZuraSaveAudioStems',inputs:{vocals:['split',0],instrumental:['split',1]},_meta:{title:'Save both WAV stems'}},
  };
}
export function parseStemOutput(entry,cloud=false){
  const expected=cloud?cloudRoles:roles;
  const files=entry?.outputs?.save?.audio;
  if(!Array.isArray(files)||files.length!==expected.length)return null;
  return files.every((file,i)=>file?.type==='output'&&file.filename===expected[i]+'.wav'&&file.subfolder===files[0].subfolder)?files:null;
}

const pairRoles=['dialogue','backing'];
function validPair(files,original){
  return original?.length===3&&Array.isArray(files)&&files.length===2&&files.every((f,i)=>
    f?.filename===pairRoles[i]+'.wav'&&f.type==='output'&&f.subfolder===original[0].subfolder+'/original_mix');
}

export class StemWorkspace{
  constructor(owner){
    this.owner=owner;this.api=owner.api;this.storage=owner.storage;
    try{
      const saved=JSON.parse(this.storage.getItem(key)||'{}');
      this.job=saved.job;this.pendingSubmission=saved.pendingSubmission;
      this.result=saved.result;this.resultPromptId=saved.resultPromptId;
      this.canRefine=!!saved.canRefine;
      if(validPair(saved.pair,this.result))this.pair=saved.pair;
    }catch{}
    this.cloud=!!(this.job?.config?.comfyCredits||this.pendingSubmission?.config?.comfyCredits);
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.page=owner.root.ownerDocument.createElement('section');this.page.className='zstem-page';
    this.page.innerHTML=`<div class="zstem-content"><h2>Separate stems</h2>
      <div data-stem="target" class="zh3-target" role="group" aria-label="Audio separation location">
        <button data-stem="local" type="button" aria-pressed="true">Local</button>
        <button data-stem="cloud" type="button" aria-pressed="false" title="Use ByteDance Seed Audio 1.5 with Comfy Credits">Cloud</button>
      </div>
      <p data-stem="description"></p>
      <form class="zstem-form">
        <div class="zstem-source">
          <button type="button" data-stem="choose" aria-describedby="zstem-formats zstem-track">Choose audio file</button>
          <input data-stem="file" type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.aif,.aiff" aria-label="Source audio" hidden>
          <span data-stem="track" id="zstem-track" role="status"></span>
          <small id="zstem-formats" data-stem="formats">Up to 10 minutes and 100 MB. WAV, MP3, FLAC, M4A, AAC, OGG, AIF or AIFF.</small>
        </div>
        <button class="gs-primary" data-stem="run" type="submit" disabled>Separate stems</button>
      </form>
      <p data-stem="setup" role="status">Checking model setup…</p>
      <details><summary>Model setup</summary>
        <p>Install the optional runtime from the Zura Nodes stem-separation guide. Check the model’s terms before downloading.</p>
        <p><a target="_blank" rel="noopener noreferrer" href="https://huggingface.co/GaboxR67/MelBandRoformers/blob/d80e1b4/melbandroformers/vocals/voc_fv4.ckpt">Original Gabox FV4 checkpoint</a> · Put <code>voc_fv4.ckpt</code> in <code>ComfyUI/models/audio_separation</code>.</p>
        <p>Install <code>bs-roformer==0.4.1</code> using ComfyUI’s Python, then restart ComfyUI.</p>
        <button data-stem="check" type="button">Check setup</button>
      </details>
      <div data-stem="progress" hidden><strong data-stem="progress-title"></strong> <span data-stem="progress-detail"></span>
        <progress data-stem="bar" aria-label="Audio separation progress"></progress>
        <button data-stem="cancel" type="button">Cancel</button></div>
      <button type="button" data-stem="release" hidden>Stop tracking</button>
      <p data-stem="message" role="status" aria-live="polite"></p>
      <div data-stem="result" class="zstem-results" hidden>${[...roles,...cloudRoles.slice(1),...pairRoles].map(role=>`<section data-role="${role}"><h3>${role[0].toUpperCase()+role.slice(1)}</h3><audio controls preload="none" aria-label="Preview ${role}"></audio><a>Download WAV</a></section>`).join('')}</div>
      <div data-stem="refinement" hidden>
        <button type="button" data-stem="refine">Create dialogue + backing</button>
        <p>Use the original mix to make two extra WAVs locally. Backing includes music and effects. No extra credits.</p>
      </div>
    </div>`;
    owner.root.append(this.page);
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();void this.generate();};
    this.$('local').onclick=()=>this.select(false);
    this.$('cloud').onclick=()=>this.select(true);
    this.$('release').onclick=()=>{
      if(!this.uncertain||this.submitting||!globalThis.confirm('Stop tracking this request? It may still use credits. Check ComfyUI history before running again.'))return;
      this.stopPolling();this.pendingSubmission=this.job=null;this.uncertain=false;this.save();this.render();
      this.message('Tracking stopped. Check ComfyUI history before starting another paid run.');
    };
    this.$('choose').onclick=()=>this.$('file').click();
    this.$('file').onchange=()=>this.render();
    this.$('check').onclick=()=>void this.check();
    this.$('cancel').onclick=()=>void this.cancel();
    this.$('refine').onclick=()=>void this.refine();
  }
  $(name){return this.page.querySelector('[data-stem="'+name+'"]');}
  save(){try{this.storage.setItem(key,JSON.stringify({job:this.job,pendingSubmission:this.pendingSubmission,result:this.result,resultPromptId:this.resultPromptId,canRefine:this.canRefine,pair:this.pair}));return true;}catch{return false;}}
  async refine(){
    if(this.busy()||this.pair||!this.canRefine||!this.resultPromptId||this.result?.length!==3||!cloudHost(this))return;
    const id=this.resultPromptId;
    this.refining=true;this.message('Creating two WAVs locally…');this.render();
    try{
      const {audio}=await this.fetch('/zura/audio/stems/refine',{prompt_id:id});
      if(this.resultPromptId!==id)return;
      if(!validPair(audio,this.result))throw Error('No complete pair was returned. The original stems are still available.');
      this.pair=audio;this.save();
      this.message('Dialogue and backing are ready. The three original Cloud stems are unchanged.');
    }catch(error){this.message(error.message||'Could not create the pair. The original stems are still available.');}
    finally{this.refining=false;this.render();}
  }
  message(value){this.$('message').textContent=value;}
  async fetch(path,body){
    const response=await this.api.fetchApi(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok){const error=await response.json().catch(()=>({}));throw Object.assign(Error(error.error?.message||error.error||'ComfyUI could not complete this request.'),{status:response.status});}
    return response.json();
  }
  select(cloud){
    if(this.busy()||this.cloud===cloud||cloud&&!cloudHost(this))return;
    this.cloud=cloud;this.creditSession=undefined;this.ready=false;this.message('');
    void this.check();
  }
  open(){this.closed=false;void this.check();if(this.job||this.pendingSubmission)this.startPolling();this.render();}
  close(){this.closed=true;this.setupRequest=null;this.upload?.abort();this.stopPolling();}
  reset(){
    if(this.busy())return false;
    this.$('file').value='';
    this.result=this.resultPromptId=this.pair=null;this.canRefine=false;
    for(const audio of this.page.querySelectorAll('audio')){audio.pause();audio.removeAttribute('src');audio.load();}
    this.message('');this.save();this.render();
    return true;
  }
  get graphOverlap(){return DEFAULT_STEM_OVERLAP;}
  busy(){return Boolean(this.job||this.pendingSubmission||this.submitting||this.reviewing||this.refining);}
  applySetupPlan(plan){
    if(this.cloud)return;
    this.setupRequest=null;
    this.ready=plan?.id==='audio_stems'&&plan.state==='ready'&&plan.files?.length===1&&plan.files[0].state==='ready';
    this.$('setup').textContent=this.ready?'Gabox FV4 is ready.':(plan?.reason||'Open Setup to check the model and audio runtime.');
    this.render();
  }
  async check(){
    const token=this.setupRequest={};
    const shared=this.owner.root.hasAttribute('data-zs-setup');
    this.page.querySelector('details').hidden=shared||this.cloud;
    if(this.cloud){
      this.ready=false;this.creditSession=undefined;this.setupReason='Checking Comfy Credits and audio nodes…';this.render();
      try{
        if(!cloudHost(this))throw Error('Open Studio on the local ComfyUI computer to use Cloud.');
        const [session,...parts]=await Promise.all([hasCreditSession(this.api),...[partner,'LoadAudio','ZuraSaveDialogueStems'].map(type=>this.fetch('/object_info/'+type))]);
        if(token!==this.setupRequest)return;
        this.rate=cloudStemRate(Object.assign({},...parts));this.creditSession=session;this.ready=session;
        this.setupReason=session?'Comfy Credits · $'+this.rate+' USD per minute. Review the estimate before sending.':'Sign in to ComfyUI to use Comfy Credits.';
      }catch(error){
        if(token!==this.setupRequest)return;
        this.setupReason=error.status===404?'Enable partner nodes and restart ComfyUI with the latest Zura Nodes.':error.message;
      }
      this.render();return;
    }
    this.$('setup').textContent='Checking local setup…';
    this.ready=false;this.render();
    try{
      const state=await this.fetch(shared?'/zura/studio/setup-plan/audio_stems':'/zura/audio/stems/readiness');
      if(token!==this.setupRequest)return;
      if(shared)return this.applySetupPlan(state);
      this.ready=Boolean(state.checkpoint&&state.dependencies);
      this.$('setup').textContent=this.ready?'Gabox FV4 is ready.':!state.checkpoint?'Model not installed. Open Model setup to get the checkpoint.':'Optional Python runtime not installed. Open Model setup.';
    }catch{if(token!==this.setupRequest)return;this.ready=false;this.$('setup').textContent='Could not check setup. Confirm the Zura Nodes backend is running.';}
    this.render();
  }
  async generate(){
    if(this.busy())return;
    if(this.cloud&&this.creditSession===false){
      if(this.owner.sharedSetup?.signInToComfy)return this.owner.sharedSetup.signInToComfy();
      return this.check();
    }
    if(!this.ready||this.cloud&&!cloudHost(this))return;
    const file=this.$('file').files[0],overlap=DEFAULT_STEM_OVERLAP;
    if(!file||file.size>100*1024*1024){this.message('Choose an audio file up to 100 MB.');return;}
    const upload=new AbortController();this.upload=upload;
    this.submitAttempt=upload;this.submitting=true;this.message('');this.$('progress-title').textContent='Uploading audio to ComfyUI…';this.render();
    try{
      const ext=file.name.match(/\.(wav|mp3|flac|m4a|aac|ogg|aiff?)$/i)?.[1].toLowerCase();
      if(this.cloud&&!ext)throw Error('Choose a supported audio file.');
      const filename=this.cloud?crypto.randomUUID()+'.'+ext:file.name;
      const form=new FormData();form.append('image',file,filename);form.append('subfolder','zura_stem_inputs');form.append('type','input');
      const response=await this.api.fetchApi('/upload/image',{method:'POST',body:form,signal:upload.signal,...(this.cloud?{mode:'same-origin',redirect:'error'}:{})});
      if(!response.ok)throw Error('ComfyUI could not accept the audio file.');
      const asset=await response.json();
      upload.signal.throwIfAborted();this.upload=null;
      if(asset.type!=='input'||asset.subfolder!=='zura_stem_inputs'||typeof asset.name!=='string'||!asset.name||/[\\/]/.test(asset.name))throw Error('ComfyUI did not return the uploaded audio.');
      const route=asset.subfolder+'/'+asset.name;
      if(this.cloud){
        if(asset.name!==filename)throw Error('The uploaded track changed. Choose it again.');
        this.$('progress-title').textContent='Checking audio duration locally…';
        const {seconds,bytes,sha256}=await this.fetch('/zura/audio/stems/inspect',{name:asset.name});
        if(!Number.isFinite(seconds)||seconds<2||seconds>360||bytes!==file.size)throw Error('Choose a 2 second to 6 minute track.');
        const seed=crypto.getRandomValues(new Uint32Array(1))[0]&0x7fffffff;
        const current=()=>!this.closed&&this.owner.mode==='audio'&&this.cloud&&this.$('file').files[0]===file&&this.submitAttempt===upload;
        if(!current())return;
        this.submitting=false;
        await submitPartnerGraph(this,{graph:buildCloudStemGraph(route,seed,sha256),config:{source:route,seed,seconds},current,storageKey:key,
          title:'ByteDance Seed Audio 1.5',
          summary:'Separate '+seconds.toFixed(2)+' seconds into three WAV files for vocals, sound effects and music.',
          media:file.name+' · ComfyUI sends an MP3 copy of the full track to ByteDance. Songs may be rejected.',
          price:'Estimated $'+(seconds/60*this.rate).toFixed(4)+' USD at $'+this.rate+' per minute, paid with Comfy Credits.'});
        return;
      }
      await submitOwnedGraph(this,buildStemGraph(route,overlap),{source:route,overlap},'none',{zura_audio:true},{prepareDelivery:false});
    }catch(error){this.message(upload.signal.aborted?'Audio upload cancelled.':error.message||'Could not start separation.');}
    finally{if(this.submitAttempt===upload){this.upload=this.submitAttempt=null;this.submitting=false;this.render();}}
  }
  startPolling(){if(!this.closed&&!this.timer){this.timer=setInterval(()=>void this.poll(),1400);void this.poll();}}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async cancel(){
    if(this.upload){this.upload.abort();return;}
    if(this.pendingSubmission?.config?.comfyCredits)return;
    if(this.job?.config?.comfyCredits&&!globalThis.confirm('Cancel this ComfyUI run? ByteDance may still finish processing and charge credits.'))return;
    if(this.pendingSubmission&&!this.job){this.pendingSubmission.cancelRequested=true;this.save();this.render();return;}
    await cancelOwnedJob(this);
  }
  async poll(){
    if(this.polling)return;
    if(this.pendingSubmission?.config?.comfyCredits&&!this.job){
      await recoverCredits(this);this.uncertain=!!this.pendingSubmission;this.render();return;
    }
    if(this.pendingSubmission&&!this.job){
      const pending=this.pendingSubmission;
      await recoverOwnedSubmission(this);
      if(pending.cancelRequested&&this.job)await cancelOwnedJob(this);
      return;
    }
    const job=this.job;if(!job)return;
    this.polling=true;
    try{
      const entry=(await this.fetch('/history/'+encodeURIComponent(job.id)))?.[job.id];
      if(this.job!==job)return;
      if(entry?.status?.completed||entry?.status?.status_str==='error'){
        const files=entry.status.status_str==='success'?parseStemOutput(entry,job.config?.comfyCredits):null;
        if(files){
          this.result=files;this.resultPromptId=job.id;this.pair=null;
          this.canRefine=!!job.config?.comfyCredits&&entry.outputs.save.stem_hashes?.length===3;
        }
        this.job=null;this.uncertain=false;this.stopPolling();this.save();
        const error=entry.status.messages?.find(row=>row[0]==='execution_error')?.[1]?.exception_message;
        if(job.config?.comfyCredits)this.message(files?'Saved the vocals, effects and music WAVs locally.':error||(job.cancelPending?'Separation cancelled. Check Comfy usage for any charges.':'The job finished without all three stems. Check ComfyUI history before starting another run.'));
        else this.message(files?(job.cancelPending?'Separation finished before cancellation. Both WAV stems are available.':'Saved both WAV stems to the ComfyUI output folder.'):error||(job.cancelPending?'Separation cancelled.':'The run finished without both stems.'));
        this.render();return;
      }
      const queue=await this.fetch('/queue');if(this.job!==job)return;
      if(!Array.isArray(queue?.queue_running)||!Array.isArray(queue?.queue_pending))throw Error('ComfyUI queue is unavailable.');
      const running=queue.queue_running?.some(row=>row[1]===job.id),queued=queue.queue_pending?.some(row=>row[1]===job.id);
      if(running||queued){if(this.uncertain){this.uncertain=false;this.render();}delete job.missingSince;this.$('progress-title').textContent=job.cancelPending?'Cancelling…':running?'Separating audio…':'Queued';}
      if(!running&&!queued){
        if(job.config?.comfyCredits){
          this.uncertain=true;this.message('Could not confirm the paid job. Checking ComfyUI history without resubmitting.');this.render();return;
        }
        job.missingSince??=Date.now();
        if(Date.now()-job.missingSince>=6000){this.job=null;this.stopPolling();this.save();this.message(job.cancelPending?'Separation cancelled.':'The job left the queue. Check ComfyUI history.');this.render();}
      }
    }catch{this.message('Connection interrupted. Checking the existing run again.');}
    finally{this.polling=false;}
  }
  render(){
    const busy=this.busy(),signIn=this.cloud&&this.creditSession===false;
    if(signIn){this.ready=false;this.setupReason='Sign in to ComfyUI to use Comfy Credits.';}
    this.$('target').hidden=!cloudHost(this)&&!this.cloud;
    this.$('local').disabled=this.$('cloud').disabled=busy;
    this.$('local').setAttribute('aria-pressed',String(!this.cloud));
    this.$('cloud').setAttribute('aria-pressed',String(this.cloud));
    this.$('description').textContent=this.cloud?'ByteDance Seed Audio 1.5 separates dialogue, sound effects and music into three WAV files. Songs may be rejected.':'Gabox FV4 runs locally and saves vocals and instrumental as two WAV files.';
    this.$('formats').textContent=(this.cloud?'2 seconds to 6 minutes':'Up to 10 minutes')+' · 100 MB maximum. WAV, MP3, FLAC, M4A, AAC, OGG, AIF or AIFF.';
    this.$('run').textContent=this.cloud?(signIn?'Sign in to Comfy':'Review separation'):'Separate stems';
    if(this.cloud)this.$('setup').textContent=this.setupReason||'Checking Comfy Credits…';
    this.$('release').hidden=!this.uncertain||!busy||!!this.submitting;
    this.owner.sharedSetup?.sync();
    const file=this.$('file').files?.[0],tooLarge=file?.size>100*1024*1024;
    this.$('choose').textContent=file?'Replace audio file':'Choose audio file';
    const track=file?file.name+(tooLarge?' · File exceeds 100 MB. Choose a smaller file.':''):'';
    if(this.$('track').textContent!==track)this.$('track').textContent=track;
    this.$('run').disabled=busy||!signIn&&(!this.ready||!file||tooLarge);
    this.$('choose').disabled=this.$('file').disabled=busy;
    this.$('progress').hidden=!busy||!!this.refining;this.$('cancel').hidden=!this.upload&&!this.job&&!this.pendingSubmission;
    this.$('cancel').disabled=Boolean(this.pendingSubmission?.cancelRequested||this.job?.cancelPending&&!this.job?.cancelRetryAvailable);
    if(this.pendingSubmission?.config?.comfyCredits)this.$('cancel').hidden=true;
    if(this.cloud&&(this.job||this.pendingSubmission)&&!this.job?.cancelPending){
      this.$('progress-title').textContent=this.pendingSubmission?'Checking paid request…':'Separating audio…';
    }
    this.$('result').hidden=!this.result;
    this.$('refinement').hidden=!this.canRefine||this.result?.length!==3||!!this.pair||!cloudHost(this);
    this.$('refine').disabled=busy;
    this.$('refine').textContent=this.refining?'Creating a local pair…':'Create dialogue + backing';
    if(this.result){
      const available=this.pair?[...this.result,...this.pair]:this.result;
      this.$('result').querySelectorAll('section').forEach(section=>{
        const file=available.find(f=>f.filename===section.dataset.role+'.wav');
        section.hidden=!file;
        if(!file){const old=section.querySelector('audio');if(old.hasAttribute('src')){old.pause();old.removeAttribute('src');old.load();}return;}
        const url=this.api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder,type:'output'}));
        const audio=section.querySelector('audio'),link=section.querySelector('a');
        if(audio.getAttribute('src')!==url)audio.src=url;
        link.href=url;link.download=file.filename;
      });
    }
  }
}
