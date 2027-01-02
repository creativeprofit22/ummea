// Filters for an item's keyed volume and place, tone and room (item-sound.ts). Each works on one stereo
// source before it is placed, so ducking and loudness hear the result.
import { keyedExpression } from "./keyframes";
import { quote, seconds } from "./render-format";
import type { FrameRate } from "./time";
import type { Room, SoundKey, Tone } from "./timeline-items";

export type SoundShape = {
  keys?: readonly SoundKey[];
  pan?: number;
  tone?: Tone;
  room?: Room;
  // The file has one channel, so it is placed by equal power instead of folding left and right.
  mono?: boolean;
};

export type ShapeContext = {
  label: string;
  sampleRate: number;
  rate: FrameRate;
  // Frames the source starts before the item, for a transition.
  head: number;
  lenUs: number;
  // Linked by a crossfade, so the length must stay exact.
  exact: boolean;
};

// Times a second a curve is worked out; the resampler below joins them. Its short smooth kernel keeps a
// sudden step free of both clicks and overshoot, which the default one (13% over) doesn't.
const CONTROL_RATE = 1000;
const CONTROL_KERNEL = "filter_type=blackman_nuttall:filter_size=2:cutoff=0.01";
const STEREO = "aformat=sample_fmts=fltp:channel_layouts=stereo";

const db = (milliDb: number) => (milliDb / 1000).toFixed(3);

export function toneFilters(tone: Tone | undefined, sampleRate: number): string[] {
  if (!tone) return [];
  const hz = (f: number) => Math.min(f, Math.floor(sampleRate * 0.45));
  return [
    ...(tone.lowCutHz ? [`highpass=f=${hz(tone.lowCutHz)}`] : []),
    ...(tone.highCutHz ? [`lowpass=f=${hz(tone.highCutHz)}`] : []),
    ...(tone.bassMilliDecibels ? [`bass=g=${db(tone.bassMilliDecibels)}`] : []),
    ...(tone.trebleMilliDecibels ? [`treble=g=${db(tone.trebleMilliDecibels)}`] : []),
  ];
}

// A slow stereo signal to multiply a sound by. In the expressions register 9 holds the item frame.
function control(c: ShapeContext, left: string, right: string, out: string): string {
  const { numerator, denominator } = c.rate;
  const frame = `st(9,t*${numerator}/${denominator}-${c.head})`;
  const expressions = [left, right].map((e) => quote(`${frame};${e}`)).join("|");
  const length = seconds(c.lenUs + 1_000_000);
  return `aevalsrc=exprs=${expressions}:c=stereo:s=${CONTROL_RATE}:d=${length},aresample=${c.sampleRate}:${CONTROL_KERNEL},${STEREO}[${out}]`;
}

// What left keeps, right gives left, left gives right and right keeps, for a place p from -1 to 1. A
// one-channel file (already on both sides at half power) moves by equal power; a stereo one folds like Web
// Audio's StereoPannerNode, so the far side joins the near one instead of being lost.
const PLACING = {
  mono: {
    ll: (p: number) => Math.SQRT2 * Math.cos(((p + 1) * Math.PI) / 4),
    rl: () => 0,
    lr: () => 0,
    rr: (p: number) => Math.SQRT2 * Math.sin(((p + 1) * Math.PI) / 4),
  },
  stereo: {
    ll: (p: number) => Math.cos((Math.max(p, 0) * Math.PI) / 2),
    rl: (p: number) => Math.sin((Math.max(-p, 0) * Math.PI) / 2),
    lr: (p: number) => Math.sin((Math.max(p, 0) * Math.PI) / 2),
    rr: (p: number) => Math.cos((Math.min(p, 0) * Math.PI) / 2),
  },
};
// The same as FFmpeg expressions of register 0.
const KEYED_PLACING = {
  mono: { ll: "sqrt(2)*cos((ld(0)+1)*PI/4)", rr: "sqrt(2)*sin((ld(0)+1)*PI/4)" },
  stereo: {
    ll: "cos(max(ld(0),0)*PI/2)",
    rl: "sin(max(-ld(0),0)*PI/2)",
    lr: "sin(max(ld(0),0)*PI/2)",
    rr: "cos(min(ld(0),0)*PI/2)",
  },
};

function fixedPlace(pan: number, mono: boolean | undefined): string {
  const { ll, rl, lr, rr } = PLACING[mono ? "mono" : "stereo"];
  const at = (formula: (p: number) => number) => formula(pan / 1000).toFixed(6);
  return `pan=stereo|c0=${at(ll)}*c0+${at(rl)}*c1|c1=${at(lr)}*c0+${at(rr)}*c1`;
}

