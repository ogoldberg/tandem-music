// HUM.0: score the hum-to-score pipeline on the benchmark clips.
//   node tools/hum-bench/bench.mjs --out <folder> [--sets hum-,csd-dev] [--save name] [--against name] [--clip id] [--partial]
// Reads <out>/clips/<clip>.truth.json and <out>/model/<clip>.f32 (model.py), runs the shipped code
// (transcription.js melodyFromModel, groove.js, harmony.js, notation.js) and prints, per set of clips:
//   notes   COn / COnP / COnPOff F (mir_eval's note measures) and the errors by kind per 100 true notes
//   tempo   found without a count-in (the project at 100 bpm, as a new song is): right / double / half / wrong
//   key     against the tune's key (hums); for sung takes, whether it is the key the true notes give
//   score   the written melody against the true notes written the same way: F of notes with the right start
//           and pitch on the sixteenth grid ("timed": the take's own tempo, as after a count-in; "free": the
//           tempo found), how often the bar lines are in the wrong place, and symbols written per true symbol
// --save keeps the results in <out>/results/<name>.json; --against prints the change from a saved run.
import { readFileSync, writeFileSync, readdirSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { melodyFromModel } from "../../transcription.js";
import { estimateTempo, quantizeProject } from "../../groove.js";
import { detectKey } from "../../harmony.js";
import { partMeasures } from "../../notation.js";
import { fromBarLine } from "../../bars.js";
import { BEAT_STYLES } from "../../guide.js";
import { noteScores, noteErrors, tempoVerdict, keyVerdict, writtenNotes, scoreMatch } from "./score.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]]] : a), []));
if (!args.out) throw Error("--out <folder> is needed");
const clipsDir = join(args.out, "clips"), modelDir = join(args.out, "model");
// Without --sets the synthetic and development sets are scored: the held-out takes (csd-test) only when named.
const sets = (args.sets || "hum-,csd-dev").split(",").filter(Boolean);
// --sung '{"strikeMin":0.6}' tries other contour.js sungNotes settings.
const SUNG = args.sung ? JSON.parse(args.sung) : {};

export function loadModel(name) {
  const info = JSON.parse(readFileSync(join(modelDir, name + ".json"), "utf8"));
  const raw = readFileSync(join(modelDir, name + ".f32"));
  const flat = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4), n = info.frames;
  const rows = (from, width) => Array.from({ length: n }, (_, r) => flat.subarray(from + r * width, from + (r + 1) * width));
  return { contours: rows(0, 264), frames: rows(n * 264, 88), onsets: rows(n * (264 + 88), 88), duration: info.duration, seconds: info.seconds };
}

// The written melody, as the guided flow leaves it: lined up "gently" (its default), then written as Export MusicXML
// writes it (notation.js, from the song's first bar line).
function written(notes, bpm) {
  if (!notes.length) return { notes: [], symbols: 0, fussy: 0, ties: 0, bars: 0 };
  const q = quantizeProject({ bpm, notes, drums: [] }, BEAT_STYLES.gently);
  return writtenNotes(partMeasures(fromBarLine({ ...q, bpm }).project.notes, bpm));
}

export function scoreClip(name) {
  const truth = JSON.parse(readFileSync(join(clipsDir, name + ".truth.json"), "utf8"));
  const model = loadModel(name);
  const notes = melodyFromModel(model, model.duration, { sung: SUNG });
  const sung = truth.sung || truth.notes;
  const ns = noteScores(sung, notes);
  const errors = noteErrors(sung, notes, ns.pairs);
  const bpm = estimateTempo(notes.map(n => n.t), { current: 100 });
  const key = detectKey(notes), trueKey = truth.key || detectKey(truth.notes);
  // The reference score is the tune as written (truth.score); what counts as a symbol is read from notation.js.
  const ref = { notes: truth.score, ...(({ symbols, fussy }) => ({ symbols, fussy }))(writtenNotes(partMeasures(truth.score.map(n => ({ m: n.m, t: n.at * 15 / truth.bpm, d: n.length * 15 / truth.bpm })), truth.bpm))) };
  const timed = written(notes, truth.bpm), free = bpm ? written(notes, bpm) : null;
  const tv = tempoVerdict(truth.bpm, bpm);
  // At double or half speed the same notes are written with other values: a different score, scored as it is.
  return {
    name, set: truth.set, truthNotes: sung.length, notes: notes.length,
    con: ns.con.f, conp: ns.conp.f, conpoff: ns.conpoff.f, conpP: ns.conp.p, conpR: ns.conp.r, errors,
    tempo: tv, bpm, trueBpm: truth.bpm, key: trueKey ? keyVerdict(trueKey, key) : "none", keyKnown: !!truth.key,
    timed: { ...scoreMatch(ref.notes, timed.notes), symbols: timed.symbols / ref.symbols, fussy: timed.fussy, refFussy: ref.fussy },
    free: free ? { ...scoreMatch(ref.notes, free.notes), symbols: free.symbols / ref.symbols } : { on: 0, len: 0, shifted: 0, phase: -1, symbols: 0 },
    transcribed: notes,
  };
}

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : NaN);
const pct = x => (Number.isFinite(x) ? (100 * x).toFixed(1) : "  -  ").padStart(5);
const share = (rows, test) => rows.filter(test).length / rows.length;

