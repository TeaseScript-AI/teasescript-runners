// The clips' encoder: a tab of the browser that draws each frame on a canvas and encodes it as VP8 with WebCodecs at the
// time it is given, so a clip's speed is its frames' times, not how fast the worker encodes. WebCodecs needs a secure
// context: the tab is `<origin>/smoke/`, an empty page on 127.0.0.1.
import { evaluate, openTab } from "../driver.mjs";

/**
 * Encodes `steps`, an iterable of `{ at, key, ops }` (`at` in whole rising ms), each on a black canvas of `width` ×
 * `height`, rounded up to even for VP8, with its `ops` drawn in turn as `installEncoder` reads them, in a new tab of the
 * browser on `debugPort`; resolves with `{ width, height, frames }` for `writeWebm`.
 */
export async function encodeSteps({ debugPort, origin }, { width, height }, steps) {
  const size = { width: width + (width % 2), height: height + (height % 2) };
  const tab = await openTab(debugPort, `${origin}/smoke/`);
  try {
    await evaluate(tab.cdp, `(${installEncoder})(${size.width}, ${size.height});`);
    for (const { at, key, ops } of steps)
      await evaluate(tab.cdp, `await __clips.frame(${JSON.stringify(ops)}, ${at}, ${key});`);
    await evaluate(tab.cdp, "await __clips.finish();");
    const frames = [];
    for (;;) {
      const taken = await evaluate(tab.cdp, "return __clips.take(64);");
      if (taken.length === 0) break;
      for (const { at, key, data } of taken)
        frames.push({ at, key, data: Buffer.from(data, "base64") });
    }
    return { ...size, frames };
  } finally {
    await tab.close();
  }
}

// Sent to the page as source: it uses nothing from this module.
function installEncoder(width, height) {
  const canvas = new globalThis.OffscreenCanvas(width, height);
  const context = canvas.getContext("2d");
  const chunks = [];
  let failure = null;
  const check = () => {
    if (failure !== null) throw failure;
  };
  const encoder = new globalThis.VideoEncoder({
    output: (chunk) => {
      const data = new Uint8Array(chunk.byteLength);
      chunk.copyTo(data);
      chunks.push({ at: Math.round(chunk.timestamp / 1000), key: chunk.type === "key", data });
    },
    error: (error) => {
      failure = error;
    },
  });
  encoder.configure({
    codec: "vp8",
    width,
    height,
    bitrate: 6_000_000,
    framerate: 30,
    latencyMode: "quality",
  });
  const decoders = new Map();
  const decoderOf = (side) => {
    if (!decoders.has(side)) {
      const entry = { shown: null, waiting: () => {} };
      entry.decoder = new globalThis.VideoDecoder({
        output: (frame) => {
          entry.shown?.close();
          entry.shown = frame;
          entry.waiting();
        },
        error: (error) => {
          failure = error;
          entry.waiting();
        },
      });
      entry.decoder.configure({ codec: "vp8" });
      decoders.set(side, entry);
    }
    return decoders.get(side);
  };
  const bytes = (base64) => Uint8Array.fromBase64(base64);
  globalThis.__clips = {
    async frame(ops, at, key) {
      check();
      context.fillStyle = "#000";
      context.fillRect(0, 0, width, height);
      for (const op of ops) {
        if ("jpeg" in op) {
          // `{ jpeg, x, y }`: a JPEG in base64.
          const blob = new Blob([bytes(op.jpeg)], { type: "image/jpeg" });
          const bitmap = await globalThis.createImageBitmap(blob);
          context.drawImage(bitmap, op.x, op.y);
          bitmap.close();
        } else if ("side" in op) {
          // `{ side, chunks, x, y }`: the VP8 chunks (`{ at, key, data }`) decoded into that side's decoder, then its
          // last frame.
          const entry = decoderOf(op.side);
          for (const chunk of op.chunks) {
            const shown = new Promise((resolve) => {
              entry.waiting = resolve;
            });
            const type = chunk.key ? "key" : "delta";
            entry.decoder.decode(
              new globalThis.EncodedVideoChunk({
                type,
                timestamp: chunk.at * 1000,
                data: bytes(chunk.data),
              }),
            );
            await shown;
            check();
          }
          if (entry.shown !== null) context.drawImage(entry.shown, op.x, op.y);
        } else {
          // `{ caption, right, x, y, width, height }`: a strip with `caption` at its left and `right` at its right.
          context.fillStyle = "#222";
          context.fillRect(op.x, op.y, op.width, op.height);
          context.fillStyle = "#fff";
          context.font = `${Math.round(op.height * 0.5)}px sans-serif`;
          context.textBaseline = "middle";
          const middle = op.y + op.height / 2;
          const right = context.measureText(op.right).width;
          context.textAlign = "right";
          context.fillText(op.right, op.x + op.width - 8, middle);
          context.textAlign = "left";
          context.fillText(op.caption, op.x + 8, middle, Math.max(op.width - right - 24, 1));
        }
      }
      const frame = new globalThis.VideoFrame(canvas, { timestamp: at * 1000 });
      encoder.encode(frame, { keyFrame: key });
      frame.close();
      while (encoder.encodeQueueSize > 4)
        await new Promise((resolve) =>
          encoder.addEventListener("dequeue", resolve, { once: true }),
        );
      check();
    },
    async finish() {
      await encoder.flush();
      check();
      encoder.close();
      for (const entry of decoders.values()) {
        entry.shown?.close();
        entry.decoder.close();
      }
    },
    take(count) {
      return chunks
        .splice(0, count)
        .map(({ at, key, data }) => ({ at, key, data: data.toBase64() }));
    },
  };
}
