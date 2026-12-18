// One file for a song idea or project (MOB.3): a zip holding the project folder that the Mac app keeps
// on disk (DESK.3), so a file shared from the phone opens in the studio, and the same folder unzipped
// (or zipped again by Finder) opens too.
//
//   tandem.json   {"format":"tandem-bundle","version":1,"name","savedAt","conversation"?}   (optional when reading; "conversation": true when conversation.json is the song's, #214 review round 9)
//   project.json  the portable project, exactly what Save project writes; never any audio
//   original.wav  the recording; polished.wav and tuned.wav when the studio made them; vocal.wav and
//                 accompaniment.wav when it was separated (SEP.1); band.wav when a band was generated (GEN.2);
//                 timbre.wav when the voice was played as an instrument (TIMBRE.1); harmony-voice-sung.wav when
//                 the take was sung back on the harmony voice (HARM.3); layer-<id>.wav for each recorded layer the
//                 project lists (TRACK.1, layers.js); take-<id>.wav for each take it keeps (TAKE.1, takes.js)
//   made.txt      who made each part (PROV.1, made.js madeText), when the writer gives it; never read back: the
//                 project's own `made` field is the record
//   conversation.json  the song's chat turns and session notes (JAM.1, conversation.js), when it has any
//
// Written uncompressed (WAV hardly compresses, and every zip tool reads stored entries); read stored or
// deflated, at the top or inside one folder, ignoring Finder's __MACOSX entries. DOM-free so Node tests
// import it directly; WAV decoding of other formats is passed in.

import { AUDIO_SLOTS, monoSamples } from "./recordings.js";
import { LAYER_FILE, isLayerKey, layerFile, layerIdOf, layerKey } from "./layers.js";
import { TAKE_FILE, isExtraKey, takeFile, takeIdOf, takeKey } from "./takes.js";
import { cleanBeat, grooveHits, barsToCover } from "./beats.js";
import { MADE_FILE } from "./made.js";
import { CONVERSATION_FILE, MAX_CONVERSATION_BYTES, conversationJson, readConversation } from "./conversation.js";

export const BUNDLE_EXT = ".tandem.zip";
export const BUNDLE_TYPE = "application/zip";
export const BUNDLE_FILES = { meta: "tandem.json", project: "project.json", original: "original.wav", polished: "polished.wav", tuned: "tuned.wav",
  vocal: "vocal.wav", accompaniment: "accompaniment.wav", band: "band.wav",
  timbre: "timbre.wav", voice2_sung: "harmony-voice-sung.wav" };
// Larger than any recording the studio handles (90 s hosted, minutes in the Mac app) with room to spare.
export const MAX_BUNDLE_BYTES = 512 * 1024 * 1024;
const MAX_NAME = 60;

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 255] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const notTandem = () => Error("This is not a Tandem file (a .tandem.zip shared from Tandem).");
const encoder = new TextEncoder();

