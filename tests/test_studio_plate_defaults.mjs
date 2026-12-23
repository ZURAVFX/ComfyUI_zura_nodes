import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {PaintoutWorkspace} from '../web/paintout_studio/studio_paintout.js';
import {PlateWorkspace} from '../web/studio_plate.js';
import {memoryStorage} from '../web/studio_storage.js';

const {document,window}=parseHTML('<html><head></head><body><main id="genj-studio" data-workspace="paintout"><div class="gs-workspace"></div></main></body></html>');
window.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,top:0,width:960,height:540});
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,
  get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},
  set(value){for(const option of this.querySelectorAll('option'))option.toggleAttribute('selected',option.value===String(value));}});
for(const method of ['pause','load'])window.HTMLElement.prototype[method]=()=>{};
window.HTMLCanvasElement.prototype.getContext=()=>new Proxy({},{get:()=>()=>{}});
Object.assign(globalThis,{document,window,Event:window.Event,innerWidth:1396,innerHeight:1046,
  location:new URL('http://127.0.0.1:8188/'),ResizeObserver:class{observe(){}disconnect(){}}});

function open(storage=memoryStorage()){
  globalThis.localStorage=storage;
  const owner={root:document.querySelector('main'),studio:{host:{kind:'comfy'},close(){}},app:{},
    storage,mode:'paintout',videoComposer:{syncWorkflow(){}},rippleImage:{request:null,importing:false},
    items:[],selectedImage:-1,references:[],models:[],show(mode){this.mode=mode;},
    api:{apiURL:path=>path,addEventListener(){},removeEventListener(){},fetchApi:async()=>({ok:true,json:async()=>({})})},
    fetch:async()=>({}),$(){return {value:'',disabled:false};}};
  const w=owner.paintout=new PaintoutWorkspace(owner,{paintoutOnly:true});
  w.modelInfo={};
  w.editor.persist=async()=>{};
  const p=owner.plate=new PlateWorkspace(owner);
  const runner={owner,api:owner.api,state:{},modelDownloads:{},checkModels(){},busy:()=>false,message(){},setAvailability(){},render:()=>w.render()};
  p.ensureRunner=()=>p.runner=runner;
  p.attach(w);
  return {p,w,runner,close(){w.close();w.page.remove();}};
}

