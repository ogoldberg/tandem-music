// CRAFT.1: find recurring phrases in the melody and describe their returns. Pure and DOM-free.
import { beatSeconds } from "./bars.js";
import { detectKey } from "./harmony.js";
import { detectPhrases } from "./phrases.js";
import { cleanSections, sectionAt } from "./sections.js";
import { melodyFit } from "./tension.js";

const MIN_NOTES = 2;
// Allow small differences in how notes are played, without merging distinct rhythms.
const TIMING = 1 / 8;
const close = (a, b) => Math.abs(a - b) <= TIMING + 1e-6;

function shape(phrase, notes, beat) {
  const first = notes[phrase.indices[0]];
  const line = phrase.indices.map(i => {
    const n = notes[i];
    return { pitch: n.m - first.m, at: (n.t - first.t) / beat, held: n.d / beat };
  });
  return {
    ...phrase, line, pitch: first.m, length: (phrase.end - phrase.start) / beat,
    gaps: line.map((n, i) => line[i + 1] ? line[i + 1].at - n.at : 0),
  };
}

function sameRhythmStep(a, b, i) {
  return close(a.gaps[i], b.gaps[i]) && close(a.line[i].held, b.line[i].held);
}

// The longer phrase can lose a beat of notes. The notes either side keep their
// intervals and lengths, with anything after the cut starting one beat earlier.
function dropsBeat(long, short) {
  if (!close(long.length - short.length, 1)) return false;
  const a = long.line, b = short.line, lost = a.length - b.length;
  const same = (i, j, shift, pitch = 0) => a[i].pitch - pitch === b[j].pitch
    && close(a[i].held, b[j].held) && close(a[i].at - b[j].at, shift);
  if (a[lost - 1].at < 1 && close(a[lost].at, 1)
    && b.every((_, i) => same(i + lost, i, 1, a[lost].pitch))) return true;
  let prefix = 0, suffix = b.length;
  while (prefix < b.length && same(prefix, prefix, 0)) prefix++;
  while (suffix > 0 && same(suffix - 1 + lost, suffix - 1, 1)) suffix--;
  for (let cut = Math.max(1, suffix); cut <= prefix; cut++) {
    const stop = a[cut].at + 1;
    if (a[cut + lost - 1].at < stop && (!a[cut + lost] || a[cut + lost].at >= stop - TIMING)) return true;
  }
  return false;
}

// A near return keeps either the rhythm with a changed ending, or the intervals with
// a local rhythm change. Compare every return directly with the reference phrase.
function compare(a, b) {
  const n = a.line.length;
  if (n !== b.line.length) {
    if (n > b.line.length) return dropsBeat(a, b) ? "drop" : null;
    return dropsBeat(b, a) ? "add" : null;
  }
  for (let i = 0; i < n - 1; i++) if (a.line[i].pitch !== b.line[i].pitch) return null;
  const ending = b.line[n - 1].pitch - a.line[n - 1].pitch;
  const timing = a.line.reduce((sum, _, i) => sum + Number(!sameRhythmStep(a, b, i)), 0);
  // Keep at least two intervals before a changed ending.
  if (ending) return n >= 4 && !timing ? (ending > 0 ? "higher" : "lower") : null;
  if (!timing && a.line.every((step, i) => close(step.at, b.line[i].at))) return "same";
  if (timing > Math.floor(n / 2) || Math.abs(b.length - a.length) > 1 + TIMING) return null;
  if (close(a.length - b.length, 1)) return "drop";
  if (close(b.length - a.length, 1)) return "add";
  return "rhythm";
}

function strongestRepeat(phrases) {
  let best = null;
  for (const reference of phrases) {
    const matches = [];
    let exact = 0;
    for (const phrase of phrases) {
      const change = compare(reference, phrase);
      if (change) matches.push({ phrase, change });
      if (change === "same") exact++;
    }
    if (matches.length < 2) continue;
    if (!best || matches.length > best.matches.length
      || (matches.length === best.matches.length && (exact > best.exact
        || (exact === best.exact && reference.line.length > best.reference.line.length)))) {
      best = { reference, matches, exact };
    }
  }
  return best;
}

