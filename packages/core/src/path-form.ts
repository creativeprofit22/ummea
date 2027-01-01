// Dots that form a layer by sweeping along a drawn curve, and the spare ones that cling to it and thin out
// (docs/research/vfx.md, SWARM-R1). Where each is comes from the seed, its index and how far the flight has
// gone: 0 as the first may leave, 1 once the last has landed, and on past it while the spare ones fade.
import type { FormLayer } from "./form-ends";
import type { StreamPath } from "./graphics-layer";
import { type FlownGrain, partOfShutter } from "./grain-streak";
import type { FormDots, FormPoint, Rgba } from "./particle-form";
import { hash32, unit } from "./particles";
import {
  type Course,
  inDepth,
  type Pt,
  radiusAt,
  shownTravel,
  softAt,
  timeAt,
  type Tube,
  tubeOf,
} from "./path-stream";

type PathForm = FormLayer & { path: StreamPath };
export const sweeps = (layer: FormLayer): layer is PathForm => layer.path !== undefined;

export const PATH_SIZES = [4, 28] as const;
// Where dots join the curve, as shares of its length. Much wider and they cut across instead of following it.
const JOINS = { from: 0.02, over: 0.26 };
// How far the last to land are drawn towards the far end of that, or a few would trail the rest by a lap.
const CATCHES_UP = 0.8;
// On a closed path, the least a dot stays on the curve, as a share of its length.
const STAYS = 0.25;
// The shares of a dot's flight spent getting onto the curve and off it.
const [GETS_ON, GETS_OFF] = [0.3, 0.32];
// Shares of the whole flight.
const LATEST_START = 0.36;
const SHORTEST = 0.44;
const FIRST_LANDS = 0.54;
// What is left to chance in the order dots leave and land in.
const LEAVES_LOOSELY = 0.3;
const LANDS_LOOSELY = 0.15;
// The waves of the stream move on by the flight, not the clock, so a form held part-way holds still.
const FLIGHT_SECONDS = 3;

// How far off a spare dot settles, in frame heights: this times 0 to SETTLE_MOST, mostly under 1.
const SETTLE = 0.0185;
const SETTLE_MOST = 3.5;
const DRIFT = 3 * SETTLE;
// A high share of 1 takes mostly places filled late.
const LATE = 0.25;
// The least of the time left a spare dot takes to fade; the last ones take all of it.
const QUICKEST_FADE = 0.21;
// What is left of its size as it goes.
const SHRUNK = 0.4;

const SALT = {
  spare: 40,
  beside: 41,
  angle: 42,
  settle: 43,
  fade: 44,
  drift: 45,
  size: 46,
  joins: 47,
  leaves: 48,
  lands: 49,
  colour: 50,
  // The tube's own are added to this.
  tube: 100,
} as const;
const TAU = 2 * Math.PI;

const lerp = (a: number, b: number, s: number) => a + (b - a) * s;
const clamp = (s: number) => Math.min(1, Math.max(0, s));
const smooth = (s: number) => s * s * (3 - 2 * s);

export type PathFlight = {
  index: number;
  from: FormPoint;
  to: FormPoint;
  starts: number;
  lands: number;
  // When it joins and leaves the curve, as shares of a run along it; over 1 is the next lap.
  joins: number;
  leaves: number;
  // A spare one's way on from there: when it has faded, and its drift in frame heights.
  spare?: { gone: number; drift: Pt };
};

// Where on the curve a place is nearest, as a share of its length from `least` on.
function nearestTo({ points, along }: Course, [x, y]: Pt, least: number): number {
  let [best, where] = [Infinity, 1];
  for (let i = 1; i < points.length; i++) {
    if (along[i - 1]! < least) continue;
    const [[ax, ay], [bx, by]] = [points[i - 1]!, points[i]!];
    const [dx, dy] = [bx - ax, by - ay];
    const long = dx * dx + dy * dy;
    const u = long > 0 ? clamp(((x - ax) * dx + (y - ay) * dy) / long) : 0;
    const far = (ax + dx * u - x) ** 2 + (ay + dy * u - y) ** 2;
    if (far < best) [best, where] = [far, lerp(along[i - 1]!, along[i]!, u)];
  }
  return where;
}

