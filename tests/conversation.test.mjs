// JAM.1: the conversation belongs to the song (conversation.js), and its request stays under the server's body cap.
import test from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import * as conversation from "../conversation.js";
import {
  NOTES_MAX, NOTE_CHARS, TURN_CHARS, TURNS_KEPT, TURNS_SENT, CONVERSATION_FILE, MAX_CONVERSATION_BYTES,
  cleanNote, cleanNotes, cleanTurns, cleanConversation, emptyConversation, hasConversation, addExchange, chatFields,
  conversationJson, readConversation, notesText, notesFromText, storedConversation, conversationOf, storedFor, DRAFT_SONG_KEY, conversationKey, conversationKeys, conversationDigest, readSongs, CONVERSATIONS_KEY, SONGS_KEPT, keepWrites,
  conversationWrites, draftWrites, DRAFT_DIGEST_KEY, draftDigest, draftSongOf, claimWrites, withReply, replyWrites, notesWrites, withPending, restoreWrites, latestFor, mergeNotes, noteLines,
  mergeNoteLines, createPendingEdits, draftWritesWith, DRAFT_STAMP_KEY, DRAFT_TIME_KEY, draftKeys, claimKeys,
  DRAFT_WAS_KEY, draftWasOf, wasOffered, wasToKeep, takeBackKeys, takeBackWrites,
} from "../conversation.js";
import { DRAFT_KEY, DRAFT_SONG_KEY as STORED_SONG_KEY } from "../storage.js";
import { memoryKV } from "./memory-kv.mjs";
import { chatBody, chatTooLong, CHAT_BODY_MAX_BYTES, CHAT_LIMITS } from "../actions.js";
import { writeBundle, readBundle, unzipFiles, encodeWav } from "../bundle.js";
import { MAX_LYRICS } from "../lyrics.js";

const bytes = text => new TextEncoder().encode(text).length;

test("a note is one trimmed line of at most NOTE_CHARS, and the notes at most NOTES_MAX", () => {
  assert.equal(cleanNote("  the chorus\n  stays\ton strings  "), "the chorus stays on strings");
  assert.equal(cleanNote("x".repeat(500)), "x".repeat(NOTE_CHARS));
  // Half of a two-unit character is never left at the end: the server refuses a lone surrogate.
  assert.equal(cleanNote("x".repeat(NOTE_CHARS - 1) + "\u{1F3B8}"), "x".repeat(NOTE_CHARS - 1));
  assert.equal(cleanNote(7), "");
  assert.deepEqual(cleanNotes(["a", "", "  ", 3, null, "b", ...Array(20).fill("c")]), ["a", "b", ...Array(NOTES_MAX - 2).fill("c")]);
  assert.deepEqual(cleanNotes("a"), []);
  assert.deepEqual(notesFromText("No busy hi-hats\n\n  The lift is bars 9 to 12 \r\n"), ["No busy hi-hats", "The lift is bars 9 to 12"]);
  assert.equal(notesText(["a", "b"]), "a\nb");
});

// #214 review round 33: a lone surrogate anywhere in a kept turn or note (a hand-made or damaged conversation.json) is
// the replacement character, so a file that opens never makes every chat request for its song fail at the server.
test("a lone surrogate in a turn or a note is kept as the replacement character, and a whole pair is kept", () => {
  const hi = String.fromCharCode(0xd800), lo = String.fromCharCode(0xdc00);
  assert.equal(cleanNote("a " + hi + " b " + lo), "a \uFFFD b \uFFFD");
  assert.equal(cleanNote("the \u{1F3B8} part"), "the \u{1F3B8} part");
  const [turn] = cleanTurns([{ role: "user", content: "old " + hi + " lyric " + lo + lo + hi }]);
  assert.equal(turn.content, "old \uFFFD lyric \uFFFD\uFFFD\uFFFD");
  assert.ok(turn.content.isWellFormed());
});

// JAM.1b: every order, five long, of the first and last high half, the first and last low half and the characters just
// outside them (#225 review round 2), against the engine's own toWellFormed.
test("lone surrogates are replaced exactly as toWellFormed replaces them", () => {
  const units = [0xd7ff, 0xd800, 0xdbff, 0xdc00, 0xdfff, 0xe000].map(c => String.fromCharCode(c));
  let texts = [""];
  for (let n = 0; n < 5; n++) {
    texts = texts.flatMap(t => units.map(u => t + u));
    for (const t of texts) assert.equal(cleanNote(t), t.toWellFormed(), JSON.stringify(t));
  }
  assert.equal(texts.length, 6 ** 5);
});

// JAM.1b: Safari and iOS WebKit before 16.4 cannot parse a regular-expression lookbehind, and one anywhere in a module a
// page imports stops the whole page.
test("no page or module the studio ships has a regular-expression lookbehind", () => {
  const root = new URL("../", import.meta.url);
  // #225 review round 1: the vendored modules too (vendor/world-*/world.mjs is what the tune worker imports).
  const scripts = (dir, options) => readdirSync(new URL(dir, root), options).filter(name => /\.(m?js|html)$/.test(name));
  const shipped = [...scripts("./"), ...scripts("vendor/", { recursive: true }).map(name => "vendor/" + name)];
  for (const name of ["index.html", "capture.html", "conversation.js", "sw.js"]) assert.ok(shipped.includes(name), name);
  for (const name of ["world.mjs", "basic-pitch.mjs"]) assert.ok(shipped.some(path => path.startsWith("vendor/") && path.endsWith("/" + name)), name);
  for (const name of shipped) assert.doesNotMatch(readFileSync(new URL(name, root), "utf8"), /\(\?<[=!]/, name);
});

test("an imported conversation with a lone surrogate in a turn is sent as well-formed text", async () => {
  const enc = x => new TextEncoder().encode(JSON.stringify(x));
  const { zipFiles } = await import("../bundle.js");
  const files = {
    "project.json": { bpm: 100, notes: [], drums: [] },
    "tandem.json": { format: "tandem-bundle", version: 1, conversation: true },
    "conversation.json": { format: "tandem-conversation", version: 1, turns: [{ role: "user", content: "old " + String.fromCharCode(0xd800) + " lyric" }], notes: ["keep " + String.fromCharCode(0xdfff)] },
  };
  const { conversation: c } = await readBundle(zipFiles(Object.entries(files).map(([name, value]) => ({ name, data: enc(value) }))));
  const { history, notes } = chatFields(c);
  assert.equal(history.length, 1);
  assert.ok(history.every(t => t.content.isWellFormed()));
  assert.ok(notes.every(n => n.isWellFormed()));
  assert.ok(JSON.stringify({ history, notes }).isWellFormed());
});

test("the turns kept are the last TURNS_KEPT, each cut to what the chat accepts", () => {
  const turns = Array.from({ length: TURNS_KEPT + 7 }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: "t" + i }));
  const kept = cleanTurns([...turns, { role: "system", content: "x" }, { role: "user", content: "  " }, "junk", { role: "user" }]);
  assert.deepEqual(kept, turns.slice(-TURNS_KEPT));
  assert.equal(cleanTurns([{ role: "user", content: "y".repeat(TURN_CHARS + 9) }])[0].content.length, TURN_CHARS);
  assert.deepEqual(cleanConversation(null), emptyConversation());
  assert.deepEqual(cleanConversation([]), emptyConversation());
  assert.ok(!hasConversation(emptyConversation()) && hasConversation({ turns: [], notes: ["a"] }));
});

test("an exchange is added to a new conversation, and the request carries the last turns and the notes", () => {
  const was = { turns: [], notes: ["No busy hi-hats"] };
  let c = addExchange(was, "Keep the chorus on strings", "Kept.");
  assert.deepEqual(was.turns, []);
  assert.deepEqual(c, { turns: [{ role: "user", content: "Keep the chorus on strings" }, { role: "assistant", content: "Kept." }], notes: ["No busy hi-hats"] });
  for (let i = 0; i < 20; i++) c = addExchange(c, "q" + i, "a" + i);
  const fields = chatFields(c);
  assert.equal(fields.history.length, TURNS_SENT);
  assert.deepEqual(fields.history.at(-1), { role: "assistant", content: "a19" });
  assert.deepEqual(fields.notes, ["No busy hi-hats"]);
});

test("conversation.json is written only when there is something to keep, and read back as it was", () => {
  assert.equal(conversationJson(emptyConversation()), null);
  const c = { turns: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], notes: ["The lift is bars 9 to 12"] };
  const text = conversationJson(c);
  assert.equal(JSON.parse(text).format, "tandem-conversation");
  assert.deepEqual(readConversation(text), c);
  assert.throws(() => readConversation("nope"), /conversation.json could not be read/);
  assert.throws(() => readConversation('{"format":"other"}'), /not a Tandem conversation/);
  assert.throws(() => readConversation("[]"), /not a Tandem conversation/);
});

