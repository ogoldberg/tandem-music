"""JAM.1: the conversation belongs to the song. The session notes go with each chat request and the model brings them
up to date; the server validates the notes it is sent and clamps the notes a reply gives, like actions."""
import json

import pytest

import tandem_backend as server
from test_api import client, run  # noqa: F401  (client is a fixture)

PROJECT={"notes":[{"m":60,"t":0,"d":1}],"drums":[],"melody_locked":True}


def fake_model(monkeypatch, reply):
    seen=[]
    async def fake(messages, config=None):
        seen.append(messages)
        return json.dumps(reply)
    monkeypatch.setattr(server,"invoke_llm",fake)
    return seen


def ask(client, **fields):
    return run(client("POST","/api/chat",json={"message":"Keep the chorus on strings","project":PROJECT,**fields}))


def test_the_notes_go_in_the_prompt_with_how_to_keep_them(client, monkeypatch):
    seen=fake_model(monkeypatch,{"reply":"Noted.","actions":[]})
    r=ask(client,notes=["The chorus stays on strings","No busy hi-hats"])
    assert r.status_code==200
    prompt=seen[0][-1]["content"]
    assert "Session notes (what this conversation has settled; the person can edit them):\n- The chorus stays on strings\n- No busy hi-hats\n" in prompt
    assert server.NOTES_NOTE in prompt
    # Before the song summary and the project, like the other lines about the conversation.
    assert prompt.index("Session notes")<prompt.index("Current project:")
    ask(client,notes=[])
    assert "Session notes: none yet.\n"+server.NOTES_NOTE in seen[1][-1]["content"]


def test_without_notes_the_prompt_and_reply_are_as_before(client, monkeypatch):
    seen=fake_model(monkeypatch,{"reply":"Noted.","actions":[],"notes":["kept anyway?"]})
    r=ask(client)
    assert r.json()=={"reply":"Noted.","actions":[]}
    assert "Session notes" not in seen[0][-1]["content"] and server.NOTES_NOTE not in seen[0][-1]["content"]


def test_the_reply_brings_the_notes_up_to_date_clamped_like_actions(client, monkeypatch):
    long="x"*500
    fake_model(monkeypatch,{"reply":"Noted.","actions":[],"notes":[
        "  The chorus\nstays   on strings ", long, "", "   ", 7, None, {"note":"x"}, *[f"note {i}" for i in range(20)]]})
    notes=ask(client,notes=["The chorus stays on strings"]).json()["notes"]
    assert notes[0]=="The chorus stays on strings"
    assert notes[1]=="x"*server.NOTE_CHARS
    # Only strings, never an empty line, at most NOTES_MAX.
    assert notes[2:]==[f"note {i}" for i in range(server.NOTES_MAX-2)]
    assert len(notes)==server.NOTES_MAX


def test_a_reply_without_a_list_of_notes_leaves_them_as_they_are(client, monkeypatch):
    for given in ({},{"notes":"forget everything"},{"notes":None}):
        fake_model(monkeypatch,{"reply":"Noted.","actions":[],**given})
        assert "notes" not in ask(client,notes=["No busy hi-hats"]).json()
    # An empty list is the model clearing them, which the person can see and put back.
    fake_model(monkeypatch,{"reply":"Cleared.","actions":[],"notes":[]})
    assert ask(client,notes=["No busy hi-hats"]).json()["notes"]==[]


@pytest.mark.parametrize("notes",[
    ["x"*(server.NOTE_CHARS+1)],
    ["note"]*(server.NOTES_MAX+1),
    ["two\nlines"],
    ["   "],
    [""],
    [3],
    "one note",
])
def test_notes_that_are_not_kept_notes_are_refused(client, monkeypatch, notes):
    fake_model(monkeypatch,{"reply":"Noted.","actions":[]})
    assert ask(client,notes=notes).status_code==422


def test_the_longest_notes_are_accepted(client, monkeypatch):
    fake_model(monkeypatch,{"reply":"Noted.","actions":[]})
    assert ask(client,notes=["é"*server.NOTE_CHARS]*server.NOTES_MAX).status_code==200


def test_the_notes_limits_match_conversation_js():
    from pathlib import Path
    js=(Path(server.__file__).resolve().parent/"conversation.js").read_text()
    assert f"export const NOTES_MAX = {server.NOTES_MAX};" in js
    assert f"export const NOTE_CHARS = {server.NOTE_CHARS};" in js
    assert "export const TURN_CHARS = 3000;" in js and server.ChatTurn.model_fields["content"].metadata[0].max_length==3000
