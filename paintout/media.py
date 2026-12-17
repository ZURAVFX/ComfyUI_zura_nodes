"""Small streaming delivery adapter around ComfyUI's installed HDR/video nodes."""
from .media_tools import find_media_tool
from pathlib import Path
import io
import json
import subprocess
from fractions import Fraction
import torch
import numpy as np
from .paintout import resize, sdr_view

def correct_video_clock(path,fps,hdr=False,rec709=False):
    rate=Fraction(str(fps)).limit_denominator(100000)
    temp=path.with_name(path.stem+'_clock'+path.suffix)
    ticks=rate.denominator;timescale=rate.numerator
    # Native encoded chunks use millisecond clocks. Rebuild the continuous
    # source clock after concatenation, without re-encoding image samples.
    # Packet-count expressions need no prescale option (absent in older FFmpeg).
    expression=f'setts=pts=N*{ticks}/{timescale}/TB:dts=N*{ticks}/{timescale}/TB:duration={ticks}/{timescale}/TB'
    # Native chunk concatenation can drop primaries/transfer metadata. Set the
    # final H.264 VUI and MP4 colour fields together, without re-encoding pixels.
    if hdr:expression+=',h264_metadata=colour_primaries=9:transfer_characteristics=18:matrix_coefficients=9'
    colour=['-color_primaries','bt2020','-color_trc','arib-std-b67','-colorspace','bt2020nc'] if hdr else []
    if rec709:
        if path.suffix.lower()=='.mov':
            expression+=',prores_metadata=color_primaries=bt709:color_trc=bt709:colorspace=bt709'
        else:
            expression+=',h264_metadata=colour_primaries=1:transfer_characteristics=1:matrix_coefficients=1'
        colour=['-color_primaries','bt709','-color_trc','bt709','-colorspace','bt709','-movflags','+write_colr']
    subprocess.run([find_media_tool('ffmpeg'),'-v','error','-i',str(path),'-map','0:v:0','-c:v','copy','-bsf:v',expression,*colour,'-video_track_timescale',str(timescale),'-y',str(temp)],check=True,capture_output=True)
    temp.replace(path)

def copy_source_audio(path,plate):
    """Trim original audio to the selected image range; preserve video samples."""
    source=plate.get('source',{})
    if source.get('kind')!='video':return False
    probe=subprocess.run([find_media_tool('ffprobe'),'-v','error','-select_streams','a:0','-show_entries','stream=index','-of','csv=p=0',source['path']],check=True,capture_output=True,text=True)
    if not probe.stdout.strip():return False
    temporary=path.with_name(path.stem+'_audio'+path.suffix)
    start=plate['start']/plate['fps'];duration=plate['count']/plate['fps']
    subprocess.run([find_media_tool('ffmpeg'),'-v','error','-i',str(path),'-ss',str(start),'-i',source['path'],'-map','0:v:0','-map','1:a:0','-c:v','copy','-c:a','pcm_s24le' if path.suffix.lower()=='.mov' else 'aac','-af','asetpts=PTS-STARTPTS','-t',str(duration),'-movflags','+faststart+write_colr','-y',str(temporary)],check=True,capture_output=True)
    temporary.replace(path)
    return True

