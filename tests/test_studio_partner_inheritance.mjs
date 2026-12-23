import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {memoryStorage} from '../web/studio_storage.js';
import {partnerSwitcher} from '../web/studio_partner_workspace.js';
import {navigateStudioMode} from '../web/studio_mode_adapters.js';

const {document,window}=parseHTML('<html><body><main><header class="gs-top"></header></main></body></html>');
Object.assign(globalThis,{document,window,localStorage:memoryStorage(),location:new URL('http://localhost:8188')});
window.HTMLElement.prototype.pause=()=>{};
// Linkedom implements the select getter only.
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{
  get(){return (this.querySelector('option[selected]')||this.options[0])?.value;},
  set(value){this.options.find(option=>option.value===value).selected=true;}
});
const probes=[],unexpected=[],failed=new Set();
const source={file:'take.mp4',width:1280,height:720,frames:120,fps:24};
const local={prompt:'Local prompt',start:.5,duration:2};
const owner={mode:'outpaint',root:document.querySelector('main'),storage:localStorage,
  studio:{host:{kind:'comfy'},config:{workflow_mode:'swap'},source,references:[{file:'face.png'}],$:id=>({value:local[id]})},
  outpaint:{source,canvasChoice:{shape:'square'},dimensions:()=>({width:1000,height:600}),$:id=>({value:local[id]})},
  panorama:{state:{source},config:()=>local,$:id=>({value:local[id]})},
  api:{apiURL:p=>p,getRequestAuthHeaders:async()=>({}),async fetchApi(path,options){
    if(path.startsWith('/object_info/'))return {ok:true,json:async()=>({})};
    if(path!=='/zura/studio/partner/probe'){unexpected.push(path);throw Error(path);}
    const {file}=JSON.parse(options.body);
    probes.push(file);
    if(failed.delete(file))throw Error('Probe interrupted');
    return {ok:true,json:async()=>({...source,file})};
  }}
};
const partner=owner.partner=partnerSwitcher(owner);
async function open(mode){
  partner.close();owner.mode=mode;partner.sync();partner.open();
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(partner.active.busy(),false);
  return partner.active;
}
let shot=await open('outpaint');
assert.equal(shot.config().ratio,'1:1');
assert.equal(shot.config().start,12);
assert.equal(shot.config().count,48);
shot.$('prompt').value='Cloud prompt';
local.duration=3;
shot=await open('outpaint');
assert.equal(shot.config().prompt,'Cloud prompt');
assert.equal(shot.config().count,72);
assert.deepEqual(probes,['take.mp4']);
owner.outpaint.canvasChoice.shape='portrait';
assert.equal((await open('outpaint')).config().ratio,'9:16');
owner.outpaint.canvasChoice.shape='custom';
assert.equal((await open('outpaint')).config().ratio,'16:9');
assert.match(shot.$('message').textContent,/closest available canvas/);
shot.$('ratio').value='3:4';
local.prompt='New Local prompt';
shot=await open('outpaint');
assert.equal(shot.config().ratio,'3:4');
assert.equal(shot.config().prompt,local.prompt);

local.duration=2;
shot=await open('panorama');
assert.equal(shot.config().duration,2);
assert.equal(shot.config().start,12);
local.duration=2.7;
shot=await open('panorama');
assert.equal(shot.config().duration,3);
assert.match(shot.$('message').textContent,/whole seconds/);
assert.equal(local.duration,2.7);
Object.assign(local,{duration:2,product_orbit:true,orbit_arc:6});
shot=await open('panorama');
assert.equal(shot.config().azimuth,-6);
assert.equal(shot.config().prompt,'','Product orbit does not send a hidden LTX prompt');
assert.match(shot.$('message').textContent,/one frame/);
shot.$('azimuth').value=15;
local.duration=3;
shot=await open('panorama');
assert.equal(shot.config().azimuth,15,'Changing only trim keeps the edited Cloud target');
local.orbit_arc=-4;
shot=await open('panorama');
assert.equal(shot.config().azimuth,4);
delete local.product_orbit;
delete local.orbit_arc;
owner.panorama.state.source={...source,file:'new.mp4'};
failed.add('new.mp4');
shot=await open('panorama');
assert.equal(shot.source,null);
assert.match(shot.$('message').textContent,/Probe interrupted/);
shot.$('prompt').value='Keep this on retry';
shot=await open('panorama');
assert.equal(shot.source.file,'new.mp4');
assert.equal(shot.config().prompt,'Keep this on retry');
assert.deepEqual(probes.slice(-2),['new.mp4','new.mp4']);

