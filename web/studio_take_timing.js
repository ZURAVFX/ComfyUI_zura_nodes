// Preserve the original requested settings. SaveVideo reports the delivered
// timeline separately, including providers that include both endpoint frames.
export function takeTiming(file,config={}){
  const meta=file?.metadata;
  const valid=value=>typeof value==='number'&&Number.isFinite(value)&&value>0;
  const frames=Number.isSafeInteger(meta?.frame_count)&&meta.frame_count>0?meta.frame_count:null;
  const fps=valid(meta?.fps)?meta.fps:null;
  const duration=frames&&fps?frames/fps:valid(meta?.duration)?meta.duration:null;
  const requested=Number.isSafeInteger(config.frames)&&config.frames>0?config.frames:null;
  const rate=valid(config.fps)?config.fps:24;
  if(!frames&&!duration){
    if(!requested)return '';
    return (config.comfyCredits?'Requested ':'')+requested+' frames · '+(requested/rate).toFixed(2)+' s';
  }
  const parts=[];
  if(frames)parts.push(frames+' frames');
  if(fps)parts.push(Number(fps.toFixed(3))+' fps');
  if(duration)parts.push(duration.toFixed(2)+' s');
  if(requested&&frames&&requested!==frames)parts.push(requested+' requested');
  return parts.join(' · ');
}
