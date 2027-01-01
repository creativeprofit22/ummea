# One way to read any video (DETAIL-R5)

Decision research, 2026-12-29, on commit 01ffc5d. Built since: phases 1 (READ-1), 2 (CUT-1), 3 (READ-2) and 4 (READ-3), results below. Trials, marks and frames: git-ignored `.gg/runs/detail-r5/`.

## Decision

1. **Use one fixed set of questions for every video**, in six blocks: film, scene, element, group, sound, left over. Skip a block that does not apply, and say so.
2. **Let the model look first, and let code measure what the eye misses.** From close frame sheets, a helper that knew nothing about the clips got 64 of 69 marked facts right. Today's code got 3 right, 12 wrong and left 54 unread.
3. **Measure four things in code:** cuts, the speed curve, small drift after landing, and colour or ground that changes in place. Looking missed plain cuts between similar scenes, a 1.5% drift and flashes 0.1 s apart.
4. **Every answer says where it came from** (`measured`, `seen` or `not read`), the time, the place and how sure it is. `not read` is always written down.
5. **Nobody can yet say whether sound and picture match.** Report the beats, make no claim.

All of this is advice to the agent, never a score or a gate.

## The questions

Shape borrowed from uimaxxxing's single image prompt template: fixed blocks, filled in per case.
"Looking" is the model on close frames. "New code" worked in a trial and is not in the app. Counts are marked facts, except where a row names a separate trial. One example is always low.

### Film (whole video)

| Id  | Question                                                                           | Who answers                                                                                                             | How sure                                               |
| --- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| F1  | Structure: which kinds of scene, in what order or pattern?                         | Looking                                                                                                                 | High, 5 of 5                                           |
| F2  | Pacing: how long do scenes last, where does it speed up or rest?                   | Looking for the shape of it; new code for lengths, once the cut finder is fixed. Today `measureReference`               | Medium: looking 2 of 3, new code 1 of 3                |
| F3  | Joins: plain cut, or is something carried through (shape, movement, zoom, colour)? | New code for the time of a cut; looking for what is carried. Today FFmpeg `scene` with `findGradual`, or `analyseVideo` | Medium: looking 4 of 5, but 0 of 3 on the owner's cuts |
| F4  | Contrast: what is set against its opposite?                                        | Looking                                                                                                                 | High, 4 of 4                                           |
| F5  | Returns: which shapes, colours, movements or layouts come back?                    | Looking                                                                                                                 | High, 5 of 5                                           |

### Scene

| Id  | Question                                                          | Who answers                                                              | How sure                                                                 |
| --- | ----------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------ |
| S1  | Ground: what is behind everything, does it move or change colour? | New code for change; looking for what it is                              | High: code 7 of 7 held-back tries, looking 3 of 3                        |
| S2  | View: pan, push, pull back, orbit, tilt?                          | Existing `cameraMoves` for flat pan and zoom; looking for orbit and tilt | Medium: code read 04's zooms, missed both moves in depth; looking 3 of 3 |
| S3  | Depth and focus: what is near, is any part soft?                  | Looking                                                                  | Medium, 2 of 2                                                           |
| S4  | Eye: what do you look at first, and why?                          | Looking                                                                  | Low: answered every time, but nothing was marked to check it             |

### Element

