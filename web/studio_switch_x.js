import {checkColab,submitColab,pollColab,cancelColab} from './studio_switch_x_colab.js';
import {nativeSwitchGraph} from './switch_x_recipe.js';
import {workspaceStorage} from './studio_storage.js';
import {submitOwnedGraph,recoverOwnedSubmission,cancelOwnedJob} from './studio_owned_jobs.js';
import {megapixelMaximum,resolutionSize,VIDEO_CANVAS_LIMITS} from './studio_resolution.js';

const storageKey='zura-switch-x-native-v3';
const initial={source:'',matte:'',refs:[],prompt:'',method:'native',audioMode:'source',audioFile:'',whiteMeans:'keep',maskChannel:'luma',replacementMargin:8,structureStrength:.96,scale:'1',side:1024,steps:8,segmented:false,fasterSegments:true,openingLook:true,refineSourceFace:false,segmentSeconds:2,depthGuide:false,lossless:false,mainMegapixels:.60,subjectDetail:false,detailMegapixels:.75,faceGuide:'',poseGuide:'',stabiliseFraming:true};
const videoAccept='video/*,.mov,.mkv,.mxf,.avi';
const maxMP=megapixelMaximum(VIDEO_CANVAS_LIMITS);
const detailLimits={step:32,min:VIDEO_CANVAS_LIMITS.minDimension,max:VIDEO_CANVAS_LIMITS.maxDimension,maxPixels:VIDEO_CANVAS_LIMITS.maxPixels};

