"""Frame-preserving viewport proxy for silent, portrait MAGI-2 reference videos."""
from pathlib import Path
import hashlib, os, subprocess, uuid
import folder_paths
from comfy_api.latest import InputImpl

class MAGI2LocalViewport:
    CATEGORY = "MAGI-2"
    RETURN_TYPES = ("VIDEO",)
    RETURN_NAMES = ("guide",)
    FUNCTION = "prepare"
    DESCRIPTION = "Reduce a full 9:16 clay viewport for conditioning. Retains timing. Silent guide only. The output video and look reference stay full resolution."
    @classmethod
    def INPUT_TYPES(cls):
        return {"required":{"video":("VIDEO",),"guide_size":(["224 x 400","288 x 512","Original"],)}}
    def prepare(self,video,guide_size):
        if guide_size == "Original": return (video,)
        stream = video.get_stream_source()
        if not isinstance(stream,(str,os.PathLike)) or not Path(stream).is_file():
            raise ValueError("Use a local file with Load Video.")
        if hasattr(video, "get_active_trim_window") and any(video.get_active_trim_window()):
            raise ValueError("Trim and save the guide first to preserve its exact timing.")
        src=Path(stream).resolve()
        width,height=video.get_dimensions()
        if abs(width/height-9/16)>.02:
            raise ValueError("Load a portrait 9:16 guide or select Original.")
        w,h=map(int,guide_size.split(" x "))
        if width <= w and height <= h:return (video,)
        work=Path(folder_paths.get_temp_directory())/"magi2_viewports"
        work.mkdir(parents=True,exist_ok=True)
        info=src.stat()
        key=hashlib.sha256(repr((str(src),info.st_mtime_ns,info.st_size,w,h)).encode()).hexdigest()
        target=work/(key+".mp4")
        if not target.exists():
            temp=work/(uuid.uuid4().hex+".mp4")
            try:
                cmd=['ffmpeg','-nostdin','-loglevel','error','-i',str(src),'-vf',f'scale={w}:{h}:flags=lanczos,setsar=1','-an','-c:v','libx264','-crf','10','-pix_fmt','yuv420p',str(temp)]
                subprocess.run(cmd,check=True,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),timeout=180)
                os.replace(temp,target)
            finally:
                temp.unlink(missing_ok=True)
        return (InputImpl.VideoFromFile(str(target)),)

NODE_CLASS_MAPPINGS={"MAGI2LocalViewport":MAGI2LocalViewport}
NODE_DISPLAY_NAME_MAPPINGS={"MAGI2LocalViewport":"MAGI-2 · Viewport guide"}
