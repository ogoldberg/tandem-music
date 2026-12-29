"""DESK.3: projects as folders on disk in the Mac app (tandem_desktop/projects.py).

The page and the local server pass a project as the Tandem file of bundle.js (a zip); on disk it is
the same files as a folder. These tests cover the folder format, the two routes behind the launch
secret, and the native dialogs through a stand-in for pywebview's window."""
import asyncio
import errno
import hashlib
import io
import json
import os
import socket
import sys
import wave
import zipfile
from pathlib import Path

import httpx
import pytest

import tandem_desktop as desk
from tandem_desktop import projects as pj

PORT = 47999
SECRET = "s" * 43


def wav_bytes(seconds=0.1, rate=8000):
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate)
        w.writeframes(b"\x01\x00" * int(seconds * rate))
    return out.getvalue()


PROJECT = {"format": "tandem-project", "version": 1, "bpm": 96, "instrument": "piano", "melody_locked": True,
           "notes": [{"m": 60, "t": 0, "d": 0.5}], "drums": [{"k": "kick", "t": 0}], "harmony": [], "harmony_instrument": "piano"}


def bundle(files=None, *, meta=None, project=PROJECT, compress=zipfile.ZIP_STORED):
    """A zip like bundle.js writeBundle makes: #214 review round 10, tandem.json says when it holds conversation.json."""
    out = io.BytesIO()
    files = files if files is not None else {"original.wav": wav_bytes()}
    if meta is None:
        meta = {"format": "tandem-bundle", "version": 1, "name": "Song", "savedAt": 1700000000000,
                **({"conversation": True} if "conversation.json" in files else {})}
    with zipfile.ZipFile(out, "w", compress) as z:
        z.writestr("tandem.json", json.dumps(meta))
        if project is not None:
            z.writestr("project.json", json.dumps(project, indent=2))  # JSON.stringify(project, null, 2)
        for name, data in files.items():
            z.writestr(name, data)
    return out.getvalue()


def zip_names(data):
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        return {i.filename: z.read(i.filename) for i in z.infolist()}


def hidden_holds(folder, data):
    """Whether every hidden file in the folder is a hold of Tandem's old credits holding `data`; the list of them."""
    hidden = [p for p in folder.iterdir() if p.name.startswith(".")]
    assert all(p.name.startswith(".made.txt.") and p.name.endswith(".hold") and p.read_bytes() == data for p in hidden), hidden
    return hidden


def to_hold(handle):
    """Whether pj._move_new(path, ...) is about to give the file open as handle its hidden hold name (#198 review round
    27: Tandem's old credits go from their aside name to their hold in one move, not a hard link and an unlink)."""
    def check(path):
        try:
            there = os.lstat(path)
        except OSError:
            return False
        mine = os.fstat(handle.fileno())
        return (there.st_dev, there.st_ino) == (mine.st_dev, mine.st_ino) and Path(path).name.endswith(".aside")

    return check


def unlinks_of(handle, links):
    """Whether os.unlink(path) is about to remove a name of the file open as handle while it has `links` names (2: the
    first of Tandem's two names for its old credits; 1: the last). #198 review round 25: Tandem moves a file to a private
    name before it unlinks it, so tests find the file by inode, not by name."""
    def check(path):
        try:
            there = os.lstat(path)
        except OSError:
            return False
        mine = os.fstat(handle.fileno())
        return (there.st_dev, there.st_ino) == (mine.st_dev, mine.st_ino) and there.st_nlink == links

    return check



# The folder format

def test_a_bundle_becomes_a_folder_and_the_folder_becomes_the_same_bundle(tmp_path):
    recs = {"original.wav": wav_bytes(0.2), "polished.wav": wav_bytes(0.3), "tuned.wav": wav_bytes(0.4)}
    files = pj.files_from_bundle(bundle(recs))
    folder = tmp_path / "My song"
    folder.mkdir()
    pj.write_folder(folder, files)
    assert sorted(p.name for p in folder.iterdir()) == ["original.wav", "polished.wav", "project.json", "tandem.json", "tuned.wav"]
    for name, data in recs.items():
        assert (folder / name).read_bytes() == data
    assert json.loads((folder / "project.json").read_text())["notes"] == PROJECT["notes"]
    back = zip_names(pj.bundle_from_files(pj.read_folder(folder)))
    assert {k: v for k, v in back.items() if k.endswith(".wav")} == recs
    assert json.loads(back["project.json"]) == PROJECT
    meta = json.loads(back["tandem.json"])
    # The folder's name is the project's name; the time it was saved is kept.
    assert meta == {"format": "tandem-bundle", "version": 1, "name": "My song", "savedAt": 1700000000000}


def test_a_separated_recording_keeps_its_vocal_and_music_in_the_folder(tmp_path):
    """SEP.1: the separated vocal and accompaniment are recordings of the folder too."""
    recs = {"original.wav": wav_bytes(0.2), "vocal.wav": wav_bytes(0.3), "accompaniment.wav": wav_bytes(0.4)}
    folder = tmp_path / "Along"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle(recs)))
    assert sorted(p.name for p in folder.iterdir()) == ["accompaniment.wav", "original.wav", "project.json", "tandem.json", "vocal.wav"]
    back = zip_names(pj.bundle_from_files(pj.read_folder(folder)))
    assert {k: v for k, v in back.items() if k.endswith(".wav")} == recs


def test_a_sung_harmony_is_a_recording_of_the_folder_too(tmp_path):
    """HARM.3: the take sung on the harmony voice is kept as harmony-voice-sung.wav."""
    recs = {"original.wav": wav_bytes(0.2), "harmony-voice-sung.wav": wav_bytes(0.3)}
    folder = tmp_path / "Thirds"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle(recs)))
    assert sorted(p.name for p in folder.iterdir()) == ["harmony-voice-sung.wav", "original.wav", "project.json", "tandem.json"]
    back = zip_names(pj.bundle_from_files(pj.read_folder(folder)))
    assert {k: v for k, v in back.items() if k.endswith(".wav")} == recs


def test_each_recorded_layer_is_a_recording_of_the_folder_and_a_removed_one_goes(tmp_path):
    """TRACK.1: each layer the project lists is kept as layer-<id>.wav; saving again without one removes its file
    and leaves files that only look alike alone."""
    layered = {**PROJECT, "layers": [{"id": "harm1", "name": "Layer 2", "seconds": 0.3, "into": "harmony"}, {"id": "beat1", "name": "Layer 3", "seconds": 0.4}]}
    recs = {"original.wav": wav_bytes(0.2), "layer-harm1.wav": wav_bytes(0.3), "layer-beat1.wav": wav_bytes(0.4)}
    folder = tmp_path / "Layers"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle(recs, project=layered)))
    assert sorted(p.name for p in folder.iterdir()) == ["layer-beat1.wav", "layer-harm1.wav", "original.wav", "project.json", "tandem.json"]
    back = zip_names(pj.bundle_from_files(pj.read_folder(folder)))
    assert {k: v for k, v in back.items() if k.endswith(".wav")} == recs
    assert json.loads(back["project.json"])["layers"] == layered["layers"]
    (folder / "layer-notes.txt").write_text("mine")
    one = {**PROJECT, "layers": layered["layers"][:1]}
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": recs["original.wav"], "layer-harm1.wav": recs["layer-harm1.wav"]}, project=one)))
    assert sorted(p.name for p in folder.iterdir()) == ["layer-harm1.wav", "layer-notes.txt", "original.wav", "project.json", "tandem.json"]


def test_layer_files_are_checked_like_the_other_recordings():
    for name in ("layer-ABC.wav", "layer-.wav", "layer-x.mp3", "layers/layer-x.wav"):
        with pytest.raises(pj.ProjectError):
            pj.files_from_bundle(bundle({"original.wav": wav_bytes(), name: wav_bytes()}))
    with pytest.raises(pj.ProjectError, match="not a WAV"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "layer-x.wav": b"not audio"}))
    with pytest.raises(pj.ProjectError, match="at most 8"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **{f"layer-l{i}.wav": wav_bytes() for i in range(9)}}))


def test_each_kept_take_is_a_recording_of_the_folder_and_a_removed_one_goes(tmp_path):
    """TAKE.1: each take the project keeps is take-<id>.wav beside original.wav (the comp); saving again without
    one removes its file, and only that."""
    takes = {"list": [{"id": "first", "name": "Take 1", "seconds": 0.2}, {"id": "second", "name": "Take 2", "seconds": 0.3}],
             "comp": [{"take": "second", "from": 0, "to": 0.3}]}
    kept = {**PROJECT, "takes": takes}
    recs = {"original.wav": wav_bytes(0.3), "take-first.wav": wav_bytes(0.2), "take-second.wav": wav_bytes(0.3)}
    folder = tmp_path / "Comped"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle(recs, project=kept)))
    assert sorted(p.name for p in folder.iterdir()) == ["original.wav", "project.json", "take-first.wav", "take-second.wav", "tandem.json"]
    back = pj.read_folder(folder)
    assert back["take-first.wav"] == recs["take-first.wav"]
    assert json.loads(back["project.json"])["takes"] == takes
    assert "take-second.wav" in zipfile.ZipFile(io.BytesIO(pj.bundle_from_files(back))).namelist()
    (folder / "take-notes.txt").write_text("mine")
    one = {**PROJECT, "takes": {"list": takes["list"][1:], "comp": takes["comp"]}}
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": recs["original.wav"], "take-second.wav": recs["take-second.wav"]}, project=one)))
    assert sorted(p.name for p in folder.iterdir()) == ["original.wav", "project.json", "take-notes.txt", "take-second.wav", "tandem.json"]


def test_take_files_are_checked_like_the_other_recordings():
    for name in ("take-ABC.wav", "take-.wav", "take-x.mp3", "takes/take-x.wav"):
        with pytest.raises(pj.ProjectError):
            pj.files_from_bundle(bundle({"original.wav": wav_bytes(), name: wav_bytes()}))
    with pytest.raises(pj.ProjectError, match="not a WAV"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "take-x.wav": b"not audio"}))
    with pytest.raises(pj.ProjectError, match="at most 8 take"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **{f"take-t{i}.wav": wav_bytes() for i in range(9)}}))


def test_the_folder_is_plain_files_a_person_can_read(tmp_path):
    folder = tmp_path / "Plain"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle()))
    # project.json is kept as the studio wrote it (indented, like Save project), so it reads well in a synced folder.
    assert (folder / "project.json").read_text().startswith('{\n  "format": "tandem-project"')
    with wave.open(str(folder / "original.wav")) as w:
        assert w.getframerate() == 8000


def test_saving_again_replaces_the_recordings_and_drops_the_ones_no_longer_there(tmp_path):
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "tuned.wav": wav_bytes(0.5)})))
    (folder / "notes.txt").write_text("mine")
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(0.7)})))
    assert not (folder / "tuned.wav").exists()
    assert (folder / "original.wav").read_bytes() == wav_bytes(0.7)
    # Files that are not Tandem's are never touched, and no temporary files are left.
    assert (folder / "notes.txt").read_text() == "mine"
    assert sorted(p.name for p in folder.iterdir()) == ["notes.txt", "original.wav", "project.json", "tandem.json"]


def test_a_project_without_a_recording_is_a_folder_with_only_the_project(tmp_path):
    folder = tmp_path / "Notes only"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({})))
    assert sorted(p.name for p in folder.iterdir()) == ["project.json", "tandem.json"]
    assert "original.wav" not in zip_names(pj.bundle_from_files(pj.read_folder(folder)))


def test_a_folder_without_tandem_json_opens_named_after_the_folder(tmp_path):
    folder = tmp_path / "From Finder"
    folder.mkdir()
    (folder / "project.json").write_text(json.dumps(PROJECT))
    (folder / "original.wav").write_bytes(wav_bytes())
    meta = json.loads(pj.read_folder(folder)["tandem.json"])
    assert meta["name"] == "From Finder" and meta["savedAt"] is None


def test_a_deflated_bundle_is_read_too():
    files = pj.files_from_bundle(bundle(compress=zipfile.ZIP_DEFLATED))
    assert files["original.wav"] == wav_bytes()


@pytest.mark.parametrize("make, message", [
    (lambda: b"not a zip", "not a Tandem"),
    (lambda: bundle(project=None), "no project.json"),
    (lambda: bundle(project={"notes": []}), "not a Tandem project"),
    (lambda: bundle(project=[1]), "not a Tandem project"),
    (lambda: bundle({"original.wav": b"RIFF....WAVX"}), "original.wav is not a WAV"),
    (lambda: bundle({"../escape.wav": wav_bytes()}), "../escape.wav"),
    (lambda: bundle({"Song/original.wav": wav_bytes()}), "Song/original.wav"),
    (lambda: bundle({"run.sh": b"#!/bin/sh"}), "run.sh"),
    (lambda: bundle({"../made.txt": b"credits"}), "../made.txt"),
    (lambda: bundle({"other/made.txt": b"credits"}), "other/made.txt"),
    (lambda: bundle({"made.txt.bak": b"credits"}), "made.txt.bak"),
    (lambda: bundle(meta=[]), "tandem.json"),
    (lambda: bundle({"polished.wav": wav_bytes()}), "polished.wav without original.wav"),
    (lambda: bundle({"tuned.wav": wav_bytes()}), "tuned.wav without original.wav"),
])
def test_anything_but_a_tandem_project_is_refused(make, message):
    with pytest.raises(pj.ProjectError, match=message.replace(".", r"\.").replace("/", "/")):
        pj.files_from_bundle(make())


def test_an_oversized_bundle_is_refused_before_it_is_read(monkeypatch):
    monkeypatch.setattr(pj, "MAX_BYTES", 1000)
    with pytest.raises(pj.ProjectError, match="too large"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(1)}))


def test_an_oversized_folder_is_refused(monkeypatch, tmp_path):
    (tmp_path / "project.json").write_text(json.dumps(PROJECT))
    (tmp_path / "original.wav").write_bytes(wav_bytes(1))
    monkeypatch.setattr(pj, "MAX_BYTES", 1000)
    with pytest.raises(pj.ProjectError, match="too large to open"):
        pj.read_folder(tmp_path)


def test_a_folder_that_is_not_a_project_is_refused(tmp_path):
    with pytest.raises(pj.ProjectError, match="no project.json"):
        pj.read_folder(tmp_path)
    (tmp_path / "project.json").write_text("{broken")
    with pytest.raises(pj.ProjectError, match="project.json"):
        pj.read_folder(tmp_path)


def test_a_recording_still_in_icloud_is_named_instead_of_silently_left_out(tmp_path):
    (tmp_path / "project.json").write_text(json.dumps(PROJECT))
    (tmp_path / ".original.wav.icloud").write_bytes(b"placeholder")
    with pytest.raises(pj.ProjectError, match="original.wav is still in iCloud"):
        pj.read_folder(tmp_path)


@pytest.mark.parametrize("name", ["project.json", "original.wav", "tandem.json"])
def test_a_link_in_place_of_a_project_file_is_refused(tmp_path, name):
    """#61: a folder's files are read only when they are plain files in it, never through a link,
    even when the link points at a valid file elsewhere or at nothing."""
    folder, elsewhere = tmp_path / "Song", tmp_path / "elsewhere"
    folder.mkdir(); elsewhere.mkdir()
    (folder / "project.json").write_text(json.dumps(PROJECT))
    (folder / "original.wav").write_bytes(wav_bytes())
    target = elsewhere / name
    target.write_bytes((folder / name).read_bytes() if (folder / name).exists() else json.dumps({"format": "tandem-bundle", "version": 1}).encode())
    (folder / name).unlink(missing_ok=True)
    (folder / name).symlink_to(target)
    with pytest.raises(pj.ProjectError, match=f"{name} in Song is a link"):
        pj.read_folder(folder)
    target.unlink()
    with pytest.raises(pj.ProjectError, match=f"{name} in Song is a link"):
        pj.read_folder(folder)


@pytest.mark.parametrize("name", ["project.json", "original.wav"])
def test_a_link_swapped_in_after_the_check_is_still_not_followed(tmp_path, monkeypatch, name):
    """#64: each file is opened with O_NOFOLLOW and checked on the open descriptor, so a link that
    appears between a check and the read is refused too. The race is played by a check that misses it."""
    folder, elsewhere = tmp_path / "Song", tmp_path / "elsewhere"
    folder.mkdir(); elsewhere.mkdir()
    (folder / "project.json").write_text(json.dumps(PROJECT))
    (folder / "original.wav").write_bytes(wav_bytes())
    target = elsewhere / name
    target.write_bytes((folder / name).read_bytes())
    (folder / name).unlink()
    (folder / name).symlink_to(target)
    monkeypatch.setattr(pj.Path, "is_symlink", lambda self: False)
    with pytest.raises(pj.ProjectError, match=f"{name} in Song is a link"):
        pj.read_folder(folder)


@pytest.mark.parametrize("make", ["fifo", "folder"])
def test_something_else_in_place_of_a_recording_is_refused_without_blocking(tmp_path, make):
    import os
    (tmp_path / "project.json").write_text(json.dumps(PROJECT))
    if make == "fifo":
        os.mkfifo(tmp_path / "original.wav")
    else:
        (tmp_path / "original.wav").mkdir()
    with pytest.raises(pj.ProjectError, match="original.wav in .* is not a file"):
        pj.read_folder(tmp_path)


