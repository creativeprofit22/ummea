# Export spike: raw frames into FFmpeg (SPIKE-2)

Recorded 2026-12-12. Throwaway spike: `scripts/spike-export.ts` and the spike's original `.gg/bench/export.json`. Both were retired on 2026-12-13 once the results moved into `packages/core/src/media.ts` and `apps/desktop/src/bun/ffmpeg.ts`; they live in git history. The `export.json` name was later reused for DELIVER-1's export bench; see [render.md](render.md#deliver-1-export-at-916-from-a-169-timeline).

## Setup

- Machine: Intel Core i7-8700 (6 cores / 12 threads), 24 GB RAM, GeForce GTX 1080 driver 561.17, Windows 10 Pro 19045, E: spinning drive.
- Drawing: CPU Skia via `@napi-rs/canvas` 1.2.1 (MIT), per [docs/research/render.md](../research/render.md); 3 Bun workers, frames sent back as transferred buffers, written in order to FFmpeg stdin with `drain` backpressure (at most 2 frames in flight per worker).
- Scene: supa's graphics bench (1080x1920, 30 fps, 300 frames, 8 rounded rects + 8 Arial text lines, each animating position and/or opacity with easing).
- Colour: RGBA is converted with the bt709 matrix and tagged bt709/tv (ffprobe on every output: `yuv420p,tv,bt709,bt709,bt709`).
- FFmpeg builds (fetched and hash-checked automatically by the spike at the time; now by hand with `bun scripts/bootstrap-ffmpeg.ts [8.1.2|7.1]`, into git-ignored `.gg/tools/`):

| Build                 | Archive SHA-256 (bytes)                                                        | ffmpeg.exe SHA-256                                                 | Used for               |
| --------------------- | ------------------------------------------------------------------------------ | ------------------------------------------------------------------ | ---------------------- |
| Gyan 8.1.2 essentials | `db580001caa24ac104c8cb856cd113a87b0a443f7bdf47d8c12b1d740584a2ec` (109728040) | `1326dde4c84ff1f96fe6b8916c5bed29e163e9b5dccf995f6f3db069d143ec5e` | libx264, h264_mf, VMAF |
| Gyan 7.1 essentials   | `fa7d4d7e795db0e2503f49f105f46ed5852386f0cfdd819899be3b65ebde24fc` (92100272)  | `2ce797a0f88d7f067180338fb227f7b1928ea727bd9a4d7a1d022f7c52af71a3` | h264_nvenc             |

NVENC on 8.1.2 fails on driver 561:

```text
[h264_nvenc @ 000002b28c750380] Driver does not support the required nvenc API version. Required: 13.1 Found: 12.2
[h264_nvenc @ 000002b28c750380] The minimum required Nvidia driver for nvenc is 610.00 or newer
```

NVENC on 7.1 (`ffmpeg -f lavfi -i testsrc2=s=1080x1920:r=30 -t 2 -c:v h264_nvenc -f null -`) works:

```text
frame=   60 fps=0.0 q=40.0 Lsize=N/A time=00:00:01.90 bitrate=N/A speed=3.71x
```

## Encoder probe

The retired spike ran `bun scripts/spike-export.ts --probe` (in git history before 76c5f12): a real 2 s testsrc2 encode per candidate; `--encoder auto` took the first that passed, else libx264:

```text
probe h264_nvenc (ffmpeg 7.1): ok
probe h264_mf (ffmpeg 8.1.2): ok
probe libx264 (ffmpeg 8.1.2): ok
```

## /bench: render + encode wall time

`supa-gpu-draw-recorded` is supa's recorded GPU draw-only median (13 625 ms, supa `docs/benchmarks/graphics-render.md`), echoed, not run here. It excludes encoding; the ummea numbers include drawing and encoding. `maxRuns` is 10 (bench's minimum).

