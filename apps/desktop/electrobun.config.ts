import { dirname, relative } from "node:path";
import type { ElectrobunConfig } from "electrobun";
import { claudeCodePackageDir, SHIPPED_DIR } from "./src/bun/claude-code";

// The pinned Claude Code binary for this platform, so the built app runs without node_modules.
const claudeDir = relative(import.meta.dir, await claudeCodePackageDir(import.meta.dir)).replaceAll(
  "\\",
  "/",
);
const claudeBinary = process.platform === "win32" ? "claude.exe" : "claude";

// Every manifest font, its family's OFL.txt and the manifest itself, so the list can't drift.
const fontManifest = (await Bun.file(`${import.meta.dir}/assets/fonts/manifest.json`).json()) as {
  fonts: { file: string; licence: string }[];
};
const fontCopies = Object.fromEntries(
  ["manifest.json", ...fontManifest.fonts.flatMap((f) => [f.file, f.licence])].map((f) => [
    `assets/fonts/${f}`,
    `bun/fonts/${f}`,
  ]),
);

// Icons place_icon draws, with their licences (scripts/vendor-icons.ts).
const iconCopies = Object.fromEntries(
  ["lucide.json", "lucide-LICENSE", "phosphor-fill.json", "phosphor-LICENSE"].map((f) => [
    `assets/icons/${f}`,
    `bun/icons/${f}`,
  ]),
);

// The graphics card package looks for its native files in this folder beside the bundled script.
// d3dcompiler_47.dll is left out: the shaders run without it.
const webgpuDir = relative(
  import.meta.dir,
  dirname(Bun.resolveSync("webgpu", import.meta.dir)),
).replaceAll("\\", "/");
const webgpuNative = `dist/${process.platform}-${process.arch}`;
const webgpuCopies =
  process.platform === "win32"
    ? {
        [`${webgpuDir}/LICENSE.md`]: `bun/${webgpuNative}/webgpu-LICENSE.md`,
        ...Object.fromEntries(
          [
            "dawn.node",
            "dxcompiler.dll",
            "dxcompiler-LICENSE.TXT",
            "dxcompiler-ThirdPartyNotices.txt",
          ].map((f) => [`${webgpuDir}/${webgpuNative}/${f}`, `bun/${webgpuNative}/${f}`]),
        ),
      }
    : {};

export default {
  app: {
    name: "ummea",
    identifier: "com.ummea.desktop",
    version: "0.0.0",
  },
  build: {
    mainProcess: "bun",
    bun: { entrypoint: "src/bun/index.ts" },
    views: {
      main: { entrypoint: "src/views/main/index.tsx" },
    },
    copy: {
      "src/views/main/index.html": "views/main/index.html",
      "assets/sample.mp4": "views/main/sample.mp4",
      ...fontCopies,
      ...iconCopies,
      ...webgpuCopies,
      [`${claudeDir}/package.json`]: `bun/${SHIPPED_DIR}/package.json`,
      [`${claudeDir}/${claudeBinary}`]: `bun/${SHIPPED_DIR}/${claudeBinary}`,
    },
    mac: { bundleCEF: false },
    linux: { bundleCEF: false },
    win: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
