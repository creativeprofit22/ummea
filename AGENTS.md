# AGENTS.md — ummea

- ummea is an agentic desktop video editor: Bun + TypeScript 7 + Electrobun + React 19, foundation copied from supah-crm.
- These rules exist so ummea never becomes a compliance machine: the agent helps, it does not police.

## Principles (hard rules; breaking one is a bug)

- Quality first: videos must look and feel designed (motion, type, colour, pacing). Clean but ugly is a failure; passing checks is not the goal.
- Fast: speed is a feature; see Speed below.
- Reliable: same behaviour every run; failures are loud and clear.
- Lean: few files, few layers, small docs.
- Mean: minimal dependencies and moving parts; every dependency earns its place.
- Secure: scripts run in the sandbox.
- No over-engineering: build what the current phase needs, nothing speculative.
- Deterministic output: the same input gives the same video.
- Every edit undoable: by the user and by the agent, one step at a time.
- Cheap in tokens: short tool descriptions, short results, no repeated context.
- Permissive by default: act, then let the user undo; don't ask first.
- Observable: plain log lines with timings (`render done in 812 ms`), no dashboards needed.

## Criteria and what enforces them

`bun/`, `core/`, `agent/` mean `apps/desktop/src/bun/`, `packages/core/src/`, `packages/agent/src/`.

| Principle       | Enforced by                                                                                           |
| --------------- | ----------------------------------------------------------------------------------------------------- |
| Quality         | UI: uimaxxxing eyes, `page-sweep.mjs`. Video: craft docs, presets; advice, no gate (none planned)     |
| Fast            | `scripts/budget.ts` (180 s); `.gg/bench/` test, typecheck, edit-loop, check, render, startup, install |
| Light on memory | `.gg/bench/render-memory.json` (peak memory, tested; Windows whole process tree)                      |
| Lean and mean   | `packages/agent/src/dependency-ban.test.ts`, `packages/core/src/boundary.test.ts`; install            |
| Secure          | `bun/no-shell.test.ts`, `bun/secrets.test.ts`; gitleaks if installed: `.githooks/pre-commit`          |
| Reliable        | `.gg/bench/flaky.json` (failure count over 30 suite runs)                                             |
| Deterministic   | `core/` render-plan goldens, caption/motion fixtures; recipe version; `bun/draft-render.test.ts`      |
| Undoable        | `bun/journal.test.ts`; 20-step undo test in `bun/agent-tools.test.ts`                                 |
| Cheap in tokens | size: `bun/video-tools.test.ts`; tokens, cost, success: `.gg/bench/agent.json` (manual)               |
| No drift        | `bun/video-tools.test.ts`, `agent/prompt.test.ts`, typecheck (RPC); `scripts/changed.test.ts`         |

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

## Porting from supa-video-produzah and diffusion-studio-2 (hard rule)

- Take mechanics only: pure functions, maths, FFmpeg recipes, with their tests.
- Never port supa's gates, approval or proposal flows, scorecards, repair loops, specialist agents or "reason" fields.
- diffusion-studio-2 was an experiment: reuse proven pieces, not its structure.
- Neither shows good taste: visual quality is designed here, from references and style presets.

## UI and UX: uimaxxxing, always (hard rule)

- Every piece of UI or UX work goes through the uimaxxxing toolchain (`C:/ggcoder-projects/uimaxxxing`), no exceptions.
- That covers ideation, flows, layout, visual design, copy, states, accessibility, UI speed and agent-facing surfaces (what drivah reads and clicks, tool descriptions, error text).
- Start from `/polish` and the methodology files it names; `/ref-ui` adopts components, `/asset` icons and images, `/perf-ui` UI speed, `/ingest-spec` build specs. Flow work follows methodology `14-experience-coherence.md`.
- Read `.gg/style-pack.md` first; record settled design decisions there, nowhere else.
- World pack first: every control uses the installed world pack's recipe classes; app CSS never re-creates a pack face or points at its images.
- Check every UI change with the uimaxxxing eyes tools (or drivah for the desktop app) and look at the screenshots. No eyes or drivah evidence = not done.
- A Roadmap phase that touches UI names the uimaxxxing command or methodology file in its doneWhen.
- An approved Roadmap phase is the approval uimaxxxing asks for, within that phase's scope; don't ask again per change.
- Never edit uimaxxxing files (read anything). For a gap, write `C:/ggcoder-projects/uimaxxxing/.gg/requests/<date>-<short-name>.md`, then tell the owner the file name:
  - The problem as it hits any project (name ummea only as where it was found).
  - Evidence: command, output, uimaxxxing file:line.
  - What is missing, not how to build it.
