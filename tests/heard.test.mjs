import test from "node:test";
import assert from "node:assert/strict";
import { heardMarks, heardSegments, placeHeardLine } from "../heard.js";
import { frameTime, sungNotes } from "../contour.js";

const note = (m, t = 0, d = 0.6) => ({ m, t, d });
function line(end, pitch) {
  const t = Array.from({ length: Math.round(end / 0.01) }, (_, i) => i * 0.01);
  return { t, m: t.map(pitch) };
}

test("reports a sustained sharp pitch after the approach to it", () => {
  const [mark] = heardMarks([note(60)], line(0.6, t => t < 0.3 ? 57 + 3.62 * t / 0.3 : 60.62));
  assert.deepEqual(mark, {
    kind: "sharp", from: 0, to: 0.6, note: 0, cents: 62,
    words: "You held this a little sharp (+62 cents); it was written as C4.",
  });
});

test("a sharp hold can have vibrato", () => {
  const pitch = line(1, t => 60.72 + 0.4 * Math.sin(2 * Math.PI * 5 * t));
  const [mark] = heardMarks([note(60, 0, 1)], pitch);
  assert.equal(mark.kind, "sharp");
  assert.ok(Math.abs(mark.cents - 72) < 10);
});

test("reports a sustained sharp pitch after an in-tune start", () => {
  const marks = heardMarks([note(60, 0, 1)], line(1, t => t < 0.6 ? 60 : 60.62));
  assert.deepEqual(marks.map(({ kind, cents }) => [kind, cents]), [["sharp", 62]]);
});

function returningExcursion(semitones) {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => 60 + semitones * Math.max(0, Math.min(1, (v - 0.45) / 0.10, (1.00 - v) / 0.10))) };
  const notes = sungNotes(pitch, () => 1);
  assert.deepEqual(notes.map(n => n.m), [60]);
  return heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]);
}

test("reports a settled excursion that returns to the written pitch", () => {
  assert.deepEqual(returningExcursion(0.62), [["sharp", 62]]);
  assert.deepEqual(returningExcursion(-0.62), [["flat", -62]]);
});

test("a settled returning excursion below the pitch threshold matches", () => {
  assert.deepEqual(returningExcursion(0.49), []);
});

function marksAfterDropout(resumedPitch, frames = 129) {
  const t = Array.from({ length: frames }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => v < 0.35 ? 60 : v < 0.41 ? NaN : resumedPitch(v)) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  return heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]);
}

test("reports a sharp hold after a dropout whether it returns to C4 or lasts to the end", () => {
  assert.deepEqual({
    returns: marksAfterDropout(t => t < 0.73 ? 60.62 : 60),
    endsSharp: marksAfterDropout(() => 60.62, 63),
  }, {
    returns: [["sharp", 62]],
    endsSharp: [["sharp", 62]],
  });
});

test("requires a settled pitch within the voiced run after a dropout", () => {
  assert.deepEqual({
    inTune: marksAfterDropout(() => 60),
    vibrato: marksAfterDropout(t => 60 + 0.55 * Math.sin(2 * Math.PI * 6 * (t - 0.41))),
    // At the model rate, the resumed run starts at frame 36. Nine frames meet 100 ms.
    eightFrames: marksAfterDropout(t => t < frameTime(44) ? 60.62 : 60),
    nineFrames: marksAfterDropout(t => t < frameTime(45) ? 60.62 : 60),
    // Another dropout isolates the middle run, which holds a sharp pitch with vibrato.
    middleRun: marksAfterDropout(t => {
      if (t < 0.73) return 60.62 + 0.33 * Math.cos(2 * Math.PI * 6 * (t - 0.41));
      return t < 0.79 ? NaN : 60;
    }),
  }, {
    inTune: [],
    vibrato: [],
    eightFrames: [],
    nineFrames: [["sharp", 62]],
    middleRun: [["sharp", 61]],
  });
});

test("reports the largest settled excursion even if there is another sharp hold at the end", () => {
  const pitch = line(1.5, t => {
    if (t >= 0.3 && t < 0.65) return 59.22;
    return t >= 1.15 ? 60.62 : 60;
  });
  assert.deepEqual(heardMarks([note(60, 0, 1.5)], pitch).map(({ kind, cents }) => [kind, cents]), [["flat", -78]]);
});

