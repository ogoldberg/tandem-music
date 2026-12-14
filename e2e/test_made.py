"""PROV.1: who made each part, recorded at each edit in a real Chromium and carried by Export stems (made.txt and every
WAV's ICMT comment) and Export WAV. The chat's own melody note is the AI's, Generate's chords are Tandem's, and a draft
from before PROV.1 is of unknown origin. Only the model's text is canned (e2e runs without provider credentials).

The example song is written by Tandem's own generator (EXAMPLE_SONG's `made`): a melody and drums.
"""
import io
import json
import re
import zipfile

import pytest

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
            assert icmt(z.read(name)).startswith("Made with Tandem. Who made each part: "), name
    # #198 review round 8: each WAV names what is heard in it: the mix every part in it, a stem its own part.
    assert f"Melody: {TANDEM}, then changed by {AI}." in icmt(z.read("mix.wav"))
    assert icmt(z.read("melody.wav")) == f"Made with Tandem. Who made each part: Melody: {TANDEM}, then changed by {AI}."
    assert icmt(z.read("harmony.wav")) == f"Made with Tandem. Who made each part: Chords: {TANDEM}."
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


def test_an_intro_moves_the_ais_melody_without_taking_its_credit_and_a_section_edit_adds_the_person(studio, tmp_path):
    """#198 review: Add intro writes the intro's chords and drums (Tandem's) and only moves the rest, whose makers stay;
    deleting the intro moves every note back, which is the person's change to the parts, not a new part of theirs."""
    from test_sections import SONG3
    page = studio
    project = tmp_path / "ai-song.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                   "melody_locked": True, **SONG3,
                                   "made": {"notes": ["ai"], "harmony": ["tandem"], "drums": ["person"]}}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    page.select_option("#introbars", "1")
    page.click("#addintro")
    expect(page.locator("#status")).to_contain_text("Add a one-bar intro")
    assert made(page) == {"notes": ["ai"], "harmony": ["tandem"], "drums": ["person", "tandem"]}, \
        "the moved melody is still the AI's; the intro's copied drums are Tandem's"

    expect(page.locator('.secblock[data-section="0"]')).to_have_attribute("aria-pressed", "true")
    page.evaluate("document.getElementById('sectiondelete').click()")  # its panel is closed in this view
    expect(page.locator("#status")).to_contain_text("Delete Intro")
    assert made(page) == {"notes": ["ai", "person"], "harmony": ["tandem", "person"], "drums": ["person", "tandem"]}


def tone(seconds=2.0, hz=220, rate=44100):
    import wave
    import numpy as np
    t = np.arange(int(rate * seconds)) / rate
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        w.writeframes((0.3 * np.sin(2 * np.pi * hz * t) * 32767).astype("<i2").tobytes())
    return out.getvalue()


def test_export_stems_names_the_band_and_its_model_in_made_txt(studio, tmp_path):
    """#198 review: a song with a take, chords, a starter beat and a band (opened from a Tandem file, as the Mac app saves
    it) exports stems whose made.txt names the band's model."""
    from test_sections import SONG3
    page = studio
    project = {"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano", "melody_locked": True,
               **SONG3, "band": {"id": "band-1", "style": "lo-fi band", "follows": "melody", "seconds": 2},
               "made": {"notes": ["person"], "harmony": ["tandem"], "drums": ["tandem"]}}
    bundle = tmp_path / "band.tandem.zip"
    with zipfile.ZipFile(bundle, "w") as z:
        z.writestr("tandem.json", json.dumps({"format": "tandem-bundle", "version": 1, "name": "Band song"}))
        z.writestr("project.json", json.dumps(project))
        z.writestr("original.wav", tone(hz=330))
        z.writestr("band.wav", tone())
    page.set_input_files("#projectfile", str(bundle))
    expect(page.locator("#status")).to_have_text("Opened Band song with its recordings.")
    z = zipfile.ZipFile(io.BytesIO(download(page, "#exportstems")))
    assert "band.wav" in z.namelist()
    lines = z.read("made.txt").decode().splitlines()
    assert 'Band: Generated by an AI model (MusicGen-Melody) following your melody, in the style "lo-fi band".' in lines
    assert f"Chords: {TANDEM}." in lines and f"Drums: {TANDEM}." in lines
    assert "Your voice as recorded: Your recording, as you sang it." in lines
    # #198 review round 11: band.wav passed on alone names its model too, from the studio's own credit callback.
    band = icmt(z.read("band.wav"))
    assert 'Band: Generated by an AI model (MusicGen-Melody) following your melody, in the style "lo-fi band".' in band, band
    # #198 review round 6: the standalone mix (Export WAV) names the band and every other part it holds too.
    comment = icmt(download(page, "#exportwav"))
    for line in ['Band: Generated by an AI model (MusicGen-Melody) following your melody, in the style "lo-fi band".',
                 "Melody: Made by you.", f"Chords: {TANDEM}.", f"Drums: {TANDEM}."]:
        assert line in comment, (line, comment)


