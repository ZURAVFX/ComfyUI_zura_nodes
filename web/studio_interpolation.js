import {AlphaWorkspace} from './studio_alpha.js';

const FILM = 'film_net_fp16.safetensors';
const nodes = ['ZuraInterpolationSource','FrameInterpolationModelLoader','FrameInterpolate','ZuraSaveInterpolation'];
const maxFrames = 145;
const maxPixels = 250_000_000;
const fpsLimit = 120;
const frameBudget=(width,height,multiplier)=>Math.min(maxFrames,Math.floor(maxPixels/(width*height*multiplier)));

export function interpolationAvailability(info = {}) {
  const missing = nodes.filter(name => !info[name]);
  const field = info.FrameInterpolationModelLoader?.input?.required?.model_name;
  const weights = Array.isArray(field?.[0]) ? field[0] : field?.[1]?.options || [];
  const weightsPath = weights.find(file => typeof file === 'string' && file.split(/[\\/]/).at(-1) === FILM);
  if (info.FrameInterpolationModelLoader && !weightsPath) missing.push(FILM);
  return {ready: Boolean(weightsPath) && !missing.length, missing, weightsPath};
}

export function interpolationValidation(c) {
  if (!c.source) return 'Add a source video.';
  if (!Number.isInteger(c.startFrame) || c.startFrame < 0 || !Number.isInteger(c.frameCount) ||
      c.frameCount < 2 || c.frameCount > maxFrames || c.startFrame + c.frameCount > c.sourceFrames)
    return 'Select 2 to 145 frames within the source clip.';
  if (!Number.isInteger(c.multiplier) || c.multiplier < 2 || c.multiplier > 16 || typeof c.multiplyFPS !== 'boolean')
    return 'Choose a multiplier from 2× to 16× and an output frame rate.';
  if (!Number.isFinite(c.sequenceFps) || c.sequenceFps < 1 || c.sequenceFps * (c.multiplyFPS ? c.multiplier : 1) > fpsLimit)
    return 'The output exceeds 120 fps. Lower the multiplier or keep source FPS.';
  if (![c.sourceWidth,c.sourceHeight].every(n=>Number.isInteger(n)&&n>=64))
    return 'Choose a source at least 64 pixels wide and high.';
  const budget=frameBudget(c.sourceWidth,c.sourceHeight,c.multiplier);
  if(c.frameCount>budget)return budget>=2
    ? `At ${c.sourceWidth} × ${c.sourceHeight} and ${c.multiplier}×, select up to ${budget} frames to fit the memory budget.`
    : 'This multiplier cannot fit two source frames in the memory budget. Lower the multiplier or use a smaller video.';
  return '';
}

export function buildInterpolationGraph(c, weightsPath = FILM) {
  const error = interpolationValidation(c);
  if (error) throw Error(error);
  const node = (class_type, title, inputs) => ({class_type,inputs,_meta:{title}});
  return {
    source: node(nodes[0], 'Read source frames and timing', {
      source_path:c.source,start_frame:c.startFrame,frame_count:c.frameCount,
      multiplier:c.multiplier,multiply_fps:c.multiplyFPS,
    }),
    model: node(nodes[1], 'Load FILM', {model_name:weightsPath}),
    interpolate: node(nodes[2], 'Interpolate source frames', {interp_model:['model',0],images:['source',0],multiplier:c.multiplier}),
    save: node(nodes[3], 'Save exact-rate MP4', {images:['interpolate',0],selection:['source',1],filename_prefix:'ZURA STUDIO/interpolation/FILM'}),
  };
}

const formatFPS = fps => Number(fps.toFixed(3)).toString();

