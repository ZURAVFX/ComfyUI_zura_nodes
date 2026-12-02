Warning: truncated output (original token count: 25585)
Total output lines: 861

import {AttachmentPreview,attachmentFileURL,closeAttachmentPreview} from "./studio_composer_patterns.js";
import {inspectStudioGraph,openStudioGraph} from './studio_graph_view.js';
import {PaintVFXWorkspace} from './studio_paint_vfx.js';
import {StudioWorkflowProgress} from './studio_workflow_progress.js';
import {StudioImageLayers} from './studio_image_layers.js';
import {aeIntermediateImage} from './studio_image_handoff_contract.js';
import {PlateWorkspace} from './studio_plate.js';
import {HDRIBuilder,environmentSize} from './studio_hdri.js';
import {workspaceStorage} from './studio_storage.js';
import {installRelightEngines} from './studio_relight.js';
import {ImageEditInputs} from './studio_image_edit_inputs.js';
import {ImageEditArea} from './studio_image_area.js';
import {IMAGE_AREA_NODE_TYPES,smartCropCapabilities} from './studio_image_area_graph.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {ModelAccess,importModelFile} from './studio_model_access.js';
import {resolutionSize,editableDimension} from './studio_resolution.js';
import {IMAGE_MODELS,IMAGE_SIZES,buildImageGraph,imageAvailability,imageDimensions,imageResolutionPlan} from "./image_recipes.js";
import {modelRasterOptions} from './source_model_resolution.js';
import {isStudioOpenAI,OPENAI_QUALITIES} from './studio_openai.js';
import {VideoComposer,composerIcons} from "./studio_composer.js";
import {FrameVideoWorkspace} from "./studio_frames.js";
import {DirectorWorkspace} from './studio_director.js';
import {ReferenceVideoWorkspace} from "./studio_references.js";
import {getPaintoutWorkspace,getWatermarkWorkspace} from "./paintout_studio/paintout_shared.js";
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
import {installOwnedExecuting} from './studio_progress.js';
import {cancelOwnedJob,submitOwnedGraph,recoverOwnedSubmission} from './studio_owned_jobs.js';
import {BrowserImageConnection} from './studio_browser_images.js';
import {StudioOutputSettings} from './studio_output_settings.js';
import {ImageResultComparison} from './studio_image_compare.js';
const referenceDimensions=async blob=>{const bitmap=await createImageBitmap(blob);try{return {width:bitmap.width,height:bitmap.height};}finally{bitmap.close();}};

const escape=value=>String(value??"").replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const arrow=()=>'<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M4 12h16m-6-6 6 6-6 6"/></svg>';
const closeIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="m5 5 10 10M15 5 5 15"/></svg>';
const previousIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 10H4m5-5-5 5 5 5"/></svg>';
const plusIcon=()=>'<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><path d="M10 4v12M4 10h12"/></svg>';
const KEY="zura-image-workspace-v1";
const read=storage=>{try{return JSON.parse(storage.getItem(KEY))||{};}catch{return {};}};
const view=file=>"/view?"+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||"",type:"output"});

