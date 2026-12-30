# Agent layer: research decision (AGENT-R1)

Researched 2026-12-12 with /research2 in decision mode. Written as research before anything was built; the Route change below and the Tools "Built" table record what later phases built. Every speed claim marked "unverified" needs a `/bench` run in a later phase.

Local sources: supa-video-produzah at `7de30c35` (cited as `7de30c35:<path>`, on `origin/main`), gg-framework-fork at `e4d8e2ca`, supah-crm at `e5b35f2`, and this repo. Corpus sources are pinned GitHub permalinks.

Scope: port vs depend, licence, which engine modules to keep, how a Claude-only agent understands audio and video, tool consolidation, testing with a fake model. Gemini is out for now (owner decision); a later audio/video model gets only a seam, not a design.

## Route change (AGENT-1)

Owner decision, 2026-12-12: ummea reaches Claude through the owner's Claude plan, using the gg-framework-fork method. ummea runs its own pinned Claude Code (the binary that ships with `@anthropic-ai/claude-agent-sdk` 0.3.329, Claude Code 2.1.329) with its own login folder (`<app data>/claude-code/config`), driven through the Agent SDK's `query()`. Claude Code runs the agent loop, compaction and prompt caching.

- Built: `packages/agent` holds the tool contract (from supa `tools/agent-tool.ts`, effects `read`/`write`), an in-process MCP tool server, the run driver and a cost estimate at API prices. The SDK `query` is injected, so the package never imports the SDK (dependency-ban test). `apps/desktop/src/bun/claude-code.ts` offers sign-in, status and sign-out; `agent-transport.ts` passes the real `query`. Provenance: `packages/agent/NOTICE.md`.
- Superseded below: the "Decision" paragraph's `ModelTransport`, the module table's loop, compaction, Messages wire, session, children and approval-gate rows, the cache-breakpoint notes, the "Where it lands" lines for `apps/desktop/src/bun/agent/` with a Messages transport, Claude keys in the keychain via `Bun.secrets`, and the Bun transport request checks, and "Testing with a fake model" (now a fake Claude Code that talks to our tool server, `packages/agent/src/testing`). Also superseded and never built: the module table's `questions/` (ask-user), `tools/deferred-tools.ts` with `load_tools`, and `structured/` rows; the seam section's `ModelTransport` (the engine takes an injected `QueryFn`, `packages/agent/src/run.ts`); and the Prompt section (the built prompt is `packages/agent/src/prompt.ts`, with what was dropped in `packages/agent/NOTICE.md`).
- Still stands: tools and their consolidation, `inspect_media` (status 2026-12-17: built as `measure`, `view_frames` and `read_transcript`, see Tools), media understanding, and permission tiers (AGENT-2, as reworded below to match `packages/agent/src/policy.ts`).
- Risk: Anthropic's Agent SDK terms say third-party products may not offer claude.ai login without approval. Fine for the owner's own use; check before any release (compliance-guard), and keep an API-key route in mind.

## Decision

Port supa's MIT agent engine (`packages/video-agent`) into a new ummea package, `packages/agent`, trimmed. Do not depend on the published `@kenkaiiii/gg-agent` / `gg-ai`: they are AGPL-3.0-only. The engine runs in the Bun process, talks to Claude through one injected `ModelTransport`, and keeps zod as its only runtime dependency.

The agent gets eyes and ears from tools, not from a second model: one `inspect_media` tool returns a word transcript, silences, loudness, scene cuts and a few sampled frames. All but the transcript come from the FFmpeg 8.1.2 build ummea already pins. The transcript comes from AssemblyAI (owner decision: reliable and fast, already proven in supa), so there is nothing new to download.

Start with 10 eager tools plus a few deferred ones, with a ceiling of about 25. Supa's 107 tools fold into 15 generic tools; 16 are dropped because Claude does that work in its own reply.

## Licence

**Facts (checked):**

- supa's `packages/video-agent` is ported from gg-framework at `8daae749` (2026-10-05), plus later fixes `c5018a4a`, `987257de`, `10241229`, `44a02467` (all 2026-10-08 to 10-21), under MIT; `NOTICE.md` holds the licence text and a per-file source map (`7de30c35:packages/video-agent/NOTICE.md`). The base commit's `LICENSE` reads "MIT License, Copyright (c) 2025 KenKai".
- gg-framework changed to AGPL-3.0-only in `12da5c3a4` on 2026-11-04 ("Update license from MIT to AGPL-3.0-only with NOTICE files…"). `gg-agent` was version 5.91.0 on both sides of that commit: MIT before, AGPL after. Every fork package now says `AGPL-3.0-only`.
- The published `@kenkaiiii/gg-agent` and `@kenkaiiii/gg-ai` 5.100.1 (installed in supah-crm) are `AGPL-3.0-only` in `package.json` and ship an AGPL `LICENSE`.

**What the rebuild uses:** the MIT copy only. ummea's port starts from supa's ported files at `7de30c35` and keeps a `NOTICE.md` with the MIT text and the source map (updated to name ummea paths). AGPL gg-framework code after 2026-11-04 is ideas only: read, never copied. The same goes for Blobbies (AGPL), which supa already used only for ideas.

**If the app is ever distributed:**

- MIT engine: fine in a closed or paid app, as long as the notice ships with it.
- Depending on the AGPL packages instead would make the whole app AGPL when shipped: source offered to every user, including network users. That is the reason not to depend on them.
- Two neighbours to watch, not decided here:
  - the pinned Gyan FFmpeg build is configured `--enable-gpl --enable-version3` (GPLv3). Shipping it as a separate program is a licence task (notice plus source offer) for the release phase.
  - AssemblyAI is a paid cloud service, not shipped code: no licence to carry, but its terms and the audio upload belong in the privacy notice.
- Use the compliance-guard skill before any release. This section is engineering triage, not legal advice.

**Side finding (unrelated):** supah-crm's `packages/agents` depends on the AGPL 5.100.1 packages. That matters only if supah-crm is distributed.

## Modules: port, adapt, drop

Supa's engine is 9,463 lines of shipped source (tests excluded) in 41 files.

