// GROW.1: the one place bars are worked out. 4/4 is the only time (3/4 was left out on 2026-11-18), so a bar is four
// beats; every module that needs a bar's length or where bars start takes it from here: groove.js (quantize),
// beats.js (starter beats), harmony.js (a chord a bar), phrases.js (copy a phrase a whole number of bars on),
// exercises.js (a warm-up a bar after the song), take.js (the count-in's accents), sections.js (beats) and steps.js (the steps in a bar).
// Pure, DOM-free: index.html and the Node tests import it.
//
// The bar grid is a time in [0, one bar) where a bar starts, every bar line being that time plus whole bars. A project
// may pin it in the optional field `grid` {origin} (seconds); a project without it has its grid guessed from the
// onsets every time it is asked for (barOrigin, FIX.3), which an edit that adds or moves notes can change.

export const BEATS_PER_BAR = 4;

const round6 = x => Math.round(x * 1e6) / 1e6;
const EPS = 1e-6;

function tempo(bpm, message) {
  const b = Number(bpm);
  if (!Number.isFinite(b) || b <= 0) throw Error(message);
  return b;
}

// One beat and one bar at `bpm`, in seconds. `message` is the error for a missing tempo, in the words of the caller.
export function beatSeconds(bpm, message = "Set a tempo first.") {
  return 60 / tempo(bpm, message);
}
export function barSeconds(bpm, message = "Set a tempo first.") {
  return (BEATS_PER_BAR * 60) / tempo(bpm, message);
}

// The optional project field `grid`: null when absent, else {origin} with origin at least 0 and under one bar at `bpm`.
// Throws with a message for anything else (an unknown key, a negative origin, one a bar or more).
export function cleanGrid(grid, bpm) {
  if (grid == null) return null;
  if (typeof grid !== "object" || Array.isArray(grid)) throw Error("Invalid bar grid");
  for (const k of Object.keys(grid)) if (k !== "origin") throw Error("Invalid bar grid");
  const origin = grid.origin;
  if (typeof origin !== "number" || !Number.isFinite(origin) || origin < 0) throw Error("The bar grid must start at 0 seconds or later");
  if (origin >= barSeconds(bpm) - EPS) throw Error("The bar grid must start within the first bar");
  return { origin: round6(origin) };
}

// How far an onset may sit from a beat and still count, as a Gaussian's sigma: a played grid (beatOrigin and an anchor
// on it), and the zero grid, which a singer lands 30 ms or so either side of.
const PHASE_SIGMA_SECONDS = 0.02;
export const ZERO_GRID_SHARE = 0.8;
const ZERO_FIT_SIGMA_SECONDS = 0.05;

// Every onset is tried as the phase against every onset, which is the square of their number: fine for a tune, too slow
// on the page for a song at the size the project allows (thousands of notes and hits). Above PHASE_EXACT_ONSETS the
// onsets are first counted by where in the beat they fall, in at most PHASE_BINS steps of a millisecond or more, and
// each step that holds an onset is tried against the steps, so the work no longer grows with the song.
const PHASE_EXACT_ONSETS = 512, PHASE_BINS = 1024;
const phaseWeight = (d) => Math.exp(-(d * d) / (2 * PHASE_SIGMA_SECONDS * PHASE_SIGMA_SECONDS));
function exactPhase(sorted, beat) {
  let bestPhase = sorted[0], bestScore = -Infinity;
  for (const candidate of sorted) {
    let score = 0;
    for (const t of sorted) {
      const x = (t - candidate) / beat;
      score += phaseWeight(Math.abs(x - Math.round(x)) * beat);
    }
    if (score > bestScore + 1e-9) { bestScore = score; bestPhase = candidate; }
  }
  return bestPhase;
}
function binnedPhase(sorted, beat) {
  const bins = Math.max(1, Math.min(PHASE_BINS, Math.ceil(beat / 0.001))), width = beat / bins;
  const count = new Float64Array(bins), sum = new Float64Array(bins), earliest = new Array(bins).fill(null);
  for (const t of sorted) {
    const phase = ((t % beat) + beat) % beat, b = Math.min(bins - 1, Math.floor(phase / width));
    count[b]++; sum[b] += phase;
    if (earliest[b] === null) earliest[b] = t;
  }
  const used = [];
  for (let b = 0; b < bins; b++) if (count[b]) used.push({ at: sum[b] / count[b], n: count[b], t: earliest[b] });
  // In the order the onsets come, so a tie still goes to the earliest onset.
  let best = null, bestScore = -Infinity;
  for (const c of used.slice().sort((a, b) => a.t - b.t)) {
    let score = 0;
    for (const u of used) {
      const d = Math.abs(u.at - c.at);
      score += u.n * phaseWeight(Math.min(d, beat - d));
    }
    if (score > bestScore + 1e-9) { bestScore = score; best = c; }
  }
  return best.t;
}

