// Local-only MAGI-2. This intentionally shares no code with the paid API recipe.
export const MAGI_LOCAL='magi2_local';
export const magiNotice='8 fixed steps · Refiner · 1080p · 25 fps · Silent. Commercial use requires a written Sand AI licence.';
export const magiSetup='Choose Install beside MAGI-2 · Local. Commercial use requires a written Sand AI licence.';
export const localMagiReady=info=>info?.ZuraMagi2Local?.input?.optional?.runtime?.[0]?.[0]==='Installed';
export const localMagiSelected=ui=>!ui.sharedMode&&ui.$('model').value===MAGI_LOCAL;

export function localReferenceConfig(ui,c){
  const video=c.videos[0],orientation=ui.$('magi-aspect').value;
  const duration=Number(video?.duration??ui.$('magi-duration').value);
  const source=video||c.images[0];
  const portrait=video||orientation==='Auto'?Number(source?.height)>Number(source?.width):orientation==='Portrait';
  const width=portrait?1080:1920,height=portrait?1920:1080;
  return {...c,engine:MAGI_LOCAL,model:MAGI_LOCAL,steps:8,speedup:'fixed',fps:25,frames:Math.round(duration*25),
    width,height,outputWidth:width,outputHeight:height,duration,orientation:video?'Auto':orientation};
}

export function localMagiGraph(c){
  if(!c.images.length&&!c.videos.length)throw Error('Add a still or a video reference.');
  if(c.images.length>4||c.videos.length>1)throw Error('Use up to four stills and one guide video.');
  if(c.audios.length||c.audioDriver||c.firstFrame||c.custom_loras?.length)
    throw Error('Remove audio, first-frame locks and custom LoRAs for this fixed preset.');
  const video=c.videos[0];
  if(video?.hdr||video?.native_hdr_video||c.images.some(i=>i.native_hdr))throw Error('Choose SDR references.');
  if(video?.width&&video?.height&&Math.abs(Math.min(video.width,video.height)/Math.max(video.width,video.height)-9/16)>.025)
    throw Error('Use a 9:16 or 16:9 guide video.');
  const start=Number(video?.start||0);
  if(!(c.duration>=2&&c.duration<=15&&start>=0)||video?.sourceDuration&&start+c.duration>video.sourceDuration+.001)
    throw Error('Choose a 2–15 second window within your video.');
  const prompt=c.prompt.trim().replace(/<(Picture|Video)\s+(\d+)>/gi,(_,type,i)=>'@'+(type.toLowerCase()==='picture'?'Image':'Video')+i);
  if(!prompt)throw Error('Describe the shot using @Image1 and @Video1 for your references.');
  for(const [,kind,n] of prompt.matchAll(/@(image|video|audio)(\d+)\b/gi)){
    if(!(Number(n)>0&&Number(n)<={image:c.images.length,video:c.videos.length,audio:0}[kind.toLowerCase()]))
      throw Error('A prompt tag refers to missing media.');
  }
  return {save:{class_type:'ZuraMagi2Local',_meta:{title:'MAGI-2 · Local · 8 steps fixed'},
    inputs:{mode:'reference',prompt,images:JSON.stringify(c.images.map(i=>i.file)),video:video?.file||'',
            start,duration:c.duration,orientation:c.orientation,seed:c.seed}}};
}

export function renderLocalReference(ui,c,busy){
  const local=localMagiSelected(ui);
  ui.$('magi-settings').hidden=!local;
  ui.$('size-label').closest('details').hidden=local;
  ui.$('length').closest('label').hidden=local;
  ui.$('ref-size').closest('label').hidden=local;
  if(!local)return;
  ui.$('magi-duration').closest('label').hidden=!!c.videos.length;
  ui.$('magi-aspect').closest('label').hidden=!!c.videos.length;
  ui.$('magi-summary').textContent=(c.videos.length?c.duration+'s · ':'')+'1080p · 25 fps';
  if(ui.$('speedup'))ui.$('speedup').closest('label').hidden=true;
  if(ui.sampling?.root)ui.sampling.root.hidden=true;
  ui.loras.root.hidden=!c.custom_loras.length;
  ui.$('model-downloads').hidden=localMagiReady(ui.modelInfo);
  ui.$('first-frame-control').hidden=!c.firstFrame;
  ui.$('audio-direction-control').hidden=!c.audioDriver;
  ui.page.querySelector('.zr-guidance-tools').hidden=!c.firstFrame&&!c.audioDriver;
  if(ui.$('profile-note'))ui.$('profile-note').hidden=true;
  if(ui.$('fast-setup'))ui.$('fast-setup').hidden=true;
  for(const [kind,max] of [['images',4],['videos',1],['audios',0]]){
    const add=ui.page.querySelector('[data-add="'+kind+'"]');
    add.disabled=busy||c[kind].length>=max;
  }
  let reason=ui.loading?'Checking MAGI-2…':!localMagiReady(ui.modelInfo)?magiSetup:'';
  if(!reason)try{localMagiGraph(c);}catch(e){reason=e.message;}
  ui.$('setup').textContent=magiNotice;
  ui.$('note').textContent=reason||magiNotice;
  ui.$('generate').disabled=busy||!!reason;
  ui.$('generate').textContent=busy?'Generating…':'Generate locally';
}

export function magiViewportMessage(s){
  if(s.modelStatus?.engine_ready?.magi2_local!==true)return magiSetup;
  if(!s.source)return 'Add a viewport video in 9:16 or 16:9.';
  if(['input','output'].some(k=>s.creative?.outputSettings?.delivery?.[k]==='hdr')||s.viewportFootage||s.source.native_hdr_video||s.source.hdr||s.aeSession||s.audio||s.config.custom_loras?.length)
    return 'Use an SDR viewport with look images only. Remove extra footage, audio and custom LoRAs.';
  const {width:w,height:h}=s.source;
  if(w&&h&&Math.abs(Math.min(w,h)/Math.max(w,h)-9/16)>.025)return 'Use a 9:16 or 16:9 viewport.';
  if(!s.hasLook())return 'Add a finished look image or reference still.';
  if((s.lookMode==='ready'?1:0)+s.references.length>4)return 'Use up to four look images.';
  if(!s.$('prompt').value.trim())return 'Describe the shot. @Video1 guides motion and @Image1 guides appearance.';
  const original=s.config.length_mode==='original',seconds=Number(original?s.source.duration:s.config.duration);
  if(!(seconds>=2&&seconds<=15)||Number(s.config.start||0)*Number(!original)+seconds>s.source.duration+.001)return 'Choose 2–15 seconds within the viewport clip.';
  return '';
}
