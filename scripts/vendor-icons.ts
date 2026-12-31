// Vendors Lucide's line icons (ISC, part MIT) and Phosphor's filled icons (MIT) from pinned npm
// packages into apps/desktop/assets/icons/, with search words and licence texts. Real brands' marks are left out.
// Usage: bun scripts/vendor-icons.ts
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";

const OUT = resolve(import.meta.dir, "../apps/desktop/assets/icons");
const PACKAGES = {
  lucide: {
    name: "@iconify-json/lucide",
    version: "1.2.170",
    sha512:
      "IgddReMgIS5/i16aP+ZEgSMHIbP4Vdzl3QBLuCygEykxo5fgz4xW/t/0Rf/Ny76vOSkkSM3DG3Un+tSXw+EVgQ==",
  },
  phosphor: {
    name: "@iconify-json/ph",
    version: "1.2.2",
    sha512:
      "PgkEZNtqa8hBGjHXQa4pMwZa93hmfu8FUSjs/nv4oUU6yLsgv+gh9nu28Kqi8Fz9CCVu4hj1MZs9/60J57IzFw==",
  },
  lucideTexts: {
    name: "lucide-static",
    version: "1.96.0",
    sha512:
      "xjj8LLed8VFbH0iG45D7SCUkA/kZbGWP0vCwsufIeZE2TaGMJ4b8yKMY6dguauvTaNpliK1ofjAfiIuHY0USzQ==",
  },
  phosphorTexts: {
    name: "@phosphor-icons/core",
    version: "2.1.1",
    sha512:
      "v4ARvrip4qBCImOE5rmPUylOEK4iiED9ZyKjcvzuezqMaiRASCHKcRIuvvxL/twvLpkfnEODCOJp5dM4eZilxQ==",
  },
};
type Package = (typeof PACKAGES)[keyof typeof PACKAGES];

// Lucide hides its old brand icons but still ships them.
const LUCIDE_BRANDS =
  "chrome chromium codepen codesandbox dribbble facebook figma framer github gitlab instagram linkedin pocket rail-symbol slack trello twitch twitter youtube".split(
    " ",
  );
// Drawn as a filled outline on another grid, unlike every other line icon.
const LUCIDE_ODD = ["search-large"];
const isPhosphorBrand = (name: string) => /-logo(-|$)|^lego(-|$)/.test(name);

// Everyday words the packages' own search words miss or put on a worse icon.
const LUCIDE_WORDS = {
  ai: "sparkles",
  alert: "triangle-exclamation-point",
  chat: "message-circle",
  close: "x",
  document: "file-text",
  email: "mail",
  gear: "settings",
  growth: "trending-up",
  lightning: "zap",
  like: "thumbs-up",
  location: "map-pin",
  message: "message-circle",
  money: "banknote",
  "paper-plane": "send",
  people: "users",
  photo: "image",
  picture: "image",
  robot: "bot",
  security: "shield",
  sound: "volume-2",
  success: "circle-check",
  warning: "triangle-exclamation-point",
  world: "globe",
};
const PHOSPHOR_WORDS = {
  ai: "sparkle",
  "cell-signal": "cell-signal-full",
  checkmark: "check",
  close: "x",
  document: "file-text",
  edit: "pencil-simple",
  email: "envelope",
  growth: "trend-up",
  home: "house",
  like: "thumbs-up",
  location: "map-pin",
  love: "heart",
  magnifier: "magnifying-glass",
  mail: "envelope",
  map: "map-trifold",
  menu: "list",
  mic: "microphone",
  photo: "image",
  picture: "image",
  search: "magnifying-glass",
  security: "shield",
  send: "paper-plane-tilt",
  settings: "gear",
  sound: "speaker-high",
  speaker: "speaker-high",
  "speaker-simple": "speaker-simple-high",
  success: "check-circle",
  time: "clock",
  wifi: "wifi-high",
  zap: "lightning",
};

type IconifySet = {
  width: number;
  icons: Record<string, { body: string; width?: number }>;
  aliases?: Record<string, { parent: string }>;
};

async function fetchPackage({ name, version, sha512 }: Package): Promise<Uint8Array> {
  const file = `${name.split("/").at(-1)}-${version}.tgz`;
  const response = await fetch(`https://registry.npmjs.org/${name}/-/${file}`);
  if (!response.ok) throw new Error(`${file}: HTTP ${response.status}`);
  const packed = await response.bytes();
  const actual = new Bun.CryptoHasher("sha512").update(packed).digest("base64");
  if (actual !== sha512) throw new Error(`${file}: sha512 ${actual}, expected ${sha512}`);
  return Bun.gunzipSync(packed as Uint8Array<ArrayBuffer>);
}

// npm packs plain tar: a 512-byte header per file, then its bytes padded to 512.
function fileIn(tar: Uint8Array, path: string): string {
  const text = (from: number, length: number) =>
    new TextDecoder().decode(tar.subarray(from, from + length)).replace(/\0.*$/s, "");
  for (let at = 0; at + 512 <= tar.length && tar[at] !== 0;) {
    const size = Number.parseInt(text(at + 124, 12), 8);
    if (text(at, 100) === `package/${path}`)
      return new TextDecoder().decode(tar.subarray(at + 512, at + 512 + size));
    at += 512 + Math.ceil(size / 512) * 512;
  }
  throw new Error(`${path} is not in the package`);
}

