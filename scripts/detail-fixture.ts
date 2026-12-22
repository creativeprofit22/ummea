// BENCH-6 fixture: shot 8 of the LOOK-22 rebuild, its clean export (the reference), and the same
// project with four planted misses, plus truth.json. Frozen before the first measured run.
// Writes to .gg/runs/bench-6/; the clean shot is committed as detail-fixture.json.
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { RUN_DIR } from "./detail-score";

// Loaded by path, as agent-bench does: scripts/ doesn't typecheck desktop code.
type Tool = {
  name: string;
  parameters: { parse(input: unknown): unknown };
  execute(input: unknown, ctx: { signal: AbortSignal }): unknown;
};
const load = <T>(path: string) => import(resolve(import.meta.dir, "..", path)) as Promise<T>;
const { openJournal } = await load<{
  openJournal(path: string): {
    createProject(project: unknown, folder: string): unknown;
    close(): void;
  };
}>("apps/desktop/src/bun/journal.ts");
const { createVideoTools } = await load<{
  createVideoTools(ctx: Record<string, unknown>): Tool[];
}>("apps/desktop/src/bun/video-tools.ts");

const ROOT = resolve(import.meta.dir, "..");
const num = (n: string) => `00000000-0000-4000-8000-${n.padStart(12, "0")}`;

type Key = { property: string; frame: number; value: number; easing?: string };
type Item = { id: string; range: any; keyframes?: Key[] };

const item = (p: any, n: string): Item => {
  const found = p.sequences[0].tracks
    .flatMap((t: any) => t.items)
    .find((i: any) => i.id === num(n));
  if (!found) throw new Error(`no item ${n}`);
  return found;
};

// Carries the overshoot the draft will lose: the tilted cyan ellipse springs past its stop.
const clean = JSON.parse(readFileSync(join(import.meta.dir, "detail-fixture.json"), "utf8"));
const BACK_OUT = "cubicBezier(0.34,1.56,0.64,1)";

const planted = structuredClone(clean);
planted.id = num("8002");
// 1: the triangle no longer spins.
const triangle = item(planted, "132");
triangle.keyframes = triangle.keyframes!.filter((k) => k.property !== "rotationMilliDegrees");
// 2: the cyan quad enters 1 s late, on the same path.
const quad = item(planted, "131");
quad.range.in.value = 30;
quad.keyframes = quad.keyframes!.flatMap((k) => {
  if (k.property === "drawPermille") return [k];
  const end = quad.keyframes!.find((x) => x.property === k.property && x.frame === 194)!;
  if (k.frame === 194) return [{ ...k, frame: 164 }];
  return [{ ...k, value: Math.round((end.value * 30) / 194) }];
});
// 3: the overshoot is linear.
for (const k of item(planted, "130").keyframes!) if (k.easing === BACK_OUT) k.easing = "linear";
// 4: the bottom red dotted ellipse is gone.
for (const t of planted.sequences[0].tracks)
  t.items = t.items.filter((i: any) => i.id !== num("134"));

mkdirSync(RUN_DIR, { recursive: true });
writeFileSync(join(RUN_DIR, "clean.json"), JSON.stringify(clean, null, 1));
writeFileSync(join(RUN_DIR, "planted.json"), JSON.stringify(planted, null, 1));

// Where each planted miss is on screen (percent), sampled from the reference keyframes.
const at = (p: any, n: string, frame: number, property: string, base: number): number => {
  const i = item(p, n);
  const keys = i.keyframes!.filter((k) => k.property === property);
  if (!keys.length) return base;
  const f = frame - i.range.in.value;
  const b = keys.findIndex((k) => k.frame >= f);
  if (b === 0) return keys[0]!.value;
  if (b < 0) return keys.at(-1)!.value;
  const [u, v] = [keys[b - 1]!, keys[b]!];
  return u.value + ((v.value - u.value) * (f - u.frame)) / (v.frame - u.frame);
};
const sample = (from: number, to: number, point: (frame: number) => [number, number]) =>
  Array.from({ length: Math.floor((to - from) / 6) + 1 }, (_, i) =>
    point(from + i * 6).map((v) => Math.round(v * 10) / 10),
  );
// The triangle's item rotation turns about the frame centre, so without it the shape also stays put.
const orbit = (frame: number): [number, number] => {
  const a = (at(clean, "132", frame, "rotationMilliDegrees", 0) / 1000 / 180) * Math.PI;
  const [x, y] = [0.22 * 1920 - 960, 0.82 * 1080 - 540];
  return [
    (960 + x * Math.cos(a) - y * Math.sin(a)) / 19.2,
    (540 + x * Math.sin(a) + y * Math.cos(a)) / 10.8,
  ];
};
const moved =
  (n: string, cx: number, cy: number) =>
  (frame: number): [number, number] => [
    cx + at(clean, n, frame, "positionXPermille", 0) / 10,
    cy + at(clean, n, frame, "positionYPermille", 0) / 10,
  ];
const misses = [
  {
    id: "spin",
    kinds: ["rotation", "travel"],
    fromS: 0,
    toS: 6.5,
    path: [[22, 82], ...sample(0, 194, orbit)],
  },
  { id: "late", kinds: ["late"], fromS: 0, toS: 1, path: sample(0, 36, moved("131", 72, 55)) },
  {
    id: "overshoot",
    kinds: ["easing"],
    fromS: 71 / 30,
    toS: 107 / 30,
    path: sample(71, 107, moved("130", 81, 33)),
  },
  // Its top edge enters the frame at 0.6 s.
  {
    id: "ellipse",
    kinds: ["missing"],
    fromS: 0.6,
    toS: 6.5,
    path: sample(19, 194, moved("134", 45, 88)),
  },
];
writeFileSync(join(RUN_DIR, "truth.json"), JSON.stringify({ misses }));

async function render(p: any, name: string) {
  const work = join(RUN_DIR, "work", name);
  rmSync(work, { recursive: true, force: true });
  const journal = openJournal(":memory:");
  journal.createProject(p, work);
  const tools = createVideoTools({
    journal,
    projectId: p.id,
    runId: "bench-6",
    appDataDir: join(work, "app"),
    toolsDir: join(ROOT, ".gg/tools"),
    cacheDir: join(work, "cache"),
    getKey: async () => null,
    log: (line: string) => console.error(line),
    projectFolder: work,
    maxImagesPerRun: 10,
  });
  const tool = tools.find((t) => t.name === "export_video")!;
  const out = (await tool.execute(tool.parameters.parse({ name }), {
    signal: new AbortController().signal,
  })) as string | { content: string; isError?: boolean };
  journal.close();
  const text = typeof out === "string" ? out : out.content;
  if (typeof out !== "string" && out.isError) throw new Error(text);
  console.log(text);
  copyFileSync(join(work, "exports", `${name}.mp4`), join(RUN_DIR, `${name}.mp4`));
}

await render(clean, "reference");
await render(planted, "planted");
