/** Native partner recipes. The server rechecks the reviewed media before decoding. */
import {checkGraph} from './studio_core_setup.js';

const h3='MiniMax H3 Max';
const common=['768P','1080P','480P'];
const viggleSwap={node:'ViggleVideoRemixNode',publisher:'viggle',title:'Viggle Remix V4',
  image:'Character photo',hint:'Drafts only. Use one photo and the original background. Motion can jitter, especially around hair. For a finished shot, try MAGI-2 or Recast.'};
const magiSwap={node:'Magi2ReferenceToVideoApi',publisher:'magi',title:'MAGI-2 Reference to Video',
  image:'Character photo',multiple:true,hint:'4–30 whole seconds at 1080p. Use one photo per person, left to right. Check wardrobe, performance and framing before tracking.'};
export function partnerRecipe(mode,engine){
  if(mode==='swap'&&engine==='viggle')return viggleSwap;
  return mode==='swap'&&engine==='magi2'?magiSwap:PARTNER_MODES[mode];
}
const switchX={node:'BeebleSwitchXVideoEdit',publisher:'beeble',sizes:['1080p','720p'],image:'Look image',optional:true,
  hint:'Up to 240 frames. Automatic subject selection. Local masks, pinned frames and detail passes stay in Local.'};
export const PARTNER_MODES=Object.freeze({
  swap:{node:'MinimaxHailuo03MaxRecastNode',publisher:'minimax',title:'MiniMax H3 Max Recast',sizes:common.slice(0,2),image:'Character photo',multiple:true,
    hint:'5–30 seconds, up to 15 seconds per shot. One photo per person, left to right. Replaces whole people using the original performance and sound.'},
  camera:{node:'MinimaxHailuo03MaxCameraControlNode',publisher:'minimax',title:'MiniMax H3 Max Camera',sizes:common,
    hint:'Animate one source frame with an orbit and zoom. The camera path and performance are generated. Use Local to track the original video.'},
  extend_length:{node:'MinimaxHailuo03MaxExtendVideoNode',publisher:'minimax',title:'MiniMax H3 Max Extend',sizes:[...common,'2K'],
    hint:'Continue 1.625–60 seconds of footage. The whole shot is rendered at the chosen resolution, including the original section and sound.'},
  outpaint:{node:'MinimaxHailuo03MaxReframeVideoNode',publisher:'minimax',title:'MiniMax H3 Max Reframe',sizes:common,
    hint:'Fill a wider or taller canvas around the clip. Cloud frames the shot automatically. Use Local for exact scale, position and protected regions.'},
  switch_x:{...switchX,title:'Beeble SwitchX'},
  environment_swap:{...switchX,title:'Environment Swap · Beeble SwitchX'},
  relight:{node:'LtxApiVideoShotEdit',publisher:'ltxv',title:'LTX Shot Edit',image:'Relit first frame',
    hint:'Add a finished lighting frame matching the first frame of the trim. Up to 241 frames at 20–30 fps, up to 1080p.'},
  watermark:{node:'BriaVideoEraser',publisher:'bria',title:'Bria Video Eraser',mask:true,
    hint:'Add a matching mask video with white over the area to remove. Up to 5.1 seconds at 20–30 fps. Bria may trim a few frames.'},
  face_fix:{node:'HitPawVideoEnhance',publisher:'hitpaw',title:'HitPaw Portrait Restore',
    hint:'HitPaw processes the full frame. Protect surrounding plate blends just one small, front-facing face into your original shot. Use Local for a specific portrait or track.'},
  hdr:{node:'LtxApiVideoSdrToHdr',publisher:'ltxv',title:'LTX SDR to HDR',
    hint:'Convert SDR to 10-bit HLG with source sound. Up to 273 frames at HD, 193 at QHD or 65 at UHD. Use Local for EXR or HDR sources.'}
});

