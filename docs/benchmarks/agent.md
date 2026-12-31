# Agent request size (AGENT-3)

Measured 2026-12-15 (AUDIO-5) by building the 13 video tools, calling the tool server's `tools/list`
and taking `JSON.stringify` lengths in characters (names, descriptions and input schemas, as Claude
Code receives them). These are sizes, not timings, so they don't go through `/bench`.
`apps/desktop/src/bun/video-tools.test.ts` holds the ceilings (it now expects 17 tools): schemas at
most 28,500 characters, prompt at most 8,000.

**Older token costs are too low.** Until 2026-12-25 ummea counted only a placeholder for each turn's
output tokens, so every `outputTokens` and `costMicroUsd` figure below from before then is
undercounted and not comparable with later runs.

## Per request

| Part                                 | Characters |
| ------------------------------------ | ---------- |
| System prompt (`VIDEO_AGENT_PROMPT`) | 3,948      |
| Tool list, all 13 tools              | 25,654     |
| Total                                | 29,602     |

## Remeasure, RUN-1 (2026-12-16)

Now through `/bench`: `bench run .gg/bench/agent-request.json` runs `scripts/agent-request-size.ts`
(the same measure; set `UMMEA_BASE_DIR` to another checkout to compare against it). RUN-1 wires
runs to the app and adds no tools, so the size only moved with PROJECT-1's `import_media` (14 tools).
This run compared the tree with itself. Output as printed:

```
**yours and base score the same on agentRequestChars: any difference is under 2% (sure).**

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 30,783 | ⚪ about even |
| video-agent-request | 30,783 | ⚪ about even (base 30,783) |

| Reading | base | yours |
|---|---|---|
| Wall time | 220 ms | 225 ms |
| CPU time | 281 ms | 281 ms |
| Peak memory | 70 MB | 70 MB |
| tools | 14 | 14 |
| promptChars | 3,998 | 3,998 |
| toolListChars | 26,785 | 26,785 |
```

## Remeasure, LOOK-8 (2026-12-17)

`draft_look` (one `path` field, 17 tools) took the tool list from 27,826 to 28,174, so the ceiling
rose to 28,500; its prompt line took the prompt to 4,390. Compared with the tree itself. Output as
printed:

```
**yours and base score the same on agentRequestChars: any difference is under 2% (sure).**

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 32,564 | ⚪ about even |
| video-agent-request | 32,564 | ⚪ about even (base 32,564) |

| Reading | base | yours |
|---|---|---|
| Wall time | 239 ms | 269 ms |
| CPU time | 320 ms | 359 ms |
| Peak memory | 67 MB | 67 MB |
| tools | 17 | 17 |
| promptChars | 4,390 | 4,390 |
| toolListChars | 28,174 | 28,174 |
```

## Real-token run (AGENT-4)

`bench run .gg/bench/agent.json` runs `scripts/agent-bench.ts`: one real video-agent run on fixed
fixtures (two 6 s clips, 20 s of 120 BPM music) and a fixed brief (clips back to back, music under,
a "Bench Day" title, render a draft), then a check of the timeline and draft. A failed check counts
as a failed run. Cost is an estimate at API list prices (`packages/agent/src/cost.ts`); nothing is
billed per token on a Claude plan.

**This uses real tokens on the owner's Claude subscription (Max).** Run it only when the prompt or
tools change, never in tests or CI. This run (2026-12-16) compared the tree with itself: 18 counted
agent runs (9 per side), plus the warm-ups and the 15 runs re-done because the machine was busy,
which also spent tokens. Output as printed:

```
**No clear answer: yours is between 21% higher and 37% lower on costMicroUsd than base (not sure).**

🟢 = yours better · ⚪ = about even · 🔴 = yours worse · ❔ = not sure. "67% less" means yours needs 33 where the other needs 100.

## ⚡ costMicroUsd

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 20,597 | ❔ not sure (−21 to 37%) |
| video-agent-brief | 20,597 | ⚪ about even (base 20,629) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | base | yours |
|---|---|---|
| video-agent-brief | ✅ 9 of 9 | ✅ 9 of 9 |
| 🏆 Score | 9 of 9 | 9 of 9 |

## 📊 Other readings (information only)

| Reading | base | yours |
|---|---|---|
| Wall time | 22 s | 20 s |
| CPU time | 13 s | 12 s |
| Peak memory | 665 MB | 667 MB |
| inputTokens | 8 | 8 |
| outputTokens | 376 | 363 |
| cacheReadTokens | 67,701 | 67,669 |
| cacheWriteTokens | 2,524 | 2,508 |

Stopped after 9 of 10 runs.
15 runs re-done because the machine was busy. 2 runs skipped because the machine stayed busy.
Versions: base signed in (max); yours signed in (max).
```

