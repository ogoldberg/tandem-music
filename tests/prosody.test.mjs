import test from "node:test";
import assert from "node:assert/strict";
import { STRESS, wordStress, beatWeight, readProsody, prosodySummary, MARK_KINDS } from "../prosody.js";
import { assignLyrics } from "../lyrics.js";

// 120 bpm: a beat is 0.5 s, a sixteenth 0.125 s, a bar 2 s.
const N = (t, d, m = 64) => ({ m, t, d });
const read = (notes, lyrics, origin = 0, bpm = 120) => readProsody({ notes, lyrics, bpm, origin });
const kinds = r => r.marks.map(m => [m.syllable, m.kind]);

test("the word list is hand-made stress patterns, large enough, one stressed syllable in a longer word", () => {
  const words = Object.keys(STRESS);
  assert.ok(words.length >= 250, `${words.length} words`);
  for (const w of words) {
    const p = STRESS[w];
    assert.match(p, /^[01?]+$/, w);
    if (p.length > 1) assert.equal([...p].filter(c => c === "1").length, 1, w);
  }
  assert.equal(STRESS.beautiful, "100");
  assert.equal(STRESS.tomorrow, "010");
  assert.equal(STRESS.the, "0");
  assert.equal(STRESS.you, "?");
  assert.ok(Object.isFrozen(STRESS));
});

test("a listed word's stress follows its pattern, and a listed word typed as one piece takes its stress", () => {
  assert.deepEqual(wordStress(["beau", "ti", "ful"]), ["strong", "weak", "weak"]);
  assert.deepEqual(wordStress(["Ba", "NA", "na,"]), ["weak", "strong", "weak"]);
  assert.deepEqual(wordStress(["a", "way"]), ["weak", "strong"]);
  assert.deepEqual(wordStress(["beautiful"]), ["strong"]);
  assert.deepEqual(wordStress(["The"]), ["weak"]);
  assert.deepEqual(wordStress(["you"]), [null]);
  assert.deepEqual(wordStress(["Oh,"]), [null]);
  assert.deepEqual(wordStress(["I’m"]), [null]);
  // A one-syllable word not in the list is a content word.
  assert.deepEqual(wordStress(["star"]), ["strong"]);
});

test("a word not in the list takes the rule: suffixes, weak prefixes, else the first syllable", () => {
  assert.deepEqual(wordStress(["flor", "bit"]), ["strong", "weak"]);
  assert.deepEqual(wordStress(["re", "lax"]), ["weak", "strong"]);
  assert.deepEqual(wordStress(["be", "frump"]), ["weak", "strong"]);
  assert.deepEqual(wordStress(["lo", "co", "mo", "tion"]), ["weak", "weak", "strong", "weak"]);
  // -i-ty starts in its own piece: the piece before it is stressed.
  assert.deepEqual(wordStress(["cu", "ri", "os", "i", "ty"]), ["weak", "weak", "strong", "weak", "weak"]);
  // -ical starts inside "si": "mu" before it is stressed.
  assert.deepEqual(wordStress(["whim", "si", "cal"]), ["strong", "weak", "weak"]);
  assert.deepEqual(wordStress(["e", "lec", "trish", "ic"]), ["weak", "weak", "strong", "weak"]);
  // A suffix starting in the first piece leaves the rule to the prefix or the first syllable.
  assert.deepEqual(wordStress(["ic", "y"]), ["strong", "weak"]);
});

test("beat weights in 4/4 from the bar origin", () => {
  assert.deepEqual([0, 0.125, 0.25, 0.5, 1, 1.5, 2].map(t => beatWeight(t, 120)), [4, 0, 1, 2, 3, 2, 4]);
  assert.equal(beatWeight(0.25, 120, 0.25), 4);
  assert.equal(beatWeight(0, 120, 0.25), 1);
});

test("a stressed syllable on a weak beat while the word's unstressed one takes a stronger beat is marked, and set right it is not", () => {
  // beau on an off-beat eighth, short; ti on the downbeat of bar 2, held a beat; ful after.
  const wrong = [N(0.25, 0.2), N(2, 0.5), N(2.5, 0.4)];
  const r = read(wrong, "beau-ti-ful");
  assert.deepEqual(kinds(r), [["beau", "stress-weak-beat"]]);
  assert.equal(r.marks[0].note, 0);
  assert.equal(r.marks[0].word, "beautiful");
  assert.match(r.marks[0].reason, /"beautiful" is stressed on "beau", but "ti" falls on a stronger beat/);
  assert.equal(r.byNote[0], r.marks[0]);
  assert.deepEqual(r.byNote.slice(1), [null, null]);
  const right = [N(2, 0.5), N(2.5, 0.4), N(3, 0.4)];
  assert.deepEqual(read(right, "beau-ti-ful").marks, []);
});

