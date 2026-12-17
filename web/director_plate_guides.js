import {directorSample} from './director_timeline.js';

// Reference conditioning is not timed: Core Director requires shot-accurate guidance.
export function usesH3MotionReferences(config){
  if(config.engine!=='h3'||config.timedGuides||config.clips?.some(clip=>clip.useOriginal&&clip.kind==='video'))return false;
  const videos=config.clips?.filter(clip=>clip.kind==='video')||[];
  return videos.length>0&&videos.length<=3&&videos.every(clip=>(clip.endFrame-clip.startFrame)*24/(config.fps||24)>=5);
}

// Place the original plate in the sampler's coordinate system. The delivery track is assembled separately.
export function needsPlateGuides(config){
  if(usesH3MotionReferences(config))return false;
  const first=config.startFrame??0,last=first+config.frames-1;
  // A last-frame cue on a padded shot is not the model's last frame. The
  // Director can classify it as an opening cue or ignore it altogether.
  const naturalTail=config.fps===24&&config.frames>=22&&(config.frames-5)%17===0;
  return config.clips?.some(clip=>clip.kind==='video'||(clip.kind==='image'&&(
    (clip.endFrame??clip.startFrame+1)-clip.startFrame>1||
    (config.engine==='h3'&&clip.startFrame!==first&&(clip.startFrame!==last||!naturalTail))
  )));
}

export function applyPlateGuides(g,config,nativeFrames,assetPath){
  if(!needsPlateGuides(config))return;
  const ltx=config.engine==='ltx';
  const fps=config.fps,origin=config.startFrame??0;
  const node=(id,class_type,inputs,title)=>{
    g[id]={class_type,inputs,_meta:{title}};
    return [id,0];
  };
  let positive=ltx?['director',1]:g.guider.inputs.conditioning;
  let negative=['negative',0],latent=['director',2];
  if(ltx){
    // Core guides track every appended latent for cropping, including coincident guide times.
    delete g.guide;
    g.guider.inputs.model=['director',0];
  }else{
    // The Director otherwise assigns image roles using a half-second opening window.
    // Supply the image guides below with exact frame positions instead.
    const timeline=JSON.parse(g.director.inputs.timeline_data);
    timeline.segments=timeline.segments.map(seg=>seg.type==='image'
      ?{id:seg.id,type:'text',start:seg.start,length:seg.length,prompt:seg.prompt}:seg);
    g.director.inputs.timeline_data=JSON.stringify(timeline);
  }
  const ordered=[...config.clips.entries()].sort(([,a],[,b])=>a.startFrame-b.startFrame);
  let priorGuideEnd=-1;
  for(const [i,clip] of ordered){
    if(clip.kind!=='image'&&clip.kind!=='video')continue;
    const strength=clip.useOriginal?1:Number(clip.strength??1);
    if(strength<=0)continue;
    const id='plate_'+i;
    const file=assetPath(clip.asset,'timeline plate');
    const first=clip.startFrame-origin,end=(clip.endFrame??clip.startFrame+1)-origin;
    const start=Math.min(nativeFrames-1,ltx?Math.round(first*24/fps):directorSample(first,fps));
    const stop=ltx?Math.min(nativeFrames,Math.max(start+1,Math.round(end*24/fps)))
      :Math.min(nativeFrames,directorSample(end-1,fps)+1);
    if(!ltx&&config.timedGuides&&start<priorGuideEnd){
      throw Error('Two visual guides share one H3 sample at 24 fps. Space the cues apart or change the timeline to 24 fps.');
    }
    priorGuideEnd=stop;
    const length=end-first;
    let source;
    if(clip.kind==='image'){
      source=node(id+'_read','LoadImage',{image:file},'Read timeline image');
      source=node(id+'_still','ImageFromBatch',{image:source,batch_index:0,length:1},'Select still frame');
    }else{
      const trim=clip.trimStart??0;
      const available=clip.videoDurationFrames??Math.floor(clip.asset.duration*fps+1e-6);
      if(!Number.isInteger(trim)||trim<0||!Number.isInteger(available)||trim+length>available)throw Error('The plate extends past its source. Check the video trim.');
      source=node(id+'_read','VHS_LoadVideoFFmpeg',{video:file,force_rate:fps,
        custom_width:config.width,custom_height:0,format:'None',start_time:trim/fps,frame_load_cap:length},'Read trimmed plate at timeline FPS');
    }
    // Match Director's full-frame canvas before either VAE applies its own resize.
    source=node(id+'_fit','ImageScale',{image:source,width:config.width,height:config.height,upscale_method:'bicubic',crop:'disabled'},'Match plate to sampling canvas');
    const guide=(at,count)=>{
      let image=source;
      if(clip.kind==='video'){
        const indexes=Array.from({length:count},(_,j)=>{
          if(at+j===start)return 0;
          if(at+j===stop-1)return length-1;
          return Math.min(length-1,Math.max(0,Math.round((at+j)*fps/24-first)));
        });
        image=node(id+'_frames_'+at+'_'+count,'GetImagesFromBatchIndexed',{images:source,indexes:indexes.join(',')},'Select timed plate frames');
      }
      const key=id+'_guide_'+at+'_'+count;
      const inputs={positive,latent,image,vae:['video_vae',0],frame_idx:at};
      if(ltx){
        positive=node(key,'LTXVAddGuide',{...inputs,negative,strength},'Condition on plate at frame '+at);
        negative=[key,1];latent=[key,2];
      }else{
        positive=node(key,'MiniMaxH3AddGuide',inputs,'Anchor plate at frame '+at);
      }
    };
    if(clip.kind==='image'){
      guide(start,1);
      if(stop-start>1)guide(stop-1,1);
    }else if(ltx){
      // Multi-frame LTX guides start on 1 + 8k (or zero). Use true-position stills at both cuts.
      const grid=start===0?0:1+8*Math.ceil((start-1)/8);
      const block=1+8*Math.floor((stop-grid-1)/8);
      guide(start,1);
      if(block>=9)guide(grid,block);
      else if(stop-start>=8)guide(start+Math.floor((stop-start)/2),1);
      if(stop-start>1)guide(stop-1,1);
    }else{
      // H3 accepts a single frame or a 5 + 17k frame clip per guide.
      let at=start;
      while(stop-at>=5){
        const count=Math.min(73,5+17*Math.floor((stop-at-5)/17));
        guide(at,count);at+=count;
      }
      if(at<stop){guide(at,1);if(at+1<stop)guide(stop-1,1);}
    }
  }
  if(ltx){
    g.guider.inputs.positive=positive;g.guider.inputs.negative=negative;
    g.av_latent.inputs.video_latent=latent;
    g.crop_guides.inputs.positive=positive;g.crop_guides.inputs.negative=negative;
  }else g.guider.inputs.conditioning=positive;
}
