"""JAM.1: the conversation belongs to the song, in a real Chromium. The chat's turns and the session notes the model keeps
up to date are sent with each message, survive a reload, are kept with a version and in a saved Tandem file, and belong
to their song: a new song starts its own, and Undo across songs brings the conversation of the song it reaches back.
Only the model's text is canned (through the server's own chat_plan): e2e runs without provider credentials."""
import json
import zipfile

import pytest
from playwright.sync_api import expect

from conftest import show_part
from test_actions import ask
from test_studio import IDB_GET

WELCOME = "Welcome to Tandem. Record an idea, or load an example, then tell me how you'd like to develop it."
SAID = ["keep the chorus on strings", "Strings it is.", "and no busy hi-hats", "Noted: no busy hi-hats."]
NOTES = "The chorus stays on strings\nNo busy hi-hats\nThe lift is bars 9 to 12"
# Start-up is over: the page leaves body inert until the draft and its conversation are read, and a test that typed before
# then would race them (fill and change events reach an inert page).
STARTED = "document.getElementById('notecount').textContent !== '' && !document.body.inert"


@pytest.fixture
def studio(studio):
    """conftest's studio once start-up is over."""
    studio.wait_for_function(STARTED)
    return studio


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
    page.wait_for_function(STARTED)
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
    page.wait_for_function(STARTED)
    show_part(page, "song")
    shows_the_conversation(page)


def keep_notes(page, text):
    page.fill("#chatnotes", text)
    page.locator("#chatnotes").dispatch_event("change")
    expect(page.locator("#status")).to_have_text("Kept what Tandem remembers about this song.")


def test_a_new_song_after_a_conversation_alone_can_be_undone(studio):
    # #214 review round 1: on a blank song the conversation is the only thing; New song starts another song, so Undo
    # brings the conversation back and Redo the new song.
    page = studio
    show_part(page, "song")
    keep_notes(page, "No busy hi-hats")
    page.click("#newsong")
    expect(page.locator("#status")).to_contain_text("New song")
    show_part(page, "song")
    shows_none(page)
    expect(page.locator("#undo")).to_be_enabled()
    page.click("#undo")
    expect(page.locator("#chatnotes")).to_have_value("No busy hi-hats")
    page.click("#redo")
    shows_none(page)


def test_a_reply_leaves_notes_being_typed_alone(studio):
    # #214 review round 1: the person is typing in What Tandem remembers (no change event yet) when the reply arrives.
    import tandem_backend as server
    page = studio
    show_part(page, "song")
    held = []
    page.route("**/api/chat", lambda route: held.append(route))
    page.fill("#prompt", "darker")
    page.click("#chatform button[type=submit]")
    for _ in range(200):
        if held:
            break
        page.wait_for_timeout(25)
    assert held, "the chat request was not sent"
    page.locator("#chatnotes").focus()
    page.locator("#chatnotes").press_sequentially("Keep my edit")
    route = held[0]
    req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
    route.fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Darker.", "actions": [], "notes": ["Model replacement"]}), req))
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME, "darker", "Darker."])
    expect(page.locator("#chatnotes")).to_have_value("Keep my edit")
    page.locator("#chatnotes").dispatch_event("change")
    expect(page.locator("#status")).to_have_text("Kept what Tandem remembers about this song.")
    assert page.evaluate("async () => (await (" + IDB_GET + ")('draft-conversation')).notes") == ["Keep my edit"]


