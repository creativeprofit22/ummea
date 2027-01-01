# Scene: tilting any layer in 3D, one camera, focus blur (SCENE-R1)

Decision research, 27 December 2026, at `e869544`. `/steroids`, then `/research2` decision mode.
Scripts, frames and bench configs: git-ignored `.gg/runs/scene-r1/`. No engine code changed;
"Design" marks what was reasoned from the code but not built.

## Decision

| Question                    | Choice                                                                                                                                                                             |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Perspective for flat layers | Draw text, rect, image fill and Lottie layers flat once at 2x, put that picture in a generated one-layer 3D Lottie, let Skottie tilt it at 2x, shrink 2:1. Shapes keep `project()` |
| Shared camera               | Optional `camera` on the sequence: a point to look at, distance, turn and focus, with today's key and easing format                                                                |
| Depth order                 | Optional `depthPermille` on an item. Sort far to near by the panel centre's distance; ties keep track order; only inside one graphics band                                         |
| Focus blur                  | Varies across each panel: a few blurred copies mixed with straight gradients, sized from frame height                                                                              |

## Perspective: what was tried

The installed canvas cannot do it directly: `DOMMatrix` takes 16 numbers, but `setTransform` and
`Path2D.transform` silently ignore the perspective, and there is no mesh call. Skottie, already
inside it, does real perspective.

Test panel: 1400x800 in a 1080p frame, with small text, a rounded card and a picture. Mild is X 6°,
Y 20°; steep is X 8°, Y 60°. Numbers are the error against a separate ray-traced reference (144 rays a
pixel): small text / body text / picture, lower is better. "Best possible" is that reference fed the
same 2x picture the ways use.

| Way                        | 1080p mild           | 1080p steep          | 540p steep            | Shimmer | Seen in the frames                                   |
| -------------------------- | -------------------- | -------------------- | --------------------- | ------: | ---------------------------------------------------- |
| Best possible              | 13.98 / 11.26 / 0.70 | 13.30 / 9.69 / 0.40  | 10.13 / 9.81 / 0.73   |       – |                                                      |
| **Skottie at 2x** (chosen) | 13.86 / 11.17 / 0.71 | 13.21 / 9.69 / 1.01  | 10.27 / 9.97 / 2.81   |    2.28 | Clean text, no seams                                 |
| Skottie at 1x              | 15.87 / 12.62 / 1.91 | 17.19 / 13.79 / 6.03 | 16.03 / 16.29 / 10.79 |   10.48 | Jagged, broken far text that crawls                  |
| Per-pixel warp, many reads | 13.87 / 11.22 / 0.70 | 13.24 / 9.71 / 0.41  | 10.33 / 10.01 / 0.73  |    1.83 | Clean, no seams; slowest                             |
| Triangle mesh, 32x32       | 14.58 / 12.52 / 1.64 | 15.64 / 13.66 / 3.04 | 12.76 / 12.17 / 4.65  |    9.18 | Readable, a little soft; seams on see-through panels |

- **Sharpest:** Skottie at 2x and the many-read warp, level with each other on text.
- **Seams:** a half-clear panel must stay at alpha 128. Mesh gave 128 to 251 (triangles grown to
  overlap) or 101 to 130 (16x16, not grown). Every warp and Skottie way gave 128 throughout.
- **Shimmer:** 30 frames turning 0.1° each, measured against the reference. Six consecutive enlarged
  frames were looked at side by side; no moving clip was watched.
- **Soft text:** the warp fed a 1x picture was soft. Skottie at 3x was worse than at 2x, probably because the
  last shrink skips pixels. At 960x540 mild, Skottie at 2x again came out level with the best possible.
- **Repeatable:** same hashes from two processes drawing the frames in different orders.
- **Glyph outlines:** crisp, but the letters are spaced differently from canvas text and pictures
  cannot be drawn. Rejected.
- **FFmpeg `perspective`:** probe only. It smeared colour past the panel's edge, and it works on a whole
  layer, so it cannot order or blur several panels. Rejected.

### Speed

`/bench`, up to 24 runs, seed 1. ms per frame; 15 frames per case, or 3 frames of 8 motion-blur samples.
As printed:

