import {coreProfile} from './studio_core_profile.js';
import {groupMissingNodes} from './studio_node_setup.js';

const modelFields=new Set(['unet_name','clip_name','vae_name','lora_name','ckpt_name']);
export function installedVideoModel(options,name){
  if(options.includes(name))return name;
  const matches=options.filter(file=>typeof file==='string'&&file.replaceAll('\\','/').split('/').pop()===name);
  if(matches.length>1)throw Error('Multiple files named '+name+'. Choose one model path before rendering.');
  return matches[0];
}

// Validate the final recipe, including optional nodes introduced by a trim,
// LoRA, HDR pass or anchor. Queue and Graph View consume the same resolved copy.
export function videoPreflight(graph,info,{timedDirector=false}={}){
  if(!timedDirector&&!coreProfile())return graph;
  if(!info)throw Error('Video setup has not loaded. Refresh the model check.');
  const copy=structuredClone(graph),nodes=new Set(),files=new Set();
  for(const {class_type:type,inputs} of Object.values(copy)){
    const node=info[type];
    if(!node){nodes.add(type);continue;}
    for(const [key,name] of Object.entries(inputs)){
      if(!modelFields.has(key)||typeof name!=='string')continue;
      const input=node.input?.required?.[key]??node.input?.optional?.[key];
      const options=Array.isArray(input?.[0])?input[0]:input?.[1]?.options;
      if(!Array.isArray(options))throw Error('Cannot check '+type+'.'+key+'. Update the node and refresh setup.');
      const match=installedVideoModel(options,name);
      if(match)inputs[key]=match;
      else files.add(name);
    }
  }
  if(nodes.size||files.size){
    const {packs,unknown}=groupMissingNodes([...nodes]);
    const missing=[...packs.map(p=>p.name+' ('+p.missing.join(', ')+')'),...unknown,...files];
    throw Error('Missing video requirements: '+missing.join('; ')+'. Open setup, then refresh.');
  }
  return copy;
}
