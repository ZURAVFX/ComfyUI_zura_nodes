from __future__ import annotations
from .media_tools import find_media_tool
from .media_access import LOCAL_VIDEO_INPUT, resolve_media
import json, math, re, subprocess, hashlib, tempfile, uuid, shutil, time
from pathlib import Path
from fractions import Fraction
import numpy as np
import torch
import torch.nn.functional as F
from functools import wraps, lru_cache
from scipy.ndimage import maximum_filter, distance_transform_edt

CATEGORY = 'Zura/Paintout'
COLOUR_SPACES=['auto','acescg','acescct','hlg_rec2020','pq_rec2020','linear_rec709','srgb_display','rec709_gamma24','rec709_oetf']

def cpu_frames(function):
    @wraps(function)
    def run(*args,**kwargs):
        before=torch.get_num_threads()
        try:
            if before>8:torch.set_num_threads(4)
            return function(*args,**kwargs)
        finally:
            if torch.get_num_threads()!=before:torch.set_num_threads(before)
    return run
def is_hdr(space):return space in ('acescg','acescct','hlg_rec2020','pq_rec2020','pq_display_p3','linear_rec709')
def string(default='', **kw): return ('STRING', {'default': default, **kw})
def integer(default, lo=0, hi=100000): return ('INT', {'default': default, 'min': lo, 'max': hi})
def floating(default, lo=0., hi=1.): return ('FLOAT', {'default': default, 'min': lo, 'max': hi, 'step': .01})

def frame_progress(total):
    """Use native owned-node progress for CPU preparation and export too."""
    try:
        from comfy.utils import ProgressBar
        return ProgressBar(total).update_absolute
    except ImportError:
        return lambda value: None  # CPU-only tools can also use the frame helpers.
def grow_frame_masks(mask, grow):
    """Exact square dilation without a quadratic CPU pooling kernel per pixel."""
    if not grow:
        return mask
    # A size-one frame axis keeps each frame independent. SciPy implements the
    # spatial maximum as separable sliding windows, unlike CPU max_pool2d.
    values=mask.detach().cpu().numpy()
    expanded=maximum_filter(values,size=(1,2*grow+1,2*grow+1),mode='constant',cval=-np.inf)
    return torch.from_numpy(expanded).to(device=mask.device,dtype=mask.dtype)
def natural(p): return [int(t) if t.isdigit() else t.lower() for t in re.split(r'(\d+)', str(p))]
def read_image(path):
    import OpenImageIO as oiio
    path=resolve_input(path)
    inp = oiio.ImageInput.open(str(path))
    if not inp: raise ValueError(f'Cannot read image: {path}')
    try:
        spec = inp.spec(); names = [n.lower() for n in spec.channelnames]
        a = np.asarray(inp.read_image(format=oiio.FLOAT))
        if a.ndim == 2: a = a[...,None]
        ids = [names.index(c) for c in ('r','g','b')] if all(c in names for c in ('r','g','b')) else list(range(min(3,a.shape[-1])))
        a = a[...,ids]
        if a.shape[-1] == 1: a = np.repeat(a,3,-1)
        if a.shape[-1] != 3: raise ValueError('Need RGB or monochrome image')
        if not np.isfinite(a).all(): raise ValueError(f'Non-finite pixels: {path}')
        return a.copy()
    finally: inp.close()

@lru_cache(maxsize=64)
def _decoded_video_count(path, size, modified_ns):
    # Matroska and some camera containers omit nb_frames and stream duration.
    result=subprocess.run([find_media_tool('ffprobe'),'-v','error',*LOCAL_VIDEO_INPUT,'-select_streams','v:0','-count_frames','-show_entries','stream=nb_read_frames','-of','json',path],capture_output=True,check=True,text=True)
    count=int(json.loads(result.stdout)['streams'][0].get('nb_read_frames',0))
    if count<1:raise ValueError('The video contains no decodable frames.')
    return count


def _media_probe(command,cancel=None):
    if cancel is None:return subprocess.run(command,capture_output=True,check=True,text=True).stdout
    with tempfile.TemporaryFile() as output,tempfile.TemporaryFile() as errors:
        process=subprocess.Popen(command,stdout=output,stderr=errors)
        try:
            while process.poll() is None:
                if cancel.is_set():raise ValueError('Media inspection was cancelled. The original is retained.')
                try:process.wait(timeout=.05)
                except subprocess.TimeoutExpired:pass
            if cancel.is_set():raise ValueError('Media inspection was cancelled. The original is retained.')
            if process.returncode:raise ValueError('The selected original could not be inspected.')
            output.seek(0);payload=output.read(8*1024*1024+1)
            if len(payload)>8*1024*1024:raise ValueError('The original media metadata exceeds its inspection limit.')
            return payload.decode('utf-8')
        finally:
            if process.poll() is None:process.kill();process.wait()

def describe(path,cancel=None):
    if cancel is not None and cancel.is_set():raise ValueError('Media inspection was cancelled. The original is retained.')
    p=resolve_input(path)
    if p.is_dir():
        files=sorted([resolve_input(x) for x in p.iterdir()
                      if x.suffix.lower() in ('.exr','.png','.tif','.tiff')],key=natural)
        if not files: raise ValueError(f'No EXR/PNG/TIFF frames in {p}')
        shape=read_image(files[0]).shape
        return dict(kind='sequence',files=[str(x) for x in files],width=shape[1],height=shape[0],count=len(files))
    if p.suffix.lower() in ('.exr','.png','.tif','.tiff','.jpg','.jpeg','.webp'):
        shape=read_image(p).shape
        return dict(kind='sequence',files=[str(p)],width=shape[1],height=shape[0],count=1)
    payload=_media_probe([find_media_tool('ffprobe'),'-v','error',*LOCAL_VIDEO_INPUT,'-select_streams','v:0','-show_streams','-show_format','-of','json',str(p)],cancel)
    probe=json.loads(payload);s=probe['streams'][0]
    comment=probe.get('format',{}).get('tags',{}).get('comment','')
    working_space=comment.removeprefix('Zura working RGB: ') if comment.startswith('Zura working RGB: ') and s.get('codec_name')=='prores' and s.get('codec_tag_string') in ('ap4h','ap4x') else None
    if working_space not in ('acescg','acescct','linear_rec709','srgb_display','rec709_oetf','rec709_gamma24'):working_space=None
    rotations = [s.get('tags', {}).get('rotate', 0)] + [item.get('rotation', 0) for item in s.get('side_data_list', [])]
    if any(abs(float(value) % 360) > .01 for value in rotations):
        raise ValueError('Bake the video rotation into the pixels before importing this shot. Export a constant-frame-rate video with normal orientation.')
    try:
        source_rate=Fraction(s['avg_frame_rate'])
        nominal_rate=Fraction(s['r_frame_rate'])
        if min(source_rate,nominal_rate)<=0:raise ValueError()
    except (KeyError,TypeError,ValueError,ZeroDivisionError) as exc:
        raise ValueError('Missing video frame rate. Conform the plate to constant frame rate first.') from exc
    fps=float(source_rate);rate=float(nominal_rate)
    if abs(fps-rate)>.02: raise ValueError('Variable frame rate: conform to constant frame rate first')
    count=s.get('nb_frames')
    if not count or str(count)=='N/A':
        if cancel is None:
            stat=p.stat();count=_decoded_video_count(str(p),stat.st_size,stat.st_mtime_ns)
        else:
            payload=_media_probe([find_media_tool('ffprobe'),'-v','error',*LOCAL_VIDEO_INPUT,'-select_streams','v:0','-count_frames','-show_entries','stream=nb_read_frames','-of','json',str(p)],cancel)
            count=int(json.loads(payload)['streams'][0].get('nb_read_frames',0))
            if count<1:raise ValueError('The video contains no decodable frames.')
    return dict(kind='video',path=str(p),width=int(s['width']),height=int(s['height']),fps=fps,fps_rational=str(Fraction(s['avg_frame_rate'])),transfer=s.get('color_transfer'),primaries=s.get('color_primaries'),matrix=s.get('color_space'),range=s.get('color_range'),pixel_format=s.get('pix_fmt'),video_codec=s.get('codec_name'),count=int(count),**({'working_space':working_space,'resolved_colour':working_space} if working_space else {}))

def resolve_input(path):
    return resolve_media(path, allow_relative=True)