const tubeFor = ({ path, spreadPermille, seed }: PathForm, aspect: number): Tube =>
  tubeOf(path, spreadPermille, aspect, (salt) => unit(seed, 0, SALT.tube + salt));

// Each dot's two ends and its way between them. `sides` gives dot i's places, landing on the land-th place of
// the new layer's order. end: how far the flight runs on at formPermille 1000.
export function pathFlights(
  layer: PathForm,
  sides: {
    count: number;
    spare: number;
    from: (i: number, land: number) => FormPoint;
    to: (i: number, land: number) => FormPoint;
  },
  aspect: number,
  end: number,
): PathFlight[] {
  const { seed, path } = layer;
  const { count, spare } = sides;
  const tube = tubeFor(layer, aspect);
  const order = Array.from({ length: count }, (_, i) => i);
  const spares = new Set(
    [...order]
      .sort((a, b) => unit(seed, a, SALT.spare) - unit(seed, b, SALT.spare) || a - b)
      .slice(0, spare),
  );
  const places = count - spare;
  const landsAt = (land: number) => {
    const rank = places > 1 ? land / (places - 1) : 1;
    const order = lerp(rank, unit(seed, land, SALT.lands), LANDS_LOOSELY);
    return lerp(FIRST_LANDS, 1, order);
  };
  let filled = 0;
  return order.map((i): PathFlight => {
    const own = (salt: number) => unit(seed, i, salt);
    const isSpare = spares.has(i);
    const land = isSpare
      ? Math.min(places - 1, Math.floor(own(SALT.beside) ** LATE * places))
      : filled++;
    const lands = landsAt(land);
    const rank = count > 1 ? i / (count - 1) : 0;
    const starts = Math.min(
      LATEST_START * lerp(rank, own(SALT.leaves), LEAVES_LOOSELY),
      lands - SHORTEST,
    );
    const from = sides.from(i, land);
    let to = sides.to(i, land);
    let rest: PathFlight["spare"];
    if (isSpare) {
      const angle = own(SALT.angle) * TAU;
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      const out = SETTLE * SETTLE_MOST * own(SALT.settle) ** 3;
      const r = ((layer.sizePermille ?? PATH_SIZES)[0] / 2000) * (0.8 + 0.8 * own(SALT.size));
      to = { ...to, x: to.x + (cos * out) / aspect, y: to.y + sin * out, r };
      const drift = DRIFT * (0.3 + 0.7 * own(SALT.drift));
      // Scaled to the time left, not cut off by it, so they go one by one however little that is.
      const gone = lands + (end - lands) * lerp(QUICKEST_FADE, 1, own(SALT.fade));
      rest = { gone, drift: [cos * drift, sin * drift] };
    }
    const late = (lands - FIRST_LANDS) / (1 - FIRST_LANDS);
    const joins = JOINS.from + JOINS.over * lerp(own(SALT.joins), 1, CATCHES_UP * late ** 4);
    // Only an open path's second half, so that none flies back along it.
    const nearest = nearestTo(tube.course, [to.x * aspect, to.y], path.closed ? 0 : 0.5);
    const laps = path.closed && nearest < joins + STAYS ? 1 : 0;
    return {
      index: i,
      from,
      to,
      starts,
      lands,
      joins: timeAt(tube.course, joins),
      leaves: laps + timeAt(tube.course, nearest),
      ...(rest && { spare: rest }),
    };
  });
}

const flightsOf = ({ flights }: FormDots): PathFlight[] => {
  if (!flights) throw new Error("A form on a path has no flights");
  return flights;
};

// The dots on a real end they have not left yet, or have landed on, once the swarm has flown this far, in
// pixels. They show that end; a spare one never does.
export function pathRests(
  swarm: FormDots,
  flown: number,
  width: number,
  height: number,
): { x: number; y: number; r: number; colour: Rgba; rests: "from" | "to" }[] {
  return flightsOf(swarm).flatMap(({ starts, lands, spare, ...ends }) => {
    const rests =
      flown <= starts && !swarm.looseFrom
        ? "from"
        : flown >= lands && !swarm.looseTo && !spare
          ? "to"
          : undefined;
    if (!rests) return [];
    const { x, y, restR, colour } = ends[rests];
    return [{ x: x * width, y: y * height, r: restR * height, colour, rests }];
  });
}

