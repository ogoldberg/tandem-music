"""JAM.1: the conversation belongs to the song, in a real Chromium. The chat's turns and the session notes the model keeps
up to date are sent with each message, survive a reload, are kept with a version and in a saved Tandem file, and belong
to their song: a new song starts its own, and Undo across songs brings the conversation of the song it reaches back.
Only the model's text is canned (through the server's own chat_plan): e2e runs without provider credentials."""
import io
import json
import wave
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
# #214 review round 9: the draft song's conversation, as stored under that song's own key (conversation.js conversationKey).
DRAFT_TALK = "(async () => { const get = (" + IDB_GET + "); return get('conversation:' + await get('draft-song')); })()"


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
    assert page.evaluate("async () => (await " + DRAFT_TALK + ").notes") == NOTES.split("\n")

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


def test_a_new_song_in_a_stale_tab_can_bring_back_the_note_another_tab_kept(studio):
    # #214 review round 6: tabs A and B are on one blank song; A keeps a note, then B, which has not seen it, starts a
    # new song. The note is the song's conversation, so B's New song is a new song and B's Undo brings the note back.
    a = studio
    b, problems = second_tab(a)
    show_part(a, "song")
    keep_notes(a, "Only kept in tab A")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ")?.notes?.length") == 1:
            break
        a.wait_for_timeout(25)
    b.click("#newsong")
    expect(b.locator("#status")).to_contain_text("New song")
    show_part(b, "song")
    shows_none(b)
    expect(b.locator("#undo")).to_be_enabled()
    b.click("#undo")
    expect(b.locator("#chatnotes")).to_have_value("Only kept in tab A")
    assert not problems, "\n".join(problems)


def test_a_new_song_in_a_stale_tab_sees_the_note_another_tab_cleared(studio):
    # #214 review round 7: tabs A and B both show the song's one note; A clears it. B's New song reads the stored
    # conversation, now empty, so the blank song with nothing said is the same song: no edit, and the note never comes back.
    a = studio
    show_part(a, "song")
    keep_notes(a, "Cleared in tab A")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Cleared in tab A")
    keep_notes(a, "")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ")?.notes?.length") == 0:
            break
        a.wait_for_timeout(25)
    b.click("#newsong")
    show_part(b, "song")
    shows_none(b)
    expect(b.locator("#undo")).to_be_disabled()
    b.wait_for_timeout(300)
    assert b.evaluate("async () => (await " + DRAFT_TALK + ")?.notes?.length") == 0
    assert not problems, "\n".join(problems)


def test_undo_back_to_a_song_another_tab_cleared_the_note_of_keeps_it_cleared(studio):
    # #214 review round 8: tabs A and B show the song's one note; A starts a new song. B edits the song (so it is the
    # draft again) and clears its note. A's Undo brings the song back with the stored conversation, now empty, and never
    # writes A's remembered note back.
    a = studio
    show_part(a, "song")
    keep_notes(a, "Cleared in tab B")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Cleared in tab B")
    a.click("#newsong")
    expect(a.locator("#status")).to_contain_text("New song")
    show_part(b, "song")
    b.fill("#bpm", "123")
    b.locator("#bpm").dispatch_event("change")
    for _ in range(200):
        if b.evaluate("async () => (await (" + IDB_GET + ")('draft'))?.bpm") == 123:
            break
        b.wait_for_timeout(25)
    keep_notes(b, "")
    for _ in range(200):
        if b.evaluate("async () => (await " + DRAFT_TALK + ")?.notes?.length") == 0:
            break
        b.wait_for_timeout(25)
    show_part(a, "song")
    a.click("#undo")
    expect(a.locator("#chatnotes")).to_have_value("")
    a.wait_for_timeout(300)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ")?.notes?.length") == 0
    assert not problems, "\n".join(problems)


def test_undo_back_to_a_song_keeps_the_note_cleared_after_the_other_tab_moved_on_too(studio):
    # #214 review round 9: as round 8's, but B then starts a new song of its own, so the draft is neither tab's first song
    # when A's Undo brings it back: the song's conversation as B left it (cleared) is the one A takes and keeps.
    a = studio
    show_part(a, "song")
    keep_notes(a, "Cleared in tab B")
    song = a.evaluate("async () => await (" + IDB_GET + ")('draft-song')")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Cleared in tab B")
    a.click("#newsong")
    expect(a.locator("#status")).to_contain_text("New song")
    b.fill("#bpm", "123")
    b.locator("#bpm").dispatch_event("change")
    for _ in range(200):
        if b.evaluate("async () => (await (" + IDB_GET + ")('draft'))?.bpm") == 123:
            break
        b.wait_for_timeout(25)
    keep_notes(b, "")
    for _ in range(200):
        if b.evaluate("async () => (await (" + IDB_GET + ")('conversation:" + song + "'))?.notes?.length") == 0:
            break
        b.wait_for_timeout(25)
    b.click("#newsong")
    # #214 review round 22: wait for the new song's draft identity, not the status, which is shown only for a moment.
    for _ in range(200):
        if b.evaluate("async () => await (" + IDB_GET + ")('draft-song')") not in (song, None):
            break
        b.wait_for_timeout(25)
    else:
        raise AssertionError("tab B's New song never stored a new draft identity")
    show_part(a, "song")
    a.click("#undo")
    expect(a.locator("#chatnotes")).to_have_value("")
    for _ in range(200):
        if a.evaluate("async () => await (" + IDB_GET + ")('draft-song')") == song:
            break
        a.wait_for_timeout(25)
    a.wait_for_timeout(300)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ")?.notes") == []
    expect(a.locator("#chatnotes")).to_have_value("")
    assert not problems, "\n".join(problems)


