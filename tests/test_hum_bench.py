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
    (out / "a.json").write_text(json.dumps({"frames": 0, "duration": 1.0, "wav": digest}))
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


def test_nothing_to_run_is_reported_without_a_browser(model, tmp_path, monkeypatch, capsys):
    clips, out = folders(tmp_path)
    (out / "a.f32").write_bytes(b"")
    (out / "a.json").write_text(json.dumps({"wav": hashlib.sha256(b"RIFF one take").hexdigest()}))
    monkeypatch.setattr(sys, "argv", ["model.py", "--out", str(tmp_path)])
    model.main()
    assert "1 clips, 0 to run" in capsys.readouterr().out
    (clips / "a.wav").write_bytes(b"RIFF another take")
    monkeypatch.setattr(model, "free_port", lambda: (_ for _ in ()).throw(RuntimeError("would run the model")))
    with pytest.raises((RuntimeError, ImportError)):
        model.main()
    assert "1 clips, 1 to run" in capsys.readouterr().out
