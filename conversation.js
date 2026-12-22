import { DRAFT_KEY, DRAFT_SONG_KEY, DRAFT_DIGEST_KEY, DRAFT_TIME_KEY, DRAFT_STAMP_KEY, DRAFT_WAS_KEY, draftStamp, stampWrites, draftDigest } from "./storage.js";

// JAM.1: the conversation belongs to the song. The chat's turns and the session notes are kept with the
// song (on the device beside the draft, with each version, conversation.json in the Tandem file and the
// project folder), never in the project, so the project schema and /api/chat's ChatProject do not change.
// Each chat request carries the last TURNS_SENT turns as `history` and the notes as `notes`; the model
// returns the notes brought up to date in its reply (tandem_backend.py clean_notes clamps them the same
// way), and the person can read and edit them. DOM-free so Node tests import it directly.

export const NOTES_MAX = 12;
export const NOTE_CHARS = 160;
// The same cap as tandem_backend.py ChatTurn.content: a remembered turn is sent back as history.
export const TURN_CHARS = 3000;
// The turns kept with a song; older ones are dropped (the notes keep what matters of them).
export const TURNS_KEPT = 200;
// The turns sent with each request (tandem_backend.py chat_messages reads the last 10).
export const TURNS_SENT = 10;
export const CONVERSATION_FILE = "conversation.json";
// #214 review round 9: each song's conversation is kept under a key of its own (conversationKey), written by every tab
// with every change to it, so the latest one of a song is always there to take: a tab bringing a song back by Undo, or
// taking the draft for it, never puts back a note another tab cleared while it was on another song. CONVERSATIONS_KEY
// lists the songs kept, the one written last first; past SONGS_KEPT the oldest is removed (each version and Tandem file
// keeps its own copy).
export const CONVERSATION_PREFIX = "conversation:";
export const CONVERSATIONS_KEY = "conversation-songs";
export const SONGS_KEPT = 64;
export const conversationKey = song => CONVERSATION_PREFIX + song;
// The keys a change to a song's conversation reads, in one transaction with its writes: [the song's, the list].
export const conversationKeys = song => [conversationKey(song), CONVERSATIONS_KEY];
// #214 review round 1: the draft's song, an id written beside the draft with every draft write; start-up reads the draft
// song's conversation.
export { DRAFT_SONG_KEY, DRAFT_DIGEST_KEY, DRAFT_TIME_KEY, DRAFT_STAMP_KEY, DRAFT_WAS_KEY, draftDigest };
// #214 review round 22: the keys a draft write reads, in one transaction with its writes: conversationKeys and the
// draft's time, which draftWrites stamps beside the song id.
export const draftKeys = song => [...conversationKeys(song), DRAFT_TIME_KEY];
// The largest conversation.json read back (tandem_desktop/projects.py MAX_CONVERSATION).
export const MAX_CONVERSATION_BYTES = 1024 * 1024;

// #214 review round 33: a lone surrogate anywhere (a hand-made or damaged file) as the replacement character, as
// String.prototype.toWellFormed does: the server refuses one, so a kept turn or note with one would fail every request.
// JAM.1b: a whole pair is matched first and kept, so no lookbehind is needed (Safari before 16.4 cannot parse one).
const wellFormed = s => s.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g, m => m.length === 2 ? m : "\uFFFD");

// Text made well formed and cut to at most n UTF-16 units, without leaving half of a two-unit character at the end
// (the server refuses a lone surrogate).
const cut = (s, n) => wellFormed(s).slice(0, n).replace(/[\uD800-\uDBFF]$/, "");

// One note as kept: white space (new lines included) as single spaces, trimmed, at most NOTE_CHARS.
export function cleanNote(s) {
  return typeof s === "string" ? cut(s.replace(/\s+/g, " ").trim(), NOTE_CHARS).trim() : "";
}

// The notes as kept: strings only, empty ones dropped, at most NOTES_MAX. Anything but a list is none.
export function cleanNotes(list) {
  return noteList(list).slice(0, NOTES_MAX);
}

// #214 review round 14: the notes cleaned as cleanNotes does, but all of them, so an edit is merged (mergeNotes) before the cap.
function noteList(list) {
  return Array.isArray(list) ? list.map(cleanNote).filter(Boolean) : [];
}

