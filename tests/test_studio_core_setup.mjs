import assert from 'node:assert/strict';
import test from 'node:test';
import {checkGraph} from '../web/studio_core_setup.js';
import {buildImageGraph, IMAGE_MODELS} from '../web/image_recipes.js';

const flux = IMAGE_MODELS.find(model => model.id === 'flux3');
const gen = (model, count = 0) => buildImageGraph({
  model, prompt:'Change the square to blue', shape:'auto',
  operation:model.endsWith('edit') ? 'edit' : 'generate',
  references:Array.from({length:count}, (_, i) => ({file:'test'+i+'.png', width:1280, height:720})),
});
const schema = (required, output, optional = {}) => ({input:{required, optional}, output});
const combo = (...options) => ['COMBO', {options}];
const graph = {
  model:{class_type:'UNETLoader',inputs:{unet_name:flux.model}},
  text:{class_type:'CLIPLoader',inputs:{clip_name:flux.text,type:'flux3'}},
  prompt_encoder:{class_type:'CLIPLoader',inputs:{clip_name:flux.upsampler,type:'flux3'}},
  vae:{class_type:'VAELoader',inputs:{vae_name:flux.vae}},
};
const info = {
  UNETLoader:schema({unet_name:[['diffusion\\'+flux.model]]}, ['MODEL']),
  CLIPLoader:schema({clip_name:combo('text/'+flux.text, flux.upsampler),type:combo('flux3')}, ['CLIP']),
  VAELoader:schema({vae_name:[[flux.vae, 'legacy/'+flux.vae]]}, ['VAE']),
};

test('resolves unique native model paths; exact match wins, input recipe stays pristine', () => {
  const result = checkGraph(graph, info);
  assert.deepEqual(result.errors, []);
  assert.equal(result.graph.model.inputs.unet_name, 'diffusion\\'+flux.model);
  assert.equal(result.graph.text.inputs.clip_name, 'text/'+flux.text);
  assert.equal(result.graph.vae.inputs.vae_name, flux.vae);
  assert.equal(graph.model.inputs.unet_name, flux.model);
  const explicit = structuredClone(graph);
  explicit.model.inputs.unet_name = 'diffusion/'+flux.model;
  assert.equal(checkGraph(explicit, info).graph.model.inputs.unet_name, 'diffusion\\'+flux.model);
  explicit.model.inputs.unet_name = 'wrong/'+flux.model;
  assert.ok(checkGraph(explicit, info).missingFiles.includes('wrong/'+flux.model));
});

test('ambiguous subfolders and catalogue size mismatches never get guessed or overwritten', () => {
  const duplicate = structuredClone(info);
  duplicate.UNETLoader.input.required.unet_name[0].push('other/'+flux.model);
  const pack = {id:'flux3_klein',files:[{filename:flux.upsampler,incomplete:true,installed:false}]};
  const result = checkGraph(graph, duplicate, {pack});
  assert.match(result.errors.join(' '), /Multiple models/);
  assert.match(result.errors.join(' '), /size/);
  assert.deepEqual(result.missingFiles, [flux.upsampler]);
  assert.equal(result.graph.model.inputs.unet_name, flux.model);
});

test('reports files, missing custom nodes and out-of-date enum support separately', () => {
  const empty = structuredClone(info);
  empty.CLIPLoader.input.required.type = combo('flux2');
  empty.CLIPLoader.input.required.clip_name = combo();
  const result = checkGraph({...graph,mask:{class_type:'ZuraImageEditMask',inputs:{}}}, empty);
  assert.deepEqual(result.missingNodes, ['ZuraImageEditMask']);
  assert.deepEqual(result.missingFiles, [flux.text, flux.upsampler]);
  assert.match(result.errors.join(' '), /CLIPLoader.type/);
  assert.ok(checkGraph({}, {}).errors.length);
});

const source = {class_type:'LoadImage',inputs:{image:'fresh-upload.png'}};
const mode = ['COMFY_DYNAMICCOMBO_V3', {options:[
  {key:'off',inputs:{}},
  {key:'on',inputs:{required:{seed:['INT',{min:0}]},optional:{temperature:['FLOAT']}}},
]}];
const images = ['COMFY_AUTOGROW_V3', {template:{
  prefix:'image',min:1,max:2,input:{required:{image:['IMAGE']}},
}}];
const dynamic = {
  LoadImage:schema({image:combo('old.png')}, ['IMAGE','MASK']),
  BatchImagesNode:schema({images}, ['IMAGE']),
  TextGenerate:schema({sampling_mode:mode}, ['STRING'], {image:['IMAGE']}),
};
const fixture = {
  source,
  batch:{class_type:'BatchImagesNode',inputs:{'images.image0':['source',0]}},
  text:{class_type:'TextGenerate',inputs:{sampling_mode:'on','sampling_mode.seed':0,image:['batch',0]}},
};

