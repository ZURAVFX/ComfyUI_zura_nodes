"""Local Gabox FV4 separation and local WAV delivery for Studio audio jobs."""
import re
from functools import lru_cache
from hashlib import file_digest
from pathlib import Path
from uuid import uuid4

SAMPLE_RATE = 44100
CHUNK = 352800
DEFAULT_OVERLAP = 8
MAX_SECONDS = 600
CHECKPOINT = "voc_fv4.ckpt"
DIGEST = "1a9657de5fd3ed87ad4fd1a9d2069743ecb33424836973ad0f3288e2a64e90bc"
MODEL_SOURCE = "https://huggingface.co/GaboxR67/MelBandRoformers/blob/d80e1b4/melbandroformers/vocals/voc_fv4.ckpt"
MODEL_CONFIG = {"dim": 384, "depth": 6, "stereo": True, "num_stems": 1,
    "time_transformer_depth": 1, "freq_transformer_depth": 1, "linear_transformer_depth": 0, "num_bands": 60,
    "dim_head": 64, "heads": 8, "attn_dropout": 0, "ff_dropout": 0, "flash_attn": False,
    "dim_freqs_in": 1025, "sample_rate": SAMPLE_RATE, "stft_n_fft": 2048,
    "stft_hop_length": 441, "stft_win_length": 2048, "stft_normalized": False,
    "mask_estimator_depth": 2, "multi_stft_resolution_loss_weight": 1.0,
    "multi_stft_resolutions_window_sizes": (4096,2048,1024,512,256),
    "multi_stft_hop_size": 147, "multi_stft_normalized": False}


def _fixed_path(root, *parts):
    canonical_root = Path(root).resolve()
    expected = canonical_root.joinpath(*parts)
    # The configured Comfy root may live on another drive, but this node
    # never follows a redirected subfolder or checkpoint below that root.
    if expected.resolve() != expected:
        raise ValueError("Keep stem models and outputs in their configured ComfyUI folders.")
    return expected


def checkpoint_path():
    import folder_paths
    return _fixed_path(folder_paths.models_dir, "audio_separation", CHECKPOINT)


def checkpoint_available():
    try:
        return checkpoint_path().is_file()
    except (OSError, RuntimeError, ValueError):
        return False


@lru_cache(maxsize=2)
def _valid_checkpoint(path, size, modified):
    with Path(path).open("rb") as stream:
        return file_digest(stream, "sha256").hexdigest() == DIGEST


def read_model():
    path = checkpoint_path()
    import torch
    try:
        from bs_roformer import MelBandRoformer
    except ImportError as exc:
        raise RuntimeError("Install the optional Zura stem-separation dependencies in ComfyUI's Python.") from exc
    if not path.is_file():
        raise ValueError("Place the original voc_fv4.ckpt in ComfyUI/models/audio_separation.")
    stat = path.stat()
    if not _valid_checkpoint(str(path), stat.st_size, stat.st_mtime_ns):
        raise ValueError("The FV4 model checksum does not match Gabox's original checkpoint.")
    # Accept tensor state only. Never fall back to unrestricted pickle.
    state = torch.load(path, map_location="cpu", weights_only=True)
    state = state.get("state_dict", state)
    model = MelBandRoformer(**MODEL_CONFIG)
    # The training implementation omits the empty linear-transformer slot;
    # the pinned runtime reserves it. Shift only these fixed block positions.
    def slot(match):
        return f"{match[1]}{int(match[2]) + 1}."
    state = {re.sub(r"^(layers\.[0-5]\.)([01])\.", slot, key): value for key, value in state.items()}
    model.load_state_dict(state, strict=True)
    return model.eval()


