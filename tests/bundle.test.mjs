import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { grooveHits } from "../beats.js";
import {
  crc32, zipFiles, unzipFiles, inflateWithin, encodeWav, isWav, toWav, writeBundle, readBundle, isBundle,
  bundleFileName, songFileName, SONG_FILES, ideaProject, BUNDLE_FILES, MAX_BUNDLE_BYTES,
} from "../bundle.js";

const text = s => new TextEncoder().encode(s);
const json = bytes => JSON.parse(new TextDecoder().decode(bytes));
const wav = (n = 100, rate = 8000) => encodeWav(Float32Array.from({ length: n }, (_, i) => Math.sin(i / 3) * 0.5), rate);
const project = () => ({ ...ideaProject(), bpm: 96, notes: [{ m: 62, t: 0.5, d: 0.25 }], drums: [{ k: "snare", t: 1 }] });

test("crc32 matches the standard check value", () => {
  assert.equal(crc32(text("123456789")), 0xcbf43926);
  assert.equal(crc32(new Uint8Array()), 0);
});

test("zips and unzips files byte for byte", async () => {
  const files = [{ name: "a.txt", data: text("hello") }, { name: "dir/b.bin", data: Uint8Array.from([0, 255, 7]) }];
  const zip = zipFiles(files, { date: new Date(2026, 10, 11, 1, 2, 4) });
  assert.deepEqual([...zip.slice(0, 4)], [0x50, 0x4b, 0x03, 0x04]);
  const out = await unzipFiles(zip);
  assert.deepEqual([...out.keys()], ["a.txt", "dir/b.bin"]);
  assert.deepEqual(out.get("a.txt"), text("hello"));
  assert.deepEqual(out.get("dir/b.bin"), Uint8Array.from([0, 255, 7]));
});

test("the same files and date give the same zip", () => {
  const files = [{ name: "x", data: text("same") }], date = new Date(2026, 0, 2);
  assert.deepEqual(zipFiles(files, { date }), zipFiles(files, { date }));
});

test("a damaged zip is refused", async () => {
  const zip = zipFiles([{ name: "a.txt", data: text("hello") }]);
  const bad = zip.slice();
  bad[30 + 5] ^= 1; // a byte of the stored data: the CRC no longer matches
  await assert.rejects(unzipFiles(bad), /damaged/);
  await assert.rejects(unzipFiles(text("not a zip at all")), /not a Tandem file/);
  await assert.rejects(unzipFiles(zip.slice(0, zip.length - 4)), /not a Tandem file/);
});

test("an entry larger than the limit is refused before it is inflated", async () => {
  const zip = zipFiles([{ name: "big", data: new Uint8Array(1000) }]);
  await assert.rejects(unzipFiles(zip, { maxBytes: 999 }), /too large/);
  assert.ok(MAX_BUNDLE_BYTES >= 100 * 1024 * 1024);
});

test("inflating stops as soon as the data grows past the declared size", async () => {
  const { deflateRawSync } = await import("node:zlib");
  const packed = new Uint8Array(deflateRawSync(Buffer.alloc(1_000_000)));
  assert.equal((await inflateWithin(packed, 1_000_000)).length, 1_000_000);
  await assert.rejects(inflateWithin(packed, 10), /damaged/);
});

test("a zip bomb is refused long before the whole stream is inflated", async () => {
  const { deflateRawSync } = await import("node:zlib");
  const full = 50_000_000, bomb = new Uint8Array(deflateRawSync(Buffer.alloc(full)));
  // Count the bytes the real decompressor hands on, so the test fails if inflating runs to the end
  // and the size is checked only afterwards.
  const Real = globalThis.DecompressionStream;
  let produced = 0;
  globalThis.DecompressionStream = class {
    constructor(format) {
      const real = new Real(format);
      this.writable = real.writable;
      this.readable = real.readable.pipeThrough(new TransformStream({ transform(chunk, c) { produced += chunk.length; c.enqueue(chunk); } }));
    }
  };
  try {
    await assert.rejects(inflateWithin(bomb, 1000), /damaged/);
  } finally {
    globalThis.DecompressionStream = Real;
  }
  assert.ok(produced < full / 20, `inflated ${produced} of ${full} bytes before refusing`);
});

test("encodes 16-bit mono PCM WAV", () => {
  const bytes = encodeWav(Float32Array.from([0, 1, -1, 2]), 22050);
  const v = new DataView(bytes.buffer);
  assert.ok(isWav(bytes));
  assert.equal(bytes.length, 44 + 8);
  assert.equal(v.getUint16(22, true), 1);
  assert.equal(v.getUint32(24, true), 22050);
  assert.equal(v.getUint16(34, true), 16);
  assert.deepEqual([0, 1, 2, 3].map(i => v.getInt16(44 + i * 2, true)), [0, 32767, -32767, 32767]);
  assert.ok(!isWav(text("RIFF....WEBM")));
});

