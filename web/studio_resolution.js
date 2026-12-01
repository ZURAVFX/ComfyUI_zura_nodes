// Studio's configurable 4K canvas budget, not a model training limit.
// Native model nodes accept larger sizes; high-resolution renders need more memory.
import {SOURCE_MODEL_LIMITS,sourceModelRaster} from './source_model_resolution.js';
import {isStudioOpenAI,OPENAI_RASTER,studioOpenAIRaster} from './studio_openai.js';

export const VIDEO_CANVAS_LIMITS=Object.freeze({minDimension:256,maxDimension:4096,maxPixels:8_388_608});
export const megapixelMaximum=cap=>Math.floor(cap.maxPixels/1e6/.05)*.05;
/** Largest useful source-aspect working raster under an explicit MP ceiling.
 * Source mode keeps the existing outward grid alignment. A limit never enlarges
 * either source axis; the original raster is retained for inverse restoration.
 */
export function sourceMegapixelLimit(sourceWidth,sourceHeight,megapixels=0,{step=64,min=64,max=4096}={}){
  const width=Number(sourceWidth),height=Number(sourceHeight),limit=Number(megapixels||0);
  if(![width,height].every(n=>Number.isInteger(n)&&n>0)||!Number.isFinite(limit)||limit<0||limit>16)throw Error('Choose a valid source size and megapixel limit.');
  if(!limit){const size={width:Math.max(min,Math.ceil(width/step)*step),height:Math.max(min,Math.ceil(height/step)*step)};if(Math.max(size.width,size.height)>max)throw Error('Choose a megapixel limit for footage larger than the model canvas.');return size;}
  const maxWidth=Math.floor(Math.min(width,max)/step)*step,maxHeight=Math.floor(Math.min(height,max)/step)*step,pixels=Math.floor(limit*1e6),minimum=Math.ceil(min/step)*step,candidates=[];
  for(let w=minimum;w<=maxWidth;w+=step)for(let h=minimum;h<=maxHeight;h+=step)if(w*h<=pixels)candidates.push({width:w,height:h,pixels:w*h,error:Math.abs(Math.log((w/h)/(width/height)))});
  if(!candidates.length)throw Error('This source and limit are smaller than the model grid. Choose Source size or a larger limit.');
  const largest=Math.max(...candidates.map(size=>size.pixels));
  // Prefer source aspect among similarly sized canvases instead of selecting a
  // tiny exact-ratio raster or a full-budget canvas with visibly wrong framing.
  const selected=candidates.filter(size=>size.pixels>=largest*.8).sort((a,b)=>a.error-b.error||b.pixels-a.pixels)[0];
  return {width:selected.width,height:selected.height};
}
// Shared size maths and editing behaviour for every Studio composer.
export function resolutionSize(ratio, megapixels, {step=32,min=256,max=1536,maxPixels=Infinity}={}) {
  const pixels=Math.min(Number(megapixels)*1e6,maxPixels);
  if(!(ratio>0&&pixels>0))throw new Error('Choose a valid image size.');
  const snap=n=>Math.max(min,Math.min(max,Math.round(n/step)*step));
  let width=snap(Math.sqrt(pixels*ratio)),height=snap(Math.sqrt(pixels/ratio));
  while(width*height>maxPixels){if(width>=height&&width>min)width-=step;else if(height>min)height-=step;else break;}
  return {width,height};
}

