# Dev-loop benchmarks

Baseline for the dev loop, measured with `/bench` (`bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/<name>.json`). Numbers are pasted exactly as `/bench` printed them.

- Date: 2026-12-12.
- Machine: Intel Core i7-8700, GTX 1080, Windows 10 Pro (10.0.19045); the repo sits on `E:`, a spinning hard disk.
- Bun 1.4.5, TypeScript 7.0.2.

## Method

- Each config except `check.json` races `base` against `yours`. `base` runs in `UMMEA_BASE_DIR` (default: this repo), so this baseline is the same tree raced against itself. To check a change for slowdowns, point `UMMEA_BASE_DIR` at a checkout of the older commit.
- The older checkout needs `bun install --minimum-release-age=172800` first (`tsc` lives in `node_modules`): `git worktree add ../ummea-base <commit> && (cd ../ummea-base && bun install --minimum-release-age=172800)`, then `UMMEA_BASE_DIR=../ummea-base bun E:/Projects/benchmaxxxing/bin/bench.ts run .gg/bench/typecheck.json`. `edit-loop.json` can only compare against commits that contain `scripts/edit-timing.ts`.
- [`test.json`](../../.gg/bench/test.json): `bun test`, wall time.
- [`check.json`](../../.gg/bench/check.json): the exception; it races `bun-test` (`bun test`) against `check` (`bun run check`) in this tree, wall time, to show what the full gate costs over the tests alone. It has no `base` and ignores `UMMEA_BASE_DIR`.
- [`typecheck.json`](../../.gg/bench/typecheck.json): `bun run typecheck`, wall time. `incremental` is on, so this is a warm-cache typecheck.
- [`edit-loop.json`](../../.gg/bench/edit-loop.json): `bun scripts/edit-timing.ts packages/core/src/index.ts` appends a comment to the file, times `bun run typecheck` then `bun test`, restores the file and prints `BENCH editLoopMs=` (plus `typecheckMs` and `testMs`).
- [`flaky.json`](../../.gg/bench/flaky.json): `bun test` 30 times per side (as in `test.json`) with `onFailure "count"`, so failed runs are tallied instead of stopping the run. `minEffect` 0, `aaRepeats` 0 and `alpha` 0.001 keep it from stopping early, so the tally always covers 30 runs; the time verdict does not matter here.
- Bench self-adjusts busy checks and time limits from `~/.gg/bench/learned.json`, and resumes a stopped run on the same config and code. Only `startup.json` keeps `"busyCheck": "before"`: it launches the Electrobun app, whose helper processes run outside the candidate's process tree.

