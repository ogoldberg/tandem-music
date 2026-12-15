// PROV.1: who made each part, recorded at each edit (made.js), and carried by every export.
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import {
  MADE_PARTS, MAKERS, UNKNOWN, CHAT_ACTIONS, cleanMade, trackMade, chatMarks, makersLine, partMadeLine, madeEntries,
  madeText, madeComment, MADE_FILE, downloadComment, recordingComment, recordingMadeFrom, copiedMakers, wroteNew,
} from "../made.js";
import { midiFile, stemsZip, levelExport, levelLine, STEM_RATE } from "../daw.js";
import { musicXml } from "../notation.js";
import { projectXml, dawProject } from "../dawproject.js";
import { encodeWav, wavComment, withWavComment, unzipFiles, writeBundle } from "../bundle.js";
import { projectFromState } from "../versions.js";
import { proposeShapes } from "../shape.js";
import { harmonyFingerprint, harmonyTargets, keepSpans, HARMONY_LOWEST, HARMONY_HIGHEST } from "../tuning.js";
import { addEnding, SECTION_PARTS } from "../sections.js";
import { isLayerKey } from "../layers.js";
import { barGrid } from "../bars.js";
import { withLine } from "../drawline.js";
import { barPattern, toggleStep, scopeBars, withPattern, tapFields } from "../steps.js";
import { placeSamples, placeKey, isPlaced } from "../placement.js";
import { mixGains, channel, scaled, dbToGain } from "../mixer.js";
import { arrangementSeconds } from "../daw.js";
import { evolutionPlan, mixEvolution, contentSeconds } from "../evolution.js";
import { madeSong, madeDrums, madeOutputs, MADE_AUDIO } from "./fixtures/make_made_fixture.mjs";

const N = (m, t) => ({ m, t, d: 0.5 });
const song = (fields = {}) => ({ bpm: 100, notes: [], drums: [], harmony: [], voice2: [], ...fields });

test("cleanMade keeps each maker once, unknown only first and never alone, and refuses anything else", () => {
  assert.deepEqual(cleanMade(undefined), {});
  assert.deepEqual(cleanMade(null), {});
  const made = { notes: ["person"], harmony: ["tandem", "person"], drums: [UNKNOWN, "ai"] };
  assert.deepEqual(cleanMade(made), made);
  for (const bad of [[], { notes: [] }, { notes: [UNKNOWN] }, { notes: ["ai", UNKNOWN] }, { notes: ["ai", "ai"] },
    { band: ["ai"] }, { notes: ["model"] }, { notes: "ai" }]) {
    assert.throws(() => cleanMade(bad), /Invalid project: made/, JSON.stringify(bad));
  }
  assert.deepEqual(MADE_PARTS, ["notes", "harmony", "voice2", "drums"]);
  assert.deepEqual(MAKERS, ["person", "tandem", "ai"]);
});

test("a part's maker is who wrote it: replaced starts again, changed adds a maker, unchanged keeps them", () => {
  const sung = song({ notes: [N(60, 0), N(62, 1)] });
  assert.deepEqual(trackMade(song(), sung), { notes: ["person"] }, "the person's first notes are theirs");
  const withChords = { ...sung, made: { notes: ["person"] }, harmony: [N(48, 0)] };
  assert.deepEqual(trackMade({ ...sung, made: { notes: ["person"] } }, withChords, { harmony: "tandem" }), { notes: ["person"], harmony: ["tandem"] });
  const before = { ...withChords, made: { notes: ["person"], harmony: ["tandem"] } };
  assert.deepEqual(trackMade(before, { ...before, harmony: [N(48, 0), N(52, 0)] }), { notes: ["person"], harmony: ["tandem", "person"] },
    "a chord the person added keeps the generator's chords");
  assert.deepEqual(trackMade(before, { ...before, harmony: [N(50, 0)] }), { notes: ["person"], harmony: ["person"] },
    "every chord note replaced: the person's");
  assert.deepEqual(trackMade(before, { ...before, harmony: [] }), { notes: ["person"] }, "an emptied part has no entry");
  assert.deepEqual(trackMade(before, before), before.made, "nothing changed, nothing new");
  const ai = trackMade(before, { ...before, notes: [...before.notes, N(64, 2)] }, { notes: "ai" });
  assert.deepEqual(ai.notes, ["person", "ai"]);
  assert.deepEqual(trackMade({ ...before, made: ai }, { ...before, notes: [...before.notes, N(64, 2), N(65, 3)] }, { notes: "ai" }).notes,
    ["person", "ai"], "a maker is listed once");
  assert.deepEqual(trackMade(before, { ...before, drums: [{ k: "kick", t: 0 }] }, { drums: ["tandem", "ai"] }).drums, ["tandem", "ai"],
    "two makers in one edit, in order");
});

test("a new tempo moves every note and makes nobody their author", () => {
  const before = song({ notes: [N(60, 0)], harmony: [N(48, 0)], made: { notes: ["person"], harmony: ["tandem"] } });
  const after = { ...before, bpm: 120, notes: [N(60, 0.1)], harmony: [N(48, 0.1)] };
  const keep = Object.fromEntries(MADE_PARTS.map(p => [p, "keep"]));
  assert.deepEqual(trackMade(before, after, keep), before.made);
});

test("a part from before PROV.1 is of unknown origin: never guessed, and named first when someone changes it", () => {
  const old = song({ notes: [N(60, 0), N(62, 1)], drums: [{ k: "kick", t: 0 }] });
  assert.deepEqual(trackMade(old, old), {}, "left as it was: still no entry");
  assert.deepEqual(trackMade(old, { ...old, notes: [...old.notes, N(64, 2)] }, { notes: "ai" }), { notes: [UNKNOWN, "ai"] });
  assert.deepEqual(trackMade(old, { ...old, notes: [N(70, 0)] }), { notes: ["person"] }, "replaced by the person: theirs");
  assert.deepEqual(trackMade(old, { ...old, bpm: 120 }, { notes: "keep", drums: "keep" }), {});
  assert.equal(makersLine(undefined), "Of unknown origin (made before Tandem kept track of who made each part).");
  assert.equal(makersLine([UNKNOWN, "ai"]),
    "Of unknown origin (made before Tandem kept track of who made each part), then changed by the AI chat (a language model).");
  assert.match(madeText(old), /^Melody: Of unknown origin/m);
  assert.match(madeText(old), /^Drums: Of unknown origin/m);
});

test("every chat action is classified: the model's own notes are the AI's, a generator's are Tandem's", async () => {
  const registry = JSON.parse(await readFile(new URL("../actions.json", import.meta.url), "utf8"));
  assert.deepEqual([...CHAT_ACTIONS].sort(), registry.actions.map(a => a.name).sort());
  assert.deepEqual(chatMarks([{ type: "add_note" }, { type: "generate_harmony" }]), { notes: ["ai"], harmony: ["tandem", "replace"] });
  assert.deepEqual(chatMarks([{ type: "add_beat" }, { type: "add_hit" }]), { drums: ["tandem", "replace", "ai"] });
  assert.deepEqual(chatMarks([{ type: "replace_drums" }, { type: "replace_notes" }, { type: "transpose" }]), { drums: ["ai", "replace"], notes: ["ai", "replace", "ai", "edit"] });
  assert.deepEqual(chatMarks([{ type: "set_feel" }]), { harmony: ["tandem"], drums: ["tandem"] });
  assert.deepEqual(chatMarks([{ type: "remove_track", track: "rhythm" }]), { drums: ["ai"] });
  assert.deepEqual(chatMarks([{ type: "set_genre" }, { type: "set_instrument" }, { type: "nonsense" }, null]), {});
  assert.deepEqual(Object.keys(chatMarks([{ type: "set_tempo" }])), MADE_PARTS);
});

