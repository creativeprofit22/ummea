import { describe, expect, test } from "bun:test";
import {
  ENCODERS,
  draftCodecArgs,
  fitsNvenc,
  encoderArgs,
  encoderLadder,
  inputPath,
  needsOlderNvenc,
  parseProbe,
  parseProgress,
  pickEncoder,
  settingsSchema,
  type EncoderCandidate,
} from "./media";

const label = (ladder: EncoderCandidate[]) => ladder.map((c) => `${c.encoder}@${c.build}`);

describe("encoderArgs", () => {
  test("every encoder tags bt709 and converts with the bt709 matrix", () => {
    for (const encoder of ENCODERS) {
      const args = encoderArgs(encoder).join(" ");
      expect(args).toContain(
        "-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv",
      );
      expect(args).toContain("out_color_matrix=bt709");
      expect(args).toContain(`-c:v ${encoder}`);
    }
    expect(encoderArgs("h264_mf").join(" ")).toContain("format=nv12");
    expect(encoderArgs("libx264").join(" ")).toContain("-tune animation");
  });
});

describe("drafts", () => {
  const TAGS = "-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv";
  test("arguments per encoder", () => {
    expect(draftCodecArgs("libx264").join(" ")).toBe(
      `-c:v libx264 -preset ultrafast -crf 23 ${TAGS}`,
    );
    expect(draftCodecArgs("h264_nvenc").join(" ")).toBe(
      `-c:v h264_nvenc -preset p1 -rc vbr -cq 21 -b:v 0 ${TAGS}`,
    );
  });

  test("NVENC takes ordinary sizes, not tiny or very wide ones", () => {
    expect(fitsNvenc({ width: 160, height: 160 })).toBe(true);
    expect(fitsNvenc({ width: 4096, height: 540 })).toBe(true);
    expect(fitsNvenc({ width: 158, height: 540 })).toBe(false);
    expect(fitsNvenc({ width: 4098, height: 540 })).toBe(false);
  });
});

describe("encoder choice", () => {
  test("ladder per setting and platform", () => {
    expect(label(encoderLadder("auto", "win32"))).toEqual([
      "h264_nvenc@8.1.2",
      "h264_nvenc@7.1",
      "h264_mf@8.1.2",
      "libx264@8.1.2",
    ]);
    expect(label(encoderLadder("auto", "linux"))).toEqual([
      "h264_nvenc@8.1.2",
      "h264_nvenc@7.1",
      "libx264@8.1.2",
    ]);
    expect(label(encoderLadder("h264_mf", "win32"))).toEqual(["h264_mf@8.1.2", "libx264@8.1.2"]);
    expect(label(encoderLadder("libx264", "win32"))).toEqual(["libx264@8.1.2"]);
  });

  test("settings default to auto and reject unknown encoders", () => {
    expect(settingsSchema.parse({})).toEqual({ encoder: "auto" });
    expect(settingsSchema.parse({ encoder: "h264_mf" }).encoder).toBe("h264_mf");
    expect(settingsSchema.safeParse({ encoder: "hevc_amf" }).success).toBe(false);
  });

  test("pickEncoder stops at the first working encoder, in order", async () => {
    const seen: string[] = [];
    const pick = await pickEncoder(encoderLadder("auto", "win32"), async (c, earlier) => {
      seen.push(`${c.encoder}@${c.build}:${earlier.length}`);
      return { ...c, ok: c.encoder === "h264_mf", detail: "" };
    });
    expect(seen).toEqual(["h264_nvenc@8.1.2:0", "h264_nvenc@7.1:1", "h264_mf@8.1.2:2"]);
    expect(pick.chosen).toEqual({ encoder: "h264_mf", build: "8.1.2" });
  });

  test("pickEncoder falls back to libx264 when everything fails", async () => {
    const pick = await pickEncoder(encoderLadder("h264_mf", "win32"), async (c) => ({
      ...c,
      ok: false,
      detail: "nope",
    }));
    expect(pick.chosen).toEqual({ encoder: "libx264", build: "8.1.2" });
    expect(pick.results).toHaveLength(2);
  });

  test("only the driver-too-old NVENC failure asks for the 7.1 build", () => {
    expect(
      needsOlderNvenc(
        "Driver does not support the required nvenc API version. Required: 13.1 Found: 12.1",
      ),
    ).toBe(true);
    expect(needsOlderNvenc("The minimum required Nvidia driver for nvenc is 610.00 or newer")).toBe(
      true,
    );
    expect(needsOlderNvenc("Cannot load nvcuda.dll")).toBe(false);
  });
});