def test_a_note_kept_while_a_reply_is_on_its_way_leaves_the_question_shown(studio):
    # #214 review round 6: the question stays on screen when a note kept meanwhile draws the chat again, and the reply
    # follows it.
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
    keep_notes(page, "A note while waiting")
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME, "darker"])
    route = held[0]
    req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
    route.fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Darker.", "actions": []}), req))
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME, "darker", "Darker."])
    page.reload()
    page.wait_for_function(STARTED)
    show_part(page, "song")
    expect(page.locator("#chat .bubble")).to_have_text(["darker", "Darker."])
    expect(page.locator("#chatnotes")).to_have_value("A note while waiting")


def test_a_question_dropped_by_a_new_song_stays_gone_after_undo(studio):
    # #214 review round 7: New song drops the request on its way; Undo brings the song back, not the question, and the
    # late reply leaves the chat as it is.
    import tandem_backend as server
    page = studio
    show_part(page, "song")
    keep_notes(page, "A note so New song is a new song")
    held = []
    page.route("**/api/chat", lambda route: held.append(route))
    page.fill("#prompt", "darker")
    page.click("#chatform button[type=submit]")
    for _ in range(200):
        if held:
            break
        page.wait_for_timeout(25)
    assert held, "the chat request was not sent"
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME, "darker"])
    page.click("#newsong")
    expect(page.locator("#status")).to_contain_text("New song")
    show_part(page, "song")
    shows_none(page)
    page.click("#undo")
    expect(page.locator("#chatnotes")).to_have_value("A note so New song is a new song")
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME])
    route = held[0]
    req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
    route.fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Darker.", "actions": []}), req))
    page.wait_for_timeout(500)
    expect(page.locator("#chat .bubble")).to_have_text([WELCOME])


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
    assert page.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["Keep my edit"]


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


def test_a_draft_write_that_fails_leaves_the_song_and_its_notes_as_they_were(studio):
    # #214 review round 23: the draft's time is written in the draft's own transaction. Written on its own before it, a
    # draft write that then failed left the new time with the old draft, and start-up took that draft for another song.
    page = studio
    show_part(page, "song")
    keep_notes(page, "Kept before the failed write")
    before = page.evaluate("async () => (await (" + IDB_GET + ")('draft'))?.bpm")
    page.evaluate("""() => {
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (key === 'draft') { IDBObjectStore.prototype.put = put; throw new DOMException('refused once', 'DataError'); }
        return put.call(this, value, key);
      };
    }""")
    page.fill("#bpm", str(before + 7))
    page.locator("#bpm").dispatch_event("change")
    expect(page.locator("#status")).to_contain_text("Could not save the draft on this device")
    assert page.evaluate("async () => (await (" + IDB_GET + ")('draft'))?.bpm") == before
    page.reload()
    page.wait_for_function(STARTED)
    show_part(page, "song")
    expect(page.locator("#chatnotes")).to_have_value("Kept before the failed write")
    assert int(page.locator("#bpm").input_value()) == before