| Module (supa path under `packages/video-agent/src`)                                                                        | Verdict                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                 |
| -------------------------------------------------------------------------------------------------------------------------- | ------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `loop/` (agent-loop, agent, tool-execution, history-repair, events, event-stream, redaction, well-formed, tool-call-hints) | Port                      | The core. Keep the strike rule (3 identical failures stop the run) and `maxToolErrorRounds`.                                                                                                                                                                                                                                                                                                          |
| `loop/tool-result-budget.ts`, `compaction/` (compactor, token-estimate, tool-output-pruner)                                | Port                      | Pruning starts at 50 %; compaction triggers at 85 % of `contextWindow − maxTokens` (`7de30c35:docs/features/agent-engine.md:29`).                                                                                                                                                                                                                                                                     |
| `model/` (types, transport, anthropic-wire, strict-schema, errors, error-classification)                                   | Port                      | `anthropic-wire.ts` holds the cache breakpoints: 1-hour on tools, system and user turns, 5-minute on the tool-loop tail, never more than 4 (`agent-engine.md:166-177`).                                                                                                                                                                                                                               |
| `content/image-budget.ts`, `content/image-size.ts`                                                                         | Port                      | Oldest tool images are dropped first; images are charged by pixel size (a 512 × 288 frame = 209 tokens, `agent-engine.md:162`). Raise the 20-image default only after a test: the API allows 100 per request on 200k models, but more than 20 images tighten the per-image size limit ([Anthropic vision docs](https://platform.claude.com/docs/en/build-with-claude/vision#image-limits-and-costs)). |
| `questions/` (ask-user, ask-user-tool)                                                                                     | Port                      | Used only for the ask tier below and for real taste or brief conflicts.                                                                                                                                                                                                                                                                                                                               |
| `tools/deferred-tools.ts`, `tools/agent-tool.ts`, `tools/output-check.ts`                                                  | Port, adapt               | Deferred catalog plus `load_tools` saved about 62 % of tool characters per request in supa (`agent-engine.md:103`). Replace the `read`/`propose`/`job` effects with the tiers below.                                                                                                                                                                                                                  |
| `session/` (agent-session, session-entry, session-restore, session-store)                                                  | Port, adapt               | Supa's sessions were written by Rust. In ummea a Bun `SessionStore` writes the same linear JSONL. Keep `fixtures/agent-session-v1.jsonl` and its test.                                                                                                                                                                                                                                                |
| `structured/`                                                                                                              | Port                      | Small; needed for any tool that wants a checked JSON answer from Claude.                                                                                                                                                                                                                                                                                                                              |
| `testing/` (fake-transport, memory-session-store, image-fixtures)                                                          | Port                      | See Testing.                                                                                                                                                                                                                                                                                                                                                                                          |
| `children/` (runner, child-agent-tool, scheduler, receipt, report, role, fence, stored-result)                             | Port last, off by default | The generic read-only child runner. Supa's benches found the orchestrator never delegated: 0 of 6 (`7de30c35:docs/benchmarks/editor-specialists.md:9-12`) and 0 of 9 with helpers sent eagerly (`writer-helpers.md:9-14`). Offer `spawn_agent` only once a `/bench` shows a gain.                                                                                                                     |
| `tools/approval-gate.ts`, `tools/argument-digest.ts`                                                                       | Drop as written           | It denies every non-read tool without a handler and binds one approval per call (`agent-engine.md:113-133`). That is the proposal-then-approve flow AGENTS.md forbids. Replace it with a ~30-line tier check (below).                                                                                                                                                                                 |
| Desktop specialists (`run_specialists`), writer helpers (`run_helpers`, `run_review`)                                      | Drop                      | No measured gain (see above); they also add prompt sections.                                                                                                                                                                                                                                                                                                                                          |

**Permission tiers (replace the gate).** Each tool declares its tier:

- `auto`: local and undoable. It runs at once, and its edits land in the journal (`apps/desktop/src/bun/journal.ts` already records `actor: "agent"` and `runId`).
- `budget`: a paid job. It runs without asking if the project's budget (set per project, never per run) covers the estimate. Over budget, it asks through the policy's injected ask; a missing or invalid estimate is denied.
- `ask`: publishing, controlling other apps, scripts outside the sandbox, rights changes. It asks through the policy's injected ask (the app supplies it; there is no `ask_user` tool), and denies if the user says no or the request is aborted.

No tool demands a "reason" field: drop supa's `presetReason` (`7de30c35:apps/desktop/src/agent/editorAgentPrompt.ts:49`).

**Where it lands:** (all but `packages/agent` superseded by Route change, AGENT-1)

- `packages/agent`: the engine. Generic; no ummea imports, no `node:`, no `process`, no `fetch`.
- `apps/desktop/src/bun/agent/`: the Claude transport (Bun `fetch` to the Messages API with streaming), the JSONL session store, and the tools. Tools call `@ummea/core` commands and FFmpeg.
- Keys stay in the OS keychain through `Bun.secrets`, with the pattern from supah-crm `apps/desktop/src/bun/secrets.ts` (the error is rethrown without its cause, so the value is never echoed).
- Supa's native request checks move into the Bun transport:
  - body ≤ 8 MiB, `model` starts with `claude-`, `max_tokens` ≤ 32,000;
  - 90 s idle timeout, 20 min total;
  - the cost ledger (`7de30c35:docs/features/agent-engine.md:16-29`).

## Media understanding without Gemini

Claude cannot take audio input. It can read text and images. So tools turn audio and video into those two forms. Supa already did half of this (frame sets in ADR 0010, a PySceneDetect-port shot detector `content-v1`, local NeMo plus AssemblyAI transcription, beats and mood models), but in Rust plus a Python/ONNX runtime folder. ummea needs a leaner set.

**Recommendation: one `inspect_media` tool** with a `what` list. It runs one FFmpeg pass per asset for the measured parts, caches the results by source digest, and returns short text plus at most a few images:

| Part       | How                                                                                                                                                                                                                                                                                                                                                                                                             | New download                                                 | Cost per call (unverified until `/bench`)                                                                                                                                                                                                                 |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Silences   | `silencedetect=noise=-35dB:d=0.4`, as start/end spans in seconds                                                                                                                                                                                                                                                                                                                                                | None: in the pinned 8.1.2 build (checked: `ffmpeg -filters`) | One audio decode pass, shared with loudness. Cheap.                                                                                                                                                                                                       |
| Loudness   | `ebur128=peak=true:framelog=info` (not `verbose`: its frame lines are hidden at `-loglevel info`): integrated LUFS, loudness range, true peak, 1-second short-term series                                                                                                                                                                                                                                       | None                                                         | Same pass.                                                                                                                                                                                                                                                |
| Scene cuts | `scdet` threshold 6 on a 320 px-wide copy; score ≥ 10 = hard cut, 6–10 = soft (marked for review); the same decode also writes 64x64 frames at the reference sample rate, and `findGradual` (`reference.ts`) adds gradual cuts (wipes, dissolves), and `reference-cuts.ts` adds hard cuts between look-alike scenes from every frame at 80x45 grey, so pacing notes use hard plus gradual cuts like a reference | None                                                         | One video decode at low size. Cheap.                                                                                                                                                                                                                      |
| Frames     | A contact sheet (`fps`, `scale`, `tile`, one JPEG, at most 1568 px long edge), or single frames at chosen times (`grabFrame`)                                                                                                                                                                                                                                                                                   | None                                                         | One decode pass. A 512 × 288 still is 209 tokens, and a 1000 × 1000 sheet is 1,296 tokens ([vision docs](https://platform.claude.com/docs/en/build-with-claude/vision#image-limits-and-costs)).                                                           |
| Transcript | AssemblyAI: FFmpeg extracts mono 16 kHz FLAC, then upload, transcribe (`assemblyai-stt-3-7`, falling back to `universal-2`; language detection, speaker labels, filler words kept), poll, map word timings in ms, delete                                                                                                                                                                                        | None: an API key in the OS keychain                          | About $0.23 per hour of audio ($0.21 model + $0.02 speaker labels; universal-2 $0.15) to the user's account (rechecked 2026-12-12, [pricing](https://www.assemblyai.com/pricing.md)). Network-bound; cached per source digest, so it runs once per asset. |

**Why AssemblyAI, not local whisper:** the owner prefers it, and supa already runs it in production (`7de30c35:docs/adr/0030-cloud-transcription-provider.md`). It returns word timings and speaker labels, needs no GPU, no model download and no `/bench` of local speed. Local whisper.cpp stays a fallback idea only (the pinned Gyan 8.1.2 build has no `whisper` filter, checked with `ffmpeg -filters`).

**How it runs in ummea (ported from supa ADR 0030, Rust moved to Bun):**

- The key lives only in the OS keychain through `Bun.secrets`; it is never returned to the UI, logged or written to a file.
- Bun `fetch` to `api.assemblyai.com`: `POST /v2/upload`, `POST /v2/transcript`, poll every 3 s with a 60-minute deadline, then `DELETE /v2/transcript/{id}` after success, failure, timeout or cancel (that also deletes the upload).
- 429, 5xx and network errors get up to 4 attempts (3 retries) with backoff, honouring `Retry-After`. Errors are named: `assemblyai_key_missing`, `assemblyai_key_rejected`, `assemblyai_unavailable`, `assemblyai_failed`, `cancelled` (on abort). The media cache can also return `no_audio` (no audio stream), `duration_unknown` (length unknown) or `analysis_failed` (FLAC extraction failed) for the transcript part.
- Permission tier: `budget`. It is a paid job, so it runs inside the user's budget without asking. Adding the key is the user's one-time choice to upload audio; no per-call prompt.
- If there is no key, the transcript part fails loudly (`assemblyai_key_missing`) while the other parts still return. Never invent text.

**What Claude still cannot perceive (name it in the tool description):**

- music (genre, mood, key, tempo)
- tone of voice, emotion, sarcasm
- non-speech sounds (laughter, applause, effects)
- anything between sampled frames.

Loudness and silences give a rough energy curve, and the transcript gives words. A later phase can add beat or onset detection (supa's `crates/audio-analysis` onset code is a reference). Supa's mood models are CC BY-NC-SA, so they are unusable in a release (`7de30c35:docs/features/arc-check.md:7`). The corpus has no local audio-event tagger (search for YAMNet/PANNs/CLAP found nothing relevant). That gap doesn't change this decision, so no new repositories were proposed.

## Later audio/video model: the seam

Keep `ModelTransport` (`send(body, signal, context, onDelta)`, `7de30c35:packages/video-agent/src/model/transport.ts`) as the only way the engine reaches a model. Put a future audio/video model behind `inspect_media` as another source of text ("describe the music from 0:12 to 0:40"), not as a second agent transport. The loop, cache layout and tests then stay unchanged. The tool result just gets richer. Nothing more is designed here.

## Tools

**Built (status 2026-12-17: 17, eager; registered in `apps/desktop/src/bun/video-tools.ts` from the `*-tools.ts` files):**

| Tool              | Tier   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_project`    | auto   | Revision, assets, sequences, tracks and items (paged, optional frame window) and the last 10 edits by anyone.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `read_craft_doc`  | auto   | One `docs/craft` doc plus the matching style preset values.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `read_transcript` | budget | Word timings for an asset in a seconds range, 400 words per call. Priced from the probed length; 0 once cached.                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| `analyse_music`   | auto   | Beats (downbeats marked), tempo, key and sections of an asset's audio, cached; an item id gives sequence frames.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `measure`         | auto   | Loudness, silences and scene cuts of the draft or an asset, with advice notes against the style preset.                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `view_frames`     | auto   | Draft frames or asset seconds, with an optional zoom region, or a contact sheet (no zoom); 6 images per call, 20 per run (shared with `draft_look` and `compare_reference`'s strips).                                                                                                                                                                                                                                                                                                                                                                                                 |
| `draft_look`      | auto   | Reads a reference video (absolute path, inside the allowed roots) into a style draft: changed preset fields only, merged over the project's saved style, plus its contact sheet (1 image from the per-run budget). Advice; apply with edit_timeline setProperty on the project, key style. Optional `elements: true` adds shapes (`faint` = seen only by a shadow or line) and camera moves; `range` (`{startS, endS}`, seconds) reads the shapes of that stretch again, at up to 30 frames a second and 900 frames in all, with every time inside it (camera moves stay whole-film). |
| `edit_timeline`   | auto   | A list of `@ummea/core` commands applied through the journal as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `import_media`    | auto   | Probes files and adds them as assets in one undo step; paths must sit inside the project or app data folder.                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `punch_in`        | auto   | Zooms every other segment between jump cuts on a track, journaled as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `motion_preset`   | auto   | Keys a named entrance and/or exit on an item, sized to its box, journaled as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `make_captions`   | auto   | Caption cues from cached transcripts under given items, timed by the `caption` preset; refits, one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `place_sounds`    | auto   | Sound effects with each attack on its frame, optionally tuned to a song's key and snapped to beats; one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `score_tones`     | auto   | Plans and places tonal sounds as melody notes and section textures on a song's beats, off the voice; one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `undo`            | auto   | Undoes this run's last steps; stops at a step that isn't this run's, so the user's edits stay.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `render_draft`    | auto   | Draft MP4 of a sequence at the current revision, reused until the next edit. Returns one sheet of its frames per draft, outside the image limit, and says when exports will add motion blur (AGENT-7).                                                                                                                                                                                                                                                                                                                                                                                |
| `export_video`    | auto   | Final MP4 (plus `.srt` if captioned) into the project's exports folder, never overwriting; optional aspect crop or pad.                                                                                                                                                                                                                                                                                                                                                                                                                                                               |

`inspect_media` (below) was split three ways: `measure` (text), `view_frames` (images; the per-run image
budget is shared with `draft_look` through `createImageBudget` in `frame-tools.ts`) and `read_transcript` (the only paid part, so the only budget tool).
`view_timeline` folded into `view_frames`, and `render` split into `render_draft` and `export_video` (status 2026-12-17; it was draft-only at first). Sizes are in
[docs/benchmarks/agent.md](../benchmarks/agent.md).

`import_media` came with PROJECT-1 (core `addAsset`/`removeAsset`). Deferred from the first 10:
`read_file` and `edit_file` (no scene code yet), final export (built since as `export_video`) and `ask_user`
(asking stays in the reply; ask-tier tools go through the policy's `ask`).

**First 10 as planned in AGENT-R1 (eager):**

| Tool            | Tier     | What it does                                                                                                                |
| --------------- | -------- | --------------------------------------------------------------------------------------------------------------------------- |
| `read_project`  | auto     | Timeline, tracks, items, captions, markers, settings, with paging.                                                          |
| `inspect_media` | auto     | The media tool above.                                                                                                       |
| `import_media`  | auto     | Adds files to the project and probes them.                                                                                  |
| `edit_timeline` | auto     | A batch of `@ummea/core` commands, applied at once through the journal as one undo step.                                    |
| `undo`          | auto     | Undoes the agent's last N steps in this run. The user's own undo works on the same steps.                                   |
| `view_timeline` | auto     | Frames or a contact sheet of the rendered timeline at given times (draft size).                                             |
| `render`        | auto     | Draft or final export (same pipeline, per `docs/research/render.md`).                                                       |
| `read_file`     | auto     | Read a file inside the project folder (scene code, notes).                                                                  |
| `edit_file`     | auto     | Create or replace text in a file inside the project folder (graphics scene code). Changes go through the same undo history. |
| `ask_user`      | (engine) | Questions and ask-tier confirmations.                                                                                       |

`load_tools` (engine) is sent with them.

**Deferred, added by later phases (ceiling about 25):**

- `find_media`: library, stock and sound effects.
- `generate_media`: images, video, music, sound effects, voice; budget tier.
- `process_media`: reframe, stabilise, colour match, remove background.
- `render_3d`
- `record_screen`
- `control_app`: ask tier.
- `spawn_agent`: off by default.
- Room is left for a `publish` tool (ask tier).

Status 2026-12-17: `analyse_music` (planned here for beats, hit points and conform) and final export are built; see Built.

**Mapping supa's 107 tools.** Supa's registry has 107 contracts at `7de30c35` (`packages/video-editor-tools/src/contracts/registry.ts`), with 83 deferred (`DEFERRED_EDITOR_TOOL_NAMES`, `src/tools/create-editor-tools.ts:211-293`). The phase brief said 106 and 84. Every tool appears exactly once below (checked by script):

| ummea tool                                    | Count | supa tools                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| --------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `read_project`                                | 12    | `read_timeline`, `read_beats`, `read_probes`, `read_qc_findings`, `read_reference_style`, `read_storyboard`, `list_voices`, `list_camera_presets`, `list_grammars`, `list_styles`, `record_screen_status`, `screen_take_actions`                                                                                                                                                                                                                                                            |
| `inspect_media`                               | 9     | `read_transcript`, `read_shots`, `view_frames`, `start_transcription`, `find_filler_words`, `find_retakes`, `find_speaker_changes`, `describe_frames`, `analyse_reference`                                                                                                                                                                                                                                                                                                                  |
| `edit_timeline`                               | 27    | `propose_edit`, `set_sequence`, `place_media`, `edit_clips`, `add_tracks`, `set_track_output`, `snap_cuts_to_speech`, `make_captions`, `edit_captions`, `add_transition`, `set_clip_framing`, `set_keyframes`, `set_mask`, `set_ducking`, `place_sfx`, `build_layout`, `add_layout_masks`, `place_in_phone_mockup`, `zoom_screen_take`, `add_zoom_masks`, `add_pointer_overlay`, `fit_screen_take`, `audit_pan`, `make_voice_type`, `set_style_spec`, `apply_clip_spec`, `apply_clip_specs` |
| `undo (new)`                                  | 3     | `repropose_proposal`, `apply_proposal`, `discard_proposal`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `view_timeline`                               | 4     | `view_timeline_frames`, `render_code_clip_frames`, `render_and_score`, `propose_repairs`                                                                                                                                                                                                                                                                                                                                                                                                    |
| `render`                                      | 2     | `export_video`, `export_interchange`                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `read_file / edit_file`                       | 3     | `write_code_clip`, `register_grammar`, `make_living_plate`                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `find_media (deferred)`                       | 4     | `search_sfx`, `search_stock`, `fetch_stock`, `rank_music`                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `generate_media (deferred)`                   | 6     | `generate_media`, `generate_music`, `generate_sound_effect`, `score_tonal_sfx`, `dub_clip`, `generate_storyboard_shots`                                                                                                                                                                                                                                                                                                                                                                     |
| `analyse_music (deferred)`                    | 5     | `analyse_music`, `plan_music`, `conform_music`, `mark_hit_points`, `resolve_beat_marker`                                                                                                                                                                                                                                                                                                                                                                                                    |
| `process_media (deferred)`                    | 4     | `reframe`, `colour_match`, `stabilize`, `remove_background`                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `render_3d (deferred)`                        | 3     | `render_blender_still`, `render_blender_clip`, `run_blender_script`                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `record_screen (deferred)`                    | 5     | `record_screen_start`, `record_screen_stop`, `plan_screen_demo`, `record_screen_demo`, `capture_full_page`                                                                                                                                                                                                                                                                                                                                                                                  |
| `control_app (deferred, ask tier)`            | 1     | `desktop`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `spawn_agent (deferred, off by default)`      | 3     | `run_specialists`, `run_helpers`, `run_review`                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `dropped: the agent does it in its own reply` | 16    | `find_highlights`, `clip_by_prompt`, `time_narration`, `align_script`, `plan_first_cut`, `find_audience_peaks`, `write_storyboard`, `assemble_storyboard`, `propose_arc`, `brief_shots`, `analyze_hook`, `rewrite_hook`, `find_viral_moments`, `audit_retention`, `check_thumbnail_promise`, `write_youtube_metadata`                                                                                                                                                                       |

Status 2026-12-17: `place_sfx` and `score_tonal_sfx` became their own tools, `place_sounds` and `score_tones`, instead of folding into `edit_timeline` and `generate_media`; `analyse_music` and `export_video` are built (see Built).

Why so few:

- Supa split one action into many tools because every change was a proposal with its own schema.
- In ummea every change is a core command, so one `edit_timeline` with a command union covers cuts, tracks, captions, transitions, keyframes, masks and layouts.
- The proposal tools (`repropose_proposal`, `apply_proposal`, `discard_proposal`) become `undo`.
- The 16 dropped tools asked a model to write text (hooks, arcs, storyboards, metadata). The agent is Claude and writes that text itself from `inspect_media` output.

## Testing with a fake model

- Port `testing/fake-transport.ts`, a `ModelTransport` that answers scripted replies at the wire level and records every request body. The real request mapping, response check, loop, compaction and cache markers all run in tests, with no network. It is the Palsu idea (gg-ai `providers/palsu.ts` @ `8daae749`, MIT), and it is the same approach supah-crm takes with `registerPalsuProvider` and a `fetch` that throws "no network in tests" (`packages/agents/src/palsu-kit.ts`).
- Port `dependency-ban.test.ts` and rewrite its file listing for `bun test` (supa used Vite's `import.meta.glob`). It bans `node:`, `process`, `@anthropic-ai`, `openai`, `fetch(` and `@ummea/*` imports in shipped engine source, and checks that zod is the only runtime dependency.
- Tools are tested against a fake FFmpeg runner returning recorded stderr, and a fake `fetch` returning recorded AssemblyAI JSON (upload, queued, completed, 401, 429), like supa's `assemblyai_transcription_tests.rs`. No test calls the real API.
- Keep the session fixture test, so the JSONL format can't drift.

## Prompt

Keep the video content of `editorAgentPrompt.ts` (11,857 characters as a file at `7de30c35`; the phase brief counted about 7.2K of prompt text) as a frozen constant, so the cache prefix stays byte-identical.

**Keep, renamed to the new tools:**

- Work order
- Carrying the look
- Asking
- Finding media
- Transitions
- Finishing

**Rewrite:**

- Role: "put every change forward as a proposal" becomes "edit directly; every edit can be undone".
- Picking the graphics tool: scene code goes through `read_file`/`edit_file`; no `presetReason`.
- Add a 3-line "Permissions" section matching AGENTS.md.

**Drop:**

- Autonomous runs: grants and held proposals no longer exist.
- Specialists
- Writer helpers
- Every line about the Proposals panel

## /research2 run

Scope: agent layer for ummea (port vs depend, licence, modules, Claude-only media understanding, tool consolidation, fake-model testing) | Mode: decision | Targets: supa-video-produzah `7de30c35`, gg-framework-fork, supah-crm, ummea, Steroids corpus.

| Repository                                                                                                                                                                             | Depth                                          | Licence                                         | What it contributed                                                                                                                                      | Transfer limits                         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| supa-video-produzah                                                                                                                                                                    | inspected                                      | private (engine MIT via NOTICE)                 | Engine, tools, prompt, benches, frame sets                                                                                                               | Rust/Tauri host parts don't carry over  |
| gg-framework-fork                                                                                                                                                                      | inspected (licence history, package manifests) | AGPL-3.0-only since `12da5c3a4`                 | Licence facts                                                                                                                                            | Ideas only after 2026-11-04             |
| supah-crm                                                                                                                                                                              | inspected (`packages/agents`, `secrets.ts`)    | private                                         | Palsu test kit, keychain pattern                                                                                                                         | Depends on AGPL packages                |
| [thClaws/thClaws `watch_video.rs`](https://github.com/thClaws/thClaws/blob/3ce4aa92/crates/core/src/tools/watch_video.rs#L441-L541)                                                    | inspected                                      | unverified                                      | One "watch" tool: scene-aware frames plus a density floor and dedup, a transcript, audio-only fallback; the paid transcript is approval-gated (L469-473) | Rust; cloud ASR                         |
| [zenstory-ai/video-recap-skills `analyze_reference.py`](https://github.com/zenstory-ai/video-recap-skills/blob/f3412c9f/skills/video-reference/scripts/analyze_reference.py#L216-L281) | inspected                                      | unverified                                      | One FFmpeg pass for `scdet` plus `ebur128` plus `silencedetect`, hard/soft cut split, contact sheet                                                      | Python                                  |
| [QwenLM/qwen-code `extract-keyframes.ts`](https://github.com/QwenLM/qwen-code/blob/d5f4526e/packages/core/src/omni/policy/tools/extract-keyframes.ts#L48-L54)                          | skimmed                                        | unverified                                      | Defaults for a text model's frame tool: 8 frames, scene 0.2, 768 px                                                                                      | Part of a larger media-policy layer     |
| [WeftCut/WeftCut `whisper_cpp.rs`](https://github.com/WeftCut/WeftCut/blob/240d7a1c/apps/desktop/native/src/speech/backends/whisper_cpp.rs#L170-L202)                                  | inspected                                      | unverified                                      | `whisper-cli -ojf` when word timing is needed, else `-osrt`                                                                                              | Rust                                    |
| [remotion-dev/remotion `install-whisper-cpp/transcribe.ts`](https://github.com/remotion-dev/remotion/blob/45d2b69d/packages/install-whisper-cpp/src/transcribe.ts#L167-L185)           | inspected                                      | unverified (Remotion has its own licence terms) | `-ojf` plus optional `--dtw` token timestamps; Windows binary path                                                                                       | Ideas only until the licence is checked |
| [KunAgent/Kun `transcript-adapters.ts`](https://github.com/KunAgent/Kun/blob/692f1b37/examples/extensions/kun-video-editor/src/engine/transcript-adapters.ts#L134-L176)                | inspected                                      | unverified                                      | Local ASR reports `unavailable` with `networkUsed: false`: no upload, no invented text                                                                   | Extension API specifics                 |
| [FFmpeg/FFmpeg `af_whisper.c`](https://github.com/FFmpeg/FFmpeg/blob/09108af8/libavfilter/af_whisper.c#L486-L501)                                                                      | inspected                                      | LGPL-2.1+ (file header)                         | Whisper filter options                                                                                                                                   | Not in the pinned build                 |

Official docs read: [Anthropic vision](https://platform.claude.com/docs/en/build-with-claude/vision) (limits, token cost), [FFmpeg filters](https://ffmpeg.org/ffmpeg-filters.html) (`whisper`, `silencedetect`, `ebur128`, `scdet`), [whisper.cpp README](https://github.com/ggml-org/whisper.cpp) (models, memory), and the whisper.cpp v1.9.6 release asset list (GitHub API).

## Where good projects disagree

| Job                  | Approach A                                                                                                                                                                         | Approach B                                                                                                                                                       | A wins when…                                                            | B wins when…                                                                                             |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Frames for the model | Even grid contact sheet ([zenstory](https://github.com/zenstory-ai/video-recap-skills/blob/f3412c9f/skills/video-reference/scripts/analyze_reference.py#L216-L233); supa ADR 0010) | Scene-aware stills plus density floor plus dedup ([thClaws](https://github.com/thClaws/thClaws/blob/3ce4aa92/crates/core/src/tools/watch_video.rs#L527-L541))    | Judging pacing or the overall look: one cheap image                     | Answering what happens on screen: fewer wasted frames. ummea uses A, plus single frames at chosen times. |
| Transcript engine    | FFmpeg `whisper` filter: one process, segment text ([af_whisper.c](https://github.com/FFmpeg/FFmpeg/blob/09108af8/libavfilter/af_whisper.c#L486-L501))                             | `whisper-cli -ojf`: word offsets ([WeftCut](https://github.com/WeftCut/WeftCut/blob/240d7a1c/apps/desktop/native/src/speech/backends/whisper_cpp.rs#L183-L189))  | Captions or search only, and the FFmpeg build includes it               | Word-level cuts offline; ummea uses AssemblyAI word timings instead (see Media understanding)            |
| Where speech goes    | Cloud ASR behind approval ([thClaws](https://github.com/thClaws/thClaws/blob/3ce4aa92/crates/core/src/tools/watch_video.rs#L469-L473))                                             | Local only, never upload ([Kun](https://github.com/KunAgent/Kun/blob/692f1b37/examples/extensions/kun-video-editor/src/engine/transcript-adapters.ts#L134-L176)) | Weak machines, rare languages (supa ADR 0030 added AssemblyAI for this) | Privacy and zero cost. ummea uses A (AssemblyAI, budget tier) by owner decision.                         |

## Pattern library

Cards that applied:

- **build-from-existing-parts:** silences, loudness, cuts and frames all come from the FFmpeg already pinned and hash-checked; only the transcript is a cloud call, to a service supa already proved.
- **use-the-side-door:** no audio input on Claude, so audio reaches it as text (transcript, numbers) and video as images.
- **reliable-part-decides:** code measures (cut times, silence spans, loudness); the model judges taste from those numbers.
- **workers-start-cold:** supa's benches are a new data point (delegation 0/6 and 0/9), so children ship off by default.
- **agent-as-main-user:** tools take intent plus ids and return short results; tool descriptions stay short (tokens).

Draft "Worked in" line for `workers-start-cold` (not saved):

```
- Video editor agent: supa-video-produzah@7de30c35 docs/benchmarks/editor-specialists.md (orchestrator delegated 0 of 6; specialists passed 2/6 vs single agent 3/6) and docs/benchmarks/writer-helpers.md (0 of 9 even when sent eagerly)
```

Draft card (not saved):

```
# Translate the missing sense
id: translate-the-missing-sense | status: active | reach: 2 | origin: research2 AGENT-R1 | added: 2026-12-12 | last used: 2026-12-12

**Shape:** The one who decides can't perceive one kind of input, and a decider that can is unavailable or costly.
**Move:** Run cheap, repeatable measurers that turn that input into forms the decider can read (numbers, words, a few pictures), and state plainly what the translation loses.
**Worked in:**
- Agent that watches video: thClaws/thClaws@3ce4aa92 crates/core/src/tools/watch_video.rs (frames plus transcript as tool results)
- Reference analysis: zenstory-ai/video-recap-skills@f3412c9f skills/video-reference/scripts/analyze_reference.py (cuts, loudness, silences, contact sheet as JSON plus one image)
**Measured:** Not measured yet.
**Broke when:**
- Not recorded yet. Suspicion: the lost part (music, tone) is exactly what the decision needed; then the translation hides the gap instead of naming it.
**Quick test:** Can the decider act well on a written summary plus a few stills of the input?
```

Save with /unbox2 learn.

## Open items (need a local test in a later phase)

- ~~AssemblyAI's current API rechecked~~ (done 2026-12-12 in MEDIA-2): `universal-3-5-pro` is deprecated ([model selection](https://www.assemblyai.com/docs/pre-recorded-audio/select-the-speech-model.md)), so ummea sends `speech_models: ["assemblyai-stt-3-7", "universal-2"]` per the [migration guide](https://www.assemblyai.com/docs/pre-recorded-audio/assemblyai-stt-3-7-migration-guide.md) (owner decision). `disfluencies: true` stays explicit; on 3.7 it also keeps repetitions and false starts. Same upload, transcript, poll and `DELETE /v2/transcript/{id}` endpoints.
- ~~Bun `fetch` streaming of the Messages API with the 90 s idle timeout~~ (superseded by Route change, AGENT-1), and Bun's `Bun.secrets` on this Windows 10 machine (still needed for the AssemblyAI key).
- Whether 20 images per request is still the right default on the high-resolution tier (2,576 px edge, 4,784 tokens per image).
- Licences of the corpus repositories marked "unverified": they are cited for ideas only.

## AGENT-R2: should a second agent check the video? (2026-12-26)

### Recommendation

**Trial one bounded check after the builder stops: a fresh agent gets the brief, code-made notes and full-size frames, fixes clear faults once, and stops.** Nothing here shows yet that the _fresh agent_ is the part that helps, so BENCH-7 must test it against:

1. **Self-check:** the builder's own conversation continues with the same notes, frames and limits. This is the serious rival.
2. **No check:** the agent as it is today.

Not worth a trial setup: a verifier that only reports, then a builder run that fixes. It adds a third run and a hand-over, and TASTE-8 already shows reports that nobody acts on.

| Question     | Answer                                                                                                                                                                                                                        |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When         | Once, started by code when the builder ends as `done` or `max_turns` and changed the timeline. Not after a cancel, a sign-in failure or another error                                                                         |
| Gets         | The user's brief; the frame span and ids the builder changed (from the journal); notes from code; frames picked by code, full size, inside its first message                                                                  |
| Never gets   | The builder's messages or final report. Code can't separate its doubts from its claims of success                                                                                                                             |
| Context      | Fresh: a second `runAgent` call with its own run id and a short checker prompt                                                                                                                                                |
| Tools        | The builder's exact tool list, so the cache still works. Calls outside `read_project`, `read_craft_doc`, `view_frames`, `render_draft`, `measure`, `compare_reference`, `edit_timeline`, `trace_shape` and `undo` are refused |
| Report / fix | Fixes clear faults in the items the builder changed: corners, gaps, stray or cut-off parts, blank frames, jumps at a join, a missed line of the brief. Taste and doubtful cases are only reported                             |
| Rounds       | One. Code then renders and runs the notes again; what is left is reported to the user, never sent back                                                                                                                        |
| Limits       | 15 turns, 10 minutes, $2.50 at list price, whichever comes first                                                                                                                                                              |
| If it fails  | See "When it fails"                                                                                                                                                                                                           |

The limits are starting values. TASTE-8's 15 repair runs had a middle value of 13 turns, 6.8 minutes and $1.77 (highest: 20, 17.5 and $4.34).

**Frames picked by code.** At most 12 of ours: up to six from the notes (the middle of each noted range, longest first), the rest evenly spread with the first and last always in. DETAIL-R4 found no ranking better than even spacing. With a reference: eight of ours, each with the reference frame at the same time. Stills can't show movement, so it also gets the usual 16-frame draft sheet, and may ask for more frames.

**When it fails.** The builder's video always stands.

- Ended on its own: its fixes stay, if the final render works.
- Turn, time or cost limit, error, cancel or failed render: code restores the project to before the verifier's run, because a repair may be half done. One redo brings the edits back. The user sees "Check stopped: <reason>".
- `restoreBeforeRun` also removes user edits made after that run (`apps/desktop/src/bun/journal.ts:157`). If the user has edited since, change nothing and say so.

### What TASTE-8 really shows

Read from the logs of all 27 runs; no new runs.

| Limit            | What the logs show                                                                                                                                                                 |
| ---------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Pictures per run | **The tight one.** 510 of 540 allowed pictures were used, 18 or more of 20 in 25 of 27 runs, and more of them on the reference (289) than on our own draft (221)                   |
| Picture size     | Single frames came at 768x432, sheet cells at 392x220. `region` can zoom, but only into a 960x540 draft; it was used for 18 of the 221. **No run ever saw our video at 1920x1080** |
| Turns            | Minor: three runs used all 20 turns. Two of those ended as `max_turns` with no report                                                                                              |
| Notes from code  | None existed yet: DETAIL-9 to 11 came later. `compare_reference` ran once (12-hours) and found no differences in motion or timing; the next brief listed four faults there         |

What happened to the 79 faults listed in the 15 repair briefs, judged against the run before each repair:

| Builder...                                 | Faults | Of 79 |
| ------------------------------------------ | ------ | ----- |
| named it, or part of it, in its own words  | 25     | 32%   |
| had it in a picture and did not mention it | 50     | 63%   |
| was never shown those frames               | 4      | 5%    |

Of the 50, about 10 were only on the small sheet and four belong to a run (01b) that hit its turn limit and wrote no report. Whether the builder missed the others, or saw them and kept quiet, is unknown.

The owner's five v3 faults, plus the clock hand:

| Fault                      | Shown to the builder                    | Did it say so?                                                                                     |
| -------------------------- | --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| 0:02 jagged track lines    | f49, f50 at 768 px                      | Yes, 03b: "the bends look slightly angular"                                                        |
| 0:22 jagged track lines    | f528, f536, f540, f552 at 768 px        | As a doubt, 06b: lines "may wobble by a few pixels, and I couldn't check the bends up close"       |
| 0:30 jagged heart          | f705, f706, f710 at 768 px              | As a doubt, 07b: "slightly lumpy at 710 in the half-size draft ... I haven't checked at full size" |
| 0:17 clock hand sticks out | f408 at 768 px, f409 on the sheet       | Yes, 05: "Their tips reach past the disc for a few frames"                                         |
| 0:02 straight stripe       | f49, f50 at 768 px                      | No                                                                                                 |
| 0:47 ball has no bounce    | Sheets only: f1151, f1157, f1163, f1160 | No. A sheet can't show a bounce                                                                    |

- **This corrects TASTE-8's lesson** that the agent rarely reported these faults. It named or suspected four of the six. The run then ended, and nobody acted.
- **So a new allowance of turns and pictures, at full size, may explain much of any gain.** The self-check gets exactly that.
- **Fresh eyes still have a case:** 50 faults were in view and went unmentioned.
- **Limits:** one film, sorted once by one reader, who already knew the faults. A fault counts as "named" if the report covers part of it. The briefs came from an outside agent, not from a full list of faults.

### Goals mode, point by point

`gg-framework-fork` at `fd0672b0a`. `GA` is `packages/ggcoder/src/goals-agent/goals-agent.ts`, `GT` is `goal-team.ts` beside it, `E` is `packages/gg-engine/src`. Ideas only: the project is AGPL.

| Point                  | What it does                                                                                                                                                                                                                                                                                   | Verdict      | Why                                                                                                                                                                                 |
| ---------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| When to use a worker   | Works alone by default: a worker "starts cold and re-reads everything" (GA:32, GA:145-146). Workers only for big, independent parts, two or more at once (GA:33). A checker only for "important work you can't check by reading" (GA:38)                                                       | Adapt        | One video is connected work, so the builder stays alone. Looking at it is a check no command can do. Code starts the check, not the model: supa's model never delegated             |
| Briefing               | The worker sees none of the conversation, so the brief is complete: goal, area, limits, what to report (GA:36; `E/tools/subagent-control.ts:100`)                                                                                                                                              | Take         | Code can write the whole brief from the project                                                                                                                                     |
| Sharing files          | `context_files` pastes current contents into the brief, 24,000 characters a file and 60,000 in all, and names anything cut (`E/core/context-files.ts:5-7`, `:16-50`)                                                                                                                           | Adapt        | Same idea with frames, notes and changed items, and a stated limit                                                                                                                  |
| Checker role           | Reads the brief and the changes, runs the checks, and fixes what is wrong in the same pass, inside the task only (GT:54-60). No builder is sent after it (GA:38)                                                                                                                               | Take         | Cheapest full pass, and every edit here can be undone                                                                                                                               |
| Machine-run checks     | Checks are named up front and settled by code from recorded calls; what can't be proven is "UNVERIFIED" (`E/core/acceptance-checks.ts:6-16`, `:20-23`, `:109-143`)                                                                                                                             | Adapt        | Code checks that the render works, which frames were sent and which notes remain. Its checks cover files and commands only, so none can pass or fail a picture                      |
| One fix round          | "each task gets at most one fix round", then stop and tell the user (GA:39)                                                                                                                                                                                                                    | Take         | Also what AGENTS.md needs. Goals mode only asks for this in its prompt; here code enforces it                                                                                       |
| Result summaries       | Reports start with done, blocked or failed (GT:32-33) and are cut at a limit (`E/core/subagent-manager.ts:183-184`). The parent gets a digest and code-made receipt of real calls (`:1063-1067`, `E/core/subagent-receipt.ts:4-12`). `goal-summary.ts:1-5` only builds goal-list rows          | Adapt        | Short report to the user, with the change list taken from the journal, not from the verifier's words. Leave the goal-list part                                                      |
| Keeping the cache warm | Fixed brief in the cached prefix (GA:275-277); same tool list before and after start, with blocked calls refused at run time (GA:147, GA:299-309); workers get a parent-based cache key (`E/core/subagent-manager.ts:864-869`); a one-token warm-up call (`E/core/agent-session.ts:8424-8431`) | Take / leave | Take the unchanged tool list: measured below. Leave the key and the warm-up: Claude Code "keeps its own cache" (`E/core/agent-session.ts:8432`), and the builder has just warmed it |

Goals mode warns against sending a checker only to re-run a command (GA:38). That doesn't apply here: this check is looking, not re-running. The part that _is_ re-running (notes, render) stays in code.

### Counting and caching

Checked against the installed SDK 0.3.329 and with three small scratch probes on the Claude plan (no project touched).

**Counting.** `runAgent` drops messages from the SDK's own sub-agents (`packages/agent/src/run.ts:258`), so a verifier built that way would be missing from our totals. A second `runAgent` call isn't a sub-agent: it returns its own turns, tokens, cost and time. Show builder, verifier and the sum. In all 27 runs, our figure matched the SDK's to within $0.002.

- The SDK's `usage` leaves sub-agents out; `modelUsage` includes them (`sdk.d.ts:6268-6275`).
- For a continued conversation, use our own count. The SDK's total also carries the earlier turns: the probe's continued run cost $0.0122 but showed $0.0261.
- `maxBudgetUsd` (`sdk.d.ts:2072`) can enforce the cost limit. Status 2026-12-27: not used; `runAgent` has its own `maxCostMicroUsd`, which counts this run only.

**Caching.** First-turn tokens of a second, separate run, on Sonnet 5.5:

| Second run has                      | Read from cache | Written new |
| ----------------------------------- | --------------- | ----------- |
| Same prompt, same 22 tools          | 27,857          | 632         |
| **Other prompt, same 22 tools**     | **25,859**      | **2,638**   |
| Same prompt, only five of the tools | 0               | 22,584      |

- **Shared between the two agents:** the tool list. **Not shared:** the prompt, brief, frames and anything the builder said.
- **Trimming the tool list costs more than it saves**, so tools are refused, not removed.
- On a Claude plan the cache lasts an hour (`sdk.d.ts:9832`). In TASTE-8, 26 of 27 runs read the same 27,814 tokens on turn one.
- **Sharing the whole conversation is possible** with a saved session and a fork, even after `max_turns` (tested). It would hand over the builder's own claims, so only the self-check does it. Status 2026-12-27: built in AGENT-9; a build saves its session and the app deletes it when the run ends (see "Self-check in the app").

**Picture size.** A 1920x1080 frame sent through our tool server added 2,751 tokens, a 768x432 one 508, on both Opus 5.5 and Sonnet 5.5. That matches one token per 28x28 pixels, so full-size frames aren't shrunk on the way. Twelve are about 33,000 tokens.

### Earlier evidence

**DETAIL-R1, "tools only".** Neither reopening trigger was met:

- _Notes and strips fill the main context:_ no. The largest TASTE-8 prompt was 210,454 tokens of a 1,000,000 window.
- _The main agent ignores correct notes:_ not shown. There were no such notes. It ignored its own doubts, which is a different problem.

The question is open again because the owner asked, and because TASTE-8 found a cause those triggers didn't foresee: known doubts go nowhere when the run ends. DETAIL-R1 still holds for what it covered. That sub-agent would have re-read notes made by code; this one looks at pictures no code can judge, after the work is done.

**supa: specialists 2 of 6, single agent 3 of 6.** This is weaker evidence than it looks, in both directions. In supa's `docs/benchmarks/editor-specialists.md` at `7de30c35`, **no specialist ever ran** in those six runs. The file says the difference comes "from the prompt alone" and noise. It also used a small model, and its test videos had no frames to view. When told to delegate, one task passed 2 of 2 at about 2.8 times the cost; supa calls that "a lead, not a result".

What does carry over: a model left to choose doesn't delegate (0 of 6, and 0 of 9 for writer helpers). Hence code starts the check.

**Why a verifier isn't a specialist.** A specialist takes part of the work during the build, when the builder chooses to hand it over. The verifier takes no part of the build, always runs after it, and covers the whole result.

**What would prove the idea wrong,** set before the trial:

- The self-check leaves as few or fewer clear faults than the verifier in at least three of the four pairs: the fresh agent adds nothing, only the pictures and turns do.
- The verifier introduces as many clear faults as it removes, or its fixes undo choices the brief asked for.
- The owner prefers the unchecked video in at least two of the four pairs.

### Outside evidence

Found with `/steroids`, then weighed with `/research2` in decision mode. Code was read through the search tool; the links weren't opened and licences are unverified, so these are ideas only. No repository was added.

| Project                                                                                                                                                         | What it does                                                                                                                                                                      | Used here                                             |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| [langchain-ai/design-agent](https://github.com/langchain-ai/design-agent/blob/ea73385a/src/design_agent/pipelines/launch_film.py#L1-L25) (video, closest match) | Code sets the order, so a review can't be skipped. A critic per act, then one fix pass by another worker. The critic scores, and sees the builder's report "for orientation only" | Code-run order and one pass. Not the scores or report |
| [same, `look.py`](https://github.com/langchain-ai/design-agent/blob/ea73385a/src/design_agent/middleware/look.py#L1-L14)                                        | Asks a separate call about images and keeps only the answer; counts 2,691 tokens for a 1080p frame                                                                                | Agrees with our probe                                 |
| [proxysoul/Empryo](https://github.com/proxysoul/Empryo/blob/6ae6e5a1/src/core/agents/agent-verification.ts#L88-L138) (code)                                     | Runs checks by code first, then a "fresh eyes" agent                                                                                                                              | Code first, then the agent                            |
| [0sec-labs/0](https://github.com/0sec-labs/0/blob/7188f65d/packages/engine/src/agent/prompts.ts#L618-L675) (security)                                           | Verifier isn't told how the finding was made or what its author thinks                                                                                                            | Withholding the builder's report                      |
| [NanmiCoder/cc-haha](https://github.com/NanmiCoder/cc-haha/blob/849dd388/src/coordinator/coordinatorMode.ts#L282-L295) (code)                                   | Fresh worker to verify another's work, same worker to correct its own                                                                                                             | The exact question BENCH-7 tests                      |
| [kodustech/kodus-ai](https://github.com/kodustech/kodus-ai/blob/edd49771/libs/common/utils/prompts/codeReviewSafeguardVerification.ts#L24-L26) (code)           | Strict budget of four calls                                                                                                                                                       | Hard limits                                           |

**Where good projects disagree**

| Job              | A                                   | B                                   | A wins when                             | B wins when                                                     |
| ---------------- | ----------------------------------- | ----------------------------------- | --------------------------------------- | --------------------------------------------------------------- |
| Who fixes        | The checker, same pass (goals mode) | Someone else (design-agent)         | Fixes are small and can be undone: here | A fix needs the builder's full plan, or a wrong fix is costly   |
| Builder's report | Withheld (0sec-labs/0)              | Shown as orientation (design-agent) | Independence matters most: here         | The report's doubts save searching. Four of six here suggest it |

If the verifier wins the trial, passing on the builder's doubts alone is the first thing to try next. That needs the builder to list them separately.

**Studies.** Seen only as search summaries, not opened, and none is about video:

- _Text questions:_ models corrected their own mistakes far less often than the same mistakes shown as someone else's ([Self-Correction Bench](https://arxiv.org/abs/2507.02778)). For fresh eyes.
- _Following instructions:_ authors rejected good fixes about as often as fresh models did ([2606.20093](https://arxiv.org/html/2606.20093)). Against.
- _Slides:_ reviewing the rendered slide is reported to improve layout ([2502.15412](https://arxiv.org/html/2502.15412v1)). For looking at the result, by whichever agent.

**Pattern library.** `workers-start-cold` argues for the self-check, `reliable-part-decides` for code choosing when to check and which frames. Draft card (not saved):

```
# Give known doubts a next step
id: give-doubts-a-next-step | status: active | reach: 1 | origin: research2 AGENT-R2 | added: 2026-12-26 | last used: 2026-12-26

**Shape:** The one doing the work notices problems, writes them down as it runs out of allowance, and the work ends there.
**Move:** Follow the work with one fixed, bounded pass that has its own allowance and may act.
**Worked in:**
- Not proven yet; BENCH-7 will test it.
**Measured:** Before only: 4 of 6 faults the owner named were already in the maker's own reports (TASTE-8).
**Broke when:**
- Not recorded yet. Suspicion: the pass "fixes" things that were meant.
**Quick test:** Do final reports list problems that nobody then handles?
```

Save with /unbox2 learn.

### Fit with AGENTS.md

It fits in spirit: advice, no scores, no gate, no loop, everything undoable. A failed check never blocks a video. Two lines need the owner's call before anything is built into the app. The BENCH-7 trial is scratch code and can go ahead. AGENTS.md is unchanged.

> Never port supa's gates, approval or proposal flows, scorecards, repair loops, specialist agents or "reason" fields.

Nothing is ported, and this isn't a specialist. But it is a second agent, so the line should say whether that is allowed.

> Notes are advice only: never scored into orders, never fed into repair loops.

**The real tension.** Notes would go to an agent whose job is to fix things. It may ignore any note, and there is no second round, but it comes close. Suggested addition, if the owner agrees:

> One bounded check after a run is allowed: it sees notes as advice, edits at most once, keeps no score, and never starts another round.

### Trial plan for BENCH-7

**Shots**

- _With a reference:_ clip 08, frames 668-749 (path, burst, big heart). Its first build had six listed faults of several kinds: corners, timing, position and text.
- _Original brief:_ about 12 s, no reference, silent: a dial that grows with a moving hand, a counting number, a dot on a curved path, a two-line statement and two joins between scenes. The brief names what to show, never what could go wrong.

**Setups, from one shared build.** Build once, save the project and session, then branch. Each group of three shares a starting video, so luck in the build can't favour one setup.

| Setup         | After the build                                                                        |
| ------------- | -------------------------------------------------------------------------------------- |
| A: today      | Nothing                                                                                |
| B: self-check | Builder's session, forked, gets the check message                                      |
| C: verifier   | Fresh run gets the check message, plus the brief and changed span, which B already has |

- B and C get the same notes, frames, tools, limits, image allowance (20, full size) and rules on what to fix. Only the context differs.
- **Repeats:** two builds per shot, so four groups. Swap the order of B and C each time. Keep every run, failures included.
- **Same model everywhere:** `claude-opus-5-5`, as in TASTE-8. The app's default is Sonnet 5.5, so the result may not carry over to it.
- BENCH-7 says each setup "runs" each shot twice. A shared build meets that only if a build may count for all three; confirm with the owner first. Separate builds would mean 12 builds and noisier pairs.

**Limits.** Build: 20 turns, 20 minutes, $5. Each check: 15 turns, 10 minutes, $2.50. At worst that is four builds and eight checks, $40, inside the $60 stop.

**Judging**

1. Fix the fault list first: corners; gap or overlap; part outside its host; stray, cut-off or missing part; blank frame; jump in place, size or tone; motion that stalls or stops dead; text wrong or hard to read; brief not followed.
2. Export all 12 videos at full size under random names. Someone who doesn't know the setups marks faults by eye, on full-size frames and in motion. Not the agents' own reports.
3. Record for each run what BENCH-7 lists: faults before and after, found, false alarms, introduced, turns, time, tokens, cached tokens, list price. A false alarm is a report or edit where the marker sees no fault.
4. The owner compares each group unlabelled and says which is best and why, before the setups are revealed.
5. Give counts, not percentages. Four groups can show a large difference only; call anything else unclear. Cost doesn't break a tie.

**Scratch code it needs:** full-size stills (`render` with `quality: "export"` and a range already gives them), a saved and forked session, pictures in the first message (all three tested or present), and the restore rule.

**If a check wins, the app needs:** full-size frames in `view_frames`, pictures in `runAgent`'s first message, a cost limit in `runAgent`, and a second run in `agent-runs.ts` shown separately to the user. A self-check would also need saved sessions.

### Limits of this research

- TASTE-8 is one film in one style. The fault sorting was done once, by hand.
- The cache probe ran once per case, on Sonnet 5.5. The full-size picture path was tested for size, not for whether the model then spots more faults. That is BENCH-7's question.
- The 15-turn, 10-minute and $2.50 limits are estimates from repair runs, not tuned.
- Scratch probes and tables: git-ignored `.gg/agent-r2/`.

## Self-check in the app (AGENT-9, 2026-12-27)

After a build ends as `done` or `max_turns` and changed the timeline, the app carries on the same conversation once: the agent sees full-size frames and may fix clear faults. Code: `apps/desktop/src/bun/self-check.ts`, started from `agent-runs.ts`.

- **First message:** the instructions, `render_draft`'s text (with its code notes) and sheet, then up to 16 frames as the export draws them.
- **Frames, picked by code:** first and last; up to 4 from the notes; up to 8 beside scene changes (2 frames after, then 2 before, busiest first); the rest fill the widest gaps. A scene change is a visible item starting or ending; those within 4 frames count as one.
- **Tools:** the list stays the build's, so the cache still counts. Calls outside the check's nine are refused, and `view_frames` returns up to 1920 px.
- **Limits:** 15 turns, $2.50 at list price, 10 minutes including the pictures and the last render.
- **If it goes wrong** (limit, error, cancel, or a draft that won't render): its edits are undone in one step, unless the user edited or undid something meanwhile. Then nothing is undone and `check_done` says `left`.
- **Undo:** the check has its own run id, so `restoreBeforeRun` can undo it alone. Restoring the build's id undoes both.
- **Conversation:** saved under the build's run id, then deleted before the final event, whatever happened.
- **An empty timeline gets no check:** there is nothing to look at.

**Not proven**

- That it makes better videos: BENCH-7's gain was unclear.
- The frame choice and the firmer wording ("it may be meant" is no reason to leave a fault). Both answer what BENCH-7 missed, but neither has been compared.

**Known gaps**

- On BENCH-7's timelines the scene-change frames land on two of the four short faults that fell between frames, and miss the other two.
- A change made by movement inside one long item is invisible to the frame choice.
- The app doesn't know which file is the reference, so no reference frames sit beside ours. The agent can still call `compare_reference`.
- If the app closes mid-run, that conversation stays on disk.
- A one-frame timeline can't be read back as a picture, so its check ends as an error and the build stays.
- One request already under way can pass the cost limit slightly.