test("the fixture tells the chat's melody note (the AI's) from Create harmony's chords (Tandem's)", async () => {
  const { project } = await madeSong();
  assert.deepEqual(project.made, { notes: ["person", "ai"], harmony: ["tandem", "person"], drums: ["tandem"] });
  const outputs = await madeOutputs();
  for (const [name, text] of Object.entries(outputs)) {
    assert.equal(text, await readFile(new URL("./fixtures/" + name, import.meta.url), "utf8"),
      name + " changed: rerun node tests/fixtures/make_made_fixture.mjs if on purpose");
  }
  const txt = outputs["made.txt"];
  assert.match(txt, /^Melody: Made by you, then changed by the AI chat \(a language model\)\.$/m);
  assert.match(txt, /^Chords: Written by Tandem's own generator \(written rules, no AI model\), then changed by you\.$/m);
  assert.match(txt, /^Drums: Written by Tandem's own generator/m);
  assert.match(txt, /^Your voice: Your recording, as you sang it\.$/m);
  assert.match(txt, /^Band: Generated by an AI model \(MusicGen-Melody\)/m);
});

test("a drum part with hits typed by hand and a hit from the chat's add_hit is the person's, then the AI's", async () => {
  const project = madeDrums();
  assert.deepEqual(project.made, { drums: ["person", "ai"] });
  assert.equal(project.drums.length, 4);
  assert.match((await madeOutputs())["made-drums.txt"], /^Drums: Made by you, then changed by the AI chat \(a language model\)\.$/m);
  assert.deepEqual(midiTexts(midiFile(project)).at(-1), ["Drums: Made by you, then changed by the AI chat (a language model)."]);
});

// The text events (meta 0x01) of each MIDI track, in order.
function midiTexts(bytes) {
  const out = [];
  for (let at = 14; at < bytes.length;) {
    const len = ((bytes[at + 4] << 24) | (bytes[at + 5] << 16) | (bytes[at + 6] << 8) | bytes[at + 7]) >>> 0, end = at + 8 + len, texts = [];
    for (let i = at + 8; i < end - 2; i++) {
      if (bytes[i] === 0xff && bytes[i + 1] === 0x01) {
        let n = 0, b, j = i + 2;
        do { b = bytes[j++]; n = (n << 7) | (b & 127); } while (b & 128);
        texts.push(new TextDecoder().decode(bytes.subarray(j, j + n)));
        i = j + n - 1;
      }
    }
    out.push(texts);
    at = end;
  }
  return out;
}

test("the MIDI file says who made each part someone else had a hand in; a song without made is as before", async () => {
  const { project } = await madeSong();
  const texts = midiTexts(midiFile(project));
  assert.deepEqual(texts.slice(1), [
    ["Melody: Made by you, then changed by the AI chat (a language model)."],
    ["Chords: Written by Tandem's own generator (written rules, no AI model), then changed by you."],
    ["Drums: Written by Tandem's own generator (written rules, no AI model)."],
  ]);
  const { made, ...without } = project;
  assert.deepEqual(midiFile({ ...without, made: { notes: ["person"], harmony: ["person"], drums: ["person"] } }), midiFile(without),
    "the person's own parts and parts of unknown origin add nothing");
  assert.deepEqual(midiTexts(midiFile(without)).flat(), []);
});

test("MusicXML and DAWproject carry the same lines; without made they are as before", async () => {
  const { project, key, title } = await madeSong();
  const { made, ...without } = project;
  const xml = musicXml(project, { key, title });
  assert.match(xml, /<miscellaneous-field name="made-notes">Melody: Made by you, then changed by the AI chat/);
  assert.equal(musicXml({ ...without, made: { notes: ["person"] } }, { key, title }), musicXml(without, { key, title }));
  assert.doesNotMatch(musicXml(without, { key, title }), /miscellaneous/);
  assert.match(projectXml(project, { audio: MADE_AUDIO, rate: 44100 }), /<Track [^>]*name="Harmony"[^>]*comment="Chords: Written by Tandem/);
  assert.doesNotMatch(projectXml(without, { audio: MADE_AUDIO, rate: 44100 }), /comment=/);
  const zip = await unzipFiles(dawProject({ project, rate: 8000, audio: { original: { samples: new Float32Array(800) } } }));
  assert.match(new TextDecoder().decode(zip.get(MADE_FILE)), /^Your voice as recorded: Your recording, as you sang it\.$/m);
});

// #198 review round 35: ICMT text ends at its first NUL, so a NUL in a band style would hide every credit after it.
test("a NUL inside a WAV's credits is left out, so the credits after it stay", () => {
  const project = { band: { style: "lo-fi\u0000band", follows: "melody" }, voice2_sung: { made: ["ai"] } };
  const comment = madeComment(project, { recordings: ["band", "voice2_sung"], heard: true });
  assert.match(comment, /\u0000/, "the credit text itself still holds the style as typed");
  for (const bytes of [encodeWav(Float32Array.of(0.25), 44100, { comment }), withWavComment(encodeWav(Float32Array.of(0.25), 44100), comment)]) {
    const read = wavComment(bytes);
    assert.doesNotMatch(read, /\u0000/);
    assert.match(read, /lo-fiband/);
    assert.match(read, /Written by the AI chat/);
  }
});

test("a WAV whose LIST chunk is cut short has no comment and never throws (#198 review round 29)", () => {
  const plain = encodeWav(Float32Array.of(0.25), 44100);
  const riff = (bytes) => { const out = Uint8Array.from(bytes); new DataView(out.buffer).setUint32(4, out.length - 8, true); return out; };
  const join = (...parts) => riff(parts.reduce((a, b) => Uint8Array.from([...a, ...b])));
  const hex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  // An INFO list that declares 128 bytes and ends after its type.
  assert.equal(wavComment(join(plain, hex("4c49535480000000494e464f"))), null);
  // A LIST too short to hold its type, an ICMT running past its list, and a chunk running past the file.
  assert.equal(wavComment(join(plain, hex("4c49535402000000494e"))), null);
  assert.equal(wavComment(join(plain, hex("4c4953540f000000494e464f49434d54ff00000041424300"))), null);
  assert.equal(wavComment(join(plain, hex("6a756e6b20000000"))), null);
  const good = encodeWav(Float32Array.of(0.25), 44100, { comment: "Melody: you." });
  assert.equal(wavComment(good), "Melody: you.");
  assert.equal(wavComment(good.subarray(0, good.length - 4)), null, "a comment cut off is no comment");
});

test("a WAV's ICMT comment: written only when given, read back, and in every WAV of Export stems", async () => {
  const samples = Float32Array.from({ length: 101 }, (_, i) => Math.sin(i) * 0.5);
  const plain = encodeWav(samples, 8000);
  assert.equal(plain.length, 44 + 202, "without a comment the WAV is as before");
  assert.equal(wavComment(plain), null);
  for (const comment of ["Melody: you.", "Odd", "Ünïcode ok"]) {
    const wav = encodeWav(samples, 8000, { comment });
    assert.deepEqual(wav.subarray(0, 4), plain.subarray(0, 4));
    assert.deepEqual(wav.subarray(8, plain.length), plain.subarray(8), "the samples are the same");
    assert.equal(new DataView(wav.buffer).getUint32(4, true), wav.length - 8, "the RIFF size covers the LIST chunk");
    assert.equal(wav.length % 2, 0);
    assert.equal(wavComment(wav), comment);
  }
  const { project } = await madeSong();
  const options = { recordings: ["melody", "drums"], heard: true };
  const comment = madeComment(project, options);
  assert.equal(comment, "Made with Tandem. Who made each part: Melody: Made by you, then changed by the AI chat (a language model). "
    + "Drums: Written by Tandem's own generator (written rules, no AI model).", "only the parts the mix holds");
  const zip = await unzipFiles(stemsZip({ parts: { melody: samples, drums: samples }, rate: 8000, midi: midiFile(project),
    made: madeText(project, options), comment }));
  for (const [name, bytes] of zip) if (name.endsWith(".wav")) assert.equal(wavComment(bytes), comment, name);
  assert.match(new TextDecoder().decode(zip.get(MADE_FILE)), /^Melody: Made by you/m);
  assert.doesNotMatch(new TextDecoder().decode(zip.get(MADE_FILE)), /^Chords/m, "a part the mixer silenced is not in the stems");
});

test("partMadeLine and madeEntries: a line only for a part someone else had a hand in; recordings by their slot", () => {
  const p = song({ notes: [N(60, 0)], harmony: [N(48, 0)], made: { notes: ["person"], harmony: ["tandem"] } });
  assert.equal(partMadeLine(p, "notes"), null);
  assert.equal(partMadeLine(p, "harmony"), "Chords: Written by Tandem's own generator (written rules, no AI model).");
  assert.equal(partMadeLine(p, "drums"), null);
  const names = madeEntries({ ...p, timbre: { instrument: "sax", source: "tuned" } }, { recordings: ["voice", "vocal", "accompaniment", "timbre", "voice2_sung"], voiceFrom: "tuned" })
    .map(e => `${e.name}: ${e.made}`);
  assert.deepEqual(names, [
    "Melody: Made by you.",
    "Chords: Written by Tandem's own generator (written rules, no AI model).",
    "Your voice: Your recording, separated from the music behind it by an AI model (Demucs), then pitch-corrected by Tandem (the WORLD vocoder, no AI model).",
    "Your voice, separated: Your recording, separated from the music behind it by an AI model (Demucs).",
    "The music behind your voice: Separated from your recording by an AI model (Demucs).",
    "Voice as instrument: Your pitch-corrected voice played as a soprano sax by an AI model (RAVE).",
    "Sung harmony: Your recording, moved onto the harmony voice's notes by Tandem (the WORLD vocoder, no AI model). The notes it follows: Of unknown origin (made before Tandem kept track of who made each part).",
  ]);
});

test("a project writes made only once something is recorded", () => {
  const base = { bpm: 100, instrument: "piano", melody_locked: true, notes: [N(60, 0)], drums: [], harmony: [], harmony_instrument: "piano",
    voice2: [], voice2_instrument: "piano", mix: {}, layers: [], sections: [], lyrics: "", genre: null, band: null, timbre: null,
    voice2_sung: null, takes: null, grid: null };
  assert.equal("made" in projectFromState(base), false);
  assert.equal("made" in projectFromState({ ...base, made: {} }), false);
  assert.deepEqual(projectFromState({ ...base, made: { notes: ["person"] } }).made, { notes: ["person"] });
});

test("the Tandem file carries made.txt when the writer gives it, and opens as before", async () => {
  const { project } = await madeSong();
  const { writeBundle, readBundle } = await import("../bundle.js");
  const original = encodeWav(new Float32Array(441), 44100), made = madeText(project, { recordings: ["original"] });
  const zip = writeBundle({ name: "Song", project, recordings: { original }, made });
  const files = await unzipFiles(zip);
  assert.deepEqual([...files.keys()], ["tandem.json", "project.json", MADE_FILE, "original.wav"]);
  assert.equal(new TextDecoder().decode(files.get(MADE_FILE)), made);
  assert.match(made, /^Your voice as recorded: Your recording, as you sang it\.$/m);
  const back = await readBundle(zip);
  assert.deepEqual(back.project.made, project.made);
  assert.deepEqual([...(await unzipFiles(writeBundle({ name: "Song", project, recordings: { original } }))).keys()],
    ["tandem.json", "project.json", "original.wav"], "without made, the file is as before");
});

test("a recording downloaded on its own: the music names Demucs, the polished or tuned voice only when made from the separated vocal", () => {
  const music = downloadComment("accompaniment");
  assert.equal(music, "Made with Tandem. Who made each part: The music behind your voice: Separated from your recording by an AI model (Demucs).");
  assert.equal(downloadComment("accompaniment", { separated: true }), music);
  assert.equal(downloadComment("polished"), null, "the person's own voice, cleaned up, carries no comment");
  assert.equal(downloadComment("tuned", { separated: false }), null);
  assert.equal(downloadComment("polished", { separated: true }), "Made with Tandem. Who made each part: Your voice, cleaned up: Your recording, "
    + "separated from the music behind it by an AI model (Demucs), then cleaned up by Tandem (EQ, noise gate and compression, no AI model).");
  assert.match(downloadComment("tuned", { separated: true }), /^Made with Tandem\. Who made each part: Your voice, pitch-corrected: Your recording, separated from the music behind it by an AI model \(Demucs\), then pitch-corrected by Tandem \(the WORLD vocoder, no AI model\)\.$/);
  assert.equal(downloadComment("original", { separated: true }), null);
});

test("withWavComment adds the comment to a WAV made elsewhere and leaves its audio as it was", () => {
  for (const n of [101, 100]) {
    const plain = encodeWav(Float32Array.from({ length: n }, (_, i) => Math.sin(i) * 0.5), 8000);
    // A chunk of odd length after the data, as another writer may leave, so the LIST chunk needs a pad byte first.
    const extra = new Uint8Array(plain.length + 9), v = new DataView(extra.buffer);
    extra.set(plain); extra.set([..."junk"].map(c => c.charCodeAt(0)), plain.length); v.setUint32(plain.length + 4, 1, true);
    v.setUint32(4, extra.length - 8, true);
    for (const wav of [plain, extra]) {
      const comment = downloadComment("accompaniment"), out = withWavComment(wav, comment);
      assert.deepEqual(out.subarray(8, wav.length), wav.subarray(8), "every byte after the RIFF size is kept");
      assert.equal(new DataView(out.buffer).getUint32(4, true), out.length - 8);
      assert.equal(out.length % 2, 0);
      assert.equal(wavComment(out), comment);
    }
  }
  const notWav = new Uint8Array([1, 2, 3]);
  assert.equal(withWavComment(notWav, "x"), notWav);
  const plain = encodeWav(new Float32Array(10), 8000);
  assert.equal(withWavComment(plain, null), plain);
});

test("#198 review round 31: Download music's credit is the first comment a RIFF reader finds, whatever metadata the WAV had", async () => {
  const pcm = encodeWav(Float32Array.from({ length: 100 }, (_, i) => Math.sin(i) * 0.4), 8000);
  const riff = (bytes) => { const out = Uint8Array.from(bytes); new DataView(out.buffer).setUint32(4, out.length - 8, true); return out; };
  const join = (...parts) => riff(parts.reduce((a, b) => Uint8Array.from([...a, ...b])));
  const hex = (h) => Uint8Array.from(h.match(/../g), (x) => parseInt(x, 16));
  const samples = (wav) => { const v = new DataView(wav.buffer, wav.byteOffset); for (let o = 12; o + 8 <= wav.length;) {
    const id = String.fromCharCode(...wav.subarray(o, o + 4)), n = v.getUint32(o + 4, true);
    if (id === "data") return [...wav.subarray(o + 8, Math.min(wav.length, o + 8 + n))]; o += 8 + n + (n & 1); } return null; };
  // Every chunk of the result lies inside the file, and the RIFF size covers them.
  const walks = (wav) => { const v = new DataView(wav.buffer, wav.byteOffset); let o = 12;
    while (o + 8 <= wav.length) { const n = v.getUint32(o + 4, true); if (o + 8 + n > wav.length) return false; o += 8 + n + (n & 1); }
    return o === wav.length && v.getUint32(4, true) === wav.length - 8; };
  const credit = downloadComment("accompaniment");
  const someone = encodeWav(Float32Array.from({ length: 100 }, (_, i) => Math.sin(i) * 0.4), 8000, { comment: "Mastered by Sam" });
  // An INFO list with a title (INAM "Song!") and a comment of its own (ICMT "ABC").
  const titled = join(pcm, hex("4c4953541e000000494e464f" + "494e414d06000000536f6e672100" + "49434d540400000041424300"));
  const cases = [
    ["an ICMT of its own", someone, `${credit}\n\nMastered by Sam`],
    ["an INFO list that declares more than it holds", join(pcm, hex("4c49535410000000494e464f")), credit],
    ["a chunk after the samples cut off", join(pcm, hex("6a756e6b20000000")), credit],
    ["no metadata", pcm, credit]];
  for (const [what, wav, comment] of cases) {
    let got = null;
    const { els, $ } = controls();
    studio(["async function downloadMade(", "$('downloadband').onclick"], {
      $, accompaniment: new Blob([wav], { type: "audio/wav" }), vocal: null, downloadComment, withWavComment, wavComment, recordingMadeFrom,
      download: (blob, name) => { got = { blob, name }; }, fileFor: k => k + ".wav" });
    await els.downloadband.onclick();
    const out = new Uint8Array(await got.blob.arrayBuffer());
    assert.equal(wavComment(out), comment, what);
    assert.ok(walks(out), `${what}: every chunk is inside the file`);
    assert.deepEqual(samples(out), samples(wav), `${what}: the samples are as they were`);
  }
  // A data chunk that declares more than the file holds keeps the samples there are; other INFO entries stay.
  const long = Uint8Array.from(pcm); new DataView(long.buffer).setUint32(40, 1 << 20, true);
  const out = withWavComment(long, credit);
  assert.equal(wavComment(out), credit);
  assert.ok(walks(out));
  assert.deepEqual(samples(out), samples(pcm));
  const kept = withWavComment(titled, credit);
  assert.equal(wavComment(kept), `${credit}\n\nABC`, "the credit first, the file's own comment kept after it");
  assert.match(String.fromCharCode(...kept), /INAM\x06\0\0\0Song!/, "the WAV's title is kept");
});

test("#198 review round 31: Save song's made.txt credits every kept take it holds", async () => {
  const takes = { list: [{ id: "one", name: "Take 1", seconds: 1 }, { id: "two", name: "Take 2", seconds: 1 }], comp: [{ take: "two", from: 0, to: 1 }] };
  const text = madeText({ notes: [], drums: [], takes }, { recordings: ["original", "take-one", "take-two"] });
  assert.match(text, /^Take 1: Your recording, as you sang it\.$/m);
  assert.match(text, /^Take 2: Your recording, as you sang it\.$/m);
  assert.doesNotMatch(madeText({ notes: [], drums: [], takes }, { recordings: ["original", "take-two"] }), /Take 1/, "only the takes the file holds");
  // #198 review round 32: the studio's own Save song (projectFile) writes a Tandem file whose made.txt credits both
  // kept takes beside their WAVs.
  const at = PAGE.findIndex(l => l.startsWith("async function projectFile("));
  assert.ok(at >= 0, "index.html has projectFile");
  let end = at + 1;
  while (end < PAGE.length && PAGE[end].startsWith("  ")) end++;
  const projectFile = new Function("toWav", "context", "writeBundle", "madeText", "recordingMadeFrom", "wavComment",
    `${PAGE.slice(at, end).join("\n")}\nreturn projectFile`)(
    async blob => new Uint8Array(await blob.arrayBuffer()), () => ({}), writeBundle, madeText, recordingMadeFrom, wavComment);
  const wav = () => new Blob([encodeWav(Float32Array.of(0.25, -0.25), 8000)], { type: "audio/wav" });
  const file = await projectFile({ name: "Two takes", project: { notes: [], drums: [], takes },
    blobs: { original: wav(), "take-one": wav(), "take-two": wav() } });
  const files = await unzipFiles(file);
  const names = [...files.keys()];
  assert.ok(names.includes("take-one.wav") && names.includes("take-two.wav"), `both takes are in the file: ${names}`);
  const made = new TextDecoder().decode(files.get("made.txt"));
  assert.match(made, /^Take 1: Your recording, as you sang it\.$/m, "Save song credits the first kept take");
  assert.match(made, /^Take 2: Your recording, as you sang it\.$/m, "Save song credits the second kept take");
});

test("#198 review round 33: a recording's credit counts only in its own slot, in Save song and in the mix", async () => {
  // A Tandem file whose tuned.wav carries a polished voice's comment (made without the separated vocal), beside a vocal.wav.
  const at = PAGE.findIndex(l => l.startsWith("async function projectFile("));
  let end = at + 1;
  while (end < PAGE.length && PAGE[end].startsWith("  ")) end++;
  const projectFile = new Function("toWav", "context", "writeBundle", "madeText", "recordingMadeFrom", "wavComment",
    `${PAGE.slice(at, end).join("\n")}\nreturn projectFile`)(
    async blob => new Uint8Array(await blob.arrayBuffer()), () => ({}), writeBundle, madeText, recordingMadeFrom, wavComment);
  const wav = comment => new Blob([encodeWav(Float32Array.of(0.25), 44100, { comment })], { type: "audio/wav" });
  const files = await unzipFiles(await projectFile({ name: "Slots", project: { notes: [], drums: [] },
    blobs: { original: wav(), vocal: wav(), tuned: wav(recordingComment("polished")) } }));
  const line = new TextDecoder().decode(files.get("made.txt")).split("\n").find(x => x.startsWith("Your voice, pitch-corrected:"));
  assert.match(line ?? "", /Demucs/, "Save song reads the tuned voice by the separated-vocal rule, not the polished comment");
  // The mix (Export WAV, Share the song, Export DAWproject, Play my voice on it) reads it the same way.
  const { madeFromNow } = studio(["async function madeFromVocal(", "function madeFromNow("], {
    polished: wav(recordingComment("tuned")), tuned: wav(recordingComment("polished")), vocal: wav(), recordingMadeFrom, wavComment },
    "return {madeFromNow}");
  assert.deepEqual(await madeFromNow(), { polished: true, tuned: true }, "each voice's comment for the other slot is none for it");
});

test("#198 review round 32: Download music credits Demucs whatever comment the music carries, and an old comment's bytes stay", async () => {
  const polished = encodeWav(Float32Array.of(0.25), 44100, { comment: recordingComment("polished") });
  let got = null;
  const { els, $ } = controls();
  studio(["async function downloadMade(", "$('downloadband').onclick"], {
    $, accompaniment: new Blob([polished], { type: "audio/wav" }), vocal: null, downloadComment, withWavComment, wavComment, recordingMadeFrom,
    download: blob => { got = blob; }, fileFor: k => k + ".wav" });
  await els.downloadband.onclick();
  assert.match(wavComment(new Uint8Array(await got.arrayBuffer())), /The music behind your voice: Separated from your recording by an AI model \(Demucs\)/);
  assert.equal(recordingMadeFrom(recordingComment("polished"), "accompaniment"), null, "a polished voice's comment says nothing of the music");
  assert.equal(recordingMadeFrom(recordingComment("polished"), "tuned"), null);
  assert.equal(recordingMadeFrom(recordingComment("tuned", { separated: true }), "tuned"), true);
  // An ICMT written in a single-byte encoding ("Caf\xe9") is kept byte for byte after the credit.
  const pcm = encodeWav(Float32Array.of(0.25), 44100), list = Uint8Array.from(Buffer.from("4c49535412000000494e464f49434d5405000000436166e90000", "hex"));
  const legacy = new Uint8Array(pcm.length + list.length); legacy.set(pcm); legacy.set(list, pcm.length);
  new DataView(legacy.buffer).setUint32(4, legacy.length - 8, true);
  const out = Buffer.from(withWavComment(legacy, "Demucs credit"));
  assert.ok(out.includes(Buffer.from("Demucs credit\n\nCaf\xe9\0", "latin1")), "the old comment's bytes follow the credit unchanged");
});

test("a person's edit of a part's own notes keeps who wrote them, even when every note moves", () => {
  const ai = song({ notes: [N(60, 0), N(64, 1)], made: { notes: ["ai"] } });
  const octave = { ...ai, notes: [N(72, 0), N(76, 1)] };
  assert.deepEqual(trackMade(ai, octave, { notes: "edit" }), { notes: ["ai", "person"] }, "moved up an octave by the person");
  assert.deepEqual(trackMade(ai, octave), { notes: ["person"] }, "without the mark every note new is a replacement");
  const mine = song({ notes: [N(60, 0)], made: { notes: ["person"] } });
  assert.deepEqual(trackMade(mine, { ...mine, notes: [N(62, 0)] }, chatMarks([{ type: "transpose", semitones: 2 }])),
    { notes: ["person", "ai"] }, "the chat's transpose keeps the person's credit");
  assert.deepEqual(trackMade(ai, { ...ai, notes: [N(62, 0.5)] }, { notes: "edit" }), { notes: ["ai", "person"] });
});

test("the chat's actions are credited one by one: a beat replaced by the model's own hit is the AI's", async () => {
  const { applyActions } = await import("../actions.js");
  const p = song({ notes: [N(60, 0), N(62, 1), N(64, 2), N(65, 3)], made: { notes: ["person"] } });
  const steps = [];
  applyActions(p, [{ type: "add_beat", groove: "straight", bars: 4 }, { type: "replace_drums", drums: [{ k: "snare", t: 0.5 }] }],
    { step: (a, was) => { steps.push(a.type); p.made = trackMade(was, p, chatMarks([a])); } });
  assert.deepEqual(steps, ["add_beat", "replace_drums"]);
  assert.deepEqual(p.drums, [{ k: "snare", t: 0.5 }]);
  assert.deepEqual(p.made, { notes: ["person"], drums: ["ai"] });
});

test("the polished or tuned voice in a mix names Demucs first when the take was separated", () => {
  const p = song({ notes: [N(60, 0)], made: { notes: ["person"] } });
  for (const [from, step] of [["polished", "cleaned up by Tandem"], ["tuned", "pitch-corrected by Tandem"]]) {
    const split = madeComment(p, { recordings: ["voice"], voiceFrom: from, separated: true, heard: true });
    assert.match(split, new RegExp(`Your voice: Your recording, separated from the music behind it by an AI model \\(Demucs\\), then ${step}`));
    const whole = madeComment(p, { recordings: ["voice"], voiceFrom: from, heard: true });
    assert.doesNotMatch(whole, /Demucs/);
  }
  const stems = madeText(p, { recordings: ["polished", "vocal", "accompaniment"] });
  assert.match(stems, /Your voice, cleaned up: Your recording, separated .*\(Demucs\), then cleaned up by Tandem/);
});

test("a whole part the chat writes anew is the AI's alone, even when a note matches one it had (#198 review)", async () => {
  const { applyActions } = await import("../actions.js");
  const p = { bpm: 100, notes: [], drums: [] };
  applyActions(p, [{ type: "add_beat", groove: "straight", bars: 1 }, { type: "replace_drums", drums: [{ k: "kick", t: 0 }] }],
    { step: (a, before) => { p.made = trackMade(before, p, chatMarks([a])); } });
  assert.deepEqual(p.made.drums, ["ai"]);
  const mine = song({ notes: [N(60, 0), N(62, 1)], made: { notes: ["person"] } });
  assert.deepEqual(trackMade(mine, { ...mine, notes: [N(60, 0)] }, chatMarks([{ type: "replace_notes" }])), { notes: ["ai"] });
  assert.deepEqual(trackMade(mine, { ...mine, notes: [N(60, 0)] }, chatMarks([{ type: "add_note" }])), { notes: ["person", "ai"] },
    "an added or removed note is a change, not a part written anew");
});

test("a part written anew as a whole starts its makers again, even as the old part note for note (#198 round 4)", async () => {
  const { applyActions } = await import("../actions.js");
  // The straight starter beat happens to begin with the AI's kick at zero: the beat replaced the drums all the same.
  const p = song({ drums: [{ k: "kick", t: 0 }], made: { drums: ["ai"] } });
  applyActions(p, [{ type: "add_beat", groove: "straight", bars: 1 }], { step: (a, was, wrote) => { p.made = trackMade(was, p, chatMarks([a], wrote)); } });
  assert.deepEqual(p.made.drums, ["tandem"]);
  // replace_notes or replace_drums writing exactly what was there is still the AI's part now.
  const mine = song({ notes: [N(60, 0)], drums: [{ k: "snare", t: 0.5 }], made: { notes: ["person"], drums: ["person", "tandem"] } });
  assert.deepEqual(trackMade(mine, structuredClone(mine), chatMarks([{ type: "replace_notes" }, { type: "replace_drums" }])), { notes: ["ai"], drums: ["ai"] });
  // Generate writes the chords anew; Starter beat with Keep off as well (the studio marks ["tandem", "replace"]).
  const chords = song({ harmony: [N(48, 0), N(52, 0)], made: { harmony: ["ai"] } });
  assert.deepEqual(trackMade(chords, { ...chords, harmony: [N(48, 0), N(55, 0)] }, chatMarks([{ type: "generate_harmony" }])), { harmony: ["tandem"] });
  assert.deepEqual(trackMade(chords, { ...chords, harmony: [N(48, 0), N(55, 0)] }, { harmony: ["tandem", "replace"] }), { harmony: ["tandem"] });
  // A person's edit of one chord keeps who wrote the part (the chord control marks "edit").
  assert.deepEqual(trackMade({ ...chords, made: { harmony: ["tandem"] } }, { ...chords, harmony: [N(49, 0), N(53, 0)] }, { harmony: "edit" }), { harmony: ["tandem", "person"] });
});

test("set_feel says which parts it wrote: a beat the person made and kept is not credited to Tandem (#198 round 4)", async () => {
  const { applyActions } = await import("../actions.js");
  const notes = [N(60, 0), N(64, 1), N(67, 2), N(72, 3)];
  // A beat the person made stays: set_feel writes the chords only.
  const p = song({ notes, drums: [{ k: "snare", t: 0.25 }, { k: "kick", t: 1.1 }], made: { notes: ["person"], drums: ["person"] } });
  const wrote = [];
  applyActions(p, [{ type: "set_feel", feeling: "calm" }], { step: (a, was, w) => { wrote.push(...w); p.made = trackMade(was, p, chatMarks([a], w)); } });
  assert.deepEqual(wrote, ["harmony"]);
  assert.deepEqual(p.made, { notes: ["person"], harmony: ["tandem"], drums: ["person"] });
  // Over no drums it writes a starter beat, and the chords again over chords the AI's chat had a hand in.
  const q = song({ notes, harmony: [N(48, 0)], made: { notes: ["person"], harmony: ["person", "ai"] } });
  applyActions(q, [{ type: "set_feel", feeling: "joyful" }], { step: (a, was, w) => { q.made = trackMade(was, q, chatMarks([a], w)); } });
  assert.ok(q.drums.length);
  assert.deepEqual(q.made, { notes: ["person"], harmony: ["tandem"], drums: ["tandem"] });
});

test("the voice as an instrument and the sung harmony name Demucs when made from the separated vocal (#198 round 4)", () => {
  const p = song({ timbre: { id: "t", instrument: "sax", source: "take", seconds: 2, muted: false, model: "rave", separated: true },
    voice2_sung: { id: "s", seconds: 2, muted: false, line: "0123abcd", separated: true } });
  const text = madeText(p, { recordings: ["timbre", "voice2_sung"] });
  assert.match(text, /Voice as instrument: Your voice, separated from the music behind it by an AI model \(Demucs\), played as a soprano sax by an AI model \(RAVE\)\./);
  assert.match(text, /Sung harmony: Your recording, separated from the music behind it by an AI model \(Demucs\), then moved onto the harmony voice's notes by Tandem/);
  const whole = madeText({ ...p, timbre: { ...p.timbre, separated: undefined }, voice2_sung: { ...p.voice2_sung, separated: undefined } }, { recordings: ["timbre", "voice2_sung"] });
  assert.doesNotMatch(whole, /Demucs/);
  assert.match(whole, /Sung harmony: Your recording, moved onto/);
});

test("the DAWproject metadata comment carries the credits after the key (#198 round 4)", async () => {
  const project = song({ notes: [N(60, 0)], made: { notes: ["ai"] } });
  const files = await unzipFiles(dawProject({ project, rate: 44100, key: { tonic: 0, mode: "major" } }));
  const meta = new TextDecoder().decode(files.get("metadata.xml"));
  assert.match(meta, /<Comment>Key: C major\. Made with Tandem\. Who made each part: Melody: Written by the AI chat \(a language model\)\.<\/Comment>/);
});

test("an action the song cannot take names no maker: hand-written chords stay the person's (#198 round 5)", async () => {
  const { applyActions } = await import("../actions.js");
  // No melody, so generate_harmony is skipped and the chords are left as they were.
  const p = { bpm: 100, notes: [], drums: [], harmony: [{ m: 48, t: 0, d: 1 }], made: { harmony: ["person"] } };
  const problems = [], steps = [];
  const ran = applyActions(p, [{ type: "generate_harmony", style: "chords" }], { problems, step: (a, b, w) => { steps.push(a.type); p.made = trackMade(b, p, chatMarks([a], w)); } });
  assert.equal(ran, 0);
  assert.equal(problems.length, 1);
  assert.deepEqual(steps, []);
  assert.deepEqual(p.made.harmony, ["person"]);
});

test("#198 review round 5: a part copied from another keeps that part's makers, then the person who copied it", () => {
  const melody = [N(60, 0), N(64, 1)], third = [N(64, 0), N(67, 1)];
  const before = song({ notes: melody, made: { notes: ["ai"] } });
  const marks = { voice2: [...copiedMakers(before, "notes"), "person"] };
  assert.deepEqual(trackMade(before, { ...before, voice2: third }, marks), { notes: ["ai"], voice2: ["ai", "person"] },
    "a duplicated AI melody is the AI's, then changed by you");
  const withVoice = { ...before, voice2: [N(55, 3)], made: { notes: ["ai"], voice2: ["tandem"] } };
  assert.deepEqual(trackMade(withVoice, { ...withVoice, voice2: [N(55, 3), ...third] }, marks).voice2, ["tandem", "ai", "person"],
    "copied into a harmony voice that was there, its makers stay and the melody's are added");
  const old = song({ notes: melody });
  assert.deepEqual(copiedMakers(old, "notes"), [UNKNOWN]);
  assert.deepEqual(trackMade(old, { ...old, voice2: third }, { voice2: [...copiedMakers(old, "notes"), "person"] }).voice2, [UNKNOWN, "person"],
    "a melody of unknown origin copied is still of unknown origin, then changed by you");
  assert.deepEqual(trackMade(withVoice, { ...withVoice, voice2: [N(55, 3), ...third] }, { voice2: [UNKNOWN, "person"] }).voice2, [UNKNOWN, "tandem", "person"],
    "unknown is never added after a known maker: it opens the list (#198 round 7)");
  assert.deepEqual(copiedMakers(song(), "notes"), []);
});

test("#198 review round 5: wroteNew says whether a part holds anything it did not, even when it got shorter", () => {
  const kick = { k: "kick", t: 0 }, hats = Array.from({ length: 16 }, (_, i) => ({ k: "hat", t: 2 + i * 0.25 }));
  const shaped = [kick, { k: "kick", t: 2 }, { k: "kick", t: 4 }, { k: "kick", t: 8 }, { k: "snare", t: 8 }];
  assert.equal(wroteNew([kick, ...hats], shaped), true, "the copies and the ending's snare are new, though the beat is shorter");
  assert.equal(wroteNew([kick, ...hats], [kick, ...hats.slice(0, 4)]), false, "only cut: nothing new");
  assert.equal(wroteNew([], []), false);
  assert.equal(wroteNew(undefined, [kick]), true);
});

test("#198 review round 7: Make it a song credits Tandem only with the parts it copies or writes, not one it moves", () => {
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 1, d: 0.9 }], drums: [{ k: "kick", t: 0 }], harmony: [],
    voice2: [{ m: 72, t: 2, d: 0.9 }], sections: [{ name: "Verse", from: 0, to: 2 }, { name: "Outro", from: 2, to: 4 }], made: { voice2: ["ai"] } };
  const x = proposeShapes(state).find(s => s.id === "short");
  assert.deepEqual(x.project.voice2, [{ m: 72, t: 4, d: 0.9 }], "the Outro's harmony voice note only moved");
  assert.deepEqual([...x.wrote].sort(), ["drums", "notes"], "the verse's notes and beat are copied");
  const keyed = proposeShapes(state, { key: { tonic: 0, mode: "major" } }).find(s => s.id === "short");
  assert.ok(keyed.project.harmony.length && keyed.wrote.includes("harmony") && !keyed.wrote.includes("voice2"),
    "with a key the chords are written for it, and the moved line is still not");
  const marks = Object.fromEntries(MADE_PARTS.map(k => [k, x.wrote.includes(k) ? ["tandem", "edit"] : "keep"]));
  const made = trackMade(state, { ...state, ...x.project }, marks);
  assert.deepEqual(made.voice2, ["ai"], "the moved line keeps its makers");
  assert.deepEqual(made.notes, [UNKNOWN, "tandem"], "the copied melody gets Tandem after its makers");
});

test("#198 review round 7: Make it a song's ending is credited in the chords and drums it writes", () => {
  // The chords and the beat play only after the verse, so Play it again copies none of them: the ending writes them.
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 1, d: 0.9 }], drums: [{ k: "kick", t: 2.5 }],
    harmony: [{ m: 48, t: 2.5, d: 0.5 }], voice2: [], sections: [{ name: "Verse", from: 0, to: 2 }], made: { harmony: ["person"] } };
  const x = proposeShapes(state, { key: { tonic: 0, mode: "major" } }).find(s => s.id === "short");
  assert.ok(x.added.some(a => a.startsWith("an ending")), x.added.join());
  assert.deepEqual(x.wrote, ["notes", "harmony", "drums"]);
});

