// One camera for a sequence, shared by the graphics items that carry a depth (docs/research/scene.md).
import { z } from "zod";
import { int } from "./item-fields";
import { keyFields, MAX_KEYFRAMES } from "./item-transform";
import { sampleKeyframes } from "./keyframes";
import { rotation3d } from "./project-3d";
import type { Sequence } from "./timeline";

const place = int.min(-1_000_000).max(1_000_000).optional();
const turn = int.min(-360_000_000).max(360_000_000).optional();
export const cameraFields = {
  // The point looked at, from the frame centre.
  xPermille: place,
  yPermille: place,
  // Permille of frame height nearer to that point; 2000 reaches it.
  zPermille: place,
  // Turns the scene about that point, signed as an item's own turn.
  rotationXMilliDegrees: turn,
  rotationYMilliDegrees: turn,
  rotationZMilliDegrees: turn,
  // What is sharp, on depthPermille's scale: zPermille moves the eye, not the focus.
  focusPermille: place,
  // How soft the rest gets, in permille of frame height; 0 or none blurs nothing.
  blurPermille: int.min(0).max(1_000_000).optional(),
};
type CameraProperty = keyof typeof cameraFields;
const CAMERA_PROPERTIES = Object.keys(cameraFields) as [CameraProperty, ...CameraProperty[]];

// Key frames count from the sequence start.
const cameraKeySchema = z.object({ property: z.enum(CAMERA_PROPERTIES), ...keyFields }).strict();
export const cameraSchema = z
  .object({ ...cameraFields, keyframes: z.array(cameraKeySchema).max(MAX_KEYFRAMES).optional() })
  .strict();
export type Camera = z.infer<typeof cameraSchema>;
export type CameraKey = z.infer<typeof cameraKeySchema>;
export type CameraPose = Record<CameraProperty, number>;

const FOCUS: ReadonlySet<CameraProperty> = new Set<CameraProperty>([
  "focusPermille",
  "blurPermille",
]);

// Without a frame, the pose under its keys. Focus can be read at a time of its own (focusFrame), and
// while nothing blurs it reads 0, as it then changes nothing.
export function cameraAt(camera: Camera, frame?: number, focusFrame = frame): CameraPose {
  const pose = {} as CameraPose;
  for (const property of CAMERA_PROPERTIES) {
    const at = FOCUS.has(property) ? focusFrame : frame;
    const keyed =
      at === undefined ? undefined : sampleKeyframes(camera.keyframes ?? [], property, at);
    pose[property] = keyed ?? camera[property] ?? 0;
  }
  // An easing can overshoot below 0.
  if (pose.blurPermille <= 0) pose.blurPermille = pose.focusPermille = 0;
  return pose;
}

// Whether it blurs at any point in its life.
export function cameraBlurs({ blurPermille = 0, keyframes = [] }: Camera): boolean {
  const keys = keyframes.filter((k) => k.property === "blurPermille");
  return keys.length > 0 ? keys.some((k) => k.value > 0) : blurPermille > 0;
}

// The same moves with everything sharp.
export function withoutFocus(camera: Camera): Camera {
  const { focusPermille: _focus, blurPermille: _blur, keyframes, ...rest } = camera;
  return { ...rest, keyframes: keyframes?.filter((k) => !FOCUS.has(k.property)) };
}

export function cameraMoves(camera: Camera): boolean {
  const blurs = cameraBlurs(camera);
  return CAMERA_PROPERTIES.some((property) => {
    if (FOCUS.has(property) && !blurs) return false;
    const [first, ...rest] = camera.keyframes?.filter((k) => k.property === property) ?? [];
    return rest.some((k) => k.value !== first!.value);
  });
}

// Row-major 4x4 from a plane at that depth, in frame pixels, to where the camera has it: the point
// looked at in the middle of the frame, before the eye.
// prettier-ignore
export function cameraSpace(
  pose: CameraPose,
  depthPermille: number,
  width: number,
  height: number,
): number[] {
  const m = rotation3d(
    pose.rotationXMilliDegrees,
    pose.rotationYMilliDegrees,
    pose.rotationZMilliDegrees,
  );
  const [cx, cy] = [width / 2, height / 2];
  const x = cx + (pose.xPermille * width) / 1000;
  const y = cy + (pose.yPermille * height) / 1000;
  const depth = (depthPermille * height) / 1000;
  const moved = (r: number, to: number) => to - m[r]! * x - m[r + 1]! * y + m[r + 2]! * depth;
  return [
    m[0], m[1], m[2], moved(0, cx),
    m[3], m[4], m[5], moved(3, cy),
    m[6], m[7], m[8], moved(6, (-pose.zPermille * height) / 1000),
    0, 0, 0, 1,
  ];
}

// Pairs of fields where one would do nothing, refused in new edits only.
export function sceneMismatches(sequences: readonly Sequence[]): Map<string, string> {
  const found = new Map<string, string>();
  for (const item of sequences.flatMap((s) => s.tracks.flatMap((t) => t.items))) {
    if (item.kind !== "graphics" || item.depthPermille === undefined) continue;
    if (item.follow)
      found.set(
        `${item.id} follow`,
        `Item ${item.id} has both follow and depthPermille, but a follower takes its leader's depth. Remove depthPermille and set it on the leader, or clear follow`,
      );
    if (item.perspectivePermille !== undefined)
      found.set(
        `${item.id} perspective`,
        `Item ${item.id} has both perspectivePermille and depthPermille, but the sequence camera sets the perspective of items with a depth. Remove one of the two`,
      );
  }
  return found;
}
