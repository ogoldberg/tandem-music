import test from "node:test";
import assert from "node:assert/strict";
import { BLOCKED_ERROR,
  migrateLegacy, persistence, storageError, openKV, PERSISTENCE_TEXT, CAPTURE_PERSISTENCE_TEXT,
  DRAFT_KEY, VERSIONS_KEY, LEGACY_DRAFT_KEY, LEGACY_DRAFT_MARK, LEGACY_VERSIONS_KEY, DRAFT_SONG_KEY, DRAFT_DIGEST_KEY, draftDigest, DRAFT_STAMP_KEY, DRAFT_TIME_KEY, DRAFT_LEGACY_KEY, ownTime, stampWrites,
} from "../storage.js";
import { memoryKV, memoryStorage } from "./memory-kv.mjs";

const entry = (id, savedAt, name = id) =>
  ({ id, name, savedAt, project: { format: "tandem-project", version: 1, bpm: 100, instrument: "piano", notes: [], drums: [] } });
const draft = { bpm: 120, instrument: "organ", melody_locked: true, notes: [{ m: 60, t: 0, d: 0.5 }], drums: [] };

test("the legacy draft and versions move to IndexedDB and leave localStorage", async () => {
  const kv = memoryKV();
  const local = memoryStorage({
    [LEGACY_DRAFT_KEY]: JSON.stringify(draft),
    [LEGACY_VERSIONS_KEY]: JSON.stringify([entry("b", 2), entry("a", 1)]),
    "tandem-api": "https://example.test",
  });
  const report = await migrateLegacy(kv, local);
  assert.deepEqual(report, { draft: true, versions: 2, problems: [] });
  assert.deepEqual(kv.data.get(DRAFT_KEY), draft);
  assert.deepEqual(kv.data.get(VERSIONS_KEY).map(e => e.id), ["b", "a"]);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
  assert.equal(local.getItem(LEGACY_VERSIONS_KEY), null);
  assert.equal(local.getItem("tandem-api"), "https://example.test", "settings stay in localStorage");
});

test("nothing to migrate writes nothing", async () => {
  const kv = memoryKV();
  assert.deepEqual(await migrateLegacy(kv, memoryStorage()), { draft: false, versions: 0, problems: [] });
  assert.equal(kv.writes, 0);
});

test("running again is harmless, and later legacy data is merged by id", async () => {
  const kv = memoryKV({ [VERSIONS_KEY]: [entry("c", 3, "kept here"), entry("a", 1, "kept here")] });
  const local = memoryStorage({ [LEGACY_VERSIONS_KEY]: JSON.stringify([entry("b", 2), entry("a", 1, "older copy")]) });
  const report = await migrateLegacy(kv, local);
  assert.equal(report.versions, 1, "only the version not already here is added");
  const stored = kv.data.get(VERSIONS_KEY);
  assert.deepEqual(stored.map(e => e.id), ["c", "b", "a"], "newest first");
  assert.equal(stored.find(e => e.id === "a").name, "kept here", "the IndexedDB copy wins");
  assert.deepEqual(await migrateLegacy(kv, local), { draft: false, versions: 0, problems: [] });
});

test("a legacy draft replaces the stored draft", async () => {
  const kv = memoryKV({ [DRAFT_KEY]: { ...draft, bpm: 90 } });
  await migrateLegacy(kv, memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) }));
  assert.equal(kv.data.get(DRAFT_KEY).bpm, 120);
});

test("unrecognised legacy version entries are carried over untouched", async () => {
  const future = { id: "f", name: "future", savedAt: 9, project: { version: 2 } };
  const kv = memoryKV();
  await migrateLegacy(kv, memoryStorage({ [LEGACY_VERSIONS_KEY]: JSON.stringify([future, "junk"]) }));
  assert.deepEqual(kv.data.get(VERSIONS_KEY), [future, "junk"]);
});

