import {workspaceStorage} from './studio_storage.js';
import {openSwitchLightGraph} from './studio_switchlight_graph.js';
import {playbackFile} from './studio_delivery_formats.js';
import {waitForAttachmentPlayback} from './studio_composer_patterns.js';
import {bindSharedFrames,bindSharedTracking,submitSharedFrames,pollSharedFrames,cancelSharedFrames} from './studio_frames_shared.js';

const KEY='zura-switchlight-shared-v1';
const view=(api,file)=>api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type}));
const maxCount=source=>Math.min(200,Math.floor(448000000/(source.width*source.height)));
const frameTotal=source=>Math.round(source.duration*source.fps);

export function sharedSwitchLightPlan(c){
  const {source,start,frames:count,seed}=c;
  if(!source?.file)throw Error('Add a video to choose the range for normals.');
  const {width,height,fps}=source;
  if(![width,height].every(n=>Number.isSafeInteger(n)&&n>=64&&n<=4096&&n%2===0))
    throw Error('Use even dimensions between 64 and 4096 pixels.');
  if(!(Number.isFinite(fps)&&fps>=1&&fps<=120&&source.duration>0))throw Error('Use a constant frame rate from 1 to 120 fps.');
  if(!Number.isSafeInteger(start)||start<0||!Number.isSafeInteger(count)||count<2||count>maxCount(source)||start+count>frameTotal(source))
    throw Error('Choose 2 to '+maxCount(source)+' frames within this '+frameTotal(source)+'-frame video.');
  if(!Number.isSafeInteger(seed)||seed<0)throw Error('Choose a whole seed of zero or more.');
  return {graph:{switchlight:{source:source.file,width,height,fps,start,count,seed}},
    summary:[width+' × '+height,count+' frames at '+Number(fps.toFixed(4))+' fps','ProRes 4444'].join(' · '),
    modelLabel:'SwitchLight normals · NormalCrafter',mediaCount:1,mediaLabel:'silent clip',
    details:[source.name+' · Frames '+start+' to '+(start+count-1)+' (starting at 0)',
      'Normals only. Depth and roto stay bypassed.'],
    mediaNote:'Only the selected frames leave this computer. Studio restores any source audio locally.'};
}

