// AI.7: actions.json declares each chat action once; actions.js runs them and tandem_backend.py validates
// them. These tests check the browser side agrees with the registry and the server's name tables.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { HANDLERS, applyActions, feelingActions, songSummary, MAX_SUMMARY_CHORDS, chatBody, CHAT_BODY_MAX_BYTES, CHAT_LIMITS, craftSummary, CRAFT_LIMITS } from "../actions.js";
import { CHORD_QUALITIES, generateHarmony, readChords, chordName } from "../harmony.js";
import { KEY_NAMES } from "../contour.js";
import { GROOVES, grooveHits, barsToCover } from "../beats.js";
import { barOrigin } from "../bars.js";
import { GENRE_IDS, genreChanges, harmonyStyle } from "../genre.js";
import { MOODS, MOOD_IDS, moodById, moodChanges, cleanShape, SHAPE_FIELDS, BEAT_CHOICES } from "../mood.js";
import { VOICINGS, RHYTHMS } from "../genre.js";
import { INSTRUMENTS } from "../voices.js";
import { channel } from "../mixer.js";
import { readArrival } from "../arrival.js";
import { readHook } from "../hook.js";
const round = x => Math.round(x * 1000) / 1000;

const registry = JSON.parse(readFileSync(new URL("../actions.json", import.meta.url), "utf8"));
const backend = readFileSync(new URL("../tandem_backend.py", import.meta.url), "utf8");
const pyString = s => JSON.parse('"' + s + '"');

test("actions.js runs exactly the actions actions.json declares", () => {
  assert.deepEqual(Object.keys(HANDLERS), registry.actions.map(a => a.name));
  for (const a of registry.actions) {
    assert.ok(a.summary.startsWith(a.name + " "), a.name);
    assert.ok(a.description && a.params && a.parts, a.name);
  }
});

test("Make it feel takes only the first valid feeling from a reply", () => {
  const tempo = { type: "set_tempo", bpm: 80 };
  const calm = { type: "set_feel", feeling: "calm", room: 0.6 };
  assert.deepEqual(feelingActions([tempo]), []);
  assert.deepEqual(feelingActions([
    tempo, null, { type: "set_feel", feeling: "unknown" }, { ...calm, beat: "unknown" },
    calm, { type: "set_feel", feeling: "joyful" },
  ]), [calm]);
});

test("each handler changes the project as the chat always has", () => {
  const p = () => ({ bpm: 100, instrument: "piano", notes: [{ m: 60, t: 0, d: 1 }, { m: 95, t: 1, d: 1 }], drums: [{ k: "kick", t: 0 }] });
  const run = action => { const q = p(); assert.equal(applyActions(q, [action]), 1); return q; };
  assert.equal(run({ type: "set_tempo", bpm: 120 }).bpm, 120);
  assert.equal(run({ type: "set_instrument", instrument: "marimba" }).instrument, "marimba");
  assert.deepEqual(run({ type: "transpose", semitones: 3 }).notes.map(n => n.m), [63, 96]);
  assert.deepEqual(run({ type: "transpose", semitones: -30 }).notes.map(n => n.m), [36, 65]);
  assert.deepEqual(run({ type: "add_note", pitch: 72, start: 2, duration: 0.5 }).notes.at(-1), { m: 72, t: 2, d: 0.5 });
  assert.deepEqual(run({ type: "add_hit", drum: "hat", start: 0.5 }).drums.at(-1), { k: "hat", t: 0.5 });
  assert.deepEqual(run({ type: "remove_track", track: "melody" }).notes, []);
  const rhythm = run({ type: "remove_track", track: "rhythm" });
  assert.deepEqual([rhythm.drums, rhythm.notes.length], [[], 2]);
  assert.deepEqual(run({ type: "replace_notes", notes: [{ m: 70, t: 0, d: 1 }] }).notes, [{ m: 70, t: 0, d: 1 }]);
  assert.deepEqual(run({ type: "replace_drums", drums: [{ k: "snare", t: 1 }] }).drums, [{ k: "snare", t: 1 }]);
});

test("applyActions skips what the studio does not know, in order, and counts what ran", () => {
  const q = { bpm: 100, instrument: "piano", notes: [], drums: [] };
  assert.equal(applyActions(q, [{ type: "set_tempo", bpm: 90 }, { type: "execute_python" }, null, { type: "toString" }, { type: "set_tempo", bpm: 80 }]), 2);
  assert.equal(q.bpm, 80);
  assert.equal(applyActions(q, undefined), 0);
});

