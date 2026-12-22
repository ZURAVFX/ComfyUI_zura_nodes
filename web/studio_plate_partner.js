/** Timed edits use source-frame coordinates throughout the editor. Only the
 * native partner node receives time relative to the selected clip. */
import {checkGraph} from './studio_core_setup.js';
import {submitPartnerGraph} from './studio_partner_queue.js';
import {rippleCloudHost} from './studio_ripple_shared.js';

export const PLATE_PARTNERS=Object.freeze({
  aleph2:{name:'Runway Aleph 2',node:'RunwayAleph2VideoToVideoNode',module:'runway',max:5,chars:1000,
    badge:'fe374a877ba6b6127d69fe658367c7419a91a9d0d738cdea86993234de1c0d4f'},
  ltx_shot:{name:'LTX Shot Edit',node:'LtxApiVideoShotEdit',module:'ltxv',max:10,chars:5000,
    badge:'01edfa19ac52787b97a6e6d7b0ac64b72d602f623f6d861a214503736e8915bc'},
});
const supported=colour=>!colour||['auto','srgb_display','rec709_oetf','rec709_gamma24'].includes(colour);
const ensure=(ok,message)=>{if(!ok)throw Error(message);};
const money=value=>'US$'+(Math.ceil(value*10000)/10000).toFixed(4).replace(/0+$/,'').replace(/\.$/,'');

export function partnerPlateValidation(c){
  const mode=PLATE_PARTNERS[c.platePartner],aleph=c.platePartner==='aleph2';
  if(!mode||!c.source)return 'Choose a source video and a Cloud model.';
  if(c.ae_frame_contract||c.processingView||!supported(c.sourceColour)||!supported(c.detectedSourceColour)||
    c.studioDelivery?.output==='hdr'||c.studioDelivery?.input==='hdr')return 'Use an SDR video with SDR output for this Cloud edit.';
  if(!Number.isInteger(c.startFrame)||c.startFrame<0||!Number.isInteger(c.frameCount)||c.frameCount<2||
      !(c.sequenceFps>=1&&c.sequenceFps<=120))return 'Choose a valid clip range.';
  const duration=c.frameCount/c.sequenceFps;
  if(aleph&&(duration<2||duration>30||c.sequenceFps>30))return 'Runway Aleph 2 accepts 2 to 30 seconds at up to 30 fps.';
  if(!aleph&&(c.frameCount>241||c.sequenceFps<20||c.sequenceFps>30||Math.max(c.width,c.height)>1920||Math.min(c.width,c.height)>1080))
    return 'LTX Shot Edit accepts up to 241 frames at 20 to 30 fps, up to 1080p.';
  if(![c.width,c.height].every(n=>Number.isInteger(n)&&n>0&&n%2===0))return 'Choose a clip with even pixel dimensions.';
  if(!c.anchors?.length)return 'Save an edited keyframe within the selected clip.';
  if(c.anchors.length>mode.max)return mode.name+' accepts up to '+mode.max+' edited frames. Disable extra frames or shorten the trim.';
  if(new Set(c.anchors.map(a=>a.frame)).size!==c.anchors.length||
    c.anchors.some(a=>!Number.isInteger(a.frame)||a.frame<c.startFrame||a.frame>=c.startFrame+c.frameCount))
    return 'Use distinct edited frames inside the trim.';
  if(c.anchors.some(a=>!supported(a.colour_space)||!supported(a.preview_colour_space)||!/\.(png|jpe?g|webp)$/i.test(a.preview_file||a.file||'')))
    return 'Save a flat SDR preview of every edited frame before using Cloud.';
  if(!Number.isInteger(c.seed)||c.seed<0||c.seed>4294967295)return 'Choose a seed from 0 to 4294967295.';
  if(!c.prompt?.trim()||c.prompt.trim().length>mode.chars)return 'Describe the edit in 1 to '+mode.chars+' characters.';
  return '';
}

