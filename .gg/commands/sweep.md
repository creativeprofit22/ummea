---
argument-hint: [natural-language scope | recent | --all | --resume | --map [focus] | --merge]
description: Sweep this project for dead code, refactor opportunities, and duplicate/drifted implementations; creates concrete task-pane tasks.
allowed-tools: tasks, Bash, Read, Grep, Glob, LS, subagent, steroids, ask_user, spawn_agent, wait_agent, Write
---

# Sweep

Run a scoped code-health sweep for this project. Accept natural-language scopes like `the timeline journal`, `transcription`, `whatever we just changed`, or exact paths. Do not edit project files; the only files a sweep writes are run-state files under `.gg/sweep/` for `--all` and `--resume`.

Configured project: ummea, an agentic desktop video editor. Bun workspace in TypeScript, plus one Rust crate: `apps/desktop` (Electrobun app: `src/bun/` main process, `src/views/main/` React 19 webview, `src/shared/` RPC schema), `packages/core` (timeline, commands, keyframes, motion, render plan), `packages/agent` (agent loop, tools, policy, Claude Agent SDK), `scripts/` (bench, budget, FFmpeg bootstrap), `tools/beat-detect` (standalone Rust command-line beat detector the app runs; its own Cargo workspace). Tests are colocated `*.test.ts` run by `bun test`; Rust tests live in `tools/beat-detect/tests/`.
Config file: `.gg/sweep.config.json`.

Project rules that shape findings (from AGENTS.md):

- Timeline changes go through `@ummea/core` commands applied by the journal (`apps/desktop/src/bun/journal.ts`). Code that mutates project state directly skips undo: Drift, High.
- Ported code takes mechanics only. Gates, approval/proposal flows, scorecards, repair loops or "reason" fields that block creative choices are Prune findings (DELETE or DECIDE), not things to consolidate.
- Lean and mean: needless layers, speculative options and unused dependencies are real findings.
- `.gg/**` is excluded: tracked `.gg/commands/*.md` and `.gg/style-pack.md` belong to uimaxxxing and GG Coder. Never create tasks against them.
- UI fix tasks (anything under `apps/desktop/src/views/`) must say the fix goes through the uimaxxxing `/polish` flow and its eyes checks.

## Step 0: Load configuration

Read `.gg/sweep.config.json`. If it is missing or malformed, stop and tell the user to run `/setup-sweep`.

Use the configured analyzer commands exactly as written. Do not install, download, or run optional commands unless the config marks them optional and the user explicitly confirms.

## Modes: `--map` and `--merge`

These modes replace Steps 1–6. Both are read-only for project files; they only add or remove task-pane tasks.

Whole-codebase workflow: commit → `/sweep --map` → run every `Sweep:` task (read-only, safe back to back) → `/sweep --merge` → run `Fix /sweep:` tasks one at a time, committing after each.

### `--map [optional focus]`

Split the codebase into sweep areas so the user never has to pick scopes. If text follows `--map`, map only that part of the codebase.

1. If `git status --short` shows uncommitted changes, say sweeps should start from committed work and suggest `/commit`; continue anyway.
2. List candidate areas along package, workspace, and top-level folder boundaries, using the configured source globs and `excludeGlobs`. Count source files per area with `git ls-files`. Split any area over ~80 source files; fold areas under ~5 files into a neighbor. Likely areas here: `packages/core`, `packages/agent`, `apps/desktop/src/bun` (main process), `apps/desktop/src/views` + `src/shared` (webview and RPC), `scripts` + `.githooks` + `apps/desktop/scripts`.
3. Give every source file exactly one owning area, so shared code is swept once.
4. Add one `cross-area contracts` area: types, schemas, API/IPC shapes, events, and constants imported by two or more areas (start from `crossArea.pairs` in the config: RPC schema vs handlers, core commands vs journal and agent tools, package exports vs app imports, docs vs scripts). Its sweep focuses on Drift.
5. Create one task per area with `tasks` action `add`. Title: `Sweep: <area>`. Prompt: `/sweep <plain description of the area> — folders: <globs>. Create tasks only for files this area owns; list findings in other areas' files in the report instead.` Add shared foundations first (`packages/core`), then core logic (`packages/agent`, desktop main process), then app/UI areas, then `cross-area contracts`.
6. Report a table (area, folders, source files, recent changes from the hotspot count) and the workflow line above. End with: `Next: run the Sweep: tasks (CTRL + T opens the task pane). When the last one finishes, run /sweep --merge.`