test("the server names keys and chords as the studio does", () => {
  const keys = backend.match(/^KEY_NAMES=\(([^)]*)\)/m);
  assert.ok(keys, "KEY_NAMES found in tandem_backend.py");
  assert.deepEqual([...keys[1].matchAll(/"([^"]*)"/g)].map(m => pyString(m[1])), KEY_NAMES);
  const suffixes = backend.match(/^CHORD_SUFFIXES=\{([^}]*)\}/m);
  assert.ok(suffixes, "CHORD_SUFFIXES found in tandem_backend.py");
  const pairs = [...suffixes[1].matchAll(/"([^"]*)":"([^"]*)"/g)].map(m => [m[1], pyString(m[2])]);
  assert.deepEqual(pairs, CHORD_QUALITIES.map(q => [q.id, q.suffix]));
});

test("songSummary gives the key shown and the chords readChords names in it", () => {
  const notes = [60, 64, 67, 69, 67, 64, 62, 60].map((m, i) => ({ m, t: i * 0.45, d: 0.4 }));
  const key = { tonic: 0, mode: "major" };
  const project = { bpm: 100, notes, drums: [], harmony: generateHarmony({ bpm: 100, notes }, { key }).notes };
  const s = songSummary(project, { key });
  const read = readChords(project.harmony, { bpm: 100, key });
  assert.ok(read.length >= 2);
  assert.deepEqual(s.key, key);
  assert.deepEqual(s.chords.map(c => KEY_NAMES[c.root] + CHORD_QUALITIES.find(q => q.id === c.quality).suffix), read.map(c => c.name));
  assert.deepEqual(s.chords.map(c => [c.t, c.d]), read.map(c => [Math.round(c.t * 1000) / 1000, Math.round(c.d * 1000) / 1000]));
  assert.deepEqual(s.chords.map(c => chordName(c)), read.map(c => c.name));
  // No key passed: the melody's detected key; none chosen and too few notes: no key, and no chords part, no chords.
  assert.deepEqual(songSummary(project).key, key);
  assert.deepEqual(songSummary({ bpm: 100, notes: notes.slice(0, 2), drums: [] }), { key: null, chords: [] });
  assert.deepEqual(songSummary({ bpm: 100, notes, drums: [] }, { key: null }), { key: null, chords: [] });
});

test("songSummary keeps at most MAX_SUMMARY_CHORDS chords and refuses a project without a tempo", () => {
  const harmony = [];
  for (let b = 0; b < MAX_SUMMARY_CHORDS + 10; b++) for (const x of [0, 4, 7]) harmony.push({ m: 60 + x + (b % 2 ? 2 : 0), t: b * 2.4, d: 2.3 });
  assert.equal(songSummary({ bpm: 100, notes: [], harmony }, { key: null }).chords.length, MAX_SUMMARY_CHORDS);
  assert.throws(() => songSummary({ bpm: 0, notes: [], harmony }, { key: null }), /tempo/);
});

test("chatBody sends the summary only when the request fits the server's limit", () => {
  const guards = readFileSync(new URL("../request_guards.py", import.meta.url), "utf8");
  assert.equal(CHAT_BODY_MAX_BYTES, Number(guards.match(/^CHAT_BODY_MAX_BYTES = ([\d_]+)$/m)[1].replaceAll("_", "")));
  const song = { key: { tonic: 0, mode: "major" }, chords: [{ t: 0, d: 2.4, root: 0, quality: "major" }] };
  const bytes = x => new TextEncoder().encode(x).length;
  // A message of multi-byte characters: the limit is in UTF-8 bytes, not characters.
  const body = n => ({ message: "\u00e9".repeat(n), project: {}, history: [], song });
  const withSong = bytes(JSON.stringify(body(0)));
  const fits = (CHAT_BODY_MAX_BYTES - withSong) / 2;   // each e-acute is 2 bytes
  assert.equal(bytes(chatBody(body(fits))), CHAT_BODY_MAX_BYTES);
  assert.deepEqual(JSON.parse(chatBody(body(fits))).song, song);
  const over = JSON.parse(chatBody(body(fits + 1)));
  assert.equal(over.song, undefined);
  assert.equal(over.message.length, fits + 1);
  // Without a summary or a history the body is the plain JSON, whatever its size.
  const plain = { message: "x".repeat(CHAT_BODY_MAX_BYTES), project: {} };
  assert.equal(chatBody(plain), JSON.stringify(plain));
  // Still over without the summary: the oldest turns of the history go, one by one, until it fits.
  const turn = i => ({ role: i % 2 ? "assistant" : "user", content: String(i).repeat(3000) });
  const big = { message: "m", project: { lyrics: "x".repeat(CHAT_BODY_MAX_BYTES - 20_000) }, history: Array.from({ length: 10 }, (_, i) => turn(i)), song };
  const sent = JSON.parse(chatBody(big));
  assert.ok(bytes(chatBody(big)) <= CHAT_BODY_MAX_BYTES);
  assert.equal(sent.song, undefined);
  assert.deepEqual(sent.history, big.history.slice(-sent.history.length));
  assert.ok(sent.history.length >= 5 && sent.history.length < 10, String(sent.history.length));
  // One turn fewer would not have fitted: only as many go as must.
  assert.ok(bytes(JSON.stringify({ ...sent, history: big.history.slice(-(sent.history.length + 1)) })) > CHAT_BODY_MAX_BYTES);
});

