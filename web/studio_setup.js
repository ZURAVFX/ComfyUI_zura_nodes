import {studioRenderRoute,STUDIO_RENDER_ROUTES} from './studio_render_routes.js';
/** Native Setup is opt-in. Unknown recipes keep their working original controls. */
import {NODE_PACKS} from './studio_node_setup.js';
import {providerSetup,imagePackId} from './studio_provider_setup.js';
import {getH3Setup} from './studio_setup_h3.js';
import {getFinishSetup} from './studio_setup_finish.js';
import {getLtxSetup} from './studio_setup_ltx.js';
import {activeImageReferenceNodes} from './image_recipes.js';

const fv4 = 'https://huggingface.co/GaboxR67/MelBandRoformers/blob/d80e1b4/melbandroformers/vocals/voc_fv4.ckpt';
const allowedPack = (id,key) => {
  if (id === 'h3_camera_still') return key === 'flux3_klein';
  if (id === 'h3_frames') return key === 'h3_first_last';
  if (id === 'ltx_director') return ['ltx25_core','ltx25_text_int8'].includes(key);
  if (id === 'hdr_sdr' || id === 'hdr_native')
    return ['ltx25_core','ltx25_full_vae','ltx25_sdr_hdr','ltx25_refine','ltx25_text_encoder'].includes(key);
  return key === id;
};
function currentBusy(creative){
  if(creative.partner?.active)return creative.partner.active.busy();
  if(creative.mode==='references')return !!creative.referencesVideo?.busy?.()||!!creative.referencesVideo?.reviewing;
  const page = creative.mode === 'hdr' ? creative.studio?.hdrTool :
    creative.mode === 'paintout' ? creative.plate?.runner : creative[creative.mode];
  return !!(page?.job || page?.submitting || page?.pendingSubmission || page?.uploading ||
    (typeof page?.busy === 'function' ? page.busy() : page?.busy === true));
}
function selectSetup(creative){
  const partner=creative.partner?.active,mode=creative.mode;
  if(partner)return {id:'partner_'+partner.mode,name:partner.recipe.title,credits:true,
    refresh:()=>partner.check(),...partner.status()};
  if(mode==='audio'&&creative.audio?.cloud){
    const audio=creative.audio;
    return {id:'cloud_stems',name:'Seed Audio · Comfy Credits',credits:true,refresh:()=>audio.check(),
      state:audio.ready?'ready':audio.creditSession==null?'unverified':'missing',signIn:audio.creditSession===false,reason:audio.setupReason};
  }
  const page=mode==='references'?creative.referencesVideo:creative[mode];
  if(mode==='switchlight'&&page&&!page.sharedMode)return {id:'switchlight_local',name:'SwitchLight normals',
    state:'unverified',label:'Local graph',reason:'Open the graph to select footage. Install NormalCrafter and Video Helper Suite to render the normals pass.'};
  if(['alpha','passes','interpolation','upscale'].includes(mode)&&page?.creditMode)
    return {id:'cloud_'+mode+(page.sharedPass||''),name:mode==='alpha'?'Extract alpha':mode==='passes'?'Extract passes':mode==='interpolation'?'Frame interpolation':'Upscale',
      credits:true,shared:mode==='interpolation'||!!page.sharedPass,refresh:()=>page.checkCreditSession(),...page.creditStatus()};
  if(['references','paint_vfx','switchlight'].includes(mode)&&page?.sharedMode)
    return {id:'shared_'+mode,name:mode==='references'?'Reference to video':mode==='switchlight'?'SwitchLight normals':'Paint VFX',
      credits:true,shared:true,refresh:()=>page.checkSharedConnection(),...page.sharedStatus()};
  if(mode==='ripple'&&(page?.sharedMode||page?.hostedRelight?.())||mode==='paintout'&&(creative.plate?.sharedActive?.()||
     creative.plate?.privateActive?.()||creative.plate?.partnerActive?.()||
     creative.plate?.action==='remove'&&!creative.plate?.legacyH3Remove?.()&&creative.paintout?.sharedPlate?.active&&creative.paintout?.editor?.stage==='render')){
    const label=studioRenderRoute(creative)?.label;
    const hosted=mode==='paintout'?creative.plate?.partnerActive?.():page?.partnerMode;
    const model=hosted==='aleph2'?'Runway Aleph 2':hosted?'LTX Shot Edit':label;
    return {id:mode+'_'+model,name:model,credits:true,shared:label==='Shared Cloud',signIn:!!hosted,refresh:async()=>page?.render?.(),
      state:'unverified',label:'Review render',reason:hosted?'Check the selected clip and edited frames in the editor. Sign in to ComfyUI before submitting.':
        'Review the selected range, guides and model in the editor. Studio checks worker availability before uploading.'};
  }
  if(creative.mode==='frames'&&creative.frames?.sharedMode){
    const f=creative.frames;
    return {id:'frames_shared_'+f.recipe().id,name:'First and last frame · Shared Cloud',
      packId:null,packIds:[],credits:true,shared:true,missingNodes:[],
      refresh:()=>f.checkSharedConnection(),...f.sharedStatus()};
  }
  if(creative.mode==='image'&&creative.sharedImage?.active){
    const shared=creative.sharedImage,issue=shared.reason(),status=shared.status;
    const ready=!!status?.configured&&!issue;
    return {id:'image_shared_'+creative.$('model').value,name:'Image · Shared Cloud',
      packId:null,packIds:[],credits:true,shared:true,missingNodes:[],
      state:ready?'ready':issue||status?'missing':'unverified',
      reason:issue||status?.reason||'Checking shared Comfy Cloud…',refresh:()=>shared.check()};
  }
  if (creative.mode === 'image'){
    const id = creative.$('model').value;
    const recipe = (creative.allImageModels || creative.models || []).find(m=>m.id === id);
    const config=recipe ? creative.config() : null;
    const crop=config?.edit_area?.enabled;
    const referenceNodes=activeImageReferenceNodes(recipe,config?.references);
    const needsCrop=crop && !creative.imageAreaCapabilities?.available;
    const extra=needsCrop ? creative.imageAreaCapabilities?.missing || [] : [];
    if (recipe?.provider) {
      const provider=providerSetup(recipe,creative);
      if (needsCrop && provider.state==='ready')
        return {...provider,state:'missing',label:'Check crop tools',missingNodes:extra,
          reason:'Enable Smart Image Crop and Stitch in ComfyUI or choose Whole image.',refresh:()=>creative.loadModels()};
      return provider;
    }
    const packId = imagePackId(id);
    if (!packId) return null;
    const checking=creative.loading || !recipe || !creative.setupScanOK;
    return {id,packId,name:recipe?.name || 'Image model',refresh:()=>creative.loadModels(),
      state:checking ? 'unverified' : recipe.ready===true && !needsCrop && !referenceNodes.length ? 'ready' : 'missing',
      label:needsCrop?'Check crop tools':referenceNodes.length?'Check reference tools':recipe?.variants?.length?'Check model files':null,
      reason:creative.loading?'Checking image models…':checking?'Check the ComfyUI connection.':
        needsCrop?'Enable Smart Image Crop and Stitch in ComfyUI or choose Whole image.':
        referenceNodes.length?'The attached references need additional nodes in this ComfyUI session.':'Check your model folders and restart ComfyUI.',
      expected:[recipe?.model,recipe?.text,recipe?.vae,recipe?.upsampler,recipe?.lora].filter(Boolean),
      missingNodes:[...new Set([...(recipe?.missing||[]),...extra,...referenceNodes])]};
  }
  const h3 = getH3Setup(creative);
  if (h3) return h3;
  const finish = getFinishSetup(creative);
  if (finish) return {...finish,serverOnly:true};
  const ltx = getLtxSetup(creative);
  // Remove uses a different installer with no file-key selection. Keep its
  // original workflow intact until its per-file contract is qualified.
  if (ltx?.packId?.startsWith('paintout_')) return {...ltx,manual:true};
  return ltx || extraSetup(creative);
}
const optionalUpscale = new Set(['relayvsr_x2','relayvsr_x2_bf16','seedvr2_7b_x2',
  'ltx25_latent_x2','ltx25_tiled_x2','ltx25_hdr_refine_x2']);
