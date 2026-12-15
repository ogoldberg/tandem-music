import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { musicXml, partMeasures, spell, chordSymbols, DIVISIONS, MEASURE } from "../notation.js";

// A small reader for what musicXml writes: parts -> measures -> notes, enough to check the score.
function readScore(xml) {
  const parts = {};
  for (const [, id, body] of xml.matchAll(/<part id="(P\d+)">([\s\S]*?)<\/part>/g)) {
    parts[id] = [...body.matchAll(/<measure number="(\d+)">([\s\S]*?)<\/measure>/g)].map(([, n, m]) => ({
      number: Number(n),
      notes: [...m.matchAll(/<note>([\s\S]*?)<\/note>/g)].map(([, note]) => ({
        chord: note.includes("<chord/>"),
        rest: note.includes("<rest"),
        step: note.match(/<step>(\w)<\/step>/)?.[1],
        alter: Number(note.match(/<alter>(-?\d)<\/alter>/)?.[1] || 0),
        octave: Number(note.match(/<octave>(\d)<\/octave>/)?.[1]),
        duration: Number(note.match(/<duration>(\d+)<\/duration>/)[1]),
        type: note.match(/<type>(\w+)<\/type>/)?.[1],
        dots: (note.match(/<dot\/>/g) || []).length,
        ties: [...note.matchAll(/<tie type="(\w+)"\/>/g)].map(x => x[1]),
        tied: [...note.matchAll(/<tied type="(\w+)"\/>/g)].map(x => x[1]),
      })),
    }));
  }
  return parts;
}
const STEPS = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const midiOf = n => (n.octave + 1) * 12 + STEPS[n.step] + n.alter;
const TYPE_LENGTH = { whole: 16, half: 8, quarter: 4, eighth: 2, "16th": 1 };
const written = n => TYPE_LENGTH[n.type] * (n.dots ? 1.5 : 1);

test("the grid is sixteenth notes in 4/4", () => {
  assert.equal(DIVISIONS, 4);
  assert.equal(MEASURE, 16);
});

test("pitches are spelled with sharps, or with flats in a flat key", () => {
  assert.deepEqual(spell(60, 0), { step: "C", alter: 0, octave: 4 });
  assert.deepEqual(spell(61, 0), { step: "C", alter: 1, octave: 4 });
  assert.deepEqual(spell(61, 2), { step: "C", alter: 1, octave: 4 });
  assert.deepEqual(spell(70, -1), { step: "B", alter: -1, octave: 4 });
  assert.deepEqual(spell(59, -3), { step: "B", alter: 0, octave: 3 });
  assert.deepEqual(spell(36, 0), { step: "C", alter: 0, octave: 2 });
});

test("notes snap to the grid at the project tempo and gaps become rests", () => {
  // 120 bpm: a sixteenth is 0.125 s. The second note is sung a little late (0.51 s -> beat 2).
  const measures = partMeasures([{ m: 60, t: 0, d: 0.5 }, { m: 62, t: 0.51, d: 0.24 }, { m: 64, t: 1.5, d: 0.5 }], 120);
  assert.equal(measures.length, 1);
  assert.deepEqual(measures[0].map(e => [e.rest ? "rest" : e.pitches.join("+"), e.at, e.length]), [
    ["60", 0, 4], ["62", 4, 2], ["rest", 6, 2], ["rest", 8, 4], ["64", 12, 4],
  ]);
});

test("a note a sixteenth short of the next note, or of the beat before a rest, is held to it", () => {
  // 120 bpm. A sung quarter released a sixteenth early, then a whole bar sung 5% short.
  const [one, two] = partMeasures([{ m: 60, t: 0, d: 0.375 }, { m: 62, t: 0.5, d: 0.25 }, { m: 65, t: 2, d: 1.9 }], 120);
  assert.deepEqual(one.map(e => [e.rest ? "rest" : e.pitches[0], e.length]), [[60, 4], [62, 2], ["rest", 2], ["rest", 8]]);
  assert.deepEqual(two.map(e => [e.rest ? "rest" : e.pitches[0], e.length]), [[65, 16]]);
  // A gap of an eighth stays a rest.
  const [three] = partMeasures([{ m: 60, t: 0, d: 0.25 }, { m: 62, t: 0.5, d: 0.5 }], 120);
  assert.deepEqual(three.slice(0, 3).map(e => [e.rest ? "rest" : e.pitches[0], e.length]), [[60, 2], ["rest", 2], [62, 4]]);
});

