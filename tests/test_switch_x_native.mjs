import assert from 'node:assert/strict';
import {test} from 'node:test';
import {buildReferenceVideoGraph} from '../web/reference_video_recipes.js';
import {nativeSwitchGraph} from '../web/switch_x_recipe.js';
import {SwitchXWorkspace} from '../web/studio_switch_x.js';
import {H3_REF2VA,H3_TURBO} from '../web/studio_h3_quality.js';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {memoryStorage} from '../web/studio_storage.js';
function switchWorkspace(storage=memoryStorage()){
  const {document,window}=parseHTML('<html><head></head><body><main></main></body></html>');
  Object.defineProperty(window.HTMLSelectElement.prototype,'value',{
    configurable:true,
    get(){return (this.querySelector('option[selected]')||this.options[0])?.value;},
    set(value){for(const option of this.options)option.toggleAttribute('selected',option.value===String(value));}
  });
  const workspace=new SwitchXWorkspace({root:document.querySelector('main'),api:{apiURL:path=>path},storage,
    async fetch(path){
      assert.equal(path,'/zura/studio/switch-x/source');
      return {sourceWidth:640,sourceHeight:416,width:640,height:416,fps:24,frames:48};
    }});
  return workspace;
}
test('tracked performance opts in to a matte without changing native or custom sampling',async()=>{
  const storage=memoryStorage();
  let w=switchWorkspace(storage);
  assert.equal(w.config.method,'native');
  assert.equal(w.config.steps,10);
  assert.equal(w.$('keep-performance').hidden,false);
  w.selectMethod('environment');
  w.$('keep-performance').click();
  assert.equal(w.config.method,'masked');
  assert.equal(w.config.structureStrength,1);
  assert.equal(w.config.whiteMeans,'keep');
  assert.equal(w.config.steps,10);
  assert.equal(w.quality.value,10);
  assert.equal(w.$('keep-performance').hidden,true);
  assert.match(w.$('performance-hint').textContent,/tracked matte/);
  w=switchWorkspace(storage);
  w.selectMethod('native');
  assert.equal(w.config.steps,10);
  for(const custom of [40,13]){
    const input=w.quality.querySelector('input');
    input.value=String(custom===40?16:custom);input.oninput();input.onchange();
    w.keepPerformance();
    assert.equal(w.quality.value,custom);
    assert.equal(w.config.steps,custom);
    w.selectMethod('environment');
    w=switchWorkspace(storage);
    assert.equal(w.config.steps,custom);
    assert.equal(w.quality.value,custom);
  }
  w.setSourceFile('performer.mp4');
  w.keepPerformance();
  await w.run();
  assert.match(w.$('message').textContent,/selection matte/);
});
test('review import honours inverted selections and detaches guides from the previous shot',async()=>{
  const w=switchWorkspace();
  Object.assign(w.config,{source:'a.mov',matte:'m.mov',maskChannel:'alpha',faceGuide:'face.mov',poseGuide:'pose.mov',
    refs:['look.png'],pinnedFrames:{'look.png':17}});
  w.keepPerformance();
  assert.equal(w.view,'matte');
  w.setSourceFile('a.mov');
  assert.equal(w.config.matte,'m.mov');
  w.owner.studio={project:{id:'test'}};
  const fetch=w.owner.fetch;
  w.owner.fetch=async path=>path.endsWith('/review')?{source:'b.mov',matte:'b-mask.mov',whiteMeans:'replace'}:fetch(path);
  await w.importReview();
  assert.equal(w.config.matte,'b-mask.mov');
  assert.equal(w.$('whiteMeans').value,'replace');
  assert.equal(w.$('maskChannel').value,'luma');
  assert.match(w.$('performance-hint').textContent,/Orange/);
  assert.deepEqual([w.config.faceGuide,w.config.poseGuide],['','']);
  assert.deepEqual(w.config.refs,['look.png']);
  assert.deepEqual(w.config.pinnedFrames,{});
  w.setSourceFile('c.mov');
  assert.equal(w.config.matte,'');
  w.reset();
  assert.equal(w.config.steps,10);
  assert.equal(w.quality.value,10);
  assert.equal(w.config.structureStrength,.96);
});
const cfg={source:'performance.mov',refs:['carriage.jpg'],steps:8,prompt:'Edit <Video 1> using <Picture 1>.',audioMode:'source'};
const src={duration:124/24,width:1024,height:576,hasAudio:false};
test('local SwitchX migrates eight steps to ten and full quality removes only the adapter',()=>{
  for(const [steps,expected] of [[8,10],['14',14],[15,15],[40,40]]){
    const g=nativeSwitchGraph({...cfg,steps},src);
    assert.equal(g.model.inputs.unet_name,H3_REF2VA);
    assert.equal(g.scheduler.inputs.steps,expected);
    assert.equal(g.turbo?.inputs.lora_name,expected===40?undefined:H3_TURBO);
    assert.deepEqual(g.shift.inputs.model,[expected===40?'model':'turbo',0]);
    assert.ok(!Object.values(g).some(n=>n.class_type==='BlockSparseAttention'));
  }
});
test('ordinary SwitchX restores the selected output size and keeps the selected soundtrack',()=>{
  const g=nativeSwitchGraph(cfg,{...src,width:704,height:320,outputWidth:686,outputHeight:294,hasAudio:true});
  assert.deepEqual([g.restore_size.inputs.width,g.restore_size.inputs.height],[686,294]);
  assert.equal(g.restore_size.inputs.crop,'disabled');
  assert.deepEqual(g.finish.inputs.images,['restore_size',0]);
  assert.equal(g.finish.inputs.generated_canvas,true);
  assert.equal(g.finish.inputs.audio_file,cfg.source);
});
test('the preferred visual graph is the native Ref2VA recipe',()=>{
  const expected=buildReferenceVideoGraph({model:'ref2va',speedup:'turbo',width:1024,height:576,
    frames:124,steps:10,seed:42,images:[{file:'carriage.jpg'}],videos:[{file:'performance.mov',start:0,duration:124/24}],prompt:cfg.prompt});
  const actual=nativeSwitchGraph(cfg,src);
  for(const key of ['model','sample','scheduler','shift','decode','guider','sampler'])
    assert.deepEqual(actual[key],expected[key]);
  assert.equal(actual.finish.class_type,'ZuraSwitchXDeliver');
  assert.equal(actual.save,undefined);
  assert.equal(actual.finish.inputs.native,true);
  assert.equal(actual.finish.inputs.source,cfg.source);
});
test('H3 sees the complete performance and delivery has the original source clock',()=>{
  for(const [frames,fps] of [[48,24],[50,25],[60,30000/1001],[48,24000/1001],[120,60]]){
    const g=nativeSwitchGraph({...cfg,prompt:'Make it sunny.',seed:7},{...src,frames,fps});
    assert.equal(g.reference_video_1.class_type,'ZuraSwitchXNativeReference');
    assert.deepEqual(g.reference_video_1.inputs,{source:cfg.source,start:0,count:48});
    assert.equal(g.references.inputs.length,56);
    assert.deepEqual(g.references.inputs['ref_videos.ref_video_0'],['reference_video_1',0]);
    assert.match(g.references.inputs.prompt,/<Video 1>/);
    assert.equal(g.noise.inputs.noise_seed,7);
    assert.deepEqual(g.finish.inputs.images,['decode',0]);
    assert.equal(g.finish.inputs.source,cfg.source);
    assert.equal(g.video,undefined);
  }
});
test('source or uploaded dialogue reaches both the sampler and video',()=>{
  for(const [options,file] of [[cfg,cfg.source],[{...cfg,audioMode:'upload',audioFile:'dialogue.wav'},'dialogue.wav']]){
    const g=nativeSwitchGraph(options,{...src,hasAudio:true});
    assert.equal(g.video_audio_1.inputs.audio,file);
    assert.deepEqual(g.guider.inputs.conditioning,['vocal_guide',0]);
    assert.deepEqual(g.vocal_guide.inputs.audio,['followed_audio',0]);
    assert.deepEqual(g.references.inputs['ref_video_audios.ref_video_audio_0'],['followed_audio',0]);
    assert.equal(g.finish.inputs.audio_file,file);
    assert.equal(g.followed_audio.inputs.source_duration,src.duration);
    assert.equal(Object.values(g).filter(n=>n.class_type==='SamplerCustomAdvanced').length,1);
  }
});
test('mute does not synthesize a voice',()=>{
  const g=nativeSwitchGraph({...cfg,audioMode:'mute'},{...src,hasAudio:true});
  assert.equal(g.finish.inputs.audio_file,'');
  assert.equal(g.finish.inputs.mute,true);
  assert.equal(g.decode_audio,undefined);
  assert.equal(g.vocal_guide,undefined);
});

