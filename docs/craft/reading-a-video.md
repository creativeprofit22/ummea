# Reading a video

Advice, not rules: no score, no required redo.

## How to look

Only have a file path? `import_media` it first: every tool here except `draft_look` needs an asset id, and `draft_look` takes the path.

1. `view_frames` sheet of the whole asset, then sheets with `range`, scene by scene.
2. Around each move or join, a range of about 1 second or less (half a second for 50-60 fps video): every frame shows. Add `region` for small parts.
3. Measure what the eye misses: `measure` for cuts; `draft_look` with elements and range for flat shapes, camera, and what changes in place (`inPlace`: drift after landing, colour travelling through a still thing, a changing background; `notRead` says what it could not tell); `trace_shape` with range (in the source frames the sheet lists) for one object's path and size; `analyse_music` for beats.

Looking misses drift of 1-2% after a landing, flashes between sheet frames, and plain cuts between similar scenes.

## Every answer

Give its source (`measured`, `seen` or `not read`), time, place in the frame and how sure you are. Write `not read` down; never guess. If a block does not apply, skip it and say so.

- **Film:** which kinds of scene, in what order? How long do they last, where does it speed up or rest? At each join: a plain cut, or is a shape, movement, zoom or colour carried through? What is set against its opposite? What comes back?
- **Scene:** what is the ground, does it move or change colour? Does the view pan, push, pull back, orbit or tilt? What is near, what is soft? Where does the eye go first, and why?
- **Element:** what is it? Its path and turning points? Slow, fast, sudden stop, overshoot? Does it turn flat or in depth, grow or shrink, blur, bend? Does colour travel through it? Glow, highlight, shadow, texture? What still moves after it lands?
- **Group:** how many, in what order, how far apart in time and space? Does size or fade change across them?
- **Sound:** report the beats. Make no claim that sound matches picture: nothing here can check it.
- **Left over**, for every scene: what changes that nothing above covers?

## Unknown patterns

Describe one in plain words, with time and place ("each line folds into a V at the ball"). Never force it into the nearest name, and never drop it. If there is nothing, write "nothing further seen".
