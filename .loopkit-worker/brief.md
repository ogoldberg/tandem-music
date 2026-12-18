# Worker brief: CRAFT.2

# Working directory contract

Work only in the repository this session was started in, on the dispatch
branch `loopkit-dispatch/CRAFT.2-33ad6d85`. At the start, run:

    cd "$(git rev-parse --show-toplevel)"
    git fetch origin loopkit-dispatch/CRAFT.2-33ad6d85
    git checkout -B loopkit-dispatch/CRAFT.2-33ad6d85 FETCH_HEAD
    test "$(git rev-parse HEAD^)" = c6384ed0692c1a5fb0fe6efe822f28eb412021fb
    test -f .loopkit-worker/brief.md

Bail without editing if a test fails. Keep all reads, writes, and Git
commands inside that repository. Do not edit or delete .loopkit-worker/brief.md.
Commit your edits on this branch (one or more commits, no merge commits,
no rebase or amend of the commits already on it), then commit the report
last: a pushed commit that contains .loopkit-worker/report.md tells the
orchestrator you are done. Push only with `git push origin
HEAD:loopkit-dispatch/CRAFT.2-33ad6d85`; push no other branch and never force-push.

End every commit message with a last paragraph holding these
two lines:

    Loopkit-Implementer: codex-cloud
    Loopkit-Implementer-Dispatch: codex-cloud-33ad6d85


## Task

Goal: Build ROADMAP CRAFT.2 'Where the song lifts': a pure DOM-free module lift.js that reads, for each marked song section (project.sections), the melody's lowest/highest/average pitch, how busy the melody and the drums are (notes or hits a beat), and which parts play in it (melody, chords part = project.harmony, harmony voice = voice2, drums, and the recordings that are heard there); then says the change between each pair of neighbouring sections in plain words (e.g. 'The Chorus sits a fourth higher than the Verse and the drums come in'), and says so where nothing lifts (no higher, busier or fuller section). Show that reading in the Song shape view (guided Add to it > Song shape, #slot-shape / shape.js / guide.js) and in the all-controls sections row, refreshed after every edit; nothing in the project changes and no new project field. With fewer than two sections it says what it needs (mark sections first). Follow CRAFT.1 (PR #215, hook.js, tests/hook.test.mjs, e2e/test_hook.py) as the pattern for module, route, service-worker ASSETS, CI node list, docs and tests.

Spec to read: docs/ROADMAP.md#CRAFT.2

Out of scope:
- nothing beyond the goal above

## Constraints

Change only these paths (relative to the repository root):
- `lift.js`
- `tests/lift.test.mjs`
- `e2e/test_lift.py`
- `index.html`
- `guide.js`
- `shape.js`
- `tandem_backend.py`
- `sw.js`
- `.github/workflows/tests.yml`
- `CLAUDE.md`
- `docs/ARCHITECTURE.md`
- `docs/ROADMAP.md`
- `docs/TESTING.md`
- `tests/test_api.py`
- `e2e/test_song_shape.py`

Never touch these paths:
- `.claude/`
- `.agent-workflow.yml`
- `plugin/hooks/`

Code style: Read CLAUDE.md first. Plain short words in UI text, no jargon (say 'higher', 'busier', 'the drums come in'). Intervals named as musicians say them (a third, a fourth, an octave). Every edit goes through edit(); this feature never edits. Keep exports pure so Node tests import them. No inline event handlers or extra inline scripts (CSP). Bars come only from bars.js. Do not mark CRAFT.2 done in ROADMAP beyond flipping its checkbox to [x] with a one-line note of what was built.

Do not open a pull request, and push nothing but the dispatch branch. Commit your edits and the report to the dispatch branch and push it; the orchestrator applies and verifies them locally.

## Tests to write
- tests/lift.test.mjs: Node tests of the per-section reading on fixture projects: a chorus a fourth higher with drums coming in is said so; a busier section is said so; two sections the same say nothing lifts; fewer than two sections ask for sections; a section with no melody is handled
- e2e/test_lift.py: the reading shows in the guided Song shape view for a project with sections, and changes after an edit (e.g. after Remove or a transposed melody)

## Commands to run
- `node --test tests/lift.test.mjs tests/hook.test.mjs tests/shape.test.mjs tests/sections.test.mjs`

## Acceptance probe

Run each of these against the real repository state and report its exit status and output:
- `node --test tests/lift.test.mjs`
- `python -m pytest e2e/test_lift.py e2e/test_song_shape.py -q`
- `python -m pytest tests/test_api.py -q`

## Report

Write your report to `.loopkit-worker/report.md` (add it with `git add -f`; commit it last), with exactly these headings:

## Status
## Files changed
## Tests run
## Mutation checks
## Ambiguities and decisions
## Not done

The report is read as your account, not as the result: what changed is read from the worktree.
