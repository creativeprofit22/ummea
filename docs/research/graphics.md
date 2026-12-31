# Graphics: native layers or Lottie-from-code (GFX-R1)

Native drawing in `draw-shape.ts`, or agent-written Lottie played by the FX-1 layer
(`@napi-rs/canvas` 1.2.1 `LottieAnimation` = Skia Skottie)? Via `/steroids` (corpus already had
every repo; none added), then `/research2` decision mode. Scripts, PNGs, contact sheets and bench
configs: git-ignored `.gg/scratch/gfx-r1/`.

## Decision

**Native for all six.** Lottie is never clearly faster, and every Lottie route still needs the
same core maths, plus a written file, an imported asset and a system-font risk for text.

| Ability                         | Route  | Measured reason                                                                                            |
| ------------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| Shape layer rotation            | native | `ctx.rotate` about the bounding-box centre; even with Lottie (9.7 vs 9.1 ms per 70-item frame)             |
| Strokes one after another       | native | One dash window per stroke from the item's draw value (reuses `trimDash`); 41% lower time than Lottie trim |
| Morph                           | native | Lottie needs equal point counts anyway (else draws nothing); resample + align in core; even speed          |
| 3D rotation, projection (cube)  | native | 8 points, rotate X/Y/Z, divide by depth; 26% lower time than a Skottie 3D layer + camera                   |
| Seeded particles                | native | Stateless from (seed, index, time); batched, 14–32% lower time than Lottie at full frame                   |
| Texture, pattern, halftone fill | native | `createPattern` fill, also inside `fillText`: 41–54% lower than Skottie SkSL; fractal noise 2.2 s/frame    |

## What Skottie in @napi-rs/canvas 1.2.1 does (probes, 1920x1080, looked at)

One small Lottie per feature, played like `render-graphics.ts`; frames 0, 20, 40, 59, each twice.

| Feature                                    | Result                                                                   |
| ------------------------------------------ | ------------------------------------------------------------------------ |
| Transform rotation                         | supported                                                                |
| Shape path keyframes, square→hexagon (6:6) | supported; twists, because nothing aligns the start points               |
| Shape path keyframes, 4→6 points           | **draws nothing**, no error                                              |
| Trim paths offset                          | supported                                                                |
| Trim "individually" over 3 paths           | supported: lines draw one after another                                  |
| Repeater (12 copies, rotation, opacity)    | supported                                                                |
| 3D layers (`ddd:1`) + camera               | supported, real perspective; without a camera Skottie adds a default one |
| Track matte (text alpha over noise solid)  | supported; text used the system Arial, not ummea's bundled fonts         |
| Fractal noise (`ADBE Fractal Noise`)       | supported but **2188 ms per frame** (CPU); matte-limited 362 ms          |
| SkSL Shader effect (halftone in text)      | supported, 5.94 ms per frame                                             |
| 500 code-generated particle layers         | supported                                                                |

