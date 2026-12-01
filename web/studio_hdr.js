import {removableAttachment,setAttachmentVideoThumbnail} from './studio_composer_patterns.js';
import {openStudioGraph,rememberStudioGraph,studioGraphScope} from './studio_graph_view.js';
import {deliveryVideoFile} from './studio_delivery_formats.js';
import {aeFrameContract,aeFrameRate,aeFrameRequest,prepareAEFrameGraph} from './studio_ae_frame_contract.js';
import {selectedEXRStorage,normaliseEXRStorage} from './studio_exr_precision.js';
import {normalStudioStorage} from './studio_storage.js';
import {installOwnedExecuting} from './studio_progress.js';
import {LTXLoras} from './studio_ltx_loras.js';
import {StudioModelDownloads} from './studio_model_download.js';
import {HDRLongJobClient} from './studio_hdr_long.js';
import {ClipTrimmer} from './studio_trim.js';
const finiteRate=value=>{
  const rate=Number(value);
  return Number.isFinite(rate)&&rate>0&&rate<=240?rate:null;
};
const sourceFrameRate=(info,asset)=>{
  for(const value of [info?.fps,info?.frame_rate,info?.frameRate,info?.video_fps,asset?.fps,asset?.frame_rate,asset?.frameRate]){const rate=finiteRate(value);if(rate)return rate;}
  const frames=Number(info?.frames),duration=Number(info?.duration);
  return frames>0&&duration>0?frames/duration:24;
};
const fpsLabel=fps=>Number.isInteger(fps)?String(fps):fps.toFixed(3).replace(/\.?0+$/,'');
// Bounded LTX HDR post-passes use explicitly selected source assets.
export class HDRSourceTool {
  constructor(host,api,getSource,{longAvailable=false,storage=normalStudioStorage()}={}){this.storage=storage;
    this.api=api;this.getSource=getSource;this.job=null;this.busy=false;this.starting=false;this.timer=null;this.cancelling=false;this.fps=24;
    this.root=document.createElement('section');this.root.className='zf-page zh-page';this.root.hidden=true;this.active=false;
    this.root.innerHTML=`<div class="zf-heading"><h2>Convert to HDR</h2><div data-hdr="result" class="zh-downloads" hidden><a data-hdr="hlg" download hidden>Download ProRes 4444</a><a data-hdr="exr" download hidden>Download EXR</a></div></div>
      <div class="zf-viewer zh-viewer"><div data-hdr="empty" class="zh-empty"><h3>Import a video to get started</h3><p>Convert SDR footage to HDR or process an HDR source with LTX 2.5.</p></div><video data-hdr="source-preview" controls playsinline hidden></video><video data-hdr="preview" controls playsinline hidden></video><div class="zh-progress"><p data-hdr="status" role="status" aria-live="polite"></p><progress data-hdr="progress" max="100" aria-label="HDR conversion progress" hidden></progress><button data-hdr="cancel" type="button" hidden>Cancel</button></div></div>
      <div class="zf-composer zc-prompt-card gs-hdr-content zh-composer"><div class="zh-composer-heading"><strong class="zc-sr-only">Convert to HDR</strong><span class="zh-model" data-hdr="model" aria-hidden="true"></span><button type="button" data-hdr="back" class="zh-close" aria-label="Return to previous workflow" title="Return to previous workflow">×</button></div>
        <div class="zh-inputs"><label>Source<select data-hdr="source-kind"><option value="upload">Source footage</option><option value="output" hidden>Selected LTX result</option><option value="result">Latest LTX shot result</option><option value="own">Your video</option><option value="sequence" hidden>EXR sequence</option></select></label>
        <div data-hdr="video-controls" hidden><input data-hdr="video-file" type="file" accept="video/*,.mp4,.mov,.mkv,.webm" hidden/><button data-hdr="add-video" type="button">Import video</button><span data-hdr="video-name">No video selected</span></div>
        <div data-hdr="sequence-controls" hidden><input data-hdr="sequence-files" type="file" accept=".exr" multiple hidden/><button data-hdr="add-sequence" type="button">Import EXR frames</button><span data-hdr="sequence-name">No frames selected</span><label>Frame rate<input data-hdr="sequence-fps" type="number" min="1" max="120" step="0.001" value="24"/></label></div></div>
        <div class="zh-controls"><div class="zh-colour-summary"><strong data-hdr="source-label">SDR footage → HDR</strong><span data-hdr="source-note">Untagged video uses Rec.709. Adjust in colour settings.</span></div><label>Output<select data-hdr="output"><option value="hlg_and_exr">ProRes 4444 MOV + EXR</option><option value="hlg_video">ProRes 4444 MOV</option><option value="acescg_exr">EXR sequence</option></select></label></div>
        <div class="zh-timeline" data-hdr="timeline" aria-label="Trim HDR clip"></div>
        <details class="zh-advanced"><summary data-hdr="advanced-summary">Precise timing &amp; colour settings</summary><div class="zh-advanced-body"><label>Input type<select data-hdr="mode"><option value="sdr">SDR footage · convert to HDR</option><option value="native">HDR footage · preserve HDR</option></select></label><div class="zh-range"><label>First frame<input data-hdr="start" type="number" min="0" step="1" value="0"/></label><label>Frames<input data-hdr="count" type="number" min="1" max="121" step="1" value="25"/></label><label>Source colour<select data-hdr="colour"><option value="auto">Read source tags</option><option value="rec709_oetf">Rec.709</option><option value="rec709_gamma24">Rec.709 gamma 2.4</option><option value="srgb_display">sRGB</option></select></label></div><details data-hdr="models" class="gs-advanced"></details></div></details>
        <div class="zh-range-summary"><span data-hdr="range-notice" aria-live="polite">25 frames selected</span><button type="button" data-hdr="full-range" hidden>Use full clip</button></div>
        <div class="zh-footer"><label data-hdr="long-control" hidden><input data-hdr="long" type="checkbox"/> Longer clip · preview</label><label data-hdr="sections-control" hidden>Section size<select data-hdr="sections"><option value="121">Longer sections · fewer joins</option><option value="25">Shorter sections · potentially faster, more joins</option></select></label><button data-hdr="use-video" type="button" hidden>Use in paintout</button><button data-hdr="use-result" type="button" hidden>Use converted video in paintout</button><button data-hdr="start-job" class="gs-primary" type="button">Convert video</button></div>
        <p data-hdr="limits" role="status" aria-live="polite">Up to 121 frames per run. Large frame selections may need to be shorter.</p><p class="zh-note">ProRes 4444 MOV retains working RGB within codec limits; EXR retains the float master. The on-screen preview is tone-mapped for SDR.</p>
      </div>`;
    host.append(this.root);
    this.root.querySelector('.zh-viewer').after(this.root.querySelector('.zh-progress'));
    const model=this.$('model');model.classList.add('zc-tool');model.textContent='LTX 2.5';model.removeAttribute('aria-hidden');this.root.querySelector('.zh-footer').prepend(model);
    const actionStatus=document.createElement('p');actionStatus.dataset.hdr='action-status';actionStatus.setAttribute('role','status');actionStatus.setAttribute('aria-live','polite');actionStatus.style.cssText='flex:1 1 220px;min-width:0;margin:0;font-size:12px;line-height:1.5';this.$('start-job').before(actionStatus);this.$('status').setAttribute('aria-live','off');
    this.loras=new LTXLoras(this.root.querySelector('.zh-advanced-body'),path=>this.request(path),()=>this.busy);this.trimmer=this.createTrimmer();this.$('start-job').onclick=()=>void this.start();this.$('cancel').onclick=()=>this.cancel();
    this.longAvailable=longAvailable;this.$('long-control').hidden=!longAvailable;
    this.longClient=new HDRLongJobClient(api,job=>this.longUpdate(job),'zura-hdr-long',this.storage);
    this.$('long').onchange=()=>this.updateMode();
    this.models=new StudioModelDownloads(this.$('models'),(path,body)=>this.request('/zura/studio'+path,body),()=>this.refreshModelSetup());
    this.models.mountQuick(this.root.querySelector('.zh-composer'));
    this.$('models').querySelector('summary').textContent='HDR model packages';
    const setupNote=document.createElement('p');setupNote.textContent='Checks for installed files and nodes. Source and frame limits are checked when you start.';this.$('models').querySelector('.gs-advanced-body').prepend(setupNote);
    this.$('models').ontoggle=()=>{if(this.$('models').open)this.refreshModelSetup();};
    this.$('mode').onchange=()=>{this.sourceModeManual=true;this.updateMode();};this.$('source-kind').onchange=()=>this.updateMode();
    this.$('count').oninput=this.$('start').oninput=()=>{this.rangeEditRevision=(this.rangeEditRevision||0)+1;this.updateRangeSummary();};
    this.$('sequence-fps').oninput=()=>{if(this.$('source-kind').value==='sequence'&&this.sequenceAsset){this.acceptSourceInfo({frames:this.sequenceAsset.count,width:this.sequenceAsset.width,height:this.sequenceAsset.height,fps:Number(this.$('sequence-fps').value)},this.rangeEditRevision||0);}};
    this.$('full-range').onclick=()=>this.useFullRange();
    this.$('output').onchange=()=>{if(this.active)this.sourceChanged();else if(this.$('models').open)this.refreshModelSetup();};
    this.$('add-sequence').onclick=()=>this.$('sequence-files').click();this.$('sequence-files').onchange=event=>this.uploadSequence(event.target.files);this.updateMode();
    const sourceButton=this.$('add-video');sourceButton.classList.add('zc-attachment','zh-source-video');sourceButton.innerHTML='<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m10 9 5 3-5 3V9Z"/></svg><span>Source video</span>';sourceButton.setAttribute('aria-label','Choose source video');this.root.querySelector('.zh-inputs').prepend(sourceButton);this.$('source-kind').closest('label').hidden=true;
    this.sourceAttachment=removableAttachment(sourceButton,'Remove source video',()=>this.reset({keepSource:false}));
    sourceButton.onclick=()=>{
      if(!this.sourcePreviewUrl){this.$('video-file').click();return;}
      this.$('preview').pause?.();this.$('preview').hidden=true;this.$('result').hidden=true;
      this.$('source-preview').hidden=false;this.$('empty').hidden=true;
    };this.$('video-file').onchange=event=>{const file=event.target.files?.[0];event.target.value='';if(file){this.$('source-kind').value='own';void this.uploadVideo(file);}};
    sourceButton.ondragover=event=>{event.preventDefault();};sourceButton.ondrop=event=>{event.preventDefault();const file=event.dataTransfer?.files?.[0];if(file&&!this.busy){this.$('source-kind').value='own';void this.uploadVideo(file);}};
    this.$('use-video').onclick=async()=>{if(!this.onUseVideo||!this.ownAsset?.id||this.busy)return;this.$('use-video').disabled=true;try{await this.onUseVideo(this.ownAsset,this.$('colour').value,this.$('output').value);}catch(error){this.status(error.message||'Could not open this video in the selected workflow.');}finally{this.$('use-video').disabled=false;}};
    this.$('use-result').onclick=async()=>{if(!this.onUseResult||!this.hlgResult||this.busy)return;this.$('use-result').disabled=true;try{await this.onUseResult(this.hlgResult,this.$('output').value);}catch(error){this.status(error.message||'Could not open the converted video in paintout.');}finally{this.$('use-result').disabled=false;}};
    this.onEscape=event=>{if(!this.active||event.key!=='Escape'||event.defaultPrevented||event.isComposing)return;const expanded=this.root.querySelector('details[open]');if(expanded){expanded.open=false;expanded.querySelector('summary')?.focus();}else this.$('back').click();event.preventDefault();event.stopPropagation();};
    this.root.ownerDocument.addEventListener('keydown',this.onEscape);
    this.onExecuting=event=>{const p=event.detail,active=this.longClient.busy?this.longPrompt:this.job;if(!p||!active||this.cancelling||this.longClient.cancelPending||p.prompt_id!==active||!p.node)return;this.currentNode=p.node;this.sampleClock=null;this.$('progress').hidden=false;this.$('progress').removeAttribute('value');this.status([this.longSection,this.nodeLabel(p.node)].filter(Boolean).join(' · '));};
    this.onProgress=event=>{const p=event.detail,active=this.longClient.busy?this.longPrompt:this.job;if(!p||!active||this.cancelling||this.longClient.cancelPending||p.prompt_id!==active||!(p.max>0)||!Number.isFinite(p.value))return;if(p.node&&p.node!==this.currentNode){this.currentNode=p.node;this.sampleClock=null;}const bar=this.$('progress'),sampling=['sample1','sample2','hdr_sample'].includes(this.currentNode);let remaining=null;if(sampling){if(!this.sampleClock)this.sampleClock={value:p.value,time:Date.now()};else if(p.value>this.sampleClock.value){const seconds=(Date.now()-this.sampleClock.time)/1000/(p.value-this.sampleClock.value)*(p.max-p.value);if(Number.isFinite(seconds)&&seconds>=0&&seconds<86400)remaining=Math.ceil(seconds);}}bar.hidden=false;bar.value=Math.max(0,Math.min(100,100*p.value/p.max));this.status([this.longSection,`${this.nodeLabel(this.currentNode)} · ${sampling?'step':'progress'} ${p.value} of ${p.max}`,remaining===null?'':`About ${remaining}s left in this pass`].filter(Boolean).join(' · '));};
    api.addEventListener?.('progress',this.onProgress);
    this.disposeExecuting=installOwnedExecuting(api,this.onExecuting);
    try{this.job=this.storage.getItem('zura-hdr-active-job');this.activeEXRStorage=normaliseEXRStorage(this.storage.getItem('zura-hdr-active-exr-storage'));}catch{}
    if(this.job){this.busy=true;this.loras.setBusy(true);this.$('start-job').disabled=true;this.$('cancel').hidden=false;this.$('progress').hidden=false;this.$('progress').removeAttribute('value');this.status('Reconnecting to your HDR conversion…');this.poll();}
    if(longAvailable&&!this.job){let active,pending;try{active=this.storage.getItem('zura-hdr-long-job');pending=this.storage.getItem('zura-hdr-long-request');}catch{}if(active||pending){if(active)this.longClient.reconnect(active);else this.longClient.reconnectRequest(pending);}}
    if(!longAvailable&&!this.job){let saved;try{saved=this.storage.getItem('zura-hdr-long-job')||this.storage.getItem('zura-hdr-long-request');}catch{}if(saved)void this.refreshModelSetup();}
  }
  $(id){return this.root.querySelector(`[data-hdr="${id}"]`);}
  createTrimmer(){
    const trimmer=new ClipTrimmer(this.$('timeline'),{onSeek:time=>{const video=this.$('source-preview');if(video?.src&&!video.hidden)video.currentTime=time;}});
    const clampFrame=(value,low,high)=>Math.max(low,Math.min(high,value));
    const framesNow=()=>{
      const total=this.sourceInfo?.frames||0;
      if(!total)return null;
      const start=clampFrame(Number(this.$('start').value)||0,0,total-1);
      const count=clampFrame(Number(this.$('count').value)||1,1,total-start);
      return {start,count,total};
    };
    const paintFrames=()=>{
      const exact=framesNow();
      if(!exact)return;
      const end=exact.start+exact.count;
      this.$('timeline').style.setProperty('--trim-in',`${exact.start/exact.total*100}%`);
      this.$('timeline').style.setProperty('--trim-out',`${end/exact.total*100}%`);
      this.$('timeline').querySelector('[data-range]').textContent=`Frames ${exact.start}–${end-1}`;
      this.$('timeline').querySelector('[data-duration]').textContent=`${exact.count} frame${exact.count===1?'':'s'} at ${fpsLabel(this.fps)} fps`;
      for(const handle of this.$('timeline').querySelectorAll('[data-edge]')){
        const edge=handle.dataset.edge,frame=edge==='start'?exact.start:end;
        handle.setAttribute('aria-valuemin',String(edge==='start'?0:exact.start+1));
        handle.setAttribute('aria-valuemax',String(edge==='start'?end-1:exact.total));
        handle.setAttribute('aria-valuenow',String(frame));
        handle.setAttribute('aria-valuetext',`Frame ${frame}`);
      }
    };
    const applyFrames=next=>{
      this.$('start').value=String(next.start);
      this.$('count').value=String(next.count);
      trimmer.range={start:next.start/this.fps,end:(next.start+next.count)/this.fps,total:next.total/this.fps};
      paintFrames();
    };
    const moveFrame=(edge,time)=>{
      const exact=framesNow();
      if(!exact)return;
      const requested=clampFrame(Math.round(Number(time)*this.fps),0,exact.total);
      let start=exact.start,count=exact.count;
      const automatic=this.$('mode').value==='sdr'&&this.longAvailable;
      const maximum=automatic||this.longAvailable&&this.$('long').checked?10000:Math.max(1,Number(this.frameLimit?.maxFrames)||121);
      if(edge==='start'){
        start=clampFrame(requested,0,exact.start+exact.count-1);
        count=Math.min(maximum,exact.start+exact.count-start);
      }else{
        const end=clampFrame(requested,exact.start+1,exact.total);
        count=end-exact.start;
        if(count>maximum){start=end-maximum;count=maximum;}
      }
      applyFrames({start,count,total:exact.total});
      trimmer.onSeek?.(edge==='start'?start/this.fps:(start+count)/this.fps);
    };
    trimmer.move=moveFrame;
    trimmer.commit=()=>{this.rangeEditRevision=(this.rangeEditRevision||0)+1;this.updateRangeSummary();};
    trimmer.paint=()=>{paintFrames();};
    trimmer.host.addEventListener('keydown',event=>{
      if(trimmer.disabled||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;
      const handle=event.target.closest?.('[data-edge]');
      if(!handle)return;
      const exact=framesNow();
      if(!exact)return;
      const current=handle.dataset.edge==='start'?exact.start:exact.start+exact.count;
      const next=event.key==='Home'?0:event.key==='End'?exact.total:current+(event.key==='ArrowLeft'?-1:1);
      event.preventDefault();event.stopImmediatePropagation();
      moveFrame(handle.dataset.edge,next/this.fps);
      trimmer.commit();
    },true);
    return trimmer;
  }
  syncTrimmer(){
    if(!this.sourceInfo?.frames){
      this.trimmer.update(null,{});
      this.$('timeline').hidden=true;
      return;
    }
    const total=this.sourceInfo.frames,start=Number(this.$('start').value)||0,count=Number(this.$('count').value)||1;
    const automatic=this.$('mode').value==='sdr'&&this.longAvailable;
    const maximum=automatic||this.longAvailable&&this.$('long').checked?10000:this.frameLimit?.maxFrames||121;
    const url=this.sourcePreviewUrl||'';
    this.trimmer.update({url,duration:total/this.fps},{start:start/this.fps,duration:count/this.fps},{disabled:this.busy,maximum:maximum/this.fps});
    this.$('timeline').hidden=!url;
    this.trimmer.range={start:start/this.fps,end:(start+count)/this.fps,total:total/this.fps};
    this.trimmer.paint();
  }
  updateRangeSummary(){const n=this.$('count').value,start=Number(this.$('start').value),total=this.sourceInfo?.frames;this.$('advanced-summary').textContent='Precise timing & colour settings';const complete=Number.isInteger(start)&&start===0&&Number(n)===total,outside=total&&Number.isInteger(start)&&Number(n)>0&&start+Number(n)>total;this.$('range-notice').textContent=total?(outside?`Range exceeds the ${total}-frame source`:complete?`Full clip · ${total} frames`:`${n||'Choose'} frames selected · ${total} in source`):`${n||'Choose'} frames selected`;this.$('full-range').hidden=!total||complete;this.$('full-range').disabled=this.busy;this.syncTrimmer();}
  acceptSourceInfo(info,editRevision){
    if(!Number.isInteger(info?.frames)||info.frames<1)return;
    this.sourceInfo=info;
    this.fps=sourceFrameRate(info,this.ownAsset);
    if(!this.sourceModeManual&&Object.hasOwn(info,'transfer')){const mode=['arib-std-b67','smpte2084'].includes(info.transfer)?'native':'sdr';if(this.$('mode').value!==mode){this.$('mode').value=mode;this.updateMode();}}
    const start=Number(this.$('start').value),count=Number(this.$('count').value);
    if((this.rangeEditRevision||0)===editRevision&&Number.isInteger(start)&&Number.isInteger(count)&&count>0&&start+count>info.frames){this.$('start').value='0';this.$('count').value=String(Math.min(info.frames,count));}
    this.updateRangeSummary();
  }
  useFullRange(){
    if(this.busy||!this.sourceInfo?.frames)return;
    if(!Number.isInteger(this.frameLimit?.maxFrames)){this.status('Checking this source’s HDR frame limit. Try again when model setup is ready.');return;}
    const total=this.sourceInfo.frames,maximum=this.frameLimit.maxFrames;
    if(maximum<1){this.status('This resolution exceeds the HDR processing limit. Choose smaller footage.');return;}
    if(total>10000){this.status('This clip exceeds the 10,000-frame preview limit. Select a shorter range.');return;}
    const automatic=this.$('mode').value==='sdr'&&this.longAvailable;
    if(total>maximum){
      if(!this.longAvailable){this.status(`Full clip exceeds the ${maximum}-frame limit. Select a shorter range.`);return;}
      if(!automatic){this.$('long').checked=true;this.updateMode();}
    }
    this.rangeEditRevision=(this.rangeEditRevision||0)+1;this.$('start').value='0';this.$('count').value=String(total);this.updateRangeSummary();this.status(total>maximum?'Full clip selected · processing in overlapping sections.':'Full clip selected.');
  }
  activate(){this.active=true;this.sourceChanged();}
  deactivate(){this.active=false;this.sourceInfoKey=null;this.sourceInfoRevision=(this.sourceInfoRevision||0)+1;this.$('source-preview').pause?.();this.$('preview').pause?.();}
  reset({keepSource=true}={}){
    if(this.busy||this.starting)return false;
    clearTimeout(this.timer);this.timer=null;this.job=null;this.rangeEditRevision=(this.rangeEditRevision||0)+1;this.sourceInfoRevision=(this.sourceInfoRevision||0)+1;
    this.completedResult=null;this.hlgResult=null;this.$('use-result').hidden=true;this.$('result').hidden=true;this.$('hlg').hidden=true;this.$('exr').hidden=true;
    this.$('preview').pause?.();this.$('preview').removeAttribute('src');this.$('preview').hidden=true;this.$('progress').hidden=true;this.$('cancel').hidden=true;this.status('');
    this.$('advanced-summary').closest('details').open=false;this.$('models').open=false;this.$('output').value='hlg_and_exr';
    this.$('start').value='0';this.$('count').value='25';this.sourceModeManual=false;
    if(keepSource&&this.sourceInfo?.frames)this.$('count').value=String(Math.min(25,this.sourceInfo.frames));
    if(!keepSource){
      this.ownAsset=null;this.sequenceAsset=null;this.outputRef=null;this.sourceInfo=null;this.frameLimit=null;this.sourceInfoKey=null;this.modelSetupKey=null;this.modelSetupRevision=(this.modelSetupRevision||0)+1;this.sourcePreviewUrl='';
      const outputOption=this.$('source-kind').querySelector('option[value="output"]');outputOption.hidden=true;outputOption.disabled=true;
      this.$('mode').value='sdr';
      this.$('source-kind').value='own';this.$('video-name').textContent='No video selected';this.$('sequence-name').textContent='No frames selected';
      this.sourcePreviewUrl='';this.renderSource('own',null);
      this.$('source-preview').pause?.();this.$('source-preview').removeAttribute('src');this.$('source-preview').hidden=true;this.$('empty').hidden=false;
      this.updateMode();
    }else this.updateRangeSummary();
    return true;
  }
  setOutput(ref){
    this.outputRef=ref||null;const option=this.$('source-kind').querySelector('option[value="output"]');option.hidden=!ref;option.disabled=!ref;
    if(ref)this.$('source-kind').value='output';else if(this.$('source-kind').value==='output')this.$('source-kind').value=this.getSource()?.id?'upload':'own';this.updateMode();
  }
  setOwnAsset(asset){this.ownAsset=asset||null;if(asset){this.$('video-name').textContent=asset.name||'Source video';this.$('source-kind').value='own';}this.updateMode();}
  setSequenceAsset(asset,{fps=24,colour,nativeInputColour}={}){
    if(!asset?.id||!Number.isInteger(asset.count)||asset.count<1)throw Error('The native EXR sequence is not available');
    const mapped=nativeInputColour||asset.nativeInputColour;
    if(colour?.management==='ocio'&&(!mapped||mapped.source!=='verified_ae_ocio'||!/^[a-f0-9]{64}$/.test(colour.ocioConfigFileSha256||'')||mapped.ocioConfigFileSha256!==colour.ocioConfigFileSha256||!/^[a-f0-9]{64}$/.test(mapped.sourceColourSha256||'')||mapped.sceneLinear!==(mapped.encoding!=='acescct')))throw Error('The source colour space is not mapped from its verified AE configuration. The original float source is retained');
    const space={scene_linear_rec709:'linear_rec709',acescg:'acescg',acescct:'acescct'}[colour?.management==='ocio'?mapped?.encoding:colour?.encoding||mapped?.encoding];
    if(!space)throw Error('The source colour space is not mapped for native HDR editing. The original float source is retained');
    this.sequenceAsset=asset;this.$('mode').value='native';this.$('source-kind').value='sequence';
    this.$('sequence-fps').value=String(fps);this.$('sequence-name').textContent=`${asset.count} frames · ${asset.width} × ${asset.height}`;
    this.$('count').value=String(Math.min(asset.count,121));this.updateMode();this.$('colour').value=space;
    this.updateRangeSummary();this.sourceChanged();this.status('EXR frames ready');
  }
  setLongAvailable(available){
    if(this.longAvailable===available)return;
    this.longAvailable=available;this.$('long-control').hidden=!available;
    if(!available)this.$('long').checked=false;
    if(available&&!this.job&&!this.longClient.busy){let active,pending;try{active=this.storage.getItem('zura-hdr-long-job');pending=this.storage.getItem('zura-hdr-long-request');}catch{}if(active||pending){if(active)this.longClient.reconnect(active);else this.longClient.reconnectRequest(pending);}}
    this.updateMode();
  }
  status(text){this.$('status').textContent=text;const action=this.$('action-status');if(action){action.textContent=text;action.hidden=!text;}}
  nodeLabel(node){return ({zura_hdr_source:'Reading source frames',zura_hdr_audio_source:'Reading source audio',zura_hdr_prepare:'Preparing HDR frames',hdr_model:'Loading LTX 2.5',model:'Loading LTX 2.5',hdr_lora:'Loading HDR adapter',lora:'Loading HDR adapter',hdr_vae_loader:'Loading video decoder',vae:'Loading video decoder',hdr_audio_vae:'Loading audio model',hdr_conditioning:'Preparing HDR conditioning',hdr_guide_input:'Preparing colour guidance',hdr_guide:'Preparing video guidance',guide1:'Preparing video guidance',guide2:'Preparing detail guidance',hdr_sample:'Generating HDR video',sample1:'Generating HDR video · pass 1 of 2',sample2:'Generating HDR video · pass 2 of 2',upsample:'Upscaling HDR detail',hdr_decode:'Decoding HDR video',decode:'Decoding HDR video',zura_hdr_exr:'Converting to EXR',zura_hdr_archive:'Packaging EXR frames',zura_hdr_hlg:'Converting to HLG',zura_hdr_save_video:'Saving HDR video',zura_hdr_preview_tonemap:'Preparing SDR preview',zura_hdr_save_preview:'Saving preview'})[node]||'Processing HDR video';}
  updateMode(){
    const native=this.$('mode').value==='native';
    const option=this.$('source-kind').querySelector('option[value="sequence"]');option.hidden=!native;option.disabled=!native;
    if(!native&&this.$('source-kind').value==='sequence')this.$('source-kind').value='upload';
    const sequence=native&&this.$('source-kind').value==='sequence';this.$('sequence-controls').hidden=!sequence;
    this.$('video-controls').hidden=this.$('source-kind').value!=='own';
    const previousColour=this.$('colour').value;
    this.$('colour').innerHTML=sequence?'<option value="auto">Read EXR tags</option><option value="acescg">ACEScg</option><option value="acescct">ACEScct</option><option value="linear_rec709">Linear Rec.709</option>':native?'<option value="auto">Read source tags</option><option value="hlg_rec2020">HLG · Rec.2020</option><option value="pq_rec2020">PQ · Rec.2020</option>':'<option value="auto">Auto · Rec.709 if untagged</option><option value="rec709_oetf">Rec.709</option><option value="rec709_gamma24">Rec.709 gamma 2.4</option><option value="srgb_display">sRGB</option>';
    if([...this.$('colour').options].some(option=>option.value===previousColour))this.$('colour').value=previousColour;
    const longer=this.longAvailable&&this.$('long').checked;
    const automatic=!native&&this.longAvailable;
    this.$('long-control').hidden=!this.longAvailable||automatic;
    this.$('sections-control').hidden=!longer||!native;
    this.$('count').max=automatic||longer?'10000':'121';
    this.$('limits').textContent=this.defaultLimitText();
    this.$('start-job').textContent=native?'Prepare HDR video':'Convert to HDR';
    this.$('source-label').textContent=native?'HDR footage · preserve HDR':'SDR footage → HDR';
    this.$('source-note').textContent=native?'Keep HDR colour when preparing this clip for LTX editing. No SDR conversion is needed.':'Untagged video uses Rec.709. Adjust in colour settings.';
    this.$('use-video').hidden=!(native&&this.$('source-kind').value==='own'&&this.ownAsset?.id&&this.onUseVideo);
    if(this.active)this.sourceChanged();
    this.syncTrimmer();
    this.showFrameLimit();
  }
  sourceChanged(){
    if(!this.active)return;
    const kind=this.$('source-kind').value,asset=kind==='sequence'?this.sequenceAsset:kind==='upload'?this.getSource():kind==='own'?this.ownAsset:null;
    this.renderSource(kind,asset);
    this.fps=sourceFrameRate(null,asset);
    const projectId=kind==='result'?this.getSource()?.projectId:null;
    const sourceKey=JSON.stringify([kind,asset?.id,projectId,this.outputRef?.filename,this.outputRef?.subfolder]);
    if(sourceKey!==this.sourceInfoKey){this.sourceModeManual=false;this.sourceInfoKey=sourceKey;this.sourceInfo=null;this.frameLimit=null;this.modelSetupRevision=(this.modelSetupRevision||0)+1;this.modelSetupKey=null;const revision=this.sourceInfoRevision=(this.sourceInfoRevision||0)+1,editRevision=this.rangeEditRevision||0;this.updateRangeSummary();
      if(kind==='sequence'&&asset?.count){this.acceptSourceInfo({frames:asset.count,width:asset.width,height:asset.height,fps:Number(this.$('sequence-fps').value)},editRevision);}
      else if((kind==='output'&&this.outputRef)||(kind==='result'&&projectId)||((kind==='own'||kind==='upload')&&asset?.id)){
        const body={source_kind:kind==='own'?'upload':kind,source_id:asset?.id,project_id:projectId,output_ref:this.outputRef};
        void this.request('/zura/studio/hdr/source-info',body).then(info=>{if(revision!==this.sourceInfoRevision)return;if(!Number.isInteger(info?.frames)||info.frames<1)throw new Error('Invalid frame information');this.acceptSourceInfo(info,editRevision);if(this.sourceInfoError&&this.$('status').textContent===this.sourceInfoError&&!this.busy)this.status('');this.sourceInfoError=null;if(this.active)void this.refreshModelSetup();}).catch(()=>{if(!this.active||revision!==this.sourceInfoRevision)return;this.sourceInfoKey=null;if(!this.busy){this.sourceInfoError='Could not read this video’s frame range. Re-select the source and try again.';this.status(this.sourceInfoError);}});
      }
    }
    const key=JSON.stringify([this.$('mode').value,this.$('output').value,kind,asset?.width,asset?.height,this.longAvailable&&this.$('long').checked]);
    if(key!==this.modelSetupKey){this.modelSetupKey=key;this.frameLimit=null;this.$('limits').textContent=this.defaultLimitText();void this.refreshModelSetup();}
  }
  renderSource(kind,asset){
    let url=kind==='output'&&this.outputRef?this.url(this.outputRef):asset?.preview_url||asset?.url||'';
    if(kind!=='output'&&url.startsWith('/'))url=this.api.apiURL(url);
    if(!url&&asset?.file){const parts=asset.file.split('/');url=this.api.apiURL('/view?'+new URLSearchParams({filename:parts.pop(),subfolder:parts.join('/'),type:'input'}));}
    const sourceButton=this.$('add-video');
    sourceButton.querySelector('span').textContent=url?'Source video':'Add video';
    sourceButton.classList.toggle('has-media',!!url);
    sourceButton.setAttribute('aria-label',url?'Preview source video':'Add source video');
    sourceButton.title=asset?.name||'Source video';
    this.sourceAttachment.remove.hidden=!url||kind!=='own';
    this.sourceAttachment.remove.disabled=this.busy;
    setAttachmentVideoThumbnail(sourceButton,asset?.thumbnail_url&&this.api.apiURL(asset.thumbnail_url),url);
    const key=kind+':'+(url||asset?.id||'');if(key===this.sourcePreviewKey)return;this.sourcePreviewKey=key;this.sourcePreviewUrl=url;this.completedResult=null;this.hlgResult=null;this.$('use-result').hidden=true;
    const video=this.$('source-preview');video.pause?.();video.hidden=!url;if(url)video.src=url;else video.removeAttribute('src');
    this.$('preview').hidden=true;this.$('result').hidden=true;this.$('empty').hidden=!!url;
    if(kind==='sequence'&&asset)this.$('empty').querySelector('h3').textContent='EXR frames ready';
    else this.$('empty').querySelector('h3').textContent='Import a video to get started';
  }
  showResult(preview){this.$('source-preview').pause?.();this.$('source-preview').hidden=true;this.$('empty').hidden=true;this.$('preview').src=this.url(preview);this.$('preview').hidden=false;this.$('result').hidden=false;}
  defaultLimitText(){
    const native=this.$('mode').value==='native',automatic=!native&&this.longAvailable;
    if(automatic)return 'SDR ranges process automatically in overlapping sections when they exceed this resolution’s capacity. Check the joins in the preview.';
    if(this.longAvailable&&this.$('long').checked)return 'Longer clips use overlapping sections. Check the joins and allow extra time and disk space.';
    return native?'Preview: HLG/PQ video or EXR sequence. 1–121 frames per run, even dimensions between 32 and 2048 px; large selections need fewer frames. Requires the LTX 2.5 Refine Details LoRA. The model may alter motion or appearance.':'Up to 121 frames per run. Large frame selections may need to be shorter.';
  }
  showFrameLimit(){
    const native=this.$('mode').value==='native',automatic=!native&&this.longAvailable;
    if(this.frameLimit){
      const {width,height,maxFrames}=this.frameLimit;
      if(Number.isInteger(maxFrames)&&maxFrames>0)this.$('limits').textContent=automatic?`Processes in sections of up to ${maxFrames} frames at ${width} × ${height}; choose any source range. Check the joins in the preview.`:`Up to ${maxFrames} frames per conversion at ${width} × ${height} (software limit). Available memory may require less.${native?' The model may alter motion or appearance.':''}`;
      else this.$('limits').textContent='This resolution exceeds the per-conversion padding limit. Choose smaller footage.';
    }
    this.syncTrimmer();
  }
  async refreshModelSetup(){
    const revision=this.modelSetupRevision=(this.modelSetupRevision||0)+1;
    const kind=this.$('source-kind').value,asset=kind==='sequence'?this.sequenceAsset:kind==='upload'?this.getSource():kind==='own'?this.ownAsset:null;
    const query=new URLSearchParams({mode:this.$('mode').value,output:this.$('output').value,exr_storage:selectedEXRStorage(this.outputSettings,this.$('output').value),long:this.longAvailable&&this.$('long').checked?'1':'0'});
    const dimensions=this.sourceInfo||asset;
    if(Number.isInteger(dimensions?.width)&&Number.isInteger(dimensions?.height)){query.set('width',dimensions.width);query.set('height',dimensions.height);}
    try{
      const context=await this.request('/zura/studio/hdr/readiness?'+query);
      if(revision!==this.modelSetupRevision)return;
      if(typeof context.longPreview==='boolean')this.setLongAvailable(context.longPreview);
      if(revision!==this.modelSetupRevision)return;
      this.models.setContext(context);
      this.frameLimit=context.frameLimit||null;
      this.showFrameLimit();
      if(!this.models.packages.length)await this.models.load();
      if(revision===this.modelSetupRevision&&(this.models.packages.length||!this.models.progress.textContent))this.models.progress.textContent='';
    }catch(error){if(revision===this.modelSetupRevision){this.models.setContext(null);this.models.progress.textContent='Could not check HDR dependencies. Restart ComfyUI and try again.';}}
  }
  async uploadSequence(files){
    if(this.busy||!files?.length)return;
    this.busy=true;this.loras.setBusy(true);this.$('start-job').disabled=true;this.$('add-sequence').disabled=true;this.status('Uploading EXR frames…');
    try{
      const data=new FormData();for(const file of files)data.append('frames',file,file.name);
      const response=await this.api.fetchApi('/zura/studio/hdr/exr-sequence',{method:'POST',body:data});
      const asset=await response.json();if(!response.ok)throw new Error(asset.error?.message||asset.error||'Could not upload EXR sequence.');
      if(!asset.id)throw new Error('EXR sequence was not accepted.');
      this.sequenceAsset=asset;this.$('sequence-name').textContent=`${asset.count} frames · ${asset.width} × ${asset.height}`;
      this.$('count').value=String(Math.min(asset.count,121));this.updateRangeSummary();this.sourceChanged();this.status('EXR frames ready.');
    }catch(error){this.status(error.message||'Could not upload EXR sequence.');}
    finally{this.busy=false;this.loras.setBusy(false);this.$('start-job').disabled=false;this.$('add-sequence').disabled=false;this.$('sequence-files').value='';}
  }
  async uploadVideo(file){
    if(this.busy)return;this.busy=true;this.loras.setBusy(true);this.$('start-job').disabled=true;this.$('add-video').disabled=true;this.status('Uploading video…');
    try{const form=new FormData();form.append('file',file);const response=await this.api.fetchApi('/zura/studio/upload?kind=video',{method:'POST',body:form});const asset=await response.json();if(!response.ok)throw new Error(asset.error?.message||asset.error||'Could not upload video.');this.ownAsset=asset;this.$('video-name').textContent=asset.name||file.name;this.updateMode();this.status('Video ready.');}
    catch(error){this.status(error.message||'Could not upload video.');}
    finally{this.busy=false;this.loras.setBusy(false);this.$('start-job').disabled=false;this.$('add-video').disabled=false;}
  }
  async request(path,body){const response=await this.api.fetchApi(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});let data;try{data=await response.json();}catch{throw new Error('ComfyUI could not respond.');}if(!response.ok)throw new Error(data.error?.message||data.error||'Could not complete the request.');return data;}
  async graph(studio){
    if(this.starting||this.busy)throw Error('The next HDR section’s graph will be available once it reaches the queue.');
    const asset=this.getSource(),kind=this.$('source-kind').value,sourceKind=kind==='own'?'upload':kind;
    const sourceId=kind==='sequence'?this.sequenceAsset?.id:kind==='own'?this.ownAsset?.id:asset?.id;
    if(!sourceId&&!this.outputRef&&!asset?.projectId)throw Error('Add footage to prepare the HDR graph.');
    const route=this.$('mode').value==='native'?'/zura/studio/hdr/native-graph':'/zura/studio/hdr/graph';
    const prepared=await this.request(route,aeFrameRequest(this,{source_kind:sourceKind,source_id:sourceId,output_ref:this.outputRef,project_id:asset?.projectId,start_frame:Number(this.$('start').value),frame_count:Number(this.$('count').value),sequence_fps:Number(this.$('sequence-fps').value),colour_space:this.$('colour').value,output:this.$('output').value,exr_storage:selectedEXRStorage(this.outputSettings,this.$('output').value),custom_loras:this.loras.value()}));
    const graph=await prepareAEFrameGraph(this,prepared.graph);
    await openStudioGraph(studio,graph.graph,'Convert to HDR · Current settings','hdr');
  }
  async start(){
    if(this.starting)return;
    if(this.longClient.busy){this.longUpdate({state:'reconnecting'});void this.longClient.resume();return;}
    if(this.busy){this.status('An HDR operation is already in progress. Wait for it to finish or cancel it.');return;}
    this.starting=true;
    this.$('start-job').disabled=true;this.$('start-job').textContent='Checking HDR setup…';this.$('progress').hidden=false;this.$('progress').removeAttribute('value');this.status('Preparing HDR conversion…');
    try{return await this.runStart();}
    catch(error){this.status(error.message||'HDR conversion could not start. Check setup and try again.');if(!this.job&&!this.longClient.busy)this.finish();}
    finally{this.starting=false;if(!this.busy){this.$('start-job').disabled=false;this.$('progress').hidden=true;}this.$('start-job').textContent=this.busy?'Converting HDR…':this.$('mode').value==='native'?'Prepare HDR video':'Convert to HDR';}
  }
  async runStart(){
    if(this.busy)return;
    try{const ae=aeFrameContract(this);if(ae){this.$('start').value='0';this.$('count').value=String(ae.frameCount);this.$('sequence-fps').value=String(aeFrameRate(ae));if(ae.frameCount>121&&this.longAvailable)this.$('long').checked=true;}}catch(error){this.status(error.message);return;}
    const asset=this.getSource(),sourceKind=this.$('source-kind').value;
    if(asset?.busy){this.status('Wait for the current Studio job to finish.');return;}
    if(sourceKind==='upload'&&!asset?.id){this.status('Add a source video first.');return;}
    if(sourceKind==='result'&&!asset?.projectId){this.status('Generate an LTX video first.');return;}
    if(sourceKind==='sequence'&&!this.sequenceAsset?.id){this.status('Add your EXR frames first.');return;}
    if(sourceKind==='own'&&!this.ownAsset?.id){this.status('Choose a video first.');return;}
    if(sourceKind==='output'&&!this.outputRef){this.status('Choose an LTX result first.');return;}
    const start=Number(this.$('start').value),count=Number(this.$('count').value);
    const dimensions=this.sourceInfo||asset;
    if(this.$('mode').value==='sdr'&&(Number.isInteger(dimensions?.width)||Number.isInteger(dimensions?.height))&&!Number.isInteger(this.frameLimit?.maxFrames)){
      if(!this.models.context){this.status('Checking this source’s HDR capacity before starting.');await this.refreshModelSetup();}
      if(!this.models.context){this.status('Could not check this source’s HDR capacity. Check model setup, then try again.');return;}
      if(!Number.isInteger(this.frameLimit?.maxFrames)){this.status('This resolution exceeds the per-conversion HDR limit. Choose smaller footage.');return;}
    }
    const needsAutomaticSections=this.$('mode').value==='sdr'&&Number.isInteger(this.frameLimit?.maxFrames)&&count>this.frameLimit.maxFrames;
    if(needsAutomaticSections&&!this.longAvailable){this.status('This frame range needs section processing. Check model setup, then try again.');return;}
    const longer=needsAutomaticSections||this.longAvailable&&this.$('long').checked,limit=longer?10000:121;
    if(!Number.isInteger(start)||start<0||!Number.isInteger(count)||count<1||count>limit){this.status(`Choose a valid first frame and 1–${limit} frames.`);return;}
      this.$('use-result').hidden=true;this.busy=true;this.updateRangeSummary();this.loras.setBusy(true);this.$('start-job').disabled=true;this.$('result').hidden=true;this.$('progress').hidden=false;this.$('progress').removeAttribute('value');this.status(needsAutomaticSections?'Checking source and section limit…':'Checking source and model…');
    try{
      this.activeEXRStorage=selectedEXRStorage(this.outputSettings,this.$('output').value);try{this.storage.setItem('zura-hdr-active-exr-storage',this.activeEXRStorage);}catch{}
      const actualKind=sourceKind==='own'?'upload':sourceKind,sourceId=sourceKind==='sequence'?this.sequenceAsset.id:sourceKind==='own'?this.ownAsset.id:asset?.id;
      if(longer){await this.longClient.start(aeFrameRequest(this,{mode:this.$('mode').value,source_kind:actualKind,source_id:sourceId,output_ref:this.outputRef,project_id:asset?.projectId,start_frame:start,frame_count:count,sequence_fps:Number(this.$('sequence-fps').value),colour_space:this.$('colour').value,output:this.$('output').value,exr_storage:selectedEXRStorage(this.outputSettings,this.$('output').value),section_frames:this.$('mode').value==='native'?Number(this.$('sections').value):121,custom_loras:this.loras.value(),client_id:this.api.clientId||'zura-hdr'}));return;}
      const route=this.$('mode').value==='native'?'/zura/studio/hdr/native-graph':'/zura/studio/hdr/graph';
      const prepared=await this.request(route,aeFrameRequest(this,{source_kind:actualKind,source_id:sourceId,output_ref:this.outputRef,project_id:asset?.projectId,start_frame:start,frame_count:count,sequence_fps:Number(this.$('sequence-fps').value),colour_space:this.$('colour').value,output:this.$('output').value,exr_storage:selectedEXRStorage(this.outputSettings,this.$('output').value),custom_loras:this.loras.value()}));
      const scope=studioGraphScope(this,'hdr');
      const matched=await prepareAEFrameGraph(this,prepared.graph);const queued=await this.request('/prompt',{prompt:matched.graph,client_id:this.api.clientId||'zura-hdr',...(matched.config.ae_frame_contract?{extra_data:{ae_frame_contract:matched.config.ae_frame_contract}}:{})});
      if(!queued.prompt_id)throw new Error('ComfyUI did not accept the HDR conversion.');
      rememberStudioGraph(this,'hdr',matched.graph,queued.prompt_id,scope);this.lastGraphPrompt=queued.prompt_id;
      this.job=queued.prompt_id;this.currentNode=null;try{this.storage.setItem('zura-hdr-active-job',this.job);}catch{}this.$('cancel').hidden=false;this.status('Queued · waiting for ComfyUI…');this.poll();
    }catch(error){this.status(error.message);this.finish();}
  }
  url(file){return this.api.apiURL('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:file.type||'output'}));}
  longUpdate(job){
    const state=job.state,previousPrompt=this.longPrompt,previousState=this.longState;this.busy=!['complete','cancelled','failed','unknown'].includes(state);this.loras.setBusy(this.busy);
    this.$('start-job').disabled=this.busy;this.$('cancel').hidden=!this.busy||!this.longClient.id;this.$('cancel').disabled=state==='cancelling';
    this.longPrompt=job.active_prompt_id||null;if(this.longPrompt)this.lastGraphPrompt=this.longPrompt;
    this.longState=state;
    this.longSection=Number.isInteger(job.total)&&job.total>0?`Segment ${Math.min(job.completed+1,job.total)} of ${job.total}`:null;
    if(state==='complete'){
      const files=job.result?.files||[],preview=job.result?.preview,hlg=deliveryVideoFile(files),exr=files.find(f=>f.filename.endsWith('.zip'));
      if(!preview||(!hlg&&!exr)){this.status('HDR conversion finished without the requested files.');this.finish();return;}
      this.completedResult={files:[hlg,exr].filter(Boolean),preview,...(job.result?.colour?{colour:job.result.colour}:{}),exr_storage:normaliseEXRStorage(job.result?.exr_storage||job.exr_storage||this.activeEXRStorage)};this.showResult(preview);this.hlgResult=hlg||null;this.$('use-result').hidden=!hlg||!this.onUseResult;for(const [name,file] of [['hlg',hlg],['exr',exr]]){this.$(name).hidden=!file;if(file)this.$(name).href=this.url(file);}
      this.status('HDR conversion complete.');this.finish();return;
    }
    if(state==='cancelled'||state==='failed'||state==='unknown'){this.status(job.error|| (state==='cancelled'?'HDR conversion cancelled.':'HDR conversion failed.'));this.finish();return;}
    // Polling repeats the same section status every two seconds. Preserve live
    // sampler progress until the active prompt or processing phase changes.
    if(state==='rendering'&&previousState==='rendering'&&this.longPrompt&&this.longPrompt===previousPrompt&&this.currentNode)return;
    if(this.longPrompt!==previousPrompt||state!=='rendering'){this.currentNode=null;this.sampleClock=null;}
    this.$('progress').hidden=false;this.$('progress').removeAttribute('value');
    this.status(state==='cancelling'?'Cancelling HDR conversion…':state==='reconnecting'?'Reconnecting to your HDR conversion…':state==='cancel-error'?(job.error||'Could not cancel. Try again.'):state==='exporting'?'Saving HDR video and EXRs…':this.longSection?`${this.longSection} · processing`:'Preparing HDR conversion…');
  }
  async poll(){
    if(!this.job)return;
    try{
      const history=await this.request('/history/'+encodeURIComponent(this.job)),item=history[this.job];
      if(!item){
        const queue=await this.request('/queue');
        const pending=[...(queue.queue_pending||[]),...(queue.queue_running||[])];
        if(!this.currentNode&&!this.cancelling){const running=(queue.queue_running||[]).some(entry=>entry[1]===this.job);this.status(running?'Loading models and preparing HDR video…':'Queued · waiting for ComfyUI…');}
        if(!pending.some(entry=>entry[1]===this.job)){
          const again=await this.request('/history/'+encodeURIComponent(this.job));
          if(!again[this.job]){this.status(this.cancelling?'HDR conversion cancelled.':'This conversion is no longer in the ComfyUI queue. Start it again.');this.finish();return;}
        }
        this.timer=setTimeout(()=>this.poll(),2000);return;
      }
      if(item.status?.status_str==='error'){this.status(this.cancelling?'HDR conversion cancelled.':'HDR conversion failed. Check ComfyUI’s job details.');this.finish();return;}
      const outputs=item.outputs||{},preview=outputs.zura_hdr_save_preview?.images?.[0];
      const hlg=outputs.zura_hdr_save_video?.images?.[0],exr=outputs.zura_hdr_archive?.files?.[0];
      if(!preview || (!hlg&&!exr)){this.status('HDR conversion finished without the requested files.');this.finish();return;}
      this.completedResult={files:[hlg,exr].filter(Boolean),preview,exr_storage:this.activeEXRStorage||'half'};this.showResult(preview);this.hlgResult=hlg||null;this.$('use-result').hidden=!hlg||!this.onUseResult;for(const [name,file] of [['hlg',hlg],['exr',exr]]){this.$(name).hidden=!file;if(file)this.$(name).href=this.url(file);}
      this.status('HDR conversion complete.');this.finish();
    }catch(error){if(!this.job)return;this.currentNode=null;this.$('progress').removeAttribute('value');this.status('Connection interrupted. Reconnecting to your HDR conversion…');this.timer=setTimeout(()=>this.poll(),2000);}
  }
  async cancel(){if(this.longClient.busy){await this.longClient.cancel();return;}if(!this.job||this.cancelling)return;this.cancelling=true;this.$('cancel').disabled=true;this.status('Cancelling HDR conversion…');try{await this.request('/queue',{delete:[this.job]});await this.request('/interrupt',{prompt_id:this.job});}catch(error){this.cancelling=false;this.$('cancel').disabled=false;this.status('Could not request cancellation. Try again.');}}
  finish(){clearTimeout(this.timer);this.timer=null;this.job=null;this.longPrompt=null;this.longSection=null;this.cancelling=false;try{this.storage.removeItem('zura-hdr-active-job');this.storage.removeItem('zura-hdr-active-exr-storage');}catch{}this.busy=false;this.updateRangeSummary();this.loras.setBusy(false);this.$('start-job').disabled=false;this.$('cancel').hidden=true;this.$('cancel').disabled=false;this.$('progress').hidden=true;if(this.completedResult?.preview&&this.$('result').hidden){this.showResult(this.completedResult.preview);this.$('use-result').hidden=!this.hlgResult||!this.onUseResult;}}
  close(){clearTimeout(this.timer);this.longClient.close();this.modelSetupRevision=(this.modelSetupRevision||0)+1;this.models.dispose();this.trimmer?.close();this.root.ownerDocument.removeEventListener('keydown',this.onEscape);this.api.removeEventListener?.('progress',this.onProgress);this.disposeExecuting?.();this.$('preview').pause?.();this.root.remove();}
}
