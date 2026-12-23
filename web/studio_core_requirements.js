import {directorAvailability} from './director_recipes.js';
import {paintoutAvailability} from './paintout_studio/paintout_recipes.js';
import {rippleStudioAvailability} from './studio_ripple_recipes.js';
import {groupMissingNodes} from './studio_node_setup.js';

export const studioModels = '/zura/studio/model-downloads';
export const paintoutModels = '/zura/paintout/model-downloads';
const fileName = value => /\.(safetensors|onnx|pt|pth|ckpt|bin)$/i.test(value);
const known = (ids, choices) => choices.filter(c => ids.includes(c.id));

const mask = {id:'mask', label:'Automatic mask tracking', optional:true};
const clean = {id:'clean', label:'Generate clean frames in Studio', optional:true};
const routes = {
  flux3:[studioModels,[{id:'flux3_klein',label:'Flux 3 Klein'}]],
  director:[studioModels,[{id:'h3_first_last',label:'H3 starting and closing frames'},
    {id:'h3_reference_core',label:'H3 motion references',optional:true}]],
  remove:[paintoutModels,[{id:'targeted',label:'LTX targeted removal'},mask,clean,
    {id:'full',label:'Optional full-scene clean plate',optional:true}]],
  paint:[studioModels,[{id:'ltx_ripple',label:'LTX Add (default)'},{id:'h3_plate_fill',label:'H3 masked Add',optional:true}]],
  replace:[studioModels,[{id:'ltx_ripple',label:'LTX Replace (default)'},{id:'h3_plate_fill',label:'H3 masked Replace',optional:true},
    {id:'h3_ripple',label:'H3 Replace with keyframes',optional:true}]],
};

export function requiredPackages(mode) {
  const [endpoint, choices] = routes[mode] || [null, []];
  return {endpoint, choices};
}

export function packageView(mode, catalogue, selected) {
  const {endpoint,choices} = requiredPackages(mode);
  const matched = known(catalogue?.models?.map(m => m.id) || [], choices);
  const choice = matched.find(item=>item.id===selected) || matched[0];
  const pack = catalogue?.models?.find(item=>item.id===choice?.id);
  const files = Array.isArray(pack?.files) ? pack.files.map(original => {
    const match=/^https:\/\/huggingface\.co\/([\w.-]+\/[\w.-]+)\/resolve\/([a-f0-9]{40})\/([^?]+)/i.exec(original.browser_url||'');
    const file=match&&!original.repo?{...original,repo:match[1],revision:match[2],remote_path:match[3]}:original;
    return (
    file.repo==='Comfy-Org/flux2-klein-9B' && file.remote_path==='split_files/vae/flux2-vae.safetensors' &&
    file.revision==='1138ce884c8e977cdacacbe779784fec4426bb3f' ? {...file,gated:false} : file
    );
  }) : [];
  const absent = files.filter(file => !file.installed && !file.incomplete);
  const wrong = files.filter(file => !!file.incomplete);
  const pendingBytes = absent.reduce((total,item)=>total + Math.max(0,Number(item.size_bytes)||0),0);
  const cachedPartial = endpoint === paintoutModels ? absent.reduce((total,item)=>total +
    Math.min(Math.max(0,Number(item.partial_bytes)||0), Math.max(0,Number(item.size_bytes)||0)),0) : 0;
  const error = pack?.error || (endpoint && !choice ? 'Model catalogue unavailable. Restart ComfyUI or check the model folder permissions.' : '');
  return {endpoint, choices:matched, choice, pack, files, absent, wrong, pendingBytes, cachedPartial, error,
    downloadable: !error && pendingBytes > 0 && !wrong.length && absent.every(file => Number(file.size_bytes) > 0)};
}

// These are basic SDR checks, without a source. The video editor checks the
// full compiled graph again once media, timing and optional features are chosen.
export function coreVideoRequirements(mode, info, packageId) {
  let required;
  if (mode === 'director') {
    const useVideo = packageId?.startsWith('h3_reference_core');
    required = directorAvailability(info,{engine:'h3',timedGuides:!useVideo,steps:packageId?.endsWith('_full')?40:10,frames:73,fps:24,
      clips:[useVideo?{kind:'video',startFrame:0,endFrame:24,asset:{file:'sample.mp4'}}:
        {kind:'image',startFrame:0,endFrame:1,asset:{file:'sample.png'}}]});
  } else if (mode === 'remove') {
    required = paintoutAvailability(info, packageId==='full'?'full':'targeted', {colourPipeline:'sdr_sdr'});
  } else {
    const engine = packageId?.startsWith('h3') ? 'h3' : 'ltx';
    required = rippleStudioAvailability(info,engine,{steps:packageId?.endsWith('_full')?40:10,plateH3TimedGuide:packageId?.startsWith('h3_ripple_fill'),plateH3Fill:packageId?.startsWith('h3_plate_fill')||packageId?.startsWith('h3_ripple_fill'),plateAction:mode});
  }
  const missingFiles = required.missing.filter(fileName);
  const missingNodes = required.missing.filter(value => !fileName(value));
  if (mode==='remove'&&packageId==='mask') {
    const nodes=['SAM3_Detect','SAM3_VideoTrack','SAM3_TrackToMask'].filter(name=>!info?.[name]);
    return {ready:!nodes.length,missingFiles:[],missingNodes:nodes,
      issues:['SAM 3.1 is used to track masks across frames. An imported mask video or a static mask does not need it.']};
  }
  return {...required, missingFiles, missingNodes:[...new Set(missingNodes)]};
}

export function groupedSetup(missingNodes) {
  // Existing availability helpers occasionally return diagnostics, not bare
  // node IDs. Classify only known specific diagnostics; never guess a pack.
  const strings = missingNodes.map(name => {
    if (name === 'Current ComfyUI-LTXVideo guide nodes') return 'LTXAddVideoICLoRAGuideAdvanced';
    if (name === 'LTX linear_quadratic scheduler' || name === 'minimax text support') return 'KSampler';
    return name.replace(/ \(restart ComfyUI after updating\)$/, '');
  });
  return groupMissingNodes(strings);
}

export function safeSetupError(error) {
  return String(error?.message || error || 'Model setup could not complete.').replace(/hf_[\w-]+/g,'[token hidden]')
    .replace(/Bearer\s+\S+/gi,'Bearer [hidden]');
}
