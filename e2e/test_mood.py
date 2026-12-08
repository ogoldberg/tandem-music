"""MOOD.1 and MOOD.2: Make it feel. With an AI model connected the description goes to the chat and its set_feel action
chooses and shapes the feeling (the model's text is canned here: e2e runs without provider credentials); without one:
MOOD.1: Make it feel. The person says in their own words how the song should feel; Tandem reads a feeling from the words on
the device and shapes the chords, the instruments, the beat and the mix around the tune in one edit. The melody's notes and the
speed never change, a beat the person made stays, the report says what was done, and Undo puts the song back."""
import json

import pytest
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
    import tandem_backend as server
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

        sent = connect_ai(page, server, json.dumps({"reply": "Tell me more.", "actions": []}))
        open_view(page, "ask")
        page.fill("#prompt", "less busy")
        page.click("#chatform button[type=submit]")
        expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
        assert sent[0][0].feel is None


def connect_ai(page, server, model_text):
    """Reports an AI model as connected and answers the chat with chat_plan(model_text) for the real request."""
    sent = []

    def config(route):
        r = route.fetch()
        route.fulfill(response=r, json={**r.json(), "ai_ready": True})

    def answer(route):
        req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
        sent.append((req, server.chat_messages(req)[-1]["content"]))
        route.fulfill(status=200, json=server.chat_plan(model_text if isinstance(model_text, str) else model_text(req), req))
    page.route("**/api/config", config)
    page.unroute("**/api/chat")
    page.route("**/api/chat", answer)
    return sent


def test_with_an_ai_model_connected_it_chooses_and_shapes_the_feeling_and_follow_ups_know_it(studio, tmp_path):
    import tandem_backend as server
    page = studio
    open_tune(page, tmp_path)
    before = saved(page, tmp_path)
    show_part(page, "song")

    def model(req):
        if req.feel is None:
            # The unknown beat is left out by validation; the rest is the feeling.
            return json.dumps({"reply": "The last day of school sounds glad and a little wistful: bittersweet, with seventh chords.", "actions": [
                {"type": "set_feel", "feeling": "bittersweet", "chords_instrument": "organ", "room": 0.5, "beat": "cowbell"}]})
        return json.dumps({"reply": "Darker: no drums and more room.", "actions": [{"type": "set_feel", **{**req.feel.model_dump(exclude_none=True), "beat": "none", "room": 0.7}}]})
    sent = connect_ai(page, server, model)

    # No listed word names a feeling here: the word list alone finds nothing, so only the AI can have chosen one.
    assert page.evaluate("async text => (await import('/mood.js')).readMood(text)", "the last day of school") is None
    feel(page, "the last day of school")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "bittersweet")
    expect(page.locator("#feelinfo")).to_contain_text("Tandem’s AI chose bittersweet, shaped for your words. The last day of school sounds glad and a little wistful")
    expect(page.locator("#status")).to_have_text("Made it feel bittersweet. Play to hear it; Undo puts the song back as it was.")
    req, prompt = sent[0]
    assert req.message == "Make the song feel like this: the last day of school" and req.feel is None
    assert "Feel: " not in prompt
    lines = dict(report(page))
    assert lines["chords"] == "Chords in C major: seventh chords struck twice a bar, on organ"
    assert lines["beat"] == "A half-time beat, played softly"
    after = saved(page, tmp_path)
    assert after["notes"] == TUNE and after["bpm"] == 100, "the melody and the speed are the person's"
    assert after["harmony_instrument"] == "organ" and after["drums"]
    assert after["mix"] == {"drums": {"level": -8}, "voice": {"room": 0.5}}
    expect(page.locator("#chat .bubble").last).to_contain_text("What Tandem did: Chords in C major")

    # A follow-up in the chat: the request carries the feeling last made, and the reply shapes it again.
    page.fill("#prompt", "darker")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#feelinfo")).to_contain_text("Darker: no drums and more room.")
    req, prompt = sent[1]
    assert req.feel.model_dump(exclude_none=True) == {"feeling": "bittersweet", "chords_instrument": "organ", "room": 0.5}
    assert 'Feel: the arrangement was last made {"feeling":"bittersweet","chords_instrument":"organ","room":0.5} with set_feel.' in prompt
    darker = saved(page, tmp_path)
    assert darker["drums"] == [] and darker["mix"]["voice"] == {"room": 0.7} and darker["notes"] == TUNE

    # Each is one Undo.
    page.click("#undo")
    assert saved(page, tmp_path) == after
    page.click("#undo")
    assert saved(page, tmp_path) == before


