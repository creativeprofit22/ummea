// A generic phone seen from the front, measured from a reference picture; no real model. Copied from
// supa-video-produzah @ 7de30c35, apps/desktop/src-tauri/crates/blender/kit/phone_shape.json.
// Lengths are fractions of the body's height, from its top left corner; aspect is height over width.
export const PHONE_SHAPE = {
  aspect: 2.17,
  cornerRadius: 0.0674,
  rim: { top: 0.0087, right: 0.008, bottom: 0.0118, left: 0.0087 },
  bezel: { top: 0.0087, right: 0.008, bottom: 0.013, left: 0.008 },
  screen: { x: 0.0167, y: 0.0173, width: 0.428, height: 0.9579 },
  camera: { diameter: 0.0229, top: 0.0284 },
  buttons: [
    { side: "left", top: 0.2078, length: 0.0711, depth: 0.0037 },
    { side: "left", top: 0.3173, length: 0.0705, depth: 0.0037 },
    { side: "right", top: 0.3271, length: 0.0835, depth: 0.0043 },
  ],
  color: "#6b6d71",
} as const;

// How bright each part is across its width, as [place, value], measured from the same reference picture.
// Copied from supa-video-produzah @ 7de30c35bc38eb8bfcbae2394a51c52f095ee8f6,
// apps/desktop/src-tauri/crates/blender/kit/templates/phone.py, lines 28-41.
// Outer edge 0 to inner edge 1, times the metal's colour.
export const RIM_PROFILE = [
  [0, 0.55],
  [0.04, 0.6],
  [0.11, 0.87],
  [0.18, 1.02],
  [0.25, 1.25],
  [0.32, 1.63],
  [0.39, 1.18],
  [0.46, 1],
  [0.54, 1.03],
  [0.61, 1],
  [0.68, 1.03],
  [0.75, 0.93],
  [0.82, 0.54],
  [0.89, 0.32],
  [1, 0.12],
] as const;
// Rim 0 to screen 1, grey levels out of 255.
export const BEZEL_PROFILE = [
  [0, 3],
  [0.1, 20],
  [0.25, 14],
  [0.55, 8],
  [0.86, 7],
  [0.93, 2],
  [1, 2],
] as const;
// Outer edge 0 to body 1, times the metal's colour.
export const BUTTON_PROFILE = [
  [0, 0.7],
  [0.08, 0.83],
  [0.25, 1],
  [0.42, 1.37],
  [0.58, 1.01],
  [0.75, 0.91],
  [0.92, 0.93],
  [1, 0.93],
] as const;
// Centre 0 to edge 1, red, green and blue.
export const CAMERA_PROFILE = [
  [0, [12, 26, 36]],
  [0.3, [8, 17, 26]],
  [0.42, [10, 16, 22]],
  [0.5, [22, 24, 28]],
  [0.58, [18, 19, 22]],
  [0.66, [13, 13, 14]],
  [0.9, [13, 13, 14]],
  [0.97, [5, 5, 6]],
  [1, [4, 4, 5]],
] as const;
// Offset from the centre (y up) and size, as shares of the lens's radius.
export const CAMERA_GLINTS = [
  { offset: [-0.2, 0.2], size: 0.16, color: [50, 80, 92] },
  { offset: [0.14, -0.22], size: 0.14, color: [40, 66, 76] },
] as const;