### `--merge`

Run once after all area sweeps finish and before fixing anything.

1. `tasks` action `list`. Consider only pending tasks titled `Fix /sweep:`; never touch other tasks. If fewer than two, report and stop.
2. Group tasks that cite the same files or symbols. Within a group: remove exact duplicates, keeping the most concrete; replace overlapping changes to the same code with one combined task that keeps all evidence and verification commands; turn conflicting directions (e.g. DELETE vs EXTRACT) into one VERIFY-FIRST or DECIDE task. Re-read cited lines and drop tasks whose code no longer exists.
3. Order survivors by severity, then dependency order, with Prune before Refactor on the same files. The task pane keeps creation order, so if the order changed, remove and re-add the survivors in the final order with their prompts unchanged.
4. Report before/after counts, each merge with its reason, and the final order. End with: `Run the tasks one at a time and commit after each. Press CTRL + T to open the task pane.`

## Whole-repo run: `--all` and `--resume`

These replace Steps 1–3; the run then continues with Steps 4–6. Every in-scope file is read once, in chunks, and the run keeps its state in `.gg/sweep/` so a fresh session can finish it.

- Planner: `node "${GG_AGENT_DIR:-$HOME/.gg}/scripts/sweep-plan.mjs"`. Ledger (checks which planned lines helpers really read): `node "${GG_AGENT_DIR:-$HOME/.gg}/scripts/sweep-ledger.mjs"`. If either is missing, stop and tell the user to re-run `/setup-sweep`.
- State files, the only files this run writes:
  - `.gg/sweep/plan.json`, `.gg/sweep/ledger.json`: written by the scripts.
  - `.gg/sweep/helpers.json`: `[{ agentId, chunk, state, error, receipt, transcript }]`, one record per finished helper, the fields `wait_agent` returned plus the chunk id.
  - `.gg/sweep/run.json`: `{ "stage": "plan|waves|ledger|retry|cross-area|tasks|done", "wave": 0, "updated": "ISO time" }`.
  - `.gg/sweep/notes.md`, `.gg/sweep/analyzers.md`.
  - `.gg/sweep/findings/{chunk}--{agentId}.json`: one file per helper reply, so a retry or a later plan that reuses a chunk id never replaces earlier findings. Never overwrite a findings file.
  - `.gg/sweep/findings.prev/`: findings from earlier plans of this run, moved there by **Resume rules** step 2.

### W1. Start or resume

1. If `git status --short` shows uncommitted changes, say sweeps should start from committed work and suggest `/commit`; continue anyway. For `--all`, confirm with `ask_user` that a whole-repo sweep is wanted (it is broad and creates more tasks).
2. `--resume` with no unfinished run (`.gg/sweep/run.json` missing or its stage `done`): say so and stop.
3. If `.gg/sweep/run.json` exists and its stage is not `done`, use `ask_user`: resume that run (recommended) or start fresh. Resuming: apply **Resume rules** below, then continue at the stage `run.json` names.
4. Start fresh when the user chose it, or for `--all` when `run.json` is missing or its stage is `done`: before W2, move any existing `plan.json`, `ledger.json`, `helpers.json`, `run.json`, `notes.md`, `analyzers.md`, `*.prev.json`, `findings/` and `findings.prev/` from `.gg/sweep/` into `.gg/sweep/old-{YYYYMMDDHHMMSS}/`. Leave `setup-check.json` in place. A finished run's helper records, findings and ledger belong to its plan, and chunk ids repeat between plans, so keeping them would skip new chunks and fail the ledger.

### W2. Plan

Run the planner. It reads `.gg/sweep.config.json` and writes `.gg/sweep/plan.json`.

- Exit 2: stop. List the files it prints, grouped by folder, and tell the user to add them to a tier glob or `excludeGlobs` in `.gg/sweep.config.json`, or re-run `/setup-sweep`. Never guess a tier.
- Exit 1 or 3: stop and show the error.
- Exit 0: continue. `plan.counts` holds the in-scope counts (`byTier`, `binary`). On a fresh run, write `[]` to `.gg/sweep/helpers.json` and set `run.json` stage to `plan`, so the ledger always has a helpers file, even when a session dies during the first wave or W4 starts no helpers because every tier is `automated`.
- Chunks are sized by lines and by characters as `read` shows them (`chunkChars`, default 180,000), so a helper that opens all its ranges in one turn stays under the engine's per-turn tool-result cap of 240,000 characters. Models with smaller context windows get a lower cap, as low as 100,000; for them, set `sweepPlan.chunkChars` in `.gg/sweep.config.json` under that cap. Report the planner's `largest chunk` line with the plan counts.

