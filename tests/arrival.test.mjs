import test from "node:test";
import assert from "node:assert/strict";
import { beatSeconds, barSeconds } from "../bars.js";
import { GAP_BARS, createArrivalReader, firstHook, readArrival } from "../arrival.js";

const bpm = 120, beat = beatSeconds(bpm), bar = barSeconds(bpm);
const pitches = [60, 62, 69, 67, 65];
const onsets = [0, 0.5, 1, 2, 2.5];
const lengths = [0.4, 0.4, 0.5, 0.4, 0.5];
const phrase = (from, melody = pitches) => melody.map((m, i) => ({ m, t: from + onsets[i] * beat, d: lengths[i] * beat }));
const other = [71, 66, 63, 61];

test("the hook is first heard at its first return, in seconds and bars", () => {
  const notes = [...phrase(0.25, other), ...phrase(3, other.map(m => m - 7)), ...phrase(6), ...phrase(8), ...phrase(10)];
  const reading = readArrival({ bpm, notes });
  assert.deepEqual(reading.hook, { at: 6, bars: 3 });
  assert.equal(reading.text, "The hook is first heard after 6.0 s, 3 bars in.");
  assert.deepEqual(reading.gaps, []);
  assert.deepEqual(reading.lines, []);
});

test("a hook at zero is heard from the start", () => {
  const reading = readArrival({ bpm, notes: [...phrase(0), ...phrase(2), ...phrase(4)] });
  assert.deepEqual(reading.hook, { at: 0, bars: 0 });
  assert.equal(reading.text, "The hook is heard from the start.");
});

test("no phrase comes back: no hook", () => {
  const reading = readArrival({ bpm, notes: phrase(0) });
  assert.equal(reading.hook, null);
  assert.equal(reading.text, "No hook yet: no melody phrase comes back.");
});

test("leading, middle and trailing gaps longer than two bars are named", () => {
  assert.equal(GAP_BARS, 2);
  const notes = [{ m: 60, t: 5, d: 1 }, { m: 62, t: 12, d: 1 }];
  const reading = readArrival({ bpm, notes }, { end: 20 });
  assert.deepEqual(reading.gaps, [
    { from: 0, to: 5, bars: 2.5 },
    { from: 6, to: 12, bars: 3 },
    { from: 13, to: 20, bars: 3.5 },
  ]);
  assert.deepEqual(reading.lines, [
    "No melody for 2.5 bars, from 0.0 s to 5.0 s.",
    "No melody for 3 bars, from 6.0 s to 12.0 s.",
    "No melody for 3.5 bars, from 13.0 s to 20.0 s.",
  ]);
});

test("a gap of two bars or less is not named, and the default end is the last note", () => {
  const notes = [{ m: 60, t: 2 * bar, d: 1 }, { m: 62, t: 3 + 2 * bar, d: 1 }, { m: 64, t: 4 + 3 * bar, d: 0.5 }];
  assert.deepEqual(readArrival({ bpm, notes }).gaps, []);
  assert.deepEqual(readArrival({ bpm, notes }, { end: 4.5 + 3 * bar + 2 * bar }).gaps, []);
});

test("overlapping notes count as sounding", () => {
  const notes = [{ m: 60, t: 0, d: 6 }, { m: 64, t: 1, d: 1 }, { m: 67, t: 9, d: 1 }];
  assert.deepEqual(readArrival({ bpm, notes }).gaps, []);
  assert.deepEqual(readArrival({ bpm, notes: [{ m: 64, t: 1, d: 1 }, { m: 60, t: 0, d: 4 }, { m: 67, t: 9, d: 1 }] }).gaps,
    [{ from: 4, to: 9, bars: 2.5 }]);
});

test("an empty melody says so and names no gaps", () => {
  assert.deepEqual(readArrival({ bpm, notes: [] }, { end: 30 }), { hook: null, gaps: [], text: "No melody yet.", lines: [] });
  assert.deepEqual(readArrival({ bpm }), { hook: null, gaps: [], text: "No melody yet.", lines: [] });
});

