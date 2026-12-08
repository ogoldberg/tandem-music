# Design: the band room — a long conversation in words and sounds

Status: proposal, 2026-12-07 (operator idea of the same day). Nothing here is built. ROADMAP section 9g holds the tasks.

## The idea
When musicians make a song together in a room, almost nothing is written down. They talk ("the bridge should lift"), they sing the line they mean ("it goes da, da-da, DUM"), they beatbox the groove, they play two bars on an instrument as an example, they point ("that bit after the second chorus"), they react to what they just heard ("less busy", "yes, that, but softer"), and they go back ("what we had before lunch was better"). It goes on for hours, and the song is what is left when it ends.

Tandem's chat today is a request box: one typed request, one reply, one edit. The operator wants the person to be able to have that long exchange with Tandem: in words, mouth sounds and played examples, over the whole life of a song.

## What the room has that the chat does not
| In the room | In Tandem today | The gap |
|---|---|---|
| The conversation lasts the whole session and everyone remembers it | The recent chat goes with each request; it is not kept with the song, and a reload starts it again | The conversation belongs to the song and survives; a long one stays small enough to send |
| "Like this", then a sung, beatboxed or played example | Text only (CHAT.2 plans a hummed line for a new part) | Any message can carry a sound: a hum, a beat, a played phrase |
| Pointing: "here", "the second time round", "that note" | The request does not say where the person is | Every message says where: the playhead, the looped stretch, the chosen block or notes |
| The other player answers by playing: "like this?" | A reply is applied at once; Undo takes it back | A reply is a proposal heard first: Keep it, or Not that |
| "Or like this?": two ways, side by side | One reply, one result | The reply can offer two or three ways to compare |
| Short reactions: "more", "less busy", "not that" | Each request stands alone | A reaction is about the last proposal, and what was kept or turned down is remembered |
| "Do you mean faster, or busier?" | The model must guess | Tandem can ask back, with choices to tap or hear |
| Hands on the instrument, talking | Typing | Talk and listen while the song goes round |

## Principles that stay
- **Human idea first.** Melody lock is unchanged. A sung example that is meant as the tune goes through the same lock as any melody edit: the person keeps it, never the model alone.
- **Takes stay on the device; a short example may go to the model, if the person agrees.** A hummed, beatboxed or played example is always turned into notes or hits here (Basic Pitch, `contour.js` `sungNotes`, `beatbox.js`), and speech into text here, so the studio has something exact to write. When the connected model accepts audio and the person has agreed, the example's own clip (a few seconds, never the take or the song's recordings) goes with it, so the model hears the character: punchy or lazy, a bass or a horn. With a text-only model, or without agreement, the model gets the words and the notes only. (Decision 1, decided 2026-12-07.)
- **The model asks, the studio does.** Every change is still an allowlisted action from `actions.json`, validated by `normalize_actions`, run by the studio's own tools (ADR-016, ADR-017).
- **Everything can be undone and compared.** A kept proposal is one edit.
- **The person's own key pays** (ADR-011). A long conversation costs more requests; Tandem says how much is sent and keeps it small.

## The pieces

### 1. The conversation belongs to the song (JAM.1)
The chat is kept with the song: on the device beside the draft (IndexedDB, under its own key, like `draft-audio`), with each version, and in the Tandem file and project folder (`conversation.json`). It is not in the project, so the project schema and `/api/chat`'s `ChatProject` do not change.

A long conversation cannot be sent whole. Each request carries the last few turns and the **session notes**: a short list the model keeps up to date in its reply (`notes`, at most 12 lines of 160 characters, validated and clamped by the server like actions). The notes hold what a band would remember: what was decided ("the chorus stays on strings"), what the person likes and dislikes ("no busy hi-hats"), and the words this song has given things ("the lift" is bars 9 to 12). The person can read and edit them ("What Tandem remembers"), which is also how a wrong memory is corrected.

