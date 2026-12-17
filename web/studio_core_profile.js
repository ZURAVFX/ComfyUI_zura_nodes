// Keep the retired pilot available to recover its drafts, never as the main Studio UI.
export const coreProfile = () => new URLSearchParams(globalThis.location?.search || '').get('zura') === 'legacy-core';

export function coreStorage(backing) {
  const prefix = 'zura-studio-core-v1:';
  return {
    getItem: key => backing.getItem(prefix + key),
    setItem: (key, value) => backing.setItem(prefix + key, value),
    removeItem: key => backing.removeItem(prefix + key),
  };
}

export const coreModes = Object.freeze([
  {id:'flux3', label:'Flux 3 Klein', kind:'image', pack:'flux3_klein', scope:'Local'},
  {id:'openai_flare', label:'GPT Image 2.6 Flare', kind:'image', scope:'OpenAI API'},
  {id:'openai_sunburst', label:'GPT Image 2.6 Sunburst', kind:'image', scope:'OpenAI API'},
  {id:'gemini', label:'Gemini', kind:'image', scope:'Browser sign-in'},
  {id:'director', label:'H3 Director', kind:'video', scope:'Local'},
  {id:'paint', label:'Add', kind:'video', scope:'Video'},
  {id:'remove', label:'Remove', kind:'video', scope:'LTX only'},
  {id:'replace', label:'Replace', kind:'video', scope:'Video'},
  {id:'viewport_h3', label:'MiniMax Viewport to Render', kind:'video', scope:'Local H3', original:true},
  {id:'switchlight', label:'SwitchLight passes', kind:'video', scope:'ComfyUI graph', original:true},
  {id:'relight_wan21', label:'Wan 2.1 Relight', kind:'video', scope:'Local Wan', original:true},
]);
