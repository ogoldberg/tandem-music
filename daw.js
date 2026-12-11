// Hand a song on to any DAW (EXP.1): a type-1 Standard MIDI File with one named track per part,
// and the stems, one WAV per part plus the recorded vocals, laid out to line up when dropped
// into a DAW at zero. The studio renders each part on its own (index.html) and passes the
// samples here; the mixed WAV is the sum of the part stems, so they match it sample for sample.
// DOM-free so Node tests import it directly.

import { encodeWav, zipFiles } from "./bundle.js";
import { detectKey, MODES } from "./harmony.js";
import { monoSamples } from "./recordings.js";
import { isLayerKey, layerSeconds } from "./layers.js";
import { placedSeconds } from "./placement.js";
import { velocity } from "./levels.js";
import { MADE_FILE, partMadeLine } from "./made.js";

// 960 ticks per quarter note, the same resolution the single-track export used for its timing.
export const TICKS_PER_BEAT = 960;
export const STEM_RATE = 44100;
// General MIDI programs (0-based) of the sampled instruments; tools/gm-samples/build.py renders
// the same programs, which a Node test checks against the sample manifest.
export const PROGRAMS = Object.freeze({ piano: 0, marimba: 12, strings: 48, bass: 33, chip: 80, organ: 16, guitar: 24, flute: 73 });
export const DRUM_NOTES = Object.freeze({ kick: 36, snare: 38, hat: 42 });
export const DRUM_SECONDS = 0.1;
const PARTS = [
  { key: "notes", name: "Melody", channel: 0, velocity: 90, instrument: "instrument" },
  { key: "harmony", name: "Harmony", channel: 1, velocity: 70, instrument: "harmony_instrument" },
  // HARM.1: the harmony voice, a copy of the melody shifted, after the harmony so older files keep their channels.
  { key: "voice2", name: "Harmony voice", channel: 2, velocity: 80, instrument: "voice2_instrument" },
];
const DRUM_CHANNEL = 9;
export const STEM_FILES = Object.freeze({
  mix: "mix.wav", melody: "melody.wav", harmony: "harmony.wav", voice2: "harmony-voice.wav", drums: "drums.wav", band: "band.wav", timbre: "timbre.wav", voice2_sung: "harmony-voice-sung.wav", voice: "voice.wav",
  original: "vocal-original.wav", polished: "vocal-polished.wav", tuned: "vocal-tuned.wav",
  vocal: "vocal-separated.wav", accompaniment: "accompaniment.wav", midi: "tandem.mid",
});
// GEN.2 and TIMBRE.1: the generated band and the voice played as an instrument are parts: they are in
// mix.wav and Export WAV.
// HARM.3: the take sung on the harmony voice is a part too.
// MIX.1: the voice (the most finished take at its level) is a part when it is unmuted in the mixer.
const PART_STEMS = ["voice", "melody", "harmony", "voice2", "drums", "band", "timbre", "voice2_sung"];
const VOCAL_STEMS = ["original", "polished", "tuned", "vocal", "accompaniment"];

const encoder = new TextEncoder();
const finite = x => typeof x === "number" && Number.isFinite(x);

function vlq(n) {
  const out = [n & 127];
  while ((n >>>= 7)) out.unshift((n & 127) | 128);
  return out;
}

const be = (n, bytes) => Array.from({ length: bytes }, (_, i) => (n >>> ((bytes - i - 1) * 8)) & 255);
const meta = (type, data) => [0xff, type, ...vlq(data.length), ...data];
const nameEvent = name => meta(0x03, [...encoder.encode(name)]);
// PROV.1: a text event saying who made a part, only when someone other than the person had a hand in it.
const madeHead = (project, part) => {
  const line = partMadeLine(project, part);
  return line ? [meta(0x01, [...encoder.encode(line)])] : [];
};

// Sharps (+) or flats (-) of each major key by tonic pitch class.
const MAJOR_SF = [0, -5, 2, -3, 4, -1, 6, 1, -4, 3, -2, 5];

