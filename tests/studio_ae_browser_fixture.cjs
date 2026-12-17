const http=require('node:http'),fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||path.join(require('node:os').homedir(),'.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/playwright'));
const root=path.resolve(__dirname,'..'),out=process.env.STUDIO_FIXTURE_OUTPUT||path.join(root,'outputs','studio-ae-ui');fs.mkdirSync(out,{recursive:true});
const bootstrap=`<!doctype html><meta charset="utf-8"><title>Studio AE bridge fixture</title><script type="module">import {app} from '/scripts/app.js';import {openZuraStudio} from '/extensions/zura/studio.js';window.openStudio=openZuraStudio;for(const e of app.extensions)await e.setup?.();window.fixtureReady=true;</script>`;
const app=`export const app={extensions:[],registerExtension(e){this.extensions.push(e)},graph:{serialize(){return {nodes:[]}}},canvas:null};`;
const api=`export const api={apiURL:p=>p,addEventListener(){},removeEventListener(){},async fetchApi(p,o){let b={};if(p.endsWith('/sessions'))b={id:'fixture',comfyOrigin:location.origin,capability:'${'a'.repeat(64)}',context:{target:{label:'Foreground plate'},range:{label:'Frames 0–47'},source:{width:1920,height:1080,frameCount:48}}};else if(p.endsWith('/source'))return {ok:false,json:async()=>({error:'Source preparation pending. Try again from After Effects'})};else if(p==='/zura/studio/output-settings')b={folder:'ComfyUI/output/zura'};else if(p==='/zura/studio/projects')b=[];else if(p==='/zura/studio/model-downloads')b={models:[]};else if(p==='/zura/studio/status')b={engine_ready:{},opening_models:{},max_reference_images:3};return {ok:true,status:200,json:async()=>b};}};`;
const server=http.createServer((req,res)=>{const url=new URL(req.url,'http://local'),p=url.pathname;if(p==='/')return res.end(bootstrap);if(p==='/favicon.ico'){res.writeHead(204);return res.end();}res.setHeader('Content-Type','text/javascript');if(p==='/scripts/app.js')return res.end(app);if(p==='/scripts/api.js')return res.end(api);if(!p.startsWith('/extensions/zura/')){res.writeHead(404);return res.end();}const file=path.resolve(root,'web',p.slice('/extensions/zura/'.length));if(!file.startsWith(path.join(root,'web')+path.sep)||!fs.existsSync(file)){res.writeHead(404);return res.end();}res.setHeader('Content-Type',({'.js':'text/javascript','.mjs':'text/javascript','.json':'application/json','.css':'text/css','.png':'image/png','.woff2':'font/woff2'})[path.extname(file)]||'application/octet-stream');fs.createReadStream(file).pipe(res);});
(async()=>{await new Promise(r=>server.listen(0,'127.0.0.1',r));const browser=await chromium.launch({headless:true,executablePath:process.env.CHROME_EXECUTABLE||path.join(process.env.ProgramFiles||'C:/Program Files','Google/Chrome/Application/chrome.exe')});try{const page=await browser.newPage({viewport:{width:1500,height:900}}),errors=[];page.on('response',response=>{
  if(response.status()>=400)errors.push(response.status()+' '+new URL(response.url()).pathname);
});
page.on('pageerror',e=>{errors.push(e.message);console.error('browser:',e.stack||e.message)});page.on('console',m=>{if(m.type()==='error')console.error('console:',m.text(),m.location().url)});const fragment=Buffer.from(JSON.stringify({broker:'http://127.0.0.1:6553/studio-bridge/'+'b'.repeat(32),token:'a'.repeat(64)})).toString('base64url');const base=`http://127.0.0.1:${server.address().port}/`;await page.goto(base+'?zura=1#comfylink='+fragment);await page.waitForFunction(()=>window.fixtureReady,{timeout:15000});assert.equal(await page.evaluate(()=>location.hash),'');assert.equal(await page.locator('#genj-studio').getAttribute('data-workspace'),'home');assert.equal(await page.locator('.zc-ae-session').count(),1);if(!fs.existsSync(path.join(out,'01-ae-chooser.png')))await page.screenshot({path:path.join(out,'01-ae-chooser.png')});await page.locator('.zc-nav [data-space=video]').click();await page.waitForFunction(()=>document.querySelector('.zc-ae-status')?.textContent.includes('pending'));await page.getByLabel('Video workflow: Character replacement', {exact:true}).click();await page.getByRole('dialog',{name:'Choose a video mode'}).waitFor({state:'visible'});await page.waitForTimeout(160);const picker=page.getByRole('dialog',{name:'Choose a video mode'});
const buttons=picker.locator('button[data-workflow]');
const expected=await page.evaluate(async()=>{
  const {VIDEO_WORKFLOWS}=await import('/extensions/zura/studio_composer.js');
  return VIDEO_WORKFLOWS.map(([id])=>id).sort();
});
assert.deepEqual(await buttons.evaluateAll(items=>items.map(item=>item.dataset.workflow).sort()),expected);
for(const button of await buttons.all()){
  await button.scrollIntoViewIfNeeded();
  assert.equal(await button.evaluate(element=>{
    const bounds=element.getBoundingClientRect();
    const target=document.elementFromPoint(bounds.x+bounds.width/2,bounds.y+bounds.height/2);
    return element.contains(target);
  }),true,'Every declared video mode is reachable in the picker');
}
await buttons.first().scrollIntoViewIfNeeded();
if(!fs.existsSync(path.join(out,'02-ae-mode-selector.png')))await page.screenshot({path:path.join(out,'02-ae-mode-selector.png')});await page.keyboard.press('Escape');await page.evaluate(async()=>{const studio=await window.openStudio();studio.creative.outputSettings.preferSourcePrecision(32);if(studio.creative.outputSettings.exrStorage('acescg_exr')!=='float32'||studio.creative.outputSettings.exrStorage('hlg_video')!=='half')throw Error('AE EXR precision preference failed');if(JSON.parse(JSON.stringify(studio.configBody({ltx_output:'acescg_exr'}))).config.exr_storage!=='float32')throw Error('Main config payload lost FLOAT');const previousSource=studio.source,previousConfig=studio.config;studio.source={id:'fixture-native-source'};studio.config={...studio.config,ltx_output:'acescg_exr'};if(JSON.parse(JSON.stringify(studio.projectBody())).config.exr_storage!=='float32')throw Error('Main project payload lost FLOAT');studio.source=previousSource;studio.config=previousConfig;});await page.locator('.zc-output-settings>summary').click();await page.getByText('File settings',{exact:true}).click();await page.getByLabel('EXR precision',{exact:true}).selectOption('float32');assert.equal(await page.getByLabel('EXR precision',{exact:true}).inputValue(),'float32');if(!fs.existsSync(path.join(out,'05-exr-advanced-verified.png')))await page.screenshot({path:path.join(out,'05-exr-advanced-verified.png')});await page.locator('[data-ae-leave]').click();await page.waitForFunction(()=>!document.querySelector('.zc-ae-session')&&document.querySelector('#genj-studio'));assert.equal(await page.locator('.zc-ae-session').count(),0);if(!fs.existsSync(path.join(out,'03-normal-after-exit.png')))await page.screenshot({path:path.join(out,'03-normal-after-exit.png')});assert.equal(await page.getByLabel('EXR precision',{exact:true}).inputValue(),'half');await page.evaluate(async()=>{const studio=await window.openStudio();if(studio.configBody({ltx_output:'acescg_exr'}).config.exr_storage!=='half')throw Error('Normal main payload changed default');});await page.reload();await page.waitForFunction(()=>window.fixtureReady);assert.equal(await page.locator('.zc-ae-session').count(),0);assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.includes('capability')||k.includes('comfylink'))),false);for(const viewport of [{width:640,height:720},{width:390,height:850}]){
  await page.setViewportSize(viewport);
  await page.locator('.zc-nav [data-space=image]').click();
  const actionsFit=await page.locator('.gs-top-actions').evaluate(actions=>{
    const settings=actions.querySelector('.zc-output-settings>summary').getBoundingClientRect();
    const close=actions.querySelector('#gs-close').getBoundingClientRect();
    return close.right<=innerWidth&&close.top<settings.bottom;
  });
  assert.equal(actionsFit,true,'Close Studio fits on the same row as Settings');
  await page.locator('.zc-nav [data-space=video]').click();
  await page.locator('details:has(> #zc-video-task)>summary').click();
  await page.getByRole('dialog',{name:'Choose a video mode'}).locator('[data-workflow=director]').click();
  const director=page.locator('.zdir-page');
  const reachable=await director.evaluate(panel=>{
    const stage=panel.querySelector('.zdir-stage').getBoundingClientRect();
    const empty=panel.querySelector('.zdir-empty').getBoundingClientRect();
    const timeline=panel.querySelector('.zdir-timeline');
    return empty.top>=stage.top&&empty.bottom<=stage.bottom&&timeline.scrollHeight<=timeline.clientHeight+1;
  });
  assert.equal(reachable,true,'The Director empty state and timeline fit without clipping');
  await director.locator('#zdir-generate').scrollIntoViewIfNeeded();
}
assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,screenshots:4,checks:['real Studio module + native CSS','fragment cleared','AE home chooser','all declared video modes reachable','compact header and Director layout','source error leaves exit available','immediate exit','reload normal','advanced EXR precision selectable','AE32 EXR preference only','normal HALF restored','actual main project/config FLOAT and normal HALF JSON'],out}));}finally{await browser.close();server.close();}})().catch(error=>{console.error(error);server.close();process.exitCode=1;});
