// The words and the tune agree (CRAFT.3). With words typed (LYR.1), each sung syllable's stress is
// set against where it falls in the bar, how long its note is and how high, and a syllable sung
// against its stress is marked with the reason. Nothing is scored and nothing in the project changes.
//
// The stress of a word comes from STRESS, a small English word list written for Tandem by hand from
// the words' usual dictionary stress (no third-party data; the multi-syllable entries were checked
// against CMUdict, which is not shipped, and agree with it but for "desire", kept as two sung
// syllables, de-sire), and for a word not in the list from a rule: a suffix such as -tion or -ity
// puts the stress on the syllable before it, a weak prefix such as be- or re- puts it on the second
// syllable, and otherwise the first syllable is stressed. A word of one syllable not
// in the list is a content word and stressed.
// DOM-free so Node tests import it directly.

import { syllables, onsets } from "./lyrics.js";

// One character a syllable: 1 stressed, 0 unstressed, ? free (either way; never marked).
const FUNCTION = "a an the and or but nor of to in on at by for from with as is am are was were be been do does did has have had can could will would shall should may might must if than it its it's 's 'm 're 'll 'd 've 'cause 'til till o' 'n";
const FREE = "i you me my mine we us our ours he him his she her hers they them their theirs your yours this that these those what who whom whose which why how when where so no not yes all now here there oh yeah ooh ah la na hey whoa then just still too some each both up out off down one i'm you're we're they're he's she's that's there's i'll you'll we'll i've you've i'd you'd don't can't won't ain't";
const WORDS = {
  "10": "after always angel baby better birthday blessing body borrow broken brother burning busy candle careful carry center chorus city closer coming corner country crazy darling daughter dancing dreamer ever every evening father feeling flower follow freedom future garden gentle golden gonna gotta wanna happy heaven holy honey hollow hungry hurry into island jealous journey kingdom ladder lady later laughter lightning little lonely lover lovely maybe midnight mirror moment money morning mother music magic tragic narrow nature never nothing number ocean only open other over paper party people perfect picture pretty promise quiet rainbow ready really reason river rolling running sadness secret shadow shining silence silver simple sister sleeping slowly someone something sometimes somewhere sorrow sorry spirit story stranger summer sunshine table tender thunder trouble under valley very waiting walking water weather window winter wonder worry yellow mama papa daddy sugar whiskey highway rhythm heartbeat twinkle diamond glory problem question answer letter mountain station ticket travel cover dinner doctor engine fever final handsome heavy hidden honest human hunger kitchen knowledge lucky matter measure meadow minute needle orange pillow pocket poison power rescue robin rocket season second settle shoulder signal single soldier spider steady temple tiger treasure twenty wedding wicked woman women sunday monday friday jesus mary nowhere pity silly empty",
  "01": "about above across afraid again against ago alive alone along apart around asleep away awake because become before begin behind believe belong below beneath beside between beyond desire forget forgive inside today tonight until upon myself yourself himself herself itself themselves goodbye hello alright decide deny despair enough escape explain guitar instead july machine mistake police pretend receive regret release remain repeat return among without within belief arrive betray complain control defend depend describe design embrace ignore invite protect provide remind replace reply resist survive surprise",
  "010": "already amazing another forever together tomorrow remember surrender whatever whenever wherever believer devotion emotion forgotten horizon imagine banana piano potato tomato umbrella vanilla electric fantastic romantic delicious december november september october discover maria",
  "100": "beautiful finally anything anyone destiny different everything everyone family memory nobody somebody wonderful yesterday saturday holiday animal butterfly dangerous enemy energy everywhere fantasy harmony history innocent lullaby melody miracle mystery paradise photograph radio satellite telephone universe wonderland",
  "1000": "everybody anybody television",
  "001": "cigarette violin kangaroo afternoon understand disappear entertain guarantee tennessee",
  "0010": "revolution california mississippi",
  "0100": "america original impossible incredible",
  "00100": "unbelievable",
};

export const STRESS = Object.freeze(Object.assign(Object.create(null),
  Object.fromEntries([
    ...FUNCTION.split(" ").map(w => [w, "0"]),
    ...FREE.split(" ").map(w => [w, "?"]),
    ...Object.entries(WORDS).flatMap(([p, ws]) => ws.split(" ").map(w => [w, p])),
  ])));