| Id  | Question                                                        | Who answers                                                              | How sure                                                               |
| --- | --------------------------------------------------------------- | ------------------------------------------------------------------------ | ---------------------------------------------------------------------- |
| E1  | What is it?                                                     | Looking; `trackElements` for the box and colour of flat shapes           | Medium, 2 of 2                                                         |
| E2  | Path, with turning points?                                      | Looking; new code splits one track into its moves. Today `trackElements` | Medium: looking 2 of 2, code 1 clip                                    |
| E3  | Speed curve: slow, fast, sudden stop, overshoot?                | New code. Today `fitEasing`                                              | High on known curves, medium on real clips                             |
| E4  | Turn: flat, or in depth?                                        | Looking; today's flat angle reading only suits plain shapes              | High, 4 of 4                                                           |
| E5  | Size: does it grow or shrink?                                   | New code for small changes; looking for large ones                       | High for code, 3 of 3                                                  |
| E6  | Blur from movement?                                             | Looking; existing `measureEdges` only for clearly sharp films            | Low: `measureEdges` was right on 08 and "unclear" on the other four    |
| E7  | Colour flow: does colour travel through it while it stays put?  | New code says yes or no; looking says where                              | Medium: right yes or no on 7 of 7 held-back tries, place too wide on 3 |
| E8  | Light: glow, source, highlight, shadow; does it move or spread? | Looking                                                                  | High, 5 of 5                                                           |
| E9  | Surface: bend, warp, texture?                                   | Looking; existing `reference-surface.ts` for stroke width and grain      | High for bend, 4 of 4; texture low                                     |
| E10 | After landing: what still moves?                                | New code for drift; looking for the rest                                 | High for drift, 5 of 5 held-back tries; looking 1 of 2                 |

### Group, sound, left over

| Id  | Question                                                                                        | Who answers                                                       | How sure                                            |
| --- | ----------------------------------------------------------------------------------------------- | ----------------------------------------------------------------- | --------------------------------------------------- |
| G1  | How many, in what order, how far apart in time and space, does size or fade change across them? | Looking. `motionTiming` gives only one middle gap                 | High for count and order, 8 of 8; exact gaps medium |
| A1  | Do cuts, starts and landings fall on beats or hits?                                             | Nobody yet. `analyseMusic` and `detectBeats` read the sound alone | Not known                                           |
| L   | What changes that none of the above covers? Say it in plain words, with time and place          | Looking                                                           | High, 5 of 5                                        |

## What happens to an unknown pattern

**It is reported, never dropped.** L is asked for every scene, and "nothing further seen" must be written out. A pattern that fits no question is described in plain words with its time and place, not forced into the nearest name. Two examples from the trial: "each line folds into a V at the ball" (08) and "the picture behaves like another letter, locked to the same warp" (09).

Code does the same in its own way:

- A curve that fits none of the six easing names is shown with its misfit, not just the nearest name.
- Anything code cannot read is listed as `not read`.

**A code-made list of unexplained movement was tried and is not recommended.** It found 21's particle stream. It missed the marked leftover on the other four clips: the bending finish lines (08), the light leak (04), the warping type (09) and the window trails (20). On 09 it flagged 46% of all frames.

## The test

| Clip | What it is                                                               | Use                  |
| ---- | ------------------------------------------------------------------------ | -------------------- |
| 21   | Words and product shots, 3D, light                                       | Shaped the questions |
| 08   | Flat graphics, one 55 s take                                             | Shaped the questions |
| 04   | Photographs of people with coloured light, phones, word cards            | Held back            |
| 09   | 3D objects, line drawing, warped type                                    | Held back            |
| 20   | 12 s of flat graphics; the owner's example of sound and picture together | Held back            |

All five have real sound; 04 and 09 have a steady musical beat (115 and 136 a minute, as read by our code). The facts were written down and sealed before any reader's output was opened. Questions and settings were sealed before the held-back clips ran, once. One helper per clip saw only frames and questions. The TASTE-10 exports, whose true values are known, checked the measurements.

### Right, wrong, unread

| Clip    | Facts  | Today's code                     | New code (tried on)                   | Looking               |
| ------- | ------ | -------------------------------- | ------------------------------------- | --------------------- |
| 21      | 20     | 0 right, 3 wrong, 17 unread      | 7 right, 2 wrong (9)                  | 17 right, 3 wrong     |
| 08      | 11     | 1 right, 3 wrong, 7 unread       | 2 right, 4 wrong (6)                  | 11 right              |
| 04      | 13     | 2 right, 11 unread               | 3 right, 3 wrong, 1 unread (7)        | 12 right, 1 wrong     |
| 09      | 12     | 2 wrong, 10 unread               | 1 right, 2 wrong (3)                  | 11 right, 1 wrong     |
| 20      | 13     | 4 wrong, 9 unread                | 3 right, 3 wrong (6)                  | 13 right              |
| **All** | **69** | **3 right, 12 wrong, 54 unread** | **16 right, 14 wrong, 1 unread (31)** | **64 right, 5 wrong** |

