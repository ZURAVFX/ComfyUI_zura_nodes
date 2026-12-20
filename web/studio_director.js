import {takeTiming} from './studio_take_timing.js';
import {reviewDeployment,pollDeployment,cancelDeployment,isDeploymentJob} from './director_deployment.js';
import {videoPreflight} from './studio_core_video.js';
import {coreProfile} from './studio_core_profile.js';
import {DIRECTOR_RATES,retimeClips} from './director_timeline.js';
import {localTimelineReason,cloudControls,bindDirectorCloud,renderDirectorCloud,creditPlan,isDirectorCloudJob,recoverCredits,startDirectorCloud} from './director_cloud.js';
import {openStudioGraph} from './studio_graph_view.js';
import {playbackFile} from './studio_delivery_formats.js';
import {workspaceStorage} from './studio_storage.js';
import {StudioModelDownloads,directorLocalAvailability} from './studio_model_download.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {installOwnedExecuting} from './studio_progress.js';
import {frameSourceResolution} from './frame_source_resolution.js';
import {RESOLUTION_SHAPES, ResolutionPicker, resolutionSize} from './studio_resolution.js';
import {attachWorkspaceSamplePreview,nativePreviewMethod} from './studio_live_preview.js';
import {PreviewZoom} from './studio_preview_zoom.js';
import {AttachmentPreview} from './studio_composer_patterns.js';
import {DIRECTOR_ENGINES,directorAvailability,buildDirectorGraph} from './director_recipes.js';