export class InterpolationWorkspace extends AlphaWorkspace {
  constructor(owner) {
    super(owner,{key:'zura-frame-interpolation-v1',title:'Frame interpolation',kind:'interpolation'});
    this.page.classList.add('zinterp-page');
    this.$('empty').innerHTML='<strong>Interpolate a video</strong><span>Add a clip to generate frames between the originals.</span>';
    this.$('video').parentElement.setAttribute('aria-label','Source and interpolated video previews');
    this.$('view').setAttribute('aria-label','Preview');
    this.$('view').innerHTML='<option value="source">Source</option><option value="preview">Interpolated video</option>';
    this.$('bar').setAttribute('aria-label','Frame interpolation progress');
    this.$('scale').closest('label').hidden=true;
    this.page.querySelector('.zalpha-model').textContent='FILM';
    this.page.querySelector('.zalpha-description').textContent='Source FPS creates slow motion and slows the audio to match. Multiplied FPS keeps the original duration and audio speed.';
    const options = this.page.ownerDocument.createElement('div');
    options.className = 'zc-prompt-tools';
    options.innerHTML = '<label class="zc-tool">Multiplier <select data-multiplier aria-label="Interpolation multiplier">'+
      Array.from({length:15},(_,i)=>`<option value="${i+2}">${i+2}×</option>`).join('')+
      '</select></label><label class="zc-tool">Output FPS <select data-output-fps aria-label="Output frame rate">'+
      '<option value="multiply">Multiplied FPS</option><option value="source">Source FPS</option></select></label>';
    const fit=this.page.ownerDocument.createElement('button');
    fit.type='button';fit.className='zc-tool';fit.dataset.fitRange='';fit.hidden=true;
    fit.onclick=()=>{
      if(!this.source||this.busy())return;
      const c=this.config(),count=frameBudget(c.sourceWidth,c.sourceHeight,c.multiplier);
      if(count<2||count>=c.frameCount)return;
      this.$('count').value=String(count);this.setFrameRange();
    };
    options.append(fit);this.$('size').before(options);
    options.onchange=()=>{
      if(this.busy())return;
      this.state.multiplier=Number(this.$('multiplier').value);
      this.state.multiplyFPS=this.$('output-fps').value==='multiply';
      this.message('');this.save();this.render();
    };
    this.$('exports').innerHTML='<a data-download-result download>Save interpolated MP4</a>';
    this.render();
  }
  initialFrameCount(frames){
    const limit=frameBudget(this.source.width,this.source.height,this.state.multiplier??2);
    return Math.min(frames,49,Math.max(2,limit));
  }
  sourceOptions(){return {...super.sourceOptions(),multiplier:this.state.multiplier??2,multiplyFPS:this.state.multiplyFPS??true};}
  config(){return {...super.config(),...this.sourceOptions(),processingScale:1};}
  runLabel(){return 'Interpolating video';}
  actionLabel(){return 'Interpolate video';}
  validation(config){return interpolationValidation(config);}
  buildGraph(config){return buildInterpolationGraph(config,this.availability?.weightsPath);}
  parseOutput(entry,config){
    const file=entry?.outputs?.save?.videos?.find(value=>value?.type==='output'&&/\.mp4$/i.test(value.filename));
    return file?{preview:file,file,config}:null;
  }
  resultMessage(){return 'Interpolated video ready to save.';}
  async checkModels(){
    const revision=++this.modelRevision;
    try{
      const entries=await Promise.all(nodes.map(async name=>[name,(await this.fetch('/object_info/'+name))?.[name]]));
      if(this.disposed||revision!==this.modelRevision)return null;
      this.availability=interpolationAvailability(Object.fromEntries(entries));
      this.modelDownloads.setMissingContext('interpolation_film',this.availability.missing);
      this.$('model-downloads').hidden=this.availability.ready;
      this.render();return this.availability;
    }catch(error){
      if(!this.disposed&&revision===this.modelRevision){
        this.availability=null;this.message('Could not check FILM setup. Reconnect to ComfyUI and try again.');this.render();
      }
      return null;
    }
  }
  renderExports(){
    const file=this.result?.file, link=this.$('download-result');
    if(!link)return;
    this.$('exports').hidden=!file;
    if(file){link.href=this.fileURL(file);link.download=file.filename;link.textContent=this.result?.config?.sharedInterpolation?'Save interpolated ProRes MOV':'Save interpolated MP4';}
    else link.removeAttribute('href');
  }
  render(){
    super.render();
    const multiplier=this.$('multiplier'), mode=this.$('output-fps');
    if(!multiplier||!mode)return;
    const c=this.config(), busy=this.busy();
    multiplier.value=String(c.multiplier);mode.value=c.multiplyFPS?'multiply':'source';
    multiplier.disabled=mode.disabled=busy;
    this.$('status').hidden=!this.$('status').textContent;
    const limit=this.source?frameBudget(c.sourceWidth,c.sourceHeight,c.multiplier):0;
    const fit=this.$('fit-range');
    fit.hidden=!this.source||limit<2||c.frameCount<=limit;
    fit.textContent=`Use ${limit} frames`;fit.disabled=busy;
    if(this.source){
      this.$('full-clip').hidden=c.sourceFrames>limit;
      this.$('count').min='2';this.$('count').max=String(Math.min(c.sourceFrames-c.startFrame,limit));
      this.$('selection-range').textContent=`${c.frameCount} frames · ${(c.frameCount/c.sequenceFps).toFixed(2)}s`;
    }
    this.$('size').textContent=this.source&&!this.validation(c)
      ? `${c.sourceWidth} × ${c.sourceHeight} · ${formatFPS(c.sequenceFps*(c.multiplyFPS?c.multiplier:1))} fps · ${(c.frameCount/c.sequenceFps*(c.multiplyFPS?1:c.multiplier)).toFixed(2)} s`
      : '';
  }
}