> skottie-2x is 266–953% higher on frameMs than flat-no-tilt (sure). No clear answer: skottie-2x is
> between 51% higher and 47% lower on frameMs than mesh16 (not sure). skottie-2x is 1.2–88% lower on
> frameMs than mesh32 (sure). No clear answer: skottie-2x is between 102% higher and 20% lower on
> frameMs than warp-one (not sure). skottie-2x is 27–88% lower on frameMs than warp-fine (sure).
> skottie-2x is 0.4–417% higher on frameMs than outline-text-only (sure). skottie-2x is 17–549% higher
> on frameMs than skottie-1x (sure).

`skottie-1x` and `-2x` are the Skottie rows above, `warp-fine` the many-read warp, `warp-one` the same
warp with one read a pixel (jagged far text), `mesh16` a 16x16 mesh (visibly bent at steep tilt).
`flat-no-tilt` is the untilted panel. Medians, information only:

| Way               | Runs | Still panel 1080p | Changing panel 1080p | Still panel 540p | 8 samples 1080p |
| ----------------- | ---: | ----------------: | -------------------: | ---------------: | --------------: |
| flat-no-tilt      |   10 |            7.8 ms |                22 ms |           2.4 ms |          191 ms |
| **skottie-2x**    |   24 |             65 ms |               195 ms |            16 ms |          676 ms |
| skottie-1x        |   11 |             11 ms |               142 ms |           3.2 ms |          228 ms |
| warp-one          |   24 |             65 ms |                70 ms |            18 ms |          642 ms |
| warp-fine         |   10 |            227 ms |               256 ms |            56 ms |           2.1 s |
| mesh16            |   24 |             82 ms |                98 ms |            38 ms |          783 ms |
| mesh32            |   12 |            152 ms |               175 ms |            91 ms |          1.34 s |
| outline-text-only |   23 |             26 ms |                29 ms |            24 ms |          331 ms |

**Weak spot:** a panel whose content changes every frame (typing, counting, a playing Lottie) reloads
its picture each frame. Nothing tried was both faster there and as sharp.

### Recipe

- Leave a 4 px clear border round the flat picture. PNG `compressionLevel: 1`, `filters: PngFilter.None`
  encoded in 29 ms against 230 ms by default, with the same pixels (single timings).
- Skottie turns X·Y·Z, `rotation3d` turns Z, X, then Y. Build the matrix `m` with `rotation3d`, then use
  `rx = atan2(-m5, m8)`, `ry = asin(m2)`, `rz = atan2(-m1, m0)`.
- Put Skottie's camera at `z = 1 - D` with zoom `D`: it sits one pixel further back than told.
- Poses are fixed at load, so write one hold key per drawn time, motion-blur samples included. 14,400
  poses drew the same pixels as loading each pose alone.
- Render only the panel's screen box. Eight 1x samples nudged by part of a pixel, instead of 2x, broke
  down once the camera moved.

## Camera

`sequence.camera`, all optional: `xPermille`, `yPermille`, `zPermille` (dolly), `rotationXMilliDegrees`,
`rotationYMilliDegrees`, `rotationZMilliDegrees`, `focusPermille`, `blurPermille`, `keyframes`.

- It orbits the point it looks at. Every panel gets the same rigid view: `m = Rcam·Ritem`,
  `t = Rcam·(position - look)`. Under the camera the eye stays 2 frame heights back, today's default.
- **Built in SCENE-2** (`scene-camera.ts`): `zPermille` shortens the distance to the point looked at after the
  turn, so the scene always turns round a point on the depth 0 plane.
- Rejected: a camera item others follow. It needs a new item kind and a link on every panel.
- Tried on a copy of the code: `setProperty` on the sequence sets it, undo restores it exactly, a
  misspelt field is refused by name, a project without it opens, and the 204 journal, timeline and
  command tests pass with the saved fixture untouched.
- **Ripple delete** takes the camera keys along when the cut covers every track holding items under the
  camera: those with a depth, and whatever follows them, upright or not. Other tracks (music, footage,
  captions, fixed graphics) may stay uncut. With no items under the camera, the cut must cover every track
  that holds items. Else the keys stay. Splits and trims need nothing.
- An item with no `depthPermille` stays fixed to the frame: captions, logos, legal lines. Its eye distance,
  the recipe's `D`, stays its own `perspectivePermille ?? 2000` (permille of frame height), flat panels
  and shapes alike.

## Depth order

- `depthPermille` 0 is the camera's look-at plane. It does not take keys: a keyed one measured over the
  tool-list limit, and moving the camera's `zPermille` covers the dolly.
