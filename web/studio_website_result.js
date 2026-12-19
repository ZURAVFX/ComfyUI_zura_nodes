/** Local, user-initiated handoff if the website does not accept the connector.
 * The browser stays in charge of the account. Never send a prompt or file here.
 */
export class WebsiteResult {
  constructor(owner,host){
    this.owner=owner;
    const doc=host.ownerDocument;
    this.panel=doc.createElement('div');
    this.panel.className='zc-website-return';
    this.panel.hidden=true;
    this.panel.innerHTML='<p></p><div><button type="button">Copy prompt</button><a download>Save main image</a><button type="button">Import result</button><input type="file" hidden accept="image/jpeg,image/png,image/webp"></div><small role="status"></small>';
    host.append(this.panel);
    this.help=this.panel.querySelector('p');
    this.note=this.panel.querySelector('small');
    this.download=this.panel.querySelector('a');
    this.file=this.panel.querySelector('input');
    [this.copy,this.pick]=this.panel.querySelectorAll('button');
    this.copy.onclick=async()=>{
      const text=owner.$('prompt').value.trim();
      if(!text){this.note.textContent='Write a prompt first.';return;}
      try{await navigator.clipboard.writeText(text);this.note.textContent='Prompt copied. Paste it in the website tab.';}
      catch{this.note.textContent='Select the prompt and press Ctrl+C or ⌘C to copy it.';}
    };
    this.pick.onclick=()=>{this.file.value='';this.file.click();};
    this.file.onchange=()=>this.import(this.file.files?.[0]);
    this.panel.ondragover=e=>{if(e.dataTransfer?.types?.includes('Files')){e.preventDefault();e.stopPropagation();}};
    this.panel.ondrop=e=>{e.preventDefault();e.stopPropagation();this.import(e.dataTransfer?.files?.[0]);};
  }
  sync(model,status,busy){
    const o=this.owner;
    const supported=o.mode==='image'&&o.imageIntent!=='hdri'&&!o.rippleImage?.request&&!o.outpaintGuide?.request&&!o.studio?.aeSession;
    this.panel.hidden=!supported||status.state!=='error'||!['gemini','chatgpt'].includes(model.provider);
    if(this.panel.hidden)return;
    const label=model.provider==='gemini'?'Gemini':'ChatGPT';
    const editing=o.imageOperation==='edit';
    const main=editing&&!o.editMainMissing&&o.references?.[0];
    const key=model.id+'/'+(main?.file||'');
    if(this.key!==key){this.key=key;this.note.textContent='';}
    this.copy.disabled=this.pick.disabled=busy||!!o.imageLayers?.busy;
    this.help.textContent='Use '+label+' in your browser. Paste your prompt'+(editing?' and attach the main image':'')+', then drop the downloaded result here'+(editing?' to add it as a layer.':' to add it to History.');
    this.download.hidden=!main?.filename;
    if(main?.filename){
      this.download.href=o.api.apiURL('/view?'+new URLSearchParams({filename:main.filename,subfolder:main.subfolder||'',type:main.type||'input'}));
      this.download.download=main.filename;
    }else this.download.removeAttribute('href');
    this.pick.textContent=editing?'Import as layer':'Import result';
  }
  async import(file){
    const o=this.owner;
    if(!file||this.panel.hidden||this.pick.disabled||o.uploading||o.job||o.submitting||o.pendingSubmission||o.imageLayers?.busy)return;
    const c=o.config(),draft=JSON.stringify({...c,image_layer_base:undefined}),selected=o.items[o.selectedImage];
    const unchanged=()=>o.mode==='image'&&o.items[o.selectedImage]===selected&&
      JSON.stringify({...o.config(),image_layer_base:undefined})===draft;
    o.uploading=true;this.note.textContent='Checking the downloaded image…';o.render();
    try{
      if(!['image/png','image/webp','image/jpeg'].includes(file.type)||file.size>64*1024*1024)throw Error('Choose a PNG, JPEG or WebP under 64 MB.');
      const bitmap=await createImageBitmap(file);
      let width=bitmap.width,height=bitmap.height,blob=file;
      try{
        if(width*height>16*1024*1024)throw Error('Use an image up to 16 megapixels.');
        if(c.operation==='edit'){
          const base=c.image_layer_base;
          if(!base?.width||!base.height||c.editMainMissing)throw Error('Add a main image before importing a layer.');
          if(Math.abs((width/height)/(base.width/base.height)-1)>.01)throw Error('Use a full image matching the main image’s aspect ratio. Cropped results cannot be aligned.');
          if(width!==base.width||height!==base.height){
            if(!confirm('Resize the downloaded image from '+width+' × '+height+' to '+base.width+' × '+base.height+' to fit this layer?')){this.note.textContent='Import cancelled.';return;}
            const canvas=this.panel.ownerDocument.createElement('canvas');
            canvas.width=width=base.width;canvas.height=height=base.height;
            const ctx=canvas.getContext('2d');ctx.imageSmoothingQuality='high';ctx.drawImage(bitmap,0,0,width,height);
            blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
            if(!blob)throw Error('Could not fit the image to this layer.');
          }
        }
      }finally{bitmap.close();}
      if(!unchanged())throw Error('The image changed. Choose the result again.');
      if(c.operation==='edit'){
        c.edit_area=await o.imageArea?.prepare()||null;
        await o.imageLayers.preflight(c);
      }
      if(!unchanged())throw Error('The image changed. Choose the result again.');
      const body=new FormData(),folder='ZURA STUDIO/website';
      const name=crypto.randomUUID()+'.'+({'image/png':'png','image/webp':'webp','image/jpeg':'jpg'})[blob.type];
      body.append('image',blob,name);body.append('subfolder',folder);body.append('type','output');
      const res=await o.api.fetchApi('/upload/image',{method:'POST',body,mode:'same-origin',redirect:'error',timeoutMs:120000});
      if(!res.ok)throw Error('Could not save the result to your local output folder.');
      const saved=await res.json();
      if(saved.type!=='output'||saved.subfolder!==folder||saved.name!==name)throw Error('Could not verify the local result.');
      const item=await o.imageLayers.accept({...c,width,height,website_import:true},{filename:name,subfolder:folder,type:'output'});
      if(!unchanged())throw Error('The image changed. The import is saved in the website output folder.');
      o.items.unshift(item);o.items=o.items.slice(0,30);
      o.activateImageResult(0);o.outputSettings?.imageCommitted?.(item);
      this.note.textContent=c.operation==='edit'?'Result added as an editable layer.':'Result added to History.';
    }catch(error){this.note.textContent=error.message||'Could not import this image.';}
    finally{o.uploading=false;o.render();}
  }
}
