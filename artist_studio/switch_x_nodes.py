"""ComfyUI adapters for the Zura SwitchX production pass."""

import shutil
import subprocess
import tempfile
import uuid
from pathlib import Path
from contextlib import closing, ExitStack
from fractions import Fraction
from itertools import repeat

import cv2
import av
import numpy as np
import torch
from comfy_api.latest import io
from .switch_x_graph import OVERLAP_FRAMES, model_length
from .switch_x_structure import ZuraH3SourceStructure, ZuraSwitchXProtectedLatent
from .character_mask import editable_mask
from .section_colour import colour_offsets
from .switch_x_refinement import OpeningGeometry, SourceFaceRefinement, face_model_path
from .switch_x_framing import apply_framing_warp, framing_warps


from .switch_x_media import (
    active_picture,
    alpha_image,
    canvas,
    fit,
    input_path,
    native_count,
    native_frames,
    neutral_replacement_guide,
    paired_frames,
    rgb,
    sample_index,
    source_info,
    opened,
)


class SwitchGuide:
    RETURN_TYPES = ("IMAGE", "MASK", "IMAGE")
    RETURN_NAMES = ("source_at_render_size", "replace", "video_reference")
    FUNCTION = "prepare"
    CATEGORY = "Zura/Zura SwitchX"

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "source": ("STRING",),
                "matte": ("STRING",),
                "start": ("INT", {"min": 0}),
                "count": ("INT", {"min": 1}),
                "side": ("INT", {"min": 32}),
            },
            "optional": {
                "white_means": (["keep", "replace"],),
                "mask_channel": (["luma", "alpha"],),
                "neutralize_replacement": ("BOOLEAN", {"default": False}),
                "reference_side": ("INT", {"min": 0, "default": 0}),
            },
        }

    def prepare(self, source, matte, start, count, side, white_means="keep", mask_channel="luma",
                neutralize_replacement=False, reference_side=0):

        images = masks = reference = None
        read = 0
        with paired_frames(input_path(source), input_path(matte), start, count) as frames:
            for frame, mask in frames:
                dims = canvas(frame.width, frame.height, side)
                decoded = rgb(frame)
                selection = alpha_image(mask, mask_channel)
                neutralize = neutralize_replacement and white_means == "replace"
                if neutralize:
                    decoded = neutral_replacement_guide(decoded, selection)
                source_frame = fit(decoded, dims)
                selected = fit(selection, dims)
                if images is None:
                    rw, rh = reference_size(frame.width, frame.height, reference_side)
                    images = torch.empty(
                        (model_length(count), *source_frame.shape),
                        dtype=torch.float32,
                        device="cpu",
                    )
                    masks = torch.empty(
                        (model_length(count), *selected.shape), dtype=torch.float32, device="cpu"
                    )
                    reference = torch.empty(
                        (model_length(count), rh, rw, 3), dtype=torch.float32, device="cpu"
                    )
                # Feed native-resolution reference detail independently of the render canvas.
                # Bound memory for UHD footage at H3's own reference canvas size.
                if not neutralize and frame.format.name in {
                    "yuvj420p",
                    "yuvj422p",
                    "yuvj444p",
                    "rgb24",
                    "rgba",
                    "pal8",
                }:
                    ref_frame = frame.to_ndarray(format="rgb24").astype(np.float32) / 255.0
                else:
                    ref_frame = decoded
                if ref_frame.shape[:2] != (rh, rw):
                    ref_frame = cv2.resize(
                        ref_frame, (rw, rh), interpolation=cv2.INTER_LANCZOS4
                    ).clip(0, 1)
                reference[read].copy_(torch.from_numpy(ref_frame))
                images[read].copy_(torch.from_numpy(source_frame))
                masks[read].copy_(torch.from_numpy(editable_mask(selected, white_means)))
                read += 1
        if read != count or images is None:
            raise ValueError("The source ended before the selected range.")
        # Native Ref2VA rounds video references down to 17n+5. Holding the
        # terminal frame keeps the final real frames in its reference latent.
        images[count:] = images[count - 1]
        masks[count:] = masks[count - 1]
        reference[count:] = reference[count - 1]
        return images, masks, reference


