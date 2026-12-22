import {recoverCloudVideo} from './studio_h3_cloud.js';

/** Viewport uses Comfy Router. Asking for a price already transfers the references. */
export const LTX_LAYOUT_MODEL='ltx/ltx-video-layout-to-render';
export const isLtxLayout=c=>c?.workflow_mode==='viewport'&&c.engine==='local';

export function layoutGuideCount(source,c){
  const fps=source?.fps||24,first=c.length_mode==='original'?0:Math.round((c.start||0)*fps);
  const available=Math.round(source?.duration*fps)-first;
  const count=c.length_mode==='original'?available:Math.min(available,Math.round(c.duration*fps));
  return Math.round(count*24/fps);
}

export function layoutBlocker(studio,c){
  const source=studio.source;
  if(!source||source.asset_kind!=='video')return 'Add your viewport video first.';
  if(studio.viewportFootage||c.viewport_footage_id)return 'Use Local for original footage, or remove it and add a finished first frame.';
  if(studio.references?.length)return 'Remove extra references or use Local. LTX Cloud uses a finished first frame.';
  if(!studio.readyAsset||studio.lookMode!=='ready')return 'Add a finished first frame to guide the look.';
  if(c.finished_frame_position==='last'||c.finished_frame_position==='frame'&&c.finished_frame_number!==1)
    return 'Set your finished image to the first frame, or choose Local.';
  if(c.ltx_output&&c.ltx_output!=='sdr'||source.native_hdr_video||studio.readyAsset.native_hdr)
    return 'Use Local for HDR or choose SDR media and output.';
  if(c.ae_frame_contract||c.viewport_character_pose||c.viewport_pose_video||c.custom_loras?.length||
      c.audio_id||studio.audio||c.lip_sync||c.mask_video)
    return 'Use Local for frame matching, pose controls, audio overrides, masks or LoRAs.';
  if(![1280,1920].includes(c.resolution))return 'Choose 720p or 1080p for LTX Cloud.';
  const {width:w,height:h}=source;
  if(!w||!h)return 'Reimport the viewport video to check its dimensions.';
  if(2*Math.round(Math.min(w,h)*c.resolution/Math.max(w,h)/2)<512)
    return 'LTX Cloud needs a short side of at least 512 pixels. Choose 1080p or use Local.';
  const frames=layoutGuideCount(source,c);
  if(!Number.isInteger(frames)||frames<2||frames>360)return 'Choose 2 to 360 frames at 24 fps, up to 15 seconds.';
  if((c.viewport_keyframes||[]).length>3)return 'Choose up to three additional finished frames or use Local.';
  if(c.prompt?.trim().length>5000)return 'Shorten the prompt to 5,000 characters or fewer.';
  return studio.viewportKeyframeError?.(c.viewport_keyframes,c)||'';
}

