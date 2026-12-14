// A quote sends only the current shot. Rendering is a separate, explicit action.
const root='/zura/studio/h3-cloud';

export function renderTarget(anchor,onChange){
  const doc=anchor.ownerDocument,group=doc.createElement('div');
  group.className='zh3-target';group.hidden=true;
  group.setAttribute('role','group');group.setAttribute('aria-label','Render location');
  const buttons=['Local','Cloud'].map((name,i)=>{
    const button=doc.createElement('button');
    button.type='button';button.textContent=name;
    button.title=i?'Comfy Router · paid generation, no local H3 models':'Use models on this computer';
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
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body),timeoutMs:300000,
  });
  let data;
  try{data=await response.json();}
  catch{throw Error('ComfyUI returned an unreadable response (HTTP '+response.status+'). Check the local server.');}
  if(!response.ok)throw Error(data.error?.message||data.error||'Cloud is unavailable.');
  return data;
}

function confirmPrice(q,director){
  const dialog=document.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label','Confirm H3 cloud render');
  const dollars=value=>Number(value).toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:2});
  const range=q.min_usd!=null&&q.min_usd!==q.usd;
  const cost=range?dollars(q.min_usd)+' – '+dollars(q.usd):dollars(q.usd);
  const line=(tag,text)=>{const el=document.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  line('strong','Render with H3 in the cloud?');
  line('h2',cost+' estimated');
  if(q.pricing==='published'){
    const credits=range?q.min_credits+' – '+q.max_credits:q.max_credits;
    line('p',credits+' credits · Comfy published rates');
    line('small',range?'Router could not quote this shot. Reference video length affects the final cost. This range is not a spending cap.':'Router could not quote this shot. This estimate uses the published H3 price.');
  }
  line('p','Comfy Router · '+(q.provider||q.quoted_provider||'Default provider')+(q.compared>1?' · Lowest of '+q.compared+' quotes':''));
  line('p',q.duration+' s at '+q.resolution+' · '+q.ratio+' → '+q.seconds.toFixed(2)+' s at '+q.size);
  if(director)line('p','Timeline cues guide the model. Exact timing and framing can vary.');
  line('small','Final charges may vary. A run already in progress may still be billed if cancelled.');
  const actions=line('div','');
  for(const [value,label] of [['cancel','Cancel'],['send','Render in cloud']]){
    const b=document.createElement('button');b.type='button';b.textContent=label;
    b.onclick=()=>dialog.close(value);actions.append(b);
  }
  return new Promise(resolve=>{
    dialog.addEventListener('close',()=>{dialog.remove();resolve(dialog.returnValue==='send');},{once:true});
    document.body.append(dialog);dialog.showModal();
  });
}

// Local ComfyUI only sets api.authToken/api.apiKey while queuing a graph.
// Ask the current workspace for fresh headers without queuing a local job.
async function desktopWorkspace(){
  if(typeof document==='undefined'||!document.querySelector||!globalThis.location)return;
  const entry=document.querySelector('script[type="module"][src*="assets/index-"]');
  if(!entry)return;
  const url=new URL(entry.src);
  if(url.origin!==location.origin||!/^\/assets\/index-[\w-]+\.js$/.test(url.pathname))return;
  // Desktop ships a named useAuthStore export with a versioned filename.
  // Resolve only that module from the running frontend, without pinning its build hash.
  const read=async path=>{
    const response=await fetch(path,{mode:'same-origin',redirect:'error',cache:'force-cache'});
    return response.ok?response.text():'';
  };
  const index=await read(url);
  const main=index.match(/\.\/main-[\w-]+\.js\b/)?.[0];
  const source=main?await read(new URL(main,url)):index;
  const auth=source.match(/import\(\s*["'\x60](\.\/authStore-[\w-]+\.js)["'\x60]\s*\)/)?.[1];
  if(!auth)return;
  const module=await import(new URL(auth,url).href);
  return module.useAuthStore?.();
}

export async function cloudCredentials(api,getWorkspace=desktopWorkspace){
  const requestURL=api.apiURL?.(root+'/quote');
  if(requestURL&&globalThis.location&&new URL(requestURL,location.href).origin!==location.origin)
    throw Error('Open Zura Studio in the local ComfyUI window to check cloud prices.');
  const fromHeaders=value=>{
    const headers=new Headers(value||{});
    const key=headers.get('x-api-key'),token=headers.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    return key?{api_key_comfy_org:key}:token?{auth_token_comfy_org:token}:null;
  };
  const current=fromHeaders(await api.getRequestAuthHeaders?.({method:'POST'}));
  if(current)return current;
  let workspace;
  try{workspace=await getWorkspace();}catch{/* Older frontends use the normal Comfy API fields. */}
  if(workspace?.getWorkspaceAuthHeader){
    const headers=await workspace.getWorkspaceAuthHeader();
    // Never reuse another account's last graph credential after a workspace change.
    return fromHeaders(headers)||{};
  }
  return api.apiKey?{api_key_comfy_org:api.apiKey}:api.authToken?{auth_token_comfy_org:api.authToken}:{};
}

export async function runCloud(api,shot,current,onSubmit){
  const credentials=await cloudCredentials(api);
  if(!current())return null;
  const q=await cloudRequest(api,'/quote',{...shot,...credentials});
  if(!current()||!await confirmPrice(q,shot.mode==='director')||!current())return null;
  onSubmit?.(q.id);
  try{return await cloudRequest(api,'/'+q.id+'/submit',{});}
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
