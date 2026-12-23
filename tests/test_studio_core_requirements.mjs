import assert from 'node:assert/strict';
import test from 'node:test';
import {coreVideoRequirements, groupedSetup, packageView, safeSetupError, requiredPackages}
  from '../web/studio_core_requirements.js';

test('known mode selects the intended backend and only applicable packages',()=>{
  const get=mode=>requiredPackages(mode).choices.map(x=>x.id);
  assert.deepEqual(get('flux3'),['flux3_klein']);
  assert.deepEqual(get('director'),['h3_first_last','h3_reference_core']);
  assert.deepEqual(get('remove'),['targeted','mask','clean','full']);
  assert.deepEqual(get('paint'),['ltx_ripple','h3_plate_fill']);
  assert.deepEqual(get('replace'),['ltx_ripple','h3_plate_fill','h3_ripple']);
  assert.equal(requiredPackages('remove').endpoint,'/zura/paintout/model-downloads');
  assert.equal(requiredPackages('gemini').endpoint,null);
});

test('requires exact missing bytes, never queues a mismatched file',()=>{
  const models=[{id:'flux3_klein',files:[
    {filename:'found.safetensors',installed:true,size_bytes:4000000000},
    {filename:'need.safetensors',installed:false,size_bytes:2000000000},
    {filename:'wrong.safetensors',installed:false,incomplete:true,size_bytes:3000000000},
  ]}];
  const view=packageView('flux3',{models},'flux3_klein');
  assert.equal(view.pendingBytes,2e9);
  assert.equal(view.wrong.length,1);
  assert.equal(view.downloadable,false);
  models[0].files.pop();
  assert.equal(packageView('flux3',{models}).downloadable,true);
  assert.equal(packageView('flux3',{models:[]}).downloadable,false);
});

test('exact public VAE is not treated like inherited package gating; no general bypass',()=>{
  const file={filename:'flux2-vae.safetensors',gated:true,repo:'Comfy-Org/flux2-klein-9B',
    revision:'1138ce884c8e977cdacacbe779784fec4426bb3f',remote_path:'split_files/vae/flux2-vae.safetensors',size_bytes:336211292};
  const models=[{id:'flux3_klein',files:[file,{...file,repo:'Another/Repo'}]}];
  const view=packageView('flux3',{models});
  assert.equal(view.files[0].gated,false);
  assert.equal(view.files[1].gated,true);
  assert.equal(file.gated,true);
});

test('typed required packs use existing schema probes; unknown helpers do not get made-up links',()=>{
  const remove=coreVideoRequirements('remove',{},'targeted');
  assert.ok(remove.missingNodes.includes('BlockifyMask'));
  assert.ok(remove.missingFiles.some(x=>x.toLowerCase().includes('remova')));
  const masks=coreVideoRequirements('remove',{},'mask');
  assert.deepEqual(masks.missingNodes,['SAM3_Detect','SAM3_VideoTrack','SAM3_TrackToMask']);
  const director=coreVideoRequirements('director',{},'h3_reference_core');
  assert.ok(director.missingNodes.includes('MiniMaxH3DirectorCS'));
  assert.ok(director.missingFiles.some(x=>x.includes('ref2va_pruned')));
  assert.ok(director.missingFiles.some(x=>x.includes('turbo_8step')));
  assert.ok(!coreVideoRequirements('director',{},'h3_reference_core_full').missingFiles.some(x=>x.includes('turbo_8step')));
  assert.ok(groupedSetup(['BlockifyMask','Unknown helper']).unknown.includes('Unknown helper'));
  assert.ok(groupedSetup(['Current ComfyUI-LTXVideo guide nodes']).packs.some(p=>p.name==='ComfyUI-LTXVideo'));
  assert.equal(safeSetupError('Failed: hf_abc and Bearer abc123.'),'Failed: [token hidden] and Bearer [hidden]');
});

const port=process.env.STUDIO_TEST_CLEAN_PORT;
test('empty Comfy install publishes the default and optional model files for all Core modes',{skip:!port},async()=>{
  assert.match(port,/^\d+$/);
  const base='http://127.0.0.1:'+port+'/api';
  const read=async path=>{const response=await fetch(base+path);assert.ok(response.ok);return response.json();};
  const [info,studio,paint]=await Promise.all(['/object_info','/zura/studio/model-downloads','/zura/paintout/model-downloads'].map(read));
  for(const mode of ['flux3','director','remove','paint','replace']) {
    const {endpoint,choices}=requiredPackages(mode);
    for(const choice of choices){
      const setup=packageView(mode,endpoint.includes('/paintout/')?paint:studio,choice.id);
      assert.equal(setup.choice.id,choice.id);
      assert.ok(setup.files.length>0);
      assert.ok(setup.files.every(f=>f.size_bytes>0));
      if(mode!=='flux3')assert.ok(Array.isArray(coreVideoRequirements(mode,info,choice.id).missingNodes));
    }
  }
});