@lru_cache(maxsize=64)
def _check_plate_clock(path, size, modified_ns, rate, start, count):
    """Check presentation times before a model can turn a VFR source into CFR."""
    import av
    options = dict(zip((key.lstrip('-') for key in LOCAL_VIDEO_INPUT[::2]), LOCAL_VIDEO_INPUT[1::2]))
    with av.open(path, options=options) as movie:
        origin = previous = None
        for index, frame in enumerate(movie.decode(video=0)):
            if frame.pts is None or not frame.time_base:
                raise ValueError('Missing source timestamps. Conform the plate to constant frame rate first.')
            tick = Fraction(frame.time_base)
            timestamp = frame.pts * tick
            if origin is None:
                origin = timestamp
            if index >= start:
                # Matroska, for example, can only store whole milliseconds.
                # A non-zero first timestamp can itself be rounded by half a tick.
                tolerance = tick if origin else tick / 2
                if ((previous is not None and timestamp <= previous)
                        or abs(timestamp - origin - index / rate) > tolerance):
                    raise ValueError('Variable frame timing. Conform the plate and mask to constant frame rate first.')
            if index == start + count - 1:
                return
            previous = timestamp
    raise ValueError('The selected video ended before the requested frame range.')


def _check_plate_interval(description, start, count):
    if description['kind'] != 'video':
        return
    path = resolve_input(description['path'])
    stat = path.stat()
    rate = Fraction(description['fps_rational'])
    _check_plate_clock(str(path), stat.st_size, stat.st_mtime_ns, rate, start, count)


def prune_frame_cache(directory, reserve=0, keep=None):
    """Bound this application's disposable decoded RGB cache to 12 GiB / 24 h."""
    entries=[]
    for file in directory.glob('*.rgb'):
        if not re.fullmatch(r'[0-9a-f]{64}\.rgb', file.name):continue
        try:entries.append((file.stat().st_mtime, file.stat().st_size, file))
        except OSError:continue
    total=sum(size for _,size,_ in entries)
    for modified,size,file in sorted(entries):
        if file == keep:continue
        if time.time()-modified < 86400 and total+reserve <= 12*1024**3:continue
        try:file.unlink();total-=size
        except OSError:pass  # A mapped file may still be in use by another job.


def frames(d,start,count):
    if d['kind']=='sequence':
        files=d['files']
        if start+count>len(files): raise ValueError('Frame range exceeds sequence')
        for f in files[start:start+count]: yield read_image(f)
        return
    vf=f'trim=start_frame={start}:end_frame={start+count},setpts=PTS-STARTPTS'
    matrix={'bt2020nc':'bt2020','bt2020c':'bt2020','bt709':'bt709','smpte170m':'bt601'}.get(d.get('matrix'))
    if matrix:
        vf+=f',scale=in_color_matrix={matrix}:in_range={"pc" if d.get("range")=="pc" else "tv"}:out_range=pc'
    # Decode native 8-bit RGB directly. FFmpeg's packed RGB8 -> RGB16 path
    # scales 255 to about 65280 instead of 65535 on some builds, darkening
    # otherwise untouched source pixels. YUV and higher-depth sources retain
    # the 16-bit conversion path so we do not quantize their colour conversion.
    rgb8=d.get('pixel_format') in ('rgb24','bgr24','rgb0','bgr0','0rgb','0bgr','rgba','bgra','argb','abgr','gbrp','gbrap')
    raw_format,component_bytes,component_dtype,maximum=('rgb24',1,'u1',255.) if rgb8 else ('rgb48le',2,'<u2',65535.)
    # Preserve encoded RGB values; colour conversion follows decoding.
    # FFmpeg 7 defaults rawvideo to 25 fps after this filter chain. Keep every
    # decoded source frame, including 59.94 fps footage, rather than drop/duplicate.
    source = resolve_input(d['path'])
    cmd=[find_media_tool('ffmpeg'),'-v','error',*LOCAL_VIDEO_INPUT,'-i',str(source),'-vf',vf,'-an','-sn','-fps_mode','passthrough','-f','rawvideo','-pix_fmt',raw_format,'-']
    # Windows anonymous pipes throttle large RGB streams. Reuse an uncompressed
    # temporary disk cache instead, while retaining 16-bit decoded RGB precision.
    frame_bytes=d['width']*d['height']*3*component_bytes
    size=frame_bytes*count
    cache_dir=Path(tempfile.gettempdir())/'zura_paintout_rgb';cache_dir.mkdir(exist_ok=True)
    key=hashlib.sha256(('frame-exact-v3|'+raw_format+'|'+str(source)+str(source.stat().st_mtime_ns)+vf+str(count)).encode()).hexdigest()
    cached=cache_dir/(key+'.rgb')
    prune_frame_cache(cache_dir, reserve=0 if cached.exists() else min(size, 8*1024**3), keep=cached)
    if size<=8*1024**3 and (cached.exists() or shutil.disk_usage(cache_dir).free>size*1.2):
        if not cached.exists() or cached.stat().st_size!=size:
            part=cache_dir/(key+'_'+uuid.uuid4().hex+'.part')
            try:
                subprocess.run(cmd[:-1]+[str(part)],check=True,capture_output=True)
                if part.stat().st_size!=size:
                    decoded=part.stat().st_size//frame_bytes
                    raise ValueError(f'Decoded {decoded} of {count} requested source frames starting at {start}. Check the footage and selected range.')
                part.replace(cached)
            finally:
                part.unlink(missing_ok=True)
        mapped=np.memmap(cached,dtype=component_dtype,mode='r',shape=(count,d['height'],d['width'],3))
        cached.touch()
        try:
            for a in mapped:yield a.astype(np.float32)/maximum
        finally:del mapped
        return
    p=subprocess.Popen(cmd,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL)
    n=frame_bytes
    try:
        for _ in range(count):
            b=bytearray()
            while len(b)<n:
                part=p.stdout.read(n-len(b))
                if not part: raise ValueError('Video ended before requested frame range')
                b.extend(part)
            yield np.frombuffer(b,dtype=component_dtype).reshape(d['height'],d['width'],3).astype(np.float32)/maximum
    finally:
        p.stdout.close()
        if p.poll() is None: p.terminate()
        p.wait()

def protection_mask(descriptor, frame):
    """Read immutable source-resolution foreground protection for one frame."""
    files = descriptor.get('protection_files')
    if not files:
        return np.zeros((descriptor['height'], descriptor['width']), dtype=np.float32)
    index = frame - descriptor.get('start', 0)
    if not 0 <= index < len(files):
        raise ValueError('Protection frame is outside the source range')
    import cv2
    mask = cv2.imread(files[index], cv2.IMREAD_GRAYSCALE)
    if mask is None or mask.shape != (descriptor['height'], descriptor['width']):
        raise ValueError('Saved foreground protection is missing or has changed dimensions')
    return mask.astype(np.float32) / 255.


def _raw_mask_frames(d,start,count):
    if d['kind']=='painted_tracking':
        import cv2
        offset=start-d['start']
        for index,file in enumerate(d['files'][offset:offset+count],start):
            a=cv2.imread(file,cv2.IMREAD_GRAYSCALE)
            if a is None:raise ValueError('Automatic repair cache is missing; queue the workflow again')
            mask=cv2.resize(a,(d['width'],d['height']),interpolation=cv2.INTER_NEAREST).astype(np.float32)/255.
            if d.get('protection_files'):mask[protection_mask(d,index)>.001]=0
            yield mask
        return
    if d['kind']=='rectangle':
        a=np.zeros((d['height'],d['width']),dtype=np.float32)
        x,y,w,h=d['rect'];a[y:y+h,x:x+w]=1
        for _ in range(count):yield a
        return
    # A single still is a deliberately broadcast static mask.
    if d['count']==1:
        a=next(frames(d,0,1))[...,0]
        for _ in range(count): yield a
    else:
        for a in frames(d,start,count): yield a[...,0]

def mask_frames(d,start,count):
    black_floor=d.get('mask_black_floor',0)
    for mask in _raw_mask_frames(d,start,count):
        # Suppress compression noise in nominally black matte regions.
        yield np.clip((mask-black_floor)/(1-2*black_floor),0,1) if black_floor else mask

def encode_ct(x):
    # ACES S-2016-001, same working curve as the official LTX 2.5 HDR path.
    return torch.where(x>.0078125,(torch.log2(x.clamp(min=1e-12))+9.72)/17.52,10.5402377416545*x+.0729055341958355).clamp(0,1)
def decode_ct(x):
    x=x.clamp(0,1)
    return torch.where(x>.155251141552511,torch.pow(2.,x*17.52-9.72),(x-.0729055341958355)/10.5402377416545)
def _decode_original(x,space):
    if space=='acescct': return decode_ct(x)
    if space=='srgb_display': return torch.where(x<=.04045,x/12.92,((x+.055)/1.055).clamp(min=0).pow(2.4))
    if space=='rec709_gamma24':return x.sign()*x.abs().pow(2.4)
    if space=='rec709_oetf':return torch.where(x<.081,x/4.5,((x+.099)/1.099).clamp(min=0).pow(1/.45))
    return x
def _encode_original(x,space):
    if space=='acescct': return encode_ct(x)
    if space=='srgb_display': return torch.where(x<=.0031308,12.92*x,1.055*x.clamp(min=.0031308).pow(1/2.4)-.055)
    if space=='rec709_gamma24':return x.sign()*x.abs().pow(1/2.4)
    if space=='rec709_oetf':return torch.where(x<.018,4.5*x,1.099*x.clamp(min=0).pow(.45)-.099)
    return x
