import { expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  frameQueue,
  buildFor,
  discardFailedAttempt,
  encoderArgs,
  pickEncoder,
  probeStatus,
  PROBE_ORDER,
  workerFor,
  type Encoder,
} from "./spike-export";

test("encoder args tag bt709 and convert with the bt709 matrix", () => {
  for (const encoder of ["libx264-ref", "libx264", "h264_mf", "h264_nvenc"] as Encoder[]) {
    const args = encoderArgs(encoder);
    expect(args.join(" ")).toContain(
      "-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv",
    );
    expect(args.join(" ")).toContain("out_color_matrix=bt709");
  }
  expect(encoderArgs("h264_mf").join(" ")).toContain("format=nv12");
  expect(encoderArgs("libx264").join(" ")).toContain("-tune animation");
  expect(buildFor("h264_nvenc")).toBe("7.1");
  expect(buildFor("h264_mf")).toBe("8.1.2");
});

test("probe takes the first passing encoder in order", async () => {
  const seen: Encoder[] = [];
  const pick = await pickEncoder(PROBE_ORDER, async (encoder) => {
    seen.push(encoder);
    return { encoder, ok: encoder === "h264_mf", detail: "x" };
  });
  expect(pick.chosen).toBe("h264_mf");
  expect(seen).toEqual(["h264_nvenc", "h264_mf"]);
});

test("probe falls back to libx264 when everything fails", async () => {
  const pick = await pickEncoder(PROBE_ORDER, async (encoder) => ({
    encoder,
    ok: false,
    detail: "no",
  }));
  expect(pick.chosen).toBe("libx264");
  expect(pick.results).toHaveLength(3);
});

test("frames go round-robin to workers", () => {
  expect([0, 1, 2, 3, 4, 299].map((f) => workerFor(f, 3))).toEqual([0, 1, 2, 0, 1, 2]);
});

test("a failed encoder's partial output and temp files are removed before the fallback", () => {
  const dir = mkdtempSync(join(tmpdir(), "spike-export-"));
  try {
    const out = join(dir, "h264_mf.mp4");
    const ffTemp = join(dir, "ffmpeg-temp");
    mkdirSync(ffTemp);
    writeFileSync(out, "partial");
    writeFileSync(join(ffTemp, "junk"), "x");
    discardFailedAttempt(out, ffTemp);
    expect(existsSync(out)).toBe(false);
    expect(readdirSync(ffTemp)).toEqual([]);
    discardFailedAttempt(out, ffTemp); // missing output is fine
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a worker error ends the frame wait with a clear message", async () => {
  const queue = frameQueue();
  queue.deliver(0, new Uint8Array(1));
  expect((await queue.take(0)).length).toBe(1);
  const waiting = queue.take(1);
  queue.fail("canvas exploded");
  await expect(waiting).rejects.toThrow("worker failed drawing frame 1: canvas exploded");
});

test("probe status reports skipped, ok, all-failed and mid-export fallback", () => {
  const fail = { encoder: "h264_nvenc" as Encoder, ok: false, detail: "x" };
  const pass = { encoder: "h264_mf" as Encoder, ok: true, detail: "x" };
  expect(probeStatus(null)).toBe("skipped");
  expect(probeStatus([fail, pass])).toBe("ok");
  expect(probeStatus([fail])).toBe("all failed, libx264 fallback");
  expect(probeStatus(null, "h264_mf")).toBe("skipped; reran on libx264 after h264_mf failed");
});
