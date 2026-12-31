# Pacing as a whole craft (PACE-R1)

Decision research (`/steroids`, then `/research2` decision mode), 2026-12-29, on commit bcdcee6. Its phase 1 was tried on 2026-12-31 and taken out again: see section 9. Phases 2 and 3 are built: see section 10. Trials, marks and output: git-ignored `.gg/runs/pace-r1/`.

## 1. Decision (2026-12-29)

1. **Pace is how much the viewer has to take in, moment by moment, and how it changes.** Shot length is one part. The others are speed inside a move, gaps, holds, how much happens at once, voice, music, effects and silence.
2. **Choose pace by the job of the moment, not by the style word.** Before animating, the agent says in one line what each stretch must do (arrive, be read, build, hit, turn, rest) and picks speed from that.
3. **Contrast matters more than speed.** A fast stretch feels fast beside a slow one. Plan the quiet parts first.
4. **Abrupt when the change is the message; gradual when the viewer must follow, read or feel.** Defaults in section 4.
5. **Give arriving, leaving and travelling different easings.** Today one style easing replaces all of them. The curves needed are already accepted; the guidance is missing.
6. **Measure pace only to describe it or to compare it with a chosen reference.** No target pace, no score, no gate.

**On the note that started this:** the window in clip 21 reaches half its travel at 80% of its time and is cut at 95% of its top speed. ummea's `easeIn` gets there at 66%, so it leaves sooner. TASTE-10 also let the window go fully off screen and left an empty frame. Both are fixed by a steeper curve and an earlier cut, with no new engine feature.

### How claims are labelled

- **Measured**: read from a clip in this phase. **By eye**: seen on frames.
- **Published**: a study; section 8 says how much was read.
- **Craft**: an existing ummea craft note, or common practice.
- **Ours**: a starting point chosen here, with no source. Expect to change it.

## 2. Pacing at every scale

Every number is a starting point.

### Inside one move

- **Default:** arrive fast and land softly; leave slowly and speed up; travel with both ends soft. **Override when** the move is mechanical, stepped or a hit.
  - Measured on 21: the title is half way at 14% of its time, then settles. The window and the ring do the opposite: 80% and 88%.
- **Default: cut while still moving** when an exit hands over to a new scene. End the item on the cut with its fastest frame last, still in view. **Override when** the empty space is the point, or the next scene needs a rest first.
  - Measured on 21: last frame at 95% (window) and 100% (ring) of top speed. Remocn's transition does the same and says why: no held frame before the change [C1].
- **Wind-up (anticipation) default: none.** Add a small pull the other way before a fast dash that should feel like a decision or carry weight. **Override when** the thing has a character or is heavy: make it larger. Leave it off plain text and data.
  - Measured on 18: the dot slips back 13 thousandths of the frame width, then crosses about 470 in one frame. Clip 08's dot instead slows to a rest, turns and speeds away.

### Between moves

- **Default:** overlap moves that belong together (existing 0.13 s start gap, two thirds still to run); leave a gap where a new idea starts. **Override when** the parts are one object, or each item needs its own count, as in a list being read aloud.
- Gaps between moves of 0.13 to 0.27 s were read by today's code on 21, 08, 12 and 18. That is close to the existing default, and says nothing about gaps between ideas.

### Holds and reading time

- **Default:** time a text from when it is fully readable, at 17 characters a second, plus a moment to find it (0.3 s, ours). **Override when** the voice says the same words, the words are texture, or a line should hang.
  - One short line each on 21 and 08 ran at 15 and 17 characters a second. Clip 12 holds a slogan at 4, and shows a full marketing paragraph at about 300, clearly as texture.
  - Published: viewers coped with subtitles at 12, 16 and 20 characters a second, and slow ones caused more re-reading [S1]. Subtitles are not graphics, so treat this as support, not proof.
- **Default:** a hold keeps a little life (existing `drift` advice). **Override when** stillness is the message: an end mark, a turn, a number that must land.
  - Measured: 08 rests 14 times for 0.5 to 1.3 s. 18 has a 4.3 s stretch where only a thin line creeps.

### How much happens at once

- **Default:** one thing to follow at a time. Others may move if they move together or stay in the background. **Override when** overload is the message, as in clip 20's crowd.
- The share of the picture changing differs by use: median 5% on 18, 10% on 08, 15% on 12, 17% on 21, 25% on 20. These describe five clips; they are not targets.

