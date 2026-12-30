// bun test: telling moving images from still ones (animated.ts).

import { expect, test } from "bun:test";
import { animatedImage } from "./animated";

const bytes = (...parts: (string | number[])[]) => new Uint8Array(parts.flatMap((p) => (typeof p === "string" ? [...p].map((c) => c.charCodeAt(0)) : p)));
const chunk = (type: string, data: number[]) => bytes([0, 0, 0, data.length], type, data, [0, 0, 0, 0]);
const png = (...chunks: Uint8Array[]) => bytes([0x89], "PNG", [13, 10, 26, 10], ...chunks.map((c) => [...c]));
const webp = (kind: string, flags: number) => bytes("RIFF", [0, 0, 0, 0], "WEBP", kind, [10, 0, 0, 0], [flags]);

test("GIF, animated WebP and APNG move", () => {
  expect(animatedImage(bytes("GIF89a"))).toBe(true);
  expect(animatedImage(webp("VP8X", 0x02))).toBe(true);
  expect(animatedImage(png(chunk("IHDR", [1, 2, 3]), chunk("acTL", [0]), chunk("IDAT", [])))).toBe(true);
});

test("the rest are still", () => {
  expect(animatedImage(webp("VP8X", 0x10))).toBe(false);
  expect(animatedImage(webp("VP8 ", 0xff))).toBe(false);
  expect(animatedImage(png(chunk("IHDR", [1, 2, 3]), chunk("IDAT", []), chunk("acTL", [0])))).toBe(false);
  expect(animatedImage(bytes([0xff, 0xd8, 0xff]))).toBe(false);
  expect(animatedImage(new Uint8Array())).toBe(false);
});
