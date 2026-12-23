// Named entrance/exit motions. Numbers ported from diffusion-studio-2 @9186df4
// lib/motion-presets.data.ts, which fitted them from third-party reference videos: numbers only,
// no assets. Units: x/y = box offset in box widths/heights, scale/opacity multiply rest, rotation
// degrees add to rest, times in seconds; keys without easing are linear; pivot is the box centre.
// Advice and defaults only: callers may pick any preset or "none".
import { z } from "zod";

export type PresetProp = "x" | "y" | "scale" | "rotation" | "opacity" | "draw" | "mask" | "morph";
// [time s, value, easing into the next key]
export type PresetKey = readonly [number, number, string?];
export type MotionPresetData = {
  readonly source: string;
  readonly duration: number;
  readonly tracks: Readonly<Partial<Record<PresetProp, readonly PresetKey[]>>>;
  // The mask shape the item gets, sized to cover its box at full mask scale.
  readonly mask?: "circle" | "chevron" | "rect";
};

export const MOTION_PRESETS = {
  slam: {
    source: "supah-coder-launch 12-e1",
    duration: 0.2708,
    tracks: {
      x: [
        [0, -0.169, "cubicBezier(0.2509,1.2201,0.5346,0.9369)"],
        [0.1815, 0],
      ],
      y: [
        [0, -0.0392, "cubicBezier(0.2468,0.7757,0.4822,0.7053)"],
        [0.087, 0],
      ],
      scale: [
        [0, 1.3309, "cubicBezier(0.1969,0.9238,0.1095,0.92)"],
        [0.2708, 1],
      ],
      rotation: [
        [0, 1.1132, "cubicBezier(0.0003,0.2871,0.6907,1.3395)"],
        [0.2667, 0],
      ],
      opacity: [[0, 1]],
    },
  },
  pop: {
    source: "headshot whats-card",
    duration: 0.2,
    tracks: {
      x: [
        [0, 0.5633, "cubicBezier(0.0268,0.6758,0.4616,0.9309)"],
        [0.2, 0],
      ],
      y: [
        [0, -0.5156],
        [0.0333, -0.2072, "cubicBezier(0.4064,0.0375,0.5612,1.0188)"],
        [0.1, -0.0844, "cubicBezier(0.1826,0.1329,0.2521,0.8739)"],
        [0.2, 0],
      ],
      scale: [
        [0, 0.5462, "strong"],
        [0.0333, 1],
      ],
      rotation: [
        [0, -1.2227],
        [0.0333, -2.6206, "cubicBezier(0.4104,0.5422,0.7337,0.8439)"],
        [0.2, 0],
      ],
      opacity: [[0, 1]],
    },
  },
  tiltIn: {
    source: "headshot a-tag",
    duration: 0.2333,
    tracks: {
      x: [
        [0, 0.544],
        [0.0333, 0.544, "cubicBezier(0.6315,0.9154,0.6494,0.9109)"],
        [0.2333, 0],
      ],
      y: [
        [0, -1.1006],
        [0.0333, -1.1006, "cubicBezier(0.1511,0.3976,0.5793,1.012)"],
        [0.2333, 0],
      ],
      scale: [
        [0, 0.9817],
        [0.1133, 0.9817, "cubicBezier(0.3815,0.6122,0.7123,0.9252)"],
        [0.2333, 1],
      ],
      rotation: [
        [0, -23.1718],
        [0.0333, -23.1718],
        [0.0667, -9.2673],
        [0.1, -8.7356, "cubicBezier(0.2408,0.6357,0.6413,0.8911)"],
        [0.2333, 0],
      ],
      opacity: [
        [0, 0.0572],
        [0.0333, 1],
        [0.0667, 1],
        [0.1007, 1],
      ],
    },
  },
  cursorDrag: {
    source: "headshot cursor",
    duration: 0.4667,
    tracks: {
      x: [
        [0, -2.4779],
        [0.2666, -2.4779, "cubicBezier(1,1.3679,0.4523,0.6958)"],
        [0.4464, 0],
      ],
      y: [
        [0, 2.1089],
        [0.2657, 2.1089, "cubicBezier(0.8552,1.1939,0.3926,0.6441)"],
        [0.4667, 0],
      ],
      scale: [
        [0, 1.2646],
        [0.2377, 1.2646, "cubicBezier(0.7402,0.2697,0.1668,-0.4097)"],
        [0.4333, 0.8158, "cubicBezier(0,0,0.4217,0.4964)"],
        [0.4667, 1],
      ],
      rotation: [
        [0, 2.0634],
        [0.3667, 2.0634],
        [0.4, 0],
      ],
      opacity: [
        [0, 0.0014, "cubicBezier(0.3352,0.4361,0.4795,0.6179)"],
        [0.2211, 1],
        [0.4, 1, "cubicBezier(0,0.4169,0.4061,0.7517)"],
        [0.4667, 1],
      ],
    },
  },
  rockSlide: {
    source: "headshot rock-card",
    duration: 0.2,
    tracks: {
      x: [
        [0, 0.1264],
        [0.0334, 0.0696, "cubicBezier(0.2309,0.4352,0.5572,0.991)"],
        [0.2, 0],
      ],
      y: [
        [0, 0.3148],
        [0.0334, 0.13, "cubicBezier(0.5636,0.9728,0.3205,0.4983)"],
        [0.1667, 0],
      ],
      scale: [
        [0, 1.3698, "easeIn"],
        [0.0667, 1.1952, "cubicBezier(0,0.2373,0.5506,0.8743)"],
        [0.1667, 1.0307],
        [0.2, 1],
      ],
      rotation: [
        [0, -3.2642],
        [0.0334, -0.2085],
        [0.0667, 2.3113, "snappy"],
        [0.1334, 0.8043, "snappy"],
        [0.2, 0],
      ],
      opacity: [
        [0, 0.7426],
        [0.0334, 1],
        [0.1005, 1],
      ],
    },
  },
  // Shape strokes draw on from their path start; other layers are untouched.
  drawOn: {
    source: "ummea",
    duration: 0.8,
    tracks: {
      draw: [
        [0, 0, "easeInOut"],
        [0.8, 1],
      ],
    },
  },
  // Wipes grow a crisp mask from the box centre; graphics items only.
  circleWipe: {
    source: "ummea",
    duration: 0.6,
    mask: "circle",
    tracks: {
      mask: [
        [0, 0, "easeInOut"],
        [0.6, 1],
      ],
    },
  },
  chevronWipe: {
    source: "ummea",
    duration: 0.6,
    mask: "chevron",
    tracks: {
      mask: [
        [0, 0, "easeInOut"],
        [0.6, 1],
      ],
    },
  },
  rectWipe: {
    source: "ummea",
    duration: 0.6,
    mask: "rect",
    tracks: {
      mask: [
        [0, 0, "easeInOut"],
        [0.6, 1],
      ],
    },
  },
} as const satisfies Record<string, MotionPresetData>;

export type MotionPresetName = keyof typeof MOTION_PRESETS;
export const MOTION_PRESET_NAMES = Object.keys(MOTION_PRESETS) as [
  MotionPresetName,
  ...MotionPresetName[],
];
export const motionChoiceSchema = z.enum(["none", ...MOTION_PRESET_NAMES]);
export type MotionPresetChoice = MotionPresetName | "none";