// The turns as kept: {role: "user" | "assistant", content} with content cut to TURN_CHARS, the last
// TURNS_KEPT of them. Anything else is left out.
export function cleanTurns(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter(t => t && typeof t === "object" && (t.role === "user" || t.role === "assistant") && typeof t.content === "string" && t.content.trim())
    .map(t => ({ role: t.role, content: cut(t.content, TURN_CHARS) }))
    .slice(-TURNS_KEPT);
}

export const emptyConversation = () => ({ turns: [], notes: [] });

// A conversation from storage or a file, cleaned: {turns, notes}. Anything unreadable is an empty one.
export function cleanConversation(x) {
  if (!x || typeof x !== "object" || Array.isArray(x)) return emptyConversation();
  return { turns: cleanTurns(x.turns), notes: cleanNotes(x.notes) };
}

// The conversation as stored under its song's key: cleaned, with the id of its song.
export const storedConversation = (c, song) => ({ song, ...cleanConversation(c) });
// The stored conversation when it belongs to this song, else an empty one.
export function conversationOf(stored, song) {
  return storedFor(stored, song) ?? emptyConversation();
}

// #214 review round 7: the stored conversation when it is this song's, even an empty one (another tab cleared it),
// else null (none stored, or another song's).
export function storedFor(stored, song) {
  const ours = !!stored && typeof stored === "object" && typeof song === "string" && song !== "" && stored.song === song;
  return ours ? cleanConversation(stored) : null;
}

// #214 review round 10: the list of songs kept (CONVERSATIONS_KEY) as read: {songs, draft, gone}. `songs` is the songs
// kept, the one written last first, each {song, digest} with the digest of the conversation written for it; `draft` the
// draft's song, which is never removed; `gone` the songs removed past SONGS_KEPT, each with the digest of the conversation
// it had, latest first, at most GONE_KEPT. A list from round 9 (an array of ids) reads as those songs with no digests.
export const GONE_KEPT = 1024;
const entries = list => (Array.isArray(list) ? list.map(song => ({ song })) : Array.isArray(list?.songs) ? list.songs : [])
  .filter(e => e && typeof e.song === "string" && e.song !== "");
export function readSongs(list) {
  const x = list && typeof list === "object" && !Array.isArray(list) ? list : {};
  const gone = Array.isArray(x.gone) ? x.gone.filter(e => e && typeof e.song === "string" && e.song !== "") : [];
  return { songs: entries(list), draft: typeof x.draft === "string" && x.draft !== "" ? x.draft : null, gone };
}
// The digest of a conversation as kept for a song.
export const conversationDigest = c => draftDigest(cleanConversation(c));

// The writes that keep `c` as the song's conversation, given the list of songs kept (CONVERSATIONS_KEY) read in the same
// transaction: the song's key, the list with the song first, and the removal (undefined) of songs past SONGS_KEPT, the
// oldest first, never the draft's song (round 10); `draft` is the draft's song when this write makes one.
export function conversationWrites(list, song, c, draft) {
  const was = readSongs(list), keep = draft ?? was.draft;
  const order = [{ song, digest: conversationDigest(c) }, ...was.songs.filter(e => e.song !== song)];
  const room = SONGS_KEPT - order.filter(e => e.song === song || e.song === keep).length;
  const kept = [], out = [];
  let n = 0;
  for (const e of order) (e.song === song || e.song === keep || n++ < room ? kept : out).push(e);
  const gone = [...out, ...was.gone.filter(e => e.song !== song && !out.some(o => o.song === e.song))].slice(0, GONE_KEPT);
  return [
    [conversationKey(song), storedConversation(c, song)],
    [CONVERSATIONS_KEY, { songs: kept, draft: keep, gone }],
    ...out.map(e => [conversationKey(e.song), undefined]),
  ];
}

// The writes that keep a conversation this tab set (a clear, a version or a file opened), given what conversationKeys
// reads: none for an empty conversation where none is stored (a new song), so a new song takes no place in the list.
export function keepWrites(stored, list, song, c, draft) {
  return storedFor(stored, song) || hasConversation(cleanConversation(c)) ? conversationWrites(list, song, c, draft) : [];
}

// #214 review round 10: whether `local` may be kept for a song none is stored for: always, unless the song's conversation
// was removed past SONGS_KEPT and `local` is not the one it had (another tab changed it after this tab last did, so
// `local` is older than what was removed: a note cleared there is not put back).
export function mayKeep(list, song, local) {
  const gone = readSongs(list).gone.find(e => e.song === song);
  return !gone || gone.digest === conversationDigest(local);
}

