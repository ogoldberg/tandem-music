// GROW.1: bars.js owns the bar grid. A pinned grid wins over the guess and does not move when notes are added or moved;
// without one the guess is FIX.3's, unchanged (tests/groove.test.mjs and e2e/test_bar_grid.py); every module's bar
// length comes from bars.js; a project without the new fields saves byte for byte as before.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as bars from "../bars.js";
import { BEATS_PER_BAR, barSeconds, beatSeconds, barOrigin, barGrid, barNumber, cleanGrid, snapToBar, barsBetween, pickup, songBars, pinnedSpeeds, pinnedSpeedText, speedChange, fileTempo, fileGrid } from "../bars.js";
import * as groove from "../groove.js";
import * as beats from "../beats.js";
import * as harmony from "../harmony.js";
import * as phrases from "../phrases.js";
import * as exercises from "../exercises.js";
import * as take from "../take.js";
import { snapToBeat } from "../sections.js";
import { applyActions } from "../actions.js";
import { projectFromState, checkUses, KNOWN_USES, NEWER_TANDEM, usesOf } from "../versions.js";

const read = f => readFileSync(new URL("../" + f, import.meta.url), "utf8");
const BPM = 100; // a 0.6 s beat, a 2.4 s bar
// FIX.3's free-time tune: the beat the notes agree on falls at 1.37 s, with a half-beat pickup at 1.07 s before it.
const FREE = [{ m: 67, t: 1.07, d: 0.25 }, ...[60, 62, 64, 65, 67, 65, 64, 62, 60, 64, 67, 72].map((m, i) => ({ m, t: Math.round((1.37 + i * 0.6) * 1000) / 1000, d: 0.5 }))];

test("4/4 and the bar and beat lengths", () => {
  assert.equal(BEATS_PER_BAR, 4);
  assert.equal(barSeconds(100), 2.4);
  assert.equal(beatSeconds(120), 0.5);
  assert.throws(() => barSeconds(0), /Set a tempo first/);
  assert.throws(() => barSeconds(undefined, "Set a tempo before X."), /Set a tempo before X/);
});

test("every module's bar length comes from bars.js", () => {
  // The one declaration of the beats in a bar is bars.js's; the modules that export it re-export bars.js's.
  for (const f of ["groove.js", "beats.js", "harmony.js", "phrases.js", "exercises.js", "take.js", "sections.js", "steps.js", "actions.js", "index.html"]) {
    const src = read(f);
    assert.doesNotMatch(src, /(const|let|var)\s+BEATS_PER_BAR\s*=/, `${f} declares its own bar`);
    assert.doesNotMatch(src, /\bfunction\s+(barOrigin|beatOrigin)\b/, `${f} works out the bar grid itself`);
  }
  assert.match(read("bars.js"), /export const BEATS_PER_BAR = 4;/);
  for (const m of [beats, harmony, phrases, exercises, take]) assert.equal(m.BEATS_PER_BAR, bars.BEATS_PER_BAR);
  assert.equal(groove.barOrigin, bars.barOrigin);
  assert.equal(groove.ZERO_GRID_SHARE, bars.ZERO_GRID_SHARE);
  for (const f of ["groove.js", "beats.js", "harmony.js", "phrases.js", "exercises.js", "take.js", "sections.js", "steps.js", "actions.js"]) {
    assert.match(read(f), /from "\.\/bars\.js"/, `${f} does not use bars.js`);
  }
  // The lengths they give are bars.js's.
  assert.equal(beats.barSeconds(96), barSeconds(96));
  assert.equal(exercises.exerciseStart(5, 100), 9.6); // the first whole bar at least a bar after 5 s
  assert.equal(snapToBeat(0.95, 100), 1.2);
  assert.throws(() => snapToBeat(1, 0), /Set a tempo before marking sections/);
  assert.throws(() => phrases.copyPhraseToEnd([{ m: 60, t: 0, d: 1 }], { start: 0, end: 1, indices: [0] }, { bpm: 0 }), /Set a tempo before editing phrases/);
  assert.throws(() => beats.grooveHits("straight", { bpm: 0, bars: 1 }), /Set a tempo before adding a beat/);
});

