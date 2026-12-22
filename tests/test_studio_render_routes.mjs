import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {VIDEO_WORKFLOWS} from '../web/studio_composer.js';
import {IMAGE_MODELS} from '../web/image_recipes.js';
import {
  STUDIO_RENDER_ROUTES as routes, observedPartnerNodes, studioRenderRoute as describe, studioRouteId as id,
} from '../web/studio_render_routes.js';

const variants=[
  'viewport:h3','viewport:ltx','director:h3','director:ltx','relight:wan21','relight:h3','relight:ltx',
  'plate:ltx_full','plate:ltx_masked','plate:add','plate:replace','switchlight:graph_import','audio:gabox_fv4',
];
const catalogue=Object.keys(routes).sort();
const studio={host:{kind:'comfy'},config:{workflow_mode:'motion',engine:'h3'}};
const owner={mode:'video',studio};

test('Setup follows the paid stage across shared, partner and private edits',()=>{
  for(const mode of ['alpha','passes','upscale','interpolation','references','paint_vfx','switchlight','audio']){
    const page={creditMode:true,sharedMode:true,cloud:true};
    const c={studio,mode,[mode==='references'?'referencesVideo':mode]:page};
    assert.equal(describe(c).label,['alpha','passes','upscale','audio'].includes(mode)?'Comfy Credits':'Shared Cloud');
  }
  const plate={action:'paint',partnerActive:()=> 'aleph2'},c={studio,mode:'paintout',plate};
  assert.equal(describe(c).label,'Comfy Credits');
  plate.partnerActive=()=>null;plate.privateActive=()=>true;
  assert.equal(describe(c).label,'Private worker');
  plate.privateActive=()=>false;plate.sharedActive=()=>true;
  assert.equal(describe(c).label,'Shared Cloud');
  assert.equal(describe({mode:'ripple',studio,ripple:{intent:'relight',state:{engine:'h3'},hostedRelight:()=>true}}).label,'Comfy Credits');
  assert.equal(describe({mode:'passes',studio,passes:{creditMode:true,sharedPass:'normals'}}).label,'Shared Cloud');
});

test('the Studio catalogues have an explicit route for each release ID',()=>{
  assert.deepEqual(catalogue,[
    ...IMAGE_MODELS.map(m=>'image:'+m.id),...VIDEO_WORKFLOWS.map(([mode])=>'video:'+mode),...variants,
  ].sort());
  assert.equal(catalogue.length,55);
  for(const r of Object.values(routes)){
    assert.ok(Object.isFrozen(r)&&Object.isFrozen(r.nodes)&&r.detail.length>10);
    assert.ok(['local','selection','browser','direct','graph'].includes(r.route));
    assert.ok(['blocked','candidate','selection','native','router','shared'].includes(r.credits));
    assert.ok(['blocked','candidate','selection','adapter'].includes(r.deployment));
    if(r.nodes.length)assert.ok(['native','candidate'].includes(r.credits));
    if(['direct','browser','graph'].includes(r.route))
      assert.deepEqual([r.credits,r.deployment],['blocked','blocked']);
  }
  for(const [mode] of VIDEO_WORKFLOWS)
    assert.equal(id({mode}), 'video:'+mode);
  for(const key of [undefined,'home','unknown','constructor','toString'])
    assert.equal(describe({mode:key}),null);
  assert.equal(describe(null),null);
});

test('image routes distinguish OpenAI API, browser sign-in and local variants',()=>{
  for(const {id:model,provider} of IMAGE_MODELS){
    const result=describe({mode:'image',$:()=>({value:model}),studio});
    assert.equal(result.id,'image:'+model);
    assert.equal(result.label,provider==='openai'?'OpenAI API':provider?'Browser sign-in':'Local');
  }
  assert.equal(describe({mode:'image',$:()=>({value:'invalid'})}),null);
});

test('the selected Director route cannot inherit Viewport, AE or stale deployment readiness',()=>{
  for(const engine of ['h3','ltx']){
    const director={draft:{engine}}, c={mode:'director',director,studio};
    assert.deepEqual([id(c),describe(c).label],['director:'+engine,'Local']);
    director.creditMode=true;assert.equal(describe(c).label,'Comfy Credits');
    director.deploymentMode=true;assert.equal(describe(c).label,'Checking deployment');
    director.deploymentStatus={configured:false};assert.equal(describe(c).label,'Deployment required');
    director.deploymentStatus={configured:true};assert.equal(describe(c).label,'Cloud deployment');
    assert.equal(describe({...c,studio:{...studio,aeSession:{}}}).label,'Deployment unavailable');
    director.sharedMode=true;
    assert.equal(describe(c).label,'Shared timeline');
    director.deploymentStatus={configured:false};assert.equal(describe(c).label,'Check cloud setup');
    director.deploymentStatus=null;assert.equal(describe(c).label,'Checking shared Cloud');
    assert.equal(describe({...c,studio:{...studio,aeSession:{}}}).label,'Cloud unavailable');
    director.creditMode=false;director.deploymentMode=false;
    assert.equal(describe(c).label,'Local');
  }
  const director={draft:{engine:'unknown'},creditMode:true,deploymentMode:true};
  assert.equal(describe({mode:'director',studio,director}).label,'Workflow');
});