def native_colour(x,source,destination):
    from comfy_extras.nodes_images import ImageColorSpace
    return ImageColorSpace.execute(x.float(),source,destination)[0].float().cpu()

def matrix_rgb(x,inverse=False):
    from comfy_extras.nodes_images import _REC709_TO_REC2020, _REC2020_TO_ACESCG
    m=torch.tensor(_REC2020_TO_ACESCG) @ torch.tensor(_REC709_TO_REC2020)
    if inverse:m=torch.linalg.inv(m)
    return x @ m.to(x).T

def to_linear(x,space):
    # Compositing and VAE conditioning share scene-linear ACEScg / AP1.
    if space == 'pq_display_p3':
        # Comfy's PQ decoding provides the ST 2084 EOTF and 203-nit white.
        # Undo its Rec.2020 primaries transform, then apply the Bradford-adapted
        # Display-P3 D65 -> ACEScg D60 transform (colour-science 0.4.7).
        from comfy_extras.nodes_images import _REC2020_TO_ACESCG
        rec2020_to_aces=torch.tensor(_REC2020_TO_ACESCG,device=x.device,dtype=x.dtype)
        p3_to_aces=torch.tensor(((.73579791,.21216649,.05203560),(.04717988,.93804570,.01477441),(.00356366,.04114189,.95529445)),device=x.device,dtype=x.dtype)
        linear=decode_ct(native_colour(x,'HDR PQ','HDR ACEScct'))
        return linear @ torch.linalg.inv(rec2020_to_aces).T @ p3_to_aces.T
    if space in ('hlg_rec2020','pq_rec2020'):
        return decode_ct(native_colour(x,'HDR' if space=='hlg_rec2020' else 'HDR PQ','HDR ACEScct'))
    if space in ('acescg','acescct'):return _decode_original(x,space)
    return matrix_rgb(_decode_original(x,space))

def from_linear(x,space):
    if space == 'pq_display_p3':
        from comfy_extras.nodes_images import _REC2020_TO_ACESCG
        rec2020_to_aces=torch.tensor(_REC2020_TO_ACESCG,device=x.device,dtype=x.dtype)
        p3_to_aces=torch.tensor(((.73579791,.21216649,.05203560),(.04717988,.93804570,.01477441),(.00356366,.04114189,.95529445)),device=x.device,dtype=x.dtype)
        faux_aces=x @ torch.linalg.inv(p3_to_aces).T @ rec2020_to_aces.T
        return native_colour(encode_ct(faux_aces),'HDR ACEScct','HDR PQ')
    if space in ('hlg_rec2020','pq_rec2020'):
        return native_colour(encode_ct(x),'HDR ACEScct','HDR' if space=='hlg_rec2020' else 'HDR PQ')
    if space in ('acescg','acescct'):return _encode_original(x,space)
    return _encode_original(matrix_rgb(x,True),space)

PROCESSING_MODES=['HDR (ACEScct)','SDR (sRGB)']
EXPORT_FORMATS=['EXR + HLG video','EXR sequence','HLG video','EXR + SDR video','SDR video']

def sdr_view(linear,shoulder=False):
    if shoulder:linear=linear.clamp_min(0)/(1+linear.clamp_min(0))
    return _encode_original(matrix_rgb(linear,True),'srgb_display').clamp(0,1)

def working(x,space,processing='HDR (ACEScct)',view_hdr=None):
    if space=='srgb_display' and processing=='SDR (sRGB)':return x.float()
    linear=to_linear(x,space)
    return sdr_view(linear,is_hdr(space) if view_hdr is None else view_hdr) if processing=='SDR (sRGB)' else encode_ct(linear)

def unworking(x,space,processing='HDR (ACEScct)'):
    if processing!='SDR (sRGB)':return decode_ct(x)
    linear=to_linear(x,'srgb_display')
    # Undo the single viewing shoulder before compositing into an HDR master.
    # SDR delivery applies that shoulder once to both original and repaired pixels.
    return linear/(1-linear).clamp_min(1e-4) if is_hdr(space) else linear

def selected_space(d,space):
    def video_space(value):
        if d.get('matrix') in (None,'unknown','unspecified'):
            d['matrix']='bt2020nc' if value in ('hlg_rec2020','pq_rec2020') else 'bt709'
        return value
    if space!='auto':
        if space=='pq_display_p3':
            if d['kind']!='video' or d.get('transfer')!='smpte2084' or d.get('primaries')!='smpte432' or d.get('matrix') not in ('bt709','bt2020nc') or d.get('range') not in ('tv','pc'):
                raise ValueError('Display-P3 PQ requires matching PQ transfer, P3-D65 primaries, a supported tagged YCbCr matrix and a tagged range.')
            return space
        if d['kind']=='video' and space in ('acescg','acescct','linear_rec709') and d.get('working_space')!=space:
            raise ValueError('For MOV/video choose its encoded colour space: Rec.709, HLG or PQ. Camera log footage needs a colour transform first.')
        if d['kind']=='video' and space in ('hlg_rec2020','pq_rec2020'):
            primaries=d.get('primaries')
            if primaries not in (None, '', 'unknown', 'unspecified', 'bt2020'):
                raise ValueError(f'This video declares {primaries} colour primaries, which cannot be interpreted as Rec.2020. Convert it to Rec.2020 HDR before loading.')
        return video_space(space) if d['kind']=='video' else space
    if d['kind']=='video':
        if d.get('working_space') in ('acescg','acescct','linear_rec709','srgb_display'):return video_space(d['working_space'])
        transfer=d.get('transfer'); primaries=d.get('primaries')
        if transfer in ('arib-std-b67','smpte2084'):
            if transfer=='smpte2084' and primaries=='smpte432':
                if d.get('matrix') not in ('bt709','bt2020nc') or d.get('range') not in ('tv','pc'):
                    raise ValueError('Display-P3 PQ video requires a tagged range and supported tagged YCbCr matrix (BT.709 or BT.2020 non-constant). Convert the source or correct its tags.')
                return 'pq_display_p3'
            if primaries!='bt2020':raise ValueError('HDR video must declare BT.2020 primaries, or choose its colour space explicitly.')
            return video_space('hlg_rec2020' if transfer=='arib-std-b67' else 'pq_rec2020')
        if transfer=='bt709' and primaries in ('bt709',None,'unknown'):return video_space('rec709_oetf')
        if transfer=='iec61966-2-1':return video_space('srgb_display')
        raise ValueError('This video has no supported colour tags. Choose its actual colour space. Convert camera log footage before loading.')
    if Path(d['files'][0]).suffix.lower()!='.exr':return 'srgb_display'
    first = None
    for path in d['files']:
        if Path(path).suffix.lower() != '.exr':
            raise ValueError('Image sequence contains mixed EXR and non-EXR frames.')
        try:
            current = _exr_auto_space(path)
        except ValueError as exc:
            raise ValueError(f'EXR colour metadata for {Path(path).name}: {exc}') from exc
        if first is None:first = current
        elif current != first:
            raise ValueError(f'EXR sequence has inconsistent colour spaces: {Path(path).name} is {current}, expected {first}. Convert the frames to one colour space before loading.')
    return first


def _exr_auto_space(path):
    import OpenImageIO as oiio
    inp=oiio.ImageInput.open(path)
    if inp is None:
        raise ValueError('Cannot open EXR header. Check that the frame is readable and not damaged.')
    try:
        spec=inp.spec();tag=str(spec.getattribute('oiio:ColorSpace') or spec.getattribute('colorSpace') or '').lower()
        chroma=spec.getattribute('chromaticities')
    finally:inp.close()
    tagged = ('acescct' if 'acescct' in tag else 'acescg' if 'acescg' in tag or tag == 'lin_ap1_scene' else
              'linear_rec709' if tag in ('linear rec.709','linear rec709','lin_rec709','linear_rec709','lin_rec709_scene') else None)
    standards = {
        'acescg': (.713,.293,.165,.830,.128,.044,.32168,.33767),
        'linear_rec709': (.64,.33,.30,.60,.15,.06,.3127,.3290),
    }
    detected = None
    if chroma:
        try:
            values = tuple(float(v) for v in chroma)
            detected = next((name for name, expected in standards.items()
                             if len(values) == 8 and all(abs(a-b) < .002 for a,b in zip(values,expected))), None)
        except (TypeError, ValueError):
            detected = None
        if detected is None:
            raise ValueError('EXR has unsupported or invalid chromaticities. Convert to ACEScg or linear Rec.709, or explicitly select its correct supported colour space.')
    if tagged:
        tag_primaries = 'acescg' if tagged == 'acescct' else tagged
        if detected and detected != tag_primaries:
            raise ValueError('EXR colour-space tag conflicts with its chromaticities. Correct the metadata or explicitly select the correct supported colour space.')
        return tagged
    if tag and tag not in ('linear', 'scene_linear', 'scene-linear', 'unknown'):
        raise ValueError('EXR has an unsupported colour-space tag. Convert it to ACEScg or linear Rec.709, or explicitly select its correct supported colour space.')
    if detected:return detected
    raise ValueError('Untagged EXR: choose ACEScg, ACEScct or linear Rec.709 to match the file.')

