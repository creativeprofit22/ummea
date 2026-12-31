# Pacing and rhythm

Defaults, not rules. The user's choice wins.

## Shot length

- **Default** 3 s a shot (range 1–7 s). Preset: `pacing.shotMinS`, `shotDefaultS`, `shotMaxS`.
- **Override when** a montage or burst wants 0.3–1 s cuts (even 2–3 frames on hits), or a hold should feel long: a turn, a payoff, a beat of dread. Both are craft, not mistakes.
- Supa split shots by voice line: one shot per spoken line, roughly 1–6 s. Use it as a starting cut, then edit by feel.

## Cut rate follows the arc

- Cut faster as intensity rises, slower as it settles. DS2's teaser ran ~2 s shots in the quiet pain, one cut per beat in the build, 0.3–0.5 s at the peak, one still hold at the turn, one bar per shot in the release and 2–4 s holds in the payoff.
- DS2 once scored this as a correlation (cut rate vs intensity, Spearman 0.3 or more). Read that as a hint that the two should move together, not a pass mark.
- **Override when** the contrast is the point: a calm cut over a frantic scene, or a frantic cut under a calm voice.

## Beats

- **Default** cuts land within 1 frame of a measured beat (range 0–2 frames). Preset: `pacing.beatToleranceFrames`.
- **Override when** a cut sits on an action, a word or a breath instead; cut on the action first, then the beat.
- Cut to the music, not like a musical: drop one or two expected beats so it isn't a metronome (Paul Machliss, Karen Pearlman; one web search, paraphrased).
- Measure beats from the track rather than typing them in by hand: `analyse_music` (Beat This!) gives beats, downbeats, tempo, key and sections; with `itemId` its frames are ready cut points. Without music, cut on words, breaths, and the loudness and silence data from `measure`.

## Holds and silence

- Holding a shot builds tension; let silence have its moment (Joe Walker; one web search, paraphrased).
- Emotion first, spatial continuity last (Walter Murch, _In the Blink of an Eye_; one web search, paraphrased).
- Cut the shoe leather: no walking to the door unless the walk matters (Kirk Baxter).

## Leaving

Starting points; the easing comes from one measured clip.

- **Default** a fast exit into a new scene is cut while still moving: position or scale keys with `cubicBezier(0.3,0,0.8,0.15)`, the last key on the item's end frame (its length, as keys count from the item's start), at a value still in view. To shorten an existing item, reset its keys in the same `edit_timeline` call, before `trimItem`: keys past the new end are refused. The next scene's first item starts on that frame, so none is empty.
- **Override when** the piece is calm, the words are still being read, or the empty frame is the point.
- **Default** a group thins out: its members leave 0.1–0.2 s apart. Copies use `repeat.delayFrames` (it delays their entrances too); separate items get their own `opacityPermille` keys. Particles outlast what they made: end their item 0.3–0.5 s later, faded with `opacityPermille`.
- **Override when** the parts are one object, the look is stepped or printed, or everything stopping at once is the beat.

## Check the cut three ways

- Before spending render time, cut a stills animatic to the voice and music.
- Watch it picture only, voice only, then both (Walker).

Sources: diffusion-studio-2 @ 9186df4 `checker/rules/timing-rules.ts` (1–7 s, 1 frame, Spearman 0.3), `supah-teaser/v4-vertical/SCRIPT.md`, `RESEARCH-craft.md`, `NEXT-PROMPT.md` 20-49; supa-video-produzah @ 7de30c35 `docs/features/shot-design.md`, `craft-checks.md`.
