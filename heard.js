// TRANS.3: compare the written melody with Basic Pitch's take-relative sung line, in song time.
import { frameTime, median, noteName } from "./contour.js";

// Ignore the first attack seconds of a written note. A settled pitch needs settle voiced seconds within
// settleSpan semitones, with at most settleDrift semitones of travel between its outer thirds.
// A hold's settled ending is where its pitch, median-smoothed over smooth seconds (longer than a
// vibrato cycle), stays within settleDrift semitones of its last smoothed value.
// Vibrato wider than settleSpan is centred using complete cycles before comparing pitches.
// A distinct short vibrato ending uses the centre of its pitch range after a sustained swing
// and at least settle voiced seconds, with a quarter of that time on each side of the centre.
// With only one turn, it must cross the centre after the turn and spend at least a quarter of its
// voiced time there, finishing in motion on the opposite side from where it started.
// Report a difference over pitchCents (or "well above/below" over largeCents).
// Outside all written notes, a hold needs hold seconds within holdSpan semitones. An unsung
// note has voice over less than voicedShare of its duration, including its attack.
// A slide bridges notes no more than join seconds apart, with no settled first pitch. Its
// endpoints must come within slideEnd semitones of the notes, steps cannot exceed slideStep,
// and it may turn back by at most slideBack semitones from its farthest point along the slide.
// A frame normally lasts until the next (~11.6 ms). Pitch comparisons keep a NaN dropout of
// at most frameGap seconds (two normal frames) in the same run, without filling it in.
// Timestamp jumps over frameGap and clip boundaries still break the run.
export const HEARD_OPTIONS = Object.freeze({
  attack: 0.08, settle: 0.10, settleSpan: 1, settleDrift: 0.25, pitchCents: 50, largeCents: 100,
  smooth: 0.25, hold: 0.25, holdSpan: 1, voicedShare: 0.30,
  join: 0.06, slideEnd: 0.75, slideStep: 0.65, slideBack: 0.75, frameGap: 0.03,
});
const FRAME = frameTime(1);
const EPS = 1e-8;

function frameEnd(from, next, frameGap) {
  const hop = next - from;
  return hop >= 0 && hop <= frameGap ? next : from + FRAME;
}

function voicedRuns({ t, m, hardBreaks }, frameGap, bridgeDropouts = false) {
  const runs = [];
  let run = [];
  for (let i = 0; i < t.length; i++) {
    if (!Number.isFinite(m[i])) {
      if (!bridgeDropouts || !Number.isNaN(m[i]) || hardBreaks?.has(i) || t[i] - t[i - 1] > frameGap) run = [];
      continue;
    }
    const previous = run.at(-1);
    const gapStart = Number.isNaN(m[i - 1]) ? previous?.to : previous?.from;
    if (!previous || t[i] - gapStart > frameGap) { run = []; runs.push(run); }
    // Use the next raw timestamp so a voiced frame stops at the start of a dropout.
    run.push({ from: t[i], to: frameEnd(t[i], t[i + 1], frameGap), m: m[i] });
  }
  return runs;
}

// Each array is one polyline of [seconds, fractional MIDI] points.
export function heardSegments(line) {
  return voicedRuns(line, HEARD_OPTIONS.frameGap).map(run => run.map(f => [f.from, f.m]));
}

// Give the line the same song times as the notes carried by placeNotes. Break at clip joins,
// including adjacent clips from different places in the take.
export function placeHeardLine(line, clips) {
  if (clips == null) return line;
  const t = [], m = [], hardBreaks = new Set();
  for (const clip of clips) {
    for (let i = 0; i < line.t.length && line.t[i] < clip.to; i++) {
      const from = line.t[i], next = line.t[i + 1];
      const end = frameEnd(from, next, HEARD_OPTIONS.frameGap);
      if (from < clip.from && end <= clip.from) continue;
      t.push(clip.at + (Math.max(from, clip.from) - clip.from));
      m.push(line.m[i]);
      // Preserve source silence when the frame ends before the next timestamp or clip boundary.
      if (Number.isFinite(line.m[i]) && end < Math.min(next ?? Infinity, clip.to)) {
        hardBreaks.add(t.length);
        t.push(clip.at + (end - clip.from));
        m.push(NaN);
      }
    }
    hardBreaks.add(t.length);
    t.push(clip.at + (clip.to - clip.from));
    m.push(NaN);
  }
  return { t, m, hardBreaks };
}

