import { describe, expect, test } from "bun:test";
import { createCanvas } from "@napi-rs/canvas";
import { DEFAULT_STYLE_PRESET, drawGraphicsFrame, type OverlayItem } from "./index";
import type { CaptionItem } from "./timeline";
import { t, textItem } from "./draw-fixtures";

describe("styled captions", () => {
  const W = 540;
  const H = 960;
  const words = [
    { text: "one", startFrame: 0, endFrame: 8 },
    { text: "two", startFrame: 10, endFrame: 18 },
    { text: "three", startFrame: 20, endFrame: 28 },
  ];
  const caption = (extra: Partial<CaptionItem> = {}): CaptionItem => ({
    id: "00000000-0000-4000-8000-000000000009",
    kind: "caption",
    range: { in: t(100), out: t(200) },
    text: "one two three",
    words,
    ...extra,
  });
  const draw = (items: OverlayItem[], frame?: number) => {
    const canvas = createCanvas(W, H);
    drawGraphicsFrame(canvas.getContext("2d"), items, W, H, { frame });
    return canvas.data();
  };
  // Mean x of pixels painted exactly in one colour, or NaN when none are.
  const centreOf = (data: Uint8Array, [r, g, b]: number[]) => {
    let sum = 0;
    let n = 0;
    for (let p = 0; p < data.length; p += 4)
      if (data[p] === r && data[p + 1] === g && data[p + 2] === b && data[p + 3] === 255) {
        sum += (p / 4) % W;
        n++;
      }
    return n ? sum / n : Number.NaN;
  };
  const inkRows = (data: Uint8Array) => {
    const rows = new Set<number>();
    for (let p = 3; p < data.length; p += 4) if (data[p]! > 0) rows.add(Math.floor(p / 4 / W));
    return rows.size;
  };
  const ACCENT = [0xff, 0x5a, 0x36];

  test("the active word is drawn in activeFill and the highlight moves with speech", () => {
    const first = centreOf(draw([caption()], 103), ACCENT);
    const second = centreOf(draw([caption()], 113), ACCENT);
    const third = centreOf(draw([caption()], 125), ACCENT);
    expect(first).toBeLessThan(second);
    expect(second).toBeLessThan(third);
    expect(first).toBeLessThan(W / 2);
    expect(third).toBeGreaterThan(W / 2);
    // Past the last word's end and hold, nothing is highlighted.
    expect(centreOf(draw([caption()], 160), ACCENT)).toBeNaN();
  });

  test("an item's own look overrides the preset", () => {
    const data = draw([caption({ look: { activeFill: "#00ff00" } })], 113);
    expect(centreOf(data, [0, 255, 0])).toBeGreaterThan(0);
    expect(centreOf(data, ACCENT)).toBeNaN();
  });

  test("a lifted word draws taller ink once it has lifted", () => {
    const one = (lift: boolean) =>
      caption({
        text: "Big",
        words: [
          { text: "Big", startFrame: 0, endFrame: 20, ...(lift ? { lift: true as const } : {}) },
        ],
      });
    expect(inkRows(draw([one(true)], 150))).toBeGreaterThan(inkRows(draw([one(false)], 150)));
  });

  test("mid-ease drawing is byte-identical across two runs, and a no-frame still is stable", () => {
    expect(draw([caption()], 112.5)).toEqual(draw([caption()], 112.5));
    const still = draw([caption()]);
    expect(still).toEqual(draw([caption()]));
    expect(centreOf(still, ACCENT)).toBeNaN();
  });

  // Left and right edge of the pixels painted exactly in one colour; undefined when none are.
  const edgesOf = (data: Uint8Array, [r, g, b, a = 255]: number[]) => {
    let [left, right] = [W, -1];
    for (let p = 0; p < data.length; p += 4)
      if (data[p] === r && data[p + 1] === g && data[p + 2] === b && data[p + 3] === a) {
        left = Math.min(left, (p / 4) % W);
        right = Math.max(right, (p / 4) % W);
      }
    return right < 0 ? undefined : { left, right };
  };
  const GREEN = [0, 255, 0];
  const boxed = (look: CaptionItem["look"]) =>
    caption({
      look: { boxFill: "#00ff00", boxOpacity: 1, outlineWidth: 0, highlight: "none", ...look },
    });

  test("a line box spans the whole line, a word box only the words shown so far", () => {
    const line = edgesOf(draw([boxed({ box: "line", upcoming: "hide" })], 108), GREEN)!;
    const word = edgesOf(draw([boxed({ box: "word", upcoming: "hide" })], 108), GREEN)!;
    expect(Math.abs(line.left - (W - 1 - line.right))).toBeLessThanOrEqual(2);
    expect(Math.abs(word.left - line.left)).toBeLessThanOrEqual(1);
    expect(word.right).toBeLessThan(W / 2);
    const all = edgesOf(draw([boxed({ box: "word", upcoming: "hide" })], 160), GREEN)!;
    expect(Math.abs(all.right - line.right)).toBeLessThanOrEqual(1);
    expect(edgesOf(draw([boxed({ box: "none" })], 108), GREEN)).toBeUndefined();
  });

  test("boxOpacity fades the box but not the words", () => {
    for (const box of ["line", "word"] as const) {
      const data = draw([boxed({ box, boxOpacity: 0.4, fill: "#ff0000" })], 160);
      // Canvas bytes are premultiplied: 40% of 255 is 102.
      expect(edgesOf(data, [0, 102, 0, 102])).toBeDefined();
      expect(edgesOf(data, GREEN)).toBeUndefined();
      expect(edgesOf(data, [255, 0, 0])).toBeDefined();
    }
  });

  test("the pill sits behind the active word only and moves with speech", () => {
    const pill = boxed({ highlight: "pill", activeFill: "#0000ff", fill: "#ff0000" });
    const at = (frame: number) => edgesOf(draw([pill], frame), [0, 0, 255]);
    const [first, second, third] = [at(108)!, at(117)!, at(127)!];
    expect(first.right).toBeLessThan(W / 2);
    expect(first.left).toBeLessThan(second.left);
    expect(second.left).toBeLessThan(third.left);
    expect(second.right).toBeLessThan(third.right);
    // The word on the pill keeps the normal text colour.
    const red = edgesOf(draw([pill], 108), [255, 0, 0])!;
    expect(red.left).toBeGreaterThan(first.left);
    expect(red.left).toBeLessThan(first.right);
    expect(at(160)).toBeUndefined();
  });
});

