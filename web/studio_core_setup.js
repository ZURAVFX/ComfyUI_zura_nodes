// Pure preflight for Studio Core. Always queue/export the returned copy, never
// the unresolved recipe. No auth, downloads or network calls happen here.
const modelKeys = new Set(['unet_name', 'clip_name', 'vae_name', 'lora_name', 'ckpt_name']);
const normal = value => value.replaceAll('\\', '/');
const leaf = value => normal(value).split('/').pop();

function expandInputs(schema, inputs, fields = new Map(), prefix = '') {
  for (const group of ['required', 'optional']) {
    for (const [key, field] of Object.entries(schema?.[group] ?? {})) {
      const name = prefix + key;
      const [kind, meta = {}] = field;
      if (kind === 'COMFY_AUTOGROW_V3') {
        const t = meta.template;
        const required = Object.values(t.input.required ?? {})[0];
        const item = required ?? Object.values(t.input.optional ?? {})[0];
        const names = t.names ?? Array.from({length: t.max}, (_, i) => t.prefix + i);
        names.forEach((part, i) => fields.set(name + '.' + part, {
          field: item, required: !!required && i < t.min,
        }));
        continue;
      }
      fields.set(name, {field, required: group === 'required'});
      if (kind === 'COMFY_DYNAMICCOMBO_V3') {
        const choice = meta.options.find(o => o.key === inputs[name]);
        if (choice) expandInputs(choice.inputs, inputs, fields, name + '.');
      } else if (kind === 'COMFY_DYNAMICSLOT_V3' && Object.hasOwn(inputs, name)) {
        expandInputs(meta.inputs, inputs, fields, name + '.');
      }
    }
  }
  return fields;
}

function options([kind, meta]) {
  if (Array.isArray(kind)) return kind;
  if (kind === 'COMBO') return meta?.options;
  if (kind === 'COMFY_DYNAMICCOMBO_V3') return meta.options.map(o => o.key);
}

function resolveModel(filename, choices) {
  const path = normal(filename);
  const exact = choices.filter(file => normal(file) === path);
  if (exact.length || path.includes('/')) return exact;
  return choices.filter(file => leaf(file) === path);
}

export function checkGraph(source, info, {pack} = {}) {
  const graph = structuredClone(source);
  const errors = new Set(), missingNodes = new Set(), missingFiles = new Set();
  if (pack?.error) errors.add('Model setup could not check the configured model folders. Refresh setup.');
  if (!graph || !Object.keys(graph).length) errors.add('There is no graph to run.');
  for (const {class_type: type, inputs = {}} of Object.values(graph ?? {})) {
    const schema = info?.[type];
    if (!schema) {
      missingNodes.add(type);
      errors.add('Missing node: ' + type + '.');
      continue;
    }
    let fields;
    try {
      if (!schema.input) throw Error();
      fields = expandInputs(schema.input, inputs);
    } catch {
      errors.add('Could not read the installed input schema for ' + type + '. Refresh setup.');
      continue;
    }
    for (const key of Object.keys(inputs)) {
      if (!fields.has(key)) errors.add(type + ' does not support ' + key + '. Check the installed version.');
    }
    for (const [name, {field, required}] of fields) {
      const label = type + '.' + name;
      const value = inputs[name];
      if (!Object.hasOwn(inputs, name) || value == null) {
        if (required) errors.add(label + ' is required.');
        continue;
      }
      const [kind, meta = {}] = field;
      if (Array.isArray(value)) {
        const [node, slot] = value, upstream = graph[node];
        const outputs = info?.[upstream?.class_type]?.output;
        if (value.length !== 2 || !Object.hasOwn(graph, node) || !Number.isInteger(slot) || slot < 0 ||
            (Array.isArray(outputs) && slot >= outputs.length)) errors.add(label + ' has a broken input link.');
        else if (typeof outputs?.[slot] === 'string' && typeof kind === 'string' &&
                 !kind.startsWith('COMFY_') && ![kind, outputs[slot]].includes('*') &&
                 !kind.split(',').includes(outputs[slot])) errors.add(label + ' has an incompatible input link.');
        continue;
      }
      const choices = options(field);
      if (modelKeys.has(name) && typeof value === 'string') {
        const matches = resolveModel(value, (choices ?? []).filter(file => typeof file === 'string'));
        const file = pack?.files?.find(f => typeof f.filename === 'string' && leaf(f.filename) === leaf(value));
        if (file?.incomplete) {
          missingFiles.add(value);
          errors.add(value + ' differs from the expected size. Check the existing file before downloading.');
        } else if (matches.length > 1) {
          errors.add('Multiple models named ' + value + '. Choose a unique model path.');
        } else if (!matches.length || file?.installed === false) {
          missingFiles.add(value);
          errors.add('Model not ready: ' + value + '. Check setup and refresh.');
        } else inputs[name] = matches[0];
        continue;
      }
      // Uploads can be newer than the object_info snapshot; LoadImage validates
      // the actual file at queue time. Never substitute another user's image.
      if (type === 'LoadImage' && name === 'image') continue;
      if (choices && !choices.includes(value)) errors.add(label + ' does not support this option. Check the installed version.');
      if (kind === 'INT' || kind === 'FLOAT') {
        if (!Number.isFinite(value) || (kind === 'INT' && !Number.isInteger(value)) ||
            value < meta.min || value > meta.max) errors.add(label + ' is outside the supported range.');
      } else if ((kind === 'BOOLEAN' && typeof value !== 'boolean') || (kind === 'STRING' && typeof value !== 'string')) {
        errors.add(label + ' has an invalid value.');
      }
    }
  }
  return {graph, errors: [...errors], missingNodes: [...missingNodes], missingFiles: [...missingFiles]};
}
