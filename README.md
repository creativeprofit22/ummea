# ummea

Agentic desktop video editor. Bun + TypeScript 7 workspace: the Electrobun app in `apps/desktop`, with `@ummea/core` and `@ummea/agent` in `packages/`.

## Install and test

```sh
bun install --minimum-release-age=172800
bun run check   # typecheck, lint, format check, tests
```

## Setup

- FFmpeg: on Windows, tests fetch a pinned, hash-checked build into `.gg/tools/` (`bun scripts/bootstrap-ffmpeg.ts` does it up front) and the app fetches its own on first run. Elsewhere, set `UMMEA_FFMPEG_DIR` to a folder holding `ffmpeg` and `ffprobe`.
- Beat detection: on Windows, the app fetches a pinned runner on first use (`bun scripts/bootstrap-beats.ts` does it up front for tests). Elsewhere, set `UMMEA_BEAT_DIR`.
- API keys: paste them in the app, which saves them to the OS keychain. Each is needed only for its own feature: AssemblyAI (transcripts), kie.ai (image generation), Pexels and Pixabay (stock media). `bun scripts/set-assemblyai-key.ts < key.txt` also saves the AssemblyAI key.
- Claude: the app asks you to sign in on first use and opens the login page in your browser.

## Run

```sh
bun run --cwd apps/desktop dev     # dev build
bun run --cwd apps/desktop build   # packaged build
```

## Settings

All optional environment variables; the app does not read a `.env` file.

| Variable               | What it does                                                                                                                        |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| `UMMEA_FFMPEG_DIR`     | Folder with `ffmpeg` and `ffprobe` (required outside Windows)                                                                       |
| `UMMEA_TOOLS_DIR`      | Where the app downloads FFmpeg and the beat runner (default: app data `tools` folder)                                               |
| `UMMEA_CLAUDE_DIR`     | Where the Claude login is kept (default: app data folder)                                                                           |
| `UMMEA_NO_BROWSER`     | Tests: show the Claude sign-in link instead of opening a browser                                                                    |
| `UMMEA_BEAT_DIR`       | Folder with `supa-beat-detect` and `models/` (required outside Windows)                                                             |
| `UMMEA_BEAT_CUDA_DIR`  | Beat-detection CUDA pack folder (default: `<tools>/beat-detect/cuda`)                                                               |
| `UMMEA_BEAT_REAL`      | Tests: set to `1` to run the real beat-detection model test                                                                         |
| `UMMEA_READY_FILE`     | Startup bench: file the app writes its ready time to, then quits                                                                    |
| `UMMEA_GPU`            | Set to `off` to draw graphics and decode footage for drafts and exports on the CPU (tests do); exports may still encode on the card |
| `UMMEA_GPU_CHECK`      | Build check: set to `1` to open the graphics card at launch and log the result                                                      |
| `UMMEA_FFMPEG_THREADS` | Most threads each FFmpeg run may use (default: no cap; tests use `2`)                                                               |
| `UMMEA_BASE_DIR`       | Benches: older checkout to compare against (default: this one)                                                                      |

## Licence

Proprietary, all rights reserved. See [LICENSE](LICENSE).
