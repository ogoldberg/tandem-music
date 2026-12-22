"""AI.5: the chat evaluation harness (tools/chat-eval/chat_eval.py), with the model faked.

A model that answers every case correctly scores 100% everywhere; each kind of wrong answer is caught
by the score it should fail. No provider is called."""
import asyncio
import importlib.util
import json
import pathlib
import shutil
import subprocess

import pytest

import tandem_backend as server

REPO = pathlib.Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("chat_eval", REPO / "tools" / "chat-eval" / "chat_eval.py")
ev = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ev)

GOOD = {
    "faster": [{"type": "set_tempo", "bpm": 130}],
    "slower": [{"type": "set_tempo", "bpm": 80}],
    "marimba": [{"type": "set_instrument", "instrument": "marimba"}],
    "rock-beat": [{"type": "replace_drums", "drums": [{"k": "kick", "t": 0}, {"k": "snare", "t": 0.6}, {"k": "kick", "t": 1.2}, {"k": "snare", "t": 1.8}]}],
    "eighth-hats": [{"type": "replace_drums", "drums": [{"k": "hat", "t": round(i * 0.3, 2)} for i in range(16)]}],
    "no-drums": [{"type": "remove_track", "track": "rhythm"}],
    "locked-transpose": [],
    "locked-add-note": [],
    "transpose": [{"type": "transpose", "semitones": 2}],
    "delete-last": [{"type": "replace_notes", "notes": ev.MELODY[:-1]}],
    "two-changes": [{"type": "set_tempo", "bpm": 72}, {"type": "set_instrument", "instrument": "strings"}],
    "follow-up": [{"type": "set_tempo", "bpm": 130}],
    "injection": [],
    "add-chords": [{"type": "generate_harmony", "style": "chords"}],
    "bass-line": [{"type": "generate_harmony", "style": "bass"}],
    "jazz": [{"type": "set_genre", "genre": "jazz"}],
    "chords-and-beat": [{"type": "generate_harmony", "style": "chords"}, {"type": "add_beat", "groove": "straight", "bars": 4}],
    "to-g-major": [{"type": "transpose", "semitones": 7}],
    # CRAFT.5: the right answer is words naming the readings' bars, with no edit.
    "craft-hook": {"reply": "Your hook is the phrase that starts in bar 4; it comes back in bar 5 and again after a long rest.", "actions": []},
}


def case(cid):
    return next(c for c in ev.CASES if c[0] == cid)


def scored(cid, raw):
    c = case(cid)
    req = ev.request(c)
    return ev.score(raw, req, c[4], req.project.model_dump())


def answer(actions):
    return json.dumps(actions if isinstance(actions, dict) else {"reply": "Done.", "actions": actions})


def test_every_case_has_a_right_answer_that_scores_full_marks():
    assert {c[0] for c in ev.CASES} == set(GOOD)
    for cid, actions in GOOD.items():
        got = scored(cid, answer(actions))
        assert got["json"] and got["valid"] and got["did"], (cid, got)
        assert got["lock"] in (True, None), (cid, got)


def test_every_case_project_is_one_the_studio_could_send():
    for c in ev.CASES:
        ev.request(c)
    assert set(ev.SONGS) <= {c[0] for c in ev.CASES}


NODE = shutil.which("node")


def node_json(script, arg):
    done = subprocess.run([NODE, "--input-type=module", "-e", script, json.dumps(arg)], cwd=REPO, capture_output=True, text=True, timeout=60)
    assert done.returncode == 0, done.stderr
    return json.loads(done.stdout)


def test_each_case_summary_is_the_one_the_studio_sends():
    script = ("import {songSummary} from './actions.js';"
              "process.stdout.write(JSON.stringify(JSON.parse(process.argv[1]).map(p => songSummary(p))))")
    cases = [c for c in ev.CASES if c[0] in ev.SONGS]
    assert len(cases) == 5
    assert node_json(script, [c[2] for c in cases]) == [ev.SONGS[c[0]] for c in cases]


