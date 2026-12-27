# Element detail: analysis time (DETAIL-1)

`bench run .gg/bench/reference-template.json`: the template reference (59.4 s, 1920x1080), measured with
(`elements`) and without (`plain`) the elements and camera pass. 2026-12-22, as printed:

> **elements is 92–109% higher on referenceMs than plain (sure).**

| Item                   | elements | vs plain                          |
| ---------------------- | -------- | --------------------------------- |
| All items (tested)     | 4.91 s   | 🔴 **92–109% higher**             |
| template-59s-1920x1080 | 4.91 s   | 🔴 **101% higher** (plain 2.44 s) |

| Reading     | plain  | elements |
| ----------- | ------ | -------- |
| Wall time   | 2.64 s | 5.11 s   |
| CPU time    | 2.13 s | 24 s     |
| Peak memory | 248 MB | 382 MB   |

Before this phase, [detail.md](../research/detail.md) recorded 3.47 s for `elements` on the same file.
The result is cached per reference, and only runs when elements are asked for.

## Draft side (DETAIL-2)

`bench run .gg/bench/detail-diff.json`: `elements` is the reference measure as above; `draft-side` is
what `compare_reference` with `elements: true` adds (draft elements pass, notes, four strips), with
the reference file standing in for the draft. 2026-12-22, as printed:

> **draft-side is 16–53% higher on referenceMs than elements (sure).**

| Item      | draft-side | vs elements          |
| --------- | ---------- | -------------------- |
| All items | 7.72 s     | 🔴 **16–53% higher** |

| Reading     | elements | draft-side |
| ----------- | -------- | ---------- |
| Wall time   | 5.88 s   | 14 s       |
| CPU time    | 25 s     | 58 s       |
| Peak memory | 371 MB   | 676 MB     |

The `draft-side` wall, CPU and memory readings include measuring the reference first.
Rendering the four strips at once was tried: 6.51 s, but 2,389 MB peak, so they run one at a time.

## Small shapes and spring-back (DETAIL-3)

`bench run .gg/bench/reference-template.json` and `.gg/bench/detail-diff.json`, 2026-12-22, before and
after the change, as printed. Peak memory did not rise.

`reference-template.json`, before:

> **elements is 44–80% higher on referenceMs than plain (sure).**

| Item                   | elements | vs plain                         |
| ---------------------- | -------- | -------------------------------- |
| All items (tested)     | 3.93 s   | 🔴 **44–80% higher**             |
| template-59s-1920x1080 | 3.93 s   | 🔴 **66% higher** (plain 2.36 s) |

| Reading     | plain  | elements |
| ----------- | ------ | -------- |
| Wall time   | 2.54 s | 4.09 s   |
| CPU time    | 1.41 s | 23 s     |
| Peak memory | 239 MB | 372 MB   |

`reference-template.json`, after:

> **elements is 52–63% higher on referenceMs than plain (sure).**

| Item                   | elements | vs plain                         |
| ---------------------- | -------- | -------------------------------- |
| All items (tested)     | 3.77 s   | 🔴 **52–63% higher**             |
| template-59s-1920x1080 | 3.77 s   | 🔴 **59% higher** (plain 2.37 s) |

| Reading     | plain  | elements |
| ----------- | ------ | -------- |
| Wall time   | 2.52 s | 3.92 s   |
| CPU time    | 1.47 s | 23 s     |
| Peak memory | 239 MB | 373 MB   |

`detail-diff.json`, before:

> **draft-side is 24–60% higher on referenceMs than elements (sure).**

| Item                   | draft-side | vs elements                         |
| ---------------------- | ---------- | ----------------------------------- |
| All items (tested)     | 5.34 s     | 🔴 **24–60% higher**                |
| template-59s-1920x1080 | 5.34 s     | 🔴 **36% higher** (elements 3.92 s) |

