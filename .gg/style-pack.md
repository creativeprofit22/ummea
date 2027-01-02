# Style Pack — `ummea`

> Per-project memory for the `uimaxxxing` methodology. Index, not archive
> — keep each section short. Detail belongs in commit messages, plan files
> (when warranted), and `.gg/sources.md`.

## 1. Reference fingerprint

> Source image + viewport + lighting/material vibe in one paragraph.

_Fill in during first reference-image turn._

## 1a. Experience contract

> Compact index of settled experience decisions from methodology
> `14-experience-coherence.md`. Keep missing evidence `unknown`; do not turn
> this into a persona dossier, route graph, transcript, analytics store, or
> implementation history.

### Display

**Main display:** 2560×1440 at 100%; recorded 2026-12-13.

Asked once on first contact (methodology `06-iteration.md`). Every viewport
sweep runs this display beside the defaults 390, 800 and 1280; while it is
unknown, sweeps run the defaults and the report says the user's display is
unknown.

### Themes

**Themes:** both; switched via media; recorded 2026-12-13.

Asked once on first contact by `/setup-polish`. `page-sweep` shoots only these
themes, switched this way, unless `--themes` / `--theme-via` say otherwise; while
it is unknown, sweeps shoot dark and light and the report says the themes were
assumed.

### Audience

| Role / context | Relevant knowledge | Vocabulary | Density / support needs | Evidence source |
| -------------- | ------------------ | ---------- | ----------------------- | --------------- |
| Owner: the one user of this personal app | Beginner editor | Plain words; pro terms behind disclosure | Low density, guided defaults, no painstaking editing | owner, via supa style-pack 7de30c35 §1a (2026-11-22) |
| Editing agent: the in-app agent | Reads tool descriptions, results and error text only | Exact, unambiguous wording; one meaning per term | Errors that name the cause and the next tool to call | owner, via supa style-pack 7de30c35 §1a (2026-11-22) |
| Driving agent: drivah | Reads the accessibility tree and clicks controls | Unique accessible names | Unique, named, reachable controls; zero hand steps | owner, via supa style-pack 7de30c35 §1a (2026-11-22) |

### Primary outcome

**User wording:** "very high quality videos" in "any aspect ratio", made by agent workflows from "a little direction", "without the painstaking editing". Source: owner, via supa style-pack 7de30c35 §1a (2026-11-22).

**Observable success state:** a finished video, ready to export in the requested aspect ratio, from one brief and with no hand editing. Source: owner, via supa style-pack 7de30c35 §1a (2026-11-22).

**System work hidden from the user:** _Unknown._

### Disclosure map

| Default-visible choices | Conditional choices | Expert-only choices |
| ----------------------- | ------------------- | ------------------- |
| Brief box, attach files, Start run, budget, Stop, Undo/Redo (naming the edit), the playing video, Export video, Show in folder | Setup rows when something is missing; reference style once a reference is attached; extra delivery ratios after an export; the failure notice after a failed run | Behind one named "More options" disclosure per region that summarises its state: edit kinds, job kinds, tracks, step limit, frame-level timing, keyframes, mixer tuning, export codec settings |

### Journey index

| Journey | Entry surface | Success surface / state | Carried context | Recovery route |
| ------- | ------------- | ----------------------- | --------------- | -------------- |
| J1 Brief → agent run → finished video | Start brief box, or Workspace agent rail composer | Final video playing on the stage after the reveal, Export video one click away | Brief, attached files, last run choices per project, aspect ratio into delivery | Stop in the status strip; Undo the run as one named step; a failed run pins one notice with what happened and the next step |
| J2 Reference video → replicate style | "Use as reference" on a media item, or attach in the brief | Learned style shown as the chosen style, then a run in that style | Reference choice; learned style chosen at once, earlier style one step away | Separate Learn style / Cancel analysis; stage and progress shown; refusals say what to attach instead |
| J3 Review and touch up | Stage + timeline, History drawer tab | Edit visible on the stage and named in Undo | Selection through undo/redo; unsaved edits marked | Undo/Redo name the edit; history names each edit |
| J4 Export and deliver | Reveal's "Export video", or Export & deliver drawer tab | File in the chosen folder, Show in folder | Project name as file name, last export folder, the video's own ratio | Separate Cancel export ending in Cancelled; replace an existing file or say why not; an edit during export says it stopped |
| J5 Provider keys setup | Setup list (Start or Settings), or any "Fix in Settings › <section>" link | Every needed row reads Ready | Which run was weakened; back to it after fixing | Not working says why and links the provider's key page |
| J6 New project and import | Start: brief box, New project, Reopen <last project>, recent list | Project open with its media Ready | Last project and folder; files through cancels | Import failure names the cause with one retry that works; reopen after restart is one click |

