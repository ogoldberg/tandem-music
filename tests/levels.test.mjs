// DYN.1: how loud each note is. A note or drum hit may carry a level `v` (0.05..1, written only under 1); playback,
// MIDI out, the MIDI file, MusicXML and the DAWproject follow it, every edit keeps it, and a note without one is
// written exactly as before.
import test from "node:test";
import assert from "node:assert/strict";
import { levelOf, cleanLevel, withLevel, velocity, dynamicsPercent, keyLevel, relativeLevels, noteLevels, LEVEL_MIN } from "../levels.js";
import { songEvents, createKeyRecorder, VELOCITY } from "../midi.js";
import { midiFile } from "../daw.js";
import { musicXml } from "../notation.js";
import { projectXml } from "../dawproject.js";
import { quantizeProject } from "../groove.js";
import { repeatSection } from "../sections.js";
import { duplicateToVoice, moveNotes } from "../noteedit.js";
import { clipProject } from "../playhead.js";
import { placeNotes } from "../placement.js";
import { playNote, synthDrum } from "../voices.js";
import { playSample, playDrumSample } from "../samples.js";
import { drumLevels } from "../beatbox.js";

test("a level is a number from 0.05 to under 1; anything else plays at 1", () => {
  assert.equal(levelOf({ m: 60 }), 1);
  assert.equal(levelOf({ v: 0.4 }), 0.4);
  for (const v of [1, 1.2, 0, 0.01, -1, NaN, "0.5", null]) assert.equal(levelOf({ v }), 1, String(v));
  assert.equal(levelOf(null), 1);
  assert.equal(cleanLevel(0.456), 0.46);
  assert.equal(cleanLevel(0.996), undefined);
  assert.equal(cleanLevel(0.001), LEVEL_MIN);
  assert.equal(cleanLevel(Infinity), undefined);
  assert.deepEqual(withLevel({ m: 60, t: 0, d: 1, v: 0.3 }, 1), { m: 60, t: 0, d: 1 });
  assert.deepEqual(withLevel({ k: "hat", t: 0 }, 0.333), { k: "hat", t: 0, v: 0.33 });
});

test("velocity scales the part's own and never leaves 1..127", () => {
  assert.equal(velocity(90, { m: 60 }), 90);
  assert.equal(velocity(90, { v: 0.5 }), 45);
  assert.equal(velocity(70, { v: 0.05 }), 4);
  assert.equal(velocity(10, { v: 0.05 }), 1);
  assert.equal(dynamicsPercent({ m: 60 }), null);
  assert.equal(dynamicsPercent({ v: 0.42 }), 42);
});

test("a MIDI keyboard's velocity is a level against the melody's usual velocity", () => {
  assert.equal(keyLevel(45, 90), 0.5);
  assert.equal(keyLevel(90, 90), undefined);
  assert.equal(keyLevel(127, 90), undefined);
  assert.equal(keyLevel(0, 90), undefined);
  const rec = createKeyRecorder();
  rec.message([0x90, 60, 45], 0);
  rec.message([0x80, 60, 0], 0.5);
  rec.message([0x90, 62, 120], 0.5);
  rec.message([0x80, 62, 0], 1);
  assert.deepEqual(rec.finish(1), [{ m: 60, t: 0, d: 0.5, v: 0.5 }, { m: 62, t: 0.5, d: 0.5 }]);
});

test("levels read from loudness are each note's share of the loudest", () => {
  const notes = [{ m: 60, t: 0, d: 1 }, { m: 62, t: 1, d: 1 }, { m: 64, t: 2, d: 1 }];
  assert.deepEqual(relativeLevels(notes, [0.5, 1, 0]), [{ m: 60, t: 0, d: 1, v: 0.5 }, { m: 62, t: 1, d: 1 }, { m: 64, t: 2, d: 1 }]);
  assert.deepEqual(relativeLevels(notes, [0, 0, 0]), notes);
  // A take: a loud second, a quarter-as-loud third, a silent gap.
  const rate = 1000, x = new Float32Array(3000);
  for (let i = 0; i < 3000; i++) x[i] = Math.sin(i * 0.3) * (i < 1000 ? 0.5 : i < 2000 ? 1 : 0.25);
  const read = noteLevels(notes, x, rate);
  assert.equal(read[0].v, 0.5);
  assert.equal(read[1].v, undefined);
  assert.equal(read[2].v, 0.25);
  assert.deepEqual(noteLevels([{ m: 60, t: 5, d: 1 }], x, rate), [{ m: 60, t: 5, d: 1 }]);
});