### W3. Analyzers and shared notes

Run the safe analyzers once over the repo (Step 2 rules) and save each command, exit code and the concise leads per file to `.gg/sweep/analyzers.md`. Load the `refactoring` skill, then write `.gg/sweep/notes.md`, which every helper gets: the project summary and project rules above; the `readingDepth` text for each tier from the config; the Lane A–C checklists and classifications from Step 3; the refactoring skill's thresholds; the `skip` list; the Steroids rules; the findings format below.

### W4. Waves

A chunk is **pending** only when all of these hold: its tier is not marked `automated` in `readingTiers`; it has no record in `helpers.json`; and, when `ledger.json` exists for the current `plan.json`, at least one of its ranges there (ranges whose `chunk` is its id) has a status other than `read` or `automated`. So a chunk whose ranges the ledger already marks read, such as reads carried over by **Resume rules** step 2, is not sent again. Unread ranges of chunks that already have a `helpers.json` record go only through W6's single retry, never back through W4. Hand them out in waves of up to 8 helpers, the engine's `ACTIVE_LIMIT`: one `spawn_agent` call per wave, one task per chunk. If the engine refuses a task (for example a per-model cap), move that chunk to the next wave; never resend a refused wave unchanged.

Each task gets `context_files: [".gg/sweep/notes.md"]` and a prompt with:

- the chunk id and its depth from `readingTiers` (`full` or `light`)
- the exact entries; open each with `read`, using `offset` = start and `limit` = end − start + 1
- the analyzer leads for those files from `analyzers.md`
- these rules: cover Prune, Refactor and Drift for these files only (read other files only to confirm a lead); do not edit files, spawn helpers, or run commands that change anything; only the `read` tool counts as reading, so never use shell or search output in place of reading an assigned range.

Findings format, the helper's whole reply: one fenced `json` block, then a final line `END-SWEEP-FINDINGS`.

```json
{
  "chunk": "source-001",
  "findings": [
    {
      "lane": "prune|refactor|drift",
      "classification": "DELETE",
      "severity": "High",
      "file": "packages/core/src/a.ts",
      "line": 42,
      "evidence": "what the lines show",
      "fix": "concrete fix direction",
      "verify": "command or manual check"
    }
  ],
  "crossArea": [
    {
      "kind": "must-match-list|docs-vs-code",
      "here": "apps/desktop/src/shared/rpc-schema.ts:10",
      "other": "apps/desktop/src/bun/rpc.ts",
      "note": "what must agree"
    }
  ],
  "checked": ["packages/core/src/a.ts"]
}
```

At most 25 findings (keep the strongest), each text field at most 300 characters, and the whole reply under 30,000 characters, because the engine cuts longer helper output.

### W5. Collect

Wait with `wait_agent` for one `agent_id` at a time: one call caps its total output at 60,000 characters, so waiting on several helpers at once cuts the later ones short. A chunk is **partial** when its output contains `[output truncated at`, lacks the `END-SWEEP-FINDINGS` line, or its JSON does not parse; keep whatever findings do parse. After each wave, append one record per helper to `helpers.json`, save its reply to `findings/{chunk}--{agentId}.json` (with `"partial": true` when partial), and update `run.json`. Retries reuse chunk ids, so the agent id keeps every attempt's file; never overwrite or merge into an existing findings file.

### W6. Ledger and one retry

Run the ledger with `--plan .gg/sweep/plan.json --helpers .gg/sweep/helpers.json`, plus `--previous .gg/sweep/ledger.json` when that file exists (`--previous` applies only to a ledger written for the current `plan.json`; W1 moves older ledgers away), plus `--automated-tier generated` (the only tier this config marks `automated`; add one flag per `automated` tier if the config changes).

- Exit 0: every planned range was read or has automated checks only.
- Exit 4: hand out the chunks in `ledger.retry`, plus partial chunks with a request for compact output (at most 10 findings), **once**, in waves as in W4–W5. Then run the ledger again with the same flags plus `--final`. Do not retry again; whatever stays unread is reported with its cause.
- Exit 1: stop and show the error.

