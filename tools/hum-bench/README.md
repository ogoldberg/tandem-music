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
- **Untrained singing and humming** (`molina-<name>`, 38 takes): Molina et al.'s cross-annotated recordings of
  children and adults. The annotations give onset, offset and fractional MIDI pitch for each sung note. The first
  9 child, 8 adult male and 7 adult female takes by name are `molina-dev` (24 takes). The remaining 14 are held out
  as `molina-test` for the final evaluation. [University of Málaga dataset record](https://hdl.handle.net/10630/28486)

  Download the Molina dataset yourself for a local, non-commercial benchmark and keep its audio and annotations out
  of the repository. The repository record lists CC BY-NC-ND 4.0, and the dataset's Readme permits free non-commercial
  use only and prohibits redistribution and modification. The adults' recordings come from MTG-QBH, which permits
  internal non-commercial use only and prohibits redistribution or modification. The importer copies the WAVs byte
  for byte and keeps the original annotation files untouched. Share only aggregate scores.
  [MTG-QBH conditions of use](https://www.upf.edu/web/mtg/mtg-qbh)

## Running it

`OUT` is a folder outside the repository (the clips and the model's outputs take about 2 GB).

```bash
node tools/hum-bench/clips.mjs --out "$OUT" --csd <CSD/english>      # the clips and their true notes
.venv/bin/python tools/hum-bench/model.py --out "$OUT"               # Basic Pitch in headless Chromium, once per clip
node tools/hum-bench/bench.mjs --out "$OUT" --sets hum-,csd-dev --save before
node tools/hum-bench/bench.mjs --out "$OUT" --sets hum-,csd-dev --against before
```

For Molina, set `MOLINA` to the downloaded `ATIC_DataBase_Singing` directory.

```bash
node tools/hum-bench/clips.mjs --out "$OUT" --molina "$MOLINA"
.venv/bin/python tools/hum-bench/model.py --out "$OUT" --only molina-
node tools/hum-bench/bench.mjs --out "$OUT" --sets molina-dev
```

`model.py --only molina-` runs the model on every Molina clip, the held-out `molina-test` takes too (its `--only` is a
name prefix, and the two sets share their prefixes); only `bench.mjs --sets molina-test` scores them, so they stay
unscored until then.

`model.py` runs the vendored model the studio runs, in the browser, and keeps its outputs, each with the SHA-256 of
the WAV it was made from (`wav`), so a clip made again under its name, or one whose output is not whole (the checks `bench.mjs` makes), is run again and `bench.mjs` runs the
rest of the path in Node in seconds: `transcription.js` `melodyFromModel` (what Transcribe writes), `groove.js`
`estimateTempo` and `quantizeProject`, `harmony.js` `detectKey`, `notation.js` `partMeasures`. `--sets` names sets by
the start of a clip's `set` (`hum-`, `hum-scoops`, `csd-dev`) and without it `hum-,csd-dev` are read.
Each held-out set (`csd-test` or `molina-test`) is scored only when named exactly in `--sets`. A chosen clip with no model output
stops the run unless `--partial` is given, and one whose model output is not as long as its frames, has no length in
time, has another number of frames than that length gives, or is of another recording than the WAV now in `clips/`
(or names none) always stops it, saying to run the model on it again; a `--save` run in which a set named in `--sets`
scores no clip (say after an import left its takes out), even while the other sets score, or that scores no clip at all,
stops naming those sets and leaves a result saved under that name as it was; `--against` prints a change only for a set that
has the same clips as the saved run, each with the same truth file, recording and model output, all three known by
their SHA-256 (a run saved before the benchmark kept those shows no change: save it again); `--sung '{"strike":null}'` passes
`contour.js` `sungNotes` options (that one turns HUM.1's strike rule off); `--tuning null` reads every take against concert pitch (HUM.3 off) and
`--tuning '{"margin":0.1}'` passes `contour.js` `takeTuning` options; `--clip <name>` prints one clip.

## What is measured (`score.mjs`, tested by `tests/humbench.test.mjs`)

- **Notes**: `mir_eval.transcription`'s measures. COn: onset within 50 ms. COnP: and pitch within half a semitone.
  COnPOff: and offset within the larger of 50 ms and 20% of the note. Precision, recall and F per clip, averaged
  over clips. Errors per 100 true notes by kind (semitone, octave, other pitch, merged, early, late, missed; split
  and extra for transcribed notes).
- **Molina errors**: per 100 true notes, OBOn is wrong onset only, OBP is wrong pitch only, and OBOff is wrong
  offset only. The report uses the same note tolerances and one-to-one matching within each kind.
  [Molina et al., ISMIR 2014, §3.2.4](https://archives.ismir.net/ismir2014/paper/000298.pdf)
  The paper defines each kind on its own: for each, it matches true notes to transcribed notes one to one on that
  kind's two conditions, then removes the true notes tagged COnPOff. It does not say that a transcribed note used in
  one kind is unavailable to another. `score.mjs` `molinaErrors` follows that reading: each kind is matched
  separately, so one transcribed note can count in two kinds against two different true notes (for example, OBP
  against one and OBOff against another, when two true notes of different pitch start within 50 ms). It differs from
  the paper in one way: it leaves out both notes of every COnPOff pair before matching, so a transcribed note that is
  already correct is never counted against another true note.
- **Tempo**: found with no count-in, right within 4%, or at double or half speed.
- **Key**: right, or relative, a fifth away or parallel. The sung takes have no key of their own: theirs is the key
  the true notes give.
- **Score**: the melody written by `notation.js` after the guided flow's default lining-up, against the tune's
  score written the same way: F of notes with the right start and pitch on the sixteenth grid (`on`), with the right
  length too (`len`), how often the bar lines are in the wrong place, and symbols written per symbol in the tune's
  score. "timed" uses the take's true tempo (as after a count-in), "free" the tempo found.

Molina takes contribute to the note, error and key measures. Tempo and written-score cells show `-` when a set
has no references for those measures.