test("a beat's hits are each against the loudest of their own kind", () => {
  const hits = [{ t: 0, k: "kick", peak: 0.8 }, { t: 0.5, k: "hat", peak: 0.1 }, { t: 1, k: "kick", peak: 0.4 }, { t: 1.5, k: "hat", peak: 0.2 }, { t: 2, k: "snare", peak: 0 }];
  assert.deepEqual(drumLevels(hits), [{ t: 0, k: "kick" }, { t: 0.5, k: "hat", v: 0.5 }, { t: 1, k: "kick", v: 0.5 }, { t: 1.5, k: "hat" }, { t: 2, k: "snare" }]);
});

const song = {
  bpm: 120, instrument: "piano", harmony_instrument: "piano", voice2_instrument: "piano",
  notes: [{ m: 60, t: 0, d: 0.5 }, { m: 62, t: 0.5, d: 0.5, v: 0.5 }],
  harmony: [{ m: 48, t: 0, d: 1, v: 0.25 }],
  voice2: [{ m: 64, t: 0, d: 0.5, v: 0.8 }],
  drums: [{ k: "kick", t: 0 }, { k: "hat", t: 0.5, v: 0.3 }],
};

test("MIDI out sends each note at its level's velocity", () => {
  const ons = songEvents(song, 0).filter(e => (e.data[0] & 0xf0) === 0x90).map(e => [e.data[0] & 0x0f, e.data[1], e.data[2]]);
  assert.deepEqual(ons, [[0, 60, 90], [1, 48, 18], [2, 64, 64], [9, 36, 90], [0, 62, 45], [9, 42, 27]]);
  assert.equal(VELOCITY.harmony, 70);
});

test("the MIDI file writes each note at its level's velocity, and a song without levels as before", () => {
  const bytes = midiFile(song);
  const find = (status, note) => { for (let i = 0; i < bytes.length - 2; i++) if (bytes[i] === status && bytes[i + 1] === note) return bytes[i + 2]; return null; };
  assert.equal(find(0x90, 60), 90);
  assert.equal(find(0x90, 62), 45);
  assert.equal(find(0x91, 48), 18);
  assert.equal(find(0x92, 64), 64);
  assert.equal(find(0x99, 36), 90);
  assert.equal(find(0x99, 42), 27);
  const plain = JSON.parse(JSON.stringify(song), (k, v) => (k === "v" ? undefined : v));
  const ones = { ...plain, notes: plain.notes.map(n => ({ ...n, v: 1 })) };
  assert.deepEqual(midiFile(ones), midiFile(plain));
});

test("MusicXML says a softer note's level as its dynamics, where it is struck", () => {
  const xml = musicXml({ bpm: 120, instrument: "piano", notes: [{ m: 60, t: 0, d: 1, v: 0.5 }, { m: 64, t: 0, d: 1 }, { m: 62, t: 1, d: 3 }], harmony: [] });
  assert.match(xml, /<note dynamics="50"><pitch><step>C<\/step>/);
  assert.match(xml, /<note><chord\/><pitch><step>E<\/step>/);
  assert.equal((xml.match(/dynamics=/g) || []).length, 1);
  // A held note tied over the barline is struck once.
  const tied = musicXml({ bpm: 120, instrument: "piano", notes: [{ m: 60, t: 1.5, d: 1, v: 0.3 }], harmony: [] });
  assert.equal((tied.match(/dynamics="30"/g) || []).length, 1);
  assert.equal((tied.match(/<tie type="start"\/>/g) || []).length, 1);
});