- Keep the local workaround until the fix ships, marked `uimaxxxing gap: <short name>`.
- Asked for gaps, list uimaxxxing gaps (request files) and app gaps (fixed here) separately.
- Enforcement hook (`.gg/hooks.json`): `preEdit` runs uimaxxxing's `tools/preflight/preflight.mjs gate` on `apps/desktop/src/views/`; `commit-msg` runs its `verify` (non-visual commits carry `Design-record: none <reason>`). A local guard, not an approval; run folders go in git-ignored `.gg/runs/`.

## Speed

- Pre-commit hook: a few seconds.
- Unit test suite: `bun run test` fails past 180 s (`scripts/budget.ts`). That is room for a busy, older PC, not the target: aim for the fastest possible (44 to 52 s on 2026-12-28) and never let a change slow it.
- Edit-to-test loop: under 20 s.
- A slow test is a bug: fix or split it, don't skip it.
- New dependencies need a timing that justifies them.
- Every speed number comes from `/bench` (`bench run .gg/bench/<name>.json`; else `bun E:/Projects/benchmaxxxing/bin/bench.ts`). Quote its output as printed; never compute or round numbers yourself.
- /bench measures time, CPU, peak memory, failure counts (`onFailure "count"`), `BENCH <name>=<n>` numbers and agent runs; use the measure that fits the criterion. Peak memory covers the whole process tree on Windows only; on Linux a `bash -c` wrapper hides the real process.
- Bench resumes a stopped run on the same config and code.
- Configs live in `.gg/bench/`; dev-loop baseline in `docs/benchmarks/dev-loop.md`.
- Put a `/bench` run in a phase's doneWhen only when the phase aims to change, or could realistically worsen, something it measures. It must run the changed code, compare before with after and state its expected time; results go in `docs/benchmarks/`.
- Bench targets are aims, not gates: within 12% is met; further off, report number and likely cause; the owner decides. No automatic reruns or repair loops; only crashes, wrong output or running out of memory fail.
- Never run tests while a bench is running.

## Shapes, drift and gates

- Drift: an enumeration test only for a hand-maintained list that crosses a boundary and the type system doesn't already check.
- Shapes: build by hand twice, extract at the third instance; add a parameter only after two real instances differ.
- Gates: add one only after an agent actually skipped the step; file reads only; the refusal names the next command.

## No ceremony

- No evidence folders, no run archives in git.
- No byte-exact docs rules.
- No per-feature check scripts unless they caught a real bug.
- Scratch, plans and run output go in git-ignored `.gg/`.
- A phase's finished videos, briefs, project files, comparison pages, comments and the script that ran them stay in `.gg/runs/<phase>/`; never delete them without the owner's yes. Scratch frames, caches and copies of the code may go.
- Keep docs small: this file stays under 20 KB.
- Feature map (`.gg-feature-map.json`): no cap on features. A suggested count is a guideline; never merge or drop a real feature to fit it.

## Commands

- `bun run typecheck`, `bun run lint`, `bun run format:check` (`bun run format` to fix), `bun run test`.
- `bun run check` runs all of the above; CI runs it too.

## Git and CI

- Never wait for GitHub CI: local `bun run check` is the gate. Push and move on; the owner fixes red CI later.
- Never commit with `--no-verify`.
- The pre-push hook typechecks and tests the workspaces a push touches (`scripts/changed.ts`; all if it fails). It skips a check that already passed in full on the exact code being pushed (`scripts/passes.ts`, saved in `.gg/passes.json`).

## Roadmap

- When a phase meets every doneWhen item (checked locally, with evidence), mark it Done with `roadmap_status` right away, without asking.
- If an item can't be verified, report it and leave the phase open.
- When drafting phases, add a research phase (`<AREA>-R<n>`) first only where existing research or code leaves the approach unsettled: new area, library choice, port vs build. It runs `/steroids`, then `/research2` (decision mode), into `docs/research/<area>.md`.

## Polish

Agent contract: `C:/ggcoder-projects/uimaxxxing/AGENTS.md`. Project decisions (palette, fonts, off-limits, density): `.gg/style-pack.md`, **read before every CSS turn**.

Not auto-loaded: before a session's first UI, CSS, motion or visual-review turn, read `01-contract.md`, `02-protocol.md`, `03-eyes.md` and `07-voice.md`; they route to the rest (all in `C:/ggcoder-projects/uimaxxxing/methodology/`). Topic files, only when touched:

