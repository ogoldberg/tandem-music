## Status

Implemented CRAFT.2 in 3f945a3. All requested checks passed.

## Files changed

- lift.js
- tests/lift.test.mjs
- e2e/test_lift.py
- index.html
- guide.js
- tandem_backend.py
- sw.js
- .github/workflows/tests.yml
- CLAUDE.md
- docs/ARCHITECTURE.md
- docs/ROADMAP.md
- docs/TESTING.md
- tests/test_api.py
- .loopkit-worker/report.md (final report)

## Tests run

node --test tests/lift.test.mjs tests/hook.test.mjs tests/shape.test.mjs tests/sections.test.mjs exited 0 with 66 passed. node --test tests/guide.test.mjs exited 0 with 28 passed.

Final acceptance probes and their output follow.

```
node --test tests/lift.test.mjs
Exit 0
✔ a fourth higher and the drums come in, without editing the project (57.046205ms)
✔ notes and hits per beat compare neighbours of different lengths (1.251155ms)
✔ equal and falling sections say nothing lifts (0.470984ms)
✔ ask for two marked sections first (0.156471ms)
✔ no melody has no pitch to compare (0.365259ms)
✔ held notes sound across a boundary but only start once (0.193235ms)
✔ only heard recordings count, including a moved layer and a muted take (0.725039ms)
✔ repeated names distinguish which verse rises (0.200856ms)
ℹ tests 8
ℹ suites 0
ℹ pass 8
ℹ fail 0
ℹ cancelled 0
ℹ skipped 0
ℹ todo 0
ℹ duration_ms 156.53994
```

```
python -m pytest e2e/test_lift.py e2e/test_song_shape.py -q
Exit 0
.....                                                                    [100%]
5 passed in 13.84s
```

```
python -m pytest tests/test_api.py -q
Exit 0
........................................................................ [ 33%]
........................................................................ [ 67%]
.....................................................................    [100%]
213 passed in 2.87s
```

The first fixture run assumed an order for recording names. The corrected test checks membership independently of order. Playwright's download returned HTTP 403. System Chromium 156 logged a 404 in two browser tests. The final run used the locked Python dependencies and Chromium 141 headless shell from @sparticuz/chromium in the ignored local virtual environment.

## Mutation checks

Changing the section end test from < to <= through an in-memory Node loader made four lift tests fail. The unmodified module passed all eight. The fixture also compares the project with a deep copy after reading it.

## Ambiguities and decisions

Notes sounding in a section count once each toward its range and arithmetic mean. Only starts count toward notes and hits per beat. Sections include their start and exclude their end. Playback presence, mixer gains and clip overlap determine which parts are heard. Intervals use the rounded difference in mean pitch. A higher mean, either rate rising or more parts counts as a lift. Repeated names are numbered for display. The existing guide slot moves the same reading between views, so shape.js needed no change.

## Not done

No requested work remains. No project fields or editing actions were added.
