"""Exact source selection and delivery for Studio's native FILM graph."""
from fractions import Fraction
from pathlib import Path
import subprocess
import tempfile

import numpy as np
import torch

from .alpha_video import _pin, _read_exact, _source, _tool, probe_source


MAX_FRAMES = 145
MAX_OUTPUT_PIXELS = 250_000_000
MAX_FPS = 120
CATEGORY = "Zura Studio/video"


def interpolation_timing(count, rate, multiplier, multiply_fps):
    rate = Fraction(rate)
    if type(count) is not int or not 2 <= count <= MAX_FRAMES:
        raise ValueError(f"Select between 2 and {MAX_FRAMES} source frames.")
    if type(multiplier) is not int or not 2 <= multiplier <= 16:
        raise ValueError("Choose an interpolation multiplier from 2× to 16×.")
    if type(multiply_fps) is not bool:
        raise ValueError("Choose an output frame rate mode.")
    output_rate = rate * multiplier if multiply_fps else rate
    if not 1 <= rate <= MAX_FPS or output_rate > MAX_FPS:
        raise ValueError("The output exceeds 120 fps. Lower the multiplier or keep source FPS.")
    return (count - 1) * multiplier + 1, count * multiplier, output_rate


class ZuraInterpolationSource:
    CATEGORY = CATEGORY
    FUNCTION = "read"
    RETURN_TYPES = ("IMAGE", "ZURA_INTERPOLATION_SELECTION")
    RETURN_NAMES = ("source frames", "source timing")

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {
            "source_path": ("STRING", {"default": ""}),
            "start_frame": ("INT", {"default": 0, "min": 0}),
            "frame_count": ("INT", {"default": 24, "min": 2, "max": MAX_FRAMES}),
            "multiplier": ("INT", {"default": 2, "min": 2, "max": 16}),
            "multiply_fps": ("BOOLEAN", {"default": True}),
        }}

    @classmethod
    def IS_CHANGED(cls, source_path, **_):
        try:
            return tuple(_pin(_source(source_path)).values())
        except (ValueError, OSError):
            return float("nan")

    def read(self, source_path, start_frame, frame_count, multiplier, multiply_fps):
        return self.read_range(source_path, start_frame, frame_count,
                               lambda rate: interpolation_timing(frame_count, rate, multiplier, multiply_fps),
                               1 if multiply_fps else multiplier, "Frame interpolation")

    def read_range(self, source_path, start_frame, frame_count, timing, slowdown, label):
        from comfy.model_management import throw_exception_if_processing_interrupted

        path = _source(source_path)
        pin = _pin(path)
        try:
            source = probe_source(path)
        except (ValueError, RuntimeError) as error:
            raise ValueError(str(error).replace("Alpha video processing", "Video inspection")
                             .replace("before generating alpha", "before interpolating")
                             .replace("Generate alpha", label)
                             .replace("keep the matte aligned", "keep interpolation aligned")) from error
        rate = Fraction(source["fps_rational"])
        native_count, count, output_rate = timing(rate)
        if type(start_frame) is not int or start_frame < 0 or start_frame + frame_count > source["source_frames"]:
            raise ValueError("Select a frame range within the source clip.")
        width, height = source["width"], source["height"]
        if min(width, height) < 64:
            raise ValueError("Source frames must be at least 64 pixels wide and high.")
        if count * width * height > MAX_OUTPUT_PIXELS:
            raise ValueError("This selection produces too many pixels. Shorten the range or lower the multiplier where available.")
        frames = torch.empty((frame_count, height, width, 3), dtype=torch.float32)
        select = f"trim=start_frame={start_frame}:end_frame={start_frame + frame_count},setpts=PTS-STARTPTS"
        command = [_tool("ffmpeg"), "-v", "error", "-nostdin", "-noautorotate", "-i", str(path),
                   "-map", "0:v:0", "-an", "-vf", select, "-fps_mode", "passthrough",
                   "-frames:v", str(frame_count), "-f", "rawvideo", "-pix_fmt", "rgb24", "-threads", "1", "pipe:1"]
        frame_bytes = width * height * 3
        with tempfile.TemporaryFile() as errors:
            with subprocess.Popen(command, stdout=subprocess.PIPE, stderr=errors) as process:
                try:
                    for index in range(frame_count):
                        throw_exception_if_processing_interrupted()
                        data = _read_exact(process.stdout, frame_bytes)
                        if len(data) != frame_bytes:
                            raise ValueError("Could not decode every frame in the selected range.")
                        pixels = torch.frombuffer(data, dtype=torch.uint8).reshape(height, width, 3)
                        frames[index].copy_(pixels).div_(255)
                    if process.wait(timeout=30) or _pin(path) != pin:
                        raise ValueError("The source could not be read or changed during interpolation.")
                finally:
                    if process.poll() is None:
                        process.kill()
                        process.wait()
        return (frames, {"source": source, "pin": pin, "start": start_frame, "source_count": frame_count,
                         "native_count": native_count, "count": count, "rate": output_rate,
                         "slowdown": slowdown})


