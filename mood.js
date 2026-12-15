// MOOD.1: Make it feel. The person describes in their own words how the song should feel ("bittersweet, like the end
// of summer"); Tandem reads a feeling from the words and shapes the arrangement around their tune to suit it, in one
// edit. Pure and DOM-free, so the studio and the Node tests import it directly.
//
// Human idea first (docs/PRODUCT.md): a feeling never changes the melody's notes, the tempo or a recording. It changes
// only what Tandem makes or chooses around the tune:
// - the chords: generated again with the feeling's chord leaning (`harmony`, the same shape as a genre's, genre.js),
//   in the key the studio's key menu chose (else the melody's), so a sad feeling over a major tune leans to its minor
//   chords (vi, iii, ii) without a note of the tune moving;
// - the melody's and the chords' instruments;
// - a starter beat (beats.js) or none, but only over no drums or a starter beat as Tandem wrote it: a beat the person
//   made (beatboxed, drawn, or a starter beat with fills or changes) is theirs and stays;
// - the drums' level and the room on the voice (mixer.js).
// The tempo is told, not changed: a line says the speed such songs often have when the song's is outside it.
// What it did is said line by line (`report`), and it is one Undo. Nothing is stored in the project: choosing the
// feeling again, or another, makes the arrangement again.
//
// MOOD.2 (ADR-019): with an AI model connected the description goes to the chat, which answers with the allowlisted
// action set_feel {feeling, ...shape}: the model chooses the feeling and may shape it (shapeMood), and the studio makes
// the music with moodChanges exactly as above. Without a model, or when its reply names no feeling, the words are read
// here by readMood. tandem_backend.py FEELINGS lists the same ids in the same order (a Node test checks).

import { INSTRUMENTS, VOICES } from "./voices.js";
import { GROOVES, grooveById, grooveHits } from "./beats.js";
import { generateHarmony, keyLabel } from "./harmony.js";
import { setChannel, channel, levelText, roomText } from "./mixer.js";
import { VOICINGS, RHYTHMS, BASS_PATTERNS, ROMANS } from "./genre.js";

export const MAX_DESCRIPTION = 200;

