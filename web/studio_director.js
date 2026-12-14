import {DIRECTOR_RATES,retimeClips} from './director_timeline.js';
import {openStudioGraph} from './studio_graph_view.js';
import {renderTarget,runCloud,cloudRequest} from './studio_h3_cloud.js';
import {directorCloudShot} from './director_recipes.js';
import {playbackFile} from './studio_delivery_formats.js';
import {workspaceStorage} from './studio_storage.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {installOwnedExecuting} from './studio_progress.js';
import {frameSourceResolution} from './frame_source_resolution.js';
import {resolutionSize} from './studio_resolution.js';
import {attachWorkspaceSamplePreview,nativePreviewMethod} from './studio_live_preview.js';
import {PreviewZoom} from './studio_preview_zoom.js';
import {AttachmentPreview} from './studio_composer_patterns.js';
import {DIRECTOR_ENGINES,directorAvailability,buildDirectorGraph} from './director_recipes.js';

const KEY='zura-director-v1',FPS=24,CAP={dimensionStep:32,minDimension:256,maxDimension:4096,maxPixels:8_388_608};
const mediaClip=clip=>clip?.kind==='image'||clip?.kind==='video';
const shotClips=clips=>clips.filter(clip=>clip.kind!=='audio').sort((a,b)=>a.startFrame-b.startFrame);