test("reports a sustained flat pitch after an in-tune start", () => {
  const marks = heardMarks([note(60, 0, 1.5)], line(1.5, t => t < 0.7 ? 60 : 59.30));
  assert.deepEqual(marks.map(({ kind, cents }) => [kind, cents]), [["flat", -70]]);
});

test("reports a settled sharp ending shorter than half the note's last third", () => {
  const marks = heardMarks([note(60, 0, 1.5)], line(1.5, t => t < 1.32 ? 60 : 60.62));
  assert.deepEqual(marks.map(({ kind, cents }) => [kind, cents]), [["sharp", 62]]);
});

test("reports a settled sharp ending on the note sungNotes writes from the line", () => {
  const t = Array.from({ length: Math.floor(1.5 / frameTime(1)) }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => v < 1.32 ? 60 : 60.62) };
  const notes = sungNotes(pitch, () => 1);
  assert.equal(notes.length, 1);
  assert.deepEqual(heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]), [["sharp", 62]]);
});

test("reports a settled sharp ending of 100 to 125 ms at the model's frame rate", () => {
  const t = Array.from({ length: Math.floor(1.5 / frameTime(1)) }, (_, i) => frameTime(i));
  for (const ending of [0.10, 0.116, 0.125]) {
    // The ending is whole frames voiced for at least that long: 9, 10 and 11 frames.
    const from = t[t.length - Math.ceil(ending / frameTime(1) - 1e-9)];
    const marks = heardMarks([note(60, 0, 1.5)], { t, m: t.map(v => v < from ? 60 : 60.62) });
    assert.deepEqual(marks.map(({ kind, cents }) => [kind, cents]), [["sharp", 62]], `ending ${ending}`);
    const flat = heardMarks([note(60, 0, 1.5)], { t, m: t.map(v => v < from ? 60 : 59.38) });
    assert.deepEqual(flat.map(({ kind, cents }) => [kind, cents]), [["flat", -62]], `flat ending ${ending}`);
  }
});

test("a sharp 116 ms vibrato ending reads near its centre", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map((v, i) => i < 119 ? 60 : 60.62 + 0.3 * Math.sin(12 * Math.PI * (v - t[119]))) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  const marks = heardMarks(notes, pitch);
  assert.deepEqual(marks.map(m => m.kind), ["sharp"]);
  assert.ok(Math.abs(marks[0].cents - 62) <= 8, `ending centre: ${marks[0].cents} cents`);
});

test("a single stray frame in a slightly sharp ending gets no pitch mark", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map((_, i) => i < 119 ? 60 : i === 124 ? 60.9 : 60.2) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  assert.deepEqual(heardMarks(notes, pitch), []);
});

test("a single smoothed bump in a slightly sharp ending gets no pitch mark", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const bump = [60.525, 60.9, 60.525];
  const pitch = { t, m: t.map((_, i) => i < 119 ? 60 : bump[i - 120] ?? 60.15) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  assert.deepEqual(heardMarks(notes, pitch), []);
});

function assertUnmarkedC4(pitch, label) {
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60], label);
  assert.deepEqual(heardMarks(notes, pitch), [], label);
}

for (const sign of [1, -1]) {
  test(`a ${sign > 0 ? "bump" : "dip"} cut off in the last frames gets no pitch mark`, () => {
    const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
    const edge = [60.4, 60.65, 60.9, 60.65];
    const m = t.map((_, i) => i < 119 ? 60 : 60 + sign * ((edge[i - 125] ?? 60.15) - 60));
    assertUnmarkedC4({ t, m });
  });
}