def resize(x,h,w,mode='bilinear'):
    return F.interpolate(x.permute(0,3,1,2),size=(h,w),mode=mode,**({'align_corners':False,'antialias':True} if mode=='bilinear' else {})).permute(0,2,3,1)

def plate_processing_size(width, height):
    """The smallest 64-pixel LTX grid enclosing both original dimensions."""
    return math.ceil(width/64)*64, math.ceil(height/64)*64
def resize_fullframe(x,h,w,resampler,is_mask=False):
    if is_mask:return resize(x,h,w,'area')
    if resampler=='comfy_lanczos':
        try:
            import comfy.utils
            return comfy.utils.common_upscale(x.permute(0,3,1,2),w,h,'lanczos','disabled').permute(0,2,3,1)
        except ImportError:
            pass
    return F.interpolate(x.permute(0,3,1,2),size=(h,w),mode='bicubic',align_corners=False,antialias=True).permute(0,2,3,1)
def crop_work(a,c,space,is_mask=False):
    x,y,w,h=c['rect']; rh,rw=c['resized']; ph,pw=c['padded']
    t=torch.from_numpy(a[y:y+h,x:x+w].copy()).float()[None]
    if t.ndim==3:t=t[...,None]
    if not is_mask:t=working(t,space,c.get('processing','HDR (ACEScct)'),is_hdr(c['space']))
    else:t=(t>.001).float()
    if c.get('framing_mode')=='Source resolution (pad, no resize)':
        pass  # Keep source pixels exact; only the model-grid padding below is added.
    elif c.get('framing_mode') in ('Full frame (original method)','Full frame (fit, no crop)','Plate resolution (stretch to next grid)','Full frame (stretch to working size)'):
        t=resize_fullframe(t,rh,rw,c.get('resampler','float32_bicubic_antialias'),is_mask)
    else:t=resize(t,rh,rw,'area' if is_mask else 'bilinear')
    if is_mask:t=(t>0).float()
    t=F.pad(t.permute(0,3,1,2),(0,pw-rw,0,ph-rh),mode='replicate').permute(0,2,3,1)
    return t

class ZuraPaintoutCrop:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{
        'plate_path':string(''), 'mask_path':string(''),
        'colour_space':(COLOUR_SPACES,),
        'start_frame':integer(0),'frame_count':integer(81,1,993),'sequence_fps':floating(25,1,120),
        'context_pixels':integer(128,32,2048),'max_crop_side':integer(768,128,4096),
        'repair_grow':integer(16,0,256),'feather_pixels':integer(0,0,256)},'optional':{'processing_mode':(PROCESSING_MODES,), 'framing_mode':(['Plate resolution (stretch to next grid)','Smart crop (experimental)','Full frame (original method)','Full frame (fit, no crop)','Source resolution (pad, no resize)','Full frame (stretch to working size)'],), 'render_width':integer(1152,64,4096), 'render_height':integer(640,64,4096), 'processing_scale':('FLOAT',{'default':1.0,'min':0.25,'max':1.0,'step':0.25}), 'mask_black_floor':('FLOAT',{'default':0.,'min':0.,'max':.20,'step':.01})}}
    RETURN_TYPES=('IMAGE','MASK','ZURA_PLATE','INT','INT','INT','FLOAT','STRING')
    RETURN_NAMES=('crop_frames','crop_mask','plate','width','height','padded_frames','fps','crop_report')
    FUNCTION='prepare'; CATEGORY=CATEGORY
    @classmethod
    def IS_CHANGED(cls,**kw):return float('nan')
    @cpu_frames
    def prepare(self,plate_path,mask_path,colour_space,start_frame,frame_count,sequence_fps,context_pixels,max_crop_side,repair_grow,feather_pixels,processing_mode='HDR (ACEScct)',framing_mode='Smart crop (experimental)',render_width=1152,render_height=640,processing_scale=1.0,mask_black_floor=0.0):
        if processing_scale not in (1.,.75,.5,.25):raise ValueError('Choose a supported processing scale')
        if not str(plate_path).strip():raise ValueError('Select the original footage before running the paintout')
        if not isinstance(mask_path,dict) and not str(mask_path).strip():raise ValueError('Select matching removal-mask footage: white = remove, black = keep')
        d=describe(plate_path);m=mask_path if isinstance(mask_path,dict) else describe(mask_path)
        if mask_black_floor:m={**m,'mask_black_floor':mask_black_floor}
        colour_space=selected_space(d,colour_space)
        if (m['width'],m['height'])!=(d['width'],d['height']):raise ValueError('Mask and plate dimensions must match exactly')
        if d['kind']=='video' and m['kind']=='video' and Fraction(d['fps_rational'])!=Fraction(m['fps_rational']):
            raise ValueError('Mask/plate fps mismatch. Use the exact same source frame rate.')
        if d['count'] and start_frame+frame_count>d['count']:raise ValueError('Requested plate frame range is too long')
        _check_plate_interval(d,start_frame,frame_count)
        if m['kind']=='video' and m['count']!=1:_check_plate_interval(m,start_frame,frame_count)
        W,H=d['width'],d['height']
        grid=32 if framing_mode=='Full frame (stretch to working size)' else 64
        if render_width%grid or render_height%grid:raise ValueError(f'Render width and height must be multiples of {grid}')
        if framing_mode not in ('Plate resolution (stretch to next grid)','Smart crop (experimental)','Full frame (original method)','Full frame (fit, no crop)','Source resolution (pad, no resize)','Full frame (stretch to working size)'):raise ValueError('Unknown framing mode')
        if framing_mode=='Plate resolution (stretch to next grid)':
            render_width,render_height=plate_processing_size(W,H)
            if max(render_width,render_height)>4096:raise ValueError('This plate exceeds the current 4096-pixel processing limit. No smaller proxy will be substituted.')
        if framing_mode=='Source resolution (pad, no resize)':
            render_width,render_height=math.ceil(W/64)*64,math.ceil(H/64)*64
            if max(render_width,render_height)>4096:raise ValueError('Source resolution exceeds 4096 pixels. Choose a smaller processing resolution.')
        if framing_mode!='Smart crop (experimental)':
            if framing_mode=='Full frame (original method)':
                aspect=render_width/render_height
                if W/H>aspect: cw,ch=round(H*aspect),H
                else:cw,ch=W,round(W/aspect)
                x0,y0=(W-cw)//2,(H-ch)//2
            else:x0,y0,cw,ch=0,0,W,H
            if framing_mode=='Source resolution (pad, no resize)':rw,rh=W,H
            elif framing_mode=='Full frame (fit, no crop)':
                scale=min(render_width/W,render_height/H);rw,rh=max(1,round(W*scale)),max(1,round(H*scale))
            else:rw,rh=render_width,render_height
            x1,y1=x0+cw,y0+ch
            has_mask=False
            for a in mask_frames(m,start_frame,frame_count):
                yy,xx=np.where(a>.001)
                if len(xx):
                    has_mask=True
                    if framing_mode=='Full frame (original method)' and (xx.min()<x0 or xx.max()>=x1 or yy.min()<y0 or yy.max()>=y1):raise ValueError('The removal mask extends outside the selected full-frame crop. Use Full frame (fit, no crop), or adjust the mask.')
            if not has_mask:raise ValueError('Mask is empty: white must mark the object to remove')
            w,h=cw,ch;pw,ph=render_width,render_height
        else:
            x0,y0,x1,y1=W,H,0,0
        if framing_mode=='Smart crop (experimental)':
            for a in mask_frames(m,start_frame,frame_count):
                yy,xx=np.where(a>.001)
                if len(xx):x0=min(x0,int(xx.min()));x1=max(x1,int(xx.max())+1);y0=min(y0,int(yy.min()));y1=max(y1,int(yy.max())+1)
            if x1<=x0:raise ValueError('Mask is empty: white must mark the object to remove')
            margin=max(context_pixels,repair_grow+feather_pixels+32)
            x0=max(0,x0-margin);y0=max(0,y0-margin);x1=min(W,x1+margin);y1=min(H,y1+margin)
            w,h=x1-x0,y1-y0;scale=min(float(processing_scale),max_crop_side/max(w,h));rw=max(1,round(w*scale));rh=max(1,round(h*scale))
            pw=max(64,math.ceil(rw/64)*64);ph=max(64,math.ceil(rh/64)*64)
        else:scale=max(rw/w,rh/h)
        padded=math.ceil((frame_count-1)/8)*8+1
        if framing_mode=='Smart crop (experimental)' and max_crop_side>2048:
            # Source-frame lists, concatenation, temporal tail and subsequent
            # two-stage padding coexist temporarily; do not start decoding if
            # the requested crop would consume the system's remaining RAM.
            from .subtitle_crop import ensure_subtitle_memory
            full_h,full_w=math.ceil(ph/128)*128,math.ceil(pw/128)*128
            estimate=padded*full_h*full_w*16*4 + W*H*12*2
            ensure_subtitle_memory(estimate)
        resampler=('comfy_lanczos' if processing_mode=='SDR (sRGB)' else 'float32_bicubic_antialias') if framing_mode!='Smart crop (experimental)' else 'bilinear'
        rate=d.get('fps_rational') or str(Fraction(str(d.get('fps',sequence_fps))).limit_denominator(1_000_000))
        c=dict(source=d,mask=m,space=colour_space,processing=processing_mode,start=start_frame,count=frame_count,fps=d.get('fps',sequence_fps),fps_rational=rate,rect=[x0,y0,w,h],resized=[rh,rw],padded=[ph,pw],grow=repair_grow,feather=feather_pixels,framing_mode=framing_mode,resampler=resampler)
        ims=[];ms=[];progress=frame_progress(frame_count)
        for a,b in zip(frames(d,start_frame,frame_count),mask_frames(m,start_frame,frame_count)):
            if a.shape[:2]!=(H,W) or b.shape!=(H,W):raise ValueError('Sequence resolution changes mid-shot')
            if mask_black_floor:b=(b>.5).astype(np.float32)
            ims.append(crop_work(a,c,colour_space));ms.append(crop_work(b,c,colour_space,True)[...,0])
            progress(len(ims))
        if len(ims)!=frame_count:
            raise ValueError('The plate and mask must cover every selected source frame.')
        image=torch.cat(ims);mask=torch.cat(ms)
        # Grow the conditioning mask at inference scale; final matte is built in original pixels.
        grow=math.ceil(repair_grow*scale)
        if grow:mask=grow_frame_masks(mask,grow)
        if m.get('protection_files'):
            for index in range(frame_count):
                protected=crop_work(protection_mask(m,start_frame+index),c,colour_space,True)[0,...,0]
                mask[index][protected>0]=0
        if padded>frame_count:
            image=torch.cat([image,image[-1:].expand(padded-frame_count,-1,-1,-1)])
            mask=torch.cat([mask,mask[-1:].expand(padded-frame_count,-1,-1)])
        report=f'{frame_count} delivered / {padded} inference frames, {c["fps"]:g} fps. {framing_mode}: {w}x{h} at ({x0},{y0}) -> {rw}x{rh}, padded to {pw}x{ph}. Resampler: {resampler}.'
        c['_work_images']=image;c['_work_mask']=mask
        return image,mask,c,pw,ph,padded,float(c['fps']),report

