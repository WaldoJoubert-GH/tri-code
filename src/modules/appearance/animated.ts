// Whether an image file moves, from its first bytes. Pure, for animated.test.ts.

const text = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** A GIF (taken to move), a WebP with the animation flag, or a PNG with an animation chunk before its pixels. */
export function animatedImage(b: Uint8Array): boolean {
  if (text(b, 0, 4) === "GIF8") return true;
  if (text(b, 0, 4) === "RIFF" && text(b, 8, 4) === "WEBP") return text(b, 12, 4) === "VP8X" && (b[20] & 2) !== 0;
  if (text(b, 1, 3) === "PNG") {
    // Chunks: a length, a type, the data, a checksum.
    for (let at = 8; at + 8 <= b.length; ) {
      const type = text(b, at + 4, 4);
      if (type === "acTL") return true;
      if (type === "IDAT") return false;
      at += 12 + (((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0);
    }
  }
  return false;
}
