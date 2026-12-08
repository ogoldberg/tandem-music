"""HUM.0: which benchmark clips tools/hum-bench/model.py runs the model on again."""
import hashlib
import importlib.util
import json
import pathlib
import sys

import pytest

MODEL = pathlib.Path(__file__).resolve().parents[1] / "tools" / "hum-bench" / "model.py"


@pytest.fixture()
def model():
    spec = importlib.util.spec_from_file_location("hum_bench_model", MODEL)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# A whole output: 100 rows of 440 floats for 1.16 s of audio, as the model gives.
FRAMES, SECONDS, WHOLE = 100, 1.16, bytes(100 * 440 * 4)


def folders(tmp_path, wav=b"RIFF one take"):
    clips, out = tmp_path / "clips", tmp_path / "model"
    clips.mkdir()
    out.mkdir()
    (clips / "a.wav").write_bytes(wav)
    return clips, out


def test_a_clip_is_skipped_only_while_its_output_is_of_the_wav_in_clips(model, tmp_path):
    clips, out = folders(tmp_path)
    assert not model.is_current(clips, out, "a")
    (out / "a.f32").write_bytes(b"")
    assert not model.is_current(clips, out, "a")
    digest = hashlib.sha256(b"RIFF one take").hexdigest()
    (out / "a.json").write_text(json.dumps({"frames": FRAMES, "duration": SECONDS, "wav": digest}))
    assert not model.is_current(clips, out, "a"), "a zero-byte output is run again"
    (out / "a.f32").write_bytes(WHOLE)
    assert model.is_current(clips, out, "a")
    # The clip made again under its name (clips.mjs --seconds): the output is the old recording's.
    (clips / "a.wav").write_bytes(b"RIFF another take")
    assert not model.is_current(clips, out, "a")


@pytest.mark.parametrize("text", ['{"frames": 0, "duration": 1.0}', "[]", "not json", '{"wav": null}'])
def test_an_output_that_does_not_name_its_recording_is_run_again(model, tmp_path, text):
    clips, out = folders(tmp_path)
    (out / "a.f32").write_bytes(b"")
    (out / "a.json").write_text(text)
    assert not model.is_current(clips, out, "a")


@pytest.mark.parametrize("info, size", [
    ({"frames": FRAMES, "duration": SECONDS}, 0),                    # cut short
    ({"frames": FRAMES, "duration": SECONDS}, len(WHOLE) + 4),       # another length
    ({"frames": 0, "duration": SECONDS}, 0),                         # nothing kept
    ({"frames": -1, "duration": SECONDS}, len(WHOLE)),
    ({"frames": 100.0, "duration": SECONDS}, len(WHOLE)),
    ({"frames": True, "duration": SECONDS}, 440 * 4),
    ({"duration": SECONDS}, len(WHOLE)),
    ({"frames": FRAMES}, len(WHOLE)),                                # no length in time
    ({"frames": FRAMES, "duration": None}, len(WHOLE)),
    ({"frames": FRAMES, "duration": 0}, len(WHOLE)),
    ({"frames": FRAMES, "duration": -1}, len(WHOLE)),
    ({"frames": FRAMES, "duration": "1.16"}, len(WHOLE)),
    ({"frames": FRAMES, "duration": float("nan")}, len(WHOLE)),
    ({"frames": FRAMES, "duration": 30}, len(WHOLE)),                # not that length's frames
    ({"frames": FRAMES, "duration": 0.2}, len(WHOLE)),
])
def test_an_output_the_benchmark_would_refuse_is_run_again(model, tmp_path, info, size):
    # bench.mjs refuses these and says to run the model again: running it again must not skip them.
    clips, out = folders(tmp_path)
    (out / "a.f32").write_bytes(bytes(size))
    (out / "a.json").write_text(json.dumps({**info, "wav": hashlib.sha256(b"RIFF one take").hexdigest()}))
    assert not model.is_current(clips, out, "a")


@pytest.mark.parametrize("frames, seconds", [(1325, 15.409083), (3444, 40.05275)])
def test_the_models_own_frame_counts_are_kept(model, tmp_path, frames, seconds):
    clips, out = folders(tmp_path)
    (out / "a.f32").write_bytes(bytes(frames * 440 * 4))
    (out / "a.json").write_text(json.dumps({"frames": frames, "duration": seconds, "wav": hashlib.sha256(b"RIFF one take").hexdigest()}))
    assert model.is_current(clips, out, "a")


def test_nothing_to_run_is_reported_without_a_browser(model, tmp_path, monkeypatch, capsys):
    clips, out = folders(tmp_path)
    (out / "a.f32").write_bytes(WHOLE)
    (out / "a.json").write_text(json.dumps({"frames": FRAMES, "duration": SECONDS, "wav": hashlib.sha256(b"RIFF one take").hexdigest()}))
    monkeypatch.setattr(sys, "argv", ["model.py", "--out", str(tmp_path)])
    model.main()
    assert "1 clips, 0 to run" in capsys.readouterr().out
    (clips / "a.wav").write_bytes(b"RIFF another take")
    monkeypatch.setattr(model, "free_port", lambda: (_ for _ in ()).throw(RuntimeError("would run the model")))
    with pytest.raises((RuntimeError, ImportError)):
        model.main()
    assert "1 clips, 1 to run" in capsys.readouterr().out
