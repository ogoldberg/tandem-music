import test from "node:test";
import assert from "node:assert/strict";
import { matching, noteScores, noteErrors, tempoVerdict, keyVerdict, writtenNotes, scoreMatch } from "../tools/hum-bench/score.mjs";

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const note = (m, t, d = 0.4) => ({ m, t, d });

test("matching finds the largest pairing, not the first one that fits", () => {
  // Left 0 may take either right; left 1 only right 0: a greedy pairing of 0 with 0 would leave 1 alone.
  const { size, pairs } = matching([[0, 1], [0]], 2);
  assert.equal(size, 2);
  assert.deepEqual(pairs.sort(), [[0, 1], [1, 0]].sort());
  assert.equal(matching([[], []], 3).size, 0);
});

test("note measures use mir_eval's tolerances: 50 ms onset, half a semitone, offset 20% or 50 ms", () => {
  const truth = [note(60, 0, 0.5), note(62, 0.5, 0.5), note(64, 1, 1)];
  const same = noteScores(truth, truth);
  assert.equal(same.con.f, 1); assert.equal(same.conp.f, 1); assert.equal(same.conpoff.f, 1);
  // Onset 50 ms off still counts, 60 ms does not.
  assert.equal(noteScores([note(60, 1)], [note(60, 1.05)]).con.f, 1);
  assert.equal(noteScores([note(60, 1)], [note(60, 1.06)]).con.f, 0);
  // A semitone off: the onset counts, the pitch does not.
  const flat = noteScores([note(60, 1)], [note(59, 1)]);
  assert.equal(flat.con.f, 1); assert.equal(flat.conp.f, 0);
  // Offset: within 20% of a 1 s note (0.2 s), and within 50 ms of a short one.
  assert.equal(noteScores([note(60, 0, 1)], [note(60, 0, 1.19)]).conpoff.f, 1);
  assert.equal(noteScores([note(60, 0, 1)], [note(60, 0, 1.25)]).conpoff.f, 0);
  assert.equal(noteScores([note(60, 0, 0.1)], [note(60, 0, 0.14)]).conpoff.f, 1);
  assert.equal(noteScores([note(60, 0, 0.1)], [note(60, 0, 0.17)]).conpoff.f, 0);
});

test("precision, recall and F count each note once", () => {
  // Two transcribed notes at one true note: one match. An extra note lowers precision, a missed one recall.
  const s = noteScores([note(60, 0), note(62, 1)], [note(60, 0), note(60, 0.02), note(67, 3)]);
  close(s.conp.p, 1 / 3); close(s.conp.r, 1 / 2); close(s.conp.f, 0.4);
  assert.deepEqual(s.pairs.length, 1);
  assert.equal(noteScores([], []).conp.f, 0);
  assert.equal(noteScores([note(60, 0)], []).conp.f, 0);
});

test("errors are named by kind", () => {
  const kinds = (truth, guess) => {
    const all = noteErrors(truth, guess, noteScores(truth, guess).pairs);
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n));
  };
  assert.deepEqual(kinds([note(60, 0)], [note(60, 0)]), {});
  assert.deepEqual(kinds([note(60, 0)], [note(61, 0)]), { semitone: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(48, 0)]), { octave: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(65, 0)]), { pitch: 1 });
  // The same note sung twice, written as one long note: the second is merged.
  assert.deepEqual(kinds([note(60, 0, 0.5), note(60, 0.5, 0.5)], [note(60, 0, 1)]), { merged: 1 });
  assert.deepEqual(kinds([note(60, 1)], [note(60, 0.9)]), { early: 1 });
  assert.deepEqual(kinds([note(60, 1)], [note(60, 1.15)]), { late: 1 });
  assert.deepEqual(kinds([note(60, 1)], []), { missed: 1 });
  // One long note written as two: the second is a split. A note where nothing was sung is extra.
  assert.deepEqual(kinds([note(60, 0, 1)], [note(60, 0, 0.5), note(60, 0.5, 0.5)]), { split: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(60, 0), note(72, 3)]), { extra: 1 });
});

test("tempo is right within 4%, or named double, half or 3:2", () => {
  assert.equal(tempoVerdict(100, 103), "right");
  assert.equal(tempoVerdict(100, 105), "wrong");
  assert.equal(tempoVerdict(100, 200), "double");
  assert.equal(tempoVerdict(100, 50), "half");
  assert.equal(tempoVerdict(100, 150), "3:2");
  assert.equal(tempoVerdict(120, 80), "3:2");
  assert.equal(tempoVerdict(100, null), "none");
});

test("key verdicts follow MIREX's categories", () => {
  const key = (tonic, mode) => ({ tonic, mode });
  assert.equal(keyVerdict(key(0, "major"), key(0, "major")), "right");
  assert.equal(keyVerdict(key(0, "major"), key(9, "minor")), "relative");
  assert.equal(keyVerdict(key(9, "minor"), key(0, "major")), "relative");
  assert.equal(keyVerdict(key(0, "major"), key(7, "major")), "fifth");
  assert.equal(keyVerdict(key(0, "major"), key(5, "major")), "fifth");
  assert.equal(keyVerdict(key(0, "major"), key(0, "minor")), "parallel");
  assert.equal(keyVerdict(key(0, "major"), key(2, "major")), "wrong");
  assert.equal(keyVerdict(key(0, "major"), null), "none");
});

test("a written part is read as its notes: ties join, a chord is its top pitch, and symbols are counted", () => {
  const measures = [
    [{ at: 0, length: 4, pitches: [60] }, { at: 4, length: 3, pitches: [60, 64] }, { at: 7, length: 1, rest: true }, { at: 8, length: 8, pitches: [67], tieStart: true }],
    [{ at: 0, length: 4, pitches: [67], tieStop: true }, { at: 4, length: 12, rest: true }],
  ];
  const w = writtenNotes(measures);
  assert.deepEqual(w.notes, [{ at: 0, m: 60, length: 4 }, { at: 4, m: 64, length: 3 }, { at: 8, m: 67, length: 12 }]);
  assert.equal(w.symbols, 6);
  assert.equal(w.fussy, 2);
  assert.equal(w.ties, 1);
  assert.equal(w.bars, 2);
});

test("a written part is matched by start and pitch, whole bars free, and wrong bar lines are told", () => {
  const ref = [0, 4, 8, 12, 16, 20, 24, 28].map((at, i) => ({ at, m: 60 + (i % 5), length: 4 }));
  const same = scoreMatch(ref, ref);
  assert.equal(same.on, 1); assert.equal(same.len, 1); assert.equal(same.phase, 0);
  // A bar of lead-in before the tune is not an error.
  const later = scoreMatch(ref, ref.map(n => ({ ...n, at: n.at + 16 })));
  assert.equal(later.on, 1); assert.equal(later.phase, 0);
  // The right starts with wrong lengths: on stays, len falls.
  const short = scoreMatch(ref, ref.map(n => ({ ...n, length: 2 })));
  assert.equal(short.on, 1); assert.equal(short.len, 0);
  // Everything a beat late: the notes do not match at whole bars, and the phase says where the bar lines are.
  const beatLate = scoreMatch(ref, ref.map(n => ({ ...n, at: n.at + 4 })));
  assert.ok(beatLate.on < 0.9, `on ${beatLate.on}`);
  assert.equal(beatLate.shifted, 1);
  assert.equal(beatLate.phase, 12);
  // One wrong pitch in eight.
  close(scoreMatch(ref, ref.map((n, i) => (i === 3 ? { ...n, m: n.m + 1 } : n))).on, 7 / 8);
});
