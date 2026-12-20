import {workspaceStorage} from './studio_storage.js';
import {activeStudioMode,studioModeAdapter,isNativeVideoSource} from './studio_mode_adapters.js';
import {LTXHDRDelivery,hdrDeliveryProgress} from './studio_ltx_delivery.js';
import {nativeHDRRoute} from './studio_hdr_capabilities.js';
import {deliveryVideoColour} from './studio_delivery_formats.js';

const KEY='zura-studio-colour-delivery-v1',RECORDS='zura-studio-hdr-deliveries-v1';
const HDR_SPACES=new Set(['acescg','acescct','linear_rec709','hlg_rec2020','pq_rec2020','pq_display_p3']);
const SDR_SPACES=new Set(['srgb_display','rec709_oetf','rec709_gamma24']);
const FORMATS=new Set(['hlg_video','hlg_and_exr','acescg_exr']);
const fileKey=file=>file?.filename?`${file.type||'output'}:${typeof file.subfolder==='string'?file.subfolder.replaceAll('\\','/'):''}/${file.filename}`:'';
const read=(storage,key,fallback)=>{try{return JSON.parse(storage.getItem(key))||fallback;}catch{return fallback;}};
const isFile=file=>file?.type==='output'&&typeof file.filename==='string';
const hdrSpace=value=>typeof value==='string'&&(HDR_SPACES.has(value.toLowerCase())||/acescg|acescct|linear|rec\.?2020|2084|hlg|\bpq\b/i.test(value));
const activeJob=w=>!!(w?.busy===true||w?.imageLayers?.busy||w?.job||w?.pendingSubmission||w?.submitting||w?.uploading||w?.picking||w?.exporting||w?.toolJob||w?.project?.phase==='working'||w?.hdrOutput?.busy||w?.hdrDelivery?.busy);

export function studioInputDescription(source){
  let value=source?.colour?.encoding||source?.resolved_colour||source?.colour_space||source?.native_hdr?.colour_space||source?.native_hdr_video?.colour_space||'';
  if(['','auto','unknown'].includes(value))value=({'arib-std-b67':'hlg_rec2020',smpte2084:'pq_rec2020',bt709:'rec709_oetf','iec61966-2-1':'srgb_display'})[source?.transfer]||value;
  const working=source?.colour?.ocioWorkingSpace||'';
  const space=HDR_SPACES.has(value)?value:SDR_SPACES.has(value)?value:value==='auto'&&(source?.native_hdr||source?.native_hdr_video)?'auto':'';
  // A retained FLOAT/EXR asset is storage, not dynamic-range authority.
  const explicitSDR=SDR_SPACES.has(value)&&source?.colour?.sceneLinear!==true&&!hdrSpace(working);
  const hdr=!explicitSDR&&!!(hdrSpace(value)||hdrSpace(working)||source?.native_hdr||source?.native_hdr_video||source?.colour?.sceneLinear===true);
  return {input:hdr?'hdr':'sdr',space:space||(!hdr?'srgb_display':''),detected:!!value||!!working};
}

export function studioHDRDescriptor(raw,record){
  if(record?.state!=='complete')return null;
  const files=record.take?.hdrFiles||[],master=files.find(f=>/\.(zip|exr)$/i.test(f.filename||''))||files.find(f=>/\.(mov|mp4)$/i.test(f.filename||''));
  if(!isFile(master))return null;
  return {kind:/\.(zip|exr)$/i.test(master.filename)?'hdr_sequence':'video',master,
    preview:record.take.original?.preview||raw.preview||raw.original||raw.master,colour:/\.(zip|exr)$/i.test(master.filename)?{encoding:'acescg',sceneLinear:true}:deliveryVideoColour(master,record.take),
    ...(record.take.alphaAssociation==='straight'?{alpha:'straight'}:{}),
    ...(record.take.config?.ae_frame_contract?{fps:record.take.config.ae_frame_contract.frameRate.numerator/record.take.config.ae_frame_contract.frameRate.denominator}:{})};
}

