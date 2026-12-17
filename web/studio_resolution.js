// Studio's configurable 4K canvas budget, not a model training limit.
// Native model nodes accept larger sizes; high-resolution renders need more memory.
import {SOURCE_MODEL_LIMITS,sourceModelRaster,fitRatioRaster} from './source_model_resolution.js';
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
  const pixels=Math.floor(limit*1e6);
  return fitRatioRaster(width/height,pixels,{step,min,maxWidth:Math.min(width,max),
    maxHeight:Math.min(height,max),maxPixels:pixels,ceiling:true});
}
// Shared size maths and editing behaviour for every Studio composer.
export function resolutionSize(ratio, megapixels, cap={}) {
  const step=cap.step??cap.dimensionStep??32,min=cap.min??cap.minDimension??256,max=cap.max??cap.maxDimension??1536;
  return fitRatioRaster(Number(ratio),Number(megapixels)*1e6,{step,min,maxWidth:max,maxHeight:max,maxPixels:cap.maxPixels??Infinity});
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
  input.hasDimensionEdit=()=>edited;
}

export function megapixelSlider(select,{min=.25,max=megapixelMaximum(VIDEO_CANVAS_LIMITS),step=.05,value=select.value}={}) {
  const input=select.ownerDocument.createElement('input');input.type='range';input.id=select.id;input.min=min;input.max=max;input.step=step;input.value=value||1;input.setAttribute('aria-label','Megapixels');
  const output=select.ownerDocument.createElement('output');output.className='zc-resolution-readout';output.setAttribute('for',input.id);output.setAttribute('aria-live','polite');
  select.closest('label')?.classList.add('zc-mp-field');
  const handler=select.onchange;
  select.replaceWith(input);input.after(output);
  const update=()=>{output.textContent=`${Number(input.value).toFixed(2)} MP`;input.setAttribute('aria-valuetext',output.textContent);};
  input.oninput=()=>{update();handler?.call(input);};input.onchange=input.oninput;input.updateReadout=update;update();return input;
}

