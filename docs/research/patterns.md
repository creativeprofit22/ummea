# A library of patterns the agent can combine (PATTERN-R1)

Decision research (`/steroids`, then `/research2` decision mode), 2026-12-29, on commit 3aced5b. Built, tried and taken out again on 2026-12-31: see section 10. The first trial's videos (`.gg/runs/pattern-r1/`) are gone.

## 1. Decision (2026-12-29, experimental)

1. **A pattern is a way of moving or arranging, stored without its subject.** One short text record each, about 1,000 characters. Section 2 has the fields.
2. **Records live in `docs/craft/patterns/`, one file each.** Runnable timings stay in `motion-vocabulary.ts`. A record names the move it uses and never copies that move's numbers.
3. **The agent finds them in two steps:** first the method and a one-line index, then two to four records in full. The agent chooses; code does not rank or pick.
4. **Combining is a six-step method, as advice.** No gate, score or "reason" field.
5. **Did it help? Mixed.** In our small trial both judges (one blind, one half blind) ranked every idea made with patterns above every idea made without. Finish was worse on one brief and better on the other. By the rule set beforehand that is **not** a clear win.
6. **Worth building small, with one fix first:** all four "with" videos leaned on the same record, and two came out as near twins.

## 2. What one record holds

| Field          | What goes in it                                                              |
| -------------- | ---------------------------------------------------------------------------- |
| Name           | Two or three plain words for the move, never the subject                     |
| For the viewer | What it makes someone feel or understand, in one line                        |
| How            | Three to five plain steps                                                    |
| Numbers        | Starting values and ranges, each marked **measured**, **by eye** or **ours** |
| Build with     | Existing moves, tools or fields                                              |
| Pairs, clashes | Names of other records                                                       |
| Opposite       | One other record, so the library always offers a choice                      |
| Use, avoid     | One line each                                                                |
| Seen in        | Clip number and seconds only                                                 |
| Sound          | Its sound side if it has one, and whether anyone listened                    |
| Status         | `experimental` or `settled`, with a date                                     |

- **Measured** means counted on single frames or read by code. **By eye** means judged from pictures. **Ours** is a starting point with no source: expect to change it.
- No brand, colour or font. Those belong to the look.
- If it will not fit in about 1,000 characters, it is two patterns or a craft doc.

## 3. Where patterns live, and how the agent finds them

| Place                            | Holds                                     | Example                                                        |
| -------------------------------- | ----------------------------------------- | -------------------------------------------------------------- |
| `motion-vocabulary.ts`           | How one move runs: seven moves with times | `settle`, `wipe`                                               |
| **`docs/craft/patterns/`** (new) | An idea made of several moves, and why    | `resist-release` uses keys, `morphTo` and easings              |
| Other craft docs                 | General advice by topic                   | `pacing-and-rhythm`: when to hold a shot                       |
| `docs/craft/styles/`             | Exact recipes for one look                | `relay`'s "Tape" is `resist-release` with one look's positions |

- **No competition:** if a record's step is already a named move, it says the name. If several records need the same missing move, such as a planned exit, that is the sign to add it to `MOTION_PATTERNS`.
- **Craft docs point to records** where they fit. `shot-design`'s "Our own version of a reference element" stays the guide for one source; the method in section 5 is for several.

**Finding them:** `read_craft_doc` gets one new name, `patterns`, and one optional list, `pick`.

- `patterns` alone returns the method and the index.
- `patterns` with `pick: ["hand-on", "clean-swap"]` returns those records.
- Build the index from the records' own lines, so the two cannot drift apart. An unknown name gets the list of valid names back, so the names stay out of the tool description.

**Cost,** from the trial library's real sizes (method 1,207 characters, index about 68 a line, record about 960). Tokens are estimated at four characters each.

| Records | Method and index               | Plus three records | If everything were loaded |
| ------- | ------------------------------ | ------------------ | ------------------------- |
| 8 (now) | 1,804 characters, ~450 tokens  | ~1,200 tokens      | ~2,400 tokens             |
| 30      | ~3,300 characters, ~800 tokens | ~1,500 tokens      | ~8,000 tokens             |
| 100     | ~8,000 characters, ~2,000      | ~2,700 tokens      | ~25,000 tokens            |

