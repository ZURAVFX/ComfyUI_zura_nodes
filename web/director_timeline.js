// Director samplers work at 24 fps. Editing, media trims and delivery use the timeline clock.
// A guide must target the same native sample as the delivery frame, even
// when the 24 fps sample stream is padded or delivered at another rate.
export const directorSample=(frame,fps)=>Math.floor(frame*24/fps);
export const DIRECTOR_RATES=[12,15,24,25,30,48,50,60];
export const originalClip=c=>c.useOriginal===true&&(c.kind==='image'||c.kind==='video');

export function retimeClips(clips,from,to){
  const frame=n=>Math.round(n*to/from);
  return clips.map(clip=>{
    const startFrame=frame(clip.startFrame);
    const copy={...clip,startFrame,endFrame:Math.max(startFrame+1,frame(clip.endFrame??clip.startFrame+1))};
    if(clip.trimStart!=null)copy.trimStart=frame(clip.trimStart);
    const key=clip.kind+'DurationFrames';
    if(clip[key]!=null){
      copy[key]=clip.asset?.duration>0?Math.floor(clip.asset.duration*to+1e-6):frame(clip[key]);
      copy.trimStart=Math.max(0,Math.min(copy.trimStart||0,copy[key]-1));
      copy.endFrame=Math.min(copy.endFrame,startFrame+Math.max(1,copy[key]-copy.trimStart));
    }
    return copy;
  });
}

export function assembleDirectorTimeline(g,config,nativeFrames,assetPath){
  const fps=config.fps,frames=config.frames,origin=config.startFrame??0;
  const locked=config.clips.filter(originalClip).sort((a,b)=>a.startFrame-b.startFrame);
  if(fps===24&&frames===nativeFrames&&!locked.length)return;
  const node=(id,class_type,inputs,title)=>{
    g[id]={class_type,inputs,_meta:{title}};
    return [id,0];
  };
  const video=g.video.inputs;
  let generated=video.images;
  if(fps!==24){
    const indexes=Array.from({length:frames},(_,i)=>Math.min(nativeFrames-1,directorSample(i,fps)));
    generated=node('timeline_rate','GetImagesFromBatchIndexed',{images:generated,indexes:indexes.join(',')},'Match generated frames to timeline FPS');
  }else if(frames<nativeFrames){
    generated=node('timeline_length','ImageFromBatch',{image:generated,batch_index:0,length:frames},'Trim model padding');
  }
  const parts=[];
  const slice=(id,image,start,length)=>node(id,'ImageFromBatch',{image,batch_index:start,length},'Select timeline frames');
  let cursor=0;
  const gap=(end)=>{
    if(end>cursor)parts.push(slice('generated_'+cursor,generated,cursor,end-cursor));
    cursor=end;
  };
  for(const [i,clip] of locked.entries()){
    const start=clip.startFrame-origin,end=(clip.endFrame??clip.startFrame+1)-origin,length=end-start;
    if(start<cursor||end>frames||length<1)throw Error('Original clips must fit within the shot without overlapping.');
    gap(start);
    const trim=clip.trimStart||0;
    const file=assetPath(clip.asset,'original '+clip.kind);
    const id='original_'+i;
    let source;
    if(clip.kind==='video'){
      const available=Number(clip.videoDurationFrames??Math.floor(clip.asset.duration*fps+1e-6));
      if(!Number.isInteger(available)||!Number.isInteger(trim)||trim<0||trim+length>available)throw Error('The original video is too short for its timeline trim.');
      source=node(id+'_read','VHS_LoadVideoFFmpeg',{video:file,force_rate:fps,custom_width:0,custom_height:0,format:'None',start_time:trim/fps,frame_load_cap:length},'Read original video trim');
    }else{
      source=node(id+'_read','LoadImage',{image:file},'Read original image');
      source=slice(id+'_still',source,0,1);
    }
    source=node(id+'_size','ImageScale',{image:source,width:config.outputWidth||config.width,height:config.outputHeight||config.height,upscale_method:'lanczos',crop:'disabled'},'Fit original to delivery canvas');
    if(clip.kind==='image'&&length>1)source=node(id+'_hold','RepeatImageBatch',{image:source,amount:length},'Hold original image');
    parts.push(source);
    cursor=end;
  }
  if(locked.length){
    gap(frames);
    // Core Batch Images accepts up to 50 inputs per node.
    let group=0;
    while(parts.length>1){
      const chunk=parts.splice(0,50);
      parts.unshift(node('timeline_join_'+group++,'BatchImagesNode',Object.fromEntries(chunk.map((ref,i)=>['images.image'+i,ref])),'Assemble timeline in frame order'));
    }
    video.images=parts[0];
  }else video.images=generated;
  video.fps=fps;
  video.audio=node('timeline_audio','TrimAudioDuration',{audio:video.audio,start_index:0,duration:frames/fps},'Match sound to timeline duration');
}
