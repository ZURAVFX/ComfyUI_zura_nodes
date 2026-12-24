import {AlphaWorkspace} from './studio_alpha.js';
import {h3QualitySlider,h3Steps} from './studio_h3_quality.js';
import {attachmentFileURL,removableAttachment,setAttachmentThumbnail} from './studio_composer_patterns.js';
import {buildFaceFixGraph,faceFixAvailability,faceFixOutput,faceFixValidation,faceFixFrameLimit,FACE_FIX_MAX_FRAMES} from './studio_face_fix_recipe.js';

export class FaceFixWorkspace extends AlphaWorkspace {
  // The local saver still writes an MP4 when there was no eligible face.
  // Keep that copy out of the result picker and downstream delivery, including
  // when restoring a saved workspace created before this check.
  set result(take){
    this.unchanged=!take?.config?.comfyCredits&&/^(?:No distant faces on this track\.|Repaired 0 of \d+ frames\.)/.test(take?.report||'');
    this.faceResult=this.unchanged?null:take;
  }
  get result(){return this.faceResult;}
  constructor(owner){
    super(owner,{key:'zura-face-fix-v1',title:'Face Fix',kind:'face_fix'});
    this.page.classList.add('zface-fix-page');
    this.$('empty').innerHTML='<strong>Restore small, blurry faces</strong><span>Add a finished clip and a sharp close-up of the same person.</span>';
    this.$('video').parentElement.setAttribute('aria-label','Face Fix source and result');
    this.$('view').setAttribute('aria-label','Face Fix preview');
    this.$('bar').setAttribute('aria-label','Face Fix progress');
    this.$('view').innerHTML='<option value="source">Source</option><option value="repaired">Repaired</option>';
    this.page.querySelector('.zalpha-description').textContent='Choose a portrait with a similar angle and expression. Check blinks and smiles in the result.';
    this.page.querySelector('.zalpha-scale').hidden=true;
    this.page.querySelector('.zalpha-model').textContent='MiniMax H3 · Ref2VA';
    this.quality=h3QualitySlider(h3Steps(this.state.steps),steps=>{
      if(this.busy())return;
      this.state.steps=h3Steps(steps);
      this.save();this.message('');this.render();
    },this.page.ownerDocument);
    this.page.querySelector('.zalpha-model').insertAdjacentHTML('beforebegin','<details class="zc-tool-popup" data-quality-menu><summary data-quality-label></summary><div class="zc-tool-panel" data-quality-panel></div></details>');
    this.$('quality-panel').append(this.quality);
    this.$('quality-menu').onkeydown=event=>{
      if(event.key!=='Escape')return;
      this.$('quality-menu').open=false;this.$('quality-label').focus();event.stopPropagation();
    };
    this.page.querySelector('.zalpha-scale').insertAdjacentHTML('afterend','<label class="zc-tool" title="Use the original performance as a guide. This can make the repair much subtler."><input type="checkbox" data-preserve-expression> Preserve expression</label>');
    this.$('preserve-expression').onchange=event=>{
      if(this.busy())return;
      this.state.preserveExpression=event.target.checked;this.save();
      this.message(event.target.checked?'Preserve expression keeps more of the original face. The repair may be subtle.':'The portrait guides the repair. Check blinks and smiles.');
      this.render();
    };
    this.$('source-meta').insertAdjacentHTML('beforebegin','<button type="button" class="zc-attachment" data-add-portrait><span>Add portrait</span></button><input type="file" data-portrait-file accept="image/png,image/jpeg,image/webp" hidden/>');
    this.$('generate').insertAdjacentHTML('beforebegin','<label class="zc-tool">Face track <input type="number" min="0" max="7" step="1" data-face-track aria-label="Tracked face index" title="SAM face track index: try 0 first, then another index for a different face" style="width:3.3rem"/></label>');
    const portrait=this.$('add-portrait');
    portrait.onclick=()=>this.$('portrait-file').click();
    this.$('portrait-file').onchange=event=>{
      const file=event.target.files?.[0];event.target.value='';
      if(file)void this.uploadPortrait(file);
    };
    const {remove}=removableAttachment(portrait,'Remove portrait',()=>{this.state.portrait=null;this.save();this.message('');this.render();});
    remove.dataset.removePortrait='';
    this.$('face-track').onchange=event=>{if(!this.busy()){this.state.faceIndex=event.target.value===''?0:Number(event.target.value);this.save();this.message('');this.render();}};
    this.$('exports').innerHTML='<a data-save-face download hidden>Save repaired video</a><span>Source dimensions and frame rate</span>';
    if(this.unchanged){this.state.view='source';this.message(this.resultMessage());}
    this.render();
  }
  async uploadPortrait(file){
    if(this.busy()||this.disposed)return;
    const revision=++this.revision,controller=new AbortController();
    this.uploadController=controller;this.picking=true;this.message('');this.render();
    try{
      const body=new FormData();body.append('file',file,file.name);
      const response=await this.api.fetchApi('/zura/studio/upload?kind=image',{method:'POST',body,signal:controller.signal,timeoutMs:null});
      const asset=await response.json();if(!response.ok||!asset.file)throw Error(asset.error||'Could not load the portrait.');
      if(revision!==this.revision||this.disposed)return;
      this.state.portrait={file:asset.file,name:file.name};this.save();
    }catch(error){if(revision===this.revision&&!this.disposed)this.message(error.message);}
    finally{if(revision===this.revision&&!this.disposed){this.picking=false;this.uploadController=null;this.render();}}
  }
  fullClip(){
    if(!this.source||this.busy())return;
    const limit=faceFixFrameLimit(this.source.width,this.source.height);
    if(this.source.frames>limit||this.source.frames<5){
      this.message(this.validation({...this.config(),startFrame:0,frameCount:this.source.frames}));
      return;
    }
    super.fullClip();
  }
  faceOptions(){return {faceIndex:this.state.faceIndex??0,preserveExpression:this.state.preserveExpression===true,steps:h3Steps(this.state.steps)};}
  sourceOptions(){return {...super.sourceOptions(),portrait:this.state.portrait??null,...this.faceOptions()};}
  initialFrameCount(frames){
    return Math.min(frames,Math.max(5,faceFixFrameLimit(this.source.width,this.source.height)));
  }
  config(){return {...super.config(),reference:this.state.portrait??null,...this.faceOptions()};}
  runLabel(){return 'Restoring face';}
  actionLabel(){return 'Fix face';}
  validation(c){return faceFixValidation(c);}
  buildGraph(c){return buildFaceFixGraph(c,this.modelInfo);}
  parseOutput(entry,c){return faceFixOutput(entry,c);}
  resultView(){return this.unchanged?'source':'repaired';}
  resultMessage(){
    if(this.unchanged)return 'Video unchanged. No small face was found on this track. Try another face track or use a wider shot.';
    return (this.result?.report||'Done.')+' Switch between Source and Repaired to check the result.';
  }
  updateAvailability(){
    this.checkedSteps=h3Steps(this.state.steps);
    this.checkedPreserve=this.state.preserveExpression===true;
    this.availability=faceFixAvailability(this.modelInfo,this.checkedSteps,this.checkedPreserve);
    const route=this.checkedSteps===40?'h3_reference_core_full':'face_fix';
    this.modelDownloads.setMissingContext(route,this.availability.missing,'Face Fix');
    this.$('model-downloads').hidden=this.availability.ready;
  }
  async checkModels(){
    const revision=++this.modelRevision;
    try{
      const info=await this.fetch('/object_info');if(this.disposed||revision!==this.modelRevision)return null;
      this.modelInfo=info;this.updateAvailability();this.render();return this.availability;
    }catch(error){
      if(!this.disposed&&revision===this.modelRevision){this.modelInfo=null;this.availability=null;this.message('Could not check the Face Fix models. Check the ComfyUI connection.');this.render();}
      return null;
    }
  }
  renderExports(){
    const link=this.$('save-face');if(!link){super.renderExports();return;}
    const file=this.result?.repaired;this.$('exports').hidden=link.hidden=!file;
    if(file){link.href=this.fileURL(file);link.download=file.filename;}else link.removeAttribute('href');
  }
  render(){
    super.render();
    const portrait=this.$('add-portrait');if(!portrait)return;
    const config=this.config(),busy=this.busy();
    if(this.modelInfo&&(this.checkedSteps!==config.steps||this.checkedPreserve!==config.preserveExpression))this.updateAvailability();
    this.quality.value=config.steps;this.quality.disabled=busy;
    this.$('quality-label').textContent=(config.steps===40?'Full':'Turbo')+' · '+config.steps+' steps';
    if(busy)this.$('quality-menu').open=false;
    portrait.querySelector('span').textContent=config.reference?'Replace portrait':'Add portrait';
    portrait.classList.toggle('has-media',!!config.reference);
    portrait.disabled=busy;
    this.$('remove-portrait').hidden=!config.reference;
    this.$('remove-portrait').disabled=busy;
    setAttachmentThumbnail(portrait,config.reference?attachmentFileURL(this.api,{file:config.reference.file,type:'input'}):null);
    this.$('face-track').value=String(config.faceIndex);this.$('face-track').disabled=busy;
    const preserve=this.$('preserve-expression');
    preserve.checked=config.preserveExpression;preserve.disabled=busy;
    const limit=this.source?faceFixFrameLimit(config.sourceWidth,config.sourceHeight):FACE_FIX_MAX_FRAMES;
    this.$('count').min='5';
    this.$('count').max=String(this.source?Math.min(limit,config.sourceFrames-config.startFrame):limit);
    this.$('start').max=String(Math.max(0,(config.sourceFrames||0)-5));
    this.$('full-clip').hidden=!this.source||config.sourceFrames>limit||config.sourceFrames<5;
    if(this.source)this.$('selection-range').textContent=limit<5?'Choose a lower resolution':
      `${config.frameCount} frames · ${(config.frameCount/this.fps()).toFixed(2)}s · ${limit} frames max`;
    this.$('size').hidden=true;
  }
}