test("unreadable legacy versions are reported and left in localStorage", async () => {
  const kv = memoryKV();
  const local = memoryStorage({ [LEGACY_VERSIONS_KEY]: "{oops", [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  const report = await migrateLegacy(kv, local);
  assert.equal(report.problems.length, 1);
  assert.match(report.problems[0], /could not be read/);
  assert.equal(local.getItem(LEGACY_VERSIONS_KEY), "{oops");
  assert.equal(kv.data.has(VERSIONS_KEY), false);
  assert.equal(report.draft, true, "the draft still moves");
});

test("a legacy draft the app could never open is dropped, as before", async () => {
  const kv = memoryKV();
  const local = memoryStorage({ [LEGACY_DRAFT_KEY]: "not json" });
  assert.equal((await migrateLegacy(kv, local)).draft, false);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
  assert.equal(kv.data.has(DRAFT_KEY), false);
});

test("when IndexedDB cannot be written, localStorage keeps everything", async () => {
  const kv = memoryKV();
  kv.failWrites = Object.assign(new Error("quota"), { name: "QuotaExceededError" });
  const local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft), [LEGACY_VERSIONS_KEY]: JSON.stringify([entry("a", 1)]) });
  await assert.rejects(migrateLegacy(kv, local), /storage is full/i);
  assert.notEqual(local.getItem(LEGACY_DRAFT_KEY), null);
  assert.notEqual(local.getItem(LEGACY_VERSIONS_KEY), null);
});

test("unreadable versions already in IndexedDB skip the versions merge, keep both copies and still move the draft", async () => {
  const kv = memoryKV({ [VERSIONS_KEY]: "broken" });
  const local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft), [LEGACY_VERSIONS_KEY]: JSON.stringify([entry("a", 1)]) });
  const report = await migrateLegacy(kv, local);
  assert.equal(report.draft, true);
  assert.equal(report.versions, 0);
  assert.equal(report.problems.length, 1);
  assert.match(report.problems[0], /unreadable/i);
  assert.equal(kv.data.get(VERSIONS_KEY), "broken");
  assert.notEqual(local.getItem(LEGACY_VERSIONS_KEY), null);
  assert.deepEqual(kv.data.get(DRAFT_KEY), draft);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
});

test("an unavailable localStorage is skipped", async () => {
  const throwing = { getItem() { throw new Error("SecurityError"); } };
  assert.deepEqual(await migrateLegacy(memoryKV(), throwing), { draft: false, versions: 0, problems: [] });
  assert.deepEqual(await migrateLegacy(memoryKV(), undefined), { draft: false, versions: 0, problems: [] });
});

test("persistence reports what the browser promised, asking only when told to", async () => {
  let asked = 0;
  const manager = (persisted, grant) => ({ persisted: async () => persisted, persist: async () => { asked++; return grant; } });
  assert.equal(await persistence(undefined), "unsupported");
  assert.equal(await persistence({}), "unsupported");
  assert.equal(await persistence(manager(true, false)), "persisted");
  assert.equal(await persistence(manager(false, true)), "best-effort");
  assert.equal(asked, 0, "checking never prompts");
  assert.equal(await persistence(manager(false, true), { request: true }), "persisted");
  assert.equal(await persistence(manager(false, false), { request: true }), "best-effort");
  assert.equal(asked, 2);
  for (const k of ["persisted", "best-effort", "unsupported"]) assert.ok(PERSISTENCE_TEXT[k]);
  for (const k of ["persisted", "best-effort", "unsupported"]) assert.match(CAPTURE_PERSISTENCE_TEXT[k], /your ideas/);
});

test("storage errors explain a full quota and pass others through", () => {
  assert.match(storageError(Object.assign(new Error("x"), { name: "QuotaExceededError" })).message, /storage is full/i);
  const other = new Error("other");
  assert.equal(storageError(other), other);
});

test("openKV explains a browser without IndexedDB", async () => {
  await assert.rejects(openKV(undefined), /no IndexedDB/);
});

// Issue #40: an IndexedDB factory whose open request is blocked by another tab holding an older
// version of the database. `release()` lets the open finish, as when that tab finally closes.
function blockedFactory() {
  const db = { closed: false, close() { this.closed = true; }, objectStoreNames: { contains: () => true } };
  let req;
  return {
    db,
    open() {
      req = { result: undefined };
      setTimeout(() => req.onblocked?.({ type: "blocked" }), 0);
      return req;
    },
    release() { req.result = db; req.onsuccess?.({ target: req }); },
  };
}

test("openKV refuses a blocked open with a message instead of waiting forever (#40)", { timeout: 5000 }, async () => {
  const factory = blockedFactory();
  await assert.rejects(openKV(factory), e => /Close other Tandem tabs/.test(e.message) && e.name === BLOCKED_ERROR);
});

