// The clips' container: a WebM file of one VP8 video track, written whole from frames whose times are known, and read
// back. It reads only the files `writeWebm` writes (each element's size known, the elements in its order), not WebM in
// general. Matroska's element IDs: https://www.matroska.org/technical/elements.html.

const ID = {
  ebml: 0x1a45dfa3,
  ebmlVersion: 0x4286,
  ebmlReadVersion: 0x42f7,
  ebmlMaxIdLength: 0x42f2,
  ebmlMaxSizeLength: 0x42f3,
  docType: 0x4282,
  docTypeVersion: 0x4287,
  docTypeReadVersion: 0x4285,
  segment: 0x18538067,
  info: 0x1549a966,
  timecodeScale: 0x2ad7b1,
  duration: 0x4489,
  muxingApp: 0x4d80,
  writingApp: 0x5741,
  tracks: 0x1654ae6b,
  trackEntry: 0xae,
  trackNumber: 0xd7,
  trackUid: 0x73c5,
  trackType: 0x83,
  flagLacing: 0x9c,
  codecId: 0x86,
  video: 0xe0,
  pixelWidth: 0xb0,
  pixelHeight: 0xba,
  cues: 0x1c53bb6b,
  cuePoint: 0xbb,
  cueTime: 0xb3,
  cueTrackPositions: 0xb7,
  cueTrack: 0xf7,
  cueClusterPosition: 0xf1,
  cluster: 0x1f43b675,
  timecode: 0xe7,
  simpleBlock: 0xa3,
};

// A SimpleBlock's time is a signed 16-bit offset from its cluster's, in the track's milliseconds.
const BLOCK_OFFSET_LIMIT = 32_767;

/**
 * A WebM file of `frames`, each `{ at, key, data }`: `at` its whole milliseconds from the clip's start, rising; `key`
 * whether it is a key frame; `data` the VP8 frame as a `Uint8Array`. The clip lasts `duration` ms, its last frame shown
 * until then. Each key frame opens a cluster that the cues index, so a player seeks to it.
 */
export function writeWebm({ width, height, duration, frames }) {
  if (frames.length === 0 || !frames[0].key) throw new Error("A clip begins with a key frame");
  for (const [index, frame] of frames.entries()) {
    if (
      !Number.isInteger(frame.at) ||
      frame.at < 0 ||
      (index > 0 && frame.at <= frames[index - 1].at)
    )
      throw new Error(
        `Frame ${index} is at ${frame.at} ms: the frames' times are whole, rising milliseconds`,
      );
  }
  if (!(duration > frames.at(-1).at))
    throw new Error(`A clip of ${duration} ms ends before its last frame`);
  const clusters = [];
  for (const frame of frames) {
    const open = clusters.at(-1);
    if (frame.key || frame.at - open.at > BLOCK_OFFSET_LIMIT)
      clusters.push({ at: frame.at, key: frame.key, frames: [] });
    clusters.at(-1).frames.push(frame);
  }
  const clusterBytes = clusters.map(({ at, frames: inCluster }) =>
    element(ID.cluster, [
      uint(ID.timecode, at),
      ...inCluster.map((frame) => simpleBlock(frame, at)),
    ]),
  );
  const head = [
    element(ID.info, [
      uint(ID.timecodeScale, 1_000_000),
      element(ID.duration, float64(duration)),
      text(ID.muxingApp, "teasescript player-smoke clips"),
      text(ID.writingApp, "teasescript player-smoke clips"),
    ]),
    element(ID.tracks, [
      element(ID.trackEntry, [
        uint(ID.trackNumber, 1),
        uint(ID.trackUid, 1),
        uint(ID.trackType, 1),
        uint(ID.flagLacing, 0),
        text(ID.codecId, "V_VP8"),
        element(ID.video, [uint(ID.pixelWidth, width), uint(ID.pixelHeight, height)]),
      ]),
    ]),
  ];
  // The cues come before the clusters, so their positions are fixed at eight bytes: their size then does not depend on
  // the positions they hold.
  const cues = (positions) =>
    element(
      ID.cues,
      clusters.flatMap((cluster, index) =>
        cluster.key
          ? [
              element(ID.cuePoint, [
                uint(ID.cueTime, cluster.at),
                element(ID.cueTrackPositions, [
                  uint(ID.cueTrack, 1),
                  element(ID.cueClusterPosition, fixedUint(positions[index])),
                ]),
              ]),
            ]
          : [],
      ),
    );
  const before =
    head.reduce((sum, part) => sum + part.length, 0) + cues(clusters.map(() => 0)).length;
  const positions = [];
  let position = before;
  for (const bytes of clusterBytes) {
    positions.push(position);
    position += bytes.length;
  }
  return Buffer.concat([
    element(ID.ebml, [
      uint(ID.ebmlVersion, 1),
      uint(ID.ebmlReadVersion, 1),
      uint(ID.ebmlMaxIdLength, 4),
      uint(ID.ebmlMaxSizeLength, 8),
      text(ID.docType, "webm"),
      uint(ID.docTypeVersion, 2),
      uint(ID.docTypeReadVersion, 2),
    ]),
    element(ID.segment, [...head, cues(positions), ...clusterBytes]),
  ]);
}

