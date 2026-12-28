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
