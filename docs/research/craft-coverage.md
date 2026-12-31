# What our craft knowledge misses (CRAFT-R1)

2026-12-29. Research only: nothing was built. Everything here is advice with overrides.

## Short answer

- **We are good at designed graphics and weak at filmed people, sound and story shapes other than a short teaser.** Launch films, data stories and type-led pieces are the best served. Documentary is the worst.
- **Sound is the widest gap.** We can place, tune and level a sound well, but nothing in the app can find or make one, and no sound reference has been studied.
- **The worry about one film is partly right.** The light advice was checked almost only against clip 21, and the only style with recipes comes mostly from clip 08. The general composition, type, colour and transition rules are wider: each cites several studios.
- **Do first:** a searchable sound library, then generated sound, then volume that changes over time.

## How to read the marks

- **S, solid:** the guidance fits this use, a tool can do it, and the evidence has more than one source.
- **T, thin:** something useful exists, but guidance, tool or evidence is weak.
- **M, missing:** no useful guidance, or no way to do it.
- **–:** not needed for this use.

Marks are judgements from docs and code, not from finished test videos.

Six uses, each with its own style: **1** product launch, glossy; **2** data explainer, flat; **3** talking-head short, vertical; **4** documentary or interview, real footage; **5** music-led type piece, brutalist; **6** calm brand story, paper collage or serif.

Sources: **DS2** and **supa** are our own two earlier projects. **Kept clips** are the 17 studio clips in [taste.md](taste.md). **Replicas** are the three rebuilds in [style-system.md](style-system.md).

## Coverage

Doc names are files in `docs/craft/`; "motion" is `motion-and-graphics`.