function keyedPlace(c: ShapeContext, shape: SoundShape, from: string, to: string): string[] {
  const { label: l } = c;
  const place = keyedExpression(shape.keys!, "panPermille", 0, "ld(9)");
  const at = (formula: string) => `st(0,clip((${place})/1000,-1,1));${formula}`;
  if (shape.mono) {
    const { ll, rr } = KEYED_PLACING.mono;
    return [control(c, at(ll), at(rr), `${l}n`), `[${from}][${l}n]amultiply[${to}]`];
  }
  const { ll, rr, rl, lr } = KEYED_PLACING.stereo;
  return [
    `[${from}]asplit=2[${l}o][${l}x]`,
    `[${l}x]pan=stereo|c0=c1|c1=c0[${l}y]`,
    control(c, at(ll), at(rr), `${l}n`),
    control(c, at(rl), at(lr), `${l}f`),
    `[${l}o][${l}n]amultiply[${l}p]`,
    `[${l}y][${l}f]amultiply[${l}q]`,
    `[${l}p][${l}q]amix=inputs=2:duration=first:normalize=0[${to}]`,
  ];
}

// How long each room rings, the silence before it answers, and how bright it is.
const ROOMS = {
  small: { seconds: 0.35, delay: 0.004, highHz: 7_000 },
  medium: { seconds: 1, delay: 0.012, highHz: 5_500 },
  large: { seconds: 2.4, delay: 0.025, highHz: 4_500 },
} as const satisfies Record<Room["size"], unknown>;

// The room's answer is fading noise from fixed seeds, different on each side, so it is the same every run.
// It is heard from both sides wherever the sound is placed.
function roomParts(c: ShapeContext, room: Room, from: string, to: string): string[] {
  const { label: l } = c;
  const { seconds: ring, delay, highHz } = ROOMS[room.size];
  const noise = (seed: number) =>
    quote(
      `if(eq(n,0),st(0,${seed}));if(lt(t,${delay}),0,(random(0)*2-1)*exp(-6.9*(t-${delay})/${ring}))`,
    );
  const length = ring + delay;
  const high = Math.min(highHz, Math.floor(c.sampleRate * 0.45));
  // afir levels the answer over all pitches, but it only has those under `high` (1.11: the slope past it).
  const level = Math.sqrt((1.11 * high) / (c.sampleRate / 2)) * (room.amountPermille / 1000);
  const tail = c.exact ? "" : `,apad=pad_dur=${length}`;
  return [
    `[${from}]asplit=2[${l}d][${l}w]`,
    `aevalsrc=exprs=${noise(11)}|${noise(47)}:c=stereo:s=${c.sampleRate}:d=${length},lowpass=f=${high},${STEREO}[${l}i]`,
    `[${l}w]pan=stereo|c0=0.5*c0+0.5*c1|c1=0.5*c0+0.5*c1${tail}[${l}v]`,
    `[${l}v][${l}i]afir=irnorm=2,volume=${level.toFixed(4)}[${l}r]`,
    `[${l}d][${l}r]amix=inputs=2:duration=${c.exact ? "first" : "longest"}:normalize=0[${to}]`,
  ];
}

// Graph parts from [from] to the label returned; none when nothing is set.
export function shapeParts(
  shape: SoundShape | undefined,
  c: ShapeContext,
  from: string,
): { parts: string[]; out: string } {
  const parts: string[] = [];
  let out = from;
  const to = (suffix: string, make: (from: string, to: string) => string[]) => {
    const next = `${c.label}${suffix}`;
    parts.push(...make(out, next));
    out = next;
  };
  const keyed = (property: SoundKey["property"]) =>
    shape?.keys?.some((key) => key.property === property);
  if (keyed("gainMilliDecibels")) {
    const gain = `pow(10,(${keyedExpression(shape!.keys!, "gainMilliDecibels", 0, "ld(9)")})/20000)`;
    to("g", (a, b) => [
      control(c, gain, gain, `${c.label}c`),
      `[${a}][${c.label}c]amultiply[${b}]`,
    ]);
  }
  if (keyed("panPermille")) to("s", (a, b) => keyedPlace(c, shape!, a, b));
  else if (shape?.pan) to("s", (a, b) => [`[${a}]${fixedPlace(shape.pan!, shape.mono)}[${b}]`]);
  if (shape?.room?.amountPermille) to("e", (a, b) => roomParts(c, shape.room!, a, b));
  return { parts, out };
}
