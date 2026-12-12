// Export the melody, harmony and harmony voice (HARM.1) as MusicXML 4.0 for notation apps (EXP.2): MuseScore, Sibelius,
// Finale, Dorico. The notes are snapped to a sixteenth-note grid at the project tempo, in 4/4 from
// the song's first bar line (bars.js fromBarLine, HUM.2: zero, the MIDI file's and the stems' zero, unless the song was
// sung in free time or its grid is pinned elsewhere), and every note or rest is
// split into notatable lengths, tied across barlines. Notes that start together are one chord; a note
// still sounding when the next one starts is cut there, so each part reads as one voice.
// DOM-free so Node tests import it directly.

import { keySignature, PROGRAMS, sectionMarks } from "./daw.js";
import { assignLyrics, sixteenth, GRID } from "./lyrics.js";
import { readChords } from "./harmony.js";
import { fromBarLine } from "./bars.js";
import { levelOf, dynamicsPercent } from "./levels.js";
import { MADE_PARTS, partMadeLine } from "./made.js";

// Divisions per quarter note: the grid is a sixteenth note, and a 4/4 measure is 16 of them.
export const DIVISIONS = GRID;
export const MEASURE = 16;
// Notatable lengths in sixteenths, longest first, with the written type and dot, and the grid
// position (in sixteenths) a value may start on, so a quarter starts on a beat and a whole note on
// the barline.
const VALUES = [
  { length: 16, type: "whole", dot: false, align: 16 },
  { length: 12, type: "half", dot: true, align: 4 },
  { length: 8, type: "half", dot: false, align: 4 },
  { length: 6, type: "quarter", dot: true, align: 2 },
  { length: 4, type: "quarter", dot: false, align: 4 },
  { length: 3, type: "eighth", dot: true, align: 1 },
  { length: 2, type: "eighth", dot: false, align: 2 },
  { length: 1, type: "16th", dot: false, align: 1 },
];
// Rests are written undotted and on the beat: whole and half rests from the barline or the half bar.
const REST_VALUES = VALUES.filter(v => !v.dot).map(v => ({ ...v, align: v.length }));
const PARTS = [
  { key: "notes", name: "Melody", instrument: "instrument" },
  { key: "harmony", name: "Harmony", instrument: "harmony_instrument" },
  { key: "voice2", name: "Harmony voice", instrument: "voice2_instrument" },
];
const SHARPS = [["C", 0], ["C", 1], ["D", 0], ["D", 1], ["E", 0], ["F", 0], ["F", 1], ["G", 0], ["G", 1], ["A", 0], ["A", 1], ["B", 0]];
const FLATS = [["C", 0], ["D", -1], ["D", 0], ["E", -1], ["E", 0], ["F", 0], ["G", -1], ["G", 0], ["A", -1], ["A", 0], ["B", -1], ["B", 0]];
// The most, in sixteenths, a note is held on to reach the next onset or beat (see partMeasures).
const HOLD = 1;
// Below middle C on average, a part is written in the bass clef.
const BASS_CLEF_BELOW = 60;
// C0, the lowest pitch MusicXML can write (its octave runs from 0 to 9).
const LOWEST = 12;

const finite = x => typeof x === "number" && Number.isFinite(x);
const escape = s => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const round2 = x => Math.round(x * 100) / 100;

// MIDI pitch as a written {step, alter, octave}: black keys as sharps, or as flats when the key
// signature has flats (sf < 0). MIDI 60 is C4.
export function spell(m, sf = 0) {
  const [step, alter] = (sf < 0 ? FLATS : SHARPS)[((m % 12) + 12) % 12];
  return { step, alter, octave: Math.floor(m / 12) - 1 };
}

// The pieces a span of `length` sixteenths starting at `at` (within one measure) is written as.
function pieces(at, length, rest) {
  const out = [];
  while (length > 0) {
    const value = (rest ? REST_VALUES : VALUES).find(v => v.length <= length && at % v.align === 0);
    out.push({ at, value });
    at += value.length;
    length -= value.length;
  }
  return out;
}