class SwitchLookFrame:
    RETURN_TYPES = ("IMAGE",)
    FUNCTION = "prepare"
    CATEGORY = SwitchGuide.CATEGORY

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "image": ("IMAGE",),
                "source": ("STRING",),
                "frame": ("INT", {"min": 0}),
                "side": ("INT", {"min": 32}),
            },
            "optional": {"crop_to_fit": ("BOOLEAN", {"default": False})},
        }

    def prepare(self, image, source, frame, side, crop_to_fit=False):
        width, height, count, _ = source_info(input_path(source))
        if frame >= count:
            raise ValueError("Choose a look frame inside the source clip.")
        shot = image[0, :, :, :3].detach().cpu().numpy()
        shot_height, shot_width = shot.shape[:2]
        ratio = shot_width / shot_height / (width / height)
        if abs(ratio - 1) > 0.015:
            if not crop_to_fit:
                raise ValueError("A pinned look frame must have the source aspect ratio.")
            crop_width = min(shot_width, max(1, round(shot_width / ratio)))
            crop_height = min(shot_height, max(1, round(shot_height * ratio)))
            left, top = (shot_width - crop_width) // 2, (shot_height - crop_height) // 2
            shot = shot[top:top + crop_height, left:left + crop_width]
        dims = canvas(width, height, side)
        guide = fit(shot, dims)
        return (torch.from_numpy(guide)[None],)


