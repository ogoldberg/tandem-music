// GROW.4: Song shape. The idea as one block of whole bars (a pickup kept before it, "as sung" when the tune is shorter
// than the beat), written with the bar grid pinned, and the tile's state line.
import test from "node:test";
import assert from "node:assert/strict";
import { IDEA_NAME, blockLength, clock, ideaBlock, shapeLine, withIdea } from "../shape.js";
import { repeatSection, renameSection } from "../sections.js";
import { barOrigin } from "../bars.js";

// 100 bpm: a beat is 0.6 s, a bar 2.4 s.
const hum = (extra = {}) => ({
  bpm: 100,
  notes: [{ m: 60, t: 0, d: 0.5 }, { m: 62, t: 0.6, d: 0.5 }, { m: 64, t: 1.2, d: 1 }, { m: 65, t: 3.0, d: 1.5 }, { m: 67, t: 5.4, d: 0.5 }],
  drums: [], harmony: [], voice2: [], ...extra,
});

test("the idea is whole bars from the first bar to the bar line at or after the end of everything", () => {
  // The tune ends at 5.9 s: three bars (7.2 s).
  const b = ideaBlock(hum(), { end: 5.9, tune: 5.9 });
  assert.deepEqual(b, { name: IDEA_NAME, from: 0, to: 7.2, bars: 3, pickup: 0, sung: null });
  // A recording running on to 7.3 s makes it four bars, never a bar cut short.
  assert.equal(ideaBlock(hum(), { end: 7.3, tune: 7.3 }).bars, 4);
  // Exactly on a bar line is that bar, not one more.
  assert.equal(ideaBlock(hum(), { end: 7.2, tune: 7.2 }).to, 7.2);
  // With nothing in the song there is no block.
  assert.throws(() => ideaBlock(hum({ notes: [] }), { end: 0 }), /nothing to shape/);
});

test("a pickup stays before the idea as its lead-in", () => {
  // Notes on the beat from 2.4 s (the zero grid, so a bar starts there) with a pickup half a beat (0.3 s) before it.
  const p = { bpm: 100, notes: [{ m: 60, t: 2.1, d: 0.3 }, ...[2.4, 3.0, 3.6, 4.2, 4.8, 5.4].map(t => ({ m: 62, t, d: 0.5 }))], drums: [], harmony: [], voice2: [] };
  const b = ideaBlock(p, { end: 5.9, tune: 5.9 });
  assert.equal(b.pickup, 0.3);
  assert.equal(b.from, 2.4);
  assert.equal(b.to, 7.2);
  assert.equal(b.bars, 2);
});

test("a tune shorter than the beat offers the block as sung", () => {
  // The tune is three bars; a starter beat runs four (9.6 s).
  const drums = Array.from({ length: 16 }, (_, i) => ({ k: i % 2 ? "snare" : "kick", t: Math.round(i * 0.6 * 1000) / 1000 }));
  const p = hum({ drums });
  const b = ideaBlock(p, { end: 9.6, tune: 5.9 });
  assert.equal(b.bars, 4);
  assert.equal(b.to, 9.6);
  assert.deepEqual(b.sung, { from: 0, to: 7.2, bars: 3 });
  const sung = ideaBlock(p, { end: 9.6, tune: 5.9, asSung: true });
  assert.equal(sung.bars, 3);
  assert.equal(sung.to, 7.2);
  // A tune as long as the beat offers nothing, and asSung then changes nothing.
  assert.equal(ideaBlock(p, { end: 9.6, tune: 9.6 }).sung, null);
  assert.equal(ideaBlock(p, { end: 9.6, tune: 9.6, asSung: true }).bars, 4);
});

test("the idea is written with the bar grid pinned where it is, and a repeat then copies whole bars", () => {
  // A free-time hum: onsets on a beat grid from 0.25 s, so the guessed origin is not zero.
  const p = { bpm: 100, notes: [0.25, 0.85, 1.45, 2.05, 2.65, 3.25].map(t => ({ m: 60, t, d: 0.5 })), drums: [], harmony: [], voice2: [] };
  const origin = barOrigin(p);
  assert.ok(origin > 0.2 && origin < 0.3, String(origin));
  const block = ideaBlock(p, { end: 3.75, tune: 3.75 });
  assert.equal(block.from, Math.round(origin * 1000) / 1000);
  const w = withIdea(p, block);
  assert.deepEqual(w.grid, { origin });
  assert.deepEqual(w.sections, [{ name: IDEA_NAME, from: block.from, to: block.to }]);
  const r = repeatSection({ ...p, ...w }, 0);
  assert.equal(r.notes.length, 12);
  assert.deepEqual(r.sections.map(s => s.name), [IDEA_NAME, IDEA_NAME]);
  assert.equal(r.sections[1].from, block.to);
  // A grid already pinned is kept; a song with blocks is refused.
  assert.deepEqual(withIdea({ ...p, grid: { origin: 0.1 } }, block).grid, { origin: 0.1 });
  assert.throws(() => withIdea({ ...p, sections: w.sections }, block), /blocks already/);
});

