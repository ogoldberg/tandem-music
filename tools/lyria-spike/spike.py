"""LYRIA.0 spike: does Google's Lyria 4 build a band around a Tandem project's notes?

Lyria 4 (Gemini API model `lyria-4`, paid tier, $0.10 a returned song) takes one instrumental
reference clip and, asked to keep it and build around it ("direct arrangement"), returns a song
locked to the clip's timeline. Its API refuses a clip with singing, speech or humming, so Tandem
would send its own rendering of the notes, never the take.

`render` writes the reference: the melody and harmony of tests/fixtures/notation-project.json
(F major, 96 bpm, 10 s, looped) as a plain plucked tone at 48 kHz, and the same notes a tritone
up (the key control). `run` sends each to Lyria 4 with the same words and scores each result with
MRT.0's measures (tools/mrt-spike/spike.py: GEN.2's pitch-class profile match and the frame match
at the best lag up to 1 s), against its own notes, the other notes and its own notes two bars
later, from zero on the result's own timeline and again from where the clip best matches its own
notes (Lyria may put an intro before it), with how much of the reference that stretch covers. `score`
scores saved WAVs again with no network. A run that does not score both songs exits nonzero. It also records the time each call took, the text part (the song plan), the result's length and
format, and how much of the clip's own waveform is in the result. `vocal` sends a voice clip
(tests/fixtures/beatbox.wav by default, or --clip) and reports whether the API refused it
(`block`) or returned a song; a refused request is not billed, a returned song is.

The key is read from GEMINI_API_KEY and never written anywhere. Nothing in Tandem imports this.
"""
import argparse
import base64
import importlib.util
import io
import json
import os
import pathlib
import time
import wave

import numpy as np

ROOT = pathlib.Path(__file__).resolve().parents[2]
_spec = importlib.util.spec_from_file_location("mrt_spike", ROOT / "tools" / "mrt-spike" / "spike.py")
mrt = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(mrt)

RATE = mrt.RATE  # 48 kHz, Lyria 4's own rate
FRAME_RATE = mrt.FRAME_RATE
HOP = RATE // FRAME_RATE
SEARCH_SECONDS = 20  # how far into the result the clip may start
ENDPOINT = "https://generativelanguage.googleapis.com/v1beta/models/lyria-4:generateContent"
PROMPTS = {
    "arrange": ("Keep this clip exactly as it is, in time, and build a full band arrangement around it: "
                "{style}. Same tempo ({bpm} BPM) and key as the clip, following its melody and chords. "
                "Instrumental only, no vocals."),
    "style": ("Create a new {seconds}-second song inspired by this clip: {style}. {bpm} BPM, following its "
              "melody and chords. Instrumental only, no vocals."),
}


def tone(freq, seconds, rate=RATE):
    """A plucked tone: a few harmonics with an exponential decay, a 5 ms attack and a 20 ms release."""
    n = max(1, int(round(seconds * rate)))
    t = np.arange(n) / rate
    y = sum(np.sin(2 * np.pi * freq * k * t) / k ** 1.5 for k in range(1, 6) if freq * k < rate / 2)
    env = np.exp(-t * 2.5)
    attack, release = int(0.005 * rate), min(n, int(0.02 * rate))
    env[:attack] *= np.linspace(0, 1, attack)
    env[n - release:] *= np.linspace(1, 0, release)
    return y * env


def render(notes, seconds, shift=0, rate=RATE):
    """The notes (looped every MRT.0 PERIOD) as mono float audio peaking at -3 dB."""
    out = np.zeros(int(round(seconds * rate)))
    for k in range(int(np.ceil(seconds / mrt.PERIOD))):
        for n in notes:
            start = int(round((n["t"] + k * mrt.PERIOD) * rate))
            if start >= len(out):
                continue
            y = tone(440 * 2 ** ((n["m"] + shift - 69) / 12), n["d"], rate)
            end = min(len(out), start + len(y))
            out[start:end] += y[:end - start]
    return out * (10 ** (-3 / 20) / np.max(np.abs(out)))


def wav_bytes(y, rate=RATE):
    """16-bit stereo WAV of mono or (n, 2) float audio."""
    stereo = np.repeat(y[:, None], 2, 1) if y.ndim == 1 else y
    pcm = (np.clip(stereo, -1, 1) * 32767).round().astype("<i2")
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes(pcm.tobytes())
    return buf.getvalue()


def read_wav(data):
    """(float audio (n, channels), rate) from 16-bit WAV bytes."""
    with wave.open(io.BytesIO(data)) as w:
        if w.getsampwidth() != 2:
            raise ValueError(f"expected 16-bit WAV, got {8 * w.getsampwidth()}-bit")
        ch, rate = w.getnchannels(), w.getframerate()
        y = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float64) / 32768
    return y.reshape(-1, ch), rate


