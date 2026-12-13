# AGENTS.md — ummea

- ummea is an agentic desktop video editor: Bun + TypeScript 7 + Electrobun + React 19, foundation copied from supah-crm.
- These rules exist so ummea never becomes a compliance machine: the agent helps, it does not police.

## Principles (hard rules; breaking one is a bug)

- Quality first: videos must look and feel designed (motion, type, colour, pacing). Clean but ugly is a failure; passing checks is not the goal.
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

## Porting from supa-video-produzah and diffusion-studio-2 (hard rule)

- Take mechanics only: pure functions, maths, FFmpeg recipes, with their tests.
- Never port supa's gates, approval or proposal flows, scorecards, repair loops, specialist agents or "reason" fields.
- diffusion-studio-2 was an experiment: reuse proven pieces, not its structure.
- Neither shows good taste: visual quality is designed here, from references and style presets.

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
- Unit test suite: under 10 s; `bun run test` fails past it (`scripts/budget.ts`).
- Edit-to-test loop: under 20 s.
- A slow test is a bug: fix or split it, don't skip it.
- New dependencies need a timing that justifies them.
- Every speed number comes from `/bench` (`bench run .gg/bench/<name>.json`; else `bun E:/Projects/benchmaxxxing/bin/bench.ts`). Quote its output as printed; never compute or round numbers yourself.
- Dev-loop configs live in `.gg/bench/` (`test`, `typecheck`, `edit-loop`); baseline in [docs/benchmarks/dev-loop.md](docs/benchmarks/dev-loop.md).
- Roadmap phases that touch a hot path (render, export, analysis, agent requests, dev loop) put a `/bench` run in doneWhen; results go in `docs/benchmarks/`.

## No ceremony

- No evidence folders, no run archives in git.
- No byte-exact docs rules.
- No per-feature check scripts unless they caught a real bug.
- Scratch, plans and run output go in git-ignored `.gg/`.
- Keep docs small: this file stays under 20 KB.

## Commands

- `bun run typecheck`, `bun run lint`, `bun run format:check` (`bun run format` to fix), `bun run test`.
- `bun run check` runs all of the above; CI runs it too.

## Git and CI

- CI lives in `.github/workflows/ci.yml`.
- Never wait for GitHub CI: local `bun run check` is the gate. Push and move on; the owner fixes red CI later if needed.
- Never commit with `--no-verify`.

## Roadmap

- When a phase meets every doneWhen item (checked locally, with evidence), mark it Done right away with `roadmap_status`; this is standing authorization, don't ask first.
- If an item can't be verified, report it and leave the phase open.
- When drafting phases, add a research phase (`<AREA>-R<n>`) first only where the approach is unsettled: new area, library choice, port vs build. It runs `/steroids`, then `/research2` (decision mode), into `docs/research/<area>.md`. Skip it when existing research or code settles the approach.

## Polish

This project uses the `uimaxxxing` reference-image-to-UI methodology. The
agent contract lives at `C:/ggcoder-projects/uimaxxxing/AGENTS.md`. Per-project decisions
(material map, palette, fonts, off-limits, density config) live in
`.gg/style-pack.md` — **read it before every CSS turn**. Asset-lane details
live in `.gg/assets/manifest.json` and `.gg/assets/slots/<slot>.md` when
`/polish --assets` is used. Reference-conditioned component work lives in
`.gg/reference-ui/<id>/` when `/ref-ui` is used.

The methodology is **not** auto-loaded into this project. Before the first
UI, CSS, layout, motion, or visual-review turn of a session, read
`C:/ggcoder-projects/uimaxxxing/methodology/01-contract.md`, `02-protocol.md`, `03-eyes.md`,
and `07-voice.md`; they route to the on-demand shards and companions. Non-UI
work in this project needs none of it.

Read a topic file only when the work touches it (all under
`C:/ggcoder-projects/uimaxxxing/methodology/`; links inside the shards resolve there too):

- Animation, motion, scroll, transitions → `08-liveness.md` + `motion-craft.md`
  (described effects or "make it look like X": `effect-vocabulary.md`,
  confirming effect, surfaces and states in one line before building; native
  apps: `native-motion.md`; with a world pack installed, motion comes from the
  pack's motion tokens, checked by `eyes/world-motion.mjs` and page-sweep's
  `motion` check)
- Phone, touch, viewport height, safe areas, translucency → `mobile-craft.md`
- Need a motion or expressive-effect exemplar, or a component pattern (toasts,
  dialogs, skeletons, forms, navigation, tables) → grep `C:/ggcoder-projects/uimaxxxing/library/`
  first (category index → per-source registry; patterns are link-only pointers in
  `library/patterns/`; exemplars, not approval; pass the library's conformance
  checklist before reuse)
- Installed UI library misbehaving, or a new library implied → `library-craft.md`
- Loading / empty / error states → `09-states.md` · hit targets → `10-affordance.md`
- Keyboard, ARIA, contrast → `12-a11y.md` · wording → `11-microcopy.md` · sound → `13-sound.md`
- Navigation, workflow, onboarding, recovery → `14-experience-coherence.md`
- Two plausible directions, no probe settles it → `comparison-preview.md`

