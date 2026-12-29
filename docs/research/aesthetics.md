# Can taste be measured, and does that help an agent? (AESTH-R1)

## Decision (2026-12-29, experimental, expected to change)

- **Is it feasible? Partly.** Code can measure parts of what people respond to: movement, colour, contrast, crowding, timing. No formula or model we found measures taste itself. Published links are averages over many people, often weak, and differ by person and by subject.
- **Does it suit an editor run by an agent? Only as a comparison.** "Your background's colour hardly moves; the reference's does" is useful. "This scores 6.2" is not: it rewards the average.
- **Do not build** a beauty score, a learned aesthetic model, target values, or any gate.
- **Worth trying next:** differences over time against a chosen reference, as notes, and a small dated list of the owner's own preferences.

Our own trials back this up: ten measures over eleven rebuilds, and **none met the bar set before looking**. The best got 8 of 11.

## How sources are labelled

- **Part read:** abstract plus at least some methods or results.
- **Summary only:** abstract and opening pages only.
- No paper was read in full. Numbers in brackets like [4] point to [Sources](#sources).

## What the research says

**Order, complexity and ease**

- The classic claim is that medium complexity is liked best. In one test the average did show that curve, but it was made of two opposite groups: 20 of 30 people liked simple images more, 10 liked complex ones more [1].
- Another study found that the answer changes with the question: in paintings, complexity went up with "beauty", slightly down with "pleasant", and had no link with "liking" [2].
- "Easy to take in is pleasing" is a well-known theory [3]. Its own authors separate pleasure from artistic value. Harder portraits gained liking when people judged them repeatedly [4].

**Image statistics**

- A middle balance of coarse and fine detail is liked on average, though some people prefer the extremes [5].
- For oil paintings, image statistics explained only 6–15% of beauty ratings, and matching the real world did not matter [6]. A study by subject reached up to 75%, but the statistics that mattered changed with the subject, and it reports no strong evidence for one universal number [7].

**Learned models**

- NIMA learns from contest photos scored by amateur photographers. It predicts average scores moderately (correlation 0.636) but disagreement between people poorly (0.233). It tends to prefer high contrast and boosted detail [8].
- An audit of the LAION aesthetic model found that it favours realistic landscapes, cityscapes and portraits by western and Japanese artists [9].
- Averaging many people does not remove personal bias [10].
- DOVER scores ordinary user videos, not designed motion graphics [11].

**Composition**

- Liking depended on evenness as well as balance, and the measure that best matched balance was not the one that best matched liking [12].
- Good photos break the thirds and centring rules, often for a visible reason such as symmetry or reflections [13].

**Type**

- An easy font made easy poems nicer; the expected reverse for hard poems did not appear [14].
- The fonts that people read fastest differ from person to person [15].
- We found no viewer study of moving type.

**Colour**

- Direct disagreement: one study found that similar hues are liked and judged harmonious, and strongly contrasting ones are not [16]. A later survey found the highest preference near opposite hues, with large differences between hues [17].

**Film editing**

- Shot lengths in popular films have grown more fractal-like (similar ups and downs at every scale) over a century, which the authors link to attention, not to quality [18].
- Viewers' eyes scatter for a few frames after each cut. The link between shot length and shared gaze was not significant (0.35, p = 0.19) [19].

**Movement**

- Jerkier Tai Chi was rated lower (R = 0.51), from only 25 clips [20].
- People preferred smooth hand animation, but slightly rougher than perfectly smooth [21].
- In live dance, performers moving in time predicted enjoyment, only where an audience agreed [22].

**Music, and picture with sound**

- Medium predictability was liked best in two linked studies [23], and medium syncopation in another [24]. A later test with 179 people and real drum patterns found no such effect [25].
- Editors do cut with music, but by genre and often slightly off the beat on purpose [26].
- Matching art and music as the artist intended raised the sense of fit, not enjoyment [27].
- A trailer system that varies shot length with musical energy beat its rivals on rhythm with 26 viewers [28].

**Sameness**

- Different language models gave far more similar creative answers to each other than people did [29].
- Training image models towards a preference score pushes them to one narrow style; the authors blame the score's own bias [30]. This is the owner's worry, seen in image models.

## Candidate principles

"Liking" means average liking in a study, not proven quality. **None is shown to measure real quality.** Computable: F = one frame, T = a stretch of time, S = soundtrack.

| Principle             | What it measures                            | Evidence and limits                                                | Liking or quality        | Fits                                                    | Computable                | Verdict                             |
| --------------------- | ------------------------------------------- | ------------------------------------------------------------------ | ------------------------ | ------------------------------------------------------- | ------------------------- | ----------------------------------- |
| Complexity            | Edges, compressed size                      | Average curve hides opposite tastes [1][2]                         | Liking, splits by person | Any, only within one look                               | F, T                      | Against a reference only            |
| Ease of taking in     | Contrast of subject and ground, familiarity | Broad theory; challenging work can win [3][4]                      | Liking                   | Explainers, captions, adverts; less so art pieces       | F, partly                 | Note, for words that must be read   |
| Detail balance        | Spectrum slope                              | Weak across subjects [5][6][7]                                     | Liking                   | Photos, paintings; doubtful for flat graphics           | F                         | Drop                                |
| Balance and thirds    | Where visual weight sits                    | Balance is not liking; rules are broken well [12][13]              | Liking                   | Photos, footage                                         | F                         | Drop as a measure; keep as craft    |
| Focus                 | How gathered the eye-catching areas are     | Our proxy, no liking study found; failed our trial                 | Neither shown            | Single-subject shots, not grids                         | F                         | Drop                                |
| Tonal depth           | Soft light and dark inside surfaces         | Tonal variation helped in paintings [6]; the rest is owner's notes | Liking, one owner        | Cards, screens, 3D; not flat print                      | F                         | Against a reference only            |
| Type choice           | Letter shape, spacing                       | Depends on reader and text [14][15]; moving type unstudied         | Reading ease             | Anything with words                                     | F, size and contrast only | Note on legibility only             |
| Colour harmony        | Hue distances                               | Studies contradict each other [16][17]                             | Liking                   | None reliably                                           | F                         | Drop                                |
| Colour drift          | Colour changing over time                   | No study found; owner's "very important" note                      | One owner                | Soft backgrounds, brand films                           | T                         | Against a reference; best next test |
| Life in holds         | Small movement after things land            | No study found; owner's most repeated note                         | One owner                | Polished brand films; not stark, stepped or poster-like | T                         | Against a reference; best next test |
| Smoothness            | Jerk of the movement                        | Good for bodies and hands [20][21]; not tested on graphics         | Liking                   | Natural movement; not stepped animation                 | T                         | Per element, against a reference    |
| Shot rhythm           | Pattern of shot lengths                     | About attention in films [18][19]; too few shots in short clips    | Attention                | Long films                                              | T                         | Drop for short videos               |
| Musical expectation   | Surprise and predictability                 | Supported and contradicted [23][24][25]                            | Liking                   | Music-led pieces                                        | S, needs a music model    | Drop                                |
| Picture against sound | Cuts and movement near sound events         | Practice is real but loose [26][27][28]                            | Practice, some liking    | Music videos, trailers, sound-designed pieces           | T with S                  | Note, never "must hit the beat"     |
| Learned score         | Average rating predicted by a model         | Biased, blind to disagreement [8][9][10][11]                       | Average liking           | Photos, user videos                                     | F or T                    | Drop                                |
| Likeness to own work  | How close our videos are to each other      | Sameness is well shown [29][30]; no agreed video measure           | Neither: variety         | All                                                     | T                         | Later, once there are enough videos |

## Trials

### Method

- **Material:** six excerpts from kept clips 21, 15, 04 and 09, each against our own rebuilds: TASTE-10 (`logo`, `screen`, `ring`, first build and revision), TASTE-7 (`letters`, `swatches`, `windows`) and TASTE-9 (`letters`, `windows`). Eleven pairs, matching in size, rate and frame count.
- **Set in advance** in `expected.md`: ten measures, their direction, and the bar (9 of 11 pairs, all six excerpts, and the spoiled copies moving the right way).
- **Control:** the same clip re-encoded, and shrunk and enlarged. A smaller difference counts as "same".
- **Spoiled copies:** holds frozen, every second frame repeated ("stepped"), colour cut to 40%. Moving the sound, reversing the shots (all 21 clips) and exchanging the two halves of each of the six excerpts were done on the measured data, not as new files.
- Files: git-ignored `.gg/runs/aesth-r1/` (`pairs.txt`, `spread.txt`, `posthoc.txt`, `repeats.txt`).

### Clip against rebuild

"Told apart" means in the expected direction and beyond the control.

| Measure                  | Told apart | Same | Wrong way | Excerpts | Its spoiled copy noticed | Met the bar |
| ------------------------ | ---------- | ---- | --------- | -------- | ------------------------ | ----------- |
| Life in holds            | 8 of 11    | 0    | 3         | 5 of 6   | frozen 6 of 6            | No          |
| Edge density             | 7          | 0    | 4         | 5        | none made                | No          |
| Colourfulness            | 7          | 0    | 4         | 6        | colour cut 6 of 6        | No          |
| Colour drift             | 7          | 1    | 3         | 4        | colour cut 6, frozen 1   | No          |
| Tonal depth              | 7          | 0    | 4         | 6        | none made                | No          |
| Smoothness (whole frame) | 6          | 0    | 5         | 5        | stepped 6 of 6           | No          |
| Compressed size          | 6          | 1    | 4         | 5        | none made                | No          |
| Detail balance           | 6          | 1    | 4         | 5        | none made                | No          |
| Focus                    | 3          | 0    | 8         | 2        | none made                | No          |
| Colour harmony           | 1          | 2    | 8         | 1        | none made                | No          |

- **How to read 8 of 11:** a coin would do that well about one time in nine, and the pairs share source clips, so even the best result is weak.
- **The controls were tiny**, so "told apart" is a low hurdle. "Wrong way" results are therefore real differences, not noise.
- **On the owner's TASTE-10 notes:** life and colour drift each told 5 of 6 apart. That suits notes about things stopping and gradients standing still, on one source film.
- **Against the owner's verdict:** the owner called TASTE-9 `windows` "much better" than TASTE-7. Six measures put it nearer the clip (life, focus, colourfulness, harmony, drift, depth) and four further away.

### What the frames showed

- **Film grain fakes life.** Our `logo` revision scored 0.169 against the clip's 0.099. The same project without grain scores 0.015. A follow-up on averaged blocks, tried after seeing this, fixed `logo` but got `screen`'s first build wrong: still 8 of 11.
- **Missed cuts spoil time measures.** Our simple finder missed changes inside `screen` and `ring`, and in the `logo` clip. TASTE-10 found the same weakness in the app.
- **`letters` goes the wrong way on purpose:** the clip fills the frame, then stops dead. More movement was not better.
- **Obvious faults were missed.** TASTE-7 `windows` leaves most of the screen black near the end; focus called it more gathered than the clip.

### Across the 21 clips

| Measure         | Lowest kept | Median | Highest kept | Rejected clips inside that range |
| --------------- | ----------- | ------ | ------------ | -------------------------------- |
| Life in holds   | 0.0003      | 0.071  | 0.61         | 4 of 4                           |
| Smoothness      | 0.16        | 0.45   | 3.98         | 3 of 4                           |
| Edge density    | 0.006       | 0.11   | 0.19         | 4 of 4                           |
| Compressed size | 0.047       | 0.15   | 0.46         | 4 of 4                           |
| Detail balance  | 0.18        | 0.35   | 0.54         | 4 of 4                           |
| Focus           | 0.22        | 0.42   | 0.67         | 4 of 4                           |
| Colourfulness   | 0           | 40     | 125          | 4 of 4                           |
| Colour harmony  | 0           | 0.21   | 1.97         | 4 of 4                           |
| Colour drift    | 0.008       | 4.3    | 16.7         | 4 of 4                           |
| Tonal depth     | 0.22        | 3.1    | 5.5          | 4 of 4                           |

- **There is no "good" number.** Kept clips differ up to about 2,000 times on life and drift, and the rejected ones sit among them.
  - Rule set before measuring: if the highest kept clip is over 3 times the lowest, there is no shared target. Nine of the ten measures passed that mark.
  - Detail balance fell just short, at 2.96 times; focus only just passed, at 3.10. The other eight were at 9.8 times or more, or started at zero.
  - Detail balance still gives no target: all 4 rejected clips sit inside its kept range, so it cannot separate kept from rejected.
- **A smoothness rule would mark down chosen work.** Kept clips 10 and 20 score 3.98 and 3.45; our deliberately stepped copies score 3.6 to 4.2. Clip 10 mostly changes picture every fourth frame. Whether that is the style or the copy we hold is not known.
- **Frame measures cannot see order; time measures react, but not to story.** Neither reordering test moved a frame measure.
  - Reversing whole shots on the 17 kept clips moved time measures by at most 15% (colour drift).
  - Exchanging the halves of the six excerpts moved life by at most 4%, but smoothness by up to 75% and colour drift by up to 110%, both on `letters`. A likely cause, not proven: the exchange joins unrelated frames, and our simple cut finder can miss that join.
  - Story and meaning are not in these numbers.

### Picture against sound

Share of cuts and movement peaks within 50 ms of a sound event, minus what shifted sound gives by chance.

- Above chance on 13 of 17 kept clips, but by a median of only 0.08; six passed 0.1.
- Moving the sound 0.25 s lowered it on 10 of 17, and reversing the shots on 12 of 17. **It did not reliably notice.**
- Clip 20, kept by the owner for its sound match, scored highest (0.35), from only 10 events.
- Most clips have so many sound events that nearly anything lands near one. Loud, well-separated events may work better; not tried. The rebuilds have no sound.

### Limits

Few clips, one owner, rebuilds by one agent, frames read at 320x180. This can rule measures out; it cannot prove that one measures taste.

## Existing code

| Project                                                                                                   | Licence                                   | Useful for                                          | TypeScript?                                                                                                                                                |
| --------------------------------------------------------------------------------------------------------- | ----------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [aalto-ui/aim](https://github.com/aalto-ui/aim/tree/89cee07f5809a7fb26d11d16822ed0738318b377)             | MIT                                       | Clutter, colourfulness, harmony, white space        | Simple ones yes: colourfulness is a few lines. Its harmony part adapts another project whose licence we did not check. Its NIMA model needs PyTorch        |
| [VQAssessment/DOVER](https://github.com/VQAssessment/DOVER/tree/f1ddc96215bc7fbcf8f315c65d47905f339c3419) | S-Lab 1.0, **non-commercial**: ideas only | Learned video quality                               | Not directly; it has an ONNX export script. Weights 240 MB, mobile 43 MB. Authors report 9.7 s on a processor, 47 ms on a graphics card, for 10 s of 1080p |
| [Vchitect/VBench](https://github.com/Vchitect/VBench/tree/fd18b3d055cb0fc6f066ca90fe2c3c8cbb698490)       | Apache-2.0                                | Shows the usual method: average a LAION frame score | No: needs PyTorch and a large image model (size not checked). Averaging frames ignores time                                                                |

No model was run here; speed on this machine is unmeasured. We already own colour, motion, cut, element and onset reading in TypeScript; beat reading runs a downloaded Rust program with a learned model. These are the starting point for the phases below, but cuts between similar scenes (phase 2) are still missed.

## Avoiding the average

1. **No universal targets and no combined score.** The kept clips show why.
2. **Compare only with something chosen:** a reference the owner picked, or the project's own look.
3. **Report the difference, not a mark**, in plain words with the time: "holds move less than the reference, 2.0–2.3 s".
4. **Keep deliberate departures.** Once the user or agent has chosen to differ, do not repeat the note.
5. **Never loop on a number.** A note is read once; no automatic redo. Preference scores used as goals are what narrow a style [30].
6. **Keep opposites.** Store "stark and still" beside "soft and drifting", so guidance offers choices rather than one house style.
7. **Watch our own sameness** across finished videos, later, as information only.

## Keeping provisional guidance

Extend the existing "Default / Override when / Seen in" form in `docs/craft/`. No new system.

> **Provisional** (2026-12-29, owner's TASTE-10 review): on soft brand films, keep a little movement and colour change after things land.
> **Applies to:** soft gradients, logo and title holds. **Override when:** the look is stark, stepped or poster-like, or stillness is the point.
> **Seen in:** 21. **Against:** 02, 12 and 17 hold almost still. **Look again:** 2027-03.

**Three sources, always named**

- **A video the owner picks:** what it does, with clip and time.
- **The owner's choice between two versions:** which won, and the reason in the owner's words. One choice is a hint; call it a pattern after three that agree, in at least two projects.
- **Published research:** link, read label and strongest disagreement. It never outranks the owner's choice.

**Rules**

- Always advice; it never blocks, scores or triggers a redo.
- At most ten provisional notes at once, so they stay cheap to read. A new one replaces the weakest.
- Remove a note when the owner says so, when two later choices go against it, or when its review date passes with no new support. Git keeps the history.
- `docs/craft/` ships in the app, so each edit changes how the agent behaves: keep edits small and dated.

**What the owner does**

- Pick a favourite video whenever one appears. Optional.
- When a finished video already has two versions, say which is better and, if easy, why. At most one choice per video; skipping is fine.
- About every three months, glance at the list of ten or fewer and strike what feels wrong. A few minutes.

The agent does the rest: writing, dating, linking and removing.

## Recommended build phases

Listed only. Nothing is built and no Roadmap phase is drafted.

1. **Provisional notes in the craft docs.** Add the form above and the first two or three notes from TASTE-10. _Drop if_ the agent ignores them, or videos start to look alike.
2. **Find cuts between similar scenes.** Time measures are unsafe without it, and TASTE-10 already needs it. _Drop if_ it starts splitting single shots.
3. **Differences over time against a reference.** Life in holds and colour drift, resistant to grain, as plain notes in `compare_reference`; check first what it already reports. Needs phase 2. _Drop if_, on ten new pairs, the notes agree with the owner fewer than eight times.
4. **Remember the owner's choices.** A dated line per choice, feeding phase 1. _Drop if_ the owner mostly skips it.
5. **Smoothness per element.** Use existing element tracks, not the whole frame. _Build nothing_ until phase 3 proves useful.
6. **Sameness across our own videos.** _Build nothing_ until about ten finished originals exist.
7. **A learned aesthetic score.** _Build nothing._

## Sources

| #   | Source                                                                                                              | Read         |
| --- | ------------------------------------------------------------------------------------------------------------------- | ------------ |
| 1   | [Güçlütürk 2016, liking and complexity](https://pmc.ncbi.nlm.nih.gov/articles/PMC4796011/)                          | Part read    |
| 2   | [Marin 2016, Berlyne revisited](https://pmc.ncbi.nlm.nih.gov/articles/PMC5095118/)                                  | Summary only |
| 3   | [Reber 2004, processing fluency](https://pages.ucsd.edu/~pwinkielman/reber-schwarz-winkielman-beauty-PSPR-2004.pdf) | Summary only |
| 4   | [Belke 2015, challenging art](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0131796)            | Summary only |
| 5   | [Viengkham 2018, fractal scaling](https://pmc.ncbi.nlm.nih.gov/articles/PMC6123544/)                                | Summary only |
| 6   | [Swartz 2024, beauty and scene statistics](https://pmc.ncbi.nlm.nih.gov/articles/PMC11339329/)                      | Summary only |
| 7   | [Mather 2020, statistics by genre](https://pmc.ncbi.nlm.nih.gov/articles/PMC7157489/)                               | Summary only |
| 8   | [Talebi 2018, NIMA](https://arxiv.org/pdf/1709.05424)                                                               | Part read    |
| 9   | [Taylor 2026, audit of the LAION predictor](https://arxiv.org/pdf/2601.09896)                                       | Summary only |
| 10  | [Chen 2025, individual differences](https://arxiv.org/html/2502.20518v1)                                            | Summary only |
| 11  | [Wu 2023, DOVER](https://arxiv.org/pdf/2211.04894)                                                                  | Part read    |
| 12  | [Hübner 2016, measures of balance](https://www.frontiersin.org/articles/10.3389/fpsyg.2016.00335/full)              | Summary only |
| 13  | [Wang 2022, breaking photo rules](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0269152)        | Summary only |
| 14  | [Gao 2019, font readability and poetry](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0225757)  | Summary only |
| 15  | [Kadner 2021, AdaptiFont](https://arxiv.org/pdf/2104.10741)                                                         | Summary only |
| 16  | [Schloss 2011, colour combinations](https://pmc.ncbi.nlm.nih.gov/articles/PMC3037488/)                              | Summary only |
| 17  | [Forni 2025, colour pairings](https://arxiv.org/html/2508.15777v2)                                                  | Part read    |
| 18  | [Cutting 2018, temporal fractals in movies](https://pmc.ncbi.nlm.nih.gov/articles/PMC5849648/)                      | Summary only |
| 19  | [Bruckert 2021, gaze and film editing](https://arxiv.org/pdf/2102.13378)                                            | Part read    |
| 20  | [Zamparo 2015, Tai Chi](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0128357)                  | Part read    |
| 21  | [Hirose 2020, jerk in animated hands](https://pmc.ncbi.nlm.nih.gov/articles/PMC7500322/)                            | Summary only |
| 22  | [Vicary 2017, joint action](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0180101)              | Summary only |
| 23  | [Gold 2019, predictability in music](https://pmc.ncbi.nlm.nih.gov/articles/PMC6867811/)                             | Summary only |
| 24  | [Witek 2014, syncopation](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0094446)                | Summary only |
| 25  | [Senn 2024, null effect in groove](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0311877)       | Summary only |
| 26  | [Prétet 2021, music-video clips](https://arxiv.org/pdf/2108.00970)                                                  | Part read    |
| 27  | [Fink 2024, audiovisual congruence](https://pmc.ncbi.nlm.nih.gov/articles/PMC11384752/)                             | Summary only |
| 28  | [Wang 2026, BEAT](https://arxiv.org/html/2605.27067)                                                                | Part read    |
| 29  | [Wenger 2025, sameness across models](https://arxiv.org/html/2501.19361v1)                                          | Part read    |
| 30  | [Chen 2026, preference mode collapse](https://arxiv.org/html/2512.24146v2)                                          | Summary only |

Not found: a viewer study of moving type, of life in holds, or of moving gradients. Those gaps are where the owner's own choices matter most.
