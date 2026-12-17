import {confirmSwitchLight} from './studio_switchlight_graph.js';
import {coreModes} from './studio_core_profile.js';
import {checkGraph} from './studio_core_setup.js';
import {buildCoreImage, imageRecipe, handoffGraph, submitOnce, receiptKey} from './studio_recovery_plan.js';
import {installCoreLayout} from './studio_core_layout.js';
import {CoreChecklist} from './studio_core_checklist.js';
import {coreVideoRequirements, requiredPackages, packageView, safeSetupError} from './studio_core_requirements.js';
import {StudioOpenAISettings} from './studio_openai.js';
import {BrowserImageConnection} from './studio_browser_images.js';

const png = canvas => new Promise((ok, fail) =>
  canvas.toBlob(blob => blob ? ok(blob) : fail(Error('The image could not be prepared.')), 'image/png'));

export function mountCore({api, app, openVideo, openFlux, openFullVideo, storage = window.localStorage}) {
  const panel = document.createElement('section');
  panel.id = 'zura-core';
  panel.setAttribute('aria-label', 'Zura Studio Core');
  panel.innerHTML = `
    <header><strong>ZURA <span>Studio</span></strong><small>Core preview</small>
      <button data-id="close">Back to ComfyUI</button></header>
    <div class="core-layout">
      <aside><h2>Image</h2><div data-id="image"></div><h2>Video</h2><div data-id="video"></div></aside>
      <main>
        <div class="core-stage" data-id="stage">
          <label data-id="empty"><b>Add a source to edit</b><span>or start with a prompt below</span>
            <input type="file" accept="image/png,image/jpeg,image/webp" data-id="file" aria-label="Select source"></label>
          <div class="core-canvas" data-id="canvas" hidden><canvas data-id="source"></canvas><canvas data-id="brush" aria-label="Paint the area to change"></canvas></div>
          <img data-id="result" hidden alt="Latest rendered result">
          <div data-id="video-intro" hidden><h1 data-id="editor-title"></h1>
            <p data-id="editor-help"></p>
            <button class="core-primary" data-id="editor">Open editor</button>
          </div>
        </div>
        <div class="core-tools" data-id="paint" hidden>
          <span>Brush size</span><input aria-label="Brush size" data-id="size" type="range" min="2" max="280" value="64">
          <label data-id="blend" hidden>Blend edge
            <input data-id="feather" type="range" min="0" max="64" value="0" step="1" aria-describedby="core-blend-help">
            <output data-id="feather-value">0 px</output>
          </label>
          <small id="core-blend-help" data-id="blend-help" hidden>Softens inward only.</small>
          <button data-id="clear">Clear mask</button><button data-id="remove">Remove source</button>
        </div>
        <div class="core-compose" data-id="compose">
          <textarea data-id="prompt" aria-label="Prompt" rows="2" placeholder="Describe the image you want to create"></textarea>
          <div class="core-tools"><strong data-id="label"></strong>
            <select aria-label="Frame" data-id="shape"><option value="square">Square</option><option value="landscape">Landscape</option><option value="portrait">Portrait</option></select>
            <select aria-label="OpenAI quality" data-id="quality" hidden><option value="low">Low</option><option value="medium">Medium</option><option value="high">High</option></select>
            <button data-id="view" hidden>Show source</button>
            <button data-id="graph">Go to graph</button><button data-id="run" class="core-primary">Generate</button>
          </div>
        </div>
        <div role="status" aria-live="polite" data-id="status"></div>
        <div class="core-tools" data-id="pending" hidden><button data-id="recover">Check queue</button><button data-id="release">Clear tracking</button></div>
      </main>
      <aside><div class="core-tools"><h2>Setup</h2><button data-id="refresh">Check again</button></div>
        <p data-id="scope"></p><p data-id="readiness" role="status"></p><div class="core-checklist" data-id="setup"></div>
        <details data-id="keys" hidden><summary>OpenAI settings</summary><div data-id="key"></div></details>
        <div data-id="login" hidden></div>
      </aside>
    </div>`;
  const el = id => panel.querySelector('[data-id="' + id + '"]');
  const back = document.createElement('button');
  back.id = 'zura-core-back';
  back.textContent = 'Back to Zura Studio';
  back.hidden = true;
  document.body.append(panel, back);
  let mode = coreModes[0], busy = false, checking = false, epoch = 0, info, modelCatalogue, setupError, resumeVideo;
  let source, mask, stroke, painted = false, showingResult = false, seed = 42, timer, tracking = false;
  const sourceCanvas = el('source'), brush = el('brush');
  const status = (message, error = false) => {
    el('status').textContent = message;
    el('status').classList.toggle('core-error', error);
  };
  const fetchLocal = async (path, body) => {
    const response = await api.fetchApi(path, {cache:'no-store', ...(body ? {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(body),
    } : {})});
    const data = await response.json().catch(()=>null);
    if (!response.ok || !data) throw Object.assign(Error(response.status === 403 ? 'Use the local ComfyUI address for this action.' :
      safeSetupError(data?.error || 'ComfyUI could not complete this step (' + response.status + '). Check the server and restart after installing nodes.')),
      {status:response.status});
    return data;
  };
  const keys = new StudioOpenAISettings(el('key'), api, () => render());
  keys.remember.checked = false;
  const browser = new BrowserImageConnection({fetch:fetchLocal, render:() => render(),
    get submitting() { return busy; }}, el('login'));
  const checklist = new CoreChecklist(el('setup'),{fetchLocal, refresh, storage, report:()=>render()});
  el('setup').querySelector('[data-check=connection]').parentElement.append(el('keys'),el('login'));
  const describe = (probe = true) => {
    const recipe = imageRecipe(mode.id, !!source);
    const graph = buildCoreImage({id:mode.id, prompt:probe ? 'Setup check' : el('prompt').value,
      seed, source, mask:painted ? mask || {...source, source:source.file, file:'check-mask.png'} : null,
      quality:el('quality').value, shape:el('shape').value, feather:Number(el('feather').value)});
    const report = checkGraph(graph, info, {pack:packageView(mode.id,modelCatalogue,checklist.selected(mode.id)).pack});
    const auth = recipe.apiModel ? keys.enabled : browser.connected(recipe);
    return {...report, auth, recipe};
  };
  function render() {
    const video = mode.kind==='video', recipe = video ? null : imageRecipe(mode.id,!!source);
    const flux = mode.id==='flux3' && typeof openFlux==='function';
    const editorMode = video || flux;
    const original = video && mode.original;
    const pending = !!storage.getItem(receiptKey);
    const loading = busy || checking || !!checklist.starting;
    panel.toggleAttribute('data-resume',!!resumeVideo);
    el('close').textContent=resumeVideo?'Back to editor':'Back to ComfyUI';
    for (const button of panel.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed',String(button.dataset.mode===mode.id));
      button.disabled = busy || !!resumeVideo;
    }
    el('label').textContent = mode.label;
    el('quality').hidden = !recipe?.apiModel;
    el('shape').hidden = !!source;
    el('keys').hidden = !recipe?.apiModel;
    if(mode.id==='gemini'&&!panel.hidden) browser.sync({...imageRecipe('gemini',false),ready:!!info?.ZuraGeminiImage});
    else browser.sync(null);
    el('pending').hidden = editorMode || !pending;
    el('scope').textContent = recipe?.apiModel ? 'OpenAI bills your API project. A run sends your prompt, full source and any mask to OpenAI.' :
      recipe?.provider ? 'Uses your Gemini browser account. A run sends your prompt and full source to Google. No API fallback.' :
      'Runs locally. No cloud fallback or credit use.';
    el('compose').hidden = editorMode;
    el('video-intro').hidden = !editorMode;
    el('editor-title').textContent = mode.label;
    el('editor-help').textContent=({director:'Place keyframes in playback order, then describe the motion between them.',paint:'Paint an addition onto a guide frame, then carry it through the clip.',remove:'Select what to remove and add clean frames if needed. Uses refined LTX only.',replace:'Edit a guide frame to show what should replace the original.',viewport_h3:'Use a clay render or viewport capture to guide local MiniMax H3. The full editor keeps source footage, references and timing controls.',relight_wan21:'Review or upload a lighting frame, then use Wan 2.1 to carry the lighting through your shot.',switchlight:'Open the existing editable normals, depth and roto pass graph. No footage is included and nothing runs on open.'})[mode.id]||(flux?'Use the full image editor: precision masks, layers, reference images, exact sizing and export controls. Your existing draft and history stay with you.':'');
    el('editor').textContent = resumeVideo?'Back to editor':flux?'Open full Flux editor':mode.id==='switchlight'?'Open SwitchLight graph':'Open editor';
    el('editor').disabled = busy;
    el('paint').hidden = editorMode || !source || showingResult;
    el('blend').hidden = el('blend-help').hidden = !painted;
    el('feather-value').textContent = el('feather').value + ' px';
    el('canvas').hidden = editorMode || !source || showingResult;
    el('empty').hidden = editorMode || !!source || showingResult;
    el('result').hidden = editorMode || !showingResult;
    el('view').hidden = !el('result').hasAttribute('src');
    el('view').textContent = showingResult ? 'Back to edit' : 'Show result';
    el('prompt').placeholder = source ? (painted ? 'Describe the change inside the brush marks' : 'Describe the edit, or paint a smaller area first') :
      'Describe the image you want to create';
    el('run').textContent = (source ? 'Edit' : 'Generate') + (recipe?.apiModel ? ' · paid' : '');
    for (const id of ['file','shape','quality','remove','clear','close','refresh','view','prompt','release','recover','feather'])
      el(id).disabled = busy;
    el('run').disabled = el('graph').disabled = true;
    el('readiness').textContent=checking?'Checking setup…':setupError?'Setup check failed':'Setup';
    el('readiness').dataset.state=checking?'waiting':setupError?'error':'setup';
    const setup={mode:mode.id, info, catalogue:modelCatalogue, waiting:checking, error:setupError, busy:loading};
    el('setup').hidden=flux||original;
    el('refresh').hidden=flux||original;
    if(flux||original){
      el('readiness').textContent=mode.id==='switchlight'?'Graph view shows any missing custom nodes. This preview does not install them or queue a render.':
        'Models and dependencies are checked in the full editor.';
      el('readiness').dataset.state='waiting';
      return;
    }
    if (checking || setupError || !info) { checklist.render(setup); return; }
    try {
      const needs = video ? coreVideoRequirements(mode.id,info,checklist.selected(mode.id)) : describe();
      const issues=(needs.issues||needs.errors||[]).filter(issue=>!/^Missing node:|^Model not ready:|differs from the expected size/.test(issue));
      const ready = video?needs.ready:!needs.errors?.length;
      const auth = video||needs.auth;
      const view = packageView(mode.id,modelCatalogue,checklist.selected(mode.id));
      const verified = ready && !view.error && !view.wrong.length && !view.absent.length;
      const parts = video ? [verified?'Base checks passed.':'Setup needed.','The editor checks the actual graph once footage and options are set.'] :
        [verified?(auth?'Ready.':'Connect your account.'):'Setup needed.'];
      if (!video && source) parts.push(source.width + ' × ' + source.height +
        (painted ? ' · Only painted areas will change.' : ' · Paint over the preview to limit changes.'));
      if (!video && source && mode.id==='flux3' && needs.graph.source_size) {
        const {width,height}=needs.graph.source_size.inputs;
        parts.push('Processing '+width+' × '+height+'; delivers source dimensions.');
      }
      el('readiness').textContent=parts.join(' ');
      el('readiness').dataset.state=verified?(auth?'ready':'connect'):'setup';
      const connection = recipe?.apiModel ? (auth?'OpenAI API key enabled.':'Enable your API key in OpenAI settings.') :
        recipe?.provider ? (auth?'Gemini browser account connected.':'Sign in to Gemini to run.') : undefined;
      checklist.render({...setup,readiness:{...needs,issues},connection});
      const unavailable = video || busy || !el('prompt').value.trim() || !verified || !!stroke;
      el('run').disabled = unavailable || !auth || pending;
      el('graph').disabled = unavailable || pending;
    } catch (error) { checklist.render({...setup, error:error.message}); }
  }
  async function refresh() {
    const run=++epoch,current=mode,endpoint=requiredPackages(mode.id).endpoint;
    if(current.original||(current.id==='flux3'&&typeof openFlux==='function')){checking=false;render();return;}
    checking=true; setupError=null;
    render();
    try {
      const [schema,data]=await Promise.all([fetchLocal('/object_info'),
        endpoint?fetchLocal(endpoint):null,current.scope==='OpenAI API'?keys.refresh():null]);
      if(epoch!==run)return;
      info=schema; modelCatalogue=data;
      checklist.update(mode.id,data);
    } catch(error) { if(epoch===run)setupError=error.message; }
    finally { if(epoch===run){checking=false;render();} }
  }
  const perform = async action => {
    if (busy || stroke) return;
    busy = true;
    render();
    try { await action(); }
    catch (error) { status(error.message || 'This step failed. Check ComfyUI and try again.', true); }
    finally { busy = false; render(); }
  };
  const hide = () => {
    panel.hidden = true;
    browser.stop();
    keys.key.value = '';
    back.hidden = false;
  };
  back.onclick = () => {
    back.hidden = true;
    panel.hidden = false;
    void refresh();
  };
  el('close').onclick = () => resumeVideo ? returnToEditor() : hide();
  el('refresh').onclick = () => void refresh();
  function returnToEditor() {
    const resume=resumeVideo;
    resumeVideo=null;
    panel.hidden=true;
    resume?.();
  }
  el('editor').onclick=()=>perform(async()=>{
    if(resumeVideo){returnToEditor();return;}
    browser.stop();
    keys.key.value='';
    try {
      if(mode.id==='flux3'&&typeof openFlux==='function'){
        panel.hidden=true;
        try{await openFlux(back.onclick);}
        catch(error){panel.hidden=false;throw error;}
        return;
      }
      if(mode.id==='switchlight'){
        const service=app.extensionManager?.workflow,original=service?.activeWorkflow;
        if(!original?.path||!service?.openWorkflows?.some(item=>item.path===original.path)||typeof app.handleFile!=='function')
          throw Error('Open or create a ComfyUI workflow tab first. Core will not replace an untracked graph.');
        if(!await confirmSwitchLight(panel))return;
        const response=await fetch(new URL('./assets/switchlight-passes-template.json',import.meta.url),{credentials:'same-origin',redirect:'error'});
        if(!response.ok)throw Error('The SwitchLight graph file is missing.');
        const workflow=await response.blob();
        if(service.activeWorkflow?.path!==original.path)throw Error('The active workflow changed. Open SwitchLight again from the current tab.');
        const label='SwitchLight passes '+crypto.randomUUID().slice(0,8)+'.json';
        panel.hidden=true;back.hidden=false;
        try{
          await app.handleFile(new File([workflow],label,{type:'application/json'}));
          for(let i=0;i<50&&service.activeWorkflow?.path===original.path;i++)await new Promise(resolve=>setTimeout(resolve,20));
          if(!service.openWorkflows.some(item=>item.path===original.path)||!service.activeWorkflow?.path||service.activeWorkflow.path===original.path)
            throw Error('ComfyUI did not confirm a separate SwitchLight tab. Your previous workflow was left open.');
        }catch(error){panel.hidden=false;back.hidden=true;throw error;}
        return;
      }
      if(mode.original){
        panel.hidden=true;
        try{await openFullVideo(mode.id,back.onclick);}
        catch(error){panel.hidden=false;throw error;}
        return;
      }
      await openVideo(mode.id, back.onclick, (id,restore)=>{
        resumeVideo=restore;
        mode=coreModes.find(item=>item.id===id) || mode;
        panel.hidden=false;
        back.hidden=true;
        void refresh();
      });
      panel.hidden=true;
      status('');
    } catch(error) { await refresh(); throw error; }
  });
  function resetBrush() {
    mask = stroke = null;
    painted = false;
    el('feather').value = '0';
    const ctx = brush.getContext('2d');
    ctx.clearRect(0,0,brush.width,brush.height);
  }
  async function upload(canvas) {
    const name = crypto.randomUUID() + '.png';
    const data = new FormData();
    data.append('image', await png(canvas), name);
    data.append('type', 'input');
    const response = await api.fetchApi('/upload/image', {method:'POST',body:data});
    if (!response.ok) throw Error('Could not save the image to ComfyUI input.');
    const result = await response.json();
    if (result.name !== name || result.subfolder || result.type !== 'input') throw Error('Unexpected input file. Try selecting it again.');
    return {file:name,width:canvas.width,height:canvas.height};
  }
  el('file').onchange = () => perform(async () => {
    const file = el('file').files[0];
    el('file').value = '';
    if (!file) return;
    const image = await createImageBitmap(file);
    try {
      if (image.width * image.height > 16777216 || Math.max(image.width,image.height) > 8192)
        throw Error('Select a still no larger than 16 MP and 8192 px per edge.');
      buildCoreImage({id:mode.id,prompt:'Check input dimensions',
        source:{file:'test.png',width:image.width,height:image.height}});
      const draft=document.createElement('canvas');
      draft.width=image.width;draft.height=image.height;
      draft.getContext('2d').drawImage(image,0,0);
      const uploaded=await upload(draft);
      sourceCanvas.width=brush.width=draft.width;
      sourceCanvas.height=brush.height=draft.height;
      sourceCanvas.getContext('2d').drawImage(draft,0,0);
      resetBrush();
      el('result').removeAttribute('src');
      showingResult=false;
      source=uploaded;
      status('Source saved in ComfyUI input. Paint over just the area to change.');
    } finally { image.close(); }
  });
  el('clear').onclick = () => { resetBrush(); status('Whole-image editing.'); render(); };
  el('remove').onclick = () => { source = null; resetBrush(); status(''); render(); };
  el('view').onclick = () => { showingResult = !showingResult; render(); };
  for (const id of ['shape','quality','prompt','feather']) el(id).oninput = render;
  function draw(event) {
    if (!stroke || stroke.id !== event.pointerId) return;
    const bounds = brush.getBoundingClientRect();
    const x = (event.clientX - bounds.left) * brush.width / bounds.width;
    const y = (event.clientY - bounds.top) * brush.height / bounds.height;
    const ctx = brush.getContext('2d');
    ctx.strokeStyle = '#fff'; ctx.lineWidth = Number(el('size').value); ctx.lineCap = 'round';
    ctx.beginPath(); ctx.moveTo(stroke.x ?? x - .01, stroke.y ?? y); ctx.lineTo(x, y); ctx.stroke();
    stroke.x = x; stroke.y = y; mask = null; painted = true;
  }
  brush.onpointerdown = event => {
    if (!source || busy || stroke || event.button !== 0) return;
    brush.setPointerCapture(event.pointerId);
    stroke = {id:event.pointerId}; draw(event); render();
  };
  brush.onpointermove = draw;
  brush.onlostpointercapture = () => { stroke = null; render(); };
  async function prepareMask() {
    if (painted && !mask) {
      // ZuraImageEditMask reads the red channel, not the PNG alpha channel.
      const flat = document.createElement('canvas');
      flat.width = brush.width; flat.height = brush.height;
      const ctx = flat.getContext('2d');
      ctx.fillStyle = '#000'; ctx.fillRect(0,0,flat.width,flat.height);
      ctx.drawImage(brush,0,0);
      mask = {...await upload(flat),source:source.file};
    }
  }
  async function inspectRun() {
    clearTimeout(timer);
    if (tracking) return;
    const raw = storage.getItem(receiptKey);
    if (!raw) return;
    tracking = true;
    try {
      const receipt = JSON.parse(raw);
      if (!receipt.id) {
        const {findOwnedSubmission} = await import('./studio_owned_jobs.js');
        receipt.id = await findOwnedSubmission(fetchLocal, receipt.requestId);
        if (raw !== storage.getItem(receiptKey)) return;
        if (!receipt.id) throw Error('No receipt found. Check ComfyUI history before retrying. Nothing will be submitted automatically.');
        storage.setItem(receiptKey, JSON.stringify(receipt));
      }
      const owned = storage.getItem(receiptKey);
      const history = await fetchLocal('/history/' + encodeURIComponent(receipt.id));
      if (owned !== storage.getItem(receiptKey)) return;
      const item = history[receipt.id];
      if (!item) {
        status('Waiting for ComfyUI. No duplicate requests will be sent.');
        timer = setTimeout(inspectRun, 2500);
        return;
      }
      if (item.prompt?.[3]?.zura_studio_request !== receipt.requestId) throw Error('The queue receipt does not match. Check ComfyUI history.');
      storage.removeItem(receiptKey);
      const file = item.outputs?.save?.images?.[0];
      if (item.status?.status_str !== 'success' || !file?.filename || file.type !== 'output') {
        const node = item.status?.messages?.find(m => m[0] === 'execution_error')?.[1]?.node_type;
        throw Error('No image saved' + (node ? ' at ' + node : '') + '. Review ComfyUI history before retrying.');
      }
      el('result').src = api.apiURL('/view?' + new URLSearchParams({filename:file.filename,subfolder:file.subfolder || '',type:'output'}));
      showingResult = true;
      status('Saved to ComfyUI output: ' + file.filename);
    } catch (error) { status(error.message, true); }
    finally { tracking = false; render(); }
  }
  el('recover').onclick = () => void inspectRun();
  el('release').onclick = () => {
    if (!confirm('Clearing tracking does not cancel a run. Check ComfyUI and your provider first. Another run may bill you twice.')) return;
    clearTimeout(timer); storage.removeItem(receiptKey); status('Tracking cleared.'); render();
  };
  const execute = openGraph => perform(async () => {
    status('Checking workflow…');
    await prepareMask();
    await refresh();
    if (checking || setupError || !info) throw Error(setupError || 'Setup is still loading.');
    if (painted && !mask) throw Error('Paint a new mask before continuing.');
    const {graph, errors, recipe, auth} = describe(false);
    if (errors.length) throw Error(errors[0]);
    if (openGraph) {
      status('Opening editable graph…');
      await handoffGraph(app, graph, mode.label);
      status('Draft opened. No render submitted.');
      hide();
      return;
    }
    if (recipe.provider === 'gemini') await browser.refresh('gemini');
    if (!auth || !browser.connected(recipe)) throw Error('Connect your account before rendering.');
    if (recipe.provider && !confirm(el('scope').textContent + ' Submit this one request now?')) {
      status('Cancelled before submission.'); return;
    }
    status('Submitting one render…');
    await submitOnce({api, storage, graph, requestId:crypto.randomUUID()});
    void inspectRun();
  });
  el('run').onclick = () => execute(false);
  el('graph').onclick = () => execute(true);
  for (const entry of coreModes) {
    const button = document.createElement('button');
    button.dataset.mode = entry.id;
    button.textContent = entry.label;
    button.onclick = () => {
      if (busy || stroke) return;
      browser.stop();
      keys.key.value = '';
      mode = entry;
      showingResult = false;
      status('');
      void refresh();
    };
    el(entry.kind).append(button);
  }
  installCoreLayout(panel);
  void refresh();
  void inspectRun();
  return panel;
}