@pytest.mark.parametrize("actions", [[], [{"type": "set_tempo", "bpm": 80}]])
def test_when_the_ai_cannot_be_reached_or_names_no_feeling_the_words_are_read_here(studio, tmp_path, actions):
    import tandem_backend as server
    page = studio
    open_tune(page, tmp_path)
    before = saved(page, tmp_path)
    show_part(page, "song")
    sent = connect_ai(page, server, json.dumps({"reply": "Tell me more about it.", "actions": actions}))

    # A reply without set_feel: the word list reads the description.
    feel(page, "calm and peaceful")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "calm")
    expect(page.locator("#feelinfo")).to_contain_text("Tandem heard “calm” and “peaceful”: calm.")
    assert len(sent) == 1
    after = saved(page, tmp_path)
    assert after["bpm"] == before["bpm"] and after["instrument"] == "flute"
    page.click("#undo")
    assert saved(page, tmp_path) == before

    # The chat's answer cannot be read (an error answer would log a console error, which fails every e2e test): said in the chat, and the words are still read here. A feeling's own button never asks the AI.
    page.unroute("**/api/chat")
    page.route("**/api/chat", lambda route: route.fulfill(status=200, content_type="application/json", body="not a reply"))
    feel(page, "joyful")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "joyful")
    expect(page.locator("#chat .bubble").last).to_contain_text("Could not contact the AI")
    page.unroute("**/api/chat")
    page.route("**/api/chat", lambda route: (_ for _ in ()).throw(AssertionError("a feeling's button asked the AI")))
    page.click('#feelchips button[data-mood="sad"]')
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "sad")


def test_make_it_feel_applies_only_the_first_valid_feeling_in_a_mixed_reply(studio, tmp_path):
    import tandem_backend as server
    page = studio
    open_tune(page, tmp_path, melody_locked=False)
    before = saved(page, tmp_path)
    show_part(page, "song")
    claim = "I slowed it to 80 BPM."
    skipped = "Make it feel only changes the feeling. The other actions in the reply were not done."
    actions = [
        {"type": "set_tempo", "bpm": 80},
        {"type": "transpose", "semitones": 2},
        {"type": "set_feel", "feeling": "unknown"},
        {"type": "set_feel", "feeling": "calm", "chords_instrument": "organ"},
        {"type": "set_feel", "feeling": "sad"},
        {"type": "set_instrument", "instrument": "guitar"},
    ]
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": claim, "actions": actions} if req.message.startswith("Make the song feel like this:")
        else {"reply": "Tell me more.", "actions": []}
    ))

    feel(page, "calm")
    expect(page.locator("#status")).to_contain_text("Made it feel")
    after = saved(page, tmp_path)
    assert after["bpm"] == before["bpm"] and after["notes"] == before["notes"]
    assert after["instrument"] == "flute" and after["harmony_instrument"] == "organ"
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "calm")
    bubble = page.locator("#chat .bubble").last
    for surface in (page.locator("#chat"), page.locator("#feelinfo")):
        expect(surface).not_to_contain_text(claim)
        expect(surface).to_contain_text(skipped)
        expect(surface).to_contain_text("AI chose calm")
    expect(page.locator("#chat")).to_contain_text("What Tandem did: Chords in C major")
    # The report is said once in Make it feel: in its list, not in the line above it as well.
    expect(page.locator("#feelinfo")).not_to_contain_text("Chords in C major")
    expect(page.locator("#feelreport")).to_contain_text("Chords in C major")
    narration = bubble.text_content()

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(bubble).to_have_text("Tell me more.")
    assert sent[1][0].history[-1].model_dump() == {"role": "assistant", "content": narration}

    page.click("#undo")
    assert saved(page, tmp_path) == before


