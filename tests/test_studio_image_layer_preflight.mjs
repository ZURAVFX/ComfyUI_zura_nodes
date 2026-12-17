import assert from 'node:assert/strict';
import {CreativeWorkspace} from '../web/studio_create.js';
import {StudioImageLayers} from '../web/studio_image_layers.js';

const pin='e'.repeat(64);
const source={file:'source.png',type:'input',width:1920,height:1080};
const mask={file:'mask.png',type:'input'};
const base=()=>({schemaVersion:1,source:{filename:'source.png',subfolder:'',type:'input'},source_colour:'srgb_display',width:1920,height:1080,layers:[]});
const edit=(name='flux3edit')=>({operation:'edit',model:name,image_intent:'standard',shape:'auto',references:[source],edit_area:{enabled:true,mask,feather:13},image_layer_base:base(),prompt:'place the tag on the box'});

const fetched=[];
const controller=Object.create(StudioImageLayers.prototype);
controller.owner={async fetch(path,body){
 fetched.push({path,body});
 return {ok:true,source_sha256:pin,width:body.width,height:body.height,delivery:body.delivery};
}};
const cfg=edit();
await controller.preflight(cfg);
assert.equal(cfg.image_layer_base.source_sha256,pin,'immutable readback is retained in submission');
assert.equal(cfg.image_layer_preflight,true);
assert.equal(fetched[0].path,'/zura/studio/image-layers/preflight');
assert.equal(fetched[0].body.require_opaque_input,true);
assert.equal(fetched[0].body.proposed_feather,13);
assert.equal(fetched[0].body.proposed_mask.filename,mask.file);
assert.equal(fetched[0].body.allow_alpha,undefined);
const gp=edit('openai_flareedit');
await controller.preflight(gp);
assert.equal(fetched[1].body.allow_alpha,true);
assert.equal(fetched[1].body.require_opaque_input,false);
const regularGenerate={operation:'create'};
await controller.preflight(regularGenerate);
assert.equal(fetched.length,2,'whole image generation bypasses edit-layer preflight');

let stackUsed;
controller.request=async(stack,layers)=>{
 stackUsed={stack,layers};return {master:{filename:'composite.exr'},preview:{filename:'preview.png'},hasAlpha:false};
};
controller.conditioning=async()=>source;
await controller.accept(cfg,{filename:'returned.png',type:'output'});
assert.equal(stackUsed.stack.source_sha256,pin);
assert.equal(stackUsed.layers[0].blend_pixels,13,'local brush softness survives raw editable context handoff');
assert.equal(stackUsed.layers[0].layer_mask.filename,mask.file);
await controller.accept(edit('geminiedit'),{filename:'returned.png',type:'output'});
assert.equal(stackUsed.layers[0].blend_pixels,13,'browser route does not lose brush softness either');
await controller.accept({...cfg,edit_area:{enabled:true,mask,feather:0}},{filename:'returned.png',type:'output'});
assert.equal(stackUsed.layers[0].blend_pixels,0,'hard edge remains selectable');
await controller.accept({...cfg,edit_area:null},{filename:'returned.png',type:'output'});
assert.equal(stackUsed.layers[0].blend_pixels,0,'no invented mask');
assert.equal(stackUsed.layers[0].layer_mask,null);
controller.owner.fetch=async(_path,{width,height,delivery})=>({ok:true,source_sha256:'f'.repeat(64),width,height,delivery});
await assert.rejects(controller.preflight(cfg),/Could not verify/,'source pin cannot change during validation');

const actions=[];
let confirmCalled=false,rejection='Output dimensions must preserve the original image aspect.';
const originalWindow=globalThis.window;
globalThis.window={confirm(){confirmCalled=true;return false;}};
const fixture={
 $(id){return id==='bar'?{removeAttribute(){}}:{};}, message(msg){if(msg)actions.push(msg);},render(){},
 modelReady:true,models:[{id:'openai_flareedit',ready:true,provider:'openai',apiModel:'gpt-image-2.6-flare'}],
 config(){return edit('openai_flareedit');},
 imageArea:{async prepare(){actions.push('prepare');return edit().edit_area;}},
 imageLayers:{async preflight(config){actions.push('preflight');assert.deepEqual(config.image_delivery_size,{width:1920,height:1080});if(rejection)throw Error(rejection);}},
 outputSettings:{openAI:{enabled:true,async refresh(){actions.push('provider refresh');}}},
 browserConnection:{connected(){actions.push('authenticated');return true;}},
 async imageGraph(){actions.push('graph built');return {};},
};
try{
 await CreativeWorkspace.prototype.generate.call(fixture);
 assert.deepEqual(actions,['prepare','preflight',rejection]);
 assert.equal(confirmCalled,false,'invalid result cannot even reach provider confirmation');
 assert.equal(fixture.submitting,false);
 rejection='';
 actions.length=0;
 await CreativeWorkspace.prototype.generate.call(fixture);
 assert.deepEqual(actions,['prepare','preflight','provider refresh','authenticated','graph built','Cancelled. Nothing was sent to the provider.']);
 assert.equal(confirmCalled,true,'valid preflight can continue to the existing explicit provider confirmation');
} finally{globalThis.window=originalWindow;}

let activated=false,accepted=false;
const previous={file:{filename:'approved-composite.png'}};
const pollJob={config:cfg,id:'missing-layer'};
const pollFixture={
 job:pollJob,items:[previous],selectedImage:0,async fetch(){
  return {[pollJob.id]:{status:{completed:true,status_str:'success'},outputs:{save:{images:[{filename:'derived-small.png',type:'output'}]}}}};
 },
 imageLayers:{async accept(){accepted=true;}},
 message(text){this.notice=text;}, stopPolling(){}, save(){},renderGallery(){},render(){},activateImageResult(){activated=true;},
};
await CreativeWorkspace.prototype.poll.call(pollFixture);
assert.equal(activated,false);
assert.equal(accepted,false,'shipping derivative cannot silently stand in for missing source-sized layer');
assert.equal(pollFixture.items[pollFixture.selectedImage],previous);
assert.match(pollFixture.notice,/no source-sized edit layer/);
console.log('Image layers fail before provider/queue and preserve the owned source, mask and exact selected feather.');