test("a free-time origin and its pickup", () => {
  const p = { bpm: BPM, notes: FREE, drums: [] };
  assert.equal(barOrigin(p), 1.37);
  assert.deepEqual(barGrid(p), { origin: 1.37, bar: 2.4, beat: 0.6, pinned: false });
  // The first note is half a beat before the first downbeat: a pickup, and the song's first bar starts after it.
  assert.equal(pickup(p), 0.3);
  assert.deepEqual(songBars(p, FREE.at(-1).t + 0.5), { start: 1.37, bars: 3 });
  // On the grid from zero, a song that starts on its first beat has no pickup.
  const zero = { bpm: BPM, notes: [0, 0.6, 1.2, 1.8, 2.4].map(t => ({ m: 60, t, d: 0.5 })), drums: [] };
  assert.equal(barOrigin(zero), 0);
  assert.equal(pickup(zero), 0);
  assert.deepEqual(songBars(zero, 2.9), { start: 0, bars: 2 });
  // A first note more than a beat before the bar line is not a pickup: the song starts on the bar line before it.
  const late = { bpm: BPM, notes: [{ m: 60, t: 1.2, d: 0.5 }, { m: 62, t: 2.4, d: 0.5 }], drums: [], grid: { origin: 0 } };
  assert.equal(pickup(late), 0);
  assert.deepEqual(songBars(late, 2.9), { start: 0, bars: 2 });
  assert.deepEqual(songBars({ bpm: BPM, notes: [], drums: [] }, 0), { start: 0, bars: 1 });
});

test("bar numbers allow for rounding on a downbeat", () => {
  const bpm = 90, g = barGrid({ bpm, grid: { origin: 0 } });
  const downbeats = [0, 1, 2].map(i => Math.round(i * barSeconds(bpm) * 1e6) / 1e6);
  assert.deepEqual(downbeats.map(t => barNumber(t, g)), [1, 2, 3]);
  assert.equal(barNumber(downbeats[2] - 0.00001, g), 2);
});

test("bar numbers start at 1 even before the origin", () => {
  const g = barGrid({ bpm: 90, grid: { origin: 1.37 } });
  assert.equal(barNumber(0, g), 1);
  assert.equal(barNumber(1.36, g), 1);
});

test("whole-bar snapping and counting", () => {
  const g = { origin: 1.37, bar: 2.4 };
  assert.equal(snapToBar(1.37, g), 1.37);
  assert.equal(snapToBar(2.5, g), 1.37);
  assert.equal(snapToBar(2.6, g), 3.77);
  assert.equal(snapToBar(9, g), 8.57);
  // Never before the first bar line: the time before it is a lead-in.
  assert.equal(snapToBar(0, g), 1.37);
  assert.equal(barsBetween(1.37, 8.57, g), 3);
  assert.equal(barsBetween(1.37, 2.5, g), 0);
  assert.equal(barsBetween(1.37, 2.6, g), 1);
  assert.equal(barsBetween(5, 1, g), 0);
});

test("a pinned grid wins over the guess, and an added or moved note does not move the bar lines", () => {
  const pinned = { bpm: BPM, notes: FREE, drums: [], grid: { origin: 1.37 } };
  assert.deepEqual(barGrid(pinned), { origin: 1.37, bar: 2.4, beat: 0.6, pinned: true });
  // Without the pin these edits move the guessed grid; with it they do not.
  const edits = [
    FREE.map(n => ({ ...n, t: Math.round((n.t + 0.27) * 1000) / 1000 })),
    // A note added a beat before the first downbeat: the guess moves the bar lines a beat earlier.
    [{ m: 60, t: 0.77, d: 0.3 }, ...FREE],
    FREE.map(n => ({ ...n, t: Math.round((n.t + 0.13) * 1000) / 1000 })),
  ];
  for (const notes of edits) {
    assert.notEqual(barOrigin({ bpm: BPM, notes, drums: [] }), 1.37, "the edit should move the guessed grid");
    assert.equal(barOrigin({ ...pinned, notes }), 1.37);
  }
  // Even an empty song keeps it.
  assert.equal(barOrigin({ bpm: BPM, notes: [], drums: [], grid: { origin: 0.4 } }), 0.4);
  // Quantize, chords and the chat's starter beat follow the pin.
  const shifted = edits[0];
  const q = groove.quantizeProject({ bpm: BPM, notes: shifted, drums: [], grid: { origin: 1.37 } }, { division: 1 });
  for (const n of q.notes) {
    const x = (n.t - 1.37) / 0.6;
    assert.ok(Math.abs(x - Math.round(x)) < 1e-6, `${n.t} is off the pinned beat`);
  }
  const h = harmony.generateHarmony({ bpm: BPM, notes: shifted, drums: [], grid: { origin: 1.37 } }, { style: "chords", key: { tonic: 0, mode: "major" } });
  const chordStarts = [...new Set(h.notes.map(n => n.t))];
  for (const t of chordStarts) {
    const x = (t - 1.37) / 2.4;
    assert.ok(Math.abs(x - Math.round(x)) < 1e-6, `a chord at ${t} is off the pinned bars`);
  }
  const unpinned = harmony.generateHarmony({ bpm: BPM, notes: shifted, drums: [] }, { style: "chords", key: { tonic: 0, mode: "major" } });
  assert.notDeepEqual([...new Set(unpinned.notes.map(n => n.t))], chordStarts);
  const song = { bpm: BPM, notes: shifted, drums: [], harmony: [], voice2: [], grid: { origin: 1.37 } };
  assert.equal(applyActions(song, [{ type: "add_beat", groove: "straight", bars: 2 }]), 1);
  assert.equal(song.drums.find(d => d.k === "kick").t, 1.37);
});