// #214 review round 11: the song's conversation as this tab should take it, given what conversationKeys reads: the stored
// one, else `local` while it may be kept (mayKeep), else none. Used by the read before a chat request and by every write
// that builds on the tab's own copy (a reply, notes, Undo back to a song), so a song removed past SONGS_KEPT never brings
// back a note another tab cleared, even when it was removed while a reply was on its way.
export function latestFor(stored, list, song, local) {
  return storedFor(stored, song) ?? (mayKeep(list, song, local) ? cleanConversation(local) : emptyConversation());
}

// #214 review round 2: the writes that keep the draft, in one transaction: the project and its song id, and, round 9, the
// tab's conversation of the song only when none is stored for it (the stored one is the latest: every tab writes it).
// Round 10: the list names the song as the draft's, so it is never removed. Round 21: `time`, the draft's time read in the
// same transaction (draftKeys), is stamped beside the song id (DRAFT_STAMP_KEY). Round 23: `changed`, when the draft
// changed, is written as the draft's time in this same transaction (stampWrites), so a draft write that fails leaves the
// time as it was, and a stamp never equals a time a studio from before JAM.1 writes.
export function draftWrites(stored, list, song, project, c, time = null, changed = null) {
  const writes = [[DRAFT_KEY, project], [DRAFT_SONG_KEY, song], [DRAFT_DIGEST_KEY, draftDigest(project)], ...stampWrites(time, changed)];
  const was = readSongs(list);
  if (storedFor(stored, song) || !mayKeep(list, song, c) || !hasConversation(cleanConversation(c))) {
    return was.draft === song ? writes : [...writes, [CONVERSATIONS_KEY, { ...was, draft: song }]];
  }
  return [...writes, ...conversationWrites(list, song, c, song)];
}

// #214 review round 19: draftWrites with the song's pending edits (createPendingEdits): with none stored for the song,
// the conversation written is the tab's from before the oldest of them (never `local`, which already shows them, so the
// next conversation write, which carries them, would add them twice), with the leading ones whose writes failed (`lost`)
// applied; an edit whose own write is still on its way is left to that write. Returns [writes, the pending edits these
// writes keep]: those lost ones, when the conversation is written, else none.
export function draftWritesWith(stored, list, song, project, local, pending = null, time = null, changed = null) {
  const edits = pending == null ? [] : [].concat(pending);
  const flush = edits.length > 0 && !storedFor(stored, song);
  const lost = [];
  for (const e of edits) { if (!e.lost) break; lost.push(e); }
  const c = flush ? withPending(latestFor(stored, list, song, edits[0].local), lost) : local;
  const writes = draftWrites(stored, list, song, project, c, time, changed);
  return [writes, flush && writes.some(([k]) => k === conversationKey(song)) ? lost : []];
}

// #214 review round 3: the draft's song id as start-up reads it: the id stored beside the draft while the digest stored
// with it is the draft's, else none (the draft was written by a Tandem from before JAM.1, so it is another song).
// Round 21: and while the stamp stored with it is the draft's time: a Tandem from before JAM.1 writes a new time before
// each changed draft it writes, so a draft of its that looks the same as this song's is another song too.
export function draftSongOf(draft, draftSong, digest, stamp, time) {
  return typeof draftSong === "string" && draftSong !== "" && digest === draftDigest(draft) &&
    stamp !== undefined && stamp === draftStamp(time) ? draftSong : null;
}

// #214 review round 3: the writes start-up makes to give the draft it read (`draft`, with `draftSong` beside it) the
// tab's song id, only while neither the draft nor the id beside it changed since (another tab saved in between).
// Round 21: stamped with the draft's time read in the same transaction (`nowTime`, start-up reads claimKeys).
// Round 25: `was`, the earlier song draftWasOf gives, is written beside the new id (DRAFT_WAS_KEY) to be brought back.
export const claimKeys = [DRAFT_KEY, DRAFT_SONG_KEY, DRAFT_TIME_KEY];
export function claimWrites(draft, draftSong, nowDraft, nowSong, song, nowTime = null, was = null) {
  const digest = draftDigest(draft);
  if (nowSong !== draftSong || draftDigest(nowDraft) !== digest) return [];
  return [[DRAFT_SONG_KEY, song], [DRAFT_DIGEST_KEY, digest], ...stampWrites(nowTime), ...(was ? [[DRAFT_WAS_KEY, { song, was }]] : [])];
}