/** One visible delivery choice. Generated SDR and converted HDR remain separate masters. */
export class StudioDeliveryControls {
  constructor(root,api,owner,settings){
    this.root=root;this.api=api;this.owner=owner;this.settings=settings;this.storage=workspaceStorage(owner);
    const saved=read(this.storage,KEY,{});this.output=saved.output==='hdr'?'hdr':'sdr';this.inputOverrides=saved.inputs||{};this.hdrFormat=FORMATS.has(saved.hdrFormat)?saved.hdrFormat:'hlg_and_exr';
    this.records=read(this.storage,RECORDS,{});this.bound=new WeakSet();this.configured=new WeakSet();this.readingOutput=false;this.closed=false;
    const doc=root.ownerDocument,style=doc.createElement('link');style.rel='stylesheet';style.href=new URL('./studio_delivery_controls.css',import.meta.url).href;doc.head.append(style);
    this.element=doc.createElement('section');this.element.className='zc-delivery-controls';this.element.setAttribute('aria-label','Input and output colour');
    this.element.innerHTML='<label>Input:<select data-delivery-input aria-label="Input range"><option value="sdr">SDR</option><option value="hdr">HDR</option></select></label><label>Output:<select data-delivery-output aria-label="Output range"><option value="sdr">SDR</option><option value="hdr">HDR</option></select></label><details data-delivery-space-wrap hidden><summary>Source colour</summary><label>Colour space<select data-delivery-space aria-label="Actual source colour space"><option value="">Choose source colour space</option><option value="srgb_display">sRGB</option><option value="rec709_oetf">Rec.709</option><option value="rec709_gamma24">Rec.709 gamma 2.4</option><option value="acescg">ACEScg</option><option value="acescct">ACEScct</option><option value="linear_rec709">Linear Rec.709</option><option value="hlg_rec2020">Rec.2020 HLG</option><option value="pq_rec2020">Rec.2020 PQ</option></select></label></details><span data-delivery-display></span><span data-delivery-status role="status" aria-live="polite"></span><button type="button" data-delivery-cancel hidden>Cancel HDR</button><span data-delivery-files></span>';
    root.querySelector('.gs-top').after(this.element);const fields=new Map([...this.element.querySelectorAll('*')].flatMap(node=>[...node.attributes].filter(attribute=>attribute.name.startsWith('data-delivery-')).map(attribute=>[attribute.name.slice(14),node])));this.$=key=>fields.get(key)||null;this.displayHost=this.$('display');
    this.outputChoice=this.$('output').closest('label');this.outputChoice.classList.add('zc-output-choice');
    const p3=doc.createElement('option');p3.value='pq_display_p3';p3.textContent='Display P3 PQ';this.$('space').append(p3);
    this.$('space-wrap').querySelector('summary').textContent='Advanced';this.sourceSpaceRow=this.$('space').closest('label');
    this.advancedPanel=doc.createElement('div');this.advancedPanel.className='zc-delivery-advanced-panel';this.$('space-wrap').append(this.advancedPanel);this.advancedPanel.append(this.sourceSpaceRow);
    this.$('input').onchange=()=>this.changeInput(this.$('input').value);
    this.$('space').onchange=()=>this.changeInput(this.$('input').value,this.$('space').value);
    this.$('output').value=this.output;this.$('output').onchange=()=>{if(this.aeTransfer){this.$('output').value=this.output;return;}this.output=this.$('output').value;this.save();this.sync();if(this.output==='hdr'&&!this.workspace()?.deferHDRSelection)void this.convertCurrent();};
    this.$('cancel').onclick=()=>this.cancel();
    this.progressHost=doc.createElement('dialog');this.progressHost.dataset.deliveryProgress='';this.progressHost.hidden=true;
    this.progressHost.setAttribute('aria-labelledby','zc-hdr-progress-title');
    this.progressHost.innerHTML='<div class="zc-hdr-progress-heading"><strong id="zc-hdr-progress-title">Convert to HDR</strong><button type="button" data-delivery-dismiss autofocus>Minimise</button></div><small data-delivery-result hidden></small><ol data-delivery-stages aria-label="HDR conversion stages"></ol><progress data-delivery-bar aria-label="HDR conversion progress"></progress><span data-delivery-detail role="status" aria-live="polite"></span><small data-hdr-elapsed aria-hidden="true"></small><div class="zc-hdr-progress-actions"><button type="button" data-delivery-progress-cancel>Cancel conversion</button><button type="button" data-delivery-retry hidden>Retry HDR</button></div>';
    root.append(this.progressHost);
    const dismiss=()=>{this.progressDismissed=true;this.renderProgress();};
    this.progressHost.querySelector('[data-delivery-dismiss]').onclick=dismiss;
    this.progressHost.addEventListener('cancel',event=>{event.preventDefault();dismiss();});
    this.progressHost.querySelector('[data-delivery-progress-cancel]').onclick=()=>this.cancel();
    this.progressHost.querySelector('[data-delivery-retry]').onclick=()=>{const mode=activeStudioMode(this.owner),raw=this.raw(mode);if(this.output==='hdr'&&mode===this.activeMode&&fileKey(raw?.master)===fileKey(this.progressResult))void this.convertCurrent();};
    this.progressToggle=doc.createElement('button');this.progressToggle.type='button';this.progressToggle.textContent='HDR progress';this.progressToggle.hidden=true;this.progressToggle.onclick=()=>{this.progressDismissed=false;this.renderProgress();};this.element.append(this.progressToggle);
    this.cancellationNotice=doc.createElement('p');this.cancellationNotice.className='zc-hdr-notice';this.cancellationNotice.setAttribute('role','status');this.cancellationNotice.hidden=true;root.append(this.cancellationNotice);
    // Source interpretation is automatic. Export options live in Output settings.
    this.$('input').closest('label').remove();this.$('space-wrap').remove();
    this.delivery=new LTXHDRDelivery(api,{storage:this.storage,key:'zura-shared-hdr-delivery',onUpdate:job=>this.onUpdate(job),onComplete:take=>this.onComplete(take)});
    const show=owner.show;owner.show=(...args)=>{const result=show.apply(owner,args);this.sync();return result;};
    const close=owner.close;if(typeof close==='function')owner.close=(...args)=>{this.close();return close.apply(owner,args);};
    queueMicrotask(()=>{if(!this.closed){this.sync();this.delivery.resume();this.resumeImageVerification();}});
  }
  save(){try{this.storage.setItem(KEY,JSON.stringify({output:this.output,hdrFormat:this.hdrFormat,inputs:this.inputOverrides}));this.storage.setItem(RECORDS,JSON.stringify(Object.fromEntries(Object.entries(this.records).slice(-40))));}catch{}}
  setHDRFormat(value){if(!FORMATS.has(value)||this.aeTransfer==='float32'&&value!=='acescg_exr')return;this.hdrFormat=value;this.save();this.sync();}
  setAETransfer(precision){
    if(!['sdr8','prores12','float32'].includes(precision))throw Error('The AE transfer precision is unavailable.');
    if(!this.aeTransfer)this.aePreviousOutput={output:this.output,hdrFormat:this.hdrFormat};
    this.aeTransfer=precision;
    this.output=precision==='float32'?'hdr':'sdr';
    if(precision==='float32')this.hdrFormat='acescg_exr';
    if(this.settings.exrSelect){this.settings.exrSelect.value=this.settings.exrStorage('acescg_exr');this.settings.exrSelect.disabled=precision==='float32';}
    if(this.settings.hdrFormatSelect){this.settings.hdrFormatSelect.value=this.hdrFormat;this.settings.hdrFormatSelect.disabled=precision==='float32';}
    this.sync();
  }
  endAETransfer(){
    if(!this.aeTransfer)return;
    this.aeTransfer=null;
    if(this.aePreviousOutput){this.output=this.aePreviousOutput.output;this.hdrFormat=this.aePreviousOutput.hdrFormat;}
    this.aePreviousOutput=null;
    if(this.settings.exrSelect){this.settings.exrSelect.value=this.settings.exrStorage('acescg_exr');this.settings.exrSelect.disabled=false;}
    if(this.settings.hdrFormatSelect){this.settings.hdrFormatSelect.value=this.hdrFormat;this.settings.hdrFormatSelect.disabled=false;}
    this.sync();
  }
  mountAdvanced(exrLabel,formatLabel,note){const doc=this.root.ownerDocument,details=doc.createElement('details'),summary=doc.createElement('summary');summary.textContent='File settings';details.append(summary,exrLabel,formatLabel);if(note)details.append(note);this.settings.form.querySelector('.zc-output-actions').before(details);this.hasExportAdvanced=true;}
  workspace(mode=activeStudioMode(this.owner)){return mode==='switch_x'?this.owner.switchX:studioModeAdapter(mode)?.resolveWorkspace(this.owner);}
  source(w){
    const ae=this.owner.studio?.aeBridge?.source;if(ae)return ae;
    if(w===this.owner){const source=w.references?.[0];return source?.processingView?.originalSource||source?.originalSourceMetadata||source||null;}
    if(w&&w===this.owner.studio?.hdrTool){
      const kind=w.$('source-kind').value;
      const selected=w.outputRef||w.output;
      if(kind==='output'&&selected){const native=w.$('mode').value==='native';return {...w.sourceInfo,file:selected,colour_space:native?(w.$('colour')?.value||'auto'):'srgb_display',...(native?{native_hdr:{colour_space:w.$('colour')?.value||'auto'}}:{})};}
      if(kind==='sequence')return w.sequenceAsset||null;
      if(kind==='own')return w.ownAsset||null;
      if(kind==='upload')return w.getSource?.()||null;
    }
    const source=w?.sourceInfo||w?.source||w?.sequenceAsset||w?.getSource?.()||w?.state?.sourceInfo||w?.state?.source||w?.assets?.first||w?.assets?.images?.[0]||w?.project?.source||null;
    return source?.processingView?.originalSource||source;
  }
  sourceKey(w){const s=this.source(w);return typeof s==='string'?s:s?.manifest?.relativePath||s?.studioAsset?.id||s?.studioAssetId||s?.master?.asset_id||s?.id||s?.path||(typeof s?.file==='string'?s.file:fileKey(s?.file))||fileKey(s)||'';}
  input(w){
    const source=this.source(w),ae=this.owner.studio?.aeBridge?.source;
    // Native movie transfers enter the editor through its normal movie loader.
    // The AE working profile describes the captured samples; the editor has a
    // separate, inspected input-space choice for processing this movie in SDR.
    if(this.output==='sdr'&&source===ae&&isNativeVideoSource(ae)&&SDR_SPACES.has(ae.mediaInfo?.resolved_colour)){
      return studioInputDescription({resolved_colour:ae.mediaInfo.resolved_colour});
    }
    const detected=studioInputDescription(source),declared=w?.state?.sourceColour;
    if(!detected.detected&&(HDR_SPACES.has(declared)||SDR_SPACES.has(declared))){
      detected.input=HDR_SPACES.has(declared)?'hdr':'sdr';detected.space=declared;
    }
    const override=!ae&&this.inputOverrides[this.sourceKey(w)];
    return override?{...detected,...override}:detected;
  }
  changeInput(input,space){
    const mode=activeStudioMode(this.owner),w=this.workspace(mode),key=this.sourceKey(w);if(!key||activeJob(w)||this.isBusyFor(mode))return;
    if(this.owner.studio?.aeBridge?.source)return this.message('Input colour follows the After Effects source interpretation');
    if(w===this.owner&&w.references?.[0]?.processingView?.originalSource)return this.message('Source colour follows the retained original. Re-import it with the correct colour interpretation to change this setting.');
    const prior=this.input(w);space=space??(input===prior.input?prior.space:input==='sdr'?'srgb_display':'');
    this.inputOverrides[key]={input,space};this.save();
    if(w?.state&&space){w.state.sourceColour=space;w.state.sourceColourConfirmed=true;}
    const select=w?.$?.('colour');if(select&&space)select.value=space;
    w?.save?.();this.sync();
  }
  configure(w,config,mode){
    const input=this.input(w);
    const native=this.usesNativeHDR(mode,w,config);
    const inferenceView=!native&&mode!=='hdr'&&(this.owner.studio?.aeBridge?.source?.processingInput?.precision?.sourceBitDepth===8||config.processingView?.kind==='sdr8_inference'||mode==='image'&&w?.references?.[0]?.processingView?.kind==='sdr8_inference');
    const result={...config,studioDelivery:{schemaVersion:1,input:input.input,inputColourSpace:input.space,output:this.output,hdrFormat:this.hdrFormat,...(inferenceView?{processingColourSpace:'srgb_display'}:{})},exr_storage:this.settings.exrStorage(this.hdrFormat)};
    if(!inferenceView&&input.space&&'sourceColour' in result)result.sourceColour=input.space;
    if(mode==='frames')result.hdrOutput=this.output==='hdr'||input.input==='hdr'?this.hdrFormat:'sdr';
    // Remove retains its original mask/clean-frame repair. SDR-to-HDR is a
    // separate delivery after the complete SDR repair, rather than a tag.
    if((mode==='paintout'&&!this.owner.plate?.propagation()||mode==='watermark')&&(input.input==='sdr'||inferenceView))Object.assign(result,{colourPipeline:'sdr_sdr',processingSpace:'SDR (sRGB)',outputMode:'SDR video'});
    if((mode==='paintout'&&!this.owner.plate?.propagation()||mode==='watermark')&&input.input==='hdr'&&!inferenceView)Object.assign(result,{colourPipeline:'hdr_hdr',processingSpace:'HDR (ACEScct)',outputMode:'EXR + HLG video',exrPrecision:result.exr_storage==='float32'?'float32':'float16'});
    if(native&&(mode==='paintout'||mode==='watermark'))Object.assign(result,{colourPipeline:'hdr_hdr',processingSpace:'HDR (ACEScct)',outputMode:({'acescg_exr':'EXR sequence','hlg_video':'HLG video'})[this.hdrFormat]||'EXR + HLG video',exrPrecision:result.exr_storage==='float32'?'float32':'float16'});
    return result;
  }
  bindConfig(target,mode,workspace=target){
    if(!target||this.configured.has(target)||typeof target.config!=='function')return;
    const original=target.config;target.config=(...args)=>this.configure(workspace,original.apply(target,args),mode);this.configured.add(target);
  }
  raw(mode){
    if(mode==='switch_x'){
      const result=this.owner.switchX?.result;
      return isFile(result?.master)?{kind:'video',...result}:null;
    }
    const adapter=studioModeAdapter(mode);if(!adapter)return null;
    this.readingOutput=true;try{return adapter.getSelectedOutput(this.owner);}finally{this.readingOutput=false;}
  }
  resultKey(mode,raw,format=this.hdrFormat){return raw?.master?`${mode}:${fileKey(raw.master)}:${format}`:'';}
  recordFor(mode,raw){const key=this.resultKey(mode,raw);if(this.aeTransfer==='float32')return this.records[key+':float32'];const exact=this.records[key];if(exact)return exact;const prefix=`${mode}:${fileKey(raw?.master)}:`;return Object.entries(this.records).find(([key,record])=>key.startsWith(prefix)&&record.state==='complete')?.[1];}
  alreadyHDR(raw){if(SDR_SPACES.has(raw?.colour?.encoding)&&raw?.colour?.sceneLinear===false)return false;return raw?.kind==='hdr_sequence'||hdrSpace(raw?.colour?.encoding)||raw?.colour?.sceneLinear===true||hdrSpace(raw?.colour?.ocioWorkingSpace);}
  isBusyFor(mode){return this.activeMode===mode&&!!(this.preparing||this.verifyingHDR||this.delivery?.busy);}
  outputFor(mode,raw){
    if(this.readingOutput||!raw)return raw;
    if(this.output==='sdr'){
      if(this.alreadyHDR(raw)){
        const w=this.workspace(mode),preview=raw.preview||w?.selectedResult?.file||w?.selectedResult||w?.result?.file||w?.completedResult?.preview;
        if(isFile(preview)&&!/\.(zip|exr)$/i.test(preview.filename))return {kind:/\.(png|jpe?g|webp)$/i.test(preview.filename)?'image':'video',master:preview,colour:{encoding:'unknown',sceneLinear:false}};
      }
      return raw;
    }
    if(this.alreadyHDR(raw))return raw;
    return studioHDRDescriptor(raw,this.recordFor(mode,raw));
  }
  bind(w,mode){
    if(!w)return;this.bindConfig(w,mode);
    if(mode==='image'&&w.imageLayers&&!w.imageLayers.hdrDeliveryGuard){
      const layers=w.imageLayers,commit=layers.commit,isBusy=layers.isBusy;
      if(typeof commit==='function')layers.commit=(...args)=>{if(this.isBusyFor('image')){w.message?.('HDR output is running for this image. Cancel HDR before changing its layers.');return Promise.resolve();}return commit.apply(layers,args);};
      if(typeof isBusy==='function')layers.isBusy=(...args)=>this.isBusyFor('image')||isBusy.apply(layers,args);
      layers.hdrDeliveryGuard=this;
    }
    if(this.bound.has(w))return;this.bound.add(w);
    if(mode==='hdr'&&typeof w.longUpdate==='function'){const update=w.longUpdate;w.longUpdate=job=>{const result=update.call(w,job);this.nativeProgress={job,workspace:w};this.noteProgress(job);this.sync();return result;};}
    if(mode==='hdr'&&typeof w.start==='function'){
      const start=w.start;w.start=(...args)=>{this.output='hdr';this.$('output').value='hdr';this.save();this.sync();return start.apply(w,args);};
    }
    for(const method of ['render','paint'])if(typeof w[method]==='function'){
      const original=w[method];w[method]=(...args)=>{const value=original.apply(w,args);this.sync();return value;};
    }
    for(const method of ['generate','onGenerate','run'])if(typeof w[method]==='function'){
      const original=w[method];w[method]=(...args)=>{
        const current=this.input(w);
        if(this.isBusyFor(mode))return w.message?.('Wait for HDR delivery or cancel it before generating again.');
        const inferenceView=mode!=='hdr'&&this.owner.studio?.aeBridge?.source?.processingInput?.precision?.sourceBitDepth===8;
        if(current.input==='hdr'&&!current.space&&!inferenceView&&!(method==='run'&&['prepare','approve'].includes(args[0])))return w.message?.('Choose the actual HDR source colour space before generating.');
        if(method==='onGenerate'&&this.prepareInferenceView){
          return Promise.resolve(this.prepareInferenceView(w,mode,args[0]||{})).then(config=>{if(config)args[0]=this.configure(w,config,mode);return original.apply(w,args);}).catch(error=>w.message?.(error.message));
        }
        return original.apply(w,args);
      };
    }
    if(typeof w.poll==='function'){
      const original=w.poll;w.poll=async(...args)=>{
        const selectedMode=w===this.owner.studio?(w.project?.config?.workflow_mode||w.config?.workflow_mode||mode):mode;
        const currentMode=selectedMode==='motion'?'swap':selectedMode;
        const job=w.job,before=job||w.project?.phase==='working',config=job?.config||w.config,old=this.raw(currentMode);
        const value=await original.apply(w,args);
        const raw=this.raw(currentMode);
        if(before&&!w.job&&w.project?.phase!=='working'&&raw&&fileKey(raw.master)!==fileKey(old?.master)&&w.shouldAutoDeliver?.(config,job)!==false)void this.completed(currentMode,w,raw,typeof config==='object'?config:{});
        return value;
      };
    }
  }
  nativeDelivery(mode,w){return mode==='hdr'||w?.hdrOutput?.busy||w?.hdrDelivery?.busy||w?.hdrSubmitting||w===this.owner.studio&&(this.owner.videoComposer?.ltxOutput?.delivery?.busy||this.owner.videoComposer?.ltxOutput?.submitting);}
  nativeHDRI(mode='image'){const item=this.owner.items?.[this.owner.selectedImage];return mode==='image'&&item?.hdri_source_id&&item.source_hdr===true&&typeof this.owner.hdri?.outputDescriptor==='function'?{item,builder:this.owner.hdri}:null;}
  usesNativeHDR(mode,w,config={}){return this.output==='hdr'&&!!(this.nativeHDRI(mode)||nativeHDRRoute(this.owner,mode,w,config));}
  async completed(mode,w,raw,config){
    const intent=config.studioDelivery||{output:this.output,hdrFormat:this.hdrFormat};
    if(intent.output!=='hdr'||this.nativeDelivery(mode,w)||this.alreadyHDR(raw)||this.usesNativeHDR(mode,w,config))return;
    return this.convert(mode,w,raw,{...config,...(intent.hdrFormat?{hdrOutput:intent.hdrFormat}:{})});
  }
  imageCommitted(item){
    // Explicit publication/commit events only. History selection and rendering
    // never start a model job. A new immutable master gets its own result key.
    if(this.closed||this.output!=='hdr'||this.owner.items?.[this.owner.selectedImage]!==item)return;
    const master=fileKey(item.master||item.file),source=this.sourceKey(this.owner),aeSource=this.owner.studio?.aeBridge?.source,token={};this.imageCommitToken=token;
    queueMicrotask(()=>{
      if(this.closed||this.imageCommitToken!==token||this.output!=='hdr'||this.owner.items?.[this.owner.selectedImage]!==item||fileKey(item.master||item.file)!==master||this.sourceKey(this.owner)!==source||this.owner.studio?.aeBridge?.source!==aeSource||activeJob(this.owner)||this.preparing||this.verifyingHDR||this.delivery.busy)return;
      const raw=this.raw('image');if(!raw||fileKey(raw.master)!==master)return;
      if(this.records[this.resultKey('image',raw,'acescg_exr')])return;
      const config=typeof this.owner.config==='function'?this.owner.config():{};
      void this.completed('image',this.owner,raw,{...config,studioDelivery:{...config.studioDelivery,output:'hdr',hdrFormat:this.hdrFormat}}).catch(error=>this.message(error.message));
    });
  }
  resumeImageVerification(){
    const record=Object.values(this.records).reverse().find(value=>value?.state==='verifying'&&value.take?.studioMode==='image'&&value.take.hdrJobId);
    if(!record||this.verifyingHDR)return;this.activeMode='image';this.progressResult=record.take.original?.master;void this.onComplete(record.take);
  }
  async convertCurrent(){const mode=activeStudioMode(this.owner),w=this.workspace(mode),raw=this.raw(mode);if(raw&&!activeJob(w)&&!this.nativeDelivery(mode,w))return this.convert(mode,w,raw,typeof w.config==='function'?w.config():w.config||{});}
  async convert(mode,w,raw,config={}){
    if(this.closed||this.preparing||this.verifyingHDR||this.delivery.busy||this.alreadyHDR(raw)||this.usesNativeHDR(mode,w,config))return;
    const alphaRef=raw.alpha_ref||(raw.kind==='alpha_extract'?raw.master:null),originalMaster=raw.kind==='alpha_extract'?raw.original:raw.master,rgbMaster=originalMaster?{...originalMaster,subfolder:typeof originalMaster.subfolder==='string'?originalMaster.subfolder.replaceAll('\\','/'):'',type:originalMaster.type}:originalMaster;
    if(mode==='alpha'&&!alphaRef)return this.message('This take has no retained FLOAT alpha master. Regenerate its alpha to create HDR with the original precision.');
    const image=raw.kind==='image'||mode==='image'&&!this.alreadyHDR(raw);if(!image&&!/\.(mp4|mov|mkv|webm)$/i.test(rgbMaster?.filename||''))return this.message('This master needs a native HDR delivery route. Your original is retained.');
    let format=image?'acescg_exr':FORMATS.has(config.hdrOutput)?config.hdrOutput:this.hdrFormat;
    if(alphaRef&&format==='hlg_video')format='hlg_and_exr';
    const key=this.resultKey(mode,raw,format)+(this.aeTransfer==='float32'?':float32':'');
    if(this.records[key]?.state==='complete')return this.sync();
    if(['unknown','preparing'].includes(this.records[key]?.state))return this.message('Check the saved HDR job before starting another conversion. Your original master is retained.');
    const selectedItem=image?this.owner.items?.[this.owner.selectedImage]:null,selectedSource=image?this.sourceKey(this.owner):'',aeSource=image?this.owner.studio?.aeBridge?.source:null;
    const stillCurrent=()=>{
      if(!image)return true;if(this.closed)return false;
      if(selectedItem&&this.owner.items?.[this.owner.selectedImage]===selectedItem&&fileKey(selectedItem.master||selectedItem.file)===fileKey(rgbMaster)&&this.sourceKey(this.owner)===selectedSource&&this.owner.studio?.aeBridge?.source===aeSource&&this.output==='hdr')return true;
      const detail='The selected image or source changed before HDR started. Select the intended result and choose HDR again.';this.records[key]={state:'cancelled',original:raw};this.verificationErrorJob={state:'cancelled',error:detail};this.save();this.message(detail);return false;
    };
    this.clearCancellationNotice();this.preflightError=null;
    this.activeMode=mode;this.preparing=true;this.preparationCancelled=false;this.progressDismissed=false;this.progressResult=rgbMaster;this.verificationErrorJob=null;this.message('');this.sync();
    const cancelled=take=>{
      if(!this.preparationCancelled)return false;
      this.records[key]={state:'cancelled',...(take?{take}:{original:raw})};this.save();this.announceCancellation();
      return true;
    };
    try{
      const clock=config.ae_frame_contract?.frameRate;
      const info=await this.delivery.client.request('/zura/studio/hdr/source-info',{source_kind:image?'output_image':'output',output_ref:rgbMaster,...(image?{sequence_fps:clock?clock.numerator/clock.denominator:24,...(config.ae_frame_contract?{ae_frame_contract:config.ae_frame_contract}:{})}:{})});
      if(this.closed||cancelled())return;
      if(!stillCurrent())return;
      if(image&&(info.frames!==1||![info.width,info.height].every(value=>Number.isInteger(value)&&value>0)))throw Error('The image master does not describe one valid full-resolution frame.');
      if(info.hasAlpha&&format==='hlg_video')format='hlg_and_exr';
      const original=mode==='alpha'&&isFile(w.result?.preview)?{...raw,preview:w.result.preview}:raw;
      const take={studioMode:mode,resultKey:key,kind:image?'image':'video',file:rgbMaster,original,...(alphaRef?{alpha_ref:alphaRef}:{}),
        config:{...config,engine:config.engine||'studio',frames:info.frames,width:info.width,height:info.height,fps:info.fps,...(image?{single_frame:true}:{}),hdrSourceColour:info.transfer==='bt709'?'rec709_oetf':'srgb_display',hdrOutput:format,exr_storage:image||alphaRef||info.hasAlpha?'float32':this.settings.exrStorage(format)}};
      await this.delivery.preflight(take.config);
      if(this.closed||cancelled(take))return;
      if(!stillCurrent())return;
      this.records[key]={state:'preparing',take};this.save();this.preparing=false;await this.delivery.start(take);
    }catch(error){if(!this.closed&&!cancelled()){this.records[key]={state:'failed',error:error.message,original:raw};this.preflightError={state:'failed',error:error.message};this.save();}}
    finally{this.preparing=false;this.sync();}
  }
  message(text){this.$('status').textContent=text||'';}
  clearCancellationNotice(){
    clearTimeout(this.cancellationTimer);this.cancellationNotice.hidden=true;this.cancellationNotice.textContent='';
  }
  announceCancellation(){
    this.clearCancellationNotice();this.message('');
    this.cancellationNotice.hidden=false;this.cancellationNotice.textContent='HDR conversion cancelled. Your original master is retained.';
    this.cancellationTimer=setTimeout(()=>this.clearCancellationNotice(),5000);this.cancellationTimer?.unref?.();
  }
  cancel(){
    if(this.preparing&&!this.delivery.busy){this.preparationCancelled=true;this.sync();return;}
    if(this.delivery.busy)return this.delivery.cancel();
    if(this.nativeProgress?.workspace?.busy)return this.nativeProgress.workspace.cancel();
  }
  setProgressVisible(visible){
    const host=this.progressHost;
    if(visible){
      host.hidden=false;
      if(!host.hasAttribute('open')){
        if(typeof host.showModal==='function'&&host.isConnected)host.showModal();else host.setAttribute('open','');
      }
    }else{
      if(host.hasAttribute('open')){
        if(typeof host.close==='function')host.close();else host.removeAttribute('open');
      }
      host.hidden=true;
    }
  }
  renderProgress(){
    const native=this.nativeProgress;
    let job=this.lastProgressJob||this.delivery.lastJob||native?.job;
    if(this.verifyingHDR)job={state:'saving'};
    else if(this.delivery.busy)job=this.delivery.lastJob;
    else if(this.preparing)job={state:this.preparationCancelled?'cancelling':'preparing'};
    else if(native?.workspace?.busy)job=native.job;
    else job=this.preflightError||this.verificationErrorJob||job;
    const host=this.progressHost,doc=this.root.ownerDocument,view=job?hdrDeliveryProgress(job):null;
    if(this.verifyingHDR&&view)view.detail='Checking the saved HDR EXR and its source identity.';
    const closed=!view||view.state==='complete'||view.state==='cancelled';
    if(!view||view.terminal){clearInterval(this.progressTimer);this.progressTimer=null;}
    if(closed){
      this.progressDismissed=false;this.progressToggle.hidden=true;this.setProgressVisible(false);return;
    }
    if(!view.terminal&&!this.progressTimer){this.progressStarted=Date.now();this.progressTimer=setInterval(()=>this.renderProgress(),1000);this.progressTimer?.unref?.();}
    this.progressToggle.hidden=!this.progressDismissed||view.terminal;
    const result=this.delivery.take?.original?.master||this.progressResult;
    host.dataset.state=view.state;
    const caption=host.querySelector('[data-delivery-result]');caption.textContent=result?.filename||'';caption.hidden=!caption.textContent;
    const dismiss=host.querySelector('[data-delivery-dismiss]');dismiss.textContent=view.terminal?'Close':'Minimise';
    const cancel=host.querySelector('[data-delivery-progress-cancel]');
    cancel.hidden=view.terminal||!!this.verifyingHDR;
    cancel.disabled=view.state==='cancelling'||!!(this.delivery.busy?this.delivery.client.cancelPending:native?.workspace?.client?.cancelPending);
    host.querySelector('[data-delivery-retry]').hidden=view.state!=='failed'||!this.progressResult||this.output!=='hdr'||activeStudioMode(this.owner)!==this.activeMode||fileKey(this.raw(this.activeMode)?.master)!==fileKey(this.progressResult);
    const stages=host.querySelector('[data-delivery-stages]');stages.hidden=view.terminal;
    if(!view.terminal&&this.displayedHDRPhase!==view.phase){
      this.displayedHDRPhase=view.phase;stages.replaceChildren();
      view.labels.forEach((label,index)=>{
        const item=doc.createElement('li');item.textContent=label;item.className=index<view.phase?'done':index===view.phase?'current':'';
        if(index===view.phase)item.setAttribute('aria-current','step');stages.append(item);
      });
    }
    const detail=host.querySelector('[data-delivery-detail]');
    const copy=cancel.disabled&&!view.terminal?'Cancelling HDR conversion…':view.detail;
    if(detail.textContent!==copy)detail.textContent=copy;
    const elapsed=host.querySelector('[data-hdr-elapsed]');elapsed.hidden=view.terminal;
    if(!view.terminal)elapsed.textContent=Math.floor((Date.now()-this.progressStarted)/1000)+'s elapsed';
    const bar=host.querySelector('progress');bar.hidden=view.terminal;
    if(view.value!==null&&!cancel.disabled){bar.max=view.max;bar.value=view.value;}else bar.removeAttribute('value');
    this.setProgressVisible(!this.progressDismissed);
  }
  observeNativeDeliveries(){
    const candidates=[this.owner.videoComposer?.ltxOutput?.delivery];
    for(const candidate of candidates){if(!candidate||candidate===this.delivery||candidate.sharedProgressObserver===this)continue;candidate.sharedProgressObserver=this;const update=candidate.onUpdate;candidate.onUpdate=job=>{update?.(job);this.nativeProgress={job,workspace:candidate};this.noteProgress(job);this.sync();};if(candidate.lastJob)this.nativeProgress={job:candidate.lastJob,workspace:candidate};}
  }
  noteProgress(job){
    if(this.closed)return;
    const previous=this.lastProgressJob;
    this.lastProgressJob=job;
    if(job.state==='cancelled')this.announceCancellation();
    else if(previous&&hdrDeliveryProgress(previous).terminal&&!hdrDeliveryProgress(job).terminal){this.progressDismissed=false;this.clearCancellationNotice();}
  }
  onUpdate(job){
    this.noteProgress(job);
    const take=this.delivery.take;this.activeMode=take?.studioMode||this.activeMode;
    if(take&&['failed','cancelled','unknown'].includes(job.state)){this.records[take.resultKey]={state:job.state,take,error:job.error};this.save();}
    if(job.state==='complete')this.message('HDR masters ready');
    else if(job.state!=='cancelled')this.message('');
    this.sync();
  }
  async onComplete(take){
    if(this.closed)return;
    if(take.studioMode==='image'){
      const record={state:'verifying',take};this.records[take.resultKey]=record;this.verifyingHDR=record;this.verificationErrorJob=null;this.save();this.sync();
      try{
        const verified=await this.settings.verifyHDRStill(take,take.hdrJobId);
        if(this.closed||this.records[take.resultKey]!==record)return;
        this.records[take.resultKey]={state:'complete',take:{...take,verifiedHDRImage:verified}};this.save();this.message('HDR EXR ready · Preview is SDR');this.owner.studio?.aeBridge?.updateMeta?.();
      }catch(error){if(!this.closed&&this.records[take.resultKey]===record){this.records[take.resultKey]={state:'failed',take,error:error.message};this.verificationErrorJob={state:'failed',id:take.hdrJobId,error:error.message};this.save();this.message(error.message+' Your SDR master is retained.');}}
      finally{if(this.verifyingHDR===record)this.verifyingHDR=null;this.sync();}
      return;
    }
    this.records[take.resultKey]={state:'complete',take};this.save();this.message(take.alphaAssociation==='straight'?'HDR with alpha ready · FLOAT EXR · Preview is SDR':'HDR masters ready · Preview is SDR');this.sync();this.owner.studio?.aeBridge?.updateMeta?.();
  }
  mountOutputChoice(mode,w){
    const page=w?.page||w?.root||this.root;
    const selectors={image:'.zc-image-composer .zc-composer-bottom',video:'.gs-composer .zc-prompt-tools',swap:'.gs-composer .zc-prompt-tools',viewport:'.gs-composer .zc-prompt-tools',hdr:'.zh-footer',paint_vfx:'.zvfx-settings',paintout:'.zpx-properties',watermark:'.zf-composer .zc-prompt-tools',outpaint:'.zo-action .zc-prompt-tools',ripple:'.zru-tools',relight:'.zru-tools',camera:'.zpc-composer .zc-prompt-tools',panorama:'.zpc-composer .zc-prompt-tools',frames:'.zf-composer .zc-prompt-tools',references:'.zf-composer .zc-prompt-tools',alpha:'.zc-prompt-tools',director:'.zdir-composer-row'};
    const selector=mode==='switch_x'?(w?.environment?'[data-environment-output]':'.zs-switch-tools'):this.owner.plate?.inline?'.zpx-properties':w===this.owner.studio?'.gs-composer .zc-prompt-tools':selectors[mode],host=selector&&(page.querySelector?.(selector)||this.root.querySelector(selector))||this.element;
    this.outputChoice.hidden=['audio','home','passes','upscale','extend_length','interpolation'].includes(mode);const primary=host.querySelector(':scope > button.gs-primary');if(primary){if(this.outputChoice.nextSibling!==primary)host.insertBefore(this.outputChoice,primary);}else if(this.outputChoice.parentElement!==host)host.append(this.outputChoice);
  }
  sync(){
    if(this.closed||this.syncing)return;this.syncing=true;
    try{
      this.observeNativeDeliveries();
      const mode=activeStudioMode(this.owner),w=this.workspace(mode);this.bind(w,mode);
      if(mode==='hdr'&&this.output!=='hdr'){this.output='hdr';this.save();}
      this.mountOutputChoice(mode,w);
      if(w===this.owner.studio&&w.config){w.config.ltx_output=this.output==='hdr'||this.input(w).input==='hdr'?this.hdrFormat:'sdr';w.config.studioDelivery={schemaVersion:1,output:this.output,hdrFormat:this.hdrFormat};}
      if(mode==='frames'){
        const control=w?.$?.('output-control');if(control)control.hidden=true;
      }
      // Preserve the native bindings while the global controls own their UI.
      if(w===this.owner.studio&&this.owner.videoComposer?.ltxOutput?.control)this.owner.videoComposer.ltxOutput.control.hidden=true;
      if(w?.sourceColourControl)w.sourceColourControl.hidden=true;
      if((mode==='paintout'&&!this.owner.plate?.propagation())||mode==='watermark')for(const id of ['colour','processing','output','pipeline','source-colour-confirm']){const control=w?.$?.(id);if(control)control.closest('label')?.setAttribute('hidden','');}
      if(mode==='outpaint'){
        const control=w?.$?.('delivery'),value=this.output==='hdr'?this.hdrFormat:'sdr';
        if(control&&control.value!==value){control.value=value;control.onchange?.();}
      }
      if(mode==='hdr'){
        for(const id of ['colour','output','mode']){const control=w?.$?.(id);if(control)control.closest('label')?.setAttribute('hidden','');}
        const output=w?.$?.('output');if(output)output.value=this.hdrFormat;
        const nativeMode=w?.$?.('mode'),wanted=this.input(w).input==='hdr'?'native':'sdr';
        if(nativeMode&&this.sourceKey(w)&&nativeMode.value!==wanted){nativeMode.value=wanted;w.sourceModeManual=true;w.updateMode?.();}
      }
      if(this.owner.plate&&this.owner.paintout){this.bindConfig(this.owner.plate,'paintout',this.owner.paintout);if(this.owner.plate.runner)this.bind(this.owner.plate.runner,'paintout');}
      const input=this.input(w),busy=activeJob(w)||this.isBusyFor(mode);
      const aeSource=!!(this.owner.studio?.aeSession||this.owner.studio?.aeBridge&&!this.owner.studio.aeBridge.closed);
      this.$('input').value=input.input;this.$('input').disabled=!this.sourceKey(w)||busy||aeSource;this.$('input').title=aeSource?'Verified After Effects source interpretation':input.detected?'Detected from source metadata':'SDR is assumed until source metadata or an override is available';
      const nativeOutpaint=mode==='outpaint'&&w?.$?.('hdr-output')?.checked;
      this.$('output').value=nativeOutpaint?'hdr':this.output;this.$('output').disabled=mode==='hdr'||nativeOutpaint||busy||!!this.aeTransfer;
      this.$('space').value=input.space||'';this.$('space').disabled=busy||aeSource;this.sourceSpaceRow.hidden=!this.sourceKey(w)||aeSource;this.$('space-wrap').hidden=!this.hasExportAdvanced&&this.sourceSpaceRow.hidden;this.$('space-wrap').classList.toggle('needs-choice',input.input==='hdr'&&!input.space);
      if(input.input==='hdr'&&!input.space&&!busy&&!aeSource)this.message('Choose the actual HDR source colour space');
      this.$('cancel').hidden=true;this.renderProgress();this.$('files').replaceChildren();
      const raw=this.raw(mode),record=raw&&this.recordFor(mode,raw);
      if(mode==='switch_x')w?.syncDelivery?.(this);
      const availableFiles=record?.state==='complete'?record.take.hdrFiles||[]:this.alreadyHDR(raw)&&isFile(raw?.master)?[raw.master]:[];
      if(this.output==='hdr')for(const file of availableFiles){const a=this.root.ownerDocument.createElement('a');a.textContent=/\.(zip|exr)$/i.test(file.filename)?'EXR':'HDR video';a.href=this.api.apiURL('/view?'+new URLSearchParams(file));a.download=file.filename;this.$('files').append(a);}
      this.sourceControls?.sync();
      this.settings.syncImageExports?.();
    }finally{this.syncing=false;}
  }
  close(){this.closed=true;this.setProgressVisible(false);this.clearCancellationNotice();clearInterval(this.progressTimer);this.progressTimer=null;this.sourceControls?.close();this.delivery.close();this.save();}
}