test("cleanGrid takes an origin inside the first bar only", () => {
  assert.equal(cleanGrid(null, BPM), null);
  assert.equal(cleanGrid(undefined, BPM), null);
  assert.deepEqual(cleanGrid({ origin: 0 }, BPM), { origin: 0 });
  assert.deepEqual(cleanGrid({ origin: 1.3700000004 }, BPM), { origin: 1.37 });
  for (const bad of [{}, { origin: -0.1 }, { origin: 2.4 }, { origin: 3 }, { origin: "1" }, { origin: NaN }, { origin: 1, extra: 1 }, [], 1, "x"]) {
    assert.throws(() => cleanGrid(bad, BPM), /bar grid/, JSON.stringify(bad));
  }
  assert.throws(() => barOrigin({ bpm: BPM, notes: [], drums: [], grid: { origin: 5 } }), /within the first bar/);
});

test("a file's grid is checked at the tempo it will play at (FIX.12)", () => {
  assert.deepEqual([20, 45, 100, 220, 400, "90", undefined, "x"].map(fileTempo), [45, 45, 100, 220, 220, 90, 100, 100]);
  // At 20 beats a minute a bar is 12 s, but the song plays at 45, where it is 5.33 s.
  assert.throws(() => fileGrid({ origin: 7 }, 20), e => e.message === "This song's bars are set for 20 beats a minute, and Tandem "
    + "plays 45 to 220. At 45 they would not start within the first bar.");
  assert.deepEqual(fileGrid({ origin: 5 }, 20), { origin: 5 });
  // At 400 a bar is 0.6 s; the song plays at 220, where it is 1.09 s.
  assert.deepEqual(fileGrid({ origin: 0.8 }, 400), { origin: 0.8 });
  assert.throws(() => fileGrid({ origin: 1.2 }, 400), /within the first bar/);
  // Inside the range, and for a grid that is wrong at any tempo, the message is cleanGrid's.
  assert.throws(() => fileGrid({ origin: 2.4 }, 100), e => e.message === "The bar grid must start within the first bar");
  assert.throws(() => fileGrid({ origin: -1 }, 20), e => e.message === "The bar grid must start at 0 seconds or later");
  assert.equal(fileGrid(null, 20), null);
  // What is accepted, barOrigin reads at the tempo the song then has.
  for (const [origin, bpm] of [[5, 20], [0.8, 400], [1.37, 100]]) {
    assert.equal(barOrigin({ bpm: fileTempo(bpm), notes: [], drums: [], grid: fileGrid({ origin }, bpm) }), origin);
  }
});