| Reading     | elements | draft-side |
| ----------- | -------- | ---------- |
| Wall time   | 4.07 s   | 9.29 s     |
| CPU time    | 23 s     | 55 s       |
| Peak memory | 373 MB   | 684 MB     |

`detail-diff.json`, after:

> **draft-side is 27–51% higher on referenceMs than elements (sure).**

| Item                   | draft-side | vs elements                         |
| ---------------------- | ---------- | ----------------------------------- |
| All items (tested)     | 5.46 s     | 🔴 **27–51% higher**                |
| template-59s-1920x1080 | 5.46 s     | 🔴 **42% higher** (elements 3.86 s) |

| Reading     | elements | draft-side |
| ----------- | -------- | ---------- |
| Wall time   | 4.01 s   | 9.5 s      |
| CPU time    | 23 s     | 54 s       |
| Peak memory | 373 MB   | 678 MB     |

## One note per shape (DETAIL-4)

`bench run .gg/bench/detail-diff.json`, 2026-12-22, before and after the change, as printed. Only the
note text is filtered; no frame work changed. The first run after read 690 MB peak for `draft-side`
against 677 MB before, so it was run again (679 MB); both are below.

Before:

```text
bench: comparing draft-side with elements, up to 10 runs, seed 1
**draft-side is 24–62% higher on referenceMs than elements (sure).**

🟢 = draft-side better · ⚪ = about even · 🔴 = draft-side worse · ❔ = not sure. "67% less" means draft-side needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | draft-side | vs elements |
|---|---|---|
| All items (tested) | 5.97 s | 🔴 **24–62% higher** |
| template-59s-1920x1080 | 5.97 s | 🔴 **47% higher** (elements 4.07 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | elements | draft-side |
|---|---|---|
| Wall time | 4.22 s | 10 s |
| CPU time | 26 s | 60 s |
| Peak memory | 372 MB | 677 MB |

Stopped after 10 of 10 runs.
```

After:

```text
bench: comparing draft-side with elements, up to 10 runs, seed 1
**draft-side is 37–49% higher on referenceMs than elements (sure).**

🟢 = draft-side better · ⚪ = about even · 🔴 = draft-side worse · ❔ = not sure. "67% less" means draft-side needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | draft-side | vs elements |
|---|---|---|
| All items (tested) | 6.06 s | 🔴 **37–49% higher** |
| template-59s-1920x1080 | 6.06 s | 🔴 **42% higher** (elements 4.26 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | elements | draft-side |
|---|---|---|
| Wall time | 4.42 s | 11 s |
| CPU time | 25 s | 58 s |
| Peak memory | 373 MB | 690 MB |

Stopped after 10 of 10 runs.
9 runs re-done because the machine was busy.
```

After, second run:

```text
bench: comparing draft-side with elements, up to 10 runs, seed 1
**draft-side is 13–76% higher on referenceMs than elements (sure).**

🟢 = draft-side better · ⚪ = about even · 🔴 = draft-side worse · ❔ = not sure. "67% less" means draft-side needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | draft-side | vs elements |
|---|---|---|
| All items (tested) | 6.06 s | 🔴 **13–76% higher** |
| template-59s-1920x1080 | 6.06 s | 🔴 **34% higher** (elements 4.52 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | elements | draft-side |
|---|---|---|
| Wall time | 4.71 s | 11 s |
| CPU time | 25 s | 58 s |
| Peak memory | 373 MB | 679 MB |

Stopped after 10 of 10 runs.
5 runs re-done because the machine was busy.
```

## Faint shapes (DETAIL-6)

2026-12-24, before and after `draft_look` learned to list shapes seen only by a shadow or line. Compare the
`reference-elements` and `elements` rows across the two runs; the tool only tests candidates within one run.
The first clip is mostly test patterns, and shots that are not flat are skipped, so it shows little of the cost.
The template is flat graphics, so it shows the cost on the kind of clip this is for. The reading is cached
per clip.