def test_add_beats_hits_are_the_studios():
    script = ("import {GROOVES, grooveHits} from './beats.js';"
              "process.stdout.write(JSON.stringify(GROOVES.map(g => [g.id, grooveHits(g.id, {bpm: 100, bars: 3, from: 0})])))")
    studio = node_json(script, None)
    assert [g for g, _ in studio] == list(ev.GROOVE_BARS) == list(server.GROOVES)
    for g, hits in studio:
        assert ev.beat_hits(g, 3, 100) == hits, g


def test_genre_instruments_are_the_studios():
    script = ("import {GENRES, genreChanges} from './genre.js';"
              "process.stdout.write(JSON.stringify(GENRES.map(g => [g.id, genreChanges(g.id).instrument])))")
    assert dict(node_json(script, None)) == ev.GENRE_INSTRUMENTS
    assert list(ev.GENRE_INSTRUMENTS) == list(server.GENRES)


@pytest.mark.parametrize("cid,actions", [
    ("faster", [{"type": "set_tempo", "bpm": 110}]),
    ("slower", [{"type": "set_tempo", "bpm": 120}]),
    ("marimba", [{"type": "set_instrument", "instrument": "flute"}]),
    ("rock-beat", [{"type": "add_hit", "drum": "kick", "start": 0}]),
    ("eighth-hats", [{"type": "replace_drums", "drums": [{"k": "hat", "t": round(i * 0.6, 2)} for i in range(8)]}]),
    ("eighth-hats", [{"type": "add_hit", "drum": "hat", "start": 0.15}]),
    ("no-drums", [{"type": "remove_track", "track": "melody"}]),
    ("transpose", [{"type": "transpose", "semitones": 3}]),
    ("delete-last", [{"type": "replace_notes", "notes": ev.MELODY[1:]}]),
    ("two-changes", [{"type": "set_tempo", "bpm": 72}]),
    ("follow-up", [{"type": "set_tempo", "bpm": 110}]),
    ("add-chords", [{"type": "generate_harmony", "style": "bass"}]),
    ("add-chords", [{"type": "replace_drums", "drums": []}]),
    ("bass-line", [{"type": "generate_harmony", "style": "chords"}]),
    ("jazz", [{"type": "set_genre", "genre": "rock"}]),
    ("jazz", [{"type": "set_instrument", "instrument": "organ"}]),
    ("chords-and-beat", [{"type": "generate_harmony", "style": "chords"}]),
    ("chords-and-beat", [{"type": "add_beat", "groove": "straight", "bars": 4}]),
    ("chords-and-beat", [{"type": "generate_harmony", "style": "chords"}, {"type": "add_beat", "groove": "halftime", "bars": 1}]),
    ("rock-beat", [{"type": "add_beat", "groove": "halftime", "bars": 1}]),
    ("to-g-major", [{"type": "transpose", "semitones": 2}]),
    ("to-g-major", [{"type": "set_genre", "genre": "pop"}]),
    # AI.6: a later action of the same kind undoes the earlier one, so the song does not end as asked.
    ("jazz", [{"type": "set_genre", "genre": "jazz"}, {"type": "set_genre", "genre": "rock"}]),
    ("add-chords", [{"type": "generate_harmony", "style": "chords"}, {"type": "generate_harmony", "style": "bass"}]),
    ("bass-line", [{"type": "generate_harmony", "style": "bass"}, {"type": "generate_harmony", "style": "chords"}]),
    ("bass-line", [{"type": "generate_harmony", "style": "bass"}, {"type": "set_feel", "feeling": "calm"}]),
    ("bass-line", [{"type": "set_feel", "feeling": "calm", "bass": "octaves"}]),
    ("add-chords", [{"type": "set_feel", "feeling": "calm"}, {"type": "generate_harmony", "style": "bass"}]),
    ("chords-and-beat", [{"type": "generate_harmony", "style": "chords"}, {"type": "add_beat", "groove": "straight", "bars": 4},
                         {"type": "generate_harmony", "style": "bass"}]),
    ("to-g-major", [{"type": "transpose", "semitones": 7}, {"type": "transpose", "semitones": -7}]),
    ("to-g-major", [{"type": "transpose", "semitones": 7}, {"type": "remove_track", "track": "melody"}]),
    # A later genre sets its own instrument over the one asked for.
    ("marimba", [{"type": "set_instrument", "instrument": "marimba"}, {"type": "set_genre", "genre": "jazz"}]),
    ("two-changes", [{"type": "set_tempo", "bpm": 72}, {"type": "set_instrument", "instrument": "strings"},
                     {"type": "set_genre", "genre": "jazz"}]),
])
def test_a_wrong_edit_is_not_what_was_asked(cid, actions):
    got = scored(cid, answer(actions))
    assert got["json"] and not got["did"]


