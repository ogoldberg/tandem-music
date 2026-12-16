"""JAM.1: the conversation belongs to the song, in a real Chromium. The chat's turns and the session notes the model keeps
up to date are sent with each message, survive a reload, are kept with a version and in a saved Tandem file, and belong
to their song: a new song starts its own, and Undo across songs brings the conversation of the song it reaches back.
Only the model's text is canned (through the server's own chat_plan): e2e runs without provider credentials."""
import json
import zipfile

from playwright.sync_api import expect

from conftest import show_part
from test_actions import ask
from test_studio import IDB_GET

WELCOME = "Welcome to Tandem. Record an idea, or load an example, then tell me how you'd like to develop it."
SAID = ["keep the chorus on strings", "Strings it is.", "and no busy hi-hats", "Noted: no busy hi-hats."]
NOTES = "The chorus stays on strings\nNo busy hi-hats\nThe lift is bars 9 to 12"


def bubbles(page):
    return page.eval_on_selector_all("#chat .bubble", "els => els.map(e => e.textContent)")


def shows_the_conversation(page):
    expect(page.locator("#chat .bubble")).to_have_text(SAID)
    expect(page.locator("#chatnotes")).to_have_value(NOTES)


def shows_none(page):
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME])
    expect(page.locator("#chatnotes")).to_have_value("")


def test_the_chat_and_its_notes_stay_with_the_song(studio, tmp_path):
    import tandem_backend as server
    page = studio
    page.click("#demo")
    show_part(page, "song")
    shows_none(page)

    # The first message carries no turns and no notes yet; the model's notes come back into the box.
    req, prompt = ask(page, server, json.dumps({"reply": "Strings it is.", "actions": [], "notes": ["The chorus stays on strings"]}), SAID[0])
    assert req.history == [] and req.notes == []
    assert "Session notes: none yet.\n" + server.NOTES_NOTE in prompt
    expect(page.locator("#chatnotes")).to_have_value("The chorus stays on strings")
    # The next carries the turns before it and the notes; a reply without notes leaves them as they are.
    req, prompt = ask(page, server, json.dumps({"reply": "Noted: no busy hi-hats.", "actions": [],
                                                "notes": ["The chorus stays on strings", "No busy hi-hats"]}), SAID[2])
    assert [(t.role, t.content) for t in req.history] == [("user", SAID[0]), ("assistant", SAID[1])]
    assert req.notes == ["The chorus stays on strings"]
    assert "Session notes (what this conversation has settled; the person can edit them):\n- The chorus stays on strings\n" in prompt
    expect(page.locator("#chatnotes")).to_have_value("The chorus stays on strings\nNo busy hi-hats")
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME, *SAID])

    # The person adds a note of their own; blank lines are dropped.
    page.fill("#chatnotes", "The chorus stays on strings\n\nNo busy hi-hats\n  The lift is bars 9 to 12  ")
    page.locator("#chatnotes").dispatch_event("change")
    expect(page.locator("#status")).to_have_text("Kept what Tandem remembers about this song.")
    expect(page.locator("#chatnotes")).to_have_value(NOTES)
    assert page.evaluate("async () => (await (" + IDB_GET + ")('draft-conversation')).notes") == NOTES.split("\n")

    # A reload brings the conversation back with the song (the welcome is for a song with no turns).
    page.reload()
    page.wait_for_function("document.getElementById('notecount').textContent !== ''")
    show_part(page, "song")
    shows_the_conversation(page)

    # A version keeps it, and so does the song's file.
    page.fill("#versionname", "Talked")
    page.click("#saveversion")
    expect(page.locator("#status")).to_have_text("Saved version: Talked")
    with page.expect_download() as dl:
        page.click("#savebundle")
    path = tmp_path / "Talked.tandem.zip"
    dl.value.save_as(path)
    with zipfile.ZipFile(path) as z:
        talk = json.loads(z.read("conversation.json"))
    assert talk["format"] == "tandem-conversation" and talk["notes"] == NOTES.split("\n")
    assert [t["content"] for t in talk["turns"]] == SAID

    # A new song starts a conversation of its own; Undo brings back the song before with its conversation, Redo the new one.
    page.click("#newsong")
    expect(page.locator("#status")).to_contain_text("New song")
    show_part(page, "song")
    shows_none(page)
    page.click("#undo")
    shows_the_conversation(page)
    page.click("#redo")
    shows_none(page)

    # Restoring the version brings it back.
    page.click('#versionlist button[title="Restore Talked"]')
    expect(page.locator("#status")).to_contain_text("Restored version: Talked")
    show_part(page, "song")
    shows_the_conversation(page)

    # Opening the file in a new song brings it back too.
    page.click("#newsong")
    show_part(page, "song")
    shows_none(page)
    page.set_input_files("#projectfile", str(path))
    expect(page.locator("#status")).to_contain_text("opened")
    show_part(page, "song")
    shows_the_conversation(page)
    page.reload()
    page.wait_for_function("document.getElementById('notecount').textContent !== ''")
    show_part(page, "song")
    shows_the_conversation(page)
