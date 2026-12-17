import test from 'node:test';
import assert from 'node:assert/strict';
import {getLtxSetup as get} from '../web/studio_setup_ltx.js';

test('unverified and unavailable are distinct; never capture a different engine', () => {
  const w = {draft:{engine:'ltx'}};
  const c = {mode:'director',director:w};
  assert.equal(get(c).state,'unverified');
  w.availability={ready:false,missing:['file.safetensors','LTXDirector']};
  assert.deepEqual(get(c).missingNodes,['LTXDirector']);
  assert.equal(get(c).state,'missing');
  w.availability={ready:false,wrongOwners:[{node:'LTXDirector',loaded:'other',expected:'WhatDreamsCost'}]};
  assert.equal(get(c).state,'unverified');
  assert.match(get(c).reason,/WhatDreamsCost/);
  w.draft.engine='h3';
  assert.equal(get(c),null);
  assert.equal(get({mode:'alpha',alpha:{availability:{ready:true}}}).packId,'ltx_alpha');
});

test('never reuse stale HDR context', () => {
  const hdrTool = {$:()=>({value:'sdr'}),models:{context:{route:'hdr_native',ready:true}}};
  const c = {mode:'hdr',studio:{hdrTool}};
  assert.equal(get(c).state,'unverified');
  hdrTool.models.context={route:'hdr_sdr',ready:false,missingNodes:['LTXVLoadConditioning']};
  assert.deepEqual(get(c).missingNodes,['LTXVLoadConditioning']);
  assert.equal(get(c).packId,'hdr_sdr');
});

test('full and targeted repair, both HDR routes, helper and legacy stages', () => {
  const context = {checked:true, missingNodes:[],stage:'trim'};
  const c = {mode:'paintout',paintout:{modelDownloads:{context}},plate:{action:'remove',videoModel:()=> 'remove'}};
  for (context.mode of ['full','targeted']) {
    for (const [pipeline,suffix] of [['sdr_sdr',''],['sdr_hdr','_sdr_hdr'],['hdr_hdr','_hdr']]) {
      context.pipeline=pipeline;
      assert.equal(get(c).packId,'paintout_'+context.mode+suffix);
    }
  }
  for (context.stage of ['mask','clean']) assert.equal(get(c),null);
  context.stage='render';
  context.phase='hdr';
  assert.equal(get(c).packId,'paintout_hdr_conversion');
  c.plate.videoModel=()=> 'h3_fill';
  assert.equal(get(c),null);
});

test('Add and Replace -> Ripple unless using H3 or the image editor', async () => {
  let checks=0;
  const runner={state:{engine:'ltx'},availability:{ready:true},checkModels:async()=>++checks};
  const plate={runner,ensureRunner:()=>runner,videoModel:()=> 'ltx'};
  const c={mode:'paintout',paintout:{},plate};
  for (plate.action of ['paint','replace']) {
    const setup=get(c);
    assert.equal(setup.packId,'ltx_ripple');
    await setup.refresh();
  }
  assert.equal(checks,2);
  plate.inline=true;
  assert.equal(get(c),null);
  plate.inline=false;
  plate.videoModel=()=> 'h3';
  assert.equal(get(c),null);
});