Each cell below reads: today's code, new code, looking. ✓ right, ✗ wrong, · unread, – not tried. A comma separates two facts. Empty: nothing marked. A1 is under "Sound".

| Question | 21           | 08           | 04    | 09           | 20           |
| -------- | ------------ | ------------ | ----- | ------------ | ------------ |
| F1       | · – ✓        | · – ✓        | · – ✓ | · – ✓        | · – ✓        |
| F2       | ✗ ✓ ✓        |              | ✓ ✗ ✗ |              | ✗ ✗ ✓        |
| F3       | · – ✓        | · – ✓        | · – ✓ | · – ✗        | ✗ ✗ ✓        |
| F4       | · – ✓        |              | · – ✓ | · – ✓        | · – ✓        |
| F5       | · – ✓        | · – ✓        | · – ✓ | · – ✓        | · – ✓        |
| S1       | · ✓ ✓        |              | · – ✓ |              | · ✓ ✓        |
| S2       | · – ✓        |              |       | · – ✓        | ✗ – ✓        |
| S3       | · ✓ ✓        |              |       | · – ✓        |              |
| S4       |              |              |       |              |              |
| E1       |              | ✓ – ✓        | · – ✓ |              |              |
| E2       | · – ✓        | ✗ ✓ ✓        |       |              |              |
| E3       | ✗ – ✗        | ✗ ✓ ✓        |       |              |              |
| E4       | · ✗ ✓, · – ✓ |              |       | · – ✓        | · – ✓        |
| E5       | ✗ ✓ ✗        |              | ✓ ✓ ✓ |              | ✗ ✓ ✓        |
| E6       |              |              |       |              |              |
| E7       | · ✓ ✓        |              | · ✓ ✓ |              |              |
| E8       | · – ✓        | · ✗ ✓        | · ✗ ✓ | · ✓ ✓        | · – ✓        |
| E9       | · – ✓        | · – ✓        |       | ✗ – ✓, ✗ – ✓ |              |
| E10      | · ✓ ✗        |              | · ✓ ✓ |              |              |
| G1       | · ✗ ✓, · – ✓ | · ✗ ✓, ✗ ✗ ✓ | · · ✓ | · ✗ ✓        | · ✓ ✓, · – ✓ |
| L        | · ✓ ✓        | · ✗ ✓        | · ✗ ✓ | · ✗ ✓        | · ✗ ✓        |

**The five misses by looking**, each checked on frames:

- 21, E3: the window is cut while still on screen; the helper said it leaves.
- 21, E5 and E10: the formed logo shrinks 1.5%; the helper said it holds still.
- 04, F2: colour flashes 0.1 s apart were read as 0.2 to 0.4 s, because the sheet showed 5 frames a second.
- 09, F3: the spinning coin that becomes a frame was not listed as a join.

So looking fails on what is small, or faster than the frames it is given.

### Cuts

Right out of all hard cuts, then false cuts. A cut counts within 0.1 s. Marks inside a carried join (0.25 s either side) or on a swap of the foreground alone are left out, not counted as false.

| Clip         | `draft_look` today | Measure tool today | New method            |
| ------------ | ------------------ | ------------------ | --------------------- |
| 21           | 4 of 20, 6 false   | 5 of 20, 5 false   | **18 of 20, 1 false** |
| 08 (no cuts) | 0 false            | 0 false            | 0 false               |
| 04           | 37 of 51, 6 false  | 47 of 51, 6 false  | 48 of 51, 4 false     |
| 09           | 4 of 13, 16 false  | 7 of 13, 25 false  | 12 of 13, 8 false     |
| 20 (no cuts) | 6 false            | 12 false           | **17 false**          |