class Delivery:
    def __init__(self,target,plate,format,preview):
        self.target=target;self.plate=plate;self.hdr='HLG' in format or 'ProRes' in format;self.sdr='SDR' in format;self.preview=preview
        self.sdr_encoding=plate.get('sdr_delivery_encoding','srgb_display')
        self.hdr_chunks=[];self.sdr_chunks=[];self.preview_chunks=[];self.pending=[]

    def append(self,pixels):
        if not(self.hdr or self.sdr or self.preview):return
        self.pending.append(pixels)
        # Full-size frames never accumulate over the entire shot in RAM.
        if len(self.pending)>=4:self.flush()

    def flush(self):
        if not self.pending:return
        if self.preview:
            from comfy_extras.nodes_video import CreateVideo
        x=torch.stack(self.pending);self.pending=[]
        encoded='sdr_delivery_encoding' in self.plate
        if self.sdr:
            from .paintout import is_hdr
            sdr=x if encoded else sdr_view(x,is_hdr(self.plate['space']))
            h,w=sdr.shape[1:3]
            from ..artist_studio.hdr_prores import write_prores4444
            part=self.target/f'.prores_sdr_part_{len(self.sdr_chunks):05d}.mov'
            self.sdr_chunks.append(write_prores4444(sdr,part,width=w,height=h,count=len(sdr),fps=self.plate['fps'],source_space=self.sdr_encoding))
        if self.hdr:
            from ..artist_studio.hdr_prores import write_prores4444
            h,w=x.shape[1:3]
            part=self.target/f'.prores_part_{len(self.hdr_chunks):05d}.mov'
            # HDR callers pass scene-linear ACEScg, even for a Rec.709/PQ/HLG input.
            self.hdr_chunks.append(write_prores4444(x,part,width=w,height=h,count=len(x),
                fps=self.plate['fps'],source_space='acescg'))
        if self.preview:
            h,w=x.shape[1:3];scale=min(1,960/max(h,w))
            h=max(2,round(h*scale/2)*2);w=max(2,round(w*scale/2)*2)
            # SDR processing stays display-referred; HDR viewing uses a fixed shoulder.
            from .paintout import is_hdr
            shoulder=is_hdr(self.plate['space'])
            resized=resize(x,h,w)
            sdr=resized if encoded else sdr_view(resized,shoulder)
            video=CreateVideo.execute(sdr,self.plate['fps'],bit_depth=8,color_space='sRGB',codec='none')[0]
            self.preview_chunks.append(self.encode_chunk(video))

    def encode_odd_chunk(self, images, hdr):
        """4:4:4 supports odd plate dimensions without adding delivery pixels."""
        from comfy_api.latest import InputImpl
        h,w=images.shape[1:3]
        pixels=(images.detach().cpu().clamp(0,1).numpy()*65535).round().astype('<u2')
        rate=str(self.plate.get('fps_rational',self.plate['fps']))
        colour=['-color_primaries','bt2020','-color_trc','arib-std-b67','-colorspace','bt2020nc'] if hdr else ['-color_primaries','bt709','-color_trc','iec61966-2-1','-colorspace','bt709']
        command=[find_media_tool('ffmpeg'),'-v','error','-f','rawvideo','-pix_fmt','rgb48le','-s',f'{w}x{h}','-r',rate,'-i','pipe:0','-an','-c:v','libx264','-pix_fmt','yuv444p10le','-preset','ultrafast','-crf','18','-bf','0',*colour,'-f','matroska','pipe:1']
        result=subprocess.run(command,input=pixels.tobytes(),capture_output=True,check=True)
        return InputImpl.VideoFromFile(io.BytesIO(result.stdout))

    @staticmethod
    def encode_chunk(video):
        from comfy_api.latest import InputImpl, Types
        buffer=io.BytesIO()
        # No B-frame delay at chunk joins. Native concatenation can remux these.
        video.save_to(buffer,format=Types.VideoContainer.MKV,codec=Types.VideoCodec.H264,preset='ultrafast',crf=18)
        return InputImpl.VideoFromFile(buffer)

    def finish(self):
        self.flush()
        if not(self.hdr_chunks or self.sdr_chunks or self.preview_chunks):return {}
        import folder_paths
        results=[]
        rec709=self.sdr_encoding in ('rec709_oetf','rec709_gamma24')
        for name,chunks in [('paintout_ProRes4444.mov',self.hdr_chunks),('paintout_SDR_ProRes4444.mov',self.sdr_chunks),('motion_preview_SDR.mp4',self.preview_chunks)]:
            if not chunks:continue
            path=self.target/name
            receipt={}
            if name.endswith('.mov'):
                from ..artist_studio.model_downloads import _publish_verified
                listing=self.target/'.prores_parts.txt';joined=self.target/'.prores_joined.mov'
                listing.write_text(''.join("file '"+part.resolve().as_posix().replace("'","'\\''")+"'\n" for part in chunks),encoding='utf-8')
                try:
                    clipped=sum(json.loads(part.with_suffix('.mov.json').read_text(encoding='utf-8'))['clippedSamples'] for part in chunks)
                    rate=Fraction(str(self.plate.get('fps_rational',self.plate['fps']))).limit_denominator(100000)
                    subprocess.run([find_media_tool('ffmpeg'),'-v','error','-nostdin','-f','concat','-safe','0','-i',str(listing),'-c','copy','-movflags','+faststart+write_colr','-n',str(joined)],check=True,capture_output=True)
                    correct_video_clock(joined,self.plate.get('fps_rational',self.plate['fps']),
                                        rec709=rec709 and '_SDR_' in name)
                    _publish_verified(joined,path)
                    receipt={'schemaVersion':1,'codec':'prores4444','colour':{'encoding':self.sdr_encoding if '_SDR_' in name else 'acescg','sceneLinear':'_SDR_' not in name},
                             'samplePolicy':'working_rgb_no_transfer_or_gamut_transform','clippedSamples':clipped,
                             'frameRate':{'numerator':rate.numerator,'denominator':rate.denominator}}
                    path.with_suffix('.mov.json').write_text(json.dumps(receipt),encoding='utf-8')
                finally:
                    listing.unlink(missing_ok=True);joined.unlink(missing_ok=True)
                    for part in chunks:part.unlink(missing_ok=True);part.with_suffix('.mov.json').unlink(missing_ok=True)
            else:
                from comfy_api.latest import InputImpl, Types
                video=InputImpl.VideoFromList(chunks,codec=Types.VideoCodec.H264)
                video.save_to(str(path),format=Types.VideoContainer.MP4,codec=Types.VideoCodec.AUTO)
                correct_video_clock(path,self.plate.get('fps_rational',self.plate['fps']),rec709=rec709)
            copy_source_audio(path,self.plate)
            rel=path.relative_to(Path(folder_paths.get_output_directory()))
            results.append({'filename':rel.name,'subfolder':str(rel.parent).replace('\\','/'),'type':'output',
                            **{key:receipt[key] for key in ('colour','clippedSamples') if key in receipt}})
        # Comfy's standard video preview UI supports playback, seeking and looping.
        return {'images':results,'animated':(True,)} if results else {}