def clip_start(y, roll):
    """The frame in `y` where the notes in `roll` best line up (0 to SEARCH_SECONDS), by frame match."""
    strongest, loud = mrt.audio_chroma(y)
    _, pcs = mrt.notes_profile(roll)
    sounding = pcs.sum(1) > 0
    best, best_frame = -1.0, 0
    for off in range(0, min(SEARCH_SECONDS * FRAME_RATE, len(strongest) - len(pcs) // 2) + 1):
        n = min(len(pcs), len(strongest) - off)
        keep = loud[off:off + n] & sounding[:n]
        if not keep.any():
            continue
        hit = pcs[:n][keep, strongest[off:off + n][keep]].mean()
        if hit > best:
            best, best_frame = float(hit), off
    return best_frame


def waveform_share(y, ref, start):
    """Peak normalized correlation of `ref` with `y` from `start`, at every lag within +-50 ms, to the sample.

    Near 1 means the clip's own audio is in the result (passed through); a band that plays the same notes
    with other sounds scores far lower. Computed by FFT cross-correlation, the norms of each overlap from
    running sums of squares.
    """
    mono = (y.mean(1) if y.ndim == 2 else y)[start * HOP:]
    n = min(len(mono), len(ref))
    if n < 2:
        return 0.0
    a, b = np.asarray(mono[:n], dtype=np.float64), np.asarray(ref[:n], dtype=np.float64)
    size = 1 << int(np.ceil(np.log2(2 * n)))
    corr = np.fft.irfft(np.fft.rfft(a, size) * np.conj(np.fft.rfft(b, size)), size)  # corr[k] = sum a[i+k] b[i]
    reach = min(int(0.05 * RATE), n - 1)
    lags = np.arange(-reach, reach + 1)
    pa = np.concatenate([[0.0], np.cumsum(a * a)])
    pb = np.concatenate([[0.0], np.cumsum(b * b)])
    ahead = lags >= 0
    ea = np.where(ahead, pa[n] - pa[np.clip(lags, 0, n)], pa[np.clip(n + lags, 0, n)])
    eb = np.where(ahead, pb[np.clip(n - lags, 0, n)], pb[n] - pb[np.clip(-lags, 0, n)])
    denom = np.sqrt(ea * eb)
    ok = denom > 1e-12
    if not ok.any():
        return 0.0
    return round(float(np.max(np.abs(corr[lags % size][ok]) / denom[ok])), 3)


def score(y, ref, mine, other):
    """MRT.0's measures of result `y` against the notes it was given (`mine`), the other notes and its own notes
    two bars late, twice: from zero on the result's own timeline (`fixed`, as MRT.0 scored), and from where the
    clip best lines up with its own notes within SEARCH_SECONDS (`aligned`; this search favours the own notes,
    so read it beside `fixed`). `covers` is the share of the reference's length the scored stretch holds."""
    late = np.roll(mine, mrt.LATE_FRAMES, axis=0)
    out = {}
    for name, start in (("fixed", 0), ("aligned", clip_start(y, mine))):
        part = y[start * HOP:start * HOP + len(ref)]
        own, oth, lt = mrt.scores(part, [mine, other, late])
        out[name] = {"clip_starts_s": start / FRAME_RATE, "covers": round(len(part) / len(ref), 3),
                     "waveform_share": waveform_share(y, ref, start), "own": own, "other": oth, "late": lt}
    return out


def request_body(clip, prompt):
    return {"contents": [{"parts": [
        {"inline_data": {"mime_type": "audio/wav", "data": base64.b64encode(clip).decode()}},
        {"text": prompt}]}],
        "generationConfig": {"responseModalities": ["AUDIO", "TEXT"],
                             "responseFormat": {"audio": {"mimeType": "AUDIO_WAV"}}}}


def call(body):
    import httpx
    key = os.environ.get("GEMINI_API_KEY")
    if not key:
        raise SystemExit("GEMINI_API_KEY is not set")
    t0 = time.perf_counter()
    r = httpx.post(ENDPOINT, json=body, headers={"x-goog-api-key": key}, timeout=360)
    took = time.perf_counter() - t0
    try:
        data = r.json()
    except ValueError:
        data = {"raw": r.text[:2000]}
    return r.status_code, data, took


def parse(data):
    """(audio bytes or None, its mime type, the text parts, the block reason or None)."""
    block = (data.get("promptFeedback") or {}).get("blockReason")
    audio, mime, texts = None, None, []
    for cand in data.get("candidates") or []:
        for part in (cand.get("content") or {}).get("parts") or []:
            inline = part.get("inlineData") or part.get("inline_data")
            if inline and audio is None:
                audio, mime = base64.b64decode(inline["data"]), inline.get("mimeType") or inline.get("mime_type")
            elif part.get("text"):
                texts.append(part["text"])
        block = block or (cand.get("finishReason") if cand.get("finishReason") not in (None, "STOP") else None)
    return audio, mime, texts, block


def cmd_render(args):
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    notes = mrt.fixture_notes()
    for shift in (0, 6):
        (out / f"reference-shift{shift}.wav").write_bytes(wav_bytes(render(notes, args.seconds, shift)))
    print(f"references in {out}")


def cmd_run(args):
    out = pathlib.Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    notes = mrt.fixture_notes()
    bpm = json.loads(mrt.FIXTURE.read_text())["project"]["bpm"]
    prompt = PROMPTS[args.mode].format(style=args.style, bpm=bpm, seconds=int(args.result_seconds))
    rolls = {s: mrt.piano_roll(notes, args.seconds, s) for s in (0, 6)}
    runs = []
    for shift in (0, 6):
        ref = render(notes, args.seconds, shift)
        status, data, took = call(request_body(wav_bytes(ref), prompt))
        audio, mime, texts, block = parse(data)
        run = {"shift": shift, "status": status, "call_s": round(took, 1), "mime": mime, "block": block,
               "text": texts, "error": data.get("error")}
        if audio and mime and "wav" in mime.lower():
            y, rate = read_wav(audio)
            name = f"lyria4-{args.mode}-{args.tag}-shift{shift}.wav"
            (out / name).write_bytes(audio)
            run.update({"wav": name, "rate": rate, "channels": y.shape[1], "seconds": round(len(y) / rate, 2)})
            run.update(score(y, ref, rolls[shift], rolls[6 - shift]))
        elif audio:
            name = f"lyria4-{args.mode}-{args.tag}-shift{shift}.bin"
            (out / name).write_bytes(audio)
            run["saved"] = name
        print(json.dumps({k: v for k, v in run.items() if k != "text"}))
        runs.append(run)
    result = {"model": "lyria-4", "mode": args.mode, "style": args.style, "prompt": prompt,
              "reference_seconds": args.seconds, "runs": runs}
    (out / f"results-{args.mode}-{args.tag}.json").write_text(json.dumps(result, indent=2))
    print(f"results in {out}")
    unscored = [r["shift"] for r in runs if "fixed" not in r]
    if unscored:
        raise SystemExit(f"no scored song for shift {unscored}: see the results file")


def cmd_score(args):
    """Score the WAVs a run saved again, with no network: rewrites each results-*.json in --out."""
    out = pathlib.Path(args.out)
    notes = mrt.fixture_notes()
    files = sorted(out.glob("results-*.json"))
    if not files:
        raise SystemExit(f"no results-*.json in {out}")
    for path in files:
        result = json.loads(path.read_text())
        seconds = result["reference_seconds"]
        rolls = {s: mrt.piano_roll(notes, seconds, s) for s in (0, 6)}
        for run in result["runs"]:
            if not run.get("wav"):
                continue
            y, _ = read_wav((out / run["wav"]).read_bytes())
            for stale in ("clip_starts_s", "waveform_share", "own", "other", "late"):
                run.pop(stale, None)
            run.update(score(y, render(notes, seconds, run["shift"]), rolls[run["shift"]], rolls[6 - run["shift"]]))
            print(json.dumps({"file": path.name, "shift": run["shift"], **{k: run[k] for k in ("fixed", "aligned")}}))
        path.write_text(json.dumps(result, indent=2))


def cmd_vocal(args):
    clip = pathlib.Path(args.clip).read_bytes()
    status, data, took = call(request_body(clip, "Build a full band arrangement around this clip."))
    audio, mime, texts, block = parse(data)
    print(json.dumps({"clip": args.clip, "status": status, "call_s": round(took, 1), "block": block,
                      "returned_audio": audio is not None, "error": data.get("error")}))


def main():
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    sub = ap.add_subparsers(dest="cmd", required=True)
    r = sub.add_parser("render", help="write the reference clips (no network)")
    r.add_argument("--out", required=True)
    r.add_argument("--seconds", type=float, default=30.0)
    r.set_defaults(fn=cmd_render)
    g = sub.add_parser("run", help="two calls to Lyria 4 ($0.10 each when it returns a song)")
    g.add_argument("--out", required=True)
    g.add_argument("--mode", choices=sorted(PROMPTS), default="arrange")
    g.add_argument("--style", default="pop band with piano, bass and drums")
    g.add_argument("--tag", default="pop")
    g.add_argument("--seconds", type=float, default=30.0, help="the reference clip's length")
    g.add_argument("--result-seconds", type=float, default=60.0, help="asked for in style mode")
    g.set_defaults(fn=cmd_run)
    sc = sub.add_parser("score", help="score the saved WAVs again (no network)")
    sc.add_argument("--out", required=True)
    sc.set_defaults(fn=cmd_score)
    v = sub.add_parser("vocal", help="send a voice clip: refused (unbilled) or a song ($0.10)")
    v.add_argument("--clip", default=str(ROOT / "tests" / "fixtures" / "beatbox.wav"))
    v.set_defaults(fn=cmd_vocal)
    args = ap.parse_args()
    args.fn(args)


if __name__ == "__main__":
    main()
