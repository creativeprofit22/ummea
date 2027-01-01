# Drawing on the graphics card (GPU-R1)

Decision research, 28 December 2026. `/steroids` code search, then `/research2` in decision mode. Trial
scripts and raw output were in git-ignored `.gg/runs/gpu-r1/`, since deleted. No engine code changed. PC: Windows 10, i7-8700, GTX 1080, driver 561.17.

## Decision

**Keep today's CPU Skia (`@napi-rs/canvas`) for drawing shapes, text and Lottie. Send the pictures it
makes to the card through WebGPU for tilting, blur, sample averaging and glow, and copy back one finished
frame.** Use the `webgpu` package (Dawn), 0.6.2. With no usable card, today's code runs unchanged.

| Option                              | Verdict       | Why                                                                                                                                                            |
| ----------------------------------- | ------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| CPU Skia + `webgpu` 0.6.2           | **Chosen**    | Fastest on tilting, blur and averaging. Text and Lottie stay as they are. Its averaging matches today's within 1.5/255                                         |
| `skia-canvas` 4.0.2 for all drawing | Rejected      | No Lottie. Small light text on dark is thinner, thin curves are jagged, and averaging in 8 bits tints see-through colours. No clear speed win on a whole scene |
| Electrobun 2.0.8's own WebGPU       | Rejected      | Works, but its wrapper has no `copyTextureToBuffer`, so a drawn picture can't be copied back; no lost-device event, card name or device options                |
| Both `skia-canvas` and `webgpu`     | Rejected      | Two copies of Skia and two card drivers, for no tested gain                                                                                                    |
| Everything on the CPU               | Fallback only | By far the slowest at tilting                                                                                                                                  |

| Package             | Licence (read from the package)                                                                                                    | Installed size                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `webgpu` 0.6.2      | `LICENSE.md` is BSD-3-Clause; `package.json` says MIT. `dxcompiler.dll` has its own licence and notices files, which must ship too | 137,491,009 bytes for all systems. Windows needs `dawn.node` (12,177,408) and `dxcompiler.dll` (17,099,776) |
| `skia-canvas` 4.0.2 | MIT                                                                                                                                | 250,549 bytes + 23,263,005 for Windows                                                                      |

Copy only the Windows files into the app. Without `dxcompiler.dll` no shader compiles
(`DynamicLib.Open: dxcompiler.dll Windows Error: 87`). `d3dcompiler_47.dll` (4,916,728 bytes) is left out:
the tilt, blur, average and whole-frame passes gave byte-identical pictures without it in the package folder.

## Built: `apps/desktop/src/bun/gpu.ts` (GPU-1)

`openCard` opens and proves the card once per launch, `card.run` does one picture job, and `onCard` restarts a
failed render on the CPU. Set `UMMEA_GPU_CHECK=1` to make the built app open the card
and log the result. Measured 28 December 2026:

```
script     graphics card nvidia-geforce-gtx-1080, driver 32.0.15.6117, ready in 246 ms
script     graphics card nvidia-geforce-gtx-1080, driver 32.0.15.6117, ready in 226 ms
built app  graphics card nvidia-geforce-gtx-1080, driver 32.0.15.6117, ready in 266 ms
```

- **Built app:** the package finds its files in `bun/dist/win32-x64/` with no path code of ours. With
  `dxcompiler.dll` or `dawn.node` missing, the app logs one line with the reason and keeps running.
- **Memory:** 300 jobs at 1920x1080, one run: the card stayed at 1606 MiB from the first job to the last (all
  programs together), then 1590 after `release()`, as before the first job. In the other run it rose from 1567 to
  1612 MiB after job 150 and read 1606 after `release()`; the next run started at 1562 MiB, before opening the card.

## Built: `apps/desktop/src/bun/render-graphics-card.ts` (GPU-2)

A frame with a tilted item is put together on the card, for drafts and exports; every other frame takes the
old code, byte for byte. The canvas still draws all text, shapes and Lottie:

