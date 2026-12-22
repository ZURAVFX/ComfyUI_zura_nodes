import assert from 'node:assert/strict';
import test from 'node:test';
import {confirmSwitchLight,silentSwitchLightTemplate} from '../web/studio_switchlight_graph.js';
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

test('SwitchLight uses direct source audio and loaded FPS on every output',()=>{
  const graph=JSON.parse(readFileSync(new URL('../web/assets/switchlight-passes-template.json',import.meta.url)));
  const nodes=new Map(graph.nodes.map(n=>[n.id,n]));
  const links=new Map(graph.links.map(link=>[link[0],link]));
  assert.equal(links.size,graph.links.length);
  const loader=nodes.get(11);
  assert.equal(loader.widgets_values.video,'');
  assert.deepEqual(loader.widgets_values.videopreview,{hidden:false,paused:false,params:{}});
  const outputs=graph.nodes.filter(n=>n.type==='VHS_VideoCombine');
  assert.equal(outputs.length,4);
  assert.deepEqual(outputs.filter(n=>!n.mode).map(n=>n.id),[12]);
  for(const node of graph.nodes){
    assert.doesNotMatch(node.type,/^(KayGetNode|KaySetNode|Fast Groups Bypasser)/);
    for(const [index,pin] of (node.inputs||[]).entries()){
      if(pin.link==null)continue;
      const [id,from,slot,to,input]=links.get(pin.link);
      assert.equal(to,node.id);
      assert.equal(input,index);
      assert.ok(nodes.get(from).outputs[slot].links.includes(id));
    }
  }
  for(const node of outputs){
    for(const [name,source] of [['audio',[11,2]],['frame_rate',[13,5]]]){
      const pin=node.inputs.find(i=>i.name===name);
      assert.deepEqual(links.get(pin.link).slice(1,3),source);
    }
  }
  assert.equal(graph.nodes.filter(n=>!n.mode).length,4);
});

test('Silent SwitchLight skips audio extraction while retaining the source frame clock',()=>{
  const graph=silentSwitchLightTemplate(JSON.parse(readFileSync(new URL('../web/assets/switchlight-passes-template.json',import.meta.url))));
  const links=new Map(graph.links.map(link=>[link[0],link]));
  assert.deepEqual(graph.nodes.find(n=>n.id===11).outputs[2].links,[]);
  for(const node of graph.nodes.filter(n=>n.type==='VHS_VideoCombine')){
    assert.equal(node.inputs.find(pin=>pin.name==='audio').link,null);
    assert.deepEqual(links.get(node.inputs.find(pin=>pin.name==='frame_rate').link).slice(1,3),[13,5]);
  }
});

test('SwitchLight offers inspection when active extensions are absent',async()=>{
  const previous=globalThis.confirm;
  const registry=Object.fromEntries(switchLightSetup().missingNodes.map(n=>[n,true]));
  try{
    globalThis.confirm=()=>assert.fail('all active nodes are registered');
    assert.equal(await confirmSwitchLight(null,registry),true);
    delete registry.NormalCrafterNode;
    globalThis.confirm=message=>{
      assert.match(message,/NormalCrafterWrapper/);
      assert.doesNotMatch(message,/VideoHelperSuite/);
      return false;
    };
    assert.equal(await confirmSwitchLight(null,registry),false);
    globalThis.confirm=()=>true;
    assert.equal(await confirmSwitchLight(null,{}),true);
  }finally{
    if(previous)globalThis.confirm=previous;
    else delete globalThis.confirm;
  }
});