def second_tab(a):
    b = a.context.new_page()
    problems = []
    b.on("pageerror", lambda exc: problems.append(f"pageerror: {exc}"))
    b.on("console", lambda msg: problems.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    b.goto(a.url)
    b.wait_for_function(STARTED)
    show_part(b, "song")
    return b, problems


# An older Tandem's database, as storage.js openKV opened it before JAM.1: version 1, closing itself on versionchange.
OLD_OPEN = """() => new Promise((resolve, reject) => {
  const open = indexedDB.open('tandem', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  open.onerror = () => resolve(open.error.name);
  open.onsuccess = () => { window.oldDb = open.result; window.oldDb.onversionchange = () => window.oldDb.close(); resolve('open'); };
})"""
# That older Tandem's draft write, as its saveDraft makes it: the draft's time on its own, then the draft alone, without
# the song id beside it. Either write throws at once on a closing connection, before its own failure handling.
OLD_DRAFT_WRITE = """draft => new Promise(resolve => {
  const put = (key, value) => new Promise((ok, fail) => {
    const tx = window.oldDb.transaction('kv', 'readwrite');
    tx.objectStore('kv').put(value, key);
    tx.oncomplete = () => ok();
    tx.onerror = () => fail(tx.error);
  });
  try {
    const time = put('draft-changed', Date.now());
    put('draft', draft).then(() => time).then(() => resolve('written'), e => resolve(e.name));
  } catch (e) { resolve(e.name); }
})"""
# #214 review round 23: the same, with the older tab's clock at the millisecond of this release's stamp.
OLD_DRAFT_WRITE_AT_STAMP = OLD_DRAFT_WRITE.replace(
    "draft => new Promise(resolve => {",
    "([draft, at]) => new Promise(resolve => {").replace("put('draft-changed', Date.now())", "put('draft-changed', at)")
OLD_DRAFT_READ = """() => new Promise(resolve => {
  const req = window.oldDb.transaction('kv').objectStore('kv').get('draft');
  req.onsuccess = () => resolve(req.result);
})"""


def test_a_tandem_from_before_the_conversation_keeps_saving_and_its_draft_is_another_song(studio):
    # #214 review round 5: a tab still on the release before JAM.1 writes the draft without the song id beside it, so a
    # draft it wrote with the same contents would look like this song and bring back its notes. Round 21: the database
    # stays at version 1, so that tab's connection stays open and its saves (and its own recovery when one fails) work
    # as they did; its draft is told apart by the time it writes before it, which differs from the one stamped beside
    # the song id.
    a = studio
    old = a.context.new_page()
    old.goto(a.url.split("?")[0].rstrip("/") + "/manifest.webmanifest")
    # The older Tandem had the database before this one: it is made again at version 1 and held open.
    assert old.evaluate("() => new Promise(r => { const d = indexedDB.deleteDatabase('tandem'); d.onsuccess = d.onerror = () => r(true); })")
    assert old.evaluate(OLD_OPEN) == "open"
    a.reload()
    a.wait_for_function(STARTED)
    a.click("#demo")
    show_part(a, "song")
    keep_notes(a, "Only in the demo")
    notes = a.locator("#notecount").text_content()
    assert notes != "0 notes"
    # The older tab writes the same draft this one has: its connection is open and the write lands.
    same = old.evaluate(OLD_DRAFT_READ)
    assert same["notes"], "the older tab reads the demo this tab wrote"
    assert old.evaluate(OLD_DRAFT_WRITE, same) == "written"
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatnotes")).to_have_value("")
    # Round 25: it may also be this song whose draft write failed after its time landed, so the earlier conversation is
    # offered, and left once this song has one of its own.
    expect(a.locator("#chatwas")).to_be_visible()
    # The draft is now this tab's own song again: a note kept on it comes back after a reload.
    keep_notes(a, "Mine now")
    expect(a.locator("#chatwas")).to_be_hidden()
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#chatnotes")).to_have_value("Mine now")
    expect(a.locator("#chatwas")).to_be_hidden()
    # Round 23: the same draft written by the older tab in the very millisecond of this tab's stamp is another song too.
    stamp = a.evaluate("async () => (await (" + IDB_GET + ")('draft-song-stamp'))")
    assert isinstance(stamp, float) and stamp % 1 == 0.5, stamp
    same = old.evaluate(OLD_DRAFT_READ)
    assert old.evaluate(OLD_DRAFT_WRITE_AT_STAMP, [same, int(stamp)]) == "written"
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatnotes")).to_have_value("")
    keep_notes(a, "Mine now")
    # A blank draft from the older tab is another song too, and still lands after this tab opened the database again.
    blank = {"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
             "notes": [], "drums": []}
    assert old.evaluate(OLD_DRAFT_WRITE, blank) == "written"
    assert old.evaluate(OLD_OPEN) == "open"
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text("0 notes")
    expect(a.locator("#chatnotes")).to_have_value("")


# #214 review round 25: the older Tandem's draft write whose time lands and whose draft does not.
OLD_TIME_ONLY = """() => new Promise(resolve => {
  const tx = window.oldDb.transaction('kv', 'readwrite');
  tx.objectStore('kv').put(Date.now(), 'draft-changed');
  tx.oncomplete = () => resolve('written');
  tx.onerror = () => resolve(tx.error.name);
})"""


def offered_after_a_failed_old_write(a):
    # The example with a note only in its conversation, then an older tab's draft write whose time lands and whose draft
    # does not; reloaded, the conversation is offered to bring back. Returns the older tab, the note count and the draft.
    old = a.context.new_page()
    old.goto(a.url.split("?")[0].rstrip("/") + "/manifest.webmanifest")
    assert old.evaluate("() => new Promise(r => { const d = indexedDB.deleteDatabase('tandem'); d.onsuccess = d.onerror = () => r(true); })")
    assert old.evaluate(OLD_OPEN) == "open"
    a.reload()
    a.wait_for_function(STARTED)
    a.click("#demo")
    show_part(a, "song")
    keep_notes(a, "Only in the demo")
    expect(a.locator("#chatwas")).to_be_hidden()
    notes = a.locator("#notecount").text_content()
    draft = a.evaluate("async () => JSON.stringify(await (" + IDB_GET + ")('draft'))")
    assert old.evaluate(OLD_TIME_ONLY) == "written"
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatnotes")).to_have_value("")
    expect(a.locator("#chatwas")).to_be_visible()
    return old, notes, draft


def test_an_older_tandems_failed_draft_write_leaves_the_conversation_to_bring_back(studio):
    # #214 review round 25: an older tab writes the draft's time, then its draft write fails. The draft is this song's,
    # but it looks the same as a draft that older tab wrote the same, which is another song. So the draft opens as
    # another song, and this song's conversation is offered to bring back; brought back, it stays the draft's.
    a = studio
    old, notes, draft = offered_after_a_failed_old_write(a)
    # Round 27: a second such write, after start-up gave the draft an id of its own, still offers the same conversation.
    assert old.evaluate(OLD_OPEN) == "open"
    assert old.evaluate(OLD_TIME_ONLY) == "written"
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatwas")).to_be_visible()
    # Still offered after another reload, before it is taken.
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#chatwas")).to_be_visible()
    a.click("#chatwasgo")
    expect(a.locator("#chatnotes")).to_have_value("Only in the demo")
    expect(a.locator("#chatwas")).to_be_hidden()
    expect(a.locator("#status")).to_contain_text("The conversation from before is back.")
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#chatnotes")).to_have_value("Only in the demo")
    expect(a.locator("#chatwas")).to_be_hidden()
    assert a.evaluate("async () => JSON.stringify(await (" + IDB_GET + ")('draft'))") == draft
    assert a.evaluate("async () => (await (" + IDB_GET + ")('draft-song-was'))") is None


def test_a_draft_an_older_tandem_saves_after_the_offer_never_takes_the_conversation_back(studio):
    # #214 review round 27: after the offer, the older tab saves another draft (its time, then the draft), leaving the
    # song id and the offer beside it as they were. Bring it back reads the draft in the same transaction: it is another
    # song now, so nothing is written, the offer stays stored, and the older tab's draft opens as a song of its own.
    a = studio
    old, notes, draft = offered_after_a_failed_old_write(a)
    blank = {"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
             "notes": [], "drums": []}
    assert old.evaluate(OLD_OPEN) == "open"
    assert old.evaluate(OLD_DRAFT_WRITE, blank) == "written"
    a.click("#chatwasgo")
    expect(a.locator("#status")).to_contain_text("could not be brought back")
    assert a.evaluate("async () => (await (" + IDB_GET + ")('draft-song-was'))") is not None
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text("0 notes")
    expect(a.locator("#chatnotes")).to_have_value("")


# Keep a real read-write transaction ahead of recovery on the same object store, so its reads cannot start
# until the edit has been made. Each request queues the next one before the transaction can complete.
HOLD_RECOVERY = """() => {
  const tx = window.oldDb.transaction('kv', 'readwrite');
  const store = tx.objectStore('kv');
  const hold = () => { if (!window.releaseRecovery) store.get('draft').onsuccess = hold; };
  hold();
}"""


@pytest.mark.parametrize("edit", ["notes", "tempo"])
def test_an_edit_during_recovery_is_saved_with_the_recovered_song(studio, edit):
    a = studio
    old, _, _ = offered_after_a_failed_old_write(a)
    offered = old.evaluate("(" + IDB_GET + ")('draft-song-was')")
    assert a.evaluate(OLD_OPEN) == "open"
    a.evaluate(HOLD_RECOVERY)
    a.click("#chatwasgo")
    if edit == "notes":
        a.fill("#chatnotes", "New bridge note")
        a.press("#chatnotes", "Tab")
    else:
        a.fill("#bpm", "120")
        a.press("#bpm", "Tab")
    a.evaluate("window.releaseRecovery = true")
    expect(a.locator("#chatwas")).to_be_hidden()
    if edit == "notes":
        expect(a.locator("#status")).to_contain_text("Kept what Tandem remembers")
    else:
        expect(a.locator("#status")).to_contain_text("The conversation from before is back.")
    assert a.evaluate("(" + IDB_GET + ")('draft-song')") == offered["was"]
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    notes = "Only in the demo"
    expect(a.locator("#chatnotes")).to_have_value(f"New bridge note\n{notes}" if edit == "notes" else notes)
    if edit == "tempo":
        expect(a.locator("#bpm")).to_have_value("120")


@pytest.mark.parametrize("undo", [False, True])
def test_a_song_change_during_recovery_is_saved_after_it(studio, undo):
    # #214 review round 31: New song and Undo back to the song being recovered while Bring it back runs: the draft ends
    # on the song shown. This covers the flow; the next test is the one that fails when keepRestored does not wait.
    a = studio
    old, notes, _ = offered_after_a_failed_old_write(a)
    offered = old.evaluate("(" + IDB_GET + ")('draft-song-was')")
    assert a.evaluate(OLD_OPEN) == "open"
    a.evaluate(HOLD_RECOVERY)
    a.click("#chatwasgo")
    a.click("#newsong")
    expect(a.locator("#status")).to_contain_text("New song")
    if undo:
        a.click("#undo")
    a.evaluate("window.releaseRecovery = true")
    if undo:
        expect(a.locator("#status")).to_contain_text("The conversation from before is back.")
        expect(a.locator("#chatnotes")).to_have_value("Only in the demo")
    for _ in range(100):
        song = a.evaluate("(" + IDB_GET + ")('draft-song')")
        if (song == offered["was"]) == undo:
            break
        a.wait_for_timeout(100)
    assert (song == offered["was"]) == undo
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes if undo else "0 notes")
    expect(a.locator("#chatnotes")).to_have_value("Only in the demo" if undo else "")