- **Stacking:** items the card doesn't tilt go on one canvas, the sheet. When a tilted picture comes up, what
  the sheet holds is uploaded first, so the order holds even between the layers of one item.
- **Tilting:** 4 samples a pixel, each placed through the inverse matrix and not `dpdx`/`dpdy`.
- **Fades:** a see-through item of several layers is stacked by itself, then faded once.
- **Kept on the card:** pictures (256 MB, as before) and each item's sheets, while its key holds.
- **Read back:** once per frame.
- **Old path:** `cardTilts` is the one list. Masked items and items with nothing flat to tilt are drawn by the
  canvas, and the card only stacks them. GPU-3 below adds focus blur.
- **Choice:** `render()` opens the card for a sequence `usesCard` accepts (and, since GPU-3, for an export with
  motion blur; since BLUR-2 a blurred draft too), and returns `drawnBy`, which is part of the draft's name. `UMMEA_GPU=off` draws graphics,
  decodes footage and encodes drafts on the CPU; tests set it. Exports may still encode on the card, and
  reference videos may still decode on it.

Against the CPU path at 1920x1080 on the GTX 1080 (captions, a dense table, an app window, six turning cards,
thin lines, thin bars, a shrinking table and app window, a see-through phone; 24 frames): no pixel over 8/255, the
largest difference 3/255, every repeat byte-identical. Enlarged pairs looked the same in text weight, thin lines
and edges. Shrinking cards needed no smaller copies.

What costs time is `canvas.data()`, which copies the whole canvas (2.3 ms at 1080p, more during a render), and
searching it for what was drawn (1.7 ms). Both run only when a layer really drew on the sheet. Tilting and
stacking take under 1 ms a sample. Results: GPU-2 in [render.md](../benchmarks/render.md).

## Built: motion blur and focus blur on the card (GPU-3)

- **Motion blur:** every frame that changes inside the shutter goes to the card. Each stacked sample is added, as
  premultiplied whole numbers times its weight, to a 32-bit sum (16-bit floats hold only about 8 samples exactly).
  One last pass divides and turns to straight alpha, so only the finished frame is copied back. Two sum pictures
  take turns: about 66 MB of card memory at 1080p, 265 MB at 4K.
- **Focus blur** (`render-graphics-card-focus.ts`): the canvas's recipe with the same numbers, from `focusMaths`
  in `render-graphics-focus.ts`. Canvas `blur(Npx)` is three plain averages over 2N, 2N and 2N + 1 pixels: the
  weights match its output to the last digit for N = 1, 2 and 3. The item is drawn with `focusMargin` around the
  frame, halved in steps, blurred, enlarged and mixed along the focus line in 16-bit floats.
- **Still on the canvas:** the blur of an item cut by a still mask, as the mask is over the soft picture.
- **Drawn area:** kept, by measuring. Copying and searching a full 1080p canvas cost about 8 ms a sample. One
  run each of the 60 s graphics scene on the card: 263 s without the area, 162 s with it. Against the CPU path
  that scene is about even: a `/bench` was stopped part-way, with its pairs going both ways on a busy PC. Items
  that change in the shutter are drawn on a canvas the size of their area, found once per frame; those that hold
  are drawn once. Particles and shadowed items still use the full canvas (`costlyToCover`).
- **Differences from the CPU path**, on the software card at 320x180: averaging at 5, 8 and 64 samples within
  2/255; focus blur at most 3/255 over 12 cases (6 allowed). A 540-line draft and a 1080-line export are equally
  soft within 10%.

Results: GPU-3 in [render.md](../benchmarks/render.md).

## Does it load in Bun?

Tried in 1.4.4 (the app's) and 1.4.5 (this PC's).