test("#198 review round 7: a sung harmony names who made the notes it was sung on, even after the line changed", () => {
  const voice2 = [{ m: 64, t: 0, d: 0.8 }], line = harmonyFingerprint(voice2);
  const sung = { id: "sung", seconds: 1, muted: false, line, made: ["ai", "person"] };
  const p = song({ voice2, voice2_sung: sung, made: { voice2: ["ai", "person"] } });
  const opts = { recordings: ["voice2_sung"], heard: true };
  assert.match(madeComment(p, opts), /Sung harmony: [^:]*no AI model\)\. The notes it follows: Written by the AI chat \(a language model\), then changed by you\./,
    "the makers kept when it was sung");
  const changed = { ...p, voice2: [N(50, 0)], made: { voice2: ["tandem"] } };
  assert.match(madeComment(changed, opts), /The notes it follows: Written by the AI chat/, "the line has changed since: still the makers kept");
  assert.doesNotMatch(madeComment(changed, opts), /Tandem's own generator/);
  // #198 round 8: nothing kept (sung before Tandem kept it) is unknown, even while the harmony voice is the same line.
  const { made: _, ...bare } = sung;
  assert.match(madeComment({ ...p, voice2_sung: bare }, opts), /The notes it follows: Of unknown origin/);
  const unknown = { ...p, made: { voice2: ["tandem"] }, voice2_sung: { ...sung, made: [UNKNOWN] } };
  assert.match(madeComment(unknown, opts), /The notes it follows: Of unknown origin/, "the same notes made later by Tandem say nothing of it");
});