- Use the panel centre's camera distance rounded to 1/16 px, in a stable sort. With three panels and the
  camera at 140°, track order drew far panels over near ones; the sort was right.
- **Limit:** footage between graphics tracks splits them into bands drawn separately (`collectOverlay`),
  so depth cannot cross footage. Panels that pass through each other are not cut.
- **Built in SCENE-2** (`depth-order.ts`), as below, with two points settled there. Camera items swap only among
  the places they hold in the stack, so fixed items keep theirs. A follower sorts with its top leader: by its
  own centre, a badge on the far side of a tilted card would vanish behind the card.
- Design: fix the order once per output frame, so motion-blur samples cannot flip it, and sort before
  `itemKey` strings are joined, so the snapshot and cache follow the drawn order.

## Focus blur

Clip 21 at 17.3–22 s has one panel with its near card sharp and its far edge soft; one blur per panel
cannot do that. Blur radius is `blur · |1 - focusDepth / depth|`, which runs straight across the screen
for a flat panel, so straight gradients can mix the copies.

- **Built in SCENE-3** (`focusOf` in `follow.ts`, `render-graphics-focus.ts`). `focusPermille` is on
  `depthPermille`'s scale and does not move with `zPermille`. Cubes, particles and upright followers get one even
  blur. The focus is held through the shutter. Items are drawn past the frame, so soft ones stay solid at its edge.
- **Changed while building:** the canvas blur comes in steps and does nothing under 0.8 px, so the copies below
  came out up to 14% softer at 540p than at 1080p. The copies now double in width (1.1, 2.1, 4.3, 8.7, 17 and
  25 px at 1080p), using settings whose real spread was measured. At 540p and 1080p edges now match within 3%.
- Tried in the research: copies at sigma 0, 1, 3, 8 and 24 px at 1080p, scaled by frame height. From 3 px up, draw at half size;
  from 6 px, quarter size. Limit the work to the panel's box plus the blur's reach.
- Error against true per-pixel blur (540p): varying 2.143, one blur per panel 5.752, none 10.799.
  By eye, one blur per panel made the near text unreadable. No dark edges. Zero blur returned the
  sharp picture exactly. Two runs gave the same hash.

`/bench`, up to 10 runs, seed 1, three panels at 1080p under a moving camera, 20 frames. As printed:

> varying is 109–235% higher on frameMs than none (sure). varying is 9–59% higher on frameMs than whole (sure).

Medians, information only: varying 232 ms, whole 187 ms, none 91 ms.

## Reuse in `render-graphics.ts` (design)

- **Flat picture:** cache by the item's look, without pose, camera or opacity. A camera move reuses it.
- **Frame cache:** add pose, camera and focus values to `itemKey`, only for items in the scene. A still
  scene, blurred or not, is then drawn once. Other items keep today's keys.
- **Still-item snapshot:** an item under a moving camera counts as `moving`, so the snapshot stops below it.
- **Motion blur:** each sample gets its own pose and its own 2x draw; the flat picture is shared. Blur
  again only when pose or focus changes. Measure `costlyToCover` from the projected box plus blur reach.
- **Draft and export:** same code, everything sized from frame height; 960x540 and 1920x1080 were both
  tried. Pick the flat picture's size from its largest on-screen size, capped at 4096 px a side.

Two readers outside the renderer judge an item by its own fields, so SCENE-2 must tell them, with a test each:

- **Blur warning:** `moving` (`render-graphics-items.ts`) must be told about the camera, and
  `exportBlursGraphics` (`render.ts`) must pass it `sequence.camera`, so a move made only by the camera counts
  wherever `moving` is asked. A still camera makes nothing moving. Test: `draft-render.test.ts`.
- **Timeline notes:** `in3d` (`packages/core/src/timeline-notes.ts`) must count an item with `depthPermille`,
  0 included, as in 3D when the sequence has a camera. Notes, and the self-check frames picked from them,
  then skip it like a turned item instead of measuring it flat. Test: `timeline-notes.test.ts`.

## Saved fields and the agent

| Field                   | Where         | Agent route              |    Tool list |
| ----------------------- | ------------- | ------------------------ | -----------: |
| `camera`                | sequence      | `setProperty`, any value |      0 added |
| `depthPermille`         | graphics item | `addItem`, `setProperty` | 48,476 total |
| `device` (SCENE-4 only) | not saved     | beside `commands`        | 48,488 total |