// Exact native pricing expressions reviewed with the formulas below. Never execute a node's JSONata.
const badges={
  viggle:'81f6713ed5e9b70254c15bb411e4f228d9a841875289d212a23ed75c6fe3e4c8',
  magi2:'014d5bbc84b8a29c6fb61d33947454ddf79b6ab7bc50ced6b482de99f5294187',
  camera:'5223ee6cbcddf8482690406e1cafc14059a06e445a7084db5c1f20ed4a382fd4',
  swap:'f521a045fffb57d171f374275cdf26f9b743fcd406775a66ecc2dbe73bcb0836',
  switch_x:'b9503444bf0851b07201879a920923ea8424abf6cec6979e9e817724539084ae',
  extend_length:'b41ca9b6228cac63b93ffb269d2e1863e9024af0a54e609860c4079e31744ad1',
  outpaint:'e296cdeeb4b5ca74f5bdccc098914a06786f6c94076552a3fc266ef836639b77',
  face_fix:'7ab080377c68dc0895422d579f4e8d4447aa7a7915c7cb078985eb31b18a7d98',
  watermark:'77790a242076b5e835cabcb903a8170c8a2cac314bb7db5676e2787f52554197',
  hdr:'cd7af812007f771fa336f2f2a6ee0f6ebbb3fb563f400c7b66199b5728e321f3',
  relight:'01edfa19ac52787b97a6e6d7b0ac64b72d602f623f6d861a214503736e8915bc'
};
const ensure=(condition,message)=>{if(!condition)throw Error(message);};
const number=(n,min,max)=>Number.isSafeInteger(n)&&n>=min&&n<=max;
const money=n=>'US$'+(Math.ceil(n*10000-1e-8)/10000).toFixed(4).replace(/0+$/,'').replace(/\.$/,'');
export async function verifyPartner(mode,info,engine){
  const recipe=partnerRecipe(mode,engine),spec=info?.[recipe?.node];
  ensure(recipe&&spec?.api_node===true&&spec.python_module==='comfy_api_nodes.nodes_'+recipe.publisher&&
    spec.output?.[0]==='VIDEO'&&spec.input?.required,'Update ComfyUI and enable partner nodes to use this cloud model.');
  const badge=spec.price_badge;
  const hash=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(String(badge?.expr).replace(/\s/g,'')));
  ensure(badge?.engine==='jsonata'&&Array.from(new Uint8Array(hash),v=>v.toString(16).padStart(2,'0')).join('')===
    badges[recipe===magiSwap?'magi2':recipe===viggleSwap?'viggle':mode==='environment_swap'?'switch_x':mode],'Comfy pricing has changed. Check for a Zura update before rendering.');
  return recipe;
}