// How much of a dot is the stream's, by the share of its way gone: none at either end.
const onPath = (u: number): { on: number; off: number } => ({
  on: smooth(clamp(u / GETS_ON)),
  off: smooth(clamp((u - 1 + GETS_OFF) / GETS_OFF)),
});

// The dots off their places at some time between two shares of the flight, as the shutter opens and closes,
// farthest first. Every dot is placed before show leaves any out.
export function pathGrains(
  layer: PathForm,
  swarm: FormDots,
  open: number,
  close: number,
  colours: readonly Rgba[] | undefined,
  width: number,
  height: number,
): FlownGrain<Rgba>[] {
  const { seed, path, show } = layer;
  const sizes = layer.sizePermille ?? PATH_SIZES;
  const softness = (layer.softnessPermille ?? 0) / 1000;
  const aspect = width / height;
  const tube = tubeFor(layer, aspect);
  const placed: { grain: FlownGrain<Rgba>; near: number }[] = [];
  for (const flight of flightsOf(swarm)) {
    const { index, from, to, starts, lands, joins, leaves, spare } = flight;
    const ends = spare?.gone ?? lands;
    if (Math.max(open, close) <= starts || Math.min(open, close) >= ends) continue;
    const own = (salt: number) => unit(seed, index, SALT.tube + salt);
    const place = tube.placeOf(own);
    const wayAt = (flown: number) => clamp((flown - starts) / (lands - starts));
    const shareAt = (u: number) => {
      const run = lerp(joins, leaves, u);
      return path.closed ? run % 1 : run;
    };
    const fadedAt = (flown: number) =>
      spare && flown > lands ? clamp((flown - lands) / (spare.gone - lands)) : 0;
    const at = (flown: number): Pt => {
      const u = wayAt(flown);
      const { on, off } = onPath(u);
      const [x, y] = tube.at(shareAt(u), flown * FLIGHT_SECONDS, place);
      const drifted = fadedAt(flown) ** 2;
      const along = (axis: 0 | 1, start: number, stream: number, end: number) =>
        (lerp(lerp(start, stream, on), end, off) + drifted * (spare?.drift[axis] ?? 0)) * height;
      return [along(0, from.x * aspect, x, to.x * aspect), along(1, from.y, y, to.y)];
    };
    const [first, last] = [open, close].map((t) => Math.min(ends, Math.max(starts, t))) as [
      number,
      number,
    ];
    const middle = (first + last) / 2;
    const u = wayAt(middle);
    const { on, off } = onPath(u);
    const inStream = on * (1 - off);
    const near = tube.nearAt(shareAt(u), own) * inStream;
    const faded = fadedAt(middle);
    const r = lerp(lerp(from.r * height, radiusAt(sizes, near, height), on), to.r * height, off);
    const loose =
      (swarm.looseFrom ? clamp(u / 0.25) : 1) * (swarm.looseTo ? clamp((1 - u) / 0.35) : 1);
    const mid = colours && colours[hash32(seed, index, SALT.colour) % colours.length]!;
    const colourAt = (n: 0 | 1 | 2 | 3) => {
      const between = lerp(from.colour[n], to.colour[n], clamp(smooth(u) * 1.5));
      return Math.round(mid ? lerp(between, mid[n], clamp(inStream * 1.6)) : between);
    };
    placed.push({
      near,
      grain: {
        ...shownTravel(at(first), at(last), near),
        // Counted from the shutter's opening whichever way they fly.
        ...(close >= open
          ? partOfShutter(open, close, first, last)
          : partOfShutter(-open, -close, -first, -last)),
        r: r * lerp(1, SHRUNK, faded),
        colour: [colourAt(0), colourAt(1), colourAt(2), colourAt(3)],
        opacity: loose * (1 - smooth(faded)),
        // A landing dot's edge hardens into the real layer's; a spare one never becomes part of it.
        soft: softness * softAt(near) * on * (spare ? 1 : 1 - off),
      },
    });
  }
  return inDepth(placed, show);
}
