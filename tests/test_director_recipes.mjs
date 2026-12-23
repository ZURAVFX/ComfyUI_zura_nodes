import {H3_TURBO,H3_FL2VA,H3_REF2VA} from '../web/studio_h3_quality.js';
import assert from 'node:assert/strict';
import {
  DIRECTOR_ENGINES,
  directorFrameCount,
  directorAvailability,
  buildDirectorGraph,
  validateDirectorGraph,
} from '../web/director_recipes.js';
import {FRAME_VIDEO_MODELS} from '../web/frame_video_recipes.js';
import {LTX_FRAME_VIDEO_MODELS} from '../web/ltx_frame_video_recipes.js';

assert.deepEqual(DIRECTOR_ENGINES.map(item=>item.id),['ltx','h3']);
assert.equal(directorFrameCount('ltx',10),17);
assert.equal(directorFrameCount('ltx',361),361);
assert.equal(directorFrameCount('h3',23),39);
assert.equal(directorFrameCount('h3',362),362);
assert.throws(()=>directorFrameCount('h3',363),/up to 362/);
assert.throws(()=>buildDirectorGraph({
  engine:'h3',prompt:'x',width:1344,height:768,frames:22,steps:40,clips:[],
}),/Sampling steps must match the selected preset/);

const clips=[
  {id:'anchor',kind:'image',startFrame:0,endFrame:1,asset:{file:'inputs/frame.png'},text:'opening'},
  {id:'shot',kind:'prompt',startFrame:1,endFrame:10,text:'The camera moves left.'},
  {id:'audio',kind:'audio',startFrame:0,endFrame:10,asset:{file:'inputs/voice.wav'}},
];
const ltx=buildDirectorGraph({
  engine:'ltx',prompt:'A studio sequence.',globalPrompt:'Consistent studio lighting.',
  width:960,height:544,frames:10,startFrame:0,steps:8,seed:42,clips,
},{
  ModelAttentionBackend:{input:{required:{attention:[['comfy kitchen attention']]}}},
});
assert.deepEqual(ltx.director.inputs.model,['attention',0]);
assert.equal(ltx.director.inputs.end_frame,17);
assert.equal(ltx.positive,undefined,'LTX timeline conditioning comes from LTXDirector, not a dead CLIPTextEncode branch');
assert.deepEqual(ltx.guide.inputs.positive,['director',1]);
assert.deepEqual(ltx.guider.inputs.model,['guide',3]);
assert.deepEqual(ltx.guider.inputs.positive,['guide',0]);
const ltxTimeline=JSON.parse(ltx.director.inputs.timeline_data);
assert.equal(ltxTimeline.segments[0].start,0);
assert.equal(ltxTimeline.segments[0].length,1,'endFrame is exclusive and a one-frame image remains one frame');
assert.equal(ltxTimeline.segments.reduce((sum,segment)=>sum+segment.length,0),17);
assert.equal(ltxTimeline.segments.find(segment=>segment.type==='image').imageFile,'inputs/frame.png');
assert.equal(ltxTimeline.audioSegments[0].length,10);
assert.equal(ltx.director.inputs.local_prompts.split(' | ').length,ltxTimeline.segments.length);
assert.equal(ltx.director.inputs.segment_lengths.split(',').reduce((sum,value)=>sum+Number(value),0),17);
assert.doesNotThrow(()=>validateDirectorGraph(ltx));

const uploaded=buildDirectorGraph({
  engine:'ltx',prompt:'Upload response normalisation.',width:960,height:544,frames:9,startFrame:0,clips:[
    {kind:'image',startFrame:0,endFrame:1,asset:{file:'zura_director/response.png',filename:'response.png',subfolder:'zura_director'}},
  ],
});
assert.equal(JSON.parse(uploaded.director.inputs.timeline_data).segments[0].imageFile,'zura_director/response.png','asset.file is already input-relative and is not joined to subfolder twice');

const fallback=buildDirectorGraph({
  engine:'ltx',prompt:'A studio sequence.',width:960,height:544,frames:9,startFrame:0,clips:[],
},{
  ModelAttentionBackend:{input:{required:{attention:[['pytorch attention']]}}},
});
assert.equal(fallback.attention.inputs.attention,'pytorch attention');
assert.deepEqual(fallback.director.inputs.model,['attention',0]);
assert.deepEqual(fallback.guider.inputs.model,['guide',3]);

const pruned=buildDirectorGraph({
  engine:'ltx',prompt:'A studio sequence.',width:960,height:544,frames:9,startFrame:0,clips:[],
},{});
assert.equal(pruned.attention,undefined);
assert.deepEqual(pruned.director.inputs.model,['model',0]);
assert.deepEqual(pruned.guider.inputs.model,['guide',3]);