function dosTime(date) {
  const year = Math.min(Math.max(date.getFullYear(), 1980), 2107);
  return {
    time: (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    date: ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
  };
}

// A zip of stored (uncompressed) entries with UTF-8 names.
export function zipFiles(files, { date = new Date() } = {}) {
  const { time, date: day } = dosTime(date);
  const entries = files.map(f => ({ name: encoder.encode(f.name), data: f.data, crc: crc32(f.data) }));
  const localSize = entries.reduce((n, e) => n + 30 + e.name.length + e.data.length, 0);
  const centralSize = entries.reduce((n, e) => n + 46 + e.name.length, 0);
  if (localSize + centralSize + 22 > 0xffffffff || entries.length > 0xffff) throw Error("Too much to put in one file.");
  const out = new Uint8Array(localSize + centralSize + 22), v = new DataView(out.buffer);
  let at = 0;
  const offsets = [];
  for (const e of entries) {
    offsets.push(at);
    v.setUint32(at, 0x04034b50, true); v.setUint16(at + 4, 20, true); v.setUint16(at + 6, 0x0800, true);
    v.setUint16(at + 8, 0, true); v.setUint16(at + 10, time, true); v.setUint16(at + 12, day, true);
    v.setUint32(at + 14, e.crc, true); v.setUint32(at + 18, e.data.length, true); v.setUint32(at + 22, e.data.length, true);
    v.setUint16(at + 26, e.name.length, true); v.setUint16(at + 28, 0, true);
    out.set(e.name, at + 30); out.set(e.data, at + 30 + e.name.length);
    at += 30 + e.name.length + e.data.length;
  }
  entries.forEach((e, i) => {
    v.setUint32(at, 0x02014b50, true); v.setUint16(at + 4, 20, true); v.setUint16(at + 6, 20, true);
    v.setUint16(at + 8, 0x0800, true); v.setUint16(at + 10, 0, true); v.setUint16(at + 12, time, true); v.setUint16(at + 14, day, true);
    v.setUint32(at + 16, e.crc, true); v.setUint32(at + 20, e.data.length, true); v.setUint32(at + 24, e.data.length, true);
    v.setUint16(at + 28, e.name.length, true); // extra, comment, disk, internal and external attributes stay 0
    v.setUint32(at + 42, offsets[i], true);
    out.set(e.name, at + 46);
    at += 46 + e.name.length;
  });
  v.setUint32(at, 0x06054b50, true); v.setUint16(at + 8, entries.length, true); v.setUint16(at + 10, entries.length, true);
  v.setUint32(at + 12, centralSize, true); v.setUint32(at + 16, localSize, true);
  return out;
}

// Inflate raw deflate data, stopping as soon as it grows past `limit` bytes.
export async function inflateWithin(data, limit) {
  if (typeof DecompressionStream !== "function") throw Error("This browser cannot open compressed zip files; share the file from Tandem instead.");
  const reader = new Blob([data]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel().catch(() => {}); throw Error("The file is damaged."); }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

// Every file in a zip, by name (folders left out). Refuses encrypted, damaged and oversized entries.
export async function unzipFiles(bytes, { maxBytes = MAX_BUNDLE_BYTES } = {}) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (v.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw notTandem();
  const count = v.getUint16(end + 10, true), cdOffset = v.getUint32(end + 16, true);
  const decoder = new TextDecoder();
  const files = new Map();
  let at = cdOffset, total = 0;
  for (let i = 0; i < count; i++) {
    if (at + 46 > bytes.length || v.getUint32(at, true) !== 0x02014b50) throw notTandem();
    const flags = v.getUint16(at + 8, true), method = v.getUint16(at + 10, true), crc = v.getUint32(at + 16, true);
    const packed = v.getUint32(at + 20, true), size = v.getUint32(at + 24, true);
    const nameLen = v.getUint16(at + 28, true), extraLen = v.getUint16(at + 30, true), commentLen = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    at += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith("/")) continue;
    if (flags & 1) throw Error("The file is encrypted.");
    if (size === 0xffffffff || packed === 0xffffffff || size > maxBytes || (total += size) > maxBytes) throw Error("The file is too large to open.");
    if (local + 30 > bytes.length || v.getUint32(local, true) !== 0x04034b50) throw notTandem();
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    if (start + packed > bytes.length) throw Error("The file is damaged.");
    const raw = bytes.subarray(start, start + packed);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8) data = await inflateWithin(raw, size);
    else throw Error("The file uses a zip compression Tandem cannot read.");
    if (data.length !== size || crc32(data) !== crc) throw Error("The file is damaged.");
    files.set(name, data);
  }
  return files;
}

