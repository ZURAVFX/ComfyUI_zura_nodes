import {applyAvailableAttention} from './studio_attention.js';

const MODELS = [
  ['UNETLoader', 'unet_name', 'minimax_h3_ref2va_pruned_int8_convrot.safetensors'],
  ['LoraLoaderModelOnly', 'lora_name', 'minimax_h3_ref2v_turbo_4step_v0.1_comfyui_bf16.safetensors'],
  ['CLIPLoader', 'clip_name', 'qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors'],
  ['VAELoader', 'vae_name', 'minimax_h3_video_vae_int8_convrot.safetensors'],
  ['VAELoader', 'vae_name', 'minimax_h3_audio_vae_fp32.safetensors'],
  ['ModelPatchLoader', 'name', 'minimax_h3_fun_controlnet_union_2.0_pruned_int8_convrot.safetensors'],
];

function modelChoice(info, node, key, name) {
  const input = info[node]?.input?.required?.[key] || info[node]?.input?.optional?.[key];
  const options = Array.isArray(input?.[0]) ? input[0] : input?.[1]?.options || [];
  return options.find(value => value.split(/[/\\]/).at(-1) === name);
}

export function plateH3Availability(info, timedGuide, action) {
  const nodes = ['ZuraPaintoutCrop', 'ZuraPaintoutEditorCrop', 'ZuraPaintoutMaskSource', 'ZuraPaintoutUncrop',
    'MiniMaxH3FunControlNetApply', 'RandomNoise', 'KSamplerSelect', 'BasicScheduler', 'BasicGuider', 'SamplerCustomAdvanced', 'VAEDecode'];
  if (!timedGuide) nodes.push('MiniMaxH3ReferenceToVideo', 'MiniMaxH3SigmaShift', 'LoadImage');
  if (action === 'paint') nodes.push('MiniMaxH3AddGuide', 'ZuraPaintoutAnchors', 'ZuraH3AdditionReference');
  const missing = nodes.filter(node => !info[node]);
  for (const [node, key, name] of timedGuide ? MODELS.slice(-1) : MODELS) {
    if (!modelChoice(info, node, key, name)) missing.push(name);
  }
  return {ready: missing.length === 0, missing};
}

export function plateH3Validation(c) {
  if (!c.mask && !(c.maskProject && Number.isInteger(c.maskRevision))) return 'Select or import a mask for the area to edit.';
  if (Array.isArray(c.maskCoverage)) {
    const covered = new Set(c.maskCoverage);
    for (let frame = c.startFrame; frame < c.startFrame + c.frameCount; frame++) {
      if (!covered.has(frame)) return 'Track the mask or mark it absent through the selected clip.';
    }
  }
  if (c.plateAction === 'paint') {
    if (!c.plateH3Reference) return 'Add an edited reference frame showing what you want to add.';
    if (!Number.isInteger(c.plateH3ReferenceFrame)) return 'Use an edited frame that matches the original footage dimensions.';
    if (c.plateH3ReferenceFrame < c.startFrame || c.plateH3ReferenceFrame >= c.startFrame + c.frameCount) {
      return 'Attach the edited frame at its matching position inside the clip.';
    }
  }
  if (!String(c.prompt || '').trim() && !c.plateH3Reference) return 'Describe the edit or add a reference frame.';
  return '';
}

export function addPlateH3Source(add, c) {
  const projectMask = c.maskProject && Number.isInteger(c.maskRevision);
  const addition = c.plateAction === 'paint';
  const mask = projectMask ? add('mask', 'ZuraPaintoutMaskSource', {
    project: c.maskProject, revision: c.maskRevision,
  }, 'Loading the selected mask') : c.mask;
  return add('source', projectMask ? 'ZuraPaintoutEditorCrop' : 'ZuraPaintoutCrop', {
    plate_path: c.source, mask_path: mask, colour_space: c.sourceColour || 'auto',
    start_frame: c.startFrame, frame_count: c.frameCount, sequence_fps: c.sequenceFps,
    context_pixels: 128, max_crop_side: addition ? Math.max(128, c.width, c.height) : 768,
    repair_grow: 0, feather_pixels: 0, processing_mode: 'SDR (sRGB)',
    framing_mode: addition ? 'Smart crop (experimental)' : 'Full frame (stretch to working size)',
    render_width: c.width, render_height: c.height, mask_black_floor: .04,
  }, 'Preparing the source clip and moving mask');
}

export function addPlateH3Inpaint(add, info, model, vae, source, strength) {
  const [node, key, name] = MODELS.at(-1);
  const patch = add('patch', node, {name: modelChoice(info, node, key, name) || name}, 'Loading H3 video inpainting');
  return add('inpaint', 'MiniMaxH3FunControlNetApply', {
    model, model_patch: patch, vae, strength, start_percent: 0, end_percent: 1,
    source_video: source, mask: [source[0], 1],
  }, 'Conditioning H3 on the masked source');
}

