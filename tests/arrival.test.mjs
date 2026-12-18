import test from "node:test";
import assert from "node:assert/strict";
import { beatSeconds, barSeconds } from "../bars.js";
import { GAP_BARS, readArrival } from "../arrival.js";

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