class ZuraPaintoutAnchors:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'plate':('ZURA_PLATE',),'anchors':string('[]',multiline=True)}}
    RETURN_TYPES=('ZURA_ANCHORS','STRING');RETURN_NAMES=('anchors','anchor_report');FUNCTION='load';CATEGORY=CATEGORY
    @classmethod
    def IS_CHANGED(cls,**kw):return float('nan')
    @cpu_frames
    def load(self,plate,anchors):
        rows=json.loads(anchors)
        if not isinstance(rows,list):raise ValueError('Anchors must be a JSON list of {frame,file,strength,enabled}')
        out=[];seen=set();report=[]
        for row in rows:
            if not row.get('enabled',True):continue
            f=int(row['frame']);f=plate['start']+plate['count']-1 if f==-1 else f
            i=f-plate['start']
            if not 0<=i<plate['count']:raise ValueError(f'Anchor frame {f} is outside selected source range')
            if i in seen:raise ValueError(f'Duplicate anchor frame {f}')
            seen.add(i);path=row['file'];a=read_image(path)
            if a.shape[:2]!=(plate['source']['height'],plate['source']['width']):raise ValueError(f'Anchor {f} must be a full-resolution painted plate, without cropping or resizing')
            if is_hdr(plate['space']) and plate.get('processing')!='SDR (sRGB)' and Path(path).suffix.lower() not in ('.exr','.tif','.tiff'):raise ValueError('HDR anchors must be EXR or high bit depth TIFF. Export paint frames using this pack first.')
            strength=float(row.get('strength',.75))
            if not 0<strength<=1:raise ValueError('Anchor strength must be >0 and <=1')
            anchor_space=row.get('colour_space') or ('acescg' if plate['space'] in ('hlg_rec2020','pq_rec2020','pq_display_p3') else plate['space'])
            out.append((i,crop_work(a,plate,anchor_space),strength));report.append(f'Source {f} -> local {i}: {Path(path).name} ({strength:g})')
        if not out:raise ValueError('Add at least one enabled manually painted clean anchor')
        return sorted(out,key=lambda x:x[0]),'\n'.join(report)

class ZuraPaintoutAnchorFiles:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'anchors':string('[]',multiline=True)}}
    RETURN_TYPES=('ZURA_ANCHOR_FILES',);RETURN_NAMES=('painted_files',);FUNCTION='select';CATEGORY=CATEGORY
    @classmethod
    def IS_CHANGED(cls,**kw):return float('nan')
    def select(self,anchors):
        rows=json.loads(anchors)
        if not isinstance(rows,list):raise ValueError('Painted frames must be a list')
        rows=[r for r in rows if r.get('enabled',True)]
        if not rows:raise ValueError('Browse to at least one manually painted clean frame')
        return (rows,)

def painted_bounds(d,rows,space,start,count,processing):
    """Infer one conservative repair rectangle from aligned painted originals.

    Coherent edited regions become seeds for optical-flow tracking. Additional
    anchors still help when subjects are occluded or leave the visible frame.
    """
    W,H=d['width'],d['height'];x0,y0,x1,y1=W,H,0,0;seen=set();seeds={}
    for row in rows:
        f=int(row['frame']);f=start+count-1 if f==-1 else f
        if not start<=f<start+count:raise ValueError(f'Painted frame {f} is outside the selected source range')
        if f in seen:raise ValueError(f'Duplicate painted frame {f}')
        seen.add(f)
        painted=read_image(row['file'])
        if painted.shape!=(H,W,3):raise ValueError('Painted frames must keep the original full-frame dimensions and alignment')
        original=next(frames(d,f,1))
        anchor_space=row.get('colour_space') or ('acescg' if space in ('hlg_rec2020','pq_rec2020','pq_display_p3') else space)
        source_work=working(torch.from_numpy(original),space,processing,is_hdr(space))
        paint_work=working(torch.from_numpy(painted),anchor_space,processing,is_hdr(space))
        changed=(source_work-paint_work).abs().amax(-1).numpy()>.025
        # Suppress codec/rounding texture before finding coherent painted edits.
        import cv2
        kernel=max(3,int(round(min(W,H)/150))|1)
        changed=cv2.medianBlur(changed.astype(np.uint8),kernel)
        components,labels,stats,_=cv2.connectedComponentsWithStats(changed,connectivity=8)
        eligible=np.where(stats[1:,cv2.CC_STAT_AREA]>=max(16,round(W*H/4000)))[0]+1
        if not len(eligible):continue
        seeds[f-start]=np.isin(labels,eligible).astype(np.uint8)*255
        for i in eligible:
            x,y,w,h,_=stats[i];x0=min(x0,int(x));y0=min(y0,int(y));x1=max(x1,int(x+w));y1=max(y1,int(y+h))
    if x1<=x0:raise ValueError('No painted changes detected. Use edited clean frames aligned with the original, with the correct colour space.')
    return track_painted_regions(d,seeds,space,start,count)