export class SwitchXWorkspace {
  constructor(owner){
    this.owner=owner;
    this.api=owner.api;
    this.storage=workspaceStorage(owner);
    let saved={};
    try{
      const current=this.storage.getItem(storageKey);
      if(current)saved=JSON.parse(current);
      else{
        const previous=JSON.parse(this.storage.getItem('zura-switch-x-joint-v2')||this.storage.getItem('zura-switch-x-v1'));
        if(previous?.config)saved={config:{...previous.config,method:'native',side:1024,steps:8}};
      }
      saved??={};
    }catch{}
    const draft=saved.config||{};
    this.config=Object.fromEntries(Object.entries(initial).map(([key,value])=>[key,draft[key]??value]));
    this.config.mainRatio=draft.mainRatio??(saved.config?'reference':'source');
    if(draft.scale==null && draft.side!=null)this.config.scale='legacy';
    this.config.pinnedFrames=draft.pinnedFrames||{};
    this.autoMaskSteps=!!saved.autoMaskSteps;
    this.job=saved.job;
    this.pendingSubmission=saved.pendingSubmission;
    this.results=saved.results||{};
    this.result=this.results[this.config.method]||saved.result;
    const doc=owner.root.ownerDocument;
    this.page=doc.createElement('section');
    this.page.className='zs-switch-page';
    this.page.hidden=true;
    if(!doc.getElementById('zs-switch-styles')){
      const link=doc.createElement('link');link.rel='stylesheet';link.id='zs-switch-styles';
      link.href=new URL('./studio_switch_x.css',import.meta.url).href;doc.head.append(link);
    }
    this.page.innerHTML=`<div class="zs-switch-shell">
      <header class="zs-switch-heading"><h2 data-mode-title>Zura SwitchX</h2><span>FastH3 OmniRef</span></header>
      <section class="zs-switch-player" aria-label="Shot viewer">
        <div class="zs-switch-monitor"><video controls playsinline data-preview hidden></video>
          <svg data-crop-overlay hidden aria-hidden="true" preserveAspectRatio="xMidYMid meet"><rect data-crop-outline fill="none" vector-effect="non-scaling-stroke"/></svg>
          <button type="button" data-empty class="zs-switch-empty"><span aria-hidden="true">+</span>Add source footage</button></div>
        <nav class="zs-switch-transport" aria-label="Compare shot"><div><button type="button" data-view-source>Source</button><button type="button" data-view-matte>Selection</button><button type="button" data-view-wide hidden>Wide pass</button><button type="button" data-view-result>Result</button></div><small data-shot-meta></small></nav>
        <label class="zs-switch-scrub" data-selection-scrub hidden><span data-frame-label>Frame 1</span><input data-selection-frame type="range" min="0" value="0" step="1"></label>
      </section>
      <div class="zs-switch-composer"><fieldset>
        <div class="zs-switch-files">
          <label class="zs-switch-upload"><strong>Source footage</strong><small data-source-name></small><input type="file" data-source accept="${videoAccept}"></label>
          <label class="zs-switch-upload" data-mask-only><strong>Selection matte</strong><small data-matte-name></small><input type="file" data-matte accept="${videoAccept},image/png,image/tiff"></label>
          <label class="zs-switch-upload"><strong>Reference images</strong><small data-refs-name></small><input type="file" data-refs multiple accept="image/*"></label>
          <label class="zs-switch-upload" data-audio-upload><strong>Dialogue track</strong><small data-audio-name></small><input type="file" data-audiofile accept="audio/*,.wav,.aif,.aiff,.flac"></label>
        </div>
        <div class="zs-switch-matte-row">
          <span class="zs-switch-size" data-performance-hint></span>
          <button type="button" class="gs-quiet" data-keep-performance>Keep performance with a matte</button>
        </div>
        <div class="zs-switch-matte-row" data-mask-only><label>White pixels<select data-whitemeans><option value="keep">Keep and relight</option><option value="replace">Replace</option></select></label>
          <label>Matte channel<select data-maskchannel><option value="luma">Black and white</option><option value="alpha">Embedded alpha</option></select></label>
          <button type="button" data-use-review hidden>Use reviewed selection</button></div>
        <div class="zs-switch-tray" data-tray><div data-ref-strip class="zs-switch-ref-strip"></div><button type="button" data-clear hidden>Clear references</button></div>
        <label class="zs-switch-direction">Scene direction<textarea data-prompt rows="2" placeholder="Describe the new setting, lighting and action…"></textarea></label>
        <div class="zs-switch-tools"><label>Workflow<select class="zu-select" data-method><option value="native">Native Ref2VA</option><option value="masked">Mask-guided Ref2VA</option><option value="environment">Environment Swap</option></select></label>
          <label>Audio<select class="zu-select" data-audiomode><option value="source">Source audio</option><option value="upload">Choose audio</option><option value="mute">Silent</option></select></label>
          <label data-legacy-size><span class="zs-switch-scale-label">Processing resolution <span data-scale-label></span></span><input data-scale type="range" min="25" max="100" step="1"></label>
          <label data-environment-ratio hidden>Framing<select aria-label="Main plate framing" data-mainratio><option value="source">Match source ratio</option><option value="reference">Match reference ratio</option></select></label>
          <label data-environment-size hidden><span class="zs-switch-scale-label">Main plate <output data-main-mp-label></output></span><input aria-label="Main plate megapixels" data-mainmegapixels type="range" min=".25" max="${maxMP}" step=".05"></label>
        </div><output data-processing-size class="zs-switch-size" aria-live="polite"></output>
        <div class="zs-switch-segments zs-switch-settings">
          <label><input type="checkbox" data-segmented> Segment render</label>
          <label data-segment-length hidden>Context length (s)<input data-segmentseconds type="number" min="0.5" max="8" step="0.1" required></label>
          <label data-faster-segments-control hidden title="Limits H3 processing to a 1280 px long edge and exports at the source resolution."><input type="checkbox" data-fastersegments> Faster segments</label>
          <label data-opening-look-control hidden><input type="checkbox" data-openinglook> Use first reference for appearance</label>
          <label data-refine-source-face-control hidden title="Aligns the source eyes, mouth and expression to the generated face. Use for the same performer."><input type="checkbox" data-refinesourceface> Refine face from source</label>
        </div>
        <section class="zs-switch-detail" data-subject-tools hidden aria-label="Subject Detail Pass">
          <div class="zs-switch-finishing" data-environment-output><label class="zs-switch-detail-toggle"><input type="checkbox" data-subjectdetail> Subject Detail Pass</label></div>
          <div class="zs-switch-tools" data-detail-settings hidden>
            <label><span class="zs-switch-scale-label">Detail resolution <output data-detail-mp-label></output></span><input aria-label="Detail pass megapixels" data-detailmegapixels type="range" min=".25" max="${maxMP}" step=".05"></label>
          </div>
          <details class="zs-switch-advanced" data-guide-settings hidden><summary>Performance guides</summary>
            <div class="zs-switch-files zs-switch-settings">
              <label class="zs-switch-upload" title="A close-up of the original face, synchronised to the source clip."><strong>Face reference video</strong><small data-faceguide-name></small><input type="file" data-faceguide accept="${videoAccept}"></label>
              <label class="zs-switch-upload" title="A synchronised pose video registered to the wide pass framing."><strong>Pose guide video</strong><small data-poseguide-name></small><input type="file" data-poseguide accept="${videoAccept}"></label>
              <button type="button" data-clear-guides hidden>Clear guides</button>
            </div>
          </details>
          <output data-crop-size class="zs-switch-size" aria-live="polite" hidden></output>
        </section>
        <details class="zs-switch-advanced"><summary>Render settings</summary><div class="zs-switch-settings">
          <label>Sampling<select data-steps><option value="8">8 steps · OmniRef</option><option value="10">10 steps · OmniRef</option><option value="40">40 steps · custom</option></select></label>
          <label data-framing-setting hidden title="Corrects small framing drift in locked shots. Turn off for deliberate camera movement."><input type="checkbox" data-stabiliseframing> Stabilise framing</label>
          <label data-edit-margin>Replacement margin (px)<input data-replacementmargin type="number" min="0" max="128" step="1"></label><label data-mask-only>Source detail<input data-structurestrength type="range" min="0" max="1" step=".01"></label>
          <label data-mask-only><input type="checkbox" data-depthguide> Source depth guidance</label>
          <label data-mask-only><input type="checkbox" data-lossless> Lossless RGB master</label></div></details></fieldset>
        <details class="zs-switch-advanced" data-colab-setup><summary>Colab connection</summary><p>Rendering on Colab uploads this shot and its references to your Google account and uses Colab compute units.</p><p>On Windows, open <code>Setup_SwitchX_Colab_Windows.cmd</code> in the Zura Nodes folder. On Linux or macOS, install the Google Colab CLI and run <code>python artist_studio/colab_transport.py setup</code> there.</p><button type="button" data-colab-check>Check connection</button></details>
        <footer><div class="zs-switch-feedback" role="status" aria-live="polite"><strong data-progress-title></strong> <span data-progress-detail></span><span data-message></span><progress data-bar hidden></progress></div>
          <div class="zs-switch-actions"><a download data-master hidden>Save master</a><button type="button" data-cancel hidden>Cancel run</button><button type="button" class="gs-primary" data-subject-run hidden>Find subject crop</button><button type="button" data-colab-run title="Send the shot and its references to your Google Colab GPU">Render on Colab</button><button type="button" class="gs-primary" data-run>Generate shot</button></div></footer>
      </div></div>`;
    owner.root.append(this.page);
    for(const key of ['method','prompt','audioMode','whiteMeans','maskChannel','replacementMargin','structureStrength','steps','depthGuide','lossless','segmented','fasterSegments','openingLook','refineSourceFace','segmentSeconds','subjectDetail','stabiliseFraming']){
      const el=this.$(key);
      if(el.type==='checkbox')el.checked=this.config[key];else el.value=this.config[key];
      el.oninput=()=>{
        if(key==='method'){this.selectMethod(el.value);return;}
        if(key==='steps')this.autoMaskSteps=false;
        this.config[key]=el.type==='checkbox'?el.checked:el.value;
        this.save();if(['audioMode','whiteMeans','maskChannel','segmented','fasterSegments','subjectDetail'].includes(key))this.render();
      };
    }
    for(const key of ['mainMegapixels','detailMegapixels']){
      const slider=this.$(key);slider.value=this.config[key];
      slider.oninput=()=>{
        this.config[key]=Number(slider.value);this.syncMegapixels();this.save();
        if(key==='detailMegapixels')this.render();
        else{clearTimeout(this.scaleTimer);this.scaleTimer=setTimeout(()=>this.render(),180);}
      };
      slider.onchange=()=>{clearTimeout(this.scaleTimer);this.render();};
    }
    this.$('mainratio').onchange=event=>{
      this.config.mainRatio=event.target.value;this.save();this.render();
    };
    const scale=this.$('scale');
    this.syncScale();
    scale.oninput=()=>{
      this.config.scale=Number(scale.value)/100;
      this.syncScale();this.save();
      clearTimeout(this.scaleTimer);
      this.scaleTimer=setTimeout(()=>this.render(),180);
    };
    scale.onchange=()=>{clearTimeout(this.scaleTimer);this.render();};
    for(const key of ['source','matte','refs','audioFile','faceGuide','poseGuide'])this.$(key).onchange=e=>void this.upload(key,[...e.target.files]);
    this.$('empty').onclick=()=>this.$('source').click();
    this.$('use-review').onclick=()=>void this.importReview();
    this.$('keep-performance').onclick=()=>this.keepPerformance();
    this.$('selection-frame').oninput=e=>{this.$('frame-label').textContent='Frame '+(Number(e.target.value)+1);};
    this.$('selection-frame').onchange=e=>{this.compareTime=Number(e.target.value)/(this.sourceMeta?.fps||24);this.render();};
    this.$('clear').onclick=()=>{this.config.refs=[];this.config.pinnedFrames={};this.save();this.render();};
    this.$('clear-guides').onclick=()=>{this.config.faceGuide='';this.config.poseGuide='';this.save();this.render();};
    this.$('run').onclick=()=>void this.run();
    this.$('colab-run').onclick=()=>void this.run(true);
    this.$('colab-check').onclick=async()=>{
      if(this.busy())return;
      this.message('Checking the Google Colab connection…');
      try{
        const status=await checkColab(this);
        this.message(Number.isFinite(status.compute_units)?`Colab connected · ${status.compute_units} compute units available.`:'Colab is ready.');
      }
      catch(error){this.message(error.message);}
    };
    this.$('subject-run').onclick=()=>void this.runSubjectDetail(this.result?.cropReview?'detail':'track');
    this.$('cancel').onclick=()=>void (this.job?.backend==='colab'?cancelColab(this):cancelOwnedJob(this)).catch(e=>this.message(e.message));
    this.view=this.result?'result':'source';
    for(const kind of ['source','matte','wide','result']){
      this.$('view-'+kind).onclick=()=>{
        const player=this.$('preview');
        if(!player.hidden&&player.readyState>=1)this.compareTime=player.currentTime;
        this.view=kind;this.render();
      };
    }
    this.$('preview').addEventListener('loadedmetadata',()=>{
      const player=this.$('preview');
      if(this.compareTime>0&&Number.isFinite(player.duration)){
        player.currentTime=Math.min(this.compareTime,Math.max(0,player.duration-.001));
      }
    });
    this.progressHandler=event=>{
      const e=event.detail;
      if(!this.job||e.prompt_id!==this.job.id)return;
      const label=this.job.stages?.[e.node]||'Rendering';
      this.$('progress-title').textContent=label;
      this.$('progress-detail').textContent=e.max?' · '+e.value+' / '+e.max:'';
      if(e.max){this.$('bar').max=e.max;this.$('bar').value=e.value;}
    };
    this.render();
  }
  $(name){return this.page.querySelector('[data-'+name.toLowerCase()+']');}
  fetch(path,body){return this.owner.fetch(path,body);}
  message(s){this.$('message').textContent=s;}
  get environment(){return this.config.method==='environment';}
  keepPerformance(){
    if(this.busy())return;
    // The steps selector stores manual choices as strings, including an explicit "8".
    if(this.config.steps===initial.steps){
      this.autoMaskSteps=true;
      this.config.steps=10;this.$('steps').value=10;
    }
    this.config.structureStrength=1;this.$('structureStrength').value=1;
    if(!this.config.matte)this.config.whiteMeans='keep';
    this.selectMethod('masked');
    this.view=this.config.matte&&this.config.source?'matte':'source';
    this.message('');this.render();
    this.$(!this.config.source?'source':this.config.matte?'selection-frame':'matte').focus();
  }
  selectMethod(method){
    if(this.busy()){this.$('method').value=this.config.method;return false;}
    if(!['native','masked','environment'].includes(method))return false;
    if(method!=='masked'&&this.autoMaskSteps){
      this.config.steps=initial.steps;this.$('steps').value=initial.steps;this.autoMaskSteps=false;
    }
    this.config.method=method;this.$('method').value=method;
    this.result=this.results[method]||null;this.view=this.result?'result':'source';
    this.save();this.render();this.owner.videoComposer?.syncWorkflow();return true;
  }
  save(){try{if(this.result)this.results[this.config.method]=this.result;this.storage.setItem(storageKey,JSON.stringify({config:this.config,autoMaskSteps:this.autoMaskSteps,job:this.job,pendingSubmission:this.pendingSubmission,results:this.results}));return true;}catch{return false;}}
  reset(){
    if(this.busy())return false;
    this.config={...initial,method:this.config.method,refs:[],pinnedFrames:{}};
    this.autoMaskSteps=false;
    this.config.mainRatio='source';
    this.results={};this.result=null;this.view='source';this.sourceMeta=null;this.metaSource='';this.sizeError='';this.compareTime=0;
    for(const [key,value] of Object.entries(this.config)){
      const field=this.$(key);
      if(!field)continue;
      if(field.type==='file')field.value='';
      else if(field.type==='checkbox')field.checked=value;
      else if(field.matches('input,textarea,select'))field.value=value;
    }
    this.syncScale();
    this.$('progress-title').textContent='';this.$('progress-detail').textContent='';
    this.message('');this.save();this.render();return true;
  }
  busy(){return !!(this.job||this.pendingSubmission||this.submitting||this.uploading);}
  render(){
    const busy=this.busy();
    const environment=this.environment;
    this.$('mode-title').textContent=environment?'Environment Swap':'Zura SwitchX';
    this.$('cancel').hidden=!this.job;
    this.$('bar').hidden=!busy;
    const masked=this.config.method==='masked';
    this.$('keep-performance').hidden=masked;
    this.$('whiteMeans').value=this.config.whiteMeans;
    this.$('maskChannel').value=this.config.maskChannel;
    this.$('performance-hint').textContent=!masked?'A new scene can change the actor’s movement or gaze.':
      !this.config.matte?'For a moving subject, add a tracked matte matching the footage size, frame count and frame rate.':
      this.config.whiteMeans==='keep'?'Check Selection across the shot. Green marks the area to keep and relight.':
        'Check Selection across the shot. Orange marks the area to replace.';
    this.$('opening-look-control').hidden=environment||masked||!this.config.segmented||!this.config.refs.length;
    this.$('refine-source-face-control').hidden=environment||masked||!this.config.segmented;
    this.$('faster-segments-control').hidden=environment||!this.config.segmented;
    this.$('segmented').parentElement.hidden=environment;
    this.$('segment-length').hidden=!environment&&!this.config.segmented;
    this.$('legacy-size').hidden=environment;
    this.$('environment-size').hidden=!environment;
    this.$('environment-ratio').hidden=!environment||!this.config.refs.length;
    this.$('mainratio').value=this.config.mainRatio;
    this.$('framing-setting').hidden=!environment;
    this.syncMegapixels();
    this.renderSubjectDetail();
    this.$('empty').hidden=!!this.config.source||!!this.result;
    this.$('empty').disabled=busy;
    const current=this.owner.studio?.project;
    this.$('use-review').hidden=!(masked&&current?.review&&current?.approval&&current.config?.workflow_mode==='swap');
    const sourceRequest=this.sourceRequest(),metaKey=JSON.stringify(sourceRequest);
    if(this.config.source&&this.metaSource!==metaKey)void this.refreshMeta(sourceRequest,metaKey);
    const meta=this.sourceMeta;
    this.$('shot-meta').textContent=meta?Math.round(meta.frames)+' frames · '+Number(meta.fps.toFixed(3))+' fps':'';
    const size=this.$('processing-size');
    const sourceDelivery=!environment&&(masked||this.config.segmented&&this.config.fasterSegments);
    const outputWidth=sourceDelivery?meta?.sourceWidth:meta?.outputWidth??meta?.width;
    const outputHeight=sourceDelivery?meta?.sourceHeight:meta?.outputHeight??meta?.height;
    size.textContent=meta?((meta.width===outputWidth&&meta.height===outputHeight?'':`Processing ${meta.width} × ${meta.height} · `)+`Output ${outputWidth} × ${outputHeight}`):this.sizeError||'';
    size.hidden=!size.textContent;
    this.$('selection-scrub').hidden=this.view!=='matte'||!this.config.source||!this.config.matte;
    const frame=Math.max(0,Math.min((meta?.frames||1)-1,Math.round((this.compareTime||0)*(meta?.fps||24))));
    this.$('selection-frame').max=Math.max(0,(meta?.frames||1)-1);this.$('selection-frame').value=frame;
    this.$('frame-label').textContent='Frame '+(frame+1);
    for(const el of this.page.querySelectorAll('[data-mask-only]'))el.hidden=!masked;
    this.$('edit-margin').hidden=!(masked&&this.config.whiteMeans==='replace');
    this.$('view-matte').hidden=!masked;
    this.$('audio-upload').hidden=this.config.audioMode!=='upload';
    this.$('audio-name').textContent=this.config.audioFile.split('/').pop()||'Choose file…';
    for(const key of ['source','matte'])this.$(key+'-name').textContent=this.config[key].split('/').pop()||'Choose file…';
    this.$('refs-name').textContent=this.config.refs.map(p=>p.split('/').pop()).join(', ')||'Choose images…';
    this.$('clear').hidden=!this.config.refs.length;
    this.$('tray').hidden=!this.config.refs.length;
    const fileUrl=file=>this.api.apiURL('/view?'+new URLSearchParams(file));
    const strip=this.$('ref-strip'),signature=JSON.stringify([this.config.refs,this.config.method]);
    if(strip.dataset.referenceSignature!==signature){
      strip.dataset.referenceSignature=signature;strip.replaceChildren();
      for(const [i,path] of this.config.refs.entries()){
        const parts=path.split('/'),filename=parts.pop();
        const img=strip.ownerDocument.createElement('img');
        img.src=fileUrl({filename,subfolder:parts.join('/'),type:'input'});
        img.alt='Picture '+(i+1)+' · '+filename;img.title=img.alt;
        img.tabIndex=0;img.setAttribute('role','button');img.setAttribute('aria-label','Preview '+img.alt);
        const card=strip.ownerDocument.createElement('div');
        const title=strip.ownerDocument.createElement('span');
        title.textContent='Picture '+(i+1);
        const pin=strip.ownerDocument.createElement('input');
        pin.type='number';pin.min='0';pin.step='1';pin.placeholder='Scene reference';
        pin.title='Optional source frame to match. Frame 0 is the opening frame.';
        pin.setAttribute('aria-label','Pin picture '+(i+1)+' to source frame');
        pin.value=this.config.pinnedFrames?.[path]??'';
        pin.oninput=()=>{
          this.config.pinnedFrames??={};
          if(pin.value==='')delete this.config.pinnedFrames[path];
          else this.config.pinnedFrames[path]=Number(pin.value);
          this.save();
        };
        card.append(img,title);if(masked)card.append(pin);
        strip.append(card);
      }
    }
    strip.hidden=!this.config.refs.length;
    this.syncDelivery(this.owner.outputSettings?.delivery);
    for(const kind of ['source','matte','wide','result']){
      const button=this.$('view-'+kind);
      button.disabled=!(kind==='result'?this.result:kind==='wide'?this.result?.wide:this.config[kind]);
      button.setAttribute('aria-pressed',String(this.view===kind));
    }
    let asset=this.result?.preview;
    if(this.view==='wide')asset=this.result?.wide?.preview;
    else if(this.view!=='result'){
      const pieces=(this.config[this.view]||'').split('/');
      const filename=pieces.pop();
      asset=filename?{filename,subfolder:pieces.join('/'),type:'input'}:null;
    }
    const selection=this.view==='matte'&&this.config.source&&this.config.matte;
    const still=selection||asset&&/\.(png|tiff?|webp|bmp|jpe?g)$/i.test(asset.filename);
    const player=this.$('preview'),url=selection?this.api.apiURL('/zura/studio/switch-x/selection?'+new URLSearchParams({
      source:this.config.source,matte:this.config.matte,whiteMeans:this.config.whiteMeans,maskChannel:this.config.maskChannel,frame
    })):asset?fileUrl(asset):null;
    player.hidden=!asset||!!still;
    if(!player.hidden&&player.getAttribute('src')!==url)player.src=url;
    else if(player.hidden&&player.hasAttribute('src'))player.removeAttribute('src');
    let picture=this.$('still');
    if(still){
      if(!picture){
        picture=strip.ownerDocument.createElement('img');
        picture.dataset.still='';picture.alt='Selection overlay on the source frame';picture.onerror=()=>this.message('Could not preview this matte. Check the channel, dimensions and frame timing.');picture.src=url;
        player.after(picture);
      }else if(picture.getAttribute('src')!==url)picture.src=url;
    }else picture?.remove();
  }
  syncScale(){
    const scale=this.$('scale'),label=this.$('scale-label');
    const legacy=this.config.scale==='legacy';
    const longest=Math.max(this.sourceMeta?.sourceWidth||0,this.sourceMeta?.sourceHeight||0);
    scale.value=legacy?(longest?100*this.config.side/longest:100):Math.round(this.config.scale*100);
    label.textContent=legacy?this.config.side+' px':scale.value+'%';
    scale.setAttribute('aria-valuetext',label.textContent);
  }
  syncMegapixels(){
    for(const [field,output] of [['mainMegapixels','main-mp-label'],['detailMegapixels','detail-mp-label']]){
      const slider=this.$(field),label=`${Number(this.config[field]).toFixed(2)} MP`;
      this.$(output).textContent=label;slider.setAttribute('aria-valuetext',label);
    }
  }
  renderSubjectDetail(){
    const enabled=this.environment&&this.config.subjectDetail;
    const wide=this.environment&&this.result?.wide;
    const review=wide&&this.result.cropReview;
    this.$('subject-tools').hidden=!this.environment;
    this.$('detail-settings').hidden=!enabled;
    this.$('guide-settings').hidden=!enabled;
    for(const key of ['faceGuide','poseGuide'])this.$(key+'-name').textContent=this.config[key].split('/').pop()||'Choose video…';
    this.$('clear-guides').hidden=!(this.config.faceGuide||this.config.poseGuide);
    this.$('view-wide').hidden=!wide;
    this.$('subject-run').hidden=!(enabled&&wide);
    const overlay=this.$('crop-overlay'),box=this.$('crop-outline'),size=this.$('crop-size');
    overlay.toggleAttribute('hidden',!(enabled&&review&&this.view==='wide'));
    size.hidden=!enabled;
    if(!review){size.textContent='The crop is detected across the generated wide shot.';return;}
    const [x,y,w,h]=review.rect;
    overlay.setAttribute('viewBox',`0 0 ${review.width} ${review.height}`);
    for(const [key,value] of Object.entries({x,y,width:w,height:h}))box.setAttribute(key,value);
    const raster=resolutionSize(w/h,this.config.detailMegapixels,detailLimits);
    size.textContent=`${w} × ${h} crop · ${raster.width} × ${raster.height} detail render · ${review.tracked}/${review.frames} frames tracked`;
  }
  get deferHDRSelection(){return this.environment&&this.config.subjectDetail;}
  shouldAutoDeliver(config,job){
    if(!config?.subjectDetailStage)return true;
    return !job?.cancelPending&&!job?.cancelRequested&&!(config.subjectDetailStage==='wide'&&config.subjectDetail);
  }
  syncDelivery(delivery){
    const hdr=delivery?.output==='hdr',busy=this.busy()||delivery?.isBusyFor?.('switch_x');
    this.page.querySelector('fieldset').disabled=!!busy;
    this.$('run').disabled=!!busy;
    const cloud=this.$('colab-run'),restriction=this.colabRestriction(delivery);
    cloud.hidden=this.environment;
    cloud.disabled=!!busy;
    cloud.title=restriction||'Send the shot and its references to your Google Colab GPU';
    this.$('colab-setup').hidden=this.environment;
    this.$('colab-check').disabled=!!busy;
    this.$('subject-run').disabled=!!busy;
    this.$('run').textContent=!this.environment?'Generate shot':hdr?(this.config.subjectDetail?'Render refined HDR':'Render HDR'):'Generate wide pass';
    this.$('subject-run').textContent=hdr?'Refine wide to HDR':this.result?.cropReview?'Render detail pass':'Find subject crop';
    this.syncMaster(delivery);
  }
  showColabSetup(show){
    const panel=this.$('colab-setup');
    panel.hidden=this.environment;panel.open=show;
  }
  colabRestriction(delivery){
    if(this.environment)return 'Use Render on Colab in Zura SwitchX.';
    if(this.owner.studio?.aeSession||this.owner.studio?.aeFrameBase)return 'Open standalone Zura Studio to send a SwitchX shot to Colab.';
    if(delivery?.output==='hdr')return 'Select SDR output to render this shot on Colab.';
    return '';
  }
  sourceRequest(){
    const {source,scale,side,segmented,fasterSegments}=this.config;
    if(this.environment)return {source,method:'environment',mainMegapixels:this.config.mainMegapixels,refs:this.config.refs.slice(0,1),...(this.config.mainRatio?{mainRatio:this.config.mainRatio}:{})};
    const request=scale==='legacy'?{source,side}:{source,scale:Number(scale)};
    return segmented&&fasterSegments?{...request,segmented,fasterSegments}:request;
  }
  syncMaster(delivery){
    const shown=this.view==='wide'?this.result?.wide:this.result;
    const master=shown?.master,link=this.$('master');
    const hdr=master&&delivery?.output==='hdr';
    const selected=hdr?delivery.outputFor('switch_x',{kind:'video',...shown})?.master:null;
    link.hidden=!master;
    link.textContent=selected?'Save HDR master':hdr?'Save SDR master':'Save master';
    if(master)link.href=this.api.apiURL('/view?'+new URLSearchParams(selected||master));
    else link.removeAttribute('href');
  }
  async readSource(request){
    const meta=await this.fetch('/zura/studio/switch-x/source',request);
    if(!meta.sourceWidth||!meta.sourceHeight||request.fasterSegments&&!meta.fasterSegments)
      throw Error('Restart ComfyUI to load the current SwitchX controls.');
    return meta;
  }
  async refreshMeta(request,key){
    this.metaSource=key;this.sourceMeta=null;this.sizeError='';
    try{
      const meta=await this.readSource(request);
      if(this.metaSource===key){this.sourceMeta=meta;this.syncScale();this.render();}
    }catch(e){if(this.metaSource===key){this.sizeError=e.message;this.render();}}
  }
  setSourceFile(file){
    if(this.config.source&&this.config.source!==file){
      Object.assign(this.config,{matte:'',faceGuide:'',poseGuide:'',pinnedFrames:{}});
      this.results={};this.result=null;
      this.$('ref-strip').removeAttribute('data-reference-signature');
    }
    this.config.source=file;
  }
  async importReview(){
    if(this.busy())return;
    const project=this.owner.studio?.project;
    if(!project?.id)return;
    this.uploading=true;this.render();
    try{
      const shot=await this.fetch('/zura/studio/switch-x/review',{project:project.id});
      this.setSourceFile(shot.source);
      Object.assign(this.config,{matte:shot.matte,whiteMeans:shot.whiteMeans,maskChannel:'luma'});
      this.compareTime=0;this.view='matte';this.save();this.message('Using the approved Character Replacement clip and matte.');
    }catch(e){this.message(e.message);}finally{this.uploading=false;this.render();}
  }
  async upload(key,files){
    if(this.busy()||!files.length)return;
    if(key==='refs'&&files.length>4){this.message('Select up to four reference images.');return;}
    this.uploading=true;this.render();
    try{
      const paths=[];
      for(const file of files){
        this.message('Importing '+file.name+'…');
        const body=new FormData();
        body.append('image',file);body.append('subfolder','switch_x_inputs');body.append('overwrite','false');
        const res=await this.api.fetchApi('/upload/image',{method:'POST',body});
        if(!res.ok)throw Error('Could not import '+file.name);
        const data=await res.json();paths.push([data.subfolder,data.name].filter(Boolean).join('/'));
      }
      if(key==='refs'){
        this.config.pinnedFrames=Object.fromEntries(Object.entries(this.config.pinnedFrames||{}).filter(([path])=>paths.includes(path)));
      }
      if(key==='source')this.setSourceFile(paths[0]);
      else this.config[key]=key==='refs'?paths:paths[0];
      if(key==='source'||key==='matte'){this.compareTime=0;this.view=key;}this.message('');this.save();
    }catch(e){this.message(e.message);}finally{this.$(key).value='';this.uploading=false;this.render();}
  }
  async buildGraph(){
    if(this.environment&&this.result?.wide&&this.config.subjectDetail&&this.result.cropReview&&this.view==='wide'){
      return (await this.fetch('/zura/studio/switch-x/subject-detail/graph',this.subjectRequest('detail'))).graph;
    }
    return this.buildWideGraph();
  }
  async buildWideGraph({colab=false}={}){
    const source=await this.readSource(this.sourceRequest());
    if(this.config.method==='native'&&!this.config.segmented)return nativeSwitchGraph(this.config,source);
    const selectedAudio=this.config.audioMode==='upload'?this.config.audioFile:
      this.config.audioMode==='mute'?'':source.hasAudio?this.config.source:'';
    if(this.config.audioMode==='upload'&&!selectedAudio)throw Error('Choose the dialogue recording.');
    const {graph}=await this.fetch('/zura/studio/switch-x/graph',{...this.config,selectedAudio,...(colab?{renderTarget:'colab'}:{})});
    const native=this.config.method!=='masked';
    const finish=this.config.segmented&&!native?'ZuraSwitchXDeliverSegments':'ZuraSwitchXDeliver';
    if(graph.finish?.class_type!==finish||native&&!graph.windowed_model||
      !this.environment&&native&&this.config.refineSourceFace&&!graph.finish.inputs?.refine_source_face||
      this.environment&&!graph.finish.inputs?.generated_canvas)
      throw Error('Restart ComfyUI to load the current SwitchX backend.');
    return graph;
  }
  async run(colab=false){
    if(this.busy())return;
    if(colab){
      const restriction=this.colabRestriction(this.owner.outputSettings?.delivery);
      if(restriction){this.message(restriction);return;}
    }
    if(!this.config.source){this.message('Add source footage.');return;}
    if(this.config.method==='masked'&&!this.config.matte){this.message('Add a selection matte for this shot.');this.$('matte').focus();return;}
    if(!this.config.prompt.trim()&&!this.config.refs.length){this.message('Describe the new scene or add a reference image.');return;}
    if((this.config.segmented||this.environment)&&!this.$('segmentSeconds').reportValidity())return;
    this.submitting=true;this.render();this.message('Checking the shot and audio…');
    try{
      if(colab)await checkColab(this);
      const graph=await this.buildWideGraph({colab});
      if(colab){await submitColab(this,graph);return;}
      const delivery=this.owner.outputSettings?.delivery;
      const config=delivery?delivery.configure(this,this.config,'switch_x'):{...this.config};
      await submitOwnedGraph(this,graph,{...config,selectedAudio:this.environment?graph.finish.inputs.audio_file:undefined,
        subjectDetailStage:this.environment?'wide':undefined},'auto',{zura_switch_x:true});
    }catch(e){this.message(!colab&&e.status===404?'Restart ComfyUI to load the Zura SwitchX backend.':e.message);}
    finally{this.submitting=false;this.render();}
  }
  subjectRequest(stage,config=this.config){
    const plate=this.result?.wide?.master;
    if(!plate||plate.type!=='output'||plate.subfolder!=='Zura SwitchX')throw Error('Generate the Environment Swap wide pass first.');
    return stage==='track'?{plate:plate.filename}:{review:this.result.cropReview,megapixels:config.detailMegapixels,
      performance:this.result.performance||undefined,
      ...(config.faceGuide?{face:config.faceGuide}:{}),...(config.poseGuide?{pose:config.poseGuide}:{}),
      ...(this.result.dialogue?{dialogue:this.result.dialogue}:{})};
  }
  async runSubjectDetail(stage,plan){
    const delivery=this.owner.outputSettings?.delivery;
    if(this.busy()||delivery?.isBusyFor?.('switch_x')||!this.environment||!this.config.subjectDetail)return;
    this.submitting=true;this.render();this.message(stage==='track'?'Checking the generated wide pass…':'Preparing the reviewed crop…');
    try{
      const config=plan||(delivery?delivery.configure(this,this.config,'switch_x'):this.config);
      const route=stage==='track'?'review':'graph';
      const {graph}=await this.fetch('/zura/studio/switch-x/subject-detail/'+route,this.subjectRequest(stage,config));
      await submitOwnedGraph(this,graph,{...config,subjectDetailStage:stage},'auto',{zura_switch_x:true},
        {prepareDelivery:stage!=='track'});
    }catch(e){this.message(e.status===404?'Restart ComfyUI to load Subject Detail Pass.':e.message);}
    finally{this.submitting=false;this.render();}
  }
  open(){this.api.addEventListener('progress',this.progressHandler);this.disposed=false;this.render();if(this.job||this.pendingSubmission)this.startPolling();}
  close(){this.api.removeEventListener('progress',this.progressHandler);this.disposed=true;this.stopPolling();this.$('preview').pause();}
  startPolling(){if(!this.timer)this.timer=setInterval(()=>void this.poll(),2000);}
  stopPolling(){clearInterval(this.timer);this.timer=null;}
  async poll(){
    if(this.job?.backend==='colab')return pollColab(this);
    if(this.polling)return;
    if(!this.job){if(this.pendingSubmission)await recoverOwnedSubmission(this);else this.stopPolling();return;}
    this.polling=true;
    let nextStage,plan;
    try{
      const job=this.job;
      const item=(await this.fetch('/history/'+job.id))[job.id];
      if(!item)return;
      const out=item.outputs?.finish;
      const native=item.outputs?.save?.images?.[0];
      const stage=job.config?.subjectDetailStage;
      const continueRun=!this.disposed&&!job.cancelPending&&!job.cancelRequested;
      const crop=item.outputs?.review?.review?.[0];
      if(stage==='track'&&crop&&crop.plate===this.result?.wide?.master?.filename){
        if(continueRun&&job.config.studioDelivery?.output==='hdr')nextStage='detail';
        this.result={...this.result,cropReview:crop};this.view='wide';
        this.message(nextStage?'Subject crop ready.':'Review the crop across the shot, then render the detail pass.');
      }else if(out?.master?.[0]&&out?.videos?.[0]){
        const result={master:out.master[0],preview:out.videos[0]};
        if(stage==='wide'){
          this.result={...result,wide:result,performance:job.config.source,dialogue:job.config.selectedAudio};this.view='wide';
          if(continueRun&&job.config.subjectDetail)nextStage='track';
          this.message('Wide pass ready.');
        }else if(stage==='detail'){
          this.result={...this.result,...result};this.view='result';this.message('Subject detail pass ready.');
        }else{this.result=result;this.view='result';this.message('Shot ready.');}
      }else if(native?.filename){
        this.result={master:{filename:native.filename,subfolder:native.subfolder||'',type:'output'},
          preview:native.preview||native};this.view='result';this.message('Shot ready.');
      }else{
        const err=item.status?.messages?.findLast(m=>m[0]==='execution_error');
        this.message(err?.[1]?.exception_message||'The render stopped before export.');
      }
      plan=job.config;
      this.job=null;this.$('progress-title').textContent='';this.$('progress-detail').textContent='';
      this.stopPolling();this.save();this.render();
    }catch(e){this.message(e.message);}finally{this.polling=false;}
    if(nextStage)await this.runSubjectDetail(nextStage,plan);
  }
}