test("notes as long as each other count as the same length, whatever the float rounding", () => {
  // At 100 bpm 0.81 - 0.45 is a hair more than 0.36: "a" and "way" are still as long as each other.
  const notes = [{ m: 60, t: 0, d: 0.36 }, { m: 64, t: 0.45, d: 0.36 }];
  assert.deepEqual(kinds(readProsody({ notes, lyrics: "a-way", bpm: 100 })), [["way", "stress-weak-beat"]]);
});

test("a stressed word between beats next to an unstressed one held on the beat is marked", () => {
  // "the" held on beat three, "sun" on the sixteenth after it.
  const notes = [N(1, 0.5), N(1.625, 0.25)];
  assert.deepEqual(kinds(read(notes, "the sun")), [["sun", "stress-weak-beat"]]);
  assert.match(read(notes, "the sun").marks[0].reason, /"sun" is stressed, but it falls between beats while "the" takes the beat/);
  // A shorter "the" on the beat does not take it.
  assert.deepEqual(read([N(1, 0.1), N(1.625, 0.25)], "the sun").marks, []);
});

test("a stressed syllable shorter and lower than the unstressed ones around it is marked", () => {
  // Off the downbeat, so the held unstressed words are not marked themselves.
  const notes = [N(0.5, 1, 67), N(1.5, 0.25, 60), N(2.5, 1, 67)];
  const r = read(notes, "in love of");
  assert.deepEqual(kinds(r), [["love", "stress-short-low"]]);
  // Not when one neighbour is lower.
  assert.deepEqual(read([N(0.5, 1, 67), N(1.5, 0.25, 60), N(2.5, 1, 59)], "in love of").marks, []);
});

test("an unstressed word held on the downbeat before a shorter stressed one is marked", () => {
  const r = read([N(0, 1), N(1, 0.25)], "the sun");
  assert.deepEqual(kinds(r), [["the", "weak-held-downbeat"]]);
  assert.match(r.marks[0].reason, /"the" is unstressed, but it is held on the downbeat/);
});

test("free words are never marked wherever they fall", () => {
  const notes = [N(0, 1), N(1, 0.25), N(1.625, 0.2), N(2, 1)];
  assert.deepEqual(read(notes, "you oh yeah I").marks, []);
  // Free words do not take a beat from a stressed word either.
  assert.deepEqual(read([N(1, 0.5), N(1.625, 0.25)], "you sun").marks, []);
});

test("a held syllable takes the held length, and a hold at the start leaves a note bare", () => {
  // "the" alone on the downbeat is half a beat; held over the next note it lasts a beat.
  assert.deepEqual(read([N(0, 0.25), N(0.5, 0.25), N(1, 0.25)], "the sun").marks, []);
  assert.deepEqual(kinds(read([N(0, 0.25), N(0.25, 0.25), N(1, 0.25)], "the _ sun")), [["the", "weak-held-downbeat"]]);
  // A hold with nothing before it leaves the first note bare: "the" goes on the second note.
  const r = read([N(0, 0.5), N(2, 1), N(3, 0.25)], "_ the sun");
  assert.deepEqual(kinds(r), [["the", "weak-held-downbeat"]]);
  assert.equal(r.marks[0].note, 1);
});

