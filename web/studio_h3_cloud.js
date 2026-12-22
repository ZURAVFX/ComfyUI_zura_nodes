import {requireCreditSession} from './studio_credit_session.js';
export {cloudCredentials} from './studio_credit_session.js';

// A quote sends only the current shot. Rendering is a separate, explicit action.
const root='/zura/studio/h3-cloud';

export function renderTarget(anchor,onChange){
  const doc=anchor.ownerDocument,group=doc.createElement('div');
  group.className='zh3-target';group.hidden=true;
  group.setAttribute('role','group');group.setAttribute('aria-label','Render location');
  const buttons=['Local','Comfy Credits'].map((name,i)=>{
    const button=doc.createElement('button');
    button.type='button';button.textContent=name;
    button.title=i?'Comfy Router · paid generation without local model downloads':'Use models on this computer';
    button.onclick=()=>{if(button.getAttribute('aria-pressed')!=='true')onChange(!!i);};
    group.append(button);return button;
  });
  anchor.before(group);
  return (visible,cloud,busy)=>{
    group.hidden=!visible;
    buttons.forEach((b,i)=>{b.disabled=!!busy;b.setAttribute('aria-pressed',String(!!i===!!cloud));});
  };
}

export async function cloudRequest(api,path,body){
  const response=await api.fetchApi(root+path,body===undefined?{}:{
    method:'POST',mode:'same-origin',redirect:'error',skipStatusRetry:true,headers:{'Content-Type':'application/json'},body:JSON.stringify(body),timeoutMs:300000,
  });
  let data;
  try{data=await response.json();}
  catch{throw Error('ComfyUI returned an unreadable response (HTTP '+response.status+'). Check the local server.');}
  if(!response.ok)throw Object.assign(Error(data?.error?.message||data?.error||'Cloud is unavailable.'),{status:response.status});
  return data;
}

// Poll a previously paid request. This endpoint accepts no prompt or media.
export async function recoverCloudVideo(api,identity,project,updated,current){
  if(!/^[a-f0-9]{32}$/.test(identity)||!/^[a-f0-9]{32}$/.test(project))
    throw Error('Reopen the original saved shot to recover this video.');
  const path='/'+identity+'/recover';
  const credentials=await requireCreditSession(api,root+path);
  if(!current())return;
  return cloudRequest(api,path,{project,updated,...credentials});
}

function confirmPrice(q,director,layout){
  const dialog=document.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label',layout?'Confirm LTX cloud render':'Confirm H3 cloud render');
  const dollars=value=>Number(value).toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:8});
  const range=q.min_usd!=null&&Number(q.min_usd)!==Number(q.usd);
  const cost=range?dollars(q.min_usd)+' – '+dollars(q.usd):dollars(q.usd);
  const line=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  line('strong',layout?'LTX Layout to Render · Comfy Credits':'MiniMax H3 · Comfy Credits');
  line('h2',cost+' estimated');
  if(layout&&q.pricing==='published'){
    const credits=value=>Math.ceil(Number(value)*211);
    line('p','About '+(range?credits(q.min_usd)+'–':'')+credits(q.usd)+' credits at 211 credits per US dollar.');
    line('p','Estimate based on Comfy’s published LTX rate.');
    line('small','Router could not quote this shot. The displayed range is not a spending cap.');
  }else if(q.pricing==='published'){
    const credits=range?q.min_credits+' – '+q.max_credits:q.max_credits;
    line('p',credits+' credits · Comfy published rates');
    line('small',range?'Router could not quote this shot. Reference video length affects the final cost. This range is not a spending cap.':'Router could not quote this shot. This estimate uses the published H3 price.');
  }
  line('p','Comfy Router · '+(layout?'LTX':q.provider||q.quoted_provider||'Default provider')+(q.compared>1?' · Lowest of '+q.compared+' quotes':''));
  if(layout)line('p','24 fps · '+q.references+' look reference'+(q.references===1?'':'s')+' · the same seed can produce different results.');
  else line('p','Cloud render · '+q.duration+' s at '+q.resolution+' · '+q.ratio);
  const delivery=q.delivery;
  if(delivery){
    line('p','Saved shot · '+delivery.count+' frames at '+delivery.rate+' fps · '+q.size);
    if(delivery.rate!=='24')line('small','The model works at 24 fps. Studio restores source timing locally. Frames may repeat or be skipped.');
  }else line('p','Saved shot · '+q.seconds.toFixed(2)+' s at '+q.size);
  if(director)line('p','Timeline cues guide the model. Exact timing and framing can vary.');
  line('small','Final charges may vary. A run already in progress may still be billed if cancelled.');
  const actions=line('div','');
  for(const [value,label] of [['cancel','Cancel'],['send','Spend credits and render']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>dialog.close(value);actions.append(b);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
    (document.getElementById?.('genj-studio')||document.body).append(dialog);dialog.showModal();
  });
}

export async function runCloud(api,shot,current,onSubmit){
  const credentials=await requireCreditSession(api,root+'/quote');
  if(!current())return null;
  const q=await cloudRequest(api,'/quote',{...shot,...credentials});
  if(!current())return null;
  const amount=value=>/^\d{1,8}(\.\d{1,8})?$/.test(String(value));
  const layout=shot.mode==='ltx_viewport';
  const validTiming=layout?q?.model==='ltx/ltx-video-layout-to-render'&&Number.isInteger(q.references)&&
    q.references>=1&&q.references<=4&&q.seconds>=2/24&&q.seconds<=15&&Number.isFinite(q.duration)&&
    Math.abs(q.duration-q.seconds)<.001:(!q?.model||q.model==='minimax/minimax-h3')&&Number.isInteger(q?.duration)&&q.duration>=4&&q.duration<=15;
  if(!/^[a-zA-Z0-9_-]{1,128}$/.test(q?.id||'')||!amount(q?.usd)||
    (q.min_usd!=null&&(!amount(q.min_usd)||Number(q.min_usd)>Number(q.usd)))||
    !Number.isFinite(q.seconds)||q.seconds<=0||!validTiming||!q.resolution||!q.ratio||!q.size)
    throw Error('Could not verify the Comfy quote. No render was submitted.');
  if(!await confirmPrice(q,shot.mode==='director',layout)||!current())return null;
  // Router keeps the quoted account until confirmation. A workspace switch
  // or session refresh invalidates this quote before a paid POST can occur.
  const fresh=await requireCreditSession(api,root+'/'+q.id+'/submit');
  if(!current())return null;
  if(fresh.auth_token_comfy_org!==credentials.auth_token_comfy_org)
    throw Error('Your Comfy session changed. Check the price again before rendering.');
  onSubmit?.(q.id);
  try{return await cloudRequest(api,'/'+q.id+'/submit',fresh);}
  catch(error){
    // If the submit response was lost, read the receipt. Never send a second paid request.
    try{
      const job=await cloudRequest(api,'/'+q.id);
      if(job.id===q.id){
        if(shot.mode==='director')return job;
        const response=await api.fetchApi('/zura/studio/projects/'+shot.project);
        if(response.ok)return await response.json();
      }
    }catch{}
    throw Error(error.message+' Check Comfy usage before retrying.');
  }
}