def overlap_extract(stereo, predict, overlap=DEFAULT_OVERLAP, chunk=CHUNK, progress=None):
    import torch
    if (type(overlap) is not int or not 1 <= overlap <= 16 or chunk < 2 or
            stereo.ndim != 2 or stereo.shape[0] != 2 or not stereo.shape[-1]):
        raise ValueError("Expected a stereo waveform and overlap from 1 to 16.")
    samples = stereo.shape[-1]
    hop = max(1, chunk // overlap)
    positions = range(0, max(1, samples - chunk + hop), hop)
    accum = torch.zeros_like(stereo)
    weights = torch.zeros(samples, dtype=stereo.dtype, device=stereo.device)
    taper = torch.hann_window(chunk, periodic=False, dtype=stereo.dtype, device=stereo.device).clamp_min(1e-3) if overlap > 1 else torch.ones(chunk, dtype=stereo.dtype, device=stereo.device)
    for index, start in enumerate(positions):
        take = min(chunk, samples - start)
        block = torch.nn.functional.pad(stereo[:, start:start+take], (0, chunk-take))
        estimate = predict(block)
        if estimate.shape != block.shape:
            raise RuntimeError("FV4 returned an unexpected stem shape.")
        window = taper[:take]
        accum[:, start:start+take].add_(estimate[:, :take] * window)
        weights[start:start+take].add_(window)
        if progress:
            progress(index + 1, len(positions))
    return accum / weights


def separate(audio, model, device, overlap=DEFAULT_OVERLAP, interrupt=None, progress=None):
    import torch
    from torchaudio.functional import resample
    x = audio["waveform"]
    rate = int(audio["sample_rate"])
    if x.ndim != 3 or x.shape[0] != 1 or x.shape[1] not in (1, 2) or rate < 8000 or rate > 192000:
        raise ValueError("Choose a single mono or stereo track (8–192 kHz).")
    if not 0 < x.shape[-1] <= rate * MAX_SECONDS:
        raise ValueError("Choose a track between 1 sample and 10 minutes.")
    mix = x[0].detach().to(device="cpu", dtype=torch.float32)
    if not torch.isfinite(mix).all():
        raise ValueError("The source contains invalid audio samples.")
    converted = resample(mix, rate, SAMPLE_RATE) if rate != SAMPLE_RATE else mix
    stereo = converted.expand(2, -1) if mix.shape[0] == 1 else converted
    model = model.to(device)

    def predict(block):
        if interrupt:
            interrupt()
        result = model(block.unsqueeze(0).to(device))
        return result.reshape(2, block.shape[-1]).float().cpu()

    with torch.inference_mode():
        vocals = overlap_extract(stereo, predict, overlap, progress=progress)
        if mix.shape[0] == 1:
            vocals = vocals.mean(dim=0, keepdim=True)
        if rate != SAMPLE_RATE:
            vocals = resample(vocals, SAMPLE_RATE, rate)
        n = mix.shape[-1]
        vocals = torch.nn.functional.pad(vocals[..., :n], (0, max(0, n-vocals.shape[-1])))
        if not torch.isfinite(vocals).all():
            raise RuntimeError("FV4 produced invalid samples instead of a usable stem.")
        return tuple({"waveform": track.unsqueeze(0), "sample_rate": rate} for track in (vocals, mix - vocals))


class ZuraSplitAudioStems:
    CATEGORY = "Zura/Audio"
    RETURN_TYPES = ("AUDIO", "AUDIO")
    RETURN_NAMES = ("vocals", "instrumental")
    FUNCTION = "split"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"audio": ("AUDIO",), "overlap": ("INT", {"default": DEFAULT_OVERLAP, "min": 1, "max": 16})}}

    @classmethod
    def IS_CHANGED(cls, audio, overlap):
        try:
            path = checkpoint_path()
            return path.stat().st_mtime_ns if path.is_file() else -1
        except (OSError, RuntimeError, ValueError):
            return -1

    def split(self, audio, overlap):
        import comfy.model_management as models
        from comfy.utils import ProgressBar
        model = read_model()
        bar = ProgressBar(1)
        return separate(audio, model, models.get_torch_device(), overlap,
                        models.throw_exception_if_processing_interrupted,
                        lambda done, total: bar.update_absolute(done, total))


