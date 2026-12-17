import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FfmpegBuild } from "@ummea/core";
import {
  BUILDS,
  ToolchainError,
  beatCudaDir,
  bootstrap,
  fetchPinned,
  installBeatRunner,
  verifyBuild,
  verifyPinned,
  type BeatRuntime,
  type Build,
} from "./toolchain";

const dirs: string[] = [];
const temp = () => {
  const dir = mkdtempSync(join(tmpdir(), "ummea-toolchain-"));
  dirs.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

function fakeBuild(bin: string): Build {
  writeFileSync(join(bin, "ffmpeg.exe"), "ffmpeg-1");
  writeFileSync(join(bin, "ffprobe.exe"), "ffprobe-1");
  return { ...BUILDS["8.1.2"]!, exeSha256: sha("ffmpeg-1"), ffprobeSha256: sha("ffprobe-1") };
}

test("the stamp skips rehashing until size or mtime changes", async () => {
  const bin = temp();
  const build = fakeBuild(bin);
  expect(await verifyBuild(bin, build)).toBeNull();
  writeFileSync(join(bin, "ffmpeg.exe"), "ffmpeg-2");
  const stamped = new Date("2026-01-01T00:00:00Z");
  utimesSync(join(bin, "ffmpeg.exe"), stamped, stamped);
  expect(await verifyBuild(bin, build)).toMatch(/^ffmpeg\.exe mismatch: sha256 /);
  writeFileSync(join(bin, "ffmpeg.exe"), "ffmpeg-1");
  utimesSync(join(bin, "ffmpeg.exe"), stamped, stamped);
  expect(await verifyBuild(bin, build)).toBeNull();
  // Same size and mtime: trusted from the stamp, so the swapped bytes go unhashed.
  writeFileSync(join(bin, "ffmpeg.exe"), "ffmpeg-2");
  utimesSync(join(bin, "ffmpeg.exe"), stamped, stamped);
  expect(await verifyBuild(bin, build)).toBeNull();
});

test("missing executables and pin changes are caught", async () => {
  const bin = temp();
  const build = fakeBuild(bin);
  expect(await verifyBuild(bin, build)).toBeNull();
  expect(await verifyBuild(bin, { ...build, ffprobeSha256: sha("other") })).toMatch(
    /^ffprobe\.exe mismatch/,
  );
  rmSync(join(bin, "ffprobe.exe"));
  expect(await verifyBuild(bin, build)).toBe("ffprobe.exe missing");
});

test("a mismatched archive throws and is deleted", async () => {
  const tools = temp();
  mkdirSync(join(tools, "downloads"));
  const zip = join(tools, "downloads", `${BUILDS["7.1"]!.id}.zip`);
  writeFileSync(zip, "not the pinned zip");
  const error = await bootstrap("7.1", tools).catch((e: unknown) => e);
  expect(error).toBeInstanceOf(ToolchainError);
  expect((error as ToolchainError).code).toBe("hash_mismatch");
  expect(await Bun.file(zip).exists()).toBe(false);
  expect(bootstrap("6.0" as FfmpegBuild, tools)).rejects.toThrow("unknown FFmpeg build 6.0");
});

test("a stalled download fails loud and leaves no partial file", async () => {
  const tools = temp();
  const part = join(tools, "downloads", `${BUILDS["7.1"]!.id}.zip.part`);
  const never = () => new Promise<Response>(() => {});
  const error = await bootstrap("7.1", tools, { fetch: never, stallMs: 20 }).catch((e) => e);
  expect((error as ToolchainError).code).toBe("download_failed");
  expect((error as Error).message).toContain("timed out");
  expect(await Bun.file(part).exists()).toBe(false);

  // Some bytes, then silence: the watchdog still fires.
  const stalls = async () =>
    new Response(
      new ReadableStream({
        start: (c) => c.enqueue(new Uint8Array([1, 2, 3])),
      }),
    );
  const midway = await bootstrap("7.1", tools, { fetch: stalls, stallMs: 20 }).catch((e) => e);
  expect((midway as ToolchainError).code).toBe("download_failed");
  expect(await Bun.file(part).exists()).toBe(false);
});

const pinned = (file: string, text: string) => ({
  file,
  url: `https://pins.test/${file}`,
  byteLength: Buffer.byteLength(text),
  sha256: sha(text),
});

function fakeRuntime() {
  const bodies: Record<string, string> = {
    "supa-beat-detect.exe": "runner-1",
    "mel_spectrogram.onnx": "mel-1",
    "beat_this.onnx": "beat-1",
  };
  const runtime: BeatRuntime = {
    exe: pinned("supa-beat-detect.exe", "runner-1"),
    models: [pinned("mel_spectrogram.onnx", "mel-1"), pinned("beat_this.onnx", "beat-1")],
    cuda: [["onnxruntime.dll", sha("ort-1")]],
  };
  const fetched: string[] = [];
  const fetch = async (url: string) => {
    const name = url.split("/").at(-1)!;
    fetched.push(name);
    return new Response(bodies[name]);
  };
  return { bodies, runtime, fetched, fetch };
}

test("fetchPinned deletes a mismatched download and says so", async () => {
  const dir = temp();
  const file = join(dir, "model.onnx");
  const pin = pinned("model.onnx", "expected");
  const fetch = async () => new Response("tampered");
  const error = await fetchPinned(file, pin, { fetch }, "model.onnx").catch((e: unknown) => e);
  expect((error as ToolchainError).code).toBe("hash_mismatch");
  expect((error as Error).message).toMatch(/^model\.onnx mismatch: got 8 bytes sha256 /);
  expect(existsSync(file)).toBe(false);
});

test("the beat runner downloads once, then the stamp skips fetching and rehashing", async () => {
  const dir = temp();
  const { bodies, runtime, fetched, fetch } = fakeRuntime();
  const paths = await installBeatRunner(dir, runtime, { fetch });
  expect(paths).toEqual({ exe: join(dir, "supa-beat-detect.exe"), models: join(dir, "models") });
  expect(fetched.sort()).toEqual([
    "beat_this.onnx",
    "mel_spectrogram.onnx",
    "supa-beat-detect.exe",
  ]);
  expect(readFileSync(join(dir, "models", "beat_this.onnx"), "utf8")).toBe("beat-1");
  await installBeatRunner(dir, runtime, { fetch });
  expect(fetched).toHaveLength(3);

  // A changed model (new size) is fetched again; a bad server body fails loud.
  writeFileSync(join(dir, "models", "beat_this.onnx"), "stale model");
  await installBeatRunner(dir, runtime, { fetch });
  expect(fetched).toHaveLength(4);
  rmSync(join(dir, "models", "mel_spectrogram.onnx"));
  bodies["mel_spectrogram.onnx"] = "mel-2";
  const error = await installBeatRunner(dir, runtime, { fetch }).catch((e: unknown) => e);
  expect((error as ToolchainError).code).toBe("hash_mismatch");
});

test("the CUDA pack counts only when its stamp verifies", async () => {
  const dir = temp();
  const { runtime } = fakeRuntime();
  // No pack installed is normal: no problem to report.
  expect(await beatCudaDir(join(dir, "none"), runtime)).toEqual({ cuda: null });
  writeFileSync(join(dir, "onnxruntime.dll"), "ort-1");
  // Present but never hashed by bootstrap-beats: the app does not hash 2 GB itself.
  expect(await beatCudaDir(dir, runtime)).toEqual({ cuda: null, cudaProblem: "not verified" });
  expect(await verifyPinned(dir, runtime.cuda)).toBeNull();
  expect(await beatCudaDir(dir, runtime)).toEqual({ cuda: dir });
  writeFileSync(join(dir, "onnxruntime.dll"), "ort-2 longer");
  // A stale stamp still means CPU, but the reason travels with the runner.
  expect(await beatCudaDir(dir, runtime)).toEqual({ cuda: null, cudaProblem: "not verified" });
});
