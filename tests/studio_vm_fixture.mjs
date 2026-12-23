import {viewportRequirements} from '../web/studio_setup_h3.js';
import {h3Steps,h3QualitySlider,h3QualityPopup} from '../web/studio_h3_quality.js';
import {viewportBlocker,isLtxLayout,LTX_LAYOUT_MODEL,pendingViewport,submitViewport,recoverViewport} from '../web/studio_viewport_credits.js';
import {CharacterSwapFlow} from '../web/studio_character_flow.js';
import vm from 'node:vm';
import {normalStudioStorage} from '../web/studio_storage.js';
import {aeFrameConfig,assertAEFrameConfig} from '../web/studio_ae_frame_contract.js';
import {navigateStudioMode} from '../web/studio_mode_adapters.js';
import {scopedStudioAPI} from '../web/studio_ae_lifecycle.js';
import {isStudioOpenAI} from '../web/studio_openai.js';

// These fixtures remove ESM import declarations to evaluate the Studio class in
// an isolated VM. Restore its real dependencies and resolve module-relative URLs
// using the real source location; no application methods are replaced.
export function runStudioVMInContext(source,context,...options){
  Object.assign(context,{h3QualitySlider,h3Steps,h3QualityPopup});
  Object.assign(context,{viewportRequirements,viewportBlocker,isLtxLayout,LTX_LAYOUT_MODEL,pendingViewport,submitViewport,recoverViewport,normalStudioStorage,aeFrameConfig,assertAEFrameConfig,navigateStudioMode,scopedStudioAPI,CharacterSwapFlow,isStudioOpenAI});
  // The real module imports Comfy's API. Import-stripped constructor fixtures
  // must supply one, but must never make an accidental real request.
  context.api??={fetchApi(){throw Error('Provide a fixture API before making requests');}};
  // Linkedom omits HTMLFormControlsCollection. Restore the named controls used
  // by the real media-import form without replacing application methods.
  const form=context.document?.createElement?.('form');
  if(form?.localName==='form'&&typeof form.querySelectorAll==='function'&&form.elements===undefined){
    const prototype=Object.getPrototypeOf(form);
    if(!Object.getOwnPropertyDescriptor(prototype,'elements'))Object.defineProperty(prototype,'elements',{configurable:true,get(){
      if(this.localName!=='form')return undefined;
      const fields=[...this.querySelectorAll('input,select,textarea,button')],named={};
      for(const [index,field] of fields.entries()){named[index]=field;for(const key of [field.getAttribute('name'),field.id])if(key&&!Object.hasOwn(named,key))named[key]=field;}
      named.length=fields.length;named.item=index=>fields[index]||null;named.namedItem=name=>named[name]||null;return named;
    }});
  }
  const dialog=context.document?.createElement?.('dialog');
  if(dialog&&typeof dialog.close!=='function'){
    const proto=Object.getPrototypeOf(dialog);
    proto.close=function(){this.removeAttribute('open');};
    proto.showModal=function(){this.setAttribute('open','');};
  }
  if(context.localStorage)globalThis.localStorage=context.localStorage;
  const moduleURL=JSON.stringify(new URL('../web/studio_core.js',import.meta.url).href);
  const result=vm.runInContext(source.replaceAll('import.meta.url',moduleURL),context,...options);
  if(context.Studio){
    const Base=context.Studio;
    Base.prototype.host={kind:'comfy',get api(){return context.api;},graph:{available:true,app:context.app||{}}};
    context.Studio=class extends Base{
      constructor(options={}){super({host:{kind:'comfy',api:context.api,graph:{available:true,app:context.app||{}}},...options});}
    };
  }
  return result;
}