test("single bumps of different heights, widths and positions get no pitch mark", () => {
  // Keep the frame numbers of the repros and enough in-tune lead-in for the lookback.
  const firstFrame = 84, endingFrame = 119, lastFrame = 128;
  const t = Array.from({ length: lastFrame - firstFrame + 1 }, (_, i) => frameTime(firstFrame + i));
  const bump = (level, peak, sign, rise, fall, plateau, peakFrame) => t.map((_, i) => {
    const frame = firstFrame + i;
    if (frame < endingFrame) return 60;
    const offset = frame - peakFrame;
    const height = Math.max(0, Math.min(1, 1 + offset / rise, 1 - (offset - plateau) / fall));
    return 60 + sign * (level - 60 + (peak - level) * height);
  });
  for (const level of [60.1, 60.15, 60.2, 60.25, 60.3]) {
    for (const peak of [60.6, 60.7, 60.8, 60.9]) {
      for (let halfWidth = 1; halfWidth <= 4; halfWidth++) {
        for (let peakFrame = 121; peakFrame <= 126; peakFrame++) {
          const label = `level ${level}, peak ${peak}, half-width ${halfWidth}, frame ${peakFrame}`;
          const m = bump(level, peak, 1, halfWidth, halfWidth, 0, peakFrame);
          assertUnmarkedC4({ t, m }, label);
        }
      }
    }
  }
  // Two to five frames from the baseline to the peak or back leave one to four slope samples.
  for (const sign of [1, -1]) for (let rise = 2; rise <= 5; rise++) {
    for (let fall = 2; fall <= 5; fall++) for (let plateau = 0; plateau <= 1; plateau++) {
      for (let peakFrame = endingFrame - 1 + rise; peakFrame <= lastFrame + 1; peakFrame++) {
        const m = bump(60.15, 60.9, sign, rise, fall, plateau, peakFrame);
        // A peak beyond the last frame tests an ending cut off on the way up.
        const outside = m.slice(endingFrame - firstFrame).filter(v => Math.abs(v - 60) > 0.5).length;
        if (outside === 0 || outside > 3) continue;
        const label = `sign ${sign}, rise ${rise}, fall ${fall}, plateau ${plateau}, frame ${peakFrame}`;
        assertUnmarkedC4({ t, m }, label);
      }
    }
  }
});

test("two brief bumps spend too little time on one side of the midpoint to mark the pitch", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const level = 60.15;
  for (const peak of [60.7, 60.9]) {
    for (const halfWidth of [1, 2]) for (let first = 120; first <= 123; first++) {
      for (let gap = 2; gap <= 5; gap++) {
        const m = t.map((_, i) => {
          if (i < 119) return 60;
          const distance = Math.min(Math.abs(i - first), Math.abs(i - first - gap));
          return level + (peak - level) * Math.max(0, 1 - distance / halfWidth);
        });
        const label = `peak ${peak}, half-width ${halfWidth}, first ${first}, gap ${gap}`;
        assertUnmarkedC4({ t, m }, label);
      }
    }
  }
});

test("wide 4.5 Hz vibrato centred on C4 gets no pitch mark", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => 60 + 0.75 * Math.sin(9 * Math.PI * v)) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  assert.deepEqual(heardMarks(notes, pitch), []);
});

test("vibrato around a sharp pitch reads as that pitch, whatever its rate, phase and length", () => {
  for (const hz of [4.5, 5, 5.5, 6, 6.5, 7]) for (let phase = 0; phase < 1; phase += 0.125) for (const d of [0.6, 1, 1.5]) {
    const t = Array.from({ length: Math.floor(d / frameTime(1)) }, (_, i) => frameTime(i));
    const m = t.map(v => 60.72 + 0.4 * Math.sin(2 * Math.PI * (hz * v + phase)));
    const [mark] = heardMarks([note(60, 0, d)], { t, m });
    assert.ok(mark && Math.abs(mark.cents - 72) <= 15, `${hz} Hz, phase ${phase}, ${d} s: ${mark?.cents}`);
  }
});

test("a settled ending after vibrato is reported, whatever the vibrato's rate and phase", () => {
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  for (const hz of [4.5, 5.5, 6.5]) for (let phase = 0; phase < 1; phase += 0.125) for (const sign of [1, -1]) {
    const pitch = { t, m: t.map((v, i) => i < 120 ? 60 + 0.45 * Math.sin(2 * Math.PI * (hz * v + phase)) : 60 + sign * 0.55) };
    const notes = sungNotes(pitch, () => 1);
    assert.equal(notes.length, 1, `${hz} Hz, phase ${phase}`);
    const marks = heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]);
    assert.deepEqual(marks, [[sign > 0 ? "sharp" : "flat", sign * 55]], `${hz} Hz, phase ${phase}, ${sign}`);
  }
});