### Shot length and cut points

- **Default:** keep the existing 3 s (1 to 7 s) as a fallback only. First ask what the shot must deliver, then cut once it has. **Override when** a run of cuts is itself the effect.
- **Default order for choosing the cut frame:** the action or word, then the beat, then the average length.
- In a study with six professional editors, they often worked in single frames, set the timing first (half looked only at dialogue timing at that stage), then chose what to look at [S2]. So settle voice and sound timing before the picture.
- Fast cutting makes time feel quicker, yet people judge the clip as longer [S3]. More cuts do not make a slow idea shorter.

### Speeding up, slowing down, contrast

- **Default:** change one or two things at a time to raise pace: shorter shots, closer starts, more items, louder sound. Reverse them to settle. **Override when** a jolt is wanted: change all at once.
- **Default:** put the biggest contrast at the one moment that matters. **Override when** the piece is meant to be even, like a lesson or a calm film.
- By eye: 20 builds from 2.9 to 7.2 s, then one click clears the screen. 21 swings between crowded and empty, as from its wall of words to one short line.

### Story tension

- Tension comes before an event and surprise after it; it needs an open question and something at stake [S4]. So a slow stretch is only tense if the viewer is waiting for something.
- **Default:** ask the question early, delay the answer a little, then give it room. **Override when** the use is plain information: answer first.
- Speed is not tension: a fast montage with nothing open is only busy.

### Voice

- **Default:** the voice leads. Picture changes sit on its phrases, and pauses stay where meaning turns. **Override when** music leads or there is no voice.
- **Default for planning only:** 150 words a minute, replaced by the real recording once it exists. Studies disagree on a best rate [S5], so there is no target.
- Measured on our own teaser voice: 202 words a minute while speaking, 119 across the film, because 42% is silence. **The pauses make the pace, not the speaking rate.**
- **Default:** do not trim every pause. Remove stumbles; keep pauses before a turn or after a key line. **Override when** the format is a rapid short.

### Music

- **Default:** let sections set the large shape and beats set a grid to choose from. **Override when** the voice or action leads.
- Clip 12: 80% of its shots last close to a whole number of beats, and its cuts fall about 0.1 s before the beat rather than on it. This may be craft or the copy we hold.
- So "within one frame of the beat" is too narrow as the only advice. A steady small lead also works.

### Sound effects and silence

- **Default:** put the sound's hit on the frame where the move lands or changes direction, not where it starts. **Override when** a whoosh should carry the travel: put its loudest point at top speed.
- Published: the ear sets the timing. A flash is felt to move towards a nearby beep, not the reverse [S6]. A well-placed hit can make a soft landing feel sharper.
- **Default:** fewer effects as density rises; pick the moments that matter. **Override when** noise is the point.
- **Silence default:** one clear drop, just before or on the turn. **Override when** the piece is quiet throughout: then a sound is the contrast. A silence after an unfinished phrase feels tenser than one after a finished phrase [S7].

## 3. Five uses compared

| Part           | Product launch                                | Data story                            | Talking-head short                         | Music-led piece                          | Calm brand film                  |
| -------------- | --------------------------------------------- | ------------------------------------- | ------------------------------------------ | ---------------------------------------- | -------------------------------- |
| What leads     | Claims and product views                      | The number and its meaning            | The voice                                  | The track                                | Mood                             |
| Moves          | Fast in, soft landing; exits cut on the go    | Travel that explains; clear rests     | Few; support the words                     | Hits and steps on the grid               | Long, soft at both ends          |
| Holds          | Short, then one longer for the name           | A rest on most numbers                | On faces and key lines                     | Often none; a held bar as contrast       | Long, with slow life             |
| At once        | One hero; crowd as a short effect             | One value at a time                   | Speaker plus one support                   | Can be many, moving as one               | Very little                      |
| Cuts           | Uneven: words 1–2 s, product 2–5 s            | Can be none; carry one object through | On thoughts; reframe to hide trims         | Counted in beats                         | Rare                             |
| Shape          | Swings, fastest cuts near the end, quiet logo | Even, chapter by chapter              | Hook, points, close                        | Follows the sections                     | Nearly flat, one or two changes  |
| Silence        | Before the reveal                             | Rarely needed                         | Kept pauses                                | A drop-out                               | Part of the texture              |
| Usually abrupt | Word swaps                                    | Little                                | Trims, emphasis                            | Most changes                             | One dash, one wipe               |
| **Evidence**   | Clip 21, measured                             | Clip 08, measured                     | **Not measured**; craft and [S1] [S2] [S5] | Clip 12, measured; sound not listened to | Clip 18, measured; movement only |

