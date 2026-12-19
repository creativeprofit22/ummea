# Motion and graphics

Defaults, not rules. The user's choice wins.

## Camera moves

- Move the camera when the story changes; hold it still when it doesn't (Deakins; unverified: from memory).
- A first backward move, first sideways move or the biggest move in the film each lands harder if saved for one moment.
- **Default** push-in of 5% scale over a shot (range 0–15%). This number is ummea's own starting point, not from a source.
- **Override when** the shot is a flight through a space, a crash zoom, or deliberately static.

## Easing and frame rate

- **Default** smooth, deliberate easing (`easeInOut`), with motion blur on fast moves and layers moving at different depths.
- **Default** animate on ones. Holding on twos (half the drawings per second) gives a printed or stop-motion feel.
- **Override when** a style asks for it: linocut and anime looks often hold on twos and swap blur for drawn speed marks; landings still hit their exact frame.
- **Hard-edged wipes:** exports blur fast moves by default (8 samples, 180° shutter), so push and circle wipes and flat sliding plates get soft edges. For a crisp wipe or hard-edged plate set that graphics item's `motionBlur` to false (edit_timeline setProperty, target item, key `motionBlur`): it draws once per frame while other items keep their blur. To turn blur off everywhere set the project style `motion.blurSamples` to 1 (target project, key `style`, merged with any existing overrides); an item's `motionBlur: true` then still blurs that item. `blurStart: "frame"` only sharpens landing frames, not the move.

## Looks

- One look per item; neighbouring items don't share one, unless the brief wants one look throughout.
- Keep the look in a style layer and the story (layout, timing) in the scene, so a shot can be redrawn in another style by swapping the look.
- Clip glow, bleed and texture to the shape they belong to.
- Keep the brief's fonts; a style may distress the glyphs but not swap the face.

## Deterministic

- Seeded randomness only, never `Math.random`; `draw` depends on time and state. The same input gives the same frames. This one protects the render, so it isn't a taste call.

## Text in graphics

- **Default** text at least 3% of the frame's short side tall on portrait frames (range 2–5%); caption-sized text no smaller than about 2% (0.0204).
- **Override when** the text is texture, not reading matter.
- Keep text inside the delivery safe area and out of the caption band when the plan has captions.
- Words appear through masked reveals or motion, not plain fades; on-screen lines drop their end periods.

## Not a slideshow

- A run of still cards with little motion reads as a slideshow. Supa flagged it when fast motion filled under ~3.5–6% of a graphics span.
- An empty frame for more than ~0.3 s usually means something broke; check it unless black is the point.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/clips/STYLES.md`, `SCRIPT.md`, `SHOT-PLAN.md`; supa-video-produzah @ 7de30c35 `docs/features/craft-checks.md`, `style-spec.md`.
