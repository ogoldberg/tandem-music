"""LYR.1: lyrics on the melody notes in a real Chromium: type the words, see each syllable under its note, undo,
edit the notes and see the words flow again, keep them across a reload and write them into Export MusicXML.

The example project is at 100 bpm: 8 melody notes 0.45 s apart (60 64 67 69 67 64 62 60).
"""
import json

from playwright.sync_api import expect

from conftest import show_part
from test_guided import guided_page, open_view
from test_studio import download, wait_until

WORDS = "Twin-kle twin-kle lit-tle _ star"


def roll_words(page):
    """The syllable shown on each melody note, in the roll's order (the example's notes are in time order)."""
    return page.eval_on_selector_all("#melodyroll .note", "els => els.map(b => b.querySelector('.lyric')?.textContent ?? null)")


def type_words(page, text):
    page.fill("#lyrics", text)
    # Leaving the box keeps the words as one edit.
    page.locator("#lyrics").blur()


def test_words_are_typed_onto_the_melody_shown_in_the_roll_undone_and_flow_after_a_note_edit(studio):
    page = studio
    page.click("#demo")
    assert roll_words(page) == [None] * 8
    expect(page.locator("#lyricsinfo")).to_have_text("")

    # While typing, the roll already shows the words, before anything is kept.
    page.fill("#lyrics", "Twin-kle")
    assert roll_words(page) == ["Twin-", "kle"] + [None] * 6
    expect(page.locator("#lyricsinfo")).to_have_text("2 syllables on the notes; 6 notes have no word.")
    type_words(page, WORDS)
    # One syllable a note; "_" holds "tle" over the seventh note, which shows a line, no word.
    assert roll_words(page) == ["Twin-", "kle", "twin-", "kle", "lit-", "tle", "", "star"]
    expect(page.locator("#lyricsinfo")).to_have_text("7 syllables on the notes.")
    expect(page.locator('#melodyroll .note[data-i="7"]')).to_have_attribute("title", "MIDI 60 at 3.15s, sung star")
    expect(page.locator('#melodyroll .note[data-i="6"]')).to_have_attribute("data-lyric", "_")
    expect(page.locator("#undo")).to_have_attribute("title", "Undo: Words")

    page.click("#undo")
    expect(page.locator("#lyrics")).to_have_value("")
    assert roll_words(page) == [None] * 8
    page.click("#redo")
    expect(page.locator("#lyrics")).to_have_value(WORDS)
    assert roll_words(page)[0] == "Twin-"

    # Delete the first note: the words do not stay on the deleted note's neighbours, they flow onto the notes in order.
    page.click('#melodyroll .note[data-i="0"]')
    page.click("#melodydelete")
    expect(page.locator("#notecount")).to_have_text("7 notes")
    assert roll_words(page) == ["Twin-", "kle", "twin-", "kle", "lit-", "tle", ""]
    # CRAFT.3: a note later, "Twin", "twin" and "lit" each fall on a weaker beat than the syllable after them.
    expect(page.locator("#lyricsinfo")).to_have_text(
        "6 syllables on the notes; 1 more has no note yet. 3 syllables may be sung against their stress.")
    page.click("#undo")
    expect(page.locator("#notecount")).to_have_text("8 notes")
    assert roll_words(page)[-1] == "star"

    # The words are part of the draft: a reload brings them back on the notes.
    wait_until(page, f"""async () => {{ const db = await new Promise(r => {{ const q = indexedDB.open('tandem'); q.onsuccess = () => r(q.result) }});
        const d = await new Promise(r => {{ const q = db.transaction('kv').objectStore('kv').get('draft'); q.onsuccess = () => r(q.result) }});
        db.close(); return !!(d && d.notes.length === 8 && d.lyrics === {WORDS!r}) }}""", "the draft keeps the words")
    page.reload()
    page.wait_for_function("document.getElementById('notecount').textContent === '8 notes'")
    expect(page.locator("#lyrics")).to_have_value(WORDS)
    assert roll_words(page) == ["Twin-", "kle", "twin-", "kle", "lit-", "tle", "", "star"]


