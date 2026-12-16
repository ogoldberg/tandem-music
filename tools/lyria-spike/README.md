# LYRIA.0 spike: Lyria 4 as a band around the project's notes

Measures whether Google's Lyria 4 (Gemini API `lyria-4`, paid tier, $0.10 a returned song) builds a band that follows a Tandem project's own notes. Results and verdict: `docs/AUDIO.md` (Lyria 4).

The key comes from `GEMINI_API_KEY` in the environment, read at run time and never written anywhere. Each `run` is two paid calls.

```bash
# The reference clips only (no network)
.venv/bin/python -I tools/lyria-spike/spike.py render --out <dir>

# Two calls: the fixture's notes and the same notes a tritone up, scored with MRT.0's measures
.venv/bin/python -I tools/lyria-spike/spike.py run --out <dir> --mode arrange --tag pop
.venv/bin/python -I tools/lyria-spike/spike.py run --out <dir> --mode arrange --style "acoustic folk with guitar and upright bass" --tag folk
.venv/bin/python -I tools/lyria-spike/spike.py run --out <dir> --mode style --tag pop

# Score the saved WAVs again (no network): rewrites each results-*.json in <dir>
.venv/bin/python -I tools/lyria-spike/spike.py score --out <dir>

# One call: does the API refuse a voice clip?
.venv/bin/python -I tools/lyria-spike/spike.py vocal --clip <wav>
```

`run` writes `results-<mode>-<tag>.json` and `lyria4-<mode>-<tag>-shift{0,6}.wav` into `<dir>`, and exits nonzero (after writing the results file) unless both calls returned a WAV that was scored. Each result is scored from zero (`fixed`) and from the start where the clip best matches its own notes (`aligned`, with `covers`, the share of the reference that stretch holds). The measures (frame match, profile cosine, the tritone and two-bars-late controls) come from `tools/mrt-spike/spike.py`; `tests/test_lyria_spike.py` checks the reference's pitches, the clip start, both scorings, the waveform share to the sample, the request shape and that a failed call fails the run, without the network.
