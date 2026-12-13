# Notice

## Source map

These files are adapted from supa-video-produzah (the owner's own code) at commit
`7de30c35bc38eb8bfcbae2394a51c52f095ee8f6`.

| File in this package         | Source @ 7de30c35                                                                 |
| ---------------------------- | --------------------------------------------------------------------------------- |
| `src/tool.ts`                | `packages/video-agent/src/tools/agent-tool.ts`                                    |
| `src/output-check.ts`        | `packages/video-agent/src/tools/output-check.ts`                                  |
| `src/output-check.test.ts`   | `packages/video-agent/src/tools/output-check.test.ts` (vitest to `bun:test`)      |
| `src/cost.ts`                | `apps/desktop/src-tauri/crates/ai-account/src/cost_ledger.rs` (price table, Rust) |
| `src/dependency-ban.test.ts` | `packages/video-agent/src/dependency-ban.test.ts` (rewritten for `bun test`)      |
| `src/prompt.ts`              | `apps/desktop/src/agent/editorAgentPrompt.ts` (cut to ummea's tools, see below)   |

Changes: tool effects are `read`/`write` (supa had `read`/`propose`/`job`); the approval gate,
child-agent, job and deferred-loading fields are dropped; tools add a permission tier, a journaled
flag, a cost estimate and a path list, and `assertValidTools` checks that each has a tier, budget tools
have a cost and auto writes are journaled; results are text, optionally with images; tool names are
checked against the shape Claude Code's MCP client accepts. The cost table is the same, rewritten
in TypeScript; cache writes without a lifetime split are billed at the 1-hour rate instead of the
5-minute rate, so the estimate never under-counts. The prompt keeps supa's role, work order, look
and finishing rules, renamed to ummea's tools; asking follows ummea's permission tiers, and the
proposal, specialist, helper, autonomous-run, graphics-tool, media-finding and transition rules
are dropped (taste moved to `docs/craft/`). Supa's prompt credits its specialist rules to
gg-framework (MIT); those rules are not in this port.

supa's `packages/video-agent` is itself ported from
[gg-framework](https://github.com/KenKaiii/gg-framework) at `8daae749` under the MIT License below
(see its own `NOTICE.md`). Neither `agent-tool.ts` nor `output-check.ts` is in that port's source
map; they are original to supa.

All other files are original to ummea.

## Ideas only, no code copied

gg-framework-fork (local, AGPL-3.0 after 2026-11-04) and supah-crm's Claude Code sign-in code
(`claude-code.ts` files, which say they are adapted from AGPL gg-framework code) were read for
ideas: Claude Code's own login folder via `CLAUDE_CONFIG_DIR`, driving it with the Agent SDK's
`query()`, serving tools from an in-process MCP server and turning built-in tools off. ummea's
`src/run.ts`, `src/tool-server.ts`, `src/testing/fake-claude-code.ts` and the desktop app's
`claude-code.ts` and `agent-transport.ts` are written fresh. The fake Claude Code follows the
scripted-provider idea from gg-framework's Palsu (`8daae749`, MIT).

## License

MIT License

Copyright (c) 2025 KenKai

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
