// AI.7: the studio side of the chat's actions. Each action is declared once in actions.json (its
// params, their limits and the parts it changes); tandem_backend.py builds the model's action list,
// the validation and melody lock from that file, and this module runs each validated action on the
// project. tests/actions.test.mjs checks HANDLERS has exactly the actions actions.json declares.
// The read side (songSummary) gives the model what the studio reads from the notes but the project
// does not store: the key and the chords part's chords. AI.6: generate_harmony, add_beat and set_genre
// run the studio's own generators; the model never writes the harmony's notes.
import { detectKey, readChords, generateHarmony } from "./harmony.js";
import { grooveHits, barsToCover } from "./beats.js";
import { barOrigin, speedChange } from "./bars.js";
import { genreChanges, harmonyStyle } from "./genre.js";
import { moodChanges, cleanShape, isStarterBeat, MOOD_IDS } from "./mood.js";
import { readHook } from "./hook.js";
import { readLift } from "./lift.js";
import { readProsody } from "./prosody.js";
import { readArrival } from "./arrival.js";

const clampPitch = m => Math.max(36, Math.min(96, m));

// What a project part may hold for the chat (tandem_backend.py ProjectNote/ProjectHit and the part lists; a Node test
// checks): a generated part past these would make every later chat request fail, so its action is refused instead.
export const CHAT_LIMITS = Object.freeze({ seconds: 600, items: 1024 });
function fitsChat(list, what) {
  if (list.length > CHAT_LIMITS.items) throw Error(`The ${what} would have ${list.length} notes; the chat can hold ${CHAT_LIMITS.items} a part.`);
  if (list.some(n => n.t > CHAT_LIMITS.seconds || (n.d ?? 0) > CHAT_LIMITS.seconds))
    throw Error(`The ${what} would run past ${CHAT_LIMITS.seconds / 60} minutes, longer than the chat can hold.`);
}
const utf8Bytes = text => new TextEncoder().encode(text).length;

// GROW.2: the studio holds 4,096 notes a part (sections.js MAX_EVENTS) but the chat still carries CHAT_LIMITS.items
// (ChatProject; a long prompt is slow and costly on a small model). A song with a longer part is not sent, never sent
// cut short: this gives the words the studio shows instead, or "" when the song fits. GROW.9 lifts it.
const CHAT_PARTS = Object.freeze([["notes", "the melody has", "notes"], ["harmony", "the chords part has", "notes"], ["voice2", "the harmony voice has", "notes"], ["drums", "the drums have", "hits"]]);
export function chatTooLong(project) {
  const over = CHAT_PARTS.filter(([k]) => (project?.[k]?.length ?? 0) > CHAT_LIMITS.items)
    .map(([k, says, unit]) => `${says} ${project[k].length} ${unit}`);
  if (!over.length) return "";
  return `This song is too long for Ask Tandem to read yet: ${over.join(", ")}, and Ask Tandem reads up to ${CHAT_LIMITS.items} a part. Nothing was sent.`;
}