export async function partnerPlatePlan(c,info,probe){
  const error=partnerPlateValidation(c);if(error)throw Error(error);
  const mode=PLATE_PARTNERS[c.platePartner],aleph=c.platePartner==='aleph2';
  const node=info?.[mode.node],badge=node?.price_badge;
  ensure(node?.api_node===true&&node.python_module==='comfy_api_nodes.nodes_'+mode.module&&node.output?.[0]==='VIDEO'&&
    (!aleph||info.RunwayAleph2KeyframeNode?.python_module==='comfy_api_nodes.nodes_runway'),
    'Enable the '+mode.name+' partner nodes in an online ComfyUI session.');
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(badge?.expr).replace(/\s/g,'')));
  ensure(badge?.engine==='jsonata'&&Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')===mode.badge,
    'Comfy pricing has changed. Check for a Studio update before rendering.');
  const start=c.startFrame,count=c.frameCount,source=await probe(c.source,'video');
  ensure(source.frames>=start+count&&source.width===c.width&&source.height===c.height&&
    Math.abs(source.fps-c.sequenceFps)<1e-6&&/^[0-9a-f]{64}$/.test(source.sha256),
    'The source dimensions or timing changed. Reload the video.');
  const graph={},add=(id,class_type,inputs,title)=>{
    graph[id]={class_type,inputs,_meta:{title}};return [id,0];
  };
  const clip=audio=>add(audio?'soundtrack':'source','ZuraPartnerClip',{
    file:c.source,sha256:source.sha256,start_frame:start,frame_count:count,include_audio:audio,
  },audio?'Restore original sound locally':'Prepare the silent trim');
  const inputs={video:clip(false),prompt:c.prompt.trim(),seed:c.seed};
  if(aleph)inputs.public_figure_threshold='low';
  else Object.assign(inputs,{stills:String(c.anchors.length),edit_strength:1});
  const timings=[];
  for(const [i,anchor] of [...c.anchors].sort((a,b)=>a.frame-b.frame).entries()){
    const file=anchor.preview_file||anchor.file,media=await probe(file,'image'),offset=anchor.frame-start;
    ensure(media.width===source.width&&media.height===source.height&&/^[0-9a-f]{64}$/.test(media.sha256),
      'Use full-size edited frames matching the source.');
    const image=add('edit_'+i,'ZuraPartnerStill',{file,sha256:media.sha256,frame:-1},'Read edited frame '+anchor.frame);
    if(aleph){
      const seconds=offset/source.fps;
      inputs.keyframes=add('guide_'+i,'RunwayAleph2KeyframeNode',{image,timing:'Absolute time (seconds)',
        'timing.seconds':seconds,...(i?{keyframes:inputs.keyframes}:{})},'Guide source frame '+anchor.frame);
      timings.push(anchor.frame+' → '+Number(seconds.toFixed(6))+'s');
    }else{
      inputs['stills.image_'+(i+1)]=image;inputs['stills.frame_'+(i+1)]=offset;
      timings.push(anchor.frame+' → frame '+offset);
    }
  }
  const video=add('render',mode.node,inputs,mode.name);
  add('save','ZuraPartnerDelivery',{video,mode:'restore',...(source.hasAudio?{original:clip(true)}:{})},'Save master and preview');
  const checked=checkGraph(graph,info);ensure(!checked.errors.length,checked.errors[0]);
  const seconds=count/source.fps;
  return {graph:checked.graph,title:mode.name,
    summary:source.name+' · Frames '+start+' to '+(start+count-1)+' · '+source.width+' × '+source.height+' at '+Number(source.fps.toFixed(4))+' fps · ProRes 4444\n'+inputs.prompt,
    media:'Send the selected silent clip, prompt and flattened edits to '+mode.name+' via Comfy. Source frame → trim position: '+timings.join(', ')+'. '+(source.hasAudio?'Studio restores the original sound locally. ':'')+'The model can change any part of the frame.',
    price:'Estimated '+(aleph?money(seconds*.4004):money(seconds*.1716)+' to '+money(seconds*.2431))+' in Comfy Credits'};
}

export async function submitPlatePartner(p,c){
  const ui=p.ensureRunner(),w=p.primary,revision=p.revision,opened=w.openRequest;
  const snapshot=JSON.stringify(c);
  const current=()=>rippleCloudHost(ui)&&!ui.rippleDisposed&&p.active()&&!p.inline&&p.revision===revision&&w.openRequest===opened&&!w.page?.hidden&&
    p.partnerActive()===c.platePartner&&snapshot===JSON.stringify(p.config());
  if(ui.reviewing||p.partnerPreparing||ui.busy())return;
  if(!current())return w.message('Open this shot in local ComfyUI to use Comfy Credits.');
  p.partnerPreparing=true;ui.setProgress({title:'Checking your edit',detail:'Reading the clip and approved keyframes locally'});ui.render();
  try{
    const info=await ui.fetch('/object_info');
    const plan=await partnerPlatePlan(c,info,(file,kind)=>ui.fetch('/zura/studio/partner/probe',{file,kind}));
    if(!current())throw Error('The clip or edited frames changed. Review them again.');
    ui.source=ui.sourceInfo=w.sourceInfo;
    Object.assign(ui.state,{sourcePath:c.source,sourceName:w.sourceInfo.name||'',startFrame:c.startFrame,
      frameCount:c.frameCount,anchors:c.anchors,prompt:c.prompt});
    await submitPartnerGraph(ui,{...plan,config:c,storageKey:ui.storageKey,current});
    if(ui.job||ui.pendingSubmission)w.preview('source');
  }catch(error){ui.message(error.message);}
  finally{p.partnerPreparing=false;if(!ui.job&&!ui.pendingSubmission)ui.clearProgress();ui.render();}
}

/** Standalone Relight never adopts Plate's runner, draft or receipt key. */
export async function submitRelightPartner(ui,c){
  if(ui.intent!=='relight'||ui.reviewing||ui.busy())return;
  const invalid=partnerPlateValidation(c);
  if(invalid)return ui.message(invalid);
  const snapshot=JSON.stringify(c),revision=ui.revision,epoch=ui.relightEpoch;
  const current=()=>rippleCloudHost(ui)&&!ui.closed&&!ui.rippleDisposed&&!ui.page.hidden&&
    ui.owner.ripple===ui&&ui.owner.mode==='ripple'&&ui.relightEpoch===epoch&&ui.revision===revision&&
    ui.partnerMode===c.platePartner&&snapshot===JSON.stringify(ui.config());
  if(!current())return ui.message('Open this relight shot in local ComfyUI.');
  ui.relightPreparing=true;ui.message('');
  ui.setProgress({title:'Checking your lighting frames',detail:'Reading the clip locally before review'});ui.render();
  try{
    const info=await ui.fetch('/object_info');
    const plan=await partnerPlatePlan(c,info,(file,kind)=>ui.fetch('/zura/studio/partner/probe',{file,kind}));
    if(!current())throw Error('The clip or lighting frames changed. Review them again.');
    await submitPartnerGraph(ui,{...plan,config:c,storageKey:ui.storageKey,current});
  }catch(error){ui.message(error.message);}
  finally{ui.relightPreparing=false;if(!ui.job&&!ui.pendingSubmission)ui.clearProgress();ui.render();}
}
