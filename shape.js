// GROW.4: Song shape, the song as a row of blocks (SONG.1's sections, in whole bars). A song with no sections is one
// block, the idea, which is not written into the project until the first thing done to it (Play it again, Earlier,
// Later, Remove, a new name): that edit marks it (`ideaBlock`) and pins the bar grid (GROW.1) at the same time
// (`withIdea`), so the bars a repeat copies stay where they were heard.
// Pure, DOM-free: index.html and the Node tests import it.

import { BEATS_PER_BAR, barGrid, barsBetween, beatSeconds, pickup, songBars } from "./bars.js";
import { MAX_EVENTS, MAX_SECTIONS, MAX_TIME, SECTION_PARTS, addEnding, addIntro, cleanSections, deleteSection, moveSection, repeatSection } from "./sections.js";
import { cleanPlaced, clipsOf, deleteClips, insertClips, placedSeconds, withClips } from "./placement.js";
import { barPattern, DRUM_ROWS, stepTolerance } from "./steps.js";
import { grooveHits, withFills } from "./beats.js";
import { detectKey, generateHarmony } from "./harmony.js";
import { fillFor, harmonyStyle } from "./genre.js";

export const IDEA_NAME = "Your idea";
const EPS = 1e-3;
const round3 = x => Math.round(x * 1000) / 1000;
// How far from a bar line a block may end and a new part still follow it on that bar line (sections.js BAR_DRIFT).
const BAR_DRIFT = 0.02;

// The idea as one block of whole bars: from the bar the song's first bar starts on (bars.js songBars: the bar after a
// pickup, which stays before the block as its lead-in) to the bar line at or after `end`, the end of everything the song
// has (every part and recording). `tune` is where the tune (the melody and the voice) ends: when its whole bars are fewer
// than the song's (a short hum over a starter beat), `sung` offers the block to the end of the tune instead, and
// `asSung` takes it. Returns {name, from, to, bars, pickup, sung}: sung is {from, to, bars} or null. Throws when the song
// has nothing in it.
export function ideaBlock(project, { end = 0, tune = 0, asSung = false } = {}) {
  if (!(Number(end) > EPS)) throw Error("Sing or add something first: the song has nothing to shape yet.");
  const { bar } = barGrid(project);
  const whole = songBars(project, end), from = whole.start;
  let sung = null;
  if (Number(tune) > EPS) {
    const bars = songBars(project, tune).bars;
    if (bars < whole.bars) sung = { from: round3(from), to: round3(from + bars * bar), bars };
  }
  const bars = asSung && sung ? sung.bars : whole.bars;
  const to = round3(from + bars * bar);
  if (to > MAX_TIME + EPS) throw Error(`The song is longer than ${MAX_TIME} seconds.`);
  return { name: IDEA_NAME, from: round3(from), to, bars, pickup: pickup(project), sung };
}

// The project's fields once the idea is written: {sections, grid}, the one block and the bar grid pinned where it is
// now (a grid already pinned is kept). Refused when the song has sections already.
export function withIdea(project, block) {
  if (cleanSections(project.sections).length) throw Error("The song has its blocks already.");
  const { origin } = barGrid(project);
  return {
    sections: cleanSections([{ name: block.name, from: block.from, to: block.to }]),
    grid: project.grid != null ? { ...project.grid } : { origin },
  };
}

// A block's length in words: whole bars on the song's grid ("4 bars"), else seconds ("1.2 s") for a block marked by the
// beat on the Timeline that is not a whole number of bars.
export function blockLength(project, block) {
  const grid = barGrid(project), n = barsBetween(block.from, block.to, grid);
  if (n > 0 && Math.abs(n * grid.bar - (block.to - block.from)) < 2 * EPS) return n === 1 ? "1 bar" : n + " bars";
  return (block.to - block.from).toFixed(1) + " s";
}

// m:ss for a length in seconds.
export function clock(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
}

// The Song shape tile's state line: "One part, 0:10" for a song with no sections, else the blocks' names and the
// length ("Verse, Verse, Chorus, 1:12"); a long list is cut after six names. "Nothing yet" for an empty song.
export function shapeLine(sections, seconds) {
  if (!(Number(seconds) > 0.5)) return "Nothing yet";
  const list = cleanSections(sections);
  if (!list.length) return "One part, " + clock(seconds);
  const names = list.map(s => s.name), shown = names.length > 6 ? [...names.slice(0, 6), "and " + (names.length - 6) + " more"] : names;
  return shown.join(", ") + ", " + clock(seconds);
}

