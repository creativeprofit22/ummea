# Reference replication (LOOK-8, LOOK-10)

Three user-supplied references, rebuilt in ummea on 2026-12-17 with `draft_look` plus existing
tools (`edit_timeline`, `motion_preset`, `import_media`, `export_video`), called directly from a
scratch script with no model (video 3 on 2026-12-17 under LOOK-10). Exports and side-by-side
frames are in git-ignored `.gg/runs/look-8/<video>/` and `.gg/runs/look-10/template/`
(`compare.png`: reference above rebuild). No new engine features were built; everything missing
is a gap below.

Plainly: the rebuilds match **timing, cut structure, palette and layout**, and look clearly
worse everywhere the reference relies on art (illustration, 3D, particles, textured type) or on
thin strokes (all of video 3). They are animatics of the references, not replicas.

## 1. LoL Esports sting (`mxs5l5uw-m2-res_1080p_8_.mp4`, 1920x1080, 7.0 s): rebuilt

Breakdown: 7 shots (cuts 2.43, 2.93, 3.13, 3.43, 3.77, 4.2 s). White plate with a small bracket
logo mark and a 3D rock (0-1.7 s); tiled condensed "LOL" wall with a liquid-glass swirl (1.7-2.4);
two-row "ESPORTS" in huge textured smoky type (2.4-2.9); black-and-white player footage under cyan
ice particles, a 3D tunnel frame and a giant cyan bracket mark (2.9-4.2); black plate with the
"LOL ⤢ ESPORTS" wordmark revealed by a gold fire and dust sweep, turning cyan at 6 s (4.2-7.0).
Music sting, -15.2 LUFS, LRA 3.2 LU (not checked by ear). draft_look: bg #050505, ink #f4f4f4,
accent #1cd1e3, contrast +0.5, saturation -0.41, motion pop. Rebuild: 8 undo steps, exported in
about 10 s.

| Element                      | Result  | Note                                                                                          |
| ---------------------------- | ------- | --------------------------------------------------------------------------------------------- |
| Shot timing and order        | matched | Same cut frames.                                                                              |
| Palette (black, white, cyan) | matched | Straight from draft_look.                                                                     |
| Bracket logo mark            | partial | Drawn from eight rects; no arrows, no draw-on.                                                |
| 3D rock, liquid swirl, ice   | missing | Assets.                                                                                       |
| "LOL" wall                   | partial | Grid of text; reference bleeds off-frame and is larger.                                       |
| "ESPORTS" textured type      | partial | Right layout, flat white Anton, no smoke texture.                                             |
| Player and stage footage     | missing | Grey noise stand-in clip.                                                                     |
| Tunnel frame                 | missing | 3D.                                                                                           |
| Wordmark end card            | partial | Layout and cyan switch match; no fire sweep, Anton not the wordmark, ⤢ glyph is a thin arrow. |
| Music and sound              | missing | No audio placed.                                                                              |

## 2. WEBTOON promo (`mxs5l5uq-m2-res_360p.mp4`, 638x360, 30.0 s): rebuilt

Breakdown: 19 shots (median 1.3 s, p10 0.39 s, p90 2.88 s), first cut 2.17 s. Logo on black, an RGB
glitch hit, then a run of illustrated comic panels in a green-purple-pink duotone, layered as
collage frames with halftone, sparkles, lightning and shatter; title cards in heavy rounded
italic display type ("JUNGLE JUICE", "THE STRONGEST FLORIST", "WEAK HERO", "VILLAIN TO KILL");
kinetic end run "ONLY ON WEBTOON", "JOIN MILLIONS", "FREE NOW NOW NOW" (outlined repeats); end card
logo, "START READING NOW" and store badges. Music, -13.5 LUFS, LRA 2.0 LU (not checked by ear).
draft_look: bg #1e4e4b, ink #ccc5b2, accent #2bc756, accent2 #1d8a59, surface #7e528c,
saturation +0.39, temperature +0.38, tint -0.5, pacing 0.39 / 1.3 / 2.88 s. Rebuild: 11 undo
steps, exported in under 3 s.