const h3=buildDirectorGraph({
  engine:'h3',prompt:'A commercial shot.',width:1344,height:768,frames:23,startFrame:12,steps:8,seed:7,
  clips:[
    {id:'a',kind:'image',startFrame:12,endFrame:13,asset:{file:'h3/first.png'}},
    {id:'p',kind:'prompt',startFrame:13,endFrame:23,text:'A close-up.'},
  ],
},{
  ModelAttentionBackend:{input:{required:{attention:[['comfy kitchen attention']]}}},
});
assert.deepEqual(h3.director.inputs.model,['attention',0]);
assert.equal(h3.model.inputs.unet_name,H3_FL2VA);
assert.equal(h3.scheduler.inputs.steps,10);
assert.equal(h3.turbo.inputs.lora_name,H3_TURBO);
assert.deepEqual(h3.guider.inputs.model,['director',0]);
assert.deepEqual(h3.scheduler.inputs.model,['director',0]);
assert.deepEqual(h3.guider.inputs.conditioning,['director',1]);
assert.deepEqual(h3.sample.inputs.latent_image,['director',2]);
assert.equal(h3.director.inputs.end_frame,51);
const h3Timeline=JSON.parse(h3.director.inputs.timeline_data);
assert.equal(h3Timeline.normalStartFrame,12);
assert.equal(h3Timeline.segments[0].start,12);
assert.equal(h3Timeline.segments[0].length,1);
assert.equal(h3Timeline.segments.reduce((sum,segment)=>sum+segment.length,0),39);

assert.throws(()=>buildDirectorGraph({
  engine:'h3',prompt:'x',width:1344,height:768,frames:22,clips:[
    {kind:'image',startFrame:0,endFrame:2,asset:{file:'a.png'}},
    {kind:'image',startFrame:1,endFrame:2,asset:{file:'b.png'}},
  ],
}),/cannot overlap/);
assert.throws(()=>buildDirectorGraph({
  engine:'ltx',prompt:'x',width:960,height:544,frames:9,clips:[
    {kind:'image',startFrame:0,endFrame:2,asset:{file:'../secret.png'}},
  ],
}),/input-relative/);

const readyInfo={};
for(const node of ['UNETLoader','CLIPLoader','BlockSparseAttention','MiniMaxH3SigmaShift','VAELoader','MiniMaxH3DirectorCS',
  'BasicGuider','BasicScheduler','KSamplerSelect','VAEDecode','VAEDecodeAudio','RandomNoise',
  'SamplerCustomAdvanced','CreateVideo','ZuraSaveProRes4444']){
  readyInfo[node]={input:{required:{},optional:{}}};
}
readyInfo.UNETLoader.input.required.unet_name=[['other.safetensors',FRAME_VIDEO_MODELS.model]];
readyInfo.LoraLoaderModelOnly={input:{required:{lora_name:[[H3_TURBO]]}}};
readyInfo.CLIPLoader.input.required.clip_name=[['other.safetensors',FRAME_VIDEO_MODELS.text]];
assert.equal(h3.sparse,undefined);assert.equal(h3.sampler.inputs.sampler_name,'euler');
readyInfo.VAELoader.input.required.vae_name=[['other.safetensors',FRAME_VIDEO_MODELS.videoVae,FRAME_VIDEO_MODELS.audioVae]];
assert.equal(directorAvailability(readyInfo,{engine:'h3'}).ready,true);
const noAdapter={...readyInfo};delete noAdapter.LoraLoaderModelOnly;
assert.ok(directorAvailability(noAdapter,{engine:'h3'}).missingFiles.includes(H3_TURBO));
assert.equal(directorAvailability(noAdapter,{engine:'h3',steps:40}).ready,true);
readyInfo.MiniMaxH3DirectorCS={python_module:'custom_nodes.wrong-h3-director',input:{required:{},optional:{}}};
const wrongOwner=directorAvailability(readyInfo,{engine:'h3'});
assert.equal(wrongOwner.ready,false);
assert.equal(wrongOwner.wrongOwners[0].loaded,'custom_nodes.wrong-h3-director');
assert.throws(()=>buildDirectorGraph({
  engine:'h3',prompt:'x',width:1344,height:768,frames:22,clips:[],
},readyInfo),/expected custom_nodes\.minimaxh3-director/);
delete readyInfo.MiniMaxH3DirectorCS;
const missing=directorAvailability(readyInfo,{engine:'h3'});
assert.equal(missing.ready,false);
assert.deepEqual(missing.missingNodes,['MiniMaxH3DirectorCS']);

