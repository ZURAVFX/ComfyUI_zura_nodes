import assert from 'node:assert/strict';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {captureResultExports,paintoutExportLinks,createResultExportRow,renderPaintoutResultExports} from '../web/studio_result_exports.js';
import {paintoutOutputRoles} from '../web/paintout_studio/paintout_outputs.js';

const file=(filename,subfolder='repair')=>({filename,subfolder,type:'output'});
const previous=[{role:'mask',file:file('repair_mask.mov')},{role:'mask_sequence',file:file('repair_mask_png16.zip')},
  {role:'exr',file:file('render_exr.zip')},{role:'image',file:file('frame.png')}];
const movie={...file('paintout_ProRes4444.mov','hdr'),colour:{encoding:'acescg',sceneLinear:true},clippedSamples:27682};
const final={role:'exr',file:file('render_exr.zip','hdr')};
const {document}=parseHTML("<html><head></head><body></body></html>");
for(const withArchive of [true,false]){
  const output={zura_exports:withArchive?[final]:[]};
  const result={files:[movie,file('motion_preview_SDR.mp4','hdr')],config:{outputMode:withArchive?'EXR + HLG video':'HLG video'},exports:captureResultExports(output,previous)};
  const links=paintoutExportLinks(result);
  assert.deepEqual(links.filter(x=>x.role==='exr').map(x=>x.file),withArchive?[final.file]:[]);
  assert.deepEqual(paintoutOutputRoles(result).master,withArchive?final.file:movie);
  assert.equal(links.find(x=>x.role==='video').file,movie);
  const row=createResultExportRow(document);
  renderPaintoutResultExports(row,{apiURL:p=>p},result);
  if(withArchive){
    assert.deepEqual(links.slice(0,2).map(x=>x.label),['Save HDR master · Float EXR','Save ProRes companion (clipped)']);
    assert.equal(row.querySelector('a').download,final.file.filename);
    const warning=row.querySelector('.zc-result-export-warning');
    assert(warning&&!warning.hidden);
    assert.equal(warning.textContent,'ProRes clips highlights; use the float EXR master for HDR finishing. On-screen preview is SDR.');
    renderPaintoutResultExports(row,{apiURL:p=>p},{...result,files:[{...movie,clippedSamples:0}]});
    assert.equal(row.querySelector('.zc-result-export-warning'),null);
  }else{
    assert.match(links.find(x=>x.role==='video').label,/working RGB.*clipped/);
    assert.equal(row.querySelector('.zc-result-export-warning'),null);
  }
  assert.deepEqual(links.filter(x=>x.role.startsWith('mask')).map(x=>x.file),previous.slice(0,2).map(x=>x.file));
  assert(!links.some(x=>x.role==='image'));
}