// A suffix that pulls the stress onto the syllable before the one it starts in.
const SUFFIXES = ["tion", "sion", "cian", "tian", "ical", "ity", "ious", "eous", "ian", "ial", "ic"];
// A first syllable that is usually unstressed, so the second takes the stress.
const PREFIXES = new Set(["a", "be", "de", "re", "un", "in", "im", "con", "com", "ex", "pre", "pro", "per", "for", "to", "with", "es", "en", "em"]);

// A word or syllable without the punctuation around it; apostrophes inside it stay.
const bare = s => String(s ?? "").replace(/[‘’]/g, "'").replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, "");
// A token with no letters or digits (a dash, an ellipsis) is not a syllable: it keeps its note when
// the words are laid, but it has no stress, is never marked and is not compared with its neighbours.
const wordless = s => !/[\p{L}\p{N}]/u.test(String(s ?? ""));
const lookup = w => STRESS[w] ?? STRESS[w.replace(/^'+|'+$/g, "")];
const kind = c => (c === "1" ? "strong" : c === "0" ? "weak" : null);

// The stress of one typed word: "strong", "weak" or null (free) for each of its typed syllables.
export function wordStress(pieces) {
  const all = (Array.isArray(pieces) ? pieces : [pieces]).map(p => bare(p).toLowerCase());
  // A wordless piece has no stress; the word's stress is read from its other pieces.
  const real = all.map((p, i) => [p, i]).filter(([p]) => !wordless(p));
  if (real.length < all.length) {
    const out = all.map(() => null), inner = real.length ? wordStress(real.map(([p]) => p)) : [];
    real.forEach(([, i], k) => { out[i] = inner[k]; });
    return out;
  }
  const ps = all, n = ps.length;
  if (!n) return [];
  const pattern = lookup(ps.join(""));
  if (pattern && pattern.length === n) return [...pattern].map(kind);
  if (pattern && n === 1) return [pattern.includes("1") ? "strong" : pattern.includes("0") ? "weak" : null];
  if (n === 1) return ["strong"];
  let strong = 0;
  const word = ps.join(""), suffix = SUFFIXES.find(s => word.endsWith(s));
  // The piece the suffix starts in: the stress goes on the piece before it.
  let at = -1;
  if (suffix) {
    let from = word.length - suffix.length;
    for (let i = 0, end = 0; i < n; i++) { end += ps[i].length; if (from < end) { at = i; break; } }
  }
  if (at > 0) strong = at - 1;
  else if (PREFIXES.has(ps[0])) strong = 1;
  return ps.map((_, i) => (i === strong ? "strong" : "weak"));
}

// How strong a place in the 4/4 bar is: 4 on the downbeat, 3 on beat three, 2 on beats two and
// four, 1 on an off-beat eighth, 0 on a sixteenth.
export function beatWeight(t, bpm, origin = 0) {
  const pos = ((Math.round((t - origin) / (15 / bpm)) % 16) + 16) % 16;
  return pos === 0 ? 4 : pos === 8 ? 3 : pos % 4 === 0 ? 2 : pos % 2 === 0 ? 1 : 0;
}

export const MARK_KINDS = Object.freeze(["stress-weak-beat", "stress-short-low", "weak-held-downbeat"]);

