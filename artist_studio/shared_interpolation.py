"""Run a bounded native FILM or RIFE job. Only silent selected frames leave Studio."""

import asyncio
import os
import tempfile
from fractions import Fraction
from pathlib import Path
from secrets import token_hex
from time import monotonic

from .alpha_video import _run, _tool
from .director_cloud_api import CloudError
from .director_cloud_graph import shot_fingerprint
from .director_cloud_jobs import job_id, public
from .director_shared_api import ORIGIN
from .director_shared_jobs import SharedJobs, register_shared_routes, verify_cadence, verify_catalogue
from .interpolation import MAX_OUTPUT_PIXELS, _audio_filters, interpolation_timing
from .video_credit_source import (
    LOCAL_VIDEO_INPUT,
    encode_selection,
    probe_source,
    uploaded_video,
)

MODELS = {"film_net_fp16.safetensors", "rife_v4.26_heavy.safetensors"}


def plan(graph):
    if (
        set(graph) != {"asset", "start", "count", "multiplier", "multiplyFPS", "model"}
        or graph["model"] not in MODELS
        or type(graph["start"]) is not int
        or graph["start"] < 0
    ):
        raise ValueError("Choose a Studio video, frame range and interpolation model.")
    path = uploaded_video(graph["asset"])
    info = probe_source(path)
    count, factor = graph["count"], graph["multiplier"]
    native, total, fps = interpolation_timing(
        count, info["fps_rational"], factor, graph["multiplyFPS"]
    )
    width, height = info["width"], info["height"]
    if (
        graph["start"] + count > info["source_frames"]
        or min(width, height) < 64
        or width % 2
        or height % 2
        or total * width * height > MAX_OUTPUT_PIXELS
    ):
        raise ValueError(
            "Check the selected range, even video dimensions and interpolation pixel budget."
        )

    # Rebuild the entire remote graph. Local paths, audio and asset IDs stay here.
    def node(kind, **inputs):
        return {"class_type": kind, "inputs": inputs}

    workflow = {
        "source": node("LoadVideo", file="clip.mp4"),
        "frames": node("GetVideoComponents", video=["source", 0]),
        "model": node("FrameInterpolationModelLoader", model_name=graph["model"]),
        "render": node(
            "FrameInterpolate",
            images=["frames", 0],
            interp_model=["model", 0],
            multiplier=factor,
        ),
        "video": node("CreateVideo", images=["render", 0], fps=float(fps)),
        "save": node(
            "SaveVideo",
            video=["video", 0],
            filename_prefix="video/interpolated",
            format="mov",
            **{"format.codec": "prores"},
        ),
    }
    return (
        workflow,
        path,
        info,
        {
            "width": width,
            "height": height,
            "frames": total,
            "native": native,
            "fps": str(fps),
        },
    )


def describe(graph, _root):
    return plan(graph)[3]


def restore(raw, path, record):
    from .hdr_prores import inspect_prores4444

    graph = record["selection"]
    _, source, original, delivery = plan(graph)
    video = probe_source(raw)
    inspect_prores4444(raw)
    if (
        video["source_frames"] != delivery["native"]
        or video["width"] != delivery["width"]
        or video["height"] != delivery["height"]
    ):
        raise ValueError(
            "The returned dimensions or frame count differ from the reviewed shot."
        )
    fps = Fraction(delivery["fps"])
    if record.get("exact_rate") and (
        Fraction(record["exact_rate"]) != fps or record["frames"] != delivery["frames"]
    ):
        raise ValueError("The source timing changed after the interpolation was reviewed.")
    # Native interpolation covers intervals. Repeat the final source frame for
    # the remaining ticks, restoring exact fractional timing and local audio.
    pad = delivery["frames"] - delivery["native"]
    args = [
        _tool("ffmpeg"),
        "-nostdin",
        "-v",
        "error",
        *LOCAL_VIDEO_INPUT,
        "-i",
        str(raw),
    ]
    if original["has_audio"]:
        rate = Fraction(original["fps_rational"])
        filters = _audio_filters(
            graph["count"] / rate,
            delivery["frames"],
            fps,
            1 if graph["multiplyFPS"] else graph["multiplier"],
        )
        args += [
            "-ss",
            f"{float(graph['start'] / rate):.12f}",
            *LOCAL_VIDEO_INPUT,
            "-i",
            str(source),
            "-map",
            "1:a:0",
            "-af",
            filters,
            "-c:a",
            "pcm_s24le",
        ]
    args += [
        "-map",
        "0:v:0",
        "-vf",
        f"tpad=stop={pad}:stop_mode=clone,settb={1 / fps},setpts=N",
        "-r",
        str(fps),
        "-c:v",
        "prores_ks",
        "-profile:v",
        "4",
        "-pix_fmt",
        "yuv444p10le",
        "-video_track_timescale",
        str(fps.numerator),
    ]
    with tempfile.TemporaryDirectory(dir=path.parent) as folder:
        result = Path(folder) / "interpolated.mov"
        _run([*args, str(result)])
        final = probe_source(result)
        if (
            final["source_frames"] != delivery["frames"]
            or Fraction(final["fps_rational"]) != fps
            or final["has_audio"] != original["has_audio"]
        ):
            raise ValueError("Check the frame count, rate or soundtrack before saving.")
        verify_cadence(result, delivery["frames"], fps)
        os.replace(result, path)