// The MIDI key signature of {tonic 0..11, mode}: a minor key has the signature of its relative major.
export function keySignature(key) {
  if (!MODES.includes(key.mode)) throw Error("Unknown mode: " + key.mode);
  const minor = key.mode === "minor";
  return { sf: MAJOR_SF[(key.tonic + (minor ? 3 : 0)) % 12], mi: minor ? 1 : 0 };
}

// The key written into the MIDI file: the harmony key chosen in the studio ("tonic:mode"), else the
// key detected from the melody, else from the harmony, else from the harmony voice; null when none can be told.
export function exportKey(project, choice) {
  const [tonic, mode] = String(choice || "").split(":");
  const t = Number(tonic);
  if (Number.isInteger(t) && t >= 0 && t < 12 && MODES.includes(mode)) return { tonic: t, mode };
  const found = detectKey(project.notes) || detectKey(project.harmony) || detectKey(project.voice2 || []);
  return found && { tonic: found.tonic, mode: found.mode };
}

// GROW.8: the song's sections as {name, t} in time order, for the markers the MIDI file, MusicXML and DAWproject carry;
// [] for a song without sections, so its files are byte for byte as before.
export function sectionMarks(project) {
  const list = Array.isArray(project?.sections) ? project.sections : [];
  return list.filter(s => s && typeof s.name === "string" && s.name && finite(s.from) && s.from >= 0)
    .map(s => ({ name: s.name, t: s.from })).sort((a, b) => a.t - b.t);
}

// One track from [tick, order, bytes] events: note-offs (order 0) before note-ons (order 1) at the same tick.
function track(head, events) {
  events.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const data = [];
  let prev = 0;
  for (const bytes of head) data.push(0, ...bytes);
  for (const [tick, , bytes] of events) {
    data.push(...vlq(tick - prev), ...bytes);
    prev = tick;
  }
  data.push(0, 0xff, 0x2f, 0);
  return [..."MTrk"].map(c => c.charCodeAt(0)).concat(be(data.length, 4), data);
}

// The project as a type-1 MIDI file: a conductor track (tempo, 4/4, the key when known, GROW.8: a marker where each section starts) and one
// named track per part that has notes: Melody on channel 1, Harmony on channel 2 and the Harmony voice
// on channel 3 with their General MIDI programs, Drums on channel 10.
export function midiFile(project, { key = null } = {}) {
  const bpm = finite(project.bpm) && project.bpm > 0 ? project.bpm : 100;
  const ticks = t => Math.max(0, Math.round(t * TICKS_PER_BEAT * bpm / 60));
  const tempo = Math.round(60e6 / bpm);
  const conductor = [nameEvent("Tandem"), meta(0x51, be(tempo, 3)), meta(0x58, [4, 2, 24, 8])];
  if (key) {
    const { sf, mi } = keySignature(key);
    conductor.push(meta(0x59, [sf & 255, mi]));
  }
  const tracks = [track(conductor, sectionMarks(project).map(m => [ticks(m.t), 0, meta(0x06, [...encoder.encode(m.name)])]))];
  for (const part of PARTS) {
    const notes = (project[part.key] || []).filter(n => n && finite(n.m) && finite(n.t) && finite(n.d) && n.d > 0);
    if (!notes.length) continue;
    const head = [nameEvent(part.name), ...madeHead(project, part.key)];
    const program = PROGRAMS[project[part.instrument]];
    if (program != null) head.push([0xc0 | part.channel, program]);
    const events = [];
    for (const n of notes) {
      const m = Math.min(127, Math.max(0, Math.round(n.m))), on = ticks(n.t);
      events.push([on, 1, [0x90 | part.channel, m, velocity(part.velocity, n)]], [Math.max(on + 1, ticks(n.t + n.d)), 0, [0x80 | part.channel, m, 0]]);
    }
    tracks.push(track(head, events));
  }
  const hits = (project.drums || []).filter(h => h && finite(h.t) && DRUM_NOTES[h.k] != null);
  if (hits.length) {
    const events = [];
    for (const h of hits) {
      const on = ticks(h.t), note = DRUM_NOTES[h.k];
      events.push([on, 1, [0x90 | DRUM_CHANNEL, note, velocity(90, h)]], [Math.max(on + 1, ticks(h.t + DRUM_SECONDS)), 0, [0x80 | DRUM_CHANNEL, note, 0]]);
    }
    tracks.push(track([nameEvent("Drums"), ...madeHead(project, "drums")], events));
  }
  const header = [..."MThd"].map(c => c.charCodeAt(0)).concat(be(6, 4), be(1, 2), be(tracks.length, 2), be(TICKS_PER_BEAT, 2));
  return Uint8Array.from(header.concat(...tracks));
}

