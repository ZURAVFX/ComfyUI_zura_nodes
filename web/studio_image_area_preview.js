/** Exact mask-raster boundary and quiet tint. Display only, never inference data. */
export function selectionPreviewPixels(mask,width,height,{scale=1}={}){
  const out=new Uint8ClampedArray(width*height*4),radius=Math.min(32,Math.max(1,Math.ceil(1.25/Math.max(.04,scale))));
  const selected=(x,y)=>x>=0&&y>=0&&x<width&&y<height&&mask[(y*width+x)*4]>0;
  const boundary=(x,y,r)=>!selected(x-1,y)||!selected(x+1,y)||!selected(x,y-1)||!selected(x,y+1)||!selected(x-r,y)||!selected(x+r,y)||!selected(x,y-r)||!selected(x,y+r);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    if(!selected(x,y))continue;
    const edge=boundary(x,y,radius),inner=!edge&&boundary(x,y,radius*2);
    out.set(edge?[255,255,255,255]:inner?[16,16,16,255]:[245,99,71,200],(y*width+x)*4);
  }
  return out;
}

/** Replace the viewer's tint with the same outline in both frame editors. */
export function installEditSelectionPreview(viewer, selection){
  if(!viewer.root?.ownerDocument)return;
  const draw=viewer.draw.bind(viewer),canvas=viewer.root.ownerDocument.createElement('canvas');
  let lastKey='',lastSource=null;
  viewer.draw=()=>{
    const opacity=viewer.opacity,active=viewer.image&&selection();
    if(!active){draw();return;}
    viewer.opacity=0;
    try{draw();}finally{viewer.opacity=opacity;}
    if(!opacity)return;
    const t=viewer.transform();
    const source=active.effective?(viewer.effectiveOverlay||viewer.overlay):viewer.maskCanvas;
    const scale=t.scale*viewer.width/source.width;
    const key=[viewer.maskVersion,viewer.overlayKey,Math.min(32,Math.max(1,Math.ceil(1.25/Math.max(.04,scale))))].join(':');
    if(source!==lastSource||key!==lastKey){
      lastSource=source;lastKey=key;
      canvas.width=source.width;canvas.height=source.height;
      const ctx=canvas.getContext('2d'),pixels=source.getContext('2d').getImageData(0,0,source.width,source.height);
      if(active.effective)for(let i=0;i<pixels.data.length;i+=4)pixels.data[i]=pixels.data[i+3];
      pixels.data.set(selectionPreviewPixels(pixels.data,source.width,source.height,{scale}));
      ctx.putImageData(pixels,0,0);
    }
    const ctx=viewer.ctx;ctx.save();
    try{ctx.imageSmoothingEnabled=false;ctx.drawImage(canvas,t.x,t.y,viewer.width*t.scale,viewer.height*t.scale);}
    finally{ctx.restore();}
  };
  viewer.draw();
}

/** Read-only shot preview, isolated from the native removal mask and undo stack. */
export function installShotSelectionPreview(viewer,current,load){
  const draw=viewer.draw.bind(viewer);let key='',raster=null,epoch=0;
  viewer.draw=()=>{
    const state=current(),opacity=viewer.opacity;
    if(state)viewer.opacity=0;
    try{draw();}finally{viewer.opacity=opacity;}
    if(!state){key='';raster=null;epoch++;return;}
    if(state.key!==key){
      key=state.key;raster=null;const token=++epoch;
      Promise.resolve().then(()=>load(state.mask,state)).then(value=>{
        if(token!==epoch||current()?.key!==state.key)return;
        raster=value;viewer.draw();
      }).catch(()=>{if(token===epoch){key='';raster=null;}});
    }
    if(!raster)return;
    const t=viewer.transform(),ctx=viewer.ctx;ctx.save();try{ctx.imageSmoothingEnabled=false;
      if(raster.sketch){ctx.globalAlpha=1;ctx.drawImage(raster.sketch,t.x,t.y,viewer.width*t.scale,viewer.height*t.scale);}
      ctx.globalAlpha=1;ctx.drawImage(raster.selection||raster,t.x,t.y,viewer.width*t.scale,viewer.height*t.scale);
    }finally{ctx.restore();}
  };
}

/** Accepted generated frames stay clean; original/source views remember the guide. */
export const shotSelectionSourceVisible=(anchor,showOriginal)=>!!anchor&&(!anchor.file||!!showOriginal);