def test_undo_during_recovery_keeps_typed_notes_under_the_recovered_song(studio):
    # #214 review round 32: notes typed while Bring it back waits, then Redo to another song and Undo back. keepRestored
    # must wait for the recovery and take the song id when its own transaction opens: taken before, it writes this tab's
    # conversation under the offered song id, a row nothing reads. (New song is made and undone before the recovery:
    # with notes typed, New song would save a version, which the held transaction would hold too.)
    a = studio
    old, notes, _ = offered_after_a_failed_old_write(a)
    offered = old.evaluate("(" + IDB_GET + ")('draft-song-was')")
    a.click("#newsong")
    expect(a.locator("#status")).to_contain_text("New song")
    a.click("#undo")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatwas")).to_be_visible()
    assert a.evaluate(OLD_OPEN) == "open"
    a.evaluate(HOLD_RECOVERY)
    a.click("#chatwasgo")
    a.fill("#chatnotes", "Typed while it waits")
    a.press("#chatnotes", "Tab")
    a.click("#redo")
    expect(a.locator("#notecount")).to_have_text("0 notes")
    a.click("#undo")
    expect(a.locator("#notecount")).to_have_text(notes)
    a.evaluate("window.releaseRecovery = true")
    expect(a.locator("#chatwas")).to_be_hidden()
    expect(a.locator("#chatnotes")).to_have_value("Typed while it waits\nOnly in the demo")
    for _ in range(100):
        if a.evaluate("(" + IDB_GET + ")('draft-song')") == offered["was"]:
            break
        a.wait_for_timeout(100)
    a.wait_for_timeout(500)
    assert a.evaluate("(" + IDB_GET + ")('draft-song')") == offered["was"]
    assert a.evaluate("(" + IDB_GET + ")('conversation:' + " + json.dumps(offered["song"]) + ")") is None
    kept = a.evaluate("(" + IDB_GET + ")('conversation:' + " + json.dumps(offered["was"]) + ")")
    assert kept["notes"] == ["Typed while it waits", "Only in the demo"]
    a.reload()
    a.wait_for_function(STARTED)
    show_part(a, "song")
    expect(a.locator("#notecount")).to_have_text(notes)
    expect(a.locator("#chatnotes")).to_have_value("Typed while it waits\nOnly in the demo")


@pytest.mark.parametrize("end", [6, 12])
def test_recovery_keeps_the_notes_selection_while_typing(studio, end):
    a = studio
    offered_after_a_failed_old_write(a)
    assert a.evaluate(OLD_OPEN) == "open"
    a.evaluate(HOLD_RECOVERY)
    a.click("#chatwasgo")
    box = a.locator("#chatnotes")
    box.focus()
    box.press_sequentially("Quiet bridge.")
    box.evaluate("(box, end) => box.setSelectionRange(6, end)", end)
    a.evaluate("window.releaseRecovery = true")
    expect(a.locator("#status")).to_contain_text("The conversation from before is back.")
    expect(box).to_be_focused()
    expect(box).to_have_value("Quiet bridge.")
    assert box.evaluate("box => [box.selectionStart, box.selectionEnd]") == [6, end]
    if end != 6:
        box.press("ArrowLeft")
    box.press_sequentially("wide ")
    expect(box).to_have_value("Quiet wide bridge.")