**The three missed cuts in 21**, all plain cuts between similar scenes:

| Cut                                      | Both finders today | New method | Looking                  |
| ---------------------------------------- | ------------------ | ---------- | ------------------------ |
| `screen` f103, 20.7 s, window to words   | Missed             | Found      | Called a carried join    |
| `screen` f127, 21.5 s, words to icons    | Missed             | Found      | Called a quick pull-back |
| `ring` f53, 66.6 s, ring to a small line | Missed             | Found      | Called a carried join    |

- **How it works:** cut each small frame into blocks and look for every block in the next frame, both ways. A cut is where almost nothing is found again. A second rule catches plain colour flashes; it was added knowing that 04 has them.
- **Unsolved:** animation that holds each drawing for two or three frames looks like many cuts. Tried afterwards, so hindsight: dropping repeated frames took 09 from 8 false to 2 and 20 from 17 to 12, but took 04 from 48 right to 33.
- **Joins are still mixed in:** the new method also marked 7 of 08's 22 carried joins, so its shot lengths were wrong there, and off on 04, 09 and 20.
- **Some of today's misses are early, not absent:** `findGradual` samples 4 frames a second or fewer and reported several of 21's cuts 0.13 to 0.19 s early.

### Measurements

| Trial                       | Result                                                                                                                                                                           |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Speed curve, known curves   | The six names were always right, with misfit up to 0.004. Four curves outside the list always got a wrong name, but misfit was 0.068 or more, so misfit exposes them             |
| Speed curve, real clips     | On 08 the dot's run, give-back, push and recoil came out as separate moves; today's reader gives one "back-out" over 4.4 s. On 20 a card overshoots, dips and settles, as marked |
| After landing               | 21's logo: -1.51% (owner's check: about -1.5%). A still rebuild: 0.01%. Held-back: 5 of 5 right, including 04's billboard at -4.9%                                               |
| Colour flow                 | Held-back: yes or no right 7 of 7. In three the area was too wide, close to the whole frame. One false alarm on 08                                                               |
| Ground change               | Held-back: 7 of 7 right. On 08, soft shadows gave a false alarm                                                                                                                  |
| Focus                       | Right on 21 twice and on one rebuild; missed 21 at 7.2 s. Held-back clips had no soft focus, only six even frames, all right                                                     |
| Turn in depth, from corners | Failed twice: called 08's flat belt tilted and lost 21's phones                                                                                                                  |
| Group order                 | Failed twice: no order found on known groups, though 20's three cards came out right                                                                                             |

### Sound

Every event was compared with 400 shifted copies of itself, so luck shows.

- 21, 08, 04 and 09: no match shown. 20: only 2 beats found, too few to say.
- Loudness against movement was strongest on 20 (0.42, picture leading by about 0.12 s), but missed the limit set beforehand (p 0.037 against 0.02).
- The owner says 20 matches, so the reader failed there, not the video.
- Hits come about six a second, so nearly any moment "lands on" one: 90% of 04's cuts did, against 84% by luck; 69% of 09's, against 80%.

### The owner's confirmed points