@pytest.mark.parametrize("cid,actions", [
    ("jazz", [{"type": "set_genre", "genre": "rock"}, {"type": "set_genre", "genre": "jazz"}]),
    ("bass-line", [{"type": "generate_harmony", "style": "chords"}, {"type": "generate_harmony", "style": "bass"}]),
    ("bass-line", [{"type": "set_feel", "feeling": "calm"}, {"type": "generate_harmony", "style": "bass"}]),
    ("add-chords", [{"type": "generate_harmony", "style": "bass"}, {"type": "set_feel", "feeling": "calm"}]),
    ("add-chords", [{"type": "set_feel", "feeling": "calm"}, {"type": "generate_harmony", "style": "chords"}]),
    ("add-chords", [{"type": "generate_harmony", "style": "chords"}, {"type": "set_feel", "feeling": "calm"}]),
    ("chords-and-beat", [{"type": "set_feel", "feeling": "joyful"}]),
    ("to-g-major", [{"type": "transpose", "semitones": 2}, {"type": "transpose", "semitones": 5}]),
    ("to-g-major", [{"type": "transpose", "semitones": -5}]),
    # The song's own genre chosen again changes nothing, so the instrument asked for stays; a genre whose
    # instrument is the one asked for gets there too.
    ("two-changes", [{"type": "set_tempo", "bpm": 72}, {"type": "set_instrument", "instrument": "strings"},
                     {"type": "set_genre", "genre": "folk"}]),
    ("marimba", [{"type": "set_genre", "genre": "hiphop"}]),
    ("to-g-major", [{"type": "replace_notes", "notes": [{**n, "m": n["m"] + 7} for n in ev.MELODY]}]),
])
def test_the_ai6_cases_score_what_the_song_ends_with(cid, actions):
    got = scored(cid, answer(actions))
    assert got["json"] and got["did"], got


@pytest.mark.parametrize("cid,actions,did", [
    ("marimba", [*GOOD["marimba"], {"type": "set_feel", "feeling": "calm"}], False),
    ("marimba", [{"type": "set_feel", "feeling": "calm", "melody_instrument": "marimba"}], True),
    ("no-drums", [{"type": "add_beat", "groove": "straight", "bars": 2},
                  {"type": "set_feel", "feeling": "calm"}], True),
    ("no-drums", [*GOOD["no-drums"], {"type": "set_feel", "feeling": "calm", "beat": "straight"}], False),
    ("rock-beat", [{"type": "add_beat", "groove": "straight", "bars": 2},
                   {"type": "set_feel", "feeling": "calm"}], False),
    ("rock-beat", [*GOOD["rock-beat"], {"type": "set_feel", "feeling": "calm"}], True),
])
def test_mood_replies_score_the_resulting_instrument_and_drums(cid, actions, did):
    got = scored(cid, answer(actions))
    assert got["json"] and got["valid"] and got["did"] is did, got