function extraSetup(creative){
  const {mode,studio,plate,frames,upscale}=creative;
  function local(name,id,w,method='checkModels',packIds=[id]){
    const a = w?.modelError ? null : w?.availability;
    const error = a?.error || a?.wrongOwners?.[0]?.node;
    return {id,name,packId:id,packIds,
      state:!a || error ? 'unverified' : a.ready === true ? 'ready' : 'missing',
      reason:error || 'Check the active ComfyUI model folders and refresh.',
      missingNodes:(a?.missingNodes || a?.missing || []).filter(x=>!/\.(safetensors|ckpt|onnx|pth|pt)$/i.test(x)),
      refresh:async()=>{
        const result = await w[method]();
        if (result === null) throw Error();
      }};
  }
  if (mode === 'interpolation' && creative.interpolation)
    return local('Frame interpolation','interpolation_film',creative.interpolation);
  if (mode === 'paint_vfx' && creative.paint_vfx)
    return local('Paint VFX','ltx_paint_vfx',creative.paint_vfx,'refreshSetup');
  if (mode === 'upscale' && optionalUpscale.has(upscale?.model))
    return local(upscale.models[upscale.model].label,upscale.model,upscale);
  if (mode === 'ripple' && ['h3','ltx'].includes(creative.ripple?.state?.engine))
    return local('Relight · '+(creative.ripple.state.engine==='h3'?'H3':'LTX'),
      creative.ripple.state.engine+'_ripple'+(creative.ripple.state.engine==='h3'&&Number(creative.ripple.state.h3Steps)===40?'_full':''),creative.ripple);
  if (mode === 'paintout' && !plate?.inline && plate?.usesVideoRunner?.() &&
      /^h3_(plate_fill|ripple_fill|ripple)(_full)?$/.test(plate.runner?.availability?.route) && plate.runner.state.engine === 'h3')
    return local('Video edit · H3',plate.videoPackage?.()||plate.runner.availability.route,plate.runner);
  if (mode === 'frames' && frames?.recipe().id === 'ltx') {
    const c = frames.config();
    if (c.twoStage && c.hdrOutput==='sdr')
      return local('First and last frame · LTX','ltx_frames_two_stage',frames,'refreshSetup',['ltx25_core','ltx25_text_int8']);
  }
  if (mode === 'video' && studio.config?.workflow_mode === 'viewport' &&
      studio.config.engine==='local' && !studio.config.viewport_character_pose &&
      !studio.config.viewport_pose_video && !studio.pairedViewport() && studio.composerStage()==='video'){
    const status = studio.modelStatus;
    return {id:'ltx_viewport',packId:'ltx_viewport',name:'Viewport · Layout to render',
      packIds:['ltx25_core','ltx25_layout','ltx25_text_encoder'],
      state:!status?'unverified':status.engine_ready?.local_viewport?'ready':'missing',
      missingNodes:status?.missing_ltx_viewport_nodes || [],
      refresh:async()=>{studio.modelStatus=await studio.request('/status');studio.updateModelStatus();}};
  }
  return null;
}