export function buildPlateH3Graph(c, info = {}) {
  const graph = {};
  const add = (id, class_type, inputs, title) => {
    graph[id] = {class_type, inputs, _meta: {title}};
    return [id, 0];
  };
  const [unet, turbo, text, vae, audioVae] = MODELS.map(
    ([node, key, name]) => modelChoice(info, node, key, name) || name);
  const source = addPlateH3Source(add, c);
  const videoVae = add('video_vae', 'VAELoader', {vae_name: vae}, 'Loading H3 video VAE');
  let model = add('model', 'UNETLoader', {unet_name: unet, weight_dtype: 'default'}, 'Loading MiniMax H3');
  model = add('turbo', 'LoraLoaderModelOnly', {model, lora_name: turbo, strength_model: 1}, 'Loading H3 acceleration');
  model = add('attention', 'ModelAttentionBackend', {model, attention: 'comfy kitchen attention'}, 'Preparing attention');
  model = add('shift', 'MiniMaxH3SigmaShift', {model, shift_video: 12, shift_audio: 6}, 'Preparing H3 noise schedule');
  model = addPlateH3Inpaint(add, info, model, videoVae, source, 1);
  const prompt = String(c.prompt || '').trim();
  const addition = c.plateAction === 'paint';
  let reference = null;
  if (addition) {
    const anchors = add('reference_frame', 'ZuraPaintoutAnchors', {
      plate: ['source', 2], anchors: JSON.stringify([{
        file: c.plateH3Reference, frame: c.plateH3ReferenceFrame, strength: 1, colour_space: 'srgb_display',
      }]),
    }, 'Fitting the edited frame to the selected area');
    reference = add('reference', 'ZuraH3AdditionReference', {anchors}, 'Loading the cropped edit reference');
  } else if (c.plateH3Reference) {
    reference = add('reference', 'LoadImage', {image: c.plateH3Reference}, 'Loading the edit reference');
  }
  const conditioning = add('conditioning', 'MiniMaxH3ReferenceToVideo', {
    clip: add('text', 'CLIPLoader', {clip_name: text, type: 'minimax', device: 'default'}, 'Loading H3 text encoder'),
    vae: videoVae,
    audio_vae: add('audio_vae', 'VAELoader', {vae_name: audioVae}, 'Loading H3 audio VAE'),
    width: addition ? ['source', 3] : c.width, height: addition ? ['source', 4] : c.height,
    length: 5 + 17 * Math.ceil(Math.max(0, c.frameCount - 5) / 17),
    ref_image_size: 'match',
    prompt: (reference ? 'Use <Image 1> as the visual reference. ' : '') +
      (prompt || 'Continue the reference edit throughout the shot.') +
      ' Preserve the original framing, camera movement, lighting and unmasked content.',
    ...(reference ? {'ref_images.ref_image_0': reference} : {}),
  }, 'Preparing prompt and reference');
  const positive = addition ? add('anchor', 'MiniMaxH3AddGuide', {
    positive: conditioning, latent: ['conditioning', 1], vae: videoVae,
    image: reference, frame_idx: c.plateH3ReferenceFrame - c.startFrame,
  }, 'Anchoring the addition to the edited frame') : conditioning;
  const sampled = add('sample', 'SamplerCustomAdvanced', {
    noise: add('noise', 'RandomNoise', {noise_seed: c.seed ?? 42}, 'Preparing noise'),
    guider: add('guider', 'BasicGuider', {model, conditioning: positive}, 'Preparing H3 guidance'),
    sampler: add('sampler', 'KSamplerSelect', {sampler_name: 'res_multistep'}, 'Preparing sampler'),
    sigmas: add('sigmas', 'BasicScheduler', {model, scheduler: 'simple', steps: 4, denoise: 1}, 'Preparing four sampling steps'),
    latent_image: ['conditioning', 1],
  }, 'Generating the masked video edit');
  add('save', 'ZuraPaintoutUncrop', {
    decoded_crop: add('decode', 'VAEDecode', {samples: sampled, vae: videoVae}, 'Decoding the edit'),
    plate: ['source', 2], output_name: c.savePrefix || 'ZURA STUDIO/plate',
    precision: 'float32', match_context: false, export_format: 'SDR video', motion_preview: true, preserve_source_sdr: true,
    ...(addition ? {preserve_add_surrounds: true} : {}),
    ...(addition && c.plateH3LockSurface ? {addition_surface_frame: c.plateH3ReferenceFrame} : {}),
  }, 'Combining the edit with the original footage');
  return applyAvailableAttention(graph, info);
}
