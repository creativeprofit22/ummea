# Sound and music

Defaults, not rules. The user's choice wins.

## One sonic thread

- Carry one sound through the piece (a tick, a keyboard), let it go silent at the turn and bring it back changed (Mark Woollen; unverified: from memory).
- Silence is a cut too: dropping the music at the turn, or using the track's own silence before the final hit, gives the payoff room.

## Music plan

- Split the music into sections that follow groups of story beats, and let the arc set the music:
  - Mood sets mode: positive leans lydian or major, negative leans dorian or minor. A saved `plan`'s `key` takes only `major` or `minor` (save lydian as major, dorian as minor; the exact mode can go in a part's `note`) and sharp names (A#, not Bb).
  - Energy sets tempo, density and dynamics.
  - Tension sets dissonance, how often chords change, and whether cadences resolve or stay open.
- These mappings are supa's own design, not from a reference.
- Edit the track so its lifts land on story hits (a re-entry on the drop, a breakdown on the turn).

## Sound effects

- Look in the sound library first (`find_sounds`), then the user's own files. Make a new sound only when nothing there fits (next section). Search for the thing itself ("cup on table", "page"), not only for hits and whooshes: small real noises and a room under a scene are in there too.
- Put an effect on with `place_sounds`. A place (a cafe, a street) or a music bed runs under the scene: add it as an item with `edit_timeline`.
- Library sounds differ a lot in level; read the LUFS in the list and set the gain to suit.
- Place the transient on the event, not the file start: a sub drop at the opening, whooshes on cuts and flying graphics, a hit on a landing, an impact on an arc peak.
- **Default** effects sit 14 dB under the dialogue level when calm and 6 dB under when excited (range 0–20 dB). Preset: `mix.sfxHeadroomCalmDb`, `sfxHeadroomExcitedDb`.
- **Override when** a hit is the moment (the drop, the final hit) or sound design carries a section with no voice.

## Making a sound

- `make_sound` is paid and its result stays in the library for every project, so describe one reusable sound and name it plainly. Look with `find_sounds` first, in two or three wordings.
- Leave `service` unset: whooshes and music go to Suno, everything else to ElevenLabs. In a blind test Suno made the better whooshes and failed at cafes, pages and cups; music was as good on both. Suno gives two takes, ElevenLabs one.
- Write what is heard, how close and how dry: "One ceramic cup being set down on a wooden table, close up, dry, no music". Say "one single" for a hit, or several come back.
- **Pads and tonal hits:** leave `key` out and let `place_sounds` tune them to the song. Asking for a key rarely worked.
- **Music:** give `key` and `bpm`, and a few more `seconds` than the video needs. Suno often comes back a little short.
- Notes on key, tempo, length or a cut-off ending each say what to try. A free fix (trim, fade, tune, `timeRatio`) comes before paying for another take.

## Mix

- **Default** -16 LUFS integrated (range -14 to -23 LUFS; DS2's modplanet ran -15.6). Preset: `mix.integratedLufs`.
- **Override when** the platform or broadcaster sets its own target.
- **Default** true peak -1 dBTP (range -2 to -1 dBTP). Preset: `mix.truePeakDbtp`. Exports peaking over 0 dB was a real defect in DS2, so a limiter pass on export is worth keeping.
- **Default** music ducks 12 dB under the voice (range 3–20 dB; 14 dB or more under sung lyrics). Preset: `mix.duckUnderVoDb`. The 12 is ummea's starting point inside supa's range.
- **Override when** the music is the lead (a music video, a montage with no voice) or the voice should fight the music on purpose.
- Mute a stock video item's own audio under dialogue unless it's the scene's sound.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/RESEARCH-craft.md`, `SCRIPT.md`, `modplanet/TEMPLATE.md` (-15.6 LUFS, -1 dBTP); supa-video-produzah @ 7de30c35 `docs/features/music-plan.md`, `sound-effects.md`, `craft-checks.md`.
