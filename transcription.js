// Tandem client-side transcription adapter.
// Spotify Basic Pitch is Apache-2.0 licensed. Its model runs in the browser.
// Both are served by this app (vendor/basic-pitch-1.0.1-2, built by
// tools/basic-pitch/build.sh, hashes in its SHA256SUMS), not by a CDN.
export const BASIC_PITCH_PACKAGE = "/vendor/basic-pitch-1.0.1-2/basic-pitch.mjs";
export const BASIC_PITCH_MODEL = "/vendor/basic-pitch-1.0.1-2/model/model.json";
import { pitchContour, mergeFragments, sungNotes, takeTuning, CONCERT_PITCH, MIN_MIDI, CONTOUR_BASE_MIDI, BINS_PER_SEMITONE, CONTOUR_BIN_OFFSET } from "./contour.js";

// Melody transcribed into the project stays within what /api/chat and its prompt accept
// (arrangements under 60 s, at most 128 events per track).
export const PROJECT_MELODY_LIMITS = Object.freeze({ maxSeconds: 60, maxNotes: 128 });
// Vocal note targets feed chunked pitch correction (tuning.js), which handles any length,
// so they cover the whole recording. The per-request cap applies per chunk there.
export const VOCAL_TARGET_LIMITS = Object.freeze({ maxSeconds: Infinity, maxNotes: Infinity });

/** Convert the provider's note events into Tandem's portable note schema.
 * Times are in seconds, pitches in MIDI semitones. Notes are clipped to `maxSeconds`
 * and the earliest `maxNotes` are kept. With `confidence`, each note also gets `c`: Basic Pitch's
 * mean note activation clamped to 0..1 (vocal tuning targets only; the project schema has no `c`).
 */
export function normalizeBasicPitchNotes(events, { maxSeconds = PROJECT_MELODY_LIMITS.maxSeconds, maxNotes = PROJECT_MELODY_LIMITS.maxNotes, confidence = false } = {}) {
  if (!Array.isArray(events)) throw new TypeError("Expected Basic Pitch note events");
  const result = [];
  for (const event of events) {
    const pitch = Number(event.pitchMidi);
    const start = Number(event.startTimeSeconds);
    const duration = Number(event.durationSeconds);
    if (![pitch, start, duration].every(Number.isFinite)) continue;
    if (start < -0.05 || start >= maxSeconds || duration <= 0) continue;
    const t = Math.max(0, start);
    const d = Math.min(duration, maxSeconds - t);
    if (d < 0.07 || pitch < 36 || pitch > 96) continue;
    const note = { m: Math.round(pitch), t: +t.toFixed(3), d: +d.toFixed(3) };
    if (confidence) note.c = +Math.max(0, Math.min(1, Number(event.amplitude) || 0)).toFixed(2);
    result.push(note);
  }
  const sorted = result.sort((a,b)=>a.t-b.t || a.m-b.m);
  return Number.isFinite(maxNotes) ? sorted.slice(0, maxNotes) : sorted;
}

export const BASIC_PITCH_SAMPLE_RATE = 22050;
// Basic Pitch's note outputs (frames, onsets) have one column per piano key, A0 (MIDI 21) upward.
export const BASIC_PITCH_LOWEST_MIDI = 21;

/** Render recordings at the exact sample rate expected by Basic Pitch.
 * OfflineAudioContext performs the resampling, without changing pitch or duration.
 * Dependency-inject the context for deterministic tests.
 */
export async function resampleForBasicPitch(audioBuffer, OfflineContext = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext) {
  if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") throw new TypeError("Expected a decoded AudioBuffer");
  if (audioBuffer.sampleRate === BASIC_PITCH_SAMPLE_RATE) return audioBuffer;
  if (!OfflineContext) throw new Error("This browser doesn't support offline audio resampling.");
  const frameCount = Math.ceil(audioBuffer.duration * BASIC_PITCH_SAMPLE_RATE);
  if (frameCount <= 0) throw new Error("The recording is empty.");
  const offline = new OfflineContext(1, frameCount, BASIC_PITCH_SAMPLE_RATE);
  const source = offline.createBufferSource();
  source.buffer = audioBuffer;
  source.connect(offline.destination);
  source.start(0);
  const resampled = await offline.startRendering();
  if (resampled.sampleRate !== BASIC_PITCH_SAMPLE_RATE) throw new Error("Audio resampling failed.");
  return resampled;
}