test("a block is named from the menu, and its length is said in bars", () => {
  const list = [{ name: IDEA_NAME, from: 0, to: 7.2 }, { name: IDEA_NAME, from: 7.2, to: 14.4 }];
  assert.deepEqual(renameSection(list, 1, "Chorus"), [list[0], { ...list[1], name: "Chorus" }]);
  assert.throws(() => renameSection(list, 2, "Chorus"), /Choose a section/);
  assert.throws(() => renameSection(list, 0, " "), /name/);
  assert.equal(blockLength(hum(), list[0]), "3 bars");
  assert.equal(blockLength(hum(), { from: 0, to: 2.4 }), "1 bar");
  assert.equal(blockLength(hum(), { from: 1.2, to: 2.4 }), "1.2 s");
});

test("the Song shape state line", () => {
  assert.equal(clock(10.4), "0:10");
  assert.equal(clock(72), "1:12");
  assert.equal(shapeLine([], 10.4), "One part, 0:10");
  assert.equal(shapeLine(undefined, 0), "Nothing yet");
  assert.equal(shapeLine([{ name: "Verse", from: 0, to: 24 }, { name: "Verse", from: 24, to: 48 }, { name: "Chorus", from: 48, to: 72 }], 72),
    "Verse, Verse, Chorus, 1:12");
  const eight = Array.from({ length: 8 }, (_, i) => ({ name: "Verse", from: i, to: i + 1 }));
  assert.equal(shapeLine(eight, 8), "Verse, Verse, Verse, Verse, Verse, Verse, and 2 more, 0:08");
});

// GROW.7: Make it a song. Every proposal is the song's own blocks in a new order with the studio's intro, fill and
// ending, and chords and a starter beat only where the song has none.
import { PART_WORDS, partWords, proposeShapes, shapeHint, shapeParts, shapeReport } from "../shape.js";
import { SECTION_NAMES, MAX_TIME } from "../sections.js";
import { generateHarmony } from "../harmony.js";
import { grooveHits } from "../beats.js";

const BAR = 2.4;
const KEY = { tonic: 0, mode: "major" };
// One part: the hum (three bars) with chords and a straight beat under it.
const song = (extra = {}) => {
  const p = hum();
  p.harmony = generateHarmony(p, { key: KEY }).notes;
  p.drums = grooveHits("straight", { bpm: 100, bars: 3, from: 0 });
  return { ...p, ...extra };
};
const ideaOf = p => ideaBlock(p, { end: 7.2, tune: 5.9 });
const rel = (events, s) => events.filter(e => e.t >= s.from - 1e-3 && e.t < s.to - 1e-3).map(e => ({ ...e, t: Math.round((e.t - s.from) * 1000) / 1000 }));
const parts = x => x.project.sections.filter(s => !["Intro", "Outro"].includes(s.name));

test("one part: three shapes that differ, each the idea again with the studio's intro, fill and ending", () => {
  const p = song(), list = proposeShapes(p, { idea: ideaOf(p), key: KEY });
  assert.deepEqual(list.map(x => x.id), ["three", "short", "long"]);
  assert.deepEqual(list[0].blocks, ["Intro", IDEA_NAME, IDEA_NAME, IDEA_NAME, "Outro"]);
  assert.deepEqual(list[1].blocks, [IDEA_NAME, IDEA_NAME, "Outro"]);
  assert.deepEqual(list[2].blocks, ["Intro", IDEA_NAME, IDEA_NAME, IDEA_NAME, IDEA_NAME, "Outro"]);
  assert.equal(new Set(list.map(x => x.blocks.join())).size, list.length);
  assert.deepEqual(list[0].added, ["an intro", "a drum fill", "an ending"]);
  assert.deepEqual(list[1].added, ["an ending"]);
  assert.deepEqual(list[0].left, []);
  // The idea was written with the bar grid pinned, and the input is untouched.
  assert.deepEqual(list[0].project.grid, { origin: 0 });
  assert.equal(p.sections, undefined);
  assert.equal(p.notes.length, 5);
  // Three times round: a two-bar intro, then the tune three times, the last ending in the Outro's bar.
  const x = list[0], tune = p.notes.map(n => ({ ...n }));
  assert.equal(x.project.notes.length, 15);
  const starts = [2 * BAR, 5 * BAR, 8 * BAR];
  starts.forEach(at => assert.deepEqual(rel(x.project.notes, { from: at, to: at + 3 * BAR }), tune));
  assert.equal(x.seconds, 11 * BAR);
  assert.equal(shapeReport(x), "Added an intro, a drum fill and an ending.");
});