| Point                                                | Looking                     | Code trial       |
| ---------------------------------------------------- | --------------------------- | ---------------- |
| `logo` 0.13 fine soft streaks, glowing word          | Right                       | –                |
| `logo` 0.97 one dense swarm                          | Right                       | Movement flagged |
| `logo` 1.87 name finishes near f55, more moves after | Right                       | –                |
| `logo` 1.87 last grains go at about 2 s              | Right                       | –                |
| `logo` 1.87 shrinks about 1.5%                       | **Missed**                  | **Right**        |
| `screen` 0.27 space round the card's corner          | Right                       | –                |
| `screen` 1.03 grey line fades in left to right       | Right                       | –                |
| `screen` 1.03 blue and purple glow on the cards      | Right                       | –                |
| `screen` 1.03 card icons larger than ours            | Needs our version beside it | –                |
| `screen` 2.67 small icons are clear                  | Not mentioned               | –                |
| `screen` 3.40 window speeds up, cut while on screen  | **Missed the cut**          | **Cut found**    |
| `screen` 3.84 wall bends like a drum                 | Right                       | –                |
| `screen` 4.34 icons are detailed                     | Right                       | –                |
| `screen` 4.34 icons turn while orbiting              | Right                       | –                |
| `ring` 0.00 curved words large enough to read        | Not mentioned               | –                |
| `ring` 0.00 band runs red, purple, blue              | Right                       | –                |
| `ring` 0.63 line heavier than ours                   | Needs our version beside it | –                |
| `ring` 0.63 same idea, own words                     | Needs our version beside it | –                |
| `ring` 0.63 letters keep turning                     | Right                       | –                |
| `ring` 0.93 brightest part 2.2 times the dimmest     | Not mentioned               | –                |
| `ring` 1.63 light circles after the ring closes      | Right                       | –                |
| `ring` 2.10 last ground's colours move               | Not in its close frames     | **Right**        |

Of 22 points: looking 13 right, 2 missed, 4 not read, 3 need a comparison. Of the five "corrected" points, looking gave the corrected reading on four; the fifth compares text size with ours.

## Outside code

Commits come from the local index. **Licence files could not be opened** (the network blocks GitHub), so a licence is quoted from a file header or marked unverified.