| Approach                                | Result                                                                                                                                                                                                                                                                                                             |
| --------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `skia-canvas`                           | Loads in both. Vulkan, `NVIDIA GeForce GTX 1080`                                                                                                                                                                                                                                                                   |
| `webgpu`, card                          | Loads in both. Direct3D 12, `nvidia pascal`                                                                                                                                                                                                                                                                        |
| `webgpu`, Windows' software card (WARP) | Loads in both with `create(["backend=d3d12", "adapter=Microsoft"])`. `forceFallbackAdapter` finds nothing                                                                                                                                                                                                          |
| `webgpu`, Vulkan                        | Fails: `Couldn't load Vulkan: DynamicLib.Open: vulkan-1.dll Windows Error: 87`                                                                                                                                                                                                                                     |
| Electrobun's binding                    | From its own release folder: loads, no window needed, a buffer round trip works, but the process did not exit by itself. Elsewhere it fails: `Electrobun FFI is unavailable ... Failed to open library ... ElectrobunCore.dll": error code 126`. The timing jobs fail: `enc.copyTextureToBuffer is not a function` |

## Times at 1920x1080

Median of 30 runs after 4 warm-up runs, as printed; two separate runs (first / second). One job at a time.
These are script timings, not `/bench` runs, so compare sizes, not decimals.

| Job                                          | Today (CPU)           | `skia-canvas`, card | `skia-canvas`, CPU    | WebGPU, card      | WebGPU, software        |
| -------------------------------------------- | --------------------- | ------------------- | --------------------- | ----------------- | ----------------------- |
| One tilted shadowed card, drawn              | 37.75 ms / 24.25 ms   | 10.65 ms / 8.31 ms  | 14.52 ms / 13.69 ms   | 0.22 ms / 0.18 ms | 5.21 ms / 5.35 ms       |
| Wide blur, 24 px                             | 36.95 ms / 23.48 ms   | 8.92 ms / 7.06 ms   | 40.81 ms / 23.06 ms   | 5.35 ms / 4.80 ms | 1303.58 ms / 1298.57 ms |
| Average 8 samples, already in place          | 47.22 ms / 42.61 ms   | 58.67 ms / 48.19 ms | 100.73 ms / 87.07 ms  | 0.27 ms / 0.30 ms | 23.04 ms / 22.54 ms     |
| Copy the finished frame back                 | 3.55 ms / 2.69 ms     | 11.49 ms / 8.91 ms  | 5.80 ms / 2.65 ms     | 1.72 ms / 1.60 ms | 1.82 ms / 1.93 ms       |
| **Whole frame: 8 tilts, average, copy back** | 295.23 ms / 214.82 ms | 22.63 ms / 19.52 ms | 165.49 ms / 105.80 ms | 2.25 ms / 2.34 ms | 69.19 ms / 64.45 ms     |

How to read it:

- "Today" is the app's own code. Its whole-frame job also finds the moving area first.
- `skia-canvas` draws lazily: a one-pixel read printed 1.09 ms for the tilt but may not finish the work, so its
  tilt row includes the copy back.
- `skia-canvas` averages slowly here because the 8 frames came from memory. In the whole-frame job they were
  already on the card.
- WebGPU's blur is an exact 145-step blur each way, not tuned. Software WebGPU is too slow for that one.
- First use costs more: opening the card took 208 ms and building the passes 336 ms, input files included.

Moving pictures to the card, which can cancel the gain:

| Job                                                | WebGPU, card        | WebGPU, software    |
| -------------------------------------------------- | ------------------- | ------------------- |
| Upload the card picture, 1920x1800                 | 3.74 ms / 3.57 ms   | 4.27 ms / 4.40 ms   |
| Upload one 1920x1080 frame                         | 2.25 ms / 2.25 ms   | 2.55 ms / 2.55 ms   |
| Upload 8 full frames, average, copy back           | 16.33 ms / 16.73 ms | 44.29 ms / 47.45 ms |
| Whole frame, plus uploading its picture every time | 6.11 ms / 6.02 ms   | 70.68 ms / 70.52 ms |

### A whole scene

