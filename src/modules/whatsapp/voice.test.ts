import { describe, expect, test } from "bun:test";
import { oggOf, samplesOf } from "./voice";

/** A WebM element with a one-byte or, when `open`, an unknown size. */
const el = (id: number[], body: number[], open = false) => [...id, ...(open ? [0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff] : [0x40 | (body.length >> 8), body.length & 255]), ...body];

describe("a voice note's file", () => {
  test("a packet's length", () => {
    expect([[0xf8], [0xfc], [0x78], [0xf9], [0xfb, 3], [0x08]].map((p) => samplesOf(Uint8Array.from(p)))).toEqual([960, 960, 960, 1920, 2880, 960]);
  });

  test("the packets move from WebM to Ogg", () => {
    const head = [...new TextEncoder().encode("OpusHead"), 1, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    const packet = (n: number) => [0xf8, ...Array<number>(n).fill(7)];
    const block = (p: number[]) => el([0xa3], [0x81, 0, 0, 0x80, ...p]);
    const cluster = (l: number[][]) => el([0x1f, 0x43, 0xb6, 0x75], [...el([0xe7], [0]), ...l.flatMap(block)], true);
    const webm = [
      ...el([0x1a, 0x45, 0xdf, 0xa3], [0x42, 0x86, 0x81, 1]),
      ...el([0x18, 0x53, 0x80, 0x67], [
        ...el([0x16, 0x54, 0xae, 0x6b], el([0xae], [...el([0xd7], [1]), ...el([0x63, 0xa2], head)])),
        ...cluster(Array.from({ length: 60 }, () => packet(10))),
        ...cluster([packet(299), packet(254)]),
      ], true),
    ];
    const { ogg, secs } = oggOf(Uint8Array.from(webm));
    expect(secs).toBeCloseTo(62 * 0.02);
    const pages: { flags: number; samples: number; body: number[]; lacing: number[] }[] = [];
    for (let at = 0; at < ogg.length;) {
      expect([...ogg.slice(at, at + 4)]).toEqual([0x4f, 0x67, 0x67, 0x53]);
      const lacing = [...ogg.slice(at + 27, at + 27 + ogg[at + 26])], from = at + 27 + lacing.length, to = from + lacing.reduce((a, b) => a + b, 0);
      pages.push({ flags: ogg[at + 5], samples: new DataView(ogg.buffer).getUint32(at + 6, true), lacing, body: [...ogg.slice(from, to)] });
      at = to;
    }
    expect(pages.map((p) => [p.flags, p.samples])).toEqual([[2, 0], [0, 0], [0, 48_000], [4, 62 * 960]]);
    expect(pages[0].body).toEqual(head);
    expect(pages[3].lacing.slice(-4)).toEqual([255, 45, 255, 0]);
    expect(pages[2].body.slice(0, 11)).toEqual(packet(10));
  });

  test("nothing recorded is said so", () => {
    expect(() => oggOf(new Uint8Array())).toThrow("nothing was recorded");
  });
});