def test_saving_into_a_folder_that_holds_other_things_is_refused(tmp_path):
    (tmp_path / "taxes.pdf").write_text("x")
    with pytest.raises(pj.ProjectError, match="not a Tandem project folder"):
        pj.prepare_save_folder(tmp_path)
    a_file = tmp_path / "taxes.pdf"
    with pytest.raises(pj.ProjectError, match="is a file"):
        pj.prepare_save_folder(a_file)
    new = tmp_path / "New song"
    assert pj.prepare_save_folder(new) == new and new.is_dir()
    empty = tmp_path / "Empty"
    empty.mkdir()
    (empty / ".DS_Store").write_bytes(b"")
    assert pj.prepare_save_folder(empty) == empty
    pj.write_folder(new, pj.files_from_bundle(bundle()))
    assert pj.prepare_save_folder(new) == new  # an existing project folder is saved over


@pytest.mark.parametrize("content", ['{"name": "web-app", "targets": {}}', "{broken", '{"notes": [], "drums": [], "format": "other"}'])
def test_another_apps_project_json_does_not_make_a_folder_tandems(tmp_path, content):
    # An Nx, Angular or other tool's project.json must not let a save overwrite it and its folder.
    (tmp_path / "project.json").write_text(content)
    (tmp_path / "original.wav").write_bytes(wav_bytes())
    with pytest.raises(pj.ProjectError, match="not a Tandem project folder"):
        pj.prepare_save_folder(tmp_path)
    assert (tmp_path / "project.json").read_text() == content


# The routes behind the launch secret, with the dialogs stood in for

class FakeDialogs:
    def __init__(self, save=None, folder=None):
        self.save, self.folder, self.calls = save, folder, []

    def choose_save(self, directory, name):
        self.calls.append(("save", directory, name))
        return self.save

    def choose_folder(self, directory):
        self.calls.append(("folder", directory))
        return self.folder


def client(dialogs):
    app = desk.guarded_app(PORT, SECRET, desktop_api=pj.ProjectFolders(dialogs))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://127.0.0.1:{PORT}")


def call(dialogs, method, path, secret=SECRET, **kw):
    headers = {desk.LAUNCH_HEADER: secret} if secret else {}
    async def go():
        async with client(dialogs) as c:
            return await c.request(method, path, headers=headers, **kw)
    return asyncio.run(go())


def test_save_writes_the_folder_the_person_chose_and_open_reads_it_back(tmp_path):
    dialogs = FakeDialogs(save=str(tmp_path / "Chorus idea"), folder=str(tmp_path / "Chorus idea"))
    folders = pj.ProjectFolders(dialogs)
    app = desk.guarded_app(PORT, SECRET, desktop_api=folders)

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://127.0.0.1:{PORT}") as c:
            h = {desk.LAUNCH_HEADER: SECRET}
            saved = await c.post("/api/desktop/project/save", headers=h, content=bundle(), )
            opened = await c.post("/api/desktop/project/open", headers=h)
            return saved, opened
    saved, opened = asyncio.run(go())
    assert saved.status_code == 200, saved.text
    assert saved.json() == {"folder": "Chorus idea", "path": str(tmp_path / "Chorus idea")}
    assert (tmp_path / "Chorus idea" / "original.wav").read_bytes() == wav_bytes()
    assert opened.status_code == 200 and opened.headers["content-type"] == "application/zip"
    files = zip_names(opened.content)
    assert files["original.wav"] == wav_bytes() and json.loads(files["tandem.json"])["name"] == "Chorus idea"
    # The save dialog suggested the project's name; the next dialog starts where the last folder is.
    assert dialogs.calls == [("save", "", "Song"), ("folder", str(tmp_path))]


def test_a_cancelled_dialog_writes_and_reads_nothing(tmp_path):
    dialogs = FakeDialogs()
    assert call(dialogs, "POST", "/api/desktop/project/save", content=bundle()).status_code == 204
    assert call(dialogs, "POST", "/api/desktop/project/open").status_code == 204
    assert list(tmp_path.iterdir()) == []


def test_a_project_without_a_name_is_suggested_as_tandem_project(tmp_path):
    dialogs = FakeDialogs()
    call(dialogs, "POST", "/api/desktop/project/save", content=bundle(meta={"format": "tandem-bundle", "version": 1, "name": " / ", "savedAt": None}))
    assert dialogs.calls == [("save", "", "Tandem project")]


def test_a_bad_bundle_is_refused_before_any_dialog_opens(tmp_path):
    dialogs = FakeDialogs(save=str(tmp_path / "x"))
    r = call(dialogs, "POST", "/api/desktop/project/save", content=b"junk")
    assert r.status_code == 400 and "not a Tandem" in r.text
    assert dialogs.calls == [] and not (tmp_path / "x").exists()


def test_problems_with_the_chosen_folder_are_explained(tmp_path):
    (tmp_path / "taxes.pdf").write_text("x")
    r = call(FakeDialogs(save=str(tmp_path)), "POST", "/api/desktop/project/save", content=bundle())
    assert r.status_code == 400 and "not a Tandem project folder" in r.text
    r = call(FakeDialogs(folder=str(tmp_path)), "POST", "/api/desktop/project/open")
    assert r.status_code == 400 and "no project.json" in r.text


def test_the_routes_need_the_launch_secret_and_post(tmp_path):
    dialogs = FakeDialogs(save=str(tmp_path / "x"), folder=str(tmp_path))
    assert call(dialogs, "POST", "/api/desktop/project/save", secret=None, content=bundle()).status_code == 403
    assert call(dialogs, "POST", "/api/desktop/project/open", secret="t" * 43).status_code == 403
    assert call(dialogs, "GET", "/api/desktop/project/open").status_code == 405
    assert call(dialogs, "POST", "/api/desktop/nothing").status_code == 404
    assert dialogs.calls == []


def test_the_hosted_app_has_no_folder_routes():
    from tandem_backend import app

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as c:
            return await c.post("/api/desktop/project/open")
    assert asyncio.run(go()).status_code == 404


def test_a_body_over_the_limit_is_refused(monkeypatch, tmp_path):
    monkeypatch.setattr(pj, "MAX_BYTES", 1000)
    dialogs = FakeDialogs(save=str(tmp_path / "x"))
    r = call(dialogs, "POST", "/api/desktop/project/save", content=bundle({"original.wav": wav_bytes(1)}))
    assert r.status_code == 413 and dialogs.calls == []


def test_a_body_sent_without_its_length_is_cut_off_at_the_limit(monkeypatch, tmp_path):
    monkeypatch.setattr(pj, "MAX_BYTES", 1000)
    dialogs = FakeDialogs(save=str(tmp_path / "x"))
    chunks = [b"\0" * 600, b"\0" * 600, b"\0" * 600]
    sent = []

    async def receive():
        return {"type": "http.request", "body": chunks.pop(0), "more_body": bool(chunks)}

    async def send(message):
        sent.append(message)
    scope = {"type": "http", "method": "POST", "path": pj.SAVE_PATH, "headers": []}
    asyncio.run(pj.ProjectFolders(dialogs)(scope, receive, send))
    assert sent[0]["status"] == 413 and dialogs.calls == []
    assert len(chunks) == 1  # it stopped reading once the limit was passed


def test_only_one_dialog_at_a_time(tmp_path):
    import threading
    entered, release = threading.Event(), threading.Event()

    class Slow(FakeDialogs):
        def choose_folder(self, directory):
            entered.set()
            release.wait(5)
            return None

    app = desk.guarded_app(PORT, SECRET, desktop_api=pj.ProjectFolders(Slow()))

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://127.0.0.1:{PORT}") as c:
            h = {desk.LAUNCH_HEADER: SECRET}
            first = asyncio.create_task(c.post("/api/desktop/project/open", headers=h))
            await asyncio.get_running_loop().run_in_executor(None, entered.wait, 5)
            second = await c.post("/api/desktop/project/open", headers=h)
            release.set()
            return await first, second
    first, second = asyncio.run(go())
    assert first.status_code == 204
    assert second.status_code == 409 and "already open" in second.text


def test_window_dialogs_use_pywebviews_save_and_folder_dialogs():
    class Window:
        def __init__(self, answer):
            self.answer, self.calls = answer, []

        def create_file_dialog(self, kind, directory="", allow_multiple=False, save_filename=""):
            self.calls.append((kind, directory, save_filename))
            return self.answer

    d = pj.WindowDialogs(save_kind=30, folder_kind=20)
    with pytest.raises(pj.ProjectError, match="window"):
        d.choose_folder("")
    d.window = Window("/Users/me/Song")  # the save dialog answers a path
    assert d.choose_save("/Users/me", "Song") == "/Users/me/Song"
    d.window = Window(("/Users/me/Song",))  # the folder dialog answers a tuple (and so might another platform's save dialog)
    assert d.choose_save("/Users/me", "Song") == "/Users/me/Song"
    d.window = Window(("/Users/me/Song",))
    assert d.choose_folder("/Users/me") == "/Users/me/Song"
    assert d.window.calls == [(20, "/Users/me", "")]
    d.window = Window(None)
    assert d.choose_save("", "x") is None and d.choose_folder("") is None


def test_start_server_serves_the_folder_routes(tmp_path):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    secret = desk.new_launch_secret()
    server, thread = desk.start_server(port, secret, desktop_api=pj.ProjectFolders(FakeDialogs(save=str(tmp_path / "Live"))))
    try:
        r = httpx.post(f"http://127.0.0.1:{port}/api/desktop/project/save", content=bundle(), headers={desk.LAUNCH_HEADER: secret})
        assert r.status_code == 200 and (tmp_path / "Live" / "project.json").exists()
    finally:
        desk.stop_server(server, thread)


def test_made_txt_is_written_beside_the_project_and_never_read_back(tmp_path):
    """PROV.1: the studio's Tandem file carries made.txt; the folder keeps it, opening the folder leaves it out (the
    project's own `made` is the record), and a save without it takes the old one away."""
    made = b"Who made each part of this song\n\nMelody: Made by you.\n"
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "made.txt": made})))
    assert (folder / "made.txt").read_bytes() == made
    assert "made.txt" not in zip_names(pj.bundle_from_files(pj.read_folder(folder)))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    assert not (folder / "made.txt").exists()
    with pytest.raises(pj.ProjectError, match="made.txt is too large"):
        pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "made.txt": b"x" * (pj.MAX_MADE + 1)}))


def test_a_folder_named_like_a_tandem_file_stops_the_save_before_anything_is_written(tmp_path):
    """#198 review round 8: a folder named made.txt (or like a recording) in the project folder is refused before the
    first file is written, so a save never leaves the old project.json with the new recordings."""
    folder = tmp_path / "Song"
    folder.mkdir()
    old_wav, new_wav = wav_bytes(0.1), wav_bytes(0.2)
    old_project = {**PROJECT, "notes": []}
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": old_wav}, project=old_project)))
    for name in ("made.txt", "tuned.wav"):
        (folder / name).mkdir()
        before = {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()}
        with pytest.raises(pj.ProjectError, match=f"{name} in Song is a folder"):
            pj.write_folder(pj.prepare_save_folder(folder),
                            pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": b"Melody: Made by you.\n"})))
        assert {p.name: p.read_bytes() for p in folder.iterdir() if p.is_file()} == before, name
        (folder / name).rmdir()
    # A save without made.txt still meets the folder: it would remove made.txt after the rest was written.
    (folder / "made.txt").mkdir()
    with pytest.raises(pj.ProjectError, match="made.txt in Song is a folder"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav})))
    assert (folder / "original.wav").read_bytes() == old_wav


def test_a_made_txt_tandem_did_not_write_is_never_replaced_or_removed(tmp_path):
    """#198 review round 15: a project folder saved before PROV.1 may hold the person's own made.txt. A save with
    Tandem's made.txt stops before anything is written, a save without one leaves it alone, and Tandem's own made.txt
    is still replaced and removed."""
    folder = tmp_path / "Song"
    folder.mkdir()
    old_wav, new_wav = wav_bytes(0.1), wav_bytes(0.2)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": old_wav})))
    (folder / "made.txt").write_text("Session notes")
    before = {p.name: p.read_bytes() for p in folder.iterdir()}
    ours = b"Who made each part of this song\n\nMelody: Made by you.\n"
    with pytest.raises(pj.ProjectError, match="made.txt in Song was not written by Tandem"):
        pj.write_folder(pj.prepare_save_folder(folder), pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": ours})))
    assert {p.name: p.read_bytes() for p in folder.iterdir()} == before
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav})))
    assert (folder / "made.txt").read_text() == "Session notes"
    assert (folder / "original.wav").read_bytes() == new_wav
    # A link named made.txt is not Tandem's either: neither it nor what it points to is touched.
    (folder / "made.txt").unlink()
    elsewhere = tmp_path / "notes.txt"
    elsewhere.write_text("Elsewhere")
    (folder / "made.txt").symlink_to(elsewhere)
    with pytest.raises(pj.ProjectError, match="was not written by Tandem"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": ours})))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav})))
    assert (folder / "made.txt").is_symlink() and elsewhere.read_text() == "Elsewhere"
    # Tandem's own is replaced, then removed by a save without it.
    (folder / "made.txt").unlink()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": ours})))
    newer = ours + b"Drums: Made by you.\n"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": newer})))
    assert (folder / "made.txt").read_bytes() == newer
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav})))
    assert not (folder / "made.txt").exists()


def test_a_made_txt_under_tandems_heading_is_tandems_only_when_tandem_wrote_those_bytes(tmp_path):
    """#198 review round 16: the heading alone does not make a made.txt Tandem's. Credits written by hand under it in
    a folder saved before PROV.1, or Tandem's own made.txt edited afterwards, are kept by a save with or without one;
    the folder's tandem.json records the SHA-256 of the made.txt Tandem wrote, and the opened project leaves it out."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav})))
    note = b"Who made each part of this song\n\nVocals: Rosa. Drums: Ben.\n"
    (folder / "made.txt").write_bytes(note)
    ours = b"Who made each part of this song\n\nMelody: Made by you.\n"
    with pytest.raises(pj.ProjectError, match="made.txt in Song was not written by Tandem"):
        pj.write_folder(pj.prepare_save_folder(folder), pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": ours})))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav})))
    assert (folder / "made.txt").read_bytes() == note
    # Tandem's own, then edited by the person: kept too.
    (folder / "made.txt").unlink()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": ours})))
    assert json.loads((folder / "tandem.json").read_bytes())["made"] == hashlib.sha256(ours).hexdigest()
    assert json.loads(pj.read_folder(folder)["tandem.json"]).keys() == {"format", "version", "name", "savedAt"}
    (folder / "made.txt").write_bytes(ours + b"Mixed by Rosa.\n")
    with pytest.raises(pj.ProjectError, match="was not written by Tandem"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": ours})))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav})))
    assert (folder / "made.txt").read_bytes() == ours + b"Mixed by Rosa.\n"


def test_save_to_folder_and_open_folder_keep_every_maker(tmp_path):
    """PROV.1: a song whose parts have different makers comes back from Save to folder and Open folder with every maker
    as it was: the record is project.json's own `made`, and made.txt is only written beside it."""
    made = {"notes": ["person", "ai"], "harmony": ["tandem", "person"], "drums": ["tandem"]}
    project = {**PROJECT, "made": made}
    folder = tmp_path / "Song"
    # Round 28: through the Save to folder and Open folder routes themselves, so the archive the page gets back is checked.
    dialogs = FakeDialogs(save=str(folder), folder=str(folder))
    sent = bundle({"original.wav": wav_bytes(), "made.txt": b"Melody: Made by you.\n"}, project=project)
    app = desk.guarded_app(PORT, SECRET, desktop_api=pj.ProjectFolders(dialogs))

    async def go():
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://127.0.0.1:{PORT}") as c:
            h = {desk.LAUNCH_HEADER: SECRET}
            return (await c.post("/api/desktop/project/save", headers=h, content=sent),
                    await c.post("/api/desktop/project/open", headers=h))
    saved, opened = asyncio.run(go())
    assert saved.status_code == 200, saved.text
    assert json.loads((folder / "project.json").read_bytes())["made"] == made
    assert opened.status_code == 200, opened.text
    back = zip_names(opened.content)
    assert json.loads(back["project.json"])["made"] == made
    assert "made.txt" not in back


@pytest.mark.parametrize("name", ["made.txt", "original.wav", "project.json", "tandem.json"])
def test_a_file_at_the_staging_name_is_never_overwritten_or_removed(tmp_path, monkeypatch, name):
    """#198 review round 28: a staging file is created exclusively, so a file already at the name the save picks
    (an editor's copy) keeps its bytes, and the save passes over the taken name and still finishes. Round 29: each
    file's staging name is taken on its own, so every file's first pick meets the taken name."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"old\n"})))
    taken = folder / f".{name}.01234567.tmp"
    taken.write_bytes(b"edited")
    real, picked = pj.secrets.token_hex, []

    def token_hex(size):
        # The first staging name picked for `name` is the taken one; every other pick is fresh.
        if sys._getframe(1).f_locals.get("name") == name and not picked:
            picked.append(name)
            return "01234567"
        return real(size)

    monkeypatch.setattr(pj.secrets, "token_hex", token_hex)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(0.2), "made.txt": b"new\n"})))
    assert picked == [name]
    assert taken.read_bytes() == b"edited"
    assert (folder / "made.txt").read_bytes() == b"new\n" and (folder / "original.wav").read_bytes() == wav_bytes(0.2)


def test_staged_credits_replaced_by_a_sync_are_never_published(tmp_path, monkeypatch):
    """#198 review round 29: a file a sync puts at made.txt's staging name is not published as Tandem's credits; the
    save stops, the synced file stays, made.txt keeps Tandem's old credits, and the next save writes the new ones."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"old credits"})))
    stage = pj._stage_file

    def replace_staged(where, name, data):
        staged = stage(where, name, data)
        if name == "made.txt":
            (folder / "sync.tmp").write_bytes(b"synced copy")
            (folder / "sync.tmp").replace(staged)
        return staged

    monkeypatch.setattr(pj, "_stage_file", replace_staged)
    new = pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"new credits"}))
    with pytest.raises(pj.ProjectError, match="changed by another app"):
        pj.write_folder(folder, new)
    monkeypatch.setattr(pj, "_stage_file", stage)
    assert (folder / "made.txt").read_bytes() == b"old credits"
    assert [f.read_bytes() for f in folder.glob(".made.txt.*.tmp")] == [b"synced copy"]
    pj.write_folder(folder, new)
    assert (folder / "made.txt").read_bytes() == b"new credits"


