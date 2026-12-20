export function correctPaintoutRange(c,sourceFrames,maskFrames){
  const start=Number(c.startFrame),count=Number(c.frameCount);
  if(!Number.isInteger(start)||!Number.isInteger(count)||start<0||count<1)return null;
  const guides=c.mode==='targeted'?(c.anchors||[]).filter(a=>a.enabled!==false):[];
  if(guides.some(a=>a.frame===''||a.frame==null||!Number.isInteger(Number(a.frame))||Number(a.frame)<-1))return null;
  const anchors=guides.map(a=>Number(a.frame)), fixed=anchors.filter(frame=>frame>=0);
  const available=Math.min(Number.isInteger(sourceFrames)?sourceFrames:Infinity,c.mode==='targeted'&&maskFrames>1?maskFrames:Infinity);
  const first=Math.min(start,...fixed),end=Math.min(Math.max(start+count,...fixed.map(n=>n+1)),available,first+993);
  if(end<=first||fixed.some(n=>n<first||n>=end)||first===start&&end-first===count)return null;
  // A last-frame guide can collide with a fixed guide after applying the suggestion.
  const proposedFrames=anchors.map(frame=>frame===-1?end-1:frame);
  if(new Set(proposedFrames).size!==proposedFrames.length)return null;
  return {patch:{startFrame:first,frameCount:end-first},label:`Use frames ${first}–${end-1} (${end-first} frames)`};
}