def test_make_it_feel_does_not_repeat_the_models_account_of_an_action_the_server_left_out(studio, tmp_path):
    """With the melody protected the server takes the model's transpose out of the reply, so the page gets the feeling
    alone: nothing in the page's own count says an action went. The model's words about it are not shown or remembered."""
    import tandem_backend as server
    page = studio
    open_tune(page, tmp_path)
    before = saved(page, tmp_path)
    show_part(page, "song")
    claim = "I transposed your melody up two semitones."
    skipped = "Make it feel only changes the feeling. The other actions in the reply were not done."
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": claim, "actions": [{"type": "set_feel", "feeling": "calm"}, {"type": "transpose", "semitones": 2}]}
        if req.message.startswith("Make the song feel like this:") else {"reply": "Tell me more.", "actions": []}
    ))

    feel(page, "still water at dawn")
    expect(page.locator("#status")).to_contain_text("Made it feel calm")
    assert saved(page, tmp_path)["notes"] == before["notes"] == TUNE
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "calm")
    for surface in (page.locator("#chat"), page.locator("#feelinfo")):
        expect(surface).not_to_contain_text("transposed")
        expect(surface).to_contain_text(skipped)
        expect(surface).to_contain_text("AI chose calm")
    expect(page.locator("#chat")).to_contain_text("What Tandem did: Chords in C major")
    bubble = page.locator("#chat .bubble").last
    narration = bubble.text_content()

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(bubble).to_have_text("Tell me more.")
    assert sent[1][0].history[-1].model_dump() == {"role": "assistant", "content": narration}
    assert "transposed" not in narration


def test_make_it_feel_does_not_repeat_the_models_account_of_a_feeling_the_studio_refused(studio, tmp_path):
    """The server keeps the model's feeling, but the studio cannot make it on this song: seventh chords on every beat of
    400 notes are 1600 chord notes, more than the chat holds. The model's words say it was done; they are not shown or
    remembered, the reason is, and the words are then read here."""
    import tandem_backend as server
    page = studio
    notes = [{"m": 60 + i % 5, "t": round(i * 0.6, 3), "d": 0.6} for i in range(400)]
    project = tmp_path / "long.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
                                   "notes": notes, "drums": []}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    show_part(page, "song")
    claim = "I put joyful seventh chords on every beat."
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": claim, "actions": [{"type": "set_feel", "feeling": "joyful", "chords": "seventh", "beat": "none"}]}
        if req.message.startswith("Make the song feel like this:") else {"reply": "Tell me more.", "actions": []}
    ))

    feel(page, "calm and peaceful")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "calm")
    expect(page.locator("#feelinfo")).to_contain_text("Tandem heard “calm” and “peaceful”: calm.")
    chat = page.locator("#chat")
    expect(chat).not_to_contain_text("I put joyful")
    expect(chat).to_contain_text("AI chose joyful, but that could not be made on this song")
    expect(chat).to_contain_text("The chords would have 1600 notes")
    after = saved(page, tmp_path)
    assert after["notes"] == notes and after["instrument"] == "flute"

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
    history = [m.model_dump() for m in sent[1][0].history]
    assert history[-1]["role"] == "assistant" and history[-1]["content"].startswith("Tandem\u2019s AI chose joyful, but")
    assert not any("I put joyful" in m["content"] for m in history)
    # The reason goes to the model with it, so the next answer can stay inside what the song can take.
    assert "The chords would have 1600 notes" in history[-1]["content"]


def test_ask_tandem_does_not_repeat_the_models_account_of_a_feeling_the_studio_refused(studio, tmp_path):
    """The same refusal through the chat box: the reply says the feeling was made and also changes the speed. What is
    shown and sent back as history is that the feeling could not be made and why, and that the rest was done."""
    import tandem_backend as server
    page = studio
    notes = [{"m": 60 + i % 5, "t": round(i * 0.6, 3), "d": 0.6} for i in range(400)]
    project = tmp_path / "long.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
                                   "notes": notes, "drums": []}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    show_part(page, "song")
    claim = "I put joyful seventh chords on every beat and sped it up."
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": claim, "actions": [{"type": "set_tempo", "bpm": 104},
                                     {"type": "set_feel", "feeling": "joyful", "chords": "seventh", "beat": "none"}]}
        if req.message == "make it joyful and a bit faster" else {"reply": "Tell me more.", "actions": []}
    ))

    page.fill("#prompt", "make it joyful and a bit faster")
    page.click("#chatform button[type=submit]")
    chat = page.locator("#chat")
    expect(chat).to_contain_text("AI chose joyful, but that could not be made on this song")
    expect(chat).to_contain_text("the chat can hold 1024 a part")
    expect(chat).not_to_contain_text("Tandem could not do set_feel")
    expect(chat).to_contain_text("The other changes in the reply were made.")
    expect(chat).not_to_contain_text("I put joyful")
    after = saved(page, tmp_path)
    assert after["bpm"] == 104 and after["instrument"] == "piano" and after.get("harmony", []) == []

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
    history = [m.model_dump() for m in sent[1][0].history]
    assert history[-1]["role"] == "assistant" and history[-1]["content"].startswith("Tandem\u2019s AI chose joyful, but")
    assert "the chat can hold 1024 a part" in history[-1]["content"]
    assert not any("I put joyful" in m["content"] for m in history)