test("#198 review round 7: a melody of unknown origin duplicated into a harmony voice with known makers keeps unknown", () => {
  const before = song({ notes: [{ m: 60, t: 0, d: 0.8 }], voice2: [{ m: 84, t: 0, d: 0.4 }], made: { voice2: ["person"] } });
  const after = { ...before, voice2: [...before.voice2, { m: 64, t: 0, d: 0.8 }] };
  after.made = trackMade(before, after, { voice2: [...copiedMakers(before, "notes"), "person"] });
  assert.deepEqual(after.made.voice2, [UNKNOWN, "person"]);
  assert.match(madeComment(after, { recordings: ["voice2"], heard: true }), /Harmony voice: Of unknown origin/);
  const ai = { ...before, made: { voice2: ["ai"] } };
  assert.deepEqual(trackMade(ai, { ...ai, voice2: after.voice2 }, { voice2: [UNKNOWN, "person"] }).voice2, [UNKNOWN, "ai", "person"]);
});

// #198 review round 8: the studio's own handlers, run here with the rest of the page stood in for: the lines of
// index.html that start as given (a handler opening a block runs to the `};` line that closes it), the real madeBy, and
// an edit() that records `made` as the studio's does (trackMade over the marks the handler names).
const PAGE = readFileSync(new URL("../index.html", import.meta.url), "utf8").split("\n");
function studio(starts, scope, body = "") {
  const src = ["let madeMarks=null;function madeBy(", ...starts].map(s => {
    const i = PAGE.findIndex(l => l.startsWith(s));
    assert.ok(i >= 0, `index.html has a line starting ${s}`);
    if (PAGE[i].endsWith("{")) return PAGE.slice(i, PAGE.indexOf("};", i) + 1).join("\n");
    // A statement goes on over the lines after it that start with one space (renderParts, tapStep).
    let j = i + 1;
    while (j < PAGE.length && /^ \S/.test(PAGE[j])) j++;
    return PAGE.slice(i, j).join("\n");
  }).join("\n");
  const edit = "function edit(label,fn){const before=structuredClone(state),madeWas=state.made;madeMarks={};try{fn()}finally{"
    + "state.made=state.made===madeWas?trackMade(before,state,madeMarks):cleanMade(state.made);madeMarks=null}return true}"
    + "function editIn(view,label,fn){return edit(label,fn)}";
  const all = { trackMade, cleanMade, UNKNOWN, status: () => {}, stop: () => {}, ...scope };
  return new Function(...Object.keys(all), `${edit}\n${src}\n${body}`)(...Object.values(all));
}
const controls = () => { const els = {}; return { els, $: id => (els[id] ??= { value: "" }) }; };