test("toWav keeps WAV bytes and decodes anything else to mono WAV", async () => {
  const already = wav(10);
  let decodes = 0;
  const decode = async () => {
    decodes++;
    return { sampleRate: 48000, length: 3, numberOfChannels: 2, getChannelData: c => Float32Array.from(c ? [1, 1, 0] : [0, 1, 0]) };
  };
  assert.deepEqual(await toWav(new Blob([already], { type: "audio/wav" }), decode), already);
  assert.equal(decodes, 0);
  const out = await toWav(new Blob([text("webm audio")], { type: "audio/webm" }), decode);
  const v = new DataView(out.buffer);
  assert.equal(decodes, 1);
  assert.equal(v.getUint32(24, true), 48000);
  assert.deepEqual([0, 1, 2].map(i => v.getInt16(44 + i * 2, true)), [16384, 32767, 0]);
  // A take with a silent side is written at the level of its live side.
  const oneSided = async () => ({ sampleRate: 16000, length: 2, numberOfChannels: 2, getChannelData: c => Float32Array.from(c ? [0, 0] : [0.5, -0.5]) });
  const w = new DataView((await toWav(new Blob([text("mp4 audio")], { type: "audio/mp4" }), oneSided)).buffer);
  assert.deepEqual([0, 1].map(i => w.getInt16(44 + i * 2, true)), [16384, -16383]);
});

test("a bundle round-trips its name, project and recordings", async () => {
  const recordings = { original: wav(100), tuned: wav(50) };
  const zip = writeBundle({ name: "Bus stop", savedAt: 1762819200000, project: project(), recordings });
  assert.ok(isBundle(zip));
  const files = await unzipFiles(zip);
  assert.deepEqual([...files.keys()], ["tandem.json", "project.json", "original.wav", "tuned.wav"]);
  assert.deepEqual(json(files.get("tandem.json")), { format: "tandem-bundle", version: 1, name: "Bus stop", savedAt: 1762819200000 });
  // project.json is the same portable project that Save project writes, with no audio in it.
  assert.deepEqual(json(files.get("project.json")), project());
  const back = await readBundle(zip);
  assert.equal(back.name, "Bus stop");
  assert.equal(back.savedAt, 1762819200000);
  assert.deepEqual(back.project, project());
  assert.deepEqual(Object.keys(back.recordings), ["original", "tuned"]);
  assert.deepEqual(back.recordings.original, recordings.original);
  assert.deepEqual(back.recordings.tuned, recordings.tuned);
});

test("the file names are the DESK.3 project folder's", () => {
  assert.deepEqual(BUNDLE_FILES, { meta: "tandem.json", project: "project.json", original: "original.wav", polished: "polished.wav", tuned: "tuned.wav",
    vocal: "vocal.wav", accompaniment: "accompaniment.wav", band: "band.wav", timbre: "timbre.wav",
    voice2_sung: "harmony-voice-sung.wav" });
});

test("a generated band is kept with its project, with or without a recording (GEN.2)", async () => {
  const band = { id: "b-1", style: "lo-fi band", follows: "melody", seconds: 12, muted: false, model: "musicgen-melody" };
  const zip = writeBundle({ name: "Band", project: { ...project(), band }, recordings: { band: wav(80) } });
  assert.deepEqual([...(await unzipFiles(zip)).keys()], ["tandem.json", "project.json", "band.wav"]);
  const back = await readBundle(zip);
  assert.deepEqual(back.project.band, band);
  assert.deepEqual(back.recordings, { band: wav(80) });
});

test("the voice played as an instrument is kept with its project and its recording (TIMBRE.1)", async () => {
  const timbre = { id: "t-1", instrument: "sax", source: "tuned", seconds: 4.5, muted: false, model: "rave" };
  const zip = writeBundle({ name: "Sax", project: { ...project(), timbre }, recordings: { original: wav(40), timbre: wav(41) } });
  assert.deepEqual([...(await unzipFiles(zip)).keys()], ["tandem.json", "project.json", "original.wav", "timbre.wav"]);
  const back = await readBundle(zip);
  assert.deepEqual(back.project.timbre, timbre);
  assert.deepEqual(back.recordings, { original: wav(40), timbre: wav(41) });
});

test("a separated recording keeps its vocal and music (SEP.1)", async () => {
  const recordings = { original: wav(100), vocal: wav(60), accompaniment: wav(40) };
  const zip = writeBundle({ name: "Along", project: project(), recordings });
  assert.deepEqual([...(await unzipFiles(zip)).keys()], ["tandem.json", "project.json", "original.wav", "vocal.wav", "accompaniment.wav"]);
  const back = await readBundle(zip);
  assert.deepEqual(Object.keys(back.recordings), ["original", "vocal", "accompaniment"]);
  for (const s of Object.keys(recordings)) assert.deepEqual(back.recordings[s], recordings[s]);
});