@pytest.mark.parametrize("same_tempo", [False, True])
def test_a_reply_with_no_changes_leaves_another_tabs_draft_alone(studio, same_tempo):
    # #214 review round 5: tab A is on the example; tab B starts a new song and keeps a note. A reply in A that changes
    # nothing makes no edit, so B's song stays the draft: B's reload shows B's song and note. Round 6: so does a reply
    # whose action changes nothing (the tempo A already has): an edit that records no change writes no draft.
    import tandem_backend as server
    a = studio
    a.click("#demo")
    show_part(a, "song")
    bpm = int(a.locator("#bpm").input_value())
    b, problems = second_tab(a)
    b.click("#newsong")
    expect(b.locator("#status")).to_contain_text("New song")
    show_part(b, "song")
    keep_notes(b, "Only in song B")
    actions = [{"type": "set_tempo", "bpm": bpm}] if same_tempo else []
    ask(a, server, json.dumps({"reply": "Sounds good as it is.", "actions": actions}), "how is it")
    expect(a.locator("#status")).to_contain_text("did not change the project")
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("Only in song B")
    expect(b.locator("#notecount")).to_have_text("0 notes")
    assert not problems, "\n".join(problems)


def test_notes_changed_in_a_stale_tab_keep_the_turns_another_tab_kept(studio):
    # #214 review round 5: tabs A and B are on one song; A completes an exchange, then B, which has not seen it, changes
    # only the notes. The notes replace the stored conversation's, and A's exchange stays.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "The old note")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("The old note")
    ask(a, server, json.dumps({"reply": "Darker.", "actions": []}), "darker")
    for _ in range(200):
        if len(a.evaluate("async () => (await " + DRAFT_TALK + ").turns")) == 2:
            break
        a.wait_for_timeout(25)
    keep_notes(b, "A note from tab B")
    expect(b.locator("#chat .bubble")).to_have_text(["darker", "Darker."])
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("A note from tab B")
    expect(b.locator("#chat .bubble")).to_have_text(["darker", "Darker."])
    assert not problems, "\n".join(problems)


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
    stored = a.evaluate("async () => await " + DRAFT_TALK)
    assert stored["notes"] == ["Keep my newer edit"]
    assert stored["turns"] == [{"role": "user", "content": "darker"}, {"role": "assistant", "content": "Darker."}]
    b.reload()
    b.wait_for_function(STARTED)
    show_part(b, "song")
    expect(b.locator("#chatnotes")).to_have_value("Keep my newer edit")
    expect(b.locator("#chat .bubble")).to_have_text(["darker", "Darker."])
    assert not problems, "\n".join(problems)


def test_a_note_shown_when_a_reply_is_kept_can_be_removed(studio):
    # #214 review round 15: tab A asks; meanwhile tab B adds a note. When A's reply is kept, A's box shows the notes as
    # stored, B's note with them, and that is the base of A's next edit: removing B's note there removes it as stored.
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
    keep_notes(b, "The old note\nFrom B")
    route = held[0]
    req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
    route.fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Darker.", "actions": [], "notes": ["The old note"]}), req))
    expect(a.locator("#chat .bubble")).to_have_text([WELCOME, "darker", "Darker."])
    expect(a.locator("#chatnotes")).to_have_value("The old note\nFrom B")
    keep_notes(a, "The old note")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["The old note"]:
            break
        a.wait_for_timeout(25)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["The old note"]
    expect(a.locator("#chatnotes")).to_have_value("The old note")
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
        if page.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["The old note", "Darker now"]:
            break
        page.wait_for_timeout(25)
    assert page.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["The old note", "Darker now"]


def test_a_reply_brings_its_notes_after_typing_in_the_box_was_taken_back(studio):
    # #214 review round 16: a letter typed and deleted again leaves the box as it was, and leaving it sends no change event
    # (Chromium), so the box is not being changed: the next reply's notes are kept.
    import tandem_backend as server
    page = studio
    show_part(page, "song")
    page.locator("#chatnotes").focus()
    page.keyboard.type("x")
    page.keyboard.press("Backspace")
    page.keyboard.press("Tab")
    ask(page, server, json.dumps({"reply": "Darker.", "actions": [], "notes": ["Darker now"]}), "darker")
    expect(page.locator("#chatnotes")).to_have_value("Darker now")


# #214 review round 17: a write of the song's conversation is aborted while fix17FailTalk is set.
FAIL_TALK = """() => { window.fix17FailTalk = true; const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) { const req = put.call(this, value, key);
    if (window.fix17FailTalk && String(key).startsWith('conversation:')) this.transaction.abort(); return req; }; }"""


def stored_notes(page, want):
    for _ in range(200):
        if page.evaluate("async () => (await " + DRAFT_TALK + ")?.notes") == want:
            break
        page.wait_for_timeout(25)
    return page.evaluate("async () => (await " + DRAFT_TALK + ")?.notes")


@pytest.mark.parametrize("then", ["notes", "reply"])
def test_a_notes_edit_the_device_did_not_keep_is_kept_by_the_next_write(studio, then):
    # #214 review round 17: Stored is kept; the write adding First edit is aborted; the next write that succeeds, a notes
    # edit adding Second edit or a reply, keeps First edit too, as stored and in the box.
    import tandem_backend as server
    page = studio
    show_part(page, "song")
    keep_notes(page, "Stored")
    assert stored_notes(page, ["Stored"]) == ["Stored"]
    page.evaluate(FAIL_TALK)
    page.fill("#chatnotes", "Stored\nFirst edit")
    page.locator("#chatnotes").dispatch_event("change")
    expect(page.locator("#status")).to_contain_text("Could not keep the conversation on this device")
    page.evaluate("() => { window.fix17FailTalk = false; }")
    if then == "notes":
        keep_notes(page, "Stored\nFirst edit\nSecond edit")
        want = ["Stored", "First edit", "Second edit"]
    else:
        ask(page, server, json.dumps({"reply": "Darker.", "actions": []}), "darker")
        want = ["Stored", "First edit"]
    assert stored_notes(page, want) == want
    expect(page.locator("#chatnotes")).to_have_value("\n".join(want))