The per-tool table below is still the AUDIO-5 measurement (13 tools).

Supa sent about 16K characters of eager tool schemas per request (`7de30c35:docs/features/agent-engine.md`)
on top of an 11,857-character prompt file. ummea's tool list is about the same size with 13 tools
instead of 24 eager ones, because `edit_timeline` carries the full command union.

## Per tool

| Tool              | Description | Input schema | Whole entry |
| ----------------- | ----------- | ------------ | ----------- |
| `read_project`    | 203         | 371          | 627         |
| `read_craft_doc`  | 95          | 189          | 339         |
| `read_transcript` | 191         | 325          | 572         |
| `analyse_music`   | 122         | 304          | 480         |
| `measure`         | 138         | 410          | 596         |
| `view_frames`     | 176         | 1,106        | 1,334       |
| `edit_timeline`   | 124         | 17,452       | 17,630      |
| `punch_in`        | 140         | 672          | 861         |
| `motion_preset`   | 247         | 405          | 708         |
| `place_sounds`    | 220         | 825          | 1,098       |
| `score_tones`     | 217         | 612          | 881         |
| `undo`            | 113         | 96           | 254         |
| `render_draft`    | 128         | 79           | 260         |

The ceiling rose from 16,000 to 16,500 when `punch_in` (MOTION-3) was added: `edit_timeline` had
already grown to 11,719 with new commands, leaving no room for a ninth tool. It rose to 17,000
when `motion_preset` (MOTION-5) was added. The owner raised it to 18,000 for TRANS-1 and to 21,000 for
CORE-4's split and ripple. CUT-1 took the tool list from 20,776 to 20,966 without raising it: the
new `read_transcript` parameters avoid zod `$defs` (their own uuid, an element-level integer check,
the 100-frame cap checked on call), and the prompt line explains them. CAPTION-1, CAPTION-2 and
AUDIO-2 raised it to 21,500, 23,000 and 23,500 as `edit_timeline` grew. AUDIO-4's `analyse_music`
(480 characters with a short description) took the list to 23,673, so the ceiling rose to 24,000. AUDIO-5's `place_sounds` and `score_tones`
(1,979 characters together) took it to 25,654; the owner chose two clear tools over squeezing
them into the 327 characters left, and the ceiling rose to 26,000. PROJECT-1's `import_media` and
asset commands took it to 26,785, so the owner raised it to 27,000; DELIVER-1's `export_video` took
it to 27,502 and it rose to 28,000. `make_captions` (wiring the core
caption rules to the agent) took the list to 27,826, under the 28,000 ceiling.

## How the schema got under the ceiling

