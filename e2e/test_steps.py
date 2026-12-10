"""SEQ.1: the beat as a grid of steps, in the guided Beat view at phone width and in the studio's drums panel."""
import io
import json
import os
import tempfile
from pathlib import Path

import mido
from playwright.sync_api import expect

from test_beats import drum_hits, set_tempo
from test_guided import guided_page, open_view
from test_studio import download

SHOTS = Path(os.environ.get("TANDEM_E2E_SHOTS") or tempfile.gettempdir())
BAR = 2.4  # a bar at 100 bpm, the tempo of a new song
STEP = BAR / 16


def kicks_on(hits, step):
    return sorted(round(t, 3) for k, t in hits if k == "kick" and abs((t % BAR) - step * STEP) < 1e-3)


def pressed(page, k, step):
    return page.get_attribute(f'#steprows .step[data-k="{k}"][data-step="{step}"]', "aria-pressed")


def test_a_kick_tapped_onto_step_11_for_the_whole_song_is_in_every_bar_and_the_midi_file_and_undoes(browser, server_url):
    with guided_page(browser, server_url, accept_downloads=True) as page:
        tmp = Path(tempfile.mkdtemp())
        open_view(page, "beat")
        page.select_option("#ggroove", "straight")
        page.click("#ggrooveadd")
        expect(page.locator("#gdrumstate")).to_have_text("48 hits")

        # One bar as steps in the view: three rows of sixteen, drawn as two lines of eight, each step at least 40 px wide.
        grid = page.locator('.gview[data-view="beat"] #steprows')
        expect(grid.locator(".step")).to_have_count(48)
        expect(page.locator("#stepbar")).to_have_text("Bar 1 of 4")
        widths = grid.locator(".step").evaluate_all("els => els.map(e => e.getBoundingClientRect().width)")
        assert min(widths) >= 40, min(widths)
        tops = grid.locator('.step[data-k="kick"]').evaluate_all("els => els.map(e => Math.round(e.getBoundingClientRect().top))")
        assert len(set(tops)) == 2 and tops[:8] == [tops[0]] * 8, tops
        right = page.evaluate("document.documentElement.clientWidth")
        assert max(grid.locator(".step").evaluate_all("els => els.map(e => e.getBoundingClientRect().right)")) <= right
        # The straight beat as steps: kick on 1 and 3, snare on 2 and 4, hi-hat on the eighths.
        assert [pressed(page, "kick", s) for s in (0, 8, 10)] == ["true", "true", "false"]
        assert [pressed(page, "snare", s) for s in (4, 12)] == ["true", "true"]
        assert sum(pressed(page, "hat", s) == "true" for s in range(16)) == 8
        expect(page.locator("#stepscope")).to_have_value("song")
        before = drum_hits(page)
        assert kicks_on(before, 10) == []

        page.click('#steprows .step[data-k="kick"][data-step="10"]')
        expect(page.locator("#gdrumstate")).to_have_text("52 hits")
        expect(page.locator("#gstatus")).to_contain_text("Added a kick on step 11 in 4 bars")
        assert pressed(page, "kick", 10) == "true"
        after = drum_hits(page)
        assert kicks_on(after, 10) == [1.5, 3.9, 6.3, 8.7]
        assert sorted(set(after) - set(before)) == [("kick", t) for t in (1.5, 3.9, 6.3, 8.7)]
        page.click("#stepnext")
        expect(page.locator("#stepbar")).to_have_text("Bar 2 of 4")
        assert pressed(page, "kick", 10) == "true"
        grid.scroll_into_view_if_needed()
        page.screenshot(path=str(SHOTS / "guided-steps.png"))

        # Play in the view goes round the bar shown.
        page.click("#gviewplay")
        expect(page.locator("#gstatus")).to_contain_text("Playing bar 2 round and round")
        page.click("#gviewstop")

        # The MIDI file has the kick on beat 2.5 of every bar (key 36).
        page.click('#steps [data-step="share"]')
        page.click("#gmoreapps summary")
        mid = mido.MidiFile(file=io.BytesIO(download(page, '[data-press="exportmidi"]', tmp).read_bytes()))
        drums = next(t for t in mid.tracks if t.name == "Drums")
        now, kicks = 0, []
        for msg in drums:
            now += msg.time
            if msg.type == "note_on" and msg.velocity > 0 and msg.note == 36:
                kicks.append(now / mid.ticks_per_beat)
        assert [b for b in kicks if b % 4 == 2.5] == [2.5, 6.5, 10.5, 14.5], kicks
        assert len(kicks) == 12

        # One Undo takes it out of every bar.
        page.click("#gundo")
        open_view(page, "beat")
        expect(page.locator("#gdrumstate")).to_have_text("48 hits")
        assert drum_hits(page) == before
        assert pressed(page, "kick", 10) == "false"