// One function per action, (project, action, context) => void, changing the project in place. The studio calls
// applyActions inside one edit(), so a reply's actions are one undo step. A handler that cannot run throws before
// it changes anything (AI.6's generators work out the new part first and then assign it).
export const HANDLERS = Object.freeze({
  // GROW.1: with the bar grid pinned only a doubled or halved speed is taken (speedChange says why otherwise).
  set_tempo(p, a) { Object.assign(p, speedChange(p, a.bpm)); },
  set_instrument(p, a) { p.instrument = a.instrument; },
  transpose(p, a) { p.notes = p.notes.map(n => ({ ...n, m: clampPitch(n.m + a.semitones) })); },
  add_note(p, a) { p.notes.push({ m: a.pitch, t: a.start, d: a.duration }); },
  add_hit(p, a) { p.drums.push({ k: a.drum, t: a.start }); },
  remove_track(p, a) {
    if (a.track === "melody") p.notes = [];
    if (a.track === "rhythm") p.drums = [];
  },
  replace_notes(p, a) { p.notes = a.notes; },
  replace_drums(p, a) { p.drums = a.drums; },
  // AI.6: the studio's own generators, as Generate, Starter beat and the Genre menu run them.
  generate_harmony(p, a, { key = null } = {}) {
    // key: the key menu's choice, or null for the melody's key, read after the reply's earlier actions.
    const h = generateHarmony(p, { style: a.style, key, feel: harmonyStyle(p.genre) });
    const bass = !p.harmony?.length && a.style === "bass" && (p.harmony_instrument ?? "piano") === "piano";
    fitsChat(h.notes, a.style === "bass" ? "bass line" : "chords");
    if (bass) p.harmony_instrument = "bass";
    p.harmony = h.notes;
  },
  add_beat(p, a) {
    const from = barOrigin({ bpm: p.bpm, notes: p.notes, drums: [], harmony: p.harmony, voice2: p.voice2, grid: p.grid ?? null });
    const drums = grooveHits(a.groove, { bpm: p.bpm, bars: a.bars, from });
    fitsChat(drums, "beat");
    p.drums = drums;
  },
  set_genre(p, a) {
    // As the Genre menu: the song's own genre chosen again changes nothing, so instruments chosen since are kept.
    const to = a.genre === "none" ? null : a.genre;
    if ((p.genre ?? null) !== to) Object.assign(p, genreChanges(to));
  },
  // MOOD.2: Make it feel, with the feeling the model chose and the shape it gave it (mood.js moodChanges). bars is
  // how long a starter beat is (the studio's Starter beat length), a number or a function of the project called
  // here, so the reply's earlier actions (a new tempo) count; else as long as the notes. What was done is pushed to
  // `reports` for the studio to show. starter: the drums are a starter beat the reply's earlier actions left as it was
  // (applyActions), Tandem's to replace although a new tempo means the hits no longer read as one.
  set_feel(p, a, { key = null, bars = null, reports = [], starter = false } = {}) {
    const { type, feeling, ...shape } = a;
    const from = barOrigin({ bpm: p.bpm, notes: p.notes, drums: [], harmony: p.harmony, voice2: p.voice2, grid: p.grid ?? null });
    const end = Math.max(0, ...[p.notes, p.harmony, p.voice2].flatMap(list => (list ?? []).map(n => n.t + n.d)));
    const { changes, report } = moodChanges(p, feeling, { key, bars: (typeof bars === "function" ? bars(p) : bars) ?? barsToCover(end, p.bpm), from, shape, starter });
    if (changes.harmony) fitsChat(changes.harmony, "chords");
    if (changes.drums) fitsChat(changes.drums, "beat");
    Object.assign(p, changes);
    reports.push({ type, feeling, shape: cleanShape(shape), report });
    // PROV.1: the note parts written anew (applyActions' step passes them on).
    return ["harmony", "drums"].filter(k => Object.hasOwn(changes, k));
  },
});

