/**
 * A local ComfyUI API object only has authToken/apiKey while its own queue
 * action is running. Reading or setting those shared fields can charge the
 * wrong workspace. Get the active session for each request instead.
 */
const signInRequired = () => Object.assign(
  Error('Sign in to ComfyUI, then check Comfy Credits again.'), {status:401}
);

function localEndpoint(api, path){
  const page = globalThis.location;
  if(!page) return; // Headless contract tests.
  const target = new URL(api.apiURL?.(path) || path, page.href);
  if(!['localhost','127.0.0.1','[::1]'].includes(page.hostname) ||
     target.origin !== page.origin || !['http:','https:'].includes(target.protocol) ||
     target.username || target.password || !target.pathname.endsWith(path)){
    throw Object.assign(Error('Open Studio in your local ComfyUI window to use Comfy Credits.'), {status:403});
  }
}

// Desktop returns empty request headers for local API calls. The running
// frontend exports its workspace store through a versioned module. Resolve
// that accessor once, never cache the account, headers or session.
let workspaceAccessor;
async function desktopWorkspace(){
  if(workspaceAccessor) return workspaceAccessor();
  const entry = globalThis.document?.querySelector?.('script[type="module"][src*="assets/index-"]');
  if(!entry || !globalThis.location) return;
  const url = new URL(entry.src);
  if(url.origin !== location.origin || !/^\/assets\/index-[\w-]+\.js$/.test(url.pathname)) return;
  const read = async path => {
    const response = await fetch(path, {mode:'same-origin', redirect:'error', cache:'force-cache'});
    return response.ok ? response.text() : '';
  };
  const index = await read(url);
  const main = index.match(/import\(\s*["'\x60](\.\/main-[\w-]+\.js)["'\x60]\s*\)/)?.[1];
  const source = main ? await read(new URL(main,url)) : index;
  const auth = source.match(/import\(\s*["'\x60](\.\/authStore-[\w-]+\.js)["'\x60]\s*\)/)?.[1];
  if(!auth) return;
  const module = await import(new URL(auth,url).href);
  workspaceAccessor = module.useAuthStore;
  return workspaceAccessor?.();
}

function bearer(value){
  return new Headers(value || {}).get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
}
export async function cloudCredentials(api, getWorkspace=desktopWorkspace, path='/zura/studio/h3-cloud/quote'){
  localEndpoint(api,path);
  try{
    let token = bearer(await api.getRequestAuthHeaders?.({method:'POST'}));
    if(!token){
      const workspace = await getWorkspace();
      token = bearer(await workspace?.getWorkspaceAuthHeader?.());
    }
    return token ? {auth_token_comfy_org:token} : {};
  }catch{
    // Avoid propagating provider exceptions that could include session data.
    throw signInRequired();
  }
}

export async function hasCreditSession(api){
  try{return !!(await cloudCredentials(api)).auth_token_comfy_org;}
  catch{return false;}
}

export async function requireCreditSession(api, path){
  const credentials = await cloudCredentials(api, desktopWorkspace, path);
  if(!credentials.auth_token_comfy_org) throw signInRequired();
  return credentials;
}

export async function queueCreditPrompt(api, graph, workflow, reviewedSession){
  const credentials = await requireCreditSession(api, '/prompt');
  if(reviewedSession && reviewedSession.auth_token_comfy_org!==credentials.auth_token_comfy_org)
    throw Object.assign(Error('Your Comfy session changed. Review the render again.'),{status:401});
  // Mirrors ComfyApi.queuePrompt. Comfy strips sensitive extra_data from
  // queue and history. Never put a token in the graph or workflow metadata.
  const requestId = workflow?.extra?.zuraCreditRequest;
  const body = {
    client_id:api.clientId ?? '', prompt:graph,
    extra_data:{...credentials, comfy_usage_source:'comfyui-frontend', extra_pnginfo:{workflow}}
  };
  if(/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(requestId)) body.prompt_id = requestId;
  let response;
  try{
    response = await api.fetchApi('/prompt',{
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
      mode:'same-origin', redirect:'error', skipStatusRetry:true
    });
  }catch{
    throw Error('No receipt from ComfyUI. Check the queue before submitting again.');
  }
  if(!response.ok){
    if(response.status === 401) throw signInRequired();
    throw Object.assign(Error('ComfyUI returned HTTP '+response.status+' for this shot.'), {status:response.status});
  }
  try{
    const {prompt_id} = await response.json();
    if(typeof prompt_id === 'string' && prompt_id) return {prompt_id};
  }catch{/* Missing receipts must only trigger a queue lookup. */}
  throw Error('ComfyUI returned an incomplete receipt. Check the queue before submitting again.');
}