test("a proposal never writes a tune and keeps each block's chords and drums as they were", () => {
  const p = song(), block = { from: 0, to: 3 * BAR };
  const x = proposeShapes(p, { idea: ideaOf(p), key: KEY })[1];
  // Short and sweet: no intro, no fill: the first block is the song as it was, the second the same but for the ending's bar.
  assert.deepEqual(rel(x.project.notes, block), rel(p.notes, block));
  assert.deepEqual(rel(x.project.harmony, block), rel(p.harmony, block));
  assert.deepEqual(rel(x.project.drums, block), rel(p.drums, block));
  const second = { from: 3 * BAR, to: 5 * BAR }, two = { from: 0, to: 2 * BAR };
  assert.deepEqual(rel(x.project.harmony, second), rel(p.harmony, two));
  assert.deepEqual(rel(x.project.drums, second), rel(p.drums, two));
  // The ending's bar: the tune as sung, one chord held, the drums on one kick and snare.
  const outro = x.project.sections.at(-1);
  assert.deepEqual([outro.name, outro.from, outro.to], ["Outro", 12, 14.4]);
  assert.deepEqual(rel(x.project.drums, outro), [{ k: "kick", t: 0 }, { k: "snare", t: 0 }]);
  assert.ok(rel(x.project.harmony, outro).every(n => n.t === 0 && n.d === BAR));
  // Every melody note is one of the song's own, at a block's start plus its own time.
  for (const n of x.project.notes) assert.ok(p.notes.some(o => o.m === n.m && o.d === n.d && [0, 3 * BAR].some(at => Math.abs(o.t + at - n.t) < 1e-3)));
});

test("a part of one bar: its last time round is the ending, and the report says so", () => {
  const p = { bpm: 100, notes: [{ m: 60, t: 0, d: 0.5 }, { m: 64, t: 0.6, d: 0.5 }, { m: 67, t: 1.2, d: 1 }], harmony: [], voice2: [], drums: [] };
  const x = proposeShapes(p, { idea: ideaBlock(p, { end: 2.2, tune: 2.2 }), key: KEY })[0];
  assert.deepEqual(x.blocks, ["Intro", IDEA_NAME, IDEA_NAME, "Outro"]);
  assert.equal(x.project.notes.length, 9);
  assert.equal(x.added.at(-1), "an ending on the last time round");
  assert.deepEqual(rel(x.project.notes, x.project.sections.at(-1)), p.notes);
});

test("a song with a tune and no chords or drums gets the generators' own, and says so", () => {
  const p = hum(), x = proposeShapes(p, { idea: ideaOf(p), key: KEY, groove: "shuffle" })[1];
  assert.deepEqual(x.added, ["chords", "a beat", "an ending"]);
  const block = { from: 0, to: 2 * BAR };
  assert.deepEqual(rel(x.project.harmony, block), rel(generateHarmony({ ...p, grid: { origin: 0 } }, { key: KEY }).notes, block));
  assert.deepEqual(rel(x.project.drums, block), grooveHits("shuffle", { bpm: 100, bars: 2, from: 0 }));
  // With no tune there is nothing to write chords or an ending for: they are left out and named, never made up.
  const beat = { bpm: 100, notes: [], harmony: [], voice2: [], drums: grooveHits("straight", { bpm: 100, bars: 2, from: 0 }) };
  const y = proposeShapes(beat, { idea: ideaBlock(beat, { end: 4.8 }) })[0];
  assert.deepEqual(y.project.notes, []);
  assert.deepEqual(y.project.harmony, []);
  assert.ok(y.left.some(t => t.startsWith("No ending: ")));
  assert.match(shapeReport(y), /^Added an intro and a drum fill\. No ending: /);
});

test("what runs on after the ending in no block goes: a starter beat and a recording longer than the tune", () => {
  // One bar of tune at 120 bpm over a four-bar starter beat and an eight-second band recording, the block as sung.
  const p = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.4 }, { m: 64, t: 0.5, d: 0.4 }, { m: 67, t: 1.5, d: 0.4 }], harmony: [], voice2: [],
    drums: grooveHits("straight", { bpm: 120, bars: 4 }) };
  const idea = ideaBlock(p, { end: 8, tune: 1.9, asSung: true });
  assert.deepEqual([idea.from, idea.to], [0, 2]);
  for (const x of proposeShapes(p, { idea, key: KEY, lengths: { band: 8, voice: 1.9 } })) {
    const last = x.project.sections.at(-1);
    assert.equal(last.name, "Outro");
    assert.equal(x.seconds, last.to);
    for (const part of ["notes", "harmony", "voice2", "drums"]) assert.ok(x.project[part].every(e => e.t < x.seconds - 1e-3), x.id + ": " + part + " after the ending");
    // The band plays its first bar under each block and stops with the song; no recording is cut, only where it plays.
    const band = x.project.placed.band;
    assert.ok(band.every(c => c.at + c.to - c.from <= x.seconds + 1e-3), x.id + ": the band after the ending");
    assert.ok(band.every(c => c.from === 0 && c.to <= 2));
    assert.ok((x.project.placed.voice ?? [{ from: 0, to: 1.9, at: 0 }]).every(c => c.at + c.to - c.from <= x.seconds + 1e-3));
    // The ending's own bar is as Add ending leaves it: the tune, one kick and one snare.
    assert.deepEqual(rel(x.project.drums, last), [{ k: "kick", t: 0 }, { k: "snare", t: 0 }]);
    assert.deepEqual(rel(x.project.notes, last), p.notes);
  }
  // A song whose parts fill it loses nothing: the cut changes only what starts after the ending.
  const q = song(), y = proposeShapes(q, { idea: ideaOf(q), key: KEY, lengths: { voice: 7.2 } })[1];
  assert.equal(y.project.notes.length, 10);
});

