// Only native Comfy partner nodes. No fallback, trimming or implicit retiming.
import {checkGraph} from './studio_core_setup.js';

const TEXT='LtxApi25TextToVideo', IMAGE='LtxApi25ImageToVideo';
const SECONDS=[2,3,4,5,6,8,10,12,14,16,18,20];
const RATES=[24,25,48,50];
const SMALL=['1280x720','720x1280','1920x1080','1080x1920'];
const SIZES=[...SMALL,'2560x1440','1440x2560','3840x2160','2160x3840'];
const check=(ok,message)=>{if(!ok)throw Error(message);};
const ordered=shot=>[...(shot.clips||[])].sort((a,b)=>a.startFrame-b.startFrame);

function choices(spec){
  const field=spec?.input?.required?.model;
  if(!spec?.api_node||spec.python_module!=='comfy_api_nodes.nodes_ltxv'||spec.output?.[0]!=='VIDEO'||
    field?.[0]!=='COMFY_DYNAMICCOMBO_V3'||!Array.isArray(field[1]?.options))return [];
  const list=[];
  for(const option of field[1].options){
    const tier=/^LTX-2\.5 \((Fast|Pro)\)$/.exec(option.key)?.[1];
    const fields=option.inputs?.required, sizes=fields?.resolution?.[1]?.options;
    if(!tier||!Array.isArray(sizes)||fields.generate_audio?.[0]!=='BOOLEAN')continue;
    for(const size of sizes){
      if((tier==='Pro'?SMALL:SIZES).includes(size))
        list.push({title:tier+' · '+size,model:option.key,tier,size,fields});
    }
  }
  return list;
}

export function ltxCreditSizes(info,withImage,shot){
  const types=withImage==null?[TEXT,IMAGE]:[withImage?IMAGE:TEXT];
  const values=[...new Set(types.flatMap(key=>choices(info?.[key]).map(item=>item.title)))];
  const w=shot?.outputWidth||shot?.width,h=shot?.outputHeight||shot?.height;
  if(!w||!h)return values;
  const matches=values.filter(value=>{
    const [width,height]=value.split(' · ')[1].split('x').map(Number);
    return shot.sizePreset==='custom'?w===width&&h===height:Math.abs(w/h/(width/height)-1)<.025;
  });
  // Keep the options visible for an unsupported ratio so the planner can
  // explain which shot setting needs attention.
  return matches.length?matches:values;
}

export function ltxSizeForShot(values,preferred){
  if(values.includes(preferred))return preferred;
  const rotated=preferred?.replace(/(\d+)x(\d+)$/,'$2x$1');
  return values.includes(rotated)?rotated:values[0];
}

export function nearestLtxSeconds(frames,fps){
  return SECONDS.reduce((a,b)=>Math.abs(b*fps-frames)<Math.abs(a*fps-frames)?b:a);
}

export function ltxCreditReason(shot){
  const clips=ordered(shot);
  const issues=[];
  if(shot.ae_frame_contract||shot.startFrame)
    issues.push('Use Local to preserve the source frame range.');
  if(clips.some(c=>c.kind!=='image')){
    issues.push('Hosted LTX accepts a prompt and optional endpoint stills. Use Local or Shared timeline for timed video, direction or sound cues.');
  }else if(clips.length>2||clips.some((clip,i)=>clip.startFrame!==(i?shot.frames-1:0)||
    clip.endFrame!==clip.startFrame+1||clip.useOriginal||clip.text?.trim()||Number(clip.strength??1)!==1)){
    issues.push('Use one full-strength still at the first frame, optionally with one at the last. Hosted LTX cannot lock exact frames.');
  }
  if(!RATES.includes(shot.fps)){
    issues.push('LTX Credits requires 24, 25, 48 or 50 fps.');
  }else{
    const seconds=shot.frames/shot.fps;
    if(!Number.isSafeInteger(shot.frames)||!SECONDS.includes(seconds)){
      issues.push('LTX Credits requires a supported whole-second duration. For 5 seconds at '+shot.fps+' fps, set '+(5*shot.fps)+' frames.');
    }else if(seconds>10&&shot.fps>25){
      issues.push('LTX shots over 10 seconds require Fast at 24 or 25 fps.');
    }
  }
  return issues.join(' ');
}

// Recognise the installed LTX per-second badge, never evaluate backend code.
// Unknown formulas fail closed rather than quoting a stale price or currency.
const PRICE_FORMULA=[
  '$model:=$lookup(widgets,"model");',
  '$table:=$type($model)="string"?$lookup($prices,$model):undefined;',
  '$res:=$lookup(widgets,"model.resolution");',
  '$pps:=$type($table)="object"and$type($res)="string"?$lookup($table,$res):undefined;',
  '$durRaw:=$lookup(widgets,"model.duration");',
  '$dur:=$type($durRaw)in["string","number"]?$number($durRaw):undefined;',
  '$type($pps)="number"and$type($dur)="number"?{"type":"usd","usd":$pps*$dur}:undefined)'
].join('');

