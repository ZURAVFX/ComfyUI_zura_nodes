import assert from 'node:assert/strict';
import {buildFaceFixGraph,faceFixAvailability,faceFixOutput,faceFixValidation} from '../web/studio_face_fix_recipe.js';
import {VIDEO_WORKFLOWS} from '../web/studio_composer.js';

const c={source:'in.mp4',reference:{file:'portrait.png'},startFrame:3,frameCount:12,sourceFrames:15,faceIndex:2,
  sourceWidth:1920,sourceHeight:1080,seed:42};
assert.ok(VIDEO_WORKFLOWS.some(([id,label])=>id==='face_fix'&&label==='Face Fix'));
assert.match(faceFixValidation({...c,reference:null}),/portrait/);
assert.match(faceFixValidation({...c,faceIndex:1.5}),/track/);
assert.match(faceFixValidation({...c,frameCount:13}),/120 frames/);
assert.match(faceFixValidation({...c,sourceWidth:8000,sourceHeight:8000}),/Shorten/);
const g=buildFaceFixGraph(c);
for(const node of Object.values(g))for(const value of Object.values(node.inputs))if(Array.isArray(value))assert.ok(g[value[0]],value[0]);
assert.ok(Object.values(g).every(n=>!/(PixelAI|MVEx|VOSR|VHS|InsightFace|KJ|Impact|H3FaceTrackCrop|H3FaceStitch)/i.test(n.class_type)));
assert.equal(g.masks.inputs.object_indices,'2');
assert.deepEqual(g.source.inputs,{source_path:'in.mp4',start_frame:3,frame_count:12});
assert.deepEqual(g.condition.inputs.length,['crop',3]);
assert.equal(g.condition.inputs['ref_images.ref_image_0'][0],'portrait');
assert.equal(g.sigmas.inputs.denoise,.5);
assert.deepEqual(g.stitch.inputs.masks,['masks',0]);
assert.equal(g.stitch.inputs.preserve_expression,true);
const original=buildFaceFixGraph({...c,preserveExpression:false});
assert.equal(Object.hasOwn(original.stitch.inputs,'preserve_expression'),false);
assert.deepEqual({...original,stitch:g.stitch},g,'The switch changes only the final composite.');
assert.deepEqual(g.save.inputs.selection,['source',1]);
assert.ok(faceFixAvailability().missing.includes('SAM3_VideoTrack'));
const info=Object.fromEntries(Object.values(g).map(n=>[n.class_type,{input:{required:{}}}]));
for(const [key,input] of [['base','unet_name'],['text','clip_name'],['vae','vae_name'],['audio_vae','vae_name'],['sam','ckpt_name']]){
  const node=g[key];const all=info[node.class_type].input.required[input]?.[1]?.options||[];
  info[node.class_type].input.required[input]=['COMBO',{options:[...all,'models/'+node.inputs[input]]}];
}
assert.deepEqual(faceFixAvailability(info),{ready:true,missing:[]});
assert.throws(()=>buildFaceFixGraph(c,info),/Restart ComfyUI/);
assert.doesNotThrow(()=>buildFaceFixGraph({...c,preserveExpression:false},info));
info.ZuraFaceFixStitch.input.optional={preserve_expression:['BOOLEAN',{default:false}]};
assert.match(buildFaceFixGraph(c,info).base.inputs.unet_name,/^models\//);
assert.equal(g.turbo,undefined);assert.equal(g.sparse.inputs.selection,'vsa');
assert.ok(faceFixAvailability(info).ready);
assert.equal(faceFixOutput({outputs:{save:{videos:[{filename:'test.mp4',type:'output'}]}}},c).repaired.filename,'test.mp4');
assert.equal(faceFixOutput({outputs:{save:{videos:[{filename:'test.mp4',type:'temp'}]}}},c),null);
console.log('Face Fix menu, range, native graph, model requirements and output contract passed.');
