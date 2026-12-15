// PROV.1: who made each part of the song, so a person releasing it can say honestly which parts Tandem or an AI
// model made. DOM-free so Node tests import it directly; tandem_backend.py's ProjectMade mirrors cleanMade.
//
// The optional project field `made` maps a note part (MADE_PARTS) to the makers that wrote it, in the order they
// first did: "person" (the person: played, sung, drawn, typed, recorded, or an edit they made), "tandem" (one of
// Tandem's own generators, which follow written rules and use no trained model: chords, a starter beat, fills, a
// harmony line, a warm-up, an intro or ending, a song shape, a feeling made from the person's words, and the chat's
// actions that run one) and "ai" (notes the chat's language model wrote itself). It is recorded at each edit, by
// where the edit came from, because it cannot be read back from the notes: a note the chat added is stored exactly
// like one typed by hand. A part with notes and no entry is of unknown origin (a song from before PROV.1, or from a
// file without the field), and nothing is guessed for it; "unknown" opens the list of such a part once someone
// changes it without replacing it.
//
// Recordings need no tracking: what made each is known from its slot (the band, the voice as an instrument, the
// separated stems, the polished, tuned and sung recordings), so `madeEntries` reads them from the project.

export const MADE_PARTS = Object.freeze(["notes", "harmony", "voice2", "drums"]);
export const MAKERS = Object.freeze(["person", "tandem", "ai"]);
// "unknown" may only open a list: the part was there before Tandem kept track of who made it.
export const UNKNOWN = "unknown";

const PART_NAMES = { notes: "Melody", harmony: "Chords", voice2: "Harmony voice", drums: "Drums" };
const MAKER_WORDS = {
  person: "you",
  tandem: "Tandem's own generator (written rules, no AI model)",
  ai: "the AI chat (a language model)",
};

// Whether `list` names makers once each, "unknown" only first and never alone (one part's entry in `made`).
export function validMakers(list) {
  return Array.isArray(list) && list.length > 0 && list.length <= MAKERS.length + 1
    && list.every((m, i) => MAKERS.includes(m) || (m === UNKNOWN && i === 0)) && new Set(list).size === list.length
    && !(list.length === 1 && list[0] === UNKNOWN);
}

export function cleanMade(made) {
  if (made == null) return {};
  if (typeof made !== "object" || Array.isArray(made)) throw Error("Invalid project: made must be an object");
  const out = {};
  for (const [part, list] of Object.entries(made)) {
    if (!MADE_PARTS.includes(part)) throw Error(`Invalid project: made names an unknown part, ${part}`);
    if (!validMakers(list)) throw Error(`Invalid project: made.${part} must list makers once each`);
    out[part] = [...list];
  }
  return out;
}

const key = n => JSON.stringify(n);
// A note or hit by where it starts and what it plays: one cut shorter or held longer is still the one it was.
const start = n => (n && typeof n === "object" ? JSON.stringify([n.m ?? n.k, n.t]) : key(n));