One tilted card is the best case. This is the graphics-led bench scene (text, lines, particles), 150 frames
of 8 samples, textures as flat grey in every approach. It redraws everything, without the app's reuse of
still items. "hybrid" is the chosen approach with only the averaging on the card:

```
today      150 frames x 8 samples: total 13814 ms | median 71.7 ms/frame | slowest 247.0 ms | drawing 4645 ms, rest 9169 ms
hybrid     150 frames x 8 samples: total 9956 ms | median 52.2 ms/frame | slowest 250.7 ms | drawing 4880 ms, rest 5076 ms
skia-card  150 frames x 8 samples: total 10340 ms | median 16.9 ms/frame | slowest 419.8 ms | GPU
skia-cpu   150 frames x 8 samples: total 12349 ms | median 69.2 ms/frame | slowest 210.5 ms | CPU
today      150 frames x 8 samples: total 13823 ms | median 71.5 ms/frame | slowest 254.7 ms | drawing 4665 ms, rest 9159 ms
hybrid     150 frames x 8 samples: total 10179 ms | median 55.4 ms/frame | slowest 191.8 ms | drawing 4733 ms, rest 5446 ms
skia-card  150 frames x 8 samples: total 11165 ms | median 18.9 ms/frame | slowest 423.0 ms | GPU
skia-cpu   150 frames x 8 samples: total 12093 ms | median 67.6 ms/frame | slowest 208.1 ms | CPU
```

`/bench`, hybrid against `skia-canvas` on the card, up to 10 runs:

> No clear answer: hybrid is between 27% higher and 18% lower on sceneMs than skia-card (not sure).

So drawing on the card is no clear win over a whole scene: `skia-canvas` is quicker on a typical frame, much
slower on particle-heavy ones. Speed is a tie; looks and Lottie decide it.

## Where an export's time goes

|                 | Footage-led (`render-bench.ts --quality export --blur`) | Graphics-led (`render-graphics-bench.ts`) |
| --------------- | ------------------------------------------------------- | ----------------------------------------- |
| Whole export    | 40572 ms                                                | 144553 ms                                 |
| Draw            | 412 ms                                                  | 67518 ms                                  |
| Read back       | 235 ms                                                  | 24132 ms                                  |
| Blend (average) | 170 ms                                                  | 41839 ms                                  |

Decode, filters and encode come from replaying each export's FFmpeg command, stopped after each stage, with
one ready frame in place of drawing (two passes):

```
footage #1: decode only (6 inputs)               5137 ms
footage #1: feed raw frames only                 5622 ms
footage #1: decode + filters                     43493 ms
footage #1: decode + filters + encode            45131 ms
footage #2: decode only (6 inputs)               5092 ms
footage #2: feed raw frames only                 5484 ms
footage #2: decode + filters                     43629 ms
footage #2: decode + filters + encode            44900 ms
graphics #1: decode only (1 inputs)              1439 ms
graphics #1: feed raw frames only                5557 ms
graphics #1: decode + filters                    18480 ms
graphics #1: decode + filters + encode           19720 ms
graphics #2: decode only (1 inputs)              1642 ms
graphics #2: feed raw frames only                5351 ms
graphics #2: decode + filters                    18721 ms
graphics #2: decode + filters + encode           19736 ms
footage decode+encode 5431 ms, decode alone 1974 ms
graphics decode+encode 5335 ms, decode alone 1829 ms
```

Stages overlap, so they do not add up. The footage replay is slower than the real export because its
stand-in graphic covers every frame.

What the card can realistically shorten:

- **Graphics-led:** averaging, reading back and tilting. Drawing shapes and text stays on the CPU. With no
  drawing at all, the same export still takes the replay's 19720 ms.
- **Drafts:** tilting and focus blur only, since drafts have no motion blur (unless asked for with `blur: true`, BLUR-2).
- **Footage-led:** almost nothing in this phase's scope. Filters are the bulk; decoding is a small part, and
  encoding already runs on the card. GPU-4 (below) gains only where clips are shown at half size or less.

