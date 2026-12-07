"""MOOD.1: Make it feel. The person says in their own words how the song should feel; Tandem reads a feeling from the words on
the device and shapes the chords, the instruments, the beat and the mix around the tune in one edit. The melody's notes and the
speed never change, a beat the person made stays, the report says what was done, and Undo puts the song back."""
import json

from playwright.sync_api import expect

from conftest import show_part
from test_genre import TUNE, open_tune, saved
from test_guided import guided_page, open_view


def feel(page, words):
    page.fill("#feeltext", words)
    page.click("#feelgo")


def report(page):
    return page.eval_on_selector_all("#feelreport li", "els => els.map(e => [e.dataset.part, e.textContent])")


def test_a_feeling_said_in_words_shapes_the_song_around_the_tune_and_undo_puts_it_back(studio, tmp_path):
    page = studio
    open_tune(page, tmp_path)
    before = saved(page, tmp_path)
    show_part(page, "song")
    expect(page.locator("#feelchips button")).to_have_count(10)
    expect(page.locator("#feelreport")).to_be_hidden()

    feel(page, "Bittersweet, like the end of summer")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "bittersweet")
    expect(page.locator("#feelinfo")).to_contain_text("Tandem heard “bittersweet” and “end of summer”: bittersweet.")
    expect(page.locator('#feelchips button[data-mood="bittersweet"]')).to_have_attribute("aria-pressed", "true")
    expect(page.locator("#status")).to_have_text("Made it feel bittersweet. Play to hear it; Undo puts the song back as it was.")
    lines = report(page)
    assert [part for part, _ in lines] == ["chords", "melody", "beat", "sound"], lines
    assert lines[0][1] == "Chords in C major: seventh chords struck twice a bar, on strings"
    assert lines[2][1] == "A half-time beat, played softly"
    after = saved(page, tmp_path)
    assert after["notes"] == TUNE and after["bpm"] == 100, "the melody and the speed are the person's"
    assert after["harmony"] and after["harmony_instrument"] == "strings" and after["instrument"] == "piano"
    assert after["drums"] and after["mix"] == {"drums": {"level": -8}, "voice": {"room": 0.3}}

    # Another feeling makes the arrangement again: Tandem's own beat goes for a feeling without drums.
    page.click('#feelchips button[data-mood="sad"]')
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "sad")
    sad = saved(page, tmp_path)
    assert sad["notes"] == TUNE and sad["drums"] == [] and sad["harmony"] != after["harmony"]
    assert dict(report(page))["speed"].startswith("Sad songs are often 55 to 85 beats a minute; yours is 100.")

    # Each feeling is one Undo; two put the song back exactly.
    page.click("#undo")
    assert saved(page, tmp_path) == after
    page.click("#undo")
    assert saved(page, tmp_path) == before


def test_words_with_no_feeling_change_nothing_and_a_beat_of_your_own_stays(studio, tmp_path):
    page = studio
    own = [{"k": "kick", "t": 0}, {"k": "snare", "t": 0.63}, {"k": "kick", "t": 1.2}, {"k": "hat", "t": 1.5}]
    open_tune(page, tmp_path, drums=own)
    before = saved(page, tmp_path)
    show_part(page, "song")

    feel(page, "with more cowbell")
    expect(page.locator("#feelinfo")).to_contain_text("Tandem did not find a feeling it knows in those words.")
    expect(page.locator("#status")).to_have_text("No feeling found in those words. Nothing changed.")
    expect(page.locator("#feelreport")).to_be_hidden()
    assert saved(page, tmp_path) == before
    expect(page.locator("#undo")).to_have_attribute("title", "Undo: Open project")

    page.fill("#feeltext", "calm")
    page.locator("#feeltext").press("Enter")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "calm")
    assert dict(report(page))["beat"].startswith("Your own beat stays as it is")
    assert saved(page, tmp_path)["drums"] == own


def test_the_guided_feel_view_compares_before_and_after(browser, server_url):
    with guided_page(browser, server_url) as page:
        page.click("#gdemo")
        page.wait_for_function("document.querySelectorAll('#melodyroll .note').length > 0")
        expect(page.locator("#gtile-feel .gtstate")).to_have_text("Say how it should feel")
        open_view(page, "feel")
        expect(page.locator("#gh-view")).to_have_text("Feel")
        expect(page.locator('.gview[data-view="feel"] #feeltext')).to_be_visible()
        expect(page.locator("#gbefore")).to_be_disabled()
        notes = page.locator("#notecount").text_content()

        feel(page, "I want it joyful and bright")
        expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "joyful")
        expect(page.locator("#gbefore")).to_be_enabled()
        expect(page.locator("#notecount")).to_have_text(notes)
        assert page.evaluate("document.scrollingElement.scrollWidth") <= 390

        # Put it back takes the feeling's edit away.
        page.click("#gputback")
        expect(page.locator("#gbefore")).to_be_disabled()
        page.click("#gviewdone")
        expect(page.locator("#gtile-feel")).to_be_focused()