def long_song(page, tmp_path):
    notes = [{"m": 60 + i % 5, "t": round(i * 0.6, 3), "d": 0.6} for i in range(400)]
    project = tmp_path / "long.json"
    project.write_text(json.dumps({"format": "tandem-project", "version": 1, "bpm": 100, "instrument": "piano", "melody_locked": True,
                                   "notes": notes, "drums": []}))
    page.set_input_files("#projectfile", str(project))
    expect(page.locator("#status")).to_have_text("Project opened")
    show_part(page, "song")


def test_a_reply_with_many_refused_actions_is_remembered_short_enough_to_send_back(studio, tmp_path):
    """Every refused action is told in the chat, but the remembered turn stays inside what /api/chat accepts as a
    history entry (3000 characters), so the next message is still answered; the refusal and its reason come first."""
    import tandem_backend as server
    page = studio
    long_song(page, tmp_path)
    feeling = {"type": "set_feel", "feeling": "joyful", "chords": "seventh", "beat": "none"}
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": "Joyful and faster. " + "x" * 1100, "actions": [{"type": "set_tempo", "bpm": 104}] + [feeling] * 40}
        if req.message == "make it joyful and a bit faster" else {"reply": "Tell me more.", "actions": []}
    ))

    page.fill("#prompt", "make it joyful and a bit faster")
    page.click("#chatform button[type=submit]")
    chat = page.locator("#chat")
    expect(chat).to_contain_text("AI chose joyful, but that could not be made on this song")
    expect(chat).to_contain_text("Tandem could not do set_feel")
    # Other actions failed too, so the reply does not say the rest was done.
    expect(chat).not_to_contain_text("The other changes in the reply were made.")
    assert saved(page, tmp_path)["bpm"] == 104

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
    remembered = sent[1][0].history[-1].content
    assert len(remembered) == 3000
    assert remembered.startswith("Tandem\u2019s AI chose joyful, but") and "the chat can hold 1024 a part" in remembered


def test_a_long_reply_is_cut_between_characters_so_the_next_message_is_still_answered(studio, tmp_path):
    """A remembered turn is cut to 3000 UTF-16 units, and the cut can fall inside a character that takes two (a treble
    clef, an emoji): the half left behind is dropped, since /api/chat refuses a history entry holding half a character
    and every later message would fail."""
    import tandem_backend as server
    page = studio
    long_song(page, tmp_path)
    connect_ai(page, server, "")
    sent, refused = [], []

    def answer(route):
        try:
            req = server.ChatRequest.model_validate(json.loads(route.request.post_data))
        except ValueError as err:
            refused.append(str(err))
            route.fulfill(status=200, body="refused")
            return
        sent.append(req)
        route.fulfill(status=200, json={"reply": "x" + "\U0001d11e" * 1600 if len(sent) == 1 else "Tell me more.",
                                        "actions": [], "dropped": 0})
    page.unroute("**/api/chat")
    page.route("**/api/chat", answer)

    page.fill("#prompt", "what is a clef")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_contain_text("\U0001d11e")
    page.fill("#prompt", "and then")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
    assert refused == []
    assert sent[1].history[-1].content == "x" + "\U0001d11e" * 1499


