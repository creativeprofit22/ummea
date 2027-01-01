# Motion and graphics

Defaults, not rules. The user's choice wins.

## Camera moves

- Move the camera when the story changes; hold it still when it doesn't (Deakins; unverified: from memory).
- A first backward move, first sideways move or the biggest move in the film each lands harder if saved for one moment.
- **Default** push-in of 5% scale over a shot (range 0–15%). This number is ummea's own starting point, not from a source.
- **Override when** the shot is a flight through a space, a crash zoom, or deliberately static.
- **Default** use one `camera` when several graphics items stand at different depths: a single move slides the near ones past the far ones. Use `drift` for one item, or one flat picture.
- To set it up, give each item a `depthPermille` and the sequence a `camera` (`setProperty`, target `sequence`, key `camera`), in one edit. A slow glide: `{"zPermille":100,"keyframes":[{"property":"xPermille","frame":0,"value":-150,"easing":"easeInOut"},{"property":"xPermille","frame":120,"value":150},{"property":"rotationYMilliDegrees","frame":0,"value":-12000,"easing":"easeInOut"},{"property":"rotationYMilliDegrees","frame":120,"value":8000}]}`.
- `depthPermille` is in frame heights: 0 is the plane the camera looks at, 500 half a frame height behind it, -300 in front. At 2000 an item shows at half its size, so draw it larger.
- `xPermille` and `yPermille` are the point looked at, from the frame centre. `zPermille` moves in: 1000 doubles what is at depth 0, 2000 reaches it. `rotationXMilliDegrees`, `rotationYMilliDegrees` and `rotationZMilliDegrees` turn the scene round that point. All six take keys, whose frames count from the sequence start.
- **Default** use soft focus when one of several depths matters most: set the camera's `blurPermille` (try 15) and its `focusPermille` to that item's `depthPermille`. Key `focusPermille` to pass the eye to another item.
- Words to be read stay sharp: hold the focus on their item, or leave it without a depth. Only items with a depth, and what follows them, go soft.
- Items without a depth stay fixed to the frame: captions, logos, legal lines, backgrounds. Followers take their leader's depth.
- Under the camera, a shape layer's one-colour shadow is not drawn; its halo (`shadow.colors`) is, and rect and text layers keep both, tilted with the item. For a plain shadow there, give the shape `colors` with one colour twice. An item with a depth but no camera draws flat and keeps its shadow, as does an `upright` follower.
- Nearer items cover further ones, whatever their track; at equal distance the track decides. Video between two graphics tracks keeps them apart. Put a card's parts in one item, or have them `follow` the card, or they can swap as the camera turns.
- **Override when** the words are for reading: let the camera settle, or leave their item without a depth.

## Things that move together

- **Default** set `follow: { itemId }` on a graphics item that should ride another (a dot on a card, a ribbon on a medal), instead of keying both. Its own position and keys become its offset inside the leader.
- `upright: true` takes only the leader's point: heads and labels stay level and at their own size on something that turns or scales.
- A follower of an item turned in 3D lies in the leader's plane, so a badge stays stuck to its tilted card. Set `perspectivePermille` on the topmost turned leader; the follower's own is ignored. Its shape layers then lose a one-colour shadow but keep a halo; a rect or text layer keeps either, tilted with it. An invisible controller turned in 3D tilts its whole group about the frame centre.
- To move a whole group, follow one graphics item with no `layers`: an invisible controller.
- To crop moving words or a list inside a still window, give the item a `mask` (frame permille) and `maskStill: true`. Keys, follow, path, repeat, drift and 3D turns then move the item, never the window; only `maskScalePermille` resizes it. A wipe replaces it.
- Fades don't pass on. Splitting a leader also splits the followers across the cut.
- Before deleting a leader, clear `follow` on its followers in the same edit (`setProperty` with no value).
- **Override when** the parts should drift apart or land at different times: key them separately.

## Tilted panels

