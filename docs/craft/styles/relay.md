# Style: relay

Flat composition recipes to use with the look `relay`: one accent dot carries the viewer from scene to scene, and a shape means something through how it moves. Defaults, not rules; the user's choice wins. Clip numbers point at `docs/research/taste.md`. Take the arrangement and timing only, never a source's art, logo, words or footage.

## Set up

- Set the project look to `relay` (palette, Inter, 0.4 s moves, 0.13 s gaps). Drawn items get no shadow from the look; where a recipe shows one, set it on the layer yourself.
- Units: box `x`/`width` and point x are permille of frame width; `y`/`height` and point y of frame height; `r`, `d`, text size (`fontSizePermille`) and stroke width are permille of frame height. Numbers are 16:9, then `9:16:`.
- Frames below are at 30 fps.
- Text: `role: "display"` or `"text"`, `weight` 800 for values and 700 for labels, colour `ink`; `sub` for axis labels.
- Ground: a `rect` over the whole frame in `bg`, on the lowest graphics track.
- **The dot, and anything that travels or grows:** give it its own item and draw it at the frame centre (`ellipse` centre `[500,500]`, `fill` and `stroke` `accent`, stroke 1). Place it with `positionXPermille`/`positionYPermille` keys (target − 500). Item scale then grows it about its own centre.
- A circle that needs a shadow is a `shape` (`ellipse`, `rx` = `ry` = `d/2`) if it must morph or draw on, else a `rect`: height `d`, width `d × 0.5625` (9:16: `d × 1.778`), `radiusPermille` `d/2`. Either takes `shadow` `{"color":"#0000001f","blurPermille":40,"offsetXPermille":0,"offsetYPermille":10}`.
- Timing: the look's `moveSeconds` 0.4 also shortens `motion_preset` `snap` (0.16 s), `wipe` (0.24 s), `morph` (0.15 s) and `drawBuild` (0.9 s). Pass `seconds` where a recipe gives it.
- A shot may carry a short heading top left: size 40 at box x 52, y 112; `9:16:` size 26 at x 70, y 90.

## 1. Carrier

The dot runs in with a fading trail and lands as the next subject. From 08 2–8 s; 10 48–52 s; 03 2 s.

- Layers, bottom up: ground; trail; dot; heading.
- Trail: its own item, a `rect` as tall as the dot that ends at the dot's centre: box x 100, y 456, width 400, height 88. `9:16:` x 0, y 465, width 500, height 70. `color` `#f6640999`, `texture` `{"kind":"linearGradient","colors":["#00000000","#f6640999"]}`; at full accent the dot gets lost in it.
- Dot: `r` 44; `9:16:` 35.
- Motion: f0–12 the dot's position x goes −560 → 0, `easeOut`; the trail takes the same keys, then fades out with `opacityPermille` 1000 → 0 over f12–20. Hold to f20.
- Out: the dot is the next shot's subject. Either grow it into that shot's disc (scale keys, 0.3 s) or go to recipe 6. Start the next shot with the dot where this one left it.
- Override when the scenes are meant to feel unrelated.

## 2. Big number

One huge value with a tiny unit, beside a white disc. From 08 17–21 s; 05 6 s.

- Layers: ground; disc (shadow); hub dot; bullet and label; value with its unit.
- Disc: `d` 600, box x 331, y 250, width 338. `9:16:` `d` 400, box x 144, y 200, width 711.
- Hub: accent `r` 20 at the disc centre (500, 550). `9:16:` `r` 16 at (500, 400).
- Label: size 48 at box x 718, y 415, width 270, `align` `left`, with an accent dot `r` 14 at (703, 445). `9:16:` size 30, centred box x 80, y 645, width 840; no bullet.
- Value: size 170 at box x 700, y 472, width 290, height 210, `left`. `9:16:` size 130, centred, y 685, height 170.
- Unit: the value layer's `suffix`, e.g. `{"text":" AM","sizePermille":280}`; it sits on the value's baseline, and the leading space is the gap.
- Optional: the value can count up as it builds, as the total in recipe 4 does.
- Motion: `build` disc and hub, then value, then label (gap 0.13 s); hold at least 1.5 s.
- Out: cut, or `morph` the disc into the next shape (a disc that must morph is a `shape`, keeping its `shadow`).
- **Statement card** (21 3–12 s; 02 9–14 s): no disc, one centred line of about 6 words, size 60, box x 80, y 460, width 840, height 90. `9:16:` size 48, y 440, height 180, two or three lines. `build`, hold, cut.
- Override when the items are equals (a list): use recipe 4.