test("with the grid pinned the speed can only be doubled or halved", () => {
  const p = { bpm: 100, grid: { origin: 1.37 } };
  assert.equal(pinnedSpeeds({ bpm: 100 }), null);
  assert.equal(pinnedSpeedText({ bpm: 100 }), "");
  assert.deepEqual(pinnedSpeeds(p), [50, 200]);
  assert.equal(pinnedSpeedText(p), "The song's bars are pinned, so its speed can only be doubled or halved: 50 or 200 beats a minute.");
  assert.deepEqual(pinnedSpeeds({ bpm: 120, grid: { origin: 0 } }), [60]);
  assert.deepEqual(pinnedSpeeds({ bpm: 200, grid: { origin: 0 } }), [100]);
  // Not pinned: any speed, and no grid key is added.
  assert.deepEqual(speedChange({ bpm: 100 }, 93), { bpm: 93 });
  assert.throws(() => speedChange(p, 93), /only be doubled or halved: 50 or 200/);
  assert.deepEqual(speedChange(p, 50), { bpm: 50, grid: { origin: 1.37 } });
  // Doubled, a bar is 1.2 s long, so the origin comes inside it, on the same bar lines.
  assert.deepEqual(speedChange(p, 200), { bpm: 200, grid: { origin: 0.17 } });
  assert.deepEqual(speedChange(p, 100), { bpm: 100, grid: { origin: 1.37 } });
  // The chat's set_tempo is refused with the reason while pinned, and changes nothing.
  const song = { bpm: 100, notes: [], drums: [], grid: { origin: 1.37 } }, problems = [];
  assert.equal(applyActions(song, [{ type: "set_tempo", bpm: 120 }], { problems }), 0);
  assert.equal(song.bpm, 100);
  assert.match(problems[0].message, /only be doubled or halved/);
  assert.equal(applyActions(song, [{ type: "set_tempo", bpm: 200 }]), 1);
  assert.deepEqual([song.bpm, song.grid], [200, { origin: 0.17 }]);
  const free = { bpm: 100, notes: [], drums: [] };
  applyActions(free, [{ type: "set_tempo", bpm: 120 }]);
  assert.deepEqual(free, { bpm: 120, notes: [], drums: [] });
});

test("a project without the new fields saves byte for byte as before, and one with a grid says it uses it", () => {
  // The fixture was written by the versions.js of the commit before GROW.1.
  const fixture = readFileSync(new URL("./fixtures/grid-none.json", import.meta.url), "utf8");
  const base = { band: null, timbre: null, voice2_sung: null, takes: null, grid: null };
  const empty = projectFromState({ bpm: 100, instrument: "piano", melody_locked: true, notes: [], drums: [], harmony: [], harmony_instrument: "piano", voice2: [], voice2_instrument: "piano", mix: {}, layers: [], sections: [], lyrics: "", genre: null, ...base });
  const state = { bpm: 96, instrument: "flute", melody_locked: true,
    notes: [{ m: 67, t: 1.07, d: 0.25 }, { m: 60, t: 1.37, d: 0.5 }, { m: 64, t: 1.97, d: 0.5 }],
    drums: [{ k: "kick", t: 1.37 }, { k: "snare", t: 1.97 }],
    harmony: [{ m: 48, t: 1.37, d: 2.4 }], harmony_instrument: "piano",
    voice2: [{ m: 64, t: 1.37, d: 0.5 }], voice2_instrument: "strings",
    layers: [{ id: "l1", name: "Layer 1", seconds: 4, into: null }],
    sections: [{ name: "Verse", from: 1.37, to: 3.77 }],
    lyrics: "la la la", genre: "folk", mix: { drums: { level: -3 } }, ...base };
  assert.equal(JSON.stringify({ empty, song: projectFromState(state) }, null, 1) + "\n", fixture);
  const pinned = projectFromState({ ...state, grid: { origin: 1.37 } });
  assert.deepEqual(pinned.grid, { origin: 1.37 });
  assert.deepEqual(pinned.uses, ["grid"]);
  assert.deepEqual(usesOf(state), []);
  // GROW.3: a placed recording is written with `uses` naming it; an empty placement is not written.
  const voice = [{ from: 0, to: 4, at: 0 }, { from: 2, to: 6, at: 4 }];
  const placed = projectFromState({ ...state, placed: { voice } });
  assert.deepEqual([placed.placed, placed.uses], [{ voice }, ["placed"]]);
  assert.deepEqual(projectFromState({ ...state, grid: { origin: 1 }, placed: { voice } }).uses, ["grid", "placed"]);
  for (const none of [null, {}]) assert.equal(JSON.stringify(projectFromState({ ...state, placed: none })), JSON.stringify(projectFromState(state)));
});

