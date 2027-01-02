import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";
import { createCanvas, loadImage, type CanvasPattern, type Image } from "@napi-rs/canvas";
import { cleanSvg, DEFAULT_BUILD, DEFAULT_STYLE_PRESET } from "@ummea/core";
import { probeMedia } from "./ffmpeg";
import { openJournal, type Journal } from "./journal";
import { createProjectStore, type ProjectStore } from "./projects";
import { texturePainter } from "./render-graphics-paint";
import { keptSvg, loadPicture, shapesOf } from "./svg-import";
import { resolveTools } from "./toolchain";

const NS = 'xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"';
const svg = (body: string, at = 'width="100" height="50"') => `<svg ${NS} ${at}>${body}</svg>`;
const RING = '<path fill="#00f" d="M5 5h40v40h-40zM15 15v20h20v-20z"/>';

let dir: string;
let journal: Journal;
let store: ProjectStore;
let project: { id: string; folder: string };
const file = (name: string, data: string | Uint8Array) => {
  const path = join(dir, name);
  writeFileSync(path, data);
  return path;
};
const add = (...paths: string[]) => store.import(project.id, paths);
const media = () => readdirSync(join(project.folder, "media")).sort();

beforeAll(async () => {
  const { ffprobe } = await resolveTools(
    DEFAULT_BUILD,
    resolve(import.meta.dir, "../../../../.gg/tools"),
  );
  dir = mkdtempSync(join(tmpdir(), "ummea-svg-"));
  journal = openJournal(":memory:");
  store = createProjectStore({
    journal,
    projectsDir: join(dir, "projects"),
    measureSound: async () => null,
    probe: (path) => probeMedia(ffprobe, path),
    log: () => {},
  });
  const made = store.create("Logos");
  project = { id: made.project.id, folder: made.folder };
});
afterAll(() => {
  journal.close();
  rmSync(dir, { recursive: true, force: true });
});

const pixels = (image: Image) => {
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext("2d");
  ctx.drawImage(image, 0, 0);
  return ctx.getImageData(0, 0, image.width, image.height).data;
};
const count = (
  data: Uint8ClampedArray,
  is: (r: number, g: number, b: number, a: number) => boolean,
) => {
  let n = 0;
  for (let i = 0; i < data.length; i += 4)
    if (is(data[i]!, data[i + 1]!, data[i + 2]!, data[i + 3]!)) n++;
  return n;
};