// A part as measures of written events: {rest, pitches, levels, at, length, value, tieStart, tieStop}, with
// `at` and `length` in sixteenths within the measure, and `onset` (the sixteenth the note starts on)
// on the first piece of a note, for its lyric (LYR.1). Every measure adds up to MEASURE.
export function partMeasures(notes, bpm) {
  const grid = t => sixteenth(t, bpm);
  const onsets = new Map();
  for (const n of notes) {
    if (!n || !finite(n.m) || !finite(n.t) || !finite(n.d) || n.d <= 0) continue;
    const start = grid(n.t), end = Math.max(start + 1, grid(n.t + n.d));
    const m = Math.min(127, Math.max(0, Math.round(n.m)));
    const at = onsets.get(start) || { start, end, pitches: new Map() };
    at.end = Math.max(at.end, end);
    // DYN.1: a pitch struck twice on one sixteenth is one note at the louder level.
    at.pitches.set(m, Math.max(at.pitches.get(m) ?? 0, levelOf(n)));
    onsets.set(start, at);
  }
  const chords = [...onsets.values()].sort((a, b) => a.start - b.start);
  // A note still sounding at the next onset is cut there. A sung note is usually released a little
  // early: one that ends within HOLD of the next onset, or of the next beat before a rest, is held
  // to it, so a quarter is not written as a dotted eighth and a sixteenth rest.
  chords.forEach((c, i) => {
    const next = chords[i + 1]?.start;
    if (next != null) c.end = Math.min(c.end, next);
    const beat = Math.ceil(c.end / DIVISIONS) * DIVISIONS;
    if (next != null && next - c.end <= HOLD) c.end = next;
    else if (beat - c.end <= HOLD && (next == null || beat <= next)) c.end = beat;
  });
  // The timeline as spans of sound or silence, from zero to the end of the last full measure.
  const total = Math.max(MEASURE, Math.ceil((chords.at(-1)?.end || 0) / MEASURE) * MEASURE);
  const spans = [];
  let cursor = 0;
  for (const c of chords) {
    if (c.start > cursor) spans.push({ start: cursor, end: c.start, pitches: null });
    const pitches = [...c.pitches.keys()].sort((a, b) => a - b);
    spans.push({ start: c.start, end: c.end, pitches, levels: pitches.map(m => c.pitches.get(m)) });
    cursor = c.end;
  }
  if (cursor < total) spans.push({ start: cursor, end: total, pitches: null });
  const measures = Array.from({ length: total / MEASURE }, () => []);
  for (const span of spans) {
    const written = [];
    for (let bar = Math.floor(span.start / MEASURE); bar * MEASURE < span.end; bar++) {
      const from = Math.max(span.start, bar * MEASURE), to = Math.min(span.end, (bar + 1) * MEASURE);
      for (const p of pieces(from - bar * MEASURE, to - from, !span.pitches)) written.push({ bar, ...p });
    }
    written.forEach((w, i) => measures[w.bar].push({
      rest: !span.pitches, pitches: span.pitches || [], levels: span.levels || [], at: w.at, length: w.value.length, value: w.value,
      tieStart: !!span.pitches && i < written.length - 1, tieStop: !!span.pitches && i > 0,
      onset: span.pitches && i === 0 ? span.start : null,
    }));
  }
  // A measure that is all silence is one measure rest.
  return measures.map(bar => (bar.every(e => e.rest) ? [{ rest: true, pitches: [], at: 0, length: MEASURE, value: null, whole: true, tieStart: false, tieStop: false }] : bar));
}

// LYR.1: the lyric on a note: a syllable (with an extend line when it is held over the next notes),
// or the end of that line on the last note it is held over.
function lyricXml(l) {
  if (!l) return "";
  if (l.held) return l.last ? '<lyric number="1"><extend type="stop"/></lyric>' : "";
  return `<lyric number="1"><syllabic>${l.syllabic}</syllabic><text>${escape(l.text)}</text>${l.extend ? '<extend type="start"/>' : ""}</lyric>`;
}

// SHEET.1: MusicXML's chord kinds for harmony.js CHORD_QUALITIES.
const KINDS = {
  major: "major", minor: "minor", dom7: "dominant", maj7: "major-seventh", m7: "minor-seventh", sus2: "suspended-second",
  sus4: "suspended-fourth", dim: "diminished", aug: "augmented", m7b5: "half-diminished", dim7: "diminished-seventh",
};

