# Reference replication (LOOK-8, LOOK-10, LOOK-13)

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

| Element                        | Result  | Note                                                                                                                                                                                |
| ------------------------------ | ------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Scene timing, order, plates    | matched | Times from 1 fps and 4 fps frames plus an FFmpeg scene pass; plates from `palette.mjs`.                                                                                             |
| Circuit traces, dot grid, maze | partial | LOOK-13: line shapes with rounded bends, dotted runs and end dots, drawn on; same look. The maze layout is invented, not the reference's.                                           |
| Diagonal lines (rays, pivots)  | partial | LOOK-13: stroked rays drawing out of the centre; the 49-51 s fold into a hexagon is a cut to a drawn-on hexagon, not a fold.                                                        |
| Orbiting dots                  | partial | Item rotation keyframes about the frame centre orbit a dot (was "matched"; drift shows it is a stand-in).                                                                           |
| Hexagon network                | partial | LOOK-13: real pointy-top hexagons, lattice centre and line icons drawing on; the whole network draws at once where the reference builds it hexagon by hexagon.                      |
| Wireframe cube                 | partial | LOOK-13: iso wireframe (hexagon plus Y, vertex dots) drawing on and turning in 2D; no 3D turn.                                                                                      |
| Orbit rings, end-card rings    | partial | LOOK-13: hairline, dotted and dashed rings and arcs drawing on; close to the reference (2.0% pixels differ at 26.5 s, 2.9% at 57.5 s); ring sizes and counts are by eye.            |
| Floating polygons              | partial | LOOK-13: dotted pentagon, outline ellipse, filled quad, triangle, dotted arc; closest scene (1.2% pixels differ at 21 s). The tilted ellipse is upright: shape layers can't rotate. |
| World map                      | partial | Hatch rows as line shapes, red arcs drawing on; the continents are still crude blobs, and the reference hatches in concentric lines.                                                |
| Circle wipes                   | partial | LOOK-13: ellipse mask scaled by `maskScalePermille`; masks the content properly. The default export blur draws fast mask edges as 8 visible stepped bands.                          |
| Push and downward wipes        | partial | LOOK-13: chevron-notched polygon mask sliding in; right shape, timing by eye (reference push is slower), same stepped blur on the edge. Downward wipe still a plain slide.          |
| Words on lines                 | partial | LOOK-13: Archivo 900 expanded, lowercase; close to the reference face (1.95% pixels differ at 45.5 s).                                                                              |
| End-card type                  | partial | LOOK-13: Archivo 500 and 800 expanded caps inside hairline and dotted rings; layout close.                                                                                          |
| Music                          | missing | No audio placed.                                                                                                                                                                    |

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

## Gaps

