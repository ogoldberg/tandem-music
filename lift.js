// CRAFT.2: a reading of the marked sections, in song order. Pure and DOM-free.
import { beatSeconds } from "./bars.js";
import { noteName } from "./contour.js";
import { layerKey } from "./layers.js";
import { mixGains } from "./mixer.js";
import { clipsOf } from "./placement.js";
import { cleanSections } from "./sections.js";

const EDGE = 1e-3; // sections.js EPS

const names = { melody: "melody", harmony: "chords", voice2: "harmony voice", drums: "drums",
  voice: "your voice", band: "band", timbre: "voice as an instrument", voice2_sung: "sung harmony" };

function interval(distance) {
  const steps = Math.round(distance);
  if (!steps) return "a little";
  const octaves = Math.floor(steps / 12);
  const rest = ["", "a half step", "a step", "a third", "a third", "a fourth", "half an octave",
    "a fifth", "a sixth", "a sixth", "a seventh", "a seventh"][steps % 12];
  if (!octaves) return rest;
  return (octaves === 1 ? "an octave" : octaves + " octaves") + (rest ? " and " + rest : "");
}

function compare(a, b, labels) {
  const shift = a.average == null || b.average == null ? 0 : b.average - a.average;
  const numbered = a.label !== a.name || b.label !== b.name;
  const start = shift
    ? `${numbered ? "" : "The "}${b.label} sits ${interval(Math.abs(shift))} ${shift > 0 ? "higher" : "lower"} than ${numbered ? "" : "the "}${a.label}`
    : `From ${a.label} to ${b.label},`;
  const changes = [];
  let lifts = shift > 0 || b.parts.length > a.parts.length;
  for (const [part, rate] of [["melody", "notesPerBeat"], ["drums", "hitsPerBeat"]]) {
    // Rounding both endpoints can move each section's length by up to 1 ms, and a rate
    // over a length L then by up to rate * 0.001 / L.
    const tolerance = 0.001 * (a[rate] / (a.to - a.from) + b[rate] / (b.to - b.from));
    const delta = b[rate] - a[rate];
    if (Math.abs(delta) <= tolerance) continue;
    if (delta > 0) lifts = true;
    if (a.parts.includes(part) && b.parts.includes(part)) {
      changes.push(`the ${part} get${part === "melody" ? "s" : ""} ${delta > 0 ? "busier" : "less busy"}`);
    }
  }
  for (const key of new Set([...a.parts, ...b.parts])) {
    const enters = !a.parts.includes(key);
    if (!enters && b.parts.includes(key)) continue;
    const plural = key === "drums" || key === "harmony";
    const subject = key.startsWith("layer-") ? `the recording “${labels[key]}”` : key === "voice" ? labels[key] : "the " + labels[key];
    changes.push(subject + (enters ? (plural ? " come in" : " comes in") : (plural ? " drop out" : " drops out")));
  }
  if (!shift && !changes.length) return { lifts, text: start + " nothing lifts." };
  const list = new Intl.ListFormat("en").format(changes);
  const text = shift ? [start, list].filter(Boolean).join(" and ") + "." : start + " " + list + ".";
  return { lifts, text: lifts ? text : text + " Nothing lifts here." };
}

function rateText(rate, noun) {
  const value = Number(rate.toFixed(2));
  return (rate && !value ? "under 0.01" : value) + " " + noun + (value === 1 ? "" : "s") + " a beat";
}

// lengths maps recording channels to source seconds. The studio supplies presentParts()
// so missing audio and a solo on a removed part behave just as they do in Play.
export function readLift(project, { lengths = {}, present } = {}) {
  const marked = cleanSections(project.sections);
  if (marked.length < 2) return { sections: [], changes: [], text: "Mark at least two sections first to hear where the song lifts." };
  const labels = { ...names };
  for (const layer of project.layers || []) labels[layerKey(layer.id)] = layer.name;
  const lines = { melody: project.notes || [], harmony: project.harmony || [], voice2: project.voice2 || [], drums: project.drums || [] };
  const available = present ?? [...Object.keys(lines).filter(k => lines[k].length), ...Object.keys(lengths)];
  const gains = mixGains(project, available);
  const heard = key => available.includes(key) && gains[key] > 0;
  const recordings = Object.keys(lengths).filter(heard).map(key => ({
    key, clips: clipsOf(project.placed, key, lengths[key]),
  }));
  const beat = beatSeconds(project.bpm);
  const counts = new Map();
  const sections = marked.map(section => {
    const { from, to, name } = section;
    counts.set(name, (counts.get(name) || 0) + 1);
    const repeated = marked.some(other => other !== section && other.name === name);
    const label = repeated ? name + " " + counts.get(name) : name;
    // An onset belongs to the section sections.js `sectionAt` puts it in: quantized times keep six
    // decimals while section bounds keep three, so the bounds get the same millisecond of slack.
    const starts = n => n.t >= from - EDGE && n.t < to - EDGE;
    const sounds = n => starts(n) || (n.t < from && n.t + n.d > from + 1e-9);
    const notes = heard("melody") ? lines.melody.filter(sounds) : [];
    const pitches = notes.map(n => n.m);
    const low = pitches.length ? Math.min(...pitches) : null;
    const high = pitches.length ? Math.max(...pitches) : null;
    const average = pitches.length ? pitches.reduce((sum, m) => sum + m, 0) / pitches.length : null;
    const beats = (to - from) / beat;
    const notesPerBeat = notes.filter(starts).length / beats;
    const hitsPerBeat = heard("drums") ? lines.drums.filter(starts).length / beats : 0;
    const parts = [];
    if (notes.length) parts.push("melody");
    for (const key of ["harmony", "voice2"]) {
      if (heard(key) && lines[key].some(sounds)) parts.push(key);
    }
    if (hitsPerBeat) parts.push("drums");
    for (const { key, clips } of recordings) {
      const overlaps = c => {
        const duration = Math.min(c.to, lengths[key]) - c.from;
        return duration > 0 && c.at < to && c.at + duration > from + 1e-9;
      };
      if (clips.some(overlaps)) parts.push(key);
    }
    const pitch = average == null ? "No melody" : `${noteName(low)} to ${noteName(high)}, average near ${noteName(Math.round(average))}`;
    const text = [label, pitch, rateText(notesPerBeat, "note"), rateText(hitsPerBeat, "hit"),
      parts.map(k => labels[k]).join(", ") || "No parts playing"].join(" · ");
    return { ...section, label, low, high, average, notesPerBeat, hitsPerBeat, parts, text };
  });
  const changes = sections.slice(1).map((s, i) => compare(sections[i], s, labels));
  return { sections, changes, text: changes.map(c => c.text).join(" ") };
}
