# Where effects come from (FX-R1)

Code keeps the crisp graphic looks. Organic looks come from filmed clips on black or generated
stills. AI video is excluded. Checked at 02d595c; licences read 2026-12-23.

## One default per effect

| Effect       | Default                      | Why                                                    | Licence and cost    |
| ------------ | ---------------------------- | ------------------------------------------------------ | ------------------- |
| Smoke        | Filmed clip on black, screen | Real volume; trial below. Code smoke is soft gradients | Pixabay, $0         |
| Fire         | Filmed clip on black, screen | Code fire reads as dots (LOOK-22 notes)                | Pixabay, $0         |
| Liquid       | Filmed clip on black, screen | Splash and swirl motion is too complex to draw         | Pixabay, $0         |
| Ice          | Generated still              | Far closer than code shards; static (trial below)      | kie.ai, $0.025      |
| Paint        | Generated still              | Real spray grain; prompt sets the colour (trial below) | kie.ai, $0.025      |
| Grain        | Code                         | Must move every frame and be repeatable                | none, $0            |
| 3D objects   | Generated still              | LOOK-23 rock matched, though it only turns flat        | kie.ai, about $0.05 |
| Camera moves | Code (keyframes, drift)      | Already built and exact                                | none, $0            |

- **Ice and paint were trialled** (FX-8, below). On black, screen is enough over dark shots; over
  bright shots use a cutout (or multiply for dark paint). ummea has no background removal yet.
- **Grain is built** (FX-7): the style setting `grain`, a seeded plate drawn in code and shifted
  every frame by FFmpeg (`packages/core/src/grain.ts`). Off by default.
- **Liquid was not in this trial.** LOOK-22 layered a Pixabay splash with screen.
- kie.ai cost: LOOK-23 paid $0.025 per draft and $0.043 to $0.049 per final. kie.ai's terms for
  output ownership were not read.

## Clip and texture libraries