// Runs the server's validated actions in order; an action this studio does not know is skipped, and one that
// cannot run on this song (chords without a melody) is skipped with its reason pushed to `problems`, leaving the
// project as the earlier actions left it. context.key is the key the studio's key menu chose (null: the melody's).
// context.step, when given, is called after each action the studio knows and ran (not one skipped), with the action, a copy of the project
// as it was before it and the note parts a handler that writes parts only sometimes (set_feel) wrote anew (PROV.1
// credits each action's own change). Returns how many ran.
export function applyActions(project, actions, { key = null, problems = [], bars = null, reports = [], step = null } = {}) {
  let ran = 0;
  // set_tempo changes the tempo and leaves the hits, so a starter beat stops reading as one (isStarterBeat is at the
  // project's tempo). The drums as they last were a starter beat are remembered, and a later set_feel is told when
  // they are still exactly those: a hit added, moved or removed since makes them the person's again.
  const starterNow = () => project?.drums?.length && isStarterBeat(project.drums, { bpm: project.bpm,
    from: barOrigin({ bpm: project.bpm, notes: project.notes, drums: [], harmony: project.harmony, voice2: project.voice2, grid: project.grid ?? null }) })
    ? JSON.stringify(project.drums) : null;
  const read = () => { try { return starterNow(); } catch { return null; } };
  let starter = read();
  for (const a of Array.isArray(actions) ? actions : []) {
    const run = a && Object.hasOwn(HANDLERS, a.type) ? HANDLERS[a.type] : null;
    if (!run) continue;
    const was = step ? structuredClone(project) : null;
    let wrote = [], done = false;
    try {
      const out = run(project, a, { key, bars, reports, starter: starter !== null && JSON.stringify(project.drums) === starter });
      if (Array.isArray(out)) wrote = out;
      ran++;
      done = true;
    }
    catch (e) { problems.push({ type: a.type, message: e.message }); }
    // PROV.1: an action the song could not take wrote nothing, so it names no maker.
    if (step && done) step(a, was, wrote);
    starter = read() ?? starter;
  }
  return ran;
}

// Make it feel accepts one feeling from chat. Other actions are only for Ask Tandem.
export function feelingActions(actions) {
  for (const a of Array.isArray(actions) ? actions : []) {
    if (a?.type !== "set_feel" || !MOOD_IDS.includes(a.feeling)) continue;
    try { cleanShape(a); } catch { continue; }
    return [a];
  }
  return [];
}

export const MAX_SUMMARY_CHORDS = 256;
const round3 = x => Math.round(x * 1000) / 1000;

// The chat request's `song` field (SongSummary in tandem_backend.py): the key the studio shows (the
// harmony key menu's choice, else the melody's detected key, else none) and the chords part's chords
// as readChords names them in that key, in time order. Pure: key is passed in, or detected here.
export function songSummary(project, { key } = {}) {
  const k = key === undefined ? detectKey(project?.notes) : key;
  // readChords refuses a project without a usable tempo; the chat refuses that project too, so it is not hidden.
  const chords = readChords(project?.harmony, { bpm: project?.bpm, key: k ?? null });
  return {
    key: k ? { tonic: k.tonic, mode: k.mode } : null,
    chords: chords.slice(0, MAX_SUMMARY_CHORDS).map(c => ({ t: round3(c.t), d: round3(c.d), root: c.root, quality: c.quality })),
  };
}