def test_a_refused_feeling_in_the_chat_keeps_the_melody_lock_note_and_does_not_claim_what_the_server_left_out(studio, tmp_path):
    """The reply also asked for a melody change the lock left out: the note about the lock is still shown and
    remembered, and the reply does not say the other changes were made."""
    import tandem_backend as server
    page = studio
    long_song(page, tmp_path)
    sent = connect_ai(page, server, lambda req: json.dumps(
        {"reply": "Joyful, faster and up a tone.", "actions": [
            {"type": "set_tempo", "bpm": 104}, {"type": "transpose", "semitones": 2},
            {"type": "set_feel", "feeling": "joyful", "chords": "seventh", "beat": "none"}]}
        if req.message == "joyful, faster, up a tone" else {"reply": "Tell me more.", "actions": []}
    ))

    page.fill("#prompt", "joyful, faster, up a tone")
    page.click("#chatform button[type=submit]")
    chat = page.locator("#chat")
    expect(chat).to_contain_text("AI chose joyful, but that could not be made on this song")
    expect(chat).to_contain_text(server.LOCKED_REPLY)
    expect(chat).not_to_contain_text("The other changes in the reply were made.")
    expect(chat).not_to_contain_text("up a tone.")
    after = saved(page, tmp_path)
    assert after["bpm"] == 104 and after["notes"][0]["m"] == 60

    page.fill("#prompt", "less busy")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble").last).to_have_text("Tell me more.")
    assert sent[1][0].history[-1].content.endswith(server.LOCKED_REPLY)


def wait_held(page, held):
    # The request has been seen, but the route's handler lists its release only once it has run (the readiness
    # handler fetches the real config first): wait for it instead of reading an empty list.
    for _ in range(200):
        if held:
            return
        page.wait_for_timeout(50)
    raise AssertionError("the held answer never arrived")


@pytest.mark.parametrize("pending", ["readiness", "reply", "reply_without_feeling"])
def test_pending_feeling_stays_with_the_song_it_started_on(studio, tmp_path, pending):
    page = studio
    open_tune(page, tmp_path)
    show_part(page, "song")
    held, sent = [], []

    def config(route):
        response = route.fetch()
        data = {**response.json(), "ai_ready": True}
        if pending == "readiness":
            held.append(lambda: route.fulfill(response=response, json=data))
        else:
            route.fulfill(response=response, json=data)

    def answer(route):
        sent.append(route.request.post_data_json)
        actions = [] if pending == "reply_without_feeling" else [{"type": "set_feel", "feeling": "calm"}]
        release = lambda: route.fulfill(status=200, json={"reply": "Calm.", "actions": actions})
        if pending == "readiness":
            release()
        else:
            held.append(release)

    page.route("**/api/config", config)
    page.unroute("**/api/chat")
    page.route("**/api/chat", answer)
    url = "**/api/config" if pending == "readiness" else "**/api/chat"
    with page.expect_request(url):
        feel(page, "calm")
    expect(page.locator("#feelgo")).to_be_disabled()
    wait_held(page, held)
    open_tune(page, tmp_path, bpm=115, instrument="guitar")
    expect(page.locator("#bpm")).to_have_value("115")
    # The new song's Make it feel does not wait for the old song's answer.
    expect(page.locator("#feelgo")).to_be_enabled()
    before = saved(page, tmp_path)
    held[0]()

    expect(page.locator("#feelgo")).to_be_enabled()
    assert len(sent) == (0 if pending == "readiness" else 1)
    assert saved(page, tmp_path) == before
    expect(page.locator("#feelreport")).to_be_hidden()


def test_a_new_song_can_be_made_to_feel_while_the_old_songs_answer_is_still_out(studio, tmp_path):
    page = studio
    open_tune(page, tmp_path)
    show_part(page, "song")
    held, sent = [], []

    def config(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "ai_ready": True})

    def answer(route):
        sent.append(route.request.post_data_json)
        feeling = "calm" if len(sent) == 1 else "joyful"
        held.append(lambda: route.fulfill(status=200, json={
            "reply": feeling, "actions": [{"type": "set_feel", "feeling": feeling}],
        }))

    page.route("**/api/config", config)
    page.unroute("**/api/chat")
    page.route("**/api/chat", answer)
    with page.expect_request("**/api/chat"):
        feel(page, "calm")
    wait_held(page, held)
    open_tune(page, tmp_path, bpm=115, instrument="guitar")
    show_part(page, "song")
    expect(page.locator("#feelgo")).to_be_enabled()
    with page.expect_request("**/api/chat"):
        feel(page, "full of light")
    for _ in range(200):
        if len(held) == 2:
            break
        page.wait_for_timeout(50)
    assert len(held) == 2 and sent[1]["project"]["bpm"] == 115
    before = saved(page, tmp_path)
    # The old song's answer changes nothing and does not free the control the new song's request holds.
    held[0]()
    page.wait_for_timeout(300)
    expect(page.locator("#feelgo")).to_be_disabled()
    assert saved(page, tmp_path) == before
    held[1]()

    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "joyful")
    expect(page.locator("#feelgo")).to_be_enabled()
    assert saved(page, tmp_path)["bpm"] == 115


