import type { ElectrobunConfig } from "electrobun";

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
    },
    mac: { bundleCEF: false },
    linux: { bundleCEF: false },
    win: { bundleCEF: false },
  },
} satisfies ElectrobunConfig;