test('V3 autogrow and selected dynamic combo branch only; fresh uploads accepted', () => {
  assert.deepEqual(checkGraph(fixture, dynamic).errors, []);
  const copy = structuredClone(fixture);
  delete copy.text.inputs['sampling_mode.seed'];
  assert.match(checkGraph(copy, dynamic).errors.join(' '), /sampling_mode.seed is required/);
  copy.text.inputs.sampling_mode = 'off';
  assert.deepEqual(checkGraph(copy, dynamic).errors, []);
  copy.text.inputs.sampling_mode = 'unsupported';
  assert.match(checkGraph(copy, dynamic).errors.join(' '), /does not support/);
  copy.batch.inputs = {'images.image2':['source',0]};
  const errors = checkGraph(copy, dynamic).errors.join(' ');
  assert.match(errors, /image0 is required/);
  assert.match(errors, /does not support images.image2/);
});

test('input links reject missing nodes, out-of-bounds slots, incompatible outputs and invalid values', () => {
  for (const bad of [['source',1],['source',4],['unknown',0]]) {
    const copy = structuredClone(fixture);
    copy.text.inputs.image = bad;
    assert.match(checkGraph(copy, dynamic).errors.join(' '), /input link/);
  }
  const copy = structuredClone(fixture);
  copy.text.inputs['sampling_mode.seed'] = -1;
  assert.match(checkGraph(copy, dynamic).errors.join(' '), /range/);
});

test('Gemini uses its own browser node and retains the original as Image 1, never an API fallback', () => {
  const browser = gen('geminiedit', 8);
  assert.equal(browser.browser_image.class_type,'ZuraGeminiImage');
  assert.deepEqual(browser.browser_image.inputs.reference_1,['reference_1',0]);
  assert.deepEqual(browser.browser_image.inputs.reference_8,['reference_8',0]);
  assert.equal(browser.reference_1.inputs.image,'test0.png');
  assert.throws(() => gen('geminiedit',0), /image you want to edit/);
  assert.throws(() => gen('geminiedit',9), /8 reference images/);
  assert.equal(gen('gemini').browser_image.inputs.size,'Auto');
});

test('FLUX.3 preserves reference order in both upsampling and sampling, outputs at source size', () => {
  const edit = gen('flux3edit',10);
  assert.deepEqual(edit.prompt_images.inputs['images.image0'],['source_size',0]);
  assert.deepEqual(edit.references.inputs['images.image0'],['source_size',0]);
  assert.deepEqual(edit.reference_working_10.inputs.image,['reference_10',0]);
  assert.deepEqual(edit.prompt_reference_10.inputs.image,['reference_10',0]);
  assert.equal(edit.output_size.inputs.width,1280);
  assert.equal(edit.output_size.inputs.height,720);
  assert.equal(edit.sample.inputs.steps,16);
  assert.equal(edit.prompt_encoder.inputs.clip_name,flux.upsampler);
  assert.throws(() => gen('flux3edit',11), /10 reference images/);
});

// Optional integration check against a disposable, model-free local ComfyUI.
// Reads metadata only. Does not submit prompts or contact any model provider.
test('ComfyUI object_info matches all eight recipes at min/max references',
  {skip:!process.env.STUDIO_TEST_CLEAN_PORT}, async () => {
    const port = Number(process.env.STUDIO_TEST_CLEAN_PORT);
    assert.ok(Number.isInteger(port) && port > 0 && port <= 65535);
    const response = await fetch('http://127.0.0.1:'+port+'/object_info', {redirect:'error'});
    assert.ok(response.ok);
    const installed = await response.json();
    const modes = IMAGE_MODELS.filter(m => ['flux3','flux3edit','gemini','geminiedit'].includes(m.id) || m.apiModel);
    assert.equal(modes.length, 8);
    for (const model of modes) for (const count of [model.minReferences ?? 0, model.maxReferences]) {
      const checked = checkGraph(gen(model.id, count), installed);
      assert.deepEqual(checked.missingNodes, []);
      const guesses = model.type === 'flux3' ? [['UNETLoader','unet_name',flux.model],['CLIPLoader','clip_name',flux.text],['VAELoader','vae_name',flux.vae],['CLIPLoader','clip_name',flux.upsampler]] : [];
      const expected = guesses.filter(([type,key,file]) => {
        const [kind,meta] = installed[type].input.required[key];
        const choices = Array.isArray(kind) ? kind : meta?.options || [];
        return !choices.includes(file) && choices.filter(name=>name.split(/[\\/]/).at(-1)===file).length!==1;
      }).map(([, ,file])=>file);
      assert.deepEqual(checked.missingFiles, expected);
      assert.equal(checked.errors.length, expected.length, checked.errors.join('; '));
    }
  });