class ZuraSaveAudioStems:
    CATEGORY = "Zura/Audio"
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "save"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vocals": ("AUDIO",), "instrumental": ("AUDIO",)}}

    def save(self, vocals, instrumental):
        return _write_tracks({"vocals": vocals, "instrumental": instrumental})


class ZuraSaveDialogueStems:
    CATEGORY = "Zura/Audio"
    RETURN_TYPES = ()
    OUTPUT_NODE = True
    FUNCTION = "save"

    @classmethod
    def INPUT_TYPES(cls):
        return {"required": {"vocals": ("AUDIO",), "effects": ("AUDIO",), "music": ("AUDIO",)},
                "optional": {"source_sha256": ("STRING", {"default": ""})}}

    def save(self, vocals, effects, music, source_sha256=""):
        result = _write_tracks({"vocals": vocals, "effects": effects, "music": music})
        # Keep the original WAVs and the successful paid receipt even if the
        # optional local refinement cannot be offered.
        if isinstance(source_sha256, str) and re.fullmatch(r"[0-9a-f]{64}", source_sha256):
            import folder_paths

            try:
                pins = []
                for file in result["ui"]["audio"]:
                    path = _fixed_path(folder_paths.get_output_directory(), file["subfolder"], file["filename"])
                    with path.open("rb") as stream:
                        pins.append(file_digest(stream, "sha256").hexdigest())
                result["ui"]["stem_hashes"] = pins
            except OSError:
                pass
        return result


def _write_tracks(tracks):
    import folder_paths
    import soundfile
    import torch

    prepared = {}
    for name, audio in tracks.items():
        wave = audio["waveform"]
        rate = audio["sample_rate"]
        if (wave.ndim != 3 or wave.shape[0] != 1 or wave.shape[1] not in (1, 2)
                or not isinstance(rate, int) or not 8000 <= rate <= 192000
                or not 0 < wave.shape[-1] <= rate * MAX_SECONDS or not torch.isfinite(wave).all()):
            raise ValueError("Expected a single, finite mono or stereo WAV stem for each track.")
        prepared[name] = (wave[0].detach().float().cpu().T.numpy(), rate)
    subfolder = f"ZURA STUDIO/audio/stems/{uuid4().hex}"
    folder = _fixed_path(folder_paths.get_output_directory(), *subfolder.split("/"))
    folder.mkdir(parents=True, exist_ok=False)
    files = []
    for name, (samples, rate) in prepared.items():
        filename = f"{name}.wav"
        soundfile.write(folder / filename, samples, rate, subtype="FLOAT")
        files.append({"filename": filename, "subfolder": subfolder, "type": "output"})
    return {"ui": {"audio": files}}


NODE_CLASS_MAPPINGS = {
    "ZuraSplitAudioStems": ZuraSplitAudioStems,
    "ZuraSaveAudioStems": ZuraSaveAudioStems,
    "ZuraSaveDialogueStems": ZuraSaveDialogueStems,
}
NODE_DISPLAY_NAME_MAPPINGS = {
    "ZuraSplitAudioStems": "Zura · Separate Stems (Gabox FV4)",
    "ZuraSaveAudioStems": "Zura · Save Stem WAVs",
    "ZuraSaveDialogueStems": "Zura · Save Vocals, Effects and Music WAVs",
}