test("openKV closes a connection that opens after it gave up on a blocked open (#40)", { timeout: 5000 }, async () => {
  const factory = blockedFactory();
  await assert.rejects(openKV(factory), /Close other Tandem tabs/);
  factory.release();
  assert.equal(factory.db.closed, true);
});

// FIX.8: a transaction aborted by abort() has no error of its own (tx.error is null); the failed request's error
// bubbles to the transaction first. A write that fails this way rejects with that error, never with null.
function abortingFactory() {
  const requestError = Object.assign(new Error("The transaction was aborted, so the request cannot be fulfilled."), { name: "AbortError" });
  const db = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx = { error: null };
      tx.objectStore = () => ({
        put() {
          const req = { error: requestError };
          setTimeout(() => { tx.onerror?.({ target: req }); tx.onabort?.({ target: tx }); }, 0);
          return req;
        },
      });
      return tx;
    },
  };
  return { open() { const req = { result: db }; setTimeout(() => req.onsuccess?.({ target: req }), 0); return req; } };
}

test("a write whose transaction is aborted rejects with the request's error, not null (FIX.8)", async () => {
  const kv = await openKV(abortingFactory());
  await assert.rejects(kv.set(DRAFT_KEY, draft), e => e?.name === "AbortError" && /aborted/.test(e.message));
});

test("this release's draft time is never a whole millisecond (#214 review round 23)", () => {
  assert.equal(ownTime(null), null);
  assert.equal(ownTime(undefined), null);
  assert.equal(ownTime(1765000000000), 1765000000000.5);
  assert.equal(ownTime(1765000000000.5), 1765000000000.5);
  assert.equal(ownTime(1765000000000.5, 1765000000123), 1765000000123.5);
  assert.equal(ownTime(null, 1765000000123), 1765000000123.5);
  const odd = ownTime("not a time");
  assert.ok(Number.isFinite(odd) && odd % 1 === 0.5);
  assert.deepEqual(stampWrites(undefined), [[DRAFT_STAMP_KEY, null]]);
  assert.deepEqual(stampWrites(5.5), [[DRAFT_STAMP_KEY, 5.5]]);
  assert.deepEqual(stampWrites(5), [[DRAFT_TIME_KEY, 5.5], [DRAFT_STAMP_KEY, 5.5]]);
});

test("a legacy draft brought in is another song: it gets a song id of its own, in the same write (#214 review round 2)", async () => {
  const kv = memoryKV({ [DRAFT_KEY]: { ...draft, bpm: 90 }, [DRAFT_SONG_KEY]: "song-before" });
  const together = [];
  const watched = { ...kv, updateMany: async (keys, fn) => {
    const before = kv.data.get(DRAFT_SONG_KEY), out = await kv.updateMany(keys, fn);
    if (kv.data.get(DRAFT_SONG_KEY) !== before) together.push(kv.data.get(DRAFT_KEY));
    return out;
  } };
  await migrateLegacy(watched, memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) }));
  const id = kv.data.get(DRAFT_SONG_KEY);
  assert.equal(typeof id, "string");
  assert.ok(id && id !== "song-before");
  assert.deepEqual(together, [draft], "the draft and its song id are written together");
  // #214 review round 3: with the digest of the draft it was written with.
  assert.equal(kv.data.get(DRAFT_DIGEST_KEY), draftDigest(kv.data.get(DRAFT_KEY)));
  // Round 21: and the draft's time as it was, read in the same write (none here).
  assert.equal(kv.data.get(DRAFT_STAMP_KEY), null);
  assert.ok(kv.data.has(DRAFT_STAMP_KEY));
  const timed = memoryKV({ [DRAFT_TIME_KEY]: 1765000000000 });
  await migrateLegacy(timed, memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) }));
  // Round 23: moved half a millisecond on, so an older Tandem's time can never equal it.
  assert.equal(timed.data.get(DRAFT_STAMP_KEY), 1765000000000.5);
  assert.equal(timed.data.get(DRAFT_TIME_KEY), 1765000000000.5);
  // Nothing brought in leaves the song id alone.
  await migrateLegacy(kv, memoryStorage());
  assert.equal(kv.data.get(DRAFT_SONG_KEY), id);
});