function within(runs, from, to) {
  const out = [];
  for (const run of runs) {
    if (run[0].from >= to) break;
    if (run.at(-1).to <= from) continue;
    let lo = 0, hi = run.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (run[mid].to <= from) lo = mid + 1; else hi = mid;
    }
    const frames = [];
    for (let i = lo; i < run.length && run[i].from < to; i++) {
      const f = run[i];
      frames.push({ from: Math.max(f.from, from), to: Math.min(f.to, to), m: f.m });
    }
    if (frames.length) out.push(frames);
  }
  return out;
}

function centre(frames) {
  return median(frames.map(f => f.m));
}

// Sum frame lengths once so each moving settle window can measure voiced time in constant time.
function voicedDuration(run) {
  const cumulative = [0];
  for (const f of run) cumulative.push(cumulative.at(-1) + (f.to - f.from));
  return (start, end = run.length) => cumulative[end] - cumulative[start];
}

function pitchBand(frames, margin) {
  const values = frames.map(f => f.m).sort((a, b) => a - b);
  const low = values[Math.floor(0.1 * (values.length - 1))], high = values[Math.ceil(0.9 * (values.length - 1))];
  return [low - margin, high + margin];
}

function outsidePitchBand(pitch, frames, margin) {
  const [low, high] = pitchBand(frames, margin);
  return pitch < low || pitch > high;
}

// Collapse wide oscillations only after seeing a full cycle: two similar peaks or troughs
// with the opposite turn between them. The cycle sets the level of its partial swings at the edges.
function centreWideVibrato(run, o) {
  let centred = run, direction = 0;
  const turns = [];
  for (let i = 1; i < run.length; i++) {
    const next = Math.sign(run[i].m - run[i - 1].m);
    if (!next) continue;
    if (direction && direction !== next) turns.push(i - 1);
    direction = next;
  }
  for (let i = 2; i < turns.length; i++) {
    const a = turns[i - 2], b = turns[i - 1], c = turns[i];
    const first = run[a].m, opposite = run[b].m, last = run[c].m;
    const period = run[c].from - run[a].from;
    const swing = Math.min(Math.abs(first - opposite), Math.abs(last - opposite));
    // Sampled turns can land a frame apart from their expected cycle time.
    if (period > o.smooth + FRAME || Math.abs(first - last) > o.settleDrift || swing <= o.settleSpan) continue;
    let maxStep = 0;
    for (let j = a + 1; j <= c; j++) maxStep = Math.max(maxStep, Math.abs(run[j].m - run[j - 1].m));
    if (maxStep > swing / 2) continue;
    const sameSide = (first + last) / 2;
    const level = (sameSide + opposite) / 2;
    const low = Math.min(first, opposite, last), high = Math.max(first, opposite, last);
    // Follow the same swing at either edge while it stays in the cycle's range.
    // A flat stretch or a step to another pitch ends the extension.
    const extend = (edge, step) => {
      let j = edge;
      const swing = Math.sign(opposite - run[edge].m);
      while (run[j + step] && Math.abs(run[j + step].from - run[edge].from) <= period / 2) {
        const pitch = run[j + step].m, change = pitch - run[j].m;
        if (pitch < low - EPS || pitch > high + EPS || Math.sign(change) !== swing ||
            Math.abs(change) > maxStep + EPS || pitch === run[j + 2 * step]?.m) break;
        j += step;
      }
      return j;
    };
    if (centred === run) centred = run.slice();
    const end = extend(c, 1);
    for (let j = extend(a, -1); j <= end; j++) centred[j] = { ...run[j], m: level };
  }
  return centred;
}