### Decision memory

| Decision        | Reason | Revisit when |
| --------------- | ------ | ------------ |
| Agent-first, not a copy of existing editors | Current editors keep a manual-labour experience (owner, via supa style-pack 7de30c35 §1a (2026-11-22)) | A brainstorm settles the direction |
| Beginner wording by default, pro terms behind disclosure | Owner is a beginner editor (owner, via supa style-pack 7de30c35 §1a (2026-11-22)) | The owner asks for pro terms up front |
| Not a generic SaaS look | Owner goal (owner, UX-1 phase brief, 2026-12-13) | The owner picks a reference that says otherwise |
| Agent operators are first-class users: unique named controls, exact error text | The in-app agent and drivah drive the app (owner, via supa style-pack 7de30c35 §1a (2026-11-22)) | A driven run finishes with zero hand steps |
| One-screen workspace around the stage: stage plus self-building timeline, run status strip (state, step, elapsed time, spend vs budget, jobs), agent rail, one drawer | supa's scrolling page of panels lost the run from view (UF.11, UX.10); owner pick, blueprint 2026-12-13 rec 1 | A journey needs a second full screen |
| Truthful about what, theatrical about how: real run and journal events choose what plays; the stage, timeline animation and crew only animate how | supa UX.9 truth rule; owner pick, blueprint 2026-12-13 rec 1 | The theatre slows or hides a core task |
| Brief-first start, no system file dialogs in any journey: a brief creates the project, files join in-app, Reopen last everywhere, no system confirm before a run | Native dialogs and lost reopen caused 50 of supa's 110 hand steps (C2, C3, C5); owner pick, blueprint 2026-12-13 rec 2 | The OS forces a native picker for a permission |
| Control rule: unique fixed verb + object names, state exposed (pressed, expanded, busy, value), start and cancel separate, status in live regions, errors name the fix (next control for the owner, next tool for the agent), no native selects | supa audits UF/UG/UH/UJ/UK and hand-step causes C1, C4, C7; owner pick, blueprint 2026-12-13 rec 3 | drivah or the agent still needs a hand step |
| Driven-step budgets, 0 hand steps: J6 ≤ 3, J5 ≤ 3 per key, J1 ≤ 4, J2 ≤ 5, J3 ≤ 3 per edit, J4 ≤ 3; a full teaser pass ≤ 13 driven (supa: 93 hand steps) | Makes "far fewer than 93" checkable per journey phase; owner pick, blueprint 2026-12-13 rec 3 | A journey's real backend needs more decisions |
| One setup list (Claude, media keys, stock keys, tools: Ready / Missing / Not working, what a missing one turns off) in a dialog named Settings, setup first; keys checked on save; every message points to Settings › <section> | supa UG.8, UK.1–UK.14; owner pick, blueprint 2026-12-13 rec 4 | Setup grows past one dialog |
| The reveal ends on the final video playing with Export video and Show in folder; reduced motion gets a still cut; export defaults to the video's own ratio and the project name | supa ST.7, UF.12–UF.14, UJ.14; owner pick, blueprint 2026-12-13 rec 5 | The reveal delays play or export |