The first build sent 86,166 characters, almost all from `edit_timeline`: zod inlined the timeline
item union in every command that holds an item, and put a 150-character regex next to every uuid.
The tool server now sends repeated parts once under `$defs` (zod's `reused: "ref"`) and drops the
regex where a `format` is given; every call is still checked by zod on arrival. Not yet checked
against a real Claude Code run: that it accepts `$ref` in tool schemas and passes image results
to the model.

## RENDER-5: `render_draft` range (2026-12-18)

`render_draft` gained an optional `range` (`inFrame`, `outFrame`) and one short description sentence.
The tool list went from 33,060 to 33,336 characters, under the 33,500 ceiling, so it was not raised.
`bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of the previous commit,
output as printed:

```text
**yours is about 0.7% higher on agentRequestChars than base (sure).**

| Item | yours | vs base |
|---|---|---|
| All items (tested) | 37,814 | 🔴 **0.7% higher** |
| video-agent-request | 37,814 | ⚪ about even (base 37,538) |

| Reading | base | yours |
|---|---|---|
| tools | 17 | 17 |
| promptChars | 4,478 | 4,478 |
| toolListChars | 33,060 | 33,336 |
```

## LOOK-16: `compare_reference` (2026-12-18)

One new read tool (`compare_reference`) and one prompt sentence. The tool list went
from 33,336 to 34,010 characters, so the ceiling in `video-tools.test.ts` rose from 33,500 to
34,500. `bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of the previous
commit, output as printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 38,584 | 🔴 **2% higher** |
| video-agent-request | 38,584 | 🔴 **2% higher** (base 37,814) |

| Reading | base | yours |
|---|---|---|
| tools | 17 | 18 |
| promptChars | 4,478 | 4,574 |
| toolListChars | 33,336 | 34,010 |
```

## LOOK-19: `trace_shape` (2026-12-19)

One new read tool (`trace_shape`) and one prompt sentence. The tool list went from 34,198 to
35,060 characters, so the ceiling in `video-tools.test.ts` rose from 34,500 to 35,500.
`bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of a0e3e48, output as
printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 39,828 | 🔴 **2.7% higher** |
| video-agent-request | 39,828 | 🔴 **2.7% higher** (base 38,772) |

| Reading | base | yours |
|---|---|---|
| tools | 18 | 19 |
| promptChars | 4,574 | 4,768 |
| toolListChars | 34,198 | 35,060 |
```

## STOCK-2: `search_stock` and `fetch_stock` (2026-12-20)

Two new tools (`search_stock`, `fetch_stock`) and one prompt clause. The tool list went from 42,539
to 43,184 characters, so the ceiling in `video-tools.test.ts` rose from 43,000 to 43,500.
`bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of 486aeea, output as
printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 48,065 | 🔴 **1.6% higher** |
| video-agent-request | 48,065 | ⚪ about even (base 47,307) |

| Reading | base | yours |
|---|---|---|
| tools | 19 | 21 |
| promptChars | 4,768 | 4,881 |
| toolListChars | 42,539 | 43,184 |
```

## GEN-2: `generate_image` (2026-12-21)

One new budget-tier tool (`generate_image`), a kie variant of the asset source (embedded in
`edit_timeline`'s addAsset) and one prompt clause. The tool list went from 43,184 to 44,001
characters, so the ceiling in `video-tools.test.ts` rose from 43,500 to 44,500.
`bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of 8e90e4e, output as
printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 48,984 | 🔴 **1.9% higher** |
| video-agent-request | 48,984 | ⚪ about even (base 48,065) |

| Reading | base | yours |
|---|---|---|
| tools | 21 | 22 |
| promptChars | 4,881 | 4,983 |
| toolListChars | 43,184 | 44,001 |
```

## BENCH-6: the detail check, tools only (2026-12-22)

AGENT-5 built no detail sub-agent ([detail.md](../research/detail.md)), so only the tools-only design
ran. **The sub-agent has no numbers.**

**Task.** Shot 8 of the LOOK-22 template rebuild (6.5 s of floating shapes). The reference is a clean
export of the shot with one overshoot added; the draft has four planted misses: a triangle's spin
removed, a quad entering 1 s late, the overshoot made linear, a red ellipse removed. The agent is
asked to list every element difference with `compare_reference` `elements: true`, without editing.
A run works when it finishes, leaves the project unedited, calls the element compare and gives a
readable answer. Fixture and answers: git-ignored `.gg/runs/bench-6/`
(`bun scripts/detail-fixture.ts` builds the fixture).

**Limits.** Both sides come from our own renderer, which is easier than a real reference video. One
shot, four misses. The ellipse's answer-key start time was corrected (it enters at 0.6 s) after one
trial run and before the measured runs. `/bench` needs two candidates, so `tools-a` and `tools-only`
are the same command.

### Tool alone, no model

`bench run .gg/bench/detail-notes.json`, as printed. `compareMs` covers the draft render, both
analysis passes, notes and strips, with empty caches. A run fails if the note text differs by a byte
from the first saved text.

> **No clear answer: tools-only is between 0.5% higher and 3.6% lower on compareMs than tools-a (not sure).**

| Item           | tools-only | vs tools-a                     |
| -------------- | ---------- | ------------------------------ |
| planted-shot-8 | 4.35 s     | ⚪ about even (tools-a 4.42 s) |

| Item           | tools-a     | tools-only  |
| -------------- | ----------- | ----------- |
| planted-shot-8 | ✅ 10 of 10 | ✅ 10 of 10 |

| Reading     | tools-a | tools-only |
| ----------- | ------- | ---------- |
| Wall time   | 4.68 s  | 4.59 s     |
| CPU time    | 24 s    | 23 s       |
| Peak memory | 916 MB  | 918 MB     |

The notes themselves:

```text
0.0 s: accent2 #8ad1e8 28x36% shape at 72,54%: appears 30 frames late
0.0 s: accent #e29bab 5x10% shape at 53,22%: easing: reference linear, ours eased
0.1 s: ink #05b4d7 28x36% shape at 57,46%: appears 30 frames late
0.8 s: surface #e5c8d7 9x14% shape at 45,84%: missing from the draft
```

### Agent runs

`bench run .gg/bench/detail-agent.json` (real tokens, Claude subscription), as printed:

> **No clear answer: tools-only is between 3.8% higher and 6.5% lower on costMicroUsd than tools-a (not sure).**

| Item           | tools-only | vs tools-a                     |
| -------------- | ---------- | ------------------------------ |
| planted-shot-8 | 19,106     | ⚪ about even (tools-a 19,110) |

| Item           | tools-a     | tools-only  |
| -------------- | ----------- | ----------- |
| planted-shot-8 | ✅ 10 of 10 | ✅ 10 of 10 |

| Reading          | tools-a  | tools-only |
| ---------------- | -------- | ---------- |
| Wall time        | 9.22 s   | 9.24 s     |
| CPU time         | 25 s     | 25 s       |
| Peak memory      | 1,165 MB | 1,171 MB   |
| foundPlanted     | 2        | 2          |
| falseNotes       | 2        | 2          |
| inputTokens      | 4        | 4          |
| outputTokens     | 111      | 111        |
| cacheReadTokens  | 50,749.5 | 50,749     |
| cacheWriteTokens | 3,229    | 3,228      |

The cost assumes a warm prompt cache: the trial run before the bench, with a cold one, printed
`BENCH costMicroUsd=115764`.

`bun scripts/detail-score.ts --summary` over every saved answer (warm-ups and re-runs included),
both candidates together, as printed:

```text
answers: 22
unreadable: 0
answers with every planted miss found: 0
found spin: 0
found late: 22
found overshoot: 0
found ellipse: 22
false notes: 44
different note sets: 3
```

The three note sets name the same four shapes and kinds; only the seconds differ (0.0, 0.1 or 1.0 for
the late quad). So the tool's text repeats byte for byte, but the model's answer does not quite.

### Verdict

Keep tools-only: it ran every time, and it is the only design that exists, so nothing here says it is
faster or cheaper than a sub-agent. It is not good at finding detail yet: the late quad and the
removed ellipse were found every time, the lost spin and the lost overshoot never (both are thin
outlines, and the tool listed nothing for either), and each answer carried two false notes (the late
quad counted twice, for fill and outline, and an easing difference on an ellipse that was not
changed). The agent passed the tool's four lines straight on, so the next gain has to come from the
tracker, not from another model reading the same lines. Neither revisit trigger in
[detail.md](../research/detail.md) was seen, so no follow-up removal or sub-agent work is proposed.

## DETAIL-4: the two false notes removed (2026-12-22)

Same fixture, answer key and config as BENCH-6 above. The tool now notes a fill and its outline once,
and skips easing when the draft's shape is partly covered where the motion ends (the red ellipse).

`bench run .gg/bench/detail-agent.json` (real tokens, Claude subscription), as printed:

```text
bench: comparing tools-only with tools-a, up to 10 runs, seed 1
**No clear answer: tools-only is between 10% higher and 9.8% lower on costMicroUsd than tools-a (not sure).**

🟢 = tools-only better · ⚪ = about even · 🔴 = tools-only worse · ❔ = not sure. "67% less" means tools-only needs 33 where the other needs 100.

## ⚡ costMicroUsd

| Item | tools-only | vs tools-a |
|---|---|---|
| All items (tested) | 19,300 | ❔ not sure (−10 to 9.8%) |
| planted-shot-8 | 19,300 | ⚪ about even (tools-a 19,296) |

Only the first row is a tested answer; the item rows compare medians and are information only.

## ✅ Runs that worked

| Item | tools-a | tools-only |
|---|---|---|
| planted-shot-8 | ✅ 10 of 10 | ✅ 10 of 10 |
| 🏆 Score | 10 of 10 | 10 of 10 |

## 📊 Other readings (information only)

| Reading | tools-a | tools-only |
|---|---|---|
| Wall time | 9.94 s | 9.74 s |
| CPU time | 26 s | 26 s |
| Peak memory | 1,170 MB | 1,171 MB |
| foundPlanted | 4 | 4 |
| inputTokens | 4 | 4 |
| outputTokens | 112 | 112 |
| cacheReadTokens | 50,749 | 50,749.5 |
| cacheWriteTokens | 3,273 | 3,274 |

Stopped after 10 of 10 runs.
3 runs re-done because the machine was busy.
Versions: tools-a signed in (max); tools-only signed in (max).
```

`bun scripts/detail-score.ts --summary` over the new answers only (warm-ups and re-runs included),
as printed:

```text
tools-a
answers: 13
unreadable: 0
answers with every planted miss found: 13
found spin: 13
found late: 13
found overshoot: 13
found ellipse: 13
false notes: 0
different note sets: 2

tools-only
answers: 12
unreadable: 0
answers with every planted miss found: 12
found spin: 12
found late: 12
found overshoot: 12
found ellipse: 12
false notes: 0
different note sets: 1

all
answers: 25
unreadable: 0
answers with every planted miss found: 25
found spin: 25
found late: 25
found overshoot: 25
found ellipse: 25
false notes: 0
different note sets: 2
```

Against BENCH-6: false notes went from 44 across 22 answers to 0 across 25. BENCH-6 found every planted
miss in 0 of 22 answers (spin and overshoot never, fixed since in DETAIL-3); here 25 of 25 did.

## STYLE-1: motion patterns (2026-12-22)

`motion_preset` gained patterns and item groups, and the prompt a longer Motion line. The tool list
went from 44,398 to 45,193 characters, so the ceiling in `video-tools.test.ts` rose from 44,500 to
45,500. `bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy of ca30057,
output as printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 50,453 | 🔴 **1.9% higher** |
| video-agent-request | 50,453 | ⚪ about even (base 49,522) |

| Reading | base | yours |
|---|---|---|
| tools | 22 | 22 |
| promptChars | 5,124 | 5,260 |
| toolListChars | 44,398 | 45,193 |
```

## TASTE-2: art-direction craft doc (2026-12-22)

`read_craft_doc` gained `art-direction` and the prompt's Craft line names it. HEAD (897deec) was
already at 45,490 of the 45,500 tool-list ceiling, so the tool's description was shortened to fit;
the ceiling did not move. `bench run .gg/bench/agent-request.json` with `UMMEA_BASE_DIR` set to a copy
of 897deec, output as printed:

```text
| Item | yours | vs base |
|---|---|---|
| All items (tested) | 50,807 | 🔴 **0.1% higher** |
| video-agent-request | 50,807 | ⚪ about even (base 50,750) |

| Reading | base | yours |
|---|---|---|
| tools | 22 | 22 |
| promptChars | 5,260 | 5,312 |
| toolListChars | 45,490 | 45,495 |
```

Characters only. The real-token agent bench (`agent.json`) was not run.

## BENCH-7: does a check after the build make better videos? (2026-12-27)

### Answer

**The trial's recommendation: keep the agent as it is today (setup A), and don't build the verifier.** The owner has
since chosen to add the self-check; see "What next". The fresh checker (C) changed nothing
in any of the four builds, so its videos are byte for byte the same as today's. The self-check (B) removed
one of 12 clear faults. The owner saw no difference in any set.

- **Verifier against today:** no difference, on four builds of two shots.
- **Self-check against today:** unclear. It led by one clear fault and one doubtful one, and introduced none. Four
  builds can only show a large difference, and this isn't one.
- **Cost didn't decide it.** Neither check showed a gain you can see, so the trial alone gave no reason to build one.

### Setups

One build was shared by all three setups, as the owner approved: four builds, 12 finished videos.

| Setup         | After the build                                                                   |
| ------------- | --------------------------------------------------------------------------------- |
| A: today      | Nothing                                                                           |
| B: self-check | The builder's own conversation goes on, with facts from code and full-size frames |
| C: verifier   | A fresh agent gets the same message, plus the brief and the list of changed items |

- **Shots:** R (82 frames, "our own version" of a reference clip) and O (288 frames, an original bakery
  brief, no reference). Two builds each. Neither brief names a fault.
- **Same for B and C:** message, facts, tools, refusals, 20 full-size pictures, 15 turns, 10 minutes, $2.50.
  B went first in R1 and O2, C first in O1 and R2.
- **Model:** `claude-opus-5-5` everywhere, commit `147ae42`. The app defaults to Sonnet 5.5, so the result may
  not carry over.
- **All runs are kept.** All 12 agent runs ended by themselves: no limit, failure or restore.

### Faults

Clear faults, with doubtful ones in brackets. "Named" counts clear faults the check mentioned, even if it
called them meant. A false alarm is an edit, or something called a fault, where the marker saw none.

| Run  | Before | After | Named | Fixed | False alarms | Introduced |
| ---- | ------ | ----- | ----- | ----- | ------------ | ---------- |
| R1 A | 2 (4)  | 2 (4) | -     | -     | -            | -          |
| R1 B | 2 (4)  | 2 (3) | 0     | 0     | 0            | 0          |
| R1 C | 2 (4)  | 2 (4) | 0     | 0     | 0            | 0          |
| O1 A | 1 (2)  | 1 (2) | -     | -     | -            | -          |
| O1 B | 1 (2)  | 1 (2) | 0     | 0     | 1            | 0          |
| O1 C | 1 (2)  | 1 (2) | 0     | 0     | 0            | 0          |
| R2 A | 3 (4)  | 3 (4) | -     | -     | -            | -          |
| R2 B | 3 (4)  | 3 (4) | 2     | 0     | 0            | 0          |
| R2 C | 3 (4)  | 3 (4) | 1     | 0     | 0            | 0          |
| O2 A | 6 (5)  | 6 (5) | -     | -     | -            | -          |
| O2 B | 6 (5)  | 5 (5) | 4     | 1     | 0            | 0          |
| O2 C | 6 (5)  | 6 (5) | 2     | 0     | 0            | 0          |

- **B's three edits:** a chimney showing through a fading roof (O2, a clear fault, fixed), an off-centre
  letter (R1, a doubtful one, fixed), and an underline moved up 27 px (O1, no fault either way).
- **Noticing was the weak spot, then acting.** Of 12 clear faults, B named 6 and C named 3. Most of those
  were written off as meant or as taste.
- **Both missed** six: the loaf outline with corners (O1), the overhanging door (R2), the ticks outside their dial
  and the loaf smaller than its outline (O2), and both in R1. The first two were in the full-size frames they were
  sent. The other four last two to five frames and fell between those frames.
- **The code notes were silent.** The corner and host notes found nothing in any build, although the marker
  saw corners in O1 and parts outside their host in O2. So this trial says little about checks that do get
  notes.

### The owner's view

Recorded before the setups were revealed, one unlabelled set per build:

- R1: "no difference I can see, but all look good to me"
- O1, R2 and O2, each: "no difference to me, but they all look good too"
- Overall: "only that all looked the same to me in a good way"

In every set at least two of the three videos were identical files; in R2 all three were.

### Turns, time, tokens and list price

Build + check. Time for B and C is build + facts + check. Tokens in include cached ones.

| Run             | Turns  | Time                  | Tokens in | Of which cached | Tokens out | List price          |
| --------------- | ------ | --------------------- | --------- | --------------- | ---------- | ------------------- |
| R1 A            | 13     | 308 s                 | 812,354   | 725,111         | 35,145     | $1.55               |
| R1 B            | 13 + 3 | 368 s (308 + 37 + 23) | 1,222,176 | 1,083,673       | 36,685     | $2.06 (1.55 + 0.51) |
| R1 C            | 13 + 2 | 378 s (308 + 37 + 33) | 970,753   | 827,924         | 36,122     | $2.03 (1.55 + 0.48) |
| O1 A            | 12     | 352 s                 | 749,241   | 689,963         | 41,693     | $1.45               |
| O1 B            | 12 + 4 | 442 s (352 + 10 + 80) | 1,285,068 | 1,173,696       | 43,558     | $2.00 (1.45 + 0.55) |
| O1 C            | 12 + 3 | 391 s (352 + 10 + 29) | 973,330   | 853,505         | 43,700     | $2.00 (1.45 + 0.56) |
| R2 A            | 11     | 227 s                 | 568,618   | 530,172         | 21,725     | $0.85               |
| R2 B            | 11 + 2 | 334 s (227 + 52 + 56) | 808,366   | 712,382         | 23,364     | $1.38 (0.85 + 0.53) |
| R2 C            | 11 + 2 | 321 s (227 + 52 + 43) | 732,084   | 632,761         | 22,852     | $1.38 (0.85 + 0.53) |
| O2 A            | 16     | 299 s                 | 931,643   | 882,006         | 29,860     | $1.17               |
| O2 B            | 16 + 4 | 366 s (299 + 20 + 46) | 1,454,441 | 1,342,907       | 32,786     | $1.82 (1.17 + 0.65) |
| O2 C            | 16 + 4 | 362 s (299 + 20 + 42) | 1,265,263 | 1,142,065       | 32,086     | $1.86 (1.17 + 0.68) |
| **All four, A** | 52     | 1187 s                | 3,061,856 | 2,827,252       | 128,423    | $5.01               |
| **All four, B** | 65     | 1509 s                | 4,770,051 | 4,312,658       | 136,393    | $7.25               |
| **All four, C** | 63     | 1451 s                | 3,941,430 | 3,456,255       | 134,760    | $7.27               |

- **Overhead over the four builds:** B added 323 s, 1,708,195 tokens in, 7,970 out and $2.24. C added
  265 s, 879,574 in, 6,337 out and $2.26.
- **Turns were never short:** no check used more than 4 of its 15.
- **Spent in all:** $10.61 of the $60 stop, including the small trials on Sonnet. The two marking helpers ran
  outside this count.
- Times come from the run logs, one run each, not from `/bench`.

### AGENT-R2's three tests

| What would prove the verifier wrong                                                | Result                                               |
| ---------------------------------------------------------------------------------- | ---------------------------------------------------- |
| The self-check leaves as few or fewer clear faults in at least three of four pairs | **Met**, 4 of 4 (2/2, 1/1, 3/3, 5/6)                 |
| The verifier introduces as many clear faults as it removes                         | **Met only on paper**: it removed 0 and introduced 0 |
| The owner prefers the unchecked video in at least two of four                      | Not met: no preference in any                        |

### Marking, and its limits

- **Who marked:** two fresh model helpers, not a person. They saw randomly named exports, the briefs and a fault list
  fixed before the first run, and nothing about setups. The first saw frames shrunk to about 1,477 px, so the second
  settled every mark on uncut-resolution crops, with the first list in hand. The marks were hashed before the key was
  opened.
- **Motion was judged from stills** and runs of consecutive frames, so jumps and stalls are the least certain marks.
- **Matching the checks' reports to the marks** ("named", "false alarms") was done by the operator after the key was
  opened.
- **C used the app's normal system prompt**, not a shorter checker prompt as AGENT-R2 sketched, so that only the
  conversation differed from B.
- **Paid pictures were switched off** in all runs. Two repeats per shot are too few for a firm number.

### What next

- **Owner's decision, after the results (2026-12-27): add the self-check (B) to the app.** In their words: "just because
  I failed to notice anything here, doesn't mean my audience will not notice". The results above are unchanged: the
  gain is still unclear, and the verifier (C) is not being built.
- **Follow-up:** AGENT-9 is drafted to build it. STYLE-3 is best done after it, so its videos get the check.
- **If the question comes back,** start with what the notes and the agents fail to notice, not with a second agent.
  A check can only fix what it sees as a fault.

## AGENT-9: one real build with its self-check (2026-12-27)

One run through `createRunManager` with the app's own transport, tools and default model (`claude-sonnet-5-5`), on BENCH-7's bakery brief, paid pictures off. **It proves the wiring, not a quality gain:** one run, one brief, no comparison.

| Part  | Turns | Time  | List price |
| ----- | ----- | ----- | ---------- |
| Build | 10    | 112 s | $0.42      |
| Check | 2     | 51 s  | $0.28      |
| Both  | 12    | 163 s | $0.70      |

- **Check:** ended as `done`, edits kept. Its 16 full-size frames and the sheet took 21 s to make.
- **What it changed:** the delivery dot stopped on the roof; the route and the dot now end at the door.
- **Conversation:** deleted at the end. The other saved ones were unchanged.
- **Small probe before it:** a conversation stopped at one turn resumed without a fork, took a picture, was cancelled and was deleted, leaving the others unchanged.
- Times come from the run's own events, not from `/bench`.