// Earlier drafts allowed stacked cues. Keep their order, durations and source trims.
function restoreClips(saved){
  if(!Array.isArray(saved))return [];
  const clips=saved.map(clip=>({...clip,endFrame:clip.endFrame??clip.startFrame+1}));
  let end=0;
  for(const clip of shotClips(clips)){
    const shift=Math.max(0,end-clip.startFrame);
    clip.startFrame+=shift;
    clip.endFrame+=shift;
    end=clip.endFrame;
  }
  return clips;
}
const timedMedia=clip=>clip?.kind==='audio'||clip?.kind==='video';
const sourceFrames=(clip,fps)=>Number(clip[clip.kind+'DurationFrames']||Math.floor((clip.asset?.duration||0)*fps));
const PRESETS={landscape:16/9,portrait:9/16,square:1};
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const icon=path=>`<svg class="zdir-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const icons={image:icon('<rect x="3" y="3" width="14" height="14" rx="2"/><circle cx="7" cy="7" r="1"/><path d="m3 14 4-4 4 4 2-2 4 4"/>'),prompt:icon('<path d="M4 4h12v9H9l-5 3z"/><path d="M7 8h6"/>'),audio:icon('<path d="M4 9v2m4-5v8m4-10v12m4-8v4"/>'),graph:icon('<path d="m10 3 7 4-7 4-7-4zM3 10l7 4 7-4M3 14l7 4 7-4"/>'),download:icon('<path d="M10 3v10m-4-4 4 4 4-4M4 16h12"/>')};

export class DirectorWorkspace{
  constructor(owner){this.storage=workspaceStorage(owner);
    this.owner=owner;this.api=owner.api;this.app=owner.app;this.studio=owner.studio;this.root=owner.root;
    let saved={};try{saved=JSON.parse(this.storage.getItem(KEY))||{};}catch{}
    this.draft=this.defaults(saved.config);this.items=Array.isArray(saved.items)?saved.items.slice(0,16):[];
    this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.selectedClip=null;this.selectedResult=saved.resultView===false?null:saved.selectedResult||this.items[0]||null;this.resultView=saved.resultView!==false&&!!this.selectedResult;
    this.submitting=false;this.uploading=false;this.polling=false;this.modelRevision=0;this.modelInfo=null;this.availability=null;
    this.page=document.createElement('section');this.page.className='zdir-page';this.page.hidden=true;
    this.page.innerHTML=`
      <header class="zdir-heading"><div><h2>Director</h2><p>Place images, video, direction and sound on one shot timeline</p></div><div class="zdir-heading-actions"><button type="button" class="zdir-tool" id="zdir-history-toggle">History</button><div class="zdir-headerrestart"></div></div></header>
      <div class="zdir-stage is-empty" id="zdir-stage">
        <img id="zdir-preview" src="./assets/zura-logo.png" alt="Selected director frame" hidden/><video id="zdir-source-video" muted playsinline preload="metadata" hidden></video><video id="zdir-result" controls playsinline hidden></video>
        <div class="zdir-empty" id="zdir-empty"><strong>Build the first shot</strong><span>Add an image or video below, then describe the shot</span></div>
        <div class="zdir-result-meta" id="zdir-result-meta" hidden><span id="zdir-result-name"></span><a id="zdir-download" download hidden>${icons.download}Download</a></div>
        <div class="zdir-history" id="zdir-history" role="dialog" aria-label="Director history" hidden></div>
        <div class="zdir-progress" id="zdir-progress" hidden><strong id="zdir-progress-title">Preparing your shot</strong><span id="zdir-progress-detail"></span><progress id="zdir-bar" aria-label="Generation progress"></progress><button type="button" class="zdir-tool" id="zdir-cancel">Cancel run</button></div>
      </div>
      <section class="zdir-timeline" aria-label="Director timeline">
        <div class="zdir-timeline-head"><strong>Shot timeline</strong><button type="button" class="zdir-tool zdir-transport" id="zdir-play" aria-label="Play timeline">Play timeline</button><label class="zdir-rate">FPS <select id="zdir-fps" aria-label="Timeline FPS">${DIRECTOR_RATES.map(rate=>`<option value="${rate}">${rate}</option>`).join('')}</select></label><span class="zdir-frame-readout" id="zdir-time-readout">0:00</span><button type="button" class="zdir-tool" data-add="image">${icons.image}Image</button><button type="button" class="zdir-tool" data-add="video">Video</button><button type="button" class="zdir-tool" data-add="prompt">${icons.prompt}Direction</button><button type="button" class="zdir-tool" data-add="audio">${icons.audio}Sound</button></div>
        <div class="zdir-timeline-body" id="zdir-timeline-body" tabindex="-1"><div class="zdir-ruler" aria-hidden="true"></div><div class="zdir-track zdir-track-shot" data-track="shot" role="group" aria-label="Shot track"></div><div class="zdir-track zdir-track-audio" data-track="audio" role="group" aria-label="Sound track"></div><div class="zdir-playhead" id="zdir-playhead"></div><div class="zdir-anchor-preview" id="zdir-anchor-preview" hidden><img src="./assets/zura-logo.png" alt="Selected anchor"/><small></small></div><form class="zdir-inspector" id="zdir-inspector" hidden><div class="zdir-inspector-row"><label>Start<input id="zdir-clip-start" type="number" min="0" step="1"/></label><label>End<input id="zdir-clip-end" type="number" min="1" step="1"/></label></div><label id="zdir-clip-text-wrap">Direction<textarea id="zdir-clip-text"></textarea></label><label class="zdir-original-option" id="zdir-original-wrap"><input type="checkbox" id="zdir-original" aria-describedby="zdir-original-hint"/>Use original frames</label><small id="zdir-original-hint"></small><div class="zdir-inspector-row"><label id="zdir-clip-strength-wrap">Strength<input id="zdir-clip-strength" type="number" min="0" max="1" step="0.05"/></label><button type="button" class="zdir-tool" id="zdir-delete-clip">Delete cue</button></div></form></div>
        <div class="zdir-timeline-foot"><label>Frame <input id="zdir-playhead-frame" type="number" min="0" step="1"/></label><span id="zdir-frame-count"></span><span class="zdir-timeline-note" id="zdir-timeline-note"></span></div>
      </section>
      <section class="zdir-composer"><textarea id="zdir-prompt" aria-label="Director prompt" placeholder="Describe the shot, motion and camera direction"></textarea><div class="zdir-composer-row"><div class="zdir-model" id="zdir-model"><select id="zdir-engine" aria-label="Director model"><option value="ltx">LTX 2.5 Director</option><option value="h3">MiniMax H3 Director</option></select></div><details class="zdir-tool-popup zdir-tool zdir-size"><summary id="zdir-size-label">Source · 1.00 MP</summary><div class="zdir-size-panel"><label>Size<select id="zdir-size-preset"><option value="source">Match first visual</option><option value="landscape">Landscape · 16:9</option><option value="portrait">Portrait · 9:16</option><option value="square">Square · 1:1</option><option value="custom">Custom</option></select></label><label>Megapixels <output id="zdir-mp-value">1.00 MP</output><input id="zdir-megapixels" type="range" min="0.25" max="8.35" step="0.05" value="1"/></label><div class="zdir-size-pair" id="zdir-custom-size"><label>Width<input id="zdir-width" type="number" min="256" max="4096" step="32" value="1152"/></label><label>Height<input id="zdir-height" type="number" min="256" max="4096" step="32" value="640"/></label></div><button type="button" class="zdir-tool" id="zdir-source-size">Use first visual dimensions</button><small id="zdir-size-note"></small></div></details><label class="zdir-small">Frames <input id="zdir-frames" type="number" min="9" max="362" step="1" value="49"/></label><label class="zdir-small">Steps <input id="zdir-steps" type="number" min="1" max="40" step="1" value="8"/></label><label class="zdir-small">Seed <input id="zdir-seed" type="number" min="0" step="1" value="42"/></label><label class="zdir-small random"><input id="zdir-random" type="checkbox"/>Randomize</label><details class="zdir-tool-popup zdir-tool zc-tool-popup" id="zdir-model-downloads"></details><button type="button" class="zdir-tool" id="zdir-graph">${icons.graph}Graph</button><span class="zdir-spacer"></span><button type="button" class="gs-primary zdir-generate" id="zdir-generate">Generate video</button></div><div class="zdir-quick-host" id="zdir-quick"></div><p class="zdir-note" id="zdir-cloud-note" hidden>Comfy Router · Checking the price sends your prompt and references. You confirm before spending credits.</p><p class="zdir-note" id="zdir-note" role="status" aria-live="polite"></p><input id="zdir-image-file" type="file" accept="image/png,image/jpeg,image/webp" hidden/><input id="zdir-video-file" type="file" accept="video/*,.mp4,.mov,.mkv,.webm" hidden/><input id="zdir-audio-file" type="file" accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a" hidden/></section>`;
    this.root.append(this.page);
    this.cloud=!!this.job?.cloud;
    this.syncTarget=renderTarget(this.$('generate'),value=>{
      this.cloud=value;this.message('');this.setMissingContext();this.render();
      if(!value&&!this.modelInfo&&!this.loadingModels)void this.loadModels();
    });
    this.modelDownloads=new StudioModelDownloads(this.$('model-downloads'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.loadModels());
    this.modelDownloads.mountQuick(this.$('quick'));
    this.enginePicker=this.modelDownloads.attachPicker?.(this.$('engine'),{
      resolveOption:val=>val==='h3'&&this.cloud?{key:'h3_director',provider:true,readyOverride:true}:({key:`${val}_director`,readyOverride:val===this.draft.engine?this.availability?.ready:undefined})
    });
    this.previewZoom=new PreviewZoom(this.$('stage'),()=>!this.$('result').hidden?this.$('result'):!this.$('source-video').hidden?this.$('source-video'):!this.$('preview').hidden?this.$('preview'):null);
    this.bind();this.disposeExecuting=installOwnedExecuting(this.api,event=>this.executing(event));this.installProgress();this.render();
  }
  defaults(config={}){const engine=DIRECTOR_ENGINES.some(value=>value.id===config.engine)?config.engine:DIRECTOR_ENGINES[0]?.id||'ltx';const fps=DIRECTOR_RATES.includes(Number(config.fps))?Number(config.fps):FPS;
    const model=DIRECTOR_ENGINES.find(value=>value.id===engine);
    const frames=Number.isInteger(config.frames)&&config.frames>0?config.frames:Math.round(model.defaultFrames*fps/FPS);
    return{engine,fps,prompt:String(config.prompt||''),width:Number(config.width)||1152,height:Number(config.height)||640,frames,steps:8,seed:Number.isFinite(Number(config.seed))&&config.seed!==null&&config.seed!==''?Math.max(0,Math.round(Number(config.seed))):42,random:!!config.random,clips:restoreClips(config.clips),sizePreset:['source','custom',...Object.keys(PRESETS)].includes(config.sizePreset)?config.sizePreset:'source',megapixels:Number(config.megapixels)||1,sourceSize:config.sourceSize!==false,playhead:Math.max(0,Number(config.playhead)||0)};}
  $(id){return this.page.querySelector('#zdir-'+id);}
  engine(){return DIRECTOR_ENGINES.find(value=>value.id===this.draft.engine)||DIRECTOR_ENGINES[0];}
  sourceAsset(){return this.draft.clips.filter(clip=>mediaClip(clip)&&clip.asset).sort((a,b)=>a.startFrame-b.startFrame)[0]?.asset||null;}
  snap(value){return Math.max(CAP.minDimension,Math.min(CAP.maxDimension,Math.round((Number(value)||CAP.minDimension)/CAP.dimensionStep)*CAP.dimensionStep));}
  dimensions(){if(this.draft.sizePreset==='custom')return{width:this.snap(this.draft.width),height:this.snap(this.draft.height)};const source=this.sourceAsset();if(this.draft.sizePreset==='source'&&source?.width&&source?.height){const size=frameSourceResolution(source,CAP,this.draft.sourceSize?null:this.draft.megapixels);if(size)return{...size,width:size.width,height:size.height};}const ratio=this.draft.sizePreset==='source'&&source?.width&&source?.height?source.width/source.height:PRESETS[this.draft.sizePreset]||16/9;return resolutionSize(ratio,this.draft.megapixels,CAP);}
  config(){const size=this.dimensions();return{engine:this.draft.engine,prompt:this.draft.prompt.trim(),globalPrompt:this.draft.prompt.trim(),width:size.width,height:size.height,...(size.outputWidth?{outputWidth:size.outputWidth,outputHeight:size.outputHeight}:{}),frames:this.draft.frames,steps:this.draft.steps,seed:this.draft.seed,random:this.draft.random,clips:this.draft.clips.map(clip=>({...clip,asset:clip.asset?{...clip.asset}:undefined})),sizePreset:this.draft.sizePreset,megapixels:this.draft.megapixels,sourceSize:this.draft.sourceSize,startFrame:0,fps:this.draft.fps};}
  bind(){
    for(const kind of ['image','video','audio'])this.$(`${kind}-file`).onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file)void this.upload(kind,file);};
    this.page.querySelectorAll('[data-add]').forEach(button=>button.onclick=()=>this.add(button.dataset.add));
    this.$('timeline-body').onpointerdown=event=>this.beginTimelineDrag(event);
    this.$('timeline-body').onpointermove=event=>this.moveTimelineDrag(event);
    this.$('timeline-body').onpointerup=event=>this.endTimelineDrag(event);
    this.$('timeline-body').onpointercancel=()=>this.endTimelineDrag(null,true);
    this.$('timeline-body').onlostpointercapture=()=>{if(this.timelineDrag)this.endTimelineDrag(null,true);};
    this.$('timeline-body').addEventListener('keydown',event=>{
      if(event.key!=='Delete'||event.defaultPrevented||event.isComposing||event.repeat||
          event.ctrlKey||event.metaKey||event.altKey||event.shiftKey||this.timelineDrag||this.busy()||!this.clip())return;
      if(event.target.closest('input,textarea,select,[contenteditable]:not([contenteditable="false"])'))return;
      const focusedClip=event.target.closest('[data-clip]');
      if(focusedClip&&focusedClip.dataset.clip!==this.selectedClip)return;
      event.preventDefault();
      event.stopPropagation();
      this.deleteClip();
    });
    this.$('timeline-body').ondragstart=event=>event.preventDefault();
    this.$('timeline-body').ondragover=event=>{if(!this.busy()&&Array.from(event.dataTransfer?.types||[]).includes('Files'))event.preventDefault();};
    this.$('timeline-body').ondrop=event=>{
      const file=event.dataTransfer?.files?.[0];
      if(!file||this.busy())return;
      event.preventDefault();
      const kind=/\.(mp4|mov|mkv|webm)$/i.test(file.name)?'video':file.type.startsWith('image/')?'image':file.type.startsWith('audio/')?'audio':null;
      if(!kind){this.message('Choose an image, MP4, MOV, MKV, WebM or audio file.',true);return;}
      this.setPlayhead(this.frameAt(event));
      void this.upload(kind,file);
    };
    this.$('fps').onchange=()=>this.changeRate(Number(this.$('fps').value));
    this.$('original').onchange=()=>{
      if(!mediaClip(this.clip())||this.busy())return;
      this.updateClip({useOriginal:this.$('original').checked});
      this.updateModelRequirements();this.render();
    };
    this.$('play').onclick=()=>this.playingTimeline?this.stopTimeline():this.playTimeline();
    this.$('source-video').onloadedmetadata=()=>this.syncTimelineVideo(true);
    this.$('source-video').onerror=()=>{if(this.activeVideo?.asset?.previewPending)void this.refreshVideoPreview(this.activeVideo);else if(this.activeVideo)this.message('This clip could not be played in the Studio viewport.',true);};
    this.attachmentPreview=new AttachmentPreview(this.$('stage'));
    this.$('timeline-body').onclick=event=>{
      if(this.suppressTimelineClick){this.suppressTimelineClick=false;return;}
      const target=event.target.closest('[data-clip]');
      if(!target){if(!event.target.closest('.zdir-inspector,.zdir-anchor-preview'))this.setPlayhead(this.frameAt(event));return;}
      this.selectClip(target.dataset.clip,true);
      const clip=this.clip();
      if(clip?.kind==='audio'&&clip.asset){
        this.stopTimeline();
        this.attachmentPreview.show({kind:'audio',url:this.view(clip.asset,'input'),name:clip.asset.name||'Audio clip',start:(clip.trimStart||0)/this.draft.fps},this.$('timeline-body'));
      }
    };
    this.$('timeline-body').ondblclick=event=>{if(event.target.closest('button,.zdir-inspector'))return;this.setPlayhead(this.frameAt(event));this.add('image');};
    this.$('playhead-frame').onchange=()=>this.setPlayhead(Number(this.$('playhead-frame').value),true);
    this.$('clip-start').onchange=()=>this.updateClip({startFrame:Number(this.$('clip-start').value)});this.$('clip-end').onchange=()=>this.updateClip({endFrame:Number(this.$('clip-end').value)});
    this.$('clip-text').oninput=()=>this.updateClip({text:this.$('clip-text').value},false);this.$('clip-strength').onchange=()=>this.updateClip({strength:Math.max(0,Math.min(1,Number(this.$('clip-strength').value)))});this.$('delete-clip').onclick=()=>this.deleteClip();
    this.$('history-toggle').onclick=()=>{this.$('history').hidden=!this.$('history').hidden;if(!this.$('history').hidden)this.renderHistory();};this.$('history').onclick=event=>{const button=event.target.closest('[data-result]');if(button){this.showResult(this.items[Number(button.dataset.result)]);this.$('history').hidden=true;}};
    this.$('prompt').oninput=()=>{this.draft.prompt=this.$('prompt').value;this.save();};this.$('size-preset').onchange=()=>{this.draft.sizePreset=this.$('size-preset').value;this.sizeChanged();};this.$('source-size').onclick=()=>{if(this.busy()||!this.sourceAsset())return;this.draft.sizePreset='source';this.draft.sourceSize=true;this.sizeChanged();};this.$('megapixels').oninput=()=>{this.draft.megapixels=Number(this.$('megapixels').value);this.draft.sourceSize=false;this.sizeChanged();};
    for(const key of ['width','height'])this.$(key).onchange=()=>{this.draft[key]=this.snap(this.$(key).value);this.draft.sizePreset='custom';this.sizeChanged();};
    this.$('engine').onchange=()=>{if(!this.busy())this.changeEngine(this.$('engine').value);};this.$('frames').onchange=()=>this.changeFrames();this.$('steps').onchange=()=>{this.draft.steps=8;this.save();this.render();};this.$('seed').onchange=()=>{this.draft.seed=Math.max(0,Math.round(Number(this.$('seed').value)||0));this.save();};this.$('random').onchange=()=>{this.draft.random=this.$('random').checked;this.save();this.render();};
    this.$('generate').onclick=()=>this.generate();this.$('graph').onclick=()=>this.graph();this.$('cancel').onclick=()=>this.cancel();
    this.page.addEventListener('toggle',event=>{if(event.target.tagName==='DETAILS'&&event.target.open)for(const detail of this.page.querySelectorAll('details'))if(detail!==event.target&&!detail.contains(event.target))detail.open=false;},true);
    this.page.addEventListener('keydown',event=>{if(event.key==='Escape'){if(this.timelineDrag){this.endTimelineDrag(null,true);event.preventDefault();return;}const open=this.page.querySelector('details[open]');if(open){open.open=false;open.querySelector('summary')?.focus({preventScroll:true});event.stopPropagation();}else if(!this.$('inspector').hidden)this.selectClip(null);}});
  }
  installProgress(){this.onProgress=event=>{const detail=event.detail;if(!this.job||this.job.cancelPending||detail?.prompt_id!==this.job.id||!Number.isFinite(detail.value)||!(detail.max>0))return;this.$('bar').value=Math.max(0,Math.min(100,100*detail.value/detail.max));this.$('progress-title').textContent=`${this.job.stages?.[detail.node]||'Generating video'} · Step ${detail.value} of ${detail.max}`;this.$('progress-detail').textContent=this.elapsed();};this.api.addEventListener?.('progress',this.onProgress);}
  executing(event){const detail=event.detail;if(!this.job||this.job.cancelPending||detail?.prompt_id!==this.job.id||!detail.node)return;this.job.currentNode=detail.node;this.$('bar').removeAttribute('value');this.$('progress-title').textContent=this.job.stages?.[detail.node]||({director:'Building the shot timeline',prompt:'Loading direction',image:'Preparing image anchors',audio:'Preparing sound cues',sample:'Generating the directed shot',decode:'Decoding video',save:'Saving video'})[detail.node]||'Preparing video';}
  elapsed(){if(!this.job?.started)return'Waiting for ComfyUI';const seconds=Math.max(0,Math.floor((Date.now()-this.job.started)/1000));return`${Math.floor(seconds/60)}m ${seconds%60}s elapsed`;}
  async fetch(path,body){return this.owner.fetch(path,body);}
  save(){try{this.storage.setItem(KEY,JSON.stringify({config:{...this.config(),playhead:this.draft.playhead},job:this.job,pendingSubmission:this.pendingSubmission,items:this.items,selectedResult:this.selectedResult,resultView:this.resultView}));return true;}catch{this.message('Browser storage is full. Your current controls remain available.',true);return false;}}
  busy(){return!!(this.job||this.pendingSubmission||this.submitting||this.uploading);}
  message(text='',error=false){this.$('note').textContent=text;this.$('note').classList.toggle('is-error',error);}
  setMissingContext(){
    if(this.cloud){this.modelDownloads.setContext(null);this.$('model-downloads').hidden=true;return;}
    const route=`${this.draft.engine}_director`;this.modelDownloads.setMissingContext(route,this.availability?.missing||[]);this.$('model-downloads').hidden=this.availability?.ready!==false;}
  async loadModels(){const revision=++this.modelRevision;this.loadingModels=true;this.render();try{const info=await this.fetch('/object_info');if(revision!==this.modelRevision)return;this.modelInfo=info;this.availability=directorAvailability(info,this.config());this.setMissingContext();}catch(error){this.availability={ready:false,missing:[],missingNodes:[],error:error.message||'Could not check Director models.'};this.setMissingContext();}finally{if(revision===this.modelRevision){this.loadingModels=false;this.render();}}}
  timelineFrames(){return this.timelineDrag?.timelineFrames||Math.max(this.draft.frames,...this.draft.clips.map(clip=>clip.endFrame));}
  insertionGap(kind){
    const frames=this.draft.frames;
    let start=Math.min(frames-1,this.draft.playhead);
    if(kind==='audio')return {start,end:frames};
    const minLength=1;
    for(const clip of shotClips(this.draft.clips)){
      if(clip.endFrame<=start)continue;
      const end=Math.min(clip.startFrame,frames);
      if(end-start>=minLength)return {start,end};
      start=Math.max(start,clip.endFrame);
    }
    if(frames-start>=minLength)return {start,end:frames};
    this.message('No room for this clip here. Choose an earlier gap or increase the shot length.',true);
    return null;
  }
  editBounds(clip,start,end){
    let lower=0,upper=Math.max(this.draft.frames,end);
    if(clip.kind!=='audio')for(const other of this.draft.clips){
      if(other.kind==='audio'||other.id===clip.id)continue;
      if(other.endFrame<=start)lower=Math.max(lower,other.endFrame);
      if(other.startFrame>=end)upper=Math.min(upper,other.startFrame);
    }
    return {lower,upper};
  }
  frameAt(event){const rect=this.$('timeline-body').getBoundingClientRect();return Math.max(0,Math.min(this.draft.frames,Math.round((event.clientX-rect.left-14)/Math.max(1,rect.width-28)*this.timelineFrames())));}
  beginTimelineDrag(event){
    if(this.busy()||event.button!==0||event.isPrimary===false)return;
    const target=event.target.closest('[data-clip]');if(!target)return;
    const clip=this.draft.clips.find(value=>value.id===target.dataset.clip);if(!clip)return;
    this.stopTimeline();event.preventDefault();this.suppressTimelineClick=false;
    const edge=event.target.closest('[data-edge]')?.dataset.edge||'move';
    this.timelineDrag={id:clip.id,edge,timelineFrames:this.timelineFrames(),x:event.clientX,pointerId:event.pointerId,start:clip.startFrame,end:clip.endFrame,trimStart:clip.trimStart,moved:false};
    this.selectClip(clip.id,true);this.$('timeline-body').setPointerCapture?.(event.pointerId);
  }
  moveTimelineDrag(event){
    const drag=this.timelineDrag;if(!drag||event.pointerId!==drag.pointerId)return;
    if(this.busy()){this.endTimelineDrag(null,true);return;}
    const clip=this.draft.clips.find(value=>value.id===drag.id);if(!clip)return;
    const width=Math.max(1,this.$('timeline-body').getBoundingClientRect().width-28);
    if(!drag.moved&&Math.abs(event.clientX-drag.x)<3)return;
    drag.moved=true;event.preventDefault();
    let delta=Math.round((event.clientX-drag.x)*drag.timelineFrames/width);
    const candidates=[0,this.draft.frames,this.draft.playhead,...this.draft.clips.filter(value=>value.id!==drag.id).flatMap(value=>[value.startFrame,value.endFrame])];
    if(!event.altKey){let best=6*drag.timelineFrames/width;for(const boundary of drag.edge==='start'?[drag.start]:drag.edge==='end'?[drag.end]:[drag.start,drag.end])for(const candidate of candidates){const diff=candidate-(boundary+delta);if(Math.abs(diff)<best){best=Math.abs(diff);drag.snapDelta=diff;}}delta+=drag.snapDelta||0;drag.snapDelta=0;}
    let {lower,upper}=this.editBounds(clip,drag.start,drag.end);
    if(timedMedia(clip)&&drag.edge!=='move'){const duration=sourceFrames(clip,this.draft.fps);lower=Math.max(lower,drag.start-(drag.trimStart||0));if(duration>0)upper=Math.min(upper,drag.start+duration-(drag.trimStart||0));}
    const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
    if(drag.edge==='start'){clip.startFrame=clamp(drag.start+delta,lower,drag.end-1);clip.endFrame=drag.end;if(timedMedia(clip))clip.trimStart=(drag.trimStart||0)+clip.startFrame-drag.start;}
    else if(drag.edge==='end'){clip.startFrame=drag.start;clip.endFrame=clamp(drag.end+delta,drag.start+1,upper);}
    else{const length=drag.end-drag.start;clip.startFrame=clamp(drag.start+delta,lower,Math.max(lower,upper-length));clip.endFrame=clip.startFrame+length;}
    this.$('timeline-body').classList.add('is-dragging');this.renderTimeline();
  }
  endTimelineDrag(event,cancel=false){
    const drag=this.timelineDrag;if(!drag||(event&&event.pointerId!==drag.pointerId))return;
    this.timelineDrag=null;
    const clip=this.draft.clips.find(value=>value.id===drag.id);
    if(cancel&&clip){clip.startFrame=drag.start;clip.endFrame=drag.end;if(drag.trimStart===undefined)delete clip.trimStart;else clip.trimStart=drag.trimStart;}
    this.suppressTimelineClick=!cancel&&drag.moved;this.$('timeline-body').classList.remove('is-dragging');
    if(this.$('timeline-body').hasPointerCapture?.(drag.pointerId))this.$('timeline-body').releasePointerCapture(drag.pointerId);
    this.save();this.render();
  }
  setPlayhead(value){this.attachmentPreview?.close();this.stopTimeline();if(this.draft.clips.some(clip=>mediaClip(clip)||clip.kind==='audio'))this.resultView=false;this.draft.playhead=Math.max(0,Math.min(this.draft.frames,Math.round(Number(value)||0)));this.save();this.renderTimeline();this.renderStage();this.syncTimelineVideo(true);}
  add(kind){
    if(this.busy())return;
    this.stopTimeline();
    if(kind!=='prompt'){this.$(kind+'-file').click();return;}
    const gap=this.insertionGap(kind);
    if(!gap)return;
    const clip={id:crypto.randomUUID(),kind,startFrame:gap.start,endFrame:Math.min(gap.end,gap.start+Math.max(1,Math.round(this.engine().frameStep*this.draft.fps/FPS))),text:'Direction cue',strength:1};
    this.draft.clips.push(clip);
    this.draft.playhead=gap.start;
    this.selectedClip=clip.id;
    this.message('');this.save();this.render();
  }
  async uploadVideo(file){
    if(!/\.(mp4|mov|mkv|webm)$/i.test(file.name)){this.message('Choose an MP4, MOV, MKV or WebM video.',true);return;}
    const gap=this.insertionGap('video');
    if(!gap)return;
    const {start,end}=gap;
    this.stopTimeline();
    this.uploading=true;
    this.message('Uploading '+file.name+'â€¦');
    this.render();
    try{
      const body=new FormData();
      body.append('file',file,file.name);
      const response=await this.api.fetchApi('/zura/studio/upload?kind=video',{method:'POST',body,timeoutMs:300000});
      const data=await response.json();
      if(!response.ok||!data.id||!data.file)throw Error(data.error?.message||data.error||'Could not upload this video.');
      const frames=Math.floor(Number(data.duration)*this.draft.fps+1e-6);
      const length=Math.min(end-start,frames);
      if(!Number.isFinite(length)||length<1)throw Error('The video is too short for the available space on the timeline.');
      const path=data.file.replaceAll('\\','/').split('/');
      const filename=path.pop(),subfolder=path.join('/');
      const asset={id:data.id,file:data.file,name:data.name||file.name,duration:data.duration,width:data.width,height:data.height,
        url:data.url||('/view?'+new URLSearchParams({filename,subfolder,type:'input'})),previewURL:data.preview_url,
        thumbnailURL:data.thumbnail_url,previewPending:data.preview_status==='preparing'};
      const clip={id:crypto.randomUUID(),kind:'video',startFrame:start,endFrame:start+length,
        trimStart:0,videoDurationFrames:frames,strength:1,asset};
      this.draft.clips.push(clip);
      this.draft.playhead=start;
      this.selectedClip=clip.id;
      this.resultView=false;
      this.save();
      this.updateModelRequirements();
      this.message('Video added to the shot track.');
    }catch(error){this.message(error.message,true);}
    finally{this.uploading=false;this.render();}
  }
  async refreshVideoPreview(clip){
    if(this.closed||this.activeVideo!==clip||this.previewRequest)return;
    this.previewRequest=clip;
    try{
      const response=await this.api.fetchApi('/zura/studio/assets/'+encodeURIComponent(clip.asset.id)+'/preview');
      const data=await response.json();
      if(!response.ok||!this.draft.clips.includes(clip))return;
      if(data.preview_status==='preparing'&&this.activeVideo===clip&&!this.closed){
        this.previewRetry=setTimeout(()=>{this.previewRetry=null;void this.refreshVideoPreview(clip);},900);
      }else if(data.preview_url){
        clip.asset.previewURL=data.preview_url;
        clip.asset.previewPending=false;
        this.save();
        if(!this.closed)this.renderStage();
      }else if(data.preview_status==='error'){
        clip.asset.previewPending=false;
        if(this.activeVideo===clip)this.message('Could not prepare a playback preview for this clip.',true);
      }
    }catch{}finally{
      this.previewRequest=null;
      if(!this.closed&&this.activeVideo!==clip&&this.activeVideo?.asset?.previewPending)void this.refreshVideoPreview(this.activeVideo);
    }
  }
  updateModelRequirements(){
    if(!this.modelInfo)return;
    this.availability=directorAvailability(this.modelInfo,this.config());
    this.setMissingContext();
  }
  async imageDimensions(file){if(typeof createImageBitmap==='function'){const bitmap=await createImageBitmap(file);const size={width:bitmap.width,height:bitmap.height};bitmap.close();return size;}const image=new Image(),url=URL.createObjectURL(file);try{return await new Promise((resolve,reject)=>{image.onload=()=>resolve({width:image.naturalWidth,height:image.naturalHeight});image.onerror=reject;image.src=url;});}finally{URL.revokeObjectURL(url);}}
  async audioMetadata(file){
    if(typeof Audio==='undefined')return{};
    const audio=new Audio(),url=URL.createObjectURL(file);
    try{return await new Promise(resolve=>{const finish=()=>{clearTimeout(timer);resolve(Number.isFinite(audio.duration)&&audio.duration>0?{duration:audio.duration}:{});};const timer=setTimeout(finish,8000);audio.onloadedmetadata=finish;audio.onerror=finish;audio.preload='metadata';audio.src=url;});}
    finally{audio.removeAttribute('src');audio.load();URL.revokeObjectURL(url);}
  }
  async upload(kind,file){if(this.busy())return;if(kind==='video')return this.uploadVideo(file);
    const gap=this.insertionGap(kind);
    if(!gap)return;
    this.stopTimeline();this.uploading=true;this.message(`Uploading ${file.name}…`);this.render();try{const form=new FormData();form.append('image',file);form.append('subfolder','zura_director');form.append('overwrite','false');const response=await this.api.fetchApi('/upload/image',{method:'POST',body:form,timeoutMs:300000});if(!response.ok)throw new Error('Upload failed. Choose the file again.');const uploaded=await response.json(),size=kind==='image'?await this.imageDimensions(file):await this.audioMetadata(file);if(!uploaded.name)throw new Error('ComfyUI did not return the uploaded file.');const asset={file:[uploaded.subfolder,uploaded.name].filter(Boolean).join('/'),filename:uploaded.name,subfolder:uploaded.subfolder||'',name:file.name,...size};const start=gap.start,length=kind==='audio'?Math.min(this.draft.frames-start,Math.ceil((asset.duration||this.draft.frames/this.draft.fps)*this.draft.fps)):1;const clip={id:crypto.randomUUID(),kind,startFrame:start,endFrame:Math.min(this.draft.frames,start+Math.max(1,length)),asset,...(kind==='audio'?{trimStart:0,audioDurationFrames:Math.ceil((asset.duration||this.draft.frames/this.draft.fps)*this.draft.fps)}:{}),text:'',strength:1};this.draft.clips.push(clip);this.draft.playhead=start;this.selectedClip=clip.id;this.resultView=false;this.save();this.message('');}catch(error){this.message(error.message,true);}finally{this.uploading=false;this.render();}}
  clip(){return this.draft.clips.find(value=>value.id===this.selectedClip)||null;}
  selectClip(id,focusTimeline=false){
    this.attachmentPreview?.close();
    this.selectedClip=id||null;
    const clip=this.clip();
    if(mediaClip(clip)||clip?.kind==='audio'){this.resultView=false;this.draft.playhead=clip.startFrame;}
    this.renderTimeline();this.renderStage();this.syncTimelineVideo(true);
    // Timeline buttons are rebuilt during selection and drag. Keep focus on their stable parent.
    if(focusTimeline)this.$('timeline-body').focus({preventScroll:true});
  }
  updateClip(patch,save=true){
    const clip=this.clip();if(!clip||this.busy())return;
    const oldStart=clip.startFrame,oldEnd=clip.endFrame,trim=clip.trimStart||0;
    Object.assign(clip,patch);
    if('startFrame' in patch||'endFrame' in patch){
      let {lower,upper}=this.editBounds(clip,oldStart,oldEnd);
      if(timedMedia(clip)){lower=Math.max(lower,oldStart-trim);const duration=sourceFrames(clip,this.draft.fps);if(duration>0)upper=Math.min(upper,oldStart+duration-trim);}
      clip.startFrame=Math.max(lower,Math.min(upper-1,'endFrame' in patch?upper-1:oldEnd-1,Math.round(Number(clip.startFrame)||0)));
      clip.endFrame=Math.max(clip.startFrame+1,Math.min(upper,Math.round(Number(clip.endFrame)||clip.startFrame+1)));
      if(timedMedia(clip))clip.trimStart=trim+clip.startFrame-oldStart;
    }
    if(save){this.save();this.render();}else this.renderTimeline();
  }
  deleteClip(){if(this.busy())return;this.stopTimeline();this.draft.clips=this.draft.clips.filter(value=>value.id!==this.selectedClip);this.selectedClip=null;this.updateModelRequirements();this.save();this.render();}
  changeRate(fps){
    if(this.busy()||!DIRECTOR_RATES.includes(fps)||fps===this.draft.fps)return;
    this.stopTimeline();
    const old=this.draft.fps;
    const clips=retimeClips(this.draft.clips,old,fps);
    const shot=shotClips(clips);
    if(shot.some((clip,i)=>i&&clip.startFrame<shot[i-1].endFrame)){
      this.$('fps').value=String(old);
      this.message('These short clips would share a frame at this FPS. Space them apart or choose a higher rate.',true);
      return;
    }
    this.draft.frames=Math.max(1,Math.round(this.draft.frames*fps/old));
    this.draft.playhead=Math.min(this.draft.frames,Math.round(this.draft.playhead*fps/old));
    this.draft.clips=clips;this.draft.fps=fps;
    this.updateModelRequirements();this.save();this.render();
  }
  changeFrames(){
    const frames=Number(this.$('frames').value);
    const max=Math.floor(this.engine().maxFrames*this.draft.fps/FPS);
    if(!Number.isInteger(frames)||frames<1||frames>max){this.$('frames').value=this.draft.frames;this.message('Choose a shot length between 1 and '+max+' frames.',true);return;}
    this.stopTimeline();this.draft.frames=frames;this.draft.playhead=Math.min(this.draft.playhead,frames);this.save();this.render();
  }
  changeEngine(value){
    if(value!=='h3'){this.cloud=false;this.message('');}
    this.draft.engine=DIRECTOR_ENGINES.some(item=>item.id===value)?value:this.draft.engine;
    this.updateModelRequirements();this.save();this.render();
  }
  sizeChanged(){const size=this.dimensions();this.draft.width=size.width;this.draft.height=size.height;this.save();this.render();}
  view(file,type='output'){return this.api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||type}));}
  resultFile(result=this.selectedResult){return result?.file||result||null;}
  showResult(result){if(!result)return;this.attachmentPreview?.close();this.stopTimeline();this.selectedResult=result;this.resultView=true;this.selectedClip=null;this.render();}
  playTimeline(){
    if(this.busy()||!this.draft.clips.length)return;
    this.attachmentPreview?.close();
    this.resultView=false;this.selectedClip=null;this.$('history').hidden=true;
    if(this.draft.playhead>=this.draft.frames)this.draft.playhead=0;
    let previous=performance.now(),elapsed=0;
    const start=this.draft.playhead;
    this.blockedPlayback=new WeakSet();
    this.playingTimeline=true;
    this.renderTimeline();
    this.renderStage();
    this.syncTimelineAudio();
    const tick=now=>{
      if(!this.playingTimeline)return;
      const source=this.$('source-video');
      const waiting=this.activeVideo&&source.readyState<2&&(!source.error||this.activeVideo.asset.previewPending);
      if(waiting){
        for(const player of this.timelineAudio?.values()||[])if(!player.paused)player.pause();
        previous=now;
        this.timelineTick=requestAnimationFrame(tick);
        return;
      }
      elapsed+=now-previous;
      previous=now;
      this.draft.playhead=Math.min(this.draft.frames,start+Math.floor(elapsed*this.draft.fps/1000));
      this.renderTransport();
      if(this.draft.playhead>=this.draft.frames){this.stopTimeline();this.renderStage();this.syncTimelineVideo(true);return;}
      this.renderStage();
      this.syncTimelineAudio();
      this.timelineTick=requestAnimationFrame(tick);
    };
    this.timelineTick=requestAnimationFrame(tick);
  }
  stopTimeline(){
    if(!this.playingTimeline)return;
    this.playingTimeline=false;
    cancelAnimationFrame(this.timelineTick);
    this.$('source-video').pause?.();
    for(const player of this.timelineAudio?.values()||[]){player.pause?.();player.removeAttribute('src');player.load?.();}
    this.timelineAudio?.clear();
    this.save();
    this.renderTransport();
  }
  syncMedia(player,clip,seek=false){
    const time=((clip.trimStart||0)+Math.max(0,Math.min(this.draft.playhead,clip.endFrame-1)-clip.startFrame))/this.draft.fps;
    if(player.readyState>=1&&(seek||Math.abs(player.currentTime-time)>.15))player.currentTime=time;
    if(this.playingTimeline&&player.readyState>=1&&player.paused&&!this.blockedPlayback?.has(player)){
      const blocked=this.blockedPlayback;
      const attempt=player.play?.();
      attempt?.catch(()=>blocked.add(player));
    }
  }
  syncTimelineVideo(seek=false){
    if(this.activeVideo)this.syncMedia(this.$('source-video'),this.activeVideo,seek);
  }
  syncTimelineAudio(){
    const players=this.timelineAudio??=new Map();
    const active=this.draft.clips.filter(clip=>clip.kind==='audio'&&clip.asset&&clip.startFrame<=this.draft.playhead&&clip.endFrame>this.draft.playhead);
    for(const [id,player] of players)if(!active.some(clip=>clip.id===id)){
      player.pause?.();player.removeAttribute('src');player.load?.();players.delete(id);
    }
    for(const clip of active){
      let player=players.get(clip.id);
      if(!player){
        player=document.createElement('audio');
        player.preload='auto';
        player.onloadedmetadata=()=>{if(players.get(clip.id)===player)this.syncMedia(player,clip,true);};
        player.src=this.view(clip.asset,'input');
        players.set(clip.id,player);
      }
      this.syncMedia(player,clip);
    }
  }
  renderTransport(){
    const progress=100*this.draft.playhead/this.timelineFrames();
    this.$('playhead').style.left='calc('+progress+'% + '+(14-28*progress/100)+'px)';
    this.$('playhead-frame').value=this.draft.playhead;
    this.$('time-readout').textContent=(this.draft.playhead/this.draft.fps).toFixed(2)+'s · '+this.draft.playhead+'f';
    const play=this.$('play');
    play.textContent=this.playingTimeline?'Pause timeline':'Play timeline';
    play.setAttribute('aria-label',play.textContent);play.setAttribute('aria-pressed',String(!!this.playingTimeline));
    play.disabled=this.busy()||!this.draft.clips.length;
  }
  renderStage(){
    const result=this.resultView?this.resultFile():null;
    const frame=Math.min(this.draft.playhead,this.draft.frames-1);
    const active=kind=>this.draft.clips.find(clip=>clip.kind===kind&&clip.startFrame<=frame&&clip.endFrame>frame);
    const direction=active('prompt');
    const video=!result?active('video'):null;
    const image=!result&&!video?(active('image')||(!this.playingTimeline&&!direction&&this.draft.playhead===0?this.draft.clips.find(clip=>clip.kind==='image'&&clip.startFrame===0):null))?.asset:null;
    const source=this.$('source-video'),output=this.$('result');
    this.$('stage').classList.toggle('is-empty',!(result||video||image));
    const empty=this.$('empty');
    if(empty){
      empty.querySelector('strong').textContent=direction?'Direction':this.draft.clips.length?'Generated section':'Build the first shot';
      empty.querySelector('span').textContent=direction?.text||(this.draft.clips.length?'This section is created when you generate the shot.':'Add an image or video below, then describe the shot');
    }
    this.$('preview').hidden=!image;
    source.hidden=!video;
    output.hidden=!result;
    if(image){
      const url=this.view(image,'input');
      if(this.$('preview').getAttribute('src')!==url)this.$('preview').src=url;
    }
    if(this.activeVideo!==video){
      clearTimeout(this.previewRetry);
      this.previewRetry=null;
      if(this.activeVideo)source.pause?.();
      this.activeVideo=video;
    }
    if(video){
      const url=this.api.apiURL(video.asset.previewURL||video.asset.url);
      if(source.getAttribute('src')!==url)source.src=url;
      const poster=video.asset.thumbnailURL?this.api.apiURL(video.asset.thumbnailURL):'';
      if(source.getAttribute('poster')!==poster)source.poster=poster;
      if(video.asset.previewPending&&!this.previewRetry)void this.refreshVideoPreview(video);
      this.syncTimelineVideo();
    }else if(source.hasAttribute('src')){
      source.pause?.();
      source.removeAttribute('src');
      source.load?.();
    }
    if(result){
      const url=this.view(playbackFile(result));
      if(output.getAttribute('src')!==url)output.src=url;
      this.$('result-name').textContent=result.filename||result.name||'Finished shot';
      this.$('download').href=this.view(result);
      this.$('download').download=result.filename||'zura-director.mp4';
      this.$('download').hidden=false;
    }else if(output.hasAttribute('src')){output.pause?.();output.removeAttribute('src');}
    this.$('result-meta').hidden=!result;
    this.previewZoom?.update(result?output.src:video?source.src:image?this.$('preview').src:'');
  }
  renderTimeline(){
    const frames=this.timelineFrames(),pct=n=>100*n/frames;
    const shot=[],audio=[];
    for(const clip of this.draft.clips){
      const selected=clip.id===this.selectedClip?'true':'false';
      const left=pct(clip.startFrame),right=pct(clip.endFrame);
      const label=(clip.kind==='prompt'?clip.text:clip.asset?.name)||({image:'Image',video:'Video',prompt:'Direction',audio:'Sound'})[clip.kind];
      const handles='<span class="zdir-edge" data-edge="start" aria-hidden="true"></span><span class="zdir-edge" data-edge="end" aria-hidden="true"></span>';
      const content=clip.kind==='video'&&clip.asset?.thumbnailURL?`<img class="zdir-video-thumb" draggable="false" src="${escape(this.api.apiURL(clip.asset.thumbnailURL))}" alt=""/><span class="zdir-cue-label">${escape(label)}</span>`:clip.kind==='image'&&clip.asset?`<img draggable="false" src="${escape(this.view(clip.asset,'input'))}" alt=""/><b>${clip.startFrame}–${clip.endFrame}</b>`:`<span class="zdir-cue-label">${escape(label)}</span>`;
      const button=`<button type="button" class="${clip.kind==='image'?'zdir-anchor':'zdir-cue'}" data-kind="${clip.kind}" data-clip="${escape(clip.id)}" aria-pressed="${selected}" aria-label="${escape(label)} · frames ${clip.startFrame} to ${clip.endFrame}. Drag to move; drag edges to resize." style="left:${left}%;width:${right-left}%" title="${escape(label)} · ${clip.startFrame}–${clip.endFrame}f">${content}${handles}</button>`;
      (clip.kind==='audio'?audio:shot).push(button);
    }
    this.page.querySelector('[data-track="shot"]').innerHTML=shot.join('');
    this.page.querySelector('[data-track="audio"]').innerHTML=audio.join('');
    this.renderTransport();
    const overflow=this.draft.clips.filter(clip=>clip.endFrame>this.draft.frames);
    this.$('timeline-note').textContent=overflow.length?`${overflow.length} cue${overflow.length===1?'':'s'} outside the current length`:'Drag to move · drag edges to resize · double-click to add · Delete to remove';this.$('timeline-note').classList.toggle('is-warning',!!overflow.length);const selected=this.clip(),preview=this.$('anchor-preview');preview.hidden=!selected||selected.kind!=='image';if(selected?.kind==='image'&&selected.asset){preview.style.setProperty('--zdir-x',`${pct(selected.startFrame)}%`);preview.querySelector('img').src=this.view(selected.asset,'input');preview.querySelector('small').textContent=`Frame ${selected.startFrame}`;}this.$('inspector').hidden=!selected;
    this.$('original-wrap').hidden=this.$('original-hint').hidden=!mediaClip(selected)||!!(this.cloud&&!selected.useOriginal);
    if(mediaClip(selected)){
      this.$('original').checked=selected.useOriginal===true;
      this.$('original-hint').textContent=selected.useOriginal?'Keep the source in the finished video.':'Generate a close match to the source.';
    }
    if(selected){this.$('clip-start').value=selected.startFrame;this.$('clip-end').value=selected.endFrame;this.$('clip-text').value=selected.text||'';this.$('clip-strength').value=selected.strength??1;this.$('clip-text-wrap').hidden=selected.kind!=='prompt';this.$('clip-strength-wrap').hidden=(this.cloud&&(selected.strength??1)===1)||selected.useOriginal===true||selected.kind==='video'&&this.draft.engine==='h3';this.$('clip-end').disabled=this.busy();this.$('delete-clip').textContent=`Delete ${selected.kind==='prompt'?'direction':selected.kind}`;}}
  renderHistory(){this.$('history').innerHTML=this.items.length?this.items.map((item,index)=>{const file=item.file||item;return`<button type="button" class="zdir-tool" data-result="${index}"><video src="${escape(this.view(playbackFile(file),'output'))}" muted playsinline preload="metadata"></video><span>${escape(item.config?.prompt||file.filename||'Director shot')}<small>${item.config?.engine==='h3'?'MiniMax H3':'LTX 2.5'} · ${item.config?.frames||'?'} frames</small></span></button>`;}).join(''):'<p class="zdir-note">No finished shots yet.</p>';}
  render(){if(!this.page)return;
    if(!this.job||this.job.cancelPending)this.nativeSamplePreview?.clear();
    const busy=this.busy(),engine=this.engine(),size=this.dimensions(),source=this.sourceAsset();this.$('prompt').value=this.draft.prompt;this.$('frames').value=this.draft.frames;this.$('steps').value=this.draft.steps;this.$('seed').value=this.draft.seed;this.$('random').checked=this.draft.random;this.$('size-preset').value=this.draft.sizePreset;this.$('megapixels').value=Math.max(.25,Math.min(8.35,this.draft.sizePreset==='source'&&this.draft.sourceSize&&size.outputWidth?size.outputWidth*size.outputHeight/1e6:this.draft.megapixels));this.$('mp-value').textContent=`${Number(this.$('megapixels').value).toFixed(2)} MP`;this.$('width').value=size.width;this.$('height').value=size.height;this.$('custom-size').hidden=this.draft.sizePreset!=='custom';this.$('megapixels').closest('label').hidden=this.draft.sizePreset==='custom';this.$('megapixels').disabled=busy;this.$('source-size').hidden=!source;this.$('source-size').disabled=busy;const exact=this.draft.sizePreset==='source'&&source?.width&&source?.height;this.$('size-label').textContent=`${exact?'Source':this.draft.sizePreset[0]?.toUpperCase()+this.draft.sizePreset.slice(1)} · ${(size.width*size.height/1e6).toFixed(2)} MP`;this.$('size-note').textContent=`${size.width} × ${size.height} px · ${CAP.dimensionStep}px grid${size.outputWidth&&(size.outputWidth!==size.width||size.outputHeight!==size.height)?` · restores ${size.outputWidth} × ${size.outputHeight}`:''}`;this.$('fps').value=String(this.draft.fps);this.$('frames').min=1;this.$('frames').max=Math.floor(engine.maxFrames*this.draft.fps/FPS);this.$('frame-count').textContent=`${this.draft.frames}f · ${(this.draft.frames/this.draft.fps).toFixed(2)}s`;this.$('engine').value=engine.id;this.$('steps').min=engine.minSteps;this.$('steps').max=engine.maxSteps;this.$('steps').disabled=true;this.syncTarget(engine.id==='h3',this.cloud,busy);
    this.$('quick').hidden=this.cloud;
    this.$('steps').closest('label').hidden=this.cloud;
    this.$('graph').hidden=this.cloud;
    this.enginePicker?.sync();
    this.$('generate').disabled=busy||(!this.cloud&&!this.availability?.ready);this.$('generate').textContent=this.cloud?(busy?'Cloud…':'Check cloud price'):busy?'Generating…':'Generate video';this.$('graph').disabled=busy||!this.availability?.ready;this.$('progress').hidden=!busy;this.$('progress-title').textContent=this.job?.cancelPending?'Cancelling…':this.pendingSubmission?'Checking the run':'Preparing your shot';this.$('progress-detail').textContent=this.job?.cancelPending?'Waiting for ComfyUI to stop this run':this.pendingSubmission?'Reconnecting without submitting again':this.elapsed();this.$('cancel').disabled=!this.job||!!(this.job.cancelPending&&!this.job.cancelRetryAvailable);for(const id of ['engine','prompt','size-preset','width','height','frames','seed','random','fps','original','clip-start','clip-end','clip-text','clip-strength','delete-clip'])this.$(id).disabled=busy;for(const button of this.page.querySelectorAll('[data-add]'))button.disabled=busy;if(this.cloud){
      this.$('progress-title').textContent=this.job?.cancelPending?'Cancellation requested':this.job?'Rendering in cloud':'Checking cloud price';
      this.$('progress-detail').textContent=this.job?this.elapsed():'Preparing H3 references';
    }
    const setup=this.cloud?'':this.loadingModels?'Checking Director setup…':this.availability?.ready===false?(this.availability.error||`Missing ${this.availability.missing?.length||0} Director requirement${this.availability.missing?.length===1?'':'s'}`):'';if(setup&&!this.$('note').textContent)this.message(setup,this.availability?.ready===false);this.$('cloud-note').hidden=!this.cloud||busy;
    this.renderTimeline();this.renderStage();this.renderHistory();}
  async generateCloud(){
    this.submitting=true;this.message('Checking H3 cloud price…');this.render();
    const config=this.config();
    try{
      if(!config.prompt)throw Error('Describe the shot before generating.');
      if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];
      const shot=directorCloudShot(config);
      const result=await runCloud(this.api,{mode:'director',config:shot},()=>!this.closed&&this.cloud,id=>{
        this.job={id,cloud:true,config,started:Date.now()};this.save();
      });
      this.message(result?'Cloud render submitted.':'');
      if(result)this.startPolling();
    }catch(error){this.job=null;this.message(error.message,true);}
    finally{this.submitting=false;this.save();this.render();}
  }
  async pollCloud(){
    if(this.polling||this.submitting)return;
    const job=this.job;this.polling=true;
    try{
      const data=await cloudRequest(this.api,'/'+job.id);
      if(this.job!==job)return;
      if(data.state==='complete'||data.state==='failed'){
        this.job=null;this.stopPolling();
        if(data.file){
          this.items.unshift({file:data.file,config:job.config});this.items=this.items.slice(0,16);
          this.showResult(this.items[0]);this.message('H3 cloud shot complete.');
        }else this.message(data.error||'Cloud render failed.',true);
        this.save();this.render();
      }else{
        this.$('progress-title').textContent=job.cancelPending?'Cancellation requested':data.state==='finishing'?'Saving video':'Rendering in cloud';
        this.$('progress-detail').textContent=this.elapsed();
      }
    }catch{this.message('Reconnecting to your cloud render…');}
    finally{this.polling=false;}
  }
  async generate(){if(this.busy())return;this.stopTimeline();if(this.cloud)return this.generateCloud();if(!this.modelInfo)await this.loadModels();else{this.availability=directorAvailability(this.modelInfo,this.config());this.setMissingContext();}if(!this.availability?.ready){this.message(this.availability?.error||'Install the missing Director requirements before generating.',true);return;}if(!this.draft.prompt.trim()){this.message('Describe the shot before generating.',true);return;}this.submitting=true;this.resultView=false;this.message('Preparing the Director graph…');this.render();try{const config=this.config();if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];const graph=buildDirectorGraph(config,this.modelInfo);
      const previewMethod=await nativePreviewMethod(this.api,config.engine);
      await submitOwnedGraph(this,graph,config,previewMethod,{zura_director:true,comfy_usage_source:'zura-studio'});}catch(error){this.message(error.message,true);}finally{this.submitting=false;this.save();this.render();}}
  startPolling(){if(this.pollTimer)return;this.pollTimer=setInterval(()=>this.poll(),1500);this.poll();}
  stopPolling(){clearInterval(this.pollTimer);this.pollTimer=null;}
  async poll(){if(this.job?.cloud)return this.pollCloud();if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);if(!this.job||this.polling)return;const job=this.job;this.polling=true;try{const history=await this.fetch('/history/'+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;if(entry?.status?.completed||entry?.status?.status_str==='error'){const output=entry.outputs?.save||{},files=[...(output.images||[]),...(output.gifs||[]),...(output.videos||[]),...(output.files||[])];this.job=null;this.stopPolling();if(files.length){this.items.unshift({file:files[0],config:job.config});this.items=this.items.slice(0,16);this.showResult(this.items[0]);this.message('Director shot complete.');}else this.message(entry.status?.messages?.find(message=>message[0]==='execution_error')?.[1]?.exception_message||'The run finished without a video.',true);this.save();this.render();return;}const queue=await this.fetch('/queue'),running=queue.queue_running?.some(row=>row[1]===job.id),pending=queue.queue_pending?.some(row=>row[1]===job.id);if(!running&&!pending){const again=await this.fetch('/history/'+encodeURIComponent(job.id));if(!again[job.id]&&this.job===job){this.job=null;this.stopPolling();this.message(job.cancelPending?'Director run cancelled. Saved shots are unchanged.':'This run is no longer in ComfyUI’s queue.',true);this.save();this.render();return;}}if(this.job?.cancelPending){this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run';}else this.$('progress-detail').textContent=running?this.elapsed():'Waiting for other ComfyUI jobs';}catch{this.message('Connection interrupted. Reconnecting to your saved Director run…');}finally{this.polling=false;}}
  async cancel(){
    if(!this.job?.cloud)return cancelOwnedJob(this);
    const job=this.job;
    try{
      await cloudRequest(this.api,'/'+job.id+'/cancel',{});
      if(this.job===job){job.cancelPending=true;job.cancelRetryAvailable=false;this.save();this.render();}
    }catch(error){this.message(error.message,true);}
  }
  async graph(){if(!this.modelInfo)await this.loadModels();await openStudioGraph(this.studio,buildDirectorGraph(this.config(),this.modelInfo),'Director · Current settings','director');}
  async paste(event){const item=Array.from(event.clipboardData?.items||[]).find(value=>value.kind==='file'&&value.type.startsWith('image/'));if(!item)return;event.preventDefault();event.stopPropagation();const file=item.getAsFile();if(file)await this.upload('image',file);}
  open(){this.closed=false;this.page.hidden=false;attachWorkspaceSamplePreview(this,this.$('stage'));if(!this.cloud)this.modelDownloads.resume();if(!this.cloud&&!this.modelInfo)void this.loadModels();if(this.job||this.pendingSubmission)this.startPolling();this.render();}
  close(){this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.stopTimeline();clearTimeout(this.previewRetry);this.previewRetry=null;this.endTimelineDrag(null,true);this.save();this.stopPolling();this.closed=true;this.page.hidden=true;this.$('result').pause?.();this.modelDownloads.close();}
  reset(){if(this.busy())return false;this.stopTimeline();this.stopPolling();this.draft=this.defaults({engine:this.draft.engine});this.selectedClip=null;this.selectedResult=null;this.resultView=false;this.$('history').hidden=true;this.message('');this.job=null;this.pendingSubmission=null;this.save();this.render();return true;}
  dispose(){this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.closed=true;this.stopTimeline();clearTimeout(this.previewRetry);this.previewRetry=null;this.endTimelineDrag(null,true);this.stopPolling();this.api.removeEventListener?.('progress',this.onProgress);this.disposeExecuting?.();this.previewZoom?.dispose();this.modelDownloads.dispose();this.page.remove();}
}