test("at 90 BPM the hook's bars and the long gaps follow the project tempo", () => {
  const slow = 90, slowBar = barSeconds(slow), slowBeat = beatSeconds(slow);
  const at = (from, melody = pitches) => melody.map((m, i) => ({ m, t: from + onsets[i] * slowBeat, d: lengths[i] * slowBeat }));
  const notes = [...at(0.25, other), ...at(1.5 * slowBar, other.map(m => m - 7)), ...at(3 * slowBar), ...at(4.5 * slowBar), ...at(6 * slowBar)];
  const reading = readArrival({ bpm: slow, notes });
  assert.deepEqual(reading.hook, { at: 3 * slowBar, bars: 3 });
  assert.equal(reading.text, "The hook is first heard after 8.0 s, 3 bars in.");
  // A 5 s rest is 2.5 bars at 120 BPM but under two bars at 90; 6 s is 2.25 bars at 90.
  const rests = [{ m: 60, t: 0, d: 1 }, { m: 62, t: 6, d: 1 }, { m: 64, t: 13, d: 1 }];
  assert.deepEqual(readArrival({ bpm: slow, notes: rests }).gaps, [{ from: 7, to: 13, bars: 2.3 }]);
  assert.equal(readArrival({ bpm, notes: rests }).gaps.length, 2);
});

test("the reader searches for the hook again only when the melody or the tempo changes", () => {
  let searches = 0;
  const read = createArrivalReader(project => { searches++; return firstHook(project); });
  const project = { bpm, notes: [...phrase(0), ...phrase(2), ...phrase(4)], harmony: [] };
  const first = read(project, { end: 10 });
  assert.deepEqual(first, readArrival(project, { end: 10 }));
  const longer = read({ ...project, harmony: [{ m: 48, t: 0, d: 2 }], instrument: "flute" }, { end: 20 });
  assert.equal(searches, 1);
  // A cached hook still reads the gaps against the new end: the song got longer, so a trailing gap appears.
  assert.deepEqual(longer, readArrival(project, { end: 20 }));
  assert.equal(longer.gaps.at(-1).to, 20);
  assert.equal(first.gaps.at(-1).to, 10);
  read({ ...project, bpm: 100 });
  assert.equal(searches, 2);
  const moved = { ...project, notes: [{ m: 60, t: 1, d: 1 }] };
  assert.deepEqual(read(moved), readArrival(moved));
  assert.equal(searches, 3);
});

test("a pitch edit at the same tempo searches again, so a hook that stops repeating is gone", () => {
  let searches = 0;
  const read = createArrivalReader(project => { searches++; return firstHook(project); });
  const twice = { bpm, notes: [...phrase(0), ...phrase(2)] };
  assert.notEqual(read(twice).hook, null);
  assert.equal(searches, 1);
  const changed = { ...twice, notes: twice.notes.map((n, i) => i === 7 ? { ...n, m: n.m + 5 } : n) };
  const reading = read(changed);
  assert.equal(searches, 2);
  assert.equal(reading.hook, null);
  assert.deepEqual(reading, readArrival(changed));
});

test("an onset or a length edit at the same tempo and pitches searches again", () => {
  let searches = 0;
  const read = createArrivalReader(project => { searches++; return firstHook(project); });
  const twice = { bpm, notes: [...phrase(0), ...phrase(2)] };
  assert.equal(read(twice).hook.at, 0);
  // The first phrase's last note held up to the second phrase joins them into one phrase: nothing comes back.
  const held = { ...twice, notes: twice.notes.map((n, i) => i === 4 ? { ...n, d: 2 - n.t } : n) };
  const joined = read(held);
  assert.equal(searches, 2);
  assert.equal(joined.hook, null);
  assert.deepEqual(joined, readArrival(held));
  read(twice);
  assert.equal(searches, 3);
  const later = { ...twice, notes: twice.notes.map(n => ({ ...n, t: n.t + 2 })) };
  assert.equal(read(later).hook.at, 2);
  assert.equal(searches, 4);
});