Determinism: every probe gave identical pixels on repeat and on out-of-order seeks (59 then 40 vs
0 then 40). Skottie has no halftone, pattern or texture fill; its only routes are SkSL or mattes
over image layers. Effect list: [skia `Effects.cpp` L42-70](https://github.com/google/skia/blob/8b352881/modules/skottie/src/effects/Effects.cpp#L42-L70).

## Timings (`bench run`, scratch configs, output as printed)

70 small items per 1080p frame, 60 frames, pixels read each frame; Lottie items render into a
192x108 scratch then `drawImage`, as production does. `frame70Ms` = ms per frame.

| Item         | native | vs lottie                         |
| ------------ | ------ | --------------------------------- |
| empty        | 3.3 ms | ⚪ about even (lottie 3.4 ms)     |
| rotation     | 9.7 ms | ⚪ about even (lottie 9.1 ms)     |
| stagger      | 5.5 ms | 🟢 **41% lower** (lottie 9.2 ms)  |
| morph        | 9.5 ms | ⚪ about even (lottie 9.2 ms)     |
| cube         | 9.4 ms | 🟢 **26% lower** (lottie 13 ms)   |
| particles    | 98 ms  | 🔴 **201% higher** (lottie 33 ms) |
| halftone     | 7.9 ms | 🟢 **41% lower** (lottie 13 ms)   |
| texture-text | 7 ms   | 🟢 **54% lower** (lottie 15 ms)   |

Headline "No clear answer … (not sure)"; rows are medians, information only.

The particle row isn't like-for-like (Lottie dots shrunk into 192x108). Full-frame, 500 particles:

```text
**native-batched is 14–32% lower on frame70Ms than lottie (sure). native-batched and native-per-dot score the same on frame70Ms: any difference is under 45% (sure).**
| particles-500-full-frame | 4 ms | ⚪ about even (lottie 5.1 ms) | ⚪ about even (native-per-dot 4.3 ms) |
```

Baseline `bench run .gg/bench/render-graphics.json`:

```text
**fast is 63–64% lower on renderMs than reference (sure).**
| All items (tested) | 55 s | 🟢 **63–64% lower** (2.7–2.8x faster) |
```

Fit rule: an ability fits natively if using it in every item draw of the render bench (29,626,
render.md L749) adds under 10% to the 55 s baseline. `fit.ts` printed: rotation 4.9%, stagger
1.7%, morph 4.8%, cube 4.7%, halftone 3.5%, texture-text 2.8%, so all fit. Particles at 500 dots in
every item printed 72.9%: fine for a few emitters, not for every item, so FX-2 batches its draws and
its bench names the particle count.

## Licences and sources (inspected; `gh api repos/<o>/<r>/license`)

Both MIT, so porting is allowed with the notice kept.

- [openreel `motion-3d-transform.ts` L62-86](https://github.com/Augani/openreel-video/blob/d2b96d6e/packages/core/src/motion/motion-3d-transform.ts#L62-L86):
  scales by `cos` (a plane tilt), not a rotation; can't turn a cube, so GFX-8 writes its own.
- [openreel `motion-particles.ts` L79-174](https://github.com/Augani/openreel-video/blob/d2b96d6e/packages/core/src/motion/motion-particles.ts#L79-L174):
  stateless emitter worth porting, but its hash uses `Math.sin`; FX-2 uses `Math.imul` (exact everywhere).
- [openreel `motion-shape-modifiers.ts` L770-796](https://github.com/Augani/openreel-video/blob/d2b96d6e/packages/core/src/motion/motion-shape-modifiers.ts#L770-L796):
  trim with offset by path length.
- [morphicons `plan.ts` L165-199](https://github.com/guillermolg00/morphicons/blob/8c3e3c7c/src/core/plan.ts#L165-L199):
  `alignPair` tries every start point and both directions; fixes the twist in the Skottie probe.

## Design for the phases

- GFX-5: pivot = geometry bounding-box centre.
- GFX-6: item-level `drawStaggerPermille`; each layer starts once the previous has drawn that share
  of the item's draw span; absent = all at once.
- GFX-7: core resamples both shapes by arc length to one count, aligns, lerps; 0 and 1000 draw the
  true shapes.
- GFX-8: points with z, rotation X/Y/Z milli-degrees, perspective distance; no back-edge dimming.
  Built: turn order Z, then X, then Y (Y about the screen vertical); the shape layers of a
  shape-only item share one pivot (centre of their 3D bounds) so a cube turns as one; eye 2000
  permille of frame height unless `perspectivePermille` says otherwise. Changed by SCENE-1
  ([scene.md](scene.md)): once an item has flat layers (text, rect, picture, Lottie), the shared
  pivot covers every layer but particles.
- FX-2: stateless, integer hash, draws batched by opacity step.
- FX-3: seeded tiles made once per render, `createPattern` fills (text included). No Skottie noise.
  Built: noise, halftone, stripes and image fills on text, rect and shape layers; tiles cached per render; a pattern fill's glyph edges match mid-grey solid text (Skia tunes solid-colour text by brightness).

## Phase order

Keep GFX-5 → GFX-6 → GFX-7 → GFX-8 → FX-2 → FX-3: smallest first, and morph and 3D reuse the
shape-layer pivot and transform from GFX-5. Scopes were changed to native through a Roadmap edit.

## Later: animated RGB glitch

Both pinned FFmpeg builds (7.1, 8.1.2) list `rgbashift` and `chromashift` (animatable via
`sendcmd`), `noise` and a `perlin` source: the route for an animated glitch. Not built.

## GFX-R2 (2026-12-24): follow, path, repeat, several forms

Read at 56a7dda. `/steroids` on the existing corpus (no repo added), then `/research2` decision mode.
Scratch schemas, checks and frames: git-ignored `.gg/runs/gfx-r2/`. Clips 04, 09 and 15 not opened.

| Control       | Chosen                                                                                           | Lost, and why                                                                                                                                                                                      |
| ------------- | ------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Follow        | Live link: `follow.itemId`. The follower is drawn as if it were one more layer inside its leader | Copying keys at edit time: goes stale, breaks easings. Groups: a new item kind stuck on one track and time range. Link relative to a rest pose: moving a still leader would not move its followers |
| Path          | `path.along` (a shape geometry) plus one keyed `pathPermille`                                    | Generated position keys: many keys, uneven speed, lost on every path edit. Path replacing position: no offset from the path                                                                        |
| Repeat        | `repeat` on the item, repeating all its layers, with one list per varying value                  | Repeat layer: item keys can't drive each copy. Separate items: one edit per copy. Compounding a transform per copy (After Effects, Lottie): no per-copy data                                       |
| Several forms | `morphTo` takes one shape or an ordered list; `morphPermille` counts 1000 per form               | 0-1000 split evenly: thirds miss whole numbers and every step gets the same time. A new `forms` field: two ways to say one thing. Chained items: crossfade, not one shape                          |

All fields are optional and for graphics items only; old saves parse unchanged.

### Fields

Follow. A leader is any video, image or graphics item in the same sequence. It passes on position,
scale, rotation and its 3D turn, never opacity, mask or tint: a follower lies in its turned leader's
plane (changed by SCENE-1, see [scene.md](scene.md)). The follower's own position and keys are its
offset, in the leader's space; attaching rewrites nothing. `upright` carries only the point, as
projected on screen: the follower keeps its own size and angle. A graphics item with no layers is an
invisible controller.

```json
{ "follow": { "itemId": "00000000-0000-4000-8000-000000000001", "upright": true } }
```

Path. 1000 is the end, or one lap. Even speed by length in pixels; open paths stop at the ends,
closed ones go round again. Own position keys add an offset from the path point. `smooth` curves
through the points; `face` turns the item to its heading (off by default). `pathPermille`, keyed or in
`transform`, without `path` is an error: "pathPermille needs path". This check and the Repeat ones
below belong beside the item checks in `timeline-check.ts` (called from `checkSequence`).

```json
{
  "path": {
    "along": {
      "type": "line",
      "points": [
        [100, 700],
        [400, 300],
        [700, 600],
        [900, 200]
      ]
    },
    "smooth": true,
    "face": true
  },
  "keyframes": [
    { "property": "pathPermille", "frame": 0, "value": 0 },
    { "property": "pathPermille", "frame": 60, "value": 1000 }
  ]
}
```

Repeat. `count` 2-500. `step` makes a row, `columns` (with `step`) a grid; with `path`, copies spread
along it, evenly unless `gapPermille` is set, so a ring is an ellipse path. `delayFrames` starts each
copy's keys later; until then it holds its first key. `colors`, `sizes` and `texts` cycle; a layer
opts in with colour `"each"` or `{each}` in its text; a mark without its list is an error, and so is
`colors` or `texts` without its mark in any layer. Own keys move each copy; to move the whole set,
follow a controller. Sizes scale everything in the item, so labels go in a second item with the same
`count` and `step`. Spacing errors: neither `step` nor `path` ("repeat needs step, or a path to spread
along"), `gapPermille` without `path` ("gapPermille needs path"), and `step` or `columns` with `path`
("Use step or path for spacing, not both"). `startFrame` is written by a split, not by hand: the
number of frames already played before the cut, added to each copy's time.

```json
{
  "layers": [
    {
      "kind": "rect",
      "box": { "xPermille": 490, "yPermille": 200, "widthPermille": 20, "heightPermille": 300 },
      "color": "each"
    }
  ],
  "repeat": {
    "count": 4,
    "step": [60, 0],
    "delayFrames": 3,
    "colors": ["ink", "ink", "accent", "ink"],
    "sizes": [
      [1000, 700],
      [1000, 550],
      [1000, 1000],
      [1000, 620]
    ]
  },
  "keyframes": [
    { "property": "scaleYPermille", "frame": 0, "value": 1 },
    { "property": "scaleYPermille", "frame": 12, "value": 1000 }
  ]
}
```

Several forms. 1-20 later forms. Each step's keys set its own time and easing; past the last form it
holds. One `morphMatch` covers every step, and `"points"` needs equal counts in every form.

```json
{
  "layers": [
    {
      "kind": "shape",
      "stroke": "ink",
      "strokeWidthPermille": 1,
      "fill": "ink",
      "geometry": { "type": "ellipse", "centre": [500, 500], "rx": 100, "ry": 100 },
      "morphTo": [
        {
          "type": "regularPolygon",
          "centre": [500, 500],
          "radius": 140,
          "sides": 4,
          "rotationDeg": 45
        },
        { "type": "regularPolygon", "centre": [500, 500], "radius": 140, "sides": 3 }
      ]
    }
  ],
  "keyframes": [
    { "property": "morphPermille", "frame": 0, "value": 0 },
    { "property": "morphPermille", "frame": 12, "value": 1000 },
    { "property": "morphPermille", "frame": 30, "value": 1000 },
    { "property": "morphPermille", "frame": 38, "value": 2000 }
  ]
}
```

The `motion_preset` pattern `morph` plays every form: 0 to 1000 × the number of forms, counted from
the item's longest `morphTo` list; shapes with shorter lists hold their last form. Each form is one
keyed segment lasting the pattern's `seconds`, with its easing. A single `morphTo` gives exactly
today's keys. Left as is, the pattern would stop at the first form with no error, so GFX-16 changes:

- `motion-vocabulary.ts`: `assertFits` already lets a list through; `entranceData` builds one segment
  per form, not `track(0, 1)`. `timingOf`, `fitStep` and `moveOf` count each item's total length
  (`seconds` × its forms), so the "needs N frames" error still works.
- The three caps at 1000 rise with the list: `clampPermille(pose.morph * 1000)` in
  `presetDataKeyframes` (for morph only; opacity and draw keep theirs), `transformSchema.morphPermille`
  (`timeline-items.ts`) and the clamp in `drawGraphicsItems` (`draw.ts`).
- `motion-vocabulary.test.ts` needs a test of the pattern on a two-form list: it reaches 2000, and an
  item too short for both forms fails.

### Together

Pose of copy i at time t = **leader(t) · slot i(t − i × delay) · own(t − i × delay) · size i**. The slot
is the path point (plus its turn) or the step offset, so `pathPermille` is delayed like any key. Leaders resolve first, up the chain. Dots riding a card
that moves along the path above (drawn in scratch and looked at: they ride and turn with it):

```json
{
  "follow": { "itemId": "00000000-0000-4000-8000-000000000001" },
  "transform": { "positionXPermille": -80, "positionYPermille": 70 },
  "repeat": { "count": 4, "step": [50, 0], "delayFrames": 4, "colors": ["accent", "sub"] },
  "keyframes": [
    { "property": "scaleXPermille", "frame": 0, "value": 1 },
    { "property": "scaleXPermille", "frame": 8, "value": 1000 },
    { "property": "scaleYPermille", "frame": 0, "value": 1 },
    { "property": "scaleYPermille", "frame": 8, "value": 1000 }
  ]
}
```

### Edge cases

"Checked" = run against a patched scratch copy; the rest is decided from reading the code.

| Case                                          | Decision                                                                                                                                                                                                                                                                     | Where                                        |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| Circular, self or missing leader              | Rejected, naming the item (checked)                                                                                                                                                                                                                                          | `checkSequence`, `findCycle`                 |
| Leader deleted (item, track, ripple)          | Rejected unless the same step clears `follow` or removes the followers; one undo restores all (checked). No manual delete exists yet; when the editor UI adds one, it must clear `follow` on the followers (`setProperty` with no value) in the same step, so it never fails | `applyCommands`, `removeItem`                |
| Leader split                                  | Followers across the cut split too; right pieces and later followers point at the new id, down the chain, in one step, one undo. Same picture for keyed and drifting followers (checked); Lottie and particles restart, see below                                            | `splitItem`, `splitAround`                   |
| Leader trimmed, or follower outlives it       | Leader's pose holds its first or last key (checked for the end); the follower shows for its own range only                                                                                                                                                                   | `sampleKeyframes`                            |
| Leader hidden, other band, out of draft range | Still leads: the chain is attached before items are dropped                                                                                                                                                                                                                  | `collectOverlay`                             |
| Follower split                                | Both halves keep `follow`; Lottie and particles restart in the right half, as in any split today                                                                                                                                                                             | `sliceItem`                                  |
| Delayed repeat split                          | Right piece keeps its keys plus a `repeat.startFrame` written by the split (checked)                                                                                                                                                                                         | `sliceKeys`, `SLICED_KEYS`, `checkKeyframes` |
| Own keys, fades, masks, 3D turns              | Own keys add on top; fades and masks stay local, per copy. A leader's 3D turn carries to its followers (SCENE-1, [scene.md](scene.md))                                                                                                                                       | `transformAt`, `clipToMask`, `panelMatrix`   |
| Motion blur                                   | The leader is sampled at the follower's own sample time                                                                                                                                                                                                                      | `timeOf`                                     |
| Still-frame reuse                             | Keyed by the whole chain's pose and each copy's time, or a follower without keys freezes                                                                                                                                                                                     | `moving`, `itemKey`, `stillCount`            |
| Undo                                          | Ordinary inverse commands; no new kind                                                                                                                                                                                                                                       | `applyCommands`                              |
| Preview matches export                        | Same path for both; export adds blur. Raise `RENDER_RECIPE_VERSION`                                                                                                                                                                                                          | `graphicsFrames`, `drawGraphicsItems`        |
| Video or image as follower, traveller, repeat | Not supported: footage moves by FFmpeg expressions, a second implementation. They can lead                                                                                                                                                                                   | `keyframeExpression`                         |
| Path too short                                | One point, or all points equal: clear error (checked)                                                                                                                                                                                                                        | `graphicsItemSchema`                         |

**Splitting a follower with `lottie` or `particles` layers.** Decision: always split it with its leader,
like any other follower. Known limit: its Lottie animation and particles start over at the cut,
because they count time from the item's start and `sliceMotion` shifts only keys and drift. A plain
split of such an item does the same today, but here it also reaches items the user didn't touch.
Leaving the follower whole was rejected: it would stay tied to the left piece, so moving the right
piece would leave it behind. From reading the code; the scratch check had no such layers. GFX-15 needs
a test for this rule in `packages/core/src/command-split.test.ts`: splitting the leader also splits a
follower with both layer kinds, the right half follows the new leader id with its layers unchanged (so
they restart), and one undo restores everything.

**Limits found while building GFX-15.** A split can shift the end of a three-item chain: if the
middle item is off screen at the cut but the last one crosses it, the last can jump on one side, as
the middle one can point at only one piece. Fixing it needs hidden helper items, so it stays. A
leading video's held zoom rounds to even pixels in FFmpeg, so a follower can sit up to about 1 px off.

### Checked against clips

Sampled frames, on paper; every control passes, so none is dropped. Clip 18 counts for movement only.

| Control | Uses (clip, time in s, studio)                                                                                                                                                                                                                                                                                                                |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Follow  | 08 31.3-33.3 sheets and counts ride the dot; 13 10.7-11.3 paper, handles and cursor move as one (Giant Ant). 11 32.1-33.5 heads stay upright on walking bodies (Buck). 18 25.0-30.6 dots on the ends of turning arms (Ordinary Folk). 10 49.4-50.8 nested pictures shrink together through a controller (Oddfellows)                          |
| Path    | 08 0-1.7 dot round a track, 25.5-27.4 round a map (Giant Ant). 11 11.0-11.7 rocket nose-first round a planet, 32.1-33.5 five figures round an oval (Buck). 21 21.5-22.6 icons orbit upright (Ordinary Folk). 10 34.3-36.3 links along a wave, turned to it (Oddfellows)                                                                       |
| Repeat  | 08 10-11.9 pins with own height, starting in turn; 51-53 dots of different sizes (Giant Ant). 02 29.5-30.5 arch grid with cycling colours; 12 40.6-42 three labelled squares (DIA). 19 6.2-6.9 dot rings, 25.45-26.2 card grid (Ordinary Folk). 10 17.0-18.1 ring of marks closing in (Oddfellows). 05 3.0-4.5 a name in rows (Mowshe Studio) |
| Forms   | 02 33-35 cells go arch, square, one round corner (DIA). 10 20.5-22.5 a line goes arc, figure eight, loop (Oddfellows). 14 0-3 letters change proportions several times (Studio Dumbar/DEPT). 08 31.4-33.3 sheets fold through poses; 13 1.4-2.0 logo letter to square (Giant Ant)                                                             |

Every use maps onto the example above for its control: the follower's own position and keys, another
`along`, another layout and lists, or other forms.

Not covered: a path that itself bends (13 at 51 s); outlines with holes in a morph (13's hollow frame
needs its own item); a springy easing into a middle form leaks into the next one.

### Tool-list size

Measured on the real list: **47,879 of 48,000 characters**, so 121 left (the 47,634 in the test comment
is out of date). No control fits as is. The generated names for reused schemas (`__schemaN`, in
`inputSchema`, `tool-server.ts`) repeat hundreds of times; naming them `dN` saves 3,003.

| Added        | List now | With short names |
| ------------ | -------: | ---------------: |
| nothing      |   47,879 |           44,876 |
| follow       |   48,241 |           45,210 |
| path         |   48,382 |           45,337 |
| repeat       |   49,634 |           46,407 |
| forms        |   48,131 |           45,093 |
| **all four** |   50,745 |       **47,413** |

### Build order

**GFX-15 → 16 → 17 → 18 is confirmed.** GFX-15 also shortens the schema names, or it can't fit.
Real needs: 17 and 18 use the pose chain from 15, and a ring in 18 is a repeat along 17's path. GFX-16
does not need 15's pose chain, so it can move, but only if the name shortening moves with it; its
Roadmap link is unchanged here.

### Where good projects disagree

| Question              | One side                                                  | Other side                                | Here                      |
| --------------------- | --------------------------------------------------------- | ----------------------------------------- | ------------------------- |
| Attaching to a leader | openreel rewrites the child's keys to hold its place      | Lottie only multiplies matrices           | Lottie: nothing rewritten |
| Path and position     | WeftCut: one or the other                                 | CSS and Rive: path plus the own transform | They add                  |
| Repeat copies         | After Effects, Lottie and openreel compound one transform | Graphite gives each copy its index        | Per copy, from lists      |

### Sources

Mechanics only; nothing copied. MIT unless noted.

- Follow: [openreel cycle guard L86-96](https://github.com/Augani/openreel-video/blob/a245e661f4a674e490667861df5f06419abb5d37/packages/core/src/motion/motion-hierarchy.ts#L86-L96)
  and [key rewriting L350-424](https://github.com/Augani/openreel-video/blob/a245e661f4a674e490667861df5f06419abb5d37/packages/core/src/motion/motion-hierarchy.ts#L350-L424);
  lottie-web [parents read out of range L34-46](https://github.com/airbnb/lottie-web/blob/bede03d25d232826e0c9dca1733d542d8a7754fb/player/js/elements/helpers/FrameElement.js#L34-L46)
  and [matrix chain L32-54](https://github.com/airbnb/lottie-web/blob/bede03d25d232826e0c9dca1733d542d8a7754fb/player/js/elements/helpers/TransformElement.js#L32-L54);
  [Lottie spec, layers](https://github.com/lottie/lottie-spec/blob/4b55957472f8718e34e9c1298f0e8f021b6c597f/docs/specs/layers.md)
  (Community Specification License 1.0; hidden layers still lead);
  [spine point-only link L181-190](https://github.com/EsotericSoftware/spine-runtimes/blob/25f3ffa397a126df957a0b50b5648f6f50831a41/spine-ts/spine-core/src/BonePose.ts#L181-L190)
  (Spine licence, ideas only).
- Path: motion-canvas [even speed L5-21](https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/2d/src/lib/curves/getPointAtDistance.ts#L5-L21)
  and [curve through points L26-53](https://github.com/motion-canvas/motion-canvas/blob/7b91435c301d530351dcf5ebb91dd139c002e405/packages/2d/src/lib/curves/getBezierSplineProfile.ts#L26-L53);
  [Rive path and facing L21-64](https://github.com/rive-app/rive-runtime/blob/3e5e5205cf40cb67c79a3ee01daf614bcc648414/src/constraints/follow_path_constraint.cpp#L21-L64);
  [anime stop or wrap L32-37](https://github.com/juliangarnier/anime/blob/271ec6787976305647d63cb4d406a8b3ca4fe447/src/svg/motionpath.js#L32-L37);
  [WeftCut path or position L10-19](https://github.com/WeftCut/WeftCut/blob/bf67c73247575240431c292f1dffaabd9e24d1ea/apps/desktop/native/src/state/transform.rs#L10-L19);
  [CSS Motion Path](https://drafts.csswg.org/motion-1/) (open stops, closed wraps);
  [GSAP MotionPathPlugin](https://github.com/greensock/GSAP/blob/5e6c35ff8eedea12d4f229129def635277d8b0f2/src/MotionPathPlugin.js)
  (GSAP standard licence, ideas only).
- Repeat: [openreel repeater L1442-1472](https://github.com/Augani/openreel-video/blob/a245e661f4a674e490667861df5f06419abb5d37/packages/core/src/motion/motion-shape-modifiers.ts#L1442-L1472);
  [lottie-web repeater](https://github.com/airbnb/lottie-web/blob/bede03d25d232826e0c9dca1733d542d8a7754fb/player/js/utils/shapes/RepeaterModifier.js);
  [Graphite per-copy index L14-59](https://github.com/GraphiteEditor/Graphite/blob/44276a46bafefb6aaaf8ccc99b70aec62b4e48db/node-graph/nodes/repeat/src/repeat_nodes.rs#L14-L59) (Apache-2.0);
  [Rive copies along a path L14-39](https://github.com/rive-app/rive-runtime/blob/3e5e5205cf40cb67c79a3ee01daf614bcc648414/src/constraints/list_follow_path_constraint.cpp#L14-L39);
  [rlottie L1607-1641](https://github.com/Samsung/rlottie/blob/ea06d2f29ba01b8d06c00a838d107f5e484ae59b/src/lottie/lottieitem.cpp#L1607-L1641) (mixed licences, ideas only);
  [After Effects repeater](https://helpx.adobe.com/after-effects/using/shape-attributes-paint-operations-path.html).
- Forms: [openreel crossfade morph](https://github.com/Augani/openreel-video/blob/a245e661f4a674e490667861df5f06419abb5d37/packages/core/src/motion/motion-morph.ts);
  our own `shape-morph.ts` already does each step.

## ICON-R1 (2026-12-29): where icons come from

Read at a21b0a4. `/steroids` on the existing corpus (no repo added), then `/research2` decision mode.
Scripts, frames and packages: git-ignored `.gg/runs/icon-r1/`. Nothing in the app was changed.

**Decision: bundle Lucide's line icons as one data file and turn each icon into our own shape layers.
Add Phosphor's filled icons as a second file for solid looks. The user's own file always wins.**

Order for the agent:

1. The user's file, if there is one.
2. Lucide for lines, Phosphor for solid shapes. One family per shot.
3. A generated picture, placed as a picture, for glossy or illustrated icons no set has.
4. Shapes drawn by hand, for a symbol no set has.

Brand marks follow their own rule below. Tracing a generated icon is not a route until it keeps holes.

### Sizes in clip 21

Measured on 1920x1080 frames, visible part only, in px (width x height).

| Where    | Time   | Size                                                                     |
| -------- | ------ | ------------------------------------------------------------------------ |
| Chat bar | 20.2 s | microphone 10x14, picture 14x14                                          |
| Sidebar  | 20.2 s | menu 13x8, settings 16x16, history 14x13; menu close up at 17.3 s: 51x34 |
| Cards    | 20.2 s | compass 19x19, bulb 14x18, pencil 16x17; compass tilted at 18.8 s: 31x41 |
| Orbit    | 21.7 s | 82 to 158 wide, 88 to 130 high                                           |

Our own TASTE-10 export is no longer on disk, so our icon sizes could not be measured again; the
owner's notes in [taste.md](taste.md) stand. The trials drew each icon in a square box of 19 (chat
bar, sidebar), 23 (cards), 68 (close up), 130 (orbit) and 600 px (large).

### The routes compared

Same eight icons: menu, send, microphone, document, map, play, search, settings. All drawn by our own
renderer, on light and dark, and looked at in frames of true size. "Read" counts the icons I could
name at 19 px on a shuffled sheet without labels. I knew the list, so it is a weak test.

| Route                             | Read at 19 px | At 600 px                                      | Styles                                      | Licence                   | Install size | Motion                                |
| --------------------------------- | ------------- | ---------------------------------------------- | ------------------------------------------- | ------------------------- | ------------ | ------------------------------------- |
| **Set: Lucide lines**             | 8 of 8        | Clean                                          | Any line width, two-tone on closed outlines | ISC, part MIT             | 0.67 MB      | Best: everything but a keyed width    |
| **Set: Phosphor filled**          | 6 of 8        | Clean, holes see-through                       | Solid; the set also has 5 other styles      | MIT                       | 0.62 MB      | Turns and tilts; no draw-on, no width |
| **User's PNG** (Tabler stood in)  | 8 of 8        | Clean from 1024 px                             | Whatever the file is                        | The user's                | 0            | Turns and tilts; colour is baked in   |
| **Generated lines, traced today** | 3 of 8        | Holes filled in, curves show flat edges        | One flat colour                             | The image service's terms | 0            | As filled                             |
| **Generated solid, traced today** | 5 of 8        | Same faults, fewer holes to lose               | One flat colour                             | Same                      | 0            | As filled                             |
| **Generated picture, not traced** | 8 of 8        | Rich but a little soft (about 300 px each)     | Any                                         | Same                      | 0            | Turns and tilts; nothing inside moves |
| **Drawn from shapes** (by me)     | 8 of 8        | Good; stub at the plane's tip, nubs on the map | Any, but each one is new work               | Ours                      | 0            | As Lucide                             |

Verdict per icon:

| Icon       | What happened                                                                                                   |
| ---------- | --------------------------------------------------------------------------------------------------------------- |
| Menu       | Fine everywhere, but Phosphor's filled one is a box with lines and reads as a list. Use its bold or regular one |
| Send       | Traced lines lose the fold and become a location arrow                                                          |
| Microphone | Fine everywhere                                                                                                 |
| Document   | Both traces lose the text lines: a blank sheet                                                                  |
| Map        | Traced lines lose the folds and become a flag. The generated picture is the busiest at 19 px                    |
| Play       | Fine everywhere                                                                                                 |
| Search     | Both traces fill the lens: a table-tennis bat. Phosphor's filled one looks like a target                        |
| Settings   | Both traces fill the hole: a splat. The sets and the drawn one stay clear                                       |

What this means:

- **The shapes were never the limit.** Eight good icons came out of ordinary shape layers. The in-app
  agent left mostly circles in TASTE-10, so it needs ready icons, not new drawing powers.
- **Tracing fails on holes.** `trace_shape` lost holes in 7 of 8 line icons and 3 of 8 solid ones
  (overlap with the source as low as 0.368). It also rounds curves to flat pieces that show at 600 px.
  Keeping the holes in a trial copy made all eight readable, but the flat pieces stayed.
- **Thin lines fade.** Lucide at width 1 and Phosphor thin are faint at 19 px. Width 2 is the default;
  use 1 to 1.5 only from about 60 px up.
- **A dark PNG vanishes on a dark ground,** and `tint` keeps brightness, so it can't rescue it.
- **One set can't do every look.** Filling Lucide's own outlines worked for some of twelve icons and
  failed on others, bell and heart included, whose outline is not marked as closed. Hence the second file.

**Cost:** three draft sheets of eight icons, 15 credits, $0.075, through GG Coder's image tool with the
app's own draft model (`gpt-image-2-6/economy-text-to-image`). kie.ai is not reachable from this session's
network, so the app's own request code was not run. The final-quality model was not tried. SVG output is
listed for it, but the service refused the request at no charge.

### Turning an icon file into our layers

A throwaway converter read every icon in four sets: Lucide, Phosphor (regular, fill, two-tone), Tabler
and Simple Icons, 17,722 files with aliases.

- **UI sets work.** No read errors, and nothing in those files the converter had to skip. Three Tabler icons
  broke a limit of our shape layers. Median overlap with the canvas library's own drawing was 0.997 or
  better; the measure forgives edge pixels.
- **Real holes work today.** Joining a hole to its outline by a cut of no width makes one polygon with a
  see-through hole. No seam showed at any size, still or turning. It does show while morphing.
- **Keep fractions.** `trace_shape` rounds to whole permille, almost 2 px across a 1920 frame. Shape
  points accept fractions, so an icon must not be rounded.
- **Brand files are harder.** 111 of 3,480 Simple Icons go over 1,000 points in one outline, and 38 fell
  below 0.97 overlap, the worst at 0.48. Place a brand mark as a picture instead.
- **Not carried over:** gradients, patterns, masks, clips, filters, text, class styles, `transform`, linked
  or embedded pictures. A user's file with any of these should become a picture, and the agent should say so.

**A user's SVG is refused today.** The real import code answers "video stream without size or frame
rate", which tells nobody what to do. PNG imports fine. `@napi-rs/canvas`, already installed, can draw
an SVG to a PNG: that is how the test PNGs were made. A user's SVG is untrusted: read shapes only, never
scripts or links.

### How an icon stays editable

Each line was rendered and its frames looked at. "Lines" is Lucide, "filled" is Phosphor.

| Change                       | Lines                                                                                     | Filled                                                    | Picture               |
| ---------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------- | --------------------- |
| Set the colour               | Works                                                                                     | Works                                                     | No                    |
| Colour over time             | Workaround: fade in a copy in the new colour. Looks clean                                 | Same                                                      | No                    |
| Set the line width           | Works                                                                                     | Missing: pick another weight                              | No                    |
| Line width over time         | **Missing.** Fading between two widths shows a ghost halo                                 | Morphing thin to bold works, but a notch opens at the cut | No                    |
| Drawing on                   | Works, part after part with `drawStaggerPermille`                                         | **Missing:** a fill is never trimmed, so nothing happens  | Mask only (not tried) |
| Morph, similar parts         | Works: menu to close, with the middle line shrinking to a point                           | Works without holes                                       | No                    |
| Morph, other part counts     | Workaround: start from two copies of play to reach pause's two bars. Lines overlap midway | **Bad with holes:** the cut tears open                    | No                    |
| Tilt                         | Works                                                                                     | Works                                                     | Works                 |
| Turn on its axis in an orbit | Works: `path` for the ring, `rotationYMilliDegrees` for the turn, both keyed              | Works, holes stay open                                    | Works                 |

**Turning rule.** A full turn makes a flat icon vanish twice a lap; in the orbit test one icon was
a hairline or gone in each of the six frames checked. Default to a swing of about 35 to 40 degrees each way, out of step
between icons, with a little tilt. That is close to what clip 21 shows.
For a full turn, stack about nine copies at small depths with darker middles: a large gear looked solid.
With only five copies on small icons, flat sides broke into separate lines edge-on, so a proper version
needs real side walls. Never turn an icon that means a direction past edge-on: send and play point backwards.

### Brand marks

Practical guidance, not legal advice.

1. **When:** only if the brief is about that brand or names it. Never as decoration, and never to suggest
   that the brand made or backs the video.
2. **Source, in order:** the user's file; the brand's own press or brand page; then a known collection such
   as Simple Icons, after opening its source link. Record where the file came from.
3. **The user's choice wins.** Mention a brand's rule once, as advice, and do what the user asks.
4. **No proper source:** use a plain icon or the name in text, and say so.
5. **Never draw, trace or generate a lookalike and present it as real.** No made-up marks for real brands.
6. **Motion and colour:** keep the mark's own colours and shape unless the user says otherwise. Move it as a whole.

Why:

- Simple Icons' [disclaimer](https://github.com/simple-icons/simple-icons/blob/bdb4f106/DISCLAIMER.md) (read
  in the package) says its CC0 licence does not make every icon CC0, and asks users to get the right permission.
- It is one colour per mark, so a four-colour mark needs the brand's own file. Of 3,480 marks, 849 link to
  brand rules. Ten names checked: Slack, LinkedIn, OpenAI, Microsoft, Adobe and Canva are not in it.
- [YouTube's brand page](https://www.youtube.com/howyoutubeworks/resources/brand-resources/) says not to
  rotate, tilt or recolour its icon, and asks for approval in film and TV. Clip 21 tilts it, but Google owns it.
- [US Ninth Circuit guidance](https://www.ce9.uscourts.gov/jury-instructions/civil/chapter-15/15-26-defenses-nominative-fair-use/)
  allows naming a brand when needed, using no more of the mark than needed and suggesting no backing.
  [EU law](https://legislation.gov.uk/eudr/2015/2436/article/14/data.pdf) has a similar limit tied to honest practice.

The last two points come from search results: this session's network blocks those pages, so they were not opened.

### What to bundle

No new package at run time. A script reads one pinned file and writes ours, as
[gg-framework does](https://github.com/KenKaiii/gg-framework/blob/80ce0f7e/gg-app/scripts/gen-icons.mjs#L109-L152).
Sizes are the icon data alone; npm packages were checked against the registry's checksum.

| File                | Taken from                                                    | Licence (file read)                           | Size, and zipped     | Why it earns its place                                                             |
| ------------------- | ------------------------------------------------------------- | --------------------------------------------- | -------------------- | ---------------------------------------------------------------------------------- |
| Line icons, first   | `@iconify-json/lucide` 1.2.170, 2,306 entries (2,212 visible) | ISC; the icons that came from Feather are MIT | 665,096 B, 106,812 B | Fixes the owner's complaint; true lines keep width, drawing on and morphing        |
| Solid icons, second | `@iconify-json/ph` 1.2.2, `-fill` only                        | MIT                                           | 615,621 B, 160,047 B | Clip 21's orbit is solid shapes, and filling Lucide's outlines is not reliable     |
| Search words        | `lucide-static` 1.96.0, `tags.json`                           | As Lucide                                     | 419,463 B, 71,930 B  | Optional: finds "gear" when the icon is called `settings`. Trim it, or try without |

Both licence texts must ship with the app, and the files need a `build.copy` line in `electrobun.config.ts`.
The whole Lucide set costs less than choosing: 200 icons are 58,961 B, but a missing one sends the agent
back to drawing circles.

Left out:

- **Tabler** 3.64.0, MIT, 2.27 MB: as clear as Lucide at over three times the size.
- **Phosphor, all six styles:** 4.37 MB. Its line styles are filled outlines, so they lose drawing on and width.
- **Simple Icons** 16.42.0, 16.1 MB: looked up when a brief names a brand, never bundled.

### Where good projects disagree

| Question        | One side                                                                                                                                                                                                                                                                                     | Other side                                                                                                                                                                                                                                                                            | Here                                                                 |
| --------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------- |
| Fetch or bundle | [Motion Canvas L69-74](https://github.com/motion-canvas/motion-canvas/blob/7b91435c/packages/2d/src/lib/components/Icon.ts#L69-L74) and [OpenPencil L10-42](https://github.com/open-pencil/open-pencil/blob/3ffd51a9/packages/core/src/icons/api.ts#L10-L42) fetch from Iconify: huge choice | [anarlog L36-40](https://github.com/fastrepl/anarlog/blob/d75abd8c/eslint.config.js#L36-L40) bans that; [n8n L85-94](https://github.com/n8n-io/n8n/blob/ca25871c/packages/cli/src/modules/agents/integrations/platforms/teams/teams-app-icons.ts#L85-L94) loads Lucide from a package | Bundle: same video every time, works offline                         |
| Unequal parts   | [morphicons L254-308](https://github.com/guillermolg00/morphicons/blob/8c3e3c7c/src/core/plan.ts#L254-L308) duplicates parts, so none appears from nowhere                                                                                                                                   | [Motion Canvas L54-99](https://github.com/motion-canvas/motion-canvas/blob/7b91435c/packages/2d/src/lib/utils/diff.ts#L54-L99) pairs parts by id, copies the last one when a pair is short, and adds or removes the rest                                                              | Duplicate, or shrink to a point: both work with today's `morphTo`    |
| Unknown name    | n8n quietly uses a default icon                                                                                                                                                                                                                                                              | gg-framework stops and names the missing icon                                                                                                                                                                                                                                         | Stop and offer the nearest names: a wrong icon is what we are fixing |

### Build phases (listed, not drafted)

1. **Icon file and placing tool.** The script, Lucide's file, licences and `build.copy`; one small tool that
   takes a name or search words, size, colour and width, and writes ordinary shape layers. It must return a
   short line, not the points: the eight icons are 21,924 characters as layers. The tool list has a
   48,500-character limit, so its size must be measured. Craft docs then say to use it before drawing.
2. **Solid icons.** Phosphor's filled file, same tool.
3. **A user's SVG.** Simple ones become layers, the rest a picture; a clear message either way.
4. **Tracing with holes.** `trace_shape` keeps holes with the same cut, and unrounded, smoother points.
5. **Motion gaps, only if a video needs them:** keyed line width, keyed colour, icon-to-icon morph that
   pairs parts by itself, and real thickness for a full turn.

Brand marks need no tool: the rule goes in the craft docs with phase 1.

### Built: ICON-1 (2026-12-31)

`place_icon` places a bundled icon as ordinary shape layers. Phases 1 and 2 above are done here, 3 and 4 in ICON-2 below; 5 is not.
Frames, brief and project: git-ignored `.gg/runs/icon-1/`.

| What               | Result                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------- |
| Icons              | 2,286 Lucide lines, 1,444 Phosphor filled, from `scripts/vendor-icons.ts`; same files on repeated runs      |
| Left out           | 19 brand marks in Lucide, every `-logo` and `lego` icon in Phosphor, and `search-large` (a filled outline)  |
| Files              | 888,714 B and 668,631 B with search words; both licence texts ship beside them                              |
| Search             | By names alone, 18 of 45 everyday words found nothing in Lucide and 19 in Phosphor, so tags were added      |
| Against the source | Median overlap 0.998 for both sets at 192 px; every icon passes our layer limits, 746 points at most        |
| Tool list          | 49,398 to 50,557 characters (limit 60,000). No older tool text was cut: the owner raised the limit that day |
| Prompt             | 5,999 to 5,996 characters (limit 6,000), by shortening three older lines                                    |

- **Search words** are up to 12 single words per icon from each project's own tags, plus a short list of
  everyday words by hand in the script. Brand names are taken out, so "microsoft" does not return four squares.
- **Built app:** eight icons from each set at 19, 68 and 130 px on light and dark, a gear at about 600 px drawing on, a
  solid one swinging 38 degrees. Holes showed the stripes behind them and no seam was seen.
- **In-app agent:** one six-second brief that asked for icons but named no tool. It called `place_icon` for all
  three, swapped two with the same item, and swung them 25 to 30 degrees out of step. About $0.52 at list price with
  its self-check. One run, so it shows the agent can find the tool, not how often it will.

### Built: ICON-2 (2026-12-31)

`import_media` takes the user's SVG, `place_icon` with `assetId` places it, and `trace_shape` keeps holes. Frames,
scripts and test logos: git-ignored `.gg/runs/icon-2/`.

**How an SVG is read.** `svg.ts` never deletes bad parts: it writes a new file from a list of known tags, attributes
and values. The clean copy and a PNG (longer side 2048 px) go into the project's `media/`; the original stays as it was.
`svg-shapes.ts` turns a simple one into shapes. Those are drawn and compared with the SVG first; too far off, and the
picture is used.

| What                                  | Result                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| Simple Icons, 3,480 files             | 3,475 as shapes, 5 too detailed, no errors                                                                |
| devicon 2.18.0 (MIT), 2,120 files     | 1,883 as shapes, 184 kept as pictures for gradients, the rest for masks, clipping and the like, no errors |
| Look check, 5,358 drawings compared   | Worst 16 px block: good ones reach 0.074, broken ones start at 0.188; the limit is 0.12                   |
| Looked at, large and small            | 9 logos over stripes at 540, 97 and 32 px, then in the built app: holes and gradients right               |
| Tracing the study's 16 icons, overlap | Mean 0.709 to 0.995, lowest 0.368 to 0.989, as holes now count                                            |
| Tracing the same 16, reply length     | 11,275 to 37,937 characters in all, 789 to 2,180 points: the price of holes and smooth curves             |
| Project saved with old traced points  | Same pixels before and after                                                                              |
| Tool list                             | 50,557 to 50,872 characters (limit 60,000); prompt unchanged at 5,996                                     |

- **Tracing tolerance** is 0.25 px, after a light smoothing (0.35 px at most, 4 passes) that takes out the pixel grid's
  bumps. Close up, 1 and 0.5 px leave flat edges on large curves. 0.1 px needs 59,474 characters for
  0.002 more overlap.
- **The canvas library** (`@napi-rs/canvas` 1.2.1) sent no request for a linked file, drew no outside file and ran no
  script when tried. We don't rely on it: nothing outside the list reaches it.
- **Slow files.** Its drawing can't be stopped, and small files could keep it busy for good: masks in masks, very fine
  dashes, hundreds of blurs. `cleanSvg` counts each such part as many plain ones. None of 5,600 real logos is refused.

Limits:

- A file built to be slow but inside the limits still holds the app: 15 s for 65 huge blurs, 45 s for one tangled line
  of 74,000 points. A real drawing took 2.4 s at most.
- An embedded picture over 33,554,432 px (5,792 x 5,792, or 128 MB decoded) is not drawn; the reply says so. Measured
  with PNG, JPEG, WebP and GIF: only the pixel count matters, not the side or the colour depth.
- The library draws no picture used inside a filter (`feImage`), whatever its size, and nothing says so.
- Text is drawn once, at import, with this computer's fonts; the reply says so.
- The library ignores blend modes and fixed-width lines and draws `feDropShadow` differently; the reply names them.
- In the built app the tools were called by a test hook in a copy, not by the agent: its window has no import button or
  chat yet. The in-app agent can import only from the project or app data folder.

### Limits (ICON-R1)

- One person's eye, one sheet per generated style, still frames rather than playback.
- The drawn icons are mine, not the in-app agent's: they show what shapes can do, not what it would draw.
- The user's file was tested with Tabler icons, not a real customer's file.
- The study's converter was a throwaway; ICON-1 wrote its own, with tests.

### Sources

Mechanics only; no code copied. Files were read unless noted.

- Turning icon parts into curves, and fitting them to one grid:
  [morphicons `normalize.ts` L259-356](https://github.com/guillermolg00/morphicons/blob/8c3e3c7c/src/core/normalize.ts#L259-L356) (MIT).
- Checking brand source links:
  [Simple Icons `ourlint.js` L195-248](https://github.com/simple-icons/simple-icons/blob/bdb4f106/scripts/lint/ourlint.js#L195-L248).
- Motion Canvas is MIT (recorded in GFX-R2). Licences of OpenPencil, anarlog, n8n and gg-framework: unverified, ideas only.
- Licence files read in the downloaded packages: Lucide, Phosphor, Tabler, Simple Icons.
