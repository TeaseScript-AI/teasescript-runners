// A clip of a play in the browser smoke, as a WebM file in the queue job's results, for a review that watches what a
// page does. The browser smoke's header says how a scenario of one's own runs; it gets `clips` beside `driver`.
//
// What a clip shows: the page as this headless Chromium paints it in the viewport its emulation sets (size, touch),
// frame by frame as it paints them (Chromium's screencast), at the times it painted them, so a still page holds its
// frame, in CSS pixels whatever the scale (a phone's 360 × 667 at a scale of 2 is 360 wide), and nothing of the browser
// around the page, no pointer or finger. What it cannot show: the phone. It is
// emulated Chromium on a queue worker, with the worker's fonts, its CPU's speed under load and no phone's touch screen,
// GPU, refresh rate or on-screen keyboard; a recording on the Pixel comes from the phone bench.
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { delay, withTimeout } from "../driver.mjs";
import { encodeSteps } from "./encoder.mjs";
import { clipFrames, LEAD_MS } from "./timeline.mjs";
import { writeWebm } from "./webm.mjs";

// After the play, so that what its last input started shows.
const TAIL_MS = 1_000;

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * Records `play`, an async function taking the page's inputs through `context.cdp`, as `$SX_OUT/<name>.webm`; resolves
 * with `{ file, frames, seconds }`. The clip starts `LEAD_MS` before the play's first `Input.*` call on `cdp` (else
 * before the play) and ends a second after it; its frames stay in memory till then, so a play lasts seconds. `context`
 * is a scenario's `{ cdp, debugPort, origin }`.
 */
export async function recordClip(context, name, play) {
  const { cdp } = context;
  if (!NAME.test(name))
    throw new Error(`A clip's name is a file name of letters, digits, ".", "_" and "-": ${name}`);
  const folder = process.env.SX_OUT;
  if (!folder)
    throw new Error(
      "recordClip writes into $SX_OUT, a queue job's results folder, which is not set",
    );
  await cdp.call("Page.bringToFront");
  const captured = [];
  let painted;
  const first = new Promise((resolve) => {
    painted = resolve;
  });
  const stop = cdp.on("Page.screencastFrame", ({ data, metadata, sessionId }) => {
    // The frame's own time, in seconds on the system clock, which `Date.now()` below also reads.
    const at = typeof metadata?.timestamp === "number" ? metadata.timestamp * 1000 : Date.now();
    captured.push({ at, data });
    painted();
    cdp.call("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  const call = cdp.call;
  let firstInput;
  let begun;
  let end;
  try {
    await cdp.call("Page.startScreencast", { format: "jpeg", quality: 90 });
    await withTimeout(first, 5_000, "The page painted no frame within 5 s of the clip's start");
    await delay(LEAD_MS);
    cdp.call = (method, params) => {
      if (firstInput === undefined && method.startsWith("Input.")) firstInput = Date.now();
      return call(method, params);
    };
    begun = Date.now();
    await play();
    await delay(TAIL_MS);
    end = Date.now();
  } finally {
    cdp.call = call;
    await cdp.call("Page.stopScreencast");
    stop();
  }
  const { frames, duration } = clipFrames(captured, (firstInput ?? begun) - LEAD_MS, end);
  const sizes = frames.map(({ data }) => jpegSize(Buffer.from(data, "base64")));
  const encoded = await encodeSteps(
    context,
    {
      width: Math.max(...sizes.map(({ width }) => width)),
      height: Math.max(...sizes.map(({ height }) => height)),
    },
    frames.map(({ at, key, data }) => ({ at, key, ops: [{ jpeg: data, x: 0, y: 0 }] })),
  );
  await cdp.call("Page.bringToFront");
  await mkdir(folder, { recursive: true });
  const file = join(folder, `${name}.webm`);
  await writeFile(file, writeWebm({ ...encoded, duration }));
  return { file, frames: encoded.frames.length, seconds: duration / 1000 };
}

// A JPEG's size in pixels, from its first start-of-frame segment.
function jpegSize(bytes) {
  for (let offset = 2; offset + 9 <= bytes.length;) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1];
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    offset += 2 + bytes.readUInt16BE(offset + 2);
  }
  throw new Error("A screencast frame that is no JPEG");
}
