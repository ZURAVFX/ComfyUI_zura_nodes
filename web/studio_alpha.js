import {bindVideoCredits,renderVideoCredits,submitVideoCredits,recoverVideoCredits,sharedUtilityJob,updateSharedUtility} from './studio_video_credits.js';
import {removableAttachment,setAttachmentVideoThumbnail} from './studio_composer_patterns.js';
import {openStudioGraph} from './studio_graph_view.js';
import {workspaceStorage} from './studio_storage.js';
import {ClipTrimmer} from './studio_trim.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {playbackFile} from './studio_delivery_formats.js';
import {installResultExportStyles} from './studio_result_exports.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {installOwnedExecuting,durationLabel} from './studio_progress.js';
import {alphaFusionAvailable,alphaProcessingSize,alphaVideoAvailability,alphaVideoValidation,alphaVideoOutput,buildAlphaVideoGraph} from './studio_alpha_recipes.js';

const KEY='zura-alpha-workspace-v1';
const initial=()=>({processingScale:.5,startFrame:0,frameCount:49,view:'source',seed:42});
const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const rate=fps=>String(Number(Number(fps||0).toFixed(3)));
const savedState=(storage,key)=>{try{return JSON.parse(storage.getItem(key))||{};}catch{return {};}};

// A mounted/cloud file can be very slow when the media player seeks through it
// at the same time as Chromium streams the multipart body. Read once in order,
// then share the local Blob. Keep large files on the bounded streaming path.
function readVideo(file,signal,progress){
  return new Promise((resolve,reject)=>{
    const reader=new FileReader();
    const abort=()=>reader.abort();
    signal.addEventListener('abort',abort,{once:true});
    reader.onloadend=()=>signal.removeEventListener('abort',abort);
    reader.onprogress=event=>progress(event.loaded);
    reader.onabort=()=>reject(signal.reason);
    reader.onerror=()=>reject(Error('Could not read this clip. Save a local copy and try again.'));
    reader.onload=()=>resolve(new Blob([reader.result],{type:file.type}));
    reader.readAsArrayBuffer(file);
  });
}

