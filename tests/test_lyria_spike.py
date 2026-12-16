"""LYRIA.0: the spike's reference clip, its measures and its reading of the API's answer (tools/lyria-spike/spike.py).

These check the measurement, not the model: Lyria 4 runs only through the spike's own commands.
"""
import base64
import importlib.util
import pathlib

import numpy as np

REPO = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("lyria_spike", REPO / "tools" / "lyria-spike" / "spike.py")
spike = importlib.util.module_from_spec(spec)
spec.loader.exec_module(spike)

SECONDS = 20.0


def test_the_reference_is_the_fixtures_notes_and_reads_back_as_a_wav():
    notes = spike.mrt.fixture_notes()
    y = spike.render(notes, SECONDS)
    assert len(y) == SECONDS * spike.RATE and abs(np.max(np.abs(y)) - 10 ** (-3 / 20)) < 1e-9
    back, rate = spike.read_wav(spike.wav_bytes(y))
    assert rate == spike.RATE and back.shape == (len(y), 2)
    assert np.max(np.abs(back[:, 0] - y)) <= 1.5 / 32767


def test_a_clip_behind_an_intro_is_found_and_matches_its_own_notes_not_the_others():
    notes = spike.mrt.fixture_notes()
    own, other = (spike.mrt.piano_roll(notes, SECONDS, s) for s in (0, 6))
    ref = spike.render(notes, SECONDS)
    intro = spike.render(notes, 3.0, 3) * 0.5  # something else first, as a generated intro might be
    result = np.concatenate([intro, ref, np.zeros(spike.RATE)])
    start = spike.clip_start(result, own)
    assert abs(start - 3 * spike.FRAME_RATE) <= 1
    part = result[start * spike.HOP:start * spike.HOP + len(ref)]
    mine, theirs, late = spike.mrt.scores(part, [own, other, np.roll(own, spike.mrt.LATE_FRAMES, axis=0)])
    assert mine["frame_match_best"] > 0.8 and mine["best_lag_ms"] <= 40
    assert theirs["frame_match_best"] < 0.4 and late["frame_match_lag0"] < mine["frame_match_lag0"] - 0.3
    assert spike.waveform_share(result, ref, start) > 0.95
    assert spike.waveform_share(spike.render(notes, SECONDS + 4, 6), ref, 0) < 0.3


def test_the_request_sends_the_clip_and_asks_for_a_wav():
    body = spike.request_body(b"RIFF1234", "words")
    parts = body["contents"][0]["parts"]
    assert parts[0]["inline_data"] == {"mime_type": "audio/wav", "data": base64.b64encode(b"RIFF1234").decode()}
    assert parts[1] == {"text": "words"}
    assert body["generationConfig"]["responseFormat"]["audio"]["mimeType"] == "AUDIO_WAV"


def test_the_answer_gives_the_audio_the_text_and_a_block():
    wav = spike.wav_bytes(np.zeros(480))
    data = {"candidates": [{"finishReason": "STOP", "content": {"parts": [
        {"text": "[Verse] ..."}, {"inlineData": {"mimeType": "audio/wav", "data": base64.b64encode(wav).decode()},
                                  "thoughtSignature": "x"}]}}]}
    assert spike.parse(data) == (wav, "audio/wav", ["[Verse] ..."], None)
    assert spike.parse({"promptFeedback": {"blockReason": "PROHIBITED_CONTENT"}}) == (None, None, [], "PROHIBITED_CONTENT")