def test_a_mix_says_how_the_voice_it_rendered_was_made_when_the_take_changes_while_it_renders(studio, tmp_path):
    """#198 review: the comment describes the voice the export started rendering (here the polished take), even when a
    new take, which drops the polished one, comes in before the render is written."""
    from test_studio import import_recording, tone_wav
    page = studio
    page.click("#demo")  # notes, so the render has a part to hold after it has chosen the voice
    import_recording(page, tone_wav(tmp_path / "take-1.wav"))
    page.click("#polish")
    expect(page.locator("#status")).to_have_text("Vocal polished. Compare Original and Polished.")
    show_part(page, "voice")
    page.click("#mute-voice")
    page.evaluate("""() => { const o = OfflineAudioContext.prototype.startRendering; let armed = true;
      window.releaseRender = null;
      OfflineAudioContext.prototype.startRendering = function () {
        if (!armed) return o.call(this);
        armed = false;
        return new Promise(r => { window.releaseRender = () => r(o.call(this)); }); }; }""")
    with page.expect_download(timeout=60_000) as info:
        page.click("#exportwav")
        page.wait_for_function("() => !!window.releaseRender")
        page.set_input_files("#audiofile", str(tone_wav(tmp_path / "take-2.wav", seconds=0.5)))
        expect(page.locator("#status")).to_contain_text("Recorded Take 2.", timeout=10000)
        page.evaluate("() => window.releaseRender()")
    with open(info.value.path(), "rb") as f:
        comment = icmt(f.read())
    assert "Your voice: Your recording, cleaned up by Tandem (EQ, noise gate and compression, no AI model)." in comment, comment


def test_a_tuned_voice_for_a_take_that_changed_while_it_was_tuned_is_not_kept(studio, tmp_path):
    """#198 review round 4: the tuned voice is credited with the take it was made from, so a result that comes back after
    another take came in is dropped instead of being kept as the new take's."""
    from test_studio import import_recording, tone_wav
    page = studio
    show_part(page, "voice")
    import_recording(page, tone_wav(tmp_path / "take-1.wav"))
    page.select_option("#tuneengine", "server")
    held = []
    page.route("**/api/tune*", lambda route: held.append(route))
    page.click("#tune")
    for _ in range(300):
        if held:
            break
        page.wait_for_timeout(100)
    assert held, "Tune never sent the take"
    page.set_input_files("#audiofile", str(tone_wav(tmp_path / "take-2.wav", seconds=0.5)))
    expect(page.locator("#status")).to_contain_text("Recorded Take 2.", timeout=10000)
    held[0].continue_()
    expect(page.locator("#status")).to_have_text(
        "The recording changed while it was being tuned, so the result was not kept. Tune it again.", timeout=60_000)
    expect(page.locator("#playtuned")).to_be_disabled()