def test_a_syllable_sung_against_its_stress_is_marked_and_goes_when_the_words_or_notes_change(studio):
    # CRAFT.3: at 100 bpm the example's notes are 0.45 s apart, three sixteenths: the first on the downbeat, the
    # second on a sixteenth, the third on an off-beat eighth, the fourth on a sixteenth, all as long.
    page = studio
    page.click("#demo")
    mark = page.locator("#melodyroll .note .lyric.misstress")
    expect(mark).to_have_count(0)

    # "a-way": the unstressed "a" takes the downbeat and the stressed "way" a sixteenth.
    type_words(page, "a-way")
    expect(mark).to_have_count(1)
    expect(mark).to_have_text("way")
    # The mark is seen: a wavy underline under the syllable.
    line = mark.evaluate("e => { const s = getComputedStyle(e); return [s.textDecorationLine, s.textDecorationStyle]; }")
    assert line == ["underline", "wavy"], line
    note = page.locator('#melodyroll .note[data-i="1"]')
    expect(note).to_have_attribute("data-stress", "stress-weak-beat")
    expect(note).to_have_attribute("title", 'MIDI 64 at 0.45s, sung way, "away" is stressed on "way", but "a" falls on a stronger beat.')
    expect(page.locator("#lyricsinfo")).to_have_text(
        "2 syllables on the notes; 6 notes have no word. 1 syllable may be sung against its stress.")

    # One more word first: "way" now falls on the off-beat eighth, later than "a" on the sixteenth, so it goes.
    type_words(page, "go a-way")
    expect(mark).to_have_count(0)
    expect(page.locator("#melodyroll .note[data-stress]")).to_have_count(0)
    expect(page.locator("#lyricsinfo")).to_have_text("3 syllables on the notes; 5 notes have no word.")

    # Delete the first note: the words flow onto the next notes and "way" is on a sixteenth again.
    page.click('#melodyroll .note[data-i="0"]')
    page.click("#melodydelete")
    expect(page.locator("#notecount")).to_have_text("7 notes")
    expect(mark).to_have_count(1)
    expect(mark).to_have_text("way")
    expect(page.locator('#melodyroll .note[data-i="2"]')).to_have_attribute("data-stress", "stress-weak-beat")
    page.click("#undo")
    expect(page.locator("#notecount")).to_have_text("8 notes")
    expect(mark).to_have_count(0)


def stress_said(page):
    """How many syllables #lyricsinfo says may be sung against their stress (0 when it says none)."""
    import re
    found = re.search(r"(\d+) syllables? may be sung against", page.locator("#lyricsinfo").text_content())
    return int(found.group(1)) if found else 0


def test_the_stress_count_follows_the_melody_shown_with_a_drawn_line(studio):
    # CRAFT.3: while Draw line previews notes, the roll marks the stress on the preview, so the count under the
    # words box reads the same melody: during the preview, after Cancel and after Keep.
    page = studio
    page.click("#demo")
    show_part(page, "harmony")
    page.select_option("#harmonykey", "0:major")
    show_part(page, "melody")
    type_words(page, "a-way")
    mark = page.locator("#melodyroll .note .lyric.misstress")
    expect(mark).to_have_count(1)
    assert stress_said(page) == 1

    page.click("#melodyline")
    roll = page.locator("#melodyroll")
    roll.scroll_into_view_if_needed()
    c = page.locator('#melodyroll .note[data-i="0"]').bounding_box()
    c2 = page.locator('#melodyroll .note[data-i="1"]').bounding_box()
    per_second = (c2["x"] - c["x"]) / 0.45
    y = c["y"] + c["height"] / 2
    # One C held from 0.3 s to 1.5 s, in place of the notes at 0.45, 0.9 and 1.35 s: "way" is on it, held long.
    page.mouse.move(c["x"] + 0.3 * per_second, y)
    page.mouse.down()
    page.mouse.move(c["x"] + 1.5 * per_second, y, steps=40)
    page.mouse.up()
    expect(page.locator("#linebar")).to_be_visible()
    drawn = json.loads(page.locator("#lineinfo").get_attribute("data-notes"))
    assert drawn == [{"m": 60, "t": 0.3, "d": 1.2}]
    expect(mark).to_have_count(0)
    assert stress_said(page) == 0
    expect(page.locator("#lyricsinfo")).to_have_text("2 syllables on the notes; 4 notes have no word.")

    # Cancel: the melody as it was, and its count.
    page.click("#linecancel")
    expect(mark).to_have_count(1)
    assert stress_said(page) == 1

    # The same line kept: the melody is the preview's, and so is the count.
    page.mouse.move(c["x"] + 0.3 * per_second, y)
    page.mouse.down()
    page.mouse.move(c["x"] + 1.5 * per_second, y, steps=40)
    page.mouse.up()
    expect(page.locator("#linebar")).to_be_visible()
    page.click("#linekeep")
    expect(page.locator("#notecount")).to_have_text("6 notes")
    expect(mark).to_have_count(0)
    assert stress_said(page) == 0