test("a Tandem file keeps the song's conversation, and a file without one opens with none", async () => {
  const project = { bpm: 100, notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const conversation = { turns: [{ role: "user", content: "darker" }, { role: "assistant", content: "Made it darker." }], notes: ["Darker than the demo"] };
  const original = encodeWav(new Float32Array(800), 8000);
  const zip = writeBundle({ name: "Song", project, recordings: { original }, conversation });
  assert.ok((await unzipFiles(zip)).has(CONVERSATION_FILE));
  assert.deepEqual((await readBundle(zip)).conversation, conversation);
  const none = writeBundle({ name: "Song", project, conversation: emptyConversation() });
  assert.ok(!(await unzipFiles(none)).has(CONVERSATION_FILE));
  assert.equal((await readBundle(none)).conversation, null);
});

test("a conversation.json that does not name its format is not the song's, read alone or in a Tandem file", async () => {
  // #214 review round 8: as the folder reader (tandem_desktop/projects.py _tandem_conversation) does, an unmarked
  // conversation.json (a legacy folder's own file zipped with it) is left out, so its notes never reach a chat request.
  assert.equal(readConversation(JSON.stringify({ notes: ["Unrelated folder memo"] })), null);
  const { zipFiles } = await import("../bundle.js");
  const enc = new TextEncoder();
  const legacy = zipFiles([
    { name: "Legacy/project.json", data: enc.encode(JSON.stringify({ notes: [], drums: [] })) },
    { name: "Legacy/conversation.json", data: enc.encode(JSON.stringify({ notes: ["Unrelated folder memo"] })) },
  ]);
  assert.equal((await readBundle(legacy)).conversation, null);
});

test("a Tandem file opens with its conversation.json only while tandem.json says the save wrote one (#214 review round 9)", async () => {
  // As the Mac app's folder reader (projects.py _saved_conversation): a project folder saved without a conversation,
  // zipped (in its folder or at the top) with the last song's conversation.json still beside it, opens without it.
  const { zipFiles } = await import("../bundle.js");
  const enc = new TextEncoder(), project = { notes: [], drums: [], bpm: 110 };
  const talk = { format: "tandem-conversation", version: 1, turns: [], notes: ["previous song"] };
  const entries = (meta, prefix) => zipFiles([["project.json", project], ["tandem.json", meta], ["conversation.json", talk]]
    .map(([name, value]) => ({ name: prefix + name, data: enc.encode(JSON.stringify(value)) })));
  const meta = { format: "tandem-bundle", version: 1, name: "No-chat song", savedAt: 123 };
  for (const prefix of ["No-chat song/", ""]) {
    assert.equal((await readBundle(entries(meta, prefix))).conversation, null, prefix);
    assert.deepEqual((await readBundle(entries({ ...meta, conversation: true }, prefix))).conversation.notes, talk.notes, prefix);
  }
  // A file with no tandem.json says nothing, so it opens with none either.
  const bare = zipFiles([["project.json", project], ["conversation.json", talk]].map(([name, value]) => ({ name, data: enc.encode(JSON.stringify(value)) })));
  assert.equal((await readBundle(bare)).conversation, null);
  // The studio's own Tandem file says so when it writes a conversation, and not otherwise.
  const written = await unzipFiles(writeBundle({ project, conversation: talk }));
  assert.equal(JSON.parse(new TextDecoder().decode(written.get("tandem.json"))).conversation, true);
  assert.deepEqual((await readBundle(writeBundle({ project, conversation: talk }))).conversation.notes, talk.notes);
  const without = await unzipFiles(writeBundle({ project }));
  assert.equal("conversation" in JSON.parse(new TextDecoder().decode(without.get("tandem.json"))), false);
});

test("a conversation.json over its limit is refused when a Tandem file is opened", async () => {
  const project = { bpm: 100, notes: [], drums: [] };
  const zip = writeBundle({ project, conversation: { turns: [], notes: ["A note"] } });
  const { zipFiles } = await import("../bundle.js");
  const files = [...(await unzipFiles(zip))].map(([name, data]) => ({ name, data })).filter(f => f.name !== CONVERSATION_FILE);
  files.push({ name: CONVERSATION_FILE, data: new Uint8Array(MAX_CONVERSATION_BYTES + 1).fill(32) });
  await assert.rejects(readBundle(zipFiles(files)), /conversation.json is too large/);
});

test("over a long conversation the request stays under the server's body cap, with every note", () => {
  // The largest song the chat sends, a conversation far longer than is sent, the longest notes and message, all in
  // three-byte characters.
  const wide = "€";
  const part = n => Array.from({ length: CHAT_LIMITS.items }, (_, i) => ({ m: 60 + (i % 12), t: 599.123456789 - i / 7, d: 0.123456789 + i / 1e4, v: 0.123456789 }));
  const project = { bpm: 123.456789, instrument: "piano", melody_locked: true, notes: part(), harmony: part(), voice2: part(),
    drums: part().map(({ t }) => ({ k: "snare", t })), lyrics: wide.repeat(MAX_LYRICS) };
  assert.equal(chatTooLong(project), "");
  let c = { turns: [], notes: Array(NOTES_MAX).fill(wide.repeat(NOTE_CHARS)) };
  for (let i = 0; i < TURNS_KEPT; i++) c = addExchange(c, wide.repeat(TURN_CHARS), wide.repeat(TURN_CHARS));
  assert.equal(c.turns.length, TURNS_KEPT);
  const song = { key: { tonic: 0, mode: "major" }, chords: Array.from({ length: 256 }, (_, i) => ({ t: i, d: 1, root: 0, quality: "major" })) };
  const body = { message: wide.repeat(TURN_CHARS), project, ...chatFields(c), song };
  const text = chatBody(body);
  assert.ok(bytes(text) <= CHAT_BODY_MAX_BYTES, String(bytes(text)));
  const sent = JSON.parse(text);
  // The notes go whole or not at all (a part of them would be read as all of them), and they go last: here, with the
  // summary and every turn left out, they fit and are sent (#214 review round 3); turns go oldest first only as far as
  // must (here every one: the song and the message leave no room for a turn of 9,000 bytes).
  assert.deepEqual(sent.notes, c.notes);
  assert.equal(sent.song, undefined);
  assert.ok(sent.history.length <= TURNS_SENT);
  assert.deepEqual(sent.history, sent.history.length ? c.turns.slice(-sent.history.length) : []);
  // An ordinary song sends the last TURNS_SENT turns and the notes, with its summary.
  const small = { bpm: 100, notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const plain = JSON.parse(chatBody({ message: "darker", project: small, ...chatFields(c), song }));
  assert.deepEqual(plain.history, c.turns.slice(-TURNS_SENT));
  assert.deepEqual(plain.notes, c.notes);
  assert.deepEqual(plain.song, song);
});

test("a song that fitted before JAM.1 still sends: the notes go after the summary and the turns, whole or not at all", () => {
  // #214 review round 1: the longest numbers the project allows, a song that fits with no notes and none of the turns.
  const part = Array.from({ length: CHAT_LIMITS.items }, (_, i) => ({ m: 60 + (i % 12), t: Number((599.123456789 - i / 7).toFixed(13)),
    d: Number((0.123456789 + i / 1e4).toFixed(13)), v: Number((0.1234567891234567 + i / 1e6).toFixed(13)) }));
  const project = { bpm: 123.456789, instrument: "piano", melody_locked: true, notes: part, harmony: part, voice2: part,
    drums: part.map(({ t }) => ({ k: "snare", t })), lyrics: "€".repeat(MAX_LYRICS) };
  const body = { message: "€".repeat(TURN_CHARS), project, history: [] };
  assert.ok(bytes(chatBody(body)) <= CHAT_BODY_MAX_BYTES, "the song fits without notes");
  const notes = Array(NOTES_MAX).fill("€".repeat(NOTE_CHARS));
  const text = chatBody({ ...body, notes, history: [{ role: "user", content: "earlier" }] });
  assert.ok(bytes(text) <= CHAT_BODY_MAX_BYTES, String(bytes(text)));
  const sent = JSON.parse(text);
  assert.equal(sent.notes, undefined);
  assert.deepEqual(sent.history, []);
  // With room for them the notes go whole.
  const room = JSON.parse(chatBody({ ...body, project: { ...project, lyrics: "" }, notes }));
  assert.deepEqual(room.notes, notes);
});

test("a Tandem file with the longest conversation opens again: conversation.json keeps the newest turns that fit", async () => {
  // #214 review round 1: 200 turns of 3,000 three-byte characters (and of characters JSON writes six bytes for) are
  // more than the reader takes, so the writer leaves the oldest turns out; the notes are always kept.
  const project = { bpm: 100, notes: [], drums: [] };
  for (const ch of ["€", "\u0001", "\u{1F3B8}"]) {
    const turns = Array.from({ length: TURNS_KEPT }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: ch.repeat(TURN_CHARS).slice(0, TURN_CHARS - 4) + i }));
    const notes = Array(NOTES_MAX).fill(ch.repeat(NOTE_CHARS).slice(0, NOTE_CHARS - 2) + "x");
    const zip = writeBundle({ project, conversation: { turns, notes } });
    const file = (await unzipFiles(zip)).get(CONVERSATION_FILE);
    assert.ok(file.length <= MAX_CONVERSATION_BYTES, String(file.length));
    const back = (await readBundle(zip)).conversation;
    assert.deepEqual(back.notes, cleanConversation({ notes }).notes);
    const kept = cleanConversation({ turns }).turns;
    assert.ok(back.turns.length > 0 && back.turns.length < kept.length);
    assert.deepEqual(back.turns, kept.slice(-back.turns.length));
    // #214 review round 2: the newest turns that fit, not fewer: one more turn would be past what the reader takes.
    const oneMore = JSON.stringify({ format: "tandem-conversation", version: 1, turns: kept.slice(-(back.turns.length + 1)), notes: back.notes }, null, 2);
    assert.equal(JSON.parse(oneMore).turns.length, back.turns.length + 1);
    assert.ok(bytes(oneMore) > MAX_CONVERSATION_BYTES, `${back.turns.length + 1} turns are ${bytes(oneMore)} bytes`);
    // And the file is exactly what the writer gives for those turns, so the count above is the writer's own text.
    assert.equal(new TextDecoder().decode(file), conversationJson({ turns: back.turns, notes: back.notes }));
  }
  // A conversation that fits is written whole.
  const small = { turns: [{ role: "user", content: "hi" }], notes: [] };
  assert.deepEqual(readConversation(conversationJson(small)), small);
});

