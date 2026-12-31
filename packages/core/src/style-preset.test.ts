import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { z } from "zod";
import {
  applyCommands,
  DEFAULT_STYLE_PRESET,
  lookPreset,
  motionBlurFrom,
  projectStyle,
  resolveStylePreset,
} from "./index";
import before from "./style-preset.fixtures.json";
import { LOOKS, stylePresetSchema, type StylePresetOverrides } from "./style-preset";
import { LOOK_NAMES } from "./timeline";

describe("style preset", () => {
  test("the default is frozen in type and at runtime", () => {
    expect(() => {
      // @ts-expect-error DEFAULT_STYLE_PRESET is readonly
      DEFAULT_STYLE_PRESET.pacing.shotMinS = 2;
    }).toThrow();
  });

  test("the default parses", () => {
    expect(stylePresetSchema.parse(DEFAULT_STYLE_PRESET)).toEqual(DEFAULT_STYLE_PRESET);
    expect(resolveStylePreset()).toEqual(DEFAULT_STYLE_PRESET);
  });

  test("one field override keeps every other field", () => {
    const p = resolveStylePreset({ caption: { readingSpeedWide: 20 } });
    expect(p.caption.readingSpeedWide).toBe(20);
    expect({ ...p.caption, readingSpeedWide: 17 }).toEqual(DEFAULT_STYLE_PRESET.caption);
    expect(p.pacing).toEqual(DEFAULT_STYLE_PRESET.pacing);
    expect(p.mix).toEqual(DEFAULT_STYLE_PRESET.mix);
    expect(p.motion).toEqual(DEFAULT_STYLE_PRESET.motion);
  });

  test("caption word, line and per-word caps are overridable", () => {
    const p = resolveStylePreset({
      caption: { maxWordsVertical: 6, maxLinesWide: 1, minOnScreenPerWordVerticalS: 0.4 },
    });
    expect(p.caption).toMatchObject({
      maxWordsVertical: 6,
      maxWordsWide: 12,
      maxLinesVertical: 1,
      maxLinesWide: 1,
      minOnScreenPerWordVerticalS: 0.4,
    });
    expect(() => resolveStylePreset({ caption: { maxLinesWide: 3 } })).toThrow();
    expect(() => resolveStylePreset({ caption: { maxWordsWide: 0 } })).toThrow();
  });

  test("creative values outside the default range are accepted", () => {
    const p = resolveStylePreset({ pacing: { shotMaxS: 30 } });
    expect(p.pacing.shotMaxS).toBe(30);
  });

  test("overrides do not mutate the default", () => {
    const before = structuredClone(DEFAULT_STYLE_PRESET);
    resolveStylePreset({ mix: { integratedLufs: -14 } });
    expect(DEFAULT_STYLE_PRESET).toEqual(before);
  });

  test("broken values are rejected", () => {
    expect(() => resolveStylePreset({ pacing: { shotMinS: -1 } })).toThrow();
    expect(() => resolveStylePreset({ pacing: { shotMinS: 9 } })).toThrow(/shotMinS/);
    expect(() => resolveStylePreset({ caption: { minGapFrames: 1.5 } })).toThrow();
  });

  test("an unknown top-level group is rejected, naming the key", () => {
    const typo = { captions: { readingSpeedWide: 99 } } as unknown as Parameters<
      typeof resolveStylePreset
    >[0];
    expect(() => resolveStylePreset(typo)).toThrow(/captions/);
  });

  test("an undefined override keeps the default", () => {
    expect(
      resolveStylePreset({ caption: { readingSpeedWide: undefined } }).caption.readingSpeedWide,
    ).toBe(17);
  });

  test("motion blur defaults to 8 samples, up to 64 where fast, over a 180 degree centred shutter", () => {
    const usual = { samples: 8, most: 64, shutter: 0.5, start: "centred" as const };
    expect(motionBlurFrom(resolveStylePreset().motion)).toEqual(usual);
    expect(motionBlurFrom(resolveStylePreset({ motion: { blurSamples: "auto" } }).motion)).toEqual(
      usual,
    );
  });

  test("a set number of samples is kept as it is", () => {
    for (const blurSamples of [1, 8, 32, 64])
      expect(motionBlurFrom(resolveStylePreset({ motion: { blurSamples } }).motion)).toEqual({
        samples: blurSamples,
        shutter: 0.5,
        start: "centred",
      });
    expect(resolveStylePreset({ motion: { blurStart: "frame" } }).motion.blurStart).toBe("frame");
  });

  test("impossible motion blur values are rejected", () => {
    expect(() => resolveStylePreset({ motion: { blurShutter: 0 } })).toThrow();
    expect(() => resolveStylePreset({ motion: { blurShutter: 1.5 } })).toThrow();
    expect(() => resolveStylePreset({ motion: { blurSamples: 0 } })).toThrow();
    expect(() => resolveStylePreset({ motion: { blurSamples: 65 } })).toThrow("<=64");
    for (const blurSamples of [2.5, "fast" as unknown as "auto"])
      expect(() => resolveStylePreset({ motion: { blurSamples } })).toThrow(
        /expected \\?"auto\\?" or a whole number from 1 to 64/,
      );
  });

  test("entrance and exit default to pop and none, and any preset can be picked", () => {
    expect(resolveStylePreset().motion).toMatchObject({ entrance: "pop", exit: "none" });
    const p = resolveStylePreset({ motion: { entrance: "slam", exit: "rockSlide" } });
    expect(p.motion).toMatchObject({ entrance: "slam", exit: "rockSlide" });
    expect(resolveStylePreset({ motion: { entrance: "none" } }).motion.entrance).toBe("none");
    expect(() =>
      resolveStylePreset({ motion: { entrance: "wobble" as unknown as "pop" } }),
    ).toThrow();
  });
});

