import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { FfmpegBuild } from "@ummea/core";
import { BUILDS, ToolchainError, bootstrap, verifyBuild, type Build } from "./toolchain";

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