export function viewportBlocker(studio,c=studio.config){
  if(isLtxLayout(c))return layoutBlocker(studio,c);
  const still=studio.viewportStillAsset();
  if(!still && c.h3_viewport_guide!=='reference')
    return 'Choose Flexible camera under Guide or use Local for clay and depth.';
  if(c.custom_loras?.length)return 'Remove local LoRAs or switch to Local.';
  if(c.delivery_mode==='enhanced1080')return 'Choose a native size or use Local for 1080p enhancement.';
  if(studio.lookMode==='ready')return 'Use Local for a locked frame.';
  if([c,studio.config].some(v=>v.ae_frame_contract||v.viewport_keyframes?.length||v.viewport_character_pose||v.viewport_pose_video))
    return 'Use Local for frame matching, keyframes or pose controls.';
  if(!Number.isSafeInteger(c.seed)||c.seed<0||c.seed>=2**32)
    return 'Choose a seed between 0 and 4294967295 for Comfy Credits.';
  if(!studio.source&&!still)return 'Add a viewport image or video.';
  if(!studio.hasLook())return 'Add an appearance image or original footage.';
  const count=studio.references.length+(still&&!studio.references.some(ref=>ref===still||still.id&&ref.id===still.id)?1:0);
  if(count>9)return 'Use up to nine images including the viewport image.';
  // Mirror Router's image preparation limits before asking to send references.
  for(const image of still?[still,...studio.references]:studio.references){
    const w=Number(image.width),h=Number(image.height);
    if(!(w>0&&h>0))continue; // Older assets are verified by the backend.
    if(w*h>64_000_000)return 'Choose reference images up to 64 megapixels.';
    if(w/h<.4||w/h>2.5)return 'Choose an image aspect ratio between 2:5 and 5:2, or use Local.';
    if(Math.min(w,h)<256)return 'Choose images at least 256 pixels on each side.';
  }
  const seconds=Number(!still&&c.length_mode==='original'?studio.source.duration:c.duration);
  if(!(seconds>0 && seconds<=15))return 'Choose up to 15 seconds or use Local for a longer shot.';
  if(!still && seconds<1.8)return 'Use at least 1.8 seconds of viewport video or switch to Local.';
  if(!still && seconds+Number(c.start||0)>Number(studio.source.duration)+1e-6)
    return 'Shorten the selection to fit the viewport video.';
  if(studio.viewportFootage){
    const footage=Math.min(seconds,Number(studio.viewportFootage.duration));
    if(!(footage>=1.8))return 'Use at least 1.8 seconds of original footage or remove it.';
    if(!still && seconds+footage>15)return 'Shorten the two videos to 15 seconds in total or use Local.';
  }
  const audio=c.viewport_audio==='auto'?studio.viewportAudioMode():c.viewport_audio;
  const track={reference:studio.audio,viewport:studio.source,footage:studio.viewportFootage}[audio];
  const offset=audio==='reference'?Number(c.audio_start||0):audio==='viewport'?Number(c.start||0):0;
  const outputSeconds=still?Math.ceil(seconds*24-1e-6)/24:Math.round(seconds*(studio.source.fps||24))/(studio.source.fps||24);
  if(track?.duration && track.duration-offset<outputSeconds-.001)
    return 'The soundtrack is shorter than the shot. Choose a longer track or Generate audio.';
  if(audio==='reference'&&!studio.audio)return 'Add a soundtrack or choose Generate audio.';
  if(audio==='viewport'&&!studio.source?.has_audio)return 'Choose a soundtrack. This viewport has no audio.';
  if(audio==='footage'&&!studio.viewportFootage?.has_audio)return 'Choose a soundtrack. The original footage has no audio.';
  return '';
}

function review(doc,title,description,note,action,layout=false){
  const dialog=doc.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label',title);
  const add=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  add('strong',layout?'LTX Layout to Render · Comfy Credits':'MiniMax H3 · Comfy Credits');
  add('h2',title);
  add('p',description);
  add('small',note);
  const row=add('div','');
  for(const [label,value] of [['Cancel','cancel'],[action,'continue']]){
    const button=doc.createElement('button');
    button.type='button';button.textContent=label;
    button.onclick=()=>dialog.close(value);
    row.append(button);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='continue');},{once:true});
    (doc.getElementById?.('genj-studio')||doc.body).append(dialog);dialog.showModal();
  });
}

export function confirmViewportQuote(studio){
  if(isLtxLayout(studio.config)){
    const extra=studio.config.viewport_keyframes?.length||0;
    return review(studio.container.ownerDocument,'Send the layout for pricing?',
      'Comfy Router will receive your selected viewport clip at 24 fps, your prompt and your finished first frame'+
      (extra?' and '+extra+' additional still'+(extra===1?'':'s'):'')+'. The first image may be centre-cropped to fit.',
      'Guide numbers use the 24 fps model timeline. Studio restores the source frame rate and sound locally. You approve the render separately. The final charge can vary.',
      'Send and check price',true);
  }
  const still=!!studio.viewportStillAsset();
  const media=[still?'viewport image':'selected viewport clip'];
  if(studio.references.some(ref=>ref!==studio.viewportStillAsset()))media.push('appearance images');
  if(studio.viewportFootage)media.push('original footage');
  const localAudio=['reference','footage','viewport'].includes(studio.viewportAudioMode?.()??studio.config?.viewport_audio);
  const audio=localAudio?' Your selected soundtrack stays on this computer and is added after rendering.':'';
  return review(studio.container.ownerDocument,'Send references for a price?',
    'Comfy Router will receive your prompt and '+media.join(', ')+' to estimate the price.'+audio,
    'You approve the render separately. Camera motion may vary. Shots under 4 seconds are billed for 4 seconds and trimmed to length.',
    'Send and check price');
}