LOOK-12 re-measure (cpu decode): extra accents #f179b1 (pink, 1.3%) and #50318f (deep violet,
1.1%); draft_look now gives accent #2cc757, accent2 #f179b1, and the dull #1d8b5a moves to sub.
Lime is not kept: it is spread over a lit gradient, so no 15-ΔE gather reaches the 1% share.
LoL and the template drafts are unchanged (no vivid leftovers above 1%).

| Element                      | Result  | Note                                                           |
| ---------------------------- | ------- | -------------------------------------------------------------- |
| Shot timing and order        | matched | Same 19 cuts.                                                  |
| Green and purple palette     | matched | From draft_look.                                               |
| Pink and lime accents        | partial | Pink from draft_look since LOOK-12; lime still picked by eye.  |
| Comic illustrations          | missing | Assets; flat palette panels stand in.                          |
| Collage frames, tilted cards | partial | Flat rects; tilt and drop shadow closed by GFX-3; no halftone. |
| Glitch hit                   | partial | Static RGB bars.                                               |
| Title cards                  | partial | Right words and timing; regular weight, not heavy italic.      |
| Outlined "NOW" repeats       | partial | Filled text; no outline stroke on graphics text.               |
| Sparkles, lightning, shatter | missing | Effects.                                                       |
| Logo, store badges           | partial | Rect and text stand-ins.                                       |
| Music                        | missing | No audio placed.                                               |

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
tiltIn. Rebuild: about 70 graphics items, 8 undo steps, exported in 330 s (11,781 graphics draws).

| Element                        | Result  | Note                                                                                      |
| ------------------------------ | ------- | ----------------------------------------------------------------------------------------- |
| Scene timing, order, plates    | matched | Times from 1 fps and 4 fps frames plus an FFmpeg scene pass; plates from `palette.mjs`.   |
| Circuit traces, dot grid, maze | partial | Right-angle rect runs and square dots; no draw-on, no rounded corners, no dashes.         |
| Diagonal lines (rays, pivots)  | partial | One item per line, turned by item rotation about the frame centre; works, but no draw-on. |
| Orbiting dots                  | matched | Item rotation keyframes about the frame centre orbit a dot.                               |
| Hexagon network                | missing | No hexagon glyph in the bundled fonts; vertex dots and flat edges read as scattered dots. |
| Wireframe cube                 | missing | Two outlined □ glyphs turning; no 3D.                                                     |
| Orbit rings, end-card rings    | partial | ○ glyphs; stroke thickens with size, so rings are heavy donuts, never dashed or dotted.   |
| Floating polygons              | partial | △ □ ◇ ○ glyphs drift and turn; no pentagons, quads or ellipses, no dotted outlines.       |
| World map                      | partial | Hand-placed hatch rows; crude blobs, not the line-art map.                                |
| Circle wipes                   | partial | Scaled ● glyph; edge goes soft when scaled up and nothing masks the content inside.       |
| Push and downward wipes        | partial | Plate slides by position keyframes; square edge, not the chevron; edges look soft.        |
| Words on lines                 | partial | Layout and pop timing match; Archivo regular width, not the wide heavy face.              |
| Music                          | missing | No audio placed.                                                                          |

Looks worse where: every scene, because the reference is made of hairline and dotted strokes drawn
on over time and the rebuild only has filled rects and font glyphs that appear whole. The rings and
end card look clumsy (thick glyph rings crowd the text); the hexagon network and cube read as noise.
Plates, timing and the text scene hold up best.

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
faster old chain by default (`CUDA_FRAMES = "shrink"`) until replication runs show which beats are
better; set it to `"exact"` to switch.

## Gaps

