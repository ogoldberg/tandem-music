// SEQ.1: the beat as a grid of steps. The drum hits ({k, t, v?}, the project's drum part) stay the only thing stored: a
// bar is read into steps (barPattern) and steps are written back into bars (withPattern), so every exporter, the chat
// and the section edits go on reading hits. One bar of 4/4 is sixteen steps, or twelve when its hits sit on triplets
// (a shuffle bar). A hit that is not on a step (a beatboxed bar, a swung hi-hat) is kept where it is and only moves
// when the person taps the step it is nearest (toggleStep). Pure, DOM-free: index.html and the Node tests import it.

import { MAX_HITS, MAX_TIME } from "./beats.js";
import { BEATS_PER_BAR, barGrid } from "./bars.js";

export const DRUM_ROWS = Object.freeze(["kick", "snare", "hat"]);
// A bar of 4/4 (bars.js) is sixteen sixteenths, or twelve eighth-note triplets.
const SIXTEENTHS = BEATS_PER_BAR * 4, TRIPLETS = BEATS_PER_BAR * 3;
export const STEP_CHOICES = Object.freeze([SIXTEENTHS, TRIPLETS]);
// Where a tapped step is written: this bar, every bar of the section the bar is in, or every bar of the song.
export const SCOPES = Object.freeze(["bar", "section", "song"]);

const ORDER = { kick: 0, snare: 1, hat: 2 };
const round6 = x => Math.round(x * 1e6) / 1e6;
const EPS = 1e-6;

// How far a hit may sit from a step and still be on it: 10 ms, or an eighth of a step at a speed so fast that a step
// is shorter than 80 ms.
export const stepTolerance = stepSeconds => Math.min(0.01, stepSeconds / 8);

function lengths(grid) {
  const bar = Number(grid?.bar), origin = Number(grid?.origin ?? 0);
  if (!(bar > 0) || !Number.isFinite(origin)) throw Error("Set a tempo first.");
  return { bar, origin };
}

// The bar `t` seconds is in, counted from 0 at the bar grid's first bar line; the lead-in before it is no bar (-1).
export function barAt(t, grid) {
  const { bar, origin } = lengths(grid);
  const tol = stepTolerance(bar / SIXTEENTHS);
  return t < origin - tol ? -1 : Math.max(0, Math.floor((Number(t) - origin + tol) / bar));
}

// How many bars the step grid can show: enough to reach `end` seconds and the last hit, at least one.
export function barCount(drums, grid, end = 0) {
  const { bar, origin } = lengths(grid);
  const last = Math.max(Number(end) || 0, ...(drums || []).map(h => Number(h.t) + EPS));
  return Math.max(1, Math.ceil((last - origin) / bar - EPS));
}

const startOf = (b, { bar, origin }) => origin + b * bar;

// The hits of `drums` in bar `b`, each with its index in `drums`: from a step's tolerance before the bar line to the same
// before the next one, so a hit a few milliseconds early is on the bar's first step.
function hitsIn(drums, b, grid) {
  const { bar } = lengths(grid), tol = stepTolerance(bar / SIXTEENTHS), start = startOf(b, lengths(grid));
  const out = [];
  (drums || []).forEach((h, i) => { const t = Number(h.t); if (t >= start - tol && t < start + bar - tol) out.push({ h, i }); });
  return out;
}

// The step `t` falls on in a bar from `start` with `steps` steps, or -1 when it is not within the tolerance of one.
function stepOf(t, start, stepSeconds, steps) {
  const x = (t - start) / stepSeconds, s = Math.round(x);
  return s >= 0 && s < steps && Math.abs(x - s) * stepSeconds <= stepTolerance(stepSeconds) + EPS ? s : -1;
}

// Sixteen steps, or twelve when more of the bar's hits sit on the triplet steps than on the sixteenths (the four beats
// are on both, so they do not count).
function stepsFor(hits, start, bar) {
  let sixteenths = 0, triplets = 0;
  for (const { h } of hits) {
    const s16 = stepOf(Number(h.t), start, bar / SIXTEENTHS, SIXTEENTHS), s12 = stepOf(Number(h.t), start, bar / TRIPLETS, TRIPLETS);
    if (s16 >= 0 && s16 % (SIXTEENTHS / BEATS_PER_BAR) === 0) continue;
    if (s16 >= 0) sixteenths++;
    else if (s12 >= 0) triplets++;
  }
  return triplets > sixteenths ? TRIPLETS : SIXTEENTHS;
}