test("writing refuses a recording that is not WAV and a project without notes or drums", () => {
  assert.throws(() => writeBundle({ name: "", project: project(), recordings: { original: text("webm") } }), /WAV/);
  assert.throws(() => writeBundle({ name: "", project: { bpm: 100 }, recordings: {} }), /project/);
});

test("reads a project folder zipped by Finder: deflated, inside its folder, with __MACOSX entries", async () => {
  const bytes = new Uint8Array(await readFile(new URL("./fixtures/finder-rezipped.tandem.zip", import.meta.url)));
  const back = await readBundle(bytes);
  assert.equal(back.name, "Folder re-zipped");
  assert.equal(back.project.instrument, "flute");
  assert.deepEqual(back.project.notes, [{ m: 60, t: 0, d: 0.5 }]);
  assert.deepEqual(Object.keys(back.recordings), ["original"]);
  assert.ok(isWav(back.recordings.original));
  assert.equal(back.recordings.original.length, 1644);
});

test("a bundle without tandem.json still opens, named by nothing", async () => {
  const zip = zipFiles([{ name: "project.json", data: text(JSON.stringify(project())) }]);
  const back = await readBundle(zip);
  assert.equal(back.name, "");
  assert.equal(back.savedAt, null);
  assert.deepEqual(back.recordings, {});
});

test("reading refuses files that are not Tandem projects", async () => {
  await assert.rejects(readBundle(zipFiles([{ name: "song.mp3", data: text("x") }])), /no project\.json/);
  await assert.rejects(readBundle(zipFiles([{ name: "project.json", data: text("{") }])), /project\.json/);
  await assert.rejects(readBundle(zipFiles([{ name: "project.json", data: text('{"notes":[]}') }])), /not a Tandem project/);
  await assert.rejects(readBundle(zipFiles([
    { name: "project.json", data: text(JSON.stringify(project())) },
    { name: "original.wav", data: text("not wav") },
  ])), /original\.wav is not a WAV/);
  await assert.rejects(readBundle(zipFiles([
    { name: "a/project.json", data: text(JSON.stringify(project())) },
    { name: "b/project.json", data: text(JSON.stringify(project())) },
  ])), /more than one project/);
});

test("#55: a file with a polished or tuned recording but no original is refused, saying why", async () => {
  for (const slot of ["polished", "tuned"]) {
    await assert.rejects(readBundle(zipFiles([
      { name: "project.json", data: text(JSON.stringify(project())) },
      { name: `${slot}.wav`, data: wav() },
    ])), new RegExp(`${slot}\\.wav without original\\.wav`));
  }
  const both = await readBundle(zipFiles([
    { name: "project.json", data: text(JSON.stringify(project())) },
    { name: "original.wav", data: wav() }, { name: "tuned.wav", data: wav() },
  ]));
  assert.deepEqual(Object.keys(both.recordings).sort(), ["original", "tuned"]);
});

test("a bundle file name comes from the idea's name and is safe on every system", () => {
  assert.equal(bundleFileName("Bus stop"), "Bus stop.tandem.zip");
  assert.equal(bundleFileName('a/b:c*?"<>|\\d. '), "a-b-c-d.tandem.zip");
  assert.equal(bundleFileName(""), "Tandem idea.tandem.zip");
  assert.equal(bundleFileName("..."), "Tandem idea.tandem.zip");
});

test("SHARE.1: every export is named after the song, safely, with a plain name when the song has none", () => {
  assert.equal(songFileName("Bus stop", "mix"), "Bus stop.wav");
  assert.equal(songFileName("Bus stop", "evolution"), "Bus stop - how it grew.wav");
  assert.equal(songFileName("Bus stop", "stems"), "Bus stop - stems.zip");
  assert.equal(songFileName("Bus stop", "midi"), "Bus stop.mid");
  assert.equal(songFileName("Bus stop", "musicxml"), "Bus stop.musicxml");
  assert.equal(songFileName("Bus stop", "dawproject"), "Bus stop.dawproject");
  assert.equal(songFileName("Bus stop", "project"), "Bus stop.json");
  assert.equal(songFileName("Bus stop", "bundle"), "Bus stop.tandem.zip");
  assert.equal(songFileName("Bus stop", "voice"), "Bus stop - my voice.wav");
  assert.equal(songFileName("Bus stop", "tuned"), "Bus stop - tuned voice.wav");
  assert.equal(songFileName("Bus stop", "polished"), "Bus stop - polished voice.wav");
  assert.equal(songFileName("Bus stop", "music"), "Bus stop - music.wav");
  assert.equal(songFileName('a/b:c*?"<>|\\d. ', "midi"), "a-b-c-d.mid");
  assert.equal(songFileName("", "mix"), "Tandem song.wav");
  assert.equal(songFileName("  ...  ", "bundle"), "Tandem song.tandem.zip");
  assert.equal(songFileName("x".repeat(80), "mix"), "x".repeat(60) + ".wav");
  // Every kind has a distinct name, so no export overwrites another in the downloads folder.
  const names = Object.keys(SONG_FILES).map(k => songFileName("Song", k));
  assert.equal(new Set(names).size, names.length);
  assert.throws(() => songFileName("Song", "nope"), /Unknown export/);
});

