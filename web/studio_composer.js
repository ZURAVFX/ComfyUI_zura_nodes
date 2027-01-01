import {h3QualityPopup} from './studio_h3_quality.js';
import {renderTarget} from './studio_h3_cloud.js';
import {VideoResolutionControl} from './studio_resolution.js';
import {OpeningLoraControl} from './studio_opening_loras.js';
import {BrowserImageConnection} from './studio_browser_images.js';
import {STUDIO_OPENAI_MODELS,isStudioOpenAI,OPENAI_QUALITIES,studioOpenAIBackgroundField} from './studio_openai.js';
import {AttachmentPreview,attachmentMediaURL,removableAttachment,setAttachmentThumbnail,setAttachmentVideoThumbnail,waitForAttachmentPlayback} from './studio_composer_patterns.js';
import {clipLength} from './studio_length.js';
import {openSwitchLightGraph} from './studio_switchlight_graph.js';
import {MainLTXDelivery} from './studio_main_ltx_delivery.js';
const svg=body=>`<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
export const composerIcons={
  add:svg('<path d="M12 5v14M5 12h14"/>'),
  video:svg('<rect x="3" y="5" width="18" height="14" rx="3"/><path d="m10 9 5 3-5 3z"/>'),
  image:svg('<rect x="3" y="3" width="18" height="18" rx="3"/><circle cx="8" cy="8" r="1"/><path d="m3 16 6-6 6 6 3-3 3 3"/>'),
  model:svg('<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>'),
  size:svg('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 9h4M7 9v4m10 2h-4m4 0v-4"/>'),
  clock:svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  audio:svg('<path d="M4 10v4m4-7v10m4-13v16m4-13v10m4-7v4"/>'),
  settings:svg('<path d="M4 7h16M4 17h16"/><circle cx="9" cy="7" r="3" fill="var(--zc-composer)"/><circle cx="15" cy="17" r="3" fill="var(--zc-composer)"/>'),
  chevron:svg('<path d="m8 10 4 4 4-4"/>'),
  trim:svg('<path d="M6 3v12a3 3 0 0 0 3 3h12M3 6h12a3 3 0 0 1 3 3v12"/>'),
  view:svg('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  compare:svg('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16M6 9h3m-3 6h3m6-6h3m-3 6h3"/>'),
  history:svg('<path d="M3 10a9 9 0 1 1 2 8M3 4v6h6M12 7v5l3 2"/>'),
  takes:svg('<rect x="3" y="7" width="18" height="14" rx="2"/><path d="M7 3h10m-8 9 6 3-6 3z"/>'),
  download:svg('<path d="M12 3v12m-4-4 4 4 4-4M4 17v4h16v-4"/>'),
};
export const VIDEO_WORKFLOWS=[['swap','Character replacement'],['plate','Add, remove & replace'],['environment_swap','Environment Swap'],['viewport','Viewport to Render'],['camera','Change camera angle'],['relight','Relight'],['switchlight','SwitchLight passes'],['switch_x','Zura SwitchX'],['face_fix','Face Fix'],['watermark','Watermark removal'],['alpha','Extract alpha'],['passes','Extract passes'],['interpolation','Frame interpolation'],['upscale','Upscale video'],['extend_length','Extend length'],['outpaint','Frame extension · preview'],['hdr','Convert to HDR'],['paint_vfx','Paint VFX'],['director','Director'],['frames','First & last frame'],['references','Reference to video']];

// Navigation describes the artist's task; model choices stay with generation controls.
const MODE_DETAILS={
 environment_swap:['Edit footage','<path d="M3 5h18v14H3zM3 15l5-4 4 3 4-5 5 5"/>','Change the setting with an optional Subject Detail Pass'],
 face_fix:['Finish footage','<circle cx="12" cy="12" r="8"/><path d="M9 10h.01M15 10h.01M9 14q3 3 6 0"/>','Restore small faces in a finished video'],
 switch_x:['Edit footage','<path d="M3 4h18v16H3zM12 4v16"/>','Keep or replace selected parts of a shot with MiniMax H3'],
 swap:['Edit footage','<circle cx="8" cy="7" r="3"/><path d="M2 20v-3a6 6 0 0 1 12 0v3m2-14h6m-3-3 3 3-3 3m3 5h-6m3-3-3 3 3 3"/>','Replace a performer while keeping their motion'],
 plate:['Edit footage','<path d="M3 5h18v14H3zM8 5v14m8-14v14m-8-7h8"/><circle cx="12" cy="12" r="2"/>','Paint, erase or replace using edited frames on a timeline'],
 viewport:['Create a shot','<path d="m12 3 9 5v9l-9 5-9-5V8zM3 8l9 5 9-5m-9 5v9"/>','Turn your 3D blockout into a finished shot'],
 camera:['Edit footage','<rect x="3" y="7" width="13" height="12" rx="2"/><path d="m16 11 5-3v10l-5-3M6 3h12m-9-2-3 2 3 2"/>','Reframe footage with an animated 3D camera'],
 relight:['Edit footage','<circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1 1m12 12 1 1M5 19l1-1M18 6l1-1"/>','Change lighting with a reviewed frame. Wan 2.1, H3 or LTX.'],
 switchlight:['Finish footage','<path d="m12 3 9 5-9 5-9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>','Open editable graph in a new tab. Depth and roto start bypassed.'],
 paintout:['Edit footage','<path d="m4 15 9-11 7 6-9 11H7zM9 9l7 6M4 21h17"/>','Remove objects with masks and clean frames'],
 watermark:['Finish footage','<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M6 15h12M8 12l8-5m-7 0 7 5"/>','Remove subtitles, logos or other overlays'],
 interpolation:['Finish footage','<path d="M3 6h18M3 12h18M3 18h18M8 4v4m4 2v4m4 2v4"/>','Generate in-between frames or slow motion'],
 passes:['Finish footage','<path d="m12 3 9 5-9 5-9-5 9-5zM3 12l9 5 9-5M3 16l9 5 9-5"/>','Save depth, normals and roto for compositing'],
 alpha:['Finish footage','<path d="M3 3h18v18H3zM3 9h18M3 15h18M9 3v18M15 3v18"/>','LTX 2.5 · Matte and transparent MOV'],
 extend_length:['Finish footage','<rect x="3" y="5" width="12" height="14" rx="2"/><path d="M16 12h5m-2.5-2.5L21 12l-2.5 2.5"/>','Continue a clip beyond the last frame'],
 upscale:['Finish footage','<rect x="3" y="3" width="18" height="18" rx="2"/><path d="M7 17 17 7m-5 0h5v5"/>','Double the resolution of a clip'],
 outpaint:['Edit footage','<rect x="7" y="7" width="10" height="10" rx="1"/><path d="M3 8V3h5m8 0h5v5m0 8v5h-5M8 21H3v-5"/>','Expand the scene beyond the original frame'],
 hdr:['Finish footage','<path d="M3 5h18v14H3zM12 5v14"/><path d="m7 9-2 3 2 3m10-6 2 3-2 3"/>','LTX 2.5 · SDR to HDR or HDR source'],
 paint_vfx:['Create a shot','<path d="m4 20 4-1 12-12-3-3L5 16zM12 5l4 4M3 21h18"/>','Paint keyframes to create smoke, fire, explosions or liquid'],
 director:['Create a shot','<path d="M3 5h18v4H3zM3 13h7v6H3zm11 0h7v6h-7M7 3l2 6m6-6 2 6"/>','Direct images, motion and audio on a timeline'],
 frames:['Create a shot','<rect x="2" y="5" width="7" height="14" rx="1"/><rect x="15" y="5" width="7" height="14" rx="1"/><path d="M10 12h4m-2-2 2 2-2 2"/>','Animate between a starting and ending image'],
 references:['Create a shot','<rect x="3" y="3" width="12" height="12" rx="2"/><path d="M9 15v6h12V9h-6m-2 7 4 2-4 2z"/>','Generate a shot guided by images, video or audio'],
};
const modeEscape=value=>String(value).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const modeMenu=()=>`<div class="zc-mode-search"><label>${svg('<circle cx="10" cy="10" r="6"/><path d="m15 15 6 6"/>')}<input type="search" placeholder="Find a video mode" aria-label="Find a video mode"/></label><span role="status" data-match-count></span></div><div class="zc-mode-groups" role="menu" aria-label="Video modes">${['Create a shot','Edit footage','Finish footage'].map(group=>`<section class="zc-mode-group" role="group" aria-label="${group}"><h3>${group}</h3>${VIDEO_WORKFLOWS.filter(([id])=>MODE_DETAILS[id][0]===group).map(([id,label])=>`<button type="button" role="menuitemradio" aria-checked="false" data-workflow="${id}" data-search="${modeEscape(label+' '+MODE_DETAILS[id][2]).toLowerCase()}"><span class="zc-mode-icon">${svg(MODE_DETAILS[id][1])}</span><span class="zc-mode-copy"><strong>${modeEscape(label)}</strong><small>${MODE_DETAILS[id][2]}</small></span><span class="zc-mode-check" aria-hidden="true">${svg('<path d="m5 12 4 4L19 6"/>')}</span></button>`).join('')}</section>`).join('')}</div><p class="zc-mode-no-results" hidden>No matching modes</p>`;

/** A compact surface over the existing controls, never a second configuration. */
export class VideoComposer {
  constructor(studio,workspace){
    this.studio=studio;this.workspace=workspace;this.root=studio.container;
    this.attachmentPreview=new AttachmentPreview(studio.$('canvas'));
    const composer=this.root.querySelector('.gs-composer');composer.classList.add('zc-prompt-card');
    const task=document.createElement('details');task.className='zc-task-control zc-tool-popup';
    task.classList.add('zc-mode-switcher');
    task.innerHTML=`<summary aria-label="Video workflow" aria-haspopup="dialog"><span class="zc-mode-current-icon"></span><span class="zc-mode-current-copy"><small>Video mode</small><span data-workflow-label></span></span>${composerIcons.chevron}</summary><select id="zc-video-task" aria-label="Video workflow" hidden aria-hidden="true" tabindex="-1">${VIDEO_WORKFLOWS.map(([id,label])=>`<option value="${id}">${label}</option>`).join('')}</select><div class="zc-tool-panel zc-workflow-menu zc-mode-menu" role="dialog" aria-label="Choose a video mode">${modeMenu()}</div>`;
    const header=this.root.querySelector('.gs-top'),host=document.createElement('div');host.className='zc-mode-host';header.querySelector('.zc-nav').after(host);this.modeHost=host;host.append(task);
    const search=task.querySelector('input[type=search]');
    search.oninput=()=>{
      const words=search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
      let count=0;
      for(const group of task.querySelectorAll('.zc-mode-group')){
        let visible=0;
        for(const item of group.querySelectorAll('[data-workflow]')){
          item.hidden=!words.every(word=>item.dataset.search.includes(word));
          if(!item.hidden)visible++;
        }
        count+=visible;group.hidden=!visible;
      }
      task.querySelector('[data-match-count]').textContent=count+(count===1?' mode':' modes');
      task.querySelector('.zc-mode-no-results').hidden=!!count;
    };
    task.addEventListener('toggle',()=>{
      if(!task.open){search.value='';search.oninput();return;}
      if(!task.querySelector('[data-workflow]:focus'))search.focus({preventScroll:true});
    });
    search.oninput();

    this.task=task;
    this.root.querySelector('.gs-workflow-choice').hidden=true;
    task.querySelector('select').onchange=e=>this.selectWorkflow(e.target.value);
    task.addEventListener('click',e=>{if(task.querySelector('select').disabled){e.preventDefault();return;}const option=e.target.closest('[data-workflow]');if(!option||option.disabled)return;task.open=false;this.selectWorkflow(option.dataset.workflow);task.querySelector('summary').focus({preventScroll:true});});
    const attachments=document.createElement('div');attachments.className='zc-composer-attachments';
    attachments.innerHTML=`<button type="button" id="zc-attach-source" class="zc-attachment">${composerIcons.video}<span>Source video</span></button><button type="button" id="zc-attach-footage" class="zc-attachment" aria-label="Add original footage">${composerIcons.video}<span>Original footage</span></button><button type="button" id="zc-attach-refs" class="zc-attachment">${composerIcons.image}<span>References</span></button><button type="button" id="zc-attach-frame" class="zc-attachment">${composerIcons.image}<span>Finished frame</span></button>`;
    const addReference=document.createElement('button');addReference.type='button';addReference.className='zc-attachment';addReference.hidden=true;
    addReference.innerHTML=`${composerIcons.add}<span>Add reference</span>`;
    addReference.onclick=()=>studio.$('character').click();
    attachments.querySelector('#zc-attach-refs').after(addReference);this.addReference=addReference;
    for(const [id,type,label] of [['source','source','source video'],['footage','viewport-footage','original footage'],['refs','character','references'],['frame','ready','finished frame']]){
      const input=attachments.querySelector('#zc-attach-'+id);
      const {remove}=removableAttachment(input,'Remove '+label,()=>{this.attachmentPreview.close();studio.removeInput(type);});
      remove.id='zc-remove-'+id;
    }
    const sourceGroup=document.createElement('div');sourceGroup.className='zc-source-choice';sourceGroup.setAttribute('role','group');sourceGroup.setAttribute('aria-label','Choose a video source');const sourceSlot=attachments.querySelector('#zc-attach-source').parentElement;sourceSlot.before(sourceGroup);sourceGroup.append(sourceSlot);
    const or=document.createElement('span');or.className='zc-source-or';or.textContent='or';or.setAttribute('aria-hidden','true');sourceGroup.append(or);this.hdrChoiceSeparator=or;
    const importHDR=document.createElement('button');importHDR.type='button';importHDR.className='zc-source-hdr';importHDR.textContent='LTX HDR';importHDR.setAttribute('aria-label','Open LTX 2.5 HDR conversion');importHDR.title='HDR conversion uses LTX 2.5; H3 video generation is SDR.';importHDR.onclick=()=>workspace.openHDR({preferSource:true});sourceGroup.append(importHDR);this.hdrChoice=importHDR;
    composer.insertBefore(attachments,studio.$('prompt-composer'));
    const bottom=document.createElement('div');bottom.className='zc-prompt-bottom';
    const tools=document.createElement('div');tools.className='zc-prompt-tools';bottom.append(tools);this.tools=tools;
    const recipeTools=document.createElement('div');recipeTools.className='zc-tool-group';recipeTools.setAttribute('role','group');recipeTools.setAttribute('aria-label','Model and workflow');tools.append(recipeTools);
    const model=document.createElement('label');model.className='zc-model-control zc-tool';
    model.innerHTML=`${composerIcons.model}<span class="zc-sr-only">Video model</span><select id="zc-video-model" aria-label="Video model"></select>${composerIcons.chevron}`;
    recipeTools.append(model);
    const imageModel=document.createElement('details');imageModel.className='zc-tool-popup zc-frame-model';
    imageModel.innerHTML=`<summary aria-label="Starting image model" aria-haspopup="menu">${composerIcons.model}<span data-opening-model-label>FLUX Klein 9B</span>${composerIcons.chevron}</summary><select id="zc-opening-model" hidden aria-hidden="true" tabindex="-1" aria-label="Starting image model"><option value="flux3">Flux 3 Klein</option><option value="klein9b">FLUX Klein 9B</option><option value="qwen2511">Qwen Image Edit 2511</option><option value="qwen21">Qwen Image 2.1</option><option value="ph3">P-H3 Image</option></select><div class="zc-tool-panel zc-workflow-menu zc-opening-menu" role="menu" aria-label="Starting image generator"><button type="button" role="menuitemradio" aria-checked="false" data-opening-model="flux3">Flux 3 Klein<span aria-hidden="true"></span></button><button type="button" role="menuitemradio" aria-checked="true" data-opening-model="klein9b">FLUX Klein 9B<span aria-hidden="true"></span></button><button type="button" role="menuitemradio" aria-checked="false" data-opening-model="qwen2511">Qwen Image Edit 2511<span aria-hidden="true"></span></button><button type="button" role="menuitemradio" aria-checked="false" data-opening-model="qwen21">Qwen Image 2.1<span aria-hidden="true"></span></button><button type="button" role="menuitemradio" aria-checked="false" data-opening-model="ph3">P-H3 Image<span aria-hidden="true"></span></button><p data-opening-status hidden></p><button type="button" role="menuitemradio" aria-checked="false" data-use-finished-image>Use finished image<span aria-hidden="true"></span></button></div>`;
    for(const [id,label] of [['chatgpt','ChatGPT Image'],['gemini','Gemini Image']]){
      const option=document.createElement('option');option.value=id;option.textContent=label+' · browser sign-in';imageModel.querySelector('select').append(option);
      const button=document.createElement('button');button.type='button';button.setAttribute('role','menuitemradio');button.setAttribute('aria-checked','false');button.dataset.openingModel=id;button.textContent=label+' · browser sign-in';imageModel.querySelector('[data-opening-status]').before(button);
    }
    imageModel.querySelector('select').onchange=e=>studio.changeOpeningModel(e.target.value);
    imageModel.addEventListener('click',e=>{
      if(studio.busy||studio.project?.phase==='working'){e.preventDefault();return;}
      const installBadge=e.target.closest('[data-setup-needed]');
      const option=e.target.closest('[data-opening-model]');
      if(installBadge&&option&&!option.disabled){
        e.preventDefault();e.stopPropagation();
        const id=option.dataset.openingModel;
        studio.changeOpeningModel(id);
        const key=id==='klein9b'?'klein9b_start':id;
        void studio.modelDownloads?.installOption?.(key,{statusFiles:studio.modelStatus?.opening_models?.[id]?.model_files});
        return;
      }
      if(option&&!option.disabled){imageModel.open=false;studio.changeOpeningModel(option.dataset.openingModel);}
      const ready=e.target.closest('[data-use-finished-image]');
      if(ready&&!ready.disabled){imageModel.open=false;const input=this.root.querySelector('input[name="gs-look"][value="ready"]');if(input&&!input.disabled){input.checked=true;input.dispatchEvent(new this.root.ownerDocument.defaultView.Event('change',{bubbles:true}));studio.$('ready').click();}}
    });
    imageModel.addEventListener('keydown',e=>{if(!['ArrowDown','ArrowUp','Home','End'].includes(e.key)||studio.busy||studio.project?.phase==='working')return;e.preventDefault();imageModel.open=true;const items=[...imageModel.querySelectorAll('[role="menuitemradio"]')].filter(b=>!b.disabled&&!b.hidden),index=items.indexOf(this.root.ownerDocument.activeElement),next=e.key==='Home'?0:e.key==='End'?items.length-1:index<0?0:(index+(e.key==='ArrowUp'?-1:1)+items.length)%items.length;items[next]?.focus({preventScroll:true});});
    recipeTools.classList.add('zc-workflow-controls');
    recipeTools.append(imageModel);this.imageModel=imageModel;this.model=model;
    this.videoModelPicker=studio.modelDownloads?.attachPicker?.(model.querySelector('#zc-video-model'),{
      resolveOption:val=>{
        const ms=studio.modelStatus;
        if(val==='magi2_local')return {key:val,readyOverride:ms?.engine_ready?.magi2_local===true};
        if(val==='seedance')return {key:'seedance',provider:true,readyOverride:true};
        if(val==='relight-ltx')return {key:'ltx_ripple'};
        if(val==='relight-h3')return {key:'h3_ripple',steps:this.ripple?.state?.h3Steps};
        if(val==='wan21')return {key:'wan21_relight',statusFiles:ms?.wan21_relight?.model_files,readyOverride:ms?.engine_ready?.wan21_relight};
        if(val==='wan2')return {key:'wan2',statusFiles:ms?.model_files?.wan2,readyOverride:ms?.engine_ready?.wan2};
        if(val==='wan')return {key:'wan',statusFiles:ms?.model_files?.wan,readyOverride:ms?.engine_ready?.wan};
        if(val==='local'){
          if(studio.layoutCloud?.())return {key:'local_viewport',provider:true,readyOverride:studio.viewportCreditStatus().state==='ready'};
          const route=studio.config.workflow_mode==='viewport'?'local_viewport':studio.config.edit_area==='scene'?'local_scene':'local';
          return {key:route,statusFiles:ms?.model_files?.[route],readyOverride:ms?.engine_ready?.[route]??(route==='local'&&ms?.ready)};
        }
        if(val==='h3'){
          if(studio.cloudViewport?.()&&!studio.layoutCloud?.())return {key:'h3_viewport',provider:true,readyOverride:studio.viewportCreditStatus().state==='ready'};
          const route=studio.openjutsu?.()?'openjutsu':studio.config.workflow_mode==='camera'?'h3_camera':studio.headSwap?.()?'h3_head_swap':studio.config.workflow_mode==='viewport'?'h3_viewport':'h3';
          const statusFiles=route==='h3_camera'?ms?.h3_camera?.video?.model_files:route==='h3_head_swap'?ms?.h3_head_swap?.model_files:ms?.model_files?.[route];
          return {key:route,statusFiles,steps:studio.config.h3_steps,readyOverride:ms?.engine_ready?.[route]};
        }
        return {key:val};
      }
    });
    this.openingLoras=new OpeningLoraControl(studio,tools);
    this.viewportGuide=this.popup('viewport-guide','Viewport video guide',composerIcons.video,studio.$('viewport-guide-setting'));
    recipeTools.append(this.viewportGuide);
    this.qualityPopup=h3QualityPopup(studio.$('h3-steps-setting'));
    recipeTools.append(this.qualityPopup);
    const outputTools=document.createElement('div');outputTools.className='zc-tool-group';outputTools.setAttribute('role','group');outputTools.setAttribute('aria-label','Video size and length');tools.append(outputTools);
    const nativeQuality=studio.$('quality-setting');
    this.resolution=this.popup('resolution','Resolution',composerIcons.size,nativeQuality);outputTools.append(this.resolution);
    // Keep the original native quality control as the configuration bridge.
    nativeQuality.hidden=true;this.resolution.before(nativeQuality);
    this.sizeControl=new VideoResolutionControl(studio,this.resolution.querySelector('.zc-tool-panel'));this.sizeControl.nativeQuality=nativeQuality;this.resolution.querySelector('.zc-tool-panel').append(nativeQuality);
    const lengthControls=this.root.querySelector('.gs-clip-length');studio.$('trim-precision').querySelector('.gs-two').append(studio.$('duration-setting'));
    this.length=this.popup('length','Clip length',composerIcons.clock,lengthControls);this.length.classList.add('zc-trim-popup');
    const timing=this.root.querySelector('.zc-video-timing');if(timing){timing.querySelector('summary').onclick=e=>{e.preventDefault();this.length.open=!this.length.open;};}
    const trimPanel=this.length.querySelector('.zc-tool-panel');trimPanel.append(studio.$('trimmer'),studio.$('trim-precision'));outputTools.append(this.length);
    // Original audio fields keep their listeners, uploads and model restrictions.
    this.audio=document.createElement('div');this.audio.className='zc-tool-popup zc-composer-audio';
    this.audio.append(studio.$('audio-settings'));tools.append(this.audio);
    const settings=document.createElement('button');settings.type='button';settings.className='zc-tool';settings.innerHTML=composerIcons.settings;settings.setAttribute('aria-label','More video settings');settings.title='More video settings';
    settings.onclick=()=>{workspace.selectPanel('settings');this.openControls();};tools.append(settings);this.settings=settings;
    const action=document.createElement('div');action.className='zc-prompt-submit';action.append(studio.$('primary'));bottom.append(action);composer.append(bottom,studio.$('action-note'));
    this.syncTarget=renderTarget(studio.$('primary'),cloud=>{
      studio.setViewportCloud(cloud);
    });
    this.root.querySelector('#zc-video-model').onchange=e=>{
      if(e.target.value.startsWith('relight-')){void workspace.selectRelightEngine(e.target.value.slice(8));return;}
      const input=this.root.querySelector(`input[name="gs-engine"][value="${e.target.value}"]`);
      if(input&&!input.disabled){for(const radio of this.root.querySelectorAll('input[name="gs-engine"]'))radio.checked=radio===input;input.dispatchEvent(new this.root.ownerDocument.defaultView.Event('change',{bubbles:true}));}
    };
    for(const [id,type,input] of [['source','source','source'],['footage','viewport-footage','viewport-footage'],['refs','character','character'],['frame','ready','ready']]){
      const button=this.root.querySelector('#zc-attach-'+id);
      button.onclick=()=>{
        const asset={source:studio.source,footage:studio.viewportFootage,frame:studio.readyAsset}[id];
        if(id==='refs'&&studio.references.length===1){void this.inspectAttachment(studio.references[0],button);return;}
        if(id==='refs'&&studio.references.length){
          this.openControls();studio.revealControl(studio.$('reference-gallery'),studio.$('reference-gallery').querySelector('[data-preview-reference]'));return;
        }
        if(asset){this.inspectAttachment(asset,button,id==='frame'||asset.asset_kind==='image'?'image':'video',id==='source'?studio.sourcePlayback():null);return;}
        studio.$(input).click();
      };
      button.ondragover=e=>{e.preventDefault();e.stopPropagation();button.classList.add('is-dragging');};
      button.ondragleave=()=>button.classList.remove('is-dragging');
      button.ondrop=e=>{e.preventDefault();e.stopPropagation();button.classList.remove('is-dragging');const files=Array.from(e.dataTransfer?.files||[]);studio.upload(type,type==='character'?files:files[0]);};
    }
    // One popover at a time. Escape returns focus to its trigger.
    composer.addEventListener('toggle',e=>{const detail=e.target;if(detail.tagName==='DETAILS'&&detail.open)for(const other of composer.querySelectorAll('details.zc-tool-popup,.zc-composer-audio>details'))if(other!==detail&&!other.contains(detail)&&!detail.contains(other))other.open=false;},true);
    composer.addEventListener('keydown',e=>{if(e.key!=='Escape')return;const open=Array.from(composer.querySelectorAll('details')).find(d=>d.open);if(open){open.open=false;open.querySelector('summary').focus({preventScroll:true});e.stopPropagation();}});
    const connectionHost=document.createElement('div');attachments.after(connectionHost);
    const connectionOwner={fetch:(...args)=>workspace.fetch(...args),render:()=>studio.render(),
      get job(){return studio.project?.phase==='working';},get submitting(){return studio.busy;}};
    this.browserConnection=new BrowserImageConnection(connectionOwner,connectionHost);
    this.composer=composer;this.ltxOutput=new MainLTXDelivery(studio,workspace.api,outputTools);this.sync();
  }
  selectWorkflow(value){
    this.previewAttempt=null;
    this.attachmentPreview?.close();
    this.studio.navigationStep=null;
    if(value==='face_fix'){this.workspace.show('face_fix');return;}
    if(value==='environment_swap'||value==='switch_x'){
      this.workspace.show('switch_x');
      const mode=this.workspace.switchX;
      if(value==='environment_swap')mode.selectMethod('environment');
      else if(mode.environment)mode.selectMethod('native');
      return;
    }
    if(value==='plate'){void this.workspace.plate.select();return;}
    if(value==='camera'){this.workspace.show('panorama');return;}
    if(value==='hdr'){this.workspace.openHDR();return;}
    if(value==='switchlight'){
      if(this.workspace.partner){this.workspace.show('switchlight');return;}
      void openSwitchLightGraph(this.studio.app||this.workspace.app,this.studio).catch(error=>this.studio.message(error.message,true));return;
    }
    if(value==='relight'&&this.workspace.selectRelightEngine){void this.workspace.selectRelightEngine(this.workspace.relightEngine||'wan21');return;}
    if(['objects','ripple','inpaint'].includes(value)){this.workspace.ensureRippleWorkspace?.('edit');this.workspace.show('ripple');return;}
    if(value==='paintout'&&['inpaint','ripple'].includes(this.workspace.paintout?.state.mode)){this.workspace.show('paintout');this.workspace.paintout.setMode('targeted');this.syncWorkflow();return;}
    if(['paint_vfx','director','frames','references','paintout','watermark','outpaint','alpha','passes','interpolation','upscale','extend_length'].includes(value)){this.workspace.show(value);return;}
    if(!VIDEO_WORKFLOWS.some(([id])=>id===value))return;
    const input=this.root.querySelector(`input[name="gs-workflow"][value="${value}"]`);
    if(input&&!input.disabled){
      for(const radio of this.root.querySelectorAll('input[name="gs-workflow"]'))radio.checked=radio===input;
      input.dispatchEvent(new this.root.ownerDocument.defaultView.Event('change',{bubbles:true}));
      this.workspace.show('video');
    }
  }
  mountWorkflow(mode){
    if(mode!=='video')this.browserConnection?.close();else if(this.browserConnection)this.browserConnection.closed=false;
    // One persistent navigation position for every video workspace and stage.
    this.task.hidden=['image','audio','home'].includes(mode);
    if(this.workspace.imageTask){this.workspace.imageTask.hidden=mode!=='image';this.workspace.imageTask.open=false;}
    this.task.open=false;

    this.syncWorkflow();
  }
  syncWorkflow(){
    this.workspace.partner?.sync();
    const independent=['switch_x','face_fix','paint_vfx','director','frames','references','paintout','watermark','outpaint','ripple','alpha','passes','interpolation','upscale','extend_length','panorama','hdr'].includes(this.workspace.mode),select=this.task.querySelector('select');
    select.value=independent?this.workspace.mode:this.studio.config.workflow_mode==='motion'?'swap':this.studio.config.workflow_mode;
    if(this.workspace.mode==='switch_x'&&this.workspace.switchX?.environment)select.value='environment_swap';
    if(this.workspace.mode==='switchlight')select.value='switchlight';
    if(this.workspace.mode==='panorama')select.value='camera';if(this.workspace.mode==='ripple'&&this.workspace.ripple?.intent==='relight')select.value='relight';
    if(this.workspace.mode==='paintout'&&this.workspace.paintout?.state.mode==='ripple')select.value='ripple';
    if(this.workspace.mode==='paintout'||this.workspace.mode==='ripple'&&this.workspace.ripple?.intent!=='relight')select.value='plate';
    if(this.workspace.rippleImage?.request?.workspace?.platePrimary&&this.workspace.mode==='image')select.value='plate';
    select.disabled=!independent&&(this.studio.busy||this.studio.project?.phase==='working');
    for(const option of select.querySelectorAll('option')){
      const input=this.root.querySelector(`input[name="gs-workflow"][value="${option.value}"]`);
      option.disabled=!!input?.disabled;
      const item=this.task.querySelector(`[data-workflow="${option.value}"]`);item.disabled=select.disabled||option.disabled;item.setAttribute('aria-checked',String(option.value===select.value));
    }
    const label=VIDEO_WORKFLOWS.find(([id])=>id===select.value)?.[1]||'Video workflow';this.task.querySelector('[data-workflow-label]').textContent=label;this.task.querySelector('.zc-mode-current-icon').innerHTML=svg(MODE_DETAILS[select.value]?.[1]||MODE_DETAILS.swap[1]);
    const trigger=this.task.querySelector('summary');trigger.setAttribute('aria-label','Video workflow: '+label);trigger.setAttribute('aria-disabled',String(select.disabled));
    if(select.disabled)this.task.open=false;
  }
  syncOpeningModel(working){
    const selected=this.studio.config.opening_model||'klein9b',camera=this.studio.config.workflow_mode==='camera';
    const enabled=this.workspace?.outputSettings?.openAI?.enabled===true,select=this.imageModel.querySelector('select');
    for(const model of STUDIO_OPENAI_MODELS){
      const button=this.imageModel.querySelector('[data-opening-model="'+model.id+'"]');
      if(enabled&&!button){
        const option=this.root.ownerDocument.createElement('option');option.value=model.id;option.textContent=model.name+' · API key';select.append(option);
        const item=this.root.ownerDocument.createElement('button');item.type='button';item.setAttribute('role','menuitemradio');
        item.dataset.openingModel=model.id;item.textContent=option.textContent;
        this.imageModel.querySelector('[data-opening-status]').before(item);
      }else if(!enabled&&button){button.remove();select.querySelector('option[value="'+model.id+'"]')?.remove();}
    }
    const configured=isStudioOpenAI(selected)&&!enabled?(camera?'flux3':'klein9b'):selected;
    // The camera workspace's local image graph uses Flux 3. Browser choices
    // have their own route; other local recipes belong to the video workflows.
    const cameraAllowed=id=>isStudioOpenAI(id)||['flux3','chatgpt','gemini'].includes(id);
    const chosen=camera&&!cameraAllowed(configured)?'flux3':configured,status=this.studio.modelStatus?.opening_models,ready=this.studio.lookMode==='ready';
    select.value=chosen;
    const names={flux3:'Flux 3 Klein',klein9b:'FLUX Klein 9B',qwen2511:'Qwen Image Edit 2511',qwen21:'Qwen Image 2.1',ph3:'P-H3 Image',chatgpt:'ChatGPT Image · browser sign-in',gemini:'Gemini Image · browser sign-in'};
    this.imageModel.querySelector('[data-opening-model-label]').textContent=ready?'Finished image':select.selectedOptions?.[0]?.textContent||names[chosen]||names.klein9b;
    this.imageModel.querySelector('summary').setAttribute('aria-disabled',String(working));
    for(const option of this.imageModel.querySelectorAll('[data-opening-model]')){
      const id=option.dataset.openingModel;
      option.hidden=camera&&!cameraAllowed(id);
      const model=status?.[id],needsRestart=!model&&id!=='klein9b';option.disabled=working||needsRestart;
      let badge=option.querySelector('[data-setup-needed]');if(!badge){badge=this.root.ownerDocument.createElement('small');badge.dataset.setupNeeded='';badge.className='zura-picker-install-btn';option.append(badge);}
      const plan=this.studio.modelDownloads?.planForOption?.(id==='klein9b'?'klein9b_start':id,{statusFiles:model?.model_files,readyOverride:model?.ready,provider:!!model?.provider});
      const sizeStr=plan?.bytes?` · ${(plan.bytes/1e9).toFixed(1)} GB`:'';
      badge.textContent=this.studio.modelDownloads?.job&&chosen===id?'Installing…':`Install${sizeStr}`;
      badge.hidden=!model||model.ready!==false;
      option.setAttribute('aria-checked',String(!ready&&chosen===id));
      if(model?.provider){option.title=model.provider==='openai'?'Uses your OpenAI API key and project credits. The original frame and references are sent to OpenAI.':'Browser sign-in · no API credits. The original frame and references are uploaded to your account.';continue;}
      option.title=needsRestart?'Restart ComfyUI to enable the new image models.':model?.ready===false?'Click Install to automatically download the missing models for this generator.':id==='flux3'?'16-step INT8 edit · original frame + up to 9 references':id==='ph3'?'8-step edit · original frame + up to 7 references · may offload to RAM':id==='qwen21'?'Experimental base model - 40 steps, INT8, up to 9 references':id==='qwen2511'?'4-step INT8 edit · original frame + up to 2 references':'4-step FP8 edit · original frame + up to 3 references';
    }
    const note=this.imageModel.querySelector('[data-opening-status]'),missing=status&&Object.values(status).some(m=>!m.ready&&(enabled||m.provider!=='openai'));
    const usingAPI=!ready&&isStudioOpenAI(chosen);
    note.hidden=!missing&&!usingAPI&&chosen!=='qwen21';
    note.textContent=usingAPI?'Generation uses your OpenAI API credits.':chosen==='qwen21'?'Qwen Image 2.1 is experimental and has not been render-tested here.':missing?'Select a generator marked Setup needed to install its missing models.':'';
    const finished=this.imageModel.querySelector('[data-use-finished-image]'),input=this.root.querySelector('input[name="gs-look"][value="ready"]');finished.disabled=working||!!input?.disabled;finished.setAttribute('aria-checked',String(ready));
    if(working)this.imageModel.open=false;
  }
  popup(id,label,icon,content){
    const detail=document.createElement('details');detail.className='zc-tool-popup';detail.innerHTML=`<summary aria-label="${label}">${icon}<span id="zc-tool-${id}"></span>${composerIcons.chevron}</summary><div class="zc-tool-panel"></div>`;
    detail.querySelector('div').append(content);return detail;
  }
  openControls(){this.root.querySelector('.gs-workspace').classList.add('zc-controls-open');this.root.querySelector('#zc-video-controls').setAttribute('aria-expanded','true');}
  async inspectAttachment(asset,button,kind='image',playback=null){
    const attempt=this.previewAttempt={};
    let path=playback||asset.preview_url||(!asset.preview_file&&asset.url);
    if(!path&&asset.id&&kind==='video'){
      const isCurrent=()=>this.previewAttempt===attempt&&button.isConnected&&button.getClientRects().length>0;
      this.attachmentPreview.close();this.studio.message('Preparing playback…');
      try{
        path=await waitForAttachmentPlayback(()=>this.studio.request('/assets/'+encodeURIComponent(asset.id)+'/preview'),isCurrent);
        if(!path)return;
        asset.preview_url=attachmentMediaURL(this.studio.api,path);this.studio.message('');
      }catch(error){if(isCurrent())this.studio.message(error.message,true);return;}
    }
    if(!path){this.studio.message('Playback is still being prepared. Try the attachment again shortly.');return;}
    this.studio.compareActive=false;this.studio.comparison?.hide();this.studio.$('canvas').hidden=false;
    const fromGallery=button.closest('.gs-reference-gallery');
    const narrow=fromGallery&&!this.root.ownerDocument.defaultView.matchMedia('(min-width: 901px)').matches;
    if(narrow)this.root.querySelector('.gs-workspace')?.classList.remove('zc-controls-open');
    this.attachmentPreview.show({kind,url:attachmentMediaURL(this.studio.api,path),poster:attachmentMediaURL(this.studio.api,asset.thumbnail_url),name:asset.name||button.textContent.trim()},narrow?this.root.querySelector('#zc-attach-refs'):button);
  }
  attachment(id,asset,label){
    const button=this.root.querySelector('#zc-attach-'+id);
    if(id==='source'&&asset?.asset_kind==='image')setAttachmentVideoThumbnail(button,attachmentMediaURL(this.studio.api,asset.url),null);
    else if(id==='source'||id==='footage')setAttachmentVideoThumbnail(button,attachmentMediaURL(this.studio.api,asset?.thumbnail_url),attachmentMediaURL(this.studio.api,id==='source'?this.studio.sourcePlayback():asset?.preview_url||(!asset?.preview_file&&asset?.url)));
    else setAttachmentThumbnail(button,asset?.poster_url||asset?.url);
    const remove=this.root.querySelector('#zc-remove-'+id);remove.hidden=!asset;remove.disabled=this.studio.busy||this.studio.project?.phase==='working';button.parentElement.hidden=false;button.classList.toggle('has-media',!!asset);button.querySelector('span').textContent=label;button.title=asset?.name||label;
  }
  sync(){
    const s=this.studio,working=s.busy||s.project?.phase==='working',stage=s.composerStage();
    // HDR is an LTX conversion path, not an input mode for H3 or Wan.
    const canUseLtxHDR=s.config.engine==='local'&&s.config.workflow_mode!=='relight'&&!s.layoutCloud?.();
    this.hdrChoice.hidden=!canUseLtxHDR;this.hdrChoiceSeparator.hidden=!canUseLtxHDR;
    this.composer.dataset.stage=stage;
    const cloud=s.cloudViewport?.();
    const layout=!!s.layoutCloud?.();
    const ltxViewport=s.config.workflow_mode==='viewport'&&s.config.engine==='local';
    this.syncTarget((s.directH3Viewport?.()||ltxViewport)&&s.host?.kind==='comfy'&&!s.aeSession,cloud,working);
    const select=this.root.querySelector('#zc-video-model'),radios=Array.from(this.root.querySelectorAll('input[name="gs-engine"]')).filter(r=>!r.closest('label').hidden);
    const key=radios.map(r=>r.value+':'+r.disabled).join('|')+':'+s.config.workflow_mode;
    if(select.dataset.choices!==key){select.replaceChildren();for(const radio of radios){const option=document.createElement('option');option.value=radio.value;option.textContent={local:'LTX 2.5',h3:'MiniMax H3',magi2_local:'MAGI-2 · Local',wan:'Wan 2.2',wan2:'Wan Animate 2',wan21:'Wan 2.1',seedance:'Seedance'}[radio.value];option.disabled=radio.disabled;select.append(option);}if(s.config.workflow_mode==='relight')for(const [value,label]of [['relight-ltx','LTX 2.5'],['relight-h3','MiniMax H3']]){const option=document.createElement('option');option.value=value;option.textContent=label;select.append(option);}select.dataset.choices=key;}
    select.value=s.config.workflow_mode==='relight'&&s.config.relight_engine==='wan21'?'wan21':s.config.engine;select.disabled=working||!!this.workspace.relightSwitchPending;
    // Choosing a video engine can return the shot to its starting-image step.
    // Keep that engine selector mounted so the artist can always switch back.
    this.model.hidden=false;this.model.title='Video model · available throughout this workflow';this.imageModel.hidden=stage==='video';
    this.videoModelPicker?.sync();
    this.syncOpeningModel(working);
    const openingStatus=s.openingModelStatus?.(),apiImage=openingStatus?.provider==='openai'&&s.lookMode!=='ready'&&stage!=='video';
    const browserImage=openingStatus?.provider&&openingStatus.provider!=='openai'&&s.lookMode!=='ready'&&stage!=='video'&&this.workspace.mode==='video';
    this.browserConnection?.sync(browserImage?{...openingStatus,name:openingStatus.provider==='chatgpt'?'ChatGPT Image':'Gemini Image'}:null);
    if(browserImage&&stage==='image'&&this.browserConnection&&!this.browserConnection.connected(openingStatus)&&!working){
      s.$('primary').disabled=true;
      if(s.source)s.$('action-note').textContent='Sign in beside the prompt to create the starting image. Uses your website account allowance, with no API credits.';
    }
    if(apiImage&&stage==='image'&&!working&&s.source){
      const note=s.$('action-note');
      const billing='Uses your OpenAI API credits.';
      if(this.workspace?.outputSettings?.openAI?.enabled&&!note.textContent.includes(billing))
        note.textContent=[note.textContent,billing].filter(Boolean).join(' ');
    }
    this.openingLoras.sync(stage);
    this.syncWorkflow();
    this.qualityPopup.sync(s.config.h3_steps,stage!=='video'||s.$('h3-steps-setting').hidden||!!cloud);
    this.resolution.hidden=false;this.settings.hidden=stage!=='video'||['relight','camera'].includes(s.config.workflow_mode);this.audio.hidden=s.$('audio-settings').hidden||stage!=='video';
    const size=this.sizeControl.sync(),sizeContext=this.sizeControl.context();
    if(!this.openAIQuality){
      const field=this.root.ownerDocument.createElement('label');
      field.textContent='OpenAI quality';const select=this.root.ownerDocument.createElement('select');
      select.setAttribute('aria-label','OpenAI quality');
      for(const quality of OPENAI_QUALITIES){
        const option=this.root.ownerDocument.createElement('option');
        option.value=quality;option.textContent={xhigh:'Extra high',max:'Maximum'}[quality]||quality[0].toUpperCase()+quality.slice(1);
        select.append(option);
      }
      select.onchange=()=>{s.config.opening_api_quality=select.value;this.sizeControl.commit();};
      field.append(select);this.sizeControl.panel.append(field);this.openAIQuality=select;
    }
    if(!this.openAIBackground){
      const field=studioOpenAIBackgroundField(this.root.ownerDocument);
      this.openAIBackground=field.querySelector('select');this.sizeControl.panel.append(field);
      this.openAIBackground.onchange=()=>{s.config.opening_api_background=this.openAIBackground.value;this.sizeControl.commit();};
    }
    this.openAIBackground.parentElement.hidden=!apiImage;
    this.openAIBackground.value=s.config.opening_api_background||'opaque';this.openAIBackground.disabled=working;
    this.openAIQuality.parentElement.hidden=!apiImage;
    this.openAIQuality.value=s.config.opening_api_quality||'auto';this.openAIQuality.disabled=working;
    const sourceSized=sizeContext.exact||s.config.workflow_mode==='viewport'&&s.config.engine==='h3';
    this.root.querySelector('#zc-tool-resolution').textContent=sourceSized
      ?(size?`${size.width} × ${size.height}`:'Resolution')
      :(s.$('resolution').selectedOptions?.[0]?.textContent?.split(' · ')[0]||'Resolution');
    const length=clipLength(s.config,s.source?.duration,s.source?.fps),lengthLabel=this.root.querySelector('#zc-tool-length');
    const local24=['wan','wan2','h3','local'].includes(s.config.engine);
    lengthLabel.textContent=local24&&Number.isFinite(length.outputSeconds)?`${length.outputSeconds.toFixed(2)}s · ${length.frames}f`:(s.config.length_mode==='original'?'Full clip':`${s.config.duration}s`);
    lengthLabel.title=local24&&Number.isFinite(length.frames)?`${length.frames} selected frames at 24 fps${length.deliveryFrames>length.frames?`; ${length.deliveryFrames-length.frames} held frame${length.deliveryFrames-length.frames===1?"":"s"} added at the end`:""}`:'';
    const audioSummary=s.$('audio-summary');audioSummary.textContent=s.viewportH3?.()?({generate:'Generate audio',viewport:'Viewport audio',footage:'Original footage audio',reference:'Soundtrack'}[s.$('audio-mode').value]||'Audio'):s.config.audio_id?'Reference audio':'Original audio';audioSummary.title='Audio and facial performance';
    const source=s.source;
    const viewport=s.config.workflow_mode==='viewport';
    const canUseFootage=cloud||s.modelStatus?.ltx_viewport_camera||s.modelStatus?.h3_viewport_footage;
    const guide=s.viewportGuideApplies()?s.config.h3_viewport_guide:"reference";
    const guideLabel=({clay:"Clay render",depth:"Depth pass"})[guide]||"Flexible camera";
    this.viewportGuide.hidden=!s.viewportGuideApplies();
    this.viewportGuide.querySelector('#zc-tool-viewport-guide').textContent="Guide · "+guideLabel;
    const sourceLabel=guide==="clay"||guide==="depth"?source?guideLabel:"Add "+guideLabel.toLowerCase()
      :source?.asset_kind==='image'?'Viewport image':source?'Viewport video':'Add image or video';
    this.attachment('source',source,viewport?sourceLabel:source?'Source video':'Add video');
    const footage=s.viewportFootage;
    this.attachment('footage',footage,footage?'Original footage':'Add original footage');
    const footageButton=this.root.querySelector('#zc-attach-footage');
    footageButton.parentElement.hidden=!viewport||layout&&!footage;
    footageButton.title=canUseFootage
      ?footage?.name||'Optional appearance reference. The viewport guides camera and motion.'
      :'Restart ComfyUI to enable original footage references.';
    this.attachment('refs',s.references?.[0],s.references?.length?`${s.references.length} reference${s.references.length===1?'':'s'}`:'References');
    this.root.querySelector('#zc-remove-refs').setAttribute('aria-label',s.references?.length>1?'Remove all references':'Remove reference');this.root.querySelector('#zc-remove-refs').title=s.references?.length>1?'Remove all references':'Remove reference';
    this.attachment('frame',s.readyAsset,s.readyAsset?'Finished frame':'Use finished frame');
    const hideReferences=layout?!s.references?.length:s.pairedViewport()||s.lookMode==='ready'&&!s.viewportH3();
    this.root.querySelector('#zc-attach-refs').parentElement.hidden=hideReferences;
    this.root.querySelector('#zc-attach-frame').parentElement.hidden=!layout&&(cloud||s.pairedViewport()||(stage==='video'&&!s.directViewport())||s.headSwap()||s.config.engine==='seedance'||!!this.root.querySelector('input[name="gs-look"][value="ready"]')?.disabled);
    for(const button of this.composer.querySelectorAll('.zc-attachment'))button.disabled=working&&!button.classList.contains('has-media');
    this.addReference.hidden=hideReferences||!s.viewportH3()||!s.references.length;
    if(!this.addReference.hidden){
      const limit=s.appearanceReferenceLimit(),full=s.references.length>=limit;
      this.addReference.disabled=working||full;
      this.addReference.title=full?`Maximum of ${limit} references`:'';
    }
    footageButton.disabled=!footage&&(working||!canUseFootage);
    if(s.viewportStillAsset?.()){
      const seconds=Number(s.config.duration);
      if(Number.isFinite(seconds)&&seconds>0){
        lengthLabel.textContent=Number(seconds.toFixed(3))+'s';
        lengthLabel.title='Set clip duration in seconds';
      }
    }
    this.length.querySelector('summary').setAttribute('aria-label','Clip length: '+this.root.querySelector('#zc-tool-length').textContent);
    if(s.magiViewport?.()){
      this.audio.hidden=true;
      this.resolution.hidden=true;
      this.settings.hidden=false;
      footageButton.parentElement.hidden=!footage;
      lengthLabel.textContent=(s.config.length_mode==='original'?'Full clip':s.config.duration+'s')+' · 25 fps';
      lengthLabel.title='1080p · 8 steps fixed · MAGI-2 refiner · Silent';
      if(!footage)this.attachment('source',source,source?'Viewport video':'Add viewport video');
      this.root.querySelector('#zc-attach-frame').parentElement.hidden=false;
      this.root.querySelector('#zc-attach-refs').parentElement.hidden=false;
      this.addReference.hidden=!s.references.length;
      this.addReference.disabled=working||s.references.length>=s.appearanceReferenceLimit();
    }
    this.ltxOutput?.sync(stage);
  }
}