// JAM.1b: two tabs read the old draft before either removed it; the second to write gave the same draft another song id.
test("two tabs bringing in the same legacy draft at once keep one song", async () => {
  const kv = memoryKV({ [DRAFT_KEY]: { ...draft, bpm: 90 }, [DRAFT_SONG_KEY]: "song-before" });
  const local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  // Both tabs' writes run before either removes the draft from the localStorage they share.
  const ids = [], removed = [];
  const tab = { ...kv, updateMany: async (keys, fn) => {
    const out = await kv.updateMany(keys, fn);
    if (keys.includes(DRAFT_TIME_KEY)) { ids.push(kv.data.get(DRAFT_SONG_KEY)); removed.push(local.getItem(LEGACY_DRAFT_KEY) === null); }
    return out;
  } };
  const reports = await Promise.all([migrateLegacy(tab, local), migrateLegacy(tab, local)]);
  assert.deepEqual(removed, [false, false], "the two overlapped");
  assert.deepEqual(reports.map(r => r.draft), [true, false], "the second tab writes nothing");
  assert.notEqual(ids[0], "song-before");
  assert.equal(ids[1], ids[0]);
  assert.equal(kv.data.get(DRAFT_SONG_KEY), ids[0]);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
});

// #226 review rounds 1 and 2: the mark beside the localStorage draft (LEGACY_DRAFT_MARK) lasts exactly as long as that draft,
// and the receipt in IndexedDB (DRAFT_LEGACY_KEY) counts only while it names that mark.
test("a legacy draft that could not be removed never comes back over later work (JAM.1b)", async () => {
  for (const change of [
    d => d.set(DRAFT_KEY, { ...draft, bpm: 77 }),
    d => d.set(DRAFT_TIME_KEY, 1765000000000.5),
    d => { d.set(DRAFT_KEY, { ...draft, notes: [] }); d.set(DRAFT_SONG_KEY, "a new song"); },
  ]) {
    const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
    const stuck = { ...local, removeItem() { throw Error("no"); } };
    assert.equal((await migrateLegacy(kv, stuck)).draft, true);
    change(kv.data);
    const kept = [...kv.data];
    assert.equal((await migrateLegacy(kv, stuck)).draft, false);
    assert.deepEqual([...kv.data], kept, "still not removed: nothing changes");
    assert.equal((await migrateLegacy(kv, local)).draft, false);
    assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
    assert.equal(local.getItem(LEGACY_DRAFT_MARK), null, "removed at last: its mark goes with it");
    assert.deepEqual([...kv.data], kept);
  }
});

test("the same draft written again after the old one was removed is another song (JAM.1b)", async () => {
  const raw = JSON.stringify(draft);
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: raw });
  await migrateLegacy(kv, local);
  const first = kv.data.get(DRAFT_SONG_KEY);
  assert.equal(local.getItem(LEGACY_DRAFT_MARK), null);
  local.setItem(LEGACY_DRAFT_KEY, raw);
  assert.equal((await migrateLegacy(kv, local)).draft, true);
  assert.notEqual(kv.data.get(DRAFT_SONG_KEY), first);
});

test("no write after the draft's own is needed to know a later draft from the one brought in (JAM.1b)", async () => {
  // #226 review round 2: the receipt was removed in a transaction of its own; when that one failed, the same text written
  // again by an older app was taken for the draft already brought in, and deleted.
  const raw = JSON.stringify(draft);
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: raw });
  const failing = { ...kv, updateMany: (keys, fn) => (keys.includes(DRAFT_TIME_KEY) ? kv.updateMany(keys, fn) : Promise.reject(Error("aborted"))) };
  assert.equal((await migrateLegacy(failing, local)).draft, true);
  const first = kv.data.get(DRAFT_SONG_KEY);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
  local.setItem(LEGACY_DRAFT_KEY, raw);
  assert.equal((await migrateLegacy(kv, local)).draft, true);
  assert.notEqual(kv.data.get(DRAFT_SONG_KEY), first);
});

test("a mark left without its draft is dropped at the next start (JAM.1b)", async () => {
  const raw = JSON.stringify(draft);
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: raw });
  // The mark's removal fails, the draft's does not.
  await migrateLegacy(kv, { ...local, removeItem: k => { if (k === LEGACY_DRAFT_MARK) throw Error("no"); local.removeItem(k); } });
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), null);
  assert.notEqual(local.getItem(LEGACY_DRAFT_MARK), null);
  await migrateLegacy(kv, local);
  assert.equal(local.getItem(LEGACY_DRAFT_MARK), null);
});

