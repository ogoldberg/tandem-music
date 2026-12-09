// DYN.1: how loud each note is. A melody, harmony or harmony-voice note {m, t, d} and a drum hit {k, t} may carry
// a level `v`, a number from LEVEL_MIN to 1: the share of the part's usual level the note is played at. A note
// without `v` plays at 1, and `v` is written only when it is under 1, so a project that never had levels is byte for
// byte as before. Every edit keeps the field (the edits copy notes with `...n`). Playback and the WAV export scale a
// note's gain by its level; the MIDI file, MIDI out and the DAWproject give it the velocity `velocity(base, v)`,
// MusicXML a note's `dynamics` attribute (`dynamicsPercent`). Levels are read in from a take, never made up: a beatbox take's hit peaks
// (beatbox.js / tandem_backend.analyze_drums, each kind against its own loudest), the sung melody's loudness under
// each note (`noteLevels`, against the loudest note) and a MIDI keyboard's velocity (`keyLevel`).
// DOM-free so Node tests import it directly; tandem_backend.py's ProjectNote and ProjectHit mirror `cleanLevel`.

export const LEVEL_MIN = 0.05;
// A level is kept to two decimals; one that rounds to 1 is no level.
const two = x => Math.round(x * 100) / 100;

// The level a note plays at: its `v` when that is a number in range, else 1.
export function levelOf(n) {
  const v = n?.v;
  return typeof v === "number" && Number.isFinite(v) && v >= LEVEL_MIN && v < 1 ? v : 1;
}

// A level as stored: two decimals, at least LEVEL_MIN, or undefined when it is 1 (or not a number).
export function cleanLevel(v) {
  if (typeof v !== "number" || !Number.isFinite(v)) return undefined;
  const r = Math.max(LEVEL_MIN, two(v));
  return r < 1 ? r : undefined;
}

// The note with level v: `v` set when under 1, taken away when it is 1. The input is unchanged.
export function withLevel(n, v) {
  const { v: _old, ...rest } = n;
  const c = cleanLevel(v);
  return c === undefined ? rest : { ...rest, v: c };
}

// The MIDI velocity (1..127) of a note on a part whose usual velocity is `base`.
export function velocity(base, n) {
  return Math.max(1, Math.min(127, Math.round(base * levelOf(n))));
}

// MusicXML's note `dynamics` attribute (a percentage of the part's forte, which a notation app plays at velocity 90):
// the level as a percentage, or null at 1, so a note at its part's usual level is written as before.
export function dynamicsPercent(n) {
  const v = levelOf(n);
  return v === 1 ? null : Math.round(v * 100);
}

// A MIDI keyboard's velocity as a level: the part's usual velocity `base` is 1, softer is less; harder stays 1.
export function keyLevel(vel, base) {
  if (!Number.isFinite(vel) || vel <= 0 || !(base > 0)) return undefined;
  return cleanLevel(vel / base);
}

// Levels from loudness: `loud` is one number for each note (any scale, louder is more); each note gets its share
// of the loudest, so the loudest plays at 1. Notes whose loudness is not a positive number keep no level.
export function relativeLevels(notes, loud) {
  const top = Math.max(0, ...loud.filter(x => Number.isFinite(x)));
  return notes.map((n, i) => (top > 0 && Number.isFinite(loud[i]) && loud[i] > 0 ? withLevel(n, loud[i] / top) : withLevel(n, 1)));
}

// The sung melody's levels from the take (mono samples at `rate`): each note's loudness is the loudest 20 ms
// stretch (RMS) inside it, and each note gets its share of the loudest note's.
export function noteLevels(notes, samples, rate) {
  const win = Math.max(1, Math.round(rate * 0.02));
  const loud = notes.map(n => {
    const from = Math.max(0, Math.floor(n.t * rate)), to = Math.min(samples.length, Math.ceil((n.t + n.d) * rate));
    let best = 0;
    for (let i = from; i < to; i += win) {
      const end = Math.min(to, i + win);
      let sum = 0;
      for (let j = i; j < end; j++) sum += samples[j] * samples[j];
      best = Math.max(best, Math.sqrt(sum / (end - i)));
    }
    return best;
  });
  return relativeLevels(notes, loud);
}