describe("parseProgress", () => {
  test("parses complete blocks and keeps the partial rest", () => {
    const text =
      "frame=12\nfps=0.00\nout_time_us=400000\nspeed=1.5x\nprogress=continue\n" +
      "frame=30\r\nout_time_us=N/A\r\nspeed=N/A\r\nprogress=end\r\nframe=3";
    const { events, rest } = parseProgress(text);
    expect(events).toEqual([
      { frame: 12, outTimeUs: 400000, speed: 1.5, done: false },
      { frame: 30, outTimeUs: null, speed: null, done: true },
    ]);
    expect(rest).toBe("frame=3");
    expect(parseProgress("frame=1\n")).toEqual({ events: [], rest: "frame=1\n" });
  });
});

describe("parseProbe", () => {
  const stream = {
    codec_type: "video",
    codec_name: "h264",
    width: 160,
    height: 90,
    pix_fmt: "yuv420p",
    avg_frame_rate: "60000/2002",
    r_frame_rate: "30000/1001",
  };

  test("reads duration, reduced rate, size and audio streams", () => {
    const info = parseProbe({
      format: { duration: "1.001000" },
      streams: [
        stream,
        { codec_type: "audio", codec_name: "aac" },
        { codec_type: "audio", codec_name: "pcm_s16le" },
      ],
    });
    expect(info).toEqual({
      durationUs: 1_001_000,
      video: {
        width: 160,
        height: 90,
        rate: { numerator: 30000, denominator: 1001 },
      },
      audio: [{ index: 0 }, { index: 1 }],
    });
  });

  test("no audio, cover art skipped, r_frame_rate fallback", () => {
    const info = parseProbe({
      format: {},
      streams: [
        {
          codec_type: "video",
          codec_name: "mjpeg",
          width: 600,
          height: 600,
          disposition: { attached_pic: 1 },
        },
        { ...stream, avg_frame_rate: "0/0" },
      ],
    });
    expect(info.durationUs).toBeNull();
    expect(info.video?.width).toBe(160);
    expect(info.video?.rate).toEqual({ numerator: 30000, denominator: 1001 });
    expect(info.audio).toEqual([]);
    expect(parseProbe({ streams: [] }).video).toBeNull();
  });

  test("reads display rotation from side data or the legacy rotate tag", () => {
    const side = parseProbe({ streams: [{ ...stream, side_data_list: [{ rotation: -90 }] }] });
    expect(side.video?.rotation).toBe(270);
    const tag = parseProbe({ streams: [{ ...stream, tags: { rotate: "180" } }] });
    expect(tag.video?.rotation).toBe(180);
    expect(parseProbe({ streams: [stream] }).video?.rotation).toBeUndefined();
  });

  test("rotation snaps to quarter turns, side data beats the tag, upright leaves no key", () => {
    const video = (s: object) => parseProbe({ streams: [{ ...stream, ...s }] }).video!;
    const side = (rotation: number) => [{}, { rotation }];
    expect(video({ side_data_list: side(89.6), tags: { rotate: "180" } }).rotation).toBe(90);
    expect(video({ side_data_list: [{}], tags: { rotate: "450" } }).rotation).toBe(90);
    for (const upright of [
      { side_data_list: side(0), tags: { rotate: "180" } },
      { side_data_list: side(-360) },
      { tags: { rotate: "sideways" } },
    ])
      expect(Object.keys(video(upright))).toEqual(["width", "height", "rate"]);
  });

  test("a video stream without size or frame rate is an error", () => {
    for (const bad of [
      { width: undefined },
      { height: 0 },
      { avg_frame_rate: "0/0", r_frame_rate: undefined },
    ])
      expect(() => parseProbe({ streams: [{ ...stream, ...bad }] })).toThrow(
        "video stream without size or frame rate",
      );
  });

  test("only HD YUV with no colour tag is assumed BT.709", () => {
    const hd = { ...stream, width: 1920, height: 1080 };
    const assumed = (s: object) => parseProbe({ streams: [s] }).video?.assumeBt709;
    expect(assumed(hd)).toBe(true);
    expect(assumed({ ...hd, color_space: "unknown", pix_fmt: "yuv422p10le" })).toBe(true);
    expect(assumed({ ...hd, width: 720, height: 1280, pix_fmt: "nv12" })).toBe(true);
    for (const color_space of ["bt709", "smpte170m", "bt470bg", "bt2020nc"])
      expect(assumed({ ...hd, color_space })).toBeUndefined();
    expect(assumed({ ...hd, width: 1278, height: 718 })).toBeUndefined();
    for (const pix_fmt of ["rgb24", "gbrp", "pal8", "gray", undefined])
      expect(assumed({ ...hd, pix_fmt })).toBeUndefined();
  });

  test("alpha WebM picks the libvpx decoder; plain VP9 and H.264 don't", () => {
    const vp9 = { ...stream, codec_name: "vp9" };
    const alpha = (s: object) => parseProbe({ streams: [s] }).video?.alphaDecoder;
    expect(alpha({ ...vp9, tags: { alpha_mode: "1" } })).toBe("libvpx-vp9");
    expect(alpha({ ...vp9, codec_name: "vp8", tags: { ALPHA_MODE: "1" } })).toBe("libvpx");
    expect(alpha(vp9)).toBeUndefined();
    expect(alpha({ ...stream, tags: { alpha_mode: "1" } })).toBeUndefined();
    expect(alpha({ ...vp9, tags: { alpha_mode: "0", ALPHA_MODE: "1" } })).toBeUndefined();
  });

  test("only upright progressive 4:2:0 H.264 and HEVC get a card format", () => {
    const hd = { ...stream, width: 1920, height: 1080, color_space: "bt709" };
    const card = (s: object) => parseProbe({ streams: [{ ...hd, ...s }] }).video?.cardFormat;
    const hevc = { codec_name: "hevc" };
    expect(card({})).toBe("yuv420p");
    expect(card({ field_order: "progressive" })).toBe("yuv420p");
    expect(card(hevc)).toBe("yuv420p");
    expect(card({ ...hevc, pix_fmt: "yuv420p10le" })).toBe("yuv420p10le");
    for (const refused of [
      { pix_fmt: "yuv420p10le" },
      { pix_fmt: "yuv422p" },
      { pix_fmt: "yuvj420p" },
      { ...hevc, pix_fmt: "yuv422p10le" },
      { codec_name: "vp9", tags: { alpha_mode: "1" } },
      { codec_name: "prores", pix_fmt: "yuv422p10le" },
      { side_data_list: [{ rotation: -90 }] },
      { tags: { rotate: "180" } },
      { field_order: "tt" },
      { width: 7680, height: 4320 },
      { width: 160, height: 90 },
    ])
      expect(card(refused)).toBeUndefined();
  });
});

describe("inputPath", () => {
  test("accepts absolute paths only", () => {
    for (const ok of ["C:\\media\\-y.mp4", "d:/clip.mov", "\\\\server\\share\\a.mp4", "/tmp/a.mp4"])
      expect(inputPath(ok)).toBe(ok);
    for (const bad of ["-y", "clip.mp4", "pipe:0", "C:relative.mp4", "/tmp/a\0.mp4"])
      expect(() => inputPath(bad)).toThrow("must be absolute");
  });
});