def test_a_chat_request_never_sends_a_note_another_tab_cleared(studio):
    # #214 review round 10: tabs A and B are on one song with a note; A clears it, and B's next request, which B has not
    # seen the clear for, sends the notes as stored: none. Notes being typed in B stay as typed.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "Do not send again")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Do not send again")
    keep_notes(a, "")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []:
            break
        a.wait_for_timeout(25)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []
    req, prompt = ask(b, server, json.dumps({"reply": "Darker.", "actions": []}), "darker")
    assert req.notes == [] and "Do not send again" not in prompt
    expect(b.locator("#chatnotes")).to_have_value("")
    # B again, after A keeps a note, with typing in its own box not kept yet (the form sent without leaving the box): the
    # request sends A's note, and the typing stays.
    keep_notes(a, "From tab A")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["From tab A"]:
            break
        a.wait_for_timeout(25)
    sent = []
    b.route("**/api/chat", lambda route: sent.append(route))
    b.locator("#chatnotes").focus()
    b.locator("#chatnotes").press_sequentially("Typed in B")
    b.evaluate("() => { document.getElementById('prompt').value = 'brighter'; document.getElementById('chatform').requestSubmit(); }")
    for _ in range(200):
        if sent:
            break
        b.wait_for_timeout(25)
    assert sent, "the chat request was not sent"
    req = server.ChatRequest.model_validate(json.loads(sent[0].request.post_data))
    assert req.notes == ["From tab A"]
    expect(b.locator("#chatnotes")).to_have_value("Typed in B")
    sent[0].fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Brighter.", "actions": []}), req))
    expect(b.locator("#chat .bubble")).to_have_text(["darker", "Darker.", "brighter", "Brighter."])
    expect(b.locator("#chatnotes")).to_have_value("Typed in B")
    assert not problems, "\n".join(problems)


@pytest.mark.parametrize("write", ["on its way", "lost"])
def test_a_chat_request_sent_with_a_notes_edit_pending_leaves_out_a_note_another_tab_cleared(studio, write):
    # JAM.1b: tabs A and B show a note; A clears it, and B, which has not seen that, adds a note and asks before its own
    # write is done (or after it failed). B sent its own copy, the cleared note included.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "Do not send again")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Do not send again")
    keep_notes(a, "")
    assert stored_notes(a, []) == []
    sent = []
    b.route("**/api/chat", lambda route: sent.append(route))
    edit = "() => { const n = document.getElementById('chatnotes'); n.value = 'Do not send again\\nNew idea'; n.dispatchEvent(new Event('change')); }"
    submit = "() => { document.getElementById('prompt').value = 'brighter'; document.getElementById('chatform').requestSubmit(); }"
    if write == "lost":
        b.evaluate(FAIL_TALK)
        b.evaluate(edit)
        expect(b.locator("#status")).to_contain_text("Could not keep the conversation on this device")
        b.evaluate("() => { window.fix17FailTalk = false; }")
        b.evaluate(submit)
    else:
        # In one turn of the page, so the edit's write cannot finish before the question is asked.
        b.evaluate("() => { (" + edit + ")(); (" + submit + ")(); }")
    for _ in range(200):
        if sent:
            break
        b.wait_for_timeout(25)
    assert sent, "the chat request was not sent"
    req = server.ChatRequest.model_validate(json.loads(sent[0].request.post_data))
    assert req.notes == ["New idea"]
    expect(b.locator("#chatnotes")).to_have_value("New idea")
    sent[0].fulfill(status=200, json=server.chat_plan(json.dumps({"reply": "Brighter.", "actions": []}), req))
    expect(b.locator("#chat .bubble")).to_have_text([WELCOME, "brighter", "Brighter."])
    assert stored_notes(b, ["New idea"]) == ["New idea"]
    talk = b.evaluate(DRAFT_TALK)
    assert [t["content"] for t in talk["turns"]] == ["brighter", "Brighter."]
    assert not problems, "\n".join(problems)


def test_an_edit_in_a_stale_notes_box_never_brings_back_a_note_another_tab_cleared(studio):
    # #214 review round 13: tabs A and B show two notes; A removes the first, and B, which has not seen that, adds a third
    # line to its box and leaves it. B's edit is applied to the notes as stored, so the removed note stays gone, in B's
    # box, as stored and in B's next request.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "Remove this\nKeep this")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Remove this\nKeep this")
    keep_notes(a, "Keep this")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["Keep this"]:
            break
        a.wait_for_timeout(25)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["Keep this"]
    expect(b.locator("#chatnotes")).to_have_value("Remove this\nKeep this")
    b.locator("#chatnotes").focus()
    b.locator("#chatnotes").press("End")
    b.keyboard.press("Control+End")
    b.locator("#chatnotes").press_sequentially("\nNew idea")
    b.locator("#chatnotes").press("Tab")
    expect(b.locator("#status")).to_have_text("Kept what Tandem remembers about this song.")
    expect(b.locator("#chatnotes")).to_have_value("Keep this\nNew idea")
    assert b.evaluate("async () => (await " + DRAFT_TALK + ").notes") == ["Keep this", "New idea"]
    req, prompt = ask(b, server, json.dumps({"reply": "Darker.", "actions": []}), "darker")
    assert req.notes == ["Keep this", "New idea"] and "Remove this" not in prompt
    assert not problems, "\n".join(problems)


# #214 review round 12: the song's conversation removed past SONGS_KEPT after another tab cleared its note, as the list of
# songs kept records it: no stored conversation, and the one it had (empty) in `gone`.
EVICT = """async () => {
  const {openKV} = await import('/storage.js');
  const {conversationDigest, emptyConversation, conversationKey, CONVERSATIONS_KEY} = await import('/conversation.js');
  const db = await openKV(indexedDB), song = await db.get('draft-song');
  await db.updateMany([], () => [[[conversationKey(song), undefined], [CONVERSATIONS_KEY, {songs: [], draft: 'another-song',
    gone: [{song, digest: conversationDigest(emptyConversation())}]}]], null]);
}"""


