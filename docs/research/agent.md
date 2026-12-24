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

| Part       | How                                                                                                                                                                                                                                                                                                                       | New download                                                 | Cost per call (unverified until `/bench`)                                                                                                                                                                                                                 |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Silences   | `silencedetect=noise=-35dB:d=0.4`, as start/end spans in seconds                                                                                                                                                                                                                                                          | None: in the pinned 8.1.2 build (checked: `ffmpeg -filters`) | One audio decode pass, shared with loudness. Cheap.                                                                                                                                                                                                       |
| Loudness   | `ebur128=peak=true:framelog=info` (not `verbose`: its frame lines are hidden at `-loglevel info`): integrated LUFS, loudness range, true peak, 1-second short-term series                                                                                                                                                 | None                                                         | Same pass.                                                                                                                                                                                                                                                |
| Scene cuts | `scdet` threshold 6 on a 320 px-wide copy; score ≥ 10 = hard cut, 6–10 = soft (marked for review); the same decode also writes 64x64 frames at the reference sample rate, and `findGradual` (`reference.ts`) adds gradual cuts (wipes, dissolves), so pacing notes use hard plus gradual cuts like a reference            | None                                                         | One video decode at low size. Cheap.                                                                                                                                                                                                                      |
| Frames     | Two modes: a contact sheet (`fps`, `scale`, `tile`, one JPEG, at most 1568 px long edge), or scene-aware stills (`select='gt(scene,T)+isnan(prev_selected_t)+gte(t-prev_selected_t,FLOOR)'`, FLOOR = max(duration/max, 0.5) s; stills closer than max(duration/(max×4), 0.25) s dropped, thinned to at most 12 at 768 px) | None                                                         | One decode pass. A 512 × 288 still is 209 tokens, and a 1000 × 1000 sheet is 1,296 tokens ([vision docs](https://platform.claude.com/docs/en/build-with-claude/vision#image-limits-and-costs)).                                                           |
| Transcript | AssemblyAI: FFmpeg extracts mono 16 kHz FLAC, then upload, transcribe (`assemblyai-stt-3-7`, falling back to `universal-2`; language detection, speaker labels, filler words kept), poll, map word timings in ms, delete                                                                                                  | None: an API key in the OS keychain                          | About $0.23 per hour of audio ($0.21 model + $0.02 speaker labels; universal-2 $0.15) to the user's account (rechecked 2026-12-12, [pricing](https://www.assemblyai.com/pricing.md)). Network-bound; cached per source digest, so it runs once per asset. |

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

| Tool              | Tier   | What it does                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| ----------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `read_project`    | auto   | Revision, assets, sequences, tracks and items (paged, optional frame window) and the last 10 edits by anyone.                                                                                                                                                                                                                                                                                                                                                                                                |
| `read_craft_doc`  | auto   | One `docs/craft` doc plus the matching style preset values.                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `read_transcript` | budget | Word timings for an asset in a seconds range, 400 words per call. Priced from the probed length; 0 once cached.                                                                                                                                                                                                                                                                                                                                                                                              |
| `analyse_music`   | auto   | Beats (downbeats marked), tempo, key and sections of an asset's audio, cached; an item id gives sequence frames.                                                                                                                                                                                                                                                                                                                                                                                             |
| `measure`         | auto   | Loudness, silences and scene cuts of the draft or an asset, with advice notes against the style preset.                                                                                                                                                                                                                                                                                                                                                                                                      |
| `view_frames`     | auto   | Draft frames, asset seconds or a contact sheet, with an optional zoom region; 6 images per call, 20 per run (shared with `draft_look`).                                                                                                                                                                                                                                                                                                                                                                      |
| `draft_look`      | auto   | Reads a reference video (absolute path, inside the allowed roots) into a style draft: changed preset fields only, merged over the project's saved style, plus its contact sheet (1 image from the per-run budget). Advice; apply with edit_timeline setProperty on the project, key style. Optional `elements: true` adds shapes (`faint` = seen only by a shadow or line) and camera moves; `range` (`{startS, endS}`, seconds) does too, listing only shapes visible in it (camera moves stay whole-film). |
| `edit_timeline`   | auto   | A list of `@ummea/core` commands applied through the journal as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `import_media`    | auto   | Probes files and adds them as assets in one undo step; paths must sit inside the project or app data folder.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `punch_in`        | auto   | Zooms every other segment between jump cuts on a track, journaled as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `motion_preset`   | auto   | Keys a named entrance and/or exit on an item, sized to its box, journaled as one undo step.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `make_captions`   | auto   | Caption cues from cached transcripts under given items, timed by the `caption` preset; refits, one undo step.                                                                                                                                                                                                                                                                                                                                                                                                |
| `place_sounds`    | auto   | Sound effects with each attack on its frame, optionally tuned to a song's key and snapped to beats; one undo step.                                                                                                                                                                                                                                                                                                                                                                                           |
| `score_tones`     | auto   | Plans and places tonal sounds as melody notes and section textures on a song's beats, off the voice; one undo step.                                                                                                                                                                                                                                                                                                                                                                                          |
| `undo`            | auto   | Undoes this run's last steps; stops at a step that isn't this run's, so the user's edits stay.                                                                                                                                                                                                                                                                                                                                                                                                               |
| `render_draft`    | auto   | Draft MP4 of a sequence at the current revision, reused until the next edit.                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `export_video`    | auto   | Final MP4 (plus `.srt` if captioned) into the project's exports folder, never overwriting; optional aspect crop or pad.                                                                                                                                                                                                                                                                                                                                                                                      |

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

| Job                  | Approach A                                                                                                                                                                         | Approach B                                                                                                                                                       | A wins when…                                                            | B wins when…                                                                                  |
| -------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| Frames for the model | Even grid contact sheet ([zenstory](https://github.com/zenstory-ai/video-recap-skills/blob/f3412c9f/skills/video-reference/scripts/analyze_reference.py#L216-L233); supa ADR 0010) | Scene-aware stills plus density floor plus dedup ([thClaws](https://github.com/thClaws/thClaws/blob/3ce4aa92/crates/core/src/tools/watch_video.rs#L527-L541))    | Judging pacing or the overall look: one cheap image                     | Answering what happens on screen: fewer wasted frames. ummea offers both as modes.            |
| Transcript engine    | FFmpeg `whisper` filter: one process, segment text ([af_whisper.c](https://github.com/FFmpeg/FFmpeg/blob/09108af8/libavfilter/af_whisper.c#L486-L501))                             | `whisper-cli -ojf`: word offsets ([WeftCut](https://github.com/WeftCut/WeftCut/blob/240d7a1c/apps/desktop/native/src/speech/backends/whisper_cpp.rs#L183-L189))  | Captions or search only, and the FFmpeg build includes it               | Word-level cuts offline; ummea uses AssemblyAI word timings instead (see Media understanding) |
| Where speech goes    | Cloud ASR behind approval ([thClaws](https://github.com/thClaws/thClaws/blob/3ce4aa92/crates/core/src/tools/watch_video.rs#L469-L473))                                             | Local only, never upload ([Kun](https://github.com/KunAgent/Kun/blob/692f1b37/examples/extensions/kun-video-editor/src/engine/transcript-adapters.ts#L134-L176)) | Weak machines, rare languages (supa ADR 0030 added AssemblyAI for this) | Privacy and zero cost. ummea uses A (AssemblyAI, budget tier) by owner decision.              |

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