| Area                       | What we teach                                                                            | What carries it out                                                         | Where it came from                                      | 1   | 2   | 3   | 4   | 5   | 6   | Why                                                                                                                                                | Narrow source, and how to widen it                                                   |
| -------------------------- | ---------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- | ------------------------------------------------------- | --- | --- | --- | --- | --- | --- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| Framing and composition    | `art-direction`: focal point, scale, layers, bleed. `shot-design`: variety, vertical     | `edit_timeline`, `view_frames`, export crop                                 | Kept clips; DS2, supa                                   | S   | S   | T   | T   | S   | T   | Nothing on faces: eye line, headroom, where a speaker looks. Collage layouts have one replica behind them                                          | All designed graphics. Add filmed people and print layouts                           |
| Camera                     | motion: camera moves, tilted panels. `shot-design`: angles as feeling                    | Sequence `camera`, `drift`, `punch_in`                                      | DS2; Deakins from memory; the 5% push is our own number | T   | T   | T   | T   | T   | T   | The drawn camera is strong; when to use it is not. No steadying of shaky shots                                                                     | Panel focus was modelled on clip 21. Add filmed moves and a calm film                |
| Type                       | `art-direction`: type. motion: text sizes, moving letters                                | Text layers, `letters`, seven bundled font families                         | Kept clips, several studios                             | S   | S   | T   | T   | S   | T   | No advice on name titles, chapter titles or long serif reading                                                                                     | Mostly bold sans. Add serif and documentary titling                                  |
| Colour                     | `art-direction`: one ground, one ink, one accent                                         | Look palettes; project `grade`; `tint` per clip                             | Kept clips                                              | S   | S   | T   | M   | S   | T   | The grade covers the whole project, so two cameras cannot be matched clip by clip. Nothing on skin                                                 | Its example numbers are clip 08's. Add filmed colour                                 |
| Light and depth            | motion, "Looks": glow, edge light, colour clouds. `art-direction`: layers and shadow     | `glow`, `strokeColors`, gradients, shadows, camera blur                     | Light: checked beside clip 21. Layers: several studios  | T   | S   | M   | M   | T   | T   | Long, exact recipes for glossy dark cards; nothing on light in a filmed shot                                                                       | **Mostly one film.** Say which looks it suits; add print, daylight and flat examples |
| Motion                     | motion: patterns, easing. `art-direction`: move lengths                                  | `motion_preset`, keyframes, `follow`, `path`, `repeat`                      | Replicas, kept clips                                    | S   | S   | T   | T   | S   | T   | Default is a quick 0.4 s move; calm work gets one override line. Life after landing is taught (CRAFT-3) but unproven. Pace: [pacing.md](pacing.md) | Fast studio work. Few calm clips (18 is one)                                         |
| Transitions                | `shot-design`, `art-direction`: cut first, or grow something on screen                   | Transitions on tracks, wipes, morphs                                        | Kept clips, four studios or more                        | S   | S   | T   | T   | S   | T   | Nothing on sound leading or trailing a cut, the main join in speech                                                                                | Graphic joins only. Add interview and documentary cuts                               |
| Texture and effects        | `art-direction`: effects. `shot-design`: filmed smoke and fire. motion: grain, particles | Textures, `grain`, `blend`, Lottie, particles                               | Kept clips; own tests in [vfx.md](vfx.md)               | S   | S   | T   | T   | S   | T   | Little on restraint over real footage. Paper look rests on one replica                                                                             | Add print and collage sources                                                        |
| Icons and illustration     | `shot-design`: icon size and readability, our own version of an element                  | Shapes, `trace_shape`, `generate_image`                                     | supa, one owner example                                 | M   | M   | M   | T   | T   | T   | No icon set, little advice; TASTE-10's came out as rough shapes                                                                                    | ICON-R1 is open                                                                      |
| Footage                    | `shot-design`: where to look for it, filmed elements                                     | `search_stock`, `fetch_stock`, `import_media`, `read_transcript` candidates | supa; own stock tests                                   | T   | T   | T   | M   | T   | T   | Finding is covered. Choosing takes, matching shots, slow motion and steadying are not; video clips have no speed setting                           | No reference is mainly filmed. Add three or more that are                            |
| Story                      | `story-and-hooks`: hook, arc, payoff, words                                              | None needed; `read_transcript` helps speech                                 | One DS2 teaser, supa's arc, books partly from memory    | S   | T   | T   | M   | T   | T   | One short shape. Long form is only named as an exception, with nothing in its place                                                                | **One 60 s teaser** gives most examples. Add a shape per use                         |
| Voice                      | `story-and-hooks`: spare voice-over. Nothing on casting or delivery                      | `read_transcript`, `voiceCleanup`                                           | DS2 word count                                          | M   | M   | T   | T   | –   | M   | Recorded speech can be cut and cleaned. There is no way to record or generate a narrator                                                           | One teaser's voice-over                                                              |
| Captions                   | `captions`: speed, breaks, gaps, lifts                                                   | `make_captions`, `captionLook`, `.srt` export                               | Netflix limit, DS2, supa                                | S   | S   | S   | T   | T   | S   | No advice on naming speakers or describing sounds. Lyrics are untried                                                                              | Wide enough; add lyrics and several speakers                                         |
| Sound design               | `sound-and-music`: one thread, silence, hits on events                                   | `place_sounds`, `score_tones`                                               | One DS2 teaser, supa                                    | T   | T   | T   | M   | T   | M   | No source of sounds. The six kinds (hit, whoosh, impact, sub drop, riser, pad) are trailer sounds; no places, rooms or small noises                | **One teaser.** Study clip 20 and unlike films by ear                                |
| Music                      | `sound-and-music`: mood sets key, speed and density                                      | `analyse_music`, pitch and length per item                                  | supa's own mapping, not from a reference                | T   | T   | T   | T   | T   | T   | Reading a song is strong. No way to find or make one, and nothing on choosing it                                                                   | **Our own theory.** Test it against scored films                                     |
| Mix                        | `sound-and-music`: loudness, ducking, effect levels                                      | Track `ducking`, gain, fades, `measure`, export loudness                    | DS2, supa                                               | T   | S   | S   | T   | S   | T   | Voice over a bed works. No swells, left and right, tone shaping or room sound                                                                      | One set of numbers for all nine looks. Set them by use                               |
| Picture and sound together | `sound-and-music`: attack on the event. `pacing-and-rhythm`: cuts on beats               | `snap` in `place_sounds`, beat frames from `analyse_music`                  | DS2; no reference listened to                           | T   | T   | T   | M   | T   | T   | Nothing on which one leads, or when to leave a move silent. More in [pacing.md](pacing.md)                                                         | Clip 20 was kept for this and never studied by ear                                   |

