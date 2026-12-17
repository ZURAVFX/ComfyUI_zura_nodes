const floatingDetails = [
  'details.zc-tool-popup',
  '.zc-composer-audio>details',
  '.zc-viewer-tools>details',
  'details.zc-image-takes',
  '.zf-heading>details',
].join(',');

const listeners = new WeakMap();
const panelBounds = new WeakMap();

// Fixed positioning keeps menus out of scrolling/clipped workspace containers.
// Keep their DOM ownership intact for delegated controls and accessible labels.
export function positionStudioPopover(detail, root) {
  const panel=detail.querySelector(':scope > .zc-tool-panel, :scope > .zc-workflow-menu');
  const trigger=detail.querySelector('summary'), view=root.ownerDocument.defaultView;
  if(!detail.open||!panel||!trigger?.getBoundingClientRect||!view?.innerWidth)return;
  const anchor=trigger.getBoundingClientRect(), bounds=root.getBoundingClientRect();
  const margin=12, gap=8, left=Math.max(margin,bounds.left+margin), right=Math.min(view.innerWidth-margin,bounds.right-margin);
  const top=Math.max(margin,bounds.top+margin), bottom=Math.min(view.innerHeight-margin,bounds.bottom-margin);
  if(anchor.bottom<top||anchor.top>bottom){detail.open=false;return;}
  const room=right-left;
  if(room<=0||bottom<=top){detail.open=false;return;}
  // Re-read the stylesheet width when a dock is resized or a phone rotates.
  const previous=panelBounds.get(panel), still=detail.hasAttribute?.("data-still-duration")===true;
  if(!previous||previous.room!==room||previous.viewport!==view.innerWidth||previous.still!==still){
    panel.style.removeProperty('width');
    panel.style.removeProperty('max-width');
    panelBounds.set(panel,{room,viewport:view.innerWidth,still});
  }
  const width=Math.min(Math.max(panel.getBoundingClientRect().width,240),room);
  const below=Math.max(0,bottom-anchor.bottom-gap), above=Math.max(0,anchor.top-top-gap);
  const available=below>=Math.min(panel.scrollHeight||240,240)||below>=above?below:above;
  const height=Math.min(panel.scrollHeight||240,available);
  Object.assign(panel.style,{position:'fixed',inset:'auto',left:`${Math.max(left,Math.min(anchor.left,right-width))}px`,
    top:`${available===below?anchor.bottom+gap:anchor.top-gap-height}px`,width:`${width}px`,minWidth:'0',
    maxWidth:`${right-left}px`,maxHeight:`${available}px`,overflowY:'auto',margin:'0',boxSizing:'border-box',zIndex:'200'});
}

/** Light-dismiss floating controls without swallowing the artist's next click. */
export function installPopoverDismissal(root) {
  listeners.get(root)?.();
  const document = root.ownerDocument;
  const opened = () => [...root.querySelectorAll(floatingDetails)].filter(detail => detail.open);
  const view=document.defaultView;
  const reposition=()=>{for(const detail of opened())positionStudioPopover(detail,root);};
  const observer=view?.ResizeObserver?new view.ResizeObserver(reposition):null;
  const outside = event => {
    const path = event.composedPath?.() || [event.target];
    for (const detail of opened()) {
      if (!path.some(node => node === detail || (node?.nodeType && detail.contains(node)))) detail.open = false;
    }
  };
  const escape = event => {
    if (!root.contains(event.target)) return;
    if(event.isComposing||event.defaultPrevented)return;
    const search=event.target.matches?.('.zc-mode-search input');
    const arrow=event.key==='ArrowDown'||event.key==='ArrowUp';
    if ((arrow||event.key==='Home'||event.key==='End'||search&&event.key==='Enter') &&
        (event.target.matches?.('button,summary')||search&&(arrow||event.key==='Enter'))) {
      const detail=event.target.closest('details');
      const menu=event.target.closest('.zc-workflow-menu')||detail?.querySelector('.zc-workflow-menu');
      if(menu&&arrow&&!detail.open&&event.target.matches('summary')&&event.target.getAttribute('aria-disabled')!=='true')detail.open=true;
      if(menu && detail?.open){
        const choices=[...menu.querySelectorAll('button')].filter(button=>!button.disabled&&!button.hidden&&!button.closest('[hidden]'));
        if(choices.length){
          if(search&&event.key==='Enter'){
            if(event.target.value.trim()){event.preventDefault();event.stopPropagation();choices[0].click();}
            return;
          }
          const current=choices.indexOf(event.target);
          const index=event.key==='Home'?0:event.key==='End'?choices.length-1:current<0?(event.key==='ArrowUp'?choices.length-1:0):(current+(event.key==='ArrowUp'?-1:1)+choices.length)%choices.length;
          choices[index].focus({preventScroll:true});
          choices[index].scrollIntoView?.({block:'nearest',inline:'nearest'});
          event.preventDefault();event.stopPropagation();return;
        }
      }
    }
    if (event.key !== 'Escape') return;
    // The field must get the first Escape while editing. Dismissing first
    // would focus the trigger, causing blur to commit the cancelled value.
    if (event.target.hasDimensionEdit?.()) return;
    const detail = opened().at(-1);
    if (!detail) return;
    for (const other of opened()) other.open = false;
    detail.querySelector('summary')?.focus({preventScroll:true});
    event.preventDefault();
    event.stopPropagation();
  };
  const toggle = event => {
    const detail=event.target;
    if(!detail.matches?.(floatingDetails))return;
    const panel=detail.querySelector(':scope > .zc-tool-panel, :scope > .zc-workflow-menu');
    if(!detail.open){if(panel)observer?.unobserve(panel);return;}
    for(const other of opened())if(other!==detail&&!other.contains(detail)&&!detail.contains(other))other.open=false;
    positionStudioPopover(detail,root);
    if(panel)observer?.observe(panel);
  };
  const scroll=event=>{if(!opened().some(detail=>detail.contains(event.target)))reposition();};
  root.addEventListener('toggle',toggle,true);
  root.addEventListener('scroll',scroll,true);
  view?.addEventListener('resize',reposition);
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', escape, true);
  const dispose = () => {
    root.removeEventListener('toggle',toggle,true);
    root.removeEventListener('scroll',scroll,true);
    view?.removeEventListener('resize',reposition);
    observer?.disconnect();
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', escape, true);
    if (listeners.get(root) === dispose) listeners.delete(root);
  };
  listeners.set(root, dispose);
  return dispose;
}