def render_master(source, frames, side, directory, lossless, audio_file=None, mute=False, *,
                  native=False, source_resolution=False, lock_opening_geometry=False,
                  face_model=None, generated_canvas=None, keep_matte=None, keep_channel="luma"):
    """Write one continuous video stream and mux the original soundtrack once."""
    w, h, source_count, source_rate = source_info(source)
    n, rate = source_count, source_rate
    geometry = OpeningGeometry() if lock_opening_geometry else None
    refine = SourceFaceRefinement(face_model) if face_model else None
    source_crop = (active_picture(source, source_count) or (0, 0, w, h)) if refine else None
    fw, fh, gw, gh = canvas(w, h, side)
    if generated_canvas is not None:
        fw, fh = gw, gh = generated_canvas
    if native:
        frames = native_frames(frames, n, rate)
        if not source_resolution:
            w, h = fw, fh = gw, gh
    x, y = (gw - fw) // 2, (gh - fh) // 2
    stem = "Switch-X-" + uuid.uuid4().hex[:12]
    master = directory / (stem + (".mkv" if lossless else ".mov"))
    preview = directory / (stem + "-preview.mp4")
    directory.mkdir(exist_ok=True, parents=True)
    with tempfile.TemporaryDirectory(dir=directory) as tmp:
        silent = Path(tmp) / ("video" + master.suffix)
        with av.open(str(silent), "w") as dst, ExitStack() as inputs:
            stream = dst.add_stream("ffv1" if lossless else "prores_ks", rate=rate)
            stream.width, stream.height = w, h
            stream.pix_fmt = "gbrp16le" if lossless else "yuv444p10le"
            if not lossless:
                stream.options = {"profile": "4"}
                stream.codec_context.colorspace = 1
                stream.codec_context.color_primaries = 1
                stream.codec_context.color_trc = 1

            if keep_matte:
                if native:
                    raise ValueError("Keep matte delivery requires a mask-guided shot.")
                from .switch_x_edges import keep_contour
                timing = inputs.enter_context(paired_frames(source, keep_matte))
            else:
                original = inputs.enter_context(opened(source))
                original_frames = repeat(None, n) if native and not refine else original.decode(video=0)
                timing = ((frame, None) for frame in original_frames)
            written = 0
            for index, (plate, matte) in enumerate(timing):
                from comfy.model_management import throw_exception_if_processing_interrupted

                throw_exception_if_processing_interrupted()
                frame = next(frames, None)
                if frame is None or index >= n or frame.shape != (gh, gw, 3):
                    raise ValueError("The H3 decode does not cover the source frame count and canvas.")
                frame = frame[y : y + fh, x : x + fw]
                if (fw, fh) != (w, h):
                    frame = cv2.resize(frame, (w, h), interpolation=cv2.INTER_LANCZOS4)
                if matte is not None:
                    if frame.dtype == np.uint16:
                        frame = frame.astype(np.float32) / 65535
                    frame = keep_contour(rgb(plate), frame.clip(0, 1), alpha_image(matte, keep_channel))
                if frame.dtype != np.uint16:
                    frame = (frame.clip(0, 1) * 65535.0).round().astype(np.uint16)
                if geometry:
                    frame = geometry.apply(frame)
                if refine:
                    source_rgb = plate.to_ndarray(format="rgb24")
                    left, top, right, bottom = source_crop
                    frame = refine.apply(frame, source_rgb[top:bottom, left:right], index)
                output = av.VideoFrame.from_ndarray(frame, format="rgb48le")
                if index == 0:
                    first_pts = 0 if native else plate.pts
                    stream.codec_context.time_base = 1 / rate if native else plate.time_base
                if not lossless:
                    output = output.reformat(format="yuv444p10le", dst_colorspace="ITU709")
                output.pts = index if native else plate.pts - first_pts
                output.time_base = stream.codec_context.time_base if native else plate.time_base
                if not native and plate.duration:
                    output.duration = plate.duration
                written += 1
                for packet in stream.encode(output):
                    dst.mux(packet)
            for packet in stream.encode():
                dst.mux(packet)
        if written != n:
            raise ValueError("The source frame count changed before delivery.")
        duration = Fraction(n, 1) / rate
        if not native:
            duration = (plate.pts - first_pts) * plate.time_base + (
                plate.duration * plate.time_base if plate.duration else 1 / rate
            )
        ffmpeg = shutil.which("ffmpeg")
        if not ffmpeg:
            raise ValueError("Zura SwitchX requires ffmpeg on PATH.")
        finished = Path(tmp) / master.name

        def encode(args):
            run = subprocess.run(
                [ffmpeg, "-nostdin", "-v", "error", *map(str, args)], capture_output=True
            )
            if run.returncode:
                raise RuntimeError(run.stderr.decode(errors="replace")[-1500:])

        soundtrack = audio_file or source
        audio_filter = None if mute else soundtrack_filter(soundtrack, source, duration)
        if audio_filter is None:
            encode(["-i", silent, "-map", "0:v:0", "-c:v", "copy", "-an", finished])
        else:
            encode(
                [
                    "-i",
                    silent,
                    "-i",
                    soundtrack,
                    "-map",
                    "0:v:0",
                    "-map",
                    "1:a:0",
                    "-c:v",
                    "copy",
                    "-af",
                    audio_filter,
                    "-c:a",
                    "pcm_s24le",
                    finished,
                ]
            )
        proxy = Path(tmp) / preview.name
        encode(
            [
                "-i",
                finished,
                "-vf",
                "scale='min(1280,iw)':-2:force_divisible_by=2,pad=ceil(iw/2)*2:ceil(ih/2)*2",
                "-c:v",
                "libx264",
                "-crf",
                "17",
                "-pix_fmt",
                "yuv420p",
                "-c:a",
                "aac",
                "-movflags",
                "+faststart",
                proxy,
            ]
        )
        finished.replace(master)
        proxy.replace(preview)
    return master, preview


def soundtrack_filter(soundtrack, source, duration):
    """Match the clip's exact sample window, including source track offsets."""
    with av.open(str(soundtrack), options={"protocol_whitelist": "file,pipe"}) as media:
        if not media.streams.audio:
            if soundtrack != source:
                raise ValueError("Choose an audio file with a soundtrack.")
            return None
        audio = media.streams.audio[0]
        hz = audio.rate
        offset = 0
        if soundtrack == source:
            video = media.streams.video[0]
            offset = round(hz * ((audio.start_time or 0) * audio.time_base -
                                 (video.start_time or 0) * video.time_base))
    count = round(duration * hz)
    filters = [f"atrim=start_sample={max(0, -offset)}", "asetpts=PTS-STARTPTS"]
    if offset > 0:
        filters.append(f"adelay={min(offset, count)}S:all=1")
    filters.extend([f"apad=whole_len={count}", f"atrim=end_sample={count}"])
    return ",".join(filters)