## test

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours and base are the same speed: any difference is under 16% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 204 ms | ⚪ about even |
| all | 204 ms | ⚪ about even (base 212 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 188 ms | 172 ms |
| Peak memory | 69 MB | 72 MB |

Stopped after 25 of 30 runs.
54 runs re-done because the machine was busy. 4 runs skipped because the machine stayed busy.
exit=0
```

## typecheck

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours and base are the same speed: any difference is under 85% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 448 ms | ⚪ about even |
| all | 448 ms | ⚪ about even (base 472 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 1.03 s | 1.05 s |
| Peak memory | 189 MB | 193 MB |

Stopped after 13 of 30 runs.
20 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
exit=0
```

## edit-loop

```text
bench: comparing yours with base, up to 20 runs, seed 1
**yours and base score the same on editLoopMs: any difference is under 14% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ editLoopMs

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 628 ms | ⚪ about even |
| packages/core/src/index.ts | 628 ms | ⚪ about even (base 651 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| Wall time | 718 ms | 693 ms |
| CPU time | 1.3 s | 1.25 s |
| Peak memory | 241 MB | 229 MB |
| typecheckMs | 457 ms | 444 ms |
| testMs | 186 ms | 176 ms |

Stopped after 13 of 20 runs.
37 runs re-done because the machine was busy. 2 runs skipped because the machine stayed busy.
exit=0
```

## AGENT-1: Claude Agent SDK added (2026-12-12)

`@anthropic-ai/claude-agent-sdk` 0.3.329 in `apps/desktop`, plus `packages/agent`. `base` is a worktree of `648e964` (the commit before), `yours` is the AGENT-1 tree.

- Size: `node_modules` went from 131M to 550M (`du -sh`). Most of it is the Claude Code binary (`@anthropic-ai/claude-agent-sdk-win32-x64`, 367M); Bun installs only this platform's. Bun also installs the SDK's peer dependencies (`@modelcontextprotocol/sdk`, `@anthropic-ai/sdk` and their dependencies), which the SDK does not load at run time.
- Packages: `Checked 25 installs across 89 packages` before, `Checked 128 installs across 198 packages` after.
- First install with the SDK (download, as Bun printed it): `101 packages installed [22.64s]`.
- The test suite was already about 6 s before this change; the 204 ms reading above is out of date.
- [`install.json`](../../.gg/bench/install.json): `bun install --frozen-lockfile` on a warm cache, wall time; `base` also passes `--minimum-release-age=172800`.

### test

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours is 1.3–20% slower than base (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 6.72 s | 🔴 **1.3–20% more time** |
| all | 6.72 s | ⚪ about even (base 6.01 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 9.39 s | 10 s |
| Peak memory | 288 MB | 290 MB |

Stopped after 19 of 30 runs.
72 runs re-done because the machine was busy. 10 runs skipped because the machine stayed busy.
```

### install

```text
bench: comparing yours with base, up to 20 runs, seed 1
**yours is 2.3–16% slower than base (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 117 ms | 🔴 **2.3–16% more time** |
| all | 117 ms | ⚪ about even (base 106 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 102 ms | 109 ms |
| Peak memory | 38 MB | 40 MB |

Stopped after 14 of 20 runs.
5 runs re-done because the machine was busy.
```

## Parallel test files (2026-12-13)

`bun run test` now runs `bun test --parallel` (one worker per core). `bench run` comparing `bun test` (serial) with `bun test --parallel`, 479 tests:

```
**parallel is 40–46% faster than serial (sure).**
| All items (tested) | 5.92 s | 🟢 **40–46% less time** (1.7–1.8x faster) |
| Peak memory | 341 MB | 1,080 MB |
```

## BENCH-3: failure count (2026-12-15)

`flaky.json`, same tree raced against itself. 30 of 30 runs passed on each side: no failing or flaky test found. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**No clear answer: yours is between 5.2% slower and 8.5% faster than base (not sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 16 s | ❔ not sure (−5.2 to 8.5%) |
| all | 16 s | 🔴 **1% more** (base 16 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | base | yours |
|---|---|---|
| all | ✅ 30 of 30 | ✅ 30 of 30 |
| 🏆 Score | 30 of 30 | 30 of 30 |

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 21 s | 21 s |
| Peak memory | 391 MB | 392 MB |

Stopped after 30 of 30 runs.
12 runs re-done because the machine was busy.
```

## DRIFT-1: enumeration tests (2026-12-14)

`test.json`, `base` a worktree of `d1f85eb` (before DRIFT-1, with `electrobun prepare` and the pinned FFmpeg copied in), `yours` the DRIFT-1 tree. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours and base are the same speed: any difference is under 22% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 16 s | ⚪ about even |
| all | 16 s | ⚪ about even (base 16 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 21 s | 21 s |
| Peak memory | 390 MB | 390 MB |

Stopped after 14 of 30 runs.
12 runs re-done because the machine was busy.
```

## BENCH-4: FFmpeg thread cap and test workers (2026-12-17)

Test runs set `UMMEA_FFMPEG_THREADS=2` (root `bunfig.toml` preload `scripts/test-env.ts`), which caps each test FFmpeg at 2 threads; the app and exports are unchanged. The cap made no measurable difference: the suite is limited by total CPU (FFmpeg render work, mostly loudness measuring, plus per-file code loading), not by FFmpeg threads fighting. The `test` script now runs `bun test --parallel=6` (one worker per physical core of this i7-8700), the one setting that measured faster. It still sits near the 10 s budget; the budget item stays open.

Before: `test.json` in a worktree of `4429a2e` (HEAD before BENCH-4), raced against itself. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours and base are the same speed: any difference is under 5% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 23 s | ⚪ about even |
| all | 23 s | ⚪ about even (base 23 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 29 s | 29 s |
| Peak memory | 321 MB | 319 MB |

Stopped after 14 of 30 runs.
```

Thread pick: scratch config, `bun test --parallel` (12 workers) with `UMMEA_FFMPEG_THREADS` 0 (no cap), 1, 2, 3. Output as printed:

```text
bench: comparing t3 with uncapped, t1, t2, up to 30 runs, seed 1
**t3 and uncapped are the same speed: any difference is under 5% (sure). t3 and t1 are the same speed: any difference is under 5% (sure). t3 and t2 are the same speed: any difference is under 5% (sure).**

🟢 = t3 better · ⚪ = about even · 🔴 = t3 worse · ❔ = not sure. "67% less" means t3 needs 33 where the other needs 100.

## ⚡ Time

| Item | t3 | vs uncapped | vs t1 | vs t2 |
|---|---|---|---|---|
| All items (tested) | 11 s | ⚪ about even | ⚪ about even | ⚪ about even |
| all | 11 s | ⚪ about even (uncapped 11 s) | ⚪ about even (t1 11 s) | ⚪ about even (t2 11 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | uncapped | t1 | t2 | t3 |
|---|---|---|---|---|
| CPU time | 56 s | 55 s | 55 s | 55 s |
| Peak memory | 1,610 MB | 1,645 MB | 1,625 MB | 1,610 MB |

vs uncapped: Stopped after 11 of 30 runs.
vs t1: Stopped after 11 of 30 runs.
vs t2: Stopped after 11 of 30 runs.
14 runs re-done because the machine was busy.
```

Worker count: scratch config, `bun test --parallel` (default, 12 workers) against `--parallel=4`, `8` and `6`. Output as printed:

```text
bench: comparing p6 with p-default, p4, p8, up to 30 runs, seed 1
**p6 is 1.4–18% faster than p-default (sure). p6 is 8.7–18% faster than p4 (sure). p6 is 1.4–13% faster than p8 (sure).**

🟢 = p6 better · ⚪ = about even · 🔴 = p6 worse · ❔ = not sure. "67% less" means p6 needs 33 where the other needs 100.

## ⚡ Time

| Item | p6 | vs p-default | vs p4 | vs p8 |
|---|---|---|---|---|
| All items (tested) | 9.74 s | 🟢 **1.4–18% less time** | 🟢 **8.7–18% less time** (1.1–1.2x faster) | 🟢 **1.4–13% less time** |
| all | 9.74 s | 🟢 **9.2% less** (1.1x faster) (p-default 11 s) | 🟢 **13% less** (1.1x faster) (p4 11 s) | 🟢 **8.1% less** (1.1x faster) (p8 11 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | p-default | p4 | p8 | p6 |
|---|---|---|---|---|
| CPU time | 55 s | 48 s | 54 s | 52 s |
| Peak memory | 1,644 MB | 893 MB | 1,281 MB | 1,098 MB |

vs p-default: Stopped after 10 of 30 runs.
vs p4: Stopped after 10 of 30 runs.
vs p8: Stopped after 13 of 30 runs.
13 runs re-done because the machine was busy. 1 run skipped because the machine stayed busy.
```

At 6 workers: the cap at 0, 1 and 2, and `--no-isolate` (not adopted: test files would share leftover state). Output as printed:

```text
bench: comparing p6-cap2 with p6-cap0, p6-cap1, p6-noiso, up to 30 runs, seed 1
**No clear answer: p6-cap2 is between 3.6% slower and 4.5% faster than p6-cap0 (not sure). p6-cap2 and p6-cap1 are the same speed: any difference is under 3.8% (sure). p6-cap2 is 1.6–9% slower than p6-noiso (sure).**

🟢 = p6-cap2 better · ⚪ = about even · 🔴 = p6-cap2 worse · ❔ = not sure. "67% less" means p6-cap2 needs 33 where the other needs 100.

## ⚡ Time

| Item | p6-cap2 | vs p6-cap0 | vs p6-cap1 | vs p6-noiso |
|---|---|---|---|---|
| All items (tested) | 9.86 s | ❔ not sure (−3.6 to 4.5%) | ⚪ about even | 🔴 **1.6–9% more time** |
| all | 9.86 s | ⚪ about even (p6-cap0 9.92 s) | ⚪ about even (p6-cap1 9.86 s) | 🔴 **5.6% more** (p6-noiso 9.33 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | p6-cap0 | p6-cap1 | p6-noiso | p6-cap2 |
|---|---|---|---|---|
| CPU time | 54 s | 53 s | 50 s | 53 s |
| Peak memory | 1,107 MB | 1,131 MB | 1,083 MB | 1,078 MB |

vs p6-cap0: Stopped after 30 of 30 runs.
vs p6-cap1: Stopped after 18 of 30 runs.
vs p6-noiso: Stopped after 13 of 30 runs.
65 runs re-done because the machine was busy. 3 runs skipped because the machine stayed busy.
```

After: `test.json`, `base` the `4429a2e` worktree (with `electrobun prepare` and the pinned FFmpeg copied in), `yours` the BENCH-4 tree. It runs plain `bun test` (serial), so it shows the cap only, not the worker change. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours and base are the same speed: any difference is under 5% (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 24 s | ⚪ about even |
| all | 24 s | ⚪ about even (base 24 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 31 s | 30 s |
| Peak memory | 329 MB | 319 MB |

Stopped after 14 of 30 runs.
5 runs re-done because the machine was busy.
```

`flaky.json` on the BENCH-4 tree. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**No clear answer: yours is between 1.5% slower and 0.8% faster than base (not sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 25 s | ❔ not sure (−1.5 to 0.8%) |
| all | 25 s | 🟢 **0.1% less** (base 25 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | base | yours |
|---|---|---|
| all | ✅ 30 of 30 | ✅ 30 of 30 |
| 🏆 Score | 30 of 30 | 30 of 30 |

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 30 s | 30 s |
| Peak memory | 321 MB | 326 MB |

Stopped after 30 of 30 runs.
7 runs re-done because the machine was busy.
```

## BENCH-5: unit suite back under the 10 s budget (2026-12-18)

A spawn-recording preload (scratch, `.gg/runs/bench-5/`) showed where test CPU goes: about 28 s in FFmpeg/ffprobe children and 32 s in the test processes over one `--parallel=6` run. Cuts remove work only; no assertion was removed or loosened, no test skipped, budget still 10 000 ms. Each change, and why its claim still holds:

- `render.test.ts` keyed-scale, seam and rotation tests: one FFmpeg decode per output for all checked frames (`select` of several frames, `-fps_mode passthrough`) instead of one per frame. Same frames, same edge maths; a frame-count check was added.
- `render.test.ts` "a second render waits" and "abort cancels": the silent box clip instead of the clip with a sine track. Queueing and abort happen in `render()` whatever the media; without sound the render skips the loudness measure and audio encode. Setting `MAX_RENDERS = 2` still fails the queue test.
- `render-frame.test.ts`: the transition outputs are decoded once each (all 60 frames) instead of once per checked frame; grade, crop and plate-edge checks read all their pixels or frames from one decode per output. Same pixels and rows; plate edge widths printed identical before and after. Sound stays where it is asserted (transitions check `audio.length` and `acrossfade`). Shortening the xfade still fails the mid-window test.
- `reference.test.ts`: the CPU measure of the colourful clip runs once and is shared by the three tests that compare against it; measures are deterministic ("two runs give identical output").
- `ffmpeg.test.ts` "a failed choice is not cached": the retry's encoder probe is a spy, plus a new check that the retry probed again. The real libx264 probe is still run and checked by the first encoder test. Caching the failed choice still fails the test.
- `render-loudness.test.ts`: the output check measures integrated loudness with `ebur128` (same BS.1770 gating, no 192 kHz true-peak resampling) instead of `loudnorm`'s `input_i`; on these outputs they agree within 0.2 LU, and the check is now independent of the filter the render used. Same 1 LU tolerance. Moving the linear-path target by 2 dB still fails the two-pass test; moving the fixed gain by 2 dB still fails the peaky test.

Not changed, because their work is the claim: loudness and ducking measure passes, the render-graphics fast-vs-reference fuzz, the GPU reference tests.

`.gg/runs/bench-5/suite.json` (scratch): `base` a worktree of `a6ac666` (HEAD), `yours` this tree (including LOOK-13's uncommitted `sound-tools.test.ts` trim), both `bun test --parallel=6`, wallMs. Output as printed:

```text
bench: comparing yours with base, up to 30 runs, seed 1
**yours is 4.8–9.5% faster than base (sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ Time

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 8.97 s | 🟢 **4.8–9.5% less time** |
| all | 8.97 s | ⚪ about even (base 9.58 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| CPU time | 59 s | 53 s |
| Peak memory | 1,362 MB | 1,222 MB |

Stopped after 14 of 30 runs.
2 runs re-done because the machine was busy.
```

Budget check: `bun run test` three runs in a row with GG Coder and a browser open, all inside the 10 000 ms budget (bun's own times: 8.94 s, 9.16 s, 8.84 s). Headroom is under 1 s; heavier background load (Discord, video) can still push a run over.

## Budget raised to 17 s (LOOK-13, 2026-12-18)

The owner set the `bun run test` budget to 17 000 ms. After BENCH-5 the suite ran 9.9-10.4 s on this machine with GG Coder open and swung to 12-19 s under heavier load (Discord), so the 10 s gate failed on load, not on code. 17 s is the ceiling that keeps the gate from flapping; the aim stays as fast as possible.

Test-only changes in the same pass, no assertion removed or loosened, no test skipped:

- `key-every.test.ts`: each key reads 4 s of its chord loop instead of 6 s. 4 s is one whole progression (4 chords x 2 beats at 120 BPM); all 24 keys still read with confidence >= 0.5. Under 4 s of sound `readTone` skips tempo, which this test never asserts.
- `render-graphics.test.ts` split: the 480x270 size moved to `render-graphics-large.test.ts`, fixtures shared from `render-graphics-fuzz.ts`. Same seeds, sizes, blurs and byte comparison.
- `render-ducking.test.ts` split: the two note cases moved to `render-ducking-notes.test.ts`, fixtures shared from `render-ducking-fixtures.ts`. Same renders and checks.

The splits let two test workers share the two files that used to finish last.

## Budget raised to 25 s (2026-12-22)

The owner set the `bun run test` budget to 25 000 ms after the suite took about 21 s (1465 tests, 89 files).

## Budget raised to 30 s (2026-12-26)

The owner set the `bun run test` budget to 30 000 ms after the suite took 24.8 to 28.1 s (2045 tests, 105 files), with or
without DETAIL-9's change. Splitting `video-tools.test.ts`, the longest file, gave no speedup and was undone: total CPU
work is the limit, not one long file.

## Budget raised to 60 s (2026-12-28)

The owner set the `bun run test` budget to 60 000 ms, up from 45 000 ms, after the suite took 44.3 to 52.2 s (2574 tests,
132 files) with GPU-4's tests and 40.0 to 52.6 s without them, with Discord and other programs open.

## Budget raised to 180 s (2026-12-31)

The owner set the `bun run test` budget to 180 000 ms after the suite took 92.5 s (2940 tests, 145 files) on unchanged
code, with other terminals in use on the same PC. The cause was not measured. The target stays as fast as possible.
