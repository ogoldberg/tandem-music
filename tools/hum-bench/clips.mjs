// HUM.0 benchmark clips: hummed and sung takes whose notes are known.
//   node tools/hum-bench/clips.mjs --out <folder> [--csd <CSD/english>] [--seconds 30] [--molina <ATIC_DataBase_Singing>]
// Writes <out>/clips/<name>.wav (mono 16-bit) and <name>.truth.json:
//   {notes: [{m, t, d}] as sung, score: [{m, at, length}] as written (sixteenths from the first bar line), bpm, origin,
//    key: {tonic, mode} | null, set, timed, about}
// Synthetic hums: the six public-domain tunes of tests/fixtures/tunes.mjs, each hummed in several ways a real
// person does (see VARIANTS). Real singing: the English half of the Children's Song Dataset (CC BY-NC-SA 4.0,
// research only, never in the repository), the first `seconds` of each 4/4 take, cut in a silence.
import { copyFileSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { TUNES } from "../../tests/fixtures/tunes.mjs";

const RATE = 44100;

export function molinaSet(name) {
  return /^(child[1-9]|amale[1-8]|afemale[1-7])$/.test(name) ? "molina-dev" : "molina-test";
}

export function molinaTruth(name, text, seconds = null) {
  const ms = x => Math.round(x * 1000) / 1000;
  const sung = [], notes = [];
  for (const line of text.split(/\r?\n/)) {
    const columns = line.trim().split(/\s+/);
    if (columns.length !== 3) continue;
    const [onset, offset, m] = columns.map(Number), duration = offset - onset;
    if (!Number.isFinite(onset) || !Number.isFinite(m) || !Number.isFinite(duration) || duration <= 0) continue;
    // The notes as sung are scored, so they keep the annotation exactly; the key notes are rounded.
    sung.push({ m, t: onset, d: duration });
    notes.push({ m: Math.round(m), t: ms(onset), d: ms(duration) });
  }
  const singer = name.startsWith("child") ? "a child singing (Molina et al. 2014)" : "an adult singing (Molina et al. 2014; audio from MTG-QBH)";
  return {
    sung, notes, score: null, bpm: null, origin: null, key: null, timed: false,
    seconds: seconds === null ? null : ms(seconds), set: molinaSet(name), about: `${name}, ${singer}`,
  };
}

// A small deterministic random source (mulberry32), so the clips are the same on every run.
function random(seed) {
  let a = seed >>> 0;
  const next = () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gauss = () => Math.sqrt(-2 * Math.log(Math.max(1e-12, next()))) * Math.cos(2 * Math.PI * next());
  return { next, gauss };
}

export function wavBytes(samples, rate) {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write("RIFF", 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write("WAVEfmt ", 8); b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22); b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28);
  b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write("data", 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}

// PCM WAV (16-bit, any channel count) as mono floats.
export function readWav(path) {
  const b = readFileSync(path);
  let at = 12, fmt = null, data = null;
  while (at + 8 <= b.length) {
    const id = b.toString("latin1", at, at + 4), size = b.readUInt32LE(at + 4);
    if (id === "fmt ") fmt = { format: b.readUInt16LE(at + 8), channels: b.readUInt16LE(at + 10), rate: b.readUInt32LE(at + 12), bits: b.readUInt16LE(at + 22) };
    if (id === "data") { data = b.subarray(at + 8, at + 8 + size); break; }
    at += 8 + size + (size % 2);
  }
  if (!fmt || !data || fmt.format !== 1 || fmt.bits !== 16) throw Error(path + ": not 16-bit PCM");
  const n = Math.floor(data.length / 2 / fmt.channels), x = new Float32Array(n);
  for (let i = 0; i < n; i++) { let s = 0; for (let c = 0; c < fmt.channels; c++) s += data.readInt16LE((i * fmt.channels + c) * 2); x[i] = s / fmt.channels / 32768; }
  return { samples: x, rate: fmt.rate };
}

// The notes of a standard MIDI file as [{m, at, length}] in sixteenths (to the nearest), every track together.
export function midiScore(path) {
  const b = readFileSync(path);
  if (b.toString("latin1", 0, 4) !== "MThd") throw Error(path + ": not a MIDI file");
  const division = b.readUInt16BE(12);
  if (division & 0x8000) throw Error(path + ": SMPTE time is not read");
  const notes = [], six = ticks => Math.round((ticks / division) * 4);
  let at = 14;
  while (at + 8 <= b.length) {
    const size = b.readUInt32BE(at + 4), end = at + 8 + size;
    if (b.toString("latin1", at, at + 4) === "MTrk") {
      let i = at + 8, tick = 0, status = 0;
      const open = new Map();
      const vlq = () => { let v = 0, c; do { c = b[i++]; v = (v << 7) | (c & 0x7f); } while (c & 0x80); return v; };
      while (i < end) {
        tick += vlq();
        if (b[i] & 0x80) status = b[i++];
        if (status === 0xff) { i++; const size = vlq(); i += size; continue; }
        if (status === 0xf0 || status === 0xf7) { const size = vlq(); i += size; continue; }
        const kind = status & 0xf0, d1 = b[i++], d2 = kind === 0xc0 || kind === 0xd0 ? 0 : b[i++];
        if (kind === 0x90 && d2 > 0) open.set(d1, tick);
        else if ((kind === 0x80 || kind === 0x90) && open.has(d1)) { notes.push({ m: d1, at: six(open.get(d1)), length: Math.max(1, six(tick) - six(open.get(d1))) }); open.delete(d1); }
      }
    }
    at = end;
  }
  return notes.sort((x, y) => x.at - y.at || x.m - y.m);
}

// How a tune is hummed. `shift` moves it in semitones (the fixtures sit around C3, a low hum); `cents` is the
// whole take's distance from concert pitch and `drift` how far it sinks by the end; `scoop` is a slide up into
// each note (semitones, over scoopTime s); `legato` joins notes with slides and no breath; `jitter` is the
// standard deviation of each onset's timing in seconds; `lead` is the silence before the first bar; `bpm` the
// speed it is hummed at; `noise` the room's level; `breathy` adds breath noise to the voice itself.
const BASE = { shift: 0, bpm: 100, cents: 0, drift: 0, vibrato: 25, scoop: 0, scoopTime: 0.08, legato: false, jitter: 0, lead: 0, noise: 0.03, breathy: 0, hold: 0.9, timed: true };
export const VARIANTS = {
  plain: {},
  high: { shift: 12 },
  flat: { cents: -40 },
  sinking: { drift: -70 },
  scoops: { scoop: 1.6, vibrato: 40 },
  legato: { legato: true, hold: 1 },
  loose: { jitter: 0.035, hold: 0.8 },
  free: { bpm: 87, lead: 0.83, jitter: 0.025, timed: false },
  quick: { bpm: 132, lead: 0.4, timed: false, hold: 0.85 },
  noisy: { noise: 0.12, breathy: 0.25 },
  everything: { shift: 5, cents: 30, drift: -40, scoop: 1.2, vibrato: 35, jitter: 0.03, bpm: 93, lead: 1.1, noise: 0.08, breathy: 0.15, hold: 0.85, timed: false },
};

function hum(name, variantName, seed) {
  const v = { ...BASE, ...VARIANTS[variantName] }, rng = random(seed), beat = 60 / v.bpm, tune = TUNES[name];
  // The notes as hummed (performance times) and as written (truth: the score's own times at the hummed speed).
  const score = [], sung = [];
  tune.bars.forEach((bar, b) => {
    let at = b * 4;
    for (const [m, len] of bar) {
      if (m !== null) {
        const t = v.lead + at * beat, d = len * beat;
        score.push({ m: m + v.shift, t, d });
        sung.push({ m: m + v.shift, t: Math.max(0, t + rng.gauss() * v.jitter), d: d * v.hold });
      }
      at += len;
    }
  });
  for (let i = 0; i + 1 < sung.length; i++) {
    if (v.legato && score[i + 1].t - (score[i].t + score[i].d) < 1e-6) sung[i].d = sung[i + 1].t - sung[i].t;
    sung[i].d = Math.max(0.06, Math.min(sung[i].d, sung[i + 1].t - sung[i].t - (v.legato ? 0 : 0.03)));
  }
  const seconds = sung.at(-1).t + sung.at(-1).d + 0.6, n = Math.round(seconds * RATE), x = new Float32Array(n);
  let phase = 0, k = 0, brown = 0;
  const vibRate = 5.3, wobble = 0.7;
  for (let i = 0; i < n; i++) {
    const t = i / RATE;
    while (k + 1 < sung.length && t >= sung[k + 1].t) k++;
    const note = sung[k], u = t - note.t, on = u >= 0 && u < note.d;
    let voice = 0;
    if (on) {
      let midi = note.m;
      const prev = sung[k - 1], joined = v.legato && prev && Math.abs(prev.t + prev.d - note.t) < 1e-3;
      if (joined && u < 0.09) midi = prev.m + (note.m - prev.m) * (u / 0.09);
      else if (v.scoop && u < v.scoopTime) midi = note.m - v.scoop * (1 - u / v.scoopTime) ** 2;
      const cents = v.cents + v.drift * (t / seconds) + v.vibrato * Math.min(1, u / 0.25) * Math.sin(2 * Math.PI * vibRate * t) + 8 * Math.sin(2 * Math.PI * wobble * t);
      const hz = 440 * 2 ** ((midi - 69 + cents / 100) / 12);
      phase += 2 * Math.PI * hz / RATE;
      const edge = joined ? Math.min(1, (note.d - u) / 0.05) : Math.min(1, u / 0.04, (note.d - u) / 0.06);
      const env = Math.max(0, edge) * (0.85 + 0.15 * Math.sin(2 * Math.PI * 3.1 * t));
      // A closed-mouth hum: a strong fundamental, harmonics falling about 9 dB an octave.
      voice = env * (0.5 * Math.sin(phase) + 0.2 * Math.sin(2 * phase) + 0.09 * Math.sin(3 * phase) + 0.04 * Math.sin(4 * phase) + 0.02 * Math.sin(5 * phase));
      voice += env * v.breathy * (rng.next() - 0.5) * 0.4;
    }
    const white = rng.next() - 0.5;
    brown = 0.995 * brown + 0.2 * white;
    x[i] = 0.55 * voice + v.noise * (brown + 0.5 * white);
  }
  const round = z => Math.round(z * 1000) / 1000;
  const written = [];
  tune.bars.forEach((bar, b) => { let at = b * 16; for (const [m, len] of bar) { if (m !== null) written.push({ m: m + v.shift, at, length: len * 4 }); at += len * 4; } });
  const truth = {
    notes: score.map(s => ({ m: s.m, t: round(s.t), d: round(s.d) })), sung: sung.map(s => ({ m: s.m, t: round(s.t), d: round(s.d) })),
    score: written, bpm: v.bpm, origin: round(v.lead % (4 * beat)), key: { tonic: (tune.key.tonic + v.shift) % 12, mode: tune.key.mode },
    set: "hum-" + variantName, timed: v.timed, seconds: round(seconds), about: `${name} hummed (${variantName})`,
  };
  return { x, truth };
}

// A take left out now loses the clip an earlier import wrote for it, so a reused output folder never scores it.
function leaveOut(out, id) {
  for (const file of [id + ".wav", id + ".truth.json"]) rmSync(join(out, file), { force: true });
}

// A take no longer in the source (a partial download, or another folder) loses the clip an earlier import wrote for it too.
function leaveOutGone(out, prefix, ids) {
  const keep = new Set(ids);
  for (const file of readdirSync(out)) {
    const id = file.endsWith(".truth.json") ? file.slice(0, -11) : file.endsWith(".wav") ? file.slice(0, -4) : null;
    if (id && id.startsWith(prefix) && !keep.has(id)) rmSync(join(out, file), { force: true });
  }
}

function writeCsdClips(folder, out, limit) {
  const meta = JSON.parse(readFileSync(join(folder, "metadata.json"), "utf8"));
  let kept = 0, skipped = 0;
  leaveOutGone(out, "csd-", Object.keys(meta).map(id => `csd-${id}`));
  for (const [id, info] of Object.entries(meta)) {
    if (info.time_signature !== "4/4") { leaveOut(out, `csd-${id}`); skipped++; continue; }
    const rows = readFileSync(join(folder, "csv", id + ".csv"), "utf8").trim().split("\n").slice(1).map(l => l.split(","));
    const all = rows.map(r => ({ m: Number(r[2]), t: Number(r[0]), d: Number(r[1]) - Number(r[0]) })).filter(n => Number.isFinite(n.m) && n.d > 0);
    // Cut in the last silence of at least 150 ms before the limit, so no note is cut.
    let cut = null;
    for (let i = 0; i + 1 < all.length; i++) {
      const end = all[i].t + all[i].d, gap = all[i + 1].t - end;
      if (end > limit) break;
      if (gap >= 0.15) cut = end + Math.min(0.3, gap / 2);
    }
    if (cut === null) { leaveOut(out, `csd-${id}`); skipped++; continue; }
    const notes = all.filter(n => n.t + n.d <= cut);
    // The score: the dataset's MIDI file, whose notes are the csv's in order; a take whose two do not agree is left out.
    const midi = midiScore(join(folder, "mid", id + ".mid"));
    if (midi.length !== all.length || midi.some((n, i) => n.m !== all[i].m)) { leaveOut(out, `csd-${id}`); skipped++; continue; }
    const { samples, rate } = readWav(join(folder, "wav", id + ".wav"));
    const x = samples.subarray(0, Math.round(cut * rate));
    writeFileSync(join(out, `csd-${id}.wav`), wavBytes(x, rate));
    // The dataset gives no key. Dev and test: songs 1-20 are the development set, the rest are held out.
    const song = Number(id.slice(2, 5));
    writeFileSync(join(out, `csd-${id}.truth.json`), JSON.stringify({
      notes: notes.map(n => ({ m: n.m, t: Math.round(n.t * 1000) / 1000, d: Math.round(n.d * 1000) / 1000 })),
      score: midi.slice(0, notes.length), bpm: info.tempo, origin: 0, key: null, set: song <= 20 ? "csd-dev" : "csd-test", timed: true,
      seconds: Math.round(cut * 1000) / 1000, about: `${info.songname} (${id}), sung with words`,
    }));
    kept++;
  }
  console.log(`${kept} sung takes from the Children's Song Dataset (${skipped} left out: not 4/4, or no silence to cut in)`);
}

function writeMolinaClips(folder, out) {
  const audio = join(folder, "Audios"), annotations = join(folder, "Groundtruth_And_SotaTranscriptions");
  let kept = 0, skipped = 0;
  const files = readdirSync(audio).filter(file => file.endsWith(".wav")).sort();
  leaveOutGone(out, "molina-", files.map(file => `molina-${file.slice(0, -4)}`));
  for (const file of files) {
    const name = file.slice(0, -4), id = `molina-${name}`;
    const annotation = join(annotations, name + ".GroundTruth.txt");
    if (!existsSync(annotation)) { leaveOut(out, id); skipped++; continue; }
    const wav = join(audio, file);
    const { samples, rate } = readWav(wav);
    const truth = molinaTruth(name, readFileSync(annotation, "utf8"), samples.length / rate);
    // A take whose annotation has no note in it is left out, by its name: its zero scores would count in the mean.
    if (!truth.sung.length) { console.error(`${name}: ${annotation} has no note in it, left out`); leaveOut(out, id); skipped++; continue; }
    copyFileSync(wav, join(out, id + ".wav"));
    writeFileSync(join(out, id + ".truth.json"), JSON.stringify(truth));
    kept++;
  }
  console.log(`${kept} sung takes from Molina et al. (${skipped} left out: no ground truth, or none with a note)`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]]] : a), []));
  if (!args.out) throw Error("--out <folder> is needed");
  const out = join(args.out, "clips");
  mkdirSync(out, { recursive: true });

  let count = 0;
  Object.keys(TUNES).forEach((name, ti) => Object.keys(VARIANTS).forEach((variant, vi) => {
    const { x, truth } = hum(name, variant, 1000 + ti * 100 + vi);
    const id = `hum-${variant}-${name}`;
    writeFileSync(join(out, id + ".wav"), wavBytes(x, RATE));
    writeFileSync(join(out, id + ".truth.json"), JSON.stringify(truth));
    count++;
  }));
  console.log(`${count} synthetic hums`);

  if (args.csd) writeCsdClips(args.csd, out, Number(args.seconds || 30));
  if (args.molina) writeMolinaClips(args.molina, out);
}
