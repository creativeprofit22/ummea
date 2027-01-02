// The graphics card module on Windows' software card, so results don't depend on this PC's card.
// Elsewhere only the CPU path runs. Order matters: the shared card is destroyed part-way.
import { beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_STYLE_PRESET, NO_MOTION_BLUR } from "@ummea/core";
import { FfmpegError } from "./ffmpeg";
import { type Card, GpuError, onCard, openCard, type OpenOptions, resetCard } from "./gpu";
import { registerFonts } from "./render-fonts";
import { graphicsFrames } from "./render-graphics";
import { fixture } from "./render-graphics-fuzz";

const lines: string[] = [];
const log = (line: string) => void lines.push(line);
const software: OpenOptions = { log, adapter: "Microsoft" };
const COPY = "fn draw(at: vec2i) -> vec4f { return textureLoad(picture, at, 0); }";
const job = (width: number, height: number, shader = COPY) => ({
  shader,
  picture: new Uint8Array(width * height * 4).fill(200),
  width,
  height,
});
const failWith = (code: string) => expect.objectContaining({ name: "GpuError", code });
const onCpu = async () => "cpu";
const unreachable = async (): Promise<string> => {
  throw new Error("must not run");
};

beforeEach(() => void lines.splice(0));

describe.if(process.platform === "win32")("on the software card", () => {
  let card: Card;
  const opening: string[] = [];
  beforeAll(async () => {
    resetCard();
    card = await openCard({ ...software, log: (line) => void opening.push(line) });
    if (card.name !== "microsoft-basic-render-driver") throw new Error(`Got ${card.name}.`);
  }, 30_000);

  test("opens once and names the device and its start time", async () => {
    expect(await openCard({ log })).toBe(card);
    expect(lines).toEqual([]);
    expect(opening).toHaveLength(1);
    expect(opening[0]).toMatch(
      /^graphics card microsoft-basic-render-driver, driver [\d.]+, ready in \d+ ms$/,
    );
  });

  test("returns the right pixels, see-through ones included", async () => {
    // Premultiplied in; mirrored and straight out. Five pixels wide, so rows are padded.
    const picture = new Uint8Array(
      [
        [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 10, 20, 30, 255, 0, 0, 0, 0],
        [51, 0, 0, 51, 0, 51, 102, 102, 0, 0, 0, 0, 153, 153, 0, 153, 1, 0, 1, 1],
      ].flat(),
    );
    const mirror =
      "fn draw(at: vec2i) -> vec4f { return textureLoad(picture, vec2i(4 - at.x, at.y), 0); }";
    const out = await card.run({ shader: mirror, picture, width: 5, height: 2 });
    expect([...out]).toEqual(
      [
        [0, 0, 0, 0, 10, 20, 30, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 0, 0, 255],
        [255, 0, 255, 1, 255, 255, 0, 153, 0, 0, 0, 0, 0, 128, 255, 102, 255, 0, 0, 51],
      ].flat(),
    );
  });

  test("repeated jobs reuse their textures, and release frees every one", async () => {
    let live = 0;
    const { device } = card;
    const create = device.createTexture.bind(device);
    const made = spyOn(device, "createTexture").mockImplementation((descriptor) => {
      const texture = create(descriptor);
      const destroy = texture.destroy.bind(texture);
      live++;
      texture.destroy = () => {
        live--;
        return destroy();
      };
      return texture;
    });
    try {
      // Started together: they must take turns, not share a buffer.
      await Promise.all(Array.from({ length: 20 }, () => card.run(job(6, 4))));
      expect(made).toHaveBeenCalledTimes(2);
      await card.run(job(7, 4));
      expect(live).toBe(2);
      await card.release();
      expect(live).toBe(0);
    } finally {
      made.mockRestore();
    }
  });

  test("a broken shader fails with its reason instead of blank pixels, and the card still works", async () => {
    const broken = card.run(job(2, 2, "fn draw(at: vec2i) -> vec4f { return nothing; }"));
    expect(await broken.catch((e) => e)).toEqual(failWith("job_failed"));
    await expect(broken).rejects.toThrow("nothing");
    // Too big for any card: caught by the error scopes, not by the shader compiler.
    expect(await card.run(job(20_000, 1)).catch((e) => e)).toEqual(failWith("job_failed"));
    expect((await card.run(job(1, 1)))[3]).toBe(200);
  });

  test("a cancelled render is passed on: no CPU run, card still on", async () => {
    const cancelled = new DOMException("stopped", "AbortError");
    const run = onCard({ log, card: () => Promise.reject(cancelled), cpu: unreachable });
    expect(await run.catch((e) => e)).toBe(cancelled);
    expect(await onCard({ log, card: async (c) => c.name, cpu: onCpu })).toBe(card.name);
    expect(lines).toEqual([]);
  });

  test("an FFmpeg failure that isn't the card's is passed on: no CPU run, card still on", async () => {
    const broke = new Error("draw broke");
    const failed = new FfmpegError("failed", "input failed: draw broke", "", "input", broke);
    const run = onCard({ log, card: () => Promise.reject(failed), cpu: unreachable });
    expect(await run.catch((e) => e)).toBe(failed);
    expect(await onCard({ log, card: async (c) => c.name, cpu: onCpu })).toBe(card.name);
    expect(lines).toEqual([]);
  });

  test("a card lost during a job: one log line, and the CPU draws the whole render", async () => {
    registerFonts(() => {});
    const draw = async () => {
      const source = graphicsFrames({
        items: fixture(3, 3, 1),
        endFrame: 3,
        width: 32,
        height: 18,
        blur: NO_MOTION_BLUR,
        style: DEFAULT_STYLE_PRESET,
      });
      const frames: Uint8Array[] = [];
      for await (const px of source.frames) frames.push(px.slice());
      return Buffer.concat(frames);
    };
    let seen: unknown;
    const rendered = await onCard({
      log,
      card: async (c) => {
        const running = c.run(job(64, 64));
        c.device.destroy();
        await running.catch((e) => (seen = e));
        throw seen;
      },
      cpu: draw,
    });
    expect(seen).toEqual(failWith("lost"));
    const plain = await draw();
    expect(plain.some((b) => b !== 0)).toBe(true);
    expect(Buffer.compare(rendered, plain)).toBe(0);
    expect(await onCard({ log, card: unreachable, cpu: onCpu })).toBe("cpu");
    expect(lines).toEqual([
      expect.stringMatching(
        /^graphics card off until the next launch, using the CPU: the graphics card was lost: /,
      ),
    ]);
  });

  test("a card failure wrapped by FFmpeg: one log line with the card's reason, and the CPU result", async () => {
    resetCard();
    await openCard({ ...software, log: () => {} });
    const lost = new GpuError("lost", "the graphics card was lost: unplugged");
    const failed = new FfmpegError("failed", "ffmpeg input failed", "", "input", lost);
    expect(await onCard({ log, card: () => Promise.reject(failed), cpu: onCpu })).toBe("cpu");
    expect(await openCard({ log }).catch((e) => e)).toBe(lost);
    expect(lines).toEqual([
      "graphics card off until the next launch, using the CPU: the graphics card was lost: unplugged",
    ]);
  }, 30_000);

  test("an unknown card is no card", async () => {
    resetCard();
    expect(await onCard({ log, adapter: "NoSuchCard", card: unreachable, cpu: onCpu })).toBe("cpu");
    expect(await openCard({ log }).catch((e) => e)).toEqual(failWith("no_card"));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("no usable graphics card: ");
  });
});