class InterpolationJobs(SharedJobs):
    async def review(self, graph, quality):
        if quality:
            raise ValueError("Choose the interpolation model in Studio.")
        async with self.compiling, await self.client(True) as client:
            workflow, _, _, report = await asyncio.to_thread(plan, graph)
            principal = await client.principal()
            info = await client._json("GET", "/api/object_info")
            verify_catalogue(workflow, info)
            field = info["FrameInterpolationModelLoader"]["input"]["required"][
                "model_name"
            ]
            options = (
                field[0] if isinstance(field[0], list) else field[1].get("options", [])
            )
            if graph["model"] not in options:
                raise CloudError(
                    "This interpolation model is unavailable in the shared library."
                )
        if len(self.reviews) >= 12:
            self.reviews.pop(next(iter(self.reviews)))
        token = token_hex(32)
        self.reviews[token] = (
            monotonic() + 300,
            principal,
            shot_fingerprint(graph, {}, principal),
            report["fps"],
            report["frames"],
        )
        asyncio.get_running_loop().call_later(300, self.reviews.pop, token, None)
        return dict(report, configured=True, fingerprint=token)

    async def begin(self, identity, body):
        job_id(identity)
        if (
            body.get("confirmUpload") is not True
            or body.get("confirmSpend") is not True
        ):
            raise ValueError("Approve the video upload and credit charge first.")
        ticket = self.reviews.pop(body.get("fingerprint"), None)
        if not ticket or ticket[0] < monotonic():
            raise ValueError(
                "This review expired or was already used. Check your history."
            )
        _, principal, digest, rate, frames = ticket
        graph = body["graph"]
        if body.get("quality") or shot_fingerprint(graph, {}, principal) != digest:
            raise ValueError("The selected frames or settings changed. Review again.")
        if (self.root / (identity + ".json")).exists():
            raise ValueError("This job already has a receipt. Check history.")
        record = self.persist(
            {
                "id": identity,
                "endpoint": ORIGIN,
                "principal": principal,
                "approved": digest,
                "selection": graph,
                "exact_rate": rate,
                "frames": frames,
                "status": "preparing",
                "message": "Preparing the selected video.",
            }
        )
        self.schedule(record)
        return public(record)

    async def stage(self, identity, record, client):
        graph = record["selection"]
        if shot_fingerprint(graph, {}, record["principal"]) != record["approved"]:
            raise ValueError("The reviewed settings changed.")
        workflow, path, info, delivery = await asyncio.to_thread(plan, graph)
        if delivery["fps"] != record["exact_rate"] or delivery["frames"] != record["frames"]:
            raise ValueError("The source timing changed. Review the interpolation again.")
        with tempfile.TemporaryDirectory(dir=self.root) as folder:
            clip = Path(folder) / "clip.mp4"
            await asyncio.to_thread(
                encode_selection, path, clip, info, graph["start"], graph["count"]
            )
            await asyncio.to_thread(uploaded_video, graph["asset"])
            if self.canceled_before_submit(identity):
                return None
            workflow["source"]["inputs"]["file"] = await client.upload(
                clip, identity + ".mp4"
            )
        return workflow

    async def save_master(self, client, master, path, identity):
        if path.is_file():
            return
        raw = path.with_name("interpolated-intervals.mov")
        if not raw.is_file():
            await client.download(master, raw)
        try:
            await asyncio.to_thread(restore, raw, path, self.read(identity))
        except (ValueError, RuntimeError, OSError):
            self.change(
                identity,
                status="unknown",
                canRecover=True,
                manualRecovery=False,
                message="Cloud rendering finished. Check the source, FFmpeg and disk space, then retry recovery.",
            )
            return False
        raw.unlink(missing_ok=True)


def register(routes):
    register_shared_routes(
        routes,
        InterpolationJobs,
        "/zura/studio/interpolation/shared",
        "interpolation_shared_v1",
        describe,
    )