test("two parts: verse, verse, chorus, and the recording's clips go with the blocks", () => {
  // Verse in bars 1-2, Chorus in bars 3-4, one recording over both.
  const notes = [0, 1, 2, 3].flatMap(b => [0, 0.6, 1.2, 1.8].map((x, i) => ({ m: (b < 2 ? 60 : 67) + i, t: Math.round((b * BAR + x) * 1000) / 1000, d: 0.5 })));
  const p = { bpm: 100, notes, harmony: [], voice2: [], drums: grooveHits("straight", { bpm: 100, bars: 4, from: 0 }), grid: { origin: 0 },
    sections: [{ name: "Verse", from: 0, to: 2 * BAR }, { name: "Chorus", from: 2 * BAR, to: 4 * BAR }] };
  const list = proposeShapes(p, { key: KEY, lengths: { voice: 4 * BAR } });
  assert.deepEqual(list.map(x => x.id), ["classic", "quick", "hook"]);
  assert.deepEqual(parts(list[0]).map(s => s.name), ["Verse", "Verse", "Chorus", "Verse", "Chorus", "Chorus"]);
  assert.deepEqual(parts(list[1]).map(s => s.name), ["Verse", "Chorus", "Verse", "Chorus", "Chorus"]);
  assert.deepEqual(parts(list[2]).map(s => s.name), ["Chorus", "Verse", "Chorus", "Verse", "Chorus"]);
  assert.equal(list[0].name, "Verse, Verse, Chorus");
  assert.equal(list[0].project.grid, undefined);
  for (const x of list) {
    // Each block plays its own two bars of the recording and its own tune.
    const clips = x.project.placed.voice, slots = parts(x);
    for (const s of slots) {
      const verse = s.name === "Verse", c = clips.find(k => k.at <= s.from + 1e-3 && k.at + (k.to - k.from) > s.from + 1e-3);
      assert.ok(c, "the recording plays at the start of " + s.name);
      assert.ok(Math.abs(c.from + (s.from - c.at) - (verse ? 0 : 2 * BAR)) < 1e-3, s.name + " plays its own bars of the recording");
      // The last chorus is cut by the ending's bar, so compare what the block holds.
      const own = rel(notes, verse ? p.sections[0] : p.sections[1]), got = rel(x.project.notes, s);
      assert.deepEqual(got, own.slice(0, got.length));
      assert.ok(got.length >= 4);
    }
    assert.ok(x.seconds <= MAX_TIME);
    assert.equal(x.project.sections.at(-1).name, "Outro");
  }
  // A part called Chorus is the chorus wherever it sits; three parts put the third in before the last choruses.
  const three = { ...p, sections: [{ name: "Chorus", from: 0, to: 2 * BAR }, { name: "Verse", from: 2 * BAR, to: 3 * BAR }, { name: "Bridge", from: 3 * BAR, to: 4 * BAR }] };
  assert.deepEqual(parts(proposeShapes(three, { key: KEY })[0]).map(s => s.name),
    ["Verse", "Verse", "Chorus", "Verse", "Chorus", "Bridge", "Chorus", "Chorus"]);
});