// GROW.7: the parts of a song in plain words, for a person who has never been told what a verse is. Shown under the
// chosen block and in the Song shape view's "What the parts are called".
export const PART_WORDS = Object.freeze({
  [IDEA_NAME]: "What you sang, as one part. Name it once you know what it is.",
  Intro: "A few bars before the singing starts. It sets the speed and the mood.",
  Verse: "Tells the story. The tune stays the same each time; the words usually change.",
  "Pre-chorus": "A short lift that leads into the chorus.",
  Chorus: "The part people sing along to. The same tune and the same words every time.",
  Bridge: "Something different near the end, so the last chorus feels fresh.",
  Solo: "An instrument takes the tune for a while.",
  Outro: "The ending: the song comes to rest.",
});
export const partWords = name => PART_WORDS[name] ?? "";

// Song shape's one line of what to do next, from the blocks the song has.
export function shapeHint(sections) {
  const list = cleanSections(sections), parts = list.filter(s => !ENDS.includes(s.name));
  if (parts.length <= 1) return "A song is usually a few parts that come back. Make it a song lays yours out for you to hear, or build it by hand with Play it again after this.";
  if (new Set(parts.map(s => s.name)).size === 1) return "Listen through. If it feels long, choose a block and Remove it. A second part, a chorus, would give the song somewhere to go.";
  return "Listen through from the start. Choose a block to move it, play it again or remove it.";
}

// GROW.7: Make it a song. The shapes proposed for the song's parts: each differently named block once (an Intro and an
// Outro the song has stay where they are). Every proposal is made of the studio's own tools only: Play it again
// (repeatSection) and Earlier (moveSection) for the order, SONG.3's intro and ending, BEAT.2's fill before a part, and,
// for a song with a tune and no chords or no drums, the chord generator and a starter beat under the parts. It never
// writes a tune, and a block's own notes are never changed. A piece a generator cannot make is left out and named.
const ENDS = Object.freeze(["Intro", "Outro"]);
const EDIT_KEYS = Object.freeze([...SECTION_PARTS, "placed", "sections"]);
const ORIGINAL = Symbol("original");
const plain = ({ [ORIGINAL]: _, ...e }) => e;
const take = (p, r) => ({ ...p, ...Object.fromEntries(EDIT_KEYS.map(k => [k, r[k]])) });
// PROV.1: adds to `wrote` each note part `after` holds more notes or hits of than `before`: a step that only copies
// (Play it again, the intro's first bars) adds to a part it writes in, and only moves or cuts the others.
const grew = (wrote, before, after) => {
  for (const k of SECTION_PARTS) if ((after[k] || []).length > (before[k] || []).length) wrote.add(k);
};

// The song's parts: {name, index} for each block that is not an Intro or an Outro. Refused when a name comes twice
// (the song has its repeats already) or an Intro or Outro sits between parts.
export function shapeParts(sections) {
  const list = cleanSections(sections), parts = [];
  list.forEach((s, index) => { if (!ENDS.includes(s.name)) parts.push({ name: s.name, index }); });
  if (!parts.length) throw Error("Sing or add something first: the song has nothing to shape yet.");
  if (new Set(parts.map(x => x.name)).size < parts.length) throw Error("The song has its shape already: a part comes more than once. Undo it, or remove the repeats, to try another shape.");
  if (parts[parts.length - 1].index - parts[0].index !== parts.length - 1) throw Error("An intro or ending sits between the song's parts: move it to the start or the end first.");
  return parts;
}