test("#198 review round 8: Add ending keeps the maker of a chord it only shortens; chords it replaces whole are Tandem's", () => {
  const run = harmony => {
    const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 2.5, d: 0.9 }], harmony, voice2: [], drums: [],
      sections: [], placed: null, made: { harmony: ["person"] } };
    const { els, $ } = controls();
    studio(["function sectionEdit(", "$('addending').onclick"], {
      state, $, addEnding, SECTION_PARTS, recordingLengths: () => ({}), presentParts: () => [], mixGains: () => ({}),
      rollKey: () => ({ tonic: 0, mode: "major" }) }, "let selSection,loopZone,loopOn;");
    els.addending.onclick();
    return state;
  };
  const shortened = run([{ m: 50, t: 0, d: 2.8 }]);
  assert.deepEqual(shortened.harmony[0], { m: 50, t: 0, d: 2 }, "the person's chord stops where the ending starts");
  assert.deepEqual(shortened.made.harmony, ["person", "tandem"]);
  const replaced = run([{ m: 50, t: 2.5, d: 0.5 }]);
  assert.ok(replaced.harmony.every(n => n.t === 2), "the person's only chord was in the ending's bar");
  assert.deepEqual(replaced.made.harmony, ["tandem"], "nothing of the person's chords is left");
});

test("#198 review round 8: Make it a song's Keep leaves a part it only moves to its makers (the AI's Outro line)", () => {
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 1, d: 0.9 }], drums: [{ k: "kick", t: 0 }], harmony: [],
    voice2: [{ m: 72, t: 2, d: 0.9 }], sections: [{ name: "Verse", from: 0, to: 2 }, { name: "Outro", from: 2, to: 4 }],
    placed: null, made: { voice2: ["ai"] } };
  const x = proposeShapes(state).find(s => s.id === "short");
  const { $ } = controls();
  const keep = studio(["$('shapekeep').onclick"], { state, $, SECTION_PARTS, wroteNew, shapeReport: () => "" },
    "let selSection,loopZone,loopOn,shapeTry;return list=>{shapeTry={list,i:0};$('shapekeep').onclick()}");
  keep([x]);
  assert.deepEqual(state.voice2, [{ m: 72, t: 4, d: 0.9 }], "the Outro moved later");
  assert.deepEqual(state.made.voice2, ["ai"], "the moved line keeps its makers");
  assert.deepEqual(state.made.notes, [UNKNOWN, "tandem"], "the copied melody gets Tandem after its makers");
  assert.deepEqual(state.sections, x.project.sections);
});

test("#198 review round 8: Export stems' mix.wav names only what that mix holds; made.txt names every stem", async () => {
  const wav = new Blob([encodeWav(new Float32Array(8), 8000)], { type: "audio/wav" });
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [], voice2: [], drums: [], made: { notes: ["person"] } };
  const { els, $ } = controls();
  let zip = null;
  const samples = Float32Array.from({ length: 400 }, (_, i) => Math.sin(i) * 0.3);
  studio(["const madeOptions=", "$('exportstems').onclick"], {
    state, $, audio: wav, polished: null, tuned: null, vocal: wav, accompaniment: wav, GEN_KEYS: [], generated: new Map(),
    exportMidi: p => midiFile(p), levelExport, levelLine, stemsZip, madeText, madeComment, isLayerKey, STEM_RATE,
    // The take was separated and the voice is muted: the mix is the melody alone.
    renderParts: async () => ({ parts: { melody: samples }, layers: [], frames: samples.length, note: "",
      voiceSrc: { voiceFrom: "vocal", separated: true } }),
    vocalStem: async () => samples, laid: s => s, fileFor: k => k, exportedGain: () => {},
    download: blob => { zip = blob; } });
  await els.exportstems.onclick();
  assert.ok(zip, "the stems were written");
  const files = await unzipFiles(new Uint8Array(await zip.arrayBuffer()));
  const mix = wavComment(files.get("mix.wav"));
  assert.equal(mix, "Made with Tandem. Who made each part: Melody: Made by you.", "as Export WAV says of the same mix");
  assert.equal(wavComment(files.get("melody.wav")), mix, "a stem names its own part");
  assert.match(wavComment(files.get("vocal-separated.wav")), /Demucs/, "the separated vocal's own file names Demucs");
  assert.equal(wavComment(files.get("vocal-original.wav")), "Made with Tandem. Who made each part: Your voice as recorded: Your recording, as you sang it.");
  assert.match(new TextDecoder().decode(files.get(MADE_FILE)), /^The music behind your voice: Separated from your recording by an AI model \(Demucs\)\.$/m);
});