test("a shape that would not fit is not offered, and a song with its repeats is refused", () => {
  // 45 bpm: a bar is 5.33 s. 30 bars is 160 s: four times is past 600 s, three times fits.
  const bars = 30, bar = 240 / 45;
  const notes = Array.from({ length: bars }, (_, b) => ({ m: 60 + (b % 5), t: Math.round(b * bar * 1000) / 1000, d: 2 }));
  const p = { bpm: 45, notes, harmony: [], voice2: [], drums: [] };
  const list = proposeShapes(p, { idea: ideaBlock(p, { end: bars * bar - 1, tune: bars * bar - 1 }), key: KEY });
  assert.deepEqual(list.map(x => x.id), ["three", "short"]);
  for (const x of list) assert.ok(x.seconds <= MAX_TIME && x.project.notes.every(n => n.t <= MAX_TIME));
  const longer = { ...p, notes: Array.from({ length: 80 }, (_, b) => ({ m: 60 + (b % 5), t: Math.round(b * bar * 1000) / 1000, d: 2 })) };
  assert.throws(() => proposeShapes(longer, { idea: ideaBlock(longer, { end: 80 * bar - 1, tune: 80 * bar - 1 }), key: KEY }), /600 seconds/);
  assert.throws(() => shapeParts([{ name: "Verse", from: 0, to: 2 }, { name: "Verse", from: 2, to: 4 }]), /has its shape already/);
  assert.throws(() => shapeParts([{ name: "Verse", from: 0, to: 2 }, { name: "Intro", from: 2, to: 4 }, { name: "Chorus", from: 4, to: 6 }]), /between the song's parts/);
  assert.throws(() => proposeShapes(hum()), /nothing to shape/);
});

test("the parts of a song in plain words, and what to do next", () => {
  for (const name of [IDEA_NAME, ...SECTION_NAMES]) assert.ok(partWords(name).length > 20, name);
  assert.equal(Object.keys(PART_WORDS).length, SECTION_NAMES.length + 1);
  assert.equal(partWords("My own name"), "");
  assert.match(shapeHint([]), /Make it a song/);
  assert.match(shapeHint([{ name: "Verse", from: 0, to: 2 }, { name: "Verse", from: 2, to: 4 }, { name: "Outro", from: 4, to: 5 }]), /chorus/);
  assert.match(shapeHint([{ name: "Verse", from: 0, to: 2 }, { name: "Chorus", from: 2, to: 4 }]), /Listen through from the start/);
});

// One bar of tune at 120 bpm (a bar is 2 s) over a four-bar starter beat.
const oneBar = (extra = {}) => ({ bpm: 120, notes: [{ m: 60, t: 0, d: 0.4 }, { m: 64, t: 0.5, d: 0.4 }, { m: 67, t: 1.5, d: 0.4 }], harmony: [], voice2: [],
  drums: grooveHits("straight", { bpm: 120, bars: 4 }), ...extra });

test("nothing sounds after the time a shape says it ends: a held note stops at the ending's end", () => {
  const p = oneBar({ voice2: [{ m: 55, t: 1.5, d: 3 }] });
  for (const x of proposeShapes(p, { idea: ideaBlock(p, { end: 8, tune: 1.9, asSung: true }), key: KEY })) {
    assert.equal(x.blocks.at(-1), "Outro");
    assert.equal(x.seconds, x.project.sections.at(-1).to);
    for (const part of ["notes", "harmony", "voice2"]) assert.ok(x.project[part].every(n => n.t + n.d <= x.seconds + 1e-3), x.id + ": " + part + " rings past the end");
    // The held note is in every round, and only the ones that reach the end are shortened.
    const held = x.project.voice2;
    assert.equal(held.length, x.blocks.filter(b => b === IDEA_NAME).length + 1);
    assert.ok(held.every(n => Math.abs(n.d - Math.min(3, x.seconds - n.t)) < 1e-3));
  }
});

test("a song that has its ending already: what played after it in no block is left out, and that is said", () => {
  const p = oneBar({ sections: [{ name: "Verse", from: 0, to: 2 }, { name: "Outro", from: 2, to: 4 }] });
  const x = proposeShapes(p, { key: KEY, lengths: { band: 8 } }).find(s => s.id === "short");
  assert.deepEqual(x.blocks, ["Verse", "Verse", "Outro"]);
  assert.equal(x.seconds, 6);
  assert.ok(x.project.drums.every(h => h.t < 6 - 1e-3));
  assert.ok(x.project.placed.band.every(c => c.at + c.to - c.from <= 6 + 1e-3));
  assert.ok(x.left.includes("What played after the ending is left out"));
  assert.match(shapeReport(x), /What played after the ending is left out\.$/);
  // The Outro's own bar is the person's, as it was.
  const was = p.drums.filter(h => h.t >= 2 && h.t < 4).map(h => ({ ...h, t: h.t - 2 }));
  assert.deepEqual(rel(x.project.drums, x.project.sections.at(-1)), was);
  // With nothing after the ending, nothing is cut and nothing is said.
  const q = oneBar({ drums: p.drums.filter(h => h.t < 4), sections: p.sections });
  assert.deepEqual(proposeShapes(q, { key: KEY }).find(s => s.id === "short").left, []);
});

test("with no ending, a shape's length is where its last sound stops", () => {
  const p = oneBar({ notes: [], sections: [{ name: "Verse", from: 0, to: 2 }] });
  const x = proposeShapes(p).find(s => s.id === "short");
  assert.ok(x.left.some(t => t.startsWith("No ending: ")));
  assert.equal(x.blocks.at(-1), "Verse");
  assert.ok(x.seconds > x.project.sections.at(-1).to);
  assert.equal(x.seconds, Math.max(...x.project.drums.map(h => h.t)));
});

test("the person's recording in the last part is never cut by the ending: it is heard out over the held chord", () => {
  // A two-bar Verse whose take runs through both bars, with the tune as read only in the first.
  const p = oneBar({ sections: [{ name: "Verse", from: 0, to: 4 }] });
  const x = proposeShapes(p, { key: KEY, lengths: { voice: 4 } }).find(s => s.id === "short");
  assert.deepEqual(x.blocks, ["Verse", "Outro"]);
  assert.deepEqual(x.project.sections.at(-1), { name: "Outro", from: 4, to: 8 });
  assert.deepEqual(x.project.placed.voice, [{ from: 0, to: 4, at: 0 }, { from: 0, to: 4, at: 4 }]);
  assert.equal(x.added.at(-1), "an ending on the last time round");
  assert.equal(x.seconds, 8);
  // The chord is held to the end of the ending, and the drums stop on its first beat.
  const chord = x.project.harmony.filter(n => n.t >= 4 - 1e-3);
  assert.ok(chord.length >= 3 && chord.every(n => n.t === 4 && n.d === 4));
  assert.deepEqual(rel(x.project.drums, x.project.sections.at(-1)), [{ k: "kick", t: 0 }, { k: "snare", t: 0 }]);
  // A recorded layer counts as the voice does; a generated band does not hold the ending open and stops with it.
  const y = proposeShapes(p, { key: KEY, lengths: { "layer-a": 3.5, band: 4 } }).find(s => s.id === "short");
  assert.deepEqual(y.project.sections.at(-1), { name: "Outro", from: 4, to: 8 });
  const z = proposeShapes(p, { key: KEY, lengths: { band: 4 } }).find(s => s.id === "short");
  assert.deepEqual(z.project.sections.at(-1), { name: "Outro", from: 4, to: 6 });
  assert.ok(z.project.placed.band.every(c => c.at + c.to - c.from <= 6 + 1e-3));
});

test("a speed whose bar is not a whole millisecond: every shape still gets its ending", () => {
  for (const bpm of [90, 100, 140, 87]) for (const L of [2.7, 3.2, 4.1]) {
    const p = { format: "tandem-project", version: 1, bpm, instrument: "piano", notes: [{ m: 69, t: 0, d: 0.1 }, { m: 71, t: 0.5, d: 0.3 }], harmony: [], drums: [] };
    const idea = ideaBlock(p, { end: L, tune: L });
    for (const s of proposeShapes(p, { idea, key: { tonic: 0, mode: "major" }, lengths: { voice: L } })) {
      assert.equal(s.blocks[s.blocks.length - 1], "Outro", `${bpm} BPM, ${L} s, ${s.name}: ${s.left.join("; ")}`);
      assert.deepEqual(s.left, []);
    }
  }
});

test("a hum that is all before the first bar line is refused, not repeated as an empty block", () => {
  // Review of #185: 100 BPM, two notes just before the bar line at 2.4 s and a take running on past it. The idea block
  // starts at that bar line, so it holds none of the tune: every shape would repeat an empty block with the tune inside
  // the Intro. Make it a song says why instead.
  const notes = [{ m: 57, t: 1.822, d: 0.226 }, { m: 67, t: 1.824, d: 0.69 }];
  const p = { bpm: 100, notes, drums: [], harmony: [], voice2: [], sections: [], placed: null };
  const idea = ideaBlock(p, { end: 2.7985, tune: 2.514 });
  assert.ok(notes.every(n => n.t < idea.from), "the tune is before the block");
  assert.throws(() => proposeShapes(p, { idea, key: KEY, lengths: { voice: 2.7985 } }), /before the first bar/);
});

test("a hum whose notes are all before the first bar line but whose recording sings on is not refused", () => {
  // Review of #189: the notes are a pickup, but the voice (or a layer) plays on for bars inside the block. The block
  // holds that recording, so it is repeated as before, not refused with advice to sing on.
  const notes = [{ m: 57, t: 1.822, d: 0.226 }, { m: 67, t: 1.824, d: 0.69 }];
  const p = { bpm: 100, notes, drums: [], harmony: [], voice2: [], sections: [], placed: null };
  for (const lengths of [{ voice: 20 }, { voice: 2.7985, "layer-a": 20 }]) {
    const idea = ideaBlock(p, { end: 20, tune: 2.514 });
    assert.equal(idea.bars, 8, "an 8-bar block");
    const shapes = proposeShapes(p, { idea, key: KEY, lengths, heard: lengths });
    assert.ok(shapes.length > 0, JSON.stringify(lengths));
  }
});

test("a recording that runs on less than a beat past the bar line does not count as the block's", () => {
  // A take's tail 0.4 s past the bar line (a beat is 0.6 s at 100 BPM) is not something sung in the block.
  const notes = [{ m: 57, t: 1.822, d: 0.226 }, { m: 67, t: 1.824, d: 0.69 }];
  const p = { bpm: 100, notes, drums: [], harmony: [], voice2: [], sections: [], placed: null };
  const idea = ideaBlock(p, { end: 2.7985, tune: 2.514 });
  const lengths = { voice: 2.7985, band: 2.9 };
  assert.throws(() => proposeShapes(p, { idea, key: KEY, lengths, heard: lengths }), /before the first bar/);
});

test("a muted take's silent tail past the bar line does not make the block the take's", () => {
  // Review of #189 round 2: a hum's voice is muted by default and runs on past its last note until Stop. Heard or
  // not, it is in lengths (Repeat carries its clips); only a recording the mix lets through counts.
  const notes = [{ m: 57, t: 1.822, d: 0.226 }, { m: 67, t: 1.824, d: 0.69 }];
  const p = { bpm: 100, notes, drums: [], harmony: [], voice2: [], sections: [], placed: null };
  for (const seconds of [3.0, 3.4, 4.0]) {
    const idea = ideaBlock(p, { end: seconds, tune: 2.514 });
    assert.throws(() => proposeShapes(p, { idea, key: KEY, lengths: { voice: seconds } }), /before the first bar/, String(seconds));
    assert.throws(() => proposeShapes(p, { idea, key: KEY, lengths: { voice: seconds }, heard: {} }), /before the first bar/, String(seconds));
  }
});

// GROW.6a: Add a new part. 120 bpm: a bar is 2 s. A two-bar Verse (0..4) with a melody, chords, a beat in each bar (a
// different hi-hat in bar 2, so the bar before the new part is the one carried on) and a recording placed whole.
import { addPart, newPartName, PART_BARS } from "../shape.js";
const verse = (extra = {}) => ({
  bpm: 120, grid: { origin: 0 },
  notes: [{ m: 60, t: 0, d: 1 }, { m: 62, t: 2, d: 1 }, { m: 64, t: 3, d: 1.5 }],
  harmony: [{ m: 48, t: 0, d: 2 }, { m: 52, t: 0, d: 2 }, { m: 43, t: 2, d: 2 }],
  voice2: [],
  drums: [{ k: "kick", t: 0 }, { k: "snare", t: 1 }, { k: "kick", t: 2 }, { k: "hat", t: 2.5, v: 0.6 }, { k: "snare", t: 3 }, { k: "hat", t: 3.73 }],
  sections: [{ name: "Verse", from: 0, to: 4 }],
  ...extra,
});

test("a new part is an empty block of whole bars after the chosen one, with the bar before's beat carried on", () => {
  const r = addPart(verse(), 0, { bars: 4 });
  assert.deepEqual(r.sections, [{ name: "Verse", from: 0, to: 4 }, { name: "Chorus", from: 4, to: 12 }]);
  assert.equal(r.index, 1);
  // The melody and the chords are not written into it: an empty block is never filled with notes nobody sang.
  assert.deepEqual(r.notes.filter(n => n.t >= 4), []);
  // The tune's last note was held past 4 s: it stops at the block's start.
  assert.deepEqual(r.notes.at(-1), { m: 64, t: 3, d: 1 });
  assert.deepEqual(r.harmony, verse().harmony);
  // Bar 2's hits (2.5 hat with its level, the off-step 3.73 hat too) in each of the four new bars.
  const bar2 = [{ k: "kick", t: 0 }, { k: "hat", t: 0.5, v: 0.6 }, { k: "snare", t: 1 }, { k: "hat", t: 1.73 }];
  for (let b = 0; b < 4; b++) {
    const start = 4 + 2 * b, got = r.drums.filter(h => h.t >= start - 1e-6 && h.t < start + 2 - 1e-6).map(h => ({ ...h, t: Math.round((h.t - start) * 1000) / 1000 }));
    assert.deepEqual(got, bar2, "bar " + b);
  }
  assert.equal(r.beat, true);
  assert.equal(r.chords, 0);
  assert.deepEqual(r.grid, { origin: 0 });
});

test("what came after the chosen block moves later by the new part, recordings with it", () => {
  const p = verse({
    notes: [{ m: 60, t: 0, d: 1 }, { m: 67, t: 4, d: 1 }],
    sections: [{ name: "Verse", from: 0, to: 4 }, { name: "Verse", from: 4, to: 8 }],
  });
  const r = addPart(p, 0, { bars: 4, lengths: { voice: 8 } });
  assert.deepEqual(r.sections.map(s => [s.name, s.from, s.to]), [["Verse", 0, 4], ["Chorus", 4, 12], ["Verse", 12, 16]]);
  assert.deepEqual(r.notes, [{ m: 60, t: 0, d: 1 }, { m: 67, t: 12, d: 1 }]);
  // The voice played whole from zero; now its second half plays after the new part, which is silent.
  assert.deepEqual(r.placed, { voice: [{ from: 0, to: 4, at: 0 }, { from: 4, to: 8, at: 12 }] });
});

test("the chords of another block can be copied in, round again to fill the new part", () => {
  const r = addPart(verse(), 0, { bars: 4, chordsFrom: 0 });
  // The Verse's 4 s of chords twice over the 8 s part.
  const inPart = r.harmony.filter(n => n.t >= 4).map(n => [n.m, n.t, n.d]);
  assert.deepEqual(inPart, [[48, 4, 2], [52, 4, 2], [43, 6, 2], [48, 8, 2], [52, 8, 2], [43, 10, 2]]);
  assert.equal(r.chords, 6);
  // From a block longer than the part, the chords are cut at the part's end.
  const long = addPart(verse({ harmony: [{ m: 48, t: 0, d: 20 }], sections: [{ name: "Verse", from: 0, to: 20 }] }), 0, { bars: 4, chordsFrom: 0 });
  assert.deepEqual(long.harmony.filter(n => n.t >= 20), [{ m: 48, t: 20, d: 8 }]);
  // A block with no chords is said, not filled with nothing.
  assert.throws(() => addPart(verse({ harmony: [] }), 0, { bars: 4, chordsFrom: 0 }), /no chords/);
});

test("the chords are copied from where the block was, a block after the new part included", () => {
  const p = verse({
    harmony: [{ m: 48, t: 0, d: 2 }, { m: 50, t: 4, d: 4 }],
    sections: [{ name: "Verse", from: 0, to: 4 }, { name: "Chorus", from: 4, to: 8 }],
  });
  const r = addPart(p, 0, { bars: 4, chordsFrom: 1 });
  assert.equal(r.sections[1].name, "Bridge");
  // The Chorus's chord at 4 s is now at 12 s, and its copy fills the new part from 4 s, twice.
  assert.deepEqual(r.harmony.map(n => [n.m, n.t, n.d]), [[48, 0, 2], [50, 4, 4], [50, 8, 4], [50, 12, 4]]);
});

test("with no beat in the bar before, the new part has none, and the menu's lengths are 4 and 8 bars", () => {
  const r = addPart(verse({ drums: [] }), 0, { bars: 8 });
  assert.deepEqual(r.drums, []);
  assert.equal(r.beat, false);
  assert.equal(r.sections[1].to, 20);
  assert.deepEqual(PART_BARS, [4, 8]);
  assert.throws(() => addPart(verse(), 0, { bars: 3 }), /4 or 8 bars/);
});

test("a new part's name is the first of Chorus, Bridge and Verse the song does not have", () => {
  assert.equal(newPartName([{ name: "Verse" }]), "Chorus");
  assert.equal(newPartName([{ name: "Verse" }, { name: "Chorus" }]), "Bridge");
  assert.equal(newPartName([{ name: "Chorus" }, { name: "Bridge" }]), "Verse");
  assert.equal(newPartName([{ name: "Verse" }, { name: "Chorus" }, { name: "Bridge" }]), "Chorus");
  assert.equal(addPart(verse(), 0, { bars: 4, name: "Solo" }).sections[1].name, "Solo");
});

test("a new part is refused off the bar grid, past 600 s or the section limit, and pins an unpinned grid", () => {
  assert.throws(() => addPart(verse({ sections: [{ name: "Verse", from: 0, to: 3.5 }] }), 0, { bars: 4 }), /bar line/);
  assert.throws(() => addPart(verse({ sections: [{ name: "Verse", from: 0, to: 596 }] }), 0, { bars: 4 }), /600 seconds/);
  assert.throws(() => addPart(verse(), 3, { bars: 4 }), /no such|section/i);
  const { grid, ...free } = verse();
  assert.ok(addPart(free, 0, { bars: 4 }).grid);
});

test("parts added one after another at a speed whose bar is not a whole number of milliseconds stay on the bar lines", () => {
  // 137 bpm: a bar is 1.75182... s, so four bars rounded to the millisecond drift off the grid if their lengths are added up.
  const bar = 240 / 137;
  let p = { bpm: 137, grid: { origin: 0 }, notes: [], harmony: [], voice2: [], drums: [], sections: [{ name: "Verse", from: 0, to: 7.007 }] };
  for (let k = 1; k <= 12; k++) {
    p = { ...p, ...addPart(p, p.sections.length - 1, { bars: 4, name: "P" + k }) };
    const last = p.sections.at(-1);
    assert.ok(Math.abs(last.to - (k + 1) * 4 * bar) <= 0.001, `part ${k} ends at ${last.to}, not on bar ${(k + 1) * 4}`);
  }
});

test("a drum hit played just before the next block's first beat moves with that block", () => {
  const p = {
    bpm: 120, grid: { origin: 0 }, notes: [], harmony: [], voice2: [],
    drums: [{ k: "kick", t: 0 }, { k: "kick", t: 2 }, { k: "kick", t: 3.995 }, { k: "snare", t: 5 }],
    sections: [{ name: "Verse", from: 0, to: 4 }, { name: "Chorus", from: 4, to: 8 }],
  };
  const r = addPart(p, 0, { bars: 2 * 2 });
  const kicks = r.drums.filter(h => h.k === "kick").map(h => h.t);
  assert.ok(kicks.includes(11.995), "the early kick is moved with the Chorus");
  assert.ok(!kicks.includes(3.995), "the early kick is not left before the new part");
  assert.equal(kicks.filter(t => Math.abs(t - 4) < 0.02).length, 1, "the new part's first beat has one kick, the one carried on");
  assert.ok(kicks.includes(4), "the bar before's kick is carried on");
});
