// MOOD.1: mood.js, a feeling read from a description and the arrangement made to suit it.
import test from "node:test";
import assert from "node:assert/strict";
import { MOODS, MOOD_IDS, MAX_DESCRIPTION, moodById, readMood, wordMatches, isStarterBeat, moodChanges, chordWords, checkMoods, cleanShape, shapeMood, SHAPE_FIELDS, BEAT_CHOICES } from "../mood.js";
import { generateHarmony } from "../harmony.js";
import { grooveHits, withFills } from "../beats.js";
import { channel } from "../mixer.js";

const tune = (bpm = 100) => ({
  bpm, instrument: "piano", harmony_instrument: "piano", melody_locked: true, harmony: [], drums: [], mix: {},
  notes: [60, 62, 64, 65, 67, 65, 64, 62, 60, 64, 67, 72, 71, 67, 64, 60].map((m, i) => ({ m, t: i * 0.6, d: 0.55 })),
});

test("the table agrees with the instruments, grooves, harmony styles and mixer, and no word names two feelings", () => {
  assert.equal(checkMoods(), true);
  assert.deepEqual(MOOD_IDS, ["joyful", "hopeful", "calm", "tender", "bittersweet", "sad", "tense", "angry", "dreamy", "triumphant"]);
  assert.ok(Object.isFrozen(MOODS) && MOODS.every(m => Object.isFrozen(m) && Object.isFrozen(m.harmony) && Object.isFrozen(m.harmony.prior)));
  assert.equal(moodById(null), null);
  assert.equal(moodById("sad").name, "Sad");
  assert.throws(() => moodById("grumpy"), /no feeling called grumpy/);
});

test("a description is read into the feeling its words name", () => {
  const read = t => readMood(t)?.mood.id ?? null;
  assert.equal(read("bittersweet, like the end of summer"), "bittersweet");
  assert.deepEqual(readMood("bittersweet, like the end of summer").words, ["bittersweet", "end of summer"]);
  assert.equal(read("I want it to feel happy"), "joyful");
  assert.equal(read("Melancholy and lonely"), "sad");
  assert.equal(read("a heroic anthem"), "triumphant");
  assert.equal(read("restless and anxious"), "tense");
  assert.equal(read("Dreamy, like a starry night"), "dreamy");
  assert.equal(read("calm"), "calm");
  assert.equal(read("Triumphant"), "triumphant", "a feeling's own name");
  assert.equal(read("I miss you"), "bittersweet");
  for (const m of MOODS) assert.equal(read(m.name), m.id, m.name);
});

test("no feeling in the words reads as none, and a turned word is not counted", () => {
  assert.equal(readMood(""), null);
  assert.equal(readMood(null), null);
  assert.equal(readMood("something with guitars"), null);
  assert.equal(readMood("not sad"), null);
  assert.equal(readMood("never happy"), null);
  assert.equal(readMood("not sad at all, joyful").mood.id, "joyful");
  assert.equal(readMood("never angry, just calm").mood.id, "calm");
  // A negation ends with its clause: what comes after the comma, the full stop or "but" is asked for.
  assert.equal(readMood("Not angry. Calm.").mood.id, "calm");
  assert.equal(readMood("not sad but hopeful").mood.id, "hopeful");
  assert.equal(readMood("not happy - sad").mood.id, "sad");
  assert.equal(readMood("not very sad"), null, "one word between is still turned");
  assert.equal(readMood("without the end of summer"), null, "a turned phrase");
  assert.equal(readMood("x".repeat(MAX_DESCRIPTION) + " sad"), null, "only the first " + MAX_DESCRIPTION + " characters are read");
});

test("a negation reaches past filler words in its clause", () => {
  assert.equal(readMood("I don't want it sad"), null);
  assert.equal(readMood("not at all sad"), null);
  // The negation ends at the feeling it turned, so a later feeling in the clause is heard.
  assert.equal(readMood("not at all sad happy")?.mood.id, "joyful");
  assert.equal(readMood("I don't want it to sound too sad"), null);
  assert.equal(readMood("I don't want it sad, I want it happy").mood.id, "joyful");
  assert.equal(readMood("I don't want it, sad is fine").mood.id, "sad");
  assert.equal(readMood("I don't want it but sad is fine").mood.id, "sad");
  assert.equal(readMood("not sad and happy").mood.id, "joyful");
  assert.equal(readMood("not at all bitter sweet and calm").mood.id, "calm");
  assert.equal(readMood("without the piano in the first verse sad").mood.id, "sad");
  assert.equal(readMood("I don't think I'd really love it sad"), null);
});