test("an idea's project is empty, at 100 bpm on piano, with the melody protected", () => {
  assert.deepEqual(ideaProject(), {
    format: "tandem-project", version: 1, bpm: 100, instrument: "piano", melody_locked: true,
    notes: [], drums: [], harmony: [], harmony_instrument: "piano",
  });
});

test("REC.3: an idea recorded over a starter beat opens at the beat's tempo with the beat as its drums, covering the take", () => {
  // 120 bpm: a bar is 2 s, so a 5.1 s take is covered by 3 bars.
  const p = ideaProject({ duration: 5.1, beat: { id: "four", bpm: 120 } });
  assert.equal(p.bpm, 120);
  assert.deepEqual(p.drums, grooveHits("four", { bpm: 120, bars: 3 }));
  assert.deepEqual(p.notes, []);
  assert.deepEqual(p.made, { drums: ["tandem"] }, "PROV.1: the starter beat is Tandem's");
  // A take shorter than a bar still gets the bar.
  assert.deepEqual(ideaProject({ duration: 0.4, beat: { id: "straight", bpm: 100 } }).drums, grooveHits("straight", { bpm: 100, bars: 1 }));
  // An idea without a beat, or with one this version does not know, is the plain idea project.
  assert.deepEqual(ideaProject({ duration: 5 }), ideaProject());
  assert.deepEqual(ideaProject({ duration: 5, beat: { id: "polka", bpm: 120 } }), ideaProject());
});

test("#214 round 14: a conversation bound to another project is not read from a Tandem file", async () => {
  const { createHash } = await import("node:crypto");
  const sha = s => createHash("sha256").update(s).digest("hex");
  const project = bpm => JSON.stringify({ notes: [], drums: [], bpm });
  const talk = JSON.stringify({ format: "tandem-conversation", notes: ["Other song"] });
  const open = meta => readBundle(zipFiles([["project.json", project(90)], ["tandem.json", JSON.stringify(meta)], ["conversation.json", talk]]
    .map(([name, value]) => ({ name, data: text(value) }))));
  // Bound to the 120 BPM song's project: the 90 BPM project opens without it.
  assert.equal((await open({ conversation: true, conversation_project: sha(project(120)), conversation_sha: sha(talk) })).conversation, null);
  // Bound to this project but with other bytes: not read either.
  assert.equal((await open({ conversation: true, conversation_project: sha(project(90)), conversation_sha: sha("x") })).conversation, null);
  // Bound to this project and these bytes, or pending for them, or marked without a binding (writeBundle): read.
  assert.deepEqual((await open({ conversation: true, conversation_project: sha(project(90)), conversation_sha: sha(talk) })).conversation.notes, ["Other song"]);
  assert.deepEqual((await open({ conversation: true, conversation_project: sha(project(120)), conversation_sha: sha("x"),
    conversation_pending: { project: sha(project(90)), sha: sha(talk) } })).conversation.notes, ["Other song"]);
  assert.equal((await open({ conversation: false, conversation_project: sha(project(120)),
    conversation_pending: { project: sha(project(90)), sha: null } })).conversation, null);
  assert.deepEqual((await open({ conversation: true })).conversation.notes, ["Other song"]);
  assert.deepEqual((await open({ conversation_project: sha(project(120)), conversation_pending: { project: sha(project(90)), sha: sha(talk) } }))
    .conversation.notes, ["Other song"]);
  // #214 review round 15: a first save stopped before its last tandem.json write has only the pending pair: read.
  assert.deepEqual((await open({ conversation_pending: { project: sha(project(90)), sha: sha(talk) } })).conversation.notes, ["Other song"]);
  // A save stopped after its conversation replaced the visible one, over a song with the same project bytes: the file
  // cannot say which pair was committed (the committed conversation was moved aside, not zipped), so it opens without.
  assert.equal((await open({ conversation: true, conversation_project: sha(project(90)), conversation_sha: sha("old"),
    conversation_pending: { project: sha(project(90)), sha: sha(talk) } })).conversation, null);
});
