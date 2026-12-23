# Shot design

Defaults, not rules. The user's choice wins.

## One idea per shot

- Before making a visual, write a short brief per voice line: what it means, a concrete scene or metaphor, its objects, its motion, and how it links to the next shot.
- The metaphor shows the idea; it doesn't put the line's words on paper. Supa's worst draft was 68% frames of written-out voiceover.
- One UI action per shot in product films; show digital ideas as physical space (Sandwich, Giant Ant, ManvsMachine; one web search, paraphrased).

## Change something at every cut

- Shot size (extreme close-up to extreme wide), angle, frame weight, depth and direction are the dials. Changing one or two across a cut gives contrast; keeping them gives affinity (Block; checked).
- Watch for a flat run: centred object, frontal, slow push, hard cut, repeated.
- Match the look to the feeling: trapped is flat, frontal and hemmed in; drained is a high angle with the subject small; freedom is deep space and height.

## Variety

- **Default** up to 2 same-look shots in a row (range 2–4). A third is often a deliberate sequence; four or more usually reads as a slideshow.
- **Default** no single look fills more than 60% of the runtime (range 40–80%).
- **Override when** the brief wants one look on purpose (a single-take feel, a strict series style). Then same-look runs are a choice, not a note.

## Vertical 9:16

- The vertical axis is the wide shot: tilt up, headroom becomes sky, subject high and foreground low.
- Centring means something only where you want the frame to feel trapped or ceremonial; elsewhere move the weight around the frame.

## Transitions

- A hard cut is the default; cuts to black mark a real break.
- Add a transition only where the boundary means a change of time, place, chapter or mode.
- Use a match cut only where a shape or eye position truly carries across (round meter to round clock), following Murch's eye-trace and Every Frame a Painting (one web search, paraphrased).
- Camera direction: Roger Deakins' "move the camera only when the story changes" and Gustavo Mercado's framing grammar (unverified: from memory).

## Finding footage

- For a still or video the project lacks, look in the user's own library first, then stock, then generation.
- Generate first when that clearly fits better, such as a shot no stock source would have.
- Don't settle for a placeholder or skip the moment because one place had nothing; try the next.

## Filmed elements

- Smoke, fire and liquid come from a stock clip shot on black. View it first: the colour is baked in, and a clip listed as "fire" can be a blue energy ring.
- Blend: `screen` by default; `add` only for sparks and glows on dark shots; never `normal` (the clip's black box covers the frame); `multiply` only for dark paint or ink on white.
- `tint` recolours that item alone, keeping its brightness: black stays black, white becomes the tint, alpha sets the strength. The result is one hue and dark tints look dim, so leave a good flame untinted.
- On mid-tone frames `screen` mixes the colour underneath back in, so a tint looks muted (orange smoke over blue turns dusty pink). Tints read truest over dark.
- **Bright frames** wash the element out, and on white it vanishes under `screen` or `add`, tinted or not. Put it over a dark area, darken what is behind it, or pick another source.

## Approved shots

- Say what can change at assembly (crop, reframe, retime, a cut to black) versus what needs a re-render, and show the user before touching an approved shot.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/SHOT-PLAN.md`, `RESEARCH-craft.md`, `NEXT-PROMPT.md` 20-49; supa-video-produzah @ 7de30c35 `docs/features/shot-design.md`, `craft-checks.md` (shot_variety), `apps/desktop/src/agent/editorAgentPrompt.ts`.
