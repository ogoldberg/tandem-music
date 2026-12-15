"""TRANS.3 feedback from the real, on-device Basic Pitch model."""
import base64
import re
import wave
from statistics import median

import numpy as np
from playwright.sync_api import expect

from conftest import show_part
from test_studio import import_recording


def heard_wav(path, rate=48000, only_high=False, pitches=(60, 99, 64)):
    """Soft-edged hums, each in its own second."""
    pitch = np.repeat(pitches, rate)
    t = np.arange(pitch.size) / rate
    u = t % 1
    env = np.clip(np.minimum(u - 0.1, 0.85 - u) / 0.035, 0, 1)
    if only_high:
        env[pitch != 99] = 0
    phase = np.cumsum(2 * np.pi * 440 * 2 ** ((pitch - 69) / 12) / rate)
    samples = env * (0.32 * np.sin(phase) + 0.1 * np.sin(2 * phase))
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, rate, 0, "NONE", "not compressed"))
        w.writeframes((samples * 32767).astype("<i2").tobytes())
    return path


def test_transcription_feedback_plays_its_stretch_and_goes_after_an_edit(studio, tmp_path):
    page = studio
    wav = heard_wav(tmp_path / "heard.wav")
    import_recording(page, wav)
    page.select_option("#mode", "melody")
    page.select_option("#transcriber", "basic-pitch")
    page.click("#analyze")
    expect(page.locator("#status")).to_have_text("Transcription complete", timeout=60000)
    show_part(page, "melody")
    toggle = page.locator("#melodyheard")
    expect(toggle).to_have_attribute("aria-pressed", "true")
    line = page.locator("#melodyroll svg.heardline")
    expect(line).to_be_visible()
    note = page.locator("#melodyroll .note").first
    expect(page.locator("#melodyroll")).to_have_class(re.compile(r"\bheardon\b"))
    expect(note).to_have_css("opacity", "0.82")
    mark = page.locator('#melodyroll .heardmark[data-kind="unwritten"]').first
    words = "You held about D♯7 here; no note was written for it."
    expect(mark).to_have_attribute("title", words)
    expect(mark).to_have_accessible_name(words)
    start, end = (float(mark.get_attribute(f"data-{edge}")) for edge in ("from", "to"))
    assert 1.05 < start < 1.3 and 1.65 < end < 1.95
    toggle.click()
    expect(line).to_have_count(0)
    expect(page.locator("#melodyroll")).not_to_have_class(re.compile(r"\bheardon\b"))
    expect(note).to_have_css("opacity", "1")
    expect(page.locator("#heardinfo")).to_be_hidden()
    toggle.click()
    # A polished copy is now the best take; the preview must still play the take that was transcribed.
    show_part(page, "voice")
    page.click("#polish")
    expect(page.locator("#polished")).to_be_enabled(timeout=30_000)
    show_part(page, "melody")

    page.click("#showguide")
    expect(page.locator('#guide .gview[data-view="notes"]')).to_be_visible()
    expect(page.locator("#slot-roll #melodyheard")).to_be_visible()
    expect(page.locator("#slot-roll #heardinfo")).to_be_visible()

    page.evaluate("""() => {
      const timeline = document.querySelector('#timeline');
      window.heardTimes = [];
      window.heardVoice = 0;
      new MutationObserver(() => {
        if (!timeline.dataset.t) return;
        window.heardTimes.push(Number(timeline.dataset.t));
        window.heardVoice = JSON.parse(timeline.dataset.mix).voice;
        window.heardSources = JSON.parse(timeline.dataset.voice);
      }).observe(timeline, {attributes: true, attributeFilter: ['data-t']});
      window.heardBuffers = [];
      const start = AudioBufferSourceNode.prototype.start;
      AudioBufferSourceNode.prototype.start = function (...args) {
        if (this.buffer) window.heardBuffers.push({buffer: this.buffer, offset: args[1] ?? 0, duration: args[2] ?? null});
        return start.apply(this, args);
      };
    }""")
    page.locator("#heardinfo li").filter(has_text="You held about D♯7").locator(".heardplay").click()
    page.wait_for_function("!!document.querySelector('#timeline').dataset.t")
    page.wait_for_function("!document.querySelector('#timeline').dataset.t", timeout=5000)
    assert page.evaluate("window.heardVoice") > 0
    # The take itself is scheduled, from the mark's start and only for its length.
    sources = page.evaluate("window.heardSources")
    assert len(sources) == 1 and sources[0]["frames"] > 0, sources
    assert abs(sources[0]["from"] - start) < 0.002, sources
    assert abs(sources[0]["from"] + sources[0]["dur"] - end) < 0.002, sources
    # The buffer played is the transcribed take's own samples, not the polished copy's, and the source
    # that plays it starts at the mark's start in the take and lasts the mark's length.
    match = page.evaluate("""async (b64) => {
      const bytes = Uint8Array.from(atob(b64), c => c.charCodeAt(0)).buffer;
      let best = {worst: Infinity};
      for (const {buffer: buf, offset, duration} of window.heardBuffers) {
        if (Math.abs(buf.duration - 3) > 0.01) continue;
        const want = (await new OfflineAudioContext(1, 1, buf.sampleRate).decodeAudioData(bytes.slice(0))).getChannelData(0);
        const got = buf.getChannelData(0);
        let worst = 0;
        for (let i = 0; i < Math.min(got.length, want.length); i += 7) worst = Math.max(worst, Math.abs(got[i] - want[i]));
        if (worst < best.worst) best = {worst, offset, duration};
      }
      return best;
    }""", base64.b64encode(wav.read_bytes()).decode())
    assert match["worst"] < 1e-3, match
    assert abs(match["offset"] - start) < 0.002, match
    assert match["duration"] is not None and abs(match["duration"] - (end - start)) < 0.002, match
    times = page.evaluate("window.heardTimes")
    assert start - 0.02 <= times[0] <= start + 0.12
    assert end - 0.12 <= max(times) <= end + 0.02

    page.locator("#melodyroll .note").first.click()
    page.keyboard.press("Delete")
    expect(line).to_have_count(0)
    expect(page.locator("#melodyroll .heardmark")).to_have_count(0)
    expect(toggle).to_be_hidden()
    expect(page.locator("#heardinfo")).to_be_hidden()
    page.click("#gundo")
    expect(toggle).to_be_hidden()