// The `made` after one edit. `before` and `after` are the project before and after it; `marks` names the maker, or
// the makers in order, of each part a generator or the chat wrote in this edit ({harmony: "tandem"},
// {drums: ["tandem", "ai"]}); any other part that changed was changed
// by the person. A part none of whose earlier notes is left, even cut shorter or held longer (Add ending stops a chord
// at its bar, #198 review round 8), was replaced, so its maker starts again; otherwise the
// maker is added to the part's makers ("unknown" first when nobody knew who made it). A part marked "edit" had its
// own notes changed (moved, transposed, resized, quantized), so it is never read as replaced, even when every note
// moved: its makers stay and the editor is added. A part marked "keep" was changed in a way that is not authorship
// (a new tempo moves every note) and keeps its makers. A part marked "wrote" had notes written in this edit even if
// they match the notes they took the place of (a drawn line over notes at the same pitch and time, #198 review round
// 14), so its makers take the writer even when the part is note for note as it was. A part marked "replace" was written anew as a whole (the chat's
// replace_notes and replace_drums, Generate, a starter beat that does not keep the drums), so its makers start again
// even when a note matches one it had, or the new part is the old one note for note. An emptied part has
// no entry, and a part of unknown origin left as it was keeps none.
export function trackMade(before, after, marks = {}) {
  const was = cleanMade(before?.made);
  const out = {};
  for (const part of MADE_PARTS) {
    const old = Array.isArray(before?.[part]) ? before[part] : [], now = Array.isArray(after?.[part]) ? after[part] : [];
    if (!now.length) continue;
    let list = was[part] ?? (old.length ? [UNKNOWN] : []);
    const named = [].concat(marks[part] ?? []);
    // UNKNOWN names a maker only first (a part copied from one of unknown origin, copiedMakers), as in cleanMade.
    const writers = named.filter((m, i) => MAKERS.includes(m) || (m === UNKNOWN && i === 0));
    if (named.includes("replace") && writers.length) list = [...new Set(writers)];
    else if ((key(old) !== key(now) || named.includes("wrote")) && !(named.includes("keep") && !writers.length && old.length)) {
      const who = writers.length ? [...new Set(writers)] : ["person"];
      const kept = new Set(old.map(start));
      const replaced = !old.length || named.includes("replace") || (!named.includes("edit") && !now.some(n => kept.has(start(n))));
      const added = [...list, ...who.filter(m => m !== UNKNOWN && !list.includes(m))];
      // Notes of unknown origin copied in (copiedMakers) keep the part partly unknown: "unknown" opens its list.
      list = replaced ? who : who.includes(UNKNOWN) && !added.includes(UNKNOWN) ? [UNKNOWN, ...added] : added;
    }
    if (list.length && !(list.length === 1 && list[0] === UNKNOWN)) out[part] = list;
  }
  return out;
}

// The makers of `part` in `project`, for a part copied from it (Duplicate melody into the harmony voice): its own list,
// unknown when it has notes nobody knew the maker of, none when it is empty; copied into a part with makers of its own,
// unknown then opens that part's list (trackMade). #198 review rounds 5 and 7.
export function copiedMakers(project, part) {
  const list = cleanMade(project?.made)[part];
  return list ? [...list] : (Array.isArray(project?.[part]) && project[part].length ? [UNKNOWN] : []);
}

// Whether `after` holds a note or hit `before` did not: an edit that copies or writes notes, even one that also cuts
// the part shorter. #198 review round 5. Make it a song no longer reads it (a part only moved later holds notes it did
// not, at new times): its proposal lists the parts it writes (shape.js proposeShapes' `wrote`, #198 round 7).
export function wroteNew(before, after) {
  const had = new Set((Array.isArray(before) ? before : []).map(key));
  return (Array.isArray(after) ? after : []).some(n => !had.has(key(n)));
}

// The makers the chat's actions name, by note part, for trackMade's marks: notes the model wrote itself are the AI's;
// an action that runs one of Tandem's generators makes its parts Tandem's; a new tempo moves every note and makes
// nobody their author. Every action in actions.json is listed here (tests/made.test.mjs checks it).
const CHAT_MAKERS = {
  set_tempo: () => Object.fromEntries(MADE_PARTS.map(p => [p, "keep"])),
  set_instrument: () => ({}),
  transpose: () => ({ notes: ["ai", "edit"] }),
  add_note: () => ({ notes: "ai" }),
  add_hit: () => ({ drums: "ai" }),
  remove_track: a => (a?.track === "rhythm" ? { drums: "ai" } : { notes: "ai" }),
  replace_notes: () => ({ notes: ["ai", "replace"] }),
  replace_drums: () => ({ drums: ["ai", "replace"] }),
  generate_harmony: () => ({ harmony: ["tandem", "replace"] }),
  add_beat: () => ({ drums: ["tandem", "replace"] }),
  set_genre: () => ({}),
  // Make it feel writes the chords and the drums anew only when it changes them (a beat the person made stays); the
  // parts it wrote come from the handler (applyActions' step), so a part it left is not read as rewritten.
  set_feel: () => ({ harmony: "tandem", drums: "tandem" }),
};
export const CHAT_ACTIONS = Object.freeze(Object.keys(CHAT_MAKERS));

