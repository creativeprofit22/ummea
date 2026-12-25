# Reference replication (LOOK-8, LOOK-10, LOOK-13, LOOK-16, LOOK-17, LOOK-18, LOOK-19, LOOK-20, LOOK-21, LOOK-22)

Three user-supplied references, rebuilt in ummea with `draft_look` plus the agent's tools
(`edit_timeline`, `motion_preset`, `import_media`, `export_video`), called directly from a scratch
script with no model: first on 2026-12-17 (LOOK-8, LOOK-10: rects and font glyphs only), again on
2026-12-18 (LOOK-13) with the layer kinds added since: stroked shapes, draw-on, masks, heavy,
italic and outlined text, bleed, layer rotation and shadow, palette colour names. Exports,
`run.log` and side-by-side frames (`compare.png`: reference above rebuild) are in git-ignored
`.gg/runs/look-13/<video>/`. No Lottie was used: none was supplied in `.gg/uploads/`.

Plainly: the LOOK-13 rebuilds match **timing, cut structure, palette and layout**, and video 3 (the
line-art template) now reads as the same design language: hairline, dotted and dashed rings, real
hexagons, rounded circuit traces drawing on, masked circle and chevron wipes, wide heavy words.
They still look clearly worse wherever the reference relies on art (illustration, 3D, particles,
textured type, the world-map line art). No frame passes `eyes/drift.mjs` (`.gg/runs/look-13/drift.txt`:
verdict "mismatch" on every pair checked; 1.2-2.9% of pixels differ on template frames 21, 26.5,
45.5, 57.5 s, 21-36% on the LoL and WEBTOON frames), so every graphic element below is at best
"partial"; "matched" is kept for timing and palette, which come straight from the measurement.

## 1. LoL Esports sting (`mxs5l5uw-m2-res_1080p_8_.mp4`, 1920x1080, 7.0 s): rebuilt

Breakdown: 7 shots (cuts 2.43, 2.93, 3.13, 3.43, 3.77, 4.2 s). White plate with a small bracket
logo mark and a 3D rock (0-1.7 s); tiled condensed "LOL" wall with a liquid-glass swirl (1.7-2.4);
two-row "ESPORTS" in huge textured smoky type (2.4-2.9); black-and-white player footage under cyan
ice particles, a 3D tunnel frame and a giant cyan bracket mark (2.9-4.2); black plate with the
"LOL ⤢ ESPORTS" wordmark revealed by a gold fire and dust sweep, turning cyan at 6 s (4.2-7.0).
Music sting, -15.2 LUFS, LRA 3.2 LU (not checked by ear). draft_look: bg #050505, ink #f4f4f4,
accent #1cd1e3, contrast +0.5, saturation -0.41, motion pop. LOOK-13 rebuild: 16 graphics items,
5 undo steps, `render export done in 9419 ms` (575 graphics draws).

| Element                      | Result  | Note                                                                                                                                                               |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shot timing and order        | matched | Same cut frames.                                                                                                                                                   |
| Palette (black, white, cyan) | matched | Straight from draft_look.                                                                                                                                          |
| Bracket logo mark            | partial | LOOK-13: stroked corner lines with a double-headed arrow, drawn on; outward corner arrows at 1.5 s. Strokes still thinner and the mark smaller than the reference. |
| 3D rock, liquid swirl, ice   | missing | Assets (a flat polygon stands in for the rock).                                                                                                                    |
| "LOL" wall                   | partial | LOOK-13: huge LOL bleeding off every edge with marks in the gaps; close layout, no glass swirl.                                                                    |
| "ESPORTS" textured type      | partial | LOOK-13: two rows bleeding off-frame at the reference scale; flat white with a soft shadow, no smoke texture.                                                      |
| Player and stage footage     | missing | Grey noise stand-in clip.                                                                                                                                          |
| Giant cyan bracket           | partial | LOOK-13: heavy cyan corners drawn on over the footage, inner mark with arrow; close to the reference frame.                                                        |
| Tunnel frame                 | missing | 3D.                                                                                                                                                                |
| Wordmark end card            | partial | Outline-only wordmark drawing on, then filled, cyan at 6 s; no fire sweep, Anton not the wordmark face, the mark sits a little small.                              |
| Music and sound              | missing | No audio placed.                                                                                                                                                   |

## 2. WEBTOON promo (`mxs5l5uq-m2-res_360p.mp4`, 638x360, 30.0 s): rebuilt

Breakdown: 19 shots (median 1.3 s, p10 0.39 s, p90 2.88 s), first cut 2.17 s. Logo on black, an RGB
glitch hit, then a run of illustrated comic panels in a green-purple-pink duotone, layered as
collage frames with halftone, sparkles, lightning and shatter; title cards in heavy rounded
italic display type ("JUNGLE JUICE", "THE STRONGEST FLORIST", "WEAK HERO", "VILLAIN TO KILL");
kinetic end run "ONLY ON WEBTOON", "JOIN MILLIONS", "FREE NOW NOW NOW" (outlined repeats); end card
logo, "START READING NOW" and store badges. Music, -13.5 LUFS, LRA 2.0 LU (not checked by ear).
draft_look: bg #1e4e4b, ink #ccc5b2, accent #2bc756, accent2 #1d8a59, surface #7e528c,
saturation +0.39, temperature +0.38, tint -0.5, pacing 0.39 / 1.3 / 2.88 s. LOOK-13 rebuild: 30
graphics items, 11 undo steps, `render export done in 2100 ms` (536 graphics draws).

LOOK-12 re-measure (cpu decode): extra accents #f179b1 (pink, 1.3%) and #50318f (deep violet,
1.1%); draft_look now gives accent #2cc757, accent2 #f179b1, and the dull #1d8b5a moves to sub.
Lime is not kept: it is spread over a lit gradient, so no 15-ΔE gather reaches the 1% share.
LoL and the template drafts are unchanged (no vivid leftovers above 1%).

| Element                      | Result  | Note                                                                                                                                                                                                                                                                           |
| ---------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Shot timing and order        | matched | Same 19 cuts.                                                                                                                                                                                                                                                                  |
| Green and purple palette     | matched | From draft_look.                                                                                                                                                                                                                                                               |
| Pink and lime accents        | partial | cpu reading keeps pink as accent2; the app's cuda reading picks deep violet #523290 instead (see CPU vs GPU), so the LOOK-13 rebuild, which used the app path, shows violet where the reference is pink (12.2 s). LOOK-15: both paths now pick pink. Lime still picked by eye. |
| Comic illustrations          | missing | Assets; flat palette panels stand in.                                                                                                                                                                                                                                          |
| Collage frames, tilted cards | partial | LOOK-13: framed cards tilted -6° to 5° with drop shadows; reads as a collage layout, no halftone or spray texture.                                                                                                                                                             |
| Glitch hit                   | partial | Static RGB bars.                                                                                                                                                                                                                                                               |
| Title cards                  | partial | LOOK-13: Archivo 900 italic with a hard drop shadow; the right weight and slant, not the reference's rounded face or its letter swaps.                                                                                                                                         |
| Outlined "NOW" repeats       | partial | LOOK-13: outline-only NOW (thin lime stroke, clear fill) with one filled; same treatment as the reference. A purple blob stands in for the spray behind.                                                                                                                       |
| Sparkles, lightning, shatter | missing | Effects.                                                                                                                                                                                                                                                                       |
| Logo, store badges           | partial | Tilted rect and heavy text stand-ins.                                                                                                                                                                                                                                          |
| Music                        | missing | No audio placed.                                                                                                                                                                                                                                                               |

## 3. Motion-graphics template (`mxs5l5v2-redvid_io_aep_001___murilo.mp4`, 1920x1080, 59.4 s): rebuilt