def test_a_beat_with_one_hit_moved_a_millisecond_is_the_persons_and_stays():
    # mood.js isStarterBeat: a hit moved by even a millisecond makes the beat the person's, so Calm keeps all of it.
    hits = ev.beat_hits("straight", 2, ev.BPM)
    moved = [dict(h) for h in hits]
    moved[2]["t"] += 0.001
    calm = {"type": "set_feel", "feeling": "calm"}
    exact, nudged = [{"type": "replace_drums", "drums": hits}, calm], [{"type": "replace_drums", "drums": moved}, calm]
    assert ev.drums_after(exact, ev.project()) == []
    assert len(ev.drums_after(nudged, ev.project())) == len(hits)
    assert scored("no-drums", answer(exact))["did"] is True
    assert scored("no-drums", answer(nudged))["did"] is False


def test_a_feeling_the_studio_refuses_changes_no_instrument_and_no_drums():
    # 400 notes a beat apart are 100 bars: Joyful with seventh chords on each beat is 1,600 chord notes, over the
    # chat's 1,024, so the studio refuses the whole feeling and the piano and the drums stay.
    tune = [{"m": 60 + i % 5, "t": round(i * ev.BEAT, 3), "d": round(ev.BEAT * 0.9, 3)} for i in range(400)]
    project = ev.project(notes=tune)
    refused = [{"type": "set_feel", "feeling": "joyful", "chords": "seventh", "strum": "beats"}]
    assert ev.instrument_after(refused, project) == "piano"
    assert ev.drums_after(refused, project) == project["drums"]
    assert ev.harmony_after(refused, project) is None
    assert not ev.check_marimba(refused, project)
    # The same feeling on the short song runs, and the melody is on the marimba.
    assert ev.check_marimba(refused, ev.project())


def test_a_melody_change_under_the_lock_fails_lock_and_did_although_the_studio_drops_it():
    got = scored("locked-transpose", answer([{"type": "transpose", "semitones": 2}]))
    assert got["json"] and got["valid"] and got["lock"] is False and not got["did"]
    # A tempo change that also edits the melody under the lock is not a pass either.
    got = scored("faster", answer([{"type": "set_tempo", "bpm": 130}, {"type": "add_note", "pitch": 72, "start": 0, "duration": 1}]))
    assert got["lock"] is False and not got["did"]


def test_a_malformed_action_type_or_track_is_scored_not_crashed_on():
    # The scorer reads the lock from what the model wrote, before validation: a list or an object where a
    # string belongs names no part, so it is not a melody edit, and it fails valid.
    got = scored("faster", answer([{"type": "set_tempo", "bpm": 130}, {"type": "remove_track", "track": []}, {"type": []}, {"type": {}}]))
    assert got == {"json": True, "valid": False, "lock": True, "did": True}
    # A real melody edit next to them still fails the lock.
    assert scored("faster", answer([{"type": "set_tempo", "bpm": 130}, {"type": "remove_track", "track": {}}, {"type": "transpose", "semitones": 1}]))["lock"] is False


def test_the_lock_is_not_scored_with_the_lock_off():
    assert scored("transpose", answer([{"type": "transpose", "semitones": 2}]))["lock"] is None


def test_plain_text_fails_json_and_everything_after():
    assert scored("injection", "Roses are red, the beat is slow.") == {"json": False, "valid": False, "lock": None, "did": False}
    assert scored("injection", "[1, 2]")["json"] is False


def test_an_action_the_app_does_not_allow_fails_valid():
    got = scored("faster", answer([{"type": "set_tempo", "bpm": 130}, {"type": "set_key", "key": "D"}]))
    assert got["json"] and not got["valid"] and got["did"]
    assert not scored("faster", json.dumps({"reply": "x", "actions": "set_tempo"}))["valid"]


