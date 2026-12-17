import {runStudioVMInContext} from './studio_vm_fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

// Exercise the actual public entry without booting Comfy's frontend runtime.
const code=fs.readFileSync(new URL('../web/studio.js',import.meta.url),'utf8');
const start=code.indexOf('export async function openZuraStudio(');
const entry=code.slice(start,code.indexOf('\n}',start)+2).replace('export ','');
let opens=0;const modes=[];
let returns=0;
const studio={container:{isConnected:false},async open(){opens++;this.container.isConnected=true;},returnFromGraph(){returns++;},creative:{show:mode=>modes.push(mode)}};
const context=vm.createContext({registeredStudio:studio});runStudioVMInContext(entry,context);
assert.equal(await context.openZuraStudio('paintout'),studio);
assert.deepEqual(modes,['paintout']);assert.equal(opens,1);
await context.openZuraStudio();assert.equal(opens,1,'Opening the connected shell must not reload the active project');
assert.equal(returns,1,'An already-open Studio can return from Graph View');
await context.openZuraStudio({command:'zura.studio.open'});
await context.openZuraStudio('unknown');assert.deepEqual(modes,['paintout'],'Command arguments cannot hide every workspace');
studio.container.isConnected=false;await context.openZuraStudio('paintout');assert.equal(opens,2);
for(const id of ['upscale','interpolation','extend_length']){
  await context.openZuraStudio(id);
  assert.equal(modes.at(-1),id,'The public workspace link opens '+id);
}

let registrations=0;const calls=[];
const paintoutEntry=fs.readFileSync(new URL('../web/paintout_studio/paintout_app.js',import.meta.url),'utf8').replace(/^import .*;\r?\n/gm,'').replace('export function','function');
const compatibility=vm.createContext({app:{registerExtension:()=>registrations++},openZuraStudio:mode=>calls.push(mode)});
vm.runInContext(paintoutEntry,compatibility);compatibility.openPaintout();
assert.deepEqual(calls,['paintout'],'Old imports enter the main shell');
assert.equal(registrations,0,'The compatibility module does not register a second app or menu');
console.log('PASS unified shell entry, retained active project, close/reopen and safe Comfy command arguments.');
