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