/** Independent image workspace; video recipes and their saved state stay intact. */
export class CreativeWorkspace {
  constructor(studio,api,app){this.storage=workspaceStorage(studio);
    this.studio=studio;this.api=api;this.app=app;this.root=studio.container;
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
    home.innerHTML=`<div class="zc-welcome"><h1>What would you like to make?</h1><p>Choose a workspace to get started.</p><div class="zc-choices"><button type="button" data-space="image"><span class="zc-choice-copy"><strong>Image</strong><small>Create with a prompt and reference images</small></span><span class="zc-choice-arrow">${arrow()}</span></button><button type="button" data-space="video"><span class="zc-choice-copy"><strong>Video</strong><small>Transform footage or finish a viewport render</small></span><span class="zc-choice-arrow">${arrow()}</span></button></div><p class="zc-private">Local generation · your media stays on this computer</p></div>`;
    this.root.append(home);
    const page=document.createElement("section");page.className="zc-image-page";
    page.innerHTML=`<aside class="zc-image-settings"><button id="zc-settings-close" class="zc-mobile-tools" type="button">Done</button><h2>Image settings</h2><label for="zc-model">Model</label><select id="zc-model" disabled><option>Checking installed models…</option></select><p id="zc-model-hint" class="zc-hint"></p><span class="zc-field-label">Shape</span><div class="zc-shapes" role="group" aria-label="Image shape">${Object.keys(IMAGE_SIZES).map(s=>`<button type="button" data-shape="${s}"><span class="zc-shape-icon ${s}" aria-hidden="true"></span>${s[0].toUpperCase()+s.slice(1)}</button>`).join("")}</div><select id="zc-shape" hidden aria-hidden="true" tabindex="-1">${Object.keys(IMAGE_SIZES).map(s=>`<option value="${s}">${s}</option>`).join("")}</select><div class="zc-dimensions"><label for="zc-width">Width (px)<input id="zc-width" type="number" min="256" max="8192" step="16" value="1024"/></label><button id="zc-swap-size" type="button" aria-label="Swap width and height">Swap</button><label for="zc-height">Height (px)<input id="zc-height" type="number" min="256" max="8192" step="16" value="1024"/></label></div><p id="zc-size" class="zc-hint" aria-live="polite"></p><details class="zc-advanced"><summary>More control</summary><label for="zc-seed">Seed</label><input id="zc-seed" type="number" min="0" step="1" value="42"/><label class="zc-check"><input id="zc-random" type="checkbox" checked/> New variation each time</label></details><details class="zc-advanced"><summary>Models & setup</summary><div id="zc-setup"></div><button type="button" id="zc-refresh">Refresh models</button><p class="zc-hint">Start around 1 MP on a 16 GB GPU. Preview models are available for testing; larger images and extra references need more memory.</p></details><p class="zc-local">Local generation · No API credits</p></aside><main class="zc-image-main"><div class="zc-image-scroll"><div class="zc-image-heading"><div><h2>Images</h2></div><div class="zc-image-tools"><button type="button" id="zc-settings-toggle" class="zc-mobile-tools" aria-expanded="false">Settings</button><button type="button" id="zc-new">New prompt</button><button type="button" id="zc-clear-history">Clear history</button><button type="button" id="zc-undo-history" hidden>Undo clear</button></div></div><div id="zc-gallery" class="zc-gallery"></div><div id="zc-image-empty" class="zc-image-empty"><svg class="zc-empty-symbol" aria-hidden="true" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="7" y="7" width="34" height="34" rx="6"/><circle cx="18" cy="18" r="3"/><path d="m8 33 10-9 8 7 7-5 8 7"/></svg><h3>Create your first image</h3><p>Add references below, or start with a prompt.</p><div class="zc-suggestions"><button type="button" data-suggestion="A cinematic photograph of a quiet coastal house at blue hour, warm light through the windows, soft mist, natural materials">A cinematic scene</button><button type="button" data-suggestion="Studio product photograph of a sculptural ceramic vase, pale lavender background, soft directional lighting, precise material detail">A product shot</button><button type="button" data-suggestion="An illustrated character sheet of an adventurous botanist wearing a moss green coat, expressive face, warm hand-painted textures, neutral background">A character idea</button></div></div></div><form class="zc-image-composer"><div id="zc-progress" class="zc-progress" hidden><div><strong id="zc-progress-title">Queued</strong><button id="zc-cancel" type="button">Cancel</button></div><progress id="zc-bar" max="100" aria-label="Image generation progress"></progress><small id="zc-progress-detail">Waiting for ComfyUI</small></div><p id="zc-message" role="status" aria-live="polite" hidden></p><section class="zc-references" id="zc-reference-drop" aria-label="Reference images"><div id="zc-reference-list" class="zc-reference-list"></div><div class="zc-reference-toolbar"><button id="zc-add-references" type="button">${plusIcon()} Add reference images</button><button id="zc-clear-references" type="button" hidden>Remove all</button><span id="zc-reference-hint"></span></div><input id="zc-reference-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden/></section><label for="zc-prompt">Your prompt</label><textarea id="zc-prompt" rows="3" placeholder="Describe the image you have in mind…" required maxlength="12000"></textarea><div class="zc-composer-bottom"><span id="zc-recipe-label">Local image generation</span><button id="zc-generate" type="submit" class="gs-primary" disabled>Generate image ${arrow()}</button></div></form></main>`;
    this.root.append(page);
    this.editInputs=new ImageEditInputs(this);
    const compareButton=document.createElement('button');compareButton.type='button';compareButton.id='zc-compare-image';compareButton.textContent='Compare';
    page.querySelector('.zc-image-tools').prepend(compareButton);
    const compareHost=document.createElement('section');compareHost.id='zc-image-comparison';compareHost.className='gs-comparison zc-image-comparison';compareHost.hidden=true;
    this.$('gallery').after(compareHost);
    this.imageComparison=new ImageResultComparison(compareHost,compareButton,this.$('gallery'),api);
    compareButton.addEventListener('click',()=>{if(this.imageComparison.active){this.editInputs.showSource=false;this.editInputs.sync();}});
    const browserConnection=document.createElement('div');
    this.$('reference-drop').after(browserConnection);
    this.browserConnection=new BrowserImageConnection(this,browserConnection);
    home.querySelector('.zc-private').textContent='Local models or your signed-in browser accounts';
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
    imageResolution.innerHTML='<summary id="zc-quick-settings" aria-label="Image resolution"></summary><div class="zc-tool-panel"><strong>Resolution</strong><label data-image-delivery-row>Output size<select id="zc-image-delivery-resolution" aria-label="Image output size"><option value="original">Original resolution</option><option value="processing">Processing resolution</option><option value="custom">Exact width and height</option></select></label><label>Megapixels<input id="zc-image-megapixels" aria-label="Megapixels" type="range" min="0.25" max="8.5" step="0.05" value="1"/><output id="zc-image-mp-label" class="zc-resolution-readout"></output></label></div>';
    this.$('recipe-label').before(imageResolution);this.$('recipe-label').className='zc-sr-only';
    const sizePanel=imageResolution.querySelector('.zc-tool-panel');sizePanel.prepend(page.querySelector('.zc-shapes'));sizePanel.append(page.querySelector('.zc-dimensions'),this.$('size'));
    this.imageProcessingResolution=this.draft.processingResolution;this.imageDeliveryResolution=this.draft.deliveryResolution;this.$('image-delivery-resolution').onchange=()=>{this.imageDeliveryResolution=this.$('image-delivery-resolution').value;if(this.imageDeliveryResolution==='custom'){this.$('shape').value='custom';this.imageProcessingResolution='manual';}this.save();this.render();};
    this.$('image-megapixels').oninput=()=>{
      this.imageProcessingResolution='manual';
      const recipe=IMAGE_MODELS.find(m=>m.id===this.$('model').value);
      const cap=modelRasterOptions(recipe),mp=Math.min(Number(this.$('image-megapixels').value),Math.floor(cap.maxPixels/1e6/.05)*.05);
      const source=this.references[0],panorama=this.imageIntent==='hdri';
      const ratio=panorama?2:this.imageDeliveryResolution==='custom'?Number(this.$('width').value)/Number(this.$('height').value):
        recipe?.edit&&source?.width&&source.height?source.width/source.height:this.imageSizeRatio||Number(this.$('width').value)/Number(this.$('height').value);
      const size=panorama?environmentSize({model:recipe?.id,shape:'custom',height:Math.round(Math.sqrt(mp*1e6/2)/cap.step)*cap.step}):resolutionSize(ratio,mp,cap);
      if(panorama)this.$('shape').value='custom';
      this.$('width').value=size.width;this.$('height').value=size.height;this.save();this.render();
    };
    const apiQuality=document.createElement('label');apiQuality.hidden=true;
    apiQuality.innerHTML='<span>OpenAI quality</span><select id="zc-openai-quality" aria-label="OpenAI quality">'+OPENAI_QUALITIES.map(q=>'<option value="'+q+'">'+({auto:'Auto',xhigh:'Extra high',max:'Maximum'}[q]||q[0].toUpperCase()+q.slice(1))+'</option>').join('')+'</select>';
    sizePanel.append(apiQuality);this.$('openai-quality').value=OPENAI_QUALITIES.includes(this.draft.openAIQuality)?this.draft.openAIQuality:'auto';
    this.$('openai-quality').onchange=()=>{this.save();this.render();};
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
    for(const button of this.root.querySelectorAll("[data-space]"))button.onclick=()=>this.show(button.dataset.space);
    this.root.querySelector('#zc-open-hdr').onclick=()=>this.openHDR();
    this.$("prompt").value=this.draft.prompt||"";this.$("shape").value=IMAGE_SIZES[this.draft.shape]?this.draft.shape:"auto";
    const initialSize=IMAGE_SIZES[this.$("shape").value];this.$("width").value=this.draft.width??initialSize[0];this.$("height").value=this.draft.height??initialSize[1];
    this.$("seed").value=Number.isSafeInteger(this.draft.seed)?this.draft.seed:42;
    this.$("random").checked=this.draft.random!==false;
    this.$("prompt").oninput=()=>{this.save();this.render();};
    this.$("model").onchange=()=>{this.save();this.render();this.renderImageLoras();};
    for(const id of ["width","height"])this.$(id).oninput=()=>{this.save();this.render();};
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
    for(const button of page.querySelectorAll("[data-shape]"))button.onclick=()=>{this.$("shape").value=button.dataset.shape;this.imageProcessingResolution=button.dataset.shape==='auto'?'auto':'manual';this.imageSizeRatio=null;if(button.dataset.shape!=='custom'){
      if(this.imageDeliveryResolution==='custom')this.imageDeliveryResolution='processing';
      const size=IMAGE_SIZES[button.dataset.shape];this.$('width').value=size[0];this.$('height').value=size[1];
    }this.save();this.render();};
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
    this.$("clear-history").onclick=()=>{this.clearedItems=this.items;this.items=[];this.save();this.renderGallery();this.render();this.$("undo-history").hidden=!this.clearedItems.length;};
    this.$("undo-history").onclick=()=>{this.items=[...this.items,...(this.clearedItems||[])].slice(0,30);this.clearedItems=[];this.$("undo-history").hidden=true;this.save();this.renderGallery();this.render();};
    this.$('reference-files').accept='image/png,image/jpeg,image/webp,.exr';
    this.$("add-references").onclick=()=>this.$("referen…11585 tokens truncated…ownloadJob=job.id;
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
    for(const card of this.$('setup')?.querySelectorAll('[data-image-model]')||[])card.hidden=card.dataset.imageModel!==this.$('model').value;
    this.styleControls();
    if(this.$('image-lora-settings').open)this.renderImageLoras();
    const c=this.config(),m=this.models.find(m=>m.id===c.model),busy=!!this.job||!!this.pendingSubmission||this.submitting||this.uploading||!!this.rippleImage?.importing;
    const areaMissing=c.edit_area?.enabled?(this.imageAreaCapabilities?.missing||[]):[];
    const imageMissing=[...new Set([...(m&&!m.provider&&!m.ready?m.missing:[]),...areaMissing])];
    if(m&&(!m.provider||areaMissing.length)){
      this.imageModelSetup?.setMissingContext('image',imageMissing,m.name);
      if(this.mode==='image')this.studio.modelDownloads?.setMissingContext('image',imageMissing,m.name);
    }else{
      this.imageModelSetup?.setContext(null);
      if(this.mode==='image')this.studio.modelDownloads?.setContext({route:'image',files:[],missingNodes:[],label:m?.name||'Image generation'});
    }
    this.browserConnection.sync(m);
    this.$('image-lora-settings').hidden=!!m?.provider;
    this.$('seed').closest('.zc-advanced').hidden=!!m?.provider;
    this.root.querySelector('.zc-local').textContent=m?.apiModel?'OpenAI API key · Uses your API credits':m?.provider?'Browser account · No API credits':'Local generation · No API credits';
    let size,error,resolutionPlan;try{resolutionPlan=imageResolutionPlan(c);size=[resolutionPlan.processing.width,resolutionPlan.processing.height];}catch(e){error=e.message;}
    const auto=resolutionPlan?.auto??(c.shape==='auto'&&c.processingResolution!=='manual');
    const resolutionPanel=this.$('image-megapixels').closest('.zc-tool-panel');
    resolutionPanel.querySelector('.zc-dimensions').hidden=auto;this.$('image-megapixels').parentElement.hidden=false;
    const panorama=this.imageIntent==='hdri',deliveryRow=this.$('image-delivery-resolution').closest('label');
    deliveryRow.hidden=panorama||!(this.imageOperation==='edit'&&this.references[0]?.width&&this.references[0]?.height);
    this.$('image-delivery-resolution').value=this.imageDeliveryResolution||(m?.provider&&!m.apiModel?'processing':'original');
    this.$('image-delivery-resolution').disabled=busy;this.$('swap-size').hidden=panorama;
    if(panorama)for(const axis of ['width','height']){
      const input=this.$(axis);
      if(input!==input.ownerDocument.activeElement&&Number.isFinite(c[axis]))input.value=c[axis];
    }
    this.$('openai-quality').parentElement.hidden=!m?.apiModel;
    this.$('openai-quality').disabled=busy;
    this.$("generate").disabled=busy||!m?.ready||!this.browserConnection.connected(m)||!c.prompt.trim()||!!error||(this.imageIntent!=='hdri'&&this.references.length<(m?.minReferences||0))||this.references.length>(m?.maxReferences||0)||!!this.references.length&&!m?.referenceReady;this.$("generate").firstChild.textContent=busy?"Generating… ":this.imageOperation==='edit'?"Apply edit ":"Generate image ";
    for(const button of this.root.querySelectorAll('[data-image-operation]')){button.setAttribute('aria-pressed',String(button.dataset.imageOperation===this.imageOperation));button.setAttribute('aria-checked',String(button.dataset.imageOperation===this.imageOperation));button.disabled=busy;}
    this.imageTask.querySelector('[data-image-operation-label]').textContent=this.imageOperation==='edit'?'Edit image':'Create image';
    this.imageTask.querySelector('summary').setAttribute('aria-disabled',String(busy));if(busy)this.imageTask.open=false;
    this.root.querySelector('.zc-image-empty h3').textContent=this.imageOperation==='edit'?'Edit your image':'Create your first image';
    this.root.querySelector('.zc-image-empty>p').textContent=this.imageOperation==='edit'?'Drop or paste the source image below, then describe your change.':'Add references below, or start with a prompt.';
    this.$('prompt').placeholder=this.imageOperation==='edit'?'Describe what to change. Image 1 is your source; keep everything else…':'Describe the image you have in mind…';
    for(const id of ["model","seed","random","new","width","height","swap-size"])this.$(id).disabled=busy||(id==="model"&&!this.models.length);
    this.$("progress").hidden=!this.job&&!this.pendingSubmission&&!this.submitting;this.$("cancel").disabled=!this.job||!!(this.job?.cancelPending&&!this.job.cancelRetryAvailable);this.$('cancel').textContent=this.job?.cancelRetryAvailable?'Retry cancellation':'Cancel run';if(this.job?.cancelPending){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else if(this.pendingSubmission){this.$('bar').removeAttribute('value');this.$('progress-title').textContent='Checking your run';this.$('progress-detail').textContent='Reconnecting without submitting again…';}
    this.$("clear-history").disabled=!this.items.length;
    const max=m?.maxReferences||0;
    this.$("add-references").disabled=busy||!max||!m?.referenceReady||this.references.length>=max;
    this.$("clear-references").hidden=!this.references.length;this.$("clear-references").disabled=busy;
    this.$("reference-hint").textContent=this.uploading?"Uploading references…":!max?"Text only. Choose Flux to use reference images.":!m?.referenceReady?"Update ComfyUI for reference image support.":`${this.references.length} / ${max} · Drop or paste images here (Ctrl+V)`+(this.references.length?" · Refer to Image 1, Image 2… in your prompt.":"")+(this.references.length>2&&!m?.provider?" · Extra references are resized to manage memory.":"");
    if(this.imageOperation==='edit'&&m?.referenceReady&&!this.uploading)this.$('reference-hint').textContent=`${this.references.length} / ${max} · Image 1: source to edit. Extra images: references. Drop or Ctrl+V.`;
    if(this.references.length>max)this.$("reference-hint").textContent=`This model accepts ${max} references. Remove some or choose another model.`;
    const fingerprint=JSON.stringify([this.references,busy,this.imageOperation,this.editMainMissing]);
    if(fingerprint!==this.referenceFingerprint){if(this.editInputs?.addHome)this.editInputs.addHome.prepend(this.editInputs.addReferences);this.referenceFingerprint=fingerprint;this.$("reference-list").innerHTML=this.references.map((r,i)=>`<div class="zc-reference"><button type="button" class="zc-image-reference-preview" data-preview-image="${i}" title="${escape(r.name||`Image ${i+1}`)}" aria-label="${escape(`Preview ${r.name||`Image ${i+1}`}`)}"><img src="${escape(attachmentFileURL(this.api,r))}" alt=""/><span>Image ${i+1}</span></button><button type="button" data-remove-ref="${i}" aria-label="Remove reference ${i+1}" ${busy?'disabled':''}>${closeIcon()}</button>${i?`<button type="button" class="zc-ref-move" data-move-ref="${i}" aria-label="Move reference ${i+1} earlier" ${busy?'disabled':''}>${previousIcon()}</button>`:''}</div>`).join('');}
    // Keep a visible model name independent of native select rendering and
    // late model discovery. The select remains the keyboard/menu control.
    if(this.imageModelName){this.imageModelName.textContent=m?m.name+(m.apiModel?' · API key':'')+(m.ready?'':' · Setup needed'):this.loading?'Checking models…':'Choose model';this.imageModelName.parentElement.title=this.imageModelName.textContent;}
    if(!this.$('model').value&&m&&this.models.length)this.$('model').value=m.id;
    this.imageModelPicker?.sync();
    this.$("model-hint").textContent=m?.hint||"Checking local model files.";
    const sizeStep=m?.sizeStep||16;
    this.$("size").textContent=error || (auto?(m?.provider?"Auto · No size instruction is sent. The website chooses the final size.":this.references.length?`Auto · Uses Image 1 dimensions, aligned to ${sizeStep} px.`:"Auto · 1024 × 1024 when no reference is supplied.") : size.join(" × ")+" px · "+(size[0]*size[1]/1e6).toFixed(2)+" MP"+(m?.provider?" requested · The website determines the final size.":m?.id==='ph3edit'?" · 4–8 MP recommended; larger sizes need more memory.":size[0]*size[1]>1048576?" · Above the tested 1 MP size; needs more memory.":` · Multiples of ${sizeStep}`));
    if(resolutionPlan?.delivery==='custom')this.$('size').textContent='Output '+resolutionPlan.output.width+' × '+resolutionPlan.output.height+' px. Studio fits the generated image to these dimensions.';
    else if(m?.apiModel&&!error)this.$('size').textContent=auto&&!c.references.length?'Auto · OpenAI chooses the output size.':'OpenAI API · Output '+resolutionPlan.output.width+' × '+resolutionPlan.output.height+' px.';
    if(!error&&auto&&c.edit_area?.enabled)this.$('size').textContent='Auto · Processes the selected crop at 1 MP or its larger native size. Final image keeps the source dimensions.';
    for(const id of ["width","height"])this.$(id).setAttribute("aria-invalid",String(!!error));
    const rasterOptions=modelRasterOptions(m);
    const maxMegapixels=Math.floor(rasterOptions.maxPixels/1e6/.05)*.05;
    this.$('image-megapixels').max=String(maxMegapixels);
    this.$('image-megapixels').disabled=busy;this.$('image-mp-label').textContent=size?`${(size[0]*size[1]/1e6).toFixed(2)} MP`:'';
    if(this.$('image-megapixels')!==document.activeElement&&size)this.$('image-megapixels').value=Math.min(maxMegapixels,size[0]*size[1]/1e6);
    if(this.$("quick-settings")){const boundEdit=resolutionPlan?.original&&this.imageOperation==='edit';this.$("quick-settings").textContent=boundEdit?(resolutionPlan.delivery==='original'?(auto?"Auto":size.join(" \u00d7 "))+" \u2192 Original":auto?"Auto":`${resolutionPlan.output.width} \u00d7 ${resolutionPlan.output.height}`):auto?"Auto":size?size.join(" \u00d7 "):"Set size";this.$("quick-settings").title=resolutionPlan?`${m?.provider&&!m.apiModel?"Requested":"Processing"}: ${size.join(" \u00d7 ")} / Output: ${resolutionPlan.output.width} \u00d7 ${resolutionPlan.output.height}`:"Choose a valid resolution";}
    if(resolutionPlan?.sourceEdit&&!auto)this.$("size").textContent=`Process at ${size.join(" \u00d7 ")} / Output ${resolutionPlan.output.width} \u00d7 ${resolutionPlan.output.height}${resolutionPlan.delivery==='original'?" (original resolution)":" (processing resolution)"}.`;
    if(this.$("history-menu")){const item=this.$("history-menu").querySelector('[value="clear-history"]');item?.toggleAttribute("disabled",!this.items.length);}
    this.$("recipe-label").textContent=m?`${m.name} · ${m.apiModel?'OpenAI API key':m.provider?'Browser account':m.steps+' steps'}`:"Local image generation";
    for(const b of this.root.querySelectorAll("[data-shape]")){b.setAttribute("aria-pressed",String(auto?b.dataset.shape==='auto':b.dataset.shape!=='auto'&&!!size&&IMAGE_SIZES[b.dataset.shape].every((v,i)=>v===size[i])));b.disabled=busy;}
    const displayed=this.items[this.selectedImage||0];
    this.imageComparison?.update(this.plate?.draftPreview(displayed)||displayed,this.references);
    this.editInputs?.sync();
    this.imageArea?.sync();this.imageLayers?.sync();this.outpaintGuide?.syncImageUI();this.hdri?.sync();if(this.plate?.inline)this.plate.surface?.sync();
    this.studio.aeBridge?.modeChanged();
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
    this.imageZoom?.dispose();this.imageZoom=null;
    this.selectedImage=Math.max(-1,Math.min(this.selectedImage??0,Math.max(0,this.items.length-1)));
    this.$("image-empty").hidden=!!this.items[this.selectedImage];
    const displayed=this.items[this.selectedImage],preview=this.plate?.draftPreview(displayed)||displayed;
    this.$("gallery").innerHTML=(preview?[preview]:[]).map(item=>`<figure><a href="${escape(this.api.apiURL(view(item.preview||item.file)))}" target="_blank" rel="noopener"><img src="${escape(this.api.apiURL(view(item.preview||item.file)))}" alt="${escape(item.prompt)}"/></a><figcaption><span>${escape(IMAGE_MODELS.find(m=>m.id===item.model)?.name||item.model)}${item.seconds?` · ${Math.round(item.seconds)}s`:""}</span><div><button type="button" data-save-image="${this.selectedImage}" title="Save to your Studio output folder">Save image</button><button type="button" data-reuse="${this.selectedImage}">Reuse prompt</button><button type="button" data-download-image="${this.selectedImage}">Download</button></div></figcaption></figure>`).join("");
    this.outputSettings.syncImageExports();
    const frame=this.$("gallery").querySelector('figure');
    if(frame && typeof PreviewZoom!=="undefined"){this.imageZoom=new PreviewZoom(frame,()=>frame.querySelector('a>img'));this.imageZoom.update(String(this.selectedImage));}
    this.$('image-history').innerHTML=this.items.map((item,i)=>`<button type="button" data-view-image="${i}" aria-pressed="${i===this.selectedImage}"><img src="${escape(this.api.apiURL(view(item.preview||item.file)))}" alt="" loading="lazy"/><span>${escape(item.prompt)}</span></button>`).join('')||'<p>No saved images yet.</p>';
    this.imageComparison?.update(preview,this.references);
    this.editInputs?.sync();
    this.imageArea?.sync();this.hdri?.sync();if(this.plate?.inline)this.plate.surface?.sync();
    this.studio.aeBridge?.modeChanged();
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
    if(!m?.maxReferences||!m.referenceReady){this.message("Choose an installed model with image reference support.");return;}
    if(files.length+this.references.length-(main&&this.imageOperation==='edit'&&!this.editMainMissing&&this.references.length?1:0)>m.maxReferences){this.message(`Choose up to ${m.maxReferences-this.references.length} more images for ${m.name}. Nothing was discarded.`);return;}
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
    if(!model?.referenceReady||this.references.length+(replace&&!this.editMainMissing&&this.references.length?0:1)>model.maxReferences)throw Error('This model has no room for another reference. Your previous images are retained.');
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
    this.submitting=true;const attempt={};this.submitAttempt=attempt;this.message("");this.render();
    try{
      const c=this.config(),model=this.models.find(m=>m.id===c.model);
      if(c.operation==='edit'&&(c.editMainMissing||!c.references.length))throw Error('Add the main image you want to edit first.');
      if(c.shape==='auto'&&c.references[0]&&!c.references[0].width&&!model?.provider){
        const ref=c.references[0],response=await this.api.fetchApi('/view?'+new URLSearchParams({filename:ref.filename,subfolder:ref.subfolder||'',type:'input'}));
        if(!response.ok)throw Error('Could not read Image 1 dimensions. Re-upload it and try again.');
        Object.assign(ref,await referenceDimensions(await response.blob()));Object.assign(this.references[0],ref);
      }
      if(!model?.ready)throw Error('Set up this model first, then refresh models.');
      if(model.apiModel){
        await this.outputSettings.openAI.refresh();
        if(!this.outputSettings.openAI.enabled)throw Error('Enable the OpenAI API key models in Studio Settings first.');
      }
      if(!this.browserConnection.connected(model))throw Error('Sign in to your browser account beside the prompt first.');
      c.edit_area=await this.imageArea?.prepare()||null;
      if(this.submitAttempt!==attempt)throw Error('The image edit changed. Please try again.');
      if(c.random)c.seed=crypto.getRandomValues(new Uint32Array(1))[0];
      const graph=await this.imageGraph(c);this.$('bar').removeAttribute('value');
      await submitOwnedGraph(this,graph,c,'auto',{zura_image:true});
    }
    catch(e){this.message(e.message);}finally{if(this.submitAttempt===attempt){this.submitting=false;this.submitAttempt=null;this.render();}}
  }
  startPolling(){if(this.timer)return;this.timer=setInterval(()=>this.poll(),1500);this.poll();}
  async poll(){
    if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);
    if(!this.job||this.polling)return;this.polling=true;const job=this.job;
    try{const history=await this.fetch("/history/"+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;if(this.connectionLost){this.message("");this.connectionLost=false;}
      if(entry?.status?.completed||entry?.status?.status_str==="error"){
        const files=entry.status.status_str==='error'?[]:(job.config.image_layer_base?entry.outputs?.save_layer?.images||entry.outputs?.save?.images:entry.outputs?.save?.images)||[];
        const messages=entry.status.messages||[],start=messages.find(m=>m[0]==="execution_start")?.[1]?.timestamp,end=messages.find(m=>m[0]==="execution_success")?.[1]?.timestamp;
        const previous=this.items[this.selectedImage];let ready=0,firstReady=null,layerError='';
        for(const file of files){
          try{const item=await this.imageLayers.accept(job.config,file);if(this.job!==job)return;const saved={...item,studio_prompt_id:job.id,seconds:start&&end?(end-start)/1000:null};this.items.unshift(saved);firstReady=saved;ready++;}
          catch(error){if(this.job!==job)return;layerError=error.message;this.items.unshift({...job.config,file,image_layer_error:layerError,prompt:job.config.prompt+' · Uncomposited result retained'});}
        }
        this.items=this.items.slice(0,30);if(ready){this.selectedImage=this.items.indexOf(firstReady);this.autoCanvasSuppressed=false;}else this.selectedImage=this.items.indexOf(previous);
        const error=messages.find(m=>m[0]==="execution_error")?.[1];this.message(layerError|| (ready?(job.cancelPending?"Image finished before cancellation. Your image is saved.":""):error?.exception_message||(job.cancelPending?"Run cancelled. Your previous images are safe.":"Generation stopped. Your previous images are safe.")));this.job=null;this.stopPolling();if(ready){this.activateImageResult(this.selectedImage);this.outputSettings?.imageCommitted?.(firstReady);}else{this.save();this.renderGallery();this.render();}
      }else{const queue=await this.fetch("/queue");if(this.job!==job)return;const running=queue.queue_running.some(r=>r[1]===job.id),pending=queue.queue_pending.some(r=>r[1]===job.id);if(!running&&!pending){const again=await this.fetch("/history/"+encodeURIComponent(job.id));if(this.job!==job)return;if(again[job.id])return;this.job=null;this.stopPolling();this.save();this.message(job.cancelPending?"Run cancelled. Your previous images are safe.":"This run is no longer in ComfyUI's queue. You can generate again.");this.render();}else if(job.cancelPending){this.$('progress-title').textContent='Cancelling…';this.$('progress-detail').textContent='Waiting for ComfyUI to stop this run.';}else this.$("progress-detail").textContent=running?this.elapsed():"Waiting for other ComfyUI jobs";}
    }catch(e){this.connectionLost=true;this.message("Connection interrupted. Reconnecting to your image run…");}finally{this.polling=false;}
  }
  async cancel(){await cancelOwnedJob(this);}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  close(){this.switchX?.close();closeAttachmentPreview(this.root);this.workflowProgress?.close();for(const access of this.imageModelAccess?.values()||[])access.dispose();this.imageModelSetup?.close();this.outputSettings?.openAI.dispose();this.modelDownloadClosed=true;this.browserConnection?.close();this.videoComposer?.browserConnection?.close();this.videoComposer?.ltxOutput?.close();void this.imageArea?.close();this.save();this.stopPolling();this.imageZoom?.stopDraw();this.paint_vfx?.close();this.frames?.close();this.director?.close();this.referencesVideo?.close();this.outpaint?.close();for(const workspace of new Set([this.ripple,...(this.rippleWorkspaces?.values()||[])]))workspace?.close();this.alpha?.close();this.passes?.close();this.face_fix?.close();this.interpolation?.dispose();this.upscale?.close();this.extendLength?.close();this.rippleImage?.dispose();this.panorama?.close();this.hdri?.close();if(this.paintout?.owner===this)this.paintout.close();if(this.watermark?.owner===this)this.watermark.close();this.disposePopovers?.();}
  async graph(){
    await openStudioGraph(this.studio,await this.imageGraph(this.config()),'Image · Current settings','image');
  }
}