describe("type group", () => {
  test("overriding one role keeps the other roles and the scale", () => {
    const s = resolveStylePreset({ type: { roles: { display: "Anton" } } });
    expect(s.type.roles).toEqual({ ...DEFAULT_STYLE_PRESET.type.roles, display: "Anton" });
    expect(s.type.ratio).toBe(1.5);
  });

  test("an unknown family is rejected naming the bundled ones", () => {
    const bad = { ...DEFAULT_STYLE_PRESET.type.roles, text: "Comic Sans" };
    const result = stylePresetSchema.safeParse({
      ...DEFAULT_STYLE_PRESET,
      type: { ...DEFAULT_STYLE_PRESET.type, roles: bad },
    });
    expect(result.error?.issues[0]?.message).toMatch(
      /^unknown font family "Comic Sans"; bundled: Inter, .*JetBrains Mono$/,
    );
  });

  test("any bundled family works for any role", () => {
    expect(resolveStylePreset({ type: { roles: { text: "Anton" } } }).type.roles.text).toBe(
      "Anton",
    );
  });

  test("non-positive scale numbers are rejected", () => {
    expect(() => resolveStylePreset({ type: { ratio: 0 } })).toThrow();
    expect(() => resolveStylePreset({ type: { baseWide: -1 } })).toThrow();
  });
});

