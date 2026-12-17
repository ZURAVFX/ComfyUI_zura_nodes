import assert from 'node:assert/strict';
import test from 'node:test';
import {readFileSync} from 'node:fs';
import {getFinishSetup,switchLightSetup} from '../web/studio_setup_finish.js';
const studio={config:{workflow_mode:'relight',relight_engine:'wan21'},host:{kind:'comfy'}};
test('Wan only, no H3/LTX or stale selection',()=>{
  assert.equal(getFinishSetup({studio,mode:'video'}).packId,'wan21_relight');
  assert.equal(getFinishSetup({studio,mode:'ripple'}),null);
  assert.equal(getFinishSetup({studio,mode:'image'}),null);
  assert.equal(getFinishSetup({studio:{...studio,config:{...studio.config,relight_engine:'h3'}},mode:'video'}),null);
});
test('Stems only in standalone Comfy',()=>{
  assert.equal(getFinishSetup({studio,mode:'audio'}).packId,'audio_stems');
  assert.equal(getFinishSetup({studio:{...studio,aeSession:{}},mode:'audio'}),null);
});
test('SwitchLight cannot be made executable by advertising blocked classes',()=>{
  const graph=JSON.parse(readFileSync(new URL('../web/assets/switchlight-passes-template.json',import.meta.url)));
  const active=new Set(graph.nodes.filter(n=>!n.mode).map(n=>n.type));
  const empty=switchLightSetup();
  assert.deepEqual(new Set([...empty.missingNodes,...empty.missingFrontend]),active);
  const all=Object.fromEntries(graph.nodes.map(n=>[n.type,true]));
  const plan=switchLightSetup(all,all);
  assert.equal(plan.install,null); assert.equal(plan.canRun,false);
  for(const id of plan.disabled.flatMap(b=>b.nodes)){
    assert.ok(all[id]); assert.ok(!active.has(id));
  }
});