```text
bench: comparing h264_nvenc with supa-gpu-draw-recorded, libx264, h264_mf, up to 10 runs, seed 1
**h264_nvenc is 71–78% lower on exportMs than supa-gpu-draw-recorded (sure). h264_nvenc is 34–56% lower on exportMs than libx264 (sure). No clear answer: h264_nvenc is between 13% higher and 19% lower on exportMs than h264_mf (not sure).**

| Item | h264_nvenc | vs supa-gpu-draw-recorded | vs libx264 | vs h264_mf |
|---|---|---|---|---|
| All items (tested) | 3.36 s | 🟢 **71–78% lower** (3.4–4.6x faster) | 🟢 **34–56% lower** (1.5–2.3x faster) | ❔ not sure (−13 to 19%) |
| bench-scene-10s | 3.36 s | 🟢 **75% lower** (4.1x faster) (supa-gpu-draw-recorded 14 s) | 🟢 **46% lower** (1.9x faster) (libx264 6.24 s) | 🟢 **3.4% lower** (h264_mf 3.48 s) |

| Reading | supa-gpu-draw-recorded | libx264 | h264_mf | h264_nvenc |
|---|---|---|---|---|
| Wall time | 23 ms | 6.52 s | 3.76 s | 3.64 s |
| CPU time | 16 ms | 51 s | 21 s | 19 s |
| Peak memory | 8.5 MB | 1,554 MB | 699 MB | 929 MB |

7 runs re-done because the machine was busy.
```

## CPU and GPU use

Printed by the script during the `--vmaf` exports (nvidia-smi sampled every 250 ms; CPU = Bun + FFmpeg CPU time / wall / 12 threads):

```text
libx264-ref: gpu mean 4.8% max 17%, encoder mean 0.0% max 0% (19 samples); cpu 69.8% of 12 cores (bun 10.3 s, ffmpeg 29.5 s)
libx264:     gpu mean 20.6% max 32%, encoder mean 0.0% max 0% (23 samples); cpu 72.4% of 12 cores (bun 9.2 s, ffmpeg 41.8 s)
h264_mf:     gpu mean 8.6% max 10%, encoder mean 9.0% max 15% (14 samples); cpu 50.1% of 12 cores (bun 10.8 s, ffmpeg 10.5 s)
h264_nvenc:  gpu mean 13.2% max 29%, encoder mean 12.8% max 17% (13 samples); cpu 51.5% of 12 cores (bun 10.6 s, ffmpeg 9.4 s)
```

Drawing (about 10 s of Bun CPU time) is now the main cost; the hardware encoders are far from busy.

## VMAF vs libx264 CRF 18 (preset medium)

`[0:v]setpts=N/(30*TB)[d];[1:v]setpts=N/(30*TB)[r];[d][r]libvmaf` on the 8.1.2 build:

```text
VMAF libx264-ref vs libx264-ref: 99.068925 (file 1501873 bytes)
VMAF libx264 vs libx264-ref: 98.494061 (file 1447124 bytes)
VMAF h264_mf vs libx264-ref: 98.869993 (file 7758474 bytes)
VMAF h264_nvenc vs libx264-ref: 98.809780 (file 5069074 bytes)
```

The reference row is a sanity check: VMAF's model scores identical input at 99.07 here, not 100.

## Frame 150 still

`--still 150` (`.gg/tmp/export/frame150.png`, looked at): text crisp, rounded corners antialiased, no banding or fringing.

## No frame files on disk

Every export prints a check and fails if anything besides its `.mp4` appears in `.gg/tmp/export/`, if FFmpeg's own TEMP folder (set to an empty folder per run) gets any file, or if a frame-sized file or folder appears in the OS temp folder. Small GUID `.tmp` files from other programs appear there all the time, so the first strict "nothing new" version failed on one of them; they are counted, not failed. Every run printed, for example:

```text
no-disk check ok: only h264_nvenc.mp4 written (ffmpeg TEMP empty; 0 small unrelated files in C:\Users\SPARTA~1\AppData\Local\Temp)
```

## Findings

- The pipe works: 300 frames drawn and encoded in 3.36 s with NVENC, against supa's 13.6 s for drawing alone.
- Encoder ladder for this PC: h264_nvenc (7.1 build) → h264_mf → libx264. NVENC and h264_mf are about even in speed; NVENC files are smaller at similar VMAF.
- NVENC on driver 561 needs the 7.1 build; 8.1.2 needs driver 610 or newer.