test("a stored conversation is read back only for the song it was stored with", () => {
  // #214 review round 1: a second tab on another song writes its conversation under the same key.
  const c = { turns: [{ role: "user", content: "hi" }], notes: ["Darker"] };
  const stored = storedConversation(c, "song-a");
  assert.equal(stored.song, "song-a");
  assert.deepEqual(conversationOf(stored, "song-a"), c);
  assert.deepEqual(conversationOf(stored, "song-b"), emptyConversation());
  assert.deepEqual(conversationOf(c, "song-a"), emptyConversation());
  assert.deepEqual(conversationOf({ ...c, song: "" }, ""), emptyConversation());
  assert.deepEqual(conversationOf(null, "song-a"), emptyConversation());
  assert.notEqual(conversationKey("song-a"), conversationKey("song-b"));
  assert.ok(![DRAFT_KEY, DRAFT_SONG_KEY, CONVERSATIONS_KEY].includes(conversationKey("song-a")));
});

test("an empty stored conversation is still the song's, so a tab learns another tab cleared it", () => {
  // #214 review round 7: storedFor tells this song's empty conversation from none stored or another song's.
  const cleared = storedConversation(emptyConversation(), "song-a");
  assert.deepEqual(storedFor(cleared, "song-a"), emptyConversation());
  assert.equal(storedFor(cleared, "song-b"), null);
  assert.equal(storedFor(undefined, "song-a"), null);
  assert.equal(storedFor({ turns: [], notes: [] }, "song-a"), null);
  assert.equal(storedFor(cleared, ""), null);
});

const own = (song, c, songs = [], draft = null) => [[conversationKey(song), storedConversation(c, song)],
  [CONVERSATIONS_KEY, { songs: [{ song, digest: conversationDigest(c) }, ...songs.map(s => ({ song: s }))], draft, gone: [] }]];

test("each song's conversation is kept under a key of its own, the songs listed latest first (#214 review round 9)", () => {
  const c = { turns: [], notes: ["Only in song A"] };
  assert.deepEqual(conversationKeys("song-a"), [conversationKey("song-a"), CONVERSATIONS_KEY]);
  assert.deepEqual(conversationWrites(undefined, "song-a", c), own("song-a", c));
  assert.deepEqual(conversationWrites(["song-b", "song-a", "song-c"], "song-a", c), own("song-a", c, ["song-b", "song-c"]));
  // Past SONGS_KEPT the songs written longest ago are removed.
  const many = Array.from({ length: SONGS_KEPT }, (_, i) => `s${i}`);
  const writes = conversationWrites(many, "new", c);
  assert.deepEqual(writes[1], [CONVERSATIONS_KEY, { songs: [{ song: "new", digest: conversationDigest(c) }, ...many.slice(0, SONGS_KEPT - 1).map(song => ({ song }))], draft: null, gone: [{ song: `s${SONGS_KEPT - 1}` }] }]);
  assert.deepEqual(writes.slice(2), [[conversationKey(`s${SONGS_KEPT - 1}`), undefined]]);
  // A new song with nothing said takes no place; a song with a stored conversation keeps even an empty one (a clear).
  assert.deepEqual(keepWrites(undefined, [], "song-a", emptyConversation()), []);
  assert.deepEqual(keepWrites(storedConversation(c, "song-a"), ["song-a"], "song-a", emptyConversation()), own("song-a", emptyConversation()));
  assert.deepEqual(keepWrites(storedConversation(c, "song-b"), [], "song-a", emptyConversation()), []);
  // Writing the draft writes its song id with it, and the tab's conversation only when none is stored for the song.
  const project = { bpm: 90, notes: [], drums: [] };
  const draft = [[DRAFT_KEY, project], [DRAFT_SONG_KEY, "song-a"], [DRAFT_DIGEST_KEY, draftDigest(project)], [DRAFT_STAMP_KEY, null]];
  // Round 10: the list names the draft's song, once.
  const named = (songs = []) => [CONVERSATIONS_KEY, { songs, draft: "song-a", gone: [] }];
  assert.deepEqual(draftWrites(storedConversation(emptyConversation(), "song-a"), ["song-a"], "song-a", project, c), [...draft, named([{ song: "song-a" }])]);
  assert.deepEqual(draftWrites(storedConversation(emptyConversation(), "song-a"), { songs: [{ song: "song-a" }], draft: "song-a", gone: [] }, "song-a", project, c), draft);
  assert.deepEqual(draftWrites(undefined, [], "song-a", project, c), [...draft, ...own("song-a", c, [], "song-a")]);
  assert.deepEqual(draftWrites(undefined, [], "song-a", project, emptyConversation()), [...draft, named()]);
  // Round 21: with the draft's time read in the same transaction stamped beside the song id. Round 23: a time a studio
  // from before JAM.1 wrote (a whole millisecond) becomes this release's half millisecond after it, written as the time too.
  assert.deepEqual(draftWrites(undefined, [], "song-a", project, emptyConversation(), 1765000000000).slice(0, 5),
    [...draft.slice(0, 3), [DRAFT_TIME_KEY, 1765000000000.5], [DRAFT_STAMP_KEY, 1765000000000.5]]);
  // A time this release wrote stays, and only the stamp is written.
  assert.deepEqual(draftWrites(undefined, [], "song-a", project, emptyConversation(), 1765000000000.5).slice(0, 4),
    [...draft.slice(0, 3), [DRAFT_STAMP_KEY, 1765000000000.5]]);
  // Round 23: a draft that changed has its new time written in the same writes as the draft, never on its own.
  assert.deepEqual(draftWrites(undefined, [], "song-a", project, emptyConversation(), 1765000000000.5, 1765000009999).slice(0, 5),
    [...draft.slice(0, 3), [DRAFT_TIME_KEY, 1765000009999.5], [DRAFT_STAMP_KEY, 1765000009999.5]]);
  assert.deepEqual(draftWritesWith(undefined, [], "song-a", project, emptyConversation(), null, null, 1765000009999)[0].slice(0, 5),
    [...draft.slice(0, 3), [DRAFT_TIME_KEY, 1765000009999.5], [DRAFT_STAMP_KEY, 1765000009999.5]]);
  assert.deepEqual(draftKeys("song-a"), [...conversationKeys("song-a"), DRAFT_TIME_KEY]);
});