- **Default** tilt a panel (`rotationXMilliDegrees`, `rotationYMilliDegrees`) to show a screen, card or picture as an object, 15–35° and turning slowly. The item's text, rects, pictures and shapes tilt as one; particles stay flat.
- **Override when** the words are for reading: keep them flat, or settle the turn at 0 first. Past 90° shows the mirrored back. Text that types, counts or moves its `letters`, a gradient that flows, or a playing Lottie renders slowly on a tilted panel.

## Round a drum

- **Default** bend when one wide thing should feel like a place the eye is inside or walks past: a wall of big words, a row of cards or pictures. One bent wall or row per video is plenty.
- Bend a clear leader (a graphics item with no `layers`), never each part: `{"bendPermille":1500,"depthPermille":0,"layers":[]}`. Give every part `follow` to it and no depth of its own. The drum stands still and its parts slide round it by their own `positionXPermille` keys. Tilt the leader to tilt the whole.
- `bendPermille` is the drum's radius in frame heights; smaller curves more. Plus shows the outside: both sides turn away and shrink, as on a pillar. Minus shows the inside: both sides come nearer and wrap round the viewer. Start at 1500 for a wall, the tightest outside that still fills a 16:9 frame, and at 900 or -900 for a row of cards.
- A wall: 5–7 rows, each following a clear slider that follows the leader, so a whole row moves with one pair of keys: `{"follow":{"itemId":"<leader>"},"layers":[],"keyframes":[{"property":"positionXPermille","frame":0,"value":-600,"easing":"linear"},{"property":"positionXPermille","frame":150,"value":600}]}`. Send neighbouring rows opposite ways, each at its own speed. Big letters make it loud: capitals in the heaviest weight, `fontSizePermille` about 160 for six rows, so hardly any ground shows between them. A row with too many letters shrinks to fit its box: at 160 a capital takes about 55 permille of the frame's width, so a box 3000 wide holds about 54. Use all of them: double spaces are drawn as one and don't count. Pick out one word or row by colour.
- Speed makes the mood: a loud wall slides 250–500 permille a second, a calm row 50–100. Slower than that looks stuck.
- Fill the sides: at 1500 a row needs words out to 800 permille either side of the middle, plus its travel, or its ends show. What lies further from the middle than about 1.7 times `bendPermille` comes round from the back.
- A row of cards: one item per card, all following one slider; `positionXPermille` sets its place, a card's width plus a small gap apart. Give each card its own drawing, not one drawing in new colours. The same card many times: `repeat` on one follower.
- Soft sides: give the sequence `{"blurPermille":80,"focusPermille":0}` as its `camera`, with `focusPermille` equal to the leader's `depthPermille`. The middle stays sharp and the blur grows towards both sides. A drum is shallow, so it takes more than flat items at depths: 80 for a bend of 900, 120 for 1500. Move the word or card that matters to the middle, and let it rest there.
- **Override when** it is a sentence or a list to read, one card alone, or a still moment: keep it flat. Footage, phones, app windows and particles can't bend. Words the video must leave behind (name, date, address) go on a flat item in front.

## Phones and app windows

- **Default** use a device when the story is an app in someone's hand or on a desk, or when it turns far enough to show its side. Use a bare tilted panel when only the content matters, or for many cards at once.
- One `edit_timeline` call places it: `"device": {"kind":"phone","itemId":"<new UUID>","trackId":"<graphics track>","startFrame":0,"endFrame":90,"assetId":"<image>","rotationYMilliDegrees":25000}`. `kind` is `phone` or `window`. `commands` in the same call run first, so they can add the track.
- The screen shows an image (`assetId`, filled and cropped) or your own `layers`, not both; neither leaves it blank. `layers` count in thousandths of the screen, text sizes too, and pass under the phone's camera hole: keep the top 5% clear in the middle.
- Optional: `color` (`#rrggbb`, the phone's metal or the window's panel, light by default), `heightPermille`, `aspect` (windows; the picture's own, else 1.6), `xPermille`, `yPermille` (from the frame's middle), `rotationXMilliDegrees`, `rotationYMilliDegrees`, `depthPermille`.
- It becomes an ordinary graphics item: key, fade, follow or put it under the camera like any other. To change its screen, send `device` again with the same `itemId`; repeat its `kind`, `color`, `heightPermille` and `aspect`, as those left out return to their defaults. Its place, keys and timing stay. `flowPermille` moves only gradients in your own `layers`, never the body's shading.
- **Override when** it would turn past about 75°: beyond that the thickness stops looking right, and past 90° shows a mirrored front.