test("a draft whose write failed is brought in at the next start (JAM.1b)", async () => {
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  kv.failWrites = Error("full");
  await assert.rejects(migrateLegacy(kv, local));
  assert.notEqual(local.getItem(LEGACY_DRAFT_KEY), null);
  kv.failWrites = null;
  assert.equal((await migrateLegacy(kv, local)).draft, true);
  assert.deepEqual(kv.data.get(DRAFT_KEY), draft);
});

test("the same draft written again while a second tab finishes is left for the next start (JAM.1b)", async () => {
  const raw = JSON.stringify(draft);
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: raw });
  // This tab finds the draft already brought in; the other tab then removes it, and an older app writes it anew.
  const stuck = { ...local, removeItem() { throw Error("no"); } };
  await migrateLegacy(kv, stuck);
  const second = { ...kv, updateMany: async (keys, fn) => {
    const out = await kv.updateMany(keys, fn);
    local.removeItem(LEGACY_DRAFT_KEY); local.removeItem(LEGACY_DRAFT_MARK); local.setItem(LEGACY_DRAFT_KEY, raw);
    return out;
  } };
  assert.equal((await migrateLegacy(second, local)).draft, false);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), raw);
  assert.equal((await migrateLegacy(kv, local)).draft, true);
});

test("a legacy draft another tab moved and removed meanwhile never replaces what was made of it since (JAM.1b)", async () => {
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  const late = { ...kv, updateMany: async (keys, fn) => {
    // The other tab moves the draft, removes the old one and changes its tempo before this tab's write starts.
    await migrateLegacy(kv, local);
    kv.data.set(DRAFT_KEY, { ...draft, bpm: 77 });
    return kv.updateMany(keys, fn);
  } };
  const report = await migrateLegacy(late, local);
  assert.equal(report.draft, false);
  assert.equal(kv.data.get(DRAFT_KEY).bpm, 77);
});

test("a legacy draft an older app writes while this one is moved is left for the next start (JAM.1b)", async () => {
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  const newer = JSON.stringify({ ...draft, bpm: 66 });
  const late = { ...kv, updateMany: (keys, fn) => { local.setItem(LEGACY_DRAFT_KEY, newer); return kv.updateMany(keys, fn); } };
  await migrateLegacy(late, local);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), newer);
  assert.equal((await migrateLegacy(kv, local)).draft, true);
  assert.equal(kv.data.get(DRAFT_KEY).bpm, 66);
});

test("a legacy draft an older app writes after this one was moved is not removed with it (JAM.1b)", async () => {
  const kv = memoryKV(), local = memoryStorage({ [LEGACY_DRAFT_KEY]: JSON.stringify(draft) });
  const newer = JSON.stringify({ ...draft, bpm: 66 });
  // Written once, after the transaction that moved the first and before that one is removed from localStorage.
  let writes = 0;
  const late = { ...kv, updateMany: async (keys, fn) => {
    const out = await kv.updateMany(keys, fn);
    if (!writes++) local.setItem(LEGACY_DRAFT_KEY, newer);
    return out;
  } };
  assert.equal((await migrateLegacy(late, local)).draft, true);
  assert.equal(local.getItem(LEGACY_DRAFT_KEY), newer);
  assert.equal((await migrateLegacy(kv, local)).draft, true);
  assert.equal(kv.data.get(DRAFT_KEY).bpm, 66);
});

test("a legacy draft that only looks like the stored draft is still another song (JAM.1b)", async () => {
  // The stored draft was not brought in from localStorage, or was written again since under another id or time.
  const raw = { [LEGACY_DRAFT_KEY]: JSON.stringify(draft) };
  const own = memoryKV({ [DRAFT_KEY]: draft, [DRAFT_SONG_KEY]: "mine", [DRAFT_DIGEST_KEY]: draftDigest(draft), [DRAFT_STAMP_KEY]: null });
  await migrateLegacy(own, memoryStorage(raw));
  assert.notEqual(own.data.get(DRAFT_SONG_KEY), "mine");
  for (const change of [
    d => d.set(DRAFT_SONG_KEY, "mine"),
    d => d.set(DRAFT_TIME_KEY, 1765000000000),
    d => d.set(DRAFT_KEY, { ...draft, bpm: 90 }),
  ]) {
    const kv = memoryKV();
    await migrateLegacy(kv, memoryStorage(raw));
    const id = kv.data.get(DRAFT_SONG_KEY);
    change(kv.data);
    await migrateLegacy(kv, memoryStorage(raw));
    assert.notEqual(kv.data.get(DRAFT_SONG_KEY), id);
    assert.notEqual(kv.data.get(DRAFT_SONG_KEY), "mine");
    assert.deepEqual(kv.data.get(DRAFT_KEY), draft);
  }
});