// `wrote`: the note parts the actions wrote anew as a whole (applyActions' step gives what set_feel wrote), each then
// marked "replace" when an action names a maker for it.
export function chatMarks(actions, wrote = []) {
  const marks = {};
  for (const a of Array.isArray(actions) ? actions : []) {
    const named = Object.hasOwn(CHAT_MAKERS, a?.type) ? CHAT_MAKERS[a.type](a) : {};
    for (const [part, who] of Object.entries(named)) (marks[part] ??= []).push(...[].concat(who));
  }
  for (const part of Array.isArray(wrote) ? wrote : []) {
    if (marks[part]?.some(m => MAKERS.includes(m)) && !marks[part].includes("replace")) marks[part].push("replace");
  }
  return marks;
}

// "Made by you." / "Written by Tandem's own generator (...), then changed by you." / no list: unknown.
export function makersLine(list) {
  const makers = Array.isArray(list) && list.length ? list : [UNKNOWN];
  const [first, ...rest] = makers;
  const opening = first === UNKNOWN ? "Of unknown origin (made before Tandem kept track of who made each part)"
    : `${first === "person" ? "Made" : "Written"} by ${MAKER_WORDS[first]}`;
  return opening
    + rest.map(m => `, then changed by ${MAKER_WORDS[m]}`).join("") + ".";
}

// The line for one note part, or null when the person made it alone or nobody knows who did: the MIDI file, MusicXML
// and DAWproject state only who else had a hand in a part, so a song the person made alone, and one from before
// PROV.1, export as before (made.txt, beside them, says which parts are unknown).
export function partMadeLine(project, part) {
  const list = cleanMade(project?.made)[part];
  return list && !(list.length === 1 && list[0] === "person") ? `${PART_NAMES[part]}: ${makersLine(list)}` : null;
}

const BAND_MODELS = { "musicgen-melody": "MusicGen-Melody", mrt2_small: "Magenta RealTime 2" };
const BAND_FOLLOWS = { melody: "your melody", recording: "your recording", notes: "the song's melody and chords notes" };
const TIMBRE_NAMES = { sax: "a soprano sax", guitar: "an electric guitar", organ: "a church organ" };
const CLEANED = "cleaned up by Tandem (EQ, noise gate and compression, no AI model)";
const CORRECTED = "pitch-corrected by Tandem (the WORLD vocoder, no AI model)";
const SEPARATED = "separated from the music behind it by an AI model (Demucs)";
// What made a voice recording. The polished and tuned voice are made from the take the studio works on (`take()`),
// which is Demucs' separated vocal when the take was separated (separating, or going back to the full recording,
// clears them), and then say so first.
function voiceMade(from, separated) {
  if (from === "vocal") return `Your recording, ${SEPARATED}.`;
  const step = from === "polished" ? CLEANED : from === "tuned" ? CORRECTED : null;
  if (!step) return "Your recording, as you sang it.";
  return separated ? `Your recording, ${SEPARATED}, then ${step}.` : `Your recording, ${step}.`;
}

