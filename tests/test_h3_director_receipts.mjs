import assert from 'node:assert/strict';
import {directorLocalAvailability,StudioModelDownloads} from '../web/studio_model_download.js';
const filename='minimax_h3_video_vae_int8_convrot.safetensors';
const file={filename,folder:'vae',installed:true,size_bytes:2811065184};
const dl=Object.assign(Object.create(StudioModelDownloads.prototype),{catalogueVerified:true,packages:[{id:'h3_first_last',files:[file]}]});
const check=(names=[filename],ready=true)=>directorLocalAvailability({ready},dl,{VAELoader:{input:{required:{vae_name:[names]}}}});
const key='h3_director_local';
assert.equal(check().ready,false);
for(const label of ['Kijai INT8 (experimental)','Comfy-Org INT8']){
  file.director_vae={loader_name:filename,label,sha256:"test receipt"};
  assert.equal(check().ready,true);
  assert.ok(check().variantLabel.includes(label));
  assert.equal(check([filename],false).ready,false);
  assert.equal(check(['x/'+filename]).ready,false);
  assert.equal(dl.planForOption(key).bytes,0);
  assert.equal(dl.planForOption(key).ready,true);
}
dl.catalogueVerified=false;
assert.equal(check().ready,false);
dl.catalogueVerified=true;
Object.assign(file,{installed:false,incomplete:true,director_vae:null});
assert.equal(check().ready,false);
assert.equal(dl.planForOption(key,{readyOverride:true,statusFiles:[{filename,ready:true}]}).blocked,true);
assert.equal(dl.planForOption(key,{provider:true}).ready,true);
await dl.installOption(key);
file.incomplete=false;
assert.equal(dl.planForOption(key).bytes,file.size_bytes);
assert.equal(dl.planForOption(key).blocked,false);
console.log("PASS: local receipts, missing nodes, mismatches, cloud independent, stale setup and blocked install");