test('Generate shot queues one local job even when Colab is available',async()=>{
  const calls=[];
  const workspace=Object.assign(Object.create(SwitchXWorkspace.prototype),{
    config:{...cfg,method:'native'},owner:{},api:{clientId:'test'},
    $:()=>({}),message(){},save(){return true;},render(){},startPolling(){},
    async buildWideGraph(){return nativeSwitchGraph(cfg,src);},
    async fetch(path,body){calls.push({path,body});return {prompt_id:'local-render'};},
  });
  await Promise.all([workspace.run(),workspace.run()]);
  assert.deepEqual(calls.map(call=>call.path),['/prompt']);
  assert.equal(workspace.job.id,'local-render');
});

test('Environment Swap requests independent plate and detail rasters',()=>{
  const workspace=Object.create(SwitchXWorkspace.prototype);
  workspace.config={method:'environment',source:cfg.source,refs:cfg.refs,mainMegapixels:2.1,detailMegapixels:.75};
  const filename='Switch-X-0123456789ab.mov';
  const cropReview={plate:filename,rect:[375,68,336,508]};
  workspace.result={wide:{master:{filename,type:'output',subfolder:'Zura SwitchX'}},cropReview,performance:cfg.source};
  assert.deepEqual(workspace.sourceRequest(),{source:cfg.source,refs:cfg.refs,method:'environment',mainMegapixels:2.1});
  assert.deepEqual(workspace.subjectRequest('track'),{plate:filename});
  assert.deepEqual(workspace.subjectRequest('detail'),{review:cropReview,megapixels:.75,performance:cfg.source,steps:10});
  workspace.config.detailMegapixels=1.25;
  assert.equal(workspace.sourceRequest().mainMegapixels,2.1);
  assert.equal(workspace.subjectRequest('detail').megapixels,1.25);
  const plan={...workspace.config,steps:40,faceGuide:'face.mkv',poseGuide:'pose.mp4'};
  workspace.result.dialogue='dialogue.wav';
  assert.deepEqual(workspace.subjectRequest('detail',plan),{review:cropReview,megapixels:1.25,steps:40,
    performance:cfg.source,face:'face.mkv',pose:'pose.mp4',dialogue:'dialogue.wav'});
  assert.deepEqual(workspace.subjectRequest('track',plan),{plate:filename});
});

