import { expect, test } from "bun:test";
import { projectSchema } from "./index";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const withPlan = (plan?: unknown) => ({
  id: id(99),
  name: "Demo",
  assets: [],
  sequences: [
    {
      id: id(10),
      name: "Main",
      rate: { numerator: 30, denominator: 1 },
      width: 1920,
      height: 1080,
      audioSampleRate: 48_000,
      tracks: [],
      ...(plan === undefined ? {} : { plan }),
    },
  ],
  activeSequenceId: id(10),
});
const part = { startFrame: 0, endFrame: 90, energy: 0.7, mood: -0.4, tension: 0.6 };
const plan = { leads: "voice", parts: [part] };

test("a project without a plan parses unchanged", () => {
  const parsed = projectSchema.parse(withPlan());
  expect(parsed as unknown).toEqual(withPlan());
  expect(parsed.sequences[0]).not.toHaveProperty("plan");
});

test("good plans are kept as given", () => {
  for (const good of [
    plan,
    { leads: "picture", parts: [] },
    { ...plan, leads: "song", key: { tonic: "F#", mode: "major" }, tempoBpm: 92.5 },
    {
      ...plan,
      parts: [
        { ...part, energy: 0, mood: -1, tension: 1, note: "hook" },
        { ...part, startFrame: 90, endFrame: 91 },
        { ...part, startFrame: 200, endFrame: 300 },
      ],
    },
  ])
    expect(projectSchema.parse(withPlan(good)) as unknown).toEqual(withPlan(good));
});

test("bad values are refused", () => {
  const parts = (...changes: object[]) => ({
    ...plan,
    parts: changes.map((c) => ({ ...part, ...c })),
  });
  const later = { startFrame: 90, endFrame: 120 };
  for (const bad of [
    parts({ energy: 1.5 }),
    parts({ mood: -2 }),
    parts({ tension: -0.1 }),
    parts({ note: "x".repeat(201) }),
    parts({ startFrame: 90 }),
    parts({ startFrame: 1.5 }),
    parts({ colour: "red" }),
    parts({}, { ...later, startFrame: 89 }),
    parts(later, {}),
    { parts: [part] },
    { ...plan, leads: "logo" },
    { ...plan, key: { tonic: "H", mode: "minor" } },
    { ...plan, tempoBpm: 0 },
    { ...plan, mood: 0 },
    null,
  ])
    expect([bad, projectSchema.safeParse(withPlan(bad)).success]).toEqual([bad, false]);
});