test("#198 review round 8: a harmony sung on a line of unknown origin stays unknown when Tandem later writes the same line", async () => {
  const line = [{ m: 64, t: 0, d: 0.8 }, { m: 67, t: 1, d: 0.8 }];
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.8 }, { m: 64, t: 1, d: 0.8 }], harmony: [], drums: [], voice2: line.map(n => ({ ...n })),
    voice2_sung: null, placed: null, made: {} };
  const from = new Blob(["take"]), { els, $ } = controls();
  studio(["$('singvoice2').onclick"], {
    state, $, take: () => from, vocal: null, vocalNotes: null, projectEpoch: 0, lineTry: null, gview: undefined,
    harmonyTargets, keepSpans, harmonyFingerprint, HARMONY_LOWEST, HARMONY_HIGHEST, noteName: String,
    tuneBlob: async () => ({ samples: new Float32Array(2000).fill(0.1), rate: 1000, onDevice: true }),
    wavBlob: () => new Blob(["sung"]), generated: new Map(), followVoice: () => {}, renderSung: () => {} },
    "let singingHarmony=false;");
  await els.singvoice2.onclick();
  assert.ok(state.voice2_sung, "the harmony was sung");
  assert.deepEqual(state.voice2_sung.made, [UNKNOWN], "the line's makers, unknown, are kept with the recording");
  // Create harmony's Keep later writes the same pitches and times: the harmony voice is now Tandem's.
  const later = { ...state, voice2: line.map(n => ({ ...n })), made: { voice2: ["tandem"] } };
  assert.equal(harmonyFingerprint(later.voice2), state.voice2_sung.line);
  assert.match(madeText(later, { recordings: ["voice2_sung"], heard: true }), /The notes it follows: Of unknown origin/);
  assert.doesNotMatch(madeText(later, { recordings: ["voice2_sung"], heard: true }), /Sung harmony:.*Tandem's own generator/);
});

test("#198 review round 9: a tap that snaps the AI's only off-grid hit to a step keeps the AI's credit and adds the person", () => {
  const state = { bpm: 120, grid: { origin: 0 }, drums: [{ k: "kick", t: 0.15, v: 0.4 }], made: { drums: ["ai"] }, sections: [] };
  const { $ } = controls();
  $("stepscope").value = "bar";
  const tap = studio(["function tapStep("], { state, $, barGrid, barPattern, toggleStep, scopeBars, withPattern, tapFields,
    STEP_NAMES: { kick: "Kick" } }, "let stepBar=0;return tapStep;");
  tap("kick", 1);
  assert.deepEqual(state.drums, [{ k: "kick", t: 0.125, v: 0.4 }], "the hit snapped to step 2 with its level");
  assert.deepEqual(state.made.drums, ["ai", "person"]);
  tap("kick", 1);
  assert.deepEqual(state.drums, [], "a second tap clears the step");
  tap("kick", 0);
  assert.deepEqual(state.made.drums, ["person"], "a hit tapped into empty drums is the person's");
});

test("#198 review round 9: Add ending that replaces every chord is Tandem's, even when its chord starts a discarded note's pitch at its time", () => {
  const run = (harmony, drums = []) => {
    const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 2.5, d: 0.9 }], harmony, voice2: [], drums,
      sections: [], placed: null, made: { harmony: ["person"], ...(drums.length ? { drums: ["ai"] } : {}) } };
    const { els, $ } = controls();
    studio(["function sectionEdit(", "$('addending').onclick"], {
      state, $, addEnding, SECTION_PARTS, recordingLengths: () => ({}), presentParts: () => [], mixGains: () => ({}),
      rollKey: () => ({ tonic: 0, mode: "major" }) }, "let selSection,loopZone,loopOn;");
    els.addending.onclick();
    return state;
  };
  const coincident = run([{ m: 52, t: 2, d: 0.25, v: 0.4 }], [{ k: "kick", t: 2 }]);
  assert.ok(coincident.harmony.some(n => n.m === 52 && n.t === 2), "the tonic chord holds an E at 2 s, as the discarded note did");
  assert.deepEqual(coincident.made.harmony, ["tandem"], "nothing of the person's chords is left");
  assert.deepEqual(coincident.made.drums, ["tandem"], "nothing of the AI's beat is left, though the new kick is where its kick was");
  const shortened = run([{ m: 50, t: 0, d: 2.8 }]);
  assert.deepEqual(shortened.made.harmony, ["person", "tandem"], "a chord only shortened keeps its maker (round 8)");
});

test("#198 review round 9: a recording with no clips on the timeline is not in the mix, and Export WAV does not name it", async () => {
  const take = new Blob(["take"]), samples = Float32Array.from({ length: 4000 }, (_, i) => Math.sin(i / 10) * 0.3);
  const run = async placed => {
    const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [], voice2: [], drums: [], made: { notes: ["person"] },
      mix: { voice: { mute: false } }, layers: [], placed };
    const render = studio(["const fitted=", "async function renderParts(", "const madeOptions=", "async function renderAudio(", "const laid="], {
      state, bestTake: () => take, voiceSource: () => ({ voiceFrom: "vocal", separated: true }), loadWithin: async () => {},
      samples: null, sampleParts: () => [], EXPORT_WAIT_MS: 0, sampleNote: () => "", GEN_KEYS: [], generated: new Map(),
      layerAudio: () => ({}), mixGains, channel, scaled, dbToGain, withRoom: async x => x, vocalStem: async () => samples,
      arrangementSeconds, STEM_RATE, placeSamples, placeKey, isPlaced, renderPart: async (p, part, frames) => new Float32Array(frames).fill(0.1),
      levelExport, levelLine, encodeWav, madeComment }, "return async()=>({rendered:await renderParts(structuredClone(state)),audio:await renderAudio()});");
    const { rendered, audio } = await render();
    return { parts: Object.keys(rendered.parts).sort(), comment: wavComment(new Uint8Array(await audio.blob.arrayBuffer())) };
  };
  const heard = await run(null);
  assert.deepEqual(heard.parts, ["melody", "voice"]);
  assert.match(heard.comment, /Demucs/, "the separated voice in the mix is named");
  const away = await run({ voice: [] });
  assert.deepEqual(away.parts, ["melody"], "the voice plays nowhere: it is not a part of the mix");
  assert.equal(away.comment, "Made with Tandem. Who made each part: Melody: Made by you.");
});

test("#198 review round 9: Download tuned voice names Demucs only when the tuned voice was made from the separated vocal", async () => {
  const pcm = Float32Array.from({ length: 100 }, (_, i) => Math.sin(i) * 0.4);
  const older = new Blob([encodeWav(pcm, 8000)], { type: "audio/wav" });
  const said = separated => new Blob([encodeWav(pcm, 8000, { comment: recordingComment("tuned", { separated }) })], { type: "audio/wav" });
  // #198 review round 15: a tuned voice made before Tandem kept its source is read by the rule kept until then (made from
  // the separated vocal when one is there, not from the separated music alone); one that says what made it says that.
  for (const [tuned, vocal, music, demucs] of [[older, false, false, false], [older, true, false, true], [older, false, true, false],
    [said(true), false, false, true], [said(true), false, true, true], [said(false), true, false, false]]) {
    const { els, $ } = controls();
    let got = null;
    studio(["async function downloadMade(", "$('downloadtuned').onclick"], {
      $, tuned, vocal: vocal ? new Blob(["vocal"]) : null, accompaniment: music ? new Blob(["music"]) : null,
      downloadComment, withWavComment, wavComment, recordingMadeFrom,
      download: (blob, name) => { got = { blob, name }; }, fileFor: k => k + ".wav" });
    await els.downloadtuned.onclick();
    assert.equal(got?.name, "tuned.wav");
    const comment = wavComment(new Uint8Array(await got.blob.arrayBuffer()));
    if (demucs) assert.equal(comment, downloadComment("tuned", { separated: true }), "the tuned voice from the separated vocal names Demucs");
    else if (tuned === older) assert.equal(comment, null, "the person's own voice, tuned, carries no comment");
    else assert.doesNotMatch(comment, /Demucs/, "a tuned voice that says it was made from the full recording");
    if (tuned !== older) assert.deepEqual(new Uint8Array(await got.blob.arrayBuffer()), new Uint8Array(await tuned.arrayBuffer()),
      "a recording that says what made it is downloaded byte for byte as it is");
  }
});

test("#198 review round 9: MusicXML names only the parts in the score: drums are never written as notation", () => {
  const xml = musicXml({ bpm: 120, instrument: "piano", notes: [{ m: 60, t: 0, d: 0.5 }], drums: [{ k: "kick", t: 0 }],
    made: { notes: ["person"], drums: ["ai"] } });
  assert.doesNotMatch(xml, /made-drums/);
  assert.doesNotMatch(xml, /<miscellaneous>/, "a score the person made alone says nothing of who made it");
  const chords = musicXml({ bpm: 120, instrument: "piano", notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [{ m: 48, t: 0, d: 0.5 }],
    voice2: [], drums: [{ k: "kick", t: 0 }], made: { notes: ["person"], harmony: ["tandem"], voice2: ["ai"], drums: ["ai"] } });
  assert.deepEqual([...chords.matchAll(/name="(made-[a-z0-9]+)"/g)].map(m => m[1]), ["made-harmony"], "an empty harmony voice is not in the score either");
});

test("#198 review round 10: Make it a song's Keep makes a part whose own notes the ending and the cuts all took Tandem's alone", () => {
  // The verse's one chord and one kick play after it (2.5 s), in the ending's bar: the shape keeps neither.
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 1, d: 0.9 }], drums: [{ k: "kick", t: 2.5, v: 0.3 }],
    harmony: [{ m: 48, t: 2.5, d: 0.5 }], voice2: [], sections: [{ name: "Verse", from: 0, to: 2 }], placed: null,
    made: { harmony: ["person"], drums: ["ai"] } };
  const x = proposeShapes(state, { key: { tonic: 0, mode: "major" } }).find(s => s.id === "short");
  assert.deepEqual(x.replaced, ["harmony", "drums"]);
  assert.ok(x.project.harmony.every(n => Object.getOwnPropertySymbols(n).length === 0), "no mark is left on a note");
  const { $ } = controls();
  const keep = studio(["$('shapekeep').onclick"], { state, $, SECTION_PARTS, wroteNew, shapeReport: () => "" },
    "let selSection,loopZone,loopOn,shapeTry;return list=>{shapeTry={list,i:0};$('shapekeep').onclick()}");
  keep([x]);
  assert.ok(!state.harmony.some(n => n.t === 2.5) && !state.drums.some(h => h.t === 2.5), "the verse's own chord and kick are gone");
  assert.deepEqual(state.made.harmony, ["tandem"]);
  assert.deepEqual(state.made.drums, ["tandem"]);
  assert.deepEqual(state.made.notes, [UNKNOWN, "tandem"], "the copied melody still keeps its makers");
});