let cachedModule;
const loadBasicPitch = () => cachedModule ||= import(BASIC_PITCH_PACKAGE);
// TRANS.1: inside one hummed note, room noise drops the sung line, and splits Basic Pitch's notes,
// for up to about 140 ms; a breath between two notes of the same pitch is longer.
export const MELODY_GAP = 0.15;
// TRANS.2: the melody's sung line is voiced from this contour salience (below VOICED_SALIENCE, which
// misses much of a soft low hum); unsung frames peak in the bins below MIN_MIDI, which are ignored.
export const MELODY_SALIENCE = 0.15;
/** Lazily fetch model and JS dependencies only when transcription is requested.
 * Defaults to PROJECT_MELODY_LIMITS. The melody is built from the sung pitch line (contour.js
 * sungNotes, TRANS.2): a note lasts as long as its pitch is held, a new note starts where the pitch
 * steps to another, and a slide joins the note it settles on. Notes are clipped to `maxSeconds`
 * and the earliest `maxNotes` are kept.
 * `loadModule` is injectable so tests run without the browser bundle. `progress(percent, backend)` gets
 * TensorFlow.js's backend ("webgl", or "cpu" when slow: see slowBackendNote) with each step.
 */
export async function transcribeWithBasicPitch(audioBuffer, progress = () => {}, { maxSeconds = PROJECT_MELODY_LIMITS.maxSeconds, maxNotes = PROJECT_MELODY_LIMITS.maxNotes, loadModule = loadBasicPitch, withLine = false } = {}) {
  const run = await runBasicPitch(audioBuffer, progress, maxSeconds, loadModule);
  return melodyFromModel(run ?? { contours: [], frames: [] }, audioBuffer.duration, { maxSeconds, maxNotes, withLine });
}

/** The melody from Basic Pitch's outputs for a recording `duration` seconds long: `contours` (one row of pitch
 * salience per frame) and `frames` (one row of note activation per frame). Pure, so the hum benchmark
 * (tools/hum-bench) scores exactly what Transcribe writes. With withLine, also return the
 * take-relative pitch line as { notes, line: { t, m } }, clipped to maxSeconds and,
 * if maxNotes cuts the melody, to the end of the last kept note.
 */
export function melodyFromModel({ contours, frames, onsets = null }, duration, { maxSeconds = PROJECT_MELODY_LIMITS.maxSeconds, maxNotes = PROJECT_MELODY_LIMITS.maxNotes, sung = {}, tuning = {}, withLine = false } = {}) {
  const heard = pitchContour(contours, { duration, threshold: MELODY_SALIENCE, lowest: MIN_MIDI, subharmonics: true });
  // HUM.3: the notes are read against the take's own pitch (contour.js takeTuning): `own` is how far the take is
  // from concert pitch at a frame, `line` the sung line with that taken out, and the model's outputs are looked
  // up at the pitch that was really sung. `tuning: null` reads the take against concert pitch, as before.
  const { offset, rate } = tuning ? takeTuning(heard, tuning) : CONCERT_PITCH;
  const own = r => offset + rate * (heard.t[r] ?? 0);
  const line = offset || rate ? { t: heard.t, m: heard.m.map((v, r) => v - own(r)) } : heard;
  const near = (rows, r, note) => {
    const row = rows[r];
    if (!row) return 0;
    const midi = Math.round(note + own(r));
    let a = 0;
    for (let p = midi - 1; p <= midi + 1; p++) a = Math.max(a, row[p - BASIC_PITCH_LOWEST_MIDI] ?? 0);
    return a;
  };
  // HUM.1: the model's onset output and the contour's salience at a pitch, for a note sung again at the same pitch.
  const activation = (r, midi) => near(frames, r, midi);
  const strike = onsets ? (r, midi) => near(onsets, r, midi) : null;
  const salience = (r, midi) => {
    const row = contours[r];
    if (!row) return 0;
    const centre = Math.round((midi + own(r) - CONTOUR_BASE_MIDI) * BINS_PER_SEMITONE) + CONTOUR_BIN_OFFSET;
    let a = 0;
    for (let b = centre - BINS_PER_SEMITONE; b <= centre + BINS_PER_SEMITONE; b++) a = Math.max(a, row[b] ?? 0);
    return a;
  };
  const end = Math.min(maxSeconds, duration), notes = [];
  for (const note of sungNotes(line, activation, { gap: MELODY_GAP, strike, salience, ...sung })) {
    if (note.t >= end) break;
    const d = Math.round(Math.min(note.d, end - note.t) * 1000) / 1000;
    if (d > 0) notes.push({ ...note, d });
  }
  const limited = Number.isFinite(maxNotes) ? notes.slice(0, maxNotes) : notes;
  if (!withLine) return limited;
  const last = limited.at(-1);
  const lineEnd = limited.length < notes.length ? Math.min(end, last ? last.t + last.d : -Infinity) : end;
  const pastEnd = line.t.findIndex(t => t > lineEnd);
  return { notes: limited, line: pastEnd < 0 ? line : { t: line.t.slice(0, pastEnd), m: line.m.slice(0, pastEnd) } };
}

