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
- Give every effect a reason to be where it is: a picture event, or a moment in the song (a downbeat, a section start from `analyse_music`). Best is both: move the cut or landing onto the beat first, then put the sound on it. Notes strewn over a song sound slapped on, even in tune and on the beat.
- Match the sound to the song's mood and instruments: a soft, dark note on a felt piano, a bright one on a busy electronic track. Being in tune is not enough. Nothing measures this, so say so if you are unsure.
- With `musicItemId`, notes follow the chord playing at that moment; `tuneTo: "key"` keeps to the song's home notes. Where the chord is unclear it does that by itself and says so.
- Related landings (three cards, a list) can share one sound: the same `assetId` with `step` 0, 1, 2 rises. Use a sound with one clear note; `find_sounds` shows the note and how sure it is.
- Library sounds differ a lot in level. Leave `gainDb` out and `place_sounds` sets each one under the loudest other sound, by the distances below; the reply shows the levels. Set `gainDb` when you want another level. For a place or bed added with `edit_timeline`, read the LUFS and set the gain yourself.
- Place the transient on the event, not the file start: a sub drop at the opening, whooshes on cuts and flying graphics, a hit on a landing, an impact on an arc peak.
- **Default** effects sit 14 dB under the loudest other sound (voice, song or a clip's own) when calm and 6 dB under when excited, by the `energy` of the saved `plan` (range 0–20 dB). Preset: `mix.sfxHeadroomCalmDb`, `sfxHeadroomExcitedDb`.
- **Override when** a hit is the moment (the drop, the final hit) or sound design carries a section with no voice.

## Swells, dips and space

These fields go on audio items and on video clips (their own sound), with `setProperty`:

- **Volume over time:** `soundKeys: [{ property: "gainMilliDecibels", frame, value, easing }]`. Frames count from the item's start. The value is added to the item's own gain, so 0 is "as set" and -9000 is 9 dB lower. Use `fades: { inFrames, outFrames }` (whole frames, both required; audio items only) to start from or end in silence.
  - A swell into a moment: 6 to 9 dB over one or two bars, landing on the downbeat. A dip for a line, a look or a small sound: 6 to 12 dB, down in about 0.3 s and back more slowly.
  - Music under a voice: use track `ducking`, not keys. Both work together.
- **Left and right:** `panPermille` from -1000 (left) through 0 to 1000 (right), or `soundKeys` with `property: "panPermille"`, which replaces it. Let a pass-by follow what crosses the picture. Keep voices, bass and the main beat in the centre; 300 to 600 is plenty for most effects, because someone with one earbud in loses a hard side.
- **Tone:** `tone: { lowCutHz, highCutHz, bassMilliDecibels, trebleMilliDecibels }`, each optional. A high cut near 3000 Hz puts a sound behind a wall or far off; a low cut near 100 Hz clears rumble.
- **Room:** `room: { size: "small" | "medium" | "large", amountPermille }`. 100 to 250 seats a dry sound in the scene; more is an effect. The ring carries on past the item's end.
- These are tools for a reason you can hear, not a finish for every item. Most items need none.

## A clip's own sound

- Every clip added is reported as `own sound -14 LUFS` or `silent`. Nothing is muted for you, so a clip with sound plays at full level until you decide.
- Decide on purpose: keep it when it is the scene's sound (a train, a crowd, waves), lower it under a voice or music, or set its `gainMilliDecibels` to -96000 to silence it.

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

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/RESEARCH-craft.md`, `SCRIPT.md`, `modplanet/TEMPLATE.md` (-15.6 LUFS, -1 dBTP); supa-video-produzah @ 7de30c35 `docs/features/music-plan.md`, `sound-effects.md`, `craft-checks.md`.