`bench run .gg/bench/reference.json`, before:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 105–176% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 91–155% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 6.3 s | 🔴 **105–176% higher** | 🔴 **91–155% higher** |
| reference-60s-1920x1080 | 6.3 s | 🔴 **143% higher** (ffmpeg-pass 2.59 s) | 🔴 **126% higher** (reference 2.79 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.74 s | 2.93 s | 6.44 s |
| CPU time | 1.57 s | 1.95 s | 28 s |
| Peak memory | 237 MB | 236 MB | 374 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
16 runs re-done because the machine was busy. 1 run taken on a busy machine was kept because its re-runs ran out.
```

After:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 131–176% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 116–150% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 6.58 s | 🔴 **131–176% higher** | 🔴 **116–150% higher** |
| reference-60s-1920x1080 | 6.58 s | 🔴 **153% higher** (ffmpeg-pass 2.6 s) | 🔴 **134% higher** (reference 2.81 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.74 s | 2.95 s | 6.74 s |
| CPU time | 1.87 s | 2.3 s | 29 s |
| Peak memory | 237 MB | 237 MB | 374 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
24 runs re-done because the machine was busy.
```

`bench run .gg/bench/reference-template.json`, before:

```text
bench: comparing elements with plain, up to 10 runs, seed 1
**elements is 42–221% higher on referenceMs than plain (sure).**

🟢 = elements better · ⚪ = about even · 🔴 = elements worse · ❔ = not sure. "67% less" means elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | elements | vs plain |
|---|---|---|
| All items (tested) | 5.27 s | 🔴 **42–221% higher** |
| template-59s-1920x1080 | 5.27 s | 🔴 **116% higher** (plain 2.44 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | plain | elements |
|---|---|---|
| Wall time | 2.63 s | 5.48 s |
| CPU time | 1.84 s | 25 s |
| Peak memory | 239 MB | 372 MB |

Stopped after 10 of 10 runs.
9 runs re-done because the machine was busy. 1 run taken on a busy machine was kept because its re-runs ran out.
```

After:

```text
bench: comparing elements with plain, up to 10 runs, seed 1
**elements is 214–249% higher on referenceMs than plain (sure).**

🟢 = elements better · ⚪ = about even · 🔴 = elements worse · ❔ = not sure. "67% less" means elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | elements | vs plain |
|---|---|---|
| All items (tested) | 8.07 s | 🔴 **214–249% higher** |
| template-59s-1920x1080 | 8.07 s | 🔴 **227% higher** (plain 2.47 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | plain | elements |
|---|---|---|
| Wall time | 2.68 s | 8.28 s |
| CPU time | 2.02 s | 29 s |
| Peak memory | 239 MB | 372 MB |

Stopped after 10 of 10 runs.
5 runs re-done because the machine was busy.
```

## Reading a range closely (DETAIL-7)

`bench run .gg/bench/detail-range.json`, 2026-12-25: a 0.3 s range (7.44-7.74 s) of study clip 15, 1920x1080, with the
whole-film reading already cached. `before` filters the cached shapes, as `draft_look` did; `after` decodes and measures
the stretch again. The rise is the price of the finer reading; the result is not cached. It was expected to take under 5
minutes and took about 10, because other programs kept the machine busy.

```text
bench: comparing after with before, up to 10 runs, seed 1
**after is 6,700–25,734% higher on rangeMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ rangeMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 288 ms | 🔴 **6,700–25,734% higher** |
| taste-15-7.44-7.74s | 288 ms | 🔴 **15,906% higher** (before 1.8 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 195 ms | 490 ms |
| CPU time | 297 ms | 984 ms |
| Peak memory | 69 MB | 187 MB |

Stopped after 10 of 10 runs.
73 runs re-done because the machine was busy. 18 runs taken on a busy machine were kept because their re-runs ran out.
```

## Comparing every frame (DETAIL-8)

`bench run .gg/bench/reference-compare.json`, 2026-12-25, before and after `compare_reference` learned to look at every
frame instead of the middle one. The two runs cannot be set against each other: during the second the PC was busy, and
`reference-read`, which did not change, slowed down too. A repeat on the final code gave no answer (too noisy), so the
second run is from just before the last small speed-up.

Before:

```text
bench: comparing compare with reference-read, up to 10 runs, seed 1
**compare is 33–80% higher on referenceMs than reference-read (sure).**

🟢 = compare better · ⚪ = about even · 🔴 = compare worse · ❔ = not sure. "67% less" means compare needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | compare | vs reference-read |
|---|---|---|
| All items (tested) | 4.02 s | 🔴 **33–80% higher** |
| reference-60s-1920x1080 | 4.02 s | 🔴 **59% higher** (reference-read 2.54 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference-read | compare |
|---|---|---|
| Wall time | 2.67 s | 6.79 s |
| CPU time | 21 s | 55 s |
| Peak memory | 194 MB | 330 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

After:

```text
bench: comparing compare with reference-read, up to 10 runs, seed 1
**compare is 41–126% higher on referenceMs than reference-read (sure).**

🟢 = compare better · ⚪ = about even · 🔴 = compare worse · ❔ = not sure. "67% less" means compare needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | compare | vs reference-read |
|---|---|---|
| All items (tested) | 6.18 s | 🔴 **41–126% higher** |
| reference-60s-1920x1080 | 6.18 s | 🔴 **80% higher** (reference-read 3.43 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference-read | compare |
|---|---|---|
| Wall time | 3.56 s | 9.74 s |
| CPU time | 25 s | 65 s |
| Peak memory | 194 MB | 325 MB |

Stopped after 10 of 10 runs.
9 runs re-done because the machine was busy.
```

So the changed part was timed alone, old against new in one run on the final code: the same 60 s video with its frames
already decoded (scratch config, not kept). Decoding did not change.

```text
bench: comparing after with before, up to 10 runs, seed 1
**after is 219–240% higher on mathsMs than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ mathsMs

| Item | after | vs before |
|---|---|---|
| All items (tested) | 251 ms | 🔴 **219–240% higher** |
| reference-60s-1920x1080 | 251 ms | 🔴 **227% higher** (before 77 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 700 ms | 1.95 s |
| CPU time | 766 ms | 2.04 s |
| Peak memory | 229 MB | 229 MB |

Stopped after 10 of 10 runs.
```

## Sharp or blurred motion (LOOK-25)

The bench `.gg/bench/reference.json` before and after. Only `reference-elements` runs the new code. In a separate run
of the same command the log read `reference edges sharp: 11 moves in 8 windows, 2977 ms`, so the bench clip does exercise it.

Before:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 90–208% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 88–191% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 6.63 s | 🔴 **90–208% higher** | 🔴 **88–191% higher** |
| reference-60s-1920x1080 | 6.63 s | 🔴 **157% higher** (ffmpeg-pass 2.58 s) | 🔴 **136% higher** (reference 2.81 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.77 s | 2.96 s | 6.8 s |
| CPU time | 2 s | 2.16 s | 28 s |
| Peak memory | 236 MB | 237 MB | 375 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
37 runs re-done because the machine was busy. 6 runs taken on a busy machine were kept because their re-runs ran out.
```

After:

```text
bench: comparing reference-elements with ffmpeg-pass, reference, up to 10 runs, seed 1
**reference-elements is 226–243% higher on referenceMs than ffmpeg-pass (sure). reference-elements is 205–221% higher on referenceMs than reference (sure).**

🟢 = reference-elements better · ⚪ = about even · 🔴 = reference-elements worse · ❔ = not sure. "67% less" means reference-elements needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | reference-elements | vs ffmpeg-pass | vs reference |
|---|---|---|---|
| All items (tested) | 8.41 s | 🔴 **226–243% higher** | 🔴 **205–221% higher** |
| reference-60s-1920x1080 | 8.41 s | 🔴 **234% higher** (ffmpeg-pass 2.52 s) | 🔴 **212% higher** (reference 2.7 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | ffmpeg-pass | reference | reference-elements |
|---|---|---|---|
| Wall time | 2.64 s | 2.82 s | 8.56 s |
| CPU time | 1.45 s | 1.66 s | 40 s |
| Peak memory | 236 MB | 236 MB | 374 MB |

vs ffmpeg-pass: Stopped after 10 of 10 runs.
vs reference: Stopped after 10 of 10 runs.
```

## Corner notes (DETAIL-9)

2026-12-26. `timeline-notes` is the corner check `render_draft` now runs on every call; `scratch-corners` is DETAIL-R4's
trial version (135 ms and 112 MB there). Both read the whole 55 s v3 timeline with the same loader, and only the check
is timed.

`bench run .gg/detail-9/bench.json` (git-ignored, as it needs DETAIL-R4's scratch files):

```text
bench: comparing scratch-corners with timeline-notes, up to 10 runs, seed 1
**scratch-corners is 44–81% higher on checkMs than timeline-notes (sure).**

🟢 = scratch-corners better · ⚪ = about even · 🔴 = scratch-corners worse · ❔ = not sure. "67% less" means scratch-corners needs 33 where the other needs 100.

## ⚡ checkMs

| Item | scratch-corners | vs timeline-notes |
|---|---|---|
| All items (tested) | 125 ms | 🔴 **44–81% higher** |
| taste-8-v3-55s | 125 ms | 🔴 **62% higher** (timeline-notes 77 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | timeline-notes | scratch-corners |
|---|---|---|
| taste-8-v3-55s | ✅ 10 of 10 | ✅ 10 of 10 |
| 🏆 Score | 10 of 10 | 10 of 10 |

## 📊 Other readings (information only)

| Reading | timeline-notes | scratch-corners |
|---|---|---|
| Wall time | 409 ms | 450 ms |
| CPU time | 586 ms | 641 ms |
| Peak memory | 112 MB | 113 MB |

Stopped after 10 of 10 runs.
1 run re-done because the machine was busy.
```

## Host notes (DETAIL-10)

2026-12-26. `with-host-notes` is everything `render_draft` now reads from the timeline: corner notes plus notes on parts
that reach outside a host while it changes size. `corners-only` is the same code before this change. DETAIL-R4's trial
host check took 313 ms and 115 MB on its own. All read the whole 55 s v3 timeline, and only the notes are timed.

`bench run .gg/detail-10/bench.json` (git-ignored, as it needs DETAIL-R4's scratch files):

```text
bench: comparing corners-only with with-host-notes, up to 10 runs, seed 1
**corners-only is 71–81% lower on checkMs than with-host-notes (sure).**

🟢 = corners-only better · ⚪ = about even · 🔴 = corners-only worse · ❔ = not sure. "67% less" means corners-only needs 33 where the other needs 100.

## ⚡ checkMs

| Item | corners-only | vs with-host-notes |
|---|---|---|
| All items (tested) | 72 ms | 🟢 **71–81% lower** (3.4–5.3x faster) |
| taste-8-v3-55s | 72 ms | 🟢 **76% lower** (4.2x faster) (with-host-notes 298 ms) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | with-host-notes | corners-only |
|---|---|---|
| taste-8-v3-55s | ✅ 10 of 10 | ✅ 10 of 10 |
| 🏆 Score | 10 of 10 | 10 of 10 |

## 📊 Other readings (information only)

| Reading | with-host-notes | corners-only |
|---|---|---|
| Wall time | 625 ms | 386 ms |
| CPU time | 953 ms | 586 ms |
| Peak memory | 118 MB | 112 MB |

Stopped after 10 of 10 runs.
4 runs re-done because the machine was busy.
```

## Standing still against the reference (DETAIL-11)

2026-12-26. `compare_reference` now also measures tile changes at 480x270, in the same FFmpeg run. The clearest reading is the
last one, which runs the old and new code side by side: `referenceMs` there is the compare alone. The two time runs were
made at different moments, and `reference-read`, which did not change, moved between them.

`bench run .gg/bench/reference-compare.json`, before:

```text
bench: comparing compare with reference-read, up to 10 runs, seed 1
**compare is 23–105% higher on referenceMs than reference-read (sure).**

🟢 = compare better · ⚪ = about even · 🔴 = compare worse · ❔ = not sure. "67% less" means compare needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | compare | vs reference-read |
|---|---|---|
| All items (tested) | 5.64 s | 🔴 **23–105% higher** |
| reference-60s-1920x1080 | 5.64 s | 🔴 **49% higher** (reference-read 3.79 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference-read | compare |
|---|---|---|
| Wall time | 3.99 s | 9.61 s |
| CPU time | 23 s | 61 s |
| Peak memory | 195 MB | 328 MB |

Stopped after 10 of 10 runs.
13 runs re-done because the machine was busy.
```

After:

```text
bench: comparing compare with reference-read, up to 10 runs, seed 1
**compare is 35–191% higher on referenceMs than reference-read (sure).**

🟢 = compare better · ⚪ = about even · 🔴 = compare worse · ❔ = not sure. "67% less" means compare needs 33 where the other needs 100.

## ⚡ referenceMs

| Item | compare | vs reference-read |
|---|---|---|
| All items (tested) | 6.68 s | 🔴 **35–191% higher** |
| reference-60s-1920x1080 | 6.68 s | 🔴 **102% higher** (reference-read 3.32 s) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | reference-read | compare |
|---|---|---|
| Wall time | 3.5 s | 10 s |
| CPU time | 23 s | 73 s |
| Peak memory | 195 MB | 340 MB |

Stopped after 10 of 10 runs.
12 runs re-done because the machine was busy.
```

Peak memory of `scripts/compare-reference.ts`, old code against new, `bench run .gg/detail-11/memory.json` (git-ignored):

```text
bench: comparing after with before, up to 10 runs, seed 1
**after uses 1.8–4.3% more memory than before (sure).**

🟢 = after better · ⚪ = about even · 🔴 = after worse · ❔ = not sure. "67% less" means after needs 33 where the other needs 100.

## ⚡ Memory

| Item | after | vs before |
|---|---|---|
| All items (tested) | 340 MB | 🔴 **1.8–4.3% more memory** |
| reference-60s-1920x1080 | 340 MB | 🔴 **2.6% more** (before 331 MB) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## 📊 Other readings (information only)

| Reading | before | after |
|---|---|---|
| Wall time | 7.65 s | 9 s |
| CPU time | 63 s | 73 s |
| referenceMs | 4.54 s | 5.96 s |

Stopped after 10 of 10 runs.
8 runs re-done because the machine was busy.
```

## Following one object (DETAIL-12)

`bench run .gg/bench/detail-follow.json`: `trace_shape`'s `range` reading of clip 08, 72 frames (1140-1211) at
1920x1080. `tight` reads 400x400 px around the ball; `whole` reads the full frame, shrunk to 1333x750. 2026-12-27,
as printed:

> **tight and whole score the same on followMs: any difference is under 53% (sure).**

| Item               | tight  | vs whole                     |
| ------------------ | ------ | ---------------------------- |
| All items (tested) | 699 ms | ⚪ about even                |
| taste-08-1140-1212 | 699 ms | ⚪ about even (whole 800 ms) |

| Reading     | whole  | tight  |
| ----------- | ------ | ------ |
| Wall time   | 925 ms | 830 ms |
| CPU time    | 3.86 s | 4.63 s |
| Peak memory | 225 MB | 201 MB |

A tight area is for picking the right object, not for speed: in the whole frame it follows a stripe of the mountain.