## 3. Tape

A line across the lane bends: push, resist, release. From 08 31–34 s.

- Layers: ground; four thin lane lines; lane band; tape; value; dot.
- Lane lines: `surface`, stroke 3, full width at y 315, 470, 630, 790. `9:16:` y 390, 445, 555, 610.
- Lane band: `rect` in `surface`, x −500, y 470, width 1000, height 160, so it ends at the frame centre. `9:16:` y 445, height 110. It takes the dot's x keys, so it always ends under the dot.
- Tape: `line`, stroke `#c9c9c9`, width 4, the set-up `shadow`, `geometry` `[[700,-20],[700,500],[700,1020]]`, `morphTo` `[[660,-20],[822,500],[660,1020]]`. `9:16:` `[[700,-20],[700,500],[700,1020]]` to `[[620,-20],[880,500],[620,1020]]`.
- Dot: `r` 83. `9:16:` `r` 56.
- Value: size 165 at box x 120, y 455, width 330, height 200, `left`. `9:16:` size 84 at x 70, y 450, width 380, height 110.
- Keys, one easing for both so the tape tip stays on the dot (`easeOut`, f28 `easeIn`):

| Frame           | 0    | 8   | 20  | 28  | 40   | 46  |
| --------------- | ---- | --- | --- | --- | ---- | --- |
| Dot x, 16:9     | −80  | 653 | 760 | 735 | 775  | 560 |
| Dot x, 9:16     | −120 | 600 | 760 | 735 | 780  | 500 |
| `morphPermille` | 0    | 0   | 877 | 672 | 1000 | 0   |

(Dot x is where its centre sits: the position key is x − 500.) `build` the value from f12 so it arrives during the push.

- Out: the recoil at f40–46 carries straight into the next shot.
- Override when the moment has no resistance to show; a plain Carrier is clearer.

## 4. Marks in a row

One mark per period, sized by its value, ending in one total. From 08 11–15 s, 51–53 s.

- Layers: ground; heading; per mark (one item each): dot, value above, period label below; total; end dot.
- Mark `d` = 90 × value / largest (`9:16:` 70 × …). Marks under half the largest use `#f6640999`.
- 16:9: up to 12 in one row, centre x = 75 + 62 × index, y 555. Value size 30 at y 462; label size 22, `sub`, at y 640. Boxes 60 wide, centred on the mark.
- 9:16: up to 6 per row, centre x = 125 + 150 × index, rows at y 470 and 650. Value size 24 at centre y − 70; label size 18 at y + 46. Boxes 140 wide.
- Total: size 90 at box x 805, y 505, width 145, height 110, `left`, the unit as its `suffix` ("359" with `{"text":" HR","sizePermille":280}`), then an accent dot `r` 14 at (950, 565). `9:16:` size 110, centred, box x 80, y 250, height 140; no end dot.
- Motion: `build` the marks with `gapSeconds` 0.07, then the total.
- The total counts up: `text` `"{count}"`, `count` `{"from":100,"to":359}` (`decimals` 0 to 3; defaults to what `from` and `to` need), and `countPermille` keys on its item, 0 at the frame its `build` starts, `easeOut`, to 1000 at 24 frames later. Hold it at least 1 s after.
  - Set those keys before `motion_preset`: setting `keyframes` replaces the whole list.
  - Nothing around the number moves as it counts. New digits appear on its left, so give `from` as many digits as `to`, or the gap shows.