def test_staged_credits_replaced_as_they_are_published_stay_and_are_not_tandems(tmp_path, monkeypatch):
    """#198 review round 29: a file put at the staging name just before it is linked in is published by the link, but
    the save stops and tandem.json never records it as Tandem's, so it is never replaced by a later save."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"old credits"})))
    link = pj._link_or_move

    def replace_then_link(source, target, keep_inode=False):
        if Path(target).name == "made.txt" and Path(source).name.startswith(".made.txt.") and str(source).endswith(".tmp"):
            (folder / "sync.tmp").write_bytes(b"synced copy")
            (folder / "sync.tmp").replace(source)
        return link(source, target, keep_inode)

    monkeypatch.setattr(pj, "_link_or_move", replace_then_link)
    new = pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"new credits"}))
    with pytest.raises(pj.ProjectError, match="changed by another app"):
        pj.write_folder(folder, new)
    monkeypatch.setattr(pj, "_link_or_move", link)
    assert (folder / "made.txt").read_bytes() == b"synced copy"
    with pytest.raises(pj.ProjectError, match="not written by Tandem"):
        pj.write_folder(folder, new)
    assert (folder / "made.txt").read_bytes() == b"synced copy"


def test_a_save_stopped_between_made_txt_and_tandem_json_can_be_saved_again(tmp_path, monkeypatch):
    """#198 review round 17: the hash of the made.txt about to be written is recorded in tandem.json first, so a save
    that stops after made.txt and before the new tandem.json (a full disk) is Tandem's to save again, with the same
    credits or new ones."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    old, new, newer = b"Melody: Made by you.\n", b"Melody: Made by you.\nDrums: Made by you.\n", b"Drums: Made by you.\n"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": old})))
    replace, metas = pj.os.replace, []

    def full_on_final_meta(source, target):
        # The final tandem.json is the one without the pending hash.
        if target.name == "tandem.json" and b"madePending" not in Path(source).read_bytes():
            metas.append(target)
            raise OSError(28, "No space left on device")
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", full_on_final_meta)
    with pytest.raises(OSError):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": new})))
    monkeypatch.setattr(pj.os, "replace", replace)
    assert metas
    assert (folder / "made.txt").read_bytes() == new
    assert not [p for p in folder.iterdir() if p.name.endswith(".tmp")]
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": newer})))
    assert (folder / "made.txt").read_bytes() == newer
    meta = json.loads((folder / "tandem.json").read_bytes())
    assert meta["made"] == hashlib.sha256(newer).hexdigest() and "madePending" not in meta
    assert json.loads(pj.read_folder(folder)["tandem.json"]).keys() == {"format", "version", "name", "savedAt"}


@pytest.mark.parametrize("with_made", [True, False])
def test_a_made_txt_changed_while_the_save_runs_is_kept(tmp_path, monkeypatch, with_made):
    """#198 review round 17: made.txt is checked again where it is replaced or removed, after the recordings are
    written, so credits the person edits or puts there meanwhile are kept, and the save still finishes."""
    folder = tmp_path / "Song"
    folder.mkdir()
    old_wav, new_wav = wav_bytes(0.1), wav_bytes(0.2)
    ours = b"Melody: Made by you.\n"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": old_wav, "made.txt": ours})))
    human = ours + b"Mixed by Rosa.\n"
    replace = pj.os.replace

    def edit_meanwhile(source, target):
        if target.name == "original.wav":
            (folder / "made.txt").write_bytes(human)
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", edit_meanwhile)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav, **({"made.txt": ours + b"Drums.\n"} if with_made else {})})))
    monkeypatch.setattr(pj.os, "replace", replace)
    assert (folder / "made.txt").read_bytes() == human
    assert (folder / "original.wav").read_bytes() == new_wav
    assert "made" not in json.loads((folder / "tandem.json").read_bytes())
    # Kept from then on: the person's file is not Tandem's.
    with pytest.raises(pj.ProjectError, match="was not written by Tandem"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": new_wav, "made.txt": ours})))


def test_a_made_txt_put_in_the_folder_while_the_save_runs_is_kept(tmp_path, monkeypatch):
    """#198 review round 17: a made.txt that appears during a save (none was there when it started) is the person's."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    replace = pj.os.replace

    def put_meanwhile(source, target):
        if target.name == "original.wav":
            (folder / "made.txt").write_text("Session notes")
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", put_meanwhile)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Melody: Made by you.\n"})))
    monkeypatch.setattr(pj.os, "replace", replace)
    assert (folder / "made.txt").read_text() == "Session notes"


@pytest.mark.parametrize("with_made", [True, False])
def test_a_made_txt_edited_right_after_tandem_checks_it_is_kept(tmp_path, monkeypatch, with_made):
    """#198 review round 19: the bytes Tandem checks as its own are the bytes whose hash it journals, and made.txt is
    checked again as it is moved aside, so credits edited just after the check, while the new file is staged, are
    kept, whether the save replaces made.txt or removes it."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    ours, human = b"Melody: Made by you.\n", b"Credits edited during Save\n"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": ours})))
    read_plain, edited = pj._read_plain, []

    def edit_after_read(path, *args):
        data = read_plain(path, *args)
        if Path(path).name == "made.txt" and not edited:
            edited.append(path)
            Path(path).write_bytes(human)
        return data

    monkeypatch.setattr(pj, "_read_plain", edit_after_read)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, **({"made.txt": b"New credits\n"} if with_made else {})})))
    monkeypatch.setattr(pj, "_read_plain", read_plain)
    assert edited
    assert (folder / "made.txt").read_bytes() == human
    assert "made" not in json.loads((folder / "tandem.json").read_bytes())
    assert sorted(p.name for p in folder.iterdir()) == ["made.txt", "original.wav", "project.json", "tandem.json"]


def test_a_made_txt_edited_while_the_new_one_is_staged_is_kept(tmp_path, monkeypatch):
    """#198 review round 19: the new made.txt is staged before made.txt is checked and moved, so an edit made while it is
    written and synced is kept."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"Credits edited during Save"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Old generated credits"})))
    real_new_tmp = pj._new_tmp

    def edit_while_staging(where, name):
        if name == "made.txt":
            (folder / "made.txt").write_bytes(human)
        return real_new_tmp(where, name)

    monkeypatch.setattr(pj, "_new_tmp", edit_while_staging)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
    monkeypatch.setattr(pj, "_new_tmp", real_new_tmp)
    assert (folder / "made.txt").read_bytes() == human
    assert "made" not in json.loads((folder / "tandem.json").read_bytes())


def test_a_made_txt_put_back_while_tandems_is_moved_aside_is_kept(tmp_path, monkeypatch):
    """#198 review round 19: the new made.txt never replaces a file that appears where Tandem's own was just moved
    aside; the person's stays. Round 26: Tandem's old one stays under one hidden hold name, never unlinked."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Old generated credits"})))
    move = pj._move_new

    def put_after_aside(source, name):
        moved = move(source, name)
        if Path(source).name == "made.txt":
            (folder / "made.txt").write_text("Session notes")
        return moved

    monkeypatch.setattr(pj, "_move_new", put_after_aside)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
    monkeypatch.setattr(pj, "_move_new", move)
    assert (folder / "made.txt").read_text() == "Session notes"
    assert len(hidden_holds(folder, b"Old generated credits")) == 1
    assert sorted(p.name for p in folder.iterdir() if not p.name.startswith(".")) == ["made.txt", "original.wav", "project.json", "tandem.json"]


def test_credits_written_through_a_handle_held_open_during_the_save_are_kept(tmp_path, monkeypatch):
    """#198 review round 20: an editor that still has made.txt open can write to it after Tandem has checked and moved
    it aside; Tandem reads the moved file again once no new handle can reach it, and keeps changed bytes as
    made-kept-<hex>.txt."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"Edited by the person"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Generated credits"})))
    link, written = pj.os.link, []
    with (folder / "made.txt").open("r+b") as editor:
        def write_during_link(source, target, *args, **kwargs):
            if Path(target).name == "made.txt" and not written:
                editor.seek(0)
                editor.write(human)
                editor.truncate()
                editor.flush()
                written.append(True)
            return link(source, target, *args, **kwargs)

        monkeypatch.setattr(pj.os, "link", write_during_link)
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
        monkeypatch.setattr(pj.os, "link", link)
    assert written
    assert (folder / "made.txt").read_bytes() == b"New generated credits"
    kept = [p for p in folder.iterdir() if p.name.startswith("made-kept-")]
    assert [p.read_bytes() for p in kept] == [human]
    assert not [p for p in folder.iterdir() if p.name.startswith(".")]


@pytest.mark.parametrize("put_back", [True, False])
def test_changed_credits_are_kept_when_putting_them_back_fails(tmp_path, monkeypatch, put_back):
    """#198 review round 20: credits changed just before Tandem moves them aside are put back as made.txt; on a file
    system without hard links they are moved back, and when that fails too they are kept as made-kept-<hex>.txt, never
    deleted."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"Edited by the person"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Old generated credits"})))
    move, rename_noreplace, edited = pj._move_new, pj._rename_noreplace, []

    def edit_at_move(source, name):
        if Path(source).name == "made.txt" and not edited:
            Path(source).write_bytes(human)
            edited.append(True)
        return move(source, name)

    def no_links(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "hard links unsupported")

    def no_move_back(source, target):
        if Path(target).name == "made.txt":
            raise OSError(errno.EACCES, "Permission denied")
        return rename_noreplace(source, target)

    monkeypatch.setattr(pj, "_move_new", edit_at_move)
    monkeypatch.setattr(pj.os, "link", no_links)
    if not put_back:
        monkeypatch.setattr(pj, "_rename_noreplace", no_move_back)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
    monkeypatch.undo()
    assert edited
    if put_back:
        assert (folder / "made.txt").read_bytes() == human
        assert not [p for p in folder.iterdir() if p.name.startswith("made-kept-")]
    else:
        assert not (folder / "made.txt").exists()
        assert [p.read_bytes() for p in folder.iterdir() if p.name.startswith("made-kept-")] == [human]
    assert not [p for p in folder.iterdir() if p.name.startswith(".")]
    assert "made" not in json.loads((folder / "tandem.json").read_bytes())


def test_credits_are_replaced_on_a_file_system_without_hard_links(tmp_path, monkeypatch):
    """#198 review round 20: on a file system without hard links (exFAT, some network shares) Tandem's made.txt is still
    replaced, by a move that never replaces a file (round 21). Round 24: Tandem's old credits are not unlinked but stay
    under one hidden name, the old bytes as they were; round 27: the hold, reached by a move that needs no hard link."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Old generated credits"})))

    def no_links(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "hard links unsupported")

    monkeypatch.setattr(pj.os, "link", no_links)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
    monkeypatch.undo()
    assert (folder / "made.txt").read_bytes() == b"New generated credits"
    names = sorted(p.name for p in folder.iterdir())
    hidden = [n for n in names if n.startswith(".")]
    assert len(hidden) == 1 and hidden[0].endswith(".hold")
    assert (folder / hidden[0]).read_bytes() == b"Old generated credits"
    assert [n for n in names if not n.startswith(".")] == ["made.txt", "original.wav", "project.json", "tandem.json"]
    assert json.loads((folder / "tandem.json").read_bytes())["made"] == hashlib.sha256(b"New generated credits").hexdigest()


def test_the_move_without_replace_refuses_a_file_already_there(tmp_path):
    """#198 review round 21: the system call behind a move on a file system without hard links fails rather than
    replace the file at the target, and moves when the name is free."""
    (tmp_path / "a").write_text("A")
    (tmp_path / "b").write_text("B")
    with pytest.raises(FileExistsError):
        pj._rename_noreplace(tmp_path / "a", tmp_path / "b")
    assert (tmp_path / "a").read_text() == "A" and (tmp_path / "b").read_text() == "B"
    pj._rename_noreplace(tmp_path / "a", tmp_path / "c")
    assert not (tmp_path / "a").exists() and (tmp_path / "c").read_text() == "A"


@pytest.mark.parametrize("no_replace_move", [True, False])
def test_credits_made_just_before_the_move_are_kept_without_hard_links(tmp_path, monkeypatch, no_replace_move):
    """#198 review round 21: on a file system without hard links a made.txt the person creates just before Tandem puts
    its own in place is never replaced: the move refuses an existing file, and where the system has no such move the
    copy goes into a file created with O_EXCL."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"My edited liner notes"
    made = []

    def person_writes_first(real):
        def call(source, target):
            if Path(target).name == "made.txt" and not made:
                (folder / "made.txt").write_bytes(human)
                made.append(True)
            return real(source, target)

        return call

    def no_links(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "hard links unsupported")

    if no_replace_move:
        monkeypatch.setattr(pj.os, "link", no_links)
        monkeypatch.setattr(pj, "_rename_noreplace", person_writes_first(pj._rename_noreplace))
    else:
        exfat_volume(monkeypatch)
        monkeypatch.setattr(pj, "_copy_new", person_writes_first(pj._copy_new))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Generated credits"})))
    monkeypatch.undo()
    assert made
    assert (folder / "made.txt").read_bytes() == human
    assert sorted(p.name for p in folder.iterdir()) == ["made.txt", "original.wav", "project.json", "tandem.json"]
    assert "made" not in json.loads((folder / "tandem.json").read_bytes())


def test_credits_written_through_an_open_handle_survive_a_full_disk(tmp_path, monkeypatch):
    """#198 review round 21: credits an editor writes through a handle it holds while Tandem saves are kept as the same
    file, renamed to made-kept-<hex>.txt, not copied, so a disk that fills meanwhile cannot lose them."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"My edited liner notes"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Generated credits"})))
    link, fsync, written = pj.os.link, pj.os.fsync, []
    with (folder / "made.txt").open("r+b") as editor:
        def edit_during_link(source, target, *args, **kwargs):
            if Path(target).name == "made.txt" and not written:
                editor.seek(0)
                editor.write(human)
                editor.truncate()
                editor.flush()
                written.append(True)
            return link(source, target, *args, **kwargs)

        def disk_fills(fd):
            if written:
                raise OSError(errno.ENOSPC, "No space left on device")
            return fsync(fd)

        monkeypatch.setattr(pj.os, "link", edit_during_link)
        monkeypatch.setattr(pj.os, "fsync", disk_fills)
        try:
            pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
        except OSError as error:
            assert error.errno == errno.ENOSPC
        monkeypatch.undo()
    assert written
    credits = [p.read_bytes() for p in folder.iterdir() if p.name == "made.txt" or p.name.startswith("made-kept-")]
    assert human in credits


def test_credits_edited_just_before_tandems_old_file_is_hidden_survive_a_full_disk(tmp_path, monkeypatch):
    """#198 review round 22 (PROV.1a): an edit that lands through an open handle just before Tandem gives its own old
    credits their hidden hold name (round 27: one move, which was an unlink) is read back after and kept: the file
    itself becomes made-kept-<hex>.txt (round 24: no copy), so a disk that fills then cannot lose it."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"My edited liner notes"
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Generated credits"})))
    move, fsync, written = pj._move_new, pj.os.fsync, []
    with (folder / "made.txt").open("r+b", buffering=0) as editor:
        holding = to_hold(editor)

        def edit_before_hold(path, name):
            if holding(path) and not written:
                editor.seek(0)
                editor.write(human)
                editor.truncate()
                written.append(True)
            return move(path, name)

        def disk_fills(fd):
            if written:
                raise OSError(errno.ENOSPC, "No space left on device")
            return fsync(fd)

        monkeypatch.setattr(pj, "_move_new", edit_before_hold)
        monkeypatch.setattr(pj.os, "fsync", disk_fills)
        try:
            pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
        except OSError as error:
            assert error.errno == errno.ENOSPC
        monkeypatch.undo()
    assert written
    credits = {p.name: p.read_bytes() for p in folder.iterdir() if p.name == "made.txt" or p.name.startswith("made-kept-")}
    assert human in credits.values()
    assert credits["made.txt"] == b"New generated credits"


