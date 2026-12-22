import {paintoutOutputRoles} from './paintout_outputs.js';
import {ShotComparison} from './studio_compare.js';
import {attachWorkspaceSamplePreview} from './studio_live_preview.js';

/** Source playback, frame previews and output selection for both repair workspaces. */
export class PaintoutMediaWorkspace {
  message(text){this.messageRevision=(this.messageRevision||0)+1;this.previewError=null;this.$('message').textContent=text||'';this.$('message').hidden=!text;}
  previewFailed(text){this.message(text);this.previewError=text;}
  clearPreviewError(){if(this.previewError&&this.$('message').textContent===this.previewError)this.message('');else this.previewError=null;}

  seek(frame){if(!this.sourceInfo)return;if(this.ripple&&this.editor?.active)frame=this.state.startFrame;this.playhead=Math.max(0,Math.min(this.sourceInfo.frames-1,Math.round(frame)));this.updatePlayhead();if(this.editor?.active){this.editor.frameChanged();return;}if(this.view!=='source')this.preview('source');else if(!this.$('video').hidden&&this.sourcePlaybackURL())this.$('video').currentTime=this.playhead/this.fps();else this.preview('source');}

  syncFrameInputs(){
    if(document.activeElement!==this.$('frame'))this.$('frame').value=this.playhead;
    this.$('scrub').value=this.playhead;
  }

  updatePlayhead(){this.syncFrameInputs();this.editor?.update();}

  followSourcePlayback(){
    const video=this.$('video');
    if(video.hidden||this.editor?.active||this.view!=='source'||this.sourceInfo?.kind!=='video')return;
    const frame=Math.min(this.sourceInfo.frames-1,Math.floor(video.currentTime*this.fps()+1e-6));
    if(!Number.isFinite(frame)||frame<0||frame===this.playhead)return;
    this.playhead=frame;
    this.syncFrameInputs();
    const timeline=this.editor?.timeline;
    if(!timeline)return;
    if(timeline.state.playhead!==frame&&timeline.actionFrame)timeline.closeFrameActions();
    const outsideWindow=frame<timeline.visibleStart()||frame>=timeline.visibleEnd();
    if(outsideWindow&&timeline.userZoom&&frame>=timeline.domainStart&&frame<timeline.domainEnd){
      timeline.update({playhead:frame});
    }else{
      timeline.state.playhead=frame;
      if(!timeline.dragging)timeline.range.value=String(frame);
      timeline.updateReadout();
      timeline.updatePlayheadLine();
    }
  }

  sourcePlaybackURL(info=this.sourceInfo,file=this.state.source){
    const url=info?.playback_url||info?.media_url;
    return url&&this.videoFallback?.get(file)!==url?url:'';
  }

