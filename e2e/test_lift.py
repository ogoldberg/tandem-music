"""CRAFT.2 compares the same sections in Song shape and the Timeline."""
import json
import zipfile

from playwright.sync_api import expect

from test_guided import guided_page, open_view
from test_studio import tone_wav


def test_lift_follows_remove_and_undo(browser, server_url, tmp_path):
    path = tmp_path / "lift.json"
    path.write_text(json.dumps({
        "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
        "melody_locked": True, "notes": [{"m": 60, "t": 0, "d": 1}, {"m": 65, "t": 2, "d": 2}],
        "drums": [{"k": "kick", "t": 2}],
        "sections": [{"name": "Verse", "from": 0, "to": 2}, {"name": "Chorus", "from": 2, "to": 4}],
    }))
    with guided_page(browser, server_url) as page:
        page.set_input_files("#projectfile", path)
        expect(page.locator("#notecount")).to_have_text("2 notes")
        open_view(page, "sections")
        info = page.locator("#slot-shape #liftinfo")
        line = "The Chorus sits a fourth higher than the Verse and the drums come in."
        expect(info).to_be_visible()
        expect(info).to_contain_text(line)
        expect(info).to_contain_text("0.25 hits a beat")
        page.click('#sections [data-section="1"]')
        page.click("#sectiondelete")
        expect(info).to_contain_text("Mark at least two sections")
        expect(info).not_to_contain_text("Chorus")
        page.click("#gundo")
        expect(info).to_contain_text(line)
        page.click("#gsettings")
        page.click("#gshowall")
        expect(page.locator("#lanes #liftinfo")).to_be_visible()
        expect(page.locator("#lanes #liftinfo")).to_contain_text(line)


def test_lift_includes_the_voice_after_opening_a_tandem_file(studio, tmp_path):
    project = {
        "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
        "melody_locked": True, "notes": [], "drums": [],
        "mix": {"voice": {"mute": False}},
        "sections": [{"name": "Verse", "from": 0, "to": 2}, {"name": "Chorus", "from": 2, "to": 4}],
    }
    path = tmp_path / "Lift.tandem.zip"
    with zipfile.ZipFile(path, "w") as bundle:
        bundle.writestr("tandem.json", json.dumps({"format": "tandem-bundle", "version": 1, "name": "Lift"}))
        bundle.writestr("project.json", json.dumps(project))
        bundle.write(tone_wav(tmp_path / "take.wav"), "original.wav")

    studio.set_input_files("#projectfile", path)
    expect(studio.locator("#status")).to_have_text("Opened Lift with its recording.")
    expect(studio.locator("#liftinfo")).to_contain_text("your voice")


def test_lift_is_hidden_until_the_song_has_a_section(studio):
    """Like the sections band, the lift takes no room on a song with no sections."""
    expect(studio.locator("#sections")).to_be_hidden()
    expect(studio.locator("#liftinfo")).to_be_hidden()


def test_arrival_says_when_the_hook_comes_and_the_long_gaps(browser, server_url, tmp_path):
    """CRAFT.4: Song shape says when the hook is first heard and names a rest longer than two bars."""
    tune = [{"m": 60, "t": 0, "d": 0.4}, {"m": 62, "t": 0.5, "d": 0.4}, {"m": 67, "t": 1, "d": 0.5}]
    notes = [{**n, "t": n["t"] + at} for at in (6, 8) for n in tune]
    path = tmp_path / "arrival.json"
    path.write_text(json.dumps({
        "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
        "melody_locked": True, "notes": notes, "drums": [],
        "sections": [{"name": "Intro", "from": 0, "to": 6}, {"name": "Verse", "from": 6, "to": 10}],
    }))
    with guided_page(browser, server_url) as page:
        page.set_input_files("#projectfile", path)
        expect(page.locator("#notecount")).to_have_text("6 notes")
        open_view(page, "sections")
        info = page.locator("#slot-shape #arrivalinfo")
        expect(info).to_be_visible()
        expect(info).to_have_attribute("data-hook-at", "6")
        expect(info).to_have_attribute("data-gaps", json.dumps([{"from": 0, "to": 6, "bars": 3}], separators=(",", ":")))
        expect(info).to_contain_text("The hook is first heard after 6.0 s, 3 bars in.")
        expect(info).to_contain_text("No melody for 3 bars, from 0.0 s to 6.0 s.")
        page.click('#sections [data-section="0"]')
        page.click("#sectiondelete")
        expect(info).to_have_attribute("data-hook-at", "0")
        expect(info).to_have_attribute("data-gaps", "[]")
        expect(info).to_contain_text("The hook is heard from the start.")
        page.click("#gundo")
        expect(info).to_have_attribute("data-hook-at", "6")
