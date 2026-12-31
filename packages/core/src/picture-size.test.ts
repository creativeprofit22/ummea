import { expect, test } from "bun:test";
import { pictureSize } from "./picture-size";

const sizeOf = (hex: string) =>
  pictureSize(Buffer.from(hex.replace(/\s/g, ""), "hex").toString("base64"));
const webp = (rest: string) => sizeOf(`52494646 00000000 57454250 ${rest}`);

test("each kind of picture gives its size from its header", () => {
  const size = { width: 6_000, height: 5_000 };
  expect(sizeOf("89504e470d0a1a0a 0000000d 49484452 00001770 00001388")).toEqual(size);
  expect(sizeOf("474946383961 7017 8813")).toEqual(size);
  expect(webp("56503858 0a000000 00000000 6f1700 871300")).toEqual(size);
  expect(webp("56503820 00000000 000000 9d012a 7017 8813")).toEqual(size);
  expect(webp("5650384c 00000000 2f 6fd7e104")).toEqual(size);
  // Notes, padding and a table come before the frame.
  expect(
    sizeOf("ffd8 ffe10006 ffc0ffc0 ff ffc40004 0000 ffc2 0011 08 1388 1770 03 0000000000"),
  ).toEqual(size);
});

test("what can't be read has no size", () => {
  for (const hex of ["", "00", "89504e47", "ffd8", "ffd8ffe00000", "ffd8ffda0004000000000000"])
    expect(sizeOf(hex)).toBeUndefined();
  expect(webp("41424344")).toBeUndefined();
  expect(pictureSize("=a=b=")).toBeUndefined();
});