// #214 review round 25: the song whose id is stored beside a draft that is still the one it was written with, when the
// draft is another song only because its time moved since (draftSongOf gives none): a studio from before JAM.1 wrote the
// time, then either its draft write failed (the draft is still that song's) or it wrote this same draft (another song).
// They look the same, so the draft is another song and that song's conversation is offered to bring back; else null.
export function draftWasOf(draft, draftSong, digest, stamp, time) {
  return typeof draftSong === "string" && draftSong !== "" && digest === draftDigest(draft) &&
    draftSongOf(draft, draftSong, digest, stamp, time) === null ? draftSong : null;
}

// #214 review round 27: the earlier song start-up keeps when the draft is another song only because its time moved
// (`moved`, draftWasOf): `moved` itself, unless the record offers an earlier song for `moved` and `moved` has no
// conversation of its own stored (`stored`, read under conversationKey(moved)): then `moved` is only the song a first
// such write made, and the earlier song is carried forward, so a second such write never drops the offer.
export function wasToKeep(moved, record, stored) {
  const prior = moved ? wasOffered(record, moved) : null;
  const own = prior ? storedFor(stored, moved) : null;
  return prior && !(own && hasConversation(own)) ? prior : moved;
}

// The earlier song the record stored under DRAFT_WAS_KEY offers for `song`, the draft's: its `was` while it was written
// for this song, else null.
export function wasOffered(record, song) {
  const ok = !!record && typeof record === "object" && record.song === song && typeof record.was === "string" && record.was !== "" && record.was !== song;
  return ok ? record.was : null;
}

// The keys bringing the earlier conversation back reads and writes in one transaction, and its writes given what they
// read: the draft is that song again (its id beside the draft, the list naming it as the draft's) and the record goes,
// only while the draft is still `song`'s with the record offering `was`, `was`'s conversation is stored with something
// in it, and `song` has nothing of its own. Returns [writes, the conversation brought back], or [[], null].
// Round 27: "still `song`'s" is draftSongOf's reading of the draft, its digest, stamp and time in the same transaction,
// so a draft a studio from before JAM.1 saved after the offer (which leaves the id and the record as they were) is
// never given the earlier song's id; the offer then stays.
export const takeBackKeys = (song, was) => [DRAFT_SONG_KEY, DRAFT_WAS_KEY, conversationKey(was), conversationKey(song), CONVERSATIONS_KEY,
  DRAFT_KEY, DRAFT_DIGEST_KEY, DRAFT_STAMP_KEY, DRAFT_TIME_KEY];
export function takeBackWrites([draftSong, record, earlier, own, list, draft, digest, stamp, time], song) {
  const was = wasOffered(record, song);
  const back = was && draftSongOf(draft, draftSong, digest, stamp, time) === song ? storedFor(earlier, was) : null;
  const mine = storedFor(own, song);
  if (!back || !hasConversation(back) || (mine && hasConversation(mine))) return [[], null];
  return [[[DRAFT_SONG_KEY, was], [DRAFT_WAS_KEY, undefined], [CONVERSATIONS_KEY, { ...readSongs(list), draft: was }]], back];
}

const sameNotes = (a, b) => JSON.stringify(cleanNotes(a)) === JSON.stringify(cleanNotes(b));

// #214 review round 3: a chat reply's exchange added to the conversation `base`: {user, assistant, sent, notes}, the
// notes sent with the request and the notes the reply brought (null for none, or when the person was typing them). The
// reply's notes are kept only while base still has the notes that were sent; a note changed meanwhile, in this tab or
// another, stays.
export function withReply(base, { user, assistant, sent, notes }) {
  const was = cleanConversation(base);
  const fresh = Array.isArray(notes) && sameNotes(was.notes, sent);
  return { turns: cleanTurns([...was.turns, { role: "user", content: user }, { role: "assistant", content: assistant }]), notes: fresh ? cleanNotes(notes) : was.notes };
}

// #214 review round 3: the writes that keep a reply, given what conversationKeys reads in the same transaction: the reply
// is added to the song's stored conversation (another tab may have added turns or changed the notes since), else to
// `local`, the tab's own. Returns [writes, the conversation with the reply].
// #214 review round 17: `pending`, the edits of this song whose writes are not known to have succeeded (withPending),
// is carried by this write: they are applied first, so the reply never drops them.
export function replyWrites(stored, list, song, local, reply, pending = null) {
  const next = withReply(withPending(latestFor(stored, list, song, local), pending), reply);
  return [conversationWrites(list, song, next), next];
}