// Text inputs allow clearing, selecting and replacing a complete number. Only
// commit on blur/Enter; never rewrite a partial value during an input event.
export function selectNumberOnFocus(input) {
  let selectOnRelease=false;
  input.addEventListener('focus',()=>{selectOnRelease=true;input.select?.();});
  input.addEventListener('mouseup',e=>{if(selectOnRelease){e.preventDefault();input.select?.();selectOnRelease=false;}});
}
export function editableDimension(input, commit, limits=()=>({step:32,min:256,max:1536})) {
  input.type='text';input.inputMode='numeric';input.setAttribute('inputmode','numeric');input.autocomplete='off';input.spellcheck=false;
  let previous=input.value,edited=false;
  selectNumberOnFocus(input);input.addEventListener('focus',()=>{previous=input.value;});
  input.addEventListener('input',e=>{e.stopImmediatePropagation();edited=true;input.removeAttribute('aria-invalid');},true);
  const finish=({onlyEdited=false}={})=>{
    if(onlyEdited&&!edited)return true;
    const raw=input.value.trim(),cap=limits(),n=Number(raw);
    if(!/^\d+$/.test(raw)||!Number.isSafeInteger(n)){input.setAttribute('aria-invalid','true');return false;}
    input.value=String(Math.max(cap.min,Math.min(cap.max,Math.round(n/cap.step)*cap.step)));
    const changed=input.value!==previous;
    previous=input.value;edited=false;input.removeAttribute('aria-invalid');if(changed)commit();return true;
  };
  input.addEventListener('change',e=>{e.stopImmediatePropagation();finish();},true);
  input.addEventListener('blur',()=>{if(input.value!==previous)finish();});
  input.addEventListener('keydown',e=>{e.stopPropagation();if(e.key==='Enter'){e.preventDefault();finish();}if(e.key==='Escape'){e.preventDefault();input.value=previous;edited=false;input.removeAttribute('aria-invalid');}});
  input.commitDimension=finish;
}

export function megapixelSlider(select,{min=.25,max=megapixelMaximum(VIDEO_CANVAS_LIMITS),step=.05,value=select.value}={}) {
  const input=select.ownerDocument.createElement('input');input.type='range';input.id=select.id;input.min=min;input.max=max;input.step=step;input.value=value||1;input.setAttribute('aria-label','Megapixels');
  const output=select.ownerDocument.createElement('output');output.className='zc-resolution-readout';output.setAttribute('for',input.id);output.setAttribute('aria-live','polite');
  const handler=select.onchange;
  select.replaceWith(input);input.after(output);
  const update=()=>{output.textContent=`${Number(input.value).toFixed(2)} MP`;input.setAttribute('aria-valuetext',output.textContent);};
  input.oninput=()=>{update();handler?.call(input);};input.onchange=input.oninput;input.updateReadout=update;update();return input;
}

export const RESOLUTION_SHAPES=[['source_size','Use source resolution',null],['source','Match source proportions',null],['landscape','Widescreen · 16:9',16/9],['portrait','Portrait · 9:16',9/16],['square','Square · 1:1',1],['standard','Landscape · 4:3',4/3],['vertical','Portrait · 3:4',3/4],['custom','Custom dimensions',null]];
export function sourceResolution(width,height,cap){
  if(!(width>0&&height>0))return null;
  return sourceModelRaster({width,height},{quantum:cap.step,minDimension:cap.min,
    maxDimension:cap.max,maxPixels:cap.maxPixels,label:'Selected video model'});
}
export function resolutionMarkup(prefix,shapes=RESOLUTION_SHAPES,title='Resolution'){return `<div class="zc-resolution-header"><strong>${title}</strong><output id="${prefix}-dimensions" class="zc-resolution-dimensions" aria-live="polite"></output></div><label class="zc-resolution-field"><span>Size</span><select id="${prefix}-shape">${shapes.map(([id,label])=>`<option value="${id}">${label}</option>`).join('')}</select></label><label class="zc-resolution-field zc-resolution-mp" id="${prefix}-mp-setting"><span class="zc-resolution-field-heading"><span>Megapixels</span><output id="${prefix}-mp-label" class="zc-resolution-readout"></output></span><input id="${prefix}-mp" type="range" min="0.25" max="8.35" step="0.05" value="1"/></label><div class="zf-dimensions" id="${prefix}-custom"><label>Width (px)<input id="${prefix}-width" value="1280"/></label><label>Height (px)<input id="${prefix}-height" value="720"/></label></div><p class="zc-resolution-hint" id="${prefix}-hint"></p>`;}