def fake_separation(page, vocal):
    """The Mac app's desktop routes, answered by the test (separation runs no model here): Separate gives `vocal` as
    the separated voice and a tone as the music."""
    page.add_init_script("window.tandemLaunch = {header: 'x-tandem-launch', secret: 's'}")

    def desktop(route):
        path = route.request.url.split("/api/desktop/", 1)[1]
        if path == "models":
            body = {"models": [{"id": "htdemucs", "installed": True, "missing_packages": [], "size": 1}]}
        elif path == "ai":
            body = {"providers": [{"id": "openai-compatible", "label": "OpenAI-compatible", "needs_key": True}],
                    "provider": None, "model": "", "has_key": False, "ready": False}
        elif path == "separate":
            body = {"id": "j"}
        elif path == "jobs/j":
            body = {"state": "done", "progress": 1}
        elif path.startswith("separate/j/"):
            return route.fulfill(status=200, content_type="audio/wav",
                                 body=vocal if path.endswith("vocal.wav") else tone())
        else:
            raise AssertionError("unexpected desktop request " + path)
        route.fulfill(status=200, content_type="application/json", body=json.dumps(body))

    page.route("**/api/desktop/**", desktop)
    page.reload()
    page.wait_for_function("() => document.getElementById('notecount').textContent !== ''")


def test_a_harmony_sung_from_the_separated_voice_says_demucs_separated_it(studio, tmp_path):
    """#198 review round 4: Sing it in my voice on a separated take records `separated` in voice2_sung, and Export stems'
    made.txt says the sung harmony came from Demucs' separated voice. #198 round 7: it keeps who made the line it was sung
    on (voice2_sung.made), and made.txt names them after the harmony voice has changed. The Mac app's desktop routes are
    answered by the test (separation runs no model here); the singing is the real server's WORLD tuning."""
    from test_sung_harmony import project_file, sung_take
    from test_studio import import_recording
    page = studio
    take = sung_take(tmp_path / "take.wav")
    fake_separation(page, take.read_bytes())
    import_recording(page, take)
    song = project_file(tmp_path / "song.json")
    song.write_text(json.dumps({**json.loads(song.read_text()), "made": {"voice2": ["ai", "person"]}}))
    page.set_input_files("#projectfile", str(song))
    expect(page.locator("#voice2count")).to_have_text("3 notes")
    show_part(page, "voice")
    page.click("#separate")
    expect(page.locator("#status")).to_contain_text("Separated the voice from the music.")
    show_part(page, "voice2")
    page.click("#singvoice2")
    expect(page.locator("#status")).to_contain_text("Sang the harmony voice in your voice on the server", timeout=120_000)
    draft = page.evaluate(IDB_DRAFT)
    assert draft["voice2_sung"].get("separated") is True
    assert draft["voice2_sung"].get("made") == ["ai", "person"]

    # The harmony voice changes after it was sung (the melody, of unknown origin, duplicated into it): the recording
    # still follows the line it was sung on, and made.txt names that line's makers.
    page.select_option("#voice2interval", "third_up")
    page.click("#voice2dup")
    expect(page.locator("#status")).to_contain_text("into the harmony voice")
    assert made(page)["voice2"] == ["unknown", "ai", "person"]
    z = zipfile.ZipFile(io.BytesIO(download(page, "#exportstems")))
    lines = z.read("made.txt").decode().splitlines()
    assert ("Sung harmony: Your recording, separated from the music behind it by an AI model (Demucs), then moved onto "
            "the harmony voice's notes by Tandem (the WORLD vocoder, no AI model). The notes it follows: Written by the "
            "AI chat (a language model), then changed by you.") in lines, lines