- For scale, `motion-and-graphics.md` alone is 21,082 characters.
- **Room today:** the agent's prompt uses 5,917 of 6,000 characters and the tool list 47,624 of 48,500. A pointer and one list fit; a line per record would not.
- **Past about 40 records** (ours), split the index by job (open, turn, build, end) before adding any search.

## 4. Example records

Eight records from seven unlike clips: 21 (glossy product film), 08 (flat data story), 12 (footage and type), 18 (one calm dot, movement only), 15 and 09 (warped type), 20 (crowded desktop, kept by the owner for its sound). All were checked on frames. They match what the trial agent read.

**Index**

- hand-on: shows one thing becoming another | clean-swap
- resist-release: makes effort and success felt | leave-a-trace
- one-carrier: gives one thing to follow through every change | trade-space
- full-then-empty: relief; one thing suddenly matters | one-carrier
- clean-swap: one claim, many proofs; nothing explained | hand-on
- trade-space: energy; every part reacts to the others | clean-swap
- close-then-whole: curiosity, then understanding | full-then-empty
- leave-a-trace: time passing; what was done stays visible | resist-release

### hand-on

- **For the viewer:** the new thing is made of the old one, so the change has a reason.
- **How:** 1. The old thing starts to come apart at one side. 2. Its pieces travel together as one body. 3. The ground changes while they fill the frame. 4. They build the new thing from one side; the last pieces arrive after it can be read.
- **Numbers:** apart 0.5 s, in flight 0.7 s (0.4–1.2 ours), forming 0.7 s, last pieces 0.3 s later (measured, ±0.1 s).
- **Build with:** `particles` shape `form`, `morphTo`, or the real parts as items on a `path`.
- **Pairs with:** one-carrier, full-then-empty. **Clashes with:** clean-swap in the same moment.
- **Opposite:** clean-swap.
- **Use when** two things are truly linked: before and after, cause and result. **Avoid when** they are only next in a list, or it would happen twice.
- **Seen in:** 21, 13.7–15.6 s. **Sound:** none noted.
- **Status:** experimental, 2026-12-29.

### resist-release

- **For the viewer:** effort, then the reward of getting through.
- **How:** 1. Something moves in and meets a thing that gives but does not let go. 2. It slips back a little. 3. It pushes on in short kicks, each gaining less. 4. It holds, strained. 5. The barrier goes at once; it shoots past, then settles back.
- **Numbers:** struggle 1.75 s (1–2.5 ours), slip back 6% of frame width over 0.4 s, two kicks of 6–10%, strained hold 0.6 s, release 0.08 s, settle 0.4 s (measured).
- **Build with:** position keys; `morphTo` for the part that bends; `easeOut` on kicks, no easing into the release.
- **Pairs with:** full-then-empty, one-carrier. **Clashes with:** trade-space (nothing is still enough to push against).
- **Opposite:** leave-a-trace.
- **Use when** something was hard, earned, stuck or late. **Avoid when** the promise is "effortless".
- **Seen in:** 08, 31.2–33.9 s. **Sound:** a rise that stops just before the release (ours, not listened to).
- **Status:** experimental, 2026-12-29.

### one-carrier

- **For the viewer:** calm and trust; there is always one thing to follow.
- **How:** 1. Choose one plain object. 2. It never leaves; everything else comes to it. 3. At each change it takes a new job: a traveller, a centre, a marker, a light. 4. At the end it is what remains.
- **Numbers:** on screen for the first 31 s of 52 (by eye); a new job every 4–8 s (by eye), 1.5–3 s in short pieces (ours); a rest of 0.5–1.3 s between jobs (measured).
- **Build with:** one item with position and scale keys for the whole piece; others `follow` it.
- **Pairs with:** leave-a-trace, hand-on, resist-release. **Clashes with:** trade-space.
- **Opposite:** trade-space (no single thing leads).
- **Use when** the piece is one life, one journey or one number through many scenes. **Avoid when** the scenes are meant to feel unrelated.
- **Seen in:** 18, 1–31 s (movement only); 08, whole clip. **Sound:** none noted.
- **Status:** experimental, 2026-12-29.

### full-then-empty