// The chords part's chords (readChords, the chord strip's symbols) as {at (sixteenth), root, quality}, a chord the same as
// the one just before it with no silence between left out, and of two snapped to one sixteenth the later one.
export function chordSymbols(project, { key = null } = {}) {
  const bpm = finite(project.bpm) && project.bpm > 0 ? project.bpm : 100;
  const out = [];
  let prev = null;
  for (const c of readChords(Array.isArray(project.harmony) ? project.harmony : [], { bpm, key })) {
    const again = prev && prev.name === c.name && Math.abs(prev.t + prev.d - c.t) < 1e-3;
    prev = c;
    if (again) continue;
    const at = sixteenth(c.t, bpm);
    if (out.length && out[out.length - 1].at === at) out.pop();
    out.push({ at, root: c.root, quality: c.quality });
  }
  return out;
}

function harmonyXml(c, sf, offset) {
  const { step, alter } = spell(c.root, sf);
  return `<harmony><root><root-step>${step}</root-step>${alter ? `<root-alter>${alter}</root-alter>` : ""}</root><kind>${KINDS[c.quality]}</kind>`
    + (offset ? `<offset>${offset}</offset>` : "") + "</harmony>";
}

// GROW.8: a section's name as a rehearsal mark over the first part, offset to where in the note or rest it starts.
function rehearsalXml(name, offset) {
  return `<direction placement="above"><direction-type><rehearsal>${escape(name)}</rehearsal></direction-type>`
    + (offset ? `<offset>${offset}</offset>` : "") + "</direction>";
}

function noteXml(e, sf, lyric = null) {
  if (e.rest) {
    if (e.whole) return `<note><rest measure="yes"/><duration>${MEASURE}</duration><voice>1</voice></note>`;
    return `<note><rest/><duration>${e.length}</duration><voice>1</voice><type>${e.value.type}</type>${e.value.dot ? "<dot/>" : ""}</note>`;
  }
  const ties = (e.tieStop ? ['<tie type="stop"/>'] : []).concat(e.tieStart ? ['<tie type="start"/>'] : []);
  const tied = (e.tieStop ? ['<tied type="stop"/>'] : []).concat(e.tieStart ? ['<tied type="start"/>'] : []);
  return e.pitches.map((m, i) => {
    const { step, alter, octave } = spell(m, sf);
    // DYN.1: a note softer than its part's usual level says how soft where it is struck.
    const dyn = e.tieStop ? null : dynamicsPercent({ v: e.levels?.[i] });
    return (dyn === null ? "<note>" : `<note dynamics="${dyn}">`) + (i ? "<chord/>" : "")
      + `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ""}<octave>${octave}</octave></pitch>`
      + `<duration>${e.length}</duration>${ties.join("")}<voice>1</voice><type>${e.value.type}</type>${e.value.dot ? "<dot/>" : ""}`
      + (tied.length ? `<notations>${tied.join("")}</notations>` : "") + (i ? "" : lyricXml(lyric)) + "</note>";
  }).join("\n        ");
}

// The project's melody (with its lyrics, LYR.1, and the chord symbols over it, SHEET.1) and harmony as a MusicXML 4.0 partwise score: one part per part with notes,
// named and with its General MIDI program, the key signature (and mode) when the key is known, 4/4
// and the tempo. Throws when neither part has a note: drums are not written as notation.
// PROV.1: who made each note part someone other than the person had a hand in, as identification's miscellaneous
// fields (name "made-<part>"); nothing when the person made them alone, so such a score is as before. Only the
// parts the score holds (`inScore`) are named: the drums are never notation (#198 review round 9).
function madeXml(song, inScore) {
  const fields = MADE_PARTS.filter(part => inScore.includes(part)).map(part => [part, partMadeLine(song, part)]).filter(([, line]) => line);
  return fields.length ? `<miscellaneous>${fields.map(([part, line]) => `<miscellaneous-field name="made-${part}">${escape(line)}</miscellaneous-field>`).join("")}</miscellaneous>` : "";
}