const storage=memoryStorage();
{
  const {p,w,runner,close}=open(storage);
  try{
    assert.equal(p.videoModel(),'remove');
    await p.select('remove');
    assert.equal(JSON.parse(storage.getItem(w.storageKey)).draft.plateEngine,undefined);
    await p.select('replace');
    assert.equal(p.videoModel(),'h3');
    assert.equal(p.surface.$('model').value,'h3');
    assert.equal(p.engine.querySelector('select').value,'h3');
    assert.equal(runner.state.engine,'h3');
    assert.equal(p.imageWorkspace().state.engine,'h3');
    assert.equal(p.h3Masked(),false);
    assert.equal(p.firstFrameOnly(),false);
    assert.equal(p.config().plateH3Fill,undefined);
    assert.equal(p.surface.h3Quality.hidden,false);
    const slider=p.surface.h3Quality.querySelector('input');
    slider.value='16';slider.dispatchEvent(new window.Event('change'));
    assert.equal(p.config().steps,40);
    assert.equal(JSON.parse(storage.getItem(w.storageKey)).draft.plateH3Steps,40);
    await p.select('paint');
    assert.equal(p.videoModel(),'ltx');
    assert.equal(p.firstFrameOnly(),true);
    await p.select('replace');
    assert.equal(p.videoModel(),'h3');
    const anchors=[{frame:0,file:'opening.png'},{frame:12,file:'later.png'}];
    w.state.anchors=anchors;
    assert.deepEqual(p.config().anchors.map(a=>a.frame),[0,12]);
    const panel=w.sharedPlate;
    assert.ok([...panel.menu.options].some(x=>x.value==='ltx_shot'));
    assert.ok([...panel.menu.options].some(x=>x.value==='shared'));
    panel.cloud.click();
    panel.menu.value='ltx_shot';
    panel.menu.onchange();
    assert.equal(p.config().platePartner,'ltx_shot');
    assert.equal(p.config().steps,undefined);
    assert.equal(p.surface.h3Quality.hidden,true);
    assert.equal(p.config().anchors.length,2);
    panel.local.click();
    assert.equal(p.videoModel(),'h3');
    panel.cloud.click();
    panel.menu.value='shared';
    panel.menu.onchange();
    assert.equal(p.sharedActive(),true);
    assert.equal(p.config().steps,undefined);
    assert.equal(p.config().engine,'ltx');
    assert.deepEqual(p.config().anchors.map(a=>a.frame),[0]);
    panel.local.click();
    assert.equal(p.config().engine,'h3');
    assert.equal(p.config().steps,40);
    assert.equal(runner.state.engine,'h3');
    assert.equal(w.state.anchors,anchors);
    assert.equal(w.state.plateEngine,undefined);
    await p.chooseVideoModel('ltx');
    assert.equal(w.state.plateEngine,'ltx');
    await p.select('remove');
    await p.select('replace');
    assert.equal(p.videoModel(),'ltx');
    assert.equal(p.surface.$('model').value,'ltx');
  }finally{close();}
}
{
  const {p,close}=open(storage);
  try{
    assert.equal(p.action,'replace');
    assert.equal(p.videoModel(),'ltx','An explicit LTX choice survives reloading a draft');
    await p.chooseVideoModel('h3_fill');
    assert.equal(p.config().steps,40);
    assert.equal(p.videoPackage(),'h3_plate_fill_full');
    await p.select('paint');
    assert.equal(p.config().steps,40);
    assert.equal(p.surface.h3Quality.hidden,false);
    p.selectPrivate(true);
    assert.equal(p.config().steps,undefined);
    assert.equal(p.surface.h3Quality.hidden,true);
    p.selectPrivate(false);
    assert.equal(p.config().steps,40);
  }finally{close();}
}
for(const engine of [undefined,'ltx','h3','h3_fill','obsolete']){
  const saved=memoryStorage();
  saved.setItem('zura-paintout-workspace-v1',JSON.stringify({draft:{plateAction:'replace',plateEngine:engine}}));
  const {p,w,close}=open(saved);
  try{
    const expected=['ltx','h3','h3_fill'].includes(engine)?engine:'h3';
    assert.equal(p.videoModel(),expected);
    assert.equal(p.surface.$('model').value,expected);
    assert.equal(p.h3Masked(),expected==='h3_fill');
    await p.select('remove');
    assert.equal(p.videoModel(),'remove');
    await p.select('replace');
    assert.equal(p.videoModel(),expected);
    if(expected==='h3_fill')assert.equal(w.state.plateEngine,'h3_fill');
  }finally{close();}
}
{
  const {p,w,close}=open();
  try{
    await p.select('replace');
    const area=p.surface.$('replace-area');
    assert.equal(area.parentElement.hidden,true);
    const info={path:'bottle.mp4',kind:'video',width:640,height:416,fps:24,frames:48};
    w.editor.frameChanged=async()=>{};w.editor.ensureProject=async()=>{};
    w.sourceInfo={...info,frames:120};
    Object.assign(w.state,{source:info.path,clipTrimConfirmed:true,frameCount:48,maskProject:'remove-track',maskRevision:3,
      maskCoverage:Array.from({length:48},(_,i)=>i),anchors:[{id:'first',frame:0,file:'first.png'}]});
    w.editor.stage='clean';w.render();
    assert.equal(area.parentElement.hidden,false);
    assert.equal(area.value,'full');
    assert.equal(p.config().maskProject,undefined,'A Remove mask is never applied implicitly');
    await p.chooseReplaceMatte('project');
    assert.equal(p.config().maskProject,'remove-track');
    assert.equal(p.config().maskRevision,3);
    w.pick=async()=>['moving matte.mov'];
    for(const invalid of [{width:320},{fps:25},{frames:47}]){
      w.info=async()=>({...info,...invalid});
      await p.chooseReplaceMatte('import');
      assert.equal(area.value,'project');
      assert.match(w.$('message').textContent,/source/);
    }
    w.info=async()=>info;
    await p.chooseReplaceMatte('import');
    assert.equal(area.value,'file');
    assert.equal(p.config().maskFrames,48,'A 48-frame mask can cover an opening trim of a longer shot');
    assert.equal(p.config().mask,'moving matte.mov');
    assert.equal(p.config().maskProject,undefined);
    assert.equal(w.state.maskProject,'remove-track');
    assert.equal(p.config().anchors[0].file,'first.png');
    w.pick=async()=>[];
    await p.chooseReplaceMatte('import');
    assert.equal(p.config().mask,'moving matte.mov');
    for(const choice of ['ltx_shot','aleph2']){
      p.selectPartner(choice);
      assert.equal(area.parentElement.hidden,true);
      assert.equal(p.config().mask,undefined);
      p.selectPartner(null);
    }
    p.selectPrivate(true);assert.equal(p.config().mask,undefined);p.selectPrivate(false);
    p.selectShared(true);assert.equal(p.config().mask,undefined);p.selectShared(false);
    assert.equal(p.config().mask,'moving matte.mov');
    area.value='full';area.onchange();
    assert.equal(p.config().mask,undefined);
    area.value='file';area.onchange();
    assert.equal(p.config().mask,'moving matte.mov');
    w.pick=async()=>['still.png'];w.info=async()=>({...info,kind:'image',frames:1});
    await p.chooseReplaceMatte('import');
    assert.equal(p.config().mask,'still.png');
    assert.equal(p.config().maskFrames,null);
    assert.equal(p.config().maskFps,null);
    w.state.source='another.mp4';
    assert.equal(p.config().plateReplaceMatte,undefined);
  }finally{close();}
}
console.log('Local Plate defaults, timed guides, optional Replace mattes, saved models and Cloud choices passed.');