function median(values) {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length ? (sorted[mid] + sorted[Math.floor((sorted.length - 1) / 2)]) / 2 : 0;
}

function features(phrase, fits) {
  const leaps = phrase.line.slice(1).map((n, i) => Math.abs(n.pitch - phrase.line[i].pitch));
  const held = phrase.line.map(n => n.held);
  const chords = phrase.indices.map(i => fits[i]).filter(f => f?.chord);
  const outside = chords.filter(f => f.fit !== "chord").length;
  return { leaps, held, outside, chords: chords.length };
}

function standouts(here, neighbors) {
  const out = [];
  const leap = Math.max(...here.leaps);
  if (leap >= Math.max(5, median(neighbors.flatMap(n => n.leaps)) + 2)) {
    out.push(`The melody leaps ${leap} semitones.`);
  }
  const held = Math.max(...here.held);
  if (held >= 0.99 && held > median(neighbors.flatMap(n => n.held)) * 1.5) {
    out.push("A note is held for a beat or more.");
  }
  const outside = neighbors.reduce((sum, n) => sum + n.outside, 0);
  const chords = neighbors.reduce((sum, n) => sum + n.chords, 0);
  if (here.outside && here.outside / here.chords > (chords ? outside / chords : 0)) {
    out.push(here.outside === 1 ? "A note is outside the chord." : `${here.outside} notes are outside their chords.`);
  }
  return out;
}

const VARIATIONS = {
  higher: "The last note goes higher.",
  lower: "The last note goes lower.",
  rhythm: "The rhythm is different.",
  drop: "A beat is dropped.",
  add: "A beat is added.",
};

// Returns are in time order, including the reference. Each belongs to the marked section
// where it starts. Sections with no occurrence are included with a count of zero.
export function readHook({ notes = [], bpm, harmony = [], sections } = {}, { key } = {}) {
  const blocks = cleanSections(sections);
  const counts = blocks.map(section => ({ ...section, count: 0 }));
  const beat = beatSeconds(bpm);
  const phrases = detectPhrases(notes, { bpm }).map(p => shape(p, notes, beat));
  const best = strongestRepeat(phrases.filter(p => p.line.length >= MIN_NOTES));
  if (!best) return { reference: null, returns: [], sections: counts };
  const { reference, matches } = best;
  const chordKey = harmony.length && (key ?? detectKey(notes) ?? detectKey(harmony) ?? { tonic: 0, mode: "major" });
  const fits = chordKey ? melodyFit(notes, harmony, { bpm, key: chordKey }).notes : [];
  const hookPhrases = new Set(matches.map(m => m.phrase));
  const other = phrases.filter(p => !hookPhrases.has(p)).map(p => ({ start: p.start, features: features(p, fits) }));
  let next = 0;
  const returns = matches.map(({ phrase, change }) => {
    while (next < other.length && other[next].start < phrase.start) next++;
    const neighbors = other.slice(Math.max(0, next - 1), next + 1).map(p => p.features);
    const section = sectionAt(blocks, phrase.start);
    if (section >= 0) counts[section].count++;
    const startShift = phrase.pitch - reference.pitch, variations = [];
    if (startShift) {
      const steps = Math.abs(startShift);
      variations.push(`It starts ${steps} semitone${steps === 1 ? "" : "s"} ${startShift > 0 ? "higher" : "lower"}.`);
    }
    if (VARIATIONS[change]) variations.push(VARIATIONS[change]);
    return {
      from: phrase.start, to: phrase.end, indices: phrase.indices, section, startShift, variations,
      standouts: standouts(features(phrase, fits), neighbors),
    };
  });
  return { reference: matches.findIndex(m => m.phrase === reference), returns, sections: counts };
}