describe("text layer styling", () => {
  // Records what the drawing code sets and calls; text measures half its font size per character.
  const measured: string[] = [];
  function record(layer: object, height = 72, width = 128, extra: object = {}) {
    measured.length = 0;
    const log: string[] = [];
    const state: Record<string, unknown> = {};
    const ctx = new Proxy(state, {
      get(_t, key: string) {
        if (key in state) return state[key];
        if (key === "measureText")
          return (s: string) => {
            const size = parseFloat(/([\d.]+)px/.exec(String(state.font))![1]!);
            measured.push(s);
            // The top baseline sits 0.8 of the size above the alphabetic one.
            const ascent = state.textBaseline === "top" ? -0.1 : 0.7;
            return { width: s.length * size * 0.5, actualBoundingBoxAscent: ascent * size };
          };
        return (...args: unknown[]) => log.push(`${key}(${args.join(",")})`);
      },
      set(_t, key: string, value) {
        state[key] = value;
        log.push(`${key}=${value}`);
        return true;
      },
    }) as unknown as Parameters<typeof drawGraphicsFrame>[0];
    const recorded = textItem(layer);
    const transform = { ...recorded.transform, ...extra };
    drawGraphicsFrame(ctx, [{ ...recorded, transform }], width, height);
    return log;
  }
  const type = DEFAULT_STYLE_PRESET.type;
  const tracking = (log: string[]) => log.filter((l) => l.startsWith("letterSpacing="));
  const saves = (log: string[]) => log.filter((l) => l === "save()").length;

  test("a plain layer sets no tracking and adds no save of its own", () => {
    const log = record({});
    expect(tracking(log)).toEqual([]);
    expect(saves(log)).toBe(1);
  });

  test("display role uses display tracking inside its own save", () => {
    const log = record({ role: "display", step: 2 });
    expect(tracking(log).at(-1)).toBe(
      `letterSpacing=${(parseFloat(/([\d.]+)px/.exec(log.filter((l) => l.startsWith("font=")).at(-1)!)![1]!) * type.displayTrackingPercent) / 100}px`,
    );
    expect(saves(log)).toBe(2);
    expect(log.at(-2)).toBe("restore()");
  });

  test("small steps get small tracking, others none", () => {
    expect(tracking(record({ role: "body", step: -1 })).at(-1)).not.toBe("letterSpacing=0px");
    expect(tracking(record({ role: "body", step: 0 })).at(-1)).toBe("letterSpacing=0px");
    expect(tracking(record({ step: 1 })).at(-1)).toBe("letterSpacing=0px");
  });

  test("centred text uses center alignment and lines past the frame bottom are dropped", () => {
    const log = record({
      text: "one\ntwo\nthree\nfour",
      align: "centre",
      box: { xPermille: 0, yPermille: 990, widthPermille: 1000, heightPermille: 10 },
    });
    expect(log).toContain("textAlign=center");
    expect(log.filter((l) => l.startsWith("fillText(")).length).toBe(1);
  });

  test("weight, italic and width style the font used to fit, inside its own save", () => {
    const log = record({ weight: 900, italic: true, width: "expanded" });
    const fonts = log.filter((l) => l.startsWith("font="));
    expect(fonts.length).toBeGreaterThan(0);
    expect(fonts.every((f) => /^font=italic 900 [\d.]+px /.test(f))).toBe(true);
    // Setting font resets fontStretch, so each font is followed by the stretch.
    expect(log[log.indexOf(fonts.at(-1)!) + 1]).toBe("fontStretch=expanded");
    expect(saves(log)).toBe(2);
    expect(tracking(log)).toEqual([]);
  });

  test("an outline strokes every line with a round join before filling it", () => {
    const log = record({ text: "one\ntwo", outline: { color: "#ff0000", widthPermille: 50 } });
    const strokes = log.flatMap((l, i) => (l.startsWith("strokeText(") ? [i] : []));
    const fills = log.flatMap((l, i) => (l.startsWith("fillText(") ? [i] : []));
    expect(strokes.length).toBe(2);
    expect(fills.length).toBe(2);
    expect(Math.max(...strokes)).toBeLessThan(Math.min(...fills));
    expect(log).toContain("lineJoin=round");
    expect(log).toContain("strokeStyle=#ff0000");
    const size = parseFloat(
      /([\d.]+)px/.exec(log.filter((l) => l.startsWith("font=")).at(-1)!)![1]!,
    );
    expect(log).toContain(`lineWidth=${(2 * 50 * size) / 1000}`);
    expect(log.at(-2)).toBe("restore()");
  });

  test("a plain layer keeps its legacy font string and sets no stretch or stroke", () => {
    const log = record({});
    expect(log.filter((l) => l.startsWith("font=")).every((f) => /^font=[\d.]+px /.test(f))).toBe(
      true,
    );
    expect(log.some((l) => /^(fontStretch|lineJoin|strokeText)/.test(l))).toBe(false);
  });

  // Drawn text with the font size, alignment and baseline in force at each call.
  function drawn(log: string[], method = "fillText") {
    const now: Record<string, string> = {};
    return log.flatMap((l) => {
      const set = /^(font|textAlign|textBaseline|lineWidth)=(.*)$/.exec(l);
      if (set) now[set[1]!] = set[2]!;
      const call = new RegExp(`^${method}\\((.*),([^,]+),([^,]+)\\)$`).exec(l);
      if (!call) return [];
      return [
        {
          text: call[1]!,
          x: Number(call[2]),
          y: Number(call[3]),
          size: parseFloat(/([\d.]+)px/.exec(now.font!)![1]!),
          align: now.textAlign,
          baseline: now.textBaseline,
          stroke: Number(now.lineWidth),
        },
      ];
    });
  }
  const box = { xPermille: 100, yPermille: 100, widthPermille: 500, heightPermille: 500 };
  const unit = { text: "HR", sizePermille: 250 };
  const value = { text: "359", fontSizePermille: 100, box, suffix: unit };

  test("a suffix follows the last line on the same baseline at its own size", () => {
    const [v, u, ...rest] = drawn(record({ ...value, align: "left" }, 1000, 1000));
    expect(rest).toEqual([]);
    expect(v).toMatchObject({ text: "359", x: 100, y: 100, size: 100, baseline: "top" });
    expect(u).toMatchObject({ text: "HR", x: 250, size: 25, align: "left" });
    expect(u!.baseline).toBe("alphabetic");
    expect(u!.y).toBeCloseTo(180); // 0.8 of 100 below the top
  });

  test("centred, value and suffix are centred as one and earlier lines stay centred", () => {
    const log = record({ ...value, text: "Total\n359", align: "centre" }, 1000, 1000);
    const [first, v, u] = drawn(log);
    expect(first).toMatchObject({ text: "Total", x: 350, align: "center" });
    expect(v).toMatchObject({ text: "359", align: "left", x: 350 - (150 + 25) / 2 });
    expect(u!.x).toBe(v!.x + 150);
  });

  test("the fitted size leaves room for the suffix", () => {
    const wide = { ...value, text: "3590000000", align: "left" };
    const plain = drawn(record({ ...wide, suffix: undefined }, 1000, 1000))[0]!;
    const [v, u] = drawn(record(wide, 1000, 1000));
    expect(plain.size).toBe(100);
    expect(v!.size).toBeLessThan(100);
    expect(u!.x + 2 * u!.size * 0.5).toBeLessThanOrEqual(600);
  });

  test("the last word wraps with its suffix", () => {
    const lines = { ...value, text: "aaaa bbbbb", align: "left" };
    expect(drawn(record({ ...lines, suffix: undefined }, 1000, 1000)).map((d) => d.text)).toEqual([
      "aaaa bbbbb",
    ]);
    expect(drawn(record(lines, 1000, 1000)).map((d) => d.text)).toEqual(["aaaa", "bbbbb", "HR"]);
  });

  test("a suffix outline scales with its size and every stroke comes before any fill", () => {
    const log = record({ ...value, outline: { color: "#ff0000", widthPermille: 50 } }, 1000, 1000);
    expect(drawn(log, "strokeText").map((d) => d.stroke)).toEqual([10, 2.5]);
    expect(log.map((l) => l.startsWith("strokeText(")).lastIndexOf(true)).toBeLessThan(
      log.findIndex((l) => l.startsWith("fillText(")),
    );
  });

  test("a suffix is dropped with its line", () => {
    const low = { ...box, yPermille: 990, heightPermille: 10 };
    const log = record({ ...value, text: "one\ntwo", box: low }, 1000, 1000);
    expect(drawn(log).map((d) => d.text)).toEqual(["one"]);
  });

  test("a layer without a suffix measures and draws as before", () => {
    const log = record({ text: "Hi you", align: "centre" }, 1000, 1000);
    expect(measured).toEqual(["Hi you", "Hi you"]);
    expect(log).toEqual([
      "clearRect(0,0,1000,1000)",
      "save()",
      "translate(500,500)",
      "scale(1,1)",
      "translate(-500,-500)",
      "globalAlpha=1",
      "fillStyle=#ffffff",
      "font=120px Inter",
      "textAlign=center",
      "textBaseline=top",
      "fillText(Hi you,500,50)",
      "restore()",
    ]);
  });

  describe("counting", () => {
    const count = { from: 0, to: 359 };
    const layer = { ...value, text: "Now {count} up", align: "left", count };
    const at = (extra: object, countPermille?: number) =>
      record({ ...layer, ...extra }, 1000, 1000, { countPermille });
    const digits = (log: string[]) => drawn(log).filter((d) => /^[-.\d]$/.test(d.text));
    const others = (log: string[]) => drawn(log).filter((d) => !/^[-.\d]$/.test(d.text));
    const shown = (log: string[]) =>
      digits(log)
        .map((d) => d.text)
        .join("");

    test("the value fills the placeholder, and no value means the final one", () => {
      expect([0, 500, 1000, undefined].map((p) => shown(at({}, p)))).toEqual([
        "0",
        "180",
        "359",
        "359",
      ]);
    });

    test.each([
      ["left", {}],
      ["centred", { align: "centre" }],
      ["wrapped", { text: "Total so far for this month {count} done", align: "centre" }],
      ["shrunk", { text: "Totals: {count}", fontSizePermille: 400 }],
      ["broken by character", { text: "Incomprehensibilities{count}", fontSizePermille: 900 }],
      ["decimals", { count: { from: -12.5, to: 7.25, decimals: 2 } }],
    ])("nothing around the number moves or resizes: %s", (_name, extra) => {
      const end = at(extra, 1000);
      const column = (log: string[]) =>
        new Map(digits(log).map((d, i, all) => [all.length - i, d]));
      const last = column(end);
      for (const p of [0, 13, 250, 500, 777, 999]) {
        const now = at(extra, p);
        expect(others(now)).toEqual(others(end));
        for (const [place, d] of column(now)) {
          const there = last.get(place);
          if (!there || d.text === "-" || there.text === "-") continue;
          expect(d.x).toBeCloseTo(there.x);
          expect([d.y, d.size]).toEqual([there.y, there.size]);
        }
      }
    });

    test("a line holding the number is centred as a whole", () => {
      const [before, , , , after] = drawn(at({ align: "centre", suffix: undefined }, 1000));
      // "Now " + 3 digits + " up" at 50 a character, centred on 350.
      expect(before).toMatchObject({ text: "Now ", x: 100, align: "left" });
      expect(after).toMatchObject({ text: " up", x: 100 + 200 + 150 });
    });

    test("strokes for every digit come before any fill", () => {
      const log = at({ outline: { color: "#ff0000", widthPermille: 50 } }, 1000);
      expect(log.map((l) => l.startsWith("strokeText(")).lastIndexOf(true)).toBeLessThan(
        log.findIndex((l) => l.startsWith("fillText(")),
      );
    });

    test("{count} without a count is drawn as written", () => {
      expect(drawn(at({ text: "{count}", count: undefined }))[0]!.text).toBe("{count}");
    });

    test("on a real canvas digits keep their place in a proportional font, run after run", () => {
      const draw = (countPermille: number) => {
        const canvas = createCanvas(600, 200);
        const counting = textItem({
          text: "{count}",
          count: { from: 111, to: 888 },
          suffix: { text: "|", sizePermille: 1000 },
          fontSizePermille: 600,
          align: "centre",
        });
        const transform = { ...counting.transform, countPermille };
        drawGraphicsFrame(canvas.getContext("2d"), [{ ...counting, transform }], 600, 200);
        return canvas.data();
      };
      const suffixInk = (data: Uint8Array) => {
        for (let x = 599; x >= 0; x--)
          for (let y = 0; y < 200; y++) if (data[(y * 600 + x) * 4 + 3]! > 127) return x;
        return -1;
      };
      expect(suffixInk(draw(0))).toBeGreaterThan(300);
      expect(suffixInk(draw(0))).toBe(suffixInk(draw(1000)));
      expect(Buffer.compare(draw(400), draw(400))).toBe(0);
      expect(Buffer.compare(draw(400), draw(410))).not.toBe(0);
    });
  });

  test("on a real canvas the suffix stands on the value's baseline", () => {
    const canvas = createCanvas(1000, 1000);
    const layer = { ...value, text: "H", fontSizePermille: 200, align: "left", color: "#ffffff" };
    drawGraphicsFrame(
      canvas.getContext("2d"),
      [textItem({ ...layer, suffix: { text: " H", sizePermille: 300 } })],
      1000,
      1000,
    );
    const data = canvas.data();
    const lowest = Array.from({ length: 1000 }, (_, x) => {
      for (let y = 999; y >= 0; y--) if (data[(y * 1000 + x) * 4 + 3]! > 127) return y;
      return -1;
    }).filter((y) => y >= 0);
    // Stems and crossbars: the first and last inked columns are the value's and the unit's stems.
    expect(Math.abs(lowest[2]! - lowest.at(-3)!)).toBeLessThanOrEqual(1);
  });
});