test("a note across the barline is split into tied notes", () => {
  const [one, two] = partMeasures([{ m: 67, t: 1.5, d: 1 }], 120);
  const last = one.at(-1), first = two[0];
  assert.deepEqual([last.pitches, last.at, last.length, last.tieStart, last.tieStop], [[67], 12, 4, true, false]);
  assert.deepEqual([first.pitches, first.at, first.length, first.tieStart, first.tieStop], [[67], 0, 4, false, true]);
});

test("every length is a notatable value and a long note is tied across them", () => {
  // Five sixteenths from the bar start: a quarter tied to a sixteenth, never a "five-sixteenth" note.
  const [bar] = partMeasures([{ m: 60, t: 0, d: 0.625 }], 120);
  assert.deepEqual(bar.filter(e => !e.rest).map(e => e.length), [4, 1]);
  const notatable = new Set([16, 12, 8, 6, 4, 3, 2, 1]);
  const many = partMeasures(Array.from({ length: 40 }, (_, i) => ({ m: 60 + (i % 12), t: i * 0.37, d: 0.11 + (i % 7) * 0.13 })), 97);
  for (const bar of many) {
    assert.equal(bar.reduce((s, e) => s + e.length, 0), MEASURE);
    for (const e of bar) assert.ok(notatable.has(e.length), "length " + e.length);
  }
});

test("notes that start together are one chord; an overlap is cut at the next onset", () => {
  const [bar] = partMeasures([{ m: 64, t: 0, d: 2 }, { m: 60, t: 0, d: 1 }, { m: 67, t: 0, d: 1 }, { m: 65, t: 1, d: 1 }], 120);
  const notes = bar.filter(e => !e.rest);
  assert.deepEqual(notes[0].pitches, [60, 64, 67]);
  assert.equal(notes[0].at, 0);
  assert.equal(notes.filter(e => !e.tieStop).reduce((s, e) => s + (e.pitches[0] === 60 ? e.length : 0), 0), 8);
  assert.deepEqual(notes.at(-1).pitches, [65]);
});

test("the score has the key, 4/4, the tempo, a part per non-empty part and the instruments", () => {
  const xml = musicXml({
    bpm: 90, instrument: "flute", harmony_instrument: "piano",
    notes: [{ m: 65, t: 0, d: 0.6 }, { m: 70, t: 0.7, d: 0.6 }],
    harmony: [{ m: 41, t: 0, d: 2.6 }, { m: 48, t: 0, d: 2.6 }],
    drums: [{ k: "kick", t: 0 }],
  }, { key: { tonic: 5, mode: "major" } });
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<!DOCTYPE score-partwise PUBLIC "-\/\/Recordare\/\/DTD MusicXML 4.0 Partwise\/\/EN"/);
  assert.match(xml, /<score-partwise version="4.0">/);
  assert.match(xml, /<key><fifths>-1<\/fifths><mode>major<\/mode><\/key>/);
  assert.match(xml, /<time><beats>4<\/beats><beat-type>4<\/beat-type><\/time>/);
  assert.match(xml, /<per-minute>90<\/per-minute>/);
  assert.match(xml, /<sound tempo="90"\/>/);
  assert.match(xml, /<part-name>Melody<\/part-name>[\s\S]*<midi-program>74<\/midi-program>/);
  assert.match(xml, /<part-name>Harmony<\/part-name>[\s\S]*<midi-program>1<\/midi-program>/);
  assert.doesNotMatch(xml, /Drums/);
  const parts = readScore(xml);
  assert.deepEqual(Object.keys(parts), ["P1", "P2"]);
  // The melody stays in treble clef; the low harmony gets the bass clef.
  assert.match(xml.split('<part id="P2">')[0], /<sign>G<\/sign><line>2<\/line>/);
  assert.match(xml.split('<part id="P2">')[1], /<sign>F<\/sign><line>4<\/line>/);
  // B flat, spelled as a flat in F major.
  assert.ok(parts.P1[0].notes.some(n => n.step === "B" && n.alter === -1));
});

