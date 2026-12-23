import {h3Steps} from './studio_h3_quality.js';
/** Move endpoint stills between local input folders, without queuing a render. */
import {hasHDREndpoint} from './studio_ltx_hdr_endpoints.js';
import {coreProfile} from './studio_core_profile.js';

const validName=name=>typeof name==='string'&&/^[^/\\:\[\]\x00-\x1f]+\.(png|jpe?g|webp)$/i.test(name);
const validStill=a=>a?.subfolder==='zura_frames'&&validName(a.filename)&&a.file==='zura_frames/'+a.filename&&
  (!a.type||a.type==='input')&&[a.width,a.height].every(n=>Number.isSafeInteger(n)&&n>0);

export function canOpenSharedDirector(ui,c){
  const host=ui.studio;
  // Hosted sizes and durations describe a separate provider job. Never use a
  // hidden local duration, convert EXRs to thumbnails, or drop an audio guide.
  return host?.host?.kind==='comfy'&&!host.aeSession&&!coreProfile()&&!ui.creditMode&&
    ['127.0.0.1','localhost','[::1]'].includes(globalThis.location?.hostname)&&
    ['h3','ltx'].includes(c.engine)&&ui.recipe().fps===24&&(c.steps===8||c.engine==='h3'&&c.steps===h3Steps(c.steps))&&
    Number.isSafeInteger(c.frames)&&c.frames>=2&&c.frames<=ui.recipe().maxFrames&&
    Number.isSafeInteger(c.seed)&&c.seed>=0&&c.seed<=0xffffffff&&
    !c.ae_frame_contract&&!c.audio&&!c.audioEnabled&&!c.twoStage&&!c.fast&&
    !c.custom_loras?.length&&!c.wan_high_loras?.length&&!c.wan_low_loras?.length&&
    !hasHDREndpoint(c)&&c.hdrOutput==='sdr'&&c.studioDelivery?.output!=='hdr'&&c.studioDelivery?.input!=='hdr'&&
    validStill(c.first)&&(!c.last||validStill(c.last))&&
    [c.width,c.height].every(n=>Number.isInteger(n)&&n>=256&&n<=4096&&n%32===0)&&c.width*c.height<=8388608;
}

function sameOrigin(api,path){
  const url=new URL(api.apiURL(path),location.href);
  if(url.origin!==location.origin)throw Error('Open both workspaces in the same local ComfyUI.');
  return path;
}

async function localCopy(ui,asset,current){
  const {api}=ui;
  const source='/view?'+new URLSearchParams({filename:asset.filename,subfolder:'zura_frames',type:'input'});
  const options={mode:'same-origin',redirect:'error',skipStatusRetry:true,timeoutMs:300000};
  const response=await api.fetchApi(sameOrigin(api,source),{...options,cache:'no-store'});
  if(!response.ok)throw Error('The original frame is missing. Add it again.');
  const blob=await response.blob();
  if(!blob.size||blob.size>512*1024**2)throw Error('Choose an image smaller than 512 MB.');
  const bitmap=await createImageBitmap(blob);
  const changed=bitmap.width!==asset.width||bitmap.height!==asset.height;
  bitmap.close();
  if(changed)throw Error('The frame dimensions changed. Add it again before opening Director.');
  current();
  const data=new FormData();
  data.append('image',blob,asset.filename);
  data.append('subfolder','zura_director');
  data.append('overwrite','false');
  const result=await api.fetchApi(sameOrigin(api,'/upload/image'),{...options,method:'POST',body:data});
  if(!result.ok)throw Error('Could not copy this frame to Director on this computer.');
  const file=await result.json();
  if(file.subfolder!=='zura_director'||!validName(file.name)||file.type&&file.type!=='input')
    throw Error('The local frame copy could not be verified.');
  return {name:asset.name||asset.filename,width:asset.width,height:asset.height,
    filename:file.name,subfolder:file.subfolder,file:file.subfolder+'/'+file.name};
}

export async function openSharedDirector(ui,Director){
  if(ui.busy()||ui.reviewing||ui.closed||ui.owner.mode!=='frames')return;
  const c=ui.config();
  if(!canOpenSharedDirector(ui,c))return;
  const source=JSON.stringify(c);
  const stills=[c.first,...(c.last?[c.last]:[])];
  const summary=(c.engine==='ltx'?'LTX 2.5':'MiniMax H3')+' · '+c.frames+' frames at 24 fps · '+
    (c.outputWidth||c.width)+' × '+(c.outputHeight||c.height)+' px';
  if(!globalThis.confirm('Open in Shared Director?\n\n'+summary+
    '\nCopy '+(c.last?'both stills':'the first still')+' locally as timeline guides. Director uses its own sampling recipe. You can review quality and timing before rendering. No media goes to Comfy Cloud and no credits are spent now.'))return;
  const owner=ui.owner;
  try{
    const target=owner.director??=new Director(owner);
    const snapshot=target.draftSignature();
    const current=()=>{
      if(ui.closed||owner.mode!=='frames'||ui.creditMode||source!==JSON.stringify(ui.config())||
         owner.director!==target||target.busy()||target.reviewing||target.timelineDrag||target.draftSignature()!==snapshot)
        throw Error('One of the shots changed or is busy. Check both drafts and try again.');
    };
    current();
    if(target.hasDraftInputs()&&!globalThis.confirm('Keep the current Director draft in History and open this shot?\n\nYou can switch back to the saved draft from Director history.'))return;
    if(ui.save()===false)throw Error('Free browser storage before copying the shot.');
    ui.importingDirector=true;ui.render();ui.message('Copying frames on this computer…');
    const clips=[];
    for(const still of stills){
      current();
      const asset=await localCopy(ui,still,current);
      const startFrame=clips.length?c.frames-1:0;
      clips.push({kind:'image',id:crypto.randomUUID(),asset,startFrame,endFrame:startFrame+1,
        strength:1,text:'',useOriginal:false,isEndFrame:startFrame!==0});
    }
    current();
    const draft=target.defaults({...c,clips,fps:24,sizePreset:c.sizePreset==='source'?'source':'custom'});
    target.acceptEndpointDraft(draft,c);
    ui.message('');
    owner.show('director');
    target.message('Frames copied locally. Check the guides and quality before reviewing your render.');
  }catch(error){ui.message(error.message||'Could not open this shot in Director.');}
  finally{ui.importingDirector=false;ui.render();}
}