test("a file whose uses names a feature this Tandem does not know is refused", () => {
  // GROW.3 added placed.
  assert.deepEqual(KNOWN_USES, ["grid", "placed"]);
  assert.deepEqual(checkUses(undefined), []);
  assert.deepEqual(checkUses(["grid"]), ["grid"]);
  assert.deepEqual(checkUses(["placed"]), ["placed"]);
  for (const newer of [["comp-src"], ["grid", "comp-src"]]) assert.throws(() => checkUses(newer), e => e.message === NEWER_TANDEM);
  assert.equal(NEWER_TANDEM, "This song was made with a newer Tandem. Update, then open it again.");
  for (const bad of ["grid", [1], {}]) assert.throws(() => checkUses(bad), /uses must be a list/);
  // The backend knows the same names.
  const backend = read("tandem_backend.py").match(/^KNOWN_USES=\(([^)]*)\)/m);
  assert.ok(backend, "tandem_backend.py has no KNOWN_USES");
  assert.deepEqual([...backend[1].matchAll(/"([^"]+)"/g)].map(m => m[1]), [...KNOWN_USES]);
});

// HUM.2: a score is written from a bar line, not from zero seconds.
test("fromBarLine moves a free-time song so its first bar line is at zero, with a bar for a pickup (HUM.2)", async () => {
  const { fromBarLine } = await import("../bars.js");
  const bpm = 87, beat = 60 / bpm, bar = 4 * beat;
  const on = (lead, beats) => beats.map(b => ({ m: 60, t: +(lead + b * beat).toFixed(6), d: +(beat * 0.9).toFixed(6) }));
  // A song on the grid from zero is the same object: nothing to move.
  const zero = { bpm, notes: on(0, [0, 1, 2, 3, 4, 5, 6, 7]), drums: [] };
  assert.equal(fromBarLine(zero).project, zero);
  assert.equal(fromBarLine(zero).offset, 0);
  // Sung 0.83 s in, in free time: the first note is the first beat of bar 1.
  const free = { bpm, notes: on(0.83, [0, 1, 2, 3, 4, 5, 6, 7]), harmony: [{ m: 48, t: 0.83, d: bar }], drums: [{ k: "kick", t: 0.83 }] };
  const moved = fromBarLine(free);
  assert.ok(Math.abs(moved.offset - 0.83) < 1e-6, `offset ${moved.offset}`);
  assert.ok(Math.abs(moved.project.notes[0].t) < 1e-6);
  assert.ok(Math.abs(moved.project.notes[4].t - bar) < 1e-5);
  assert.ok(Math.abs(moved.project.harmony[0].t) < 1e-6);
  assert.ok(Math.abs(moved.project.drums[0].t) < 1e-6);
  assert.equal(free.notes[0].t, 0.83, "the project itself is not changed");
  // A pinned grid with a pickup before it: the pickup is in a bar of its own before bar 1, so nothing starts before zero.
  const origin = 1.2, pinned = { bpm, grid: { origin }, notes: [{ m: 60, t: origin - beat / 2, d: beat / 2 }, ...on(origin, [0, 1, 2, 3])] };
  const withPickup = fromBarLine(pinned);
  assert.ok(Math.abs(withPickup.offset - (origin - bar)) < 1e-6, `offset ${withPickup.offset}`);
  assert.ok(Math.abs(withPickup.project.notes[0].t - (bar - beat / 2)) < 1e-5);
  assert.ok(Math.abs(withPickup.project.notes[1].t - bar) < 1e-5);
  assert.deepEqual(withPickup.project.grid, { origin: 0 });
  assert.ok(withPickup.project.notes.every(n => n.t >= 0));
});

test("a first note a little off the beat the rest agree on still starts bar 1 (HUM.2)", () => {
  // The first note has a clean start at zero; every later one is read 70 ms late (a slide into each note).
  const beat = 0.6, notes = [0, 2, 4, 6, 8, 9, 10, 11, 12].map((b, i) => ({ m: 60, t: i ? +(b * beat + 0.07).toFixed(3) : 0, d: 0.5 }));
  const origin = barOrigin({ bpm: 100, notes, drums: [] });
  assert.ok(Math.abs(origin - 0.07) < 1e-6, `bar 1 starts at ${origin}, not two beats later`);
  // A real pickup, less than a beat before the downbeat, is still a pickup.
  const pickupTune = [{ m: 60, t: 1.0, d: 0.2 }, ...[0, 1, 2, 3, 4, 5, 6, 7].map(b => ({ m: 62, t: +(1.3 + b * beat).toFixed(3), d: 0.5 }))];
  assert.ok(Math.abs(barOrigin({ bpm: 100, notes: pickupTune, drums: [] }) - 1.3) < 1e-6);
});