const fake = (requestAdapter: () => Promise<unknown>) => async () => ({
  create: () => ({ requestAdapter }) as unknown as GPU,
});
const info = { device: "some-card", description: "", isFallbackAdapter: false };
for (const [name, code, reason, load] of [
  ["no card", "no_card", "no usable graphics card found", fake(async () => null)],
  [
    "only a software card",
    "no_card",
    "some-card is software",
    fake(async () => ({ info: { ...info, isFallbackAdapter: true } })),
  ],
  [
    "a missing native file",
    "start_failed",
    "did not start: dawn.node is missing",
    () => Promise.reject(new Error("dawn.node is missing")),
  ],
  [
    "a card that won't open",
    "start_failed",
    "did not start: no device",
    fake(async () => ({ info, requestDevice: () => Promise.reject(new Error("no device")) })),
  ],
] as const)
  test(`${name}: one log line with the reason, and the CPU result`, async () => {
    resetCard();
    expect(await onCard({ log, load, card: unreachable, cpu: onCpu })).toBe("cpu");
    expect(await onCard({ log, load, card: unreachable, cpu: onCpu })).toBe("cpu");
    const error = await openCard({ log, load }).catch((e) => e);
    expect(error).toBeInstanceOf(GpuError);
    expect(error.code).toBe(code);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain(reason);
  });