describe("importing an SVG", () => {
  test("a simple one becomes a sharp see-through picture that says it can be shapes", async () => {
    const path = file("My logo.svg", svg(RING));
    const before = readFileSync(path, "utf8");
    const { added, failed, notes, revision } = await add(path);
    expect(failed).toEqual([]);
    expect(notes).toEqual([
      "My logo.svg: simple drawing, 1 shape. place_icon with assetId places it as editable shapes.",
    ]);
    expect(added).toMatchObject([
      { name: "My logo.svg", media: "image", width: 2_048, height: 1_024 },
    ]);
    expect(media()).toEqual([
      expect.stringMatching(/^My-logo-[\da-f]{8}\.png$/),
      expect.stringMatching(/^My-logo-[\da-f]{8}\.svg$/),
    ]);
    const image = await loadImage(added[0]!.path);
    const data = pixels(image);
    const at = (x: number, y: number) =>
      Array.from(data.subarray((y * 2_048 + x) * 4, (y * 2_048 + x) * 4 + 4));
    expect([at(200, 200), at(512, 512)]).toEqual([
      [0, 0, 255, 255],
      [0, 0, 0, 0],
    ]);
    expect(readFileSync(path, "utf8")).toBe(before);

    const again = await add(path, path);
    expect(again).toMatchObject({ revision, added: [], reused: [{ id: added[0]!.id }] });
    expect(again.notes).toHaveLength(1);
    // The same file changed is a new picture; the old one stays for the timeline that uses it.
    writeFileSync(path, svg(RING.replace("#00f", "#f00")));
    expect((await add(path)).added).toHaveLength(1);
    expect(media()).toHaveLength(4);
  });

  test("one with parts that have no shape is kept as a picture, and says why", async () => {
    const gradient = `<linearGradient id="g"><stop stop-color="#f00"/><stop offset="1" stop-color="#00f"/></linearGradient><rect width="100" height="50" fill="url(#g)"/>`;
    const { added, notes } = await add(
      file("sky.svg", svg(gradient)),
      file(
        "word.svg",
        svg('<text y="40" font-size="40">Hi</text><image href="http://127.0.0.1:1/a.png"/>'),
      ),
    );
    expect(added).toHaveLength(2);
    expect(notes).toEqual([
      "sky.svg: kept as a picture, because it uses gradients.",
      "word.svg: kept as a picture, because it uses text. Left out or drawn differently: a linked picture. Its text was drawn once with this computer's fonts; if they look wrong, export the text as outlines.",
    ]);
    const data = pixels(await loadImage(added[0]!.path));
    expect(count(data, (r) => r > 200)).toBeGreaterThan(1_000);
    expect(count(data, (_r, _g, b) => b > 200)).toBeGreaterThan(1_000);
  });

  test("newer ways to write a colour are drawn, as a picture and as shapes", async () => {
    const reds = ["oklch(0.63 0.26 29)", "var(--brand, #ff0000)", "color(srgb 1 0 0 / 1)"];
    const { added, notes } = await add(
      ...reds.map((red, i) =>
        file(`red${i}.svg`, svg(`<rect width="100" height="50" fill="${red}"/>`)),
      ),
    );
    expect(added).toHaveLength(reds.length);
    for (const [i, { path }] of added.entries()) {
      expect(notes[i]).toEndWith("places it as editable shapes.");
      const data = pixels(await loadImage(path));
      expect(count(data, (r, g, b, a) => r > 250 && g < 5 && b < 5 && a === 255)).toBe(
        data.length / 4,
      );
    }
    const half = cleanSvg(svg('<rect width="100" height="50" fill="oklch(0.63 0.26 29 / 0.5)"/>'));
    const shapes = await shapesOf(half, { width: 100, height: 100 }, { sizePermille: 1_000 });
    expect(shapes).toMatchObject({
      layers: [{ fill: expect.stringMatching(/^#f[\da-f]0.0.80$/) }],
    });
  });

  test("an embedded picture too large to draw is named", async () => {
    // White, one bit a pixel, so a huge one is quick to make.
    const picture = (width: number, height: number) => {
      const chunk = (name: string, data: Uint8Array) => {
        const body = Buffer.concat([Buffer.from(name), data]);
        const [length, sum] = [Buffer.alloc(4), Buffer.alloc(4)];
        length.writeUInt32BE(data.length);
        sum.writeUInt32BE(crc32(body));
        return Buffer.concat([length, body, sum]);
      };
      const header = Buffer.alloc(13);
      header.writeUInt32BE(width, 0);
      header.writeUInt32BE(height, 4);
      header[8] = 1;
      const across = 1 + Math.ceil(width / 8);
      const rows = Buffer.alloc(across * height, 255);
      for (let y = 0; y < height; y++) rows[y * across] = 0;
      const png = Buffer.concat([
        Buffer.from("89504e470d0a1a0a", "hex"),
        chunk("IHDR", header),
        chunk("IDAT", deflateSync(rows)),
        chunk("IEND", Buffer.alloc(0)),
      ]);
      return `<image width="50" height="50" preserveAspectRatio="none" href="data:image/png;base64,${png.toString("base64")}"/>`;
    };
    const bar = '<rect x="60" width="40" height="50"/>';
    const { added, failed, notes } = await add(
      file("most.svg", svg(picture(8_192, 4_096) + bar)),
      file("huge.svg", svg(picture(8_192, 4_097) + bar)),
      file("alone.svg", svg(picture(8_192, 4_097))),
    );
    const white = async (path: string) =>
      count(pixels(await loadImage(path)), (r, _g, _b, a) => r > 250 && a > 250);
    // The library's limit is where we say it is.
    expect(await white(added[0]!.path)).toBeGreaterThan(1_000_000);
    expect(await white(added[1]!.path)).toBe(0);
    expect(notes).toEqual([
      "most.svg: kept as a picture, because it uses a picture inside it.",
      "huge.svg: kept as a picture, because it uses a picture inside it. Left out or drawn differently: an embedded picture over 33.5 million px (5,792 x 5,792).",
    ]);
    expect(failed.map((f) => f.reason)).toEqual([
      "The SVG draws nothing: it has an embedded picture over 33.5 million px (5,792 x 5,792). Make that picture smaller, or use a PNG.",
    ]);
  });

  // Two outlines that cross and run opposite ways leave a gap our shapes would fill.
  test("shapes that would look different are kept as a picture", async () => {
    const crossed = '<path d="M5 5h30v40h-30zM20 10v30h30v-30z"/>';
    const { notes } = await add(file("crossed.svg", svg(crossed)));
    expect(notes[0]).toBe(
      "crossed.svg: kept as a picture, because it uses outlines our shapes draw differently.",
    );
  });

  test("other ways to save text are read", async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(svg(RING), "utf16le")]);
    const { added } = await add(
      file("utf16.svg", utf16),
      file("bom.SVG", `\uFEFF<?xml version="1.0"?>\n${svg(RING)}`),
    );
    expect(added.map((a) => a.name)).toEqual(["utf16.svg", "bom.SVG"]);
  });

  test("each problem says what to do, and stops nothing else", async () => {
    const files = [
      file("empty.svg", ""),
      file("damaged.svg", svg(RING).slice(0, -12)),
      file("page.svg", "<!DOCTYPE html><html><body>404</body></html>"),
      file("large.svg", svg(" ".repeat(13 * 1024 * 1024 + 5))),
      file("unsized.svg", svg(RING, "")),
      file("blank.svg", svg('<path display="none" d="M0 0h9v9z"/>')),
      file("packed.svgz", Bun.gzipSync(Buffer.from(svg(RING)))),
      join(dir, "missing.svg"),
    ];
    const { added, failed, notes } = await add(...files, file("fine.svg", svg(RING + RING)));
    expect(failed.map((f) => f.path)).toEqual(files);
    expect(failed.map((f) => f.reason)).toEqual([
      "The SVG is empty. Export it again, or use a PNG.",
      "The SVG is damaged and can't be read. Export it again, or use a PNG.",
      "The SVG is damaged and can't be read. Export it again, or use a PNG.",
      "The SVG is too large (14 MB, limit 10 MB). Export a simpler one, or a PNG about 2000 px wide.",
      "The SVG has no size. Export it with a width and height, or use a PNG.",
      "The SVG draws nothing. Check its layers are visible, or use a PNG.",
      "Compressed SVG. Save it as a plain .svg.",
      "file not found",
    ]);
    expect(added.map((a) => a.name)).toEqual(["fine.svg"]);
    expect(notes).toHaveLength(1);
    expect(
      media().filter((f) => /empty|damaged|page|large|unsized|blank|packed|part$/.test(f)),
    ).toEqual([]);
  });
});

