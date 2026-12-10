import { test } from "node:test";
import assert from "node:assert/strict";
import { GROOVES, grooveHits, withFills } from "../beats.js";
import { barGrid } from "../bars.js";
import { DRUM_ROWS, barAt, barCount, barPattern, toggleStep, scopeBars, sectionOf, withPattern, stepTolerance, tapFields, dueHits } from "../steps.js";

const BPM = 120; // a bar is 2 s, a sixteenth 0.125 s, a triplet step 1/6 s
const grid = (origin = 0) => ({ ...barGrid({ bpm: BPM, notes: [], drums: [] }), origin });

test("SEQ.1: barPattern of each starter beat gives its GROOVES bar, in every bar", () => {
  for (const g of GROOVES) {
    const drums = grooveHits(g.id, { bpm: BPM, bars: 4 });
    for (const b of [0, 3]) {
      const p = barPattern(drums, grid(), b);
      const steps = g.id === "shuffle" ? 12 : 16;
      assert.equal(p.steps, steps, g.id);
      assert.deepEqual(p.off, [], g.id + " has every hit on a step");
      for (const k of DRUM_ROWS) {
        const want = (g.bar[k] || []).map(beat => Math.round(beat * steps / 4));
        const got = p.cells[k].flatMap((c, s) => (c ? [s] : []));
        assert.deepEqual(got, want, g.id + " " + k + " bar " + b);
      }
    }
  }
});

test("SEQ.1: withPattern of a starter beat's own pattern gives the same hits, whatever the scope", () => {
  for (const g of GROOVES) {
    const drums = grooveHits(g.id, { bpm: BPM, bars: 4 });
    const p = barPattern(drums, grid(), 1);
    for (const scope of ["bar", "song"]) {
      assert.deepEqual(withPattern(drums, grid(), p, scopeBars(drums, grid(), 1, scope)), drums, g.id + " " + scope);
    }
  }
});

test("SEQ.1: a hit's level and other fields stay when its step is written again or the bar is edited elsewhere", () => {
  const drums = grooveHits("straight", { bpm: BPM, bars: 2 }).map((h, i) => (i % 3 ? h : { ...h, v: 0.4 }));
  const p0 = barPattern(drums, grid(), 0);
  const { pattern } = toggleStep(p0, "kick", 10);
  const out = withPattern(drums, grid(), pattern, [0, 1], { only: [{ k: "kick", s: 10 }] });
  for (const h of drums) assert.ok(out.some(o => o.k === h.k && o.t === h.t && o.v === h.v), JSON.stringify(h));
  assert.equal(out.length, drums.length + 2);
  // A new hit takes the fields of the pattern's cell: a snapped hit keeps its level.
  assert.deepEqual(out.filter(h => h.k === "kick" && Math.abs(h.t % 2 - 1.25) < 1e-9), [{ k: "kick", t: 1.25 }, { k: "kick", t: 3.25 }]);
});

test("SEQ.1: hits off the steps are read where they are and survive an edit elsewhere in the bar", () => {
  // A beatboxed bar: the kick 40 ms late, a hi-hat between two sixteenths, the snare on step 4.
  const drums = [{ k: "kick", t: 0.04, v: 0.9 }, { k: "snare", t: 0.5 }, { k: "hat", t: 0.18, v: 0.3 }, { k: "hat", t: 2.5 }];
  const p = barPattern(drums, grid(), 0);
  assert.equal(p.steps, 16);
  assert.equal(p.cells.snare[4].t, 0.5);
  assert.deepEqual(p.off.map(h => [h.k, h.at]), [["kick", 0.02], ["hat", 0.09]]);
  // A snare on step 12: the kick and the hi-hat off the steps stay exactly as they were, and the next bar is untouched.
  const { pattern, on } = toggleStep(p, "snare", 12);
  assert.equal(on, true);
  const out = withPattern(drums, grid(), pattern, [0], { only: [{ k: "snare", s: 12 }] });
  assert.deepEqual(out, [{ k: "kick", t: 0.04, v: 0.9 }, { k: "hat", t: 0.18, v: 0.3 }, { k: "snare", t: 0.5 }, { k: "snare", t: 1.5 }, { k: "hat", t: 2.5 }]);
  // Writing the whole pattern back keeps them too.
  assert.deepEqual(withPattern(drums, grid(), p, [0]), [{ k: "kick", t: 0.04, v: 0.9 }, { k: "hat", t: 0.18, v: 0.3 }, { k: "snare", t: 0.5 }, { k: "hat", t: 2.5 }]);
});