def track_painted_regions(d,seeds,space,start,count):
    """CPU optical-flow propagation between actual painted edits, with anchor resets."""
    import cv2
    W,H=d['width'],d['height'];scale=min(1.,576/max(W,H));w=max(16,round(W*scale));h=max(16,round(H*scale))
    seeds={i:cv2.resize(m,(w,h),interpolation=cv2.INTER_AREA) for i,m in seeds.items()}
    seeds={i:((m>32).astype(np.uint8)*255) for i,m in seeds.items()}
    grey=[]
    if d['kind']=='video':
        cap=cv2.VideoCapture(d['path']);cap.set(cv2.CAP_PROP_POS_FRAMES,start)
        try:
            for _ in range(count):
                ok,a=cap.read()
                if not ok:raise ValueError('Video ended during automatic paint tracking')
                grey.append(cv2.cvtColor(cv2.resize(a,(w,h)),cv2.COLOR_BGR2GRAY))
        finally:cap.release()
    else:
        for a in frames(d,start,count):
            small=torch.from_numpy(cv2.resize(a,(w,h)))
            view=working(small,space,'HDR (ACEScct)').numpy()
            grey.append(cv2.cvtColor((view.clip(0,1)*255).astype(np.uint8),cv2.COLOR_RGB2GRAY))
    dis=cv2.DISOpticalFlow_create(cv2.DISOPTICAL_FLOW_PRESET_FAST);dis.setFinestScale(1)
    yy,xx=np.mgrid[:h,:w].astype(np.float32)
    def warp(mask,dest,source):
        flow=dis.calc(dest,source,None)
        return cv2.remap(mask,xx+flow[...,0],yy+flow[...,1],cv2.INTER_NEAREST,borderMode=cv2.BORDER_CONSTANT)
    forward=[];mask=None
    for i in range(count):
        if i in seeds:mask=seeds[i].copy()
        elif mask is not None:mask=warp(mask,grey[i],grey[i-1])
        forward.append(mask.copy() if mask is not None else None)
    folder=Path(tempfile.gettempdir())/'zura_paintout_tracking'/uuid.uuid4().hex;folder.mkdir(parents=True)
    files=[None]*count;mask=None
    for i in range(count-1,-1,-1):
        if i in seeds:mask=seeds[i].copy()
        elif mask is not None:mask=warp(mask,grey[i],grey[i+1])
        combined=forward[i] if mask is None else mask if forward[i] is None else np.maximum(mask,forward[i])
        if i in seeds:combined=seeds[i]
        if combined is None:raise ValueError('Automatic tracking has no painted reference')
        combined=cv2.morphologyEx(combined,cv2.MORPH_CLOSE,np.ones((3,3),np.uint8))
        file=folder/f'{i:06d}.png';cv2.imwrite(str(file),combined);files[i]=str(file)
    return dict(kind='painted_tracking',width=W,height=H,count=count,start=start,files=files)

class ZuraPaintoutFromAnchors(ZuraPaintoutCrop):
    @classmethod
    def INPUT_TYPES(cls):
        schema=ZuraPaintoutCrop.INPUT_TYPES();del schema['required']['mask_path']
        schema['required']={'anchor_files':('ZURA_ANCHOR_FILES',),**schema['required']}
        return schema
    RETURN_TYPES=ZuraPaintoutCrop.RETURN_TYPES+('ZURA_ANCHORS',)
    RETURN_NAMES=ZuraPaintoutCrop.RETURN_NAMES+('painted_guides',)
    @cpu_frames
    def prepare(self,anchor_files,plate_path,colour_space,start_frame,frame_count,sequence_fps,context_pixels,max_crop_side,repair_grow,feather_pixels,processing_mode='HDR (ACEScct)',framing_mode='Smart crop (experimental)',render_width=1152,render_height=640):
        d=describe(plate_path);space=selected_space(d,colour_space)
        matte=painted_bounds(d,anchor_files,space,start_frame,frame_count,processing_mode)
        result=super().prepare(plate_path,matte,colour_space,start_frame,frame_count,sequence_fps,context_pixels,max_crop_side,repair_grow,feather_pixels,processing_mode,framing_mode,render_width,render_height)
        guides,_=ZuraPaintoutAnchors().load(result[2],json.dumps(anchor_files))
        result[2]['repair_method']='Painted differences propagated with CPU optical flow and reset at clean anchors'
        return (*result,guides)

class ZuraPaintoutFullFrame(ZuraPaintoutCrop):
    @classmethod
    def INPUT_TYPES(cls):
        schema=ZuraPaintoutCrop.INPUT_TYPES();del schema['required']['mask_path'];return schema
    def prepare(self,plate_path,colour_space,start_frame,frame_count,sequence_fps,context_pixels,max_crop_side,repair_grow,feather_pixels,processing_mode='SDR (sRGB)',framing_mode='Full frame (fit, no crop)',render_width=1152,render_height=640):
        d=describe(plate_path);matte=dict(kind='rectangle',width=d['width'],height=d['height'],count=d['count'],rect=[0,0,d['width'],d['height']])
        return super().prepare(plate_path,matte,colour_space,start_frame,frame_count,sequence_fps,context_pixels,max_crop_side,0,0,processing_mode,framing_mode,render_width,render_height)

class ZuraPaintoutApplyAnchors:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'positive':('CONDITIONING',),'negative':('CONDITIONING',),'vae':('VAE',),'latent':('LATENT',),'anchors':('ZURA_ANCHORS',)}}
    RETURN_TYPES=('CONDITIONING','CONDITIONING','LATENT');FUNCTION='apply';CATEGORY=CATEGORY
    def apply(self,positive,negative,vae,latent,anchors):
        import nodes
        cls=nodes.NODE_CLASS_MAPPINGS['LTXAddVideoICLoRAGuide']
        for index,image,strength in anchors:
            result=cls.execute(positive=positive,negative=negative,vae=vae,latent=latent,image=image,frame_idx=index,strength=strength,latent_downscale_factor=1.,crop='disabled',use_tiled_encode=False,tile_size=256,tile_overlap=64)
            positive,negative,latent=result[0],result[1],result[2]
        return positive,negative,latent

class ZuraPaintoutVAE:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'vae':('VAE',)}}
    RETURN_TYPES=('VAE',);FUNCTION='patch';CATEGORY=CATEGORY
    def patch(self,vae):
        vae.vae_dtype=torch.float32
        vae.first_stage_model.to(dtype=torch.float32)
        return (vae,)

def repair_matte(mask,grow,feather,protection=None):
    if not grow and not feather:
        alpha=np.clip(np.asarray(mask,dtype=np.float32),0,1).copy()
        if protection is not None:alpha[np.asarray(protection)>.001]=0
        return alpha,distance_transform_edt(~(alpha>.001))
    binary=mask>.001
    if not binary.any():return np.zeros_like(mask,dtype=np.float32),np.full(mask.shape,np.inf)
    expanded=maximum_filter(binary,size=2*grow+1) if grow else binary
    distance=distance_transform_edt(~expanded)
    alpha=np.clip(1-distance/max(feather,1),0,1) if feather else expanded.astype(np.float32)
    alpha[expanded]=1
    if protection is not None:alpha[np.asarray(protection)>.001]=0
    return alpha,distance


def composite_crop(original,generated,mask,grow,feather,match,fit_override=None,protection=None):
    if not (mask>.001).any():return original.copy(),dict(gain=[1,1,1],offset=[0,0,0])
    alpha,distance=repair_matte(mask,grow,feather,protection)
    gain=np.ones(3,dtype=np.float32);offset=np.zeros(3,dtype=np.float32)
    if match:
        # Only unchanged context outside the transition is eligible for colour fitting.
        ring=(distance>feather+2)&(distance<=feather+48)
        valid=ring & np.isfinite(generated).all(-1) & np.isfinite(original).all(-1)
        if valid.sum()>=64:
            a=generated[valid];b=original[valid]
            # Robust diagonal affine fit, bounded to avoid unstable relighting.
            aq=np.percentile(a,[20,50,80],axis=0);bq=np.percentile(b,[20,50,80],axis=0)
            spread=aq[2]-aq[0];gain=np.where(spread>1e-5,(bq[2]-bq[0])/np.maximum(spread,1e-5),1).clip(.8,1.25).astype(np.float32)
            offset=(bq[1]-gain*aq[1]).astype(np.float32)
    if fit_override is not None:
        gain=np.asarray(fit_override['gain'],dtype=np.float32);offset=np.asarray(fit_override['offset'],dtype=np.float32)
    adjusted=generated*gain+offset
    result=original.copy();active=alpha>0
    # Assignment only inside support guarantees identical untouched RGB pixels.
    result[active]=original[active]*(1-alpha[active,None])+adjusted[active]*alpha[active,None]
    return result,dict(gain=gain.tolist(),offset=offset.tolist())

def subtitle_matte(rect,source_size,feather):
    x,y,w,h=rect;source_width,source_height=source_size
    distance=np.full((h,w),np.inf,dtype=np.float32)
    if x>0:distance=np.minimum(distance,np.arange(1,w+1,dtype=np.float32)[None,:])
    if x+w<source_width:distance=np.minimum(distance,np.arange(w,0,-1,dtype=np.float32)[None,:])
    if y>0:distance=np.minimum(distance,np.arange(1,h+1,dtype=np.float32)[:,None])
    if y+h<source_height:distance=np.minimum(distance,np.arange(h,0,-1,dtype=np.float32)[:,None])
    alpha=np.clip(distance/max(1,int(feather)),0,1) if feather else np.ones((h,w),dtype=np.float32)
    alpha=alpha*alpha*(3-2*alpha)
    return alpha


def composite_subtitle_crop(original,generated,rect,source_size,feather):
    x,y,w,h=rect
    if original.shape!=generated.shape or original.shape[:2]!=(h,w):raise ValueError('The processed subtitle crop does not match its source.')
    alpha=subtitle_matte(rect,source_size,feather)
    return original*(1-alpha[...,None])+generated*alpha[...,None],alpha>0