// Each feeling: the words that name it (a word matches when a word of the description starts with it), what Tandem
// does for it in a few words (`about`), the chord leaning (genre.js shape: prior by scale degree in semitones, major
// 0 I, 2 ii, 4 iii, 5 IV, 7 V, 9 vi; minor 0 i, 3 III, 5 iv, 7 V, 8 VI, 10 VII), the instruments, the starter beat
// (null: none), the drums' level in dB, the room on the voice (0..1) and the tempo range such songs often have.
export const MOODS = Object.freeze([
  {
    id: "joyful", name: "Joyful", about: "Bright major chords moving often, marimba on top and a straight beat",
    words: ["happy", "happi", "joy", "glad", "cheer", "fun", "playful", "bright", "sunny", "sunshine", "upbeat", "excit", "excite", "elat", "celebrat",
      "party", "delight", "bouncy", "carefree", "danc", "giddy", "silly"],
    harmony: { prior: { 0: 0.35, 5: 0.3, 7: 0.3, 2: 0.05, 9: -0.1, 4: -0.2, 3: 0.3, 8: 0.25, 10: 0.25 }, voicing: "triad", rhythm: "beats", bass: "rootfifth",
      moves: { "I>IV": 0.6, "IV>V": 0.6, "V>I": 0.6, "I>V": 0.4, "VI>VII": 0.6, "VII>i": 0.3, "III>VII": 0.4 }, stay: 1.3, split: 0.9 },
    instruments: { melody: "marimba", harmony: "piano" }, groove: "straight", drums: 0, room: 0.1, tempo: [110, 150],
  },
  {
    id: "hopeful", name: "Hopeful", about: "Chords that climb from the minor to the major, in open voicings on strings",
    words: ["hope", "uplift", "optimis", "inspir", "rising", "rise", "dawn", "sunrise", "new start", "fresh start", "brighter", "heal", "better days",
      "faith", "believ"],
    harmony: { prior: { 0: 0.3, 5: 0.3, 7: 0.15, 9: 0.15, 2: 0.05, 8: 0.3, 10: 0.3, 3: 0.25 }, voicing: "open", rhythm: "half", bass: "rootfifth",
      moves: { "vi>IV": 0.6, "IV>I": 0.5, "I>V": 0.4, "V>vi": 0.3, "VI>VII": 0.7, "VII>III": 0.4, "VII>i": 0.2 }, stay: 1, split: 1 },
    instruments: { melody: "piano", harmony: "strings" }, groove: "straight", drums: -6, room: 0.25, tempo: [85, 125],
  },
  {
    id: "calm", name: "Calm", about: "Slow, held chords that rest on home, flute and strings, no drums",
    words: ["calm", "peace", "serene", "relax", "chill", "quiet", "stillness", "sooth", "soothe", "tranquil", "soft", "lazy", "easy", "gentle", "mellow",
      "sleep", "rest", "breath", "breathe", "meditat", "slow"],
    harmony: { prior: { 0: 0.4, 5: 0.3, 9: 0.1, 7: 0, 2: -0.1, 4: -0.1, 3: 0.2, 8: 0.2, 10: -0.1 }, voicing: "open", rhythm: "bar", bass: "held",
      moves: { "I>IV": 0.5, "IV>I": 0.6, "i>iv": 0.4, "iv>i": 0.5, "V>I": -0.2 }, stay: 0.4, split: 1.6 },
    instruments: { melody: "flute", harmony: "strings" }, groove: null, drums: -10, room: 0.45, tempo: [55, 90],
  },
  {
    id: "tender", name: "Tender", about: "Warm seventh chords on piano, a soft half-time beat and room on your voice",
    words: ["tender", "love", "lover", "loving", "romant", "warm", "sweet", "intimate", "affection", "caring", "lullaby", "cosy", "cozy", "kindness",
      "embrace", "hug", "close to"],
    harmony: { prior: { 0: 0.3, 5: 0.25, 9: 0.2, 2: 0.15, 4: 0.1, 7: 0.1, 3: 0.25, 8: 0.25 }, voicing: "seventh", rhythm: "half", bass: "rootfifth",
      moves: { "I>vi": 0.5, "vi>ii": 0.5, "ii>V": 0.6, "IV>I": 0.4, "iii>vi": 0.4, "i>VI": 0.4, "VI>III": 0.4 }, stay: 1, split: 1 },
    instruments: { melody: "flute", harmony: "piano" }, groove: "halftime", drums: -10, room: 0.35, tempo: [60, 95],
  },
  {
    id: "bittersweet", name: "Bittersweet", about: "Major and minor chords side by side, piano over strings, a slow beat",
    words: ["bittersweet", "bitter sweet", "nostalg", "wistful", "memor", "remember", "missing", "miss ", "longing", "yearn", "reminisc", "old days",
      "used to", "summer's end", "end of summer", "goodbye", "farewell", "letting go", "let go", "homesick"],
    harmony: { prior: { 9: 0.3, 5: 0.3, 0: 0.2, 4: 0.2, 2: 0.1, 7: 0, 8: 0.3, 3: 0.25 }, voicing: "seventh", rhythm: "half", bass: "held",
      moves: { "I>iii": 0.4, "iii>vi": 0.5, "vi>IV": 0.6, "IV>I": 0.3, "I>vi": 0.3, "i>VI": 0.5, "VI>III": 0.5, "III>VII": 0.3 }, stay: 0.8, split: 1.1 },
    instruments: { melody: "piano", harmony: "strings" }, groove: "halftime", drums: -8, room: 0.3, tempo: [70, 100],
  },
  {
    id: "sad", name: "Sad", about: "Leaning to the minor chords, held a whole bar on strings, no drums",
    words: ["sad", "sorrow", "grief", "griev", "grieve", "mourn", "heartbreak", "heartbroken", "broken", "cry", "cried", "tear", "lonely", "lonesome", "alone",
      "loss", "lost", "blue", "down", "depress", "melanchol", "gloom", "hurt", "pain", "empty", "regret", "unhappy", "miserable", "despair", "funeral",
      "rain"],
    harmony: { prior: { 9: 0.4, 4: 0.3, 2: 0.25, 5: 0.2, 0: -0.1, 7: -0.15, 3: 0.05, 8: 0.25, 10: -0.1 }, voicing: "open", rhythm: "bar", bass: "held",
      moves: { "vi>IV": 0.6, "vi>iii": 0.4, "iii>IV": 0.4, "ii>vi": 0.3, "IV>vi": 0.4, "i>iv": 0.6, "iv>i": 0.4, "i>VI": 0.5, "VI>iv": 0.5, "V>I": -0.3 },
      stay: 0.6, split: 1.4 },
    instruments: { melody: "piano", harmony: "strings" }, groove: null, drums: -10, room: 0.35, tempo: [55, 85],
  },
  {
    id: "tense", name: "Tense", about: "Chords that never quite settle, pulsing on every beat over a steady kick",
    words: ["tense", "tension", "anxi", "nervous", "uneas", "suspense", "worr", "fear", "afraid", "scar", "dread", "panic", "restless", "urgent",
      "chase", "danger", "thriller", "edge", "pressure", "stress"],
    harmony: { prior: { 4: 0.3, 2: 0.2, 9: 0.2, 7: 0.25, 0: -0.2, 5: 0, 3: 0, 8: 0.25, 10: 0.1 }, voicing: "open", rhythm: "beats", bass: "octaves",
      moves: { "V>vi": 0.6, "V>I": -0.4, "IV>V": 0.4, "ii>iii": 0.3, "V>i": -0.3, "i>V": 0.5, "V>VI": 0.6, "VI>V": 0.5 }, stay: 1.4, split: 0.8 },
    instruments: { melody: "chip", harmony: "strings" }, groove: "four", drums: -4, room: 0.15, tempo: [100, 145],
  },
  {
    id: "angry", name: "Angry", about: "Power chords on every beat on guitar, a hard straight beat, no room",
    words: ["angry", "anger", "rage", "furious", "fury", "mad", "frustrat", "defian", "rebel", "aggress", "fierce", "hate", "bitter", "revenge",
      "fight", "loud", "riot"],
    harmony: { prior: { 0: 0.3, 10: 0.3, 8: 0.25, 5: 0.2, 3: 0.2, 7: 0.15, 9: 0.1, 2: -0.2 }, voicing: "power", rhythm: "beats", bass: "roots",
      moves: { "i>VII": 0.6, "VII>VI": 0.5, "VI>VII": 0.4, "VII>i": 0.5, "IV>I": 0.5, "V>IV": 0.6 }, stay: 1, split: 1.3 },
    instruments: { melody: "guitar", harmony: "guitar" }, groove: "straight", drums: 2, room: 0, tempo: [115, 175],
  },
  {
    id: "dreamy", name: "Dreamy", about: "Slow seventh chords drifting away from home, flute and organ, lots of room",
    words: ["dream", "myster", "float", "ethereal", "magic", "wonder", "haunt", "eerie", "space", "hazy", "haze", "mist", "night", "mystic",
      "cloud", "stars", "starry", "moon", "otherworld", "surreal", "strange"],
    harmony: { prior: { 9: 0.25, 4: 0.25, 5: 0.25, 2: 0.2, 0: 0.05, 7: -0.1, 8: 0.3, 10: 0.25, 3: 0.2 }, voicing: "seventh", rhythm: "bar", bass: "held",
      moves: { "I>iii": 0.4, "iii>IV": 0.4, "IV>ii": 0.3, "vi>IV": 0.3, "i>VII": 0.4, "VII>VI": 0.4, "VI>III": 0.3, "V>I": -0.3 }, stay: 0.5, split: 1.5 },
    instruments: { melody: "flute", harmony: "organ" }, groove: null, drums: -10, room: 0.6, tempo: [60, 95],
  },
  {
    id: "triumphant", name: "Triumphant", about: "Big chords on every beat heading home and a full beat",
    words: ["triumph", "victor", "epic", "hero", "proud", "pride", "powerful", "strong", "confiden", "glory", "glorious", "anthem", "bold", "determin",
      "win", "champion", "unstoppable", "brave", "courage", "march"],
    harmony: { prior: { 0: 0.35, 5: 0.3, 7: 0.3, 9: 0, 2: -0.1, 8: 0.35, 10: 0.35, 3: 0.1 }, voicing: "open", rhythm: "beats", bass: "octaves",
      moves: { "IV>V": 0.7, "V>I": 0.7, "I>IV": 0.4, "VI>VII": 0.8, "VII>i": 0.6, "iv>V": 0.4 }, stay: 1.2, split: 1 },
    instruments: { melody: "strings", harmony: "organ" }, groove: "straight", drums: 1, room: 0.3, tempo: [95, 140],
  },
].map(m => Object.freeze({
  ...m, words: Object.freeze([...m.words]), tempo: Object.freeze([...m.tempo]), instruments: Object.freeze({ ...m.instruments }),
  harmony: Object.freeze({ ...m.harmony, prior: Object.freeze({ ...m.harmony.prior }), moves: Object.freeze({ ...m.harmony.moves }) }),
})));