test("a negation reaches any feeling one or two words away in its clause", () => {
  for (const description of [
    "no more sad songs",
    "no more angry songs",
    "no longer sad",
    "not that sad",
    "not another sad song",
    "without sounding sad",
    "no real sadness",
    "nothing more sad",
    "never again sad",
    "not anymore sad",
    "not something sad",
    "not sad happy",
    "no happy upbeat songs",
    "no slow sad songs",
  ]) {
    assert.equal(readMood(description), null, description);
  }
  assert.equal(readMood("not sad, happy")?.mood.id, "joyful");
  assert.equal(readMood("no calm happy songs, make it angry")?.mood.id, "angry");
  assert.equal(readMood("not really, sad")?.mood.id, "sad");
});

test("a negated part of the arrangement does not turn the feeling after it", () => {
  for (const [description, mood] of [
    ["something without drums that feels calm", "calm"],
    ["no drums and calm", "calm"],
    ["a song with no vocals that feels hopeful", "hopeful"],
    ["less drums more joy", "joyful"],
    ["never stop being happy", "joyful"],
  ]) {
    assert.equal(readMood(description)?.mood.id ?? null, mood, description);
  }
});

test("a negation reaches past liking and needing verbs to the feeling", () => {
  for (const description of [
    "I don't like sad songs",
    "I don't love sad songs",
    "I don't enjoy sad songs",
    "I do not like sad songs",
    "we don't like sad",
    "I don't need sad",
    "he never likes sad songs",
    "he never loves sad songs",
    "he never enjoys sad songs",
    "he never needs sad songs",
    // The feeling three or more words past the negation, so only skipping the verb reaches it.
    "I don't like it too sad",
    "I don't love it so sad",
    "we never need it really sad",
    "I don't enjoy it too sad",
  ]) {
    assert.equal(readMood(description), null, description);
  }
});

test("a bare no at the start of a clause can introduce a request", () => {
  for (const description of [
    "no I want it happy",
    "no make it happy",
    "no we want it happy",
    "actually, no make it happy",
    "no just make it happy",
    "no it needs to be happy",
    "no I'd love it happy",
    "no no make it happy",
    "no no no, make it happy",
  ]) {
    assert.equal(readMood(description)?.mood.id, "joyful", description);
  }
  assert.equal(readMood("no happy songs"), null);
  assert.equal(readMood("no sad songs"), null);
  assert.equal(readMood("no, not sad"), null);
  assert.equal(readMood("no more bitter sweet songs"), null);
  assert.equal(readMood("no no sad songs"), null);
});

test("love and like after a modal ask for a feeling", () => {
  assert.equal(readMood("I'd love it happy").mood.id, "joyful");
  assert.equal(readMood("I'd love a sad song").mood.id, "sad");
  assert.equal(readMood("I would love it to feel sad").mood.id, "sad");
  assert.equal(readMood("we'd really love something calm").mood.id, "calm");
  assert.equal(readMood("I would so love a calm song").mood.id, "calm");
  assert.equal(readMood("I should love a sad song").mood.id, "sad");
  assert.equal(readMood("I'd like a sad song").mood.id, "sad");
  assert.equal(readMood("I’d love a song"), null);
  assert.equal(readMood("a love song").mood.id, "tender");
  assert.equal(readMood("full of love").mood.id, "tender");
  assert.equal(readMood("tender and loving").mood.id, "tender");
  assert.equal(readMood("if I could, love would fill the song").mood.id, "tender");
  assert.equal(readMood("I would. Love is the theme.").mood.id, "tender");
});

test("a short listed word matches itself and its endings, not a longer word that starts with it", () => {
  assert.ok(wordMatches("funny", "fun") && wordMatches("fun", "fun"));
  assert.ok(!wordMatches("funeral", "fun"));
  assert.ok(wordMatches("restful", "rest") && !wordMatches("restless", "rest"));
  assert.ok(!wordMatches("made", "mad") && !wordMatches("window", "win"));
  assert.ok(wordMatches("melancholic", "melanchol"), "a stem of six letters or more is a prefix");
  assert.equal(readMood("a funeral").mood.id, "sad");
  assert.equal(readMood("I made a window"), null);
});