def save_exr(path,a,space,half):
    # Delegate to the installed LTX EXR writer without its VAE-decode clamping.
    # The unclamped writer preserves negative plate values outside the repair.
    import sys
    registered=getattr(sys.modules.get('nodes'),'NODE_CLASS_MAPPINGS',{})
    writer=registered.get('LTXVHDRDecodePostprocess')
    if writer and space in ('acescg','acescct','linear_rec709'):
        import importlib
        primaries=importlib.import_module(writer.__module__.rsplit('.',1)[0]+'.hdr_color').Primaries
        writer._save_exr_frames_tagged(torch.from_numpy(np.ascontiguousarray(a))[None],str(Path(path).parent),Path(path).stem,half,primaries=primaries.REC709 if space=='linear_rec709' else primaries.ACESCG,color_space_tag={'acescg':'ACEScg','acescct':'ACEScct','linear_rec709':'sRGB'}[space])
        # Native sequence writer appends its own index, even for one frame.
        Path(path).with_name(Path(path).stem+'_00000.exr').replace(path)
        return
    import OpenImageIO as oiio
    spec=oiio.ImageSpec(a.shape[1],a.shape[0],3,oiio.HALF if half else oiio.FLOAT)
    spec.channelnames=('R','G','B');spec.attribute('oiio:ColorSpace',{'acescg':'ACEScg','acescct':'ACEScct','linear_rec709':'Linear Rec709','srgb_display':'sRGB','rec709_gamma24':'Rec709 Gamma 2.4','rec709_oetf':'Rec709 OETF'}[space]);spec.attribute('compression','zip')
    if space in ('acescg','acescct'):spec.attribute('chromaticities',oiio.TypeDesc('float[8]'),(.713,.293,.165,.830,.128,.044,.32168,.33767))
    else:spec.attribute('chromaticities',oiio.TypeDesc('float[8]'),(.64,.33,.30,.60,.15,.06,.3127,.3290))
    out=oiio.ImageOutput.create(str(path))
    if not out or not out.open(str(path),spec):raise RuntimeError(f'Cannot create EXR: {path}')
    try:
        if not out.write_image(a.astype(np.float32)):raise RuntimeError(out.geterror())
    finally:out.close()

def _full_frame_delivery(plate,match_context):
    source=plate['source'];mask=plate['mask']
    width,height=source['width'],source['height']
    full=(0,0,width,height)
    return (not match_context and not plate.get('subtitle_full_crop')
            and not plate['grow'] and not plate['feather']
            and tuple(plate['rect'])==full and mask['kind']=='rectangle'
            and tuple(mask['rect'])==full and (mask['width'],mask['height'])==(width,height)
            and not mask.get('protection_files'))


class ZuraPaintoutUncrop:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'decoded_crop':('IMAGE',),'plate':('ZURA_PLATE',),'output_name':string('paintout/take'),'precision':(['float32','float16'],),'match_context':('BOOLEAN',{'default':True})},'optional':{'export_format':(EXPORT_FORMATS,), 'motion_preview':('BOOLEAN',{'default':True}), 'ae_frame_contract':string(''), 'restore_source_size':('BOOLEAN',{'default':True}), 'verify_source_clock':('BOOLEAN',{'default':False}), 'preserve_source_sdr':('BOOLEAN',{'default':False}), 'preserve_add_surrounds':('BOOLEAN',{'default':False}), 'addition_surface_frame':integer(-1,-1)}}
    RETURN_TYPES=('STRING',);RETURN_NAMES=('saved_sequence',);OUTPUT_NODE=True;FUNCTION='save';CATEGORY=CATEGORY
    @cpu_frames
    def save(self,decoded_crop,plate,output_name,precision,match_context,export_format='EXR sequence',motion_preview=False,ae_frame_contract='',restore_source_size=True,verify_source_clock=False,preserve_source_sdr=False,preserve_add_surrounds=False,addition_surface_frame=-1):
        import folder_paths
        if preserve_source_sdr:
            if export_format!='SDR video' or plate['space'] not in ('srgb_display','rec709_oetf','rec709_gamma24'):
                raise ValueError('Source signal preservation requires sRGB or Rec.709 SDR video.')
            plate={**plate,'sdr_delivery_encoding':plate['space']}
        if ae_frame_contract:
            from ..comfylink.frame_contract import validate_interval
            source=plate['source']
            validate_interval(json.loads(ae_frame_contract),frames=plate['count'],fps=plate['fps'],
                width=source['width'],height=source['height'])
        if len(decoded_crop)<plate['count']:raise ValueError('Decoded sequence is shorter than source range')
        ph,pw=plate['padded'];rh,rw=plate['resized'];x,y,w,h=plate['rect']
        if tuple(decoded_crop.shape[1:3])!=(ph,pw):raise ValueError('Decoded crop size differs from crop metadata')
        full_frame=_full_frame_delivery(plate,match_context)
        if addition_surface_frame >= 0 and (not preserve_add_surrounds or not restore_source_size
                or not plate['start'] <= addition_surface_frame < plate['start']+plate['count']):
            raise ValueError('Select a surface reference frame inside the addition clip.')
        if not restore_source_size and (ae_frame_contract or not full_frame):
            raise ValueError('This delivery needs the source dimensions. Enable Return at source resolution.')
        base=Path(folder_paths.get_output_directory());relative=Path(output_name)
        if relative.is_absolute() or '..' in relative.parts:raise ValueError('Output name must be relative to ComfyUI output')
        root=base/relative;root.parent.mkdir(parents=True,exist_ok=True)
        for i in range(1,100000):
            target=root.parent/f'{root.name}_{i:04d}'
            try:target.mkdir();break
            except FileExistsError:continue
        else:raise RuntimeError('No free output folder')
        from .media import Delivery
        delivery=Delivery(target,plate,export_format,motion_preview)
        from .mask_exports import MaskExports,sequence_exports,save_still_png
        mask_exports=MaskExports(target,plate,base)
        try:
            still_exports=[]
            metrics=[]; shared_fit=None
            if match_context and not preserve_add_surrounds and not plate.get('subtitle_full_crop'):
                # One robust correction for the whole selected shot, avoiding framewise grade pumping.
                fits=[]
                fit_frames=set(np.linspace(0,plate['count']-1,min(12,plate['count']),dtype=int).tolist())
                for i,(a,m) in enumerate(zip(frames(plate['source'],plate['start'],plate['count']),mask_frames(plate['mask'],plate['start'],plate['count']))):
                    if i not in fit_frames:continue
                    raw=decoded_crop[i:i+1,:rh,:rw,:3].detach().float().cpu()
                    generated=resize(unworking(raw,plate['space'],plate.get('processing','HDR (ACEScct)')),h,w)[0].numpy()
                    src=to_linear(torch.from_numpy(a[y:y+h,x:x+w].copy()),plate['space']).numpy()
                    _,fit=composite_crop(src,generated,m[y:y+h,x:x+w],plate['grow'],plate['feather'],True,protection=protection_mask(plate['mask'],plate['start']+i)[y:y+h,x:x+w])
                    fits.append(fit)
                shared_fit={key:np.median([f[key] for f in fits],axis=0).tolist() for key in ('gain','offset')}
            progress=frame_progress(plate['count'])
            def decoded_frame(i):
                raw=decoded_crop[i:i+1,:rh,:rw,:3].detach().float().cpu()
                working=unworking(raw,plate['space'],plate.get('processing','HDR (ACEScct)'))
                return (resize(working,h,w) if restore_source_size else working)[0]

            surface=None
            if addition_surface_frame >= 0:
                from .addition_matte import addition_matte
                from .addition_surface import AdditionSurface
                plate_source=plate['source']
                source_anchor=next(frames(plate_source,addition_surface_frame,1))[y:y+h,x:x+w]
                selection=next(mask_frames(plate['mask'],addition_surface_frame,1))[y:y+h,x:x+w]
                protected=protection_mask(plate['mask'],addition_surface_frame)[y:y+h,x:x+w]
                anchor=addition_surface_frame-plate['start']
                generated=decoded_frame(anchor)
                rendered=from_linear(generated,plate['space']).numpy()
                matte=addition_matte(source_anchor,rendered,selection)
                matte[protected>.001]=0
                surface=AdditionSurface(generated.numpy(),matte,(x,y),(plate_source['width'],plate_source['height']))
                motion=surface.track(frames(plate_source,plate['start'],plate['count']),anchor,plate['count'])
                originals=frames(plate_source,plate['start'],plate['count'])
            elif full_frame:
                # The entire source raster is replaced. Its pixels and matte
                # distances cannot affect the result, so avoid a second decode.
                originals=range(plate['count'])
            else:
                originals=zip(frames(plate['source'],plate['start'],plate['count']),
                              mask_frames(plate['mask'],plate['start'],plate['count']))
            for i,original in enumerate(originals):
                if surface is not None:
                    a=original
                    protected=protection_mask(plate['mask'],plate['start']+i)
                    src=to_linear(torch.from_numpy(a),plate['space']).numpy()
                    result,matte=surface.composite(src,motion[i],protected)
                    support=matte>0
                    a[support]=from_linear(torch.from_numpy(result[support]),plate['space']).numpy()
                    fit=dict(gain=[1,1,1],offset=[0,0,0])
                    mask_exports.append(matte)
                elif full_frame:
                    generated=decoded_frame(i)
                    a=from_linear(generated,plate['space']).numpy()
                    fit=dict(gain=[1,1,1],offset=[0,0,0])
                    mask_exports.append_full_frame()
                else:
                    generated=decoded_frame(i)
                    a,m=original
                    src=to_linear(torch.from_numpy(a[y:y+h,x:x+w].copy()),plate['space']).numpy()
                    protected=protection_mask(plate['mask'],plate['start']+i)[y:y+h,x:x+w]
                    if preserve_add_surrounds:
                        from .addition_matte import addition_matte
                        rendered=from_linear(generated,plate['space']).numpy()
                        matte=addition_matte(a[y:y+h,x:x+w],rendered,m[y:y+h,x:x+w])
                        matte[protected>.001]=0
                        support=matte>0
                        result=src.copy()
                        weight=matte[support,None]
                        result[support]+=(generated.numpy()[support]-src[support])*weight
                        fit=dict(gain=[1,1,1],offset=[0,0,0])
                    elif plate.get('subtitle_full_crop'):
                        result,support=composite_subtitle_crop(src,generated.numpy(),plate['rect'],(a.shape[1],a.shape[0]),plate.get('subtitle_feather',16))
                        matte=subtitle_matte(plate['rect'],(a.shape[1],a.shape[0]),plate.get('subtitle_feather',16))
                        fit=dict(gain=[1,1,1],offset=[0,0,0])
                    else:
                        result,fit=composite_crop(src,generated.numpy(),m[y:y+h,x:x+w],plate['grow'],plate['feather'],False,shared_fit,protection=protected)
                        matte=repair_matte(m[y:y+h,x:x+w],plate['grow'],plate['feather'],protected)[0]
                    full_matte=np.zeros(a.shape[:2],dtype=np.float32);full_matte[y:y+h,x:x+w]=matte;mask_exports.append(full_matte)
                    encoded=from_linear(torch.from_numpy(result),plate['space']).numpy()
                    # Keep original encoded values outside the matte, including negatives and HDR highlights.
                    if not preserve_add_surrounds and not plate.get('subtitle_full_crop'):
                        matte=maximum_filter(m[y:y+h,x:x+w]>.001,size=2*plate['grow']+1)
                        support=distance_transform_edt(~matte)<plate['feather'] if plate['feather'] else matte
                        support|=matte
                        support[protected>.001]=False
                        if not matte.any():support[:]=False
                    region=a[y:y+h,x:x+w].copy();region[support]=encoded[support]
                    a[y:y+h,x:x+w]=region
                pixels=torch.from_numpy(a)
                if export_format not in ('HLG video','SDR video'):
                    # Preserve original ACEScg EXR pixels exactly. Other sources are delivered in ACEScg.
                    master=a if plate['space']=='acescg' else to_linear(pixels,plate['space']).numpy()
                    save_exr(target/f'frame_{plate["start"]+i:06d}.exr',master,'acescg',precision=='float16')
                if plate['count']==1 and not is_hdr(plate['space']) and export_format=='SDR video':still_exports.append(save_still_png(target,base,a))
                delivery.append(pixels if preserve_source_sdr else to_linear(pixels,plate['space']))
                metrics.append(fit)
                progress(i+1)
            exports=mask_exports.finish()+sequence_exports(target,base)+still_exports
            metadata=dict(exports=exports,plate={k:v for k,v in plate.items() if not k.startswith('_')},precision=precision,match_context=match_context,colour_fits=metrics,notes='RGB only. Source alpha/AOV/header metadata are not copied. Video exports copy source audio when present, trimmed to the selected range. Sequence fps is authoritative.')
            if surface is not None:
                metadata['surface_track']=dict(reference_frame=addition_surface_frame,
                                               contact=surface.contact.tolist(),
                                               transforms=np.asarray(motion).tolist())
            (target/'paintout.json').write_text(json.dumps(metadata,indent=2),encoding='utf-8')
            previews=delivery.finish()
            if verify_source_clock:
                from ..artist_studio.source_timing import verify_frame_clock
                master=next((file for file in previews.get('images',[]) if file['filename'].endswith('.mov')),None)
                if master is None:
                    raise ValueError('The relight run did not create a video master to verify.')
                verify_frame_clock(base/master['subfolder']/master['filename'],plate['count'],
                                   Fraction(str(plate['fps_rational'])),w if restore_source_size else rw,h if restore_source_size else rh)
            return {'ui':{'text':[f'Saved {plate["count"]} frames: {target}'], 'zura_saved_sequence':[str(target)],'zura_exports':exports, **previews},'result':(str(target),)}
        finally:mask_exports.abort()