| Code                                                                                                                                                       | Licence                                  | Worth using?                                                                                                                                                           |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [PySceneDetect `adaptive_detector.py`](https://github.com/Breakthrough/PySceneDetect/blob/a97339ad/scenedetect/detectors/adaptive_detector.py) at a97339ad | BSD 3-Clause, by file header             | The idea, yes: judge a frame against its neighbours, not a fixed number. A few lines of plain arithmetic in TypeScript. Alone it found at most 1 of the owner's 3 cuts |
| [onetake `analyze_ref.py`](https://github.com/feitangyuan/onetake/blob/10ca725e/scripts/analyze_ref.py) at 10ca725e                                        | PolyForm Noncommercial, by file header   | Ideas only, no code: time to 80% of a move, smear along its direction                                                                                                  |
| [cinetic `study.py`](https://github.com/Leonxlnx/cinetic/blob/07e41b24/skills/cinetic-studio/scripts/study.py) at 07e41b24                                 | Unverified                               | Idea only: trust a fit when its points are spread out. It needs OpenCV; our own `fitSimilarity` already does the maths in TypeScript                                   |
| [motionmaxxing `look.py`](https://github.com/Tejashmakwana/motionmaxxing/blob/8c8ec0f2/scripts/look.py) at 8c8ec0f2                                        | Unverified                               | Idea only: list what was detected but not explained                                                                                                                    |
| [MotionVectorization](https://github.com/sxzhang25/MotionVectorization-ProgramTransformation/tree/8d921892) at 8d921892                                    | MIT in our earlier research, not re-read | No: needs PyTorch and a trained model, so it cannot become TypeScript                                                                                                  |
| [openmotion `track_motion.py`](https://github.com/nexu-io/openmotion/blob/899e28d6/library/design/skills/ui-animation/scripts/track_motion.py) at 899e28d6 | Unverified                               | No: one object on a still ground, which `follow-object.ts` covers                                                                                                      |

The block-matching cut finder and the reading of colour flow are our own trials. Two GitHub searches for more found nothing, and no repository was added.

**Where good projects disagree:** finding cuts.

| Approach                                                                                                                                                               | Wins when              | Fails when                                                      |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- | --------------------------------------------------------------- |
| Fixed limit: [PySceneDetect's content detector](https://github.com/Breakthrough/PySceneDetect/blob/a97339ad/scenedetect/detectors/content_detector.py), and ours today | Scenes differ strongly | Neighbouring scenes share a ground, as in 21                    |
| Against the neighbours: its adaptive detector                                                                                                                          | One shot moves fast    | Cuts come close together: on 21 our version found 8 to 14 of 20 |

**Pattern library:** "Let the reliable part decide" fits: code decides cuts and small drift, looking decides meaning. "Turn opinion into a measured gap" gave the test its known rebuilds and shifted copies. A `draft` line for "Worked in" on the first card: reading video, small changes measured and meaning seen. Save with /unbox2 learn.

## Recommended build phases

In this order. Sizes are estimates. Each fixes a gap seen on at least two clips.

| Phase                                                                                                                                                                                                                                                           | Files                                                                                                                        | Size                             | Effect on reply length                                                                                                                                                               |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **1. Close frame sheets and the questions.** `view_frames` returns one sheet of many frames for a stretch of an asset. The questions become a craft doc. Without this, looking will not reach the result above: today it gives 6 single frames a call, 20 a run | `frame-tools.ts`, `read-tools.ts`, new `docs/craft/reading-a-video.md`, `prompt.ts`, tests                                   | Medium, about 200 lines          | No extra text by default, one image per sheet. The doc is about 2,100 characters, only when opened. The new option must replace old tool text: the list is close to its 48,500 limit |
| **2. Cut finder.** Block matching for `draft_look`, `compare_reference` and the measure tool. Must first solve held drawings: aim for 20 with no more false cuts than today and 04 no worse                                                                     | New `reference-cuts.ts`, `reference.ts`, `analyse.ts`, `media-cache.ts` (its `sourceHash`), tests; raise `REFERENCE_VERSION` | Medium, about 250 lines          | About 6 characters per extra cut: under 100 on 21. More shots also share the same 28,000 for shapes                                                                                  |
| **3. What changes in place.** For a chosen range: drift after landing, colour flow, ground change. Also a `not read` line                                                                                                                                       | New `reference-still.ts`, `reference-range.ts`, `reference-tools.ts`, reusing `fitSimilarity`; tests                         | Medium, about 250 lines          | About 160 characters, only with `range`. The `not read` line adds about 60 by default                                                                                                |
| **4. True speed curves.** Split a track into its moves; give time to 20, 50 and 80% and the misfit                                                                                                                                                              | `reference-element-motion.ts`, `reference-elements.ts`, `reference-tools.ts`, tests; raise `REFERENCE_VERSION`               | Small to medium, about 150 lines | 32 characters per move. On every move that is 23,000 to 78,000 per clip, so only with `range`, inside the 28,000 limit                                                               |

**Not recommended now:** code for turn in depth, group order, focus or unexplained movement, and any claim that sound matches picture. Try sound again when a reader can tell strong hits from weak ones, with shifted copies as the test.

## READ-1 result (2026-12-31)

`view_frames` sheets take a `range`: up to 30 timed frames in one image, every frame of about a second. The questions are `docs/craft/reading-a-video.md`.

One run of the app's agent on clip 10 (new to it, $0.27): it opened the doc and used six ranged sheets. Of 30 facts written down beforehand, 23 right, 5 partly, 2 missed or wrong. It looked at 10 s per sheet and never at a single second, so it took a closing crop for a hard cut and left easing `not read`. One clip and one run show that it works, not how much better it reads. Kept in git-ignored `.gg/runs/read-1/`.

## READ-2 result (2026-12-31)

With a `range`, `draft_look` lists `inPlace` (drift, colour, background) and `notRead`; `compare_reference` words the differences. They are notes and do not measure taste. The maths is new (the trial code was gone): `reference-still.ts`.

**How it was checked:** 9 stretches of 21, 04 and 08 to tune on (3 more were looked at without marks); 17 from ten other clips, plus 21 again, held back. Marks were written first, settings then locked, and the held-back set run once.

| Held-back marks      | Found | Said `not read` | Missed in silence | False alarms                     |
| -------------------- | ----- | --------------- | ----------------- | -------------------------------- |
| Drift, 3             | 1     | 1               | 1                 | 2 of 13 stretches marked as none |
| Colour travelling, 2 | 1     | 1               | 0                 | 0 of 12                          |
| Background, 5        | 5     | 0               | 0                 | 0 of 9                           |

- **Hits:** 05's poster grows 1% (9.9 s); 21's "supercharge" colours run right (34.9 s) on a softly shifting ground; the grounds of 20 (0.45 s), 07 (11 s and 3.5 s) and 19 (8.5 s, second colour step only: the first looked like a cut).
- **Missed:** 21's sentence sinks 3 permille while it settles (34.9 s).
- **Not read, and said so:** 13's "And" (49.2 s) and 21's "Introducing" (48.3 s) change size too fast.
- **False drift:** 05 at 47.6 s (a still letter grouped with a picture still sliding in) and 19 at 8.7 s (a label starting to leave).
- **Unclear beforehand, not counted:** 13's red ground was reported darkening by 13 levels (54.1 s).
- **Hindsight:** a late start and a settling tail now go to `notRead`. That removed both false drifts and the silent miss, but was not tested on new clips.

**Still copies:** one frame of each of the 26 stretches, held plain, with grain and heavily compressed: 0 false alarms in 78 (held-back, first run: 0 in 51). The same frames shrunk 1.5% under grain: found 26 of 26, read as 1.1 to 1.5%.

**Tuning set:** 21's logo reads -2.9% over 15.45-16.2 s, where its left edge moved about 2% from 15.6 s on; the 1.5% above probably covers a shorter part. Soft shadows on 08 no longer read as a background change. The reader also found 08's slowly sliding "Achievements" label, which the marks had missed.

**Limits:** few real drifts were held back, all marked by a model's eye. Drift under 1.3 permille of the long side is not seen. Things that touch are read as one. Filmed or full pictures give `no clear background`. Kept in git-ignored `.gg/runs/read-2/`.

**Cost:** tool list 48,780 to 48,940 characters. Without a range each reply grows by the one `not read` line, about 80 characters. `REFERENCE_VERSION` stays 20 and the source hash is unchanged: only range reads changed, and those are not cached.

## Limits

- **Five clips cannot prove "any video".** Not tried: filmed footage that moves (04's people are still photographs), talking heads, hand-drawn character animation, screen recordings, long films.
- **The marks are by eye, by one model, which also judged the answers.** The helpers were a model too, so shared blind spots would not show. 64 of 69 is a guide, not a success rate.
- **Clips 21 and 08 were already known**, and the questions were shaped on them.
- **Most marks are things that can be seen.** That favours looking over code.
- **The helpers had closer frames than the app's agent gets today.** The app's agent itself was not run in this study.
- **One mark was loosely worded:** 21's title turns flat, not in depth. The helper had it right.

## READ-3 result (2026-12-31)

With a `range`, `draft_look` lists each shape's separate `moves`: distance, `reach` (share of its time used at 20, 50 and 80% of its distance), the nearest easing and its `misfit`, `cut`, and `frames` when there are too few. Notes only. The maths is new (the trial code was gone): `reference-moves.ts`.

**Known curves.** Stated tolerance: `reach` within 5 points, misfit 0.03 or less for named easings and 0.07 or more for others.

- In memory, whole pixels: all six names right at three sizes and speeds, reach within 5 points.
- In one real ummea render, read from the video file: the five names ummea can draw, all right within 5 points. `cubicBezier(0.3,0,0.8,0.15)` also within 5, shown as unusual (0.13).
- **5 points is too tight for very soft ends.** `cubicBezier(0.16,1,0.3,1)` and `cubicBezier(0.7,0,0.84,0)` move under half a pixel for up to a fifth of their time, so they read short by up to 10 points; the tests state 10 for those two. Their misfit still shows them as unusual.

**Real clips.** Tuned on 08 and 21. Marks for 20 and 18 were written first, settings then locked, and those two run once.

| Move                               | Marked                                     | Read                                              | Result                             |
| ---------------------------------- | ------------------------------------------ | ------------------------------------------------- | ---------------------------------- |
| 08's dot, 31.2-33.8 s (tuning)     | Run, give-back, push, recoil, push, return | The same moves; places right on six guided frames | Right                              |
| 21's window, 20.0-20.75 s (tuning) | Half way at about 85% of its time, cut     | Its cards and lines: half way at 80-89%, `cut`    | Window itself not followed cleanly |
| 18's dot, 12.6-14.05 s, long curve | 46/73/91, cut at the end                   | 46/73/91, `cut` at the end                        | Right                              |
| 18's dot shrinking, same stretch   | Width 87 to 39, still shrinking            | Same amount, but no `cut`                         | Partly                             |
| 18's dot gliding back, 8.1 s       | 17/31/51, ends about 9.1 s                 | 16/28/45, ends 9.25 s                             | Partly: ends 0.15 s late           |
| 18's dot growing, 7.9 s            | Width 67 to 118                            | Second part only                                  | Partly                             |
| 18's dash, 7.94 s                  | 309 to 866, most of it in one frame        | Two shapes, each `cut`                            | Missed: too far for the tracker    |
| 20's first card, 0.2 s             | Grows, 7% too far, settles                 | Pieces of its gradient                            | Missed: not a flat colour          |

- 18's glide was also right by eye at 20, 50 and 80% on frames.
- **Changed after the locked run**, for faults found by the new tests: a landing that wobbles by half a pixel now ends where it lands, and a sharp turn keeps its peak. The marked moves read the same afterwards; some small shapes changed.

**Limits:** it can only time what the tracker follows. Gradients, a jump of more than a quarter of the frame in one frame, and shapes that touch or pass close by give pieces or moves that did not happen. A spring with its own overshoot reads as a run and a give-back, not as one easing. Kept in git-ignored `.gg/runs/read-3/`.

**Cost:** tool list 49,025 to 49,148 characters (limit 60,000). Moves use only the room shapes leave inside the same 28,000; the fullest stretch tried (21, 18.5-20.4 s) came to 27,907. Without a range nothing is added. `REFERENCE_VERSION` is 21, so each reference is measured once more.

## ARC-2 result (2027-01-01): a draft's activity beside its plan

**Kept.** `measure` on a draft whose sequence has a plan adds one line per part: cut rate, loudness and movement beside the planned energy, and whether activity rises, falls or stays level. Advice only; no score. Code: `plan-energy.ts`. Method from diffusion-studio-2 (`emotion_edit.py`, `emotion-rules.ts` at 9186df4), with each reading scaled to the video's own range instead of its fixed short-video scales.

**Trial.** Parts and moves were written down from frames every 0.25 s and a sound level trace before `measure` was run, with the removal rule fixed first.

| Video                                          | Clear moves | Matched | Unclear moves (both noted as level) |
| ---------------------------------------------- | ----------- | ------- | ----------------------------------- |
| Harrow Bay (16 s, drawn graphics, song)        | 3           | 3       | 0                                   |
| Reference clip 04 (52.8 s, photos and screens) | 6           | 6       | 2, read as level                    |

**Limits**

- One model wrote the notes and the code, and could not hear the sound. Two videos are a check, not a success rate.
- Single readings can mislead where the joined direction does not. In 04 the quick sliding colour cards read as less movement than the part before (2.4 against 5.7), since frame pairs across a cut are left out; the cut rate carried the rise.
- Loudness barely helped: 04 is evenly loud, and Harrow Bay's loudest single hit is in a part that reads quieter on average.
- Movement is lightness change, so fades, flashes and wipes count. Filmed footage, talking heads and parts under 3 s were not tried.

Notes, script and output: git-ignored `.gg/runs/arc-2/`.
