# Where effects come from (FX-R1)

Code keeps the crisp graphic looks. Organic looks come from filmed clips on black or generated
stills. AI video is excluded. Checked at 02d595c; licences read 2026-12-23.

## One default per effect

| Effect       | Default                      | Why                                                    | Licence and cost    |
| ------------ | ---------------------------- | ------------------------------------------------------ | ------------------- |
| Smoke        | Filmed clip on black, screen | Real volume; trial below. Code smoke is soft gradients | Pixabay, $0         |
| Fire         | Filmed clip on black, screen | Code fire reads as dots (LOOK-22 notes)                | Pixabay, $0         |
| Liquid       | Filmed clip on black, screen | Splash and swirl motion is too complex to draw         | Pixabay, $0         |
| Ice          | Generated still              | Code gives flat shards; a generated rock matched       | kie.ai, about $0.05 |
| Paint        | Generated still              | Spray is texture, not motion; prompt sets the colour   | kie.ai, about $0.05 |
| Grain        | Code                         | Must move every frame and be repeatable                | none, $0            |
| 3D objects   | Generated still              | LOOK-23 rock matched, though it only turns flat        | kie.ai, about $0.05 |
| Camera moves | Code (keyframes, drift)      | Already built and exact                                | none, $0            |

- **Ice and paint are not yet trialled.** The default rests on LOOK-23
  (`reference-replication.md`). Light ice or paint on black uses screen; dark paint on white uses
  multiply. A solid chunk over a bright shot needs a real cutout, and ummea has no background
  removal yet.
- **Grain does not exist yet** as a whole-frame, moving effect; only still noise fills do.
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
- **Tinting:** grey smoke takes on the colour under it, and no item setting can recolour it. A
  multiply layer on top darkens the whole frame (65 average change). Rendering the tint over black
  first and then screening that file works on dark frames, but barely shows on bright ones.
  Since FX-6, video and image items have a `tint` that recolours only the item.
- **Colour is baked in:** clip 212968, listed as "fire" in LOOK-22, is a blue, purple and orange
  energy ring. View a clip before using it.

Not checked: a real flame clip, liquid, a moving element, draft quality, footage backgrounds.

Rule of thumb: screen by default; add only for sparks and glows on dark shots; over bright shots,
darken behind the element first or use another source.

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

1. Tint for video and image items, plus craft-doc advice on choosing and blending filmed elements.
2. Moving film grain drawn by code.
3. Trial generated ice and spray paint stills against the LOOK-23 frames, including cutouts.
4. Blender still and clip rendering, when a video first needs a turning object.
