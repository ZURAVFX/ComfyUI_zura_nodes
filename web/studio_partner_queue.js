import {requireCreditSession,queueCreditPrompt} from './studio_credit_session.js';

// Partner quotes never need media to be sent. The graph is kept in memory until
// the user has seen the transfer, cost and delivery for the exact selection.
export function reviewPartnerGraph(ui,{title,summary,media,price}){
  const doc=ui.page.ownerDocument,dialog=doc.createElement('dialog');
  dialog.className='zh3-confirm';
  dialog.setAttribute('aria-label','Review cloud render');
  const add=(tag,text)=>{const el=doc.createElement(tag);el.textContent=text;dialog.append(el);return el;};
  add('strong',title+' · Comfy Credits');
  add('h2','Review cloud render');
  add('p',summary);
  add('p',media);
  add('p',price);
  add('small','The final charge can vary. Cancellation can still use credits.');
  const actions=add('div','');
  for(const [label,value] of [['Cancel','cancel'],['Render with credits','send']]){
    const button=doc.createElement('button');
    button.type='button';button.textContent=label;
    button.autofocus=value==='cancel';
    button.onclick=()=>dialog.close(value);actions.append(button);
  }
  return new Promise(resolve=>{
    ui.partnerDialog=dialog;
    dialog.addEventListener('close',()=>{dialog.remove();ui.partnerDialog=null;resolve(dialog.returnValue==='send');},{once:true});
    ui.owner.root.append(dialog);dialog.showModal();
  });
}

export function savePartnerReceipt(ui,storageKey,pending){
  if(!globalThis.localStorage||ui.storage!==globalThis.localStorage||!storageKey)
    throw Error('Allow persistent browser storage before submitting a paid render.');
  const stored=JSON.parse(ui.storage.getItem(storageKey)||'{}');
  if(stored?.job||stored?.pendingSubmission)throw Error('Check the existing job before submitting another render.');
  ui.pendingSubmission=pending;
  try{
    if(ui.save()===false||JSON.parse(ui.storage.getItem(storageKey)||'{}')?.pendingSubmission?.requestId!==pending.requestId)
      throw Error();
  }catch{
    ui.pendingSubmission=null;
    throw Error('Free browser storage before starting a paid render.');
  }
}

export async function submitPartnerGraph(ui,{graph,config,summary,media,price,title,storageKey,current}){
  if(ui.reviewing||ui.submitting||ui.job||ui.pendingSubmission||ui.disposed)return;
  ui.reviewing=true;
  try{
    if(!graph||!config||![summary,media,price,title].every(value=>typeof value==='string'&&value.trim()))
      throw Error('Check the cloud recipe, media and cost before submitting.');
    const snapshot=JSON.stringify([graph,config]);
    const valid=()=>!ui.disposed&&!ui.job&&!ui.pendingSubmission&&current()&&snapshot===JSON.stringify([graph,config]);
    const session=await requireCreditSession(ui.api,'/prompt');
    if(!valid()||!await reviewPartnerGraph(ui,{title,summary,media,price})||!valid())return;
    const requestId=crypto.randomUUID();
    const pending={requestId,started:Date.now(),config:{...config,comfyCredits:true},
      stages:Object.fromEntries(Object.entries(graph).map(([id,node])=>[id,node._meta?.title||node.class_type]))};
    savePartnerReceipt(ui,storageKey,pending);
    ui.submitting=true;ui.message('Submitting to ComfyUI…');ui.render();
    try{
      const workflow={version:0.4,nodes:[],links:[],groups:[],config:{},last_node_id:0,last_link_id:0,extra:{zuraCreditRequest:requestId}};
      const {prompt_id}=await queueCreditPrompt(ui.api,graph,workflow,session);
      if(ui.pendingSubmission===pending){
        ui.job={...pending,id:prompt_id};ui.pendingSubmission=null;
        ui.message('Queued with Comfy Credits.');
      }
    }catch(error){
      if([400,401,403,422].includes(error.status)){
        ui.pendingSubmission=null;
        if([401,403].includes(error.status))ui.creditSession=false;
        ui.message('ComfyUI rejected the request. Check your sign-in and cloud settings.');
      }else ui.message('Checking the original paid request. Studio will not resubmit it.');
    }finally{
      ui.submitting=false;ui.save();
      if(!ui.disposed&&(ui.job||ui.pendingSubmission))ui.startPolling();
    }
  }catch(error){
    if([401,403].includes(error.status))ui.creditSession=false;
    ui.message(error.message);
  }finally{ui.reviewing=false;if(!ui.disposed)ui.render();}
}
