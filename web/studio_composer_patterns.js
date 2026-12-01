/** Common composer affordances, preserving each mode's inputs and submit handler. */
const surfaces='.zc-prompt-card,.gs-composer,.zc-image-composer,.zf-composer,.zr-composer,.zru-composer,.zvfx-composer,.zalpha-composer,.zo-composer,.zdir-composer';
const keys=new WeakMap();
export function applyComposerPatterns(root){
  for(const composer of root.querySelectorAll(surfaces)){
    composer.classList.add('zc-shared-composer');
    for(const prompt of composer.querySelectorAll('textarea')){
      prompt.classList.add('zc-shared-prompt');prompt.setAttribute('aria-keyshortcuts','Control+Enter Meta+Enter');
      if(!prompt.getAttribute('aria-label')&&!prompt.labels?.length)prompt.setAttribute('aria-label','Describe your edit');
    }
  }
  for(const composer of root.querySelectorAll('.zpx-prompt'))composer.classList.add('zc-shared-composer','zc-shared-inline-composer');
  if(keys.has(root))return;
  const key=event=>{
    if(event.defaultPrevented||event.isComposing||event.key!=='Enter'||!event.ctrlKey&&!event.metaKey||!event.target?.matches?.('textarea'))return;
    const composer=event.target.closest('.zc-shared-composer');if(!composer)return;
    const action=[...composer.querySelectorAll('button.gs-primary,.zpc-primary,[data-plate-run]')].find(button=>!button.disabled&&!button.closest('[hidden]'));
    if(!action)return;event.preventDefault();event.stopPropagation();action.click();
  };
  root.addEventListener('keydown',key,true);keys.set(root,()=>root.removeEventListener('keydown',key,true));
}
export function disposeComposerPatterns(root){keys.get(root)?.();keys.delete(root);}

/** A removable attachment keeps its primary action and corner action separate. */
export function removableAttachment(button,label,onRemove){
  const doc=button.ownerDocument,slot=doc.createElement('div'),remove=doc.createElement('button');
  slot.className='zc-attachment-slot';
  button.before(slot);slot.append(button,remove);
  remove.type='button';remove.className='zf-remove-frame zc-remove-input';remove.hidden=true;
  remove.setAttribute('aria-label',label);remove.title=label;
  remove.innerHTML='<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="m7 7 10 10M7 17 17 7"/></svg>';
  remove.onclick=()=>{if(remove.disabled)return;onRemove();if(!button.disabled&&!slot.hidden)button.focus({preventScroll:true});};
  return {slot,remove};
}

export function setAttachmentThumbnail(button,url){
  let image=button.querySelector('img');
  if(!url){image?.remove();return;}
  if(!image){image=button.ownerDocument.createElement('img');image.alt='';button.prepend(image);}
  if(image.getAttribute('src')!==url)image.src=url;
}

/** A lightweight still for video drafts saved before Studio stored posters. */
export function setAttachmentVideoThumbnail(button,poster,playback){
  const usablePoster=poster&&poster!==button.dataset.failedPoster?poster:null;
  setAttachmentThumbnail(button,usablePoster);
  if(usablePoster){
    const image=button.querySelector('img');
    image.onerror=()=>{
      if(image.getAttribute('src')!==poster||image.parentElement!==button)return;
      button.dataset.failedPoster=poster;
      setAttachmentVideoThumbnail(button,poster,playback);
    };
  }
  let video=button.querySelector('video');
  if(usablePoster||!playback){video?.remove();return;}
  if(button.dataset.failedThumbnail===playback)return;
  if(!video){
    video=button.ownerDocument.createElement('video');
    video.muted=true;video.playsInline=true;video.preload='metadata';
    video.setAttribute('aria-hidden','true');
    video.onloadedmetadata=()=>{if(Number.isFinite(video.duration))video.currentTime=Math.min(.12,video.duration/2);};
    video.onerror=()=>{button.dataset.failedThumbnail=video.getAttribute('src');video.remove();};
    button.prepend(video);
  }
  if(video.getAttribute('src')!==playback)video.src=playback;
}