export const MOOD_IDS = Object.freeze(MOODS.map(m => m.id));

// The feeling with this id, or null for none (null, undefined or ""). Any other value is an error.
export function moodById(id) {
  if (id == null || id === "") return null;
  const m = MOODS.find(x => x.id === id);
  if (!m) throw Error(`There is no feeling called ${id}.`);
  return m;
}

// Words that turn feeling words round ("not sad", "never happy"); a turned word is not counted.
const NEGATIONS = new Set(["not", "no", "never", "without", "isn't", "isnt", "aren't", "arent", "wasn't", "wasnt", "weren't", "doesn't", "doesnt", "didn't", "didnt", "don't", "dont", "won't", "wont", "can't", "cant", "shouldn't", "less", "nothing", "nor", "neither"]);
const NEGATION_SKIPS = new Set([
  "it", "to", "at", "all", "be", "being", "too", "so", "really", "very", "quite",
  "want", "wants", "wanted", "sound", "sounds", "feel", "feels", "a", "an", "the",
  "i", "me", "we", "you", "i'd", "think", "do", "any", "anything", "make",
  "seem", "seems", "look", "looks", "get", "go", "come", "out", "as", "kind", "sort", "of",
  "overly", "super", "remotely", "even", "just", "particularly",
]);
const NEGATED_VERBS = new Set(["like", "likes", "love", "loves", "enjoy", "enjoys", "need", "needs"]);
// The words heard, in the order the description says them, each once.
const inOrder = words => [...new Set([...words].sort((a, b) => a.at - b.at).map(w => w.word))];
// What ends a clause, and with it a phrase or a negation's reach.
const CLAUSE_END = /[,.;:!?\n\u2014\u2013]|\s-\s/;
// In "I'd love" or "would really like", the verb asks for something.
const WANTING_MODAL = /^(?:would|should|\p{L}+'d)[^\S\n]+(?:(?:really|so)[^\S\n]+)?$/u;
// A word of the description matches a listed word when it is that word, or (for a listed word of six letters or more,
// a stem such as "melanchol") starts with it, or is it with one of these endings: "fun" matches "funny" but not
// "funeral", "rest" matches "restful" but not "restless".
const ENDINGS = new Set(["", "s", "es", "ed", "ing", "ly", "ness", "y", "ier", "iest", "er", "est", "ful", "fully", "ic", "ous",
  "ious", "ety", "ied", "ies", "iness", "ement", "ment", "ion", "ation", "th", "ry", "ny", "lion", "lious", "ish", "al"]);
export function wordMatches(word, listed) {
  if (!word.startsWith(listed)) return false;
  return listed.length >= 6 || ENDINGS.has(word.slice(listed.length));
}
// Happy and sad heard together is bittersweet.
const MIXES = Object.freeze([[["joyful", "sad"], "bittersweet"], [["tender", "sad"], "bittersweet"], [["hopeful", "sad"], "bittersweet"]]);

// Reads a feeling from a description. Returns {mood, words} (the feeling and the words of the description that named
// it, in order) or null when no feeling is named. A feeling's own name or id always counts. The feeling named by the
// most words wins; a tie goes to the one named first. Happy and sad together (also tender or hopeful with sad) read
// as bittersweet.
export function readMood(text) {
  const plain = String(text ?? "").slice(0, MAX_DESCRIPTION).toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const tokens = [...plain.matchAll(/[\p{L}']+/gu)].map(m => ({ word: m[0], at: m.index, end: m.index + m[0].length }));
  const found = new Map(); // id -> {count, first, words}
  const note = (mood, word, at) => {
    const f = found.get(mood.id) ?? { count: 0, first: at, words: [] };
    f.count++; f.first = Math.min(f.first, at); if (!f.words.some(w => w.word === word)) f.words.push({ word, at });
    found.set(mood.id, f);
  };
  // Listed phrases first ("end of summer", "bitter sweet"), and a listed word that ends with a space, which is that
  // word alone ("miss "): their words are then not counted again on their own, for this feeling or another.
  const used = new Set();
  const phrases = new Map();
  for (const m of MOODS) for (const w of m.words) {
    if (!w.includes(" ")) continue;
    const parts = w.trim().split(" ");
    for (let i = 0; i + parts.length <= tokens.length; i++) {
      if (!parts.every((x, k) => tokens[i + k].word === x && !used.has(i + k))) continue;
      if (parts.length > 1 && CLAUSE_END.test(plain.slice(tokens[i].end, tokens[i + parts.length - 1].at))) continue;
      parts.forEach((_, k) => used.add(i + k));
      phrases.set(i, { mood: m, word: w.trim() });
    }
  }
  const wanting = (t, i) => /^(love|like)$/.test(t.word) &&
    [tokens[i - 1], tokens[i - 2]].some(start => start && WANTING_MODAL.test(plain.slice(start.at, t.at)));
  const startsClause = i => i === 0 || tokens[i - 1].word === "but" ||
    CLAUSE_END.test(plain.slice(tokens[i - 1].end, tokens[i].at));
  const skipsFeeling = (t, i) => (used.has(i) && !phrases.has(i)) || wanting(t, i);
  // An exact match ("brighter" is hopeful) wins over a shorter word with an ending ("bright" is joyful).
  const namedMood = (word, i) => phrases.get(i)?.mood ??
    MOODS.find(m => word === m.id || word === m.name.toLowerCase() || m.words.includes(word)) ??
    MOODS.find(m => m.words.some(w => !w.includes(" ") && wordMatches(word, w)));
  const hasNearbyFeeling = i => {
    for (let next = i + 1; next <= i + 2 && next < tokens.length; next++) {
      const t = tokens[next];
      if (startsClause(next) || t.word === "but") break;
      if (!skipsFeeling(t, next) && namedMood(t.word, next)) return true;
    }
    return false;
  };
  // A negation turns any feeling within two words in its clause. Filler words and skipped verbs
  // let it reach farther to the first feeling.
  let lastNeg = null;
  let negation = false;
  let requestNo = null; // the last "no" read as introducing a request
  tokens.forEach((t, i) => {
    const clauseStart = startsClause(i);
    if (clauseStart || t.word === "but") {
      lastNeg = null;
      negation = false;
    }
    if (NEGATIONS.has(t.word)) {
      // A clause-initial "no" can introduce a request, as in "no make it happy"; so can a "no" repeating it ("no no ...").
      if (t.word === "no" && (clauseStart || requestNo === i - 1) && !hasNearbyFeeling(i)) {
        requestNo = i;
        return;
      }
      lastNeg = i;
      negation = true;
      return;
    }
    if (skipsFeeling(t, i) || (negation && NEGATED_VERBS.has(t.word))) return;
    const named = namedMood(t.word, i);
    if (!named) {
      if (!NEGATION_SKIPS.has(t.word)) negation = false;
      return;
    }
    const withinTwoWords = lastNeg !== null && i - lastNeg <= 2;
    if (!negation && !withinTwoWords) {
      note(named, phrases.get(i)?.word ?? t.word, t.at);
      lastNeg = null;
    }
    negation = false;
  });
  if (!found.size) return null;
  for (const [pair, to] of MIXES) {
    if (pair.every(id => found.has(id))) {
      return { mood: moodById(to), words: inOrder([to, ...pair].flatMap(id => found.get(id)?.words ?? [])) };
    }
  }
  const [id, best] = [...found.entries()].sort((a, b) => b[1].count - a[1].count || a[1].first - b[1].first)[0];
  return { mood: moodById(id), words: inOrder(best.words) };
}

// True when the drums are exactly a starter beat as Tandem writes it (any groove, a whole number of bars, from any bar
// line): those are Tandem's to replace. Fills, a kept beat or one moved hit make them the person's.
// grooveHits stops at the longest a song can be, so a long slow beat ends inside a bar: the bars are counted up, and
// the hits must still be exactly what grooveHits writes for them.
// grooveHits rounds its times to the microsecond, so a starter beat read back matches to well under one; a hit moved
// by even a millisecond is the person's.
const STARTER_EPS = 5e-7;
export function isStarterBeat(drums, { bpm, from = 0 }) {
  if (!Array.isArray(drums) || !drums.length) return false;
  for (const g of GROOVES) {
    const perBar = Object.values(g.bar).reduce((n, beats) => n + beats.length, 0), bars = Math.ceil(drums.length / perBar);
    let hits;
    try { hits = grooveHits(g.id, { bpm, bars, from }); } catch { continue; }
    if (hits.length === drums.length && hits.every((h, i) => h.k === drums[i].k && Math.abs(h.t - drums[i].t) < STARTER_EPS)) return true;
  }
  return false;
}

const label = id => VOICES[id]?.label ?? id;
const lower = s => s ? s[0].toLowerCase() + s.slice(1) : s;

// The changes a feeling makes to the project, and the report of what it did, one line each, in plain words.
// project: the studio state. key: the key menu's choice ({tonic, mode}) or null for the melody's. bars: how many bars a
// starter beat covers (the studio's beatBars), from: the bar line it starts on (bars.js barOrigin without the drums).
// Returns {changes, report}; changes holds only the fields that change (Object.assign it inside one edit).
// shape (MOOD.2): what the chat's set_feel action asked for on top of the feeling (shapeMood); null for the feeling as listed.
// starter: the caller knows the drums are a starter beat although they do not read as one now (a reply that changed
// the tempo first, actions.js applyActions).
export function moodChanges(project, id, { key = null, bars = 4, from = 0, shape = null, starter = false } = {}) {
  const listed = moodById(id);
  if (!listed) throw Error("Choose a feeling first.");
  const m = shapeMood(listed, shape);
  const p = project ?? {}, changes = {}, report = [];
  // The chords: made again in the feeling's way over the tune, in the key menu's key.
  // The beat first: only over no drums or Tandem's own starter beat. The chords are then made over the drums the
  // song ends up with, so both are on one bar grid (a starter beat left at an old tempo marks no bars).
  const drums = p.drums ?? [], ours = !drums.length || starter === true || isStarterBeat(drums, { bpm: p.bpm, from });
  const g = m.groove ? grooveById(m.groove) : null;
  if (ours && g) changes.drums = grooveHits(g.id, { bpm: p.bpm, bars, from });
  else if (ours && drums.length) changes.drums = [];
  if ((p.notes?.length ?? 0) > 0) {
    const h = generateHarmony({ ...p, drums: changes.drums ?? drums }, { style: "chords", key, feel: m.harmony });
    changes.harmony = h.notes;
    changes.harmony_instrument = m.instruments.harmony;
    report.push({ part: "chords", text: "Chords in " + keyLabel(h.key) + ": " + lower(chordWords(m)) + ", on " + lower(label(m.instruments.harmony)) });
  } else {
    report.push({ part: "chords", text: "No chords yet: sing or hum a tune first, then choose the feeling again" });
  }
  // The melody's instrument; its notes are never touched.
  if (p.instrument !== m.instruments.melody) changes.instrument = m.instruments.melody;
  report.push({ part: "melody", text: "Your tune on " + lower(label(m.instruments.melody)) + ", its notes as you sang them" });
  if (g) {
    if (ours) {
      report.push({ part: "beat", text: "A " + lower(g.name) + " beat" + (m.drums < -6 ? ", played softly" : m.drums > 0 ? ", played hard" : "") });
    } else {
      report.push({ part: "beat", text: "Your own beat stays as it is" });
    }
  } else if (ours) {
    report.push({ part: "beat", text: "No drums: this feeling sits better without a beat" });
  } else {
    report.push({ part: "beat", text: "Your own beat stays as it is; this feeling often goes without drums, which you can mute in Sound" });
  }
  // The mix: the drums' level and the room on the voice.
  let mix = p.mix ?? {};
  // A beat the person made keeps its level too, unless the chat's shape names one.
  const level = ours || shape?.drums_level != null;
  if (level && channel(p, "drums").level !== m.drums) mix = setChannel(mix, "drums", { level: m.drums });
  if (channel(p, "voice").room !== m.room) mix = setChannel(mix, "voice", { room: m.room });
  if (mix !== (p.mix ?? {})) changes.mix = mix;
  report.push({ part: "sound", text: (level ? "Drums at " + levelText(m.drums) + ", room" : "Room") + " on your voice " + lower(roomText(m.room)) });
  // The speed is said, never changed.
  const [lo, hi] = m.tempo, bpm = Math.round(p.bpm ?? 100);
  if (bpm < lo || bpm > hi) {
    report.push({ part: "speed", text: m.name + " songs are often " + lo + " to " + hi + " beats a minute; yours is " + bpm +
      ". Tandem leaves the speed to you (Timing)" });
  }
  return { changes, report };
}

// MOOD.2: a feeling shaped by the chat's set_feel action. The feeling gives the chord leaning (which chords, and how they
// move); the shape may change how the chords are voiced (`chords`), how often they are struck (`strum`),
// the two instruments, the starter beat (`beat`, "none" for no drums), the drums' level in dB and the room on
// the voice. Every field is optional and each is one of the values below or a number in range; anything else is an error
// (tandem_backend.py validates the same lists from actions.json before the studio sees the action).
export const SHAPE_FIELDS = Object.freeze(["chords", "strum", "melody_instrument", "chords_instrument", "beat", "drums_level", "room"]);
export const BEAT_CHOICES = Object.freeze(["none", ...GROOVES.map(g => g.id)]);
export function cleanShape(shape) {
  if (shape == null) return null;
  if (typeof shape !== "object" || Array.isArray(shape)) throw Error("A feeling's shape is a set of choices.");
  const out = {}, choice = (field, list) => {
    if (shape[field] == null) return;
    if (!list.includes(shape[field])) throw Error(`There is no ${field.replace("_", " ")} called ${shape[field]}.`);
    out[field] = shape[field];
  }, number = (field, lo, hi, step) => {
    if (shape[field] == null) return;
    const v = shape[field];
    if (typeof v !== "number" || !Number.isFinite(v) || v < lo || v > hi) throw Error(`The ${field.replace("_", " ")} is ${lo} to ${hi}.`);
    out[field] = Math.round(Math.round(v / step) * step * 100) / 100;
  };
  choice("chords", VOICINGS); choice("strum", Object.keys(RHYTHMS));
  choice("melody_instrument", INSTRUMENTS); choice("chords_instrument", INSTRUMENTS); choice("beat", BEAT_CHOICES);
  number("drums_level", -30, 6, 0.5); number("room", 0, 1, 0.05);
  return Object.keys(out).length ? out : null;
}
// The feeling with the shape's choices in place of its own; the feeling itself when there is no shape.
export function shapeMood(m, shape) {
  const s = cleanShape(shape);
  if (!s) return m;
  return {
    ...m,
    harmony: { ...m.harmony, voicing: s.chords ?? m.harmony.voicing, rhythm: s.strum ?? m.harmony.rhythm },
    instruments: { melody: s.melody_instrument ?? m.instruments.melody, harmony: s.chords_instrument ?? m.instruments.harmony },
    groove: s.beat == null ? m.groove : s.beat === "none" ? null : s.beat,
    drums: s.drums_level ?? m.drums, room: s.room ?? m.room,
  };
}

// How the feeling's chords move, from its harmony choices, in a few words.
export function chordWords(m) {
  const h = m.harmony;
  const strike = { bar: "held a whole bar", half: "struck twice a bar", beats: "on every beat" }[h.rhythm];
  const shape = { triad: "plain chords", seventh: "seventh chords", power: "power chords", open: "open chords" }[h.voicing];
  return shape[0].toUpperCase() + shape.slice(1) + " " + strike;
}

// Checks the table against the other modules' lists (also run by the Node tests).
export function checkMoods() {
  const grooves = GROOVES.map(g => g.id), seen = new Map();
  for (const m of MOODS) {
    if (!INSTRUMENTS.includes(m.instruments.melody) || !INSTRUMENTS.includes(m.instruments.harmony)) throw Error(`${m.id}: unknown instrument`);
    if (m.groove !== null && !grooves.includes(m.groove)) throw Error(`${m.id}: unknown groove`);
    const h = m.harmony;
    if (!VOICINGS.includes(h.voicing) || !(h.rhythm in RHYTHMS) || !BASS_PATTERNS.includes(h.bass)) throw Error(`${m.id}: unknown harmony style`);
    if (!Object.keys(h.moves).every(k => k.split(">").length === 2 && k.split(">").every(r => ROMANS.includes(r))) || !(h.stay > 0) || !(h.split > 0)) throw Error(`${m.id}: unknown chord moves`);
    if (!Object.keys(h.prior).every(k => [0, 2, 3, 4, 5, 7, 8, 9, 10].includes(Number(k)))) throw Error(`${m.id}: a prior off the scale degrees`);
    if (!(m.drums >= -30 && m.drums <= 6 && m.drums * 2 === Math.round(m.drums * 2))) throw Error(`${m.id}: a drums level the mixer cannot show`);
    if (!(m.room >= 0 && m.room <= 1 && Math.round(m.room * 20) === m.room * 20)) throw Error(`${m.id}: a room the slider cannot show`);
    const [lo, hi] = m.tempo;
    if (!(lo >= 45 && hi <= 220 && lo < hi)) throw Error(`${m.id}: tempo range outside 45..220`);
    for (const w of m.words) {
      if (w !== w.toLowerCase() || w.trim().length < 3) throw Error(`${m.id}: word "${w}" must be lower case and at least 3 letters`);
      if (seen.has(w)) throw Error(`"${w}" names both ${seen.get(w)} and ${m.id}`);
      seen.set(w, m.id);
    }
  }
  return true;
}
