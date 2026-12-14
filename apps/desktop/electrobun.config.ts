import { relative } from "node:path";
import type { ElectrobunConfig } from "electrobun";
import { claudeCodePackageDir, SHIPPED_DIR } from "./src/bun/claude-code";

// The pinned Claude Code binary for this platform, so the built app runs without node_modules.
const claudeDir = relative(import.meta.dir, await claudeCodePackageDir(import.meta.dir)).replaceAll(
  "\\",
  "/",
);
const claudeBinary = process.platform === "win32" ? "claude.exe" : "claude";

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
      "assets/fonts/LiberationSans-Regular.ttf": "bun/fonts/LiberationSans-Regular.ttf",
      "assets/fonts/LiberationSans-OFL.txt": "bun/fonts/LiberationSans-OFL.txt",
      [`${claudeDir}/package.json`]: `bun/${SHIPPED_DIR}/package.json`,
      [`${claudeDir}/${claudeBinary}`]: `bun/${SHIPPED_DIR}/${claudeBinary}`,
    },
    mac: { bundleCEF: false },
    linux: { bundleCEF: false },
    win: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
