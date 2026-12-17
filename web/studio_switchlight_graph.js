// Open the exact cleaned graph in its own native Comfy editor tab.
export async function openSwitchLightGraph(app,studio){
  if(studio.aeSession)throw Error('Open SwitchLight in standalone ComfyUI, not in an After Effects handoff.');
  const service=app?.extensionManager?.workflow,original=service?.activeWorkflow;
  if(!original?.path||!service?.openWorkflows?.some(item=>item.path===original.path)||typeof app.handleFile!=='function')
    throw Error('Open a ComfyUI workflow tab first. SwitchLight will not replace an untracked graph.');
  const result=await fetch(new URL('./assets/switchlight-passes-template.json',import.meta.url),{credentials:'same-origin',redirect:'error'});
  if(!result.ok)throw Error('The SwitchLight graph file is missing.');
  await app.handleFile(new File([await result.blob()],'SwitchLight passes '+crypto.randomUUID().slice(0,8)+'.json',{type:'application/json'}));
  for(let i=0;i<50&&service.activeWorkflow?.path===original.path;i++)await new Promise(resolve=>setTimeout(resolve,20));
  if(!service.openWorkflows.some(item=>item.path===original.path)||!service.activeWorkflow?.path||service.activeWorkflow.path===original.path)
    throw Error('ComfyUI did not confirm a separate SwitchLight tab.');
  studio.showComfyGraph();
}