// Unsupported recipes use their existing installer. Do not infer missing files
// from a different model, or hide a manual path the shared planner cannot cover.
export function videoSetupState(context){
  if(!context) return {kind:'unknown',label:'Not checked'};
  const missingFiles=context.files?.filter(f=>f.ready===false) || [];
  const missingNodes=[...new Set(context.missingNodes || [])];
  const fileCount=context.files?.length || 0;
  if(missingFiles.length || missingNodes.length) return {kind:'blocked',missingFiles,missingNodes,fileCount,
    label:[missingFiles.length&&missingFiles.length+' model file'+(missingFiles.length===1?'':'s')+' missing',
      missingNodes.length&&missingNodes.length+' required node'+(missingNodes.length===1?'':'s')+' not loaded'].filter(Boolean).join(' · ')};
  if(context.ready===true && fileCount && context.files.every(f=>f.ready===true)) return {kind:'ready',label:'Ready to start',fileCount};
  return {kind:'unknown',label:'Not verified',fileCount};
}
// Credits must never inherit the last local pack's readiness, even while the
// previous route's model check is still completing.
export function setupStatus(spec, videoContext) {
  if (!spec) return {kind:'unknown',label:'Check setup'};
  const reason=spec.reason || '';
  if (spec.label) return {kind:'blocked',label:spec.label};
  if (spec.nativeVideo || (videoContext && !spec.credits)) {
    const check=videoSetupState(videoContext);
    if (check.kind==='blocked') return {...check,label:check.missingNodes.length?'Nodes not loaded':'Missing models'};
    if (spec.nativeVideo || spec.serverOnly) return check;
    if (check.kind!=='ready') return {kind:'unknown',label:'Check setup'};
  }
  if (/^Checking/.test(reason) && spec.state==='unverified') return {kind:'unknown',label:'Checking…'};
  if (spec.missingNodes?.length) {
    const modelOnly=spec.missingNodes.every(node=>/\.(safetensors|ckpt|onnx|pth|pt)$/i.test(node));
    return {kind:'blocked',label:modelOnly?'Missing models':'Nodes not loaded'};
  }
  if (spec.state==='ready') return {kind:'ready',label:'Ready to start'};
  if (spec.action==='browser') return {kind:'blocked',label:'Sign in'};
  if (spec.action==='openai') return {kind:'blocked',label:'Enable API'};
  if (spec.credits) {
    const label=/sign.in|account/i.test(reason)?'Sign in to Comfy':
      /unavailable|connection/i.test(reason)?'Cloud unavailable':
      /describe the shot/i.test(reason)?'Add a prompt':
      /timed cues|guides/i.test(reason)?'Check guides':'Check shot';
    return {kind:'blocked',label};
  }
  if (spec.state==='missing') return {kind:'blocked',label:spec.provider?'Check provider':'Missing models'};
  return {kind:'unknown',label:'Check setup'};
}

const videoName=ctx=>ctx?.route==='openjutsu'?'H3 Character Replacement · OpenJutsu':ctx?.route==='wan'?'Wan 2.2 character replacement':ctx?.route==='wan2'?'Wan Animate 2':
  ctx?.route==='wan21_relight'?'Wan 2.1 relight':ctx?.label || 'Selected video workflow';
function fallbackSetup(owner){
  const dl=owner.studio?.modelDownloads;
  if(owner.mode!=='video' || !dl)return nativeSetup(owner);
  return {id:'native:video:'+ [owner.studio.config?.workflow_mode || 'video',owner.studio.config?.engine,owner.studio.config?.opening_model,owner.studio.config?.edit_area].join(':'),native:true,nativeVideo:true,
    name:videoName(dl.context),download:dl};
}
function nativeSetup(owner){
  const {mode,studio,plate}=owner;
  const page = ({references:owner.referencesVideo,extend_length:owner.extendLength,
    switch_x:owner.switchX,video:studio,hdr:studio?.hdrTool})[mode] || owner[mode];
  if(!mode || mode==='home' || (mode==='image' && !owner.$('model').value)) return null;
  let open;
  const dl = mode==='image'?owner.imageModelSetup:page?.modelDownloads;
  if (mode==='paintout' && plate?.surface && !plate.inline)
    open=()=>plate.surface.openModelSetup();
  else if (mode==='watermark' && page?.openModelSetup)
    open=()=>page.openModelSetup();
  else if (dl?.panel){
    open=()=>{
      if (dl.inlineSetup && dl.quick && !dl.quick.hidden){
        dl.quick.scrollIntoView({block:'nearest'});
        dl.quick.querySelector('button:not([hidden])')?.focus();
        return;
      }
      dl.revealPanel?.();
      const panel=dl.panel;
      panel.hidden=false;
      for(let parent=panel;parent && parent!==owner.root;parent=parent.parentElement)
        if(parent.tagName==='DETAILS') parent.open=true;
      panel.scrollIntoView({block:'nearest'});
      panel.querySelector('summary')?.focus();
    };
  }
  const label = mode==='video' ? studio.config?.workflow_mode || mode : mode;
  return {native:true,id:'native:'+label,name:label.replaceAll('_',' ').replace(/^./,c=>c.toUpperCase()),
    state:'unverified',open,reason:open?'This selection uses its own model installer. Check its files and requirements there.':
      mode==='switch_x'?'SwitchX checks the selected workflow separately. Colab connection is optional.':
      'Check the requirements in this workspace. No automatic setup is available for this selection.'};
}

