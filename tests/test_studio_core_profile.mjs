import assert from 'node:assert/strict';
import test from 'node:test';
import {coreModes, coreStorage} from '../web/studio_core_profile.js';
import {buildCoreImage, handoffGraph, numericGraph, submitOnce, receiptKey} from '../web/studio_recovery_plan.js';
import {groupMissingNodes} from '../web/studio_node_setup.js';
import {memoryStorage} from '../web/studio_storage.js';
import {checkGraph} from '../web/studio_core_setup.js';

const source = {file:'zura-first-red.png',width:128,height:96};
const mask = {...source, file:'zura-centre-mask.png', source:source.file};
const input = {id:'openai_flare', prompt:'Blue centre', source, mask};
const baseline = buildCoreImage(input);

test('Core is opt-in with four image entries and four video tasks; leaves all old settings alone', () => {
  assert.deepEqual(coreModes.map(m=>m.id), ['flux3','openai_flare','openai_sunburst','gemini','director','paint','remove','replace','viewport_h3','switchlight','relight_wan21']);
  const store = memoryStorage(), pilot = coreStorage(store);
  store.setItem('zura-plate-action-v1', 'paint');
  assert.equal(pilot.getItem('zura-plate-action-v1'), null);
  pilot.setItem('zura-plate-action-v1', 'remove');
  assert.equal(store.getItem('zura-plate-action-v1'), 'paint');
  assert.throws(()=>buildCoreImage({...input,id:'chatgpt'}));
  assert.throws(()=>buildCoreImage({...input,id:'removed'}));
});

test('each image mode keeps the original raster and composites through the exact brush', () => {
  for (const {id} of coreModes.filter(m=>m.kind==='image')) {
    const graph = buildCoreImage({...input,id});
    assert.deepEqual(graph.save.inputs.images,['composite',0]);
    assert.deepEqual(graph.composite.inputs.destination,['reference_1',0]);
    assert.deepEqual(graph.composite.inputs.mask,['selection',1]);
    assert.equal(graph.selection.inputs.feather_pixels,0);
    const output = graph[graph.composite.inputs.source[0]].inputs;
    assert.deepEqual([output.width,output.height],[128,96]);
    if (id.startsWith('openai')) {
      assert.equal(graph.browser_image.inputs.task,'Edit');
      assert.deepEqual(graph.browser_image.inputs.edit_mask,['selection',0]);
      assert.equal(graph.browser_image.inputs.guidance,'Edit mask');
      assert.equal(graph.browser_image.inputs.studio_api,true);
    } else assert.equal(graph.browser_image?.inputs.edit_mask, undefined);
    assert.ok(!Object.values(graph).some(node=>node.class_type.startsWith('SmartImage')));
    assert.ok(!buildCoreImage({...input,id,mask:null}).composite);
  }
  for (const bad of [{source:null},{mask:{...mask,source:'stale.png'}},{mask:{...mask,width:64}}])
    assert.throws(()=>buildCoreImage({...input,...bad}), /new mask/);
});

test('graph inspector remaps IDs and preserves ports, does not mutate draft or queue', async () => {
  const fixed = numericGraph(baseline);
  assert.deepEqual(Object.keys(fixed),['1','2','3','4','5','6','7','8']);
  assert.equal(fixed['2'].class_type,'JoinImageWithAlpha');
  assert.equal(fixed['8'].class_type,'SaveImage');
  const output = Object.values(fixed).find(n=>n.class_type==='ImageCompositeMasked');
  assert.equal(fixed[output.inputs.mask[0]].class_type,'ZuraImageEditMask');
  assert.equal(output.inputs.mask[1],1);
  assert.deepEqual(baseline.composite.inputs.mask,['selection',1]);
  assert.throws(()=>numericGraph({cycle:{inputs:{source:['cycle',0]}}}),/circular/);
  let state = {nodes:[],groups:[],links:[]}, calls = 0, restored = 0;
  const app = {rootGraph:{serialize:()=>state}, loadGraphData:previous=>{state=previous;restored++;},
    loadApiJson(graph, filename) {
      calls++;
      assert.match(filename,/\.json$/);
      state = {nodes:Object.entries(graph).map(([id,n])=>({id:Number(id),type:n.class_type})),
        links:Object.values(graph).flatMap(node=>Object.values(node.inputs).filter(Array.isArray))};
    }};
  await handoffGraph(app, baseline,'Draft');
  await assert.rejects(handoffGraph(app,baseline,'Unsafe'),/blank/);
  assert.equal(calls,1);
  state.nodes = []; state.links = [];
  app.loadApiJson = () => {state.nodes.push({id:1,type:'Unknown'});};
  await assert.rejects(handoffGraph(app,baseline,'Partial'),/restored/);
  assert.equal(restored,1);
  assert.equal(state.nodes.length,0);
  await assert.rejects(handoffGraph({...app,configuringGraph:true},baseline,'Early'),/loading/);
});

