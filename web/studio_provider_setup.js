const packs={flux2:'flux2_klein_9b',flux2bf16:'flux2_klein_9b_bf16',flux3:'flux3_klein',flux3bf16:'flux3_klein_bf16',flux3edit:'flux3_klein',flux3editbf16:'flux3_klein_bf16',zimage:'zimage_turbo',klein9b:'flux2_klein_9b',klein9bbf16:'flux2_klein_9b_bf16',qwen2511:'qwen2511',qwen21edit:'qwen21',flux2devedit:'flux2_dev',ph3edit:'ph3_image_edit'};
export const imagePackId = id => Object.hasOwn(packs,id) ? packs[id] : undefined;

// A default must never opt the artist into sending images off the machine.
export function chooseImageModel(models,preferred,edit) {
  const choices=models.filter(m=>!!m.edit===edit);
  return choices.find(m=>m.id===preferred)?.id ??
    (edit && choices.some(m=>m.id==='flux3edit') ? 'flux3edit' :
     (choices.find(m=>!m.provider && m.ready) ?? choices.find(m=>!m.provider))?.id ?? '');
}

// Read only the local connector state; never initiate authentication or a render.
export function providerSetup(model,creative) {
  if (!model?.provider) return null;
  const {id,name,provider,node,missing=[]}=model;
  const refresh=async()=>{
    if (!model.ready || missing.length || !creative.setupScanOK) await creative.loadModels();
    if (provider==='openai') await creative.outputSettings?.openAI?.refresh();
    else if (['gemini','chatgpt'].includes(provider)) await creative.browserConnection?.refresh(provider);
  };
  const plan=(state,reason,action=null,open=null)=>({
    id,name,state,reason,action,open,refresh,provider,files:[],remaining_bytes:0,install:null,active:null
  });
  if (creative.loading) return plan('unverified','Checking the image connector…');
  if (creative.setupScanOK===false) return plan('unverified','Check the connection to ComfyUI, then try again.');
  if (!model.ready || missing.length) {
    if (!missing.length) return plan('unverified','Refresh models to check the image connector.');
    const fix=missing.includes(node) ? 'Update Zura Nodes and restart ComfyUI.' : 'Check your ComfyUI installation and restart.';
    return plan('missing','Missing nodes: '+missing.join(', ')+'. '+fix);
  }
  if (provider==='openai' && model.apiModel && node==='ZuraOpenAIImage') {
    const api=creative.outputSettings?.openAI;
    if (api?.enabled) return plan('ready','OpenAI API enabled. Generation uses OpenAI API credits.');
    const reason=api?.state?.supported&&api.state.source==='none'
      ? 'Add an OpenAI API key in Settings, then enable GPT Image. ChatGPT browser sign-in does not enable this API.'
      : 'Enable the OpenAI image API in Settings. Generation uses OpenAI API credits.';
    return plan('missing',reason,'openai',()=>{
      const panel=api?.key?.closest('details');
      if (panel) panel.open=true;
      api?.key?.focus();
    });
  }
  if (model.apiModel || !['gemini','chatgpt'].includes(provider))
    return plan('unverified','Unknown image connector. Check your Zura Nodes version.');
  const browser=creative.browserConnection;
  if (browser?.connected(model)) return plan('ready','Browser connected. This unofficial connector uses your website allowance and sends references to the provider.');
  const status=browser?.states?.[provider];
  if (!status || ['checking','setting_up','signing_in'].includes(status.state))
    return plan('unverified',status?.message || 'Checking the browser connection…');
  const reason=status.state==='error'?status.message:'Sign in using your default browser on the ComfyUI computer.';
  return plan('missing',reason,'browser',()=>{
    if (browser?.model?.id===id&&!browser.button.disabled) return browser.connect();
  });
}
