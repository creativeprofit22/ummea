# Reference motion: measuring shapes, outlines and camera (LOOK-R3)

Decision research (`/steroids`, then `/research2` decision mode), 2026-12-18, at eef69a5. All
numbers come from git-ignored scratch scripts in `.gg/scratch/look-r3/` (Bun + TypeScript, reusing
`kmeansLab`, `samplePixels`, `rgbToLab` from `apps/desktop/src/bun/reference.ts`) on the three
`.gg/uploads/` references, decoded by the pinned FFmpeg 8.1.2 (7.1 for the cross-build check).
**No generative or neural model is used anywhere**: no RAFT, no PyTorch, no learned weights. Every
pass is colour clustering, flood fill, sums of absolute differences, least squares or FFmpeg filters.

## Decisions

**(a) Flat-colour shapes: colour regions + connected components.** Label each frame with the
shot's swatches (a 5-bit RGB lookup to the nearest k-means swatch), flood-fill 4-connected
regions, keep box, centroid and area per region, link regions frame to frame by nearest centroid.

- Template dot ring (28.3-29.6 s, 480x270, 39 frames): big dot path tracked every frame; a box
  drawn on frame 30 hugs the dot by eye (within about 1 px). Openreel-style block matching from the
  same start drifts off it: mean 3.04 px, max 5.54 px from the region centroid.
- Scale comes for free: the centre dot grows from 35 to 192 px² while its centroid holds within
  0.04 px (std). The LoL bracket mark (0.45-1.0 s) shrinks from 60 to 18 px wide; block matching
  only reports a shift, so it cannot see either.
- Held frames jitter 0.21 px (regions) vs 0 (block matching, whole pixels only).
- Cost: 0.56-0.77 ms per frame for every region, against 2.4-2.8 ms per tracked point.
- The LoL "wall scroll" (2.0-2.3 s) is really element motion: at 960x540 the centre LOL letters
  drift down 3.9-4.6 px and grow from 218-219 to 222-224 px tall. Regions measure it; a camera fit
  does not.

**(b) Camera moves on footage: `vidstabdetect` local fields, fitted in TypeScript.** Run
`scale=480:-2,vidstabdetect=fileformat=1` (ascii `LM dx dy x y …` per field), negate the vectors
(they are camera motion; a synthetic crop moving content by -2,-3 px reads +2,+3), then fit shift +
zoom + rotation by trimmed least squares.

- LoL wall: zoom 1.0000, shift -0.71,-1.41 px; grid block matching 0.9978, 0.86,-2.3. Hand check
  (letter edges in full-res columns): rows move toward each other (centre row down about 8-9 px, bottom row up
  about 12 px), so there is no single camera move and both fits rightly read about zero.
- WEBTOON 7.4-8.4 s (parallax shot): vidstab zoom 0.9828, shift 0.23,8.53; per-frame block matching
  0.9821, -0.13,7.18. A grid check frame 0 vs 29 shows layers moving differently (sign down about
  10 px, head down about 15 px), so one transform is the dominant layer only.
- Speed: vidstab 88-110 ms for 1 s of 360p and 236-318 ms for 0.3 s of 1080p, decode included;
  TypeScript block matching 56-93 ms per frame step without decode.
- `mestimate` is out: its vectors are frame side data that the FFmpeg CLI cannot print (ffprobe
  lists only "Motion vectors" as a type).

**(c) Exact outlines: marching squares + closed RDP (morphicons style), IoU-scored (pixel2motion
style).** Signed field = Lab distance to the shape's swatch minus distance to the nearest other
swatch, crossings linearly interpolated, simplified at **1 px**, then mapped to permille ints.

- At 1 px the LoL bracket arrows need 10-11 points (IoU 0.993-0.995), the corners 9-10 (0.977-0.979),
  a 60 px dot 20 points (0.974), against 40 points for a binary pixel-edge trace at similar IoU.
- Cost: 0.2-7.7 ms per shape (field + trace + simplify); 74 ms for a 420 px disc.
- **Schema limit:** rounding to permille (1.92 px wide, 1.08 px tall at 1080p) drops IoU to
  0.95-0.97 on 40-72 px shapes and 0.88-0.91 on 15 px dots. Holes are not representable in one
  polygon (template disc: 5 loops, outer-only IoU 0.89); stack a second shape. A later phase must
  decide finer point units or holes before outlines match exactly.

## Numbers (scratch outputs `out-*.txt`)

