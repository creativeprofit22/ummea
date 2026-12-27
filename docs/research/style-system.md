# Style system: blocks from the replicas (STYLE-R1)

## Decision

- **Mechanism** (how things move): named patterns as data in a new `packages/core/src/motion-vocabulary.ts`, built on the existing presets.
- **Style**: optional preset groups looks can mix: `motionFeel`, `shape`, `texture`, `density`.
- Both are **written into items at edit time**. No renderer change, so old videos, undo and determinism hold.
- A measured reference becomes a **saved look file**, not a script.
- All defaults. Nothing refuses.

## Findings (mechanism)

Numbers run LoL / WEBTOON / template. **R20** = [reference-replication.md](reference-replication.md), LOOK-20 section (R18, R22 likewise). **T** = tracks in git-ignored `.gg/runs/look-23/inputs/`; **B** = its build scripts. LOOK-20's folder is gone, so T is a re-run: 0.067 s steps at best, 8 elements per shot, easing names are fitter guesses.

| Finding                        | Numbers                                   | Source        |
| ------------------------------ | ----------------------------------------- | ------------- |
| Stagger between starts, median | 0.10 / 0.13 / 0.13 s (mid half 0.07–0.23) | T             |
| Overlap left at next start     | 0.67 / 0.72 / 0.66, median                | T             |
| Move length (grows with shot)  | 0.27 / 0.67 / 0.97 s                      | T             |
| Shot length, median            | 0.65 / 1.25 / 4.2 s                       | T             |
| Overshoot; ease-in share       | 37/36/29%; 31/27/27%                      | T             |
| Moving frames                  | 49% / 55% / 42%                           | R20           |
| Moving share per shot          | 27–82 / mostly 46–80 / 17–77%             | R20           |
| Holds                          | LoL: 1 frame in 5                         | R20           |
| Size end/start, mid half       | 0.65–1.33 / 0.73–1.26 / 0.67–3.2          | T             |
| Snap-together                  | 180° turn, 1.5x→1x, lands 0.27 s          | R20           |
| Morph                          | 0.25 s ease out                           | R20, B        |
| Zoom and settle                | 1.0→1.44x; 1.27→1.0 in 0.67 s             | B             |
| Wipes, no blur                 | circle 0.25–1.0 s; chevron 1.7 s          | R20, B        |
| Camera drift                   | no rate measured (R18 rates are tests)    | R18           |
| Slow hairline drift            | counts as still; spin and scale count     | R22           |
| Punch-in; camera               | 6% in 0.15 s; move 62% of shot, hold      | **by eye**, B |
| Word pop                       | 1.3x→1x, 4–5 frames                       | **by eye**, B |
| Draw-on                        | 0.6–3.4 s, stagger 120–450‰               | **by eye**, B |

Three videos is a small sample: starting points, not rules.

## Findings (style: differs per reference)

|         | LoL                      | WEBTOON                    | Template                  | Source               |
| ------- | ------------------------ | -------------------------- | ------------------------- | -------------------- |
| Palette | black, white, cyan       | green, purple, pink        | navy, pale, cyan, red     | `draft_look`, R §1–3 |
| Type    | huge condensed, bleeding | heavy italic, outlines     | wide geometric            | by eye, R            |
| Shape   | corner brackets, logo    | tilted cards, hard shadows | hairline, dotted, rounded | by eye, R            |
| Texture | smoke, noise             | halftone, stripes          | none                      | R20                  |
| Density | few large forms          | busy collage               | many thin parts           | by eye               |
| Energy  | medium                   | high (by eye)              | calm                      | `draft_look`, R      |

## Where each lives

**Core `motion-vocabulary.ts`** (STYLE-1): data plus one function (pattern + items → existing commands, one undo step). `motion_preset` gains `itemIds` and `pattern`; no new tool.

| Pattern     | Default (range)             | Built from                    |
| ----------- | --------------------------- | ----------------------------- |
| `build`     | gap 0.12 s, overlap 0.67    | presets, **now across items** |
| `drawBuild` | 1.5 s, stagger 300          | `drawOn`                      |
| `snap`      | 0.27 s from 1.5x            | keyframes                     |
| `settle`    | 1.27→1.0 in 0.67 s          | keyframes                     |
| `drift`     | 3–9% untested, seeded, hold | keyframes                     |
| `wipe`      | 0.4 s (0.25–1.7), blur off  | `circleWipe`, `chevronWipe`   |
| `morph`     | 0.25 s                      | `morphPermille`               |

`punch-in.ts` stays the footage punch-in.

**Style preset** (STYLE-2): groups optional in saves, defaults in `DEFAULT_STYLE_PRESET`, so `journal-v1.json` parses unchanged. Drafts never read them (`NOT_IN_DRAFTS`).

- `motionFeel`: move length, stagger, overshoot, easing, hold share; overrides pattern defaults.
- `shape`: stroke width, corner radius, dash, tilt, shadow.
- `texture`: none, noise, halftone, stripes or image; scale, angle.
- `density`: elements per shot.

Palette, type, captions, grade and entrance stay put.

**`docs/craft/`** (STYLE-1): when to use each pattern, move then hold, size from measurement; each with "override when".

## Agent flow