// Every part and recording the export holds, each {name, made}: the note parts that have notes, then the recordings
// named in `recordings` (the stem names the export holds: "voice" with `voiceFrom` naming the recording it is,
// "original", "polished", "tuned", "vocal", "accompaniment", "band", "timbre", "voice2_sung", "layer-<id>" and "take-<id>").
// With `heard`, a note part is listed only when `recordings` holds its stem (melody, harmony, voice2, drums), as a mix
// or stems export holds only the parts the mixer lets through; without it every note part with notes is.
const STEM_OF = { notes: "melody", harmony: "harmony", voice2: "voice2", drums: "drums" };
// `separated` says the take was separated (by default: when `recordings` holds the separated vocal); `madeFrom` says, for
// the polished and tuned recordings, whether each was made from the separated vocal, as each recording itself says
// (recordingMadeFrom), and overrides `separated` for it (#198 review round 15).
export function madeEntries(project, { recordings = [], voiceFrom = "original", heard = false, separated = null, madeFrom = {} } = {}) {
  const made = cleanMade(project?.made), has = new Set(recordings), out = [], split = separated ?? has.has("vocal");
  const from = slot => typeof madeFrom?.[slot] === "boolean" ? madeFrom[slot] : split;
  for (const part of MADE_PARTS) {
    if (Array.isArray(project?.[part]) && project[part].length && (!heard || has.has(STEM_OF[part]))) out.push({ name: PART_NAMES[part], made: makersLine(made[part]) });
  }
  if (has.has("voice")) out.push({ name: "Your voice", made: voiceMade(voiceFrom, split) });
  if (has.has("original")) out.push({ name: "Your voice as recorded", made: voiceMade("original", split) });
  if (has.has("polished")) out.push({ name: "Your voice, cleaned up", made: voiceMade("polished", from("polished")) });
  if (has.has("tuned")) out.push({ name: "Your voice, pitch-corrected", made: voiceMade("tuned", from("tuned")) });
  if (has.has("vocal")) out.push({ name: "Your voice, separated", made: voiceMade("vocal", split) });
  if (has.has("accompaniment")) out.push({ name: "The music behind your voice", made: "Separated from your recording by an AI model (Demucs)." });
  if (has.has("band") && project?.band) {
    const b = project.band;
    out.push({ name: "Band", made: `Generated by an AI model (${BAND_MODELS[b.model] ?? BAND_MODELS["musicgen-melody"]}) following ${BAND_FOLLOWS[b.follows] ?? "the song"}, in the style "${b.style}".` });
  }
  if (has.has("timbre") && project?.timbre) {
    const t = project.timbre, voice = `Your ${t.source === "tuned" ? "pitch-corrected " : ""}voice`;
    out.push({ name: "Voice as instrument", made: `${voice}${t.separated === true ? `, ${SEPARATED},` : ""} played as ${TIMBRE_NAMES[t.instrument] ?? "an instrument"} by an AI model (RAVE).` });
  }
  if (has.has("voice2_sung")) {
    // `separated`: sung from Demucs' separated vocal, recorded when it was sung (a later separation does not change it).
    const split = project?.voice2_sung?.separated === true ? `, ${SEPARATED}, then` : ",";
    out.push({ name: "Sung harmony", made: `Your recording${split} moved onto the harmony voice's notes by Tandem (the WORLD vocoder, no AI model). The notes it follows: ${makersLine(sungLineMakers(project))}` });
  }
  for (const l of Array.isArray(project?.layers) ? project.layers : []) {
    if (has.has(`layer-${l.id}`)) out.push({ name: l.name, made: "Your recording." });
  }
  // #198 review round 31: every kept take (TAKE.1, `take-<id>`) the export holds is a recording of its own.
  for (const t of Array.isArray(project?.takes?.list) ? project.takes.list : []) {
    if (has.has(`take-${t.id}`)) out.push({ name: t.name, made: "Your recording, as you sang it." });
  }
  return out;
}

// The makers of the harmony voice line the sung harmony was sung on, kept with the recording when it was sung
// (voice2_sung.made: ["unknown"] when nobody knew who made that line); null, unknown, for one sung before Tandem kept
// them. The line it follows is never read from the harmony voice now: the same notes written later by someone else say
// nothing of who made the line it was sung on. #198 review rounds 7 and 8.
export function sungLineMakers(project) {
  const made = project?.voice2_sung?.made;
  return validSungMakers(made) ? [...made] : null;
}

