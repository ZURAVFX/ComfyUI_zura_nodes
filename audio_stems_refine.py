"""Local, opt-in dialogue and backing derived from one completed Cloud separation."""

import re
from contextlib import ExitStack
from hashlib import file_digest
from itertools import zip_longest
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Lock

_UUID = r"[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}"
_ROLES = ("vocals", "effects", "music")
_PAIR = ("dialogue.wav", "backing.wav")
_FORMATS = {"wav": "wav", "mp3": "mp3", "m4a": "mov", "aac": "aac", "ogg": "ogg",
            "flac": "flac", "aif": "aiff", "aiff": "aiff"}
_BUSY = Lock()
_BLOCK = 65536
_WINDOW = 2048
_STALE = "The original separation is missing or changed. Your three Cloud stems are unchanged."
_CLOCK = "The source and Cloud stems have different durations. Your three Cloud stems are unchanged."


class RefinementError(ValueError):
    pass


def _require(condition, message=_STALE):
    if not condition:
        raise RefinementError(message)


def _receipt(queue, identity):
    # Never accept a path from the browser. Only the exact Studio graph can
    # pair a reviewed upload with one set of server-generated float WAVs.
    _require(isinstance(identity, str) and re.fullmatch(_UUID, identity))
    entry = queue.get_history(identity).get(identity)
    _require(entry and entry.get("status", {}).get("status_str") == "success")
    try:
        prompt = entry["prompt"]
        graph = prompt[2]
        _require(prompt[1] == identity and set(graph) == {"source", "split", "save"})
        source, split, save = (graph[k] for k in ("source", "split", "save"))
        _require(source["class_type"] == "LoadAudio" and
                 split["class_type"] == "ByteDanceSeedAudio15StemSeparation" and
                 split["inputs"]["audio"] == ["source", 0] and save["class_type"] == "ZuraSaveDialogueStems")
        _require(all(save["inputs"][role] == ["split", i] for i, role in enumerate(_ROLES)))
        source_file = source["inputs"]["audio"]
        _require(re.fullmatch("zura_stem_inputs/" + _UUID + r"\.[a-z0-9]{3,4}", source_file))
        _require(source_file.rsplit(".", 1)[1] in _FORMATS)
        outputs = entry["outputs"]["save"]
        files = outputs["audio"]
        folder = files[0]["subfolder"]
        _require(re.fullmatch(r"ZURA STUDIO/audio/stems/[a-f0-9]{32}", folder))
        _require(len(files) == 3 and all(
            f["type"] == "output" and f["subfolder"] == folder and f["filename"] == role + ".wav"
            for f, role in zip(files, _ROLES)))
        pins = [save["inputs"]["source_sha256"], *outputs["stem_hashes"]]
        _require(len(pins) == 4 and all(re.fullmatch("[a-f0-9]{64}", pin) for pin in pins))
        return source_file, folder, pins
    except (KeyError, IndexError, TypeError, AttributeError):
        raise RefinementError(_STALE) from None


def _open(stack, path, pin, limit):
    _require(path.resolve() == path and path.is_file() and path.stat().st_nlink == 1
             and 0 < path.stat().st_size <= limit)
    stream = stack.enter_context(path.open("rb"))
    _require(file_digest(stream, "sha256").hexdigest() == pin)
    stream.seek(0)
    return stream


def _blocks(media, rate, channels):
    """Resample the guides to the source clock, never the source to the guide clock."""
    import av
    import numpy as np

    stream = media.streams.audio[0]
    layout = "mono" if channels == 1 else "stereo"
    converter = av.AudioResampler(format="fltp", layout=layout, rate=rate)
    chunk = np.empty((channels, _BLOCK), dtype=np.float32)
    pos = total = 0
    for packet in media.demux(stream):
        for frame in packet.decode():
            _require(frame.sample_rate == stream.codec_context.sample_rate and
                     len(frame.layout.channels) == channels, _CLOCK)
            for converted in converter.resample(frame):
                data = converted.to_ndarray()
                _require(np.isfinite(data).all(), "Audio contains non-finite samples.")
                total += data.shape[1]
                _require(total <= 360 * rate + 1, _CLOCK)
                while data.shape[1]:
                    n = min(_BLOCK - pos, data.shape[1])
                    chunk[:, pos:pos+n] = data[:, :n]
                    pos += n
                    data = data[:, n:]
                    if pos == _BLOCK:
                        yield chunk
                        chunk = np.empty_like(chunk)
                        pos = 0
    for frame in converter.resample(None):
        data = frame.to_ndarray()
        _require(np.isfinite(data).all(), _CLOCK)
        total += data.shape[1]
        chunk = np.concatenate((chunk[:, :pos], data), axis=1)
        pos = chunk.shape[1]
    _require(2 * rate <= total <= 360 * rate + 1, _CLOCK)
    for start in range(0, pos, _BLOCK):
        yield chunk[:, start:min(start+_BLOCK, pos)]


