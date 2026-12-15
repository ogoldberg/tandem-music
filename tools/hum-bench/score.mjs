// HUM.0: the benchmark's measures. Pure, tested by tests/humbench.test.mjs.
// Note measures follow mir_eval.transcription's definitions (Raffel et al. 2014; the MIREX note tracking task):
// a transcribed note matches a true note when its onset is within 50 ms (COn), and its pitch within half a
// semitone (COnP), and its offset within the larger of 50 ms and 20% of the true note's length (COnPOff). Each
// true note is matched to at most one transcribed note and the other way round, in the largest matching there is.

export const ONSET_TOLERANCE = 0.05, OFFSET_RATIO = 0.2, OFFSET_MIN = 0.05, PITCH_TOLERANCE = 0.5;

// The largest matching of a bipartite graph given as, for each left node, the right nodes it may take (Kuhn).
export function matching(edges, rights) {
  const owner = new Array(rights).fill(-1);
  const tryLeft = (l, seen) => {
    for (const r of edges[l]) {
      if (seen[r]) continue;
      seen[r] = true;
      if (owner[r] < 0 || tryLeft(owner[r], seen)) { owner[r] = l; return true; }
    }
    return false;
  };
  let size = 0;
  for (let l = 0; l < edges.length; l++) if (tryLeft(l, new Array(rights).fill(false))) size++;
  const pairs = [];
  owner.forEach((l, r) => { if (l >= 0) pairs.push([l, r]); });
  return { size, pairs };
}

const prf = (hits, truths, guesses) => {
  const p = guesses ? hits / guesses : 0, r = truths ? hits / truths : 0;
  return { p, r, f: p + r ? (2 * p * r) / (p + r) : 0 };
};

const onsetOk = (a, b) => Math.abs(a.t - b.t) <= ONSET_TOLERANCE + 1e-9;
const pitchOk = (a, b) => Math.abs(a.m - b.m) <= PITCH_TOLERANCE;
const offsetOk = (truth, guess) => Math.abs(truth.t + truth.d - guess.t - guess.d) <= Math.max(OFFSET_MIN, OFFSET_RATIO * truth.d) + 1e-9;
const fullMatch = (a, b) => onsetOk(a, b) && pitchOk(a, b) && offsetOk(a, b);
const matchNotes = (truth, guess, ok) => matching(truth.map(a => guess.flatMap((b, j) => (ok(a, b) ? [j] : []))), guess.length);

// Precision, recall and F for the three note measures: {con, conp, conpoff}, each {p, r, f}, and the COnP pairs.
export function noteScores(truth, guess) {
  const run = ok => matchNotes(truth, guess, ok);
  const con = run(onsetOk), conp = run((a, b) => onsetOk(a, b) && pitchOk(a, b)), conpoff = run(fullMatch);
  return {
    con: prf(con.size, truth.length, guess.length), conp: prf(conp.size, truth.length, guess.length),
    conpoff: prf(conpoff.size, truth.length, guess.length), pairs: conp.pairs,
  };
}

// Molina et al. (ISMIR 2014, §3.2.4): errors in just one dimension, per 100 true notes.
export function molinaErrors(truth, guess) {
  const { pairs } = matchNotes(truth, guess, fullMatch);
  const correctTruth = new Set(pairs.map(([i]) => i)), correctGuess = new Set(pairs.map(([, j]) => j));
  const unmatchedTruth = truth.filter((_, i) => !correctTruth.has(i));
  const unmatchedGuess = guess.filter((_, j) => !correctGuess.has(j));
  const rate = ok => 100 * matchNotes(unmatchedTruth, unmatchedGuess, ok).size / (truth.length || 1);
  return {
    OBOn: rate((a, b) => !onsetOk(a, b) && pitchOk(a, b) && offsetOk(a, b)),
    OBP: rate((a, b) => onsetOk(a, b) && !pitchOk(a, b) && offsetOk(a, b)),
    OBOff: rate((a, b) => onsetOk(a, b) && pitchOk(a, b) && !offsetOk(a, b)),
  };
}