- Animation, motion, scroll, transitions → `08-liveness.md` + `motion-craft.md` ("make it look like X": `effect-vocabulary.md`, confirm effect, surfaces and states in one line first; native: `native-motion.md`; a world pack's motion tokens rule, checked by `eyes/world-motion.mjs` and page-sweep's `motion` check)
- Phone, touch, viewport height, safe areas, translucency → `mobile-craft.md`
- Motion exemplar or component pattern (toasts, dialogs, forms, tables…) → grep `C:/ggcoder-projects/uimaxxxing/library/` first (category index → per-source registry; `library/patterns/` is link-only; exemplars, not approval; pass its conformance checklist first)
- Installed UI library misbehaving, or a new one implied → `library-craft.md`
- Loading / empty / error states → `09-states.md` · hit targets → `10-affordance.md`
- Keyboard, ARIA, contrast → `12-a11y.md` · wording → `11-microcopy.md` · sound → `13-sound.md`
- Navigation, workflow, onboarding, recovery → `14-experience-coherence.md`
- Two plausible directions, no probe settles it → `comparison-preview.md`

**Run eyes with full path and no-install env in one call:** bash `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/<probe>.mjs"`; PowerShell sets `$env:UIMAXXXING_EYES_NO_INSTALL='1';` first. Relative paths and env from earlier calls (`$EYES_TOOL_ROOT`, `/polish` env blocks) fail. Without the env a probe may silently install Playwright. A missing-Playwright error means **not verified**: route to `/setup-polish`, never install. `eyes/<probe>` below means that command.

### Images

