import {h3Steps,h3QualitySlider,h3QualityPopup} from './studio_h3_quality.js';
import {referenceTarget,bindSharedReferences,renderSharedReferences,sharedReferencePlan} from './studio_references_shared.js';
import {submitSharedFrames} from './studio_frames_shared.js';
import {frameSourceResolution} from './frame_source_resolution.js';
import {openStudioGraph} from './studio_graph_view.js';
import {workspaceStorage} from './studio_storage.js';
import {installOwnedExecuting} from './studio_progress.js';
import {submitOwnedGraph} from './studio_owned_jobs.js';
import {megapixelSlider,editableDimension,VIDEO_CANVAS_LIMITS,megapixelMaximum} from './studio_resolution.js';
import {attachWorkspaceSamplePreview,nativePreviewMethod} from './studio_live_preview.js';
import {FrameVideoWorkspace} from './studio_frames.js';
import {composerIcons as icons} from './studio_composer.js';
import {FRAME_SIZE_PRESETS,FRAME_MEGAPIXELS,frameVideoPresetSize} from './frame_video_recipes.js';
import {buildReferenceVideoGraph,validateReferenceVideoConfig,referenceVideoAvailability,referenceAudioSources,REFERENCE_VIDEO_CAPABILITIES as CAP} from './reference_video_recipes.js';
import {PreviewZoom} from './studio_preview_zoom.js';
import {LTXLoras} from './studio_ltx_loras.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {AttachmentPreview,setAttachmentVideoThumbnail,waitForAttachmentPlayback} from './studio_composer_patterns.js';

import {MAGI_LOCAL,localMagiReady,localMagiGraph,localMagiSelected,localReferenceConfig,renderLocalReference,magiSetup} from './studio_magi_local.js';
const KEY='zura-reference-video-v1';
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const view=(api,file,type='input')=>api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type}));
const LIMITS={images:9,videos:3,audios:3};
const KINDS={images:'image',videos:'video',audios:'audio'};
const initialVideoWindow=duration=>duration>0?Math.max(CAP.minVideoSeconds,Math.min(CAP.defaultVideoSeconds,duration)):CAP.defaultVideoSeconds;
const mediaKind=file=>/^image\//.test(file.type)||/\.(png|jpe?g|webp)$/i.test(file.name)?'images':/^video\//.test(file.type)||/\.(mp4|mov|webm|mkv)$/i.test(file.name)?'videos':/^audio\//.test(file.type)||/\.(wav|mp3|m4a|flac|ogg)$/i.test(file.name)?'audios':null;