**Run eyes with the full path and the no-install env, in the same call, always:**
bash `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/<probe>.mjs"`;
PowerShell `$env:UIMAXXXING_EYES_NO_INSTALL='1'; node "C:/ggcoder-projects/uimaxxxing/eyes/<probe>.mjs"`.
Each shell call starts fresh, so `node eyes/…` (shard shorthand) fails here, and
env exported in an earlier call (including `$EYES_TOOL_ROOT`) is gone; `/polish`
env blocks work only when run in the same call as the probe. Without
the env a probe may silently install Playwright. A missing-Playwright error means
say **not verified** and route to `/setup-polish` — never install.

### Images (ImageMagick-backed eyes)

Whenever a turn involves a reference image, mockup, or UI screenshot — inside
or outside `/polish` — use the eyes instead of eyeballing a raw `read`. The host
shrinks large images (~1568 px long edge) and cannot open `.jfif`.

- Decode first (always for `.jfif`/`.avif`):
  `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/visual.mjs" --reference <path>`, then `read` the PNG.
- Colours: `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/palette.mjs" <path>` — never guess hex.
- Fine detail (text, borders, icons): crop with
  `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/extract-region.mjs" <path> --coords W,H,X,Y`.
- Live vs reference: `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/visual.mjs" --compare <url> <ref>`
  and `UIMAXXXING_EYES_NO_INSTALL=1 node "C:/ggcoder-projects/uimaxxxing/eyes/drift.mjs" <live-png> <ref-png>`.
- Raw ImageMagick is `magick` (v7). Never call bare `convert` — on Windows it is
  the unrelated disk-conversion tool. If `magick` is missing, say so; do not
  claim visual verification.

### Polish command

The `/polish` slash-command at `.gg/commands/polish.md` is tuned to this
project — it knows the dev URL, cascade entry, component dir, and
verification floor for **ummea**. Invoke it for:

- `/polish` — inspect one journey, recommend one improvement (or none), wait for approval.
- `/polish <component>` — scoped to one component.
- `/polish --ref <path>` — reference-image-driven (full 7-step protocol).
- `/polish --ref <path> --assets` — asset-lane audit for non-codeable art.
- `/polish --assets ingest` — register files dropped into `.gg/assets/inbox/`.
- `/polish --assets plan <slot>` — write component anatomy/build-spec for one slot.
- `/ref-ui --registry <url> --mode clone|adapt|remix` — ingest a registry reference.
- `/ref-ui --repo owner/name --component <name> --demo <url> --selector <css>` — source + rendered contract workflow for repo/live components.
- `/ref-ui --refs A=<url>#selector B=<url>#selector --mode remix --traits "..."` — capture one contract per label, gate each selected label, and aggregate the label gates.
- `/ref-ui --contract .gg/reference-ui/<id>/contract.json --verify <dev-url> --selector <css>` — re-run the reference gate.

For missing prerequisites or changed setup facts, read the existing
`C:/ggcoder-projects/uimaxxxing/commands/setup-polish.md` workflow internally: inspect, reuse,
propose missing preparation, approve consequential operations, configure, verify,
and resume the original request. Use its internal-continuation input branch: carry
the inspected project root and setup-relevant facts explicitly; retain the original
request separately for resumption, not as setup arguments. `/setup-polish` remains the explicit setup/refresh
shortcut; no mandatory command sequence. Discover supported host tools rather than
assuming `/setup-eyes` exists. Distinguish configured instructions from render verified
readiness. Setup does not authorize UI edits or adoption; curated refreshes require
a narrow approved diff. Cancellation preserves existing files.

### When to use the polish loop (automatically, without being asked)

Use the same `.gg/commands/polish.md` instructions for normal conversation;
no slash syntax or synthetic argument section is required. Classify by primary outcome
before triggers: blank or vague requests diagnose one bounded journey and recommend
one-or-zero changes; no app or style-pack writes before approval. An explanation-only
question stays inspection and explanation unless changes are requested. Narrow directed
work stays narrow. Reuse valid same-scope approval, including identical journey scope;
planning is not implementation approval. New scope and stricter specialist gates still
need approval. Pass original request, surface, constraints, approval scope, and expected
evidence internally; journey-plus-component work remains journey-led. Read canonical
`C:/ggcoder-projects/uimaxxxing/commands/ref-ui.md` for source-backed components and
`C:/ggcoder-projects/uimaxxxing/commands/asset.md` for ordinary scratch art using local recipes.
Read `C:/ggcoder-projects/uimaxxxing/commands/perf-ui.md` for explicit performance plans and
`C:/ggcoder-projects/uimaxxxing/commands/ingest-spec.md` for supplied-spec planning; neither authorizes
product code. Read `C:/ggcoder-projects/uimaxxxing/commands/blueprint.md` for product-wide, whole-app,
structure, or information-architecture requests; its recommendations are not
implementation approval. Specialists return result, retained approval scope, artifacts, verification
evidence, and unresolved gates internally. No unrelated source search for asset recipes;
ordinary measured performance fixes requested as implementation stay scoped in polish.