// Where the beat grid sits: the onset phase (within one beat) that the most onsets agree with,
// so a pickup note before the downbeat does not shift the grid. Ties go to the earliest onset.
// Returned as a time at or before the earliest onset.
function beatOrigin(times, beat) {
  const sorted = times.slice().sort((a, b) => a - b);
  const bestPhase = sorted.length > PHASE_EXACT_ONSETS ? binnedPhase(sorted, beat) : exactPhase(sorted, beat);
  // Anchor on the earliest onset in that phase, so the first downbeat stays where it was played.
  const onPhase = t => {
    const x = (t - bestPhase) / beat;
    return Math.abs(x - Math.round(x)) * beat <= 2 * PHASE_SIGMA_SECONDS;
  };
  const anchor = sorted.find(onPhase);
  return anchor - Math.ceil((anchor - sorted[0]) / beat - 1e-9) * beat;
}

// FIX.3: the bar grid chords, the starter beat and quantize share. A pinned `grid` is returned as it is. Otherwise it is
// guessed: zero (the song's own bar 1, where a take recorded after the count-in or over the song starts, and where a
// starter beat starts) when the onsets of the melody and drums sit on the beat grid from zero about as well as on any
// other; otherwise the beat the onsets agree on (beatOrigin), with a bar starting at the earliest onset on that beat,
// so a free-time recording keeps its first downbeat where it was sung. With no melody or drums, the chords part and
// the harmony voice give it. An empty project is 0.
export function barOrigin(project) {
  const read = readOrigin(project);
  return typeof read === "number" ? read : wrapped(read.early < 0 ? read.onBeat : read.early, read.bar);
}

// HUM.2: the bar line a score counts from. A pinned grid, or one counted from zero, is barOrigin. A grid read from a
// take sung in free time is the bar line the tune itself starts on, however long the take waits before it (barOrigin
// is that line less whole bars, so the studio's bars start within the first bar; a score has no use for bars of
// silence before the tune). When the first note was read a little after a beat that falls before zero seconds (within
// a thirty-second note), that beat is the score's first bar line, a little before zero, so the first note is written on
// the first beat of bar 1; the studio's own grid has no bar line before zero and keeps the first later note on the beat.
export function scoreOrigin(project) {
  return scoreLine(readOrigin(project));
}
const scoreLine = read => (typeof read === "number" ? read : round6(read.early));

const wrapped = (anchor, bar) => round6(((anchor % bar) + bar) % bar);

// The onsets the bar grid is read from: the melody and the drums, and only without them the chords and harmony voice.
function gridOnsets(project) {
  const onsets = list => list.map(e => Number(e.t)).filter(Number.isFinite);
  const times = onsets([...(project.notes || []), ...(project.drums || [])]);
  return times.length ? times : onsets([...(project.harmony || []), ...(project.voice2 || [])]);
}

// The guess behind barOrigin and scoreOrigin: a number when the grid is pinned, empty or from zero; else {onBeat, early,
// bar, first}: `onBeat` the earliest onset on the beat the onsets agree on, and `early` the bar line HUM.2 reads, which
// is the beat nearest the first note when that note is within a thirty-second note of it (it may be just before zero);
// `first` is then {t, beat}, the first note's time and that beat, else null.
function readOrigin(project) {
  const bpm = tempo(project?.bpm, "Set a tempo first.");
  const beat = 60 / bpm, bar = beat * BEATS_PER_BAR;
  if (project.grid != null) return cleanGrid(project.grid, bpm).origin;
  const times = gridOnsets(project);
  if (!times.length) return 0;
  const fitAt = phase => times.reduce((sum, t) => {
    const x = (t - phase) / beat, d = Math.abs(x - Math.round(x)) * beat;
    return sum + Math.exp(-(d * d) / (2 * ZERO_FIT_SIGMA_SECONDS * ZERO_FIT_SIGMA_SECONDS));
  }, 0);
  const origin = beatOrigin(times, beat);
  if (fitAt(0) >= ZERO_GRID_SHARE * fitAt(origin) - 1e-9) return 0;
  const sorted = times.slice().sort((a, b) => a - b);
  const onBeat = sorted.find(t => { const x = (t - origin) / beat; return Math.abs(x - Math.round(x)) * beat <= 2 * PHASE_SIGMA_SECONDS; }) ?? origin;
  // HUM.2: a first note read a little off the beat (within a thirty-second note of it, so it is written on it) is on
  // that beat: bar 1 starts there, not at the first later note that is exactly on the beat.
  const nearest = origin + Math.round((sorted[0] - origin) / beat) * beat;
  const near = Math.abs(sorted[0] - nearest) <= beat / 8 + EPS;
  return { onBeat, early: near ? Math.min(onBeat, nearest) : onBeat, bar, first: near ? { t: sorted[0], beat: nearest } : null };
}