test("#198 review round 10: a shape that keeps one of the song's own chords keeps its makers with Tandem's", () => {
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.9 }, { m: 64, t: 1, d: 0.9 }], drums: [], harmony: [{ m: 48, t: 0, d: 1 }],
    voice2: [], sections: [{ name: "Verse", from: 0, to: 2 }], made: { harmony: ["person"] } };
  const x = proposeShapes(state, { key: { tonic: 0, mode: "major" } }).find(s => s.id === "short");
  assert.ok(x.wrote.includes("harmony") && !x.replaced.includes("harmony"), x.replaced.join());
  // Round 11: Keep it writes the kept chord's makers with Tandem's, not Tandem's alone.
  const { $ } = controls();
  const keep = studio(["$('shapekeep').onclick"], { state, $, SECTION_PARTS, wroteNew, shapeReport: () => "" },
    "let selSection,loopZone,loopOn,shapeTry;return list=>{shapeTry={list,i:0};$('shapekeep').onclick()}");
  keep([x]);
  assert.deepEqual(state.made.harmony, ["person", "tandem"]);
});

test("#198 review round 10: the band's own stem names the band's model in its comment", async () => {
  const band = { id: "b", style: "lo-fi band", follows: "melody", seconds: 1, muted: false, model: "musicgen-melody" };
  const p = { bpm: 120, notes: [{ m: 60, t: 0, d: 0.5 }], harmony: [], voice2: [], drums: [], band, made: { notes: ["person"] } };
  const samples = Float32Array.from({ length: 400 }, (_, i) => Math.sin(i) * 0.3);
  const zip = await unzipFiles(stemsZip({ parts: { melody: samples, band: samples }, rate: 8000, midi: midiFile(p),
    comment: names => madeComment(p, { recordings: names, heard: true }) }));
  const own = wavComment(zip.get("band.wav"));
  assert.match(own, /^Made with Tandem\. Who made each part: Band: Generated by an AI model \(MusicGen-Melody\)/);
  assert.doesNotMatch(own, /Melody: Made by you/, "the band's stem names the band alone");
  assert.match(wavComment(zip.get("mix.wav")), /MusicGen-Melody/);
});

test("#198 review round 10: a recording placed nowhere is in neither Hear how it grew nor Export stems", async () => {
  const wav = new Blob([encodeWav(new Float32Array(8), 8000)], { type: "audio/wav" });
  const samples = Float32Array.from({ length: 400 }, (_, i) => Math.sin(i) * 0.3);
  const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 2 }], harmony: [], voice2: [], drums: [], placed: { voice: [] },
    made: { notes: ["person"] } };
  const laid = (s, slot, p) => placeSamples(p.placed?.[placeKey(slot)] ?? null, s, STEM_RATE);
  const render = studio(["async function renderEvolution(", "async function madeFromVocal(", "function madeFromNow(", "const voiceSource="], {
    state, audio: wav, vocal: wav, wavComment, recordingMadeFrom, accompaniment: null, polished: null, tuned: null, laid, vocalStem: async () => samples, evolutionPlan, mixEvolution,
    contentSeconds, madeComment, STEM_RATE, EVO_MIXING: "",
    renderParts: async () => ({ parts: { melody: samples }, frames: samples.length, note: "" }) }, "return renderEvolution;");
  const evo = await render();
  assert.deepEqual(evo.plan.stages.map(x => x.key), ["melody"], "the takes play nowhere, so they are no stage");
  assert.doesNotMatch(evo.comment, /Demucs|recording/);
  const { els, $ } = controls();
  let zip = null;
  studio(["const madeOptions=", "$('exportstems').onclick"], {
    state, $, audio: wav, polished: null, tuned: null, vocal: wav, accompaniment: null, GEN_KEYS: [], generated: new Map(),
    exportMidi: p => midiFile(p), levelExport, levelLine, stemsZip, madeText, madeComment, isLayerKey, STEM_RATE,
    renderParts: async () => ({ parts: { melody: samples }, layers: [], frames: samples.length, note: "", voiceSrc: {} }),
    vocalStem: async () => samples, laid, fileFor: k => k, exportedGain: () => {}, download: blob => { zip = blob; } });
  await els.exportstems.onclick();
  assert.ok(zip, "the stems were written");
  const files = await unzipFiles(new Uint8Array(await zip.arrayBuffer()));
  assert.deepEqual([...files.keys()].filter(n => n.startsWith("vocal-")), [], "no silent take stem");
  assert.doesNotMatch(new TextDecoder().decode(files.get(MADE_FILE)), /Demucs/);
});

test("#198 review round 11: a layer whose clips were all removed is credited in no stem", async () => {
  const { isLayerKey: isLayer, layerIdOf, layerKey, layerStemFile } = await import("../layers.js");
  const run = async placed => {
    const state = { bpm: 120, notes: [{ m: 60, t: 0, d: 1 }], harmony: [], voice2: [], drums: [], made: { notes: ["person"] },
      layers: [{ id: "l1", name: "Unused Layer", seconds: 1 }], placed };
    const { els, $ } = controls();
    let zip = null;
    studio(["const fitted=", "async function renderParts(", "const madeOptions=", "const laid=", "$('exportstems').onclick"], {
      state, $, bestTake: () => null, voiceSource: () => ({}), loadWithin: async () => {}, samples: null, sampleParts: () => [],
      sampleNote: () => "", EXPORT_WAIT_MS: 0, GEN_KEYS: [], GEN_GAINS: {}, generated: new Map(),
      layerAudio: () => ({ "layer-l1": new Blob(["l1"]) }), mixGains, channel, scaled, dbToGain, layerIdOf, layerKey, layerStemFile,
      STEM_RATE, isPlaced, placeKey, placeSamples, withRoom: async x => x, vocalStem: async () => new Float32Array(STEM_RATE).fill(0.3),
      renderPart: async (p, part, frames) => new Float32Array(frames).fill(0.2), arrangementSeconds,
      exportMidi: p => midiFile(p), levelExport, levelLine, stemsZip, madeText, madeComment, isLayerKey: isLayer,
      audio: null, polished: null, tuned: null, vocal: null, accompaniment: null, fileFor: k => k, exportedGain: () => {},
      download: blob => { zip = blob; } });
    await els.exportstems.onclick();
    const files = await unzipFiles(new Uint8Array(await zip.arrayBuffer()));
    return { stem: wavComment(files.get("layer-2.wav")) ?? "", made: new TextDecoder().decode(files.get(MADE_FILE)) };
  };
  const kept = await run(null);
  assert.match(kept.stem, /Unused Layer: Your recording\./, "a layer that plays names itself");
  const removed = await run({ "layer-l1": [] });
  assert.doesNotMatch(removed.stem, /Unused Layer/, "a layer placed nowhere is silent, so its stem names nothing");
  assert.doesNotMatch(removed.made, /Unused Layer/);
});

// #198 review round 13: Draw a melody line that takes every note out is the person's alone, even when a drawn note
// starts where an old one did; a line that leaves one, cut shorter or not, keeps the melody's makers with the person's.
test("#198 review round 13: a drawn line that replaces every melody note makes the melody the person's", () => {
  const run = (notes, drawn) => {
    const state = { notes, made: { notes: ["ai"] } };
    const keep = studio(["function keepLine("], { state, sel: {} },
      "let keepSel,drawnLine;return r=>{drawnLine={done:true,result:r};keepLine()}");
    keep({ ...withLine(state.notes, drawn), drawn });
    return state;
  };
  assert.deepEqual(run([{ m: 60, t: 0, d: 0.25 }, { m: 62, t: 0.25, d: 0.25 }], [{ m: 60, t: 0, d: 0.5 }]).made.notes, ["person"]);
  // A note before the line is cut at its start and stays: the AI's note is still in the melody.
  assert.deepEqual(run([{ m: 60, t: 0, d: 0.5 }, { m: 62, t: 0.5, d: 0.25 }], [{ m: 64, t: 0.25, d: 0.5 }]).made.notes, ["ai", "person"]);
  // A note after the line stays as it was.
  assert.deepEqual(run([{ m: 60, t: 0, d: 0.25 }, { m: 62, t: 1, d: 0.25 }], [{ m: 60, t: 0, d: 0.5 }]).made.notes, ["ai", "person"]);
});

// #198 review round 13: a project reopened with its separated voice but without the separated music still has the voice
// its polished and tuned recordings were made from, so their downloads and the mix credit Demucs as before.
test("#198 review round 13: the separated voice is restored without the separated music, and the polished voice still credits Demucs", () => {
  const { els, $ } = controls();
  const got = { vocal: { v: 1 }, polished: { p: 1 } };
  const live = studio(["function restoreDerived(", "function showSeparation("], { $, files: got, renderSung: () => {} },
    "let vocal=null,accompaniment=null,polished=null,tuned=null,canSeparate=false,separating=null,audio={a:1},heardFeedback=null;"
    + "return ()=>{restoreDerived(files,'from the file');return {vocal,accompaniment,polished}}");
  const after = live();
  assert.equal(after.vocal, got.vocal);
  assert.equal(after.accompaniment, null);
  assert.equal(els.playvocal.disabled, false);
  assert.equal(els.usefull.disabled, false, "the full recording can be chosen again");
  assert.equal(els.playband.disabled, true);
  assert.equal(els.downloadband.disabled, true);
  assert.match(downloadComment("polished", { separated: !!after.vocal }), /Demucs/);
});

// #198 review round 14: notes written in an edit are the writer's even when they are note for note the ones they took
// the place of; a part marked "wrote" takes the writer, and an unmarked edit that leaves a part as it was changes nothing.
test("#198 review round 14: a part marked wrote takes its writer even when its notes are as they were", () => {
  const notes = [{ m: 60, t: 0.3, d: 0.3 }, { m: 62, t: 1.2, d: 0.3 }];
  const before = { notes, made: { notes: ["ai"] } }, after = { notes: notes.map(n => ({ ...n })) };
  assert.deepEqual(trackMade(before, after, { notes: ["person", "wrote"] }).notes, ["ai", "person"]);
  assert.deepEqual(trackMade(before, after).notes, ["ai"]);
});