const ltxReady={};
for(const node of ['UNETLoader','CLIPLoader','VAELoader','CLIPTextEncode','LTXDirector','LTXDirectorGuide',
  'LTXVConcatAVLatent','CFGGuider','ManualSigmas','KSamplerSelect','LTXVSeparateAVLatent','LTXVCropGuides',
  'VAEDecodeTiled','LTXVAudioVAEDecode','RandomNoise','SamplerCustomAdvanced','CreateVideo','ZuraSaveProRes4444']){
  ltxReady[node]={input:{required:{},optional:{}}};
}
ltxReady.UNETLoader.input.required.unet_name=[[LTX_FRAME_VIDEO_MODELS.model]];
ltxReady.CLIPLoader.input.required.clip_name=[[LTX_FRAME_VIDEO_MODELS.text]];
ltxReady.VAELoader.input.required.vae_name=[[LTX_FRAME_VIDEO_MODELS.videoVae,LTX_FRAME_VIDEO_MODELS.audioVae]];
assert.equal(directorAvailability(ltxReady,{engine:'ltx'}).ready,true);

for(const [engine,decoder] of [['ltx','LTXVAudioVAEDecode'],['h3','VAEDecodeAudio']]){
  for(const config of [
    {fps:30,frames:49,clips:[{kind:'audio',startFrame:0,endFrame:16,asset:{file:'voice.wav'}}]},
    {fps:24,frames:49,outputWidth:510,outputHeight:286,clips:[]},
    {fps:24,frames:49,clips:[{kind:'image',startFrame:0,endFrame:49,useOriginal:true,asset:{file:'still.png'}}]},
  ]){
    const shot={engine,prompt:'Test',width:512,height:288,...config};
    const graph=buildDirectorGraph(shot);
    const registry={...ltxReady,...readyInfo};
    // Both test registries share loader classes but list different models.
    Object.assign(registry,engine==='ltx'?ltxReady:readyInfo);
    registry.MiniMaxH3DirectorCS={};
    if(config.clips[0]?.kind==='audio')delete registry[decoder];
    for(const node of Object.values(graph))registry[node.class_type]??={};
    const readiness=directorAvailability(registry,shot);
    assert.deepEqual(readiness.missing,[],engine+' must only require nodes its graph uses');
    if(config.outputWidth){delete registry.ImageScale;assert.ok(directorAvailability(registry,shot).missing.includes('ImageScale'));}
  }
}
console.log('Director frame grids, exclusive clip ranges, native timeline payloads, attention patch routing, node pruning, reference validation and model availability pass.');

for(const engine of ['ltx','h3']){
 const graph=buildDirectorGraph({engine,prompt:'Follow the speech exactly.',width:512,height:288,frames:49,clips:[{kind:'audio',startFrame:8,endFrame:32,trimStart:12,asset:{file:'speech.wav'}}]});
 assert.equal(graph.director.inputs.use_custom_audio,false,'Avoid a second approximate audio reference path');
 assert.equal(graph.director.inputs.inpaint_audio,false);
 assert.deepEqual(graph.video.inputs.audio,['trim_audio',0],'Mux original timeline audio rather than regenerated audio');
 assert.equal(graph.trim_audio.inputs.duration,graph.director.inputs.duration_frames/24);
 const timeline=JSON.parse(graph.director.inputs.timeline_data);assert.equal(timeline.audioSegments[0].start,8);assert.equal(timeline.audioSegments[0].trimStart,12);
 if(engine==='ltx'){
  assert.deepEqual(graph.trim_audio.inputs.audio,['director',7]);assert.equal(graph.freeze_audio_mask.inputs.value,0);assert.deepEqual(graph.av_latent.inputs.audio_latent,['freeze_audio',0]);
 }else{
  assert.deepEqual(graph.trim_audio.inputs.audio,['director',3]);assert.equal(graph.audio_guide.class_type,'MiniMaxH3AddGuide');assert.equal(graph.audio_guide.inputs.frame_idx,0);assert.deepEqual(graph.guider.inputs.conditioning,['audio_guide',0]);
 }
 assert.equal(graph.decode_audio,undefined);
}
console.log('Director uses endpoint audio conditioning and preserves the original timeline soundtrack.');

