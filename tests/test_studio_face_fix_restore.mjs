import assert from 'node:assert/strict';
import {test} from 'node:test';
import {FaceFixWorkspace} from '../web/studio_face_fix.js';

const clip={path:'shot.mp4',kind:'video',frames:100,width:1280,height:720,fps:24};
const portrait=new File(['portrait'],'actor.png',{type:'image/png'});
const response={ok:true,json:async()=>({file:'actor.png'})};

function workspace(){
  const metadata=Promise.withResolvers(),upload=Promise.withResolvers();
  const ui=Object.assign(Object.create(FaceFixWorkspace.prototype),{
    state:{sourcePath:clip.path,startFrame:10,frameCount:24,view:'source'},
    revision:0,source:null,fetch:()=>metadata.promise,
    api:{fetchApi:()=>upload.promise},
    render(){},save(){},showView(){},message(){},clearProgress(){},
  });
  return {ui,metadata,upload};
}

for(const first of ['portrait','video']){
  test(`Face Fix restores the saved trim when ${first} loads first`,async()=>{
    const {ui,metadata,upload}=workspace();
    const restoring=ui.restoreSource(),adding=ui.uploadPortrait(portrait);
    if(first==='portrait'){upload.resolve(response);await adding;}
    metadata.resolve(clip);await restoring;
    upload.resolve(response);await adding;
    assert.equal(ui.config().source,clip.path);
    assert.equal(ui.busy(),false);
    const graph=ui.buildGraph(ui.config());
    assert.deepEqual(graph.source.inputs,{source_path:clip.path,start_frame:10,frame_count:24});
    assert.equal(graph.portrait.inputs.image,'actor.png');
  });
}

test('Cancelling a portrait keeps the pending video restore and ignores late upload success',async()=>{
  const {ui,metadata,upload}=workspace();
  const restoring=ui.restoreSource(),adding=ui.uploadPortrait(portrait);
  const signal=ui.uploadController.signal;
  await ui.cancel();
  assert.equal(signal.aborted,true);
  assert.equal(ui.busy(),false);
  metadata.resolve(clip);upload.resolve(response);
  await Promise.all([restoring,adding]);
  assert.equal(ui.config().source,clip.path);
  assert.equal(ui.config().reference,null);
});