// #214 review round 17: conversation `c` with the edits `pending` applied in order, so an edit whose write failed is kept
// by the next write that succeeds. Round 18: `pending` is an edit, a list of them or null for none; an edit is a notes
// edit ({base, mine}: the notes the box showed and the person's, applied as mergeNotes does) or a reply's exchange
// ({reply}, applied as withReply does).
export function withPending(c, pending) {
  const edits = pending == null ? [] : Array.isArray(pending) ? pending : [pending];
  return edits.reduce((was, e) => e.reply ? withReply(was, e.reply) : { ...was, notes: mergeNotes(e.base, e.mine, was.notes) }, c);
}

// #214 review round 18: the edits of each song (by the tab's song serial) whose conversation writes are not known to have
// succeeded yet, in the order they were made. A write carries the edits made before its own that are still here when its
// transaction reads (before), applied in order to the stored conversation; when it succeeds it and every edit it carried
// are kept (kept); when it fails it stays, for the next write. IndexedDB runs the song's writes one at a time in order,
// and a write's outcome is known before the next one reads, so an edit already kept is never applied again and a write
// never builds on a base an earlier edit replaced. Each edit holds `local`, the tab's conversation before it: a write
// whose song has nothing stored builds on the oldest carried edit's, so a carried reply is never added twice.
export function createPendingEdits() {
  const lists = new Map();
  return {
    add(serial, edit) {
      if (!lists.has(serial)) lists.set(serial, []);
      lists.get(serial).push(edit);
      return edit;
    },
    before(serial, edit) {
      const list = lists.get(serial) ?? [];
      const at = list.indexOf(edit);
      return list.slice(0, at < 0 ? list.length : at);
    },
    kept(serial, edits) {
      const left = (lists.get(serial) ?? []).filter(e => !edits.includes(e));
      if (left.length) lists.set(serial, left);
      else lists.delete(serial);
    },
    of(serial) {
      return [...(lists.get(serial) ?? [])];
    },
    // #214 review round 19: every song's edits, for the recovery state (an edit whose write failed is marked `lost`).
    all() {
      return [...lists.values()].flat();
    },
  };
}

// #214 review round 13: the notes `mine` the person made from the list `base` the box showed, applied to `theirs`, the
// notes as they are now (another tab may have changed them since): a line of base stays only while theirs still has it,
// a line the person added stays, and the lines theirs gained over base follow. Lines are counted, so a repeated line is
// matched once per time it appears. With theirs as base, the result is mine. Round 14: `mine` may hold more than NOTES_MAX
// lines (noteLines); the cap applies to the merged list (mergeNotes), so a line another tab removed meanwhile makes room.
export function mergeNotes(base, mine, theirs) {
  return cleanNotes(mergeNoteLines(base, mine, theirs));
}

// The merged notes before the cap: more than NOTES_MAX of them means some are left out.
export function mergeNoteLines(base, mine, theirs) {
  const count = list => list.reduce((m, n) => m.set(n, (m.get(n) ?? 0) + 1), new Map());
  const [was, now] = [noteList(base), noteList(theirs)];
  const shown = count(was), left = count(now), out = [];
  for (const n of noteList(mine)) {
    if (shown.get(n) > 0) {
      shown.set(n, shown.get(n) - 1);
      if (!(left.get(n) > 0)) continue;
    }
    if (left.get(n) > 0) left.set(n, left.get(n) - 1);
    out.push(n);
  }
  const gained = count(now);
  for (const n of was) if (gained.get(n) > 0) gained.set(n, gained.get(n) - 1);
  for (const n of now) if (gained.get(n) > 0 && left.get(n) > 0) { gained.set(n, gained.get(n) - 1); left.set(n, left.get(n) - 1); out.push(n); }
  return out;
}

// #214 review round 5: the writes that keep notes the person changed, given what replyWrites gets: the notes replace the
// song's stored conversation's (turns another tab kept meanwhile stay), else `local`'s. Returns [writes, the conversation].
// Round 13: the change is the one from `base`, the notes the box showed (`local`'s unless given), merged into the notes as
// they are now (mergeNotes), so a note another tab cleared or added meanwhile stays so.
// Round 18: `pending`, as replyWrites takes it, is applied before the change.
export function notesWrites(stored, list, song, local, notes, base = cleanConversation(local).notes, pending = null) {
  const was = withPending(latestFor(stored, list, song, local), pending);
  const next = { ...was, notes: mergeNotes(base, notes, was.notes) };
  return [conversationWrites(list, song, next), next];
}

