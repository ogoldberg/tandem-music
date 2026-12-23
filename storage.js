// On-device storage (STORE.2a, ADR-011): the browser draft and named versions live in IndexedDB.
// DOM-free so Node tests import it directly: the IndexedDB factory and the old localStorage are
// passed in. Values are stored as structured clones of plain JSON data.

export const DB_NAME = "tandem";
// #214 review round 22 (JAM.1): still 1. Round 5 raised it to 2 to fence off a studio from before JAM.1, but that tab's
// connection then closed itself on the upgrade and its next draft write threw before its own failure handling, so its
// last edit was lost on Update with no recovery offered. Such a tab is told apart by DRAFT_STAMP_KEY instead.
export const DB_VERSION = 1;
export const KV_STORE = "kv";
export const DRAFT_KEY = "draft";
export const VERSIONS_KEY = "versions";
// JAM.1 (#214 review round 1): the draft's song, an id written beside the draft with every draft write; the conversation
// is stored with it (conversation.js). Round 2: the draft and its song id are written together, and a draft brought in
// from an older Tandem is another song, with an id of its own.
export const DRAFT_SONG_KEY = "draft-song";
export const newSongId = () => globalThis.crypto.randomUUID();
// #214 review round 3: the draft the song id was written with, as a digest kept beside it. A Tandem from before JAM.1,
// still open in another tab, writes the draft alone; the id (and the conversation stored with it) then belongs to the
// draft no longer, which start-up sees as a digest that does not match the draft.
export const DRAFT_DIGEST_KEY = "draft-song-digest";
// RESUME.1: when the draft last changed. A studio from before JAM.1 writes it on its own just before every changed draft
// it writes, never in the draft's transaction.
export const DRAFT_TIME_KEY = "draft-changed";
// #214 review round 22: DRAFT_TIME_KEY as it was when the song id was written, read and written in the same transaction
// as the id. A studio from before JAM.1 writes a changed draft only after a new DRAFT_TIME_KEY, which then differs from
// this, so start-up sees its draft as another song even when it looks the same as this song's.
export const DRAFT_STAMP_KEY = "draft-song-stamp";
export const draftStamp = time => time ?? null;
// #214 review round 25: {song, was}: the draft was given the song id `song` at start-up because its time had moved since
// `was` was stamped beside it, so a studio from before JAM.1 wrote the time, and then either its draft write failed or it
// wrote a draft that looks the same. Nobody can tell which, so `was`'s conversation is kept to be brought back.
export const DRAFT_WAS_KEY = "draft-song-was";
// #214 review round 23: the time a studio of this release writes as DRAFT_TIME_KEY and stamps beside the song id: never a
// whole number of milliseconds, so it can never equal a time a studio from before JAM.1 writes (always Date.now(), whole),
// even in the same millisecond. `changed` is when the draft changed in this write, else the time read stays (half a
// millisecond on when another studio wrote it). A time that is no number is replaced by now.
export function ownTime(time, changed = null) {
  const t = changed ?? time;
  if (t == null) return null;
  const n = Number(t);
  return Math.floor(Number.isFinite(n) ? n : Date.now()) + 0.5;
}
// The writes that stamp a draft written in the same transaction: the stamp, and the time when it is not already ours.
export function stampWrites(time, changed = null) {
  const t = ownTime(time, changed);
  return t === (time ?? null) ? [[DRAFT_STAMP_KEY, t]] : [[DRAFT_TIME_KEY, t], [DRAFT_STAMP_KEY, t]];
}
// A digest of a draft's JSON text (cyrb53, 53 bits, with the text's length): equal for the same draft read back, since
// IndexedDB keeps an object's keys in order.
export function draftDigest(draft) {
  const text = JSON.stringify(draft ?? null);
  let h1 = 0xdeadbeef, h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return `${text.length}:${(4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36)}`;
}
// JAM.1b: the mark (LEGACY_DRAFT_MARK) of the legacy draft migrateLegacy last brought in, written with the draft, so a second
// tab or a later start that finds that draft still in localStorage writes nothing, whatever became of the stored draft since.
// #226 review round 2: a mark is a new id for each legacy draft and goes in the same step as that draft, so this never
// names a draft written there later and never has to be removed.
export const DRAFT_LEGACY_KEY = "draft-legacy";
// Where versions before STORE.2a kept the draft and versions.
export const LEGACY_DRAFT_KEY = "tandem-draft";
// JAM.1b: beside it in localStorage while it is brought in: {id, digest}, an id for that one draft and the draft's digest.
export const LEGACY_DRAFT_MARK = "tandem-draft-mark";
export const LEGACY_VERSIONS_KEY = "tandem-versions";

