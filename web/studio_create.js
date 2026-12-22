import {SharedImage,isSharedImageJob} from './studio_shared_images.js';
import {chooseImageModel,imagePackId} from './studio_provider_setup.js';
import {AttachmentPreview,attachmentFileURL,closeAttachmentPreview} from "./studio_composer_patterns.js";
import {inspectStudioGraph,openStudioGraph,imageGraphScope} from './studio_graph_view.js';
import {PaintVFXWorkspace} from './studio_paint_vfx.js';
import {StudioWorkflowProgress} from './studio_workflow_progress.js';
import {StudioImageLayers} from './studio_image_layers.js';
import {aeIntermediateImage} from './studio_image_handoff_contract.js';
import {PlateWorkspace} from './studio_plate.js';
import {HDRIBuilder,environmentSize} from './studio_hdri.js';
import {workspaceStorage,preferredStudioWorkspace,rememberStudioWorkspace} from './studio_storage.js';
import {installRelightEngines} from './studio_relight.js';
import {ImageEditInputs} from './studio_image_edit_inputs.js';
import {ImageEditArea} from './studio_image_area.js';
import {IMAGE_AREA_NODE_TYPES,smartCropCapabilities} from './studio_image_area_graph.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {ModelAccess,importModelFile} from './studio_model_access.js';
import {resolutionSize,editableDimension} from './studio_resolution.js';
import {IMAGE_MODELS,IMAGE_SIZES,buildImageGraph,imageSetupTypes,imageAvailability,activeImageReferenceNodes,imageDimensions,imageResolutionPlan} from "./image_recipes.js";
import {modelRasterOptions} from './source_model_resolution.js';
import {isStudioOpenAI,OPENAI_QUALITIES,studioOpenAIBackgroundField,studioAPIChoice} from './studio_openai.js';
import {VideoComposer,composerIcons} from "./studio_composer.js";
import {FrameVideoWorkspace} from "./studio_frames.js";
import {DirectorWorkspace} from './studio_director.js';
import {ReferenceVideoWorkspace} from "./studio_references.js";
import {getPaintoutWorkspace,getWatermarkWorkspace} from "./paintout_studio/paintout_shared.js";
import {installThumbnailPreviews} from './studio_composer_patterns.js';
import {installPopoverDismissal} from "./studio_popovers.js";
import {PreviewZoom} from "./studio_preview_zoom.js";
import {OutpaintWorkspace} from "./studio_outpaint.js";
import {PanoramaCameraWorkspace} from './studio_panorama.js';
import {SwitchXWorkspace} from './studio_switch_x.js';
import {RippleWorkspace} from './studio_ripple.js';
import {AlphaWorkspace} from './studio_alpha.js';
import {InterpolationWorkspace} from './studio_interpolation.js';
import {FaceFixWorkspace} from './studio_face_fix.js';
import {ExtractPassesWorkspace} from './studio_passes.js';
import {UpscaleWorkspace,ExtendLengthWorkspace} from './studio_upscale.js';
import {installRippleJobs} from './studio_ripple_jobs.js';
import {RippleImageHandoff} from './studio_ripple_image.js';
import {groupMissingNodes} from './studio_node_setup.js';
import {preferredHDRFile} from './studio_native_hdr_performance.js';
import {mountStudioSetup} from './studio_setup.js';
import {installImageProgress} from './studio_image_progress.js';
import {cancelOwnedJob,submitOwnedGraph,recoverOwnedSubmission} from './studio_owned_jobs.js';
import {BrowserImageConnection} from './studio_browser_images.js';
import {StudioOutputSettings} from './studio_output_settings.js';
import {ImageResultComparison} from './studio_image_compare.js';
import {StemWorkspace} from './studio_audio_stems.js';
import {partnerSwitcher} from './studio_partner_workspace.js';
import {SwitchLightCloud} from './studio_switchlight_shared.js';
const referenceDimensions=async blob=>{const bitmap=await createImageBitmap(blob);try{return {width:bitmap.width,height:bitmap.height};}finally{bitmap.close();}};

const escape=value=>String(value??"").replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const arrow=()=>'<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-6-6 6 6-6 6"/></svg>';
const closeIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="m5 5 10 10M15 5 5 15"/></svg>';
const previousIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 10H4m5-5-5 5 5 5"/></svg>';
const plusIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M10 4v12M4 10h12"/></svg>';
// Keep this check in step with image_layers._open_canvas. The server still verifies
// the actual file, alpha, source hash, mask and delivery before submission.
function layerSizeIssue(config,output){
  const base=config.image_layer_base;
  if(!base||!output||!base.width||!base.height)return '';
  const max=16*1024*1024;
  if(base.width*base.height>max)return 'Layers need a source within 16 MP. Choose a smaller source image.';
  if(output.width*output.height>max)return 'Choose an output within 16 MP for this layered edit.';
  if(Math.abs((output.width/output.height)/(base.width/base.height)-1)>.01)
    return 'Keep the source aspect ratio for layers. Choose Original resolution or adjust the dimensions.';
  return '';
}

function renderRasterRows(readout,rows){
  if(!readout)return;
  const doc=readout.ownerDocument;
  readout.hidden=!rows.length;
  readout.replaceChildren(...rows.flatMap(([label,value])=>{
    const dt=doc.createElement('dt'),dd=doc.createElement('dd');
    dt.textContent=label+' ';dd.textContent=value;
    return [dt,dd];
  }));
}

const KEY="zura-image-workspace-v1";
const read=storage=>{try{return JSON.parse(storage.getItem(KEY))||{};}catch{return {};}};
const view=file=>"/view?"+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||"",type:"output"});