// #198 review round 14: a drawn line laid over one of the AI's notes at the same pitch and time is the person's line,
// added to the melody's makers; the AI's other note keeps its credit.
test("#198 review round 14: a drawn note that matches the note it replaces is still the person's", () => {
  const notes = [{ m: 60, t: 0.3, d: 0.3 }, { m: 62, t: 1.2, d: 0.3 }], drawn = [{ ...notes[0] }];
  const state = { notes, made: { notes: ["ai"] } };
  const result = { ...withLine(notes, drawn), drawn };
  assert.deepEqual(result.notes, notes, "the drawn line leaves the melody note for note as it was");
  const keep = studio(["function keepLine("], { state, sel: {} },
    "let keepSel,drawnLine;return r=>{drawnLine={done:true,result:r};keepLine()}");
  keep(result);
  assert.deepEqual(state.made.notes, ["ai", "person"]);
});

// #198 review round 14: a project reopened with the separated music but without the separated voice keeps the music and
// shows its controls. Round 15: its polished voice credits Demucs only when the recording says it was made from the
// separated voice; an older one without that is read as made from the full recording, which take() gives without a vocal.
test("#198 review round 14: the separated music is restored without the separated voice; the polished voice says its own source", async () => {
  const pcm = new Float32Array(64).fill(0.2);
  for (const [polished, demucs] of [[new Blob([encodeWav(pcm, 8000)]), false],
    [new Blob([encodeWav(pcm, 8000, { comment: recordingComment("polished", { separated: true }) })]), true]]) {
    const { els, $ } = controls();
    const got = { accompaniment: { a: 1 }, polished };
    const live = studio(["function restoreDerived(", "function showSeparation(", "async function madeFromVocal("],
      { $, files: got, renderSung: () => {}, wavComment, recordingMadeFrom },
      "let vocal=null,accompaniment=null,polished=null,tuned=null,canSeparate=false,separating=null,audio={a:1},heardFeedback=null;"
      + "return async()=>{restoreDerived(files,'from the file');return {vocal,accompaniment,polished,separated:await madeFromVocal(polished,!!vocal)}}");
    const after = await live();
    assert.equal(after.vocal, null);
    assert.equal(after.accompaniment, got.accompaniment);
    assert.equal(els.separaterow.hidden, false, "the separation row shows on the web too");
    assert.equal(els.playband.disabled, false);
    assert.equal(els.downloadband.disabled, false);
    assert.equal(els.playvocal.disabled, true);
    assert.equal(els.usefull.disabled, false, "the full recording can be chosen again");
    assert.equal(els.separate.disabled, false, "the voice can be separated again");
    assert.match(els.separateinfo.textContent, /^Restored the separated music \(the separated voice was not there\) from the file\./);
    assert.equal(after.separated, demucs);
  }
});

// #198 review round 15: the polished and tuned voice say in their own WAV what they were made from, and every credit
// of them reads it from there, not from what else the studio holds when it exports.
test("#198 review round 15: a polished or tuned voice's own comment says whether Demucs separated it first", () => {
  for (const slot of ["polished", "tuned"]) {
    const split = recordingComment(slot, { separated: true }), whole = recordingComment(slot, { separated: false });
    assert.equal(split, downloadComment(slot, { separated: true }), "the same line its download carried before");
    assert.match(split, /Demucs/);
    assert.doesNotMatch(whole, /Demucs/);
    assert.equal(recordingMadeFrom(split), true);
    assert.equal(recordingMadeFrom(whole), false);
  }
  assert.equal(recordingComment("vocal"), null);
  assert.equal(recordingComment("original"), null);
  for (const other of [null, "", "Recorded live", downloadComment("accompaniment"), madeComment({ notes: [{ m: 60, t: 0, d: 1 }], made: { notes: ["person"] } })])
    assert.equal(recordingMadeFrom(other), null, `no source is read from ${JSON.stringify(other)}`);
});

test("#198 review round 15: made.txt credits each processed voice by its own source, whatever else is in the file", () => {
  const p = { bpm: 120, notes: [], drums: [] };
  const line = (opts, name) => madeEntries(p, opts).find(e => e.name === name)?.made;
  // A polished voice made from the separated vocal, saved without that vocal: still Demucs.
  assert.match(line({ recordings: ["original", "polished"], madeFrom: { polished: true } }, "Your voice, cleaned up"), /Demucs/);
  // Polish on a file with only the separated music works on the full recording: no Demucs.
  assert.doesNotMatch(line({ recordings: ["original", "accompaniment", "polished"], madeFrom: { polished: false } }, "Your voice, cleaned up"), /Demucs/);
  // Each recording keeps its own: a tuned voice made from the full recording beside a separated vocal.
  const both = { recordings: ["original", "vocal", "polished", "tuned"], madeFrom: { polished: true, tuned: false } };
  assert.match(line(both, "Your voice, cleaned up"), /Demucs/);
  assert.doesNotMatch(line(both, "Your voice, pitch-corrected"), /Demucs/);
  // With no record of it, the rule before: separated when the vocal is there.
  assert.match(line({ recordings: ["vocal", "tuned"] }, "Your voice, pitch-corrected"), /Demucs/);
  assert.doesNotMatch(line({ recordings: ["tuned"] }, "Your voice, pitch-corrected"), /Demucs/);
});

test("#198 review round 15: the DAWproject's made.txt and metadata credit the polished voice by its own source", async () => {
  const s = Float32Array.from({ length: 400 }, (_, i) => Math.sin(i) * 0.3);
  const p = { bpm: 120, notes: [], harmony: [], voice2: [], drums: [] };
  const read = async madeFrom => {
    const files = await unzipFiles(dawProject({ project: p, audio: { original: { samples: s }, polished: { samples: s } }, rate: 8000, madeFrom }));
    return { made: new TextDecoder().decode(files.get(MADE_FILE)), meta: new TextDecoder().decode(files.get("metadata.xml")) };
  };
  const split = await read({ polished: true });
  assert.match(split.made, /cleaned up: Your recording, separated from the music behind it by an AI model \(Demucs\)/);
  assert.match(split.meta, /Demucs/);
  const whole = await read({ polished: false });
  assert.doesNotMatch(whole.made, /Demucs/);
  assert.doesNotMatch(whole.meta, /Demucs/);
});

test("#198 review round 16: Play my voice on it sends only the voice of the project it was pressed in, and one job at a time", async () => {
  const controls = {}, $ = id => (controls[id] ??= { value: "sax", hidden: true });
  let resume, sent = [], reads = 0;
  const pending = new Promise(r => { resume = r });
  const page = studio(["$('gentimbre').onclick=async()=>{"], {
    $, projectEpoch: 1, tuned: "A", vocal: null, audio: null, gview: null, generated: new Map(),
    madeFromVocal: () => { reads++; return pending }, timbreJob: null, cancelTimbre: false, timbreConfirmed: new Set(),
    STALE_TIMBRE: "Stale", TIMBRE_INSTRUMENTS: { sax: "soprano sax" }, TIMBRE_LICENCE: "", an: x => x, take: () => null,
    decoded: x => x, monoWav: x => x, followVoice: () => {},
    async folderRequest(path, { body } = {}) {
      if (path === "/api/desktop/models") return { json: async () => ({ models: [{ id: "rave-sax", missing_packages: [], installed: true, size: 1 }] }) };
      if (path.startsWith("/api/desktop/timbre?")) sent.push(body);
      throw Error("Stop after the request");
    },
  }, "return {click:()=>$('gentimbre').onclick(),open(t){projectEpoch++;tuned=t},get job(){return timbreJob}}");
  const work = page.click();
  assert.equal(page.job, "starting", "the job is taken before the first wait");
  await page.click();
  assert.equal(reads, 1, "a second click while the first waits starts nothing");
  page.open("B");
  resume(true);
  await work;
  assert.deepEqual(sent, [], "project A's voice is never sent once project B is open");
  assert.match(controls.timbrestatus.textContent, /Stale/);
});

test("#198 review round 17: Cancel on Play my voice on it is honoured between steps, also when the job ends before its cancel", async () => {
  const run = async cancelAt => {
    const controls = {}, $ = id => (controls[id] ??= { value: "sax", hidden: true });
    let resume, resumeDecode, posts = 0, attached = 0, page;
    const pending = new Promise(r => { resume = r });
    page = studio(["$('gentimbre').onclick=async()=>{"], {
      $, projectEpoch: 1, tuned: "A", vocal: null, audio: null, gview: null, generated: new Map(),
      madeFromVocal: () => pending, timbreJob: null, cancelTimbre: false, timbreConfirmed: new Set(),
      STALE_TIMBRE: "Stale", TIMBRE_INSTRUMENTS: { sax: "soprano sax" }, TIMBRE_LICENCE: "", an: x => x, take: () => null,
      state: { bpm: 120, notes: [], harmony: [], voice2: [], drums: [], made: {} }, decoded: x => cancelAt === "decode" ? new Promise(r => { resumeDecode = () => r(x) }) : x, monoWav: x => x, followVoice: () => { attached++ }, crypto: { randomUUID: () => "id" },
      async folderRequest(path, { method } = {}) {
        if (method === "DELETE") return {};
        if (path === "/api/desktop/models") return { json: async () => ({ models: [{ id: "rave-sax", missing_packages: [], installed: true, size: 1 }] }) };
        if (path.startsWith("/api/desktop/timbre?")) { posts++; return { json: async () => ({ id: "fast" }) } }
        // The job is already done when it is first asked about: a Cancel pressed meanwhile came too late for the server.
        if (path === "/api/desktop/jobs/fast") { if (cancelAt === "job") await page.click(); return { json: async () => ({ state: "done", result: { seconds: 1 } }) } }
        if (path.endsWith("/timbre.wav")) return { arrayBuffer: async () => new ArrayBuffer(4) };
        throw Error(path);
      },
    }, "return {click:()=>$('gentimbre').onclick()}");
    const work = page.click();
    if (cancelAt === "read") await page.click();
    resume(false);
    if (cancelAt === "decode") {
      // #198 review round 19: Cancel while the voice is decoded, before anything is uploaded.
      while (!resumeDecode) await new Promise(r => setTimeout(r, 0));
      await page.click();
      resumeDecode();
    }
    await work;
    return { posts, attached, said: controls.timbrestatus.textContent };
  };
  assert.deepEqual(await run("read"), { posts: 0, attached: 0, said: "Cancelled." }, "Cancel while the voice's source is read sends nothing");
  assert.deepEqual(await run("decode"), { posts: 0, attached: 0, said: "Cancelled." }, "Cancel while the voice is decoded sends no audio");
  assert.deepEqual(await run("job"), { posts: 1, attached: 0, said: "Cancelled." }, "a job that ended before its cancel is not added");
  assert.deepEqual((await run(null)).attached, 1, "without Cancel the recording is added");
});