Clip 20 is a sixth, **sound-led** case: calm, crowd, one click, calm. Sound rows here are craft or by measurement; nobody listened in this phase.

**What changes:** what leads, how long things rest, how even the shape is, and how often change is abrupt.

**What holds for all five** (our reading, not a proven law):

- One thing leads at a time.
- What must be read gets time to be read.
- Fast needs slow beside it.
- A change of pace marks a change of meaning.
- The ending gets room.

## 4. Abrupt or gradual, and which easing

Ask three questions in order. The first yes decides the default.

| Question                                                                        | Default                                | Override when                                                          |
| ------------------------------------------------------------------------------- | -------------------------------------- | ---------------------------------------------------------------------- |
| Must the viewer follow where something went, or read it?                        | **Gradual**                            | The same thing already moved this way several times                    |
| Is the change itself the message (a hit, joke, shock, new mode, a clean break)? | **Abrupt**: a cut or 1–4 frames (ours) | The mood is calm or sad: soften it, keep the contrast in size or sound |
| Is it only getting from one thought to the next?                                | **Cut while moving**, or a plain cut   | A change of time, place or chapter wants a visible turn                |

- **Both work together:** a slow lead-in makes a sudden end stronger, and a sudden arrival can settle slowly.
- **A likely mistake to check:** something abrupt with nothing to land on. If the frame after it is empty by accident, cut earlier.
- Published support is partial. Sudden appearance pulls attention [S8]. Soft starts and ends helped people track moving points [S9], but showed no clear gain for a robot's movement [S10].

### Easing by job

All curves were run through `parseEasing` and accepted. "Half way" is the share of the time used when half the distance is done.

| Job                 | Default                                         | Half way | Override when                                                                | Evidence                                   |
| ------------------- | ----------------------------------------------- | -------- | ---------------------------------------------------------------------------- | ------------------------------------------ |
| Arrive              | `cubicBezier(0.22,1,0.36,1)`                    | 13%      | Quiet: `easeOut` (34%)                                                       | 21's title: 14%; same curve in Remocn [C1] |
| Leave, then a cut   | `cubicBezier(0.3,0,0.8,0.15)`                   | 81%      | Small or minor item: `easeIn` (66%). Rush: `cubicBezier(0.7,0,0.84,0)` (90%) | 21's window: 80%, ring: 88%                |
| Travel in view      | `easeInOut`                                     | 50%      | Long journey at one speed: `linear` in the middle, soft ends                 | Craft, [S9]                                |
| Hit                 | A cut, or 1–4 frames with `easeOut`             | –        | It should feel heavy: add a wind-up                                          | Craft                                      |
| Settle with bounce  | `bouncy` (10% past, then back)                  | 9%       | Serious or precise tone: no bounce                                           | 20's cards: about 10% past                 |
| Slow life in a hold | `linear`                                        | 50%      | It must stop inside the shot: `easeOut`                                      | Existing `drift`                           |
| Wind-up, then go    | `cubicBezier(0.36,0,0.66,-0.3)` (3% back first) | 84%      | Most text and data: leave it out                                             | 18's dot, by shape only; curve is ours     |
| Stepped, hand-made  | `steps(n)`                                      | –        | Any smooth look                                                              | Craft                                      |

**Names that mislead:** `gentle` overshoots 16% and `strong` 31%, and both are half way before 8% of their time. They are springs, not soft or powerful moves. Do not pick them by name.

## 5. What we cover today, and what is missing