test("SEQ.1: a tap on the step nearest a hit off the steps snaps it there, keeping its level", () => {
  const drums = [{ k: "kick", t: 0.04, v: 0.9 }, { k: "hat", t: 0.18, v: 0.3 }];
  const p = barPattern(drums, grid(), 0);
  const { pattern, on } = toggleStep(p, "kick", 0);
  assert.equal(on, true);
  assert.deepEqual(pattern.off.map(h => h.k), ["hat"]);
  assert.deepEqual(withPattern(drums, grid(), pattern, [0], { only: [{ k: "kick", s: 0 }] }), [{ k: "kick", t: 0, v: 0.9 }, { k: "hat", t: 0.18, v: 0.3 }]);
  // The hi-hat is 0.07 s before step 2 (more than half a step of 0.125 s): step 2 is a new hit, the off one stays.
  const two = toggleStep(p, "hat", 2).pattern;
  assert.deepEqual(withPattern(drums, grid(), two, [0], { only: [{ k: "hat", s: 2 }] }),
    [{ k: "kick", t: 0.04, v: 0.9 }, { k: "hat", t: 0.18, v: 0.3 }, { k: "hat", t: 0.25 }]);
  // A tap on a set step clears it.
  const cleared = toggleStep(barPattern(drums, grid(), 0), "kick", 0);
  assert.equal(cleared.on, true);
  const back = toggleStep(cleared.pattern, "kick", 0);
  assert.equal(back.on, false);
  assert.equal(back.pattern.cells.kick[0], null);
});

test("SEQ.1: the three scopes: this bar, every bar of its section, the whole song (bars with no drums stay empty)", () => {
  // Eight bars of a straight beat from bar 2 (bars 0 and 1 are an intro with no drums).
  const drums = grooveHits("straight", { bpm: BPM, bars: 8, from: 4 });
  const sections = [{ name: "Intro", from: 0, to: 4 }, { name: "Verse", from: 4, to: 12 }, { name: "Chorus", from: 12, to: 20 }];
  assert.deepEqual(scopeBars(drums, grid(), 3, "bar", { sections }), [3]);
  assert.deepEqual(scopeBars(drums, grid(), 3, "section", { sections }), [2, 3, 4, 5]);
  assert.deepEqual(scopeBars(drums, grid(), 7, "section", { sections }), [6, 7, 8, 9]);
  assert.deepEqual(scopeBars(drums, grid(), 3, "song", { sections }), [2, 3, 4, 5, 6, 7, 8, 9]);
  // The bar being edited is always written, even with no drums in it.
  assert.deepEqual(scopeBars(drums, grid(), 0, "song"), [0, 2, 3, 4, 5, 6, 7, 8, 9]);
  assert.throws(() => scopeBars(drums, grid(), 3, "section"), /no section/);
  assert.equal(sectionOf(grid(), 3, sections).name, "Verse");
  assert.equal(sectionOf(grid(), 3, []), null);

  const tap = (scope) => {
    const p = barPattern(drums, grid(), 3), { pattern } = toggleStep(p, "kick", 10);
    return withPattern(drums, grid(), pattern, scopeBars(drums, grid(), 3, scope, { sections }), { only: [{ k: "kick", s: 10 }] });
  };
  const kicksAt = out => out.filter(h => h.k === "kick" && Math.abs(((h.t % 2) + 2) % 2 - 1.25) < 1e-9).map(h => h.t);
  assert.deepEqual(kicksAt(tap("bar")), [7.25]);
  assert.deepEqual(kicksAt(tap("section")), [5.25, 7.25, 9.25, 11.25]);
  assert.deepEqual(kicksAt(tap("song")), [5.25, 7.25, 9.25, 11.25, 13.25, 15.25, 17.25, 19.25]);
  // Clearing a step over the whole song removes it from every bar, and nothing else.
  const p = barPattern(drums, grid(), 3), { pattern } = toggleStep(p, "snare", 4);
  const out = withPattern(drums, grid(), pattern, scopeBars(drums, grid(), 3, "song"), { only: [{ k: "snare", s: 4 }] });
  assert.equal(out.filter(h => h.k === "snare").length, 8);
  assert.equal(out.length, drums.length - 8);
});

