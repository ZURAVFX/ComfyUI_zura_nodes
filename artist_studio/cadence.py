"""Pure frame and audio sample mapping for source-matched VFX delivery."""

from fractions import Fraction


def source_frame_indices(source_count, source_rate, provider_count, provider_rate):
    """Index an edited clip on the original CFR timeline, without blending adjacent samples."""
    if any(type(n) is not int or not 2 <= n <= 9000 for n in (source_count, provider_count)):
        raise ValueError("Check the source and provider frame counts.")
    source_rate, provider_rate = Fraction(source_rate), Fraction(provider_rate)
    if not (1 <= source_rate <= 120 and 1 <= provider_rate <= 120):
        raise ValueError("Check the source and provider frame rates.")
    # A model can label 23.976 as 24 or 29.97 as 30 without dropping any frames.
    # Relabel those frames directly, even if the discrepancy accumulates over a long shot.
    ratio = provider_rate / source_rate
    relabel = source_count == provider_count and abs(ratio - 1) <= Fraction(1, 1000)
    gap = abs(source_count / source_rate - provider_count / provider_rate)
    if not relabel and gap > 1 / min(source_rate, provider_rate):
        raise ValueError("The cloud result differs in duration by more than one frame. Check the original job.")
    if source_count == provider_count:
        return list(range(source_count))
    # Target frame n samples t=n/source_rate. At half a frame use the later image.
    indices = [min(provider_count - 1, int(n * ratio + Fraction(1, 2))) for n in range(source_count)]
    indices[-1] = provider_count - 1
    return indices


def _conform_filters(count, rate, provider_count, provider_rate):
    """Stream the same mapping as source_frame_indices in FFmpeg's integer output timebase."""
    filters = []
    if count != provider_count:
        # The first output tick at which provider frame N wins nearest-neighbour sampling
        # is ceil((N - 1/2) * rate/provider_rate). The last frame is guaranteed one tick.
        # A cloned sentinel flushes fps at tick count, including when the last exposure is short.
        step = rate / provider_rate
        tick = f"ceil((2*N-1)*{step.numerator}/{2 * step.denominator})"
        filters += [
            "tpad=stop_mode=clone:stop=1",
            f"settb=expr={rate.denominator}/{rate.numerator}",
            f"setpts='if(eq(N,{provider_count}),{count},clip({tick},0,{count - 1}))'",
            f"fps=fps={rate}:start_time=0:round=near",
            f"trim=end_frame={count}",
        ]
    filters += [f"settb=expr={rate.denominator}/{rate.numerator}", "setpts=N"]
    return filters


def _audio_trim(audio, start, duration):
    hz = audio["audio_rate"]
    first = round((start - audio["audio_offset"]) * hz)
    length = round(duration * hz)
    filters = [f"atrim=start_sample={max(0, first)}", "asetpts=PTS-STARTPTS"]
    if first < 0:
        filters.append(f"adelay={min(-first, length)}S:all=1")
    filters += [f"apad=whole_len={length}", f"atrim=end_sample={length}"]
    return ",".join(filters)
