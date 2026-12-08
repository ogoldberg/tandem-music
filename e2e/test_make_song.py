"""GROW.7: Make it a song on a 390 px phone with the fake microphone. A hummed take with no chords and no beat is laid
out as a whole song: the shape plays before anything changes, Try another shows the next, Keep it writes one edit (the
idea three times with the voice, the generators' chords and beat, an intro, a fill and an ending) and one Undo takes all
of it back; Not now leaves the song as it was. The parts of a song are said in plain words.
"""
import json
import os
import re
import tempfile
import time
from pathlib import Path

from playwright.sync_api import expect

from test_guided import RAW_DRAFT, guided_page, open_view, record_take, use_server_transcriber
from test_midi import MOCK_MIDI, connect, melody, open_studio
from test_sections import WATCH_BUFFERS
from test_studio import wait_until

SHOTS = Path(os.environ.get("TANDEM_E2E_SHOTS") or tempfile.gettempdir())


# Every scheduled sound's start time, so a test can tell how long what Play scheduled is.
WATCH_STARTS = """() => {
  window.starts = [];
  const start = AudioBufferSourceNode.prototype.start;
  AudioBufferSourceNode.prototype.start = function (...args) { if (this.buffer) window.starts.push(args[0] || 0); return start.apply(this, args); };
}"""
SPAN = "() => window.starts.length ? Math.max(...window.starts) - Math.min(...window.starts) : -1"


def shape(page):
    return json.loads(page.locator("#shapeblocks").get_attribute("data-shape") or "[]")


def test_a_hum_is_made_a_song_tried_first_kept_as_one_edit(browser, server_url):
    with guided_page(browser, server_url) as page:
        page.evaluate(WATCH_BUFFERS)
        use_server_transcriber(page)
        record_take(page, 3)
        page.click("#gtakekeep")
        # The fake microphone's beeps may not give a key: choose one, without adding chords.
        open_view(page, "chords")
        page.select_option("#gkeysel", "0:major")
        page.click("#gviewdone")
        if not page.locator("#gvoicein").is_checked():
            page.click("#gvoicein")
        wait_until(page, f"async () => (await ({RAW_DRAFT})()).includes('\"notes\":[{{')", "the tune in the draft")
        page.wait_for_timeout(400)
        start = page.evaluate(RAW_DRAFT)
        before = json.loads(start)
        assert before["notes"] and not before["harmony"] and not before["drums"] and not before.get("sections")
        before_take = max(n["t"] + n["d"] for n in before["notes"]) / 2

        open_view(page, "sections")
        # What to do next, and the parts in plain words.
        expect(page.locator("#gshapehint")).to_have_text(re.compile("Make it a song"))
        page.click("#gpartshelp > summary")
        expect(page.locator("#gpartwords dt")).to_have_text(["Your idea", "Intro", "Verse", "Pre-chorus", "Chorus", "Bridge", "Solo", "Outro"])
        expect(page.locator("#gpartwords dd").nth(4)).to_have_text(re.compile("sing along"))
        page.click("#gpartshelp > summary")
        expect(page.locator("#shapetrial")).to_be_hidden()

        # The first shape plays at once, with the voice once a block, and nothing is written.
        page.evaluate("window.bufs = []")
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 1 of 3: Three times round, \d:\d\d$"))
        # The fake microphone's hum may be one bar long: then its third time round is the ending itself.
        names = shape(page)
        assert names in (["Intro", "Your idea", "Your idea", "Your idea", "Outro"], ["Intro", "Your idea", "Your idea", "Outro"]), (names, page.locator("#shapewhy").inner_text(), before["bpm"])
        expect(page.locator("#shapewhy")).to_have_text(re.compile(r"Added chords, a beat, an intro, (a drum fill|drum fills) and an ending( on the last time round)?\.$"))
        wait_until(page, "() => window.bufs.length > 0 && document.getElementById('timeline').dataset.t !== ''", "the trial plays")
        heard = page.evaluate("window.bufs.map(b => b.duration)")
        assert page.evaluate(RAW_DRAFT) == start
        assert page.evaluate("document.scrollingElement.scrollWidth") <= 390
        page.screenshot(path=str(SHOTS / "grow7-trial.png"), full_page=True)

        # Try another: the second and third, then round to the first again.
        page.click("#shapenext")
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 2 of 3: Short and sweet, "))
        assert shape(page) in (["Your idea", "Your idea", "Outro"], ["Your idea", "Outro"])
        page.click("#shapenext")
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 3 of 3: The long one, "))
        page.click("#shapenext")
        expect(page.locator("#shapename")).to_have_text(re.compile(r"^Shape 1 of 3: "))
        assert page.evaluate(RAW_DRAFT) == start

        # Keep it: one edit.
        page.click("#shapekeep")
        expect(page.locator("#shapetrial")).to_be_hidden()
        expect(page.locator("#sections .secblock strong")).to_have_text(names)
        wait_until(page, "async () => (JSON.parse(await (" + RAW_DRAFT + ")()).sections || []).length === " + str(len(names)), "the shape in the draft")
        p = json.loads(page.evaluate(RAW_DRAFT))
        blocks = p["sections"]
        ideas = [b for b in blocks if b["name"] == "Your idea"]
        outro = blocks[-1]
        assert p["grid"] is not None and p["placed"]["voice"]
        # The tune three times, never rewritten: each note is one of the hum's own.
        assert len(p["notes"]) == 3 * len(before["notes"])
        assert {(n["m"], n["d"]) for n in p["notes"]} == {(n["m"], n["d"]) for n in before["notes"]}
        # The voice plays once a block.
        clips = p["placed"]["voice"]
        assert len(clips) == 3 and clips[0]["from"] == 0, clips
        # What played before Keep it was this shape, not the song as it was: the voice laid out once a block, to its last clip's end.
        voice_end = max(c["at"] + c["to"] - c["from"] for c in clips)
        assert voice_end > 2 * before_take and any(abs(d - voice_end) < 0.05 for d in heard), (voice_end, heard)
        # Each block starts at the same moment of the take (the first clip also has the take's lead-in before its block).
        rounds = (ideas + [outro])[:3]
        gaps = [b["from"] - c["at"] + c["from"] for c, b in zip(clips, rounds)]
        assert max(gaps) - min(gaps) < 5e-3, (clips, rounds)
        # Chords and drums in the intro and every block, and the drums to the end: the ending's one kick and snare.
        for b in blocks[:-1]:
            for part in ("harmony", "drums"):
                assert any(b["from"] - 1e-3 <= e["t"] < b["to"] - 1e-3 for e in p[part]), (part, b)
        last = sorted((h["t"], h["k"]) for h in p["drums"] if h["t"] >= outro["from"] - 1e-3)
        assert [k for _, k in last] == ["kick", "snare"] and all(abs(t - outro["from"]) < 2e-3 for t, _ in last), last
        assert all(e["t"] < outro["to"] for part in ("notes", "harmony", "drums") for e in p[part])
        expect(page.locator("#gshapehint")).to_have_text(re.compile("Listen through"))
        assert page.evaluate("document.scrollingElement.scrollWidth") <= 390
        page.screenshot(path=str(SHOTS / "grow7-kept.png"), full_page=True)

        # A song with its repeats is not shaped again, in words.
        page.click("#makesong")
        expect(page.locator("#gstatus")).to_have_text(re.compile("has its shape already"))
        expect(page.locator("#shapetrial")).to_be_hidden()

        # One Undo takes the whole shape back, byte for byte.
        page.click("#gundo")
        wait_until(page, "async () => !(JSON.parse(await (" + RAW_DRAFT + ")()).sections || []).length", "the shape undone")
        assert page.evaluate(RAW_DRAFT) == start

        # Not now leaves the song as it was; an edit made meanwhile ends the trial.
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        page.click("#shapecancel")
        expect(page.locator("#shapetrial")).to_be_hidden()
        assert page.evaluate(RAW_DRAFT) == start
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        page.click('#sections .secblock[data-section="0"]')
        page.click("#sectionrepeat")
        expect(page.locator("#shapetrial")).to_be_hidden()
        expect(page.locator("#sections .secblock")).to_have_count(2)


