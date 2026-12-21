import {attentionBackend} from './studio_attention.js';

export const OMNIREF='fasth3_omniref_8step_pruned_int8_convrot.safetensors';
export const OMNI_NODES=['MiniMaxH3SigmaShift','BlockSparseAttention'];

// Insert the sparse model before Fun, which chains existing block patches.
export function omniModel(graph,model,info){
  const add=(id,class_type,inputs,title)=>{
    graph[id]={class_type,inputs,_meta:{title}};
    return [id,0];
  };
  model=add('shift','MiniMaxH3SigmaShift',{model,shift_video:12,shift_audio:3},'OmniRef video and audio timing');
  const attention=attentionBackend(info);
  if(attention)model=add('attention','ModelAttentionBackend',{model,attention},'Dense attention fallback');
  return add('sparse','BlockSparseAttention',{
    model,selection:'vsa','selection.keep_percent':10,start_percent:0,end_percent:1,dense_blocks:'',
    min_tokens:12288,extra_tokens:0,sink_conditioning:'exact_kv_and_rows',verbose:false,
  },'OmniRef video sparse attention');
}