describe("a hostile SVG", () => {
  let server: ReturnType<typeof Bun.serve>;
  const asked: string[] = [];
  let hostile: string;
  // Pure red is only in the marker picture, on disk and on the server.
  const isMarker = (r: number, g: number, b: number, a: number) =>
    a > 200 && r > 230 && g < 40 && b < 40;

  beforeAll(() => {
    const canvas = createCanvas(20, 20);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ff0000";
    ctx.fillRect(0, 0, 20, 20);
    const png = canvas.toBuffer("image/png");
    const marker = file("marker.png", png);
    server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch: (request) => {
        asked.push(request.url);
        return new Response(new Uint8Array(png), { headers: { "content-type": "image/png" } });
      },
    });
    const web = `http://127.0.0.1:${server.port}`;
    const links = [
      `${web}/a.png`,
      pathToFileURL(marker).href,
      marker,
      "marker.png",
      "./marker.png",
    ];
    const images = links.flatMap((link) =>
      ["href", "xlink:href"].map((at) => `<image ${at}="${link}" width="100" height="50"/>`),
    );
    hostile = `<!DOCTYPE svg [<!ENTITY m SYSTEM "${pathToFileURL(marker).href}">]>${svg(
      `<style>@import url(${web}/b.css);@font-face{font-family:x;src:url(${web}/c.woff)}.a{fill:url(${web}/d.svg#e)}</style>
       <script href="${web}/f.js">fetch("${web}/g")</script>${RING}${images.join("")}
       <use href="${web}/h.svg#i"/><rect class="a" x="60" width="9" height="9" onload="fetch('${web}/j')"/>
       <filter id="k"><feImage href="${web}/l.png"/></filter><rect x="70" width="9" height="9" filter="url(#k)"/>
       <foreignObject width="50" height="50"><img src="${web}/m.png"/></foreignObject>`,
    )}`;
  });
  afterAll(() => server.stop(true));

  const safe = (data: Uint8ClampedArray) => {
    expect(count(data, isMarker)).toBe(0);
    // Its harmless part still draws.
    expect(count(data, (r, g, b, a) => a > 200 && b > 200 && r < 40 && g < 40)).toBeGreaterThan(
      100,
    );
  };

  test("imported, it draws only itself: no request, no outside file, nothing of it kept", async () => {
    const { added, notes } = await add(file("hostile.svg", hostile));
    safe(pixels(await loadImage(added[0]!.path)));
    expect(notes[0]).toContain("Left out or drawn differently: a linked picture,");
    const kept = readFileSync(added[0]!.path.replace(/png$/, "svg"), "utf8");
    expect(kept).not.toMatch(
      /127\.0\.0\.1|file:|marker|script|onload|import|font-face|foreignObject/i,
    );
    expect(keptSvg(added[0]!.path)?.width).toBe(100);
  });

  // An old project, or a file with a false name, can point straight at one.
  test.each(["hostile-direct.svg", "hostile.png"])(
    "used directly as %s, it is cleaned too",
    async (name) => {
      const path = file(name, hostile);
      safe(pixels(await loadPicture(path)));
      const paint = await texturePainter({ a: path }, 100, DEFAULT_STYLE_PRESET.colour.palette);
      const ctx = createCanvas(200, 100).getContext("2d");
      const box = { x: 0, y: 0, width: 200, height: 100 };
      ctx.fillStyle = paint(
        ctx,
        { kind: "image", assetId: "a", fit: "cover" },
        box,
      ) as CanvasPattern;
      ctx.fillRect(0, 0, 200, 100);
      safe(ctx.getImageData(0, 0, 200, 100).data);
    },
  );

  test("no address in it was ever asked for", async () => {
    await Bun.sleep(200);
    expect(asked).toEqual([]);
    // The server does answer, so silence above means something.
    await fetch(`http://127.0.0.1:${server.port}/check`);
    expect(asked).toHaveLength(1);
  });
});
