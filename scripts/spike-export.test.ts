import { expect, test } from "bun:test";
import {
  buildFor,
  encoderArgs,
  pickEncoder,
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