const sorted = <T>(entries: [string, T][]) =>
  Object.fromEntries(entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

function parentOf(set: IconifySet, name: string): string {
  const alias = set.aliases?.[name];
  return alias ? parentOf(set, alias.parent) : name;
}

const MAX_WORDS = 12;
// A plain icon must not answer to a brand's name. Brands that are also everyday words (zoom, edge, windows) stay.
const BRAND_WORDS = new Set(
  (
    "airplay android apple asana atari bandcamp chrome codespaces deezer discord excel " +
    "facetime firefox giphy github google imac ipad lego logo logos mac macbook macos " +
    "mastercard microsoft mistwarp mlb mls moleskine mysql nba nfl nhl nintendo nyt osx " +
    "pantone pga playstation powerpoint roledex safari skype sony sqlite stetson tesla " +
    "turbowarp uber vanagon vespa visa vitamizer westfalia wrangler xbox xm"
  ).split(" "),
);
// Single words, first tag first, without what the name already says.
function searchWords(name: string, tags: string[]): string {
  const own = name.split("-");
  const words = tags
    .filter((tag) => tag !== "*new*")
    .flatMap((tag) => tag.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((word) => !own.includes(word) && !BRAND_WORDS.has(word));
  return [...new Set(words)].slice(0, MAX_WORDS).join(" ");
}

function pack(
  source: Package,
  set: IconifySet,
  icons: [string, string][],
  names: string[],
  tags: Record<string, string[]>,
  everyday: Record<string, string>,
) {
  const kept = new Set(icons.map(([name]) => name));
  const aliases = names
    .map((name): [string, string] => [name, parentOf(set, name)])
    .filter(([name, parent]) => !kept.has(name) && !everyday[name] && kept.has(parent));
  for (const [word, icon] of Object.entries(everyday))
    if (kept.has(word) || !kept.has(icon)) throw new Error(`Bad everyday word ${word}: ${icon}`);
  const file = {
    source: `${source.name} ${source.version}`,
    size: set.width,
    icons: sorted(icons),
    aliases: sorted([...aliases, ...Object.entries(everyday)]),
    words: sorted(
      icons.flatMap(([name]): [string, string][] => {
        const words = searchWords(name, tags[name] ?? []);
        return words ? [[name, words]] : [];
      }),
    ),
  };
  return `${JSON.stringify(file, null, 1)}\n`;
}

function lucideFile(set: IconifySet, tags: Record<string, string[]>): string {
  const left = new Set([...LUCIDE_BRANDS, ...LUCIDE_ODD]);
  for (const name of left)
    if (!set.icons[name])
      throw new Error(`Lucide has no ${name}; check the list of left-out icons`);
  const icons = Object.entries(set.icons)
    .filter(([name]) => !left.has(name))
    .map(([name, icon]): [string, string] => {
      if (icon.width) throw new Error(`${name} is on its own grid`);
      return [name, icon.body];
    });
  return pack(PACKAGES.lucide, set, icons, Object.keys(set.aliases ?? {}), tags, LUCIDE_WORDS);
}

// The package is code, so its list is read as text and never run.
function phosphorTags(source: string): Record<string, string[]> {
  const entries = source.matchAll(
    /name: "([\w-]+)",\s+pascal_name[^[]*?categories: \[[^\]]*\][^[]*?tags: (\[[^\]]*\])/g,
  );
  return Object.fromEntries([...entries].map((m) => [m[1]!, JSON.parse(m[2]!) as string[]]));
}

function phosphorFile(set: IconifySet, tags: Record<string, string[]>): string {
  const icons = Object.entries(set.icons).flatMap(([full, icon]): [string, string][] => {
    const name = full.replace(/-fill$/, "");
    return name === full || isPhosphorBrand(name) ? [] : [[name, icon.body]];
  });
  const names = Object.keys(set.aliases ?? {}).filter(
    (name) => !/-(thin|light|bold|fill|duotone)$/.test(name),
  );
  return pack(PACKAGES.phosphor, set, icons, names, tags, PHOSPHOR_WORDS);
}

if (import.meta.main) {
  const [lucide, phosphor, lucideTexts, phosphorTexts] = await Promise.all([
    fetchPackage(PACKAGES.lucide),
    fetchPackage(PACKAGES.phosphor),
    fetchPackage(PACKAGES.lucideTexts),
    fetchPackage(PACKAGES.phosphorTexts),
  ]);
  const files = {
    "lucide.json": lucideFile(
      JSON.parse(fileIn(lucide, "icons.json")),
      JSON.parse(fileIn(lucideTexts, "tags.json")),
    ),
    "phosphor-fill.json": phosphorFile(
      JSON.parse(fileIn(phosphor, "icons.json")),
      phosphorTags(fileIn(phosphorTexts, "dist/index.mjs")),
    ),
    "lucide-LICENSE": fileIn(lucideTexts, "LICENSE"),
    "phosphor-LICENSE": fileIn(phosphorTexts, "LICENSE"),
  };
  await mkdir(OUT, { recursive: true });
  for (const [name, text] of Object.entries(files)) {
    await Bun.write(`${OUT}/${name}`, text);
    const sha256 = new Bun.CryptoHasher("sha256").update(text).digest("hex");
    console.log(`${name} ${Buffer.byteLength(text)} bytes sha256 ${sha256}`);
  }
}