- **For the viewer:** relief. After too much, one thing matters.
- **How:** 1. Add things faster than they can be read. 2. Let them crowd the one thing that will stay. 3. One small, exact action. 4. Everything else goes at once, towards or away from it. 5. Leave the space bare before anything new comes.
- **Numbers:** build 4.3 s (1.5–5 ours), clear 0.35 s, bare 0.15 s in a quick piece (measured); 0.8–1.5 s in a quiet one (ours).
- **Build with:** many short items or `repeat`, all ending on or just after the action's frame.
- **Pairs with:** resist-release, close-then-whole. **Clashes with:** none noted. **Deliberate contrast with:** leave-a-trace (fill, clear, let the marks remain).
- **Opposite:** one-carrier (never crowded).
- **Use when** the subject removes a burden, or a loss should be felt. **Avoid when** the crowd itself must be read.
- **Seen in:** 20, 2.9–7.6 s (chosen for its sound); 21, 20.6–21.6 s. **Sound:** one click on the action, then a drop (not listened to).
- **Status:** experimental, 2026-12-29.

### clean-swap

- **For the viewer:** one claim, many proofs. The eye rests on the part that stays.
- **How:** 1. Put one thing large and fixed. 2. Change everything behind it with hard cuts. 3. Every second cut, change one part of the fixed thing, on the cut, in the same place. 4. Break the pattern once, at the end, by letting one shot run long.
- **Numbers:** a cut every 0.9–1.0 s, the fixed part changes every 2 s, the last shot 2.2 s (measured).
- **Build with:** one text or shape item above; items below cut edge to edge; no entrances.
- **Pairs with:** full-then-empty, close-then-whole. **Clashes with:** hand-on.
- **Opposite:** hand-on.
- **Use when** very different things share one truth. **Avoid when** the viewer must see how one became the next, or with fewer than four things to show.
- **Seen in:** 12, 2.7–10.6 s. **Sound:** cuts fall about 0.1 s before the beat (measured, not listened to).
- **Status:** experimental, 2026-12-29.

### trade-space

- **For the viewer:** energy and humour; the parts seem alive and aware of each other.
- **How:** 1. Fill a fixed area edge to edge with a few big parts. 2. One grows; the others shrink by the same amount, so there are no gaps. 3. Snap to the pose, then hold or ease almost to rest. 4. Another part takes its turn.
- **Numbers:** snap 0.15–0.2 s, hold 0.6–0.9 s; or restless: a new pose every 0.3–0.4 s with no hold (both measured).
- **Build with:** one item per part, `scaleXPermille`/`scaleYPermille` and position keys on the same frames, `easeOut`; or `morphTo` with matching points.
- **Pairs with:** clean-swap (poses change on cuts), full-then-empty. **Clashes with:** one-carrier, resist-release.
- **Opposite:** clean-swap (one part never moves).
- **Use when** parts compete, share or squabble, or a name must be memorable. **Avoid when** words must be read once and fast, or the tone is tender.
- **Seen in:** 15, 9.6–12.4 s; 09, 39.4–42.4 s. **Sound:** a small hit per snap (ours, not listened to).
- **Status:** experimental, 2026-12-29.

### close-then-whole

- **For the viewer:** "what is this?", then "oh, that's what it is".
- **How:** 1. Start so near that only part shows, at an angle. 2. Move slowly; parts arrive just before the eye reaches them. 3. Pull back once, quickly, and settle flat on the whole. 4. Keep a little movement.
- **Numbers:** slow part 2.4 s, pull-back 0.65 s (measured; 1–2.5 and 0.5–1 ours), far side slightly soft.
- **Build with:** `camera` with `zPermille` keys, or one parent that the rest `follow`; `rotationXMilliDegrees`/`rotationYMilliDegrees` to 0.
- **Pairs with:** full-then-empty, clean-swap. **Clashes with:** a second pull-back.
- **Opposite:** full-then-empty (starts with everything).
- **Use when** the whole changes the meaning of the part. **Avoid when** the part alone is dull, or the viewer must know the subject at once.
- **Seen in:** 21, 16.9–20.0 s. **Sound:** none noted.
- **Status:** experimental, 2026-12-29.

### leave-a-trace