test("listed phrases stay within a clause and accept a hyphen or space between words", () => {
  for (const text of ["not bitter, sweet", "Not bitter. Sweet."]) assert.equal(readMood(text)?.mood.id, "tender", text);
  for (const text of ["bitter-sweet", "bitter sweet"]) assert.equal(readMood(text)?.mood.id, "bittersweet", text);
});

test("the feeling named most wins, a tie goes to the first, and happy with sad is bittersweet", () => {
  assert.equal(readMood("angry, furious, a little sad").mood.id, "angry");
  assert.equal(readMood("calm then angry").mood.id, "calm");
  assert.equal(readMood("angry then calm").mood.id, "angry");
  // A listed phrase is read before its words: "bitter" alone is angry and "sweet" tender, together they are bittersweet.
  assert.equal(readMood("bitter sweet").mood.id, "bittersweet");
  assert.deepEqual(readMood("bitter sweet").words, ["bitter sweet"]);
  assert.equal(readMood("bitter").mood.id, "angry");
  assert.equal(readMood("Letting go, and a little hopeful").mood.id, "bittersweet", "the phrase is named first");
  const mixed = readMood("happy but sad");
  assert.equal(mixed.mood.id, "bittersweet");
  assert.deepEqual(mixed.words, ["happy", "sad"]);
});

test("a feeling makes the chords again in its way, in the key given, and never changes the melody or the speed", () => {
  const p = tune(), before = JSON.stringify(p);
  for (const m of MOODS) {
    const { changes, report } = moodChanges(p, m.id, { bars: 4 });
    assert.equal(JSON.stringify(p), before, m.id + ": the project is not changed in place");
    assert.ok(!("notes" in changes) && !("bpm" in changes) && !("melody_locked" in changes), m.id);
    assert.deepEqual(changes.harmony, generateHarmony(p, { style: "chords", feel: m.harmony }).notes, m.id);
    assert.equal(changes.harmony_instrument, m.instruments.harmony);
    assert.equal(changes.instrument ?? p.instrument, m.instruments.melody);
    assert.deepEqual(report.map(r => r.part).slice(0, 4), ["chords", "melody", "beat", "sound"]);
    assert.ok(report[0].text.includes(chordWords(m).toLowerCase()), report[0].text);
  }
  const key = { tonic: 9, mode: "minor" };
  assert.deepEqual(moodChanges(p, "sad", { key }).changes.harmony, generateHarmony(p, { style: "chords", key, feel: moodById("sad").harmony }).notes);
  assert.match(moodChanges(p, "sad", { key }).report[0].text, /^Chords in A minor/);
  assert.notDeepEqual(moodChanges(p, "sad").changes.harmony, moodChanges(p, "joyful").changes.harmony, "feelings choose different chords");
  assert.throws(() => moodChanges(p, null), /Choose a feeling/);
});

test("without a tune there are no chords, and the report says so", () => {
  const { changes, report } = moodChanges({ ...tune(), notes: [] }, "joyful", { bars: 4 });
  assert.ok(!("harmony" in changes) && !("harmony_instrument" in changes));
  assert.match(report[0].text, /^No chords yet/);
  assert.equal(changes.drums.length, grooveHits("straight", { bpm: 100, bars: 4 }).length);
});

