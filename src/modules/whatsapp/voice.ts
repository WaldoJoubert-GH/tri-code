// Recording a voice note. WhatsApp plays Opus in an Ogg file, and the webview records Opus in a WebM
// one: the same sound, so it is only put in the other wrapping (`oggOf`), never encoded again.

const TYPE = "audio/webm;codecs=opus";

export type Voice = { ogg: Uint8Array; secs: number; wave: number[] };
export type Recording = {
  /** Stop, and get what was recorded. */
  done: () => Promise<Voice>;
  cancel: () => void;
};

/** Start recording; the webview asks for the microphone the first time. */
export async function record(): Promise<Recording> {
  if (!navigator.mediaDevices || typeof MediaRecorder === "undefined" || !MediaRecorder.isTypeSupported(TYPE)) throw "this computer's webview can't record voice notes";
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  } catch (e) {
    throw (e as DOMException).name === "NotFoundError" ? "there is no microphone" : "tri-code may not use the microphone: allow it in your system's settings";
  }
  const off = () => stream.getTracks().forEach((t) => t.stop());
  try {
    const rec = new MediaRecorder(stream, { mimeType: TYPE, audioBitsPerSecond: 32_000 });
    const parts: Blob[] = [];
    rec.ondataavailable = (e) => parts.push(e.data);
    const ended = new Promise<void>((r) => (rec.onstop = () => { off(); r(); }));
    rec.start();
    const stop = () => { if (rec.state !== "inactive") rec.stop(); };
    return {
      cancel: stop,
      done: async () => {
        stop();
        await ended;
        const { ogg, secs } = oggOf(new Uint8Array(await new Blob(parts).arrayBuffer()));
        return { ogg, secs: Math.max(1, Math.round(secs)), wave: await waveOf(ogg) };
      },
    };
  } catch (e) {
    off();
    throw e;
  }
}

/** How loud it is in 64 steps, 0 to 100, for the line WhatsApp draws. */
async function waveOf(ogg: Uint8Array): Promise<number[]> {
  const ctx = new OfflineAudioContext(1, 1, 48_000);
  const sound = (await ctx.decodeAudioData(ogg.slice().buffer)).getChannelData(0);
  const step = Math.max(1, Math.floor(sound.length / 64));
  const loud = Array.from({ length: 64 }, (_, i) => {
    let sum = 0;
    for (let j = i * step; j < Math.min(sound.length, (i + 1) * step); j++) sum += Math.abs(sound[j]);
    return sum / step;
  });
  const top = Math.max(...loud, 1e-4);
  return loud.map((v) => Math.round((v / top) * 100));
}

// ── WebM to Ogg ─────────────────────────────────────────────────────

/** Elements whose contents are read: Segment, Cluster, BlockGroup, Tracks, TrackEntry. */
const INTO = new Set([0x18538067, 0x1f43b675, 0xa0, 0x1654ae6b, 0xae]);
const PRIVATE = 0x63a2, SIMPLE_BLOCK = 0xa3, BLOCK = 0xa1;

/** The Opus header and packets in a WebM file. */
function packetsOf(b: Uint8Array): { head: Uint8Array | undefined; packets: Uint8Array[] } {
  const packets: Uint8Array[] = [];
  let head: Uint8Array | undefined;
  let at = 0;
  /** A number whose length is in its first bits. `keep`: with those bits, as ids are written. */
  const num = (keep: boolean) => {
    const len = Math.clz32(b[at]) - 23;
    let v = keep ? b[at] : b[at] & (0xff >> len);
    for (let i = 1; i < len; i++) v = v * 256 + (b[at + i] ?? 0);
    at += len;
    return v;
  };
  while (at < b.length) {
    const id = num(true), size = num(false);
    // Stepped into rather than over, which also does for a size the recorder didn't know yet.
    if (INTO.has(id)) continue;
    const body = b.subarray(at, at + size);
    if (id === PRIVATE) head = body;
    // Its track, time and flags come first: four bytes, with the one track there is.
    else if (id === SIMPLE_BLOCK || id === BLOCK) packets.push(body.subarray(4));
    at += size;
  }
  return { head, packets };
}

/** How long an Opus packet lasts, in samples at 48 kHz (RFC 6716, 3.1). */
export function samplesOf(p: Uint8Array): number {
  const kind = p[0] >> 3;
  const frame = kind < 12 ? [480, 960, 1920, 2880][kind & 3] : kind < 16 ? [480, 960][kind & 1] : [120, 240, 480, 960][kind & 3];
  return frame * [1, 2, 2, (p[1] ?? 0) & 63][p[0] & 3];
}

const CRC = Uint32Array.from({ length: 256 }, (_, i) => {
  let r = i << 24;
  for (let k = 0; k < 8; k++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1;
  return r;
});

/** An Ogg page (RFC 3533): `flags` is 2 for the first and 4 for the last. */
function page(packets: Uint8Array[], samples: number, serial: number, seq: number, flags: number): Uint8Array {
  const lacing = packets.flatMap((p) => [...Array<number>(Math.floor(p.length / 255)).fill(255), p.length % 255]);
  const out = new Uint8Array(27 + lacing.length + packets.reduce((n, p) => n + p.length, 0));
  const v = new DataView(out.buffer);
  out.set([0x4f, 0x67, 0x67, 0x53, 0, flags]);
  v.setBigUint64(6, BigInt(samples), true);
  v.setUint32(14, serial, true);
  v.setUint32(18, seq, true);
  out[26] = lacing.length;
  out.set(lacing, 27);
  let at = 27 + lacing.length;
  for (const p of packets) {
    out.set(p, at);
    at += p.length;
  }
  let crc = 0;
  for (const x of out) crc = (crc << 8) ^ CRC[((crc >>> 24) ^ x) & 255];
  v.setUint32(22, crc >>> 0, true);
  return out;
}

/** The Ogg file (RFC 7845) for a WebM recording, and its length in seconds. */
export function oggOf(webm: Uint8Array): { ogg: Uint8Array; secs: number } {
  const { head, packets } = packetsOf(webm);
  if (!packets.length) throw "nothing was recorded";
  const text = (s: string) => new TextEncoder().encode(s);
  const start = head ?? Uint8Array.of(...text("OpusHead"), 1, 1, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0);
  const tags = Uint8Array.of(...text("OpusTags"), 8, 0, 0, 0, ...text("tri-code"), 0, 0, 0, 0);
  const serial = crypto.getRandomValues(new Uint32Array(1))[0];
  const pages = [page([start], 0, serial, 0, 2), page([tags], 0, serial, 1, 0)];
  let samples = 0;
  // Up to a second each, and no more than a page's table holds.
  for (let i = 0; i < packets.length;) {
    const on: Uint8Array[] = [];
    let slots = 0, long = 0;
    while (i < packets.length && long < 48_000 && slots + Math.floor(packets[i].length / 255) + 1 <= 255) {
      slots += Math.floor(packets[i].length / 255) + 1;
      long += samplesOf(packets[i]);
      on.push(packets[i++]);
    }
    if (!on.length) throw "the recording can't be read";
    samples += long;
    pages.push(page(on, samples, serial, pages.length, i >= packets.length ? 4 : 0));
  }
  const ogg = new Uint8Array(pages.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of pages) {
    ogg.set(p, at);
    at += p.length;
  }
  return { ogg, secs: samples / 48_000 };
}
