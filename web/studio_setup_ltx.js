/** Project the active native recipe onto one Setup entry. Never start a job here. */
export function getLtxSetup(creative) {
  const {mode, plate} = creative;
  let w = creative[mode], id, name, availability, refresh, open;
  if (mode === 'director' && w?.draft?.engine === 'ltx') {
    id = 'ltx_director'; name = 'LTX Director';
    availability = !w.loadingModels && w.availability;
    refresh = () => w.loadModels();
  } else if (mode === 'alpha' && w) {
    id = 'ltx_alpha'; name = 'Extract alpha';
    availability = w.availability;
    refresh = () => w.checkModels();
  } else if (mode === 'hdr' && (w = creative.studio?.hdrTool)) {
    const input = w.$('mode').value;
    if (!['sdr', 'native'].includes(input)) return null;
    id = 'hdr_' + input; name = input === 'sdr' ? 'Convert to HDR' : 'Preserve HDR';
    if (w.models?.context?.route === id) availability = w.models.context;
    refresh = () => w.refreshModelSetup();
  } else if (mode === 'paintout' && w && plate && !plate.inline) {
    const engine = plate.videoModel();
    if (engine === 'ltx' && ['paint', 'replace'].includes(plate.action)) {
      id = 'ltx_ripple'; name = plate.action === 'paint' ? 'Add · LTX' : 'Replace · LTX';
      w = plate.runner;
      if (w?.state.engine === 'ltx') availability = w.availability;
      refresh = () => plate.ensureRunner().checkModels();
    } else if (engine === 'remove' && plate.action === 'remove') {
      const c = w.modelDownloads?.context;
      if (!c || !['targeted','full'].includes(c.mode) ||
          !['sdr_sdr','sdr_hdr','hdr_hdr'].includes(c.pipeline) ||
          ['mask','clean'].includes(c.stage)) return null;
      const suffix = {sdr_sdr:'', sdr_hdr:'_sdr_hdr', hdr_hdr:'_hdr'}[c.pipeline];
      id = 'paintout_' + (c.phase === 'hdr' ? 'hdr_conversion' : c.mode + suffix);
      name = c.phase === 'hdr' ? 'Convert repaired clip to HDR' :
        c.mode === 'full' ? 'Full clean plate' : 'Masked removal';
      if (c.checked && Array.isArray(c.missingNodes))
        availability = {ready: !c.missingNodes.length, missing: c.missingNodes};
      refresh = () => w.loadModels();
    } else return null;
    open = () => plate.surface.openModelSetup(id === 'paintout_hdr_conversion' ? 'hdr_conversion' : 'video');
  } else return null;

  const issues = availability?.missingNodes ?? availability?.missing ?? [];
  const missingNodes = issues.filter(s => !/\.safetensors$/i.test(s));
  const conflict = availability?.wrongOwners?.[0];
  const error = conflict ? conflict.node + ' loaded from ' + conflict.loaded +
    '. Enable ' + conflict.expected + ' instead and restart ComfyUI.' : availability?.error;
  const state = availability?.ready === true && !error && !issues.length ? 'ready' :
    availability?.ready === false && !error ? 'missing' : 'unverified';
  const reason = error || (state === 'unverified' ? 'Recheck ComfyUI for this mode.' : '');
  return {id, name, packId:id, missingNodes, state, reason, refresh, open:open ?? (() => {
    const models = w.modelDownloads ?? w.models;
    models.panel.hidden = false;
    models.panel.open = true;
    models.panel.scrollIntoView({block:'nearest'});
    return models.checkSetup();
  })};
}