// #214 review round 8: the writes that keep a song's conversation when Undo or Redo brings the song back in this tab, given
// what conversationKeys reads in the same transaction: the song's stored one, even an empty one (another tab changed or
// cleared it while this tab was on another song, round 9: whatever song the draft is now), with nothing written; else
// `local`, the tab's own, written. Returns [writes, the song's conversation].
// Round 10: a song whose conversation was removed past SONGS_KEPT comes back with `local` only when that is the one it
// had (mayKeep), else with none.
// #214 review round 19: `pending`, the song's edits whose writes are not known to have succeeded (withPending), are
// carried as replyWrites carries them: applied to the stored conversation (or, with none stored, to the tab's from before
// the oldest of them), so Undo back to a song never drops a note or reply whose write failed.
export function restoreWrites(stored, list, song, local, pending = null) {
  const edits = pending == null ? [] : [].concat(pending);
  const theirs = storedFor(stored, song);
  if (theirs) {
    if (!edits.length) return [[], theirs];
    const next = withPending(theirs, edits);
    return [conversationWrites(list, song, next), next];
  }
  const c = edits.length ? withPending(latestFor(stored, list, song, edits[0].local), edits) : latestFor(stored, list, song, local);
  return [keepWrites(stored, list, song, c), c];
}

export const hasConversation = c => !!c && (c.turns?.length > 0 || c.notes?.length > 0);

// A new conversation with one exchange added (the oldest turns dropped past TURNS_KEPT).
export function addExchange(c, user, assistant) {
  const was = cleanConversation(c);
  return { turns: cleanTurns([...was.turns, { role: "user", content: user }, { role: "assistant", content: assistant }]), notes: was.notes };
}

// The request fields a conversation gives: the last TURNS_SENT turns and the notes.
export function chatFields(c) {
  const { turns, notes } = cleanConversation(c);
  return { history: turns.slice(-TURNS_SENT), notes };
}

const fileText = c => JSON.stringify({ format: "tandem-conversation", version: 1, ...c }, null, 2);
const utf8 = text => new TextEncoder().encode(text).length;

// conversation.json's text, or null when there is nothing to keep (no file is written then). #214 review round 1: the
// text is at most MAX_CONVERSATION_BYTES, what the reader takes, so a song written always opens again: the oldest turns
// are left out as far as must (the notes keep what matters of them, and they always fit).
export function conversationJson(c) {
  const clean = cleanConversation(c);
  if (!hasConversation(clean)) return null;
  let text = fileText(clean);
  if (utf8(text) <= MAX_CONVERSATION_BYTES) return text;
  // The fewest turns to leave out, found by halving: leaving more out never makes the text longer.
  let lo = 1, hi = clean.turns.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (utf8(fileText({ ...clean, turns: clean.turns.slice(mid) })) <= MAX_CONVERSATION_BYTES) hi = mid;
    else lo = mid + 1;
  }
  return fileText({ ...clean, turns: clean.turns.slice(lo) });
}

// The conversation in conversation.json's text. Throws when the text is not a Tandem conversation. #214 review round 8:
// null for an object that does not name its format (conversationJson always does): a legacy folder's own file at that
// name, zipped with it, is not the song's, as the Mac app's folder reader (projects.py _tandem_conversation) holds.
export function readConversation(text) {
  let x;
  try { x = JSON.parse(text); } catch (err) { throw Error(`${CONVERSATION_FILE} could not be read: ${err.message}`); }
  if (!x || typeof x !== "object" || Array.isArray(x) || (x.format !== undefined && x.format !== "tandem-conversation")) {
    throw Error(`${CONVERSATION_FILE} is not a Tandem conversation.`);
  }
  return x.format === undefined ? null : cleanConversation(x);
}

// The notes as the person edits them: one a line.
export const notesText = notes => cleanNotes(notes).join("\n");
export const notesFromText = text => cleanNotes(noteLines(text));
// #214 review round 14: every line the person typed, cleaned, none left out yet: the notes box merges these (notesWrites)
// and the cap applies after.
export const noteLines = text => noteList(String(text ?? "").split(/\r?\n/));