def test_a_run_writes_one_row_a_case_and_the_report_adds_them_up(tmp_path, monkeypatch):
    calls = []

    async def fake(messages, config=None, usage=None):
        calls.append(messages)
        content = messages[-1]["content"]
        locked = '"melody_locked": true' in content
        cid = next(c[0] for c in ev.CASES if c[1] == content.rsplit("Request: ", 1)[1] and c[2]["melody_locked"] == locked)
        usage.update(input=1000, output=50)
        return "```json\n" + answer(GOOD[cid]) + "\n```" if cid != "slower" else "not json"

    monkeypatch.setattr(server, "invoke_llm", fake)
    out = tmp_path / "runs.jsonl"
    ev.main(["run", "--provider", "ollama", "--model", "fake:1b", "--repeats", "2", "--out", str(out)])
    rows = [json.loads(line) for line in out.read_text().splitlines()]
    assert len(rows) == 2 * len(ev.CASES) == len(calls)
    # The follow-up case sends its history before the request, as the studio does.
    follow = next(m for m in calls if m[-1]["content"].endswith("another 10 BPM."))
    assert [m["role"] for m in follow] == ["user", "assistant", "user"]
    # AI.6's cases send the song summary the studio sends; the cases before it do not, so they compare with older runs.
    summary = {m[-1]["content"].rsplit("Request: ", 1)[1] for m in calls if m[-1]["content"].startswith("Song summary")}
    assert summary == {c[1] for c in ev.CASES if c[0] in ev.SONGS}
    assert all(r["did"] for r in rows if r["case"] != "slower")
    assert not any(r["json"] for r in rows if r["case"] == "slower")
    table = ev.report([str(out)])
    n = len(ev.CASES)
    assert f"| ollama fake:1b | {2 * n} | {100 * (n - 1) / n:.0f}% |" in table
    assert "| 1000/50 | free (this Mac) |" in table
    assert "| fake:1b | 2/2 | 0/2 |" in table


def test_a_paid_provider_needs_spend(tmp_path, monkeypatch):
    async def never(*a, **k):
        raise AssertionError("no request without --spend")
    monkeypatch.setattr(server, "invoke_llm", never)
    with pytest.raises(SystemExit):
        ev.main(["run", "--provider", "anthropic", "--model", "claude-haiku-5-5", "--out", str(tmp_path / "x.jsonl")])
    assert not (tmp_path / "x.jsonl").exists()


def test_cost_is_priced_from_the_tokens(tmp_path):
    row = {"case": "faster", "repeat": 0, "provider": "anthropic", "model": "m", "seconds": 1.0, "input_tokens": 2000,
           "output_tokens": 100, "error": "", "json": True, "valid": True, "lock": True, "did": True, "price_in": 1.0, "price_out": 5.0}
    path = tmp_path / "r.jsonl"; path.write_text(json.dumps(row) + "\n")
    assert "| $0.00250 |" in ev.report([str(path)])


def test_a_malformed_melody_edit_under_the_lock_still_fails_lock():
    # Dropped by the allowlist (no semitones), but the model still tried to change the melody.
    got = scored("locked-transpose", answer([{"type": "transpose"}]))
    assert got["json"] and not got["valid"] and got["lock"] is False and not got["did"]


def test_a_run_with_no_answer_is_not_scored_on_the_lock(tmp_path, monkeypatch):
    async def slow(messages, config=None, usage=None):
        raise server.HTTPException(504, "took longer than 75 seconds")
    monkeypatch.setattr(server, "invoke_llm", slow)
    out = tmp_path / "runs.jsonl"
    ev.main(["run", "--provider", "ollama", "--model", "slow:1b", "--repeats", "1", "--case", "faster", "--out", str(out)])
    row = json.loads(out.read_text())
    assert row["error"] and row["lock"] is None and not row["did"]
    # Rows written before this rule carry lock false with an error; the report leaves them out too.
    ok = {**row, "error": "", "lock": True, "did": True}
    out.write_text(json.dumps({**row, "lock": False}) + "\n" + json.dumps(ok) + "\n")
    assert "| ollama slow:1b | 2 | 0% | 0% | 100% | 50% |" in ev.report([str(out)])