const KEY='zura-director-v1',FPS=24,CAP={dimensionStep:32,minDimension:256,maxDimension:4096,maxPixels:8_388_608};
function directorBlocker(availability){
  const packs={LTXDirector:'LTX Director',LTXDirectorGuide:'LTX Director',VHS_LoadVideoFFmpeg:'Video Helper Suite',GetImagesFromBatchIndexed:'KJNodes'};
  const missing=[...new Set((availability.missingNodes||[]).map(node=>packs[node]||node))];
  return missing.length?'Not loaded in this ComfyUI session: '+missing.join(', ')+'. Check Setup.':
    'Missing local models. Open Setup to check the files for this shot.';
}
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
// A clip placed on the H3 timeline is time-bound. Untimed references remain
// available in Reference to video, not as a silent replacement for this timeline.
const directorRoute=engine=>engine==='h3'?'h3_director_local':engine+'_director';
const localDirectorGraph=(config,info)=>videoPreflight(buildDirectorGraph(config,info),info,{timedDirector:config.engine==='h3'});
const timedMedia=clip=>clip?.kind==='audio'||clip?.kind==='video';
const sourceFrames=(clip,fps)=>Number(clip[clip.kind+'DurationFrames']||Math.floor((clip.asset?.duration||0)*fps));
const PRESETS=Object.fromEntries(RESOLUTION_SHAPES.filter(([, , ratio])=>ratio).map(([id, , ratio])=>[id,ratio]));
const escape=value=>String(value??'').replace(/[&<>"']/g,char=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[char]));
const icon=path=>`<svg class="zdir-icon" viewBox="0 0 20 20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${path}</svg>`;
const icons={video:icon('<rect x="2" y="5" width="11" height="10" rx="2"/><path d="m13 8 5-3v10l-5-3z"/>'),image:icon('<rect x="3" y="3" width="14" height="14" rx="2"/><circle cx="7" cy="7" r="1"/><path d="m3 14 4-4 4 4 2-2 4 4"/>'),prompt:icon('<path d="M4 4h12v9H9l-5 3z"/><path d="M7 8h6"/>'),audio:icon('<path d="M4 9v2m4-5v8m4-10v12m4-8v4"/>'),graph:icon('<path d="m10 3 7 4-7 4-7-4zM3 10l7 4 7-4M3 14l7 4 7-4"/>'),download:icon('<path d="M10 3v10m-4-4 4 4 4-4M4 16h12"/>')};

export class DirectorWorkspace{
  constructor(owner){this.storage=workspaceStorage(owner);
    this.owner=owner;this.api=owner.api;this.app=owner.app;this.studio=owner.studio;this.root=owner.root;
    let saved={};
    try{this.storedDraft=this.storage.getItem(KEY);saved=JSON.parse(this.storedDraft||'{}')||{};}
    catch{this.draftUnreadable=true;}
    this.draft=this.defaults(saved.config);
    this.savedDrafts=Array.isArray(saved.savedDrafts)?saved.savedDrafts:[];
    this.sharedQuality=saved.sharedQuality;
    this.localTurboOff=saved.localTurboOff===true;
    this.undoStack=[];this.redoStack=[];this.timelineBaseline=this.timelineSnapshot();
    this.items=Array.isArray(saved.items)?saved.items.slice(0,16):[];
    this.job=isDirectorCloudJob(saved.job)?null:saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.selectedClip=null;this.selectedResult=saved.resultView===false?null:saved.selectedResult||this.items[0]||null;this.resultView=saved.resultView!==false&&!!this.selectedResult;
    this.submitting=false;this.uploading=false;this.polling=false;this.modelRevision=0;this.modelInfo=null;this.availability=null;
    this.page=document.createElement('section');this.page.className='zdir-page';this.page.hidden=true;
    this.page.innerHTML=`
      <header class="zdir-heading"><div><h2>Director</h2><p>Place images, video, direction and sound on one shot timeline</p></div><div class="zdir-heading-actions"><div class="zdir-edits" role="group" aria-label="Timeline edits">
        <button id="zdir-undo" type="button" aria-label="Undo timeline edit" title="Undo timeline edit (Ctrl+Z)">${icon('<path d="M8 4 3 9l5 5M3 9h8a6 6 0 0 1 6 6v1"/>')}</button>
        <button id="zdir-redo" type="button" aria-label="Redo timeline edit" title="Redo timeline edit (Ctrl+Shift+Z)">${icon('<path d="m12 4 5 5-5 5M17 9H9a6 6 0 0 0-6 6v1"/>')}</button>
      </div><button type="button" class="zdir-tool" id="zdir-history-toggle" aria-controls="zdir-history" aria-expanded="false">History</button><div class="zdir-headerrestart"></div></div></header>
      <div class="zdir-stage is-empty" id="zdir-stage">
        <img id="zdir-preview" alt="Selected director frame" hidden/><video id="zdir-source-video" muted playsinline preload="metadata" hidden></video><video id="zdir-result" controls playsinline hidden></video>
        <div class="zdir-empty" id="zdir-empty"><strong>Build the first shot</strong><span>Describe the shot below or add a guide to the timeline</span></div>
        <div class="zdir-result-meta" id="zdir-result-meta" hidden><span id="zdir-result-name"></span><a id="zdir-download" download hidden>${icons.download}Download</a></div>
        <div class="zdir-history" id="zdir-history" role="dialog" aria-label="Director history" hidden></div>
        <div class="zdir-progress" id="zdir-progress" hidden><strong id="zdir-progress-title">Preparing your shot</strong><span id="zdir-progress-detail"></span><progress id="zdir-bar" max="100" aria-label="Generation progress"></progress><button type="button" class="zdir-tool" id="zdir-cancel">Cancel run</button>
          <div id="zdir-cloud-tracking" hidden><span>This render may still be running and using credits. Check your <a href="https://cloud.comfy.org/" target="_blank" rel="noopener noreferrer">Comfy Cloud queue</a> before submitting again.</span><button type="button" class="zdir-tool" id="zdir-cloud-recover" hidden>Retry recovery</button><button type="button" class="zdir-tool" id="zdir-cloud-dismiss">Stop tracking locally</button></div></div>
      </div>
      <section class="zdir-timeline" aria-label="Director timeline">
        <div class="zdir-timeline-head">
          <strong>Shot timeline</strong>
          <div class="zdir-playback" role="group" aria-label="Playback">
            <button type="button" class="zdir-tool zdir-transport" id="zdir-play" aria-label="Play timeline">Play</button>
            <span class="zdir-frame-readout" id="zdir-time-readout">0:00</span>
            <label class="zdir-rate">FPS <select id="zdir-fps" aria-label="Timeline FPS">${DIRECTOR_RATES.map(rate=>`<option value="${rate}">${rate}</option>`).join('')}</select></label>
          </div>
          <div class="zdir-cue-tools" role="group" aria-label="Add to timeline">
            <button type="button" class="zdir-tool" data-add="image" title="Add image">${icons.image}Image</button>
            <button type="button" class="zdir-tool" data-add="video" title="Add video">${icons.video}Video</button>
            <button type="button" class="zdir-tool" data-add="prompt" title="Add direction cue">${icons.prompt}Direction</button>
            <button type="button" class="zdir-tool" data-add="audio" title="Add sound">${icons.audio}Sound</button>
          </div>
        </div>
        <div class="zdir-timeline-body" id="zdir-timeline-body" tabindex="-1"><div class="zdir-ruler" aria-hidden="true"></div><div class="zdir-track zdir-track-shot" data-track="shot" role="group" aria-label="Shot track"></div><div class="zdir-track zdir-track-audio" data-track="audio" role="group" aria-label="Sound track"></div><div class="zdir-playhead" id="zdir-playhead"></div></div>
        <div class="zdir-anchor-preview" id="zdir-anchor-preview" hidden><img alt="Selected anchor"/><small></small></div><form class="zdir-inspector" id="zdir-inspector" hidden><div class="zdir-inspector-row"><label>Start<input id="zdir-clip-start" type="number" min="0" step="1"/></label><label>End (exclusive)<input id="zdir-clip-end" type="number" min="1" step="1"/></label></div><label id="zdir-clip-text-wrap">Direction<textarea id="zdir-clip-text"></textarea></label><label class="zdir-original-option" id="zdir-original-wrap"><input type="checkbox" id="zdir-original" aria-describedby="zdir-original-hint"/>Use original frames</label><small id="zdir-original-hint"></small><div class="zdir-inspector-row"><label id="zdir-clip-strength-wrap">Strength<input id="zdir-clip-strength" type="number" min="0" max="1" step="0.05"/></label><button type="button" class="zdir-tool" id="zdir-delete-clip">Delete cue</button></div></form>
        <div class="zdir-timeline-foot"><label>Frame <input id="zdir-playhead-frame" type="number" min="0" step="1"/></label><span id="zdir-frame-count"></span><span class="zdir-timeline-note" id="zdir-timeline-note"></span></div>
      </section>
      <section class="zdir-composer"><textarea id="zdir-prompt" aria-label="Director prompt" placeholder="Describe the shot, motion and camera direction"></textarea><div class="zdir-composer-row"><div class="zdir-model" id="zdir-model"><select id="zdir-engine" aria-label="Director model"><option value="ltx">LTX 2.5 Director</option><option value="h3">MiniMax H3 Director</option></select></div><details class="zdir-tool-popup zdir-tool zdir-size zc-tool-popup"><summary aria-label="Output resolution">Resolution</summary><div class="zc-tool-panel"></div></details><label class="zdir-small">Frames <input id="zdir-frames" type="number" min="9" max="362" step="1" value="49"/></label><label class="zdir-small">Seed <input id="zdir-seed" type="number" min="0" step="1" value="42"/></label><label class="zdir-small random"><input id="zdir-random" type="checkbox"/>Randomise</label><details class="zdir-tool-popup zdir-tool zc-tool-popup" id="zdir-model-downloads"></details><button type="button" class="zdir-tool" id="zdir-graph">${icons.graph}Graph</button><span class="zdir-spacer"></span>${cloudControls}<button type="button" class="gs-primary zdir-generate" id="zdir-generate" aria-describedby="zdir-readiness">Generate video</button></div><div class="zdir-quick-host" id="zdir-quick"></div><p class="zdir-note" id="zdir-cloud-hint" hidden></p><p class="zdir-note" id="zdir-readiness" aria-live="polite" hidden></p><p class="zdir-note" id="zdir-note" role="status" aria-live="polite"></p><input id="zdir-image-file" type="file" accept="image/png,image/jpeg,image/webp" hidden/><input id="zdir-video-file" type="file" accept="video/*,.mp4,.mov,.mkv,.webm" hidden/><input id="zdir-audio-file" type="file" accept="audio/*,.wav,.mp3,.flac,.ogg,.m4a" hidden/></section>`;
    this.root.append(this.page);
    if(coreProfile())this.$('engine').querySelector('option[value="ltx"]')?.remove();
    this.sizePicker=new ResolutionPicker(this.page.querySelector('.zdir-size'),{
      prefix:'zdir-resolution',cap:{step:CAP.dimensionStep,min:CAP.minDimension,max:CAP.maxDimension,maxPixels:CAP.maxPixels},
      change:patch=>{
        if(this.busy())return;
        if(patch.shape){
          if(patch.shape==='custom'){const {width,height}=this.dimensions();Object.assign(this.draft,{width,height});}
          this.draft.sizePreset=patch.shape==='source_size'?'source':patch.shape;
          this.draft.sourceSize=patch.shape==='source_size';
        }
        if(patch.megapixels!==undefined)this.draft.megapixels=patch.megapixels;
        if(patch.width!==undefined){this.draft.width=patch.width;this.draft.height=patch.height;}
        this.sizeChanged();
      },
    });
    this.modelDownloads=new StudioModelDownloads(this.$('model-downloads'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.loadModels());
    this.modelDownloads.mountQuick(this.$('quick'));
    this.enginePicker=this.modelDownloads.attachPicker?.(this.$('engine'),{
      resolveOption:val=>({key:directorRoute(val),readyOverride:val===this.draft.engine?this.availability?.ready:undefined})
    });
    this.previewZoom=new PreviewZoom(this.$('stage'),()=>!this.$('result').hidden?this.$('result'):!this.$('source-video').hidden?this.$('source-video'):!this.$('preview').hidden?this.$('preview'):null);
    this.bind();this.disposeExecuting=installOwnedExecuting(this.api,event=>this.executing(event));this.installProgress();this.render();
  }
  defaults(config={}){const engine=coreProfile()?'h3':DIRECTOR_ENGINES.some(value=>value.id===config.engine)?config.engine:DIRECTOR_ENGINES[0]?.id||'ltx';const fps=DIRECTOR_RATES.includes(Number(config.fps))?Number(config.fps):FPS;
    const model=DIRECTOR_ENGINES.find(value=>value.id===engine);
    const frames=Number.isInteger(config.frames)&&config.frames>0?config.frames:Math.round(model.defaultFrames*fps/FPS);
    return{engine,fps,prompt:String(config.prompt||''),width:Number(config.width)||1152,height:Number(config.height)||640,frames,steps:8,seed:Number.isFinite(Number(config.seed))&&config.seed!==null&&config.seed!==''?Math.max(0,Math.round(Number(config.seed))):42,random:!!config.random,clips:restoreClips(config.clips),sizePreset:['source','custom',...Object.keys(PRESETS)].includes(config.sizePreset)?config.sizePreset:'source',megapixels:Number(config.megapixels)||1,sourceSize:config.sourceSize!==false,playhead:Math.max(0,Number(config.playhead)||0)};}
  $(id){return this.page.querySelector('#zdir-'+id);}
  engine(){return DIRECTOR_ENGINES.find(value=>value.id===this.draft.engine)||DIRECTOR_ENGINES[0];}
  sourceAsset(){return this.draft.clips.filter(clip=>mediaClip(clip)&&clip.asset).sort((a,b)=>a.startFrame-b.startFrame)[0]?.asset||null;}
  snap(value){return Math.max(CAP.minDimension,Math.min(CAP.maxDimension,Math.round((Number(value)||CAP.minDimension)/CAP.dimensionStep)*CAP.dimensionStep));}
  dimensions(){
    const {sizePreset,width,height,sourceSize,megapixels}=this.draft;
    if(sizePreset==='custom')return {width:this.snap(width),height:this.snap(height)};
    const source=this.sourceAsset();
    if(sizePreset==='source'&&source?.width&&source?.height)return frameSourceResolution(source,CAP,sourceSize?null:megapixels);
    return resolutionSize(PRESETS[sizePreset]||16/9,megapixels,{step:CAP.dimensionStep,min:CAP.minDimension,max:CAP.maxDimension,maxPixels:CAP.maxPixels});
  }
  config(){const size=this.dimensions(),quality=this.draft.engine==='h3'&&this.localTurboOff&&!this.deploymentMode&&!this.creditMode;return{engine:this.draft.engine,...(quality?{turbo:false}:{}),...(this.draft.engine==='h3'?{timedGuides:true}:{}),prompt:this.draft.prompt.trim(),globalPrompt:this.draft.prompt.trim(),width:size.width,height:size.height,...(size.outputWidth?{outputWidth:size.outputWidth,outputHeight:size.outputHeight}:{}),frames:this.draft.frames,steps:quality?20:this.draft.steps,seed:this.draft.seed,random:this.draft.random,clips:this.draft.clips.map(clip=>({...clip,asset:clip.asset?{...clip.asset}:undefined})),sizePreset:this.draft.sizePreset,megapixels:this.draft.megapixels,sourceSize:this.draft.sourceSize,startFrame:0,fps:this.draft.fps};}
  draftSignature(){
    if(this.draftUnreadable||this.storage.getItem(KEY)!==this.storedDraft)
      throw Error('Director has another saved draft. Reopen Studio before switching shots.');
    return JSON.stringify([this.draft,this.sharedQuality,this.localTurboOff,this.savedDrafts,this.storedDraft]);
  }
  hasDraftInputs(){
    return !!(this.draft.prompt||this.draft.clips.length||this.undoStack.length||this.localTurboOff||
      JSON.stringify(this.draft)!==JSON.stringify(this.defaults())||Object.keys(this.sharedQuality||{}).length);
  }
  acceptEndpointDraft(draft,source,restoreIndex=null){
    if(this.busy()||this.reviewing||this.timelineDrag)throw Error('Wait for the current Director shot to finish.');
    this.draftSignature();
    const previous={draft:this.draft,sharedQuality:this.sharedQuality,sharedMode:this.sharedMode,localTurboOff:this.localTurboOff};
    const savedDrafts=this.savedDrafts.slice();
    const restored=restoreIndex==null?null:savedDrafts.splice(restoreIndex,1)[0];
    if(this.hasDraftInputs())savedDrafts.unshift(previous);
    const original={...previous,savedDrafts:this.savedDrafts,selectedClip:this.selectedClip,
      selectedResult:this.selectedResult,resultView:this.resultView,timelineBaseline:this.timelineBaseline};
    this.draft=draft;
    try{
      const next=this.config();
      if(source&&['width','height','outputWidth','outputHeight','frames','seed','random','engine'].some(k=>source[k]!==next[k]))
        throw Error('Director cannot preserve the selected size or timing. Choose a matching size first.');
      this.savedDrafts=savedDrafts;this.sharedQuality=restored?.sharedQuality||{};
      this.localTurboOff=restored?.localTurboOff===true;
      this.selectedClip=null;this.resultView=false;this.selectedResult=null;
      this.timelineBaseline=this.timelineSnapshot();
      if(!this.save())throw Error('Free browser storage before switching drafts. The original shot is still open.');
    }catch(error){Object.assign(this,original);throw error;}
    this.stopTimeline();this.toggleHistory(false);
    this.undoStack=[];this.redoStack=[];this.editGroup=null;
    this.creditMode=false;this.creditSession=null;this.deploymentStatus=null;this.deploymentCheck=null;
    this.sharedMode=this.deploymentMode=restored?!!restored.sharedMode:true;
    this.updateModelRequirements();
  }
  switchDraft(index){
    if(this.busy()||this.reviewing||!this.savedDrafts[index])return;
    try{
      this.acceptEndpointDraft(this.savedDrafts[index].draft,null,index);
      if(this.sharedMode)void this.checkDeployment();
      this.render();this.message('Draft restored. The previous shot is available in History.');
    }catch(error){this.message(error.message,true);}
  }
  timelineSnapshot(){
    const {clips,fps,frames}=this.draft;
    return JSON.stringify({fps,frames,clips});
  }
  recordTimeline(group){
    if(this.timelineDrag)return;
    const next=this.timelineSnapshot();
    if(next===this.timelineBaseline)return;
    const now=Date.now();
    if(!group||this.editGroup!==group||now-this.lastEdit>900){
      this.undoStack.push(this.timelineBaseline);
      if(this.undoStack.length>50)this.undoStack.shift();
    }
    this.editGroup=group;this.lastEdit=now;
    this.redoStack.length=0;
    this.timelineBaseline=next;
    this.refreshEdits();
  }
  refreshEdits(){
    this.$('undo').disabled=this.busy()||!this.undoStack.length;
    this.$('redo').disabled=this.busy()||!this.redoStack.length;
  }
  restoreTimeline(redo=false){
    const from=redo?this.redoStack:this.undoStack,to=redo?this.undoStack:this.redoStack;
    if(!from.length||this.busy()||this.reviewing||this.timelineDrag)return;
    this.stopTimeline();
    to.push(this.timelineBaseline);
    this.timelineBaseline=from.pop();this.editGroup=null;
    const data=JSON.parse(this.timelineBaseline);
    const playhead=Math.round(this.draft.playhead*data.fps/this.draft.fps);
    Object.assign(this.draft,data,{playhead:Math.min(playhead,data.frames)});
    this.selectedClip=null;this.resultView=false;
    this.updateModelRequirements();this.save();this.render();
  }
  bind(){
    this.$('undo').onclick=()=>this.restoreTimeline();
    this.$('redo').onclick=()=>this.restoreTimeline(true);
    this.page.addEventListener('keydown',event=>{
      if(!(event.ctrlKey||event.metaKey)||event.altKey||event.defaultPrevented||event.isComposing||
         event.target.closest('input,textarea,select,[contenteditable],dialog'))return;
      const key=event.key.toLowerCase();
      if(key!=='z'&&key!=='y')return;
      event.preventDefault();event.stopPropagation();
      this.restoreTimeline(key==='y'||event.shiftKey);
    });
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
    };
    this.$('play').onclick=()=>this.playingTimeline?this.stopTimeline():this.playTimeline();
    this.$('source-video').onloadedmetadata=()=>this.syncTimelineVideo(true);
    this.$('source-video').onerror=()=>{if(this.activeVideo?.asset?.previewPending)void this.refreshVideoPreview(this.activeVideo);else if(this.activeVideo)this.message('This clip could not be played in the Studio viewport.',true);};
    this.attachmentPreview=new AttachmentPreview(this.$('stage'));
    this.$('timeline-body').onclick=event=>{
      if(this.suppressTimelineClick&&event.detail!==0){this.suppressTimelineClick=false;return;}
      const target=event.target.closest('[data-clip]');
      if(!target){if(!event.target.closest('.zdir-inspector,.zdir-anchor-preview'))this.setPlayhead(this.frameAt(event));return;}
      this.selectClip(target.dataset.clip,true);
      this.previewAudioCue(this.clip());
    };
    this.$('timeline-body').ondblclick=event=>{if(event.target.closest('button,.zdir-inspector'))return;this.setPlayhead(this.frameAt(event));this.add('image');};
    this.$('playhead-frame').onchange=()=>this.setPlayhead(Number(this.$('playhead-frame').value),true);
    this.$('clip-start').onchange=()=>this.updateClip({startFrame:Number(this.$('clip-start').value)});this.$('clip-end').onchange=()=>this.updateClip({endFrame:Number(this.$('clip-end').value)});
    this.$('clip-text').oninput=()=>this.editDirection(this.$('clip-text').value);this.$('clip-strength').onchange=()=>this.updateClip({strength:Math.max(0,Math.min(1,Number(this.$('clip-strength').value)))});this.$('delete-clip').onclick=()=>this.deleteClip();
    this.$('history-toggle').onclick=()=>this.toggleHistory(this.$('history').hidden);
    this.$('history').onclick=event=>{const previous=event.target.closest('[data-director-draft]');if(previous)return this.switchDraft(Number(previous.dataset.directorDraft));const button=event.target.closest('[data-result]');if(button)this.showResult(this.items[Number(button.dataset.result)]);};
    this.$('prompt').oninput=()=>{this.draft.prompt=this.$('prompt').value;this.save();this.renderReadiness();this.owner.sharedSetup?.sync();};
    this.$('engine').onchange=()=>{if(!this.busy())this.changeEngine(this.$('engine').value);};this.$('frames').onchange=()=>this.changeFrames();this.$('seed').onchange=()=>{this.draft.seed=Math.max(0,Math.round(Number(this.$('seed').value)||0));this.save();this.renderReadiness();};this.$('random').onchange=()=>{this.draft.random=this.$('random').checked;this.save();this.render();};
    bindDirectorCloud(this);
    this.$('generate').onclick=()=>this.generate();this.$('graph').onclick=()=>this.graph();this.$('cancel').onclick=()=>this.cancel();
    this.page.addEventListener('toggle',event=>{if(event.target.tagName==='DETAILS'&&event.target.open)for(const detail of this.page.querySelectorAll('details'))if(detail!==event.target&&!detail.contains(event.target))detail.open=false;},true);
    this.page.addEventListener('keydown',event=>{if(event.key==='Escape'){if(!this.$('history').hidden){this.toggleHistory(false);this.$('history-toggle').focus({preventScroll:true});event.stopPropagation();return;}if(this.timelineDrag){this.endTimelineDrag(null,true);event.preventDefault();return;}const open=this.page.querySelector('details[open]');if(open){open.open=false;open.querySelector('summary')?.focus({preventScroll:true});event.stopPropagation();}else if(!this.$('inspector').hidden)this.selectClip(null);}});
  }
  installProgress(){this.onProgress=event=>{const detail=event.detail;if(!this.job||isDirectorCloudJob(this.job)||this.job.cancelPending||detail?.prompt_id!==this.job.id||!Number.isFinite(detail.value)||!(detail.max>0))return;this.$('bar').value=Math.max(0,Math.min(100,100*detail.value/detail.max));this.$('progress-title').textContent=`${this.job.stages?.[detail.node]||'Generating video'} · Step ${detail.value} of ${detail.max}`;this.$('progress-detail').textContent=this.elapsed();};this.api.addEventListener?.('progress',this.onProgress);}
  executing(event){const detail=event.detail;if(!this.job||isDirectorCloudJob(this.job)||this.job.cancelPending||detail?.prompt_id!==this.job.id||!detail.node)return;this.job.currentNode=detail.node;this.$('bar').removeAttribute('value');this.$('progress-title').textContent=this.job.stages?.[detail.node]||({director:'Building the shot timeline',prompt:'Loading direction',image:'Preparing image anchors',audio:'Preparing sound cues',sample:'Generating the directed shot',decode:'Decoding video',save:'Saving video'})[detail.node]||'Preparing video';}
  elapsed(){if(!this.job?.started)return'Waiting for ComfyUI';const seconds=Math.max(0,Math.floor((Date.now()-this.job.started)/1000));return`${Math.floor(seconds/60)}m ${seconds%60}s elapsed`;}
  async fetch(path,body){return this.owner.fetch(path,body);}
  save(group){try{this.recordTimeline(group);const record=JSON.stringify({config:{...this.config(),playhead:this.draft.playhead},job:this.job,pendingSubmission:this.pendingSubmission,localTurboOff:this.localTurboOff,sharedQuality:this.sharedQuality,savedDrafts:this.savedDrafts,items:this.items,selectedResult:this.selectedResult,resultView:this.resultView});
      this.storage.setItem(KEY,record);this.storedDraft=record;this.draftUnreadable=false;return true;
    }catch{this.message('Browser storage is full. Your current controls remain available.',true);return false;}}
  busy(){return!!(this.job||this.pendingSubmission||this.submitting||this.uploading);}
  message(text='',error=false){this.$('note').textContent=text;this.$('note').classList.toggle('is-error',error);}
  setMissingContext(){const route=directorRoute(this.draft.engine);this.modelDownloads.setMissingContext(route,this.availability?.missing||[]);this.$('model-downloads').hidden=this.availability?.ready!==false;}
  localAvailability(){
    const config=this.config(),base=directorAvailability(this.modelInfo,config);
    return config.engine==='h3'?directorLocalAvailability(base,this.modelDownloads,this.modelInfo):base;
  }
  async loadModels(){const revision=++this.modelRevision;this.loadingModels=true;this.render();try{const [info]=await Promise.all([this.fetch('/object_info'),this.draft.engine==='h3'?this.modelDownloads.load():null]);if(revision!==this.modelRevision)return;this.modelInfo=info;this.availability=this.localAvailability();this.setMissingContext();}catch(error){if(revision!==this.modelRevision)return;this.availability={ready:false,missing:[],missingNodes:[],error:error.message||'Could not check Director models.'};this.setMissingContext();}finally{if(revision===this.modelRevision){this.loadingModels=false;this.render();}}}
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
    this.suppressTimelineClick=false;
    const target=event.target.closest('[data-clip]');if(!target)return;
    const clip=this.draft.clips.find(value=>value.id===target.dataset.clip);if(!clip)return;
    this.stopTimeline();event.preventDefault();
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
    // Pointer capture directs the follow-up click to the timeline body, after the cue button was replaced.
    this.suppressTimelineClick=!cancel;this.$('timeline-body').classList.remove('is-dragging');
    if(this.$('timeline-body').hasPointerCapture?.(drag.pointerId))this.$('timeline-body').releasePointerCapture(drag.pointerId);
    if(drag.moved&&!cancel)this.updateModelRequirements();
    this.save();this.render();
    if(!cancel&&!drag.moved&&drag.edge==='move')this.previewAudioCue(clip);
  }
  previewAudioCue(clip){
    if(clip?.kind!=='audio'||!clip.asset)return;
    this.attachmentPreview.show({kind:'audio',url:this.view(clip.asset,'input'),name:clip.asset.name||'Audio clip',start:(clip.trimStart||0)/this.draft.fps},this.$('timeline-body'));
  }
  setPlayhead(value){this.suppressTimelineClick=false;this.attachmentPreview?.close();this.stopTimeline();if(this.draft.clips.length)this.resultView=false;this.draft.playhead=Math.max(0,Math.min(this.draft.frames,Math.round(Number(value)||0)));this.save();this.renderTimeline();this.renderStage();this.syncTimelineVideo(true);}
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
    this.resultView=false;
    this.message('');this.save();this.render();
    this.$('clip-text').focus({preventScroll:true});
    this.$('clip-text').select?.();
  }
  async uploadVideo(file){
    if(!/\.(mp4|mov|mkv|webm)$/i.test(file.name)){this.message('Choose an MP4, MOV, MKV or WebM video.',true);return;}
    const gap=this.insertionGap('video');
    if(!gap)return;
    const {start,end}=gap;
    this.stopTimeline();
    this.uploading=true;
    this.message(`Uploading ${file.name}…`);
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
    clearTimeout(this.previewRetry);this.previewRetry=null;
    this.previewRequest=clip;
    try{
      const response=await this.api.fetchApi('/zura/studio/assets/'+encodeURIComponent(clip.asset.id)+'/preview');
      const data=await response.json();
      if(!this.draft.clips.includes(clip))return;
      if(!response.ok)throw Error();
      if(data.preview_status==='preparing'&&this.activeVideo===clip&&!this.closed){
        this.previewRetry=setTimeout(()=>{this.previewRetry=null;void this.refreshVideoPreview(clip);},900);
      }else if(data.preview_status==='error'){
        clip.asset.previewPending=false;
        this.save();
        if(this.activeVideo===clip&&!this.closed){
          this.stopTimeline();
          this.message(data.preview_error||'Could not prepare a playback preview for this clip.',true);
        }
      }else if(data.preview_url){
        clip.asset.previewURL=data.preview_url;
        clip.asset.previewPending=false;
        this.save();
        if(!this.closed)this.renderStage();
      }
    }catch{
      if(this.activeVideo===clip&&!this.closed){
        this.stopTimeline();
        this.message('Could not check the video preview. Press Play to try again.',true);
      }
    }finally{
      this.previewRequest=null;
      if(!this.closed&&this.activeVideo!==clip&&this.activeVideo?.asset?.previewPending)void this.refreshVideoPreview(this.activeVideo);
    }
  }
  updateModelRequirements(){
    if(!this.modelInfo||this.creditMode)return;
    this.availability=this.localAvailability();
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
    this.stopTimeline();this.uploading=true;this.message(`Uploading ${file.name}…`);this.render();try{const form=new FormData();form.append('image',file);form.append('subfolder','zura_director');form.append('overwrite','false');const response=await this.api.fetchApi('/upload/image',{method:'POST',body:form,timeoutMs:300000});if(!response.ok)throw new Error('Upload failed. Choose the file again.');const uploaded=await response.json(),size=kind==='image'?await this.imageDimensions(file):await this.audioMetadata(file);if(!uploaded.name)throw new Error('ComfyUI did not return the uploaded file.');const asset={file:[uploaded.subfolder,uploaded.name].filter(Boolean).join('/'),filename:uploaded.name,subfolder:uploaded.subfolder||'',name:file.name,...size};const start=gap.start,length=kind==='audio'?Math.min(this.draft.frames-start,Math.ceil((asset.duration||this.draft.frames/this.draft.fps)*this.draft.fps)):1;const clip={id:crypto.randomUUID(),kind,startFrame:start,endFrame:Math.min(this.draft.frames,start+Math.max(1,length)),asset,...(kind==='audio'?{trimStart:0,audioDurationFrames:Math.ceil((asset.duration||this.draft.frames/this.draft.fps)*this.draft.fps)}:{}),text:'',strength:1};this.draft.clips.push(clip);this.draft.playhead=start;this.selectedClip=clip.id;this.resultView=false;this.updateModelRequirements();this.save();this.message('');}catch(error){this.message(error.message,true);}finally{this.uploading=false;this.render();}}
  clip(){return this.draft.clips.find(value=>value.id===this.selectedClip)||null;}
  selectClip(id,focusTimeline=false){
    this.attachmentPreview?.close();
    this.selectedClip=id||null;
    const clip=this.clip();
    if(clip){this.stopTimeline();this.resultView=false;this.draft.playhead=clip.startFrame;}
    this.renderTimeline();this.renderStage();this.syncTimelineVideo(true);
    // Timeline buttons are rebuilt during selection and drag. Keep focus on their stable parent.
    if(focusTimeline)this.$('timeline-body').focus({preventScroll:true});
  }
  editDirection(text){
    const clip=this.clip();
    if(clip?.kind!=='prompt'||this.busy())return;
    clip.text=text;
    const button=this.page.querySelector('[data-track="shot"] [aria-pressed="true"]');
    if(button){
      const label=text||'Direction';
      button.querySelector('.zdir-cue-label').textContent=label;
      button.setAttribute('aria-label',this.cueDescription(clip,label));
      button.title=this.cueTitle(clip,label);
    }
    this.renderStage();
    this.save('direction-'+clip.id);
  }
  cueDescription(clip,label){return `${label} · start frame ${clip.startFrame}, end frame ${clip.endFrame} (exclusive). Drag to move; drag edges to resize.`;}
  cueTitle(clip,label){return `${label} · ${clip.startFrame}–${clip.endFrame - 1}f`;}
  updateClip(patch){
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
    this.updateModelRequirements();this.save();this.render();
  }
  deleteClip(){if(this.busy())return;this.stopTimeline();this.draft.clips=this.draft.clips.filter(value=>value.id!==this.selectedClip);this.selectedClip=null;this.updateModelRequirements();this.save();this.render();}
  changeRate(fps){
    if(this.busy()||!DIRECTOR_RATES.includes(fps)||fps===this.draft.fps)return;
    this.stopTimeline();
    const old=this.draft.fps;
    const frames=Math.max(1,Math.round(this.draft.frames*fps/old));
    const clips=retimeClips(this.draft.clips,old,fps);
    // A short cue can round onto the exclusive end. Fit it before checking collisions.
    for(const [i,clip] of clips.entries()){
      if(clip.startFrame===frames&&this.draft.clips[i].endFrame<=this.draft.frames){
        clip.startFrame=frames-1;
        clip.endFrame=frames;
      }
    }
    const shot=shotClips(clips);
    if(shot.some((clip,i)=>i&&clip.startFrame<shot[i-1].endFrame)){
      this.$('fps').value=String(old);
      this.message('These short clips would share a frame at this FPS. Space them apart or choose a higher rate.',true);
      return;
    }
    this.draft.frames=frames;
    this.draft.playhead=Math.min(this.draft.frames,Math.round(this.draft.playhead*fps/old));
    this.draft.clips=clips;this.draft.fps=fps;
    this.updateModelRequirements();this.save();this.render();
  }
  changeFrames(){
    const frames=Number(this.$('frames').value);
    const max=Math.floor(this.engine().maxFrames*this.draft.fps/FPS);
    if(!Number.isInteger(frames)||frames<1||frames>max){this.$('frames').value=this.draft.frames;this.message('Choose a shot length between 1 and '+max+' frames.',true);return;}
    this.stopTimeline();this.draft.frames=frames;this.draft.playhead=Math.min(this.draft.playhead,frames);this.updateModelRequirements();this.save();this.render();
  }
  changeEngine(value){
    if(coreProfile()&&value!=='h3')return;
    const priorEngine=this.draft.engine;
    this.draft.engine=DIRECTOR_ENGINES.some(item=>item.id===value)?value:this.draft.engine;
    this.updateModelRequirements();this.save();
    if(this.deploymentMode&&priorEngine!==this.draft.engine)void this.checkDeployment();
    if(this.creditMode&&priorEngine!==this.draft.engine)this.selectCloudRoute('hosted');
    else this.render();
  }
  sizeChanged(){const size=this.dimensions();this.draft.width=size.width;this.draft.height=size.height;this.updateModelRequirements();this.save();this.render();}
  view(file,type='output'){return this.api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||type}));}
  resultFile(result=this.selectedResult){return result?.file||result||null;}
  showResult(result){if(!result)return;this.attachmentPreview?.close();this.stopTimeline();this.selectedResult=result;this.resultView=true;this.selectedClip=null;this.toggleHistory(false);this.save();this.render();}
  playTimeline(){
    if(this.busy()||!this.draft.clips.length)return;
    this.attachmentPreview?.close();
    this.resultView=false;this.selectedClip=null;this.toggleHistory(false);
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
      const frame=Math.min(this.draft.frames,start+Math.floor(elapsed*this.draft.fps/1000));
      if(frame===this.draft.playhead){this.timelineTick=requestAnimationFrame(tick);return;}
      this.draft.playhead=frame;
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
    const {playhead,frames,fps}=this.draft;
    this.$('time-readout').textContent='Position '+(playhead/fps).toFixed(2)+'s / '+(frames/fps).toFixed(2)+'s · '+playhead+'f';
    const play=this.$('play');
    const label=this.playingTimeline?'Pause':'Play';
    if(play.getAttribute('aria-pressed')!==String(!!this.playingTimeline)){
      play.textContent=label;
      play.setAttribute('aria-label',label+' timeline');
      play.setAttribute('aria-pressed',String(!!this.playingTimeline));
    }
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
      empty.querySelector('span').textContent=direction?.text||(this.draft.clips.length?'This section is created when you generate the shot.':'Describe the shot below or add a guide to the timeline');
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
      const timing=this.selectedResult?.config?.comfyCredits?takeTiming(result,this.selectedResult.config):'';
      this.$('result-name').textContent=timing||result.filename||result.name||'Finished shot';
      this.$('download').href=this.view(result);
      this.$('download').download=result.filename||'zura-director.mp4';
      this.$('download').hidden=false;
    }else if(output.hasAttribute('src')){output.pause?.();output.removeAttribute('src');}
    this.$('result-meta').hidden=!result;
    this.previewZoom?.update(result?output.src:video?source.src:image?this.$('preview').src:'');
  }
  renderTimeline(){
    const frames=this.timelineFrames(),pct=n=>100*n/frames;
    const ruler=this.page.querySelector('.zdir-ruler');
    if(ruler.dataset.frames!==String(frames)){
      ruler.dataset.frames=String(frames);
      const divisions=Math.min(8,Math.max(1,frames-1));
      ruler.innerHTML=Array.from({length:divisions+1},(_,i)=>{
        const frame=Math.round(i*frames/divisions);
        return '<span style="left:'+pct(frame)+'%">'+frame+'f</span>';
      }).join('');
    }
    const shot=[],audio=[];
    const ordered=shotClips(this.draft.clips);
    const trackWidth=this.$('timeline-body').clientWidth-28;
    for(const clip of this.draft.clips){
      const selected=clip.id===this.selectedClip?'true':'false';
      const left=pct(clip.startFrame),right=pct(clip.endFrame);
      const label=(clip.kind==='prompt'?clip.text:clip.asset?.name)||({image:'Image',video:'Video',prompt:'Direction',audio:'Sound'})[clip.kind];
      const handles='<span class="zdir-edge" data-edge="start" aria-hidden="true"></span><span class="zdir-edge" data-edge="end" aria-hidden="true"></span>';
      const content=clip.kind==='video'&&clip.asset?.thumbnailURL?`<img class="zdir-video-thumb" draggable="false" src="${escape(this.api.apiURL(clip.asset.thumbnailURL))}" alt=""/><span class="zdir-cue-label">${escape(label)}</span>`:clip.kind==='image'&&clip.asset?`<img draggable="false" src="${escape(this.view(clip.asset,'input'))}" alt=""/><b>${clip.endFrame===clip.startFrame+1?clip.startFrame+'f':clip.startFrame+'–'+(clip.endFrame-1)}</b>`:`<span class="zdir-cue-label">${escape(label)}</span>`;
      // Give a one-frame marker a usable thumbnail only where the track is empty.
      // The true frame width and the trim handles stay on the underlying cue.
      let thumbnail='';
      if(clip.kind==='image'&&clip.endFrame===clip.startFrame+1&&trackWidth>0&&trackWidth/frames<42){
        const i=ordered.indexOf(clip);
        const next=ordered[i+1],prev=ordered[i-1];
        const room=(next?.startFrame??frames)-clip.endFrame;
        if(room*trackWidth/frames>=(next?116:58))thumbnail='after';
        else if((clip.startFrame-(prev?.endFrame??0))*trackWidth/frames>=(prev?116:58))thumbnail='before';
      }
      const button=`<button type="button" data-thumb="${thumbnail}" class="${clip.kind==='image'?'zdir-anchor':'zdir-cue'}" data-kind="${clip.kind}" data-clip="${escape(clip.id)}" aria-pressed="${selected}" aria-label="${escape(this.cueDescription(clip,label))}" style="left:${left}%;width:${right-left}%" title="${escape(this.cueTitle(clip,label))}">${content}${handles}</button>`;
      (clip.kind==='audio'?audio:shot).push(button);
    }
    this.page.querySelector('[data-track="shot"]').innerHTML=shot.join('');
    this.page.querySelector('[data-track="audio"]').innerHTML=audio.join('');
    this.renderTransport();
    const overflow=this.draft.clips.filter(clip=>clip.endFrame>this.draft.frames);
    this.$('timeline-note').textContent=overflow.length?`${overflow.length} cue${overflow.length===1?'':'s'} outside the current length`:'Drag to move · drag edges to resize · double-click to add · Delete to remove';this.$('timeline-note').classList.toggle('is-warning',!!overflow.length);const selected=this.clip(),preview=this.$('anchor-preview');preview.hidden=!selected||selected.kind!=='image';if(selected?.kind==='image'&&selected.asset){preview.style.setProperty('--zdir-x',`${pct(selected.startFrame)}%`);preview.querySelector('img').src=this.view(selected.asset,'input');preview.querySelector('small').textContent=`Frame ${selected.startFrame}`;}this.$('inspector').hidden=!selected;
    this.$('original-wrap').hidden=this.$('original-hint').hidden=!mediaClip(selected);
    if(mediaClip(selected)){
      this.$('original').checked=selected.useOriginal===true;
      this.$('original-hint').textContent=selected.useOriginal?'Keep the source in the finished video.':'Generate a close match to the source.';
    }
    if(selected){this.$('clip-start').value=selected.startFrame;this.$('clip-end').value=selected.endFrame;this.$('clip-text').value=selected.text||'';this.$('clip-strength').value=selected.strength??1;this.$('clip-text-wrap').hidden=selected.kind!=='prompt';this.$('clip-strength-wrap').hidden=coreProfile()||!mediaClip(selected)||selected.useOriginal===true||selected.kind==='video'&&this.draft.engine==='h3';this.$('clip-end').disabled=this.busy();this.$('delete-clip').textContent=`Delete ${selected.kind==='prompt'?'direction':selected.kind}`;}}
  toggleHistory(open){
    this.$('history').hidden=!open;
    this.$('history-toggle').setAttribute('aria-expanded',String(open));
    if(open)this.renderHistory();
    else this.$('history').replaceChildren();
  }
  renderReadiness(){
    const {frames,fps,clips}=this.draft,engine=this.engine();
    const max=Math.floor(engine.maxFrames*fps/FPS);
    let reason='';
    if(frames>max)reason=`${engine.label} supports up to ${max} frames at ${fps} fps. Shorten the shot or change the model.`;
    else if(clips.some(clip=>clip.endFrame>frames))reason='A cue extends past the shot. Trim the cue or increase the shot length.';
    else if(!this.draft.prompt.trim())reason='Describe the shot to enable generation.';
    if(renderDirectorCloud(this))return;
    if(this.loadingModels&&!this.modelInfo)reason='Checking local Director setup…';
    else if(this.availability?.ready===false)reason=this.availability.error||directorBlocker(this.availability);
    const busy=this.busy(),disabled=busy||this.loadingModels||!this.availability?.ready||!!reason;
    const setup=!busy&&!this.loadingModels&&this.availability?.ready===false&&!!this.owner.sharedSetup?.open;
    this.$('graph').disabled=disabled;
    this.$('generate').disabled=disabled&&!setup;
    if(!busy)this.$('generate').textContent=setup?'Check setup':this.loadingModels?'Checking…':'Generate video';
    const note=this.$('readiness');
    const text=busy?'':reason||this.availability?.variantLabel||'';
    if(note.textContent!==text)note.textContent=text;
    note.hidden=!note.textContent;
  }
  renderHistory(){
    const drafts=this.savedDrafts.map(({draft},index)=>`<button type="button" class="zdir-tool" data-director-draft="${index}" ${this.busy()?'disabled':''}><span>Draft</span><span>${escape(draft.prompt||'Untitled shot')}<small>${draft.engine==='h3'?'MiniMax H3':'LTX 2.5'} · ${draft.frames} frames · ${draft.fps} fps</small></span></button>`).join('');
    this.$('history').innerHTML=drafts+(this.items.length?this.items.map((item,index)=>{const file=item.file||item;return`<button type="button" class="zdir-tool" data-result="${index}"><video src="${escape(this.view(playbackFile(file),'output'))}" muted playsinline preload="metadata"></video><span>${escape(item.config?.prompt||file.filename||'Director shot')}<small>${item.config?.engine==='h3'?'MiniMax H3':'LTX 2.5'} · ${item.config?.sharedCloud?'Shared timeline':item.config?.fullCloud?'Private worker':item.config?.comfyCredits?'Cloud · '+escape(item.config.cloudResolution)+' · '+takeTiming(file,item.config):(item.config?.frames||'?')+' frames'}</small></span></button>`;}).join(''):'<p class="zdir-note">No finished shots yet.</p>');}
  render(){if(!this.page)return;this.refreshEdits();this.owner.sharedSetup?.sync();
    if(!this.job||this.job.cancelPending)this.nativeSamplePreview?.clear();
    const busy=this.busy(),engine=this.engine(),size=this.dimensions(),source=this.sourceAsset();this.$('prompt').value=this.draft.prompt;this.$('frames').value=this.draft.frames;this.$('seed').value=this.draft.seed;this.$('random').checked=this.draft.random;
    const sourceMode=this.draft.sizePreset==='source';
    const shape=sourceMode&&this.draft.sourceSize?'source_size':this.draft.sizePreset;
    const output=size.outputWidth?{width:size.outputWidth,height:size.outputHeight}:size;
    const hint=sourceMode&&!source?'Uses 16:9 until you add an image or video.':
      output.width!==size.width||output.height!==size.height?`Processing ${size.width} × ${size.height} px before restoring the output size.`:'';
    this.sizePicker.sync({shape,megapixels:this.draft.megapixels,width:this.draft.width,height:this.draft.height},output,{busy,hint});
    this.$('fps').value=String(this.draft.fps);this.$('frames').min=1;this.$('frames').max=Math.floor(engine.maxFrames*this.draft.fps/FPS);this.$('frame-count').textContent=`${this.draft.frames}f · ${(this.draft.frames/this.draft.fps).toFixed(2)}s`;this.$('engine').value=engine.id;this.renderReadiness();if(busy)this.$('generate').textContent=this.job?'Generating…':this.uploading?'Importing…':'Submitting…';this.$('progress').hidden=!(this.job||this.pendingSubmission||this.submitting);this.$('progress-title').textContent=this.job?.cancelPending?'Cancelling…':this.pendingSubmission?'Checking the run':'Preparing your shot';this.$('progress-detail').textContent=this.job?.cancelPending?'Waiting for ComfyUI to stop this run':this.pendingSubmission?'Reconnecting without submitting again':this.elapsed();this.$('cancel').disabled=!this.job||this.submitting||!!(this.job.cancelPending&&!this.job.cancelRetryAvailable);for(const id of ['engine','prompt','frames','seed','random','fps','original','clip-start','clip-end','clip-text','clip-strength','delete-clip'])this.$(id).disabled=busy;for(const button of this.page.querySelectorAll('[data-add]'))button.disabled=busy;this.renderTimeline();this.renderStage();}
  async generate(){
    if(this.deploymentMode){
      if(this.sharedMode&&this.deploymentStatus?.configured===false&&this.owner.sharedSetup?.open)
        return this.owner.sharedSetup.open();
      return reviewDeployment(this,buildDirectorGraph);
    }
    if(!this.creditMode&&!this.busy()&&!this.loadingModels&&this.availability?.ready===false&&this.owner.sharedSetup?.open)
      return this.owner.sharedSetup.open();
    if(this.creditMode){
      if(localTimelineReason(this.draft))return this.selectCloudRoute('full');
      if(!this.busy()&&this.creditSession===false&&this.owner.sharedSetup?.signInToComfy)
        return this.owner.sharedSetup.signInToComfy();
      return startDirectorCloud(this);
    }
    if(this.busy()||this.loadingModels)return;this.stopTimeline();if(!this.modelInfo||this.draft.engine==='h3')await this.loadModels();else{this.availability=this.localAvailability();this.setMissingContext();}if(this.busy()||this.loadingModels)return;if(!this.availability?.ready){this.message(this.availability?.error||'Install the missing Director requirements before generating.',true);return;}if(!this.draft.prompt.trim()){this.message('Describe the shot before generating.',true);return;}this.submitting=true;this.resultView=false;this.message('Preparing the Director graph…');this.render();try{const config=this.config();if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];const graph=localDirectorGraph(config,this.modelInfo);
      const previewMethod=await nativePreviewMethod(this.api,config.engine);
      await submitOwnedGraph(this,graph,config,previewMethod,{zura_director:true,comfy_usage_source:'zura-studio'});}catch(error){this.message(error.message,true);}finally{this.submitting=false;this.save();this.render();}}
  startPolling(){if(this.pollTimer)return;this.pollTimer=setInterval(()=>this.poll(),1500);this.poll();}
  stopPolling(){clearInterval(this.pollTimer);this.pollTimer=null;}
  async poll(){if(isDeploymentJob(this.job))return pollDeployment(this);if(this.pendingSubmission?.config?.comfyCredits)return recoverCredits(this);if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);if(!this.job||this.polling)return;const job=this.job;this.polling=true;try{const history=await this.fetch('/history/'+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;if(entry?.status?.completed||entry?.status?.status_str==='error'){const output=entry.outputs?.save||{},files=[...(output.images||[]),...(output.gifs||[]),...(output.videos||[]),...(output.files||[])];this.job=null;this.stopPolling();if(files.length){this.items.unshift({file:files[0],config:job.config});this.items=this.items.slice(0,16);this.showResult(this.items[0]);this.message('Director shot complete.');}else this.message(entry.status?.messages?.find(message=>message[0]==='execution_error')?.[1]?.exception_message||'The run finished without a video.',true);this.save();this.render();return;}const queue=await this.fetch('/queue'),running=queue.queue_running?.some(row=>row[1]===job.id),pending=queue.queue_pending?.some(row=>row[1]===job.id);if(!running&&!pending){const again=await this.fetch('/history/'+encodeURIComponent(job.id));if(!again[job.id]&&this.job===job){if(job.config?.comfyCredits&&!job.cancelPending){this.message('Cloud receipt unavailable. Check Comfy history before attempting another paid run.',true);return;}this.job=null;this.stopPolling();this.message(job.cancelPending?'Director run cancelled. Saved shots are unchanged.':'This run is no longer in ComfyUI’s queue.',true);this.save();this.render();return;}}if(this.job?.cancelPending){this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run';}else this.$('progress-detail').textContent=running?this.elapsed():'Waiting for other ComfyUI jobs';}catch{this.message('Connection interrupted. Reconnecting to your saved Director run…');}finally{this.polling=false;}}
  async cancel(){if(isDeploymentJob(this.job))return cancelDeployment(this);if(this.job?.config?.comfyCredits&&!globalThis.confirm('Stop the local job? Comfy Cloud may continue and charge credits.'))return;await cancelOwnedJob(this);}
  async graph(){
    if(this.busy())return;
    try{
      if(this.deploymentMode){
        const graph=buildDirectorGraph(this.config());
        return await openStudioGraph(this.studio,graph,this.sharedMode?'Director · Timeline source':'Director · Full timeline','director',{exact:true});
      }
      if(this.creditMode){
        const {graph}=creditPlan(this.config(),this.modelInfo,this.$('cloud-size').value);
        if(!globalThis.confirm('Open the paid Comfy Cloud graph? Running it from ComfyUI will upload your inputs and spend credits.'))return;
        return await openStudioGraph(this.studio,graph,'Director · Comfy credits','director');
      }
      if(!this.modelInfo||this.draft.engine==='h3')await this.loadModels();
      if(!this.availability?.ready){
        if(this.draft.engine==='ltx')throw Error(this.availability?.error||directorBlocker(this.availability||{}));
        const missing=this.availability?.missing||[];
        const detail=missing.slice(0,3).join(', ')+(missing.length>3?' and '+(missing.length-3)+' more':'');
        throw Error(this.availability?.error||'H3 Director needs local setup'+(detail?': '+detail:'')+'. Open Setup details, then refresh models.');
      }
      await openStudioGraph(this.studio,localDirectorGraph(this.config(),this.modelInfo),'Director · Current settings','director');
    }catch(error){
      // The top Graph view already has a dialog. Do not swallow its setup errors
      // below the fold, or throw from the separate inline Graph button.
      if(this.studio?.graphViewCheck)throw error;
      this.message(error.message,true);
    }
  }
  async paste(event){const item=Array.from(event.clipboardData?.items||[]).find(value=>value.kind==='file'&&value.type.startsWith('image/'));if(!item)return;event.preventDefault();event.stopPropagation();const file=item.getAsFile();if(file)await this.upload('image',file);}
  open(){this.closed=false;this.page.hidden=false;attachWorkspaceSamplePreview(this,this.$('stage'));this.modelDownloads.resume();if(this.deploymentMode)void this.checkDeployment();if(this.creditMode&&!this.busy())void this.checkCreditSession();if(!this.modelInfo)void this.loadModels();if(this.job||this.pendingSubmission)this.startPolling();this.render();}
  close(){this.attachmentPreview?.close();this.toggleHistory(false);this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.stopTimeline();clearTimeout(this.previewRetry);this.previewRetry=null;this.endTimelineDrag(null,true);this.save();this.stopPolling();this.closed=true;this.page.hidden=true;this.$('result').pause?.();this.modelDownloads.close();}
  reset(){if(this.busy())return false;this.stopTimeline();this.stopPolling();this.deploymentCheck=null;this.deploymentStatus=null;this.deploymentMode=false;this.sharedMode=false;this.sharedQuality={};this.localTurboOff=false;this.creditMode=false;this.creditSession=null;this.draft=this.defaults({engine:this.draft.engine});this.undoStack=[];this.redoStack=[];this.timelineBaseline=this.timelineSnapshot();this.selectedClip=null;this.selectedResult=null;this.resultView=false;this.toggleHistory(false);this.updateModelRequirements();this.message('');this.job=null;this.pendingSubmission=null;this.save();this.render();return true;}
  dispose(){this.attachmentPreview?.close();this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.closed=true;this.stopTimeline();clearTimeout(this.previewRetry);this.previewRetry=null;this.endTimelineDrag(null,true);this.stopPolling();this.api.removeEventListener?.('progress',this.onProgress);this.disposeExecuting?.();this.previewZoom?.dispose();this.modelDownloads.dispose();this.page.remove();}
}
