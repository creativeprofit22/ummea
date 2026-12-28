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