class SwitchDeliver:
    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = "finish"
    CATEGORY = SwitchGuide.CATEGORY

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "images": ("IMAGE",),
                "source": ("STRING",),
                "side": ("INT", {"min": 32}),
                "lossless": ("BOOLEAN",),
            },
            "optional": {"audio_file": ("STRING",), "mute": ("BOOLEAN", {"default": False}),
                         "native": ("BOOLEAN", {"default": False}),
                         "source_resolution": ("BOOLEAN", {"default": False}),
                         "generated_canvas": ("BOOLEAN", {"default": False}),
                         "lock_opening_geometry": ("BOOLEAN", {"default": False}),
                         "stabilise_framing": ("BOOLEAN", {"default": False}),
                         "refine_source_face": ("BOOLEAN", {"default": False}),
                         "keep_matte": ("STRING", {"default": ""}),
                         "keep_channel": (["luma", "alpha"],)},
        }

    def finish(self, images, source, side, lossless, audio_file="", mute=False, native=False,
               source_resolution=False, lock_opening_geometry=False, refine_source_face=False, generated_canvas=False,
               stabilise_framing=False, keep_matte="", keep_channel="luma"):
        import folder_paths

        path = input_path(source)
        frames = (image.detach().to(dtype=torch.float32, device="cpu").numpy() for image in images)
        if stabilise_framing:
            from comfy.model_management import throw_exception_if_processing_interrupted

            _, _, count, rate = source_info(path)
            count = native_count(count, rate) if native else count
            samples = (image.detach().to(dtype=torch.float32, device="cpu").numpy() for image in images[:count])
            warps = framing_warps(samples, throw_exception_if_processing_interrupted)
            if warps is not None:
                frames = (apply_framing_warp(frame, matrix) for frame, matrix in zip(frames, warps))
        master, preview = render_master(
            path,
            frames,
            side,
            Path(folder_paths.get_output_directory()) / "Zura SwitchX",
            lossless,
            input_path(audio_file) if audio_file else None,
            mute, native=native, source_resolution=source_resolution,
            lock_opening_geometry=lock_opening_geometry,
            face_model=face_model_path() if refine_source_face else None,
            generated_canvas=(images.shape[2], images.shape[1]) if generated_canvas else None,
            keep_matte=input_path(keep_matte) if keep_matte else None, keep_channel=keep_channel,
        )

        return {"ui": switch_assets(master, preview)}


def switch_assets(master, preview):
    def asset(path):
        return {"filename": path.name, "type": "output", "subfolder": "Zura SwitchX"}

    return {"master": [asset(master)], "videos": [asset(preview)]}


SEGMENTS = io.Custom("ZURA_SWITCH_X_SEGMENTS")


def reference_size(width, height, side):
    from comfy_extras.nodes_minimax_h3 import adapt_canvas

    rw, rh = adapt_canvas(width, height)
    if width * height <= rw * rh:
        rw, rh = width, height
    if side:
        rw, rh, _, _ = canvas(rw, rh, side)
    return rw, rh


