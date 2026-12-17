# Audio benchmarks (AUDIO-2, AUDIO-3)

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

## AUDIO-3: music analysis

Recorded 2026-12-14 with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/audio-analysis.json`). Output pasted as printed.

- Script: `bun scripts/audio-analysis-bench.ts` reads the same 3-minute song as the stretch bench (`.gg/tmp/stretch-bench/song.wav`, built the same way if missing) and times `analyseMusic`: one FFmpeg decode to mono f32 at 44.1 kHz and 22.05 kHz, then key and tempo (first 120 s), SuperFlux onsets and Foote sections in TypeScript, one thread. Prints `BENCH analysisMs=`.
- Baseline (`--ffmpeg`): the same two-output decode alone, so the gap is the analysis cost.
- The result is cached per source digest (`music-tone-v1-superflux-v1-foote-v1-music-v1-ffmpeg-<build>.json`, keyed by detector, pipeline and FFmpeg build versions), so this is paid once per source.
- The synthetic song reads as noise (its pink-noise bed keeps the spectral-peak share under 0.4), so its key and tempo steps stop early; onsets and sections run in full.
- supa recorded no speed number for its Rust `audio-analysis` crate, so there is no Rust comparison.

```text
bench: comparing ts-music-analysis with ffmpeg-decode-only, up to 10 runs, seed 1
**ts-music-analysis is 1,328–1,563% higher on analysisMs than ffmpeg-decode-only (sure).**

🟢 = ts-music-analysis better · ⚪ = about even · 🔴 = ts-music-analysis worse · ❔ = not sure. "67% less" means ts-music-analysis needs 33 where the other needs 100.

## ⚡ analysisMs

| Item | ts-music-analysis | vs ffmpeg-decode-only |
|---|---|---|
| All items (tested) | 2 s | 🔴 **1,328–1,563% higher** |
| song-180s-stereo-48k | 2 s | 🔴 **1,453% higher** (ffmpeg-decode-only 129 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-decode-only | ts-music-analysis |
|---|---|---|
| Wall time | 238 ms | 2.12 s |
| CPU time | 438 ms | 2.57 s |
| Peak memory | 75 MB | 152 MB |

Stopped after 10 of 10 runs.
```

## AUDIO-4: beat tracking

Recorded 2026-12-14 with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/beats.json`). Output pasted as printed.

- Script: `bun scripts/beats-bench.ts --device cpu|cuda` reads the 3-minute song from the stretch bench (`.gg/tmp/stretch-bench/song.wav`) and times `detectBeats`: one FFmpeg decode to a 22.05 kHz mono 16-bit WAV, then the pinned `supa-beat-detect` runner (Beat This! final0, models loaded every run as in the app). Prints `BENCH beatsMs=`.
- CUDA uses the pack from `bun scripts/bootstrap-beats.ts --cuda`; the app falls back to CPU without it.
- Cached per source digest (`beats-rs-1.1.0-<runner hash>.json`), so this is paid once per source; CPU and CUDA give the same beats (supa's parity runs), so the device is not in the key.
- Both devices found 361 beats at 120 BPM on this song.

```text
bench: comparing beat-this-cuda with beat-this-cpu, up to 10 runs, seed 1
**beat-this-cuda is 63–73% lower on beatsMs than beat-this-cpu (sure).**

🟢 = beat-this-cuda better · ⚪ = about even · 🔴 = beat-this-cuda worse · ❔ = not sure. "67% less" means beat-this-cuda needs 33 where the other needs 100.

## ⚡ beatsMs

| Item | beat-this-cuda | vs beat-this-cpu |
|---|---|---|
| All items (tested) | 3.52 s | 🟢 **63–73% lower** (2.7–3.7x faster) |
| song-180s-stereo-48k | 3.52 s | 🟢 **69% lower** (3.2x faster) (beat-this-cpu 11 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | beat-this-cpu | beat-this-cuda |
|---|---|---|
| Wall time | 11 s | 3.62 s |
| CPU time | 43 s | 4.36 s |
| Peak memory | 553 MB | 711 MB |

Stopped after 10 of 10 runs.
2 runs re-done because the machine was busy.
```