// The project's bar grid: {origin, bar, beat} in seconds, and `pinned` when it comes from the project's `grid`.
export function barGrid(project) {
  return { origin: barOrigin(project), ...barLengths(project), pinned: project?.grid != null };
}
const barLengths = project => { const bar = barSeconds(project?.bpm); return { bar: round6(bar), beat: round6(bar / BEATS_PER_BAR) }; };

// The 1-based bar containing `t`, allowing for rounding at bar lines and counting the lead-in as bar 1.
export function barNumber(t, { origin, bar }) {
  return Math.max(1, Math.floor((t - origin) / bar + EPS) + 1);
}

// The bar line nearest `t` on `grid` ({origin, bar}); never before the first bar line (origin), since the time before
// it is a lead-in, not a bar.
export function snapToBar(t, { origin, bar }) {
  const k = Math.max(0, Math.round((Number(t) - origin) / bar));
  return round6(origin + k * bar);
}

// How many whole bars from `from` to `to` on a grid with bars `bar` long, to the nearest bar; at least 0.
export function barsBetween(from, to, { bar }) {
  return Math.max(0, Math.round((Number(to) - Number(from)) / bar + EPS));
}

// The onsets the song's shape is read from: every note part and the drums.
function firstOnset(project) {
  const ts = [...(project.notes || []), ...(project.drums || []), ...(project.harmony || []), ...(project.voice2 || [])]
    .map(e => Number(e.t)).filter(Number.isFinite);
  return ts.length ? Math.min(...ts) : null;
}

// A pickup: when the song's first onset is less than a beat before a bar line, how long before it, in seconds; else 0.
// A tune with a pickup starts at it, so the song's first bar is the one after the pickup.
export function pickup(project) {
  const t = firstOnset(project);
  if (t === null) return 0;
  const { origin, bar, beat } = barGrid(project);
  const next = origin + Math.ceil((t - origin) / bar - EPS) * bar, gap = next - t;
  return gap > EPS && gap < beat - EPS ? round6(gap) : 0;
}

// HUM.2: the song as a score reads it, with a bar line at zero seconds: {project, offset}, every note part and the drums
// `offset` seconds earlier (offset is the bar origin), or, when something starts before the first bar line (a pickup,
// a lead-in), a whole bar less than that, so the pickup is in a bar of its own and nothing starts before zero. A song
// whose bars are counted from zero is returned as it is. A pinned grid moves with the notes. A first note read up to a
// thirty-second note after the beat it is on (the beat the bar line was read from) is put on that beat, ending where it
// ended, with everything struck with it: exactly a thirty-second late it would otherwise be written a sixteenth late.
// That holds on every grid: a pinned one and one counted from zero too (firstJustAfterBeat).
// The onsets are read once (readOrigin compares every pair), so a long song's export does not do it twice.
export const SCORE_PARTS = Object.freeze(["notes", "harmony", "voice2", "drums"]);
// On a grid that was not read from the onsets (pinned, or counted from zero): the first onset, when it is after a beat
// by up to a thirty-second note, as {t, beat}; else null.
function firstJustAfterBeat(project, origin, beat) {
  const times = gridOnsets(project);
  if (!times.length) return null;
  let t = times[0];
  for (const x of times) if (x < t) t = x;
  const on = origin + Math.round((t - origin) / beat) * beat;
  return t - on > EPS && t - on <= beat / 8 + EPS ? { t, beat: on } : null;
}
export function fromBarLine(project) {
  const read = readOrigin(project), origin = scoreLine(read);
  const bar = barSeconds(project?.bpm), beat = bar / BEATS_PER_BAR;
  const late = typeof read === "number" ? firstJustAfterBeat(project, origin, beat) : read.first && read.first.t > read.first.beat ? read.first : null;
  if (Math.abs(origin) < EPS && !late) return { project, offset: 0 };
  // Whole bars before the line for whatever starts before it: one for a pickup, more for a longer lead-in.
  let earliest = origin;
  for (const k of SCORE_PARTS) for (const e of project[k] || []) { const t = Number(e.t); if (t < earliest) earliest = t; }
  const before = earliest < origin - beat / 8 ? Math.ceil((origin - beat / 8 - earliest) / bar) : 0;
  const offset = round6(origin - before * bar);
  const place = e => {
    const t = Number(e.t);
    if (!late || Math.abs(t - late.t) > EPS) return { ...e, t: Math.max(0, round6(t - offset)) };
    const on = { ...e, t: Math.max(0, round6(late.beat - offset)) };
    if (typeof e.d === "number") on.d = round6(e.d + t - late.beat);
    return on;
  };
  const moved = { ...project };
  for (const k of SCORE_PARTS) if (Array.isArray(project[k])) moved[k] = project[k].map(place);
  if (project.grid != null) moved.grid = { origin: 0 };
  return { project: moved, offset };
}