test("Undo back to a song after both tabs moved on keeps the note another tab cleared (#214 review round 9)", async () => {
  const kv = memoryKV();
  const change = (song, fn) => kv.updateMany(conversationKeys(song), ([stored, songs]) => fn(stored, songs));
  const draft = (song, c) => kv.updateMany(conversationKeys(song), ([stored, songs]) => [draftWrites(stored, songs, song, { bpm: 90 }, c), null]);
  // Tab A on song S1 keeps a note; then A starts a new song S2.
  const noted = { turns: [], notes: ["Cleared in tab B"] };
  await change("S1", (stored, songs) => notesWrites(stored, songs, "S1", emptyConversation(), noted.notes));
  await draft("S1", noted);
  await draft("S2", emptyConversation());
  // Tab B, on S1, makes it the draft again and clears its note, then starts a new song S3.
  await draft("S1", noted);
  await change("S1", (stored, songs) => notesWrites(stored, songs, "S1", noted, []));
  await draft("S3", emptyConversation());
  // Undo in A brings S1 back with its cached note: the stored (cleared) one is the song's, and A's next draft write keeps it.
  const back = await change("S1", (stored, songs) => restoreWrites(stored, songs, "S1", noted));
  assert.deepEqual(back, emptyConversation());
  await draft("S1", back);
  assert.deepEqual(kv.data.get(conversationKey("S1")).notes, []);
  // Even with A's stale note passed in, the draft write leaves the stored conversation alone.
  await draft("S1", noted);
  assert.deepEqual(kv.data.get(conversationKey("S1")).notes, []);
});

test("the draft's song is never removed past SONGS_KEPT, and a removed song does not bring back a cleared note (#214 review round 10)", async () => {
  const kv = memoryKV(), stale = { turns: [], notes: ["Cleared"] };
  const change = (song, fn) => kv.updateMany(conversationKeys(song), ([stored, list]) => fn(stored, list));
  // The draft's song keeps a note, then clears it; SONGS_KEPT other songs are written after it.
  await change("draft", (x, l) => [draftWrites(x, l, "draft", { bpm: 110 }, stale), null]);
  await change("draft", (x, l) => notesWrites(x, l, "draft", stale, []));
  for (let i = 0; i < SONGS_KEPT; i++) await change(`old${i}`, (x, l) => notesWrites(x, l, `old${i}`, stale, ["other"]));
  assert.deepEqual(kv.data.get(conversationKey("draft")).notes, [], "the draft's song is still kept");
  assert.deepEqual(await change("draft", (x, l) => restoreWrites(x, l, "draft", stale)), emptyConversation());
  // old0 was removed. A tab still holding the cleared note does not bring it back by Undo or by taking the draft.
  await change("old0", (x, l) => notesWrites(x, l, "old0", stale, []));
  for (let i = 0; i < SONGS_KEPT; i++) await change(`new${i}`, (x, l) => notesWrites(x, l, `new${i}`, stale, ["other"]));
  assert.equal(kv.data.get(conversationKey("old0")), undefined);
  assert.deepEqual(await change("old0", (x, l) => restoreWrites(x, l, "old0", stale)), emptyConversation());
  await change("old0", (x, l) => [draftWrites(x, l, "old0", { bpm: 90 }, stale), null]);
  assert.equal(kv.data.get(conversationKey("old0")), undefined);
  // new0 was removed too (the draft's song keeps its place). A tab holding the conversation new0 had when removed brings it
  // back, and it is listed again.
  const had = { turns: [], notes: ["other"] };
  assert.equal(kv.data.get(conversationKey("new0")), undefined);
  assert.deepEqual(await change("new0", (x, l) => restoreWrites(x, l, "new0", { turns: [], notes: ["older"] })), emptyConversation());
  assert.deepEqual(await change("new0", (x, l) => restoreWrites(x, l, "new0", had)), had);
  assert.deepEqual(kv.data.get(conversationKey("new0")).notes, ["other"]);
  assert.ok(!readSongs(kv.data.get(CONVERSATIONS_KEY)).gone.some(e => e.song === "new0"));
  assert.ok(readSongs(kv.data.get(CONVERSATIONS_KEY)).songs.length <= SONGS_KEPT);
});

test("the stored song id is the draft's only while the digest beside it is the draft's (#214 review round 3)", () => {
  const draft = { bpm: 90, notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const copy = structuredClone(draft);
  assert.equal(draftDigest(copy), draftDigest(draft), "the same draft read back has the same digest");
  assert.notEqual(draftDigest({ ...draft, bpm: 91 }), draftDigest(draft));
  assert.notEqual(draftDigest({ bpm: 90, notes: [], drums: [] }), draftDigest(draft));
  const T = 1765000000000;
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), T, T), "song-a");
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), null, undefined), "song-a", "no time yet, stamped as none");
  // An older Tandem wrote the draft alone: the digest beside the id is another draft's, or none at all.
  const blank = { bpm: 100, notes: [], drums: [] };
  assert.equal(draftSongOf(blank, "song-a", draftDigest(draft), T, T), null);
  assert.equal(draftSongOf(draft, "song-a", undefined, T, T), null);
  assert.equal(draftSongOf(draft, undefined, draftDigest(draft), T, T), null);
  assert.equal(draftSongOf(draft, "", draftDigest(draft), T, T), null);
  // Round 21: an older Tandem writes a new time before each changed draft it writes, so a draft of its that looks the
  // same as the song's is another song; so is a draft with no stamp beside its id.
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), T, T + 5), null);
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), null, T), null);
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), undefined, undefined), null);
  // Round 23: a draft of an older Tandem written in the very millisecond of this release's stamp is another song still:
  // this release stamps half a millisecond on, an older Tandem's time is always whole.
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), T + 0.5, T), null);
  assert.equal(draftSongOf(copy, "song-a", draftDigest(draft), T + 0.5, T + 0.5), "song-a");
  // Start-up gives the draft it read the tab's id only while neither the draft nor the id beside it changed, stamped
  // with the time read in that transaction.
  const claimed = (time, ...also) => [[DRAFT_SONG_KEY, "new"], [DRAFT_DIGEST_KEY, draftDigest(draft)], ...also, [DRAFT_STAMP_KEY, time]];
  assert.deepEqual(claimKeys, [DRAFT_KEY, DRAFT_SONG_KEY, DRAFT_TIME_KEY]);
  // Round 23: an older Tandem's whole-millisecond time is moved half a millisecond on, so its next write cannot match.
  assert.deepEqual(claimWrites(draft, "old", copy, "old", "new", T), claimed(T + 0.5, [DRAFT_TIME_KEY, T + 0.5]));
  assert.deepEqual(claimWrites(draft, "old", copy, "old", "new", T + 0.5), claimed(T + 0.5));
  assert.deepEqual(claimWrites(draft, undefined, copy, undefined, "new"), claimed(null));
  assert.deepEqual(claimWrites(draft, "old", blank, "old", "new", T), []);
  assert.deepEqual(claimWrites(draft, "old", copy, "other", "new", T), []);
});

test("a reply is added to the conversation as stored, and its notes kept only while the notes are those sent (#214 review round 3)", () => {
  const reply = { user: "darker", assistant: "Darker.", sent: ["The old note"], notes: ["Model using the old note"] };
  const turns = [{ role: "user", content: "darker" }, { role: "assistant", content: "Darker." }];
  // Nothing changed meanwhile: the reply's notes are kept.
  assert.deepEqual(withReply({ turns: [], notes: ["The old note"] }, reply), { turns, notes: ["Model using the old note"] });
  // The notes changed meanwhile, or the reply brought none: the notes stay.
  assert.deepEqual(withReply({ turns: [], notes: ["Keep my newer edit"] }, reply), { turns, notes: ["Keep my newer edit"] });
  assert.deepEqual(withReply({ turns: [], notes: ["The old note"] }, { ...reply, notes: null }), { turns, notes: ["The old note"] });
  // Another tab on this song kept a turn and a note: the stored conversation is the base.
  const earlier = [{ role: "user", content: "from tab B" }, { role: "assistant", content: "Noted." }];
  const stored = storedConversation({ turns: earlier, notes: ["Keep my newer edit"] }, "song-a");
  const local = { turns: [], notes: ["The old note"] };
  const next = { turns: [...earlier, ...turns], notes: ["Keep my newer edit"] };
  assert.deepEqual(replyWrites(stored, ["song-a"], "song-a", local, reply), [own("song-a", next), next]);
  // Stored for another song (or none): the tab's own is the base.
  const mine = { turns, notes: ["Model using the old note"] };
  assert.deepEqual(replyWrites(storedConversation(local, "song-b"), [], "song-a", local, reply), [own("song-a", mine), mine]);
  assert.deepEqual(replyWrites(undefined, ["song-b"], "song-a", local, reply), [own("song-a", mine, ["song-b"]), mine]);
});