Use installed probes with `UIMAXXXING_EYES_NO_INSTALL=1`, inspect scripts before
starting them, and verify the explicit local target serves the intended root. Missing
browser or target support is a capability gap, not permission to install or claim readiness.

Within those boundaries, reach for the polish instructions or underlying eyes when:

<!-- BEGIN: polish-triggers -->

- `apps/desktop/src/views/main/styles/` is where CSS lives — the verification floor (`tsc`, `build`, `visual.mjs`, `measure-density.mjs`) runs after any edit here. uimaxxxing gap: desktop webview without dev server — until a served URL exists, the visual part of the floor is a drivah screenshot of the desktop window at 2560×1440, inspected.
- Interactive surfaces live under `apps/desktop/src/views/main/` — touching a `button`, `[role]`, or form control triggers `affordance.mjs`. For touch surfaces add `--pointer coarse`. Every control needs a unique accessible name: drivah and the in-app agent are first-class users.
- Data-bearing surfaces (card / list / table / panel) live under `apps/desktop/src/views/main/` — adding or removing one triggers `states.mjs --url <preview-url>` (read `verdicts`; grep `hints` never decide).
- Tokens live in `apps/desktop/src/views/main/styles/tokens/` (not created yet) — adding or renaming a token triggers `design-system.mjs`.
- Reference imagery: none in this project yet — any image 'matches the reference' claim triggers `visual.mjs --compare`, `drift.mjs`, and `squint.mjs`.
- Repo/registry/live-component references use `/ref-ui` — artifacts live in `.gg/reference-ui/<id>/`; final fidelity claims require `reference-gate.mjs` and `shape-drift.mjs` when a concrete silhouette is present. Scratch icons, ornaments, backgrounds, diagrams, and avatars use `/asset` — DNA + recipe + render + validation live under `.gg/assets/`.

<!-- END: polish-triggers -->

Fixed workflows live in `C:/ggcoder-projects/uimaxxxing/tools/workflows/` (run with the full
path and the no-install env, like the eyes). Run them without being asked:

- after any world pack install or reinstall → `pack-update.mjs`;
- before calling a gallery, component or UI change done → `page-sweep.mjs`
  with `--scale 2 --sharpness --baselines <dir>` (it reads the themes from
  `.gg/style-pack.md` §1a); not done until it exits 0 (`report.md` names each
  failed, new or unmeasured page, theme and check);
- after editing a brief builder or prompt, and after every generated image →
  `brief-loop.mjs`; fix the prompt, never the brief.

### Reference UI

Use `/ref-ui` when the user asks to copy, clone, adapt, remix, install, or take
construction from a repo, registry URL, shadcn-compatible install command, live
demo, or component library. Do not freehand from memory when the source and
rendered contract tools can inspect it.

Required artifacts before fidelity claims: `.gg/reference-ui/<id>/source.json`,
`decision.md`, `contract.json` (unless explicitly degraded) or multi-ref remix
`contracts/<label>.json` files, and `gate.json`. For multi-ref remix, `gate.json`
aggregates `.gg/reference-ui/<id>/gates/<label>.json` for every selected label.
Ask before guessing mode
(`clone`/`adapt`/`remix`), selectors, variants, selected traits,
license/provenance approval, or new dependencies. If the gate is missing or
failing, say **not verified** and ask how to proceed. If the reference contains
a concrete silhouette (logo/icon/book/device/card stack or hardware shape),
`shape-drift.mjs` is mandatory in addition to pixel drift.

### Asset lane

Use `/polish --assets` when a reference contains product renders, logos,
textures, cutouts, 3D objects, or hardware-like interactive controls that
CSS/DOM cannot honestly recreate. Never paste a flat image for an
interactive control; decompose into component anatomy first, then record
source, licensing, dimensions, provenance, files, and verification in the
asset manifest.

### Cascade contract

The CSS cascade entry is **`apps/desktop/src/views/main/index.css`**. Read it before adding any new
rule — its `@layer` / `@import` order decides which layer your declaration
belongs in.

### Where to add things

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

- None recorded yet — see `.gg/style-pack.md` §6 once it exists.

<!-- END: polish-off-limits -->

### When NOT to invoke /polish

- Docs-only changes, comments, formatting.
- Refactors covered by tests with no visual surface touched.
- Dev server isn't up AND the task doesn't require runtime verification.

### Capability-gap escalation

If a polish pass needs a probe that doesn't exist, surface the tradeoff
inline (same protocol as `## Eyes` escalation). Don't guess at visual
fidelity — log a `wish` with `ggcoder eyes log wish "<gap>"` and either
build the probe or fall back with the user's approval.
