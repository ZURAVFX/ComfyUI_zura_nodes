const root = '/zura/colab/switchx';
const jobs = root + '/jobs';
const cancelling = new WeakSet();

export async function checkColab(ui) {
  try {
    const status = await ui.fetch(root + '/status');
    if (!status.ready) throw Error(status.message || 'Connect this workstation to Colab to render.');
    ui.showColabSetup(false);
    return status;
  } catch (error) {
    ui.showColabSetup(true);
    if (error.status === 404) throw Error('Restart ComfyUI after installing the SwitchX Colab update.');
    throw error;
  }
}

function finish(ui, message) {
  ui.job = null;
  ui.stopPolling();
  ui.$('progress-title').textContent = '';
  ui.$('progress-detail').textContent = '';
  ui.message(message);
  ui.save();
  ui.render();
}

async function send(ui, job) {
  if (job.cancelRequested) return;
  try {
    const result = await ui.fetch(jobs, {request_id: job.id, prompt: job.prompt});
    if (ui.job !== job || job.cancelRequested) return;
    if (result.id !== job.id) throw Error('Colab returned an unexpected job ID.');
    delete job.prompt;
    ui.save();
    ui.message('Waiting for Colab…');
  } catch (error) {
    if (ui.job !== job || job.cancelRequested) return;
    if (error.status >= 400 && error.status < 500) {
      finish(ui, error.message);
      return;
    }
    ui.message('Checking whether Colab received the render…');
  }
}

function applyStatus(ui, job, status) {
  if (ui.job !== job || ui.disposed) return;
  if (status.state === 'complete') {
    if (status.output?.type !== 'output' || !status.output.filename) {
      finish(ui, 'Colab completed without a local output file.');
      return;
    }
    ui.result = {master: status.output, preview: status.preview || status.output};
    ui.view = 'result';
    finish(ui, status.message || 'Colab render ready.');
  } else if (status.state === 'failed' || status.state === 'cancelled') {
    finish(ui, status.message || (status.state === 'cancelled' ? 'Colab render cancelled.' : 'Colab render failed.'));
  } else {
    if (job.prompt) { delete job.prompt; ui.save(); }
    ui.$('progress-title').textContent = status.state === 'queued' ? 'Queued on Colab' : 'Rendering on Colab';
    ui.message(job.cancelRequested && !status.cancel_requested ? 'Cancelling Colab render…' : status.message || '');
  }
}

async function requestCancel(ui, job) {
  if (ui.job !== job || ui.disposed || cancelling.has(job)) return;
  cancelling.add(job);
  try {
    applyStatus(ui, job, await ui.fetch(jobs + '/' + job.id + '/cancel', {}));
  } catch {
    if (ui.job === job && !ui.disposed) ui.message('Waiting to confirm Colab cancellation…');
  } finally {
    cancelling.delete(job);
  }
}

export async function submitColab(ui, prompt) {
  const job = {backend: 'colab', id: crypto.randomUUID(), prompt, started: Date.now()};
  ui.job = job;
  if (!ui.save()) {
    ui.job = null;
    throw Error('Browser storage is unavailable. Free storage before starting a tracked render.');
  }
  ui.$('progress-title').textContent = 'Submitting to Colab';
  await send(ui, job);
  if (ui.job === job && !ui.disposed) ui.startPolling();
}

export async function pollColab(ui) {
  const job = ui.job;
  if (!job || ui.polling || ui.submitting) return;
  ui.polling = true;
  try {
    const status = await ui.fetch(jobs + '/' + job.id);
    applyStatus(ui, job, status);
    if (job.cancelRequested && !status.cancel_requested) await requestCancel(ui, job);
  } catch (error) {
    if (ui.job !== job || ui.disposed) return;
    if (job.cancelRequested) {
      await requestCancel(ui, job);
    } else if (error.status === 404 && job.prompt) {
      // A disconnected submit can reach the backend after this GET. Replay the same ID.
      await send(ui, job);
    } else if (error.status === 404) {
      finish(ui, 'This workstation has no record of the Colab render.');
    } else {
      ui.message('Reconnecting to the Colab render…');
    }
  } finally {
    ui.polling = false;
  }
}

export async function cancelColab(ui) {
  const job = ui.job;
  if (!job || job.cancelRequested) return;
  job.cancelRequested = true;
  delete job.prompt;
  ui.save();
  ui.message('Cancelling Colab render…');
  await requestCancel(ui, job);
}