const done = req => new Promise((resolve, reject) => {
  req.onsuccess = () => resolve(req.result);
  req.onerror = () => reject(req.error);
});
const finished = tx => new Promise((resolve, reject) => {
  tx.oncomplete = () => resolve();
  tx.onabort = () => reject(tx.error ?? Error("The storage transaction was aborted."));
  // A request's error bubbles here before the abort; after an explicit abort() tx.error is null, the request's is not.
  tx.onerror = e => reject(tx.error ?? e.target?.error ?? Error("The storage transaction was aborted."));
});

const isQuota = err => err?.name === "QuotaExceededError" || /quota/i.test(err?.message ?? "");
export function storageError(err) {
  return isQuota(err) ? Error("Browser storage is full. Delete older versions or recordings, then try again.") : err;
}

// A small key-value store over one IndexedDB object store. Every call opens its own transaction
// synchronously, so writes land in the order they were made, and a transaction opened later
// (in this page or another) sees them.
// The name of openKV's error when another tab holds the database open at an older version (#58: the capture page
// then gives that advice only, not the private-window one).
export const BLOCKED_ERROR = "TandemStorageBlocked";

export async function openKV(indexedDB, { name = DB_NAME } = {}) {
  if (!indexedDB?.open) throw Error("This browser has no IndexedDB, so work cannot be saved on this device.");
  const req = indexedDB.open(name, DB_VERSION);
  req.onupgradeneeded = () => {
    if (!req.result.objectStoreNames.contains(KV_STORE)) req.result.createObjectStore(KV_STORE);
  };
  // Another tab holds an older version of the database open and has not closed it (#40). Waiting
  // would leave start-up frozen with no message, so give up and say why; if that tab closes later
  // and the open completes after all, close the connection nobody is using.
  let gaveUp = false;
  const db = await new Promise((resolve, reject) => {
    req.onsuccess = () => { if (gaveUp) req.result.close(); else resolve(req.result); };
    req.onerror = () => reject(req.error);
    req.onblocked = () => {
      gaveUp = true;
      reject(Object.assign(Error("Another Tandem tab is still using an older version of the saved work. Close other Tandem tabs, then reload this one."), { name: BLOCKED_ERROR }));
    };
  });
  // Let a newer version of the app (or a test deleting the database) take over.
  db.onversionchange = () => db.close();

  const run = (mode, body) => {
    const tx = db.transaction(KV_STORE, mode);
    const result = body(tx.objectStore(KV_STORE));
    return finished(tx).then(() => result.value, err => { throw storageError(err); });
  };
  return {
    get(key) {
      return run("readonly", s => { const out = {}; s.get(key).onsuccess = e => { out.value = e.target.result; }; return out; });
    },
    // Several keys read in one transaction, so no other tab's write lands between them (#214 review round 2).
    getMany(keys) {
      return run("readonly", s => {
        const out = { value: keys.map(() => undefined) };
        keys.forEach((key, i) => { s.get(key).onsuccess = e => { out.value[i] = e.target.result; }; });
        return out;
      });
    },
    // Read some keys and write what fn makes of them in a single transaction (#214 review round 2): fn gets the values
    // (undefined for none) and returns [entries to put (undefined removes the key), result]; when it throws, nothing is written.
    updateMany(keys, fn) {
      const tx = db.transaction(KV_STORE, "readwrite");
      const store = tx.objectStore(KV_STORE);
      const values = keys.map(() => undefined);
      let result, failure, left = keys.length;
      const apply = () => {
        try {
          const [entries, out] = fn(values);
          result = out;
          // #214 review round 9: an entry of undefined removes the key.
          for (const [k, v] of entries) { if (v === undefined) store.delete(k); else store.put(v, k); }
        } catch (err) {
          failure = err;
          // The transaction may be over already (aborted by the storage itself mid-write): then there is nothing to undo.
          try { tx.abort(); } catch { /* already finished */ }
        }
      };
      if (!left) apply();
      keys.forEach((key, i) => { store.get(key).onsuccess = e => { values[i] = e.target.result; if (--left === 0) apply(); }; });
      return finished(tx).then(() => result, err => { throw failure ?? storageError(err); });
    },
    set(key, value) {
      return run("readwrite", s => { s.put(value, key); return {}; });
    },
    // Read, change and write one key in a single transaction, so two tabs cannot lose each other's
    // change. fn gets the current value (undefined if none) and returns [next, result]; when it
    // throws, nothing is written and the error is passed on.
    update(key, fn) {
      const tx = db.transaction(KV_STORE, "readwrite");
      const store = tx.objectStore(KV_STORE);
      let result, failure;
      store.get(key).onsuccess = e => {
        try {
          const [next, out] = fn(e.target.result);
          result = out;
          store.put(next, key);
        } catch (err) {
          failure = err;
          // The transaction may be over already (aborted by the storage itself mid-write): then there is nothing to undo.
          try { tx.abort(); } catch { /* already finished */ }
        }
      };
      return finished(tx).then(() => result, err => { throw failure ?? storageError(err); });
    },
    // Several keys at once, all or nothing.
    setMany(entries) {
      return run("readwrite", s => { for (const [k, v] of entries) s.put(v, k); return {}; });
    },
    close() { db.close(); },
  };
}