const fieldsOf = h => { const { t, ...rest } = h; return rest; };

// Bar `b` of the drums as steps: {bar, start, length, steps, cells, off}. cells[k][s] is the hit of drum k on step s (a
// copy, with its other fields such as the level `v`), or null; off lists the bar's other hits, each a copy with `at`, its
// place in the bar from 0 up to 1: hits off the steps, a drum this grid has no row for, and a second hit on one step.
// `steps` (16 or 12) chooses the grid; without it the bar's own hits do (stepsFor).
export function barPattern(drums, grid, b, { steps } = {}) {
  const g = lengths(grid);
  if (!(Number.isInteger(b) && b >= 0)) throw Error("There is no such bar.");
  const start = startOf(b, g), hits = hitsIn(drums, b, grid);
  const n = steps ?? stepsFor(hits, start, g.bar);
  if (!STEP_CHOICES.includes(n)) throw Error("A bar is 16 or 12 steps.");
  const cells = Object.fromEntries(DRUM_ROWS.map(k => [k, Array(n).fill(null)])), off = [];
  for (const { h } of hits) {
    const s = stepOf(Number(h.t), start, g.bar / n, n);
    if (s >= 0 && cells[h.k] && !cells[h.k][s]) cells[h.k][s] = { ...h };
    else off.push({ ...h, at: round6(Math.min(1, Math.max(0, (Number(h.t) - start) / g.bar))) });
  }
  return { bar: b, start: round6(start), length: round6(g.bar), steps: n, cells, off };
}

// The pattern after a tap on step `s` of drum `k`: a set step is cleared; an empty one takes the nearest hit of that
// drum off the steps within half a step of it (it snaps there, keeping its level), else a new hit. {pattern, on}.
export function toggleStep(pattern, k, s) {
  if (!DRUM_ROWS.includes(k)) throw Error("There is no drum called " + k + ".");
  if (!(Number.isInteger(s) && s >= 0 && s < pattern.steps)) throw Error("There is no such step.");
  const cells = Object.fromEntries(Object.entries(pattern.cells).map(([d, row]) => [d, row.slice()]));
  let off = pattern.off.slice();
  if (cells[k][s]) {
    cells[k][s] = null;
    return { pattern: { ...pattern, cells, off }, on: false };
  }
  const place = s / pattern.steps, half = 0.5 / pattern.steps;
  let near = -1;
  off.forEach((h, i) => {
    if (h.k === k && Math.abs(h.at - place) <= half + EPS && (near < 0 || Math.abs(h.at - place) < Math.abs(off[near].at - place))) near = i;
  });
  if (near >= 0) {
    const { at, ...hit } = off[near];
    cells[k][s] = hit;
    off = off.filter((h, i) => i !== near);
  } else cells[k][s] = { k };
  return { pattern: { ...pattern, cells, off }, on: true };
}

// The bars a step is written into for a scope, in order: `bar` alone; every bar of the section it starts in; or every
// bar of the song. A wider scope leaves out bars with no drums at all (an intro without a beat stays without one), but
// always holds `bar`. A section is {from, to} in seconds (sections.js).
export function scopeBars(drums, grid, b, scope, { sections = [] } = {}) {
  const g = lengths(grid);
  if (!SCOPES.includes(scope)) throw Error("Write a step into this bar, this section or the whole song.");
  if (scope === "bar") return [b];
  const start = startOf(b, g), tol = stepTolerance(g.bar / SIXTEENTHS);
  let from = -Infinity, to = Infinity;
  if (scope === "section") {
    const sec = sections.find(x => start >= x.from - tol && start < x.to - tol);
    if (!sec) throw Error("This bar is in no section: choose this bar or the whole song.");
    from = sec.from - tol; to = sec.to - tol;
  }
  const bars = new Set([b]);
  for (const h of drums || []) {
    const k = barAt(Number(h.t), grid);
    if (k >= 0 && startOf(k, g) >= from && startOf(k, g) < to) bars.add(k);
  }
  return [...bars].sort((x, y) => x - y);
}

// The section `b` starts in, or null.
export function sectionOf(grid, b, sections = []) {
  const g = lengths(grid), start = startOf(b, g), tol = stepTolerance(g.bar / SIXTEENTHS);
  return sections.find(x => start >= x.from - tol && start < x.to - tol) ?? null;
}

