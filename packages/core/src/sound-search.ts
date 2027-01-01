// Names, words, kinds and ranked search for the sound library. Words, names and prefix matching
// adapted from supa-video-produzah @7de30c35 media-generation/src/sfx_library (tags.rs, index.rs
// search). There every query word must match; here more matching words rank higher. Pure.
import { PITCH_CLASSES, type KeyMode, type PitchClass, type Voicing } from "./audio-analysis";
import { SOUND_KINDS, pitchIndex, relativeKey, type KeyLike } from "./sound-cues";

export const LIBRARY_KINDS = [...SOUND_KINDS, "tonal", "place", "everyday", "music"] as const;
export type LibraryKind = (typeof LIBRARY_KINDS)[number];

export const SOUND_MAX_WORDS = 32;
const MAX_WORD_CHARS = 48;
export const SOUND_MAX_NAME_CHARS = 120;
// Shorter query words must match whole, or "a" finds "air".
const MIN_PREFIX_CHARS = 3;
const FILE_STOP_WORDS = new Set(
  "wav mp3 flac sfx sound sounds audio effect effects file files the and of a an".split(" "),
);
const QUERY_STOP_WORDS = new Set(
  "a an the and or of on in at to for with from by some sound sounds sfx effect effects".split(" "),
);

// Lowercase words, split on anything but letters and digits, and inside camelCase.
export const soundWords = (text: string): string[] =>
  (text.match(/[\p{L}\p{N}]+/gu) ?? []).flatMap((run) =>
    run
      .split(/(?<=[\p{Ll}\p{N}])(?=\p{Lu})/u)
      .map((w) => w.toLowerCase())
      .filter(Boolean),
  );

const fileStem = (fileName: string) => {
  const dot = fileName.lastIndexOf(".");
  return dot > 0 ? fileName.slice(0, dot) : fileName;
};

// Folder and file names as search words: first appearance, no numbers or stop words.
export function soundTags(relativePath: string): string[] {
  const segments = relativePath.split("/");
  const words = segments.flatMap((s, i) => soundWords(i === segments.length - 1 ? fileStem(s) : s));
  return tidyWords(words.filter((w) => !FILE_STOP_WORDS.has(w)));
}

export const tidyWords = (words: readonly string[]): string[] =>
  [...new Set(words.flatMap(soundWords))]
    .filter((w) => !/^\p{N}+$/u.test(w) && w.length <= MAX_WORD_CHARS)
    .slice(0, SOUND_MAX_WORDS);

