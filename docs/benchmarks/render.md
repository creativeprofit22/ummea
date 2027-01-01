# Render benchmark (RENDER-1)

Recorded 2026-12-13 with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/render.json`). Output pasted as printed.

## Setup

- Machine: Intel Core i7-8700 (6 cores / 12 threads), GeForce GTX 1080 driver 561, Windows 10 Pro 19045, repo on the E: spinning drive.
- Script: `bun scripts/render-bench.ts --quality draft|export [--blur] [--grade] [--captions] [--aspect 9:16] [--loudness]` (`--grade` adds a fixed colour grade, `--captions` swaps in word-timed karaoke cues, `--aspect` builds a 1920x1080 source and exports at that aspect, `--loudness` prints the output's integrated loudness and true peak; without `--blur` the script forces motion blur off, so the `export` row is export minus blur; `--blur` uses the style's blur, which is what a real export renders by default) builds its fixtures once in git-ignored `.gg/tmp/render-bench/` (outside the timing) and prints `BENCH renderMs=` from `render()`: asset probes, loudness pass 1 and the one-pass render.
- Timeline: 60 s, 1080x1920, 30 fps. One testsrc2 video, a speech-like voice track (220 Hz tone, 1.2 s on, 0.8 s off), pink-noise music at -6 dB ducked 9 dB under the voice, two graphics items (title box with text, a yellow bar) and one caption, piped in as raw RGBA up to frame 900.
- Draft: 540x960, libx264 ultrafast. Export: 1080x1920, encoder picked by the startup probe (warmed before timing): `h264_nvenc@7.1` on this PC.
- At the time, export was not reachable from the app; DELIVER-1 added the agent's `export_video` tool on this same `render(..., "export")` path.
- Both renders ran at below-normal priority with FFmpeg capped at 6 threads (cores / 2), one render at a time.

## Result

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export is 29–239% higher on renderMs than draft (sure).**

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 27 s | 🔴 **29–239% higher** |
| timeline-60s-1080x1920 | 27 s | 🔴 **114% higher** (draft 13 s) |

| Reading | draft | export |
|---|---|---|
| Wall time | 13 s | 28 s |
| CPU time | 49 s | 98 s |
| Peak memory | 307 MB | 971 MB |

Stopped after 10 of 10 runs.
16 runs re-done because the machine was busy.
```

Graphics were drawn 3 times per render (one per distinct set of visible items), not once per frame.

## MOTION-2 rerun (keyframes)

