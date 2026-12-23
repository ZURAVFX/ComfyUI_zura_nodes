import {installedVideoModel} from './studio_core_video.js';
import {attentionBackend} from './studio_attention.js';

export const H3_REF2VA='minimax_h3_ref2va_pruned_int8_convrot.safetensors';
export const H3_FL2VA='minimax_h3_fl2va_pruned_int8_convrot.safetensors';
export const H3_TURBO='minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors';
export function h3Steps(value){
  const n=typeof value==='number'||typeof value==='string'?Number(value):NaN;
  return n===40?40:Number.isFinite(n)?Math.min(15,Math.max(10,Math.round(n))):10;
}
function turboFile(info){
  const spec=info?.LoraLoaderModelOnly?.input?.required?.lora_name;
  const files=Array.isArray(spec?.[0])?spec[0]:spec?.[1]?.options||[];
  return installedVideoModel(files,H3_TURBO);
}
export function h3QualityMissing(info,steps){
  if(h3Steps(steps)===40)return [];
  try{return [...(!info?.LoraLoaderModelOnly?['LoraLoaderModelOnly']:[]),...(!turboFile(info)?[H3_TURBO]:[])];}
  catch(error){return [error.message];}
}
export function h3TurboModel(graph,base,info,steps){
  if(h3Steps(steps)===40)return base;
  graph.turbo={class_type:'LoraLoaderModelOnly',inputs:{model:base,lora_name:turboFile(info)||H3_TURBO,strength_model:1},_meta:{title:'LightX2V Turbo'}};
  return ['turbo',0];
}
export function h3QualityModel(graph,base,info,steps){
  const model=h3TurboModel(graph,base,info,steps);
  graph.shift={class_type:'MiniMaxH3SigmaShift',inputs:{model,shift_video:12,shift_audio:3},_meta:{title:'H3 video and audio timing'}};
  const attention=attentionBackend(info);
  if(!attention)return ['shift',0];
  graph.attention={class_type:'ModelAttentionBackend',inputs:{model:['shift',0],attention},_meta:{title:'Attention backend'}};
  return ['attention',0];
}

const styles=`
.zhq{display:grid;gap:6px;min-width:0;width:100%;box-sizing:border-box;padding:10px 12px;border:1px solid var(--gs-line,#383838);border-radius:9px;background:#ffffff04;color:inherit;font:inherit;line-height:1.3}
.zhq .zhq-heading,.zhq .zhq-labels{display:flex;justify-content:space-between;align-items:center;gap:8px;white-space:nowrap}
.zhq .zhq-heading{font-size:13px;font-weight:550}
.zhq .zhq-readout{font-variant-numeric:tabular-nums;color:var(--gs-accent-soft,#d7f76b)}
.zhq .zhq-track{position:relative;display:grid;align-items:center}
.zhq .zhq-track::before{content:"";position:absolute;left:90%;height:14px;border-left:1px solid var(--gs-muted,#ababab);pointer-events:none}
#genj-studio .zhq .zhq-track input[type=range],.zhq .zhq-track input[type=range]{display:block;min-height:24px;width:100%;min-width:0;height:24px;margin:0;padding:0;border:0;background:none;accent-color:var(--gs-accent,#caff00);cursor:pointer;box-shadow:none}
#genj-studio[data-theme=light] .zhq .zhq-track input[type=range]{accent-color:var(--gs-accent-soft,#5b7100)}
.zhq input:focus-visible{outline:2px solid var(--gs-focus,#d7ff50);outline-offset:2px;border-radius:4px}
.zhq .zhq-labels{font-size:11px;color:var(--gs-muted,#ababab)}
.zhq .zhq-labels [data-active]{color:var(--zc-text,#f2f2f2)}
.zhq .zhq-hint{font-size:11px;color:var(--gs-muted,#ababab);white-space:normal}
.zc-tool-panel>.zhq:only-child,.zhq-popup .zhq{padding:0;background:transparent;border:0}
.zhq[data-disabled]{opacity:.55}
.zhq .zhq-track input:disabled{cursor:default}
.zhq[hidden]{display:none}
`;
export function h3QualityPopup(content){
  const popup=content.ownerDocument.createElement('details');
  popup.className='zc-tool-popup zhq-popup';
  popup.innerHTML='<summary><span></span><svg width="12" height="12" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m3 6 5 5 5-5" stroke="currentColor" stroke-width="1.5"/></svg></summary><div class="zc-tool-panel"></div>';
  const summary=popup.querySelector('summary');
  popup.querySelector('.zc-tool-panel').append(content);
  popup.sync=(value,hidden=false)=>{
    popup.hidden=hidden;
    if(hidden)popup.open=false;
    const steps=h3Steps(value);
    const label=(steps===40?'Full':'Turbo')+' · '+steps+' steps';
    summary.querySelector('span').textContent=label;
    summary.setAttribute('aria-label','Quality, '+label);
  };
  return popup;
}

export function h3QualitySlider(value,onChange,doc=document){
  if(doc.head&&!doc.getElementById?.('zura-h3-quality-styles')){
    const style=doc.createElement('style');
    style.id='zura-h3-quality-styles';style.textContent=styles;doc.head.append(style);
  }
  const root=doc.createElement('div');
  root.className='zhq';
  root.innerHTML='<div class="zhq-heading"><span>Quality</span><span class="zhq-readout"></span></div>'+
    '<div class="zhq-track"><input type="range" min="10" max="16" step="1" aria-label="H3 quality"></div>'+
    '<div class="zhq-labels"><span>Turbo · 10–15</span><span>Full · 40</span></div><div class="zhq-hint"></div>';
  const input=root.querySelector('input'),readout=root.querySelector('.zhq-readout');
  const labels=root.querySelector('.zhq-labels'),hint=root.querySelector('.zhq-hint');
  const current=()=>Number(input.value)===16?40:h3Steps(input.value);
  function paint(steps){
    const full=steps===40;
    input.value=String(full?16:steps);
    readout.textContent=steps+' steps';
    labels.firstElementChild.toggleAttribute('data-active',!full);
    labels.lastElementChild.toggleAttribute('data-active',full);
    hint.textContent=full?'Turbo off · slower render':'Move fully right to turn Turbo off';
    input.setAttribute('aria-valuetext',steps+' steps, '+(full?'Turbo off, slower render':'LightX2V Turbo'));
  }
  Object.defineProperties(root,{
    value:{get:current,set:n=>paint(h3Steps(n))},
    disabled:{get:()=>input.disabled,set:v=>{input.disabled=!!v;root.toggleAttribute('data-disabled',!!v);}},
  });
  input.oninput=()=>paint(current());
  input.onchange=()=>{paint(current());onChange?.(current());};
  root.value=value;
  return root;
}