test("vibrato of any width with no settled ending reads as its centre", () => {
  for (const width of [0.1, 0.2, 0.3, 0.4, 0.5]) for (let phase = 0; phase < 1; phase += 0.125) for (const d of [1, 1.5]) {
    const t = Array.from({ length: Math.floor(d / frameTime(1)) }, (_, i) => frameTime(i));
    const m = t.map(v => 60.72 + width * Math.sin(2 * Math.PI * (5 * v + phase)));
    const [mark] = heardMarks([note(60, 0, d)], { t, m });
    assert.ok(mark && Math.abs(mark.cents - 72) <= 15, `width ${width}, phase ${phase}, ${d} s: ${mark?.cents}`);
    assert.deepEqual(heardMarks([note(60, 0, d)], { t, m: m.map(v => v - 0.72) }), [], `in tune, width ${width}, phase ${phase}, ${d} s`);
  }
});

test("a long hold is compared without scanning the whole hold for every frame", () => {
  const t = Array.from({ length: 5167 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => 60 + 0.1 * Math.sin(2 * Math.PI * 5 * v)) };
  const notes = sungNotes(pitch, () => 1);
  assert.equal(notes.length, 1);
  let scans = 0;
  const { filter, slice } = Array.prototype;
  Array.prototype.filter = function (...args) { if (this.length > 4096) scans++; return filter.apply(this, args); };
  Array.prototype.slice = function (...args) { const out = slice.apply(this, args); if (this.length > 4096 && out.length > 4096) scans++; return out; };
  try { assert.deepEqual(heardMarks(notes, pitch), []); } finally { Object.assign(Array.prototype, { filter, slice }); }
  assert.ok(scans < 128, `whole-hold passes: ${scans}`);
});

test("a long in-tune hold with vibrato copies a bounded number of frames in all", () => {
  const t = Array.from({ length: 5167 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => 60 + 0.1 * Math.sin(10 * Math.PI * v)) };
  const notes = sungNotes(pitch, () => 1);
  let copies = 0;
  const { slice } = Array.prototype;
  Array.prototype.slice = function (...args) { const out = slice.apply(this, args); if (this[0]?.from !== undefined) copies += out.length; return out; };
  try { assert.deepEqual(heardMarks(notes, pitch), []); } finally { Array.prototype.slice = slice; }
  assert.ok(copies < 100 * t.length, `frames copied: ${copies}`);
});

test("a long hold centred 49 cents sharp with vibrato matches with bounded frame copies", () => {
  const t = Array.from({ length: 5167 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => 60.49 + 0.1 * Math.sin(10 * Math.PI * v)) };
  const notes = sungNotes(pitch, () => 1);
  assert.deepEqual(notes.map(n => n.m), [60]);
  let copies = 0;
  const { slice } = Array.prototype;
  Array.prototype.slice = function (...args) { const out = slice.apply(this, args); if (this[0]?.from !== undefined) copies += out.length; return out; };
  try { assert.deepEqual(heardMarks(notes, pitch), []); } finally { Array.prototype.slice = slice; }
  assert.ok(copies > 0 && copies < 150 * t.length, `frames copied: ${copies}`);
});

test("a note that starts sharp and settles in tune matches", () => {
  assert.deepEqual(heardMarks([note(60, 0, 1.5)], line(1.5, t => t < 0.5 ? 60.62 : 60)), []);
});

for (const dropout of [0.15, 0.20, 0.25]) {
  const t = Array.from({ length: 130 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => v >= dropout && v < dropout + 0.012 ? NaN : v < 0.5 ? 60.62 : 60) };

  test(`a sharp opening with a one-frame dropout at ${dropout} s matches fixed C4`, () => {
    assert.deepEqual(heardMarks([note(60, 0, 1.5)], pitch), []);
  });

  test(`a sharp opening with a one-frame dropout at ${dropout} s matches transcribed C4`, () => {
    const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
    assert.deepEqual(notes.map(n => n.m), [60]);
    assert.deepEqual(heardMarks(notes, pitch), []);
  });
}