function shortVibratoEnding(run, o, duration) {
  const last = run.at(-1);
  const end = last.to;
  const endStep = last.m - run.at(-2)?.m;
  let low = Infinity, high = -Infinity, maxStep = 0, direction = 0, turns = 0;
  let ending;
  for (let start = run.length - 1; start > 0 && end - run[start].from <= o.smooth; start--) {
    const pitch = run[start].m;
    low = Math.min(low, pitch);
    high = Math.max(high, pitch);
    const swing = high - low;
    if (swing > o.settleSpan) break;
    if (start < run.length - 1) {
      const step = run[start + 1].m - pitch;
      maxStep = Math.max(maxStep, Math.abs(step));
      const next = Math.sign(step);
      if (next && direction && direction !== next) turns++;
      if (next) direction = next;
    }
    // As with a full cycle, a jump larger than half the swing rules out vibrato.
    const voiced = duration(start);
    if (!turns || swing <= o.settleDrift || maxStep > swing / 2 || voiced < o.settle - EPS) continue;
    let before = start - 1;
    while (before > 0 && run[before - 1].to > run[start].from - o.smooth) before--;
    const [earlierLow, earlierHigh] = pitchBand(run.slice(before, start), o.settleDrift / 2);
    if (low > earlierHigh || high < earlierLow) {
      const midpoint = (low + high) / 2;
      // With one turn, ending past the centre in the direction of travel proves it crossed
      // after the turn. All the time on that side then counts toward the quarter below.
      if (turns === 1 && (Math.abs(endStep) <= EPS ||
          (pitch - midpoint) * (last.m - midpoint) >= 0 ||
          (last.m - midpoint) * Math.sign(endStep) <= EPS)) continue;
      let above = 0, below = 0;
      for (let i = start; i < run.length; i++) {
        const f = run[i];
        if (f.m > midpoint + EPS) above += f.to - f.from;
        if (f.m < midpoint - EPS) below += f.to - f.from;
      }
      if (Math.min(above, below) < voiced / 4 - EPS) continue;
      // The shortest eligible suffix can omit a frame of the same swing. Keep growing
      // it while the whole ending remains separate from the preceding pitch band.
      ending = midpoint;
    }
  }
  return ending;
}

// Maximal consecutive pieces inside one pitch band, leaving a silence or a pitch change as a break.
function* holds(runs, duration, span) {
  for (const run of runs) {
    let a = 0;
    while (a < run.length) {
      let b = a + 1, lo = run[a].m, hi = lo, voiced = run[a].to - run[a].from;
      while (b < run.length) {
        const pitch = run[b].m;
        if (Math.max(hi, pitch) - Math.min(lo, pitch) > span) break;
        lo = Math.min(lo, pitch);
        hi = Math.max(hi, pitch);
        voiced += run[b].to - run[b].from;
        b++;
      }
      if (voiced >= duration - EPS) yield run.slice(a, b);
      a = b;
    }
  }
}

// The outer thirds of a whole hold can agree while it ends on a different settled pitch.
function settledEnding(run, o, duration) {
  const half = o.smooth / 2, end = run.at(-1).to;
  // The frames are in time order, so each window is found by bisection, never by a scan of the hold.
  const first = (test) => {
    let lo = 0, hi = run.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (test(run[mid])) hi = mid; else lo = mid + 1;
    }
    return lo;
  };
  const smoothed = i => {
    const t = (run[i].from + run[i].to) / 2;
    return centre(run.slice(first(f => f.to > t - half), first(f => f.from >= t + half)));
  };
  let last = run.length - 1;
  while (last >= 0 && (run[last].from + run[last].to) / 2 > end - half) last--;
  if (last < 0 || (run[last].from + run[last].to) / 2 - half < run[0].from) return null;
  const pitch = smoothed(last);
  let start = last;
  while (start > 0 && Math.abs(smoothed(start - 1) - pitch) <= o.settleDrift) start--;
  if (duration(start) < o.settle - EPS) return null;
  return run.slice(start);
}