class SwitchNativeReference(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ZuraSwitchXNativeReference", category=SwitchGuide.CATEGORY,
            inputs=[io.String.Input("source"), io.Int.Input("start", min=0),
                    io.Int.Input("count", min=1),
                    io.Int.Input("reference_side", min=0, default=0, optional=True),
                    io.String.Input("target_fps", default="24", optional=True),
                    io.String.Input("active_picture", default="", optional=True)],
            outputs=[io.Image.Output()],
        )

    @classmethod
    def execute(cls, source, start, count, reference_side=0, active_picture="", target_fps="24"):
        from comfy.model_management import throw_exception_if_processing_interrupted

        path = input_path(source)
        width, height, frame_count, fps = source_info(path)
        left, top, right, bottom = (map(int, active_picture.split(",")) if active_picture
                                    else (0, 0, width, height))
        if not (0 <= left < right <= width and 0 <= top < bottom <= height):
            raise ValueError("The active picture crop falls outside the source.")
        crop_width, crop_height = right - left, bottom - top
        ref_width, ref_height = reference_size(crop_width, crop_height, reference_side)
        rate = Fraction(target_fps)
        if not 1 <= rate <= 240:
            raise ValueError("Choose a supported reference frame rate.")
        total = int(frame_count * rate / fps + Fraction(1, 2))
        if start < 0 or count < 1 or start + count > total:
            raise ValueError("The selected H3 range is outside the source.")
        indices = [sample_index(i, frame_count, fps, total, rate) for i in range(start, start + count)]
        images = torch.empty((model_length(count), ref_height, ref_width, 3), dtype=torch.float32)
        written = 0
        with opened(path) as media:
            for index, frame in enumerate(media.decode(video=0)):
                throw_exception_if_processing_interrupted()
                if frame.pts is None or not frame.time_base:
                    raise ValueError("Use a constant frame rate source with presentation timestamps.")
                timestamp = frame.pts * frame.time_base
                if index == 0:
                    first = timestamp
                if abs(timestamp - first - index / fps) > frame.time_base:
                    raise ValueError("Convert variable frame rate footage to constant frame rate before using SwitchX.")
                if index != indices[written]:
                    continue
                pixels = rgb(frame)[top:bottom, left:right]
                if (crop_width, crop_height) != (ref_width, ref_height):
                    pixels = cv2.resize(pixels, (ref_width, ref_height), interpolation=cv2.INTER_AREA)
                while written < count and indices[written] == index:
                    images[written].copy_(torch.from_numpy(pixels))
                    written += 1
                if written == count:
                    break
        if written != count:
            raise ValueError("The reference video ended before the selected segment.")
        images[count:] = images[count - 1]
        return io.NodeOutput(images)


class SwitchAudioWindow(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ZuraSwitchXAudioWindow", category=SwitchGuide.CATEGORY,
            inputs=[io.Audio.Input("audio"), io.Float.Input("start", min=0),
                    io.Float.Input("duration", min=0), io.Float.Input("source_duration", min=0)],
            outputs=[io.Audio.Output()],
        )

    @classmethod
    def execute(cls, audio, start, duration, source_duration):
        rate = audio["sample_rate"]
        first = round(start * rate)
        last = round((start + source_duration) * rate)
        waveform = audio["waveform"][..., first:last]
        waveform = torch.nn.functional.pad(waveform, (0, max(0, round(duration * rate) - waveform.shape[-1])))
        if waveform.shape[1] == 1:
            waveform = waveform.repeat(1, 2, 1)
        return io.NodeOutput({"waveform": waveform, "sample_rate": rate})


class SwitchLockPrefix(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ZuraSwitchXLockPrefix", category=SwitchGuide.CATEGORY,
            inputs=[io.Latent.Input("latent"), io.Conditioning.Input("continuity")],
            outputs=[io.Latent.Output()],
        )

    @classmethod
    def execute(cls, latent, continuity):
        from comfy.nested_tensor import NestedTensor

        video, audio = latent["samples"].unbind()
        guide = continuity[0][1]["minimax_keyframes"][-1]
        prefix = guide["latent"].to(video)
        frames = prefix.shape[2]
        if guide["resolved_frame_index"] != 0 or frames >= video.shape[2]:
            raise ValueError("The SwitchX continuity guide must cover the opening overlap.")
        masks = latent.get("noise_mask")
        if masks is None:
            video_mask, audio_mask = torch.ones_like(video), torch.ones_like(audio)
        else:
            video_mask, audio_mask = masks.unbind()
            video_mask = video_mask.clone()
        video_mask[:, :, :frames] = 0
        video = torch.cat((prefix, video[:, :, frames:]), dim=2)
        return io.NodeOutput({
            **latent, "samples": NestedTensor((video, audio)),
            "noise_mask": NestedTensor((video_mask, audio_mask)),
        })


