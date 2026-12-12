# AGENTS.md — ummea

- ummea is an agentic desktop video editor: Bun + TypeScript 7 + Electrobun + React 19, foundation copied from supah-crm.
- These rules exist so ummea never becomes a compliance machine: the agent helps, it does not police.

## Principles

- Fast: speed is a feature; see Speed below.
- Reliable: same behaviour every run; failures are loud and clear.
- Lean: few files, few layers, small docs.
- Mean: minimal dependencies and moving parts; every dependency earns its place.
- Secure: secrets never logged or committed; scripts run in the sandbox.
- No over-engineering: build what the current phase needs, nothing speculative.
- Deterministic output: the same input gives the same video.
- Every edit undoable: by the user and by the agent, one step at a time.
- Cheap in tokens: short tool descriptions, short results, no repeated context.
- Permissive by default: act, then let the user undo; don't ask first.
- Observable: plain log lines with timings (`render done in 812 ms`), no dashboards needed.

## Permissions (risk tiers)

- Auto: local, undoable actions run directly. Edits apply straight to the timeline; undo replaces approval. No proposal-then-approve step.
- Budget: paid jobs (generation, cloud renders) run inside the budget the user set, without asking.
- Ask only for: publishing, controlling other apps, running arbitrary scripts outside the sandbox, rights changes, spending over budget.
- Taste and style are overridable presets and advice, never refusals. No tool refuses a creative choice; no tool demands a "reason" field.
- Hard blocks only for security and truly broken output: missing media, invalid timeline, render failure.
- QC splits defects from notes:
  - Defects (broken output) block.
  - Notes are advice only: never scored into orders, never fed into repair loops.
- Agents never block manual edits; the user can always do by hand what an agent does.

## UI and UX: uimaxxxing, always (hard rule)

- Every piece of UI or UX work goes through the uimaxxxing toolchain (`C:/ggcoder-projects/uimaxxxing`), no exceptions.
- That covers brainstorming and ideation, journeys and flows, layout and visual design, copy, states, accessibility, UI speed, and agent-facing surfaces: what drivah reads and clicks, tool descriptions and error text the agent reads.
- Start from `/polish` and the methodology files it names; `/ref-ui` to adopt components, `/asset` for icons and images, `/perf-ui` for UI speed, `/ingest-spec` for build specs. Flow work follows methodology `14-experience-coherence.md`.
- Read `.gg/style-pack.md` first; record settled design decisions there, nowhere else.
- World pack first: every control uses the installed world pack's recipe classes; app CSS never re-creates a pack face or points at its images.
- Check every UI change with the uimaxxxing eyes tools (or drivah for the desktop app) and look at the screenshots. No eyes or drivah evidence = not done.
- A Roadmap phase that touches UI names the uimaxxxing command or methodology file in its doneWhen.
- An approved Roadmap phase is the approval uimaxxxing asks for, within that phase's scope; don't ask again per change.
- Never edit uimaxxxing files (read anything). For a gap, write `C:/ggcoder-projects/uimaxxxing/.gg/requests/<date>-<short-name>.md`:
  - The problem as it hits any project (name ummea only as where it was found).
  - Evidence: command, output, uimaxxxing file:line.
  - What is missing, not how to build it. Then tell the owner the file name.
- Keep the local workaround until the fix ships, marked `uimaxxxing gap: <short name>`.
- When asked for gaps, give two lists: uimaxxxing gaps (request files) and app gaps (fixed here).
- Enforcement hook (enable once the UI folder exists, in FOUND-1 or the first UI phase):
  - Edit time: a `preEdit` rule in local `.gg/hooks.json` runs `node C:/ggcoder-projects/uimaxxxing/tools/preflight/preflight.mjs gate --path {path}`, with `paths` set to the UI folder (e.g. `^apps/desktop/src/views/`).
  - Commit time: the `commit-msg` hook runs `preflight.mjs verify --staged --msg <file>`; non-visual commits carry `Design-record: none <reason>`.
  - It is a local guard, not an extra approval step; its run folders live in git-ignored `.gg/runs/`.

## Speed

- Pre-commit hook: a few seconds.
- Unit test suite: under 10 s.
- Edit-to-test loop: under 20 s.
- A slow test is a bug: fix or split it, don't skip it.
- New dependencies need a timing that justifies them.
- Every speed number comes from `/bench` (`bench run .gg/bench/<name>.json`; else `bun E:/Projects/benchmaxxxing/bin/bench.ts`). Quote its output as printed; never compute or round numbers yourself.
- Dev-loop configs live in `.gg/bench/` (`test`, `typecheck`, `edit-loop`); baseline in [docs/benchmarks/dev-loop.md](docs/benchmarks/dev-loop.md).

## No ceremony

- No evidence folders, no run archives in git.
- No byte-exact docs rules.
- No per-feature check scripts unless they caught a real bug.
- Scratch, plans and run output go in git-ignored `.gg/`.
- Keep docs small: this file stays under 12 KB.

## Commands

- `bun run typecheck`, `bun run lint`, `bun run format:check` (`bun run format` to fix), `bun run test`.
- `bun run check` runs all of the above; CI runs it too.

## Ports

- When ummea needs a fixed port, reserve it in `E:/Projects/ports.json` under `ummea`.
- Check with `node E:/Projects/check-ports.mjs` (`--live` shows listeners).

## Git and CI

- CI lives in `.github/workflows/ci.yml`.
- Never wait for GitHub CI: local `bun run check` is the gate. Push and move on; the owner fixes red CI later if needed.
- Never commit with `--no-verify`.

## Roadmap

- When a phase meets every doneWhen item (checked locally, with evidence), mark it Done right away with `roadmap_status`; this is standing authorization, don't ask first.
- If an item can't be verified, report it and leave the phase open.
