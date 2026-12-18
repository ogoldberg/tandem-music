// CRAFT.4: how soon the hook arrives, and where the melody leaves a long gap. Pure and DOM-free.
// Nothing is scored good or bad: it only says what is there.
import { barSeconds } from "./bars.js";
import { readHook } from "./hook.js";

// A stretch with no melody note sounding is named only when it is longer than this many bars.
export const GAP_BARS = 2;
// The hook heard within this many seconds of zero is heard from the start.
const START = 0.05;
const EPS = 1e-6;

const round1 = x => Math.round(x * 10) / 10;
const seconds = x => `${x.toFixed(1)} s`;
const barsText = b => `${b} bar${b === 1 ? "" : "s"}`;
const validNote = n => n && Number.isFinite(n.t) && Number.isFinite(n.d) && n.t >= 0 && n.d > 0;

// Stretches with no note sounding, from 0 to `end`; overlapping notes count as one sounding stretch.
function silences(notes, end) {
  const out = [];
  let at = 0;
  for (const n of notes.slice().sort((a, b) => a.t - b.t)) {
    if (n.t > at + EPS) out.push({ from: at, to: n.t });
    at = Math.max(at, n.t + n.d);
  }
  if (end > at + EPS) out.push({ from: at, to: end });
  return out;
}

// `project` is a tandem project; `key` is passed to readHook, `end` is the song's length in seconds
// (default: the end of the last melody note). Returns {hook: {at, bars} | null, gaps: [{from, to, bars}], text, lines}.
export function readArrival(project = {}, { key, end } = {}) {
  const notes = (project.notes || []).filter(validNote);
  if (!notes.length) return { hook: null, gaps: [], text: "No melody yet.", lines: [] };
  const bar = barSeconds(project.bpm);
  const last = Math.max(...notes.map(n => n.t + n.d));
  const songEnd = Number.isFinite(end) && end > last ? end : last;
  const gaps = silences(notes, songEnd)
    .map(({ from, to }) => ({ from, to, bars: round1((to - from) / bar) }))
    .filter(g => (g.to - g.from) / bar > GAP_BARS + EPS);
  const { returns } = readHook(project, { key });
  const at = returns.length ? returns[0].from : null;
  const hook = at === null ? null : { at, bars: round1(at / bar) };
  const text = !hook ? "No hook yet: no melody phrase comes back."
    : hook.at < START ? "The hook is heard from the start."
    : `The hook is first heard after ${seconds(hook.at)}, ${barsText(hook.bars)} in.`;
  const lines = gaps.map(g => `No melody for ${barsText(g.bars)}, from ${seconds(g.from)} to ${seconds(g.to)}.`);
  return { hook, gaps, text, lines };
}
