// Only keep per-run execution metadata. Never copy inputs, prompts or filenames.
const stages={
  prompt_encoder:'Loading prompt expander',expand_prompt:'Expanding prompt',
  text:'Loading text encoder',prompt:'Encoding prompt',negative:'Preparing guidance',
  model:'Loading image model',sampling:'Configuring sampler',latent:'Preparing canvas',
  vae:'Loading decoder',decode:'Decoding image',save:'Saving image',
  save_layer:'Saving edit layer',browser_image:'Generating with your image provider',
  zura_area_crop:'Cropping the selection',zura_area_mask:'Preparing the edit mask',
  zura_area_stitch:'Restoring the edit to the source',zura_area_composite:'Protecting unselected pixels',
  output_size:'Restoring the source size',delivery_size:'Preparing the output size'
};
const byType={CLIPLoader:'Loading text encoder',TextGenerate:'Expanding prompt',
  UNETLoader:'Loading image model',CLIPTextEncode:'Encoding prompt',VAEDecode:'Decoding image',
  SaveImage:'Saving image',LoadImage:'Reading reference image',VAEEncode:'Encoding image'};
const validCount=n=>Number.isSafeInteger(n)&&n>0;
export function installImageProgress(ui,recipes=[],now=Date.now){
  let current=null,owner=null,disconnected=false;
  const on=[];
  const listen=(type,callback)=>{
    const fn=event=>callback(event.detail);
    ui.api.addEventListener?.(type,fn);
    on.push([type,fn]);
  };
  // The websocket can beat the POST response. Hold only reduced metadata briefly
  // while an owned request is being made. Never display another prompt's events.
  const early=new Map();
  function state(id){
    if(!id)return;
    if(ui.job?.id===id){
      if(ui.job.cancelPending)return;
      if(current?.job!==ui.job){
        current=early.get(id)||{updated:now()};
        current.job=ui.job;early.clear();
      }
      return current;
    }
    if(!ui.job&&ui.pendingSubmission){
      if(!early.has(id)){
        if(early.size>=4)early.delete(early.keys().next().value);
        early.set(id,{updated:now()});
      }
      return early.get(id);
    }
  }
  function paint(s){
    if(!s?.job||s.job!==ui.job||s.job.cancelPending)return;
    const job=s.job,node=s.node,elapsed=Math.max(0,Math.floor((now()-job.started)/1000)),
      silence=Math.max(0,Math.floor((now()-s.updated)/1000)),kind=s.types?.[node],
      sample=node==='sample'||kind==='KSampler'||kind==='KSamplerAdvanced',
      planned=s.steps||recipes.find(m=>m.id===job.config?.model)?.steps,
      measured=sample&&validCount(s.max)&&Number.isSafeInteger(s.value)&&s.value>=0&&s.value<=s.max;
    let title,detail=[],percent=null;
    ui.$('progress-title').title='';
    if(s.terminal)title=s.terminal;
    else if(disconnected||s.offline){title='Reconnecting to ComfyUI';detail.push('Not resubmitting');}
    else if(s.position){title='Queued';detail.push('Position '+s.position);}
    else{
      title=sample?(measured?'Generating image · Step '+s.value+' of '+s.max:'Preparing image sampler'):
        (stages[node]||byType[kind]||job.stages?.[node]||(node?'Processing image':'Running · waiting for node details'));
      if(measured)percent=100*s.value/s.max;
      if(node==='expand_prompt'&&validCount(s.value)&&s.max>1)title+=' · '+s.value+' tokens';
      if(node)ui.$('progress-title').title=((kind||'Node')+' · '+node);
      if(!measured&&validCount(planned)&&!['decode','save','output_size','delivery_size','save_layer','zura_area_stitch','zura_area_composite'].includes(node))detail.push(planned+' sampling steps planned');
      if(silence>=15)detail.push('No new progress for '+silence+'s');
    }
    detail.push(elapsed+'s elapsed');
    const bar=ui.$('bar');
    if(percent==null)bar.removeAttribute('value');else bar.value=percent;
    ui.$('progress-title').textContent=title;
    ui.$('progress-detail').textContent=detail.join(' · ');
  }
  function update(id,node,value,max){
    const s=state(id);
    if(!s||s.terminal||node==null)return;
    const key=String(node);
    if(key!==s.node){s.node=key;s.max=null;s.value=null;s.updated=now();}
    if(validCount(max)&&Number.isSafeInteger(value)&&value>=0&&value<=max&&
      (s.max!==max||s.value!==value)){s.max=max;s.value=value;s.updated=now();}
    s.position=0;s.offline=false;disconnected=false;paint(s);
  }
  listen('execution_start',d=>{owner=d?.prompt_id;const s=state(owner);if(s){s.position=0;paint(s);}});
  listen('executing',d=>{
    if(d&&typeof d==='object'){owner=d.prompt_id;update(owner,d.node);}
    else if(typeof d==='string'&&owner)update(owner,d);
  });
  listen('progress',d=>{if(d?.prompt_id){owner=d.prompt_id;update(owner,d.node??state(owner)?.node,d.value,d.max);}});
  listen('progress_state',d=>{
    if(!d?.prompt_id)return;
    const running=Object.entries(d.nodes||{}).filter(([,v])=>v?.state==='running'&&(!v.prompt_id||v.prompt_id===d.prompt_id));
    if(running.length!==1)return;
    const [key,v]=running[0];
    // A newly started node carries a placeholder 0/1, not a measured step.
    if(v.max===1&&v.value===0)update(d.prompt_id,key);else update(d.prompt_id,key,v.value,v.max);
  });
  listen('execution_cached',d=>{
    const s=state(d?.prompt_id);
    if(s&&d.nodes?.includes(s.node)){s.node=null;s.updated=now();paint(s);}
  });
  for(const [event,label] of [['execution_error','Generation failed'],['execution_interrupted','Run interrupted'],['execution_success','Collecting image']]){
    listen(event,d=>{if(owner===d?.prompt_id)owner=null;const s=state(d?.prompt_id);if(s){s.terminal=label;paint(s);}});
  }
  listen('reconnecting',()=>{owner=null;disconnected=true;paint(current);});
  listen('reconnected',()=>{owner=null;disconnected=false;paint(current);});
  return {
    queue(job,queue){
      if(job!==ui.job||job.cancelPending)return;
      const s=state(job.id);if(!s)return;
      s.offline=false;
      const row=queue.queue_running.find(r=>r[1]===job.id);
      s.position=row?0:queue.queue_pending.findIndex(r=>r[1]===job.id)+1;
      if(row&&!s.types&&row[2]){
        s.types=Object.fromEntries(Object.entries(row[2]).map(([id,n])=>[id,n?.class_type]));
        const steps=row[2].sample?.inputs?.steps;
        if(validCount(steps))s.steps=steps;
      }
      paint(s);
    },
    offline(job){if(job===ui.job){const s=state(job.id);if(s){s.offline=true;paint(s);}}},
    dispose(){for(const [type,fn] of on)ui.api.removeEventListener?.(type,fn);early.clear();current=null;}
  };
}
