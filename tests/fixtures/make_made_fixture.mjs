// PROV.1: writes the made fixtures: a song built edit by edit as the studio records who made each part (made.js
// trackMade): the person's sung melody (the notation fixture's), chords from Create harmony, a starter beat, a melody
// note the chat's model added with add_note, one chord note the person then moved, and a generated band.
//   made-song.json          the project, with its `made`
//   made.txt                made.txt for it with the voice, the parts and the band
//   made.musicxml           Export MusicXML (tests/test_notation.py validates it against the schema)
//   made-dawproject.xml     DAWproject's project.xml (tests/test_dawproject.py validates it)
//   made-drums.txt          made.txt for a drum part with hits the person typed, then one the chat's add_hit wrote
// tests/made.test.mjs checks the modules still write these. Importing this file writes nothing.
// Run from the repository root: node tests/fixtures/make_made_fixture.mjs
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { trackMade, chatMarks, madeText } from "../../made.js";
import { generateHarmony } from "../../harmony.js";
import { grooveHits } from "../../beats.js";
import { applyActions } from "../../actions.js";
import { musicXml } from "../../notation.js";
import { projectXml } from "../../dawproject.js";

export const MADE_RECORDINGS = ["voice", "melody", "harmony", "drums", "band"];
export const MADE_AUDIO = { original: { seconds: 10.5 }, band: { seconds: 12, gain: 0.8, muted: false } };

// One edit as the studio's edit() makes it: `fn` changes a copy, then `made` follows from the change and the marks.
const step = (project, fn, marks = {}) => {
  const next = structuredClone(project);
  fn(next);
  next.made = trackMade(project, next, marks);
  return next;
};

export async function madeSong() {
  const { title, key, project: sung } = JSON.parse(await readFile(new URL("./notation-project.json", import.meta.url), "utf8"));
  let p = { bpm: sung.bpm, instrument: sung.instrument, melody_locked: false, notes: [], drums: [], harmony: [], harmony_instrument: "piano", made: {} };
  p = step(p, s => { s.notes = sung.notes; });
  p = step(p, s => { s.harmony = generateHarmony(s, { style: "chords", key }).notes; }, { harmony: "tandem" });
  p = step(p, s => { s.drums = grooveHits("straight", { bpm: s.bpm, bars: 4 }); }, { drums: "tandem" });
  const added = [{ type: "add_note", pitch: 77, start: 9.5, duration: 0.5 }];
  p = step(p, s => { if (applyActions(s, added, { key }) !== 1) throw Error("add_note did not run"); }, chatMarks(added));
  p = step(p, s => { s.harmony = s.harmony.map((n, i) => (i === 0 ? { ...n, m: n.m + 12 } : n)); });
  p.band = { id: "band-fixture", style: "warm folk", follows: "melody", seconds: 12 };
  return { title, key, project: p };
}

// A drum part the person typed in hit by hit, then the chat's model added one hit to with add_hit: the person's, then
// the AI's.
export function madeDrums() {
  let p = { bpm: 100, instrument: "piano", melody_locked: true, notes: [], drums: [], made: {} };
  p = step(p, s => { s.drums = [{ k: "kick", t: 0 }, { k: "snare", t: 0.6 }]; });
  p = step(p, s => { s.drums = [...s.drums, { k: "kick", t: 1.2 }]; });
  const added = [{ type: "add_hit", drum: "hat", start: 0.3 }];
  p = step(p, s => { if (applyActions(s, added) !== 1) throw Error("add_hit did not run"); }, chatMarks(added));
  return p;
}

export async function madeOutputs() {
  const { title, key, project } = await madeSong();
  return {
    "made-song.json": JSON.stringify(project, null, 1) + "\n",
    "made.txt": madeText(project, { recordings: MADE_RECORDINGS }),
    "made.musicxml": musicXml(project, { key, title }),
    "made-dawproject.xml": projectXml(project, { audio: MADE_AUDIO, rate: 44100 }),
    "made-drums.txt": madeText(madeDrums(), { recordings: ["drums"] }),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  for (const [name, text] of Object.entries(await madeOutputs())) await writeFile(new URL("./" + name, import.meta.url), text);
}