def test_a_held_pitch_with_no_note_written_is_still_shown(studio, tmp_path):
    page = studio
    page.evaluate("document.getElementById('demo').click()")
    expect(page.locator("#melodyroll .note").first).to_be_attached()
    before = page.locator("#melodyroll .note").count()
    import_recording(page, heard_wav(tmp_path / "high.wav", only_high=True))
    page.select_option("#mode", "melody")
    page.select_option("#transcriber", "basic-pitch")
    page.click("#analyze")
    expect(page.locator("#status")).to_contain_text("No note was written from the take", timeout=60000)
    show_part(page, "melody")
    expect(page.locator("#melodyroll .note")).to_have_count(before)
    expect(page.locator("#melodyheard")).to_be_visible()
    expect(page.locator("#melodyheard")).to_have_attribute("aria-pressed", "true")
    mark = page.locator('#melodyroll .heardmark[data-kind="unwritten"]')
    expect(mark).to_have_count(1)
    expect(mark).to_have_attribute("title", "You held about D♯7 here; no note was written for it.")


def test_heard_line_gives_unwritten_high_pitches_distinct_rows(studio, tmp_path):
    page = studio
    import_recording(page, heard_wav(tmp_path / "high-pair.wav", pitches=(60, 99, 103, 64)))
    page.select_option("#mode", "melody")
    page.select_option("#transcriber", "basic-pitch")
    page.click("#analyze")
    expect(page.locator("#status")).to_have_text("Transcription complete", timeout=60000)
    show_part(page, "melody")
    roll = page.locator("#melodyroll")
    notes = roll.locator(".note")
    expect(notes).to_have_count(2)
    expect(notes.nth(0)).to_have_attribute("title", re.compile(r"^MIDI 60 at "))
    expect(notes.nth(1)).to_have_attribute("title", re.compile(r"^MIDI 64 at "))
    toggle = page.locator("#melodyheard")
    expect(toggle).to_have_attribute("aria-pressed", "true")
    path = roll.locator("svg.heardline path")
    toggle.click()
    expect(path).to_have_count(0)
    toggle.click()
    d = path.get_attribute("d")
    points = [(float(x), float(y)) for x, y in re.findall(r"[ML]([\d.]+),([\d.]+)", d)]
    marks = roll.locator('.heardmark[data-kind="unwritten"]')
    expect(marks).to_have_count(2)

    def held_row(pitch):
        mark = marks.and_(roll.get_by_role("img", name=f"You held about {pitch} here; no note was written for it."))
        left, width = mark.evaluate("el => [parseFloat(el.style.left), parseFloat(el.style.width)]")
        rows = [y for x, y in points if left + width * 0.25 < x < left + width * 0.75]
        assert rows and min(rows) > 2, rows
        return median(rows)

    assert held_row("D♯7") - held_row("G7") > 3