## Along a path

- To run a dot round a track or a marker along a route, set the graphics item's `path: { along }` (any shape geometry) and key `pathPermille` 0 to 1000 with one easing, instead of many X and Y keys. Speed is even along the whole length.
- The middle of the frame rides the path, so draw the artwork centred on 500, 500. Its own position keys add an offset, which turns with it under `face`.
- Open paths stop at their ends. Closed ones go round again: 3000 is three laps, and negative values run backwards.
- `smooth: true` curves through the points. `face: true` turns the item to its heading; draw it pointing right. Leave it off for labels and heads.
- **Override when** the item only slides straight: two position keys are simpler.

## Copying a movement

- **Default** measure a movement before copying it when its feel matters (a bounce, a spring, a hang): `trace_shape` with `range` gives the object's place and size on every frame, and when it tops, lands and rests. Put keys on those frames, then follow your own draft the same way.
- Bounces are uneven: fast at the floor, slow at the top. Key each hop on its own, `easeOut` up and `easeIn` down, or copy the frames as keys.
- **Override when** the brief only wants the idea of the move, or a preset already has the feel.

## Smooth shapes

- **Default** build round shapes from ellipses, arcs and straight lines, which are exact at any size. Arcs join smoothly where they touch on the line between their centres. Overlap them in one colour to build one outline.
- `smooth: true` on a shape layer curves its line or polygon, and every `morphTo` form, through the listed points. Use it for free curves (a blob, a hand-drawn line), 8 to 16 points. Points may be fractions of a thousandth (412.5): round ones wobble once a curve is enlarged about five times.
- For a sharp corner, list that point twice in a row (a heart's tip and cleft). Two corners in a row have a straight edge between them. Repeating a polygon's first point at the end only closes it; to make it a corner, list it twice at the start.
- Spread points fairly evenly, with more where it bends: a short gap beside a long one can bulge.
- An item riding a smooth `path` rounds off a doubled point; only drawn shapes keep the corner.
- **Override when** the shape is straight-sided, or a traced outline that already has many points: leave it out.

## One shape, many copies

- For a row, grid or ring of the same shape, draw it once and set the graphics item's `repeat: { count }` (2–500), instead of one item per copy. `step: [x, y]` makes a row, `columns` wraps it into a grid; with `path`, copies spread along it (a ring is an ellipse path). The first copy sits where the item is drawn.
- `sizes`, `colors` and `texts` give each copy its value and cycle when short. Mark where they go with colour `"each"` and `{each}` in text. Changing a list is one edit.
- `delayFrames` starts each copy's keys later, exits too: leave (`count` − 1) × `delayFrames` spare frames after the last key.
- **A bar chart:** one rect standing on the frame's middle line (sizes scale about the frame centre), `color: "each"`, `scaleYPermille` keyed 1 to 1000, `repeat: { count: 4, step: [60, 0], delayFrames: 3, sizes: [[1000, 700], [1000, 550], [1000, 1000], [1000, 620]], colors: ["ink", "ink", "accent", "ink"] }`. Sizes would squash labels, so put them in a second item with the same `count`, `step` and `delayFrames`, and `texts`.
- **A ring of marks:** one small rect centred on 500, 500, an ellipse `path` with `face: true`, `repeat: { count: 16 }`; key `pathPermille` to turn the ring.
- Own keys move each copy. To move the whole set, `follow` a graphics item with no `layers`.
- **Override when** the copies need different shapes or their own timing: write separate items.

## Easing and frame rate

- **Default** smooth, deliberate easing (`easeInOut`), with motion blur on fast moves and layers moving at different depths.
- **Default** check fast moves with `render_draft`, `blur: true` and a short `range` before finishing: plain drafts show no motion blur.
- **Default** animate on ones. Holding on twos (half the drawings per second) gives a printed or stop-motion feel.
- **Override when** a style asks for it: linocut and anime looks often hold on twos and swap blur for drawn speed marks; landings still hit their exact frame.
- **Hard-edged wipes:** exports blur fast moves by default (180° shutter; `motion.blurSamples` "auto" gives each item 8 samples, up to 64 the further the whole item moves on screen in that frame (slide, zoom, turn, tilt, camera); changes inside it (mask wipes, draw-on, morphs, letters or words arriving, free particles) stay at 8, so if such a fast change shows stepped copies in an export, set it to 32 for the project, which is slower as it applies to every item), so push and circle wipes and flat sliding plates get soft edges. For a crisp wipe or hard-edged plate set that graphics item's `motionBlur` to false (edit_timeline setProperty, target item, key `motionBlur`): it draws once per frame while other items keep their blur. To turn blur off everywhere set the project style `motion.blurSamples` to 1 (target project, key `style`, merged with any existing overrides; null removes one setting or group, or means "none" for shape `shadow` and `dashPermille`; no value clears them all); an item's `motionBlur: true` then still blurs that item. `blurStart: "frame"` only sharpens landing frames, not the move.
- **Crisp growth:** in a fast zoom, motion blur smears lines and letters by about half their travel per frame, so a thin ring turns wide and dim. **Default** when a line or title must stay sharp as it grows, set `motionBlur: false` on that item (ring and title each) and keep blur on the rest. Its `glow` softens the edge too: leave it out, or key `glowPermille` down before the zoom. **Override when** the rush matters more than the detail, as in a zoom into a cut.

## Ideas the owner loved

From three rebuilt moments the owner called "extremely good, excellent". For videos made from scratch too: take one idea, at most two, and rebuild it with a subject, shapes and colours from this brief. Copying the look makes every video the same.

> **Provisional** (2027-01-01, owner's TASTE-12 review): **hand something on.** What ends one scene builds the next: a word breaks into grains, they sweep round the frame as one swarm, and the same colours write the new name after the cut. Build it with two `form` particle layers and one stream along a curved `path` that starts before the cut and ends after it, faded out as the name completes.
> **Applies to:** a change, a rename, before and after. **Override when:** the two scenes have nothing to do with each other: cut.
> **Seen in:** 21 14-16 s. **Against:** 12 cuts hard. **Look again:** 2027-04.

> **Provisional** (2027-01-01, owner's TASTE-12 review): **one line, three jobs.** A light carries the opening words in, swallows them from one end, then runs on and closes as the ring round the title. Build it as one outline: key `drawStartPermille` and `drawPermille`, with `strokeFixed`.
> **Applies to:** titles and reveals on dark grounds. **Override when:** the look is flat print, or the words need longer to read.
> **Seen in:** 21 65-66 s. **Against:** 08 stays flat. **Look again:** 2027-04.

> **Provisional** (2027-01-01, owner's TASTE-12 review): **close, then whole.** Start near one corner of a tilted screen or object, let its parts arrive just before the view reaches them, then pull back and turn upright in one unbroken `camera` move of about 0.6 s with a soft end. Keep the near side sharp and the far side soft.
> **Applies to:** apps, maps, tables, anything with parts. **Override when:** there is only one thing to see.
> **Seen in:** 21 17-20 s. **Against:** none looked for yet. **Look again:** 2027-04.

> **Provisional** (2027-01-01, owner's TASTE-12 review): **one among many.** The same short line fills a bent wall ("Round a drum"); only the middle one is dark, the rest are coloured and soft at the sides. Pull back at the end to show how many there are, and keep the wall wider than the frame.
> **Applies to:** a claim, a crowd, a choice. **Override when:** the lines differ and must be read.
> **Seen in:** 21 21 s. **Against:** 08 gives one word an empty frame. **Look again:** 2027-04.

> **Provisional** (2027-01-01, owner's TASTE-12 review): **a title that turns in.** It swings about 75 degrees to level in a third of a second, tinted while it turns and white at rest, trailing six to eight fainter copies, each a few degrees further back.
> **Applies to:** one big title. **Override when:** the piece is calm, or a second title already turned.
> **Seen in:** 21 65 s. **Against:** none looked for yet. **Look again:** 2027-04.

## Lessons from the replicas

Measured on three reference videos (`docs/research/style-system.md`): starting points, not rules. `motion_preset` patterns (`build`, `drawBuild`, `snap`, `settle`, `drift`, `wipe`, `morph`) carry these numbers; `leave` and `windUp` are exits.

- **Keep things moving between beats.** **Default** something moves about half the time (measured 42–55% of frames); `drift` a still item after its entrance and hold the last 20%.
- **Override when** the shot is for reading, or stillness is the point.
- **Ease over several frames.** **Default** a `build` or `settle` move lasts 0.67 s (`snap` 0.27, `wipe` 0.4, `morph` 0.25, `drawBuild` 1.5, `drift` the whole item); typical moves in the three references ran 0.27–0.97 s, longer in longer shots. The kept studio clips mostly move faster, about 0.4 s (`art-direction`).
- **Override when** it is a hard cut, a one-frame hit or a stepped, hand-made look (easing `steps(n)`).
- **Size from measurement.** **Default** take sizes from the reference or the frame (`draft_look`, `compare_reference`); without one, a size change of 0.65–1.33x over a shot.
- **Override when** the size itself is the joke or the hit.
- **Leaving:** two good ways, picked by what the video needs. `leave` slides items out together, slow then fast, and its last frame still shows a third of them: end the items on the cut to the next scene. Sliding right out of frame (position keys, `easeIn`) leaves the ground empty for a moment before the next thing. `windUp` is `leave` with a small pull back first, for something with weight or character.
- `toward` sets the side. Give a window and everything on it in one call, or they come apart.
- **Build in sequence.** **Default** next item starts 0.13 s after the last (range 0.07–0.23 s), with about two thirds of the last move still to run. For a word build, make one item per word and use `build`.
- **Override when** the items are one thing and should land together (`gapSeconds` 0).

## One shape, several forms

- A shape layer's `morphTo` takes one shape or a list of 1–20, in order. `morphPermille` counts 1000 per form: 0 is `geometry`, 1000 the first form, 1500 halfway to the second. Lines, polygons and ellipses only; no arcs or z points.
- Each step's keys set its time and easing; two equal keys hold a form. Past its last form a layer holds, so layers with shorter lists can share an item.
- `morphMatch: "points"` moves point 1 to point 1 and covers every step, so every form needs the same kind and point count.
- Use `"points"` only when the forms list matching corners in the same order around the outline; otherwise leave it out. A step that would fold through itself matches nearest points instead when that doesn't fold. If `edit_timeline` notes a step that still folds on screen, with or without `"points"`, reorder its corners or add an in-between form.
- `motion_preset` `morph` plays every form, `seconds` each.
- **Growing a ring or outline:** scale the item when all of it should grow, line included. For a line that stays thin, scale the item and set `strokeFixed: true` on the shape layer: the line keeps `strokeWidthPermille` at every size, also as a form's `from` or `to`, and a title that follows it still grows. Morph to a larger form only when the shape itself changes, or for a slow growth: a fast morph's blur can show stepped copies.
- **Limits:** a springy easing into a middle form shows a little of the next one, so keep `bouncy` for the last step. Without `morphMatch`, a half-drawn stroke can jump its start point on each form; use `"points"` there.

## Looks

- **Default** build layers from the style's `shape` (stroke width, rect `radiusPermille`, dash, tilt, shadow), `texture` (none means flat fills) and `density.elementsPerShot`. **Override when** the brief or content needs otherwise.
- **Default** `motion_preset` `pattern` calls follow `motionFeel`'s timing and its easing for the job: `arriveEasing` (`build`, `snap`, `settle`), `travelEasing` (`drawBuild`, `wipe`, `morph`), `leaveEasing` (`leave`), or one `easing` for jobs without their own, which `leave` plays backwards; `drift` and `windUp` keep their own curve (`entrance`/`exit` presets keep their own); open a shot with its `open` pattern and change shots by its `change`. **Override when** a beat needs a different move.
- One look per item; neighbouring items don't share one, unless the brief wants one look throughout.
- **Default** no film grain. Project style `grain.amount` (0–1, try 0.25) moves grain over the whole frame, captions included; `sizePermille` sets its size. **Override when** the look is filmic, printed or lo-fi.
- **Default** give a shot that is mostly type on a flat ground slow colour clouds: two or three large `ellipse` shapes, each with a `radialGradient` texture from a palette colour to `#00000000` and position and scale keys over the whole shot. Give them `motionBlur: false` (faster, looks the same) and `grain.amount` 0.1 if faint rings show. **Override when** footage or a busy picture already sits behind.
- Let one key word carry the same colours: a `linearGradient` texture with `flowPermille` keyed 0 to 1000, `linear`, for one seamless loop (negative runs back). Flow solid colours; a cloud that fades to clear turns solid at its edge.
- **Default** light one card, ring or button along its edge when the shot should point at it; more than one at a time points nowhere. Give a shape layer `strokeColors` of `#00000000` twice, a dim tone and a bright one, and key `flowPermille` 0 to 1000, `linear`, for one soft lap. A card is a four-point `polygon` with `radiusPermille`; its `glow` takes the light's colours, tilted or not.
- **Default** raise the shot's one or two main cards off a flat, pale ground with a halo: `shadow` with 2–4 `colors` in place of `color`, which the schema still wants. The colours run clockwise from the top. Start at `{"color":"#6f8cff","colors":["#6f8cff","#a77bff","#ff8fc8"],"blurPermille":70,"offsetXPermille":0,"offsetYPermille":10}`; key `flowPermille` 0 to 1000, `linear`, over 4 s or more for one slow lap. **Override when** the look is flat, printed or hard-edged, or the card should sit on the page rather than float.
- Pick neighbours on the colour wheel: opposites (pink beside cyan) blend to grey between them. On black use brighter colours. It also works on a word or a round shape; leave it off small text.
- Halo, shadow or glow: a **halo** is paint, so it shows on any ground, for something special; a one-colour **shadow** is for plain depth, and for the other cards; a **glow** is light, only for a lit thing on a dark ground. One of them per layer.
- **Default** no `glow`. It helps when one thing is a light source or must be seen first on a dark or busy ground: `strengthPermille` 200–400 for an accent, 1000 for a lamp, `reachPermille` 100–200, `hotPermille` only for something burning; key `glowPermille` so it swells and dies down.
- Leave it out on a light ground, where added light can't show (use a halo or `shadow`), on text meant for reading, and when something else in the shot already glows.
- **Default** taper the ends (`strokeFade`) of a travelling light (a short `drawPermille` moved by `drawStartPermille`, next bullet), a route's trail or a hand-drawn underline: a long tail (`startPermille` 600–800), a short head (`endPermille` 100–200), `only: "width"` for ink. **Override when** the ends must read exactly: chart axes, borders, diagram lines. Leave it off a `flowPermille` light on a whole outline: its colours already fade, and the taper would stay put as a gap.
- For a hard-ended light, set `drawPermille` to its length and key `drawStartPermille`: 1000 is one lap; on an open line run it from minus the length to 1000 to pass right through. Keying `flowPermille` the same keeps the colours fixed to it. Without `morphMatch`, both can jump on each morph form.
- When a dark card is the shot's one lit thing and its edge `glow` (strength about 350, reach 100) should also spill inside, stack three items: the fill, a pool, then the outline with the text. The last two `follow` the fill, so all tilt as one. The pool is `{"layers":[{"kind":"shape","geometry":{"type":"ellipse","centre":[600,770],"rx":300,"ry":300},"stroke":"#00000000","strokeWidthPermille":1,"texture":{"kind":"radialGradient","colors":["#ffffff3c","#ffffff14","#00000000"]}}],"mask":{"type":"polygon","points":[[340,230],[660,230],[660,770],[340,770]]}}`: `centre` on the lit edge, radius about half the card's height, the light's own colour in place of white with these alphas, `mask` on the card's outline. A mask takes no `radiusPermille`; trace each rounded corner with about five points. Leave it out on a light card, on one that holds a picture, or when a plain lit edge is enough.
- To move that pool with a travelling light, give it a `morphTo` list, the same ellipse at each corner passed, and key `morphPermille` (1000 per corner, `linear`) to be there when the brightest part of the light is. Moving the item would take its mask along.
- For a short title on a dark, empty ground that needs warmth or depth, put a soft light in an item under it: `{"layers":[{"kind":"shape","geometry":{"type":"ellipse","centre":[500,500],"rx":250,"ry":250},"stroke":"#00000000","strokeWidthPermille":1,"texture":{"kind":"radialGradient","colors":["#ffffff28","#ffffff10","#00000000"]}}]}` in one quiet colour, `scaleXPermille` about 1700 and `scaleYPermille` 800, a little off centre, `opacityPermille` keyed slowly. Set `grain.amount` 0.2 or its rim shows. The words stay plain on top, without `glow`; a glowing copy under them reads as neon. Leave it out over footage or colour clouds, on a light ground, and behind longer text.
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
- **Default** leave most lines plain. Move the letters of one line where the move acts out its meaning: `rise` for arriving, `wave` for playful or unsure, `scatter` for broken then solved, `stretch` for more or longer.
- Set `letters` on the text layer and key the item's `lettersPermille` 0 to 1000, `linear`, over 15–40 frames, then hold it to be read: `"letters":{"move":"stretch","letter":"mo"}` pulls "more" out to "moooore". `scatter` keyed 1000 to 0 breaks a line up. Leave room beside a stretch; it isn't shrunk to fit.
- **Default** save dots that form a word or logo for the one key change in a video, such as an old name becoming the new logo: a `particles` layer with `shape: "form"`, a `from` and a `to`. Key `formPermille` 0 to 1000, `linear`, over 60–90 frames, then hold the result to be read. It draws the real word or logo at both ends, so don't add them again. Without `softnessPermille` or a `path`, exports blur its flight with at least 24 samples whatever `motion.blurSamples` says, unless blur is off.
- `softnessPermille` 0 to 1000 on a `dot` or `leaf` stream, or on a form, fades that share of each particle's radius and draws it as one streak along its travel, in drafts and exports alike; `leaf` turns and tumbles as it goes. With blur off (`motion.blurSamples` 1 or the item's `motionBlur: false`) the streak goes, leaving soft still particles.
- A `dot` or `leaf` stream with a `path` flows along a smooth curve of `[x, y, near]` points instead of flying from a `source`, one run per `lifetimeMs`: grains near 1000 are larger, softer and up to 14 times faster than at 0. On a `closed` path they start anywhere along it. To pass behind and in front of an item, put the same layer below it with `show: "far"` and above it with `show: "near"`, alike in all else, and have the path cross near 450 well clear of the item (grains vary by 220 either way), as they switch copies there. `emitMs` stops new particles and lets the rest finish, on any stream but `glass`; cutting the item starts its stream again.
- A form takes a `path` too, instead of `swirlPermille`: its dots sweep along the curve and land loosely left to right, all lines at once, always drawn as streaks along their travel, in drafts and exports alike, unless blur is off. Start the curve near `from` and run its second half past all of the new word or shape, or dots cross empty space to land. Add `lingerPermille` 150–250 so a few stray grains cling to the finished layer and fade one by one; all have landed by 1000 minus it, so give the item 90 frames or more, and count the time to read from there. Good first values: `spreadPermille` 60–75, `softnessPermille` 450–600, `colors` close to the word's. For copies round an item, key both alike; the `"far"` one holds the real layers.
- **Which one:** a stream on a path for mood or direction, when nothing has to form (leaves round a card, sparks along a route). A form on a path for one change that matters, when the eye should be led to the result. A form without a path when old and new sit in nearly the same place. None of them for everyday titles, lists or data: a plain move reads faster.

### Words along a curve

- **Default** for a badge, a round seal, a curved title or a road name: give the text layer `onPath: { along }` (a line, arc, ellipse or polygon) instead of `box`. Letters take their real widths and kerning. Never build a curved word from one copy per letter.
- Keep it to a few words on a gentle curve, the radius at least 4 times the letter height. Where letters crowd on the inside of a bend, use a larger curve or smaller text.
- `align` left starts at the path's start. Centre sits on the middle of an open path, or at the start of a closed one (12 o'clock on an ellipse). `startPermille` shifts it, 1000 = the whole length.
- Letters stand on the path; `side: "under"` hangs them below it, `reverse` runs it backwards, `gapPermille` lifts them off it.
- **A badge:** the top words `"onPath":{"along":{"type":"ellipse","centre":[500,500],"rx":300,"ry":300}}`, `align` centre; the lower words the same with `"reverse":true,"startPermille":500`, upright inside the ring. Add `"side":"under"` to put them outside it.
- To make words travel, key the item's `textPathPermille`, 1000 = one length or lap, `linear`, slowly enough to read. They slide off an open path's ends.
- Text too long shrinks in 5% steps down to label size. Still too long, it runs straight on past an open path's end; on a closed path the letters that would start a second lap are left out. Shorten it or enlarge the path.
- One line per layer. Arabic, Devanagari and other joined scripts, and right-to-left mixed with other letters, need a straight layer.
- **Override when** the words are for reading, longer than about five words, or must sit still under others: a straight `box`.

## Icons

- **Default** order for an icon: the user's own file; then `place_icon`; then `generate_image` for a glossy or illustrated one no set has, placed as a picture; shapes drawn by hand last. Rough hand-drawn icons are the first thing that looks amateur.
- **The user's own logo or icon file:** `import_media`, then `place_icon` with its `assetId`. A simple SVG becomes editable shapes; one with gradients, masks or text, and any PNG, is placed as a picture. Leave `color` out to keep the file's colours. To swap a stand-in for the real logo, send the same `itemId`.
- `trace_shape` a logo only when there is no SVG of it. Fill the traced shapes and keep `stroke` clear, or the cut to each hole shows as a line.
- **Default** one family per shot, all lines or all `solid`: lines for app windows, lists and light looks, solid for bold shapes, small sizes on busy pictures and icons that fly past. Two solid ones read badly small: menu looks like a list, search like a target.
- Line width 2 is the default. Go to 1–1.5 only from about 60 px up; thinner lines fade at small sizes. Keep one width in a shot.
- Its layers are ordinary shapes: recolour, glow, shadow, tilt or repeat them like any others. To change the icon, call `place_icon` again with the same `itemId`; place, time and keys stay.
- Lines can draw on (`motion_preset` `drawOn`). Solid icons can't, as a fill is never trimmed: pop, slide or wipe them in.
- To fade an icon, key the item's `opacityPermille`; a see-through colour shows darker where its lines cross.
- **Turning:** a flat icon vanishes when seen edge-on, twice in a full turn. **Default** swing `rotationYMilliDegrees` 35–40° each way (`easeInOut`), each icon out of step with the next, with a slight tilt. Never turn an icon that means a direction, such as send or play, past edge-on: it would point backwards.
- **Override when** the brief wants a full spin: swap the icon, or hide the thin moment behind a blur or a cut.
- **Brand marks:** only when the brief is about that brand or names it, never as decoration or to suggest its backing. Source, in order: the user's file, the brand's own press page, a known collection. With none of these, use a plain icon or the name in text, and say so. Never draw, trace or generate a lookalike of a real brand's mark. Keep its colours and shape unless the user says otherwise.

## Not a slideshow

- A run of still cards with little motion reads as a slideshow. Supa flagged it when fast motion filled under ~3.5–6% of a graphics span.
- An empty frame for more than ~0.3 s usually means something broke; check it unless black is the point.

Sources: diffusion-studio-2 @ 9186df4 `supah-teaser/v4-vertical/clips/STYLES.md`, `SCRIPT.md`, `SHOT-PLAN.md`; supa-video-produzah @ 7de30c35 `docs/features/craft-checks.md`, `style-spec.md`.
