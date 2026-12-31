// Reads an SVG from outside and writes a clean one. Nothing is deleted from the original: the copy is
// rebuilt from the tags, attributes and values listed here, so what isn't known can't get through.

import { pictureSize } from "./picture-size";

/** An SVG that can't be used, in words for the user. */
export class SvgError extends Error {}

export interface SvgNode {
  readonly tag: string;
  readonly at: Map<string, string>;
  readonly style: readonly SvgDeclaration[];
  readonly children: (SvgNode | string)[];
}
export type SvgDeclaration = readonly [name: string, value: string, important: boolean];
export interface SvgRule {
  readonly selector: string;
  readonly style: readonly SvgDeclaration[];
}
export interface CleanSvg {
  readonly root: SvgNode;
  readonly rules: readonly SvgRule[];
  readonly byId: ReadonlyMap<string, SvgNode>;
  readonly width: number;
  readonly height: number;
  /** x, y, width and height of the part of the drawing that fills it. */
  readonly viewBox: readonly [number, number, number, number];
  /** What the copy lacks or may draw differently, as "a linked picture". */
  readonly missing: readonly string[];
  /** The clean file, drawn at this size. */
  toText(width?: number, height?: number): string;
}

export const SVG_MAX_BYTES = 10 * 1024 * 1024;
// The canvas library silently skips an embedded picture over 128 MB decoded, 4 bytes a pixel.
const MAX_PICTURE_PIXELS = 2 ** 25;
/** In `missing` when a picture is over that. */
export const SVG_LARGE_PICTURE = "an embedded picture over 33.5 million px (5,792 x 5,792)";
const MAX_PARTS = 20_000;
const MAX_UNFOLDED = 50_000;
// How many plain parts one of these is as slow to draw as, measured with the canvas library at 2048 px.
// The busiest of 5,600 real logos has 34 masks and filters, or 46,472 points.
const LAYER_COST = 750;
const NOISE_COST = 1_500;
const SPREAD_COST = 20_000;
const POINT_COST = 2 / 3;
const DASH_COST = 1 / 20;
const MAX_DEPTH = 100;
const MAX_RULES = 2_000;
// Far past any real transform or colour, and short enough to read at once.
const MAX_VALUE = 10_000;
// How much longer var() may make a value, so a small file can't fill the memory.
const MAX_FILLED = 200;

const DAMAGED = "The SVG is damaged and can't be read. Export it again, or use a PNG.";
const COMPLEX = "The SVG has too many parts. Export a simpler one, or a PNG about 2000 px wide.";
const NO_SIZE = "The SVG has no size. Export it with a width and height, or use a PNG.";
const damaged = () => new SvgError(DAMAGED);
const list = (words: string) => new Set(words.trim().split(/\s+/));

const TAGS = list(`
  svg g defs symbol use switch path rect circle ellipse line polyline polygon text tspan textPath image
  style linearGradient radialGradient stop pattern clipPath mask marker filter
  feBlend feColorMatrix feComponentTransfer feComposite feConvolveMatrix feDiffuseLighting
  feDisplacementMap feDistantLight feDropShadow feFlood feFuncA feFuncB feFuncG feFuncR feGaussianBlur
  feImage feMerge feMergeNode feMorphology feOffset fePointLight feSpecularLighting feSpotLight feTile
  feTurbulence`);
const TEXT_TAGS = list("text tspan textPath");
const LINKING_TAGS = list("use textPath pattern filter linearGradient radialGradient");

const ATTRIBUTES = list(`
  id class x y x1 y1 x2 y2 cx cy r rx ry fx fy fr width height d points pathLength viewBox
  preserveAspectRatio transform offset dx dy rotate textLength lengthAdjust startOffset method spacing side
  gradientUnits gradientTransform spreadMethod patternUnits patternContentUnits patternTransform
  clipPathUnits maskUnits maskContentUnits filterUnits primitiveUnits
  markerWidth markerHeight markerUnits refX refY orient
  in in2 result mode type values operator k1 k2 k3 k4 stdDeviation edgeMode kernelMatrix kernelUnitLength
  order divisor bias targetX targetY preserveAlpha surfaceScale diffuseConstant specularConstant
  specularExponent limitingConeAngle pointsAtX pointsAtY pointsAtZ azimuth elevation z scale
  xChannelSelector yChannelSelector radius baseFrequency numOctaves seed stitchTiles tableValues slope
  intercept amplitude exponent`);
