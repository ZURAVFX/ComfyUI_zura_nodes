export const STUDIO_OPENAI_MODELS = [
  {id:'openai_flare', name:'GPT Image 2.6 Flare', apiModel:'gpt-image-2.6-flare'},
  {id:'openai_sunburst', name:'GPT Image 2.6 Sunburst', apiModel:'gpt-image-2.6-sunburst'},
];
export const isStudioOpenAI = id => STUDIO_OPENAI_MODELS.some(m=>id===m.id || id===m.id+'edit');
export const OPENAI_RASTER = {sizeStep:16, maxDimension:3840, maxPixels:8_294_400, editAreaMaxPixels:8_294_400};
const minimumPixels=655_360;
export const OPENAI_QUALITIES = ['auto','low','medium','high','xhigh','max'];
const route = '/zura/openai_image/key';
const eventName = 'zura:openai-image-settings';

export function studioOpenAIRaster(width,height) {
  if(![width,height].every(n=>Number.isInteger(n)&&n>0))throw Error('Choose positive image dimensions.');
  const {sizeStep:step,maxDimension:max,maxPixels}=OPENAI_RASTER;
  if(width%step===0&&height%step===0&&Math.max(width,height)<=max&&
    Math.max(width,height)<=3*Math.min(width,height)&&width*height>=minimumPixels&&width*height<=maxPixels)
    return {width,height};
  const ratio=Math.max(1/3,Math.min(3,width/height)),area=Math.min(maxPixels,max**2*Math.min(ratio,1/ratio),Math.max(minimumPixels,width*height));
  let w=Math.floor(Math.sqrt(area*ratio)/step)*step,h=Math.floor(Math.sqrt(area/ratio)/step)*step;
  if(w>3*h)w=3*h;
  if(h>3*w)h=3*w;
  if(w*h<minimumPixels){
    if(w>=h)h=Math.ceil(minimumPixels/w/step)*step;
    else w=Math.ceil(minimumPixels/h/step)*step;
  }
  return {width:w,height:h};
}

export function studioOpenAIInputs({prompt, apiModel, size='Custom', width=1024, height=1024, quality='auto', background='opaque'}) {
  if(!OPENAI_QUALITIES.includes(quality)||!['auto','opaque','transparent'].includes(background))
    throw Error('Choose a supported OpenAI quality and background.');
  return {prompt,model:apiModel,task:'Auto',size,output_width:width,output_height:height,
    quality,background,output_format:'png',save_original:false,studio_api:true};
}

// Only non-secret display preferences are shared with new AE sessions.
export function studioAPIChoice(key,value){
  const choices=key==='quality'?OPENAI_QUALITIES:['opaque','transparent','auto'];
  const name='zura-openai-image-'+key;
  try{
    if(choices.includes(value))globalThis.localStorage?.setItem(name,value);
    const saved=globalThis.localStorage?.getItem(name);
    if(choices.includes(saved))return saved;
  }catch{}
  return key==='quality'?'auto':'opaque';
}

export function studioOpenAIBackgroundField(doc){
  const field=doc.createElement('label');
  field.hidden=true;
  field.innerHTML='<span>Output background</span><select aria-label="GPT image output background"><option value="opaque">Opaque</option><option value="transparent">Transparent</option><option value="auto">Auto</option></select>';
  field.title='With an edit area, the background choice applies inside your selection.';
  return field;
}

