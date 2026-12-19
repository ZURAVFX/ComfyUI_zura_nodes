import {WebsiteResult} from './studio_website_result.js';
/** Existing Zura website-session nodes, with an explicit account connection. */
export class BrowserImageConnection {
  constructor(owner,host){
    this.owner=owner;this.host=host;this.states={};this.requests={};this.closed=false;
    host.className='zc-browser-connection';host.hidden=true;
    host.innerHTML='<div class="zc-browser-info"><strong>Browser sign-in · No API credits</strong><small role="status" aria-live="polite"></small><span>Uses your website account allowance. References are uploaded to the provider.</span></div><div class="zc-browser-controls"><button type="button" class="gs-quiet"></button></div>';
    this.button=host.querySelector('button');this.note=host.querySelector('small');
    this.button.onclick=()=>this.connect();
    if(owner.imageLayers||owner.activateImageResult)this.website=new WebsiteResult(owner,host);
  }
  connected(model){
    const provider=model?.provider;
    return !provider||provider==='openai'||this.states[provider]?.state==='connected';
  }
  sync(model){
    this.model=model?.provider==='openai'?null:model;const provider=this.model?.provider;
    this.host.hidden=!provider;if(!provider){this.stop();return;}
    if(provider!==this.provider){this.stop();this.provider=provider;if(!this.closed)void this.refresh(provider);}
    const status=this.states[provider]||{},pending=['checking','setting_up','signing_in'].includes(status.state),label=provider==='chatgpt'?'ChatGPT':'Gemini';
    const busy=!!this.owner.job||!!this.owner.pendingSubmission||!!this.owner.submitting||!!this.owner.uploading;
    const ready=this.connected(model);
    this.website?.sync(model,status,busy);
    this.note.textContent=!model.ready?'Update Zura Nodes and restart ComfyUI to enable this image node.':
      !status.state||status.state==='disconnected'?'Opens '+label+' in your default browser.':status.message||'Checking your account…';
    this.button.dataset.signin=pending?'pending':ready?'connected':status.state==='error'?'retry':'ready';
    this.button.textContent=pending?'Cancel connection':ready?'Reconnect account':status.state==='error'?'Retry sign-in':'Sign in to '+label;
    this.button.disabled=!model.ready||!!this.connecting||busy;
    this.button.title=pending?'Stop checking this sign-in.':(ready?'Reconnect to ':'Open ')+label+' in your default browser on the ComfyUI computer.';
  }
  async connect(){
    const provider=this.model?.provider;if(!provider||this.connecting||!this.model.ready||this.owner.job||this.owner.pendingSubmission||this.owner.submitting||this.owner.uploading)return;
    const status=this.states[provider]||{},cancel=['checking','setting_up','signing_in'].includes(status.state);
    clearTimeout(this.timer);this.requests[provider]=(this.requests[provider]||0)+1;
    this.connecting=true;this.states[provider]={...status,state:'checking',message:cancel?'Cancelling connection…':'Opening your default browser…'};this.owner.render();
    try{await this.owner.fetch(cancel?'/zura/browser_image_cancel':'/zura/browser_image_login',{provider});await this.refresh(provider);}
    catch(error){this.states[provider]={...status,state:'error',message:error.message};}
    finally{this.connecting=false;this.owner.render();}
  }
  async refresh(provider=this.provider){
    if(this.closed||!provider)return;
    const request=this.requests[provider]=(this.requests[provider]||0)+1;
    let status;
    try{status=await this.owner.fetch('/zura/browser_image_status?provider='+encodeURIComponent(provider));}
    catch{status={...this.states[provider],state:'error',message:'Connection status is unavailable. Restart ComfyUI, then reconnect.'};}
    if(this.requests[provider]!==request)return;
    this.states[provider]=status;
    if(this.closed||this.provider!==provider)return;
    this.owner.render();clearTimeout(this.timer);this.timer=setTimeout(()=>this.refresh(provider),3000);
  }
  stop(){clearTimeout(this.timer);this.timer=null;this.provider=null;}
  close(){this.closed=true;this.stop();}
  open(){this.closed=false;this.stop();this.sync(this.model);}
}
