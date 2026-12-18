// Bundled render fonts: checked against their manifest, then registered with Skia once.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalFonts } from "@napi-rs/canvas";
import type { Log } from "./ffmpeg";

// Shipped with the app (assets/fonts, OFL, pinned by manifest.json), so text renders the same on
// every machine and never falls back to a system font.
export const DEFAULT_FONT = "Inter";
// Bundled build copies them next to the main script; dev and tests read them from assets.
const FONT_DIRS = [join(import.meta.dir, "fonts"), join(import.meta.dir, "../../assets/fonts")];

// weight/stretch: the variable file's wght/wdth axis ranges, so Skia picks faces as @font-face does.
type FontEntry = {
  family: string;
  file: string;
  sha256: string;
  weight?: string;
  stretch?: string;
};

// Throws naming the first file that is missing or whose SHA-256 differs from the manifest.
export function checkFonts(dir: string): (FontEntry & { path: string })[] {
  const manifest = JSON.parse(readFileSync(join(dir, "manifest.json"), "utf8")) as {
    fonts: FontEntry[];
  };
  return manifest.fonts.map((font) => {
    const path = join(dir, font.file);
    if (!existsSync(path)) throw new Error(`render font missing: ${path}`);
    const got = new Bun.CryptoHasher("sha256").update(readFileSync(path)).digest("hex");
    if (got !== font.sha256)
      throw new Error(
        `render font SHA-256 mismatch: ${path} (expected ${font.sha256}, got ${got})`,
      );
    return { ...font, path };
  });
}

let fontsReady = false;
// Tests only: other test files in the same process may have loaded the fonts already.
export const forgetFonts = () => {
  fontsReady = false;
};
export function registerFonts(log: Log): void {
  if (fontsReady) return;
  const started = performance.now();
  const dir = FONT_DIRS.find((d) => existsSync(join(d, "manifest.json")));
  if (!dir) throw new Error(`render font manifest missing: ${FONT_DIRS.join(" or ")}`);
  const fonts = checkFonts(dir);
  // Without descriptors the newest face of a family wins, so italic would never be picked.
  for (const font of fonts) {
    const descriptors = {
      style: font.file.includes("-Italic") ? ("italic" as const) : ("normal" as const),
      weight: font.weight ?? "normal",
      stretch: font.stretch ?? "normal",
    };
    if (!GlobalFonts.registerFromPath(font.path, font.family, descriptors))
      throw new Error(`render font failed to load: ${font.path}`);
  }
  fontsReady = true;
  const families = new Set(fonts.map((f) => f.family)).size;
  log(
    `render fonts loaded: ${families} families, ${fonts.length} files in ${Math.round(performance.now() - started)} ms`,
  );
}