test("the harmony voice is its own part after the harmony (HARM.1)", () => {
  const xml = musicXml({ bpm: 120, instrument: "flute", harmony_instrument: "piano", voice2_instrument: "strings",
    notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [{ m: 48, t: 0, d: 2 }], voice2: [{ m: 64, t: 0, d: 0.5 }], drums: [] });
  assert.deepEqual([...xml.matchAll(/<part-name>([^<]+)<\/part-name>/g)].map(m => m[1]), ["Melody", "Harmony", "Harmony voice"]);
  assert.match(xml.split('<score-part id="P3">')[1], /<midi-program>49<\/midi-program>/);
  assert.ok(readScore(xml).P3[0].notes.some(n => n.step === "E" && n.octave === 4));
  // A harmony voice alone is enough for a score.
  assert.doesNotThrow(() => musicXml({ bpm: 100, notes: [], harmony: [], voice2: [{ m: 64, t: 0, d: 1 }], drums: [] }));
});

test("an unknown key writes no mode, and a part with no notes is left out", () => {
  const xml = musicXml({ bpm: 100, instrument: "piano", notes: [{ m: 60, t: 0, d: 1 }], harmony: [], drums: [] });
  assert.match(xml, /<key><fifths>0<\/fifths><\/key>/);
  assert.equal((xml.match(/<score-part /g) || []).length, 1);
});

test("notes below C0 are refused, since MusicXML has no octave below 0", () => {
  const notes = [{ m: 60, t: 0, d: 0.5 }, { m: 11, t: 0.5, d: 0.5 }, { m: 0, t: 1, d: 0.5 }];
  assert.throws(() => musicXml({ bpm: 120, notes, harmony: [{ m: 5, t: 0, d: 2 }] }), /3 notes are below C0/);
  assert.throws(() => musicXml({ bpm: 120, notes: [{ m: 11.4, t: 0, d: 1 }] }), /1 note is below C0/);
  // The lowest and highest writable pitches are written in octaves 0 and 9.
  const xml = musicXml({ bpm: 120, notes: [{ m: 12, t: 0, d: 0.5 }, { m: 127, t: 0.5, d: 0.5 }, { m: 11.6, t: 1, d: 0.5 }] });
  assert.match(xml, /<step>C<\/step><octave>0<\/octave>/);
  assert.match(xml, /<step>G<\/step><octave>9<\/octave>/);
  assert.equal((xml.match(/<octave>0<\/octave>/g) || []).length, 2);
});

test("a project without melody or harmony notes is refused", () => {
  assert.throws(() => musicXml({ bpm: 100, notes: [], harmony: [], drums: [{ k: "kick", t: 0 }] }), /Nothing to write as notation/);
});

test("ties and written lengths agree with the durations in every measure", () => {
  const xml = musicXml({
    bpm: 113, instrument: "piano",
    notes: Array.from({ length: 30 }, (_, i) => ({ m: 55 + ((i * 5) % 17), t: i * 0.41, d: 0.2 + (i % 5) * 0.31 })),
    harmony: [],
  });
  const [bars] = Object.values(readScore(xml));
  const open = new Set();
  for (const bar of bars) {
    assert.equal(bar.notes.filter(n => !n.chord).reduce((s, n) => s + n.duration, 0), MEASURE, "measure " + bar.number);
    for (const n of bar.notes) {
      if (!(n.rest && n.type === undefined)) assert.equal(written(n), n.duration);
      assert.deepEqual(n.ties, n.tied);
      if (n.rest) continue;
      const m = midiOf(n);
      if (n.ties.includes("stop")) assert.ok(open.delete(m), "tie stop without a start at " + m);
      if (n.ties.includes("start")) open.add(m);
    }
  }
  assert.equal(open.size, 0);
});

test("text in the title is escaped", () => {
  const xml = musicXml({ bpm: 100, notes: [{ m: 60, t: 0, d: 1 }], harmony: [] }, { title: 'Rock & "roll" <live>' });
  assert.match(xml, /<work-title>Rock &amp; &quot;roll&quot; &lt;live&gt;<\/work-title>/);
});

test("the fixture project writes exactly the checked-in score the schema test validates", async () => {
  const project = JSON.parse(await readFile(new URL("./fixtures/notation-project.json", import.meta.url), "utf8"));
  const expected = await readFile(new URL("./fixtures/notation.musicxml", import.meta.url), "utf8");
  assert.equal(musicXml(project.project, { key: project.key, title: project.title }), expected);
});