export function attachmentFileURL(api,asset){
  if(!asset)return '';
  const parts=(asset.file||'').split('/');
  const storedName=parts.pop(),filename=asset.filename||storedName;
  return filename?api.apiURL('/view?'+new URLSearchParams({filename,subfolder:asset.subfolder??parts.join('/'),type:asset.type||'input'})):'';
}

export function attachmentMediaURL(api,path){
  return path&&/^\/(?:view\?|zura\/|genj\/)/.test(path)?api.apiURL(path):path;
}

export async function waitForAttachmentPlayback(fetchStatus,isCurrent){
  const deadline=Date.now()+30_000;
  while(isCurrent()){
    const status=await fetchStatus();
    if(!isCurrent())return null;
    if(status.preview_error)throw new Error(status.preview_error);
    if(status.preview_url)return status.preview_url;
    if(Date.now()>=deadline)throw new Error('Playback is still being prepared. Try the attachment again shortly.');
    await new Promise(resolve=>setTimeout(resolve,750));
  }
  return null;
}

const activeMediaPreview=new WeakMap();

/** Inspect an attachment within the canvas without changing the shot or take. */
export class AttachmentPreview {
  constructor(viewport){
    this.viewport=viewport;
  }
  show({kind,url,poster='',name,start=0},trigger){
    if(!url)return;
    const viewport=this.viewport,doc=viewport.ownerDocument;
    activeMediaPreview.get(doc)?.close();
    viewport.classList.add('zc-inspecting-media');
    for(const media of viewport.querySelectorAll('video,audio'))if(!media.paused)media.pause();
    const panel=doc.createElement('section');
    panel.className='zc-media-preview';panel.setAttribute('aria-label','Attachment preview');
    const header=doc.createElement('header'),title=doc.createElement('strong'),done=doc.createElement('button');
    title.textContent=name;title.title=name;
    done.type='button';done.textContent='Back to canvas';done.onclick=()=>this.close(true);
    header.append(title,done);
    const body=doc.createElement('div');body.className='zc-media-preview-content';
    const media=doc.createElement(kind==='image'?'img':kind);
    const status=doc.createElement('p');status.hidden=true;status.setAttribute('role','status');
    if(kind==='image')media.alt=name;
    else{
      media.controls=true;media.preload='metadata';
      if(kind==='video'){media.playsInline=true;if(poster)media.poster=poster;}
      if(start>0)media.onloadedmetadata=()=>{if(start<media.duration)media.currentTime=start;};
    }
    media.onerror=()=>{status.textContent='This file could not be previewed.';status.hidden=false;};
    body.append(media,status);panel.append(header,body);
    panel.onkeydown=event=>{if(event.key==='Escape'){event.stopPropagation();this.close(true);}};
    for(const child of viewport.children)if(!child.inert){child.inert=true;(this.inert??=[]).push(child);}
    viewport.append(panel);this.panel=panel;this.media=media;this.trigger=trigger;
    activeMediaPreview.set(doc,this);trigger?.setAttribute('aria-pressed','true');
    media.src=url;
    done.focus({preventScroll:true});
  }
  close(focus=false){
    if(!this.panel)return;
    this.media.onerror=null;
    this.media.pause?.();this.media.removeAttribute('src');this.media.load?.();
    this.panel.remove();this.panel=null;
    this.viewport.classList.remove('zc-inspecting-media');
    for(const child of this.inert||[])child.inert=false;
    this.inert=[];
    this.trigger?.removeAttribute('aria-pressed');
    if(focus&&this.trigger?.isConnected)this.trigger.focus({preventScroll:true});
    if(activeMediaPreview.get(this.viewport.ownerDocument)===this)activeMediaPreview.delete(this.viewport.ownerDocument);
  }
}

export function closeAttachmentPreview(root){
  activeMediaPreview.get(root.ownerDocument)?.close();
}
