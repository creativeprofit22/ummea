// Test stand-in for supa-beat-detect, run with `bun`. The WAV's text picks the behaviour; the
// argv it saw goes to argv.json beside the WAV's folder.
// JSON shapes must match tools/beat-detect/src/cli.rs `*_uses_the_documented_json_shape` tests.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const wav = args.at(-1)!;
writeFileSync(join(dirname(dirname(wav)), "argv.json"), JSON.stringify(args));
const mode = readFileSync(wav, "utf8");
if (mode === "ok") {
  console.error("supa_beat_detect.detect outcome=ok device=cpu");
  console.log(
    JSON.stringify({
      beats: [0.5, 1, 1.5, 2, 2.5],
      downbeats: [0.5, 2.5],
      device: "cpu",
      cudaError: "cudart64_12.dll missing",
      timing: { melMs: 1, inferenceMs: 2 },
    }),
  );
} else if (mode === "cpu") {
  console.log(JSON.stringify({ beats: [], downbeats: [], device: "cpu", cudaError: null }));
} else if (mode === "garbage") {
  console.log(JSON.stringify({ beats: null }));
} else if (mode === "notjson") {
  console.log("Traceback: not json");
} else if (mode === "bad") {
  console.error("supa-beat-detect: unsupported WAV format: expected mono");
  process.exit(2);
} else if (mode === "broken") {
  console.error("supa-beat-detect: could not load beat_this.onnx");
  process.exit(3);
} else {
  await new Promise(() => setInterval(() => {}, 1000));
}