def test_a_replacement_put_in_place_while_the_exclusive_copy_fails_is_kept(tmp_path, monkeypatch):
    """#198 review round 22 (PROV.1a): when the copy into a new made.txt fails (no hard links, no move without replace),
    the file then at made.txt is moved aside and checked before anything is deleted, so an editor's replacement put
    there meanwhile is never unlinked by name."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    human = b"My edited liner notes"
    other = folder / "editor-save.tmp"
    other.write_bytes(human)
    fsync, write, put_back, copying, restored = pj.os.fsync, pj.os.write, pj._put_back, [], []

    def begin_copy(fd, data):
        # #198 review round 30: only the exclusive copy's own write into the new visible made.txt starts the fault, not
        # a staged file's write, so the failure reaches _copy_new's recovery.
        try:
            visible = pj.os.fstat(fd).st_ino == (folder / "made.txt").stat().st_ino
        except FileNotFoundError:
            visible = False
        if visible:
            copying.append(True)
        return write(fd, data)

    def spy_put_back(aside, target):
        restored.append(target)
        return put_back(aside, target)

    def editor_replaces_then_disk_fills(fd):
        if copying:
            other.replace(folder / "made.txt")
            raise OSError(errno.ENOSPC, "No space left on device")
        return fsync(fd)

    exfat_volume(monkeypatch)
    monkeypatch.setattr(pj.os, "write", begin_copy)
    monkeypatch.setattr(pj.os, "fsync", editor_replaces_then_disk_fills)
    monkeypatch.setattr(pj, "_put_back", spy_put_back)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"New generated credits"})))
    monkeypatch.undo()
    assert error.value.errno == errno.ENOSPC
    assert copying and restored == [], "without an atomic move, recovery must leave the replacement where it is"
    credits = [p.read_bytes() for p in folder.iterdir() if p.name == "made.txt" or p.name.startswith("made-kept-")]
    assert human in credits


def test_an_in_place_edit_to_the_failed_exclusive_copy_is_kept(tmp_path, monkeypatch):
    """#198 review round 23 (PROV.1a): an editor that opens the made.txt the exclusive copy is writing and overwrites it
    in place (the same file) before the copy's sync fails keeps its bytes: the file is unlinked only while it holds
    nothing but Tandem's own bytes."""
    source, target = tmp_path / "stage", tmp_path / "made.txt"
    source.write_bytes(b"Tandem credits")

    def editor_writes_then_disk_fills(fd):
        target.write_bytes(b"Editor credits")
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(pj.os, "fsync", editor_writes_then_disk_fills)
    with pytest.raises(OSError):
        pj._copy_new(source, target)
    monkeypatch.undo()
    credits = [p.read_bytes() for p in tmp_path.iterdir() if p.name == "made.txt" or p.name.startswith("made-kept-")]
    assert b"Editor credits" in credits


@pytest.mark.parametrize("written", [b"", b"Tandem", b"Tandem credits"])
def test_a_failed_exclusive_copy_that_holds_only_tandems_bytes_leaves_no_visible_file(tmp_path, monkeypatch, written):
    """#198 review round 23: a made.txt the failed copy made, holding all or a first part of Tandem's bytes and nothing
    else, leaves no visible file behind. Round 26: it stays under one hidden hold name, holding those bytes, since an
    editor may hold it open."""
    source, target = tmp_path / "stage", tmp_path / "made.txt"
    source.write_bytes(b"Tandem credits")

    write_all, calls = pj._write_all, []

    def short_write(fd, data, progress=None):
        if calls:
            return write_all(fd, data, progress)
        calls.append(True)
        if written:
            progress.append(os.write(fd, written))
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(pj, "_write_all", short_write)
    with pytest.raises(OSError):
        pj._copy_new(source, target)
    monkeypatch.undo()
    assert len(hidden_holds(tmp_path, written)) == 1
    assert sorted(p.name for p in tmp_path.iterdir() if not p.name.startswith(".")) == ["stage"]


def test_a_late_edit_larger_than_64_kib_is_kept_whole_on_a_full_disk(tmp_path, monkeypatch):
    """#198 review round 24 (the reviewer's repro): an edit that grows Tandem's old credits past 64 KiB just
    before they get their hold name (round 27: one move, which was an unlink), with no room to extend any file, is kept
    whole: the file is read again once it has the name, and the changed file itself becomes made-kept-<hex>.txt."""
    folder = tmp_path / "Song"
    folder.mkdir()
    aside = folder / ".made.txt.aside"
    old = b"Generated credits"
    edited = b"A line of edited credits\n" * 2800
    aside.write_bytes(old)
    move, pwrite = pj._move_new, os.pwrite
    with aside.open("r+b", buffering=0) as editor:
        holding = to_hold(editor)

        def edit_before_hold(path, name):
            if holding(path):
                editor.write(edited)
                editor.truncate()
            return move(path, name)

        def no_space_to_extend(fd, data, offset):
            left = os.fstat(fd).st_size - offset
            if left <= 0:
                raise OSError(errno.ENOSPC, "cannot extend recovery file")
            return pwrite(fd, data[:left], offset)

        monkeypatch.setattr(pj, "_move_new", edit_before_hold)
        monkeypatch.setattr(pj.os, "pwrite", no_space_to_extend)
        try:
            pj._retire_aside(folder, aside, hashlib.sha256(old).hexdigest())
        except OSError as error:
            assert error.errno == errno.ENOSPC
        monkeypatch.undo()
    files = [p for p in folder.iterdir()]
    assert len(files) == 1 and files[0].name.startswith("made-kept-")
    assert files[0].read_bytes() == edited


def test_tandems_old_credits_keep_a_name_after_the_save(tmp_path, monkeypatch):
    """#198 review round 26: the last name of Tandem's old credits (the hidden hold) is never unlinked, on any volume, so
    an editor still holding the file writes to a file in the folder: an edit of any size, made after the save, is in
    the folder whole."""
    folder = tmp_path / "Song"
    folder.mkdir()
    aside = folder / ".made.txt.0000.aside"
    aside.write_bytes(b"Generated credits")

    with aside.open("r+b", buffering=0) as editor:
        pj._retire_aside(folder, aside, hashlib.sha256(b"Generated credits").hexdigest())
        names = [p.name for p in folder.iterdir()]
        assert len(names) == 1 and names[0].startswith(".made.txt.") and names[0].endswith(".hold")
        assert os.stat(folder / names[0]).st_ino == os.fstat(editor.fileno()).st_ino
        edited = b"x" * 70000
        editor.write(edited)
    assert (folder / names[0]).read_bytes() == edited


def test_a_late_edit_on_a_full_volume_is_kept_whole(tmp_path, monkeypatch):
    """#198 review rounds 25 and 26 (the reviewer's first case each round): an editor holding made.txt through a save
    that replaces it, on a volume that cannot extend a file, writes 70,000 bytes at the last moment; every byte is in
    the folder, because the file's last name is never unlinked."""
    folder = tmp_path / "Song"
    folder.mkdir()
    files = {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"Generated credits"}
    pj.write_folder(folder, files)
    data = b"x" * 70000
    unlink, pwrite, edited = os.unlink, os.pwrite, []
    with (folder / "made.txt").open("r+b", buffering=0) as editor:
        last_name = unlinks_of(editor, 1)

        def edit_before_last_unlink(path, *args, **kwargs):
            if last_name(path) and not edited:
                editor.write(data)
                edited.append(True)
            return unlink(path, *args, **kwargs)

        def full(fd, view, offset):
            room = os.fstat(fd).st_size - offset
            if room <= 0:
                raise OSError(errno.ENOSPC, "full")
            return pwrite(fd, view[:room], offset)

        monkeypatch.setattr(pj.os, "unlink", edit_before_last_unlink)
        monkeypatch.setattr(pj.os, "pwrite", full)
        pj.write_folder(folder, {**files, "made.txt": b"New credits"})
        monkeypatch.undo()
        if not edited:
            editor.write(data)
    assert (folder / "made.txt").read_bytes() == b"New credits"
    assert any(p.read_bytes() == data for p in folder.iterdir() if p.is_file())


@pytest.mark.parametrize("cleanup", [False, True])
def test_a_save_never_unlinks_the_last_name_of_a_file_tandem_holds_open(tmp_path, monkeypatch, cleanup):
    """#198 review round 26: a save that replaces Tandem's credits removes no file whose last name it is, so no edit an
    editor makes through a handle it holds can be cut short by a recovery that fails; Tandem's old credits stay under
    one hidden hold name holding the same file, and a 70,000-byte edit made through it afterwards is all there.
    Round 27 (the reviewer's schedule): a folder cleanup that deletes every hidden hold while Tandem retires its old
    credits, at each step of it, never leaves the file with no name, since it has exactly one throughout (one move from
    its aside name to its hold, never a second name and an unlink)."""
    folder = tmp_path / "Song"
    folder.mkdir()
    files = {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"Generated credits"}
    pj.write_folder(folder, files)
    unlink, link, move, last, swept = os.unlink, os.link, pj._move_new, [], []

    def sweep():
        for hold in folder.glob(".made.txt.*.hold"):
            unlink(hold)
            swept.append(hold.name)

    with (folder / "made.txt").open("r+b", buffering=0) as editor:
        last_name = unlinks_of(editor, 1)

        def watch(path, *args, **kwargs):
            if last_name(path):
                last.append(path)
            return unlink(path, *args, **kwargs)

        def cleanup_around(path, name):
            if cleanup:
                sweep()
            moved = move(path, name)
            if cleanup and not Path(moved).name.endswith(".hold"):
                sweep()
            assert os.fstat(editor.fileno()).st_nlink == 1
            return moved

        def cleanup_after_link(source, target, *args, **kwargs):
            link(source, target, *args, **kwargs)
            if cleanup:
                sweep()

        monkeypatch.setattr(pj.os, "unlink", watch)
        monkeypatch.setattr(pj.os, "link", cleanup_after_link)
        monkeypatch.setattr(pj, "_move_new", cleanup_around)
        pj.write_folder(folder, {**files, "made.txt": b"New credits"})
        monkeypatch.undo()
        assert last == []
        assert os.fstat(editor.fileno()).st_nlink == 1
        assert swept == []
        (hold,) = hidden_holds(folder, b"Generated credits")
        assert os.stat(hold).st_ino == os.fstat(editor.fileno()).st_ino
        editor.write(b"x" * 70000)
    assert hold.read_bytes() == b"x" * 70000
    assert (folder / "made.txt").read_bytes() == b"New credits"
    assert sorted(p.name for p in folder.iterdir() if not p.name.startswith(".")) == ["made.txt", "project.json", "tandem.json"]


@pytest.mark.parametrize("native", [True, False])
def test_a_hidden_name_an_earlier_save_left_is_never_overwritten(tmp_path, monkeypatch, native):
    """#198 review round 27 (the reviewer's first repro): a late edit an earlier save left under a hidden
    `.made.txt.<hex>.aside` name survives a later save whose random suffix comes out the same: the move aside never
    replaces a file, also where the system has no move without replace and no hard links (the name is reserved with
    O_EXCL first)."""
    folder = tmp_path / "Song"
    folder.mkdir()
    files = {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"Old credits"}
    edit = b"Handwritten credits from a prior save"
    pj.write_folder(folder, files)
    earlier = folder / ".made.txt.01234567.aside"
    earlier.write_bytes(edit)
    if not native:
        exfat_volume(monkeypatch)
    token, calls = pj.secrets.token_hex, iter(["01234567"] * 4)
    monkeypatch.setattr(pj.secrets, "token_hex", lambda size: next(calls, None) or token(size))
    pj.write_folder(folder, {**files, "made.txt": b"New credits"})
    monkeypatch.undo()
    assert earlier.read_bytes() == edit
    assert (folder / "made.txt").read_bytes() == b"New credits"
    hidden = {p.name: p.read_bytes() for p in folder.iterdir() if p.name.startswith(".")}
    assert sorted(hidden.values()) == [edit, b"Old credits"], hidden


@pytest.mark.parametrize("native", [True, False])
def test_a_move_to_a_new_name_skips_names_taken_and_replaces_nothing(tmp_path, monkeypatch, native):
    """#198 review round 27: `_move_new` takes the next candidate when one is taken, never replacing it, with or without
    the system's move without replace; a move that fails leaves no reservation behind and the file where it was."""
    if not native:
        exfat_volume(monkeypatch)
    (tmp_path / "taken").write_bytes(b"Kept")
    (tmp_path / "file").write_bytes(b"Moved")
    names = iter([tmp_path / "taken", tmp_path / "taken", tmp_path / "free"])
    if native:
        assert pj._move_new(tmp_path / "file", lambda: next(names)) == tmp_path / "free"
        assert (tmp_path / "taken").read_bytes() == b"Kept" and (tmp_path / "free").read_bytes() == b"Moved"
        assert not (tmp_path / "file").exists()
    else:
        assert pj._move_new(tmp_path / "file", lambda: next(names)) == tmp_path / "free"
        assert (tmp_path / "taken").read_bytes() == b"Kept" and (tmp_path / "free").read_bytes() == b"Moved"
        assert not (tmp_path / "file").exists()
    with pytest.raises(FileNotFoundError):
        pj._move_new(tmp_path / "gone", lambda: tmp_path / "spare")
    assert not (tmp_path / "spare").exists()


def test_saving_the_same_credits_again_leaves_made_txt_as_it_is(tmp_path, monkeypatch):
    """#198 review round 25: a save whose credits are the bytes already in Tandem's made.txt moves and unlinks nothing:
    the file stays the same file, and no hidden hold is made for it."""
    folder = tmp_path / "Song"
    folder.mkdir()
    files = {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"Generated credits"}
    pj.write_folder(folder, files)
    inode = (folder / "made.txt").stat().st_ino
    pj.write_folder(folder, files)
    assert (folder / "made.txt").stat().st_ino == inode
    assert sorted(p.name for p in folder.iterdir()) == ["made.txt", "project.json", "tandem.json"]
    assert json.loads((folder / "tandem.json").read_bytes())["made"] == hashlib.sha256(b"Generated credits").hexdigest()


def test_tandems_old_credits_stay_hidden_on_a_volume_without_hard_links(tmp_path, monkeypatch):
    """#198 review round 24: with no hard links nothing is unlinked: Tandem's old credits stay under a hidden name, so an
    editor holding them loses nothing. Round 27: that name is the hold, reached by one move that needs no hard link."""
    folder = tmp_path / "Song"
    folder.mkdir()
    aside = folder / ".made.txt.0000.aside"
    aside.write_bytes(b"Generated credits")

    def no_links(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "no hard links")

    monkeypatch.setattr(pj.os, "link", no_links)
    pj._retire_aside(folder, aside, hashlib.sha256(b"Generated credits").hexdigest())
    monkeypatch.undo()
    (hold,) = hidden_holds(folder, b"Generated credits")
    assert not aside.exists()


def test_an_editors_truncation_of_the_failed_exclusive_copy_is_kept(tmp_path, monkeypatch):
    """#198 review round 24 (the reviewer's repro): once the copy has written every byte, an editor that cuts the file
    to a first part of them before the sync fails keeps its cut: only exactly the bytes the copy wrote are Tandem's."""
    source, target = tmp_path / "stage", tmp_path / "made.txt"
    edited = b"Song by Ada"
    source.write_bytes(edited + b" and an incorrect collaborator")

    def trim_then_fail(fd):
        with target.open("r+b") as editor:
            editor.truncate(len(edited))
        raise OSError(errno.ENOSPC, "sync failed")

    monkeypatch.setattr(pj.os, "fsync", trim_then_fail)
    with pytest.raises(OSError):
        pj._copy_new(source, target)
    monkeypatch.undo()
    assert any(p.read_bytes() == edited for p in tmp_path.iterdir() if p.name != "stage")


def test_the_exclusive_copy_writes_every_byte_before_the_credits_count_as_saved(tmp_path, monkeypatch):
    """#198 review round 22 (PROV.1a): os.write may write less than it was given; the copy goes on until every byte is
    written, so the hash recorded in tandem.json is the hash of the file on disk and the next save still knows it."""
    folder = tmp_path / "Song"
    folder.mkdir()
    wav = wav_bytes(0.1)
    credits = b"New generated credits"
    write = pj.os.write

    def short(fd, data):
        return write(fd, bytes(data[: max(1, len(data) // 2)]))

    def unsupported(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "no hard links or move without replace")

    monkeypatch.setattr(pj.os, "link", unsupported)
    monkeypatch.setattr(pj.os, "write", short)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": credits})))
    assert (folder / "made.txt").read_bytes() == credits
    assert json.loads((folder / "tandem.json").read_bytes())["made"] == hashlib.sha256(credits).hexdigest()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav, "made.txt": b"Newer credits"})))
    monkeypatch.undo()
    assert (folder / "made.txt").read_bytes() == b"Newer credits"


def test_move_new_skips_a_taken_name_without_reserving_the_next_one(tmp_path, monkeypatch):
    source, taken, target = tmp_path / "source", tmp_path / "taken", tmp_path / "target"
    source.write_bytes(b"source bytes")
    taken.write_bytes(b"another process's bytes")
    candidates = iter((taken, target))
    renames = []
    rename = pj.os.rename

    def observe_rename(old, new):
        assert not Path(new).exists()
        renames.append(Path(new))
        rename(old, new)

    exfat_volume(monkeypatch)
    monkeypatch.setattr(pj.os, "rename", observe_rename)
    moved = pj._move_new(source, lambda: next(candidates))
    assert moved == target
    assert taken.read_bytes() == b"another process's bytes"
    assert target.read_bytes() == b"source bytes"
    assert renames == [target]


