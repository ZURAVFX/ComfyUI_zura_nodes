import {buildImageGraph, IMAGE_MODELS} from './image_recipes.js';
import {coreModes} from './studio_core_profile.js';

export function imageRecipe(id, editing) {
  if (!coreModes.some(m => m.kind === 'image' && m.id === id)) throw Error('Select a Core image mode.');
  return IMAGE_MODELS.find(m => m.id === id + (editing ? 'edit' : ''));
}

// Use the same recipe for requirements, graph inspection and rendering. The brush
// is a local composite boundary, NOT a promise that a provider will honour a mask.
export function buildCoreImage({id, prompt, shape='square', quality='low', seed=42, source, mask, feather=0}) {
  const model = imageRecipe(id, !!source);
  if (!model) throw Error('That image recipe is not installed.');
  if (source && (![source.width, source.height].every(n => Number.isInteger(n) && n > 0 && n <= 8192)
    || source.width * source.height > 16777216)) throw Error('Use one still image up to 16 MP, 8192 px per edge.');
  if (mask && (!source || mask.source !== source.file || !mask.file || mask.file.includes('..')
    || mask.width !== source.width || mask.height !== source.height)) throw Error('Paint a new mask on the current source.');
  // Keep the Flux sampling raster manageable on a 16 GB workstation while
  // preserving the original source and the final brush in source coordinates.
  let processing = {};
  if (source && id === 'flux3' && source.width * source.height > 1024 ** 2)
    processing = {processingResolution:'manual',width:1024,height:1024};
  if (source && id === 'gemini') {
    const scale = Math.min(1, 2048 / Math.max(source.width,source.height));
    const snap = n => Math.max(64, Math.round(n * scale / 64) * 64);
    processing = {shape:'square',width:snap(source.width),height:snap(source.height)};
  }
  const graph = buildImageGraph({
    model:model.id, operation:source ? 'edit' : 'create', references:source ? [source] : [],
    prompt, shape:source ? 'auto' : shape, deliveryResolution:source ? 'original' : undefined,
    seed, openAIQuality:quality, ...processing,
  });
  if (model.apiModel) graph.browser_image.inputs.task = source ? 'Edit' : 'Generate';
  if (mask) {
    if (!Number.isInteger(feather) || feather < 0 || feather > 64) throw Error('Choose a blend edge from 0 to 64 pixels.');
    graph.brush = {class_type:'LoadImage', _meta:{title:'Brush · white changes'}, inputs:{image:mask.file}};
    graph.selection = {class_type:'ZuraImageEditMask', _meta:{title:'Selection in source coordinates'},
      inputs:{image:['reference_1',0], painted_mask:['brush',0], feather_pixels:feather}};
    if (model.apiModel) Object.assign(graph.browser_image.inputs, {
      edit_mask:['selection',0], guidance:'Edit mask',
    });
    graph.composite = {class_type:'ImageCompositeMasked', _meta:{title:'Keep original pixels outside the brush'},
      inputs:{destination:['reference_1',0], source:graph.save.inputs.images, mask:['selection',1],
        x:0, y:0, resize_source:true}};
    graph.save.inputs.images = ['composite',0];
  }
  return graph;
}

// API image recipes use semantic IDs. LiteGraph hosts may parse IDs as integers.
// Create a fresh, topologically ordered copy and retain every socket index.
export function numericGraph(graph) {
  const ids = new Map(), result = {}, visiting = new Set();
  function visit(id) {
    if (ids.has(id)) return ids.get(id);
    if (visiting.has(id) || !Object.hasOwn(graph, id)) throw Error('A graph connection is missing or circular.');
    visiting.add(id);
    const node = structuredClone(graph[id]);
    for (const [key, value] of Object.entries(node.inputs)) {
      if (Array.isArray(value) && value.length === 2 && Number.isInteger(value[1])) {
        node.inputs[key] = [visit(String(value[0])), value[1]];
      }
    }
    visiting.delete(id);
    const next = String(ids.size + 1);
    ids.set(id, next);
    result[next] = node;
    return next;
  }
  for (const key of Object.keys(graph)) visit(key);
  return result;
}