export function soundName(relativePath: string): string {
  const name = fileStem(relativePath.split("/").at(-1)!)
    .replace(/[_\p{Cc}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SOUND_MAX_NAME_CHARS);
  return name || "Sound";
}

const KIND_WORDS: Readonly<Record<LibraryKind, string>> = {
  hit: "hit punch thud thump kick snare drum",
  whoosh: "whoosh swoosh swish swipe flyby",
  impact: "impact slam crash boom braam explosion",
  sub_drop: "subdrop sub",
  riser: "riser uplifter buildup swell",
  pad: "pad drone",
  tonal: "tonal stab chord bell chime pluck synth stinger",
  place:
    "ambience ambiance ambient atmosphere atmos roomtone room cafe street crowd city office park forest ocean sea beach rain traffic airport station",
  everyday:
    "click tap tick knock door cup glass plate page paper foley footstep step switch button keyboard key typing phone camera coin bag cloth zip drawer",
  music: "music song track instrumental melody theme",
};

// "whooshes" and "whoosh" are one word; so are "noises" and "noise", both cut to "nois".
const singular = (word: string) =>
  word.length > 4 && /(?:s|x|z|ch|sh)es$/.test(word)
    ? word.slice(0, -2)
    : word.length > 3 && /(?:[^s]s|(?:s|x|z|ch|sh)e)$/.test(word)
      ? word.slice(0, -1)
      : word;
const KIND_OF = new Map(
  LIBRARY_KINDS.flatMap((kind) =>
    KIND_WORDS[kind].split(" ").map((w) => [singular(w), kind] as const),
  ),
);

// The last telling word of the file name ("paper hit" is a hit), then of each folder outwards.
function kindFromNames(relativePath: string): LibraryKind | null {
  for (const segment of relativePath.split("/").reverse())
    for (const word of soundWords(segment).reverse()) {
      const kind = KIND_OF.get(singular(word));
      if (kind) return kind;
    }
  return null;
}

const LONG_S = 20;
const PLACE_S = 5;
const PAD_S = 2;

export function guessKind(
  relativePath: string,
  { durationS, tonal }: { durationS: number; tonal: boolean },
): LibraryKind {
  const named = kindFromNames(relativePath);
  if (named) return named;
  if (tonal) return durationS >= LONG_S ? "music" : durationS >= PAD_S ? "pad" : "tonal";
  return durationS >= PLACE_S ? "place" : "everyday";
}

export type KeyQuery = { tonic: PitchClass; mode: KeyMode | null };

// Only a lone letter's case matters: "Dm" is minor, "DM" major.
// "D minor", "Dm", "F#", "F sharp major", "Bb". Null when it isn't a key.
export function parseKey(text: string): KeyQuery | null {
  const m = text.trim().match(/^([A-Ga-g])\s*(#|♯|b|♭|sharp|flat)?\s*(m|min|minor|maj|major)?$/i);
  if (!m) return null;
  const natural = pitchIndex(m[1]!.toUpperCase())!;
  const shift = !m[2] ? 0 : /^(#|♯|sharp)$/i.test(m[2]) ? 1 : -1;
  const mode = !m[3] ? null : m[3] === "M" || /^maj/i.test(m[3]) ? "major" : "minor";
  return { tonic: PITCH_CLASSES[(natural + shift + 12) % 12]!, mode };
}

export type SearchableSound = {
  id: string;
  name: string;
  kind: LibraryKind;
  words: readonly string[];
  durationS: number;
  key: KeyLike | null;
  voicing: Voicing | null;
};

export type SoundQuery = {
  words?: string;
  kind?: LibraryKind;
  minS?: number;
  maxS?: number;
  key?: KeyQuery;
};

// 2 the key itself, 1 its relative, 0 neither. One note has no mode, so its name is enough.
function keyFit(wanted: KeyQuery, sound: SearchableSound): number {
  if (!sound.key) return 0;
  const same = sound.key.tonic === wanted.tonic;
  if (same && (!wanted.mode || sound.voicing === "note" || sound.key.mode === wanted.mode))
    return 2;
  if (!wanted.mode || sound.voicing === "note") return 0;
  const relative = relativeKey({ tonic: wanted.tonic, mode: wanted.mode });
  return relative?.tonic === sound.key.tonic && relative.mode === sound.key.mode ? 1 : 0;
}

// Most query words matched first, then the key itself over its relative, whole words over starts
// of words, shorter sounds, and the id so the order never changes between calls.
export function searchSounds<T extends SearchableSound>(
  sounds: readonly T[],
  query: SoundQuery,
): T[] {
  const asked = [...new Set(soundWords(query.words ?? "").map(singular))];
  const telling = asked.filter((w) => !QUERY_STOP_WORDS.has(w));
  const tokens = telling.length ? telling : asked;
  const hits = sounds.flatMap((sound) => {
    if (query.kind && sound.kind !== query.kind) return [];
    if (query.minS !== undefined && sound.durationS < query.minS) return [];
    if (query.maxS !== undefined && sound.durationS > query.maxS) return [];
    const fit = query.key ? keyFit(query.key, sound) : 0;
    if (query.key && !fit) return [];
    const has = [...sound.words, ...soundWords(sound.name), ...soundWords(sound.kind)].map(
      singular,
    );
    const whole = tokens.filter((t) => has.includes(t)).length;
    const started = tokens.filter(
      (t) =>
        t.length >= MIN_PREFIX_CHARS && !has.includes(t) && has.some((word) => word.startsWith(t)),
    ).length;
    if (tokens.length && whole + started === 0) return [];
    return [{ sound, matched: whole + started, whole, fit }];
  });
  return hits
    .sort(
      (a, b) =>
        b.matched - a.matched ||
        b.fit - a.fit ||
        b.whole - a.whole ||
        a.sound.durationS - b.sound.durationS ||
        (a.sound.id < b.sound.id ? -1 : 1),
    )
    .map((h) => h.sound);
}