def straight(bars):
    beats = {"kick": [0, 2], "snare": [1, 3], "hat": [x / 2 for x in range(8)]}
    order = {"kick": 0, "snare": 1, "hat": 2}
    hits = [{"k": k, "t": round(b * BAR + x * BAR / 4, 6)} for b in range(bars) for k, xs in beats.items() for x in xs]
    return sorted(hits, key=lambda h: (h["t"], order[h["k"]]))


def test_this_bar_writes_one_bar_and_a_hit_between_steps_snaps_only_when_tapped(studio, tmp_path):
    page = studio
    # Four bars of the straight beat and a soft hi-hat 40 ms after step 8 of the first bar (index 7, where the beat has none) (between the steps).
    off = round(7 * STEP + 0.04, 6)
    drums = sorted(straight(4) + [{"k": "hat", "t": off, "v": 0.5}], key=lambda h: h["t"])
    project = tmp_path / "song.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano",
                                   "melody_locked": True, "notes": [], "drums": drums}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    expect(page.locator("#hitcount")).to_have_text("49 hits")
    expect(page.locator("#stepgroup #steprows .step")).to_have_count(48)
    expect(page.locator("#stepbar")).to_have_text("Bar 1 of 4")
    # The hit between the steps is drawn where it is, and said.
    dots = page.locator('#steprows .steprow[data-k="hat"] .offhit')
    expect(dots).to_have_count(1)
    assert abs(float(dots.get_attribute("data-at")) - off / BAR) < 1e-6
    expect(page.locator("#stepinfo")).to_contain_text("One hit sits between the steps")
    # With no section the section choice is not offered.
    assert page.get_attribute('#stepscope option[value="section"]', "disabled") is not None

    # This bar only: a snare on step 15 of bar 2, then the one on step 5 of bar 2 taken away.
    page.select_option("#stepscope", "bar")
    page.click("#stepnext")
    page.click('#steprows .step[data-k="snare"][data-step="14"]')
    expect(page.locator("#hitcount")).to_have_text("50 hits")
    snares = sorted(t for k, t in drum_hits(page) if k == "snare")
    assert round(BAR + 14 * STEP, 6) in snares and len(snares) == 9
    page.click('#steprows .step[data-k="snare"][data-step="4"]')
    expect(page.locator("#hitcount")).to_have_text("49 hits")
    assert round(BAR + 4 * STEP, 6) not in [t for k, t in drum_hits(page) if k == "snare"]

    # Back in bar 1, a tap elsewhere leaves the hit between the steps where it is.
    page.click("#stepprev")
    page.click('#steprows .step[data-k="kick"][data-step="3"]')
    expect(page.locator("#hitcount")).to_have_text("50 hits")
    assert ("hat", off) in drum_hits(page)
    expect(dots).to_have_count(1)
    # A tap on step 8 (the nearest) snaps it there: still one hit, now on the step, with its level.
    page.click('#steprows .step[data-k="hat"][data-step="7"]')
    expect(page.locator("#hitcount")).to_have_text("50 hits")
    expect(dots).to_have_count(0)
    hits = drum_hits(page)
    assert ("hat", off) not in hits and ("hat", round(7 * STEP, 6)) in hits
    saved = json.loads(download(page, "#save", tmp_path).read_text())
    assert {"k": "hat", "t": round(7 * STEP, 6), "v": 0.5} in saved["drums"]


