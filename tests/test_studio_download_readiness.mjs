import assert from 'node:assert/strict';
import test from 'node:test';
import {StudioModelDownloads} from '../web/studio_model_download.js';

test('Check setup respects workflow readiness beyond the listed files and nodes',async()=>{
  const fields=new Map();
  const quick={querySelector(key){
    if(!fields.has(key))fields.set(key,{removeAttribute(){}});
    return fields.get(key);
  }};
  const setup=Object.assign(Object.create(StudioModelDownloads.prototype),{
    quick,quickStorage:{root:{}},quickAccess:{},progress:{},packages:[{id:'fixture',files:[]}],
    select:{value:'fixture'},render(){},renderQuickRequirements(){},syncPickers(){},async load(){},
    async onInstalled(){this.setContext(context);}
  });
  // The base model is installed but the selected enhancement is still unavailable.
  let context={route:'h3',ready:false,files:[{filename:'base.safetensors',ready:true}],missingNodes:[]};
  setup.setContext(context);
  const status=()=>quick.querySelector('[data-quick-status]').textContent;
  const summary=()=>quick.querySelector('[data-quick-size]').textContent;
  await setup.checkSetup();
  assert.doesNotMatch(status(),/Setup complete|is ready/);
  assert.doesNotMatch(summary(),/all required .* available/i);
  assert.equal(quick.hidden,false);

  context={...context,ready:true};
  await setup.checkSetup();
  assert.match(status(),/Setup complete/);
  setup.setContext({...context,ready:false});
  assert.doesNotMatch(status(),/Setup complete/);

  context={...context,ready:false,missingNodes:['MissingNode']};
  await setup.checkSetup();
  assert.match(status(),/Still missing: 1 required feature/);
});
