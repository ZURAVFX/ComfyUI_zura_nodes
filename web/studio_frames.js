import {h3Steps,h3QualitySlider,h3QualityPopup} from './studio_h3_quality.js';
import {bindSharedFrames,sharedFramePlan,submitSharedFrames,pollSharedFrames,cancelSharedFrames,isSharedFrameJob} from './studio_frames_shared.js';
import {canOpenSharedDirector,openSharedDirector} from './studio_frames_director.js';
import {DirectorWorkspace} from './studio_director.js';
import {takeTiming} from './studio_take_timing.js';
import {frameCreditControls,frameCreditOptions,bindFrameCredits,renderFrameCredits,frameCreditConfig,frameCreditPlan,frameCreditStatus,checkFrameCredits,submitFrameCredits,recoverFrameCredits} from './studio_frames_credits.js';
import {openStudioGraph} from './studio_graph_view.js';
import {AttachmentPreview,attachmentFileURL} from './studio_composer_patterns.js';
import {playbackFile} from './studio_delivery_formats.js';
import {selectedEXRStorage} from './studio_exr_precision.js';
import {workspaceStorage} from './studio_storage.js';
import {installOwnedExecuting} from './studio_progress.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {megapixelSlider,editableDimension,megapixelMaximum} from './studio_resolution.js';
import {frameSourceResolution} from './frame_source_resolution.js';
import {FRAME_LENGTHS,FRAME_SIZE_PRESETS,FRAME_MEGAPIXELS} from './frame_video_recipes.js';
import {composerIcons as icons} from './studio_composer.js';
import {ENDPOINT_RECIPES,endpointRecipe,endpointLengths,endpointPresetSize} from './video_recipe_catalog.js';
import {attachWorkspaceSamplePreview,nativePreviewMethod} from './studio_live_preview.js';
import {PreviewZoom} from './studio_preview_zoom.js';
import {LTXLoras} from './studio_ltx_loras.js';
import {LTX_FRAME_VIDEO_FAST_NODES} from './ltx_frame_video_recipes.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {LTXHDRDelivery} from './studio_ltx_delivery.js';
import {LTXHDREndpoints,hasHDREndpoint,isHDREndpoint} from './studio_ltx_hdr_endpoints.js';
const KEY='zura-first-last-v1';
const escape=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const view=(api,file,type='output')=>api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type}));
export class FrameVideoWorkspace{
  constructor(owner){this.storage=workspaceStorage(owner);
    this.owner=owner;this.api=owner.api;this.app=owner.app;this.studio=owner.studio;
    let saved={};try{saved=JSON.parse(this.storage.getItem(KEY))||{};}catch{}
    this.nativeHDR=new LTXHDREndpoints(this.api,(path,body)=>this.fetch(path,body));
    this.assets=saved.assets||{};this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;this.items=Array.isArray(saved.items)?saved.items.slice(0,12):[];
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.page=document.createElement('section');this.page.className='zf-page';
    this.page.innerHTML=`
      <div class="zf-heading">
        <h2>First & last frame</h2>
        <button type="button" id="zf-shared-director" class="zc-tool" hidden title="Copy the stills and timing locally, then choose shared cloud quality in Director">Open in Shared Director</button>
        <button type="button" id="zf-convert-hdr" class="zc-tool" hidden>Convert result to HDR</button>
        <span id="zf-hdr-downloads" hidden></span>
        <details id="zf-history"><summary>History</summary><div class="zc-tool-panel zc-takes-panel"><div id="zf-takes"></div><button type="button" id="zf-clear">Clear history</button></div></details>
      </div>
      <div class="zf-viewer">
        <div id="zf-empty"><h3>Bring your image to life</h3><p>Add a first frame and describe the movement. Add a last frame if you want to guide the ending.</p></div>
        <div id="zf-image-slot" hidden></div><video id="zf-result" controls playsinline hidden></video><span id="zf-delivered" role="status" hidden></span>
        <div id="zf-progress" hidden><strong id="zf-progress-title">Queued</strong><button id="zf-cancel" type="button">Cancel run</button><button id="zf-recover" type="button" hidden>Retry recovery</button><button id="zf-receipt" type="button" hidden>Clear tracking</button><progress id="zf-bar" max="100" aria-label="Video generation progress"></progress><span id="zf-progress-detail"></span></div>
        <p id="zf-message" role="status" hidden></p>
      </div>
      <form class="zf-composer zc-prompt-card">
        <div class="zc-composer-attachments">
          ${['first','last'].map(id=>`<div class="zf-frame-slot"><button type="button" class="zc-attachment" data-frame="${id}" aria-label="Choose ${id} frame">${icons.image}<span>${id==='first'?'First frame':'Last frame (optional)'}</span></button><button type="button" class="zf-remove-frame" id="zf-remove-${id}" aria-label="Remove ${id} frame" title="Remove ${id} frame" hidden><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button><input id="zf-${id}" type="file" accept="image/png,image/jpeg,image/webp" hidden/></div>`).join('')}
          <button type="button" id="zf-swap" class="zc-tool" aria-label="Swap first and last frames" title="Swap first and last frames" hidden><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16m-4-4 4 4-4 4M20 16H4m4-4-4 4 4 4"/></svg></button>
          <div class="zf-frame-slot" id="zf-audio-slot" hidden><button type="button" id="zf-audio-file-button" class="zc-attachment">${icons.audio}<span>Add audio reference</span></button><button type="button" class="zf-remove-frame" id="zf-remove-audio" aria-label="Remove audio reference" title="Remove audio reference" hidden><svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" aria-hidden="true"><path d="m4 4 8 8M12 4l-8 8"/></svg></button><input id="zf-audio-file" type="file" accept="audio/*,.wav,.mp3,.m4a,.flac,.ogg" hidden/></div>
        </div>
        <label for="zf-prompt" class="zc-sr-only">Describe your video</label><textarea id="zf-prompt" placeholder="Describe the movement, camera and action…" maxlength="12000" required></textarea>
        <div class="zc-prompt-bottom"><div class="zc-prompt-tools"><div class="zc-tool-group" role="group" aria-label="Model and workflow">
          <label class="zc-tool zc-model-control zf-model">${icons.model}<span class="zc-sr-only">Video model</span><select id="zf-engine" aria-label="Video model">${ENDPOINT_RECIPES.map(m=>`<option value="${m.id}">${m.label}</option>`).join('')}</select>${icons.chevron}</label>
          </div><div class="zc-tool-group" role="group" aria-label="Video size and length"><details class="zc-tool-popup"><summary aria-label="Output resolution">${icons.size}<span id="zf-size-label">1344 × 768</span>${icons.chevron}</summary>
            <div class="zc-tool-panel zc-resolution-panel"><div class="zc-resolution-header"><strong>Output resolution</strong></div>
              <label class="zf-presets" for="zf-size-preset">Size<select id="zf-size-preset"><option value="source_size">Source size</option><option value="source">Match source ratio</option>${FRAME_SIZE_PRESETS.map(p=>`<option value="${p.id}">${p.label}</option>`).join('')}<option value="custom">Custom dimensions</option></select></label>
              <label class="zf-presets" id="zf-megapixels-setting" for="zf-megapixels">Megapixels<select id="zf-megapixels">${FRAME_MEGAPIXELS.map(mp=>`<option value="${mp}" ${mp===1?'selected':''}>${mp} MP</option>`).join('')}</select></label>
              <div class="zf-dimensions" id="zf-custom-size"><label>Width (px)<input id="zf-width" type="number" min="256" max="4096" step="32" value="1344"/></label><label>Height (px)<input id="zf-height" type="number" min="256" max="4096" step="32" value="768"/></label></div>
              <p id="zf-size-hint">Dimensions follow H3’s 32-pixel grid. Megapixel sizes are approximate.</p><p id="zf-fit-hint">Both frames scale proportionally to fill the output, then crop centrally.</p><p id="zf-canvas-note"></p>
            </div>
          </details>
          <label class="zc-tool zc-model-control">${icons.clock}<span class="zc-sr-only">Clip length</span><select id="zf-length" aria-label="Clip length">${FRAME_LENGTHS.map(n=>`<option value="${n}" ${n===73?'selected':''}>${(n/24).toFixed(2)}s</option>`).join('')}</select>${icons.chevron}</label>
          ${frameCreditOptions}</div><label class="zc-tool zc-model-control" id="zf-output-control" hidden title="HDR adds an LTX conversion pass after generation. The SDR take is retained."><span class="zc-sr-only">Output format</span><select id="zf-output" aria-label="LTX output format"><option value="sdr">SDR</option><option value="hlg_video">HDR · ProRes 4444 MOV</option><option value="hlg_and_exr">HDR · ProRes 4444 + EXR</option><option value="acescg_exr">HDR · EXR</option></select>${icons.chevron}</label><label class="zc-tool zf-audio-switch"><input type="checkbox" id="zf-audio-enabled" role="switch"/>Audio reference</label><label class="zc-tool zf-audio-switch" id="zf-fast-control" hidden title="Processes at a smaller size then upscales. May lose fine detail; timing varies by clip."><input type="checkbox" id="zf-fast" role="switch" aria-describedby="zf-fast-hint"/>Fast · preview</label><span id="zf-fast-hint" class="zc-sr-only">Processes at a smaller size then upscales. May lose fine detail; timing varies by clip.</span>
          <details class="zc-tool-popup"><summary aria-label="Advanced generation settings">${icons.settings}</summary><div class="zc-tool-panel"><label>Sampling steps<input type="number" id="zf-steps" min="4" max="40" value="8"/></label><p id="zf-recipe-hint"></p><label class="zf-check" id="zf-two-stage-control" hidden title="Samples at a smaller resolution, upscales, then refines the detail. Additional sampling may improve detail over Fast. This preview has no guaranteed speed or quality gain."><input type="checkbox" id="zf-two-stage"/>Two-stage · preview</label><label>Seed<input id="zf-seed" type="number" min="0" max="9007199254740991" value="42"/></label><label class="zf-check"><input type="checkbox" id="zf-random" checked/>New variation</label><div id="zf-setup"></div><button id="zf-refresh" type="button">Refresh installed models</button></div></details><details id="zf-model-downloads" class="zc-tool-popup gs-model-help"></details>
        </div><div class="zc-prompt-submit">${frameCreditControls}<button id="zf-generate" class="gs-primary" type="submit" aria-describedby="zf-note" disabled>Generate video</button></div></div>
        <p id="zf-note" aria-live="polite">Add a first frame to begin. The last frame is optional.</p>
      </form>`;
    owner.root.append(this.page);
    // Progress gets its own row; it must never cover the shot being reviewed.
    this.page.querySelector('.zf-viewer').after(this.$('progress'));
    this.$('progress').classList.add('zs-progress-row');
    this.hdrOutput=new LTXHDRDelivery(this.api,{storage:this.storage,key:'zura-first-last-hdr',onSetup:info=>{this.hdrSetup=info;this.selectAvailability();if(!info.ready)this.$('model-downloads').open=true;},onUpdate:job=>this.hdrUpdate(job),onComplete:take=>{
      if(!this.items.some(item=>item.file.filename===take.file.filename&&item.file.subfolder===take.file.subfolder))this.items.unshift(take);
      this.items=this.items.slice(0,12);this.save();this.renderHistory();
    }});
    this.modelDownloads=new StudioModelDownloads(this.$('model-downloads'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.refreshSetup());
    this.enginePicker=this.modelDownloads.attachPicker?.(this.$('engine'),{
      resolveOption:val=>({key:`${val}_first_last`,steps:this.h3Steps,readyOverride:val===this.$('engine').value?this.availability?.ready:undefined})
    });
    this.loras=new LTXLoras(this.page.querySelector('.zc-prompt-tools'),(path,body)=>this.fetch(path,body),()=>this.busy(),()=>({h3:'h3',ltx:'ltx25'})[this.$('engine').value]||null,true);
    // Wan 2.2 has separate high and low models; never share one phase's
    // adapter with the other without an explicit selection.
    this.wanHighLoras=new LTXLoras(this.page.querySelector('.zc-prompt-tools'),(path,body)=>this.fetch(path,body),()=>this.busy(),()=>this.$('engine').value==='wan'?'wan22_high':null,true,'High-noise LoRAs');
    this.wanLowLoras=new LTXLoras(this.page.querySelector('.zc-prompt-tools'),(path,body)=>this.fetch(path,body),()=>this.busy(),()=>this.$('engine').value==='wan'?'wan22_low':null,true,'Low-noise LoRAs');
    for(const control of [this.loras,this.wanHighLoras,this.wanLowLoras])control.onchange=()=>{this.save();this.render();};
    this.previewZoom=new PreviewZoom(this.page.querySelector('.zf-viewer'),()=>!this.$('result').hidden?this.$('result'):!this.$('image-slot').hidden?this.$('image-slot').querySelector('img'):null);
    const draft=saved.draft||{};this.$('engine').value=endpointRecipe(draft.engine).id;
    this.previousEngine=this.recipe().id;
    this.preferredFrames=draft.preferredFrames??(draft.length&&Number(draft.length)!==this.recipe().defaultFrames?Number(draft.length):null);
    this.h3Steps=h3Steps(draft.h3Steps??(this.previousEngine==='h3'?draft.steps:undefined));
    this.sharedH3Steps=draft.sharedH3Steps??8;
    this.h3Quality=h3QualitySlider(this.h3Steps,steps=>{
      if(this.busy()||this.sharedMode||this.creditMode||this.recipe().id!=='h3')return;
      this.h3Steps=steps;
      this.selectAvailability();this.save();this.render();
    },this.page.ownerDocument);
    this.qualityPopup=h3QualityPopup(this.h3Quality);
    this.$('engine').closest('label').after(this.qualityPopup);
    this.audioPreferred=draft.audioPreferred??(draft.audioEnabled===true);
    this.setLengths(draft.length);this.$('steps').value=this.recipe().defaultSteps;
    this.$('output').value=['sdr','hlg_video','hlg_and_exr','acescg_exr'].includes(draft.hdrOutput)?draft.hdrOutput:'sdr';
    this.loras.setValue(draft.custom_loras);
    this.wanHighLoras.setValue(draft.wan_high_loras);this.wanLowLoras.setValue(draft.wan_low_loras);
    for(const id of ['prompt','width','height','steps','seed'])if(draft[id]!==undefined)this.$(id).value=draft[id];
    if(this.previousEngine==='h3')this.$('steps').value=this.sharedH3Steps;
    this.normaliseDimensions();
    const width=Number(this.$('width').value),height=Number(this.$('height').value);
    this.sourceSize=draft.sourceSize!==false;
    this.$('size-preset').value=draft.sizePreset==='source'||!draft.sizePreset?(this.sourceSize?'source_size':'source'):FRAME_SIZE_PRESETS.some(p=>p.id===draft.sizePreset)?draft.sizePreset:draft.sizePreset==='custom'?'custom':FRAME_SIZE_PRESETS.find(p=>p.width===width&&p.height===height||FRAME_MEGAPIXELS.some(mp=>{const s=endpointPresetSize(this.recipe().id,p.id,mp);return s.width===width&&s.height===height;}))?.id||'custom';
    const initialMegapixels=Number(draft.megapixels)>=.25&&Number(draft.megapixels)<=megapixelMaximum(this.recipe())?draft.megapixels:FRAME_MEGAPIXELS.reduce((best,mp)=>Math.abs(mp-width*height/1e6)<Math.abs(best-width*height/1e6)?mp:best,1);
    this.$('two-stage').checked=(draft.twoStageLtx??draft.twoStage)===true;this.$('fast').checked=!this.$('two-stage').checked&&(draft.fastLtx===true||draft.fast===true);this.$('audio-enabled').checked=this.recipe().supportsAudioReference&&this.audioPreferred;this.$('random').checked=draft.random!==false;
    this.$('shared-director').onclick=()=>openSharedDirector(this,DirectorWorkspace);
    this.$('refresh').onclick=()=>this.refreshSetup();
    this.$('convert-hdr').onclick=()=>this.owner.openHDR();
    this.$('engine').onchange=()=>{
      const cap=this.recipe(),previous=endpointRecipe(this.previousEngine);
      if(this.creditMode&&cap.id==='wan'){
        this.$('engine').value=previous.id;
        this.message('For Wan 2.2 choose Local or Shared cloud first. Your hosted shot is unchanged.');
        return;
      }
      if(previous.id==='h3')this.sharedH3Steps=this.$('steps').value;
      if(previous.supportsAudioReference)this.audioPreferred=this.$('audio-enabled').checked;
      this.previousEngine=cap.id;
      for(const control of [this.loras,this.wanHighLoras,this.wanLowLoras])control.items.forEach(item=>{item.confirm_unknown=false;});
      this.$('steps').value=cap.id==='h3'?this.sharedH3Steps:cap.defaultSteps;
      this.setLengths(this.preferredFrames);
      this.$('audio-enabled').checked=cap.supportsAudioReference&&this.audioPreferred;
      this.applyResolutionChoice();this.selectAvailability();this.save();this.render();
      if(this.creditMode)void this.checkCreditSession();
      if(this.sharedMode)void this.checkSharedConnection();
    };
    this.$('clear').onclick=()=>{this.items=[];this.selectedResult=null;this.showHDRDownloads([]);this.$('convert-hdr').hidden=true;this.renderHistory();this.$('result').pause();this.$('result').hidden=true;this.$('result').removeAttribute('src');this.preview();this.save();};
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();this.generate();};
    for(const id of ['prompt','width','height','length','steps','seed','audio-enabled','random','output','fast','two-stage'])for(const event of ['input','change'])this.$(id).addEventListener(event,()=>{
      if(id==='width'||id==='height')this.normaliseDimensions();
      if(id==='length'){this.preferredFrames=Number(this.$('length').value);if(hasHDREndpoint(this.assets))this.applyResolutionChoice();}
      if(id==='audio-enabled')this.audioPreferred=this.$(id).checked;
      if(id==='fast'&&this.$('fast').checked)this.$('two-stage').checked=false;
      if(id==='two-stage'&&this.$('two-stage').checked)this.$('fast').checked=false;
      if(['audio-enabled','output','fast','two-stage'].includes(id))this.selectAvailability();
      this.save();this.render();
    });
    const applySize=()=>{this.applyResolutionChoice();this.save();this.render();};
    this.$('size-preset').onchange=()=>{this.sourceSize=this.$('size-preset').value==='source_size';applySize();};this.$('megapixels').onchange=()=>{this.sourceSize=false;applySize();};
    megapixelSlider(this.$('megapixels'),{max:megapixelMaximum(this.recipe()),value:initialMegapixels});
    this.applyResolutionChoice();
    for(const key of ['width','height'])editableDimension(this.$(key),()=>{this.$('size-preset').value='custom';this.normaliseDimensions();this.save();this.render();},()=>({step:this.recipe().dimensionStep,min:this.recipe().minDimension||256,max:this.recipe().maxDimension||1536}));
    this.attachmentPreview=new AttachmentPreview(this.page.querySelector('.zf-viewer'));
    for(const id of ['first','last']){
      const button=this.page.querySelector(`[data-frame="${id}"]`);
      button.onclick=()=>{
        const asset=this.assets[id];
        if(!asset){this.$(id).click();return;}
        this.attachmentPreview.show({kind:'image',url:view(this.api,asset,'input'),name:asset.name||button.textContent.trim()},button);
      };
      this.$(id).onchange=e=>{const file=e.target.files?.[0];e.target.value='';if(file)this.upload(id,file);};
      button.ondragover=e=>{e.preventDefault();e.stopPropagation();};button.ondrop=e=>{e.preventDefault();e.stopPropagation();if(e.dataTransfer?.files?.[0])this.upload(id,e.dataTransfer.files[0]);};
      button.onfocus=()=>this.pasteTarget=id;
      this.$('remove-'+id).onclick=()=>this.removeFrame(id);
    }
    this.$('swap').onclick=()=>{if(this.busy())return;[this.assets.first,this.assets.last]=[this.assets.last,this.assets.first];this.applySourceSize();this.selectAvailability();this.save();this.render();this.$('result').pause();this.$('result').hidden=true;this.preview();};
    this.$('remove-audio').onclick=()=>{if(this.busy())return;delete this.assets.audio;this.audioPreferred=false;this.$('audio-enabled').checked=false;this.$('audio-file').value='';this.selectAvailability();this.save();this.render();this.$('audio-enabled').focus({preventScroll:true});};
    this.$('audio-file-button').onclick=()=>{
      const audio=this.assets.audio,button=this.$('audio-file-button');
      if(audio)this.attachmentPreview.show({kind:'audio',url:attachmentFileURL(this.api,audio),name:audio.name||audio.filename},button);
      else this.$('audio-file').click();
    };this.$('audio-file').onchange=e=>{const file=e.target.files?.[0];e.target.value='';if(file)this.upload('audio',file);};
    this.$('cancel').onclick=()=>this.cancel();
    this.page.addEventListener('keydown',e=>{if(e.key==='Escape')for(const d of this.page.querySelectorAll('details'))if(d.open){d.open=false;d.querySelector('summary').focus({preventScroll:true});e.stopPropagation();}});
    this.page.addEventListener('toggle',e=>{if(e.target.tagName==='DETAILS'&&e.target.open)for(const d of this.page.querySelectorAll('details'))if(d!==e.target&&!d.contains(e.target))d.open=false;},true);
    this.api.addEventListener?.('progress',e=>{const d=e.detail;if(this.hdrOutput?.busy){this.hdrProgress(d);return;}if(!this.job||this.job.cancelPending||d?.prompt_id!==this.job.id||!Number.isFinite(d.value)||!(d.max>0))return;const node=d.node||this.job.currentNode||'sample',sampling=node==='sample'||node.endsWith('_sample')||/^sample(?:_|\d)/.test(node),label=this.job.stages?.[node]||(sampling?'Generating video':'Processing video');this.$('bar').value=Math.max(0,Math.min(100,100*d.value/d.max));this.$('progress-title').textContent=`${label} · ${sampling?'Step':'Progress'} ${d.value} of ${d.max}`;this.$('progress-detail').textContent=sampling?this.elapsed(d.value,d.max):this.elapsed();});
    installOwnedExecuting(this.api,e=>{const d=e.detail;if(this.hdrOutput?.busy){this.hdrProgress(d);return;}if(!this.job||this.job.cancelPending||d?.prompt_id!==this.job.id||!d.node)return;this.job.currentNode=d.node;this.sampleStarted=null;this.$('bar').removeAttribute('value');this.$('progress-title').textContent=this.job.stages?.[d.node]||({text:'Loading text encoder',endpoints:'Reading first and last frames',audio_ref:'Loading audio reference',audio_guide:'Encoding audio reference',model:`Loading ${endpointRecipe(this.job.config.engine).label}`,turbo:'Preparing Turbo adapter',sample:'Generating video',upscale_model:'Loading spatial upscaler',upscale:'Upscaling video',crop_output:'Fitting video',restore_output:'Restoring output dimensions',decode:'Decoding video',decode_audio:'Decoding audio',save:'Saving video'})[d.node]||'Preparing video';});
    bindFrameCredits(this,draft);
    bindSharedFrames(this);
    this.render();this.renderHistory();this.preview();
  }
  $(id){return this.page.querySelector('#zf-'+id);}
  recipe(){const cap=endpointRecipe(this.$('engine').value);return cap.id==='ltx'&&hasHDREndpoint(this.assets)?{...cap,dimensionStep:64,minDimension:512,maxDimension:2048,maxPixels:2048**2,hint:'Native HDR · INT8 · two sampling passes · full float32 VAE'}:cap;}
  creditConfig(){return frameCreditConfig(this);}
  creditStatus(){return frameCreditStatus(this);}
  checkCreditSession(){return checkFrameCredits(this);}
  build(c=this.config()){if(c.sizePreset==='source'&&c.first&&!c.outputWidth)throw new Error('Reading image 1 dimensions…');if(hasHDREndpoint(c)){this.nativeHDR.validate(c);return {};}return endpointRecipe(c.engine).build(c,this.modelInfo);}
  async buildGraph(c){return hasHDREndpoint(c)?this.nativeHDR.graph(c):this.patchLoras(this.build(c),c);}
  setLengths(preferred){
    const cap=this.recipe(),values=endpointLengths(cap.id);
    this.$('length').innerHTML=values.map(n=>`<option value="${n}">${(n/cap.fps).toFixed(2)}s</option>`).join('');
    const target=Number(preferred)>0?Number(preferred):cap.defaultFrames;
    this.$('length').value=values.reduce((best,n)=>Math.abs(n-target)<Math.abs(best-target)?n:best);
  }
  selectAvailability(){if(hasHDREndpoint(this.assets)){const info=this.nativeHDR.info;this.availability={ready:!!(info?.enabled&&info.ready),missing:[...(info?.files||[]).filter(f=>!f.ready).map(f=>f.filename),...(info?.missingNodes||[])]};this.modelDownloads?.setContext(info);return;}const config=this.config();if(this.modelInfo)this.availability=this.recipe().availability(this.modelInfo,config);let missing=this.availability?.missing;if(config.engine==='ltx'&&config.hdrOutput!=='sdr'&&this.hdrSetup){missing=[...new Set([...(missing||[]),...(this.hdrSetup.files||[]).filter(file=>!file.ready).map(file=>file.filename),...(this.hdrSetup.missingNodes||[])])];}this.modelDownloads?.setMissingContext(`${this.recipe().id}_first_last`,missing,undefined,{steps:config.steps});}
  // Derived sizes follow the active graph. Exact custom inputs stay editable
  // when a new model or EXR endpoint imposes different constraints.
  applyResolutionChoice(){
    const preset=FRAME_SIZE_PRESETS.find(p=>p.id===this.$('size-preset').value);
    if(preset){
      const cap=this.sizingCap(),slider=this.$('megapixels'),upper=megapixelMaximum(cap);
      slider.max=String(upper);slider.value=Math.min(Number(slider.value)||1,upper);
      const size=endpointPresetSize(cap.id,preset.id,slider.value,cap);
      this.$('width').value=size.width;this.$('height').value=size.height;
    }
    this.normaliseDimensions();this.applySourceSize();
  }
  sizingCap(){
    const cap=this.recipe();
    if(cap.id!=='ltx'||!hasHDREndpoint(this.assets)||this.$('size-preset').value==='source_size')return cap;
    const frames=Number(this.$('length').value)||cap.defaultFrames;
    const budget=this.nativeHDR?.info?.limits?.maxPixelFrames||40000000;
    return {...cap,maxPixels:Math.min(cap.maxPixels,Math.max(cap.minDimension**2,Math.floor(budget/frames)))};
  }
  normaliseDimensions(){
    let changed=false;this.dimensionNotice='';const cap=this.recipe();
    for(const id of ['width','height']){const input=this.$(id),value=Number(input.value);input.step=cap.dimensionStep;input.min=cap.minDimension||256;input.max=cap.maxDimension||1536;if(Number.isFinite(value)&&value>=Number(input.min)&&value<=Number(input.max)&&value%cap.dimensionStep!==0){input.value=Math.round(value/cap.dimensionStep)*cap.dimensionStep;changed=true;}}
    if(changed)this.dimensionNotice=`Adjusted to ${this.$('width').value} × ${this.$('height').value} on ${cap.label}’s ${cap.dimensionStep}-pixel grid.`;
  }
  sourceResolution(){return ['source_size','source'].includes(this.$('size-preset').value)?frameSourceResolution(this.assets.first,this.sizingCap(),this.sourceSize?null:Number(this.$('megapixels').value)):null;}
  applySourceSize(){
    const size=this.sourceResolution();if(!size)return;
    this.$('width').value=size.width;this.$('height').value=size.height;this.dimensionNotice='';
  }
  rememberFrameSize(asset,width,height){
    // HDR assets carry original EXR dimensions; their PNG is only a thumbnail.
    if(isHDREndpoint(asset))return;
    if(![width,height].every(n=>Number.isSafeInteger(n)&&n>0)||asset.width===width&&asset.height===height)return;
    if(!Object.values(this.assets).includes(asset))return;
    asset.width=width;asset.height=height;if(asset===this.assets.first)this.applySourceSize();this.save();this.render();
  }
  config(){return {exr_storage:selectedEXRStorage(this.owner.outputSettings,this.$('output').value),twoStage:this.$('engine').value==='ltx'&&!hasHDREndpoint(this.assets)&&this.$('two-stage').checked,fast:this.$('engine').value==='ltx'&&!hasHDREndpoint(this.assets)&&this.$('fast').checked,engine:this.$('engine').value,first:this.assets.first,last:this.assets.last,audio:this.assets.audio,audioEnabled:this.$('audio-enabled').checked,prompt:this.$('prompt').value,width:Number(this.$('width').value),height:Number(this.$('height').value),...(this.sourceResolution()||{}),sourceSize:this.sourceSize,sizePreset:this.$('size-preset').value==='source_size'?'source':this.$('size-preset').value,megapixels:Number(this.$('megapixels').value),frames:Number(this.$('length').value),steps:this.recipe().id==='h3'&&!this.sharedMode?(this.creditMode?8:this.h3Steps):Number(this.$('steps').value),seed:Number(this.$('seed').value),random:this.$('random').checked,hdrOutput:this.$('engine').value==='ltx'?this.$('output').value:'sdr',custom_loras:this.loras.value(),wan_high_loras:this.wanHighLoras.value(),wan_low_loras:this.wanLowLoras.value()};}
  async patchLoras(graph,config){if(config.engine==='wan'){graph=await this.wanHighLoras.patch(graph,config.wan_high_loras||[]);return this.wanLowLoras.patch(graph,config.wan_low_loras||[]);}return this.loras.patch(graph,config.custom_loras||[]);}
  save(){const c=this.config();try{this.storage.setItem(KEY,JSON.stringify({assets:this.assets,draft:{...c,creditDraft:this.creditDraft,fastLtx:this.$('fast').checked,twoStageLtx:this.$('two-stage').checked,hdrOutput:this.$('output').value,h3Steps:this.h3Steps,sharedH3Steps:c.engine==='h3'?this.$('steps').value:this.sharedH3Steps,audioPreferred:this.recipe().supportsAudioReference?c.audioEnabled:this.audioPreferred,preferredFrames:this.preferredFrames,length:c.frames},job:this.job,pendingSubmission:this.pendingSubmission,items:this.items}));return true;}catch{this.message('Browser storage is full. Outputs still save in ComfyUI/output/zura/first_last.');return false;}}
  busy(){return !!(this.importingDirector||this.job||this.pendingSubmission||this.submitting||this.uploading||this.hdrOutput?.busy);}
  message(text){this.$('message').hidden=!text;this.$('message').textContent=text;}
  async fetch(path,body){return this.owner.fetch(path,body);}
  async refreshSetup(){await this.loadModels();const config=this.config();if(this.hdrSetup&&config.engine==='ltx'&&config.hdrOutput!=='sdr'&&!hasHDREndpoint(config)){try{await this.hdrOutput.preflight(config);}catch{ /* Setup panel reports missing files or connectivity. */ }}}
  async loadModels(){
    if(this.loading)return;this.loading=true;this.modelError='';this.render();
    try{await this.nativeHDR.refresh();if(hasHDREndpoint(this.assets))this.applyResolutionChoice();const types=[...new Set([...ENDPOINT_RECIPES.flatMap(r=>r.nodeTypes),...LTX_FRAME_VIDEO_FAST_NODES])],parts=await Promise.allSettled(types.map(t=>this.fetch('/object_info/'+t)));const available=parts.filter(p=>p.status==='fulfilled').map(p=>p.value);if(!available.length)throw new Error('ComfyUI did not return model information.');this.modelInfo=Object.assign({},...available);this.selectAvailability();}
    catch(e){this.modelError='Could not check installed models. Open generation settings and refresh installed models.';this.message(e.message);}finally{this.loading=false;this.render();}
  }
  open(){this.closed=false;if(this.sharedMode&&!this.busy())void this.checkSharedConnection();if(this.creditMode&&!this.busy())void this.checkCreditSession();this.modelDownloads?.resume();this.hdrOutput.resume();attachWorkspaceSamplePreview(this);if(!this.availability)this.loadModels();if(this.job||this.pendingSubmission)this.startPolling();}
  removeFrame(slot){
    if(this.busy())return;
    delete this.assets[slot];this.pasteTarget=slot;this.applyResolutionChoice();this.selectAvailability();this.save();this.render();
    this.$('result').pause();this.$('result').hidden=true;this.preview();
    this.page.querySelector(`[data-frame="${slot}"]`).focus({preventScroll:true});
  }
  async upload(slot,file){
    if(this.busy())return;
    const exr=slot!=='audio'&&/\.exr$/i.test(file.name);
    if(exr&&this.$('engine').value!=='ltx'){this.message('Select LTX 2.5 to use EXR endpoint images.');return;}
    if(slot!=='audio'&&!exr&&!/^image\/(png|jpeg|webp)$/.test(file.type)&&! /\.(png|jpe?g|webp)$/i.test(file.name)){this.message('Choose a PNG, JPG or WebP image, or an EXR for LTX HDR.');return;}
    if(file.size>512*1024**2){this.message('Use a file smaller than 512 MB.');return;}
    this.uploading=true;this.message('Uploading '+file.name+'…');this.render();
    try{if(exr){this.assets[slot]=await this.nativeHDR.upload(file);this.$('output').value='hlg_and_exr';this.applyResolutionChoice();this.selectAvailability();this.save();this.message('EXR loaded. The preview is SDR; native HDR uses the original EXR.');this.$('result').pause();this.$('result').hidden=true;this.preview(slot);return;}const data=new FormData();data.append('image',file);data.append('subfolder','zura_frames');data.append('overwrite','false');const response=await this.api.fetchApi('/upload/image',{method:'POST',body:data,timeoutMs:300000});if(!response.ok)throw new Error('Upload failed. Please choose the file again.');const uploaded=await response.json();this.assets[slot]={file:[uploaded.subfolder,uploaded.name].filter(Boolean).join('/'),filename:uploaded.name,subfolder:uploaded.subfolder||'',name:file.name};this.applyResolutionChoice();this.selectAvailability();this.save();this.message('');if(slot!=='audio'){this.$('result').pause();this.$('result').hidden=true;this.preview(slot);}}
    catch(e){this.message(e.message);}finally{this.uploading=false;this.render();}
  }
  async paste(event){const item=Array.from(event.clipboardData?.items||[]).find(i=>i.kind==='file'&&i.type.startsWith('image/'));if(!item)return;event.preventDefault();event.stopPropagation();const file=item.getAsFile();if(file)await this.upload(this.pasteTarget||(!this.assets.first?'first':'last'),file);}
  preview(slot='first'){
    this.attachmentPreview?.close();
    if(this.masterDownload&&this.$('result').hidden)this.masterDownload.hidden=true;
    if(!this.$('result').hidden)return;this.selectedResult=null;this.$('convert-hdr').hidden=true;this.showHDRDownloads([]);const asset=this.assets[slot]||this.assets.first||this.assets.last;
    this.$('image-slot').hidden=!asset;this.$('empty').hidden=!!asset;if(asset){let image=this.$('image-slot').querySelector('img');if(!image){image=document.createElement('img');image.alt='Selected endpoint';this.$('image-slot').append(image);}image.onload=()=>this.rememberFrameSize(asset,image.naturalWidth,image.naturalHeight);const url=view(this.api,asset,'input');if(image.getAttribute('src')!==url)image.src=url;}
    this.previewZoom?.update(asset?.file||'');
  }
  render(){
    const busy=this.busy(),c=this.config(),cap=this.recipe();let error='';try{this.build(c);}catch(e){error=e.message;}
    for(const id of ['engine','prompt','width','height','size-preset','megapixels','length','steps','seed','audio-enabled','random','swap','clear','output','fast','two-stage'])this.$(id).disabled=busy;
    this.loras.root.hidden=c.engine==='wan';this.wanHighLoras.root.hidden=c.engine!=='wan';this.wanLowLoras.root.hidden=c.engine!=='wan';for(const control of [this.loras,this.wanHighLoras,this.wanLowLoras])control.setBusy(busy);
    this.$('steps').min=cap.minSteps;this.$('steps').max=cap.maxSteps;this.$('steps').disabled=busy||cap.minSteps===cap.maxSteps;this.$('output').querySelector('option[value="sdr"]').disabled=hasHDREndpoint(c);this.$('output-control').title=hasHDREndpoint(c)?'Native HDR generation from your original EXR endpoints.':'HDR adds an LTX conversion pass after generation. The SDR take is retained.';this.$('recipe-hint').textContent=cap.hint;
    if(c.engine==='ltx'&&!hasHDREndpoint(c)){const w=c.fast||c.twoStage?Math.ceil(c.width/64)*32:c.width,h=c.fast||c.twoStage?Math.ceil(c.height/64)*32:c.height;this.$('recipe-hint').textContent+=` · Samples at ${w} × ${h}${c.fast?' then upscales without refinement':c.twoStage?' then upscales and refines':''}.`;}
    this.$('audio-enabled').closest('label').hidden=!cap.supportsAudioReference;this.$('output-control').hidden=c.engine!=='ltx';this.$('fast-control').hidden=c.engine!=='ltx'||hasHDREndpoint(c);this.$('two-stage-control').hidden=c.engine!=='ltx'||hasHDREndpoint(c);
    for(const slot of ['first','last']){this.$(slot).accept=c.engine==='ltx'&&this.nativeHDR.info?.enabled?'image/png,image/jpeg,image/webp,.exr':'image/png,image/jpeg,image/webp';const button=this.page.querySelector(`[data-frame="${slot}"]`),asset=this.assets[slot],remove=this.$('remove-'+slot);button.disabled=busy&&!asset;remove.disabled=busy;remove.hidden=!asset;let image=button.querySelector('img');if(asset){if(!image){image=document.createElement('img');image.alt='';button.prepend(image);}image.onload=()=>this.rememberFrameSize(asset,image.naturalWidth,image.naturalHeight);const url=view(this.api,asset,'input');if(image.getAttribute('src')!==url)image.src=url;button.title=`${slot==='first'?'First':'Last'} frame · ${asset.name||asset.filename}`;}else {image?.remove();button.title=`Choose ${slot} frame`;}button.classList.toggle('has-media',!!asset);}
    this.$('audio-slot').hidden=!cap.supportsAudioReference||(!c.audioEnabled&&!this.assets.audio);this.$('audio-file-button').disabled=busy&&!this.assets.audio;this.$('remove-audio').hidden=!this.assets.audio;this.$('remove-audio').disabled=busy;this.$('audio-file-button').querySelector('span').textContent=this.assets.audio?.name||'Add audio reference';
    this.$('swap').hidden=!this.assets.first||!this.assets.last;
    this.page.querySelector('[data-frame="last"] span').textContent=this.assets.last?'Last frame':'Last frame (optional)';
    this.$('megapixels').max=megapixelMaximum(this.sizingCap());this.$('megapixels').updateReadout?.();
    this.$('custom-size').hidden=c.sizePreset!=='custom';
    this.$('megapixels-setting').hidden=c.sizePreset==='custom'||c.sizePreset==='source'&&this.sourceSize;
    const source=this.assets.first,sourceKnown=!!(source?.width&&source?.height),sourceMode=c.sizePreset==='source',ow=c.outputWidth||c.width,oh=c.outputHeight||c.height;
    for(const value of ['source','source_size'])this.$('size-preset').querySelector('option[value="'+value+'"]').disabled=!source;
    this.$('megapixels').disabled=busy||sourceMode&&!sourceKnown;
    this.$('size-hint').textContent=sourceMode?(sourceKnown?`First frame · ${source.width} × ${source.height} px`:'Add a first frame to read its dimensions.'):c.sizePreset==='custom'?`Dimensions snap to ${cap.dimensionStep} pixels (${cap.minDimension||256}–${cap.maxDimension||1536} per side).`:'';
    this.$('size-hint').hidden=!this.$('size-hint').textContent;
    this.$('fit-hint').textContent=sourceMode?'The last frame is centre-cropped to match the first.':'Frames are centre-cropped to fill the output.';
    this.$('fit-hint').hidden=sourceMode?!this.assets.last:!source;
    this.$('generate').disabled=busy||!this.availability?.ready||!!error;this.$('generate').textContent=busy?'Generating…':'Generate video';this.$('progress').hidden=!this.job&&!this.pendingSubmission&&!this.submitting&&!this.hdrOutput.busy;this.$('cancel').disabled=(!this.job&&!this.hdrOutput.busy)||!!(this.job?.cancelPending&&!this.job.cancelRetryAvailable);this.$('cancel').textContent=this.job?.cancelRetryAvailable?'Retry cancellation':'Cancel run';if(this.job?.cancelPending){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else if(this.pendingSubmission){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Checking your run';this.$('progress-detail').textContent='Reconnecting without submitting again…';}
    this.$('size-label').textContent=sourceMode&&!sourceKnown?'Resolution':`${ow} × ${oh}`;
    this.$('canvas-note').hidden=sourceMode&&!sourceKnown;
    this.$('canvas-note').textContent=`${ow} × ${oh} · ${(ow*oh/1e6).toFixed(2)} MP`+(ow!==c.width||oh!==c.height?` · Processes at ${c.width} × ${c.height}, then restores the output size.`:'')+(c.engine==='ltx'&&(c.fast||c.twoStage)?` · Samples at ${Math.ceil(c.width/64)*32} × ${Math.ceil(c.height/64)*32}, then ${c.twoStage?'upscales and refines':'upscales without refinement'}.`:'');
    this.$('setup').textContent=this.availability?.ready?'All required models and nodes are installed.':this.availability?'Missing: '+this.availability.missing.join(', '):'Open this workflow to check installed models.';
    const setup=this.loading?`Checking installed ${cap.label} models…`:this.modelError||(!this.availability?`Open this workflow to check installed ${cap.label} models.`:!this.availability.ready?`${cap.label} setup is incomplete. Open generation settings to see missing models.`:'');
    this.$('note').textContent=error||setup||this.dimensionNotice||`${c.frames} frames at ${cap.fps} fps · ${c.last?.file?'First + last frame':'First frame only'} · ${c.audioEnabled?'Follows your audio reference':cap.generatesAudio?`${cap.label} generates audio`:'Silent video'}`;
    const longClip=c.frames/cap.fps>5;
    if(!error&&!setup&&!this.dimensionNotice&&longClip)this.$('note').textContent=`${(c.frames/cap.fps).toFixed(2)}s · ${c.frames} frames at ${cap.fps} fps. Longer clips use more memory; try 0.25 MP first on a 16 GB GPU.`;
    if(!error&&!setup&&c.hdrOutput!=='sdr'){this.$('note').textContent+=hasHDREndpoint(c)?' \u00b7 Native HDR: two passes with an SDR viewing preview.':' · HDR adds a conversion pass; SDR is retained. Longer HDR delivery is a preview.';}this.$('note').hidden=!error&&!setup&&!this.dimensionNotice&&!longClip&&c.hdrOutput==='sdr';
    renderFrameCredits(this,c,busy);
    this.h3Quality.hidden=cap.id!=='h3'||this.sharedMode||this.creditMode;
    this.qualityPopup.sync(this.h3Steps,this.h3Quality.hidden);
    this.h3Quality.disabled=busy||!!this.reviewing;
    if(cap.id==='h3'){
      this.$('steps').closest('label').hidden=!this.sharedMode;
      this.$('steps').min=4;
      this.h3Quality.value=this.h3Steps;
      this.$('recipe-hint').textContent=this.sharedMode?'FL2VA · Shared Turbo':this.creditMode?'':cap.hint;
    }
    const toDirector=this.$('shared-director');
    toDirector.hidden=this.sharedMode||!canOpenSharedDirector(this,c);
    toDirector.disabled=busy||!!this.reviewing;
    this.owner.sharedSetup?.sync();
  }
  renderHistory(){this.$('takes').innerHTML=this.items.map((item,i)=>`<button type="button" data-take="${i}">${escape(item.config.prompt.slice(0,60))} · ${item.config.sharedCloud?'Shared cloud · ':item.config.comfyCredits?'Cloud · '+escape(item.config.cloudResolution)+' · ':''}${escape(takeTiming(item.file,item.config))}</button>`).join('');this.$('takes').onclick=e=>{const button=e.target.closest('[data-take]');if(button)this.showResult(this.items[Number(button.dataset.take)].file);};if(this.items[0])this.showResult(this.items[0].file);}
  showResult(file){this.attachmentPreview?.close();this.selectedResult=file;const take=this.items.find(item=>item.file===file||item.file?.filename===file?.filename&&item.file?.subfolder===file?.subfolder&&item.file?.type===file?.type);const convert=this.$('convert-hdr');if(convert)convert.hidden=!!take?.hdrFiles||take?.config?.engine!=='ltx'||typeof this.owner.openHDR!=='function';this.showHDRDownloads?.(take?.hdrFiles||[]);this.nativeSamplePreview?.clear();this.$('empty').hidden=true;this.$('image-slot').hidden=true;this.$('result').hidden=false;this.$('result').src=view(this.api,playbackFile(file));this.previewZoom?.update(this.$('result').src);this.$('history').open=false;
    if(!this.masterDownload){this.masterDownload=this.page.ownerDocument.createElement('a');this.masterDownload.className='zc-tool';this.masterDownload.textContent='Download master';this.page.querySelector('.zf-heading').append(this.masterDownload);}
    const timing=this.$('delivered');
    if(timing){
      timing.textContent=take?.config?.comfyCredits||take?.config?.sharedCloud?takeTiming(file,take.config):'';
      timing.hidden=!timing.textContent;
    }
    this.masterDownload.hidden=!!take?.hdrFiles;this.masterDownload.href=view(this.api,file);this.masterDownload.download=file.filename;
  }
  elapsed(step,max){const elapsed=Math.floor((Date.now()-this.job.started)/1000);const sampleElapsed=this.sampleStarted?(Date.now()-this.sampleStarted)/1000:0;if(!this.sampleStarted&&step)this.sampleStarted=Date.now();return step>1&&sampleElapsed>0?`About ${Math.ceil(sampleElapsed/(step-1)*(max-step))}s left in sampling · ${elapsed}s elapsed`:`${elapsed}s elapsed`;}
  async generate(){if(this.creditMode)return submitFrameCredits(this);if(this.$('size-preset').value==='custom'&&['width','height'].some(k=>this.$(k).commitDimension?.()===false)){this.message('Enter a whole number for width and height.');return;}
    if(this.sharedMode)return submitSharedFrames(this);
    if(this.busy()||this.reviewing)return;this.submitting=true;const attempt={};this.submitAttempt=attempt;this.message('');this.render();
    try{if(!this.availability?.ready)throw new Error(`Install the required ${this.recipe().label} models and refresh.`);const config=this.config();if(!hasHDREndpoint(config))await this.hdrOutput.preflight(config);if(config.random)config.seed=crypto.getRandomValues(new Uint32Array(1))[0];const graph=await this.buildGraph(config),previewMethod=await nativePreviewMethod(this.api,config.engine);await submitOwnedGraph(this,graph,config,previewMethod,{zura_first_last:true});}
    catch(e){this.message(e.message);}finally{if(this.submitAttempt===attempt){this.submitting=false;this.submitAttempt=null;this.render();}}
  }
  showHDRDownloads(files){
    const host=this.$('hdr-downloads');host.replaceChildren();host.hidden=!files.length;
    for(const file of files){const link=document.createElement('a');link.className='zc-tool';link.href=view(this.api,file);link.download=file.filename;link.textContent=file.filename.endsWith('.zip')?'Download EXRs':'Download HDR video';host.append(link);}
  }
  hdrUpdate(job){
    const same=job.active_prompt_id&&job.active_prompt_id===this.hdrPrompt&&job.state===this.hdrState;
    this.hdrPrompt=job.active_prompt_id||null;this.hdrState=job.state;
    this.render();
    if(['complete','failed','cancelled','unknown'].includes(job.state)){
      this.message(job.state==='complete'?'HDR delivery complete. The on-screen preview is SDR; download the HDR master or EXRs.':job.error||'HDR conversion cancelled. Your SDR take is retained.');return;
    }
    if(same&&this.hdrNode)return;
    this.hdrNode=null;this.$('bar').removeAttribute('value');
    const section=Number.isInteger(job.total)&&job.total>0?` · section ${Math.min(job.completed+1,job.total)} of ${job.total}`:'';
    this.$('progress-title').textContent=job.state==='reconnecting'?'Reconnecting to HDR delivery':job.state==='cancelling'?'Cancelling HDR delivery':job.state==='cancel-error'?'Cancellation failed · try again':job.state==='exporting'?'Saving HDR video and EXRs':'Converting to HDR'+section;
    this.$('progress-detail').textContent=job.error||'Additional LTX pass · the original SDR take is retained.';
  }
  hdrProgress(data){
    if(data?.prompt_id!==this.hdrOutput.activePrompt)return;
    if(data.node)this.hdrNode=data.node;
    const sampling=['sample1','sample2','hdr_sample'].includes(this.hdrNode);
    const label=this.hdrNode?.includes('decode')?'Decoding HDR video':this.hdrNode?.includes('save')?'Saving HDR delivery':'Converting to HDR';
    this.$('progress-title').textContent=label;
    if(Number.isFinite(data.value)&&data.max>0){this.$('bar').value=100*data.value/data.max;this.$('progress-detail').textContent=`${sampling?'Step':'Progress'} ${data.value} of ${data.max} · HDR conversion pass`;}
    else this.$('bar').removeAttribute('value');
  }
  startPolling(){if(this.timer)return;this.timer=setInterval(()=>this.poll(),1500);this.poll();}
  async poll(){
    if(isSharedFrameJob(this.job))return pollSharedFrames(this);
    if(this.pendingSubmission?.config?.comfyCredits&&!this.job)return recoverFrameCredits(this);
    if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);
    if(!this.job||this.polling)return;const job=this.job;this.polling=true;
    try{const history=await this.fetch('/history/'+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;if(this.connectionLost){this.message('');this.connectionLost=false;}
      if(entry?.status?.completed||entry?.status?.status_str==='error'){
        const native=hasHDREndpoint(job.config),failed=entry.status.status_str==='error',output=native?entry.outputs?.save_preview:entry.outputs?.save;
        this.receiptMissing=false;
        const files=failed?[]:job.config.comfyCredits?[...(output?.images||[]),...(output?.videos||[]),...(output?.gifs||[]),...(output?.files||[])].filter(f=>f?.filename):output?.images||[],hdrFiles=native?[...(entry.outputs?.zura_hdr_save_video?.images||[]),...(entry.outputs?.zura_hdr_archive?.files||[])]:[];for(const file of files)this.items.unshift({file,config:job.config,...(native?{hdrFiles,nativeHDR:true}:{})});this.items=this.items.slice(0,12);this.job=null;this.nativeSamplePreview?.clear();this.stopPolling();this.save();if(files.length)this.renderHistory();this.render();if(!files.length)this.message(entry.status.messages?.find(m=>m[0]==='execution_error')?.[1]?.exception_message||(job.cancelPending?'Run cancelled. Your previous takes are safe.':'Generation stopped. Your previous takes are safe.'));else if(native)this.message('Native HDR generation complete. The on-screen preview is SDR; download the HDR master or EXRs.');else if(job.cancelPending)this.message('Video finished before cancellation. Your take is saved.');else if(job.config.engine==='ltx'&&job.config.hdrOutput&&job.config.hdrOutput!=='sdr')await this.hdrOutput.start({file:files[0],config:job.config});
      }else{const queue=await this.fetch('/queue');if(this.job!==job)return;const running=queue.queue_running.some(r=>r[1]===job.id),pending=queue.queue_pending.some(r=>r[1]===job.id);if(!running&&!pending){const again=await this.fetch('/history/'+encodeURIComponent(job.id));if(this.job!==job)return;if(again[job.id])return;
        if(job.config?.comfyCredits&&!job.cancelPending){
          this.receiptMissing=true;this.$('receipt').hidden=false;
          this.message('Cloud receipt unavailable. Check Comfy history before starting another paid shot.');return;
        }
        this.receiptMissing=false;this.job=null;this.nativeSamplePreview?.clear();this.stopPolling();this.save();this.message(job.cancelPending?'Run cancelled. Your previous takes are safe.':'This run is no longer in ComfyUI’s queue. It has not been resubmitted.');this.render();}else if(job.cancelPending){this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else if(running){
        if(this.$('progress-title').textContent==='Queued')this.$('progress-title').textContent='Rendering video';
        this.$('progress-detail').textContent=this.elapsed();
      }else this.$('progress-detail').textContent=queue.queue_running.length?'Waiting for the current ComfyUI render to finish.':'Waiting for ComfyUI to start this render.';}
    }catch{this.connectionLost=true;this.message('Connection interrupted. Reconnecting to your saved run…');}finally{this.polling=false;}
  }
  async cancel(){if(isSharedFrameJob(this.job))return cancelSharedFrames(this);if(this.job?.config?.comfyCredits&&!globalThis.confirm('Cancel the queued task? An active cloud render may continue and use credits.'))return;if(this.hdrOutput?.busy){await this.hdrOutput.cancel();return;}await cancelOwnedJob(this);}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  close(){this.closed=true;this.frameCreditToken=null;this.sharedCheck=null;this.save();this.stopPolling();this.hdrOutput?.close();this.previewZoom?.stopDraw();this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.modelDownloads?.close();}
  async graph(){
    if(this.sharedMode||isSharedFrameJob(this.job)){
      const {graph}=sharedFramePlan(isSharedFrameJob(this.job)?this.job.config:this.config());
      return openStudioGraph(this.studio,graph,'First and last frame · Shared cloud source','first_last',{exact:true});
    }
    if(this.creditMode){
      const plan=frameCreditPlan(this.creditConfig(),this.creditNodes);
      if(!globalThis.confirm('Open this paid cloud workflow? Running it in ComfyUI sends your prompt and frames and uses credits.'))return;
      return openStudioGraph(this.studio,plan.graph,'First and last frame · Comfy Credits','first_last');
    }
    await openStudioGraph(this.studio,await this.buildGraph(this.config()),'First and last frame · Current settings','first_last');}
}
