import { describe, expect, test } from "bun:test";
import { cleanSvg, SvgError } from "./svg";

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (body: string, at = 'width="100" height="100"') => `<svg ${NS} ${at}>${body}</svg>`;
const BOX = '<rect width="50" height="50" fill="#0f0"/>';
const PIXEL = "data:image/png;base64,iVBORw0KGgo=";
const cleaned = (body: string) => cleanSvg(svg(body)).toText();
const problem = (text: string) => {
  try {
    cleanSvg(text);
  } catch (error) {
    if (error instanceof SvgError) return error.message;
    throw error;
  }
  return undefined;
};

describe("a hostile SVG", () => {
  // Every way in we know of; "evil" marks what must not come out.
  test.each([
    ["script", `<script>evil()</script>${BOX}`],
    ["script with a prefix", `<svg:script>evil()</svg:script>${BOX}`],
    ["handler", '<rect onclick="evil()" ONLOAD="evil()" width="5" height="5"/>'],
    ["web page", '<foreignObject><iframe src="http://evil"/></foreignObject>'],
    ["picture link", '<image href="http://evil/a.png" width="9" height="9"/>'],
    ["old picture link", '<image xlink:href="//evil/a.png" width="9" height="9"/>'],
    ["file link", '<image href="file:///C:/evil.png" width="9" height="9"/>'],
    ["file path", '<image href="C:\\evil.png" width="9" height="9"/>'],
    ["relative path", '<image href="../evil.png" width="9" height="9"/>'],
    ["link spelled in numbers", '<image href="&#104;ttp://evil/a.png" width="9" height="9"/>'],
    ["SVG inside data", '<image href="data:image/svg+xml;base64,evil" width="9" height="9"/>'],
    ["script link", '<a href="javascript:evil()"><rect width="5" height="5"/></a>'],
    ["part of another file", '<use href="http://evil/a.svg#b"/>'],
    ["animated link", '<image><animate attributeName="href" to="http://evil"/></image>'],
    ["import", `<style>@import url(http://evil/a.css); @import "evil.css";</style>${BOX}`],
    ["font", `<style>@font-face{font-family:x;src:url(http://evil/f)}</style>${BOX}`],
    ["style sheet link", `<style>.a{fill:url(http://evil/a#b)}</style>${BOX}`],
    ["style sheet in a comment", `<style>/*x*/.a{fill:url("http://evil")}</style>${BOX}`],
    ["escaped url", `<style>.a{fill:u\\72l(http://evil)}</style>${BOX}`],
    ["style link", '<rect style="fill:url(http://evil)" width="5" height="5"/>'],
    ["paint link", '<rect fill="url(http://evil#a)" width="5" height="5"/>'],
    ["filter link", '<rect filter="url(evil.svg#a)" width="5" height="5"/>'],
    ["half a link", '<rect fill="url(http://evil" width="5" height="5"/>'],
    ["image-set", "<rect style='fill:image-set(\"http://evil\" 1x)' width='5' height='5'/>"],
    ["breaking out of a style", "<style>.a{fill:red}&lt;/style>&lt;script>evil()</style>"],
    ["breaking out of a name", "<rect id='a\"><script>evil()' width='5' height='5'/>"],
    ["unknown tag", "<evil/><embed src='evil'/>"],
  ])("%s does not come through", (_, body) => {
    const text = cleaned(body);
    expect(text).not.toContain("evil");
    expect(text).not.toMatch(/script|javascript|@import|@font-face|https?:(?!\/\/www\.w3\.org)/i);
    expect(cleanSvg(text).toText()).toBe(text);
  });

  test("its own names for files stay plain text, never what they point to", () => {
    const text = `<!DOCTYPE svg [<!ENTITY x SYSTEM "file:///C:/evil>.txt"> <!ENTITY y "<script/>">]>${svg("<text>&x;&y;</text>")}`;
    expect(cleanSvg(text).toText()).toContain("<text>&amp;x;&amp;y;</text>");
    expect(cleanSvg(text).toText()).not.toContain("evil");
  });

  test("what was left out is named, once, and only if it would have been seen", () => {
    const { missing } = cleanSvg(
      svg('<script/><image href="http://a"/><image href="b.png"/><foreignObject/>'),
    );
    expect(missing).toEqual(["a linked picture", "web page content"]);
    expect(cleanSvg(svg(`<metadata><x:y/></metadata>${BOX}`)).missing).toEqual([]);
  });
});

describe("a harmless SVG", () => {
  test("keeps its drawing, inside links and embedded pictures", () => {
    const body = `<linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient><rect fill="url(#g)" width="9" height="9"/><image href="${PIXEL}" width="9" height="9"/><use href="#g"/>`;
    expect(cleaned(body)).toContain(body);
  });

  test("keeps plain style rules and drops those under an @", () => {
    const css =
      "@charset 'a';.a,g > .b{fill:url('#g')!important;behavior:x}@media print{.a{fill:red}}#c{color:red}";
    expect(cleaned(`<style><![CDATA[${css}]]></style>${BOX}`)).toContain(
      "<style>.a{fill:url(#g)!important}g &gt; .b{fill:url(#g)!important}#c{color:red}</style>",
    );
  });

  test("reads tags written with a prefix, and Illustrator's switch", () => {
    const text = `<s:svg xmlns:s="http://www.w3.org/2000/svg" width="9" height="9"><s:switch><s:foreignObject requiredExtensions="x"/><s:g><s:path d="M0 0h9"/></s:g></s:switch></s:svg>`;
    const { missing, toText } = cleanSvg(text);
    expect(toText()).toContain('<switch><g><path d="M0 0h9"/></g></switch>');
    expect(missing).toEqual([]);
  });

  test.each([
    ['width="40" height="20"', [40, 20], [0, 0, 40, 20]],
    ['viewBox="5 5 40 20"', [40, 20], [5, 5, 40, 20]],
    ['width="100%" height="100%" viewBox="0,0,40,20"', [40, 20], [0, 0, 40, 20]],
    ['width="80" viewBox="0 0 40 20"', [80, 40], [0, 0, 40, 20]],
    ['width="1in" height="72pt" viewBox="0 0 1 1"', [96, 96], [0, 0, 1, 1]],
  ])("size from %s", (at, size, viewBox) => {
    const made = cleanSvg(svg(BOX, at));
    expect([made.width, made.height]).toEqual(size);
    expect(made.viewBox).toEqual(viewBox as never);
    expect(cleanSvg(made.toText(200, 100))).toMatchObject({ width: 200, height: 100 });
  });
});