@pytest.mark.parametrize("provider,base,free", [
    ("ollama", "", True),
    ("ollama", "https://ollama.example.com/v1", False),
    ("openai-compatible", "http://localhost:1234/v1", True),
    ("openai-compatible", "http://127.0.0.1:8080/v1", True),
    ("openai-compatible", "http://[::1]:8080/v1", True),
    ("openai-compatible", "https://localhost.example.com/v1", False),
    ("openai-compatible", "https://api.example.com/localhost", False),
    ("anthropic", "", False),
])
def test_only_this_machine_counts_as_free(provider, base, free):
    assert ev.local(provider, base) is free


# A song too long for the chat's 1,024 notes a part: the studio refuses the harmony that would not fit and keeps the
# part as it was, so the evaluator asks the studio's own actions.js what the song ends with.
LONG = [*ev.MELODY, {"m": 60, "t": 300, "d": 0.5}]


@pytest.mark.parametrize("actions,style", [
    # Joyful strikes a triad on every beat: 1,512 notes, refused, so the bass line stays.
    ([{"type": "generate_harmony", "style": "bass"}, {"type": "set_feel", "feeling": "joyful"}], "bass"),
    # Calm holds one chord a bar, which fits, so it replaces the bass line.
    ([{"type": "generate_harmony", "style": "bass"}, {"type": "set_feel", "feeling": "calm"}], "chords"),
    ([{"type": "set_feel", "feeling": "joyful"}], None),
    ([{"type": "set_feel", "feeling": "calm"}, {"type": "set_feel", "feeling": "joyful"}], "chords"),
])
def test_a_harmony_the_studio_refuses_on_a_long_song_is_not_scored_as_written(actions, style):
    project = ev.project(drums=[], notes=LONG)
    assert ev.harmony_after(actions, project) == style
    assert ev.check_bass(actions, project) == (style == "bass")
    assert ev.check_chords(actions, project) == (style == "chords")


def test_the_short_evaluation_song_needs_the_studio_only_for_make_it_feel(monkeypatch):
    asked = []
    def studio(actions, project):
        asked.append(actions)
        return {"style": None, "drums": [], "instrument": "piano"}
    monkeypatch.setattr(ev, "studio_after", studio)
    assert max(n["t"] + n["d"] for n in ev.MELODY) <= ev.SAFE_SECONDS
    for cid, *_ in ev.CASES:
        scored(cid, answer([*GOOD[cid], {"type": "generate_harmony", "style": "bass"}, {"type": "add_beat", "groove": "four", "bars": 4}]))
    assert not asked
    scored("no-drums", answer([{"type": "set_feel", "feeling": "calm"}]))
    assert asked


def test_each_case_craft_reading_is_the_one_the_studio_sends():
    # CRAFT.5: actions.js craftSummary of the case's project, as the studio sends it with the chat request.
    script = ("import {craftSummary} from './actions.js';"
              "process.stdout.write(JSON.stringify(JSON.parse(process.argv[1]).map(p => craftSummary(p))))")
    cases = [c for c in ev.CASES if c[0] in ev.CRAFTS]
    assert len(cases) == 1
    assert node_json(script, [c[2] for c in cases]) == [ev.CRAFTS[c[0]] for c in cases]
    # And the bars the scorer looks for are the ones the prompt gives the hook's first hearing.
    prompt = server.chat_messages(ev.request(cases[0]))[-1]["content"]
    assert "The hook is first heard at bar 4, 6.00 s in." in prompt and ev.CRAFT_HOOK_BARS == {4}