Pacing has its own study, with five uses compared: [pacing.md](pacing.md). Whether taste can be measured: [aesthetics.md](aesthetics.md). Neither is repeated here.

## Sound and music in detail

### What works today

| Tool or item    | Does                                                                                                                                          | Stops at                                                                                                                                                                                                  |
| --------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `place_sounds`  | Puts the attack of up to 48 sounds on exact frames; can snap to beats, tune to the song and fit pads to whole bars; measures the result again | Needs your files. Starts at 0 dB unless told otherwise: the preset's effect levels are not applied. Bars are always four beats. Within one call, a sound is trimmed where the next one starts, pads apart |
| `score_tones`   | A tuned melody from short tonal sounds, in the voice's pauses and off stressed words                                                          | Uses three notes of the key and never follows chord changes                                                                                                                                               |
| `analyse_music` | Beats, bar starts, tempo, key, sections                                                                                                       | No mood, chords, instruments or lyrics. Says nothing about whether a song fits                                                                                                                            |
| Ducking         | Dips a track under chosen tracks and corrects the depth by measuring                                                                          | Set by hand on each track; the preset's 12 dB is advice, no code applies it                                                                                                                               |
| MIDI items      | Store notes, tempo and an instrument name                                                                                                     | **Silent.** Nothing plays them; a render stops with `midi_needs_stem`                                                                                                                                     |
| Audio items     | Gain, fades, separate pitch and length, basic voice clean-up                                                                                  | One gain for the whole item. Video clips' own sound has no fades                                                                                                                                          |

The agent reads numbers about sound. It cannot hear whether something fits.

### What a finished soundtrack still needs

| Need                                     | Today                                                     | Waits for                                      |
| ---------------------------------------- | --------------------------------------------------------- | ---------------------------------------------- |
| Sounds and songs to choose from          | Only files the user names                                 | A sound source: ranks 1 and 2                  |
| Swells, dips and builds                  | Only by splitting an item                                 | Volume over time: rank 3                       |
| Effects at a sensible level              | Preset numbers exist, unused by code                      | A small change to `place_sounds`: rank 3       |
| Left and right, tone, room sound         | None. The pinned FFmpeg already has filters for all three | Item settings: rank 3                          |
| Places, room tone, small everyday noises | No advice, no kind for them                               | Guidance, then a source: ranks 1, 2 and 4      |
| A song that ends when the video does     | Possible by hand: cut on bar starts, then crossfade       | A one-call song join: rank 5                   |
| Music written for the story              | None                                                      | A music plan and an instrument player: rank 10 |
| Vocals or drums on their own             | None                                                      | Splitting songs into parts: rank 11            |
| Waltz time and other metres              | Bars are fixed at four beats                              | A small fix, once a real song needs it         |

## Ranked gaps

Order: how many of the six uses improve, then how much a viewer would notice, then effort. Ranks 10 and 11 sit lower than their count because ranks 1 and 2 meet most of the same need sooner. Names are suggestions; PLAN-1 decides.