test("#214 review round 17: a notes edit whose write failed is carried by the next write that succeeds", () => {
  const stored = storedConversation({ turns: [], notes: ["Stored"] }, "song-a");
  // The box showed Stored; First edit was added but not kept, so the tab shows both and the base stays Stored.
  const local = { turns: [], notes: ["Stored", "First edit"] };
  const pending = { base: ["Stored"], mine: ["Stored", "First edit"] };
  // A second edit made from the box (which held First edit) is merged against the base that was kept: both stay.
  const both = { turns: [], notes: ["Stored", "First edit", "Second edit"] };
  assert.deepEqual(notesWrites(stored, ["song-a"], "song-a", local, ["Stored", "First edit", "Second edit"], pending.base),
    [own("song-a", both), both]);
  // A reply written next carries the unkept edit too, and its notes, sent with First edit, are fresh.
  const turns = [{ role: "user", content: "darker" }, { role: "assistant", content: "Darker." }];
  const reply = { user: "darker", assistant: "Darker.", sent: ["Stored", "First edit"], notes: null };
  const next = { turns, notes: ["Stored", "First edit"] };
  assert.deepEqual(replyWrites(stored, ["song-a"], "song-a", local, reply, pending), [own("song-a", next), next]);
  const fresh = { turns, notes: ["Darker now"] };
  assert.deepEqual(replyWrites(stored, ["song-a"], "song-a", local, { ...reply, notes: ["Darker now"] }, pending),
    [own("song-a", fresh), fresh]);
  // A line another tab removed meanwhile stays removed; with no pending edit, the reply is as before.
  assert.deepEqual(withPending({ turns: [], notes: ["Other"] }, pending), { turns: [], notes: ["First edit", "Other"] });
  assert.deepEqual(withPending({ turns: [], notes: ["Stored"] }, null), { turns: [], notes: ["Stored"] });
});

test("#214 review round 5: notes changed in a tab replace the stored conversation's, keeping turns another tab kept", () => {
  const earlier = [{ role: "user", content: "darker" }, { role: "assistant", content: "Darker." }];
  const stored = storedConversation({ turns: earlier, notes: ["The old note"] }, "song-a");
  const local = { turns: [], notes: ["The old note"] };
  const next = { turns: earlier, notes: ["A note from tab B"] };
  assert.deepEqual(notesWrites(stored, ["song-a"], "song-a", local, ["A note from tab B"]), [own("song-a", next), next]);
  // Stored for another song (or none): the tab's own turns.
  const mine = { turns: [], notes: ["A note from tab B"] };
  assert.deepEqual(notesWrites(storedConversation(local, "song-b"), [], "song-a", local, ["A note from tab B"]), [own("song-a", mine), mine]);
});

test("a song brought back by Undo takes its stored conversation, even an empty one, and writes its own only when none is stored", () => {
  // #214 review round 8: another tab cleared the song's one note while this tab was on another song; Undo here must not
  // write the note back.
  const local = { turns: [], notes: ["Cleared in the other tab"] };
  const [writes, c] = restoreWrites(storedConversation(emptyConversation(), "s1"), ["s1"], "s1", local);
  assert.deepEqual(writes, []);
  assert.deepEqual(c, emptyConversation());
  const kept = { turns: [], notes: ["Changed in the other tab"] };
  assert.deepEqual(restoreWrites(storedConversation(kept, "s1"), ["s1"], "s1", local), [[], kept]);
  // None stored for the song: the tab's own is the song's, written; an empty one is not.
  assert.deepEqual(restoreWrites(undefined, ["s2"], "s1", local), [own("s1", local, ["s2"]), local]);
  assert.deepEqual(restoreWrites(undefined, [], "s1", emptyConversation()), [[], emptyConversation()]);
});

test("a song removed past SONGS_KEPT sends, keeps a reply and keeps notes without a note another tab cleared (#214 review round 11)", () => {
  const stale = { turns: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], notes: ["Cleared"] };
  const gone = { songs: [], gone: [{ song: "old", digest: conversationDigest(emptyConversation()) }] };
  // The read before a request: the removed song's older copy is not what is sent.
  assert.deepEqual(latestFor(undefined, gone, "old", stale), emptyConversation());
  // The copy the song had when it was removed is still this tab's to keep, and a song never removed keeps the tab's own.
  const had = { songs: [], gone: [{ song: "old", digest: conversationDigest(stale) }] };
  assert.deepEqual(latestFor(undefined, had, "old", stale), stale);
  assert.deepEqual(latestFor(undefined, { songs: [] }, "old", stale), stale);
  // A stored conversation is always the latest.
  assert.deepEqual(latestFor(storedConversation({ turns: [], notes: ["Theirs"] }, "old"), gone, "old", stale), { turns: [], notes: ["Theirs"] });
  // A reply that comes back after the song was removed is added to none, so the cleared note is not kept again.
  const [, next] = replyWrites(undefined, gone, "old", stale, { user: "again", assistant: "ok", sent: [], notes: null });
  assert.deepEqual(next.notes, []);
  assert.deepEqual(next.turns.map(t => t.content), ["again", "ok"]);
  // Notes changed in that tab replace the notes, without the older turns.
  const [, noted] = notesWrites(undefined, gone, "old", stale, ["New"]);
  assert.deepEqual(noted, { turns: [], notes: ["New"] });
});

test("#214 review round 13: an edit in a stale notes box is applied to the notes as they are now, so another tab's clear stays", () => {
  // Tab A removed the first of two notes; tab B, still showing both, added a third line and left the box.
  const shown = { turns: [], notes: ["Remove this", "Keep this"] };
  const stored = storedConversation({ turns: [], notes: ["Keep this"] }, "s");
  const [, saved] = notesWrites(stored, null, "s", shown, [...shown.notes, "New idea"]);
  assert.deepEqual(saved.notes, ["Keep this", "New idea"]);
  // A note the other tab added meanwhile stays, after this tab's.
  const added = storedConversation({ turns: [], notes: ["Remove this", "Keep this", "From tab A"] }, "s");
  assert.deepEqual(notesWrites(added, null, "s", shown, ["Keep this", "New idea"])[1].notes, ["Keep this", "New idea", "From tab A"]);
  // A note this tab removed stays removed, and one both tabs removed is not brought back.
  assert.deepEqual(notesWrites(stored, null, "s", shown, ["New idea"])[1].notes, ["New idea"]);
  // The box may have been shown from an earlier list than the tab's conversation now holds (`base`).
  const now = { turns: [], notes: ["Keep this"] };
  assert.deepEqual(notesWrites(stored, null, "s", now, ["Remove this", "Keep this", "New idea"], shown.notes)[1].notes, ["Keep this", "New idea"]);
  // Nothing changed elsewhere: the edit is kept as made, in its order, repeated lines included.
  const same = storedConversation(shown, "s");
  assert.deepEqual(notesWrites(same, null, "s", shown, ["Keep this", "Twice", "Twice"])[1].notes, ["Keep this", "Twice", "Twice"]);
});

test("#214 round 14: the note cap applies after a stale edit is merged", () => {
  const before = Array.from({ length: 12 }, (_, i) => String(i)), kept = before.slice(1);
  assert.deepEqual(mergeNotes(before, [...before, "New idea"], kept), [...kept, "New idea"]);
  assert.deepEqual(noteLines("a\n\n b \n" + before.join("\n")), ["a", "b", ...before]);
  // Over the cap after the merge, the first NOTES_MAX are kept.
  assert.deepEqual(mergeNotes(kept, [...kept, "x", "y"], kept), [...kept, "x"]);
});