test("the DAWproject gives each note its level's velocity", () => {
  const xml = projectXml(song, { rate: 44100 });
  assert.match(xml, /key="60" vel="0\.70866\d*" rel="0\.70866\d*"/);
  assert.match(xml, /key="62" vel="0\.35433\d*"/);
  assert.match(xml, /key="48" vel="0\.14173\d*"/);
  assert.match(xml, /key="42" vel="0\.21259\d*"/);
});

test("every edit keeps a note's level", () => {
  const p = { bpm: 120, notes: [{ m: 60, t: 0.02, d: 0.5, v: 0.4 }], drums: [{ k: "hat", t: 0.51, v: 0.3 }], harmony: [{ m: 48, t: 0, d: 1, v: 0.6 }], voice2: [] };
  const q = quantizeProject(p, { division: 4 });
  assert.equal(q.notes[0].v, 0.4);
  assert.equal(q.drums[0].v, 0.3);
  assert.equal(q.harmony[0].v, 0.6);
  const r = repeatSection({ ...p, sections: [{ name: "Verse", from: 0, to: 1 }] }, 0);
  assert.deepEqual(r.notes.map(n => n.v), [0.4, 0.4]);
  assert.deepEqual(r.drums.map(h => h.v), [0.3, 0.3]);
  assert.equal(moveNotes(p.notes, [0], { dm: 2, dt: 0.1 })[0].v, 0.4);
  assert.deepEqual(duplicateToVoice(p.notes, [0], [], { semitones: 4 }).notes, [{ m: 64, t: 0.02, d: 0.5, v: 0.4 }]);
  assert.equal(clipProject(p, 0, 1).notes[0].v, 0.4);
  assert.equal(placeNotes([{ from: 0, to: 1, at: 2 }], p.notes)[0].v, 0.4);
});

// A Web Audio stand-in that records each gain's scheduled values.
function fakeContext() {
  const gains = [];
  const param = () => { const p = { value: 1, calls: [] }; for (const k of ["setValueAtTime", "linearRampToValueAtTime", "exponentialRampToValueAtTime"]) p[k] = (v, t) => p.calls.push([v, t]); return p; };
  const node = extra => ({ connect() {}, start() {}, stop() {}, ...extra });
  return {
    gains, sampleRate: 44100, destination: node(),
    createGain() { const g = node({ gain: param() }); gains.push(g); return g; },
    createOscillator: () => node({ frequency: param(), detune: param(), type: "sine" }),
    createBiquadFilter: () => node({ frequency: param(), Q: param(), type: "lowpass" }),
    createBufferSource: () => node({ playbackRate: param(), buffer: null }),
  };
}

test("playback scales a note's envelope and a hit's gain by its level", () => {
  const peak = ac => Math.max(...ac.gains[0].gain.calls.map(c => c[0]));
  const full = fakeContext(), soft = fakeContext();
  playNote(full, "piano", 60, 0, 1);
  playNote(soft, "piano", 60, 0, 1, soft.destination, 0.5);
  assert.ok(Math.abs(peak(soft) - peak(full) * 0.5) < 1e-12);
  const d1 = fakeContext(), d2 = fakeContext();
  synthDrum(d1, "kick", 0);
  synthDrum(d2, "kick", 0, d2.destination, 0.25);
  assert.ok(Math.abs(d2.gains[0].gain.calls[0][0] - d1.gains[0].gain.calls[0][0] * 0.25) < 1e-12);
  const buffer = { duration: 2 };
  const bank = { get: name => (name === "drums" ? { kick: buffer } : { roots: [60], samples: new Map([[60, { buffer, loop: null }]]) }) };
  const s1 = fakeContext(), s2 = fakeContext();
  playSample(s1, bank, "piano", 60, 0, 1);
  playSample(s2, bank, "piano", 60, 0, 1, s2.destination, 0.5);
  assert.ok(Math.abs(peak(s2) - peak(s1) * 0.5) < 1e-12);
  const k1 = fakeContext(), k2 = fakeContext();
  playDrumSample(k1, bank, "kick", 0);
  playDrumSample(k2, bank, "kick", 0, k2.destination, 0.5);
  assert.ok(Math.abs(k2.gains[0].gain.value - k1.gains[0].gain.value * 0.5) < 1e-12);
});
