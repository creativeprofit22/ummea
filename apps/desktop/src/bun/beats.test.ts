import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DEFAULT_BUILD } from "@ummea/core";
import { CHANNELS, RATE, aMajorLoop120 } from "@ummea/core/test-signals";
import type { Runner } from "./analyse";
import { BeatError, detectBeats, tempoOf } from "./beats";
import { floatWav } from "./render-stretch";
import { resolveBeatRunner, resolveTools } from "./toolchain";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "ummea-beats-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

// Absolute on every OS, as FFmpeg inputs must be; never read (FFmpeg is faked).
const SONG = join(tmpdir(), "my song.mp3");
const FAKE = [process.execPath, join(import.meta.dir, "fake-beat-runner.ts")];
const runner = { exe: "unused", models: "C:/models dir", cuda: "C:/cuda pack" };

// Stands in for FFmpeg: records its argv and writes the mode the fake runner acts on.
function fakeFfmpeg(mode: string) {
  const calls: string[][] = [];
  const run: Runner = async (_exe, args) => {
    calls.push(args);
    writeFileSync(args.at(-1)!, mode);
  };
  return { run, calls };
}

test("tempo is 60 over the median beat interval", () => {
  expect(tempoOf([])).toBeNull();
  expect(tempoOf([1])).toBeNull();
  expect(tempoOf([0, 0.5, 1, 1.5, 3])).toBe(120);
  expect(tempoOf([0, 0.4, 0.8, 1.3])).toBe(150);
});

test("the runner gets argv arrays and its JSON becomes beats, downbeats and tempo", async () => {
  const dir = temp();
  const { run, calls } = fakeFfmpeg("ok");
  const lines: string[] = [];
  const beats = await detectBeats(runner, "ffmpeg", SONG, {
    tmpDir: dir,
    run,
    launch: FAKE,
    log: (l) => lines.push(l),
  });
  expect(beats).toEqual({
    beats: [0.5, 1, 1.5, 2, 2.5],
    downbeats: [0.5, 2.5],
    tempoBpm: 120,
    device: "cpu",
  });
  expect(calls[0]!.slice(2, 15)).toEqual([
    "-t",
    "3600",
    "-map",
    "0:a:0",
    "-ac",
    "1",
    "-ar",
    "22050",
    "-c:a",
    "pcm_s16le",
    "-f",
    "wav",
    "-y",
  ]);
  const argv = JSON.parse(readFileSync(join(dir, "argv.json"), "utf8")) as string[];
  expect(argv.slice(0, 7)).toEqual([
    "detect",
    "--models",
    "C:/models dir",
    "--cuda",
    "C:/cuda pack",
    "--device",
    "auto",
  ]);
  expect(lines.at(-1)).toMatch(
    /^beats done in \d+ ms on cpu \(mel 1 ms, inference 2 ms\) \(CUDA failed: cudart64_12\.dll missing\)$/,
  );
});

test("exit 2 and 3 become clear errors naming the cause", async () => {
  for (const [mode, code, cause] of [
    ["bad", "bad_input", "expected mono"],
    ["broken", "runtime_failed", "could not load beat_this.onnx"],
  ] as const) {
    const error = await detectBeats({ ...runner, cuda: null }, "ffmpeg", SONG, {
      tmpDir: temp(),
      run: fakeFfmpeg(mode).run,
      launch: FAKE,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BeatError);
    expect((error as BeatError).code).toBe(code);
    expect((error as Error).message).toContain(cause);
  }
});

test("bad or non-JSON runner output is a BeatError, never cached data", async () => {
  for (const mode of ["garbage", "notjson"]) {
    const error = await detectBeats(runner, "ffmpeg", SONG, {
      tmpDir: temp(),
      run: fakeFfmpeg(mode).run,
      launch: FAKE,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BeatError);
    expect((error as BeatError).code).toBe("failed");
    expect((error as Error).message).toContain("beat runner output invalid");
  }
});

test("aborting kills the runner and leaves no temp files", async () => {
  const dir = temp();
  const abort = new AbortController();
  const pending = detectBeats(runner, "ffmpeg", SONG, {
    tmpDir: dir,
    run: fakeFfmpeg("hang").run,
    launch: FAKE,
    signal: abort.signal,
  });
  setTimeout(() => abort.abort(), 300);
  const error = await pending.catch((e: unknown) => e);
  expect((error as BeatError).code).toBe("cancelled");
  expect(readFileSync(join(dir, "argv.json"), "utf8")).toContain("detect");
  expect(readdirSync(dir)).toEqual(["argv.json"]);
});

// Opt-in (about 2 s of model time): UMMEA_BEAT_REAL=1 with the runner from bootstrap-beats.
test.skipIf(!process.env.UMMEA_BEAT_REAL)(
  "the real runner finds 120 BPM on CPU",
  async () => {
    const toolsDir = resolve(import.meta.dir, "../../../../.gg/tools");
    const dir = temp();
    const source = join(dir, "a-major-120.wav");
    const stereo = aMajorLoop120();
    const channels = Array.from({ length: CHANNELS }, (_, c) =>
      stereo.filter((_, i) => i % CHANNELS === c),
    );
    writeFileSync(source, floatWav(channels, RATE));
    const tools = await resolveTools(DEFAULT_BUILD, toolsDir);
    const beats = await detectBeats(await resolveBeatRunner(toolsDir), tools.ffmpeg, source, {
      tmpDir: dir,
      device: "cpu",
    });
    expect(beats.device).toBe("cpu");
    expect(beats.tempoBpm).toBeGreaterThan(117);
    expect(beats.tempoBpm).toBeLessThan(123);
    expect(beats.downbeats.length).toBeGreaterThan(0);
  },
  60_000,
);

test("a skipped CUDA pack's reason reaches the log line", async () => {
  const lines: string[] = [];
  const skipped = { ...runner, cuda: null, cudaProblem: "not verified" };
  await detectBeats(skipped, "ffmpeg", SONG, {
    tmpDir: temp(),
    run: fakeFfmpeg("cpu").run,
    launch: FAKE,
    log: (l) => lines.push(l),
  });
  expect(lines.at(-1)).toMatch(/^beats done in \d+ ms on cpu \(CUDA pack: not verified\)$/);
});
