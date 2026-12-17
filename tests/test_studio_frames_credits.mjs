import assert from 'node:assert/strict';
import {setImmediate as settle} from 'node:timers/promises';
import {parseHTML} from '../../ui-check/node_modules/linkedom/esm/index.js';
import {FrameVideoWorkspace} from '../web/studio_frames.js';
import {frameCreditPlan} from '../web/studio_frames_credits.js';
import {memoryStorage} from '../web/studio_storage.js';
import {ltxCreditSizes} from '../web/director_ltx_credits.js';

const first={file:'zura_frames/start.png',filename:'start.png',subfolder:'zura_frames',width:1344,height:768};
const last={...first,file:'zura_frames/end.png',filename:'end.png'};
const sample={first,last,engine:'h3',fps:24,frames:120,seed:42,hdrOutput:'sdr',cloudResolution:'480p',prompt:'A rising moon'};
const types=['ComfyCloudMiniMaxH3ImageToVideoNode','ComfyCloudMiniMaxH3FirstLastFrameToVideoNode','LtxApi25ImageToVideo','LoadImage','ImageFromBatch','SaveVideo'];
const info={LoadImage:{},ImageFromBatch:{},SaveVideo:{output_node:true}};
for(const type of types.slice(0,2))info[type]={
  api_node:true,python_module:'comfy_api_nodes.nodes_comfy_cloud',output:['VIDEO'],
  description:'$0.001295/GPU-second (0.27 credits)',
  input:{required:{first_frame:['IMAGE'],prompt:['STRING'],seed:['INT'],resolution:['COMBO',{options:['480p','720p']}],
    aspect_ratio:['COMBO',{options:['16:9','9:16']}],duration_seconds:['INT',{min:5,max:15}]},optional:{last_frame:['IMAGE']}}
};
let live;
if(process.env.STUDIO_TEST_CLEAN_PORT){
  const port=Number(process.env.STUDIO_TEST_CLEAN_PORT);
  assert.ok(Number.isInteger(port)&&port>0&&port<65536);
  live=Object.assign({},...await Promise.all(types.map(async type=>{
    const response=await fetch('http://127.0.0.1:'+port+'/object_info/'+type,{redirect:'error'});
    assert.ok(response.ok);return response.json();
  })));
  if(live.LtxApi25ImageToVideo){
    const sizes=ltxCreditSizes(live);
    assert.ok(sizes.length);
    for(const cloudResolution of sizes){
      const portrait=cloudResolution.includes('720x1280')||cloudResolution.includes('1080x1920')||
        cloudResolution.includes('1440x2560')||cloudResolution.includes('2160x3840');
      const orient=f=>portrait?{...f,width:768,height:1344}:f;
      for(const ending of [null,orient(last)]){
        const graph=frameCreditPlan({...sample,engine:'ltx',cloudResolution,first:orient(first),last:ending},live).graph;
        assert.equal(graph.render.class_type,'LtxApi25ImageToVideo');
        assert.equal(graph.read0.inputs.image,first.file);
        assert.equal(graph.read1?.inputs.image,ending?.file);
        assert.equal(graph.render.inputs['model.duration'],'5');
        assert.equal(graph.render.inputs['model.fps'],'24');
      }
    }
    console.log('LTX hosted frame graph checks:',sizes.length*2);
  }
  if(live[types[0]]&&live[types[1]])for(const cloudResolution of ['480p','720p'])for(const ending of [null,last]){
    const graph=frameCreditPlan({...sample,cloudResolution,last:ending},live).graph;
    assert.equal(graph.render.class_type,types[ending?1:0]);
    assert.equal(graph.read0.inputs.image,first.file);
    assert.equal(graph.read1?.inputs.image,ending?.file);
  }
}
assert.equal(frameCreditPlan(sample,info).graph.render.class_type,types[1]);
assert.equal(frameCreditPlan({...sample,last:null},info).graph.render.class_type,types[0]);
assert.equal(frameCreditPlan({...sample,first:last,last:first},info).graph.read0.inputs.image,last.file);
for(const patch of [
  {first:null},{first:{...first,file:'zura_director/start.png',subfolder:'zura_director'}},
  {last:{...last,file:'zura_frames/../end.png',filename:'../end.png'}},{last:{...last,filename:'different.png'}},
  {last:{...last,width:700}},{audioEnabled:true},{audio:{file:'reference.wav'}},{first:{...first,asset_kind:'hdr_endpoint'}},
  {engine:'wan'},{custom_loras:[{}]},{twoStage:true},{fast:true},{sizePreset:'custom'},{hdrOutput:'exr'},
  {frames:101},{frames:121},{frames:384},{fps:25},{prompt:''},{cloudResolution:'1080p'}
])assert.throws(()=>frameCreditPlan({...sample,...patch},info),JSON.stringify(patch));