### W7. Cross-area pass

Spawn one more helper. It is not a plan chunk, so it gets no `helpers.json` record. Give it `crossArea.pairs` from the config plus the helpers' `crossArea` leads (deduplicated, at most 40), and have it check things that compare two places:

- RPC contract: every request and message in `apps/desktop/src/shared/rpc-schema.ts` has a handler in `apps/desktop/src/bun/rpc.ts` and a caller or listener in `apps/desktop/src/views/main/` with the same name and payload shape; no handler or caller exists without a schema entry.
- Core commands vs callers: command kinds in `packages/core/src/commands.ts` match what `journal.ts`, `agent-tools.ts` and `video-tools.ts` build; nothing changes project state outside the journal.
- Package exports vs imports: `packages/core/src/index.ts` and `packages/agent/src/index.ts` exports actually used by the app, and the app never imports past the index.
- Lists that must match: mirrored enums, zod schemas vs TypeScript types, motion and style preset names, event names, env vars and config keys.
- Docs vs code: commands, scripts, flags, env vars (`UMMEA_FFMPEG_DIR`) and paths in `AGENTS.md`, `README.md`, `docs/benchmarks/*.md`, `docs/research/*.md` and `packages/agent/NOTICE.md` that no longer match the code.

It uses the same findings format and limits with `"chunk": "cross-area"`; save its reply to `findings/cross-area--{agentId}.json`.

### W8. Tasks and report