// The shapes on offer for n parts, as {id, name, why, order, fills, intro}: order lists the parts by number (A is the
// first part that is not the chorus, B the chorus: the part called Chorus, else the last), fills the places in the
// order a drum fill leads into. Every shape ends on an ending.
function templates(parts) {
  const n = parts.length;
  if (n === 1) {
    const a = parts[0].name === IDEA_NAME ? "your idea" : "the " + parts[0].name.toLowerCase(), A = a[0].toUpperCase() + a.slice(1);
    return [
      { id: "three", name: "Three times round", order: [0, 0, 0], fills: [2], intro: true,
        why: `A short lead-in, ${a} three times with a drum fill before the last, and an ending. A tune that comes back is what makes it a song.` },
      { id: "short", name: "Short and sweet", order: [0, 0], fills: [], intro: false,
        why: `${A} twice and an ending. Good for a jingle or a first sketch.` },
      { id: "long", name: "The long one", order: [0, 0, 0, 0], fills: [2, 3], intro: true,
        why: `A lead-in, ${a} four times and an ending. Room to change the words each time round.` },
    ];
  }
  const named = parts.findIndex(x => x.name === "Chorus"), b = named >= 0 ? named : n - 1;
  const others = parts.map((_, i) => i).filter(i => i !== b), a = others[0], rest = others.slice(1);
  const A = parts[a].name, B = parts[b].name, at = order => order.map((x, i) => (x === b ? i : -1)).filter(i => i > 0);
  const make = (id, name, order, why) => ({ id, name, order, fills: at(order), intro: true, why });
  if (!rest.length) return [
    make("classic", `${A}, ${A}, ${B}`, [a, a, b, a, b, b],
      `${A} twice, then ${B}; ${A} again, and ${B} twice to finish. The most common shape there is: the story first, then the part people sing along to.`),
    make("quick", "Straight to it", [a, b, a, b, b], `${A} and ${B} take turns, and ${B} comes twice at the end. Shorter, and it reaches ${B} sooner.`),
    make("hook", `Start with ${B}`, [b, a, b, a, b], `${B} first, so the song opens on its strongest part, then ${A} and ${B} in turn.`),
  ];
  const middle = rest.map(i => parts[i].name).join(" and ");
  return [
    make("change", "With a change near the end", [a, a, b, a, b, ...rest, b, b],
      `${A} twice, ${B}, ${A}, ${B}, then ${middle} for a change, and ${B} twice to finish.`),
    make("shorter", "The shorter one", [a, b, a, b, ...rest, b], `${A} and ${B} take turns, ${middle} for a change, and ${B} once more.`),
  ];
}

// `base` with its parts in `order`: each part repeated to the number of times it comes, then moved into place one
// step at a time. Returns the project and nothing else changed.
function arrange(base, parts, order, lengths, wrote) {
  let p = base;
  const tags = cleanSections(p.sections).map((_, i) => parts.findIndex(x => x.index === i));
  parts.forEach((_, k) => {
    for (let need = order.filter(x => x === k).length - 1; need > 0; need--) {
      const i = tags.indexOf(k);
      const q = take(p, repeatSection(p, i, { lengths }));
      grew(wrote, p, q);
      p = q;
      tags.splice(i + 1, 0, k);
    }
  });
  const first = tags.findIndex(x => x >= 0);
  order.forEach((k, j) => {
    let q = tags.indexOf(k, first + j);
    for (; q > first + j; q--) {
      p = take(p, moveSection(p, q, -1, { lengths }));
      [tags[q - 1], tags[q]] = [tags[q], tags[q - 1]];
    }
  });
  return p;
}