test("a first note just after a beat that falls before zero: the studio's bars are as before, only the score starts there (HUM.2)", async () => {
  const { scoreOrigin, fromBarLine } = await import("../bars.js");
  const { generateHarmony } = await import("../harmony.js");
  const { ideaBlock, withIdea } = await import("../shape.js");
  const { repeatSection, addIntro } = await import("../sections.js");
  const { grooveHits } = await import("../beats.js");
  // At 100 bpm the later notes agree on a beat at -0.07 s, and the first note, at zero, is on it.
  const p = { bpm: 100, notes: [0, 0.53, 1.13, 1.73].map((t, i) => ({ t, m: [60, 62, 64, 65][i], d: 0.4 })), drums: [], voice2: [] };
  // The studio has no bar line before zero: bar 1 is on the first later note on the beat, not a bar after the tune.
  assert.ok(Math.abs(barOrigin(p) - 0.53) < 1e-6, `the studio's bar 1 starts at ${barOrigin(p)}`);
  const made = generateHarmony(p, { key: { tonic: 0, mode: "major" } });
  assert.ok(Math.abs(made.chords[0].t - 0.53) < 1e-6);
  const song = { ...p, harmony: made.notes };
  const end = Math.max(...[...song.notes, ...song.harmony].map(n => n.t + n.d));
  // The starter beat starts under the tune, Play it again repeats melody notes, and Add intro finds the chords.
  const beat = grooveHits("straight", { bpm: 100, bars: 4, from: barOrigin(song) });
  assert.ok(beat[0].t < 1.73, `the beat starts at ${beat[0].t}`);
  const again = repeatSection({ ...song, ...withIdea(song, ideaBlock(song, { end })) }, 0, {});
  assert.ok(again.notes.length > song.notes.length, "Play it again repeats melody notes");
  assert.ok(addIntro(song, { bars: 1 }).harmony.length > song.harmony.length, "Add intro adds chords");
  // The score counts from the beat just before zero, so the first note is on the first beat of bar 1.
  assert.ok(Math.abs(scoreOrigin(p) + 0.07) < 1e-6, `the score's bar 1 starts at ${scoreOrigin(p)}`);
  const moved = fromBarLine(p);
  assert.ok(Math.abs(moved.offset + 0.07) < 1e-6);
  assert.equal(moved.project.notes[0].t, 0, "the first note is put on that bar line");
  assert.ok(Math.abs(moved.project.notes[1].t - 0.6) < 1e-6);
  // Elsewhere the two are the same line.
  const late = { bpm: 100, notes: [0, 2, 4, 6, 8, 9, 10, 11, 12].map((b, i) => ({ m: 60, t: i ? +(b * 0.6 + 0.07).toFixed(3) : 0, d: 0.5 })), drums: [] };
  assert.equal(scoreOrigin(late), barOrigin(late));
  assert.equal(scoreOrigin({ bpm: 100, grid: { origin: 1.2 }, notes: p.notes }), 1.2);
});