class SwitchStoreSegment(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ZuraSwitchXStoreSegment", category=SwitchGuide.CATEGORY,
            inputs=[io.Image.Input("images"), io.Int.Input("discard", min=0),
                    io.Int.Input("count", min=1), SEGMENTS.Input("previous", optional=True),
                    io.Image.Input("colour_reference", optional=True)],
            outputs=[SEGMENTS.Output(), io.Image.Output(display_name="continuity guide")],
        )

    @classmethod
    def execute(cls, images, discard, count, previous=(), colour_reference=None):
        import folder_paths
        from comfy.model_management import throw_exception_if_processing_interrupted

        end = discard + count
        if end > len(images):
            raise ValueError("The H3 decode returned fewer frames than required for this segment.")
        offset = None
        if colour_reference is not None and len(colour_reference) and discard:
            overlap = min(discard, len(colour_reference))
            _, median = colour_offsets(
                colour_reference[-overlap:].to(device="cpu"),
                images[discard - overlap:discard].detach().to(device="cpu"),
            )
            height, width = images.shape[1:3]
            offset = torch.nn.functional.interpolate(
                median[None].clamp(-0.15, 0.15), size=(height, width),
                mode="bilinear", align_corners=False,
            )[0].movedim(0, -1).numpy()
        root = Path(folder_paths.get_temp_directory())
        root.mkdir(parents=True, exist_ok=True)
        directory = tempfile.TemporaryDirectory(prefix="zura-switch-x-", dir=root)
        tail = []
        tail_start = max(discard, end - OVERLAP_FRAMES)
        with av.open(str(Path(directory.name) / "frames.mkv"), "w") as output:
            stream = output.add_stream("ffv1", rate=24)
            stream.height, stream.width = images.shape[1:3]
            stream.pix_fmt = "gbrp16le"
            for index in range(discard, end):
                throw_exception_if_processing_interrupted()
                pixels = images[index].detach().to(device="cpu", dtype=torch.float32).numpy()
                if offset is not None:
                    pixels = pixels + offset
                pixels = pixels.clip(0, 1)
                if index >= tail_start:
                    tail.append(torch.from_numpy(pixels))
                encoded = np.rint(pixels * 65535.0).astype(np.uint16)
                frame = av.VideoFrame.from_ndarray(encoded, format="rgb48le")
                for packet in stream.encode(frame):
                    output.mux(packet)
            for packet in stream.encode():
                output.mux(packet)
        return io.NodeOutput((*previous, directory), torch.stack(tail))


def stored_frames(segments):
    for directory in segments:
        with opened(Path(directory.name) / "frames.mkv") as media:
            for frame in media.decode(video=0):
                yield frame.to_ndarray(format="rgb48le")


class SwitchDeliverSegments(io.ComfyNode):
    @classmethod
    def define_schema(cls):
        return io.Schema(
            node_id="ZuraSwitchXDeliverSegments", category=SwitchGuide.CATEGORY, is_output_node=True,
            inputs=[SEGMENTS.Input("segments"), io.String.Input("source"), io.Int.Input("side", min=32),
                    io.Boolean.Input("native"), io.Boolean.Input("lossless"), io.String.Input("audio_file"),
                    io.Boolean.Input("source_resolution", default=False, optional=True),
                    io.String.Input("keep_matte", default="", optional=True),
                    io.Combo.Input("keep_channel", options=["luma", "alpha"], optional=True)],
            outputs=[],
        )

    @classmethod
    def execute(cls, segments, source, side, native, lossless, audio_file, source_resolution=False,
                keep_matte="", keep_channel="luma"):
        import folder_paths

        with closing(stored_frames(segments)) as frames:
            master, preview = render_master(
                input_path(source), frames, side, Path(folder_paths.get_output_directory()) / "Zura SwitchX",
                lossless, input_path(audio_file) if audio_file else None, not audio_file,
                native=native, source_resolution=source_resolution,
                keep_matte=input_path(keep_matte) if keep_matte else None, keep_channel=keep_channel,
            )
        return io.NodeOutput(ui=switch_assets(master, preview))


NODE_CLASS_MAPPINGS = {
    "ZuraSwitchXProtectedLatent": ZuraSwitchXProtectedLatent,
    "ZuraH3SourceStructure": ZuraH3SourceStructure,
    "ZuraSwitchXGuide": SwitchGuide,
    "ZuraSwitchXLookFrame": SwitchLookFrame,
    "ZuraSwitchXDeliver": SwitchDeliver,
    "ZuraSwitchXNativeReference": SwitchNativeReference,
    "ZuraSwitchXAudioWindow": SwitchAudioWindow,
    "ZuraSwitchXStoreSegment": SwitchStoreSegment,
    "ZuraSwitchXLockPrefix": SwitchLockPrefix,
    "ZuraSwitchXDeliverSegments": SwitchDeliverSegments,
}
