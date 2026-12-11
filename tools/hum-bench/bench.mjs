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
import { createHash } from "node:crypto";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { melodyFromModel } from "../../transcription.js";
import { estimateTempo, quantizeProject } from "../../groove.js";
import { detectKey } from "../../harmony.js";
import { partMeasures } from "../../notation.js";
import { fromBarLine } from "../../bars.js";
import { BEAT_STYLES } from "../../guide.js";
import { noteScores, noteErrors, molinaErrors, tempoVerdict, keyVerdict, writtenNotes, scoreMatch } from "./score.mjs";

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith("--") ? [...a, [v.slice(2), all[i + 1]]] : a), []));
const clipsDir = join(args.out ?? "", "clips"), modelDir = join(args.out ?? "", "model");
// --sung '{"strikeMin":0.6}' tries other contour.js sungNotes settings.
const SUNG = args.sung ? JSON.parse(args.sung) : {};
// --tuning null reads every take against concert pitch (HUM.3 off); --tuning '{"margin":0.1}' tries other
// contour.js takeTuning settings.
const TUNING = args.tuning ? JSON.parse(args.tuning) : {};
const HELD_OUT = ["csd-test", "molina-test"];

// The model output is `frames` rows each of the contour (264 wide), the note activations (88) and the onsets (88), as
// 32-bit floats, for `duration` seconds of audio. Anything else is refused by name, never scored as a bad transcription:
// a file of another length (a run cut short), a length in time that is missing, or a number of frames that is not that
// length's (the model gives 22,050 / 256 frames a second, a few fewer for a long take), and an output of another
// recording than the one now in clips/ (model.py keeps the WAV's SHA-256 as `wav`; the clip was made again).
const ROW_FLOATS = 264 + 88 + 88, FRAMES_A_SECOND = 22050 / 256;
const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
export function loadModel(name) {
  const info = JSON.parse(readFileSync(join(modelDir, name + ".json"), "utf8"));
  const raw = readFileSync(join(modelDir, name + ".f32"));
  const n = info.frames, want = n * ROW_FLOATS * 4, again = ": run the model on it again.";
  if (!Number.isInteger(n) || n < 0 || raw.byteLength !== want) throw Error(`${name}: the model output is ${raw.byteLength} bytes, not the ${Number.isInteger(n) && n >= 0 ? want : "whole number of frames'"} its ${n} frames need${again}`);
  const seconds = info.duration;
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) throw Error(`${name}: the model output has no length in time (${JSON.stringify(seconds)})${again}`);
  const expected = seconds * FRAMES_A_SECOND;
  if (n < 1 || Math.abs(n - expected) > 4 + 0.03 * expected) throw Error(`${name}: the model output has ${n} frames, and ${seconds} s of audio is about ${Math.round(expected)}${again}`);
  const wav = join(clipsDir, name + ".wav");
  if (existsSync(wav)) {
    if (typeof info.wav !== "string") throw Error(`${name}: the model output does not say which recording it is of${again}`);
    if (info.wav !== sha256(readFileSync(wav))) throw Error(`${name}: the model output is of another recording than the one in clips${again}`);
  }
  const flat = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const rows = (from, width) => Array.from({ length: n }, (_, r) => flat.subarray(from + r * width, from + (r + 1) * width));
  // `wav` names the recording only when it is a SHA-256; `output` is the model output itself, whatever it is said to be of.
  const digest = typeof info.wav === "string" && /^[0-9a-f]{64}$/.test(info.wav) ? info.wav : null;
  return { contours: rows(0, 264), frames: rows(n * 264, 88), onsets: rows(n * (264 + 88), 88), duration: seconds, seconds: info.seconds, wav: digest, output: sha256(raw) };
}