- **For the viewer:** time has passed, and it is still here.
- **How:** 1. Something moves steadily. 2. What it did stays: a line, a mark, a row. 3. The view goes with it, so the past slides away but does not vanish. 4. At the end, stop the mover and let the trace be the picture.
- **Numbers:** 9 s in the clip, 3–5 s in a short piece (ours); the mover stays mostly in the leading half of the frame, on a hairline (by eye).
- **Build with:** `path` plus `drawPermille` on the same keys; `repeat` with `delayFrames` for marks; long soft moves.
- **Pairs with:** one-carrier, close-then-whole. **Clashes with:** none noted. **Deliberate contrast with:** full-then-empty (fill, clear, let the marks remain).
- **Opposite:** resist-release (all effort, nothing left behind).
- **Use when** habit, memory, distance or work adds up. **Avoid when** only the result matters.
- **Seen in:** 18, 13–23 s (movement only). **Sound:** one long, even tone (ours, not listened to).
- **Status:** experimental, 2026-12-29.

### One record, two subjects

`resist-release`, worked through on paper. Not built.

|              | A jam maker's first jar                                  | A town saves its night bus                                  |
| ------------ | -------------------------------------------------------- | ----------------------------------------------------------- |
| Job          | A small, funny effort anyone knows                       | Many people, a refusal, then a win                          |
| What pushes  | A hand turning a lid                                     | A growing stack of signatures under a closed shutter        |
| What resists | The lid                                                  | The shutter                                                 |
| Slip back    | The lid turns back a little; the hand re-grips           | "Request declined": the stack sinks by a tenth              |
| Kicks        | Two short twists, each smaller                           | Two bursts of names, each lifting the shutter less          |
| Hold         | 0.5 s, the jar trembling                                 | 1.0 s, light showing under the shutter                      |
| Release      | 2 frames: the lid flies off                              | 4 frames: the shutter rolls up and the bus lights come on   |
| Settle       | The lid lands and spins down: its top is the label       | The bus pulls out slowly; the names stay as its lit windows |
| Joined with  | `close-then-whole`: we only learn it is a jar at the pop | `leave-a-trace`: the signatures remain                      |
| Total        | About 2 s, quick and comic                               | About 5 s, slower and warmer                                |

Same skeleton, yet the subject, scale, timing, partner and feeling all change. That is the test of a good record.

## 5. The combining method

As the trial agent read it:

A pattern is a borrowed way of moving or arranging, never a borrowed subject. Advice, not rules: use none if the brief is better without.

1. **Say the job.** In one line each: what must the viewer feel or understand at the start, at the turn, at the end?
2. **Borrow two or three** from unlike sources (the clip numbers differ). Take one for the main idea and one for the turn or the ending. Not one per shot.
3. **Try the opposite.** For the main one, imagine its opposite in the same moment. Keep whichever suits the job, or put one against the other: the contrast is often the idea.
4. **Join them through the subject.** Find one object, habit or fact from the brief that can do both. If they only play one after the other, they are not joined yet.
5. **Set the numbers for this piece.** Ranges are starting points. Change at least the subject, the scale or the timing.
6. **Look at the draft and ask twice:**
   - Copy? Could someone name the source clip? Change the subject or the arrangement.
   - Generic? Would it suit another brief with only the words changed? Go back to step 4.

Build the idea in full first, then finish: things readable, nothing cut off, the ending held.

**Changes after the trial, not yet tested:**

- **Step 2, add:** look at what the project's last videos used for their main idea, and start from a different record. If one record keeps winning, try the brief with its opposite first.
- **Step 6, add a third question:** is the thing the video is about clearly visible in the last frame? One trial video ended with an arrow pointing at an empty pocket.
- **Closing line, sharpen:** when a pattern crowds the frame, keep the words that matter clear of other shapes.

## 6. The trial

**Setup.** Two unlike briefs, each a silent 7 s original:

- **Stool:** a lively launch for a pocket-sized folding stool.
- **Room:** a quiet piece about two sisters, on the night one moves out of the room they shared for eleven years.

Each was built twice with ummea's own agent as it is, and twice with a trial-only `read_patterns` tool plus two sentences in the brief pointing to it. Model `claude-opus-5-5` (the app's default is Sonnet), 20 turns, the app's self-check, no hand edits, no reruns. Rules, briefs and records were sealed before the first build.