def _audio_filters(duration, count, rate, slowdown):
    sample_count = round(Fraction(count * 48000) / rate)
    filters = [f"atrim=duration={float(duration):.12f}", "asetpts=PTS-STARTPTS", "aresample=48000"]
    if slowdown > 1:
        tempo = Fraction(1, slowdown)
        while tempo < Fraction(1, 2):
            filters.append("atempo=0.5")
            tempo *= 2
        filters.append(f"atempo={float(tempo):.12f}")
    return ",".join(filters + [f"apad=whole_len={sample_count}", f"atrim=end_sample={sample_count}"])


class ZuraSaveInterpolation:
    CATEGORY = CATEGORY
    FUNCTION = "save"
    RETURN_TYPES = ()
    OUTPUT_NODE = True

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"images": ("IMAGE",), "selection": ("ZURA_INTERPOLATION_SELECTION",),
                             "filename_prefix": ("STRING", {"default": "ZURA STUDIO/interpolation/FILM"})}}

    def save(self, images, selection, filename_prefix):
        return self.save_range(images, selection, filename_prefix, "Interpolation")

    def save_range(self, images, selection, filename_prefix, label):
        import av
        import folder_paths
        from comfy.model_management import throw_exception_if_processing_interrupted
        from comfy.utils import ProgressBar
        from .model_downloads import _publish_verified

        source = selection["source"]
        path = Path(source["source_path"])
        rate, count = selection["rate"], selection["count"]
        width, height = source["width"], source["height"]
        if tuple(images.shape) != (selection["native_count"], height, width, 3):
            raise ValueError(f"{label} returned an unexpected raster or frame count.")
        if _pin(path) != selection["pin"]:
            raise ValueError("The source changed after reading the selected frames.")
        folder, name, counter, subfolder, _ = folder_paths.get_save_image_path(
            filename_prefix, folder_paths.get_output_directory(), width, height)
        filename = f"{name}_{counter:05d}_.mp4"
        destination = Path(folder) / filename
        clock = f"{rate.numerator}/{rate.denominator}"
        command = [_tool("ffmpeg"), "-v", "error", "-nostdin", "-f", "rawvideo", "-pix_fmt", "rgb24",
                   "-video_size", f"{width}x{height}", "-framerate", clock, "-i", "pipe:0"]
        if source["has_audio"]:
            original_rate = Fraction(source["fps_rational"])
            start = Fraction(selection["start"]) / original_rate
            duration = Fraction(selection["source_count"]) / original_rate
            command += ["-ss", f"{float(start):.12f}", "-i", str(path), "-map", "0:v:0", "-map", "1:a:0",
                        "-af", _audio_filters(duration, count, rate, selection["slowdown"]),
                        "-c:a", "aac", "-b:a", "256k"]
        else:
            command += ["-map", "0:v:0", "-an"]
        pix = "yuv420p" if width % 2 == height % 2 == 0 else "yuv444p"
        command += ["-c:v", "libx264", "-preset", "fast", "-crf", "16", "-pix_fmt", pix,
                    "-color_primaries", "bt709", "-color_trc", "bt709", "-colorspace", "bt709",
                    "-video_track_timescale", str(rate.numerator), "-movflags", "+faststart"]
        progress = ProgressBar(count)
        with tempfile.TemporaryDirectory(prefix=".zura-interpolation-", dir=folder) as temp:
            result = Path(temp) / filename
            with tempfile.TemporaryFile() as errors:
                with subprocess.Popen(command + [str(result)], stdin=subprocess.PIPE, stderr=errors) as process:
                    try:
                        for index in range(count):
                            throw_exception_if_processing_interrupted()
                            # FILM covers intervals only. Hold the terminal source frame for the remaining ticks.
                            frame = images[min(index, len(images) - 1)].detach().float().cpu().numpy()
                            process.stdin.write(np.rint(np.clip(frame, 0, 1) * 255).astype(np.uint8).tobytes())
                            progress.update_absolute(index + 1, count)
                        process.stdin.close()
                        if process.wait(timeout=120):
                            raise ValueError("FFmpeg could not encode the output clip.")
                    except BrokenPipeError as error:
                        raise ValueError("FFmpeg stopped encoding the output clip.") from error
                    finally:
                        if process.poll() is None:
                            process.kill()
                            process.wait()
            with av.open(str(result)) as output:
                video = output.streams.video[0]
                if (video.frames != count or video.average_rate != rate or
                        (video.width, video.height) != (width, height) or
                        bool(output.streams.audio) != source["has_audio"]):
                    raise ValueError("The encoded clip did not match the requested size, frame rate, frame count or audio.")
            throw_exception_if_processing_interrupted()
            _publish_verified(result, destination)
        return {"ui": {"videos": [{"filename": filename, "subfolder": subfolder, "type": "output"}]}}


NODE_CLASS_MAPPINGS = {"ZuraInterpolationSource": ZuraInterpolationSource,
                       "ZuraSaveInterpolation": ZuraSaveInterpolation}
NODE_DISPLAY_NAME_MAPPINGS = {"ZuraInterpolationSource": "Zura · Read Interpolation Range",
                              "ZuraSaveInterpolation": "Zura · Save Interpolated Video"}