// Store only the quote ID. Never persist credentials, media or prompts.
const receiptKey=id=>'zura-h3-viewport-pending:'+id;
export function pendingViewport(studio,id=studio.project?.id){
  return id&&studio.storage.getItem(receiptKey(id));
}
function clearReceipt(studio,id,receipt){
  if(pendingViewport(studio,id)===receipt)studio.storage.removeItem(receiptKey(id));
}

function matches(project,id,receipt){
  return project?.id===id && project.actions?.some(a=>a.cloud&&a.id===receipt);
}

export async function submitViewport(studio,runCloud,current){
  const {id,updated}=studio.project;
  const sameShot=()=>current()&&studio.project?.id===id&&studio.project.updated===updated;
  if(pendingViewport(studio,id))throw Error('Check the previous request before submitting another shot.');
  try{
    if(studio.storage!==globalThis.localStorage)throw Error();
  }catch{throw Error('Allow browser storage in the main Studio window to track a paid render.');}
  if(!await confirmViewportQuote(studio)||!current())return;
  if(!sameShot())throw Error('The shot changed. Review your references again before sending.');
  let receipt;
  const result=await runCloud(studio.api,{mode:isLtxLayout(studio.config)?'ltx_viewport':'viewport',project:id,updated},sameShot,quote=>{
    if(!sameShot()||!quote||pendingViewport(studio,id))throw Error('The shot changed. Check the existing request.');
    try{
      studio.storage.setItem(receiptKey(id),quote);
      if(pendingViewport(studio,id)!==quote)throw Error();
      receipt=quote;
    }catch{throw Error('Allow browser storage to track this paid render. Nothing was submitted.');}
    studio.render();
  });
  if(!receipt||!current())return;
  if(!matches(result,id,receipt))throw Error('Check the previous request before submitting another shot.');
  studio.project=result;
  clearReceipt(studio,id,receipt);
}

// A paid job can outlive its download. Recovery never changes the project
// configuration, uploads references, asks for a quote or submits another job.
export async function recoverViewportVideo(studio,current){
  const receipt=studio.viewportRecovery();
  if(!receipt||pendingViewport(studio))return;
  const {id,updated}=studio.project;
  const sameShot=()=>current()&&studio.project?.id===id&&studio.project.updated===updated&&
    studio.viewportRecovery()?.id===receipt.id;
  let project;
  try{
    project=await recoverCloudVideo(studio.api,receipt.id,id,updated,sameShot);
  }catch(error){
    if(!sameShot())return;
    if(error.status===401||error.status===403)studio.viewportSession='signed-out';
    // A lost reply can leave the existing download running. Only read the
    // project here. Do not repeat even the recovery request automatically.
    if(!error.status||error.status>=500){
      try{project=await studio.request('/projects/'+encodeURIComponent(id));}catch{}
      if(!project||project.phase==='error')
        throw Error('Could not confirm the download. Check Comfy or try Recover video again. No new render was sent.');
    }else throw error;
  }
  if(!sameShot())return;
  const last=project?.actions?.at(-1);
  if(project?.id!==id||!last?.cloud||last.id!==receipt.id||!['working','done'].includes(project.phase))
    throw Error('The saved shot changed. Reopen it before recovering the video.');
  studio.project=project;
  studio.message('');
}

// Re-read the saved shot instead of replaying a POST after a dropped reply.
export async function recoverViewport(studio,current,manual=false){
  const id=studio.project?.id,receipt=pendingViewport(studio,id);
  if(!receipt)return;
  const project=await studio.request('/projects/'+encodeURIComponent(id));
  if(!current()||pendingViewport(studio,id)!==receipt)return;
  if(matches(project,id,receipt)){
    studio.project=project;
    clearReceipt(studio,id,receipt);
    return;
  }
  if(!manual)return;
  const clear=await review(studio.container.ownerDocument,'Check Comfy usage first',
    'Studio could not confirm request '+receipt+'. Check your Comfy account before starting another render.',
    'Clearing this notice will not cancel a running render. A second request could charge you again.',
    'I checked usage',isLtxLayout(studio.config));
  if(clear&&current())clearReceipt(studio,id,receipt);
}
