"""#214 review round 19: the conversation's recovery state, by song, in Chromium (the reviewer's probes)."""
import json

from playwright.sync_api import expect

from test_conversation import (DRAFT_TALK, FAIL_TALK, STARTED, ask, keep_notes,
                               show_part, stored_notes, studio)
from test_update import app_copy, copy_server, deploy, studio_on, update_settled


def test_a_reply_after_one_whose_write_failed_keeps_both_once_when_it_edits_the_song(studio):
    # The second reply sets the tempo, so the draft is written while the first reply waits: each is kept once.
    import tandem_backend as server

    show_part(studio, "song")
    studio.evaluate(FAIL_TALK)
    ask(studio, server, json.dumps({"reply": "First answer.", "actions": []}), "First question")
    expect(studio.locator("#status")).to_contain_text("Could not keep the conversation on this device")
    assert studio.evaluate("async () => await " + DRAFT_TALK) is None
    studio.evaluate("window.fix17FailTalk = false")
    req, _ = ask(studio, server, json.dumps({"reply": "Second answer.", "actions": [
        {"type": "set_tempo", "bpm": 119}
    ]}), "Second question")
    assert [turn.content for turn in req.history] == ["First question", "First answer."]
    studio.wait_for_function("(async () => (await " + DRAFT_TALK + ")?.turns?.some(x => x.content === 'Second answer.'))()")
    got = studio.evaluate("async () => (await " + DRAFT_TALK + ").turns.map(x => x.content)")
    assert got == ["First question", "First answer.", "Second question", "Second answer."], repr(got)
    expect(studio.locator("#audiorescue")).to_be_hidden()


def test_undo_back_to_a_song_keeps_a_note_whose_write_failed(studio):
    show_part(studio, "song")
    keep_notes(studio, "Baseline")
    assert stored_notes(studio, ["Baseline"]) == ["Baseline"]
    studio.evaluate(FAIL_TALK)
    studio.fill("#chatnotes", "Baseline\nQuiet bridge")
    studio.dispatch_event("#chatnotes", "change")
    expect(studio.locator("#status")).to_contain_text("Could not keep the conversation on this device")
    studio.evaluate("window.fix17FailTalk = false")
    # JAM.1a: New song and Undo are pressed without moving focus out of the notes box, so no blur retries the failed
    # write: the edit is still pending when Undo brings the song back, and only the restore's write can keep it.
    studio.evaluate("document.getElementById('newsong').click()")
    expect(studio.locator("#status")).to_contain_text("New song")
    expect(studio.locator("#chatnotes")).to_be_focused()
    expect(studio.locator("#audiorescue")).to_be_visible()
    studio.evaluate("document.getElementById('undo').click()")
    expect(studio.locator("#chatnotes")).to_have_value("Baseline\nQuiet bridge")
    assert stored_notes(studio, ["Baseline", "Quiet bridge"]) == ["Baseline", "Quiet bridge"]


def test_update_goes_ahead_once_a_failed_notes_edit_is_kept(browser, app_copy, copy_server):
    with studio_on(browser, copy_server) as page:
        deploy(app_copy)
        assert update_settled(page)["waiting"]
        show_part(page, "song")
        keep_notes(page, "Baseline")
        assert stored_notes(page, ["Baseline"]) == ["Baseline"]
        page.evaluate(FAIL_TALK)
        page.fill("#chatnotes", "Baseline\nQuiet bridge")
        page.dispatch_event("#chatnotes", "change")
        expect(page.locator("#status")).to_contain_text("Could not keep the conversation on this device")
        expect(page.locator("#audiorescue")).to_be_visible()
        page.evaluate("window.fix17FailTalk = false")
        keep_notes(page, "Baseline\nQuiet bridge\nNo cymbals")
        assert stored_notes(page, ["Baseline", "Quiet bridge", "No cymbals"]) == ["Baseline", "Quiet bridge", "No cymbals"]
        expect(page.locator("#audiorescue")).to_be_hidden()
        with page.expect_navigation():
            page.click("#swupdate")


def test_update_waits_for_notes_kept_with_no_storage_on_this_device(browser, app_copy, copy_server):
    deny_open = """IDBFactory.prototype.open = function () { throw new Error('device storage unavailable'); };"""
    with studio_on(browser, copy_server, deny_open) as page:
        deploy(app_copy)
        assert update_settled(page)["waiting"]
        show_part(page, "song")
        page.fill("#chatnotes", "Quiet bridge")
        page.dispatch_event("#chatnotes", "change")
        expect(page.locator("#status")).to_contain_text("Could not keep the notes on this device")
        expect(page.locator("#audiorescue")).to_be_visible()
        page.click("#swupdate")
        expect(page.locator("#status")).to_contain_text("Download the project first")
        expect(page.locator("#chatnotes")).to_have_value("Quiet bridge")