// 16-bit PCM mono WAV. PROV.1: `comment`, when given, is written after the samples as a LIST/INFO ICMT chunk (made.js
// madeComment), which players and DAWs show as the file's comment; without one the bytes are as before. ICMT text ends
// at its first NUL, so a NUL inside the comment (a band style holding one, say) is left out: the credits after it stay.
export function encodeWav(samples, sampleRate, { comment = null } = {}) {
  const clean = comment ? String(comment).replace(/\0/g, "") : "";
  const text = clean ? new TextEncoder().encode(clean) : null;
  const icmt = text ? text.length + 1 : 0, info = text ? 4 + 8 + icmt + (icmt & 1) : 0, list = text ? 8 + info : 0;
  const pcm = 44 + samples.length * 2, pad = pcm & 1 && text ? 1 : 0;
  const out = new Uint8Array(pcm + pad + list), v = new DataView(out.buffer);
  const tag = (o, s) => { for (let i = 0; i < s.length; i++) out[o + i] = s.charCodeAt(i); };
  tag(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2 + pad + list, true); tag(8, "WAVE"); tag(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true);
  tag(36, "data"); v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), true);
  if (text) {
    const at = pcm + pad;
    tag(at, "LIST"); v.setUint32(at + 4, info, true); tag(at + 8, "INFO");
    tag(at + 12, "ICMT"); v.setUint32(at + 16, icmt, true); out.set(text, at + 20);
  }
  return out;
}

// PROV.1: a WAV made elsewhere (a Demucs stem, a polished or tuned voice) with `comment` added as a LIST/INFO ICMT
// chunk after its own chunks; the audio is not decoded or written again. Bytes that are not a WAV, or no comment,
// come back as they were. #198 review round 31: the file is rebuilt chunk by chunk, so the comment always starts at a
// chunk boundary a RIFF reader reaches: an ICMT the file already has is taken out of its INFO list (its text kept
// after the credit), so the credit is the first comment; a chunk after the samples that runs past the end of the file
// (optional metadata, unreadable as it is) is dropped; a data chunk that declares more than the file holds keeps the
// samples there are. A file whose chunks cannot be walked to its samples comes back as it was.
export function withWavComment(bytes, comment) {
  comment = comment ? String(comment).replace(/\0/g, "") : "";
  if (!comment || !isWav(bytes)) return bytes;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), str = (o, n) => String.fromCharCode(...bytes.subarray(o, o + n));
  const enc = new TextEncoder(), chunk = (id, data) => {
    const out = new Uint8Array(8 + data.length + (data.length & 1));
    for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
    new DataView(out.buffer).setUint32(4, data.length, true); out.set(data, 8);
    return out;
  };
  const parts = [], earlier = [];
  let samples = false;
  for (let o = 12; o + 8 <= bytes.length;) {
    const id = str(o, 4), size = v.getUint32(o + 4, true), end = o + 8 + size;
    if (end > bytes.length) {
      if (id === "data") { parts.push(chunk("data", bytes.subarray(o + 8))); samples = true; }
      break;
    }
    if (id === "data") samples = true;
    const data = bytes.subarray(o + 8, end);
    if (id === "LIST" && size >= 4 && str(o + 8, 4) === "INFO") {
      const subs = [];
      let ok = true;
      for (let p = o + 12; p + 8 <= end;) {
        const sub = str(p, 4), n = v.getUint32(p + 4, true);
        if (p + 8 + n > end) { ok = false; break; }
        if (sub === "ICMT") {
          // #198 review round 32: the old comment's bytes are kept as they are (its encoding is not known); they are
          // decoded only to tell whether the credit already says it.
          let raw = bytes.subarray(p + 8, p + 8 + n), len = raw.length;
          while (len && raw[len - 1] === 0) len--;
          raw = raw.subarray(0, len);
          earlier.push({ raw, text: new TextDecoder().decode(raw) });
        }
        else subs.push(chunk(sub, bytes.subarray(p + 8, p + 8 + n)));
        p += 8 + n + (n & 1);
      }
      if (ok && subs.length) parts.push(chunk("LIST", concat([enc.encode("INFO"), ...subs])));
    } else parts.push(chunk(id, data));
    o = end + (size & 1);
  }
  if (!samples) return bytes;
  const kept = earlier.filter(({ raw, text }) => raw.length && text !== comment && !comment.includes(text));
  const gap = enc.encode("\n\n");
  const text = concat([enc.encode(comment), ...kept.flatMap(({ raw }) => [gap, raw]), Uint8Array.of(0)]);
  parts.push(chunk("LIST", concat([enc.encode("INFO"), chunk("ICMT", text)])));
  const out = concat([bytes.subarray(0, 12), ...parts]);
  new DataView(out.buffer).setUint32(4, out.length - 8, true);
  return out;
}

