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
- Timing: the look's `moveSeconds` 0.4 also shortens `motion_preset` `snap` (0.16 s), `wipe` (0.24 s), `morph` (0.15 s), `drawBuild` (0.9 s), `leave` and `windUp` (0.3 s each). Pass `seconds` where a recipe gives it.
- A shot may carry a short heading top left: size 40 at box x 52, y 112; `9:16:` size 26 at x 70, y 90.

## 1. Carrier

The dot runs in with a fading trail and lands as the next subject. From 08 2–8 s; 10 48–52 s; 03 2 s.

- Layers, bottom up: ground; trail; dot; heading.
- Trail: its own item, a `rect` as tall as the dot that ends at the dot's centre: box x 100, y 456, width 400, height 88. `9:16:` x 0, y 465, width 500, height 70. `color` `#fc600099`, `texture` `{"kind":"linearGradient","colors":["#00000000","#fc600099"]}`; at full accent the dot gets lost in it.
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

Sheets of paper fold round the dot as it pushes: resist, slip back, snap forward, release. From 08 31–34 s.

- The depth is ground-coloured shapes with soft shadows, not lines. Nothing rests: between snaps everything keeps drifting.
- Layers, bottom up, one item each: ground; back, middle and front sheet; outer lane lines; inner lane lines; band; value; dot. Set `motionBlur` false on all of them.
- Sheet: `polygon`, `fill` and `stroke` `bg`, stroke 0.5, `morphMatch: "points"`, `shadow` `{"color":"#00000024","blurPermille":42,"offsetXPermille":8,"offsetYPermille":18}` (`9:16:` blur 24, y offset 10). All three share one shape; its flat tip hides behind the dot.
  - 16:9, `geometry` to `morphTo`: `[[700,-20],[700,494],[700,606],[700,1020],[-500,1020],[-500,-20]]` to `[[185,-20],[650,494],[650,606],[277,1020],[-500,1020],[-500,-20]]`.
  - 9:16: `[[700,-20],[700,469],[700,531],[700,1020],[-500,1020],[-500,-20]]` to `[[-39,-20],[656,469],[656,531],[-39,1020],[-500,1020],[-500,-20]]`.
- Lane lines: `rect`s in `surface`, box x −1000, width 2000, height 6; outer pair y 315 and 790, inner pair y 470 and 630. `9:16:` height 3; y 390 and 610, 445 and 555.
- Band: `rect` in `surface`, box x −180, y 470, width 680, height 160, `texture` `{"kind":"linearGradient","colors":["#ffffff00","#ffffffd0","#ffffff"]}`, so it fades out behind the dot. `9:16:` y 445, height 110.
- Dot: `r` 83, centre y 550. `9:16:` `r` 56, y 500.
- Value: size 165, weight 900, at box x 136, y 479, width 330, height 200, `left`. `9:16:` size 84 at x 70, y 462, width 380, height 110.
- Keys, the same frames and easing for every item so the sheets stay on the dot. `easeOut` from f0, f24 and f39; no easing on the rest. Each sheet cell is its tip x / `morphPermille`:

| Frame | Dot x | Front       | Middle      | Back        |
| ----- | ----- | ----------- | ----------- | ----------- |
| 0     | 527   | 1060 / 0    | 1060 / 0    | 1060 / 0    |
| 6     | 704   | 713 / 20    | 1060 / 0    | 1060 / 0    |
| 8     | 711   | 734 / 115   | 996 / 0     | 1060 / 0    |
| 14    | 696   | 732 / 390   | 839 / 0     | 1060 / 0    |
| 23    | 649   | 695 / 505   | 721 / 0     | 840 / 0     |
| 24    | 701   | 757 / 630   | 723 / 55    | 825 / 0     |
| 29    | 721   | 785 / 725   | 751 / 165   | 785 / 0     |
| 38    | 704   | 771 / 755   | 738 / 200   | 753 / 0     |
| 39    | 744   | 816 / 840   | 782 / 280   | 771 / 90    |
| 44    | 757   | 829 / 880   | 797 / 325   | 795 / 170   |
| 58    | 755   | 833 / 910   | 798 / 350   | 798 / 195   |
| 60    | 863   | 960 / 1000  | 930 / 600   | 930 / 500   |
| 64    | 743   | 1400 / 1000 | 1400 / 1000 | 1400 / 1000 |

- Position keys: dot and band x − 500; sheet tip x − 700; lane lines front tip x − 1000 − front morph × 0.212 (outer) or 0.072 (inner), `9:16:` 0.156 or 0.078, so they end at the front sheet's edge.
- Release: `opacityPermille` 1000 → 0 on the middle and back sheets over f58–64, on the front sheet over f60–64; the lane lines end at f64. The dot and band go on to x 503 at f71, 485 at f74, 625 at f80.
- Value: its item starts at f24, on the first snap, and rides out from the dot: position x 177, 51 at 6 frames later, 0 at 34, −560 at 38 (`easeOut`, `easeOut`, `easeIn`).
- Longer or shorter: keep each snap to one frame and stretch the drifts between them. Fewer sheets for a smaller moment.
- Out: the dot is still moving at the end; carry it straight into the next shot.
- Override when the moment has no resistance to show; a plain Carrier is clearer.

## 4. Marks in a row

One mark per period, sized by its value, ending in one total. From 08 11–15 s, 51–53 s.

- Layers: ground; heading; per mark (one item each): dot, value above, period label below; total; end dot.
- Mark `d` = 90 × value / largest (`9:16:` 70 × …). Marks under half the largest use `#fc600099`.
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

A dark band too big to fit sweeps in, then pulls into the corner; the subject stands beside it. From 08 23–27 s; 12 45 s.

- Layers: ground; band; disc; its value; two-line note.
- Band: one item, a `polygon` in `#363636` (stroke 1) under two `line`s in `surface`, stroke 2. Each of the three has `geometry`, `morphTo` and `morphMatch: "points"`, so every corner goes straight to its partner and the edges stay at 45°. Keep the points in this order.
  - 16:9, `geometry` to `morphTo`:
    - Band: `[[690,1100],[345,1100],[1076,-200],[1421,-200]]` to `[[690,410],[583,220],[819,-200],[1033,-200]]`.
    - Left line: `[[460,1100],[1191,-200]]` to `[[619,283],[890,-200]]`.
    - Right line: `[[575,1100],[1306,-200]]` to `[[654,346],[961,-200]]`.
  - 9:16:
    - Band: `[[200,1150],[-300,1050],[1500,38],[1500,419]]` to `[[700,330],[540,240],[1056,-50],[1376,-50]]`.
    - Left line: `[[-133,1083],[1500,165]]` to `[[593,270],[1162,-50]]`.
    - Right line: `[[33,1117],[1500,292]]` to `[[647,300],[1269,-50]]`.
- Disc: accent `ellipse` `r` 155 at (700, 590); value size 110 in `surface`, centred box x 612, y 525, width 176, height 135. `9:16:` `r` 120 at (500, 500); value size 88, box x 300, y 450, width 400, height 110.
- Note: size 48, weight 700, centred box x 130, y 610, width 400, height 130. `9:16:` size 36, box x 100, y 650, width 800, height 100.
- Band keys: position x −800 → 0 over f0–8 (`easeOut`; `9:16:` from −1000), hold, then `morphPermille` 0 → 1000 over f10–22 (`easeInOut`).
- Then `build` disc, value and note with `delaySeconds` 0.7, so the disc starts once the band has cleared it.
- Out: the band's position x +400, y −700 over 0.3 s takes it off the top right; cut.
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