@pytest.mark.parametrize("changed", ["conversation", "credits"])
def test_saves_with_no_links_or_atomic_move_publish_all_files_without_hidden_copies(tmp_path, monkeypatch, changed):
    folder = tmp_path / "Song"
    folder.mkdir()
    old_credits, new_credits = b"Old credits", b"New credits"
    old_talk, new_talk = TALK, NEWER_TALK
    first = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes(), "made.txt": old_credits,
             "conversation.json": old_talk}
    pj.write_folder(folder, first)

    exfat_volume(monkeypatch)
    if changed == "conversation":
        saved = {**first, "conversation.json": new_talk, "project.json": json.dumps({**PROJECT, "bpm": 123}).encode()}
    else:
        saved = {**first, "made.txt": new_credits, "project.json": json.dumps({**PROJECT, "bpm": 124}).encode()}
    pj.write_folder(folder, saved)
    got = pj.read_folder(folder)
    assert {name: got[name] for name in saved if name != "made.txt"} == {name: value for name, value in saved.items() if name != "made.txt"}
    assert (folder / "made.txt").read_bytes() == saved["made.txt"]
    if changed == "credits":
        assert len(hidden_holds(folder, old_credits)) == 1
    else:
        assert not [p.name for p in folder.iterdir() if p.name.startswith(".")]


def test_exfat_credit_save_keeps_late_edit_through_an_open_handle(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    first = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes(), "made.txt": b"old credits"}
    pj.write_folder(folder, first)
    with (folder / "made.txt").open("r+b") as editor:
        exfat_volume(monkeypatch)
        pj.write_folder(folder, {**first, "made.txt": b"new credits"})
        editor.seek(0)
        editor.write(b"late edit")
        editor.flush()
    assert any(path.read_bytes().startswith(b"late edit") for path in folder.glob(".made.txt.*.hold"))


def test_link_restore_keeps_edited_credits_aside_if_restored_name_is_removed(tmp_path, monkeypatch):
    """The hard-link fallback keeps the aside when an editor removes made.txt immediately after link."""
    aside, target = tmp_path / ".made.txt.aside", tmp_path / "made.txt"
    aside.write_bytes(b"edited credits")

    def no_move(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "no atomic move")

    link = pj.os.link

    def remove_restored(source, dest, **kwargs):
        link(source, dest, **kwargs)
        Path(dest).unlink()

    monkeypatch.setattr(pj, "_rename_noreplace", no_move)
    monkeypatch.setattr(pj.os, "link", remove_restored)
    pj._put_back(aside, target)
    assert not target.exists()
    assert aside.read_bytes() == b"edited credits"


def test_stage_replaced_before_failing_fsync_survives_cleanup(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    fsync = pj.os.fsync

    def replace_then_fail(fd):
        stage = next(folder.glob(".made.txt.*.tmp"))
        replacement = folder / "sync-copy"
        replacement.write_bytes(b"synced stage")
        replacement.replace(stage)
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(pj.os, "fsync", replace_then_fail)
    with pytest.raises(OSError, match="disk full"):
        pj._stage_file(folder, "made.txt", b"Tandem credits")
    assert [path.read_bytes() for path in folder.glob(".made.txt.*.tmp")] == [b"synced stage"]


def test_in_place_edit_of_staged_credits_fails_and_keeps_editor_bytes(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"old"})
    stage = pj._stage_file

    def edit_stage(where, name, data):
        staged = stage(where, name, data)
        if name == "made.txt":
            with staged.open("wb") as editor:
                editor.write(b"editor credits")
        return staged

    monkeypatch.setattr(pj, "_stage_file", edit_stage)
    with pytest.raises(pj.ProjectError, match="changed by another app"):
        pj.write_folder(folder, {"project.json": b'{"notes":[],"drums":[]}', "made.txt": b"new"})
    assert any(path.read_bytes() == b"editor credits" for path in folder.glob(".made.txt.*.tmp"))


def test_project_stage_edits_are_rejected_and_previous_project_is_recoverable(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    old = b'{"notes":[{"m":60}],"drums":[]}'
    pj.write_folder(folder, {"project.json": old})
    stage, replace = pj._stage_file, pj.os.replace

    def edit_project(where, name, data):
        staged = stage(where, name, data)
        if name == "project.json":
            with staged.open("wb") as editor:
                editor.write(b'{"notes":[],"drums":[]}')
        return staged

    monkeypatch.setattr(pj, "_stage_file", edit_project)
    with pytest.raises(pj.ProjectError, match="changed by another app"):
        pj.write_folder(folder, {"project.json": b'{"notes":[{"m":62}],"drums":[]}'})
    monkeypatch.setattr(pj, "_stage_file", stage)
    assert (folder / "project.json").read_bytes() == old

    def replace_stage_then_publish(source, target):
        if Path(target).name == "project.json" and str(source).endswith(".tmp"):
            replacement = folder / "project-sync"
            replacement.write_bytes(b'{"notes":[],"drums":[]}')
            replacement.replace(source)
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", replace_stage_then_publish)
    with pytest.raises(pj.ProjectError, match="changed by another app"):
        pj.write_folder(folder, {"project.json": b'{"notes":[{"m":64}],"drums":[]}'})
    assert (folder / "project.json").read_bytes() == b'{"notes":[],"drums":[]}'
    assert any(path.read_bytes() == old for path in folder.glob(".project.json.*.project-backup"))


def test_project_stage_rewritten_during_replace_fails_and_names_kept_backup(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    old = json.dumps({**PROJECT, "bpm": 90}).encode()
    pj.write_folder(folder, {"project.json": old})
    replace = pj.os.replace
    rewritten = json.dumps({**PROJECT, "bpm": 140}).encode()

    def rewrite_stage(source, target):
        if Path(target).name == "project.json" and str(source).endswith(".tmp"):
            Path(source).write_bytes(rewritten)
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", rewrite_stage)
    with pytest.raises(pj.ProjectError, match="previous project is kept at") as error:
        pj.write_folder(folder, {"project.json": json.dumps({**PROJECT, "bpm": 120}).encode()})
    backup = next(folder.glob(".project.json.*.project-backup"))
    assert backup.name in str(error.value)
    assert backup.read_bytes() == old


def test_project_backup_rewritten_during_replace_survives_cleanup(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    old = json.dumps({**PROJECT, "bpm": 91}).encode()
    pj.write_folder(folder, {"project.json": old})
    replace = pj.os.replace
    edited = b"edited backup bytes"

    def rewrite_backup(source, target):
        backup = next(folder.glob(".project.json.*.project-backup"), None)
        if backup is not None:
            backup.write_bytes(edited)
        return replace(source, target)

    monkeypatch.setattr(pj.os, "replace", rewrite_backup)
    pj.write_folder(folder, {"project.json": json.dumps({**PROJECT, "bpm": 121}).encode()})
    backup = next(folder.glob(".project.json.*.project-backup"))
    assert backup.read_bytes() == edited


def test_failed_project_replace_keeps_old_project_and_removes_backup(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    old = json.dumps({**PROJECT, "bpm": 92}).encode()
    pj.write_folder(folder, {"project.json": old})
    real_replace = pj.os.replace

    def fail_replace(source, target):
        if Path(target).name == "project.json":
            raise OSError(errno.EIO, "replace failed")
        return real_replace(source, target)

    monkeypatch.setattr(pj.os, "replace", fail_replace)
    with pytest.raises(OSError, match="replace failed"):
        pj.write_folder(folder, {"project.json": json.dumps({**PROJECT, "bpm": 122}).encode()})
    assert (folder / "project.json").read_bytes() == old
    assert not list(folder.glob(".project.json.*.project-backup"))


TALK = json.dumps({"format": "tandem-conversation", "version": 1,
                   "turns": [{"role": "user", "content": "Keep the chorus on strings"}, {"role": "assistant", "content": "Kept."}],
                   "notes": ["The chorus stays on strings"]}, indent=2).encode()


def test_the_conversation_is_a_file_of_the_folder_and_goes_when_the_song_has_none(tmp_path):
    # JAM.1: conversation.json is written beside the project, read back into the Tandem file, and removed when a later
    # save has no conversation; the person's own files are left alone.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    assert (folder / "conversation.json").read_bytes() == TALK
    assert zip_names(pj.bundle_from_files(pj.read_folder(folder)))["conversation.json"] == TALK
    (folder / "notes.txt").write_text("mine")
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    assert sorted(p.name for p in folder.iterdir()) == ["notes.txt", "original.wav", "project.json", "tandem.json"]
    assert "conversation.json" not in zip_names(pj.bundle_from_files(pj.read_folder(folder)))


def test_a_folder_opened_and_saved_again_keeps_its_conversation(tmp_path):
    # #214 review round 11: Open folder's Tandem file says in tandem.json that it holds the conversation, as the studio's
    # reader (bundle.js readBundle) and files_from_bundle require, so Save -> Open -> Save to the same folder keeps it.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    opened = pj.bundle_from_files(pj.read_folder(folder))
    assert json.loads(zip_names(opened)["tandem.json"])["conversation"] is True
    again = pj.files_from_bundle(opened)
    assert again["conversation.json"] == TALK
    pj.write_folder(folder, again)
    assert (folder / "conversation.json").read_bytes() == TALK
    # A folder without a conversation opens with no flag.
    plain = tmp_path / "Plain"
    plain.mkdir()
    pj.write_folder(plain, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    assert "conversation" not in json.loads(zip_names(pj.bundle_from_files(pj.read_folder(plain)))["tandem.json"])


@pytest.mark.parametrize("data, message", [
    (b"not json", "conversation.json could not be read"),
    (b"[]", "conversation.json is not a Tandem conversation."),
    (json.dumps({"format": "something-else"}).encode(), "conversation.json is not a Tandem conversation."),
    (b" " * (pj.MAX_CONVERSATION + 1), "conversation.json is too large."),
])
def test_a_conversation_that_is_not_tandems_is_refused(tmp_path, data, message):
    # In a Tandem file it is refused; in a folder (#214 review round 2) it is the person's own file, which opening leaves
    # out of the song and where it is.
    with pytest.raises(pj.ProjectError, match=message):
        pj.files_from_bundle(bundle({"conversation.json": data}))
    folder = tmp_path / "Song"
    folder.mkdir()
    (folder / "project.json").write_text(json.dumps(PROJECT))
    (folder / "conversation.json").write_bytes(data)
    assert "conversation.json" not in pj.read_folder(folder)
    assert (folder / "conversation.json").read_bytes() == data


@pytest.mark.parametrize("data", [
    b'{"notes": ["unrelated personal note"]}',
    json.dumps({"format": "tandem-conversation", "turns": [], "notes": ["x" * 100]}).encode().ljust(pj.MAX_CONVERSATION + 1),
])
def test_a_folder_conversation_json_without_tandems_mark_is_never_read_as_the_songs(tmp_path, data):
    # #214 review round 2: the save path treats a conversation.json with no Tandem format tag (or past what Tandem
    # writes) as the person's own; opening the folder follows the same rule, so it never becomes the song's memory.
    folder = tmp_path / "Song"
    folder.mkdir()
    (folder / "project.json").write_text(json.dumps(PROJECT))
    (folder / "conversation.json").write_bytes(data)
    files = pj.read_folder(folder)
    assert "conversation.json" not in files
    assert "conversation.json" not in zip_names(pj.bundle_from_files(files))
    assert (folder / "conversation.json").read_bytes() == data


@pytest.mark.parametrize("talk", [None, TALK])
def test_a_conversation_json_tandem_did_not_write_is_never_replaced_or_removed(tmp_path, talk):
    # #214 review round 1: a folder saved before JAM.1 can hold the person's own file under that name. Tandem's own
    # conversation.json always names its format; another file is left alone by a save without a conversation, and stops a
    # save with one before anything is written.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    mine = b'{"my_notes": "personal"}'
    (folder / "conversation.json").write_bytes(mine)
    before = {p.name: p.read_bytes() for p in folder.iterdir()}
    # #214 review round 10: the save brings another recording, so a recording written before the refusal would show.
    files = pj.files_from_bundle(bundle({"original.wav": wav_bytes(0.2), **({"conversation.json": talk} if talk else {})}))
    if talk is None:
        pj.write_folder(folder, files)
    else:
        with pytest.raises(pj.ProjectError, match="conversation.json in Song was not written by Tandem"):
            pj.write_folder(folder, files)
        assert {p.name: p.read_bytes() for p in folder.iterdir()} == before
    assert (folder / "conversation.json").read_bytes() == mine


def test_tandems_own_conversation_json_is_replaced(tmp_path):
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    newer = TALK.replace(b"Kept.", b"Kept it.")
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": newer})))
    assert (folder / "conversation.json").read_bytes() == newer


def _file_put_there_while_staging(monkeypatch, folder, mine):
    """Writes `mine` at conversation.json just as the save stages its own conversation.json: after every check."""
    stage = pj._stage_file

    def staging(where, name, data):
        if name == "conversation.json":
            (folder / "conversation.json").write_bytes(mine)
        return stage(where, name, data)

    monkeypatch.setattr(pj, "_stage_file", staging)


def test_a_conversation_json_put_there_during_a_save_is_never_replaced(tmp_path, monkeypatch):
    # #214 review round 2: the ownership check runs before the save; a personal file that appears after it, before
    # Tandem's is moved into place, stays as it is and the save stops.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    mine = b"personal"
    _file_put_there_while_staging(monkeypatch, folder, mine)
    with pytest.raises(pj.ProjectError, match="conversation.json in Song was changed by another app while Tandem saved it"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    assert (folder / "conversation.json").read_bytes() == mine


def test_tandems_conversation_json_changed_during_a_save_is_kept(tmp_path, monkeypatch):
    # #214 review round 2: Tandem's own conversation.json, replaced by the person's file after the check, is never
    # replaced either.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    mine = b'{"my_notes": "personal"}'
    _file_put_there_while_staging(monkeypatch, folder, mine)
    newer = TALK.replace(b"Kept.", b"Kept it.")
    with pytest.raises(pj.ProjectError, match="conversation.json in Song was changed by another app while Tandem saved it"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": newer})))
    kept = [p.read_bytes() for p in folder.iterdir() if p.name == "conversation.json" or p.name.startswith("conversation-kept-")]
    assert mine in kept


def test_a_conversation_json_changed_before_its_removal_is_kept(tmp_path, monkeypatch):
    # #214 review round 2: a save without a conversation removes Tandem's own conversation.json only while it is still
    # the file checked; the person's file put there in between stays. Round 5: and the save stops before project.json,
    # so the new project is never paired with the file left there.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    mine = b'{"my_notes": "personal"}'
    write, digest, written = pj._write_file, pj._conversation_bytes, []

    def writing(where, name, data):
        write(where, name, data)
        written.append(name)

    def checked(where):
        # The last check, once the recordings are written: the file changes right after it says Tandem's.
        found = digest(where)
        if found and "original.wav" in written:
            (folder / "conversation.json").write_bytes(mine)
        return found

    monkeypatch.setattr(pj, "_write_file", writing)
    monkeypatch.setattr(pj, "_conversation_bytes", checked)
    before = (folder / "project.json").read_bytes()
    with pytest.raises(pj.ProjectError):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 131})))
    assert "project.json" not in written and (folder / "project.json").read_bytes() == before
    kept = [p.read_bytes() for p in folder.iterdir() if p.name == "conversation.json" or p.name.startswith("conversation-kept-")]
    assert mine in kept
    assert not [p.name for p in folder.iterdir() if p.name.startswith(".conversation.json.")], "no hidden copies are left"


def test_saving_a_changed_conversation_leaves_no_hidden_copies(tmp_path):
    # Tandem's own old conversation.json, retired as it is replaced, does not pile up in the folder.
    folder = tmp_path / "Song"
    folder.mkdir()
    for i in range(3):
        talk = TALK.replace(b"Kept.", f"Kept {i}.".encode())
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": talk})))
        assert (folder / "conversation.json").read_bytes() == talk
    assert sorted(p.name for p in folder.iterdir()) == ["conversation.json", "original.wav", "project.json", "tandem.json"]


@pytest.mark.parametrize("kind", ["folder", "link"])
def test_a_folder_or_link_named_conversation_json_is_left_alone(tmp_path, kind):
    # #214 review round 3: before JAM.1 Tandem never looked at conversation.json, so a folder of the person's (or a link)
    # under that name neither stops the folder opening nor a save without a conversation; a save with one still stops.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    target = tmp_path / "elsewhere.json"
    target.write_bytes(TALK)
    if kind == "folder":
        (folder / "conversation.json").mkdir()
    else:
        (folder / "conversation.json").symlink_to(target)
    assert "conversation.json" not in pj.read_folder(folder)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    with pytest.raises(pj.ProjectError, match="conversation.json in Song"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    assert (folder / "conversation.json").is_dir() if kind == "folder" else (folder / "conversation.json").is_symlink()
    assert target.read_bytes() == TALK


NEWER_TALK = json.dumps({"format": "tandem-conversation", "version": 1, "turns": [], "notes": ["The new song's note"]}).encode()


@pytest.mark.parametrize("before,after", [("talk", "newer"), ("none", "newer"), ("talk", "none")])
def test_a_failed_project_write_puts_the_conversation_back(tmp_path, monkeypatch, before, after):
    # #214 review round 3: the conversation and the project change together: when project.json cannot be written, the
    # folder keeps the old project with its own conversation (or none), never the new song's.
    talks = {"talk": TALK, "newer": NEWER_TALK, "none": None}
    folder = tmp_path / "Song"
    folder.mkdir()
    old = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **({"conversation.json": talks[before]} if talks[before] else {})}))
    pj.write_folder(folder, old)
    old_project = (folder / "project.json").read_bytes()
    new = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **({"conversation.json": talks[after]} if talks[after] else {})}))
    new["project.json"] = old_project + b"\n"
    write = pj._write_file

    def failing(where, name, data):
        if name == "project.json":
            raise OSError("simulated failed write")
        write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", failing)
    with pytest.raises(OSError, match="simulated failed write"):
        pj.write_folder(folder, new)
    monkeypatch.setattr(pj, "_write_file", write)
    files = pj.read_folder(folder)
    assert files["project.json"] == old_project
    assert files.get("conversation.json") == talks[before]
    assert not [p.name for p in folder.iterdir() if p.name.startswith(".conversation.json.")], "no hidden copies are left"