// What went wrong with each true note that has no COnP match, and with each transcribed note that has none:
// counts by kind, so the errors can be ranked.
//   true notes:  semitone / octave / pitch (a note starts there, at another pitch: 1 semitone off, 12, other)
//                merged   (a transcribed note of its pitch is already sounding: a repeated note was not restruck)
//                early / late (its pitch starts 50-200 ms off)
//                missed   (nothing else explains it)
//   transcribed: split    (inside a true note of its pitch, after it began)
//                extra    (anything else)
export function noteErrors(truth, guess, pairs) {
  const tDone = new Set(pairs.map(p => p[0])), gDone = new Set(pairs.map(p => p[1]));
  const kinds = { semitone: 0, octave: 0, pitch: 0, merged: 0, early: 0, late: 0, missed: 0, split: 0, extra: 0 };
  const explained = new Set();
  truth.forEach((a, i) => {
    if (tDone.has(i)) return;
    const at = guess.findIndex((b, j) => !gDone.has(j) && !explained.has(j) && onsetOk(a, b));
    if (at >= 0) {
      const diff = Math.abs(guess[at].m - a.m);
      kinds[diff <= 1.5 ? "semitone" : Math.abs(diff - 12) <= 0.5 ? "octave" : "pitch"]++;
      explained.add(at);
      return;
    }
    // A note of its own (one matched to no true note) near it is this note early or late; a note that belongs to
    // another true note and is still sounding has swallowed it.
    const near = guess.findIndex((b, j) => !gDone.has(j) && !explained.has(j) && pitchOk(a, b) && Math.abs(b.t - a.t) <= 0.2);
    if (near >= 0) { kinds[guess[near].t < a.t ? "early" : "late"]++; explained.add(near); return; }
    if (guess.some(b => pitchOk(a, b) && b.t < a.t - ONSET_TOLERANCE && b.t + b.d > a.t + Math.min(0.1, a.d / 2))) { kinds.merged++; return; }
    kinds.missed++;
  });
  guess.forEach((b, j) => {
    if (gDone.has(j) || explained.has(j)) return;
    const inside = truth.some(a => pitchOk(a, b) && b.t > a.t + ONSET_TOLERANCE && b.t < a.t + a.d);
    kinds[inside ? "split" : "extra"]++;
  });
  return kinds;
}

// Tempo: right within 4% (MIREX's tolerance, 4% itself included), or at double or half the speed, or wrong.
export function tempoVerdict(truth, guess) {
  if (guess == null) return "none";
  const near = x => Math.abs(guess - x) <= 0.04 * x + 1e-9;
  return near(truth) ? "right" : near(truth * 2) ? "double" : near(truth / 2) ? "half" : near(truth * 1.5) || near(truth / 1.5) ? "3:2" : "wrong";
}

// Key: right, the relative major or minor, the key a fifth away (either side), the parallel key, or wrong
// (MIREX's key categories).
export function keyVerdict(truth, guess) {
  if (!guess) return "none";
  const d = (((guess.tonic - truth.tonic) % 12) + 12) % 12;
  if (d === 0 && guess.mode === truth.mode) return "right";
  if (d === 0) return "parallel";
  if (truth.mode === "major" && guess.mode === "minor" && d === 9) return "relative";
  if (truth.mode === "minor" && guess.mode === "major" && d === 3) return "relative";
  if (guess.mode === truth.mode && (d === 7 || d === 5)) return "fifth";
  return "wrong";
}

// A written part (notation.js partMeasures) as its notes: [{at, m, length}] in sixteenths from the start, a tied
// note as one note, a chord as its top pitch. And what a reader sees: how many symbols (notes, rests, ties count
// one each) and how many of them are sixteenth values or dotted eighths.
export function writtenNotes(measures) {
  const notes = [];
  let symbols = 0, fussy = 0, ties = 0, open = null;
  measures.forEach((bar, b) => {
    for (const e of bar) {
      symbols++;
      if (e.length === 1 || e.length === 3) fussy++;
      if (e.rest) { open = null; continue; }
      if (e.tieStop && open) open.length += e.length;
      else { open = { at: b * 16 + e.at, m: Math.max(...e.pitches), length: e.length }; notes.push(open); }
      if (e.tieStart) ties++; else open = null;
    }
  });
  return { notes, symbols, fussy, ties, bars: measures.length };
}

// How well a written part matches the reference: F of notes with the same start and pitch (on), and with the
// same length too (len), with the written part moved by `shift` sixteenths. scoreMatch tries whole bars (the
// lead-in before the tune is not the score's business) and, apart from that, every shift within a bar either
// way: when a shift that is not whole bars is clearly better, the bar lines are in the wrong place (phase).
function matchAt(ref, got, shift) {
  const key = n => n.at + ":" + n.m, refOn = new Map(ref.map(n => [key(n), n]));
  let on = 0, len = 0;
  for (const n of got) {
    const r = refOn.get(key({ at: n.at + shift, m: n.m }));
    if (r) { on++; if (r.length === n.length) len++; }
  }
  return { on: prf(on, ref.length, got.length).f, len: prf(len, ref.length, got.length).f, shift };
}
export function scoreMatch(ref, got) {
  let bars = null, any = null;
  for (let s = -48; s <= 48; s++) {
    const m = matchAt(ref, got, s);
    if (s % 16 === 0 && (!bars || m.on > bars.on + 1e-9)) bars = m;
    if (!any || m.on > any.on + 1e-9 || (Math.abs(m.on - any.on) <= 1e-9 && s % 16 === 0 && any.shift % 16 !== 0)) any = m;
  }
  const phase = any.on > bars.on + 0.1 ? ((any.shift % 16) + 16) % 16 : 0;
  return { on: bars.on, len: bars.len, shifted: any.on, phase };
}
