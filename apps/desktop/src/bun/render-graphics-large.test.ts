// The fast graphics path against the reference path at 480x270 (see render-graphics.test.ts).
import { beforeAll, test } from "bun:test";
import { registerFonts } from "./render-fonts";
import { BLURS, SIZES, fastEqualsReference } from "./render-graphics-fuzz";

beforeAll(() => registerFonts(() => {}));

const size = SIZES[1]!;
for (const [name, blur] of BLURS)
  test(`fast frames equal reference frames at ${size.width}x${size.height}, ${name}`, () =>
    fastEqualsReference(size, blur));
