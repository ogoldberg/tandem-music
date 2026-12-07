"""GROW.7: Make it a song on a 390 px phone with the fake microphone. A hummed take with no chords and no beat is laid
out as a whole song: the shape plays before anything changes, Try another shows the next, Keep it writes one edit (the
idea three times with the voice, the generators' chords and beat, an intro, a fill and an ending) and one Undo takes all
of it back; Not now leaves the song as it was. The parts of a song are said in plain words.
"""
import json
import os
import re
import tempfile
from pathlib import Path

from playwright.sync_api import expect

from test_guided import RAW_DRAFT, guided_page, open_view, record_take, use_server_transcriber
from test_sections import WATCH_BUFFERS
from test_studio import wait_until

SHOTS = Path(os.environ.get("TANDEM_E2E_SHOTS") or tempfile.gettempdir())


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
        assert names in (["Intro", "Your idea", "Your idea", "Your idea", "Outro"], ["Intro", "Your idea", "Your idea", "Outro"]), names
        expect(page.locator("#shapewhy")).to_have_text(re.compile(r"Added chords, a beat, an intro, (a drum fill|drum fills) and an ending( on the last time round)?\.$"))
        wait_until(page, "() => window.bufs.length > 0 && document.getElementById('timeline').dataset.t !== ''", "the trial plays")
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