test('viewport, relight, legacy camera and replacement modes follow the selected engine',()=>{
  const c={...owner,studio:{...studio,config:{workflow_mode:'viewport',engine:'local'},cloudViewport:()=>true}};
  assert.equal(id(c),'viewport:ltx');assert.equal(describe(c).label,'Local');
  c.studio.layoutCloud=()=>true;
  assert.equal(describe(c).label,'Comfy Credits');
  c.studio.config.engine='h3';assert.equal(id(c),'viewport:h3');assert.equal(describe(c).label,'Comfy Credits');
  c.studio.aeSession={};assert.equal(describe(c).label,'Credits unavailable');
  delete c.studio.aeSession;
  c.studio.config={workflow_mode:'relight',relight_engine:'wan21'};
  assert.equal(id(c),'relight:wan21');
  for(const engine of ['h3','ltx'])
    assert.equal(id({...c,mode:'ripple',ripple:{intent:'relight',state:{engine}}}),'relight:'+engine);
  assert.equal(id({...c,mode:'panorama'}),'video:camera');
  assert.equal(id({...c,mode:'switch_x',switchX:{environment:true}}),'video:environment_swap');
  assert.equal(id({...c,mode:'audio'}),'audio:gabox_fv4');
  assert.equal(id(owner),'video:swap');
  c.studio.config={workflow_mode:'swap',engine:'seedance'};
  assert.match(describe(c).label,/Seedance/);
  assert.equal(describe({...c,mode:'switchlight'}).label,'Graph only');
  c.studio.config={workflow_mode:'motion',engine:'h3',opening_model:'openai_flareedit'};
  c.studio.composerStage=()=>'image';assert.match(describe(c).label,/OpenAI API/);
  c.studio.config.opening_model='gemini';assert.match(describe(c).label,/Browser sign-in/);
  c.studio.composerStage=()=>'video';assert.equal(describe(c).label,'Local');
});

test('Add, Replace and clean plate variants never recast a restored legacy Remove project',()=>{
  const state={mode:'targeted'}, plate={action:'paint',primary:{state}}, c={mode:'paintout',plate,studio};
  assert.equal(id(c),'plate:add');
  plate.action='replace';assert.equal(id(c),'plate:replace');
  plate.action='remove';assert.equal(id(c),'plate:ltx_masked');
  state.mode='full';state.plateRemoveScope='full';assert.equal(id(c),'plate:ltx_full');
  state.plateRemoveEngine='h3_fill';assert.equal(id(c),'video:plate');assert.match(describe(c).detail,/saved H3/);
  assert.equal(state.plateRemoveEngine,'h3_fill');
});

test('similar node labels, wrong owners, local nodes and wrong outputs cannot advertise a cloud route',()=>{
  const key='LtxApiVideoAlphaGen', valid={api_node:true,python_module:'comfy_api_nodes.nodes_ltxv',output:['VIDEO'],input:{required:{video:['VIDEO']}}};
  for(const change of [{api_node:false},{python_module:'custom_nodes.LtxApiVideoAlphaGen'},{output:['IMAGE']},{input:null}])
    assert.deepEqual(observedPartnerNodes('video:alpha',{[key]:{...valid,...change}}),[]);
  assert.deepEqual(observedPartnerNodes('video:alpha',{[key]:valid}),[key]);
  assert.equal(routes['video:alpha'].credits,'native');
  assert.equal(describe({mode:'alpha',modelInfo:{[key]:valid}}).label,'Local');
  assert.deepEqual(observedPartnerNodes('__proto__',{[key]:valid}),[]);
});

// Explicit, read-only integration checks only. CI never needs a live account.
if(process.env.STUDIO_ROUTE_MATRIX)test('the external release matrix matches every route',async()=>{
  const {rows}=JSON.parse(await readFile(process.env.STUDIO_ROUTE_MATRIX,'utf8'));
  assert.deepEqual(catalogue,Object.keys(rows).sort());
});
if(process.env.STUDIO_ROUTE_CHECK_PORT)test('the specified review host registers the documented partner schemas',async()=>{
  const port=process.env.STUDIO_ROUTE_CHECK_PORT;
  assert.match(port,/^\d{1,5}$/);
  const res=await fetch('http://127.0.0.1:'+port+'/object_info',{redirect:'error',signal:AbortSignal.timeout(15000)});
  assert.ok(res.ok);
  const info=await res.json();
  for(const r of Object.values(routes))assert.deepEqual(observedPartnerNodes(r.id,info),r.nodes,r.id);
});

test('First and last frame reports hosted support only on selected H3 and LTX',()=>{
  const frames={creditMode:false,recipe:()=>({id:'h3'})};
  const c={studio,mode:'frames',frames};
  assert.equal(routes['video:frames'].credits,'native');
  assert.equal(describe(c).label,'Local');
  frames.creditMode=true;
  assert.match(describe(c).detail,/MiniMax H3/);
  frames.recipe=()=>({id:'ltx'});
  assert.equal(describe(c).label,'Comfy Credits');
  assert.match(describe(c).detail,/LTX 2.5/);
  assert.equal(describe({...c,studio:{...studio,aeSession:{}}}).label,'Credits unavailable');
  frames.recipe=()=>({id:'wan'});
  assert.equal(describe(c).label,'Credits unavailable');
});