// The proposals for `project`: [{id, name, why, blocks, seconds, added, left, wrote, replaced, project}]. wrote lists the note
// parts the proposal copies or writes notes in (PROV.1: Keep it credits Tandem with those, and a part it only moves or
// cuts keeps its makers); replaced, those of them left with none of the song's own notes (Tandem's alone). `project` holds the fields
// Keep it writes in one edit (the note parts, placed, sections, and grid when the idea was written with it); blocks are
// the block names in order, seconds where the song stops (the last block's end, or later when there is no ending and
// something plays on after it), added what the generators made ("chords", "a beat",
// "an intro", "a drum fill", "an ending", or "an ending on the last time round" when the last part is all ending) and left the pieces left out, each with its reason.
// idea: the block of a song with no sections (ideaBlock), written first with the bar grid pinned. key: the key for the
// chords and the ending (the melody's own when null). lengths: the recordings, by channel, as for Repeat. groove: the
// starter beat for a song without drums. fill: the fill (the genre's when null). heard: the recordings the mix lets
// through, by channel as lengths (none when not given): only these can make a block with no tune the block's.
export function proposeShapes(project, { idea = null, key = null, lengths = {}, heard = {}, groove = "straight", fill = null } = {}) {
  // Each note and hit the song holds now is marked ORIGINAL (a symbol, so the section edits' copies keep it and the saved
  // project does not), for build to tell a part that still holds some of them from one the ending and the cuts wrote anew.
  let base = { ...project, ...Object.fromEntries(SECTION_PARTS.map(k => [k, (project[k] || []).map(e => ({ ...e, [ORIGINAL]: true }))])) }, grid = null;
  if (!cleanSections(base.sections).length) {
    if (!idea) throw Error("Sing or add something first: the song has nothing to shape yet.");
    // A tune that is all before the first bar line (a pickup and nothing after it) leaves the block with no tune to
    // repeat: say so rather than offer the block empty, with the tune once inside the Intro. A recording heard in the
    // mix that plays on for a beat or more inside the block (the voice singing past its notes, a layer, the band) is
    // the block's, and the block is repeated with it as before; a muted take (a hum's voice is muted by default) and
    // its silent tail are not.
    const notes = base.notes || [];
    if (notes.length && !notes.some(n => n.t >= idea.from - EPS && n.t < idea.to - EPS)
      && !recordingInBlock(base, idea, heard, beatSeconds(base.bpm))) {
      throw Error("The tune is all before the first bar line, so there is no bar of it to repeat. Sing on past the first beat, or mark a block on the Timeline.");
    }
    const first = withIdea(base, idea);
    base = { ...base, ...first };
    grid = first.grid;
  }
  const parts = shapeParts(base.sections), list = cleanSections(base.sections);
  const added = [], left = [], tune = (base.notes || []).length > 0, wrote = new Set();
  const useKey = key ?? detectKey(base.notes || []);
  if (tune && !(base.harmony || []).length) {
    try { base.harmony = generateHarmony(base, { style: "chords", key: useKey, feel: harmonyStyle(base.genre) }).notes; added.push("chords"); wrote.add("harmony"); }
    catch (e) { left.push("No chords: " + e.message); }
  }
  if (!(base.drums || []).length) {
    try {
      const from = list[parts[0].index].from, to = list[parts[parts.length - 1].index].to;
      base.drums = grooveHits(groove, { bpm: base.bpm, bars: Math.max(1, barsBetween(from, to, barGrid(base))), from }).filter(h => h.t < to - EPS);
      added.push("a beat");
      wrote.add("drums");
    } catch (e) { left.push("No beat: " + e.message); }
  }
  const out = [], errors = [];
  for (const t of templates(parts)) {
    try { out.push(build(base, parts, t, { key: useKey, lengths, fill: fill ?? fillFor(base.genre), added, left, grid, wrote })); }
    catch (e) { errors.push(e.message); }
  }
  const seen = new Set(), unique = out.filter(x => { const k = x.blocks.join("|"); return seen.has(k) ? false : (seen.add(k), true); });
  if (!unique.length) throw Error(errors[0] ?? "There is no shape to offer for this song.");
  return unique;
}

// `p` stopping at `end`: every note and hit that starts at or after it goes, a note held across it stops there, and
// each recording plays to there and no further (its clips are cut; no audio is). The same fields as a section edit's.
function cutAfter(p, end, lengths) {
  const out = { ...p };
  const runsOn = e => e.t >= end - EPS || (isFinite(e.d) && e.t + e.d > end + EPS);
  for (const k of SECTION_PARTS) if ((p[k] || []).some(runsOn)) {
    out[k] = p[k].filter(e => e.t < end - EPS).map(e => (runsOn(e) ? { ...e, d: round3(end - e.t) } : e));
  }
  let placed = cleanPlaced(p.placed);
  const keys = new Set([...Object.keys(placed || {}), ...Object.entries(lengths || {}).filter(([, s]) => s > 0).map(([k]) => k)]);
  for (const key of keys) {
    const seconds = lengths?.[key] || 0, stop = placedSeconds(placed, key, seconds);
    if (stop > end + EPS) placed = withClips(placed, key, deleteClips(clipsOf(placed, key, seconds), { from: end, to: stop }, key), seconds);
  }
  return { ...out, placed };
}