/** Independent ingredients UI, sharing the endpoint workspace's owned-job lifecycle. */
export class ReferenceVideoWorkspace {
  constructor(owner){this.storage=workspaceStorage(owner);
    this.owner=owner;this.api=owner.api;this.app=owner.app;this.studio=owner.studio;
    let saved={};try{saved=JSON.parse(this.storage.getItem(KEY))||{};}catch{}
    this.assets={images:[],videos:[],audios:[],...saved.assets};this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;this.items=Array.isArray(saved.items)?saved.items.slice(0,12):[];
    // Older imported clips stored the entire source length in the editable window.
    for(const video of this.assets.videos){
      if(video.id&&video.sourceDuration==null&&video.duration>0&&(video.duration>CAP.maxVideoSeconds||video.duration<CAP.minVideoSeconds)){
        video.sourceDuration=video.duration;
        video.duration=initialVideoWindow(video.sourceDuration);
      }
    }
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    const draft=saved.draft||{};this.audioDriver=draft.audioDriver||'';this.firstFrame=draft.firstFrame||'';this.page=document.createElement('section');this.page.className='zf-page zr-page';
    const lengths=[];for(let n=CAP.minFrames;n<=CAP.maxFrames;n+=CAP.frameStep)lengths.push(n);
    this.page.innerHTML=`<div class="zf-heading"><h2>Reference to video</h2><details id="zr-history"><summary>History</summary><div class="zc-tool-panel zc-takes-panel"><div id="zr-takes"></div><button id="zr-clear" type="button">Clear history</button></div></details></div>
      <div class="zf-viewer"><div id="zr-empty"><h3>Build a video from references</h3><p>Add images, motion clips or audio, then describe how to use them.</p></div><div id="zr-image-slot" hidden></div><video id="zr-result" controls playsinline hidden></video><div id="zr-progress" hidden><strong id="zr-progress-title">Queued</strong><button id="zr-cancel" type="button">Cancel run</button><button id="zr-recover" type="button" hidden>Retry recovery</button><button id="zr-receipt" type="button" hidden>Clear tracking</button><progress id="zr-bar" max="100" aria-label="Video generation progress"></progress><span id="zr-progress-detail"></span></div><p id="zr-message" role="status" hidden></p></div>
      <form class="zf-composer zc-prompt-card"><div class="zc-composer-attachments zr-attachments" id="zr-attachments"><div id="zr-assets" class="zr-assets"></div>${Object.entries(KINDS).map(([kind,type])=>`<button type="button" class="zc-attachment" data-add="${kind}">${icons[type==='audio'?'audio':type]}<span>Add ${kind}</span></button><input id="zr-${kind}" type="file" accept="${type}/*" multiple hidden/>`).join('')}</div>
      <label for="zr-prompt" class="zc-sr-only">Describe your video</label><textarea id="zr-prompt" maxlength="12000" required placeholder="Describe the scene. Use tags such as <Picture 1> and <Video 1> to name your references…"></textarea>
      <div class="zc-prompt-bottom"><div class="zc-prompt-tools"><div class="zc-tool-group" role="group" aria-label="Model and workflow"><label class="zc-tool zc-model-control" hidden><select id="zr-cloud-profile" aria-label="Shared Cloud H3 preset"><option value="quality">Ref2VA · 20 steps</option><option value="turbo">Ref2VA Turbo · 8 steps</option></select>${icons.chevron}</label><label class="zc-tool zc-model-control zf-model">${icons.model}<span class="zc-sr-only">Reference model</span><select id="zr-model" aria-label="Reference model"><option value="ref2va">MiniMax H3</option><option value="viggle">H3 · Viggle</option><option value="magi2_local">MAGI-2 · Local</option></select>${icons.chevron}</label></div><div class="zc-tool-group" role="group" aria-label="Video size and length">
      <details class="zc-tool-popup" id="zr-magi-settings" hidden><summary><span id="zr-magi-summary">1080p · 25 fps</span>${icons.chevron}</summary><div class="zc-tool-panel"><strong>MAGI-2 · Local · 8 steps fixed</strong>
      <label>Format<select id="zr-magi-aspect"><option>Auto</option><option>Portrait</option><option>Landscape</option></select></label>
      <label>Seconds<input id="zr-magi-duration" type="number" min="2" max="15" step="0.04" value="10"/></label>
      <p>Video guides set the aspect ratio and length. Set the video window in Advanced settings. Silent SDR output. <a href="https://huggingface.co/sand-ai/MAGI-2/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Licence terms</a></p></div></details>
      <details class="zc-tool-popup"><summary aria-label="Output resolution">${icons.size}<span id="zr-size-label"></span>${icons.chevron}</summary><div class="zc-tool-panel zc-resolution-panel"><div class="zc-resolution-header"><strong>Output resolution</strong></div><label class="zf-presets">Size<select id="zr-size-preset"><option value="source_size">Source size</option><option value="source">Match source ratio</option>${FRAME_SIZE_PRESETS.map(p=>`<option value="${p.id}" ${p.id==='landscape'?'selected':''}>${p.label}</option>`).join('')}<option value="custom">Custom dimensions</option></select></label><label class="zf-presets" id="zr-megapixels-setting">Megapixels<select id="zr-megapixels">${FRAME_MEGAPIXELS.map(n=>`<option value="${n}" ${n===1?'selected':''}>${n} MP</option>`).join('')}</select></label><div class="zf-dimensions" id="zr-custom-size"><label>Width (px)<input id="zr-width" type="number" min="256" max="4096" step="32" value="1344"/></label><label>Height (px)<input id="zr-height" type="number" min="256" max="4096" step="32" value="768"/></label></div><p id="zr-size-hint" class="zc-resolution-hint" aria-live="polite"></p></div></details>
      <label class="zc-tool zc-model-control">${icons.clock}<span class="zc-sr-only">Clip length</span><select id="zr-length" aria-label="Clip length">${lengths.map(n=>`<option value="${n}" ${n===CAP.defaultFrames?'selected':''}>${(n/CAP.fps).toFixed(2)}s</option>`).join('')}</select>${icons.chevron}</label>
      </div><div class="zc-tool-group zr-guidance-tools" role="group" aria-label="Reference guidance" hidden><label id="zr-first-frame-control" class="zc-tool zc-model-control" hidden>${icons.image}<span class="zc-sr-only">First frame</span><select id="zr-first-frame" aria-label="First frame" aria-describedby="zr-note"><option value="">Start: Reference only</option></select>${icons.chevron}</label>
      <label id="zr-audio-direction-control" class="zc-tool zc-model-control" hidden>${icons.audio}<span class="zc-sr-only">Audio direction</span><select id="zr-audio-direction" aria-label="Audio direction" aria-describedby="zr-note"><option value="">Reference only</option></select>${icons.chevron}</label></div>
      <details class="zc-tool-popup"><summary aria-label="Advanced generation settings">${icons.settings}</summary><div class="zc-tool-panel"><label>Sampling steps<input id="zr-steps" type="number" min="4" max="80" value="40"/></label><label>Reference image size<select id="zr-ref-size"><option value="match">Match output · recommended</option><option value="max">Full reference detail · slower</option></select></label><label>Seed<input id="zr-seed" type="number" min="0" max="9007199254740991" value="42"/></label><label class="zf-check"><input id="zr-random" type="checkbox" checked/>New variation</label><div id="zr-ref-timing"></div><p id="zr-setup"></p><button id="zr-refresh" type="button">Refresh installed models</button></div></details><details id="zr-model-downloads" class="zc-tool-popup gs-model-help"></details></div><div class="zc-prompt-submit">${referenceTarget}<button id="zr-generate" class="gs-primary" type="submit" aria-describedby="zr-note" disabled>Generate video</button></div></div><p id="zr-note" aria-live="polite"></p></form>`;
    owner.root.append(this.page);
    this.attachmentPreview=new AttachmentPreview(this.page.querySelector('.zf-viewer'));
    this.page.querySelector('.zf-viewer').after(this.$('progress'));
    this.$('progress').classList.add('zs-progress-row');
    this.modelDownloads=new StudioModelDownloads(this.$('model-downloads'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.loadModels());
    this.modelPicker=this.modelDownloads.attachPicker?.(this.$('model'),{
      resolveOption:val=>val===MAGI_LOCAL?{key:MAGI_LOCAL,readyOverride:localMagiReady(this.modelInfo)}:({key:val,steps:val==='viggle'?Number(this.$('steps').value):this.h3Steps,readyOverride:val===this.$('model').value?this.availability?.ready:undefined})
    });
    this.loras=new LTXLoras(this.page.querySelector('.zc-prompt-tools'),(path,body)=>this.fetch(path,body),()=>this.busy(),()=> 'h3',true);
    this.loras.setValue(draft.custom_loras);this.loras.onchange=()=>{this.save();this.render();};
    this.previewZoom=new PreviewZoom(this.page.querySelector('.zf-viewer'),()=>!this.$('result').hidden?this.$('result'):!this.$('image-slot').hidden?this.$('image-slot').querySelector('img'):null);
    for(const id of ['model','prompt','width','height','length','seed','size-preset','megapixels','ref-size'])if(draft[id]!==undefined)this.$(id).value=draft[id];
    if(!draft['size-preset'])this.$('size-preset').value='landscape';
    // Migrate only the editable draft. In-flight jobs and receipts keep their original settings.
    const viggle=draft.model==='viggle';
    this.h3Steps=h3Steps(draft.h3Steps??(viggle?undefined:draft.steps));
    this.$('steps').value=draft.viggleSteps??(viggle?draft.steps:undefined)??40;
    this.h3Quality=h3QualitySlider(this.h3Steps,steps=>{
      if(this.busy()||this.sharedMode||this.$('model').value!=='ref2va')return;
      this.h3Steps=steps;this.save();this.render();
    },this.page.ownerDocument);
    this.qualityPopup=h3QualityPopup(this.h3Quality);
    this.$('model').closest('label').after(this.qualityPopup);
    for(const id of ['magi-duration','magi-aspect']){
      if(draft[id]!=null)this.$(id).value=draft[id];
      this.$(id).onchange=()=>{this.save();this.render();};
    }
    this.$('random').checked=draft.random!==false;
    this.$('first-frame').onchange=()=>{this.firstFrame=this.$('first-frame').value;this.save();this.render();this.$('result').pause();this.$('result').hidden=true;this.preview();};
    this.$('audio-direction').onchange=()=>{this.audioDriver=this.$('audio-direction').value;this.save();this.render();};
    this.$('model').onchange=()=>{
      this.loras.items.forEach(item=>{item.confirm_unknown=false;});
      this.selectAvailability();this.save();this.render();
    };
    for(const id of ['prompt','width','height','length','steps','seed','ref-size','random'])for(const name of ['input','change'])this.$(id).addEventListener(name,()=>{if(id==='width'||id==='height'){this.$('size-preset').value='custom';this.normaliseDimensions();}this.save();this.render();});
    for(const id of ['size-preset','megapixels'])this.$(id).onchange=()=>{if(FRAME_SIZE_PRESETS.some(p=>p.id===this.$('size-preset').value)){const size=frameVideoPresetSize(this.$('size-preset').value,this.$('megapixels').value);this.$('width').value=size.width;this.$('height').value=size.height;}this.save();this.render();};
    megapixelSlider(this.$('megapixels'),{max:megapixelMaximum(VIDEO_CANVAS_LIMITS),value:draft.megapixels||1});
    for(const key of ['width','height'])editableDimension(this.$(key),()=>{this.$('size-preset').value='custom';this.normaliseDimensions();this.save();this.render();},()=>({step:32,min:256,max:VIDEO_CANVAS_LIMITS.maxDimension}));
    for(const kind of Object.keys(KINDS)){this.page.querySelector(`[data-add="${kind}"]`).onclick=()=>this.$(kind).click();this.$(kind).onchange=e=>{const files=Array.from(e.target.files||[]);e.target.value='';this.uploadFiles(files,kind);};}
    this.$('attachments').ondragover=e=>{e.preventDefault();e.stopPropagation();};this.$('attachments').ondrop=e=>{e.preventDefault();e.stopPropagation();this.uploadFiles(Array.from(e.dataTransfer?.files||[]));};
    this.$('assets').onclick=e=>{
      const preview=e.target.closest('[data-preview-kind]');
      if(preview){void this.inspectAttachment(preview);return;}
      const remove=e.target.closest('[data-remove-kind]');
      if(!remove||this.busy())return;
      const removed=this.assets[remove.dataset.removeKind].splice(Number(remove.dataset.removeIndex),1)[0];
      if(removed===this.inspectedAttachment)this.attachmentPreview.close();
      if(!referenceAudioSources(this.config()).some(a=>a.key===this.audioDriver))this.audioDriver='';
      if(!this.assets.images.some(a=>a.file===this.firstFrame))this.firstFrame='';
      this.save();this.render();this.$('result').pause();this.$('result').hidden=true;this.preview();
    };
    this.$('ref-timing').onchange=e=>{const field=e.target.closest('[data-ref-field]');if(!field||this.busy())return;const asset=this.assets[field.dataset.kind]?.[Number(field.dataset.index)];if(!asset)return;asset[field.dataset.refField]=Number(field.value);this.save();this.render();};
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();this.generate();};this.$('refresh').onclick=()=>this.loadModels();this.$('cancel').onclick=()=>this.cancel();this.$('clear').onclick=()=>{if(this.busy())return;this.items=[];this.$('result').pause();this.$('result').hidden=true;this.$('result').removeAttribute('src');this.renderHistory();this.preview();this.save();};
    this.api.addEventListener?.('progress',e=>{const d=e.detail;if(!this.job||this.job.cancelPending||d?.prompt_id!==this.job.id||!Number.isFinite(d.value)||!(d.max>0))return;const node=d.node||this.job.currentNode||'sample',sampling=node==='sample';this.$('bar').value=Math.max(0,Math.min(100,100*d.value/d.max));this.$('progress-title').textContent=`${this.job.stages?.[node]||(sampling?'Generating video':'Processing video')} · ${sampling?'Step':'Progress'} ${d.value} of ${d.max}`;this.$('progress-detail').textContent=sampling?this.elapsed(d.value,d.max):this.elapsed();});
    installOwnedExecuting(this.api,e=>{const d=e.detail;if(!this.job||this.job.cancelPending||d?.prompt_id!==this.job.id||!d.node)return;this.job.currentNode=d.node;this.sampleStarted=null;this.$('bar').removeAttribute('value');this.$('progress-title').textContent=this.job.stages?.[d.node]||'Preparing reference video';});
    bindSharedReferences(this,KEY);
    this.render();this.renderHistory();this.preview();
  }
  $(id){return this.page.querySelector('#zr-'+id);}
  legacyVideoInfo(asset,refresh=false){
    if(asset.id||asset.subfolder!=='zura_references'||!/\.(mp4|mov|mkv|webm)$/i.test(asset.filename))return null;
    if(asset.width&&asset.height&&!/\.(mov|mkv)$/i.test(asset.filename))return null;
    this.legacyVideos??=new WeakMap();
    if(refresh||!this.legacyVideos.has(asset)){
      const info=this.fetch('/zura/studio/reference-preview?'+new URLSearchParams({filename:asset.filename}))
        .catch(()=>null);
      this.legacyVideos.set(asset,info);
    }
    return this.legacyVideos.get(asset);
  }
  async inspectAttachment(button){
    const kind=button.dataset.previewKind,asset=this.assets[kind][Number(button.dataset.previewIndex)];
    if(!asset)return;
    const request=this.previewRequest={};this.inspectedAttachment=asset;
    const isCurrent=()=>request===this.previewRequest&&asset===this.inspectedAttachment&&!this.page.hidden&&this.page.isConnected&&this.assets[kind].includes(asset);
    let playback=asset.preview_url,poster=asset.thumbnail_url;
    const legacyRequest=kind==='videos'&&this.legacyVideoInfo(asset,true);
    if(legacyRequest){
      const legacy=await legacyRequest;
      if(!isCurrent())return;
      playback=legacy?.playback_url||legacy?.media_url;poster=legacy?.thumbnail_url;
    }
    if(kind==='videos'&&asset.id&&asset.preview_file&&!playback){
      this.attachmentPreview.close();
      this.message('Preparing playback…');
      try{
        playback=await waitForAttachmentPlayback(()=>this.fetch('/zura/studio/assets/'+encodeURIComponent(asset.id)+'/preview'),isCurrent);
        if(!playback)return;
        asset.preview_url=playback;this.save();this.message('');
      }catch(error){if(isCurrent())this.message(error.message);return;}
    }
    const index=this.assets[kind].indexOf(asset);
    const trigger=this.$('assets').querySelector(`[data-preview-kind="${kind}"][data-preview-index="${index}"]`);
    this.attachmentPreview.show({kind:KINDS[kind],url:playback?this.api.apiURL(playback):view(this.api,asset),
      poster:poster?this.api.apiURL(poster):'',name:asset.name||asset.filename,start:kind==='videos'?asset.start:0},trigger);
  }
  recipe(){return {...CAP,label:'MiniMax H3 reference video'};}
  resolutionSource(){
    return this.assets.images.find(image=>image.file===this.firstFrame)||this.assets.images[0]||this.assets.videos[0];
  }
  rememberVisualSize(asset,width,height){
    if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0)||asset.width===width&&asset.height===height)return;
    if(!this.assets.images.includes(asset)&&!this.assets.videos.includes(asset))return;
    Object.assign(asset,{width,height});this.save();this.render();
  }
  config(){
    const preset=this.$('size-preset').value,match=preset==='source'||preset==='source_size';
    const size=match?frameSourceResolution(this.resolutionSource(),CAP,preset==='source_size'?null:this.$('megapixels').value):null;
    const model=this.$('model').value;
    const steps=model==='viggle'?Number(this.$('steps').value):this.h3Steps;
    const speedup=model==='viggle'||steps===40?'quality':'turbo';
    const cloud=this.sharedMode?{engine:'h3',model:'ref2va',speedup:this.$('cloud-profile').value,steps:this.$('cloud-profile').value==='quality'?20:8}:{};
    const config={sizePreset:preset,images:this.assets.images.map(a=>({...a})),videos:this.assets.videos.map(a=>({...a})),audios:this.assets.audios.map(a=>({...a})),audioDriver:this.audioDriver,firstFrame:this.firstFrame,model,speedup,refImageSize:this.$('ref-size').value,prompt:this.$('prompt').value,width:Number(this.$('width').value),height:Number(this.$('height').value),...size,frames:Number(this.$('length').value),steps,seed:Number(this.$('seed').value),random:this.$('random').checked,custom_loras:this.loras.value(),...cloud};
    return localMagiSelected(this)?localReferenceConfig(this,config):config;}
  build(c=this.config()){return c.engine===MAGI_LOCAL?localMagiGraph(c):buildReferenceVideoGraph(c,this.modelInfo);}
  save(){
    const viggleSteps=Number(this.$('steps').value);
    const draft={h3Steps:this.h3Steps,viggleSteps,steps:this.$('model').value==='viggle'?viggleSteps:this.h3Steps,
      audioDriver:this.audioDriver,firstFrame:this.firstFrame,custom_loras:this.loras.value()};
    for(const id of ['model','prompt','width','height','length','seed','size-preset','megapixels','ref-size'])draft[id]=this.$(id).value;
    draft['magi-duration']=this.$('magi-duration').value;draft['magi-aspect']=this.$('magi-aspect').value;draft.random=this.$('random').checked;
    try{
      this.storage.setItem(KEY,JSON.stringify({assets:this.assets,draft,job:this.job,pendingSubmission:this.pendingSubmission,items:this.items}));
      return true;
    }catch{
      this.message('Browser storage is full. Outputs still save in ComfyUI/output.');
      return false;
    }
  }
  normaliseDimensions(){for(const id of ['width','height']){const n=Number(this.$(id).value);if(Number.isFinite(n)&&n>=256&&n<=VIDEO_CANVAS_LIMITS.maxDimension)this.$(id).value=Math.round(n/32)*32;}}
  selectAvailability(config=this.config()){
    const key=JSON.stringify([config.model,config.speedup,config.steps,!!config.firstFrame,!!config.audioDriver,!!config.outputWidth&&(config.outputWidth!==config.width||config.outputHeight!==config.height),
      !!config.images.length,!!config.videos.length,!!config.audios.length,config.videos.some(video=>video.audioFile)]);
    if(this.modelInfo===this.lastModelInfo&&key===this.availabilityKey)return;
    this.lastModelInfo=this.modelInfo;this.availabilityKey=key;
    if(config.engine===MAGI_LOCAL){
      this.availability={ready:localMagiReady(this.modelInfo),missing:[magiSetup]};
      this.modelDownloads?.setMissingContext(MAGI_LOCAL,[], 'MAGI-2 · Local');return;
    }
    if(this.modelInfo)this.availability=referenceVideoAvailability(this.modelInfo,config);
    this.modelDownloads?.setMissingContext(config.model==='viggle'?'viggle':'h3_reference',this.availability?.missing,undefined,{steps:config.steps});
  }
  async loadModels(){if(this.loading)return;this.loading=true;this.modelError='';this.render();try{this.modelInfo=await this.fetch('/object_info');this.selectAvailability();}catch(e){this.modelError='Could not check installed models. Refresh generation settings.';this.message(e.message);}finally{this.loading=false;this.render();}}
  close(){this.sharedDialog?.close('cancel');FrameVideoWorkspace.prototype.close.call(this);}
  open(){this.closed=false;if(this.sharedMode&&!this.busy())void this.checkSharedConnection();this.modelDownloads?.resume();attachWorkspaceSamplePreview(this);if(!this.sharedMode&&!this.modelInfo)this.loadModels();if(this.job||this.pendingSubmission)this.startPolling();}
  async uploadFiles(files,requiredKind){
    if(this.busy()||!files.length)return;const counts=Object.fromEntries(Object.keys(KINDS).map(k=>[k,this.assets[k].length]));
    const classified=files.map(file=>({file,kind:mediaKind(file)}));
    for(const {file,kind} of classified){if(!kind||requiredKind&&kind!==requiredKind){this.message(`Choose supported ${requiredKind||'image, video or audio'} files.`);return;}if(file.size>512*1024**2){this.message('Each reference must be smaller than 512 MB.');return;}if(++counts[kind]>LIMITS[kind]){this.message(`H3 accepts up to ${LIMITS[kind]} ${kind}. Remove a reference before adding more.`);return;}}
    this.uploading=true;this.render();
    try{
      for(const {file,kind} of classified){
        this.message('Uploading '+file.name+'…');
        const data=new FormData();
        const video=kind==='videos';
        data.append(video?'file':'image',file);
        if(!video){data.append('subfolder','zura_references');data.append('overwrite','false');}
        const response=await this.api.fetchApi(video?'/zura/studio/upload?kind=video':'/upload/image',{method:'POST',body:data,timeoutMs:300000});
        const asset=await response.json();
        if(!response.ok)throw new Error(asset.error||'Upload failed. Completed references are kept; retry the remaining files.');
        const path=video?asset.file.split('/'):null,filename=video?path.pop():asset.name,subfolder=video?path.join('/'):asset.subfolder||'';
        const videoMetadata=video?{...asset,sourceDuration:asset.duration,duration:localMagiSelected(this)?Math.min(15,asset.duration):initialVideoWindow(asset.duration)}:{};
        this.assets[kind].push({...videoMetadata,file:[subfolder,filename].filter(Boolean).join('/'),filename,subfolder,name:file.name});
        this.save();
      }
      this.attachmentPreview.close();this.message('');this.$('result').pause();this.$('result').hidden=true;this.preview();
    }catch(e){this.message(e.message);}finally{this.uploading=false;this.render();}
  }
  async paste(event){const files=Array.from(event.clipboardData?.items||[]).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);if(!files.length)return;event.preventDefault();event.stopPropagation();await this.uploadFiles(files,'images');}
  preview(){if(!this.$('result').hidden)return;this.selectedResult=null;if(this.masterDownload)this.masterDownload.hidden=true;const asset=this.assets.images.find(a=>a.file===this.firstFrame)||this.assets.images[0];this.$('image-slot').hidden=!asset;this.$('empty').hidden=!!asset;if(asset){let image=this.$('image-slot').querySelector('img');if(!image){image=document.createElement('img');this.$('image-slot').append(image);}image.alt=this.firstFrame?'Selected first frame':'Appearance reference';image.src=view(this.api,asset);}this.previewZoom?.update(asset?.file||'');}
  render(){
    const busy=this.busy(),c=this.config(),audioSources=referenceAudioSources(c);
    if(!this.sharedMode)this.selectAvailability(c);
    let error='';try{if(c.engine!==MAGI_LOCAL)validateReferenceVideoConfig(c,{shared:this.sharedMode});}catch(e){error=e.message;}
    this.loras.setBusy(busy);
    this.$('first-frame-control').hidden=!c.images.length;
    this.page.querySelector('.zr-guidance-tools').hidden=!c.images.length&&!audioSources.length;
    this.$('audio-direction-control').hidden=!audioSources.length;
    const guidanceKey=JSON.stringify([c.images.map(image=>image.file),audioSources.map(({key,name})=>[key,name])]);
    if(guidanceKey!==this.guidanceKey){
      this.guidanceKey=guidanceKey;
      this.$('first-frame').innerHTML='<option value="">Start: Reference only</option>'+c.images.map((image,i)=>`<option value="${escape(image.file)}">Start: Picture ${i+1}</option>`).join('');
      this.$('audio-direction').innerHTML='<option value="">Reference only</option>'+audioSources.map(source=>`<option value="${escape(source.key)}" title="${escape(source.name)}">Follow ${escape(source.tag.replace(/[<>]/g,''))}</option>`).join('');
    }
    this.$('first-frame').value=this.firstFrame;
    this.$('audio-direction').value=this.audioDriver;
    for(const input of this.page.querySelectorAll('input,textarea,select'))input.disabled=busy;
    for(const button of this.page.querySelectorAll('[data-add]'))button.disabled=busy||this.assets[button.dataset.add].length>=LIMITS[button.dataset.add];
    this.$('clear').disabled=busy;this.$('generate').disabled=busy||!this.availability?.ready||!!error;this.$('generate').textContent=busy?'Generating…':'Generate video';this.$('progress').hidden=!this.job&&!this.pendingSubmission&&!this.submitting;this.$('cancel').disabled=!this.job||!!(this.job?.cancelPending&&!this.job.cancelRetryAvailable);this.$('cancel').textContent=this.job?.cancelRetryAvailable?'Retry cancellation':'Cancel run';if(this.job?.cancelPending){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else if(this.pendingSubmission){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Checking your run';this.$('progress-detail').textContent='Reconnecting without submitting again…';}
    const visual=this.resolutionSource(),match=c.sizePreset==='source_size'||c.sizePreset==='source';
    const w=c.outputWidth||c.width,h=c.outputHeight||c.height;
    this.$('size-label').textContent=match&&!c.outputWidth?'Resolution':`${w} × ${h}`;
    this.$('custom-size').hidden=c.sizePreset!=='custom';
    this.$('megapixels-setting').hidden=c.sizePreset==='custom'||c.sizePreset==='source_size';
    for(const value of ['source','source_size'])this.$('size-preset').querySelector('option[value="'+value+'"]').disabled=!visual;
    this.$('size-hint').textContent=match&&visual?.width
      ?`${visual.name||visual.filename||'Reference'} · ${visual.width} × ${visual.height} px`+(c.width!==w||c.height!==h?` · Processes at ${c.width} × ${c.height}, outputs ${w} × ${h}.`:'')
      :match?'Add an image or video with known dimensions, or choose a preset.':c.sizePreset==='custom'?'Dimensions snap to 32 pixels.':'';
    this.$('size-hint').hidden=!this.$('size-hint').textContent;
    this.$('setup').textContent=this.availability?.ready?'Required models and nodes are installed.':this.availability?'Missing: '+this.availability.missing.join(', '):'Open this workflow to check installed models.';
    const setup=this.loading?'Checking installed H3 models…':this.modelError||(!this.availability?.ready?'Open settings to check the required H3 reference models.':'');
    const selectedAudio=audioSources.find(source=>source.key===c.audioDriver);
    const firstIndex=c.images.findIndex(image=>image.file===c.firstFrame);
    const guidance=[firstIndex>=0?`Picture ${firstIndex+1} sets the first frame, scaled to fill without stretching.`:c.images.length?'Images guide appearance. Choose Start: Picture 1 to animate its composition.':'',selectedAudio?`Following ${selectedAudio.tag}; original vocal kept, silence after it ends.`:audioSources.length?'Sound reference only. Choose Follow Audio to direct the vocal.':''].filter(Boolean).join(' ');
    this.$('note').textContent=[error||setup,guidance].filter(Boolean).join(' ')||(c.frames<CAP.trainedMinFrames?'Short preview; H3 reference video is trained for clips of about 5–15 seconds.':'Add references, describe your video, then generate.');
    const audioTag=i=>audioSources.find(source=>source.standaloneAudioIndex===i)?.tag||`<Audio ${i+1}>`;
    const fingerprint=JSON.stringify([this.assets,this.firstFrame,busy]);
    if(fingerprint!==this.assetFingerprint){
      this.assetFingerprint=fingerprint;
      this.$('assets').innerHTML=Object.entries(KINDS).filter(([kind])=>this.assets[kind].length).map(([kind,type])=>`<span class="zr-kind-group" role="group" aria-label="${type} references">${this.assets[kind].map((asset,i)=>{
        const label=kind==='audios'?audioTag(i):`<${kind==='images'?'Picture':'Video'} ${i+1}>`;
        const first=kind==='images'&&asset.file===this.firstFrame;
        return `<span class="zc-attachment-slot"><button type="button" class="zc-attachment has-media zc-media-trigger" data-preview-kind="${kind}" data-preview-index="${i}" aria-label="Preview ${escape(label)} · ${escape(asset.name||asset.filename)}" title="${escape(asset.name||asset.filename)}">${kind==='images'?`<img src="${escape(view(this.api,asset))}" alt=""/>`:icons[type]}<span>${escape(label)}</span>${first?'<small>First frame</small>':''}</button><button type="button" class="zf-remove-frame zc-remove-input" data-remove-kind="${kind}" data-remove-index="${i}" aria-label="Remove ${escape(label)}" ${busy?'disabled':''}><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button></span>`;
      }).join('')}</span>`).join('');
      for(const button of this.$('assets').querySelectorAll('[data-preview-kind="images"]')){
        const asset=this.assets.images[Number(button.dataset.previewIndex)],image=button.querySelector('img');
        if(!asset.width||!asset.height){
          image.onload=()=>this.rememberVisualSize(asset,image.naturalWidth,image.naturalHeight);
          if(image.complete)image.onload();
        }
      }
      for(const button of this.$('assets').querySelectorAll('[data-preview-kind="videos"]')){
        const asset=this.assets.videos[Number(button.dataset.previewIndex)];
        setAttachmentVideoThumbnail(button,asset.thumbnail_url&&this.api.apiURL(asset.thumbnail_url),!asset.preview_file&&view(this.api,asset));
        this.legacyVideoInfo(asset)?.then(info=>{
          if(info&&(!asset.width||!asset.height))this.rememberVisualSize(asset,info.width,info.height);
          if(info?.thumbnail_url&&button.isConnected)setAttachmentVideoThumbnail(button,this.api.apiURL(info.thumbnail_url));
        });
      }
    }
    const timingKey=JSON.stringify([c.engine,this.assets.videos.map(video=>video.file),this.assets.audios.map(audio=>audio.file),audioSources.map(source=>source.tag),!!selectedAudio,busy]);
    if(timingKey!==this.timingKey){
      this.timingKey=timingKey;
      const sections=['videos','audios'].flatMap(kind=>this.assets[kind].map((asset,i)=>{
        const video=kind==='videos';
        const name=video?`Video ${i+1}`:audioTag(i).slice(1,-1);
        const source=video&&asset.sourceDuration>0?` · ${Number(asset.sourceDuration).toFixed(2)}s source`:'';
        return `<div class="zr-timing"><strong>${escape(name)}${source}</strong>${video?`<label>Start (seconds)<input type="number" min="0" step="0.1" data-ref-field="start" data-kind="${kind}" data-index="${i}"/></label>`:''}<label>${video?'Use':'Reference context'} (seconds)<input type="number" min="${video?2:0.5}" max="${video?15:10}" step="${video?'any':'0.1'}" data-ref-field="duration" data-kind="${kind}" data-index="${i}"/></label></div>`;
      }));
      if(selectedAudio)sections.push('<p>Follow Audio uses the vocal from the selected start for the output clip length. Reference context only limits its separate sound reference.</p>');
      if(c.engine===MAGI_LOCAL)sections.push('<p>The selected guide window sets the output length. Use 2–15 seconds.</p>');else if(this.assets.videos.length)sections.push('<p>Video references use the first 3 seconds by default. Choose a window of 2–15 seconds. It ends at the end of the source clip. Add a separate audio reference to use a soundtrack.</p>');
      this.$('ref-timing').innerHTML=sections.join('');
    }
    for(const field of this.$('ref-timing').querySelectorAll('[data-ref-field]')){
      const {kind,index,refField}=field.dataset;
      field.disabled=busy;
      const value=this.assets[kind][index][refField]??(refField==='start'?0:kind==='videos'?CAP.defaultVideoSeconds:CAP.defaultAudioSeconds);
      if(this.page.ownerDocument.activeElement!==field&&field.value!==String(value))field.value=String(value);
    }
    renderSharedReferences(this,c,busy);
    renderLocalReference(this,c,busy);
    this.h3Quality.hidden=this.sharedMode||c.model!=='ref2va';
    this.qualityPopup.sync(c.steps,this.h3Quality.hidden);
    this.h3Quality.disabled=busy||!!this.reviewing;
    if(!this.h3Quality.hidden)this.h3Quality.value=c.steps;
    this.$('steps').closest('label').hidden=this.sharedMode||c.model!=='viggle';
  }
  async generate(){if(!localMagiSelected(this)&&this.$('size-preset').value==='custom'&&['width','height'].some(k=>this.$(k).commitDimension?.()===false)){this.message('Enter a whole number for width and height.');return;}if(this.sharedMode)return submitSharedFrames(this);if(this.busy()||this.reviewing)return;this.submitting=true;const attempt={};this.submitAttempt=attempt;this.message('');this.render();try{if(localMagiSelected(this)){
      if(!localMagiReady(this.modelInfo))throw Error(magiSetup);
      const c=this.config();
      if(c.random)c.seed=crypto.getRandomValues(new Uint32Array(1))[0];
      if(this.studio.aeSession||['input','output'].some(k=>this.owner.outputSettings?.delivery?.[k]==='hdr'))throw Error('Open local MAGI-2 in standalone SDR ComfyUI.');
      await submitOwnedGraph(this,this.build(c),c,'none',{zura_reference_video:true},{prepareDelivery:false});
      return;
    }
    if(!this.availability?.ready)throw new Error('Install the required H3 reference models and refresh.');const config=this.config();if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];const graph=await this.loras.patch(this.build(config),config.custom_loras),previewMethod=await nativePreviewMethod(this.api,'h3');await submitOwnedGraph(this,graph,config,previewMethod,{zura_reference_video:true});}catch(e){this.message(e.message);}finally{if(this.submitAttempt===attempt){this.submitting=false;this.submitAttempt=null;this.render();}}}
  async graph(){
    if(this.sharedMode){
      const {graph}=sharedReferencePlan(this.job?.config||this.config());
      return openStudioGraph(this.studio,graph,'Reference video · Shared Cloud source','reference_video',{exact:true});
    }
    if(localMagiSelected(this))return openStudioGraph(this.studio,this.build(),'MAGI-2 · Local · 8 fixed','reference_video',{exact:true});
    const config=this.config();await openStudioGraph(this.studio,await this.loras.patch(this.build(config),config.custom_loras||[]),'Reference video · Current settings','reference_video');}
}

// Keep submission recovery, owned cancellation and history handling identical.
for(const method of ['busy','message','fetch','renderHistory','showResult','elapsed','startPolling','poll','cancel','stopPolling'])ReferenceVideoWorkspace.prototype[method]=FrameVideoWorkspace.prototype[method];
