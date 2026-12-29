// The PNG files Playwright's Chromium screenshots are, read as pixels and written back: 8-bit RGB or RGBA, not
// interlaced (https://www.w3.org/TR/png-3/); any other form is refused by name. With the hash of a picture's pixels and
// the picture of two pictures' differences.
import { createHash } from "node:crypto";
import { crc32, deflateSync, inflateSync } from "node:zlib";

const SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

/** `{ width, height, rgba }` of the PNG file `bytes`, `rgba` four bytes a pixel, rows top to bottom. */
export function readPng(bytes) {
  if (!bytes.subarray(0, 8).equals(SIGNATURE)) throw new Error("not a PNG file");
  let header;
  const data = [];
  for (let at = 8; at + 12 <= bytes.length;) {
    const length = bytes.readUInt32BE(at);
    const type = bytes.toString("latin1", at + 4, at + 8);
    const body = bytes.subarray(at + 8, at + 8 + length);
    if (type === "IHDR")
      header = {
        width: body.readUInt32BE(0),
        height: body.readUInt32BE(4),
        depth: body[8],
        colour: body[9],
        interlace: body[12],
      };
    else if (type === "IDAT") data.push(body);
    else if (type === "IEND") break;
    at += 12 + length;
  }
  if (header === undefined) throw new Error("a PNG file without its header");
  const { width, height, depth, colour, interlace } = header;
  if (depth !== 8 || (colour !== 2 && colour !== 6) || interlace !== 0)
    throw new Error(
      `a PNG file of bit depth ${depth}, colour type ${colour}, interlace ${interlace}: only 8-bit RGB or RGBA, not interlaced, is read`,
    );
  const channels = colour === 6 ? 4 : 3;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(data));
  if (raw.length !== height * (stride + 1))
    throw new Error("a PNG file whose pixel data is cut short");
  const rgba = Buffer.alloc(width * height * 4, 255);
  let above = Buffer.alloc(stride);
  for (let y = 0; y < height; y++) {
    const start = y * (stride + 1);
    const line = Buffer.from(raw.subarray(start + 1, start + 1 + stride));
    unfilter(raw[start], line, above, channels);
    for (let x = 0; x < width; x++)
      line.copy(rgba, (y * width + x) * 4, x * channels, x * channels + channels);
    above = line;
  }
  return { width, height, rgba };
}

/** Undoes filter `type` on `line` in place, `above` the line before it unfiltered, as the PNG specification defines. */
function unfilter(type, line, above, step) {
  for (let i = 0; i < line.length; i++) {
    const left = i >= step ? line[i - step] : 0;
    const up = above[i];
    const corner = i >= step ? above[i - step] : 0;
    let add;
    if (type === 0) add = 0;
    else if (type === 1) add = left;
    else if (type === 2) add = up;
    else if (type === 3) add = (left + up) >> 1;
    else if (type === 4) {
      const p = left + up - corner;
      const [a, b, c] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - corner)];
      add = a <= b && a <= c ? left : b <= c ? up : corner;
    } else throw new Error(`a PNG file with filter type ${type}`);
    line[i] = (line[i] + add) & 255;
  }
}

/** The PNG file of `{ width, height, rgba }`. */
export function writePng({ width, height, rgba }) {
  const raw = Buffer.alloc(height * (width * 4 + 1));
  for (let y = 0; y < height; y++)
    rgba.copy(raw, y * (width * 4 + 1) + 1, y * width * 4, (y + 1) * width * 4);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const chunk = (type, body) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(body.length);
    const typed = Buffer.concat([Buffer.from(type, "latin1"), body]);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(typed));
    return Buffer.concat([length, typed, sum]);
  };
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/** The SHA-256 of a picture's size and pixels: equal for two pictures exactly when they show the same pixels. */
export const pixelHash = ({ width, height, rgba }) =>
  createHash("sha256").update(`${width}x${height}\n`).update(rgba).digest("hex");

// The rendering noise two pictures of one state differ by on the desktop worker: over 2 × 2 runs of all 110 pictures of
// main and one of another commit (#7503), at most 30 pixels, each by at most 7 in a channel, all at edges.
export const NOISE = { pixels: 64, delta: 8 };
/**
 * The difference in a channel up to which a pixel counts as the same, on however many pixels: nobody sees it, so it is no
 * change of the design (the owner, 2026-12-24, on twelve pictures whose buttons' gradient had moved by 1 to 4; #8740).
 */
const UNSEEN = 4;

/** Whether `a` and `b` show the same screen: the same size, and what differs by more than UNSEEN within NOISE. */
export function alike(a, b) {
  if (a.width !== b.width || a.height !== b.height) return false;
  let count = 0;
  for (let i = 0; i < a.rgba.length; i += 4) {
    const delta = largestDelta(a.rgba, i, b.rgba, i);
    if (delta > UNSEEN && (delta > NOISE.delta || ++count > NOISE.pixels)) return false;
  }
  return true;
}

/** The largest difference of one channel between the pixels at `i` in `a` and at `j` in `b`. */
function largestDelta(a, i, b, j) {
  let largest = 0;
  for (let c = 0; c < 4; c++) largest = Math.max(largest, Math.abs(a[i + c] - b[j + c]));
  return largest;
}

/**
 * The picture of `before` and `after`'s differences, at the larger of their sizes: `after` (where it has no pixel,
 * `before`), each pixel that differs (or lies outside one of them) half magenta, the rest faded to a quarter of its
 * contrast; with the count of differing pixels, the box around them (`null` where none differs) and the largest
 * difference of a channel (255 for a pixel outside one of them).
 */
export function differences(before, after) {
  const width = Math.max(before.width, after.width);
  const height = Math.max(before.height, after.height);
  const rgba = Buffer.alloc(width * height * 4);
  let count = 0;
  let box = null;
  let largest = 0;
  const at = (picture, x, y) =>
    x < picture.width && y < picture.height ? (y * picture.width + x) * 4 : -1;
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const [b, a] = [at(before, x, y), at(after, x, y)];
      const out = (y * width + x) * 4;
      const same = b >= 0 && a >= 0 && before.rgba.compare(after.rgba, a, a + 4, b, b + 4) === 0;
      const [shown, from] = a >= 0 ? [after.rgba, a] : [before.rgba, b];
      rgba[out + 3] = 255;
      if (same) {
        for (let c = 0; c < 3; c++) rgba[out + c] = 191 + (shown[from + c] >> 2);
        continue;
      }
      for (const [c, tint] of [255, 0, 255].entries())
        rgba[out + c] = (shown[from + c] + tint) >> 1;
      count += 1;
      largest = Math.max(
        largest,
        b >= 0 && a >= 0 ? largestDelta(before.rgba, b, after.rgba, a) : 255,
      );
      box =
        box === null
          ? { left: x, top: y, right: x, bottom: y }
          : {
              left: Math.min(box.left, x),
              top: Math.min(box.top, y),
              right: Math.max(box.right, x),
              bottom: Math.max(box.bottom, y),
            };
    }
  return { picture: { width, height, rgba }, count, box, largest };
}
