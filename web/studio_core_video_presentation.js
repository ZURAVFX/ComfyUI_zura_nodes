import {coreProfile} from './studio_core_profile.js';

// Presentation only. The existing controllers own drafts, controls, and jobs.
const modes=[
  ['director','H3 Director'],
  ['paint','Add'],
  ['remove','Remove'],
  ['replace','Replace'],
];
const controllers=new WeakMap();
function currentMode(creative){
  return creative.mode==='director'?'director':creative.mode==='paintout'?creative.plate?.action:null;
}
function editingBusy(creative){
  return creative.mode==='director'?creative.director?.busy():
    creative.plate?.jobBusy()||creative.paintout?.busy()||creative.plate?.switching;
}

export function installCoreVideoPresentation(creative,{selectMode}={}){
  const root=creative?.root, mode=currentMode(creative||{});
  if(!coreProfile()||!root||!modes.some(([id])=>id===mode)||typeof selectMode!=='function')return;
  let state=controllers.get(root);
  if(!state){
    const doc=root.ownerDocument;
    if(!doc.querySelector('link[data-core-video-style]')){
      const css=doc.createElement('link');
      css.rel='stylesheet';css.href=new URL('./studio_core_video_presentation.css',import.meta.url).href;
      css.dataset.coreVideoStyle='true';
      doc.head.append(css);
    }
    const header=doc.createElement('div');
    header.className='zcv-bar';
    const nav=doc.createElement('nav');
    nav.className='zcv-modes';nav.setAttribute('aria-label','Video modes');
    const status=doc.createElement('p');
    status.className='zcv-status';status.setAttribute('role','status');status.hidden=true;
    const updateStatus=message=>{status.textContent=message;status.hidden=!message;};
    header.append(nav);
    header.append(status);
    const top=root.querySelector('.gs-top');
    if(!top)return;
    top.after(header);
    // Plate mounts its progress navigation after loading editor styles.
    // Adopt the same node rather than duplicate the step buttons.
    const mountSteps=()=>{
      const steps=root.querySelector(':scope > .zc-workflow-progress');
      if(steps)status.before(steps);
    };
    mountSteps();
    const Observer=doc.defaultView?.MutationObserver;
    if(Observer)new Observer(mountSteps).observe(root,{childList:true});
    state={nav,updateStatus,selectMode,pending:false};
    controllers.set(root,state);
    for(const [id,label] of modes){
      const button=doc.createElement('button');
      button.type='button';button.dataset.coreVideoMode=id;button.textContent=label;
      button.onclick=async()=>{
        if(state.pending||currentMode(creative)===id)return;
        if(editingBusy(creative)){updateStatus('Finish or stop the current step before switching modes.');return;}
        state.pending=true;nav.setAttribute('aria-busy','true');updateStatus('');
        try{
          await state.selectMode(id);
          const selected=currentMode(creative);
          if(selected!==id)throw Error('The current edit did not switch modes.');
          // Restore focus only after the requested mode has opened.
          nav.querySelector('[data-core-video-mode="'+selected+'"]')?.focus();
        }catch(error){updateStatus(error.message||'Could not open this video mode.');}
        finally{state.pending=false;nav.removeAttribute('aria-busy');}
      };
      nav.append(button);
    }
  }
  state.selectMode=selectMode;
  for(const button of state.nav.children){
    if(button.dataset.coreVideoMode===mode)button.setAttribute('aria-current','page');
    else button.removeAttribute('aria-current');
  }
  root.dataset.coreVideo=mode;
  const heading=creative.director?.page?.querySelector('.zdir-heading h2');
  if(heading)heading.textContent='Preview';
  state.updateStatus('');
}
