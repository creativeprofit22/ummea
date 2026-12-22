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