// CRAFT.5: the chat request's `craft` field (CraftReading in tandem_backend.py): what CRAFT.1 to CRAFT.4 read from the
// song, from the same readers the studio shows them with, so the model can talk about the hook, the lift, the words and
// how soon the hook arrives, naming the song's bars. `origin` is the bar grid's first bar line (bars.js barOrigin), from
// which the server counts bar 1; it is sent at full precision, because a pinned grid can start at any time and a
// rounded origin moves every bar line by up to half a millisecond more than CRAFT_SLACK allows. Lists are cut to CRAFT_LIMITS (the server's limits); a word mark or a lift line too
// long for the server is left out rather than cut. Null when nothing is read (no melody or no tempo, or no hook, no
// lift, no marked word and no long rest). Pure: key, lengths, present and end are the studio's, passed in.
// `seconds`: a stretch may end this late (the song's end can be a long recording's), so a rest past it is left out.
export const CRAFT_LIMITS = Object.freeze({ returns: 16, variations: 4, lift: 64, liftChars: 1000, words: 32, wordChars: 80, reasonChars: 300, gaps: 32, seconds: 1200 });
export function craftSummary(project, { key, lengths = {}, present, end } = {}) {
  const notes = Array.isArray(project?.notes) ? project.notes : [], bpm = project?.bpm;
  if (!(Number.isFinite(bpm) && bpm > 0)) return null;
  // The lift is read from every part, so a song with drums and sections but no melody still has one; the hook, the
  // words and the arrival are the melody's and need its notes.
  const melody = notes.length > 0;
  let origin;
  try { origin = barOrigin(project); } catch { return null; }
  const L = CRAFT_LIMITS, out = { origin };
  let hookAt = null;
  if (melody) try {
    const hook = readHook(project, { key });
    // A return shorter than a millisecond would be sent with its end on its start, which the server refuses: it is
    // left out of the list, but the hook is still heard as often, and first, as the studio reads it.
    const kept = hook.returns.filter(r => round3(r.to) > round3(r.from));
    if (hook.returns.length) hookAt = hook.returns[0].from;
    if (kept.length) {
      out.hook = {
        returns: kept.slice(0, L.returns).map(r => ({
          from: round3(r.from), to: round3(r.to),
          section: r.section >= 0 ? hook.sections[r.section].name : null,
          variations: r.variations.slice(0, L.variations),
        })),
        heard: hook.returns.length,
      };
    }
  } catch { /* a reading that fails is not sent */ }
  try {
    const lift = readLift(project, { lengths, present });
    const fits = t => t.length <= L.liftChars;
    if (lift.sections.length >= 2 && lift.sections.every(s => fits(s.text)) && lift.changes.every(c => fits(c.text)))
      out.lift = { sections: lift.sections.slice(0, L.lift).map(s => s.text), changes: lift.changes.slice(0, L.lift).map(c => c.text) };
  } catch { /* as above */ }
  if (melody) try {
    const marks = readProsody({ notes, lyrics: project.lyrics, bpm, origin }).marks
      .filter(m => m.syllable.length <= L.wordChars && m.word.length <= L.wordChars && m.reason.length <= L.reasonChars);
    if (marks.length) out.words = marks.slice(0, L.words).map(m => ({ t: round3(notes[m.note].t), syllable: m.syllable, word: m.word, kind: m.kind, reason: m.reason }));
  } catch { /* as above */ }
  if (melody) try {
    const arrival = readArrival(project, { end, hookAt });
    out.arrival = { hook_at: arrival.hook ? round3(arrival.hook.at) : null, gaps: arrival.gaps.filter(g => g.to <= L.seconds).slice(0, L.gaps).map(g => ({ from: round3(g.from), to: round3(g.to) })) };
  } catch { /* as above */ }
  return out.hook || out.lift || out.words || out.arrival?.gaps.length ? out : null;
}

// The server refuses a chat request body over this many bytes (request_guards.py CHAT_BODY_MAX_BYTES;
// tests/actions.test.mjs checks they match).
export const CHAT_BODY_MAX_BYTES = 262_144;

// The chat request's JSON text. The song summary and (CRAFT.5) the craft readings, the history and (JAM.1) the session notes are optional context:
// when the request would be over the server's limit, the summary and the craft readings go first (the prompt is then as before AI.7), then
// the oldest turns of the history one by one, then the notes, all of them, rather than the request being refused. A
// partial chord list or notes list is not sent, since the model would read it as the whole (and return the notes
// without the rest); without notes the reply brings none and the studio keeps its own. A project within ChatProject's
// limits and the longest message fit on their own, so a generated part (a beat, chords) never leaves the chat unable to send.
export function chatBody(body, { maxBytes = CHAT_BODY_MAX_BYTES } = {}) {
  let text = JSON.stringify(body);
  if (utf8Bytes(text) <= maxBytes) return text;
  const { song, craft, ...rest } = body;
  text = JSON.stringify(rest);
  if (Array.isArray(rest.history)) {
    while (rest.history.length && utf8Bytes(text) > maxBytes) {
      rest.history = rest.history.slice(1);
      text = JSON.stringify(rest);
    }
  }
  if (utf8Bytes(text) > maxBytes && "notes" in rest) {
    delete rest.notes;
    text = JSON.stringify(rest);
  }
  return text;
}
