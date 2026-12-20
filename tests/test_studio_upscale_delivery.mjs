import assert from 'node:assert/strict';
import {UpscaleWorkspace} from '../web/studio_upscale.js';
import {UPSCALE_MODELS} from '../web/studio_upscale_recipes.js';

const model='ltx25_hdr_refine_x2', recipe=UPSCALE_MODELS[model];
const info=Object.fromEntries([...recipe.nodes,'CreateVideo'].map(name=>[name,{}]));
for(const [node,key,file] of [['VAELoader','vae_name',recipe.vae],...recipe.weights]){
  info[node]={input:{required:{[key]:[[file]]}}};
}
const workspace={model,models:UPSCALE_MODELS,modelInfo:info,modelDownloads:{setMissingContext(){}}};
function check(output){
  workspace.refineOutput=output;
  UpscaleWorkspace.prototype.updateAvailability.call(workspace);
  return workspace.availability;
}

const hdrWriters=['ZuraHDRSaveProRes4444','ZuraHDRPackageACEScct','ZuraHDRSaveExactRate'];
for(const name of hdrWriters)delete info[name];
info.ZuraSaveProRes4444={};
assert.equal(check('sdr').ready,true);
assert.deepEqual(check('hdr').missing.sort(),[...hdrWriters].sort());

for(const name of hdrWriters)info[name]={};
delete info.ZuraSaveProRes4444;
assert.equal(check('hdr').ready,true);
assert.deepEqual(check('sdr').missing,['ZuraSaveProRes4444']);