export function partnerPlan(c,info){
  const {mode,source:s,refs=[],start,count,size,duration,ratio,azimuth,elevation,distance}=c;
  const recipe=partnerRecipe(mode,c.swapEngine),camera=mode==='camera',beeble=recipe?.publisher==='beeble';
  ensure(recipe&&s?.file&&s.sha256,'Add a source video.');
  ensure([s,...refs].every(a=>a.file&&/^[0-9a-f]{64}$/.test(a.sha256)&&a.width>0&&a.height>0)&&
    Number.isFinite(s.fps)&&s.fps>0,'Check the source and reference files again.');
  const prompt=String(c.prompt||'').trim();
  ensure(number(start,0,s.frames-1)&&(camera||number(count,2,s.frames-start)),'Choose a range inside the source video.');
  ensure(!recipe.sizes||recipe.sizes.includes(size),'Choose a supported resolution.');
  ensure(!recipe.image||refs.length||recipe.optional,'Add the '+recipe.image?.toLowerCase()+'.');
  ensure(refs.length<=(recipe.multiple?4:recipe.image||recipe.mask?1:0),'Check the number of reference files.');
  ensure(prompt.length<=2000,'Keep the direction under 2,000 characters.');
  const seconds=count/s.fps,aspect=s.width/s.height;
  if(!camera){
    ensure(s.width%2===0&&s.height%2===0,'Use a video with even pixel dimensions.');
    ensure(seconds<=60&&count<=7200,'Choose up to 60 seconds and 7,200 frames for Cloud.');
  }
  const graph={},node=(id,class_type,inputs,title)=>{
    graph[id]={class_type,inputs,_meta:{title}};return [id,0];
  };
  const clip=(id,asset,audio)=>node(id,'ZuraPartnerClip',{file:asset.file,sha256:asset.sha256,start_frame:start,frame_count:count,include_audio:audio},'Prepare '+id);
  const still=(asset,i,frame=-1)=>node('still_'+i,'ZuraPartnerStill',{file:asset.file,sha256:asset.sha256,frame},'Prepare image '+(i+1));
  const seed=c.seed;
  ensure(number(seed,0,2147483647),'Choose a whole seed between 0 and 2147483647.');
  const rate={'480P':.0715,'768P':.1144,'1080P':.2288}[size];
  let min,max,inputs,holdNotice,delivery='restore';
  const source=camera?null:clip('source',s,mode==='extend_length');
  const model=values=>({model:h3,...Object.fromEntries(Object.entries(values).map(([k,v])=>['model.'+k,v]))});
  const range=seconds>=.5&&aspect>=.4&&aspect<=2.5;
  if(recipe===viggleSwap){
    ensure(seconds>=.5,'Select at least half a second.');
    ensure(!prompt,'Viggle uses one image and the original performance. Clear the prompt or use another model.');
    inputs={video:source,image:still(refs[0],0),model:'V4',background:'original',seed};
    min=seconds*.0143;
  }else if(mode==='swap'){
    graph.source.inputs.recast=true;
    ensure(refs.every(r=>Math.min(r.width,r.height)>=256),'Use photos at least 256 pixels on both sides.');
    ensure(![...prompt.matchAll(/@Image(\d+)/gi)].some(m=>!number(Number(m[1]),1,refs.length)),'Refer only to the attached photos.');
    if(recipe===magiSwap){
      graph.source.inputs.magi=true;
      const length=Math.round(seconds);
      ensure(range&&length>=4&&length<=30&&Math.abs(length*s.fps-count)<=.5,
        'Select 4–30 whole seconds for MAGI-2. At this frame rate, try '+Math.round(Math.max(4,Math.min(30,length))*s.fps)+' frames.');
      ensure(!/@(?:Audio\d+|Video(?!1\b)\d+)/i.test(prompt),'Use @Video1 for the source performance. Original sound stays local.');
      const aspect_ratio=magiCanvas(s.width,s.height);
      const direction='Recreate @Video1 shot for shot. Replace '+(refs.length===1?'the main person with @Image1':
        'the people from left to right with '+refs.map((_,i)=>'@Image'+(i+1)).join(', '))+
        '. Match the exact actions, gaze, timing, camera, background and framing of @Video1. '+prompt;
      inputs={prompt:direction.trim(),duration:length,aspect_ratio,resolution:'1080p',generate_audio:false,
        seed,'reference_videos.video_1':source};
      refs.forEach((r,i)=>{inputs['reference_images.image_'+(i+1)]=still(r,i);});
      min=length*.1144;
    }else{
      ensure(range&&seconds>=5&&seconds<=30,'Select 5–30 seconds with a width-to-height ratio between 0.4 and 2.5.');
      inputs=model({video:source,prompt,resolution:size,enhance_realism:true,seed});
      refs.forEach((r,i)=>{inputs['model.reference_images.image_'+(i+1)]=still(r,i);});
      min=seconds*(size==='1080P'?.6435:.429);
    }
  }else if(camera){
    ensure(Math.min(s.width,s.height)>=256&&aspect>=.4&&aspect<=2.5,'Use a frame at least 256 pixels on both sides with aspect ratio 0.4–2.5.');
    ensure(number(duration,1,15)&&number(azimuth,-360,360)&&number(elevation,-90,90)&&distance>=.1&&distance<=10,'Check the camera angle, distance and duration.');
    inputs=model({image:still(s,0,start),prompt,azimuth,elevation,distance,duration,resolution:size,prompt_expansion_mode:'disabled',seed});
    min=duration*rate;delivery='provider';
  }else if(mode==='extend_length'){
    ensure(range&&seconds>=1.625&&number(duration,1,15),'Choose at least 1.625 seconds of source, aspect ratio 0.4–2.5 and 1–15 new seconds.');
    ensure(size!=='2K'||seconds+duration<=45,'At 2K the extended shot can last up to 45 seconds.');
    ensure(prompt,'Describe what happens next.');
    ensure(!/@audio\d+/i.test(prompt),'Remove audio tags. This extension uses the selected soundtrack.');
    inputs=model({video:source,prompt,duration,resolution:size,aspect_ratio:'auto',output:'extended',prompt_expansion:false,seed});
    min=duration*.0715*({'480P':1,'768P':1.6,'1080P':3.2,'2K':6.4}[size]);delivery='provider';
  }else if(mode==='outpaint'){
    ensure(seconds>=.5,'Select at least half a second.');
    ensure(['16:9','9:16','1:1','4:3','3:4','21:9','9:21'].includes(ratio),'Choose a supported canvas.');
    inputs=model({video:source,aspect_ratio:ratio,resolution:size,prompt,seed});
    min=seconds*rate;max=min*1.13;
  }else if(beeble){
    ensure(count<=240,'Choose up to 240 frames for SwitchX.');
    ensure(prompt||refs.length,'Describe the change or add a look image.');
    inputs={video:source,prompt,alpha_mode:'auto',max_resolution:size,seed};
    if(refs.length)inputs.reference_image=still(refs[0],0);
    // The provider charges whole 30-frame blocks, including a partial final block.
    min=Math.ceil(count/30)*(size==='1080p'?.429:.143);
  }else if(mode==='watermark'){
    const mask=refs[0];
    ensure(mask&&mask.width===s.width&&mask.height===s.height&&mask.frames===s.frames&&Math.abs(mask.fps-s.fps)<.001,'Add a full-length mask video matching the source size, frame count and frame rate.');
    ensure(seconds<=5.1&&s.fps>=20&&s.fps<=30,'Choose up to 5.1 seconds at 20–30 fps.');
    inputs={video:source,mask_video:clip('mask',mask,false),preserve_audio:false};
    min=seconds*.06435;
  }else if(mode==='face_fix'){
    ensure(seconds>=.5,'Select at least half a second.');
    if(c.protectFacePlate){
      ensure(count<=120&&start<=7200&&s.width*s.height<=1920*1080,
        'Protect surrounding plate supports up to 120 frames at HD or smaller, starting within the first 7,200 frames.');
      ensure(info?.ZuraPartnerClip?.input?.optional?.protect_face_plate,
        'Update Zura Nodes and restart ComfyUI to use Protect surrounding plate.');
      graph.source.inputs.protect_face_plate=true;
    }
    inputs={video:source,model:'Portrait Restore Model (1x)','model.resolution':'original'};
    const sent=Math.max(count,Math.ceil(s.fps)),hold=sent-count;
    if(hold){
      graph.source.inputs.face_fix_hold=hold;
      holdNotice='Hold the last frame for '+hold+' extra frame'+(hold===1?'':'s')+
        ' · Estimate covers '+sent+' frames ('+Number((sent/s.fps).toFixed(4))+' s) · Deliver '+count+' frames';
    }
    min=sent/s.fps*.01;max=sent/s.fps*.198;
  }else if(mode==='hdr'){
    const limit=s.width*s.height<=1920*1080?273:s.width*s.height<=2560*1440?193:65;
    ensure(Math.max(s.width,s.height)<=3840&&Math.min(s.width,s.height)<=2160&&count<=limit,'Use SDR up to UHD and select up to '+limit+' frames at this size.');
    inputs={video:source,seed};min=seconds*.572;max=seconds*2.288;delivery='hdr';
  }else if(mode==='relight'){
    ensure(prompt,'Describe the lighting in your reference.');
    ensure(s.fps>=20&&s.fps<=30&&count<=241&&Math.max(s.width,s.height)<=1920&&Math.min(s.width,s.height)<=1080,'Use up to 241 frames at 20–30 fps and up to 1080p.');
    ensure(Math.abs(refs[0].width/refs[0].height/aspect-1)<.01,'Use a relit frame matching the shot aspect ratio.');
    inputs={video:source,stills:'1','stills.frame_1':0,'stills.image_1':still(refs[0],0),prompt,edit_strength:1,seed};
    min=seconds*.1716;max=seconds*.2431;
  }
  const video=node('render',recipe.node,inputs,recipe.title);
  const conform={selection:[camera?'still_0':'source',1]};
  if(delivery==='provider')conform.target_seconds=duration;
  if(delivery==='provider'||mode==='outpaint')conform.keep_provider_size=true;
  node('save','ZuraPartnerDelivery',{video,mode:delivery,...conform},'Save master and preview');
  const check=checkGraph(graph,info);
  ensure(!check.errors.length,check.errors[0]);
  const details=[recipe===magiSwap?'1080p · '+inputs.aspect_ratio:recipe===viggleSwap?'Original background':size,ratio&&mode==='outpaint'?ratio:null,mode==='swap'&&recipe!==viggleSwap?'Pad to a standard aspect ratio and restore source framing locally':null,camera?'Orbit '+azimuth+'° · Elevation '+elevation+'° · Distance '+distance+'× · '+duration+'s':null,
    mode==='extend_length'?'Add '+duration+'s':null,holdNotice,
    graph.source?.inputs.protect_face_plate?'Protect surrounding plate · Check the face track locally before sending the full clip · Keep the original HitPaw download':null,
    delivery==='hdr'?'10-bit HLG':'ProRes 4444',
    recipe.publisher==='minimax'||recipe===magiSwap?'Seed '+seed:null,recipe===magiSwap?inputs.prompt:prompt].filter(Boolean);
  const media=[camera?'Frame '+start+' only':'Frames '+start+'–'+(start+count-1)+' at '+Number(s.fps.toFixed(3))+' fps',
    s.name,...refs.map(r=>r.name),mode==='extend_length'&&s.hasAudio?'Includes audio':camera?'Source sound stays local':s.hasAudio?'Source sound restored locally':'Silent source'];
  return {graph:check.graph,title:recipe.title,summary:details.join(' · '),media:'Send to '+recipe.title+' via Comfy · '+media.join(' · '),
    price:'Estimated '+money(min)+(max?' – '+money(max):'')+' in Comfy Credits'};
}

// Match _recast_canvas exactly, including even dimensions for H.264.
function magiCanvas(width,height){
  let best=null;
  for(const [a,b] of [[1,1],[4,3],[3,4],[16,9],[9,16]]){
    const units=2*Math.max(Math.ceil(width/(2*a)),Math.ceil(height/(2*b)));
    const area=units*units*a*b;
    if(Math.max(a,b)*units<=8192&&area<=36000000&&(!best||area<best.area))best={area,ratio:a+':'+b};
  }
  ensure(best,'Choose a smaller source for MAGI-2.');
  return best.ratio;
}
