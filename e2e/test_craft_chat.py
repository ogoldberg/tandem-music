"""CRAFT.5: a chat message carries the craft readings the studio shows (the hook, the lift, the words sung against
their stress, how soon the hook arrives), checked against the server's ChatRequest and prompt in a real Chromium.
Only the model's text is canned: e2e runs without provider credentials."""
import json

from playwright.sync_api import expect

from conftest import show_part
from test_actions import ask


def test_the_chat_request_carries_the_craft_readings_the_studio_shows(studio, tmp_path):
    import tandem_backend as server
    page = studio
    # CRAFT.1's song: a phrase, the same phrase 3 semitones up, and the phrase again; at 120 bpm a bar is 2 s.
    phrases = [(0, [60, 62, 69, 65]), (3, [63, 65, 72, 68]), (6, [60, 62, 69, 65])]
    notes = [{"m": pitch, "t": start + offset, "d": duration}
             for start, pitches in phrases
             for pitch, offset, duration in zip(pitches, [0, 0.25, 0.5, 1.25], [0.2, 0.2, 0.7, 0.25])]
    project = tmp_path / "craft.tandem.json"
    project.write_text(json.dumps({
        "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano", "melody_locked": True,
        "notes": notes, "drums": [],
        # "a" on the downbeat and the stressed "way" an eighth later, as long as each other.
        "lyrics": "a-way",
        "sections": [{"name": "Verse", "from": 0, "to": 3}, {"name": "Chorus", "from": 3, "to": 8}],
    }))
    page.set_input_files("#projectfile", project)
    expect(page.locator("#status")).to_have_text("Project opened")
    show_part(page, "melody")
    expect(page.locator("#lyricsinfo")).to_contain_text("1 syllable may be sung against its stress.")
    expect(page.locator("#arrivalinfo")).to_have_attribute("data-hook-at", "0")

    req, prompt = ask(page, server, json.dumps({"reply": "Your hook opens the song in bar 1.", "actions": []}), "Where is my hook?")
    craft = req.craft
    assert craft is not None and craft.origin == 0
    assert [(r.from_, r.to, r.section) for r in craft.hook.returns] == [(0, 1.5, "Verse"), (3, 4.5, "Chorus"), (6, 7.5, "Chorus")]
    assert craft.hook.heard == 3 and craft.hook.returns[1].variations == ["It starts 3 semitones higher."]
    assert [(w.t, w.syllable, w.word, w.kind) for w in craft.words] == [(0.25, "way", "away", "stress-weak-beat")]
    assert craft.arrival.hook_at == 0 and craft.arrival.gaps == []
    assert len(craft.lift.sections) == 2 and craft.lift.sections[0].startswith("Verse")

    # The prompt names the bars.
    assert "Hook: the melody phrase that comes back most, heard 3 times: bar 1 (0.00 to 1.50 s, Verse); " \
           "bars 2-3 (3.00 to 4.50 s, Chorus): It starts 3 semitones higher; bar 4 (6.00 to 7.50 s, Chorus).\n" in prompt
    assert "The hook is heard from the start.\n" in prompt
    assert '\nWords: "way" in "away" at bar 1 beat 1 (0.25 s) may be sung against its stress: ' in prompt
    assert server.CRAFT_NOTE in prompt
    expect(page.locator("#chat .bubble").last).to_have_text("Your hook opens the song in bar 1.")
