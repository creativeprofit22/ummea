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
  Built: turn order Z, then X, then Y (Y about the screen vertical); all shape layers of an item
  share one pivot (centre of their 3D bounds) so a cube turns as one; eye 2000 permille of frame
  height unless `perspectivePermille` says otherwise.
- FX-2: stateless, integer hash, draws batched by opacity step.
- FX-3: seeded tiles made once per render, `createPattern` fills (text included). No Skottie noise.
  Built: noise, halftone, stripes and image fills on text, rect and shape layers; tiles cached per render; a pattern fill's glyph edges match mid-grey solid text (Skia tunes solid-colour text by brightness).

## Phase order

Keep GFX-5 → GFX-6 → GFX-7 → GFX-8 → FX-2 → FX-3: smallest first, and morph and 3D reuse the
shape-layer pivot and transform from GFX-5. Scopes were changed to native through a Roadmap edit.

## Later: animated RGB glitch

Both pinned FFmpeg builds (7.1, 8.1.2) list `rgbashift` and `chromashift` (animatable via
`sendcmd`), `noise` and a `perlin` source: the route for an animated glitch. Not built.