For any reference image, mockup or screenshot, use the eyes, not a raw `read` (the host shrinks images to ~1568 px and can't open `.jfif`).

- Decode first (always for `.jfif`/`.avif`): `eyes/visual.mjs --reference <path>`, then `read` the PNG.
- Colours: `eyes/palette.mjs <path>`; never guess hex.
- Fine detail: `eyes/extract-region.mjs <path> --coords W,H,X,Y`.
- Live vs reference: `eyes/visual.mjs --compare <url> <ref>` and `eyes/drift.mjs <live-png> <ref-png>`.
- ImageMagick is `magick` (v7), never bare `convert` (Windows disk tool). If missing, say so; don't claim visual verification.

### Polish command

`.gg/commands/polish.md` is tuned to ummea and lists every flag. `/polish` inspects one journey, recommends one improvement (or none) and waits for approval.

Use `/ref-ui` to copy, adapt, remix or install from any repo, registry, live demo or component library; never freehand from memory. Its flags, artifacts and gate, all required before any fidelity claim, are in `C:/ggcoder-projects/uimaxxxing/commands/ref-ui.md`. Ask before guessing mode (`clone`/`adapt`/`remix`), selectors, variants, traits, license/provenance approval or new dependencies. Gate missing or failing: say **not verified** and ask.

### When to polish (unasked)

Follow `polish.md` in plain conversation too: scope, approval reuse, setup (`setup-polish.md`), when to read specialist commands. A missing browser or target is no permission to install or claim readiness. Use polish or eyes when:

<!-- BEGIN: polish-triggers -->

- `apps/desktop/src/views/main/styles/` (not created yet) is where CSS lives — the verification floor (`tsc`, `build`, `visual.mjs`, `measure-density.mjs`) runs after any edit here. uimaxxxing gap: desktop webview without dev server — until a served URL exists, the visual part of the floor is a drivah screenshot of the desktop window at 2560×1440, inspected.
- Interactive surfaces live under `apps/desktop/src/views/main/` — touching a `button`, `[role]`, or form control triggers `affordance.mjs`. For touch surfaces add `--pointer coarse`. Every control needs a unique accessible name: drivah and the in-app agent are first-class users.
- Data-bearing surfaces (card / list / table / panel) live under `apps/desktop/src/views/main/` — adding or removing one triggers `states.mjs --url <preview-url>` (read `verdicts`; grep `hints` never decide).
- Tokens live in `apps/desktop/src/views/main/styles/tokens/` (not created yet) — adding or renaming a token triggers `design-system.mjs`.
- Reference videos: `.gg/references/taste/` (local only) — any image 'matches the reference' claim triggers `visual.mjs --compare`, `drift.mjs`, and `squint.mjs`.
- Repo/registry/live-component references use `/ref-ui` — artifacts live in `.gg/reference-ui/<id>/`; final fidelity claims require `reference-gate.mjs` and `shape-drift.mjs` when a concrete silhouette is present. Scratch icons, ornaments, backgrounds, diagrams, and avatars use `/asset` — DNA + recipe + render + validation live under `.gg/assets/`.

<!-- END: polish-triggers -->

Run these from `C:/ggcoder-projects/uimaxxxing/tools/workflows/` unasked (full path, no-install env):

- after a world pack install or reinstall → `pack-update.mjs`;
- before calling a gallery, component or UI change done → `page-sweep.mjs --scale 2 --sharpness --baselines <dir>` (themes from `.gg/style-pack.md` §1a); not done until it exits 0 (`report.md` lists failed, new or unmeasured pages);
- after editing a brief builder or prompt, and after each generated image → `brief-loop.mjs`; fix the prompt, never the brief.

### Asset lane

`/polish --assets` handles art CSS can't recreate (renders, logos, textures, cutouts, 3D objects, hardware-like controls). Never paste a flat image for an interactive control: decompose it into component anatomy and record source, licensing, dimensions, provenance, files and verification in `.gg/assets/manifest.json` (slot details in `.gg/assets/slots/<slot>.md`).

### Where to add things

Cascade entry: **`apps/desktop/src/views/main/index.css`** (create it with the first stylesheet). Read it before adding a rule: its `@layer` / `@import` order decides the layer.

<!-- BEGIN: polish-where-to-add -->

| What you're adding     | Where it goes                                                                                              |
| ---------------------- | ---------------------------------------------------------------------------------------------------------- |
| New component CSS      | `apps/desktop/src/views/main/styles/<component>.css` (import from `apps/desktop/src/views/main/index.css`) |
| New component markup   | `apps/desktop/src/views/main/<component>.tsx`                                                              |
| New design token       | `apps/desktop/src/views/main/styles/tokens/`                                                               |
| New material / texture | `apps/desktop/src/views/main/styles/materials/` (create if missing); cite provenance                       |

<!-- END: polish-where-to-add -->

### Off-limits

<!-- BEGIN: polish-off-limits -->

- None recorded yet; they go in `.gg/style-pack.md` §6.

<!-- END: polish-off-limits -->

### When not to polish; gaps

Skip for docs, comments, formatting, tested refactors with no visual surface, or when the dev server is down and no runtime check is needed. Missing probe: say so, never guess visual fidelity; build it or fall back with the user's approval.

<!-- gg:init:start -->

ummea: agentic desktop video editor (Electrobun app plus `@ummea/core` and `@ummea/agent` packages).

Building and testing:

- On a fresh clone run `bun run typecheck` before the tests: its `electrobun prepare` step generates git-ignored `.hutch/`, which the desktop types and `csp.test.ts` import. For the same reason use `bun run --cwd apps/desktop typecheck`, not bare `tsc -p apps/desktop`.
- FFmpeg: on Windows, tests and scripts use a pinned build in git-ignored `.gg/tools/` (`bun scripts/bootstrap-ffmpeg.ts`), never the system one; elsewhere set `UMMEA_FFMPEG_DIR`, which also overrides the pinned build on Windows. CI's main job runs on Windows with the same pinned build.
- `bun run dev` uses the owner's real data (database in userData, projects in Documents/ummea); `UMMEA_CLAUDE_DIR` moves only the login. Set `UMMEA_NO_BROWSER=1` when testing sign-in, and leave `UMMEA_READY_FILE` unset or the app quits once ready.
- Before/after benches need `UMMEA_BASE_DIR` set to an older checkout (steps in `docs/benchmarks/dev-loop.md`); unset, most race this tree against itself and show no change. Rebuild the app before `startup.json`, which otherwise times a stale build.

Silent breakage:

- Timeline changes go through `@ummea/core` commands applied by the journal (`apps/desktop/src/bun/journal.ts`); mutating project state directly skips undo and history.
- Saved projects and journal commands are re-parsed with the live `projectSchema` and `commandSchema`, with no JSON migrations yet: a change that rejects old data must add one. Put rules for new edits only in the `!replay` part of `applyCommands`. `fixtures/journal-v1.json` catches only some misses; never edit it to make a test pass.
- Caches survive launches, so changed output needs its version bumped: `RENDER_RECIPE_VERSION` for anything drawn or rendered, `STRETCH_RECIPE_VERSION` for time/pitch stretch, `REFERENCE_VERSION` for maths in any `reference-*.ts`. Code split out of `analyse.ts` must be added to its `sourceHash(...)` in `media-cache.ts`.
- `docs/craft/*.md` ships in the app as the agent's instructions, so edits there change behaviour; the pre-push hook skips tests for docs-only pushes.
- Files read by path at runtime must be copied into the built app: fonts via `apps/desktop/assets/fonts/manifest.json`, others via `build.copy` in `electrobun.config.ts`. Tests read the source tree, so only the built app breaks.
- Changing the app identifier, even together with `SECRETS_SERVICE`, orphans users' saved keys and data folder.
- Editing `tools/beat-detect` does not change the app, which downloads a released exe: publish a new one and update `BEAT_RUNTIME` in `toolchain.ts`. CI skips the real model (`UMMEA_BEAT_REAL=1` runs it).

<!-- gg:init:end -->