def test_how_it_grew_credits_demucs_for_the_voice_it_rendered_when_the_take_goes_back_while_it_renders(studio, tmp_path):
    """#198 review round 12: Export how it grew renders the separated, polished voice it started with, and its comment
    says Demucs separated it even when Use the full recording comes in before the render is written."""
    from test_studio import import_recording, tone_wav
    page = studio
    take = tone_wav(tmp_path / "take.wav")
    fake_separation(page, take.read_bytes())
    page.click("#demo")  # notes, so the render has a part to hold after it has chosen the voices
    import_recording(page, take)
    show_part(page, "voice")
    page.click("#separate")
    expect(page.locator("#status")).to_contain_text("Separated the voice from the music.")
    page.click("#polish")
    expect(page.locator("#status")).to_contain_text("Vocal polished.")
    page.evaluate("""() => { const o = OfflineAudioContext.prototype.startRendering; let armed = true;
      window.releaseRender = null;
      OfflineAudioContext.prototype.startRendering = function () {
        if (!armed) return o.call(this);
        armed = false;
        return new Promise(r => { window.releaseRender = () => r(o.call(this)); }); }; }""")
    with page.expect_download(timeout=60_000) as info:
        page.click("#exportevolution")
        page.wait_for_function("() => !!window.releaseRender")
        page.click("#usefull")
        page.wait_for_function("() => document.getElementById('usefull').disabled")
        page.evaluate("() => window.releaseRender()")
    with open(info.value.path(), "rb") as f:
        comment = icmt(f.read())
    assert re.search(r"Your voice, cleaned up: Your recording, separated .*Demucs.*then cleaned up", comment), comment


def test_how_it_grew_does_not_credit_a_separated_voice_that_ends_before_its_section(studio, tmp_path):
    """#198 review round 12: a one-second separated voice is silent in its own section (the melody comes in later), so
    Export how it grew plays nothing there and its comment does not name Demucs."""
    import numpy as np
    from test_studio import import_recording
    page = studio
    take = tmp_path / "take.wav"
    take.write_bytes(tone(seconds=1.0))
    fake_separation(page, tone(seconds=1.0, hz=330))
    import_recording(page, take)
    open_project(page, tmp_path, {"notes": [{"m": 60 + 2 * i, "t": 4 + i * 0.5, "d": 0.4} for i in range(4)],
                                  "drums": []})
    expect(page.locator("#notecount")).to_contain_text("4")
    show_part(page, "voice")
    page.click("#separate")
    expect(page.locator("#status")).to_contain_text("Separated the voice from the music.")
    wav = download(page, "#exportevolution")
    expect(page.locator("#status")).to_contain_text("Exported how the song grew")
    status = page.locator("#status").text_content()
    comment = icmt(wav)
    assert "Demucs" not in comment and "Melody:" in comment, (comment, status)
    import wave
    with wave.open(io.BytesIO(wav)) as w:
        rate = w.getframerate()
        x = np.frombuffer(w.readframes(w.getnframes()), "<i2").astype(np.float64) / 32767
    # The take ends at 1 s; the separated voice's section (2 to 4 s of a 6 s song in three) is silent; the melody
    # comes in from 4 s.
    assert np.max(np.abs(x[int(1.05 * rate):int(3.95 * rate)])) < 1e-3, status
    assert np.max(np.abs(x[int(4.2 * rate):int(5.8 * rate)])) > 0.01, status


def open_project(page, tmp_path, fields, name="song.json"):
    path = tmp_path / name
    path.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                "melody_locked": True, **fields}))
    page.set_input_files("#projectfile", str(path))
    expect(page.locator("#status")).to_have_text("Project opened")


# A four-note tune in C major, two bars at 120 bpm.
FOUR = [{"m": 60, "t": 0, "d": 0.9}, {"m": 64, "t": 1, "d": 0.9}, {"m": 67, "t": 2, "d": 0.9}, {"m": 72, "t": 3, "d": 0.9}]