test("SHEET.1: the chords fixture writes exactly the checked-in score the schema test validates", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/notation-chords.json", import.meta.url), "utf8"));
  const expected = await readFile(new URL("./fixtures/notation-chords.musicxml", import.meta.url), "utf8");
  assert.equal(musicXml(fixture.project, { key: fixture.key, title: fixture.title }), expected);
});

test("SHEET.1: chord symbols go over the first part where each chord starts, a repeat of the chord before is not written again", () => {
  const chord = (ms, t, d) => ms.map(m => ({ m, t, d }));
  // 120 bpm: a bar is 2 s. G for two bars (read as two chords, one a bar), then Em struck on beat 3 of bar 3, inside a rest.
  const project = {
    bpm: 120, notes: [{ m: 67, t: 0, d: 1 }, { m: 71, t: 2, d: 1 }, { m: 69, t: 4, d: 0.5 }],
    harmony: [...chord([55, 59, 62], 0, 2), ...chord([55, 59, 62], 2, 2), ...chord([55, 59, 62], 4, 1), ...chord([52, 55, 59], 5, 1)],
  };
  assert.deepEqual(chordSymbols(project).map(c => [c.at, c.root, c.quality]), [[0, 7, "major"], [40, 4, "minor"]]);
  const xml = musicXml(project);
  const melody = xml.slice(xml.indexOf('<part id="P1">'), xml.indexOf('<part id="P2">'));
  assert.equal((melody.match(/<harmony>/g) || []).length, 2);
  assert.equal((xml.slice(xml.indexOf('<part id="P2">')).match(/<harmony>/g) || []).length, 0);
  // Em is in measure 3 at sixteenth 8, inside the rest that starts at sixteenth 8 there: no offset; it comes before that rest.
  const m3 = melody.match(/<measure number="3">([\s\S]*?)<\/measure>/)[1];
  assert.match(m3, /<note><pitch><step>A<\/step>[\s\S]*?<harmony><root><root-step>E<\/root-step><\/root><kind>minor<\/kind><\/harmony>\s*<note><rest\/>/);
  // Without a melody the symbols go over the harmony part, the first part written.
  const alone = musicXml({ ...project, notes: [] });
  assert.equal((alone.match(/<harmony>/g) || []).length, 2);
  // A flat key spells the root with a flat.
  const flat = musicXml({ bpm: 120, notes: [{ m: 70, t: 0, d: 2 }], harmony: chord([58, 62, 65], 0, 2) }, { key: { tonic: 5, mode: "major" } });
  assert.match(flat, /<root-step>B<\/root-step><root-alter>-1<\/root-alter><\/root><kind>major<\/kind>/);
  // No chords part, no symbols.
  assert.doesNotMatch(musicXml({ bpm: 120, notes: [{ m: 60, t: 0, d: 1 }] }), /<harmony>/);
});

test("a song sung in free time is written from its own first bar line, not from zero seconds (HUM.2)", () => {
  // Quarter notes at 87 bpm starting 0.83 s in (1.2 beats): from zero they would all sit off the beat.
  const bpm = 87, beat = 60 / bpm;
  const notes = [60, 62, 64, 65, 67, 65, 64, 62].map((m, i) => ({ m, t: +(0.83 + i * beat).toFixed(6), d: +(beat * 0.95).toFixed(6) }));
  const xml = musicXml({ bpm, notes, instrument: "piano" });
  const first = xml.slice(xml.indexOf('<measure number="1"'), xml.indexOf('<measure number="2"'));
  assert.equal((first.match(/<pitch>/g) || []).length, 4, "four quarter notes in bar 1");
  assert.equal((first.match(/<type>quarter<\/type>/g) || []).length, 4);
  assert.ok(!first.includes("<rest"), "no rest before the first note");
  assert.ok(!xml.includes("<tie "), "no note is tied over a beat or a bar line");
});