| Rank | Phase                                                                                                                                       | Uses helped    | Size            | Waits for                                                | Drop if                                                             |
| ---- | ------------------------------------------------------------------------------------------------------------------------------------------- | -------------- | --------------- | -------------------------------------------------------- | ------------------------------------------------------------------- |
| 1    | **SOUND-1: Search your own sound library.** Point at a folder; measure loudness, attack and tone; let the agent search by word. Port supa's | All 6          | Medium          | Nothing                                                  | The owner has no library and does not want one                      |
| 2    | **SOUND-2: Generate effects and music**, inside the budget, then measure what came back                                                     | All 6          | Medium          | ElevenLabs key; price and terms check                    | The library covers the first three real videos                      |
| 3    | **MIX-1: Volume that changes over time**, plus left and right, simple tone and room settings, and preset levels used by `place_sounds`      | All 6          | Medium          | Nothing                                                  | Keep the volume part; drop any other setting three videos never use |
| 4    | **SOUND-R1: Study sound by use, then rewrite `sound-and-music`.** Clip 20 plus an interview, a calm film and a data piece                   | All 6          | Small, no code  | The owner or a listening model, as the agent cannot hear | The new advice changes nothing in two test videos                   |
| 5    | **MUSIC-1: Fit a song to the video** by joining on bar starts, keeping the ending                                                           | All 6          | Small           | Nothing                                                  | The agent already does it well by hand once rank 4 explains it      |
| 6    | **STORY-1: A story shape per use**: data, talking head, interview, music-led, calm                                                          | 5 (all but 1)  | Small, no code  | Nothing                                                  | Two briefs with and without it come out the same                    |
| 7    | **FOOT-R1: Study filmed videos**: faces, takes, matching shots, light, titles, speech cuts. Includes pacing.md's talking-head phase         | 4 (3, 4, 5, 6) | Medium, no code | Clips the owner picks                                    | Filmed people are not a near-term use                               |
| 8    | **FOOT-1: Per-clip colour, speed and steadying**                                                                                            | 4 (3, 4, 5, 6) | Medium          | Rank 7, to choose which matters first                    | Rank 7 shows matching is rarely needed                              |
| 9    | **VOICE-R1: Where a narrator comes from**, and how to write and direct one                                                                  | 3 (1, 2, 6)    | Small research  | Rank 2, which may bring the same provider                | The owner always records his own                                    |
| 10   | **MUSIC-2: Music plan and an instrument player** for MIDI items                                                                             | Up to 6        | Large           | Ranks 2 and 4                                            | Generated or library music is good enough                           |
| 11   | **AUDIO-6: Split a song into parts**                                                                                                        | 2 (1, 5)       | Medium          | Rank 2's provider work                                   | No real edit asks for it                                            |

**Small and worth folding in:** all nine looks share the same pacing and mix numbers, because no look file sets them. Give each look its own when ranks 3 and 4, and pacing.md's first phase, are done.

**Already open or recommended elsewhere, so not ranked:**

- Icons: ICON-R1. It would lift three "missing" marks, so keep it early.
- Life after landing, small finishing touches: written in CRAFT-3, but its one test run opened no craft doc ([taste.md](taste.md)).
- Patterns from unlike sources, and recipes for looks other than `relay`: PATTERN-R1, then STYLE-3 and STYLE-4.
- Pacing doc, easing by job, exits: [pacing.md](pacing.md), section 7.
- Cut finding, frame sheets, reading sound against picture: [analysis.md](analysis.md).
- Provisional taste notes: [aesthetics.md](aesthetics.md).

## Outside choices

- **Sound library:** supa's indexer (`docs/features/sound-effects.md` at `7de30c35`) reads a folder in place and copies nothing until a sound is used. Port the mechanics, not its review step.
- **Generated sound:** start with ElevenLabs, which [audio.md](audio.md) marks to keep; supa already used it for both music and effects. **Unverified:** today's price, length limits and commercial terms; the pages are blocked here.
- **Free online sounds:** not first. Freesound's terms allow free use only for non-commercial work. Openverse gathers its clips from Freesound and others, so the same limit may follow them (unverified: search summary only). Whether Pixabay's API offers sound is also unverified.
- **Volume over time:** FFmpeg's `volume` filter can follow a curve. [hyperframes](https://github.com/heygen-com/hyperframes/blob/main/packages/engine/src/services/audioMixer.ts) and [cartcut](https://github.com/cartesiancs/cartcut/blob/main/electron/render/ffmpegArgs.ts) both do this. hyperframes caps a curve at 32 pieces, because long ones overflow FFmpeg. Ideas only: licences not checked.
- **Instrument player (rank 10):** candidates are `spessasynth_core` 4.4.16 (Apache-2.0) and `js-synthesizer` 1.13.0 (BSD-3-Clause), read from the npm registry. Neither was run, and the instrument sounds they need carry their own licences. Decide in that phase.

## Limits

- Nobody listened to anything, and no video was made for this map.
- Marks are one reader's judgement. The first real video in each use should correct them.
- The Roadmap copy read here was missing its middle part, so a phase there could already cover something listed above. PLAN-1 should check.