// The song as whole bars up to `end` seconds: {start, bars}. `start` is the bar line the song's first bar begins on
// (the one after a pickup, else the one at or before the first onset, never before the first bar line), and `bars`
// how many whole bars from there reach `end`, at least 1. An empty song starts at the first bar line.
export function songBars(project, end) {
  const { origin, bar } = barGrid(project);
  const t = firstOnset(project);
  let start = origin;
  if (t !== null) {
    const lift = pickup(project);
    start = lift ? t + lift : origin + Math.floor((t - origin) / bar + EPS) * bar;
    start = Math.max(origin, start);
  }
  const bars = Math.max(1, Math.ceil((Number(end) - start) / bar - EPS));
  return { start: round6(start), bars };
}

// The speeds the studio plays, in beats a minute.
export const TEMPO_LIMITS = Object.freeze([45, 220]);

// FIX.12: the tempo a project with `bpm` plays at: inside TEMPO_LIMITS, 100 when it has none.
export function fileTempo(bpm) {
  return Math.max(TEMPO_LIMITS[0], Math.min(TEMPO_LIMITS[1], Number(bpm) || 100));
}

// FIX.12: the `grid` of a project being opened, checked (cleanGrid) at the tempo it will play at, not at the file's own
// `bpm`: a hand-made file at 20 has a longer first bar than the song has at 45. A grid that only fits at the file's
// tempo is refused with the reason; its origin is never moved to fit.
export function fileGrid(grid, bpm) {
  const plays = fileTempo(bpm), own = Number(bpm) || 100;
  if (grid != null && own > 0 && own < plays && cleanGrid(grid, own).origin >= barSeconds(plays) - EPS) {
    throw Error(`This song's bars are set for ${own} beats a minute, and Tandem plays ${TEMPO_LIMITS.join(" to ")}. `
      + `At ${plays} they would not start within the first bar.`);
  }
  return cleanGrid(grid, plays);
}

// GROW.1: once the grid is pinned the speed can only be doubled or halved, so bar lines stay bar lines (a bar at the
// new speed is half or twice as long and starts on the same lines). The speeds the song can go to, inside the studio's
// range: every speed when the grid is not pinned (null).
export function pinnedSpeeds(project) {
  if (project?.grid == null) return null;
  const bpm = Number(project.bpm);
  return [bpm / 2, bpm * 2].filter(b => b >= TEMPO_LIMITS[0] && b <= TEMPO_LIMITS[1]).map(round6);
}
export function pinnedSpeedText(project) {
  const speeds = pinnedSpeeds(project);
  if (!speeds) return "";
  // One of the two is always inside 45 to 220, which is narrower than a doubling either way.
  return "The song's bars are pinned, so its speed can only be doubled or halved: " + speeds.join(" or ") + " beats a minute.";
}

// The project's fields after a change of speed to `bpm`: {bpm} when the grid is not pinned, else {bpm, grid} with the
// origin brought inside the new bar (a doubled speed halves the bar). Throws pinnedSpeedText's reason for any other
// speed while it is pinned.
export function speedChange(project, bpm) {
  const to = Number(bpm);
  if (project?.grid == null || to === Number(project.bpm)) return project?.grid == null ? { bpm: to } : { bpm: to, grid: { ...project.grid } };
  if (!pinnedSpeeds(project).some(b => Math.abs(b - to) < EPS)) throw Error(pinnedSpeedText(project));
  const bar = barSeconds(to), origin = cleanGrid(project.grid, project.bpm).origin;
  return { bpm: to, grid: { origin: round6(((origin % bar) + bar) % bar) } };
}