describe("colour group", () => {
  test("the default grade is neutral and parses", () => {
    expect(resolveStylePreset().colour.grade).toEqual({
      exposure: 0,
      contrast: 0,
      saturation: 0,
      temperature: 0,
      tint: 0,
      shadows: 0,
      highlights: 0,
      cubeIntensity: 1,
      gradeGraphics: false,
    });
  });

  test("overriding one colour or one grade field keeps the rest", () => {
    const s = resolveStylePreset({
      colour: { palette: { accent: "#00FF88" }, grade: { exposure: 0.5 } },
    });
    expect(s.colour.palette).toEqual({ ...DEFAULT_STYLE_PRESET.colour.palette, accent: "#00FF88" });
    expect(s.colour.grade).toEqual({ ...DEFAULT_STYLE_PRESET.colour.grade, exposure: 0.5 });
  });

  test("a value that is not a colour is rejected naming it", () => {
    const message = (palette: Record<string, string>) =>
      stylePresetSchema.safeParse({
        ...DEFAULT_STYLE_PRESET,
        colour: { ...DEFAULT_STYLE_PRESET.colour, palette },
      }).error?.issues[0]?.message;
    const palette = DEFAULT_STYLE_PRESET.colour.palette;
    expect(message({ ...palette, ink: "red" })).toBe('not a colour: "red" (expected #rrggbb)');
    expect(message({ ...palette, bg: "#12345" })).toBe('not a colour: "#12345" (expected #rrggbb)');
    expect(() => resolveStylePreset({ colour: { palette: { ink: "red" } } })).toThrow();
  });

  test("an unknown key inside colour is rejected, not dropped", () => {
    const typo = { colour: { pallete: { ink: "#000000" } } } as unknown as Parameters<
      typeof resolveStylePreset
    >[0];
    expect(() => resolveStylePreset(typo)).toThrow(/pallete/);
  });

  test("an unknown key inside a group lists the allowed keys", () => {
    const message = (style: Record<string, unknown>) => {
      try {
        projectStyle({ style });
      } catch (error) {
        return (error as z.ZodError).issues.map((i) => i.message).join("\n");
      }
      return "accepted";
    };
    expect(message({ type: { fonts: { accent: "Instrument Serif" } } })).toBe(
      "unknown style preset key: type.fonts (expected roles (display, text, accent, mono), baseVertical, baseWide, ratio, displayLineHeight, displayTrackingPercent, smallTrackingPercent)",
    );
    expect(message({ type: { roles: { body: "Inter" } } })).toBe(
      "unknown style preset key: type.roles.body (expected display, text, accent, mono)",
    );
    expect(message({ colour: { palette: { background: "#000000" } } })).toBe(
      "unknown style preset key: colour.palette.background (expected bg, surface, ink, sub, accent, accent2)",
    );
    expect(message({ layout: { captionBand: { left: 0 } } })).toContain("(expected top, bottom)");
    // Optional keys have no default but are still listed.
    expect(message({ colour: { grade: { lut: "a.cube" } } })).toContain("cubePath");
    expect(message({ motionFeel: { speed: 1 } })).toContain("(expected moveSeconds, gapSeconds");
    // A bad value keeps its own message.
    expect(message({ type: { ratio: "big" } })).toBe(
      "Invalid input: expected number, received string",
    );
  });

  test("impossible grade values are rejected", () => {
    expect(() => resolveStylePreset({ colour: { grade: { cubeIntensity: 1.5 } } })).toThrow();
    expect(() => resolveStylePreset({ colour: { grade: { saturation: -2 } } })).toThrow();
  });

  test("gradeGraphics can be turned on and must be a boolean", () => {
    const on = resolveStylePreset({ colour: { grade: { gradeGraphics: true } } });
    expect(on.colour.grade.gradeGraphics).toBe(true);
    const bad = { colour: { grade: { gradeGraphics: "yes" } } } as unknown as Parameters<
      typeof resolveStylePreset
    >[0];
    expect(() => resolveStylePreset(bad)).toThrow();
  });

  test("an extreme but valid grade is accepted", () => {
    const g = resolveStylePreset({ colour: { grade: { exposure: 6, contrast: 3 } } }).colour.grade;
    expect(g).toMatchObject({ exposure: 6, contrast: 3 });
  });
});

describe("layout group", () => {
  test("defaults carry a caption band, alignment and max text width", () => {
    const { layout } = resolveStylePreset();
    expect(layout.captionBand.top).toBeLessThan(layout.captionBand.bottom);
    expect(layout.align).toBe("left");
    expect(layout.maxTextWidth).toBe(0.9);
  });

  test("one caption band edge override keeps the other", () => {
    const { layout } = resolveStylePreset({ layout: { captionBand: { top: 0.6 } } });
    expect(layout.captionBand).toEqual({ ...DEFAULT_STYLE_PRESET.layout.captionBand, top: 0.6 });
    expect(layout.align).toBe(DEFAULT_STYLE_PRESET.layout.align);
  });

  test("unknown layout keys and an upside-down caption band are rejected", () => {
    const typo = { layout: { gridColumns: 3 } } as unknown as Parameters<
      typeof resolveStylePreset
    >[0];
    expect(() => resolveStylePreset(typo)).toThrow(/gridColumns/);
    expect(() => resolveStylePreset({ layout: { captionBand: { top: 0.95 } } })).toThrow(
      /captionBand/,
    );
  });
});

describe("caption look", () => {
  test("defaults to a bold outlined karaoke look in palette colours", () => {
    expect(DEFAULT_STYLE_PRESET.captionLook).toMatchObject({
      weight: 800,
      fill: "ink",
      activeFill: "accent",
      highlight: "colour",
      upcoming: "dim",
      wordEasing: "snappy",
    });
  });

  test("taste values are accepted, broken colours and easings are rejected", () => {
    const p = resolveStylePreset({
      captionLook: {
        activeFill: "#00ff00",
        box: "line",
        liftScale: 3,
        wordEasing: "spring(0.2,400)",
      },
    });
    expect(p.captionLook).toMatchObject({ activeFill: "#00ff00", box: "line", liftScale: 3 });
    expect(p.captionLook.fill).toBe("ink");
    expect(() => resolveStylePreset({ captionLook: { fill: "red" } })).toThrow(/not a colour/);
    expect(() => resolveStylePreset({ captionLook: { liftEasing: "wobbly" } })).toThrow(
      /Unknown easing/,
    );
    expect(() => resolveStylePreset({ captionLook: { weight: 1000 } })).toThrow();
  });
});

