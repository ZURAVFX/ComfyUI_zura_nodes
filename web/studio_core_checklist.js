import {groupedSetup, packageView, requiredPackages, safeSetupError, studioModels} from './studio_core_requirements.js';
import {ModelAccess, importModelFile} from './studio_model_access.js';
const pending = new Set(['queued','downloading','verifying','cancelling','importing']);
const size = bytes => bytes >= 1e9 ? (bytes / 1e9).toFixed(2) + ' GB' : (bytes / 1e6).toFixed(1) + ' MB';
function add(root, tag, text) {
  const el = root.ownerDocument.createElement(tag);
  el.textContent = text;
  root.append(el);
  return el;
}
function link(root,text,url) {
  if (!/^https:\/\/(github\.com|huggingface\.co|docs\.comfy\.org|registry\.comfy\.org)\//.test(url || '')) return;
  const a = add(root,'a',text);
  a.href = url; a.target = '_blank'; a.rel = 'noopener noreferrer';
  return a;
}
const receipt = endpoint => 'zura-studio-core:download:' + endpoint;
const validId = id => typeof id === 'string' && /^[a-z0-9_-]{1,64}$/i.test(id);

export class CoreChecklist {
  constructor(root, {fetchLocal, refresh, storage, report}) {
    this.root=root; this.fetch=fetchLocal; this.refresh=refresh; this.storage=storage; this.report=report;
    this.jobs=new Map(); this.choices=new Map(); this.uncertain=new Set(); this.expanded=new Set();
    this.root.innerHTML=`
      <section><h3>1. Dependencies</h3><div data-check="nodes"></div></section>
      <section><h3>2. Model files</h3><div data-check="models"></div><div data-check="access"></div></section>
      <section><h3>3. Connection</h3><div data-check="connection"></div></section>
      <details class="core-restart"><summary>After installing or updating nodes</summary><p>Save your workflows and wait for running jobs to finish. Restart the ComfyUI app or server, reopen this preview, then choose Check again. Refreshing this page alone does not load Python nodes.</p><div data-check="manager"></div></details>`;
    this.$=key=>root.querySelector('[data-check="'+key+'"]');
    link(this.$('manager'),'Official ComfyUI Manager instructions','https://docs.comfy.org/manager/install');
    this.access=new ModelAccess(this.$('access'),(path,body)=>this.fetch('/zura/studio'+path,body),()=>this.refresh(),{explicitDownload:true});
    this.access.$('remember').checked=false;
    this.access.$('retry').textContent='Check access again';
    // Core never launches downloads upon sign-in or terms acceptance.
    this.access.window?.removeEventListener('focus',this.access.onTermsReturn);
    this.access.onTermsReturn=()=>{this.access.stopTermsWatch();void this.refresh();};
  }
  disclosure(container,key,label) {
    const details=add(container,'details','');
    const modeKey=this.mode+':'+key;
    details.open=this.expanded.has(modeKey);
    add(details,'summary',label).onclick=()=>{
      if(details.open)this.expanded.delete(modeKey);
      else this.expanded.add(modeKey);
    };
    return details;
  }
  selected(mode) { return this.choices.get(mode) || requiredPackages(mode).choices[0]?.id; }
  update(mode, data) {
    const endpoint=requiredPackages(mode).endpoint;
    this.mode=mode; this.catalogue=data;
    if (endpoint && data) {
      this.uncertain.delete(endpoint);
      const id=data.active?.id || this.owned(endpoint);
      if (validId(id)) this.watch(endpoint,id);
    }
  }
  owned(endpoint) {
    try { return this.storage.getItem(receipt(endpoint)); } catch { return null; }
  }
  own(endpoint,id) {
    try { id ? this.storage.setItem(receipt(endpoint),id) : this.storage.removeItem(receipt(endpoint)); } catch {}
  }
  // Poll by ID, never restart a transfer. A stopped server may forget the ID.
  watch(endpoint,id) {
    const existing=this.jobs.get(endpoint);
    if (!validId(id) || existing?.id===id) return;
    const poll={id,state:existing?.id===id?existing.state:{phase:'queued'}};
    this.jobs.set(endpoint,poll);
    const tick=async()=>{
      if (this.jobs.get(endpoint)!==poll) return;
      try {
        poll.state=await this.fetch(endpoint+'/'+encodeURIComponent(id));
        if (!pending.has(poll.state.phase)) {
          this.own(endpoint,null);
          await this.refresh();
        } else poll.timer=setTimeout(tick,1500);
      } catch(error) {
        if (error.status===404) {
          this.own(endpoint,null);
          poll.state={phase:'unknown',error:'This server no longer has the download receipt. Check the existing files before starting again.'};
          await this.refresh();
        } else {
          poll.state={...poll.state,phase:'queued',reconnecting:true};
          poll.timer=setTimeout(tick,2800);
        }
      }
      this.report();
    };
    clearTimeout(existing?.timer);
    void tick();
  }
  render({mode, info, catalogue, readiness, connection, busy, waiting, error}) {
    const nodeBox=this.$('nodes'), modelBox=this.$('models'), authBox=this.$('connection');
    nodeBox.replaceChildren(); modelBox.replaceChildren(); authBox.replaceChildren();
    add(authBox,'p',connection||'Local processing. No provider account needed.');
    const view=packageView(mode,catalogue,this.selected(mode));
    this.access.setFiles(view.absent);
    if (waiting || error || !info) {
      add(nodeBox,'p',waiting?'Checking this workflow…':error||'Choose Check again to inspect this ComfyUI install.');
      return;
    }
    const {packs,unknown}=groupedSetup(readiness?.missingNodes||[]);
    if (!packs.length&&!unknown.length) add(nodeBox,'p','Required nodes found.');
    for(const pack of packs) {
      const row=this.disclosure(nodeBox,pack.name,pack.name+' · '+pack.missing.length+' to check');
      add(row,'p',pack.missing.join(', '));
      add(row,'p',pack.note||'Search for this exact name in ComfyUI Manager. Install only a compatible, approved version.');
      link(row,'Pack source',pack.registry||pack.url);
      if (pack.name==='ComfyUI-LTXVideo') add(row,'small','If Manager flags it or has no approved build, leave it disabled and check with your administrator.');
    }
    if (unknown.length) add(nodeBox,'p','Check these individually (no verified installer): '+unknown.join(', '));
    if (packs.length || unknown.length) add(nodeBox,'p','Node installs and restarts are never automatic.');
    if (['director','paint','remove','replace'].includes(mode)) add(nodeBox,'small','Video import/export needs FFmpeg and ffprobe. Use PATH for third-party nodes, or place the binaries in ComfyUI/ffmpeg/bin for Studio’s built-in media tools. Restart after adding them.');
    for (const issue of readiness?.issues||[]) add(nodeBox,'small',issue);
    if (!view.endpoint) { add(modelBox,'p','No local model download needed.'); return; }
    this.renderFiles(modelBox,view,busy,readiness);
  }
  renderFiles(modelBox,view,busy,readiness) {
    const {endpoint,choices,choice,pack,files,absent,wrong,pendingBytes,cachedPartial,downloadable,error}=view;
    const job=this.jobs.get(endpoint);
    const active=job&&pending.has(job.state.phase);
    const needsDependencies=['director','paint','remove','replace'].includes(this.mode)&&!!readiness?.missingNodes?.length;
    if (choices.length > 1) {
      const select=add(modelBox,'select','');
      select.setAttribute('aria-label','Model package');
      for(const item of choices) { const option=add(select,'option',item.label); option.value=item.id; }
      select.value=choice.id; select.disabled=!!busy;
      select.onchange=()=>{this.choices.set(this.mode,select.value);this.report();};
    }
    if (error) add(modelBox,'p',error);
    else {
      add(modelBox,'p',files.filter(f=>f.installed&&!f.incomplete).length+' of '+files.length+' files found. '+(pendingBytes?size(pendingBytes)+' to download.':'No missing bytes for this package.'));
      if (cachedPartial) add(modelBox,'small',size(cachedPartial)+' saved as a partial transfer. It can resume if the source supports it.');
      if (wrong.length) add(modelBox,'p','Check conflicting or unverified files first. Studio will not overwrite or move them.');
      const details=this.disclosure(modelBox,pack.id,'File list and publisher terms');
      link(details,'Review publisher terms',pack?.license_url);
      const list=add(details,'ul','');
      for(const file of files) {
        const row=add(list,'li','');
        add(row,'b',file.filename);
        if(file.director_vae) {
          add(row,'p',file.director_vae.label+' · '+size(file.director_vae.size_bytes)+' · SHA-256 verified');
          continue;
        }
        add(row,'p',(file.incomplete?'Existing file needs verification':file.installed?'Found':'Needed')+' · '+size(file.size_bytes)+' · models/'+file.folder);
        if (!file.installed&&!file.incomplete) {
          if (link(row,'Download from publisher',file.browser_url)) {
            const install=add(row,'button','Import completed file');
            install.disabled=!!busy||!!active||needsDependencies||this.uncertain.has(endpoint);
            install.onclick=()=>void this.beginImport(view,file);
          }
        }
      }
      const packaged=new Set(files.map(f=>f.filename.split(/[\\/]/).pop()));
      const others=(readiness?.missingFiles||[]).filter(f=>!packaged.has(f.split(/[\\/]/).pop()));
      if (others.length) add(modelBox,'p','Other files needed for the selected workflow: '+others.join(', '));
      const download=add(modelBox,'button',needsDependencies?'Fix dependencies first':'Review download · '+size(pendingBytes));
      download.dataset.id='download';
      download.hidden=!pendingBytes;
      download.disabled=!downloadable||needsDependencies||!!active||!!busy||this.uncertain.has(endpoint);
      download.onclick=()=>{if(!needsDependencies)void this.start(view);};
    }
    if (job?.state) {
      const state=job.state, box=add(modelBox,'div','');
      box.setAttribute('role','status'); box.className='core-job';
      if(active) {
        add(box,'p',state.reconnecting?'Connection lost. Rechecking the existing transfer…':
          (state.current_file?'Receiving '+state.current_file:'Preparing download')+(state.total_bytes?' · '+size(state.done_bytes||0)+' / '+size(state.total_bytes):'…'));
        if(state.total_bytes) {
          const bar=add(box,'progress','');bar.max=state.total_bytes;bar.value=state.done_bytes||0;bar.setAttribute('aria-label','Model download progress');
        }
        if (job.cancelError) add(box,'p',job.cancelError);
        if (this.owned(endpoint)===job.id) {
          const cancel=add(box,'button',job.cancelling?'Waiting to cancel…':'Cancel transfer');
          cancel.disabled=!!job.cancelling;
          cancel.onclick=async()=>{
            job.cancelling=true;this.report();
            try { await this.fetch(endpoint+'/'+encodeURIComponent(job.id)+'/cancel',{}); }
            catch(error) { job.cancelling=false; job.cancelError='Could not confirm cancellation. Checking the same transfer.'; this.report(); }
          };
        } else add(box,'small','This transfer started outside this setup panel. Cancel it where you started it.');
      } else add(box,'p',state.phase==='done'?'Transfer complete. Model status refreshed.':
        state.phase==='cancelled'?(endpoint===studioModels?'Transfer cancelled. Completed files are kept; partial files start over.':'Transfer cancelled. Existing files are kept; retry to resume supported partial files.'):
        safeSetupError(state.error));
    }
    if (this.uncertain.has(endpoint)) add(modelBox,'p','Could not confirm transfer status. Choose Check again before starting another.');
  }
  async start(view) {
    if (this.starting||!view.downloadable||this.uncertain.has(view.endpoint)) return;
    const {endpoint,pack,absent,pendingBytes}=view;
    this.starting=true; this.report();
    try {
      if (!await this.access.check(absent)) return;
      if (!confirm('Download '+absent.length+' missing model file(s), '+size(pendingBytes)+' total? Review the publisher terms and available disk space first.')) return;
      const body={model_id:pack.id};
      if(endpoint===studioModels)body.file_keys=absent.map(f=>(f.folder+'/'+f.filename).replaceAll('\\','/').toLowerCase());
      const {id}=await this.fetch(endpoint,body);
      if (!validId(id)) throw Error('No transfer receipt received.');
      this.own(endpoint,id);
      this.watch(endpoint,id);
    } catch(error) { this.failed(endpoint,error); }
    finally { this.starting=false; this.report(); }
  }
  failed(endpoint,error) {
    if (!error.status || error.status >= 500) this.uncertain.add(endpoint);
    this.jobs.set(endpoint,{state:{phase:'failed',error:safeSetupError(error)}});
    this.report();
  }
  async beginImport(view,file) {
    if (this.starting || file.incomplete || file.installed || this.uncertain.has(view.endpoint)) return;
    this.starting=true; this.report();
    try {
      const result=await importModelFile(view.endpoint,view.pack.id,file,()=>{});
      if (result.cancelled) return;
      if (!validId(result.id)) throw Error('No import receipt. Check the existing files before retrying.');
      this.own(view.endpoint,result.id);
      this.watch(view.endpoint,result.id);
    } catch(error) { this.failed(view.endpoint,error); }
    finally { this.starting=false; this.report(); }
  }
}