function concat(list) {
  const out = new Uint8Array(list.reduce((n, b) => n + b.length, 0));
  let at = 0;
  for (const b of list) { out.set(b, at); at += b.length; }
  return out;
}

// PROV.1: the ICMT comment of a WAV encodeWav wrote with one, else null. #198 review round 29: every chunk and
// subchunk is read only inside the bytes that hold it, so a truncated or overlong LIST (optional metadata a playable
// WAV may carry) is no comment, never an error.
export function wavComment(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), str = (o, n) => String.fromCharCode(...bytes.subarray(o, o + n));
  for (let o = 12; o + 8 <= bytes.length;) {
    const id = str(o, 4), size = v.getUint32(o + 4, true), end = o + 8 + size;
    if (end > bytes.length) return null;
    if (id === "LIST" && size >= 4 && str(o + 8, 4) === "INFO") {
      for (let p = o + 12; p + 8 <= end;) {
        const sub = str(p, 4), n = v.getUint32(p + 4, true);
        if (p + 8 + n > end) return null;
        if (sub === "ICMT") return new TextDecoder().decode(bytes.subarray(p + 8, p + 8 + n)).replace(/\0+$/, "");
        p += 8 + n + (n & 1);
      }
    }
    o = end + (size & 1);
  }
  return null;
}

export function isWav(bytes) {
  const tag = (o, s) => [...s].every((c, i) => bytes[o + i] === c.charCodeAt(0));
  return bytes.length >= 12 && tag(0, "RIFF") && tag(8, "WAVE");
}

// A recording as WAV bytes: WAV is kept as it is; anything else (the phone's WebM or MP4 take) is decoded
// with `decode(arrayBuffer) -> AudioBuffer` and mixed down to mono.
export async function toWav(blob, decode) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (isWav(bytes)) return bytes;
  const buffer = await decode(bytes.buffer.slice(0));
  return encodeWav(monoSamples(buffer), buffer.sampleRate);
}

// The project a captured idea starts as in the studio. An idea recorded over a starter beat (REC.3) starts at the beat's
// tempo with the beat as its drums, from zero, for the whole bars covering the take: the beat it was sung over.
export function ideaProject(idea = null) {
  const p = { format: "tandem-project", version: 1, bpm: 100, instrument: "piano", melody_locked: true, notes: [], drums: [], harmony: [], harmony_instrument: "piano" };
  const beat = cleanBeat(idea?.beat);
  if (beat) {
    p.bpm = beat.bpm;
    p.drums = grooveHits(beat.id, { bpm: beat.bpm, bars: barsToCover(idea.duration, beat.bpm, 1) });
    p.made = { drums: ["tandem"] }; // PROV.1: the starter beat is Tandem's
  }
  return p;
}

const isProject = p => !!p && typeof p === "object" && !Array.isArray(p) && Array.isArray(p.notes) && Array.isArray(p.drums)
  && (p.format === undefined || p.format === "tandem-project");