test("a token with no letters or digits is never marked and is not compared with its neighbours", () => {
  // The review's case: "the —" on the example's first two notes marks nothing.
  assert.deepEqual(read([N(0, 0.5), N(0.75, 0.125)], "the \u2014").marks, []);
  // "a" held on the downbeat before a short dash is not marked: the dash is not a stressed word.
  assert.deepEqual(read([N(0, 1), N(1, 0.25)], "a \u2014").marks, []);
  // The dash is not a neighbour: "the" held on the downbeat is still compared with "sun" after it.
  assert.deepEqual(kinds(read([N(0, 1), N(1, 0.25), N(1.5, 0.25)], "the \u2014 sun")), [["the", "weak-held-downbeat"]]);
  // The dash keeps its note, so the words after it are laid as before.
  const r = read([N(0, 0.25), N(0.5, 0.25), N(2, 1), N(3, 0.25)], "\u2014 ... the sun");
  assert.deepEqual(kinds(r), [["the", "weak-held-downbeat"]]);
  assert.equal(r.marks[0].note, 2);
  // A hold after a dash extends nothing: "the" stays half a beat, so it is not held on the downbeat
  // (held over the third note it would sound a beat and a half).
  assert.deepEqual(read([N(0, 0.25), N(0.25, 0.25), N(0.5, 0.5), N(2, 0.25)], "the \u2014 _ sun").marks, []);
  assert.deepEqual(kinds(read([N(0, 0.25), N(0.5, 0.5), N(2, 0.25)], "the _ sun")), [["the", "weak-held-downbeat"]]);
  // A dash typed as a piece of a word takes no syllable's stress from it.
  assert.deepEqual(wordStress(["\u2014", "sun"]), [null, "strong"]);
});

test("a held syllable's length is the time its notes sound, so a rest between them does not count", () => {
  // "the" sounds a quarter beat, rests, then is held a quarter beat more: half a beat in all, not a held downbeat.
  const notes = [{ m: 64, t: 0, d: 0.125 }, { m: 65, t: 2, d: 0.125 }, { m: 67, t: 2.25, d: 0.125 }];
  // ("sun" on an off-beat eighth after "the" on the downbeat is still marked, rightly.)
  assert.deepEqual(kinds(read(notes, "the _ sun")), [["sun", "stress-weak-beat"]]);
  // Notes that overlap count their shared time once: 0..0.3 and 0.2..0.5 sound for a beat.
  assert.deepEqual(kinds(read([N(0, 0.3), N(0.2, 0.3), N(1, 0.25)], "the _ sun")), [["the", "weak-held-downbeat"]]);
  assert.deepEqual(read([N(0, 0.3), N(0.25, 0.1), N(1, 0.25)], "the _ sun").marks, []);
});

test("the bar origin moves the beat positions", () => {
  const notes = [N(0.25, 0.2), N(2, 0.5), N(2.5, 0.4)];
  assert.equal(read(notes, "beau-ti-ful").marks.length, 1);
  // With the bar starting at 0.25 s, beau is on the downbeat.
  assert.deepEqual(read(notes, "beau-ti-ful", 0.25).marks, []);
});

test("the mark is on the note that carries the syllable, the one assignLyrics puts it on", () => {
  // A chord on the first onset: the syllable is on its highest note, which is listed second.
  const notes = [N(0.25, 0.2, 60), N(0.25, 0.2, 67), N(2, 0.5), N(2.5, 0.4)];
  const r = read(notes, "beau-ti-ful");
  const laid = assignLyrics(notes, "beau-ti-ful", 120).byNote;
  assert.equal(r.marks[0].note, 1);
  assert.equal(laid[1].text, "beau");
  assert.equal(r.byNote[0], null);
});

test("no words, no tempo, no notes or a partly bad melody reads nothing or skips the bad notes", () => {
  const empty = { marks: [], byNote: [null, null] };
  assert.deepEqual(read([N(0, 1), N(1, 0.25)], ""), empty);
  assert.deepEqual(readProsody({ notes: [N(0, 1), N(1, 0.25)], lyrics: "the sun", bpm: 0 }), empty);
  assert.deepEqual(read([], "the sun"), { marks: [], byNote: [] });
  assert.deepEqual(readProsody(), { marks: [], byNote: [] });
  const r = read([N(0, 1), { m: 60, t: NaN, d: 1 }, N(1, 0.25)], "the sun");
  assert.deepEqual(kinds(r), [["the", "weak-held-downbeat"]]);
  assert.equal(r.byNote.length, 3);
  assert.ok(MARK_KINDS.includes(r.marks[0].kind));
});

test("the summary counts the marks", () => {
  assert.equal(prosodySummary({ marks: [] }), "");
  assert.equal(prosodySummary(read([N(0, 1), N(1, 0.25)], "the sun")), "1 syllable may be sung against its stress.");
  assert.equal(prosodySummary({ marks: [{}, {}] }), "2 syllables may be sung against their stress.");
});