test("a sharp opening with two one-frame dropouts matches transcribed C4", () => {
  const t = Array.from({ length: 130 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map((v, i) => i === 13 || i === 28 ? NaN : v < 0.5 ? 60.62 : 60) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  assert.deepEqual(heardMarks(notes, pitch), []);
});

test("a sharp middle hold survives one-frame dropouts", () => {
  const t = Array.from({ length: 173 }, (_, i) => frameTime(i));
  const start = t.findIndex(v => v >= 1);
  const dropouts = [20, 50, 80, 120].map(ms => [start + Math.round(ms / 1000 / frameTime(1))]);
  // Two missing frames in a row (23 ms) are still within frameGap.
  for (const drops of [...dropouts, [93], [93, 137], [93, 94]]) {
    const pitch = { t, m: t.map((v, i) => drops.includes(i) ? NaN : v >= 1 && v < 1.6 ? 60.62 : 60) };
    const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
    assert.deepEqual(notes.map(n => n.m), [60], `drops ${drops}`);
    assert.deepEqual(heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]),
      [["sharp", 62]], `drops ${drops}`);
  }

  // The sharp frames on either side of the dropout are each shorter than 100 ms.
  const pitch = { t, m: t.map((_, i) => i === 96 ? NaN : i >= 90 && i < 103 ? 60.62 : 60) };
  const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
  assert.deepEqual(notes.map(n => n.m), [60]);
  assert.deepEqual(heardMarks(notes, pitch).map(({ kind, cents }) => [kind, cents]), [["sharp", 62]]);
});

test("the 100 ms settle threshold counts only voiced frames", () => {
  const t = Array.from({ length: 173 }, (_, i) => frameTime(i));
  for (const drops of [[93], [93, 94], []]) {
    const pitch = { t, m: t.map((_, i) => drops.includes(i) ? NaN : i >= 90 && i < 99 ? 60.62 : 60) };
    const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
    assert.deepEqual(notes.map(n => n.m), [60]);
    const marks = heardMarks(notes, pitch);
    if (drops.length) {
      assert.deepEqual(marks, [], `drops ${drops}`);
    } else {
      assert.deepEqual(marks.map(({ kind, cents }) => [kind, cents]), [["sharp", 62]]);
    }
  }
});

test("an ending is marked only when its own pitch is voiced for 100 ms", () => {
  // Eight final frames last 92.88 ms; the in-tune frame before them must not make up the rest.
  const t = Array.from({ length: 129 }, (_, i) => frameTime(i));
  for (const sign of [1, -1]) {
    for (const count of [8, 9]) {
      const pitch = { t, m: t.map((_, i) => i >= t.length - count ? 60 + sign * 0.62 : 60) };
      const notes = sungNotes(pitch, () => 1, { gap: 0.15 });
      assert.deepEqual(notes.map(n => n.m), [60]);
      assert.deepEqual(heardMarks(notes, pitch).map(m => m.cents), count === 8 ? [] : [sign * 62],
        `${count} final frames, sign ${sign}`);
    }
  }
});