test("getMany reads and updateMany changes several keys in one transaction (#214 review round 2)", async () => {
  const kv = await openKV(fakeIndexedDB());
  await kv.setMany([["a", 1], ["b", 2]]);
  assert.deepEqual(await kv.getMany(["a", "b", "c"]), [1, 2, undefined]);
  const out = await kv.updateMany(["a", "c"], ([a, c]) => [[["c", a + 10], ["b", 3]], "done"]);
  assert.equal(out, "done");
  assert.deepEqual(await kv.getMany(["a", "b", "c"]), [1, 3, 11]);
  await assert.rejects(kv.updateMany(["a"], () => { throw Error("no"); }), /no/);
  assert.deepEqual(await kv.getMany(["a", "b", "c"]), [1, 3, 11], "nothing is written when fn throws");
  // #214 review round 9: an entry of undefined removes its key.
  await kv.updateMany(["a"], () => [[["a", undefined], ["b", 4]], null]);
  assert.deepEqual(await kv.getMany(["a", "b", "c"]), [undefined, 4, 11]);
});

test("updateMany is one transaction: updates made at once each see the one before (#214 review round 6)", async () => {
  const kv = await openKV(fakeIndexedDB());
  await kv.setMany([["count", 0]]);
  const add = () => kv.updateMany(["count"], ([n]) => [[["count", n + 1]], n + 1]);
  assert.deepEqual((await Promise.all([add(), add(), add()])).sort(), [1, 2, 3]);
  assert.deepEqual(await kv.getMany(["count"]), [3]);
});

// A small working IndexedDB: one store, transactions that apply their puts on completion, all or nothing (an aborted
// transaction writes none of them). Requests succeed in order on later turns, as in a browser. Transactions run one at
// a time, each starting once the one before it has completed or aborted (#214 review round 6): a browser never lets two
// read-write transactions on one store overlap, so a read-modify-write split over two transactions can lose an update.
const GONE = Symbol("deleted");
function fakeIndexedDB() {
  const data = new Map();
  const queue = [];
  let running = false;
  const next = () => { running = false; const start = queue.shift(); if (start) { running = true; start(); } };
  const db = {
    objectStoreNames: { contains: () => true },
    transaction() {
      const tx = { error: null }, puts = [], later = [];
      let pending = 0, aborted = false, started = false, done = false;
      const whenStarted = fn => (started ? fn() : later.push(fn));
      const finish = () => { if (!done) { done = true; next(); } };
      const settle = () => setTimeout(() => {
        if (pending || aborted || done) return;
        for (const [k, v] of puts) { if (v === GONE) data.delete(k); else data.set(k, structuredClone(v)); }
        finish();
        tx.oncomplete?.();
      }, 0);
      const request = read => {
        const req = {};
        pending++;
        whenStarted(() => setTimeout(() => {
          pending--;
          if (!aborted) req.onsuccess?.({ target: { result: read() } });
          settle();
        }, 0));
        return req;
      };
      tx.objectStore = () => ({
        get: key => request(() => { const p = puts.findLast(([k]) => k === key); return p ? (p[1] === GONE ? undefined : structuredClone(p[1])) : structuredClone(data.get(key)); }),
        put(value, key) { puts.push([key, value]); return request(() => key); },
        delete(key) { puts.push([key, GONE]); return request(() => undefined); },
      });
      tx.abort = () => {
        aborted = true;
        setTimeout(() => { finish(); tx.onabort?.({ target: tx }); }, 0);
      };
      const start = () => { started = true; later.splice(0).forEach(fn => fn()); settle(); };
      if (running) queue.push(start); else { running = true; start(); }
      return tx;
    },
    close() {},
  };
  return { open() { const req = { result: db }; setTimeout(() => req.onsuccess?.({ target: req }), 0); return req; } };
}
