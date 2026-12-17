# Captions

Defaults, not rules. The user's choice wins.

## Two starting presets

| Preset                            | Words per cue | Lines | Characters per line |
| --------------------------------- | ------------- | ----- | ------------------- |
| Short vertical (taller than wide) | 1–4           | 1     | 18                  |
| Widescreen                        | up to 12      | 2     | 42                  |

- Preset: `caption.maxWordsVertical`, `maxWordsWide`, `maxLinesVertical`, `maxLinesWide`, `maxCharsPerLineVertical`, `maxCharsPerLineWide`.
- **Override when** the style is kinetic word-by-word type (that is voice type, not captions) or the frame or font fits more.

## Reading speed

- **Default** 17 characters a second for widescreen (range 15–20; Netflix's adult limit is the source of 17). Preset: `caption.readingSpeedWide`.
- **Default** 25 characters a second for short vertical (range 20–30): one short line reads fast. Preset: `caption.readingSpeedVertical`.
- **Override when** the audience reads slower (children, a second language) or the text repeats what the voice says and only needs a glance.
- The same speed suits on-screen graphics text: a 32-character line wants about 1.9 s fully visible.

## Time on screen

- **Default** at least 0.8 s (0.25 s a word for 1–3 word vertical cues; range 0.5–1.5 s). Preset: `caption.minOnScreenS`, `minOnScreenPerWordVerticalS`.
- **Default** at most 3 s for vertical, 6 s for widescreen (range 2–7 s). Preset: `caption.maxOnScreenVerticalS`, `maxOnScreenWideS`.
- **Override when** a single word should hang for effect, or a long title card needs to stay.

## Gaps and cuts

- **Default** 2 frames between cues (range 0–4). Preset: `caption.minGapFrames`.
- **Default** cues start and end on a cut or at least 4 frames clear of it (range 2–8). Preset: `caption.cutClearanceFrames`.
- **Override when** a cue spans a cut on purpose, such as one line of voice over a fast montage.
- After cuts move, run make_captions again on the same items to refit the captions to the new cuts.

## Breaking lines

- Break at phrase ends first, then at pauses of about 250 ms; a pause of 1 s or more usually ends a cue.
- Keep words whole; break long lines by sense ("The only coding agent / you can walk away from").
- Captions match the voice; on-screen graphics text matches the voice or sits in a gap in it.
- Make captions from the transcript with make_captions (caption items, not graphics, so the user can edit them); it applies the `caption` preset's line, timing and gap rules.

## Look and keyword lifts

- The look (type, colours, outline, box, highlight, position, word and lift motion) comes from the `captionLook` preset.
- Restyle one caption with `setProperty` key `look`: a partial `captionLook`, e.g. `{"position":"top","activeFill":"accent2"}`.
- Lift a keyword (bigger, in `liftFill`) by setting `lift: true` on that word in the item's `words` and writing the whole list back with `setProperty` key `words`. **Default** one lift per cue at most, on the word that carries the meaning.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/RESEARCH-craft.md` §9, `NEXT-PROMPT.md` 20-49, `checker/rules/layout-rules.ts` (17 chars/s); supa-video-produzah @ 7de30c35 `docs/features/captions.md`, `apps/desktop/src/agent/editorAgentPrompt.ts`.