/** Vocal tuning targets for the pitch-contour editor (VOX.3): notes across the whole recording,
 * each with a confidence `c`, plus the continuous sung pitch line from Basic Pitch's contour output.
 * Pieces of one sung note that vibrato split apart are merged back (contour.js mergeFragments).
 */
export async function detectVocalTargets(audioBuffer, progress = () => {}, { loadModule = loadBasicPitch } = {}) {
  const run = await runBasicPitch(audioBuffer, progress, VOCAL_TARGET_LIMITS.maxSeconds, loadModule);
  if (!run) return { notes: [], contour: { t: new Float64Array(0), m: new Float32Array(0) } };
  const contour = pitchContour(run.contours, { duration: audioBuffer.duration });
  return { notes: mergeFragments(run.notes({ maxNotes: VOCAL_TARGET_LIMITS.maxNotes, confidence: true }), contour), contour };
}

// FIX.1 (#18): without WebGL (no GPU, a blocked GPU, or a headless browser without SwiftShader) TensorFlow.js
// runs Basic Pitch on its pure-JavaScript "cpu" backend, many times slower: a 3-minute take did not finish in
// 240 s on CI. Each progress step passes the backend in use, and the studio adds this to its status.
export function slowBackendNote(backend, { server = false } = {}) {
  if (backend !== "cpu") return "";
  return " (slow here: this browser has no WebGL graphics acceleration, so Basic Pitch runs on the processor" + (server ? "; the server listener is quicker but simpler)" : ")");
}

const nextTask = () => new Promise(resolve => setTimeout(resolve, 0));

async function runBasicPitch(audioBuffer, progress, maxSeconds, loadModule) {
  if (!audioBuffer || typeof audioBuffer.getChannelData !== "function") {
    throw new TypeError("Expected a decoded AudioBuffer");
  }
  if (audioBuffer.duration > maxSeconds) throw new Error(`For browser transcription, use a recording under ${maxSeconds} seconds.`);
  const { BasicPitch, outputToNotesPoly, noteFramesToTime, addPitchBendsToNoteEvents, getBackend = () => null, env } = await loadModule();
  // FIX.2: TensorFlow.js's packed WebGL kernels give Basic Pitch wrong numbers on Mali GPUs (Pixel 6 to 9;
  // on a Pixel 7 an eight-note phrase came back as four 0.17 s notes). Unpacked kernels are right there,
  // and faster there and on an Apple M5, so packing is off everywhere; the cpu backend ignores the flag.
  env().set("WEBGL_PACK", false);
  const model = new BasicPitch(BASIC_PITCH_MODEL);
  // REC.1: the model runs one window of audio at a time on the page's thread, and those steps follow each
  // other without ever handing the thread back, so the page drew nothing until the end and the progress
  // sat at 0%. Waiting one task before each window lets the page draw the progress (and stay responsive).
  // (Basic Pitch 1.0.1's evaluateModel calls this.evaluateSingleFrame per window; the vendored copy is pinned.)
  if (typeof model.evaluateSingleFrame === "function") {
    const step = model.evaluateSingleFrame.bind(model);
    model.evaluateSingleFrame = async (...args) => { await nextTask(); return step(...args); };
  }
  const frames=[], onsets=[], contours=[];
  const preparedBuffer = await resampleForBasicPitch(audioBuffer);
  await model.evaluateModel(preparedBuffer,
    (f,o,c)=>{frames.push(...f);onsets.push(...o);contours.push(...c)},
    p=>progress(Math.round(Math.max(0, Math.min(1, p))*100), getBackend())
  );
  if (!frames.length) return null;
  const raw = outputToNotesPoly(frames,onsets,.25,.25,5);
  const timed = noteFramesToTime(addPitchBendsToNoteEvents(contours,raw));
  return {
    contours,
    frames,
    onsets,
    notes: opts => normalizeBasicPitchNotes(timed, { maxSeconds: Math.min(maxSeconds, audioBuffer.duration), ...opts }),
  };
}