- Out: cut, or grow the largest mark (recipe 6).
- Override when there are fewer than 4 values: use Big number.

## 5. Lanes past the frame

A dark band too big to fit sweeps through; the subject stands beside it. From 08 23–27 s; 12 45 s.

- Layers: ground; sweep band; corner band; disc; its value; two-line note.
- Each band is one item: a `polygon` in `ink` (stroke 1) with two `line`s in `surface`, stroke 2. 45° edges.
- Sweep band (crosses the whole frame):
  - 16:9: `[[690,1100],[345,1100],[1076,-200],[1421,-200]]`; lines `[[500,1100],[1231,-200]]`, `[[600,1100],[1331,-200]]`.
  - 9:16: `[[200,1150],[-300,1050],[1500,38],[1500,419]]`; lines `[[-100,1080],[1500,180]]`, `[[50,1110],[1500,295]]`.
- Corner band (where it ends):
  - 16:9: `[[690,410],[583,220],[819,-200],[1033,-200]]`; lines `[[654,346],[961,-200]]`, `[[619,283],[890,-200]]`.
  - 9:16: `[[700,330],[540,240],[1056,-50],[1376,-50]]`; lines `[[647,300],[1269,-50]]`, `[[593,270],[1162,-50]]`.
- Disc: accent `ellipse` `r` 155 at (700, 590); value size 110 in `surface`, centred box x 612, y 525, width 176, height 135. `9:16:` `r` 120 at (500, 500); value size 88, box x 300, y 450, width 400, height 110.
- Note: size 48, weight 700, centred box x 130, y 610, width 400, height 130. `9:16:` size 36, box x 100, y 650, width 800, height 100.
- Sweep keys: position x −800 → 0 over f0–8 (`easeOut`), hold, then 0 → 700 over f10–20 (`easeIn`). `9:16:` −1000, 0, 1300.
- Corner keys: position x 700 at f0 (off frame), 225 at f14 → 0 at f22; position y −400 at f14 → 0 at f22; `easeOut`. `9:16:` x 1000, then 533 → 0; y −300 → 0.
- Then `build` disc, value and note with `delaySeconds` 0.6.
- Move the bands, don't `morph` one into the other: a long outline morphed into a short one twists.
- Out: the corner band's position x +400, y −700 over 0.3 s takes it off the top right; cut.
- Override when words must be read across the band's path.

## 6. Grow through

The dot grows until it is the next ground. From 02 8 s, 13 s; 03 2 s; 13 48 s.

- Layers: ground; the last shot's words, above centre (box y 340, `9:16:` 380) so the dot doesn't cover them; dot (top).
- Dot: `r` 44 (`9:16:` 35), at the frame centre, or move it there first.
- Motion: hold 0.3 s, then scale keys 1000 → 24000 (`9:16:` 17000) over f9–24, `easeInOut`. Set the dot item's `motionBlur` false for a hard edge.
- Next shot: starts on the covering frame with ground `accent` and one statement line in `surface`.
- Override when nothing in frame can honestly carry the change: cut.

## 7. Round photo

A person or place in a circle, by the heading or as the subject. From 08.

- Layer: a `shape` (`ellipse`, `rx` = `ry`), `texture` `{"kind":"image","assetId":"…","fit":"cover"}`, stroke `surface` 8 (`9:16:` 5), the set-up `shadow`. The picture fills the circle once, centred and never stretched.
- By the heading: `r` 50 at (80, 135); heading size 40 at box x 122, y 112. `9:16:` `r` 36 at (130, 110); size 26 at x 215, y 94.
- As the subject: `r` 260 at (300, 560); line size 72 at box x 500, y 480, width 440, height 160, `left`. `9:16:` `r` 190 at (500, 400); size 52, centred, box x 80, y 640, width 840, height 140.
- The middle of the picture shows, so pick or crop one with the face near its centre.
- To grow or move it, draw it at the frame centre in its own item, like the dot.
- Motion: `build` the photo, then its words (gap 0.13 s).
- Override when the picture's edges matter: use an image item, uncropped.
