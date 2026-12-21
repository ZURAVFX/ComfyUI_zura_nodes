// A workspace captures its store at construction, including late job callbacks.
export function memoryStorage(){
  const values=new Map();
  return {getItem:key=>values.get(String(key))??null,setItem:(key,value)=>values.set(String(key),String(value)),removeItem:key=>values.delete(String(key)),key:index=>[...values.keys()][index]??null,get length(){return values.size;}};
}
const fallback=memoryStorage();
export function normalStudioStorage(){try{return globalThis.localStorage||fallback;}catch{return fallback;}}
export function workspaceStorage(owner){return owner?.storage||normalStudioStorage();}
const workspacePreference='zura-start-workspace-v1';
const browseSpaces=new Set(['home','image','video','audio']);
export function preferredStudioWorkspace(storage){
  try{
    const saved=storage.getItem(workspacePreference);
    if(browseSpaces.has(saved))return saved;
    // Keep in-flight and older drafts browsable after upgrading.
    let image;try{image=JSON.parse(storage.getItem('zura-image-workspace-v1')||'null');}catch{}
    if(image?.job||image?.pendingSubmission)return 'image';
    if(storage.getItem('genj-studio-project'))return 'video';
    if(image?.draft?.prompt||image?.draft?.references?.length||image?.items?.length)return 'image';
    if(storage.getItem('zura-stem-separation-v1'))return 'audio';
    if(storage.getItem('zura-director-v1')||storage.getItem('zura-first-last-v1')||storage.getItem('zura-reference-video-v1'))return 'video';
  }catch{}
  return 'home';
}
export function rememberStudioWorkspace(storage,mode){
  try{if(browseSpaces.has(mode))storage.setItem(workspacePreference,mode);}catch{}
}
export function aeStudioStorage(id,backing){
  // No capability or broker token is ever written here. Each tab has its own backing.
  if(!backing)try{backing=globalThis.sessionStorage;}catch{}
  backing=backing||memoryStorage();const current=new Map(),prefix=`zura-ae:${id}:`;
  return {getItem(key){key=String(key);if(current.has(key))return current.get(key);try{return backing.getItem(prefix+key);}catch{return null;}},setItem(key,value){key=String(key);current.set(key,String(value));try{backing.setItem(prefix+key,value);}catch{}},removeItem(key){key=String(key);current.set(key,null);try{backing.removeItem(prefix+key);}catch{}}};
}