for(const engine of ['ltx','h3']){
  const config={engine,prompt:'Camera move',width:512,height:288,frames:50,fps:30,startFrame:12,clips:[
    {kind:'image',startFrame:12,endFrame:15,asset:{file:'start.png'},useOriginal:true},
    {kind:'image',startFrame:19,endFrame:20,asset:{file:'guide.png'}},
    {kind:'video',startFrame:41,endFrame:60,trimStart:34,videoDurationFrames:220,asset:{file:'trim.mov'},useOriginal:true},
    {kind:'audio',startFrame:21,endFrame:55,trimStart:4,asset:{file:'music.wav'}}
  ]};
  const g=buildDirectorGraph(config);
  assert.equal(g.director.inputs.frame_rate,24);
  assert.equal(g.video.inputs.fps,30);
  assert.equal(g.timeline_rate.inputs.indexes.split(',').length,50);
  assert.deepEqual(g.video.inputs.audio,['timeline_audio',0]);
  assert.equal(g.timeline_audio.inputs.duration,50/30);
  assert.equal(g.original_0_hold.inputs.amount,3,'A held image fills its exact range');
  assert.equal(g.original_1_read.inputs.frame_load_cap,19);
  assert.equal(g.original_1_read.inputs.start_time,34/30,'Only the trimmed original is inserted');
  assert.equal(g.original_2_read,undefined,'The unchecked image stays generated');
  assert.equal(Object.values(g).some(n=>n.class_type==='CrossFadeImages'),false);
  assert.equal(g.generated_3.inputs.length,26);
  assert.equal(g.generated_48.inputs.batch_index,48);
  assert.equal(g.plate_2_read.inputs.start_time,34/30);
  const guideType=engine==='ltx'?'LTXVAddGuide':'MiniMaxH3AddGuide';
  assert.equal(g[Object.keys(g).find(key=>key.startsWith('plate_2_guide_'))].class_type,guideType);
  assert.equal(g.plate_2_frames_23_1?.inputs.indexes||g.plate_2_frames_23_5.inputs.indexes.split(',')[0],'0','First plate sample follows the trim and correct timeline position');
  if(engine==='ltx'){
    assert.equal(g.plate_2_frames_37_1.inputs.indexes,'18');
    assert.deepEqual(g.guider.inputs.positive,g.crop_guides.inputs.positive);
    assert.deepEqual(g.av_latent.inputs.video_latent,['plate_2_guide_37_1',2]);
  }else{
    assert.deepEqual(g.director.inputs.model,[g.attention?'attention':'model',0]);
    assert.equal(g.director.inputs.use_custom_motion,false);
    assert.equal(g.plate_2_frames_33_5.inputs.indexes.split(',').at(-1),'18');
  }
  const audio=JSON.parse(g.director.inputs.timeline_data).audioSegments[0];
  assert.ok(Math.abs((audio.start-g.director.inputs.start_frame)/24-9/30)<1e-9);
  assert.ok(Math.abs(audio.trimStart/24-4/30)<1e-9);
  assert.doesNotThrow(()=>validateDirectorGraph(g));
}
const padded=buildDirectorGraph({engine:'ltx',prompt:'Trim padding',width:512,height:288,frames:90,fps:24,clips:[]});
assert.equal(padded.director.inputs.duration_frames,97);
assert.equal(padded.timeline_length.inputs.length,90,'The native frame grid never adds a tail to the export');

const referenceShot={engine:'h3',width:512,height:288,frames:90,fps:24,prompt:'A continuous drone descent',clips:[
  {kind:'image',startFrame:0,endFrame:1,asset:{file:'original.png'}},
  {kind:'video',startFrame:75,endFrame:90,trimStart:27,videoDurationFrames:176,asset:{file:'plate.mp4'}}
]};
const referenceGraph=buildDirectorGraph(referenceShot);
assert.match(referenceGraph.model.inputs.unet_name,/ref2va/i);
assert.equal(JSON.parse(referenceGraph.director.inputs.timeline_data).reference_mode,'ON');
assert.equal(referenceGraph.director.inputs.use_custom_motion,true);
assert.equal(referenceGraph.plate_1_read,undefined,'Original motion-reference mode needs no additional keyframes');
assert.deepEqual(referenceGraph.video.inputs.images,['decode',0]);

const hostedQualityConfig={engine:'h3',frames:101,steps:20,turbo:false,seed:42,fps:24,width:512,height:288,prompt:'A slow pan',clips:[]};
for(const steps of [10,12,15,40]){
  const clips=[{kind:'video',startFrame:0,endFrame:48,videoDurationFrames:48,asset:{file:'motion.mp4'}}];
  const local=buildDirectorGraph({...hostedQualityConfig,steps,turbo:steps!==40,clips},{});
  assert.equal(local.scheduler.inputs.steps,steps);
  assert.equal(local.model.inputs.unet_name,H3_REF2VA);
  assert.deepEqual(local.director.inputs.model_ref2va,['shift',0]);
  assert.equal(!!local.turbo,steps!==40);
  assert.deepEqual(local.shift.inputs.model,[steps===40?'model':'turbo',0]);
}
// The deployment compiler receives no local object info and keeps its 8/20-step contract.
const hostedQualityGraph=buildDirectorGraph(hostedQualityConfig);
assert.equal(hostedQualityGraph.scheduler.inputs.steps,20);
assert.equal(hostedQualityGraph.turbo,undefined);
assert.deepEqual(hostedQualityGraph.attention.inputs.model,['model',0]);
assert.throws(()=>buildDirectorGraph({...hostedQualityConfig,steps:8}),/20 steps/);
assert.throws(()=>buildDirectorGraph({...hostedQualityConfig,turbo:true}),/Sampling steps/);
