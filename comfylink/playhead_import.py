"""Import a local Studio master as a new layer in the linked AE project."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time

import psutil

MEDIA = {'.png','.jpg','.jpeg','.webp','.tif','.tiff','.exr','.mov','.mp4','.wav','.aif','.aiff'}
SCRIPT = r"""
(function (mediaPath, projectPath, replyPath, placement, seedPath) {
    var reply = File(replyPath), project = app.project, comp = project && project.activeItem;
    function finish(value) { if (reply.open('w')) { reply.write(value); reply.close(); } }
    if (!project || !project.file || project.file.fsName.toLowerCase() !== File(projectPath).fsName.toLowerCase()) {
        finish('Open the linked After Effects project first.'); return;
    }
    if (placement && placement.compId) {
        comp=project.itemByID(placement.compId);
        if(!(comp instanceof CompItem)){finish('The linked composition is no longer available.');return;}
    } else if (placement) {
        comp = null;
        for (var n=1; n<=project.numItems; n++) {
            var candidate=project.item(n);
            if (!(candidate instanceof CompItem) || candidate.name !== placement.name) continue;
            if (comp) { finish('More than one composition has the linked name. Use Add at playhead in the intended composition.'); return; }
            comp=candidate;
        }
        if (!comp) { finish('The linked composition was renamed or removed. Open the intended composition and use Add at playhead.'); return; }
    }
    if (!(comp instanceof CompItem)) { finish('Open a composition in After Effects and try again.'); return; }
    var footage, layer, at = placement && placement.start !== null ? placement.start : comp.time;
    app.beginUndoGroup('Import Studio master at playhead');
    try {
        var source = File(mediaPath);
        var created=true;
        if(seedPath){
            var seed=File(seedPath), options=new ImportOptions(seed), before={}, importedRoot=null;
            for(var i=1;i<=project.numItems;i++)before[project.item(i).id]=true;
            options.importAs=ImportAsType.PROJECT;
            importedRoot=project.importFile(options);
            try {
                var placeholder=File(seed.parent.fsName+'/preserve-rgb-placeholder.mp4');
                for(i=1;i<=project.numItems;i++){
                    var candidate=project.item(i);
                    if(before[candidate.id] || !(candidate instanceof FootageItem))continue;
                    if(footage || !candidate.file || candidate.file.fsName.toLowerCase()!==placeholder.fsName.toLowerCase())
                        throw Error('Invalid Preserve RGB seed');
                    footage=candidate;
                }
                if(!footage)throw Error('No Preserve RGB footage in seed');
                footage.replace(source);
                // The seed carries its own conformed frame rate. Movies must
                // retain the rate of the imported file.
                if(!footage.mainSource.isStill)footage.mainSource.conformFrameRate=0;
                if(!footage.file || footage.file.fsName.toLowerCase()!==source.fsName.toLowerCase())throw Error('Footage replacement failed');
                footage.parentFolder=project.rootFolder;
                footage.name=decodeURI(source.name);
                if(footage.mainSource.hasAlpha){
                    var inspect=new ImportOptions(source);inspect.sequence=false;inspect.importAs=ImportAsType.FOOTAGE;
                    var defaults=project.importFile(inspect);
                    try{
                        footage.mainSource.alphaMode=defaults.mainSource.alphaMode;
                        if(defaults.mainSource.alphaMode===AlphaMode.PREMULTIPLIED)footage.mainSource.premulColor=defaults.mainSource.premulColor;
                        if(defaults.mainSource.alphaMode!==AlphaMode.IGNORE)footage.mainSource.invertAlpha=defaults.mainSource.invertAlpha;
                    }finally{defaults.remove();}
                }
            } finally {
                if(importedRoot instanceof FolderItem)importedRoot.remove();
            }
        }else{
            var options=new ImportOptions(source);options.sequence=false;options.importAs=ImportAsType.FOOTAGE;
            footage=project.importFile(options);
        }
        layer=comp.layers.add(footage); layer.startTime=at;
        if(placement && footage.mainSource.isStill)layer.outPoint=Math.min(comp.duration,at+comp.frameDuration);
        if (Math.abs(layer.startTime-at)>0.00001 || layer.source.id!==footage.id) throw Error('Placement failed');
        finish('ok '+layer.id);
    } catch(e) {
        if(layer)layer.remove(); if(created && footage){try{footage.remove();}catch(cleanupError){}}
        finish('After Effects could not import the selected master. Check its format and the active composition.');
    } finally { app.endUndoGroup(); }
})
"""

def preserve_rgb_seed(path):
    if path.suffix.lower() in {'.wav','.aif','.aiff'}:
        return None
    folder = Path(os.environ['LOCALAPPDATA']) / 'ComfyLink/native/preserve-rgb'
    for name, expected in (
        ('seed-v1.aep','76fc44abb1a93248556b1a7a8fb3ba2e48dc8d4212acb55be3bdfec9596777d9'),
        ('preserve-rgb-placeholder.mp4','ddffe65b35a6e11e3c5bae83fe5552d6f9db9e5e9f649288fe14d653368f9662'),
    ):
        file=folder/name
        if not file.is_file() or file.stat().st_size>65536 or hashlib.sha256(file.read_bytes()).hexdigest()!=expected:
            raise ValueError('Repair the ComfyLink Preserve RGB preset before importing footage.')
    return str(folder/'seed-v1.aep')


def _retain_master(path, project):
    # A Comfy output may be cleared after the render. Retain an independent
    # copy beside the AE project before creating its footage item.
    directory = Path(project).parent / 'comfylink' / 'imports'
    directory.mkdir(parents=True, exist_ok=True)
    temporary = None
    try:
        digest = hashlib.sha256()
        with path.open('rb') as src, tempfile.NamedTemporaryFile(dir=directory, delete=False) as dst:
            temporary = Path(dst.name)
            while chunk := src.read(1024 * 1024):
                digest.update(chunk)
                dst.write(chunk)
        target_dir = directory / digest.hexdigest()
        target_dir.mkdir(exist_ok=True)
        target = target_dir / path.name
        if target.exists():
            with target.open('rb') as previous:
                if hashlib.file_digest(previous, 'sha256').digest() != digest.digest():
                    raise ValueError('The retained footage changed on disk.')
        else:
            os.replace(temporary, target)
        return target
    finally:
        if temporary is not None:
            temporary.unlink(missing_ok=True)


def import_master(path, project, placement=None):
    if os.name != 'nt' or path.suffix.lower() not in MEDIA:
        raise ValueError('Choose a finished still image, movie or audio file for playhead import.')
    adobe = Path(os.environ['ProgramFiles']) / 'Adobe'
    executables = set()
    for proc in psutil.process_iter(['name','exe']):
        if (proc.info['name'] or '').lower() == 'afterfx.exe' and proc.info['exe']:
            exe = Path(proc.info['exe']).resolve()
            if exe.parent.name == 'Support Files' and exe.parent.parent.parent == adobe and exe.name.lower() == 'afterfx.exe':
                executables.add(exe)
    if len(executables) != 1:
        raise ValueError('Open the linked project in one version of After Effects.')
    seed=preserve_rgb_seed(path)
    if placement:
        path = _retain_master(path, project)
    with tempfile.TemporaryDirectory(prefix='ComfyLink-import-') as folder:
        reply = Path(folder) / 'reply.txt'
        script = Path(folder) / 'import.jsx'
        args = ','.join(json.dumps(str(arg), ensure_ascii=True) for arg in (path,project,reply))
        script.write_text(SCRIPT+'('+args+','+json.dumps(placement, ensure_ascii=True, allow_nan=False)+','+json.dumps(seed,ensure_ascii=True)+');',encoding='utf-8')
        subprocess.Popen([str(executables.pop()),'-r',str(script)],stdin=subprocess.DEVNULL,
                         stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
        for _ in range(300):
            if reply.exists():
                answer=reply.read_text('utf-8-sig').strip()
                if answer.startswith('ok ') and answer[3:].isdigit():return int(answer[3:])
                if answer:raise ValueError(answer)
            time.sleep(.2)
        raise ValueError('After Effects has not confirmed the import. Check for an open dialog and inspect the composition before sending again.')