test("the beat: a starter beat over no drums or Tandem's own, none for a quiet feeling, and the person's beat always stays", () => {
  const p = tune();
  const joyful = moodChanges(p, "joyful", { bars: 8, from: 0.3 });
  assert.deepEqual(joyful.changes.drums, grooveHits("straight", { bpm: 100, bars: 8, from: 0.3 }));
  assert.ok(!("drums" in moodChanges(p, "sad").changes), "no drums and none wanted: nothing to change");
  // Tandem's own starter beat is replaced, or taken away for a feeling without drums.
  const withBeat = { ...p, drums: joyful.changes.drums };
  assert.ok(isStarterBeat(withBeat.drums, { bpm: 100, from: 0.3 }));
  assert.deepEqual(moodChanges(withBeat, "tender", { bars: 8, from: 0.3 }).changes.drums, grooveHits("halftime", { bpm: 100, bars: 8, from: 0.3 }));
  assert.deepEqual(moodChanges(withBeat, "calm", { bars: 8, from: 0.3 }).changes.drums, []);
  // A beat the person made: one hit of their own, or fills on a starter beat.
  const own = { ...p, drums: [{ k: "kick", t: 0 }, { k: "snare", t: 0.61 }, { k: "kick", t: 1.3 }] };
  for (const id of ["joyful", "calm"]) {
    const r = moodChanges(own, id, { bars: 4 });
    assert.ok(!("drums" in r.changes), id);
    assert.match(r.report[2].text, /^Your own beat stays as it is/);
    assert.ok(!("mix" in r.changes) || r.changes.mix.drums === undefined, "its level stays too");
    assert.match(r.report[3].text, /^Room on your voice/);
  }
  // The chat's shape may still name a level for it.
  assert.equal(channel({ ...own, ...moodChanges(own, "joyful", { bars: 4, shape: { drums_level: -12 } }).changes }, "drums").level, -12);
  const filled = { ...p, drums: withFills(grooveHits("straight", { bpm: 100, bars: 8 }), "build", { bpm: 100 }).drums };
  assert.ok(!isStarterBeat(filled.drums, { bpm: 100, from: 0 }));
  assert.ok(!isStarterBeat([], { bpm: 100 }));
  // One hit of a whole starter beat moved by a millisecond makes it the person's: it stays, hit for hit.
  const nudged = grooveHits("straight", { bpm: 100, bars: 4 }).map(h => h.t === 0.3 ? { ...h, t: 0.301 } : h);
  assert.equal(nudged.filter(h => h.t === 0.301).length, 1);
  assert.ok(!isStarterBeat(nudged, { bpm: 100, from: 0 }));
  for (const id of ["calm", "joyful", "tender"]) assert.ok(!("drums" in moodChanges({ ...p, drums: nudged }, id, { bars: 4 }).changes), id);
  // A starter beat at a speed whose times do not fall on milliseconds is still Tandem's own.
  assert.ok(isStarterBeat(grooveHits("shuffle", { bpm: 97, bars: 3, from: 0.123457 }), { bpm: 97, from: 0.123457 }));
});

test("the mix: the drums' level and the room on the voice, only when they differ, other channels kept", () => {
  const p = { ...tune(), mix: { melody: { level: -3 } } };
  const { changes } = moodChanges(p, "tender", { bars: 4 });
  const after = { ...p, ...changes };
  assert.equal(channel(after, "drums").level, -10);
  assert.equal(channel(after, "voice").room, 0.35);
  assert.equal(channel(after, "melody").level, -3);
  assert.ok(!("mix" in moodChanges(after, "tender", { bars: 4 }).changes), "the same feeling again leaves the mix");
});

test("the speed is said when it is outside the feeling's range, and never changed", () => {
  const fast = moodChanges(tune(150), "sad"), slow = moodChanges(tune(70), "sad");
  assert.match(fast.report.at(-1).text, /^Sad songs are often 55 to 85 beats a minute; yours is 150\. Tandem leaves the speed to you/);
  assert.equal(fast.report.at(-1).part, "speed");
  assert.ok(slow.report.every(r => r.part !== "speed"));
});

test("hedge words name no feeling, more negations turn a word, and a phrase's words are not counted again", () => {
  assert.equal(readMood("kind of angry").mood.id, "angry");
  assert.equal(readMood("still sad").mood.id, "sad");
  assert.equal(readMood("still angry").mood.id, "angry");
  assert.equal(readMood("kind of sad").mood.id, "sad");
  assert.equal(readMood("full of kindness").mood.id, "tender");
  for (const text of ["it wasn't sad", "it doesn't feel angry", "didn't want sad"]) assert.equal(readMood(text), null, text);
  // "bitter" alone is angry: counted again after the phrase, angry would have two words and win.
  const r = readMood("bitter sweet, furious");
  assert.equal(r.mood.id, "bittersweet");
  assert.deepEqual(r.words, ["bitter sweet"]);
});

