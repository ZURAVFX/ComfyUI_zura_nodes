import {app} from '../../scripts/app.js';
import {api} from '../../scripts/api.js';
import {coreProfile} from './studio_core_profile.js';
import {installCoreVideoPresentation} from './studio_core_video_presentation.js';

async function openVideo(id, resume, checkSetup, {switching=false}={}) {
  const {openZuraStudio} = await import('./studio.js');
  const studio = await openZuraStudio();
  if (switching && (studio.creative?.plate?.jobBusy?.() || studio.creative?.director?.job || studio.creative?.director?.pendingSubmission || studio.creative?.director?.submitting)) throw Error('Finish the current render before switching modes.');
  if (studio.aeSession) throw Error('Finish the active After Effects handoff before entering Core.');
  const creative = studio.creative;
  try {
    if (id === 'director') await creative.show('director');
    else await creative.plate.select(id);
    if (id === 'director' ? creative.mode !== 'director' :
      creative.mode !== 'paintout' || creative.plate.action !== id) throw Error('Finish the current edit before changing workflow.');
    const nav = studio.container.querySelector('.zc-nav');
    const task = creative.videoComposer?.task;
    if (task) task.style.setProperty('display','none','important');
    for (const item of nav.children) item.style.setProperty('display','none','important');
    let back = nav.querySelector('[data-core-menu]');
    if (!back) {
      back = document.createElement('button');
      back.dataset.coreMenu = 'true';
      nav.append(back);
    }
    back.style.removeProperty('display');
    back.textContent = 'Core modes';
    back.onclick = () => studio.close();
    let setup=nav.querySelector('[data-core-setup]');
    if(!setup){
      setup=document.createElement('button');
      setup.dataset.coreSetup='true';
      nav.append(setup);
    }
    setup.textContent='Check setup';
    setup.style.removeProperty('display');
    setup.onclick=()=>{
      studio.container.style.setProperty('display','none','important');
      checkSetup(creative.mode==='director'?'director':creative.plate.action,()=>{
        studio.container.style.removeProperty('display');
      });
    };
    installCoreVideoPresentation(creative,{selectMode:next=>openVideo(next,resume,checkSetup,{switching:true})});
    studio.onClosed = resume;
  } catch (error) { if(!switching)studio.close(); throw error; }
}

if (coreProfile()) app.registerExtension({
  name:'Zura.Studio.CorePreview',
  async setup() {
    if (document.getElementById('zura-core')) return;
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = new URL('./studio_recovery.css', import.meta.url).href;
    document.head.append(link);
    try {
      const {mountCore} = await import('./studio_recovery_ui.js');
      const openFlux=async onReturn=>(await import('./studio.js')).openZuraFluxWorkspace(onReturn);
      const openFullVideo=async (id,onReturn)=>(await import('./studio.js')).openZuraFullVideo(id,onReturn);
      const core=mountCore({api, app, openVideo, openFlux, openFullVideo});
      const launcher=document.getElementById('zura-core-back');
      // ComfyUI can open the native template browser on a clean install. It
      // owns that modal; don't stack Core on top or intercept its controls.
      const defer=()=>{
        if(core.hidden)return;
        const portal=[...document.querySelectorAll('[data-slot="dialog-portal"]')]
          .find(node=>node.getBoundingClientRect().width&&node.firstElementChild?.getBoundingClientRect().width);
        if(!portal)return;
        core.hidden=true;
        launcher.textContent='Open Zura Studio Core';
        launcher.hidden=false;
        observer.disconnect();clearTimeout(settled);
      };
      const stop=()=>{observer.disconnect();clearTimeout(settled);};
      const observer=new MutationObserver(defer);
      observer.observe(document.body,{childList:true,subtree:true});
      const settled=setTimeout(stop,10000);
      core.addEventListener('pointerdown',stop,{once:true});
      defer();
    } catch (error) {
      const note = document.createElement('p');
      note.id = 'zura-core-back';
      note.textContent = 'Zura Core could not start: ' + error.message;
      document.body.append(note);
    }
  },
});
