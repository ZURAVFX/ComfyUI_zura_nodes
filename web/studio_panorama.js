import {AttachmentPreview,attachmentFileURL,removableAttachment,setAttachmentThumbnail,setAttachmentVideoThumbnail} from './studio_composer_patterns.js';
import {openStudioGraph} from './studio_graph_view.js';
import {playbackFile} from './studio_delivery_formats.js';
import {workspaceStorage} from './studio_storage.js';
import {frameSourceResolution} from './frame_source_resolution.js';
import {RESOLUTION_SHAPES, ResolutionPicker} from './studio_resolution.js';
import {openPanoramaEditor} from './studio_panorama_editor.js';
import {ClipTrimmer} from './studio_trim.js';
import {installOwnedExecuting} from './studio_progress.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {StudioModelDownloads} from './studio_model_download.js';
const KEY='zura-panorama-camera-v1';
const CAMERA_SIZE={minDimension:256,maxDimension:4096,maxPixels:8_388_608,outputStep:8,minOutputDimension:256};
const cameraPresets=Object.fromEntries(RESOLUTION_SHAPES.filter(([, , ratio])=>ratio).map(([id, , ratio])=>[id,ratio]));
function cameraOutputChoice(state){
  // Older drafts stored both source modes as 'source' and custom sizes as 'W,H'.
  const legacy=/^(\d+),(\d+)$/.exec(state.size||'');
  const megapixels=Math.min(8.35,Math.max(.25,Number(state.megapixels)||1));
  if(legacy)return {shape:'custom',width:Number(legacy[1]),height:Number(legacy[2]),megapixels};
  const preset=state.size||'source';
  const shape=preset==='source'&&(state.sourceSize??!state.size)?'source_size':preset;
  return {shape,megapixels,width:Number(state.width)||1920,height:Number(state.height)||1080};
}
// SaveVideo returns native Windows separators; the validated API uses URL paths.
const mediaRef=file=>file?{...file,subfolder:(file.subfolder||'').replaceAll('\\','/')}:file;
const view=file=>'/view?'+new URLSearchParams({filename:file.filename,subfolder:mediaRef(file).subfolder,type:file.type||'output'});
const sourceView=asset=>{
  if(asset.preview_url||asset.url)return asset.preview_url||asset.url;
  const path=String(asset.file||'').replaceAll('\\','/'),slash=path.lastIndexOf('/');
  return path?view({filename:path.slice(slash+1),subfolder:slash<0?'':path.slice(0,slash),type:'input'}):'';
};