def test_a_chat_request_never_sends_a_note_of_a_song_removed_after_another_tab_cleared_it(studio):
    # #214 review round 12: B still shows the note; the song's conversation was removed after A cleared it, so B's request
    # sends none (conversation.js latestFor), not B's older copy.
    import tandem_backend as server
    a = studio
    show_part(a, "song")
    keep_notes(a, "Do not send again")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Do not send again")
    a.evaluate(EVICT)
    expect(b.locator("#chatnotes")).to_have_value("Do not send again")
    req, prompt = ask(b, server, json.dumps({"reply": "Darker.", "actions": []}), "darker")
    assert req.notes == [] and "Do not send again" not in prompt
    expect(b.locator("#chatnotes")).to_have_value("")
    assert not problems, "\n".join(problems)


def test_a_version_kept_on_opening_a_file_never_keeps_a_note_another_tab_cleared(studio, tmp_path):
    # #214 review round 12: B, which has not seen A clear the note, opens a Tandem file with a recording; the draft kept
    # first as a version has the conversation as stored, without the note.
    a = studio
    a.click("#demo")
    show_part(a, "song")
    keep_notes(a, "Do not save again")
    b, problems = second_tab(a)
    expect(b.locator("#chatnotes")).to_have_value("Do not save again")
    keep_notes(a, "")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []:
            break
        a.wait_for_timeout(25)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []
    expect(b.locator("#chatnotes")).to_have_value("Do not save again")
    wav = io.BytesIO()
    with wave.open(wav, "wb") as w:
        w.setparams((1, 2, 44100, 0, "NONE", "not compressed"))
        w.writeframes(bytes(8820))
    path = tmp_path / "Incoming.tandem.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("tandem.json", json.dumps({"format": "tandem-bundle", "version": 1, "name": "Incoming"}))
        z.writestr("project.json", json.dumps({"format": "tandem-project", "version": 1, "notes": [], "drums": []}))
        z.writestr("original.wav", wav.getvalue())
    b.set_input_files("#projectfile", str(path))
    expect(b.locator("#status")).to_contain_text("Opened Incoming with its recording.")
    kept = b.evaluate("async () => (" + IDB_GET + ")('versions')")
    entry = next(e for e in (kept if isinstance(kept, list) else kept["entries"]) if e["name"] == "Before Incoming")
    assert "Do not save again" not in json.dumps(entry.get("conversation"))
    b.click('#versionlist button[title="Restore Before Incoming"]')
    expect(b.locator("#status")).to_contain_text("Restored version: Before Incoming")
    expect(b.locator("#chatnotes")).to_have_value("")
    assert not problems, "\n".join(problems)


def test_a_save_in_a_stale_tab_never_keeps_a_note_another_tab_cleared(studio, tmp_path):
    # #214 review round 11: tabs A and B are on one song with a note; A clears it, and B, which has not seen the clear, saves
    # a version and the song's Tandem file: both keep the conversation as stored, without the note, and B shows it cleared.
    a = studio
    show_part(a, "song")
    keep_notes(a, "Do not save again")
    b, problems = second_tab(a)
    c, more = second_tab(a)
    for tab in (b, c):
        expect(tab.locator("#chatnotes")).to_have_value("Do not save again")
    keep_notes(a, "")
    for _ in range(200):
        if a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []:
            break
        a.wait_for_timeout(25)
    assert a.evaluate("async () => (await " + DRAFT_TALK + ").notes") == []
    for tab in (b, c):
        expect(tab.locator("#chatnotes")).to_have_value("Do not save again")
    b.fill("#versionname", "From B")
    b.click("#saveversion")
    expect(b.locator("#status")).to_have_text("Saved version: From B")
    kept = b.evaluate("async () => (" + IDB_GET + ")('versions')")
    entry = next(e for e in (kept if isinstance(kept, list) else kept["entries"]) if e["name"] == "From B")
    assert "Do not save again" not in json.dumps(entry.get("conversation"))
    expect(b.locator("#chatnotes")).to_have_value("")
    # The Tandem file, saved from a third tab still showing the note, has none either.
    with c.expect_download() as dl:
        c.click("#savebundle")
    path = tmp_path / "song.tandem.zip"
    dl.value.save_as(path)
    with zipfile.ZipFile(path) as z:
        names = z.namelist()
        talk = json.loads(z.read("conversation.json")) if "conversation.json" in names else {"notes": []}
    assert talk["notes"] == []
    expect(c.locator("#chatnotes")).to_have_value("")
    assert problems == [] and more == []


# #214 review round 33: a page of the app's origin that is not the studio holds a read-write transaction on the store,
# so the start-up reads of tabs opened meanwhile wait behind it and run together when it is released.
HOLD_STARTUP = """() => new Promise(resolve => {
  const open = indexedDB.open('tandem');
  open.onsuccess = () => {
    const store = open.result.transaction('kv', 'readwrite').objectStore('kv');
    const hold = () => { if (!window.releaseStartup) store.get('draft').onsuccess = hold; };
    hold();
    resolve(true);
  };
})"""
# Marks the start-up read in a studio tab: its getMany asks for draft-song-was last.
SEE_STARTUP_READ = """(() => {
  const get = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (key) { if (key === 'draft-song-was') window.startupRead = true; return get.call(this, key); };
})()"""
# Every song stored with a conversation holding notes: {key: notes}.
NOTED_SONGS = """() => new Promise((resolve, reject) => {
  const open = indexedDB.open('tandem');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, out = {}, req = db.transaction('kv').objectStore('kv').openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) { db.close(); resolve(out); return; }
      if (typeof c.key === 'string' && c.key.startsWith('conversation:') && c.value?.notes?.length) out[c.key] = c.value.notes;
      c.continue();
    };
  };
})"""