def test_make_it_a_song_keeps_the_ais_melody_and_credits_tandem_for_what_it_adds(browser, server_url, tmp_path):
    """#198 round 5: Make it a song moves and copies the AI's melody (an intro, three times round): the melody stays the
    AI's with Tandem's copies after it, and the chords and beat it writes are Tandem's."""
    from test_guided import RAW_DRAFT, guided_page, open_view
    from test_studio import wait_until
    with guided_page(browser, server_url) as page:
        path = tmp_path / "ai-tune.json"
        path.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                    "melody_locked": True, "notes": FOUR, "drums": [], "made": {"notes": ["ai"]}}))
        page.set_input_files("#projectfile", str(path))
        expect(page.locator("#notecount")).to_have_text("4 notes")
        open_view(page, "sections")
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 1 of 3: Three times round"))
        page.click("#shapekeep")
        expect(page.locator("#shapetrial")).to_be_hidden()
        wait_until(page, f"async () => (JSON.parse(await ({RAW_DRAFT})()).sections || []).length > 1", "the shape in the draft")
        p = json.loads(page.evaluate(RAW_DRAFT))
        assert len(p["notes"]) > len(FOUR) and p["harmony"] and p["drums"]
        assert p["made"] == {"notes": ["ai", "tandem"], "harmony": ["tandem"], "drums": ["tandem"]}


def test_a_transcribed_beat_replaces_the_ais_drums_even_when_a_hit_matches(studio, tmp_path):
    """#198 round 5: Transcribe in rhythm mode writes the drums anew from the person's take, so the AI's credit goes
    even though the new kick is where the AI's was."""
    page = studio
    open_project(page, tmp_path, {"notes": FOUR, "drums": [{"k": "kick", "t": 0}, {"k": "snare", "t": 0.5}],
                                  "made": {"notes": ["person"], "drums": ["ai"]}})
    take = tmp_path / "beat.wav"
    take.write_bytes(tone())
    page.set_input_files("#audiofile", str(take))
    expect(page.locator("#status")).to_contain_text("Recorded")
    page.select_option("#mode", "rhythm")
    page.select_option("#transcriber", "heuristic")
    page.route("**/api/analyze?mode=rhythm", lambda route: route.fulfill(content_type="application/json", body=json.dumps(
        {"duration": 2.0, "notes": [], "drums": [{"k": "kick", "t": 0}, {"k": "hat", "t": 0.25}]})))
    page.click("#analyze")
    expect(page.locator("#status")).to_have_text("Transcription complete")
    assert page.evaluate(IDB_DRAFT)["drums"] == [{"k": "kick", "t": 0}, {"k": "hat", "t": 0.25}]
    assert made(page) == {"notes": ["person"], "drums": ["person"]}


def test_changing_the_one_generated_chord_keeps_tandems_credit_and_adds_the_person(studio, tmp_path):
    """#198 round 5: the chord control changes one chord's own notes; with a single chord every note changes, and the
    part is still Tandem's, changed by the person (not the person's alone)."""
    page = studio
    open_project(page, tmp_path, {"notes": FOUR, "drums": [], "harmony": [{"m": 48, "t": 0, "d": 2}, {"m": 52, "t": 0, "d": 2},
                                                             {"m": 55, "t": 0, "d": 2}],
                                  "made": {"notes": ["person"], "harmony": ["tandem"]}})
    show_part(page, "harmony")
    page.select_option("#harmonykey", "0:major")
    expect(page.locator("#chordstrip .chordsym")).to_have_count(1)
    page.locator("#chordstrip .chordsym").first.click()
    page.locator("#chordkeypicks button", has_text=re.compile("^Dm$")).click()
    expect(page.locator("#undo")).to_have_attribute("title", "Undo: Change chord C to Dm")
    assert made(page) == {"notes": ["person"], "harmony": ["tandem", "person"]}


