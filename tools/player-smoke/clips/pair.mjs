#!/usr/bin/env node
// Two clips of one play side by side in one WebM file, for a review or the owner to watch them in sync: a base beside a
// head, or a phone's size beside a desktop's. Each clip `record.mjs` writes starts `LEAD_MS` before its play's first
// input, so both halves start at that input at the same moment, and each frame shows at its own clip's time, so both
// play at their real speed. Where one clip is shorter, it holds its last frame and its caption says so. Each half keeps
// its size, top-aligned under its caption, which also shows the pair's time. A queue job, from a built tree:
//
//   sx-job submit --owner O --commit SHA --in-result left=ID --in-result right=ID -- bash -c 'cd "$SX_TREE" && \
//     node tools/player-smoke/clips/pair.mjs "$SX_IN/left/A.webm" "$SX_IN/right/B.webm" "$SX_OUT/pair.webm" \
//     --left "base 9f3bab1" --right "head 1c2d3e4"'
//
// `--left` and `--right` are the captions, each clip's file name without `.webm` where left out. A scenario that records
// both clips in one run calls `pairClips(context, …)` with its own context instead.
import { spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { basename, dirname } from "node:path";
import { parseArgs } from "node:util";
import { findChromium } from "../../find-chromium.mjs";
import {
  reservePort,
  terminateBrowser,
  waitForBrowser,
  waitForBrowserClose,
  watchBrowser,
} from "../driver.mjs";
import { encodeSteps } from "./encoder.mjs";
import { pairCaption, pairPlan } from "./timeline.mjs";
import { readWebm, writeWebm } from "./webm.mjs";

const CAPTION_PX = 32;
const GAP_PX = 8;

/**
 * Writes `out`, the clips `left` and `right` (paths of `record.mjs`'s files) side by side under the captions `labels`,
 * encoded in the browser `context` names (`{ debugPort, origin }`, as a scenario's).
 */
export async function pairClips(context, [left, right], out, labels) {
  const clips = await Promise.all(
    [left, right].map(async (path) => readWebm(await readFile(path))),
  );
  const places = [0, clips[0].width + GAP_PX];
  const { steps, duration } = pairPlan(clips.map(({ duration: length }) => length));
  const next = [0, 0];
  function* drawn() {
    for (const { at, key, sides } of steps)
      yield {
        at,
        key,
        ops: sides.flatMap((side, index) => {
          const { frames, width, duration: length } = clips[index];
          const chunks = [];
          while (next[index] < frames.length && frames[next[index]].at <= side.at)
            chunks.push(frames[next[index]++]);
          return [
            {
              side: index,
              chunks: chunks.map((chunk) => ({
                ...chunk,
                data: Buffer.from(chunk.data).toString("base64"),
              })),
              x: places[index],
              y: CAPTION_PX,
            },
            {
              caption: pairCaption(labels[index], length, side.held),
              right: `${(at / 1000).toFixed(1)} s`,
              x: places[index],
              y: 0,
              width,
              height: CAPTION_PX,
            },
          ];
        }),
      };
  }
  const encoded = await encodeSteps(
    context,
    {
      width: places[1] + clips[1].width,
      height: CAPTION_PX + Math.max(clips[0].height, clips[1].height),
    },
    drawn(),
  );
  await mkdir(dirname(out), { recursive: true });
  await writeFile(out, writeWebm({ ...encoded, duration }));
}

/**
 * Removes the browser profile folder `profile`. Chromium's helper processes can still write in it just after the
 * browser's exit (#7375), so the removal tries again where it meets an entry made since it read a folder.
 */
export function removeProfile(profile) {
  return rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}

async function main() {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: { left: { type: "string" }, right: { type: "string" } },
  });
  if (positionals.length !== 3) {
    console.error(
      "usage: pair.mjs LEFT.webm RIGHT.webm OUT.webm [--left CAPTION] [--right CAPTION]",
    );
    process.exit(2);
  }
  const [left, right, out] = positionals;
  const chromium = await findChromium();
  if (chromium === null) throw new Error("No Chromium to encode the pair in");
  // The encoder's page, an empty one on 127.0.0.1, as the smoke's origin serves `/smoke/`.
  const server = createServer((request, response) => {
    response.setHeader("content-type", "text/html");
    response.end("<!doctype html><title>clips</title>");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const debugPort = await reservePort();
  const profile = `/tmp/teasescript-clips-chromium-${process.pid}`;
  const browser = spawn(
    chromium,
    [
      "--headless=new",
      "--no-sandbox",
      "--disable-gpu",
      "--disable-dev-shm-usage",
      `--remote-debugging-port=${debugPort}`,
      "--remote-allow-origins=*",
      `--user-data-dir=${profile}`,
      "about:blank",
    ],
    { stdio: ["ignore", "ignore", "pipe"] },
  );
  const watched = watchBrowser(browser);
  const closed = waitForBrowserClose(browser);
  try {
    await waitForBrowser(debugPort, browser, watched);
    await pairClips(
      { debugPort, origin: `http://127.0.0.1:${server.address().port}` },
      [left, right],
      out,
      [values.left ?? basename(left, ".webm"), values.right ?? basename(right, ".webm")],
    );
    console.log(`pair.mjs: wrote ${out}`);
  } finally {
    await terminateBrowser(browser, closed);
    server.close();
    await removeProfile(profile);
  }
}

if (import.meta.main) await main();
