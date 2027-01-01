# Story and hooks

Defaults, not rules. The user's choice wins.

## Hook

- Something moves early, someone speaks or text appears soon after, and the first cut lands inside the opening seconds.
- **Default** first motion by 0.5 s (range 0–1 s), first word or on-screen text by 1 s (range 0.5–2 s), first cut by 3 s (range 1–5 s). Preset: `pacing.hookFirstMotionS`, `hookFirstWordS`, `hookFirstCutS`.
- **Override when** the piece opens on deliberate stillness or silence (a cold, slow open is the idea), or it is long-form.
- A hook can be a lie the film later answers: DS2's teaser opens on "Done ✅" that cracks, and the same bubble returns true at the end.

## Arc

- Give each beat an energy (0 calm to 1 excited), mood (-1 dark to 1 bright) and tension (0 resolved to 1 unbearable); music, sound and cutting follow.
- If parts feel different or work may span runs, save it as the sequence's `plan` with `setProperty` (key, tempo, notes optional): `{"leads":"voice","key":{"tonic":"D","mode":"minor"},"tempoBpm":92,"parts":[{"startFrame":0,"endFrame":90,"energy":0.7,"mood":-0.4,"tension":0.6,"note":"hook: the problem"}]}`. Skip it for a short idea, small fix or single mood. Set it again after a cut that leaves any track with items uncut (music, captions, graphics). `measure` on the draft then shows whether cuts, loudness and movement rise and fall with the planned energy; that is activity, not feeling, so go by what you see.
- A common shape: hook, pain that builds, one still turn, release, payoff. Contrast raises intensity, sameness lowers it (Bruce Block, _The Visual Story_; checked).
- Shot size, depth, tone, colour, camera and cuts rise with the story; fix where they stay flat.
- The turn is the hinge: often the one place a pattern breaks (no cuts, no music, held uncomfortably long; Robert McKee; unverified: from memory).
- Land the logo or call to action after the peak, not on top of it.

## Setup and payoff

- Plant an image, line or sound early and bring it back changed. The same position, type, scale and entrance make it read unexplained.
- Give 2+2, not 4: let the audience add it up (Andrew Stanton; unverified: from memory).
- Show "what is" against "what could be", and make the second look like a different world, not a recolour (Nancy Duarte; unverified: from memory).

## Words

- Spare voiceover lets picture and music carry the feeling: DS2's 60 s teaser used 105 words.
- One message at a time. On-screen text matches the voice or sits in a gap in it; don't show what you say and say what you show (Ogilvy and DDB; one web search, paraphrased).
- A refrain ("walk away") can mean something different before and after the turn.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/RESEARCH-craft.md`, `SCRIPT.md`, `SHOT-PLAN.md`, `NEXT-PROMPT.md` 20-49; supa-video-produzah @ 7de30c35 `docs/features/emotional-arc.md`, `craft-checks.md` (slow_open).