/** A camera workspace in the existing shell, using the native Panorama editor and LTX 2.5. */
export class PanoramaCameraWorkspace{
  constructor(owner){this.storage=workspaceStorage(owner);
    this.owner=owner;this.app=owner.app;this.api=owner.api;this.studio=owner.studio;
    let saved={};try{saved=JSON.parse(this.storage.getItem(KEY))||{};}catch{}
    this.state=saved.state||{};this.state.geometryMode='temporal_scene';if(this.state.cameraRecipe!=='temporal-scene-ltx25-v1'){for(const key of ['geometry','camera','cameraReviewed','warp','selection','guidePreview','opening','look','result'])delete this.state[key];}this.state.cameraRecipe='temporal-scene-ltx25-v1';this.job=saved.job||null;this.pendingSubmission=saved.pendingSubmission||null;
    const selected=this.state.selection||this.job?.config?.selection||this.pendingSubmission?.config?.selection;
    if(!this.state.productOrbit&&selected?.width&&selected?.height&&(this.state.geometry||this.job||this.pendingSubmission)){
      // Keep previously prepared camera geometry, guides and renders on their saved canvas.
      const canvas=this.dimensions();
      if(canvas.width!==selected.width||canvas.height!==selected.height){
        Object.assign(this.state,{size:'custom',width:selected.width,height:selected.height});
      }
    }
    this.page=document.createElement('section');this.page.className='zpc-page';
    this.page.innerHTML=`<header class="zpc-heading"><div><strong>Change camera angle</strong></div><button type="button" data-new>New shot</button></header>
      <div class="zpc-viewer"><div data-empty><h2>Find a new angle.</h2><p>Import a clip, then position the camera.</p></div><video data-result controls playsinline preload="metadata" hidden></video><span class="zpc-media-label" data-media-label hidden></span>
      <div class="zpc-progress" data-progress hidden><div><strong data-progress-title>Preparing</strong><button type="button" data-cancel>Cancel run</button></div><progress data-bar max="100" aria-label="Camera shot processing progress"></progress><span data-progress-detail role="status"></span></div></div>
      <form class="zpc-composer zc-prompt-card"><div class="zpc-title"><strong data-title>Prepare your camera shot</strong><button type="button" data-edit hidden>Edit camera</button></div>
      <div class="zpc-attachments"><button type="button" data-source>Add source video</button><button type="button" data-look>Look image · optional</button><button type="button" data-create-look hidden>Create look image</button><button type="button" data-remove-look aria-label="Remove look image" hidden>×</button><button type="button" data-original hidden>View original</button><button type="button" data-warp hidden>View camera guide</button><a data-download hidden download>Download take</a></div>
      <input data-source-file type="file" accept="video/*,.mov,.mkv" hidden><input data-look-file type="file" accept="image/png,image/jpeg,image/webp" hidden>
      <label class="zc-sr-only" for="zpc-prompt">Camera shot direction</label><textarea id="zpc-prompt" data-prompt placeholder="Describe the shot or lighting. The 3D editor controls the camera angle…" maxlength="12000"></textarea>
      <div class="zpc-orbit" data-orbit hidden>
        <div><select data-direction aria-label="Orbit direction"><option value="1">Orbit left</option><option value="-1">Orbit right</option></select>
        <input type="range" data-arc aria-label="Total arc in degrees" min="1" max="8" step="1" value="6"><output data-degrees>6°</output></div>
        <p>Use a steady shot with the product centred. A small crop keeps the edges filled. Check glass and fine detail.</p>
      </div>
      <div class="zc-prompt-bottom"><div class="zc-prompt-tools"><select class="zpc-model zc-tool" data-method aria-label="Camera method"><option value="ltx">LTX 2.5 · Camera</option><option value="product">Product orbit</option></select>
      <details class="zc-tool-popup zpc-resolution"><summary aria-label="Output resolution">Resolution</summary><div class="zc-tool-panel"></div></details>
      <details class="zc-tool-popup zpc-trim"><summary data-length>Trim footage</summary><div class="zc-tool-panel"><div data-timeline></div><p>Up to 5 seconds in this preview. Original timing and audio are retained.</p></div></details>
      </div><button class="zpc-primary" type="submit" data-generate>Prepare geometry</button></div><p data-message role="status" hidden></p></form>`;
    owner.root.append(this.page);
    this.page.querySelector('.zpc-viewer').after(this.$('progress'));
    const setup=document.createElement('details');setup.className='zc-tool-popup';
    this.page.querySelector('.zc-prompt-tools').append(setup);
    this.modelDownloads=new StudioModelDownloads(setup,(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.refreshSetup());
    this.modelDownloads.mountQuick(this.page.querySelector('.zpc-composer'));
    const refresh=document.createElement('button');refresh.type='button';refresh.textContent='Check setup';
    refresh.onclick=()=>this.refreshSetup();this.page.querySelector('.zc-prompt-tools').append(refresh);
    this.$('prompt').value=this.state.prompt||'';
    this.$('method').onchange=async()=>{
      if(this.busy())return;
      this.state.productOrbit=this.$('method').value==='product';
      delete this.state.result;
      if(this.state.source)this.showMedia('source');
      this.status=null;this.save();this.render();await this.refreshSetup();
    };
    const changeArc=()=>{
      if(this.busy())return;
      this.state.orbitArc=Number(this.$('arc').value)*Number(this.$('direction').value);
      if(this.state.result){delete this.state.result;this.showMedia('source');}
      this.save();this.render();
    };
    this.$('arc').oninput=changeArc;
    this.$('direction').onchange=changeArc;
    const details=this.page.querySelector('.zpc-resolution');
    this.sizePicker=new ResolutionPicker(details,{
      prefix:'zpc-resolution',cap:{step:8,min:256,max:4096,maxPixels:CAMERA_SIZE.maxPixels},
      change:patch=>{
        if(this.busy())return;
        const previous=this.dimensions();
        if(patch.shape){
          this.state.size=patch.shape==='source_size'?'source':patch.shape;
          this.state.sourceSize=patch.shape==='source_size';
          if(patch.shape==='custom'){this.state.width=previous.width;this.state.height=previous.height;}
        }
        if(patch.megapixels!==undefined)this.state.megapixels=patch.megapixels;
        if(patch.width!==undefined){this.state.width=patch.width;this.state.height=patch.height;}
        this.applySize(previous);
      },
    });
    const stageToggle=this.page.ownerDocument.createElement('label');
    stageToggle.className='zpc-two-stage';
    stageToggle.innerHTML='<input data-two-stage type="checkbox"/>Two-stage upscale';
    this.sizePicker.$('hint').before(stageToggle);
    this.$('two-stage').checked=!!this.state.config?.two_stage;
    this.trimmer=new ClipTrimmer(this.$('timeline'),{onCommit:range=>{this.state.config={...this.state.config,...range};this.invalidate();},onSeek:time=>{this.showMedia('source');this.$('result').currentTime=time;}});
    this.attachmentPreview=new AttachmentPreview(this.page.querySelector('.zpc-viewer'));
    for(const key of ['source','look']){
      const button=this.$(key);button.classList.add('zc-attachment');button.textContent='';button.append(this.page.ownerDocument.createElement('span'));
    }
    this.sourceAttachment=removableAttachment(this.$('source'),'Remove source video',()=>this.reset());
    this.$('source').onclick=()=>{if(this.state.source){this.attachmentPreview.close();this.showMedia('source');}else this.$('source-file').click();};
    this.$('look').onclick=()=>{
      const asset=this.state.look;
      if(asset)this.attachmentPreview.show({kind:'image',url:attachmentFileURL(this.api,asset),name:asset.name||'Look image'},this.$('look'));
      else this.$('look-file').click();
    };
    this.$('source-file').onchange=e=>this.upload('source',e.target.files[0]);this.$('look-file').onchange=e=>this.upload('look',e.target.files[0]);
    this.$('remove-look').onclick=()=>{this.attachmentPreview.close();delete this.state.look;delete this.state.result;this.save();this.render();};
    this.$('create-look').onclick=()=>this.createLook();this.$('edit').onclick=()=>this.editCamera();this.$('original').onclick=()=>this.showMedia('source');this.$('warp').onclick=()=>this.showMedia('warp');
    this.$('cancel').onclick=()=>cancelOwnedJob(this);
    this.$('new').onclick=()=>{if(this.busy())return;this.reset();};
    this.$('two-stage').onchange=()=>{
      if(this.busy())return;
      const previous=this.dimensions();
      this.state.config={...this.state.config,two_stage:this.$('two-stage').checked};
      delete this.state.result;
      this.applySize(previous);
    };
    this.$('prompt').oninput=()=>{this.state.prompt=this.$('prompt').value;delete this.state.result;this.save();};
    this.page.querySelector('form').onsubmit=e=>{e.preventDefault();this.generate();};
    this.page.addEventListener('dragover',e=>{if(e.dataTransfer?.types?.includes('Files'))e.preventDefault();});
    this.page.addEventListener('drop',e=>{
      const file=e.dataTransfer?.files?.[0];if(!file)return;
      e.preventDefault();
      const image=file.type.startsWith('image/');
      if(this.state.productOrbit&&image)return this.message('Choose a video for Product orbit.');
      void this.upload(image?'look':'source',file);
    });
    this.disposeExecuting=installOwnedExecuting(this.api,e=>{const d=e.detail;if(d?.prompt_id!==this.job?.id)return;this.activeNode=d.node;this.sampleStart=null;this.$('bar').removeAttribute('value');this.$('progress-title').textContent=this.job.stages?.[d.node]||'Preparing camera shot';});
    this.progress=e=>{const d=e.detail;if(d?.prompt_id!==this.job?.id||!d.max)return;const now=Date.now();this.sampleStart??=now;this.$('bar').value=100*d.value/d.max;const eta=d.value>=2?Math.round((now-this.sampleStart)/1000/Math.max(1,d.value-1)*(d.max-d.value)):null;this.$('progress-detail').textContent=`${d.value} of ${d.max}${eta!==null?' · about '+eta+'s left in this step':''} · ${this.elapsed()}`;};
    this.api.addEventListener?.('progress',this.progress);
    this.render();if(this.state.result)this.showMedia('result');else if(this.state.warp&&!this.state.productOrbit)this.showMedia('warp');else if(this.state.source)this.showMedia('source');
  }
  $(id){return this.page.querySelector('[data-'+id+']');}
  fetch(path,body){return this.owner.fetch(path,body);}
  busy(){return !!(this.job||this.pendingSubmission||this.submitting||this.uploading||this.editor);}
  message(text){this.$('message').textContent=text||'';this.$('message').hidden=!text;}
  dimensions(){
    const {shape,width,height,megapixels}=cameraOutputChoice(this.state);
    if(shape==='custom'){
      const snap=value=>Math.max(256,Math.min(4096,Math.round(value/8)*8));
      return {width:snap(width),height:snap(height)};
    }
    const sourceMode=shape==='source_size'||shape==='source';
    const ratio=cameraPresets[shape]||16/9;
    const source=sourceMode&&this.state.source?.width&&this.state.source?.height?this.state.source:null;
    const guide=source||{width:Math.round(144*ratio),height:144};
    const dimensionStep=this.state.productOrbit?8:this.state.config?.two_stage?128:64;
    const size=frameSourceResolution(guide,{...CAMERA_SIZE,dimensionStep},shape==='source_size'&&source?null:megapixels);
    return {width:size.outputWidth,height:size.outputHeight};
  }
  applySize(previous){
    const next=this.dimensions();
    if(next.width!==previous.width||next.height!==previous.height)this.invalidate();
    else{this.save();this.render();}
  }
  config(){
    const size=this.dimensions(),orbit=!!this.state.productOrbit;
    const {product_orbit,orbit_arc,...config}=this.state.config||{};
    return {start:0,duration:Math.min(2,this.state.source?.duration||2),...config,...size,
      two_stage:!orbit&&!!this.state.config?.two_stage,geometry_mode:'temporal_scene',
      ...(orbit?{product_orbit:true,orbit_arc:this.state.orbitArc||6}:{})};
  }
  cameraStage(){return this.state.productOrbit?'render':!this.state.geometry?'geometry':!this.state.warp?'warp':'render';}
  save(){try{this.storage.setItem(KEY,JSON.stringify({state:this.state,job:this.job,pendingSubmission:this.pendingSubmission}));return true;}catch{this.message('Browser storage is full. Clear old Studio history before starting a run.');return false;}}
  invalidate(){if(this.busy())return;delete this.state.geometry;delete this.state.camera;delete this.state.cameraReviewed;delete this.state.warp;delete this.state.result;delete this.state.selection;delete this.state.look;delete this.state.opening;delete this.state.sourceOpening;delete this.state.guidePreview;this.save();this.render();if(this.state.source)this.showMedia('source');}
  async open(){this.modelDownloads.resume();this.render();if(this.job||this.pendingSubmission)this.startPolling();await this.refreshSetup();}
  async refreshSetup(){
    const product=!!this.state.productOrbit;
    try{
      const status=await this.fetch('/zura/studio/panorama/status'+(product?'?product=1':''));
      if(product!==!!this.state.productOrbit)return;
      this.status=status;
      if(Array.isArray(this.status.files)&&Array.isArray(this.status.missingNodes))this.modelDownloads.setContext(this.status);
      else this.modelDownloads.setMissingContext('panorama',this.status.missing||[]);
      this.message(this.status.errors?.length?'Panorama needs attention: '+this.status.errors.join(' '):this.status.ready?'':'Set up Change camera angle below, then check setup again.');
    }catch(error){if(product!==!!this.state.productOrbit)return;this.status=null;this.message('Could not check camera setup. Restart ComfyUI and choose Check setup. '+error.message);}
    this.render();
  }
  acceptSourceAsset(asset){
    if(!asset?.id||typeof asset.file!=='string'||!asset.file||!Number.isFinite(asset.duration)||asset.duration<=0)throw Error('Choose a valid uploaded video.');
    this.state.source=asset;this.state.config={start:0,duration:Math.min(2,asset.duration),two_stage:!!this.state.config?.two_stage};
    for(const key of ['geometry','camera','cameraReviewed','warp','result','selection','look','opening','sourceOpening','guidePreview'])delete this.state[key];
    this.message('');this.save();this.showMedia('source');this.render();
  }
  async upload(slot,file){if(!file||this.busy())return;this.uploading=true;this.render();this.message('Loading '+file.name+'…');try{const form=new FormData();form.append('file',file);const r=await this.api.fetchApi('/zura/studio/upload?kind='+(slot==='source'?'video':'image'),{method:'POST',body:form,timeoutMs:null});const asset=await r.json();if(!r.ok)throw new Error(asset.error||'Upload failed.');if(slot==='source')this.acceptSourceAsset(asset);else{this.state[slot]=asset;delete this.state.result;this.message('');this.save();}}catch(error){this.message(error.message);}finally{this.uploading=false;this.$(slot+'-file').value='';this.render();}}
  render(){
    const busy=this.busy(),s=this.state,stage=this.cameraStage(),orbit=!!s.productOrbit;
    const angle=s.orbitArc||6;
    this.$('method').value=orbit?'product':'ltx';
    this.$('orbit').hidden=!orbit;this.$('prompt').hidden=orbit;
    this.$('two-stage').closest('label').hidden=orbit;
    this.$('arc').value=String(Math.abs(angle));
    this.$('direction').value=angle<0?'-1':'1';
    this.$('degrees').textContent=Math.abs(angle)+'°';
    const source=this.$('source'),look=this.$('look');
    source.querySelector('span').textContent=s.source?'Source video':'Add source video';source.title=s.source?.name||'Add source video';source.classList.toggle('has-media',!!s.source);
    look.querySelector('span').textContent=s.look?'Look image':'Look image · optional';look.title=s.look?.name||'Add look image';look.classList.toggle('has-media',!!s.look);
    this.sourceAttachment.remove.hidden=!s.source;this.sourceAttachment.remove.disabled=busy;
    setAttachmentVideoThumbnail(source,s.source?.thumbnail_url&&this.api.apiURL(s.source.thumbnail_url),s.source&&sourceView(s.source));
    setAttachmentThumbnail(look,attachmentFileURL(this.api,s.look));this.$('remove-look').hidden=orbit||!s.look;look.hidden=orbit;
    this.$('title').textContent=orbit?'Orbit a centred product':stage==='geometry'?'Prepare your camera shot':stage==='warp'?'Adjust and preview the camera':'Render your new angle';
    this.$('generate').textContent=busy?'Working…':orbit?'Render orbit':stage==='geometry'?'Prepare geometry':stage==='warp'?(s.cameraReviewed?'Preview camera':'Choose camera angle'):'Render new angle';
    this.$('generate').disabled=busy||!s.source||!this.status?.ready;
    this.$('create-look').hidden=orbit||!s.opening;this.$('create-look').disabled=busy;this.$('edit').hidden=orbit||!s.geometry;this.$('edit').disabled=busy;
    this.$('original').hidden=!s.source;this.$('warp').hidden=orbit||!s.warp;
    const size=this.dimensions(),choice=cameraOutputChoice(s),grid=orbit?8:s.config?.two_stage?128:64;
    const pw=Math.ceil(size.width/grid)*grid,ph=Math.ceil(size.height/grid)*grid;
    const oversized=pw*ph>CAMERA_SIZE.maxPixels;
    const tooLong=orbit&&s.source&&Math.ceil(this.config().duration*(s.source.fps||24)-1e-6)*size.width*size.height>260000000;
    const hint=tooLong?'Trim the shot or reduce the output resolution for Product orbit.':oversized?'Reduce the width or height. LTX needs '+pw+' × '+ph+' px including padding, above the 8.39 MP limit.':
      !s.source&&['source','source_size'].includes(choice.shape)?'Add a source video to match its size.':
      size.width!==pw||size.height!==ph?'Processing '+pw+' × '+ph+' px before restoring the output size.':'';
    this.sizePicker.sync(choice,size,{busy,hint,sourceAvailable:!!s.source?.width&&!!s.source?.height});
    if(oversized||tooLong)this.$('generate').disabled=true;
    this.$('generate').title=tooLong?hint:'';
    this.$('download').hidden=!s.result;if(s.result)this.$('download').href=view(s.result);
    for(const id of ['source','look','remove-look','new','prompt','two-stage','method','arc','direction'])this.$(id).disabled=busy;
    this.trimmer.update(s.source,this.config(),{disabled:busy,maximum:5});
    this.$('length').textContent=s.source?`Trim · ${this.config().duration.toFixed(2)}s`:'Trim footage';
    this.$('progress').hidden=!this.job&&!this.pendingSubmission&&!this.submitting;
    if(this.pendingSubmission)this.$('progress-title').textContent='Checking your run';
  }
  async requestGraph(stage,state=this.state.camera){
    const options=this.state.productOrbit?{}:{state,warp:mediaRef(this.state.warp),look_id:this.state.look?.id,prompt:this.$('prompt').value,seed:1052};
    return this.fetch('/zura/studio/panorama/graph',{source_id:this.state.source?.id,config:this.config(),stage,...options});
  }
  async generate(){if(this.busy())return;const stage=this.cameraStage();if(stage==='warp'&&!this.state.cameraReviewed){await this.editCamera();return;}this.submitting=true;this.render();this.message('');try{const prepared=await this.requestGraph(stage);if(!this.state.productOrbit){this.state.selection=prepared.selection;this.state.camera=prepared.state;}await submitOwnedGraph(this,prepared.graph,{stage,selection:prepared.selection,state:prepared.state},'auto',{zura_panorama:true});}catch(error){this.message(error.message);}finally{this.submitting=false;this.render();}}
  async editCamera(){if(this.busy()||!this.state.geometry)return;try{this.editor=await openPanoramaEditor({app:this.app,state:this.state.camera,geometryKey:this.state.selection.key,output:this.state.geometry,source:{url:sourceView(this.state.source),start:this.config().start,duration:this.config().duration,fps:this.state.selection?.fps||this.state.source?.fps||24,stillScene:false},onCancel:()=>{this.editor=null;this.render();},onError:error=>{this.editor=null;this.message(error.message);this.render();},onApply:async state=>{this.editor=null;this.state.camera=state;this.state.cameraReviewed=true;delete this.state.warp;delete this.state.result;delete this.state.opening;delete this.state.look;this.save();this.render();await this.generate();}});this.render();}catch(error){this.editor=null;this.message(error.message);this.render();}}
  showMedia(kind){this.attachmentPreview?.close();const ref=this.state[kind];if(!ref)return;const video=this.$('result');video.pause();video.poster=kind==='source'?(ref.thumbnail_url||''):'';video.src=kind==='source'?sourceView(ref):view(playbackFile(ref));video.hidden=false;this.$('empty').hidden=true;this.$('media-label').hidden=false;this.$('media-label').textContent=kind==='source'?`Source · ${ref.name||'Imported clip'}`:kind==='result'?'Finished take':'Camera guide';this.viewing=kind;}
  elapsed(){return Math.floor((Date.now()-(this.job?.started||Date.now()))/1000)+'s elapsed';}
  startPolling(){if(!this.timer)this.timer=setInterval(()=>this.poll(),1500);this.poll();}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async poll(){if(this.pendingSubmission&&!this.job)return recoverOwnedSubmission(this);if(!this.job||this.polling)return;this.polling=true;const job=this.job;try{const history=await this.fetch('/history/'+encodeURIComponent(job.id)),entry=history[job.id];if(this.job!==job)return;
    if(entry?.status?.completed||entry?.status?.status_str==='error'){
      const failed=entry.status.status_str==='error',file=!failed&&entry.outputs?.save?.images?.find(f=>/\.(mp4|mov)$/i.test(f.filename));
      this.job=null;this.stopPolling();if(file){if(job.config.stage==='render'){this.state.result=file;this.showMedia('result');this.message(job.config.selection?.product_orbit?'Orbit ready. Check the product edges against the source.':'Finished. Compare with the source or camera guide, or download your take.');}else{this.state.selection=job.config.selection;this.state.camera=entry.outputs.scene?.zura_camera_state?.[0]||job.config.state;this.state.opening=entry.outputs.opening?.images?.[0];if(job.config.stage==='geometry'){this.state.sourceOpening=entry.outputs.source_opening_save?.images?.[0];this.state.geometry=entry.outputs.panorama;this.state.guidePreview=file;this.showMedia('guidePreview');this.message('Scene ready. Choose the camera angle, then add keyframes for movement.');}else{this.state.warp=file;this.showMedia('warp');this.message('Camera preview ready. Check the movement, then render with LTX 2.5.');}}}else this.message(entry.status.messages?.find(m=>m[0]==='execution_error')?.[1]?.exception_message||'Run stopped. Your source and previous result are retained.');this.save();this.render();
    }else{const queue=await this.fetch('/queue');if(this.job!==job)return;const active=[...(queue.queue_running||[]),...(queue.queue_pending||[])].some(r=>r[1]===job.id);if(!active){const again=await this.fetch('/history/'+encodeURIComponent(job.id));if(again[job.id])return;this.job=null;this.stopPolling();this.save();this.render();this.message(job.cancelPending?'Run cancelled.':'This run is no longer in the queue. It has not been resubmitted.');}else if(!this.activeNode)this.$('progress-detail').textContent=this.elapsed()+' · waiting for ComfyUI';}
    }catch{this.message('Connection interrupted. Reconnecting to your existing run…');}finally{this.polling=false;}}
  async createLook(){
    if(this.busy()||!this.state.opening)return;
    const owner=this.owner;if(owner.job||owner.pendingSubmission||owner.submitting||owner.uploading){this.message('Finish the current image run before editing this camera look.');return;}
    try{
      const refs=[];for(const [index,file]of [this.state.opening,this.state.sourceOpening].filter(Boolean).entries()){const r=await this.api.fetchApi(view(file));if(!r.ok)throw new Error('Camera image could not be read. Rebuild its preview.');refs.push(new File([await r.blob()],index?'Original identity.png':'New camera angle.png',{type:'image/png'}));}
      owner.imageOperation='edit';owner.show('image');if(!owner.models.length)await owner.loadModels();await owner.setImageOperation('edit',{useCanvas:false});
      owner.references=[];owner.$('prompt').value='Fill the magenta holes in Image 1 naturally. Keep its exact camera angle and framing. Use Image 2 for the same person, clothing and room. Preserve identity and realistic detail. '+this.$('prompt').value;
      owner.$('width').value=this.config().width;owner.$('height').value=this.config().height;owner.$('shape').value='auto';
      owner.imageProcessingResolution='auto';owner.imageDeliveryResolution='original';
      await owner.uploadReferences(refs);if(owner.references.length!==refs.length)throw new Error('Choose an installed image editor, then add the camera references.');owner.save();owner.render();
      let use=owner.root.querySelector('#zpc-use-image');if(!use){use=document.createElement('button');use.id='zpc-use-image';use.type='button';use.className='zc-tool';owner.$('gallery').parentElement.prepend(use);}use.textContent='Use image for camera shot';
      use.onclick=async()=>{const selected=owner.items[owner.selectedImage||0]?.file;if(!selected){owner.message('Generate or select a finished image first.');return;}if(owner.job||owner.pendingSubmission||owner.submitting)return;try{const r=await this.api.fetchApi(view(selected));if(!r.ok)throw new Error('Image could not be read.');const file=new File([await r.blob()],'Camera look.png',{type:'image/png'});owner.show('panorama');await this.upload('look',file);use.remove();}catch(error){owner.message(error.message);}};
      owner.message('Choose an image model, generate a camera look, then use it for your shot. The full video warp remains the motion guide.');
    }catch(error){this.message(error.message);}
  }
  reset(){if(this.busy())return false;const refresh=this.state.productOrbit;this.attachmentPreview.close();this.state={geometryMode:'temporal_scene',cameraRecipe:'temporal-scene-ltx25-v1',sourceSize:true,megapixels:1};this.$('prompt').value='';this.$('two-stage').checked=false;if(refresh){this.status=null;void this.refreshSetup();}this.save();this.render();this.$('result').pause();this.$('result').removeAttribute('src');this.$('result').poster='';this.$('result').hidden=true;this.$('media-label').hidden=true;this.$('empty').hidden=false;this.message('');return true;}
  async graph(){const stage=this.cameraStage(),prepared=await this.requestGraph(stage);await openStudioGraph(this.studio,prepared.graph,'Panorama camera · '+stage,'camera');}
  close(){this.modelDownloads?.close();this.editor?.cancel();this.editor=null;this.save();this.stopPolling();this.disposeExecuting?.();this.api.removeEventListener?.('progress',this.progress);}
}