export class ResolutionPicker {
  constructor(details,{prefix,cap,change,shapes=RESOLUTION_SHAPES,title='Output resolution',minMegapixels=.25}){
    this.summary=details.querySelector('summary');
    const panel=details.querySelector('.zc-tool-panel');
    panel.innerHTML=resolutionMarkup(prefix,shapes,title);
    this.$=id=>panel.querySelector('#'+prefix+'-'+id);
    this.$('shape').onchange=()=>change({shape:this.$('shape').value});
    const slider=this.$('mp');
    slider.min=String(minMegapixels);
    slider.max=String(megapixelMaximum(cap));
    slider.oninput=()=>{this.$('mp-label').textContent=Number(slider.value).toFixed(2)+' MP';};
    slider.onchange=()=>change({megapixels:Number(slider.value)});
    for(const id of ['width','height'])editableDimension(this.$(id),()=>change({width:Number(this.$('width').value),height:Number(this.$('height').value)}),()=>cap);
  }
  sync(choice,size,{busy=false,hint='',locked=false}={}){
    const label=size?`${size.width} × ${size.height}`:'Resolution';
    this.summary.textContent=label;
    this.$('dimensions').textContent=size?label+' px':'';
    this.$('shape').value=choice.shape;
    this.$('mp').value=choice.megapixels;
    this.$('mp-label').textContent=(size?size.width*size.height/1e6:choice.megapixels).toFixed(2)+' MP';
    this.$('mp-setting').hidden=['source_size','custom'].includes(choice.shape);
    this.$('custom').hidden=choice.shape!=='custom';
    for(const id of ['width','height']){
      this.$(id).value=choice.shape==='custom'?choice[id]:size?.[id]||choice[id];
    }
    for(const id of ['shape','mp','width','height'])this.$(id).disabled=busy||locked;
    this.$('hint').textContent=hint;
  }
}