// The drum part with `pattern` written into each bar of `bars`. Every step of the pattern is written, or with `only`
// ([{k, s}]) just those steps, so a tap changes the tapped step everywhere and leaves the rest of each bar as it was (a
// fill, a bar's own accents). A step the pattern sets keeps the hit already on it in that bar (its level too) or gains
// one with the pattern's fields; a step it clears loses the hits on it. Hits off the steps are kept, except in the
// pattern's own bar, where its `off` list is what stays (a hit snapped onto a step has left it). Hits of other bars and
// before the first bar line are untouched. In time order, kick, snare, hi-hat together.
export function withPattern(drums, grid, pattern, bars, { only = null } = {}) {
  const g = lengths(grid), n = pattern.steps, stepSeconds = g.bar / n;
  const writes = only ?? DRUM_ROWS.flatMap(k => pattern.cells[k].map((_, s) => ({ k, s })));
  for (const { k, s } of writes) if (!DRUM_ROWS.includes(k) || !(s >= 0 && s < n)) throw Error("There is no such step.");
  const targets = new Set(bars);
  let out = (drums || []).map(h => ({ ...h }));
  const drop = new Set(), add = [];
  for (const b of targets) {
    if (!(Number.isInteger(b) && b >= 0)) throw Error("There is no such bar.");
    const start = startOf(b, g), hits = hitsIn(out, b, grid);
    for (const { k, s } of writes) {
      const on = hits.filter(({ h }) => h.k === k && stepOf(Number(h.t), start, stepSeconds, n) === s);
      const want = pattern.cells[k][s];
      if (!want) { for (const { i } of on) drop.add(i); continue; }
      if (on.length) continue;
      const t = round6(start + s * stepSeconds);
      if (t <= MAX_TIME) add.push({ ...fieldsOf(want), k, t });
    }
    if (b === pattern.bar) {
      // The pattern's own bar: a hit off the steps stays only when the pattern still has it.
      const kept = pattern.off.map(h => h.k + "@" + round6(Number(h.t)));
      for (const { h, i } of hits) {
        if (stepOf(Number(h.t), start, stepSeconds, n) >= 0 && DRUM_ROWS.includes(h.k)) continue;
        if (!kept.includes(h.k + "@" + round6(Number(h.t)))) drop.add(i);
      }
    }
  }
  out = [...out.filter((_, i) => !drop.has(i)), ...add].sort((a, c) => a.t - c.t || (ORDER[a.k] ?? 3) - (ORDER[c.k] ?? 3));
  if (out.length > MAX_HITS) throw Error(`The drums would have more than ${MAX_HITS} hits.`);
  return out;
}

// The project fields a tap writes: the new drums, and the bar grid pinned where it is now when the drums alone would move
// it. An unpinned grid is guessed from the onsets (bars.js barOrigin), so taking away or adding a hit could move every
// bar line of a song sung in free time, and the chords, quantize, sections and the step grid itself would read other
// bars. A pinned grid stays as it is; a tap that leaves the guess where it was pins nothing, so the speed stays free.
export function tapFields(project, drums) {
  if (project?.grid != null) return { drums };
  const { origin } = barGrid(project);
  return Math.abs(barGrid({ ...project, drums }).origin - origin) < EPS ? { drums } : { drums, grid: { origin } };
}

// The drum hits to start in the audio-time window [from, to) while the song plays `segs` ({from, to, at}: song times
// from..to played from zero + at, playhead.js createPlan's segments), read from `drums` as it is now, so a step tapped
// while a bar loops is heard on the next pass that has not started yet. Each hit is due once: the windows a ticker
// asks for follow one another. In time order: [{hit, at}].
export function dueHits(drums, segs, zero, from, to) {
  const due = [];
  for (const seg of segs) {
    const start = zero + seg.at, end = start + (seg.to - seg.from);
    if (end <= from || start >= to) continue;
    for (const hit of drums || []) {
      const t = Number(hit.t);
      if (!(t >= seg.from - EPS && t < seg.to - EPS)) continue;
      const at = start + (t - seg.from);
      if (at >= from && at < to) due.push({ hit, at });
    }
  }
  return due.sort((a, b) => a.at - b.at);
}
