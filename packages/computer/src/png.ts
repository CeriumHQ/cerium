import { Worker } from "node:worker_threads";

// Screenshots come back at the display's full resolution (a 4K screen is a ~2.5 MB PNG), which costs
// a model far more than it can use. This shrinks one to fit a bound, averaging each output pixel over
// the pixels it covers so text stays as legible as the size allows. Only 8-bit RGB and RGBA without
// interlacing, which is what agent-desktop writes; anything else is left as it is.

export interface Scaled {
  readonly png: Buffer;
  readonly width: number;
  readonly height: number;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Reads PNG IHDR dimensions without inflating IDAT chunks; undefined if unsupported or invalid. */
const readHeader = (png: Buffer): { readonly width: number; readonly height: number } | undefined => {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return undefined;
  let offset = 8;
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    if (offset + 12 + length > png.length) return undefined;
    if (type === "IHDR") {
      if (length < 13) return undefined;
      const bodyOffset = offset + 8;
      const depth = png[bodyOffset + 8];
      const color = png[bodyOffset + 9];
      const interlace = png[bodyOffset + 12];
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) return undefined;
      return { width: png.readUInt32BE(bodyOffset), height: png.readUInt32BE(bodyOffset + 4) };
    }
    if (type === "IEND") return undefined;
    offset += 12 + length;
  }
  return undefined;
};

/**
 * Self-contained worker script so 4K/5K PNG decode, box-filter downscale, and RLE deflate never
 * stall the backend event loop. Uses Node's native C++ `zlib.crc32`.
 */
const WORKER_SOURCE = `
const { parentPort } = require("node:worker_threads");
const { constants, crc32, deflateSync, inflateSync } = require("node:zlib");

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const paeth = (a, b, c) => {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
};

const decode = (png) => {
  if (png.length < 33 || !png.subarray(0, 8).equals(SIGNATURE)) return undefined;
  let offset = 8;
  let header;
  const data = [];
  while (offset + 8 <= png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("latin1", offset + 4, offset + 8);
    const body = png.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;
    if (type === "IHDR") {
      const depth = body[8], color = body[9], interlace = body[12];
      if (depth !== 8 || interlace !== 0 || (color !== 2 && color !== 6)) return undefined;
      header = { width: body.readUInt32BE(0), height: body.readUInt32BE(4), channels: color === 6 ? 4 : 3 };
    } else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
  }
  if (header === undefined || data.length === 0) return undefined;
  const { width, height, channels } = header;
  const raw = inflateSync(data.length === 1 ? data[0] : Buffer.concat(data));
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return undefined;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const source = y * (stride + 1) + 1;
    const row = y * stride;
    const above = row - stride;
    const first = y === 0;
    if (filter === 0 || (filter === 2 && first)) {
      pixels.set(raw.subarray(source, source + stride), row);
    } else if (filter === 1 || (filter === 4 && first)) {
      for (let i = 0; i < channels; i++) pixels[row + i] = raw[source + i];
      for (let i = channels; i < stride; i++)
        pixels[row + i] = raw[source + i] + pixels[row + i - channels];
    } else if (filter === 2) {
      for (let i = 0; i < stride; i++) pixels[row + i] = raw[source + i] + pixels[above + i];
    } else if (filter === 3 && first) {
      for (let i = 0; i < channels; i++) pixels[row + i] = raw[source + i];
      for (let i = channels; i < stride; i++)
        pixels[row + i] = raw[source + i] + (pixels[row + i - channels] >> 1);
    } else if (filter === 3) {
      for (let i = 0; i < channels; i++) pixels[row + i] = raw[source + i] + (pixels[above + i] >> 1);
      for (let i = channels; i < stride; i++)
        pixels[row + i] = raw[source + i] + ((pixels[row + i - channels] + pixels[above + i]) >> 1);
    } else if (filter === 4) {
      for (let i = 0; i < channels; i++) pixels[row + i] = raw[source + i] + pixels[above + i];
      for (let i = channels; i < stride; i++)
        pixels[row + i] = raw[source + i] + paeth(pixels[row + i - channels], pixels[above + i], pixels[above + i - channels]);
    } else return undefined;
  }
  return { width, height, channels, pixels };
};

const encode = (width, height, rgb) => {
  const stride = width * 3;
  const raw = Buffer.allocUnsafe(height * (stride + 1));
  const sub = Buffer.allocUnsafe(stride);
  const up = Buffer.allocUnsafe(stride);
  const paethRow = Buffer.allocUnsafe(stride);
  const candidates = [sub, up, paethRow];
  const codes = [1, 2, 4];
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    const above = row - stride;
    let subCost = 0;
    let upCost = 0;
    let paethCost = 0;
    for (let i = 0; i < stride; i++) {
      const value = rgb[row + i];
      const left = i >= 3 ? rgb[row + i - 3] : 0;
      const over = y > 0 ? rgb[above + i] : 0;
      const corner = y > 0 && i >= 3 ? rgb[above + i - 3] : 0;
      const a = (value - left) & 0xff;
      const b = (value - over) & 0xff;
      const c = (value - paeth(left, over, corner)) & 0xff;
      sub[i] = a;
      up[i] = b;
      paethRow[i] = c;
      subCost += a < 128 ? a : 256 - a;
      upCost += b < 128 ? b : 256 - b;
      paethCost += c < 128 ? c : 256 - c;
    }
    const best = subCost <= upCost && subCost <= paethCost ? 0 : upCost <= paethCost ? 1 : 2;
    const dst = y * (stride + 1);
    raw[dst] = codes[best];
    candidates[best].copy(raw, dst + 1);
  }
  const chunk = (type, body) => {
    const out = Buffer.allocUnsafe(body.length + 12);
    out.writeUInt32BE(body.length, 0);
    out.write(type, 4, 4, "latin1");
    body.copy(out, 8);
    out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)) >>> 0, 8 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8;
  header[9] = 2;
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6, strategy: constants.Z_RLE })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
};

parentPort.on("message", ({ id, bytes, maxWidth, maxHeight }) => {
  try {
    const png = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const image = decode(png);
    if (image === undefined) {
      parentPort.postMessage({ id, result: undefined });
      return;
    }
    const { width, height, channels, pixels } = image;
    const factor = Math.max(width / maxWidth, height / maxHeight);
    if (factor <= 1) {
      parentPort.postMessage({ id, result: undefined });
      return;
    }
    const outWidth = Math.max(1, Math.round(width / factor));
    const outHeight = Math.max(1, Math.round(height / factor));
    const out = new Uint8Array(outWidth * outHeight * 3);
    const starts = new Int32Array(outWidth);
    const ends = new Int32Array(outWidth);
    for (let x = 0; x < outWidth; x++) {
      starts[x] = Math.floor((x * width) / outWidth);
      ends[x] = Math.max(starts[x] + 1, Math.floor(((x + 1) * width) / outWidth));
    }
    const sums = new Uint32Array(outWidth * 3);
    for (let y = 0; y < outHeight; y++) {
      const top = Math.floor((y * height) / outHeight);
      const bottom = Math.max(top + 1, Math.floor(((y + 1) * height) / outHeight));
      sums.fill(0);
      for (let sy = top; sy < bottom; sy++) {
        const row = sy * width * channels;
        for (let x = 0, at = 0; x < outWidth; x++, at += 3) {
          const to = row + ends[x] * channels;
          for (let source = row + starts[x] * channels; source < to; source += channels) {
            sums[at] += pixels[source];
            sums[at + 1] += pixels[source + 1];
            sums[at + 2] += pixels[source + 2];
          }
        }
      }
      for (let x = 0, at = 0; x < outWidth; x++, at += 3) {
        const area = (ends[x] - starts[x]) * (bottom - top);
        const target = y * outWidth * 3 + at;
        out[target] = (sums[at] + (area >> 1)) / area;
        out[target + 1] = (sums[at + 1] + (area >> 1)) / area;
        out[target + 2] = (sums[at + 2] + (area >> 1)) / area;
      }
    }
    const encoded = encode(outWidth, outHeight, out);
    const view = new Uint8Array(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    parentPort.postMessage(
      { id, result: { bytes: view, width: outWidth, height: outHeight } },
      encoded.byteOffset === 0 && encoded.byteLength === encoded.buffer.byteLength ? [encoded.buffer] : [],
    );
  } catch (error) {
    parentPort.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
});
`;