class ZuraPaintoutExportFrames:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'plate_path':string(''),'colour_space':(COLOUR_SPACES,),'frame_numbers':string('0, 40, 80'),'output_name':string('paintout/paint_frames')}}
    RETURN_TYPES=('STRING',);RETURN_NAMES=('anchor_manifest',);OUTPUT_NODE=True;FUNCTION='export';CATEGORY=CATEGORY
    @classmethod
    def IS_CHANGED(cls,**kw):return float('nan')
    def export(self,plate_path,colour_space,frame_numbers,output_name):
        import folder_paths
        d=describe(plate_path)
        colour_space=selected_space(d,colour_space)
        indices=[int(t.strip()) for t in frame_numbers.split(',') if t.strip()]
        if not indices or len(set(indices))!=len(indices):raise ValueError('Enter distinct zero-based frame numbers separated by commas')
        if any(i<0 or (d['count'] and i>=d['count']) for i in indices):raise ValueError('Requested paint frame is outside the plate range')
        relative=Path(output_name)
        if relative.is_absolute() or '..' in relative.parts:raise ValueError('Use a relative output folder')
        base=Path(folder_paths.get_output_directory())/relative;base.parent.mkdir(parents=True,exist_ok=True)
        for i in range(1,100000):
            target=base.parent/f'{base.name}_{i:04d}'
            try:target.mkdir();break
            except FileExistsError:continue
        else:raise RuntimeError('No free output folder')
        rows=[]
        for f in sorted(indices):
            path=target/f'paint_{f:06d}.exr';a=next(frames(d,f,1));save_exr(path,to_linear(torch.from_numpy(a),colour_space).numpy(),'acescg',False)
            rows.append(dict(frame=f,file=str(path),strength=.75,enabled=True,colour_space='acescg'))
        manifest=json.dumps(rows,indent=2);(target/'anchors.json').write_text(manifest,encoding='utf-8')
        return {'ui':{'text':[f'Paint the exported full-frame EXRs, preserving colour space and dimensions. Anchor list: {target / "anchors.json"}',manifest]},'result':(manifest,)}

class ZuraPaintoutTake:
    @classmethod
    def INPUT_TYPES(cls):return {'required':{'plate':('ZURA_PLATE',)}}
    RETURN_TYPES=('IMAGE','MASK','INT','INT','INT','FLOAT');RETURN_NAMES=('images','mask','width','height','frames','fps');FUNCTION='unpack';CATEGORY=CATEGORY
    def unpack(self,plate):
        im=plate['_work_images'];return im,plate['_work_mask'],im.shape[2],im.shape[1],im.shape[0],float(plate['fps'])

NODE_CLASS_MAPPINGS={c.__name__:c for c in (ZuraPaintoutCrop,ZuraPaintoutAnchors,ZuraPaintoutAnchorFiles,ZuraPaintoutFromAnchors,ZuraPaintoutFullFrame,ZuraPaintoutApplyAnchors,ZuraPaintoutVAE,ZuraPaintoutUncrop,ZuraPaintoutExportFrames,ZuraPaintoutTake)}
NODE_DISPLAY_NAME_MAPPINGS=dict(ZuraPaintoutCrop='Load High Bit Depth Footage',ZuraPaintoutAnchors='Painted Clean Frames',ZuraPaintoutApplyAnchors='Apply Painted Anchors',ZuraPaintoutVAE='HDR VAE Float32',ZuraPaintoutUncrop='Blend + Export EXR / HLG',ZuraPaintoutExportFrames='Export Frames for Manual Paint')
NODE_DISPLAY_NAME_MAPPINGS.update(ZuraPaintoutAnchorFiles='Painted Clean Frames',ZuraPaintoutFromAnchors='Load High Bit Depth Footage')