test("MOOD.2: a shape replaces the feeling's own choices, keeps its chord leaning, and refuses what is not listed", () => {
  assert.equal(cleanShape(null), null);
  assert.equal(cleanShape({}), null);
  assert.deepEqual(cleanShape({ beat: "none", room: 0.33, drums_level: -7.3, other: 1 }), { beat: "none", drums_level: -7.5, room: 0.35 });
  assert.deepEqual(Object.keys(cleanShape({ room: 0, beat: "four", strum: "bar", chords: "open", melody_instrument: "flute", chords_instrument: "strings", drums_level: 0 })), SHAPE_FIELDS);
  assert.deepEqual(BEAT_CHOICES, ["none", "straight", "halftime", "shuffle", "four"]);
  // The chords part a feeling makes has no bass line, so a shape has no bass choice: one sent anyway is left out.
  assert.ok(!SHAPE_FIELDS.includes("bass"));
  assert.equal(cleanShape({ bass: "walk" }), null);
  for (const bad of [{ beat: "cowbell" }, { room: 2 }, { drums_level: "loud" }, { chords: "jazz" }, { melody_instrument: "kazoo" }, []]) {
    assert.throws(() => cleanShape(bad), JSON.stringify(bad));
  }
  const sad = moodById("sad"), shaped = shapeMood(sad, { chords: "seventh", beat: "halftime", room: 0.1 });
  assert.equal(shapeMood(sad, null), sad);
  assert.deepEqual(shaped.harmony.prior, sad.harmony.prior);
  assert.deepEqual(shaped.harmony.moves, sad.harmony.moves);
  assert.equal(shaped.harmony.voicing, "seventh");
  assert.equal(shaped.harmony.rhythm, sad.harmony.rhythm);
  assert.equal(shaped.groove, "halftime");
  assert.equal(shapeMood(moodById("joyful"), { beat: "none" }).groove, null);

  const p = tune(), plain = moodChanges(p, "sad", { bars: 4 });
  const made = moodChanges(p, "sad", { bars: 4, shape: { chords: "seventh", beat: "halftime", melody_instrument: "flute", chords_instrument: "organ", room: 0.1, drums_level: -3 } });
  assert.deepEqual(made.changes.harmony, generateHarmony(p, { style: "chords", feel: { ...sad.harmony, voicing: "seventh" } }).notes);
  assert.notDeepEqual(made.changes.harmony, plain.changes.harmony);
  assert.deepEqual(made.changes.drums, grooveHits("halftime", { bpm: 100, bars: 4 }));
  assert.equal(made.changes.instrument, "flute");
  assert.equal(made.changes.harmony_instrument, "organ");
  const after = { ...p, ...made.changes };
  assert.equal(channel(after, "voice").room, 0.1);
  assert.equal(channel(after, "drums").level, -3);
  assert.deepEqual(after.notes, p.notes);
  assert.equal(after.bpm, p.bpm);
  assert.deepEqual(moodChanges(p, "sad", { bars: 4, shape: {} }), plain);
  assert.throws(() => moodChanges(p, "sad", { shape: { beat: "cowbell" } }));
});

test("a starter beat cut off at the longest song is still Tandem's own, and one hit moved in it is not", () => {
  // At 45 BPM a bar is 5.33 s, so 113 bars run past the 600 s a song can be and grooveHits stops there.
  const clipped = grooveHits("straight", { bpm: 45, bars: 113 });
  assert.notEqual(clipped.length % 12, 0, "the last bar is cut");
  assert.ok(isStarterBeat(clipped, { bpm: 45 }));
  assert.ok(isStarterBeat(grooveHits("shuffle", { bpm: 45, bars: 200, from: 2 }), { bpm: 45, from: 2 }));
  const nudged = clipped.map((h, i) => i === 700 ? { ...h, t: h.t + 0.001 } : h);
  assert.ok(!isStarterBeat(nudged, { bpm: 45 }));
  // A whole beat with its last hit taken away is not a cut-off beat.
  assert.ok(!isStarterBeat(grooveHits("straight", { bpm: 100, bars: 4 }).slice(0, -1), { bpm: 100 }));
});

test("a word listed for one feeling is that feeling's, though a shorter word of another starts it", () => {
  assert.equal(readMood("bright").mood.id, "joyful");
  assert.equal(readMood("brighter").mood.id, "hopeful");
  assert.equal(readMood("make it brighter").mood.id, "hopeful");
  assert.equal(readMood("brightly").mood.id, "joyful");
});