def test_a_duplicated_ai_melody_is_the_ais_in_the_harmony_voice_then_changed_by_you(studio, tmp_path):
    """#198 review round 6: Duplicate melody copies the AI's notes into the harmony voice, so the copy keeps the AI's
    credit with the person's change after it, and Export WAV says so with the melody muted."""
    page = studio
    open_project(page, tmp_path, {"notes": FOUR, "drums": [], "made": {"notes": ["ai"]}})
    show_part(page, "voice2")
    page.select_option("#voice2interval", "third_up")
    page.click("#voice2dup")
    expect(page.locator("#status")).to_contain_text("into the harmony voice")
    assert made(page) == {"notes": ["ai"], "voice2": ["ai", "person"]}
    show_part(page, "melody")
    page.click("#mute-melody")
    comment = icmt(download(page, "#exportwav"))
    assert f"Harmony voice: Written by {AI}, then changed by you." in comment, comment
    assert "Melody:" not in comment, "the muted melody is not in the mix"


def test_make_it_a_song_credits_tandem_for_the_ending_it_writes_when_the_beat_gets_shorter(browser, server_url, tmp_path):
    """#198 review round 6: a one-bar verse with the AI's kick and the AI's hats running on after it: Make it a song
    copies the verse, writes an ending's kick and snare and cuts the hats, so the beat is shorter and is still partly
    Tandem's."""
    from test_guided import RAW_DRAFT, guided_page, open_view
    from test_studio import wait_until
    hats = [{"k": "hat", "t": 2 + i * 0.25} for i in range(16)]
    with guided_page(browser, server_url) as page:
        path = tmp_path / "ai-beat.json"
        path.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                    "melody_locked": True, "notes": FOUR[:2], "drums": [{"k": "kick", "t": 0}, *hats],
                                    "sections": [{"name": "Verse", "from": 0, "to": 2}],
                                    "made": {"notes": ["person"], "drums": ["ai"]}}))
        page.set_input_files("#projectfile", str(path))
        expect(page.locator("#notecount")).to_have_text("2 notes")
        open_view(page, "chords")
        page.select_option("#gkeysel", "0:major")
        page.click("#gviewdone")
        open_view(page, "sections")
        page.click("#makesong")
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 1 of 3: Three times round"))
        page.click("#shapekeep")
        expect(page.locator("#shapetrial")).to_be_hidden()
        wait_until(page, f"async () => (JSON.parse(await ({RAW_DRAFT})()).sections || []).length > 1", "the shape in the draft")
        p = json.loads(page.evaluate(RAW_DRAFT))
        assert len(p["drums"]) < 17 and any(h["k"] == "snare" for h in p["drums"]), p["drums"]
        assert p["made"]["drums"] == ["ai", "tandem"], p["made"]



@pytest.mark.parametrize("stem", ["vocal", "accompaniment"])
def test_a_song_reopened_with_one_separated_stem_keeps_it_and_its_demucs_credit(studio, tmp_path, stem):
    """#198 review rounds 13 and 14: a Tandem file holding one of the separated stems (vocal.wav or accompaniment.wav)
    but not the other, opened through Open project, keeps the one it has: the polished voice made from the separated
    voice and the mix still say Demucs separated it, Download music is there with the music, and the next Save song
    keeps the stem."""
    from test_sections import SONG3
    page = studio
    project = {"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano", "melody_locked": True,
               **SONG3, "made": {"notes": ["person"]}}
    bundle = tmp_path / "one-stem.tandem.zip"
    with zipfile.ZipFile(bundle, "w") as z:
        z.writestr("tandem.json", json.dumps({"format": "tandem-bundle", "version": 1, "name": "One stem"}))
        z.writestr("project.json", json.dumps(project))
        z.writestr("original.wav", tone(hz=330))
        z.writestr("polished.wav", tone(hz=330))
        z.writestr(stem + ".wav", tone(hz=330 if stem == "vocal" else 220))
    page.set_input_files("#projectfile", str(bundle))
    expect(page.locator("#status")).to_have_text("Opened One stem with its recordings.")
    show_part(page, "voice")
    music = stem == "accompaniment"
    expect(page.locator("#separateinfo")).to_contain_text(
        "Restored the separated " + ("music (the separated voice was not there)" if music
                                     else "voice (the separated music was not there)"))
    if music:
        expect(page.locator("#downloadband")).to_be_enabled()
        expect(page.locator("#playvocal")).to_be_disabled()
        assert icmt(download(page, "#downloadband")) == ("Made with Tandem. Who made each part: The music behind your "
                                                         "voice: Separated from your recording by an AI model (Demucs).")
    else:
        expect(page.locator("#playvocal")).to_be_enabled()
        expect(page.locator("#downloadband")).to_be_disabled()
    demucs = ("Your recording, separated from the music behind it by an AI model (Demucs), then cleaned up by Tandem "
              "(EQ, noise gate and compression, no AI model).")
    whole = "Your recording, cleaned up by Tandem (EQ, noise gate and compression, no AI model)."
    # #198 review round 15: a polished voice that does not say what it was made from (made before Tandem kept that) was
    # made from the separated voice when the file has it; beside the separated music alone it was made from the full
    # recording, which is the take the studio works on without a separated voice.
    if music:
        assert icmt(download(page, "#downloadvocal")) is None
    else:
        assert icmt(download(page, "#downloadvocal")) == "Made with Tandem. Who made each part: Your voice, cleaned up: " + demucs
    page.click("#mute-voice")  # the voice is in the mix once heard
    comment = icmt(download(page, "#exportwav"))
    assert "Your voice: " + (whole if music else demucs) in comment, comment
    names = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle"))).namelist()
    other = "vocal.wav" if music else "accompaniment.wav"
    assert stem + ".wav" in names and other not in names, names


