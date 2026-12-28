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