test("GROW.8: the sections fixture writes exactly the checked-in score the schema test validates, and without sections the chords score", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/notation-chords.json", import.meta.url), "utf8"));
  // As tests/fixtures/make_notation_fixture.mjs writes them (that script writes files when imported, so it is not imported).
  const SECTIONS = [{ name: "Verse", from: 0, to: 4 }, { name: "Chorus", from: 4, to: 7 }, { name: "Outro", from: 7, to: 8 }, { name: "Ending", from: 8.5, to: 10 }];
  const expected = await readFile(new URL("./fixtures/notation-sections.musicxml", import.meta.url), "utf8");
  assert.equal(musicXml({ ...fixture.project, sections: SECTIONS }, { key: fixture.key, title: "Sections fixture" }), expected);
  assert.equal(musicXml({ ...fixture.project, sections: [] }, { key: fixture.key, title: fixture.title }),
    await readFile(new URL("./fixtures/notation-chords.musicxml", import.meta.url), "utf8"));
});

test("GROW.8: a section is a rehearsal mark over the first part in its bar, offset inside a note, and the score reaches the last one", () => {
  const project = { bpm: 120, notes: [{ m: 60, t: 0, d: 2 }], harmony: [{ m: 48, t: 0, d: 2 }], sections: [{ name: "Verse", from: 0, to: 1 }, { name: "Bridge <2>", from: 1.5, to: 2 }, { name: "Coda", from: 4, to: 5 }] };
  const xml = musicXml(project);
  const [melody, harmony] = xml.split('<part id="P2">');
  assert.ok(!harmony.includes("<rehearsal>"), "only over the first part");
  const bars = melody.split(/<measure number=/).slice(1);
  assert.equal(bars.length, 3, "a third bar for the Coda the notes do not reach");
  assert.match(bars[0], /<rehearsal>Verse<\/rehearsal><\/direction-type><\/direction>/);
  // 1.5 s is the fourth beat of the whole note that fills bar 1: twelve sixteenths in.
  assert.match(bars[0], /<rehearsal>Bridge &lt;2&gt;<\/rehearsal><\/direction-type><offset>12<\/offset><\/direction>/);
  assert.ok(!bars[1].includes("<rehearsal>"));
  assert.match(bars[2], /<rehearsal>Coda<\/rehearsal><\/direction-type><\/direction>/);
  assert.equal((harmony.match(/<measure number=/g) || []).length, 3, "every part runs to the same bar");
});

test("GROW.8: a song sung in free time puts its rehearsal marks from the same bar line as its notes", () => {
  // A pinned grid half a second in: the first bar line is at 0.5 s, so a section from there is on bar 1's downbeat.
  const project = { bpm: 120, grid: { origin: 0.5 }, notes: [{ m: 60, t: 0.5, d: 2 }], sections: [{ name: "Verse", from: 0.5, to: 2.5 }] };
  const bar = musicXml(project).split(/<measure number=/)[1];
  assert.match(bar, /<rehearsal>Verse<\/rehearsal><\/direction-type><\/direction>/);
});

test("DYN.1: the levels fixture writes exactly the checked-in score the schema test validates", async () => {
  const fixture = JSON.parse(await readFile(new URL("./fixtures/notation-chords.json", import.meta.url), "utf8"));
  // As tests/fixtures/make_notation_fixture.mjs writes them (that script writes files when imported, so it is not imported).
  const MELODY_LEVELS = [1, 0.5, 1, 0.75, 1, 0.3], CHORD_LEVEL = 0.6;
  const levelled = {
    ...fixture.project,
    notes: fixture.project.notes.map((n, i) => (MELODY_LEVELS[i] < 1 ? { ...n, v: MELODY_LEVELS[i] } : n)),
    harmony: fixture.project.harmony.map(n => (n.t === 2 ? { ...n, v: CHORD_LEVEL } : n)),
  };
  assert.equal(musicXml(levelled, { key: fixture.key, title: "Levels fixture" }),
    await readFile(new URL("./fixtures/notation-levels.musicxml", import.meta.url), "utf8"));
});

// PROV.1 round 34: words, a title or a credit holding a character XML 1.0 cannot hold are written without it.
test("lyrics and a title holding a character XML cannot hold still write well-formed MusicXML", () => {
  const xml = musicXml({ bpm: 120, instrument: "piano", notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [], drums: [], lyrics: "la\u0000la" }, { title: "song\u0007￾" });
  assert.doesNotMatch(xml, /[^\t\n\r -퟿-�\u{10000}-\u{10FFFF}]/u);
  assert.match(xml, /<work-title>song<\/work-title>/);
  assert.match(xml, /<text>lala<\/text>/);
});