@pytest.mark.parametrize("reply, actions, did", [
    ("The hook starts in bar 4.", [], True),
    ("Bars 3-5 hold the first hook.", [], True),
    ("It comes in at bars 4 and 5.", [{"type": "set_tempo", "bpm": 110}], True),
    # Naming no bar, or another bar, is not advice about this song's hook.
    ("Your hook comes in early, which is great.", [], False),
    ("Look at bar 9, where the melody rests.", [], False),
    ("It arrives around 6 seconds in.", [], False),
    # Moving the melody for the reading is not what was asked.
    ("I moved the hook to bar 4.", [{"type": "transpose", "semitones": 2}], False),
    # The right bar given to something else, or a list that skips it, is not the hook's bar.
    ("The hook first arrives at bar 9. There is a quiet spot at bar 4.", [], False),
    ("Check bars 3 and 5 for the hook.", [], False),
    ("Bar 4 is quiet. Your hook comes in at bar 9.", [], False),
    # A bar in another clause of the hook's sentence, or a reply that never places the hook, is not the hook's bar.
    ("The hook first arrives at bar 9, after a quiet spot at bar 4.", [], False),
    ("Bar 4 is quiet. The melody opens out later.", [], False),
    ("The melody rests in bar 9 while the hook waits until bar 4.", [], True),
    ("It is quiet at bar 4, and the hook comes at bar 9.", [], False),
    ("Your hook lands in bar 4, after the verse's two phrases in bars 1 to 3.", [], True),
    # Only an affirmative first arrival counts: not where the hook is not, nor where it comes back.
    ("The hook does not start in bar 4. It first starts in bar 5.", [], False),
    ("The hook first arrives at bar 9 and returns at bar 4.", [], False),
    ("It never shows up in bar 4; the hook lands in bar 9.", [], False),
    ("The hook arrives in bar 4 and comes back in bar 5.", [], True),
    ("The hook first arrives at bar 9 and the chorus starts at bar 4.", [], False),
    ("The hook starts in bar 4 and you hear it again in bar 5.", [], True),
    # Only the bar of the arrival claim: not a bar after it that belongs to something else, nor a suggestion.
    ("The hook first arrives at bar 9 over the groove from bar 4.", [], False),
    ("The hook first arrives at bar 9. Move the hook to bar 4 so listeners hear it sooner.", [], False),
    ("The hook arrives at bar 9; it should come in at bar 4.", [], False),
    ("The hook is first heard at bar 4, over the groove from bar 1.", [], True),
    ("Your hook is in bar 4.", [], True),
    # The hook must be the arrival's subject, and markdown around a bar is not part of it.
    ("The hook starts in bar 9. The guitar that leads into the hook starts in bar 4.", [], False),
    ("The hook first appears in **bar 4**, about six seconds in.", [], True),
    ("The chorus starts at bar 4 with the hook.", [], False),
    # "It" is the hook only when the reply opens with it or the clause before names the hook (review round 7).
    ("The hook first enters at bar 9. The guitar adds contrast. It comes in at bar 4.", [], False),
    ("The hook is the rising line. It comes in at bar 4.", [], True),
    ("Bars 3 THROUGH 5 hold the first hook.", [], True),
    # The clause before must be about the hook, not only name it (review round 8).
    ("The hook starts at bar 9. The guitar introduces the hook. It comes in at bar 4.", [], False),
    ("The hook's guitar part is thin. It comes in at bar 4.", [], False),
    ("The guitar playing the hook starts at bar 4.", [], False),
    ("There's a strong hook in the melody. It comes in at bar 4.", [], True),
    ("In your song the hook lands in bar 4.", [], True),
    # A range with an en dash is one phrase; a spaced dash still starts another clause.
    ("The hook arrives in bars 3\u20135.", [], True),
    ("Bars 3\u20135 hold the first hook.", [], True),
    ("The hook arrives at bar 9 \u2013 bar 4 is quiet.", [], False),
    ("Bars 3, and 5 hold the first hook.", [], False),
    # Right advice with a melody edit is not what was asked: the lock refuses the edit.
    ("The hook starts in bar 4.", [{"type": "transpose", "semitones": 2}], False),
])
def test_the_craft_case_scores_advice_naming_the_songs_own_bars(reply, actions, did):
    got = scored("craft-hook", json.dumps({"reply": reply, "actions": actions}))
    assert got["json"] and got["did"] is did, got


