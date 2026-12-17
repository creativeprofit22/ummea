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
- `timeoutFactor` is 20 in every config except `check.json` (bench's default of 5) because, with bench's default of 5, a slow spinning-disk run went past the time limit and all three first runs ended with "No answer" (exit 1).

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
