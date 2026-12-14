# Audio benchmark (AUDIO-2)

Recorded 2026-12-14 with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/stretch.json`). Output pasted as printed.

## Setup

- Machine: Intel Core i7-8700 (6 cores / 12 threads), Windows 10 Pro 19045, repo on the E: spinning drive.
- Script: `bun scripts/stretch-bench.ts` builds a 3-minute stereo 48 kHz synthetic song once in git-ignored `.gg/tmp/stretch-bench/` (three chord tones with a pulsator, a bass tone, a decaying 55 Hz kick-like pulse every 0.5 s and pink noise, all FFmpeg lavfi), decodes it outside the timing, and times `stretchAudio` at +3 semitones and x1.1 (Signalsmith Stretch, vendored WASM, one thread). Prints `BENCH stretchMs=`.
- Baseline (`--ffmpeg`): FFmpeg's `asetrate` + `aresample` + `atempo` for the same +3 st and x1.1, decode included, output discarded. It is not a like-for-like quality match (resample pitch plus a speech-grade tempo filter); it is there because the bench tool needs a second candidate and it is the cheapest route the app already ships.
- Render caches each stretched item under `<cacheDir>/stretch/`, so this cost is paid once per item and setting.

## Result

```text
bench: comparing signalsmith-wasm with ffmpeg-asetrate-atempo, up to 10 runs, seed 1
**signalsmith-wasm is 822–1,036% higher on stretchMs than ffmpeg-asetrate-atempo (sure).**

🟢 = signalsmith-wasm better · ⚪ = about even · 🔴 = signalsmith-wasm worse · ❔ = not sure. "67% less" means signalsmith-wasm needs 33 where the other needs 100.

## ⚡ stretchMs

| Item | signalsmith-wasm | vs ffmpeg-asetrate-atempo |
|---|---|---|
| All items (tested) | 5.12 s | 🔴 **822–1,036% higher** |
| song-180s-stereo-48k-+3st-x1.1 | 5.12 s | 🔴 **935% higher** (ffmpeg-asetrate-atempo 495 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-asetrate-atempo | signalsmith-wasm |
|---|---|---|
| Wall time | 632 ms | 5.56 s |
| CPU time | 750 ms | 5.71 s |
| Peak memory | 72 MB | 214 MB |

Stopped after 10 of 10 runs.
10 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```