// #214 review round 18: the studio's own talkWrite, keepNotes and keepReply (index.html lines), with a store that runs
// the song's writes one at a time in order, as IndexedDB does: each reads what the writes before it left.
function studioTalk(stored) {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8").split("\n");
  const line = start => { const l = page.find(x => x.startsWith(start)); assert.ok(l, `index.html has ${start}`); return l; };
  const queued = [];
  const store = { value: stored };
  const env = {
    chatNow: { turns: [], notes: ["Base"] }, songSerial: 1, notesTyped: true, notesBase: [], chats: new Map(), lost: [],
    talkEdits: createPendingEdits(), queued, store,
    kv: { updateMany: (_, fn) => new Promise((resolve, reject) => queued.push({ fn, resolve, reject })) },
  };
  // Runs the next queued write against the store: `ok` false aborts it, so the store keeps what it had.
  env.run = async (ok = true) => {
    const { fn, resolve, reject } = queued.shift();
    const [, next] = fn([store.value, undefined]);
    if (ok) { store.value = storedConversation(next, "song"); resolve(next); } else reject(new Error("write aborted"));
    for (let i = 0; i < 5; i++) await Promise.resolve();
  };
  const body = [line("function talkWrite("), line("const talkBad="), line("function talkUnsaved("),
    line("function talkRescue("), line("function keepReply("), line("function keepNotes("), line("function keepRestored("), line("async function storedChat(")].join("\n");
  const make = new Function("env", "withReply", "replyWrites", "notesWrites", "mergeNotes", "mergeNoteLines", "withPending",
    "latestFor", "NOTES_MAX", "conversationKeys", "notesText", "restoreWrites", "cleanConversation", `
    let {chatNow, songSerial, notesTyped, notesBase, chats, talkEdits, kv} = env;
    const recoveringChat = null, songId = () => "song", held = p => p, talkLost = e => env.lost.push(e), renderChat = () => {}, rescueRefresh = () => {}, wasRefresh = () => {};
    const $ = () => ({ value: "" });
    ${body}
    return { keepReply, keepNotes, keepRestored, storedChat, talkUnsaved, talkRescue, now: () => chatNow,
      setSerial: s => { songSerial = s; }, setKv: v => { kv = v; }, setNow: c => { chatNow = c; } };`);
  return Object.assign(env, make(env, withReply, replyWrites, notesWrites, mergeNotes, mergeNoteLines, withPending, latestFor,
    NOTES_MAX, conversationKeys, notesText, restoreWrites, cleanConversation));
}

function studioRecovery() {
  const page = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const functions = page.match(/^function (?:takeBack|keepNotes|talkWrite|songId|saveDraft|renderChat)\(.*$/gm).join("\n");
  const store = memoryKV(Object.fromEntries([
    ...draftWrites(null, null, "new", { bpm: 100 }, emptyConversation()),
    [DRAFT_WAS_KEY, { song: "new", was: "old" }],
    [conversationKey("old"), storedConversation({ notes: ["prior"] }, "old")],
  ]));
  let release;
  let jobs = new Promise(resolve => { release = resolve; });
  const kv = {
    updateMany(keys, fn) {
      const write = jobs.then(() => store.updateMany(keys, fn));
      jobs = write.catch(() => {});
      return write;
    },
  };
  const studio = new Function("kv", ...Object.keys(conversation), `
    const songSerial=1, songIds=new Map([[1,"new"]]), chats=new Map(), talkEdits=createPendingEdits();
    let chatNow=emptyConversation(), wasOffer={serial:1,song:"new",was:"old"}, recoveringChat=null;
    const state={bpm:100}, draftQuiet=false, talkBad=new Set();
    let draftJson=JSON.stringify(state), draftSeq=0, draftSettled=0;
    let afterRecovery;
    const status=text=>{if(text==="The conversation from before is back."&&afterRecovery)queueMicrotask(()=>queueMicrotask(afterRecovery))};
    const held=p=>p, wasRefresh=status, rescueRefresh=status, draftUnkept=status;
    const asking=new Set(), projectEpoch=1, message=status, CHAT_WELCOME="";
    const box={
      text:"", selectionStart:0, selectionEnd:0,
      get value(){return this.text},
      set value(text){this.text=text; this.selectionStart=this.selectionEnd=text.length}
    };
    const document={activeElement:null};
    const $=id=>id==="chatnotes"?box:{replaceChildren:status};
    let notesTyped=false, notesBase=[];
    ${functions}
    return {
      takeBack, keepNotes, box,
      changeTempo(bpm){state.bpm=bpm;saveDraft()},
      whenRecoveryFinishes(fn){afterRecovery=fn},
      typeNotes(text,start,end){box.value=text;box.selectionStart=start;box.selectionEnd=end;notesTyped=true;document.activeElement=box}
    };
  `)(kv, ...Object.values(conversation));
  return {
    ...studio, store,
    async finish() { release(); await new Promise(setImmediate); await jobs; },
  };
}

test("a note committed during recovery is merged into the recovered song", async () => {
  const t = studioRecovery();
  t.takeBack();
  t.keepNotes(["edit"], []);
  await t.finish();
  assert.equal(await t.store.get(DRAFT_SONG_KEY), "old");
  assert.deepEqual((await t.store.get(conversationKey("old"))).notes, ["edit", "prior"]);
  assert.equal(t.box.value, "edit\nprior");
});

test("a draft saved during recovery keeps the recovered song id", async () => {
  const t = studioRecovery();
  t.takeBack();
  t.changeTempo(120);
  await t.finish();
  assert.deepEqual(await t.store.get(DRAFT_KEY), { bpm: 120 });
  assert.equal(await t.store.get(DRAFT_SONG_KEY), "old");
});

test("a draft saved as recovery finishes follows the draft already queued", async () => {
  const t = studioRecovery();
  t.takeBack();
  t.changeTempo(120);
  t.whenRecoveryFinishes(() => t.changeTempo(130));
  await t.finish();
  assert.deepEqual(await t.store.get(DRAFT_KEY), { bpm: 130 });
});

test("a recovery refresh preserves the selection in the active notes box", async () => {
  const t = studioRecovery();
  t.takeBack();
  t.typeNotes("Quiet bridge.", 6, 12);
  await t.finish();
  assert.equal(t.box.value, "Quiet bridge.");
  assert.deepEqual([t.box.selectionStart, t.box.selectionEnd], [6, 12]);
});

test("an old song's notes save does not say anything once another song is open", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  let status = "";
  t.keepNotes([], ["Base"], () => { status = "Old notes saved"; });
  t.setSerial(2);
  status = "New song";
  await t.run();
  assert.deepEqual(t.store.value.notes, []);
  assert.equal(status, "New song");
});

for (const first of ["kept", "aborted", "in flight"]) {
  test(`#214 review round 18: a note added then removed at once is removed, the first write ${first}`, async () => {
    const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
    t.keepNotes(["Base", "Remove this"], ["Base"]);
    if (first !== "in flight") await t.run(first === "kept");
    t.keepNotes(["Base"], t.now().notes);
    if (first === "in flight") {
      // The second write reads before the first one's outcome reaches the tab (the reviewer's repro): both read in order.
      for (const { fn } of t.queued.splice(0)) t.store.value = storedConversation(fn([t.store.value, undefined])[1], "song");
      assert.deepEqual(cleanConversation(t.store.value).notes, ["Base"]);
      return;
    }
    await t.run();
    assert.deepEqual(cleanConversation(t.store.value).notes, ["Base"]);
  });
}

test("#214 review round 18: a reply whose write aborted is kept by the next reply's write, once", async () => {
  for (const stored of [storedConversation({ turns: [], notes: ["Base"] }, "song"), undefined]) {
    const t = studioTalk(stored);
    t.keepReply({ user: "First question", assistant: "First answer.", sent: ["Base"], notes: null });
    await t.run(false);
    assert.equal(t.lost.length, 1);
    t.keepReply({ user: "Second question", assistant: "Second answer.", sent: ["Base"], notes: null });
    await t.run();
    const want = ["First question", "First answer.", "Second question", "Second answer."];
    assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content), want);
    // Both are kept now: a third reply adds only itself.
    t.keepReply({ user: "Third", assistant: "Third answer.", sent: ["Base"], notes: null });
    await t.run();
    assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content), [...want, "Third", "Third answer."]);
  }
});

test("#214 review round 18: an aborted notes edit and an aborted reply are both carried, in order, by the next write", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  t.keepNotes(["Base", "Kept later"], ["Base"]);
  await t.run(false);
  t.keepReply({ user: "Q", assistant: "A.", sent: ["Base", "Kept later"], notes: ["From the reply"] });
  await t.run(false);
  t.keepNotes([...t.now().notes, "Third"], t.now().notes);
  await t.run();
  const c = cleanConversation(t.store.value);
  assert.deepEqual(c.turns.map(x => x.content), ["Q", "A."]);
  assert.deepEqual(c.notes, ["From the reply", "Third"]);
});