## Built: decoding footage on the card (GPU-4)

`packages/core/src/render-decode.ts` picks the clips; `apps/desktop/src/bun/render-decode.ts` checks the card once
per launch and turns it off after a fault of its own. NVIDIA only, through FFmpeg's `-hwaccel cuda`; other cards use software.

- **Rule:** a clip shown at half its size or less is halved on the card, then finished in software. The rest are
  decoded in software. Results and the shrink comparison: GPU-4 in [render.md](../benchmarks/render.md).
- **Failure:** FFmpeg can exit 0 after decoder errors, so its error output is read too. The render is redone with
  software decoding and the same encoder; only if that fails as well is the encoder changed.
  The card is turned off for the launch only when the software render finishes with no decoder errors of its own.
  If software fails the same way, as with damaged footage, the card stays on. A file is named only when FFmpeg gives
  its input number.

## Built: encoding drafts on the card (GPU-5)

`draftEncoder` in `apps/desktop/src/bun/render.ts` gives a draft NVENC when the encoder probe exports share chose it and
the size is 160 to 4096 pixels on each side; otherwise libx264. NVENC drafts use the FFmpeg build the probe proved,
so 7.1 on older drivers. Encoder and build are part of the draft's name. A failed encode is redone on libx264, and both
drafts and exports stay there until the next launch. Times are about even: GPU-5 in [render.md](../benchmarks/render.md).

## Feature gaps

| Feature                                    | Chosen approach                                                                                                                 | `skia-canvas`                                                                       |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------- |
| Lottie (Skottie)                           | Unchanged: drawn by today's canvas, then sent as a picture                                                                      | None exported                                                                       |
| Tilted panels (`render-graphics-panel.ts`) | The card tilts the picture itself, 4 samples a pixel. The PNG and the generated Lottie go away. Enlarged, it looks like today's | Has a perspective transform; also looks right                                       |
| Letter spacing, font stretch               | Unchanged                                                                                                                       | Same measured widths in all 11 text samples                                         |
| Text edge weight                           | Unchanged                                                                                                                       | Light text on dark is thinner; raising `textContrast` to 0.5 changed only dark text |
| Canvas filters                             | Unchanged; wide blurs move to the card                                                                                          | `blur`, `brightness` and `drop-shadow` all draw                                     |

The card gets `canvas.data()`, which is premultiplied, so passes work premultiplied and turn to straight alpha
only at the end, for FFmpeg.

## Rules

1. **No usable card:** the render runs on today's CPU code and one log line gives the reason. This replaces
   "shader layers have no CPU fallback" in `render.md`. Prove the card with a small real job, not by asking
   for it: `requestAdapter()` throws for an unknown name and may return null.
2. **Lost card:** the lost event fires, and jobs in flight and later ones fail with `AbortError`; none hung.
   Restart that render on the CPU, and stay there until the next launch. Never mix the two in one video. A new
   device took 118 ms and gave the same bytes, so retrying on the card is possible later.
3. **CI and tests:** use the software card, `adapter=Microsoft`, on Windows, and fail if a different card
   answers. Elsewhere, test the CPU path. Keep blur tests small: software blur is slow.
4. **Allowed difference:**
   - Same passes, card against software: 2/255 per channel (measured at most 1.8).
   - Averaging against `blurSummer`: 2/255 (measured 1.5).
   - Wide blur against today's: 6/255 (measured 4.2; alpha 5).
   - Tilting against today's: no maximum works, since edges are sampled differently (86/255 at worst). On the
     shared test card, at most 0.5% of pixels over 8/255 (measured 0.235%), and look at it enlarged.
5. **Repeatability:** two runs on the same PC must match byte for byte. All four card jobs did, in separate
   processes. Different cards or drivers may differ within rule 4.