@pytest.mark.parametrize("new_talk", [b"replace", None])
def test_a_full_disk_at_the_project_puts_the_old_conversation_back_without_writing_it(tmp_path, monkeypatch, new_talk):
    # #214 review round 5: Tandem's own conversation.json, moved aside for the new song's (or removed), is held until
    # project.json is written; when that fails on a full disk it is moved back, writing no bytes, so the folder still
    # pairs the old project with its own conversation.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    old_project = (folder / "project.json").read_bytes()
    replacement = TALK.replace(b"strings", b"brass")
    stage, full = pj._stage_file, [False]

    def fail_when_full(where, name, data):
        full[0] |= name == "project.json"
        if full[0]:
            raise OSError(errno.ENOSPC, "No space left on device")
        return stage(where, name, data)

    monkeypatch.setattr(pj, "_stage_file", fail_when_full)
    write, staged = pj._write_file, []

    def no_space_for_project(where, name, data):
        if name == "project.json":
            full[0] = True
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", no_space_for_project)
    files = {"original.wav": wav_bytes()}
    if new_talk:
        files["conversation.json"] = replacement
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, pj.files_from_bundle(bundle(files, project={**PROJECT, "bpm": 131})))
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    got = pj.read_folder(folder)
    assert (got["project.json"], got["conversation.json"]) == (old_project, TALK)
    assert not [p.name for p in folder.iterdir() if p.name.startswith(".conversation.json.")], "no hidden copies are left"


@pytest.mark.parametrize("before,after", [("none", "talk"), ("talk", "newer"), ("talk", "none")])
@pytest.mark.parametrize("failing", ["every", "last"])
def test_a_full_disk_at_tandem_json_never_leaves_the_project_without_its_conversation(tmp_path, monkeypatch, before, after,
                                                                                         failing):
    # #214 review round 7: tandem.json says whether a conversation.json is the song's, so the flag is written before the
    # project and its conversation are committed: whichever tandem.json write fails (every one, or only the last, after
    # the commit), the folder reopens as the old project with its own conversation or the new one with its own.
    talks = {"talk": TALK, "newer": NEWER_TALK, "none": None}
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(),
                                                         **({"conversation.json": talks[before]} if talks[before] else {})})))
    old_project = (folder / "project.json").read_bytes()
    write, metas = pj._write_file, []

    def no_space_for_meta(where, name, data):
        if name == "tandem.json":
            metas.append(data)
            if failing == "every" or (where / "project.json").read_bytes() != old_project:
                raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", no_space_for_meta)
    new = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **({"conversation.json": talks[after]} if talks[after] else {})},
                                      project={**PROJECT, "bpm": 129}))
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, new)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    got = pj.read_folder(folder)
    if got["project.json"] == old_project:
        assert got.get("conversation.json") == talks[before]
    else:
        assert json.loads(got["project.json"])["bpm"] == 129
        assert got.get("conversation.json") == talks[after]


def refuse_to_open(monkeypatch, path):
    """Opening `path` fails as a file this person may not read does (chmod 0 does not stop root)."""
    real = os.open

    def refuse(name, *args, **kwargs):
        if str(name) == str(path):
            raise OSError(errno.EACCES, "Permission denied")
        return real(name, *args, **kwargs)
    monkeypatch.setattr(pj.os, "open", refuse)


def test_a_folder_too_large_with_its_conversation_is_refused_and_keeps_it(tmp_path, monkeypatch):
    # #225 review round 2: it opened without the conversation tandem.json names, and the next save there removed the file.
    pj.write_folder(tmp_path, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    size = sum((tmp_path / name).stat().st_size for name in pj.NAMES if (tmp_path / name).exists())
    monkeypatch.setattr(pj, "MAX_BYTES", size - 1)
    with pytest.raises(pj.ProjectError, match="too large to open"):
        pj.read_folder(tmp_path)
    assert (tmp_path / "conversation.json").read_bytes() == TALK
    # At the limit it opens with the conversation, and a save of what was opened keeps it.
    monkeypatch.setattr(pj, "MAX_BYTES", size)
    files = pj.read_folder(tmp_path)
    assert files["conversation.json"] == TALK
    monkeypatch.undo()
    pj.write_folder(tmp_path, pj.files_from_bundle(pj.bundle_from_files(files)))
    assert (tmp_path / "conversation.json").read_bytes() == TALK


def test_an_unreadable_conversation_json_stops_open_only_when_tandem_saved_one(tmp_path, monkeypatch):
    # JAM.1b: a project saved before JAM.1 beside the person's own conversation.json, which Tandem may not read, opens
    # without it; one tandem.json names is the song's, so Open says why it cannot be read.
    older = tmp_path / "Older"
    older.mkdir()
    pj.write_folder(older, pj.files_from_bundle(bundle({"original.wav": wav_bytes()})))
    (older / "conversation.json").write_bytes(TALK)
    refuse_to_open(monkeypatch, older / "conversation.json")
    files = pj.read_folder(older)
    assert json.loads(files["project.json"]) == PROJECT and "original.wav" in files and "conversation.json" not in files
    assert "conversation" not in json.loads(files["tandem.json"])
    monkeypatch.undo()
    assert (older / "conversation.json").read_bytes() == TALK

    saved = tmp_path / "Saved"
    saved.mkdir()
    pj.write_folder(saved, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    refuse_to_open(monkeypatch, saved / "conversation.json")
    with pytest.raises(pj.ProjectError, match="conversation.json in Saved could not be read: Permission denied"):
        pj.read_folder(saved)
    monkeypatch.undo()
    # A save stopped before its tandem.json was finished names it as pending only.
    meta = json.loads((saved / "tandem.json").read_bytes())
    pending = {"project": meta.pop("conversation_project"), "sha": meta.pop("conversation_sha")}
    del meta["conversation"]
    (saved / "tandem.json").write_text(json.dumps({**meta, "conversation_pending": pending}))
    assert pj.read_folder(saved)["conversation.json"] == TALK
    refuse_to_open(monkeypatch, saved / "conversation.json")
    with pytest.raises(pj.ProjectError, match="conversation.json in Saved could not be read: Permission denied"):
        pj.read_folder(saved)


def test_a_conversation_still_in_icloud_is_asked_for_only_when_tandem_saved_one(tmp_path):
    # #214 review round 5: a folder whose conversation.json is still in iCloud opens without it unless its tandem.json
    # says Tandem saved one there (an older folder's placeholder may be the person's own file).
    folder = tmp_path / "Song"
    folder.mkdir()
    (folder / "project.json").write_bytes(json.dumps(PROJECT).encode())
    (folder / ".conversation.json.icloud").write_bytes(b"placeholder")
    assert "conversation.json" not in pj.read_folder(folder)
    saved = tmp_path / "Saved"
    saved.mkdir()
    pj.write_folder(saved, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    assert json.loads((saved / "tandem.json").read_bytes())["conversation"] is True
    (saved / "conversation.json").rename(saved / ".conversation.json.icloud")
    with pytest.raises(pj.ProjectError, match="still in iCloud"):
        pj.read_folder(saved)
    # #214 review round 6: and a save over it stops before anything is written, with or without a conversation.
    project = (saved / "project.json").read_bytes()
    for talk in ({}, {"conversation.json": TALK.replace(b"strings", b"brass")}):
        with pytest.raises(pj.ProjectError, match="still in iCloud"):
            pj.write_folder(saved, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), **talk},
                                                               project={**PROJECT, "bpm": 129})))
        assert (saved / "project.json").read_bytes() == project
        assert not (saved / "conversation.json").exists()
    # A folder whose placeholder may be the person's own: a save with a conversation stops too, one without goes on.
    with pytest.raises(pj.ProjectError, match="still in iCloud"):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 129})))
    assert (folder / ".conversation.json.icloud").exists()


@pytest.mark.parametrize("arrives_during", ["project.json", "tandem.json"])
def test_a_conversation_whose_tandem_json_arrives_during_open_is_opened_and_kept(tmp_path, monkeypatch, arrives_during):
    # #225 review round 1: iCloud can put the committed tandem.json in place while the folder is being read. Deciding from
    # an earlier read opened the song without its conversation, and the next save removed the file.
    folder = tmp_path / "Song"
    folder.mkdir()
    talk = b'{"format":"tandem-conversation","version":1,"notes":["keeper"]}'
    pj.write_folder(folder, {"project.json": b'{"notes":[],"drums":[]}', "conversation.json": talk})
    meta = folder / "tandem.json"
    incoming = tmp_path / "incoming.json"
    meta.rename(incoming)
    meta.write_text("{}")
    read = pj._read_plain

    def sync(path, *args):
        data = read(path, *args)
        if path.name == arrives_during and incoming.exists():
            incoming.replace(meta)
        return data

    monkeypatch.setattr(pj, "_read_plain", sync)
    opened = pj.read_folder(folder)
    monkeypatch.setattr(pj, "_read_plain", read)
    assert opened["conversation.json"] == talk
    pj.write_folder(folder, opened)
    assert pj.read_folder(folder)["conversation.json"] == talk


@pytest.mark.parametrize("after", ["project.json", "tandem.json"])
@pytest.mark.parametrize("other_project", [False, True])
def test_a_song_synced_while_its_folder_opens_is_opened_whole_and_kept(tmp_path, monkeypatch, after, other_project):
    # #225 review round 3: a sync that replaces the song's files between Open's reads paired one song's tandem.json (or
    # project.json) with the other's conversation.json. The song opened without it, and the next save removed the file.
    folder, incoming = tmp_path / "Song", tmp_path / "Incoming"
    draft = {"project.json": b'{"notes":[],"drums":[]}'}
    synced = {"project.json": b'{"notes":[],"drums":[],"bpm":90}'} if other_project else draft
    note = lambda text: json.dumps({"format": "tandem-conversation", "version": 1, "notes": [text]}).encode()
    for at, files in ((folder, {**draft, "conversation.json": note("old")}),
                      (incoming, {**synced, "conversation.json": note("synced")})):
        at.mkdir()
        pj.write_folder(at, files)
    read, read_meta = pj._read_plain, pj._folder_meta

    def sync():
        if (incoming / "tandem.json").exists():
            for name in ("project.json", "conversation.json", "tandem.json"):
                (incoming / name).replace(folder / name)

    def plain(path, *args):
        data = read(path, *args)
        if path.name == after == "project.json":
            sync()
        return data

    def meta(at):
        # The reading that decides whether the conversation is this project's, not the earlier one among the song's files.
        found = read_meta(at)
        if after == "tandem.json":
            sync()
        return found

    monkeypatch.setattr(pj, "_read_plain", plain)
    monkeypatch.setattr(pj, "_folder_meta", meta)
    opened = pj.read_folder(folder)
    monkeypatch.undo()
    assert not (incoming / "tandem.json").exists()
    assert opened["project.json"] == synced["project.json"]
    assert opened["conversation.json"] == note("synced")
    pj.write_folder(folder, pj.files_from_bundle(pj.bundle_from_files(opened)))
    assert (folder / "conversation.json").read_bytes() == note("synced")


def test_a_folder_that_keeps_changing_while_it_opens_is_refused(tmp_path, monkeypatch):
    # #225 review round 3: never opened from files of different songs; Open says to try again and changes nothing.
    pj.write_folder(tmp_path, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    read, count = pj._read_plain, 0

    def sync(path, *args):
        nonlocal count
        data = read(path, *args)
        if path.name == "tandem.json":
            count += 1
            path.write_text(json.dumps({**json.loads(data), "synced": count}))
        return data

    monkeypatch.setattr(pj, "_read_plain", sync)
    with pytest.raises(pj.ProjectError, match="kept changing while it was being opened"):
        pj.read_folder(tmp_path)
    monkeypatch.undo()
    assert (tmp_path / "conversation.json").read_bytes() == TALK
    assert pj.read_folder(tmp_path)["conversation.json"] == TALK


def test_a_conversation_beside_a_project_saved_without_one_is_not_read(tmp_path):
    # #214 review round 6: the last song's conversation.json coming back (from iCloud, or put back by hand) beside a
    # project whose save wrote none is not that project's: tandem.json says no conversation was saved.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK})))
    (folder / "conversation.json").rename(tmp_path / "away.json")
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 129})))
    (tmp_path / "away.json").rename(folder / "conversation.json")
    got = pj.read_folder(folder)
    assert json.loads(got["project.json"])["bpm"] == 129
    assert "conversation.json" not in got
    assert (folder / "conversation.json").read_bytes() == TALK, "the file itself is left where it is"


@pytest.mark.parametrize("meta_before", [True, False])
def test_a_failed_project_write_leaves_a_sidecar_ignored_before_still_ignored(tmp_path, monkeypatch, meta_before):
    # #214 review round 8: a stale conversation.json beside a project saved without one stays ignored when project.json
    # cannot be written. Round 14: tandem.json keeps the save's pending binding, which names the new project only.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 110})))
    if not meta_before:
        (folder / "tandem.json").unlink()
    (folder / "conversation.json").write_bytes(TALK)
    assert "conversation.json" not in pj.read_folder(folder)
    write = pj._write_file

    def disk_full(where, name, data):
        if name == "project.json":
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", disk_full)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": NEWER_TALK},
                                                            project={**PROJECT, "bpm": 130})))
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    got = pj.read_folder(folder)
    assert json.loads(got["project.json"])["bpm"] == 110
    assert "conversation.json" not in got
    assert (folder / "conversation.json").read_bytes() == TALK
    assert json.loads((folder / "tandem.json").read_bytes())["conversation_pending"]["project"] != hashlib.sha256(
        (folder / "project.json").read_bytes()).hexdigest()


def exfat_volume(monkeypatch):
    """On macOS a self-rename succeeds even where a move to a new name is unsupported."""
    def rename(source, target):
        if Path(source) != Path(target):
            raise OSError(errno.ENOTSUP, "no atomic move")

    no_hard_links(monkeypatch)
    monkeypatch.setattr(pj, "_rename_noreplace", rename)


def no_hard_links(monkeypatch):
    """A volume without hard links (exFAT, some network shares)."""
    def link(*args, **kwargs):
        raise OSError(errno.ENOTSUP, "hard links unsupported")
    monkeypatch.setattr(pj.os, "link", link)


@pytest.mark.parametrize("links", [True, False])
@pytest.mark.parametrize("meta_before", [True, False])
@pytest.mark.parametrize("full_from", ["conversation.json", "project.json"])
def test_a_full_disk_from_the_conversation_or_the_project_leaves_an_ignored_sidecar_ignored(tmp_path, monkeypatch,
                                                                                           full_from, meta_before, links):
    # #214 review round 9: the disk fills up while conversation.json is staged, or while project.json is, and stays
    # full: the stale sidecar the folder ignored stays ignored. Round 14: tandem.json is not put back; its committed
    # binding names the project as it opened (with no conversation) and the save's pair is only pending.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 110})))
    if not meta_before:
        (folder / "tandem.json").unlink()
    (folder / "conversation.json").write_bytes(TALK)
    assert "conversation.json" not in pj.read_folder(folder)
    stage, full = pj._stage_file, []

    def disk_full(where, name, data):
        if name == full_from or full:
            full.append(name)
            raise OSError(errno.ENOSPC, "No space left on device")
        return stage(where, name, data)

    monkeypatch.setattr(pj, "_stage_file", disk_full)
    if not links:
        no_hard_links(monkeypatch)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": NEWER_TALK},
                                                            project={**PROJECT, "bpm": 130})))
    assert error.value.errno == errno.ENOSPC
    assert full, "the disk never filled up"
    monkeypatch.undo()
    got = pj.read_folder(folder)
    assert json.loads(got["project.json"])["bpm"] == 110
    assert "conversation.json" not in got
    assert (folder / "conversation.json").read_bytes() == TALK
    assert not [p.name for p in folder.iterdir() if p.name.startswith(".tandem.json")], "nothing held is left behind"
    # The next save, with room, flags its conversation and reads it back.
    if not links:
        no_hard_links(monkeypatch)
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": NEWER_TALK},
                                                        project={**PROJECT, "bpm": 130})))
    assert pj.read_folder(folder)["conversation.json"] == NEWER_TALK


