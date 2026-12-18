# Design: the band room — a long conversation in words and sounds

Status: proposal, 2026-12-07 (operator idea of the same day; Tandem playing clips and asking about them added 2026-12-10). Nothing here is built. ROADMAP section 9g holds the tasks.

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
| "Listen to this bit, what do you think?", then a sung or spoken answer, and back again | The model can only describe music in words | Tandem can play a clip into the chat and ask about it; the person answers in words or with a sound, and the clip and its answers are one thread |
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

### 9. Tandem plays it to you, and asks (JAM.9, JAM.10; operator, 2026-12-10)
"The user should be able to share bits of audio with the AI as if building together, but the AI should be able to do the same: 'What do you think about this hook?', and then it plays it. Then the user can give feedback either as text or as another audio clip, and they can go back and forth."

A reply can carry a clip: a stretch of the song as it is (`listen {from, to, parts}` in bars, nothing changed: "the hook, bars 5 to 6, melody only"), or an idea of the model's own that is not in the song (notes or hits it writes, the shape of a JAM.2 proposal). The clip is a bubble in the chat with Play, its bars named and its stretch lit on the Timeline. The model never makes sound itself: Tandem renders the clip on the device from the song or the notes, with the studio's own instruments (`renderParts`, `playback({src})`), and in the Mac app an idea can also be played by the band (GEN.2/MRT.1) when the person asks for that. A clip that is an idea has Keep it and Not that, like any proposal; a clip of the song as it is has nothing to keep.

The person answers the clip itself: Reply on the bubble opens the chat box tied to it, and the answer can be typed, spoken (JAM.7) or a sound (JAM.4: a hum, a beat, a played phrase, read into notes on the device). The request carries which clip is answered (JAM.3's `where` holds its bars), so "the second note should go up" means that clip's second note. The model can answer with another clip, and so on: the clip, the answers and the clips that follow are one thread, kept with the conversation (JAM.1), so going back to "the version before" means a clip in the thread.

**Is this what you mean?** (operator, 2026-12-10: "AI should also be able to take an idea from the user and say is this what you mean? And then the user can hear it and respond and they can build together symbiotically.") Before an idea goes into the song, Tandem plays back what it understood: a hummed line as the notes it read, on the instrument the person asked for and over the song at that place; "a sparse piano under the verse" as the notes the model wrote. It is a clip in the thread with "Is this what you mean?" and three answers: Yes (it becomes the proposal, Keep it as before), Not quite (answer in words or another sound; the next clip is the correction, so the idea is shaped by ear in turns), and Hear mine (plays the person's own example beside it, so the two can be compared). Nothing changes in the song until Keep it. This is the default for an idea given by sound; a typed request that only reshapes the song goes straight to a JAM.2 proposal.

Tandem may also start a thread itself (JAM.10), at a natural pause, never while recording or playing: after a take is kept, after a proposal is kept, or when CRAFT.1 finds a hook ("This sounds like your hook, bars 5 to 6, and it comes back three times. Does it feel finished?"). At most one question at a pause, answered or not: once the person replies, Tandem waits for the next pause before it may ask again, even about the same hook; never two unanswered, and a setting turns it off. With no model connected, the craft readings (section 9i) can still start a thread in their own fixed words, with their clip.

### 8. Proving it works over a long session (JAM.8)
`tools/chat-eval` scores single requests today. Long conversations need scripted sessions: twenty to forty turns with examples, reactions and call-backs ("go back to the first bass line"), scored on the song at the end, on whether the notes held what was decided, and on request size staying under the cap throughout.

## Order
JAM.1 and JAM.2 first: they turn the request box into a conversation and need nothing but a connected model. JAM.3 next (small, and it makes every later piece better). JAM.4 is the heart of the idea and builds on CHAT.1/CHAT.2. JAM.5 and JAM.6 are reply shapes on top of JAM.2. JAM.7 waits for on-device speech (SPEECH.1). JAM.9 comes after JAM.2 and JAM.3 (a clip is a proposal or a stretch of the song, pointed at); answering with a sound needs JAM.4. JAM.10 comes after JAM.9. JAM.8 grows alongside each.

MOOD.2 (done: the chat action `set_feel`, and the feeling last made sent with each request on a `Feel:` line, ADR-019) is the first piece of this: a follow-up such as "darker" already shapes the last feeling. It fits in at JAM.2, where "make the bridge feel more hopeful" becomes a proposal to hear, and the `Feel:` line is a small case of JAM.1's session notes.

## What blocks it
No hosted model is configured (AI.1, AI.2b are the operator's), so today this can be tried only in the Mac app with the person's own key (AI.4) or against a local model. Everything can be built and tested with mocked replies, as AI.6 and AI.7 were, but whether a real model holds a long session together is only known once one is connected.

## Decisions for the operator
1. **Does audio ever go to the model?** Decided by the operator, 2026-12-07: yes, as an opt-in beside the notes. Musicians in a room speak in tone, not only in pitch and rhythm, and notes alone lose whether a hum was meant as a bass line or a horn stab. So: the device still reads every example into notes; the short example clip also goes to the model when the model accepts audio and the person has agreed (asked once, changeable in settings); otherwise notes only. What this needs: an audio part in `invoke_llm` for the providers that take one (Gemini and OpenAI-compatible audio input; Anthropic's API takes no audio as far as is known, to be checked when built), a capability flag in `/api/config`, a size cap that keeps the request under Vercel's 4.5 MB body limit (a clip of a few seconds, mono, compressed or 16 kHz), the privacy lines (`#whatsent`, docs/SECURITY.md) saying exactly what is sent and when, and an ADR, since it amends "recordings never leave the device" for these clips. Not decided: whether the model may also hear the current mix ("less busy" answered by ear); it is larger and costs more, so it waits for JAM.4's result.
2. **Proposals by default?** Recommended: yes (Hear it, then Keep it), with a setting for today's apply-then-Undo.
3. **Where the conversation lives.** Recommended: with the song on the device and in its files, never on a server (ADR-006, ADR-011). Taken as recommended, 2026-12-16 (JAM.1).
4. **How much the notes may hold, and whether the person sees them.** Recommended: 12 short lines, always visible and editable. Taken as recommended, 2026-12-16 (JAM.1): 12 lines of at most 160 characters, in What Tandem remembers under the chat.
5. **Task names.** JAM.1 to JAM.10 here; CHAT.1 to CHAT.3 stay as they are and JAM.4 and JAM.7 build on them.