| Place                                                | Already covers                                                                                                                                                                                                                    | Missing or too narrow                                                                                                                                                                  |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/craft/pacing-and-rhythm.md`                    | Shot length (7–9), cut rate follows the arc (13–15), beats (19–22), holds (26–28), checking the cut (32–33)                                                                                                                       | Speed inside a move, abrupt or gradual, amount at once, reading time, voice pace, effects, differences by use. Its arc comes from one teaser. The beat default is one frame either way |
| Preset `pacing` (`style-preset.ts` 25–38, 261–269)   | Shot min, default, max; beat tolerance; three hook times                                                                                                                                                                          | One flat range for the whole video. No holds, reading time or change over time                                                                                                         |
| Preset `motionFeel` (`style-preset.ts` 151–167, 343) | Move length, gap, overlap, one easing, hold share, opening and change pattern. Empty by default                                                                                                                                   | One easing for every job. If set, it replaces every pattern's own easing except `drift` (`motion-vocabulary.ts` 229–239), so exits cannot differ from arrivals                         |
| `motion-vocabulary.ts` (36–88)                       | Seven patterns with timings from three replicas                                                                                                                                                                                   | Entrances, changes and a drift: no exit pattern, no wind-up, no "cut while moving". Exits exist only as separate presets                                                               |
| Other craft docs                                     | `motion-and-graphics.md`: `easeInOut` default (82), move lengths and stagger (91–98). `captions.md`: reading speed (17–20). `story-and-hooks.md`: arc and tension (14–18). `sound-and-music.md`: silence (8), hits on events (22) | Good advice, spread over five files. `easeInOut` is given for everything. Nothing says how voice, picture and sound pace each other                                                    |

**Engine:** nothing found missing for these defaults. Curves, springs, steps and per-key easing exist. The gap is guidance, then choice of easing by job in the preset.

## 6. What can be measured today

Marks were written by eye and fingerprinted before any reader ran. Clips 21, 08 and 20 were already known from DETAIL-R5, so theirs are not blind. Limits were set in `limits.md` first; tests added afterwards are marked **after**.

### Which clip stands for what

All five fitted their label. 18 is calm by eye (grey, one dot, long slow stretches). 12 is footage and type cut in near-even steps. The owner's limits stand: 20 is kept for sound, 18 for movement; no styling lessons are drawn from either.

### Result by part

| Part                                 | Result                           | What happened                                                                                                                                                                                                                                      |
| ------------------------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hard cuts, different scenes          | **Works today**                  | 12: 47 of 47, 4 false                                                                                                                                                                                                                              |
| Hard cuts, similar scenes            | **Worked in a trial**            | 21: 4 to 5 of 20 today, 18 of 20 with DETAIL-R5's trial finder. That finder is worse elsewhere: 13 false on 12, 17 on 20. 18: 1 of 2 with all three                                                                                                |
| Speed inside a move                  | **Worked in a trial**            | Matched points gave the right shape on all three moves of 21; a simple outline did on 18's growing dot. 20's crowd failed: it moves in jumps. Today's reader named the window exit rightly, but called the settling title `ease-in`                |
| Overshoot, wind-up                   | **Worked in a trial**            | 20's first card and 18's dot, each with a mask made by hand for that clip                                                                                                                                                                          |
| Gaps between moves                   | **Works today, unchecked**       | One typical gap per clip; no marks to test it against                                                                                                                                                                                              |
| Holds                                | **Worked in a trial**            | 6 of 7 marked holds found. The seventh, 0.27 s, is shorter than the 0.4 s limit. A thin moving line still counts as "still"                                                                                                                        |
| Reading time                         | **Only by looking**              | Counted from marks: no reader says when a text is fully readable                                                                                                                                                                                   |
| Amount at once                       | **Worked in a trial, unchecked** | Share of the picture changing. It cannot tell one big thing from ten small ones                                                                                                                                                                    |
| Build and calm                       | **Worked in a trial, partly**    | Calmest stretch right on 21 and 20, and 0.1 s outside the mark on 18. Busiest right on none: 20's ran about 0.2 s past its mark, 18's was its opening, and 21's was moving phones, not its fast cutting. Movement and cut rate must be shown apart |
| Beats, onsets, loudness              | **Works today**                  | On a test track with known beats, both readers were within 0.01 s. Key and tone were not recognised on any clip                                                                                                                                    |
| Do cuts follow the beat?             | **Worked in a trial (after)**    | See below                                                                                                                                                                                                                                          |
| Does movement follow loudness?       | **Not readable**                 | No limit was set beforehand; by DETAIL-R5's (p under 0.02) only 21 matched (r 0.23, p 0.002). **After**, without the last 4 s, 20 and 18 rose but still missed it (p 0.04, 0.045)                                                                  |
| Voice pauses                         | **Works today**                  | 26 of 29 planned phrase starts found within 0.15 s. Words need the script or a transcript                                                                                                                                                          |
| Tension, whether a pause feels right | **Not readable**                 | Needs a person watching and listening                                                                                                                                                                                                              |

### Beats: the planned test was unfair

- **Planned:** slide the cuts round the clip 400 times and see how often they fit as well. On 12 this found nothing (p 0.23 within one frame, 0.14 within three). Against sound onsets, a looser three-frame check passed (p 0.015), but onsets are so dense that luck alone gives 89%.
- **Why it cannot work there:** evenly spaced cuts fit again whenever they slide by a whole beat. DETAIL-R5 used the same kind of test, so its "no match shown" is weaker than it sounds for evenly cut clips.
- **After:** where in the beat does each cut fall? On 12 they gather tightly (p below 0.001), about 0.1 s early. On 21 there is no clear pattern (p 0.065).
- This test was chosen after seeing the data and tried on two clips. It needs new clips before anyone relies on it.

### Limits

- Five clips and one voice track, all short and mostly studio graphics. No talking head, no filmed scene, no long film.
- One model wrote the marks and read the results. Clip 12's marks were made on every third frame.
- The two exits' time windows were shortened by a frame after they were seen to run past the cut.
- Three easing matches from one clip cannot set a house curve. They show the curves are usable, not that they are best.

## 7. Recommended phases

Listed only: nothing is built or drafted. Phases already recommended in [analysis.md](analysis.md) (DETAIL-R5) and [aesthetics.md](aesthetics.md) (AESTH-R1) are pointed to, not repeated.

| Order | Phase                                                                                                                                                                                                        | Files                                                                                                     | Why                                                                     | Drop if                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| 1     | **Rewrite the pacing craft doc**: job of each stretch, abrupt or gradual, easing by job, holds, voice, sound, five uses. Replace text rather than add; point other docs to it. Same form as AESTH-R1 phase 1 | `docs/craft/pacing-and-rhythm.md`; one-line fixes in `motion-and-graphics.md` 82 and `sound-and-music.md` | Largest gap, no code. The doc ships in the app, so it changes behaviour | On two rebuilt moments and one original, the owner sees no better choice of pace |
| 2     | **Easing by job in the preset**: optional arrive, leave and travel easings in `motionFeel`; the present `easing` stays as the fallback                                                                       | `style-preset.ts`, `motion-vocabulary.ts`, `motion-presets.ts`, tests                                     | One easing cannot serve both ends of a move                             | After phase 1 the agent already sets easings per move correctly                  |
| 3     | **An exit pattern that ends on the cut**: leaves slowly, speeds up, last frame still in view                                                                                                                 | `motion-vocabulary.ts`, `apps/desktop/src/bun/edit-tools.ts`, tests                                       | The owner's note, made one call                                         | Phase 1 alone fixes exits in the next rebuild                                    |
| 4     | **Clearer names or help text for the springs** (`gentle`, `strong`)                                                                                                                                          | `motion.ts` help text; keep old names so saved projects load                                              | Names promise the opposite of what they do                              | The agent never picks them                                                       |
| 5     | **Pace in `compare_reference`**: movement, cut rate, loudness and rests as separate rows over time, as plain differences                                                                                     | With DETAIL-R5 phases 2 and 4 and AESTH-R1 phase 3, not as a new tool                                     | Needs better cuts first                                                 | Its notes disagree with the owner more often than AESTH-R1's limit allows        |
| 6     | **Beat position of cuts**, tested on new clips                                                                                                                                                               | `reference-motion.ts`, `packages/core/src/audio-analysis`                                                 | Could show a steady lead that "on the beat" misses                      | It finds patterns in clips whose sound was swapped                               |
| 7     | **Talking-head evidence**: two or three clips the owner likes, read the same way                                                                                                                             | Research only                                                                                             | The weakest column in section 3                                         | Talking heads are not a near-term use                                            |

**Not recommended:** a pacing score, a target cut rate, a "too slow" or "too fast" warning, or a check that cuts are on the beat.

## 8. Disagreements and sources

### Where good projects disagree

| Job             | Approach A                                                   | Approach B                                                                                               | A wins when                       | B wins when                                              |
| --------------- | ------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------- | --------------------------------- | -------------------------------------------------------- |
| Leaving a scene | Speed up straight into the cut: Remocn [C1]                  | Pull back, dash, then settle: Motion's `anticipate` [C2]                                                 | A new scene takes over            | The thing stays in view                                  |
| Describing pace | One label from the average shot: OpenMontage [C3]            | A strip of activity over time, plus still stretches: givemotion [C4]                                     | A quick sort of many videos       | Deciding anything: an average hides build and rest       |
| Stillness       | Fail any stop over 15 frames before the ending: cinetic [C5] | Hold as long as the moment needs: clips 18, 08 and 20 all break that limit, by our own stillness measure | Busy promo films made by an agent | Calm, data and sound-led work. We side with B, as advice |

**Pattern library:** "Let the reliable part decide" applies: code reads cuts, speed and rests, a person judges tension. `draft` line for "Turn opinion into a measured gap", under "Broke when": sliding an even rhythm along itself always fits again, so it cannot serve as the chance test. Save with /unbox2 learn.

### Code

Read in the local index; GitHub is blocked here, so the links were built from the indexed commit and not opened. Licences: unverified. Ideas only, no code taken.

- **C1** [Remocn letter-gate, lines 157–158 and 222–226](https://github.com/Remocn/remocn/blob/7a7e03f67858f1959d5d404eada792ccca212bd1/registry/remocn/letter-gate/index.tsx#L157-L226)
- **C2** [Motion `anticipate`, lines 3–8](https://github.com/motiondivision/motion/blob/95c12c662dafdc03a923567d930a132b33e585f4/packages/motion-utils/src/easing/anticipate.ts#L3-L8)
- **C3** [OpenMontage pacing label, lines 644–655](https://github.com/calesthio/OpenMontage/blob/cdf36a075870201b164c1d865c00dbf7243c9ac0/tools/analysis/video_analyzer.py#L644-L655)
- **C4** [givemotion recipe and pacing strip, lines 826–858](https://github.com/givemotion/givemotion/blob/d7847c8b1e27486c06dbb05d97bb3646f4c12eb9/src/analyze.js#L826-L858)
- **C5** [cinetic stillness check, lines 1049–1066](https://github.com/Leonxlnx/cinetic/blob/07e41b240ad41e3831732b2257e491882b6c4ef3/skills/cinetic/kit/scripts/frames.mjs#L1049-L1066)

No repository was added. The index had little on reading time or voice pace; that did not change the decision.

### Studies

PubMed Central (S8) asked for a robot check, which was not bypassed. The S7 and S9 pages are blocked by this machine's network settings, so those links were not opened. "Summary only" means a search summary, not the paper: treat those claims as leads.

| #   | Source                                                                                                                                                   | Read                           | Strongest limit                                                                                                                                                     |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| S1  | [Szarkowska 2018, fast subtitles](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0199331)                                             | Part read                      | Film subtitles, 74 viewers; slow ones were also shortened, so speed and wording are mixed                                                                           |
| S2  | [Tran 2026, micro-edits](https://arxiv.org/html/2610.40653v1)                                                                                            | Part read                      | Six editors, scripted dialogue only                                                                                                                                 |
| S3  | [Cancer 2025, editing and time](https://www.frontiersin.org/journals/human-neuroscience/articles/10.3389/fnhum.2025.1595599/full)                        | Part read                      | It reports Balzarotti 2021 for this claim: silent clips of everyday actions, 11 to 13.5 s                                                                           |
| S4  | [Lehne 2015, tension and suspense](https://www.frontiersin.org/journals/psychology/articles/10.3389/fpsyg.2015.00079/full)                               | Part read                      | A theory paper; it says the exact role of uncertainty is still debated                                                                                              |
| S5  | [Roy 2022](https://arxiv.org/abs/2201.05651) and [an AAEE 2025 paper](https://arxiv.org/pdf/2512.16254), speaking rate                                   | Roy: abstract. AAEE: part read | Lectures. A search summary gives Roy's figure as 115–120 words a minute, not confirmed. AAEE reports others' advice: some say about 185–254, others a moderate rate |
| S6  | [Vidal 2017, beeps and flashes](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0172028)                                               | Part read                      | Beeps and flashes in a lab. Added noise let vision lead instead                                                                                                     |
| S7  | [Margulis 2007, silences in music](https://collaborate.princeton.edu/en/publications/silences-in-music-are-musical-not-silent-an-exploratory-study-of-/) | Summary only                   | Music alone, no picture                                                                                                                                             |
| S8  | [Review of capture by sudden onsets](https://pmc.ncbi.nlm.nih.gov/articles/PMC11908675/)                                                                 | Summary only                   | Search tasks in a lab; the effect depends on the task                                                                                                               |
| S9  | [Dragicevic 2011, speed of animated transitions](https://hal.archives-ouvertes.fr/inria-00556177v2)                                                      | Summary only                   | Tracking points in charts, not enjoyment; the best speed varied by transition                                                                                       |
| S10 | [Schulz 2019, robot movement](https://arxiv.org/abs/2003.11443)                                                                                          | Abstract read                  | A cleaning robot. Included because it found no clear benefit                                                                                                        |

Film studies of shot length (Cutting and others) were found but not used: they cover feature films, and AESTH-R1 already judged them unsuited to short videos.

## 9. Result of phase 1 (PACE-1, 2026-12-31)

**The rewritten pacing advice was taken out: the owner preferred the old advice in all three comparisons.** Only the help text saying that `gentle` and `strong` are springs that overshoot stays.

- **Test:** ummea's in-app agent built three briefs twice, once with the old guides and once with the new. Prompt, model and limits were the same on both sides; only the guides and that help text differed. The owner compared the pairs with the sides hidden.

| Brief                                 | Better pace | Owner's note                                             |
| ------------------------------------- | ----------- | -------------------------------------------------------- |
| App window, after a moment in clip 21 | Old         |                                                          |
| Dot, after a moment in clip 18        | Old         | The new one was better when the name appears             |
| Original data story, 16 s, with sound | Old         | Music and effects are temporary until sound design comes |

- **The new advice reached the agent and changed its choices:** two of the three new builds use curves from its easing table, and the third a custom curve; no old build has any. The pace was still not better.
- **The agent does not open the pacing guide by itself.** In two trial builds, with two prompt wordings asking for it, it opened only `motion-and-graphics`. For the six compared builds, a small app change sent the pacing guide along with that one. This change and the prompt line came out too.
- **Seen on frames, not proven as the cause:** in the window and data pieces the old builds brought cards or words in one after another, and counted up to 1,200. The new ones showed whole groups at once and the number complete, and in the app window the crowd started before the window had left.
- **Limits:** one build per side, so chance can play a part. Voice and talking heads were not tested.
- **For later phases:** sections 1 to 4 are still a reading of five clips, but do not put them back into the guides as written. Phases 2 and 3 in section 7 rest on the same idea, so test them against the owner's eye before building.

The videos, briefs, logs and the removed text are in git-ignored `.gg/runs/pace-1/`.

## 10. Result of phases 2 and 3 (PACE-2, 2026-12-31)

**Built: easing by job, an exit that ends on the cut (`leave`), a wind-up (`windUp`), and pacing numbers for each of the nine looks.** The owner compared four short pairs with the sides hidden before anything was built.

| Pair                    | Owner's pick | Owner's note                                                  |
| ----------------------- | ------------ | ------------------------------------------------------------- |
| Exit, app window        | Tie          | "both look good, so it will depend on the needs of the video" |
| Wind-up, milk van       | Tie          | The same                                                      |
| `punch`, today or new   | New          | Shots of 1.5 s, not 3; quicker moves; an exit                 |
| `gallery`, today or new | New          | Shots of 6 s, not 3; no overshoot; a slow exit                |

- **Why the exit was kept:** in PACE-1 neither app window was in view on its last frame. The old-advice one was 1.3 frame widths off screen; the new-advice one was gone two frames early. The data story's exits were not checked.
- **The exit and the wind-up are choices, not defaults.** The tie says the usual slide right out of frame is as good, so the craft doc offers both.
- **Today's side** slid the window and the van right out on `easeIn`; the looks had no exit. So the pairs compare whole ways of moving, not one curve against another.
- **How it ends:** a third of what was in view is left on the last frame, measured over all the items together. Words are measured by a guess at their width, on the short side, because their box is often much wider.
- **Only `punch` and `gallery` were judged.** The other seven looks' numbers are ours, by character, and unmeasured. Expect to change them.
- **Limits:** one owner, one pair each, silent, made by hand and not by the in-app agent. Whether the agent picks the new exits well has not been tried.

The videos, picks, project files and scripts are in git-ignored `.gg/runs/pace-2/`.