/** Uses actual pipeline controls; fixed recipes expose their supported sizes. */
export class VideoResolutionControl {
  constructor(studio,panel){
    this.studio=studio;this.panel=panel;panel.innerHTML=resolutionMarkup('zvr');
    this.$=id=>panel.querySelector('#zvr-'+id);
    const delivery=panel.ownerDocument.createElement('label');
    delivery.className='gs-checkbox';
    this.returnSource=panel.ownerDocument.createElement('input');
    this.returnSource.type='checkbox';
    this.returnSource.onchange=()=>{studio.config.relight_return_source_resolution=this.returnSource.checked;this.commit();};
    delivery.append(this.returnSource,'Return at source resolution');
    this.$('hint').before(delivery);
    this.$('shape').onchange=()=>{this.apply();this.commit();};this.$('mp').oninput=()=>this.apply();this.$('mp').onchange=()=>this.commit();
    for(const key of ['width','height'])editableDimension(this.$(key),()=>{this.apply(true);this.commit();},()=>this.context().cap);
  }
  context(){
    const s=this.studio,c=s.config,source=s.source||{},ratio=(source.width||16)/(source.height||9),opening=s.composerStage()!=='video',camera=c.workflow_mode==='camera',relight=c.workflow_mode==='relight';
    const exact=opening||camera||relight;
    const openingLimits=s.modelStatus?.opening_models?.[c.opening_model||'klein9b']?.raster_limits;
    const apiImage=isStudioOpenAI(c.opening_model);
    const openingMax=Number(openingLimits?.max_pixels)||(apiImage?OPENAI_RASTER.maxPixels:SOURCE_MODEL_LIMITS.maxPixels);
    const openingMaxDimension=Number(openingLimits?.max_dimension)||(apiImage?OPENAI_RASTER.maxDimension:SOURCE_MODEL_LIMITS.maxDimension);
    const openingStep=Number(openingLimits?.size_step)||(['qwen21','ph3'].includes(c.opening_model)?32:16);
    const largeRelight=relight&&!opening&&c.relight_engine==='wan21'&&s.modelStatus?.wan21_relight_max_pixels>=8_388_608;
    const cap=camera?{step:32,min:128,max:1280,maxPixels:1280*1280}:opening?{step:openingStep,min:SOURCE_MODEL_LIMITS.minDimension,max:openingMaxDimension,maxPixels:openingMax}:largeRelight?{step:16,min:256,max:4096,maxPixels:8_388_608}:{step:16,min:256,max:1920,maxPixels:1920*1088};
    return {s,c,source,ratio,opening,camera,relight,exact,cap,apiImage,key:camera?'camera':opening?'opening':'relight'};
  }
  apply(custom=false){
    const x=this.context(),shape=this.$('shape').value,mp=Number(this.$('mp').value);
    if(x.s.busy||x.s.project?.phase==='working')return;
    if(!x.exact){
      const choices=[...x.s.$('resolution').options].filter(o=>!o.disabled&&!o.hidden&&o.value!=='1920-enhanced');
      const edge=Math.sqrt(mp*1e6*Math.max(x.ratio,1/x.ratio));
      if(choices.length)x.s.$('resolution').value=choices.reduce((a,b)=>Math.abs(Number(a.value)-edge)<Math.abs(Number(b.value)-edge)?a:b).value;
      x.s.config.resolution=Number(x.s.$('resolution').value);this.sync();return;
    }
    const ratio=shape==='custom'?(x.c[x.key+'_width']/x.c[x.key+'_height']||x.ratio):RESOLUTION_SHAPES.find(p=>p[0]===shape)?.[2]||x.ratio;
    let size;
    if(shape==='source_size'){
      try{
        size=x.opening&&!x.camera
          ?startingImageSourceSize(x)
          :sourceResolution(x.source.width,x.source.height,x.cap);
      }catch(error){
        this.$('hint').textContent=error.message;
        return;
      }
    }else size=custom?{width:Number(this.$('width').value),height:Number(this.$('height').value)}:resolutionSize(ratio,mp,x.cap);
    if(!size){this.$('hint').textContent='Add a source video to use its resolution.';return;}
    if([size.width,size.height].some(n=>!Number.isInteger(n)||n<x.cap.min||n>x.cap.max||n%x.cap.step)){this.$('hint').textContent=`Enter both dimensions in multiples of ${x.cap.step}.`;return;}
    if(size.width*size.height>x.cap.maxPixels){this.$('hint').textContent='Reduce the dimensions to fit this model’s pixel limit.';return;}
    if(custom)this.$('shape').value='custom';
    Object.assign(x.c,{[x.key+'_width']:size.width,[x.key+'_height']:size.height,[x.key+'_shape']:this.$('shape').value,[x.key+'_megapixels']:mp});
    this.$('width').value=size.width;this.$('height').value=size.height;this.sync();
  }
  commit(){this.studio.$('resolution').dispatchEvent(new this.panel.ownerDocument.defaultView.Event('change',{bubbles:true}));}
  sync(){
    const x=this.context(),busy=x.s.busy||x.s.project?.phase==='working';
    this.returnSource.parentElement.hidden=!x.relight||x.opening;
    this.returnSource.checked=!!x.c.ae_frame_contract||x.c.relight_return_source_resolution!==false;
    this.returnSource.disabled=busy||!!x.c.ae_frame_contract||!x.source.width;
    const sourceWidth=x.source.width||1280,sourceHeight=x.source.height||720;
    const fallback=x.camera?{width:768,height:448}:x.opening?resolutionSize(x.ratio,1,x.cap):{width:Math.max(256,Math.round(sourceWidth*1280/Math.max(sourceWidth,sourceHeight)/16)*16),height:Math.max(256,Math.round(sourceHeight*1280/Math.max(sourceWidth,sourceHeight)/16)*16)};
    const requestedShape=x.c[x.key+'_shape']||(x.opening?'source_size':'source');
    let sourceSize=null,sourceError='';
    if(x.exact&&requestedShape==='source_size'){
      if(x.opening&&!x.camera){
        try{sourceSize=startingImageSourceSize(x);}
        catch(error){sourceError=error.message;}
      }else{
        try{sourceSize=sourceResolution(x.source.width,x.source.height,x.cap);}
        catch(error){sourceError=error.message;}
      }
    }
    if(sourceSize)Object.assign(x.c,{[x.key+'_width']:sourceSize.width,[x.key+'_height']:sourceSize.height});
    const size=x.exact?(sourceSize||{width:x.c[x.key+'_width']||fallback.width,height:x.c[x.key+'_height']||fallback.height}):resolutionSize(x.ratio,(Number(x.c.resolution)||1280)**2/Math.max(x.ratio,1/x.ratio)/1e6,{step:x.c.engine==='wan2'?16:64,min:64,max:1920});
    if(this.nativeQuality)this.nativeQuality.hidden=x.exact;
    this.$('mp').max=x.camera?1.6:x.opening?megapixelMaximum(x.cap):x.exact&&x.cap.maxPixels>3e6?8.35:x.exact?2:2.1;
    this.$('mp').value=x.exact?(x.c[x.key+'_megapixels']??size.width*size.height/1e6):size.width*size.height/1e6;
    this.$('mp-label').textContent=`${(size.width*size.height/1e6).toFixed(2)} MP`;
    this.$('shape').value=x.exact?requestedShape:'source';this.$('shape').disabled=busy||!x.exact;
    const sourceOption=this.$('shape').querySelector('option[value="source_size"]');sourceOption.disabled=!(x.opening||x.camera||x.relight&&!x.opening)||!(x.source.width>=2&&x.source.height>=2&&x.source.width<=16384&&x.source.height<=16384);
    this.$('mp-setting').hidden=this.$('shape').value==='source_size'||this.$('shape').value==='custom';
    this.$('custom').hidden=this.$('shape').value!=='custom';
    for(const key of ['width','height']){const field=this.$(key);if(field!==this.panel.ownerDocument.activeElement)field.value=size[key];field.disabled=busy;}
    this.$('mp').disabled=busy||(!x.exact&&(x.c.engine==='wan2'||x.c.h3_head_swap));
    const returnsOriginal=x.source.width&&(x.opening&&!x.camera||x.relight&&!x.opening&&this.returnSource.checked);
    const output=returnsOriginal?{width:sourceWidth,height:sourceHeight}:size;
    this.$('dimensions').textContent=`${output.width} × ${output.height} px`;
    const sourceHint=sourceSize?(x.opening
      ?(sourceSize.width===sourceWidth&&sourceSize.height===sourceHeight
        ?'Processing matches the source.'
        :`Processing is stretched up to the model grid. Generated at ${sourceSize.width} × ${sourceSize.height}, then restored to ${sourceWidth} × ${sourceHeight}.`)
      :this.returnSource.checked
        ?`${size.width===sourceWidth&&size.height===sourceHeight?'Output matches the source.':'Output is restored to the exact source raster.'} ${size.width===output.width&&size.height===output.height?'':`Generated at ${size.width} × ${size.height} on Wan’s ${x.cap.step}-pixel grid.`}`
        :`Output uses the ${size.width} × ${size.height} working raster.`):'';
    this.$('hint').textContent=sourceError?sourceError:x.camera?`Camera still and video use ${size.width} × ${size.height}. Images are fitted without stretching${sourceSize&&(size.width!==sourceWidth||size.height!==sourceHeight)?'; source size adjusted for H3':''}.`:sourceSize?`${sourceHint}${size.width*size.height>1920*1088?' High resolutions need more memory and may be slower.':''}`.trim():x.opening?`Image generation · ${x.cap.step}-pixel grid. Saved frame stays ${sourceWidth} × ${sourceHeight}.${size.width*size.height>2e6?' High resolution needs more memory and may be slower.':''}`:x.exact?`Wan 2.1 · ${size.width} × ${size.height} processing. ${size.width*size.height>1920*1088?'High resolutions need more memory.':''}`.trim():'The slider selects supported native sizes for this workflow.';
    return output;
  }
}

function startingImageSourceSize({source,cap,apiImage}){
  if(apiImage)return studioOpenAIRaster(source.width,source.height);
  return sourceModelRaster(source,{quantum:cap.step,minDimension:cap.min,maxDimension:cap.max,maxPixels:cap.maxPixels,label:'Selected starting-image model'});
}