const FIRST_LOOKS: readonly string[] = ["punch", "editorial", "tech", "warm", "playful"];

describe("looks", () => {
  test("every look file is listed and resolves through the strict schema", () => {
    const files = readdirSync(join(import.meta.dir, "looks")).map((f) => f.replace(/\.json$/, ""));
    expect(files.sort()).toEqual([...LOOK_NAMES].sort());
    for (const name of LOOK_NAMES) {
      const look = lookPreset(name);
      expect(stylePresetSchema.parse(look)).toEqual(look);
      // Each look sets every group the look.md table names; the STYLE-2 ones set the new four too.
      const first = ["captionLook", "colour", "layout", "motion", "motionFeel", "pacing", "type"];
      const added = ["density", "shape", "texture"];
      const groups = FIRST_LOOKS.includes(name) ? first : [...first, ...added];
      expect(Object.keys(LOOKS[name]).sort()).toEqual(groups.sort());
    }
  });

  test("existing looks resolve exactly as before", () => {
    const pinned = {
      punch: "463f9a61c30a166b",
      editorial: "52374af684b04662",
      tech: "f49015f1e3cf4fba",
      warm: "31a341538d208887",
      playful: "bfd56395ce2f7627",
      gallery: "77c3f7e53b6fe6e0",
      collage: "1698adaeff78cc1b",
      brutalist: "189167ca8fd737f2",
    };
    for (const [name, hash] of Object.entries(pinned)) {
      // Groups added since the pins must be at their default, so the pins stay.
      const { grain, ...style } = lookPreset(name);
      expect(grain).toEqual(DEFAULT_STYLE_PRESET.grain);
      // The default blur was 8 samples when these were pinned.
      expect(style.motion.blurSamples).toBe("auto");
      const json = JSON.stringify({
        ...style,
        // Each look got its own of these two later; both only shape new edits.
        pacing: DEFAULT_STYLE_PRESET.pacing,
        motionFeel: before.motionFeelBeforePace2[name as keyof typeof pinned],
        motion: { ...style.motion, blurSamples: 8 },
      });
      expect({ name, hash: createHash("sha256").update(json).digest("hex").slice(0, 16) }).toEqual({
        name,
        hash,
      });
    }
  });

  test("each look paces and eases in its own way, fast ones faster than calm ones", () => {
    const looks = LOOK_NAMES.map((name) => ({ name, ...lookPreset(name) }));
    const own = looks.map(({ pacing, motionFeel }) => JSON.stringify([pacing, motionFeel]));
    expect(new Set(own).size).toBe(LOOK_NAMES.length);
    for (const { pacing, motionFeel } of looks) {
      expect(pacing).not.toEqual(DEFAULT_STYLE_PRESET.pacing);
      const { arriveEasing, leaveEasing, travelEasing } = motionFeel;
      expect([arriveEasing, leaveEasing, travelEasing]).not.toContain(undefined);
      expect(leaveEasing).not.toBe(arriveEasing!);
    }
    const [punch, gallery] = [lookPreset("punch"), lookPreset("gallery")];
    expect(punch.pacing.shotDefaultS).toBeLessThan(gallery.pacing.shotDefaultS / 2);
    expect(punch.motionFeel.moveSeconds!).toBeLessThan(gallery.motionFeel.moveSeconds! / 2);
  });

  test("the first five looks take the default shape, texture and density", () => {
    for (const name of FIRST_LOOKS) {
      const { shape, texture, density } = lookPreset(name);
      expect({ shape, texture, density }).toEqual({
        shape: DEFAULT_STYLE_PRESET.shape,
        texture: DEFAULT_STYLE_PRESET.texture,
        density: DEFAULT_STYLE_PRESET.density,
      });
    }
  });

  test("relay carries the measured clip 08 values", () => {
    const { colour, type, motionFeel, shape, texture, density, layout, captionLook } =
      lookPreset("relay");
    expect(colour.palette).toMatchObject({ bg: "#f5f5f5", ink: "#000000", accent: "#fc6000" });
    expect(colour.grade).toEqual(DEFAULT_STYLE_PRESET.colour.grade);
    expect(new Set(Object.values(type.roles))).toEqual(new Set(["Inter"]));
    expect(motionFeel).toMatchObject({ moveSeconds: 0.4, gapSeconds: 0.13, change: "morph" });
    expect(shape.shadow).toMatchObject({ blurPermille: 40, offsetYPermille: 10 });
    expect(texture.kind).toBe("none");
    expect(density.elementsPerShot).toBe(3);
    expect(layout.align).toBe("centre");
    expect(captionLook).toMatchObject({ box: "none", outlineWidth: 0, fill: "ink" });
  });

  test("layers go default → look → project → shot → item", () => {
    const look = lookPreset("punch");
    expect(look.type.roles.display).toBe("Anton");
    expect(look.type.roles.text).toBe(DEFAULT_STYLE_PRESET.type.roles.text);
    expect(look.mix).toEqual(DEFAULT_STYLE_PRESET.mix);

    const project: StylePresetOverrides = {
      colour: { palette: { accent: "#111111" } },
      motion: { entrance: "pop" },
    };
    const shot: StylePresetOverrides = {
      colour: { palette: { accent: "#222222", accent2: "#333333" } },
    };
    const item: StylePresetOverrides = {
      colour: { palette: { accent: "#444444" } },
      type: { roles: { display: "Inter" } },
    };
    const p = resolveStylePreset([project, shot, item], look);
    expect(p.colour.palette.accent).toBe("#444444");
    expect(p.colour.palette.accent2).toBe("#333333");
    expect(p.motion.entrance).toBe("pop");
    expect(p.type.roles.display).toBe("Inter");
    expect(p.colour.palette.bg).toBe(look.colour.palette.bg);
  });

  test("every group a look sets can be overridden", () => {
    for (const name of LOOK_NAMES) {
      const p = resolveStylePreset(
        [
          {
            type: { roles: { display: "Inter" }, ratio: 1.2 },
            colour: { palette: { bg: "#123456" }, grade: { contrast: 0 } },
            layout: { align: "left" },
            captionLook: { highlight: "pill", role: "text" },
            motion: { entrance: "none", exit: "none" },
          },
        ],
        lookPreset(name),
      );
      expect(p.type.roles.display).toBe("Inter");
      expect(p.type.ratio).toBe(1.2);
      expect(p.colour.palette.bg).toBe("#123456");
      expect(p.colour.grade.contrast).toBe(0);
      expect(p.layout.align).toBe("left");
      expect(p.captionLook.highlight).toBe("pill");
      expect(p.motion.entrance).toBe("none");
    }
  });

  test("no look and no layers is the default", () => {
    expect(projectStyle({})).toBe(DEFAULT_STYLE_PRESET);
    expect(resolveStylePreset([])).toEqual(DEFAULT_STYLE_PRESET);
    expect(projectStyle({ look: "tech" })).toEqual(lookPreset("tech"));
  });

  test("an unknown look is a clear error", () => {
    expect(() => lookPreset("neon")).toThrow(
      'unknown look "neon"; looks: punch, editorial, tech, warm, playful, gallery, collage, brutalist, relay',
    );
    expect(() => projectStyle({ look: "neon" })).toThrow('unknown look "neon"');
  });
});

