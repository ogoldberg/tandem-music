"""CRAFT.1 marks recurring melody phrases and plays them on the real Timeline."""
import json

from playwright.sync_api import expect

from conftest import show_part


def test_hook_marks_play_their_stretch_and_clear_when_the_melody_is_edited(studio, tmp_path):
    page = studio
    phrases = [(0, [60, 62, 69, 65]), (3, [63, 65, 72, 68]), (6, [60, 62, 69, 65])]
    notes = [
        {"m": pitch, "t": start + offset, "d": duration}
        for start, pitches in phrases
        for pitch, offset, duration in zip(pitches, [0, 0.25, 0.5, 1.25], [0.2, 0.2, 0.7, 0.25])
    ]
    project = tmp_path / "hook.tandem.json"
    project.write_text(json.dumps({
        "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano",
        "melody_locked": False, "notes": notes, "drums": [], "lyrics": "Sing this tune now\nTry these words out",
        "sections": [{"name": "Verse", "from": 0, "to": 3}, {"name": "Chorus", "from": 3, "to": 8}],
    }))
    page.set_input_files("#projectfile", project)
    expect(page.locator("#status")).to_have_text("Project opened")
    show_part(page, "melody")
    toggle = page.locator("#melodyhook")
    marks = page.locator("#timeline .hookmark")
    info = page.locator("#hookinfo")
    expect(page.locator("#melodyroll .note")).to_have_count(len(notes))
    expect(toggle).to_have_attribute("aria-pressed", "false")
    expect(info).to_be_hidden()
    expect(marks).to_have_count(0)
    undo = page.locator("#undo")
    previous_edit = undo.get_attribute("title")

    toggle.click()
    expect(toggle).to_have_attribute("aria-pressed", "true")
    expect(undo).to_have_attribute("title", previous_edit)
    expect(marks).to_have_count(3)
    expect(info).to_contain_text("The hook is heard 3 times.")
    expect(info).to_contain_text("It starts 3 semitones higher.")
    expect(info).to_contain_text("Chorus at 3.00 s has 2 hook occurrences.")
    assert marks.evaluate_all("els => els.map(el => [Number(el.dataset.from), Number(el.dataset.to)])") == [
        [0, 1.5], [3, 4.5], [6, 7.5],
    ]

    page.evaluate("""() => {
      const timeline = document.querySelector('#timeline');
      window.hookTimes = [];
      new MutationObserver(() => {
        if (timeline.dataset.t) window.hookTimes.push(Number(timeline.dataset.t));
      }).observe(timeline, {attributes: true, attributeFilter: ['data-t']});
    }""")
    mark = marks.nth(1)
    expect(mark).to_have_accessible_name("Play the hook at 3.00 s.")
    mark.click()
    page.wait_for_function("window.hookTimes.length > 0")
    page.wait_for_function("!document.querySelector('#timeline').dataset.t", timeout=5000)
    times = page.evaluate("window.hookTimes")
    assert 3 <= times[0] < 3.15
    assert 4.35 < max(times) <= 4.5
    assert all(3 <= t <= 4.5 for t in times)

    toggle.click()
    expect(marks).to_have_count(0)
    toggle.click()
    expect(marks).to_have_count(3)
    page.locator("#melodyroll .note").first.click()
    page.keyboard.press("Delete")
    expect(page.locator("#melodyroll .note")).to_have_count(len(notes) - 1)
    expect(marks).to_have_count(0)
    expect(info).to_be_hidden()
    expect(toggle).to_have_attribute("aria-pressed", "false")
    undo.click()
    expect(page.locator("#melodyroll .note")).to_have_count(len(notes))
    expect(marks).to_have_count(0)


def test_hook_reports_no_repeat_in_guided_notes(studio):
    page = studio
    page.click("#demo")
    show_part(page, "melody")
    page.click("#showguide")
    page.click("#gmoretools summary")
    page.locator("#gmoretools #melodyhook").click()
    expect(page.locator("#gtimeline #hookinfo")).to_have_text("No repeated melody phrase found.")
    expect(page.locator("#timeline .hookmark")).to_have_count(0)