describe("an SVG that can't be used", () => {
  const DAMAGED = "The SVG is damaged and can't be read. Export it again, or use a PNG.";
  const COMPLEX = "The SVG has too many parts. Export a simpler one, or a PNG about 2000 px wide.";
  const copies = (of: (level: number) => string, end: string) =>
    svg(
      `<defs><g id="a0">${BOX}</g>${Array.from({ length: 9 }, (_, i) => of(i)).join("")}</defs>${end}`,
    );
  const uses = (id: string) => `<use href="#${id}"/>`.repeat(10);

  test.each([
    ["empty", " \n\uFEFF", "The SVG is empty. Export it again, or use a PNG."],
    ["cut off", svg(BOX).slice(0, -9), DAMAGED],
    ["crossed tags", svg("<g><a></g></a>"), DAMAGED],
    ["not an SVG", "<html><svg/></html>", DAMAGED],
    ["words", "hello", DAMAGED],
    [
      "no size",
      svg(BOX, ""),
      "The SVG has no size. Export it with a width and height, or use a PNG.",
    ],
    ["part inside itself", svg('<g id="a"><use href="#a"/></g>'), DAMAGED],
    [
      "pattern inside itself",
      svg('<pattern id="p"><rect fill="url(#p)"/></pattern><rect fill="url(#p)"/>'),
      DAMAGED,
    ],
    ["nested too deep", svg("<g>".repeat(50_000) + "</g>".repeat(50_000)), COMPLEX],
    ["too many parts", svg("<g/>".repeat(20_001)), COMPLEX],
    [
      "unfolding copies",
      copies((i) => `<g id="a${i + 1}">${uses(`a${i}`)}</g>`, uses("a9")),
      COMPLEX,
    ],
    [
      "unfolding patterns",
      copies(
        (i) => `<pattern id="p${i}">${`<rect fill="url(#p${i - 1})"/>`.repeat(10)}</pattern>`,
        '<rect fill="url(#p8)"/>',
      ),
      COMPLEX,
    ],
    [
      "unfolding masks set by a style rule",
      svg(
        `<style>${Array.from({ length: 9 }, (_, i) => `.m${i}{mask:url(#m${i})}`).join("")}</style>${Array.from({ length: 9 }, (_, i) => `<mask id="m${i}">${`<rect class="m${i - 1}"/>`.repeat(10)}</mask>`).join("")}<rect class="m8"/>`,
      ),
      COMPLEX,
    ],
    // Small files that would keep the canvas library drawing for minutes.
    [
      "many heavy filters",
      svg(
        `<filter id="f"><feGaussianBlur stdDeviation="9"/></filter>${'<rect filter="url(#f)"/>'.repeat(70)}`,
      ),
      COMPLEX,
    ],
    [
      "masks in masks",
      svg(
        `${Array.from({ length: 60 }, (_, i) => `<mask id="m${i}"><rect mask="url(#m${i - 1})"/></mask>`).join("")}${'<rect mask="url(#m59)"/>'.repeat(30)}`,
      ),
      COMPLEX,
    ],
    [
      "dashes too fine to see",
      svg(`<style>.a{stroke-dasharray:0.001}</style>${'<path class="a" d="M0 0H9"/>'.repeat(200)}`),
      COMPLEX,
    ],
    ["a line of endless points", svg(`<path d="M0 0${"L9 9".repeat(80_000)}"/>`), COMPLEX],
    [
      "a chain of copies",
      svg(Array.from({ length: 9_000 }, (_, i) => `<use id="u${i}" href="#u${i + 1}"/>`).join("")),
      COMPLEX,
    ],
  ])("%s says what to do", (_, text, says) => {
    expect(problem(text)).toBe(says);
  });

  // Each would take minutes if any reader went back over what it had read.
  const long = 3_000_000;
  test.each([
    ["one long word", svg(`<path d="${"a".repeat(long)}("/>`)],
    ["one long number", svg(BOX, `width="${"1".repeat(long)}x" height="9"`)],
    ["spaces", svg(`<rect ${" ".repeat(long)}`)],
    ["open comments", svg(`<style>${"/*".repeat(long / 2)}</style>`)],
    ["style rules without an end", svg(`<style>${"@a{}".repeat(long / 4)}</style>`)],
    ["style names", svg(`<style>${"a ".repeat(long / 2)}{fill:red}</style>`)],
    ["ampersands", svg(`<text>${"&#".repeat(long / 2)}</text>`)],
    ["brackets", "<!DOCTYPE ".repeat(long / 10)],
    ["open links", svg(`<rect fill="${"url(".repeat(2_000)}"/>`)],
  ])("%s is read in one go", (_, text) => {
    const started = performance.now();
    problem(text);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