// Allowed as attributes and in CSS.
const PROPERTIES = list(`
  fill stroke stroke-width stroke-linecap stroke-linejoin stroke-miterlimit stroke-dasharray
  stroke-dashoffset stroke-opacity fill-opacity fill-rule clip-rule opacity color display visibility
  overflow clip-path mask mask-type filter marker marker-start marker-mid marker-end vector-effect
  paint-order stop-color stop-opacity flood-color flood-opacity lighting-color color-interpolation
  color-interpolation-filters shape-rendering text-rendering image-rendering mix-blend-mode isolation
  font font-family font-size font-style font-weight font-variant font-stretch letter-spacing word-spacing
  text-anchor text-decoration dominant-baseline alignment-baseline baseline-shift writing-mode direction
  transform-origin`);
const COLOURS = list("fill stroke color stop-color flood-color lighting-color");
const FUNCTIONS = list(`
  url rgb rgba hsl hsla hwb lab lch oklab oklch color color-mix light-dark
  matrix translate translatex translatey scale scalex scaley rotate skewx skewy`);
// A part's place and size, which CSS may set too.
const GEOMETRY = list("x y cx cy r rx ry width height");
const SIZED_TAGS = list("rect circle ellipse image use svg");
// CSS we don't copy, though it changes the drawing.
const SEEN_STYLES = list("d transform-box rotate translate scale mask-image");

// Left out with everything inside; the ones named here would have been seen.
const LEFT_OUT: Readonly<Record<string, string>> = {
  foreignObject: "web page content",
  animate: "its animation",
  animateMotion: "its animation",
  animateTransform: "its animation",
  set: "its animation",
  video: "a video",
};
const LINKED_PART = "a part linked from another file";
const SOME_RULES = "some style rules";
const OWN_FONT = "its own font";

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};
// Names a file defines for itself stay as plain text.
const decoded = (text: string) =>
  text.includes("&")
    ? text.replace(
        /&(?:#(\d{1,7})|#x([\da-f]{1,6})|(amp|lt|gt|quot|apos));/gi,
        (_, dec, hex, name) => {
          if (name) return ENTITIES[name.toLowerCase()]!;
          const code = dec ? Number(dec) : Number.parseInt(hex, 16);
          return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
        },
      )
    : text;
const encoded = (text: string) =>
  text
    // oxlint-disable-next-line no-control-regex -- XML forbids these, even escaped.
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ud800-\udfff\ufffe\uffff]/gu, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

type Raw = { name: string; at: Map<string, string>; children: (Raw | string)[] };

// A doctype may hold declarations in brackets, with ">" inside quotes.
function afterDoctype(text: string, from: number): number {
  let inside = false;
  for (let i = from; i < text.length; i++) {
    const c = text[i]!;
    if (c === '"' || c === "'") {
      i = text.indexOf(c, i + 1);
      if (i < 0) break;
    } else if (c === "[") inside = true;
    else if (c === "]") inside = false;
    else if (c === ">" && !inside) return i + 1;
  }
  throw damaged();
}