def test_leaving_song_shape_ends_the_trial_so_share_plays_the_song_as_it_is(browser, server_url):
    with guided_page(browser, server_url) as page:
        page.evaluate(WATCH_STARTS)
        page.click("#gdemo")
        expect(page.locator("#gstatus")).to_have_text(re.compile("Example loaded"))
        page.click("#gplay")
        wait_until(page, "() => window.starts.length > 0 && document.getElementById('timeline').dataset.t !== ''", "the example plays")
        own = page.evaluate(SPAN)
        page.click("#gstop")
        start = page.evaluate(RAW_DRAFT)

        open_view(page, "sections")
        page.evaluate("window.starts = []")
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        wait_until(page, "() => window.starts.length > 0 && document.getElementById('timeline').dataset.t !== ''", "the trial plays")
        assert page.evaluate(SPAN) > own + 4
        # Done leaves the view: the trial ends and stops, in words, and nothing was written.
        page.click("#gviewdone")
        expect(page.locator("#gstatus")).to_have_text("Shape not kept: the song is as it was")
        assert page.evaluate("document.getElementById('timeline').dataset.t") == ""
        page.click('#steps [data-step="share"]')
        page.evaluate("window.starts = []")
        page.click("#gshareplay")
        wait_until(page, "() => window.starts.length > 0 && document.getElementById('timeline').dataset.t !== ''", "Share plays")
        assert abs(page.evaluate(SPAN) - own) < 0.01
        page.click("#gsharestop")
        assert page.evaluate(RAW_DRAFT) == start
        open_view(page, "sections")
        expect(page.locator("#shapetrial")).to_be_hidden()
        # Another view's tile ends it as well.
        page.click("#makesong")
        expect(page.locator("#shapetrial")).to_be_visible()
        page.select_option("#gviewjump", "chords")
        expect(page.locator('.gview[data-view="chords"]')).to_be_visible()
        open_view(page, "sections")
        expect(page.locator("#shapetrial")).to_be_hidden()
        assert page.evaluate(RAW_DRAFT) == start