  preview(kind=this.view){

    const request=this.previewRequest=(this.previewRequest||0)+1,source=this.state.source,mask=this.state.mask,colour=this.state.sourceColour,messageRevision=this.messageRevision;

    const projectMask=this.state.maskProject&&this.state.maskRevision!=null;

    if(kind==='result'&&!this.result||kind==='anchor'&&!this.state.anchors[this.selected]||kind==='mask'&&!this.state.mask&&!projectMask)kind='source';

    if(kind==='mask'&&this.editor&&this.state.source){

      this.view='mask';this.editor.stage='mask';this.state.editorStage='mask';this.editor.active=true;this.editor.candidate=null;this.comparison?.hide();this.$('comparison').hidden=true;this.$('video').pause();this.$('video').hidden=true;this.$('image-slot').hidden=true;this.$('empty').hidden=true;

      this.editor.frameChanged(true);this.render();return;

    }

    if(kind==='anchor'&&this.editor&&!this.busy()){this.editor.selectFrame(this.selected);this.render();return;}

    if(this.editor){const stage=kind==='source'&&(this.editor.stage==='trim'||this.state.editorStage==='trim')?'trim':'render';this.editor.active=false;this.editor.stage=stage;if(!this.editor.loadingProject)this.state.editorStage=stage;this.editor.sequence++;this.editor.previewSequence++;this.editor.frameLoading=false;}

    this.view=kind;this.comparison?.hide();this.$('comparison').hidden=true;this.$('video').pause();this.$('video').hidden=true;this.$('image-slot').hidden=true;this.$('empty').hidden=!!this.state.source||kind==='result';

    let src='',video=false;

    if(kind==='result'){this.nativeSamplePreview?.clear();const preview=this.resultPreviewFile();src=preview?this.outputURL(preview):'';video=!!preview&&!/\.(png|tiff?|jpe?g|webp)$/i.test(preview.filename);this.$('history').open=false;for(const popup of this.page.querySelectorAll('form details[open]'))popup.open=false;}

    else if(kind==='anchor'){const a=this.state.anchors[this.selected];src=a.file?this.thumbnail(a.preview_file||a.file,0,a.preview_file?(a.preview_colour_space||'srgb_display'):a.colour_space,1280):this.thumbnail(this.state.source,a.frame,this.state.sourceColour,1280);}

    else if(kind==='mask'&&this.maskInfo){const playback=this.sourcePlaybackURL(this.maskInfo,mask);video=!!playback;src=playback?this.url(playback):this.thumbnail(mask,Math.min(this.playhead,this.maskInfo.frames-1),'srgb_display',1280);}

    else if(this.sourceInfo&&source){const playback=this.sourcePlaybackURL();video=!!playback;src=playback?this.url(playback):this.thumbnail(source,this.playhead,colour,1280);}

    const current=()=>this.previewRequest===request&&this.state.source===source&&this.state.mask===mask&&this.state.sourceColour===colour&&this.view===kind&&!this.editor?.active;
    const mayReport=()=>current()&&(this.messageRevision===messageRevision||!!this.previewError);
    const showFrame=(url,loading=false)=>{
      const slot=this.$('image-slot'),image=document.createElement('img');
      image.alt='Paintout preview';
      image.onerror=()=>{if(!loading&&mayReport())this.previewFailed('Preview unavailable. Check the file and its colour space.');};
      image.onload=()=>{if(!loading&&current())this.clearPreviewError();};
      image.src=url;slot.replaceChildren(image);slot.hidden=false;
    };
    if(src&&video){
      const el=this.$('video');
      const isSource=kind==='source'||kind==='mask';
      const file=kind==='source'?source:mask,info=kind==='source'?this.sourceInfo:this.maskInfo;
      const playback=isSource?this.sourcePlaybackURL(info,file):null;
      const owned=()=>current()&&el.getAttribute('src')===src;
      const unavailable=()=>{
        if(!owned())return;
        const report=mayReport();
        if(isSource){
          this.videoFallback??=new Map();
          this.videoFallback.set(file,playback);
          this.preview(kind);
          if(report)this.previewFailed('This codec cannot play in the browser. Use the frame slider to inspect the footage.');
        }else if(report)this.previewFailed('The result video could not load. Download it to play in your video editor.');
      };
      const ready=()=>{
        if(!owned())return;
        // Audio may decode successfully even when Chromium cannot read the video track.
        if(!el.videoWidth||!el.videoHeight){unavailable();return;}
        el.hidden=false;this.$('image-slot').hidden=true;this.clearPreviewError();
      };
      el.onerror=unavailable;el.onloadeddata=ready;
      if(el.getAttribute('src')!==src)el.setAttribute('src',src);
      el.currentTime=kind==='result'?0:this.playhead/this.fps();
      if(el.error)unavailable();
      else if(el.readyState>=2)ready();
      else if(isSource&&info?.playback_url){
        showFrame(this.thumbnail(file,this.playhead,kind==='mask'?'srgb_display':colour,512),true);
      }
    }else if(src)showFrame(src);

    if(!current())return;
    this.previewZoom?.update(`${kind}:${src}`);
    this.render();

  }

  outputURL(file){return this.url('/view?'+new URLSearchParams({filename:file.filename,subfolder:file.subfolder||'',type:'output'}));}
  resultPreviewFile(){if(!this.result)return null;const roles=paintoutOutputRoles(this.result);return roles.preview||roles.sdrMaster||roles.hlgMaster||(/\.(png|tiff?|jpe?g|webp)$/i.test(roles.master?.filename||'')?roles.master:null);}
  resultMasterFile(){return this.result?paintoutOutputRoles(this.result).master:null;}