function readTags(text: string): Raw {
  const open: Raw[] = [];
  let root: Raw | undefined;
  let parts = 0;
  const after = (end: string, from: number) => {
    const at = text.indexOf(end, from);
    if (at < 0) throw damaged();
    return at + end.length;
  };
  const NAME = /[^\s=<>"'/]+/y;
  const ATTRIBUTE = /\s*([^\s=<>"'/]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/y;
  const END = /\s*(\/?)>/y;
  const match = (pattern: RegExp, at: number) => {
    pattern.lastIndex = at;
    return pattern.exec(text);
  };

  for (let i = 0; ;) {
    const at = text.indexOf("<", i);
    if (at < 0) break;
    if (at > i) open.at(-1)?.children.push(decoded(text.slice(i, at)));
    if (text.startsWith("<!--", at)) i = after("-->", at + 4);
    else if (text.startsWith("<![CDATA[", at)) {
      i = after("]]>", at + 9);
      open.at(-1)?.children.push(text.slice(at + 9, i - 3));
    } else if (text.startsWith("<?", at)) i = after("?>", at + 2);
    else if (text.startsWith("<!", at)) i = afterDoctype(text, at + 2);
    else if (text.startsWith("</", at)) {
      const name = match(NAME, at + 2)?.[0];
      if (!name || open.pop()?.name !== name) throw damaged();
      i = after(">", at + 2 + name.length);
      if (open.length === 0) break;
    } else {
      const name = match(NAME, at + 1)?.[0];
      if (!name) throw damaged();
      if (++parts > MAX_PARTS || open.length >= MAX_DEPTH) throw new SvgError(COMPLEX);
      const node: Raw = { name, at: new Map(), children: [] };
      i = at + 1 + name.length;
      for (let m; (m = match(ATTRIBUTE, i)); i = ATTRIBUTE.lastIndex)
        if (!node.at.has(m[1]!)) node.at.set(m[1]!, decoded(m[2] ?? m[3]!));
      const end = match(END, i);
      if (!end) throw damaged();
      i = END.lastIndex;
      if (root) open.at(-1)!.children.push(node);
      else root = node;
      if (!end[1]) open.push(node);
      else if (open.length === 0) break;
    }
  }
  if (!root || open.length > 0) throw damaged();
  return root;
}

const EMBEDDED = /^data:image\/(?:png|jpe?g|webp|gif)(?:;[\w=-]+)*;base64,[a-z\d+/=\s]*$/i;
const INSIDE = /^#[^\s"'()<>\\&]+$/;
const LINK = /url\(([^()]*)\)/gi;

// The value if it can only mean something inside the file. A backslash can spell out a hidden link.
function safeValue(value: string): string | undefined {
  if (/[\\{}<>;@]/.test(value)) return undefined;
  if (!value.includes("(")) return value.trim();
  if (value.length > MAX_VALUE) return undefined;
  let safe = true;
  const tidy = value.replace(LINK, (_, inside: string) => {
    const target = inside
      .trim()
      .replace(/^(["'])(.*)\1$/, "$2")
      .trim();
    if (!INSIDE.test(target)) safe = false;
    return `url(${target})`;
  });
  for (const [, name] of tidy.matchAll(/(?<![\w-])([\w-]*)\(/g))
    if (!FUNCTIONS.has(name!.toLowerCase())) safe = false;
  // Every url( must have been read as one above.
  const links = tidy.match(/url\(/gi)?.length ?? 0;
  return safe && links === (tidy.match(/url\(#[^\s"'()]+\)/g)?.length ?? 0)
    ? tidy.trim()
    : undefined;
}

/** A custom property: its value if the file only ever gives it one, and whether the whole file has it. */
type Variables = ReadonlyMap<string, { value: string | undefined; onRoot: boolean }>;
/** Where a value stands: the block's own custom properties, and whether nothing can override them. */
interface Block {
  readonly own: ReadonlyMap<string, string>;
  readonly isInline: boolean;
}

function variablesOf(css: string): Map<string, string> {
  const own = new Map<string, string>();
  if (!css.includes("--")) return own;
  for (const part of css.split(/[;{}]/)) {
    const colon = part.indexOf(":");
    const name = part.slice(0, Math.max(0, colon)).trim();
    if (name.startsWith("--"))
      own.set(
        name,
        part
          .slice(colon + 1)
          .replace(IMPORTANT, "")
          .trim(),
      );
  }
  return own;
}

function closingBracket(text: string, from: number): number {
  let depth = 1;
  for (let i = from; i < text.length; i++)
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) return i;
  return -1;
}

// The value with each var() filled in, or undefined. `unsure` is called when it may be another one.
function withoutVariables(
  value: string,
  { own, isInline }: Block,
  variables: Variables,
  unsure: () => void,
): string | undefined {
  let text = value;
  for (let step = 0; step < 20; step++) {
    const at = text.search(/(?<![\w-])var\(/i);
    if (at < 0) return text;
    const end = closingBracket(text, at + 4);
    if (end < 0) return undefined;
    const inside = text.slice(at + 4, end);
    const comma = inside.indexOf(",");
    const name = (comma < 0 ? inside : inside.slice(0, comma)).trim();
    const known = variables.get(name);
    const mine = own.get(name);
    let found = known && (known.onRoot || mine !== undefined) ? known.value : undefined;
    if (isInline && mine !== undefined) found = mine;
    // A link must stand in the value itself, never come in from elsewhere.
    if (found !== undefined && /url\(|\\/i.test(found)) found = undefined;
    if (known && found === undefined) unsure();
    found ??= comma < 0 ? undefined : inside.slice(comma + 1);
    if (found === undefined) return undefined;
    text = `${text.slice(0, at)} ${found} ${text.slice(end + 1)}`;
    if (text.length > value.length + MAX_FILLED) return undefined;
  }
  return undefined;
}

function lostAs(name: string, value: string): string {
  if (/url\(\s*["']?[^\s"'#]/i.test(value)) return LINKED_PART;
  if (COLOURS.has(name)) return "a colour it can't read";
  if (/^(?:clip-path|mask|filter)/.test(name)) return "a clip or filter it can't read";
  if (/transform|^(?:rotate|translate|scale)$/i.test(name)) return "a move or turn it can't read";
  return "a size or setting it can't read";
}

const PLAIN_CALC = /(?<![\w-])calc\(\s*([-+]?(?:\d+(?:\.\d*)?|\.\d+)[a-z%]*)\s*\)/gi;

/** The value as it may be copied; what is lost with it goes in `lost`. */
function readValue(
  name: string,
  value: string,
  block: Block,
  variables: Variables,
  lost: Set<string>,
): string | undefined {
  let plain: string | undefined = value;
  if (value.includes("(") && value.length <= MAX_VALUE)
    plain = withoutVariables(value, block, variables, () => lost.add(lostAs(name, value)))?.replace(
      PLAIN_CALC,
      "$1",
    );
  const safe = plain === undefined ? undefined : safeValue(plain);
  // Emptied by its variables, not by the file.
  if (safe || (safe === "" && !value.includes("("))) return safe;
  lost.add(lostAs(name, plain ?? value));
  if ((name !== "fill" && name !== "stroke") || !plain || plain.includes("\\")) return undefined;
  // "url(other.svg#a) red" asks for red when the link can't be had.
  const instead = plain.length <= MAX_VALUE && plain.match(/^\s*url\([^()]*\)([^]+)$/i)?.[1];
  return (instead && safeValue(instead)) || undefined;
}

const mayDiffer = (name: string, value: string): string | undefined =>
  name === "mix-blend-mode" && value !== "normal"
    ? "its blend modes"
    : name === "vector-effect" && value !== "none"
      ? "lines of fixed width"
      : undefined;

const IMPORTANT = /!\s*important\s*$/i;

function declarations(
  css: string,
  isInline: boolean,
  variables: Variables,
  missing: Set<string>,
  lost: Set<string>,
  keepsGeometry: () => boolean,
): SvgDeclaration[] {
  const block = { own: variablesOf(css), isInline };
  return css.split(";").flatMap((part): SvgDeclaration[] => {
    const colon = part.indexOf(":");
    if (colon < 0) return [];
    const name = part.slice(0, colon).trim().toLowerCase();
    const raw = part.slice(colon + 1);
    const bare = raw.replace(IMPORTANT, "").trim();
    if (!bare) return [];
    if (SEEN_STYLES.has(name) && !/^(?:none|auto|initial|unset)$/i.test(bare))
      lost.add(lostAs(name, bare));
    if (!PROPERTIES.has(name) && name !== "transform" && !(GEOMETRY.has(name) && keepsGeometry()))
      return [];
    const value = readValue(name, bare, block, variables, lost);
    if (!value) return [];
    const differs = mayDiffer(name, value);
    if (differs) missing.add(differs);
    return [[name, value, IMPORTANT.test(raw)]];
  });
}

// An @ rule without a block.
const START = /\s*@[^{;]*;/y;
const SELECTOR = /^[\w\u0080-\uffff\s.#>*-]+$/;

const withoutComments = (css: string) =>
  css.replace(/\/\*[^]*?(?:\*\/|$)/g, " ").replace(/<!--|-->/g, " ");

// Each rule, and each @ rule with everything inside it.
function* blocksIn(text: string): Generator<{ head: string; body: string }> {
  for (let i = 0; i < text.length;) {
    START.lastIndex = i;
    if (START.exec(text)?.[0].endsWith(";")) {
      i = START.lastIndex;
      continue;
    }
    const brace = text.indexOf("{", i);
    if (brace < 0) break;
    const head = text.slice(i, brace).trim();
    let close = text.indexOf("}", brace);
    if (head.startsWith("@"))
      for (let depth = 1, at = brace + 1; at <= text.length && depth > 0; at++) {
        close = at;
        if (text[at] === "{") depth++;
        else if (text[at] === "}") depth--;
      }
    yield { head, body: text.slice(brace + 1, close < 0 ? undefined : close) };
    i = close < 0 ? text.length : close + 1;
  }
}

// Print and dark mode change nothing in a plain drawing, nor does what only a pointer sets off.
const isUnseen = (atRule: string) =>
  /^@media\s+(?:only\s+)?print\b[^,]*$/i.test(atRule) ||
  (/prefers-color-scheme\s*:\s*dark/i.test(atRule) && !/,|\b(?:not|or)\b/i.test(atRule));
const isUnseenPart = (selector: string) =>
  /::|:(?:hover|active|focus|visited|target)/i.test(selector) && !/:not\(/i.test(selector);

const setsSomething = (body: string) =>
  body.split(/[;{}]/).some((part) => {
    const name = part
      .slice(0, Math.max(0, part.indexOf(":")))
      .trim()
      .toLowerCase();
    return (
      PROPERTIES.has(name) || GEOMETRY.has(name) || name === "transform" || name.startsWith("--")
    );
  });

// Plain rules only: rules under an @ (imports, fonts, screen sizes, dark mode) are left out.
function rulesIn(
  css: string,
  variables: Variables,
  missing: Set<string>,
  lost: Set<string>,
  isForRoot: (selector: string) => boolean,
): SvgRule[] {
  const text = withoutComments(css);
  if (/@import\b/i.test(text)) lost.add("a linked style sheet");
  if (/@font-face\b/i.test(text)) lost.add(OWN_FONT);
  const rules: SvgRule[] = [];
  for (const { head, body } of blocksIn(text)) {
    if (head.startsWith("@")) {
      if (/^@(?:-\w+-)?keyframes\b/i.test(head)) lost.add("its animation");
      else if (!/^@font-face\b/i.test(head) && !isUnseen(head) && setsSomething(body))
        lost.add(SOME_RULES);
      continue;
    }
    const all = head
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const selectors = all.filter((s) => SELECTOR.test(s));
    const isSeen = all.some((s) => !isUnseenPart(s));
    const style = declarations(
      body,
      false,
      variables,
      isSeen ? missing : new Set(),
      isSeen ? lost : new Set(),
      () => {
        // The drawing's own size is set when it is placed.
        if (isSeen && !(selectors.length > 0 && selectors.every(isForRoot))) lost.add(SOME_RULES);
        return false;
      },
    );
    const isRefused = all.some((s) => !SELECTOR.test(s) && !isUnseenPart(s));
    if ((style.length > 0 && isRefused) || (body.includes("{") && setsSomething(body)))
      lost.add(SOME_RULES);
    if (style.length > 0) for (const selector of selectors) rules.push({ selector, style });
    if (rules.length > MAX_RULES) throw new SvgError(COMPLEX);
  }
  return rules;
}

const textIn = (node: Raw) => node.children.filter((c) => typeof c === "string").join("");

function variablesIn(root: Raw, bare: (name: string) => string): Variables {
  const found = new Map<string, { value: string | undefined; onRoot: boolean }>();
  const add = (css: string, onRoot: boolean) => {
    for (const [name, value] of variablesOf(css)) {
      const known = found.get(name);
      if (!known) found.set(name, { value, onRoot });
      else {
        if (known.value !== value) known.value = undefined;
        known.onRoot ||= onRoot;
      }
    }
  };
  const walk = (node: Raw) => {
    add(node.at.get("style") ?? "", node === root);
    if (bare(node.name) === "style") {
      const text = withoutComments(textIn(node));
      if (text.includes("--"))
        for (const { head, body } of blocksIn(text))
          if (!isUnseen(head))
            add(
              body,
              head.split(",").some((s) => /^(?::root|svg|\*)$/i.test(s.trim())),
            );
    }
    for (const child of node.children) if (typeof child !== "string") walk(child);
  };
  walk(root);
  return found;
}

const cssOf = (style: readonly SvgDeclaration[]) =>
  style
    .map(([name, value, important]) => `${name}:${value}${important ? "!important" : ""}`)
    .join(";");

const inUnits: Readonly<Record<string, number>> = {
  "": 1,
  px: 1,
  pt: 4 / 3,
  pc: 16,
  mm: 96 / 25.4,
  cm: 96 / 2.54,
  in: 96,
};
/** A length in the drawing's own units; a percentage is of `whole`. Undefined when it can't be read. */
export function svgLength(value: string | undefined, whole?: number): number | undefined {
  if (value === undefined || value.length > 64) return undefined;
  const m = value.trim().match(/^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([a-z]*|%)$/i);
  if (!m) return undefined;
  const by = m[2] === "%" ? whole && whole / 100 : inUnits[m[2]!.toLowerCase()];
  const length = by === undefined ? Number.NaN : Number(m[1]) * by;
  return Number.isFinite(length) ? length : undefined;
}

function sizeOf(root: SvgNode): Pick<CleanSvg, "width" | "height" | "viewBox"> {
  const [width, height] = ["width", "height"].map((name) => {
    const length = svgLength(root.at.get(name));
    return length !== undefined && length > 0 ? length : undefined;
  });
  const box = root.at
    .get("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const seen = box?.length === 4 && box.every(Number.isFinite) && box[2]! > 0 && box[3]! > 0;
  if (!seen) {
    if (!width || !height) throw new SvgError(NO_SIZE);
    return { width, height, viewBox: [0, 0, width, height] };
  }
  const [, , w, h] = box as [number, number, number, number];
  return {
    width: width ?? (height ? (height * w) / h : w),
    height: height ?? (width ? (width * h) / w : h),
    viewBox: box as [number, number, number, number],
  };
}

/** Finds the rules whose selector ends in a node ("g .a" ends in any .a), in the file's order. */
export function ruleFinder(rules: readonly SvgRule[]): (node: SvgNode) => SvgRule[] {
  const ends = new Map<string, { rule: SvgRule; order: number; tag: string; marks: string[] }[]>();
  rules.forEach((rule, order) => {
    const [first = "*", ...rest] = (
      rule.selector
        .split(/[\s>]+/)
        .filter(Boolean)
        .at(-1) ?? "*"
    ).split(/(?=[.#])/);
    const isTag = !/^[.#]/.test(first);
    const marks = isTag ? rest : [first, ...rest];
    const key = marks[0] ?? first;
    const end = { rule, order, tag: isTag ? first : "*", marks };
    ends.set(key, [...(ends.get(key) ?? []), end]);
  });
  return (node) => {
    if (ends.size === 0) return [];
    const classes =
      node.at
        .get("class")
        ?.split(/\s+/)
        .map((name) => `.${name}`) ?? [];
    const names = new Set([node.tag, "*", ...classes, `#${node.at.get("id") ?? ""}`]);
    return [...names]
      .flatMap((name) => ends.get(name) ?? [])
      .filter((end) => names.has(end.tag) && end.marks.every((mark) => names.has(mark)))
      .sort((a, b) => a.order - b.order)
      .map((end) => end.rule);
  };
}

/** Links to other parts of the file in a value: "url(#a)" gives "a". */
export const linksIn = (value: string) => [...value.matchAll(/url\(#([^)]+)\)/g)].map((m) => m[1]!);

const numbersIn = (value: string | undefined) => value?.match(/\d*\.?\d+/g)?.map(Number) ?? [];

// What a part costs by itself. `side` is the drawing's longer one.
function ownCost(
  node: SvgNode,
  values: readonly (readonly [string, string, ...unknown[]])[],
  side: number,
): number {
  const points = numbersIn(node.at.get("d") ?? node.at.get("points")).length / 2;
  let cost = 1 + points * POINT_COST;
  if (node.tag === "feTurbulence") cost += NOISE_COST;
  if (node.tag === "feMorphology")
    cost += (numbersIn(node.at.get("radius")).reduce((a, b) => a + b, 0) / side) * SPREAD_COST;
  for (const [name, value] of values) {
    if (name === "mask" || name === "filter") cost += linksIn(value).length * LAYER_COST;
    if (name !== "stroke-dasharray") continue;
    const dash = numbersIn(value).reduce((sum, v) => sum + v, 0);
    if (dash > 0) cost += (side / dash) * Math.max(1, points) * DASH_COST;
  }
  return cost;
}

// How many parts the drawing really has once every copy, tile and mask is drawn: small files can
// unfold into billions. A part that contains itself never ends.
function checkUnfolded(
  root: SvgNode,
  byId: ReadonlyMap<string, SvgNode>,
  rules: readonly SvgRule[],
  side: number,
) {
  type Cost = { parts: number; depth: number };
  const known = new Map<SvgNode, Cost>();
  const busy = new Set<SvgNode>();
  const linkedRules = ruleFinder(
    rules.flatMap(({ selector, style }) => {
      const links = style.filter(
        ([name, value]) => value.includes("url(") || name === "stroke-dasharray",
      );
      return links.length > 0 ? [{ selector, style: links }] : [];
    }),
  );
  const costOf = (node: SvgNode): Cost => {
    const done = known.get(node);
    if (done) return done;
    if (busy.has(node)) throw damaged();
    if (busy.size > 2 * MAX_DEPTH) throw new SvgError(COMPLEX);
    busy.add(node);
    let depth = 0;
    const cost = (target: SvgNode | undefined) => {
      if (!target) return 0;
      const c = costOf(target);
      depth = Math.max(depth, c.depth);
      return c.parts;
    };
    let inside = 0;
    for (const child of node.children) if (typeof child !== "string") inside += cost(child);
    const values = [...node.at, ...node.style, ...linkedRules(node).flatMap((r) => r.style)];
    let own = ownCost(node, values, side);
    let perChild = 1;
    for (const [name, value] of values) {
      if (name === "href") own += cost(byId.get(value.slice(1)));
      for (const id of name === "id" || name === "class" ? [] : linksIn(value)) {
        const target = byId.get(id);
        const parts = cost(target);
        if (name.startsWith("marker"))
          own +=
            parts * ((node.at.get("d") ?? node.at.get("points") ?? "").match(/\d+/g)?.length ?? 1);
        else own += parts;
        // Paint set on a group is used again by everything in it.
        if (target?.tag === "pattern" || name.startsWith("marker")) perChild += parts;
      }
    }
    const parts = own + inside * perChild;
    if (parts > MAX_UNFOLDED || ++depth > 2 * MAX_DEPTH) throw new SvgError(COMPLEX);
    busy.delete(node);
    known.set(node, { parts, depth });
    return { parts, depth };
  };
  costOf(root);
}

export function cleanSvg(text: string): CleanSvg {
  if (text.trim() === "") throw new SvgError("The SVG is empty. Export it again, or use a PNG.");
  const raw = readTags(text);
  // Some programs write every tag as <svg:path>.
  const prefix = [...raw.at].find(
    ([name, value]) => name.startsWith("xmlns:") && value === "http://www.w3.org/2000/svg",
  )?.[0];
  const bare = (name: string) =>
    prefix && name.startsWith(`${prefix.slice(6)}:`) ? name.slice(prefix.length - 5) : name;
  if (bare(raw.name) !== "svg") throw damaged();

  const missing = new Set<string>();
  // Named last: how it looks, after what isn't there at all.
  const lost = new Set<string>();
  const variables = variablesIn(raw, bare);
  const isForRoot = (selector: string) =>
    ruleFinder([{ selector, style: [] }])({ tag: "svg", at: raw.at, style: [], children: [] })
      .length > 0;
  let hasText = false;
  const byId = new Map<string, SvgNode>();
  const rules: SvgRule[] = [];

  const hrefOf = (tag: string, value: string): string | undefined => {
    const link = value.trim();
    if (INSIDE.test(link)) return link;
    const isPicture = tag === "image" || tag === "feImage";
    if (isPicture && EMBEDDED.test(link)) {
      const picture = link.replace(/\s+/g, "");
      const size = pictureSize(picture.slice(picture.indexOf(",") + 1));
      if (size && size.width * size.height > MAX_PICTURE_PIXELS) missing.add(SVG_LARGE_PICTURE);
      return picture;
    }
    if (isPicture && link)
      missing.add(link.startsWith("data:") ? "an embedded picture" : "a linked picture");
    else if (LINKING_TAGS.has(tag) && link) missing.add(LINKED_PART);
    return undefined;
  };

  const clean = (node: Raw, tag: string): SvgNode => {
    const at = new Map<string, string>();
    let style: SvgDeclaration[] = [];
    const block = { own: variablesOf(node.at.get("style") ?? ""), isInline: true };
    for (const [name, value] of node.at) {
      if (name === "style") {
        const isSized = node !== raw && SIZED_TAGS.has(tag);
        style = declarations(value, true, variables, missing, lost, () => isSized);
      } else if (name === "href" || name === "xlink:href") {
        const href = at.has("href") ? undefined : hrefOf(tag, value);
        if (href) at.set("href", href);
      } else if (name === "id" || name === "class") {
        if (!/[<>"'&\\]/.test(value)) at.set(name, value.trim());
      } else if (name === "xml:space") at.set(name, value === "preserve" ? value : "default");
      else if (ATTRIBUTES.has(name) || PROPERTIES.has(name)) {
        const safe = readValue(name, value, block, variables, lost);
        if (safe === undefined) continue;
        // Each octave doubles the work, and past ten none can be seen.
        at.set(name, name === "numOctaves" ? String(Math.min(10, Number(safe) || 1)) : safe);
        const differs = mayDiffer(name, safe);
        if (differs) missing.add(differs);
      }
    }
    if (tag === "feDropShadow") missing.add("a drop shadow");
    const made: SvgNode = { tag, at, style, children: [] };
    const id = at.get("id");
    if (id && !byId.has(id)) byId.set(id, made);
    const isText = TEXT_TAGS.has(tag);
    hasText ||= isText;
    const tagged = node.children.filter((c) => typeof c !== "string");
    // Illustrator offers its own data first, then the drawing for everyone else.
    const chosen =
      tag === "switch"
        ? tagged
            .filter((c) => !c.at.has("requiredExtensions") && bare(c.name) !== "foreignObject")
            .slice(0, 1)
        : node.children;
    for (const child of chosen) {
      if (typeof child === "string") {
        if (isText) made.children.push(child);
        continue;
      }
      const name = bare(child.name);
      const known = name === "a" ? (isText ? "tspan" : "g") : name;
      if (known === "style")
        rules.push(...rulesIn(textIn(child), variables, missing, lost, isForRoot));
      else if (TAGS.has(known)) made.children.push(clean(child, known));
      else if (LEFT_OUT[known]) missing.add(LEFT_OUT[known]);
    }
    return made;
  };
  const root = clean(raw, "svg");
  if (!hasText) lost.delete(OWN_FONT);
  const size = sizeOf(root);
  checkUnfolded(root, byId, rules, Math.max(size.viewBox[2], size.viewBox[3]));

  const write = (node: SvgNode): string => {
    const at = [...node.at].map(([name, value]) => ` ${name}="${encoded(value)}"`).join("");
    const style = node.style.length > 0 ? ` style="${encoded(cssOf(node.style))}"` : "";
    const inside = node.children
      .map((c) => (typeof c === "string" ? encoded(c) : write(c)))
      .join("");
    return `<${node.tag}${at}${style}${inside ? `>${inside}</${node.tag}>` : "/>"}`;
  };
  return {
    root,
    rules,
    byId,
    ...size,
    missing: [...new Set([...missing, ...lost])],
    toText: (width = size.width, height = size.height) => {
      const at = new Map(root.at)
        .set("width", String(width))
        .set("height", String(height))
        .set("viewBox", size.viewBox.join(" "));
      const css = rules.map((r) => `${r.selector}{${cssOf(r.style)}}`).join("");
      const children = css
        ? [{ tag: "style", at: new Map(), style: [], children: [css] }, ...root.children]
        : root.children;
      return write({ ...root, at, children }).replace(
        "<svg",
        '<svg xmlns="http://www.w3.org/2000/svg"',
      );
    },
  };
}