**Judging.** Clips got random letters. A helper that knew only the briefs ranked them. I ranked them too, before opening the key. My ranking is only half blind: I wrote the records and could guess three clips.

| Rank, best first | Helper, idea     | Mine, idea       | Helper, finish   | Mine, finish     |
| ---------------- | ---------------- | ---------------- | ---------------- | ---------------- |
| Stool            | with, with, –, – | with, with, –, – | –, with, –, with | –, –, with, with |
| Room             | with, with, –, – | with, with, –, – | with, –, with, – | with, –, with, – |

"–" is a video made without patterns.

**Result by the sealed rule: mixed.** "Helped" needed better ideas on both briefs and finish not behind on either. Ideas passed. Finish on the stool failed, for both judges.

**What was better**

- **Stool:** the "without" videos showed standing, then sitting, then a logo card. The "with" videos told one small story around the pocket: the stool comes out of it, and goes back in to prove the claim. In one, the rest of the queue stares in envy.
- **Room:** both "with" videos fill the wall with eleven years of pictures, then clear one half and leave pale patches. That joins `full-then-empty` and `leave-a-trace` through a true detail of the subject. The records list those two as a clash; the agent put one against the other, as step 3 suggests, and it worked.

**What was worse**

- **Finish on the stool:** in the first video the piled-up words run over people's heads and cannot be read, and the last arrow points at a pocket that shows nothing. In the second, the seated man looks as if he is standing on the stool.
- **Sameness:** all four opened `full-then-empty` and used it. The two room videos are near twins: same view, same wall, same patches, almost the same words. The brief also pulls that way, since all four room videos empty one side.
- **Same text entrance:** all eight videos bring text in the same way, piece by piece from left to right. Patterns did not change that.

**Copies:** I saw no shared subject or arrangement between the four "with" videos and the source clips. That is my own reading; the helper was not asked.

**What was opened:** the index each time, then three or four records. The reported main pairs were `full-then-empty` with `hand-on`, with `one-carrier`, and twice with `leave-a-trace`. The first pair share clip 21, so that video did not really borrow from unlike sources. `resist-release` was opened twice and not used. `clean-swap` and `trade-space` were never opened.

**Cost, list price**

|                         | Without | With    |
| ----------------------- | ------- | ------- |
| Four videos with checks | $7.58   | $8.63   |
| Average each            | $1.90   | $2.16   |
| Output tokens, all four | 148,837 | 192,329 |

About 14% dearer. $16.21 in all, no paid images. The "with" agents also wrote about 29% more output, so reading the records is not the only extra cost.

**Exports:** all eight are 1920x1080 with 210 frames. The room videos report 6.97 s instead of 7, the known grain fault from TASTE-10.

**Limits**

- Eight videos, two briefs, one model. If the order were pure luck, both "with" ideas would come first on both briefs about one time in 36 for one judge. Two judges looking at the same videos are not two tests.
- **We cannot say the records did it.** The "with" agent also got more text and an instruction to design first, and in all four runs it opened `art-direction`, which no "without" run did.
- Judged from frames, not live playback. Nobody listened; the videos are silent.
- The owner has seen the videos but has not picked between with and without. The videos are gone.

**The owner's view (2026-12-29):** the videos look "a bit rough". Some patterns show what we could do, but this is not production grade; it is fine as research or foundations. This is about the videos as a whole, so it settles no record.

## 7. Adding, settling and retiring

The rules follow [aesthetics.md](aesthetics.md), "Keeping provisional guidance".

**Where a new record comes from**

- **A video the owner picks.** Read it with the questions in [analysis.md](analysis.md), describe the move without its subject, measure on frames.
- **Something the agent invents.** When a video holds an idea that is in no record and the owner likes it, write it up the same way. "Seen in" then names our own project and time. The pale patches from the room videos are the first candidate, if the owner likes them: "what is gone leaves its outline".
- **Two records that keep working together** may become one, only if the pair does something neither does alone.

**Before adding,** ask: is it already there under another name? If so, add the clip to "Seen in". Can you state its opposite? Can you imagine it with two unlike subjects? If not, it is still a description of one shot.

**Status**

| Step         | When                                                                                                                                |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------- |
| Experimental | Every new record, with a date. The mechanics may be measured; what it does for a viewer is always taste until shown otherwise       |
| Settled      | Three choices by the owner that agree, in at least two projects                                                                     |
| Retired      | The owner says so, two later choices go against it, or six months pass with no use or support (ours). Delete the file; Git keeps it |