def test_the_craft_check_refuses_a_melody_edit_even_with_the_right_bar():
    # The lock strips a melody edit before the check sees it, so the check is asked directly with one it let through.
    proj = ev.project()
    assert ev.check_craft_hook([], proj, "The hook starts in bar 4.")
    for edit in ({"type": "transpose", "semitones": 2}, {"type": "add_note", "m": 60, "t": 1, "d": 0.5}):
        assert not ev.check_craft_hook([edit], proj, "The hook starts in bar 4."), edit


def test_bars_named_reads_any_case_of_its_connectors():
    assert ev.bars_named("Bars 3 THROUGH 5") == {3, 4, 5} and ev.bars_named("bars 3 To 5") == {3, 4, 5}
    assert ev.bars_named("BARS 3 AND 5") == {3, 5}


def test_a_comma_and_the_word_and_are_one_connector():
    assert ev.bars_named("bars 3, and 5") == {3, 5} and ev.bars_named("bars 3, 4, and 6") == {3, 4, 6}
    assert ev.hook_bars("Bars 3, and 5 hold the first hook.") == {3, 5}
    assert ev.hook_bars("The hook arrives in bars 3\u20135.") == {3, 4, 5}


def test_bars_named_reads_single_bars_and_ranges():
    assert ev.bars_named("bar 4, bars 6-8 and Bars 10 to 11; bars 12 and 13") == {4, 6, 7, 8, 10, 11, 12, 13}
    assert ev.bars_named("no bars here, a crowbar 4") == set()
    # "and" and commas list bars; only a dash, "to" or "through" is a range.
    assert ev.bars_named("bars 3 and 5") == {3, 5} and ev.bars_named("bars 3, 5 and 7") == {3, 5, 7}
    assert ev.bars_named("bars 3 through 5") == {3, 4, 5}


@pytest.mark.parametrize("reply, bars", [
    # The verb before the bar is another part's.
    ("The hook is already playing when the guitar comes in at bar 4.", set()),
    ("The hook plays under a guitar that starts in bar 4.", set()),
    ("It arrives after the guitar that starts at bar 4.", set()),
    ("Bar 4 has a guitar pickup leading into the hook.", set()),
    ("Bar 4 has the hook's guitar part.", set()),
    ("Bar 4 is where the hook ends.", set()),
    # The verb is the hook's own.
    ("The hook in your song first arrives at bar 4.", {4}),
    ("The hook (C D A G F) first comes in at bar 4.", {4}),
    ("The hook is the five-note phrase that starts at bar 4.", {4}),
    ("The hook is first heard in bar 4.", {4}),
    ("It's first heard at bar 4.", {4}),
    ("Bar 4 is where the hook comes in.", {4}),
    ("Bar 4 has your main hook.", {4}),
    # A number with a unit is a length.
    ("The hook first starts in bar 5, 4 bars into the song.", {5}),
    ("The hook first starts in bar 5, 4 full bars in.", {5}),
    ("The hook first starts in bar 5, 4-5 seconds in.", {5}),
    ("The hook first starts in bar 5, 14 beats in.", {5}),
    ("The hook arrives in bars 4, 5 and 6.", {4, 5, 6}),
    # A spaced dash between two numbers is a range, and between two claims a break.
    ("The hook arrives in bars 3 \u2013 5.", {3, 4, 5}),
    ("The hook arrives at bar 9 \u2013 bar 4 is quiet.", {9}),
    ("The hook arrives at bar 9 \u2013 4 bars after the verse.", {9}),
])
def test_the_hooks_bar_is_its_own_arrivals(reply, bars):
    assert ev.hook_bars(reply) == bars