// JAM.1: `conversation` (conversation.js), when it holds turns or notes, is written as conversation.json, and #214 review
// round 9: tandem.json then says so (`"conversation": true`), as the Mac app's project folder does.
export function writeBundle({ name = "", savedAt = null, project, recordings = {}, made = null, conversation = null }, options) {
  if (!isProject(project)) throw Error("Not a Tandem project: it needs notes and drums.");
  const talk = conversationJson(conversation);
  const meta = { format: "tandem-bundle", version: 1, name: String(name).trim().slice(0, MAX_NAME), savedAt: Number.isFinite(savedAt) ? savedAt : null, ...(talk != null ? { conversation: true } : {}) };
  const files = [
    { name: BUNDLE_FILES.meta, data: encoder.encode(JSON.stringify(meta, null, 2)) },
    { name: BUNDLE_FILES.project, data: encoder.encode(JSON.stringify({ format: "tandem-project", version: 1, ...project }, null, 2)) },
  ];
  if (made != null) files.push({ name: MADE_FILE, data: encoder.encode(made) });
  if (talk != null) files.push({ name: CONVERSATION_FILE, data: encoder.encode(talk) });
  for (const slot of [...AUDIO_SLOTS, ...Object.keys(recordings).filter(isExtraKey)]) {
    if (!recordings[slot]) continue;
    if (!isWav(recordings[slot])) throw Error(`The ${slot} recording must be WAV.`);
    files.push({ name: isLayerKey(slot) ? layerFile(layerIdOf(slot)) : takeIdOf(slot) ? takeFile(takeIdOf(slot)) : BUNDLE_FILES[slot], data: recordings[slot] });
  }
  return zipFiles(files, options);
}

export const isBundle = bytes => bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 3 && bytes[3] === 4;

function parse(bytes, file) {
  try { return JSON.parse(new TextDecoder().decode(bytes)); } catch (err) { throw Error(`${file} could not be read: ${err.message}`); }
}

// {name, savedAt, project, conversation, recordings: {original?, polished?, tuned?, vocal?, accompaniment?, band?, timbre?, voice2_sung?, "layer-<id>"?, "take-<id>"?}} with each recording as WAV bytes.
export async function readBundle(bytes, options) {
  const all = await unzipFiles(bytes, options);
  const files = new Map([...all].filter(([n]) => !n.startsWith("__MACOSX/") && !n.split("/").pop().startsWith("._")));
  const projects = [...files.keys()].filter(n => n.split("/").pop() === BUNDLE_FILES.project);
  if (projects.length > 1) throw Error("The file holds more than one project.");
  if (!projects.length) throw Error("The file has no project.json, so it is not a Tandem project.");
  const folder = projects[0].slice(0, -BUNDLE_FILES.project.length);
  const project = parse(files.get(projects[0]), BUNDLE_FILES.project);
  if (!isProject(project)) throw Error("project.json is not a Tandem project.");
  let name = "", savedAt = null, meta = null;
  if (files.has(folder + BUNDLE_FILES.meta)) {
    meta = parse(files.get(folder + BUNDLE_FILES.meta), BUNDLE_FILES.meta);
    if (meta && typeof meta === "object") {
      if (typeof meta.name === "string") name = meta.name.trim().slice(0, MAX_NAME);
      if (Number.isFinite(meta.savedAt)) savedAt = meta.savedAt;
    }
  }
  const recordings = {};
  for (const slot of AUDIO_SLOTS) {
    const data = files.get(folder + BUNDLE_FILES[slot]);
    if (!data) continue;
    if (!isWav(data)) throw Error(`${BUNDLE_FILES[slot]} is not a WAV recording.`);
    recordings[slot] = data;
  }
  // #55: the polished and tuned recordings are made from the original; without it the studio could not use them.
  for (const slot of ["polished", "tuned"]) {
    if (recordings[slot] && !recordings.original) throw Error(`The file has ${BUNDLE_FILES[slot]} without ${BUNDLE_FILES.original}, the recording it was made from, so it cannot be opened.`);
  }
  // TRACK.1: each layer's recording, by the layer's id; TAKE.1: each kept take's, by the take's id.
  for (const [file, data] of files) {
    if (!file.startsWith(folder)) continue;
    const name = file.slice(folder.length), layer = LAYER_FILE.exec(name), take = TAKE_FILE.exec(name);
    if (!layer && !take) continue;
    if (!isWav(data)) throw Error(`${name} is not a WAV recording.`);
    recordings[layer ? layerKey(layer[1]) : takeKey(take[1])] = data;
  }
  // JAM.1: the song's conversation, or null when the file has none (#214 review round 8: or one not naming its format).
  // #214 review round 9: only while tandem.json says the save wrote one (writeBundle and the Mac app's folder both say
  // so), as the folder reader holds (projects.py _saved_conversation): a project folder saved without a conversation,
  // zipped with the last song's conversation.json still beside it, opens without it.
  // #214 review round 14: and only the one tandem.json binds to this project.json (boundConversation), so the Mac app's
  // project folder zipped mid-save opens as its project with that project's conversation, or with none.
  let conversation = null;
  const talk = meta?.conversation === true || meta?.conversation_pending ? files.get(folder + CONVERSATION_FILE) : null;
  if (talk) {
    if (talk.length > MAX_CONVERSATION_BYTES) throw Error(`${CONVERSATION_FILE} is too large.`);
    conversation = readConversation(new TextDecoder().decode(talk));
    if (conversation && !await boundConversation(meta, files.get(projects[0]), talk)) conversation = null;
  }
  return { name, savedAt, project, conversation, recordings };
}

