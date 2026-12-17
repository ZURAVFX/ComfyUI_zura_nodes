import assert from 'node:assert/strict';
import {captureResultExports,paintoutExportLinks} from '../web/studio_result_exports.js';
import {paintoutOutputRoles} from '../web/paintout_studio/paintout_outputs.js';

const file=(filename,subfolder='repair')=>({filename,subfolder,type:'output'});
const previous=[{role:'mask',file:file('repair_mask.mov')},{role:'mask_sequence',file:file('repair_mask_png16.zip')},
  {role:'exr',file:file('render_exr.zip')},{role:'image',file:file('frame.png')}];
const movie={...file('paintout_ProRes4444.mov','hdr'),colour:{encoding:'acescg',sceneLinear:true},clippedSamples:27682};
const final={role:'exr',file:file('render_exr.zip','hdr')};
for(const withArchive of [true,false]){
  const output={zura_exports:withArchive?[final]:[]};
  const result={files:[movie],config:{outputMode:withArchive?'EXR + HLG video':'HLG video'},exports:captureResultExports(output,previous)};
  const links=paintoutExportLinks(result);
  assert.deepEqual(links.filter(x=>x.role==='exr').map(x=>x.file),withArchive?[final.file]:[]);
  assert.deepEqual(paintoutOutputRoles(result).master,withArchive?final.file:movie);
  assert.equal(links.find(x=>x.role==='video').file,movie);
  assert.match(links.find(x=>x.role==='video').label,/working RGB.*clipped/);
  assert.deepEqual(links.filter(x=>x.role.startsWith('mask')).map(x=>x.file),previous.slice(0,2).map(x=>x.file));
  assert(!links.some(x=>x.role==='image'));
}
