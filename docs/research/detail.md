# Element-level detail checks (DETAIL-R1)

Decision research, 2026-12-22. Scratch scripts and frames: git-ignored `.gg/runs/detail-r1/`.
Method groundwork (colour regions, camera, licences) is in [reference-motion.md](reference-motion.md).

## Decisions

1. **Extend our own TypeScript tracker** (`apps/desktop/src/bun/reference-elements.ts`) and run it on
   the draft too. No new dependency.
2. **Tools only.** The main agent gets `elements: true` on `compare_reference`. Build no sub-agent
   now; revisit only on the BENCH-6 trigger below.
3. **Flat motion graphics only.** Footage-heavy shots are out of scope.

AGENT-5 status (2026-12-22): tools only, no sub-agent built; closed without code.

## What the current pass misses

Run on the template reference and the LOOK-22 rebuild, checked against side-by-side frames.

- **Dot grid (15.8–18.1 s): no elements at all.** Dots are small and spaced past the grouping gap.
- **Line art breaks up.** With the 8-per-shot cap off, shot 9 (46.4–54.1 s) has 73 tracks, 69 of them
  under 1 s. Hairlines and dashed rings are the worst case.
- **The cap hides things:** 8 of 22 to 73 tracks survive in busy shots.
- **Boxes only:** no rotation or opacity; no overshoot or bounce curve.
- **Nothing compares the draft.** A naive scratch match (same colours and cuts, nearest centroid)
  paired 28 of the reference's 78 listed elements. The frames show real misses (circuit traces,
  hexagon icons, orbit rings), but the number mixes them with track breaks. **Matching is the main
  unproven risk.**

## Element method (DETAIL-1, DETAIL-2)

- **Segment:** keep swatch labelling plus connected runs. The draft **must use the reference's
  swatches and cuts**; measured on its own it picked extra anti-alias shades.
- **Small repeats:** group same-size, same-colour dots on a regular grid as one element.
- **Track:** keep every track for matching; cap only the output. Re-join a track that breaks for a few
  frames at the same place and colour.
- **Opacity:** mix between background and swatch over the element's pixels. **Rotation:** principal
  axis from pixel moments; "not measured" for symmetric shapes. Both are untested.
- **Easing:** add an overshoot curve (back-out) and a bounce curve to `fitEasing`.
- **Match:** same shot and colour, overlapping time, then position and size. Report "missing" only
  when the reference element's colour is also absent from the draft at that place and time;
  otherwise say "differs, check frames".

### Options weighed

- **Own TypeScript (chosen):** exists, deterministic on CPU decode, no dependency.
- **FFmpeg filters only:** `bbox`, `cropdetect` and `blend` work on a whole frame or one box; I know
  of none that labels and tracks separate shapes.
- **`@techstark/opencv-js` 5.0.0 (Apache-2.0):** 14.7 MB unpacked, no timing that justifies it.
- **MotionVectorization (MIT, 2023):** closest prior work, but needs Python, PyTorch and RAFT. Its
  shape-similarity matching is the idea to borrow if centroid matching falls short.

The local corpus had no easing-fit or keyframe-extraction code; three repository searches found none
to add.

### Speed

`bench run`, template reference (59.4 s, 1080p), measure with and without the elements and camera
pass, as printed: "**elements is 37–64% higher on measureMs than plain (sure).**" elements 3.47 s,
plain 2.38 s; CPU time 23 s against 1.63 s. The draft side adds its own decode; DETAIL-2 must measure it.

## Tools or sub-agent

(a) the main agent calls the read tool. (b) a detail sub-agent gets a brief and returns notes.

|                 | (a) tool                                  | (b) sub-agent (never built, so unmeasured)      |
| --------------- | ----------------------------------------- | ----------------------------------------------- |
| Speed           | One decode and match                      | The same, plus model turns                      |
| Reliability     | Fails loudly like other tools             | Adds turn limits, timeouts, a lossy summary     |
| Tokens and cost | Notes and strips enter the main context   | Second prompt and tool list; saves main context |
| Success         | Main agent sees numbers and frames itself | May filter noisy tracks better; no evidence yet |
| Determinism     | Same input, same text                     | Model wording and choices vary                  |

The finding is done by code in both designs, so (b) only adds a second model reading of it. It also
costs wiring: `runAgent` sets `tools: []`, denies non-ummea tools and drops child messages
(`parent_tool_use_id`), so ummea's cost tally would miss a child.

**Revisit (b) if** BENCH-6 or real runs show the notes and strips filling the main context, or the
main agent ignoring correct notes.

### If (b) is ever built

Use a nested `runAgent` call from a tool, not the SDK's `agents` option: it keeps the closed tool
policy and returns its own tally, which must be added to the parent's. (SDK 0.3.329 would count
children in `modelUsage`, not in the per-turn usage ummea reads.)

Patterns from GG Coder (`gg-framework-fork` at `743faf18`):

- `renderGoalPrompt`: workers get only the relevant memory, files as paths. Brief carries paths.
- `readGoalMemory`: cuts at 16,000 chars and says so. Cut with a note.
- `summarizeGoal`: a small record from the last 64 KB of a session. Summary, not transcript.
- `agent-notifications.ts`: latest entry per child, terminal wins, 512 chars each, 1,024 per drain.
  One final result, hard cap.
- `subagent.ts`: child sees no parent chat; limits and failures are labelled, never silent.

- **Parent sends:** reference path, shot range (frames), draft path and revision, one line of focus.
- **Child tools:** the element compare and `view_frames`; read only, no edits.
- **Child returns:** at most 12 notes of 200 chars, 2,000 chars in all, cut with a marker.
- **Limits:** 6 turns and a timeout; on failure the parent gets "detail check failed: reason" and
  carries on.