6. **Draft cache name:** add how the draft was drawn: `cpu`, or the card's name and driver from
   `adapter.info`. It is known only at run time, so pass it into `draftName`'s recipe beside `DRAFT_RECIPE`, not
   as a constant. Bump `RENDER_RECIPE_VERSION` when passes change.
   - **One recipe per call:** `forFrames` reads the device once, and uses that recipe both to look for drafts
     and in the `draftOf` calls it makes. If only `draftOf` changes, `forFrames` never finds its drafts and
     renders them again.
   - **Fallback mid-render:** `draftOf` picks its name before rendering. A draft that fell back needs the `cpu`
     name for the video, its notes file and the returned path, or CPU pictures are saved as the card's.
   - **Agent bench:** `check` in `scripts/agent-bench.ts` rebuilds the name with the default recipe, so
     it can't tell how the draft was drawn. Take the draft's path from the run, or match
     `r<revision>-<sequence>-<hash>.mp4` with any hash. Range drafts,
     notes and `.part.mp4` files don't count.
   - **GPU-2 tests:** on the card path, `forFrames` reuses a draft made by `draftOf`; a fallback mid-render
     leaves no file under the card's name, and the returned path is the `cpu` one.
7. **Keep the object from `create()` referenced** for the whole launch: once collected, it crashes the process
   (TypeGPU, below).
8. **Memory:** reuse one device and its textures. Over 300 whole-frame jobs the card stayed at 1696 MiB (all
   programs together) and the process ended at 274 MB, from 289 MB. 20 devices opened and closed did not grow
   the card's use either.

## Where good projects disagree