describe("STYLE-2 groups", () => {
  test("merge per field through the layers", () => {
    const p = resolveStylePreset([
      { shape: { strokeWidthPermille: 9, dashPermille: [10, 6] }, motionFeel: { overlap: 0.2 } },
      {
        shape: { dashPermille: null },
        motionFeel: { moveSeconds: 1.2, overlap: undefined },
        texture: { kind: "noise" },
        density: { elementsPerShot: 7 },
      },
    ]);
    expect(p.shape).toEqual({
      ...DEFAULT_STYLE_PRESET.shape,
      strokeWidthPermille: 9,
      dashPermille: null,
    });
    expect(p.motionFeel).toEqual({ moveSeconds: 1.2, overlap: 0.2 });
    expect(p.texture).toEqual({ ...DEFAULT_STYLE_PRESET.texture, kind: "noise" });
    expect(p.density.elementsPerShot).toBe(7);
  });

  test("broken values and unknown keys are rejected", () => {
    expect(() => resolveStylePreset({ shape: { strokeWidthPermille: 0 } })).toThrow();
    expect(() => resolveStylePreset({ motionFeel: { easing: "wobbly" } })).toThrow(/easing/);
    expect(() => resolveStylePreset({ texture: { kind: "stripes", colors: ["ink"] } })).toThrow(
      /2 to 4 colors/,
    );
    const typo = { density: { elements: 2 } } as unknown as StylePresetOverrides;
    expect(() => resolveStylePreset(typo)).toThrow();
  });
});

