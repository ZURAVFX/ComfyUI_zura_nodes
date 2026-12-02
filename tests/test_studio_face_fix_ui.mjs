import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {FaceFixWorkspace} from '../web/studio_face_fix.js';

const {document,window}=parseHTML('<html><head></head><body><main id="genj-studio"></main></body></html>');
for(const method of ['pause','play','load'])window.HTMLElement.prototype[method]=()=>{};
const select=Object.getPrototypeOf(document.createElement('select'));
Object.defineProperty(select,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},
  set(value){for(const option of this.querySelectorAll('option'))option.toggleAttribute('selected',option.value===String(value));}});
Object.defineProperty(select,'options',{configurable:true,get(){return [...this.querySelectorAll('option')];}});
const memory=new Map();globalThis.document=document;globalThis.window=window;
globalThis.localStorage={getItem:key=>memory.get(key)||null,setItem:(key,value)=>memory.set(key,value),removeItem:key=>memory.delete(key)};
const info={path:'input/source.mp4',name:'source.mp4',kind:'video',width:1920,height:1080,frames:121,fps:24,media_url:'/source'};
const uploads=[];
const owner={root:document.querySelector('main'),app:{},api:{apiURL:path=>path,fetchApi:async(path,{body})=>{
  uploads.push([path,body.get('file').name]);
  return {ok:true,json:async()=>path.endsWith('image')?{file:'studio/actor.png'}:{id:'source-asset',name:'source.mp4'}};
}},fetch:async path=>path.endsWith('/ripple')?info:{}};
const ui=new FaceFixWorkspace(owner);
await ui.uploadPortrait(new File(['portrait'],'actor.png',{type:'image/png'}));
await ui.uploadSource(new File(['video'],'source.mp4',{type:'video/mp4'}));
assert.deepEqual(uploads,[['/zura/studio/upload?kind=image','actor.png'],['/zura/studio/upload?kind=video','source.mp4']]);
assert.equal(ui.config().reference.file,'studio/actor.png','Loading video after portrait must not remove the portrait');
assert.equal(ui.config().frameCount,120);
assert.equal(ui.$('generate').disabled,false);
ui.setTrim({start:1,duration:1});
assert.deepEqual([ui.config().startFrame,ui.config().frameCount],[24,24]);
ui.$('face-track').value='4';ui.$('face-track').onchange({target:ui.$('face-track')});
assert.equal(ui.buildGraph(ui.config()).masks.inputs.object_indices,'4');
ui.result=ui.parseOutput({outputs:{save:{videos:[{filename:'fix.mp4',type:'output'}],text:['Repaired 8 of 24 frames.']}}},ui.config());
ui.showView('repaired');assert.match(ui.video.src,/fix.mp4/);
assert.match(ui.resultMessage(),/Repaired 8 of 24/);
assert.equal(ui.$('save-face').hidden,false);
ui.showView('source');assert.equal(ui.video.src,'/source');
ui.close();
console.log('Face Fix Studio upload, trim, track control, source/result view and export passed.');