test("SEQ.1: a tap leaves the rest of each bar as it was, so fills stay", () => {
  const beat = grooveHits("straight", { bpm: BPM, bars: 8 });
  const drums = withFills(beat, "roll", { bpm: BPM }).drums;
  const p = barPattern(drums, grid(), 0), { pattern } = toggleStep(p, "kick", 10);
  const out = withPattern(drums, grid(), pattern, scopeBars(drums, grid(), 0, "song"), { only: [{ k: "kick", s: 10 }] });
  assert.deepEqual(out.filter(h => !(h.k === "kick" && Math.abs(h.t % 2 - 1.25) < 1e-9)), drums);
  assert.equal(out.length, drums.length + 8);
});

test("SEQ.1: a shuffle bar is twelve steps, a straight one sixteen, and a bar can be read either way", () => {
  const shuffle = grooveHits("shuffle", { bpm: BPM, bars: 1 });
  const p = barPattern(shuffle, grid(), 0);
  assert.equal(p.steps, 12);
  assert.deepEqual(p.cells.hat.flatMap((c, s) => (c ? [s] : [])), [0, 2, 3, 5, 6, 8, 9, 11]);
  const as16 = barPattern(shuffle, grid(), 0, { steps: 16 });
  assert.equal(as16.off.length, 4, "the triplet hi-hats are off a sixteenth grid");
  assert.equal(barPattern([], grid(), 0).steps, 16);
  assert.throws(() => barPattern([], grid(), 0, { steps: 8 }), /16 or 12/);
});

test("SEQ.1: bars follow the bar grid's origin; the lead-in before it is no bar", () => {
  const g = grid(0.5);
  const drums = grooveHits("straight", { bpm: BPM, bars: 2, from: 0.5 });
  assert.equal(barAt(0.2, g), -1);
  assert.equal(barAt(0.5, g), 0);
  assert.equal(barAt(2.499, g), 1, "a hit a millisecond early is on the next bar's first step");
  assert.equal(barCount(drums, g), 2);
  assert.equal(barCount(drums, g, 10), 5);
  const p = barPattern(drums, g, 1);
  assert.equal(p.start, 2.5);
  assert.deepEqual(p.cells.kick.flatMap((c, s) => (c ? [s] : [])), [0, 8]);
  const lead = [{ k: "hat", t: 0.1 }, ...drums];
  const { pattern } = toggleStep(barPattern(lead, g, 0), "kick", 4);
  const out = withPattern(lead, g, pattern, scopeBars(lead, g, 0, "song"), { only: [{ k: "kick", s: 4 }] });
  assert.deepEqual(out[0], { k: "hat", t: 0.1 });
  assert.deepEqual(out.filter(h => h.k === "kick").map(h => h.t), [0.5, 1, 1.5, 2.5, 3, 3.5]);
});

test("SEQ.1: the tolerance is 10 ms, or an eighth of a step when steps are short", () => {
  assert.equal(stepTolerance(0.125), 0.01);
  assert.equal(stepTolerance(0.04), 0.005);
  assert.throws(() => toggleStep(barPattern([], grid(), 0), "cowbell", 0), /no drum/);
  assert.throws(() => toggleStep(barPattern([], grid(), 0), "kick", 16), /no such step/);
});

