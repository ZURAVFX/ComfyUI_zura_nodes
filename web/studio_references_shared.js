import {bindSharedFrames,bindSharedTracking,isSharedFrameJob,sharedFrameHostOK} from './studio_frames_shared.js';
import {buildReferenceVideoGraph,validateReferenceVideoConfig,referenceAudioSources} from './reference_video_recipes.js';

export const referenceTarget=`<div class="zh3-target" id="zr-target" role="group" aria-label="Render location" hidden>
  <button type="button" id="zr-local" aria-pressed="true">Local</button>
  <button type="button" id="zr-shared" aria-pressed="false">Shared Cloud</button>
</div>`;

export function sharedReferencePlan(config){
  if(config.custom_loras?.length)throw Error('Use Local for custom LoRAs or remove them before reviewing.');
  if(config.engine!=='h3'||config.fps!=null&&config.fps!==24||config.ae_frame_contract)
    throw Error('Shared references use MiniMax H3 at 24 fps. Use Local for After Effects frame ranges.');
  const c=validateReferenceVideoConfig(config,{shared:true});
  const graph=buildReferenceVideoGraph(config,undefined,{shared:true});
  const sounds=referenceAudioSources(c),driver=sounds.find(source=>source.key===c.audioDriver);
  const details=[],name=asset=>asset.name||asset.file.split('/').at(-1);
  c.images.forEach((asset,i)=>details.push('Picture '+(i+1)+(c.firstFrame===asset.file?' · First frame':'')+' · '+name(asset)));
  c.videos.forEach((asset,i)=>details.push('Video '+(i+1)+' · '+name(asset)+' · From '+asset.start+'s for up to '+asset.duration+'s'+
    (asset.audioFile?' · With '+name({file:asset.audioFile}):' · No soundtrack')));
  for(const source of sounds){
    if(source.standaloneAudioIndex!==undefined)
      details.push(source.tag+' · '+name(source)+' · Up to '+c.audios[source.standaloneAudioIndex].duration+'s of context');
  }
  if(driver)details.push('Follow '+driver.tag+' · Upload a separate vocal from '+driver.start+'s for the output duration. Short vocals end in silence.');
  const mediaCount=c.images.length+c.videos.length+sounds.length+Number(!!driver);
  return {graph,details,modelLabel:'MiniMax H3 Ref2VA'+(c.speedup==='turbo'?' · Turbo adapter':''),
    summary:[(c.outputWidth||c.width)+' × '+(c.outputHeight||c.height),c.frames+' frames at 24 fps',
      c.steps+' steps',driver?'Original vocal':'Generated audio'].join(' · '),
    mediaCount,mediaLabel:mediaCount===1?'prepared reference file':'prepared reference files',mediaNote:'Pictures are sent in full. Motion and sound clips are trimmed on this computer.'};
}

export function bindSharedReferences(ui,key){
  bindSharedFrames(ui,{key,plan:sharedReferencePlan,label:'Reference to video'});
  ui.sharedAdmissionCurrent=()=>!ui.page.hidden;
  if(ui.sharedMode)ui.$('cloud-profile').value=ui.job.config.speedup;
  ui.$('cloud-profile').onchange=()=>ui.render();
  ui.$('local').onclick=()=>{
    if(ui.busy()||ui.reviewing||!ui.sharedMode)return;
    ui.sharedCheck=null;ui.sharedMode=false;ui.message('');ui.render();
    if(!ui.availability)void ui.loadModels();
  };
  bindSharedTracking(ui);
}

export function renderSharedReferences(ui,c,busy){
  const shared=ui.sharedMode;
  ui.$('target').hidden=!shared&&!sharedFrameHostOK(ui);
  for(const id of ['local','shared']){
    ui.$(id).disabled=busy||!!ui.reviewing;
    ui.$(id).setAttribute('aria-pressed',String((id==='shared')===shared));
  }
  ui.$('recover').hidden=!isSharedFrameJob(ui.job)||!ui.job.canRecover;
  ui.$('receipt').hidden=!ui.receiptMissing;
  for(const id of ['model','steps'])ui.$(id).closest('label').hidden=shared;
  ui.$('cloud-profile').closest('label').hidden=!shared;
  ui.$('refresh').hidden=shared;
  ui.$('model-downloads').hidden=shared||ui.availability?.ready!==false;
  ui.loras.root.hidden=shared&&!c.custom_loras?.length;
  ui.$('prompt').required=!shared;
  if(shared){
    const status=ui.sharedStatus(),retry=ui.sharedConnection?.configured===false;
    ui.$('generate').textContent=busy?'Processing…':ui.reviewing?'Checking references…':retry?'Recheck cloud':'Review render';
    ui.$('generate').disabled=busy||!!ui.reviewing||(!retry&&status.state!=='ready');
    ui.$('setup').textContent=ui.$('note').textContent=status.reason;
    if(isSharedFrameJob(ui.job)){
      ui.$('cancel').textContent=ui.job.remoteRunning?'Open Cloud queue':'Cancel run';
      ui.$('cancel').disabled=ui.submitting||!!ui.job.canRecover||!!ui.job.cancelPending;
    }
  }
  ui.owner.sharedSetup?.sync();
}
