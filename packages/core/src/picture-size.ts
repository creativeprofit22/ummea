export interface PictureSize {
  readonly width: number;
  readonly height: number;
}

/** A PNG, JPEG, WebP or GIF's size from its header, without decoding the picture. */
export function pictureSize(base64: string): PictureSize | undefined {
  let bytes: string;
  try {
    // A JPEG's size can come after long notes; the others have it in the first 30 bytes.
    bytes = atob(base64.startsWith("/9j/") ? base64 : base64.slice(0, 44));
  } catch {
    return undefined;
  }
  const at = (i: number) => bytes.charCodeAt(i);
  const big = (i: number) => at(i) * 256 + at(i + 1);
  const little = (i: number) => at(i) + at(i + 1) * 256;
  const sized = (width: number, height: number) =>
    width > 0 && height > 0 ? { width, height } : undefined;

  if (bytes.startsWith("\x89PNG"))
    return sized(big(16) * 65_536 + big(18), big(20) * 65_536 + big(22));
  if (bytes.startsWith("GIF8")) return sized(little(6), little(8));
  if (bytes.startsWith("RIFF") && bytes.startsWith("WEBP", 8)) {
    const kind = bytes.slice(12, 16);
    if (kind === "VP8X")
      return sized(1 + little(24) + at(26) * 65_536, 1 + little(27) + at(29) * 65_536);
    if (kind === "VP8 ") return sized(little(26) & 0x3fff, little(28) & 0x3fff);
    if (kind === "VP8L")
      return sized(
        1 + (little(21) & 0x3fff),
        1 + (at(22) >> 6) + (at(23) << 2) + ((at(24) & 0xf) << 10),
      );
    return undefined;
  }
  if (!bytes.startsWith("\xff\xd8")) return undefined;
  for (let i = 2; i + 8 < bytes.length && at(i) === 0xff;) {
    const marker = at(i + 1);
    if (marker === 0xff) i++;
    // The frame header: C0 to CF, but for three that hold tables.
    else if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return sized(big(i + 7), big(i + 5));
    else i += 2 + big(i + 2);
  }
  return undefined;
}