// AI.6: the three actions that run the studio's own generators.
const melody = [60, 64, 67, 69, 67, 64, 62, 60].map((m, i) => ({ m, t: i * 0.45, d: 0.4 }));
const song = () => ({ bpm: 100, instrument: "piano", notes: melody.map(n => ({ ...n })), drums: [{ k: "kick", t: 0 }], harmony: [], harmony_instrument: "piano" });

test("the server's groove and genre choices are the studio's", () => {
  const grooves = backend.match(/^GROOVES=\(([^)]*)\)/m);
  assert.ok(grooves, "GROOVES found in tandem_backend.py");
  assert.deepEqual([...grooves[1].matchAll(/"([^"]*)"/g)].map(m => m[1]), GROOVES.map(g => g.id));
  assert.match(backend, /"\$GENRE_CHOICES":\("none",\)\+GENRE_IDS/);
  assert.ok(!GENRE_IDS.includes("none"));
});

test("generate_harmony writes what Generate writes, in the key given or the melody's, in the genre's feel", () => {
  for (const style of ["chords", "bass"]) for (const genre of [null, "jazz"]) for (const key of [null, { tonic: 7, mode: "major" }]) {
    const p = { ...song(), genre };
    const want = generateHarmony(p, { style, key, feel: harmonyStyle(genre) }).notes;
    assert.equal(applyActions(p, [{ type: "generate_harmony", style }], { key }), 1);
    assert.deepEqual(p.harmony, want, `${style} ${genre} ${key && key.tonic}`);
    assert.ok(want.length > 0);
  }
  // A bass line into an empty chords part on the default piano plays on bass, as Generate does; chords stay on piano.
  const b = song(); applyActions(b, [{ type: "generate_harmony", style: "bass" }]);
  assert.equal(b.harmony_instrument, "bass");
  const c = song(); applyActions(c, [{ type: "generate_harmony", style: "chords" }]);
  assert.equal(c.harmony_instrument, "piano");
  // Read after the reply's earlier actions: a transpose first moves the key the chords are in.
  const t = song(), up = song();
  applyActions(t, [{ type: "transpose", semitones: 2 }, { type: "generate_harmony", style: "chords" }]);
  up.notes = up.notes.map(n => ({ ...n, m: n.m + 2 }));
  assert.deepEqual(t.harmony, generateHarmony(up, { style: "chords" }).notes);
});

test("add_beat replaces the drums with the starter beat from the song's bar grid", () => {
  for (const g of GROOVES) {
    const p = song();
    applyActions(p, [{ type: "add_beat", groove: g.id, bars: 4 }]);
    assert.deepEqual(p.drums, grooveHits(g.id, { bpm: 100, bars: 4, from: 0 }), g.id);
  }
  // Sung in free time, the melody's first bar line is the grid, as Starter beat uses (groove.js barOrigin).
  const free = song(); free.notes = free.notes.map(n => ({ ...n, t: n.t + 0.7 }));
  applyActions(free, [{ type: "add_beat", groove: "straight", bars: 2 }]);
  assert.ok(free.drums[0].t > 0 && free.drums[0].t < 2.4, free.drums[0].t);
});

test("set_genre changes what the Genre menu changes; none clears the genre and keeps the instruments", () => {
  const p = song();
  applyActions(p, [{ type: "set_genre", genre: "jazz" }]);
  assert.deepEqual({ genre: p.genre, instrument: p.instrument, harmony_instrument: p.harmony_instrument }, genreChanges("jazz"));
  applyActions(p, [{ type: "set_genre", genre: "none" }]);
  assert.equal(p.genre, null);
  assert.equal(p.instrument, genreChanges("jazz").instrument);
  // The song's own genre again changes nothing, as in the Genre menu: instruments chosen since are kept.
  const own = { ...song(), genre: "jazz", instrument: "flute", harmony_instrument: "guitar" };
  assert.equal(applyActions(own, [{ type: "set_genre", genre: "jazz" }]), 1);
  assert.deepEqual([own.genre, own.instrument, own.harmony_instrument], ["jazz", "flute", "guitar"]);
  const none = { ...song(), instrument: "flute" };
  applyActions(none, [{ type: "set_genre", genre: "none" }]);
  assert.equal(none.instrument, "flute");
  assert.ok(!("genre" in none) || none.genre == null);
});

