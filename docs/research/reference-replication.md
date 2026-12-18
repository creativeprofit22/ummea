# Reference replication (LOOK-8)

Three user-supplied references, rebuilt in ummea on 2026-12-17 with `draft_look` plus existing
tools (`edit_timeline`, `motion_preset`, `import_media`, `export_video`), called directly from a
scratch script with no model. Exports and side-by-side frames are in git-ignored
`.gg/runs/look-8/<video>/` (`compare.png`: reference top row, rebuild bottom row). No new engine
features were built; everything missing is a gap below.

Plainly: the rebuilds match **timing, cut structure, palette and layout**, and look clearly
worse everywhere the reference relies on art (illustration, 3D, particles, textured type). They
are animatics of the references, not replicas.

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

| Element                      | Result  | Note                                                         |
| ---------------------------- | ------- | ------------------------------------------------------------ |
| Shot timing and order        | matched | Same 19 cuts.                                                |
| Green and purple palette     | matched | From draft_look.                                             |
| Pink and lime accents        | partial | Missed by draft_look; picked by eye with `eyes/palette.mjs`. |
| Comic illustrations          | missing | Assets; flat palette panels stand in.                        |
| Collage frames, tilted cards | partial | Flat rects only; no tilt, drop shadow or halftone.           |
| Glitch hit                   | partial | Static RGB bars.                                             |
| Title cards                  | partial | Right words and timing; regular weight, not heavy italic.    |
| Outlined "NOW" repeats       | partial | Filled text; no outline stroke on graphics text.             |
| Sparkles, lightning, shatter | missing | Effects.                                                     |
| Logo, store badges           | partial | Rect and text stand-ins.                                     |
| Music                        | missing | No audio placed.                                             |

## 3. Motion-graphics template (`mxs5l5v2-redvid_io_aep_001___murilo.mp4`, 1920x1080, 59.4 s): deferred

Size check: continuous line-drawn shape animation for 59 s (circuit traces, hexagon icon network,
wireframe cube, orbit rings with dotted strokes, line-hatched world map, circle wipes). Nearly every
element needs a feature ummea lacks, and building it here would not fit next to the other two.
Drafted as **LOOK-10** (pending approval) with the full breakdown. draft_look: 5 shots only
(wipes are not hard cuts), energy calm, bg #1d1941, ink #e3e7f9, accent #fa495b, accent2 #04b4d6.
-14.3 LUFS, LRA 9.8 LU. Expected gaps are in the table below, to be confirmed by LOOK-10.

## Gaps

| Element                               | Kind              | What                                                                                                                         | Phase        |
| ------------------------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------- | ------------ |
| Footage, illustrations, 3D objects    | missing asset     | Player footage, comic art, rock, tunnel, world-map line art                                                                  | no phase yet |
| Brand fonts and logos                 | missing asset     | LoL wordmark face, WEBTOON logo, template's geometric sans                                                                   | no phase yet |
| Music                                 | missing asset     | No music for any reference                                                                                                   | no phase yet |
| Stroked shapes and draw-on            | missing feature   | Lines, circles, polygons, dotted strokes, trim-path reveal                                                                   | no phase yet |
| Particles and organic effects         | missing feature   | Fire and dust sweep, ice, sparkles, lightning, shatter, smoke                                                                | no phase yet |
| Texture and matte on type             | missing feature   | Footage or texture inside letters (ESPORTS smoke)                                                                            | no phase yet |
| Graphics text weight, italic, outline | missing feature   | Text layers have no weight, italic or stroke (captions have weight)                                                          | no phase yet |
| Layers bleeding off-frame             | missing feature   | Layer boxes stop at the frame edge (x, y >= 0)                                                                               | no phase yet |
| Per-layer rotation and shadow         | missing feature   | Tilted collage cards need one item each; no drop shadow                                                                      | no phase yet |
| Shape and glitch transitions          | missing feature   | Circle wipes, RGB glitch hit                                                                                                 | no phase yet |
| 3D motion                             | missing feature   | Rotating wireframe cube, tunnel frame                                                                                        | no phase yet |
| Graphics colours are literal hex      | quality shortfall | Text and rect colours don't follow the palette, so a new draft doesn't recolour them                                         | no phase yet |
| draft_look misses small accents       | quality shortfall | Six share-sorted swatches drop small vivid accents (WEBTOON pink, lime)                                                      | no phase yet |
| draft_look grade on graphic videos    | quality shortfall | Grade hints read flat plates as a grade (tint -0.5, contrast +0.5); harmless with `gradeGraphics` off, but wrong for footage | no phase yet |
| Cut count on wipe-based edits         | quality shortfall | Scene detection gives 5 shots for the template, so its pacing draft is off                                                   | no phase yet |
| Template replication itself           | deferred          | Third video                                                                                                                  | LOOK-10      |

Top gaps, ranked by how much closer they would get the three rebuilds:

1. Stroked shapes with draw-on (blocks most of video 3 and the bracket marks in video 1).
2. Graphics text weight, italic and outline (every title card in videos 1 and 2).
3. Palette-linked graphics colours (makes a draft_look actually restyle graphics).
4. Particle and texture effects (fire sweep, smoke type, sparkles).
5. Small-accent swatches in draft_look (pink and lime in video 2).
