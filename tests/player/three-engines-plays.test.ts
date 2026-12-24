import assert from "node:assert/strict";
import type { RequestListener } from "node:http";
import test from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

// What `tools/player-smoke/three-engines-run.mjs` plays with, here since it needs the build. No browser runs in CI.

const tool = (path: string) => pathToFileURL(resolve(process.cwd(), path)).href;

// EVIDENCE: tools/player-smoke/three-engines-run.mjs exports `within` and `playAddresses` with these shapes.
const { playAddresses, within } = (await import(
  tool("tools/player-smoke/three-engines-run.mjs")
)) as {
  playAddresses: (playground: RequestListener) => {
    serve: (first: (...of: Parameters<RequestListener>) => Promise<boolean>) => void;
    broken: Promise<never>;
    plain: () => Promise<string>;
    hosted: () => Promise<string>;
    close: () => void;
  };
  within: <T>(work: Promise<T>, ms: number, what: string) => Promise<T>;
};

test("a scenario sees each request first, in a room too, and the rest goes to the Playroom", async () => {
  const addresses = playAddresses((request, response) => {
    response.end(`playroom ${request.url}`);
  });
  const read = async (url: string) => {
    const response = await fetch(url);
    return `${response.status} ${await response.text()}`;
  };
  try {
    const plain = await addresses.plain();
    const seen: (string | undefined)[] = [];
    addresses.serve(async (request, response) => {
      seen.push(request.url);
      await new Promise(setImmediate);
      if (request.url === "/fault") throw new Error("a mistake in serve");
      if (request.url?.endsWith(".wav") !== true) return false;
      response.writeHead(503).end("broken line");
      return true;
    });
    assert.equal(await read(`${plain}/a.wav`), "503 broken line");
    assert.equal(await read(`${plain}/b`), "200 playroom /b");
    const launch: unknown = await (await fetch(`${await addresses.hosted()}/launch.json`)).json();
    assert.ok(launch !== null && typeof launch === "object" && "frameOrigin" in launch);
    assert.ok(seen.includes("/launch.json"));
    assert.equal(await read(`${String(launch.frameOrigin)}/a.wav`), "503 broken line");
    await assert.rejects(read(`${plain}/fault`));
    await assert.rejects(addresses.broken, /^Error: a mistake in serve$/u);
  } finally {
    addresses.close();
  }
});

test("a scenario without an answer ends at its limit", async () => {
  assert.equal(await within(Promise.resolve(3), 1000, "it"), 3);
  await assert.rejects(
    within(new Promise(() => {}), 20, "it"),
    /^Error: it: no answer in 0\.02 s$/u,
  );
});
