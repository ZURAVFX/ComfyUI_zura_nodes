import {IMAGE_MODELS,imageDimensions} from './image_recipes.js';
import {modelRasterOptions} from './source_model_resolution.js';
import {workspaceStorage} from './studio_storage.js';
import {openPanoramaEditor} from './studio_panorama_editor.js';
import {StudioModelDownloads} from './studio_model_download.js';

const KEY='zura-hdri-builder-v1',ERP='flux-2-klein-9B-360-erp-outpaint-lora_V1.safetensors';
const QWEN_ERP='Gogodr__qwen-image-21-edit-pano360-lora__pano360_qwen21_edit_v1.safetensors';
const klein=id=>['flux2','flux2bf16','klein9b','klein9bbf16'].includes(id);
const view=file=>'/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||'output'});
const clone=value=>JSON.parse(JSON.stringify(value));
const escape=value=>String(value??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
export function environmentSize(config){
  const cap=modelRasterOptions(IMAGE_MODELS.find(model=>model.id===config.model));
  const maxHeight=Math.floor(Math.min(cap.max/2,Math.sqrt(cap.maxPixels/2))/cap.step)*cap.step;
  const area=Math.max(256*512,Number(config.width||2048)*Number(config.height||1024));
  const requested=config.shape==='custom'?Number(config.height):Math.round(Math.sqrt(area/2)/32)*32;
  const height=Math.max(256,Math.min(maxHeight,requested));
  return {width:height*2,height};
}

export function environmentGeneration(config){
  if(config.hdri_prepared)return config;
  const instruction=klein(config.model)
    ?'Fill the green spaces according to the image. Outpaint as a seamless 360 equirectangular panorama (2:1). Keep the horizon level. Match left and right edges.'
    :'Create a seamless 360-degree equirectangular environment panorama, full sphere, 2:1 aspect ratio, level horizon, matching left and right edges. Fill any green missing regions from the surrounding scene.';
  return {...config,image_intent:'hdri',...environmentSize(config),shape:'custom',processingResolution:'manual',deliveryResolution:'custom',
    prompt:instruction+' Do not draw a border or labels. '+config.prompt};
}

export function panoramaGenerationBlocker({busy,canvasBusy,model,connected,prompt,references=[],dimensionError}){
  if(busy)return 'Finish or cancel the current operation before generating a panorama.';
  if(canvasBusy)return 'The 360° canvas is opening. Generation will be available when it is ready.';
  if(!model?.ready)return 'Set up the selected image model, then refresh models.';
  if(!connected)return 'Sign in to your website account before generating.';
  if(!String(prompt||'').trim())return 'Describe the environment below to generate a panorama.';
  if(dimensionError)return dimensionError;
  // The 360° canvas supplies Image 1; additional references retain their slots.
  const count=Math.max(1,references.length);
  if(!model.referenceReady)return 'Choose an image model with reference-image support for the panorama canvas.';
  if(count<(model.minReferences||0))return `Add ${model.minReferences-count} more reference image${model.minReferences-count===1?'':'s'} for this model.`;
  if(count>(model.maxReferences||0))return `This model supports at most ${model.maxReferences||0} reference images. Remove extra references or choose another model.`;
  return '';
}

/** Environment tools share the ordinary image canvas, providers and history. */
export class HDRIBuilder{
  constructor(owner){
    this.owner=owner;this.storage=workspaceStorage(owner);owner.imageIntent=owner.draft.image_intent||'standard';
    try{this.state=JSON.parse(this.storage.getItem(KEY))||{};}catch{this.state={};}
    this.state={yaw:0,exposure:0,view_exposure:0,lights:[],color_space:'auto',export_space:'linear_rec709',...this.state};
    this.serial=0;this.closed=false;this.loading=false;this.previewing=false;this.placing=false;
    const doc=owner.root.ownerDocument;this.root=doc.createElement('section');this.root.className='zhe-controls';this.root.hidden=true;
    this.root.innerHTML=`<div class="zhe-main"><button type="button" data-hdri="import">Import HDRI</button><button type="button" data-hdri="compose">Compose 360°</button><label>Rotate<input data-hdri="yaw" type="number" min="-360" max="360" step="1" aria-label="Environment rotation in degrees"/></label><label>Light intensity<input data-hdri="exposure" type="number" min="-20" max="20" step="0.5" aria-label="Environment exposure in stops"/></label><label>View exposure<input data-hdri="view_exposure" type="number" min="-12" max="12" step="0.5" aria-label="Preview-only exposure in stops"/></label><button type="button" data-hdri="add">Add light</button><details class="zc-tool-popup zhe-export"><summary>EXR options</summary><div class="zc-tool-panel"><label>Source colour<select data-hdri="color_space"><option value="auto">Detect tags</option><option value="acescg">ACEScg</option><option value="linear_rec709">Linear sRGB / Rec.709</option><option value="srgb_display">sRGB</option></select></label><label>EXR colour<select data-hdri="export_space"><option value="linear_rec709">Linear sRGB / Rec.709</option><option value="acescg">ACEScg</option></select></label><p>32-bit float. View exposure changes the preview only.</p></div></details><button type="button" class="gs-primary" data-hdri="export">Save EXR</button><a data-hdri="download" download hidden>Download EXR</a><input type="file" data-hdri="file" accept="image/*,.exr,.hdr,.tif,.tiff" hidden/></div>
      <div class="zhe-lights" data-hdri="light-row" hidden><label>Light<select data-hdri="light"></select></label><label>Colour<input data-hdri="color" type="color" value="#ffffff"/></label><label>Stops<input data-hdri="stops" type="number" min="-10" max="24" step="0.5"/></label><label>Size °<input data-hdri="radius" type="number" min="0.1" max="90" step="0.5"/></label><label>Azimuth<input data-hdri="azimuth" type="number" step="1"/></label><label>Elevation<input data-hdri="elevation" type="number" min="-90" max="90" step="1"/></label><button type="button" data-hdri="delete">Remove light</button></div><div class="zhe-feedback"><span data-hdri="range">360° / 2:1 environment</span><span data-hdri="status" role="status" aria-live="polite"></span><details data-hdri="setup" class="zc-tool-popup"></details></div>`;
    this.panoOption=doc.createElement('label');
    this.panoOption.hidden=true;
    this.panoOption.innerHTML='<input type="checkbox" data-hdri="pano360"><span>Use Pano360 adapter</span>';
    this.$('export').before(this.panoOption);
    this.$('pano360').onchange=()=>{this.serial++;this.syncGenerate();};
    this.repairOption=doc.createElement('label');
    this.repairOption.hidden=true;
    this.repairOption.innerHTML='<input type="checkbox" data-hdri="repair-wrap"> Repair wrap · 2 passes';
    this.repairOption.title='Run a second Local pass to join the left and right edges. The centre stays unchanged.';
    this.$('export').before(this.repairOption);
    this.$('repair-wrap').onchange=()=>{this.serial++;this.syncGenerate();};
    this.finishButton=doc.createElement('button');
    this.finishButton.type='button';this.finishButton.hidden=true;
    this.finishButton.onclick=()=>void this.finishWrap();
    this.wrapDownload=doc.createElement('a');this.wrapDownload.hidden=true;
    this.wrapDownload.textContent='Download corrected PNG';
    this.$('export').before(this.finishButton,this.wrapDownload);
    owner.root.querySelector('.zc-image-composer').prepend(this.root);
    this.viewport=doc.createElement('section');this.viewport.className='zhe-viewport';this.viewport.hidden=true;this.viewport.setAttribute('aria-label','360-degree environment composer');owner.$('gallery').before(this.viewport);
    this.setup=new StudioModelDownloads(this.$('setup'),(path,body)=>owner.fetch('/zura/studio'+path,body),()=>{this.modelChecked=null;void owner.loadModels();this.sync();});
    this.setup.mountQuick(this.root.querySelector('.zhe-feedback'));
    for(const key of ['yaw','exposure','view_exposure','color_space','export_space']){this.$(key).value=this.state[key];this.$(key).onchange=()=>{this.state[key]=key.includes('space')?this.$(key).value:Number(this.$(key).value);this.changed();};}
    this.$('import').onclick=()=>this.$('file').click();this.$('file').onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file)void this.import(file);};
    this.$('compose').textContent='Reset view';this.$('compose').onclick=()=>{this.sceneState=null;void this.compose(true);};this.$('export').onclick=()=>void this.export();
    this.$('add').onclick=()=>{if(this.state.lights.length>=16)return;const light={id:crypto.randomUUID(),azimuth:0,elevation:30,radius:8,stops:6,color:[1,1,1]};this.state.lights.push(light);this.selected=light.id;this.renderLights();this.changed();};
    this.$('light').onchange=()=>{this.selected=this.$('light').value;this.renderLights();};
    for(const key of ['stops','radius','azimuth','elevation','color'])this.$(key).oninput=()=>{const light=this.light();if(!light)return;if(key==='color')light.color=this.$(key).value.match(/\w\w/g).map(hex=>parseInt(hex,16)/255);else light[key]=Number(this.$(key).value);this.changed();};
    this.$('delete').onclick=()=>{this.state.lights=this.state.lights.filter(light=>light.id!==this.selected);this.selected=this.state.lights[0]?.id;this.renderLights();this.changed();};
    this.pointer=event=>this.placeLight(event);owner.$('gallery').addEventListener('pointerdown',this.pointer,true);
    owner.root.addEventListener('keydown',event=>{if(event.key==='Escape'&&this.placing){this.placing=false;this.message('');event.preventDefault();}});
  }
  $(key){return this.root.querySelector('[data-hdri="'+key+'"]');}
  active(){return !this.closed&&this.owner.mode==='image'&&this.owner.imageIntent==='hdri';}
  light(){return this.state.lights.find(light=>light.id===this.selected)||this.state.lights[0];}
  message(text=''){this.$('status').textContent=text;}
  source(){const o=this.owner,item=o.items[o.selectedImage];if(item?.hdri_source_id)return{source_id:item.hdri_source_id,color_space:this.state.color_space};if(item?.file)return{file:item.hdri_use_wrap&&item.hdri_wrap_file||item.file,color_space:'srgb_display'};const ref=o.references[0];return ref?{file:{...ref,type:'input'},color_space:'srgb_display'}:null;}
  canFinish(item){
    return item?.sharedCloud&&item.image_intent==='hdri'&&item.sharedJobId&&item.file?.type==='output'&&
      item.file.filename==='result.png'&&item.file.subfolder==='zura_images/shared/'+item.sharedJobId;
  }
  async finishWrap(){
    const o=this.owner,item=o.items[o.selectedImage];
    if(!this.active()||this.finishing||!this.canFinish(item)||this.loading||this.composing||this.previewing||
       o.job||o.pendingSubmission||o.submitting||o.uploading)return;
    const revision=this.serial;
    this.finishing=true;this.finishButton.disabled=true;
    try{
      if(!item.hdri_wrap_file){
        this.message('Balancing the wrap locally…');
        const result=await o.fetch('/zura/studio/hdri/finish-wrap',{id:item.sharedJobId});
        if(result.id!==item.sharedJobId||result.file?.type!=='output'||result.file.subfolder!=='ZURA STUDIO/hdri'||
           !/^wrap_[a-f0-9]{12}\.png$/.test(result.file.filename)||result.width!==item.width||result.height!==item.height)
          throw Error('The corrected panorama could not be verified. Your original is unchanged.');
        if(!this.active()||revision!==this.serial||o.items[o.selectedImage]!==item||o.job||o.submitting)return;
        item.hdri_wrap_file=result.file;
      }
      const state=this.editor?.snapshot();
      item.hdri_use_wrap=!item.hdri_use_wrap;
      if(state)this.state.scene={sourceKey:JSON.stringify(this.source()),text:state};
      this.$('download').hidden=true;
      this.save();o.save();this.sync();
    }catch(error){if(this.active()&&o.items[o.selectedImage]===item)this.message(error.message);}
    finally{this.finishing=false;this.syncGenerate();}
  }
  save(){try{this.storage.setItem(KEY,JSON.stringify(this.state));}catch{this.message('Could not save the environment controls.');}}
  changed(){this.save();this.serial++;clearTimeout(this.debounce);this.debounce=setTimeout(()=>void this.preview(),160);}
  sync(){
    const o=this.owner,active=this.active();this.root.hidden=!active;this.viewport.hidden=!active;if(!active){this.placing=false;if(this.editor){this.rememberScene();this.sceneState=this.editor.snapshot();this.editor.dispose();this.editor=null;clearInterval(this.scenePoll);}const image=o.$('gallery').querySelector('figure');const save=image?.querySelector('[data-save-image]');if(save)save.hidden=false;const download=image?.querySelector('figcaption a[download]');if(download)download.textContent='Download';return;}
    if(o.studio.aeBridge&&!o.studio.aeBridge.closed){this.root.hidden=true;o.imageIntent='standard';o.message('Leave the AE session to build a panorama or HDRI. This operation changes the source raster.');return;}
    o.imageTask.querySelector('[data-image-operation-label]').textContent='Panorama / HDRI';o.root.querySelector('.zc-image-heading h2').textContent='Build an environment';o.$('prompt').placeholder='Describe the surroundings, lighting and atmosphere';if(!o.job&&!o.submitting)o.$('generate').firstChild.textContent='Generate panorama ';
    for(const button of o.imageTask.querySelectorAll('[data-image-operation]')){const chosen=button.dataset.imageOperation==='hdri';button.setAttribute('aria-pressed',String(chosen));button.setAttribute('aria-checked',String(chosen));}
    o.$('gallery').hidden=true;o.$('image-empty').hidden=true;o.editInputs.source.hidden=true;if(o.imageComparison?.host)o.imageComparison.host.hidden=true;
    const shapes=o.root.querySelector('.zc-shapes');if(shapes)shapes.hidden=true;o.imageSizeRatio=2;
    const key=JSON.stringify(this.source());if(key!==this.sourceKey&&!this.loading){this.sourceKey=key;this.previewURL=null;this.previewSceneFile=null;this.meta=null;this.serial++;this.sceneState=this.state.scene?.sourceKey===key?this.state.scene.text:null;void this.compose(true);clearTimeout(this.debounce);this.debounce=setTimeout(()=>void this.preview(),0);}
    if(this.modelChecked!==o.$('model').value){this.modelChecked=o.$('model').value;void this.checkModels();}
    this.$('add').disabled=!this.source()||this.meta?.is_erp!==true||this.loading;this.$('compose').disabled=this.loading||!!this.composing;this.$('export').disabled=!this.editor||this.loading||!!this.composing||this.finishing;
    const image=o.$('gallery').querySelector('figure');if(this.previewURL&&image?.querySelector('img'))image.querySelector('img').src=this.previewURL;const save=image?.querySelector('[data-save-image]');if(save)save.hidden=true;
    const download=image?.querySelector('figcaption a[download]');if(download)download.textContent='Download preview';
    if(!this.editor&&!this.composing)void this.compose();
    this.renderLights();this.syncGenerate();
  }
  renderLights(){const selected=this.light();this.$('light-row').hidden=!selected;this.$('light').innerHTML=this.state.lights.map((light,index)=>`<option value="${escape(light.id)}" ${light===selected?'selected':''}>Light ${index+1}</option>`).join('');if(!selected)return;for(const key of ['stops','radius','azimuth','elevation'])if(this.$(key)!==document.activeElement)this.$(key).value=selected[key];this.$('color').value='#'+selected.color.map(c=>Math.round(c*255).toString(16).padStart(2,'0')).join('');}
  syncGenerate(){
    if(!this.active())return;
    const o=this.owner,config=o.config(),model=o.models.find(item=>item.id===config.model);let dimensionError='';
    if(this.finishButton){
      const item=o.items[o.selectedImage],show=this.canFinish(item),corrected=show&&item.hdri_use_wrap&&item.hdri_wrap_file;
      this.finishButton.hidden=!show;
      this.finishButton.disabled=!!(this.finishing||this.loading||this.composing||this.previewing||o.job||o.submitting||o.pendingSubmission||o.uploading);
      this.finishButton.textContent=corrected?'Use original wrap':'Balance wrap';
      this.finishButton.title='Smooth the join locally without another render or credit charge. Keep the original Cloud image.';
      this.wrapDownload.hidden=!corrected;
      if(corrected){this.wrapDownload.href=o.api.apiURL(view(corrected));this.wrapDownload.download=corrected.filename;}
    }
    if(this.repairOption){
      this.repairOption.hidden=!!o.sharedImage?.active||!klein(config.model);
      this.$('repair-wrap').disabled=!!(o.job||o.submitting||o.pendingSubmission||o.uploading);
    }
    if(this.panoOption){
      const available=o.sharedImage?.status?.qwenPanoramaAdapter,control=this.$('pano360');
      this.panoOption.hidden=!(o.sharedImage?.active&&config.model==='qwen21edit'&&o.sharedImage.status?.configured);
      this.panoOption.querySelector('span').textContent=available?'Use Pano360 adapter':'Pano360 unavailable';
      this.panoOption.title=available?'Use the 360° adapter for this panorama. Check the wrap before exporting.':'Clear this option for a standard Qwen edit, or choose Local with FLUX Klein.';
      control.disabled=!!(o.job||o.submitting||o.pendingSubmission||o.uploading||(!available&&!control.checked));
    }
    try{imageDimensions(config);}catch(error){dimensionError=error.message;}
    if(o.sharedImage?.active){
      const busy=!!(o.job||o.pendingSubmission||o.submitting||o.uploading||o.rippleImage?.importing);
      const reason=panoramaGenerationBlocker({canvasBusy:!!(this.loading||this.composing),busy,
        model:model&&{...model,ready:true,referenceReady:!!model.maxReferences},connected:true,prompt:config.prompt,references:config.references,dimensionError});
      o.sharedImage.controls(config,busy,reason);
      const status=this.root.querySelector('[data-hdri-generation-status]');if(status)status.hidden=true;
      return;
    }
    const reason=panoramaGenerationBlocker({canvasBusy:!!(this.loading||this.composing),busy:!!(o.job||o.pendingSubmission||o.submitting||o.uploading||o.rippleImage?.importing),model,connected:o.browserConnection.connected(model),prompt:config.prompt,references:config.references,dimensionError});
    const button=o.$('generate');button.disabled=!!reason;button.title=reason||'Generate the composed 360° panorama';
    let status=this.root.querySelector('[data-hdri-generation-status]');
    if(!status){status=this.root.ownerDocument.createElement('span');status.dataset.hdriGenerationStatus='';status.setAttribute('role','status');this.root.querySelector('.zhe-feedback').prepend(status);}
    status.textContent=reason;status.hidden=!reason;
  }
  async preview(){
    if(!this.active()||!this.source())return;if(this.previewing){this.pending=true;return;}
    this.previewing=true;const revision=this.serial,source=this.source();
    try{const result=await this.owner.fetch('/zura/studio/hdri/preview',{...source,...this.state});if(revision!==this.serial||!this.active())return;this.meta={...result,is_erp:true};this.previewURL=this.owner.api.apiURL(view(result.file))+'&hdri='+revision;const image=this.owner.$('gallery').querySelector('figure img');if(image)image.src=this.previewURL;this.$('range').textContent=(result.source_hdr||result.hdr_range?'HDR lighting':'SDR panorama')+' · '+result.width+' × '+result.height+' · SDR preview';this.message('');this.$('export').disabled=false;this.$('add').disabled=false;this.previewSceneFile=result.file;if(this.composing)this.pendingVisual=true;else await this.compose(true);}
    catch(error){if(revision===this.serial){this.meta={is_erp:false};this.message(error.message);this.$('export').disabled=true;}}
    finally{this.previewing=false;if(this.pending){this.pending=false;void this.preview();}else this.syncGenerate();}
  }
  async checkModels(){
    if(this.checking)return this.checking;
    const work=(async()=>{try{const [info,pano]=await Promise.all([this.owner.fetch('/object_info/LoraLoaderModelOnly'),this.owner.fetch('/object_info/PanoramaStudio')]),field=info.LoraLoaderModelOnly?.input?.required?.lora_name,options=Array.isArray(field?.[0])?field[0]:field?.[1]?.options||[];this.adapter=options.find(name=>name.replaceAll('\\','/').split('/').at(-1)===ERP)||null;const model=this.owner.$('model').value,needed=['flux2','flux2bf16'].includes(model)||model.startsWith('klein9b');this.setup.setMissingContext('hdri',[...(needed&&!this.adapter?[ERP]:[]),...(!pano.PanoramaStudio?['PanoramaStudio']:[])],'Panorama / HDRI');}catch(error){this.message(error.message);}})();
    this.checking=work;try{return await work;}finally{if(this.checking===work)this.checking=null;}
  }
  async uploadReference(file,width,height){const form=new FormData();form.append('image',file,file.name);form.append('subfolder','zura_hdri/guides');form.append('type','input');const response=await this.owner.api.fetchApi('/upload/image',{method:'POST',body:form});if(!response.ok)throw Error('Could not prepare the panorama guide.');const ref=await response.json();return{file:[ref.subfolder,ref.name].filter(Boolean).join('/'),filename:ref.name,subfolder:ref.subfolder||'',name:file.name,width,height};}
  async import(file){
    if(this.loading||this.owner.job||this.owner.submitting)return;this.loading=true;this.message('Loading environment…');
    try{const form=new FormData();form.append('file',file,file.name);const response=await this.owner.api.fetchApi('/zura/studio/hdri/import?color_space='+this.state.color_space,{method:'POST',body:form});const result=await response.json();if(!response.ok)throw Error(result.error||'Could not read the environment.');await this.owner.setImageOperation('edit',{useCanvas:false});this.owner.imageIntent='hdri';const proxy=await this.owner.api.fetchApi(view(result.file));const ref=await this.uploadReference(new File([await proxy.blob()],'Environment preview.png',{type:'image/png'}),result.file.width,result.file.height);this.owner.references=[ref];this.owner.editMainMissing=false;this.owner.imageArea?.reset();this.owner.items.unshift({file:result.file,model:'HDRI preview',prompt:file.name,hdri_source_id:result.source_id,source_hdr:result.source_hdr});this.owner.selectedImage=0;this.owner.save();this.owner.renderGallery();this.owner.render();}
    catch(error){this.message(error.message);}finally{this.loading=false;this.sourceKey=null;this.sync();}
  }
  async compose(force=false){
    if(this.composing||!this.active())return;
    const source=this.source(),key=JSON.stringify(source),epoch=this.serial;
    if(this.editor&&!force)return;
    if(this.editor){this.rememberScene();this.sceneState=this.editor.snapshot();this.editor.dispose();this.editor=null;clearInterval(this.scenePoll);}
    this.composing=true;this.message('Preparing 360° canvas…');
    try{
      const config=this.owner.config(),sceneSource=this.previewSceneFile?{file:this.previewSceneFile,color_space:'srgb_display'}:source,prepared=await this.owner.fetch('/zura/studio/hdri/scene',{...sceneSource,state:this.sceneState,width:config.width,height:config.height});
      if(!this.active()||epoch!==this.serial||key!==JSON.stringify(this.source()))return;
      this.compositionSource=source;this.sceneSource=sceneSource;this.sceneState=prepared.state;
      this.editor=await openPanoramaEditor({app:this.owner.app,state:prepared.state,output:prepared.ui,environment:true,host:this.viewport,sky:{file:prepared.source_file,port:prepared.port},
        onCancel:()=>{this.editor=null;this.message('Canvas closed. Choose Reset view to reopen it.');},onError:error=>this.message(error.message)});
      if(!source){const hint=this.viewport.ownerDocument.createElement('div');hint.className='zhe-empty-hint';hint.textContent='Add images to the scene, or describe an environment below';this.viewport.append(hint);}
      const updateScene=()=>{if(!this.editor)return;const state=JSON.parse(this.editor.snapshot());this.viewport.classList.toggle('is-empty',!this.compositionSource&&!state.stickers?.length);this.rememberScene();};updateScene();clearInterval(this.scenePoll);this.scenePoll=setInterval(updateScene,500);
      this.message('');
    }catch(error){this.message(error.message);this.viewport.textContent=error.message;}
    finally{this.composing=false;this.syncGenerate();if(this.pendingVisual){this.pendingVisual=false;void this.compose(true);}}
  }
  rememberScene(){if(!this.editor)return;const text=this.editor.snapshot(),sourceKey=JSON.stringify(this.source());if(this.state.scene?.text!==text||this.state.scene?.sourceKey!==sourceKey){this.state.scene={sourceKey,text};this.save();}}
  async composeForGeneration(config){
    if(this.composing)throw Error('The panorama canvas is still opening. Try again in a moment.');
    if(!this.editor)await this.compose();
    if(!this.editor)throw Error('Open the 360° canvas before generating.');
    const state=this.editor.snapshot(),source=this.sceneSource||this.compositionSource;
    const scene=await this.owner.fetch('/zura/studio/hdri/scene',{...source,state,width:config.width,height:config.height});
    const response=await this.owner.api.fetchApi(view(scene.file));if(!response.ok)throw Error('Could not read the composed panorama.');
    const reference=await this.uploadReference(new File([await response.blob()],'Panorama layout.png',{type:'image/png'}),scene.file.width||scene.width,scene.file.height||scene.height);
    return {...config,operation:'edit',editMainMissing:false,edit_area:null,references:[reference,...config.references.slice(1)]};
  }
  async useComposition(result){const response=await this.owner.api.fetchApi(view(result.file));if(!response.ok)throw Error('Could not read the composed panorama.');const ref=await this.uploadReference(new File([await response.blob()],'Panorama guide.png',{type:'image/png'}),result.file.width||result.width,result.file.height||result.height);await this.owner.setImageOperation('edit',{useCanvas:false});this.owner.imageIntent='hdri';this.owner.references=[ref];this.owner.editMainMissing=false;this.owner.imageArea?.reset();this.owner.$('shape').value='landscape';this.owner.$('width').value=result.width;this.owner.$('height').value=result.height;if(this.owner.models.some(model=>model.id==='klein9b'&&model.ready))this.owner.$('model').value='klein9b';this.owner.items.unshift({file:result.file,model:'Panorama guide',prompt:'Composed panorama'});this.owner.selectedImage=0;this.owner.save();this.owner.renderGallery();this.owner.render();this.message('Describe the surrounding scene, then generate to fill the missing areas.');}
  async prepareConfig(config){
    if(config.image_intent!=='hdri')return config;
    const pano360=config.model==='qwen21edit'&&this.owner.sharedImage?.active&&this.$('pano360')?.checked;
    const repair=klein(config.model)&&!this.owner.sharedImage?.active&&this.$('repair-wrap')?.checked;
    const environment=environmentGeneration(config);
    if(pano360){
      if(!this.owner.sharedImage.status?.qwenPanoramaAdapter)throw Error('Pano360 is unavailable. Clear the option for a standard Qwen edit, or choose Local with FLUX Klein.');
      if(environment.height%32)throw Error('For Pano360, choose a height in multiples of 32, such as 1024.');
    }
    const result=await this.composeForGeneration(environment);
    if(repair)result.hdri_repair_wrap=true;
    if(!result.hdri_prepared&&result.references[0]&&result.references[0].width!==2*result.references[0].height){const scene=await this.owner.fetch('/zura/studio/hdri/scene',{file:{...result.references[0],type:'input'},color_space:'srgb_display'});const response=await this.owner.api.fetchApi(view(scene.file));result.references=[await this.uploadReference(new File([await response.blob()],'Panorama layout.png',{type:'image/png'}),scene.file.width||scene.width,scene.file.height||scene.height),...result.references.slice(1)];result.edit_area=null;}
    if(pano360)result.loras=[{name:QWEN_ERP,strength:1}];
    if(klein(result.model)){
      const cloud=this.owner.sharedImage?.active;
      if(!cloud)await this.checkModels();
      const adapter=cloud?this.owner.sharedImage.status?.panoramaAdapter&&ERP:this.adapter;
      if(!adapter&&cloud)throw Error('The 360° panorama adapter is missing from Cloud. Choose another image model or use Local.');
      if(!adapter){this.setup.panel.open=true;throw Error('Install the 360° panorama adapter below, or choose another image model.');}
      if(!result.loras.some(lora=>lora.name.endsWith(ERP))){if(result.loras.length>=4)throw Error('Use at most three other LoRAs with the panorama adapter.');result.loras=[...result.loras,{name:adapter,strength:.9,confirm_unknown:true}];}
    }
    result.hdri_prepared=true;Object.assign(config,result);return config;
  }
  async outputDescriptor(item=this.owner.items[this.owner.selectedImage]){
    const sourceId=item?.hdri_source_id,serial=this.serial,state=JSON.stringify(this.state);
    if(!sourceId||item.source_hdr!==true||this.closed||this.owner.items[this.owner.selectedImage]!==item)throw Error('Select the imported HDRI before exporting its native lighting master.');
    if(this.loading||!this.editor)throw Error('Wait for the HDRI canvas to finish opening before exporting.');
    if(JSON.parse(this.editor.snapshot()).stickers?.length)throw Error('Generate the composed panorama before exporting it. The imported HDR master is retained.');
    const result=await this.owner.fetch('/zura/studio/hdri/export',{source_id:sourceId,...this.state,color_space:this.state.color_space});
    if(this.closed||this.owner.items[this.owner.selectedImage]!==item||item.hdri_source_id!==sourceId||this.serial!==serial||JSON.stringify(this.state)!==state)throw Error('The environment changed during export. Export the intended lighting master again.');
    if(result.source_id!==sourceId||result.source_hdr!==true||result.sampleType!=='float32'||result.bitDepth!==32||result.hasAlpha!==false||result.colour?.sceneLinear!==true||!['acescg','linear_rec709'].includes(result.colour.encoding)||result.file?.type!=='output'||!/^environment_[a-f0-9]{12}\.exr$/.test(result.file.filename||'')||result.file.subfolder!=='ZURA STUDIO/hdri'||!/^[a-f0-9]{64}$/.test(result.sha256||'')||!/^[a-f0-9]{64}$/.test(result.source_sha256||''))throw Error('The native HDRI export could not be verified. Its original is retained.');
    const descriptor={kind:'image',master:result.file,colour:result.colour,sampleType:'float32',bitDepth:32,hasAlpha:false,sha256:result.sha256,sourceId,sourceSha256:result.source_sha256};
    item.nativeHDRIOutput=descriptor;this.owner.save();return descriptor;
  }
  async export(){
    if(this.loading||!this.editor)return;
    this.$('export').disabled=true;this.message('Saving float EXR…');
    try{
      const selected=this.owner.items[this.owner.selectedImage];
      if(selected?.hdri_source_id&&selected.source_hdr===true){const descriptor=await this.outputDescriptor(selected),saved=await this.owner.fetch('/zura/studio/save-output',{assets:[descriptor.master]});this.$('download').href=this.owner.api.apiURL(view(descriptor.master));this.$('download').download=descriptor.master.filename;this.$('download').hidden=false;this.message(saved.saved?.[0]?'Saved to '+saved.saved[0]:'EXR ready to download.');return;}
      let source=this.source();const state=this.editor.snapshot(),native=JSON.parse(state);
      if(this.meta?.source_hdr){
        if(native.stickers?.length)throw Error('Generate the composed panorama before exporting it. The imported HDR master is kept at its original range.');
      }else{
        const config=this.owner.config(),scene=await this.owner.fetch('/zura/studio/hdri/scene',{...source,state,width:config.width,height:config.height,export:true});
        if(!scene.composition_file)throw Error('Restart ComfyUI after updating to export the full-resolution panorama.');
        source={file:scene.composition_file,color_space:'acescg'};
      }
      const result=await this.owner.fetch('/zura/studio/hdri/export',{...source,...this.state,color_space:source.color_space});
      const saved=await this.owner.fetch('/zura/studio/save-output',{assets:[result.file]});
      this.$('download').href=this.owner.api.apiURL(view(result.file));this.$('download').download=result.file.filename;this.$('download').hidden=false;
      this.message(saved.saved?.[0]?'Saved to '+saved.saved[0]:'EXR ready to download.');
    }catch(error){this.message(error.message);}finally{this.$('export').disabled=false;}
  }
  placeLight(event){if(!this.active()||!this.placing||this.meta?.is_erp===false)return;const image=event.target.closest('figure img');if(!image)return;event.preventDefault();event.stopImmediatePropagation();const rect=image.getBoundingClientRect(),ratio=image.naturalWidth/image.naturalHeight||2,width=Math.min(rect.width,rect.height*ratio),height=width/ratio,left=rect.x+(rect.width-width)/2,top=rect.y+(rect.height-height)/2,u=(event.clientX-left)/width,v=(event.clientY-top)/height;if(u<0||u>1||v<0||v>1)return;const light={id:crypto.randomUUID(),azimuth:u*360-180-this.state.yaw,elevation:90-v*180,radius:5,stops:6,color:[1,1,1]};this.state.lights.push(light);this.selected=light.id;this.placing=false;this.renderLights();this.changed();}
  open(){this.closed=false;this.sync();}
  close(){this.rememberScene();this.closed=true;this.sceneState=this.editor?.snapshot()||this.sceneState;this.editor?.dispose();this.editor=null;clearInterval(this.scenePoll);clearTimeout(this.debounce);this.setup.close();}
}