// voice2_sung.made: a part's makers (validMakers), or ["unknown"] alone: sung on a line nobody knew the maker of.
export function validSungMakers(list) {
  return validMakers(list) || (Array.isArray(list) && list.length === 1 && list[0] === UNKNOWN);
}

export const MADE_FILE = "made.txt";

// PROV.1: text for an XML file (dawproject.js, notation.js): the markup characters escaped, and every character XML 1.0
// cannot hold (C0 controls but tab, newline and return, lone surrogates, U+FFFE and U+FFFF) left out, so a credit or a
// name holding one still makes a well-formed file.
const XML_INVALID = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
export const xmlText = s => String(s).replace(XML_INVALID, "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// PROV.1: the comment in a WAV's LIST/INFO ICMT chunk (bundle.js encodeWav): the same entries as made.txt, on one
// line, so a mix or stem passed on alone still says who made each part.
export function madeComment(project, options = {}) {
  return ["Made with Tandem. Who made each part:", ...madeEntries(project, options).map(e => `${e.name}: ${e.made}`)].join(" ");
}

// PROV.1: the comment of a recording downloaded on its own (Download music, Download polished vocal, Download tuned
// voice), or null for one that is only the person's voice. The music is Demucs' separation of the take; the polished
// and tuned voice are made from the take the studio works on (`take()`), which is Demucs' separated vocal when the
// take was separated (separating, or going back to the full recording, clears them), and then say so first.
const DOWNLOAD_NAMES = { polished: "Your voice, cleaned up", tuned: "Your voice, pitch-corrected" };
const HEADING = "Made with Tandem. Who made each part:";
export function downloadComment(slot, { separated = false } = {}) {
  if (slot === "accompaniment") return `${HEADING} The music behind your voice: Separated from your recording by an AI model (Demucs).`;
  if (!DOWNLOAD_NAMES[slot] || !separated) return null;
  return `${HEADING} ${DOWNLOAD_NAMES[slot]}: ${voiceMade(slot, true)}`;
}

// #198 review round 15: the polished and tuned voice keep what they were made from in their own WAV, as this ICMT
// comment, written when each is made; it goes with the recording into the draft, versions, Tandem files and project
// folders, and is what its download, the mix, made.txt and the DAWproject credit say.
export function recordingComment(slot, { separated = false } = {}) {
  return DOWNLOAD_NAMES[slot] ? `${HEADING} ${DOWNLOAD_NAMES[slot]}: ${voiceMade(slot, separated)}` : null;
}

// Whether a polished or tuned voice was made from Demucs' separated vocal, read from the comment recordingComment
// wrote into it; null for a recording with no such comment (made before Tandem kept it), which the studio then reads
// by the rule Tandem kept until then: separating, or going back to the full recording, dropped the polished and tuned
// voice, so one beside a separated vocal was made from it and one without was not. #198 review round 32: given a
// slot, only that slot's own comment is read (a polished voice's comment on the music, say, is none for it).
export function recordingMadeFrom(comment, slot) {
  if (typeof comment !== "string" || !comment.startsWith(HEADING)) return null;
  const entry = comment.slice(HEADING.length).trim();
  const names = slot === undefined ? Object.values(DOWNLOAD_NAMES) : DOWNLOAD_NAMES[slot] ? [DOWNLOAD_NAMES[slot]] : [];
  if (!names.some(n => entry.startsWith(`${n}: `))) return null;
  return entry.includes(SEPARATED);
}

// made.txt: a heading, a line a part, and what the words mean.
export function madeText(project, options = {}) {
  const lines = madeEntries(project, options).map(e => `${e.name}: ${e.made}`);
  return [
    "Who made each part of this song",
    "",
    ...lines,
    "",
    "Tandem's own generators follow written rules; \"AI model\" means a trained machine-learning model. Tandem records",
    "who wrote each note part at every edit made in it. A part made before it did (2026-12) is said to be unknown:",
    "nothing is guessed for it.",
    "",
  ].join("\n");
}
