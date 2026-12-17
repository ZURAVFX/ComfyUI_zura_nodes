import {maskIcons} from './paintout_icons.js';
const el=(tag,cls,text)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(text!==undefined)e.textContent=text;return e;};
const finite=(value,fallback)=>Number.isFinite(Number(value))?Number(value):fallback;

/** Timeline with distinct seek and clean-frame lanes. Frame labels stay absolute. */
export class PaintoutTimeline{
  constructor(container,{onSeek=()=>{},onCreate=()=>{},onSelect=()=>{},onEditFrame,onExportFrame,onImportFrame,onRemove=()=>{},onMaskSelect=()=>{},onTrim=()=>{},onMaskTrim=()=>{},onSegmentSelect=()=>{},onSegmentRemove=()=>{},onAddMask=()=>{}}={}){
    this.container=container;this.callbacks={onSeek,onCreate,onSelect,onEditFrame,onExportFrame,onImportFrame,onRemove,onMaskSelect,onTrim,onMaskTrim,onSegmentSelect,onSegmentRemove,onAddMask};
    this.state={startFrame:0,frameCount:1,fps:24,playhead:0,anchors:[],selected:-1,busy:false,thumbnail:null,maskRanges:[]};
    this.windowSize=Infinity;this.windowStart=0;this.dragging=false;
    this.root=el('section','zp-editor-timeline');this.root.setAttribute('aria-label','Paintout source timeline');
    this.header=el('div','zp-editor-timeline__header');this.title=el('strong','', 'Source timeline');
    this.zoomOut=el('button','zp-editor-icon-button');this.zoomOut.innerHTML=maskIcons.minus;this.zoomOut.type='button';this.zoomOut.setAttribute('aria-label','Zoom out timeline');this.zoomOut.title='Zoom out timeline';
    this.zoomIn=el('button','zp-editor-icon-button');this.zoomIn.innerHTML=maskIcons.plus;this.zoomIn.type='button';this.zoomIn.setAttribute('aria-label','Zoom in timeline');this.zoomIn.title='Zoom in timeline';
    this.zoomValue=el('span','zp-editor-timeline__zoom','100%');this.addFrame=el('button','zp-editor-add-frame');this.addFrame.type='button';this.addFrame.innerHTML=maskIcons['image-plus']+'<span>Add clean frame</span>';this.addFrame.title='Add a clean frame at the playhead (K)';this.addFrame.onclick=()=>{if(!this.state.busy)this.callbacks.onCreate(this.state.playhead);};this.header.append(this.title,this.addFrame,this.zoomOut,this.zoomValue,this.zoomIn);
    this.addMask=el('button','zp-editor-add-frame');this.addMask.type='button';this.addMask.innerHTML=maskIcons['circle-plus']+'<span>Add mask</span>';this.addMask.onclick=()=>{if(!this.state.busy)this.callbacks.onAddMask();};this.header.insertBefore(this.addMask,this.addFrame);
    this.maskLanes=el('div','zp-editor-mask-lanes');this.maskLanes.setAttribute('aria-label','Mask segments. Drag either end to trim.');
    this.lanes=el('div','zp-editor-timeline__lanes');
    this.cleanLane=el('div','zp-editor-timeline__clean-lane');this.cleanLane.setAttribute('role','group');this.cleanLane.setAttribute('aria-label','Clean frame cards. Click an empty position to add a clean frame.');
    this.cleanLabel=el('span','zp-editor-timeline__lane-label','Clean frames');
    this.cards=el('div','zp-editor-timeline__cards');this.cleanLane.append(this.cleanLabel,this.cards);
    this.ruler=el('div','zp-editor-timeline__ruler');this.ruler.setAttribute('role','group');this.ruler.setAttribute('aria-label','Scrub source footage');this.ruler.tabIndex=0;
    this.ticks=el('div','zp-editor-timeline__ticks');this.coverage=el('div','zp-editor-timeline__coverage');this.playheadLine=el('div','zp-editor-timeline__playhead');
    this.range=el('input','zp-editor-timeline__scrub');this.range.type='range';this.range.min='0';this.range.max='0';this.range.value='0';this.range.step='1';this.range.setAttribute('aria-label','Source frame');
    this.maskAnchors=el('div','zp-editor-timeline__mask-anchors');
    this.trimSelection=el('div','zp-editor-timeline__selected-range');
    this.trimHandles={};
    for(const edge of ['in','out']){
      const handle=el('button','zp-editor-trim-handle zp-editor-trim-handle--'+edge);handle.type='button';handle.dataset.trim=edge;handle.setAttribute('aria-label',edge==='in'?'Trim start frame':'Trim end frame');handle.innerHTML='<svg width="10" height="20" viewBox="0 0 10 20" aria-hidden="true"><path d="M3 4v12M7 4v12" stroke="currentColor" stroke-width="1.5"/></svg>';
      handle.onpointerdown=event=>{if(this.state.busy||this.state.trimEditable===false)return;event.preventDefault();event.stopPropagation();this.trimDrag=edge;handle.setPointerCapture(event.pointerId);};
      handle.onpointermove=event=>{if(this.trimDrag!==edge)return;event.preventDefault();this.trimToPointer(edge,event,false);};
      handle.onpointerup=event=>{if(this.trimDrag!==edge)return;event.preventDefault();event.stopPropagation();this.trimToPointer(edge,event,true);this.trimDrag=null;if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);};
      handle.onpointercancel=event=>{if(this.trimDrag===edge){this.trimDrag=null;this.callbacks.onTrim(this.state.startFrame,this.state.startFrame+this.state.frameCount-1,true);}};
      handle.onkeydown=event=>{if(this.state.busy||this.state.trimEditable===false||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();event.stopPropagation();const current=edge==='in'?this.state.startFrame:this.state.startFrame+this.state.frameCount-1;this.trimTo(edge,event.key==='Home'?0:event.key==='End'?this.totalFrames-1:current+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?10:1),true);};
      this.trimHandles[edge]=handle;
    }
    this.ruler.append(this.trimSelection,this.trimHandles.in,this.trimHandles.out);
    this.ruler.append(this.ticks,this.coverage,this.playheadLine,this.range,this.maskAnchors);
    this.readout=el('div','zp-editor-timeline__readout');this.frameText=el('span','','Frame 0');this.timeText=el('span','','00:00:00:00');this.help=el('span','zp-editor-timeline__hint','Scrub to a frame, then choose Add clean frame · K');
    this.trimText=el('span','zp-editor-timeline__trim-readout');this.trimText.title='Drag the In and Out handles to trim. Arrow keys adjust a focused handle.';this.readout.append(this.frameText,this.timeText,this.trimText,this.help);this.lanes.append(this.cleanLane,this.ruler,this.maskLanes,this.readout);this.root.append(this.header,this.lanes);container.append(this.root);
    if(onEditFrame)this.createFrameActions();
    this.range.addEventListener('input',()=>{this.dragging=true;this.seekFromInput(true);});
    this.range.addEventListener('change',()=>{this.dragging=false;this.seekFromInput(false);});
    this.range.addEventListener('keydown',event=>{if(['ArrowLeft','ArrowRight','Home','End','PageUp','PageDown'].includes(event.key)){event.stopPropagation();}});
    this.cleanLane.addEventListener('click',event=>this.createAtPointer(event));
    this.ruler.addEventListener('click',event=>{if(event.target===this.range||event.target.closest('button'))return;const rect=this.ruler.getBoundingClientRect();const t=Math.max(0,Math.min(1,(event.clientX-rect.left)/rect.width));this.seek(Math.round(this.visibleStart()+t*(this.visibleEnd()-this.visibleStart()-1)));});
    this.root.addEventListener('keydown',event=>this.onKeydown(event));
    this.zoomIn.onclick=()=>this.setZoom(this.windowSize/1.5);this.zoomOut.onclick=()=>this.setZoom(this.windowSize*1.5);
    this.resizeObserver=typeof ResizeObserver!=='undefined'?new ResizeObserver(()=>this.render()):null;this.resizeObserver?.observe(this.root);
    this.render();
  }
  update(next={}){
    Object.assign(this.state,next);
    this.state.startFrame=Math.max(0,Math.trunc(finite(this.state.startFrame,0)));
    this.state.frameCount=Math.max(1,Math.trunc(finite(this.state.frameCount,1)));
    this.state.fps=Math.max(.001,finite(this.state.fps,24));
    this.state.playhead=Math.max(0,Math.trunc(finite(this.state.playhead,0)));
    const total=this.state.totalFrames||this.state.sourceFrames||this.state.startFrame+this.state.frameCount;
    this.totalFrames=Math.max(1,Math.trunc(finite(total,this.state.startFrame+this.state.frameCount)));
    this.domainStart=this.state.stage==='trim'?0:Math.max(0,Math.min(this.totalFrames-1,this.state.exportStart??0));
    this.domainEnd=this.state.stage==='trim'?this.totalFrames:Math.max(this.domainStart+1,Math.min(this.totalFrames,(this.state.exportEnd??this.totalFrames-1)+1));
    this.domainFrames=this.domainEnd-this.domainStart;
    const domainKey=`${this.state.stage==='trim'?'trim':'clip'}:${this.domainStart}:${this.domainEnd}`;
    if(this.domainKey!==domainKey){this.userZoom=false;this.windowStart=this.domainStart;this.domainKey=domainKey;}
    if(!this.userZoom||this.windowSize>=this.domainFrames)this.windowSize=this.domainFrames;
    if(this.state.playhead<this.windowStart||this.state.playhead>=this.visibleEnd())this.windowStart=this.state.playhead-Math.floor(this.windowSize/2);
    this.windowStart=Math.max(this.domainStart,Math.min(this.domainEnd-this.windowSize,this.windowStart));
    this.render();
  }
  visibleStart(){return this.windowStart;}
  visibleEnd(){return Math.min(this.domainEnd??this.totalFrames,this.windowStart+this.windowSize);}
  position(frame){const span=Math.max(1,this.visibleEnd()-this.visibleStart()-1);return Math.max(0,Math.min(100,(frame-this.visibleStart())/span*100));}
  seek(frame){const f=Math.max(this.domainStart??0,Math.min((this.domainEnd??this.totalFrames)-1,Math.round(frame)));this.state.playhead=f;this.range.value=String(f);this.updateReadout();this.updatePlayheadLine();this.callbacks.onSeek(f);}
  seekFromInput(final){const f=Number(this.range.value);this.state.playhead=f;this.updateReadout();this.updatePlayheadLine();this.callbacks.onSeek(f,{preview:!final});}
  createAtPointer(event){
    if(event.target.closest('.zp-editor-frame-card')||this.state.busy)return;
    const rect=this.cards.getBoundingClientRect();const fraction=Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width)));
    const frame=Math.max(this.domainStart??0,Math.min((this.domainEnd??this.totalFrames)-1,Math.round(this.visibleStart()+fraction*(this.visibleEnd()-this.visibleStart()-1))));
    this.callbacks.onCreate(frame);
  }
  trimToPointer(edge,event,commit){const rect=this.ruler.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width)));this.trimTo(edge,Math.round(this.visibleStart()+fraction*(this.visibleEnd()-this.visibleStart()-1)),commit);}
  trimTo(edge,frame,commit){
    if(this.state.trimEditable===false)return;
    let start=this.state.startFrame,end=start+this.state.frameCount-1;const minimum=this.state.trimMin??0,maximum=this.state.trimMax??this.totalFrames-1;
    if(edge==='in')start=Math.max(minimum,end-992,Math.min(end,Math.round(frame)));
    else end=Math.min(maximum,start+992,Math.max(start,Math.round(frame)));
    this.state.startFrame=start;this.state.frameCount=end-start+1;this.render();this.callbacks.onTrim(start,end,commit);
  }
  setZoom(frames){
    this.userZoom=true;
    this.windowSize=Math.max(Math.min(32,this.domainFrames),Math.min(this.domainFrames,Math.max(12,Math.round(frames/12)*12)));
    this.windowStart=Math.max(this.domainStart,Math.min(this.domainEnd-this.windowSize,this.state.playhead-Math.floor(this.windowSize/2)));this.render();
  }
  onKeydown(event){
    if(this.state.busy)return;
    if(event.defaultPrevented||event.target.matches('input,textarea,select,[contenteditable=true]')||event.target.closest('.zp-frame-actions-popover'))return;
    if(['clean','render'].includes(this.state.stage)&&event.key.toLowerCase()==='k'&&!event.ctrlKey&&!event.metaKey&&!this.state.busy){event.preventDefault();this.callbacks.onCreate(this.state.playhead);return;}
    if(event.key==='ArrowLeft'||event.key==='ArrowRight'){event.preventDefault();this.seek(this.state.playhead+(event.key==='ArrowLeft'?-1:1));}
  }
  updateReadout(){
    const frame=this.state.playhead;this.frameText.textContent=`Frame ${frame}`;
    const start=this.state.startFrame,end=start+this.state.frameCount-1;this.trimText.textContent=`${this.state.stage==='mask'?'Track range · ':''}In ${start} · Out ${end} · ${this.state.frameCount} frames${this.state.stage==='mask'?` · Clip ${this.state.exportStart}–${this.state.exportEnd}`:''}`;this.trimSelection.style.left=this.position(start)+'%';this.trimSelection.style.width=Math.max(0,this.position(end)-this.position(start))+'%';
    for(const [edge,frame]of [['in',start],['out',end]]){const handle=this.trimHandles[edge];handle.style.left=this.position(frame)+'%';handle.disabled=this.state.busy||this.state.trimEditable===false;handle.title=`${edge==='in'?'In':'Out'}: frame ${frame}. ${this.state.stage==='mask'?'Drag to set the tracking range.':'Drag to trim the exported clip.'}`;handle.setAttribute('aria-label',`${this.state.stage==='mask'?'Tracking':'Clip'} ${edge==='in'?'start':'end'} frame`);handle.setAttribute('aria-valuetext',String(frame));handle.hidden=this.state.trimEditable===false||frame<this.visibleStart()||frame>=this.visibleEnd();}
    this.timeText.textContent=`${(frame/this.state.fps).toFixed(3)} s · ${Number(this.state.fps.toFixed(3))} fps`;
    this.range.setAttribute('aria-valuetext',`Frame ${frame}`);
  }
  updatePlayheadLine(){this.playheadLine.style.left=`${this.position(this.state.playhead)}%`;}
  renderTicks(){
    this.ticks.replaceChildren();const start=this.visibleStart(),end=this.visibleEnd(),span=Math.max(1,end-start);
    const count=5;for(let index=0;index<=count;index++){
      const fraction=index/count,frame=Math.round(start+fraction*(span-1));const tick=el('span','zp-editor-timeline__tick',String(frame));tick.style.left=`${fraction*100}%`;this.ticks.append(tick);
    }
    this.coverage.replaceChildren();for(const range of this.state.maskRanges||[]){
      const from=Math.max(start,Math.trunc(finite(range.start??range.start_frame,0))),to=Math.min(end,Math.trunc(finite(range.end??range.end_frame,from)));
      if(to<from)continue;const mark=el('span','zp-editor-timeline__coverage-range');mark.style.left=`${this.position(from)}%`;mark.style.width=`${Math.max(.35,this.position(to)-this.position(from))}%`;mark.classList.toggle('is-review',range.status==='review'||range.status==='needs_review');mark.title=range.label|| (range.status==='review'||range.status==='needs_review'?'Mask needs review (advisory)':'Tracked mask');this.coverage.append(mark);
    }
    this.maskAnchors.replaceChildren();const seen=new Set();
    for(const range of this.state.stage==='mask'?[]:this.state.maskRanges||[]){const frame=range.metadata?.frame;if(!Number.isInteger(frame)||frame<start||frame>=end||seen.has(frame))continue;seen.add(frame);const marker=el('button','zp-editor-timeline__mask-anchor');marker.type='button';marker.disabled=this.state.busy;marker.style.left=`${this.position(frame)}%`;marker.title=`Mask correction at source frame ${frame}`;marker.setAttribute('aria-label',marker.title);marker.onclick=event=>{event.stopPropagation();this.callbacks.onMaskSelect(frame);};this.maskAnchors.append(marker);}
  }
  renderMaskBars(){
    const maskCount=(this.state.maskSegments||[]).filter(segment=>segment.tracked||segment.ready).length;const heading=this.header.querySelector('strong');if(heading)heading.textContent=this.state.stage==='mask'&&maskCount?'Source timeline · '+maskCount+' masks'+(maskCount>2?' (scroll)':''):'Source timeline';
    this.maskLanes.replaceChildren();this.addMask.hidden=this.state.stage!=='mask'||!(this.state.maskSegments||[]).some(s=>s.tracked||s.ready);this.addMask.disabled=this.state.busy||this.state.newMaskPending;
    const showClean=this.state.stage==='clean'||this.state.stage==='render'||!!(this.state.anchors?.length&&this.state.stage!=='trim');
    this.cleanLane.hidden=!showClean;this.addFrame.hidden=!['clean','render'].includes(this.state.stage);
    if(this.state.stage!=='mask'){this.maskLanes.hidden=true;return;}
    this.maskLanes.hidden=false;this.maskLanes.tabIndex=0;this.maskLanes.setAttribute('aria-label','Independent mask tracks. Scroll to see additional masks.');
    const segments=(this.state.maskSegments||[]).filter(s=>s.tracked||s.ready);
    if(!segments.length){this.maskLanes.append(el('p','zp-editor-mask-empty','Completed masks appear here. Drag the ends of a bar to trim its duration.'));return;}
    for(const segment of segments){
      const row=el('div','zp-editor-mask-row');row.dataset.segment=segment.id;row.setAttribute('role','group');row.setAttribute('aria-label',segment.name+' mask lane');const lane=el('div','zp-editor-mask-lane');
      const bar=el('div','zp-editor-mask-bar');bar.classList.toggle('is-selected',segment.id===this.state.selectedMask);bar.dataset.segment=segment.id;
      const place=(start,end)=>{bar.style.left=this.position(start)+'%';bar.style.width=Math.max(.5,this.position(end)-this.position(start))+'%';bar.title=`${segment.name}: frames ${start}–${end}. Click to edit; drag the ends to trim.`;};
      place(segment.start,segment.end);bar.hidden=segment.end<this.visibleStart()||segment.start>=this.visibleEnd();
      const pick=el('button','zp-editor-mask-bar__select',segment.name);pick.type='button';pick.disabled=this.state.busy;pick.setAttribute('aria-pressed',String(segment.id===this.state.selectedMask));pick.onclick=()=>this.callbacks.onSegmentSelect(segment.id);
      for(const edge of ['in','out']){
        const handle=el('button','zp-editor-mask-bar__handle');handle.type='button';handle.disabled=this.state.busy;handle.setAttribute('aria-label',`${segment.name}: trim ${edge==='in'?'start':'end'}`);handle.textContent='';
        let drag=null;
        const at=event=>{const rect=lane.getBoundingClientRect();return Math.round(this.visibleStart()+Math.max(0,Math.min(1,(event.clientX-rect.left)/Math.max(1,rect.width)))*(this.visibleEnd()-this.visibleStart()-1));};
        const range=frame=>edge==='in'?[Math.max(segment.available_start,Math.min(segment.end,frame)),segment.end]:[segment.start,Math.min(segment.available_end,Math.max(segment.start,frame))];
        handle.onpointerdown=event=>{if(this.state.busy)return;event.preventDefault();event.stopPropagation();drag=[segment.start,segment.end];handle.setPointerCapture(event.pointerId);};
        handle.onpointermove=event=>{if(!drag)return;event.preventDefault();drag=range(at(event));place(...drag);};
        handle.onpointerup=event=>{if(!drag)return;event.preventDefault();event.stopPropagation();const value=range(at(event));drag=null;if(handle.hasPointerCapture(event.pointerId))handle.releasePointerCapture(event.pointerId);this.callbacks.onMaskTrim(segment.id,...value);};
        handle.onpointercancel=()=>{drag=null;place(segment.start,segment.end);};
        handle.onkeydown=event=>{if(this.state.busy||!['ArrowLeft','ArrowRight','Home','End'].includes(event.key))return;event.preventDefault();event.stopPropagation();const current=edge==='in'?segment.start:segment.end;const frame=event.key==='Home'?segment.available_start:event.key==='End'?segment.available_end:current+(event.key==='ArrowLeft'?-1:1)*(event.shiftKey?10:1);this.callbacks.onMaskTrim(segment.id,...range(frame));};
        bar.append(handle);if(edge==='in')bar.append(pick);
      }
      const remove=el('button','zp-editor-mask-remove');remove.innerHTML=maskIcons.trash;remove.type='button';remove.disabled=this.state.busy;remove.setAttribute('aria-label',`Remove ${segment.name}`);remove.title=`Remove ${segment.name}`;remove.onclick=()=>this.callbacks.onSegmentRemove(segment.id);
      lane.append(bar);row.append(lane,remove);this.maskLanes.append(row);
    }
  }
  createFrameActions(){
    const doc=this.root.ownerDocument;
    const panel=el('div','zp-frame-actions-popover');
    panel.hidden=true;panel.setAttribute('popover','manual');panel.setAttribute('role','group');
    panel.setAttribute('aria-label','Timeline frame actions');
    const preview=el('div','zp-frame-action-preview');
    const image=el('img');image.alt='';image.draggable=false;
    image.onerror=()=>{image.hidden=true;};
    const label=el('span');
    preview.append(image,label);
    panel.append(preview);
    this.frameActionImage=image;
    this.frameActionLabel=label;
    const actions=[
      ['onEditFrame','paintbrush','Edit frame','Open the paint controls for this frame'],
      ['onExportFrame','download','Save source frame','Save a full-size frame for Photoshop or another editor'],
      ['onImportFrame','upload','Import edited frame','Use a prepared image for this timeline frame'],
    ];
    for(const [key,icon,label,description] of actions){
      if(!this.callbacks[key])continue;
      const button=el('button','zp-frame-action');button.type='button';button.title=description;
      button.innerHTML=maskIcons[icon];button.append(el('span','',label));button.dataset.frameAction=key;
      button.onclick=()=>{
        const index=this.state.anchors.indexOf(this.actionFrame);
        if(index<0||this.state.busy)return;
        this.closeFrameActions(true);
        return this.callbacks[key](index);
      };
      panel.append(button);
    }
    this.frameActions=panel;this.root.append(panel);
    this.dismissFrameActions=event=>{
      if(!panel.contains(event.target)&&!event.target.closest?.('.zp-editor-frame-card__select'))this.closeFrameActions();
    };
    this.frameActionEscape=event=>{
      if(!this.actionFrame||event.key!=='Escape')return;
      event.preventDefault();event.stopPropagation();this.closeFrameActions(true);
    };
    this.frameActionScroll=()=>this.positionFrameActions();
    this.frameActionDocument=doc;
  }
  openFrameActions(anchor,keyboard){
    if(!this.frameActions)return;
    this.closeFrameActions();
    this.actionFrame=anchor;
    const panel=this.frameActions,doc=this.frameActionDocument;
    const index=this.state.anchors.indexOf(anchor);
    const card=this.cards.querySelector('[data-frame-index="'+index+'"]');
    const image=card?.querySelector('img');
    const src=image?.currentSrc||image?.getAttribute('src');
    this.frameActionImage.hidden=!src;
    if(src)this.frameActionImage.src=src;
    else this.frameActionImage.removeAttribute('src');
    this.frameActionLabel.textContent='Frame '+anchor.frame;
    panel.setAttribute('aria-label','Actions for frame '+anchor.frame);
    panel.hidden=false;panel.showPopover?.();
    doc.addEventListener('pointerdown',this.dismissFrameActions,true);
    doc.addEventListener('keydown',this.frameActionEscape,true);
    doc.addEventListener('scroll',this.frameActionScroll,true);
    doc.defaultView?.addEventListener?.('resize',this.frameActionScroll);
    this.positionFrameActions();
    if(keyboard&&!panel.hidden)panel.querySelector('button')?.focus({preventScroll:true});
  }
  closeFrameActions(restoreFocus=false){
    const panel=this.frameActions,doc=this.frameActionDocument;
    if(!this.actionFrame)return;
    const trigger=this.frameActionTrigger;
    trigger?.setAttribute('aria-expanded','false');
    this.actionFrame=this.frameActionTrigger=null;
    panel.hidePopover?.();
    panel.hidden=true;
    doc.removeEventListener('pointerdown',this.dismissFrameActions,true);
    doc.removeEventListener('keydown',this.frameActionEscape,true);
    doc.removeEventListener('scroll',this.frameActionScroll,true);
    doc.defaultView?.removeEventListener?.('resize',this.frameActionScroll);
    if(restoreFocus)trigger?.focus({preventScroll:true});
  }
  positionFrameActions(){
    if(!this.actionFrame)return;
    const index=this.state.anchors.indexOf(this.actionFrame),frame=this.actionFrame.frame;
    const trigger=this.cards.querySelector('[data-frame-index="'+index+'"]'),panel=this.frameActions;
    const inRange=frame>=(this.state.exportStart??this.state.startFrame)&&frame<=(this.state.exportEnd??this.state.startFrame+this.state.frameCount-1);
    if(!trigger||!inRange||this.state.busy||this.state.selected!==index||this.state.playhead!==frame||this.cleanLane.hidden||this.root.closest('[hidden]')){
      this.closeFrameActions();return;
    }
    this.frameActionTrigger=trigger;trigger.setAttribute('aria-expanded','true');
    const rect=trigger.getBoundingClientRect(),view=this.frameActionDocument.defaultView;
    if(!view?.innerWidth)return;
    if(!rect.width||rect.bottom<=0||rect.top>=view.innerHeight){this.closeFrameActions();return;}
    const margin=8;
    const above=Math.max(0,rect.top-2*margin),below=Math.max(0,view.innerHeight-rect.bottom-2*margin);
    const positionAbove=panel.scrollHeight<=above||above>=below;
    panel.style.maxHeight=(positionAbove?above:below)+'px';
    const {width,height}=panel.getBoundingClientRect();
    const left=Math.max(margin,Math.min(rect.left+(rect.width-width)/2,view.innerWidth-width-margin));
    const top=positionAbove?rect.top-height-margin:rect.bottom+margin;
    panel.style.left=left+'px';panel.style.top=Math.max(margin,top)+'px';
  }
  renderCards(){
    const layout=typeof getComputedStyle==='function'?getComputedStyle(this.root):null,rowStep=Math.max(48,finite(parseFloat(layout?.getPropertyValue('--zp-card-row-step')),82)),laneBase=Math.max(rowStep+16,finite(parseFloat(layout?.getPropertyValue('--zp-card-lane-base')),108));
    const focused=this.root.ownerDocument.activeElement?.dataset?.frameIndex;
    this.cards.replaceChildren();const {anchors,selected,thumbnail,busy}=this.state,start=this.visibleStart(),end=this.visibleEnd(),rows=[];let tallest=0;
    anchors.forEach((anchor,index)=>{
      const frame=Math.trunc(finite(anchor.frame,0));if(frame<start||frame>=end)return;
      const position=this.position(frame),pixel=(this.cards.clientWidth||600)*position/100;let row=rows.findIndex(positions=>positions.every(last=>Math.abs(pixel-last)>=102));if(row<0){row=rows.length;rows.push([]);}rows[row].push(pixel);tallest=Math.max(tallest,row);
      const outsideTrim=frame<this.state.startFrame||frame>=this.state.startFrame+this.state.frameCount;
      const card=el('article','zp-editor-frame-card');card.classList.toggle('is-outside-trim',outsideTrim);card.title=outsideTrim?'Outside trim. Kept for later; extend the In/Out range to use this guide.':'';card.style.left=`${position}%`;card.style.bottom=`${8+row*rowStep}px`;card.classList.toggle('is-selected',index===selected);card.classList.toggle('is-disabled',anchor.enabled===false);card.classList.toggle('is-review',anchor.status==='needs_review'||anchor.status==='failed');
      const pick=el('button','zp-editor-frame-card__select');pick.type='button';pick.dataset.frameIndex=String(index);pick.disabled=busy;if(this.frameActions)pick.setAttribute('aria-expanded','false');pick.setAttribute('aria-pressed',String(index===selected));pick.setAttribute('aria-label',`${anchor.status==='accepted'?'Accepted clean frame':'Clean frame'} at source frame ${frame}${outsideTrim?', outside trim, excluded from render':anchor.enabled===false?', disabled':''}`);
      const image=el('img','zp-editor-frame-card__image');image.alt='';image.loading='lazy';image.draggable=false;const src=typeof thumbnail==='function'?thumbnail(anchor):anchor.thumbnail||anchor.url||anchor.file;if(src)image.src=src;image.onerror=()=>{image.removeAttribute('src');image.classList.add('is-unavailable');};
      const state=outsideTrim?'Outside trim':anchor.enabled===false?'Disabled':anchor.status==='accepted'?'Ready':anchor.status==='needs_review'?'Review':anchor.status==='failed'?'Failed':anchor.status==='generating'?'Working':'Draft';
      const meta=el('span','zp-editor-frame-card__meta');meta.append(el('strong','',String(frame)),el('small','',state));pick.append(image,meta);pick.onclick=async event=>{
        event.stopPropagation();
        const alreadyOpen=this.actionFrame===anchor;
        this.closeFrameActions();
        if(alreadyOpen)return;
        const loaded=await this.callbacks.onSelect(index);
        if(loaded!==false&&this.state.anchors[this.state.selected]===anchor&&this.state.playhead===frame)this.openFrameActions(anchor,event.detail===0);
      };
      if(this.frameActions)pick.dataset.frameActionPanel='';
      const remove=el('button','zp-editor-frame-card__remove');remove.innerHTML=maskIcons.x;remove.type='button';remove.disabled=busy;remove.setAttribute('aria-label',`Remove clean frame at source frame ${frame}`);remove.title=`Remove clean frame at source frame ${frame}`;remove.onclick=event=>{event.stopPropagation();this.callbacks.onRemove(index);};
      card.append(pick,remove);this.cards.append(card);
    });
    if(focused!==undefined)this.cards.querySelector('[data-frame-index="'+focused+'"]')?.focus({preventScroll:true});
    this.positionFrameActions();
    this.cards.style.height=`${rowStep*(tallest+1)}px`;this.cleanLane.style.minHeight=`${laneBase+rowStep*tallest}px`;
  }
  render(){
    this.root.style.setProperty('--zp-editor-timeline-zoom',String((this.domainFrames||this.totalFrames)/Math.max(1,this.windowSize)));
    this.zoomValue.textContent=`${Math.round((this.domainFrames||this.totalFrames)/Math.max(1,this.windowSize)*100)}%`;
    this.addFrame.disabled=this.state.busy;
    this.zoomIn.disabled=this.windowSize<=Math.min(32,this.domainFrames||this.totalFrames)||this.state.busy;this.zoomOut.disabled=this.windowSize>=(this.domainFrames||this.totalFrames)||this.state.busy;
    this.range.min=String(this.visibleStart());this.range.max=String(Math.max(this.visibleStart(),this.visibleEnd()-1));if(!this.dragging)this.range.value=String(Math.min(this.state.playhead,this.totalFrames-1));
    this.renderCards();this.renderMaskBars();this.renderTicks();this.updateReadout();this.updatePlayheadLine();
    this.title.textContent=this.state.stage==='trim'?'Trim clip':this.state.stage==='mask'?'Mask timeline':'Source timeline';
    this.help.textContent=this.state.stage==='mask'?'Drag In/Out to set tracking range · Mask bars have their own duration':this.state.stage==='trim'?'Drag In/Out, then choose Use trimmed clip':'Add clean frame at the playhead · Open Trim clip to change the exported range';
    this.cleanLane.setAttribute('aria-description',`${this.state.anchors.length} clean frames. Click an empty position above the ruler to add one. Press K at the playhead to add one.`);
  }
  dispose(){this.closeFrameActions();this.resizeObserver?.disconnect();this.root.remove();}
}