// Seconds of audio the arrangement needs: every note and hit with a second of tail, the band (GEN.2)
// the voice played as an instrument (TIMBRE.1) and the sung harmony (HARM.3) unless muted, at least four, and one more second so
// the last release is not cut.
export function arrangementSeconds(project) {
  const ends = [...(project.notes || []), ...(project.harmony || []), ...(Array.isArray(project.voice2) ? project.voice2 : [])].map(n => n.t + n.d + 1)
    .concat((project.drums || []).map(h => h.t + 1))
    .concat(["band", "timbre", "voice2_sung"].flatMap(k => project[k] && !project[k].muted && Number.isFinite(project[k].seconds) ? [placedSeconds(project.placed, k, project[k].seconds)] : []))
    .concat(layerSeconds(project, { heard: true }));
  return Math.max(4, ...ends) + 1;
}

// The sample-by-sample sum of the stems, `frames` long.
export function sumStems(stems, frames) {
  const out = new Float32Array(frames);
  for (const s of stems) for (let i = 0; i < Math.min(frames, s.length); i++) out[i] += s[i];
  return out;
}

// MIX.2: every export peaks at EXPORT_PEAK_DB (dB below full scale), so a song comes out as loud as the
// last one and never clips; a quiet song is raised at most MAX_EXPORT_RAISE_DB, so a near-silent one is not
// turned into noise.
export const EXPORT_PEAK_DB = -1;
export const MAX_EXPORT_RAISE_DB = 18;
const SILENT = 1e-6;

// The largest absolute sample.
export function peakOf(samples) {
  let peak = 0;
  for (let i = 0; i < samples.length; i++) { const a = Math.abs(samples[i]); if (a > peak) peak = a; }
  return peak;
}

// The one gain for a set of signals (the mix and its stems): the loudest of them peaks at EXPORT_PEAK_DB,
// raised at most MAX_EXPORT_RAISE_DB; 1 when they are all silent.
export function exportGain(signals) {
  const peak = signals.reduce((p, s) => Math.max(p, peakOf(s)), 0);
  if (!(peak > SILENT)) return 1;
  return Math.min(10 ** (MAX_EXPORT_RAISE_DB / 20), 10 ** (EXPORT_PEAK_DB / 20) / peak);
}

const times = (samples, gain) => gain === 1 ? samples : Float32Array.from(samples, x => x * gain);

// The parts (summed into the mix) and the layer stems (`[{samples, ...}]`) levelled by one gain, so the
// stems still sum to the mix: `mix` is the levelled sum, `frames` long, and `peak` its peak after.
export function levelExport({ parts = {}, layers = [] }, frames) {
  const mix = sumStems(Object.values(parts), frames);
  const gain = exportGain([mix, ...Object.values(parts), ...layers.map(l => l.samples)]);
  const out = Object.fromEntries(Object.entries(parts).map(([k, s]) => [k, times(s, gain)]));
  return { parts: out, layers: layers.map(l => ({ ...l, samples: times(l.samples, gain) })), mix: times(mix, gain), gain, peak: peakOf(mix) * gain };
}

