"""PROV.1: who made each part, recorded at each edit in a real Chromium and carried by Export stems (made.txt and every
WAV's ICMT comment) and Export WAV. The chat's own melody note is the AI's, Generate's chords are Tandem's, and a draft
from before PROV.1 is of unknown origin. Only the model's text is canned (e2e runs without provider credentials).

The example song is written by Tandem's own generator (EXAMPLE_SONG's `made`): a melody and drums.
"""
import io
import json
import zipfile

from playwright.sync_api import expect

from conftest import show_part
from test_actions import ask
from test_studio import IDB_DRAFT, IDB_PUT


def download(page, button):
    with page.expect_download(timeout=60_000) as info:
        page.click(button)
    with open(info.value.path(), "rb") as f:
        return f.read()


def icmt(wav):
    """The ICMT comment of a WAV, read with a RIFF walk of our own (not bundle.js)."""
    at = 12
    while at + 8 <= len(wav):
        cid, size = wav[at:at + 4], int.from_bytes(wav[at + 4:at + 8], "little")
        if cid == b"LIST" and wav[at + 8:at + 12] == b"INFO":
            p = at + 12
            while p + 8 <= at + 8 + size:
                sub, n = wav[p:p + 4], int.from_bytes(wav[p + 4:p + 8], "little")
                if sub == b"ICMT":
                    return wav[p + 8:p + 8 + n].rstrip(b"\0").decode("utf-8")
                p += 8 + n + (n & 1)
        at += 8 + size + (size & 1)
    return None


def made(page):
    return (page.evaluate(IDB_DRAFT) or {}).get("made")


TANDEM = "Written by Tandem's own generator (written rules, no AI model)"
AI = "the AI chat (a language model)"


def test_generated_chords_are_tandems_the_chats_note_the_ais_and_every_export_says_so(studio):
    import tandem_backend as server
    page = studio
    page.click("#demo")
    page.wait_for_function("() => document.getElementById('notecount').textContent !== ''")
    show_part(page, "harmony")
    page.select_option("#harmonystyle", "chords")
    page.select_option("#harmonykey", "0:major")
    page.click("#genharmony")
    expect(page.locator("#status")).to_contain_text("in C major")
    assert made(page) == {"notes": ["tandem"], "drums": ["tandem"], "harmony": ["tandem"]}

    show_part(page, "song")
    page.uncheck("#melodylock")
    req, prompt = ask(page, server, json.dumps({"reply": "One more note.", "actions": [
        {"type": "add_note", "pitch": 72, "start": 5, "duration": 0.5}, {"type": "generate_harmony", "style": "chords"}]}), "end it higher")
    assert req.project.made is not None and '"made"' not in prompt, "the page sends made, the model never sees it"
    expect(page.locator("#status")).to_contain_text("Applied 2 AI edit(s)")
    assert made(page) == {"notes": ["tandem", "ai"], "drums": ["tandem"], "harmony": ["tandem"]}, \
        "the model's note is the AI's; the chords it asked for are still Tandem's generator's"

    z = zipfile.ZipFile(io.BytesIO(download(page, "#exportstems")))
    text = z.read("made.txt").decode()
    assert f"Melody: {TANDEM}, then changed by {AI}." in text.splitlines()
    assert f"Chords: {TANDEM}." in text.splitlines()
    assert f"Drums: {TANDEM}." in text.splitlines()
    for name in z.namelist():
        if name.endswith(".wav"):
            comment = icmt(z.read(name))
            assert comment.startswith("Made with Tandem. Who made each part: ") and f"then changed by {AI}" in comment, name
    wav = download(page, "#exportwav")
    assert icmt(wav) == icmt(z.read("mix.wav")), "Export WAV says what the stems' mix says"
    song = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle")))
    assert song.read("made.txt").decode() == text, "Save song's Tandem file carries the same made.txt"

    page.click("#undo")
    assert made(page) == {"notes": ["tandem"], "drums": ["tandem"], "harmony": ["tandem"]}, "Undo takes the maker back with the note"


def test_a_draft_from_before_prov1_is_of_unknown_origin_and_a_new_song_is_the_persons(studio):
    page = studio
    old = {"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
           "notes": [{"m": 60, "t": 0, "d": 0.5}, {"m": 64, "t": 0.5, "d": 0.5}], "drums": [{"k": "kick", "t": 0}]}
    page.evaluate(IDB_PUT, ["draft", old])
    page.reload()
    page.wait_for_function("() => document.getElementById('notecount').textContent !== ''")
    z = zipfile.ZipFile(io.BytesIO(download(page, "#exportstems")))
    lines = z.read("made.txt").decode().splitlines()
    assert "Melody: Of unknown origin (made before Tandem kept track of who made each part)." in lines
    assert "Drums: Of unknown origin (made before Tandem kept track of who made each part)." in lines

    page.click("#addnote")
    assert made(page) == {"notes": ["unknown", "person"]}, "an added note does not make the old notes the person's"