| Element                                | Kind              | What                                                                                                                                                                  | Phase                                              |
| -------------------------------------- | ----------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| Footage, illustrations, 3D objects     | missing asset     | Player footage, comic art, rock, tunnel, world-map line art (LOOK-13: hatch rows as line shapes are still blobs)                                                      | no phase yet                                       |
| Brand fonts and logos                  | missing asset     | LoL wordmark face, WEBTOON logo and rounded title face; template's wide sans now close with Archivo 900 expanded                                                      | no phase yet                                       |
| Music                                  | missing asset     | No music for any reference                                                                                                                                            | no phase yet                                       |
| Lottie in the rebuilds                 | missing asset     | FX-1 Lottie layers untested here: no Lottie file was supplied                                                                                                         | no phase yet                                       |
| Stroked shapes and draw-on             | missing feature   | Hairline, dotted and dashed circles, polygons, arcs, rounded traces, trim-path reveal: all used in LOOK-13                                                            | closed by SHAPE-1, SHAPE-2                         |
| Particles and organic effects          | missing feature   | Fire and dust sweep, ice, sparkles, lightning, shatter, smoke                                                                                                         | no phase yet                                       |
| Texture and matte on type              | missing feature   | Footage or texture inside letters (ESPORTS smoke), halftone and spray on cards                                                                                        | no phase yet                                       |
| Graphics text weight, italic, outline  | missing feature   | Used in LOOK-13: Archivo 900 expanded words, 900 italic titles, outline-only NOW and wordmark                                                                         | closed by GFX-2                                    |
| Layers bleeding off-frame              | missing feature   | Used in LOOK-13: LOL wall and ESPORTS bleed past every edge                                                                                                           | closed by GFX-3                                    |
| Per-layer rotation and shadow          | missing feature   | Used in LOOK-13: tilted, shadowed collage cards and logo                                                                                                              | closed by GFX-3                                    |
| Shape layer rotation                   | missing feature   | Shape layers have no rotation: a tilted ellipse needs its own item turned about the frame centre                                                                      | no phase yet                                       |
| Shape wipes                            | missing feature   | Circle and chevron wipes as masks (LOOK-13); RGB glitch hit still static bars                                                                                         | closed by GFX-4 (glitch: no phase yet)             |
| Staggered draw-on inside one item      | missing feature   | drawPermille draws every stroke of an item at once; the hexagon network builds one hexagon at a time, which needs one item per stroke                                 | no phase yet                                       |
| 3D motion                              | missing feature   | Rotating wireframe cube (LOOK-13: 2D iso wireframe only), tunnel frame                                                                                                | no phase yet                                       |
| Graphics colours are literal hex       | quality shortfall | Used in LOOK-13: every script names palette roles (bg, ink, accent, accent2, surface, sub)                                                                            | closed by GFX-1                                    |
| draft_look misses small accents        | quality shortfall | Pink kept on cpu; lime (a spread gradient) still missed                                                                                                               | closed by LOOK-12                                  |
| Accent ranking flips on near ties      | quality shortfall | WEBTOON: cpu pink 1.3% > violet 1.1%, cuda tied at 1.2% picks violet; accent2 flips with sub-point share noise                                                        | closed by LOOK-15                                  |
| draft_look grade on graphic videos     | quality shortfall | Grade hints read flat plates as a grade (tint -0.5, contrast +0.5); harmless with `gradeGraphics` off, but wrong for footage                                          | no phase yet                                       |
| Cut count on wipe-based edits          | quality shortfall | 12 shots (median 4.2 s), was 5; draw-ons and morphs are reported as beats, not cuts                                                                                   | closed by LOOK-11, LOOK-14                         |
| Soft edges on moved or scaled graphics | quality shortfall | Cause: export motion blur (RENDER-4); LOOK-13 shows fast mask wipes as 8 stepped bands. A per-item blur switch would let crisp wipes and blurred motion share a video | closed by RENDER-4 (per-item switch: no phase yet) |
| Export time with many keyed graphics   | quality shortfall | Template (59 s, 74 graphics items) 330 s in LOOK-10, 172 s in LOOK-13 (RENDER-3); against 9.4 s for the 7 s sting; blend is 106 s of the 172 s                        | no phase yet                                       |

GFX-2 finding: `@napi-rs/canvas` drives Archivo's variable `wdth` axis from `fontStretch` (WIDE at
900: 114.8 px normal, 136.7 px expanded), so no static wide instance is bundled. Setting `font`
resets `fontStretch`, so it is set after; italic needs faces registered with descriptors.

Top gaps after LOOK-13, ranked by how much closer they would get the three rebuilds:

1. Art assets (footage, comic art, 3D, map line art): now the main thing between videos 1-2 and their references.
2. Particle and texture effects (fire sweep, smoke type, sparkles, halftone and spray).
3. Per-item motion blur switch (crisp wipes beside blurred motion; every fast wipe in video 3 bands).
4. Staggered draw-on inside one item (hexagon network, maze, traces build stroke by stroke).
5. Template export time (172 s for 59 s).
6. Shape layer rotation and 3D (accent near ties closed by LOOK-15).
