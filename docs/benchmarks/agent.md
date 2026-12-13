# Agent request size (AGENT-3)

Measured 2026-12-12 by building the 8 video tools, calling the tool server's `tools/list` and
taking `JSON.stringify` lengths in characters (names, descriptions and input schemas, as Claude
Code receives them). These are sizes, not timings, so they don't go through `/bench`.
`apps/desktop/src/bun/video-tools.test.ts` holds the ceilings: schemas at most 16,000 characters,
prompt at most 6,000.

## Per request

| Part                                 | Characters |
| ------------------------------------ | ---------- |
| System prompt (`VIDEO_AGENT_PROMPT`) | 2,601      |
| Tool list, all 8 tools               | 14,986     |
| Total                                | 17,587     |

Supa sent about 16K characters of eager tool schemas per request (`7de30c35:docs/features/agent-engine.md`)
on top of an 11,857-character prompt file. ummea's tool list is about the same size with 8 tools
instead of 24 eager ones, because `edit_timeline` carries the full command union.

## Per tool

| Tool              | Description | Input schema | Whole entry |
| ----------------- | ----------- | ------------ | ----------- |
| `read_project`    | 142         | 371          | 568         |
| `read_craft_doc`  | 93          | 189          | 339         |
| `read_transcript` | 130         | 194          | 382         |
| `measure`         | 136         | 410          | 596         |
| `view_frames`     | 174         | 1,106        | 1,334       |
| `edit_timeline`   | 122         | 11,066       | 11,244      |
| `undo`            | 111         | 96           | 254         |
| `render_draft`    | 126         | 79           | 260         |

## How the schema got under the ceiling

The first build sent 86,166 characters, almost all from `edit_timeline`: zod inlined the timeline
item union in every command that holds an item, and put a 150-character regex next to every uuid.
The tool server now sends repeated parts once under `$defs` (zod's `reused: "ref"`) and drops the
regex where a `format` is given; every call is still checked by zod on arrival. Not yet checked
against a real Claude Code run: that it accepts `$ref` in tool schemas and passes image results
to the model.