@pytest.mark.parametrize("direction", ["undo", "redo"])
def test_pending_feeling_is_discarded_when_history_restores_another_song(studio, tmp_path, direction):
    page = studio
    open_tune(page, tmp_path, harmony=[{"m": 48, "t": 0, "d": 1}], mix={"voice": {"room": 0.1}})
    open_tune(page, tmp_path, bpm=115, instrument="guitar", harmony=[{"m": 55, "t": 0, "d": 1}],
              mix={"voice": {"room": 0.5}})
    if direction == "redo":
        page.click("#undo")
    show_part(page, "song")
    held = []

    def config(route):
        response = route.fetch()
        route.fulfill(response=response, json={**response.json(), "ai_ready": True})

    def answer(route):
        held.append(lambda: route.fulfill(status=200, json={
            "reply": "Calm.", "actions": [{"type": "set_feel", "feeling": "calm"}],
        }))

    page.route("**/api/config", config)
    page.route("**/api/chat", answer)
    with page.expect_request("**/api/chat") as pending:
        feel(page, "calm")
    started_bpm = 115 if direction == "undo" else 100
    assert pending.value.post_data_json["project"]["bpm"] == started_bpm
    expect(page.locator("#feelgo")).to_be_disabled()
    page.click("#" + direction)
    expect(page.locator("#bpm")).to_have_value("100" if direction == "undo" else "115")
    expect(page.locator("#instrument")).to_have_value("piano" if direction == "undo" else "guitar")
    expect(page.locator("#feelgo")).to_be_enabled()
    history = page.locator("#undo, #redo")
    buttons_before = history.evaluate_all("els => els.map(e => [e.disabled, e.title])")
    if direction == "undo":
        expect(page.locator("#redo")).to_be_enabled()
    before = saved(page, tmp_path)
    held[0]()

    expect(page.locator("#feelgo")).to_be_enabled()
    assert saved(page, tmp_path) == before
    assert history.evaluate_all("els => els.map(e => [e.disabled, e.title])") == buttons_before


@pytest.mark.parametrize("pending", ["readiness", "reply", "reply_without_feeling", "failure"])
def test_a_feeling_chosen_while_the_ai_answers_is_the_one_kept(studio, tmp_path, pending):
    page = studio
    open_tune(page, tmp_path)
    show_part(page, "song")
    held = []

    def config(route):
        response = route.fetch()
        data = {**response.json(), "ai_ready": True}
        if pending == "readiness":
            held.append(lambda: route.fulfill(response=response, json=data))
        else:
            route.fulfill(response=response, json=data)

    def answer(route):
        if pending == "failure":
            # A reply that cannot be read fails the request; a 500 would also log a console error of the browser's own.
            held.append(lambda: route.fulfill(status=200, content_type="application/json", body="not a reply"))
            return
        actions = [] if pending == "reply_without_feeling" else [{"type": "set_feel", "feeling": "calm"}]
        release = lambda: route.fulfill(status=200, json={"reply": "Calm.", "actions": actions})
        if pending == "readiness":
            release()
        else:
            held.append(release)

    page.route("**/api/config", config)
    page.unroute("**/api/chat")
    page.route("**/api/chat", answer)
    with page.expect_request("**/api/config" if pending == "readiness" else "**/api/chat"):
        feel(page, "calm")
    expect(page.locator("#feelgo")).to_be_disabled()
    wait_held(page, held)
    # The person presses Sad themselves before the answer is back: that is the feeling the song keeps.
    page.click('#feelchips button[data-mood="sad"]')
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "sad")
    before, shown = saved(page, tmp_path), report(page)
    history = page.locator("#undo, #redo")
    buttons = history.evaluate_all("els => els.map(e => [e.disabled, e.title])")
    held[0]()

    expect(page.locator("#feelgo")).to_be_enabled()
    assert saved(page, tmp_path) == before
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "sad")
    assert report(page) == shown
    assert history.evaluate_all("els => els.map(e => [e.disabled, e.title])") == buttons