/** What `writeWebm` was given, read back from its file: `{ width, height, duration, frames }`. */
export function readWebm(file) {
  const bytes = Buffer.from(file.buffer, file.byteOffset, file.byteLength);
  const top = children(bytes, 0, bytes.length);
  const docType = find(find(top, ID.ebml, "EBML header").children, ID.docType, "DocType");
  if (bytes.toString("latin1", docType.start, docType.end) !== "webm")
    throw new Error("Not a WebM file");
  const segment = find(top, ID.segment, "Segment").children;
  const info = find(segment, ID.info, "Info").children;
  const scale = readUint(bytes, find(info, ID.timecodeScale, "TimecodeScale"));
  if (scale !== 1_000_000)
    throw new Error(`A TimecodeScale of ${scale}, not the clips' milliseconds`);
  const track = find(
    find(segment, ID.tracks, "Tracks").children,
    ID.trackEntry,
    "TrackEntry",
  ).children;
  const codec = find(track, ID.codecId, "CodecID");
  if (bytes.toString("latin1", codec.start, codec.end) !== "V_VP8")
    throw new Error("Not a VP8 track");
  const video = find(track, ID.video, "Video").children;
  const frames = [];
  for (const cluster of segment.filter(({ id }) => id === ID.cluster)) {
    const parts = children(bytes, cluster.start, cluster.end);
    const at = readUint(bytes, find(parts, ID.timecode, "Timecode"));
    for (const block of parts.filter(({ id }) => id === ID.simpleBlock)) {
      if (bytes[block.start] !== 0x81)
        throw new Error("A block of a track other than the clip's one");
      frames.push({
        at: at + bytes.readInt16BE(block.start + 1),
        key: (bytes[block.start + 3] & 0x80) !== 0,
        data: new Uint8Array(bytes.subarray(block.start + 4, block.end)),
      });
    }
  }
  const duration = find(info, ID.duration, "Duration");
  return {
    width: readUint(bytes, find(video, ID.pixelWidth, "PixelWidth")),
    height: readUint(bytes, find(video, ID.pixelHeight, "PixelHeight")),
    duration: bytes.readDoubleBE(duration.start),
    frames,
  };
}

function simpleBlock(frame, clusterAt) {
  const header = Buffer.alloc(4);
  header[0] = 0x81; // track 1, as a one-byte variable-size integer
  header.writeInt16BE(frame.at - clusterAt, 1);
  header[3] = frame.key ? 0x80 : 0;
  return element(ID.simpleBlock, [header, frame.data]);
}

function element(id, payload) {
  const body = Array.isArray(payload) ? Buffer.concat(payload) : Buffer.from(payload);
  return Buffer.concat([idBytes(id), sizeBytes(body.length), body]);
}

const uint = (id, number) => element(id, uintBytes(number));
const text = (id, value) => element(id, Buffer.from(value, "latin1"));

function idBytes(id) {
  const bytes = [];
  for (let rest = id; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from(bytes);
}

// The shortest variable-size integer for `size`; the all-ones value of each length means "unknown" and is skipped.
function sizeBytes(size) {
  for (let length = 1; length <= 8; length++) {
    if (size < 2 ** (7 * length) - 1) {
      const bytes = Buffer.alloc(length);
      let rest = size;
      for (let index = length - 1; index >= 0; index--) {
        bytes[index] = rest % 256;
        rest = Math.floor(rest / 256);
      }
      bytes[0] |= 0x80 >> (length - 1);
      return bytes;
    }
  }
  throw new Error(`An element of ${size} bytes`);
}

function uintBytes(number) {
  const bytes = [];
  for (let rest = number; rest > 0; rest = Math.floor(rest / 256)) bytes.unshift(rest % 256);
  return Buffer.from(bytes.length === 0 ? [0] : bytes);
}

function fixedUint(number) {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(number));
  return bytes;
}

function float64(number) {
  const bytes = Buffer.alloc(8);
  bytes.writeDoubleBE(number);
  return bytes;
}

// The elements between `start` and `end`, each `{ id, start, end }` of its payload, with `children` read on demand.
function children(bytes, start, end) {
  const found = [];
  for (let offset = start; offset < end;) {
    const id = readVint(bytes, offset, true);
    const size = readVint(bytes, offset + id.length, false);
    const payload = offset + id.length + size.length;
    if (payload + size.value > end)
      throw new Error(`An element at byte ${offset} runs past its parent`);
    const entry = { id: id.value, start: payload, end: payload + size.value };
    Object.defineProperty(entry, "children", {
      get: () => children(bytes, entry.start, entry.end),
    });
    found.push(entry);
    offset = entry.end;
  }
  return found;
}

function readVint(bytes, offset, keepMarker) {
  if (offset >= bytes.length) throw new Error(`The file ends inside an element at byte ${offset}`);
  const first = bytes[offset];
  let length = 1;
  while (length <= 8 && (first & (0x80 >> (length - 1))) === 0) length++;
  if (length > 8 || offset + length > bytes.length) throw new Error(`No element at byte ${offset}`);
  let value = keepMarker ? first : first & ((0x80 >> (length - 1)) - 1);
  for (let index = 1; index < length; index++) value = value * 256 + bytes[offset + index];
  return { value, length };
}

function find(elements, id, name) {
  const found = elements.find((entry) => entry.id === id);
  if (found === undefined) throw new Error(`No ${name} element`);
  return found;
}

function readUint(bytes, { start, end }) {
  let value = 0;
  for (let index = start; index < end; index++) value = value * 256 + bytes[index];
  return value;
}
