# Desktop shell (SPIKE-1)

Electrobun shell on Windows 10: typed RPC, a React 19 view playing a local H.264 MP4, a WebGPU window. Date: 2026-12-12.

The WebGPU window (`GpuWindow`) and `win.bundleWGPU` were removed on 2026-12-13 once the spike was done; they live in git history. The build now ships only `bundleCEF: false`.

## Setup

- Machine: Intel Core i7-8700, GTX 1080, Windows 10 Pro (10.0.19045), repo on a spinning hard disk.
- Electrobun 2.0.8 (Hutch 0.31.0), the newest stable; supah-crm runs 2.0.6. 2.0.6 already had WebGPU, so 2.0.8 isn't needed for it; it just worked here, so no fallback.
- React / react-dom 19.3.1, Bun 1.4.5, WebView2 runtime 158.0.4370.61, `bundleCEF: false`, `win.bundleWGPU: true` (ships `webgpu_dawn.dll`).
- Fixture `apps/desktop/assets/sample.mp4` (H.264 Constrained Baseline, 320x180, 2 s, 65 KB), made with ffmpeg 8.1.2:
  `ffmpeg -f lavfi -i testsrc2=size=320x180:rate=30 -t 2 -c:v libx264 -profile:v baseline -pix_fmt yuv420p -movflags +faststart -bitexact -fflags +bitexact apps/desktop/assets/sample.mp4`

## Results

- Video: plays from `views://main/sample.mp4` and loops (so seeking back works). The loopback-server fallback wasn't needed. CSP `media-src 'self' views:`.
- WebGPU: `GpuWindow` + `webgpu.utils.createCanvasShim` + Dawn device on D3D12; the clear colour animates (two drivah screenshots differ). The adapter name logs as `unknown`: Electrobun's adapter leaves `adapter.info` empty on every platform.
- First manual launch after the build, from `main.log`:

```text
window opened in 217 ms
webgpu ready adapter=unknown in 2576 ms
window ready in 2959 ms (view 1290 ms)
video ok
```

## Startup

`apps/desktop/scripts/startup.ts` launches the built `launcher.exe` with `UMMEA_READY_FILE` and `UMMEA_TOOLS_DIR` set to the repo's `.gg/tools` (so the bench never downloads FFmpeg into userData); the app writes the time it got `viewReady` (video loaded) and quits; the script prints `BENCH startupMs=<launch → ready>`. Config: [`startup.json`](../../.gg/bench/startup.json). Build first: `cd apps/desktop && bunx electrobun build --env=dev`.

`/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/startup.json`, benchmaxxxing ddf6d9a). The config sets `"busyCheck": "before"`: the app's WebView2 and GPU processes sit outside the timed command's process tree, so the default during-run busy check skipped every run. Both candidates run the same build here (no base change yet), so "about even" is expected. Output as printed:

```text
bench: comparing yours with base, up to 15 runs, seed 1
**yours and base score the same on startupMs: any difference is under 16% (sure).**

## ⚡ startupMs

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 603 ms | ⚪ about even |
| main-window | 603 ms | ⚪ about even (base 587 ms) |

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| Wall time | 748 ms | 773 ms |
| CPU time | 2.27 s | 2.31 s |
| Peak memory | 469 MB | 476 MB |

Stopped after 13 of 15 runs.
14 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```

The first launch after a fresh build is much slower: the startup script alone printed `BENCH startupMs=6881` (not a `/bench` result).

## LOOK-1 rerun (bundled fonts)

Base is a worktree of `b93edf1` (Liberation Sans only), built with `bunx electrobun build --env=dev`, passed in with `UMMEA_BASE_DIR`; yours ships the seven OFL families. Fonts load on the first render, not at startup, so no change was expected. Output as printed:

```text
bench: comparing yours with base, up to 15 runs, seed 1
**yours and base score the same on startupMs: any difference is under 17% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ startupMs

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 707 ms | ⚪ about even |
| main-window | 707 ms | ⚪ about even (base 716 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| Wall time | 825 ms | 822 ms |
| CPU time | 2.92 s | 2.91 s |
| Peak memory | 458 MB | 458 MB |

Stopped after 14 of 15 runs.
22 runs re-done because the machine was busy.
```

## Windows 10 vs Windows 11

Nothing behaved differently from the docs. Electrobun's compatibility page lists Windows x64 with WebView2 without a version split, and its WebGPU page has no Windows-11-only step; everything above ran on Windows 10 as documented.