def test_a_second_tab_on_another_song_never_attaches_its_notes_to_this_draft(studio):
    # #214 review round 1: tab B starts a new song while tab A, still on the song before, keeps a note; B's reload
    # shows its own song with no notes.
    a = studio
    show_part(a, "song")
    keep_notes(a, "The chorus stays on strings")
    b = a.context.new_page()
    problems = []
    b.on("pageerror", lambda exc: problems.append(f"pageerror: {exc}"))
    b.on("console", lambda msg: problems.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    b.goto(a.url)
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("The chorus stays on strings")
    b.click("#newsong")
    expect(b.locator("#status")).to_contain_text("New song")
    show_part(b, "song")
    shows_none(b)
    keep_notes(a, "The chorus stays on strings\nNo busy hi-hats")
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    shows_none(b)
    assert not problems, "\n".join(problems)


def test_a_second_tab_on_the_song_before_never_replaces_this_drafts_conversation(studio):
    # #214 review round 2: tab B starts a new song and keeps a note; tab A, still on the song before, then changes its
    # notes. B's song is the draft, so its conversation is the one kept: B's reload shows B's note.
    a = studio
    show_part(a, "song")
    keep_notes(a, "Only in song A")
    b = a.context.new_page()
    problems = []
    b.on("pageerror", lambda exc: problems.append(f"pageerror: {exc}"))
    b.on("console", lambda msg: problems.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    b.goto(a.url)
    b.wait_for_function(STARTED)
    b.click("#newsong")
    expect(b.locator("#status")).to_contain_text("New song")
    show_part(b, "song")
    keep_notes(b, "Only in song B")
    keep_notes(a, "Only in song A, changed")
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("Only in song B")
    # Once A's song is written as the draft, its conversation comes with it.
    a.fill("#bpm", "90")
    a.dispatch_event("#bpm", "change")
    for _ in range(200):
        if a.evaluate("async () => (await (" + IDB_GET + ")('draft')).bpm") == 90:
            break
        a.wait_for_timeout(25)
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("Only in song A, changed")
    assert not problems, "\n".join(problems)


def test_a_draft_brought_in_from_an_older_tandem_starts_with_no_conversation(studio):
    # #214 review round 2: an older Tandem's draft (in localStorage) replaces the stored draft at start-up; it is another
    # song, so the notes kept with the draft before are not attached to it.
    page = studio
    show_part(page, "song")
    keep_notes(page, "Only in the demo")
    legacy = {"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
              "notes": [{"m": 72, "t": 0, "d": 0.5}], "drums": []}
    page.evaluate("draft => localStorage.setItem('tandem-draft', JSON.stringify(draft))", legacy)
    page.reload()
    page.wait_for_function(STARTED)
    show_part(page, "song")
    shows_none(page)
    assert page.evaluate("async () => (await (" + IDB_GET + ")('draft')).notes") == legacy["notes"]


def second_tab(a):
    b = a.context.new_page()
    problems = []
    b.on("pageerror", lambda exc: problems.append(f"pageerror: {exc}"))
    b.on("console", lambda msg: problems.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    b.goto(a.url)
    b.wait_for_function(STARTED)
    show_part(b, "song")
    return b, problems


# An older Tandem's draft write: the draft alone, as storage.js openKV's set did before JAM.1.
OLD_DRAFT_WRITE = """draft => new Promise((resolve, reject) => {
  const open = indexedDB.open('tandem');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, tx = db.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(draft, 'draft');
    tx.oncomplete = () => { db.close(); resolve(); };
    tx.onerror = () => reject(tx.error);
  };
})"""


def test_a_draft_written_by_an_older_tandem_still_open_starts_with_no_conversation(studio):
    # #214 review round 3: a tab still on the release before JAM.1 writes the draft without the song id beside it. That
    # draft is another song: a reload shows it with no conversation, never the notes of the song it replaced.
    page = studio
    page.click("#demo")
    show_part(page, "song")
    keep_notes(page, "Only in the demo")
    blank = {"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
             "notes": [], "drums": []}
    page.evaluate(OLD_DRAFT_WRITE, blank)
    page.reload()
    page.wait_for_function(STARTED)
    show_part(page, "song")
    shows_none(page)
    expect(page.locator("#notecount")).to_have_text("0 notes")
    # The new id is the draft's from now on: a note kept now comes back after a reload.
    keep_notes(page, "Only in the blank song")
    page.reload()
    page.wait_for_function(STARTED)
    show_part(page, "song")
    expect(page.locator("#chatnotes")).to_have_value("Only in the blank song")


def test_a_late_reply_in_one_tab_keeps_a_note_another_tab_changed_meanwhile(studio):
    # #214 review round 3: tab A asks; while the reply is on its way tab B, on the same song, changes the notes. A's reply
    # is added to the conversation as stored: B's note stays, the reply's notes (made from the old ones) are not kept,
    # and the exchange is remembered.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "The old note")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("The old note")
    held = []
    a.route("**/api/chat", lambda route: held.append(route))
    a.fill("#prompt", "darker")
    a.click("#chatform button[type=submit]")
    for _ in range(200):
        if held:
            break
        a.wait_for_timeout(25)
    assert held, "the chat request was not sent"
    keep_notes(b, "Keep my newer edit")
    route = held[0]
    req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
    assert req.notes == ["The old note"]
    route.fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Darker.", "actions": [], "notes": ["Model using the old note"]}), req))
    expect(a.locator("#chat .bubble")).to_have_text([WELCOME, "darker", "Darker."])
    expect(a.locator("#chatnotes")).to_have_value("Keep my newer edit")
    stored = a.evaluate("async () => await (" + IDB_GET + ")('draft-conversation')")
    assert stored["notes"] == ["Keep my newer edit"]
    assert stored["turns"] == [{"role": "user", "content": "darker"}, {"role": "assistant", "content": "Darker."}]
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("Keep my newer edit")
    expect(b.locator("#chat .bubble")).to_have_text(["darker", "Darker."])
    assert not problems, "\n".join(problems)


def test_a_reply_brings_its_notes_when_they_are_still_those_sent(studio):
    # #214 review round 3: with no change meanwhile, the reply's notes are kept, here and as stored.
    import tandem_backend as server
    page = studio
    show_part(page, "song")
    keep_notes(page, "The old note")
    ask(page, server, json.dumps({"reply": "Darker.", "actions": [], "notes": ["The old note", "Darker now"]}), "darker")
    expect(page.locator("#chatnotes")).to_have_value("The old note\nDarker now")
    for _ in range(200):
        if page.evaluate("async () => (await (" + IDB_GET + ")('draft-conversation')).notes") == ["The old note", "Darker now"]:
            break
        page.wait_for_timeout(25)
    assert page.evaluate("async () => (await (" + IDB_GET + ")('draft-conversation')).notes") == ["The old note", "Darker now"]
