import test from "node:test";
import assert from "node:assert/strict";
import { beatSeconds } from "../bars.js";
import { readHook } from "../hook.js";

const bpm = 120, beat = beatSeconds(bpm);
const pitches = [60, 62, 69, 67, 65];
const onsets = [0, 0.5, 1, 2, 2.5];
const lengths = [0.4, 0.4, 0.5, 0.4, 0.5];
function phrase(from, melody = pitches, at = onsets, held = lengths) {
  return melody.map((m, i) => ({ m, t: from + at[i] * beat, d: held[i] * beat }));
}

test("the most repeated phrase keeps its shape when moved, transposed or reworded", () => {
  const other = [71, 66, 63, 61];
  const notes = [
    ...phrase(0.25, other), ...phrase(3, other),
    ...phrase(5.25), ...phrase(7.25, pitches.map(m => m + 3)), ...phrase(9.25),
  ].reverse();
  const project = { bpm, notes, lyrics: "I can see the sun\nYou can feel the rain\nWe can hear the sea" };
  const hook = readHook(project);
  assert.equal(hook.reference, 0);
  assert.deepEqual(hook.returns.map(r => [r.from, r.to, r.startShift]),
    [[5.25, 6.75, 0], [7.25, 8.75, 3], [9.25, 10.75, 0]]);
  assert.equal(hook.returns[1].variations[0], "It starts 3 semitones higher.");
  assert.equal(hook.returns[2].variations.length, 0);
  assert.deepEqual(readHook({ ...project, lyrics: "All these words are new" }), hook);
  assert.deepEqual(hook.returns[0].indices.map(i => notes[i].m), pitches);
});

test("names a higher ending, a rhythm change and a beat dropped, and counts each marked section", () => {
  const notes = [
    ...phrase(0),
    ...phrase(2, [60, 62, 69, 67, 68]),
    ...phrase(4, pitches, [0, 0.75, 1, 2, 2.5]),
    ...phrase(6, [60, 62, 67, 65], [0, 0.5, 1, 1.5], [0.4, 0.4, 0.4, 0.5]),
    ...phrase(8),
    ...phrase(10, [60, 55, 62, 64]),
  ];
  const sections = [
    { name: "Verse", from: 0, to: 4 },
    { name: "Chorus", from: 4, to: 7 },
    { name: "Bridge", from: 10, to: 12 },
  ];
  const hook = readHook({ notes, bpm, sections });
  assert.equal(hook.reference, 0);
  assert.deepEqual(hook.returns.map(r => r.from), [0, 2, 4, 6, 8]);
  assert.deepEqual(hook.returns.map(r => r.variations), [
    [], ["The last note goes higher."], ["The rhythm is different."], ["A beat is dropped."], [],
  ]);
  assert.equal(hook.returns[3].to, 7);
  assert.deepEqual(hook.returns.map(r => r.section), [0, 0, 1, 1, -1]);
  assert.deepEqual(hook.sections, sections.map((s, i) => ({ ...s, count: [2, 2, 0][i] })));
});

test("describes a leap, a held note and a note outside the chord against the surrounding phrases", () => {
  const motive = [60, 67, 69, 64], held = [0.4, 1.25, 0.4, 0.5], at = [0, 0.5, 2, 2.5];
  const notes = [
    ...phrase(0, [60, 64, 67]), ...phrase(2, motive, at, held),
    ...phrase(4, [67, 64, 60]), ...phrase(6, motive, at, held),
  ];
  const harmony = [48, 52, 55].map(m => ({ m, t: 0, d: 8 }));
  const hook = readHook({ bpm, notes, harmony }, { key: { tonic: 0, mode: "major" } });
  assert.deepEqual(hook.returns.map(r => r.standouts), [
    ["The melody leaps 7 semitones.", "A note is held for a beat or more.", "A note is outside the chord."],
    ["The melody leaps 7 semitones.", "A note is held for a beat or more.", "A note is outside the chord."],
  ]);
});

test("a beat cut from a held closing note still counts as a return", () => {
  const notes = [
    ...phrase(0, pitches, onsets, [0.4, 0.4, 0.5, 0.4, 1.5]),
    ...phrase(3),
  ];
  const hook = readHook({ bpm, notes });
  assert.deepEqual(hook.returns.map(r => [r.from, r.to, r.variations]), [
    [0, 2, []], [3, 4.5, ["A beat is dropped."]],
  ]);
});

test("dropping the opening beat can change the first pitch of a return", () => {
  const notes = [
    ...phrase(0), ...phrase(3, [69, 67, 65], [0, 1, 1.5], [0.5, 0.4, 0.5]),
  ];
  const { returns } = readHook({ notes, bpm });
  assert.deepEqual(returns.map(r => [r.from, r.to]), [[0, 1.5], [3, 4]]);
  assert.deepEqual(returns[1].variations, ["It starts 9 semitones higher.", "A beat is dropped."]);
});

test("a repeated two-note phrase has an interval and a one-note phrase does not", () => {
  const notes = [...phrase(0, [60, 67]), ...phrase(2, [62, 69])];
  assert.deepEqual(readHook({ notes, bpm }).returns.map(r => r.from), [0, 2]);
  assert.equal(readHook({ bpm, notes: [...phrase(0, [60]), ...phrase(2, [60])] }).reference, null);
});

test("a through-composed line has no hook, even when unrelated phrases share a rhythm", () => {
  const notes = [
    ...phrase(0, [60, 61, 65, 66, 72]),
    ...phrase(2, [64, 66, 67, 65, 61]),
    ...phrase(4, [65, 69, 66, 64, 62]),
  ];
  assert.deepEqual(readHook({ notes, bpm }), { reference: null, returns: [], sections: [] });
  assert.equal(readHook({ notes: [], bpm }).reference, null);
});