test("#214 review round 19: a draft written while an earlier reply waits keeps that reply once", async () => {
  // The first reply's write aborts; a draft write (the next reply's tempo change) lands before that reply's own write,
  // with nothing stored for the song: the draft writes the reply waiting, so the next write does not add it again.
  const t = studioTalk(undefined);
  t.keepReply({ user: "First question", assistant: "First answer.", sent: ["Base"], notes: null });
  await t.run(false);
  const [writes, keeps] = draftWritesWith(undefined, undefined, "song", { bpm: 120 }, t.now(), t.talkEdits.of(1));
  const written = writes.find(([k]) => k === conversationKey("song"));
  assert.ok(written);
  t.store.value = written[1];
  t.talkEdits.kept(1, keeps);
  t.keepReply({ user: "Second question", assistant: "Second answer.", sent: ["Base"], notes: null });
  await t.run();
  assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content),
    ["First question", "First answer.", "Second question", "Second answer."]);
  // Without the pending edits handed over (the old draft write), the tab's conversation would be written as it shows.
  const stale = draftWritesWith(undefined, undefined, "song", { bpm: 120 }, t.now(), []);
  assert.deepEqual(stale[1], []);
});

test("#214 review round 19: a draft write over a stored conversation keeps no pending edit", () => {
  const stored = storedConversation({ turns: [], notes: ["Base"] }, "song");
  const edit = { local: { turns: [], notes: ["Base"] }, base: ["Base"], mine: ["Base", "New"] };
  const [writes, keeps] = draftWritesWith(stored, undefined, "song", { bpm: 120 }, { turns: [], notes: ["Base", "New"] }, [edit]);
  assert.ok(!writes.some(([k]) => k === conversationKey("song")));
  assert.deepEqual(keeps, []);
});

test("#214 review round 19: recovery closes once a lost edit is kept by a later write", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  t.keepNotes(["Base", "Mine"], ["Base"]);
  await t.run(false);
  assert.equal(t.talkUnsaved(), true);
  t.keepNotes([...t.now().notes, "More"], t.now().notes);
  assert.equal(t.talkEdits.of(1).length > 0, true);
  await t.run();
  assert.equal(t.talkUnsaved(), false);
  assert.equal(t.talkEdits.of(1).length > 0, false);
  assert.deepEqual(cleanConversation(t.store.value).notes, ["Base", "Mine", "More"]);
});

test("#214 review round 19: an edit still on its way is not a lost one", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  t.keepNotes(["Base", "Mine"], ["Base"]);
  assert.equal(t.talkUnsaved(), false);
  assert.equal(t.talkEdits.of(1).length > 0, true);
  await t.run();
  assert.equal(t.talkEdits.of(1).length > 0, false);
});

test("#214 review round 19: Undo back to a song keeps a note whose write failed", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  t.keepNotes(["Base", "Edited"], ["Base"]);
  await t.run(false);
  // Back on the song (restore), the tab shows its own copy with the edit; the stored one lacks it.
  t.keepRestored();
  await t.run();
  assert.deepEqual(t.now().notes, ["Base", "Edited"]);
  assert.deepEqual(cleanConversation(t.store.value).notes, ["Base", "Edited"]);
  assert.equal(t.talkUnsaved(), false);
});

test("JAM.1a: a reply that arrives after Undo queued the restore is kept once", async () => {
  const had = withReply(emptyConversation(), { user: "Q1", assistant: "A1.", sent: [], notes: null });
  const t = studioTalk(storedConversation(had, "song"));
  t.setNow(had);
  // Undo back to the song queues the restore; the reply comes before the restore's transaction reads.
  t.keepRestored();
  t.keepReply({ user: "Q2", assistant: "A2.", sent: [], notes: null });
  await t.run();
  await t.run();
  assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content), ["Q1", "A1.", "Q2", "A2."]);
  assert.deepEqual(t.now().turns.map(x => x.content), ["Q1", "A1.", "Q2", "A2."]);
  assert.equal(t.talkUnsaved(), false);
});

test("JAM.1a: a note kept while a refresh reads the stored conversation is not replaced by the older row", async () => {
  const t = studioTalk(storedConversation({ turns: [], notes: ["Base"] }, "song"));
  t.setNow({ turns: [], notes: ["Base"] });
  const reads = [], older = () => [storedConversation({ turns: [], notes: ["Base"] }, "song"), undefined];
  t.setKv({ ...t.kv, getMany: () => new Promise(resolve => { reads.push(resolve); }) });
  const refresh = t.storedChat();
  // While the read is in flight the person keeps a note; the read then resolves with the row from before it.
  t.keepNotes(["Base", "Mine"], ["Base"]);
  reads[0](older());
  // JAM.1b: the conversation changed meanwhile, so it is read again, and the note still being written is laid over that row.
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(reads.length, 2);
  reads[1](older());
  await refresh;
  assert.deepEqual(t.now().notes, ["Base", "Mine"]);
  await t.run();
  assert.deepEqual(cleanConversation(t.store.value).notes, ["Base", "Mine"]);
  assert.deepEqual(t.now().notes, ["Base", "Mine"]);
});

test("#214 review round 19: with no storage on this device, a notes edit says it was not kept and recovery opens", () => {
  const t = studioTalk(undefined);
  t.setKv(null);
  const told = [];
  t.keepNotes(["Base", "Mine"], ["Base"], (over, unsaved) => told.push(unsaved));
  assert.deepEqual(told, [true]);
  assert.equal(t.talkUnsaved(), true);
  t.talkRescue(1);
  assert.equal(t.talkUnsaved(), false);
  t.keepReply({ user: "Q", assistant: "A.", sent: ["Base", "Mine"], notes: null });
  assert.equal(t.talkUnsaved(), true);
});

test("#214 review round 19: restoreWrites carries pending edits over a stored or missing conversation", () => {
  const edit = { local: { turns: [], notes: ["Base"] }, base: ["Base"], mine: ["Base", "Edited"] };
  const stored = storedConversation({ turns: [], notes: ["Base"] }, "song");
  assert.deepEqual(restoreWrites(stored, undefined, "song", { turns: [], notes: ["Base", "Edited"] }, [edit])[1].notes, ["Base", "Edited"]);
  assert.deepEqual(restoreWrites(undefined, undefined, "song", { turns: [], notes: ["Base", "Edited"] }, [edit])[1].notes, ["Base", "Edited"]);
  assert.deepEqual(restoreWrites(stored, undefined, "song", { turns: [], notes: ["Base", "Edited"] })[0], []);
});

test("#214 review round 19: a draft written while a later reply's own write waits leaves that reply to it", async () => {
  // The reviewer's order: the first reply's write aborts; the second reply's action writes the draft before the second
  // reply's own write runs. The draft keeps the first (lost) reply only; the second reply's write adds the second once.
  const t = studioTalk(undefined);
  t.keepReply({ user: "First question", assistant: "First answer.", sent: ["Base"], notes: null });
  await t.run(false);
  t.keepReply({ user: "Second question", assistant: "Second answer.", sent: ["Base"], notes: null });
  const [writes, keeps] = draftWritesWith(undefined, undefined, "song", { bpm: 119 }, t.now(), t.talkEdits.of(1));
  t.store.value = writes.find(([k]) => k === conversationKey("song"))[1];
  assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content), ["First question", "First answer."]);
  t.talkEdits.kept(1, keeps);
  await t.run();
  assert.deepEqual(cleanConversation(t.store.value).turns.map(x => x.content),
    ["First question", "First answer.", "Second question", "Second answer."]);
  assert.equal(t.talkUnsaved(), false);
});

