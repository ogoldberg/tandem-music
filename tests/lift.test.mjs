import test from "node:test";
import assert from "node:assert/strict";
import { readLift } from "../lift.js";
import { snapToBeat } from "../sections.js";
import { quantizeProject } from "../groove.js";

const sections = [{ name: "Verse", from: 0, to: 2 }, { name: "Chorus", from: 2, to: 4 }];
const note = (t, m = 60, d = 0.5) => ({ t, m, d });
const hit = t => ({ k: "kick", t });
const song = { bpm: 120, sections, notes: [note(0), note(1, 64), note(2, 65), note(3, 69)], drums: [hit(2)] };

test("a fourth higher and the drums come in, without editing the project", () => {
  const before = structuredClone(song);
  const reading = readLift(song);
  assert.equal(reading.text, "The Chorus sits a fourth higher than the Verse and the drums come in.");
  assert.deepEqual(reading.sections.map(s => [s.low, s.high, s.average, s.notesPerBeat, s.hitsPerBeat, s.parts]), [
    [60, 64, 62, 0.5, 0, ["melody"]], [65, 69, 67, 0.5, 0.25, ["melody", "drums"]],
  ]);
  assert.deepEqual(song, before);
});

test("notes and hits per beat compare neighbours of different lengths", () => {
  const reading = readLift({ ...song, sections: [...sections, { name: "Bridge", from: 4, to: 5 }],
    notes: [note(0), note(2), note(3), note(4)], drums: [0, 2, 4].map(hit) });
  assert.match(reading.changes[0].text, /melody gets busier/);
  assert.match(reading.changes[1].text, /Chorus to Bridge, the drums get busier/);
  assert.doesNotMatch(reading.changes[1].text, /melody/);
});

test("equal and falling sections say nothing lifts", () => {
  const same = readLift({ ...song, notes: [note(0), note(2)], drums: [] });
  assert.match(same.text, /nothing lifts/i);
  assert.equal(same.changes[0].lifts, false);
  assert.match(readLift({ ...song, notes: [note(0, 72), note(2)], drums: [] }).text, /an octave lower.*Nothing lifts/);
});

test("millisecond rounding does not make equal bars busier", () => {
  const bpm = 110;
  const roundMs = seconds => Math.round(seconds * 1000) / 1000;
  const bar = 240 / bpm;
  const sections = ["Verse", "Chorus", "Bridge"].map((name, i) => ({
    name, from: roundMs(i * bar), to: roundMs((i + 1) * bar),
  }));
  const notes = Array.from({ length: 12 }, (_, i) => note(roundMs(i * 60 / bpm), 60, 0.3));
  const project = { bpm, sections, notes, drums: [] };
  const same = readLift(project);
  assert.doesNotMatch(same.text, /busier|less busy/);
  assert.deepEqual(same.changes.map(change => change.lifts), [false, false]);

  const extra = readLift({ ...project, notes: [...notes, note(sections[2].from + 0.2, 60, 0.1)] });
  assert.match(extra.changes[1].text, /melody gets busier/);
  assert.equal(extra.changes[1].lifts, true);
});

test("ask for two marked sections first", () => {
  for (const list of [undefined, [], sections.slice(0, 1)]) assert.match(readLift({ sections: list }).text, /Mark at least two sections/);
});

test("no melody has no pitch to compare", () => {
  const reading = readLift({ ...song, notes: [note(0)], harmony: [note(2)], voice2: [note(2)] });
  const b = reading.sections[1];
  assert.deepEqual([b.low, b.high, b.average, b.notesPerBeat], [null, null, null, 0]);
  assert.deepEqual(b.parts, ["harmony", "voice2", "drums"]);
  assert.match(b.text, /No melody.*chords, harmony voice, drums/);
  assert.doesNotMatch(reading.text, /higher|lower/);
});

test("held notes sound across a boundary but only start once", () => {
  const b = readLift({ ...song, notes: [note(1, 63, 2), note(4)], drums: [hit(4)] }).sections[1];
  assert.deepEqual([b.average, b.notesPerBeat, b.hitsPerBeat, b.parts], [63, 0, 0, ["melody"]]);
});

test("only heard recordings count, including a moved layer and a muted take", () => {
  const project = { bpm: 120, sections, layers: [{ id: "a", name: "Claps", seconds: 3 }],
    placed: { "layer-a": [{ from: 1, to: 3, at: 2 }], timbre: [] } };
  const lengths = { voice: 4, "layer-a": 3, band: 4, timbre: 4 };
  const reading = readLift(project, { lengths });
  assert.deepEqual(reading.sections.map(s => [...s.parts].sort()), [["band"], ["band", "layer-a"]]);
  assert.equal(reading.changes[0].lifts, true);
  assert.match(reading.sections[1].text, /Claps/);
  const solo = readLift({ ...project, mix: { voice: { mute: false, solo: true } } }, { lengths });
  assert.deepEqual(solo.sections.map(s => s.parts), [["voice"], ["voice"]]);
});

test("repeated names distinguish which verse rises", () => {
  const reading = readLift({ ...song, sections: sections.map(s => ({ ...s, name: "Verse" })),
    notes: [note(0), note(2, 64)], drums: [] });
  assert.equal(reading.text, "Verse 2 sits a third higher than Verse 1.");
});

test("quantized onsets fall in the section the edit tools put them in", () => {
  const bpm = 140, b = 60 / bpm;
  const marked = ["Verse", "Chorus", "Bridge"].map((name, i) => ({ name, from: snapToBeat(i * 4 * b, bpm), to: snapToBeat((i + 1) * 4 * b, bpm) }));
  const notes = Array.from({ length: 12 }, (_, i) => ({ m: 60, t: i * b, d: 0.3 }));
  const project = { sections: marked, bpm, notes, drums: notes.map(n => ({ k: "kick", t: n.t })) };
  const reading = readLift({ ...project, ...quantizeProject(project, { division: 1 }) });
  for (const section of reading.sections) {
    assert.ok(Math.abs(section.notesPerBeat - 1) < 0.01, section.label + " " + section.notesPerBeat);
    assert.ok(Math.abs(section.hitsPerBeat - 1) < 0.01, section.label + " " + section.hitsPerBeat);
  }
  assert.ok(!reading.changes.some(c => c.lifts), reading.text);
  assert.doesNotMatch(reading.text, /less busy/);
});