const db = x => (Math.round(Math.abs(x) * 10) / 10).toFixed(1).replace(/\.0$/, "");

// The export status's sentence for a levelling `gain` that left the mix peaking at `peak`; "" for silence.
export function levelLine(gain, peak) {
  if (!(peak > SILENT)) return "";
  const change = 20 * Math.log10(gain), at = 20 * Math.log10(peak);
  if (Math.abs(change) < 0.05) return " It peaks at −" + db(at) + " dB.";
  if (change < 0 && at < EXPORT_PEAK_DB - 0.05) return " Turned down " + db(change) + " dB so the loudest stem does not clip; the mix peaks at −" + db(at) + " dB.";
  if (change < 0) return " Turned down " + db(change) + " dB to peak at −" + db(at) + " dB, so it does not clip.";
  if (change > MAX_EXPORT_RAISE_DB - 0.05) return " Turned up " + db(change) + " dB, the most Tandem raises a quiet song; it peaks at −" + db(at) + " dB.";
  return " Turned up " + db(change) + " dB to peak at −" + db(at) + " dB.";
}

// A decoded AudioBuffer mixed down to mono.
export function monoOf(buffer) {
  return monoSamples(buffer);
}

const padded = (samples, frames) => {
  if (samples.length === frames) return samples;
  const out = new Float32Array(frames);
  out.set(samples);
  return out;
};

// The stems as one zip: mix.wav (the parts summed; only when there are parts), a WAV per part and
// per recorded vocal, all mono at `rate`, starting at zero and as long as the longest of them, and
// the MIDI file. `parts` and `vocals` map stem names to Float32Array samples; absent ones are left out.
// TRACK.1: `layers` lists every recorded layer as {file (layers.js layerStemFile), samples at its level};
// each is a stem of its own, and the layers the mixer lets through are in `parts` under their key, so
// mix.wav (and Export WAV) has them.
// PROV.1: `made`, when given, is made.txt (made.js madeText), saying who made each stem, and `comment` (made.js
// madeComment) goes into every WAV's ICMT chunk: a string for every WAV, or a function given the stems a WAV holds
// (mix.wav: every part in it; any other: its own, a layer by its key) that returns that WAV's, so a WAV names only
// what is heard in it (#198 review round 8: a muted separated voice is not in mix.wav, so Demucs is not named there).
export function stemsZip({ parts = {}, vocals = {}, layers = [], rate, midi, date, made = null, comment = null }) {
  const says = typeof comment === "function" ? comment : () => comment;
  const present = names => names.filter(n => parts[n] || vocals[n]);
  const partNames = [...present(PART_STEMS), ...Object.keys(parts).filter(isLayerKey)], vocalNames = present(VOCAL_STEMS);
  if (!partNames.length && !vocalNames.length && !layers.length) throw Error("Nothing to export yet: add notes or drums, or record a take.");
  const frames = Math.max(...partNames.map(n => parts[n].length), ...vocalNames.map(n => vocals[n].length), ...layers.map(l => l.samples.length));
  const files = [];
  if (partNames.length) files.push({ name: STEM_FILES.mix, data: encodeWav(sumStems(partNames.map(n => parts[n]), frames), rate, { comment: says(partNames) }) });
  for (const n of partNames) if (!isLayerKey(n)) files.push({ name: STEM_FILES[n], data: encodeWav(padded(parts[n], frames), rate, { comment: says([n]) }) });
  for (const n of vocalNames) files.push({ name: STEM_FILES[n], data: encodeWav(padded(vocals[n], frames), rate, { comment: says([n]) }) });
  for (const l of layers) files.push({ name: l.file, data: encodeWav(padded(l.samples, frames), rate, { comment: says(l.key ? [l.key] : []) }) });
  files.push({ name: STEM_FILES.midi, data: midi });
  if (made != null) files.push({ name: MADE_FILE, data: encoder.encode(made) });
  return zipFiles(files, date ? { date } : undefined);
}