def _dialogue(mix, *guides):
    import numpy as np
    from scipy import signal

    opts = dict(nperseg=_WINDOW, noverlap=3 * _WINDOW // 4)
    # One stereo-linked Wiener mask retains the source phase and pan. Only
    # relative stem energy is borrowed from the lossy provider audio.
    def power(samples):
        return np.mean(np.abs(signal.stft(samples, **opts)[2]) ** 2, axis=0)

    voice = power(guides[0])
    total = voice + power(guides[1]) + power(guides[2])
    mask = np.divide(voice, total, out=np.zeros_like(voice), where=total > 1e-14)
    spectrum = signal.stft(mix, **opts)[2]
    dialogue = signal.istft(spectrum * mask, **opts)[1][:, :mix.shape[1]]
    _require(np.isfinite(dialogue).all(), _CLOCK)
    return dialogue


def _write_pair(readers, writers):
    import numpy as np

    # Process blocks with a full window of context on either side. Block and
    # window sizes are exact hop multiples, so the FFT grid never shifts.
    groups = zip_longest(*readers)
    current = next(groups, None)
    prior = None
    while current is not None:
        following = next(groups, None)
        _require(all(a is not None for a in current), _CLOCK)
        count = current[0].shape[1]
        _require(all(a.shape[1] == count for a in current), _CLOCK)
        if following:
            _require(all(a is not None and a.shape[1] == following[0].shape[1] for a in following), _CLOCK)
        start = _WINDOW if prior else 0
        spans = []
        for i, block in enumerate(current):
            after = following[i] if following else None
            spans.append(np.concatenate((
                prior[i] if prior else block[:, :0], block,
                after[:, :_WINDOW] if after is not None else block[:, :0],
            ), axis=1))
        voice = _dialogue(*spans)[:, start:start+count]
        backing = current[0] - voice
        _require(np.isfinite(backing).all(), _CLOCK)
        writers[0].write(voice.T)
        writers[1].write(backing.T)
        prior = [a[:, -_WINDOW:] for a in current]
        current = following


def _process(streams, fmt, temp):
    import av
    import soundfile

    with ExitStack() as stack:
        media = [stack.enter_context(av.open(stream, format=fmt if i == 0 else "wav",
                                             options={"protocol_whitelist": ""}))
                 for i, stream in enumerate(streams)]
        _require(all(len(m.streams.audio) == 1 for m in media), _CLOCK)
        codecs = [m.streams.audio[0].codec_context for m in media]
        _require(all(8000 <= c.sample_rate <= 192000 and c.channels in (1, 2) for c in codecs), _CLOCK)
        _require(all((c.sample_rate, c.channels) == (codecs[1].sample_rate, codecs[1].channels)
                     for c in codecs[2:]), _CLOCK)
        rate, channels = codecs[0].sample_rate, codecs[0].channels
        writers = [stack.enter_context(soundfile.SoundFile(temp / name, "x", rate, channels, subtype="FLOAT"))
                   for name in _PAIR]
        _write_pair([_blocks(m, rate, c.channels) for m, c in zip(media, codecs)], writers)


def refine_job(queue, identity, inputs, outputs):
    if not _BUSY.acquire(blocking=False):
        raise RefinementError("Another pair is being created. Try again when it finishes.")
    try:
        source, folder, pins = _receipt(queue, identity)
        root = Path(outputs).resolve() / folder
        paths = [Path(inputs).resolve() / source, *(root / (role + ".wav") for role in _ROLES)]
        target = root / "original_mix"
        with ExitStack() as stack:
            streams = [_open(stack, path, pin, (100 if not i else 540) * 1024**2)
                       for i, (path, pin) in enumerate(zip(paths, pins))]
            if not target.exists():
                with TemporaryDirectory(dir=root) as staging:
                    temp = Path(staging)
                    _process(streams, _FORMATS[paths[0].suffix[1:]], temp)
                    temp.rename(target)
            _require(target.resolve() == target and all(
                (target / name).is_file() and (target / name).resolve() == target / name
                and (target / name).stat().st_nlink == 1 for name in _PAIR))
        return [{"type": "output", "subfolder": folder + "/original_mix", "filename": n} for n in _PAIR]
    finally:
        _BUSY.release()