test('Environment Swap hands only the refined master to HDR and keeps SDR crop review',async()=>{
  const plan={source:cfg.source,subjectDetail:true,studioDelivery:{output:'hdr',hdrFormat:'hlg_video'}};
  const master={filename:'Switch-X-0123456789ab.mov'},preview={filename:'wide.mp4'};
  const transitions=[];
  const workspace=Object.assign(Object.create(SwitchXWorkspace.prototype),{
    config:{method:'environment',subjectDetail:true},$:()=>({}),message(){},save(){},render(){},stopPolling(){},
    runSubjectDetail(stage,config){transitions.push([stage,config]);},
    async fetch(){return {test:{outputs:this.outputs}};},
  });
  async function complete(stage,outputs,config=plan,cancelPending=false){
    workspace.job={id:'test',config:{...config,subjectDetailStage:stage},cancelPending};
    workspace.outputs=outputs;await workspace.poll();
  }
  await complete('wide',{finish:{master:[master],videos:[preview]}});
  assert.deepEqual(transitions,[['track',{...plan,subjectDetailStage:'wide'}]]);
  const cropReview={plate:master.filename,rect:[375,68,336,508]};
  await complete('track',{review:{review:[cropReview]}},{...plan,studioDelivery:{output:'sdr'}});
  assert.equal(transitions.length,1);
  await complete('track',{review:{review:[cropReview]}});
  assert.deepEqual(transitions.at(-1),['detail',{...plan,subjectDetailStage:'track'}]);
  await complete('track',{review:{review:[cropReview]}},plan,true);
  assert.equal(transitions.length,2);
  assert.equal(workspace.shouldAutoDeliver({...plan,subjectDetailStage:'wide'}),false);
  assert.equal(workspace.shouldAutoDeliver({...plan,subjectDetail:false,subjectDetailStage:'wide'}),true);
  const finalPlan={...plan,subjectDetailStage:'detail'};
  assert.equal(workspace.shouldAutoDeliver(finalPlan),true);
  assert.equal(workspace.shouldAutoDeliver(finalPlan,{cancelPending:true}),false);
});
