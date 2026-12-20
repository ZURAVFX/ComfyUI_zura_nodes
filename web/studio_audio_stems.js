import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';

const key='zura-stem-separation-v1';
const roles=['vocals','instrumental'];
const connectionWarning='Connection interrupted. Checking the existing run again.';
export const DEFAULT_STEM_OVERLAP=8;
export function buildStemGraph(audio,overlap=DEFAULT_STEM_OVERLAP){
  if(typeof audio!=='string'||!audio||!Number.isInteger(overlap)||overlap<1||overlap>16)throw Error('Choose audio and an overlap from 1 to 16.');
  return {
    source:{class_type:'LoadAudio',inputs:{audio},_meta:{title:'Load source audio'}},
    split:{class_type:'ZuraSplitAudioStems',inputs:{audio:['source',0],overlap},_meta:{title:'Separate vocals and instrumental'}},
    save:{class_type:'ZuraSaveAudioStems',inputs:{vocals:['split',0],instrumental:['split',1]},_meta:{title:'Save both WAV stems'}},
  };
}
export function parseStemOutput(entry){
  const files=entry?.outputs?.save?.audio;
  if(!Array.isArray(files)||files.length!==2)return null;
  return files.every((file,i)=>file?.type==='output'&&file.filename===roles[i]+'.wav')?files:null;
}

