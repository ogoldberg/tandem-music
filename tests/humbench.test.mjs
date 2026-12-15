import test from "node:test";
import assert from "node:assert/strict";
import * as scoring from "../tools/hum-bench/score.mjs";

const { matching, noteScores, noteErrors, tempoVerdict, keyVerdict, writtenNotes, scoreMatch } = scoring;

const close = (a, b, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${a} != ${b}`);
const note = (m, t, d = 0.4) => ({ m, t, d });

test("Molina ground truth keeps the sung notes as annotated and rounds the key notes", async () => {
  const { molinaTruth } = await import("../tools/hum-bench/clips.mjs");
  const truth = molinaTruth("child3", [
    "  0.1424   0.3882  57.184", "0.61\t0.9417\t61.717", "1.453 1.512 64.5", "2.00 2.101 62.498",
    "", "bad line", "2.1 2.2 Infinity", "2.3 2.3 60", "2.5 2.4 60", "3 4 60 extra",
  ].join("\r\n"), 3.1234);
  assert.deepEqual(truth, {
    sung: [note(57.184, 0.1424, 0.3882 - 0.1424), note(61.717, 0.61, 0.9417 - 0.61), note(64.5, 1.453, 1.512 - 1.453), note(62.498, 2, 2.101 - 2)],
    notes: [note(57, 0.142, 0.246), note(62, 0.61, 0.332), note(65, 1.453, 0.059), note(62, 2, 0.101)],
    score: null, bpm: null, origin: null, key: null, timed: false, seconds: 3.123, set: "molina-dev",
    about: "child3, a child singing (Molina et al. 2014)",
  });
  assert.equal(molinaTruth("amale2", "", 0).about, "amale2, an adult singing (Molina et al. 2014; audio from MTG-QBH)");
  // 62.498 is just inside half a semitone of 62, so a guess of 63 is a wrong pitch, not a match on the boundary.
  const { noteScores, molinaErrors } = scoring;
  const sung = molinaTruth("child3", "2.00 2.101 62.498").sung, guess = [{ m: 63, t: 2, d: 0.101 }];
  assert.equal(noteScores(sung, guess).conp.f, 0);
  assert.deepEqual(molinaErrors(sung, guess), { OBOn: 0, OBP: 100, OBOff: 0 });
});

test("Molina holds out the later takes in each singer group", async () => {
  const { molinaSet } = await import("../tools/hum-bench/clips.mjs");
  for (const name of ["child9", "amale8", "afemale7"]) assert.equal(molinaSet(name), "molina-dev");
  for (const name of ["child10", "amale9", "afemale8"]) assert.equal(molinaSet(name), "molina-test");
});

test("Molina errors count a single bad dimension and match each guess once per kind", () => {
  const { molinaErrors } = scoring;
  const truth = [note(60.4, 0), note(63.49, 1), note(65.5, 2), note(67, 3)];
  const guess = [note(60, 0.1, 0.3), note(64, 1), note(65, 2, 0.6), note(67, 3)];
  assert.deepEqual(molinaErrors(truth, guess), { OBOn: 25, OBP: 25, OBOff: 25 });
  assert.deepEqual(molinaErrors([truth[0], truth[0]], [guess[0]]), { OBOn: 50, OBP: 0, OBOff: 0 });
  // Two adjacent 40 ms true notes and one guess that fits both: it is one bad pitch or one bad offset, not two (#204 review round 8).
  const pair = [note(60, 0, 0.04), note(60, 0.04, 0.04)];
  assert.deepEqual(molinaErrors(pair, [note(61, 0.02, 0.04)]), { OBOn: 0, OBP: 50, OBOff: 0 });
  assert.deepEqual(molinaErrors(pair, [note(60, 0.02, 0.2)]), { OBOn: 0, OBP: 0, OBOff: 50 });
  assert.deepEqual(molinaErrors([truth[3]], [guess[3], note(68, 3)]), { OBOn: 0, OBP: 0, OBOff: 0 });
  // A guess already matched in every dimension is not matched again: the second true note has no guess left.
  assert.deepEqual(molinaErrors([note(60, 0), note(60, 0.1, 0.3)], [note(60, 0)]), { OBOn: 0, OBP: 0, OBOff: 0 });
  // Pitch and offset both wrong is two bad dimensions, so it is not only bad pitch (#204 review round 5).
  assert.deepEqual(molinaErrors([note(60, 0, 0.4)], [note(61, 0, 0.7)]), { OBOn: 0, OBP: 0, OBOff: 0 });
  // Onset and pitch both wrong, the offset right: neither only a bad onset nor only a bad pitch (#204 review round 6).
  assert.deepEqual(molinaErrors([note(60, 0, 0.4)], [note(61, 0.1, 0.3)]), { OBOn: 0, OBP: 0, OBOff: 0 });
  // Onset and offset both wrong, the pitch right: neither only a bad onset nor only a bad offset.
  assert.deepEqual(molinaErrors([note(60, 0, 0.4)], [note(60, 0.1, 0.6)]), { OBOn: 0, OBP: 0, OBOff: 0 });
});

test("matching finds the largest pairing, not the first one that fits", () => {
  // Left 0 may take either right; left 1 only right 0: a greedy pairing of 0 with 0 would leave 1 alone.
  const { size, pairs } = matching([[0, 1], [0]], 2);
  assert.equal(size, 2);
  assert.deepEqual(pairs.sort(), [[0, 1], [1, 0]].sort());
  assert.equal(matching([[], []], 3).size, 0);
});

test("note measures use mir_eval's tolerances: 50 ms onset, half a semitone, offset 20% or 50 ms", () => {
  const truth = [note(60, 0, 0.5), note(62, 0.5, 0.5), note(64, 1, 1)];
  const same = noteScores(truth, truth);
  assert.equal(same.con.f, 1); assert.equal(same.conp.f, 1); assert.equal(same.conpoff.f, 1);
  // Onset 50 ms off still counts, 60 ms does not.
  assert.equal(noteScores([note(60, 1)], [note(60, 1.05)]).con.f, 1);
  assert.equal(noteScores([note(60, 1)], [note(60, 1.06)]).con.f, 0);
  // Half a semitone off still counts, a little more does not.
  assert.equal(noteScores([note(60, 1)], [note(60.25, 1)]).conp.f, 1);
  assert.equal(noteScores([note(60, 1)], [note(60.5, 1)]).conp.f, 1);
  assert.equal(noteScores([note(60, 1)], [note(59.5, 1)]).conp.f, 1);
  assert.equal(noteScores([note(60, 1)], [note(60.51, 1)]).conp.f, 0);
  assert.equal(noteScores([note(60, 1)], [note(59.49, 1)]).conp.f, 0);
  // A semitone off: the onset counts, the pitch does not.
  const flat = noteScores([note(60, 1)], [note(59, 1)]);
  assert.equal(flat.con.f, 1); assert.equal(flat.conp.f, 0);
  // Offset: within 20% of a 1 s note (0.2 s), and within 50 ms of a short one.
  assert.equal(noteScores([note(60, 0, 1)], [note(60, 0, 1.19)]).conpoff.f, 1);
  assert.equal(noteScores([note(60, 0, 1)], [note(60, 0, 1.25)]).conpoff.f, 0);
  assert.equal(noteScores([note(60, 0, 0.1)], [note(60, 0, 0.14)]).conpoff.f, 1);
  assert.equal(noteScores([note(60, 0, 0.1)], [note(60, 0, 0.17)]).conpoff.f, 0);
});

test("precision, recall and F count each note once", () => {
  // Two transcribed notes at one true note: one match. An extra note lowers precision, a missed one recall.
  const s = noteScores([note(60, 0), note(62, 1)], [note(60, 0), note(60, 0.02), note(67, 3)]);
  close(s.conp.p, 1 / 3); close(s.conp.r, 1 / 2); close(s.conp.f, 0.4);
  assert.deepEqual(s.pairs.length, 1);
  assert.equal(noteScores([], []).conp.f, 0);
  assert.equal(noteScores([note(60, 0)], []).conp.f, 0);
});

test("errors are named by kind", () => {
  const kinds = (truth, guess) => {
    const all = noteErrors(truth, guess, noteScores(truth, guess).pairs);
    return Object.fromEntries(Object.entries(all).filter(([, n]) => n));
  };
  assert.deepEqual(kinds([note(60, 0)], [note(60, 0)]), {});
  assert.deepEqual(kinds([note(60, 0)], [note(61, 0)]), { semitone: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(48, 0)]), { octave: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(65, 0)]), { pitch: 1 });
  // The same note sung twice, written as one long note: the second is merged.
  assert.deepEqual(kinds([note(60, 0, 0.5), note(60, 0.5, 0.5)], [note(60, 0, 1)]), { merged: 1 });
  assert.deepEqual(kinds([note(60, 1)], [note(60, 0.9)]), { early: 1 });
  assert.deepEqual(kinds([note(60, 1)], [note(60, 1.15)]), { late: 1 });
  assert.deepEqual(kinds([note(60, 1)], []), { missed: 1 });
  // One long note written as two: the second is a split. A note where nothing was sung is extra.
  assert.deepEqual(kinds([note(60, 0, 1)], [note(60, 0, 0.5), note(60, 0.5, 0.5)]), { split: 1 });
  assert.deepEqual(kinds([note(60, 0)], [note(60, 0), note(72, 3)]), { extra: 1 });
});

test("tempo is right within 4%, or named double, half or 3:2", () => {
  assert.equal(tempoVerdict(100, 103), "right");
  assert.equal(tempoVerdict(100, 105), "wrong");
  // 4% itself is right, either side and at double and half; a little more is not.
  assert.deepEqual([96, 104, 208, 192, 48, 52].map(bpm => tempoVerdict(100, bpm)), ["right", "right", "double", "double", "half", "half"]);
  assert.deepEqual([95.9, 104.1].map(bpm => tempoVerdict(100, bpm)), ["wrong", "wrong"]);
  assert.equal(tempoVerdict(87, 87 * 1.04), "right");
  assert.equal(tempoVerdict(100, 200), "double");
  assert.equal(tempoVerdict(100, 50), "half");
  assert.equal(tempoVerdict(100, 150), "3:2");
  assert.equal(tempoVerdict(120, 80), "3:2");
  assert.equal(tempoVerdict(100, null), "none");
});

test("key verdicts follow MIREX's categories", () => {
  const key = (tonic, mode) => ({ tonic, mode });
  assert.equal(keyVerdict(key(0, "major"), key(0, "major")), "right");
  assert.equal(keyVerdict(key(0, "major"), key(9, "minor")), "relative");
  assert.equal(keyVerdict(key(9, "minor"), key(0, "major")), "relative");
  assert.equal(keyVerdict(key(0, "major"), key(7, "major")), "fifth");
  assert.equal(keyVerdict(key(0, "major"), key(5, "major")), "fifth");
  assert.equal(keyVerdict(key(0, "major"), key(0, "minor")), "parallel");
  assert.equal(keyVerdict(key(0, "major"), key(2, "major")), "wrong");
  assert.equal(keyVerdict(key(0, "major"), null), "none");
});

test("a written part is read as its notes: ties join, a chord is its top pitch, and symbols are counted", () => {
  const measures = [
    [{ at: 0, length: 4, pitches: [60] }, { at: 4, length: 3, pitches: [60, 64] }, { at: 7, length: 1, rest: true }, { at: 8, length: 8, pitches: [67], tieStart: true }],
    [{ at: 0, length: 4, pitches: [67], tieStop: true }, { at: 4, length: 12, rest: true }],
  ];
  const w = writtenNotes(measures);
  assert.deepEqual(w.notes, [{ at: 0, m: 60, length: 4 }, { at: 4, m: 64, length: 3 }, { at: 8, m: 67, length: 12 }]);
  assert.equal(w.symbols, 6);
  assert.equal(w.fussy, 2);
  assert.equal(w.ties, 1);
  assert.equal(w.bars, 2);
});

test("a written part is matched by start and pitch, whole bars free, and wrong bar lines are told", () => {
  const ref = [0, 4, 8, 12, 16, 20, 24, 28].map((at, i) => ({ at, m: 60 + (i % 5), length: 4 }));
  const same = scoreMatch(ref, ref);
  assert.equal(same.on, 1); assert.equal(same.len, 1); assert.equal(same.phase, 0);
  // A bar of lead-in before the tune is not an error.
  const later = scoreMatch(ref, ref.map(n => ({ ...n, at: n.at + 16 })));
  assert.equal(later.on, 1); assert.equal(later.phase, 0);
  // The right starts with wrong lengths: on stays, len falls.
  const short = scoreMatch(ref, ref.map(n => ({ ...n, length: 2 })));
  assert.equal(short.on, 1); assert.equal(short.len, 0);
  // Everything a beat late: the notes do not match at whole bars, and the phase says where the bar lines are.
  const beatLate = scoreMatch(ref, ref.map(n => ({ ...n, at: n.at + 4 })));
  assert.ok(beatLate.on < 0.9, `on ${beatLate.on}`);
  assert.equal(beatLate.shifted, 1);
  assert.equal(beatLate.phase, 12);
  // One wrong pitch in eight.
  close(scoreMatch(ref, ref.map((n, i) => (i === 3 ? { ...n, m: n.m + 1 } : n))).on, 7 / 8);
});

test("the summary excludes absent references and preserves the existing metrics", async () => {
  const { summarize } = await import("../tools/hum-bench/bench.mjs");
  const scored = {
    truthNotes: 2, con: 1, conp: 0.8, conpoff: 0.6, conpP: 0.8, conpR: 0.8, errors: { missed: 1 },
    tempo: "right", key: "right", timed: { on: 0.9, len: 0.7, phase: 0, symbols: 1.25 },
    free: { on: 0.6, shifted: 0.8, phase: 2 },
  };
  const without = { ...scored, tempo: "unknown", timed: null, free: null };
  const expected = {
    clips: 1, con: 1, conp: 0.8, conpoff: 0.6, precision: 0.8, recall: 0.8, errors: { missed: 50 },
    tempoRight: 1, tempoOctave: 0, keyRight: 1, keyClose: 0,
    timedOn: 0.9, timedLen: 0.7, timedPhase: 0, timedSymbols: 1.25, freeOn: 0.6, freeShifted: 0.8, freePhase: 1,
  };
  assert.deepEqual(summarize([scored]), expected);
  assert.equal(JSON.stringify(summarize([scored])), JSON.stringify(expected));
  assert.deepEqual(summarize([scored, without]), { ...expected, clips: 2 });
  const unavailable = Object.fromEntries(Object.keys(expected).filter(k => /^(tempo|timed|free)/.test(k)).map(k => [k, NaN]));
  assert.deepEqual(summarize([without]), { ...expected, ...unavailable });
});

// The command itself, over a folder of clips with synthetic model output: which takes it reads.
{
  const { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync, renameSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const bench = new URL("../tools/hum-bench/bench.mjs", import.meta.url).pathname;
  // A clip is [name, set, modelled, model, reference]: `model` is {frames, data (a Float32Array), duration (1.16 s unless given)},
  // else the output for 1.16 s in which the model heard nothing.
  const SILENT = { frames: 100, data: new Float32Array(100 * 440) };
  const inFolder = (clips, use) => {
    const out = mkdtempSync(join(tmpdir(), "humbench-"));
    try {
      mkdirSync(join(out, "clips")); mkdirSync(join(out, "model"));
      for (const [name, set, modelled = true, model = SILENT, reference = {}] of clips) {
        writeFileSync(join(out, "clips", name + ".truth.json"), JSON.stringify({ set, bpm: 100, notes: [{ m: 60, t: 0, d: 0.5 }], score: [{ m: 60, at: 0, length: 4 }], ...reference }));
        if (modelled) { writeFileSync(join(out, "model", name + ".json"), JSON.stringify({ frames: model.frames, duration: "duration" in model ? model.duration : 1.16, ...(model.wav ? { wav: model.wav } : {}) })); writeFileSync(join(out, "model", name + ".f32"), Buffer.from(model.data.buffer)); }
      }
      return use((...args) => spawnSync(process.execPath, [bench, "--out", out, ...args], { encoding: "utf8" }), out);
    } finally { rmSync(out, { recursive: true, force: true }); }
  };
  const run = (clips, args = []) => inFolder(clips, bench => bench(...args));

  test("the benchmark reads the held-out takes only when csd-test is named", () => {
    const clips = [["dev", "csd-dev"], ["held", "csd-test"], ["hum", "hum-clean"]];
    const plain = run(clips);
    assert.equal(plain.status, 0, plain.stderr);
    assert.match(plain.stdout, /^csd-dev\s/m);
    assert.match(plain.stdout, /^hum-clean\s/m);
    assert.doesNotMatch(plain.stdout, /csd-test/);
    assert.match(run(clips, ["--sets", "csd-test"]).stdout, /^csd-test\s/m);
    // A wider start of the name does not reach them, alone or in the csd-* line.
    const wide = run(clips, ["--sets", "csd-"]);
    assert.equal(wide.status, 0, wide.stderr);
    assert.doesNotMatch(wide.stdout, /^csd-test\s/m);
    assert.match(wide.stdout, /^csd-\*\s+1 \|/m);
    assert.doesNotMatch(run(clips, ["--sets", "c"]).stdout, /csd-test/);
  });

  test("the benchmark selects Molina holdouts by exact set and reports takes without written scores", () => {
    const clips = [
      ["dev", "molina-dev", true, SILENT, { bpm: null }],
      ["held", "molina-test", true, SILENT, { score: null }],
    ];
    inFolder(clips, (bench, out) => {
      assert.doesNotMatch(bench().stdout, /molina-/);
      for (const prefix of ["molina-", "m"]) {
        const wide = bench("--sets", prefix);
        assert.equal(wide.status, 0, wide.stderr);
        assert.doesNotMatch(wide.stdout, /molina-test/);
        assert.match(wide.stdout, /^molina-\*\s+1 \|/m);
      }
      const both = bench("--sets", "molina-,molina-test", "--save", "check");
      assert.equal(both.status, 0, both.stderr);
      assert.match(both.stdout, /^molina-test\s+1 \|/m);
      assert.match(both.stdout, /^molina-\*\s+2 \|/m);
      assert.match(both.stdout, /^molina-dev\s+1 \|.*\|\s+-\s+-\s+-\s+-\s+\|\s+-\s+-\s+-\s*$/m);
      assert.match(both.stdout, /Molina errors per 100 true notes:\n(?:.*\n)*molina-\*\s+OBOn 0  OBP 0  OBOff 0/);
      const saved = JSON.parse(readFileSync(join(out, "results", "check.json"), "utf8"));
      for (const row of saved.rows) {
        assert.equal(row.tempo, "unknown");
        assert.equal(row.timed, null);
        assert.equal(row.free, null);
        assert.equal(row.conp, 0);
        assert.equal(row.errors.missed, 1);
        assert.deepEqual(row.molinaErrors, { OBOn: 0, OBP: 0, OBOff: 0 });
      }
      assert.deepEqual(saved.molinaErrors["molina-*"], { OBOn: 0, OBP: 0, OBOff: 0 });
    });
  });

  test("the benchmark counts Molina errors over every true note of the set, as printed and saved", () => {
    // The model output is one note, MIDI 60 from 0 to 0.499 s.
    const frames = 100, data = new Float32Array(frames * 440);
    for (let i = 0; i < 43; i++) { data[i * 264 + 118] = 0.9; data[frames * 264 + i * 88 + 39] = 0.8; }
    const sung = notes => ({ bpm: null, score: null, notes, sung: notes });
    const clips = [
      // One true note a semitone off: OBP 100 for the take.
      ["one", "molina-dev", true, { frames, data }, sung([{ m: 61, t: 0, d: 0.5 }])],
      // Three true notes, the first starting 100 ms late: OBOn 33.3 for the take.
      ["three", "molina-dev", true, { frames, data }, sung([{ m: 60, t: 0.1, d: 0.4 }, { m: 65, t: 2, d: 0.3 }, { m: 67, t: 3, d: 0.3 }])],
      // The sung note starts 50.1 ms late, past the 50 ms tolerance; its rounded key note starts on time.
      // The take is scored on the sung notes: OBOn 100, not the key notes' clean match (#204 review round 6).
      ["edge", "molina-dev", true, { frames, data }, { bpm: null, score: null, sung: [{ m: 60, t: 0.0501, d: 0.4489 }], notes: [{ m: 60, t: 0, d: 0.499 }] }],
      // A quarter tone sharp, inside the 50 cents: no error. Rounded to MIDI 61 it would be OBP (#204 review round 7).
      ["cents", "molina-dev", true, { frames, data }, { bpm: null, score: null, sung: [{ m: 60.5, t: 0, d: 0.499 }], notes: [{ m: 61, t: 0, d: 0.499 }] }],
      // The note ends 83.2 ms before the transcribed one, past 20% of its 415.8 ms: OBOff. Rounded to 416 ms it
      // would be inside 83.2 ms. The second true note is missed, which is no Molina error.
      ["offset", "molina-dev", true, { frames, data }, { bpm: null, score: null, sung: [{ m: 60, t: 0, d: 0.4158 }, { m: 65, t: 2, d: 0.3 }], notes: [{ m: 60, t: 0, d: 0.416 }, { m: 65, t: 2, d: 0.3 }] }],
    ];
    inFolder(clips, (bench, out) => {
      const r = bench("--sets", "molina-", "--save", "check");
      assert.equal(r.status, 0, r.stderr);
      // Four errors in eight true notes, not the mean of the takes' rates (OBOn 26.7, OBP 20, OBOff 10).
      assert.match(r.stdout, /Molina errors per 100 true notes:\n(?:.*\n)*molina-dev\s+OBOn 25  OBP 12.5  OBOff 12.5\n/);
      assert.match(r.stdout, /Molina errors per 100 true notes:\n(?:.*\n)*molina-\*\s+OBOn 25  OBP 12.5  OBOff 12.5/);
      const saved = JSON.parse(readFileSync(join(out, "results", "check.json"), "utf8"));
      const rows = Object.fromEntries(saved.rows.map(row => [row.name, row]));
      assert.deepEqual(rows.one.molinaErrors, { OBOn: 0, OBP: 100, OBOff: 0 });
      assert.deepEqual(rows.three.molinaErrors, { OBOn: 100 / 3, OBP: 0, OBOff: 0 });
      assert.deepEqual(rows.edge.molinaErrors, { OBOn: 100, OBP: 0, OBOff: 0 });
      assert.equal(rows.edge.conp, 0);
      assert.deepEqual(rows.cents.molinaErrors, { OBOn: 0, OBP: 0, OBOff: 0 });
      assert.equal(rows.cents.conpoff, 1);
      assert.deepEqual(rows.offset.molinaErrors, { OBOn: 0, OBP: 0, OBOff: 50 });
      assert.equal(rows.offset.conp, 2 / 3);
      assert.equal(rows.offset.conpoff, 0);
      assert.deepEqual(saved.molinaErrors["molina-dev"], { OBOn: 25, OBP: 12.5, OBOff: 12.5 });
      assert.deepEqual(saved.molinaErrors["molina-*"], { OBOn: 25, OBP: 12.5, OBOff: 12.5 });
    });
  });

  test("the benchmark refuses a truth with no note in it, by the clip's name", () => {
    const r = run([["fine", "molina-dev"], ["empty", "molina-dev", true, SILENT, { notes: [], sung: [], bpm: null, score: null }]], ["--sets", "molina-"]);
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /^empty: the truth has no note in it/m);
    assert.doesNotMatch(r.stdout, /molina-/);
  });

  test("the benchmark refuses a model output shorter than its frames, by the clip's name", () => {
    const cut = run([["whole", "csd-dev"], ["cut", "csd-dev", true, { frames: 100, data: new Float32Array(0) }]], ["--sets", "csd-dev"]);
    assert.notEqual(cut.status, 0);
    assert.match(cut.stderr, /^cut: the model output is 0 bytes/m);
    assert.doesNotMatch(cut.stdout, /csd-dev/);
    const long = run([["long", "csd-dev", true, { frames: 100, data: new Float32Array(100 * 440 + 1) }]], ["--sets", "csd-dev"]);
    assert.notEqual(long.status, 0);
    assert.match(long.stderr, /^long: /m);
    assert.equal(run([["exact", "csd-dev", true, { frames: 100, data: new Float32Array(100 * 440) }]], ["--sets", "csd-dev"]).status, 0);
  });

  test("the benchmark refuses a model output whose length in time is missing or not its frames', by the clip's name", () => {
    const data = new Float32Array(100 * 440);
    for (const [duration, why] of [[null, "no length"], [0, "no length"], [-1, "no length"], ["1.16", "no length"], [30, "100 frames"], [0.2, "100 frames"]]) {
      const r = run([["fine", "csd-dev"], ["odd", "csd-dev", true, { frames: 100, data, duration }]], ["--sets", "csd-dev"]);
      assert.notEqual(r.status, 0, `duration ${duration} was scored`);
      assert.match(r.stderr, /^odd: /m);
      assert.ok(r.stderr.includes(why), r.stderr);
      assert.doesNotMatch(r.stdout, /csd-dev/);
    }
    // No frames for audio that has a length is a run that kept nothing, not a silent take.
    const none = run([["none", "csd-dev", true, { frames: 0, data: new Float32Array(0) }]], ["--sets", "csd-dev"]);
    assert.notEqual(none.status, 0);
    assert.match(none.stderr, /^none: /m);
    // The model's own frame counts for real takes (a few short of 22,050 / 256 a second) pass.
    for (const [frames, duration] of [[1325, 15.409083], [3444, 40.05275]])
      assert.equal(run([["real", "csd-dev", true, { frames, data: new Float32Array(frames * 440), duration }]], ["--sets", "csd-dev"]).status, 0);
  });

  test("the benchmark prints no change for a clip whose truth or recording is not the saved run's", async () => {
    const { createHash } = await import("node:crypto");
    const sha = bytes => createHash("sha256").update(bytes).digest("hex");
    const frames = 100, data = new Float32Array(frames * 440);
    for (let i = 0; i < 43; i++) { data[i * 264 + 118] = 0.9; data[frames * 264 + i * 88 + 39] = 0.8; }
    const truth = m => JSON.stringify({ set: "hum-check", bpm: 100, notes: [{ m, t: 0, d: 0.5 }], score: [{ m, at: 0, length: 4 }] });
    const wav = Buffer.from("RIFF one take"), other = Buffer.from("RIFF another take");
    inFolder([["a", "hum-check", true, { frames, data, wav: sha(wav) }]], (bench, out) => {
      writeFileSync(join(out, "clips", "a.wav"), wav);
      assert.equal(bench("--save", "before").status, 0);
      assert.doesNotMatch(bench("--against", "before").stdout, /no change is shown/);
      // The same id with another truth (the clip made again): not a change in the code.
      writeFileSync(join(out, "clips", "a.truth.json"), truth(72));
      const again = bench("--against", "before");
      assert.equal(again.status, 0, again.stderr);
      assert.doesNotMatch(again.stdout, /^hum-check.*\([+-]\d/m);
      assert.match(again.stdout, /no change is shown for hum-check, hum-\*: not the same clips, recordings, model output and truth as in "before"/);
      // The recording made again while the model output is the old one's: refused by name.
      writeFileSync(join(out, "clips", "a.truth.json"), truth(60));
      writeFileSync(join(out, "clips", "a.wav"), other);
      const stale = bench("--against", "before");
      assert.notEqual(stale.status, 0);
      assert.match(stale.stderr, /^a: the model output is of another recording/m);
      // The model run on the new recording: scored, and still no change shown against the old one.
      writeFileSync(join(out, "model", "a.json"), JSON.stringify({ frames, duration: 1.16, wav: sha(other) }));
      const rerun = bench("--against", "before");
      assert.equal(rerun.status, 0, rerun.stderr);
      assert.match(rerun.stdout, /no change is shown for hum-check, hum-\*/);
      // A model output that does not say which recording it is of, beside a recording: refused.
      writeFileSync(join(out, "model", "a.json"), JSON.stringify({ frames, duration: 1.16 }));
      assert.match(bench().stderr, /^a: the model output does not say which recording/m);
    });
  });

  test("the benchmark prints no change for a recording it cannot name, or for another model output", async () => {
    const { createHash } = await import("node:crypto");
    const { rmSync: remove } = await import("node:fs");
    const sha = bytes => createHash("sha256").update(bytes).digest("hex");
    const frames = 100, data = new Float32Array(frames * 440);
    for (let i = 0; i < 43; i++) { data[i * 264 + 118] = 0.9; data[frames * 264 + i * 88 + 39] = 0.8; }
    const held = /no change is shown for hum-check, hum-\*/, delta = /^hum-check.*\([+-]\d/m;
    // No WAV beside it and an output that does not name one: scored, but never compared, also with itself.
    inFolder([["a", "hum-check", true, { frames, data }]], (bench, out) => {
      assert.equal(bench("--save", "before").status, 0);
      const same = bench("--against", "before");
      assert.equal(same.status, 0, same.stderr);
      assert.match(same.stdout, held);
      // The output of a silent take under the same name and truth is not a 100-point change in the code.
      writeFileSync(join(out, "model", "a.f32"), Buffer.alloc(data.byteLength));
      const other = bench("--against", "before");
      assert.equal(other.status, 0, other.stderr);
      assert.doesNotMatch(other.stdout, delta);
      assert.match(other.stdout, held);
      // Something that is not a SHA-256 names no recording.
      writeFileSync(join(out, "model", "a.json"), JSON.stringify({ frames, duration: 1.16, wav: "the first take" }));
      assert.equal(bench("--save", "named").status, 0);
      assert.match(bench("--against", "named").stdout, held);
    });
    // The recording is named but the WAV is gone, and the output under its name is another one: no change shown.
    const wav = Buffer.from("RIFF one take");
    inFolder([["a", "hum-check", true, { frames, data, wav: sha(wav) }]], (bench, out) => {
      writeFileSync(join(out, "clips", "a.wav"), wav);
      assert.equal(bench("--save", "before").status, 0);
      remove(join(out, "clips", "a.wav"));
      assert.doesNotMatch(bench("--against", "before").stdout, /no change is shown/);
      writeFileSync(join(out, "model", "a.f32"), Buffer.alloc(data.byteLength));
      const other = bench("--against", "before");
      assert.equal(other.status, 0, other.stderr);
      assert.doesNotMatch(other.stdout, delta);
      assert.match(other.stdout, held);
    });
  });

  test("the benchmark prints a change only for a set with the same clips as the saved run", () => {
    // One clip the model reads its note in, one it reads nothing in: other clips, not a change in the code.
    const frames = 100, data = new Float32Array(frames * 440);
    for (let i = 0; i < 43; i++) { data[i * 264 + 118] = 0.9; data[frames * 264 + i * 88 + 39] = 0.8; }
    const wav = "0".repeat(64);
    const clips = [["a", "hum-a", true, { frames, data, wav }], ["b", "hum-b", true, { ...SILENT, wav }], ["c", "csd-dev", true, { ...SILENT, wav }]];
    inFolder(clips, (bench, out) => {
      assert.equal(bench("--sets", "hum-a,csd-dev", "--save", "before").status, 0);
      const other = bench("--sets", "hum-b,csd-dev", "--against", "before");
      assert.equal(other.status, 0, other.stderr);
      assert.doesNotMatch(other.stdout, /^hum-\*.*\([+-]\d/m);
      assert.match(other.stdout, /no change is shown for hum-b, hum-\*: not the same clips, recordings, model output and truth as in "before"/);
      // The same clips again: nothing is held back.
      const same = bench("--sets", "hum-a,csd-dev", "--against", "before");
      assert.doesNotMatch(same.stdout, /no change is shown/);
      // The same recording, model output and truth under another clip id: the name alone makes it another clip.
      for (const [dir, ext] of [["clips", ".truth.json"], ["model", ".json"], ["model", ".f32"]]) renameSync(join(out, dir, "a" + ext), join(out, dir, "z" + ext));
      const renamed = bench("--sets", "hum-a,csd-dev", "--against", "before");
      assert.equal(renamed.status, 0, renamed.stderr);
      assert.match(renamed.stdout, /no change is shown for hum-a, hum-\*/);
      assert.doesNotMatch(renamed.stdout, /no change is shown for[^:]*csd-dev/);
    });
  });

  test("the benchmark refuses to score while a chosen clip has no model output, unless --partial", () => {
    const clips = [["ready", "csd-dev"], ["missing", "csd-dev", false]];
    const refused = run(clips, ["--sets", "csd-dev"]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /1 of 2 chosen clips have no model output \(missing\)/);
    assert.equal(run(clips, ["--sets", "csd-dev", "--partial"]).status, 0);
    // A clip outside the chosen sets is not asked for.
    assert.equal(run([["ready", "csd-dev"], ["held", "csd-test", false]]).status, 0);
  });

  test("a run that scores no clip never overwrites a saved result", () => {
    inFolder([["dev", "csd-dev"]], (bench, out) => {
      assert.equal(bench("--sets", "csd-dev", "--save", "kept").status, 0);
      const file = join(out, "results", "kept.json"), was = readFileSync(file, "utf8");
      assert.equal(JSON.parse(was).rows.length, 1);
      // The set asked for has no clip now (an import left its takes out): refused by the set's name, the result kept.
      const empty = bench("--sets", "molina-dev", "--save", "kept");
      assert.notEqual(empty.status, 0);
      assert.match(empty.stderr, /no clip in molina-dev/);
      assert.equal(readFileSync(file, "utf8"), was);
      // --sets naming no set at all is refused before anything runs, so the result stays (#204 review round 5).
      for (const blank of [",", " , ", ""]) {
        const none = bench("--sets", blank, "--save", "kept");
        assert.notEqual(none.status, 0, JSON.stringify(blank));
        assert.match(none.stderr, /--sets names no set/);
        assert.equal(readFileSync(file, "utf8"), was);
      }
    });
  });

  test("a saved result is never replaced while one of the sets asked for has no clip, even if another has", () => {
    inFolder([["dev", "molina-dev"], ["trained", "csd-dev"]], (bench, out) => {
      assert.equal(bench("--sets", "molina-dev,csd-dev", "--save", "baseline").status, 0);
      const file = join(out, "results", "baseline.json"), was = readFileSync(file, "utf8");
      assert.deepEqual(JSON.parse(was).rows.map(r => r.set), ["molina-dev", "csd-dev"]);
      // An import left out the last Molina take: CSD still scores, but the run is not the one saved.
      rmSync(join(out, "clips", "dev.truth.json"));
      const mixed = bench("--sets", "molina-dev,csd-dev", "--save", "baseline");
      assert.notEqual(mixed.status, 0);
      assert.match(mixed.stderr, /no clip in molina-dev was scored/);
      assert.doesNotMatch(mixed.stderr, /csd-dev/);
      assert.equal(readFileSync(file, "utf8"), was);
      // A prefix counts as asked for too.
      const prefix = bench("--sets", "molina-,csd-", "--save", "baseline");
      assert.notEqual(prefix.status, 0);
      assert.match(prefix.stderr, /no clip in molina- was scored/);
      assert.equal(readFileSync(file, "utf8"), was);
      // Without --save the run still prints what it scored.
      assert.equal(bench("--sets", "molina-dev,csd-dev").status, 0);
    });
  });
}

test("a Molina take left out on a new import loses the clip an earlier import wrote, so a reused folder never scores it", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { molinaTruth, wavBytes } = await import("../tools/hum-bench/clips.mjs");
  const clips = new URL("../tools/hum-bench/clips.mjs", import.meta.url).pathname;
  const d = mkdtempSync(join(tmpdir(), "humbench-molina-"));
  try {
    const wav = wavBytes(new Float32Array(44100), 44100), out = join(d, "out"), folder = join(out, "clips");
    for (const dir of ["Audios", "Groundtruth_And_SotaTranscriptions", "out/clips"]) mkdirSync(join(d, dir), { recursive: true });
    for (const name of ["child1", "child2", "child3"]) writeFileSync(join(d, "Audios", name + ".wav"), wav);
    // An earlier import kept four takes.
    for (const name of ["child1", "child2", "child3", "child4"]) {
      writeFileSync(join(folder, `molina-${name}.wav`), wav);
      writeFileSync(join(folder, `molina-${name}.truth.json`), JSON.stringify(molinaTruth(name, "0.01 0.51 60.25", 1)));
    }
    // Now child1's annotation has no note in it, child2's is fine, child3 has no annotation and child4 is not in the source.
    writeFileSync(join(d, "Groundtruth_And_SotaTranscriptions", "child1.GroundTruth.txt"), "invalid row\n");
    // child2's annotation and recording changed since: the import writes the new ones (#204 review round 6).
    writeFileSync(join(d, "Groundtruth_And_SotaTranscriptions", "child2.GroundTruth.txt"), "0.01 0.51 62.75\n");
    const newWav = wavBytes(new Float32Array(22050).fill(0.25), 44100);
    writeFileSync(join(d, "Audios", "child2.wav"), newWav);
    const r = spawnSync(process.execPath, [clips, "--out", out, "--molina", d], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /1 sung takes from Molina/);
    assert.equal(existsSync(join(folder, "molina-child1.wav")), false);
    assert.equal(existsSync(join(folder, "molina-child1.truth.json")), false);
    const kept = JSON.parse(readFileSync(join(folder, "molina-child2.truth.json"), "utf8"));
    assert.deepEqual(kept.sung, [{ m: 62.75, t: 0.01, d: 0.5 }]);
    assert.deepEqual(kept.notes, [{ m: 63, t: 0.01, d: 0.5 }]);
    assert.ok(Buffer.from(newWav).equals(readFileSync(join(folder, "molina-child2.wav"))), "child2's WAV is the new recording");
    for (const name of ["child3", "child4"]) for (const ext of [".wav", ".truth.json"]) assert.equal(existsSync(join(folder, `molina-${name}${ext}`)), false, name + ext);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test("a CSD take gone from the metadata loses the clip an earlier import wrote, and the other sets' clips stay", async () => {
  const { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } = await import("node:fs");
  const { spawnSync } = await import("node:child_process");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const clips = new URL("../tools/hum-bench/clips.mjs", import.meta.url).pathname;
  const d = mkdtempSync(join(tmpdir(), "humbench-csd-"));
  try {
    const out = join(d, "out"), folder = join(out, "clips");
    mkdirSync(folder, { recursive: true });
    writeFileSync(join(d, "metadata.json"), "{}");
    for (const id of ["csd-en001a", "molina-child1"]) for (const ext of [".wav", ".truth.json"]) writeFileSync(join(folder, id + ext), "x");
    const r = spawnSync(process.execPath, [clips, "--out", out, "--csd", d], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    for (const ext of [".wav", ".truth.json"]) {
      assert.equal(existsSync(join(folder, "csd-en001a" + ext)), false);
      assert.equal(existsSync(join(folder, "molina-child1" + ext)), true);
    }
  } finally { rmSync(d, { recursive: true, force: true }); }
});