test('map missing video and provider nodes to the real owner rather than speculative downloads', () => {
  const names = ['GetImagesFromBatchIndexed','VHS_LoadVideoFFmpeg','TrimAudioDuration','ZuraOpenAIImage'];
  const {packs,unknown} = groupMissingNodes(names);
  assert.deepEqual(unknown,[]);
  assert.deepEqual(names.map(name=>packs.find(p=>p.missing.includes(name)).name),
    ['ComfyUI-KJNodes','ComfyUI-VideoHelperSuite','ComfyUI','Zura Nodes']);
});

test('lost replies are not retried; only definite rejection unlocks immediate retry', async () => {
  const storage = memoryStorage();
  let count=0;
  const req = {api:{fetchApi:async()=>{count++;throw Error('timeout');}},storage,graph:baseline,requestId:'request-1'};
  await assert.rejects(submitOnce(req),/timeout/);
  assert.deepEqual(JSON.parse(storage.getItem(receiptKey)),{requestId:'request-1'});
  await assert.rejects(submitOnce(req),/previous run/);
  assert.equal(count,1);
  storage.removeItem(receiptKey);
  req.api.fetchApi = async()=>({status:400,ok:false,json:async()=>({error:{message:'Missing input'}})});
  await assert.rejects(submitOnce(req),/Missing input/);
  assert.equal(storage.getItem(receiptKey),null);
  req.api.fetchApi = async(path,options)=>{
    assert.equal(path,'/prompt');
    assert.deepEqual(JSON.parse(options.body).prompt,baseline);
    return {ok:true,json:async()=>({prompt_id:'42'})};
  };
  assert.equal(await submitOnce(req),'42');
  assert.deepEqual(JSON.parse(storage.getItem(receiptKey)),{requestId:'request-1',id:'42'});
});

const port = process.env.STUDIO_TEST_CLEAN_PORT;
test('isolated Comfy schemas accept Core source and mask recipes without optional crop plugins', {skip:!port}, async()=>{
  assert.match(port,/^\d+$/);
  const info=await (await fetch('http://127.0.0.1:' + port + '/object_info')).json();
  for (const {id} of coreModes.filter(m=>m.kind==='image')) {
    const setup = checkGraph(buildCoreImage({...input,id}),info);
    assert.deepEqual(setup.missingNodes,[]);
    assert.deepEqual(setup.errors.filter(e=>!e.startsWith('Model not ready:')),[]);
  }
});

test('large camera stills keep source dimensions with a bounded working raster',()=>{
  const large = {...source,width:4032,height:3024};
  for (const id of ['gemini','flux3','openai_flare','openai_sunburst']) {
    const graph = buildCoreImage({id,source:large,prompt:'Shift highlights'});
    const output = graph[graph.save.inputs.images[0]].inputs;
    assert.deepEqual([output.width,output.height],[4032,3024]);
    if (id === 'flux3') {
      const {width,height} = graph.source_size.inputs;
      assert.ok(width*height < 1_100_000);
    }
  }
});

test('blend edge is opt-in, expressed in source pixels and routed only to the inward composite', () => {
  for (const {id} of coreModes.filter(m=>m.kind==='image')) {
    for (const amount of [0, 12, 64]) {
      const graph = buildCoreImage({...input, id, feather:amount});
      assert.equal(graph.selection.inputs.feather_pixels, amount);
      assert.deepEqual(graph.composite.inputs.mask, ['selection',1]);
      assert.deepEqual(graph.composite.inputs.destination, ['reference_1',0]);
      if (id.startsWith('openai')) assert.deepEqual(graph.browser_image.inputs.edit_mask,['selection',0]);
    }
  }
  for (const invalid of [-1, 65, 0.5, '12']) assert.throws(() => buildCoreImage({...input, feather:invalid}), /0 to 64/);
  assert.equal(buildCoreImage(input).selection.inputs.feather_pixels,0);
  assert.equal(buildCoreImage({...input, mask:null, feather:12}).selection,undefined);
});