const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("");

// #214 review round 14: whether tandem.json binds conversation.json's bytes `talk` to the project.json bytes `project`,
// the rule of the Mac app's folder reader (projects.py _bound_conversation) with no copies moved aside: "conversation":
// true without "conversation_project" (writeBundle) is unbound; else the committed binding for this project (by the
// conversation's SHA-256, none when it has none), then the pending one ("conversation_pending"). Round 15: the pending
// one also with no committed binding (a first save into a folder), and never when the committed binding is for this
// project: its conversation was moved aside, not zipped, so the file cannot say which pair was committed.
async function boundConversation(meta, project, talk) {
  if (typeof meta?.conversation_project !== "string" && meta?.conversation === true) return true;
  const [mine, sha] = await Promise.all([sha256(project), sha256(talk)]);
  if (meta.conversation_project === mine) return meta.conversation === true && meta.conversation_sha === sha;
  const pending = meta.conversation_pending;
  return !!pending && typeof pending === "object" && pending.project === mine && typeof pending.sha === "string" && pending.sha === sha;
}

// A name with the characters some file systems refuse replaced, at most 60 characters ("" when nothing is left).
const safeName = name => String(name ?? "").replace(/[\/\\:*?"<>|\x00-\x1f]+/g, "-").replace(/-+/g, "-").replace(/^[\s.-]+|[\s.-]+$/g, "").slice(0, MAX_NAME).trim();

// "<name>.tandem.zip" for an idea shared from the capture page.
export function bundleFileName(name) {
  return (safeName(name) || "Tandem idea") + BUNDLE_EXT;
}

// SHARE.1: what each of the studio's exports adds to the song's name.
export const SONG_FILES = Object.freeze({
  mix: ".wav", evolution: " - how it grew.wav", stems: " - stems.zip", midi: ".mid", musicxml: ".musicxml",
  dawproject: ".dawproject", project: ".json", bundle: BUNDLE_EXT, voice: " - my voice.wav",
  tuned: " - tuned voice.wav", polished: " - polished voice.wav", music: " - music.wav",
});

// The file name of one of the song's exports: the song's name (or "Tandem song") and the kind's ending.
export function songFileName(name, kind) {
  if (!Object.hasOwn(SONG_FILES, kind)) throw Error(`Unknown export: ${kind}`);
  return (safeName(name) || "Tandem song") + SONG_FILES[kind];
}
