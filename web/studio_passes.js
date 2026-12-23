import {attachmentFileURL,removableAttachment,setAttachmentThumbnail} from './studio_composer_patterns.js';
import {AlphaWorkspace} from './studio_alpha.js';
import {buildExtractPassesGraph,extractPassesOutput,passAvailability,passValidation,da3Selection,PASS_NAMES,APPLE_SIZES,DA3_SIZES} from './studio_passes_recipes.js';

const defaults={passes:['depth','normals','roto'],depthMethod:'da3',appleSize:'depthpro2-s',rotoMethod:'ltx',subject:'person',screen:'green'};

export class ExtractPassesWorkspace extends AlphaWorkspace {
  constructor(owner){
    super(owner,{key:'zura-extract-passes-v1',title:'Extract passes',kind:'passes'});
    this.page.classList.add('zpasses-page');
    this.$('empty').innerHTML='<strong>Extract passes for compositing</strong><span>Add a video and tick the passes you need.</span>';
    this.$('video').parentElement.setAttribute('aria-label','Source and pass previews');
    this.$('view').setAttribute('aria-label','Pass preview');
    this.$('bar').setAttribute('aria-label','Pass extraction progress');
    this.$('scale').setAttribute('aria-label','Pass processing resolution');
    this.$('view').innerHTML='<option value="source">Source</option><option value="depth">Depth</option><option value="normals">Normals</option><option value="roto">Roto</option><option value="matte">Roto matte</option><option value="preview">Cutout</option>';
    const toggle=(key,format)=>`<label class="zpasses-choice"><input type="checkbox" value="${key}" data-pass/><span>${PASS_NAMES[key]}<small data-format="${key}">${format}</small></span></label>`;
    this.page.querySelector('.zalpha-description').outerHTML=`<fieldset data-pass-controls class="zpasses-controls"><legend>Output passes</legend><div class="zpasses-list">
      <div class="zpasses-row">${toggle('depth','Float EXR')}
        <div class="zpasses-fields" data-depth-settings><select data-depth-method aria-label="Depth model"><option value="da3">Depth Anything 3</option><option value="apple">Apple Depth Pro 2</option></select>
          <select data-da3-size aria-label="Depth Anything 3 model size"></select>
          <select data-apple-size aria-label="Apple model size">${Object.entries(APPLE_SIZES).map(([id,name])=>`<option value="${id}">${name}</option>`).join('')}</select>
          <a data-apple-licence href="https://huggingface.co/apple/DepthPro2-S/blob/main/LICENSE" target="_blank" rel="noopener noreferrer">Non-commercial research</a></div></div>
      <div class="zpasses-row">${toggle('normals','16-bit PNG')}<span class="zpasses-model-name" data-normal-settings>NormalCrafter</span></div>
      <div class="zpasses-row">${toggle('roto','16-bit matte')}
        <div class="zpasses-fields" data-roto-settings><select aria-label="Roto method" data-roto-method><option value="ltx">LTX 2.5 Alpha Gen</option><option value="sam">SAM 3 · Subject mask</option><option value="corridor">CorridorKey 2.0</option><option value="matanyone">MatAnyone · First-frame mask</option></select>
          <label data-subject-label>Subject <input data-subject maxlength="180" placeholder="person"/></label>
          <label data-screen-label>Screen <select data-screen><option value="green">Green</option><option value="blue">Blue</option></select></label>
          <span data-mask-slot><button type="button" class="zc-attachment" data-add-mask><span>Add first-frame mask</span></button></span>
          <input type="file" data-mask-file accept="image/png,image/jpeg,image/webp" hidden/></div></div>
      </div></fieldset>`;
    this.$('add-mask').onclick=()=>this.$('mask-file').click();
    this.$('mask-file').onchange=event=>{
      event.stopPropagation();
      const file=event.target.files?.[0];event.target.value='';
      if(file)void this.uploadMask(file);
    };
    const {remove}=removableAttachment(this.$('add-mask'),'Remove first-frame mask',()=>{
      this.state.firstMask=null;this.save();this.message('');this.render();
    });
    remove.dataset.removeMask='';
    this.$('exports').querySelector('span').insertAdjacentHTML('beforebegin',Object.entries(PASS_NAMES).map(([id,label])=>`<a data-save-${id} download hidden>Save ${label.toLowerCase()} ${id==='depth'?'EXRs':'PNGs'}</a>`).join(''));
    this.page.querySelector('.zalpha-model').hidden=true;
    this.$('pass-controls').onchange=event=>{
      if(this.busy())return;
      this.state.passes=[...this.page.querySelectorAll('[data-pass]')].filter(input=>input.checked).map(input=>input.value);
      this.state.depthMethod=this.$('depth-method').value;
      if(event?.target===this.$('da3-size'))this.state.da3Size=event.target.value;
      this.state.appleSize=this.$('apple-size').value;
      this.state.rotoMethod=this.$('roto-method').value;
      this.state.subject=this.$('subject').value;
      this.state.screen=this.$('screen').value;
      this.updateAvailability();this.message('');this.save();this.render();
    };
    this.render();
  }
  async uploadMask(file){
    if(this.busy()||!this.source)return;
    const revision=++this.revision,frame=this.state.startFrame,source=this.source;
    const controller=new AbortController();this.uploadController=controller;this.picking=true;this.render();
    try{
      const body=new FormData();body.append('file',file,file.name);
      const response=await this.api.fetchApi('/zura/studio/upload?kind=image',{method:'POST',body,signal:controller.signal,timeoutMs:null});
      const asset=await response.json();if(!response.ok||!asset.file)throw Error(asset.error||'Could not load the mask.');
      if(revision!==this.revision||this.disposed)return;
      if(asset.width!==source.width||asset.height!==source.height)throw Error(`Use a ${source.width} × ${source.height} black-and-white mask for frame ${frame}.`);
      this.state.firstMask={file:asset.file,name:file.name,source:source.path,frame};
      this.message('');this.save();
    }catch(error){if(revision===this.revision&&!this.disposed)this.message(error.message);}
    finally{if(revision===this.revision&&!this.disposed){this.picking=false;this.uploadController=null;this.render();}}
  }
  initialFrameCount(frames){return Math.min(145,frames);}
  sourceOptions(){
    return {...super.sourceOptions(),passes:this.state.passes??defaults.passes,
      depthMethod:this.state.depthMethod??defaults.depthMethod,
      da3Size:Object.hasOwn(DA3_SIZES,this.state.da3Size)?this.state.da3Size:undefined,
      appleSize:this.state.appleSize??defaults.appleSize,rotoMethod:this.state.rotoMethod??defaults.rotoMethod,
      subject:this.state.subject??defaults.subject,screen:this.state.screen??defaults.screen};
  }
  config(){return {...super.config(),...this.sourceOptions(),firstMask:this.state.firstMask??null};}
  runLabel(){return 'Extracting passes';}
  actionLabel(){return 'Extract passes';}
  validation(config){return this.creditMode?'':passValidation(config);}
  buildGraph(config){return buildExtractPassesGraph(config,this.modelInfo);}
  parseOutput(entry,config){return extractPassesOutput(entry,config);}
  resultView(){return ['depth','normals','roto','preview','matte'].find(role=>this.result?.[role])||'source';}
  resultMessage(){
    const completed=Object.keys(this.result?.passFiles||{});
    if(this.result?.alpha)completed.push('roto');
    const missing=this.result.config.passes.filter(kind=>!completed.includes(kind)).map(kind=>PASS_NAMES[kind]);
    return missing.length?`Ready to save. Missing ${missing.join(', ')}.`:'Passes ready. Use View to inspect them or save the frames below.';
  }
  updateAvailability(){
    const config=this.config();
    this.singleFrame=config.frameCount===1;
    this.availability=this.modelInfo?passAvailability(config,this.modelInfo):null;
    const missing=this.availability?.missing||[];
    this.modelDownloads.setMissingContext('extract_passes',missing);
    this.$('model-downloads').hidden=!missing.length;
    return this.availability;
  }
  async checkModels(){
    const revision=++this.modelRevision;
    try{
      const info=await this.fetch('/object_info');
      if(this.disposed||revision!==this.modelRevision)return null;
      this.modelInfo=info;const availability=this.updateAvailability();this.render();return availability;
    }catch(error){
      if(!this.disposed&&revision===this.modelRevision){this.modelInfo=null;this.availability=null;this.message('Could not check the pass models. Check the ComfyUI connection.');this.render();}
      return null;
    }
  }
  renderDepthSize(config){
    const select=this.$('da3-size');
    select.hidden=config.depthMethod==='apple'||!!this.creditMode;
    if(select.hidden)return;
    const {size,installed}=da3Selection(this.modelInfo,config.da3Size,config.frameCount);
    const singleOnly=size==='large'&&config.frameCount!==1;
    const choices=[...installed,size,!!this.modelInfo,singleOnly].join('/');
    if(select.dataset.choices!==choices){
      select.replaceChildren();
      for(const [id,name] of Object.entries(DA3_SIZES)){
        if(!installed.includes(id)&&id!==size)continue;
        const option=select.ownerDocument.createElement('option');
        option.value=id;option.disabled=!installed.includes(id);option.textContent=name;
        if(option.disabled&&this.modelInfo)option.textContent+=singleOnly?' · Single frame only':' · Unavailable';
        if(!this.modelInfo&&!config.da3Size)option.textContent='Checking models…';
        select.append(option);
      }
      select.dataset.choices=choices;
    }
    select.value=size;
    select.disabled=!installed.length;
  }
  render(){
    if(this.modelInfo&&this.singleFrame!==(this.state.frameCount===1))this.updateAvailability();
    super.render();
    const controls=this.$('pass-controls');if(!controls)return;
    const config=this.config();
    controls.hidden=!!this.creditMode;controls.disabled=this.busy();
    for(const check of controls.querySelectorAll('[data-pass]'))check.checked=config.passes.includes(check.value);
    this.page.querySelector('[data-format="depth"]').textContent=config.depthMethod==='apple'?'EXR · metres':'EXR · relative';
    for(const option of this.$('view').options)option.hidden=option.value!=='source'&&!this.result?.[option.value];
    this.$('depth-method').value=config.depthMethod;this.$('apple-size').value=config.appleSize;
    this.$('depth-settings').hidden=!config.passes.includes('depth');
    this.renderDepthSize(config);
    this.$('apple-size').hidden=this.$('apple-licence').hidden=config.depthMethod!=='apple';
    this.$('normal-settings').hidden=!config.passes.includes('normals');
    const mask=config.firstMask?.frame===config.startFrame&&config.firstMask?.source===config.source?config.firstMask:null;
    this.$('mask-slot').hidden=config.rotoMethod!=='matanyone';
    const maskButton=this.$('add-mask');
    maskButton.querySelector('span').textContent=mask?'First-frame mask':'Add first-frame mask';
    maskButton.title=mask?.name||'Add a black-and-white mask for the first selected frame';
    maskButton.classList.toggle('has-media',!!mask);
    setAttachmentThumbnail(maskButton,mask?attachmentFileURL(this.api,{file:mask.file,type:'input'}):null);
    this.$('add-mask').disabled=!this.source||this.busy();
    this.$('remove-mask').hidden=!mask;
    this.$('roto-method').value=config.rotoMethod;
    if(this.$('subject')!==this.page.ownerDocument.activeElement)this.$('subject').value=config.subject;this.$('screen').value=config.screen;
    this.$('roto-settings').hidden=!config.passes.includes('roto');
    this.$('subject-label').hidden=config.rotoMethod!=='sam';
    this.$('screen-label').hidden=config.rotoMethod!=='corridor';
  }
  renderExports(){
    super.renderExports();
    const result=this.result,files=result?.passFiles||{};
    this.$('exports').hidden=!result?.alpha&&!Object.keys(files).length;
    for(const kind of Object.keys(PASS_NAMES)){
      const link=this.$('save-'+kind);if(!link)continue;
      const file=files[kind];link.hidden=!file;
      link.textContent='Save '+PASS_NAMES[kind].toLowerCase()+' '+(result?.config?.sharedPass===kind?'ProRes MOV':kind==='depth'?'EXRs':'PNGs');
      if(file){link.href=this.fileURL(file);link.download=file.filename;}else link.removeAttribute('href');
    }
  }
}