### 2. A reply is a proposal you hear first (JAM.2)
A reply with actions is not applied to the song. It is applied to a copy, and the chat shows it as a proposal with **Hear it**, **Keep it** and **Not that**. Hear it plays the copy through the existing `playback({src})` path (UX.6's Before/After already plays a project that is not the song). Keep it is the one edit. Not that drops it. Either way the next request tells the model what happened ("kept", "turned down"), so "less busy" means less busy than the thing just heard.

This changes today's behaviour (apply, then Undo), so it needs an ADR. A setting keeps today's behaviour for people who prefer it.

### 3. Point at it (JAM.3)
Every request carries `where`: the playhead's bar, the looped stretch, the chosen block (Song shape), the selected notes, and the open guided view. The song summary already names sections and bars, so "here" and "this bit" have a meaning the model can use. Actions that take a place accept a bar range, so a change can be made to one stretch only.

### 4. Say it with a sound (JAM.4; extends CHAT.2)
A microphone button in the chat records an example, lined up with the song by the take path (REC.2, REC.3). It is read on the device by what it is: a pitched line becomes notes, a beatbox becomes hits. The request then carries `example`: the notes or hits in bars and beats, the key fit and the range. What the example is *for* is said in the words ("the bass should go like this", "this rhythm for the chords", "add a guitar line like this"), and new allowlisted actions place it: `use_example {as: drums | bass | chord_rhythm | line | melody}`. `line` needs CHAT.1 (a part of its own); `melody` is under melody lock.

A played example works the same way: an instrument through the microphone is read by Basic Pitch, and a MIDI keyboard (EXP.4) gives the notes directly.

### 5. Two ways (JAM.5)
The model may answer with up to three proposals instead of one ("a walking bass, or one that holds the root"). Each has its own Hear it; one is kept, or none.

### 6. Tandem asks back (JAM.6)
A reply may be a question with two to four choices instead of actions ("Faster, or busier?"). A choice is a tap, and it is sent as the next turn. A choice can carry a proposal, so the question can be answered by ear.

### 7. Talk and listen (JAM.7; extends CHAT.3, SPEECH.1)
Hold to talk: speech is turned into text on the device, and a hum inside the same recording is told apart from the words, so "the bass should go like, dum dum da-dum" is one message. Replies can be spoken (the browser's speech synthesis), and with the song looping the exchange is hands-free: talk, hear the proposal over the loop, say "keep it" or "not that".

### 8. Proving it works over a long session (JAM.8)
`tools/chat-eval` scores single requests today. Long conversations need scripted sessions: twenty to forty turns with examples, reactions and call-backs ("go back to the first bass line"), scored on the song at the end, on whether the notes held what was decided, and on request size staying under the cap throughout.

## Order
JAM.1 and JAM.2 first: they turn the request box into a conversation and need nothing but a connected model. JAM.3 next (small, and it makes every later piece better). JAM.4 is the heart of the idea and builds on CHAT.1/CHAT.2. JAM.5 and JAM.6 are reply shapes on top of JAM.2. JAM.7 waits for on-device speech (SPEECH.1). JAM.8 grows alongside each.

MOOD.2 (done: the chat action `set_feel`, and the feeling last made sent with each request on a `Feel:` line, ADR-019) is the first piece of this: a follow-up such as "darker" already shapes the last feeling. It fits in at JAM.2, where "make the bridge feel more hopeful" becomes a proposal to hear, and the `Feel:` line is a small case of JAM.1's session notes.

## What blocks it
No hosted model is configured (AI.1, AI.2b are the operator's), so today this can be tried only in the Mac app with the person's own key (AI.4) or against a local model. Everything can be built and tested with mocked replies, as AI.6 and AI.7 were, but whether a real model holds a long session together is only known once one is connected.

## Decisions for the operator
1. **Does audio ever go to the model?** Decided by the operator, 2026-12-07: yes, as an opt-in beside the notes. Musicians in a room speak in tone, not only in pitch and rhythm, and notes alone lose whether a hum was meant as a bass line or a horn stab. So: the device still reads every example into notes; the short example clip also goes to the model when the model accepts audio and the person has agreed (asked once, changeable in settings); otherwise notes only. What this needs: an audio part in `invoke_llm` for the providers that take one (Gemini and OpenAI-compatible audio input; Anthropic's API takes no audio as far as is known, to be checked when built), a capability flag in `/api/config`, a size cap that keeps the request under Vercel's 4.5 MB body limit (a clip of a few seconds, mono, compressed or 16 kHz), the privacy lines (`#whatsent`, docs/SECURITY.md) saying exactly what is sent and when, and an ADR, since it amends "recordings never leave the device" for these clips. Not decided: whether the model may also hear the current mix ("less busy" answered by ear); it is larger and costs more, so it waits for JAM.4's result.
2. **Proposals by default?** Recommended: yes (Hear it, then Keep it), with a setting for today's apply-then-Undo.
3. **Where the conversation lives.** Recommended: with the song on the device and in its files, never on a server (ADR-006, ADR-011).
4. **How much the notes may hold, and whether the person sees them.** Recommended: 12 short lines, always visible and editable.
5. **Task names.** JAM.1 to JAM.8 here; CHAT.1 to CHAT.3 stay as they are and JAM.4 and JAM.7 build on them.