export const RESOLUTION_SHAPES=[['source_size','Source size',null],['source','Match source ratio',null],['landscape','Widescreen · 16:9',16/9],['portrait','Portrait · 9:16',9/16],['square','Square · 1:1',1],['standard','Landscape · 4:3',4/3],['vertical','Portrait · 3:4',3/4],['custom','Custom dimensions',null]];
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
    const readout=()=>{
      const text=Number(slider.value).toFixed(2)+' MP';
      this.$('mp-label').textContent=text;slider.setAttribute('aria-valuetext',text);
    };
    this.updateMegapixels=readout;
    slider.oninput=()=>{this.adjustingMegapixels=true;readout();};
    slider.onchange=()=>{this.adjustingMegapixels=false;change({megapixels:Number(slider.value)});};
    slider.addEventListener('blur',()=>{this.adjustingMegapixels=false;});
    for(const id of ['width','height'])editableDimension(this.$(id),()=>change({width:Number(this.$('width').value),height:Number(this.$('height').value)}),()=>cap);
  }
  sync(choice,size,{busy=false,hint='',locked=false,sourceAvailable=true}={}){
    const waiting=!sourceAvailable&&['source','source_size'].includes(choice.shape);
    if(waiting)size=null;
    const label=size?`${size.width} × ${size.height}`:'Resolution';
    this.summary.textContent=label;
    this.$('dimensions').textContent=size?label+' px':'';
    this.$('shape').value=choice.shape;
    if(!this.adjustingMegapixels)this.$('mp').value=choice.megapixels;
    this.updateMegapixels();
    this.$('mp-setting').hidden=['source_size','custom'].includes(choice.shape);
    this.$('custom').hidden=choice.shape!=='custom';
    for(const id of ['width','height']){
      const field=this.$(id);
      if(choice.shape!=='custom'||field.ownerDocument.activeElement!==field){
        field.value=choice.shape==='custom'?choice[id]:size?.[id]||choice[id];
      }
    }
    for(const id of ['shape','mp','width','height'])this.$(id).disabled=busy||locked;
    if(waiting)this.$('mp').disabled=true;
    this.$('hint').textContent=hint||(waiting?'Add a source to see its resolution.':'');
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
    this.$('shape').onchange=()=>{if(this.apply()!==false)this.commit();};this.$('mp').oninput=()=>this.apply();this.$('mp').onchange=()=>this.commit();
    for(const key of ['width','height'])editableDimension(this.$(key),()=>{if(this.apply(true)!==false)this.commit();},()=>this.context().cap);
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
    if(x.s.busy||x.s.project?.phase==='working')return false;
    if(!x.opening && x.c.workflow_mode==='viewport' && x.c.engine==='h3'){
      const edge=Math.max(256,Math.min(1920,64*Math.round(Math.sqrt(mp*1e6*Math.max(x.ratio,1/x.ratio))/64)));
      const select=x.s.$('resolution');
      if(!Array.from(select.options).some(option=>Number(option.value)===edge)){
        select.querySelector('option[data-slider]')?.remove();
        const option=select.ownerDocument.createElement('option');
        option.value=String(edge);option.textContent=edge+' px';option.dataset.slider='true';select.append(option);
      }
      select.value=String(edge);x.c.resolution=edge;x.c.delivery_mode='native';
      this.viewportRequest={edge,mp,sourceWidth:x.source.width,sourceHeight:x.source.height};this.sync();return;
    }
    if(!x.exact){
      const choices=[...x.s.$('resolution').options].filter(o=>!o.disabled&&!o.hidden&&o.value!=='1920-enhanced');
      const edge=Math.sqrt(mp*1e6*Math.max(x.ratio,1/x.ratio));
      if(choices.length)x.s.$('resolution').value=choices.reduce((a,b)=>Math.abs(Number(a.value)-edge)<Math.abs(Number(b.value)-edge)?a:b).value;
      x.s.config.resolution=Number(x.s.$('resolution').value);this.sync();return;
    }
    if(!custom&&shape==='source'&&!(x.source.width>0&&x.source.height>0)){
      Object.assign(x.c,{[x.key+'_shape']:shape,[x.key+'_megapixels']:mp});
      this.sync();return;
    }
    const ratio=shape==='custom'?(x.c[x.key+'_width']/x.c[x.key+'_height']||x.ratio):RESOLUTION_SHAPES.find(p=>p[0]===shape)?.[2]||x.ratio;
    let size;
    if(!custom&&shape==='source_size'){
      try{
        size=x.opening&&!x.camera
          ?startingImageSourceSize(x)
          :sourceResolution(x.source.width,x.source.height,x.cap);
      }catch(error){
        this.$('hint').hidden=false;this.$('hint').textContent=error.message;
        return false;
      }
    }else if(custom||shape==='custom'){
      size={width:Number(this.$('width').value),height:Number(this.$('height').value)};
    }else size=startingOrVideoRaster(x,ratio,mp);
    if(!size){this.$('hint').hidden=false;this.$('hint').textContent='Add a source to use its dimensions.';return false;}
    if([size.width,size.height].some(n=>!Number.isInteger(n)||n<x.cap.min||n>x.cap.max||n%x.cap.step)){this.$('hint').hidden=false;this.$('hint').textContent=`Enter both dimensions in multiples of ${x.cap.step}.`;return false;}
    if(size.width*size.height>x.cap.maxPixels){this.$('hint').hidden=false;this.$('hint').textContent='Reduce the dimensions to fit this model’s pixel limit.';return false;}
    if(custom)this.$('shape').value='custom';
    Object.assign(x.c,{[x.key+'_width']:size.width,[x.key+'_height']:size.height,[x.key+'_shape']:this.$('shape').value,[x.key+'_megapixels']:mp});
    this.$('width').value=size.width;this.$('height').value=size.height;this.sync();
  }
  validateAction(action){
    const x=this.context();
    if(!x.source.width||!x.source.height||x.c[x.key+'_shape']!=='source_size')return;
    if(x.camera&&['create_look','design','animate'].includes(action)||x.relight&&!x.opening&&action==='animate')
      sourceResolution(x.source.width,x.source.height,x.cap);
    else if(x.opening&&x.s.lookMode!=='ready'&&['create_look','design'].includes(action))
      startingImageSourceSize(x);
  }
  commit(){this.studio.$('resolution').dispatchEvent(new this.panel.ownerDocument.defaultView.Event('change',{bubbles:true}));}
  sync(){
    const x=this.context(),busy=x.s.busy||x.s.project?.phase==='working';
    this.returnSource.parentElement.hidden=!x.relight||x.opening;
    this.returnSource.checked=!!x.c.ae_frame_contract||x.c.relight_return_source_resolution!==false;
    this.returnSource.disabled=busy||!!x.c.ae_frame_contract||!x.source.width;
    const sourceWidth=x.source.width||1280,sourceHeight=x.source.height||720;
    const hasSource=x.source.width>0&&x.source.height>0;
    const fallback=x.camera?{width:768,height:448}:x.opening?resolutionSize(x.ratio,1,x.cap):{width:Math.max(256,Math.round(sourceWidth*1280/Math.max(sourceWidth,sourceHeight)/16)*16),height:Math.max(256,Math.round(sourceHeight*1280/Math.max(sourceWidth,sourceHeight)/16)*16)};
    const storedSize=x.c[x.key+'_width']>0&&x.c[x.key+'_height']>0;
    const requestedShape=x.c[x.key+'_shape']||(storedSize?'custom':x.opening&&!x.camera?'source_size':'source');
    let sourceSize=null,sourceError='';
    if(hasSource&&x.exact&&requestedShape==='source_size'){
      if(x.opening&&!x.camera){
        try{sourceSize=startingImageSourceSize(x);}
        catch(error){sourceError=error.message;}
      }else{
        try{sourceSize=sourceResolution(x.source.width,x.source.height,x.cap);}
        catch(error){sourceError=error.message;}
      }
    }
    if(sourceSize)Object.assign(x.c,{[x.key+'_shape']:'source_size',[x.key+'_width']:sourceSize.width,[x.key+'_height']:sourceSize.height});
    // A ratio is a live source relationship. Re-resolve it after a new shot
    // or model is selected; explicit dimensions from older drafts stay fixed.
    if(hasSource&&x.exact&&requestedShape==='source'){
      const savedMP=Number(x.c[x.key+'_megapixels']);
      const mp=Number.isFinite(savedMP)&&savedMP>0?savedMP:(x.camera ? .35 : x.opening ? 1 : .9);
      const matched=startingOrVideoRaster(x,x.ratio,mp);
      Object.assign(x.c,{[x.key+'_shape']:'source',[x.key+'_width']:matched.width,[x.key+'_height']:matched.height});
    }
    const viewport=!x.opening&&x.c.workflow_mode==='viewport'&&x.c.engine==='h3';
    const still=x.source.asset_kind==='image';
    const longSide=Math.max(sourceWidth,sourceHeight);
    const maxEdge=still?1920:Math.min(1920,longSide);
    const scale=Math.min(Number(x.c.resolution)||1280,maxEdge)/longSide;
    // Native video delivery uses Python's round-to-even on half-pixel ties.
    const scaled=n=>{
      const half=n*scale/2,lower=Math.floor(half);
      return Math.max(2,2*(half-lower===.5&&lower%2===0?lower:Math.round(half)));
    };
    const size=viewport?{width:scaled(sourceWidth),height:scaled(sourceHeight)}:x.exact?(sourceSize||{width:x.c[x.key+'_width']||fallback.width,height:x.c[x.key+'_height']||fallback.height}):resolutionSize(x.ratio,(Number(x.c.resolution)||1280)**2/Math.max(x.ratio,1/x.ratio)/1e6,{step:x.c.engine==='wan2'?16:64,min:64,max:1920});
    if(this.nativeQuality)this.nativeQuality.hidden=x.exact||viewport;
    this.$('mp').min=viewport ? .05 : .25;
    this.$('mp').max=viewport?Math.max(.05,Math.ceil(maxEdge**2/Math.max(x.ratio,1/x.ratio)/50000)*.05):x.camera?1.6:x.opening?megapixelMaximum(x.cap):x.exact&&x.cap.maxPixels>3e6?8.35:x.exact?2:2.1;
    if(!viewport||this.viewportRequest?.edge!==Number(x.c.resolution)||this.viewportRequest?.sourceWidth!==x.source.width||this.viewportRequest?.sourceHeight!==x.source.height)this.viewportRequest=null;
    this.$('mp').value=this.viewportRequest?.mp ?? (x.exact?(x.c[x.key+'_megapixels']??size.width*size.height/1e6):size.width*size.height/1e6);
    this.$('mp-label').textContent=`${(size.width*size.height/1e6).toFixed(2)} MP`;
    this.$('shape').value=x.exact?requestedShape:'source';this.$('shape').disabled=busy||!x.exact;
    this.$('shape').closest('label').hidden=!x.exact;
    this.$('dimensions').parentElement.hidden=!x.exact&&!viewport;
    const sourceOption=this.$('shape').querySelector('option[value="source_size"]');sourceOption.disabled=!(x.opening||x.camera||x.relight&&!x.opening)||!(x.source.width>=2&&x.source.height>=2&&x.source.width<=16384&&x.source.height<=16384);
    this.$('mp-setting').hidden=(!x.exact&&!viewport)||viewport&&(!hasSource||maxEdge<=256)||this.$('shape').value==='source_size'||this.$('shape').value==='custom';
    this.$('custom').hidden=this.$('shape').value!=='custom';
    for(const key of ['width','height']){const field=this.$(key);if(field!==this.panel.ownerDocument.activeElement)field.value=size[key];field.disabled=busy;}
    this.$('mp').disabled=busy||(!x.exact&&!viewport);
    const returnsOriginal=x.source.width&&(x.opening&&!x.camera||x.relight&&!x.opening&&this.returnSource.checked);
    const output=returnsOriginal?{width:sourceWidth,height:sourceHeight}:size;
    const needsSource=!hasSource&&(!x.exact||['source','source_size'].includes(requestedShape));
    this.$('dimensions').textContent=needsSource||(!x.exact&&!viewport)||sourceError?'':`${output.width} × ${output.height} px`;
    let hint='';
    if(needsSource)hint='Add a source to see its dimensions.';
    else if(sourceError)hint=sourceError;
    else if(viewport){
      const paddedWidth=Math.ceil(size.width/32)*32,paddedHeight=Math.ceil(size.height/32)*32;
      if(paddedWidth!==size.width||paddedHeight!==size.height)
        hint=`Processing ${paddedWidth} × ${paddedHeight}. ${still?'The source ratio is restored on output.':'Padding is removed on output.'}`;
    }else if(x.exact){
      if(size.width!==output.width||size.height!==output.height)
        hint=sourceSize?`Generated at ${size.width} × ${size.height}, then restored to ${output.width} × ${output.height}.`:`${size.width} × ${size.height} processing.`;
      else if(sourceSize)hint='Output matches the source.';
      else if(x.camera)hint='The camera still and video use the same size.';
      if(size.width*size.height>1920*1088)hint=[hint,'High resolutions need more memory.'].filter(Boolean).join(' ');
    }
    this.$('hint').textContent=hint;this.$('hint').hidden=!hint;
    return needsSource||sourceError?null:output;
  }
}

function startingOrVideoRaster(context,ratio,mp){
  const size=resolutionSize(ratio,mp,context.cap);
  return context.opening&&!context.camera&&context.apiImage?studioOpenAIRaster(size.width,size.height):size;
}

function startingImageSourceSize({source,cap,apiImage}){
  if(apiImage)return studioOpenAIRaster(source.width,source.height);
  return sourceModelRaster(source,{quantum:cap.step,minDimension:cap.min,maxDimension:cap.max,maxPixels:cap.maxPixels,label:'Selected starting-image model'});
}