// Where the recordings the person made (the voice and the recorded layers) stop inside `block`, else 0.
function recordedEnd(p, block, lengths) {
  const placed = cleanPlaced(p.placed);
  let end = 0;
  for (const [key, seconds] of Object.entries(lengths || {})) {
    if (!(seconds > 0) || !(key === "voice" || key.startsWith("layer-"))) continue;
    for (const c of clipsOf(placed, key, seconds)) {
      const stop = c.at + c.to - c.from;
      if (c.at < block.to - EPS && stop > block.from + EPS) end = Math.max(end, Math.min(stop, block.to));
    }
  }
  return end;
}

// Whether any recording in `lengths` plays for at least `least` seconds inside the block, where it is placed.
function recordingInBlock(p, block, lengths, least) {
  const placed = cleanPlaced(p.placed);
  return Object.entries(lengths || {}).some(([key, seconds]) => seconds > 0 && clipsOf(placed, key, seconds).some(c => {
    const start = Math.max(c.at, block.from), stop = Math.min(c.at + c.to - c.from, block.to);
    return stop - start >= least - EPS;
  }));
}

// Where the last thing in `p` stops: the notes' ends, the last drum hit and every recording.
function heardEnd(p, lengths) {
  const placed = cleanPlaced(p.placed);
  return Math.max(0, ...SECTION_PARTS.flatMap(k => (p[k] || []).map(e => e.t + (isFinite(e.d) ? e.d : 0))),
    ...Object.entries(lengths || {}).map(([key, seconds]) => (seconds > 0 ? placedSeconds(placed, key, seconds) : 0)));
}

function build(base, parts, t, { key, lengths, fill, added, left, grid, wrote: generated }) {
  const made = [...added], not = [...left], wrote = new Set(generated);
  let p = arrange(base, parts, t.order, lengths, wrote);
  const has = name => cleanSections(p.sections).some(s => s.name === name);
  if (t.intro && !has("Intro")) {
    try { const q = take(p, addIntro(p, { bars: 2, lengths })); grew(wrote, p, q); p = q; made.push("an intro"); }
    catch (e) { not.push("No intro: " + e.message); }
  }
  if (t.fills.length && (p.drums || []).length) {
    const slots = cleanSections(p.sections).filter(s => !ENDS.includes(s.name));
    const lines = t.fills.map(i => ({ from: slots[i].from, to: slots[i].from }));
    const r = withFills(p.drums, fill, { bpm: p.bpm, origin: barGrid(p).origin, sections: lines });
    if (r.lines.length) { p = { ...p, drums: r.drums }; wrote.add("drums"); made.push(r.lines.length === 1 ? "a drum fill" : "drum fills"); }
  }
  if (!has("Outro")) {
    try {
      if (!key) throw Error("choose a key in the Chords view first.");
      // The ending is the bar of the tune's last note, and runs on while the person's own recording does in the last
      // part, so nothing they recorded there is cut: it is heard out over the held chord.
      const lastPart = cleanSections(p.sections).filter(s => !ENDS.includes(s.name)).pop();
      const r = addEnding(p, { key, lengths, through: recordedEnd(p, lastPart, lengths) });
      if (r.sections[r.index].from < lastPart.from - EPS) throw Error("the last part has no tune to end on.");
      p = take(p, r);
      // The ending writes its chord, and its kick and snare when there is a beat.
      wrote.add("harmony");
      if (r.drums.length) wrote.add("drums");
      // What was left of the last part after the ending's bar (a beat running on past the tune) goes, so the song stops there.
      for (let i = cleanSections(p.sections).length - 1; i > r.index; i--) p = take(p, deleteSection(p, i, { lengths }));
      // And what runs on after it in no block (a starter beat or a recording longer than the tune as sung).
      p = cutAfter(p, cleanSections(p.sections)[r.index].to, lengths);
      // A part of one bar is its own ending: its last time round is the Outro, tune and all.
      made.push(r.sections[r.index].from <= lastPart.from + EPS ? "an ending on the last time round" : "an ending");
    } catch (e) { not.push("No ending: " + e.message); }
  } else {
    // The song has its ending: when it is the last block, what plays after it in no block goes too, and that is said.
    const last = cleanSections(p.sections).pop();
    if (last.name === "Outro") {
      const cut = cutAfter(p, last.to, lengths), same = k => JSON.stringify(cut[k] ?? null) === JSON.stringify(p[k] ?? null);
      if (!EDIT_KEYS.every(same)) { p = cut; not.push("What played after the ending is left out"); }
    }
  }
  const sections = cleanSections(p.sections);
  // A part written here that holds none of the song's own notes or hits any more (its only chord was in the ending's bar,
  // its beat ran on past the tune and was cut) is Tandem's alone (#198 review round 10): Keep it replaces its makers.
  const replaced = SECTION_PARTS.filter(k => wrote.has(k) && (p[k] || []).length && !p[k].some(e => e[ORIGINAL]));
  const result = Object.fromEntries(EDIT_KEYS.map(k => [k, SECTION_PARTS.includes(k) ? (p[k] || []).map(plain) : p[k] ?? (k === "placed" ? null : [])]));
  if (grid) result.grid = grid;
  return { id: t.id, name: t.name, why: t.why, blocks: sections.map(s => s.name), seconds: round3(Math.max(sections[sections.length - 1].to, heardEnd(p, lengths))), added: made, left: not, wrote: SECTION_PARTS.filter(k => wrote.has(k)), replaced, project: result };
}