failed.add('face.png');
shot=await open('video');
assert.equal(shot.refs.length,0);
shot=await open('video');
assert.deepEqual(probes.slice(-3),['take.mp4','face.png','face.png']);
assert.equal(shot.refs[0].file,'face.png');
assert.deepEqual([...shot.$('engine').options].map(o=>[o.value,o.textContent]),
  [['recast','MiniMax H3 Recast'],['magi2','MAGI-2']]);
for(const engine of ['magi2','recast']){
  shot.$('engine').value=engine;
  shot.$('engine').onchange();
  assert.equal(shot.config().swapEngine,engine);
  assert.equal(shot.$('prompt').hidden,false);
  assert.equal(shot.config().prompt,local.prompt);
  assert.equal(shot.$('size').parentElement.hidden,engine==='magi2');
}
shot.refs=[{file:'alternate.png'}];
local.prompt='New direction';
assert.equal((await open('video')).refs[0].file,'alternate.png');
assert.equal(owner.studio.references[0].file,'face.png');
// A change to a Local mask must never pair it with a different video selected in Cloud.
owner.watermark={state:{source:'original.mp4',mask:'stencil.mp4',startFrame:3,frameCount:17}};
shot=await open('watermark');
assert.equal(shot.refs[0].file,'stencil.mp4');
shot.upload=async()=>({...source,file:'replacement.mp4'});
shot.source.sha256='a'.repeat(64);
shot.resultSelection=shot.selectionKey();
shot.result={filename:'prior.mov',type:'output'};
shot.render();
assert.equal(shot.$('download').textContent,'Save master');
await shot.import([{}],true);
assert.equal(shot.$('download').textContent,'Save previous master');
assert.equal(shot.$('view').textContent,'View previous result');
assert.deepEqual(shot.refs,[]);
owner.watermark.state.mask='revised.mp4';
const prior=probes.length;
shot=await open('watermark');
assert.equal(shot.source.file,'replacement.mp4');
assert.deepEqual(shot.refs,[]);
assert.equal(probes.length,prior);
owner.watermark.state={source:'second.mp4',mask:'second-mask.mp4',startFrame:0,frameCount:23};
shot=await open('watermark');
assert.equal(shot.source.file,'second.mp4');
assert.equal(shot.refs[0].file,'second-mask.mp4');
shot=await open('video');
shot.retryRefs=true;
shot.upload=async()=>({...source,file:'different.mp4'});
await shot.import([{}],true);
assert.equal(shot.retryRefs,false);
shot.$('prompt').value='Independent casting';
local.prompt='Original casting';
owner.studio.references=[{file:'old-cast.png'}];
shot=await open('video');
assert.equal(shot.config().prompt,'Independent casting');
assert.equal(shot.refs[0].file,'alternate.png');
assert.equal(probes.includes('old-cast.png'),false);
assert.deepEqual(unexpected,[]);
const opened=[];
await navigateStudioMode({partner,show:id=>opened.push(id)},'switchlight');
await navigateStudioMode({partner:null,show:id=>opened.push(id)},'switchlight');
assert.deepEqual(opened,['switchlight']);
console.log('Partner canvas, camera duration, draft preservation, probe retries, model labels and SwitchLight navigation passed.');