- The limit is 48,500 characters (`video-tools.test.ts`; the table in [graphics.md](graphics.md) is
  older). The list is 48,457 today. The totals add up: 48,488 holds both fields.
- **Measured after SCENE-2: 48,491.** `depthPermille` cost 19 as expected, but the list had grown by 15 since
  this research (a shadow note reworded in SCENE-1). SCENE-4's 12 more would make 48,503, 3 over the limit, so
  it must first trim some wording.
- That needs the shapeless schema `drift` uses (`z.unknown()` plus a check). A plain `depthPermille`
  field measures 48,496 alone, a keyed one 48,566.
- `read_project` already returns sequence fields, so the agent sees the camera.
- All fields are optional, so no migration is needed.

## Edge cases (design unless noted)

- An item with any turn, depth or camera uses the panel way for its whole life, so it does not jump as a
  turn starts. Items with none draw exactly as today; shape-only items keep today's drawing.
- **Saved looks change:** text, rect or Lottie beside a turned shape is flat today and will tilt. Bump
  `RENDER_RECIPE_VERSION`.
- **Own perspective under the camera:** an item with `depthPermille` uses the camera's one eye distance, so
  its `perspectivePermille` would do nothing. SCENE-2 refuses the pair for new edits, with an error naming
  the fix (remove one of the two), only in the `!replay` part of `applyCommands`, so old saves still open.
- **`follow` with its own `depthPermille`** is refused the same way: a follower takes its leader's depth.
- **Ripple delete:** the view jumps at the join. The last frame before the cut holds, or motion blur would sweep.
  If one track under the camera is cut and another is not, the keys stay, so the cut one drifts out of step.
- Shapes with real depth stay point-projected, drawn between flat layers that share the same view.
- Past edge-on shows the mirrored back, as shapes do now. A corner within 1 px of the eye hides the panel.
- Shadows are drawn into the flat picture and tilt with it. Item opacity applies when it is placed.
- Masks work inside the flat picture; `maskStill` still clips the frame. Particles stay flat;
  under the camera they face the viewer, but move and shrink with depth.
- Each repeat copy is its own panel. A path moves the panel in its own plane.
- Followers take the tilted leader's plane. Tried: a chain of Skottie parent layers matches the exact
  skewed result (error 0.155).

## Later phases

| Phase   | Stands | Note                                                                                                                                         |
| ------- | ------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| SCENE-1 | Yes    | Mixed old items change look; shadows now tilt; particles stay flat                                                                           |
| SCENE-2 | Yes    | Depth is fixed per item and ordered within a band; use the ripple rule above                                                                 |
| SCENE-3 | Yes    | Blur varies across a panel, so its far-edge test applies                                                                                     |
| SCENE-4 | Yes    | Route: a `device` beside `commands` in `edit_timeline`, which `toCommands` turns into ordinary items before saving. Built as such; see below |

No phase needs an edit.

**SCENE-4 as built:** `device` (`device-edit.ts`) is turned into one ordinary graphics item by `deviceLayers`
(`device.ts`), or into new layers for an item that exists. The side is shape layers going back from depth 0; flat
layers at depth 0 make the front and hide the far wall. The tool list measured 48,456 of 48,500 with it, so the
limit stayed. Two engine changes came with it: boxes and points take fractions, and in an item with flat layers
depth 0 keeps its size (unturned) and focus blur runs along the flat plane.

**SCENE-5 as built:** the phone's rim, bezel, buttons and lens are nested layers read from supa's measured
brightness profiles (`device-shape.ts`), only at the steps that show at 1080p. A highlight keeps its measured
brightness; the steps round it dim on light metal and on buttons, or it would not show. A blank phone is 55 layers,
the most its test allows.

## Sources

Read at the pinned commits; ideas only, no code copied.