test("a first note exactly a thirty-second after the score's bar line is written on it (HUM.2)", async () => {
  const { fromBarLine, scoreOrigin } = await import("../bars.js");
  const { musicXml } = await import("../notation.js");
  // 100 bpm: a beat is 0.6 s and a thirty-second 0.075 s. The later notes put the beat 0.075 s before zero.
  const song = by => ({ bpm: 100, notes: [0, ...Array.from({ length: 8 }, (_, i) => (i + 1) * 0.6 - by)].map((t, i) => ({ t, m: 60 + i, d: 0.4 })) });
  for (const by of [0.075, 0.074, 0.06]) {
    const p = song(by);
    assert.ok(Math.abs(scoreOrigin(p) + by) < 1e-6, `bar 1 starts at ${scoreOrigin(p)}`);
    const moved = fromBarLine(p).project.notes;
    assert.equal(moved[0].t, 0, `the first note is on the bar line (${by})`);
    assert.ok(Math.abs(moved[0].t + moved[0].d - (0.4 + by)) < 1e-6, "and ends where it ended");
    assert.match(musicXml(p).split("<note>")[1], /^<pitch>/, `the score starts with the note, not a rest (${by})`);
  }
  // A drum hit and a chord note struck with the first note move with it; nothing else is touched.
  const p = { ...song(0.075), drums: [{ k: "kick", t: 0 }, { k: "hat", t: 0.525 }], harmony: [{ m: 48, t: 0, d: 1 }] };
  const m = fromBarLine(p).project;
  assert.equal(m.drums[0].t, 0);
  assert.equal(m.harmony[0].t, 0);
  assert.ok(Math.abs(m.drums[1].t - 0.6) < 1e-6);
  assert.ok(Math.abs(m.notes[1].t - 0.6) < 1e-6);
});

test("Export MusicXML reads the bar grid of a long song once (HUM.2)", async () => {
  const { musicXml } = await import("../notation.js");
  const { fromBarLine } = await import("../bars.js");
  const n = 64, notes = Array.from({ length: n }, (_, i) => ({ m: 60, t: 0.111 + i / 12, d: 0.05 }));
  const exp = Math.exp;
  const count = fn => { let calls = 0; Math.exp = x => { calls++; return exp(x); }; try { fn(); } finally { Math.exp = exp; } return calls; };
  // One pass over every pair of onsets, and the two fits (from zero, from the beat found): no second pass.
  assert.ok(count(() => fromBarLine({ bpm: 180, notes })) <= n * (n + 2), "fromBarLine scans the onsets twice");
  const calls = count(() => musicXml({ bpm: 180, notes }));
  assert.ok(calls <= n * (n + 2), `musicXml: ${calls} for ${n} notes`);
});

test("a first note a thirty-second after a bar line is written on it on a grid from zero and a pinned one (HUM.2)", async () => {
  const { fromBarLine } = await import("../bars.js");
  const { musicXml } = await import("../notation.js");
  // 100 bpm: a thirty-second is 0.075 s. The later notes are on the beat from zero, so the bars are counted from zero.
  const tune = (first, from = 0) => [first, ...Array.from({ length: 8 }, (_, i) => from + (i + 1) * 0.6)].map((t, i) => ({ t: +t.toFixed(6), d: 0.4, m: 60 + i }));
  for (const by of [0.075, 0.074, 0.03]) {
    const zero = { bpm: 100, notes: tune(by) };
    assert.equal(barOrigin(zero), 0);
    const moved = fromBarLine(zero);
    assert.equal(moved.offset, 0);
    assert.equal(moved.project.notes[0].t, 0, `the first note is on the bar line (${by})`);
    assert.ok(Math.abs(moved.project.notes[0].d - (0.4 + by)) < 1e-6, "and ends where it ended");
    assert.deepEqual(moved.project.notes.slice(1), zero.notes.slice(1), "nothing else is touched");
    assert.equal(zero.notes[0].t, by, "the project itself is not changed");
    assert.match(musicXml(zero).split("<note>")[1], /^<pitch>/, `the score starts with the note, not a rest (${by})`);
    const pinned = { bpm: 100, grid: { origin: 0.25 }, notes: tune(0.25 + by, 0.25) };
    const p = fromBarLine(pinned);
    assert.ok(Math.abs(p.offset - 0.25) < 1e-6);
    assert.equal(p.project.notes[0].t, 0, `pinned: the first note is on the bar line (${by})`);
    assert.ok(Math.abs(p.project.notes[1].t - 0.6) < 1e-6);
    assert.match(musicXml(pinned).split("<note>")[1], /^<pitch>/, `pinned: the score starts with the note (${by})`);
  }
  // More than a thirty-second late is not on the beat: the project is left as it is.
  const later = { bpm: 100, notes: tune(0.08) };
  assert.equal(fromBarLine(later).project, later);
  // A hit and a chord struck with the first note move with it.
  const struck = { bpm: 100, notes: tune(0.075), drums: [{ k: "kick", t: 0.075 }, { k: "hat", t: 0.6 }], harmony: [{ m: 48, t: 0.075, d: 1 }] };
  const m = fromBarLine(struck).project;
  assert.deepEqual([m.drums[0].t, m.drums[1].t, m.harmony[0].t], [0, 0.6, 0]);
});

