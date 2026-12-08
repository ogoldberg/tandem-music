"""HUM.0: run the vendored Basic Pitch model in headless Chromium over the benchmark clips and keep its
outputs, so the rest of the pipeline (contour.js, groove.js, harmony.js, notation.js) is scored in Node.

    .venv/bin/python tools/hum-bench/model.py --out <folder> [--only hum-]

Reads <out>/clips/*.wav; writes <out>/model/<clip>.f32 (little-endian float32: every frame's 264 contour
bins, then every frame's 88 note activations, then every frame's 88 onset activations) and <clip>.json
({frames, duration, seconds: the model's time, wav: the WAV's SHA-256}). A clip that already has both is skipped
while its WAV is the one they were made from: a clip made again under its name is run again.
"""
import argparse
import base64
import hashlib
import json
import math
import os
import pathlib
import socket
import subprocess
import sys
import time

import httpx

REPO = pathlib.Path(__file__).resolve().parents[2]

RUN = """async ({url}) => {
  const { BasicPitch, env } = await import("/vendor/basic-pitch-1.0.1-2/basic-pitch.mjs");
  env().set("WEBGL_PACK", false);  // as transcription.js does (FIX.2)
  const { resampleForBasicPitch, BASIC_PITCH_MODEL } = await import("/transcription.js");
  window.bp ||= new BasicPitch(BASIC_PITCH_MODEL);
  const data = await (await fetch(url)).arrayBuffer();
  const audio = await new AudioContext().decodeAudioData(data);
  const prepared = await resampleForBasicPitch(audio);
  const started = performance.now();
  const frames = [], onsets = [], contours = [];
  await window.bp.evaluateModel(prepared, (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); }, () => {});
  const seconds = (performance.now() - started) / 1000;
  const n = frames.length, flat = new Float32Array(n * (264 + 88 + 88));
  let at = 0;
  for (const rows of [contours, frames, onsets]) for (const row of rows) { flat.set(row, at); at += row.length; }
  if (at !== flat.length) throw new Error("unexpected output shape: " + at + " of " + flat.length);
  const bytes = new Uint8Array(flat.buffer);
  let text = "";
  for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode.apply(null, bytes.subarray(i, i + 32768));
  return { frames: n, duration: audio.duration, seconds, data: btoa(text) };
}"""


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wav_hash(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


ROW_FLOATS = 264 + 88 + 88
FRAMES_A_SECOND = 22050 / 256


def is_whole(info, size):
    """Whether a model output of `size` bytes is what its .json says, by bench.mjs loadModel's own rules: `frames` rows
    of ROW_FLOATS 32-bit floats, a length in time, and about that length's number of frames."""
    frames, seconds = info.get("frames"), info.get("duration")
    if type(frames) is not int or frames < 1 or size != frames * ROW_FLOATS * 4:
        return False
    if type(seconds) not in (int, float) or not math.isfinite(seconds) or seconds <= 0:
        return False
    expected = seconds * FRAMES_A_SECOND
    return abs(frames - expected) <= 4 + 0.03 * expected


def is_current(clips, model, name):
    """Whether <model>/<name>.f32 and .json are there, whole, and were made from the WAV now in <clips>: an output
    bench.mjs would refuse (and say to run the model again) is run again."""
    info, data = model / f"{name}.json", model / f"{name}.f32"
    if not (info.exists() and data.exists()):
        return False
    try:
        read = json.loads(info.read_text())
        return read.get("wav") == wav_hash(clips / f"{name}.wav") and is_whole(read, data.stat().st_size)
    except (ValueError, AttributeError, OverflowError):
        return False


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--out", required=True)
    p.add_argument("--only", default="", help="only clips whose name starts with this")
    args = p.parse_args()
    root = pathlib.Path(args.out)
    clips, model = root / "clips", root / "model"
    model.mkdir(parents=True, exist_ok=True)
    names = sorted(f.name[:-4] for f in clips.glob("*.wav") if f.name.startswith(args.only))
    todo = [n for n in names if not is_current(clips, model, n)]
    print(f"{len(names)} clips, {len(todo)} to run", flush=True)
    if not todo:
        return
    from playwright.sync_api import sync_playwright  # only needed to run the model: the tests read the cache rule
    port = free_port()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("TANDEM_", "VERCEL", "UPSTASH_"))}
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "tandem_backend:app", "--host", "127.0.0.1", "--port", str(port)],
                              cwd=REPO, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    url = f"http://127.0.0.1:{port}"
    try:
        for _ in range(150):
            try:
                if httpx.get(url + "/api/health", timeout=1).status_code == 200:
                    break
            except httpx.HTTPError:
                time.sleep(0.2)
        with sync_playwright() as pw:
            browser = pw.chromium.launch()
            page = browser.new_page()
            page.route("**/bench/**", lambda route: route.fulfill(
                status=200, body=(clips / route.request.url.split("/bench/", 1)[1]).read_bytes(), headers={"content-type": "audio/wav"}))
            page.goto(url + "/api/health")
            for name in todo:
                digest = wav_hash(clips / f"{name}.wav")
                r = page.evaluate(RUN, {"url": f"/bench/{name}.wav"})
                # The .json names the recording: it is removed first and written last, so a run cut short leaves none.
                (model / f"{name}.json").unlink(missing_ok=True)
                (model / f"{name}.f32").write_bytes(base64.b64decode(r.pop("data")))
                (model / f"{name}.json").write_text(json.dumps({**r, "wav": digest}))
                print(f"{name}: {r['duration']:.1f} s of audio in {r['seconds']:.1f} s", flush=True)
            browser.close()
    finally:
        server.terminate()


if __name__ == "__main__":
    main()
