// Turns edit_timeline's device, a phone or app window, into ordinary commands before anything is saved.
import {
  applyCommands,
  deviceLayers,
  deviceSchema,
  deviceScreen,
  pastScreen,
  type Command,
  type Device,
  type Project,
  type ReadonlyStylePreset,
} from "@ummea/core";
import { loadPicture } from "./svg-import";
import { notFound, pickAsset } from "./video-shared";

// What an existing item keeps of its own.
const PLACING = [
  "trackId",
  "startFrame",
  "endFrame",
  "xPermille",
  "yPermille",
  "rotationXMilliDegrees",
  "rotationYMilliDegrees",
  "depthPermille",
] as const satisfies readonly (keyof Device)[];

function parse(input: unknown): Device {
  const { data, error } = deviceSchema.safeParse(input);
  if (data) return data;
  const { path, message } = error.issues[0]!;
  throw new Error(`${["device", ...path].join(".")}: ${message}.`);
}

export const deviceItemId = (input: unknown): string => parse(input).itemId;

export function findItem(project: Project, itemId: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks)
      for (const item of track.items) if (item.id === itemId) return { sequence, item };
  return undefined;
}

function findTrack(project: Project, trackId: string) {
  for (const sequence of project.sequences)
    for (const track of sequence.tracks) if (track.id === trackId) return { sequence, track };
  throw new Error(`device.trackId: ${notFound("track", trackId)}`);
}

// Returns at once unless a picture has to be opened to learn its shape.
export function deviceCommands(
  before: Command[],
  input: unknown,
  project: Project,
  styleOf: (project: Project) => ReadonlyStylePreset,
): Command[] | Promise<Command[]> {
  const device = parse(input);
  const now = before.length ? applyCommands(project, before).project : project;
  const path = picturePath(now, device);
  const place = (aspect?: number) => [
    ...before,
    placing(now, aspect === undefined ? device : { ...device, aspect }, styleOf(now)),
  ];
  if (!path || device.kind === "phone" || device.aspect !== undefined) return place();
  return loadPicture(path).then(({ width, height }) =>
    place(Math.min(5, Math.max(0.2, width / height))),
  );
}

function picturePath(project: Project, { assetId }: Device): string | undefined {
  if (assetId === undefined) return undefined;
  const { media, path } = pickAsset(project, assetId);
  if (media === "image") return path;
  throw new Error(`device.assetId: ${assetId} is ${media}; use an image asset, or layers.`);
}

function placing(project: Project, device: Device, style: ReadonlyStylePreset): Command {
  const { itemId, trackId, startFrame, endFrame } = device;
  const existing = findItem(project, itemId);
  if (existing) {
    const { sequence, item } = existing;
    if (item.kind !== "graphics")
      throw new Error(`device.itemId: ${itemId} is not a graphics item; use a new UUID.`);
    const value = deviceLayers(device, sequence, style.type);
    return { type: "setProperty", target: "item", id: itemId, key: "layers", value };
  }
  const missing = PLACING.slice(0, 3).filter((key) => device[key] === undefined);
  if (missing.length > 0)
    throw new Error(`device needs ${missing.join(", ")} to place new item ${itemId}.`);
  if (endFrame! <= startFrame!)
    throw new Error(`device.endFrame: must be over startFrame ${startFrame}.`);
  const { sequence, track } = findTrack(project, trackId!);
  if (track.kind !== "graphics")
    throw new Error(`device.trackId: ${trackId} is not a graphics track; use one that is.`);
  const { numerator: rateNumerator, denominator: rateDenominator } = sequence.rate;
  const at = (value: number) => ({ value, rateNumerator, rateDenominator });
  const { rotationXMilliDegrees, rotationYMilliDegrees, depthPermille } = device;
  return {
    type: "addItem",
    sequenceId: sequence.id,
    trackId: track.id,
    index: track.items.length,
    item: {
      id: itemId,
      kind: "graphics",
      range: { in: at(startFrame!), out: at(endFrame!) },
      transform: {
        positionXPermille: device.xPermille ?? 0,
        positionYPermille: device.yPermille ?? 0,
        scaleXPermille: 1_000,
        scaleYPermille: 1_000,
        rotationMilliDegrees: 0,
        opacityPermille: 1_000,
        ...(rotationXMilliDegrees !== undefined && { rotationXMilliDegrees }),
        ...(rotationYMilliDegrees !== undefined && { rotationYMilliDegrees }),
      },
      layers: deviceLayers(device, sequence, style.type),
      ...(depthPermille !== undefined && { depthPermille }),
    },
  };
}

// before is the project ahead of the edit, which is what decides whether the item was there already.
export function deviceNote(
  input: unknown,
  before: Project,
  after: Project,
  styleOf: (project: Project) => ReadonlyStylePreset,
): string | undefined {
  const device = parse(input);
  const { layers } = device;
  const frame = findItem(after, device.itemId)?.sequence;
  const past =
    layers && frame
      ? pastScreen(layers, deviceScreen(device, frame), frame, styleOf(after).type)
      : [];
  const given = PLACING.filter((key) => device[key] !== undefined);
  const notes = [
    past.length > 0 &&
      `Note: device.layers ${past.join(", ")} (from 0) run past the screen's edge or corner and show there. Keep them inside 0-1000 (radii are of its height), clear of the corners.`,
    given.length > 0 &&
      findItem(before, device.itemId) &&
      `Note: item ${device.itemId} kept its own place and timing; ${given.join(", ")} did nothing. Move it with commands.`,
  ].filter(Boolean);
  return notes.length > 0 ? notes.join("\n") : undefined;
}