export class StemWorkspace{
  constructor(owner){
    this.owner=owner;this.api=owner.api;this.storage=owner.storage;
    try{const saved=JSON.parse(this.storage.getItem(key)||'{}');this.job=saved.job;this.pendingSubmission=saved.pendingSubmission;this.result=saved.result;this.resultPromptId=saved.resultPromptId;}catch{}
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.page=owner.root.ownerDocument.createElement('section');this.page.className='zstem-page';
    this.page.innerHTML=`<div class="zstem-content"><h2>Separate stems</h2>
      <p>Split a full track into two WAV files: vocals and instrumental. Gabox FV4 runs locally in ComfyUI.</p>
      <form class="zstem-form">
        <div class="zstem-source">
          <button type="button" data-stem="choose" aria-describedby="zstem-formats zstem-track">Choose audio file</button>
          <input data-stem="file" type="file" accept=".wav,.mp3,.flac,.m4a,.aac,.ogg,.aif,.aiff" aria-label="Source audio" hidden>
          <span data-stem="track" id="zstem-track" role="status"></span>
          <small id="zstem-formats">Up to 10 minutes and 100 MB. WAV, MP3, FLAC, M4A, AAC, OGG, AIF or AIFF.</small>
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
      <div data-stem="progress" hidden><strong data-stem="progress-title" role="status"></strong> <span data-stem="progress-detail"></span>
        <progress data-stem="bar" aria-label="Audio separation progress"></progress>
        <button data-stem="cancel" type="button">Cancel</button></div>
      <p data-stem="message" role="status" aria-live="polite"></p>
      <div data-stem="result" class="zstem-results" hidden>${roles.map(role=>`<section><h3>${role[0].toUpperCase()+role.slice(1)}</h3><audio controls preload="none" aria-label="Preview ${role}"></audio><a aria-label="Download ${role} WAV">Download WAV</a></section>`).join('')}</div>
    </div>`;
    owner.root.append(this.page);
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();void this.generate();};
    this.$('choose').onclick=()=>this.$('file').click();
    this.$('file').onchange=()=>this.render();
    this.$('check').onclick=()=>void this.check();
    this.$('cancel').onclick=()=>void this.cancel();
  }
  $(name){return this.page.querySelector('[data-stem="'+name+'"]');}
  save(){try{this.storage.setItem(key,JSON.stringify({job:this.job,pendingSubmission:this.pendingSubmission,result:this.result,resultPromptId:this.resultPromptId}));return true;}catch{return false;}}
  message(value){
    const node=this.$('message');
    if(node.textContent!==value)node.textContent=value;
  }
  async fetch(path,body){
    const response=await this.api.fetchApi(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    if(!response.ok){const error=await response.json().catch(()=>({}));throw Object.assign(Error(error.error?.message||error.error||'ComfyUI could not complete this request.'),{status:response.status});}
    return response.json();
  }
  open(){this.closed=false;void this.check();if(this.job||this.pendingSubmission)this.startPolling();this.render();}
  close(){this.closed=true;this.stopPolling();}
  reset(){
    if(this.busy())return false;
    this.$('file').value='';
    this.result=this.resultPromptId=null;
    for(const audio of this.page.querySelectorAll('audio')){audio.pause();audio.removeAttribute('src');audio.load();}
    this.message('');this.save();this.render();
    return true;
  }
  get graphOverlap(){return DEFAULT_STEM_OVERLAP;}
  busy(){return Boolean(this.job||this.pendingSubmission||this.submitting);}
  applySetupPlan(plan){
    this.setupRequest=null;
    this.ready=plan?.id==='audio_stems'&&plan.state==='ready'&&plan.files?.length===1&&plan.files[0].state==='ready';
    this.$('setup').textContent=this.ready?'Gabox FV4 is ready.':(plan?.reason||'Open Setup to check the model and audio runtime.');
    this.render();
  }
  async check(){
    const token=this.setupRequest={};
    const shared=this.owner.root.hasAttribute('data-zs-setup');
    this.page.querySelector('details').hidden=shared;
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
    if(this.busy()||!this.ready)return;
    const file=this.$('file').files[0],overlap=DEFAULT_STEM_OVERLAP;
    if(!file||file.size>100*1024*1024){this.message('Choose an audio file up to 100 MB.');return;}
    const upload=new AbortController();this.upload=upload;
    this.submitAttempt=upload;this.submitting=true;this.message('');this.$('progress-title').textContent='Uploading audio to ComfyUI…';this.render();
    try{
      const form=new FormData();form.append('image',file);form.append('subfolder','zura_stem_inputs');form.append('type','input');
      const response=await this.api.fetchApi('/upload/image',{method:'POST',body:form,signal:upload.signal});
      if(!response.ok)throw Error('ComfyUI could not accept the audio file.');
      const asset=await response.json();
      upload.signal.throwIfAborted();this.upload=null;
      if(asset.type!=='input'||asset.subfolder!=='zura_stem_inputs'||typeof asset.name!=='string'||!asset.name||/[\\/]/.test(asset.name))throw Error('ComfyUI did not return the uploaded audio.');
      const route=asset.subfolder+'/'+asset.name;
      await submitOwnedGraph(this,buildStemGraph(route,overlap),{source:route,overlap},'none',{zura_audio:true},{prepareDelivery:false});
    }catch(error){this.message(upload.signal.aborted?'Audio upload cancelled.':error.message||'Could not start separation.');}
    finally{if(this.submitAttempt===upload){this.upload=this.submitAttempt=null;this.submitting=false;this.render();}}
  }
  startPolling(){if(!this.closed&&!this.timer){this.timer=setInterval(()=>void this.poll(),1400);void this.poll();}}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async cancel(){
    if(this.upload){this.upload.abort();return;}
    if(this.pendingSubmission&&!this.job){this.pendingSubmission.cancelRequested=true;this.save();this.render();return;}
    await cancelOwnedJob(this);
  }
  async poll(){
    if(this.polling)return;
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
        const files=entry.status.status_str==='success'?parseStemOutput(entry):null;
        if(files){this.result=files;this.resultPromptId=job.id;}
        this.job=null;this.stopPolling();this.save();
        const error=entry.status.messages?.find(row=>row[0]==='execution_error')?.[1]?.exception_message;
        this.message(files?(job.cancelPending?'Separation finished before cancellation. Both WAV stems are available.':'Saved both WAV stems to the ComfyUI output folder.'):error||(job.cancelPending?'Separation cancelled.':'The run finished without both stems.'));
        this.render();return;
      }
      const queue=await this.fetch('/queue');if(this.job!==job)return;
      if(!Array.isArray(queue?.queue_running)||!Array.isArray(queue?.queue_pending))throw Error('ComfyUI queue is unavailable.');
      const running=queue.queue_running?.some(row=>row[1]===job.id),queued=queue.queue_pending?.some(row=>row[1]===job.id);
      if(running||queued){
        delete job.missingSince;
        if(this.$('message').textContent===connectionWarning)this.message('');
        const title=this.$('progress-title');
        const stage=job.cancelPending?'Cancelling…':running?'Separating audio…':'Queued';
        if(title.textContent!==stage)title.textContent=stage;
      }
      if(!running&&!queued){
        job.missingSince??=Date.now();
        if(Date.now()-job.missingSince>=6000){this.job=null;this.stopPolling();this.save();this.message(job.cancelPending?'Separation cancelled.':'The job left the queue. Check ComfyUI history.');this.render();}
      }
    }catch{
      if(this.job===job&&!(job.cancelRetryAvailable&&this.$('message').textContent))this.message(connectionWarning);
    }
    finally{this.polling=false;}
  }
  render(){
    const busy=this.busy();
    const file=this.$('file').files?.[0],tooLarge=file?.size>100*1024*1024;
    this.$('choose').textContent=file?'Replace audio file':'Choose audio file';
    const track=file?file.name+(tooLarge?' · File exceeds 100 MB. Choose a smaller file.':''):'';
    if(this.$('track').textContent!==track)this.$('track').textContent=track;
    this.$('run').disabled=busy||!this.ready||!file||tooLarge;
    this.$('choose').disabled=this.$('file').disabled=busy;
    this.$('progress').hidden=!busy;this.$('cancel').hidden=!this.upload&&!this.job&&!this.pendingSubmission;
    this.$('cancel').disabled=Boolean(this.pendingSubmission?.cancelRequested||this.job?.cancelPending&&!this.job?.cancelRetryAvailable);
    this.$('result').hidden=!this.result;
    if(this.result){
      this.$('result').querySelectorAll('section').forEach((section,i)=>{
        const file=this.result[i];
        const url=this.api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder,type:'output'}));
        const audio=section.querySelector('audio'),link=section.querySelector('a');
        if(audio.getAttribute('src')!==url)audio.src=url;
        link.href=url;link.download=file.filename;
      });
    }
  }
}