export function musicXml(song, { key = null, title = "Tandem" } = {}) {
  const bpm = finite(song.bpm) && song.bpm > 0 ? song.bpm : 100;
  // HUM.2: the bars are counted from the song's own first bar line (a take sung in free time does not start at zero).
  const { project, offset } = fromBarLine({ ...song, bpm });
  const parts = PARTS.map(p => ({ ...p, notes: (Array.isArray(project[p.key]) ? project[p.key] : []).filter(n => n && finite(n.m) && finite(n.t) && finite(n.d) && n.d > 0) }))
    .filter(p => p.notes.length);
  if (!parts.length) throw Error("Nothing to write as notation yet: add melody or harmony notes first.");
  // MusicXML's lowest octave is 0, so MIDI 0-11 (below about 16 Hz) cannot be written. Refuse
  // rather than move or drop them silently.
  const low = parts.reduce((k, p) => k + p.notes.filter(n => Math.round(n.m) < LOWEST).length, 0);
  if (low) throw Error(`${low} ${low === 1 ? "note is" : "notes are"} below C0, lower than notation can write: raise or remove ${low === 1 ? "it" : "them"} first.`);
  const sf = key ? keySignature(key).sf : 0;
  const keyXml = `<key><fifths>${sf}</fifths>${key ? `<mode>${key.mode}</mode>` : ""}</key>`;
  const written = parts.map(p => partMeasures(p.notes, bpm));
  // LYR.1: the lyrics go on the melody, by the sixteenth each syllable's note starts on.
  const lyrics = parts.map(p => (p.key === "notes" && typeof project.lyrics === "string" ? assignLyrics(p.notes, project.lyrics, bpm).byOnset : null));
  // GROW.8: the sections, from the same bar line as the notes, as rehearsal marks; the score runs to the last one's bar.
  const marks = sectionMarks(song).map(m => ({ name: m.name, at: sixteenth(Math.max(0, m.t - offset), bpm) }));
  const bars = Math.max(...written.map(w => w.length), ...marks.map(m => Math.floor(m.at / MEASURE) + 1));
  // SHEET.1: the chord symbols go over the first part, the melody when there is one, as on a lead sheet.
  const symbols = chordSymbols(project, { key });
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">',
    '<score-partwise version="4.0">',
    `  <work><work-title>${escape(title)}</work-title></work>`,
    `  <identification><encoding><software>Tandem</software></encoding>${madeXml(song, parts.map(p => p.key))}</identification>`,
    "  <part-list>",
  ];
  parts.forEach((p, i) => {
    const id = `P${i + 1}`, program = PROGRAMS[project[p.instrument]];
    lines.push(`    <score-part id="${id}"><part-name>${p.name}</part-name>`
      + (program == null ? "" : `<score-instrument id="${id}-I1"><instrument-name>${escape(project[p.instrument])}</instrument-name></score-instrument>`
        + `<midi-instrument id="${id}-I1"><midi-channel>${i + 1}</midi-channel><midi-program>${program + 1}</midi-program></midi-instrument>`)
      + "</score-part>");
  });
  lines.push("  </part-list>");
  parts.forEach((p, i) => {
    const measures = written[i];
    // Parts are padded with measure rests to the same number of measures.
    while (measures.length < bars) measures.push(partMeasures([], bpm)[0]);
    const mean = p.notes.reduce((s, n) => s + n.m, 0) / p.notes.length;
    const clef = mean < BASS_CLEF_BELOW ? "<clef><sign>F</sign><line>4</line></clef>" : "<clef><sign>G</sign><line>2</line></clef>";
    lines.push(`  <part id="P${i + 1}">`);
    measures.forEach((bar, n) => {
      lines.push(`    <measure number="${n + 1}">`);
      if (n === 0) {
        lines.push(`      <attributes><divisions>${DIVISIONS}</divisions>${keyXml}<time><beats>4</beats><beat-type>4</beat-type></time>${clef}</attributes>`);
        if (i === 0) lines.push(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${round2(bpm)}</per-minute></metronome></direction-type><sound tempo="${round2(bpm)}"/></direction>`);
      }
      const here = i === 0 ? symbols.filter(c => c.at >= n * MEASURE && c.at < (n + 1) * MEASURE) : [];
      const rehearsals = i === 0 ? marks.filter(m => m.at >= n * MEASURE && m.at < (n + 1) * MEASURE) : [];
      for (const e of bar) {
        for (const m of rehearsals) {
          const pos = m.at - n * MEASURE;
          if (pos >= e.at && pos < e.at + e.length) lines.push("      " + rehearsalXml(m.name, pos - e.at));
        }
        // Each chord before the note or rest it starts under, offset to where in it the chord starts.
        for (const c of here) {
          const pos = c.at - n * MEASURE;
          if (pos >= e.at && pos < e.at + e.length) lines.push("      " + harmonyXml(c, sf, pos - e.at));
        }
        lines.push("      " + noteXml(e, sf, e.onset != null ? lyrics[i]?.get(e.onset) : null));
      }
      lines.push("    </measure>");
    });
    lines.push("  </part>");
  });
  lines.push("</score-partwise>", "");
  return lines.join("\n");
}