interface PendingJob {
  readonly resolve: (value: Scaled | undefined) => void;
  readonly reject: (reason: unknown) => void;
}

const IDLE_MS = 15_000;
let worker: Worker | undefined;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
let nextJobId = 1;
const pending = new Map<number, PendingJob>();

const scheduleIdle = () => {
  if (idleTimer !== undefined) clearTimeout(idleTimer);
  if (pending.size > 0 || worker === undefined) return;
  worker.unref();
  idleTimer = setTimeout(() => {
    idleTimer = undefined;
    if (pending.size === 0 && worker !== undefined) {
      const current = worker;
      worker = undefined;
      void current.terminate();
    }
  }, IDLE_MS);
  idleTimer.unref();
};

const getWorker = (): Worker => {
  if (idleTimer !== undefined) {
    clearTimeout(idleTimer);
    idleTimer = undefined;
  }
  if (worker !== undefined) {
    worker.ref();
    return worker;
  }
  const created = new Worker(WORKER_SOURCE, { eval: true });
  created.on(
    "message",
    (message: {
      readonly id: number;
      readonly result?: { readonly bytes: Uint8Array; readonly width: number; readonly height: number };
      readonly error?: string;
    }) => {
      const job = pending.get(message.id);
      if (job === undefined) return;
      pending.delete(message.id);
      if (message.error !== undefined) {
        job.reject(new Error(message.error));
      } else if (message.result === undefined) {
        job.resolve(undefined);
      } else {
        const { bytes, width, height } = message.result;
        job.resolve({
          png: Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength),
          width,
          height,
        });
      }
      scheduleIdle();
    },
  );
  const failAll = (reason: unknown) => {
    if (worker === created) worker = undefined;
    for (const [id, job] of pending) {
      pending.delete(id);
      job.reject(reason);
    }
  };
  created.on("error", failAll);
  created.on("exit", (code) => {
    if (code !== 0) failAll(new Error(`PNG worker exited with code ${code}`));
    else if (worker === created) worker = undefined;
  });
  worker = created;
  return created;
};

/**
 * `png` shrunk to fit within `maxWidth` by `maxHeight`, keeping its proportions; undefined when it
 * already fits or isn't a PNG this reads.
 */
export const fitPng = async (
  png: Buffer,
  maxWidth: number,
  maxHeight: number,
): Promise<Scaled | undefined> => {
  const header = readHeader(png);
  if (header === undefined) return undefined;
  if (header.width <= maxWidth && header.height <= maxHeight) return undefined;
  const id = nextJobId++;
  const active = getWorker();
  // Copy into a clean ArrayBuffer slice so transferring never detaches the caller's Buffer.
  const copy = new Uint8Array(png.byteLength);
  copy.set(png);
  return new Promise<Scaled | undefined>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    active.postMessage({ id, bytes: copy, maxWidth, maxHeight }, [copy.buffer]);
  });
};
