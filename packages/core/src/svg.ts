// Reads an SVG from outside and writes a clean one. Nothing is deleted from the original: the copy is
// rebuilt from the tags, attributes and values listed here, so what isn't known can't get through.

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
const FUNCTIONS = list(`
  url rgb rgba hsl hsla matrix translate translatex translatey scale scalex scaley rotate skewx skewy`);

// Left out with everything inside; the ones named here would have been seen.
const LEFT_OUT: Readonly<Record<string, string>> = {
  foreignObject: "web page content",
  animate: "its animation",
  animateMotion: "its animation",
  animateTransform: "its animation",
  set: "its animation",
  video: "a video",
};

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
const LINK = /url\(\s*(["']?)([^"')]*)\1\s*\)/gi;

// The value if it can only mean something inside the file. A backslash can spell out a hidden link.
function safeValue(value: string): string | undefined {
  if (/[\\{}<>;@]/.test(value)) return undefined;
  if (!value.includes("(")) return value.trim();
  if (value.length > MAX_VALUE) return undefined;
  let safe = true;
  const tidy = value.replace(LINK, (_, _quote, target: string) => {
    if (!INSIDE.test(target.trim())) safe = false;
    return `url(${target.trim()})`;
  });
  for (const [, name] of tidy.matchAll(/([\w-]*)\(/g))
    if (!FUNCTIONS.has(name!.toLowerCase())) safe = false;
  // Every url( must have been read as one above.
  const links = tidy.match(/url\(/gi)?.length ?? 0;
  return safe && links === (tidy.match(/url\(#[^\s"'()]+\)/g)?.length ?? 0)
    ? tidy.trim()
    : undefined;
}

const mayDiffer = (name: string, value: string): string | undefined =>
  name === "mix-blend-mode" && value !== "normal"
    ? "its blend modes"
    : name === "vector-effect" && value !== "none"
      ? "lines of fixed width"
      : undefined;

function declarations(css: string, missing: Set<string>): SvgDeclaration[] {
  return css.split(";").flatMap((part): SvgDeclaration[] => {
    const colon = part.indexOf(":");
    if (colon < 0) return [];
    const name = part.slice(0, colon).trim().toLowerCase();
    if (!PROPERTIES.has(name) && name !== "transform") return [];
    const important = /!\s*important\s*$/i;
    const raw = part.slice(colon + 1);
    const value = safeValue(raw.replace(important, ""));
    if (!value) return [];
    const differs = mayDiffer(name, value);
    if (differs) missing.add(differs);
    return [[name, value, important.test(raw)]];
  });
}

// An @ rule without a block.
const START = /\s*@[^{;]*;/y;
const SELECTOR = /^[\w\u0080-\uffff\s.#>*-]+$/;

// Plain rules only: rules under an @ (imports, fonts, screen sizes, dark mode) are left out.
function rulesIn(css: string, missing: Set<string>): SvgRule[] {
  const text = css.replace(/\/\*[^]*?(?:\*\/|$)/g, " ").replace(/<!--|-->/g, " ");
  const rules: SvgRule[] = [];
  for (let i = 0; i < text.length;) {
    START.lastIndex = i;
    if (START.exec(text)?.[0].endsWith(";")) {
      i = START.lastIndex;
      continue;
    }
    const brace = text.indexOf("{", i);
    if (brace < 0) break;
    if (/^\s*@/.test(text.slice(i, brace))) {
      let depth = 1;
      for (i = brace + 1; i < text.length && depth > 0; i++)
        if (text[i] === "{") depth++;
        else if (text[i] === "}") depth--;
      continue;
    }
    const close = text.indexOf("}", brace);
    const style = declarations(text.slice(brace + 1, close < 0 ? undefined : close), missing);
    if (style.length > 0)
      for (const selector of text.slice(i, brace).split(","))
        if (SELECTOR.test(selector)) rules.push({ selector: selector.trim(), style });
    if (rules.length > MAX_RULES) throw new SvgError(COMPLEX);
    i = close < 0 ? text.length : close + 1;
  }
  return rules;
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
  const byId = new Map<string, SvgNode>();
  const rules: SvgRule[] = [];

  const hrefOf = (tag: string, value: string): string | undefined => {
    const link = value.trim();
    if (INSIDE.test(link)) return link;
    const isPicture = tag === "image" || tag === "feImage";
    if (isPicture && EMBEDDED.test(link)) return link.replace(/\s+/g, "");
    if (isPicture && link)
      missing.add(link.startsWith("data:") ? "an embedded picture" : "a linked picture");
    else if (tag === "use" && link) missing.add("a part linked from another file");
    return undefined;
  };

  const clean = (node: Raw, tag: string): SvgNode => {
    const at = new Map<string, string>();
    let style: SvgDeclaration[] = [];
    for (const [name, value] of node.at) {
      if (name === "style") style = declarations(value, missing);
      else if (name === "href" || name === "xlink:href") {
        const href = at.has("href") ? undefined : hrefOf(tag, value);
        if (href) at.set("href", href);
      } else if (name === "id" || name === "class") {
        if (!/[<>"'&\\]/.test(value)) at.set(name, value.trim());
      } else if (name === "xml:space") at.set(name, value === "preserve" ? value : "default");
      else if (ATTRIBUTES.has(name) || PROPERTIES.has(name)) {
        const safe = safeValue(value);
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
        rules.push(
          ...rulesIn(child.children.filter((c) => typeof c === "string").join(""), missing),
        );
      else if (TAGS.has(known)) made.children.push(clean(child, known));
      else if (LEFT_OUT[known]) missing.add(LEFT_OUT[known]);
    }
    return made;
  };
  const root = clean(raw, "svg");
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
    missing: [...missing],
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