Set `run.json` stage to `tasks`. Run Steps 4–5 over every file in `findings/` and `findings.prev/`, one findings file at a time to keep context small. A chunk can have several files (a partial first attempt and its retry, or an earlier plan's chunk with the same id); Step 4's dedupe merges their repeated findings, so read all of them rather than only the newest; the pending `Fix /sweep:` check in Step 4 stops a resumed run from adding tasks twice. Set the stage to `done`, then report with Step 6, taking counts from `plan.json` and the final `ledger.json` (`counts.byTier` for files; the Unread causes per file as Step 6 says, since `counts.byCause` counts line ranges).

### Resume rules

Never trust an old read of a changed file.

1. Read `run.json`, `plan.json` and `ledger.json`. If `helpers.json` is missing, write `[]` to it first. Compare `git rev-parse HEAD` with `plan.gitCommit`, and run the ledger as in W6 (without `--final`); it re-hashes every planned file and marks changed ranges `changed-since-plan`. Exit 4 is expected here (ranges are still unread): continue. Exit 1: stop and show the error.
2. If HEAD differs or `counts.byCause` shows any `changed-since-plan`: move `plan.json` to `plan.prev.json`, `ledger.json` to `ledger.prev.json` and `helpers.json` to `helpers.prev.json`; re-run the planner (handle its exit codes as in W2); write `[]` to `helpers.json`; then run the ledger with `--helpers .gg/sweep/helpers.json --previous .gg/sweep/ledger.prev.json --previous-plan .gg/sweep/plan.prev.json --final --automated-tier generated`. This `--final` run normally exits 4, because the new plan's unread ranges wait for W4; continue. Exit 1: stop and show the error. Only reads of unchanged files carry over. Move every file in `findings/` into `findings.prev/` (names include the agent id, so they never collide with files already there), then remove from those moved files the `findings` and `crossArea` entries whose file changed (`changed-since-plan`). New chunk and retry ids restart from 001 and reuse old names, so findings for unchanged files must not stay in `findings/`; their reads carried over and they will not be read again.
3. Continue at W4 with the chunks that are **pending** under W4's rule (no `helpers.json` record and, in the current `ledger.json`, at least one range not `read` or `automated`), or at the stage `run.json` names if it is later.

## Step 1: Resolve scope

If `$ARGUMENTS` is empty or equals `recent`, resolve scope from:

1. `git status --short`
2. `git diff --name-only HEAD~1 HEAD` (skip if the repo has only one commit)
3. the most recently modified `.gg/plans/*.md`
4. current conversation context

Drop files matching the configured `excludeGlobs` (this drops everything under `.gg/`).

If `$ARGUMENTS` is `--all` or `--resume`, follow **Whole-repo run** above instead of Steps 1–3.

Otherwise treat `$ARGUMENTS` as natural language. Resolve it by:

1. extracting likely domain terms, feature names, entity names, RPC names and synonyms from the phrase (e.g. "undo" → journal, revision, `applyCommand`; "captions" → transcribe, AssemblyAI, style preset; "export" → render, render-plan, ffmpeg)
2. searching filenames and paths for those terms
3. grepping imports, RPC request/message names in `apps/desktop/src/shared/rpc-schema.ts`, React component names, zod schema names, agent tool names, test names, docs headings, and config keys
4. expanding to direct callers/callees, tests, schemas, RPC handlers, docs, and config around primary matches

Build a scope map:

- **Primary files** — clearly part of the requested feature/domain/path.
- **Adjacent files** — callers, callees, schemas, tests, docs, config, RPC and package-export boundaries.
- **Excluded/noisy matches** — same words but unrelated.

If confidence is low, multiple unrelated domains match, or the scope exceeds roughly 80 source files without `--all`, ask a clarifying question before continuing.

Record whether any scoped file has uncommitted changes (`git status --short -- {files}`); Step 6 uses it.

Give every scoped file a tier with the config's globs, in the planner's order (first match wins): `generatedGlobs` → `testGlobs` → any `commands/*.md` (source) → `configGlobs` → `docsGlobs` → `sourceGlobs`/`routeGlobs`. Binary files (e.g. `apps/desktop/assets/sample.mp4`) and files in a tier `readingTiers` marks `automated` (`bun.lock`) get automated checks only. Lanes read the rest at their tier's `readingDepth`.

Rank hotspots: count recent changes per scoped file with `git log --since=90.days --format= --name-only -- {files} | sort | uniq -c | sort -rn`. Files that change often and are complex are reviewed first and break severity ties.

## Step 2: Run safe programmatic evidence collection

Run only safe configured analyzers relevant to the resolved scope. Always capture command, exit code, and concise evidence. Fill `{files}` with the scoped files the tool accepts and `{name}` with the module or symbol being traced.

Use these project-configured commands when present:

- `typecheck-core` (package): `bun run --cwd packages/core typecheck` — tsc diagnostics for `@ummea/core`.
- `typecheck-agent` (package): `bun run --cwd packages/agent typecheck` — tsc diagnostics for `@ummea/agent`.
- `typecheck-desktop` (package): `bun run --cwd apps/desktop typecheck` — `electrobun prepare` then tsc for the app. Never run bare `tsc -p apps/desktop`.
- `typecheck-scripts` (package): `bunx tsc --noEmit -p scripts` — tsc diagnostics for repo scripts.
- `lint-unused` (files, Prune): `bunx oxlint -D no-unused-vars {files}` — correctness rules plus unused variables, imports and params.
- `format-check` (files): `bunx oxfmt --check {files}` — report only; never run `oxfmt` without `--check`.
- `test-files` (files): `bun test {files}` — scoped tests. A missing-FFmpeg failure is an environment gap (`bun scripts/bootstrap-ffmpeg.ts`), not a finding.
- `trace-symbol` (repo, scope): `git grep -n -w {name} -- . ":!.gg" ":!bun.lock"` — every use of a symbol, export, RPC name, env var or config key.
- `trace-module` (repo, scope): `git grep -n -E "from ['\"][^'\"]*/{name}(\.tsx?)?['\"]|import\(['\"][^'\"]*/{name}" -- . ":!.gg"` — files importing a module by basename. Package imports go through `@ummea/core` and `@ummea/agent`, so also trace the exported symbol with `trace-symbol`.
- `cargo-check` (package, Rust): `cargo check --manifest-path tools/beat-detect/Cargo.toml --offline --all-targets` — compile diagnostics; `dead_code` and `unused_*` warnings are Prune leads. First run ~50 s, then incremental.
- `cargo-clippy` (package, Rust, Refactor): `cargo clippy --manifest-path tools/beat-detect/Cargo.toml --offline --all-targets` — Rust lint leads.
- `cargo-machete` (package, Rust, Prune): `cargo machete tools/beat-detect` — unused Rust dependencies. Never add `--fix`.
- `hotspots` (files, scope): `git log --since=90.days --format= --name-only -- {files} | sort | uniq -c | sort -rn`.

Optional commands configured for this project (each downloads a pinned tool through `bunx`; ask with `ask_user` before each run, every sweep; if declined, note it and continue):

- `knip` (repo, Prune): `bunx knip@6.56.0 --no-progress --reporter compact` — unused files, exports, types and dependencies. There is no knip config, so Electrobun entry points (`apps/desktop/electrobun.config.ts`, `src/bun/index.ts`, `src/views/main/index.tsx`), `packages/agent` `./testing` export and scripts run by `package.json`/`.githooks`/`.gg/bench` show up as false leads; confirm each one by tracing.
- `jscpd` (files, Refactor): `bunx jscpd@5.4.3 --min-tokens 50 --reporters console --silent --ignore "**/node_modules/**,.gg/**,**/*.test.ts,**/fixtures/**" {files}` — copy-pasted blocks.
- `madge-circular` (repo, Refactor): `bunx madge@8.0.0 --circular --extensions ts,tsx apps/desktop/src packages/core/src packages/agent/src scripts` — circular imports.

Rules:

- Do not let analyzer output become findings by itself. Treat it as leads.
- For a scoped sweep, prefer `coverage: files` or `package` commands. Run `coverage: repo` commands only for `--all` or when no narrower variant exists, and keep only output that touches the resolved scope; otherwise note why it was skipped.
- An empty result from a tracing command is not proof of absence; confirm the pattern matches a known-used symbol before relying on it (e.g. `trace-symbol` with `openJournal`, `trace-module` with `journal`).
- Rust: run cargo commands only when the scope touches `tools/beat-detect`. Trace Rust callers with `git grep` on `use crate::`, `mod {name}` and the symbol; the app calls the binary through `apps/desktop/src/bun/beats.ts` (flags and JSON output), not through imports.
- Exports used only by tests are still dead product code unless they are part of `packages/agent/src/testing/` (the published test helpers).
- If a command fails because the project is already broken, read enough output to understand whether sweep can continue. Do not claim checks passed.

## Step 3: Dispatch three audit lanes

Use subagents when available. If subagents are unavailable, perform the lanes sequentially yourself using the same instructions.

Each lane receives:

- the scope map
- relevant analyzer evidence
- exact files to read
- the project summary and project rules at the top of this file
- the task creation rules below
- each file's reading depth from `readingDepth`, and the rule that only the `read` tool counts as reading

Each lane returns one finding per entry: classification, suggested severity, `file:line` evidence, what is wrong, fix direction, and verification command. It also lists what it checked when it has no findings.

### Lane A — Prune

Find code that can likely be removed or retired:

- unreachable files
- unused exports/functions/types/components, including `packages/core` and `packages/agent` index exports nothing imports
- orphaned RPC requests/messages and their handlers
- orphaned agent tools (defined but never registered, or registered but never reachable)
- obsolete feature flags and env vars
- unused config keys
- unused deps/devDeps/scripts in the four `package.json` files
- stale tests/fixtures/docs tied only to removed behavior
- leftovers of ported supa/diffusion-studio code that AGENTS.md bans (gates, approval flows, scorecards, repair loops, "reason" fields)

Classify each finding:

- **DELETE** — local evidence proves it is unused and safe to remove.
- **DEPRECATE** — public/API-facing or risky removal; needs staged migration.
- **KEEP-MAGIC** — appears unused but framework/config/runtime convention likely uses it (Electrobun entry points, `.githooks`, scripts run from `.gg/bench/*.json` or CI).
- **VERIFY-FIRST** — plausible dead code but needs runtime or owner confirmation.

Do not use external evidence to prove deadness. Deadness is local to this repo.

### Lane B — Refactor

Find structural improvements with concrete payoff, not style preferences:

- duplicated logic that should be extracted or centralized (e.g. FFmpeg argument building, time maths, zod schemas)
- oversized modules mixing unrelated responsibilities
- timeline or render logic living in the webview or RPC layer instead of `@ummea/core`
- fragile conditional trees or repeated switch/case dispatches over command or tool kinds
- repeated process spawning, serializers, validators, error mapping
- circular or high-fan-in modules that create real maintenance risk
- silent failure handling: empty or log-only catch blocks, swallowed promise rejections, and fallbacks that hide a broken state (AGENTS.md: failures are loud and clear)
- nondeterminism in render or analysis paths (unseeded randomness, wall-clock time, unordered iteration feeding output)

Use the `refactoring` skill's smell catalog and thresholds as the yardstick: load the skill before dispatching lanes and pass its thresholds to this lane. Thresholds mark where to look; a finding still needs a concrete payoff. Name the transformation each finding needs (e.g. Extract Function, Introduce Parameter Object).

Classify each finding:

- **EXTRACT** — pull repeated behavior into an existing or new helper/module.
- **MOVE** — relocate behavior to the layer already used elsewhere in this project.
- **SPLIT** — separate mixed responsibilities into focused modules.
- **MERGE** — collapse needless parallel implementations.
- **SIMPLIFY** — reduce branching/indirection while preserving behavior.
- **NO-TASK** — subjective style or not worth changing.

Use Steroids only when the proposed refactor depends on unfamiliar external/framework conventions (Electrobun RPC, Claude Agent SDK, zod 4, React 19). Search the curated corpus first with `action: "search"` using literal imports, APIs, or recognizable implementation anchors, then verify selected files with `action: "show"`. If Steroids reports a real corpus gap, automatically call `discover`, use `ask_user` for approval before `add`, and never call `add` or `discover` with `add: true` before approval. After approval, add only the selected repositories, repeat `search`, and use `show` on the chosen evidence. External evidence cannot establish local business behavior or prove local deadness.

### Lane C — Drift

Find duplicate concepts that disagree:

- zod schema vs TypeScript type vs RPC schema (`apps/desktop/src/shared/rpc-schema.ts`, `packages/core/src/time-schema.ts`)
- RPC request/message names and payloads vs bun handlers vs webview callers
- agent tool input schemas vs the core commands they build
- duplicate defaults (frame rates, durations, presets, budgets, timeouts)
- duplicated constants, enums, preset names, event names, env var names
- state changes that bypass the journal
- docs/examples/tests describing old shapes, commands or scripts

Classify each finding:

- **CONSOLIDATE** — one source of truth should replace duplicates.
- **WIRE** — a correct value/type exists but is not connected everywhere.
- **TRIM** — remove speculative or obsolete duplicate surface.
- **DOCUMENT** — useful runtime behavior exists but docs/types do not describe it.
- **DECIDE** — both versions may be valid; task must ask for a product/API decision with concrete options.

Use Steroids only to avoid false positives around standard external/framework split patterns. Search literal pattern anchors, then verify selected files with `show`; external evidence cannot establish local business rules or behavior.

## Step 4: Merge, dedupe, and reject weak findings

Combine the three lanes before creating tasks.

Verify before accepting: re-read the cited lines yourself and confirm the claim holds. Lane output is evidence, not truth. Assign severity from the scale below, not from the lane's suggestion.

Reject findings that are:

- style-only
- theoretical with no trigger path
- analyzer-only with no manual confirmation
- missing exact file/line evidence
- impossible to fix without a product decision, unless classified as DECIDE with concrete options
- duplicates of a higher-quality finding from another lane
- matching a `skip` entry in `.gg/sweep.config.json`
- already covered by a pending `Fix /sweep:` task (check with `tasks` action `list`)
- about files under `.gg/`

Resolve conflicts:

- If Prune says DELETE and Refactor says EXTRACT/MOVE for the same code, prefer **VERIFY-FIRST** or **DECIDE** unless deadness is proven.
- If Drift says CONSOLIDATE and Refactor says MERGE, create one combined task.
- If a fix spans more than 3–4 files or multiple concerns, split it into ordered tasks.

Severity:

- **Critical** — broken public behavior, data loss (project files, journal history, media), dangerous permission/security drift (secrets, sandbox, shell use).
- **High** — silent wrong behavior, edits that skip undo, nondeterministic output, real duplicated business logic drift, risky dead public surface.
- **Medium** — maintainability risk with clear trigger, stale tests/docs that mislead fixes.
- **Low** — safe cleanup, latent drift, clearly dead private code.

## Step 5: Create tasks

For every accepted finding, add one task to the task pane with `tasks` action `add`. Do not ask for confirmation after the sweep has accepted the finding.

Each task title should start with `Fix /sweep:`.

Each standalone task prompt must include:

- Lane: Prune / Refactor / Drift / Combined
- Severity: Critical / High / Medium / Low
- Classification: DELETE / DEPRECATE / VERIFY-FIRST / EXTRACT / MOVE / SPLIT / MERGE / SIMPLIFY / CONSOLIDATE / WIRE / TRIM / DOCUMENT / DECIDE
- Exact file paths and line numbers for evidence
- What is wrong and why it matters
- Concrete code-level fix direction with actual symbols, filenames, imports, commands, or config keys
- Files to read before editing
- For every task, this line: `Before starting, commit any uncommitted changes with /commit; commit this fix before starting the next task.`
- For Refactor-lane tasks: the named transformation, plus this line: `Follow the refactoring skill: green baseline first, one named transformation per step, revert on red, never edit tests to get green.`
- For tasks touching `apps/desktop/src/views/`: `UI change: follow AGENTS.md (uimaxxxing /polish flow, drivah or eyes evidence before calling it done).`
- Whether any Steroids grounding was used and what pattern/evidence it found
- Targeted verification command(s): `bun test {test files}` plus the package typecheck (`bun run --cwd packages/core typecheck`, `bun run --cwd packages/agent typecheck`, `bun run --cwd apps/desktop typecheck` or `bunx tsc --noEmit -p scripts`), then `bun run check` as the final gate

Order tasks by severity, then by dependency order: `packages/core` types/schemas/config → core logic and `packages/agent` → desktop main process and RPC → webview/docs/tests → cleanup. When tasks touch the same files, Prune tasks come before Refactor tasks so nothing is restructured just before it is deleted.

## Step 6: Report

Reply with:

```text
Sweep scope: <resolved natural-language scope>
Scope confidence: <high|medium|low>
In scope: <N> files (<source N, test N, docs N, config N, generated N, binary N>; <N primary, N adjacent> for narrow scopes)
Read (receipt-backed): <N> files — full: <N>; light: <N> (<basis: ledger line ranges | lane receipts, file-level>)
Automated checks only: <N> files (<generated N, binary N>)
Unread: <N> files not fully read (<cause N, ...>)
Partial chunks: <N> (--all and --resume only)
Analyzers run: <N> (<list short ids>)
Findings accepted: <N> (<N Critical, N High, N Medium, N Low>)
Tasks created: <N>
Skipped/rejected: <N>
```

Counts must come from evidence, never from the file list alone:

- `--all` and `--resume`: from `plan.json` and the final `ledger.json`. A file counts as read only when the ledger marks it `read`; `partial` and `unread` files count as unread, with the ledger's causes.
- Unread causes are per file, so they add up to the Unread file count: count each `ledger.files[]` entry whose `status` is `unread` or `partial` once, under the cause of its unread ranges that comes first in this order: `changed-since-plan`, `never-assigned`, `evidence-unreadable`, `helper-failed`, `helper-timed-out`, `helper-skipped`. `counts.byCause` counts unread line ranges, not files; show it only as optional range-level detail (for example `ranges: never-assigned 5`).
- Narrow scopes: in scope comes from the scope map and tier globs. A file counts as read only when a lane's receipt shows an `ok` `read` of it. If a receipt is cut short (`+N more`), files it does not name count as unread with cause `receipt cut short`; a lane that failed or timed out makes its unread files `helper-failed` or `helper-timed-out`. Counts are file-level, so say `lane receipts, file-level`.

Then one line per task:

```text
[High] [Drift: CONSOLIDATE] file:line — one sentence.
[Medium] [Refactor: EXTRACT] file:line — one sentence.
[Low] [Prune: DELETE] file:line — one sentence.
```

Then skipped/rejected items only if useful:

```text
Skipped: file:line — reason.
```

To stop a rejected finding from returning, the user can add it to `skip` in `.gg/sweep.config.json`.

If tasks were created and any scoped file has uncommitted changes, add: `Commit first: run /commit (the commit button in the desktop app) to group uncommitted changes into atomic commits, then run the tasks. The refactoring skill pauses on a dirty tree.` The sweep itself never commits.

Always end with one `Next:` line, chosen by `tasks` action `list`:

- Other `Sweep:` tasks still pending (ignore the one running now): `Next: <N> area sweeps left. Run /sweep --merge after the last one.`
- This sweep came from a `Sweep:` task and none remain: `Next: all area sweeps are done. Run /sweep --merge, then run the fixes one at a time.`
- Otherwise, if this was a `recent` or empty-argument sweep: `Next: run the fixes one at a time, committing after each. For a whole-codebase pass, run /sweep --map.`
- Otherwise: `Next: run the fixes one at a time, committing after each.`

If tasks were created, end with: `Tasks created. Press CTRL + T to open the task pane and run them.`