<!-- prettier-ignore -->
A direction picked from a
[comparison preview](<file:///C:/ggcoder-projects/uimaxxxing/methodology/comparison-preview.md>) is recorded
here as a decision row — never as a `variant` prop, flag or dead branch in product code.

### Rule exceptions

| Check            | Rule | Where | Reason | Recorded |
| ---------------- | ---- | ----- | ------ | -------- |
| affordance | small-target | `input#key-*` | Keys panel uses unstyled browser controls until the styling/world-pack phase sizes them; owner chose a temporary exception (KEYS-1). | 2026-12-21 |
| affordance | small-target | `button#key-*` | Same as above: Save/Remove buttons in the Keys panel stay unstyled until the styling/world-pack phase (KEYS-1). | 2026-12-21 |
| affordance | small-target | `button` | Claude account "Sign in to Claude" and window error "Reload window" buttons stay unstyled (21 px) until the styling/world-pack phase; owner chose a temporary exception for each. | 2026-12-27 |
| a11y | contrast | `#key-*` | Only the disabled Save/Remove buttons in the Keys panel fail (browser default grey; WCAG 1.4.3 exempts inactive controls); owner chose a temporary exception until the styling/world-pack phase (KEYS-1). | 2026-12-21 |

<!-- prettier-ignore -->
A hard check's rule bent on purpose for this project: one row per exception, never
an edit to the tool. Format, rule names and Where targets:
[written exceptions](<file:///C:/ggcoder-projects/uimaxxxing/methodology/03-eyes.md#written-exceptions>). A
row without a real reason fails its check; accepted rows are listed in the check's
output and report, never hidden.

§1a stores stable audience, outcome, journey, disclosure, and rationale
choices. §1b stores settled screen structure, navigation and responsive layout. §6 stores prohibited visual choices; §7 stores external provenance;
§8.1 stores per-turn edits and verification results.

## 1b. Structure contract

> Settled product-wide structure decisions from
> [`/blueprint`](file:///C:/ggcoder-projects/uimaxxxing/commands/blueprint.md). Only approved choices;
> proposals and rejected options stay in `.gg/plans/`. Keep it short.

### Screen map

| Screen | Route | Group | Reached from | Focal point |
| ------ | ----- | ----- | ------------ | ----------- |
| Start | `#start` | Home | Launch with no open project; "Projects" in the Workspace top bar | Brief box "What should we make?" with attach, beside "Reopen <last project>" |
| Workspace | `#project` | Project | Start (brief, Reopen, recent, New project); launch reopens the last project | The stage (program monitor, crew, reveal) |
| Settings | `#settings`, in-app dialog named "Settings" | Setup | "Settings" in the top bar; every "Fix in Settings › <section>" link | Setup list: ready or missing |

**Navigation model:** hub-and-spoke of two screens (Start ↔ Workspace) plus one in-app Settings dialog; hash routes so a driver can open each directly. Inside the Workspace nothing navigates away: one drawer with at most 7 tabs (Media, Reference style, Captions, Audio, Export & deliver, History), active tab marked `aria-current`. Recorded 2026-12-13 (blueprint rec 1, 2, 4).

**Composition rules:** one focal point per screen (brief box, stage, setup list). The Workspace is a fixed full-window shell with no page scroll; only regions scroll inside. Regions: top bar (project, Undo/Redo, Projects, Settings); agent rail; stage; run status strip under the stage, always visible; self-building timeline full width at the bottom; drawer. Each region leads with its beginner default and one primary action; pro controls sit behind one named "More options" disclosure that summarises its state. Every panel: header with a verb + object action, body, and its empty, loading, error and success states. Recorded 2026-12-13 (blueprint rec 1, 3, 5).

**Responsive strategy:** 2560×1440: agent rail left, stage centre, drawer right, timeline full width below. ≤ 1280: drawer becomes an overlay opened from its tabs. ≤ 800: agent rail joins the drawer tabs. 390: one column — top bar, status strip, stage, then a bottom tab bar (Agent · Timeline · Media · Export); the timeline becomes a compact strip; no page scroll at any size. Recorded 2026-12-13 (blueprint rec 1).

## 2. Material lexicon

> The ≤ 6 materials this project uses. Each gets a CSS surface token. See
> methodology `04-research-and-rhyme.md`.

### 2.1 Surface tokens

_Fill in during first reference-image turn._

### 2.2 Textures

_Fill in if/when SVG turbulence textures are introduced._

### 2.3 Signature moment + motion tokens

> The unforgettable moment in one sentence, the easing vocabulary, and the
> reduced-motion strategy. For a **cinematic / scroll-choreographed /
> motion-heavy / multi-layer** surface, the exact values live in a
> reproduction-grade build-spec — link it here and keep this section terse.
> See methodology [`05-spec.md`](file:///C:/ggcoder-projects/uimaxxxing/methodology/05-spec.md).

**Unforgettable moment:** _one sentence — if you can't name it, the surface
has no signature._

<!-- prettier-ignore -->
Apply the [§08 gate](<file:///C:/ggcoder-projects/uimaxxxing/methodology/08-liveness.md>); load
[motion craft](<file:///C:/ggcoder-projects/uimaxxxing/methodology/motion-craft.md>) on demand for selection,
implementation or critique. Record purpose, frequency, input method, functional
context, selected behavior (including no motion), rationale and verification here.
The signature can be static. Reuse project tokens; these curves are examples,
not mandatory defaults.

**Easing tokens:**

| Token        | Curve                               | Used for          |
| ------------ | ----------------------------------- | ----------------- |
| `smoothEase` | `cubic-bezier(0.22, 1, 0.36, 1)`    | Reveals, fades-up |
| `hoverEase`  | `cubic-bezier(0.34, 1.56, 0.64, 1)` | Hover overshoot   |

**Reduced-motion strategy:** _Remove, replace or reduce nonessential motion
while preserving final states, information and controls; stillness is valid.
Record explicit no-motion/cancellation paths for completion, focus and cleanup,
not reliance solely on animation/transition end events._

**Verification:** _Source inspection + runtime observation for timing/easing/origins
and interruption. The `liveness.mjs` animation-count ratio no longer fails at zero
(stillness is an observation) and cannot prove cadence, easing or meaningful
feedback; its click timing is synthetic pointerdown→next-frame timing, not proof
of visible feedback. Contextually inspect failures; never restore motion to
satisfy it. Verify interruption and final states with `journey.mjs`._

**Build-spec:** _link to `.gg/build-spec/<surface>.md` if this surface
tripped the §05-spec complexity trigger; otherwise "none — carried in this
style-pack."_

## 2a. World brief

> The world this UI borrows from, described in the same fields for every genre.
> The world lives on surfaces, chrome, layout, wording and motion, never on
> control behaviour: controls stay native and familiar. Name the pack; never
> restate its content here. Guidance:
> [world craft](file:///C:/ggcoder-projects/uimaxxxing/methodology/world-craft/README.md); light token
> and depth recipes: [world core](file:///C:/ggcoder-projects/uimaxxxing/tools/world/core/README.md).

**Pack:** _`file:///C:/ggcoder-projects/uimaxxxing/tools/world/packs/<id>/` (one genre pack), or `none`._

**Installed:** _`<dest>` and `<dest>/world-pack.lock.json` from the [world install](file:///C:/ggcoder-projects/uimaxxxing/tools/world/install/README.md), or `none`._

**Object:** _The one physical thing the UI is made of._

**Era:** _The period it comes from._

**Materials:** _Within the §2 cap of ≤ 6; each maps to a §2.1 surface token._

**Light:** _azimuth `315deg` · elevation `45deg` · intensity `0.8` · temperature
`5500` (the light token; every shadow, bevel and highlight takes its values from it)._

**Depth planes:** _Three or four, back to front, values fixed per plane. Text or
rules cut into a plane use the `carved` recipe at that plane's depth._

| Plane     | Shadow           | Blur | Contrast | Motion |
| --------- | ---------------- | ---- | -------- | ------ |
| _base_    | _flat_           | _0_  | _low_    | _none_ |
| _surface_ | _pressed_        | _…_  | _…_      | _…_    |
| _raised_  | _raised_         | _…_  | _…_      | _…_    |
| _overlay_ | _raised, deeper_ | _…_  | _…_      | _…_    |

**Voice:** _How labels and messages sound in-world, still plain enough to act on._

**Motion signature:** _One characteristic movement._

**Sound palette:** _The few sounds that go with it, or `none`._

**Intensity per surface:** _chrome · surfaces · layout · wording · motion, each
`off` / `subtle` / `medium` / `full`._

**Text on material:** _Per tier (display · headings · body · controls): `painted`,
`cut in`, `raised`, `cast` or `inlaid`, and the depth it takes, declared as
`--world-text-relief` on that text. Body text and controls default to `painted`
for legibility._

**Reference deficits:** _From audit step 3a: each place the reference is physically
implausible or silent, with `match` / `exceed` / `out of scope`. Each `exceed` is a
deliberate departure, marked `diverge` in the `world-match` regions file._

## 3. Material map (per component)

> Which material lives on which component. One line per component.

_Fill in during first reference-image turn._

## 4. Tokens

### 4.1 Palette

> Extracted via `palette.mjs`. Locked once approved.

_Fill in during first reference-image turn._

Status tones (closed list, `templates/status-tones.json`). Each tone keeps one
component design and changes only these colours and its icon; the icon and the
word always show, so colour is never the only signal.

| Tone    | Surface | Text | Accent | Word    | Icon  | Contrast floor                        |
| ------- | ------- | ---- | ------ | ------- | ----- | ------------------------------------- |
| success |         |      |        | Success | check | text ≥ 4.5:1, accent ≥ 3:1 on surface |
| warning |         |      |        | Warning | alert | text ≥ 4.5:1, accent ≥ 3:1 on surface |
| danger  |         |      |        | Error   | cross | text ≥ 4.5:1, accent ≥ 3:1 on surface |
| info    |         |      |        | Info    | info  | text ≥ 4.5:1, accent ≥ 3:1 on surface |
| neutral |         |      |        | Note    | dot   | text ≥ 4.5:1, accent ≥ 3:1 on surface |

### 4.2 Fonts

> Family count ≤ 5. Roles: display / body / mono / numeric / accent.

_Fill in during first reference-image turn._

Functional text floor: _fill in from the reference_ — the smallest size for
labels, captions, helper and error text, and table cells ([§12 rule 15](file:///C:/ggcoder-projects/uimaxxxing/methodology/12-a11y.md)).
Separate from §10 rule 2's 16px input size, which stays unchanged.

### 4.3 Density tokens

> Container-query driven. Bands: compact / comfy / roomy.

_Fill in during first reference-image turn._

### 4.4 Shadow recipes

_Fill in if/when depth physics are non-trivial. Use the world core depth
recipes (`--world-shadow-raised`, `--world-shadow-carved`, `--world-shadow-pressed`),
which take their offsets and colours from the light token (`--world-light-dx`,
`--world-light-dy`, `--world-highlight`, `--world-shade`) set in §2a; never
hand-pick shadow values._

## 4a. Asset inventory

> Compact index only. Detailed prompts, licensing, crops, component anatomy,
> and verification live in `.gg/assets/manifest.json` and
> `.gg/assets/slots/<slot>.md`; complex interactive/3D surfaces link to
> `.gg/build-spec/<surface>.md`.

| Slot                            | Type | Source | File | Interactive? | Verification |
| ------------------------------- | ---- | ------ | ---- | ------------ | ------------ |
| _Fill in when asset lane runs._ |      |        |      |              |              |

Keep this table to one line per slot. If the row needs more than a sentence,
move detail to `.gg/assets/slots/<slot>.md` and link it from the `Slot` cell.

## 5. Conventions

> Project-specific patterns: naming, CSS architecture, component boundaries.

_Fill in as conventions emerge._

## 6. Off-limits

> Aesthetic choices explicitly forbidden for this project. See methodology
> `04-research-and-rhyme.md`.

_Fill in during first reference-image turn._

## 7. Provenance

Provenance lives in [`.gg/sources.md`](./sources.md). Cite inline at recipe
sites as `/* see sources#<id> */`.

## 7a. Targets

> The active platform targets for this project + the universal token
> system. Default `web, mobile-web`. `native` / `desktop` are opt-in lanes
> — additive, never gating (a native/desktop failure is a lane warning, it
> does not block the web defaults). See
> `file:///C:/ggcoder-projects/uimaxxxing/templates/app-addendum.md`.

**Active targets:** _`web, mobile-web` (default). Add `native` / `desktop`
when opting in via `/setup-polish --targets`._

**Universal token system:** _Tamagui / Unistyles / restyle / plain-CSS —
name the one this project authors in. See app-addendum §single-source._

<!-- The three subsections below are stubs filled in ONLY when `native` is
     an active target. Detail lives in the app-addendum / build-spec. -->

### 7a.1 Safe-area map _(native only)_

_Fill in once `native` is active: which surfaces honour
`useSafeAreaInsets()`, status-bar / notch / home-indicator handling._

### 7a.2 Navigation tree _(native only)_

_Fill in once `native` is active: the tab / stack / modal-sheet navigator
tree. Back is a stack pop, not a URL._

### 7a.3 Platform conventions _(native only)_

_Fill in once `native` is active: per-platform iOS HIG vs Android Material
decisions (typography, controls, transitions, back-gesture)._

<!-- prettier-ignore -->
For motion, gestures, screen transitions and haptics in a native target, load
[native motion](<file:///C:/ggcoder-projects/uimaxxxing/methodology/native-motion.md>) on demand and
record which verification tier each decision rests on (web preview, development
build, simulator or emulator, release build, representative device). §08 still
decides whether anything animates.

### 7a.4 Mobile-web & translucency decisions _(always active)_

<!-- prettier-ignore -->
Load [mobile craft](<file:///C:/ggcoder-projects/uimaxxxing/methodology/mobile-craft.md>) on demand for
phone-browser symptoms. Record the decisions here, each with its scope:

- **Viewport height:** _which surfaces use `100dvh` (app shell, bottom-pinned
  chrome) and which use `min-height: 100svh` (hero, first screen). `100vh` is
  not a default._
- **Hover & press:** _hover gated behind `@media (hover: hover) and (pointer:
  fine)`; the touch press state; the activation/cancellation path that does not
  depend on it._
- **Scoped resets:** _where `user-select: none`, `touch-action` (and which
  axis) and `overscroll-behavior` are applied — controls and scrollers only,
  never `body`. Zoom is never disabled._
- **Safe areas / keyboard:** _`viewport-fit=cover`, which `env()` insets are
  padded, and any `interactive-widget` choice._
- **Translucency:** _which surfaces are translucent and what their readable
  solid alternative is under `prefers-reduced-transparency: reduce`,
  `prefers-contrast: more` and the `@supports` fallback (§12 rule 10). Opaque is
  a valid answer; no glass aesthetic is required._
- **Evidence tier:** _which of the above are code-inspected, emulated, or
  confirmed on a real phone. Absent hardware is recorded, not implied._

### 7a.5 Installed component libraries _(always active)_

<!-- prettier-ignore -->
Load [library craft](<file:///C:/ggcoder-projects/uimaxxxing/methodology/library-craft.md>) on demand
when an installed component misbehaves or a new one is implied. Record here:

- **Inventory and versions:** _which library owns dialogs, menus, toasts,
  tables — and the resolved version of each, not just the declared range._
- **Platform facilities preferred:** _where the project uses `<dialog>`,
  popover, native inputs or framework built-ins instead of a dependency._
- **Styling route:** _how the library's own styles are overridden (per-part
  classes, unstyled, headless) and which theme source drives it._
- **Additions:** _any dependency added, with the reason and the date it was
  approved. Nothing is installed, upgraded or replaced without that approval._

## 8. Verification — trigger table

After **any** CSS change, run the four defaults. Then opt in by domain.
Full table in `methodology/03-eyes.md`.

| Always                                         | When this changed, also                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------- |
| `tsc --noEmit`                                 | —                                                                                       |
| `vite build` (or project equivalent)           | —                                                                                       |
| `node eyes/visual.mjs` at primary viewport     | —                                                                                       |
| `eyes/measure-density.mjs` at primary viewport | —                                                                                       |
|                                                | Animation / motion / audio → `liveness.mjs`                                             |
|                                                | Interactive / focus / hit target → `affordance.mjs`                                     |
|                                                | New data-bearing surface → `states.mjs --url <url>`                                     |
|                                                | New token / material / font → `design-system.mjs`                                       |
|                                                | List-card row resizing → `inflation.mjs`                                                |
|                                                | Reference-match claim → `drift.mjs` + `squint.mjs`                                      |
|                                                | Multi-viewport sensitivity → density at 1600 + 1920 + the §1a display                   |
|                                                | New ARIA / keyboard pattern → `a11y.mjs`                                                |
|                                                | Typography spec change → `measure-text.mjs`                                             |
|                                                | New reference image → `palette.mjs` + `extract-region.mjs`                              |
|                                                | New raster/SVG asset → `visual.mjs` + `drift.mjs` + `squint.mjs`                        |
|                                                | Interactive asset/component → `affordance.mjs` + `a11y.mjs` + `liveness.mjs`            |
|                                                | 3D/canvas/WebGL asset → `liveness.mjs` + `cwv.mjs --throttle 3g` + a11y fallback review |

### 8.1 Session changelog

> One row per turn. ≤ 200 chars. Detail lives in the commit message and
> (when warranted) the plan file.

| date                     | change | probes + deltas | pass/fail |
| ------------------------ | ------ | --------------- | --------- |
| 2026-12-21 | KEYS-1: Provider keys panel (4 rows: password field, Save/Remove, status) under Claude account; no CSS | affordance pass (8 small-target excepted), a11y: disabled-only contrast, drivah 2560×1440 | pass |
| 2026-12-25 | Claude account: expired sign-in message + existing Sign in button; no CSS | drivah on the built app at 900×600: expired → sign-in → signed in; visual, a11y pass; affordance pass (1 small-target excepted) | pass |
| 2026-12-27 | Window error screen: what broke, projects saved, Reload window button; no CSS | drivah on the built app at 900×600: forced error → message → reload → app back; visual, a11y pass; affordance pass (1 small-target excepted) | pass |
| 2027-01-01 | SOUND-3: ElevenLabs row in Provider keys; no CSS | drivah on the dev app at 2560×1440; visual, a11y, affordance pass on a static page (existing exceptions); page-sweep blocked: no served URL | pass |

## 9. Liveness

> Per methodology `08-liveness.md`. Catalog of ambient cadences,
> reduced-motion overrides, optimistic-UI rollbacks.

### 9.1 Ambient cadences

> Optional signals only: name + purpose + element + contextual cadence (if any).
> Keep data/status updates independent; link settled decisions in §2.3 rather
> than duplicating decision memory.

_Fill in as ambient signals are introduced._

## 10. States

> Per methodology `09-states.md`. ≥ 5 states per data-bearing surface.

### 10.1 State inventory

| Surface   | empty | loading | error | success | partial | offline |
| --------- | ----- | ------- | ----- | ------- | ------- | ------- |
| _Fill in_ |       |         |       |         |         |         |

### 10.2 Interaction spec

> Fill this for every interactive control **before any CSS** ([`02-protocol.md`](file:///C:/ggcoder-projects/uimaxxxing/methodology/02-protocol.md#interactive-controls--spec-build-measure)),
> then measure the build against it before claiming done. Pick the numbers from the control's
> perceived weight ([weight to motion](file:///C:/ggcoder-projects/uimaxxxing/methodology/world-craft/weight-to-motion.md)); generate
> any spring with `tools/curve/`. The probes `press-timing.mjs`, `paint-bounds.mjs` and
> `states.mjs --distinct` read the ` ```json interaction-spec ` blocks below, so the block is the
> source of truth and the table is the human summary.

One table and one block per control. Write `n/a` for a state the control does not have, never leave it blank.

| Control   | rest | hover | focus-visible | pressed | released | disabled | pending | reduced motion | forced colours | no-JS |
| --------- | ---- | ----- | ------------- | ------- | -------- | -------- | ------- | -------------- | -------------- | ----- |
| _Fill in_ |      |       |               |         |          |          |         |                |                |       |

- **Geometry:** travel in px when fully seated (`geometry.travelPx`); the container the paint must stay inside (`"self"` or an ancestor selector) and its inset in px (`geometry.insetPx`, negative lets a shadow or focus ring spill out by that much).
- **Timing:** press start to seated (`pressMs`), minimum hold after release (`holdMs`), release to back at rest including the hold (`settleMs`), overshoot limit in px (`overshootPx`), the curves by name, and overrides under reduced motion.
- **Distinctness:** the state pairs that must look different (rest vs hover, rest vs pressed, pressed vs released after the hold) and the smallest difference that counts, so a change that only alters shading cannot pass unnoticed.

Example (a plain 2 px push button; replace it):

```json interaction-spec
{
  "control": "primary-button",
  "selector": ".btn",
  "depth": { "axis": "y" },
  "geometry": { "travelPx": 2, "container": "self", "insetPx": -6 },
  "timing": { "pressMs": 0, "holdMs": 0, "settleMs": 150, "overshootPx": 0 },
  "reducedMotion": { "settleMs": 150 },
  "states": ["rest", "hover", "focus-visible", "pressed", "released", "disabled"],
  "paint": { "states": ["rest", "hover", "pressed"] },
  "distinct": {
    "pairs": [
      { "a": "rest", "b": "hover", "minLuma": 1 },
      { "a": "rest", "b": "pressed", "minStructure": 0.1 }
    ]
  }
}
```

## 11. Affordance

> Per methodology `10-affordance.md`. Hit-target floor, focus-ring accent
> per surface.

### 11.2 Focus-ring accent

> Per-surface accent: e.g. "side-rail = brass halo, buttons = cyan ring".

_Fill in once focus styling lands._

## 12. Accessibility

> Per methodology `12-a11y.md`. Keyboard nav model, contrast budget,
> forced-colors decisions.

_Fill in once nav lands._

## 13. Sound

> Per methodology `13-sound.md`. ≤ 4 cues per surface.

### 13.1 Audio palette

| Cue                                    | Trigger | Frequency | Duration |
| -------------------------------------- | ------- | --------- | -------- |
| _Fill in if this project ships sound._ |         |           |          |