BENCH-6 ran tools only: [benchmarks/agent.md](../benchmarks/agent.md#bench-6-the-detail-check-tools-only-2026-12-22).
It found the late entry and the removed shape, missed the lost spin and overshoot, and saw neither
revisit trigger. The sub-agent was not run.

## Keeping it advice

Notes state what differs, with time and measured values. No score, matched count, ranking into
orders, pass or fail, automatic rerun or repair loop. Counts appear in benchmarks only.

## What each phase builds or drops

**DETAIL-1.** Build: the tracker changes above, in the existing file rather than a new module (its
doneWhen says "one new module": adjust). Drop: libraries, optical flow, footage shots. Flag: a plain
rotating circle has no measurable rotation, so the test circle needs a mark.

**DETAIL-2.** Build: draft pass with reference swatches and cuts; matching; `elements: true` on
`compare_reference` (cheaper in schema text than a new tool); at most 8 notes per shot and about
2,500 chars, with the existing range argument; side-by-side strips inside the image budget. First test
matching on the LOOK-22 rebuild against frames; if most notes are track breaks, fix that before
exposing it.

**AGENT-5.** Drop the sub-agent: record "tools only, see detail.md" and close without code.

**BENCH-6.** Build: a fixed shot range with planted misses, run through `.gg/bench/agent.json` style
runs (`onFailure: "count"`, 10 runs): wall time, tokens, `costMicroUsd`, failures, planted misses
found (benchmark only). Check determinism by running the compare twice and comparing bytes. Tools
only, and say so.

## DETAIL-2 result (2026-12-22)

`compare_reference` with `elements: true` returns the notes and up to four strips
(`reference-diff.ts`). Checked against frames on the template rebuild (rebuilt from session logs).

What the frame check changed, to drop false notes:

- Matching needs overlapping boxes, at least half the shorter track's time, and areas within 3x.
- Travel, scale and easing are skipped for shapes that build up and break apart, and for short tracks.
- Rotation is skipped when the box grows (a line drawing on turns its long axis).
- Dot grids match on any colour; their timing is compared only when both are the same grid.
- Slivers on the frame edge (wipe rims) are not reported.
- In a range, a motion that began before it is not compared.

Still weak: busy line art mostly reads "differs, check frames" or "missing", and two flat colours
with soft edges can report anti-alias fringes as thin shapes. Cost:
[benchmarks/detail.md](../benchmarks/detail.md).

## DETAIL-3 result (2026-12-22)

Both missed notes were dumped for reference and draft (BENCH-6 fixture, 480x270 at 15 fps; ranks are
0-based by size). Thin outlines were tracked on both sides, so thinness was not the cause.

- **Spin** (navy triangle): reference tracks ranked 9 (3.13-6.33 s) and 10 (0.27-1.8 s), draft track
  ranked 8 (0.27-6.4 s, holding at x 106, y 220). Only the biggest 8 reference shapes were compared.
- **Overshoot** (dotted cyan ellipse): reference track ranked 12 (2.73-6.33 s), so never compared. It
  also read `ease-out`: centre y went 57, 38, back to 48 px, then drifted to 22 px, and one curve over
  the whole span hid the spring-back. It was not read as a dot grid (no dot count).
- The draft splits the same ring into two tracks at 3.6 s (2.67-3.6 `linear`, 3.6-6.33 `ease-out`).
  Only the later one is close enough to match, so the note says "ours eased", not "ours linear".

Fixes: smaller shapes are matched against draft tracks the big ones left over, and noted only for lost
rotation, travel, overshoot or bounce. A position track that passes a point and returns at least 15
permille, at a steady box size, reads `back-out`. The size check stops a shape that gains and loses
parts reading as a spring-back (it added one false note without it).

`detail-notes-bench.ts`: 2 of 4 found before, 4 of 4 after; 2 false notes both times; same bytes on
a second run. The clean project against the reference gives 2 element notes (`starts moving 8 frames
early`, `easing: reference linear, ours eased`), the same before and after: left for DETAIL-4.

## DETAIL-4 result (2026-12-22)

Two filters:

- A fill and its outline that come, go and sit together, with the same differences, are noted once,
  as the fill.
- Easing is not compared when one side's shape is covered or cut off (box proportions differ at the
  motion's end).

Checking the clean project afterwards still gave 1 false note (`starts moving 8 frames early`); the
easing one was gone. A size change that eases in creeps at first, and a 2 pixel difference in our box
moved its measured start from 0.33 to 0.07 s. A start offset is now noted only if the earlier side had
moved 4 permille (or degrees) by the later start.

Observed with that fix: clean project against its own reference, no element notes; planted project,
4 of 4 found, 0 false notes, same bytes as the saved run.

Known limit: easing is not compared when the draft's shape box proportions differ at the motion's end,
so a real easing change there is not reported.

Since 2026-12-26 one function (`evidence`) decides what a matched pair's tracks can prove, for every kind
of note. Travel that covering alone could explain is not noted either; add new reliability rules there.

## DETAIL-5 result (2026-12-24)

`draft_look` listed the 8 biggest shapes per shot, so a film with no cuts showed 8 in all. Now every
shot of 10 s or more is split into stretches of about 5 s and the 8 biggest visible in each are listed,
once each. Shots under 10 s list what they did before.

| Clip | Shots | Longest | Tracked | Listed before | Listed after | Shape text before | After        |
| ---- | ----- | ------- | ------- | ------------- | ------------ | ----------------- | ------------ |
| 03   | 8     | 26.4 s  | 468     | 57            | 76           | 15,617 chars      | 20,705 chars |
| 08   | 1     | 55.0 s  | 177     | 8             | 66           | 2,117 chars       | 17,772 chars |
| 18   | 3     | 24.5 s  | 98      | 20            | 46           | 5,482 chars       | 12,409 chars |

- Clip 08 shapes visible in 31-34 s: 0 before, 7 after.
- 11 study clips were run (04, 09 and 15 are held out): every shot under 10 s listed identical shapes.
- At most 28,000 characters of shapes are listed (and never more than 480 shapes). Over the limit,
  every stretch gives up its smallest shapes first. Clip 12 (60 short shots) now lists 60 shapes, not
  450: in a live run its 119,420-character reply reached the agent as a 2 KB preview, with no camera
  moves or contact sheet. Clips 03, 08 and 18 list what the table shows.
- `range: { startS, endS }` lists every shape visible in those seconds, up to the same limit. A note
  gives the number left out and, since AGENT-8, names the busiest short stretch to read next.

## DETAIL-R2: shapes that match their background (2026-12-24)

Decision research. Scratch code, hand counts and overlays: git-ignored `.gg/detail-r2/`.

### Decision

**Build local shading bands plus tracking (D below), in our own TypeScript.** Take each pixel's
brightness minus the typical background around it, join what stands out into bands, and keep bands
that last. It reads soft shadows, thin lines, rings and narrow panels. **Large faint panels are out
of scope for DETAIL-6:** no method tried reads them reliably.

### How it was tested

- Frames are the ones the reader sees: 480 px wide, at most 15 a second.
- 88 hidden shapes were counted and traced by eye on 22 frames, before any method was written.
  Another 9 frames with none (flat, gradient, soft colour) count false finds.
- Settings were tuned on clip 08 only, then frozen for the other clips: 18 and 21 (Ordinary Folk),
  05 (Mowshe Studio), 10 (Oddfellows).
- Found: a shape's own pieces, at most one per separate edge, cover half its traced edge. False: extra
  pieces of a shape, or pieces where nothing was counted.
- The scorer was changed twice while tuning on clip 08: to reject the glow that averaging leaves beside
  a shadow, and to judge today's reader by outline, which is fairer to it on wide bands.

### Results

Each cell is found / missed / false.

| Method                       | 08 (46)      | 18 (18)     | 21 (18)     | 05 (3)    | 10 (3)     | Empty frames | Added time per clip |
| ---------------------------- | ------------ | ----------- | ----------- | --------- | ---------- | ------------ | ------------------- |
| Today's colour reader        | 4 / 42       | 2 / 16      | 2 / 16      | 0 / 3     | 1 / 2      | not scored   | none                |
| A: minus local average       | 44 / 2 / 46  | 11 / 7 / 9  | 9 / 9 / 20  | 3 / 0 / 8 | 0 / 3 / 2  | 9 false      | 3.4-3.9 s           |
| A2: minus typical background | 39 / 7 / 24  | 13 / 5 / 6  | 12 / 6 / 15 | 3 / 0 / 2 | 0 / 3 / 13 | 9 false      | 8.7-10.8 s          |
| B: edge lines                | 36 / 10 / 29 | 10 / 8 / 7  | 10 / 8 / 21 | 3 / 0 / 2 | 0 / 3 / 0  | 0 false      | 5.8-6.3 s           |
| B: areas cut off by edges    | 5 / 41 / 29  | 0 / 18 / 3  | 7 / 11 / 2  | 0 / 3 / 6 | 0 / 3 / 0  | 3 false      | 8.9-11.4 s          |
| C: change between frames     | 25 / 21 / 73 | 7 / 11 / 30 | 4 / 14 / 31 | 0 / 3 / 9 | 0 / 3 / 6  | 1 false      | 3.0-3.6 s           |
| D as frozen                  | 38 / 8 / 12  | 11 / 7 / 4  | 3 / 15 / 0  | 3 / 0 / 1 | 0 / 3 / 9  | 0 false      | 9.3-11.3 s          |
| **D with the card fix**      | 38 / 8 / 12  | 11 / 7 / 4  | 11 / 7 / 0  | 3 / 0 / 1 | 0 / 3 / 9  | 0 false      | 12.1-18.7 s         |

- D on clip 08 by part: 24-28 s 12 of 13, 31-34 s 11 of 12 (paper sheets: found at
  31.5 s and 33.5 s, two of the three at 32.5 s), 46-48 s 15 of 21.
- **The card fix came after the freeze.** Frozen D dropped any band that hugs a coloured shape, to
  skip that shape's own shadow. That also dropped cards holding text. The fix ignores coloured marks
  inside the band's own box.
- **Fresh check of the fix, counted by eye first:** six more frames (03 at 26, 27.5 and 29 s; 18 at
  42.7 s; 21 at 49.3 and 51.5 s). D found 0 of 6 shapes with 7 false. Edge lines found 3 of 6 with 13
  false. The six are a faint window, its side bar, a menu and a button. Four of the false finds are
  loose shadows of coloured objects in clip 03.
- **Checked on the overlays:** four of D's misses on clip 08, at 47 s, are rings it does follow; the hand
  trace was a few pixels off. The table keeps the script's count. In clip 21 the "window" at 54.5 s was
  matched by the glow around it.
- Time is printed by the script for all 780-900 frames of a clip, already decoded. Today's reader
  takes 0.4-1.8 s by the same measure. These are scratch timings, not `/bench` results.
- A second run gave the same counts.

Frames, as clip: seconds. 08: 24, 24.8, 26, 31.5, 32.5, 33.5, 46, 46.5, 47. 18: 11, 12, 44, 46.
21: 53, 54.5, 57. 05: 43.5, 44.7, 47. 10: 11.5, 12, 12.4. Empty: 02 at 42, 43, 44; 20 at 10.7, 11,
11.7; 21 at 2.5, 9, 47.

### Why the others lost

- **A:** leaves a glow beside every shadow, which then reads as a second shape.
- **A2:** finds most, but alone it reports gradients and shadows of coloured shapes. D is A2 plus the
  two filters.
- **B, edge lines:** precise about where an edge is, but a thin line comes out as two edges and
  panels break up.
- **B, areas:** this would give the whole sheet, but shadow edges fade out before they meet, so areas leak.
- **C:** marks where a shape was as well as where it is, and misses still shapes.
- **Learned edge or object models:** need Python and a model file; ruled out by decision 1, not tried.
- **OpenCV in JavaScript:** same basic operations, already weighed above; not tried.

### What it cannot see

- Large faint panels: inside one, the panel itself is the typical background. Only its rim shows.
- Shadows wider than about 24 px of 480 (half the background window), such as 46 s in clip 08. The
  colour reader catches some.
- Steps under 5 grey levels, and shapes seen for fewer than 5 frames.
- Which side of a shadow is the sheet, or the hidden rest of its outline.
- It also reports soft shadows lying clear of the coloured object that casts them.

### What DETAIL-6 should build

- **Where:** a new `reference-shading.ts`, called per frame from `createElementTracker`, on the raw frame
  before swatch labelling. Keep these tracks apart from colour tracks, in their own `createTrackLinker`.
- **Per frame:**
  1. Ground colour: the commonest 5-bit colour cell. Skip pixels over 44 levels away, plus 3 px.
  2. Background, on a grid of 16 px cells: the median of 3x3 cells, and the commonest level of 9x9
     cells. Use the smaller difference, and only where both agree on darker or lighter.
  3. Join pixels over 2.5 levels that touch one over 5. Drop pieces shorter than 22 px or under 14 px in area.
  4. Drop a piece when 60% of it lies within 10 px of a coloured shape that is not inside its box.
- **Over time:** link by darker or lighter; keep tracks of 5 frames or more.
- **Fields the agent reads:** the existing `box`, `centroid`, `area`, `atS`, `fromS`, `toS`, `keys`,
  `easing`, with `colour` as the band's own measured colour. Add `faint: "darker" | "lighter"`, present
  only on these shapes. The tool text says the box is the visible shadow or line, not the whole sheet.
  Do not guess an outline.
  - `Track.colour` may hold darker/lighter (0/1) as the linking key only: `createElementBuilder` reads it
    as a swatch index, so reusing it unchanged reports swatch 0 or 1's hex and role, with no error.
  - Carry the measured colour on each faint `Sample` (it has no colour field today). For faint tracks the
    builder takes the hex from the largest sample and `faint` from the track, with no `role`.
  - Add optional `faint` to `Element`.
  - `opacity` is not measured for bands: the trial set 1 on every sample, so no opacity motion is reported.
  - The 5-frame minimum needs its own limit: `finish` uses `MIN_FRAMES` = 3 for colour tracks.
- **Duplicates:** drop a faint shape when a colour shape covers most of the same pixels at the same time.
- **Listing:** bands are thin, so ranking by area would bury them. Give them their own few places per
  stretch, inside the 28,000 characters. The trial made 104-186 tracks per clip.
- **Comparing drafts:** leave faint shapes out of `compare_reference` notes at first; the false finds
  would become false notes.
- **Suggested motion timing:** in `reference.ts`, drop elements that have `faint` from each flat shot's
  `elements` before the `motionTiming` call. Otherwise false finds shift `timing`, which `lookDraft` writes
  to `style.motionFeel`, with no error. Test that `motionTiming`'s input, and so `timing`, is unchanged
  when faint shapes are present.
- **Speed:** 12-19 s more per clip is too slow to ship. Try first: refresh the background every few
  frames, and skip shots that are not flat. Measure with `.gg/bench/reference-template.json`.
- Bump `REFERENCE_VERSION`. Test with drawn frames: a shadowed sheet, a thin line, a gradient (nothing
  found) and a card with text.
- **If large panels matter later:** a separate study of finer colour steps, not more shading work.

### Sources

Ideas only, no code copied, no dependency added. Each licence was read in the project's licence file.

- [scikit-image `threshold_local`](https://github.com/scikit-image/scikit-image/blob/e880b51bfb60ce339cb3931851cd035d15133519/src/_skimage2/filters/thresholding.py#L174)
  (method A) and [`apply_hysteresis_threshold`](https://github.com/scikit-image/scikit-image/blob/e880b51bfb60ce339cb3931851cd035d15133519/src/_skimage2/filters/thresholding.py#L1184)
  (strong and weak levels):
  [BSD-3-Clause, parts BSD-2-Clause](https://github.com/scikit-image/scikit-image/blob/e880b51bfb60ce339cb3931851cd035d15133519/LICENSE.txt).
- [scikit-image `canny`](https://github.com/scikit-image/scikit-image/blob/e880b51bfb60ce339cb3931851cd035d15133519/src/_skimage2/feature/_canny.py#L106)
  (method B): BSD-3-Clause, same file.
- [photutils `Background2D`](https://github.com/astropy/photutils/blob/548004ff084bf0c35f9b8e1cb4a00c6b6a0629e2/photutils/background/background_2d.py#L66)
  (background on a grid, from finding faint stars; the idea behind A2):
  [BSD-3-Clause](https://github.com/astropy/photutils/blob/548004ff084bf0c35f9b8e1cb4a00c6b6a0629e2/LICENSE.rst).
- [OpenCV `detectShadowGMM`](https://github.com/opencv/opencv/blob/400205aeae4763a0a93a9f5ed947cd2e54fc3a39/modules/video/src/bgfg_gaussmix2.cpp#L481)
  (a shadow is a darker copy of a learned background; needs a still camera, so not used):
  [Apache-2.0](https://github.com/opencv/opencv/blob/400205aeae4763a0a93a9f5ed947cd2e54fc3a39/LICENSE).

They disagree on the background: a plain local average is cheap, a grid of typical values resists
bright and dark shapes. The trial favours the grid. The `/steroids` search found no TypeScript
project doing this, so no repository was added.

## DETAIL-6: the method built (2026-12-24)

"D with the card fix" is built in `reference-shading.ts`. Its shapes are listed by `draft_look` with
`elements: true`, marked `faint: "darker" | "lighter"`. `compare_reference` and the suggested motion timing
leave them out.

### Counts

Same frames, hand counts, scorer and settings as DETAIL-R2. Each cell is found / missed / false.

| Reader                        | 08 (46)     | 18 (18)    | 21 (18)    | 05 (3)    | 10 (3)    | Empty frames |
| ----------------------------- | ----------- | ---------- | ---------- | --------- | --------- | ------------ |
| DETAIL-R2, D with card fix    | 38 / 8 / 12 | 11 / 7 / 4 | 11 / 7 / 0 | 3 / 0 / 1 | 0 / 3 / 9 | 0 false      |
| Built, every shot             | 38 / 8 / 12 | 11 / 7 / 4 | 11 / 7 / 0 | 3 / 0 / 1 | 0 / 3 / 9 | 0 false      |
| **Built, flat shots (ships)** | 38 / 8 / 12 | 11 / 7 / 4 | 11 / 7 / 0 | 3 / 0 / 1 | 0 / 3 / 0 | 0 false      |

- The six fresh frames: 0 of 6 found, 7 false on every shot, as before; 3 false on flat shots only.
- These count bands that last 5 frames, before those a coloured shape already covers are dropped.
- Every ninth frame of eight clips was compared band by band with the trial: identical, except 8 grainy frames,
  which are read differently on purpose.

### Clip 08 at 31-34 s

`draft_look` with that range lists 11 faint shapes beside 14 coloured ones. Their boxes were drawn on the
frames and looked at: on listed keyframes they sit on the sheets' shadows, sliding in from the right and then
fanning out. Shadows that meet become one shape, so late in the fan one shape above the
bar and one below it cover all three sheets. Two fresh reads gave identical output.

### What differs from DETAIL-R2

- **Flat shots only.** Every scored frame of 05, 08, 18 and 21 is in a flat shot. Clip 10's three are not; the
  method found nothing there.
- **Grain.** The frozen levels gave 43 or more false bands a frame on drawn grain of 6 levels either way. A frame
  whose pixel-to-pixel noise is over 1.5 levels is now averaged over 3x3 pixels, and both levels rise with
  the noise left. Clean frames are read exactly as before.
- **Tried and dropped:** two rules to ignore an even shadow all round a coloured shape. Both also dropped real
  windows in clip 21 (11 found fell to 8 and 4). Such a shadow is listed as a faint shape; a drop shadow to
  one side is not.
- **Speed.** The same steps with less work: it adds 3.8-5.1 s on the all-flat clips 08, 18 and 21 (scratch timing, frames
  already decoded, busy machine), against 12.1-18.7 s for the trial. Benches: [detail.md](../benchmarks/detail.md). Refreshing the background every
  few frames was not tried: it is a small part of the time and could change results.

Scratch: git-ignored `.gg/detail-6/` and `.gg/detail-r2/`. They were moved out of `.gg/runs/` because `bench run`
used to clean every folder there (oldest first, over 2 GB) and deleted the original during this phase. Since
2026-12-31 it removes only its own. The hand counts, settings and scorer were restored and match their recorded
checksums.

## DETAIL-7: reading a time window closely (2026-12-25)

`draft_look` with `range` used to filter the whole-film shapes, so keys covered a shape's whole life (5 at most, on
steps of 0.07 s). It now reads that stretch again (`measureRange` in `reference.ts`): every source frame up to 30 a
second, 900 frames at most, with the whole film's colours and cuts. All times lie inside the range. The whole-film
reading and `compare_reference` are unchanged: outputs without a range on clips 04, 09 and 15 are byte-identical.

### Why the big yellow shape on clip 15 was missed

Three rules dropped it, measured on each frame from 7.44 to 7.71 s:

| Frames      | Share of the frame | Edges touched | Dropped as                                 |
| ----------- | ------------------ | ------------- | ------------------------------------------ |
| 7.441-7.508 | 46-49%             | 3-4           | over 40%, and 3 or more edges              |
| 7.541-7.608 | 65-66%             | 3-4           | the same, and the frame's commonest colour |
| 7.641-7.675 | 55-64%             | 2             | over 40%, and the commonest colour         |

A finer rate alone would not have found it. A close reading takes the commonest colour along the frame's outer edge
as the background (orange holds 86-98% of it there), keeps big shapes, and never groups a shape over 10% of the frame
with its neighbours, so the "C" stays its own shape.

### The seven windows

Boxes drawn on the frames and looked at, before and after:

| Window        | Before                                            | After                                                                                       |
| ------------- | ------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| 15, 7.44-7.74 | Yellow shape missing; one "C" for one step        | Yellow shape 7.441-7.675 with 7 keys; "C" followed to 7.675                                 |
| 15, 7.17-7.98 | Yellow shape only from 7.8                        | Yellow shape from 7.174 to 7.941, as two shapes split at the reshape at 7.7; "C" throughout |
| 15, 4.5-5.2   | Letter groups lag the letters; none at 4.5 or 4.9 | Groups and yellow mark sit on the letters; still groups, not letters                        |
| 04, 6.4-7.0   | Title boxes about right                           | Title shrink keyed every 1-3 frames; the last photo frame at 6.4 adds 8 shapes              |
| 04, 7.25-7.5  | Title box drifts off the title before 7.4         | Boxes sit on titles and cards on every frame                                                |
| 09, 6.72-7.0  | Logo, window and bar boxes far from their shapes  | Logo, windows and bars followed on nearly every frame                                       |
| 09, 8.4-8.72  | Several boxes on empty space                      | Boxes sit on logos, titles and windows                                                      |

What got worse or is still weak:

- **04, 7.25-7.5:** at 7.27-7.37 s the two strips of backdrop beside the shrinking card are listed as shapes, because
  the card still holds most of the frame's edge. The card itself is listed only from 7.4 s, as before.
- **15, 7.44-7.74:** the reshaped yellow ring starts at 7.708 s, one frame before the range ends, so it is not listed.
  Shapes need 3 frames, or every frame of a shorter shot. A range to 7.98 s lists it.
- **15, 7.17-7.98 and 04, 6.4-7.0:** a range that takes in one frame of the next or last shot lists that frame's shapes.
- **15, 4.5-5.2:** letters that touch or nearly touch still merge, and groups change as letters cross. More, shorter
  tracks than before.
- **09, 6.72-7.0:** one frame (6.8 s) of the dark window's track jumps between two parts of it.

A 52 s range on clip 04 reads at 17.31 frames a second and says so. The app process peaked at about 165 MB.
Time taken: [detail.md](../benchmarks/detail.md). Scratch: git-ignored `.gg/detail-7/`.

## DETAIL-8: saying when a shot is plainly wrong (2026-12-25)

`compare_reference` only looked at each shot's middle frame, so the mostly black wall on clip 09 got no picture note.
It now reads every frame it already decodes, and puts the biggest difference first:

- **Worst moment:** the draft frame that differs most, and how much of the picture differs there. A draft frame is
  matched to the closest reference frame within 0.1 s, so small timing slips do not count. Noted from 25%.
- **Mostly empty stretch:** the frame is split into 8x6 areas; an area is filled when a pixel stands out from the
  frame's commonest grey. A note appears when one side is at most a third filled and the other at least 60%, for
  0.2 s or more. Counting black pixels would not work: 09's reference wall is mostly black too.
- **Frame numbers** are the draft's own, also at 25 fps and in a range.
- **No false all-clear:** with no notes and shapes not checked, it says so and names `elements: true`.

The "full" limit started at two thirds and was lowered: 09's reference wall is 65-71% filled during the gap, so two
thirds broke it into pieces under 0.2 s. At 60% the gap on 09 is one run of 10 comparison frames; on 04 no run is
longer than 1, and 6 are needed.

### Before and after

The TASTE-7 exports against their references, `bun scripts/compare-reference.ts`. Clip 09 is 25 fps, so its frame
numbers are not the comparison's 30 fps ones.

Clip 04, before:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  pixels
1     0.00-0.88  23%/19%     0.03/0.03    0.03/0.87   1/1         4%
2     0.88-1.38  71%/71%     0.03/0.03    0.03/0.47   2/1         60%
3     1.38-1.88  64%/71%     0.03/0.03    0.13/0.03   1/3         24%
4     1.88-2.47  82%/71%     0.03/0.03    0.57/0.57   1/1         10%
5     2.47-2.77  75%/100%    0.03/0.03    0.27/0.03   1/2         11%
6     2.77-3.67  69%/65%     0.03/0.03    0.87/0.87   1/1         13%
7     3.67-4.10  0%/0%       -/-          0.03/0.03   1/2         6%
8     4.10-4.37  13%/13%     0.27/0.27    0.27/0.27   1/1         6%
9     4.37-4.70  0%/0%       -/-          0.07/-      8/0         6%
10    4.70-5.00  13%/0%      0.17/-       0.17/-      1/0         6%
moving frames 65 reference, 63 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: peak at 0.87 s in the draft, 0.03 s in the reference
- shot 2: draft change spread over 1 frame, reference over 2; peak at 0.47 s in the draft, 0.03 s in the reference; middle frame differs on 60% of pixels
- shot 5: draft still 0% of frames, reference 25%
```

Clip 04, after:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  worst
1     0.00-0.88  23%/19%     0.03/0.03    0.03/0.87   1/1         24% f26
2     0.88-1.38  71%/71%     0.03/0.03    0.03/0.47   2/1         93% f41
3     1.38-1.88  64%/71%     0.03/0.03    0.13/0.03   1/3         78% f42
4     1.88-2.47  82%/71%     0.03/0.03    0.57/0.57   1/1         45% f74
5     2.47-2.77  75%/100%    0.03/0.03    0.27/0.03   1/2         46% f75
6     2.77-3.67  69%/65%     0.03/0.03    0.87/0.87   1/1         50% f89
7     3.67-4.10  0%/0%       -/-          0.03/0.03   1/2         6% f111
8     4.10-4.37  13%/13%     0.27/0.27    0.27/0.27   1/1         6% f131
9     4.37-4.70  0%/0%       -/-          0.07/-      8/0         6% f132
10    4.70-5.00  13%/0%      0.17/-       0.17/-      1/0         97% f149
moving frames 65 reference, 63 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 10: 97% of pixels differ at draft frame 149 (worst)
- shot 2: 93% of pixels differ at draft frame 41 (worst); draft change spread over 1 frame, reference over 2; peak at 0.47 s in the draft, 0.03 s in the reference
- shot 3: 78% of pixels differ at draft frame 42 (worst)
- shot 6: 50% of pixels differ at draft frame 89 (worst)
- shot 5: 46% of pixels differ at draft frame 75 (worst); draft still 0% of frames, reference 25%
- shot 4: 45% of pixels differ at draft frame 74 (worst)
- shot 1: peak at 0.87 s in the draft, 0.03 s in the reference
```

Clip 09, before:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  pixels
1     0.00-5.00  54%/27%     0.03/0.87    4.43/4.33   3/5         9%
moving frames 81 reference, 40 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: draft still 73% of frames, reference 46%; motion starts at 0.87 s in the draft, 0.03 s in the reference
```

Clip 09, after:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  worst
1     0.00-5.00  54%/27%     0.03/0.87    4.43/4.33   3/5         35% f108
moving frames 81 reference, 40 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: draft mostly empty at frames 90-97 (16% of the frame filled, reference 67%); 35% of pixels differ at draft frame 108 (worst); draft still 73% of frames, reference 46%; motion starts at 0.87 s in the draft, 0.03 s in the reference
```

Clip 15, before:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  pixels
1     0.00-2.67  76%/89%     0.03/0.03    2.67/2.67   1/1         62%
2     2.67-3.47  82%/95%     0.03/0.03    0.5/0.6     1/4         8%
moving frames 79 reference, 92 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: middle frame differs on 62% of pixels
```

Clip 15, after:

```text
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  worst
1     0.00-2.67  76%/89%     0.03/0.03    2.67/2.67   1/1         74% f72
2     2.67-3.47  82%/95%     0.03/0.03    0.5/0.6     1/4         32% f99
moving frames 79 reference, 92 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: 74% of pixels differ at draft frame 72 (worst)
- shot 2: 32% of pixels differ at draft frame 99 (worst)
```

Looked at on the frames: on 09, frames 90-97 show a full wall in the reference and black with one corner of windows in
the draft. On 04, the high shares are real too: cards widen at different moments, and the last background is orange
in the reference and red in the draft. The six TASTE-6 exports got no mostly-empty note.

### Limits

- Grey only: two colours of the same brightness look alike.
- A strong gradient backdrop counts as filled.
- The limits were set on three clips and checked on six more exports.
- A stretch is measured inside one shot, and one full frame in the middle splits it.

Time taken: [detail.md](../benchmarks/detail.md). Scratch: git-ignored `.gg/detail-8/`.

## LOOK-25: sharp or blurred motion (2026-12-25)

`draft_look` with `elements` or `range` now says whether a reference's fast moves have sharp edges. Sharp drafts
`motion.blurSamples: 1`; blurred and unclear leave blur alone. A note says which, or that it was not read. Code:
`reference-edges.ts`.

### Method

1. Pick up to 8 moments (0.7 s each, spread over the film, never across a cut) with the fastest shapes.
2. Read them again at the source's frame rate (60 at most), up to 960 px wide. Repeated frames are dropped.
3. Measure how many pixels each moving side takes to go from 10% to 90% between shape and background colour.
4. Ratio = (width at speed - width at rest) / travel per frame. Our half-frame blur gives about 0.4 or more, sharp about 0.
5. Sharp: 5 or more moves in 3 or more moments, 85% under 0.1. Blurred: 3 or more moves, 60% over 0.15. Else unclear.

Two changes from the plan. Moments come from each shape's box in every frame, not its saved keys, which miss moves that
go back and forth. Shots that are not flat are read too: the flat-shot filter dropped most of clips 04 and 15, and each
edge already needs flat colour on both sides.

### TASTE-7 pairs

All three exports were checked by eye and are blurred. The limits were set on these six files.

| Clip        | Reference        | Our export   |
| ----------- | ---------------- | ------------ |
| 04 swatches | sharp (18 moves) | blurred (9)  |
| 09 windows  | sharp (13)       | blurred (16) |
| 15 letters  | sharp (8)        | blurred (13) |

None was unclear, and no blurred file was called sharp.

### The 17 kept clips

Whole clips, read once after the limits were fixed. Nothing was tuned to them.

| Answer  | Clips (moves read)                                                          |
| ------- | --------------------------------------------------------------------------- |
| Sharp   | 08 (10), 14 (31), 15 (28), 17 (9), 18 (10), 19 (7)                          |
| Blurred | 04 (10), 13 (16)                                                            |
| Unclear | 02 (26), 03 (85), 05 (25), 09 (57), 10 (8), 11 (5), 12 (10), 20 (0), 21 (7) |

Six were checked by eye at the measured edges, on full-size frames:

- 08, 18, 19: right. The measured edges are crisp.
- 17: the edges are crisp, but every reading is text typing on, not a shape moving.
- 04: wrong. The "blur" is mostly soft colour gradients in the artwork. Its 5 s excerpt above reads sharp.
- 13: not reliable. 7 of its 16 readings are gradients.

### Limits

- Gradients that move can read as blurred. That only leaves blur on, as before.
- Typed-on text counts as a sharp move, so a film with typed text and few other readable moves could be called sharp
  while its shapes are blurred. Not seen in this set.
- Half the kept clips are unclear: too few flat shapes, or mixed answers.

Time taken: [detail.md](../benchmarks/detail.md). Scratch: git-ignored `.gg/look-25/`.

## DETAIL-R3: items that overlap or spill out (2026-12-25)

**Recommendation: do not build this note.** DETAIL-9, the phase for it, was removed from the Roadmap on 2026-12-25.
Every method that caught the two TASTE-7 faults also nagged about overlaps made on purpose. The overlap is easy to measure; whether it was meant is not in the picture.

Two faults were looked for. Spill: something mostly inside an outline or panel crosses its edge. Collision: a later mark
hides part of some letters.

### What was tried

| Method | How it works                                                                       | Reference needed |
| ------ | ---------------------------------------------------------------------------------- | ---------------- |
| A      | Item boxes from the timeline, moved as the renderer moves them, sampled each frame | no               |
| B      | Every layer drawn alone, its solid pixels compared                                 | no               |
| C      | B, kept only if the two colours stay apart in the reference at that moment         | yes              |
| D      | A picks likely pairs, B confirms. Same answers as B on every shot scored with both | no               |
| E      | A, with C's reference check                                                        | yes              |

On the second set C was run on D's pairs, not B's, to save time. Layers are compared, not whole items: on clip 09 all four windows are one item, so the word stack sits "inside" it.

Skipped: full-frame backgrounds, shadows, layers of one item (collision only), followers and their leader, masked-off
parts, nearly clear items, under 4 frames, anything fully inside a panel, repeated items, and text on text. Three of
these were tested on their own: skipping repeats removed false notes on 09's wall of 156 copies; text on text would add
16 notes to clip 15 with A; A needed to look at outlines only, or it gave 5 false notes on clip 04.

### How it was scored

- Faults and quiet shots were marked by eye before any method was written. Unclear overlaps (clip 15's touching rows of
  letters, 09's playheads while windows grow) are left out of the counts.
- Settings were tuned on clips 09, 15 and 04, then frozen.
- First quiet set: six TASTE-6 shots and six small timelines rebuilt from overlaps in study clips 13, 14 and 17,
  including a word lock-up and a giant word behind other text. Words and art are our own.
- Second set, made after freezing and beyond the plan, as E was: four more deliberate overlaps (clips 14 and 16) and two planted faults (a line too
  long for its card, a ring over a title).

### Results with frozen settings

Each cell is found / missed / false, counted in notes the agent would read.

| Shots                                    | A         | B and D   | C         | E         |
| ---------------------------------------- | --------- | --------- | --------- | --------- |
| Clip 09, stack out of its window         | 1 / 0 / 0 | 1 / 0 / 0 | 0 / 1 / 0 | 0 / 1 / 0 |
| Clip 15, three rings over letters        | 3 / 0 / 0 | 3 / 0 / 0 | 3 / 0 / 0 | 3 / 0 / 0 |
| Clip 04, quiet                           | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 | 0 / 0 / 0 |
| Six TASTE-6 shots, quiet                 | 0 / 0 / 0 | 0 / 0 / 1 | 0 / 0 / 0 | 0 / 0 / 0 |
| Six rebuilt overlaps, quiet              | 0 / 0 / 0 | 0 / 0 / 5 | 0 / 0 / 0 | 0 / 0 / 0 |
| Four more overlaps, quiet                | 0 / 0 / 4 | 0 / 0 / 2 | 0 / 0 / 1 | 0 / 0 / 4 |
| Two planted faults                       | 1 / 1 / 0 | 1 / 1 / 1 | 0 / 2 / 0 | 0 / 2 / 0 |
| **All**                                  | 5 / 1 / 4 | 5 / 1 / 9 | 3 / 3 / 1 | 3 / 3 / 4 |
| Quiet shots with a false note, out of 17 | 4         | 6         | 1         | 3         |

By frame, on the frames marked:

| Method | Clip 09, 48-67 | Clip 15, all rings (5-79) | Quiet shots               |
| ------ | -------------- | ------------------------- | ------------------------- |
| A      | 19 of 20       | 120 of 120                | 213 false frames, 4 shots |
| B, D   | 17 of 20       | 120 of 120                | 221 false frames, 6 shots |
| C      | 0 of 20        | 103 of 120                | 44 false frames, 1 shot   |
| E      | 0 of 20        | 103 of 120                | 147 false frames, 3 shots |

Moving the stack inside, or the rings clear, silenced A and D. A second run of A, C, D and E gave the same counts. Hits on 09, 15 and the
noisy shots were checked on overlay pictures: the overlaps are real, they are just meant.

### Why no setting saves it

- A looked perfect at first. Building one of the same pictures with one text item per letter, instead of one for the
  word, turned it from silent to a note on every frame. Its first clean result was luck.
- With hindsight, 672 spill and 90 collision settings were tried for A, and 336 and 90 for D. None caught every fault
  and stayed quiet, for either half alone. Closest: all four collisions with one noisy shot.
- A ball resting on letters by design hides up to 40% of a text layer. The planted ring, a mistake, up to 47%. Both sit on
  top and stay for many frames.
- The reference helps with quiet but misses the owner's own example: on 09 words and outline are both pale grey, so
  their colours cannot be told apart. It also missed both planted faults; the card has no reference at all.
- Few real faults exist to learn from (two clips, two planted), so even the "found" side is weakly proven.

### If it is ever revisited

These are the settled answers, not a brief to build.

- **Where:** `render_draft`, once per draft. In the three TASTE-7 runs it was called once each, and it needs no
  reference. `edit_timeline` was called 4, 4 and 9 times, on half-built shots, and would repeat itself.
  `compare_reference` needs a reference, and only one of the three runs asked for `elements`.
- **Wording:** `Frames 51-67: item <id> reaches outside the outline in item <id>, up to 19%. Fine if meant.` and
  `Frames 39-79: item <id> covers part of the text in item <id>, up to 57%. Fine if meant.` Facts only, never an order.
- **Limit:** three notes, then `N more overlaps not listed.`
- **Reply length:** 158 characters on 09, 459 on 15, none on 04. `render_draft` replied with 202 to 207 characters in
  those runs, so 15 would more than triple it. A deliberate ball on a word also costs 459.
- **Time on clip 09** (`/bench`, 10 runs each): A 182 ms, D 5.48 s. Peak memory 116 MB and 1,288 MB. Scratch timings: B
  took over 98 s on one TASTE-6 shot, C about 61 s on clip 09.
- **What would change the answer:** the author saying what is meant. Other tools rely on that (below), but ummea does
  not ask the agent for reasons.

The agent already gets a free picture sheet with each draft, so it can look for itself. Whether it would notice these two
faults there was not tested.

### Can the agent fix clip 09 today?

Yes. Six versions were made with `edit_timeline`, exported, and looked at over frames 48-67.

| Version                                               | Result                                                   |
| ----------------------------------------------------- | -------------------------------------------------------- |
| As delivered                                          | Leaves the window                                        |
| Smaller stack, shorter travel                         | Stays inside, but loses the big cropped look             |
| Black cover with a window-shaped hole, over the stack | Cropped at the window like the reference                 |
| Same cover over a gradient background                 | Hides the background everywhere outside the hole         |
| Mask on the stack                                     | Still leaves: the mask travels with the stack            |
| Stack following a still item that has the mask        | Still leaves: a leader's mask does not cut its followers |

So the cover works only over one flat colour, and only with the stack and cover placed under the windows.

**Missing control:** a mask that stays still while its item moves. That would crop moving
words, pictures or lists in a window over any background, with one item. Added 2026-12-25 (GFX-19) as `maskStill` on a graphics item: the original full-size stack stays inside its window over frames 48-67, on a flat and on a gradient background.

### Outside sources

Found with `/steroids`, then weighed with `/research2` in decision mode. Read for ideas; no code was copied.

- [HyperFrames](https://github.com/heygen-com/hyperframes/blob/d006455cb08531e653f59422e09056450d7ed932/packages/cli/src/commands/layout-audit.browser.js#L1033-L1090)
  (Apache-2.0): flags content leaving its container and
  [text covering over 20%](https://github.com/heygen-com/hyperframes/blob/d006455cb08531e653f59422e09056450d7ed932/packages/cli/src/commands/layout-audit.browser.js#L1175-L1177)
  of other text. Authors mark the deliberate ones with `data-layout-allow-overlap`, `-overflow` or `-occlusion`.
- [Kinetograph](https://github.com/0xS4N4TG/kinetograph/blob/c7bb40eb9161ff5a22d3e50151483a8ffbfbf65b/packages/cli/src/lint.ts#L116-L198)
  (Apache-2.0): text on text only, over 25% of the smaller, skipping fades.
- [lark-slides](https://github.com/FradSer/dotclaude/blob/bd1eb896d15443036a9dfd8764a4c04f565a95d2/lark/skills/lark-slides/scripts/xml_text_overlap_lint.py#L1042-L1064)
  (MIT): 30% of the smaller, for slides, where overlap is rarely meant.
- [Viser](https://eprints.whiterose.ac.uk/id/eprint/230100/1/althomali2019.pdf) (Althomali, Kapfhammer and McMinn, 2019;
  a paper, idea only): boxes propose, pixels confirm, which is method D. Of 117 layout failures it disagreed with people
  on 28. Its base tool, [ReDeCheck](https://github.com/redecheck/redecheck/blob/master/LICENSE.txt), is MIT.

Searches turned up no project that infers intent. No new repository was added to the search index. Scratch: git-ignored
`.gg/detail-r3/`.

## DETAIL-R4: which visual faults code can spot (2026-12-26)

**Recommendation: build three small notes, leave four things to an agent's eyes, drop three.**

| Candidate                                     | Verdict      | Why                                                                              |
| --------------------------------------------- | ------------ | -------------------------------------------------------------------------------- |
| Visible corners on a curve                    | Build        | Found every marked fault. Fails the no-false-note rule set beforehand; see below |
| Part sticking out of a host that changes size | Build        | Found our clock hand, no false note. Only one real example, so weak proof        |
| Still while the reference moves               | Build        | No false note. Two real examples, both in the tuning half, so weak proof         |
| One-frame jump in place or size               | Agent's eyes | Finds the real one, but also 16 steps of a deliberate snap                       |
| One-frame jump in tone                        | Agent's eyes | Found f592, missed a planted one, and noted cuts in the reference itself         |
| Missing bounce                                | Agent's eyes | Missed the real one: the ball is too small for the tracker                       |
| The reference's own clock hand                | Agent's eyes | The tracker cannot see a white face on near-white ground                         |
| Item ending inside the frame edge             | Drop         | Missed both real faults, 7 false notes                                           |
| Stillness alone, no reference                 | Drop         | Noted 11 of 19 quiet shots                                                       |
| Ranking moments worth viewing at full size    | Drop         | No better than the evenly spaced sheet `render_draft` already sends              |

The corner note is the owner's call. By the rule fixed before scoring (no false note on a quiet shot) it fails: one quiet
shot got a note, and v3 got eight more outside the marked faults (one while tuning). Looked at again at full size, all
nine sit on corners that are really there, some faint, and were missed when marking. That second look came after the scores were known, so it is hindsight, not proof.

### How it was scored

- Faults and quiet shots were marked by eye on full-size frames and locked before any check was written. Doubtful cases
  are not counted.
- Faults: TASTE-8 v1, v3 and the timeline from before run 13, plus the reference's clock hand. Quiet: 19 shots,
  including DETAIL-R3's deliberate overlaps.
- Settings were tuned on frames 0-659 and nine quiet shots, frozen, then scored once on frames 660-1319, the other ten
  quiet shots, planted faults and 22 harmless twins. A second run gave the same counts.
- A note counts as found only if at least half of it falls inside the marked frames.
- The saved timelines, drawn with today's code, match the v1 and v3 exports: mean difference 0.37 to 1.22 of 255 on ten
  frames each.

### Results

Each cell is found / missed / false. "Quiet" is shots with a false note, twins included.

| Check                | Tuning half, real | Scoring half, real | Planted   | Quiet, tuning | Quiet, scoring |
| -------------------- | ----------------- | ------------------ | --------- | ------------- | -------------- |
| Corners              | 5 / 0 / 1         | 2 / 0 / 7          | 2 / 0 / 0 | 0 of 9        | 1 of 32        |
| Part outside host    | 1 / 0 / 0         | none to find, 0    | 2 / 0 / 0 | 0 of 9        | 0 of 32        |
| Still, reference     | 2 / 1 / 0         | none to find, 0    | 1 / 0 / 0 | not run       | 0 of 1         |
| Jump, place or size  | 0 / 0 / 1         | 1 / 0 / 16         | 3 / 0 / 0 | 0 of 9        | 2 of 32        |
| Jump, tone           | 1 / 0 / 0         | none to find, 0    | 1 / 1 / 0 | 0 of 9        | 1 of 32        |
| Missing bounce       | none to find, 0   | 0 / 1 / 0          | 2 / 0 / 0 | not run       | 0 of 5         |
| Reference clock hand | 0 / 1 / 0         | none to find       | none      | not run       | not run        |
| Ends inside edge     | 0 / 2 / 6         | none to find, 1    | 2 / 0 / 0 | 0 of 9        | 0 of 32        |
| Stillness alone      | 2 / 1 / 1         | none to find, 1    | not run   | 5 of 9        | 6 of 10        |

The still checks need a moving reference, so quiet shots without one could not be used for the first. Tone also gave
three false notes on the reference's own second half.

Ranking, as v3 faults covered by a fixed number of frames. "Even" is the average over every starting offset:

| Frames shown | Tuning half, of 6: ranked | Even | Scoring half, of 3: ranked | Even |
| ------------ | ------------------------- | ---- | -------------------------- | ---- |
| 6            | 3                         | 1.33 | 1                          | 0.67 |
| 12           | 3                         | 2.42 | 1                          | 1.35 |
| 24           | 5                         | 3.07 | 1                          | 2.07 |

Every hit, miss and false note was checked on pictures.

### The three to build

| Check             | Input                             | Where               | Works without a reference | Time per draft | Peak memory |
| ----------------- | --------------------------------- | ------------------- | ------------------------- | -------------- | ----------- |
| Corners           | Timeline                          | `render_draft`      | Yes                       | 135 ms         | 112 MB      |
| Part outside host | Timeline                          | `render_draft`      | Yes                       | 313 ms         | 115 MB      |
| Still, reference  | Frames of the draft and reference | `compare_reference` | No                        | 5.02 s         | 781 MB      |

Times are for the whole 55 s v3 video (`/bench`, 10 runs each). The still check was timed decoding both videos at
480x270 from scratch and holding them in memory; `compare_reference` may be able to share that work, which was not tested.

**Corners.** Five points in a row bend the same way, none by more than 40 degrees, and the straight pieces leave a smooth
curve by at least 0.6 px at export size. Real polygons and curves drawn with `smooth` stayed quiet.
`Frames 705-749: the outline of item <id> shows corners, up to 1.5 px off a smooth curve. Fine if meant.`

**Part outside host.** A part follows a closed shape or shares its centre, reaches over 10% past its edge only while that
shape changes size, and fits once it stops. This avoids the overlaps that sank DETAIL-R3.
`Frames 407-413: item <id> reaches outside item <id> while that one changes size; it fits afterwards. Fine if meant.`

**Still, reference.** Ours holds for at least 12 frames while the reference moves for at least half of them.
`Frames 424-446: nothing moves in ours; the reference keeps moving. Fine if meant.`

**Cap.** Three notes per check, largest first, then `N more not listed.` v3 as a whole gives 16 raw corner notes, because each layer
reports alone; notes for the same frames should be merged into one. Merging and the cap were not tested.

**2026-12-26, DETAIL-9: the corner note is built** (`packages/core/src/timeline-notes.ts`, shown by `render_draft`), with the
settings above unchanged.

- **Same findings:** before the cap it gives the same items, frames and sizes (to 0.1 px) as the trial version on v3 and on
  the other 44 saved timelines.
- **Merging:** the reason given above for the 16 notes is wrong. The trial version already gave one note per item, however
  many layers it has. The repeats are separate items over the same frames, such as three at 668-680. One item's layers
  share a note, separate items don't, so v3 still has 16.
- **Cap:** v3 lists 49-51 (23.7 px), 49-51 (15.9 px) and 0-48 (2.5 px), then `13 more not listed.` Those cover two of the
  four marked spots. The lanes at 524-564 (1.6 px) and the big heart at 705-749 (1.5 px) are left out, because size
  alone sets the order: a large corner on screen for three frames beats a smaller one that stays for 45. Drafting a
  range that holds only those frames would list them.
- **Added:** items turned in 3D or with depth are skipped, as their flat outline would give wrong pixels. It changed no
  note on the saved timelines.
- **Later the same day, the owner asked for the missed spots to be listed.** This replaces the merging and cap above. Items
  over exactly the same frames share a note, which names four at most. The cap is now twelve notes, then
  `Also at frames A-B, C-D.` v3's 16 findings give 11 notes, and all four marked spots are listed.

**2026-12-26, DETAIL-10: the host note is built** (same file, also shown by `render_draft`), with the settings above
unchanged.

- **Same findings:** the same parts, hosts and frames as the trial version on v3 and the other 67 saved timelines that
  could be read (six in DETAIL-R3's folder are empty). v3 gives two notes, both clock hands: 407-413 and 407-409. None of
  the 19 quiet shots gets one. The proof is still one real example plus planted ones.
- **Cap:** host notes come first and share the twelve with corner notes. On v3 that moves one corner note, at 1103, into
  `Also at frames`.
- **Added, a drafted range:** the check looks at all the time the two items share, so drafting only the growth still
  shows that the part fits later. Only frames in the range are reported.
- **Added, a host that never stands still again:** the note says `it fits before`, as `afterwards` would be false.
- **Added, 3D:** hosts and parts turned in 3D or with depth are skipped, as for corners. It changed no saved result.

**2026-12-26, DETAIL-11: the standing-still note is built** (`apps/desktop/src/bun/reference-compare.ts`, shown by
`compare_reference`), with the limits above unchanged. Three notes at most, longest first, then `N more not listed.`

| Clip                       | Trial check               | 96x54 frames, 3x3 px tiles | 480x270 frames, 16x15 px tiles (built) |
| -------------------------- | ------------------------- | -------------------------- | -------------------------------------- |
| v3                         | 424-446, 454-481          | 424-446, **458-481**       | 424-446, 454-481                       |
| Freeze planted at 840-866  | the same two, and 840-866 | v3's two, and 840-866      | the same two, and 840-866              |
| Twin, both hold, 1262-1280 | the same two              | v3's two                   | the same two                           |

- **Why not 96x54:** a tile there is nine pixels, too coarse for a limit of 0.5. One tile reads 0.56 at frame 457 (0.11 at
  480x270), which cuts the second hold short. FFmpeg 7.1 happened to give the right frames and the pinned 8.1.2 did not.
  The limit was not loosened to fit.
- **How it reads 480x270:** as a second output of the same FFmpeg run. FFmpeg does the subtracting and averaging, and only
  540 numbers per frame are kept. Against exact maths on 20 s of each video, the largest tile was at most 0.024 grey levels
  off and never on the other side of a limit.
- **Rate:** frames are read at the compare's own rate (up to 30 fps), not the trial's 24, so notes keep the draft's exact
  frames. The limits are in seconds: a 0.5 s hold, and the reference compared 1/6 s apart. Both rates gave the same frames.
- **635-659 is not noted**, rightly: a small dot still circles there.
- **Drafts:** v3 rendered as a 960x540 draft gives the same two notes as its export.
- **Still weak proof:** two real examples, from one film, that the limits were tuned on. Grain or compression flicker can
  hide a real hold.
- Time and memory: [benchmarks](../benchmarks/detail.md).

### Why the others fall short

- **Jumps:** the dot's 429 px jump lands on frame 1075. The finish line's three snaps look the same to code, and the
  reference makes them too.
- **Tone:** a planted panel step was missed because it was strong enough to pass for a cut.
- **Bounce:** the 0:47 ball is about 25 px wide, 0.033% of the frame; the tracker ignores anything under 0.05%.
  The first rule also looked for the wrong movement. The ball lands, rebounds 28 px, then lands again; it never passes
  its resting place, so TASTE-8's "below its resting point" is wrong. A rebound rule written afterwards (hindsight)
  does flag the ball when fed its position directly, and stayed quiet on the rest of the film, but it misses the planted
  overshoots. Both rules and tracking of small shapes would be needed.
- **Reference clock hand:** the hands also merge with the hub. Rebuilding the scene brings the fault into our timeline,
  where the host note does see it.
- **Stillness:** holds are normal. FFmpeg's `freezedetect` also misses small movers: it calls 635-659 frozen while a
  small orange dot still circles. That stretch was marked as a fault by mistake, so the still check's one miss is right.

### Limits

- One film and one style. Host has one real example, bounce and place jumps one each. Planted faults show that a check
  works, not that it holds elsewhere.
- The person marking already knew the TASTE-8 faults, and still missed several corners.
- Not tried: whether an agent acts well on these notes, or spots the "agent's eyes" faults on today's sheet.

### Outside sources

Found with `/steroids`, then weighed with `/research2` in decision mode. Read for ideas; no code was copied or adapted.
Licences were not confirmed (outside sites are blocked where this ran, so the licence files were not read), so check them before reusing any code. Commit ids
are the short ones the search tool gave; the links were not opened.

- [gg-framework](https://github.com/KenKaiii/gg-framework/blob/acb347de/packages/ggcoder/assets/motion/bin/motion-check.mjs#L15-L134):
  tells a lasting cut from a glitch; authors declare holds.
- [Gitruck/cli](https://github.com/Gitruck/cli/blob/4f744a6a/src/lib/qc.ts): fixed limits for freezes and short shots.
- [pixel2motion](https://github.com/nolangz/pixel2motion/blob/ac0077c4/scripts/svg_path_audit.py#L25): warns when a path
  turns over 8 degrees at a join. Also measures
  [overshoot](https://github.com/nolangz/pixel2motion/blob/ac0077c4/scripts/measure_motion.py#L93-L110) after peak speed.
- [motionmaxxing](https://github.com/Tejashmakwana/motionmaxxing/blob/8c8ec0f2/scripts/look.py#L136-L151): compares a
  frame with the middle value of its neighbours.

No project was found that checks a part against its host over time, or ends inside the frame edge. No repository was added
to the search index. Scratch: git-ignored `.gg/detail-r4/`.

## DETAIL-12: following one object (2026-12-27)

`trace_shape` takes `range` instead of `seconds`: it follows one object, picked by colour and area, on every frame of
an asset or the draft (`follow-object.ts`).

- **Why extend it:** it already took an asset, area, colour and tolerance, so `range` costs the agent about 350
  characters of tool text; a new tool would repeat all four. The list is 48,342 characters, ceiling now 48,500.
- **Why the ball was lost before:** the element tracker works on a 480 px picture and drops anything under 0.05% of the
  frame. It stays that way; loosening it would add noise to every `draft_look`.
- **When unsure it says so:** frames shared with another object of the same colour count as not found. It picks up again
  only on one clear fit by size and direction, and asks for a look. Two alike objects that bump and turn back can still
  be swapped.

### Against the known ball

Heights against `ball.py` in px of 1080, frames 1147-1212, scratch script `.gg/detail-12/truth.ts`:

| Video   | Landings         | Largest gap | Not found                   |
| ------- | ---------------- | ----------- | --------------------------- |
| Clip 08 | 1166, 1175, 1181 | 0.65 px     | 1147 (ball not yet in view) |
| v5      | 1166, 1175, 1181 | 0.65 px     | none                        |

### Two agent runs

Model `claude-opus-5-5`, a fresh project each, uncommitted code on 3169c61, no paid images. Briefs, whole:

- **Bounce:** "Make a short video: an orange ball pops out of the top of a mountain and lands. Make it bounce just like
  the ball that comes out of the striped mountain in reference.mp4."
- **Heart:** "Draw one large red heart that fills most of the frame, with clean, smooth edges. Let it beat gently."

| Run    | Turns, build + check | Build | Check | List price          | Measured?                     | Shapes                              |
| ------ | -------------------- | ----- | ----- | ------------------- | ----------------------------- | ----------------------------------- |
| Bounce | 18 + 3               | 114 s | 31 s  | $1.47 (0.91 + 0.56) | Yes: the clip, then its draft | Ellipse ball, straight lines        |
| Heart  | 10 + 2               | 83 s  | 29 s  | $0.90 (0.42 + 0.48) | No movement to copy           | Two circles and a square turned 45° |

- **Bounce:** it chose `range` unprompted, found the ball on its second try (the first area missed it), copied the
  heights as keys and followed its own draft. The export is within 0.8 px of the clip from f1148 to f1196, with the same
  landings. The self-check removed stray dots at the stripe ends; the agent's own export was older than that fix, so
  it was exported again before measuring.
- **Heart:** the first try was a smooth curve and came out lumpy. The agent saw that and rebuilt it from circles, without
  opening the craft doc, so this doesn't show the new advice works. The joins are smooth at 4x zoom; the right circle
  sits about 1 px too far in.
- **Changed after the runs:** a landing 2 to 5 frames before the range ends is now named. The bounce run's draft reading
  had left out its last landing for that reason.
- One run each, one model. `view_frames` was quick on these short drafts, so its slow full-draft render didn't come up.

## Limits

One template and one rebuild. Swatches in the scratch match were typed in, not measured. The frame
check covered 12 moments, not every element. No sub-agent was run.