def test_a_tandem_json_link_is_never_written_through_by_a_failed_save(tmp_path, monkeypatch):
    # #214 review round 9: a tandem.json that is a link is never written through. Round 14: the save's pending binding
    # replaces the link itself, as a completed save's tandem.json does, and the folder opens as the old song.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes()}, project={**PROJECT, "bpm": 110})))
    elsewhere = (folder / "tandem.json").read_bytes()
    (tmp_path / "elsewhere.json").write_bytes(elsewhere)
    (folder / "tandem.json").unlink()
    (folder / "tandem.json").symlink_to(tmp_path / "elsewhere.json")
    stage = pj._stage_file

    def disk_full(where, name, data):
        if name == "project.json":
            raise OSError(errno.ENOSPC, "No space left on device")
        return stage(where, name, data)

    monkeypatch.setattr(pj, "_stage_file", disk_full)
    with pytest.raises(OSError):
        pj.write_folder(folder, pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": NEWER_TALK},
                                                            project={**PROJECT, "bpm": 130})))
    assert (tmp_path / "elsewhere.json").read_bytes() == elsewhere
    got = pj.read_folder(folder)
    assert json.loads(got["project.json"])["bpm"] == 110 and "conversation.json" not in got
    assert not [p.name for p in folder.iterdir() if p.name.startswith(".tandem.json")]


@pytest.mark.parametrize("flag", [True, None, False, "yes"])
def test_a_tandem_files_conversation_is_the_songs_only_when_its_tandem_json_says_so(tmp_path, flag):
    # #214 review round 10: as bundle.js readBundle and the folder reader hold, conversation.json in a Tandem file is the
    # song's only with "conversation": true in its tandem.json; otherwise it is left out and never saved into the folder.
    meta = {"format": "tandem-bundle", "version": 1, "name": "Song", **({} if flag is None else {"conversation": flag})}
    files = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK}, meta=meta))
    assert ("conversation.json" in files) == (flag is True)
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, files)
    assert pj.read_folder(folder).get("conversation.json") == (TALK if flag is True else None)
    assert (folder / "conversation.json").exists() == (flag is True)


def test_a_tandem_file_with_an_unmarked_conversation_is_saved_without_it(tmp_path):
    # #214 review round 8: conversation.json is the song's only when it names its format, in a zip as in a folder; an
    # unmarked one (a legacy folder's own file zipped with it) is left out, never saved as the song's conversation.
    unmarked = json.dumps({"notes": ["Unrelated folder memo"]}).encode()
    files = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": unmarked}))
    assert "conversation.json" not in files
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, files)
    assert not (folder / "conversation.json").exists()


def _song(bpm, note):
    return {"project.json": json.dumps({"notes": [], "drums": [], "bpm": bpm}).encode(),
            "conversation.json": json.dumps({"format": "tandem-conversation", "version": 1, "turns": [], "notes": [note]}).encode()}


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
@pytest.mark.parametrize("stop_at", ["project.json", "tandem.json"])
def test_a_save_killed_before_its_project_is_written_never_opens_the_old_project_with_the_new_conversation(tmp_path, stop_at):
    # #214 review round 13: a save killed (no exception handler runs) after the new song's conversation.json is in place
    # but before project.json is written leaves the old project; tandem.json binds the conversation to the project it was
    # saved with (the SHA-256 of its project.json), so the folder never opens the old project with the new song's
    # conversation: it opens with its own, found where the save held it. Killed after project.json, before the last
    # tandem.json write, it opens as the new song with its own.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, _song(90, "First song"))
    pid = os.fork()
    if pid == 0:
        real = pj._write_file
        stopped = {"meta": 0}

        def write(where, name, data):
            if name == stop_at == "project.json":
                os._exit(79)
            if name == stop_at == "tandem.json":
                stopped["meta"] += 1
                if stopped["meta"] == 2:  # the first is the binding the conversation step writes
                    os._exit(79)
            real(where, name, data)

        pj._write_file = write
        try:
            pj.write_folder(folder, _song(120, "Second song"))
        finally:
            os._exit(80)
    assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 79
    opened = pj.read_folder(folder)
    bpm = json.loads(opened["project.json"])["bpm"]
    notes = json.loads(opened["conversation.json"])["notes"] if "conversation.json" in opened else None
    if stop_at == "project.json":
        assert (bpm, notes) == (90, ["First song"])
    else:
        assert (bpm, notes) == (120, ["Second song"])
    # A save that completes afterwards pairs them again.
    pj.write_folder(folder, _song(140, "Third song"))
    opened = pj.read_folder(folder)
    assert json.loads(opened["project.json"])["bpm"] == 140 and json.loads(opened["conversation.json"])["notes"] == ["Third song"]


def test_a_conversation_json_bound_to_another_project_is_not_read(tmp_path):
    # #214 review round 13: tandem.json names the project.json the conversation was saved with; a project.json changed
    # since (by hand, or a save that stopped) opens without it.
    folder = tmp_path / "Song"
    folder.mkdir()
    pj.write_folder(folder, _song(90, "First song"))
    meta = json.loads((folder / "tandem.json").read_bytes())
    assert meta["conversation_project"] == hashlib.sha256((folder / "project.json").read_bytes()).hexdigest()
    assert "conversation.json" in pj.read_folder(folder)
    (folder / "project.json").write_bytes(json.dumps({"notes": [], "drums": [], "bpm": 100}).encode())
    assert "conversation.json" not in pj.read_folder(folder)


def test_a_save_stopped_before_the_project_that_had_no_conversation_opens_without_one(tmp_path):
    # #214 review round 13: the old song had no conversation; a save of a song with one stopped before its project.json
    # leaves the old project, which opens with none, not the new song's.
    folder = tmp_path / "Song"
    folder.mkdir()
    old = _song(90, "unused")
    del old["conversation.json"]
    pj.write_folder(folder, old)
    new = _song(120, "Second song")
    pj._put_conversation(folder, new["conversation.json"])
    meta = json.loads((folder / "tandem.json").read_bytes())
    meta.update(conversation=True, conversation_project=hashlib.sha256(new["project.json"]).hexdigest())
    (folder / "tandem.json").write_text(json.dumps(meta))
    opened = pj.read_folder(folder)
    assert json.loads(opened["project.json"])["bpm"] == 90 and "conversation.json" not in opened


def _killed_save(folder, files, stop_at="project.json", skip=0):
    """Save `files` into `folder` in a child process killed (no exception handler runs) as it is about to write `stop_at`,
    after `skip` writes of it."""
    pid = os.fork()
    if pid == 0:
        real = pj._write_file
        seen = [0]

        def write(where, name, data):
            if name == stop_at:
                seen[0] += 1
                if seen[0] > skip:
                    os._exit(79)
            real(where, name, data)

        pj._write_file = write
        try:
            pj.write_folder(folder, files)
        finally:
            os._exit(80)
    assert os.waitstatus_to_exitcode(os.waitpid(pid, 0)[1]) == 79


def _blank_song(note):
    return {"project.json": b'{"notes":[],"drums":[]}',
            "conversation.json": json.dumps({"format": "tandem-conversation", "notes": [note]}).encode()}


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
def test_a_save_killed_before_its_project_keeps_the_old_conversation_when_both_songs_have_the_same_project_bytes(tmp_path):
    # #214 review round 14: two blank songs have byte-identical project.json and different conversations. A save of the
    # second killed before its project.json opens as the first song with its own conversation, not the second's: the
    # committed binding names the conversation by its SHA-256, found where the save moved it aside.
    folder = tmp_path / "Song"
    folder.mkdir()
    old = _blank_song("old")
    pj.write_folder(folder, old)
    _killed_save(folder, _blank_song("new"))
    assert pj.read_folder(folder).get("conversation.json") == old["conversation.json"]


def test_a_stale_conversation_copied_back_after_a_save_is_not_read(tmp_path):
    # #214 review round 14: the committed binding checks the conversation's own SHA-256, so the last song's
    # conversation.json put back by hand beside a project with the same bytes is not the song's.
    folder = tmp_path / "Song"
    folder.mkdir()
    old, new = _blank_song("old"), _blank_song("new")
    pj.write_folder(folder, old)
    pj.write_folder(folder, new)
    assert pj.read_folder(folder)["conversation.json"] == new["conversation.json"]
    (folder / "conversation.json").write_bytes(old["conversation.json"])
    assert "conversation.json" not in pj.read_folder(folder)


@pytest.mark.skipif(not hasattr(os, "fork"), reason="needs fork")
@pytest.mark.parametrize("stop_at", ["project.json", "tandem.json"])
def test_a_save_without_a_conversation_killed_midway_opens_either_song_with_its_own(tmp_path, stop_at):
    # #214 review round 14: a save of a song with no conversation over one with a conversation records the removal as
    # pending too. Killed before its project.json, the old song opens with its conversation, found where the save moved it
    # aside; killed before the last tandem.json write, the new song opens with none.
    folder = tmp_path / "Song"
    folder.mkdir()
    old = _song(90, "old")
    pj.write_folder(folder, old)
    new = {"project.json": old["project.json"].replace(b"90", b"120")}
    _killed_save(folder, new, stop_at, skip=1 if stop_at == "tandem.json" else 0)  # the first is the pending binding
    got = pj.read_folder(folder)
    if stop_at == "project.json":
        assert got["project.json"] == old["project.json"] and got.get("conversation.json") == old["conversation.json"]
    else:
        assert got["project.json"] == new["project.json"] and "conversation.json" not in got


def test_a_tandem_file_whose_conversation_is_bound_to_another_project_is_saved_without_it(tmp_path):
    # #214 review round 14: a project folder zipped mid-save carries tandem.json's binding; a conversation bound to a
    # project.json other than the one in the file is left out, as the folder reader holds.
    project = json.dumps(PROJECT, indent=2).encode()
    other = json.dumps({**PROJECT, "bpm": 120}, indent=2).encode()
    for bound, kept in [(other, False), (project, True)]:
        meta = {"format": "tandem-bundle", "version": 1, "name": "Song", "conversation": True,
                "conversation_project": hashlib.sha256(bound).hexdigest(), "conversation_sha": hashlib.sha256(TALK).hexdigest()}
        files = pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK}, meta=meta))
        assert ("conversation.json" in files) == kept
    # A pending binding for the project in the file names its conversation.
    meta = {"format": "tandem-bundle", "version": 1, "name": "Song", "conversation": True,
            "conversation_project": hashlib.sha256(other).hexdigest(), "conversation_sha": hashlib.sha256(NEWER_TALK).hexdigest(),
            "conversation_pending": {"project": hashlib.sha256(project).hexdigest(), "sha": hashlib.sha256(TALK).hexdigest()}}
    assert pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK}, meta=meta))["conversation.json"] == TALK
    # The same with no conversation committed: the pending pair alone names it.
    meta = {"format": "tandem-bundle", "version": 1, "name": "Song", "conversation_project": hashlib.sha256(other).hexdigest(),
            "conversation_pending": {"project": hashlib.sha256(project).hexdigest(), "sha": hashlib.sha256(TALK).hexdigest()}}
    assert pj.files_from_bundle(bundle({"original.wav": wav_bytes(), "conversation.json": TALK}, meta=meta))["conversation.json"] == TALK


def test_a_first_save_into_an_empty_folder_stopped_at_its_last_tandem_json_keeps_its_conversation(tmp_path, monkeypatch):
    # #214 review round 15: the first save into a folder records only the pending pair (there was no project to bind);
    # out of disk at the last tandem.json write, after the project and its conversation are written, the folder opens
    # with that conversation.
    folder = tmp_path / "Song"
    folder.mkdir()
    write = pj._write_file

    def no_space_for_last_meta(where, name, data):
        if name == "tandem.json" and (where / "project.json").exists():
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", no_space_for_last_meta)
    song = _blank_song("first")
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    assert "conversation_project" not in json.loads((folder / "tandem.json").read_bytes())
    got = pj.read_folder(folder)
    assert (got["project.json"], got.get("conversation.json")) == (song["project.json"], song["conversation.json"])


@pytest.mark.parametrize("recordings", [{}, {"original.wav": wav_bytes(0.2)}], ids=["notes", "recording"])
def test_a_first_save_that_could_not_write_its_project_can_be_saved_again_in_the_same_folder(tmp_path, monkeypatch, recordings):
    # #214 review round 16: out of disk at the first project.json written into a new folder, the save takes back the
    # files it made there (tandem.json, recordings), so the same folder is still empty and Save works once there is room.
    write = pj._write_file

    def no_space_for_project(where, name, data):
        if name == "project.json":
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    song = {**_blank_song("first"), **recordings}
    folder = pj.prepare_save_folder(tmp_path / "Song")
    monkeypatch.setattr(pj, "_write_file", no_space_for_project)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    assert sorted(p.name for p in folder.iterdir()) == []
    pj.write_folder(pj.prepare_save_folder(folder), song)
    got = pj.read_folder(folder)
    assert {name: got.get(name) for name in song} == song


@pytest.mark.parametrize("after", ["before-write", "over-written"])
def test_a_failed_first_save_leaves_a_file_it_did_not_write(tmp_path, monkeypatch, after):
    # #214 review round 17: the rollback of a failed first save removes only the files this save put in place and that
    # are still those files; a file that arrived at one of Tandem's names meanwhile (a sync) stays as it came.
    write = pj._write_file

    def arrives(where, name, data):
        if name == "original.wav":
            if after == "over-written":
                write(where, name, data)
            (where / name).unlink(missing_ok=True)
            (where / name).write_bytes(b"arrived from sync")
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    song = {**_blank_song("first"), "original.wav": wav_bytes(0.2)}
    folder = pj.prepare_save_folder(tmp_path / "Song")
    monkeypatch.setattr(pj, "_write_file", arrives)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    assert (folder / "original.wav").read_bytes() == b"arrived from sync"


def test_a_file_that_replaces_ours_while_a_failed_first_save_takes_it_back_stays(tmp_path, monkeypatch):
    # #214 review round 19: the rollback moves Tandem's name to a private one before it checks the file, so a sync
    # that puts a new original.wav in place at that moment keeps it; only the file this save wrote is removed.
    write, rename = pj._write_file, os.rename
    state = {"rolling": False, "fired": False}

    def no_space_for_project(where, name, data):
        if name == "project.json":
            state["rolling"] = True
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    def sync_after_move(src, dst, *args, **kwargs):
        rename(src, dst, *args, **kwargs)
        if src != dst and state["rolling"] and not state["fired"] and Path(src).name == "original.wav":
            state["fired"] = True
            Path(src).write_bytes(b"replacement")

    def sync_after_move_noreplace(src, dst):
        sync_after_move(src, dst)

    song = {**_blank_song("first"), "original.wav": wav_bytes(0.2)}
    folder = pj.prepare_save_folder(tmp_path / "Song")
    monkeypatch.setattr(pj, "_write_file", no_space_for_project)
    monkeypatch.setattr(os, "rename", sync_after_move)
    monkeypatch.setattr(pj, "_rename_noreplace", sync_after_move_noreplace)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    assert state["fired"]
    assert (folder / "original.wav").read_bytes() == b"replacement"
    assert sorted(p.name for p in folder.iterdir()) == ["original.wav"]


def test_a_failed_first_save_is_taken_back_where_rename_cannot_refuse_to_replace(tmp_path, monkeypatch):
    # Without an atomic move, rollback checks the files in place.
    write = pj._write_file

    def no_space_for_project(where, name, data):
        if name == "project.json":
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    folder = pj.prepare_save_folder(tmp_path / "Song")
    monkeypatch.setattr(pj, "_write_file", no_space_for_project)
    exfat_volume(monkeypatch)
    with pytest.raises(OSError):
        pj.write_folder(folder, {**_blank_song("first"), "original.wav": wav_bytes(0.2)})
    assert sorted(p.name for p in folder.iterdir()) == []
    monkeypatch.undo()
    pj.write_folder(pj.prepare_save_folder(folder), {**_blank_song("first"), "original.wav": wav_bytes(0.2)})
    assert pj.read_folder(folder)["original.wav"] == wav_bytes(0.2)


def test_a_first_save_that_cannot_write_its_project_with_no_links_or_atomic_move_can_retry(tmp_path, monkeypatch):
    folder = pj.prepare_save_folder(tmp_path / "Song")
    song = {**_blank_song("first"), "original.wav": wav_bytes(0.2)}

    exfat_volume(monkeypatch)
    write = pj._write_file

    def disk_full(where, name, data):
        if name == "project.json":
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    monkeypatch.setattr(pj, "_write_file", disk_full)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    assert sorted(p.name for p in folder.iterdir()) == []
    pj.write_folder(pj.prepare_save_folder(folder), song)
    got = pj.read_folder(folder)
    assert {name: got.get(name) for name in song} == song


def test_a_failed_credits_copy_leaves_the_folder_retryable_without_links_or_atomic_move(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    first = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes(0.2), "made.txt": b"old credits"}
    pj.write_folder(folder, first)

    exfat_volume(monkeypatch)
    copy = pj._copy_new

    def disk_full(source, target):
        if Path(target).name == "made.txt":
            raise OSError(errno.ENOSPC, "No space left on device")
        return copy(source, target)

    monkeypatch.setattr(pj, "_copy_new", disk_full)
    newer = {**first, "project.json": json.dumps({**PROJECT, "bpm": 120}).encode(), "made.txt": b"new credits"}
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, newer)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    pj.write_folder(folder, newer)
    got = pj.read_folder(folder)
    assert got["project.json"] == newer["project.json"]
    assert (folder / "made.txt").read_bytes() == b"new credits"
    assert json.loads((folder / "tandem.json").read_bytes())["made"] == hashlib.sha256(b"new credits").hexdigest()