# The draft as a Tandem from before JAM.1 leaves it: no song id, digest or stamp beside it.
DRAFT_ALONE = """draft => new Promise(resolve => {
  const open = indexedDB.open('tandem');
  open.onsuccess = () => {
    const tx = open.result.transaction('kv', 'readwrite'), s = tx.objectStore('kv');
    s.put(draft, 'draft');
    for (const k of ['draft-song', 'draft-song-digest', 'draft-song-stamp', 'draft-song-was']) s.delete(k);
    tx.oncomplete = () => { open.result.close(); resolve(true); };
  };
})"""
# JAM.1b: aborts this tab's first `times` claims of the draft (start-up's writes of the draft's song id).
FAIL_CLAIMS = """(() => {
  let left = TIMES;
  const put = IDBObjectStore.prototype.put;
  IDBObjectStore.prototype.put = function (value, key) {
    const req = put.call(this, value, key);
    if (key === 'draft-song' && left > 0) { left--; window.claimsFailed = (window.claimsFailed || 0) + 1; this.transaction.abort(); }
    return req;
  };
})()"""


@pytest.mark.parametrize("fails", [0, 1])
def test_two_tabs_starting_together_on_a_draft_without_a_song_keep_one_song(studio, fails):
    # #214 review round 33: each tab reading a draft with no song id of its own made an id and claimed the draft for it,
    # and the tab whose claim lost went on with its own id, so its startup save and its notes went under another song.
    # JAM.1b: with the first tab's first claim aborted too, which start-up counted as won.
    a = studio
    url = a.url
    base = url.split("/?")[0].split("#")[0].rstrip("/")
    draft = a.evaluate("async () => (await (" + IDB_GET + ")('draft'))")
    draft["bpm"] = 113
    # The draft as a Tandem from before JAM.1 leaves it: no song id, digest or stamp beside it.
    assert a.evaluate(DRAFT_ALONE, draft)
    a.goto("about:blank")
    holder = a.context.new_page()
    holder.goto(base + "/api/health")
    assert holder.evaluate(HOLD_STARTUP)
    a.context.add_init_script(SEE_STARTUP_READ)
    if fails:
        a.add_init_script(FAIL_CLAIMS.replace("TIMES", str(fails)))
    b = a.context.new_page()
    problems = []
    for p in (a, b):
        p.on("pageerror", lambda exc: problems.append(f"pageerror: {exc}"))
        p.on("console", lambda msg: problems.append(f"console.{msg.type}: {msg.text}") if msg.type == "error" else None)
    a.goto(url, wait_until="commit")
    b.goto(url, wait_until="commit")
    for p in (a, b):
        p.wait_for_function("window.startupRead === true")
    holder.evaluate("() => { window.releaseStartup = true; }")
    for p, text in ((a, "Kept in the first tab"), (b, "Kept in the second tab")):
        p.wait_for_function(STARTED)
        expect(p.locator("#bpm")).to_have_value("113")
        show_part(p, "song")
        keep_notes(p, text)
    assert (a.evaluate("window.claimsFailed") or 0) == fails
    song = a.evaluate("async () => (await (" + IDB_GET + ")('draft-song'))")
    noted = a.evaluate(NOTED_SONGS)
    assert list(noted) == ["conversation:" + song], noted
    assert not problems, "\n".join(problems)


def test_a_claim_that_keeps_failing_is_said_and_the_draft_still_opens(studio):
    # JAM.1b: start-up tries the claim five times; when every one is aborted the draft opens and the reason stays shown.
    a = studio
    draft = a.evaluate("async () => (await (" + IDB_GET + ")('draft'))")
    draft["bpm"] = 113
    assert a.evaluate(DRAFT_ALONE, draft)
    a.add_init_script(FAIL_CLAIMS.replace("TIMES", "5"))
    a.reload()
    a.wait_for_function(STARTED)
    assert a.evaluate("window.claimsFailed") == 5
    expect(a.locator("#bpm")).to_have_value("113")
    expect(a.locator("#status")).to_contain_text("Could not save which song the draft is on this device")
    # A write that works later keeps the notes with the draft's song.
    show_part(a, "song")
    keep_notes(a, "Kept after all")
    assert stored_notes(a, ["Kept after all"]) == ["Kept after all"]


def test_a_claim_another_tab_makes_after_the_last_failed_try_is_kept(studio):
    # #226 review round 2: when this tab's fifth claim aborted, start-up went on with an id of its own without reading the
    # draft again, so a claim another tab committed next was replaced and that song's notes were left behind.
    a = studio
    draft = a.evaluate("async () => (await (" + IDB_GET + ")('draft'))")
    draft["bpm"] = 113
    assert a.evaluate(DRAFT_ALONE, draft)
    # What the other tab commits: its claim of the same draft, and a note kept under its song.
    claim = a.evaluate("""async draft => {
      const c = await import('/conversation.js'), time = await (GET)('draft-changed');
      return [...c.claimWrites(draft, undefined, draft, undefined, 'winner', time ?? null),
        [c.conversationKey('winner'), c.storedConversation({notes: ['Kept by the other tab'], turns: []}, 'winner')]];
    }""".replace("GET", IDB_GET), draft)
    a.add_init_script("""(() => {
      const claim = CLAIM, put = IDBObjectStore.prototype.put;
      let left = 5;
      IDBObjectStore.prototype.put = function (value, key) {
        const req = put.call(this, value, key);
        if (key === 'draft-song' && left > 0) {
          left--;
          const db = this.transaction.db;
          this.transaction.abort();
          if (!left) {
            window.otherClaimed = true;
            const s = db.transaction('kv', 'readwrite').objectStore('kv');
            for (const [k, v] of claim) put.call(s, v, k);
          }
        }
        return req;
      };
    })()""".replace("CLAIM", json.dumps(claim)))
    a.reload()
    a.wait_for_function(STARTED)
    assert a.evaluate("window.otherClaimed") is True
    expect(a.locator("#bpm")).to_have_value("113")
    expect(a.locator("#status")).not_to_contain_text("Could not save which song")
    show_part(a, "song")
    expect(a.locator("#chatnotes")).to_have_value("Kept by the other tab")
    assert a.evaluate("async () => (await (" + IDB_GET + ")('draft-song'))") == "winner"