export class StudioOpenAISettings {
  constructor(panel, api, onChange) {
    this.api=api;this.onChange=onChange;this.state={source:'none',studio_enabled:false};
    this.doc=panel.ownerDocument;
    const section=this.doc.createElement('section');
    section.className='zc-openai-settings';
    section.innerHTML='<h3>OpenAI image API</h3><p>Flare and Sunburst use your OpenAI API credits. Prompts and reference images are sent to OpenAI. </p><label>OpenAI API key<input type="password" autocomplete="off" spellcheck="false" placeholder="Paste an API key" /></label><label class="gs-checkbox" data-openai-remember><input type="checkbox" checked /> Remember on this Windows account</label><div class="zc-output-actions"><button type="button" class="gs-quiet" data-save-key>Save key</button><button type="button" class="gs-quiet" data-clear-key>Remove key</button></div><label class="gs-checkbox"><input type="checkbox" data-enable-openai /> Enable GPT Image 2.6 models</label><p role="status" aria-live="polite"></p>';
    panel.append(section);
    this.key=section.querySelector('[type=password]');this.enable=section.querySelector('[data-enable-openai]');
    this.rememberRow=section.querySelector('[data-openai-remember]');this.remember=this.rememberRow.querySelector('input');
    this.save=section.querySelector('[data-save-key]');this.clear=section.querySelector('[data-clear-key]');
    this.status=section.querySelector('[role=status]');
    this.save.onclick=()=>void this.update('POST',{key:this.key.value.trim(),remember:this.remember.checked});
    this.clear.onclick=()=>void this.update('DELETE');
    this.enable.onchange=()=>void this.update('PUT',{enabled:this.enable.checked});
    this.key.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();this.save.click();}};
    this.onExternal=()=>void this.refresh();
    this.doc.addEventListener(eventName,this.onExternal);
    panel.closest('details').addEventListener('toggle',event=>{if(event.currentTarget.open)void this.refresh();});
    this.render();
  }
  get enabled(){return this.state.studio_enabled===true;}
  render(error=''){
    const source=this.state.source;
    if(!this.busy)this.enable.checked=this.enabled;
    this.enable.disabled=!!this.busy||!this.state.supported||source==='none';
    this.clear.disabled=!!this.busy||!this.state.supported||!['saved','session'].includes(source);
    this.save.disabled=!!this.busy||!this.state.supported;this.key.disabled=this.save.disabled;
    this.rememberRow.hidden=!this.state.persistent;this.remember.disabled=this.save.disabled;
    this.status.textContent=error||(this.enabled?'Models enabled · billed by OpenAI':source==='saved'?'Windows key saved':source==='session'?'Session key saved':source==='environment'?'Server API key available':'No API key connected');
  }
  async request(method,body){
    const response=await this.api.fetchApi(route,{method,cache:'no-store',...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    if(!response.ok)throw Error(response.status===403?'OpenAI key settings require a loopback-only ComfyUI session.':response.status===404?'Restart ComfyUI to load the OpenAI API node.':(await response.text()).slice(0,200)||'Unable to save OpenAI settings.');
    const data=await response.json();
    if(typeof data.studio_enabled!=='boolean')throw Error('Restart ComfyUI to load the Studio OpenAI settings.');
    const source=['saved','session','environment'].includes(data.source)?data.source:'none';
    return {source,persistent:data.persistent===true,supported:true,studio_enabled:data.studio_enabled&&source!=='none'};
  }
  apply(state){
    const changed=this.enabled!==state.studio_enabled;
    this.state=state;this.render();
    if(changed)this.onChange(this.enabled);
  }
  async refresh(){
    if(this.busy)return;
    const request=this.refreshRequest={};
    try{const state=await this.request('GET');if(this.refreshRequest===request&&!this.busy)this.apply(state);}
    catch(error){if(this.refreshRequest===request&&!this.busy){this.apply({source:'none',studio_enabled:false});this.render(error.message);}}
  }
  async update(method,body){
    if(this.busy)return;
    this.refreshRequest=null;this.busy=true;this.render();
    let error;
    try{const state=await this.request(method,body);this.key.value='';this.apply(state);this.doc.dispatchEvent(new this.doc.defaultView.Event(eventName));}
    catch(e){error=e.message;}
    finally{this.busy=false;this.render(error);}
  }
  dispose(){this.refreshRequest=null;this.doc.removeEventListener(eventName,this.onExternal);}
}
