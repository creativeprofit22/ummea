import { describe, expect, test } from "bun:test";
import type { Track } from "./timeline";
import type { Path } from "./timeline-check";
import type { Asset, TimelineItem } from "./timeline-items";
import {
  checkTransitions,
  tailHandleFrames,
  TRANSITION_KINDS,
  transitionSchema,
  transitionWindow,
} from "./timeline-transitions";

const id = (n: number) => `00000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const t = (value: number) => ({ value, rateNumerator: 25, rateDenominator: 1 });
const RATE = { numerator: 25, denominator: 1 };
// 25 fps keeps frame lengths exact in microseconds.
const us = (frames: number) => frames * 40_000;

const ASSET = id(1);
const A = id(50);
const B = id(51);
const C = id(52);
const TR = id(60);
const AT: Path = ["tracks", 0];

// oxlint-disable-next-line typescript/no-explicit-any -- tests build items loosely
type Loose = any;
const clip = (itemId: string, a: number, b: number, sourceIn: number, extra: Loose = {}) =>
  ({
    id: itemId,
    kind: "video",
    range: { in: t(a), out: t(b) },
    source: { kind: "asset", assetId: ASSET },
    sourceIn: t(sourceIn),
    gainMilliDecibels: 0,
    ...extra,
  }) as TimelineItem;
const sound = (itemId: string, a: number, b: number, sourceIn: number, timeRatio?: number) =>
  clip(itemId, a, b, sourceIn, { kind: "audio", ...(timeRatio ? { timeRatio } : {}) });
const cut = (extra: Loose = {}) => ({
  id: TR,
  fromItemId: A,
  toItemId: B,
  kind: "dissolve",
  durationFrames: 16,
  ...extra,
});

function check(kind: string, items: TimelineItem[], transitions: Loose[], assetFrames?: number) {
  const found: { message: string; path: Path }[] = [];
  const assets = new Map<string, Asset>([
    [
      ASSET,
      {
        id: ASSET,
        name: "clip",
        path: "clip.mp4",
        media: "video",
        ...(assetFrames === undefined ? {} : { durationUs: us(assetFrames) }),
      } as Asset,
    ],
  ]);
  const track = { id: id(20), kind, items, transitions } as Track;
  checkTransitions(track, AT, {
    rate: RATE,
    assets,
    issue: (message, path) => found.push({ message, path }),
  });
  return found;
}
const messages = (...args: Parameters<typeof check>) => check(...args).map((i) => i.message);

describe("transitionWindow", () => {
  test("splits the duration, giving the odd frame to the head", () => {
    expect(transitionWindow(16)).toEqual({ head: 8, tail: 8 });
    expect(transitionWindow(5)).toEqual({ head: 3, tail: 2 });
    expect(transitionWindow(1)).toEqual({ head: 1, tail: 0 });
  });
});

describe("tailHandleFrames", () => {
  test("is null without a known length or for items without source", () => {
    expect(tailHandleFrames(clip(A, 0, 50, 0), undefined, RATE)).toBeNull();
    expect(tailHandleFrames(clip(A, 0, 50, 0), null, RATE)).toBeNull();
    const image = { id: A, kind: "image", range: { in: t(0), out: t(50) } } as Loose;
    expect(tailHandleFrames(image, us(100), RATE)).toBeNull();
  });

  test("counts whole spare frames after the out point and never goes negative", () => {
    expect(tailHandleFrames(clip(A, 0, 50, 10), us(70), RATE)).toBe(10);
    expect(tailHandleFrames(clip(A, 0, 50, 10), us(70) + 39_999, RATE)).toBe(10);
    expect(tailHandleFrames(clip(A, 0, 50, 10), us(40), RATE)).toBe(0);
  });

  test("converts a stretched audio item's spare source into timeline frames", () => {
    // 50 timeline frames at ratio 2 read 25 source frames; 5 spare source frames last 10.
    expect(tailHandleFrames(sound(A, 0, 50, 0, 2), us(30), RATE)).toBe(10);
    // At ratio 0.5 the same 50 frames read 100 source frames.
    expect(tailHandleFrames(sound(A, 0, 50, 0, 0.5), us(105), RATE)).toBe(2);
    expect(tailHandleFrames(sound(A, 0, 50, 0), us(55), RATE)).toBe(5);
  });
});

describe("transitionSchema", () => {
  test("takes the directional xfade names and rejects unknown kinds and fields", () => {
    expect(TRANSITION_KINDS).toContain("wipeleft");
    expect(TRANSITION_KINDS).toContain("smoothdown");
    expect(transitionSchema.safeParse(cut({ kind: "slideup" })).success).toBe(true);
    expect(transitionSchema.safeParse(cut({ kind: "spin" })).success).toBe(false);
    expect(transitionSchema.safeParse(cut({ durationFrames: 0 })).success).toBe(false);
    expect(transitionSchema.safeParse(cut({ reason: "nice" })).success).toBe(false);
  });
});

describe("checkTransitions", () => {
  const pair = () => [clip(A, 0, 50, 0), clip(B, 50, 100, 20)];

  test("accepts adjacent items with enough handle and ignores non-media tracks", () => {
    expect(check("video", pair(), [cut()], 200)).toEqual([]);
    expect(check("caption", [], [cut()])).toEqual([]);
  });

  test("stops at a broken link without checking lengths or handles", () => {
    const apart = [clip(A, 0, 50, 0), clip(B, 51, 100, 0)];
    expect(check("video", apart, [cut({ durationFrames: 500 })])).toEqual([
      {
        path: [...AT, "transitions", 0],
        message: `Transition ${TR} needs item ${A} to end where item ${B} starts (frame 50 vs 51); remove the transition first`,
      },
    ]);
    expect(messages("audio", pair(), [cut({ kind: "fade" })])).toEqual([
      "A transition on a audio track joins audio items only",
    ]);
  });

  test("allows one transition per cut", () => {
    expect(check("video", pair(), [cut(), cut({ id: id(61) })])).toEqual([
      {
        path: [...AT, "transitions", 1],
        message: `The cut between items ${A} and ${B} already has a transition`,
      },
    ]);
  });

  test("totals window halves per item across transitions", () => {
    const three = [clip(A, 0, 50, 0), clip(B, 50, 60, 20), clip(C, 60, 110, 20)];
    const found = check("video", three, [
      cut({ durationFrames: 10 }),
      cut({ id: id(61), fromItemId: B, toItemId: C, durationFrames: 12 }),
    ]);
    expect(found).toEqual([
      {
        path: [...AT, "transitions", 1, "durationFrames"],
        message: `Transition ${id(61)} is too long: item ${B} is 10 frames, but the transitions on it need 11`,
      },
    ]);
  });

  test("flags non-fade audio kinds at the kind field and still checks handles", () => {
    const items = [sound(A, 0, 50, 0), sound(B, 50, 100, 2)];
    expect(check("audio", items, [cut({ kind: "wipeleft" })])).toEqual([
      {
        path: [...AT, "transitions", 0, "kind"],
        message: 'Audio transitions are crossfades: use kind "fade", not "wipeleft"',
      },
      {
        path: [...AT, "transitions", 0],
        message: `Transition needs 8 frames of source before item ${B}'s in point; it has 2 (6 short)`,
      },
    ]);
  });

  test("counts a stretched audio head handle in source frames, rounded as render reads them", () => {
    const fade = [cut({ kind: "fade" })];
    // Head of 8 timeline frames at ratio 1.5 reads round(8 / 1.5) = 5 source frames.
    expect(check("audio", [sound(A, 0, 50, 0), sound(B, 50, 100, 5, 1.5)], fade)).toEqual([]);
    expect(messages("audio", [sound(A, 0, 50, 0), sound(B, 50, 100, 4, 1.5)], fade)).toEqual([
      `Transition needs 5 frames of source before item ${B}'s in point; it has 4 (1 short)`,
    ]);
    expect(messages("audio", [sound(A, 0, 50, 0), sound(B, 50, 100, 8, 0.5)], fade)).toEqual([
      `Transition needs 16 frames of source before item ${B}'s in point; it has 8 (8 short)`,
    ]);
  });

  test("checks a stretched audio tail handle in timeline frames when the length is known", () => {
    const fade = [cut({ kind: "fade" })];
    const items = [sound(A, 0, 50, 0, 2), sound(B, 50, 100, 20)];
    // A reads 25 source frames; 4 spare last 8 timeline frames, exactly the tail.
    expect(check("audio", items, fade, 29)).toEqual([]);
    expect(messages("audio", items, fade, 28)).toEqual([
      `Transition needs 8 frames of source after item ${A}'s out point; it has 6 (2 short)`,
    ]);
    expect(check("audio", items, fade)).toEqual([]);
  });

  test("refuses nested-sequence items before checking handles, and images need none", () => {
    const nested = clip(B, 50, 100, 0, { source: { kind: "sequence", sequenceId: id(11) } });
    expect(messages("video", [clip(A, 0, 50, 0), nested], [cut()], 50)).toEqual([
      `Transitions can't use nested-sequence items yet (item ${B})`,
    ]);
    const image = { id: B, kind: "image", range: { in: t(50), out: t(100) }, assetId: ASSET };
    expect(check("video", [clip(A, 0, 50, 0), image as Loose], [cut()], 200)).toEqual([]);
  });
});