// What a proposal did, in one sentence for the trial: "Added chords, a beat and an ending. No intro: ...".
export function shapeReport(proposal) {
  const a = proposal.added, list = a.length > 1 ? a.slice(0, -1).join(", ") + " and " + a[a.length - 1] : a[0];
  return [a.length ? "Added " + list + "." : "", ...proposal.left.map(x => (/[.!?]$/.test(x) ? x : x + "."))].filter(Boolean).join(" ");
}

// GROW.6a: Add a new part. An empty block of PART_BARS bars put right after block i, for a part sung later (GROW.6b
// records into it). Everything from the block's end on moves later by the new part, the recordings' clips with it
// (placement.js insertClips: a recording playing across that point is split there, and nothing plays in the gap); a note
// held into the new part from before stops at its start, so the part is empty. The beat is carried on: the hits of the
// bar before it (steps.js barPattern: on the steps and off them, each with its level) are played in each of its bars. With
// `chordsFrom` (a block's index, as before the part is put in) that block's chords are copied in from the part's start,
// round again until it is full and cut at its end. The melody and the harmony voice get nothing: an empty block is never
// filled with notes the person did not sing. The block must end on a bar line, and the bar grid is pinned where it is, so
// the new bars stay bars. Returns {notes, harmony, voice2, drums, placed, sections, grid, index, beat, chords}: index is
// the new part's, beat whether a beat was carried on, chords how many chord notes were copied in.
export const PART_BARS = Object.freeze([4, 8]);
const PART_NAMES = Object.freeze(["Chorus", "Bridge", "Verse"]);
const PART_LABELS = { notes: "melody", harmony: "chords", voice2: "harmony voice", drums: "drums" };

// The new part's name: the first of Chorus, Bridge and Verse the song has no block of, else Chorus.
export function newPartName(sections) {
  const names = new Set((sections || []).map(s => s.name));
  return PART_NAMES.find(n => !names.has(n)) ?? PART_NAMES[0];
}