| Element                                | Kind              | What                                                                                                                           | Phase              |
| -------------------------------------- | ----------------- | ------------------------------------------------------------------------------------------------------------------------------ | ------------------ |
| Footage, illustrations, 3D objects     | missing asset     | Player footage, comic art, rock, tunnel, world-map line art (confirmed: hatch rows are a crude stand-in)                       | no phase yet       |
| Brand fonts and logos                  | missing asset     | LoL wordmark face, WEBTOON logo, template's wide geometric sans; bundled fonts have no hexagon glyph                           | no phase yet       |
| Music                                  | missing asset     | No music for any reference                                                                                                     | no phase yet       |
| Stroked shapes and draw-on             | missing feature   | Confirmed: hairline circles, polygons, arcs, dashed and dotted strokes, rounded corners, trim-path reveal; glyph rings thicken | no phase yet       |
| Particles and organic effects          | missing feature   | Fire and dust sweep, ice, sparkles, lightning, shatter, smoke                                                                  | no phase yet       |
| Texture and matte on type              | missing feature   | Footage or texture inside letters (ESPORTS smoke)                                                                              | no phase yet       |
| Graphics text weight, italic, outline  | missing feature   | Text layers have no weight, width, italic or stroke (captions have weight); template needs wide heavy type                     | closed by GFX-2    |
| Layers bleeding off-frame              | missing feature   | Layer boxes stop at the frame edge (x, y >= 0); glyphs near the edge shrink to fit instead of cropping                         | closed by GFX-3    |
| Per-layer rotation and shadow          | missing feature   | One item per tilted card or diagonal line; rotation pivots only on the frame centre; no drop shadow                            | closed by GFX-3    |
| Shape and glitch transitions           | missing feature   | Masked wipes (circle, chevron), RGB glitch hit; a scaled ● glyph fakes a circle wipe but masks nothing                         | no phase yet       |
| 3D motion                              | missing feature   | Rotating wireframe cube (confirmed), tunnel frame                                                                              | no phase yet       |
| Graphics colours are literal hex       | quality shortfall | Text and rect colours don't follow the palette, so a new draft doesn't recolour them                                           | closed by GFX-1    |
| draft_look misses small accents        | quality shortfall | Six share-sorted swatches dropped small vivid accents; pink now kept, lime (a spread gradient) still missed                    | closed by LOOK-12  |
| draft_look grade on graphic videos     | quality shortfall | Grade hints read flat plates as a grade (tint -0.5, contrast +0.5); harmless with `gradeGraphics` off, but wrong for footage   | no phase yet       |
| Cut count on wipe-based edits          | quality shortfall | 12 shots (median 4.2 s), was 5; draw-ons and morphs are reported as beats, not cuts: 5 of 6 found, 52.5 s morph missed         | closed by LOOK-14  |
| Soft edges on moved or scaled graphics | quality shortfall | Sliding plates and scaled-up glyphs export with blurred edges (circle wipes, push wipes)                                       | closed by RENDER-4 |
| Export time with many keyed graphics   | quality shortfall | Video 3 (59 s, about 70 graphics items, most keyframed) took 330 s to export, against about 10 s for the 7 s sting             | no phase yet       |

GFX-2 finding: `@napi-rs/canvas` drives Archivo's variable `wdth` axis from `fontStretch` (WIDE at
900: 114.8 px normal, 136.7 px expanded), so no static wide instance is bundled. Setting `font`
resets `fontStretch`, so it is set after; italic needs faces registered with descriptors.

Top gaps, ranked by how much closer they would get the three rebuilds:

1. Stroked shapes with draw-on (blocks nearly all of video 3 and the bracket marks in video 1).
2. Graphics text weight, width, italic and outline (every title card in all three videos).
3. Palette-linked graphics colours (makes a draft_look actually restyle graphics).
4. Particle and texture effects (fire sweep, smoke type, sparkles).
5. Masked shape wipes (circle and chevron wipes carry most scene changes in video 3).
6. Small-accent swatches in draft_look (pink and lime in video 2): pink closed by LOOK-12.