def inspect_cloud_track(root, name, *, fingerprint=False):
    """Count decoded samples locally before reviewing the provider's per-minute rate."""
    import av

    formats = {"wav": "wav", "mp3": "mp3", "m4a": "mov", "aac": "aac", "ogg": "ogg",
               "flac": "flac", "aif": "aiff", "aiff": "aiff"}
    if not isinstance(name, str) or not re.fullmatch(r"[a-f0-9-]{36}\.[a-z0-9]{3,4}", name):
        raise ValueError("Choose the uploaded Studio audio file again.")
    path = _fixed_path(root, "zura_stem_inputs", name)
    fmt = formats.get(path.suffix[1:])
    if (not fmt or not path.is_file() or path.stat().st_nlink != 1
            or not 0 < path.stat().st_size <= 100 * 1024**2):
        raise ValueError("Choose a supported audio file up to 100 MB.")
    samples = 0
    from contextlib import ExitStack

    with ExitStack() as stack:
        source = stack.enter_context(path.open("rb"))
        if fingerprint:
            sha256 = file_digest(source, "sha256").hexdigest()
            source.seek(0)
        media = stack.enter_context(av.open(source, format=fmt, options={"protocol_whitelist": ""}))
        if len(media.streams.audio) != 1:
            raise ValueError("Choose a single audio track.")
        audio = media.streams.audio[0]
        rate = audio.codec_context.sample_rate
        if not 8000 <= rate <= 192000 or audio.codec_context.channels not in (1, 2):
            raise ValueError("Choose mono or stereo audio from 8 to 192 kHz.")
        for frame in media.decode(audio):
            if frame.sample_rate != rate:
                raise ValueError("Use a single sample rate throughout the source track.")
            samples += frame.samples
            if samples > rate * 360:
                break
    if not rate * 2 <= samples <= rate * 360:
        raise ValueError("Cloud separation requires 2 seconds to 6 minutes of audio.")
    report = {"seconds": samples / rate, "bytes": path.stat().st_size}
    if fingerprint:
        report["sha256"] = sha256
    return report


def register_routes(server):
    from importlib.util import find_spec

    from aiohttp import web

    @server.routes.post("/zura/audio/stems/inspect")
    async def inspect_track(request):
        import asyncio

        import folder_paths

        from .artist_studio.director_cloud_routes import local_request

        local_request(request)
        if request.content_type != "application/json" or not 0 < (request.content_length or 0) <= 1024:
            raise web.HTTPBadRequest()
        try:
            data = await request.json()
            name = data.get("name") if isinstance(data, dict) else None
            report = await asyncio.to_thread(inspect_cloud_track, folder_paths.get_input_directory(),
                                             name, fingerprint=True)
            return web.json_response(report, headers={"Cache-Control": "no-store"})
        except (ValueError, OSError, RuntimeError) as exc:
            reason = str(exc) if type(exc) is ValueError else "Could not read this track. Try a WAV file."
            return web.json_response({"error": reason}, status=400)

    @server.routes.post("/zura/audio/stems/refine")
    async def refine_track(request):
        import asyncio
        import folder_paths
        from .artist_studio.director_cloud_routes import local_request
        from .audio_stems_refine import refine_job, RefinementError

        local_request(request)
        if request.content_type != "application/json" or not 0 < (request.content_length or 0) <= 256:
            raise web.HTTPBadRequest()
        try:
            data = await request.json()
            if type(data) is not dict or data.keys() != {"prompt_id"}:
                raise web.HTTPBadRequest()
            files = await asyncio.to_thread(refine_job, server.prompt_queue, data["prompt_id"],
                                            folder_paths.get_input_directory(), folder_paths.get_output_directory())
            return web.json_response({"audio": files}, headers={"Cache-Control": "no-store"})
        except RefinementError as exc:
            return web.json_response({"error": str(exc)}, status=400)
        except (ValueError, TypeError, OSError, RuntimeError, ImportError):
            return web.json_response({"error": "Could not create the local pair. Your three original stems are unchanged."}, status=400)

    @server.routes.get("/zura/audio/stems/readiness")
    async def readiness(request):
        return web.json_response({"checkpoint": checkpoint_available(),
                                  "dependencies": all(find_spec(p) is not None for p in ("bs_roformer", "beartype", "einops", "librosa", "rotary_embedding_torch", "soundfile", "torchaudio")),
                                  "source": MODEL_SOURCE})