- [freecut `corner-pin.ts`](https://github.com/walterlow/freecut/blob/5ceeeb388eef5423640b7db157706274bf1b8165/src/runtime/composition-runtime/utils/corner-pin.ts#L229-L377)
  (MIT): triangle mesh; [per-pixel for text, mesh for the rest](https://github.com/walterlow/freecut/blob/5ceeeb388eef5423640b7db157706274bf1b8165/src/runtime/renderer/canvas-item-renderer/render-item.ts#L407).
- [effectcraft `channel3d.rs`](https://github.com/storytold/effectcraft/blob/4d57c38aa7eb10e184dc8c2d9525de24b168fdca/crates/effects/src/channel3d.rs#L279-L309)
  (Apache-2.0): a stack of blurs mixed per pixel.
- [openreel `motion-camera.ts`](https://github.com/Augani/openreel-video/blob/78e80ff8863c83ddff0902bc29f6d064e164d626/packages/core/src/motion/motion-camera.ts#L371-L389)
  (MIT): camera on the composition, one blur per layer.
- [kinetograph `warp.rs`](https://github.com/0xS4N4TG/kinetograph/blob/6c7c8882a7b6948d25c88a2c81fd9322bbb31147/crates/core/src/warp.rs#L204)
  (Apache-2.0): stable far-to-near sort on rounded depth.
- [Skia Skottie `Camera.cpp`](https://github.com/google/skia/blob/7e22e1c0d07148643bd3436f0c5d798a71606f76/modules/skottie/src/Camera.cpp#L25-L56)
  (BSD-3-Clause): how the camera and zoom are built.

# Bending text, cards and pictures round a surface (BEND-R1)

Decision research, 29 December 2026, at `4944da6`. `/steroids`, then `/research2` decision mode. No engine code
changed. Scripts, frames, bench configs and a throwaway copy of the app with the bend added: git-ignored
`.gg/runs/bend-r1/`. "Design" marks what was reasoned but not built there.

## Bend decision

| Question                  | Choice                                                                                                                                                |
| ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| How to draw a bend        | Paint the flat picture as today, then work out for each pixel where its line of sight meets the drum. The same maths on the card and on the processor |
| One item or a whole wall  | The item the others follow carries the bend. Its followers and repeat copies lie on that one drum, and sliding or scaling them moves them round it    |
| Outside or inside         | The sign of the radius: plus turns the sides away, minus brings them nearer                                                                           |
| The far side              | Only the face the viewer is on is shown. What passes the drum's edge is hidden                                                                        |
| New fields                | One: `bendPermille` on a graphics item                                                                                                                |
| Ball, wave, page curl     | Not now                                                                                                                                               |
| Playing video on the bend | Not now. The card can take a new picture every frame cheaply, but footage is not drawn there                                                          |

## What the clip does (20.7 to 21.5 s)

- **It is the outside of a drum, not the inside,** though the review and the Roadmap say inside. The sides are
  smaller and further away. Fitted to the last frame, an outside drum is 2.5 to 3.1 px off (rms), an inside one 9.7 to 33 px.
- **The drum stands still. The words slide and grow on it,** and every second row slides at its own speed. A first
  model with the camera pulling back followed the black word well, but its outer rows came out too flat.
- One still drum, radius 2,050 px at 1080 lines (`bendPermille` 1898), fits the black word in 21 frames and the slope of
  the outer rows in two to 2.6 px rms, at the app's normal eye distance. Radius and eye distance trade off, so the
  radius is not exact.
- **Side by side:** the wall was built from ordinary items (a clear leader with the bend, two clear sliders, words
  that follow them) and set beside all 24 frames showing it (20.75 to 21.52 s). Place, slope and softness match. The
  colours are our own, and the first two frames blur a little differently.

## Ways to draw it

Tried on a wall of words, a row of cards with small text and a picture with straight lines, against a slow reference
of 64 rays a pixel. Mean error in levels of 255; frames and 4x crops were looked at. For scale, the
reference method fed the same 2x picture scores 0.974, 0.296 and 0.123; a way can land slightly below that.

| Way                               | Wall, r 1990 | Cards inside, r -900 | Picture tilted, r 450 | Seen                                                         |
| --------------------------------- | -----------: | -------------------: | --------------------: | ------------------------------------------------------------ |
| **Card, exact per pixel**         |        0.900 |                0.265 |                 0.113 | As the reference: sharp text, straight uprights, clean edges |
| Card, always 4 readings a pixel   |        0.938 |                0.265 |                 0.249 | Dotty where the drum turns away                              |
| Card, mesh of 64                  |        1.142 |                0.295 |                 0.935 | Close, but dotty at the turning edge                         |
| Card, 64 flat strips              |        1.817 |                1.909 |                 2.481 | Fine seams                                                   |
| **Processor, exact per pixel**    |        0.899 |                0.265 |                 0.113 | As the reference                                             |
| Processor, thin columns           |        1.244 |                    - |                26.175 | Fails once tilted                                            |
| Processor, 48 Skottie strips      |            - |                    - |                 1.134 | Seams, and 313 to 596 ms to load                             |
| Each letter flat, placed on curve |        1.856 |                    - |                     - | Close, but cannot do pictures                                |
| Each word flat, placed on curve   |       82.482 |                    - |                     - | Visibly out of place                                         |

- **See-through:** an even half-clear sheet (128) stays 128 everywhere when exact; strips run from 88 to 144.
- **Slow slide, quarter pixel a frame:** the change from step to step is uneven by 0.3% when exact, 2.7% with strips.
- **Readings per pixel:** 2 by 2 as today, up to 8 each way where the picture is squeezed. This keeps the edge clean.
- **One picture for the whole wall** would pass the 4,096 px limit, so each item keeps its own.

The recipe, for the build:

1. The item's matrix as today, with its column for depth kept. The eye and each pixel's line come from its inverse.
2. With `k` = 1 / radius, `s` its sign and the drum touching the item's plane at `x0`, solve
   `k(X² + Z²) - 2sZ = 0` along the line. Use the form of the quadratic that does not lose digits when `k` is tiny.
3. Distance along the item is `atan2(kX, 1 - skZ) / k`; height is unchanged. Use our own arctangent on the card, since
   its built-in one may differ between cards.
4. Take the first crossing if the viewer is on the outer face at `x0`, else the last.
5. Unwrap the distance about the item's own middle, or words are cut where the drum closes.
6. A follower adds only its flat move, turn and scale on the drum's unrolled plane.

## With everything else

All drawn in the copy, on the card and the processor. The card's pictures were looked at and the processor's compared
with them by number, except the last row, seen on the card only. Morphing shapes, Lottie and moving letters were not tried.

| With                 | Result                                                                                                                                 |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Tilt, shared camera  | Works. The drum tilts and is seen from the camera like a flat item                                                                     |
| Focus blur           | **Changes:** softness follows the distance to the curve at each pixel, not a straight ramp, so the middle is sharp and both sides soft |
| Motion blur          | Works, alone and with focus blur                                                                                                       |
| Glow, shadow         | Work. Both are part of the flat picture, so they bend with it; a shadow does not fall from one card on the next                        |
| Flat shapes, draw-on | **Changes:** painted into the flat picture, so long lines curve                                                                        |
| Shape mask           | Works; the edge bends too                                                                                                              |
| See-through items    | Works; no ghost of the far side                                                                                                        |
| Follower             | Lies on the curve                                                                                                                      |
| Upright follower     | Stays flat and full size, at its point on the curve                                                                                    |
| Repeat               | Every copy lies on the same drum                                                                                                       |
| Bend up and down     | Works with no field: turn a clear leader a quarter, and its followers back                                                             |

**Refused for new edits,** each with an error that names the fix (design, except the 3D turn, which the copy refuses when drawing):

- a follower on a bent item that turns in 3D itself, or has its own `bendPermille`;
- shapes with real depth, or particles, on a bent item or following one. They float in front today, unbent;
- a radius under 50 or over 100,000 permille, or 0. Leave the field out for flat.

**Limits:**

- A strongly bent item jumps once as it turns past edge-on (seen between 88° and 92°), as the other face takes over.
  Slide the followers round instead.
- No drum shows its back through the front. Add a switch if a see-through ring is ever asked for.
- An item longer than one lap would overlap itself; only one lap shows (design, not tried).

## Same input, same frame

- Six scenes: same bytes twice, with a middle frame drawn first, and in a new process (the two with motion blur on the
  card only).
- Card against processor, 16 scenes: 7 levels of 255 at most, but 16 on 0.0002% of pixels in one picture. The limit in
  [gpu.md](gpu.md) is 0.5% of pixels over 8. Only this machine's card was tried, not the software one.
- A bend too slight to see differs from today's flat tilt on 0.10% (picture) and 0.22% (cards) of pixels, inside the
  same limit. At the largest radius allowed a slight real curve is left.

## Bend speed

`bench run` on `bench-card.json`, `bench-cpu.json` and `bench-video.json`, 1920x1080, second go timed, as printed.
24 frames on the card, 4 on the processor.

> Card: **No clear answer: bent is between 42% higher and 35% lower on drawMs than flat (not sure).**
> Processor: **No clear answer: bent is between 312% higher and 53% lower on drawMs than flat (not sure).**

| Item                         | Card, bent | vs flat                  | Processor, bent | vs flat                   |
| ---------------------------- | ---------- | ------------------------ | --------------- | ------------------------- |
| Wall of words, moving        | 3.7 s      | about even (flat 4.27 s) | 4.49 s          | 90% higher (flat 2.36 s)  |
| Wall of words, still         | 762 ms     | 50% higher (flat 510 ms) | 1.3 s           | 20% lower (flat 1.63 s)   |
| Cards, moving                | 412 ms     | about even (flat 401 ms) | 2.3 s           | 151% higher (flat 917 ms) |
| Cards, 8 motion blur moments | 894 ms     | 26% lower (flat 1.21 s)  | not timed       |                           |
| Picture, turning             | 231 ms     | about even (flat 229 ms) | 1.83 s          | 379% higher (flat 382 ms) |

Peak memory was 1,126 MB against 1,021 MB on the card. Only the quoted lines are tested answers; the rows compare
medians. The processor is slow but draws the same picture, so it stays as the fallback. Why the still wall is slower on the card
was not looked into.

**Playing video:** a bent 1920x1080 picture sent anew for each of 24 frames took 172 ms, against 93 ms sent once
("28–149% higher (sure)"). So the card is not the obstacle. What is missing: decoded footage never reaches
the graphics drawing, as FFmpeg places it. That is a phase of its own.

## Field and saved projects

| Field          | Where         | Meaning                                                                                       | Agent route              | Tool list |
| -------------- | ------------- | --------------------------------------------------------------------------------------------- | ------------------------ | --------: |
| `bendPermille` | graphics item | Drum radius in permille of frame height; + outside, - inside; whole, 50 to 100,000 either way | `addItem`, `setProperty` |   18 more |

- The tool list goes from 47,624 to 47,642 of 48,500, using the shapeless schema `depthPermille` has.
- No key for the bend and no direction field: the clip needs neither, and a drum turned on its side covers the second. Bending
  open over time would need a key; add it when a video asks for it.
- **Saved projects:** the field is optional, so no migration. `journal-v1.json` opens, undoes and redoes. Setting,
  changing, undoing and redoing a bend restores the project exactly.
- **Same pixels without the field:** 134 comparisons between the untouched copy and the changed one were
  byte-identical (12 random scenes with three kinds of blur, and the scenes above unbent; card and processor). The
  1,749 core and graphics tests passed in the copy. So `RENDER_RECIPE_VERSION` need not change while that holds.

## Other surfaces

Judged on paper against the clip and the owner's notes; none was drawn.

- **Ball:** the same method would work, but text pinches at the top and bottom, and nothing in the clip needs it.
- **Wave, page curl:** a line can cross them many times, so they need a search or a mesh. Page curl also needs a
  back and a shadow. Wait for a reference that uses one.
- If a second surface comes, add a new field for it. `bendPermille` keeps its meaning.

## Bend build phases

Listed only, not drafted in the Roadmap.

1. **BEND-1, the bend:** the field, the matrix, both drawing ways, followers and repeat, one face, the refusals. Tests: unbent
   scenes byte-identical, card against processor, half-clear sheet, near-flat against today's tilt. Must handle:
   - frame reuse (`itemKey`, `leaderKey`) and the followers' keys when the leader's bend changes;
   - picture size (`panelMagnification`), since sides bent inwards come nearer;
   - screen area (`boxOf`): the middle of an edge can stick out past its corners;
   - masks, glow, and depth order, which stays by the item's middle.
2. **BEND-2, focus and notes:** focus blur along the curve; `timeline-notes.ts` must treat what lies on a drum as in 3D,
   not measure it flat (not tested here). Bench before and after.
3. **BEND-3, the agent:** a short craft note (clear leader, sliders, rows, focus) and the clip's wall made by the agent,
   for the owner to review.
4. **Later, if wanted:** footage as a picture on the card, which would also let it tilt.

**BEND-1 as built:** the maths is in `bend.ts`, the refusals in `bend-check.ts`, and the processor's loop beside the
card's shader in `render-graphics-bend.ts`. What the text above leaves open:

- **A lone bent item that moves takes its drum along.** For words sliding round a still drum, bend a clear leader.
- **Copies of a repeated bent item share one drum,** in the middle of the frame and turned as the first copy is.
- **Shapes and a moving mask are painted into the flat picture,** so draw-on, morph and mask size are in its key
  (`drawingKey`). A still mask (`maskStill`) cuts the frame, unbent.
- **Upright followers** are hidden once their point passes the drum's edge.
- **Focus blur was even over the item,** by its middle, until BEND-2.
- **Exits** slide what lies on a drum round it. When it would pass the back first, the error says to move the leader.
- **Largest radius:** ±100,000 is still slightly curved, 0.12 to 0.19% of pixels over 8 against a flat tilt at 1080p.
- **Checked:** 44 unbent scenes byte-identical to `e29b80e` on the processor, the software card and a GTX 1080, so
  the recipe stays at 85. 11 bent scenes, card against processor, are inside the limit on both cards.
- **Speed:** [render.md](../benchmarks/render.md), BEND-1.

**BEND-2 as built:** focus along the curve, the notes and the craft section "Round a drum" in
[motion-and-graphics.md](../craft/motion-and-graphics.md), with the agent's videos in `.gg/runs/bend-2/`.

- **Focus:** each pixel's line of sight meets the drum at a known distance, and the blur depends on nothing else. So
  `focusOf` gives a `FocusCurve` for what lies on a drum under the camera, and `softnessAt` in `bend.ts` the blur at a pixel; the
  card's shader has the same formula. No mesh, no further pictures.
- **Past the drum's edge** the line of sight hits nothing, so it counts as far as where it passes closest: no jump at
  the edge, where blurred colour still spreads outwards.
- **A drum is shallow:** the sides of a wall at 1900 lie about a fifth of a frame height behind its middle. It takes a
  `blurPermille` of 80 to 150 to soften them, against 15 for flat items at depths.
- **Still even:** upright followers.
- **Notes:** `in3d` in `timeline-notes.ts` also asks `isBent`; an item with its own bend and no camera was still measured
  flat. Upright followers are flat on screen and still measured.
- **The agent's videos** (2026-12-31): a loud wall of words in three attempts, a calm row of cards in two. It opened the
  guide and used a clear leader, sliders and soft sides every time, from briefs that named no fields. What it got wrong
  the first time went into the section, and the next attempt had it right: rows that crawled, a curve too slight, one
  flower in twelve colours, rows shrunk to fit their boxes. Left in the last wall: some rows end inside the frame for the first
  second, as double spaces were counted as letters. The section now says so; no run has tried that line.
- **Checked:** the 44 unbent scenes byte-identical to `2e57adf` on the processor, the software card and a GTX 1080. Six
  bent scenes with focus at 1920x1080: no pixel over 8 apart between the GTX 1080 and the processor.
- **Speed:** bent scenes with focus take a little longer, tilted ones about the same; numbers in
  [render.md](../benchmarks/render.md#focus-along-a-bend-bend-2-2026-12-31).

## Bend sources

Ideas only, no code copied. Read at the pinned commits. No new project was indexed.

- [troika `TextDerivedMaterial.js`](https://github.com/protectwise/troika/blob/60c5e93ae5068f153240c5cfa1a109c01e4a4f51/packages/troika-three-text/src/TextDerivedMaterial.js#L47-L52)
  (MIT): text bent by one radius, angle = distance / radius, 0 = flat.
- [smoothui `drum-renderer.ts`](https://github.com/educlopez/smoothui/blob/38dd434fd6a4950e2ca8421b6af2a8ace0b058ed/packages/smoothui/components/print-drum/drum-renderer.ts#L16-L64)
  (MIT): pictures on one shared drum, as a mesh of 32 pieces.
- [Graphite `effects.rs`](https://github.com/GraphiteEditor/Graphite/blob/1342bbb40f99d75a515cfeffd44033b4402d10ef/node-graph/libraries/graphic-types/src/effects.rs#L1262-L1268)
  (Apache-2.0): one ball effect with a drum switch.
- [ShareX `CylinderWrapImageEffect.cs`](https://github.com/ShareX/ShareX/blob/ff9c4de6f659a13d44f15ed365f78c2f61328b77/ShareX.ImageEditor/Core/ImageEffects/Manipulations/CylinderWrapImageEffect.cs#L58-L113)
  (GPL-3.0, ideas only): backwards from each pixel, without perspective.
- [ShaderGlass](https://github.com/mausimus/ShaderGlass), its copy of the cathode-retro screen shader (comments skimmed; its licence could not be found in the code library, so nothing here rests on it):
  a line per pixel against a ball, with a warning about the flat case.
- They disagree on mesh (troika, smoothui) or per pixel (ShareX, cathode-retro); our own trials settled it. That WebXR's cylinder layer and
  After Effects' CC Cylinder also use a radius comes from search results only, not their documentation.