def test_undo_and_redo_restore_the_feeling_sent_with_chat(studio, tmp_path):
    import tandem_backend as server
    page = studio
    open_tune(page, tmp_path)
    show_part(page, "song")
    sent = connect_ai(page, server, lambda req: json.dumps({
        "reply": req.message,
        "actions": [{"type": "set_feel", "feeling": "joyful", "room": 0.6}]
        if req.message.startswith("Make the song feel like this:") else [],
    }))
    feel(page, "joyful")
    expect(page.locator("#feelinfo")).to_have_attribute("data-mood", "joyful")
    page.click('#feelchips button[data-mood="sad"]')

    for button, prompt, context in [
        ("#undo", "less busy", {"feeling": "joyful", "room": 0.6}),
        ("#redo", "more room", {"feeling": "sad"}),
    ]:
        page.click(button)
        page.fill("#prompt", prompt)
        page.click("#chatform button[type=submit]")
        expect(page.locator("#chat .bubble").last).to_have_text(prompt)
        assert sent[-1][0].feel.model_dump(exclude_none=True) == context


def test_a_feeling_after_a_new_speed_in_one_reply_gets_a_beat_as_long_as_the_song(studio, tmp_path):
    import tandem_backend as server
    page = studio
    tune = [{"m": 60 + i % 5, "t": round(i * 0.6, 3), "d": 0.6} for i in range(50)]
    open_tune(page, tmp_path, notes=tune)
    show_part(page, "song")
    assert page.input_value("#groovebars") == "song"
    connect_ai(page, server, json.dumps({"reply": "Twice as fast and joyful.", "actions": [
        {"type": "set_tempo", "bpm": 200}, {"type": "set_feel", "feeling": "joyful"}]}))

    page.fill("#prompt", "make it twice as fast and joyful")
    page.click("#chatform button[type=submit]")
    expect(page.locator("#chat .bubble", has_text="What Tandem did:")).to_have_count(1)
    after = saved(page, tmp_path)
    assert after["bpm"] == 200 and after["notes"] == tune
    # The song is 30 s: counted in the old speed's bars the beat would stop after 15.6 s.
    assert after["drums"] and 28.8 <= max(h["t"] for h in after["drums"]) < 31.2, after["drums"][-1]


def test_a_feeling_after_a_new_speed_in_one_reply_replaces_a_starter_beat_and_keeps_an_edited_one(studio, tmp_path):
    """A new speed leaves the hits where they are, so the starter beat no longer reads as one at the new speed:
    it is still Tandem's to replace, and a beat with a hit of the person's is still theirs."""
    import tandem_backend as server
    page = studio
    tune = [{"m": 60 + i % 5, "t": round(i * 0.6, 3), "d": 0.6} for i in range(50)]
    reply = json.dumps({"reply": "Twice as fast and joyful.", "actions": [
        {"type": "set_tempo", "bpm": 200}, {"type": "set_feel", "feeling": "joyful"}]})

    def ask():
        page.fill("#prompt", "make it twice as fast and joyful")
        page.click("#chatform button[type=submit]")

    open_tune(page, tmp_path, notes=tune)
    show_part(page, "drums")
    page.select_option("#groove", "halftime")
    page.click("#addgroove")
    starter = saved(page, tmp_path)["drums"]
    assert len(starter) > 100
    show_part(page, "song")
    connect_ai(page, server, reply)
    ask()
    expect(page.locator("#chat .bubble", has_text="What Tandem did:")).to_have_count(1)
    expect(page.locator("#chat .bubble", has_text="What Tandem did:")).to_contain_text("A straight beat")
    after = saved(page, tmp_path)
    assert after["bpm"] == 200 and after["drums"] != starter
    gaps = sorted({round(b["t"] - a["t"], 3) for a, b in zip(after["drums"], after["drums"][1:])})
    assert gaps[-1] <= 0.15 and 28.8 <= after["drums"][-1]["t"] < 31.2, (gaps, after["drums"][-1])

    # The same reply over the starter beat with one hit added by hand: the beat stays.
    page.click("#undo")
    assert saved(page, tmp_path)["drums"] == starter
    show_part(page, "drums")
    page.click("#addhit")
    edited = saved(page, tmp_path)["drums"]
    assert len(edited) == len(starter) + 1
    show_part(page, "song")
    ask()
    expect(page.locator("#chat .bubble", has_text="Your own beat stays as it is")).to_have_count(1)
    kept = saved(page, tmp_path)
    assert kept["bpm"] == 200 and kept["drums"] == edited