- **All eight records here are experimental.** Nobody but us has said what they do for a viewer.
- **At most ten experimental records at once,** the same limit as provisional notes. A new one replaces the weakest.
- **An unused record is not proof of a bad one:** check first whether its index line is unclear.
- The agent drafts, dates and retires. The owner only says what they like. Records ship with the app, so a change to one changes how the agent behaves.

## 8. How others do it

All seen in the local index, code only (P6 as a search excerpt): it holds no Markdown, so written guides in these projects were not seen. Licences: unverified. Ideas only, no code taken. GitHub is blocked here, so the links were built from the indexed commit and not opened.

| Job                       | Approach A                                                                                            | Approach B                                                                            | A wins when                       | B wins when                                                             |
| ------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------- | ----------------------------------------------------------------------- |
| Who picks                 | Code counts shared words between brief and template, and hands over the top few: motion-anything [P1] | The agent reads short lines, then opens one piece: cinetic [P2], Editkin [P3]         | The model is weak or has no tools | The fit is about feeling, which the brief's words do not name. **Ours** |
| Always there or on demand | One vocabulary in every prompt, with a moving title "of EVERY scene": motion-anything [P4]            | About 190 pieces kept outside the prompt, each with "use" and "caution": cinetic [P5] | One house style is wanted         | Any style must be possible. **Ours**                                    |
| Making the agent think    | A decision and a written reason for each of ten kinds of movement: Editkin [P6]                       | Cautions as plain text: cinetic [P5]                                                  | Work must be audited              | The agent should be free. **Ours**, by AGENTS.md                        |

- **Closest to our needs:** cinetic's entry has name, purpose, subject, mood, length, what it looks like, when to use it and a caution. It lacks what it does for the viewer, an opposite, clashes and sources. Its pieces are finished components, so using one gives its look too.
- **Learning over time:** huashu-motion marks each finding `preference`, `observed`, `verified` or `superseded`, and wants evidence for each [P7]. That agrees with our experimental and settled steps.
- **Not found:** any project whose code helps an agent join two patterns or check that the result is new. One search in unrelated fields for ways to pick varied items gave nothing useful.

**Pattern library (`draft`):** for "Measure against a reference", under "Worked in": with and without the change, same brief, judged under random letters, with the pass rule written first. It stopped us calling a mixed result a win. Save with /unbox2 learn.

**Sources**