/** Automatic video matting, with source footage kept visible throughout a run. */
export class AlphaWorkspace {
  constructor(owner,{key=KEY,title='Extract alpha',kind='alpha'}={}){this.storage=workspaceStorage(owner);this.storageKey=key;this.title=title;this.kind=kind;
    this.owner=owner;this.api=owner.api;this.root=owner.root;this.app=owner.app;this.closed=true;this.disposed=false;
    const saved=savedState(this.storage,this.storageKey);this.state={...initial(),...saved};
    if(![1,.75,.5,.25].includes(Number(this.state.processingScale)))this.state.processingScale=.5;
    this.source=null;this.sourceInfo=null;this.result=saved.result||null;this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.revision=0;this.modelRevision=0;this.modelInfo=null;this.availability=null;this.submitting=false;this.picking=false;this.polling=false;
    const doc=this.root.ownerDocument;
    if(!doc.getElementById('zura-alpha-styles')){const link=doc.createElement('link');link.id='zura-alpha-styles';link.rel='stylesheet';link.href=new URL('./studio_alpha.css',import.meta.url).href;doc.head.append(link);}
    this.page=doc.createElement('section');this.page.className='zalpha-page';this.page.hidden=true;
    this.page.innerHTML=`<header class="zalpha-heading"><h2></h2><label class="zc-tool zalpha-view"><span>View</span><select data-view aria-label="Alpha preview"><option value="source">Source</option><option value="matte">Matte</option><option value="preview">Cutout</option></select></label></header>
      <div class="zalpha-viewer" aria-label="Alpha video preview"><video data-video controls playsinline preload="metadata" hidden></video><div data-still role="img" aria-label="Selected source frame" hidden></div><div data-empty class="zalpha-empty"><strong>Remove the background from a video</strong><span>Add a clip. Alpha Gen finds the foreground automatically.</span></div></div>
      <section data-progress class="zalpha-progress" role="status" aria-live="polite" hidden><div><strong data-progress-title>Preparing</strong><button type="button" data-cancel>Cancel run</button></div><progress data-bar max="100" aria-label="Alpha generation progress"></progress><span data-progress-detail></span></section>
      <details data-trim class="zalpha-trim" hidden><summary><span>Trim clip</span><span data-selection-range></span></summary><div class="zalpha-trim-panel" aria-label="Trim source clip"><div data-trimmer></div><div class="zalpha-trim-fields"><label>First frame<input type="number" data-start min="0" step="1" aria-label="First source frame"/></label><label>Frames<input type="number" data-count min="1" max="145" step="1" aria-label="Selected frame count"/></label><button type="button" data-full-clip>Use full clip</button></div></div></details>
      <div class="zalpha-composer zc-prompt-card"><div class="zalpha-attachments"><button type="button" class="zc-attachment" data-source>Add video</button><input type="file" data-source-file accept=".mp4,.mov,.mkv,.webm" hidden/><span data-source-meta></span><button type="button" data-clear-source aria-label="Remove source video" title="Remove source video" hidden>×</button></div>
        <p class="zalpha-description">Automatic foreground matte. No prompt or painted mask needed.</p>
        <div class="zc-prompt-bottom"><div class="zc-prompt-tools"><span class="zc-tool zalpha-model">LTX 2.5 · Alpha Gen</span><label class="zc-tool zalpha-scale"><span class="zc-sr-only">Processing resolution</span><select data-scale aria-label="Alpha processing resolution"><option value="1">Full resolution</option><option value="0.75">75% resolution</option><option value="0.5">50% resolution</option><option value="0.25">25% resolution</option></select></label><span data-size class="zalpha-size"></span><details data-model-downloads class="zc-tool-popup gs-model-help" hidden></details></div><div class="zalpha-actions"><button type="button" class="gs-primary" data-generate>Generate alpha</button></div></div>
        <p data-status class="zalpha-status" role="status" aria-live="polite"></p>
        <div data-exports class="zalpha-exports" hidden><a data-save-alpha download>Save transparent MOV</a><a data-save-matte download>Save matte</a><a data-save-sequence download hidden>Save matte frames</a><span>Original size and frame rate</span></div>
      </div>`;
    this.page.querySelector('h2').textContent=this.title;this.root.append(this.page);this.video=this.$('video');this.still=this.$('still');
    this.$('clear-source').remove();
    const {remove}=removableAttachment(this.$('source'),'Remove source video',()=>this.reset());
    remove.dataset.clearSource='';
    installResultExportStyles(this.page.ownerDocument);this.$('exports').classList.add('zc-result-exports');
    this.modelDownloads=new StudioModelDownloads(this.$('model-downloads'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.checkModels());this.modelDownloads.mountQuick(this.page.querySelector('.zalpha-composer'));this.modelDownloads.renderQuick();
    this.trimmer=new ClipTrimmer(this.$('trimmer'),{onCommit:range=>this.setTrim(range),onSeek:seconds=>this.seek(seconds)});
    this.$('source').onclick=()=>{if(this.source)this.showView('source');else this.$('source-file').click();};
    this.$('source-file').onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file)void this.uploadSource(file);};
    // The server's existing local picker grants access to just the selected
    // file. It also avoids the multipart size limit on Windows workstations.
    if(this.kind==='alpha'&&/Win/i.test(globalThis.navigator?.platform||'')&&
        ['localhost','127.0.0.1','[::1]'].includes(globalThis.location?.hostname)&&!owner.studio?.aeSession){
      const link=doc.createElement('button');link.type='button';link.textContent='Link local video';
      link.title='Read a video directly from this computer, including files over 2 GB';
      link.onclick=()=>void this.linkLocalVideo();this.localButton=link;
      this.$('source-file').after(link);
    }
    // Own file drops before ComfyUI can interpret video metadata as a graph.
    const button=this.$('source'),zone=this.kind==='alpha'?this.page:button.parentElement;
    const handleDrop=event=>{
      const data=event.dataTransfer;
      if(!data||(!data.files?.length&&!Array.from(data.types||[]).includes('Files')))return;
      event.preventDefault();event.stopPropagation();
      const dropping=event.type==='drop';
      button.classList.toggle('is-dragging',!dropping&&!this.busy());
      if(this.busy()){data.dropEffect='none';return;}
      if(!dropping){data.dropEffect='copy';return;}
      if(data.files?.length!==1){this.message('Drop one video at a time.');return;}
      void this.uploadSource(data.files[0]);
    };
    for(const type of ['dragenter','dragover','drop'])zone.addEventListener(type,handleDrop,true);
    zone.addEventListener('dragleave',event=>{if(!zone.contains(event.relatedTarget))button.classList.remove('is-dragging');});
    if(this.kind==='alpha'){
      const label=doc.createElement('label');label.className='zc-tool';label.hidden=true;
      label.title='For steady shots. Suppress areas that appear in the matte while the background stays still. Turn off for camera moves or translucent effects.';
      label.innerHTML='<input type="checkbox" data-stabilise> Stabilise background';
      this.page.querySelector('.zalpha-scale').after(label);
      this.$('stabilise').onchange=()=>{this.state.stabiliseBackground=this.$('stabilise').checked;this.save();};
    }
    this.$('scale').value=String(this.state.processingScale);this.$('scale').onchange=()=>{if(this.busy())return;this.state.processingScale=Number(this.$('scale').value);this.message('');this.save();this.render();};
    this.$('view').onchange=()=>this.showView(this.$('view').value);
    this.$('start').onchange=this.$('count').onchange=()=>this.setFrameRange();
    this.$('full-clip').onclick=()=>this.fullClip();this.$('generate').onclick=()=>void this.generate();this.$('cancel').onclick=()=>void this.cancel();
    this.$('trim').onkeydown=event=>{if(event.key==='Escape'){this.$('trim').open=false;this.$('trim').querySelector('summary').focus();event.stopPropagation();}};
    this.video.addEventListener('loadedmetadata',()=>{if(this.state.view==='source')this.seek(this.state.startFrame/this.fps());});
    this.video.addEventListener('timeupdate',()=>{if(this.state.view==='source')this.trimmer.setPlayhead(this.video.currentTime);});
    this.video.addEventListener('error',()=>{if(!this.source||this.state.view!=='source')return;this.video.hidden=true;const url=this.url('/zura/paintout/frame-preview?'+new URLSearchParams({file:this.source.path,frame:this.state.startFrame,space:this.source.resolved_colour||'rec709_oetf',size:1280}));this.still.style.backgroundImage=`url(${JSON.stringify(url)})`;this.still.hidden=false;});
    this.disposeExecuting=installOwnedExecuting(this.api,event=>{if(event.detail?.prompt_id!==this.job?.id||this.job.cancelPending)return;this.job.currentNode=event.detail.node;this.setProgress({title:this.stageTitle(event.detail.node),detail:this.elapsed()});});
    this.onProgress=event=>{const p=event.detail;if(!this.job||p?.prompt_id!==this.job.id||this.job.cancelPending)return;this.job.currentNode=p.node;this.setProgress({title:`${this.stageTitle(p.node)}${p.max>0?` · Step ${p.value} of ${p.max}`:''}`,detail:this.elapsed(),value:p.max>0?p.value/p.max*100:null});};
    this.api.addEventListener?.('progress',this.onProgress);bindVideoCredits(this);this.render();
  }
  $(name){return this.page.querySelector(name==='source'?'button[data-source]':`[data-${name}]`);}
  fetch(path,body){return this.owner.fetch(path,body);}
  url(path){return this.api.apiURL(path);}
  fileURL(file){return this.url('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||'output'}));}
  fps(){return Number(this.source?.fps)||24;}
  busy(){return !!(this.job||this.pendingSubmission||this.submitting||this.picking);}
  elapsed(){return `${durationLabel((Date.now()-(this.job?.started||Date.now()))/1000)} elapsed`;}
  message(text){this.messageText=text||'';this.$('status').textContent=this.messageText;this.$('status').hidden=!this.messageText;}
  save(){try{const sourceImport=this.source?.processingView?.originalAssetId?{path:this.source.path,processingView:this.source.processingView,studioAssetId:this.source.studioAssetId}:this.source?null:this.state.sourceImport||null;this.state.sourceImport=sourceImport;this.storage.setItem(this.storageKey,JSON.stringify({...this.state,sourcePath:this.source?.path||this.state.sourcePath||'',sourceName:this.source?.name||this.state.sourceName||'',sourceImport,job:this.job,pendingSubmission:this.pendingSubmission,result:this.result}));return true;}catch{return false;}}
  config(){const view=this.source?.processingView;return {source:this.source?.path||'',sourceWidth:Number(this.source?.width)||0,sourceHeight:Number(this.source?.height)||0,sourceFrames:this.source?.frames,startFrame:this.state.startFrame,frameCount:this.state.frameCount,processingScale:Number(this.state.processingScale),sequenceFps:this.fps(),seed:this.state.seed??42,...(this.kind==='alpha'?{stabiliseBackground:this.state.stabiliseBackground!==false}:{}),...(view?.originalAssetId&&this.source?.studioAssetId?{originalSource:{asset_id:view.originalAssetId,proxy_id:this.source.studioAssetId}}:{})};}
  releaseLocalPreview(){if(this.localPreview){URL.revokeObjectURL?.(this.localPreview);this.localPreview=null;}}
  async linkLocalVideo(){
    if(this.busy()||this.disposed||this.owner.studio?.aeSession)return;
    const revision=++this.revision,controller=this.uploadController=new AbortController();
    this.picking=true;this.message('');this.setProgress({title:'Choose a local video',detail:'Keep the file in place until the run finishes.'});this.render();
    const current=()=>!this.disposed&&revision===this.revision;
    try{
      const {paths}=await this.owner.fetch('/zura/paintout/pick',{kind:'footage'},controller.signal);
      if(!current()||!paths?.length)return;
      if(paths.length!==1)throw Error('Choose one video at a time.');
      this.setProgress({title:'Checking video timing',detail:'Reading the linked file'});
      const info=await this.owner.fetch('/zura/paintout/info?'+new URLSearchParams({file:paths[0]}),undefined,controller.signal);
      if(current())this.setSource(info);
    }catch(error){if(current())this.message(error.message||'Could not open this local video.');}
    finally{if(current()){this.picking=false;this.uploadController=null;this.clearProgress();this.render();}}
  }
  stageTitle(node){
    const part=this.kind==='alpha'&&String(node).match(/^loop\.\d+\.\d+\.(\d+)_(.+)$/);
    const label=this.job?.stages?.[part?part[2]:node]||this.runLabel();
    return part&&Number(part[1])>0?`Section ${Number(part[1])+1} · ${label}`:label;
  }
  async uploadSource(file){
    if(this.busy()||this.disposed)return;
    if(!/\.(mp4|mov|mkv|webm)$/i.test(file?.name)||!file.size){this.message('Choose a non-empty MP4, MOV, MKV or WebM video.');return;}
    if(file.size>2*1024**3){this.message(this.localButton?'Choose Link local video for files over 2 GB.':'Use a source video smaller than 2 GB.');return;}
    const revision=++this.revision,controller=this.uploadController=new AbortController(),{signal}=controller;
    this.picking=true;
    const current=()=>!this.disposed&&revision===this.revision;
    const size=(file.size/1024**2).toFixed(1)+' MB',started=Date.now();
    let timeout,stage='',percent=null;
    const progress=()=>{
      if(current())this.setProgress({title:stage,detail:`${file.name} · ${size} · ${Math.floor((Date.now()-started)/1000)}s`,value:percent});
    };
    const watch=ms=>{
      clearTimeout(timeout);
      timeout=setTimeout(()=>{
        if(!current())return;
        void this.cancel();
        this.message('Video loading timed out. Save a local copy and try again.');
      },ms);
    };
    const ticker=setInterval(progress,1000);
    const stop=()=>{clearInterval(ticker);clearTimeout(timeout);};
    signal.addEventListener('abort',stop,{once:true});
    try{
      this.message('');this.render();
      let upload=file;
      if(file.size<=128*1024**2&&typeof FileReader==='function'){
        stage='Reading video';progress();watch(120000);
        upload=await readVideo(file,signal,loaded=>{
          if(!current())return;
          percent=Math.floor(100*loaded/file.size);progress();watch(120000);
        });
        if(!current())return;
        this.releaseLocalPreview();this.localPreview=URL.createObjectURL(upload);
        this.video.src=this.localPreview;this.video.hidden=false;this.still.hidden=true;this.$('empty').hidden=true;this.video.load();
      }
      stage='Uploading video';percent=null;progress();watch(600000);
      const body=new FormData();body.append('file',upload,file.name);
      const response=await this.api.fetchApi('/zura/studio/upload?kind=video',{method:'POST',body,signal,timeoutMs:null});
      const asset=await response.json();if(!response.ok)throw Error(asset.error?.message||asset.error||'Could not upload this video.');if(!asset.id)throw Error('The uploaded video could not be identified.');
      if(!current())return;
      stage='Checking video timing';progress();watch(120000);
      const info=await this.owner.fetch('/zura/studio/assets/'+encodeURIComponent(asset.id)+'/ripple',{},signal);
      if(!current())return;
      this.setSource({...info,thumbnail_url:asset.thumbnail_url||info.thumbnail_url,name:asset.name||file.name||info.name});
    }catch(error){if(current()){this.releaseLocalPreview();this.showView(this.state.view);this.message(error.name==='AbortError'?'Video upload cancelled.':error.message||'Could not open this video.');}}
    finally{stop();signal.removeEventListener('abort',stop);if(current()){this.picking=false;this.uploadController=null;this.clearProgress();this.render();}}
  }
  setSource(info){
    if(this.job||this.pendingSubmission||this.submitting)throw Error('Finish or cancel the current run before replacing the source.');
    if(!info?.path||info.kind!=='video'||!Number.isInteger(info.frames)||info.frames<1||![info.width,info.height,info.fps].every(v=>Number.isFinite(Number(v))&&Number(v)>0))throw Error('Choose a video with valid dimensions and frame rate.');
    ++this.revision;this.source=this.sourceInfo=info;this.state={...initial(),...this.sourceOptions(),sourcePath:info.path,sourceName:info.name||'',frameCount:this.initialFrameCount(info.frames)};
    this.result=null;this.picking=false;this.uploadController=null;this.releaseLocalPreview();this.clearProgress();this.message('');this.showView('source');this.save();this.render();
  }
  initialFrameCount(frames){return this.kind==='alpha'?frames:Math.min(49,frames);}
  sourceOptions(){return {processingScale:this.state.processingScale,stabiliseBackground:this.state.stabiliseBackground!==false};}
  runLabel(){return 'Generating alpha';}
  validation(config){return alphaVideoValidation(config);}
  buildGraph(config){return buildAlphaVideoGraph(config,this.modelInfo);}
  parseOutput(entry,config){return alphaVideoOutput(entry,config);}
  resultView(){return 'preview';}
  resultMessage(){
    const review=this.result?.reviewFrames;
    if(review?.length)return 'Alpha ready. Check the foreground near source frame '+review.slice(0,6).join(', ')+(review.length>6?'…':'.');
    return 'Alpha ready. Save the transparent MOV or the matte.';
  }
  setSourceAsset(info){this.setSource(info);}
  async restoreSource(){
    const path=this.state.sourcePath;if(!path||this.source?.path===path||this.restoring)return;
    const revision=this.revision;this.restoring=true;
    try{const imported=this.state.sourceImport,info=imported?.studioAssetId?(await this.fetch('/zura/studio/media-import/describe',{asset_id:imported.studioAssetId})).mediaInfo:await this.fetch('/zura/paintout/info?'+new URLSearchParams({file:path}));if(this.disposed||revision!==this.revision||this.state.sourcePath!==path)return;if(!info?.path||info.kind!=='video'||!Number.isInteger(info.frames)||info.frames<1||![info.width,info.height,info.fps].every(v=>Number.isFinite(Number(v))&&Number(v)>0))throw Error('The saved source is no longer available. Replace the video to continue.');this.source=this.sourceInfo=info;this.showView(this.state.view);this.render();}
    catch(error){if(!this.disposed&&revision===this.revision)this.message(error.message||'Could not restore this video.');}
    finally{this.restoring=false;}
  }
  showView(view='source'){
    if(view!=='source'&&(!this.result?.[view]||![...this.$('view').options].some(option=>option.value===view)))view='source';
    this.state.view=view;this.$('view').value=view;const path=view==='source'?(this.source?.playback_url||this.source?.media_url):this.fileURL(playbackFile(this.result[view]));
    this.video.pause();this.still.hidden=true;
    if(path){const url=view==='source'?this.url(path):path;if(this.video.getAttribute('src')!==url){this.video.src=url;this.video.load();}this.video.hidden=false;this.$('empty').hidden=true;}else{this.video.removeAttribute('src');this.video.hidden=true;this.$('empty').hidden=false;}
    this.save();this.renderExports();
  }
  seek(seconds){if(this.state.view!=='source')this.showView('source');if(!this.source)return;try{this.video.currentTime=clamp(Number(seconds)||0,0,Math.max(0,(this.source.frames-1)/this.fps()));}catch{}this.trimmer.setPlayhead(seconds);}
  setTrim(range){if(!this.source||this.busy())return;const start=clamp(Math.round(Number(range.start)*this.fps()),0,this.source.frames-1),end=clamp(Math.round((Number(range.start)+Number(range.duration))*this.fps()),start+1,this.source.frames);this.state.startFrame=start;this.state.frameCount=end-start;this.message('');this.seek(start/this.fps());this.save();this.render();}
  setFrameRange(){if(!this.source||this.busy())return;const start=Number(this.$('start').value),count=Number(this.$('count').value);if(!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||start+count>this.source.frames){this.message('Choose whole frame numbers within the source clip.');this.render();return;}this.state.startFrame=start;this.state.frameCount=count;this.message('');this.seek(start/this.fps());this.save();this.render();}
  fullClip(){if(!this.source||this.busy())return;if(this.kind!=='alpha'&&this.source.frames>145){this.message('Trim the clip to 145 frames or fewer.');return;}this.state.startFrame=0;this.state.frameCount=this.source.frames;this.seek(0);this.save();this.render();}
  async checkModels(){
    const revision=++this.modelRevision;
    try{const info=await this.fetch('/object_info');if(this.disposed||revision!==this.modelRevision)return null;this.modelInfo=info;this.availability=alphaVideoAvailability(info);this.modelDownloads.setMissingContext('ltx_alpha',this.availability.missing);this.$('model-downloads').hidden=this.availability.ready;this.render();return this.availability;}
    catch(error){if(!this.disposed&&revision===this.modelRevision){this.availability=null;this.message('Could not check Alpha Gen models. Check the ComfyUI connection and try again.');this.render();}return null;}
  }
  async generate(){
    if(this.creditMode)return submitVideoCredits(this);
    if(this.busy())return;const config=this.config(),error=this.validation(config);if(error){this.message(error);return;}
    this.submitting=true;this.$('trim').open=false;this.message('');this.setProgress({title:'Checking models',detail:this.title});this.render();
    try{const availability=await this.checkModels();if(this.disposed)return;if(!availability?.ready){this.$('model-downloads').hidden=false;this.$('model-downloads').open=true;void this.modelDownloads.load();throw Error('Set up the models or nodes for your selection, then try again.');}
      const graph=this.buildGraph(config);await submitOwnedGraph(this,graph,config,'auto',{['zura_'+this.kind]:true});
    }catch(error){if(!this.disposed)this.message(error.message||'Could not start the run.');}
    finally{this.submitting=false;if(!this.job&&!this.pendingSubmission)this.clearProgress();this.render();}
  }
  startPolling(){if(this.disposed||this.timer)return;this.timer=setInterval(()=>void this.poll(),1500);void this.poll();}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async poll(){
    if(this.disposed||this.polling)return;
    if(sharedUtilityJob(this.job)||this.pendingSubmission?.config?.comfyCredits)return recoverVideoCredits(this);
    if(this.pendingSubmission&&!this.job){const pending=this.pendingSubmission;await recoverOwnedSubmission(this);if(pending.cancelRequested&&this.job)await cancelOwnedJob(this);return;}
    const job=this.job;if(!job)return;this.polling=true;
    try{
      const history=await this.fetch('/history/'+encodeURIComponent(job.id));if(this.disposed||this.job!==job)return;const entry=history?.[job.id];
      if(entry?.status?.completed||entry?.status?.status_str==='error'){
        const failure=entry.status.messages?.find(m=>m[0]==='execution_error')?.[1],cancelled=entry.status.messages?.some(m=>m[0]==='execution_interrupted'),result=!cancelled&&(this.kind==='passes'||!failure&&entry.status.status_str==='success')?this.parseOutput(entry,job.config):null;
        this.job=null;this.stopPolling();this.clearProgress();
        if(result){this.result=result;this.showView(this.resultView());this.message(this.resultMessage());}
        else this.message(failure?.exception_message||(cancelled||job.cancelPending?'Run cancelled. Earlier results remain saved.':'The run finished without the requested exports. Check the ComfyUI output folder.'));
        this.save();this.render();return;
      }
      const queue=await this.fetch('/queue');if(this.disposed||this.job!==job)return;const running=queue.queue_running?.some(item=>item[1]===job.id),position=queue.queue_pending?.findIndex(item=>item[1]===job.id)??-1;
      if(!running&&position<0){job.missingSince??=Date.now();if(Date.now()-job.missingSince<6000)return;const again=await this.fetch('/history/'+encodeURIComponent(job.id));if(this.disposed||this.job!==job||again?.[job.id])return;if(job.config?.comfyCredits){this.receiptMissing=true;this.message('Check the original paid request in Comfy history. Studio will not resubmit it.');this.render();return;}this.job=null;this.stopPolling();this.clearProgress();this.message('This run left the queue. Check its output folder before starting again.');this.save();this.render();return;}
      delete job.missingSince;this.receiptMissing=false;
      if(job.cancelPending)this.setProgress({title:'Cancelling…',detail:'Waiting for ComfyUI to stop this run.'});
      else if(!running)this.setProgress({title:'Queued',detail:`Queue position ${position+1} · Waiting for ComfyUI`});
      else this.$('progress-detail').textContent=this.elapsed();
    }catch{if(!this.disposed&&this.job===job)this.message('Connection interrupted. Reconnecting to your saved run…');}
    finally{this.polling=false;}
  }
  async cancel(){
    if(sharedUtilityJob(this.job))return updateSharedUtility(this);
    if(this.picking){this.uploadController?.abort();++this.revision;this.picking=false;this.uploadController=null;this.releaseLocalPreview();this.showView(this.state.view);this.clearProgress();this.message('Video upload cancelled.');this.render();return;}
    if(this.pendingSubmission&&!this.job){this.pendingSubmission.cancelRequested=true;this.save();await this.poll();return;}
    await cancelOwnedJob(this);
  }
  setProgress({title=this.runLabel(),detail='',value=null}={}){this.$('progress').hidden=false;this.$('progress-title').textContent=title;this.$('progress-detail').textContent=detail;if(Number.isFinite(value))this.$('bar').value=clamp(value,0,100);else this.$('bar').removeAttribute('value');}
  clearProgress(){this.$('progress').hidden=true;this.$('bar').removeAttribute('value');}
  renderExports(){
    const result=this.result;this.$('exports').hidden=!result?.alpha;
    for(const [key,role] of [['save-alpha','alpha'],['save-matte','matte'],['save-sequence','sequence']]){const a=this.$(key),file=result?.[role];a.hidden=!file;if(file){a.href=this.fileURL(file);a.download=file.filename;}else a.removeAttribute('href');}
    this.$('save-matte').textContent=/\.mov$/i.test(result?.matte?.filename||'')?'Save matte MOV':'Save matte';
  }
  render(){
    const has=!!this.source,busy=this.busy(),error=has?this.validation(this.config()):'';
    const sourceButton=this.$('source');
    if(!sourceButton.querySelector('span')){sourceButton.textContent='';sourceButton.append(this.page.ownerDocument.createElement('span'));}
    sourceButton.querySelector('span').textContent=has?'Source video':'Add video';
    sourceButton.classList.toggle('has-media',has);sourceButton.title=this.source?.name||'Add video';
    setAttachmentVideoThumbnail(sourceButton,this.source?.thumbnail_url&&this.url(this.source.thumbnail_url),this.source?.media_url&&this.url(this.source.playback_url||this.source.media_url));
    if(this.localButton){this.localButton.hidden=has;this.localButton.disabled=busy;}
    sourceButton.disabled=!has&&busy;this.$('clear-source').hidden=!has;this.$('clear-source').disabled=!!(this.job||this.pendingSubmission||this.submitting);
    this.$('source-meta').textContent=has?`${this.source.name||this.state.sourceName||this.source.path.split(/[\\/]/).pop()} · ${this.source.width} × ${this.source.height} · ${rate(this.fps())} fps`:'';
    this.$('scale').disabled=busy;this.$('scale').value=String(this.state.processingScale);this.$('trim').hidden=!has;
    this.$('start').value=String(this.state.startFrame);this.$('count').value=String(this.state.frameCount);this.$('start').max=String(Math.max(0,(this.source?.frames||1)-1));this.$('count').max=String(this.kind==='alpha'?this.source?.frames||1:Math.min(145,this.source?.frames||145));
    for(const key of ['start','count','full-clip'])this.$(key).disabled=busy||!has;
    this.$('full-clip').hidden=!has||(this.kind!=='alpha'&&this.source.frames>145);
    const long=this.kind==='alpha'&&this.state.frameCount>145;
    if(this.kind==='alpha'){
      const toggle=this.$('stabilise');
      toggle.parentElement.hidden=!long;toggle.disabled=busy;toggle.checked=this.state.stabiliseBackground!==false;
    }
    const method=this.kind!=='alpha'?' · 145 frames max':long?(alphaFusionAvailable(this.modelInfo)?' · Temporal fusion':' · Overlapping sections'):'';
    this.$('selection-range').textContent=has?`${this.state.frameCount} frames · ${(this.state.frameCount/this.fps()).toFixed(2)}s${method}`:'';
    this.$('generate').disabled=busy||!has||!!error;this.$('generate').textContent=this.picking?'Loading…':busy?'Generating…':this.actionLabel();this.$('cancel').disabled=!this.picking&&!this.pendingSubmission&&!this.job||!!(this.job?.cancelPending&&!this.job.cancelRetryAvailable);this.$('cancel').textContent=this.picking?'Cancel loading':this.job?.cancelRetryAvailable?'Retry cancellation':'Cancel run';
    for(const option of this.$('view').querySelectorAll('option'))option.disabled=option.value!=='source'&&!this.result?.[option.value];
    this.$('view').closest('label').hidden=!this.result;
    this.$('view').value=this.state.view;this.$('view').disabled=!has&&!this.result;
    if(has){const size=alphaProcessingSize(this.source.width,this.source.height,this.state.processingScale);this.$('size').textContent=size.width===this.source.width&&size.height===this.source.height
      ?`${size.width} × ${size.height} px`:`${size.width} × ${size.height} processing · ${this.source.width} × ${this.source.height} output`;this.trimmer.update({url:this.url(this.source.playback_url||this.source.media_url||''),duration:this.source.frames/this.fps(),fps:this.fps()},{workflow_mode:'relight',length_mode:'custom',start:this.state.startFrame/this.fps(),duration:this.state.frameCount/this.fps()},{disabled:busy});}else{this.$('size').textContent='';this.trimmer.update(null,{});}
    if(error&&!this.messageText){this.$('status').textContent=error;this.$('status').hidden=false;}else{this.$('status').textContent=this.messageText||'';this.$('status').hidden=!this.messageText;}
    if(this.pendingSubmission){this.$('progress').hidden=false;this.$('progress-title').textContent='Checking your run';this.$('progress-detail').textContent='Reconnecting without submitting again…';}
    if(this.job?.cancelPending){this.$('progress').hidden=false;this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}
    this.renderExports();
    renderVideoCredits(this);
  }
  reset(){
    if(this.job||this.pendingSubmission||this.submitting)return false;
    ++this.revision;this.uploadController?.abort();this.uploadController=null;this.picking=false;this.source=this.sourceInfo=null;this.result=null;this.state=initial();this.releaseLocalPreview();this.$('trim').open=false;this.trimmer.close();this.video.pause();this.video.removeAttribute('src');this.video.load();this.video.hidden=true;this.still.hidden=true;this.$('empty').hidden=false;this.clearProgress();this.message('');this.save();this.render();return true;
  }
  actionLabel(){return 'Generate alpha';}
  async graph(){if(this.creditMode)throw Error('Use Review render for cloud settings or choose Local to open the graph.');await openStudioGraph(this.owner.studio,this.buildGraph(this.config()),this.title+' · Current settings',this.kind);}
  open(){this.closed=false;this.page.hidden=false;this.modelDownloads.resume();void this.restoreSource();if(this.creditMode)void this.checkCreditSession();else void this.checkModels();if(this.job||this.pendingSubmission){this.setProgress({title:this.job?'Reconnecting to run':'Checking your run',detail:'Restoring the saved ComfyUI run…'});this.startPolling();}this.render();}
  close(){this.closed=true;this.page.hidden=true;this.video.pause();this.trimmer.close();this.modelDownloads.close();this.save();}
  dispose(){this.disposed=true;++this.revision;++this.modelRevision;this.uploadController?.abort();this.stopPolling();this.releaseLocalPreview();this.disposeExecuting?.();this.api.removeEventListener?.('progress',this.onProgress);this.close();this.modelDownloads.dispose();this.page.remove();}
}
export {AlphaWorkspace as LTXAlphaWorkspace};