def one_song_file(tmp_path, name, recordings):
    from test_sections import SONG3
    project = {"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano", "melody_locked": True,
               **SONG3, "made": {"notes": ["person"]}}
    path = tmp_path / (name + ".tandem.zip")
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("tandem.json", json.dumps({"format": "tandem-bundle", "version": 1, "name": name}))
        z.writestr("project.json", json.dumps(project))
        for file, data in recordings.items():
            z.writestr(file, data)
    return path


SPLIT_POLISHED = ("Your voice, cleaned up: Your recording, separated from the music behind it by an AI model (Demucs), "
                  "then cleaned up by Tandem (EQ, noise gate and compression, no AI model).")
WHOLE_POLISHED = "Your voice, cleaned up: Your recording, cleaned up by Tandem (EQ, noise gate and compression, no AI model)."


def test_polish_beside_only_the_separated_music_credits_no_demucs(studio, tmp_path):
    """#198 review round 15: with only the separated music kept, Polish works on the full recording (take()), so the
    polished voice, its download and the mix do not say Demucs separated it."""
    page = studio
    path = one_song_file(tmp_path, "Music only", {"original.wav": tone(hz=330), "accompaniment.wav": tone(hz=220)})
    page.set_input_files("#projectfile", str(path))
    expect(page.locator("#status")).to_have_text("Opened Music only with its recordings.")
    page.click("#polish")
    expect(page.locator("#status")).to_contain_text("Vocal polished.")
    assert icmt(download(page, "#downloadvocal")) == "Made with Tandem. Who made each part: " + WHOLE_POLISHED
    show_part(page, "voice")
    page.click("#mute-voice")
    comment = icmt(download(page, "#exportwav"))
    assert "Your voice: " + WHOLE_POLISHED.split(": ", 1)[1] in comment and "Demucs" not in comment, comment
    made_txt = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle"))).read("made.txt").decode()
    assert WHOLE_POLISHED in made_txt, made_txt
    assert "The music behind your voice: Separated from your recording by an AI model (Demucs)." in made_txt, made_txt