test("#214 round 25: a draft whose time an older Tandem moved keeps the earlier song's conversation to bring back", () => {
  const draft = { notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const rows = new Map(draftWrites(null, null, "song", draft, { turns: [], notes: ["bridge"] }, null, 100));
  // The older tab's time landed and its draft write did not (or it wrote this same draft): which, nobody can tell.
  rows.set(DRAFT_TIME_KEY, 101);
  const keys = [DRAFT_KEY, DRAFT_SONG_KEY, DRAFT_DIGEST_KEY, DRAFT_STAMP_KEY, DRAFT_TIME_KEY];
  const read = keys.map(k => rows.get(k));
  assert.equal(draftSongOf(...read), null, "the draft is another song");
  assert.equal(draftWasOf(...read), "song", "and the earlier song is kept to bring back");
  // A draft that is not the one the id was written with has no earlier song; nor has one this release stamped.
  assert.equal(draftWasOf({ notes: [], drums: [] }, ...read.slice(1)), null);
  rows.set(DRAFT_TIME_KEY, rows.get(DRAFT_STAMP_KEY));
  assert.equal(draftWasOf(...keys.map(k => rows.get(k))), null);
  // The claim writes the record beside the new id, only when there is an earlier song.
  const claim = new Map(claimWrites(draft, "song", draft, "song", "new", 101, "song"));
  assert.equal(claim.get(DRAFT_SONG_KEY), "new");
  assert.deepEqual(claim.get(DRAFT_WAS_KEY), { song: "new", was: "song" });
  assert.ok(!new Map(claimWrites(draft, "song", draft, "song", "new", 101)).has(DRAFT_WAS_KEY));
  assert.deepEqual(claimWrites(draft, "song", draft, "other", "new", 101, "song"), [], "another tab took the draft meanwhile");
  // It is offered for that song only, never for itself.
  assert.equal(wasOffered({ song: "new", was: "song" }, "new"), "song");
  assert.equal(wasOffered({ song: "new", was: "song" }, "later"), null);
  assert.equal(wasOffered({ song: "new", was: "new" }, "new"), null);
  assert.equal(wasOffered(undefined, "new"), null);
});

test("#214 round 25: bringing the earlier conversation back makes the draft that song again, only while nothing changed", () => {
  const earlier = storedConversation({ turns: [], notes: ["bridge"] }, "song");
  const list = { songs: [{ song: "song" }], draft: "song", gone: [] };
  // Round 27: the draft as the claim left it, the new song's: its digest, and its stamp beside its time.
  const draft = { notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const claimed = new Map(claimWrites(draft, "song", draft, "song", "new", 101, "song"));
  const mine = [draft, claimed.get(DRAFT_DIGEST_KEY), claimed.get(DRAFT_STAMP_KEY), claimed.get(DRAFT_TIME_KEY) ?? 101];
  assert.deepEqual(takeBackKeys("new", "song"), [DRAFT_SONG_KEY, DRAFT_WAS_KEY, conversationKey("song"), conversationKey("new"), CONVERSATIONS_KEY,
    DRAFT_KEY, DRAFT_DIGEST_KEY, DRAFT_STAMP_KEY, DRAFT_TIME_KEY]);
  const [writes, back] = takeBackWrites(["new", { song: "new", was: "song" }, earlier, undefined, list, ...mine], "new");
  assert.deepEqual(back, { turns: [], notes: ["bridge"] });
  const w = new Map(writes);
  assert.equal(w.get(DRAFT_SONG_KEY), "song");
  assert.equal(w.get(DRAFT_WAS_KEY), undefined);
  assert.ok(w.has(DRAFT_WAS_KEY), "the record is removed");
  assert.equal(w.get(CONVERSATIONS_KEY).draft, "song", "the earlier song is the draft's again, so it is never removed");
  // Another tab took the draft, the new song has a conversation of its own, or the earlier one is gone: nothing is written.
  assert.deepEqual(takeBackWrites(["other", { song: "new", was: "song" }, earlier, undefined, list, ...mine], "new"), [[], null]);
  const own = storedConversation({ turns: [], notes: ["mine"] }, "new");
  assert.deepEqual(takeBackWrites(["new", { song: "new", was: "song" }, earlier, own, list, ...mine], "new"), [[], null]);
  assert.deepEqual(takeBackWrites(["new", { song: "new", was: "song" }, undefined, undefined, list, ...mine], "new"), [[], null]);
  assert.deepEqual(takeBackWrites(["new", { song: "new", was: "song" }, storedConversation({}, "song"), undefined, list, ...mine], "new"), [[], null]);
  // An empty conversation stored for the new song is none of its own.
  assert.equal(takeBackWrites(["new", { song: "new", was: "song" }, earlier, storedConversation({}, "new"), list, ...mine], "new")[1].notes[0], "bridge");
});

test("#214 round 27: a draft an older Tandem saved after the offer is never given the earlier song back", () => {
  const draft = { notes: [{ m: 60, t: 0, d: 1 }], drums: [] };
  const db = new Map(draftWrites(null, null, "previous", draft, { turns: [], notes: ["bridge"] }, null, 100));
  for (const [k, v] of claimWrites(draft, "previous", draft, "previous", "current", 101, "previous")) db.set(k, v);
  const rows = () => takeBackKeys("current", "previous").map(k => db.get(k));
  assert.ok(takeBackWrites(rows(), "current")[1], "offered while the draft is still the current song's");
  // The older tab saves another draft: its time, then the draft; the id and the record stay as they were.
  db.set(DRAFT_KEY, { notes: [], drums: [] });
  db.set(DRAFT_TIME_KEY, 102);
  assert.deepEqual(takeBackWrites(rows(), "current"), [[], null]);
  // Its time alone moving is enough: the draft is then another song too.
  db.set(DRAFT_KEY, draft);
  assert.deepEqual(takeBackWrites(rows(), "current"), [[], null]);
});

test("#214 round 27: a second failed draft write from an older Tandem keeps the first one's earlier song", () => {
  const record = { song: "middle", was: "first" };
  // The song the first such write made has nothing of its own: the earlier song is carried forward.
  assert.equal(wasToKeep("middle", record, undefined), "first");
  assert.equal(wasToKeep("middle", record, storedConversation({}, "middle")), "first");
  // A conversation of its own makes it the song to bring back; a record for another song, or none, changes nothing.
  assert.equal(wasToKeep("middle", record, storedConversation({ turns: [], notes: ["its own"] }, "middle")), "middle");
  assert.equal(wasToKeep("middle", { song: "other", was: "first" }, undefined), "middle");
  assert.equal(wasToKeep("middle", undefined, undefined), "middle");
  assert.equal(wasToKeep(null, record, undefined), null);
});

test("Bring it back shows the recovered conversation without writing it again over a note another tab kept", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const source = html.match(/^function (?:keepChat|setChat|takeBack)\(.*$/gm).join("\n");
  const run = new Function("cleanConversation", "conversationKeys", "keepWrites", "createPendingEdits", "withPending", source + "\n" + `
    let chatNow, saved = {song: "previous", turns: [], notes: ["earlier"]}, took = false, shown = null, recoveringChat = null;
    const songSerial = 1, songIds = new Map([[1, "current"]]), chats = new Map(), talkBad = new Set();
    const talkEdits = createPendingEdits();
    const wasRefresh = () => {}, renderChat = () => { shown = chatNow; }, status = () => {}, rescueRefresh = () => {}, held = x => x;
    const notesTyped = false, notesBase = [], $ = () => ({value: ""});
    const songId = () => songIds.get(1), takeBackKeys = () => ["recovery"], takeBackWrites = () => [[], saved];
    let wasOffer = {serial: 1, song: "current", was: "previous"};
    const kv = {async updateMany(keys, fn) {
      if (keys[0] === "recovery") { const [, back] = fn([]); saved = {...saved, notes: ["peer edit"]}; took = true; return back; }
      const [writes, out] = fn([saved, undefined]);
      for (const [key, value] of writes) if (key === "conversation:previous") saved = value;
      return out;
    }};
    takeBack();
    return async () => { await new Promise(setImmediate); return [took, saved.notes, shown?.notes, songIds.get(1), chats.get(1)?.notes]; };`);
  assert.deepEqual(await run(cleanConversation, conversationKeys, keepWrites, createPendingEdits, withPending)(), [true, ["peer edit"], ["earlier"], "previous", ["earlier"]]);
});

test("#214 round 29: notes typed while Bring it back is on its way stay as typed, on their own baseline", async () => {
  const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const source = html.match(/^function (?:takeBack|renderChat)\(.*$/gm).join("\n");
  const run = new Function("cleanConversation", "notesText", "createPendingEdits", "withPending", source + "\n" + `
    let finish, notesTyped = false, notesBase = [], chatNow = {turns: [], notes: []}, recoveringChat = null;
    const songSerial = 1, projectEpoch = 0, CHAT_WELCOME = "", asking = new Set(), songIds = new Map([[1, "new"]]), chats = new Map();
    const talkEdits = createPendingEdits();
    const notes = {value: ""}, $ = id => id === "chatnotes" ? notes : {replaceChildren() {}};
    const message = () => {}, wasRefresh = () => {}, status = () => {}, held = x => x, takeBackKeys = () => [];
    const takeBackWrites = () => [[], {turns: [], notes: ["Earlier"]}];
    let wasOffer = {serial: 1, song: "new", was: "old"};
    const kv = {updateMany(keys, fn) { const [, back] = fn([]); return new Promise(resolve => { finish = () => resolve(back); }); }};
    takeBack();
    const base = notesBase;
    notes.value = "Quiet bridge"; notesTyped = true;
    finish();
    return async () => { await new Promise(setImmediate); return [notes.value, notesTyped, notesBase === base, chatNow.notes, chats.get(1)?.notes]; };`);
  assert.deepEqual(await run(cleanConversation, notesText, createPendingEdits, withPending)(), ["Quiet bridge", true, true, ["Earlier"], ["Earlier"]]);
});