| Job                  | Stop the render                                                                                                                                                                                  | Carry on another way                                                                                                                                                                                                 | Choice here                                                               |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| Card lost mid-render | [Remotion, lines 14-23](https://github.com/remotion-dev/remotion/blob/0af97f6829df0c7291a9381e55fc94fee4737ad1/packages/core/src/effects/gpu-device.ts#L14-L23): error asking to retry or switch | Same file, [lines 96-100](https://github.com/remotion-dev/remotion/blob/0af97f6829df0c7291a9381e55fc94fee4737ad1/packages/core/src/effects/gpu-device.ts#L96-L100): outside a render, returns no device from then on | Restart on the CPU: ummea has a full CPU path, and renders run unattended |

Also used (all read, ideas only):

- [TypeGPU test helper, lines 7-38](https://github.com/software-mansion/TypeGPU/blob/64d3f97ae1f149eca7a039a1a3e68e0422d023a8/packages/typegpu-testing-utility/src/gpu.ts#L7-L38): the crash in rule 7, and pinning the expected card in CI.
- [Concat, lines 70-117](https://github.com/jub0t/Concat/blob/81012e14545df3854928043e831df9d190dc02ff/src/crates/concat-corpus/src/golden/bounds.rs#L70-L117) (AGPL-3.0): limits set between honest rounding and visible faults, with exceptions per kind of card.
- [node-webgpu `index.js`, lines 9-13](https://github.com/dawn-gpu/node-webgpu/blob/e52cce582e2bef9f18fbdd82846c727d7a5deb23/index.js#L9-L13): the files Windows needs beside `dawn.node`.

## Glow (GFX-23)

Blurred at several sizes in 16-bit floats, on a grid of 540 to 1079 lines, and added back as light. Drawing time
per frame at 1920x1080 with 8 blur samples and a reach of 130, by a script on the GTX 1080; without glow in brackets:

| Scene         | Card            | CPU             |
| ------------- | --------------- | --------------- |
| Still ring    | 0 ms, first 434 | 0 ms, first 341 |
| Swelling ring | 51 ms (0)       | 173 ms (0)      |
| Sliding ring  | 262 ms (113)    | 401 ms (115)    |
| Turning card  | 245 ms (89)     | 407 ms (142)    |

- Most of it is painting the glowing layer again, alone and as what hides its light, once per blur sample.

What a moving glow adds, split before GFX-25 (`ddc5d30`): ms per frame, two runs, same size, samples and card. The
script waits for the card after each part, so the parts add up to a little more than the glow really costs. The
ring slides 300 thousandths of the width in a second; the card turns 80 degrees, with two lines of text on it.

| Part                                  | Ring, card | Turning card, card | Ring, CPU | Turning card, CPU |
| ------------------------------------- | ---------- | ------------------ | --------- | ----------------- |
| Drawing the glowing layer, 8 times    | 63 to 81   | 17 to 30           | 58 to 62  | 69 to 80          |
| Blurring it, once                     | 2 to 4     | 3                  | 23 to 25  | 34 to 35          |
| What the layer itself covers, 8 times | 27 to 37   | 27 to 50           | 66 to 71  | 151 to 167        |
| What lies over it, 8 times            | 0 to 1     | 27 to 60           | 0         | 78 to 88          |
| Adding it up and finishing, once      | 2 to 3     | 3 to 4             | 61 to 62  | 66 to 70          |

After GFX-25 the card's parts were 42 to 62, 2, 21 to 34, 0 and 2 to 4 for the ring, and 2 to 5, 1 to 2, 3, 2 to 5
and 2 to 3 for the turning card (three runs):

- Tilted layers: the card copied and searched an empty full-size sheet for each layer before the one asked for, and
  after it. Now it doesn't, with the same bytes.
- The glowing layer is drawn at half the blur moments, never under 4, while it moves at most half the narrowest
  blur's radius between them (`glowMoments`). What covers the light keeps every moment, as its edges are hard.
- Under 4 moments the light was up to 3.4 levels of 255 off, as the canvas rounds where edges fall and few moments
  don't average that out. With 4 it is at most 2 off, but up to 5 for a reach under 32 working pixels, so those
  tight glows keep every moment.
- The ring at that speed uses 7 of 8 moments on average, so it gains little. The CPU gains little too: each full-size
  cover is still drawn 8 times. Finding the drawn area before adding up a cover made the CPU slower.
- At 3 times the speed where all 8 moments are used, a thin bar's light shows separate copies, as it did before.

- The widest reach (500) at 3840x2160 took about 570 MB more on the card (all programs together).
- Card against CPU: at most 1 level apart on flat layers, 0.003% of values over 3 levels on tilted ones.
- One level of noise per colour did not survive H.264: rings showed at near-black. Two levels of grey and of
  colour two pixels wide did.

## Built: dots that form a word or logo (FX-10)

- One draw call per swarm: a square per dot, with 16 spots a pixel deciding how much the dot covers. Core still works
  out every place, size and colour, so the card and the CPU put dots in the same places.
- Only while the swarm moves in the shutter, on an item that isn't masked or tilted. The fade into the real layer,
  frames without motion blur, and see-through dots, whose overlaps would build up, stay on the canvas.
- The canvas draws small circles up to a tenth too small and unevenly: 0.75% of pixels were over 8/255. As
  twelve-sided shapes of the same area they pass the 0.5% limit on the software card.
- A card lost while a swarm flies gives the CPU's bytes.

Results: FX-10 in [render.md](../benchmarks/render.md).

## Built: soft, streaked grains (FX-11)

- One draw call per layer: a rectangle per grain, along its travel, in which each pixel works out how long the grain
  covers it while the shutter is open. Core works out every grain once; the CPU paints from the same numbers.
- On any item without a mask, as the card has no clip shape; those are painted by the CPU and stamped through the mask.
- Card against CPU, on the software card: within the 0.5% limit for discs, leaves, forms, uneven and mirrored items,
  glow, focus blur, fades, masks and tilted items.
- Dots at rest in letters are drawn as in FX-10. At 320x180 their edges put 1.1% of pixels over 8/255, soft or not; at
  960x540 it is 0.05%.

Results: FX-11 in [render.md](../benchmarks/render.md).

## Not tested

- A real driver crash or reset; only a destroyed device was tried.
- Any other card, Windows 11, macOS, Linux, or GitHub's CI machines.
- Averaging 4K frames, or `skia-canvas` averaging in more than 8 bits.
