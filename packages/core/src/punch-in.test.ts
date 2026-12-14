import { expect, test } from "bun:test";
import { applyCommands, punchInCommands, type Project, type Sequence } from "./index";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 30, rateDenominator: 1 });
const transform = {
  positionXPermille: 0,
  positionYPermille: 0,
  scaleXPermille: 1_000,
  scaleYPermille: 1_000,
  rotationMilliDegrees: 0,
  opacityPermille: 1_000,
};
const TRACK = id(20);
const project: Project = {
  id: id(99),
  name: "P",
  assets: [
    { id: id(1), name: "clip", path: "C:/m/clip.mp4", media: "video" },
    { id: id(2), name: "still", path: "C:/m/still.png", media: "image" },
  ],
  sequences: [
    {
      id: id(10),
      name: "S",
      rate: { numerator: 30, denominator: 1 },
      width: 1080,
      height: 1920,
      audioSampleRate: 48_000,
      tracks: [
        {
          id: TRACK,
          kind: "video",
          items: [
            {
              id: id(30),
              kind: "video",
              range: { in: t(0), out: t(120) },
              source: { kind: "asset", assetId: id(1) },
              sourceIn: t(0),
              transform: { ...transform, scaleYPermille: 1_200 },
              gainMilliDecibels: 0,
              keyframes: [
                { property: "positionXPermille", frame: 0, value: 0 },
                { property: "scaleXPermille", frame: 0, value: 900 },
              ],
            },
            {
              id: id(31),
              kind: "image",
              range: { in: t(120), out: t(150) },
              assetId: id(2),
              transform,
            },
          ],
        },
      ],
    },
  ],
  activeSequenceId: id(10),
};
const sequence = project.sequences[0]!;
const keysOf = (commands: ReturnType<typeof punchInCommands>, n = 0) =>
  (commands[n] as { value: { property: string; frame: number; value: number; easing?: string }[] })
    .value;

test("alternating segments zoom 1.1x with instant steps(1) switches, other keys kept", () => {
  const commands = punchInCommands(sequence, TRACK, [60, 30, 90, 30]);
  expect(commands).toHaveLength(2); // the image (120-150) sits in the last zoomed segment
  expect(commands[0]).toMatchObject({ type: "setProperty", target: "item", id: id(30) });
  expect(keysOf(commands)).toEqual([
    { property: "positionXPermille", frame: 0, value: 0 },
    { property: "scaleXPermille", frame: 0, value: 1_000, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 30, value: 1_100, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 60, value: 1_000, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 90, value: 1_100, easing: "steps(1)" },
    { property: "scaleYPermille", frame: 0, value: 1_200, easing: "steps(1)" },
    { property: "scaleYPermille", frame: 30, value: 1_320, easing: "steps(1)" },
    { property: "scaleYPermille", frame: 60, value: 1_200, easing: "steps(1)" },
    { property: "scaleYPermille", frame: 90, value: 1_320, easing: "steps(1)" },
  ]);
});

test("a ramp eases from the cut, then holds the zoom", () => {
  const commands = punchInCommands(sequence, TRACK, [30, 60], {
    rampFrames: 6,
    easing: "snappy",
    zoomPermille: 1_250,
  });
  // The image (120-150) sits in an unzoomed segment, so it gets no command.
  expect(commands).toHaveLength(1);
  expect(keysOf(commands).filter((k) => k.property === "scaleXPermille")).toEqual([
    { property: "scaleXPermille", frame: 30, value: 1_000, easing: "snappy" },
    { property: "scaleXPermille", frame: 36, value: 1_250, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 60, value: 1_000, easing: "steps(1)" },
  ]);
});

test("zoom clamps to 1-2x and segments under 0.1 s are skipped", () => {
  const big = punchInCommands(sequence, TRACK, [30, 60], { zoomPermille: 5_000 });
  expect(keysOf(big).find((k) => k.frame === 30)!.value).toBe(2_000);
  expect(punchInCommands(sequence, TRACK, [30, 60], { zoomPermille: 500 })).toEqual([]);
  expect(punchInCommands(sequence, TRACK, [30, 32])).toEqual([]);
  expect(punchInCommands(sequence, TRACK, [30, 33])).toHaveLength(1);
});

test("a zoom reaching into the image keys it from its own start", () => {
  const commands = punchInCommands(sequence, TRACK, [100]);
  expect(commands.map((c) => (c as { id: string }).id)).toEqual([id(30), id(31)]);
  expect(keysOf(commands, 1).filter((k) => k.property === "scaleXPermille")).toEqual([
    { property: "scaleXPermille", frame: 0, value: 1_100, easing: "steps(1)" },
  ]);
});

test("commands apply through applyCommands and one inverse restores the project", () => {
  const commands = punchInCommands(sequence, TRACK, [30, 60, 100], { rampFrames: 6 });
  const applied = applyCommands(project, commands);
  const item = applied.project.sequences[0]!.tracks[0]!.items[0]!;
  expect(item.kind === "video" && item.keyframes?.length).toBe(11);
  expect(applyCommands(applied.project, applied.inverse).project).toEqual(project);
  expect(() => punchInCommands(sequence, id(77), [30])).toThrow("does not exist");
});

test("no cuts, no commands", () => {
  const s: Sequence = sequence;
  expect(punchInCommands(s, TRACK, [])).toEqual([]);
});

test("a non-finite zoom or a fractional or negative ramp is rejected up front", () => {
  for (const zoomPermille of [Number.NaN, Number.POSITIVE_INFINITY])
    expect(() => punchInCommands(sequence, TRACK, [30, 60], { zoomPermille })).toThrow(
      "zoomPermille must be a finite number",
    );
  for (const rampFrames of [2.5, -1])
    expect(() => punchInCommands(sequence, TRACK, [30, 60], { rampFrames })).toThrow(
      "rampFrames must be a whole number",
    );
});

test("a zoom entering an item from an earlier cut holds instead of ramping there", () => {
  const commands = punchInCommands(sequence, TRACK, [100], { rampFrames: 6 });
  const scaleX = (n: number) => keysOf(commands, n).filter((k) => k.property === "scaleXPermille");
  expect(scaleX(0)).toEqual([
    { property: "scaleXPermille", frame: 100, value: 1_000, easing: "easeOut" },
    { property: "scaleXPermille", frame: 106, value: 1_100, easing: "steps(1)" },
  ]);
  expect(scaleX(1)).toEqual([
    { property: "scaleXPermille", frame: 0, value: 1_100, easing: "steps(1)" },
  ]);
});

test("a ramp longer than its segment stops one frame short of the next cut", () => {
  const commands = punchInCommands(sequence, TRACK, [30, 34], { rampFrames: 10 });
  expect(keysOf(commands).filter((k) => k.property === "scaleXPermille")).toEqual([
    { property: "scaleXPermille", frame: 30, value: 1_000, easing: "easeOut" },
    { property: "scaleXPermille", frame: 33, value: 1_100, easing: "steps(1)" },
    { property: "scaleXPermille", frame: 34, value: 1_000, easing: "steps(1)" },
  ]);
});

test("items that are not video or images get no punch-in", () => {
  const graphics: Sequence["tracks"][number]["items"][number] = {
    id: id(32),
    kind: "graphics",
    range: { in: t(150), out: t(180) },
    transform,
    layers: [],
  };
  const track = sequence.tracks[0]!;
  const s: Sequence = { ...sequence, tracks: [{ ...track, items: [...track.items, graphics] }] };
  const ids = punchInCommands(s, TRACK, [100]).map((c) => (c as { id: string }).id);
  expect(ids).toEqual([id(30), id(31)]);
});