function settled(runs, o) {
  const stable = (run, start, end) => {
    const third = Math.max(1, Math.floor((end - start) / 3));
    return Math.abs(centre(run.slice(start, start + third)) - centre(run.slice(end - third, end))) <= o.settleDrift;
  };
  // The hold's last settle seconds or more, grown back while settled, unless they never settled.
  const tail = (run, duration) => {
    const end = run.length;
    let start = end - 1;
    while (start > 0 && duration(start) < o.settle - EPS) start--;
    if (duration(start) < o.settle - EPS || !stable(run, start, end)) return null;
    // Grown back a thirty-second of its length at a time until a step is not settled, then that
    // step is halved down to one frame, so a long hold costs a few hundred comparisons, not one a frame.
    let bad = -1;
    while (start > 0) {
      const next = Math.max(0, start - Math.max(1, Math.floor((end - start) / 32)));
      if (!stable(run, next, end)) { bad = next; break; }
      start = next;
    }
    while (start - bad > 1) {
      const mid = (start + bad) >> 1;
      if (stable(run, mid, end)) start = mid; else bad = mid;
    }
    return run.slice(start);
  };
  // An ending shorter than the smoothing can reach is kept when it held one pitch (moving by no
  // more than settleDrift, which a vibrato swing over settle seconds does not) away from what the
  // chosen frames held before it, or when its pitch lies outside the range the rest of the hold covered; a vibrato swing
  // stays inside it.
  const withEnding = (run, chosen, duration) => {
    // The ending held flat: its last settle seconds stay within settleDrift, grown back by every
    // earlier frame still within settleDrift of their pitch.
    let start = run.length - 1;
    while (start > 0 && duration(start) < o.settle - EPS) start--;
    const core = run.slice(start), own = core.map(f => f.m);
    if (duration(start) >= o.settle - EPS && Math.max(...own) - Math.min(...own) <= o.settleDrift + EPS) {
      const level = centre(core);
      while (start > 0 && Math.abs(run[start - 1].m - level) <= o.settleDrift) start--;
      const flat = run.slice(start), earlier = chosen.slice(0, Math.max(0, chosen.length - flat.length));
      if (earlier.length && Math.abs(level - centre(earlier)) > o.settleDrift) return flat;
    }
    const last = tail(run, duration);
    if (!last || last.length >= chosen.length) return chosen;
    // The settle window can reach back over a frame at the earlier pitch, so the ending's own
    // pitch must be voiced for settle seconds by itself before it replaces what was chosen.
    const level = centre(last), atLevel = last.filter(f => Math.abs(f.m - level) <= o.settleDrift);
    if (voicedDuration(atLevel)(0) < o.settle - EPS) return chosen;
    const before = run.slice(0, run.length - last.length);
    return outsidePitchBand(level, before, o.settleDrift / 2) ? last : chosen;
  };
  for (const run of [...holds(runs, o.settle, o.settleSpan)].reverse()) {
    const duration = voicedDuration(run);
    const vibratoEnding = shortVibratoEnding(run, o, duration);
    if (vibratoEnding !== undefined) return vibratoEnding;
    const ending = settledEnding(run, o, duration);
    if (ending) return centre(withEnding(run, ending, duration));
    if (stable(run, 0, run.length)) return centre(withEnding(run, run, duration));
    // The full hold can drift between steady pitches. Look back for the latest settled window.
    let start = run.length - 1;
    for (let end = run.length; end > 0; end--) {
      start = Math.min(start, end - 1);
      while (start > 0 && duration(start, end) < o.settle - EPS) start--;
      if (duration(start, end) < o.settle - EPS) break;
      if (stable(run, start, end)) return centre(run.slice(start, end));
    }
  }
  return null;
}

function* pitchChanges(run, o, resumed = false) {
  const lookback = Math.max(o.smooth, o.settle);
  const duration = voicedDuration(run);
  let before = 0, end = 0;
  for (let start = resumed ? 0 : 1; start < run.length; start++) {
    const from = run[start].from;
    while (before < start && run[before].to <= from - lookback) before++;
    end = Math.max(end, start);
    while (end < run.length && duration(start, end + 1) < o.settle - EPS) end++;
    if (end === run.length) break;
    const pitches = run.slice(start, end + 1).map(f => f.m);
    if (Math.max(...pitches) - Math.min(...pitches) > Math.min(o.settleDrift, o.settleSpan) + EPS) continue;
    // The first window after silence stands on its own. Later windows have a voiced approach.
    const pitch = median(pitches);
    if (start === 0 || outsidePitchBand(pitch, run.slice(before, start), o.settleDrift / 2)) yield pitch;
  }
}

function* settledExcursions(runs, o) {
  for (const [i, run] of runs.entries()) {
    // A separate voiced run can settle independently on a different pitch.
    if (i > 0 && i < runs.length - 1) {
      const hold = settled([run], o);
      if (hold !== null) yield hold;
    }
    yield* pitchChanges(run, o, i > 0);
    if (o.smooth <= 0) continue;
    // Look for longer holds after smoothing across the vibrato, using complete windows
    // so the attack and the edges of voiced runs cannot skew the median.
    const smoothed = [], half = o.smooth / 2;
    let left = 0, right = 0;
    for (const f of run) {
      const t = (f.from + f.to) / 2;
      if (t - half < run[0].from) continue;
      if (t + half > run.at(-1).to) break;
      while (run[left].to <= t - half) left++;
      while (right < run.length && run[right].from < t + half) right++;
      smoothed.push({ ...f, m: centre(run.slice(left, right)) });
    }
    yield* pitchChanges(smoothed, o);
  }
}