| Check           | Chosen              | Other              |
| --------------- | ------------------- | ------------------ |
| Dot path vs box | on the dot          | 3.04 px mean off   |
| Still jitter    | 0.04-0.21 px        | 0 px               |
| LoL mark scale  | 60→18 px            | none               |
| LoL wall camera | 1.0000, -0.71,-1.41 | 0.9978, 0.86,-2.3  |
| WEBTOON camera  | 0.9828, 0.23,8.53   | 0.9821, -0.13,7.18 |
| Arrow, 1 px     | 10 pts, IoU 0.993   | 10 pts, 0.992      |
| Dot, 1 px       | 20 pts, IoU 0.974   | 40 pts, 0.984      |

Chosen = regions, vidstab (zoom, shift px), subpixel trace; other = block matching, binary trace.

## FFmpeg builds and CI

Pinned 7.1 and 8.1.2 both list `vidstabdetect`, `mestimate`, `bbox`, `cropdetect` and show
`--enable-libvidstab`. Ubuntu `libavfilter9` (noble, 6.1.1) and `libavfilter11` (resolute, 8.0.1)
both depend on `libvidstab1.1` ([noble](https://packages.ubuntu.com/noble/libavfilter9),
[resolute](https://packages.ubuntu.com/resolute/libavfilter11)). Not version-stable: the trf text
differs between builds, and `fileformat` exists only when FFmpeg is built against a vid.stab that
defines `LIBVIDSTAB_FILE_FORMAT_VERSION` (FFmpeg `vf_vidstabdetect.c`); default is binary `TRF1`.
On both shots the 7.1 and 8.1.2 fitted totals were equal. Tests must assert on fitted values with a
tolerance, never on trf text.

## Budget (`bench run`, as printed, 2026-12-18)

`.gg/bench/reference.json`: "No clear answer: reference is between 22% higher and 2.6% lower on
referenceMs than ffmpeg-pass (not sure)." reference 2.7 s, ffmpeg-pass 2.53 s.

Scratch `.gg/scratch/look-r3/passes.json` on the same 60 s clip: "c-outline-per-shot is 73–232%
higher on referenceMs than reference (sure)." Medians: reference 2.74 s, a-regions-30fps 5.14 s
(every frame, 480x270), b-vidstab-480 3.32 s (every frame), c-outline-per-shot 6.35 s (one 1080p
frame per shot, 20 shapes each).

Fit rule: a pass fits if reference + pass stays within 2x the reference reading, so each pass must
be at most about 2.7 s on 60 s. None does on a whole clip, so all three are **on demand per shot**,
not always on. Per shot they are small: about 0.8 ms per frame for (a), about 0.1 s per second of
footage for (b), 0.2-74 ms per shape for (c).

## Licences (`gh api repos/…/license`)

- MIT: Augani/openreel-video (compared), guillermolg00/morphicons (tracing), nolangz/pixel2motion
  (IoU score), sxzhang25/MotionVectorization-ProgramTransformation (method only: needs RAFT/PyTorch).
- Ideas only: Microck/openvector (AGPL-3.0), remotion-dev/remotion (NOASSERTION).

## Where good projects disagree

- Outline: subpixel marching squares (morphicons) needs half the points on curves; a pixel-edge
  trace (pixel2motion) wins on hard pixel art and exact pixel masks.
- Shape fit: trace + simplify is fast with no deps; fitting curves by re-rendering (openvector
  `curve_coverage.rs`) wins only when an exact match matters more than time.

Pattern card that applied: measure-against-a-reference (IoU of the re-rendered polygon is the score).

## Sources

- [openreel `motion-optical-flow.ts` L1-151](https://github.com/Augani/openreel-video/blob/d2b96d6e/packages/core/src/motion/motion-optical-flow.ts#L1-L151) (inspected)
- [morphicons `src/core`](https://github.com/guillermolg00/morphicons/tree/8c3e3c7c/src/core); `src/region/index.ts` `trace`, `rdp`, `simplify` (inspected)
- [pixel2motion `raster_logo_trace.py` L49-260](https://github.com/nolangz/pixel2motion/blob/79e1304f/scripts/raster_logo_trace.py#L49-L260) (inspected)
- [MotionVectorization `utils.py` L324-703](https://github.com/sxzhang25/MotionVectorization-ProgramTransformation/blob/8d921892/motion_vectorization/utils.py#L324-L703) (method only, not reviewed)
- [openvector `contours.rs`](https://github.com/Microck/openvector/tree/267e8ccc/rust/crates/openvector/src) (skimmed)

## Cuts between scenes that look alike (CUT-1, 2026-12-29)

`reference-cuts.ts` adds hard cuts to both finders (`measureReference`, `analyseVideo`). It reads every source frame at
80x45 grey from the same decode, cuts it into 5 px blocks and looks for each detailed block in the next frame, both
ways. Few found again, with the frames either side matching well, is a cut. A flash (old picture back within 0.25 s),
a slide (one shift explains the picture) and drawings held a few frames each are not.

The three cuts it was built for, on clip 21: `screen` f103 and f127, `ring` f53, all found on the exact frame.

New marks on the 21 kept clips, every one looked at: **68 real, 12 false, 7 unclear** (a subject swapped in place, or a
shape carried across). "Before → after" counts all cuts; early `findGradual` marks near a new cut drop out.

| Clip | `draft_look` | Measure tool | New, real (s)                                                                                                              | New, false (s)      | New, unclear (s)    |
| ---- | ------------ | ------------ | -------------------------------------------------------------------------------------------------------------------------- | ------------------- | ------------------- |
| 01   | 14 → 16      | 14 → 15      | 13.97, 20.70, 21.10                                                                                                        | –                   | –                   |
| 02   | 31 → 31      | 36 → 37      | 46.03                                                                                                                      | –                   | –                   |
| 03   | 7 → 7        | 15 → 15      | –                                                                                                                          | –                   | –                   |
| 04   | 51 → 55      | 66 → 68      | 48.77                                                                                                                      | 7.97, 9.73          | 30.03, 35.00, 36.07 |
| 05   | 43 → 46      | 45 → 46      | 7.24, 9.00, 30.36, 30.76, 33.08                                                                                            | –                   | –                   |
| 06   | 6 → 14       | 6 → 14       | 21.38, 22.62, 35.04, 35.83, 36.62, 37.38, 38.17, 40.04, 40.88, 43.00                                                       | –                   | –                   |
| 07   | 3 → 3        | 3 → 3        | –                                                                                                                          | –                   | –                   |
| 08   | 0 → 3        | 1 → 4        | –                                                                                                                          | –                   | 5.96, 27.79, 47.29  |
| 09   | 25 → 29      | 39 → 42      | 2.80, 11.08, 13.60, 21.00, 22.76, 39.40                                                                                    | 10.76               | –                   |
| 10   | 29 → 30      | 88 → 91      | 40.81                                                                                                                      | 23.19, 28.26, 41.07 | –                   |
| 11   | 35 → 41      | 38 → 43      | 4.46, 5.00, 8.75, 9.38, 12.92, 20.50, 26.83, 33.96                                                                         | 33.46               | –                   |
| 12   | 59 → 59      | 61 → 61      | –                                                                                                                          | –                   | –                   |
| 13   | 31 → 31      | 37 → 38      | 26.50                                                                                                                      | 21.92, 36.25        | –                   |
| 14   | 5 → 5        | 5 → 5        | –                                                                                                                          | –                   | –                   |
| 15   | 14 → 15      | 17 → 18      | 17.85, 25.83                                                                                                               | –                   | –                   |
| 16   | 5 → 8        | 5 → 10       | 6.10, 11.27, 17.43, 20.40, 22.13, 29.30                                                                                    | –                   | 46.43               |
| 17   | 41 → 41      | 54 → 54      | –                                                                                                                          | –                   | –                   |
| 18   | 2 → 3        | 2 → 3        | –                                                                                                                          | 7.96                | –                   |
| 19   | 18 → 21      | 19 → 21      | 5.97, 17.05, 22.19, 26.29, 27.29, 28.59                                                                                    | –                   | –                   |
| 20   | 7 → 7        | 14 → 15      | –                                                                                                                          | 7.62                | –                   |
| 21   | 17 → 30      | 19 → 32      | 2.07, 8.74, 20.75, 21.55, 24.36, 26.69, 30.36, 33.10, 48.08, 54.72, 55.92, 56.82, 57.99, 59.12, 60.49, 61.46, 63.56, 66.60 | 49.12               | –                   |

- Clip 20 (no cuts): `draft_look` as before; the measure tool has one more false mark, one over the aim.
- **Not blind:** the main rule was set on 21, 20, 04 and 09, then run once on the rest. Made-up scenes then showed it
  missed too much, so a second rule was added after all clips had been seen. It added 3 marks: 1 real, 1 false, 1 unclear.
- **Still missed:** two scenes in the same style and size, such as one page of small text to another. Blocks match by
  chance and it stays quiet: 0 of 30 made-up cases. Fine marks to bold shapes: 16 of 30 still, 28 of 30 moving.
- Processor and graphics card shrink frames differently, so borderline cuts can differ: 28 against 30 on clip 21, 53
  against 55 on 04. Before this, their cuts agreed on both.
- Tried and dropped: a search twice as wide found chance matches and lost `screen` f127.
- Sources over 20 minutes skip it, with a log line.