- **P1** [motion-anything, template matching, lines 634–648](https://github.com/nexu-io/motion-anything/blob/767de73c/cli/bin/motion.js#L634-L648)
- **P2** [cinetic, library search and one piece in full, lines 1147–1236](https://github.com/Leonxlnx/cinetic/blob/07e41b240ad41e3831732b2257e491882b6c4ef3/skills/cinetic/kit/scripts/frames.mjs#L1147-L1236)
- **P3** [Editkin, preset index and single preset, lines 95–133](https://github.com/Hao0321/Editkin/blob/51b1e317/src/mcp/server.ts#L95-L133)
- **P4** [motion-anything, motion vocabulary, lines 610–619](https://github.com/nexu-io/motion-anything/blob/767de73c/cli/bin/motion.js#L610-L619)
- **P5** [cinetic, entry fields, lines 47–68](https://github.com/Leonxlnx/cinetic/blob/07e41b240ad41e3831732b2257e491882b6c4ef3/skills/cinetic/kit/src/kit/library/catalog/types.ts#L47-L68); the count comes from its file list
- **P6** [Editkin, a plan's movement decisions, lines 548–556](https://github.com/Hao0321/Editkin/blob/51b1e317/scripts/mcp-smoke.ts#L548-L556)
- **P7** [huashu-motion, kinds of finding, lines 15–20 and 50–56](https://github.com/alchaincyf/huashu-motion/blob/eae3d7ff/cli/lib/learn.js#L15-L56)

## 9. Recommended build phases

Written on 2026-12-29. Phases 1 and 2 were done together as PATTERN-1 and gave no gain (section 10), so the rest have no library to build on.

1. **Ship the small library.** The eight records, the method with the changes in section 5, and `patterns` with `pick` in `read_craft_doc`. One short pointer in the prompt. _Done when_ both trial briefs have been built again with the real tool. _Drop if_ the owner sees no gain in the side-by-side videos.
2. **Break the sameness.** Two new briefs, two videos each, with the "start from a different record" advice. _Drop the advice if_ the pairs are still twins; then try leaving out the record used last.
3. **Use it for real in STYLE-3,** which already asks for patterns from two unlike sources and one new idea. Its videos give the first owner choices.
4. **First add-and-retire round** after STYLE-3: write up what the owner liked, retire what nobody used.
5. **Move shared moves into code.** A planned exit and a wind-up are needed by several records and by [pacing.md](pacing.md). Build them there, once.
6. **Records from thin areas:** filmed footage, talking heads and sound-led pieces. Needs clips the owner likes, and someone listening.

**Not recommended:** picking by code, similarity search, tags, a novelty score, or a library past 40 records before the first ten have earned their place.

**Finish is a separate problem.** In the first stool video, the self-check fixed two overlapping words but left others as intended crowding, and it missed the empty last frame. Written advice on finishing touches (CRAFT-3) was tried and dropped, so look at the patterns themselves first.

## 10. PATTERN-1: built, tried, taken out (2026-12-31)

**Result: no gain by the rule set beforehand.** The library was built, proven in the built app, and removed. Nothing from it ships. `.gg/runs/pattern-1/library.patch` holds all of it, tests included.

**The agent does not open patterns by itself.** Two cheap probes on a throwaway brief, each stopped at its first edit:

| Delivery                                                   | What the agent opened          |
| ---------------------------------------------------------- | ------------------------------ |
| A prompt line asking for `patterns`                        | Only `motion-and-graphics`     |
| Method and index returned along with `motion-and-graphics` | The same; it opened no records |

The owner then chose to have `motion-and-graphics` return the method and all eight records. So this trial tests "patterns in view", not the agent choosing from an index.

**Setup.** Two new silent 8 s briefs: "Tandem", a lively language evening, and a quiet night when a river stops rising. Three videos each through the app's own build and self-check: one without patterns (original prompt and tools, checked by fingerprint), one with, and a second with, made in a project already holding the first. Model `claude-sonnet-5-5`, no paid images, no hand edits, no crashes or reruns.

**The owner's order,** labels random, key closed until the picks were in:

| Brief     | Best          | Middle        | Last          | Said to be alike                     |
| --------- | ------------- | ------------- | ------------- | ------------------------------------ |
| Tandem    | Without       | Patterns, 2nd | Patterns, 1st | Without and 1st, "only in concept"   |
| The river | Patterns, 2nd | Patterns, 1st | Without       | The two pattern videos, "in concept" |

- **The rule:** a gain needed "without" last on at least one brief and first on neither. It came first on Tandem, which the owner called "much better" than the first pattern video.
- **Not a clear loss either.** Patterns took the top two places on the river. Together with section 6, the fair reading is "helps sometimes, not reliably".
- **The "different record" line** would have gone anyway: the two river pattern videos share a concept, a hand's width marked under a lit doorstep. The brief's own words, "one hand below the doorstep", pull that way.

**What was opened:** `motion-and-graphics` once in all six, 26,531 characters without patterns and 36,479 with. No agent named a pattern in its written replies, so we cannot say which, if any, it used.

**Cost, list price:** six videos $3.91, average $0.67 without and $0.64 with; two probes $0.68; built-app test $0.02. The six took 23 minutes.

**Sizes with the library in:** prompt 6,000 of 6,000 characters (5,999 without), tool list 49,525 of 60,000 (49,398 without).

**Built app:** in a copy of the build with the same main program, the agent opened the index and two records and quoted them word for word, with the project unchanged. The window has no way to start a run yet, so the copy's window got one test button.

**Limits**

- Two briefs, one model, one owner. Luck alone passes the rule about one time in three.
- Prompt lines were trimmed to make room, so patterns are not the only difference.
- The second pattern video could see the first, so it differs by more than one line of advice.
- The first shuffle showed its order to the agent running the trial through file dates. It was reshuffled before the owner looked.

**Before trying again:** solve delivery first. Advice the agent must choose to open is not opened, and advice always in view did not reliably help.