def test_a_step_tapped_while_the_bar_plays_is_heard_on_the_next_pass(studio, tmp_path):
    """At 120 bpm a bar is 2 s, no longer than Play schedules ahead: the drums of the looping bar are read when they are
    due, so a kick tapped during the first pass sounds in the second, once, and the old copy is not played as well."""
    page = studio
    project = tmp_path / "song.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                   "melody_locked": True, "notes": [], "drums": [{"k": "kick", "t": 0}]}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    # Every sound the page starts, with the audio time it is started for (the song has drums only).
    # (AudioBufferSourceNode, the samples, has a start of its own.)
    page.evaluate("""() => { window.__starts = [];
      for (const C of [AudioScheduledSourceNode, AudioBufferSourceNode]) {
        const start = C.prototype.start;
        C.prototype.start = function (when = 0, ...rest) {
          window.__ac = this.context; window.__starts.push(when || this.context.currentTime); return start.call(this, when, ...rest); };
      } }""")
    page.click("#stepplay")
    page.wait_for_function("window.__starts.length > 0")
    first = page.evaluate("Math.min(...window.__starts)")
    # Tap a kick onto step 9 (1 s into the bar) during the first pass.
    page.wait_for_function("window.__ac.currentTime > arg + 0.2", arg=first)
    page.click('#steprows .step[data-k="kick"][data-step="8"]')
    tapped = page.evaluate("window.__ac.currentTime")
    assert tapped < first + 1.0, "the tap was meant for the first pass's first half"
    page.wait_for_function("window.__ac.currentTime > arg + 4.2", arg=first)
    starts = page.evaluate("window.__starts")
    page.click("#stop")
    sounds = sorted({round(t - first, 2) for t in starts})
    # The second pass (from 2 s) was due before the tap with a copy of the drums taken at Play; it has the new kick at
    # 3 s, and every pass has both kicks, once each.
    for at in (2.0, 3.0, 4.0):
        assert at in sounds, f"no sound at {at} s: {sounds}"
    kicks_at_2 = [t for t in starts if abs(t - first - 2.0) < 0.005]
    once = [t for t in starts if abs(t - first) < 0.005]
    assert len(kicks_at_2) == len(once), "the second pass's kick was started twice"


def test_taking_away_the_first_beat_of_a_free_time_song_keeps_its_bars_where_they_were(studio, tmp_path):
    """The bar grid of a song sung in free time is guessed from its onsets; a tap that would move it pins it instead."""
    page = studio
    origin, bar = 0.37, 2.0
    notes = [{"m": 60, "t": round(origin + 2 + i * 0.5, 6), "d": 0.4} for i in range(16)]
    drums = sorted([{"k": "kick", "t": round(origin + b * bar, 6)} for b in range(5)]
                   + [{"k": "hat", "t": round(origin + b * bar + e * 0.25, 6)} for b in range(5) for e in range(8)],
                   key=lambda h: h["t"])
    project = tmp_path / "song.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
                                   "melody_locked": True, "notes": notes, "drums": drums}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    expect(page.locator("#steprows")).to_have_attribute("data-start", str(origin))
    page.select_option("#stepscope", "bar")
    for k, step in (("kick", 0), ("hat", 0), ("hat", 2)):
        page.click(f'#steprows .step[data-k="{k}"][data-step="{step}"]')
        expect(page.locator(f'#steprows .step[data-k="{k}"][data-step="{step}"]')).to_have_attribute("aria-pressed", "false")
    # Bar 1 still starts where it was heard, and the song now keeps its bars.
    expect(page.locator("#steprows")).to_have_attribute("data-start", str(origin))
    saved = json.loads(download(page, "#save", tmp_path).read_text())
    assert saved["grid"] == {"origin": origin} and "grid" in saved["uses"]
    # The pin is part of the tap that needed it: undoing the three taps leaves the song as it was opened.
    for _ in range(3):
        page.click("#undo")
    expect(page.locator("#hitcount")).to_have_text(f"{len(drums)} hits")
    saved = json.loads(download(page, "#save", tmp_path).read_text())
    assert "grid" not in saved and saved["drums"] == drums