Breakdown: about 20 scenes (median about 2.6 s) on four flat plates (light #e4e8f9, navy #1c1941,
cyan #00b5d7, red #fb485a), all thin line art with draw-on: circuit traces into a cyan tile icon
(0-2.6 s); chevron push wipe to navy (2.6); hexagon icon network (5.7-10); iso lattice folding into
a rotating wireframe cube (10-13.3); tile icon (13.3); cyan dot grid (15.7); downward wipe to
floating outline polygons and dotted arcs (17.9); cyan circle wipe to dashed orbit rings (24.2);
ring of red dots (28.1); orbit system zooming out to a ring cluster (30-36.4); line-hatched world map
with red arcs (36.9); "See", "my", "work at", "murilo.me" at the ends of red lines in a wide heavy
geometric sans (41.8); navy circle shrinking on red (46.3); rounded circuit maze (46.7); pivoting
lines folding into a hexagon (49); push wipe to the tile icon (53.8); end card "DOWNLOAD THIS
PROJECT FOR FREE / MURILO.ME/AEP001" in wide caps inside rings (56); circle wipe back to the start
frame (58.5). Smooth eased motion, nothing slams. Music, -14.3 LUFS, LRA 9.8 LU. draft_look:
5 shots (median 14.2 s), calm, bg #1d1941, ink #e3e7f9, accent #fa495b, accent2 #04b4d6, motion
tiltIn. LOOK-10 rebuild: about 70 graphics items, exported in 330 s (11,781 graphics draws). LOOK-13
rebuild: 74 graphics items, 8 undo steps, `render export done in 172030 ms` (11636 graphics draws;
run log: draw 10602 ms, read 44563 ms, blend 106520 ms).

| Element                        | Result  | Note                                                                                                                                                                                  |
| ------------------------------ | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scene timing, order, plates    | matched | Times from 1 fps and 4 fps frames plus an FFmpeg scene pass; plates from `palette.mjs`.                                                                                               |
| Circuit traces, dot grid, maze | partial | LOOK-13: line shapes with rounded bends, dotted runs and end dots, drawn on; same look. The maze layout is invented, not the reference's.                                             |
| Diagonal lines (rays, pivots)  | partial | LOOK-13: stroked rays drawing out of the centre; the 49-51 s fold into a hexagon is a cut to a drawn-on hexagon, not a fold.                                                          |
| Orbiting dots                  | partial | Item rotation keyframes about the frame centre orbit a dot (was "matched"; drift shows it is a stand-in).                                                                             |
| Hexagon network                | partial | LOOK-13: real pointy-top hexagons, lattice centre and line icons drawing on; the whole network draws at once where the reference builds it hexagon by hexagon.                        |
| Wireframe cube                 | partial | LOOK-13: iso wireframe (hexagon plus Y, vertex dots) drawing on and turning in 2D; no 3D turn.                                                                                        |
| Orbit rings, end-card rings    | partial | LOOK-13: hairline, dotted and dashed rings and arcs drawing on; close to the reference (2.0% pixels differ at 26.5 s, 2.9% at 57.5 s); ring sizes and counts are by eye.              |
| Floating polygons              | partial | LOOK-13: dotted pentagon, outline ellipse, filled quad, triangle, dotted arc; closest scene (1.2% pixels differ at 21 s). The tilted ellipse is upright (shape rotation since GFX-5). |
| World map                      | partial | Hatch rows as line shapes, red arcs drawing on; the continents are still crude blobs, and the reference hatches in concentric lines.                                                  |
| Circle wipes                   | partial | LOOK-13: ellipse mask scaled by `maskScalePermille`; masks the content properly. The default export blur draws fast mask edges as 8 visible stepped bands.                            |
| Push and downward wipes        | partial | LOOK-13: chevron-notched polygon mask sliding in; right shape, timing by eye (reference push is slower), same stepped blur on the edge. Downward wipe still a plain slide.            |
| Words on lines                 | partial | LOOK-13: Archivo 900 expanded, lowercase; close to the reference face (1.95% pixels differ at 45.5 s).                                                                                |
| End-card type                  | partial | LOOK-13: Archivo 500 and 800 expanded caps inside hairline and dotted rings; layout close.                                                                                            |
| Music                          | missing | No audio placed.                                                                                                                                                                      |

Looks worse where: the map (blob continents), the cube (no 3D), the hexagon network (draws all at
once), and every fast wipe (stepped blur bands on the edge). Holds up: floating polygons, orbit
rings, words on lines, end card, traces; the video now shares the reference's design language
instead of being a filled-rect animatic.

LOOK-11 re-measure (gradual-change pass, cpu decode): 12 shots (median 4.209 s), cuts 2.875,
13.125, 15.767, 18.125, 24.625, 28.267, 36.625, 42.433, 46.375, 54.125, 58.6 s. Every plate change
is found, wipes included (2.6, 17.9, 24.2, 53.8, 58.5). Missed: the one-step trace exit at 4.6
(under half the blocks change) and the same-plate draw-ons and morphs at 5.7, 10, 30, 49, 52.5 and
56, where the 1 s change in 8x8 block means is 0.7-3.9 grey levels, inside ordinary motion
(for example 3-4 per step during the 30 s zoom). 36.4/36.9 and 46.3/46.7 each read as one change at
4 fps. Brightness only: two plates of equal grey would also be missed.

LOOK-14 re-measure (beat pass, cpu decode; cuts unchanged from LOOK-11): 19 beats, spacing median
1.358 s (p10 0.7, p90 2.55): 1.375, 5.625, 6.125, 7.375, 8.375, 9.375, 10.625, 17.125, 20.375,
29.625, 41.125, 44.125, 44.875, 47.875, 48.625, 50.125, 50.625, 53.125, 56.125 s. Hits on the listed
draw-ons and morphs: 5 of 6 (5.7, 10, 30, 49, 56; 10 gets two, the network collapsing at 9.4 and
the lattice folding at 10.6). Missed: 52.5 (the folding lines keep moving, so
no blocks hold still first). False: 53.125, the leading edge of the 53.8 push wipe, just outside the
0.75 s gap around its cut. The other 12 are unlisted moves, checked on frames: traces drawing in
(1.4), hexagons drawing in (6.1-8.4), dot grid shift (17.1), polygons and arcs (20.4), map rings
(41.1), words appearing (44.1, 44.9), maze lines (47.9), pivoting lines (50.1, 50.6). The 30-36 s
zoom gives no beats.

LOOK-14 on cuda (the app's Windows path): the old chain (GPU bicubic shrink to 320 wide before the
64x64 area scale) gave 18 beats with 7 moved, added or lost (1.625, 9.125, 19.625, 49.125, 51.375 in;
1.375, 7.375, 9.375, 41.125, 47.875, 48.625 out), because beats flip on sub-grey-level frame changes: even an
exact CPU 2x area halving first drops 47.875. Fix (REFERENCE_VERSION 6): the measure branch now downloads
full frames only at the 4 fps sample rate, so its frames match cpu byte for byte; cuda gives the same 19
beats, swatches and energy. Only hard cuts still come from the 320-wide GPU shrink. The app keeps the
faster old chain by default (`CUDA_FRAMES = "shrink"`); LOOK-13 checked which reads better (see CPU
vs GPU reading: no clear winner); set it to `"exact"` to switch.

LOOK-15 re-measure (REFERENCE_VERSION 7, `.gg/runs/look-15/measure.ts`, cpu and cuda `"shrink"`):
three fixes for fast short-shot references. Energy now drops a frame pair only when a cut falls inside
it (give or take 0.05 s) and averages per shot, so the LoL sting's 1.4 s slow end card no longer
outweighs its half-second shots: calm 2.88 → medium 7.7 (entrance `pop`, was `tiltIn`). Beats scale
the 0.5 s hold and 0.75 s cut gap to a quarter of the shot and start each shot fresh: LoL 0 → 2
(1.125, 1.875 s). WEBTOON shots never hold still (45-95% of blocks change every sample), so a second
rule fires in already-busy shots on a burst (mean block change at least 20 grey levels and at least
twice the step before): WEBTOON 0 → 5 (3.125, 4.375, 5.625, 18.625, 23.125 s; on frames: card swap,
glitch smear, white flash, the VILLAIN TO KILL title burst). Template beats unchanged: cpu the same
19, cuda the same 18. Accents within 0.2 share points rank by distance from the nearest main swatch
(pink about 36 ΔE76 from #7f528d, violet about 27), so WEBTOON accent2 is pink on both paths (cpu
#f179b1, cuda #f078b0).

## CPU vs GPU reading (LOOK-13, re-measured LOOK-15)

Each reference measured with `measureReference` on decode cpu and cuda (`CUDA_FRAMES = "shrink"`,
the app's Windows path), plus `lookDraft` (`.gg/runs/look-13/measure.ts`, output `measure.json`).

| Reading          | LoL sting (cpu / cuda)        | WEBTOON (cpu / cuda)                                    | Template (cpu / cuda)                         |
| ---------------- | ----------------------------- | ------------------------------------------------------- | --------------------------------------------- |
| Cuts             | 8 / 8, same                   | 20 / 20, same                                           | 11 / 11, same                                 |
| Beats            | 2 / 2, same (LOOK-13: 0 / 0)  | 5 / 5, same (LOOK-13: 0 / 0)                            | 19 / 18; 6 only on cpu, 5 only on cuda        |
| Swatches         | 6 pairs, ΔE76 0-0.6           | 6 pairs, ΔE76 0.1-0.7                                   | 6 pairs, ΔE76 0-1.1                           |
| Accents (share)  | none / none                   | #f179b1 1.3%, #50318f 1.1% / #523290 1.2%, #f078b0 1.2% | none / none                                   |
| Palette          | same roles, hex within ΔE 0.6 | accent2 pink #f179b1 / pink #f078b0 (LOOK-13: violet)   | same roles, surface #414468 / #444669         |
| Grade, pacing    | same                          | temperature 0.36 / 0.38, pacing same                    | same                                          |
| Energy           | medium 7.7 / 7.74 (was calm)  | medium 9.76 / 9.75                                      | calm 1.9 / 1.94                               |
| draft_look notes | "0.3-1 s, 2 beats", both      | "0.7-1.1 s, 5 beats", both                              | "0.7-2.6 s, 19 beats" / "0.7-2.4 s, 18 beats" |

Template beats that differ, each checked on reference frames at −0.5, −0.25, 0, +0.25 s
(`.gg/runs/look-13/beats/`):

| Beat (s) | Path | On the frames                                           | Verdict                       |
| -------- | ---- | ------------------------------------------------------- | ----------------------------- |
| 1.375    | cpu  | First trace dots appear at the left edge                | real (onset)                  |
| 1.625    | cuda | Same traces, mid-draw                                   | real, same event, 0.25 s late |
| 7.375    | cpu  | Hexagon lines still extending                           | real                          |
| 9.125    | cuda | Small icon tweaks inside held hexagons                  | weak, near noise              |
| 9.375    | cpu  | Network starts collapsing (icons shrink, edges retract) | real                          |
| 19.625   | cuda | Pink filled ellipse pops on, line grows                 | real                          |
| 41.125   | cpu  | Red map arc trims away, a new one starts                | real                          |
| 47.875   | cpu  | Maze lines keep sliding, one new dark run               | real, continuous              |
| 48.625   | cpu  | Maze starts un-drawing from the centre                  | real                          |
| 49.125   | cuda | Maze collapses to the three pivot lines                 | real (the 49 s morph onset)   |
| 51.375   | cuda | Pivot lines fold into the hexagon                       | real                          |

Verdict: **no clear winner, keep `"shrink"`.** Beats split: cpu has 5 real moves cuda misses, cuda
has 3 real ones cpu misses (including the 49 s morph onset) plus one weak beat; both give the same
note apart from the beat count, and none of it would change a rebuild. Swatches agree within ΔE 1.1
everywhere. The one difference that changes a rebuild is WEBTOON's accent2: cpu ranks pink first
(1.3% vs 1.1%), cuda has pink and violet tied at 1.2% and picks violet, so the LOOK-13 rebuild
(made on the app path) shows violet where the reference is pink. cpu reads that reference better,
but it wins a 0.1-point share tie, not a systematic GPU error; the fix belongs in the accent ranking,
not in a slower decode for everyone. LOOK-15 made that fix: both paths now pick pink.

## Draft vs reference, measured (LOOK-16)

`compare_reference` (`apps/desktop/src/bun/reference-compare.ts`) puts numbers on what the LOOK-13
exports showed by eye. `bun scripts/compare-reference.ts <reference> <export>` on each export, with
the app's FFmpeg 8.1.2; "r/d" is reference/draft, "spread" is how many frames the biggest change of
the shot is spread over (1 = hold then pop). Notes are advice only.

Since DETAIL-8 the `pixels` column (middle frame) is `worst` (the frame that differs most, with its draft
frame number). The outputs below are as recorded.

LoL sting (`v1080.mp4`):

```
shot  span s     moving r/d  onset s r/d  peak s r/d  spread r/d  pixels
1     0.00-1.63  27%/2%      0.17/1.3     1.3/1.3     2/1         1%
2     1.63-2.43  78%/39%     0.03/0.07    0.03/0.1    2/4         56%
3     2.43-2.93  79%/57%     0.03/0.03    0.03/0.03   2/3         80%
4     2.93-3.13  80%/100%    0.03/0.03    0.03/0.03   2/5         87%
5     3.13-3.43  75%/88%     0.03/0.03    0.17/0.23   2/1         74%
6     3.43-3.77  80%/80%     0.03/0.03    0.17/0.27   1/1         66%
7     3.77-4.20  82%/100%    0.03/0.03    0.03/0.37   2/1         68%
8     4.20-5.63  36%/2%      0.07/0.8     0.07/0.8    2/1         34%
9     5.63-7.02  28%/3%      0.03/0.37    0.17/0.37   4/1         8%
moving frames 95 reference, 51 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: draft still 98% of frames, reference 73%; draft change spread over 1 frame, reference over 2; motion starts at 1.3 s in the draft, 0.17 s in the reference
- shot 2: draft still 61% of frames, reference 22%; middle frame differs on 56% of pixels
- shot 3: draft still 43% of frames, reference 21%; middle frame differs on 80% of pixels
- shot 4: middle frame differs on 87% of pixels
- shot 5: draft change spread over 1 frame, reference over 2; middle frame differs on 74% of pixels
- shot 6: middle frame differs on 66% of pixels
- shot 7: draft change spread over 1 frame, reference over 2; peak at 0.37 s in the draft, 0.03 s in the reference; middle frame differs on 68% of pixels
- shot 8: draft still 98% of frames, reference 64%; draft change spread over 1 frame, reference over 2; motion starts at 0.8 s in the draft, 0.07 s in the reference; peak at 0.8 s in the draft, 0.07 s in the reference; middle frame differs on 34% of pixels
- shot 9: draft still 98% of frames, reference 73%; draft change spread over 1 frame, reference over 4; motion starts at 0.37 s in the draft, 0.03 s in the reference
```

Template (`template.mp4`):

```
shot  span s       moving r/d  onset s r/d  peak s r/d  spread r/d  pixels
1     0.00-2.88    30%/6%      1.83/2.6     2.87/2.87   4/2         5%
2     2.88-13.13   40%/5%      0.03/0.03    0.07/0.17   4/11        10%
3     13.13-15.77  20%/4%      0.03/0.17    0.2/0.17    2/1         1%
4     15.77-18.13  17%/9%      0.03/2.13    0.03/2.3    1/4         1%
5     18.13-24.63  60%/6%      0.03/0.03    0.37/0.03   3/3         13%
6     24.63-28.27  77%/11%     0.03/0.03    3.57/3.47   3/1         8%
7     28.27-36.63  68%/3%      0.03/5.2     8.3/8.3     1/3         9%
8     36.63-42.43  21%/5%      0.03/0.03    5.73/5.17   1/1         27%
9     42.43-46.38  30%/2%      0.03/2       0.03/3.87   1/1         5%
10    46.38-54.13  24%/7%      0.03/0.1     0.03/0.3    2/7         2%
11    54.13-58.60  47%/15%     0.03/0.03    4.4/0.03    2/5         6%
12    58.60-59.37  23%/73%     0.03/0.2     0.73/0.5    1/10        74%
moving frames 741 reference, 123 draft (30 fps, cuts skipped)
Notes (advice only):
- shot 1: draft still 94% of frames, reference 70%; draft change spread over 2 frames, reference over 4; motion starts at 2.6 s in the draft, 1.83 s in the reference
- shot 2: draft still 95% of frames, reference 60%
- shot 3: draft change spread over 1 frame, reference over 2
- shot 4: motion starts at 2.13 s in the draft, 0.03 s in the reference; peak at 2.3 s in the draft, 0.03 s in the reference
- shot 5: draft still 94% of frames, reference 40%; peak at 0.03 s in the draft, 0.37 s in the reference
- shot 6: draft still 89% of frames, reference 23%; draft change spread over 1 frame, reference over 3
- shot 7: draft still 97% of frames, reference 32%; motion starts at 5.2 s in the draft, 0.03 s in the reference
- shot 8: peak at 5.17 s in the draft, 5.73 s in the reference; middle frame differs on 27% of pixels
- shot 9: draft still 98% of frames, reference 70%; motion starts at 2 s in the draft, 0.03 s in the reference; peak at 3.87 s in the draft, 0.03 s in the reference
- shot 10: peak at 0.3 s in the draft, 0.03 s in the reference
- shot 11: draft still 85% of frames, reference 53%; peak at 0.03 s in the draft, 4.4 s in the reference
- shot 12: draft still 27% of frames, reference 77%; middle frame differs on 74% of pixels
```

WEBTOON (`v360.mp4`, 21 shots; summary line and the first three of 21 notes):

```
moving frames 482 reference, 47 draft (30 fps, cuts skipped)
- shot 1: peak at 2.17 s in the draft, 0.17 s in the reference
- shot 2: draft still 100% of frames, reference 41%; peak at 0.1 s in the draft, 1.3 s in the reference; middle frame differs on 79% of pixels
- shot 3: draft still 100% of frames, reference 33%; draft change spread over 1 frame, reference over 2; middle frame differs on 77% of pixels
```

Agreement with the LOOK-13 scratch `motion.py`: the same decode over the whole video gives exactly
its counts on the same FFmpeg: LoL 103 vs 57 on both builds; template 720 vs 126 on the old 7.1
build (which reproduces the LOOK-13 numbers) and 750 vs 128 on the app's 8.1.2 (the two builds scale a
few frames differently around the 1-level line). The per-shot totals above are a little lower
(LoL 95 vs 51, template 741 vs 123) only because a frame pair that crosses a cut is not counted as
motion. Same finding: the drafts hold still most of the time (template 7% moving against 42%) and
change in 1 frame where the reference spreads the change over 2-4.

## Element sizes, measured (LOOK-17)

LOOK-13 guessed element sizes by eye (the template's red dot ring came out about half size).
`draft_look` with `elements: true` now lists each shot's main flat-colour elements
(`apps/desktop/src/bun/reference-elements.ts`): box, centroid and area in permille at the
element's largest frame (`atS`), first and last time, up to 5 keyframes and an easing guess. It
reads a second CPU decode at 480 wide, at most 15 fps and 900 frames.

Checked on the template against full-resolution 1920x1080 frames taken with the same 15 fps
sampling (scratch `.gg/runs/look-17/template.ts`): truth is the bounding box of the pixels whose
nearest swatch in plain RGB is the element's colour (the ring without its separate centre dot).
Size error is width and height against the truth; position error is the centre offset as a share of
the true size. A magick crop with the box drawn hugs both shapes.

| Element   | t s    | measured ‰         | truth ‰                    | size error | position error |
| --------- | ------ | ------------------ | -------------------------- | ---------- | -------------- |
| Tile icon | 0      | 442, 400, 558, 600 | 443.8, 400, 556.3, 600     | 3.1%, 0%   | 0%, 0%         |
| Tile icon | 0.4    | 442, 400, 556, 600 | 442.2, 400, 555.2, 600     | 0.9%, 0%   | 0.3%, 0%       |
| Tile icon | 1.6    | 413, 400, 527, 600 | 413, 400, 526, 600         | 0.9%, 0%   | 0.4%, 0%       |
| Dot ring  | 28.267 | 342, 233, 650, 767 | 341.7, 233.3, 650, 766.7   | 0.1%, 0.1% | 0.1%, 0%       |
| Dot ring  | 28.4   | 283, 126, 713, 874 | 282.3, 125.9, 710.4, 874.1 | 0.4%, 0%   | 0.4%, 0%       |

Tuning on the template: the ring's dots are about 15 px at 480 wide with 9-23 px gaps, so regions
under 0.04‰ are dropped as anti-aliasing fringes and the speck floor (0.5‰) applies to grouped
elements, not single dots; same-colour regions within 3.5% of the width group (4% merged the tile
icon with nearby lines). Each frame's most common colour is its background and never an element, so
navy showing through inside rings is not listed. The ring tracks as one element from 28.267 s until
it spreads past the frame edges (about 28.6 s), where it splits into arcs and the track passes to
the centre dot. Known limits: elements are per colour, so the icon's pale fourth tile is not part of
the cyan element (the cyan tiles already span the whole icon); at the time, a long busy shot kept
only its 8 largest elements (since changed: "DETAIL-5 result (2026-12-24)" in
[detail.md](detail.md)).

## Camera moves, measured (LOOK-18)

`draft_look` with `elements: true` also lists `camera`: per shot with footage or busy texture, up
to 5 keys (`t`, `scale` with 1000 = none, content shift `x`/`y` in permille of width/height,
`rotation` in degrees) and an easing guess (`apps/desktop/src/bun/reference-camera.ts`). The
elements decode feeds a second branch, `vidstabdetect` at 640 wide and at most 6 fps (360 frames);
each frame step's motion fields are fitted to shift + zoom + rotation by trimmed least squares
(LOOK-R3), steps whose kept fields still miss the fit by over 3 px are dropped (a missed cut or
busy foreground), and steps are composed per shot. Shots where 85% of the 64x64 sampled pixels sit
within ΔE76 10 of a swatch or accent are flat graphics and get none; so do moves under 5‰ and 0.3°.
On an FFmpeg without `fileformat` (vid.stab 1.1.0) it retries without it; without `vidstabdetect`
it logs `reference camera skipped` and returns elements alone.

Synthetic checks (lavfi texture, scratch `.gg/runs/look-18/`): a zoompan at 0.3% a frame reads
scale 1134 at 1.83 s (truth about 1137); a 60 px/s crop pan reads x -169‰ (truth about -172‰);
a still texture and a flat plate with a moving box read none. Slow drift: an 8 px/s pan reads -34‰
at 2.83 s (truth -35‰); a 1% a second zoom reads 1018 (truth 1028) at 6 fps but 1013 at 15 fps,
because vidstab vectors are whole pixels, so the rate stays at 6.

On the LoL sting (cpu, `.gg/runs/look-18/lol.ts`):

- 1.7-2.4 s LOL wall: no camera. Its 64x64 frames are 85%+ swatch colours, so it is flat graphics.
  With the flat test off it reads a 1-4% shrink with y and rotation flipping sign between 6, 15
  and 30 fps: no steady zoom or scroll. As LOOK-R3 found, the rows move against each other, so
  the wall's motion is element motion (LOOK-17), not a camera move.
- 2.9-4.2 s footage: no camera. A 15 fps contact strip shows a burst of 0.07-0.2 s shots under a
  liquid overlay; the cut finder merges cuts under 0.2 s, so 6 fps steps mostly cross a scene
  change (fit misses of 5-20 px, dropped). Full-res stills 0.17 s apart are different shots. The
  3.77-4.2 s part is a layered tunnel transition: at 15 fps it reads 975 (content shrinking),
  and stills at 3.9 and 4.13 s agree on direction, but the outer brackets grow and rotate while
  the inner layers shrink, so it is not one camera move.
- 4.2-5.6 s end card: 994 (a slight pull-out over 1.4 s, at the still floor).

These LoL readings are correct "no camera" results (doneWhen revised): the wall's motion is
element motion and the burst has no single drift.

WEBTOON (`mxs5l5uq-m2-res_360p.mp4`, 638x360 is the full resolution; cpu, 30 s, 21 shots) gives 17
shots with camera. Hand check on two stills per shot (FFmpeg `-ss`, side by side with `magick
+append`; y is image-down):

| Shot (s)       | Reading                       | Stills      | Hand check                                         | Direction |
| -------------- | ----------------------------- | ----------- | -------------------------------------------------- | --------- |
| 5 (7.2-8.6)    | y +21‰, scale ~1000           | 7.2 / 8.2   | sign and man's head move down about 40 px          | matches   |
| 11 (14.1-15.1) | scale 1088, x -29‰            | 14.2 / 14.9 | face grows about 10%, moves left about 18 px       | matches   |
| 16 (20.3-21.9) | x -34‰ by 21.5 s              | 20.7 / 21.5 | eye panel moves left about 55 px                   | matches   |
| 19 (26.3-27.9) | x -21‰, y +19‰, rotation 2.6° | 26.4 / 27.5 | right-hand face moves left about 28 px, down 10 px | matches   |
| 15 (17.6-20.3) | y -15‰, then scale 1123       | 17.7 / 19.0 | different layouts: split by LOOK-21 (below)        | n/a       |
| 17 (21.9-24.6) | scale 932 (zoom out)          | 22.0 / 23.8 | different scenes: split by LOOK-21 (below)         | n/a       |

Four shots match on direction. Amounts run low (shot 5 reads about 8 px for about 40, shot 16 about
22 px for about 55): the trimmed fit keeps the majority of fields, and in these layered composites
that is often a slower layer. Shots 15 and 17 hold layered transitions the cut finder did not split
before LOOK-21, so their keys mix two scenes. The template (59 s) gives none (flat graphics throughout).

### Scene changes behind layered transitions (LOOK-21)

The gradual-cut finder (`findGradual`) wants a steady picture just outside a window. In WEBTOON's
collages and lightning the picture is never steady (outside changes 2-10 times the allowed 0.3 of
the change), so it skipped both scene changes (15 fps strips: white flash at about 18.87 s, villain
card to big face at about 23.15 s). Busy pictures now get a second rule: the change across the
window is at least 1.5 times the same-length change just before and just after it, over 75% of the
grid blocks (a slow zoom or pan changes about as much in neighbouring windows). Shot 15's flash
keeps its peak at 1.65, so the ratio sits at 1.5, not higher.

Cuts (cpu, `.gg/runs/look-21/`): WEBTOON gains 5.625, 18.625 and 23.125 s (21 → 24 shots, 17 → 20
with camera); the third, 5.625, is also real on frames (winged character → "Jungle Juice" girl at
about 5.87 s). LoL and the template are unchanged. The two cuts in busy pictures land one 4 fps sample
before the change on the strips, as the finder puts a cut half a sample before the first frame that is
closer to the window's end picture than to its start.

| Shot (s)    | Reading                     | Stills       | Hand check                                        | Direction |
| ----------- | --------------------------- | ------------ | ------------------------------------------------- | --------- |
| 4.77-5.63   | scale 995, x -3‰ (at floor) | 4.85 / 5.5   | winged character, framing about the same          | matches   |
| 5.63-7.17   | x -20‰ by 7.0 s             | 5.9 / 7.0    | girl's face moves left                            | matches   |
| 17.6-18.63  | y -15‰, scale 1020          | 17.7 / 18.5  | character collage settling up after its flash     | plausible |
| 18.63-20.27 | scale 1102, x -12‰          | 19.0 / 20.15 | woman grows about 10%                             | matches   |
| 21.93-23.13 | scale 953                   | 22.0 / 23.0  | lightning wipe into villain card, slight pull-out | plausible |
| 23.13-24.63 | scale 978, x -9‰, y -10‰    | 23.25 / 24.5 | big face drifts slightly under ONLY ON WEBTOON    | matches   |

Each new shot now holds one scene. `REFERENCE_VERSION` is 10, so cached measures are redone.

## Traced shapes (LOOK-19)

`trace_shape` (subpixel marching squares + closed RDP at 1 px on the Lab field, LOOK-R3 (c)), run
through `traceShape` from a scratch script (`.gg/runs/look-19/trace.ts`, git-ignored). Points are
permille of the asset frame; the score compares the redrawn polygons (`drawShape`) with the colour mask.

| Reference          | Frame | Region (px)     | Colour    | Shapes, points  | IoU   | Recall | Precision | Time   |
| ------------------ | ----- | --------------- | --------- | --------------- | ----- | ------ | --------- | ------ |
| LoL bracket mark   | 0.5 s | 800,390 320x300 | `#020202` | 4: 12, 10, 9, 9 | 0.965 | 0.97   | 0.995     | 249 ms |
| WEBTOON logo badge | 1 s   | 250,110 130x120 | `#05da65` | 4: 12, 6, 7, 6  | 0.677 | 0.98   | 0.686     | 73 ms  |

- LoL: the two arrows (each with its dash) and the two corner brackets; the corners are under 40 px
  and lose a little to permille rounding. Against the hand-built LOOK-13 mark, this is the outline itself.
- WEBTOON: the badge outline is right (recall 0.98), but its black letters are holes, which one
  polygon can't hold; the filled badge covers them, so precision and IoU drop. The tool notes the 4
  holes; stack shapes in the background colour on top (or trace the letters' colour separately).
  The other 3 shapes are the green counters inside the O and B letters.

## Measure, compare and fix (LOOK-20)

The three rebuilds again, this time fed from measured numbers and using the graphics added since
LOOK-13. Scratch scripts, logs, exports and `compare.png` side-by-sides are in git-ignored
`.gg/runs/look-20/` (`<video>/run.log` holds every compare table and export line).

**Recovery.** `.gg/runs/look-8`, `look-10` and `look-13` had been deleted, and `.gg/` is not in git.
`recover.py` replayed the bash heredocs, `sed` and python edits from the GG session logs in time
order. That rebuilt harness.ts, build.ts, v1080.ts, v360.ts, template.ts, measure.ts and the LOOK-8
grey footage clip. Harness, build and v1080 match later `cat` outputs byte for byte. Round 0 (the
recovered scripts, only updated to the current API) reproduced the LOOK-16 compare totals:

- LoL: 95 vs 51 moving frames.
- Template: 741 vs 123.
- WEBTOON: 479 vs 47. The reference reads 479 rather than 482 because LOOK-21 changed its cuts.

So the hand-rewrite fallback was not needed.

**Inputs, measured once** (`.gg/runs/look-20/inputs/`):

- `draft_look` elements and camera moves per video.
- `trace_shape` for the LoL mark at 0.5 s (IoU 0.965) and the WEBTOON badge (IoU 0.677).
- The LoL end-card wordmark, traced one letter at a time in `#1cd1e3`: letter IoU 0.89-0.975, with
  the counters of O, P and R traced as black holes.
- The WEBTOON badge letters, traced in black (IoU 0.74-0.88).

Wipe radii and positions come from the element boxes frame by frame. Values marked "by eye" in the
scripts are the ones the measurement can't give.

What changed per video:

- **LoL** (`v1080.ts`, rewritten):
  - Traced mark. Its arrows fly in, turning 180° and scaling 1.5x to 1x, and snap at 0.27 s.
  - Low-poly rock turned in 3D (GFX-8).
  - LOL wall rows sliding against each other while the wall zooms 1.0x → 1.44x.
  - ESPORTS rows with a noise texture on a smoky noise plate (FX-3).
  - Ice shard particles on the footage (FX-2), and a tunnel of brackets with streak particles.
  - Traced wordmark on the end card. The mark morphs from the opening pieces into the end mark in
    0.25 s (GFX-7), with gold dust and an orange fire cloud as particles.
- **WEBTOON** (`v360.ts`, now a generator):
  - One composition per measured shot (24). Each shot's measured elements become textured
    cards (halftone or stripes) with their own colour, box and tilt; there is no longer one shared layout.
  - Element box keys combined with the measured camera keys (x 2.5 gain, 0.06 punch-in over 0.15 s,
    both by eye).
  - Traced badge with black letters.
  - Titles retimed to the measured shots.
  - Spark particles and a white flash at 18.6 s, streak sparks at 23.1 s.
- **Template** (`template.ts`):
  - Chevron push at 2.875 s with the measured notch path.
  - Circle wipes on measured radius paths:
    - cyan at 23.6-24.6 s
    - light and navy at 27.9-28.3 s
    - red at 36.4 s, light at 36.6 s
    - navy shrinking 46.4-46.65 s
    - end wipe gone by 58.8 s, inside the video
  - Wipes and plates have `motionBlur: false` (RENDER-6), so their edges are crisp, with no stepped bands.
  - Staggered draw-on (GFX-6) for the traces, hexagon network, lattice, maze and orbit rings.
  - 3D wireframe cube turning about X and Y with perspective (GFX-8).
  - Tilted filled and dotted ellipses (GFX-5).
  - The 49-51.5 s rays fold into the hexagon by morphing (GFX-7).
  - Dot ring sized from the measurement: 267 → 374 → about 480 permille.
  - Tile and traces slide on measured centres.
  - Floating shapes and ring groups drift continuously.
  - Words pop on a 5-frame overshoot instead of a 1-frame pop.

**Compare rounds** (`compare_reference`, LOOK-16; range drafts, RENDER-5). Moving frames, reference
vs draft, summed per shot with cuts skipped:

| Video    | Ranges used (frames)   | Round 0   | Round 1   | Round 2   | Round 3  | Export    |
| -------- | ---------------------- | --------- | --------- | --------- | -------- | --------- |
| LoL      | 0-49, 0-88, 0-126, all | 95 / 51   | 95 / 142  | 95 / 122  | 95 / 122 | 95 / 116  |
| WEBTOON  | 0-108, 0-338, all      | 479 / 47  | 479 / 368 | 479 / 442 | -        | 479 / 439 |
| Template | 0-450, 0-1100, all     | 741 / 123 | 741 / 181 | 741 / 231 | -        | 741 / 232 |

Between rounds:

- **LoL, round 1 to 2:** the wall and ESPORTS moves were retimed so their peaks land on the cuts, as
  in the reference.
- **WEBTOON, round 1 to 2:** added camera gain and the punch-in.
- **Template, round 1 to 2:**
  - The tile and traces now slide on the measured path.
  - Floating shapes and ring groups drift.
  - The cube turns further.
  - The dot ring keeps spreading until 30 s.
  - The fold starts later.
  - The 36.6 s red circle keeps growing.

The compare notes were read as advice: for example, "motion starts at 2.87 s in the draft, 1.83 s in
the reference" led to finding the tile slide.

Engine bug found here and fixed by RENDER-7: a `render_draft` or `compare_reference` range that
started after frame 0 rendered **no graphics** (graphics-only ranges came out black, ranges with
footage showed only the footage). FFmpeg re-zeroed the piped graphics input, cancelling its
`-itsoffset`; the shift is now a `setpts` in the filter graph. Every LOOK-20 round used ranges starting
at 0 as a workaround.

LoL, round 1 (full) and export:

| Shot | Span s    | Round 1 moving r/d | Export moving r/d | Export pixels differ |
| ---- | --------- | ------------------ | ----------------- | -------------------- |
| 1    | 0.00-1.63 | 27% / 35%          | 27% / 33%         | 0%                   |
| 2    | 1.63-2.43 | 78% / 100%         | 78% / 100%        | 58%                  |
| 3    | 2.43-2.93 | 79% / 100%         | 79% / 86%         | 81%                  |
| 4    | 2.93-3.13 | 80% / 100%         | 80% / 100%        | 90%                  |
| 5    | 3.13-3.43 | 75% / 100%         | 75% / 100%        | 70%                  |
| 6    | 3.43-3.77 | 80% / 100%         | 80% / 100%        | 59%                  |
| 7    | 3.77-4.20 | 82% / 100%         | 82% / 100%        | 69%                  |
| 8    | 4.20-5.63 | 36% / 100%         | 36% / 55%         | 31%                  |
| 9    | 5.63-7.02 | 28% / 30%          | 28% / 20%         | 4%                   |

Template, round 1 (full) and export:

| Shot | Span s      | Round 0 r/d | Round 1 r/d | Export r/d | Export pixels differ |
| ---- | ----------- | ----------- | ----------- | ---------- | -------------------- |
| 1    | 0.00-2.88   | 30% / 6%    | 30% / 8%    | 30% / 8%   | 5%                   |
| 2    | 2.88-13.13  | 40% / 5%    | 40% / 5%    | 40% / 11%  | 9%                   |
| 3    | 13.13-15.77 | 20% / 4%    | 20% / 3%    | 20% / 3%   | 1%                   |
| 4    | 15.77-18.13 | 17% / 9%    | 17% / 16%   | 17% / 16%  | 1%                   |
| 5    | 18.13-24.63 | 60% / 6%    | 60% / 7%    | 60% / 7%   | 14%                  |
| 6    | 24.63-28.27 | 77% / 11%   | 77% / 9%    | 77% / 9%   | 8%                   |
| 7    | 28.27-36.63 | 68% / 3%    | 68% / 27%   | 68% / 41%  | 7%                   |
| 8    | 36.63-42.43 | 21% / 5%    | 21% / 6%    | 21% / 7%   | 27%                  |
| 9    | 42.43-46.38 | 30% / 2%    | 30% / 1%    | 30% / 1%   | 4%                   |
| 10   | 46.38-54.13 | 24% / 7%    | 24% / 3%    | 24% / 3%   | 2%                   |
| 11   | 54.13-58.60 | 47% / 16%   | 47% / 23%   | 47% / 23%  | 6%                   |
| 12   | 58.60-59.37 | 23% / 73%   | 23% / 23%   | 23% / 18%  | 1%                   |

The round 0 column is the round 0 draft (124 moving frames; the round 0 export compares at 123). Shot 12 moved
73% there because the old end wipe was still running when the video ended.

WEBTOON, draft moving share per shot (the reference sits at 46-80% except shots 1 and 24):

| Shots               | Round 0 | Round 1 | Export |
| ------------------- | ------- | ------- | ------ |
| 1-6 (0-7.2 s)       | 0-17%   | 0-100%  | 4-100% |
| 7-12 (7.2-14.1 s)   | 0-16%   | 29-91%  | 32-91% |
| 13-18 (14.1-20.3 s) | 0-13%   | 23-83%  | 33-83% |
| 19-24 (20.3-30 s)   | 0-17%   | 2-86%   | 2-97%  |

**Whole-video moving frames** (`.gg/runs/look-20/count.ts`, LOOK-13 decode, cuts not skipped, pinned
FFmpeg 8.1.2). Round 0 is the recovered LOOK-13 design rendered on today's build.

| Video    | Reference    | Round 0 (LOOK-13 design) | LOOK-20 export | Gap before → after |
| -------- | ------------ | ------------------------ | -------------- | ------------------ |
| LoL      | 103 of 210   | 57                       | 123            | −46 → +20          |
| Template | 750 of 1,781 | 128                      | 241            | −622 → −509        |
| WEBTOON  | 499 of 900   | 60                       | 460            | −439 → −39         |

The session baseline (LoL 103 vs 57; template 720 vs 126 on the earlier FFmpeg) reads 103 vs 57 and
750 vs 128 on the pinned 8.1.2 build. All three got closer. LoL now overshoots: shots 2-7 move on
every frame where the reference holds about 1 frame in 5. The template still moves far less: thin
hairlines drifting change the mean grey by under one level, so slow line-art drift rarely counts as
"moving", even where the frames show it.

**Export times** (from `run.log`, `render export done in`, NVENC):

| Video    | LOOK-13   | Round 0 (today) | LOOK-20   | Why slower                                                   |
| -------- | --------- | --------------- | --------- | ------------------------------------------------------------ |
| LoL      | 9419 ms   | 9807 ms         | 40303 ms  | particles (dust 1800/s, fire, ice), noise textures           |
| WEBTOON  | 2100 ms   | 1576 ms         | 124364 ms | halftone and stripe textures on about 100 cards (6551 draws) |
| Template | 172030 ms | 159878 ms       | 165484 ms | about the same                                               |

The WEBTOON export is 80x slower for 30 s at 640x360. Texture draw cost is the next speed problem
(see Gaps).

**Drift** (`eyes/drift.mjs`, export frame vs reference frame at the LOOK-13 times, full JSON in
`.gg/runs/look-20/drift.txt`): every pair is still a "mismatch".

| Frame           | LOOK-13 pixels differ | LOOK-20 pixels differ | DSSIM |
| --------------- | --------------------- | --------------------- | ----- |
| LoL 2.1 s       | 21-36% (range)        | 36.08%                | 16736 |
| LoL 2.7 s       | 21-36% (range)        | 26.01%                | 18423 |
| LoL 4.0 s       | 21-36% (range)        | 25.90%                | 24401 |
| Template 21 s   | 1.2%                  | 1.35%                 | 1270  |
| Template 26.5 s | 2.0%                  | 2.06%                 | 9501  |
| Template 45.5 s | 1.95%                 | 1.95%                 | 1773  |
| Template 57.5 s | 2.9%                  | 2.91%                 | 3569  |
| WEBTOON 12.2 s  | 21-36% (range)        | 22.33%                | 21175 |
| WEBTOON 27.0 s  | 21-36% (range)        | 17.78%                | 22929 |

For WEBTOON, the export (640 wide) is cropped to the reference's 638. Single frames barely move
because the differences are art (footage, comic panels) or line placement by a few pixels. The gains
are in motion and timing, which drift does not see.

**Elements re-judged** after LOOK-20 (side-by-sides in `.gg/runs/look-20/<video>/compare.png`, viewed):

| Video    | Element                              | Result  | Note                                                                                           |
| -------- | ------------------------------------ | ------- | ---------------------------------------------------------------------------------------------- |
| LoL      | Bracket mark and arrow fly-in        | matched | Traced outline; fly-in, snap at 0.27 s and shrink line up frame for frame on the sheet.        |
| LoL      | 3D rock                              | partial | Real 3D turn of a low-poly stand-in; the rock texture is an asset.                             |
| LoL      | LOL wall zoom and scroll             | partial | Rows slide against each other while it zooms; no glass swirl (asset).                          |
| LoL      | ESPORTS textured type                | partial | Noise texture inside the letters on a smoky plate; reads as textured, not the reference smoke. |
| LoL      | Ice, tunnel, fire and dust           | partial | Particles in the right places and colours; no smoke shading, the fire is a cloud of dots.      |
| LoL      | End-card wordmark and morph          | matched | Traced letters and holes; the mark morphs in 0.25 s; turns cyan at 6 s.                        |
| LoL      | Player footage                       | missing | Grey stand-in clip (asset).                                                                    |
| WEBTOON  | Composition per shot                 | partial | Every shot has its own measured layout and colours; the comic art is still missing.            |
| WEBTOON  | Camera moves                         | partial | Measured keys with a by-eye gain; moves land in most shots (export 2-97% moving).              |
| WEBTOON  | Badge logo                           | matched | Traced outline, letters and counters.                                                          |
| WEBTOON  | Halftone and stripe cards            | partial | Textures on the cards; no spray paint.                                                         |
| WEBTOON  | Sparks, lightning, shatter           | partial | Spark and streak particles at the measured beats; no lightning bolts or glass.                 |
| Template | Wipes at 3, 24, 28, 36.5, 46.5, 59 s | matched | Measured paths, crisp edges, the end wipe finishes at 58.8 s.                                  |
| Template | Hexagon network, traces, maze        | partial | Build stroke by stroke (stagger); the layouts are by eye.                                      |
| Template | Wireframe cube                       | partial | Real 3D turn with perspective; smaller and lighter strokes than the reference.                 |
| Template | Tilted ellipses                      | matched | Shape rotation (GFX-5).                                                                        |
| Template | 49-51 s fold                         | partial | Rays morph into the hexagon; the reference pivots each line, ours bends them.                  |
| Template | Dot ring, orbit rings                | partial | Measured sizes; ring counts by eye; drift on hairlines barely registers as motion.             |
| Template | World map                            | missing | Still hatch rows (asset).                                                                      |

Plainly: timing, wipes, logos and the LoL opening and end card now match the reference frame by
frame. WEBTOON finally changes composition every shot. What still looks clearly worse is all art:
footage, comic panels, the rock texture, the world map. Second to that, the template's line drift
is too gentle to count as motion.

## Real assets, VFX and a template motion pass (LOOK-22)

The LOOK-20 rebuilds again, with real art in place of the stand-ins, stock VFX overlays with blend
modes (FX-4) and the FX-5 `lightning`, `glass` and `smoke` particles. Scripts, assets, logs and
`compare.png` side-by-sides are in git-ignored `.gg/runs/look-22/`. `.gg/runs/look-20/` had been
deleted again; it was rebuilt by replaying the LOOK-20 session's shell calls, and the re-exports
reproduced the LOOK-20 counts exactly (LoL 123, WEBTOON 460, template 241) before anything changed.

**Assets** (all in `.gg/runs/look-22/assets/`, listed in `assets.json`). Pexels was not used: its key is not
in the keychain. Pixabay and kie.ai keys were. Brand-like references (LoL, WEBTOON) and any
brand-like footage in these rebuilds are for local testing only, not for publishing.

| Used for                       | Source                                           | Creator / prompt                                                                                                                                                                                                                    | Licence                 | Cost   |
| ------------------------------ | ------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- | ------ |
| LoL plate: gamer at desk       | Pixabay video 69861                              | byymac                                                                                                                                                                                                                              | Pixabay Content License | $0     |
| LoL plate: crowd               | Pixabay video 26531                              | ninosouza                                                                                                                                                                                                                           | Pixabay Content License | $0     |
| LoL plate: stage               | Pixabay video 1630                               | Coverr-Free-Footage                                                                                                                                                                                                                 | Pixabay Content License | $0     |
| LoL splash overlay (screen)    | Pixabay video 15721                              | panpanzer                                                                                                                                                                                                                           | Pixabay Content License | $0     |
| LoL fire overlay (screen)      | Pixabay video 212968                             | olenchic                                                                                                                                                                                                                            | Pixabay Content License | $0     |
| LoL gold, WEBTOON sparks (add) | Pixabay video 208675                             | olenchic                                                                                                                                                                                                                            | Pixabay Content License | $0     |
| LoL ESPORTS smoke (screen)     | Pixabay video 135573                             | sacral75                                                                                                                                                                                                                            | Pixabay Content License | $0     |
| LoL rock                       | kie.ai `generate_image`, draft                   | "A single jagged dark boulder floating on a pure white background, low-poly faceted volcanic rock with patches of bright green moss, dramatic studio light, isolated object, centred, photorealistic 3D render, no shadow, no text" | generated               | $0.025 |
| WEBTOON panels (9)             | kie.ai `generate_image`, draft, 16:9             | Subject + style suffix (below)                                                                                                                                                                                                      | generated               | $0.225 |
| Template world map             | Wikimedia Commons `BlankMap-World-noborders.png` | land masked with concentric rings in `#1d1941` (ImageMagick)                                                                                                                                                                        | public domain           | $0     |

WEBTOON panel subjects, each followed by "Comic panel illustration, modern Korean webtoon style,
bold black ink lines, flat cel shading, halftone dots, neon lime green and deep emerald palette with
purple and hot pink accents, dynamic composition, no text, no speech bubbles, no logos":

- winged woman in dark armour hovering, glowing wing veins;
- wild dark-haired boy grinning, sharp teeth, yellow eyes, jungle vines;
- tall calm man in a white shirt in a flowering jungle, a green creature in the leaves;
- hand holding a white lily among purple and yellow flowers;
- tough man's bruised face, bleeding nose, intense stare;
- quiet teenage boy, hair over one eye, school uniform;
- two teenage boys clashing, white and pink shards between them;
- young man in a black coat looking back with one glowing yellow eye, rooftops;
- big friendly green-skinned ogre, smirk, arms folded, purple mist (the first wording, "brute", was
  refused by the provider's filter and not charged).

**Spend:** $0.250 of the $5.00 project budget (`journal.budget()`: 250,000 of 5,000,000 micro-USD),
ten draft images at $0.025. No final-quality images: at 640x360 the drafts already read cleanly, so
the planned one or two finals were skipped.

What changed per video:

- **LoL** (`v1080.ts`):
  - The grey stand-in is replaced with three Pixabay plates (desk, crowd, stage), desaturated and
    contrast-raised to match the reference's grey player shots, cut to the measured shots.
  - The generated rock sits on a white image ground with `multiply`, so its white background drops out.
  - ESPORTS: stock smoke with `screen` over the letters, plus FX-5 smoke particles and a glass
    shatter of 36 shards.
  - Footage shots: a splash overlay (`screen`) and FX-5 lightning on the hit beats.
  - End card: gold sparks (`add`) and fire (`screen`) over the wordmark.
  - Round 2: the wall settles by 0.62 s so it holds still for part of the shot, as in the reference.
- **WEBTOON** (`v360.ts`):
  - Each shot's two biggest cards carry a generated panel as an image texture, with the halftone kept
    as an overlay rect; the shot's lead panel fills the background under the shot colour.
  - FX-5 glass (24 shards) at 18.6 s, lightning at 23.1 s, plus the sparks overlay with `add`.
  - Round 2: each shot's move plays over the first 62% of the shot, then holds.
- **Template** (`template.ts`), motion pass:
  - Strokes 1.6x heavier, cube 250 px.
  - Floating shapes drift 2.5x further and spin 2x; a filled pentagon and a bigger cyan quad.
  - Ring field and satellite rings spin (70° and -120°) and slide; orbit cluster scales 1.3x → 0.8x
    while turning 75°.
  - The world map (two half images, see Gaps) holds, then zooms 1.0x → 1.08x while panning.
  - The word section pushes to 1.45x by 3.9 s.

**Compare rounds** (`compare_reference` on range drafts starting after frame 0; moving frames,
reference / draft, cuts skipped):

| Video    | Range (frames) | Round 1   | Round 2   |
| -------- | -------------- | --------- | --------- |
| LoL      | 30-88          | 38 / 47   | 38 / 43   |
| LoL      | 73-126         | 38 / 46   | 38 / 46   |
| LoL      | 126-211        | 26 / 35   | 26 / 35   |
| WEBTOON  | 108-338        | 128 / 172 | 128 / 125 |
| WEBTOON  | 338-900        | 313 / 357 | 313 / 274 |
| Template | 450-1100       | 385 / 277 | 385 / 276 |
| Template | 1100-1781      | 193 / 55  | 193 / 57  |

Notes used as advice: "draft still 0% of frames, reference 22%" on the LoL wall led to the settle;
the WEBTOON surplus led to the hold. On the template, round 2 barely moved: shapes drifting at a
floating pace still change the mean grey by under one level per frame, and faster drift stops
reading as floating. The motion pass mostly came from spin and scale on big filled shapes and the map.

**Whole-video moving frames**, both counters (pinned FFmpeg 8.1.2):

| Video    | `count.ts` (cuts kept): ref / LOOK-20 / LOOK-22 | `scripts/compare-reference.ts` (cuts skipped): ref / LOOK-20 / LOOK-22 |
| -------- | ----------------------------------------------- | ---------------------------------------------------------------------- |
| LoL      | 103 / 123 / 121                                 | 95 / 116 / 114                                                         |
| WEBTOON  | 499 / 460 / 445                                 | 479 / 439 / 422                                                        |
| Template | 750 / 241 / 418                                 | 741 / 232 / 409                                                        |

The template moved from 241 to 418 of the reference's 750: a real gain, still short. LoL is about the
same (still overshoots by 18). WEBTOON lost 15: the round 2 holds overcorrected the second half.

**Export times** (`render export done in`, NVENC): LoL 49,833 ms (LOOK-20: 40,303; today's
re-export of the recovered LOOK-20 script: 37 s), WEBTOON 55,262 ms (LOOK-20: 124,364; recovered
re-export: 59 s), template 201,766 ms (LOOK-20: 165,484; recovered re-export: 170 s). Stock overlays
add about 10 s to LoL; the template's heavier, spinning shapes add about 30 s.

**Drift** (`eyes/drift.mjs` at the LOOK-13 times, WEBTOON cropped to 638 wide; JSON in
`.gg/runs/look-22/drift.txt`): still "mismatch" on every pair.

| Frame           | LOOK-20 pixels differ | LOOK-22 pixels differ | LOOK-22 DSSIM |
| --------------- | --------------------- | --------------------- | ------------- |
| LoL 2.1 s       | 36.08%                | 36.08%                | 16736         |
| LoL 2.7 s       | 26.01%                | 25.99%                | 18219         |
| LoL 4.0 s       | 25.90%                | 40.14%                | 24755         |
| Template 21 s   | 1.35%                 | 2.11%                 | 1449          |
| Template 26.5 s | 2.06%                 | 2.36%                 | 9657          |
| Template 45.5 s | 1.95%                 | 2.50%                 | 2107          |
| Template 57.5 s | 2.91%                 | 3.14%                 | 3779          |
| WEBTOON 12.2 s  | 22.33%                | 25.73%                | 26618         |
| WEBTOON 27.0 s  | 17.78%                | 20.82%                | 25793         |

Pixel drift rose almost everywhere: real art and heavier strokes put more pixels in different places
than flat stand-ins did (LoL 4.0 s is a footage frame; the plate is a different person). Drift
can't tell "closer in kind" from "closer per pixel", so the side-by-sides decide the verdicts below.

**Elements re-judged** (side-by-sides in `.gg/runs/look-22/<video>/compare.png`, viewed):

| Video    | Element                    | LOOK-20 | LOOK-22 | Note                                                                                          |
| -------- | -------------------------- | ------- | ------- | --------------------------------------------------------------------------------------------- |
| LoL      | Player footage             | missing | partial | Real grey stage, crowd and desk plates; different people and framing.                         |
| LoL      | 3D rock                    | partial | partial | Generated mossy rock reads as the reference rock; it scales, but no 3D turn on an image.      |
| LoL      | ESPORTS textured type      | partial | partial | Real smoke drifting through the letters plus smoke particles and a shatter; closer.           |
| LoL      | Lightning, fire, gold      | partial | matched | Bolts on the hit beats; stock fire and gold sparks over the end card read like the reference. |
| LoL      | Mark, wordmark, morph      | matched | matched | Unchanged.                                                                                    |
| WEBTOON  | Comic art                  | missing | partial | Generated panels on every shot in the right palette; different characters and drawing.        |
| WEBTOON  | Composition per shot       | partial | partial | Now art-filled like the reference.                                                            |
| WEBTOON  | Lightning, shatter, sparks | partial | matched | FX-5 glass at 18.6 s, bolts and `add` sparks at 23.1 s.                                       |
| WEBTOON  | Spray paint                | missing | missing | No usable stock texture was fetched.                                                          |
| Template | World map                  | missing | matched | Public-domain map in concentric-ring line art; the reference's look at 38 and 42 s.           |
| Template | Continuous motion          | partial | partial | 241 → 418 moving frames of 750; shots 5, 9 and 10 still hold too still.                       |
| Template | Wireframe cube             | partial | partial | Bigger, heavier strokes; closer in weight.                                                    |

Plainly: assets closed most of the "missing" rows for $0.25. Footage and panels are generic stand-ins
for specific brand shots, so they read as the same kind of video, not the same video. The template
moves much more but still about half as much as the reference.

## Workarounds removed and template motion keyed per shot (LOOK-23)

The LOOK-22 rebuilds again, on the engine after RENDER-9 to RENDER-13, with element notes. Scripts
and renders are in git-ignored `.gg/runs/look-23/`. No engine code changed.

**What was lost and recovered.** Most of `.gg/runs/look-22/` and all of `look-20/` were gone.
`recover/recover.py` replayed only the file writes and edits from the two session logs; the measured
inputs were re-run. The stock clips were fetched again by the same Pixabay IDs ($0). The ten draft
images were regenerated from the same prompts, so the art differs from LOOK-22's.

**Baseline** (recovered scripts, unchanged, `compare-reference.ts`): template 409 (exactly
LOOK-22's), WEBTOON 430 (was 422), LoL 133 (was 114). The LoL gap is not explained: new art and
engine changes both happened in between.

**Workarounds removed.**

| LOOK-22 workaround              | Now                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------- |
| Rock multiplied onto white      | Transparent cutout on a video track between the white ground and the arrows     |
| Map split in two halves         | One 1700x720 image texture                                                      |
| Linear keys on video and images | Eased keys restored; full exports run                                           |
| Silent copies of stock clips    | Downloaded clips with their audio (black-and-white copies keep it), items muted |
| Overlays cut at the fade point  | `opacityPermille` fades                                                         |

**Assets and spend.** `journal.budget()`: **$0.438** of $5.00 (438,101 micro-USD). Ten drafts
($0.25) and four final-quality `generate_image` shots with a crop of a reference frame as input
($0.043 to $0.049 each): the LoL rock and three WEBTOON panels (dragonfly fighter, profile with
flowers, villain). Stock: the seven Pixabay videos in the LOOK-22 table. Pexels was not used (no
key in the keychain). The crops were uploaded to kie.ai for those four calls. Brand footage, the
crops and everything made from them stay local-only and out of git.

**Template motion.** `measured.ts` dumps every `measureReference` element track per shot. The
floating shapes (18-25 s) are driven straight from those tracks. The other still shots were keyed
from the reference frames, the tracks and a second-by-second moving map (`motionmap.ts`,
`persec.py`): traces, hex collapse, ring clusters, map zoom, turning words, maze and ray fold. The
slow global push-in on the words section is gone.

**Note rounds.** Two rounds per video of `compare_reference` with `elements: true` on range drafts:
LoL 30-88 and 73-126, WEBTOON 108-338 and 338-900, template 450-1100 and 1100-1781. LoL 126-211
could not be rendered as a range (see Gaps). The flat cards first added for WEBTOON's "missing"
notes were removed after looking at the frames: they hid the art.

**Moving frames** (pinned FFmpeg 8.1.2):

| Video    | `count.ts` (cuts kept): ref / LOOK-22 / LOOK-23 | `compare-reference.ts` (cuts skipped): ref / LOOK-22 / LOOK-23 |
| -------- | ----------------------------------------------- | -------------------------------------------------------------- |
| LoL      | 103 / 121 / 140                                 | 95 / 114 / 133                                                 |
| WEBTOON  | 499 / 445 / 447                                 | 479 / 422 / 424                                                |
| Template | 750 / 418 / 530                                 | 741 / 409 / 521                                                |

The template gained 112 moving frames and is still 220 short. LoL overshoots by 38 (it already did
in the unchanged baseline). WEBTOON is level.

**Export times** (`render export done in`, NVENC): LoL 46,289 ms (LOOK-22: 49,833), WEBTOON
59,893 ms (LOOK-22: 55,262), template 228,226 ms (LOOK-22: 201,766).

**Drift** (`eyes/drift.mjs` at the LOOK-13 times, WEBTOON cropped to 638 wide): "mismatch" on every
pair.

| Frame           | LOOK-22 pixels differ | LOOK-23 pixels differ | LOOK-23 DSSIM |
| --------------- | --------------------- | --------------------- | ------------- |
| LoL 2.1 s       | 36.08%                | 36.08%                | 16737         |
| LoL 2.7 s       | 25.99%                | 29.07%                | 11524         |
| LoL 4.0 s       | 40.14%                | 41.28%                | 22170         |
| Template 21 s   | 2.11%                 | 1.05%                 | 1278          |
| Template 26.5 s | 2.36%                 | 2.33%                 | 9635          |
| Template 45.5 s | 2.50%                 | 1.77%                 | 1727          |
| Template 57.5 s | 3.14%                 | 3.14%                 | 3658          |
| WEBTOON 12.2 s  | 25.73%                | 25.88%                | 26936         |
| WEBTOON 27.0 s  | 20.82%                | 20.91%                | 24908         |

**Elements re-judged** (`compare.png` per video, viewed):

| Video    | Element                | LOOK-22 | LOOK-23 | Note                                                                                 |
| -------- | ---------------------- | ------- | ------- | ------------------------------------------------------------------------------------ |
| LoL      | 3D rock                | partial | matched | Final-quality rock reads as the reference's; it turns in 2D only.                    |
| LoL      | Player footage         | partial | partial | Generic plates, different people.                                                    |
| LoL      | Ice splash             | partial | partial | Larger, but flat shards where the reference has ice chunks.                          |
| LoL      | ESPORTS type           | partial | partial | Solid white and larger; the dark smoke behind it is lighter than the reference.      |
| LoL      | LOL wall               | partial | partial | Fewer words, no liquid swirl.                                                        |
| LoL      | Tunnel brackets        | partial | partial | Corner bars added; the mark still differs.                                           |
| LoL      | End-card fire and dust | matched | partial | Side by side it is a round blue-edged burst, not the reference's orange dust cloud.  |
| LoL      | Mark, wordmark, morph  | matched | matched | Unchanged.                                                                           |
| WEBTOON  | Comic art              | partial | partial | Three final panels follow reference shots closely; other shots are still generic.    |
| WEBTOON  | Composition per shot   | partial | partial | The biggest visible gap: flat colour cards cover art where the reference has panels. |
| WEBTOON  | Titles and end type    | partial | partial | Unchanged.                                                                           |
| WEBTOON  | Spray paint            | missing | missing | No texture.                                                                          |
| Template | World map and arcs     | matched | matched | One image; it now zooms into the next section.                                       |
| Template | Cube and tile          | partial | partial | Unchanged in look.                                                                   |
| Template | Floating shapes        | partial | partial | Now follow measured paths; shapes are simpler and some differ in kind.               |
| Template | Ring clusters          | partial | partial | Larger and placed like the reference; less turning.                                  |
| Template | Words and lines, rays  | partial | partial | Words and lines now turn; the ray fold is a simpler shape.                           |
| Template | Hex network            | partial | partial | Collapses before the cube; the triangle lattice is still missing.                    |
| Template | Continuous motion      | partial | partial | 521 of 741; 21-23 s and 35 s are still much stiller than the reference.              |

## Gaps

| Element                                 | Kind              | What                                                                                                                                                                                                         | Phase                                                                                  |
| --------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------- |
| Footage, illustrations, 3D objects      | missing asset     | LOOK-22 filled them: Pixabay plates, generated rock and panels, public-domain map. Still generic, not the brand shots; tunnel and spray paint still missing                                                  | closed by LOOK-22 (tunnel, spray paint: no phase yet)                                  |
| Brand fonts and logos                   | missing asset     | LoL wordmark face, WEBTOON logo and rounded title face; template's wide sans now close with Archivo 900 expanded                                                                                             | no phase yet                                                                           |
| Music                                   | missing asset     | No music for any reference                                                                                                                                                                                   | no phase yet                                                                           |
| Lottie in the rebuilds                  | missing asset     | FX-1 Lottie layers untested here: no Lottie file was supplied                                                                                                                                                | no phase yet                                                                           |
| Stroked shapes and draw-on              | missing feature   | Hairline, dotted and dashed circles, polygons, arcs, rounded traces, trim-path reveal: all used in LOOK-13                                                                                                   | closed by SHAPE-1, SHAPE-2                                                             |
| Particles and organic effects           | missing feature   | Fire and dust sweep, ice, sparkles: particles used in LOOK-20. Lightning bolts, glass shatter and shaded smoke added as particle shapes                                                                      | closed by FX-2 and FX-5                                                                |
| Texture and matte on type               | missing feature   | Noise inside ESPORTS and halftone or stripes on cards used in LOOK-20; spray paint still missing                                                                                                             | closed by FX-3                                                                         |
| Graphics text weight, italic, outline   | missing feature   | Used in LOOK-13: Archivo 900 expanded words, 900 italic titles, outline-only NOW and wordmark                                                                                                                | closed by GFX-2                                                                        |
| Layers bleeding off-frame               | missing feature   | Used in LOOK-13: LOL wall and ESPORTS bleed past every edge                                                                                                                                                  | closed by GFX-3                                                                        |
| Per-layer rotation and shadow           | missing feature   | Used in LOOK-13: tilted, shadowed collage cards and logo                                                                                                                                                     | closed by GFX-3                                                                        |
| Shape layer rotation                    | missing feature   | Shape layers have no rotation: a tilted ellipse needs its own item turned about the frame centre                                                                                                             | closed by GFX-5                                                                        |
| Shape wipes                             | missing feature   | Circle and chevron wipes as masks (LOOK-13); RGB glitch hit still static bars                                                                                                                                | closed by GFX-4 (glitch: no phase yet)                                                 |
| Staggered draw-on inside one item       | missing feature   | Hexagon network, traces, maze and rings build stroke by stroke in LOOK-20                                                                                                                                    | closed by GFX-6                                                                        |
| 3D motion                               | missing feature   | LOOK-20: wireframe cube and rock turn in 3D; the tunnel is still flat brackets                                                                                                                               | closed by GFX-8                                                                        |
| Graphics colours are literal hex        | quality shortfall | Used in LOOK-13: every script names palette roles (bg, ink, accent, accent2, surface, sub)                                                                                                                   | closed by GFX-1                                                                        |
| draft_look misses small accents         | quality shortfall | Pink kept on cpu; lime (a spread gradient) still missed                                                                                                                                                      | closed by LOOK-12                                                                      |
| Accent ranking flips on near ties       | quality shortfall | WEBTOON: cpu pink 1.3% > violet 1.1%, cuda tied at 1.2% picks violet; accent2 flips with sub-point share noise                                                                                               | closed by LOOK-15                                                                      |
| draft_look grade on graphic videos      | quality shortfall | Grade hints read flat plates as a grade (tint -0.5, contrast +0.5); harmless with `gradeGraphics` off, but wrong for footage                                                                                 | no phase yet                                                                           |
| Cut count on wipe-based edits           | quality shortfall | 12 shots (median 4.2 s), was 5; draw-ons and morphs are reported as beats, not cuts                                                                                                                          | closed by LOOK-11, LOOK-14                                                             |
| Soft edges on moved or scaled graphics  | quality shortfall | Cause: export motion blur (RENDER-4); LOOK-13 shows fast mask wipes as 8 stepped bands. A per-item blur switch would let crisp wipes and blurred motion share a video                                        | closed by RENDER-4; per-item switch built in RENDER-6 (`motionBlur` on graphics items) |
| Export time with many keyed graphics    | quality shortfall | LOOK-23: template 228 s, WEBTOON 60 s, LoL 46 s. RENDER-14 `/bench` medians: 195 → 100 s, 58 → 51 s, 42 → 35 s with identical frames; shadowed textured cards and dot particles are still the costly drawing | partly closed by RENDER-14                                                             |
| Graphics always above video items       | engine limit      | All graphics tracks composite over every video and image item, so a footage or image overlay can't sit between two graphics layers (LOOK-22 rock workaround)                                                 | closed by RENDER-9                                                                     |
| Range draft fails after clip audio ends | engine bug        | With muted clip audio in the project, LoL range 126-211 (and 100-200) fails in AAC (exit 234); the full export works                                                                                         | fixed: a range puts the audio mix in its own filter graph                              |
| Last frames of a short clip go black    | engine bug        | LoL footage items of 6-10 frames rendered their last 2 frames black (LOOK-23): setpts truncated the start shift, and FFmpeg 7.1 dropped the clip's final frame                                               | fixed: rounded shift, half-frame windows, spare frames per clip                        |
| Muted clip audio breaks range drafts    | engine bug        | A clip whose audio is silent (-96 dB) fails a range draft in loudnorm/AAC (exit 234); LOOK-22 used video-only copies                                                                                         | fixed by RENDER-12                                                                     |
| Long FFmpeg command on Windows          | engine bug        | Eased keys on video and image items expand to long expressions; a full draft hit ENAMETOOLONG (41k chars). Needs `-filter_complex_script`; LOOK-22 used linear keys                                          | fixed in RENDER-11                                                                     |
| Image textures capped at 1024 px        | engine bug        | A full-frame image texture squashes and tiles at 1080p (tile cap 1024) while 640 drafts look right; LOOK-22 split the map into two halves                                                                    | closed by RENDER-10                                                                    |
| No opacity keys on video items          | missing feature   | Video and image items can't fade; LOOK-22 overlays end at the fade point instead                                                                                                                             | closed by RENDER-13                                                                    |
| Range drafts drop graphics              | engine bug        | A render_draft or compare_reference range starting after frame 0 renders no graphics (LOOK-20); likely the graphics input offset against the range trim                                                      | closed by RENDER-7                                                                     |

GFX-2 finding: `@napi-rs/canvas` drives Archivo's variable `wdth` axis from `fontStretch` (WIDE at
900: 114.8 px normal, 136.7 px expanded), so no static wide instance is bundled. Setting `font`
resets `fontStretch`, so it is set after; italic needs faces registered with descriptors.

Top gaps after LOOK-22 (engine limits in item 2 are closed by RENDER-9 to RENDER-13), ranked by how much closer they would get the three rebuilds:

1. Template motion: 418 of 750 moving frames; slow floating drift stays under the motion threshold, so the remaining gap needs the reference's faster spins and redraws per shot.
2. Engine limits found with real assets: graphics can't sit under footage, image textures cap at 1024 px (wrong at 1080p, hidden in drafts), long FFmpeg commands on Windows, muted audio breaking range drafts, no opacity keys on video items.
3. Art specificity: generic stock and generated art reads as the same kind of video, not the same shots; brand footage and fonts stay local-only.
4. Texture and particle render cost (partly closed by RENDER-14: WEBTOON 51 s, LoL 35 s for 7 s).
5. Template export time (RENDER-14: 100 s for 59 s).