test("the chat limits are the server's ProjectNote and part limits", () => {
  assert.match(backend, /class ProjectNote\(BaseModel\):[^]*?t: float = Field\(ge=0,le=600,/);
  assert.match(backend, /class ProjectNote\(BaseModel\):[^]*?d: float = Field\(gt=0,le=600,/);
  assert.match(backend, /class ProjectHit\(BaseModel\):[^]*?t: float = Field\(ge=0,le=600,/);
  for (const part of ["notes", "drums", "harmony"]) assert.match(backend, new RegExp(`\\n    ${part}: list\\[Project(Note|Hit)\\] = Field\\(default_factory=list,max_length=1024\\)`), part);
  assert.deepEqual({ ...CHAT_LIMITS }, { seconds: 600, items: 1024 });
});

test("a generated part the next chat request could not carry is refused, not kept", () => {
  // A melody near the 10-minute end: the chords run past it (the reviewer's case).
  const late = { bpm: 220, genre: "rock", notes: [{ m: 60, t: 597, d: 0.5 }, { m: 64, t: 598, d: 0.5 }, { m: 67, t: 599, d: 4 }], drums: [], harmony: [] };
  assert.ok(generateHarmony(late, { style: "chords", feel: harmonyStyle("rock") }).notes.some(n => n.t > 600), "the generator does run past");
  const problems = [];
  assert.equal(applyActions(late, [{ type: "generate_harmony", style: "chords" }], { problems }), 0);
  assert.deepEqual(late.harmony, []);
  assert.match(problems[0].message, /past 10 minutes/);
  // A beat stays inside 10 minutes (64 bars at the slowest 45 BPM is 341 s from the first bar line), but no groove
  // may give one part more hits than the chat can carry: 64 bars of every groove fit, and a longer list is refused.
  for (const g of GROOVES) {
    const p = song();
    assert.equal(applyActions(p, [{ type: "add_beat", groove: g.id, bars: 64 }], { problems }), 1, g.id);
    assert.ok(p.drums.length <= CHAT_LIMITS.items && p.drums.at(-1).t < CHAT_LIMITS.seconds, g.id);
  }
  assert.equal(problems.length, 1);
});

test("after a generated beat the next chat request still fits: the oldest history goes", () => {
  // The reviewer's case: a request near the cap, then a 64-bar shuffle that adds about 16 KB to the project.
  const notes = Array.from({ length: 1024 }, (_, i) => ({ m: 60 + i % 8, t: i * Math.PI / 20, d: Math.SQRT2 / 10 }));
  const project = { notes, voice2: notes, drums: [], harmony: [], bpm: 100, lyrics: "\u{1F3B5}".repeat(3900), melody_locked: true };
  const history = Array.from({ length: 10 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "\u{1F3B5}".repeat(i % 2 ? 2700 : 2990) }));
  const message = "\u{1F3B5}".repeat(2980) + " add a beat";
  const send = () => JSON.parse(chatBody({ project, history, message, song: songSummary(project) }));
  const bytes = () => new TextEncoder().encode(chatBody({ project, history, message, song: songSummary(project) })).length;
  assert.ok(bytes() <= CHAT_BODY_MAX_BYTES);
  assert.equal(send().history.length, 10);
  const problems = [];
  assert.equal(applyActions(project, [{ type: "add_beat", groove: "shuffle", bars: 64 }], { problems }), 1);
  assert.deepEqual(problems, []);
  assert.ok(bytes() <= CHAT_BODY_MAX_BYTES, String(bytes()));
  const sent = send();
  assert.equal(sent.message, message);
  assert.deepEqual(sent.project, JSON.parse(JSON.stringify(project)));
  assert.ok(sent.history.length < 10 && sent.history.length > 0, String(sent.history.length));
  assert.deepEqual(sent.history, history.slice(-sent.history.length));
});

test("an action that cannot run on this song is skipped with its reason and changes nothing", () => {
  const p = song(); p.notes = [];
  const before = structuredClone(p), problems = [];
  assert.equal(applyActions(p, [{ type: "generate_harmony", style: "chords" }, { type: "set_tempo", bpm: 90 }], { problems }), 1);
  assert.deepEqual(problems, [{ type: "generate_harmony", message: "Add or transcribe a melody before generating harmony." }]);
  assert.deepEqual({ ...p, bpm: 100 }, before);
  const q = song(); q.bpm = 0;
  applyActions(q, [{ type: "add_beat", groove: "straight", bars: 4 }], { problems });
  assert.equal(problems.length, 2);
  assert.deepEqual(q.drums, [{ k: "kick", t: 0 }]);
});

// MOOD.2: set_feel, the chat's way to Make it feel.
test("the server's feelings and set_feel's choices are the studio's", () => {
  const block = backend.match(/^FEELINGS=\{\n([\s\S]*?)\n\}/m);
  assert.ok(block, "FEELINGS found in tandem_backend.py");
  assert.deepEqual([...block[1].matchAll(/^\s+"([a-z]+)":/gm)].map(m => m[1]), MOOD_IDS);
  assert.match(backend, /"\$FEELINGS":FEELING_IDS,"\$BEAT_CHOICES":\("none",\)\+GROOVES/);
  const spec = registry.actions.find(a => a.name === "set_feel");
  assert.deepEqual(Object.keys(spec.params), ["feeling", ...SHAPE_FIELDS]);
  assert.ok(!spec.params.feeling.optional && SHAPE_FIELDS.every(f => spec.params[f].optional === true));
  assert.deepEqual(spec.params.chords.values, [...VOICINGS]);
  assert.deepEqual(spec.params.strum.values, Object.keys(RHYTHMS));
  assert.deepEqual([spec.params.melody_instrument.values, spec.params.chords_instrument.values, spec.params.beat.values], ["$INSTRUMENTS", "$INSTRUMENTS", "$BEAT_CHOICES"]);
  assert.deepEqual([spec.params.drums_level.min, spec.params.drums_level.max, spec.params.room.min, spec.params.room.max], [-30, 6, 0, 1]);
  // Every value the server lets through is one cleanShape takes.
  for (const v of spec.params.chords.values) cleanShape({ chords: v });
  for (const v of BEAT_CHOICES) cleanShape({ beat: v });
  for (const v of INSTRUMENTS) cleanShape({ melody_instrument: v, chords_instrument: v });
  // The server's Feel line model names the same fields.
  const made = backend.match(/^class FeelMade\(BaseModel\):([\s\S]*?)\n(?=class |\S)/m);
  assert.deepEqual([...made[1].matchAll(/^    ([a-z_]+): /gm)].map(m => m[1]), ["feeling", ...SHAPE_FIELDS]);
  assert.equal(MOODS.length, 10);
});

test("set_feel after a tempo change in the same reply covers the song at the new tempo", () => {
  // The studio's "As long as the song" is worked out when set_feel runs, not before the reply's first action.
  const long = seconds => ({ ...song(), drums: [], harmony: [], notes: Array.from({ length: Math.round(seconds / 0.6) }, (_, i) => ({ m: 60 + i % 5, t: +(i * 0.6).toFixed(3), d: 0.6 })) });
  const run = (p, bpm) => {
    const problems = [], asked = [];
    const bars = q => { asked.push(q.bpm); return barsToCover(Math.max(...q.notes.map(n => n.t + n.d)), q.bpm); };
    const ran = applyActions(p, [{ type: "set_tempo", bpm }, { type: "set_feel", feeling: "joyful" }], { bars, problems });
    return { ran, problems, asked };
  };
  const faster = long(30), up = run(faster, 200);
  assert.deepEqual([up.ran, up.problems, up.asked], [2, [], [200]]);
  assert.ok(faster.drums.at(-1).t >= 30 - 1.2, `the beat ends at ${faster.drums.at(-1).t}`);
  // Slower: the bar count from the old tempo would be twice the song and past the chat's limit of hits.
  const slower = { ...long(140), bpm: 200 }, down = run(slower, 100);
  assert.deepEqual([down.ran, down.problems], [2, []]);
  assert.ok(slower.drums.length && slower.drums.at(-1).t < 140 + 2.4);
});

test("a starter beat stays Tandem's to replace after a tempo change in the same reply; an edited one stays the person's", () => {
  // set_tempo leaves the hits where they are, so at the new tempo they no longer read as a starter beat.
  const notes = Array.from({ length: 50 }, (_, i) => ({ m: 60 + i % 5, t: +(i * 0.6).toFixed(3), d: 0.6 }));
  const withBeat = () => ({ ...song(), notes, harmony: [], drums: grooveHits("halftime", { bpm: 100, bars: 13 }) });
  const bars = q => barsToCover(30, q.bpm);
  const beat = reports => reports[0].report.find(r => r.part === "beat").text;
  const p = withBeat(), reports = [];
  assert.equal(applyActions(p, [{ type: "set_tempo", bpm: 200 }, { type: "set_feel", feeling: "joyful" }], { bars, reports }), 2);
  assert.deepEqual(p.drums, grooveHits("straight", { bpm: 200, bars: 25 }));
  assert.match(beat(reports), /^A straight beat/);
  // A hit the reply itself adds after the new tempo makes the beat one to keep, as a hit the person moved does.
  const added = withBeat(), kept = [];
  applyActions(added, [{ type: "set_tempo", bpm: 200 }, { type: "add_hit", drum: "kick", start: 0.1 }, { type: "set_feel", feeling: "joyful" }], { bars, reports: kept });
  assert.deepEqual(added.drums, [...withBeat().drums, { k: "kick", t: 0.1 }]);
  assert.equal(beat(kept), "Your own beat stays as it is");
  const moved = withBeat(), own = [];
  moved.drums[3] = { ...moved.drums[3], t: moved.drums[3].t + 0.01 };
  const mine = structuredClone(moved.drums);
  applyActions(moved, [{ type: "set_tempo", bpm: 200 }, { type: "set_feel", feeling: "joyful" }], { bars, reports: own });
  assert.deepEqual(moved.drums, mine);
  assert.equal(beat(own), "Your own beat stays as it is");
  // A beat the reply adds and then speeds up is Tandem's too.
  const fresh = { ...withBeat(), drums: [] };
  applyActions(fresh, [{ type: "add_beat", groove: "shuffle", bars: 4 }, { type: "set_tempo", bpm: 200 }, { type: "set_feel", feeling: "joyful" }], { bars });
  assert.deepEqual(fresh.drums, grooveHits("straight", { bpm: 200, bars: 25 }));
});

test("after a new speed in the same reply the chords are on the grid of the beat set_feel writes", () => {
  // A tune sung off the grid, with a starter beat on its bar grid at 100. At 115 the old hits no longer mark the bars,
  // so chords read against them start somewhere else than the new beat does.
  const notes = [60, 64, 67, 62, 65, 69, 60, 67].map((m, i) => ({ m, t: 0.13 + i * 0.6, d: 0.4 }));
  const grid = q => barOrigin({ bpm: q.bpm, notes: q.notes, drums: [], harmony: q.harmony, voice2: q.voice2, grid: null });
  const p = { bpm: 100, instrument: "piano", notes, harmony: [], voice2: [], drums: [] };
  p.drums = grooveHits("straight", { bpm: 100, bars: 4, from: grid(p) });
  assert.equal(applyActions(p, [{ type: "set_tempo", bpm: 115 }, { type: "set_feel", feeling: "joyful" }]), 2);
  assert.equal(p.drums[0].t, grid(p));
  assert.equal(p.harmony[0].t, p.drums[0].t);
  // The chords are what the generator makes of the song as the reply leaves it.
  assert.deepEqual(p.harmony, generateHarmony(p, { style: "chords", feel: moodById("joyful").harmony }).notes);
  // A feeling without drums: the chords are on the tune's own grid, not the removed beat's.
  const q = { bpm: 100, instrument: "piano", notes, harmony: [], voice2: [], drums: [] };
  q.drums = grooveHits("straight", { bpm: 100, bars: 4, from: grid(q) });
  assert.equal(applyActions(q, [{ type: "set_tempo", bpm: 115 }, { type: "set_feel", feeling: "joyful", beat: "none" }]), 2);
  assert.deepEqual(q.drums, []);
  assert.deepEqual(q.harmony, generateHarmony(q, { style: "chords", feel: moodById("joyful").harmony }).notes);
});

test("set_feel makes what Make it feel makes, shaped as asked, and reports it", () => {
  const p = { ...song(), drums: [] }, before = structuredClone(p), reports = [];
  const key = { tonic: 0, mode: "major" };
  assert.equal(applyActions(p, [{ type: "set_feel", feeling: "tender" }], { key, bars: 6, reports }), 1);
  const plain = moodChanges(before, "tender", { key, bars: 6, from: 0 });
  assert.deepEqual(p, { ...before, ...plain.changes });
  assert.deepEqual(p.notes, before.notes);
  assert.equal(p.bpm, before.bpm);
  assert.deepEqual(reports, [{ type: "set_feel", feeling: "tender", shape: null, report: plain.report }]);
  // Shaped: the choices replace the feeling's own, and the report carries the cleaned shape for the Feel line.
  const q = structuredClone(before), shaped = [];
  applyActions(q, [{ type: "set_feel", feeling: "sad", beat: "halftime", room: 0.2, chords: "seventh", chords_instrument: "organ" }], { key, bars: 4, reports: shaped });
  const want = moodChanges(before, "sad", { key, bars: 4, from: 0, shape: { beat: "halftime", room: 0.2, chords: "seventh", chords_instrument: "organ" } });
  assert.deepEqual(q, { ...before, ...want.changes });
  assert.deepEqual(q.drums, grooveHits("halftime", { bpm: 100, bars: 4 }));
  assert.equal(q.harmony_instrument, "organ");
  assert.equal(channel(q, "voice").room, 0.2);
  assert.deepEqual(shaped[0].shape, { chords: "seventh", chords_instrument: "organ", beat: "halftime", room: 0.2 });
  // Without bars from the studio the beat covers the song.
  const r = structuredClone(before);
  applyActions(r, [{ type: "set_feel", feeling: "joyful" }]);
  assert.ok(r.drums.length > 0 && r.drums.at(-1).t >= before.notes.at(-1).t - 2.4);
  // The person's own beat stays.
  const own = song(), ownDrums = structuredClone(own.drums);
  applyActions(own, [{ type: "set_feel", feeling: "angry" }]);
  assert.deepEqual(own.drums, ownDrums);
});

test("a set_feel the studio cannot run changes nothing and says why", () => {
  const p = song(), before = structuredClone(p), problems = [], reports = [];
  assert.equal(applyActions(p, [{ type: "set_feel", feeling: "grumpy" }, { type: "set_feel", feeling: "sad", beat: "cowbell" }], { problems, reports }), 0);
  assert.deepEqual(p, before);
  assert.deepEqual(problems.map(x => x.type), ["set_feel", "set_feel"]);
  assert.deepEqual(reports, []);
});

// CRAFT.5: the craft readings the chat request carries.
const craftBeat = 0.5;
const craftPhrase = (from, pitches = [60, 62, 69, 67, 65]) =>
  pitches.map((m, i) => ({ m, t: from + [0, 0.5, 1, 2, 2.5][i] * craftBeat, d: [0.4, 0.4, 0.5, 0.4, 0.5][i] * craftBeat }));
const craftSong = () => ({
  bpm: 120, drums: [], harmony: [], voice2: [],
  notes: [...craftPhrase(0.25, [71, 66, 63, 61]), ...craftPhrase(3, [64, 59, 56, 54]), ...craftPhrase(6), ...craftPhrase(8), ...craftPhrase(16)],
  sections: [{ name: "Verse", from: 0, to: 6 }, { name: "Chorus", from: 6, to: 20 }],
});

test("craftSummary carries the hook, the lift, how soon the hook arrives and the long rests", () => {
  const craft = craftSummary(craftSong(), { end: 20 });
  assert.equal(craft.origin, 0);
  assert.deepEqual(craft.hook, { heard: 3, returns: [
    { from: 6, to: 7.5, section: "Chorus", variations: [] },
    { from: 8, to: 9.5, section: "Chorus", variations: [] },
    { from: 16, to: 17.5, section: "Chorus", variations: [] }] });
  assert.equal(craft.lift.sections.length, 2);
  assert.match(craft.lift.sections[0], /^Verse · /);
  assert.deepEqual(craft.lift.changes, ["The Chorus sits a third higher than the Verse and the melody gets less busy."]);
  assert.deepEqual(craft.arrival, { hook_at: 6, gaps: [{ from: 9.5, to: 16 }] });
  assert.equal(craft.words, undefined);
});

test("craftSummary carries a syllable sung against its stress at its note's time", () => {
  // As in e2e/test_lyrics.py: the unstressed "a" on the downbeat and the stressed "way" a sixteenth later.
  const craft = craftSummary({ bpm: 100, notes: [{ m: 60, t: 0, d: 0.36 }, { m: 64, t: 0.45, d: 0.36 }], lyrics: "a-way" });
  assert.deepEqual(craft, { origin: 0, words: [{ t: 0.45, syllable: "way", word: "away", kind: "stress-weak-beat",
    reason: "\"away\" is stressed on \"way\", but \"a\" falls on a stronger beat." }], arrival: { hook_at: null, gaps: [] } });
});

test("craftSummary sends a hook return shorter than a millisecond as one millisecond", () => {
  // Tiny notes make returns whose ends round onto their starts, which the server refuses (to must be after from).
  // With the hook from 0.25 s there is no long rest either, so the hook alone has to carry the readings.
  for (const starts of [[10, 12], [0.25, 2.25]]) {
    const p = { bpm: 120, drums: [], notes: starts.flatMap(t => [{ m: 60, t, d: 0.0003 }, { m: 62, t: t + 0.0001, d: 0.0003 }]) };
    const craft = craftSummary(p);
    assert.deepEqual(craft.hook.returns.map(r => [r.from, r.to]), starts.map(t => [t, round(t + 0.001)]));
    assert.equal(craft.hook.heard, readHook(p).returns.length);
    assert.equal(craft.arrival.hook_at, round(readArrival(p).hook.at));
  }
});

test("craftSummary keeps the hook's first arrival and count when only its first return collapses", () => {
  // Review round 7: the first return collapses to under a millisecond, the second does not.
  const p = { bpm: 120, drums: [], notes: [10, 12].flatMap((t, i) => [{ m: 60, t, d: 0.0003 }, { m: 62, t: t + 0.0001, d: i ? 0.02 : 0.0003 }]) };
  const craft = craftSummary(p), studio = readArrival(p).hook;
  assert.ok(studio, "the studio reads a hook");
  assert.equal(craft.arrival.hook_at, round(studio.at));
  assert.equal(craft.hook.heard, readHook(p).returns.length);
  assert.equal(craft.hook.returns.length, craft.hook.heard);
  for (const r of craft.hook.returns) assert.ok(r.to > r.from, JSON.stringify(r));
});

test("craftSummary sends a pinned grid's origin at full precision", () => {
  // 110 bpm, the grid pinned at 0.1006 s: the hook's phrase opens bar 3 at 4.4642... s, sent as 4.464.
  const bar = 240 / 110, at = 0.1006 + 2 * bar, beat = 60 / 110;
  const phrase = from => [60, 62, 69, 67, 65].map((m, i) => ({ m, t: from + [0, 0.5, 1, 2, 2.5][i] * beat, d: 0.4 * beat }));
  const craft = craftSummary({ bpm: 110, grid: { origin: 0.1006 }, uses: ["grid"], notes: [...phrase(at), ...phrase(at + 2 * bar)] });
  assert.equal(craft.origin, 0.1006);
  assert.equal(craft.hook.returns[0].from, 4.464);
});

test("craftSummary reads the lift of a song with sections and drums but no melody", () => {
  // Song shape shows this song's lift, so the chat gets it too; the hook, words and arrival need a melody.
  const drums = [0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5].map((t, i) => ({ k: i % 2 ? "snare" : "kick", t }));
  const craft = craftSummary({ bpm: 120, notes: [], drums, sections: [{ name: "Intro", from: 0, to: 2 }, { name: "Chorus", from: 2, to: 4 }] });
  assert.ok(craft && craft.lift, JSON.stringify(craft));
  assert.equal(craft.lift.sections.length, 2);
  assert.equal(craft.hook, undefined);
  assert.equal(craft.words, undefined);
  assert.equal(craft.arrival, undefined);
});

test("craftSummary is null when nothing is read, and lists are cut to the server's limits", () => {
  assert.equal(craftSummary({ bpm: 120, notes: [] }), null);
  assert.equal(craftSummary({ notes: [{ m: 60, t: 0, d: 1 }] }), null);
  assert.equal(craftSummary({ bpm: 120, notes: [{ m: 60, t: 0, d: 1 }] }), null);
  const backend = readFileSync(new URL("../tandem_backend.py", import.meta.url), "utf8");
  const limit = name => Number(backend.match(new RegExp(`^${name}=(\\d+)$`, "m"))[1]);
  assert.deepEqual([CRAFT_LIMITS.returns, CRAFT_LIMITS.lift, CRAFT_LIMITS.words, CRAFT_LIMITS.gaps],
    ["CRAFT_MAX_RETURNS", "CRAFT_MAX_LIFT", "CRAFT_MAX_WORDS", "CRAFT_MAX_GAPS"].map(limit));
  // Twenty returns of the hook: sixteen are sent, and how many there are in all.
  const notes = Array.from({ length: 20 }, (_, i) => craftPhrase(i * 4)).flat();
  const craft = craftSummary({ bpm: 120, notes });
  assert.equal(craft.hook.returns.length, CRAFT_LIMITS.returns);
  assert.equal(craft.hook.heard, 20);
  // A rest running to a song end past what the server takes (a long recording) is left out, the rest kept.
  const rests = craftSummary({ bpm: 120, notes: [{ m: 60, t: 10, d: 1 }] }, { end: CRAFT_LIMITS.seconds + 1 });
  assert.deepEqual(rests.arrival.gaps, [{ from: 0, to: 10 }]);
});

test("chatBody drops the craft readings with the summary when the request is over the limit", () => {
  const craft = craftSummary(craftSong(), { end: 20 });
  const body = n => ({ message: "x".repeat(n), project: {}, song: { key: null, chords: [] }, craft });
  const size = new TextEncoder().encode(JSON.stringify(body(0))).length;
  assert.deepEqual(JSON.parse(chatBody(body(CHAT_BODY_MAX_BYTES - size))).craft, craft);
  const over = JSON.parse(chatBody(body(CHAT_BODY_MAX_BYTES - size + 1)));
  assert.equal(over.craft, undefined);
  assert.equal(over.song, undefined);
});