| Library                                                 | Cost                        | Terms that matter for ummea                                                                                                    |
| ------------------------------------------------------- | --------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| [Pixabay](https://pixabay.com/service/license-summary/) | free, no credit needed      | No "standalone" redistribution (a recolour or crop still counts). [Terms](https://pixabay.com/service/terms/) ban bulk copying |
| [Pexels](https://www.pexels.com/license/)               | free, no credit needed      | No selling unaltered copies or re-posting to stock sites. No key saved; API terms not read                                     |
| [ambientCG](https://docs.ambientcg.com/license/)        | free (CC0)                  | May be redistributed. Surface textures, not effects                                                                            |
| [Poly Haven](https://polyhaven.com/license)             | free (CC0)                  | May be redistributed. Textures, HDRIs, models                                                                                  |
| [ActionVFX](https://www.actionvfx.com/licenses)         | paid, from about $29/month* | Fine in a finished video. **Not** in a software program, library or template without written permission. Not a default         |

\* Individual plan billed yearly, as reported by a third-party listing (us.fitgap.com); ActionVFX's own
price page was blocked, so confirm before buying.

- So ummea ships no clip library: it fetches clips one at a time into the user's project.
- ActionVFX (agreement of 2024-09-01, pasted by the owner) also forbids AI training and using its
  files to create new media with AI tools. Whether an AI editing agent counts is unclear. Its tiers
  are Individual (under $200k a year), Startup (under $3M) and Enterprise.

## Trial: filmed element on black

Script `.gg/runs/fx-r1/trial.ts` (git-ignored) used the app's stock fetch and `render()`, export
quality, 1280x720. Clips: Pixabay 135573 (smoke, sacral75) and 212968 (olenchic), over flat dark,
mid, bright yellow and white frames. Differences are out of 255.

**Works**

- Screen and add over dark and mid frames: no box, no grey veil. Where the clip is black, the frame
  changes by 1 to 2 on average for smoke and under 0.3 for the second clip (single edge pixels
  reach 54).
- Opacity 500 gives a clean half-strength element.

**Fails**

- **Transparency:** the clips have none. With normal blend the black box covers the whole frame.
- **Bright frames:** the element washes out and loses its colour. Add clips 11% (smoke) and 21% of
  the frame to white at full strength.
- **White frames:** screen and add make the element vanish completely.
- **Tinting:** grey smoke takes on the colour under it, and no item setting could recolour it. A
  multiply layer on top darkens the whole frame (65 average change). Rendering the tint over black
  first and then screening that file works on dark frames, but barely shows on bright ones.
  Since FX-6, video and image items have a `tint` that recolours only the item.
- **Colour is baked in:** clip 212968, listed as "fire" in LOOK-22, is a blue, purple and orange
  energy ring. View a clip before using it.

Not checked: a real flame clip, liquid, a moving element, draft quality, footage backgrounds.

Rule of thumb: screen by default; add only for sparks and glows on dark shots; over bright shots,
darken behind the element first or use another source.

## Trial: generated ice and spray paint (FX-8)

Three kie.ai drafts (1672x941, text prompts only) from the app's `generate_image`, layered in
rebuilt LOOK-23 shots through `render()` at export quality: LoL footage at 2.9 to 3.8 s (1920x1080)
and the WEBTOON "FREE NOW" shot (640x360). Viewed side by side against the reference frames, once
as a blend and once as a cutout. Scripts and frames are in `.gg/runs/fx-8/` (git-ignored).

Prompts, shortened:

- Ice: chunks and frozen splashes crowding all four edges, centre empty, pure black background.
- Spray, light: a round burst of vivid purple aerosol mist with speckles, pure black background.
- Spray, dark: the same in dark violet, pure flat white background.

| Effect               | Result     | Best layering                               | Still short of the reference                                 |
| -------------------- | ---------- | ------------------------------------------- | ------------------------------------------------------------ |
| Ice                  | **Partly** | Cutout; screen matches it over dark footage | Static, cube-like and heavy; the reference thins and changes |
| Spray behind "NOW"   | **Partly** | Dark still with multiply: art shows through | Darker and more speckled; the reference is soft and dusky    |
| Spray on a card face | **No**     | None tried reads well                       | A small copy of the burst looks like a blurred dot           |

- **Over bright frames:** screen washes the ice and the light spray towards white. The cutouts and
  multiply keep their colour.
- **Background removal:** not needed for these. A simple key was enough, done outside ummea with
  ImageMagick: flood fill from the black centre for ice; brightness (on black) or darkness (on
  white) as transparency over one flat colour for spray. This relies on a flat pure background, and
  the ice cutout is fully solid, not see-through. A subject on a busy background was not tried.
- **In the app:** ummea cannot make these cutouts itself. Blends work today; a cutout needs a key
  step first.
- The shot's colour grade also applies to the still (the purple turns more magenta).
- **Spent:** $0.15 of a $0.75 cap (`journal.budget()`: `limitMicroUsd: 750000, spentMicroUsd:
  150000`): $0.075 for the three stills and $0.075 to regenerate three comic panels. No finals.
- **Rebuild caveats:** the old renders were gone, so scripts were replayed from session logs. Stock
  clips were refetched; only the panels the "NOW" shot shows were regenerated (others are flat
  placeholders), so those two shots are not pixel copies of LOOK-23.
- **Not checked:** 2K finals, moving or fading the still (keyframes), lower opacity, more than one
  generation per prompt, draft quality.

## Blender

Use it only when a generated still cannot do the job:

1. A solid, textured object must visibly turn through real angles (LoL rock, a spinning product).
2. Glass or metal whose highlights must change as it turns (a chrome 3D logo).

Flat shapes, cubes and lattices stay in code (`project-3d.ts`).

- **`render_blender_still` and `render_blender_clip`** (deferred row in `agent.md`) fit: ummea would
  run Blender as a separate program with its own fixed script and a transparent background. The app
  already layers video with transparency. Blender 5.2.2 is installed at `E:/tools`.
- **`run_blender_script`** runs any Python outside the sandbox, so it needs the "ask" permission tier.
- **`E:/Projects/blender-mcp-reloaded`** does not fit inside ummea. It is GPL-3.0-or-later, runs
  model-written Python without a sandbox (its `SECURITY.md`) and has no final animation render tool.
  It is useful while developing, to author scenes.
- Licence (blender.org licence page, pasted by the owner): what you render is yours, including for
  commercial use. Blender is GPL (binaries: version 3 or later). Published scripts that use its
  Python API (`bpy`) must be GPL-compatible, so ummea's render script could not stay proprietary
  like the rest of ummea. Keeping it a separate file run by Blender should limit this to that file
  (our reading, not stated on the page).

## Proposed follow-up phases (not built)

1. Blender still and clip rendering, when a video first needs a turning object.

## SWARM-R1: finer particles that follow a path (2026-12-29)

**Decision: place each grain on a drawn curve from its seed, index and time alone, and draw it as one soft streak
in one pass on the graphics card.** One nearness value per grain sets its size, softness, speed and streak. About 2,000
grains are enough: count was never the problem.

`/steroids`, then `/research2` in decision mode. Trial code and frames: git-ignored `.gg/runs/swarm-r1/`. No engine
code changed. Frames (`f`) count from 0 at 13.7 s of clip 21, so 14.0 to 16 s is f9 to f68. PC: GTX 1080.

### Why today's look less refined and less fluid

"Ours" is the revised TASTE-10 `logo` export. Sizes are of lone grains only, as dense parts overlap: 5%, middle and
95% values in pixels at 1920x1080, by a script that joins pixels differing from the ground.

|                        | Clip                                                   | Ours                                         | Cause in our code or project                                                            |
| ---------------------- | ------------------------------------------------------ | -------------------------------------------- | --------------------------------------------------------------------------------------- |
| Movement               | One loop in depth round the frame                      | Separate patches, each going its own way     | A stream only goes straight, plus gravity and drift; a form gives each dot its own loop |
| Width                  | f34: 4.1 / 10.4 / 28.5                                 | f33: 7.2 / 8.4 / 11.8                        | Stream size depends on age, form size on the loop; neither on nearness                  |
| Edge, share of width   | f12: 0.23; 0.22 to 0.30 in all 8 frames measured       | f12: 0.10; 0.17 to 0.28 later, where blurred | Dots are filled with a hard edge. Only `smoke` is soft, and it is a round puff          |
| Shape                  | Round-ended. Length 1.2 to 2.5 widths, middle grain    | f12: 1.1, round dots; up to 2.1 later        | Streaks come only from averaging moments; the first stream had `motionBlur` off         |
| Count                  | 83 to 169 separate areas; dense parts not countable    | 207 to 275 separate areas                    | Not fewer: they are spread out instead of overlapping                                   |
| Frame covered          | f30: 41.8%                                             | f29: 28.4%                                   | Same                                                                                    |
| After the word is made | Name done near f55, small grains cling until about 2 s | Name done near f45, all grains gone by 1.5 s | One value ends every flight, and the real layer fades in over the last 8% (`FORM_SWAP`) |

### The approach

- **Path:** a smooth curve through points of x, y and nearness (`smoothCurve` already takes a third number). Each
  grain keeps a seeded place in a tube round it: most near the middle, a few far out, so there is no hard wall. Slow
  waves bend neighbours alike.
- **Nearness:** size grows from far to near by multiplying, softness grows with it, and the nearest part is crossed 14
  times faster than the farthest. The farthest grain also shows only part of the shutter's travel: 35% in the word, 50%
  in the leaves and sparks. The share grows evenly to all of it at nearness 600, and stays there up to 1000.
  That is a choice for looks, not true blur: it keeps far grains round. All come from one number, so they agree.
- **Streak:** a line through the pixel, along the grain's travel, crosses the grain in one stretch. The part of the
  shutter spent there is the strength. So a fast grain is longer and fainter, with no row of beads. It works for any
  bulging shape: discs and leaves were tried. A grain that turns has the shutter split into 6 to 24 parts, each with
  its own turn, added up inside the same pass.
- **Forming:** grains leave in the old word's order, join the curve at different places, and land in the new word's
  order. So the whole loop is full at once. Each leaves the curve where that passes closest to its own place, so the
  last stretch is short and calm. The curve must therefore run past the whole word.
- **Thinning out:** landing ends before `formPermille` reaches 1000. About 18% of grains are spare: each settles close
  beside a place that has just been filled, more of them late, then drifts and shrinks away in its own time.
  - **Hand-over, with a `path`:** landing ends at 1000 - `lingerPermille`, and only then do the landed grains start to
    swap with the real `to` layer, not at the fixed 920 (`FORM_SWAP`). The swap takes 80, or all of `lingerPermille`
    if that is less, so it is over by 1000. The trial landed by 820 and switched at once.
  - Spare grains stay out of that swap: `drawForm` mixes all dots with the real layer by one share today, which would
    fade them together. They are drawn over the real layer, each fades on its own, and all are gone by 1000.
  - **`lingerPermille` 0, or left out:** no spare grains. Landing ends at 920 and today's swap fills the last 80.
  - **Without a `path`:** `formStage` stays exactly as it is.
- **Order:** far first, then by index. A layer is drawn in one go, at one place in the stack. For grains that pass behind
  and in front of an item, use two copies of the layer, alike in everything (seed, path, timing) but `show`: `"far"`
  under the item, `"near"` over it. No new layer order is needed. The trial split its leaves this way by hand.
  - Every grain is placed first and only then left out, so the copies agree and each grain is in exactly one of them.
  - A grain crossing nearness 450 moves from one copy to the other in one frame. Over the item that is a visible jump, so
    the path should cross 450 clear of it. Grains sit at different depths in the tube, so they cross along a stretch of
    the path, not at one point: keep that whole stretch clear.
  - **In a form,** nearness falls to 0 at both ends of the flight. So the real `from` and `to` layers, their swaps, and
    resting and spare grains belong to the `"far"` copy alone; `"near"` draws only grains in flight. Otherwise the word
    would be drawn twice.

### Rivals

| Job      | Chosen                                 | Rival                              | Result                                                                                                                                   |
| -------- | -------------------------------------- | ---------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| Streak   | One soft streak a frame                | Soft dots averaged over 24 moments | Look the same enlarged (f16, f26, f40), except that thin fast grains keep faint beads when averaged. Never do both: that blurs twice     |
| Movement | Curve and tube, straight from the time | Swirling flow stepped from birth   | No visible gain over f9 to f66. Placing 3,000 grains took 74.82 ms a frame against 4.41 (one script run each), and grows with the length |

Both rivals ran on the first version of the word test, before the fixes below. They were not run again.

### Trial

Three subjects, every frame looked at, then enlarged crops:

- **Grains into a word** (dark, then light): sweeps round the frame, writes the name left to right and lingers about
  half a second, as in the clip. With 1,200 grains f30 is 42.5% covered (the clip: 41.8%) but the letters form from
  coarse blobs. 2,000 (48.0%) gives cleaner letters. 3,000 begins to blur together and 6,000 is mush.
  These counts are from the first version; the final one covers 44.4% at 2,000.
- **Leaves round a panel** (light, closed curve): the far half passes behind it, and the ring thins out after births stop.
- **Sparks along a line** (dark, one tight bend): the tube did not fold; streaks turn with the bend.

Three gaps in the first version, and what closed them:

| Gap                            | Fix                                                                                     | Before                               | After                                     | Clip |
| ------------------------------ | --------------------------------------------------------------------------------------- | ------------------------------------ | ----------------------------------------- | ---- |
| Far grains long and thin       | Slower far away, joining at different places, leaving at the closest point, less streak | Length 2.01 widths, middle grain     | 1.63                                      | 1.61 |
| Last grains in a tall column   | Spare grains settle beside letters instead of drifting off the curve's end              | Column taller than the word          | Close to the last letters until about f64 | Same |
| Leaves blur without their turn | The shutter in parts, each with its own turn                                            | Up to 142/255 from the exact picture | At most 8/255                             | None |

Far grains: lone ones above the lower part of the frame, f26 to f40, 158 in the clip and 219 in ours. The exact leaf
picture is 96 moments averaged, for turns up to 0.8 radians. Making the waviness weaker did not help, and letting
grains join as far as 60% along emptied the near part of the loop.

Differences that remain: ours reaches the right side sooner (f12), and its loop is more even than the clip's patches.

### Times

1920x1080, 45 frames with grains in flight, finished pixels back in memory. "Today" is the app's own form with its
24 moments; it also draws the letters as they land, which the new time leaves out. `/bench`, card:

> **new-card is 79–90% lower on drawMs than today-card (sure).**

| Grains | New, card | Today, card |
| ------ | --------- | ----------- |
| 3,000  | 10 ms     | 81 ms       |
| 2,000  | 8.8 ms    | 65 ms       |

Over both counts, placing took 3.9 ms and drawing 5.6 ms. `PARTICLE_LIVE_MAX` can stay at 3,000.

**Processor:** one script run at 3,000 only, not `/bench`: 737.16 ms new, 979.15 ms today. It used the first version. The
owner dropped processor times, so 2,000 was not timed. It stays a fallback for PCs with no usable card.

### Fields

| Field                       | Stream                                                                             | Form                                 | Needed by      |
| --------------------------- | ---------------------------------------------------------------------------------- | ------------------------------------ | -------------- |
| `path`: points, `closed`    | New. Replaces speed, direction, gravity and drift                                  | New. Replaces `swirlPermille`        | All three      |
| `spreadPermille`            | New: the tube's half width                                                         | New                                  | All three      |
| `sizePermille`              | Exists; with a path it means [far, near]                                           | New, same meaning                    | All three      |
| `softnessPermille`          | New                                                                                | New                                  | All three      |
| `lingerPermille`            | None                                                                               | New: the share kept for thinning out | Word           |
| `show`: `"far"` or `"near"` | New: only grains below nearness 450, or only those at 450 and above. Left out: all | New, same meaning                    | Leaves         |
| `shape`                     | Exists; gains `"leaf"`, which turns and tumbles by seed                            | Stays `"form"`: round grains         | Leaves         |
| `emitMs`                    | New: births stop, the rest live out their lives                                    | None                                 | Leaves, sparks |

- Left out: a depth setting (it is in the path's points) and a waviness setting. These, the speed ratio, far streak share and
  joining range are built-in values (next table), until a second project needs to change one.
- **Saved projects:** every field is optional. Without `path`, `softnessPermille` or shape `leaf` today's code
  runs, so old projects parse and keep their pixels. `source`, `speedPermille`, `directionDeg` and `spreadDeg`, required today,
  become optional only beside a `path`. `RENDER_RECIPE_VERSION` still goes up, as for any new drawing.
- **`count` left out, form:** with a `path` it means 2,000, as 3,000 begins to blur together (see "Trial"). Without a
  `path` it stays 3,000, so saved projects draw the same. `PARTICLE_LIVE_MAX` stays 3,000, the most a project may ask for.
- **Refused, never silently ignored:** each with a plain message naming the fix, like `FORM_REFUSED` in
  `graphics-layer.ts`. None of these can occur in an old project, as each needs a new field.
  - Beside a stream's `path`: `source`, as grains are born on the path itself, and the movement fields it replaces
    (`speedPermille`, `speedSpreadPermille`, `directionDeg`, `spreadDeg`, `gravityPermille`, `driftPermille`).
    Beside a form's `path`: `swirlPermille`. A form keeps its `from` and `to`.
  - Without a `path`: `spreadPermille` and `show` (stream or form), and `lingerPermille` (form).
  - `path` or `softnessPermille` with any stream shape but `dot` and `leaf`, the two the new drawing covers (forms take
    both fields, as their grains are round). `streak` is already a tapered sliver, so streaking it again would double
    it; `shard` was not tried. Both stay refused until a phase draws them. `lightning`, `glass` and `smoke` have their own drawing.
- `emitMs` works with or without a `path`, except with `glass`: its shards all start at once, so it is refused there.
- **Same seed, same frame:** 11 frames of the three subjects gave the same bytes in order, in reverse and in a new
  process. Card against processor: at most 1/255 apart for round grains (`gpu.md` allows 8/255 on 0.5% of pixels).
  Leaves differ by up to 79/255, as the trial's processor code does not turn them during the shutter; phase 1 must.

### Built-in values

Read from the final trial code. "Flight" is one grain's own, from start to landing. "Landing time" runs from the start of
the form until the last grain lands (1000 - `lingerPermille`). Where subjects differed, "Start with" is a starting value,
not a tested one for the subjects that used another.

| Value                                        | Start with                                                                                                        | Used by                                                      | Still to check                                                                                                                        |
| -------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------- |
| Speed, nearest against farthest              | 14 times                                                                                                          | All three                                                    |                                                                                                                                       |
| Streak share at nearness 0                   | 0.35, growing evenly to 1 at nearness 600                                                                         | Word 0.35; leaves and sparks 0.5                             | Settled in FX-12: 0.35 for all. Far sparks stay rounder (4.1 widths long, 4.8 at 0.5); leaves look the same                           |
| Parts of the shutter for a turning grain     | One per 0.05 of change (turn in radians plus change in flatness), 6 to 24; one part if the change is 0.01 or less | Leaves                                                       |                                                                                                                                       |
| Depth spread in the tube, in nearness 0 to 1 | 0.22                                                                                                              | Leaves and sparks 0.22; word 0.3                             | Settled in FX-13: 0.22 for all. 0.3 looks the same on a word and a shape                                                              |
| Waviness, share of the tube's half width     | 0.3                                                                                                               | Word 0.3; leaves 0.35; sparks 0.5                            | Settled in FX-12: 0.3 for all. 0.35 on leaves and 0.5 on sparks look no better                                                        |
| Joining range, share of the path             | 0.45, from 0.02 on: grains join between 0.02 and 0.47                                                             | Word. The code's default, 0.26, was used by no final subject | Settled in FX-13: 0.26, so grains join between 0.02 and 0.28. At 0.45 they cut across an S-curve and a ring instead of following them |
| Joining and leaving the path                 | First 0.30 and last 0.32 of a flight                                                                              | Word                                                         |                                                                                                                                       |
| Latest start                                 | 0.36 of the landing time, and at least 0.44 of it before the grain's own landing                                  | Word                                                         |                                                                                                                                       |
| First landing                                | 0.54 of the landing time                                                                                          | Word                                                         |                                                                                                                                       |
| Spare grains, which place                    | A random 0 to 1 to the power 0.25, as a share of the landing order: mostly late places                            | Word                                                         |                                                                                                                                       |
| Spare grains, settle distance                | 18.5 thousandths of the frame height                                                                              | Word                                                         | Settled in FX-13: a 960x540 draft and its 1920x1080 export match                                                                      |
| Spare grains, fade                           | Over 0.08 to 0.38 of the landing time, each its own                                                               | Word                                                         |                                                                                                                                       |

- **Streams on a path, as built in FX-12** (`packages/core/src/path-stream.ts`; the trial's code is gone, so these were set by eye on
  leaves round a card, sparks through a tight bend and bubbles winding past a bottle):
  - `spreadPermille` left out means 60. Most grains lie within half of it, a few up to 1.5 times it.
  - A grain's place across the stream is a fixed shift, not a distance sideways, so a tight bend can't fold it. There the
    stream looks wider, as the shift doesn't turn with it.
  - Waves: one per 0.9 frame heights of path, moving on in 7 seconds, and a second set twice as fine and fast.
  - The farthest grains have half the `softnessPermille` of the nearest.
  - A 14 times speed range leaves few grains where a path comes near 1000: use 750 to 900 for a full stream in front.
- **Forms on a path, as built in FX-13** (`packages/core/src/path-form.ts`; set by eye on a word poured down an S-curve and a word
  turning into a moon round a hill):
  - `sizePermille` left out means [4, 28]. [3, 20] looks thin; [6, 44] is a bolder choice for a close stream.
  - Each grain leaves the curve where it passes its own landing place, not where the grain's place in the tube does: on a closed
    path that could pick the far side of the loop, and one grain flew an extra lap alone.
  - On a closed path a grain stays on for at least a quarter of the length. On an open one only the second half is searched.
  - The last to land join further on (up to 0.8 of the way through the joining range), or a few trail the rest by a lap.
  - Waves move on with the flight as if it took 3 seconds, so a form held part-way holds still.
  - A spare grain fades within 0.21 to 1 of the time left after it settles, instead of a share of the landing time: they go one by one
    however short `lingerPermille` is, and a long one is used in full.
  - Placing 2,000 grains takes 3.60 ms (word) and 3.08 ms (moon) a frame, one script run each, not `/bench`.
- **Settle distance:** the trial has 20 pixels at 1920x1080 (20 / 1080 = 18.5 thousandths). Never copy it as pixels, or
  drafts and exports of other sizes would not match. It is a scale, not a limit: a random 0 to 3.5
  multiplies it, mostly under 1, so a few settle well further out. The later drift uses 3 times this value, so it must follow the height too.

### Vork or Effekseer?

**Effekseer is the better one for ummea, as a source of ideas. Neither replaces the approach above.**

|                          | Effekseer (`b5700082`)                               | Vork 0.9.8 (`d7a8d8ff`)                                                     |
| ------------------------ | ---------------------------------------------------- | --------------------------------------------------------------------------- |
| Runs on the owner's card | Its Direct3D 11 shaders need no ray tracing; not run | **No.** `vork setup` refuses the GTX 1080: missing `EXPERIMENTAL_RAY_QUERY` |
| Movement                 | Swirl, vortex and drag built in                      | Gravity, drag and collisions; swirl needs your own program                  |
| Streaks                  | Grains face their travel; trails of past places      | Shutter blur along the velocity; its help says to build streaks yourself    |
| Follows a drawn curve    | Not in the particle shaders read                     | Not in its particle help                                                    |
| Any frame first          | No: each step needs the one before                   | No: the same                                                                |
| Licence                  | MIT                                                  | MIT or Apache-2.0                                                           |

This compares their code and help, not pictures: Vork could not draw here and Effekseer was not built.

### Where good projects disagree

| Job             | A                                                              | B                                                           | Here                                                                |
| --------------- | -------------------------------------------------------------- | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| Reach any frame | Step from birth, keep a snapshot every 24 frames (framefields) | Work out each place from the time (ummea today)             | B: no history to keep, and drafts can start anywhere                |
| Streaks         | Stretch the grain along its speed (three.quarks, Effekseer)    | Average many moments (motionmaxxing's shutter, ummea today) | A, with true shutter strength; motionmaxxing too warns against both |

### Sources

Ideas only, no code copied. Licences read from each repository. All inspected.

- [three.quarks, lines 17-41](https://github.com/Alchemist0823/three.quarks/blob/9d0445c5949c7da570f412ad7007efecd0357886/packages/three.quarks/src/shaders/stretched_bb_particle_vert.glsl.ts#L17-L41) (MIT): stretching along the velocity.
- [framefields, lines 900-1062](https://github.com/gatewai-dev/framefields/blob/0965313860df48e2c20a7eac8f6b40f8024750be/packages/webgpu-renderers/src/renderer3d/swarm3d-pipeline.ts#L900-L1062) (Apache-2.0): a stepped swarm with snapshots, for video.
- [smoothui, lines 277-304](https://github.com/educlopez/smoothui/blob/416a297ef8af4b080382aee80d306906204b65fa/packages/smoothui/components/particle-line/index.tsx#L277-L304) (MIT): places along a path with their sideways direction.
- [tsparticles, lines 35-55](https://github.com/tsparticles/tsparticles/blob/814efd3b661df2e0594168430926331ff753a0e6/paths/curlNoise/src/CurlNoiseGenerator.ts#L35-L55) (MIT) and [umbrella, lines 11-38](https://github.com/thi-ng/umbrella/blob/9d5306b622618fa841ec7fdf211055f9568843ec/packages/shader-ast-stdlib/src/noise/curl3.ts#L11-L38) (Apache-2.0): swirling noise, for the flow rival.
- Effekseer [update](https://github.com/effekseer/Effekseer/blob/b5700082b49bc5f919610880dafddc90211a9a4e/Dev/Cpp/EffekseerRendererDX11/EffekseerRendererDX11/Shader/gpu_particles_update_cs.fx) and [drawing](https://github.com/effekseer/Effekseer/blob/b5700082b49bc5f919610880dafddc90211a9a4e/Dev/Cpp/EffekseerRendererDX11/EffekseerRendererDX11/Shader/gpu_particles_render_vs.fx) shaders (MIT).
- Vork [particle step](https://github.com/voyager-so/vork/blob/d7a8d8fffa6f70dc4b616b4c4bfd7c35427c2148/libraries/sim/particles/advance.slang) and [help](https://github.com/voyager-so/vork/blob/d7a8d8fffa6f70dc4b616b4c4bfd7c35427c2148/libraries/sim/particles/HELP.txt) (MIT or Apache-2.0).
- [motionmaxxing, `render.mjs`](https://github.com/Tejashmakwana/motionmaxxing/blob/8c8ec0f2a6f6c9a0da15cd24f7b1298ab298368c/scripts/render.mjs) (Apache-2.0): "never shutter on top of smear".

### Build phases (proposed, not in the Roadmap)

1. **Soft streaked grains:** the drawing on the card and its processor twin, with `softnessPermille` on both layers,
   and the stream shape `"leaf"` with its turn during the shutter in both drawings.
   Take these grains out of the 24-moment averaging, or they blur twice. Drafts then show streaks too.
2. **Streams on a path:** `path`, `spreadPermille`, [far, near] sizes, `emitMs` and `show`.
   Test to add: at every frame, the `"far"` and `"near"` copies together hold exactly the grains of the layer without `show`.
3. **Forms on a path:** the same (with `show` as in "Order"), plus `lingerPermille`, the leaving point, landing colours and the hand-over to the real layer.
   The hand-over follows "Thinning out": the swap starts at 1000 - `lingerPermille`, and spare grains are left out of
   `form.mix` and drawn over the real layer.
   `formCount` in `packages/core/src/particle-form.ts` returns `PARTICLE_LIVE_MAX` (3,000) when `count` is left out: make
   it 2,000 for a form with a `path`, and keep 3,000 without one. Test to add beside it: both defaults, and a given
   `count` is kept either way, up to 3,000.
   Tests to add, in `packages/core/src` (`formStage`) and `apps/desktop/src/bun/render-graphics-form.test.ts` (pixels):
   the swap never starts before the last grain lands, also with `lingerPermille` under 80; spare grains fade one by
   one over a finished word and are gone by 1000; 0 gives today's swap; a form without a `path` keeps its pixels.
4. **Teach the agent:** the craft doc, then rebuild the `logo` moment and compare.

Phases 1 to 3 take their fixed numbers from "Built-in values".

Each must handle what treats particles specially today: `itemKey` (a missing input freezes the picture),
`costlyToCover`, glow and its moments, focus blur, masks and tilted items.

### Not checked

- Any other card, 4K, or a swarm inside a full export; drafts on a PC with no card, where the processor time matters.
- Glow, masks, focus blur or tilt on the new grains, and grains whose shape is not bulging, such as stars.
