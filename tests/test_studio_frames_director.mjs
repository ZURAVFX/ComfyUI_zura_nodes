import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {DirectorWorkspace} from '../web/studio_director.js';
import {FrameVideoWorkspace} from '../web/studio_frames.js';
import {canOpenSharedDirector} from '../web/studio_frames_director.js';

const {document,window}=parseHTML('<html><body></body></html>');
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(v){for(const o of this.querySelectorAll('option'))o.toggleAttribute('selected',o.value===String(v));}});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{configurable:true,get(){return this.hasAttribute('checked');},set(v){this.toggleAttribute('checked',!!v);}});
for(const method of ['play','pause','load'])window.HTMLElement.prototype[method]=()=>{};
window.HTMLElement.prototype.getBoundingClientRect=()=>({left:0,top:0,width:960,height:540,bottom:540,right:960});
Object.assign(globalThis,{document,window,location:new URL('http://127.0.0.1:8188/'),
  createImageBitmap:async()=>({width:1001,height:563,close(){}})});
const pict=name=>({width:1001,height:563,name,filename:name,file:'zura_frames/'+name,subfolder:'zura_frames'});
for(const engine of ['h3','ltx']){
  const calls=[],stored={},confirms=[];
  let fail=false,approve=false,inFlight=null;
  const storage={getItem:k=>stored[k],setItem(k,v){if(fail&&k==='zura-director-v1')throw Error('Full');stored[k]=v;}};
  globalThis.confirm=message=>{confirms.push(message);return approve||message.startsWith('Open in');};
  const api={apiURL:path=>path,addEventListener(){},removeEventListener(){},
    async fetchApi(path,options){
      calls.push(path);
      if(path.startsWith('/view?')){
        assert.match(path,/subfolder=zura_frames&type=input/);assert.equal(options.redirect,'error');
        if(inFlight)inFlight();
        return {ok:true,blob:async()=>new Blob(['image'],{type:'image/png'})};
      }
      if(path.endsWith('/upload/image')){
        const form=options.body;
        assert.equal(form.get('subfolder'),'zura_director');
        assert.equal(form.get('overwrite'),'false');
        return {ok:true,json:async()=>({subfolder:'zura_director',name:'copy-'+form.get('image').name})};
      }
      if(path.includes('/shared/config'))return {ok:true,json:async()=>({configured:true})};
      throw Error('Unexpected network action '+path);
    }};
  const owner={root:document.body,storage,mode:'frames',studio:{host:{kind:'comfy'}},api,app:{},fetch:async()=>({}),
    show(mode){this.mode=mode;this.director.open();}};
  const director=owner.director=new DirectorWorkspace(owner);
  director.localTurboOff=true;director.draft.prompt='Unsaved original';
  director.draft.clips=[{id:'original',kind:'prompt',startFrame:2,endFrame:4,text:'Pan right'}];
  const original=structuredClone(director.draft);
  const ui=owner.frames=new FrameVideoWorkspace(owner);
  ui.$('engine').value=engine;ui.$('engine').onchange();
  ui.assets={first:pict('first.png'),last:pict('last.png')};
  ui.$('prompt').value='A continuous shot';ui.$('seed').value=0;ui.$('random').checked=false;
  ui.applySourceSize();ui.render();
  const start=ui.config();
  assert.equal(ui.$('shared-director').hidden,false,JSON.stringify(start));
  for(const patch of [{audio:{}},{engine:'wan'},{first:null},{last:{...start.last,asset_kind:'hdr_endpoint'}},
    {hdrOutput:'hlg'},{first:pict('../x.png')},{custom_loras:[{}]},{twoStage:true},{fast:true},{steps:12}])
    assert.equal(canOpenSharedDirector(ui,{...start,...patch}),false);
  ui.creditMode=true;assert.equal(canOpenSharedDirector(ui,start),false);ui.creditMode=false;
  await ui.$('shared-director').onclick();
  assert.equal(confirms.length,2);
  assert.equal(calls.length,0);
  assert.deepEqual(director.draft,original);
  approve=true;fail=true;
  await ui.$('shared-director').onclick();
  assert.deepEqual(director.draft,original);
  assert.equal(owner.mode,'frames');
  assert.equal(director.savedDrafts.length,0);
  assert.match(ui.$('message').textContent,/storage/);
  fail=false;
  inFlight=()=>director.draft.prompt='Changed during copy';
  await ui.$('shared-director').onclick();
  assert.equal(director.draft.prompt,'Changed during copy');
  assert.equal(owner.mode,'frames');
  director.draft.prompt=original.prompt;inFlight=null;
  await ui.$('shared-director').onclick();
  assert.equal(owner.mode,'director',ui.$('message').textContent);
  assert.equal(director.sharedMode,true);assert.equal(director.localTurboOff,false);
  const next=director.config();
  for(const k of ['engine','seed','prompt','frames','random','width','height','outputWidth','outputHeight'])
    assert.equal(next[k],start[k],k);
  assert.equal(next.fps,24);
  assert.deepEqual(next.clips.map(c=>[c.asset.file,c.startFrame,c.endFrame]),[
    ['zura_director/copy-first.png',0,1],['zura_director/copy-last.png',next.frames-1,next.frames]]);
  assert.deepEqual(director.savedDrafts[0].draft,original);
  assert.deepEqual(ui.config(),start);
  assert.ok(calls.every(p=>p.startsWith('/view?')||p==='/upload/image'||p.includes('/shared/config')));
  director.close();director.dispose();
  const reopened=owner.director=new DirectorWorkspace(owner);
  reopened.toggleHistory(true);
  const button=reopened.$('history').querySelector('[data-director-draft]');
  assert.ok(button.textContent.includes('Unsaved original'));
  button.click();
  assert.deepEqual(reopened.draft,original);assert.equal(reopened.localTurboOff,true);
  assert.equal(reopened.savedDrafts[0].draft.prompt,start.prompt);
  reopened.dispose();
}
console.log('First and last frames handoff preserves H3 and LTX drafts, exact sample positions, seed and delivery geometry.');