def test_the_stress_count_follows_a_note_being_dragged(studio):
    # CRAFT.3: while a note's end is dragged the roll marks the stress on the notes as they are dragged, so the
    # count under the words box reads the same notes before the drag ends, and after it.
    page = studio
    page.click("#demo")
    type_words(page, "a-way")
    mark = page.locator("#melodyroll .note .lyric.misstress")
    expect(mark).to_have_count(1)
    assert stress_said(page) == 1

    roll = page.locator("#melodyroll")
    roll.scroll_into_view_if_needed()
    c = page.locator('#melodyroll .note[data-i="0"]').bounding_box()
    c2 = page.locator('#melodyroll .note[data-i="1"]').bounding_box()
    per_second = (c2["x"] - c["x"]) / 0.45
    page.click('#melodyroll .note[data-i="0"]')
    end = roll.locator(".handle[data-edge=end]").bounding_box()
    hx, hy = end["x"] + end["width"] / 2, end["y"] + end["height"] / 2
    page.mouse.move(hx, hy)
    page.mouse.down()
    # The first note's end from 0.36 s to 0.15 s, held there: "a" is short, so "way" is no longer against it.
    page.mouse.move(hx - 0.21 * per_second, hy, steps=10)
    expect(mark).to_have_count(0)
    assert stress_said(page) == 0
    page.mouse.up()
    expect(mark).to_have_count(0)
    assert stress_said(page) == 0


def test_a_version_restores_its_words_and_one_without_words_clears_them(studio):
    page = studio
    page.click("#demo")
    page.fill("#versionname", "No words")
    page.click("#saveversion")
    expect(page.locator("#status")).to_have_text("Saved version: No words")
    type_words(page, WORDS)
    page.fill("#versionname", "With words")
    page.click("#saveversion")
    expect(page.locator("#status")).to_have_text("Saved version: With words")

    page.click("#versionlist .version:has-text('No words') >> text=Restore")
    expect(page.locator("#status")).to_contain_text("Restored version: No words")
    expect(page.locator("#lyrics")).to_have_value("")
    assert roll_words(page) == [None] * 8

    page.click("#versionlist .version:has-text('With words') >> text=Restore")
    expect(page.locator("#status")).to_contain_text("Restored version: With words")
    expect(page.locator("#lyrics")).to_have_value(WORDS)
    assert roll_words(page)[-1] == "star"


def test_export_musicxml_writes_the_words_under_the_melody(studio, tmp_path):
    import music21
    page = studio
    page.click("#demo")
    page.click("#genharmony")
    type_words(page, WORDS)
    score = music21.converter.parse(str(download(page, "#exportmusicxml", tmp_path)), format="musicxml").stripTies()
    melody, harmony = score.parts
    # SHEET.1: the chord symbols over the melody are not notes.
    sung = [n for n in melody.flatten().notes if not isinstance(n, music21.harmony.ChordSymbol)]
    read = [(n.lyrics[0].text, n.lyrics[0].syllabic) if n.lyrics and n.lyrics[0].text else None for n in sung]
    assert read == [("Twin", "begin"), ("kle", "end"), ("twin", "begin"), ("kle", "end"), ("lit", "begin"), ("tle", "end"), None, ("star", "single")]
    assert " ".join(music21.text.assembleLyrics(melody).split()) == "Twinkle twinkle little star"
    assert not any(n.lyrics for n in harmony.flatten().notes)


def test_the_words_box_is_in_the_guided_words_view(browser, server_url):
    with guided_page(browser, server_url) as page:
        open_view(page, "words")
        expect(page.locator("#slot-words #lyrics")).to_be_visible()
