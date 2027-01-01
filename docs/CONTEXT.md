# Glossary

One name per idea, in code, docs, tool text and the agent's prompt. Types live in `packages/core/src/timeline.ts` or `packages/core/src/timeline-items.ts` unless noted.

| Term           | Meaning                                                                                                                                | Not               |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ----------------- |
| Project        | Everything being edited: assets, sequences, the active sequence (`Project`).                                                           |                   |
| Asset          | A media file the project uses: video, audio or image (`assetSchema`, field `media`).                                                   | file              |
| Sequence       | One timeline with its own frame rate, size and audio rate (`Sequence`).                                                                | composition       |
| Track          | A lane in a sequence: video, audio, caption or graphics (`Track`).                                                                     |                   |
| Item           | One thing placed on a track for a frame range: video, audio, image, caption, graphics or midi (`TimelineItem`).                        | clip, segment     |
| Item source    | What an item plays: an asset or another sequence (`itemSourceSchema`).                                                                 |                   |
| Graphics layer | A text, rect or stroked shape (line, polygon, regular polygon, ellipse, arc) inside a graphics item (`GraphicsLayer`).                 | layer for a track |
| Keyframe       | A property value at a frame offset from the item start, eased into the next key (`Keyframe`).                                          |                   |
| Camera         | The sequence's one keyed view and focus (`camera`), shared by graphics items with a `depthPermille`; the rest stay fixed to the frame. | drift, a zoom     |
| Plan           | How each part of a sequence should feel, what leads, its key and tempo (`plan`, `packages/core/src/sequence-plan.ts`).                 | script            |
| Command        | One undoable timeline change (`Command`, `packages/core/src/command-schema.ts`).                                                       |                   |
| Journal        | The undo history: every command applied, by the user or the agent (`apps/desktop/src/bun/journal.ts`).                                 | log               |
| Easing         | How a value moves between keys: a name (`EasingName`, `packages/core/src/motion.ts`) or a cubicBezier/spring/steps descriptor.         | preset            |
| Motion preset  | A named entrance or exit motion keyed onto an item, e.g. `slam` (`packages/core/src/motion-presets.ts`).                               |                   |
| Motion pattern | A named, parameterised move applied to one or more items, staggered in order, e.g. `build` (`packages/core/src/motion-vocabulary.ts`). |                   |
| Style preset   | The look and mix defaults for a video: type, colour, motion, loudness (`StylePreset`, `packages/core/src/style-preset.ts`).            |                   |
| Draft          | A fast, small render for checking (short side 540).                                                                                    | preview           |
| Export         | The final full-quality render.                                                                                                         |                   |

Decisions and their dates live in `docs/research/`.