// The syllables as sung, laid on the melody as lyrics.js assignLyrics lays them, each with its note,
// length in beats, height, beat weight and stress, then the marks. Returns
//   marks:  [{note, syllable, word, kind, reason}] in time order;
//   byNote: per note index, the mark on the note carrying the syllable, else null.
export function readProsody({ notes, lyrics, bpm, origin = 0 } = {}) {
  const list = Array.isArray(notes) ? notes : [];
  const byNote = list.map(() => null), none = { marks: [], byNote };
  if (!Number.isFinite(bpm) || bpm <= 0) return none;
  let tokens;
  try { tokens = syllables(lyrics); } catch { return none; }
  if (!tokens.length || !list.length) return none;
  const beat = 60 / bpm, start = Number.isFinite(origin) ? origin : 0;

  // Each token's word (its typed pieces) and stress.
  const info = tokens.map(() => null);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (tok.hold || (tok.syllabic !== "begin" && tok.syllabic !== "single")) continue;
    const idx = [i];
    if (tok.syllabic === "begin")
      for (let j = i + 1; j < tokens.length && !tokens[j].hold && (tokens[j].syllabic === "middle" || tokens[j].syllabic === "end"); j++) {
        idx.push(j);
        if (tokens[j].syllabic === "end") break;
      }
    const stress = wordStress(idx.map(j => tokens[j].text));
    const word = { text: idx.map(j => bare(tokens[j].text)).join(""), id: i };
    idx.forEach((j, k) => { info[j] = { word, stress: stress[k] }; });
  }

  const sung = [], ons = onsets(list, bpm);
  let last = null;
  for (let k = 0; k < tokens.length && k < ons.length; k++) {
    const tok = tokens[k], n = list[ons[k].note];
    if (tok.hold) { if (last) last.spans.push([n.t, n.t + n.d]); continue; }
    // A wordless token keeps its note but is not sung, and a hold after it extends nothing.
    if (wordless(tok.text)) { last = null; continue; }
    // A middle or end typed with no begin before it is its own word.
    const w = info[k] ?? { word: { text: bare(tok.text), id: k }, stress: wordStress([tok.text])[0] };
    last = { text: bare(tok.text), word: w.word, stress: w.stress, note: ons[k].note, t: n.t, spans: [[n.t, n.t + n.d]], height: n.m, weight: beatWeight(n.t, bpm, start) };
    sung.push(last);
  }
  // A syllable's length is the time its notes sound: a rest between held notes is not counted, and
  // notes that overlap count their shared time once.
  const len = s => {
    let total = 0, upTo = -Infinity;
    for (const [a, b] of [...s.spans].sort((x, y) => x[0] - y[0])) {
      const from = Math.max(a, upTo);
      if (b > from) total += b - from;
      upTo = Math.max(upTo, b);
    }
    return total / beat;
  };
  // Lengths compare with a little room, so notes as long as each other count as the same length.
  const atLeast = (a, b) => a >= b - 1e-6;

  const marks = [];
  sung.forEach((s, i) => {
    const prev = sung[i - 1], next = sung[i + 1];
    let kindOf = null, reason = "";
    if (s.stress === "strong") {
      const mates = sung.filter(u => u !== s && u.word === s.word);
      const u = mates.filter(u => u.weight > s.weight && atLeast(len(u), len(s))).sort((a, b) => b.weight - a.weight)[0];
      if (u) {
        kindOf = "stress-weak-beat";
        reason = `"${s.word.text}" is stressed on "${s.text}", but "${u.text}" falls on a stronger beat.`;
      }
      if (!kindOf && s.weight <= 1) {
        const o = [prev, next].find(o => o && o.stress === "weak" && o.weight >= 3 && atLeast(len(o), len(s)));
        if (o) {
          kindOf = "stress-weak-beat";
          reason = `"${s.text}" is stressed, but it falls between beats while "${o.text}" takes the beat.`;
        }
      }
      if (!kindOf && prev && next && [prev, next].every(o => o.stress === "weak" && atLeast(len(o), 2 * len(s)) && o.height > s.height)) {
        kindOf = "stress-short-low";
        reason = `"${s.text}" is stressed, but its note is shorter and lower than the syllables around it.`;
      }
    } else if (s.stress === "weak" && s.weight === 4 && atLeast(len(s), 1) && next && next.stress === "strong" && !atLeast(len(next), len(s))) {
      kindOf = "weak-held-downbeat";
      reason = `"${s.text}" is unstressed, but it is held on the downbeat.`;
    }
    if (!kindOf) return;
    const mark = { note: s.note, syllable: s.text, word: s.word.text, kind: kindOf, reason };
    marks.push(mark);
    byNote[s.note] = mark;
  });
  return { marks, byNote };
}

// A line for the person, empty when nothing is sung against its stress.
export function prosodySummary(reading) {
  const n = reading?.marks?.length ?? 0;
  if (!n) return "";
  return n === 1 ? "1 syllable may be sung against its stress." : `${n} syllables may be sung against their stress.`;
}
