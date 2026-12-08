# Hum benchmark (HUM.0)

Scores the hum-to-score path (Transcribe's melody, the tempo, the key and the written score) on recordings whose
notes are known, so a change to `contour.js`, `transcription.js`, `groove.js`, `harmony.js` or `notation.js` can be
measured before and after. It is a development tool: nothing here is served or shipped.

## The clips

- **Synthetic hums** (`hum-<way>-<tune>`, 66 clips): the six public-domain tunes of `tests/fixtures/tunes.mjs`, each
  hummed in eleven ways a person does (plain, flat, sinking, scoops, legato, free time, quick, loose, high, noisy and
  everything at once). They are synthesised, so they show how the code behaves on a known input, not how real
  humming is read.
- **Real singing** (`csd-en<nnn><a|b>`, 86 clips): the first 30 s of each English 4/4 take of the Children's Song
  Dataset (Choi et al. 2020, CC BY-NC-SA 4.0, research use only). The dataset is never in this repository: download it
  yourself and pass its folder with `--csd`. Songs 1 to 20 are the set `csd-dev`; the rest are `csd-test`, held out:
  tune on `csd-dev` and the hums only, and read `csd-test` once, at the end. One trained singer singing words: it
  says nothing about untrained voices, humming, phones' microphones or rooms.

## Running it

`OUT` is a folder outside the repository (the clips and the model's outputs take about 2 GB).

```bash
node tools/hum-bench/clips.mjs --out "$OUT" --csd <CSD/english>      # the clips and their true notes
.venv/bin/python tools/hum-bench/model.py --out "$OUT"               # Basic Pitch in headless Chromium, once per clip
node tools/hum-bench/bench.mjs --out "$OUT" --sets hum-,csd-dev --save before
node tools/hum-bench/bench.mjs --out "$OUT" --sets hum-,csd-dev --against before
```

`model.py` runs the vendored model the studio runs, in the browser, and keeps its outputs, each with the SHA-256 of
the WAV it was made from (`wav`), so a clip made again under its name, or one whose output is not whole (the checks `bench.mjs` makes), is run again and `bench.mjs` runs the
rest of the path in Node in seconds: `transcription.js` `melodyFromModel` (what Transcribe writes), `groove.js`
`estimateTempo` and `quantizeProject`, `harmony.js` `detectKey`, `notation.js` `partMeasures`. `--sets` names sets by
the start of a clip's `set` (`hum-`, `hum-scoops`, `csd-dev`) and without it `hum-,csd-dev` are read; the held-out
takes are scored only when `csd-test` itself is named (`csd-` does not reach them); a chosen clip with no model output
stops the run unless `--partial` is given, and one whose model output is not as long as its frames, has no length in
time, has another number of frames than that length gives, or is of another recording than the WAV now in `clips/`
(or names none) always stops it, saying to run the model on it again; `--against` prints a change only for a set that
has the same clips as the saved run, each with the same truth file, recording and model output, all three known by
their SHA-256 (a run saved before the benchmark kept those shows no change: save it again); `--sung '{"strike":null}'` passes
`contour.js` `sungNotes` options (that one turns HUM.1's strike rule off); `--tuning null` reads every take against concert pitch (HUM.3 off) and
`--tuning '{"margin":0.1}'` passes `contour.js` `takeTuning` options; `--clip <name>` prints one clip.

## What is measured (`score.mjs`, tested by `tests/humbench.test.mjs`)

- **Notes**: `mir_eval.transcription`'s measures. COn: onset within 50 ms. COnP: and pitch within half a semitone.
  COnPOff: and offset within the larger of 50 ms and 20% of the note. Precision, recall and F per clip, averaged
  over clips. Errors per 100 true notes by kind (semitone, octave, other pitch, merged, early, late, missed; split
  and extra for transcribed notes).
- **Tempo**: found with no count-in, right within 4%, or at double or half speed.
- **Key**: right, or relative, a fifth away or parallel. The sung takes have no key of their own: theirs is the key
  the true notes give.
- **Score**: the melody written by `notation.js` after the guided flow's default lining-up, against the tune's
  score written the same way: F of notes with the right start and pitch on the sixteenth grid (`on`), with the right
  length too (`len`), how often the bar lines are in the wrong place, and symbols written per symbol in the tune's
  score. "timed" uses the take's true tempo (as after a count-in), "free" the tempo found.