// The written melody, as the guided flow leaves it: lined up "gently" (its default), then written as Export MusicXML
// writes it (notation.js, from the song's first bar line).
function written(notes, bpm) {
  if (!notes.length) return { notes: [], symbols: 0, fussy: 0, ties: 0, bars: 0 };
  const q = quantizeProject({ bpm, notes, drums: [] }, BEAT_STYLES.gently);
  return writtenNotes(partMeasures(fromBarLine({ ...q, bpm }).project.notes, bpm));
}

// A truth with no note would score zero and count in every mean: refused by the clip's name.
export function checkTruth(name) {
  const truth = JSON.parse(readFileSync(join(clipsDir, name + ".truth.json"), "utf8"));
  const sung = truth.sung || truth.notes;
  if (!Array.isArray(sung) || !sung.length) throw Error(`${name}: the truth has no note in it; make the clips again`);
}

export function scoreClip(name) {
  const truthText = readFileSync(join(clipsDir, name + ".truth.json"));
  const truth = JSON.parse(truthText.toString("utf8"));
  const model = loadModel(name);
  const notes = melodyFromModel(model, model.duration, { sung: SUNG, tuning: TUNING });
  const sung = truth.sung || truth.notes;
  const ns = noteScores(sung, notes);
  const errors = noteErrors(sung, notes, ns.pairs);
  const bpm = estimateTempo(notes.map(n => n.t), { current: 100 });
  const key = detectKey(notes), trueKey = truth.key || detectKey(truth.notes);
  let timed = null, free = null, tempo = "unknown";
  if (truth.score && truth.bpm) {
    // The reference is the tune as written; notation.js counts its symbols.
    const refNotes = truth.score.map(n => ({ m: n.m, t: n.at * 15 / truth.bpm, d: n.length * 15 / truth.bpm }));
    const ref = writtenNotes(partMeasures(refNotes, truth.bpm));
    const atTrueBpm = written(notes, truth.bpm);
    timed = { ...scoreMatch(truth.score, atTrueBpm.notes), symbols: atTrueBpm.symbols / ref.symbols, fussy: atTrueBpm.fussy, refFussy: ref.fussy };
    tempo = tempoVerdict(truth.bpm, bpm);
    // At double or half speed the same notes are written with other values and scored as written.
    const atEstimatedBpm = bpm ? written(notes, bpm) : null;
    free = atEstimatedBpm ? { ...scoreMatch(truth.score, atEstimatedBpm.notes), symbols: atEstimatedBpm.symbols / ref.symbols } : { on: 0, len: 0, shifted: 0, phase: -1, symbols: 0 };
  }
  return {
    // What was scored: the truth file and the recording the model heard. A saved run is compared only like with like.
    name, set: truth.set, inputs: { truth: sha256(truthText), wav: model.wav, model: model.output }, truthNotes: sung.length, notes: notes.length,
    con: ns.con.f, conp: ns.conp.f, conpoff: ns.conpoff.f, conpP: ns.conp.p, conpR: ns.conp.r, errors, molinaErrors: molinaErrors(sung, notes),
    tempo, bpm, trueBpm: truth.bpm, key: trueKey ? keyVerdict(trueKey, key) : "none", keyKnown: !!truth.key,
    timed, free,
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
  const tempo = rows.filter(r => r.tempo != null && r.tempo !== "unknown");
  const timed = rows.flatMap(r => r.timed == null ? [] : [r.timed]);
  const free = rows.flatMap(r => r.free == null ? [] : [r.free]);
  return {
    clips: rows.length, con: mean(rows.map(r => r.con)), conp: mean(rows.map(r => r.conp)), conpoff: mean(rows.map(r => r.conpoff)),
    precision: mean(rows.map(r => r.conpP)), recall: mean(rows.map(r => r.conpR)), errors,
    tempoRight: share(tempo, r => r.tempo === "right"), tempoOctave: share(tempo, r => r.tempo === "double" || r.tempo === "half"),
    keyRight: share(rows, r => r.key === "right"), keyClose: share(rows, r => ["relative", "fifth", "parallel"].includes(r.key)),
    timedOn: mean(timed.map(r => r.on)), timedLen: mean(timed.map(r => r.len)), timedPhase: share(timed, r => r.phase !== 0),
    timedSymbols: mean(timed.map(r => r.symbols)),
    freeOn: mean(free.map(r => r.on)), freeShifted: mean(free.map(r => r.shifted)), freePhase: share(free, r => r.phase !== 0),
  };
}

function summarizeMolinaErrors(rows) {
  const truthNotes = rows.reduce((sum, r) => sum + r.truthNotes, 0), totals = {};
  for (const r of rows) {
    for (const [kind, rate] of Object.entries(r.molinaErrors)) {
      const count = Math.round(rate * r.truthNotes / 100);
      totals[kind] = (totals[kind] || 0) + count;
    }
  }
  return Object.fromEntries(Object.entries(totals).map(([kind, count]) => [kind, +(100 * count / truthNotes).toFixed(1)]));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (!args.out) throw Error("--out <folder> is needed");
  // --sets matches the truth file's set prefix. Held-out sets require their exact name.
  const sets = ("sets" in args ? args.sets || "" : "hum-,csd-dev").split(",").map(s => s.trim()).filter(Boolean);
  // --sets that names no set (",", "") would score nothing and could save an empty result: refused (#204 review round 5).
  if (!sets.length) { console.error(`--sets names no set: name one or more, such as --sets hum-,csd-dev.`); process.exit(1); }
  const setOf = n => JSON.parse(readFileSync(join(clipsDir, n + ".truth.json"), "utf8")).set;
  const asked = set => (HELD_OUT.includes(set) ? sets.includes(set) : sets.some(s => set.startsWith(s)));
  const chosen = readdirSync(clipsDir).filter(f => f.endsWith(".truth.json")).map(f => f.slice(0, -11))
    .filter(n => asked(setOf(n)) && (!args.clip || n === args.clip)).sort();
  // A clip the model has not been run on would change which takes a result is about: refused unless --partial.
  const ready = n => existsSync(join(modelDir, n + ".json")) && existsSync(join(modelDir, n + ".f32"));
  const missing = chosen.filter(n => !ready(n));
  if (missing.length && !("partial" in args)) {
    console.error(`${missing.length} of ${chosen.length} chosen clips have no model output (${missing.slice(0, 5).join(", ")}${missing.length > 5 ? ", ..." : ""}): run the model on them, or pass --partial to score the rest.`);
    process.exit(1);
  }
  const names = chosen.filter(ready);
  const rows = [], broken = [];
  for (const n of names) { try { checkTruth(n); loadModel(n); } catch (e) { broken.push(e.message); } }
  if (broken.length) { console.error(broken.join("\n")); process.exit(1); }
  for (const n of names) rows.push(scoreClip(n));
  // A saved result is about every set named in --sets: a run where one of them scored nothing (an import may have left
  // every take of a set out) never replaces it, even when the other sets scored. The default sets need only score at all.
  const matches = (s, set) => (HELD_OUT.includes(set) ? set === s : set.startsWith(s));
  const unscored = args.clip || !args.sets ? (rows.length ? [] : sets) : sets.filter(s => !rows.some(r => matches(s, r.set)));
  if (args.save && unscored.length) {
    console.error(`no clip in ${unscored.join(", ")}${args.clip ? ` named ${args.clip}` : ""} was scored: "${args.save}" is not saved, and a result saved under that name stays.`);
    process.exit(1);
  }
  if (args.clip) { console.log(JSON.stringify(rows, null, 1)); process.exit(0); }
  const bySet = new Map();
  for (const r of rows) bySet.set(r.set, [...(bySet.get(r.set) || []), r]);
  for (const prefix of ["hum-", "csd-", "molina-"]) {
    const group = rows.filter(r => r.set.startsWith(prefix));
    if (group.length) bySet.set(prefix + "*", group);
  }
  const table = [...bySet].map(([set, group]) => [set, summarize(group)]);
  const molinaTable = [...bySet].map(([set, group]) => [set, summarizeMolinaErrors(group)]);
  // A change is only printed for a set whose clips are the same ones as in the saved run, with the same truth, the same
  // recording (a clip made again under its id) and the same model output: anything else is another measurement, not a
  // change in the code. A clip whose recording is not known (a model output that does not name it, read with no WAV
  // beside it), and a run saved before all three were kept, is never the same.
  const saved = args.against ? JSON.parse(readFileSync(join(args.out, "results", args.against + ".json"), "utf8")) : null;
  const known = r => ["truth", "wav", "model"].every(k => typeof r.inputs?.[k] === "string" && /^[0-9a-f]{64}$/.test(r.inputs[k]));
  const inSet = (set, rs) => {
    const of = rs.filter(r => (set.endsWith("*") ? r.set.startsWith(set.slice(0, -1)) : r.set === set));
    return of.every(known) ? of.map(r => [r.name, r.inputs.truth, r.inputs.wav, r.inputs.model].join(" ")).sort().join("\n") : null;
  };
  const sameClips = set => { const was = saved ? inSet(set, saved.rows || []) : null; return was !== null && was === inSet(set, rows); };
  const before = saved ? Object.fromEntries(Object.entries(saved.summary).filter(([set]) => sameClips(set))) : null;
  const differ = saved ? table.map(([set]) => set).filter(set => !sameClips(set)) : [];
  const cell = (set, key, v) => {
    const was = before?.[set]?.[key];
    return pct(v) + (!Number.isFinite(v) || was == null || Math.abs(was - v) < 5e-4 ? "       " : ` (${(v - was >= 0 ? "+" : "") + (100 * (v - was)).toFixed(1)})`.padEnd(7));
  };
  console.log("set               clips |  COn   COnP  COnPOff   P     R   | tempo ok  x2,/2 | key ok close | timed: on   len  barsoff sym | free: on  shifted barsoff");
  for (const [set, s] of table) {
    console.log(set.padEnd(18) + String(s.clips).padStart(4) + " | " + ["con", "conp", "conpoff", "precision", "recall"].map(k => cell(set, k, s[k])).join(" ") + " | "
      + cell(set, "tempoRight", s.tempoRight) + cell(set, "tempoOctave", s.tempoOctave) + " | " + cell(set, "keyRight", s.keyRight) + cell(set, "keyClose", s.keyClose) + " | "
      + cell(set, "timedOn", s.timedOn) + cell(set, "timedLen", s.timedLen) + cell(set, "timedPhase", s.timedPhase) + (Number.isFinite(s.timedSymbols) ? s.timedSymbols.toFixed(2).padStart(5) : pct(s.timedSymbols)) + " | "
      + cell(set, "freeOn", s.freeOn) + cell(set, "freeShifted", s.freeShifted) + cell(set, "freePhase", s.freePhase));
  }
  if (differ.length) console.log(`\nno change is shown for ${differ.join(", ")}: not the same clips, recordings, model output and truth as in "${args.against}".`);
  console.log("\nerrors per 100 true notes:");
  for (const [set, s] of table) console.log(set.padEnd(18) + Object.entries(s.errors).map(([k, v]) => `${k} ${v}`).join("  "));
  console.log("\nMolina errors per 100 true notes:");
  for (const [set, errors] of molinaTable) console.log(set.padEnd(18) + Object.entries(errors).map(([k, v]) => `${k} ${v}`).join("  "));
  if (args.save) {
    mkdirSync(join(args.out, "results"), { recursive: true });
    writeFileSync(join(args.out, "results", args.save + ".json"), JSON.stringify({ summary: Object.fromEntries(table), molinaErrors: Object.fromEntries(molinaTable), rows: rows.map(({ transcribed, ...r }) => r) }, null, 1));
  }
}