  async exportFrame(){

    if(this.busy()||!this.state.source)return;
    const source=this.state.source,frame=this.playhead,colour=this.state.sourceColour,opening=this.openRequest;
    const current=()=>this.openRequest===opening&&this.state.source===source;
    this.exporting=true;this.render();this.message('Saving the full-resolution source frame…');

    try{
      const data=await this.fetch('/zura/paintout/export-frame',{file:source,frame,colour_space:colour});
      if(!current())return;
      const link=this.$('export-link');link.href=this.url(data.url);link.hidden=false;link.textContent=`Download frame ${frame}`;
      this.message(`Frame ${frame} saved.`);
    }

    catch(e){if(current())this.message(this.requestError(e));}finally{this.exporting=false;this.render();}

  }

  async open(){
    const request=this.openRequest=(this.openRequest||0)+1,source=this.state.source,mask=this.state.mask,colour=this.state.sourceColour;
    let expectedInfo=this.sourceInfo;
    const current=()=>this.openRequest===request&&!this.page.hidden&&this.state.source===source&&this.state.mask===mask&&this.state.sourceColour===colour&&this.sourceInfo===expectedInfo&&!this.exporting&&!this.plate?.inline&&this.owner?.mode!=='image';
    attachWorkspaceSamplePreview(this);if(!this.modelInfo)this.loadModels();
    if(source){try{const info=await this.info(source);if(!current())return;expectedInfo=this.sourceInfo=info;if(mask){const maskInfo=await this.info(mask);if(!current())return;this.maskInfo=maskInfo;}}catch(e){if(!current())return;this.message(this.requestError(e));}}
    if(!current())return;const stage=this.state.editorStage,keepClean=stage==='clean'&&this.plate?.propagation()&&!!this.editor?.selected();if(!keepClean)this.preview(this.result?'result':'source');if(this.job)this.startPolling();if(source)await this.editor?.setStage(stage==='trim'?'trim':keepClean?'clean':this.state.mode==='full'||this.result?'render':stage||'mask');if(current()&&this.editor?.toolJob)this.editor.startPolling();
  }

  renderResultControls(){
    const result=this.result,show=this.view==='result'&&!!result;
    const preview=this.resultPreviewFile(),master=this.resultMasterFile();
    this.$('compare').hidden=!(show&&preview&&result.config.source===this.state.source&&this.sourcePlaybackURL());
    const download=this.$('download');
    download.hidden=!show||!master;
    if(master){
      download.href=this.outputURL(master);
      download.textContent=/\.(zip|exr)$/i.test(master.filename)?'Download EXR':/\.(png|tiff?|jpe?g|webp)$/i.test(master.filename)?'Download image':'Download video';
    }else download.removeAttribute('href');

    const status=this.$('result-status');
    status.hidden=!show||!!this.job||this.submitting;
    if(show){
      const frames=result.config.frameCount;
      status.textContent=preview?`Ready · ${frames} frames`:`Saved · ${frames} frames · Download the master to view it.`;
    }
  }

  compare(){
    const playback=this.sourcePlaybackURL(),preview=this.resultPreviewFile();
    if(!preview||this.result.config.source!==this.state.source||!playback)return;
    this.$('video').pause();
    this.comparison??=new ShotComparison(this.$('comparison'));
    this.comparison.setView?.(this.previewZoom?.comparisonView?.());
    this.$('comparison').hidden=false;
    this.comparison.onClose=()=>{this.$('comparison').hidden=true;};
    const config=this.result.config;
    const offset=config.startFrame/(this.sourceInfo.kind==='video'?this.sourceInfo.fps:config.sequenceFps);
    this.comparison.show(this.url(playback),this.outputURL(preview),offset,{resultLabel:this.watermark?'Result':'Clean plate'});
  }

  close(){this.sharedPlate?.dialog?.close('cancel');this.previewRequest=(this.previewRequest||0)+1;this.openRequest=(this.openRequest||0)+1;this.modelDownloads?.close();this.editor?.close();this.save();this.stopPolling();this.previewZoom?.stopDraw();this.nativeSamplePreview?.dispose();this.nativeSamplePreview=null;this.comparison?.hide();this.$('video').pause();}
}