**Brief only:** feel words → nearest look as base → override single groups in project `style` (from any look) → per shot, pattern by job: open (`snap`, `drawBuild`), list (`build`), breathe (`drift`), change (`wipe`, `morph`, cut) → view frames, check holds.

**Measured reference:** `draft_look` → check against frames → save overrides as `looks/<name>.json` in app data → applying copies them into project `style` (one undo step). The `look` name list is unchanged, no migration, no lasting file dependency. Ship a good one by adding it to `core/src/looks/`.

## Unlike target styles (STYLE-3)

The `editorial` look is only a base for the first.

| Style                  | From the blocks                              | Missing                                                           |
| ---------------------- | -------------------------------------------- | ----------------------------------------------------------------- |
| Gallery serif minimal  | serif, hairlines, long eases, holds; `build` | line-reveal wipe                                                  |
| Paper collage          | tilted cards, shadows, noise; `build`        | hand font, paper scans, torn edges, "on twos" (`steps(1)` exists) |
| Brutalist kinetic type | Anton, heavy, flat; `snap`, hard cuts        | letter/word build, bar wipe                                       |

## Gaps

- STYLE-1: stagger across items; rect/bar wipes; word build; stepped motion.
- STYLE-2: the four groups; `draft_look` emitting stagger and move length too. **No phase requires saving a user look**: add it here.
- STYLE-3: fonts, paper assets; texture/shadow draw cost (R20).
- Unverified: density and energy unmeasured; by-eye rows above; sound not checked.

## CRAFT-2 run: our own version of a reference element (2026-12-26)

One run by the app's agent, `claude-opus-5-5`, on the uncommitted CRAFT-2 text over c5b881e. Reference: clip 08, frames 668-749 (82 frames, 27.8-31.2 s). The request asked for our own version and gave this subject; it named no craft doc:

> Nadia tunes old pianos in flats with too many stairs. Her most thanked visit was 14 November: 88 keys, six floors, no lift. The owner's parrot sang along, badly flat.

**The advice was reached:** `read_craft_doc` with `shot-design` was tool call 3 of 17, its output held the new section, and the first edit was call 6. 16 turns, 345 s, $1.42 at list price, no paid images.

Judged from full-size frames of the export:

| Reference element        | Its job           | The agent chose                                   | Job kept?                                             | Reads at a glance?                                         |
| ------------------------ | ----------------- | ------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------- |
| Wavy white road          | place, rhythm     | a staircase, six steps up and six down            | yes, and it adds the six floors                       | yes                                                        |
| Orange dot riding it     | the person        | the same dot, climbing                            | yes (plain structure, kept)                           | yes                                                        |
| Burst of thumbs-up discs | praise, energy    | the same burst with music notes                   | partly: energy yes, but notes say music, not thanks   | yes                                                        |
| Large thumbs-up disc     | praise, end point | a note with a flat sign, for the flat parrot      | end point yes, praise no; it carries the joke instead | note yes; flat sign is thin and needs some music knowledge |
| Date and distance        | data              | 14 NOV, count up to 88 KEYS                       | yes                                                   | yes, but small, as in the reference                        |
| Two-line joke            | joke              | "Six floors, no lift… / and one very flat parrot" | yes                                                   | yes                                                        |
| Photo and heading        | who, topic        | an N disc, "Most Thanked Visit"                   | topic yes; an initial says less than a face           | yes                                                        |

- **Best swap:** the staircase. **Weakest:** the notes, a stock symbol for music. The parrot is only in the words.
- **No example leaked:** nothing from the section's table appears.
- **Reference slips:** its falling discs cover the joke as it arrives; ours pass behind the words, which stay readable. The agent never mentioned this or any other slip, so it may be luck.
- **New slips in ours:** the ball floats beside the first step on frame 0 and cuts across step corners on the way up; the N sits slightly high in its disc; the fast discs blur into visible copies. The agent reported only the first.
- **Limits:** one run, one clip, no run without the section to compare with, Opus rather than the app's default Sonnet, and judged by the outside agent, not the owner.
- **Seen on the way:** exporting these 3.4 s took 350 s, 324 s of it drawing graphics. Not looked into.

## Informed by (ideas only, no code)

- [remotion](https://github.com/remotion-dev/remotion/blob/3cb38ad519f52c183ba31c63b7d7767aa7484ff6/packages/transitions/src/types.ts) (custom licence): timing apart from look.
- [motion-canvas](https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/core/src/flow/sequence.ts) (MIT): fixed stagger gap; [video-shotcraft](https://github.com/Vincentwei1021/video-shotcraft/blob/ea1eaab4ede71761e7c12ae0ddfb00d364e845b0/demos/_fixtures/Look.tsx#L117-L118) (Apache-2.0) splits a total span. Chosen: gap with a capped span.
- [anidoodle](https://github.com/alexgreensh/anidoodle/blob/4c782c89199ed27ab6394b9b1a744eb61e9fc159/plugins/anidoodle/skills/anidoodle/engine/src/canvas-core/motionKit.ts) (Apache-2.0): energy as a few numbers; its range throws are not copied.
- [openreel-video](https://github.com/Augani/openreel-video/blob/a245e661f4a674e490667861df5f06419abb5d37/apps/web/src/services/motion-presets.ts) (MIT): saved user presets.
