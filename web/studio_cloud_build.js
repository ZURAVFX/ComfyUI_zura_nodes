/* Local API-workflow export. A build file is neither a media bundle nor a job.
   The actual host inventory is checked by prepareCloudWorkflow at capture time. */
const providerNode = /^(?:ComfyCloud|LtxApi|Zura(?:Gemini|ChatGPT|OpenAI|Browser)|OpenAI|Gemini|Seedance|ByteDance|MiniMaxHailuo|Flux\d+ImageNode)|(?:APIKey|BrowserSession|PartnerAPI)/i;
const secretField = /^(?:auth|authorization|bearer|cookie|setcookie|password|passwd|secret|credentials?|session|sessionid|apikey|accesskey|privatekey|token|authtoken|refreshtoken|accesstoken|clientsecret|tokencomfyorg|authTokenComfyOrg|apiKeyComfyOrg|headers)$/i;
const token = /\b(?:Bearer\s+\S+|Basic\s+[\w+/=]{12,}|sk-[\w-]{12,}|comfyui-[a-zA-Z0-9_-]{24,}|hf_\w{12,}|gh[pousr]_\w{12,}|eyJ[\w-]{6,}\.[\w-]+\.[\w-]+)|-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:password|api[_-]?key|authorization|access[_-]?token|client[_-]?secret)\s*["']?\s*[:=]\s*\S/i;
const localPath = /(?:^|[\s"'=([,])(?:[A-Za-z]:[\\/]|\\\\|\/[^\s/]|\/\/|~[\\/]|\.\.[\\/])|[\\/]\.\.[\\/]|\b(?:https?|file|blob|data|ftp|wss?):(?:\/\/|[^\s]+,)/i;
const plain = value => value!==null && typeof value==='object' && !Array.isArray(value) &&
  (Object.getPrototypeOf(value)===Object.prototype || Object.getPrototypeOf(value)===null);
const fail = message=>{throw Error(message);};
const invalid = () => fail('This stage is not a complete ComfyUI API workflow. Open the current stage in Graph view and try again.');
const privateValue = () => fail('This graph contains a credential, website address or private file path. Remove it before exporting.');
function scan(value,depth=0) {
  if(depth>48)invalid();
  if(typeof value==='string'){
    if(token.test(value)||localPath.test(value))privateValue();
    // Director and several video loaders embed their media list as JSON.
    if(/^\s*[\[{]/.test(value)){
      let nested;
      try{nested=JSON.parse(value);}catch{/* Ordinary prompt. */}
      if(nested)scan(nested,depth+1);
    }
    return;
  }
  if(value===null||typeof value==='boolean'||Number.isFinite(value))return;
  if(Array.isArray(value)){for(const item of value)scan(item,depth+1);return;}
  if(!plain(value))invalid();
  for(const [key,item] of Object.entries(value)){
    if(['__proto__','prototype','constructor','toJSON'].includes(key))invalid();
    if(secretField.test(key.replace(/[^a-z0-9]/gi,''))||localPath.test(key)||token.test(key))privateValue();
    scan(item,depth+1);
  }
}

export function verifyCloudWorkflow(graph,info){
  if(!plain(graph)||!Object.keys(graph).length||Object.keys(graph).length>5000)invalid();
  const deps=new Map();
  for(const [id,node] of Object.entries(graph)){
    if(!id.trim()||!plain(node)||typeof node.class_type!=='string'||!node.class_type.trim()||!plain(node.inputs))invalid();
    const spec=info?.[node.class_type];
    if(providerNode.test(node.class_type)||spec?.api_node||spec?.python_module?.startsWith('comfy_api_nodes.'))
      fail('This stage calls a provider. Use its own sign-in and cost review instead of exporting it as a local workflow.');
    if(info&&!spec)fail('A required node is unavailable in this ComfyUI session. Check Setup before exporting.');
    const links=[];
    for(const value of Object.values(node.inputs)){
      if(!Array.isArray(value))continue;
      const [source,port]=value;
      if(value.length!==2||typeof source!=='string'||!Object.hasOwn(graph,source)||!Number.isInteger(port)||port<0)invalid();
      const outputs=info?.[graph[source]?.class_type]?.output;
      if(Array.isArray(outputs)&&port>=outputs.length)invalid();
      links.push(source);
    }
    deps.set(id,links);
  }
  const checking=new Set(),done=new Set();
  function visit(id){
    if(done.has(id))return;
    if(checking.has(id))invalid();
    checking.add(id);
    for(const source of deps.get(id))visit(source);
    checking.delete(id);done.add(id);
  }
  for(const id of deps.keys())visit(id);
  if(info&&!Object.values(graph).some(n=>info[n.class_type]?.output_node===true))
    fail('The selected stage has no registered output. Choose a complete graph.');
  scan(graph);
  return graph;
}

export function downloadCloudWorkflow(doc,graph,title='Studio'){
  const json=JSON.stringify(verifyCloudWorkflow(graph),null,2);
  const filename='Zura-'+String(title).replace(/[^a-zA-Z0-9_-]+/g,'-').slice(0,72).replace(/-+$/,'')+'-api.json';
  const file=new Blob([json],{type:'application/json'});
  if(file.size>16*1024*1024)fail('This graph is too large for a standalone build file. Remove embedded media and try again.');
  const link=doc.createElement('a');
  link.href=URL.createObjectURL(file);
  link.download=filename;
  try{doc.body.append(link);link.click();}
  finally{link.remove();const url=link.href;setTimeout(()=>URL.revokeObjectURL(url),1000);}
  return filename;
}