const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(2)+' GB' :
  bytes >= 1e6 ? (bytes / 1e6).toFixed(1)+' MB' : bytes.toLocaleString()+' B';
const element = (tag, text) => {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  return node;
};

export function mountStudioSetup(creative) {
  const {root} = creative;
  const request = (path, body) => creative.fetch('/zura/studio'+path, body);
  const entry = element('button','Setup');
  entry.type = 'button';
  entry.className = 'gs-quiet';
  entry.setAttribute('aria-haspopup','dialog');
  entry.setAttribute('aria-label','Setup');
  const chip=element('span');
  chip.id='zs-video-ready';chip.className='zs-video-ready';chip.hidden=true;entry.append(chip);
  entry.setAttribute('aria-describedby',chip.id);
  entry.hidden = true;
  root.querySelector('#gs-exit').before(entry);
  const dialog = element('dialog');
  dialog.className = 'zs-setup';
  dialog.setAttribute('aria-labelledby','zs-setup-title');
  dialog.innerHTML = '<header><h2 id="zs-setup-title"></h2><button type="button" class="gs-quiet" autofocus>Close</button></header><section><p role="status" aria-live="polite" aria-atomic="true"></p><progress aria-label="Setup progress"></progress><ul aria-label="Model files"></ul><div></div></section><footer></footer>';
  root.append(dialog);
  const [title, close, status, bar, list, note, actions] =
    dialog.querySelectorAll('h2, header button, p, progress, ul, section > div, footer');
  // Every workspace explains its actual execution path. Capture and export are
  // local actions, independent of sign-in, worker setup and paid submission.
  const routes=element('details'), summary=element('summary','Cloud rendering');
  const why=element('p'), privacy=element('p','Workflow JSON includes prompts, settings and media filenames. Review it before sharing. Media files are not bundled. A matching worker and inputs are required.');
  const download=element('button','Save workflow for Comfy Build'),result=element('p');
  routes.className='zs-cloud-route';routes.hidden=true;
  download.type='button';result.setAttribute('role','status');
  routes.append(summary,why,privacy,download,result);
  dialog.querySelector('section')?.append?.(routes);
  let scope;
  function updateRoutes(){
    if(!dialog.open)return;
    const chosen=studioRenderRoute(creative);
    routes.hidden=!chosen;
    if(!chosen)return;
    const canExport=chosen.label==='Local'&&!!creative.studio?.graph?.available && !creative.studio?.aeSession &&
      ['adapter','candidate'].includes(STUDIO_RENDER_ROUTES[chosen.id]?.deployment)&&
      !(creative.mode==='video'&&(creative.studio?.cloudViewport?.()||creative.studio?.config?.engine==='seedance'))&&
      !(creative.mode==='frames'&&(creative.frames?.creditMode||creative.frames?.sharedMode))&&
      !(creative.mode==='image'&&creative.sharedImage?.active)&&
      !(creative.mode==='director'&&creative.director?.creditMode);
    const next=[chosen.id,chosen.label,canExport].join('/');
    if(next!==scope){scope=next;routes.open=false;result.textContent='';download.disabled=false;}
    summary.textContent='Cloud rendering · '+chosen.label;
    why.textContent=chosen.detail;
    download.hidden=privacy.hidden=!canExport;
  }
  download.onclick=async()=>{
    if(download.hidden||download.disabled||busy())return;
    const selectedScope=scope,version=epoch;
    download.disabled=true;result.textContent='Preparing this workflow locally…';
    try{
      const [{prepareCloudWorkflow},{downloadCloudWorkflow}]=await Promise.all([import('./studio_graph_view.js'),import('./studio_cloud_build.js')]);
      if(!dialog.open||version!==epoch||scope!==selectedScope)return;
      const {graph,title}=await prepareCloudWorkflow(creative);
      if(!dialog.open||version!==epoch||scope!==selectedScope)return;
      const filename=downloadCloudWorkflow(root.ownerDocument,graph,title);
      result.textContent='Saved '+filename+'. No upload or render was requested.';
    }catch(e){
      if(dialog.open&&scope===selectedScope)result.textContent=e.message||'Cannot prepare this stage.';
    }finally{download.disabled=false;}
  };
  const route = () => {
    try { return selectSetup(creative) || fallbackSetup(creative); }
    catch { return fallbackSetup(creative); }
  };
  const selected = () => route()?.id;
  let model, epoch = 0, timer, login, connecting=false, mountedPanel, scanState;
  function showStatus(check) {
    if(chip.textContent!==check.label)chip.textContent=check.label;
    chip.dataset.state=check.kind;
  }
  function report(kind,label) {
    scanState={kind,label};
    showStatus(scanState);
  }
  function movePackages(spec){
    if (spec.credits || spec.provider || mountedPanel) return;
    // Use the downloader owned by the active editor, so a storage change
    // refreshes precisely the catalogue that produced the displayed plan.
    const panel=creative.mode==='image' && spec.packId ? creative.imageModelSetup?.panel :
      creative.mode==='video' ? creative.studio?.modelDownloads?.panel : null;
    if(!panel) return;
    const summary=panel.querySelector('summary'),body=panel.querySelector(':scope > .zc-tool-panel');
    mountedPanel={panel,parent:panel.parentNode,next:panel.nextSibling,summary,text:summary?.textContent,hidden:panel.hidden,
      popup:panel.classList.contains('zc-tool-popup'),body,style:body?.getAttribute('style')};
    panel.classList.remove('zc-tool-popup');body?.removeAttribute('style');
    panel.classList.add('zs-contained-packages');panel.hidden=false;panel.open=false;
    if(summary)summary.textContent='Model packages and folders';
    dialog.querySelector('section').append(panel);
    mountedPanel.downloads=creative.mode==='image'?creative.imageModelSetup:creative.studio?.modelDownloads;
    mountedPanel.downloads?.render?.();
  }
  function restorePackages(){
    if(!mountedPanel)return;
    const {panel,parent,next,summary,text,popup,body,style,hidden,downloads}=mountedPanel;mountedPanel=null;
    panel.hidden=hidden;
    panel.classList.toggle('zc-tool-popup',popup);
    if(body&&style!=null)body.setAttribute('style',style);
    panel.open=false;panel.classList.remove('zs-contained-packages');if(summary)summary.textContent=text;
    parent.insertBefore(panel,next?.parentNode===parent?next:null);
    downloads?.render?.();
  }
  function stop(){
    clearTimeout(timer);
    routes.open=false;scope=null;
    epoch++;
    const pending = login;
    login = null;
    connecting=false;
    if (pending) void request('/model-access',{action:'browser_cancel',id:pending.id}).catch(()=>{});
    note.replaceChildren();
    actions.replaceChildren();
    restorePackages();
    if (dialog.open){
      dialog.close();
      entry.focus({preventScroll:true});
      if (scanState?.kind!=='blocked') scanState=null;
      queueMicrotask(sync);
    }
  }
  const busy = () => !!(creative.job || creative.pendingSubmission || creative.submitting ||
    creative.uploading || creative.imageLayers?.busy || creative.studio?.busy ||
    creative.studio?.project?.phase === 'working' || currentBusy(creative));
  function sync(){
    creative.partner?.sync();
    const spec = route(), next = spec?.id;
    if (model !== next || (dialog.open && busy())) stop();
    if (model !== next) scanState=null;
    model = next;
    entry.hidden = !model;
    entry.disabled = busy();
    entry.title = entry.disabled ? 'Wait for the current job to finish' :
      spec?.deployment?'Check the full timeline and deployment connection':
      spec?.credits?'Check your Comfy sign-in and shot settings':
      spec?.provider?'Check the image connection':'Check model files and required nodes';
    const video=creative.mode==='video' && !entry.hidden && !!creative.studio?.modelDownloads;
    root.toggleAttribute('data-zs-video',video);
    chip.hidden=entry.hidden;
    updateRoutes();
    if(model)showStatus(scanState || setupStatus(spec,video?creative.studio.modelDownloads.context:null));
    root.toggleAttribute('data-zs-setup',!entry.hidden && !model.startsWith('native:'));
    root.toggleAttribute('data-zs-manual',!!model?.startsWith('paintout_'));
  }
  close.onclick = stop;
  dialog.oncancel = event => { event.preventDefault(); stop(); };
  dialog.addEventListener('keydown', event => {
    if(event.key==='Escape'){event.preventDefault();event.stopPropagation();stop();}
  },true);
  dialog.addEventListener('keydown', event => event.stopPropagation());
  function view(text, detail='', loading=false) {
    status.textContent = text;
    dialog.querySelector('section').scrollTop=0;
    note.replaceChildren(detail);
    bar.hidden = !loading;
    bar.removeAttribute('value');
    actions.replaceChildren();
  }
  function action(text, handler, primary=true){
    const button = element('button',text);
    button.type = 'button';
    button.className = primary ? 'gs-primary' : 'gs-quiet';
    button.onclick = () => {
      if (busy()) return stop();
      if (!button.isConnected || !dialog.open || selected() !== model) return;
      close.focus({preventScroll:true});
      void handler();
    };
    actions.append(button);
  }
  function link(text, href){
    const target = new URL(href);
    if (target.origin !== 'https://huggingface.co' || target.username || target.password) throw Error();
    const anchor = element('a',text);
    anchor.href = target.href;
    anchor.target = '_blank';
    anchor.rel = 'noopener noreferrer';
    note.append(anchor);
  }
  // Use only the shipped ownership map. A backend-supplied name never
  // becomes a download URL or an instruction to install an unknown pack.
  function showNodeGuidance(nodes){
    const unresolved=new Set(nodes);
    const packs=new Map();
    for(const pack of NODE_PACKS){
      const ids=pack.name==='ComfyUI-KJNodes'?[...pack.nodes,'GetImageSizeAndCount']:
        pack.name==='ComfyUI-VideoHelperSuite'?[...pack.nodes,'VHS_VideoInfo','VHS_VideoCombine','VHS_LoadVideoFFmpegPath']:pack.nodes;
      const missing=ids.filter(id=>unresolved.delete(id));
      if(!missing.length)continue;
      const row=packs.get(pack.name)||{pack,missing:[]};
      row.missing.push(...missing);packs.set(pack.name,row);
    }
    for(const {pack,missing} of packs.values()){
      const row=element('div');
      const builtIn=pack.name==='ComfyUI';
      const name=({'WhatDreamsCost Director':'WhatDreamsCost-ComfyUI','MiniMax H3 Director':'ComfyUI-MiniMaxH3-Director',
        'Smart Image Crop and Stitch':'ComfyUI-Smart-Image-Crop-and-Stitch','ComfyUI Execution Inversion':'ComfyUI-Execution-Inversion',
        'ComfyUI Essentials':'ComfyUI_essentials'})[pack.name]||pack.name;
      const source=pack.registry||pack.url;
      if(!builtIn&&/^https:\/\/(?:github\.com|registry\.comfy\.org)\//.test(source)){
        const link=element('a',name);
        link.href=source;link.target='_blank';link.rel='noopener noreferrer';
        row.append(link);
      }else row.append(element('span',builtIn?'Update ComfyUI (built in)':name));
      const detail=element('div');
      detail.append(element('small','Missing nodes: '+missing.join(', ')));
      row.append(detail);
      note.append(row);
    }
    if(unresolved.size)note.append(element('div','Unknown extension. Check the startup log for '+[...unresolved].join(', ')+'.'));
  }
  function retry(text, detail=''){
    view(text,detail);
    action('Check again',scan);
  }
  function verified(detail,label='Ready to start'){
    report('ready',label);
    view(label,detail);
    action('Done',stop);
  }
  async function signIn(spec,commands){
    // A modal Setup would make the native ComfyUI account dialog inert.
    // Leave the editor and draft mounted while ComfyUI owns the interaction.
    stop();
    const revision=epoch;
    scanState=null;
    try {
      await commands.execute('Comfy.User.OpenSignInDialog');
      if (revision!==epoch || !root.isConnected || selected()!==spec.id || busy()) return;
      await spec.refresh?.();
      if (revision!==epoch || !root.isConnected || selected()!==spec.id) return;
      sync();
      entry.focus({preventScroll:true});
    } catch {
      if (revision!==epoch || !root.isConnected || selected()!==spec.id || busy()) return;
      dialog.showModal();
      retry('Sign-in unavailable','Sign in from the account menu in ComfyUI, then return to Studio and check again.');
    }
  }
  async function handoff(route){
    stop();
    try{
      await route.open();
      root.querySelector('.zps-models[open] [data-model-package]')?.focus();
    }catch{creative.message?.('Could not open model setup. Check the active workspace.');}
  }
  async function scanVideo(spec,token){
    try{
      await spec.download.onInstalled?.();
      if(token!==epoch)return;
      scanState=null;
      sync();
      if (token!==epoch) return;
      const context=spec.download.context,current=videoSetupState(context);
      title.textContent='Setup · '+videoName(context);
      if(current.kind==='ready') view('Ready to start',current.fileCount+' model files found. Required nodes are loaded.');
      else if(current.kind==='blocked'){
        view(current.label,current.missingFiles.length===0 && current.fileCount?'All '+current.fileCount+' required model files found. No model download needed.':'');
        if(current.missingNodes.length){
          if(context.route==='openjutsu' && NODE_PACKS.find(pack=>pack.name==='H3 character swap runtime')?.nodes.some(id=>current.missingNodes.includes(id)))
            note.append(element('div','The OpenJutsu H3 Character Swap extension is not fully loaded in this ComfyUI session.'));
          note.append(element('div','Not loaded in this ComfyUI session: '+current.missingNodes.join(', ')));
          showNodeGuidance(current.missingNodes);
          note.append(element('div','A pack can be installed but not loaded. Check which ComfyUI session you opened before reinstalling.'));
        }
        for(const f of current.missingFiles) list.append(element('li',f.filename || f.path || 'Unknown model file'));
      }else view('Setup not verified','ComfyUI didn’t confirm that this selection is ready. Check the current workflow or try again.');
      action('Check again',scan,false);
    }catch{if(token===epoch){report('blocked','Check connection');retry('Couldn’t check setup.','Check that this ComfyUI session is connected.');}}
  }
  async function scan(attempt=0){
    clearTimeout(timer);
    const token = ++epoch;
    const spec = route();
    if (!spec || spec.id !== model) return stop();
    const id = spec.packId;
    list.replaceChildren();
    dialog.querySelector('section').scrollTop=0;
    report('unknown','Checking…');
    if (spec.deployment) view('Checking the deployment connection…','No media is uploaded during this check.',true);
    else if (spec.credits || spec.provider) view('Checking connection…','',true);
    else {
      view('Checking setup…','Checking model files and required nodes in this ComfyUI session.',true);
      // Hashing a large model can take some time. Show the last known node
      // blockers immediately, then replace them with fresh results below.
      const previous=spec.missingNodes?.filter(name=>!/[.](safetensors|onnx|pt|pth|ckpt|bin)$/i.test(name));
      if(previous?.length){
        note.append(element('div','Missing on the last check'));
        showNodeGuidance(previous);
      }
    }
    if(spec.nativeVideo)return scanVideo(spec,token);
    try {
      if (!id){
        await spec.refresh?.();
        if (token!==epoch) return;
        const current=route();
        if (current?.id!==model || busy()) return stop();
        if (current.packId) return scan();
        scanState=null;
        const check=setupStatus(current);
        showStatus(check);
        const commands=creative.studio?.graph?.app?.extensionManager?.command;
        const nativeSignIn=current.credits && current.signIn && typeof commands?.execute==='function';
        view(check.label,nativeSignIn?'Use your Comfy account. Studio keeps your draft open and checks the connection when you return.':current.reason);
        if (check.kind==='ready') action('Done',stop);
        else if (current.refresh) action('Check again',scan,!current.open && !nativeSignIn);
        if (nativeSignIn) action('Sign in to Comfy',()=>signIn(current,commands));
        if (current.open) action(current.native ? 'Open model setup' : current.action === 'browser' ? 'Go to sign-in' : 'Open settings',()=>handoff(current));
        return;
      }
      const [plan] = await Promise.all([request('/setup-plan/'+id), spec.refresh?.()]);
      if (token !== epoch) return;
      if (plan.id === id && plan.state === 'checking'){
        if(attempt>=3){
          report('unknown','Check again');
          return retry('Another model check is still running','Try again when it finishes. No download has started.');
        }
        view('Waiting for another model check…','Studio will check again automatically. No download has started.',true);
        timer=setTimeout(()=>{
          if(token===epoch&&dialog.open&&selected()===model&&!busy())void scan(attempt+1);
        },2000*(attempt+1));
        return;
      }
      if (plan.id !== id || !Array.isArray(plan.files) || !plan.files.length) throw Error();
      const current = route();
      if (current?.id !== model || current.packId !== id || busy()) return stop();
      if (id === 'audio_stems') creative.audio?.applySetupPlan?.(plan);
      if (plan.state==='missing') report('blocked','Missing models');
      else if (plan.state==='unverified') report('blocked','Check files');
      else report('blocked','Check setup');
      const missing = plan.files.filter(f => f.state === 'missing');
      for(const f of plan.files){
        const row = element('li');
        const name = element('div',f.filename);
        name.append(element('small',f.state === 'unverified' ? f.reason : f.destination?.replace(/[\\/][^\\/]+$/, '') || 'models/'+f.folder));
        const label = element('span',({ready:'Verified',missing:'Missing'})[f.state] || 'Check file');
        label.dataset.state = f.state;
        const bytes = element('span',size(f.size_bytes));
        bytes.title = f.size_bytes.toLocaleString()+' bytes';
        row.append(name,bytes,label);
        list.append(row);
      }
      if (current.manual){
        if (plan.state === 'ready' && plan.files.every(f=>f.state === 'ready') && current.state === 'ready'){
          verified('Remove files and nodes verified.');
        }else{
          view('Check Remove setup',current.reason || 'Use the Remove installer for this selection.');
          action('Check again',scan,false);
          action('Open Remove installer',()=>handoff(current));
        }
        return;
      }
      const includesPack = key => current.packIds?.length && id !== 'h3_camera_still'
        ? current.packIds.includes(key) : allowedPack(id,key);
      if (plan.active?.id){
        const ids = plan.active.model_ids || [plan.active.model_id];
        if (!ids.includes(id) && !ids.some(includesPack)) return retry('Another model is downloading.','Let it finish, then check again.');
        return poll(plan.active.id,token);
      }
      if (id === 'audio_stems') {
        if (plan.state === 'ready' && plan.files.length === 1 && plan.files[0].state === 'ready'){
          verified('Gabox FV4 and the audio runtime are available.');
        } else {
          retry('Check audio setup', plan.reason);
          if (missing.length && plan.manual && plan.source === fv4) link('Review checkpoint and terms',fv4);
        }
        return;
      }
      if (current.state === 'unverified' && !current.serverOnly) return retry('Check setup',current.reason);
      const expected = current.expected;
      if ((expected && (expected.length !== plan.files.length ||
          !expected.every(name=>plan.files.some(f=>f.filename === name)))) ||
          !plan.files.every(f => Number.isSafeInteger(f.size_bytes) && f.size_bytes > 0 && typeof f.gated === 'boolean')) throw Error();
      const nodes = [...new Set([...(current.missingNodes||[]),...(plan.missing_nodes||[])])].filter(x => !plan.files.some(f=>f.filename === x));
      if (nodes.length) {
        report('blocked','Nodes not loaded');
        retry('Required nodes are not loaded', 'In ComfyUI Manager, search for the extensions below. If already installed, check which ComfyUI session is running and whether each extension loaded at startup. Restart after changes and check again.');
        showNodeGuidance(nodes);
        return;
      }
      if (plan.state === 'unverified') return retry('Check the files below.',plan.reason || 'Existing files won’t be replaced. Correct their location or version before continuing.');
      if (plan.state === 'ready' && plan.files.every(f=>f.state === 'ready')){
        if (!current.serverOnly && current.state !== 'ready') return retry('Files verified, but setup is incomplete.',current.reason || 'Check your model folders and restart ComfyUI.');
        verified(plan.scope || 'All required files and nodes are available.',
          id === 'wan21_relight' ? 'Animation models ready' : 'Ready to start');
        return;
      }
      const install = plan.install;
      const keys = new Set(install?.file_keys);
      const bytes = missing.reduce((sum,f)=>sum+f.size_bytes,0);
      if (plan.state !== 'missing' || !bytes || bytes !== plan.remaining_bytes ||
          !Array.isArray(install?.model_ids) || !install.model_ids.length || !install.model_ids.every(includesPack) ||
          keys.size !== missing.length || !missing.every(f=>f.key && keys.has(f.key)) ||
          plan.files.some(f=>!['ready','missing'].includes(f.state))) throw Error();
      const gated = missing.filter(f=>f.gated);
      const approve = () => {
        view('Download '+missing.length+' missing file'+(missing.length===1?'':'s')+'?','Only missing files will be added to your ComfyUI model folders.');
        action('Check again',scan,false);
        action('Download '+size(bytes),async()=>{
          view('Starting download…','',true);
          try{
            const job = await request('/model-downloads',{model_ids:install.model_ids,file_keys:[...keys]});
            if (token !== epoch) return;
            if (!job.id) throw Error();
            void poll(job.id,token);
          }catch{ if (token === epoch) retry('Download not confirmed.','Check for an existing download before retrying.'); }
        });
      };
      if (!gated.length) return approve();
      view(missing.length+' missing · '+size(bytes),'Check access with Hugging Face before downloading. Nothing downloads until you confirm.');
      action('Check again',scan,false);
      action('Check access',()=>access(gated,approve,token));
    } catch {
      if (token === epoch){
        report('blocked','Check connection');
        if(spec.deployment)return retry('Couldn’t check the deployment.','Check the local ComfyUI connection and the deployment settings on the server.');
        if (spec.credits || spec.provider)
          return retry('Couldn’t check the connection.','Check your sign-in and connection to ComfyUI, then try again.');
        retry('Couldn’t verify setup.','Check that ComfyUI is running with the matching Zura Nodes version.');
        if (spec.manual && spec.open) action('Open Remove installer',()=>handoff(spec));
      }
    }
  }
  async function access(files, approve, token){
    view('Checking Hugging Face access…','',true);
    try{
      const result = await request('/model-access',{action:'check_files',files:files.map(({repo,revision,remote_path})=>({repo,revision,remote_path}))});
      if (token !== epoch) return;
      if (result.allowed === true) return approve();
      if (!result.auth_required) throw Error();
      if (result.access_reason === 'connect'){
        const state = await request('/model-access');
        if (token !== epoch) return;
        if (!state.browser_signin_available) return retry('Browser sign-in unavailable.','Restart ComfyUI and check again.');
        view('Sign in to Hugging Face','Connect for this session. Model terms are reviewed separately on Hugging Face.');
        return action('Start sign-in',()=>connect(()=>access(files,approve,token),token));
      }
      view('Access not yet verified','Review the terms with the same Hugging Face account. If the publisher requires approval, check again after it’s granted.');
      for (const repo of new Set(files.map(f=>f.repo))) {
        if (result.access_repos?.length && !result.access_repos.includes(repo)) continue;
        link('Review terms · '+repo,'https://huggingface.co/'+repo);
      }
      action('Check access again',()=>access(files,approve,token));
    } catch {
      if (token === epoch) retry('Couldn’t check access.','Check your connection to Hugging Face.');
    }
  }
  async function connect(resume, token){
    connecting=true;
    view('Preparing sign-in…','',true);
    try{
      const session = await request('/model-access',{action:'browser_start',remember:false});
      if (token !== epoch) return void request('/model-access',{action:'browser_cancel',id:session.id}).catch(()=>{});
      login = session;
      view('Enter this code on Hugging Face','Keep Setup open while you sign in.');
      note.append(element('strong',session.code));
      link('Open Hugging Face',session.url);
      action('Cancel sign-in',stop,false);
      const check = async()=>{
        try{
          const state = await request('/model-access',{action:'browser_poll',id:session.id});
          if (token !== epoch) return;
          if (state.phase === 'connected'){login=null; return resume();}
          if (state.phase !== 'waiting') throw Error();
          timer=setTimeout(check,Math.max(5,state.interval || 5)*1000);
        } catch {
          if (token === epoch){login=null;retry('Sign-in timed out or was interrupted.');}
        }
      };
      timer=setTimeout(check,Math.max(5,session.interval || 5)*1000);
    }catch{ if (token === epoch) retry("Couldn't start browser sign-in."); }
    finally{if(token===epoch)connecting=false;}
  }
  async function poll(job,token){
    const path = '/model-downloads/'+encodeURIComponent(job);
    view('Downloading…','Closing Setup won’t stop the download.',true);
    action('Cancel download',async()=>{
      try{await request(path+'/cancel',{});}
      catch{if (token===epoch && !bar.hidden) note.textContent='Cancellation not confirmed. Check progress.';}
    },false);
    const tick = async()=>{
      try{
        const state = await request(path);
        if (token !== epoch) return;
        if (state.phase === 'done') return scan();
        if (state.phase === 'cancelled') return retry('Download cancelled.');
        if (state.phase === 'failed') return retry('Download failed.',state.auth_required?'Check Hugging Face access again.':'Check disk space and connection, then recheck the remaining files.');
        const pct = state.total_bytes ? Math.min(100,Math.floor(100*state.done_bytes/state.total_bytes)) : null;
        if (Number.isFinite(pct)){bar.max=100;bar.value=pct;}
        status.textContent = (state.current_file || 'Downloading')+(pct==null?'':' · '+pct+'%');
        timer=setTimeout(tick,1000);
      }catch{if(token===epoch) retry('Lost connection.','Check again to reconnect to the existing download.');}
    };
    await tick();
  }
  entry.onclick = () => {
    sync();
    if (entry.disabled || entry.hidden || dialog.open) return;
    const spec=route();
    title.textContent = 'Setup · '+spec.name;
    dialog.showModal();
    updateRoutes();
    movePackages(spec);
    void scan();
  };
  dialog.addEventListener('zura-model-folders-saved',event=>{
    if(dialog.open && !login && !connecting && mountedPanel?.panel.contains(event.target) && !busy()) void scan();
  });
  root.addEventListener('change',()=>{if(!dialog.open)scanState=null;queueMicrotask(sync);});
  root.addEventListener('click',()=>{if (!dialog.open) queueMicrotask(sync);});
  sync();
  // A signed-out render action opens the same account flow as the Setup panel.
  async function signInToComfy(){
    const spec=route(),commands=creative.studio?.graph?.app?.extensionManager?.command;
    if(busy()||!spec?.credits)return;
    if(!spec.signIn||typeof commands?.execute!=='function')return entry.onclick();
    return signIn(spec,commands);
  }
  return {sync,stop,signInToComfy,open:()=>entry.onclick()};
}
