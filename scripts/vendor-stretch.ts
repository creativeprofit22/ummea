// Vendors Signalsmith Stretch's prebuilt WASM module (MIT) at a pinned commit into packages/core/vendor/.
// Keeps only the Emscripten factory and swaps its entropy source for a fixed seed so output is deterministic.
// Usage: bun scripts/vendor-stretch.ts
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const COMMIT = "88061fd4eda56a2353c5d65c74aa3f4ccf76f9da";
const BASE = `https://raw.githubusercontent.com/Signalsmith-Audio/signalsmith-stretch/${COMMIT}`;
const RELEASE_SHA256 = "97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46";
const LICENSE_SHA256 = "ee2ef82481ffb445ecdd4b3a4c1f82c0cddb2da8fe39d8e8dc384fffb3e7f06f";
const OUT = resolve(import.meta.dir, "../packages/core/vendor/signalsmith-stretch");

const ENTROPY =
  "var crypto=globalThis?.crypto||{getRandomValues:array=>{for(var i=0;i<array.length;i++)array[i]=Math.random()*256|0}};";
// Fixed-seed LCG per module instance: std::random_device reads this once at startup.
const FIXED_ENTROPY =
  "var crypto={getRandomValues:(s=>array=>{for(var i=0;i<array.length;i++){s=(Math.imul(s,1103515245)+12345)>>>0;array[i]=s>>>24}return array})(0x5eed)};";
const FACTORY_START = "var SignalsmithStretch = (() => {";
const FACTORY_END = "\n})();\n";

export const sha256 = (data: string | Uint8Array) =>
  new Bun.CryptoHasher("sha256").update(data).digest("hex");

async function fetchPinned(path: string, expected: string): Promise<string> {
  const response = await fetch(`${BASE}/${path}`);
  if (!response.ok) throw new Error(`${path}: HTTP ${response.status}`);
  const text = await response.text();
  const actual = sha256(text);
  if (actual !== expected) throw new Error(`${path}: sha256 ${actual}, expected ${expected}`);
  return text;
}

function once(text: string, needle: string): number {
  const at = text.indexOf(needle);
  if (at < 0 || text.indexOf(needle, at + 1) >= 0)
    throw new Error(`expected exactly one match: ${needle.slice(0, 60)}`);
  return at;
}

export function trimRelease(release: string): string {
  const start = once(release, FACTORY_START);
  const end = once(release, FACTORY_END) + FACTORY_END.length;
  const factory = release.slice(start, end);
  once(factory, ENTROPY);
  const header = `// Signalsmith Stretch ${COMMIT.slice(0, 8)} (MIT), web/release/SignalsmithStretch.mjs trimmed by scripts/vendor-stretch.ts.\n`;
  return `${header}${factory.replace(ENTROPY, FIXED_ENTROPY)}export default SignalsmithStretch;\n`;
}

if (import.meta.main) {
  const release = await fetchPinned("web/release/SignalsmithStretch.mjs", RELEASE_SHA256);
  const license = await fetchPinned("LICENSE.txt", LICENSE_SHA256);
  const trimmed = trimRelease(release);
  await mkdir(OUT, { recursive: true });
  await Bun.write(`${OUT}/stretch-wasm.mjs`, trimmed);
  await Bun.write(`${OUT}/LICENSE`, license);
  console.log(`stretch-wasm.mjs sha256 ${sha256(trimmed)}`);
}