// A melody sung in free time from 0.37 s past the bar grid's zero, and five bars of kick and hi-hats on its bars.
function freeTimeSong() {
  const bpm = BPM, notes = [];
  for (let i = 0; i < 16; i++) notes.push({ m: 60, t: +(0.37 + 2 + i * 0.5).toFixed(6), d: 0.4 });
  const g0 = barGrid({ bpm, notes, drums: [] }), drums = [];
  for (let b = 0; b < 5; b++) {
    const s = g0.origin + b * g0.bar;
    drums.push({ k: "kick", t: +s.toFixed(6) });
    for (let e = 0; e < 8; e++) drums.push({ k: "hat", t: +(s + e * 0.25).toFixed(6) });
  }
  return { bpm, notes, drums: drums.sort((a, b) => a.t - b.t) };
}

test("SEQ.1: taps that would move a guessed bar grid pin it where it was; taps that would not pin nothing", () => {
  let p = freeTimeSong();
  const g0 = barGrid(p);
  assert.ok(!g0.pinned && Math.abs(g0.origin - 0.37) < 1e-6);
  // A hi-hat added on the off-beat of bar 3 does not move the guess: no grid written, so the speed stays free.
  const add = barPattern(p.drums, g0, 2), r0 = toggleStep(add, "hat", 3);
  const f0 = tapFields(p, withPattern(p.drums, g0, r0.pattern, [2], { only: [{ k: "hat", s: 3 }] }));
  assert.equal(f0.grid, undefined);
  // Taking away bar 1's first beat (kick and hi-hats) moved the guessed bar lines by a beat before; now the tap that
  // would move them pins the grid at 0.37 s, so every bar stays where it was heard.
  for (const [k, s] of [["kick", 0], ["hat", 0], ["hat", 2]]) {
    const g = barGrid(p), r = toggleStep(barPattern(p.drums, g, 0), k, s);
    p = { ...p, ...tapFields(p, withPattern(p.drums, g, r.pattern, [0], { only: [{ k, s }] })) };
    assert.ok(Math.abs(barGrid(p).origin - 0.37) < 1e-6, `${k} ${s + 1} moved the bars`);
  }
  assert.ok(barGrid(p).pinned);
  assert.deepEqual(p.grid, { origin: g0.origin });
  assert.deepEqual(barPattern(p.drums, barGrid(p), 0).cells.kick.filter(Boolean).length, 0);
  // Without the pin the same drums would have moved the guess.
  assert.ok(Math.abs(barGrid({ ...p, grid: undefined }).origin - 0.37) > 0.1);
  // A grid already pinned is left as it is.
  const pinned = { ...freeTimeSong(), grid: { origin: 0.37 } };
  assert.deepEqual(tapFields(pinned, []), { drums: [] });
});

test("SEQ.1: dueHits reads the drums as they are now for each pass of a looping bar, each hit once", () => {
  const segs = [{ at: 0, from: 2, to: 4 }, { at: 2, from: 2, to: 4 }, { at: 4, from: 2, to: 4 }];
  const zero = 10;
  let drums = [{ k: "kick", t: 2 }, { k: "snare", t: 3 }, { k: "hat", t: 5 }];
  // A ticker's windows, one after another, over the first pass and into the second.
  const first = [...dueHits(drums, segs, zero, 10, 10.6), ...dueHits(drums, segs, zero, 10.6, 12.1)];
  assert.deepEqual(first.map(d => [d.hit.k, d.at]), [["kick", 10], ["snare", 11], ["kick", 12]]);
  // A kick tapped onto beat 3 during the first pass is heard in the second pass, whose rest is still to come.
  drums = [...drums, { k: "kick", t: 3 }];
  const second = dueHits(drums, segs, zero, 12.1, 14.1);
  assert.deepEqual(second.map(d => [d.hit.k, d.at]), [["snare", 13], ["kick", 13], ["kick", 14]]);
  // A hit outside the looping bar is never due, and a window before or after every pass gives nothing.
  assert.equal(dueHits(drums, segs, zero, 0, 10).length, 0);
  assert.equal(dueHits(drums, segs, zero, 16, 20).length, 0);
  // The first segment of a song played from a time runs on to the end: every later hit is due in it.
  const song = dueHits(drums, [{ at: 0, from: 2.5, to: Infinity }], 0, 0, 10);
  assert.deepEqual(song.map(d => [d.hit.k, d.at]), [["snare", 0.5], ["kick", 0.5], ["hat", 2.5]]);
});