def test_a_failed_first_save_never_replaces_a_file_at_its_private_name_where_rename_cannot_refuse(tmp_path, monkeypatch):
    # JAM.1a: with no rename that refuses to replace, the rollback's private `.undo` name may already hold a file (an
    # interrupted rollback, a sync); rollback must leave it alone.
    write, token = pj._write_file, pj.secrets.token_hex
    state = {"rolling": False}

    def no_space_for_project(where, name, data):
        if name == "project.json":
            state["rolling"] = True
            raise OSError(errno.ENOSPC, "No space left on device")
        return write(where, name, data)

    picks = iter(["0badf00d"] * 4)

    def token_hex(size):
        return (next(picks, None) or token(size)) if state["rolling"] else token(size)

    folder = pj.prepare_save_folder(tmp_path / "Song")
    taken = {folder / f".{name}.0badf00d.undo": f"an earlier rollback's {name}".encode() for name in ["original.wav", "tandem.json"]}
    for path, data in taken.items():
        path.write_bytes(data)
    monkeypatch.setattr(pj, "_write_file", no_space_for_project)
    exfat_volume(monkeypatch)
    monkeypatch.setattr(pj.secrets, "token_hex", token_hex)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, {**_blank_song("first"), "original.wav": wav_bytes(0.2)})
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    assert {path: path.read_bytes() for path in taken} == taken
    assert sorted(p.name for p in folder.iterdir()) == sorted(path.name for path in taken)


def test_a_first_save_with_no_spare_descriptor_leaves_nothing_behind(tmp_path, monkeypatch):
    # #214 review round 19: the descriptor the rollback needs is taken before the recording is put in place, so a save
    # that cannot take it stops with nothing published and the folder is still empty for the next Save.
    song = {**_blank_song("first"), "original.wav": wav_bytes(0.2)}
    folder = pj.prepare_save_folder(tmp_path / "Song")
    monkeypatch.setattr(os, "dup", lambda fd: (_ for _ in ()).throw(OSError(errno.EMFILE, "Too many open files")))
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.EMFILE
    monkeypatch.undo()
    assert [p.name for p in folder.iterdir()] == []
    pj.write_folder(pj.prepare_save_folder(folder), song)
    assert pj.read_folder(folder)["original.wav"] == song["original.wav"]


@pytest.mark.parametrize("full_at, chat", [("original.wav", False), ("project.json", False),
                                          ("project.json", True), ("tandem.json", True)])
@pytest.mark.parametrize("partial", [False, True], ids=["no-bytes", "partial-write"])
def test_a_full_disk_without_moves_rolls_back_first_save_and_allows_retry(tmp_path, monkeypatch, full_at, chat, partial):
    folder = pj.prepare_save_folder(tmp_path / "Song")
    song = {"project.json": b'{"notes":[],"drums":[]}', "original.wav": wav_bytes(0.2)}
    if chat:
        song["conversation.json"] = json.dumps({"format": "tandem-conversation", "notes": ["first"]}).encode()
    exfat_volume(monkeypatch)
    write_file, real_write = pj._write_file, pj.os.write
    state = {"full": False, "partial_written": False}

    def fail_writes(fd, data):
        if state["full"]:
            if partial and not state["partial_written"]:
                state["partial_written"] = True
                return real_write(fd, bytes(data[:max(1, len(data) // 2)]))
            raise OSError(errno.ENOSPC, "disk full")
        return real_write(fd, data)

    def fill_at_name(where, name, data):
        if name == full_at:
            state["full"] = True
            if name == "tandem.json":
                assert pj.CONVERSATION_PENDING_KEY in json.loads(data)
        return write_file(where, name, data)

    monkeypatch.setattr(pj.os, "write", fail_writes)
    monkeypatch.setattr(pj, "_write_file", fill_at_name)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    assert state["full"] and state["partial_written"] == partial
    monkeypatch.setattr(pj.os, "write", real_write)
    monkeypatch.setattr(pj, "_write_file", write_file)
    assert list(folder.iterdir()) == []
    pj.write_folder(pj.prepare_save_folder(folder), song)
    assert pj.read_folder(folder)["original.wav"] == song["original.wav"]


@pytest.mark.parametrize("replace", [True, False], ids=["replacement", "in-place"])
def test_exfat_rollback_keeps_only_another_apps_recording(tmp_path, monkeypatch, replace):
    folder = pj.prepare_save_folder(tmp_path / "Song")
    song = {**_blank_song("first"), "original.wav": wav_bytes(0.2), "polished.wav": wav_bytes(0.1)}
    exfat_volume(monkeypatch)
    write_file = pj._write_file

    def full(fd, data):
        raise OSError(errno.ENOSPC, "disk full")

    def edit_before_rollback(where, name, data):
        if name == "project.json":
            recording = where / "original.wav"
            if replace:
                recording.unlink()
            recording.write_bytes(b"another app's bytes")
            monkeypatch.setattr(pj.os, "write", full)
        return write_file(where, name, data)

    monkeypatch.setattr(pj, "_write_file", edit_before_rollback)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, song)
    assert error.value.errno == errno.ENOSPC
    assert {p.name: p.read_bytes() for p in folder.iterdir()} == {"original.wav": b"another app's bytes"}


def test_exfat_failed_copy_keeps_only_the_partial_target_another_process_edited(tmp_path, monkeypatch):
    exfat_volume(monkeypatch)
    source = tmp_path / "source"
    source.write_bytes(b"source payload")
    write = pj.os.write

    def fill_disk(fd, data):
        nonlocal full
        if not full:
            full = True
            count = write(fd, data[:3])
            if target == edited:
                target.write_bytes(b"another process")
            return count
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(pj.os, "write", fill_disk)
    edited = tmp_path / "edited"
    for target in (edited, tmp_path / "partial"):
        full = False
        with pytest.raises(OSError) as error:
            pj._copy_new(source, target)
        assert error.value.errno == errno.ENOSPC
        assert {p.name: p.read_bytes() for p in tmp_path.iterdir()} == {
            "source": b"source payload", "edited": b"another process"}


def test_three_exfat_saves_leave_only_the_current_files_and_two_old_credit_holds(tmp_path, monkeypatch):
    exfat_volume(monkeypatch)
    folder = pj.prepare_save_folder(tmp_path / "Song")
    song = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes()}
    for credits in (b"one", b"two", b"three"):
        song["made.txt"] = credits
        song["conversation.json"] = json.dumps({"format": "tandem-conversation", "version": 1,
                                                "turns": [], "notes": [credits.decode()]}).encode()
        pj.write_folder(folder, song)
    holds = list(folder.glob(".made.txt.*.hold"))
    assert sorted(p.read_bytes() for p in holds) == [b"one", b"two"]
    assert {p.name for p in folder.iterdir()} == {*song, "tandem.json", *(p.name for p in holds)}
    assert all((folder / name).read_bytes() == data for name, data in song.items())


@pytest.mark.parametrize("atomic", [True, False], ids=["atomic-move", "rename-fallback"])
def test_full_disk_exclusive_copy_leaves_no_partial_target(tmp_path, monkeypatch, atomic):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"source payload")
    if not atomic:
        exfat_volume(monkeypatch)
    write = pj.os.write
    calls = []

    def partial_then_full(fd, data):
        if not calls:
            calls.append(True)
            return write(fd, bytes(data[:3]))
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(pj.os, "write", partial_then_full)
    with pytest.raises(OSError) as error:
        pj._copy_new(source, target)
    assert error.value.errno == errno.ENOSPC
    assert source.read_bytes() == b"source payload"
    assert list(tmp_path.iterdir()) == [source]


@pytest.mark.parametrize("atomic", [True, False], ids=["atomic-move", "rename-fallback"])
def test_failed_exclusive_copy_keeps_bytes_another_process_wrote(tmp_path, monkeypatch, atomic):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"source payload")
    if not atomic:
        exfat_volume(monkeypatch)
    write, calls = pj.os.write, []

    def edit_then_full(fd, data):
        if not calls:
            calls.append(True)
            return write(fd, bytes(data[:3]))
        target.write_bytes(b"another process's bytes")
        raise OSError(errno.ENOSPC, "disk full")

    monkeypatch.setattr(pj.os, "write", edit_then_full)
    with pytest.raises(OSError) as error:
        pj._copy_new(source, target)
    assert error.value.errno == errno.ENOSPC
    assert source.read_bytes() == b"source payload"
    assert target.read_bytes() == b"another process's bytes"


@pytest.mark.parametrize("atomic", [True, False], ids=["atomic-move", "rename-fallback"])
def test_project_backup_full_disk_failure_leaves_no_partial_hold(tmp_path, monkeypatch, atomic):
    folder = tmp_path / "Song"
    folder.mkdir()
    initial = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes()}
    pj.write_folder(folder, initial)
    if not atomic:
        exfat_volume(monkeypatch)
    write, calls = pj.os.write, []

    def fail_backup(fd, data):
        mine = os.fstat(fd)
        for path in folder.glob("*project-backup*"):
            there = path.stat()
            if (mine.st_dev, mine.st_ino) != (there.st_dev, there.st_ino):
                continue
            if not calls:
                calls.append(True)
                return write(fd, bytes(data[:3]))
            raise OSError(errno.ENOSPC, "disk full")
        return write(fd, data)

    monkeypatch.setattr(pj.os, "write", fail_backup)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, {**initial, "project.json": json.dumps({**PROJECT, "bpm": 123}).encode()})
    assert error.value.errno == errno.ENOSPC
    assert (folder / "project.json").read_bytes() == initial["project.json"]
    assert not list(folder.glob(".*.hold"))
    assert not [path for path in folder.iterdir() if ".project-backup" in path.name or path.name.endswith(".unmade")]
    assert calls


def test_a_failed_exclusive_copy_needs_no_space_to_remove_its_empty_target(tmp_path, monkeypatch):
    source, target = tmp_path / "source", tmp_path / "target"
    source.write_bytes(b"source payload")
    exfat_volume(monkeypatch)
    monkeypatch.setattr(pj.os, "write", lambda *args, **kwargs: (_ for _ in ()).throw(
        OSError(errno.ENOSPC, "disk full")))
    with pytest.raises(OSError) as error:
        pj._copy_new(source, target)
    assert error.value.errno == errno.ENOSPC
    monkeypatch.undo()
    assert source.read_bytes() == b"source payload"
    assert not target.exists()


def test_two_credit_changes_without_atomic_moves_leave_old_bytes_only_under_hidden_holds(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    first = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes(), "made.txt": b"credits one"}
    pj.write_folder(folder, first)
    exfat_volume(monkeypatch)
    pj.write_folder(folder, {**first, "made.txt": b"credits two"})
    pj.write_folder(folder, {**first, "made.txt": b"credits three"})
    names = sorted(path.name for path in folder.iterdir())
    holds = sorted((path.name, path.read_bytes()) for path in folder.iterdir() if path.name.endswith(".hold"))
    assert len(names) == 6
    assert sorted(data for _, data in holds) == [b"credits one", b"credits two"]
    assert all(name.startswith(".made.txt.") for name, _ in holds)
    assert not any("made-kept" in name for name in names)
    assert {path.name: path.read_bytes() for path in folder.iterdir() if not path.name.endswith(".hold")} == {
        "project.json": first["project.json"], "original.wav": first["original.wav"],
        "made.txt": b"credits three", "tandem.json": (folder / "tandem.json").read_bytes()}


def test_atomic_conversation_retirement_uses_hold_and_keeps_a_changed_file(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    aside = folder / ".conversation.json.aside"
    aside.write_bytes(TALK)
    rename, moves = pj._rename_noreplace, []

    def record_move(source, target):
        moves.append((Path(source).name, Path(target).name))
        rename(source, target)
        if Path(source) == aside and Path(target).name.endswith(".hold"):
            Path(target).write_bytes(b"edited conversation")

    monkeypatch.setattr(pj, "_rename_noreplace", record_move)
    pj._retire_aside(folder, aside, hashlib.sha256(TALK).hexdigest(), pj.CONVERSATION)
    assert any(src == aside.name and dst.startswith(".conversation.json.") and dst.endswith(".hold")
               for src, dst in moves)
    kept = [path for path in folder.iterdir() if path.name.startswith("conversation-kept-")]
    assert len(kept) == 1
    assert kept[0].read_bytes() == b"edited conversation"


@pytest.mark.parametrize("atomic", [True, False], ids=["atomic-move", "rename-fallback"])
def test_conversation_retirement_keeps_bytes_changed_after_the_move(tmp_path, monkeypatch, atomic):
    folder = tmp_path / "Song"
    folder.mkdir()
    aside = folder / ".conversation.json.aside"
    aside.write_bytes(TALK)
    if not atomic:
        exfat_volume(monkeypatch)
    move, changed = pj._move_new, b"conversation edited before retirement check"

    def edit_after_move(path, names):
        result = move(path, names)
        if Path(path) == aside:
            result.write_bytes(changed)
        return result

    monkeypatch.setattr(pj, "_move_new", edit_after_move)
    pj._retire_aside(folder, aside, hashlib.sha256(TALK).hexdigest(), pj.CONVERSATION)
    kept = list(folder.glob("conversation-kept-*.json"))
    assert len(kept) == 1
    assert kept[0].read_bytes() == changed


def test_undoing_new_chat_keeps_bytes_changed_during_the_move(tmp_path, monkeypatch):
    folder = tmp_path / "Song"
    folder.mkdir()
    chat = folder / pj.CONVERSATION
    chat.write_bytes(NEWER_TALK)
    changed = b"another app's chat"
    move = pj._move_new

    def edit_after_move(path, names):
        result = move(path, names)
        if Path(path) == chat:
            result.write_bytes(changed)
        return result

    monkeypatch.setattr(pj, "_move_new", edit_after_move)
    held = []
    assert not pj._swap_made(folder, hashlib.sha256(NEWER_TALK).hexdigest(), None, pj.CONVERSATION, held)
    assert any(path.read_bytes() == changed for path in folder.iterdir())


@pytest.mark.parametrize("fail_at", [pj.CONVERSATION, "project.json"], ids=["new-chat", "project"])
def test_exfat_later_save_full_disk_restores_old_chat_and_can_retry(tmp_path, monkeypatch, fail_at):
    folder = tmp_path / "Song"
    folder.mkdir()
    old = {"project.json": json.dumps(PROJECT).encode(), "original.wav": wav_bytes(), "conversation.json": TALK}
    pj.write_folder(folder, old)
    newer = {**old, "project.json": json.dumps({**PROJECT, "bpm": 120}).encode(), "conversation.json": NEWER_TALK}
    exfat_volume(monkeypatch)
    write_file, stage_file = pj._write_file, pj._stage_file

    def fail_at_target(where, name, data):
        if name == fail_at:
            raise OSError(errno.ENOSPC, "disk full")
        write_file(where, name, data)

    def fail_conversation_stage(where, name, data):
        if fail_at == pj.CONVERSATION and name == pj.CONVERSATION:
            raise OSError(errno.ENOSPC, "disk full")
        return stage_file(where, name, data)

    monkeypatch.setattr(pj, "_write_file", fail_at_target)
    monkeypatch.setattr(pj, "_stage_file", fail_conversation_stage)
    with pytest.raises(OSError) as error:
        pj.write_folder(folder, newer)
    assert error.value.errno == errno.ENOSPC
    assert (folder / "conversation.json").read_bytes() == TALK
    assert not list(folder.glob("conversation-kept-*.json"))
    monkeypatch.undo()
    pj.write_folder(folder, newer)
    assert (folder / "conversation.json").read_bytes() == NEWER_TALK
    assert json.loads((folder / "project.json").read_bytes())["bpm"] == 120


def test_a_tandem_file_that_cannot_say_which_conversation_was_committed_opens_without_one():
    # #214 review round 15: a folder whose save stopped after the new conversation replaced the visible one, over a song
    # with the same project bytes, zipped as it shows: the committed conversation was moved aside and is not in the file,
    # and both bindings name this project, so the file opens without a conversation rather than with the new song's.
    old, new = _blank_song("old"), _blank_song("new")
    sha = lambda data: hashlib.sha256(data).hexdigest()
    meta = {"format": "tandem-bundle", "version": 1, "name": "Song", "conversation": True,
            "conversation_project": sha(old["project.json"]), "conversation_sha": sha(old["conversation.json"]),
            "conversation_pending": {"project": sha(new["project.json"]), "sha": sha(new["conversation.json"])}}
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as z:
        z.writestr("tandem.json", json.dumps(meta))
        z.writestr("project.json", new["project.json"])
        z.writestr("conversation.json", new["conversation.json"])
    assert "conversation.json" not in pj.files_from_bundle(out.getvalue())


def test_a_tandem_file_extracted_into_a_folder_opens_with_its_conversation(tmp_path):
    # #214 review round 14: writeBundle marks the conversation without binding it to a project (`"conversation": true`
    # alone); the same files unzipped as a project folder open with it, and a save there binds it.
    folder = tmp_path / "Song"
    folder.mkdir()
    with zipfile.ZipFile(io.BytesIO(bundle({"original.wav": wav_bytes(), "conversation.json": TALK}))) as z:
        z.extractall(folder)
    assert "conversation_project" not in json.loads((folder / "tandem.json").read_bytes())
    assert pj.read_folder(folder)["conversation.json"] == TALK
    files = pj.read_folder(folder)
    pj.write_folder(folder, {**files, "project.json": json.dumps({**PROJECT, "bpm": 120}).encode()})
    meta = json.loads((folder / "tandem.json").read_bytes())
    assert meta["conversation_sha"] == hashlib.sha256(TALK).hexdigest() and "conversation_pending" not in meta
    assert pj.read_folder(folder)["conversation.json"] == TALK
