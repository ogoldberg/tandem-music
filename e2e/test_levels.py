"""DYN.1: how loud each note is, in a real Chromium. A song whose notes and hits carry levels plays its soft notes
softer in the stems (so in Play and Export WAV, which render the same way), and Export MIDI gives them softer
velocities; a sung take's notes are read in with the levels they were sung at."""
import io
import json
import wave

import mido
import numpy as np
from playwright.sync_api import expect

from test_sections import stem_files, level_at
from test_studio import download, draft

# At 120 bpm: the same C4 loud at 0 s and at half its level at 1 s, and the same E4 at full level at 2 s, so the
# melody's levels are heard on one pitch; a kick loud at 0 s and at a quarter at 1 s, and a hat at 0.5 s at 0.4.
SONG = {
    "format": "tandem-project", "version": 1, "bpm": 120, "instrument": "piano", "melody_locked": True,
    "notes": [{"m": 60, "t": 0, "d": 0.5}, {"m": 60, "t": 1, "d": 0.5, "v": 0.5}, {"m": 64, "t": 2, "d": 0.5}],
    "drums": [{"k": "kick", "t": 0}, {"k": "hat", "t": 0.5, "v": 0.4}, {"k": "kick", "t": 1, "v": 0.25}],
}


def open_song(page, tmp_path):
    path = tmp_path / "levels.json"
    path.write_text(json.dumps(SONG))
    page.set_input_files("#projectfile", str(path))
    expect(page.locator("#status")).to_have_text("Project opened")


def velocities(data):
    out = []
    for track in mido.MidiFile(file=io.BytesIO(data)).tracks:
        for msg in track:
            if msg.type == "note_on" and msg.velocity > 0:
                out.append((msg.channel, msg.note, msg.velocity))
    return sorted(out)


def peak_after(x, t, rate=44100, seconds=0.3):
    return float(np.max(np.abs(x[int(t * rate):int((t + seconds) * rate)])))


def test_soft_notes_and_hits_are_softer_in_the_stems_and_the_midi_file(studio, tmp_path):
    page = studio
    open_song(page, tmp_path)
    # The levels are kept with the song.
    saved = draft(page)
    assert [n.get("v") for n in saved["notes"]] == [None, 0.5, None]
    assert [h.get("v") for h in saved["drums"]] == [None, 0.4, 0.25]

    # Play schedules the soft notes with their levels (a page error or console error fails the test).
    page.click("#play")
    page.wait_for_function("!!document.getElementById('timeline').dataset.t")
    page.click("#stop")

    midi = velocities(download(page, "#exportmidi", tmp_path).read_bytes())
    assert midi == sorted([(0, 60, 90), (0, 60, 45), (0, 64, 90), (9, 36, 90), (9, 42, 36), (9, 36, 23)])

    stems = stem_files(page)
    melody, drums = stems["melody.wav"], stems["drums.wav"]
    loud, soft = peak_after(melody, 0), peak_after(melody, 1)
    assert abs(soft / loud - 0.5) < 0.03, (loud, soft)
    kick, ghost = peak_after(drums, 0, seconds=0.2), peak_after(drums, 1, seconds=0.2)
    assert abs(ghost / kick - 0.25) < 0.03, (kick, ghost)


def two_tones(path, rate=22050):
    """A sung-like take: A4 for a second at 0.6, a gap, then A4 again for a second at 0.3."""
    t = np.arange(int(rate * 1.0)) / rate
    tone = np.sin(2 * np.pi * 440 * t) * np.minimum(1, np.minimum(t, 1 - t) / 0.02)
    x = np.concatenate([np.zeros(int(rate * 0.2)), 0.6 * tone, np.zeros(int(rate * 0.4)), 0.3 * tone, np.zeros(int(rate * 0.3))])
    pcm = np.round(x * 32767).astype("<i2")
    with wave.open(str(path), "wb") as w:
        w.setnchannels(1); w.setsampwidth(2); w.setframerate(rate); w.writeframes(pcm.tobytes())


def test_a_sung_take_is_transcribed_with_the_level_each_note_was_sung_at(studio, tmp_path):
    page = studio
    take = tmp_path / "two-tones.wav"
    two_tones(take)
    page.set_input_files("#audiofile", str(take))
    expect(page.locator("#analyze")).to_be_enabled()
    page.select_option("#mode", "melody")
    page.select_option("#transcriber", "heuristic")
    page.click("#analyze")
    expect(page.locator("#status")).to_have_text("Transcription complete", timeout=30000)
    notes = draft(page)["notes"]
    first = [n for n in notes if n["t"] < 1.2]
    second = [n for n in notes if n["t"] >= 1.2]
    assert first and second, notes
    assert all(n["m"] == 69 for n in notes), notes
    # The loudest note plays at 1; the one sung at half the loudness keeps 0.5.
    assert max(n.get("v", 1) for n in first) == 1
    assert all(abs(n.get("v", 1) - 0.5) <= 0.02 for n in second), notes