const markOf = text => { try { const m = JSON.parse(text); return typeof m?.id === "string" ? m : null; } catch { return null; } };

// Brings in what an older version of the app left in localStorage, then removes it there. It runs
// on every start, so data an old copy of the app (an old cached tab, say) writes later is also
// picked up. Versions are merged by id (ones already here win); a legacy draft replaces the
// stored draft, because only an older app could have written it after the last start. Data that
// cannot be parsed is left in localStorage untouched and reported, never deleted.
export async function migrateLegacy(kv, local) {
  const report = { draft: false, versions: 0, problems: [] };
  let rawDraft, rawVersions;
  try {
    rawDraft = local?.getItem(LEGACY_DRAFT_KEY) ?? null;
    rawVersions = local?.getItem(LEGACY_VERSIONS_KEY) ?? null;
  } catch {
    return report; // localStorage itself is unavailable: nothing to bring in.
  }
  // JAM.1b: each with the text read here: one an older app wrote again meanwhile is left for the next start.
  const clear = [];
  let legacyDraft = null;

  if (rawDraft !== null) {
    let draft;
    try { draft = JSON.parse(rawDraft); } catch { draft = undefined; }
    if (draft && typeof draft === "object" && Array.isArray(draft.notes) && Array.isArray(draft.drums)) {
      legacyDraft = draft;
    }
    // A draft the app could never open is dropped, as the old start-up code ignored it.
    clear.push([LEGACY_DRAFT_KEY, rawDraft]);
  }

  let legacyVersions = null;
  if (rawVersions !== null) {
    try { legacyVersions = JSON.parse(rawVersions); } catch { legacyVersions = null; }
    if (!Array.isArray(legacyVersions)) {
      legacyVersions = null;
      report.problems.push("Versions saved by an older version of Tandem could not be read; they were left in this browser's localStorage.");
    }
  }

  if (legacyVersions) {
    // The merge reads and writes in one transaction, so a version another tab saves meanwhile is kept.
    // If the stored versions are unreadable, nothing is merged and both copies stay; the draft still moves.
    const unreadable = Error("Saved versions are unreadable in this browser's storage, so versions saved by an older version of Tandem were left in this browser's localStorage.");
    let versionsMoved = true;
    report.versions = await kv.update(VERSIONS_KEY, current => {
      const existing = current === undefined ? [] : current;
      if (!Array.isArray(existing)) throw unreadable;
      const ids = new Set(existing.map(e => e?.id).filter(id => typeof id === "string"));
      const added = legacyVersions.filter(e => !(typeof e?.id === "string" && ids.has(e.id)));
      // Newest first, as the version list keeps them.
      const merged = [...existing, ...added].sort((a, b) => (Number(b?.savedAt) || 0) - (Number(a?.savedAt) || 0));
      return [merged, added.length];
    }).catch(err => {
      if (err !== unreadable) throw err;
      versionsMoved = false;
      report.problems.push(err.message);
      return 0;
    });
    if (versionsMoved) clear.push([LEGACY_VERSIONS_KEY, rawVersions]);
  }
  // #214 review round 22: with the draft's time as it is now beside its song id (DRAFT_STAMP_KEY), read in the same write.
  // JAM.1b: another tab may have brought the same draft in since it was read above. Either it has removed the draft from
  // localStorage by now, or the draft is still there with its mark, which the stored receipt names (DRAFT_LEGACY_KEY):
  // then nothing is written, so the draft keeps that one song and every edit made to it since. The mark is looked at and
  // made inside the transaction, where tabs take turns.
  let mark = null;
  if (legacyDraft) {
    const digest = draftDigest(legacyDraft), song = newSongId();
    report.draft = await kv.updateMany([DRAFT_TIME_KEY, DRAFT_LEGACY_KEY], ([time, brought]) => {
      let raw = rawDraft;
      try {
        raw = local.getItem(LEGACY_DRAFT_KEY);
        mark = local.getItem(LEGACY_DRAFT_MARK);
        if (raw === rawDraft && markOf(mark)?.digest !== digest) {
          mark = null;
          const made = JSON.stringify({ id: newSongId(), digest });
          local.setItem(LEGACY_DRAFT_MARK, made);
          mark = made;
        }
      } catch { /* the draft as read above, with no mark */ }
      if (raw !== rawDraft || (mark !== null && brought === markOf(mark).id)) return [[], false];
      return [[[DRAFT_KEY, legacyDraft], [DRAFT_SONG_KEY, song], [DRAFT_DIGEST_KEY, digest], [DRAFT_LEGACY_KEY, markOf(mark)?.id], ...stampWrites(time)], true];
    });
  }
  // The draft is removed only while it is the one looked at above: its text, and its mark when it has one (another tab may
  // have removed it, and an older app written the same text anew).
  const same = (key, raw) => local.getItem(key) === raw && (key !== LEGACY_DRAFT_KEY || mark === null || local.getItem(LEGACY_DRAFT_MARK) === mark);
  for (const [key, raw] of clear) { try { if (same(key, raw)) local.removeItem(key); } catch { /* keep going */ } }
  // A mark goes with its draft, in the same step; one left behind goes at the next start.
  try { if (local.getItem(LEGACY_DRAFT_KEY) === null && local.getItem(LEGACY_DRAFT_MARK) !== null) local.removeItem(LEGACY_DRAFT_MARK); } catch { /* the next start */ }
  return report;
}

// Whether the browser has promised to keep this site's storage (ADR-011). request() asks for it;
// browsers may grant it silently, prompt, or refuse.
export async function persistence(manager, { request = false } = {}) {
  if (!manager?.persisted) return "unsupported";
  if (await manager.persisted()) return "persisted";
  if (request && manager.persist && await manager.persist()) return "persisted";
  return "best-effort";
}

export const PERSISTENCE_TEXT = {
  persisted: "This browser will keep saved work until you clear it. Export a project file to move work to another device.",
  "best-effort": "This browser may clear saved work when space runs low. Export project files you want to keep.",
  unsupported: "This browser cannot promise to keep saved work. Export project files you want to keep.",
};

// UX.3: the capture page keeps ideas, not projects, and moves them with Share.
export const CAPTURE_PERSISTENCE_TEXT = {
  persisted: "This browser will keep your ideas until you clear it. Share an idea to move it to another device.",
  "best-effort": "This browser may clear your ideas when space runs low. Share the ideas you want to keep.",
  unsupported: "This browser cannot promise to keep your ideas. Share the ideas you want to keep.",
};