test("a real silence splits an in-tune hold without a pitch mark", () => {
  const t = Array.from({ length: 173 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(v => v >= 0.9 && v < 1.1 ? NaN : 60) };
  assert.deepEqual(heardMarks([note(60, 0, 2)], pitch), []);
  assert.equal(heardSegments(pitch).length, 2);

  // Neither brief sharp stretch on its own lasts long enough to settle.
  const edges = { t, m: pitch.m.map((m, i) => Number.isFinite(m) && t[i] >= 0.85 && t[i] < 1.15 ? 60.62 : m) };
  assert.deepEqual(heardMarks([note(60, 0, 2)], edges), []);
});

test("a one-frame dropout splits the drawing and does not add voiced duration", () => {
  const t = Array.from({ length: 8 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map((_, i) => i === 0 || i === 2 ? 60 : NaN) };
  assert.deepEqual(heardSegments(pitch), [[[t[0], 60]], [[t[2], 60]]]);
  assert.deepEqual(heardMarks([note(60, 0, frameTime(8))], pitch).map(m => m.kind), ["unsung"]);
});

test("calls a large flat discrepancy well below the written note", () => {
  const [mark] = heardMarks([note(60)], line(0.6, () => 58.8));
  assert.equal(mark.kind, "flat");
  assert.equal(mark.cents, -120);
  assert.equal(mark.words, "You held this well below C4 (-120 cents).");
});

test("finds a held pitch wholly outside notes, with indices in the original order", () => {
  const marks = heardMarks([note(67, 1), note(60, 0, 0.2)], line(1.6, t => t < 0.2 ? 60 : t < 0.7 ? 64 : NaN));
  assert.deepEqual(marks.map(m => m.kind), ["unwritten", "unsung"]);
  assert.equal(marks[0].from, 0.2);
  assert.ok(Math.abs(marks[0].to - 0.7) < 1e-8);
  assert.equal(marks[0].midi, 64);
  assert.equal(marks[0].words, "You held about E4 here; no note was written for it.");
  assert.equal(marks[1].note, 0);
});

test("reports an unsung note even with a little voice during its attack", () => {
  const [mark] = heardMarks([note(60)], line(0.6, t => t < 0.1 ? 60 : NaN));
  assert.equal(mark.kind, "unsung");
  assert.equal(mark.note, 0);
  assert.equal(mark.words, "No voice was heard under this note (C4).");
});

test("recognizes a continuous slide across consecutive notes", () => {
  const marks = heardMarks([note(60, 0, 0.24), note(64, 0.25, 0.55)], line(0.8, t => Math.min(64, 60 + t * 10)));
  assert.equal(marks.length, 1);
  assert.equal(marks[0].kind, "slide");
  assert.deepEqual(marks[0].notes, [0, 1]);
  assert.equal(marks[0].words, "You slid from C4 to E4 in one breath; it was written as two notes.");
});

test("a held note and a glide into the next settled pitch match", () => {
  const notes = [note(60, 0, 0.4), note(64, 0.4, 0.6)];
  assert.deepEqual(heardMarks(notes, line(1, t => t < 0.4 ? 60 : Math.min(64, 60 + (t - 0.4) * 20))), []);
});

test("unvoiced gaps split the drawing and cannot count towards a hold or a slide", () => {
  const pitch = line(0.4, t => t < 0.18 ? 64 : t < 0.22 ? NaN : 64);
  assert.deepEqual(heardMarks([], pitch), []);
  const runs = heardSegments(pitch);
  assert.deepEqual(runs.map(r => [r[0], r.at(-1)]), [[[0, 64], [0.17, 64]], [[0.22, 64], [0.39, 64]]]);
  assert.deepEqual(heardMarks([note(60, 0, 0.2), note(64, 0.2, 0.2)],
    line(0.4, t => t < 0.18 ? 60 + t * 10 : t < 0.22 ? NaN : 64)), []);
});

test("placed and repeated clips carry pitch to song time and break at clip joins", () => {
  const pitch = line(1, t => t < 0.5 ? 60 : 64);
  const placed = placeHeardLine(pitch, [
    { from: 0.5, to: 1, at: 2 },
    { from: 0, to: 0.5, at: 2.5 },
    { from: 0.5, to: 1, at: 4 },
  ]);
  assert.deepEqual(heardSegments(placed).map(run => run[0]), [[2, 64], [2.5, 60], [4, 64]]);
  assert.deepEqual(heardMarks([note(64, 2, 0.5), note(60, 2.5, 0.5)], placed)
    .map(m => [m.kind, m.from, m.midi]), [["unwritten", 4, 64]]);
});

test("pitch comparisons do not join short sharp stretches across a clip cut", () => {
  const pitch = line(1.5, t => (t >= 0.45 && t < 0.5) || (t >= 1 && t < 1.05) ? 60.62 : 60);
  const placed = placeHeardLine(pitch, [
    { from: 0, to: 0.5, at: 0 },
    { from: 1, to: 1.5, at: 0.5 },
  ]);
  assert.deepEqual(heardMarks([note(60, 0, 1)], placed), []);
});

test("a 255 ms clip cut between frames preserves the full unwritten E4 hold", () => {
  const t = Array.from({ length: 40 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(() => 64) };
  const placed = placeHeardLine(pitch, [{ from: 0.006, to: 0.261, at: 0 }]);
  assert.deepEqual(heardMarks([], placed).map(({ kind, from, to, midi }) => [kind, from, to, midi]),
    [["unwritten", 0, 0.255, 64]]);
});

test("a clip boundary in source silence preserves the end of the last voiced frame", () => {
  const t = Array.from({ length: 21 }, (_, i) => frameTime(i));
  const pitch = { t, m: t.map(() => 64) };
  assert.deepEqual(heardMarks([], placeHeardLine(pitch, [{ from: 0, to: 0.255, at: 0 }])), []);
});

test("with no note written, a held pitch is still an unwritten mark", () => {
  const marks = heardMarks([], line(1.2, t => t > 0.3 && t < 1 ? 75 : NaN));
  assert.deepEqual(marks.map(m => m.kind), ["unwritten"]);
  assert.equal(marks[0].midi, 75);
  assert.equal(marks[0].words, "You held about D♯5 here; no note was written for it.");
});