def test_a_keyboard_take_being_recorded_is_kept_by_make_it_a_song_and_by_keep_it(page, server_url):
    problems = open_studio(page, server_url, MOCK_MIDI)
    page.click("#demo")
    page.fill("#bpm", "150")
    page.locator("#bpm").dispatch_event("change")
    connect(page)

    def record_a_key(key):
        page.click("#midirecord")
        expect(page.locator("#midirecord")).to_contain_text("Stop recording")
        time.sleep(1.6 + 0.4)  # the count-in's bar at 150 BPM, then into the take
        page.evaluate(f"window.__midiKey([0x90, {key}, 100])")
        time.sleep(0.3)
        page.evaluate(f"window.__midiKey([0x80, {key}, 0])")
        time.sleep(0.2)

    # Make it a song ends the recording first, so the shapes are made of the melody with the take in it.
    record_a_key(84)
    page.click("#makesong")
    expect(page.locator("#shapetrial")).to_be_visible()
    expect(page.locator("#midirecord")).to_contain_text("Record from keyboard")
    assert [m for m, _ in melody(page)].count(84) == 1
    page.click("#shapekeep")
    expect(page.locator("#shapetrial")).to_be_hidden()
    expect(page.locator("#undo")).to_have_attribute("title", re.compile("^Undo: Make it a song"))
    assert [m for m, _ in melody(page)].count(84) >= 2
    page.click("#undo")
    assert [m for m, _ in melody(page)].count(84) == 1

    # A take recorded over a trial: Keep it ends the recording, the take is kept and the shape made before it is not.
    page.click("#makesong")
    expect(page.locator("#shapetrial")).to_be_visible()
    record_a_key(86)
    page.click("#shapekeep")
    expect(page.locator("#status")).to_have_text("Recorded 1 note from the MIDI keyboard into the melody")
    expect(page.locator("#shapetrial")).to_be_hidden()
    assert [m for m, _ in melody(page)].count(86) == 1 and [m for m, _ in melody(page)].count(84) == 1
    expect(page.locator("#undo")).to_have_attribute("title", "Undo: Record from MIDI keyboard")
    assert not problems, "Browser reported errors:\n" + "\n".join(problems)


# The playhead's time is there only while something plays (no attribute on a fresh page, empty after Stop).
PLAYING = "() => !!document.getElementById('timeline').dataset.t"


def test_a_blank_studio_has_nothing_to_make_a_song_of(browser, server_url):
    # The idea is measured from what the song holds, not from the Timeline's eight-second minimum.
    with guided_page(browser, server_url) as page:
        start = page.evaluate(RAW_DRAFT)
        page.evaluate("document.getElementById('makesong').click()")
        expect(page.locator("#gstatus")).to_have_text("Sing or add something first: the song has nothing to shape yet.")
        expect(page.locator("#shapetrial")).to_be_hidden()
        assert page.evaluate("document.getElementById('shapeblocks').dataset.shape") == ""
        assert not page.evaluate(PLAYING)
        assert page.evaluate(RAW_DRAFT) == start


def test_an_edit_undo_or_redo_that_ends_the_trial_stops_its_sound(browser, server_url):
    with guided_page(browser, server_url) as page:
        page.click("#gdemo")
        expect(page.locator("#gstatus")).to_have_text(re.compile("Example loaded"))
        # An edit before the trial, so there is something to undo.
        open_view(page, "chords")
        page.click("#gchords")
        expect(page.locator("#gharmstate")).to_have_text("Chords added")
        page.click("#gviewdone")
        open_view(page, "sections")

        def audition():
            page.click("#makesong")
            expect(page.locator("#shapetrial")).to_be_visible()
            wait_until(page, PLAYING, "the trial plays")

        def silent():
            expect(page.locator("#shapetrial")).to_be_hidden()
            assert not page.evaluate(PLAYING), "the trial's sound goes on after the trial ended"
            page.wait_for_timeout(300)
            assert not page.evaluate(PLAYING)

        # Undo ends the trial and its sound.
        audition()
        page.click("#gundo")
        expect(page.locator("#gharmstate")).to_have_text("Not added")
        silent()
        # Redo as well.
        audition()
        page.click("#gredo")
        expect(page.locator("#gharmstate")).to_have_text("Chords added")
        silent()
        # And an edit: the song's own block played again.
        audition()
        page.click('#sections .secblock[data-section="0"]')
        page.click("#sectionrepeat")
        expect(page.locator("#sections .secblock")).to_have_count(2)
        silent()
