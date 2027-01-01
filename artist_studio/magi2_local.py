"""Local-only MAGI-2 delivery for Zura Studio. Model code runs outside the Studio environment."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time
import uuid

HERE = Path(__file__).resolve().parent
ENGINE = "magi2_local"
TITLE = "MAGI-2 · Local · 8 steps fixed"
MISSING = "Select MAGI-2 · Local and choose Install in the model menu."
if __package__:
    from .. import magi2_runtime as portable
    from ..model_folders import default_models_dir
else:
    import magi2_runtime as portable
    from model_folders import default_models_dir


def models():
    import folder_paths
    return portable.model_root(default_models_dir(folder_paths))


def runtime():
    found = portable.resolve()
    if not found:
        raise ValueError(MISSING)
    base = models()
    if not all((base/f['filename']).is_file() and (base/f['filename']).stat().st_size == f['size_bytes']
               for f in portable.WEIGHTS):
        raise ValueError(MISSING)
    return found


def ffmpeg():
    found = portable.resolve()
    if found and (found[0]/"tools/ffmpeg.exe").is_file():
        return str(found[0]/"tools/ffmpeg.exe")
    return "ffmpeg"


def ready():
    try:
        runtime()
        return True
    except (OSError, ValueError):
        return False


def input_file(name, kind):
    import folder_paths
    relative = str(name).replace("\\","/")
    allowed = ("genj_studio","zura_references")
    if not relative.startswith(tuple(d+'/' for d in allowed)) or any(x in ('','.','..') or ':' in x for x in relative.split('/')):
        raise ValueError("Select an uploaded Studio reference.")
    base = Path(folder_paths.get_input_directory()).resolve()
    path = (base/relative).resolve()
    extensions = ('.png','.jpg','.jpeg','.webp','.bmp') if kind=='image' else ('.mp4','.mov','.webm','.mkv')
    if not path.is_file() or path.suffix.lower() not in extensions or not any(path.is_relative_to(base/d) for d in allowed):
        raise ValueError("The MAGI-2 reference is missing or unsupported. Upload it again.")
    return path


def viewport_graph(project, check):
    c=project['config']
    if c.get('engine')!=ENGINE or c.get('workflow_mode')!='viewport':
        raise ValueError('Choose MAGI-2 in Viewport to Render.')
    if c.get('custom_loras') or c.get('ae_frame_contract') or c.get('audio_id') or c.get('remove_text') or project.get('viewport_footage'):
        raise ValueError('Use a silent SDR viewport and look images without extra processing for local MAGI-2.')
    src=project['source']
    refs=([project['starting_asset']] if project.get('starting_asset') else [])+list(project.get('references',[]))
    unique={a['file']:a for a in refs}
    if src.get('asset_kind')!='video' or not 1<=len(unique)<=4:
        raise ValueError('Choose a viewport clip and one to four look images.')
    for asset in [src,*unique.values()]:
        check(asset)
        if asset.get('native_hdr') or asset.get('native_hdr_video') or asset.get('hdr'):
            raise ValueError('Use SDR references for local MAGI-2.')
    original=c.get('length_mode')=='original'
    args=dict(mode='viewport',video=src['file'],images=json.dumps(list(unique)),prompt=c['prompt'],
              seed=c['seed'],start=0 if original else c['start'],duration=src['duration'] if original else c['duration'],
              orientation='Auto')
    validate(**args)
    return {'save':{'class_type':'ZuraMagi2Local','inputs':args,'_meta':{'title':TITLE}}}


def validate(mode,video,images,prompt,seed,start,duration,orientation):
    if mode not in ('reference','viewport') or orientation not in ('Auto','Portrait','Landscape'):
        raise ValueError('Unknown local MAGI-2 route or aspect.')
    pics=json.loads(images)
    if not isinstance(pics,list) or len(pics)>4 or not all(isinstance(i,str) and i for i in pics):
        raise ValueError('Use up to four still images.')
    if not (video or pics) or (mode=='viewport' and not (video and pics)):
        raise ValueError("Add the references for this shot.")
    if not prompt.strip() or len(prompt)>12000:
        raise ValueError("Describe the scene in up to 12,000 characters.")
    if not 2<=duration<=15 or not 0<=start<=86400 or not 0<=seed<=9007199254740991:
        raise ValueError("Select 2 to 15 seconds and a valid seed.")
    for typ,num in re.findall(r'@(image|video|audio)(\d+)\b',prompt,re.I):
        if not 1<=int(num)<={'image':len(pics),'video':int(bool(video)),'audio':0}[typ.lower()]:
            raise ValueError('A prompt tag refers to missing media.')
    return pics


def build(job,mode,video,images,prompt,seed,start,duration,orientation):
    import av
    pics=validate(mode,video,images,prompt,seed,start,duration,orientation)
    p=json.loads((HERE/'magi2_fixed.json').read_text(encoding='utf8'))
    def ins(i):return p[str(i)]['inputs']
    path=job/'input'
    for i,name in enumerate(pics):
        src=input_file(name,'image')
        dst='image'+str(i+1)+src.suffix.lower()
        shutil.copyfile(src,path/dst)
        key=str(20 if i==0 else 40+i)
        p[key]={'class_type':'LoadImage','inputs':{'image':dst}}
        ins(21)['image' if i==0 else 'image_'+str(i+1)]=[key,0]
    if not pics:
        del p['20'],ins(21)['image']
    if video:
        src=input_file(video,'video')
        with av.open(str(src)) as media:
            stream=media.streams.video[0]
            seconds=float(stream.duration*stream.time_base) if stream.duration else float(media.duration or 0)/av.time_base
            width,height=stream.width,stream.height
            if not seconds or start+duration>seconds+0.001:
                raise ValueError('The selected window exceeds the original viewport or reference video.')
        portrait=height>width
        if abs(min(width,height)/max(width,height)-9/16)>.025:
            raise ValueError('Use a 9:16 or 16:9 guide for this fixed preset.')
        if portrait and not start and abs(seconds-duration)<0.001:
            file='guide'+src.suffix.lower()
            shutil.copyfile(src,path/file)
        else:
            file='guide.mp4'
            size='224:400' if portrait else '400:224'
            subprocess.run([ffmpeg(),'-nostdin','-loglevel','error','-ss',str(start),'-i',str(src),'-t',str(duration),
                            '-vf','scale='+size+':flags=lanczos,setsar=1','-an','-c:v','libx264','-crf','10','-pix_fmt','yuv420p',str(path/file)],
                           timeout=180,check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            ins(30)['guide_size']='Original'
        ins(23)['file']=file
    else:
        from PIL import Image
        with Image.open(input_file(pics[0],'image')) as im:
            portrait=im.height>im.width
        for i in ('23','24','25','30'):del p[i]
        del ins(21)['video']
        for i in (2,22):ins(i)['references']=['21',0]
    if not video and orientation!='Auto':portrait=orientation=='Portrait'
    if not portrait:
        ins(3).update(width=672,height=384)
        ins(11).update(width=1920,height=1080,x=0,y=4)
    ins(2)['prompt']=prompt.strip()
    ins(3)['seconds']=duration
    if '24' in p:ins(24)['duration']=duration
    ins(4)['seed']=ins(10)['seed']=seed
    p['50']={'class_type':'ImageFromBatch','inputs':{'image':['11',0],'batch_index':0,'length':round(25*duration)}}
    ins(6)['images']=['50',0]
    return p


class ZuraMagi2Local:
    CATEGORY='Zura Studio/Video'
    FUNCTION='generate'
    OUTPUT_NODE=True
    RETURN_TYPES=()
    DESCRIPTION='Offline MAGI-2 with fixed eight-step sampling and 1080p refinement.'
    @classmethod
    def INPUT_TYPES(cls):
        return {'required':{'mode':(['reference','viewport'],),'video':('STRING',{'default':''}),
            'images':('STRING',{'default':'[]'}),'prompt':('STRING',{'multiline':True}),
            'seed':('INT',{'default':42,'min':0,'max':9007199254740991}),
            'start':('FLOAT',{'default':0.0,'min':0.0,'max':86400.0}),
            'duration':('FLOAT',{'default':10.0,'min':2.0,'max':15.0,'step':0.04}),
            'orientation':(['Auto','Portrait','Landscape'],)},
            'optional':{'runtime':(['Installed' if ready() else 'Setup required'],)}}

    @classmethod
    def IS_CHANGED(cls,**kwargs):
        return float('nan')

    def generate(self, **kwargs):
        import folder_paths
        import comfy.model_management as mm
        import comfy.utils
        import av
        kwargs.pop('runtime',None)
        root,python=runtime()
        progress=comfy.utils.ProgressBar(100)
        progress.update_absolute(1,100)
        with tempfile.TemporaryDirectory(prefix='zura-magi2-') as td:
            job=Path(td)
            for sub in ('input','output','temp','user'):(job/sub).mkdir()
            graph=build(job,**kwargs)
            (job/'graph.json').write_text(json.dumps(graph),encoding='utf8')
            mm.throw_exception_if_processing_interrupted()
            mm.unload_all_models()
            mm.soft_empty_cache()
            env=dict(os.environ,HF_HUB_OFFLINE='1',HF_HUB_DISABLE_TELEMETRY='1',PYTHONUTF8='1')
            env.pop('MAGI2_SAVE_BASE',None)
            env['ZURA_MAGI2_MODELS'] = str(models())
            if (root/'tools/ffmpeg.exe').is_file():
                env['PATH'] = str(root/'tools')+os.pathsep+env.get('PATH','')
            with (job/'worker.log').open('w',encoding='utf8') as log, (job/'worker.log').open('r',encoding='utf8',errors='replace') as reader:
                proc=subprocess.Popen([str(python),'-I','-u',str(HERE/'magi2_worker.py'),str(root),str(job)],
                    stdin=subprocess.DEVNULL,stdout=log,stderr=subprocess.STDOUT,env=env,cwd=root,
                    creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
                try:
                    while proc.poll() is None:
                        mm.throw_exception_if_processing_interrupted()
                        for line in reader.readlines():
                            step=re.search(r'\[magi2\] step (\d+)/8',line)
                            if step:progress.update_absolute(8+int(step[1])*8,100)
                            elif 'Encoded R2V' in line:progress.update_absolute(7,100)
                            elif 'Refiner:' in line:progress.update_absolute(90,100)
                            elif 'Decode done' in line:progress.update_absolute(98,100)
                        time.sleep(.4)
                finally:
                    if proc.poll() is None:
                        if os.name=='nt':
                            subprocess.run(['taskkill.exe','/PID',str(proc.pid),'/T','/F'],capture_output=True,creationflags=subprocess.CREATE_NO_WINDOW)
                        else:proc.terminate()
                        proc.wait(timeout=20)
            if proc.returncode:
                tail=(job/'worker.log').read_text(encoding='utf8',errors='replace')[-3500:]
                print('[MAGI-2 local]',tail)
                raise RuntimeError('Local MAGI-2 failed. Check the ComfyUI console and available GPU memory. No cloud render was submitted.')
            result=json.loads((job/'result.json').read_text(encoding='utf8'))
            src=(job/'output'/result.get('subfolder','')/result['filename']).resolve()
            if not src.is_relative_to(job/'output') or src.suffix!='.mp4':
                raise ValueError("Unexpected local output.")
            with av.open(str(src)) as container:
                stream=container.streams.video[0]
                if (stream.width,stream.height) not in ((1080,1920),(1920,1080)) or stream.frames!=round(kwargs['duration']*25) or stream.average_rate!=25 or container.streams.audio:
                    raise ValueError('The local file did not match the selected frame count, size or rate.')
            folder=Path(folder_paths.get_output_directory())/'genj'/'final'
            folder.mkdir(parents=True,exist_ok=True)
            target=folder/('MAGI2_'+uuid.uuid4().hex+'.mp4')
            shutil.copyfile(src,target)
        progress.update_absolute(100,100)
        return {'ui':{'images':[{'filename':target.name,'subfolder':'genj/final','type':'output','format':'video/mp4'}],'animated':[True]},'result':()}