Same setup, after adding keyframe sampling to the graphics path. The fixture has no keyframes, so this checks the unkeyed path did not slow down: draft 12 s and export 26 s against 13 s and 27 s before, within run-to-run noise.

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export is 74–167% higher on renderMs than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ renderMs

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 26 s | 🔴 **74–167% higher** |
| timeline-60s-1080x1920 | 26 s | 🔴 **110% higher** (draft 12 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 13 s | 27 s |
| CPU time | 51 s | 99 s |
| Peak memory | 307 MB | 976 MB |

Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
```

## MOTION-3 rerun (keyframed video)

Setup change: the bench video item now carries punch-in keys (`punchInCommands`, a cut every 10 s, 6-frame eased ramp), so it renders through the per-frame `perspective` path. Against MOTION-2 (draft 12 s, export 26 s) this is the cost of keyed video at 1080x1920.

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export is 249–485% higher on renderMs than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ renderMs

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 95 s | 🔴 **249–485% higher** |
| timeline-60s-1080x1920 | 95 s | 🔴 **329% higher** (draft 22 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 22 s | 95 s |
| CPU time | 75 s | 347 s |
| Peak memory | 330 MB | 1,167 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

## RENDER-2 rerun (keyed video pays only while it moves)

Same punch-in fixture as MOTION-3. A keyed item is now split by what each frame needs, each part reading its own copy of the input and keeping only its frames: no-zoom frames draw like unkeyed video, held zooms are a plain resize placed on even pixels (within 1 px), and only the 10 moving ramp frames run `perspective` with per-frame corners.

- Rejected: one chain with gated `perspective` instances (held cubic resampling still ran on every held frame), and one input `split` into branches (FFmpeg queued the frames in every gap; peak memory grew with gap length).
- Cubic vs linear: held frames no longer resample, so the setting only touches the ramp frames. Linear was not faster in a local run, and moving frame 303 differs by 50.4 dB PSNR, so export keeps cubic. Held frame 450 from the resize path vs the old `perspective` path: 47.6 dB PSNR; stills look the same.

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export is 70–83% higher on renderMs than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ renderMs

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 25 s | 🔴 **70–83% higher** |
| timeline-60s-1080x1920 | 25 s | 🔴 **76% higher** (draft 14 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 14 s | 25 s |
| CPU time | 81 s | 121 s |
| Peak memory | 573 MB | 1,677 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

## MOTION-4 rerun (motion blur)

Fixture change: the yellow bar now slides in over its first 12 frames and out over its last 12 (keyframed `positionXPermille`), so blur has moves to smear; draft and export rows are not directly comparable with earlier sections. `draft` and `export` run with blur off; `blur` is export with the default preset blur (8 sub-frames, 180 degree shutter, centred). Only the 23 moving frames are sub-sampled (191 graphics draws vs 26).

```text
bench: comparing blur with draft, export, up to 10 runs, seed 1
**blur is 79–92% higher on renderMs than draft (sure). blur is 0.1–9.1% higher on renderMs than export (sure).**

🟢 = blur better · ⚪ = about even · 🔴 = blur worse · ❔ = not sure. "67% less" means blur needs 33 where the other needs 100.

## ⚡ renderMs

| Item | blur | vs draft | vs export |
|---|---|---|---|
| All items (tested) | 27 s | 🔴 **79–92% higher** | 🔴 **0.1–9.1% higher** |
| timeline-60s-1080x1920 | 27 s | 🔴 **87% higher** (draft 14 s) | ⚪ about even (export 25 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur |
|---|---|---|---|
| Wall time | 14 s | 26 s | 27 s |
| CPU time | 83 s | 123 s | 125 s |
| Peak memory | 619 MB | 1,863 MB | 2,144 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

## RENDER-DET rerun (same bytes on every machine)

Decision: renders are byte-identical across machines for the software encoder. The libx264 `-threads` is fixed at 6 (`ENCODER_THREADS`) instead of cores / 2; `-filter_complex_threads` still follows the machine, which does not change filter output. Output adds `-fflags +bitexact -map_metadata -1`, so the MP4 has no muxer version tag and no input metadata (libx264 still writes its version into the stream); bytes match only with the same pinned FFmpeg build. Hardware encoders (`h264_nvenc`, `h264_mf`) still differ by machine and driver. Check: two libx264 encodes with `-filter_complex_threads` 2 and 12 gave the same SHA-256.

This PC already ran libx264 at 6 threads, so no speed change was expected here; machines with more than 12 threads lose some draft speed. Same fixture as MOTION-4. The machine was busy (11 runs re-done), so the draft rise against MOTION-4 (14 s) is not a tested result.

```text
**No clear answer: blur is between 151% higher and 69% higher on renderMs than draft (not sure). blur and export score the same on renderMs: any difference is under 65% (sure).**

| Item | blur | vs draft | vs export |
|---|---|---|---|
| All items (tested) | 37 s | ❔ not sure (−151 to −69%) | ⚪ about even |
| timeline-60s-1080x1920 | 37 s | 🔴 **116% higher** (draft 17 s) | ⚪ about even (export 29 s) |

| Reading | draft | export | blur |
|---|---|---|---|
| Wall time | 17 s | 29 s | 37 s |
| CPU time | 86 s | 129 s | 140 s |
| Peak memory | 620 MB | 1,864 MB | 2,023 MB |

vs draft: Stopped after 9 of 10 runs.
vs export: Stopped after 10 of 10 runs.
11 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```

## LOOK-1 rerun (bundled fonts)

Export now registers the seven OFL families from `apps/desktop/assets/fonts/manifest.json` after checking each SHA-256, and draws text in Inter instead of Liberation Sans. Same fixture as above (its title and caption use the new font). The one-time font check and registration logged `render fonts loaded: 7 families, 12 files in 99 ms` on a draft run. Output as printed:

```text
bench: comparing blur with draft, export, up to 10 runs, seed 1
**blur is 84–102% higher on renderMs than draft (sure). blur is 2.3–11% higher on renderMs than export (sure).**

🟢 = blur better · ⚪ = about even · 🔴 = blur worse · ❔ = not sure. "67% less" means blur needs 33 where the other needs 100.

## ⚡ renderMs

| Item | blur | vs draft | vs export |
|---|---|---|---|
| All items (tested) | 31 s | 🔴 **84–102% higher** | 🔴 **2.3–11% higher** |
| timeline-60s-1080x1920 | 31 s | 🔴 **95% higher** (draft 16 s) | ⚪ about even (export 29 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur |
|---|---|---|---|
| Wall time | 16 s | 30 s | 32 s |
| CPU time | 89 s | 136 s | 140 s |
| Peak memory | 621 MB | 1,856 MB | 2,052 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

## LOOK-4 rerun (grade)

New `graded` candidate: the export with a fixed grade (exposure 0.3, contrast 0.15, saturation 0.1, temperature 0.2), applied as one 33³ `lut3d` (tetrahedral) per video chain; graphics and captions stay ungraded. The LUT is written once into the bench's own cache folder and reused. Same fixture and machine as above. Output as printed:

```text
bench: comparing graded with draft, export, blur, up to 10 runs, seed 1
**graded is 134–189% higher on renderMs than draft (sure). graded is 21–95% higher on renderMs than export (sure). graded is 26–57% higher on renderMs than blur (sure).**

🟢 = graded better · ⚪ = about even · 🔴 = graded worse · ❔ = not sure. "67% less" means graded needs 33 where the other needs 100.

## ⚡ renderMs

| Item | graded | vs draft | vs export | vs blur |
|---|---|---|---|---|
| All items (tested) | 56 s | 🔴 **134–189% higher** | 🔴 **21–95% higher** | 🔴 **26–57% higher** |
| timeline-60s-1080x1920 | 56 s | 🔴 **175% higher** (draft 20 s) | ⚪ about even (export 37 s) | ⚪ about even (blur 39 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded |
|---|---|---|---|---|
| Wall time | 20 s | 38 s | 40 s | 56 s |
| CPU time | 94 s | 146 s | 148 s | 237 s |
| Peak memory | 621 MB | 1,859 MB | 2,078 MB | 1,886 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
vs blur: Stopped after 10 of 10 runs.
18 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```

## Loudness

Target -16 LUFS, true peak -1 dBTP (the style preset's `mix`). Measured on the outputs with `bun scripts/render-bench.ts --quality <q> --loudness` (loudnorm in measure mode):

```text
loudness draft I=-16.09 LUFS TP=-7.25 dBTP (libx264)
loudness export I=-16.06 LUFS TP=-7.21 dBTP (h264_nvenc)
```

## TRANS-1 rerun

The bench video is now two items cut at frame 900, with a 15-frame `dissolve` between them (handles come from the 60 s source); the punch-in keys stay. Both items are now one transition chain: each is drawn on a full transparent canvas, converted to `gbrap` and joined with `xfade`, over the whole 60 s. The machine was busy for much of the run, so the tested row has no clear answer. The medians (export 65 s, up from 37 s) suggest the chain's full-canvas path costs a lot at 1080x1920. Output as printed:

```text
bench: comparing graded with draft, export, blur, up to 10 runs, seed 1
**No clear answer: graded is between 436% higher and 117% higher on renderMs than draft (not sure). No clear answer: graded is between 103% higher and 8.4% lower on renderMs than export (not sure). No clear answer: graded is between 103% higher and 14% lower on renderMs than blur (not sure).**

🟢 = graded better · ⚪ = about even · 🔴 = graded worse · ❔ = not sure. "67% less" means graded needs 33 where the other needs 100.

## ⚡ renderMs

| Item | graded | vs draft | vs export | vs blur |
|---|---|---|---|---|
| All items (tested) | 96 s | ❔ not sure (−436 to −117%) | ❔ not sure (−103 to 8.4%) | ❔ not sure (−103 to 14%) |
| timeline-60s-1080x1920 | 96 s | 🔴 **289% higher** (draft 25 s) | 🔴 **48% higher** (export 65 s) | ⚪ about even (blur 69 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded |
|---|---|---|---|---|
| Wall time | 25 s | 66 s | 69 s | 97 s |
| CPU time | 114 s | 239 s | 244 s | 343 s |
| Peak memory | 783 MB | 2,930 MB | 3,069 MB | 2,964 MB |

vs draft: Stopped after 8 of 10 runs.
vs export: Stopped after 9 of 10 runs.
vs blur: Stopped after 9 of 10 runs.
23 runs re-done because the machine was busy. 2 runs skipped because the machine stayed busy.
```

## CAPTION-2 rerun

New `captioned` candidate: the export bench with the plain caption swapped for word-timed karaoke cues (`--captions`: 8 cues over frames 600–900 from `captionCommands`, two lifted keywords), drawn in the default `captionLook` (bold outlined Inter, accent highlight, eased word entrances). Graphics frames are cached by caption word state, so only frames where the highlight or an ease changes are redrawn. Output as printed:

```text
bench: comparing captioned with draft, export, blur, graded, up to 10 runs, seed 1
**captioned is 110–148% higher on renderMs than draft (sure). captioned and export score the same on renderMs: any difference is under 7% (sure). captioned and blur score the same on renderMs: any difference is under 7% (sure). captioned is 22–29% lower on renderMs than graded (sure).**

🟢 = captioned better · ⚪ = about even · 🔴 = captioned worse · ❔ = not sure. "67% less" means captioned needs 33 where the other needs 100.

## ⚡ renderMs

| Item | captioned | vs draft | vs export | vs blur | vs graded |
|---|---|---|---|---|---|
| All items (tested) | 47 s | 🔴 **110–148% higher** | ⚪ about even | ⚪ about even | 🟢 **22–29% lower** (1.3–1.4x faster) |
| timeline-60s-1080x1920 | 47 s | 🔴 **130% higher** (draft 21 s) | ⚪ about even (export 46 s) | ⚪ about even (blur 48 s) | 🟢 **25% lower** (1.3x faster) (graded 63 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded | captioned |
|---|---|---|---|---|---|
| Wall time | 21 s | 46 s | 49 s | 64 s | 48 s |
| CPU time | 103 s | 200 s | 207 s | 291 s | 207 s |
| Peak memory | 777 MB | 2,941 MB | 3,031 MB | 2,959 MB | 3,154 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
vs blur: Stopped after 10 of 10 runs.
vs graded: Stopped after 10 of 10 runs.
8 runs re-done because the machine was busy.
```

## AUDIO-1 rerun (calibrated ducking, loudness fallback)

Each render now runs 1–3 measure passes: every pass also taps the ducked music and steps the sidechain key gain until the dip is within 1 dB of the asked depth. On this fixture that takes 2 passes (single draft run log: `ffmpeg loudness measure done in 2772 ms`, `ffmpeg loudness measure 2 done in 2358 ms`, `ducking … dip 8.2 dB (asked 9) key gain +9.1 dB, 2 passes`), so ducked renders pay about one extra audio-only pass. The rows below are slower than CAPTION-2 (draft 27 s against 21 s). That is more than the 10% the plan allowed, reported here rather than hidden; part of it may be machine load (13 runs re-done as busy). Output as printed:

```text
bench: comparing captioned with draft, export, blur, graded, up to 10 runs, seed 1
**captioned is 51–171% higher on renderMs than draft (sure). No clear answer: captioned is between 26% higher and 28% lower on renderMs than export (not sure). No clear answer: captioned is between 26% higher and 35% lower on renderMs than blur (not sure). captioned is 7.1–34% lower on renderMs than graded (sure).**

🟢 = captioned better · ⚪ = about even · 🔴 = captioned worse · ❔ = not sure. "67% less" means captioned needs 33 where the other needs 100.

## ⚡ renderMs

| Item | captioned | vs draft | vs export | vs blur | vs graded |
|---|---|---|---|---|---|
| All items (tested) | 56 s | 🔴 **51–171% higher** | ❔ not sure (−26 to 28%) | ❔ not sure (−26 to 35%) | 🟢 **7.1–34% lower** (1.1–1.5x faster) |
| timeline-60s-1080x1920 | 56 s | 🔴 **110% higher** (draft 27 s) | ⚪ about even (export 59 s) | ⚪ about even (blur 56 s) | 🟢 **18% lower** (1.2x faster) (graded 69 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded | captioned |
|---|---|---|---|---|---|
| Wall time | 27 s | 59 s | 57 s | 69 s | 57 s |
| CPU time | 110 s | 220 s | 218 s | 296 s | 221 s |
| Peak memory | 783 MB | 2,932 MB | 3,074 MB | 2,961 MB | 3,212 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
vs blur: Stopped after 10 of 10 runs.
vs graded: Stopped after 10 of 10 runs.
13 runs re-done because the machine was busy.
```

## BENCH-3: peak memory (tested)

[`render-memory.json`](../../.gg/bench/render-memory.json) runs the `draft` and `export` candidates of `render.json` (same item, `busyCheck: "before"`) with `metric: "peakMemoryBytes"`, so a change that raises peak memory gets a verdict. Baseline only, no target. Recorded 2026-12-15 on the same machine and fixture as AUDIO-1.

- Method: peak memory is the Windows whole-process-tree reading (bun plus FFmpeg, one job object, 50 ms polls); on Linux only the direct child is read.

Output as printed:

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 270–282% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,936 MB | 🔴 **270–282% more memory** |
| timeline-60s-1080x1920 | 2,936 MB | 🔴 **276% more** (draft 782 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 26 s | 61 s |
| CPU time | 110 s | 225 s |
| renderMs | 26 s | 60 s |

Stopped after 10 of 10 runs.
11 runs re-done because the machine was busy.
```

## DELIVER-1: export at 9:16 from a 16:9 timeline

[`export.json`](../../.gg/bench/export.json) compares the plain `export` candidate (the 60 s 1080x1920 fixture above, rendered at its own size) with `export-9x16`: the same timeline built on a 1920x1080 source and sequence (`render-bench.ts --aspect 9:16`), exported at the 9:16 preset with a centred focus crop. Recorded 2026-12-16 on the same machine. Output as printed:

```text
**export-9x16 and export score the same on renderMs: any difference is under 24% (sure).**

🟢 = export-9x16 better · ⚪ = about even · 🔴 = export-9x16 worse · ❔ = not sure. "67% less" means export-9x16 needs 33 where the other needs 100.

## ⚡ renderMs

| Item | export-9x16 | vs export |
|---|---|---|
| All items (tested) | 58 s | ⚪ about even |
| timeline-60s-16x9-to-9x16 | 58 s | ⚪ about even (export 57 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | export | export-9x16 |
|---|---|---|
| Wall time | 57 s | 58 s |
| CPU time | 221 s | 230 s |
| Peak memory | 2,918 MB | 2,955 MB |

Stopped after 10 of 10 runs.
7 runs re-done because the machine was busy.
```

## LOOK-7: measuring a reference video

[`reference.json`](../../.gg/bench/reference.json) times `measureReference` uncached on a 60 s 1920x1080 30 fps libx264 clip with ten uneven shots (`scripts/reference-bench.ts`, built once into `.gg/tmp/reference-bench/`): one FFmpeg decode that logs scene cuts and writes 64x64 frames at 4 fps, then Lab k-means, grade hints and motion energy in TypeScript. `ffmpeg-pass` is the same FFmpeg pass alone, so the gap is the TypeScript maths. Recorded 2026-12-17. Output as printed:

```text
**No clear answer: reference is between 54% higher and 24% lower on referenceMs than ffmpeg-pass (not sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 3.45 s | ❔ not sure (−54 to 24%) |
| reference-60s-1920x1080 | 3.45 s | ⚪ about even (ffmpeg-pass 3.03 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 3.15 s | 3.62 s |
| CPU time | 23 s | 24 s |
| Peak memory | 190 MB | 190 MB |

Stopped after 9 of 10 runs.
41 runs re-done because the machine was busy. 2 runs skipped because the machine stayed busy.
```

## MEDIA-3: GPU decoding for the reference pass

[`reference-decode.json`](../../.gg/bench/reference-decode.json) times the LOOK-7 `measureReference` on the same fixture with two decode paths (`scripts/reference-bench.ts --decode cpu|cuda`). `cuda` adds `-hwaccel cuda -hwaccel_output_format cuda` and shrinks on the GPU (`scale_cuda=320:-2,hwdownload,format=nv12`) before the same split; the TypeScript maths is unchanged. i7-8700, GTX 1080, pinned FFmpeg 8.1.2. Recorded 2026-12-17. Output as printed:

```text
**cuda is 5.6–19% lower on referenceMs than cpu (sure).**

🟢 = cuda better · ⚪ = about even · 🔴 = cuda worse · ❔ = not sure. "67% less" means cuda needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | cuda | vs cpu |
|---|---|---|
| All items (tested) | 2.66 s | 🟢 **5.6–19% lower** (1.1–1.2x faster) |
| reference-60s-1920x1080 | 2.66 s | ⚪ about even (cpu 3.02 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | cpu | cuda |
|---|---|---|
| Wall time | 3.16 s | 2.78 s |
| CPU time | 23 s | 1.9 s |
| Peak memory | 198 MB | 241 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

Same outputs compared once (`bun scripts/reference-bench.ts --compare`: cuts paired within 1/30 s, each CPU swatch's nearest cuda swatch under ΔE76 5, same energy level), as printed:

```text
cpu: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cpu: swatches #8e2fe8 0.242, #6ecab6 0.218, #7cb409 0.195, #413d4a 0.147, #e51305 0.1, #1fec04 0.098
cpu: energy calm (meanDiff 1.5)
cuda: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cuda: swatches #8d2fe7 0.244, #1c8585 0.22, #1eba08 0.195, #b8a389 0.16, #e30d02 0.097, #edee02 0.084
cuda: energy calm (meanDiff 1.53)
compare: MISMATCH (swatch #6ecab6 nearest ΔE76 30.11; swatch #7cb409 nearest ΔE76 28.27; swatch #413d4a nearest ΔE76 35.85; swatch #1fec04 nearest ΔE76 26.31)
```

Cuts and energy match; four of six swatches do not. Diagnosed 2026-12-17 (pinned FFmpeg 8.1.2, 60 s fixture): GPU decode without the shrink (`-hwaccel cuda -hwaccel_output_format cuda`, then `hwdownload,format=nv12`) gives byte-identical 64x64 frames and `--compare` says match. A CPU `scale=320:-2` before the split gives the same kind of swatch misses (ΔE76 23–30) though it moves pixels by only about 1/255 on average, so the swatch clustering (`kmeansLab` in `apps/desktop/src/bun/reference.ts`) is unstable, not the GPU.

**Decision: no-go for now.** cuda is faster (tested row) and uses far less CPU time, but the 320-wide shrink plus unstable swatch clustering changes the swatches, so measurements would change. Follow-up in LOOK-R2, LOOK-9 and MEDIA-5.

## LOOK-9: stable reference swatches

`kmeansLab` now seeds from Wu boxes and runs weighted k-means in Lab over unique colours (docs/research/look.md "Stable swatches"). [`reference.json`](../../.gg/bench/reference.json) rerun on the LOOK-7 fixture. Recorded 2026-12-17. Output as printed:

```text
**reference and ffmpeg-pass score the same on referenceMs: any difference is under 16% (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.99 s | ⚪ about even |
| reference-60s-1920x1080 | 2.99 s | ⚪ about even (ffmpeg-pass 2.93 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 3.05 s | 3.12 s |
| CPU time | 22 s | 22 s |
| Peak memory | 190 MB | 190 MB |

Stopped after 10 of 10 runs.
15 runs re-done because the machine was busy.
```

Time change: LOOK-7 was "not sure" against `ffmpeg-pass`; now the full measurement is about even with the FFmpeg pass alone (tested row), so the swatch maths adds no measurable time.

`bun scripts/reference-bench.ts --compare` (GTX 1080), as printed:

```text
cpu: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cpu: swatches #589487 0.354, #1cbc08 0.192, #cd4bde 0.174, #e01205 0.104, #e9ea03 0.089, #1504ef 0.087
cpu: energy calm (meanDiff 1.5)
cuda: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cuda: swatches #589487 0.354, #1eba08 0.194, #cb4bdd 0.173, #e01205 0.104, #e9ea03 0.088, #1405f0 0.087
cuda: energy calm (meanDiff 1.53)
compare: match
```

## MEDIA-5: GPU decode chains after stable swatches

[`reference-decode.json`](../../.gg/bench/reference-decode.json) now has three decode paths (`scripts/reference-bench.ts --decode cpu|cuda|cuda-full`). `cuda` is MEDIA-3's chain (`scale_cuda=320:-2,hwdownload,format=nv12`); `cuda-full` decodes on the GPU and downloads full frames (`hwdownload,format=nv12`). i7-8700, GTX 1080, pinned FFmpeg 8.1.2. Recorded 2026-12-17. Output as printed:

```text
**cuda-full is 18–39% higher on referenceMs than cpu (sure). cuda-full is 33–52% higher on referenceMs than cuda (sure).**

🟢 = cuda-full better · ⚪ = about even · 🔴 = cuda-full worse · ❔ = not sure. "67% less" means cuda-full needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | cuda-full | vs cpu | vs cuda |
|---|---|---|---|
| All items (tested) | 3.77 s | 🔴 **18–39% higher** | 🔴 **33–52% higher** |
| reference-60s-1920x1080 | 3.77 s | 🔴 **28% higher** (cpu 2.94 s) | 🔴 **42% higher** (cuda 2.65 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | cpu | cuda | cuda-full |
|---|---|---|---|
| Wall time | 3.07 s | 2.79 s | 3.9 s |
| CPU time | 23 s | 1.86 s | 10 s |
| Peak memory | 191 MB | 233 MB | 257 MB |

vs cpu: Stopped after 10 of 10 runs.
vs cuda: Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
```

The bench tests only the last candidate against the others, so `cuda` against `cpu` was run once more from a scratch copy of the config with just those two candidates, as printed:

```text
**cuda is 4.5–17% lower on referenceMs than cpu (sure).**

🟢 = cuda better · ⚪ = about even · 🔴 = cuda worse · ❔ = not sure. "67% less" means cuda needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | cuda | vs cpu |
|---|---|---|
| All items (tested) | 2.65 s | 🟢 **4.5–17% lower** |
| reference-60s-1920x1080 | 2.65 s | ⚪ about even (cpu 2.98 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | cpu | cuda |
|---|---|---|
| Wall time | 3.1 s | 2.78 s |
| CPU time | 23 s | 1.8 s |
| Peak memory | 190 MB | 233 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

`bun scripts/reference-bench.ts --compare`, as printed:

```text
cpu: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cpu: swatches #589487 0.354, #1cbc08 0.192, #cd4bde 0.174, #e01205 0.104, #e9ea03 0.089, #1504ef 0.087
cpu: energy calm (meanDiff 1.5)
cuda: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cuda: swatches #589487 0.354, #1eba08 0.194, #cb4bdd 0.173, #e01205 0.104, #e9ea03 0.088, #1405f0 0.087
cuda: energy calm (meanDiff 1.53)
cuda-full: 9 cuts [7, 10, 21, 23, 28, 29.5, 39, 43, 55]
cuda-full: swatches #589487 0.354, #1cbc08 0.192, #cd4bde 0.174, #e01205 0.104, #e9ea03 0.089, #1504ef 0.087
cuda-full: energy calm (meanDiff 1.5)
compare cuda: match
compare cuda-full: match
```

**Decision: go with `cuda` (GPU shrink to 320, then download) for MEDIA-4.** It is 4.5–17% lower than cpu on the tested row, uses 1.8 s of CPU time against 23 s, and compare says match. `cuda-full` is no-go: 18–39% higher than cpu on the tested row, as copying full frames off the GPU eats the win.

## MEDIA-4: reference videos decode on the GPU, CPU fallback

The app now decodes references with MEDIA-5's `cuda` chain on Windows and retries once on the CPU if it fails or stalls (`measureReference`). [`reference.json`](../../.gg/bench/reference.json) rerun with both candidates on the shipped path (`--decode auto`, cuda here): the FFmpeg pass alone against the full measurement. i7-8700, GTX 1080, pinned FFmpeg 8.1.2. Recorded 2026-12-17. Output as printed:

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 3.3–5.1% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.63 s | 🔴 **3.3–5.1% higher** |
| reference-60s-1920x1080 | 2.63 s | 🔴 **4% higher** (ffmpeg-pass 2.53 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.65 s | 2.75 s |
| CPU time | 1.53 s | 1.7 s |
| Peak memory | 233 MB | 233 MB |

Stopped after 10 of 10 runs.
```

`bun scripts/reference-bench.ts --compare` after the move into `referenceArgs`: identical to the MEDIA-5 output above, ending `compare cuda: match` and `compare cuda-full: match`.

## FX-1: Lottie layers

New `lottie` candidate: the export bench plus `--lottie`, the 1 s test Lottie (`apps/desktop/src/bun/fixtures/lottie-square.json`) looping in a full-width 1080x1080 box over all 60 s. Each Lottie draw goes through Skottie into a scratch canvas, then `drawImage`, because Skottie ignores the context's opacity, transform and clip. The 30-frame loop repeats, so the frame cache serves most frames (a single run logged 173 graphics draws); a long non-looping Lottie would redraw every frame and cost more. i7-8700, GTX 1080. Recorded 2026-12-18. Output as printed:

```text
bench: comparing lottie with draft, export, blur, graded, captioned, up to 10 runs, seed 1
**lottie is 129–157% higher on renderMs than draft (sure). lottie is 13–22% higher on renderMs than export (sure). lottie is 8.2–18% higher on renderMs than blur (sure). lottie is 8.9–14% lower on renderMs than graded (sure). lottie is 13–18% higher on renderMs than captioned (sure).**

🟢 = lottie better · ⚪ = about even · 🔴 = lottie worse · ❔ = not sure. "67% less" means lottie needs 33 where the other needs 100.

## ⚡ renderMs

| Item | lottie | vs draft | vs export | vs blur | vs graded | vs captioned |
|---|---|---|---|---|---|---|
| All items (tested) | 53 s | 🔴 **129–157% higher** | 🔴 **13–22% higher** | 🔴 **8.2–18% higher** | 🟢 **8.9–14% lower** (1.1–1.2x faster) | 🔴 **13–18% higher** |
| timeline-60s-1080x1920 | 53 s | 🔴 **147% higher** (draft 22 s) | ⚪ about even (export 46 s) | ⚪ about even (blur 47 s) | ⚪ about even (graded 60 s) | ⚪ about even (captioned 46 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded | captioned | lottie |
|---|---|---|---|---|---|---|
| Wall time | 22 s | 46 s | 48 s | 61 s | 47 s | 54 s |
| CPU time | 106 s | 201 s | 205 s | 283 s | 203 s | 243 s |
| Peak memory | 781 MB | 2,910 MB | 3,056 MB | 2,970 MB | 3,208 MB | 3,381 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
vs blur: Stopped after 10 of 10 runs.
vs graded: Stopped after 10 of 10 runs.
vs captioned: Stopped after 10 of 10 runs.
6 runs re-done because the machine was busy.
```

## RENDER-3: many keyframed graphics items

Recorded 2026-12-18 with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/render-graphics.json`). Output pasted as printed.

- Script: `bun scripts/render-graphics-bench.ts [--reference]`: a 60 s 1920x1080 export over a testsrc2 backdrop with 70 graphics items in 20 three-second scenes: a still plate with a shadow, a title that slides and fades in then holds, a line that draws on, and on every other scene a dot orbiting the frame centre for the whole scene. Motion blur on (the style default: 8 samples, centred 180 degree shutter). `--reference` draws graphics on the plain path (every shown item redrawn, full-frame reads). The bench tool needs at least 10 runs.

### Baseline

Before the change both candidates ran the same code (the plain path), so this is the baseline:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast and reference score the same on renderMs: any difference is under 8.5% (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 132 s | ⚪ about even |
| graphics-70-items-60s-1920x1080 | 132 s | ⚪ about even (reference 132 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 132 s | 133 s |
| CPU time | 247 s | 249 s |
| Peak memory | 2,069 MB | 2,132 MB |

Stopped after 10 of 10 runs.
```

### Measured cause

The render now logs one `render graphics:` line. One baseline run of the bench script printed:

```text
render graphics: 9570 draws, 35850 item draws, draw 7748 ms, read 36239 ms, blend 71675 ms
render export done in 138533 ms, 1920x1080, encoder h264_nvenc, 9570 graphics draws
```

- 9570 full-frame draws over 1800 frames: nearly every frame has something moving (the orbiting dots), so motion blur sub-samples it, 8 draws per frame (fewer when samples share keys).
- Each of those draws redraws every shown item (35850 item draws) and reads the whole 8 MB frame back with `getImageData`.
- Drawing is the small part (7.7 s). Reading frames back (36 s) and the JavaScript averaging of 8 full frames of 2 M pixels (72 s) are most of the graphics cost, though the dots cover a small part of the frame.

### Fix

- Blurred frames: the moving items alone are drawn at every sub-sample onto a scratch canvas at full opacity, and the box of pixels they touch (plus 2 px) is the only region read back and averaged; elsewhere every sample is identical, so the first sample's pixels are exact. Samples still draw in full: clipping them to the region changed pixels inside it in Skia (shadow blur is computed from the clipped input), so the old-vs-new test failed with a clip.
- Still items at the bottom of the stack are drawn once into a snapshot and only their drawn box copied in, but only when the copy measured faster than drawing them. On this bench the plates are cheap and a full-frame copy cost more than redrawing them (54 s without the snapshot vs 60–64 s with it on every draw), so the measurement keeps them redrawn here. Still items above a moving one are always redrawn: compositing them from a raster rounds differently.
- `apps/desktop/src/bun/render-graphics.test.ts` (64x36) and `apps/desktop/src/bun/render-graphics-large.test.ts` (480x270), with fixtures and the check shared from `apps/desktop/src/bun/render-graphics-fuzz.ts`, check the frames are byte-equal to the plain path on seeded fixtures (keyframed position, rotation, scale, opacity, draw-on and mask scale; shadows, masks, text, word-timed captions, Lottie; no blur, centred and frame-start blur; 64x36 and 480x270; snapshot measured and forced). Outside the suite, 156 more seeds passed the same check.

One run after the fix printed `render graphics: 8590 draws, 29626 item draws, draw 6759 ms, read 21237 ms, blend 11407 ms` (before: read 36239 ms, blend 71675 ms).

### After: `.gg/bench/render-graphics.json`

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 64–65% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 53 s | 🟢 **64–65% lower** (2.7–2.8x faster) |
| graphics-70-items-60s-1920x1080 | 53 s | 🟢 **64% lower** (2.8x faster) (reference 147 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 148 s | 53 s |
| CPU time | 252 s | 155 s |
| Peak memory | 1,973 MB | 1,826 MB |

Stopped after 10 of 10 runs.
```

### After: `.gg/bench/render-memory.json`

Export peak memory is in line with the last recorded run (2,936 MB above); the two extra scratch canvases are about 16 MB at 1080p.

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 264–275% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,913 MB | 🔴 **264–275% more memory** |
| timeline-60s-1080x1920 | 2,913 MB | 🔴 **270% more** (draft 787 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 23 s | 48 s |
| CPU time | 108 s | 199 s |
| renderMs | 23 s | 47 s |

Stopped after 10 of 10 runs.
```

## LOOK-11: gradual scene changes

`measureReference` now runs a TypeScript pass over the 64x64 sampled frames to find wipes, slides and dissolves (`findGradual`), merged with the FFmpeg cuts. [`reference.json`](../../.gg/bench/reference.json) on the LOOK-7 fixture, before and after. Recorded 2026-12-18.

### Before

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 2.2–4.1% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.61 s | 🔴 **2.2–4.1% higher** |
| reference-60s-1920x1080 | 2.61 s | 🔴 **3.3% higher** (ffmpeg-pass 2.53 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.66 s | 2.73 s |
| CPU time | 1.35 s | 1.65 s |
| Peak memory | 234 MB | 233 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

### After

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 3.2–5.7% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.63 s | 🔴 **3.2–5.7% higher** |
| reference-60s-1920x1080 | 2.63 s | 🔴 **4.6% higher** (ffmpeg-pass 2.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.64 s | 2.76 s |
| CPU time | 1.23 s | 1.52 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

The full measurement stays a few percent above the FFmpeg pass alone (tested rows: 2.2–4.1% before, 3.2–5.7% after), so the gradual pass adds little time on a 60 s clip.

## Measure tool: gradual cuts in the video pass

The `measure` tool's video pass (`analyseVideo`) now decodes once into two outputs, scdet cuts plus the reference pass's 64x64 frames, and runs `findGradual` so wipes and dissolves count as shot edges, as they do for a reference. [`video-pass.json`](../../.gg/bench/video-pass.json) times it on the LOOK-7 60 s 1920x1080 clip (`scripts/reference-bench.ts --video`) against the same pass without a duration, which is scdet alone, the pass before this change (`--video-scdet`). Recorded 2026-12-18. Output as printed:

```text
**scdet-gradual and scdet-only score the same on referenceMs: any difference is under 28% (sure).**

🟢 = scdet-gradual better · ⚪ = about even · 🔴 = scdet-gradual worse · ❔ = not sure. "67% less" means scdet-gradual needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | scdet-gradual | vs scdet-only |
|---|---|---|
| All items (tested) | 2.67 s | ⚪ about even |
| reference-60s-1920x1080 | 2.67 s | ⚪ about even (scdet-only 2.56 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | scdet-only | scdet-gradual |
|---|---|---|
| Wall time | 2.69 s | 2.79 s |
| CPU time | 21 s | 22 s |
| Peak memory | 185 MB | 191 MB |

Stopped after 10 of 10 runs.
10 runs re-done because the machine was busy.
```

The reference pass only moved its frame filter into the shared `framesFilter` (same string). `reference.json` after the change, as printed:

```text
**reference is 3.7–5.7% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.63 s | 🔴 **3.7–5.7% higher** |
| reference-60s-1920x1080 | 2.63 s | 🔴 **4.7% higher** (ffmpeg-pass 2.51 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.63 s | 2.76 s |
| CPU time | 1.72 s | 1.74 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
```

## LOOK-12: extra accent swatches

`measureReference` now runs `accentSwatches` after k-means: vivid sampled pixels far from every swatch, seeded at the densest of the 64 fullest 5-bit RGB cells, then 3 mean-shift rounds, up to twice. [`reference.json`](../../.gg/bench/reference.json) on the LOOK-7 fixture (testsrc2, smptebars and mandelbrot, so most pixels are vivid: a worst case for this step). Recorded 2026-12-18, after squared distances replaced `Math.hypot` (a first run with `Math.hypot` read 6.7–11% higher).

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 5.6–7.8% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.64 s | 🔴 **5.6–7.8% higher** |
| reference-60s-1920x1080 | 2.64 s | 🔴 **6.3% higher** (ffmpeg-pass 2.48 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.61 s | 2.77 s |
| CPU time | 1.3 s | 1.64 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
```

The tested gap to the FFmpeg pass went from 3.2–5.7% (LOOK-11 after) to 5.6–7.8%, so the accent step costs a few percent on a 60 s clip full of vivid colour.

## LOOK-14: animation beats

`measureReference` now runs `findBeats` over the same 64x64 frames: grey means on a 16x16 block grid, then one pass over the frame steps. [`reference.json`](../../.gg/bench/reference.json) on the LOOK-7 fixture, recorded 2026-12-18.

Before (LOOK-12 code):

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 4.2–9.6% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.69 s | 🔴 **4.2–9.6% higher** |
| reference-60s-1920x1080 | 2.69 s | 🔴 **6.2% higher** (ffmpeg-pass 2.53 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.66 s | 2.81 s |
| CPU time | 1.61 s | 1.88 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

After:

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 5.2–11% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.71 s | 🔴 **5.2–11% higher** |
| reference-60s-1920x1080 | 2.71 s | 🔴 **7.5% higher** (ffmpeg-pass 2.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.65 s | 2.84 s |
| CPU time | 1.45 s | 1.78 s |
| Peak memory | 234 MB | 235 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

The tested gap to the FFmpeg pass went from 4.2–9.6% to 5.2–11%; the ranges overlap, so the beat pass costs little next to the decode.

## LOOK-14: cuda beats match cpu

The cuda chain made different beats from cpu on the LOOK-14 template (18 against 19, 7 moved, added or lost; docs/research/reference-replication.md). Now the cut branch still shrinks to 320 wide on the GPU, but the measure branch downloads full frames after `fps` (4 fps here), so its 64x64 frames match cpu byte for byte. `bun scripts/reference-bench.ts --compare` now also pairs beats (same count, each within one sample step) and ends `compare cuda: match` and `compare cuda-full: match` (11 beats each). `reference-decode.json` with cpu and cuda only (scratch copy), i7-8700, GTX 1080, pinned FFmpeg 8.1.2. Recorded 2026-12-18. Output as printed:

```text
bench: comparing cuda with cpu, up to 10 runs, seed 1
**cuda and cpu score the same on referenceMs: any difference is under 15% (sure).**

| Item | cuda | vs cpu |
|---|---|---|
| All items (tested) | 2.71 s | ⚪ about even |
| reference-60s-1920x1080 | 2.71 s | ⚪ about even (cpu 2.68 s) |

| Reading | cpu | cuda |
|---|---|---|
| Wall time | 2.82 s | 2.83 s |
| CPU time | 22 s | 2.57 s |
| Peak memory | 191 MB | 241 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

cuda loses its 4.5–17% wall-time lead (MEDIA-5) but keeps the CPU-time win (2.57 s against 22 s).

**Decision (2026-12-18): keep the fast `shrink` path as the default** until real replication runs show whether its beats are worse or better; the exact path stays one switch away (`CUDA_FRAMES` in `apps/desktop/src/bun/reference.ts`, `"shrink"` or `"exact"`; the cuda cache name carries the mode). The bench names them `--decode cuda-shrink` and `--decode cuda-exact`. `--compare` on the bench fixture, as printed: `cuda-shrink: 10 beats` against cpu's 11, `compare cuda-shrink: MISMATCH (beat count 11 vs 10)`, `compare cuda-exact: match`, `compare cuda-full: match`.

## LOOK-15: energy, beats and accents on short shots

`motionEnergy` now averages per shot and only drops frame pairs a cut falls inside; `findBeats` scales its hold and cut gap to short shots and adds a burst rule for already-busy shots; accent near ties break on distance from the main swatches. Same single pass over the 64x64 frames. [`reference.json`](../../.gg/bench/reference.json) on the LOOK-7 fixture, recorded 2026-12-18.

Before (LOOK-14 code):

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 6.3–7.9% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.7 s | 🔴 **6.3–7.9% higher** |
| reference-60s-1920x1080 | 2.7 s | 🔴 **6.9% higher** (ffmpeg-pass 2.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.64 s | 2.81 s |
| CPU time | 1.11 s | 1.66 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

After:

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 6.5–8.1% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.67 s | 🔴 **6.5–8.1% higher** |
| reference-60s-1920x1080 | 2.67 s | 🔴 **7.1% higher** (ffmpeg-pass 2.49 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.61 s | 2.79 s |
| CPU time | 1.23 s | 1.7 s |
| Peak memory | 234 MB | 234 MB |

Stopped after 10 of 10 runs.
```

The tested gap to the FFmpeg pass is 6.3–7.9% before and 6.5–8.1% after; the ranges overlap, so the change costs nothing measurable.

## RENDER-5: draft of one frame range

`render_draft` takes `range: { inFrame, outFrame }`. The plan keeps every item whole (keys, draw-on
and transitions match the full draft), skips video, images and graphics that don't touch the range,
draws graphics only from `inFrame`, and trims the output; audio is still mixed and measured whole,
so loudness matches the full draft. A video item crossing `inFrame` still decodes from its own start.

`bench run .gg/bench/render-range.json` (`scripts/draft-range-bench.ts`): the 59 s template rebuild
(LOOK-13, 74 graphics items, 1080p sequence, 960x540 draft) drafted whole (`full`) and as the 2 s range
900-960 (`range`). The project JSON is saved by a scratch copy of LOOK-13's build that writes the
project instead of exporting, to git-ignored `.gg/tmp/template-59s.json`. Output as printed:

```text
bench: comparing range with full, up to 10 runs, seed 1
**range is 83–89% lower on renderMs than full (sure).**

🟢 = range better · ⚪ = about even · 🔴 = range worse · ❔ = not sure. "67% less" means range needs 33 where the other needs 100.

## ⚡ renderMs

| Item | range | vs full |
|---|---|---|
| All items (tested) | 740 ms | 🟢 **83–89% lower** (5.9–9.5x faster) |
| template-59s | 740 ms | 🟢 **86% lower** (7.1x faster) (full 5.24 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | full | range |
|---|---|---|
| Wall time | 5.49 s | 983 ms |
| CPU time | 19 s | 2.37 s |
| Peak memory | 951 MB | 268 MB |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

The 172 s in `docs/research/reference-replication.md` was the full export; a full draft of the same
project is the 5.24 s above.

## LOOK-16: `compare_reference` (2026-12-18)

`bench run .gg/bench/reference-compare.json`: `scripts/compare-reference.ts` (the compare alone: two
96x54 grey decodes at 30 fps in parallel, then the per-shot maths) on the 60 s 1920x1080
reference-bench fixture against a held-then-popped copy of it, next to the existing reference read
(`reference-bench.ts --decode cpu`) of the same file. Compare decodes two full HD videos where the
read decodes one; in the app the draft side is a small draft render. Output as printed:

```text
bench: comparing compare with reference-read, up to 10 runs, seed 1
**compare is 31–80% higher on referenceMs than reference-read (sure).**

🟢 = compare better · ⚪ = about even · 🔴 = compare worse · ❔ = not sure. "67% less" means compare needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | compare | vs reference-read |
|---|---|---|
| All items (tested) | 4.22 s | 🔴 **31–80% higher** |
| reference-60s-1920x1080 | 4.22 s | 🔴 **58% higher** (reference-read 2.67 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference-read | compare |
|---|---|---|
| Wall time | 2.79 s | 6.89 s |
| CPU time | 22 s | 58 s |
| Peak memory | 191 MB | 327 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

On the LOOK-13 exports the compare printed `BENCH referenceMs=611` (LoL, 7 s), 411 (WEBTOON, 30 s
at 360p) and 4634 (template, 59 s).

## LOOK-17: flat-colour elements in `draft_look` (2026-12-18)

`bench run .gg/bench/reference.json` on the 60 s 1920x1080 reference-bench fixture. Before: the
reference read as it was. After: the new `reference-elements` candidate (`reference-bench.ts
--elements`: the same read plus the elements pass, a second CPU decode at 480x270 and 15 fps run in
parallel, then region tracking). LOOK-R3's budget: reference plus the pass within 2x the plain
reference reading. Output as printed.

Before:

```text
bench: comparing reference with ffmpeg-pass, up to 10 runs, seed 1
**reference is 3.2–13% higher on referenceMs than ffmpeg-pass (sure).**

🟢 = reference better · ⚪ = about even · 🔴 = reference worse · ❔ = not sure. "67% less" means reference needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference | vs ffmpeg-pass |
|---|---|---|
| All items (tested) | 2.77 s | 🔴 **3.2–13% higher** |
| reference-60s-1920x1080 | 2.77 s | 🔴 **8% higher** (ffmpeg-pass 2.57 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference |
|---|---|---|
| Wall time | 2.69 s | 2.92 s |
| CPU time | 1.66 s | 1.98 s |
| Peak memory | 234 MB | 235 MB |

Stopped after 10 of 10 runs.
8 runs re-done because the machine was busy.
```

After:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 54–105% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 43–92% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 4.56 s | 🔴 **54–105% higher** | 🔴 **43–92% higher** |
| reference-60s-1920x1080 | 4.56 s | 🔴 **78% higher** (ffmpeg-pass 2.56 s) | 🔴 **66% higher** (reference 2.74 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.68 s | 2.87 s | 4.69 s |
| CPU time | 1.45 s | 1.85 s | 22 s |
| Peak memory | 235 MB | 235 MB | 367 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

Within budget: reference-elements is 43–92% higher than reference, under the 2x line. Only asked-for
reads pay it; the default `draft_look` read is unchanged.

## LOOK-18: camera moves in `draft_look` (2026-12-18)

`bench run .gg/bench/reference.json` on the 60 s 1920x1080 reference-bench fixture. The
`reference-elements` candidate (`reference-bench.ts --elements`) now also reads camera moves:
`vidstabdetect` at 640 wide and 6 fps, fed by the elements decode. Budget: within 2x the plain
reference. Output as printed.

Before (committed LOOK-17 code, run from a clean worktree):

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 61–78% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 51–64% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 4.31 s | 🔴 **61–78% higher** | 🔴 **51–64% higher** |
| reference-60s-1920x1080 | 4.31 s | 🔴 **71% higher** (ffmpeg-pass 2.52 s) | 🔴 **59% higher** (reference 2.72 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.66 s | 2.86 s | 4.48 s |
| CPU time | 1.43 s | 1.77 s | 22 s |
| Peak memory | 237 MB | 238 MB | 371 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
5 runs re-done because the machine was busy.
```

First try, the camera pass as a third parallel FFmpeg decode, was over budget, so it was dropped.
A one-off timing of the elements and camera decodes run in parallel (3835 ms and 4754 ms) against
one decode with a split feeding both (3343 ms) chose the shared decode.

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 119–158% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 106–136% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 6.43 s | 🔴 **119–158% higher** | 🔴 **106–136% higher** |
| reference-60s-1920x1080 | 6.43 s | 🔴 **144% higher** (ffmpeg-pass 2.63 s) | 🔴 **125% higher** (reference 2.86 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.82 s | 3.01 s | 6.58 s |
| CPU time | 2 s | 2.13 s | 39 s |
| Peak memory | 235 MB | 235 MB | 499 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
28 runs re-done because the machine was busy.
```

After (shared decode):

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 39–57% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 28–47% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 3.64 s | 🔴 **39–57% higher** | 🔴 **28–47% higher** |
| reference-60s-1920x1080 | 3.64 s | 🔴 **45% higher** (ffmpeg-pass 2.52 s) | 🔴 **35% higher** (reference 2.7 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.64 s | 2.84 s | 3.78 s |
| CPU time | 1.38 s | 1.58 s | 24 s |
| Peak memory | 234 MB | 234 MB | 372 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

LoL (7 s) reads in about 0.9 s with elements and camera (`.gg/runs/look-18/lol.ts`).

## LOOK-21: busy-picture scene changes in `findGradual` (2026-12-19)

`bench run .gg/bench/reference.json` on the 60 s 1920x1080 reference-bench fixture. The gradual-cut
finder gains a peak rule for busy pictures (extra small-frame diffs on 64x64 frames only). Output as
printed.

Before (unchanged code):

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 11–101% higher on referenceMs than ffmpeg-pass (sure). No clear answer: reference-elements is between 101% higher and 18% lower on referenceMs than reference (not sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 4.08 s | 🔴 **11–101% higher** | ❔ not sure (−101 to 18%) |
| reference-60s-1920x1080 | 4.08 s | 🔴 **58% higher** (ffmpeg-pass 2.58 s) | 🔴 **47% higher** (reference 2.77 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.72 s | 2.9 s | 4.21 s |
| CPU time | 1.51 s | 1.98 s | 24 s |
| Peak memory | 234 MB | 234 MB | 372 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
10 runs re-done because the machine was busy.
```

After:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 31–40% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 23–32% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 3.66 s | 🔴 **31–40% higher** | 🔴 **23–32% higher** |
| reference-60s-1920x1080 | 3.66 s | 🔴 **33% higher** (ffmpeg-pass 2.74 s) | 🔴 **25% higher** (reference 2.93 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.86 s | 3.05 s | 3.78 s |
| CPU time | 1.38 s | 1.72 s | 24 s |
| Peak memory | 233 MB | 234 MB | 371 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
```

The `ffmpeg-pass` candidate (FFmpeg alone, no `findGradual`) moved by about as much as `reference`
between the two runs, so the shift is the machine, not the new rule.

## RENDER-6: per-item motion blur switch (2026-12-19)

Recorded with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/render-graphics.json`), the RENDER-3 script (no item sets `motionBlur`, so this checks the default path stays flat). Output pasted as printed.

### Before

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 63–66% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 49 s | 🟢 **63–66% lower** (2.7–2.9x faster) |
| graphics-70-items-60s-1920x1080 | 49 s | 🟢 **65% lower** (2.9x faster) (reference 140 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 141 s | 49 s |
| CPU time | 241 s | 148 s |
| Peak memory | 1,912 MB | 1,888 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

### After

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 64–65% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 50 s | 🟢 **64–65% lower** (2.8–2.9x faster) |
| graphics-70-items-60s-1920x1080 | 50 s | 🟢 **65% lower** (2.8x faster) (reference 141 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 141 s | 50 s |
| CPU time | 242 s | 151 s |
| Peak memory | 1,997 MB | 1,868 MB |

Stopped after 10 of 10 runs.
```

## GFX-5: shape layer rotation

Shape layers gained `rotationMilliDegrees` (the fuzz fixtures now rotate half the shapes). `bench run .gg/bench/render-graphics.json`:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 62–63% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 58 s | 🟢 **62–63% lower** (2.6–2.7x faster) |
| graphics-70-items-60s-1920x1080 | 58 s | 🟢 **63% lower** (2.7x faster) (reference 155 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 156 s | 59 s |
| CPU time | 257 s | 158 s |
| Peak memory | 1,971 MB | 1,944 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

## GFX-6: strokes one after another

Graphics items gained `drawStaggerPermille` (odd bench scenes now draw a second line after the first, stagger 600). `bench run .gg/bench/render-graphics.json`:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 57–66% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 67 s | 🟢 **57–66% lower** (2.4–3x faster) |
| graphics-70-items-60s-1920x1080 | 67 s | 🟢 **62% lower** (2.7x faster) (reference 177 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 178 s | 67 s |
| CPU time | 279 s | 172 s |
| Peak memory | 1,951 MB | 1,746 MB |

Stopped after 10 of 10 runs.
9 runs re-done because the machine was busy.
```

## GFX-7: shape morph

Shape layers gained `morphTo` and items `morphPermille` (even bench scenes' ellipse now morphs into a square over the scene). `bench run .gg/bench/render-graphics.json`:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 52–66% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 75 s | 🟢 **52–66% lower** (2.1–2.9x faster) |
| graphics-70-items-60s-1920x1080 | 75 s | 🟢 **60% lower** (2.5x faster) (reference 189 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 190 s | 76 s |
| CPU time | 301 s | 188 s |
| Peak memory | 1,942 MB | 1,767 MB |

Stopped after 10 of 10 runs.
15 runs re-done because the machine was busy.
```

## GFX-8: 3D rotation

Shape layers gained z points and keyed `rotationX/Y/ZMilliDegrees`; odd bench scenes now add a wireframe cube turning 90 degrees about Y and a ring tilting about Y (90 items, up from 70). `bench run .gg/bench/render-graphics.json`:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**No clear answer: fast is between 47% lower and 62% lower on renderMs than reference (not sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 116 s | ❔ not sure (47 to 62%) |
| graphics-90-items-60s-1920x1080 | 116 s | 🟢 **56% lower** (2.3x faster) (reference 266 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 267 s | 117 s |
| CPU time | 383 s | 232 s |
| Peak memory | 1,818 MB | 1,689 MB |

Stopped after 9 of 10 runs.
9 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```

## FX-2: Seeded particles

Graphics items gained `particles` layers (seeded, no stored state). Every 4th bench scene (5 of 20) now adds an ember emitter: 200 particles/s, 1.5 s life, so about 300 live particles, streak shape (95 items, up from 90). Particle items change every frame, so the fast path redraws them each frame: fast went from 116 s (GFX-8) to 140 s. `bench run .gg/bench/render-graphics.json`:

```text
bench: comparing fast with reference, up to 10 runs, seed 1
**fast is 39–43% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 140 s | 🟢 **39–43% lower** (1.6–1.8x faster) |
| graphics-90-items-60s-1920x1080 | 140 s | 🟢 **41% lower** (1.7x faster) (reference 237 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 238 s | 141 s |
| CPU time | 350 s | 246 s |
| Peak memory | 1,824 MB | 1,794 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

## FX-3: Texture fills

Text, rect and shape layers gained `texture` fills (seeded noise, halftone, stripes, image), drawn as `createPattern` fills from tiles made once per render. Every 3rd bench scene (7 of 20) now has a halftone plate and a smoky noise-filled title. The full `bench run .gg/bench/render-graphics.json` comparison was stopped before it finished, because the machine was busy and runs took about 45 minutes each. This is one direct fast run (`bun scripts/render-graphics-bench.ts`), as printed:

```text
render graphics: 13855 draws, 65521 item draws, draw 21637 ms, read 42601 ms, blend 51105 ms
render export done in 125460 ms, 1920x1080, encoder h264_nvenc, 13855 graphics draws
BENCH renderMs=125460
```

## RENDER-7: range drafts keep graphics

The graphics pipe no longer uses `-itsoffset` (FFmpeg re-zeroed the lone piped input, so a range starting after frame 0 lost its graphics); the shift is now a `setpts` in the filter graph. `bench run .gg/bench/render-range.json`, as printed:

```text
bench: comparing range with full, up to 10 runs, seed 1
**range is 83–90% lower on renderMs than full (sure).**

## ⚡ renderMs

| Item | range | vs full |
|---|---|---|
| All items (tested) | 812 ms | 🟢 **83–90% lower** (5.8–10x faster) |
| template-59s | 812 ms | 🟢 **88% lower** (8x faster) (full 6.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | full | range |
|---|---|---|
| Wall time | 6.81 s | 1.04 s |
| CPU time | 23 s | 2.76 s |
| Peak memory | 1,248 MB | 267 MB |

Stopped after 10 of 10 runs.
19 runs re-done because the machine was busy. 1 run taken on a busy machine was kept because its re-runs ran out.
```

## RENDER-8: textures and particles

LOOK-20 exports slowed sharply once cards had textures (WEBTOON 1.6 s to 124 s). Fixture: `bun scripts/render-graphics-bench.ts --textures [--size WxH] [--shots n] [--shot-frames n]`, a graphics-only WEBTOON-like project. Each 1.5 s shot has 10 tilted, shadowed cards (halftone, stripes at varied angles, flat), a noise-textured ellipse, a camera move (scale and position keys) on every item, a 500/s streak burst and an 1800/s dust of dots, all with the style's motion blur.

**Hot spot.** At 640x360, 10 shots, blur on, the log split read `3600 draws, draw 264382 ms, read 124420 ms, blend 6424 ms`. With blur off it was 450 draws in 15 s. Timing 10 tilted cards per frame in isolation, in ms at 640x360 / 1920x1080:

| Card                | ms             |
| ------------------- | -------------- |
| flat, no shadow     | 0.24 / 3.13    |
| flat, shadow        | 1.34 / 5.48    |
| halftone, no shadow | 3.10 / 6.82    |
| halftone, shadow    | 44.72 / 520.56 |
| stripes, shadow     | 39.13 / 476.88 |

Small 20 px cards cost just as much (72.57 / 452.15), because the cost follows canvas area, not card size. @napi-rs/canvas 1.2.1 (`blink_composites` in `ctx.rs`) sends any shadowed pattern fill through Blink's CompositedDraw: two full-canvas layers per fill. Blur doubles that again, because its coverage pass redraws every moving card at every sample.

**Fix, same bytes.**

- `draw.ts` clips a shadowed textured rect to a box from the canvas's top-left corner to past the card and its shadow, which bounds Skia's layers. The clip is given in the layer's own coordinates. Any clip that moved the layers' origin, and any `setTransform(getTransform())`, changed pixels by up to 12 levels.
- The blur coverage pass fills textures with flat mid grey. Coverage only needs to include every pixel that changes, and grey covers what a pattern covers, text edges included.

SHA-256 over every frame matched before and after, on four runs: 640x360 with and without blur (450 frames each), 1920x1080 (15 frames) and the reference path. A test in `render-graphics.test.ts` checks clipped against unclipped bytes, and fast against reference with blur. No `RENDER_RECIPE_VERSION` bump.

`bench run .gg/bench/render-textures.json` runs the fixture on a copy of the code before the change (`before`, extracted from git into `.gg/tmp/render8-before`) and on the changed code (`after`): 640x360 with 4 shots, and 1920x1080 with one 15-frame shot.

`.gg/tmp/` is git-ignored, so rebuild `before` on a new checkout. It is commit `75548f8` (the parent of the RENDER-8 fix `5069818`) plus today's fixture script, since the old script has no `--textures` flag.

```sh
rm -rf .gg/tmp/render8-before && mkdir -p .gg/tmp/render8-before
git archive 75548f8 | tar -x -C .gg/tmp/render8-before
cp scripts/render-graphics-bench.ts .gg/tmp/render8-before/scripts/
(cd .gg/tmp/render8-before && bun install --minimum-release-age=172800 --frozen-lockfile)
```

Output as printed:

```text
bench: comparing after with before, up to 10 runs, seed 1
**after is 51–72% lower on renderMs than before (sure).**

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 31 s | 🟢 **51–72% lower** (2–3.6x faster) |
| --size 640x360 --shots 4 | 41 s | 🟢 **53% lower** (2.1x faster) (before 87 s) |
| --size 1920x1080 --shots 1 --shot-frames 15 | 21 s | 🟢 **70% lower** (3.3x faster) (before 69 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 78 s | 31 s |
| CPU time | 79 s | 33 s |
| Peak memory | 986 MB | 916 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

Peak memory, `bench run .gg/bench/render-memory.json` (its fixture has no textures). Before: export 2,927 MB, draft 787 MB. After, as printed:

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 268–278% more memory than draft (sure).**

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,939 MB | 🔴 **268–278% more memory** |
| timeline-60s-1080x1920 | 2,939 MB | 🔴 **274% more** (draft 786 MB) |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

## FX-4: Blend modes and alpha video

Video and image items gained an optional `blend` (screen, add, multiply). Unblended items keep the plain overlay chain unchanged, and the bench timeline has no blended items, so this run checks that normal projects did not slow down. `bench run .gg/bench/render.json`, as printed:

```text
**lottie is 122–154% higher on renderMs than draft (sure). lottie is 5.2–22% higher on renderMs than export (sure). lottie is 6.6–20% higher on renderMs than blur (sure). lottie is 7.7–24% lower on renderMs than graded (sure). lottie is 7.2–19% higher on renderMs than captioned (sure).**

## ⚡ renderMs

| Item | lottie | vs draft | vs export | vs blur | vs graded | vs captioned |
|---|---|---|---|---|---|---|
| All items (tested) | 50 s | 🔴 **122–154% higher** | 🔴 **5.2–22% higher** | 🔴 **6.6–20% higher** | 🟢 **7.7–24% lower** (1.1–1.3x faster) | 🔴 **7.2–19% higher** |
| timeline-60s-1080x1920 | 50 s | 🔴 **142% higher** (draft 21 s) | 🔴 **14% higher** (export 44 s) | ⚪ about even (blur 45 s) | 🟢 **14% lower** (1.2x faster) (graded 59 s) | 🔴 **14% higher** (captioned 44 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export | blur | graded | captioned | lottie |
|---|---|---|---|---|---|---|
| Wall time | 21 s | 45 s | 46 s | 59 s | 45 s | 51 s |
| CPU time | 106 s | 198 s | 200 s | 278 s | 199 s | 233 s |
| Peak memory | 790 MB | 2,952 MB | 3,014 MB | 2,952 MB | 3,216 MB | 3,360 MB |

vs draft: Stopped after 10 of 10 runs.
vs export: Stopped after 10 of 10 runs.
vs blur: Stopped after 10 of 10 runs.
vs graded: Stopped after 10 of 10 runs.
vs captioned: Stopped after 10 of 10 runs.
```

## FX-5: Lightning, glass shatter and smoke particles

The graphics bench gained one scene in five with a lightning burst (3/s, 300 ms), a 120-shard glass break and gradient smoke (40/s for 2.5 s). `bench run .gg/bench/render-graphics.json`, as printed:

```text
**fast is 55–58% lower on renderMs than reference (sure).**

🟢 = fast better · ⚪ = about even · 🔴 = fast worse · ❔ = not sure. "67% less" means fast needs 33 where the other needs 100.

## ⚡ renderMs

| Item | fast | vs reference |
|---|---|---|
| All items (tested) | 213 s | 🟢 **55–58% lower** (2.2–2.4x faster) |
| graphics-90-items-60s-1920x1080 | 213 s | 🟢 **57% lower** (2.3x faster) (reference 499 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference | fast |
|---|---|---|
| Wall time | 499 s | 214 s |
| CPU time | 608 s | 317 s |
| Peak memory | 1,837 MB | 1,859 MB |

Stopped after 10 of 10 runs.
```

## RENDER-9: graphics and footage in true track order (2026-12-21)

Graphics and captions are now drawn in bands between footage tracks: each band is stacked into the one piped graphics frame (W x H*bands), cropped back apart and overlaid at its track. A sequence with all graphics above footage still gets one band and the same filter graph. `RENDER_RECIPE_VERSION` 24 to 25. Before is the committed FX-5 code from a clean worktree; after is this change. Configs: `render.json`'s `draft` and `export` candidates, before vs after (`.gg/render9/*.json`, not kept). Output as printed.

Draft:

```text
bench: comparing after with before, up to 10 runs, seed 1
**after and before score the same on renderMs: any difference is under 13% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 19 s | ⚪ about even |
| timeline-60s-1080x1920 | 19 s | ⚪ about even (before 20 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 20 s | 19 s |
| CPU time | 98 s | 98 s |
| Peak memory | 790 MB | 784 MB |

Stopped after 10 of 10 runs.
```

Export:

```text
bench: comparing after with before, up to 10 runs, seed 1
**after and before score the same on renderMs: any difference is under 6.2% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 40 s | ⚪ about even |
| timeline-60s-1080x1920 | 40 s | ⚪ about even (before 39 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 40 s | 40 s |
| CPU time | 180 s | 183 s |
| Peak memory | 2,937 MB | 2,933 MB |

Stopped after 10 of 10 runs.
```

## RENDER-10: full-size image textures (2026-12-21)

Image textures now tile up to 4096 px per side (was 1024), keeping their aspect. Measured on the same machine.

A temporary probe drew a full-frame 1920x1080 image texture for 60 frames at 1080p, old drawing code (`before`) against new (`after`). The new tile holds the whole picture instead of a squashed 1024x1024 one:

```
bench: comparing after with before, up to 10 runs, seed 1
**after uses 30–31% more memory than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ Memory

| Item | after | vs before |
|---|---|---|
| All items (tested) | 1,048 MB | 🔴 **30–31% more memory** |
| image-texture-1920x1080 | 1,048 MB | 🔴 **31% more** (before 801 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 1.02 s | 1.25 s |
| CPU time | 1.16 s | 1.34 s |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

`render-memory.json` (its timeline has no image texture), new code:

```
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 267–282% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,952 MB | 🔴 **267–282% more memory** |
| timeline-60s-1080x1920 | 2,952 MB | 🔴 **275% more** (draft 787 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 23 s | 49 s |
| CPU time | 103 s | 203 s |
| renderMs | 23 s | 48 s |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

The same bench with the old drawing code, to separate drift from this change:

```
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 271–282% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,956 MB | 🔴 **271–282% more memory** |
| timeline-60s-1080x1920 | 2,956 MB | 🔴 **276% more** (draft 787 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 24 s | 50 s |
| CPU time | 106 s | 201 s |
| renderMs | 24 s | 50 s |

Stopped after 10 of 10 runs.
5 runs re-done because the machine was busy.
```

Both are a little above the BENCH-3 baseline (export 2,936 MB, draft 782 MB; a baseline, not a target), and old and new code read alike, so this change does not raise it.

## RENDER: large generated textures match between draft and export (2026-12-21)

Noise, halftone and stripe fills past the 1024 px tile cap are now drawn smaller and scaled back up (recipe 27). `render-memory.json` (its timeline has no textures), new code, as printed:

```
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 270–283% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,954 MB | 🔴 **270–283% more memory** |
| timeline-60s-1080x1920 | 2,954 MB | 🔴 **277% more** (draft 784 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 27 s | 59 s |
| CPU time | 110 s | 219 s |
| renderMs | 27 s | 58 s |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

## RENDER-14: LOOK-23 export speed

[`render-stages.json`](../../.gg/bench/render-stages.json) and [`render-look23.json`](../../.gg/bench/render-look23.json) export the three saved LOOK-23 projects with `scripts/render-project-bench.ts` (the projects live in git-ignored `.gg/runs/look-23/`, so this runs on that PC only). `before` is a `git archive` copy of the old code in `.gg/tmp/render14-before`, plus the bench script and a one-pixel readback after each draw, which makes drawing count as `draw` rather than `read` (Skia draws lazily, so the LOOK-23 log lines under-report `draw`). Both configs set `aaRepeats: 0`: the noise check alone took over 90 minutes. Recorded 2026-12-22.

Stage profile of the old code. The slowest stage is `blend` (motion-blur averaging) on the template and `draw` on WEBTOON (`v360`) and LoL (`v1080`). Output as printed:

```text
bench: comparing blend with draw, read, up to 10 runs, seed 1
**No clear answer: blend is between 165% higher and 165% lower on stageMs than draw (not sure). blend is 138–614% higher on stageMs than read (sure).**

🟢 = blend better · ⚪ = about even · 🔴 = blend worse · ❔ = not sure. "67% less" means blend needs 33 where the other needs 100.

## ⚡ stageMs

| Item | blend | vs draw | vs read |
|---|---|---|---|
| All items (tested) | 7.28 s | ❔ not sure (−165 to 165%) | 🔴 **138–614% higher** |
| .gg/runs/look-23/template/project.json | 123 s | 🔴 **184% higher** (draw 43 s) | 🔴 **577% higher** (read 18 s) |
| .gg/runs/look-23/v360/project.json | 4.63 s | 🟢 **91% lower** (11x faster) (draw 50 s) | 🔴 **411% higher** (read 906 ms) |
| .gg/runs/look-23/v1080/project.json | 7.28 s | 🟢 **64% lower** (2.8x faster) (draw 20 s) | 🔴 **129% higher** (read 3.18 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draw | read | blend |
|---|---|---|---|
| Wall time | 58 s | 58 s | 58 s |
| CPU time | 115 s | 116 s | 115 s |
| Peak memory | 1,524 MB | 1,444 MB | 1,409 MB |
| readMs | – | 3.18 s | – |
| blendMs | – | – | 7.28 s |
| drawMs | 43 s | – | – |

vs draw: Stopped after 10 of 10 runs.
vs read: Stopped after 10 of 10 runs.
The config changed since a stopped run, so this run started fresh.
```

What changed (`apps/desktop/src/bun/render-graphics.ts`):

- Blur averaging copies pixels that are equal in every sample and does the arithmetic only for those that differ.
- A blurred frame whose moving items have particles or a shadow no longer draws them again to find the changed area; it averages the whole frame.

SHA-256 of all 2,892 graphics frames of the three projects matched the unchanged code, so `RENDER_RECIPE_VERSION` stays 31.

Before and after, as printed:

```text
bench: comparing after with before, up to 10 runs, seed 1
**after is 3.1–45% lower on renderMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 51 s | 🟢 **3.1–45% lower** |
| .gg/runs/look-23/template/project.json | 100 s | 🟢 **49% lower** (2x faster) (before 195 s) |
| .gg/runs/look-23/v360/project.json | 51 s | 🟢 **11% lower** (1.1x faster) (before 58 s) |
| .gg/runs/look-23/v1080/project.json | 35 s | 🟢 **17% lower** (1.2x faster) (before 42 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 58 s | 52 s |
| CPU time | 117 s | 109 s |
| Peak memory | 1,442 MB | 1,628 MB |

Stopped after 10 of 10 runs.
```

LOOK-23 recorded 228,226 ms (template), 59,893 ms (WEBTOON) and 46,289 ms (LoL). Peak memory on these three exports rose in the information-only reading above.

Render peak memory ([`render-memory.json`](../../.gg/bench/render-memory.json)), before:

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 266–280% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,973 MB | 🔴 **266–280% more memory** |
| timeline-60s-1080x1920 | 2,973 MB | 🔴 **275% more** (draft 793 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 22 s | 42 s |
| CPU time | 101 s | 185 s |
| renderMs | 21 s | 41 s |

Stopped after 10 of 10 runs.
7 runs re-done because the machine was busy.
```

After:

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 269–282% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,957 MB | 🔴 **269–282% more memory** |
| timeline-60s-1080x1920 | 2,957 MB | 🔴 **275% more** (draft 789 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 19 s | 39 s |
| CPU time | 99 s | 178 s |
| renderMs | 19 s | 39 s |

Stopped after 10 of 10 runs.
```

Still slow, from single direct runs (not `/bench`) with one feature removed from the old drawing code:

- WEBTOON: textured cards with drop shadows are most of the drawing (draw 49,051 ms; 10,849 ms without textures, 16,352 ms without shadows). Drawing the shadow and the texture separately was about 3x faster on a card test but moved pixels by up to 5 of 255, so it was not applied. Clipping the shadow tighter moved them by up to 80.
- LoL: dot particles are about half the drawing (draw 17,329 ms; 8,566 ms without them). No identical-output speedup was found.

## RENDER-15: shadowed cards, dot particles, peak memory

Same three projects and setup as RENDER-14; `before` is `f5724a6` in `.gg/tmp/render15-before`. Recorded 2026-12-22.

**Shadowed textured cards: fixed.** For fully opaque textures the shadow is now cast by a flat off-canvas rect, then the texture draws without a shadow. This is a visible change the user approved after stills: 771 of 900 WEBTOON frames differ, by at most 18 of 255, mean 2.49% of pixels, worst frame 663 at 5.91%. Template (1,781 frames) and LoL (211) are byte-identical. `RENDER_RECIPE_VERSION` 31 to 32. WEBTOON draw in single direct runs: 46.6 s to about 18.3 s.

**Dot particles: no fix found, so LoL is not faster.** Skipping off-canvas dots did not help. A texture change was also made (each tile keeps one `CanvasPattern`, identical output); an early single run suggested LoL draw fell from 15.4 s to 11.1 s, but re-running both did not reproduce it: single direct runs, draw only, 10.9 and 10.9 s before against 10.8 and 11.1 s after; three alternating full exports each, draw 14.8, 14.8, 14.5 s before against 14.5, 14.5, 14.9 s after.

Stamping each dot from a pre-drawn copy (which would change pixels) was also tried as a throwaway and was slower, so it was dropped: LoL draw in two direct runs each, 10.8 and 10.8 s as now, 14.6 and 14.7 s with every dot stamped, 14.3 and 14.1 s with only dots of 40 px or more stamped.

**Peak memory: no fix applied.** Per-project process-tree peaks, single runs, before RENDER-14 to after it: template 1,826 to 1,588 MB, WEBTOON 1,367 to 1,203 MB, LoL 5,006 to 4,995 MB (about 3.8 GB of that is FFmpeg). No export's own peak rose with RENDER-14, so its blur coverage rule is not the cause of the 1,442 to 1,628 MB reading. In this run the three-export reading was 1,484 MB before and 1,425 MB after.

Export time, as printed:

```text
bench: comparing after with before, up to 10 runs, seed 1
**No clear answer: after is between 17% higher and 56% lower on renderMs than before (not sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 38 s | ❔ not sure (−17 to 56%) |
| .gg/runs/look-23/template/project.json | 108 s | 🟢 **4.1% lower** (before 113 s) |
| .gg/runs/look-23/v360/project.json | 26 s | 🟢 **53% lower** (2.1x faster) (before 56 s) |
| .gg/runs/look-23/v1080/project.json | 38 s | 🔴 **3.8% higher** (before 37 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 56 s | 38 s |
| CPU time | 115 s | 120 s |
| Peak memory | 1,484 MB | 1,425 MB |

Stopped after 10 of 10 runs.
```

Render peak memory (`render-memory.json`), as printed. The export reading is 2,992 MB against 2,957 MB recorded after RENDER-14:

```text
bench: comparing export with draft, up to 10 runs, seed 1
**export uses 268–283% more memory than draft (sure).**

🟢 = export better · ⚪ = about even · 🔴 = export worse · ❔ = not sure. "67% less" means export needs 33 where the other needs 100.

## ⚡ Memory

| Item | export | vs draft |
|---|---|---|
| All items (tested) | 2,992 MB | 🔴 **268–283% more memory** |
| timeline-60s-1080x1920 | 2,992 MB | 🔴 **277% more** (draft 793 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | draft | export |
|---|---|---|
| Wall time | 20 s | 41 s |
| CPU time | 100 s | 185 s |
| renderMs | 19 s | 40 s |

Stopped after 10 of 10 runs.
```

The three-export reading of 1,425 MB is below both 1,442 MB (before RENDER-14) and 1,628 MB (after it). The 2,992 MB export reading above was checked by running the old and new code against each other on the same render (`scripts/render-bench.ts --quality export`), as printed: no rise past noise.

```text
**after and before use the same memory: any difference is under 2% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ Memory

| Item | after | vs before |
|---|---|---|
| All items (tested) | 2,963 MB | ⚪ about even |
| timeline-60s-1080x1920 | 2,963 MB | ⚪ about even (before 2,955 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 48 s | 50 s |
| CPU time | 207 s | 208 s |
| renderMs | 48 s | 49 s |

Stopped after 10 of 10 runs.
```

## STYLE-2: stroke and grain measuring in the reference elements pass (2026-12-22)

`bench run .gg/bench/reference.json` before and after; the headline readings as printed.

| Reading                              | before | after  |
| ------------------------------------ | ------ | ------ |
| referenceMs, reference-elements      | 5.4 s  | 5.33 s |
| referenceMs, reference (no elements) | 2.71 s | 2.7 s  |
| Peak memory, reference-elements      | 375 MB | 375 MB |

## FX-6: item tint (2026-12-23)

`bench run .gg/bench/render-tint.json`: the 60 s 1080x1920 timeline with and without `--tint` (both
video items tinted for the whole 60 s, so the worst case). Output as printed:

```
**No clear answer: tinted is between 17% higher and 1.7% lower on renderMs than plain (not sure).**

🟢 = tinted better · ⚪ = about even · 🔴 = tinted worse · ❔ = not sure. "67% less" means tinted needs 33 where the other needs 100.

## ⚡ renderMs

| Item | tinted | vs plain |
|---|---|---|
| All items (tested) | 38 s | ❔ not sure (−17 to 1.7%) |
| draft | 24 s | ⚪ about even (plain 22 s) |
| export | 52 s | ⚪ about even (plain 46 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | plain | tinted |
|---|---|---|
| Wall time | 35 s | 38 s |
| CPU time | 150 s | 169 s |
| Peak memory | 1,868 MB | 1,895 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

## FX-7: film grain (2026-12-23)

`bench run .gg/bench/render-grain.json`: the 60 s 1080x1920 timeline with and without `--grain`
(amount 0.25 over the whole 60 s). Output as printed:

```
**No clear answer: grain is between 22% higher and 6.8% lower on renderMs than plain (not sure).**

🟢 = grain better · ⚪ = about even · 🔴 = grain worse · ❔ = not sure. "67% less" means grain needs 33 where the other needs 100.

## ⚡ renderMs

| Item | grain | vs plain |
|---|---|---|
| All items (tested) | 40 s | ❔ not sure (−22 to 6.8%) |
| draft | 23 s | ⚪ about even (plain 23 s) |
| export | 57 s | 🔴 **21% higher** (plain 47 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | plain | grain |
|---|---|---|
| Wall time | 36 s | 40 s |
| CPU time | 153 s | 164 s |
| Peak memory | 1,862 MB | 1,896 MB |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

## GFX-9: shadows on shape layers (2026-12-23), stopped early

`bench run .gg/bench/render-graphics.json` was stopped by the owner in round 3 of 10, so there is no
tested result. No shape in its fixture has a shadow, so it never runs the new drawing code. Counted
`renderMs` readings before the stop: fast 162441, 159131, 213943; reference 413409, 413339.

## GFX-18: repeated shapes against separate items (2026-12-24)

`bench run .gg/bench/render-repeat.json`: one 3 s 1920x1080 shot of 124 shapes (bars, labels, dot
grid, ring) with motion blur. `separate` is 124 hand-written items on a copy of the code before the
change; `repeat` is four repeated items on this code. All 90 frames hash the same (`--hash`). The
machine was busy, so the tested range is very wide: it rules out little. Output as printed:

```
**repeat and separate score the same on renderMs: any difference is under 125% (sure).**

🟢 = repeat better · ⚪ = about even · 🔴 = repeat worse · ❔ = not sure. "67% less" means repeat needs 33 where the other needs 100.

## ⚡ renderMs

| Item | repeat | vs separate |
|---|---|---|
| All items (tested) | 12 s | ⚪ about even |
| 124-shapes-3s-1920x1080 | 12 s | ⚪ about even (separate 13 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | separate | repeat |
|---|---|---|
| Wall time | 13 s | 13 s |
| CPU time | 16 s | 16 s |
| Peak memory | 1,194 MB | 1,244 MB |

Stopped after 10 of 10 runs.
32 runs re-done because the machine was busy. 4 runs taken on a busy machine were kept because their re-runs ran out.
Checked for a busy machine only before each run of separate, repeat after its first 3 runs all looked busy while they ran (likely its own helper processes).
```

## SCENE-1: panels tilted in 3D (2026-12-27)

`bench run .gg/bench/render-scene.json`: two seconds at 1920x1080 of two shadowed cards (text, gradient
picture, drawn line) and a badge, with motion blur. `flat` slides them; `tilted` also turns them in 3D.
The extra time is in drawing, as every blur sample tilts each card again. Output as printed:

```
**tilted is 194–205% higher on renderMs than flat (sure).**

🟢 = tilted better · ⚪ = about even · 🔴 = tilted worse · ❔ = not sure. "67% less" means tilted needs 33 where the other needs 100.

## ⚡ renderMs

| Item | tilted | vs flat |
|---|---|---|
| All items (tested) | 29 s | 🔴 **194–205% higher** |
| tilted-panels-2s-1920x1080 | 29 s | 🔴 **199% higher** (flat 9.57 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | flat | tilted |
|---|---|---|
| Wall time | 10 s | 29 s |
| CPU time | 12 s | 32 s |
| Peak memory | 1,206 MB | 1,026 MB |

Stopped after 10 of 10 runs.
```

Flat scenes: the 60 s scene of `render-graphics-bench.ts` on its normal fast path, a copy of the code
before the change (`b021a81`) against this one. All its frames hash the same. Output as printed:

```
**after and before score the same on renderMs: any difference is under 2% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 155 s | ⚪ about even |
| graphics-90-items-60s-1920x1080 | 155 s | ⚪ about even (before 155 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 155 s | 155 s |
| CPU time | 252 s | 252 s |
| Peak memory | 1,783 MB | 1,752 MB |

Stopped after 10 of 10 runs.
```

## SCENE-3: focus blur (2026-12-27)

`bench run .gg/bench/render-focus.json`: the tilted cards of `render-scene.json` at two depths under one
camera, two seconds at 1920x1080 with motion blur. `on` moves the focus from the near card to the far one;
`off` has the same camera without blur. The cards move all the time, so each is blurred again for every
motion-blur sample: the dearest case. A still scene is drawn once, and a focus change alone once per frame.
Output as printed:

```
**on is 131–150% higher on renderMs than off (sure).**

🟢 = on better · ⚪ = about even · 🔴 = on worse · ❔ = not sure. "67% less" means on needs 33 where the other needs 100.

## ⚡ renderMs

| Item | on | vs off |
|---|---|---|
| All items (tested) | 106 s | 🔴 **131–150% higher** |
| focus-two-depths-2s-1920x1080 | 106 s | 🔴 **138% higher** (off 44 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | off | on |
|---|---|---|
| Wall time | 45 s | 106 s |
| CPU time | 47 s | 108 s |
| Peak memory | 1,048 MB | 1,476 MB |

Stopped after 10 of 10 runs.
```

## GPU-2: tilting on the graphics card (2026-12-28)

Before is a `git archive` copy of `bdba10d` with its own `node_modules` and FFmpeg; after is this tree. Same
bench script and items in both, on the GTX 1080.

Speed, the tilted scene of `render-scene.json` (`render-graphics-bench.ts --panels tilted`). The printed table
was lost when the bench cleaned its run folder; this is the verdict in its history. The memory run below shows
the times again.

```
after is 53–65% lower on renderMs than before (sure). Stopped after 10 of 10 runs. 1 run re-done because the machine was busy.
```

Peak memory of the same scene. Output as printed:

```
**after uses 26–32% more memory than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ Memory

| Item | after | vs before |
|---|---|---|
| All items (tested) | 1,323 MB | 🔴 **26–32% more memory** |
| --panels tilted | 1,323 MB | 🔴 **29% more** (before 1,029 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 29 s | 12 s |
| CPU time | 32 s | 15 s |
| renderMs | 29 s | 12 s |

Stopped after 10 of 10 runs.
```

The rise was not hoped for. Opening the card alone took a bare process from 49 to 152 MB; the rest is likely
upload and read-back buffers, which hold every motion-blur sample of a frame at once until GPU-3 averages on
the card (not measured).

Peak memory with the two commands of `render-memory.json`, a timeline with nothing tilted, so no card is opened.
Output as printed:

```
**after and before use the same memory: any difference is under 2% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ Memory

| Item | after | vs before |
|---|---|---|
| All items (tested) | 1,891 MB | ⚪ about even |
| --quality draft | 800 MB | ⚪ about even (before 794 MB) |
| --quality export | 2,982 MB | ⚪ about even (before 2,978 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 49 s | 48 s |
| CPU time | 178 s | 178 s |
| renderMs | 48 s | 47 s |

Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
```

## GPU-3: motion blur and focus blur on the graphics card (2026-12-28)

Before is a `git archive` copy of `e0004a9` with its own `node_modules` and FFmpeg; after is this tree. Same
bench script and items in both, on the GTX 1080.

The `on` scene of `render-focus.json` (`render-graphics-bench.ts --focus on`): the camera's focus moving between
two tilted cards that move all the time. Output as printed:

```
**after is 88–90% lower on renderMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 13 s | 🟢 **88–90% lower** (8.3–10x faster) |
| focus-two-depths-2s-1920x1080 | 13 s | 🟢 **88% lower** (8.4x faster) (before 112 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 113 s | 14 s |
| CPU time | 115 s | 16 s |
| Peak memory | 1,477 MB | 1,530 MB |

Stopped after 10 of 10 runs.
10 runs re-done because the machine was busy.
```

A footage-led export, `render-bench.ts --quality export --blur`, where only a few small graphics and a caption
move. The noise check ran 2 rounds instead of 5. Output as printed:

```
**No clear answer: after is between 21% higher and 19% lower on renderMs than before (not sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 51 s | ❔ not sure (−21 to 19%) |
| timeline-60s-1080x1920-blur | 51 s | ⚪ about even (before 52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 53 s | 52 s |
| CPU time | 211 s | 207 s |
| Peak memory | 2,997 MB | 3,141 MB |

Stopped after 10 of 10 runs.
```

## GFX-25: faster moving glows (2026-12-28)

Before is a worktree of `ddc5d30` with its own `node_modules` and FFmpeg; after is this tree. Same bench script in
both, on the GTX 1080. `render-graphics-bench.ts --glow` exports one second of a ring sliding 300 thousandths of the
width and a card turning 80 degrees, with and without their glow; `glowMs` is the difference. The gain depends on
speed: a layer that moves fast keeps all its blur moments. Output as printed:

```
**after is 43–74% lower on glowMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ glowMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 1.87 s | 🟢 **43–74% lower** (1.8–3.8x faster) |
| glow-ring-and-card-1s-1920x1080 | 1.87 s | ⚪ about even (before 4.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 14 s | 7.24 s |
| CPU time | 19 s | 12 s |
| Peak memory | 1,660 MB | 1,371 MB |

Stopped after 10 of 10 runs.
```

## GPU-4: decoding footage on the graphics card (2026-12-28)

`scripts/render-decode-bench.ts`: four overlapping H.264 clips, one full frame and three insets, over 8 s of
1920x1080, on the GTX 1080. Drafts use FFmpeg 8.1.2; exports use 7.1 and NVENC. `card` decodes every clip on
the card. No tests ran meanwhile.

[`render-decode-draft.json`](../../.gg/bench/render-decode-draft.json), output as printed:

```
**card is 17–39% lower on renderMs than software (sure).**

🟢 = card better · ⚪ = about even · 🔴 = card worse · ❔ = not sure. "67% less" means card needs 33 where the other needs 100.

## ⚡ renderMs

| Item | card | vs software |
|---|---|---|
| All items (tested) | 5.74 s | 🟢 **17–39% lower** (1.2–1.6x faster) |
| 1080p | 3.75 s | 🟢 **21% lower** (1.3x faster) (software 4.76 s) |
| 4k | 7.73 s | 🟢 **37% lower** (1.6x faster) (software 12 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | software | card |
|---|---|---|
| Wall time | 8.83 s | 6.01 s |
| CPU time | 46 s | 12 s |
| Peak memory | 1,212 MB | 551 MB |

Stopped after 10 of 10 runs.
```

[`render-decode-export.json`](../../.gg/bench/render-decode-export.json), output as printed:

```
**No clear answer: card is between 5.4% higher and 20% lower on renderMs than software (not sure).**

🟢 = card better · ⚪ = about even · 🔴 = card worse · ❔ = not sure. "67% less" means card needs 33 where the other needs 100.

## ⚡ renderMs

| Item | card | vs software |
|---|---|---|
| All items (tested) | 13 s | ❔ not sure (−5.4 to 20%) |
| 1080p | 11 s | ⚪ about even (software 11 s) |
| 4k | 15 s | 🟢 **19% lower** (1.2x faster) (software 18 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | software | card |
|---|---|---|
| Wall time | 15 s | 14 s |
| CPU time | 74 s | 47 s |
| Peak memory | 2,057 MB | 1,152 MB |

Stopped after 10 of 10 runs.
7 runs re-done because the machine was busy.
```

The 4K row on its own, [`render-decode-export-4k.json`](../../.gg/bench/render-decode-export-4k.json), with the
rule that ships:

```
**card is 11–38% lower on renderMs than software (sure).**

🟢 = card better · ⚪ = about even · 🔴 = card worse · ❔ = not sure. "67% less" means card needs 33 where the other needs 100.

## ⚡ renderMs

| Item | card | vs software |
|---|---|---|
| All items (tested) | 13 s | 🟢 **11–38% lower** (1.1–1.6x faster) |
| 4k | 13 s | 🟢 **23% lower** (1.3x faster) (software 16 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | software | card |
|---|---|---|
| Wall time | 17 s | 13 s |
| CPU time | 90 s | 40 s |
| Peak memory | 2,690 MB | 1,295 MB |

Stopped after 10 of 10 runs.
```

**Decision: the card decodes a clip only when it is shown at half its size or less, and shrinks it there.**

Size here means the clip fitted to the frame, before its own scale: a 1080p inset at 45% in a 1080p export stays in
software. With this rule the 1080p export matched software exactly and took about the same time (11 s against 12 s).

| Case                                           | Decoded in   | Why                                                             |
| ---------------------------------------------- | ------------ | --------------------------------------------------------------- |
| 1080p or 4K clips in a draft                   | Card, shrunk | 17–39% lower, tested                                            |
| 4K clips in a 1080p export                     | Card, shrunk | 11–38% lower, tested                                            |
| 1080p clips in a 1080p export (full size)      | Software     | About even: copying whole frames back costs what decoding saves |
| Alpha WebM, rotated, interlaced, other formats | Software     | The card can't decode them, or FFmpeg doesn't turn frames on it |

HEVC, 8-bit and 10-bit, follows the same rule. It was timed only in a trial of single clips, where shrinking on
the card also won.

### How it shrinks

The card halves the picture with bilinear, once or more, and the usual software Lanczos does the rest. Luma PSNR
against software Lanczos alone, FFmpeg 8.1.2 (7.1 is within 0.1):

| 3840x2160 to 960x540       | Fine line pattern | Test footage |
| -------------------------- | ----------------- | ------------ |
| Lanczos in one step        | 17.3              | 38.9         |
| Bicubic in one step        | 18.8              | 40.9         |
| Bilinear in one step       | 21.0              | 43.2         |
| Lanczos, halved twice      | 22.3              | 38.5         |
| **Bilinear, halved twice** | **27.0**          | **44.9**     |

`scale_cuda` doesn't widen its reach for big shrinks, so one step breaks thin lines into dashes; halving keeps
them whole. On the moving line pattern the mean change between frames, a sign of shimmer, was 11.0 in software,
13.2 halved and 28.4 with Lanczos in one step. Draft frames of the bench looked the same side by side.

Full-size card frames match software byte for byte on both builds (`render-decode.test.ts`).

### Card memory

With one decoder thread a 4K H.264 clip holds about 400 MB on FFmpeg 7.1 and 240 MB on 8.1.2. FFmpeg's default
threads took two to three times that and were no faster. All clips of a render are open at once, so they share
2 GB in timeline order and later clips use software: five 4K H.264 clips. A 30-clip 4K export peaked at 2,157 MiB
above idle, the encoder included, and finished.

Found on the way: an export of 60 one-second clips, half of them 4K, stalls (`no progress for 60000 ms`) in
software too, so it is not caused by the card. The same timeline as a draft finishes.

## GPU-5: encoding drafts on the graphics card (2026-12-28)

**Decision: drafts encode on the card (NVENC), chosen by the owner because times are about even.** It is not a speed
win: the full draft and footage drafts were about even, and both one-second results were unclear and leaned slower.

- Timeline: the 59 s template of `scripts/draft-range-bench.ts` at 960x540, graphics only, no footage. The
  one-second draft is frames 900 to 930.
- libx264: today's draft settings (`-preset ultrafast -crf 23`) on FFmpeg 8.1.2.
- NVENC: `-preset p1 -rc vbr -cq 21 -b:v 0` on FFmpeg 7.1, the only pinned build whose NVENC works with this PC's driver.
  The encoder probe ran before the timer, as the app runs it at launch. A fallback to libx264 failed the run.
- Quality 21 was fixed before timing. Against a `-crf 1` draft, its mean and lowest luma SSIM were above today's draft's
  (0.99983 and 0.99896 against 0.99970 and 0.99774), and text and thin lines enlarged three times looked no worse.
- Drafts under 160 or over 4096 pixels on a side, and `UMMEA_GPU=off`, stay on libx264; so does everything after a
  failed card encode, until the next launch.

Full draft, [`draft-encoder-full.json`](../../.gg/bench/draft-encoder-full.json), output as printed:

```
**nvenc and libx264 score the same on renderMs: any difference is under 17% (sure).**

🟢 = nvenc better · ⚪ = about even · 🔴 = nvenc worse · ❔ = not sure. "67% less" means nvenc needs 33 where the other needs 100.

## ⚡ renderMs

| Item | nvenc | vs libx264 |
|---|---|---|
| All items (tested) | 8.12 s | ⚪ about even |
| template-59s | 8.12 s | ⚪ about even (libx264 8.39 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | libx264 | nvenc |
|---|---|---|
| Wall time | 8.71 s | 8.87 s |
| CPU time | 28 s | 25 s |
| Peak memory | 837 MB | 936 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

One-second draft, [`draft-encoder-range.json`](../../.gg/bench/draft-encoder-range.json), output as printed:

```
**No clear answer: nvenc is between 75% higher and 16% lower on renderMs than libx264 (not sure).**

🟢 = nvenc better · ⚪ = about even · 🔴 = nvenc worse · ❔ = not sure. "67% less" means nvenc needs 33 where the other needs 100.

## ⚡ renderMs

| Item | nvenc | vs libx264 |
|---|---|---|
| All items (tested) | 1.19 s | ❔ not sure (−75 to 16%) |
| template-59s-1s | 1.19 s | ⚪ about even (libx264 1 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | libx264 | nvenc |
|---|---|---|
| Wall time | 1.28 s | 1.85 s |
| CPU time | 2.99 s | 4.09 s |
| Peak memory | 224 MB | 301 MB |

Stopped after 10 of 10 runs.
```

One-second draft again, with the shipped code, output as printed:

```
**No clear answer: nvenc is between 59% higher and 2.5% lower on renderMs than libx264 (not sure).**

🟢 = nvenc better · ⚪ = about even · 🔴 = nvenc worse · ❔ = not sure. "67% less" means nvenc needs 33 where the other needs 100.

## ⚡ renderMs

| Item | nvenc | vs libx264 |
|---|---|---|
| All items (tested) | 1.38 s | ❔ not sure (−59 to 2.5%) |
| template-59s-1s | 1.38 s | ⚪ about even (libx264 1.05 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | libx264 | nvenc |
|---|---|---|
| Wall time | 1.75 s | 2.1 s |
| CPU time | 4.44 s | 4.56 s |
| Peak memory | 219 MB | 300 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

Footage drafts, [`draft-encoder-footage.json`](../../.gg/bench/draft-encoder-footage.json), decoded on the card, output as printed:

```
**No clear answer: nvenc is between 14% higher and 9.2% lower on renderMs than libx264 (not sure).**

🟢 = nvenc better · ⚪ = about even · 🔴 = nvenc worse · ❔ = not sure. "67% less" means nvenc needs 33 where the other needs 100.

## ⚡ renderMs

| Item | nvenc | vs libx264 |
|---|---|---|
| All items (tested) | 5.84 s | ❔ not sure (−14 to 9.2%) |
| 1080p | 3.81 s | ⚪ about even (libx264 4.09 s) |
| 4k | 7.88 s | ⚪ about even (libx264 7.81 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | libx264 | nvenc |
|---|---|---|
| Wall time | 6.59 s | 6.53 s |
| CPU time | 14 s | 13 s |
| Peak memory | 552 MB | 586 MB |

Stopped after 10 of 10 runs.
20 runs re-done because the machine was busy.
```

## FX-10: dots that form a word or logo (2026-12-29)

`render-graphics-bench.ts --form n` exports 1.5 seconds at 1920x1080 with 8 blur samples: a word breaks up into n
dots that swirl into another. 3,000 is the limit; 750 already covers the sample logo (97.2% of it, against 97.8%
with 3,000). On the GTX 1080.

**Choice: the card draws the dots of motion-blurred frames.** The rule set beforehand was: surely faster, and at
least 20% lower at both counts. **The 3,000 limit stays**, as more dots add no cover to the sample logo.

The trial raced the canvas (its samples still stacked on the card) against dots drawn on the card. The switch is
gone, so this one can't be run again. Output as printed:

```
**card is 51–57% lower on renderMs than canvas (sure).**

🟢 = card better · ⚪ = about even · 🔴 = card worse · ❔ = not sure. "67% less" means card needs 33 where the other needs 100.

## ⚡ renderMs

| Item | card | vs canvas |
|---|---|---|
| All items (tested) | 3.55 s | 🟢 **51–57% lower** (2.1–2.3x faster) |
| 3000 | 4.28 s | 🟢 **56% lower** (2.3x faster) (canvas 9.71 s) |
| 750 | 2.81 s | 🟢 **53% lower** (2.1x faster) (canvas 5.95 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | canvas | card |
|---|---|---|
| Wall time | 8.52 s | 4.2 s |
| CPU time | 9.92 s | 5.76 s |
| Peak memory | 1,409 MB | 1,030 MB |

Stopped after 10 of 10 runs.
```

The shipped code, [`render-form.json`](../../.gg/bench/render-form.json), `UMMEA_GPU=off` against the card. The
canvas now draws dots as twelve-sided shapes, which match the card's but take it longer than its own circles:

```
**card is 58–72% lower on renderMs than processor (sure).**

🟢 = card better · ⚪ = about even · 🔴 = card worse · ❔ = not sure. "67% less" means card needs 33 where the other needs 100.

## ⚡ renderMs

| Item | card | vs processor |
|---|---|---|
| All items (tested) | 3.55 s | 🟢 **58–72% lower** (2.4–3.6x faster) |
| 3000 | 4.3 s | 🟢 **70% lower** (3.4x faster) (processor 14 s) |
| 750 | 2.8 s | 🟢 **60% lower** (2.5x faster) (processor 6.98 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | processor | card |
|---|---|---|
| Wall time | 11 s | 4.18 s |
| CPU time | 13 s | 5.7 s |
| Peak memory | 1,285 MB | 1,039 MB |

Stopped after 10 of 10 runs.
```

### Crisp dots (2026-12-29)

Dots at rest now show the real layer, and flying ones get 24 blur samples instead of 8. One soft pixel where a
letter's strokes meet no longer sends a whole word to the canvas, which is where the time is won back; a word that
was already on the card takes longer than before. `--form 3000` before and after, on the GTX 1080:

```
**after is 56–59% lower on renderMs than before (sure).**

| Item | after | vs before |
|---|---|---|
| All items (tested) | 6.84 s | 🟢 **56–59% lower** (2.3–2.4x faster) |

| Reading | before | after |
|---|---|---|
| Wall time | 17 s | 7.54 s |
| CPU time | 19 s | 9.36 s |
| Peak memory | 1,417 MB | 1,330 MB |
```

## CUT-1: cuts between scenes that look alike (2026-12-29)

Every reference read and measure now also writes each frame at 80x45 grey and matches blocks between them.
[`reference.json`](../../.gg/bench/reference.json) on the 60 s fixture. Expected, stated before the second run: `reference`
from 3.11 s to at most about 3.4 s. It came to 3.28 s.

Before:

```
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 184–305% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 163–293% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 9.87 s | 🔴 **184–305% higher** | 🔴 **163–293% higher** |
| reference-60s-1920x1080 | 9.87 s | 🔴 **238% higher** (ffmpeg-pass 2.92 s) | 🔴 **218% higher** (reference 3.11 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 3.08 s | 3.28 s | 10 s |
| CPU time | 1.88 s | 2.02 s | 40 s |
| Peak memory | 239 MB | 239 MB | 380 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
6 runs re-done because the machine was busy.
```

After:

```
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 190–302% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 165–254% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 9.85 s | 🔴 **190–302% higher** | 🔴 **165–254% higher** |
| reference-60s-1920x1080 | 9.85 s | 🔴 **234% higher** (ffmpeg-pass 2.95 s) | 🔴 **200% higher** (reference 3.28 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 3.1 s | 3.42 s | 10 s |
| CPU time | 2.13 s | 2.4 s | 43 s |
| Peak memory | 241 MB | 241 MB | 383 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
5 runs re-done because the machine was busy.
```

## BLUR-1: blur copies that follow the speed (2026-12-29)

The default `blurSamples` is now "auto": each item gets 8 copies, or 16, 32 or 64 so that they lie at most 2 pixels
apart at 1080 lines. The first TASTE-10 `screen` build is gone, so this is a similar project: 141 frames at 1920x1080,
words that shoot in at frame 8 and zoom and turn in at frame 132, and slow cards and a drifting wall of words between.
Single exports, not `/bench` runs, on the GTX 1080:

- 8 copies: `render export done in 16274 ms`, 1122 graphics draws. Stacked copies at frames 8 and 132.
- 32 copies: `render export done in 42970 ms`, 4482 draws.
- Automatic: `render export done in 22887 ms`, 2314 draws. Smooth at both frames, looked at at full size.

For reference only, `screen` itself took 50594 ms with 8 and 214233 ms with 32; its times can't be compared with these.
A limit of 3 pixels took 22211 ms and 4 took 19089 ms. 2 stays, as thin letters come apart at about 3.

Without the card (`UMMEA_GPU=off`): 15711 ms with 8, 27721 ms on automatic. The processor now adds copies up as they are
drawn instead of keeping them all; the decoded videos are the same, byte for byte.

`render-graphics.json` and `render-glow.json` were not run: the owner stopped the first, as too long for this change,
after one `--reference` run of the old code (`BENCH renderMs=429694`).

## SHARP-1: larger pictures for wide titles that turn in 3D (2026-12-30)

A picture may be 8,192 px long, with no more pixels than before. Before is a `git archive` copy of `162f84b`. The tilted
scene (`render-graphics-bench.ts --panels tilted`), as printed by `bench run`:

```
**after and before score the same on renderMs: any difference is under 21% (sure).**

| Item | after | vs before |
|---|---|---|
| All items (tested) | 9.02 s | ⚪ about even |
| --panels tilted | 9.02 s | ⚪ about even (before 8.74 s) |

| Reading | before | after |
|---|---|---|
| Wall time | 9.44 s | 9.66 s |
| CPU time | 12 s | 12 s |
| Peak memory | 1,416 MB | 1,350 MB |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

The full `render-graphics.json` was not run, as it takes hours and only compares this tree's fast and plain paths. Its
60 s scene was exported twice each way instead, not a `/bench` run: after `renderMs=246148` and `230526`, before `247280`
and `246308`.

## GFX-27: halos (2026-12-30)

Time to draw one sliding layer at 1920x1080, over 30 frames, not a `/bench` run. Milliseconds a draw, first run / second
run; other programs were using the machine, more so in the second:

| Layer  | No shadow | One colour  | Halo        |
| ------ | --------- | ----------- | ----------- |
| Card   | 1.1 / 5.0 | 3.5 / 9.6   | 20.9 / 55.6 |
| Word   | 0.9 / 3.4 | 4.1 / 3.8   | 37.6 / 59.3 |
| Circle | 0.7 / 2.8 | 47.3 / 58.4 | 19.8 / 31.6 |

The before/after run of `render-graphics.json` was not completed: the owner dropped it for its length while other
terminals were in use, and it had printed no result. Its scene has no halo. Whether existing graphics render as fast as
before is therefore not measured; 680 frames without a halo are byte-identical to the old code's.

## FX-11: soft, streaked grains (2027-01-01)

[`render-soft.json`](../../.gg/bench/render-soft.json), on the GTX 1080: FX-10's scene, 1.5 seconds at 1920x1080 with n
dots swirling from one word into another. Before is a checkout of `d771141`, whose hard dots are averaged over at least
24 moments; after draws each dot once as a soft streak (`--soft`). So it compares the two looks, not the same picture.
Needs `UMMEA_BASE_DIR` set to that checkout, with its own install.

```
**after is 18–38% lower on renderMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 3.39 s | 🟢 **18–38% lower** (1.2–1.6x faster) |
| 3000 | 3.93 s | 🟢 **34% lower** (1.5x faster) (before 6 s) |
| 750 | 2.84 s | 🟢 **18% lower** (1.2x faster) (before 3.46 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 5.38 s | 4.07 s |
| CPU time | 7.29 s | 5.68 s |
| Peak memory | 1,202 MB | 1,098 MB |

Stopped after 10 of 10 runs.
```

Without a card (`UMMEA_GPU=off`), one run at 3,000 and not a `/bench` run: `renderMs=21016`.

## BEND-1: cards round a drum (2026-12-31)

Two seconds of SCENE-1's cards at 1920x1080 on the GTX 1080. [`render-bend.json`](../../.gg/bench/render-bend.json):
the tilted cards, unbent, in a copy of `e29b80e` and in the changed code. Needs `UMMEA_BASE_DIR` set to that copy, with
its own install.

```
**after and before score the same on renderMs: any difference is under 37% (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 9.54 s | ⚪ about even |
| tilted-cards-2s-1920x1080 | 9.54 s | ⚪ about even (before 9.91 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 11 s | 10 s |
| CPU time | 14 s | 13 s |
| Peak memory | 1,458 MB | 1,425 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```

[`render-bent.json`](../../.gg/bench/render-bent.json): the same tilted cards against the same cards also bent
(`--panels bent`), both in the changed code.

```
**bent is 72–80% lower on renderMs than tilted (sure).**

🟢 = bent better · ⚪ = about even · 🔴 = bent worse · ❔ = not sure. "67% less" means bent needs 33 where the other needs 100.

## ⚡ renderMs

| Item | bent | vs tilted |
|---|---|---|
| All items (tested) | 2.41 s | 🟢 **72–80% lower** (3.6–5x faster) |
| cards-2s-1920x1080 | 2.41 s | 🟢 **76% lower** (4.1x faster) (tilted 9.91 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | tilted | bent |
|---|---|---|
| Wall time | 11 s | 3.26 s |
| CPU time | 13 s | 5.85 s |
| Peak memory | 1,448 MB | 1,106 MB |

Stopped after 10 of 10 runs.
The code changed since a stopped run, so this run started fresh.
```

Bent is the faster one because of the line drawn on each card: in 3D it is drawn again for every blur moment, on a drum
it is part of the card's picture. In a first version counting a bent item's blur moments took most of its time
(`renderMs=6619`, one run); a smaller grid and skipping lines that can't matter fixed that.

## Focus along a bend (BEND-2, 2026-12-31)

[`render-focus-bend.json`](../../.gg/bench/render-focus-bend.json): cards with the camera's focus on, bent and tilted,
before against after (`--panels {item} --focus on`). `UMMEA_BASE_DIR` is a copy of `2e57adf` with its own install and
the newer `render-graphics-bench.ts` copied in, so both draw the same scenes.

```
**No clear answer: after is between 31% higher and 10% lower on renderMs than before (not sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ renderMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 10 s | ❔ not sure (−31 to 10%) |
| bent | 5.77 s | 🔴 **18% higher** (before 4.9 s) |
| tilted | 15 s | ⚪ about even (before 15 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 11 s | 11 s |
| CPU time | 13 s | 13 s |
| Peak memory | 1,330 MB | 1,354 MB |

Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
```

The tilted cards, whose way of drawing did not change, are about even. The bent ones are slower, as expected: before, a bent card had one even
blur; now each pixel works out its own and the card mixes more blurred copies. That is the likely cause, not measured
on its own. The tested row covers both items
together and gives no clear answer.