export class SwitchLightCloud {
  constructor(owner){
    this.owner=owner;this.api=owner.api;this.studio=owner.studio;this.storage=workspaceStorage(owner);
    let saved={};try{saved=JSON.parse(this.storage.getItem(KEY))||{};}catch{}
    this.job=saved.job||null;this.source=saved.source||null;this.items=Array.isArray(saved.items)?saved.items.slice(0,12):[];
    const doc=owner.root.ownerDocument;
    this.page=doc.createElement('section');
    this.page.className='zsl-cloud';this.page.style.cssText='flex:1;min-height:0;min-width:0;overflow:auto';
    this.page.innerHTML=`<div class="zf-page" style="height:100%;box-sizing:border-box">
      <div class="zf-heading"><h2>SwitchLight normals</h2>
        <div class="zh3-target" role="group" aria-label="Render location">
          <button type="button" data-local aria-pressed="false" title="Open the local SwitchLight graph">Local</button>
          <button type="button" aria-pressed="true" data-location-cloud>Cloud</button>
        </div>
        <button type="button" data-source>View source</button>
        <select data-history aria-label="Previous normals passes" hidden></select>
        <a class="zc-tool" data-download hidden>Download master</a>
      </div>
      <div class="zf-viewer">
        <button type="button" class="zc-tool" data-empty style="position:absolute;inset:0;margin:auto;width:fit-content;height:fit-content">Add a source video</button>
        <video data-video controls playsinline hidden></video>
      </div>
      <form class="zf-composer zc-prompt-card">
        <div class="zs-progress-row" data-progress hidden>
          <strong data-progress-title>Checking render</strong>
          <button type="button" data-cancel>Cancel run</button>
          <button type="button" data-recover hidden>Retry recovery</button>
          <button type="button" data-receipt hidden>Clear tracking</button>
          <progress max="100" data-bar aria-label="Normals render progress"></progress>
          <span data-progress-detail></span>
        </div>
        <strong data-filename>NormalCrafter · Normals only</strong>
        <div class="zc-prompt-bottom"><div class="zc-prompt-tools">
          <input type="file" accept=".mp4,.mov,.mkv,.webm" data-file hidden/>
          <button type="button" class="zc-tool" data-pick>Add video</button>
          <button type="button" class="zc-tool" data-clear>Remove</button>
          <label class="zc-tool" data-silent-label hidden><input type="checkbox" data-silent/> Clip has no audio</label>
          <label class="zc-tool">Start frame <input type="number" data-start min="0" step="1" required style="width:7em"/></label>
          <label class="zc-tool">Frames <input type="number" data-count min="2" max="200" step="1" required style="width:6em"/></label>
          <label class="zc-tool">Seed <input type="number" data-seed min="0" max="9007199254740991" step="1" required style="width:9em"/></label>
        </div><div class="zc-prompt-submit">
          <button type="button" class="zc-tool" data-shared>Recheck cloud</button>
          <button type="submit" class="gs-primary" data-generate>Review render</button>
        </div></div>
        <p data-note></p><p data-message role="status" hidden></p>
      </form></div>`;
    owner.root.append(this.page);
    this.$('start').value=saved.start??0;this.$('count').value=saved.count??48;this.$('seed').value=saved.seed??42;
    bindSharedFrames(this,{plan:sharedSwitchLightPlan,key:KEY,label:'SwitchLight normals'});
    bindSharedTracking(this);this.sharedMode=true;
    this.$('location-cloud').onclick=()=>this.chooseLocation(true);
    this.$('local').onclick=()=>this.chooseLocation(false);
    this.$('empty').onclick=this.$('pick').onclick=()=>this.$('file').click();
    this.$('file').onchange=()=>{const file=this.$('file').files?.[0];this.$('file').value='';if(file)void this.upload(file);};
    this.$('source').onclick=()=>this.showSource();
    this.$('clear').onclick=()=>this.reset();
    this.$('cancel').onclick=()=>this.cancel();
    this.$('history').onchange=()=>this.showResult(this.items[Number(this.$('history').value)]);
    for(const key of ['start','count','seed'])this.$(key).oninput=()=>{this.save();this.render();};
    this.$('start').onchange=()=>this.showSource();
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();void this.generate();};
    this.render();this.renderHistory();
  }
  $(key){return this.page.querySelector('[data-'+key+']');}
  sharedAdmissionCurrent(){return !this.page.hidden;}
  chooseLocation(cloud){
    if(this.busy()||this.reviewing)return;
    this.sharedMode=cloud;this.sharedCheck=null;this.message('');this.render();
    if(cloud)void this.checkSharedConnection();
  }
  busy(){return !!(this.job||this.uploading||this.submitting);}
  recipe(){return {id:'switchlight',fps:this.source?.fps};}
  config(){
    const read=key=>this.$(key).value===''?null:Number(this.$(key).value);
    return {engine:'switchlight',source:this.source,start:read('start'),frames:read('count'),seed:read('seed')};
  }
  save(){
    const {start,frames,seed}=this.config();
    try{this.storage.setItem(KEY,JSON.stringify({source:this.source,job:this.job,items:this.items,start,count:frames,seed}));return true;}
    catch{this.message('Allow browser storage to track your render.');return false;}
  }
  message(text){this.$('message').textContent=text;this.$('message').hidden=!text;}
  elapsed(){return Math.floor((Date.now()-this.job.started)/1000)+'s elapsed';}
  open(){
    this.closed=false;
    if(this.job)this.startPolling();
    else if(this.sharedMode)void this.checkSharedConnection();
    if(this.source&&!this.items.length)this.showSource();
  }
  close(){
    this.closed=true;this.sharedCheck=null;this.sharedDialog?.close('cancel');this.stopPolling();
    this.uploadController?.abort();this.$('video').pause();
  }
  reset(){
    if(this.busy()||this.reviewing)return;
    this.source=null;this.$('start').value=0;this.$('count').value=48;
    this.$('video').pause();this.$('video').removeAttribute('src');this.$('video').hidden=true;
    this.$('download').hidden=true;this.$('empty').hidden=false;this.message('');this.save();this.render();
  }
  async upload(file){
    if(this.busy()||this.reviewing)return;
    const controller=this.uploadController=new AbortController();
    this.uploading=true;this.message('Loading the clip into local Studio…');this.render();
    try{
      const body=new FormData();body.append('file',file);
      const response=await this.api.fetchApi('/zura/studio/upload?kind=video',{method:'POST',body,signal:controller.signal,timeoutMs:300000});
      const source=await response.json();
      if(!response.ok||!source.file||!source.fps)throw Error(source.error||'Could not read the uploaded video and frame rate.');
      if(this.closed||controller.signal.aborted)return;
      this.source=source;this.$('start').value=0;this.$('count').value=Math.min(maxCount(source),frameTotal(source));
      this.message('');this.save();this.showSource();
    }catch(e){if(!this.closed)this.message(e.message);}
    finally{this.uploading=false;this.uploadController=null;this.render();}
  }
  async showSource(){
    const asset=this.source;
    if(!asset)return;
    this.$('history').value='';
    const sequence=this.previewRequest={};
    const current=()=>!this.closed&&this.source===asset&&this.previewRequest===sequence;
    this.$('download').hidden=true;this.$('empty').hidden=true;
    try{
      let url=asset.preview_url;
      if(asset.preview_file&&!url)url=await waitForAttachmentPlayback(async()=>{
        const res=await this.api.fetchApi('/zura/studio/assets/'+encodeURIComponent(asset.id)+'/preview');
        if(!res.ok)throw Error('Could not prepare the local preview.');
        return res.json();
      },current);
      if(!current())return;
      const parts=asset.file.split('/'),filename=parts.pop();
      const player=this.$('video');player.hidden=false;
      player.src=url?this.api.apiURL(url):view(this.api,{filename,subfolder:parts.join('/'),type:'input'});
      player.currentTime=Math.max(0,this.config().start/asset.fps);
    }catch(e){if(current())this.message(e.message);}
  }
  showResult(item){
    if(!item)return;
    this.previewRequest=null;this.$('empty').hidden=true;this.$('video').hidden=false;
    this.$('video').src=view(this.api,playbackFile(item.file));
    const link=this.$('download');link.hidden=false;link.href=view(this.api,item.file);link.download=item.file.filename;
  }
  renderHistory(){
    const history=this.$('history');history.replaceChildren();history.hidden=!this.items.length;
    const placeholder=this.page.ownerDocument.createElement('option');
    placeholder.value='';placeholder.textContent='Previous passes';placeholder.disabled=true;history.append(placeholder);
    this.items.forEach(({config},i)=>{
      const option=this.page.ownerDocument.createElement('option');option.value=i;
      option.textContent=config.source.name+' · '+config.start+'–'+(config.start+config.frames-1);
      history.append(option);
    });
    if(this.items.length)history.value='0';
    this.showResult(this.items[0]);
  }
  render(){
    const busy=this.busy(),locked=busy||this.reviewing,source=this.source,status=this.sharedStatus();
    this.$('source').hidden=this.$('clear').hidden=!source;
    this.$('pick').textContent=source?'Replace video':'Add video';
    this.$('filename').textContent=source?source.name+' · '+frameTotal(source)+' frames · First frame numbered 0':'NormalCrafter · Normals only';
    for(const key of ['pick','clear','empty','start','count','seed','file','shared','local'])this.$(key).disabled=!!locked;
    this.$('count').max=source?maxCount(source):200;
    this.$('progress').hidden=!this.job;
    this.$('cancel').disabled=this.submitting||!!this.job?.canRecover||!!this.job?.cancelPending;
    this.$('cancel').textContent=this.job?.remoteRunning?'Open Cloud queue':'Cancel run';
    this.$('recover').hidden=!this.job?.canRecover;this.$('receipt').hidden=!this.receiptMissing;
    this.$('local').setAttribute('aria-pressed',String(!this.sharedMode));
    this.$('filename').hidden=!this.sharedMode;
    this.$('video').parentElement.hidden=!this.sharedMode;
    this.$('history').hidden=!this.sharedMode||!this.items.length;
    this.$('clear').hidden=this.$('source').hidden=!this.sharedMode||!source;
    this.$('download').hidden=!this.sharedMode||!this.$('download').getAttribute('href')||!this.$('history').value;
    this.$('location-cloud').setAttribute('aria-pressed',String(this.sharedMode));
    this.$('location-cloud').disabled=!!locked;
    this.$('note').textContent=this.sharedMode?status.reason:'Open the editable normals workflow in ComfyUI. Select the video and range inside the graph.';
    for(const key of ['start','count','seed']){
      this.$(key).closest('label').hidden=!this.sharedMode;
      this.$(key).disabled=!this.sharedMode||!!locked;
    }
    this.$('pick').hidden=!this.sharedMode;
    this.$('silent-label').hidden=this.sharedMode;
    this.$('empty').hidden=!this.sharedMode||!!source||!!this.items.length;
    this.$('shared').hidden=!this.sharedMode||this.sharedConnection?.configured!==false;
    this.$('generate').disabled=!!locked||this.sharedMode&&status.state!=='ready';
    this.$('generate').textContent=!this.sharedMode?'Open local graph':this.reviewing?'Checking frames…':busy?'Processing…':'Review render';
    this.owner.sharedSetup?.sync();
  }
  generate(){return this.sharedMode?submitSharedFrames(this):this.graph().catch(e=>this.message(e.message));}
  cancel(){return cancelSharedFrames(this);}
  startPolling(){if(this.timer)return;this.timer=setInterval(()=>this.poll(),1500);void this.poll();}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  poll(){return pollSharedFrames(this);}
  graph(){return openSwitchLightGraph(this.studio.app||this.owner.app,this.studio,this.$('silent').checked);}
}