const {window,document}=parseHTML('<html><body></body></html>');
Object.defineProperty(window.HTMLSelectElement.prototype,'value',{configurable:true,get(){return this.querySelector('option[selected]')?.value||this.querySelector('option')?.value||'';},set(v){for(const opt of this.options)opt.toggleAttribute('selected',opt.value===String(v));}});
Object.defineProperty(window.HTMLInputElement.prototype,'checked',{configurable:true,get(){return this.hasAttribute('checked');},set(v){this.toggleAttribute('checked',!!v);}});
window.HTMLElement.prototype.pause=()=>{};
window.HTMLElement.prototype.showModal=function(){this.open=true;};
window.HTMLElement.prototype.close=function(v){this.returnValue=v;this.open=false;this.dispatchEvent(new window.Event('close'));};
const localStorage=memoryStorage();
Object.assign(globalThis,{window,document,localStorage,location:new URL('http://127.0.0.1:8188/')});
let signed='',posts=[],history={},queue={queue_pending:[],queue_running:[]},signins=0;
const api={apiURL:path=>'/api'+path,clientId:'test',addEventListener(){},
  getRequestAuthHeaders:async()=>signed?{Authorization:'Bearer '+signed}:{},
  async fetchApi(path,options){assert.equal(path,'/prompt');posts.push(JSON.parse(options.body));throw Error('Dropped response');}};
const owner={api,studio:{host:{kind:'comfy'}},app:{},root:document.body,sharedSetup:{sync(){},signInToComfy(){signins++;}},
  async fetch(path){
    if(path.startsWith('/object_info/')){const name=path.split('/').at(-1);return {[name]:info[name]};}
    if(path==='/queue')return queue;
    if(path.startsWith('/history'))return history;
    if(path.includes('model-downloads'))return {models:[]};
    return {};
  }};
const ui=new FrameVideoWorkspace(owner);
ui.assets={first,last};ui.$('prompt').value=sample.prompt;
ui.startPolling=()=>{};
ui.availability={ready:false,missing:['local-checkpoint']};
const oldLength=ui.config().frames;
await ui.setFrameCloud(true);
assert.equal(ui.creditStatus().signIn,true);
await ui.generate();assert.equal(signins,1);
assert.equal(ui.$('generate').textContent,'Sign in to Comfy');
signed='fixture';await ui.checkCreditSession();
assert.equal(ui.creditStatus().state,'ready');
assert.equal(ui.$('generate').disabled,false);
assert.equal(ui.creditConfig().frames,120);
assert.equal(ui.$('length').closest('label').hidden,true);
assert.equal(ui.$('model-downloads').hidden,true);
ui.$('cloud-length').value='9';ui.$('cloud-length').onchange();
assert.equal(ui.creditConfig().frames,216);
ui.setFrameCloud(false);
assert.equal(ui.config().frames,oldLength);
assert.equal(ui.$('length').closest('label').hidden,false);
await ui.setFrameCloud(true);
assert.equal(ui.creditConfig().frames,216);
let confirmation=ui.generate();await settle();
const select=index=>document.querySelector('dialog').querySelectorAll('button')[index].click();
assert.equal(posts.length,0);
select(0);await confirmation;assert.equal(posts.length,0);
confirmation=ui.generate();await settle();
signed='other';select(1);await confirmation;assert.equal(posts.length,0);
assert.equal(ui.creditSession,false);
await ui.checkCreditSession();
confirmation=ui.generate();await settle();await ui.generate();
assert.equal(document.querySelectorAll('dialog').length,1);
select(1);await confirmation;
assert.equal(posts.length,1);
assert.equal(posts[0].prompt.read0.inputs.image,first.file);
assert.equal(posts[0].prompt.read1.inputs.image,last.file);
assert.equal(posts[0].prompt.render.inputs.duration_seconds,9);
const request=ui.pendingSubmission.requestId;
assert.equal(request,posts[0].prompt_id);
assert.doesNotMatch(localStorage.getItem('zura-first-last-v1'),/Bearer|auth_token_comfy_org/);
await ui.poll();await ui.generate();assert.equal(posts.length,1);
ui.close();
const restored=new FrameVideoWorkspace({...owner,root:document.createElement('section')});
assert.equal(restored.creditMode,true);
queue.queue_running=[[0,request]];
await restored.poll();assert.equal(restored.job.id,request);
assert.equal(restored.pendingSubmission,null);
history[request]={status:{completed:true},outputs:{save:{images:[{filename:'shot.mp4',type:'output',subfolder:'zura/first_last',metadata:{fps:24,frame_count:217,duration:217/24}}]}}};
await restored.poll();
assert.equal(restored.items.length,1);
assert.equal(restored.items[0].config.frames,216);
assert.match(restored.$('takes').innerHTML,/217 frames · 24 fps · 9.04 s · 216 requested/);
assert.match(restored.$('delivered').textContent,/217 frames/);
assert.equal(restored.items[0].config.comfyCredits,true);
assert.equal(restored.job,null);assert.equal(posts.length,1);
restored.close();
console.log('First & last native cloud sign-in, prompt and both stills, unsupported settings, review, recovery, history and local draft passed.');