export function summarize(rows) {
  const truths = rows.reduce((s, r) => s + r.truthNotes, 0), errors = {};
  for (const r of rows) for (const [k, v] of Object.entries(r.errors)) errors[k] = (errors[k] || 0) + v;
  for (const k of Object.keys(errors)) errors[k] = +(100 * errors[k] / truths).toFixed(1);
  return {
    clips: rows.length, con: mean(rows.map(r => r.con)), conp: mean(rows.map(r => r.conp)), conpoff: mean(rows.map(r => r.conpoff)),
    precision: mean(rows.map(r => r.conpP)), recall: mean(rows.map(r => r.conpR)), errors,
    tempoRight: share(rows, r => r.tempo === "right"), tempoOctave: share(rows, r => r.tempo === "double" || r.tempo === "half"),
    keyRight: share(rows, r => r.key === "right"), keyClose: share(rows, r => ["relative", "fifth", "parallel"].includes(r.key)),
    timedOn: mean(rows.map(r => r.timed.on)), timedLen: mean(rows.map(r => r.timed.len)), timedPhase: share(rows, r => r.timed.phase !== 0),
    timedSymbols: mean(rows.map(r => r.timed.symbols)),
    freeOn: mean(rows.map(r => r.free.on)), freeShifted: mean(rows.map(r => r.free.shifted)), freePhase: share(rows, r => r.free.phase !== 0),
  };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  // --sets names sets by the start of the truth file's `set` (hum-, csd-dev, csd-test), never by a clip's name:
  // the held-out takes are only read when csd-test is asked for.
  const setOf = n => JSON.parse(readFileSync(join(clipsDir, n + ".truth.json"), "utf8")).set;
  const chosen = readdirSync(clipsDir).filter(f => f.endsWith(".truth.json")).map(f => f.slice(0, -11))
    .filter(n => sets.some(s => setOf(n).startsWith(s)) && (!args.clip || n === args.clip)).sort();
  // A clip the model has not been run on would change which takes a result is about: refused unless --partial.
  const ready = n => existsSync(join(modelDir, n + ".json")) && existsSync(join(modelDir, n + ".f32"));
  const missing = chosen.filter(n => !ready(n));
  if (missing.length && !("partial" in args)) {
    console.error(`${missing.length} of ${chosen.length} chosen clips have no model output (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}): run the model on them, or pass --partial to score the rest.`);
    process.exit(1);
  }
  const names = chosen.filter(ready);
  const rows = names.map(scoreClip);
  if (args.clip) { console.log(JSON.stringify(rows, null, 1)); process.exit(0); }
  const bySet = new Map();
  for (const r of rows) bySet.set(r.set, [...(bySet.get(r.set) || []), r]);
  const groups = [...bySet.entries()].map(([set, rs]) => [set, summarize(rs)]);
  const all = prefix => { const rs = rows.filter(r => r.set.startsWith(prefix)); return rs.length ? [[prefix + "*", summarize(rs)]] : []; };
  const table = [...groups, ...all("hum-"), ...all("csd-")];
  const before = args.against ? JSON.parse(readFileSync(join(args.out, "results", args.against + ".json"), "utf8")).summary : null;
  const cell = (set, key, v) => {
    const was = before?.[set]?.[key];
    return pct(v) + (was == null || Math.abs(was - v) < 5e-4 ? "       " : ` (${(v - was >= 0 ? "+" : "") + (100 * (v - was)).toFixed(1)})`.padEnd(7));
  };
  console.log("set               clips |  COn   COnP  COnPOff   P     R   | tempo ok  x2,/2 | key ok close | timed: on   len  barsoff sym | free: on  shifted barsoff");
  for (const [set, s] of table) {
    console.log(set.padEnd(18) + String(s.clips).padStart(4) + " | " + ["con", "conp", "conpoff", "precision", "recall"].map(k => cell(set, k, s[k])).join(" ") + " | "
      + cell(set, "tempoRight", s.tempoRight) + cell(set, "tempoOctave", s.tempoOctave) + " | " + cell(set, "keyRight", s.keyRight) + cell(set, "keyClose", s.keyClose) + " | "
      + cell(set, "timedOn", s.timedOn) + cell(set, "timedLen", s.timedLen) + cell(set, "timedPhase", s.timedPhase) + s.timedSymbols.toFixed(2).padStart(5) + " | "
      + cell(set, "freeOn", s.freeOn) + cell(set, "freeShifted", s.freeShifted) + cell(set, "freePhase", s.freePhase));
  }
  console.log("\nerrors per 100 true notes:");
  for (const [set, s] of table) console.log(set.padEnd(18) + Object.entries(s.errors).map(([k, v]) => `${k} ${v}`).join("  "));
  if (args.save) {
    mkdirSync(join(args.out, "results"), { recursive: true });
    writeFileSync(join(args.out, "results", args.save + ".json"), JSON.stringify({ summary: Object.fromEntries(table), rows: rows.map(({ transcribed, ...r }) => r) }, null, 1));
  }
}