function slid(a, b, runs, o) {
  const gap = b.t - a.end, direction = Math.sign(b.m - a.m);
  if (!direction || Math.abs(gap) > o.join ||
      settled(within(runs, a.t, a.end).map(run => centreWideVibrato(run, o)), o) !== null) return false;
  const run = within(runs, a.t, b.end)[0];
  if (!run || run[0].from > a.t + o.frameGap || Math.abs(run[0].m - a.m) > o.slideEnd) return false;
  let farthest = direction * run[0].m;
  for (let i = 1; i < run.length; i++) {
    const f = run[i], pitch = direction * f.m;
    if (Math.abs(f.m - run[i - 1].m) > o.slideStep || pitch < farthest - o.slideBack) return false;
    if (f.to >= b.t && Math.abs(f.m - b.m) <= o.slideEnd) return true;
    farthest = Math.max(farthest, pitch);
  }
  return false;
}

// Mark times are seconds. note and notes refer to indices in the caller's original melody.
export function heardMarks(notes, line, options = {}) {
  const o = { ...HEARD_OPTIONS, ...options };
  const runs = voicedRuns(line, o.frameGap);
  const pitchRuns = notes.length ? voicedRuns(line, o.frameGap, true) : [];
  const written = notes.map((n, i) => ({ ...n, i, end: n.t + n.d })).sort((a, b) => a.t - b.t);
  const marks = [], sliding = new Set();
  for (let i = 1; i < written.length; i++) {
    const a = written[i - 1], b = written[i];
    if (!slid(a, b, runs, o)) continue;
    sliding.add(a.i);
    marks.push({ kind: "slide", from: a.t, to: b.end, notes: [a.i, b.i],
      words: `You slid from ${noteName(a.m)} to ${noteName(b.m)} in one breath; it was written as two notes.` });
  }
  for (const n of written) {
    const range = { from: n.t, to: n.end, note: n.i }, name = noteName(n.m);
    const inside = within(pitchRuns, n.t, n.end);
    const voiced = inside.flat().reduce((sum, f) => sum + f.to - f.from, 0);
    if (voiced + EPS < n.d * o.voicedShare) {
      marks.push({ kind: "unsung", ...range, words: `No voice was heard under this note (${name}).` });
      continue;
    }
    if (sliding.has(n.i)) continue;
    const afterAttack = within(inside, n.t + o.attack, n.end);
    if (!afterAttack.some(run => run.some(f => Math.abs(f.m - n.m) * 100 > o.pitchCents + EPS))) continue;
    const comparison = afterAttack.map(run => centreWideVibrato(run, o));
    const steady = settled(comparison, o);
    let difference = steady === null ? 0 : (steady - n.m) * 100;
    for (const pitch of settledExcursions(comparison, o)) {
      const offset = (pitch - n.m) * 100;
      if (Math.abs(offset) > Math.abs(difference)) difference = offset;
    }
    if (Math.abs(difference) <= o.pitchCents + EPS) continue;
    const cents = Math.round(difference), kind = difference > 0 ? "sharp" : "flat";
    const signed = cents > 0 ? `+${cents}` : cents;
    const words = Math.abs(difference) > o.largeCents
      ? `You held this well ${difference > 0 ? "above" : "below"} ${name} (${signed} cents).`
      : `You held this a little ${kind} (${signed} cents); it was written as ${name}.`;
    marks.push({ kind, ...range, cents, words });
  }
  const unwritten = (from, to) => {
    if (to - from < o.hold - EPS) return;
    for (const run of holds(within(runs, from, to), o.hold, o.holdSpan)) {
      const midi = Math.round(centre(run));
      marks.push({ kind: "unwritten", from: run[0].from, to: run.at(-1).to, midi,
        words: `You held about ${noteName(midi)} here; no note was written for it.` });
    }
  };
  let end = 0;
  for (const n of written) {
    unwritten(end, n.t);
    end = Math.max(end, n.end);
  }
  unwritten(end, Infinity);
  return marks.sort((a, b) => a.from - b.from || a.to - b.to);
}
