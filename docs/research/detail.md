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
  gives the number left out.

## Limits

One template and one rebuild. Swatches in the scratch match were typed in, not measured. The frame
check covered 12 moments, not every element. No sub-agent was run.
