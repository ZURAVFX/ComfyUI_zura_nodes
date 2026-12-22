"""Keep the 24 fps guide clock separate from a viewport's delivery timeline."""
from fractions import Fraction
from pathlib import Path
from tempfile import TemporaryDirectory

import av

from .cadence import _audio_trim, _conform_filters


def selection(asset, start, seconds, *, original=False):
    """A source-frame selection, serialisable with the paid job receipt."""
    try:
        if asset.get("fps_num") is not None:
            rate = Fraction(asset["fps_num"], asset["fps_den"])
        else:
            rate = Fraction(str(asset.get("fps") or 24)).limit_denominator(1_000_000)
        available = round(Fraction(str(asset["duration"])) * rate)
        first = int(Fraction(str(start)) * rate + Fraction(1, 2))
        count = available if original else min(available - first, int(Fraction(str(seconds)) * rate + Fraction(1, 2)))
    except (KeyError, TypeError, ValueError, ZeroDivisionError) as exc:
        raise ValueError("Reimport the viewport to verify its timing.") from exc
    if not 1 <= rate <= 120 or first < 0 or count < 2:
        raise ValueError("Choose at least two source frames at a constant rate from 1 to 120 fps.")
    return {"first": first, "count": count, "rate": str(rate)}


def provider_frames(clock):
    # A short 23.976 shot needs one guide per source frame, not an extra held frame.
    return int(clock["count"] * 24 / Fraction(clock["rate"]) + Fraction(1, 2))


def duration(clock):
    return clock["count"] / Fraction(clock["rate"])


def verify_clock(path, clock, *, selected=False):
    """Compare presentation timestamps, independently of reordering by the codec."""
    rate, count = Fraction(clock["rate"]), clock["count"]
    with av.open(str(path), options={"protocol_whitelist": "file", "format_whitelist": "mov,matroska,webm,avi"}) as video:
        stream = video.streams.video[0]
        if stream.average_rate != rate:
            raise ValueError("The viewport frame rate changed. Use a constant frame rate export.")
        first = clock["first"] if selected else 0
        if selected and first and stream.duration:
            video.seek(max(0, int((first / rate) / stream.time_base) + (stream.start_time or 0)), stream=stream)
        pts = []
        start = (stream.start_time or 0) * stream.time_base
        for packet in video.demux(stream):
            if not packet.size:
                continue
            if packet.pts is None:
                raise ValueError("The viewport contains a frame without a timestamp.")
            elapsed = packet.pts * stream.time_base - start
            if not selected or first <= round(elapsed * rate) < first + count:
                pts.append(elapsed)
            if selected and elapsed * rate > first + count + 32:
                break
            if len(pts) > count:
                raise ValueError("The viewport frame count changed.")
        if len(pts) != count or any(
            abs(t - (i + first) / rate) > (stream.time_base / 2 if selected else 0)
            for i, t in enumerate(sorted(pts))
        ) or (not selected and start):
            raise ValueError("The viewport has missing or irregular timestamps. Use a constant frame rate export.")


def guide_filters(clock, frames):
    first, count = clock["first"], clock["count"]
    return [f"trim=start_frame={first}:end_frame={first + count}",
            *_conform_filters(frames, Fraction(24), count, Fraction(clock["rate"]))]


def encode(source, master, clock, frames, width, height, track=None, *, generated=False, layout=False):
    """Trim any billable H3 tail before returning the shot to the original clock."""
    from .h3_cloud_media import ffmpeg, local_input

    rate = Fraction(clock["rate"])
    count = clock["count"]
    with av.open(str(source), options={"protocol_whitelist": "file", "format_whitelist": "mov"}) as movie:
        video = movie.streams.video[0]
        if video.average_rate != 24 or video.frames < frames or (layout and video.frames != frames):
            raise ValueError("The provider returned a different video rate or frame count.")
    verify_clock(source, {"first": 0, "count": frames, "rate": "24"}, selected=True)
    filters = [f"trim=end_frame={frames}", *_conform_filters(count, rate, frames, Fraction(24)),
               f"scale={width}:{height}:flags=lanczos,setsar=1"]
    audio, mapping = [], ["-an"]
    if track or generated:
        path, offset = track or (source, 0)
        with av.open(str(path), options={"protocol_whitelist": "file",
                                        "format_whitelist": "mov,matroska,webm,avi,wav,mp3,flac,ogg,aac"}) as media:
            if not media.streams.audio:
                raise ValueError("The selected soundtrack is missing.")
            sound = media.streams.audio[0]
            start = (sound.start_time or 0) * sound.time_base
            if media.streams.video:
                video = media.streams.video[0]
                start -= (video.start_time or 0) * video.time_base
            info = dict(audio_rate=sound.rate, audio_offset=start)
        if track:
            audio = local_input(path)
        mapping = ["-map", "1:a:0" if track else "0:a:0", "-af",
                   _audio_trim(info, Fraction(str(offset)), duration(clock)), "-c:a", "pcm_s24le"]
    ffmpeg(*local_input(source), *audio, "-map", "0:v:0", *mapping,
           "-vf", ",".join(filters), "-r", str(rate), "-fps_mode", "cfr",
           "-video_track_timescale", rate.numerator, "-map_metadata", "-1", "-map_chapters", "-1",
           "-c:v", "prores_ks", "-profile:v", "4", "-threads:v", "4", "-pix_fmt", "yuv444p10le", master)
    verify_clock(master, clock)


def local_result(project, path, asset, actual, *, h3=False):
    """Leave the validated native master in history and expose a separate source-clock master."""
    from .studio import check_asset
    from .hdr_prores import make_sdr_preview
    source, config = project.get("source") or {}, project["config"]
    if (source.get("asset_kind") != "video" or config.get("ae_frame_contract")
            or source.get("native_hdr_video") or config.get("ltx_output", "sdr") != "sdr"
            or not source.get("fps") or source["fps"] == 24):
        return asset, path, actual
    full = config.get("length_mode") == "original"
    start = 0 if full else config.get("start", 0)
    clock = selection(source, start, source["duration"] if full else config["duration"], original=full)
    original = check_asset(source)
    verify_clock(original, clock, selected=True)
    use_source = (config.get("viewport_audio") == "viewport" if h3 else not project.get("audio"))
    track = (original, clock["first"] / Fraction(clock["rate"])) if use_source and source.get("has_audio") else None
    dest = path.with_name(path.stem + "_source.mov")
    with TemporaryDirectory(dir=dest.parent) as tmp:
        master = Path(tmp) / dest.name
        encode(path, master, clock, actual["frames"], actual["width"], actual["height"],
               track, generated=bool(actual.get("audio_tracks") and not track))
        preview = make_sdr_preview(master)
        verify_clock(preview, clock)
        master.replace(dest)
        preview.replace(dest.parent / preview.name)
    ref = {"filename": preview.name, "type": "output", "subfolder": asset["subfolder"]}
    saved = {**asset, "filename": dest.name, "preview": ref}
    for key in ("metadata", "id", "asset_id"):
        saved.pop(key, None)
    return saved, dest, dict(actual, frames=clock["count"], fps=float(Fraction(clock["rate"])), fps_rational=clock["rate"])
