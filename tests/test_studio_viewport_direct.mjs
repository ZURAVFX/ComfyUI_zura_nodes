import {runStudioVMInContext} from './studio_vm_fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import {clipLength,recoverClipLength} from '../web/studio_length.js';
const code=fs.readFileSync(new URL('../web/studio_core.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace(/^export /gm,'').split('app.registerExtension({')[0];
let response;
const context={clipLength,recoverClipLength,localStorage:{setItem(){},removeItem(){}},api:{fetchApi:async()=>({ok:true,json:async()=>response})}};
vm.createContext(context);runStudioVMInContext(code+'\nthis.Studio=ArtistStudio;',context);
function ui(phase='review'){
  const value=Object.create(context.Studio.prototype);
  Object.assign(value,{config:{workflow_mode:'viewport',engine:'h3',h3_viewport_direct:true,length_mode:'custom',duration:2,start:0},lookMode:'build',references:[{id:'ref'}],source:{id:'source',duration:15},resetEpoch:0,busy:false,project:{id:'project',phase,review:'review',prepared_key:'approved',approval:phase==='review'?null:'approved'},$:()=>({value:'original'}),readConfig(){return this.config;},perform:fn=>fn(0),syncForm(){},render(){}});
  response=value.project;return value;
}
for(const phase of ['new','review','approved']){
  const value=ui(phase),actions=[];value.run=async stage=>actions.push(stage);
  if(phase==='new')Object.assign(value.project,{review:null,prepared_key:null,approval:null});
  await value.primaryRecipe();
  assert.deepEqual(actions,['h3'],`Generate queues H3 directly for a ${phase} viewport shot`);
  assert.equal(value.appearanceReferenceLimit(),9);
  assert.equal(value.projectBody().look_mode,'build');assert.equal(value.projectBody().config.h3_viewport_direct,true);
}
{
  const value=ui('new'),actions=[];
  value.config.h3_viewport_direct=false;value.run=async stage=>actions.push(stage);
  await value.primaryRecipe();
  assert.deepEqual(actions,['create_look'],'The explicit starting-frame route still builds its image');
}
const value=ui();value.config.h3_viewport_direct=false;value.selectWorkflow();
assert.equal(value.directViewport(),true,'Entering viewport recommends the proven direct route');
assert.equal(value.config.h3_viewport_recipe,'footage');
assert.equal(value.config.length_mode,'original');
assert.equal(value.hasLook(),false,'Still references cannot stand in for the required footage');
value.viewportFootage={id:'footage'};
assert.equal(value.hasLook(),true);
assert.equal(value.projectBody().references.length,0);
assert.equal(value.projectBody().starting_image,undefined);
value.config.h3_viewport_recipe='legacy';
value.config.workflow_mode='relight';assert.equal(value.directViewport(),false);
value.config.workflow_mode='viewport';value.lookMode='ready';assert.equal(value.directViewport(),false,'An explicit finished frame retains its own path');
value.lookMode='build';value.config.h3_viewport_direct=false;assert.equal(value.directViewport(),false,'Restored explicit build choices remain build choices');
console.log('Direct H3 viewport queues the render on the first Generate click and supports nine references.');