export async function handoffGraph(app, graph, label) {
  if (app.configuringGraph || ('canvasOrUndefined' in app && !app.canvasOrUndefined))
    throw Error('ComfyUI is still loading the canvas. Try again when the editor is ready.');
  const current = app.rootGraph || app.graph;
  if (!current?.serialize || !app.loadGraphData || !app.loadApiJson)
    throw Error('This ComfyUI frontend cannot open an editable graph safely. Update the frontend and reload.');
  const draft = numericGraph(graph);
  // Recent frontends snapshot the active tab when loading a named API workflow.
  // Hosts without that contract must start from a blank workflow.
  const workflows = app.extensionManager?.workflow;
  const original = workflows?.activeWorkflow;
  const retained = () => original?.path && workflows?.openWorkflows?.some(item => item.path === original.path);
  const tracked = retained() && typeof original.changeTracker?.store === 'function';
  const previous = structuredClone(current.serialize());
  if (!tracked && (previous.nodes?.length || previous.groups?.length || previous.links?.length)) {
    throw Error('Choose Back to ComfyUI, save your current workflow, open a new blank workflow, then choose Back to Zura Studio and try again.');
  }
  try {
    await app.loadApiJson(structuredClone(draft), 'Zura ' + label + ' ' + Date.now() + '.json');
    if (tracked) {
      // app.loadApiJson can return before Comfy finishes activating the new tab.
      for (let i = 0; i < 50 && workflows.activeWorkflow?.path === original.path; i++)
        await new Promise(resolve => setTimeout(resolve, 20));
      if (!retained() || !workflows.activeWorkflow?.path || workflows.activeWorkflow.path === original.path)
        throw Error('The editor did not retain a separate workflow tab.');
    }
    const target = app.rootGraph || app.graph;
    const loaded = target.serialize();
    if (!loaded?.nodes || loaded.nodes.length !== Object.keys(draft).length ||
      Object.entries(draft).some(([id,node]) => !loaded.nodes.some(n =>
        String(n.id) === id && n.type === node.class_type))) throw Error('Some nodes were not imported.');
    const expected = Object.values(draft).flatMap(node => Object.values(node.inputs))
      .filter(input => Array.isArray(input)).length;
    if (loaded.links?.length !== expected) throw Error('Some connections were not imported.');
  } catch (error) {
    await app.loadGraphData(previous);
    throw Error('Could not open the complete graph. Your previous workflow was restored. ' + error.message);
  }
}

// Save only recovery IDs, never the prompt, API key or source material. A failed
// response does not prove the provider failed. No automatic retries of POST.
export const receiptKey = 'zura-studio-core:pending:v1';
export async function submitOnce({api, storage, graph, requestId}) {
  if (storage.getItem(receiptKey)) throw Error('Check the previous run first.');
  if (!requestId) throw Error('No request ID. Open ComfyUI on localhost or HTTPS.');
  const pending = JSON.stringify({requestId});
  storage.setItem(receiptKey, pending);
  if (storage.getItem(receiptKey) !== pending) throw Error('Cannot track this run. Enable storage before rendering.');
  const response = await api.fetchApi('/prompt', {
    method:'POST', headers:{'Content-Type':'application/json'},
    body:JSON.stringify({prompt:graph,client_id:api.clientId,extra_data:{zura_studio_request:requestId,zura_image:true}}),
  });
  const data = await response.json();
  if (!response.ok && response.status === 400 && data.error && !data.prompt_id) {
    storage.removeItem(receiptKey);
    const reasons = Object.values(data.node_errors || {}).flatMap(n => n.errors || []);
    throw Error('ComfyUI rejected the graph: ' + (reasons[0]?.message || data.error?.message || 'Check node versions.'));
  }
  if (!response.ok || !data.prompt_id) throw Error('Run status unknown. Check the queue before sending again.');
  storage.setItem(receiptKey, JSON.stringify({requestId, id:data.prompt_id}));
  return data.prompt_id;
}