function estimate(spec,option,duration){
  const badge=spec.price_badge;
  const match=badge?.engine==='jsonata'&&typeof badge.expr==='string'&&
    /^\s*\(\s*\$prices\s*:=\s*(\{[^;]+\})\s*;([\s\S]+)$/.exec(badge.expr);
  const unavailable='The installed LTX node cannot confirm the price. Check ComfyUI before using Credits.';
  check(match&&match[2].replace(/\s/g,'')===PRICE_FORMULA,unavailable);
  let table;
  try{table=JSON.parse(match[1]);}catch{throw Error(unavailable);}
  const usd=table?.[option.model.toLowerCase()]?.[option.size];
  check(Number.isFinite(usd)&&usd>0&&usd<1000&&
    Number(usd.toFixed(6))===usd,unavailable);
  const format=n=>n.toFixed(6).replace(/0+$/,'').replace(/\.$/,'');
  return {rate:'US$'+format(usd)+'/second',total:'US$'+format(usd*duration)};
}

export function ltxCreditPlan(config,info,resolution,assetFolder='zura_director'){
  check(config.engine==='ltx','Choose LTX 2.5 Director for this render.');
  const reason=ltxCreditReason(config);
  check(!reason,reason);
  const clips=ordered(config);
  const type=clips.length?IMAGE:TEXT, spec=info?.[type];
  const option=choices(spec).find(item=>item.title===resolution);
  check(option,'Choose an available LTX 2.5 model and size. Check that partner nodes are enabled.');
  const {tier,model,size,fields}=option;
  const duration=config.frames/config.fps;
  check(fields.duration?.[1]?.options?.includes(String(duration))&&
        fields.fps?.[1]?.options?.includes(String(config.fps)),
    'LTX '+tier+' does not support this duration or frame rate. Choose another setting or use Local.');
  check(duration<=10||(tier==='Fast'&&SMALL.includes(size)),
    'Over 10 seconds, choose Fast at 720p or 1080p.');
  const [width,height]=size.split('x').map(Number);
  const w=config.outputWidth??config.width,h=config.outputHeight??config.height;
  check(Number.isInteger(w)&&w>0&&Number.isInteger(h)&&h>0&&Math.abs(w/h/(width/height)-1)<0.025,
    'Match the LTX cloud size to your shot. Choose 16:9 or 9:16, or use Local for another shape.');
  check(config.sizePreset!=='custom'||(w===width&&h===height),
    'Choose a cloud size matching the custom dimensions, or use Local.');
  check(typeof config.prompt==='string'&&config.prompt.trim()&&config.prompt.trim().length<=10000,
    'Describe the shot in 1 to 10,000 characters.');
  check(Number.isSafeInteger(config.seed)&&config.seed>=0&&config.seed<=4294967295,
    'LTX Credits needs a seed from 0 to 4294967295.');
  check(info?.SaveVideo?.output_node===true,'Enable Save Video in this ComfyUI session.');
  check(!clips.length||(spec.input.required.image?.[0]==='IMAGE'&&info.LoadImage&&info.ImageFromBatch&&
    (clips.length===1||spec.input.optional?.last_frame?.[0]==='IMAGE')),
    'This ComfyUI session cannot use the selected endpoint stills.');
  const {rate,total}=estimate(spec,option,duration);
  const inputs={model,'model.duration':String(duration),'model.resolution':size,
    'model.fps':String(config.fps),'model.generate_audio':true,prompt:config.prompt.trim(),seed:config.seed};
  const graph={};
  clips.forEach(({asset},i)=>{
    const file=String(asset?.file||'').replaceAll('\\','/');
    check(['zura_director','zura_frames'].includes(assetFolder)&&file.startsWith(assetFolder+'/')&&
      /^[^/:\[\]\x00-\x1f]+\.(png|webp|jpe?g)$/i.test(file.slice(assetFolder.length+1)),
      assetFolder==='zura_frames'?'Re-add this frame from your First & last frame workspace.':'Re-add the still as a Director image.');
    graph['read'+i]={class_type:'LoadImage',inputs:{image:file}};
    graph['still'+i]={class_type:'ImageFromBatch',inputs:{image:['read'+i,0],batch_index:0,length:1}};
    inputs[i?'last_frame':'image']=['still'+i,0];
  });
  graph.render={class_type:type,inputs};
  graph.save={class_type:'SaveVideo',inputs:{video:['render',0],filename_prefix:'video/Zura_LTX25',format:'auto','format.codec':'auto'}};
  const verified=checkGraph(graph,info);
  check(!verified.errors.length,'LTX cloud settings do not match the installed nodes. '+(verified.errors[0]||''));
  return {graph:verified.graph,rate,
    summary:'LTX 2.5 '+resolution+' · '+duration+' s at '+config.fps+' fps · generated audio · '+total+' estimated ('+rate+')',
    media:['prompt only','prompt and first frame','prompt, first frame and last frame'][clips.length]};
}