export function addPart(project, i, { bars = 4, chordsFrom = null, name = null, lengths = {} } = {}) {
  if (!PART_BARS.includes(bars)) throw Error("Choose a new part of 4 or 8 bars.");
  const list = cleanSections(project.sections);
  if (!Number.isInteger(i) || i < 0 || i >= list.length) throw Error("There is no such block: choose one first.");
  if (list.length >= MAX_SECTIONS) throw Error(`A song can have at most ${MAX_SECTIONS} blocks.`);
  // Blocks are kept to the millisecond, so a block's end can be a little off its bar line (sections.js BAR_DRIFT): the
  // part's end is worked out from the grid's bar number, not by adding a rounded length, so parts added one after
  // another stay on the bar lines; everything later moves by end - start.
  const grid = barGrid(project), { bar, origin } = grid, start = list[i].to;
  const at = (start - origin) / bar, first = Math.round(at);
  if (start < origin - EPS || Math.abs(at - first) * bar > BAR_DRIFT) throw Error(`${list[i].name} does not end on a bar line, so a part of whole bars cannot follow it. Choose a block that does.`);
  const end = round3(origin + (first + bars) * bar), len = end - start;
  if (list[list.length - 1].to + len > MAX_TIME + EPS) throw Error(`The song would go past ${MAX_TIME} seconds.`);
  // A hit played up to a step's tolerance before the part's start (steps.js stepTolerance, as barPattern reads it) is
  // the next block's first beat, so it moves with that block.
  const hitTol = stepTolerance(bar / (BEATS_PER_BAR * 4));
  const out = {};
  for (const part of SECTION_PARTS) {
    const events = Array.isArray(project[part]) ? project[part] : [];
    const from = start - (part === "drums" ? hitTol : EPS);
    out[part] = events.map(ev => {
      if (ev.t >= from) return { ...ev, t: round3(ev.t + len) };
      if ("d" in ev && ev.t + ev.d > start + EPS) return { ...ev, d: round3(start - ev.t) };
      return { ...ev };
    });
  }
  // The beat: every hit of the bar before the part, in each of its bars.
  const before = first - 1;
  let carried = [];
  if (before >= 0 && (project.drums || []).length) {
    const pat = barPattern(project.drums, grid, before), hits = [...DRUM_ROWS.flatMap(k => pat.cells[k].filter(Boolean)), ...pat.off.map(({ at: _, ...h }) => h)];
    for (let b = 0; b < bars; b++) {
      const shift = (first + b - before) * bar;
      for (const h of hits) carried.push({ ...h, t: round3(h.t + shift) });
    }
    carried = carried.filter(h => h.t < end - EPS);
  }
  out.drums = [...out.drums, ...carried].sort((a, b) => a.t - b.t || DRUM_ROWS.indexOf(a.k) - DRUM_ROWS.indexOf(b.k));
  // The chords of block chordsFrom, from where it was before the part was put in.
  let copied = [];
  if (chordsFrom != null) {
    const src = list[chordsFrom];
    if (!src) throw Error("There is no such block to copy the chords of.");
    const srcLen = src.to - src.from;
    const chords = (project.harmony || []).filter(n => n.t >= src.from - EPS && n.t < src.to - EPS);
    if (!chords.length) throw Error(`${src.name} has no chords to copy: add chords to it first, or add the part without them.`);
    for (let k = 0; k * srcLen < len - EPS; k++) {
      for (const n of chords) {
        const t = round3(start + k * srcLen + (n.t - src.from));
        if (t >= end - EPS) continue;
        copied.push({ ...n, t, d: round3(Math.min(n.d, src.to - n.t, end - t)) });
      }
    }
    out.harmony = [...out.harmony, ...copied].sort((a, b) => a.t - b.t);
  }
  for (const part of SECTION_PARTS) {
    if (out[part].length > MAX_EVENTS) throw Error(`The ${PART_LABELS[part]} would have more than ${MAX_EVENTS} notes.`);
    if (out[part].some(ev => ev.t > MAX_TIME + EPS)) throw Error(`The ${PART_LABELS[part]} would go past ${MAX_TIME} seconds.`);
  }
  // Where every recording plays: each channel's clips with the gap opened (a channel with no entry is the whole recording).
  let placed = cleanPlaced(project.placed);
  const keys = new Set([...Object.keys(placed || {}), ...Object.entries(lengths || {}).filter(([, s]) => s > 0).map(([k]) => k)]);
  for (const key of keys) {
    const seconds = lengths?.[key] || 0;
    placed = withClips(placed, key, insertClips(clipsOf(placed, key, seconds), start, len, key), seconds);
  }
  const sections = cleanSections([
    ...list.slice(0, i + 1), { name: name ?? newPartName(list), from: round3(start), to: end },
    ...list.slice(i + 1).map(x => ({ ...x, from: round3(x.from + len), to: round3(x.to + len) })),
  ]);
  return {
    ...out, placed, sections, grid: project.grid != null ? { ...project.grid } : { origin },
    index: i + 1, beat: carried.length > 0, chords: copied.length,
  };
}
