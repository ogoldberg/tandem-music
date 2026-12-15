# Tandem — Product vision

Last reviewed: 2026-11-16. Status: living specification.

## Vision
Tandem is a conversational musical collaborator. Hum a melody, sing imperfectly, beatbox a rhythm, or describe an idea; Tandem helps turn it into editable, playable music. Unlike one-shot prompt-to-song generation, **the person's original musical idea stays central**.

## Who it is for
Someone with a song idea who does not know the advanced tools and has little time (operator, 2026-11-13). The guided flow (UI.1; since UX.5 Sing / Your song / Share, Your song a hub with one view per kind of change) comes before new features; every advanced control stays reachable but is not in the way.

A second way in (operator idea, 2026-11-15; scope confirmed 2026-11-16 on the recommendation the operator accepted): composing with the sound off, at night, on a train, or for someone who hears little or nothing. It sits beside singing, never replaces it: views that show what the notes and chords are (SILENT.1, SILENT.2) come first and are useful with the sound on too; anything aimed at Deaf and hard-of-hearing musicians beyond them waits until they have been asked (ROADMAP SILENT.5).

A third way in (operator, 2026-11-16): practising your own song. Tandem measures pitch and timing against the melody (SING.1's pitch guide, VOX.1's scorer), so it can show which notes of a phrase you sang sharp, flat, early or late, and how that changes over takes (ROADMAP PRACTICE). After each pass, Practise suggests one note or timing habit to work on and a way to try it, such as looping a bar or singing it slower. It coaches pitch and timing only: breath, posture, strain and tone quality are not judged, because a microphone cannot measure them reliably and a wrong verdict could harm a voice. Practice on your own song comes first; generated exercises (scales, intervals) wait until practice has been tried.

## What Tandem assumes
Tandem reads and writes Western music in twelve equal semitones to the octave and in 4/4 time (`bars.js` declares no other metre). Pitch and metre are limited separately. Pitch: on the device (Basic Pitch) Transcribe estimates the take's tuning offset and its drift, then writes the notes as the nearest semitones after them; the server fallback rounds each analysis frame to the nearest semitone from A440 with no offset or drift; either way a melody in another tuning or with microtones is written in semitones and its notes can differ from what was sung. Metre: Transcribe keeps each note at the time it was sung, but the bar grid (`bars.js`), quantize, the starter beats, sections and the song's shape count in bars of four beats, and Export MusicXML also snaps notes to sixteenths in 4/4 (`notation.js`), so a song in another metre is barred, quantized and notated as if it were in 4/4. The studio does not warn about either yet. Caro Repetto's talk at the 2026 AI and Music symposium was the prompt for saying so (ROADMAP 9h).

## Principles
- Human idea first. Never silently overwrite a recording or the intended melody.
- Conversational **and** visual control: music should be approachable without DAW expertise.
- Structured, portable notes and rhythms, not only opaque rendered audio.
- Reversible edits, A/B comparisons, versioning and clear descriptions of changes.
- Capture on the phone, develop in the studio: the web app installed on the phone catches ideas the moment they come (ADR-013), and the Mac app (ADR-012) or a desktop browser is where they are developed; affordable, with no accounts.
- Models selected separately by capability; no provider lock-in. The operator's keys never reach the browser. In the Mac app a user's own key is kept in the macOS Keychain and used by the local backend, and goes only to the provider they chose (AI.4); a key held in the browser is only the later optional web-app path.
- Local-first (ADR-011): processing on the device where practical, the user's work stored on their device or in storage they bring, and no accounts. Model costs are paid with the user's own keys; the hosted AI path is optional.

## Primary experiences
1. **Hum → transcribe → arrange.** The user records humming, corrects detected notes/timing, chooses instruments, asks the assistant for accompaniment, auditions changes, and exports.
2. **Beatbox → drums.** Detect onset timing and drum categories, expose confidence and editable events, turn rough mouth percussion into a usable groove.
3. **Sing → tune.** Preserve the original recording, detect notes/pitch contour, optionally select targets, apply natural or stylized correction, compare, and export.
4. **Conversation → musical edits.** “Keep my melody, make the rhythm more playful, add harmony.” Produce an explicit edit plan, respect melody lock, audition and undo it.
5. **Generate professional sounds from the user's own material (planned, ADR-012).** Sampled instruments; in the Mac app, a backing band generated from the user's hummed melody, a voice separated from background music, and a voice turned into an instrument. Each result is an extra part the user can remove, never a replacement for their idea.
6. **Capture an idea on the go (planned, ADR-013).** Open Tandem from the phone's home screen, tap once and sing; the take is kept on the phone with no network or account, and later shared as a file to the studio to be developed.
7. **Say how it should feel (MOOD.1, MOOD.2).** "Bittersweet, like the end of summer", or "a rainy Sunday with nobody home": with an AI model connected it chooses the feeling closest to the person's words, shapes it for them and says why, and a follow-up in the chat ("darker") shapes it again; without a model Tandem reads the feeling from a word list on the device. Either way the studio, not the model, shapes the chords, the sounds and the beat around their tune to suit it, says what it did, and one Undo puts it back. The tune, its speed and a beat the person made are never changed.

## User interface requirements
- Record/import; transcription and processing progress/errors.
- Visual notes/timeline; eventually a true draggable pitch-contour editor.
- Beginning scope: two tracks (melody and drums), future multitrack and vocal stems.
- Original/processed playback; explicit correction-strength and instrument controls.
- Music-aware text conversation, eventually spoken conversation.
- Save/open/export portable projects and WAV/MIDI files.
- Hand work on to other music tools through standard files (planned, ROADMAP EXP): separate audio stems and multi-track MIDI for any DAW, MusicXML for notation apps, DAWproject for DAWs that import it, and Web MIDI for keyboards and synths where the browser supports it. Tandem stays a place to start ideas; finishing happens in the user's own tools.

## What currently exists
Browser recording/import, a phone capture page that keeps song ideas on the device and opens them in the studio, or shares one as a single `.tandem.zip` file (the project plus its recording as WAV) that the studio opens with its audio (MOB.1, MOB.3; not yet tried on a real phone), Basic Pitch on-device transcription and server fallback, heuristic beatbox analysis, elementary two-track synthesis, simple note/drum event editing, a playhead with play from a clicked time and a looped section (PLAY.1), a play-through and WAV of how the song grew from the take to the finished mix with each stage captioned (EVO.1), MIDI/WAV export, local JSON projects, undo/redo across all edits, a feeling said in words that shapes the chords, sounds and beat around the tune (MOOD.1; not yet judged by ear), text AI edit-plan endpoint (requires configured model), basic EQ/dynamics vocal polish, and experimental WORLD pitch correction with +/- semitone vocal note targets.

## What is NOT finished
Phone capture (planned, ADR-013), the Mac app and local AI audio models (planned, ADR-012), bring-your-own AI keys (planned, ADR-011/ADR-012), provider-integrated music generation, robust beatbox classification, studio-grade vocal correction, accurate continuous pitch-contour editor, real-time spoken assistant, high-quality (sampled) instrument sounds, saving projects as files in a synced folder (planned in the Mac app; there will be no Tandem accounts or cloud project storage for now), full Android/Mac end-to-end testing.

## Acceptance criteria
A feature is “working” only after an end-to-end test, not just a successful deployment. For the key journey: record → transcribe → correct → arrange → audition → undo → export, test real microphones, silence, pitch bends, clipping, browser reloads and provider failures. See TESTING.md and ROADMAP.md.