def test_a_voice_polished_from_the_separated_voice_keeps_its_demucs_credit_without_it(studio, tmp_path):
    """#198 review round 15: a voice polished from the separated voice, saved, and opened again from a file without
    vocal.wav still says Demucs separated it: in its download, Save song's made.txt and the DAWproject's made.txt and
    metadata."""
    page = studio
    path = one_song_file(tmp_path, "Split", {"original.wav": tone(hz=330), "vocal.wav": tone(hz=330)})
    page.set_input_files("#projectfile", str(path))
    expect(page.locator("#status")).to_have_text("Opened Split with its recordings.")
    page.click("#polish")
    expect(page.locator("#status")).to_contain_text("Vocal polished.")
    saved = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle")))
    assert SPLIT_POLISHED in saved.read("made.txt").decode()
    without = tmp_path / "Split without vocal.tandem.zip"
    with zipfile.ZipFile(without, "w") as z:
        for name in saved.namelist():
            if name != "vocal.wav":
                z.writestr(name, saved.read(name))
    page.set_input_files("#projectfile", str(without))
    expect(page.locator("#status")).to_contain_text("Opened Split with its recordings.")
    expect(page.locator("#polished")).to_be_enabled()
    assert icmt(download(page, "#downloadvocal")) == "Made with Tandem. Who made each part: " + SPLIT_POLISHED
    again = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle")))
    assert "vocal.wav" not in again.namelist()
    assert SPLIT_POLISHED in again.read("made.txt").decode()
    daw = zipfile.ZipFile(io.BytesIO(download(page, "#exportdawproject")))
    assert SPLIT_POLISHED in daw.read("made.txt").decode()
    assert "Demucs" in daw.read("metadata.xml").decode()


def test_save_song_credits_both_kept_takes(studio, tmp_path):
    """#198 review round 33: the Save song button itself, with two kept takes, writes both take WAVs and a made.txt
    line for each (the unit test calls projectFile with a snapshot it makes, so it cannot see the button's handoff)."""
    from test_studio import import_recording, tone_wav
    page = studio
    import_recording(page, tone_wav(tmp_path / "take-1.wav"))
    page.set_input_files("#audiofile", str(tone_wav(tmp_path / "take-2.wav", seconds=0.5)))
    expect(page.locator("#status")).to_contain_text("Recorded Take 2.", timeout=10000)
    song = zipfile.ZipFile(io.BytesIO(download(page, "#savebundle")))
    takes = sorted(n for n in song.namelist() if n.startswith("take-") and n.endswith(".wav"))
    assert len(takes) == 2, song.namelist()
    made_txt = song.read("made.txt").decode()
    assert re.search(r"^Take 1: Your recording, as you sang it\.$", made_txt, re.M), made_txt
    assert re.search(r"^Take 2: Your recording, as you sang it\.$", made_txt, re.M), made_txt


def test_export_midi_and_musicxml_say_who_made_each_part_from_the_song_in_the_studio(studio, tmp_path):
    """#198 review round 37: the browser's Export MIDI and Export MusicXML read the makers from the song the studio holds:
    the chords and drums Tandem wrote are named in their MIDI tracks' text events and in the score's made- fields, the
    melody the person made alone is not."""
    import mido
    page = studio
    chord = [{"m": 48, "t": 0, "d": 2}, {"m": 52, "t": 0, "d": 2}, {"m": 55, "t": 0, "d": 2}]
    open_project(page, tmp_path, {"notes": FOUR, "harmony": chord, "drums": [{"k": "kick", "t": 0}, {"k": "snare", "t": 1}],
                                  "made": {"notes": ["person"], "harmony": ["tandem"], "drums": ["tandem"]}})
    show_part(page, "song")
    mid = mido.MidiFile(file=io.BytesIO(download(page, "#exportmidi")))
    texts = {t.name: [m.text for m in t if m.type == "text"] for t in mid.tracks}
    assert texts["Melody"] == [], "the person's own melody carries no maker text"
    assert texts["Harmony"] == [f"Chords: {TANDEM}."]
    assert texts["Drums"] == [f"Drums: {TANDEM}."]

    xml = download(page, "#exportmusicxml").decode()
    fields = dict(re.findall(r'<miscellaneous-field name="(made-[a-z0-9]+)">([^<]*)</miscellaneous-field>', xml))
    assert fields == {"made-harmony": f"Chords: {TANDEM}."}, "only the chords are named: the melody is the person's, drums are not notation"