/** Independent image workspace; video recipes and their saved state stay intact. */
export class CreativeWorkspace {
  constructor(studio,api,app){this.storage=workspaceStorage(studio);
    this.studio=studio;this.api=api;this.app=app;this.root=studio.container;
    const classic=studio.host?.kind==='comfy'&&!studio.aeSession;
    installThumbnailPreviews(this.root);
    this.disposePopovers=installPopoverDismissal(this.root);
    const saved=read(this.storage);this.selectedImage=Number.isInteger(saved.selectedImage)?saved.selectedImage:0;this.items=Array.isArray(saved.items)?saved.items.slice(0,30):[];
    this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;this.draft=saved.draft||{};this.models=[];this.submitting=false;this.uploading=false;this.references=Array.isArray(this.draft.references)?this.draft.references:[];
    if(this.job?.cancelPending)this.job.cancelRetryAvailable=true;
    this.editMainMissing=!!this.draft.editMainMissing;this.autoCanvasSuppressed=!!this.draft.autoCanvasSuppressed;
    this.imageLoras=Array.isArray(this.draft.loras)?this.draft.loras.map(l=>({...l})):[];this.imageLoraCatalog=[];
    const nav=document.createElement("nav");nav.className="zc-nav";nav.setAttribute("aria-label","Workspace");
    nav.innerHTML='<button type="button" data-space="home" hidden>Home</button><button type="button" data-space="image">Image</button><button type="button" data-space="video">Video</button><button type="button" id="zc-open-hdr" hidden>Convert to HDR</button>';
    this.root.querySelector(".gs-top").insertBefore(nav,this.root.querySelector(".gs-top-actions"));
    this.root.querySelector(".gs-brand>span").textContent="";
    const theme=document.createElement("button");theme.id="zc-theme";theme.type="button";theme.className="zc-theme-toggle";
    this.root.querySelector(".gs-top-actions").prepend(theme);
    this.outputSettings=new StudioOutputSettings(this.root,api,this);
    // Reuse the existing downloader, including its running-download ownership.
    const modelDownloads=studio.$('model-downloads');
    if(modelDownloads?.querySelector('summary')){modelDownloads.classList.add('zc-tool-popup','zc-global-models');modelDownloads.querySelector('summary').textContent='Models';modelDownloads.querySelector('.gs-advanced-body')?.classList.add('zc-tool-panel');this.root.querySelector('.gs-top-actions').prepend(modelDownloads);}
    let savedTheme;try{savedTheme=this.storage.getItem("zura-studio-theme");}catch{}
    this.setTheme(savedTheme==="light"?"light":"dark",false);
    theme.onclick=()=>this.setTheme(this.root.dataset.theme==="light"?"dark":"light");
    const home=document.createElement("section");home.className="zc-home";
    home.innerHTML=`<div class="zc-welcome"><h1>What would you like to make?</h1><p>Choose a workspace, then open Setup to see what can run on this computer.</p><div class="zc-choices"><button type="button" data-space="image"><span class="zc-choice-copy"><strong>Image</strong><small>Create with a prompt and reference images</small></span><span class="zc-choice-arrow">${arrow()}</span></button><button type="button" data-space="video"><span class="zc-choice-copy"><strong>Video</strong><small>Transform footage or finish a viewport render</small></span><span class="zc-choice-arrow">${arrow()}</span></button></div><p class="zc-private">Nothing downloads until you confirm.</p></div>`;
    this.root.append(home);
    if(classic){
      nav.querySelector('[data-space=home]').hidden=false;
      const audioTab=document.createElement('button');audioTab.type='button';audioTab.dataset.space='audio';audioTab.textContent='Audio';
      nav.insertBefore(audioTab,nav.querySelector('#zc-open-hdr'));
      const audioCard=document.createElement('button');audioCard.type='button';audioCard.dataset.space='audio';
      audioCard.innerHTML=`<span class="zc-choice-copy"><strong>Audio</strong><small>Separate vocals and instrumental</small></span><span class="zc-choice-arrow">${arrow()}</span>`;
      home.querySelector('.zc-choices').append(audioCard);
    }
    const page=document.createElement("section");page.className="zc-image-page";
    page.innerHTML=`<aside class="zc-image-settings"><button id="zc-settings-close" class="zc-mobile-tools" type="button">Done</button><h2>Image settings</h2><label for="zc-model">Model</label><select id="zc-model" disabled><option>Checking installed models…</option></select><p id="zc-model-hint" class="zc-hint"></p><label class="zc-shapes zc-resolution-field"><input type="hidden" id="zc-shape" value="auto"/><span>Size</span><select id="zc-image-shape"><option value="auto">Auto</option><option value="source">Match source ratio</option><option value="widescreen">Widescreen · 16:9</option><option value="tall">Portrait · 9:16</option><option value="square">Square · 1:1</option><option value="standard">Landscape · 4:3</option><option value="vertical">Portrait · 3:4</option><option value="landscape">Landscape · 3:2</option><option value="portrait">Portrait · 2:3</option><option value="custom">Custom dimensions</option></select></label><div class="zc-dimensions"><label for="zc-width">Width (px)<input id="zc-width" type="number" min="256" max="8192" step="16" value="1024"/></label><button id="zc-swap-size" type="button" aria-label="Swap width and height">Swap</button><label for="zc-height">Height (px)<input id="zc-height" type="number" min="256" max="8192" step="16" value="1024"/></label></div><p id="zc-size" class="zc-hint" aria-live="polite"></p><details class="zc-advanced"><summary>More control</summary><label for="zc-seed">Seed</label><input id="zc-seed" type="number" min="0" step="1" value="42"/><label class="zc-check"><input id="zc-random" type="checkbox" checked/> New variation each time</label></details><details class="zc-advanced"><summary>Models & setup</summary><div id="zc-setup"></div><button type="button" id="zc-refresh">Refresh models</button><p class="zc-hint">Start around 1 MP on a 16 GB GPU. Preview models are available for testing; larger images and extra references need more memory.</p></details><p class="zc-local">Local generation · No API credits</p></aside><main class="zc-image-main"><div class="zc-image-scroll"><div class="zc-image-heading"><div><h2>Images</h2></div><div class="zc-image-tools"><button type="button" id="zc-settings-toggle" class="zc-mobile-tools" aria-expanded="false">Settings</button><button type="button" id="zc-new">New prompt</button><button type="button" id="zc-clear-history">Clear history</button><button type="button" id="zc-undo-history" hidden>Undo clear</button></div></div><div id="zc-gallery" class="zc-gallery"></div><div id="zc-image-empty" class="zc-image-empty"><svg class="zc-empty-symbol" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="7" y="7" width="34" height="34" rx="6"/><circle cx="18" cy="18" r="3"/><path d="m8 33 10-9 8 7 7-5 8 7"/></svg><h3>Create your first image</h3><p>Add references below, or start with a prompt.</p><div class="zc-suggestions"><button type="button" data-suggestion="A cinematic photograph of a quiet coastal house at blue hour, warm light through the windows, soft mist, natural materials">A cinematic scene</button><button type="button" data-suggestion="Studio product photograph of a sculptural ceramic vase, pale lavender background, soft directional lighting, precise material detail">A product shot</button><button type="button" data-suggestion="An illustrated character sheet of an adventurous botanist wearing a moss green coat, expressive face, warm hand-painted textures, neutral background">A character idea</button></div></div></div><form class="zc-image-composer"><div id="zc-progress" class="zc-progress" hidden><div><strong id="zc-progress-title">Queued</strong><button id="zc-cancel" type="button">Cancel</button></div><progress id="zc-bar" max="100" aria-label="Image generation progress"></progress><small id="zc-progress-detail">Waiting for ComfyUI</small></div><p id="zc-message" role="status" aria-live="polite" hidden></p><section class="zc-references" id="zc-reference-drop" aria-label="Reference images"><div id="zc-reference-list" class="zc-reference-list"></div><div class="zc-reference-toolbar"><button id="zc-add-references" type="button">${plusIcon()} Add reference images</button><button id="zc-clear-references" type="button" hidden>Remove all</button><span id="zc-reference-hint"></span></div><input id="zc-reference-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden/></section><label for="zc-prompt">Your prompt</label><textarea id="zc-prompt" rows="3" placeholder="Describe the image you have in mind…" required maxlength="12000"></textarea><div class="zc-composer-bottom"><span id="zc-recipe-label">Local image generation</span><button id="zc-generate" type="submit" class="gs-primary" disabled>Generate image ${arrow()}</button></div></form></main>`;
    this.root.append(page);
    const actionHint=document.createElement('p');actionHint.id='zc-image-action-hint';actionHint.className='zc-hint';actionHint.hidden=true;
    this.$('generate').closest('.zc-composer-bottom').after(actionHint);
    this.$('generate').setAttribute('aria-describedby',actionHint.id);
    this.editInputs=new ImageEditInputs(this);
    const compareButton=document.createElement('button');compareButton.type='button';compareButton.id='zc-compare-image';compareButton.textContent='Compare';
    page.querySelector('.zc-image-tools').prepend(compareButton);
    const compareHost=document.createElement('section');compareHost.id='zc-image-comparison';compareHost.className='gs-comparison zc-image-comparison';compareHost.hidden=true;
    this.$('gallery').after(compareHost);
    this.imageComparison=new ImageResultComparison(compareHost,compareButton,this.$('gallery'),api);
    this.imageComparison.readView=()=>{
      const viewer=this.imageArea?.viewer;
      if(viewer?.root?.getClientRects().length)return {scale:viewer.zoom,...viewer.pan,width:viewer.cssWidth,height:viewer.cssHeight};
      const preview=this.editInputs?.showSource?this.editInputs.sourceZoom:this.imageZoom;
      return preview?.comparisonView();
    };
    this.imageComparison.onToggle=active=>{
      if(active){this.compareFromSource=this.editInputs.showSource;this.editInputs.showSource=false;}
      else this.editInputs.showSource=!!this.compareFromSource;
      this.editInputs.sync();
    };
    const browserConnection=document.createElement('div');
    this.$('reference-drop').after(browserConnection);
    this.browserConnection=new BrowserImageConnection(this,browserConnection);
    const imageLoraSettings=document.createElement('details');imageLoraSettings.className='zc-advanced zc-image-loras';imageLoraSettings.id='zc-image-lora-settings';
    imageLoraSettings.innerHTML='<summary>Image LoRAs</summary><p class="zc-hint">Optional model-only adapters for this image. Video has separate settings.</p><label for="zc-image-lora-picker">Installed LoRA</label><select id="zc-image-lora-picker"><option value="">Open to load installed LoRAs</option></select><button type="button" id="zc-image-lora-add">Add LoRA</button><div id="zc-image-lora-list"></div><p id="zc-image-lora-message" class="zc-hint" role="status"></p>';
    page.querySelector('.zc-image-settings .zc-advanced').before(imageLoraSettings);
    imageLoraSettings.addEventListener('toggle',()=>{if(imageLoraSettings.open)this.loadImageLoras();});
    this.$('image-lora-add').onclick=()=>{const name=this.$('image-lora-picker').value;if(this.job||this.pendingSubmission||this.submitting||!name||this.imageLoras.length>=4||this.imageLoras.some(item=>item.name===name))return;this.imageLoras.push({name,strength:1,confirm_unknown:false});this.save();this.renderImageLoras();};
    this.$('image-lora-list').addEventListener('click',event=>{if(this.job||this.pendingSubmission||this.submitting)return;const button=event.target.closest('[data-image-lora-remove]');if(!button)return;this.imageLoras.splice(Number(button.dataset.imageLoraRemove),1);this.save();this.renderImageLoras();});
    this.$('image-lora-list').addEventListener('change',event=>{if(this.job||this.pendingSubmission||this.submitting)return;const input=event.target,index=Number(input.dataset.imageLoraIndex),item=this.imageLoras[index];if(!item)return;if(input.dataset.imageLoraField==='strength')item.strength=Number(input.value);if(input.dataset.imageLoraField==='confirm')item.confirm_unknown=!!input.checked;this.save();this.renderImageLoras();});
    // One action, alongside the prompt, in both workspaces. Existing IDs and
    // handlers remain the source of truth for every approved video route.
    const composer=this.root.querySelector(".gs-composer");
    const timing=document.createElement("details");timing.className="zc-video-timing";
    timing.innerHTML=`<summary>${composerIcons.trim}<span>Trim footage</span></summary><div></div>`;
    timing.querySelector("div").append(studio.$("trim-controls"),studio.$("trimmer"),studio.$("trim-precision"));
    composer.append(this.root.querySelector(".gs-action-area"));
    const settings=document.createElement("details");settings.className="zc-video-settings";
    settings.innerHTML='<summary>Generation settings <span>Model, quality & audio</span></summary>';
    settings.append(this.root.querySelector(".gs-settings"));
    this.root.querySelector(".gs-controls").append(settings);
    this.buildVideoInspector(settings);
    const history=document.createElement("wa-dropdown");history.id="zc-history-menu";history.setAttribute("placement","bottom-end");
    history.innerHTML='<button slot="trigger" type="button" class="zu-btn zu-btn-ghost" aria-label="Image actions">Actions <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true"><path d="m5 8 5 5 5-5" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button><wa-dropdown-item value="new">New prompt</wa-dropdown-item><wa-dropdown-item value="clear-history">Clear history</wa-dropdown-item>';
    page.querySelector(".zc-image-tools").append(history);
    history.addEventListener("wa-select",e=>{const action=e.detail?.item?.value;if(["new","clear-history"].includes(action)&&!this.$(action).disabled)this.$(action).click();});
    for(const id of ["new","clear-history"])this.$(id).classList.add("zc-menu-fallback");
    this.buildVideoCanvas(timing);
    this.videoComposer=new VideoComposer(studio,this);
    const imageModelLabel=document.createElement('label');imageModelLabel.className='zc-model-control zc-tool zc-image-model-control';
    imageModelLabel.innerHTML='<span class="zc-sr-only">Image model</span><span class="zc-image-model-name" aria-hidden="true">Checking models…</span>'+composerIcons.chevron;imageModelLabel.append(this.$('model'));
    this.imageModelName=imageModelLabel.querySelector('.zc-image-model-name');imageModelLabel.querySelector('select').setAttribute('aria-label','Image model');
    page.querySelector('.zc-composer-bottom').prepend(imageModelLabel);
    page.querySelector('.zc-image-settings>label[for="zc-model"]').remove();
    const imagePromptLabel=page.querySelector('label[for="zc-prompt"]');imagePromptLabel.className="zc-sr-only";
    const imageResolution=document.createElement('details');imageResolution.className='zc-tool-popup';
    imageResolution.innerHTML='<summary id="zc-quick-settings" aria-label="Image resolution"></summary><div class="zc-tool-panel zc-resolution-panel"><strong>Resolution</strong><label data-image-delivery-row>Output size<select id="zc-image-delivery-resolution" aria-label="Image output size"><option value="original">Original resolution</option><option value="processing">Processing resolution</option><option value="custom">Exact width and height</option></select></label><label class="zc-mp-field">Megapixels<input id="zc-image-megapixels" aria-label="Megapixels" type="range" min="0.25" max="8.5" step="0.05" value="1"/><output id="zc-image-mp-label" class="zc-resolution-readout"></output></label></div>';
    this.$('recipe-label').before(imageResolution);this.$('recipe-label').className='zc-sr-only';
    const sizePanel=imageResolution.querySelector('.zc-tool-panel');sizePanel.querySelector('strong').after(page.querySelector('.zc-shapes'));sizePanel.append(page.querySelector('.zc-dimensions'),this.$('size'));
    this.imageSourceMP=this.draft.sourceMegapixels;
    this.imageProcessingResolution=this.draft.processingResolution;
    this.imageDeliveryResolution=this.draft.deliveryResolution;
    const startCustomSize=()=>{
      if(this.imageOperation!=='edit'||this.$('shape').value==='custom')return;
      // Open exact dimensions at the output the artist was just looking at.
      // The hidden number fields can still contain a previous square preset.
      const config=this.config();
      if(config.editMainMissing||!config.references[0])return;
      try{
        const {output}=imageResolutionPlan(config);
        this.$('width').value=output.width;
        this.$('height').value=output.height;
      }catch{/* Keep the editable fields available to recover an invalid draft. */}
    };
    this.$('image-delivery-resolution').onchange=()=>{
      const next=this.$('image-delivery-resolution').value;
      if(next==='custom'){
        startCustomSize();
        this.$('shape').value='custom';
        this.imageProcessingResolution='manual';
      }
      this.imageDeliveryResolution=next;
      this.save();this.render();
    };
    this.$('image-megapixels').oninput=()=>{
      this.imageProcessingResolution='manual';
      const recipe=IMAGE_MODELS.find(m=>m.id===this.$('model').value);
      const cap=modelRasterOptions(recipe),mp=Math.min(Number(this.$('image-megapixels').value),Math.floor(cap.maxPixels/1e6/.05)*.05);
      const source=this.references[0],panorama=this.imageIntent==='hdri';
      const shape=this.$('shape'),match=source?.width&&source.height&&!panorama&&(shape.value==='source'||shape.value==='auto'&&this.imageDeliveryResolution!=='custom');
      if(match){shape.value='source';this.imageSourceMP=mp;}
      const preset=IMAGE_SIZES[shape.value];
      const ratio=panorama?2:match?source.width/source.height:shape.value==='custom'?Number(this.$('width').value)/Number(this.$('height').value):preset[0]/preset[1];
      const size=panorama?environmentSize({model:recipe?.id,shape:'custom',height:Math.round(Math.sqrt(mp*1e6/2)/cap.step)*cap.step}):resolutionSize(ratio,mp,cap);
      if(panorama)shape.value='custom';
      else if(shape.value==='auto')shape.value='square';
      this.$('width').value=size.width;this.$('height').value=size.height;this.save();this.render();
    };
    const apiQuality=document.createElement('label');apiQuality.hidden=true;
    apiQuality.innerHTML='<span>OpenAI quality</span><select id="zc-openai-quality" aria-label="OpenAI quality">'+OPENAI_QUALITIES.map(q=>'<option value="'+q+'">'+({auto:'Auto',xhigh:'Extra high',max:'Maximum'}[q]||q[0].toUpperCase()+q.slice(1))+'</option>').join('')+'</select>';
    const rasterHint=document.createElement('dl');rasterHint.dataset.precisionRaster='true';rasterHint.setAttribute('aria-live','polite');this.$('size').before(rasterHint);
    sizePanel.append(apiQuality);this.$('openai-quality').value=OPENAI_QUALITIES.includes(this.draft.openAIQuality)?this.draft.openAIQuality:studioAPIChoice('quality');
    const apiBackground=studioOpenAIBackgroundField(document);
    apiBackground.querySelector('select').id='zc-openai-background';
    sizePanel.append(apiBackground);this.$('openai-background').value=this.draft.openAIBackground||studioAPIChoice('background');
    this.$('openai-background').onchange=()=>{studioAPIChoice('background',this.$('openai-background').value);this.save();};
    this.$('openai-quality').onchange=()=>{studioAPIChoice('quality',this.$('openai-quality').value);this.save();this.render();};
    this.imageOperation=this.draft.operation==="edit"?"edit":"create";
    const imageTabs=document.createElement('details');imageTabs.className='zc-image-operation zc-task-control zc-tool-popup zc-mode-switcher';imageTabs.setAttribute('aria-label','Image task');
    imageTabs.innerHTML='<summary aria-label="Image mode" aria-haspopup="menu">'+composerIcons.image+'<span class="zc-mode-current-copy"><small>Image mode</small><span data-image-operation-label>Create image</span></span>'+composerIcons.chevron+'</summary><div class="zc-tool-panel zc-workflow-menu" role="menu" aria-label="Image modes"><button type="button" role="menuitemradio" data-image-operation="create">'+composerIcons.image+'<span class="zc-mode-copy"><strong>Create image</strong><small>Start with a prompt and optional references</small></span></button><button type="button" role="menuitemradio" data-image-operation="edit">'+composerIcons.settings+'<span class="zc-mode-copy"><strong>Edit image</strong><small>Change a source image or paint a local edit</small></span></button></div>';
    this.imageTask=imageTabs;this.videoComposer.modeHost.append(imageTabs);imageTabs.hidden=true;
    const environment=document.createElement('button');environment.type='button';environment.dataset.imageOperation='hdri';environment.setAttribute('role','menuitemradio');environment.innerHTML=composerIcons.view+'<span class="zc-mode-copy"><strong>Panorama / HDRI</strong><small>Build a 360° environment and export float lighting</small></span>';imageTabs.querySelector('.zc-workflow-menu').append(environment);
    for(const button of imageTabs.querySelectorAll('button'))button.onclick=()=>{imageTabs.open=false;if(button.dataset.imageOperation==='hdri'){if(this.studio.aeBridge&&!this.studio.aeBridge.closed){this.message('Leave the AE session to build a panorama or HDRI. This operation changes the source raster.');return;}if(this.rippleImage?.request||this.outpaintGuide?.request){this.message('Return the current frame edit to its video first.');return;}this.imageIntent='hdri';this.show('image');this.save();this.render();}else{this.imageIntent='standard';const shapes=this.root.querySelector('.zc-shapes');if(shapes)shapes.hidden=false;this.setImageOperation(button.dataset.imageOperation);}};
    const imageHistory=document.createElement('details');imageHistory.className='zc-image-takes';imageHistory.innerHTML='<summary>History</summary><div id="zc-image-history"></div>';
    page.querySelector('.zc-image-tools').prepend(imageHistory);
    imageHistory.addEventListener('click',event=>{const button=event.target.closest('[data-view-image]');if(button){this.activateImageResult(Number(button.dataset.viewImage));imageHistory.open=false;}});
    const imageStatus=document.createElement('div');imageStatus.className='zc-image-status';imageStatus.append(this.$('progress'),this.$('message'));page.querySelector('.zc-image-scroll').after(imageStatus);
    for(const button of this.root.querySelectorAll("[data-space]"))button.onclick=()=>{
      if(classic)rememberStudioWorkspace(this.storage,button.dataset.space);
      this.show(button.dataset.space);
    };
    this.root.querySelector('#zc-open-hdr').onclick=()=>this.openHDR();
    this.$("prompt").value=this.draft.prompt||"";this.$("shape").value=IMAGE_SIZES[this.draft.shape]?this.draft.shape:"auto";
    const initialSize=IMAGE_SIZES[this.$("shape").value];this.$("width").value=this.draft.width??initialSize[0];this.$("height").value=this.draft.height??initialSize[1];
    this.$("seed").value=Number.isSafeInteger(this.draft.seed)?this.draft.seed:42;
    this.$("random").checked=this.draft.random!==false;
    const prompt=this.$('prompt');
    const flushPrompt=()=>{if(this.promptSaveTimer)this.save();};
    prompt.oninput=()=>{
      const hasPrompt=!!prompt.value.trim();
      if(hasPrompt!==this.hasImagePrompt)this.render();
      clearTimeout(this.promptSaveTimer);
      this.promptSaveTimer=setTimeout(()=>this.save(),250);
      window.addEventListener('pagehide',flushPrompt,{once:true});
    };
    prompt.onchange=flushPrompt;
    this.flushImagePrompt=flushPrompt;
    this.$("model").onchange=()=>{this.save();this.render();this.renderImageLoras();};
    for(const id of ["width","height"])this.$(id).oninput=()=>{this.$('shape').value='custom';this.imageProcessingResolution='manual';this.save();this.render();};
    for(const key of ['width','height'])editableDimension(this.$(key),()=>{this.imageProcessingResolution='manual';this.$('shape').value='custom';
      if(this.imageIntent==='hdri'){
        const height=key==='width'?Math.round(Number(this.$('width').value)/2):Number(this.$('height').value);
        const size=environmentSize({model:this.$('model').value,shape:'custom',height});
        this.$('width').value=size.width;this.$('height').value=size.height;
      }
      this.imageSizeRatio=Number(this.$('width').value)/Number(this.$('height').value);
      this.save();this.render();
    },()=>({...modelRasterOptions(IMAGE_MODELS.find(m=>m.id===this.$('model').value)),step:1}));
    this.$("swap-size").onclick=()=>{this.imageProcessingResolution='manual';const w=this.$("width").value;this.$("width").value=this.$("height").value;this.$("height").value=w;this.save();this.render();};
    this.$("seed").onchange=()=>this.save();this.$("random").onchange=()=>this.save();
    this.$('image-shape').onchange=()=>{
      const next=this.$('image-shape').value;
      if(next==='custom')startCustomSize();
      this.$('shape').value=next;this.$('shape').onchange();
    };
    this.$('shape').onchange=()=>{
      const shape=this.$('shape').value;
      this.imageProcessingResolution=shape==='auto'?'auto':'manual';this.imageSizeRatio=null;
      if(shape==='source')this.imageSourceMP=Number(this.$('image-megapixels').value)||1;
      if(shape!=='custom'){
        if(this.imageDeliveryResolution==='custom')this.imageDeliveryResolution='processing';
        if(shape!=='source'){
          const [pw,ph]=IMAGE_SIZES[shape],recipe=IMAGE_MODELS.find(item=>item.id===this.$('model').value);
          const size=shape==='auto'?{width:pw,height:ph}:resolutionSize(pw/ph,Number(this.$('image-megapixels').value)||1,modelRasterOptions(recipe));
          this.$('width').value=size.width;this.$('height').value=size.height;
        }
      }else if(this.imageOperation==='edit')this.imageDeliveryResolution='custom';
      this.save();this.render();
    };
    for(const button of page.querySelectorAll("[data-suggestion]"))button.onclick=()=>{this.$("prompt").value=button.dataset.suggestion;this.save();this.render();this.$("prompt").focus({preventScroll:true});};
    page.querySelector("form").onsubmit=e=>{e.preventDefault();this.generate();};
    const toggleSettings=open=>{
      page.classList.toggle("settings-open",open);
      this.$("settings-toggle").setAttribute("aria-expanded",String(open));
      this.$("settings-toggle").textContent=open?"Hide settings":"Settings";
      page.querySelector(".zc-image-settings").hidden=!open;
      if(!open)this.$("settings-toggle").focus({preventScroll:true});
    };
    page.querySelector(".zc-image-settings").hidden=true;
    page.querySelector(".zc-image-settings").id="zc-settings-panel";
    this.$("settings-toggle").setAttribute("aria-controls","zc-settings-panel");
    page.addEventListener("keydown",e=>{if(e.key==="Escape"&&page.classList.contains("settings-open")){e.preventDefault();e.stopPropagation();toggleSettings(false);}});
    this.$("settings-toggle").onclick=()=>toggleSettings(!page.classList.contains("settings-open"));
    this.$("settings-close").onclick=()=>toggleSettings(false);
    this.$("clear-history").onclick=()=>{
      this.clearedItems=this.items;this.clearedSelection=this.items[this.selectedImage];
      this.items=[];this.selectedImage=-1;this.save();this.renderGallery();this.render();
      this.$("undo-history").hidden=!this.clearedItems.length;
    };
    this.$("undo-history").onclick=()=>{
      const selected=this.items.length?this.items[this.selectedImage]:this.clearedSelection;
      this.items=[...this.items,...(this.clearedItems||[])].slice(0,30);
      this.selectedImage=this.items.indexOf(selected);this.clearedItems=[];this.clearedSelection=null;
      this.$("undo-history").hidden=true;this.save();this.renderGallery();this.render();
    };
    this.$('reference-files').accept='image/png,image/jpeg,image/webp,.exr';
    this.$("add-references").onclick=()=>this.$("reference-files").click();
    this.$("reference-files").onchange=e=>{const files=Array.from(e.target.files||[]);e.target.value="";this.uploadReferences(files);};
    const drop=this.$("reference-drop");
    drop.ondragover=e=>{e.preventDefault();e.stopPropagation();drop.classList.add("is-dragging");};
    drop.ondragleave=()=>drop.classList.remove("is-dragging");
    drop.ondrop=e=>{e.preventDefault();e.stopPropagation();drop.classList.remove("is-dragging");this.uploadReferences(Array.from(e.dataTransfer?.files||[]));};
    this.root.onpaste=e=>this.pasteReferences(e);
    this.$("reference-list").onclick=e=>{const preview=e.target.closest("[data-preview-image]");if(preview){this.previewImageAttachment(this.references[Number(preview.dataset.previewImage)],preview);return;}if(this.job||this.pendingSubmission||this.submitting||this.uploading||this.rippleImage?.importing||this.imageLayers?.busy)return;const remove=e.target.closest("[data-remove-ref]"),move=e.target.closest("[data-move-ref]");if(!remove&&!move)return;if(remove)this.removeImageReference(Number(remove.dataset.removeRef));if(move){const i=Number(move.dataset.moveRef);[this.references[i-1],this.references[i]]=[this.references[i],this.references[i-1]];}this.save();this.render();};
    this.$("clear-references").onclick=()=>{
      this.references=[];
      if(this.imageOperation==='edit'){this.editMainMissing=true;this.clearImageResult();}
      else{this.save();this.render();}
    };
    this.$("refresh").onclick=()=>this.loadModels();this.$("cancel").onclick=()=>this.cancel();
    this.$("new").onclick=()=>{this.$("prompt").value="";this.save();this.render();this.$("prompt").focus({preventScroll:true});};
    this.$("gallery").onclick=e=>{
      const save=e.target.closest("[data-save-image]"),download=e.target.closest('[data-download-image]');if(save||download){if(this.imageLayers?.busy){this.message('Wait for the image layers to finish updating.');return;}const button=save||download,item=this.items[Number(save?.dataset.saveImage??download.dataset.downloadImage)];if(button.disabled)return;void (save?this.outputSettings.saveImageItem(item,button):this.outputSettings.downloadImageItem(item,button)).then(path=>{if(save)this.message("Saved to "+path);}).catch(error=>this.message(error.message));return;}
      if(this.job||this.pendingSubmission||this.submitting||this.uploading||this.rippleImage?.importing||this.imageLayers?.busy)return;
      const button=e.target.closest("[data-reuse]");if(!button)return;
      const item=this.items[Number(button.dataset.reuse)];
      this.setImageOperation(IMAGE_MODELS.find(m=>m.id===item.model)?.edit?'edit':'create',{useCanvas:false});
      this.editMainMissing=false;this.references=(item.references||[]).map(ref=>({...ref}));this.$("prompt").value=item.prompt;if(this.models.some(m=>m.id===item.model))this.$('model').value=item.model;
      else if(isStudioOpenAI(item.model))this.message('Enable GPT Image 2.6 in Studio Settings to reuse its model.');
      this.$('shape').value=item.shape;this.imageSourceMP=item.sourceMegapixels;this.imageProcessingResolution=item.processingResolution;this.imageDeliveryResolution=item.deliveryResolution;
      this.$('openai-background').value=item.openAIBackground||'opaque';
      this.$('openai-quality').value=OPENAI_QUALITIES.includes(item.openAIQuality)?item.openAIQuality:'auto';
      const size=item.width&&item.height?[item.width,item.height]:imageDimensions(item);
      this.$('width').value=size[0];this.$('height').value=size[1];this.$("seed").value=item.seed;this.$("random").checked=false;this.save();this.render();
    };
    this.root.querySelector("#gs-exit").onclick=()=>inspectStudioGraph(this);
    this.imageProgress=installImageProgress(this,IMAGE_MODELS);
    this.$("progress-title").setAttribute("role","status");
    for(const [id,hint] of [["zc-swap-size","Swap image width and height"],["zc-clear-history","Hide previous images from this workspace. Saved files stay on disk."],["zc-add-references","Upload reference images, or paste an image with Ctrl+V."],["zc-settings-toggle","Choose a model, exact dimensions and seed."],["gs-exit","Open the editable ComfyUI graph with your current media."]]){
      const control=this.root.querySelector("#"+id);if(!control)continue;
      control.title=hint;
      const tooltip=document.createElement("wa-tooltip");tooltip.setAttribute("for",id);tooltip.textContent=hint;
      this.root.append(tooltip);
      if(globalThis.customElements?.get("wa-tooltip"))control.removeAttribute("title");
    }
    this.editInputs.mountControls();
    this.imageArea=new ImageEditArea(this);this.imageArea.restore(this.draft.edit_area||this.draft.saved_edit_area||null);this.imageLayers=new StudioImageLayers(this);
    const imageModelPanel=document.createElement('details');imageModelPanel.className='gs-model-help';this.$('setup').before(imageModelPanel);
    this.imageModelSetup=new StudioModelDownloads(imageModelPanel,(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.loadModels());
    this.sharedImage=new SharedImage(this);
    this.sharedSetup=mountStudioSetup(this);
    this.partner=partnerSwitcher(this);
    this.imageModelSetup.mountQuick(this.root.querySelector('.zc-image-composer'));
    this.imageModelPicker=this.imageModelSetup.attachPicker?.(this.$('model'),{
      getDownloads:()=>this.sharedImage?.active?null:this.imageModelSetup,
      resolveOption:val=>{
        const m=this.models.find(x=>x.id===val);
        return {key:val,readyOverride:m?.ready,provider:!!m?.provider};
      }
    });
    this.rippleImage??=new RippleImageHandoff(this);installRelightEngines(this);this.hdri=new HDRIBuilder(this);this.plate=new PlateWorkspace(this);
    this.workflowProgress=new StudioWorkflowProgress(this);
    this.show(classic?preferredStudioWorkspace(this.storage):"video");this.renderGallery();this.render();void this.outputSettings.openAI.refresh();
  }
  buildVideoInspector(settings){
    const controls=this.root.querySelector(".gs-controls");
    const tabs=document.createElement("nav");tabs.className="zc-inspector-tabs";tabs.setAttribute("aria-label","Shot controls");
    tabs.innerHTML=['source','look','settings'].map((key,i)=>`<button type="button" data-panel="${key}" aria-pressed="${i===0}" aria-controls="zc-panel-${key}">${{source:'Source',look:'Look',settings:'Settings'}[key]}</button>`).join('');
    const heading=controls.querySelector(".gs-control-heading");heading.querySelector('h1').textContent='Video';
    const nodes=Array.from(controls.children).filter(n=>n!==heading);
    const panels={};for(const key of ['source','look','settings']){const panel=document.createElement('section');panel.id='zc-panel-'+key;panel.className='zc-inspector-panel';panel.dataset.panel=key;panels[key]=panel;}
    for(const node of nodes)panels[node===settings?'settings':node.classList.contains('gs-look')?'look':'source'].append(node);
    controls.append(tabs,...Object.values(panels));settings.open=true;
    for(const button of tabs.querySelectorAll('button'))button.onclick=()=>this.selectPanel(button.dataset.panel);
    this.selectPanel('source');
  }
  buildVideoCanvas(timing){
    const main=this.root.querySelector('.gs-main'),stage=this.root.querySelector('.gs-preview-scroll');
    this.studio.$('canvas').append(this.studio.$('live-preview'));
    stage.after(this.studio.$('working'));
    const heading=this.root.querySelector('.gs-preview-heading'),tools=document.createElement('div');
    tools.className='zc-viewer-tools';heading.append(tools);
    this.studio.$('compare-toggle').innerHTML= composerIcons.compare+'<span>Compare</span>';this.studio.$('compare-toggle').setAttribute('aria-label','Compare source and final render');
    const views=document.createElement('details');views.className='zc-viewer-views';views.name='zura-viewer-tools';
    views.innerHTML=`<summary>${composerIcons.view}<span>View</span>${composerIcons.chevron}</summary>`;views.append(this.studio.$('preview-tabs'));
    tools.append(views,this.studio.$('compare-toggle'),timing);
    timing.name='zura-viewer-tools';
    const takes=document.createElement('details');takes.className='zc-take-drawer';takes.name='zura-viewer-tools';
    takes.innerHTML='<summary>'+composerIcons.takes+'<span>Takes</span> <span id="zc-take-count">0</span></summary><div class="zc-viewer-drawer"><div class="zc-drawer-heading"><strong>Your takes</strong><button type="button" aria-label="Close takes">'+closeIcon()+'</button></div></div>';
    takes.querySelector('.zc-viewer-drawer').append(this.studio.$('results'));
    const history=document.createElement('details');history.className='zc-recent-shots';history.name='zura-viewer-tools';
    history.innerHTML='<summary>'+composerIcons.history+'<span>History</span></summary><div class="zc-viewer-drawer"><div class="zc-drawer-heading"><strong>Recent shots</strong><button type="button" aria-label="Close history">'+closeIcon()+'</button></div></div>';
    history.querySelector('.zc-viewer-drawer').append(this.root.querySelector('.gs-library'));
    tools.append(takes,history);
    for(const detail of [takes,history,views,timing]){
      detail.querySelector('.zc-drawer-heading button')?.addEventListener('click',()=>{detail.open=false;detail.querySelector('summary').focus({preventScroll:true});});
      detail.addEventListener('toggle',()=>{if(detail.open)for(const other of [takes,history,views,timing])if(other!==detail)other.open=false;});
    }
    const inspector=document.createElement('button');inspector.id='zc-video-controls';inspector.type='button';inspector.className='gs-quiet';inspector.innerHTML=composerIcons.settings+'<span>Controls</span>';inspector.setAttribute('aria-expanded','false');inspector.setAttribute('aria-controls','zc-video-inspector');
    this.root.querySelector('.gs-controls').id='zc-video-inspector';tools.prepend(inspector);
    inspector.onclick=()=>{const open=!main.parentElement.classList.contains('zc-controls-open');main.parentElement.classList.toggle('zc-controls-open',open);inspector.setAttribute('aria-expanded',String(open));};
    const hideInspector=document.createElement('button');hideInspector.type='button';hideInspector.className='zc-inspector-close';hideInspector.textContent='Done';
    this.root.querySelector('.gs-control-heading').append(hideInspector);hideInspector.onclick=()=>{main.parentElement.classList.remove('zc-controls-open');inspector.setAttribute('aria-expanded','false');inspector.focus({preventScroll:true});};
    const notice=document.createElement('div');notice.className='zc-viewer-notice';
    const dismiss=document.createElement('button');dismiss.type='button';dismiss.className='gs-quiet';dismiss.setAttribute('aria-label','Dismiss message');dismiss.innerHTML=closeIcon();dismiss.onclick=()=>{this.studio.dismissedError=this.studio.project?.error;this.studio.message('');};
    notice.append(this.studio.$('message'),dismiss);stage.append(notice);
    const download=document.createElement('a');download.id='zc-download-take';download.className='gs-quiet';download.innerHTML=composerIcons.download+'<span>Download</span>';download.hidden=true;download.setAttribute('download','zura-take.mp4');tools.append(download);
    for(const control of tools.querySelectorAll(':scope>button,:scope>a,:scope>details>summary')){
      control.classList.add('zc-viewer-trigger');
      control.title=control.textContent.trim();
      if(!control.hasAttribute('aria-label'))control.setAttribute('aria-label',control.title);
    }
    main.addEventListener('keydown',event=>{if(event.key!=='Escape')return;for(const detail of [takes,history,views,timing])if(detail.open){detail.open=false;detail.querySelector('summary').focus({preventScroll:true});event.preventDefault();return;}if(main.parentElement.classList.contains('zc-controls-open'))hideInspector.click();});
    // Selecting a take returns its comparison to the full-size canvas.
    takes.addEventListener('click',event=>{if(event.target.closest('[data-compare-result]'))takes.open=false;});
    views.addEventListener('click',event=>{if(event.target.closest('[data-view]'))views.open=false;});
  }
  syncVideoSurface(){
    this.videoComposer?.sync();
    const results=this.studio.project?.results||[];this.$('take-count').textContent=String(results.length);
    const take=this.root.querySelector('.zc-take-drawer');take.hidden=!results.length;
    const download=this.$('download-take');download.hidden=!results.length;
    if(results.length){
      const compared=this.studio.compareActive&&this.studio.compareKind==='video'
        ?results.find(item=>this.studio.resultPlaybackURL(item)===this.studio.compareResult):null;
      const result=compared||results.at(-1);
      const hdrTake=this.videoComposer?.ltxOutput?.result({...this.studio.project,results:[result]});
      const file=preferredHDRFile(hdrTake?.hdrFiles||result.hdr_files);
      download.href=file?this.api.apiURL('/view?'+new URLSearchParams(file)):this.studio.resultMasterURL(result);
      download.download=file?.filename||result.master?.filename||result.asset?.filename||result.file?.filename||'zura-take.mp4';
      download.querySelector('span').textContent=file?(file.filename.endsWith('.zip')?'Download EXRs':'Download HDR'):result.native_hdr?'Download SDR preview':'Download';
    }
    this.root.querySelector('.zc-viewer-views').hidden=this.studio.$('preview-tabs').hidden;
    this.studio.$('preview-description').title=this.studio.$('preview-description').textContent;
  }
  selectPanel(key){
    if(!['source','look','settings'].includes(key))return;
    this.panel=key;
    for(const panel of this.root.querySelectorAll('.zc-inspector-panel'))panel.hidden=panel.dataset.panel!==key;
    for(const button of this.root.querySelectorAll('.zc-inspector-tabs button'))button.setAttribute('aria-pressed',String(button.dataset.panel===key));
  }
  revealTarget(target){const panel=target.closest('.zc-inspector-panel');if(panel){this.selectPanel(panel.dataset.panel);if(window.matchMedia?.('(max-width: 900px)').matches){this.root.querySelector('.gs-workspace').classList.add('zc-controls-open');this.$('video-controls').setAttribute('aria-expanded','true');}}}
  styleControls(){
    if(globalThis.customElements?.get('wa-dropdown'))this.root.classList.add('zc-components-ready');
    // Prefix library classes and preserve native fields, IDs and event handlers.
    for(const button of this.root.querySelectorAll(".gs-primary,.gs-quiet,.zc-nav button,.zc-image-tools button,.zc-reference-toolbar button,#zc-theme,#zc-settings-close,#zc-swap-size,#zc-refresh")){
      button.classList.add("zu-btn");
      button.classList.toggle("zu-btn-primary",button.classList.contains("gs-primary"));
      button.classList.toggle("zu-btn-ghost",!button.classList.contains("gs-primary"));
    }
    for(const input of this.root.querySelectorAll("input[type=number],input[type=text]"))input.classList.add("zu-input");
    for(const select of this.root.querySelectorAll("select"))select.classList.add("zu-select");
    for(const textarea of this.root.querySelectorAll("textarea"))textarea.classList.add("zu-textarea");
  }
  setTheme(theme,persist=true){
    this.root.dataset.theme=theme;const light=theme==="light";
    this.$("theme").textContent=light?"Dark mode":"Light mode";
    this.$("theme").setAttribute("aria-label",light?"Switch to dark mode":"Switch to light mode");
    if(persist)try{this.storage.setItem("zura-studio-theme",theme);}catch{this.message("Theme changed for this session. Browser storage is unavailable.");}
  }
  $(id){return this.root.querySelector("#zc-"+id);}
  previewImageAttachment(asset,button){
    if(!asset||this.imageArea?.editing)return;
    this.imageAttachmentPreview??=new AttachmentPreview(this.root.querySelector(".zc-image-scroll"));
    this.imageAttachmentPreview.show({kind:"image",url:attachmentFileURL(this.api,asset),name:asset.name||button.textContent.trim()},button);
  }
  async fetch(path,body,signal){
    const request=async()=>{const r=await this.api.fetchApi(path,body===undefined?(signal?{signal}:{}):{method:"POST",signal,headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});let data;try{data=await r.json();}catch{if(r.ok)return {};const e=new Error("ComfyUI is unavailable. Reconnect and try again.");e.status=r.status;throw e;}if(!r.ok){const e=new Error(data.error?.message||data.error||"ComfyUI could not complete this request.");e.status=r.status;throw e;}return data;};
    if(path!=='/zura/studio/model-downloads'||body!==undefined)return request();
    // These panels share an in-flight read, never a cached or mutating result.
    return this.imageCatalogueRequest??=request().finally(()=>{this.imageCatalogueRequest=null;});
  }
  imageLoraFamily(){return {flux2:'flux2_klein9b',flux2bf16:'flux2_klein9b',klein9b:'flux2_klein9b',klein9bbf16:'flux2_klein9b',flux3:'flux3_klein',flux3bf16:'flux3_klein',flux3edit:'flux3_klein',flux3editbf16:'flux3_klein',qwen2511:'qwen2511',qwen21edit:'qwen21',flux2devedit:'flux2_dev',ph3edit:'h3',zimage:'zimage'}[this.$('model').value]||null;}
  async loadImageLoras(){try{const data=await this.fetch('/zura/studio/loras');this.imageLoraCatalog=Array.isArray(data.loras)?data.loras:[];this.$('image-lora-message').textContent='';this.renderImageLoras();}catch(error){this.$('image-lora-message').textContent=error.message;}}
  renderImageLoras(){
    const picker=this.$('image-lora-picker'),list=this.$('image-lora-list'),family=this.imageLoraFamily(),selected=picker.value;
    picker.innerHTML='<option value="">Choose an installed LoRA</option>'+this.imageLoraCatalog.map(entry=>{const unusable=!entry.usable||/ic[-_]lora/i.test(entry.name)||entry.metadata_family&&entry.metadata_family!==family;return `<option value="${escape(entry.name)}" ${unusable?'disabled':''}>${escape(entry.name)}${unusable?' · incompatible':''}</option>`;}).join('');
    picker.value=selected;
    list.innerHTML=this.imageLoras.map((item,index)=>{const info=this.imageLoraCatalog.find(entry=>entry.name===item.name),unknown=!info?.metadata_family;return `<div class="zc-image-lora-row"><strong>${escape(item.name)}</strong><button type="button" data-image-lora-remove="${index}" aria-label="Remove ${escape(item.name)}">Remove</button><label>Strength<input type="number" min="-2" max="2" step="0.05" value="${escape(item.strength)}" data-image-lora-index="${index}" data-image-lora-field="strength"/></label>${unknown?`<label class="zc-check"><input type="checkbox" data-image-lora-index="${index}" data-image-lora-field="confirm" ${item.confirm_unknown?'checked':''}/> I checked this LoRA matches the selected image model</label>`:''}</div>`;}).join('');
    this.$('image-lora-add').disabled=!family||this.imageLoras.length>=4||!!this.job||!!this.pendingSubmission||this.submitting;
    picker.disabled=!!this.job||!!this.pendingSubmission||this.submitting;list.querySelectorAll('input,button').forEach(control=>control.disabled=!!this.job||!!this.pendingSubmission||this.submitting);
  }
  async imageGraph(config){
    if(config.image_intent==='hdri')config=await this.hdri.prepareConfig(config);
    if(config.edit_area?.enabled){
      const capabilities=this.imageAreaCapabilities;
      if(!capabilities?.available)throw Error('Set up Smart Image Crop and Stitch, then refresh models to use a painted edit area. Whole-image editing is still available.');
      config={...config,smart_crop_schema:capabilities.schema};
    }
    if(IMAGE_MODELS.find(model=>model.id===config.model)?.provider)return buildImageGraph({...config,loras:[]});
    if(!config.loras?.length)return buildImageGraph(config);
    const result=await this.fetch('/zura/studio/image-loras/validate',{model:config.model,loras:config.loras});
    if(!Array.isArray(result.loras)||result.loras.length!==config.loras.length)throw new Error('Could not validate the selected image LoRAs.');
    return buildImageGraph({...config,loras:result.loras});
  }
  config(){const intermediate=aeIntermediateImage(this),request=this.rippleImage?.request,retainLayerContext=this.mode==='image'&&this.imageIntent!=='hdri'&&request?.workspace?.platePrimary&&this.rippleImage.current(request);const config={...(retainLayerContext?{retain_layer_context:true}:{}),...(intermediate?{ae_intermediate_image:intermediate}:{}),image_intent:this.imageIntent||'standard',...(!this.outpaintGuide?.request&&(this.rippleImage?.request||this.rippleImage?.stored)?{ripple_guide:(this.rippleImage.request||this.rippleImage.stored).id}:{}),...(this.outpaintGuide?.request?{outpaint_guide:this.outpaintGuide.request.id}:{}),edit_area:this.imageArea?.config()||null,operation:this.imageOperation,editMainMissing:!!this.editMainMissing,autoCanvasSuppressed:!!this.autoCanvasSuppressed,model:(this.models.length?this.$('model').value:this.draft?.model)||(this.imageOperation==='edit'?'flux3edit':'flux2'),prompt:this.$("prompt").value,shape:this.$("shape").value,...(this.$('shape').value==='source'?{sourceMegapixels:this.imageSourceMP}:{}),processingResolution:this.imageProcessingResolution,deliveryResolution:request||this.outpaintGuide?.request?'original':this.imageDeliveryResolution,openAIBackground:this.$('openai-background')?.value||'opaque',openAIQuality:this.$('openai-quality')?.value||'auto',references:this.references.map(r=>({...r})),loras:IMAGE_MODELS.find(model=>model.id===this.$('model').value)?.provider?[]:this.imageLoras.map(l=>({...l})),width:Number(this.$("width").value),height:Number(this.$("height").value),seed:Number(this.$("seed").value),random:this.$("random").checked};if(this.imageOperation==='edit'&&!request&&this.imageIntent!=='hdri'){config.image_layer_base=this.imageLayers?.generationBase(config)||null;config.retain_layer_context=!!config.image_layer_base;}if(config.image_layer_base){try{const guide=this.outpaintGuide?.request;config.image_delivery_size=guide?{width:guide.width,height:guide.height}:imageResolutionPlan(config).output;}catch{}}return this.imageIntent==='hdri'?{...config,operation:'create',editMainMissing:false,edit_area:null,...environmentSize(config),shape:'custom',processingResolution:'manual',deliveryResolution:'custom'}:config;}
  async setImageOperation(operation,{useCanvas=true}={}){
    this.imageAttachmentPreview?.close();
    if(this.job||this.pendingSubmission||this.submitting||this.uploading||this.rippleImage?.importing||this.imageLayers?.busy)return;
    const previous=this.$('model').value;
    const returningToMask=operation==='edit'&&this.imageArea?.isCurrent?.()&&!!(this.imageArea.dirty||this.imageArea.state.mask||this.imageArea.state.guide);
    this.imageIntent='standard';this.imageOperation=operation;
    const base=previous.replace(/edit$/,'');
    const provider=IMAGE_MODELS.find(item=>item.id===previous)?.provider;
    const related=base+(operation==='edit'?'edit':'');
    const pair={flux3:'flux3edit',flux3bf16:'flux3editbf16',flux2bf16:'klein9bbf16',flux3edit:'flux3',flux3editbf16:'flux3bf16',klein9bbf16:'flux2bf16'};
    const candidate=provider?related:pair[previous];
    if(!this.models.some(m=>m.id===previous&&!!m.edit===(operation==='edit')))
      this.$('model').value=chooseImageModel(this.models,candidate,operation==='edit');
    for(const option of this.$('model').querySelectorAll('option'))option.hidden=!!this.models.find(m=>m.id===option.value)?.edit!==(operation==='edit');
    this.save();this.render();
    if(operation==='edit'&&useCanvas&&!returningToMask&&!this.autoCanvasSuppressed)await this.useCanvasReference();
  }
  removeImageReference(index){
    if(!Number.isInteger(index)||index<0||index>=this.references.length)return;
    this.imageAttachmentPreview?.close();
    const main=index===0&&this.imageOperation==='edit'&&!this.editMainMissing;
    this.references.splice(index,1);
    if(main){this.editMainMissing=true;this.autoCanvasSuppressed=true;this.clearImageResult();}
  }
  clearImageResult(){
    this.imageAttachmentPreview?.close();
    this.selectedImage=-1;this.autoCanvasSuppressed=true;
    if(this.imageComparison)this.imageComparison.active=false;
    this.save();this.renderGallery();this.render();
  }
  async useCanvasReference(){
    const item=this.items[this.selectedImage||0],file=item?.file;
    if(!file?.filename||item.image_layer_error)return;
    if(item.image_layers&&this.imageLayers?.current?.()===item)return;
    const origin=JSON.stringify([file.filename,file.subfolder||'',file.type||'output']);
    const existing=this.references.find(r=>r.canvasOrigin===origin);
    if(existing){this.editMainMissing=false;this.references=[existing,...this.references.filter(r=>r!==existing)];this.save();this.render();return;}
    this.uploading=true;this.message('Adding the canvas image as Image 1…');this.render();
    const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),120000);
    try{
      const response=await this.api.fetchApi('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||'output'}),{signal:controller.signal});
      if(!response.ok)throw new Error('Could not load the canvas image. Choose Edit image again to retry.');
      const body=new FormData();const blob=await response.blob(),dimensions=await referenceDimensions(blob);body.append('image',blob,crypto.randomUUID()+'.png');body.append('subfolder','zura_images/references');body.append('type','input');
      const uploaded=await this.api.fetchApi('/upload/image',{method:'POST',body,signal:controller.signal});
      if(!uploaded.ok)throw new Error('Could not add the canvas image. Choose Edit image again to retry.');
      const asset=await uploaded.json();if(!asset.name)throw new Error('ComfyUI did not return the canvas reference.');
      this.editMainMissing=false;this.references=[{...dimensions,name:file.filename,filename:asset.name,subfolder:asset.subfolder||'',file:(asset.subfolder?asset.subfolder+'/':'')+asset.name,canvasOrigin:origin},...this.references];
      this.save();this.message('');
    }catch(error){this.message(error.name==='AbortError'?'Adding the canvas image timed out. Choose Edit image again to retry.':error.message);}
    finally{clearTimeout(timer);this.uploading=false;this.render();}
  }
  save(){if(this.promptSaveTimer){clearTimeout(this.promptSaveTimer);this.promptSaveTimer=null;window.removeEventListener('pagehide',this.flushImagePrompt);}const painting=this.draft?.paintaplate_canvas;this.draft=this.config();if(painting)this.draft.paintaplate_canvas=painting;
    // Keep the painted draft across a Create detour, but outside the executable
    // graph. A changed source must never inherit the previous image's mask.
    const area=this.imageArea?.state;
    if(this.imageOperation==='create'&&this.imageArea?.isCurrent?.()&&(area.mask||area.guide))
      this.draft.saved_edit_area=structuredClone(area);
    try{this.storage.setItem(KEY,JSON.stringify({draft:this.draft,items:this.items,selectedImage:this.selectedImage,job:this.job,pendingSubmission:this.pendingSubmission}));return true;}catch{this.message("Browser storage is full. Your generated files remain saved on disk.");return false;}}
  message(text){this.$("message").textContent=text||"";this.$("message").hidden=!text;}
  open(){
    this.sharedImage?.open();
    if(this.api)this.imageProgress??=installImageProgress(this,IMAGE_MODELS);
    if(this.root?.ownerDocument&&(!this.workflowProgress||this.workflowProgress.closed))this.workflowProgress=new StudioWorkflowProgress(this);
    this.modelDownloadClosed=false;
    this.imageArea?.open();this.imageLayers?.open();
    this.videoComposer?.ltxOutput?.open();
    this.disposePopovers=installPopoverDismissal(this.root);
    this.show(this.mode||'video');
  }
  openHDR({preferSource=false}={}){
    const tool=this.studio.hdrTool;if(!tool)return;
    if(this.mode!=='hdr')this.hdrReturnMode=this.mode||'video';
    const destination=this.mode==='outpaint'?'frame extension':this.mode==='video'?'LTX performance':'paintout';
    tool.$('use-video').textContent='Use in '+destination;
    if(preferSource&&['outpaint','paintout','video'].includes(this.mode))tool.$('mode').value='native';
    tool.$('back').onclick=()=>this.show(this.hdrReturnMode||'video');
    tool.onUseVideo=this.mode==='paintout'&&this.paintout&&this.studio.modelStatus?.hdr_paintout_handoff?async(asset,colour,output)=>{
      const exports={hlg_and_exr:'EXR + HLG video',hlg_video:'HLG video',acescg_exr:'EXR sequence'};
      await this.paintout.importStudioHDR(asset.id,colour,exports[output]||'HLG video');this.show('paintout');
    }:this.mode==='video'&&this.studio.modelStatus?.native_hdr_performance&&this.studio.config.engine==='local'&&this.studio.config.workflow_mode==='motion'&&this.studio.config.edit_area==='scene'?async(asset,colour)=>{
      const source=await this.fetch('/zura/studio/ltx/hdr-performance/source',{asset_id:asset.id,colour_space:colour});
      const parts=source.file.split('/');source.url=this.api.apiURL('/view?'+new URLSearchParams({filename:parts.pop(),subfolder:parts.join('/'),type:'input'}));
      this.studio.source=source;this.studio.hdrSourceLook=false;this.studio.project=null;this.studio.lastVideo=null;this.storage.removeItem('genj-studio-project');
      Object.assign(this.studio.config,{start:0,duration:Math.min(2,source.duration),mask_points:[],ltx_output:'hlg_and_exr'});
      this.studio.trimSeeking=false;this.studio.trimSeekTime=null;this.studio.pointFrameStart=0;this.studio.syncForm();this.show('video');this.studio.render();
      this.studio.message('HDR video loaded. Choose an HDR EXR or use the source frame for its appearance.');
    }:this.mode==='outpaint'&&this.outpaint?.capabilities?.hdr_expand_experiment?async(asset,colour)=>{
      await this.outpaint.importStudioHDR(asset,colour);this.show('outpaint');
    }:null;
    tool.onUseResult=this.mode==='paintout'&&this.paintout&&this.studio.modelStatus?.hdr_paintout_handoff?async(ref,output)=>{
      const exports={hlg_and_exr:'EXR + HLG video',hlg_video:'HLG video',acescg_exr:'EXR sequence'};
      await this.paintout.importStudioHDROutput(ref,exports[output]||'HLG video');this.show('paintout');
    }:null;
    let ref=null,source=null;
    if(!preferSource&&this.mode==='frames'&&this.frames&&!this.frames.$('result').hidden){
      const file=this.frames.selectedResult,item=this.frames.items.find(value=>value.file===file||value.file?.filename===file?.filename&&value.file?.subfolder===file?.subfolder);
      if(item?.config?.engine==='ltx'){ref=file;tool.$('mode').value='sdr';}
    }else if(this.mode==='outpaint'&&this.outpaint){if(!preferSource&&!this.outpaint.result.hidden){ref=this.outpaint.outputRef;if(ref&&typeof this.outpaint.outputIsHDR==='boolean')tool.$('mode').value=this.outpaint.outputIsHDR?'native':'sdr';}else source=this.outpaint.source;}
    else if(!preferSource&&this.mode==='paintout'&&this.paintout?.view==='result'){
      const result=this.paintout.result;ref=[result?.master,result?.file].find(file=>/\.(mp4|mov|mkv|webm)$/i.test(file?.filename||''));
    }else if(!preferSource&&this.mode==='video'&&this.studio.config.engine==='local')ref=this.studio.project?.results?.at(-1)?.asset;
    tool.setOutput(ref);
    if(!ref&&source?.id)tool.setOwnAsset(source);
    else if(!ref&&this.mode==='video'&&this.studio.source?.id){tool.$('source-kind').value='upload';tool.updateMode();}
    else if(!ref){tool.$('source-kind').value='own';tool.updateMode();}
    this.show('hdr');
  }
  ensureRippleWorkspace(intent){
    intent=intent||this.ripple?.intent||'edit';intent=intent==='relight'?'relight':'edit';this.rippleWorkspaces??=new Map();if(this.ripple&&!this.rippleWorkspaces.has(this.ripple.intent||'edit'))this.rippleWorkspaces.set(this.ripple.intent||'edit',this.ripple);
    if(!this.rippleWorkspaces.has(intent)){const workspace=new RippleWorkspace(this,{intent});installRippleJobs(workspace);this.rippleWorkspaces.set(intent,workspace);}
    this.ripple=this.rippleWorkspaces.get(intent);
    this.rippleImage??=new RippleImageHandoff(this);
    this.editRippleFrame=(workspace,anchor)=>this.rippleImage.edit(workspace,anchor);
    return this.ripple;
  }
  show(mode){
    if(mode!=='switchlight'&&this.switchlight){this.switchlight.close();this.switchlight.page.hidden=true;}
    if(this.mode!==mode)closeAttachmentPreview(this.root);
    if(this.mode==='director'&&mode!=='director')this.director?.close();
    if(this.mode==='paint_vfx'&&mode!=='paint_vfx')this.paint_vfx?.deactivate();
    if(mode!=='image')this.sharedImage?.dialog?.close('cancel');
    this.mode=mode;this.root.dataset.workspace=mode;this.sharedSetup?.sync();
    const globalModels=this.studio.$('model-downloads');if(globalModels){globalModels.hidden=!['video','image'].includes(mode);globalModels.open=false;}
    // Readiness for the main video recipe must not label unrelated workspaces.
    const recipeStatus=this.root.querySelector('#gs-models');if(recipeStatus)recipeStatus.hidden=mode!=='video';
    if(mode==='image'){if(this.hdri)this.hdri.closed=false;this.browserConnection?.open();this.imageModelSetup?.resume();}else this.browserConnection?.close();
    if(mode==='paint_vfx')this.paint_vfx??=new PaintVFXWorkspace(this);
    if(mode==='frames')this.frames??=new FrameVideoWorkspace(this);
    if(mode==='director')this.director??=new DirectorWorkspace(this);
    if(mode==='references')this.referencesVideo??=new ReferenceVideoWorkspace(this);
    if(mode==='paintout')this.paintout=getPaintoutWorkspace(this);
    if(mode==='watermark')this.watermark=getWatermarkWorkspace(this);
    if(mode==='outpaint')this.outpaint??=new OutpaintWorkspace(this);
    if(mode==='switch_x')this.switchX??=new SwitchXWorkspace(this);
    if(mode==='ripple')this.ensureRippleWorkspace();
    if(mode==='alpha')this.alpha??=new AlphaWorkspace(this);
    if(mode==='interpolation')this.interpolation??=new InterpolationWorkspace(this);
    else this.interpolation?.close();
    if(mode==='face_fix')this.face_fix??=new FaceFixWorkspace(this);
    if(mode==='passes')this.passes??=new ExtractPassesWorkspace(this);
    if(mode==='upscale')this.upscale??=new UpscaleWorkspace(this);
    if(mode==='extend_length')this.extendLength??=new ExtendLengthWorkspace(this);
    if(mode==='panorama')this.panorama??=new PanoramaCameraWorkspace(this);
    if(mode==='switchlight'){
      if(!this.switchlight){
        this.switchlight=new SwitchLightCloud(this);
        if(!this.switchlight.job)this.switchlight.chooseLocation(false);
      }
      this.switchlight.page.hidden=false;
      this.switchlight.open();
    }
    if(mode==='audio'&&this.studio.host?.kind==='comfy'&&!this.studio.aeSession)this.audio??=new StemWorkspace(this);
    this.videoComposer?.mountWorkflow(mode);
    this.partner?.sync();
    // Set real visibility as well as the CSS state, so another page cannot
    // cover navigation when the workspace changes or styles are still loading.
    const pages={'.zsl-cloud':'switchlight','.zs-switch-page':'switch_x','.zvfx-page':'paint_vfx','.zdir-page':'director','.zc-home':'home','.zc-image-page':'image','.zstem-page':'audio','.zf-page:not(.zr-page):not(.zp-page):not(.zh-page)':'frames','.zr-page':'references','.zp-page:not(.zwm-page)':'paintout','.zwm-page':'watermark','.zh-page':'hdr','.zo-page':'outpaint','.zru-page':'ripple','.zalpha-page:not(.zup-page):not(.zpasses-page):not(.zinterp-page):not(.zface-fix-page)':'alpha','.zinterp-page':'interpolation','.zpasses-page':'passes','.zface-fix-page':'face_fix','.zup-page:not(.zup-extend)':'upscale','.zup-extend':'extend_length','.zpc-page':'panorama','.gs-workspace':'video','.gs-steps':'video'};
    for(const child of this.root.children)for(const [selector,space] of Object.entries(pages))if(child.matches(selector))child.hidden=mode!==space||(space==='ripple'&&child!==this.ripple?.page);
    for(const b of this.root.querySelectorAll('.zc-nav [data-space]'))b.setAttribute('aria-current',b.dataset.space===(['switchlight','switch_x','face_fix','paint_vfx','director','frames','references','paintout','watermark','outpaint','ripple','alpha','passes','interpolation','upscale','extend_length','panorama','hdr'].includes(mode)?'video':mode)?'page':'false');
    this.root.querySelectorAll('video,audio').forEach(m=>m.pause());
    this.root.querySelector('#zc-open-hdr').setAttribute('aria-current',mode==='hdr'?'page':'false');
    if(mode==='hdr')this.studio.hdrTool?.activate();else this.studio.hdrTool?.deactivate();
    if(mode==='video'){this.videoComposer?.sync();if(this.studio.modelDownloads?.context?.route==='image')this.studio.modelDownloads.setContext(null);this.studio.updateModelStatus();}
    if(mode==='image')this.render();
    if(mode==='image'&&!this.models.length)this.loadModels();
    if(mode==='paint_vfx')void this.paint_vfx.open();
    if(mode==='frames')this.frames.open();
    if(mode==='director')this.director.open();
    if(mode==='references')this.referencesVideo.open();
    if(mode==='paintout')this.paintout.open();
    if(mode==='watermark')this.watermark.open();
    if(mode==='outpaint')this.outpaint.open();
    if(mode==='switch_x')this.switchX.open();
    if(mode==='ripple')this.ripple.open();
    if(mode==='alpha')this.alpha.open();
    if(mode==='passes')this.passes.open();
    if(mode==='face_fix')this.face_fix.open();
    if(mode==='interpolation')this.interpolation.open();
    if(mode==='upscale')this.upscale.open();
    else this.upscale?.comparison.hide();
    if(mode==='extend_length')this.extendLength.open();
    else this.extendLength?.video.pause();
    if(mode==='panorama')this.panorama.open();
    if(mode==='audio')this.audio?.open();
    if(this.job||this.pendingSubmission)this.startPolling();
    if(mode==='image'||mode==='ripple')void this.rippleImage?.resume();
    this.rippleImage?.syncImageUI();
    this.imageArea?.sync();this.imageLayers?.sync();this.hdri?.sync();if(this.plate?.inline)this.plate.surface?.sync();
    this.plate?.sync();this.studio.characterFlow?.sync();this.studio.aeBridge?.modeChanged();this.sharedSetup?.sync();
  }
  openAIAvailabilityChanged(enabled){
    if(this.allImageModels){
      this.syncImageModelOptions(this.$('model').value||this.draft.model);
      this.render();
    }
    const s=this.studio;
    if(!enabled&&isStudioOpenAI(s.config?.opening_model)&&!s.busy&&s.project?.phase!=='working')
      s.changeOpeningModel(s.config.workflow_mode==='camera'?'flux3':'klein9b');
    else s.render();
  }
  syncImageModelOptions(preferred){
    this.models=this.allImageModels.filter(m=>!m.apiModel||this.outputSettings?.openAI?.enabled);
    const edit=this.imageOperation==='edit', select=this.$('model');
    const groups=[
      ['Local models',m=>!m.provider],
      ['Browser sign-in · no API credits',m=>m.provider&&!m.apiModel],
      ['OpenAI API key · uses API credits',m=>m.apiModel],
    ];
    select.innerHTML=groups.map(([label,filter])=>{
      const options=this.models.filter(filter);
      return options.length?'<optgroup label="'+label+'">'+options.map(m=>'<option value="'+m.id+'" '+(!!m.edit===edit?'':'hidden')+'>'+escape(m.name)+(m.apiModel?' · API key':m.provider?' · Browser sign-in':'')+(m.ready?'':' · Setup needed')+'</option>').join('')+'</optgroup>':'';
    }).join('');
    if(!this.allImageModels.some(m=>m.id===preferred))preferred=this.draft.model;
    select.value=chooseImageModel(this.models,preferred,edit);
  }
  async loadModels(){
    if(this.loading){await this.modelsReady;return;}this.loading=true;let modelsFinished;this.modelsReady=new Promise(resolve=>{modelsFinished=resolve;});
    this.setupScanOK=true;
    try{
      const types=[...new Set(IMAGE_MODELS.flatMap(m=>["flux2","flux3"].includes(m.type)?[...imageSetupTypes(m),...imageSetupTypes(m,true)]:imageSetupTypes(m)).concat("ReferenceMultiLatent","LoadImage",IMAGE_AREA_NODE_TYPES))];
      const parts=await Promise.all(types.map(t=>this.fetch("/object_info/"+t).catch(error=>{if(error.status===404)return {};throw error;})));
      const nodeInfo=Object.assign({},...parts);this.imageAreaCapabilities=smartCropCapabilities(nodeInfo);this.allImageModels=imageAvailability(nodeInfo);
      const catalogueRequest=this.fetch('/zura/studio/model-downloads').catch(()=>null);
      const selected=this.$('model').value;
      const preferred=this.allImageModels.some(model=>model.id===selected)?selected:this.draft.model;
      const readyLocal=this.allImageModels.find(model=>model.id===preferred&&!model.provider&&model.ready&&!!model.edit===(this.imageOperation==='edit'));
      // Native schema proves these controls can safely be used. Do not wait for
      // pinned download metadata (separate from installed-file readiness).
      if(this.mode==='image'&&readyLocal){
        this.syncImageModelOptions(preferred);
        this.render();
      }
      let available=[],activeDownload=null;try{const catalogue=await catalogueRequest;available=catalogue?.models||[];activeDownload=catalogue?.active||null;}catch{}
      // The catalogue pins a download version, not every valid local conversion.
      // Keep Comfy's file/node readiness separate from overwrite protection.
      for(const model of this.allImageModels){const pack=available.find(p=>p.id===imagePackId(model.id));model.variants=(pack?.files||[]).filter(file=>file.incomplete).map(file=>file.filename);}
      if(isStudioOpenAI(this.draft.model)&&!this.outputSettings.openAI.state.supported)await this.outputSettings.openAI.refresh();
      this.syncImageModelOptions(this.$('model').value||this.draft.model);
      this.$('setup').innerHTML=this.allImageModels.map(m=>{
        if(m.apiModel)return '<div class="zc-model-setup" data-image-model="'+m.id+'" hidden><p>'+escape(m.hint)+'</p></div>';
        if(m.provider)return `<div class="zc-model-setup" data-image-model="${escape(m.id)}"><strong>${escape(m.name)} · Browser sign-in</strong><p>${m.ready?'Connect your account beside the prompt. No model download or API key.':'Update Zura Nodes and restart ComfyUI to load '+escape(m.node)+'.'}</p><p>Your website plan limits apply. References are uploaded to the provider. Sign-in opens your default browser on the ComfyUI computer. This unofficial connection can be affected by website changes.</p></div>`;
        const pack=available.find(p=>p.id===imagePackId(m.id));
        const gb=n=>(n/1e9).toFixed(2)+' GB';
        const files=pack?.files?.map(f=>`${escape(f.filename)} · ${gb(f.size_bytes)}${f.installed?' · installed':f.incomplete?' · existing version differs from this download; it will not be overwritten':''}`).join('<br>')||'';
        const blocked=pack?.files?.some(f=>f.incomplete);
        const sources=pack?[...new Set(pack.files.map(f=>f.repo).filter(Boolean))].map(repo=>`<a href="https://huggingface.co/${escape(repo)}" target="_blank" rel="noopener noreferrer">${escape(repo)}</a>`).join(' · '):'';
        const requiredNodes=groupMissingNodes(m.missing).packs;
        const nodeSetup=requiredNodes.map(source=>`<p><a href="${escape(source.url)}" target="_blank" rel="noopener noreferrer">${escape(source.name)}</a> · ${escape(source.missing.join(', '))}${source.note?`<br>${escape(source.note)}`:''}</p>`).join('');
        const download=pack&&pack.remaining_bytes?`<p>${files}</p><p>${gb(pack.remaining_bytes)} to download. Sign in and accept the licence if required.</p>${pack.note?`<p>${escape(pack.note)}</p>`:''}<p>${sources}</p><a href="${escape(pack.license_url)}" target="_blank" rel="noopener noreferrer">Review licence and access</a> <button type="button" data-download-model="${escape(pack.id)}" ${blocked?'disabled':''}>${blocked?'Check existing files':'Download model'}</button> <button type="button" data-download-cancel="${escape(pack.id)}" hidden>Cancel</button><progress data-download-progress="${escape(pack.id)}" max="100" value="0" hidden></progress><p data-download-status="${escape(pack.id)}" aria-live="polite"></p>`:'';
        const variantNote=m.variants.length?`<p>Local file differs from the pinned download: ${escape(m.variants.join(', '))}. This can be another version; file size alone does not establish compatibility. The existing file is retained.</p>`:'';
        return `<div class="zc-model-setup" data-image-model="${escape(m.id)}"><strong>${escape(m.name)}</strong><p>${m.ready?"Available in ComfyUI":escape("Missing: "+m.missing.join(", "))}</p>${variantNote}${nodeSetup}${download||`<a href="${escape(m.url)}" target="_blank" rel="noopener noreferrer">Model files & instructions</a>`}</div>`;
      }).join("");
      this.imageDownloadPackages=available;for(const access of this.imageModelAccess?.values()||[])access.dispose();this.imageModelAccess=new Map();
      for(const pack of available){const model=this.models.find(m=>imagePackId(m.id)===pack.id),host=model&&this.$('setup').querySelector(`[data-image-model="${model.id}"]`);if(!host||!pack.remaining_bytes)continue;
        const access=new ModelAccess(host,(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.startModelDownload(pack.id));access.setFiles(pack.files);this.imageModelAccess.set(pack.id,access);
        for(const file of pack.files.filter(f=>!f.installed&&f.gated&&f.browser_url)){const actions=document.createElement('div');actions.className='zura-browser-model-actions';const link=document.createElement('a');link.textContent=`Download ${file.filename} in browser`;link.href=file.browser_url;link.target='_blank';link.rel='noopener noreferrer';const install=document.createElement('button');install.type='button';install.textContent='Install downloaded file';install.disabled=!!file.incomplete;install.onclick=()=>this.importImageModelFile(pack,file);actions.append(link,install);host.append(actions);}
      }
      this.$('setup').onclick=event=>{const button=event.target.closest('[data-download-model]');if(button)this.startModelDownload(button.dataset.downloadModel);const cancel=event.target.closest('[data-download-cancel]');if(cancel&&this.modelDownloadJob)this.fetch('/zura/studio/model-downloads/'+encodeURIComponent(this.modelDownloadJob)+'/cancel',{}).catch(error=>this.message(error.message));};
      if(activeDownload?.id&&!this.modelDownloadActive&&this.$('setup').querySelector(`[data-download-status="${activeDownload.model_id}"]`))void this.startModelDownload(activeDownload.model_id,activeDownload.id);
    }
    catch(e){this.message(e.message);this.setupScanOK=false;}finally{this.loading=false;modelsFinished();this.render();}
  }
  async importImageModelFile(pack,file){
    if(this.modelDownloadActive)return;this.modelDownloadActive=true;
    const set=text=>this.$('setup').querySelectorAll(`[data-download-status="${pack.id}"]`).forEach(node=>node.textContent=text);
    try{set('Choose the completed model download.');const data=await importModelFile('/zura/studio/model-downloads',pack.id,file,(done,total)=>set(`Importing ${file.filename} · ${Math.floor(done/total*100)}%`));this.modelDownloadActive=false;if(data.cancelled){set('');return;}await this.startModelDownload(pack.id,data.id);}
    catch(error){set(error.message);}
    finally{this.modelDownloadActive=false;}
  }
  async startModelDownload(modelId,existingJobId=null){
    const entries=()=>[...this.$('setup').querySelectorAll(`[data-download-status="${modelId}"]`)];
    const set=text=>entries().forEach(e=>e.textContent=text);
    if(this.modelDownloadActive){set('A model download is already running.');return;}
    this.modelDownloadActive=true;
    try{
      if(!existingJobId){const access=this.imageModelAccess?.get(modelId);if(access&&!await access.check(this.imageDownloadPackages?.find(pack=>pack.id===modelId)?.files||[])){access.root.closest('.zc-advanced')?.setAttribute('open','');access.root.open=true;return;}}
      set(existingJobId?'Reconnecting to the existing download…':'Starting download…');
      let job;
      if(existingJobId)job={id:existingJobId};
      else try{job=await this.fetch('/zura/studio/model-downloads',{model_id:modelId});}
      catch(startError){
        let catalogue;
        while(!this.modelDownloadClosed){
          try{catalogue=await this.fetch('/zura/studio/model-downloads');break;}
          catch{set('Connection lost. Checking whether the download started…');await new Promise(resolve=>setTimeout(resolve,1000));}
        }
        if(this.modelDownloadClosed)return;
        if(catalogue?.active?.id&&catalogue.active.model_id===modelId){job={id:catalogue.active.id};set('Reconnecting to the existing download…');}
        else if(catalogue?.active?.id)throw new Error('Another model download is already running. Refresh models to see its progress.');
        else throw startError;
      }
      if(!job.id)throw new Error('Download could not be started.');
      this.modelDownloadJob=job.id;
      this.$('setup').querySelectorAll(`[data-download-cancel="${modelId}"],[data-download-progress="${modelId}"]`).forEach(e=>e.hidden=false);
      for(;;){
        if(this.modelDownloadClosed)break;
        let status;
        try{status=await this.fetch('/zura/studio/model-downloads/'+encodeURIComponent(job.id));}
        catch(error){
          if(/unknown model download/i.test(error.message||'')){set('Download status is no longer available. Refresh models and check the files before retrying.');break;}
          set('Connection lost. Reconnecting to the existing download…');
          await new Promise(resolve=>setTimeout(resolve,1000));continue;
        }
        if(status.phase==='failed'){if(status.auth_required){const access=this.imageModelAccess?.get(modelId);access?.setFiles(this.imageDownloadPackages?.find(pack=>pack.id===modelId)?.files||[],status);if(access){access.root.closest('.zc-advanced')?.setAttribute('open','');access.root.open=true;}}throw new Error(status.error||'Download failed.');}
        if(status.phase==='cancelled'){set('Download cancelled.');break;}
        if(status.phase==='done'){set('Installed. Refreshing models…');await this.loadModels();break;}
        const percent=status.total_bytes?Math.min(100,Math.floor(100*status.done_bytes/status.total_bytes)):0;
        this.$('setup').querySelectorAll(`[data-download-progress="${modelId}"]`).forEach(e=>e.value=percent);
        set(`Downloading ${status.current_file||'model'} · ${percent}%`);
        await new Promise(resolve=>setTimeout(resolve,1000));
      }
    }catch(error){set(error.message||'Download failed.');}
    finally{this.modelDownloadActive=false;this.modelDownloadJob=null;this.$('setup').querySelectorAll(`[data-download-cancel="${modelId}"]`).forEach(e=>e.hidden=true);}
  }
  render(){
    this.sharedSetup?.sync();
    for(const card of this.$('setup')?.querySelectorAll('[data-image-model]')||[])card.hidden=card.dataset.imageModel!==this.$('model').value;
    this.styleControls();
    if(this.$('image-lora-settings').open)this.renderImageLoras();
    const c=this.config(),m=this.models.find(m=>m.id===c.model),busy=!!this.job||!!this.pendingSubmission||this.submitting||this.uploading||!!this.rippleImage?.importing||!!this.imageLayers?.busy;
    const shared=this.sharedImage?.sync(c,busy),referenceReady=shared||m?.referenceReady;
    this.hasImagePrompt=!!c.prompt.trim();
    const areaMissing=c.edit_area?.enabled?(this.imageAreaCapabilities?.missing||[]):[];
    const imageMissing=[...new Set([...(m&&!m.provider&&!m.ready?m.missing:[]),...areaMissing,...activeImageReferenceNodes(m,c.references)])];
    if(m&&!shared&&(!m.provider||areaMissing.length)){
      this.imageModelSetup?.setMissingContext('image',imageMissing,m.name);
      if(this.mode==='image')this.studio.modelDownloads?.setMissingContext('image',imageMissing,m.name);
    }else{
      this.imageModelSetup?.setContext(null);
      if(this.mode==='image')this.studio.modelDownloads?.setContext({route:'image',files:[],missingNodes:[],label:m?.name||'Image generation'});
    }
    this.browserConnection.sync(m);
    this.$('image-lora-settings').hidden=!!m?.provider;
    this.$('seed').closest('.zc-advanced').hidden=!!m?.provider;
    this.root.querySelector('.zc-local').textContent=shared?'Shared Cloud · Comfy Credits':m?.apiModel?'OpenAI API key · Uses your API credits':m?.provider?'Browser account · No API credits':'Local generation · No API credits';
    const fullFrameCloud=shared&&c.ripple_guide&&c.edit_area?.enabled;
    let size,error,resolutionPlan;try{resolutionPlan=imageResolutionPlan(fullFrameCloud?{...c,edit_area:null}:c);size=[resolutionPlan.processing.width,resolutionPlan.processing.height];}catch(e){error=e.message;}
    const auto=resolutionPlan?.auto??(c.shape==='auto'&&c.processingResolution!=='manual');
    const resolutionPanel=this.$('image-megapixels').closest('.zc-tool-panel');
    const shape=this.$('image-shape'),hasSource=!!(c.references[0]?.width&&c.references[0]?.height),fixedDelivery=!!(this.rippleImage?.request||this.outpaintGuide?.request);
    const localEdit=this.imageOperation==='edit'&&!m?.provider;
    const legacyMatched=localEdit&&c.processingResolution==='manual'&&c.shape!=='custom'&&c.shape!=='source'&&hasSource;
    // Saved edits used the source aspect even when a named preset supplied their area.
    // Keep the saved raster until the artist chooses a new size.
    shape.value=localEdit&&hasSource&&c.shape!=='source'&&c.shape!=='custom'?(legacyMatched?'source':'auto'):c.shape;
    // Processing and delivery stay separate for local source edits.
    shape.querySelector('option[value=auto]').textContent=localEdit&&hasSource?'Source size':'Auto';
    for(const option of shape.options){
      option.disabled=option.value==='source'&&!hasSource||fixedDelivery&&option.value==='custom';
      option.hidden=localEdit&&!['auto','source','custom'].includes(option.value)||fixedDelivery&&option.value==='custom';
    }
    shape.disabled=busy;
    resolutionPanel.querySelector('.zc-dimensions').hidden=c.shape!=='custom'&&this.imageIntent!=='hdri';
    // Auto source edits still need one-click access to a manual MP target.
    this.$('image-megapixels').parentElement.hidden=c.shape==='custom'&&this.imageIntent!=='hdri';
    this.$('image-megapixels').disabled=busy;
    this.$('image-megapixels').title='Processing megapixels. The Output size setting controls the delivered image.';
    const readout=resolutionPanel.querySelector('[data-precision-raster]');
    if(!error)error=layerSizeIssue(c,c.image_delivery_size||resolutionPlan?.output);
    const panorama=this.imageIntent==='hdri',deliveryRow=this.$('image-delivery-resolution').closest('label');
    deliveryRow.hidden=panorama||fixedDelivery||!(this.imageOperation==='edit'&&this.references[0]?.width&&this.references[0]?.height);
    this.$('image-delivery-resolution').value=c.deliveryResolution||(m?.provider&&!m.apiModel?'processing':'original');
    this.$('image-delivery-resolution').disabled=busy;this.$('swap-size').hidden=panorama;
    if(panorama)for(const axis of ['width','height']){
      const input=this.$(axis);
      if(input!==input.ownerDocument.activeElement&&Number.isFinite(c[axis]))input.value=c[axis];
    }
    this.$('openai-background').parentElement.hidden=!m?.apiModel;this.$('openai-background').disabled=busy;
    this.$('openai-quality').parentElement.hidden=!m?.apiModel;
    this.$('openai-quality').disabled=busy;
    const hint=this.$('image-action-hint'),generate=this.$('generate');
    let reason='';
    if(!m)reason=this.loading?'Checking installed image models…':'Open Settings and refresh the image models.';
    else if(!m.ready&&!shared)reason=this.root.hasAttribute('data-zs-setup')?'Choose Setup beside Graph view to check files and nodes.':'Open Models to set up '+m.name+', or choose an available model.';
    else if(!this.browserConnection.connected(m))reason='Connect your browser account to use '+m.name+'.';
    else if(c.operation==='edit'&&(c.editMainMissing||!c.references.length))reason='Add the main image you want to edit.';
    else if(c.references.length>m.maxReferences)reason=m.maxReferences?`Keep up to ${m.maxReferences} reference images for ${m.name}.`:`Remove the references or choose a model with image support.`;
    else if(c.references.length&&!referenceReady)reason=m.missingReferenceNodes?.length?'Reference images need: '+m.missingReferenceNodes.join(', ')+(m.edit?'.':'. Remove references to create from text only.'):'Choose a model with reference support or update its required nodes.';
    else if(c.references.length<(m.minReferences||0))reason='Add the required reference image.';
    else if(c.edit_area?.enabled&&!shared&&!this.imageAreaCapabilities?.available)reason=this.root.hasAttribute('data-zs-setup')?'Choose Setup to check Smart Image Crop and Stitch, or choose Whole image.':'Set up Smart Image Crop and Stitch in Models or choose Whole image.';
    else if(error)reason=error;
    else if(!this.hasImagePrompt)reason=c.operation==='edit'?'Describe the change you want to make.':'Describe the image you want to create.';
    generate.disabled=busy||!!reason;
    generate.firstChild.textContent=this.uploading||this.rippleImage?.importing?'Adding images… ':this.imageLayers?.busy?'Updating layers… ':busy?'Generating… ':this.imageOperation==='edit'?'Apply edit ':'Generate image ';
    hint.textContent=reason;hint.hidden=busy||panorama||!reason;
    generate.title=busy||panorama?'':reason;
    for(const button of this.root.querySelectorAll('[data-image-operation]')){button.setAttribute('aria-pressed',String(button.dataset.imageOperation===this.imageOperation));button.setAttribute('aria-checked',String(button.dataset.imageOperation===this.imageOperation));button.disabled=busy;}
    this.imageTask.querySelector('[data-image-operation-label]').textContent=this.imageOperation==='edit'?'Edit image':'Create image';
    this.imageTask.querySelector('summary').setAttribute('aria-disabled',String(busy));if(busy)this.imageTask.open=false;
    this.root.querySelector('.zc-image-empty h3').textContent=this.imageOperation==='edit'?'Edit your image':'Create your first image';
    this.root.querySelector('.zc-image-empty>p').textContent=this.imageOperation==='edit'?'Drop or paste the source image below, then describe your change.':'Add references below, or start with a prompt.';
    this.root.querySelector('.zc-suggestions').hidden=this.imageOperation==='edit'||panorama||fixedDelivery;
    this.$('prompt').placeholder=this.imageOperation==='edit'?'Describe what to change. Image 1 is your source; keep everything else…':'Describe the image you have in mind…';
    for(const id of ["model","seed","random","new","width","height","swap-size"])this.$(id).disabled=busy||(id==="model"&&!this.models.length);
    this.$("progress").hidden=!this.job&&!this.pendingSubmission&&!this.submitting;this.$("cancel").disabled=!this.job||!!(this.job?.cancelPending&&!this.job.cancelRetryAvailable);this.$('cancel').textContent=this.job?.cancelRetryAvailable?'Retry cancellation':'Cancel run';if(this.job?.cancelPending){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else if(this.pendingSubmission){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Checking your run';this.$('progress-detail').textContent='Reconnecting without submitting again…';}
    if(shared)this.sharedImage.controls(c,busy,reason);
    this.$("clear-history").disabled=!this.items.length;
    const max=m?.maxReferences||0;
    this.$("add-references").disabled=busy||!max||!referenceReady||this.references.length>=max;
    this.$("clear-references").hidden=!this.references.length;this.$("clear-references").disabled=busy;
    this.$("reference-hint").textContent=this.uploading?"Uploading references…":!max?"Text only. Choose Flux to use reference images.":!referenceReady?(m?.missingReferenceNodes?.length?"Reference images need: "+m.missingReferenceNodes.join(", ")+".":"Update ComfyUI for reference image support."):`${this.references.length} / ${max} · Drop or paste images here (Ctrl+V)`+(this.references.length?" · Refer to Image 1, Image 2… in your prompt.":"")+(this.references.length>2&&!m?.provider?" · Extra references are resized to manage memory.":"");
    if(this.imageOperation==='edit'&&referenceReady&&!this.uploading)this.$('reference-hint').textContent=`${this.references.length} / ${max} · Image 1: source to edit. Extra images: references. Drop or Ctrl+V.`;
    if(this.references.length>max)this.$("reference-hint").textContent=`This model accepts ${max} references. Remove some or choose another model.`;
    const keepReferencesOpen=this.imageOperation==='edit'&&this.$('reference-list').querySelector('.zi-references')?.open;
    const fingerprint=JSON.stringify([this.references,busy,this.imageOperation,this.editMainMissing]);
    if(fingerprint!==this.referenceFingerprint){if(this.editInputs?.addHome)this.editInputs.addHome.prepend(this.editInputs.addReferences);this.referenceFingerprint=fingerprint;this.$("reference-list").innerHTML=this.references.map((r,i)=>`<div class="zc-reference"><button type="button" class="zc-image-reference-preview" data-preview-image="${i}" title="${escape(r.name||`Image ${i+1}`)}" aria-label="${escape(`Preview ${r.name||`Image ${i+1}`}`)}"><img src="${escape(attachmentFileURL(this.api,r))}" alt=""/><span>Image ${i+1}</span></button><button type="button" data-remove-ref="${i}" aria-label="Remove reference ${i+1}" ${busy?'disabled':''}>${closeIcon()}</button>${i?`<button type="button" class="zc-ref-move" data-move-ref="${i}" aria-label="Move reference ${i+1} earlier" ${busy?'disabled':''}>${previousIcon()}</button>`:''}</div>`).join('');}
    const first=this.references[0];
    if(first&&(!first.width||!first.height)){
      const thumb=this.$('reference-list').querySelector('[data-preview-image="0"] img');
      if(thumb){
        const readSize=()=>{
          if(first!==this.references[0]||!(thumb.naturalWidth&&thumb.naturalHeight)||first.width&&first.height)return;
          Object.assign(first,{width:thumb.naturalWidth,height:thumb.naturalHeight});this.save();this.render();
        };
        thumb.onload=readSize;if(thumb.complete)readSize();
      }
    }
    // Keep a visible model name independent of native select rendering and
    // late model discovery. The select remains the keyboard/menu control.
    if(this.imageModelName){this.imageModelName.textContent=m?m.name+(m.apiModel?' · API key':'')+(shared||m.ready?'':' · Setup needed'):this.loading?'Checking models…':'Choose model';this.imageModelName.parentElement.title=this.imageModelName.textContent;}
    if(!this.$('model').value&&m&&this.models.length)this.$('model').value=m.id;
    this.imageModelPicker?.sync();
    this.$("model-hint").textContent=m?.hint||"Checking local model files.";
    const sizeNote=this.$('size'),summary=this.$('quick-settings'),slider=this.$('image-megapixels');
    const rasterOptions=modelRasterOptions(m),maxMegapixels=Math.floor(rasterOptions.maxPixels/1e6/.05)*.05;
    slider.max=String(maxMegapixels);slider.disabled=busy;
    for(const id of ['width','height'])this.$(id).setAttribute('aria-invalid',String(!!error));
    sizeNote.hidden=false;
    if(!resolutionPlan){
      renderRasterRows(readout,[]);
      sizeNote.textContent=error;summary.textContent='Set size';summary.title=error;
      this.$('image-mp-label').textContent='';
    }else{
      const {processing,output,original,delivery}=resolutionPlan;
      const processSize=`${processing.width} × ${processing.height}`,outSize=`${output.width} × ${output.height}`;
      const browser=!!m?.provider&&!m.apiModel,providerAuto=auto&&(browser||m?.apiModel&&!original);
      const crop=!!c.edit_area?.enabled&&!fullFrameCloud,cropAuto=auto&&crop,nativeDelivery=delivery==='original'&&!!original;
      const mp=processing.width*processing.height/1e6;
      const requested=c.shape==='source'&&this.imageSourceMP?this.imageSourceMP:mp;
      if(slider!==document.activeElement)slider.value=Math.min(maxMegapixels,requested);
      this.$('image-mp-label').textContent=`${Number(slider.value).toFixed(2)} MP`;
      const notes=[],rows=[];
      slider.setAttribute('aria-valuetext',this.$('image-mp-label').textContent);
      if(original)rows.push(['Source',original.width+' × '+original.height+' px']);
      if(crop)rows.push(['Selected area',cropAuto?'Auto crop':mp.toFixed(2)+' MP target']);
      else if(providerAuto)rows.push(['Requested','Auto']);
      else if(original||processSize!==outSize||m?.provider)rows.push([m?.provider?'Requested':'Processing',processSize+' px']);
      const variableOutput=browser&&!c.image_delivery_size&&delivery!=='custom'&&!nativeDelivery||m?.apiModel&&providerAuto;
      rows.push(['Output',variableOutput?'Set by provider':outSize+' px']);
      renderRasterRows(readout,rows);
      if(panorama)notes.push('360° panorama · 2:1');
      if(fullFrameCloud)notes.push('Cloud processes the full frame. Studio applies the selection locally.');
      if(cropAuto)notes.push('The selected crop uses 1 MP or its larger native size.');
      if(!error&&original&&c.image_layer_base&&(output.width!==original.width||output.height!==original.height))
        notes.push(output.width>original.width||output.height>original.height?'The finished composite will be enlarged.':'The finished composite will be resized.');
      else if(!error&&nativeDelivery&&!m?.provider&&!crop&&(processing.width<output.width||processing.height<output.height))
        notes.push('The edit is enlarged to fit the original image.');
      // Only exact, non-layered delivery goes through the centre-crop scaler.
      // Browser-generated dimensions are unknowable until the image is returned.
      if(delivery==='custom'&&m&&!browser&&!panorama&&!c.image_layer_base&&!c.edit_area?.enabled){
        const before=processing.width/processing.height,after=output.width/output.height;
        // Comfy's common_upscale rounds each margin to whole pixels (ties to even).
        const cut=before>after?processing.width-processing.width*(after/before):processing.height-processing.height*(before/after);
        if(cut>1)notes.push('Centre crop');
      }
      if(browser)notes.push('The website determines the generated size.');
      else if(providerAuto)notes.push('OpenAI chooses the generated size.');
      sizeNote.textContent=error||notes.join(' · ');
      sizeNote.hidden=!sizeNote.textContent;
      summary.textContent=(crop?(cropAuto?'Auto crop':mp.toFixed(2)+' MP crop'):providerAuto?'Auto':nativeDelivery?processSize:outSize)+(nativeDelivery?' → Original':'');
      if(error)summary.textContent='Check size';
      summary.title=[...rows.map(row=>row.join(' ')),sizeNote.textContent].filter(Boolean).join(' · ');
    }
    summary.setAttribute('aria-label','Image resolution. '+summary.title);
    if(this.$("history-menu")){const item=this.$("history-menu").querySelector('[value="clear-history"]');item?.toggleAttribute("disabled",!this.items.length);}
    this.$("recipe-label").textContent=m?`${m.name} · ${m.apiModel?'OpenAI API key':m.provider?'Browser account':m.steps+' steps'}`:"Local image generation";

    const displayed=this.items[this.selectedImage||0];
    this.imageComparison?.update(this.plate?.draftPreview(displayed)||displayed,this.references);
    this.editInputs?.sync();
    if(keepReferencesOpen){const picker=this.$('reference-list').querySelector('.zi-references');if(picker&&!picker.open)picker.open=true;}
    this.imageLayers?.sync();this.outpaintGuide?.syncImageUI();this.hdri?.sync();if(this.plate?.inline)this.plate.surface?.sync();
    this.studio.aeBridge?.modeChanged();this.sharedSetup?.sync();
  }
  activateImageResult(index=0){
    this.imageAttachmentPreview?.close();
    if(!this.items[index]?.file?.filename)return;if(this.items[index].image_layer_error){this.message(this.items[index].image_layer_error+' The generated pixels are retained; your last verified composite is unchanged.');return;}
    this.selectedImage=index;this.autoCanvasSuppressed=false;this.imageLayers?.selectInput(this.items[index]);
    if(this.imageArea)this.imageArea.editing=false;
    if(this.editInputs)this.editInputs.showSource=false;
    if(this.imageComparison)this.imageComparison.active=false;
    this.save();this.renderGallery();this.render();
  }
  updateDraftFramePreview(){
    const item=this.items[this.selectedImage],preview=this.plate?.draftPreview(item);
    const frame=this.$('gallery').querySelector('figure > a');
    if(!frame||!preview?.file)return this.renderGallery();
    const src=this.api.apiURL(view(preview.preview||preview.file));
    frame.href=src;frame.querySelector('img').src=src;
    this.imageComparison?.update(preview,this.references);
    this.plate.surface.sync();
  }
  renderGallery(){
    this.outpaintGuide?.syncImageUI();
    this.rippleImage?.syncImageUI();
    if(this.imageZoom)this.galleryView=this.imageZoom.view();
    this.imageZoom?.dispose();this.imageZoom=null;
    this.selectedImage=Math.max(-1,Math.min(this.selectedImage??0,Math.max(0,this.items.length-1)));
    if(this.items[this.selectedImage]?.image_layer_error)
      this.selectedImage=this.items.findIndex(item=>item.file?.filename&&!item.image_layer_error);
    this.$("image-empty").hidden=!!this.items[this.selectedImage];
    const displayed=this.items[this.selectedImage],preview=this.plate?.draftPreview(displayed)||displayed;
    this.$("gallery").innerHTML=(preview?[preview]:[]).map(item=>`<figure><a href="${escape(this.api.apiURL(view(item.preview||item.file)))}" target="_blank" rel="noopener"><img src="${escape(this.api.apiURL(view(item.preview||item.file)))}" alt="${escape(item.prompt)}"/></a><figcaption><span>${escape(IMAGE_MODELS.find(m=>m.id===item.model)?.name||item.model)}${item.seconds?` · ${Math.round(item.seconds)}s`:""}</span><div><button type="button" data-save-image="${this.selectedImage}" title="Save to your Studio output folder">Save image</button><button type="button" data-reuse="${this.selectedImage}">Reuse prompt</button><button type="button" data-download-image="${this.selectedImage}">Download</button></div></figcaption></figure>`).join("");
    this.outputSettings.syncImageExports();
    const frame=this.$("gallery").querySelector('figure');
    if(frame && typeof PreviewZoom!=="undefined"){this.imageZoom=new PreviewZoom(frame,()=>frame.querySelector('a>img'),this.galleryView);this.imageZoom.update(String(this.selectedImage));}
    this.$('image-history').innerHTML=this.items.map((item,i)=>item.image_layer_error
      ?`<button type="button" data-view-image="${i}" aria-disabled="true" title="${escape(item.image_layer_error)}"><span>Composite failed · ${escape(item.prompt)}</span></button>`
      :`<button type="button" data-view-image="${i}" aria-pressed="${i===this.selectedImage}"><img src="${escape(this.api.apiURL(view(item.preview||item.file)))}" alt="" loading="lazy"/><span>${escape(item.prompt)}</span></button>`).join('')||'<p>No saved images yet.</p>';
    this.imageComparison?.update(preview,this.references);
    this.editInputs?.sync();
    this.hdri?.sync();if(this.plate?.inline)this.plate.surface?.sync();
    this.studio.aeBridge?.modeChanged();this.sharedSetup?.sync();
  }
  async pasteReferences(event){
    if(this.mode==='frames')return this.frames.paste(event);
    if(this.mode==='director')return this.director.paste(event);
    if(this.mode==='references')return this.referencesVideo.paste(event);
    if(!["image","video"].includes(this.mode))return;
    const clipboard=event.clipboardData;
    const imageFile=file=>file&&(file.type.startsWith('image/')||this.mode==='image'&&/\.exr$/i.test(file.name||''));
    let files=Array.from(clipboard?.items||[]).filter(item=>item.kind==='file').map(item=>item.getAsFile()).filter(imageFile);
    if(!files.length)files=Array.from(clipboard?.files||[]).filter(imageFile);
    if(!files.length)return; // Leave normal prompt text pasting to the browser.
    event.preventDefault();event.stopPropagation();
    files=files.map(file=>{
      const extension={"image/png":"png","image/jpeg":"jpg","image/webp":"webp"}[file.type];
      return extension&&!/\.(png|jpe?g|webp)$/i.test(file.name||"")?new File([file],`Pasted image.${extension}`,{type:file.type}):file;
    });
    if(this.mode==="video"){await this.studio.upload("character",files);return;}
    if(this.job||this.pendingSubmission||this.submitting||this.uploading){this.message("Wait for the current upload or generation to finish, then paste your image again.");return;}
    await this.uploadReferences(files);
  }
  async uploadReferences(files,{main=false}={}){
    if(this.job||this.pendingSubmission||this.submitting||this.uploading||!files.length)return;
    const m=this.models.find(m=>m.id===this.config().model);
    if(!m?.maxReferences||!m.referenceReady&&!this.sharedImage?.active){this.message("Choose an installed model with image reference support.");return;}
    const replacingMain=main&&this.imageOperation==='edit'&&!this.editMainMissing&&this.references.length>0;
    const slots=m.maxReferences-this.references.length+(replacingMain?1:0);
    if(files.length>slots){
      this.message(slots>0?`Choose up to ${slots} more image${slots===1?'':'s'} for ${m.name}.`:`Remove a reference or choose a model that accepts more images than ${m.name}.`);
      return;
    }
    if(files.some(f=>!(/\.(png|jpe?g|webp|exr)$/i.test(f.name))||f.size>(/\.exr$/i.test(f.name)?512:64)*1024*1024)){this.message('Use PNG, JPEG or WebP images under 64 MB, or EXR images under 512 MB each.');return;}
    if(files.some(file=>/\.exr$/i.test(file.name)))return this.outputSettings.mediaImport.importImageReferences(files,{main});
    this.uploading=true;this.message("");this.render();
    try{for(const file of files){
      const body=new FormData();body.append("image",file,crypto.randomUUID()+'.'+file.name.split('.').at(-1));body.append("subfolder","zura_images/references");body.append("type","input");
      const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),120000);
      try{const response=await this.api.fetchApi("/upload/image",{method:"POST",body,signal:controller.signal});if(!response.ok)throw new Error("Reference upload failed. You can retry the remaining images.");const asset=await response.json();if(!asset.name)throw new Error("ComfyUI did not return the uploaded image.");const ref={...await referenceDimensions(file),name:file.name,filename:asset.name,subfolder:asset.subfolder||"",file:(asset.subfolder?asset.subfolder+"/":"")+asset.name};if(this.imageOperation==='edit'&&(main||this.editMainMissing)){if(this.editMainMissing||!this.references.length)this.references.unshift(ref);else this.references[0]=ref;this.editMainMissing=false;}else this.references.push(ref);this.save();this.render();}finally{clearTimeout(timer);}
    }}catch(e){this.message(e.name==="AbortError"?"Upload timed out. Try the remaining images again.":e.message);}finally{this.uploading=false;this.render();}
  }
  attachPreparedImageReference(ref,{main=false}={}){
    const model=this.models.find(value=>value.id===this.config().model),replace=this.imageOperation==='edit'&&(main||this.editMainMissing);
    if(!model?.referenceReady&&!this.sharedImage?.active)throw Error(model?.missingReferenceNodes?.length?'Reference images need: '+model.missingReferenceNodes.join(', ')+'. Your previous images are retained.':'This model cannot accept reference images. Your previous images are retained.');
    if(this.references.length+(replace&&!this.editMainMissing&&this.references.length?0:1)>model.maxReferences)throw Error('This model has no room for another reference. Your previous images are retained.');
    if(replace){if(this.editMainMissing||!this.references.length)this.references.unshift(ref);else this.references[0]=ref;this.editMainMissing=false;}else this.references.push(ref);
    this.save();this.message('Original retained. The model uses a separate 8-bit sRGB input.');this.render();
  }
  elapsed(){
    const elapsed=Math.max(0,Math.round((Date.now()-this.job.started)/1000)),config=this.job.config;
    if(isStudioOpenAI(config.model))return 'OpenAI API · '+elapsed+'s elapsed';
    if(IMAGE_MODELS.find(model=>model.id===config.model)?.provider)return `Website generation · ${elapsed}s elapsed`;
    const samples=this.items.filter(item=>item.model===config.model&&item.width===config.width&&item.height===config.height&&Number.isFinite(item.seconds)).slice(0,3);
    if(!samples.length)return `Timing this render · ${elapsed}s elapsed`;
    const average=samples.reduce((total,item)=>total+item.seconds,0)/samples.length,remaining=Math.round(average-elapsed);
    if(remaining>0)return `About ${remaining}s left · estimate from ${samples.length} recent render${samples.length===1?"":"s"} · ${elapsed}s elapsed`;
    if(remaining===0)return `Finishing · recent-render estimate reached · ${elapsed}s elapsed`;
    return `Taking longer than recent renders · ${Math.abs(remaining)}s over estimate · ${elapsed}s elapsed`;
  }
  async generate(){
    if(['width','height'].some(k=>this.$(k).commitDimension?.({onlyEdited:true})===false)){this.message('Enter a whole number for width and height.');return;}
    if(this.job||this.pendingSubmission||this.submitting||this.uploading||this.rippleImage?.importing||this.imageLayers?.busy)return;
    if(this.sharedImage?.active)return this.sharedImage.generate();
    this.submitting=true;const attempt={};this.submitAttempt=attempt;this.message("");
    this.$('bar').removeAttribute('value');this.$('progress-title').title='';this.$('progress-title').textContent='Preparing image';
    this.$('progress-detail').textContent='Checking inputs and settings…';this.render();
    try{
      const c=this.config(),model=this.models.find(m=>m.id===c.model);
      if(c.operation==='edit'&&(c.editMainMissing||!c.references.length))throw Error('Add the main image you want to edit first.');
      if((c.image_layer_base||c.shape==='source'||c.shape==='auto'&&!model?.provider)&&c.references[0]&&!(c.references[0].width&&c.references[0].height)){
        const ref=c.references[0],response=await this.api.fetchApi('/view?'+new URLSearchParams({filename:ref.filename,subfolder:ref.subfolder||'',type:'input'}));
        if(!response.ok)throw Error('Could not read Image 1 dimensions. Re-upload it and try again.');
        Object.assign(ref,await referenceDimensions(await response.blob()));Object.assign(this.references[0],ref);
      }
      if(!model?.ready)throw Error('Set up this model first, then refresh models.');
      c.edit_area=await this.imageArea?.prepare()||null;
      if(this.submitAttempt!==attempt)throw Error('The image edit changed. Please try again.');
      if(c.image_layer_base){
        c.image_layer_base.width=c.image_layer_base.width||c.references[0].width;
        c.image_layer_base.height=c.image_layer_base.height||c.references[0].height;
        let planError;
        try{if(!c.outpaint_guide||!c.image_delivery_size)c.image_delivery_size=imageResolutionPlan(c).output;}
        catch(error){planError=error;}
        const issue=layerSizeIssue(c,c.image_delivery_size);
        if(issue)throw Error(issue);
        await this.imageLayers.preflight(c);
        if(this.submitAttempt!==attempt)throw Error('The image edit changed. Nothing was queued.');
        if(planError)throw planError;
      }
      if(model.apiModel){
        await this.outputSettings.openAI.refresh();
        if(!this.outputSettings.openAI.enabled)throw Error('Enable the OpenAI API key models in Studio Settings first.');
      }
      if(model.provider==='gemini')await this.browserConnection.refresh('gemini');
      if(!this.browserConnection.connected(model))throw Error('Sign in to your browser account beside the prompt first.');
      if(this.submitAttempt!==attempt)throw Error('The image edit changed. Please try again.');
      if(c.random)c.seed=crypto.getRandomValues(new Uint32Array(1))[0];
      const graph=await this.imageGraph(c);this.$('bar').removeAttribute('value');
      if(model.provider){
        const provider=model.apiModel?'OpenAI API. Your API project is billed.':model.provider==='gemini'?'Google through the connected Gemini website account. Your website allowance applies.':'Your connected website account. Its usage limits apply.';
        const images=c.references.length;
        const mask=c.edit_area?.enabled?' The selected edit area may be cropped for processing; any mask supported by the provider may also be sent.':'';
        if(!window.confirm(`Send the prompt${images?' and '+images+' image'+(images===1?'':'s'):''} to ${provider}${mask} Generate this one result?`)){
          this.message('Cancelled. Nothing was sent to the provider.');return;
        }
        if(this.submitAttempt!==attempt||this.config().model!==c.model)throw Error('The image edit changed. No request was sent.');
      }
      if(this.submitAttempt!==attempt)throw Error('The image edit changed. Nothing was queued.');
      await submitOwnedGraph(this,graph,c,'auto',{zura_image:true});
    }
    catch(e){this.message(e.message);}finally{if(this.submitAttempt===attempt){this.submitting=false;this.submitAttempt=null;this.render();}}
  }
  startPolling(){if(this.timer)return;this.timer=setInterval(()=>this.poll(),1500);this.poll();}
  async poll(){
    if(isSharedImageJob(this.job))return this.sharedImage.poll();
    if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);
    if(!this.job||this.polling)return;this.polling=true;const job=this.job;
    try{const history=await this.fetch("/history/"+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;if(this.connectionLost){this.message("");this.connectionLost=false;}
      if(entry?.status?.completed||entry?.status?.status_str==="error"){
        const failed=entry.status.status_str==='error',layerFiles=entry.outputs?.save_layer?.images,preflightLayer=job.config.image_layer_base;
        if(!failed&&preflightLayer&&layerFiles?.length&&this.$){
          this.$('bar').removeAttribute('value');this.$('progress-title').title='';this.$('progress-title').textContent='Finishing image';
          this.$('progress-detail').textContent='Compositing layers and checking the saved image…';
        }
        const files=failed?[]:(preflightLayer?layerFiles:entry.outputs?.save?.images)||[];
        const messages=entry.status.messages||[],start=messages.find(m=>m[0]==="execution_start")?.[1]?.timestamp,end=messages.find(m=>m[0]==="execution_success")?.[1]?.timestamp;
        const previous=this.items[this.selectedImage];let ready=0,firstReady=null,layerError=preflightLayer&&!failed&&!files.length?'The render returned no source-sized edit layer. Your previous result is retained.':'';
        for(const file of files){
          try{const item=await this.imageLayers.accept(job.config,file);if(this.job!==job)return;const saved={...item,studio_prompt_id:job.id,studio_view_scope:imageGraphScope(job.config,item.image_layers),seconds:start&&end?(end-start)/1000:null};this.items.unshift(saved);firstReady=saved;ready++;}
          catch(error){if(this.job!==job)return;layerError=error.message;this.items.unshift({...job.config,file,image_layer_error:layerError,prompt:job.config.prompt+' · Uncomposited result retained'});}
        }
        this.items=this.items.slice(0,30);
        if(!ready&&previous&&!this.items.includes(previous))this.items[this.items.length-1]=previous;
        if(ready){this.selectedImage=this.items.indexOf(firstReady);this.autoCanvasSuppressed=false;}else this.selectedImage=this.items.indexOf(previous);
        const error=messages.find(m=>m[0]==="execution_error")?.[1];this.message(layerError|| (ready?(job.cancelPending?"Image finished before cancellation. Your image is saved.":""):error?.exception_message||(job.cancelPending?"Run cancelled. Your previous images are safe.":"Generation stopped. Your previous images are safe.")));this.job=null;this.stopPolling();if(ready){this.activateImageResult(this.selectedImage);this.outputSettings?.imageCommitted?.(firstReady);}else{this.save();this.renderGallery();this.render();}
      }else{const queue=await this.fetch("/queue");if(this.job!==job)return;const running=queue.queue_running.some(r=>r[1]===job.id),pending=queue.queue_pending.some(r=>r[1]===job.id);if(!running&&!pending){const again=await this.fetch("/history/"+encodeURIComponent(job.id));if(this.job!==job)return;if(again[job.id])return;this.job=null;this.stopPolling();this.save();this.message(job.cancelPending?"Run cancelled. Your previous images are safe.":"This run is no longer in ComfyUI's queue. You can generate again.");this.render();}else if(job.cancelPending){this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else this.imageProgress?.queue(job,queue);}
    }catch(e){if(this.job!==job)return;this.connectionLost=true;this.imageProgress?.offline(job);this.message("Connection interrupted. Reconnecting to your image run…");}finally{this.polling=false;}
  }
  async cancel(){if(isSharedImageJob(this.job))return this.sharedImage.cancel();await cancelOwnedJob(this);}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  close(){this.partner?.dispose();this.switchlight?.close();this.sharedImage?.close();this.sharedSetup?.stop();this.imageProgress?.dispose();this.imageProgress=null;this.audio?.close?.();this.imageLayers?.close();this.switchX?.close();closeAttachmentPreview(this.root);this.workflowProgress?.close();for(const access of this.imageModelAccess?.values()||[])access.dispose();this.imageModelSetup?.close();this.outputSettings?.openAI.dispose();this.modelDownloadClosed=true;this.browserConnection?.close();this.videoComposer?.browserConnection?.close();this.videoComposer?.ltxOutput?.close();void this.imageArea?.close();this.save();this.stopPolling();this.imageZoom?.stopDraw();this.paint_vfx?.close();this.frames?.close();this.director?.close();this.referencesVideo?.close();this.outpaint?.close();for(const workspace of new Set([this.ripple,...(this.rippleWorkspaces?.values()||[])]))workspace?.close();this.alpha?.close();this.passes?.close();this.face_fix?.close();this.interpolation?.dispose();this.upscale?.close();this.extendLength?.close();this.rippleImage?.dispose();this.panorama?.close();this.hdri?.close();if(this.paintout?.owner===this)this.paintout.close();if(this.watermark?.owner===this)this.watermark.close();this.disposePopovers?.();}
  async graph(){
    const c=this.config();
    if(c.operation==='edit'&&(c.editMainMissing||!c.references.length))throw Error('Add the main image you want to edit first.');
    if(c.operation==='edit')c.edit_area=await this.imageArea?.prepare?.()||null;
    const issue=layerSizeIssue(c,c.image_delivery_size);
    if(issue)throw Error(issue);
    await openStudioGraph(this.studio,this.sharedImage?.active?await this.sharedImage.graph():await this.imageGraph(c),this.sharedImage?.active?'Image · Shared Cloud':'Image · Current settings','image');
  }
}