test("a free-time take's score starts on the bar the tune starts on, however long the take waits first (HUM.2)", async () => {
  const { fromBarLine, scoreOrigin } = await import("../bars.js");
  const { musicXml } = await import("../notation.js");
  const firstBar = xml => xml.split('<measure number="1"')[1].split("</measure>")[0];
  for (const lead of [3.13, 10.43, 0.83]) {
    const p = { bpm: 100, notes: Array.from({ length: 8 }, (_, i) => ({ t: +(lead + i * 0.6).toFixed(6), d: 0.4, m: 60 + i })) };
    assert.ok(Math.abs(scoreOrigin(p) - lead) < 1e-6, `the score's first bar line is at ${scoreOrigin(p)}, not ${lead}`);
    // The studio's bars still start within the first bar.
    assert.ok(barOrigin(p) < 2.4 && Math.abs(((lead - barOrigin(p)) / 2.4) % 1) < 1e-4);
    const moved = fromBarLine(p);
    assert.ok(Math.abs(moved.offset - lead) < 1e-6, `offset ${moved.offset}`);
    assert.ok(Math.abs(moved.project.notes[0].t) < 1e-6);
    assert.match(firstBar(musicXml(p)), /<pitch>/, `bar 1 has the tune's first note (${lead})`);
    assert.match(musicXml(p).split("<note>")[1], /^<pitch>/);
  }
  // What starts before that bar keeps its place in whole bars before it: a pickup one bar, chords from further back more.
  const tune = Array.from({ length: 8 }, (_, i) => ({ t: +(5.53 + i * 0.6).toFixed(6), d: 0.4, m: 60 + i }));
  const pickup = fromBarLine({ bpm: 100, notes: [{ t: 5.23, d: 0.2, m: 59 }, ...tune] });
  assert.ok(Math.abs(pickup.offset - (5.53 - 2.4)) < 1e-6, `offset ${pickup.offset}`);
  assert.ok(Math.abs(pickup.project.notes[0].t - 2.1) < 1e-6);
  const chords = fromBarLine({ bpm: 100, notes: tune, harmony: [{ m: 48, t: 0.73, d: 2.4 }] });
  assert.ok(Math.abs(chords.offset - 0.73) < 1e-6, `offset ${chords.offset}`);
  assert.ok(Math.abs(chords.project.notes[0].t - 4.8) < 1e-6);
  assert.ok(chords.project.harmony[0].t === 0);
});

test("the bar grid of a song at the size a project allows is read in bounded work (HUM.2)", async () => {
  const { fromBarLine } = await import("../bars.js");
  const { musicXml } = await import("../notation.js");
  const exp = Math.exp;
  const count = fn => { let calls = 0; Math.exp = x => { calls++; return exp(x); }; try { fn(); } finally { Math.exp = exp; } return calls; };
  const n = 4096, big = bpm => ({ bpm, notes: Array.from({ length: n }, (_, i) => ({ t: 0.11 + i * 0.12, m: 60 + (i % 5), d: 0.09 })), drums: Array.from({ length: n }, (_, i) => ({ t: 0.11 + i * 0.12, k: "kick" })) });
  for (const bpm of [140, 40, 240]) {
    const calls = count(() => musicXml(big(bpm)));
    assert.ok(calls < 2e6, `export at ${bpm} bpm used ${calls} Gaussian evaluations`);
  }
  // The long way and the short way agree on where the beat is: a tune on a beat 0.31 s in, with strays, is found
  // from 400 onsets (every pair) and from 4,000 (counted by place in the beat).
  const beat = 0.5, song = k => ({ bpm: 120, notes: Array.from({ length: k }, (_, i) => ({ m: 60, d: 0.2, t: +(0.31 + i * beat + (i % 7 === 3 ? 0.21 : i % 5 === 1 ? 0.004 : 0)).toFixed(6) })) });
  for (const k of [400, 4000]) {
    const origin = barOrigin(song(k));
    assert.ok(Math.abs(origin - 0.31) < 0.003, `${k} onsets: bar 1 at ${origin}`);
    assert.ok(Math.abs(fromBarLine(song(k)).offset - 0.31) < 0.003);
  }
});