describe("project style overrides", () => {
  test("layer over the look and keep everything else", () => {
    const style = projectStyle({
      look: "punch",
      style: { pacing: { shotDefaultS: 2 }, colour: { palette: { bg: "#102030" } } },
    });
    expect(style.pacing.shotDefaultS).toBe(2);
    expect(style.colour.palette.bg).toBe("#102030");
    expect(style.type.roles.display).toBe(lookPreset("punch").type.roles.display);
  });

  test("a partial shot-length override that was valid over the defaults resolves on every look", () => {
    const values = [undefined, 0.3, 2, 5, 8];
    let checked = 0;
    for (const look of LOOK_NAMES) {
      const own = lookPreset(look).pacing;
      for (const shotMinS of values)
        for (const shotDefaultS of values)
          for (const shotMaxS of values) {
            const set = Object.fromEntries(
              Object.entries({ shotMinS, shotDefaultS, shotMaxS }).filter(([, v]) => v),
            );
            const ordered = (p: typeof own) =>
              p.shotMinS <= p.shotDefaultS && p.shotDefaultS <= p.shotMaxS;
            const resolve = () => projectStyle({ look, style: { pacing: set } }).pacing;
            if (ordered({ ...own, ...set })) {
              expect(resolve()).toEqual({ ...own, ...set });
            } else if (ordered({ ...DEFAULT_STYLE_PRESET.pacing, ...set })) {
              const pacing = resolve();
              expect(pacing).toMatchObject(set);
              expect(ordered(pacing)).toBe(true);
              checked++;
            } else {
              expect(resolve).toThrow(/shotMinS/);
            }
          }
    }
    expect(checked).toBeGreaterThan(0);
  });

  test("only the look's clashing shot lengths move, and only as far as needed", () => {
    const shots = (look: string, pacing: object) => {
      const p = projectStyle({ look, style: { pacing } }).pacing;
      return [p.shotMinS, p.shotDefaultS, p.shotMaxS];
    };
    expect(shots("punch", { shotDefaultS: 5 })).toEqual([0.5, 5, 5]);
    expect(shots("punch", { shotMinS: 2 })).toEqual([2, 2, 4]);
    expect(shots("gallery", { shotMaxS: 5 })).toEqual([3, 5, 5]);
    expect(shots("gallery", { shotDefaultS: 2 })).toEqual([2, 2, 14]);
  });

  test("a later layer never moves a shot length an earlier layer set", () => {
    const layers = [{ pacing: { shotDefaultS: 5 } }, { pacing: { shotMaxS: 4 } }];
    expect(() => resolveStylePreset(layers)).toThrow(/shotMinS/);
    expect(() => resolveStylePreset(layers, lookPreset("punch"))).toThrow(/shotMinS/);
  });

  test("an old punch project with one saved shot length still takes unrelated edits", () => {
    const uuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    const project: Parameters<typeof applyCommands>[0] = {
      id: uuid(1),
      name: "old",
      assets: [],
      look: "punch",
      style: { pacing: { shotDefaultS: 5 } },
      sequences: [
        {
          id: uuid(2),
          name: "s",
          rate: { numerator: 30, denominator: 1 },
          width: 1920,
          height: 1080,
          audioSampleRate: 48_000,
          tracks: [],
        },
      ],
      activeSequenceId: uuid(2),
    };
    const { project: edited } = applyCommands(project, [
      {
        type: "addTrack",
        sequenceId: uuid(2),
        index: 0,
        track: { id: uuid(3), kind: "graphics", items: [] },
      },
    ]);
    expect(edited.sequences[0]!.tracks).toHaveLength(1);
    expect(edited.style).toEqual({ pacing: { shotDefaultS: 5 } });
  });

  test("bad values and unknown keys are errors", () => {
    expect(() => projectStyle({ style: { colour: { palette: { bg: "red" } } } })).toThrow(
      "not a colour",
    );
    expect(() => projectStyle({ style: { sparkle: {} } })).toThrow("unknown style preset group");
  });
});
