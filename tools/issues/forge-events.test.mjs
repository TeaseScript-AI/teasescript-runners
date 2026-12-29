import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

import { fakeForge, FORGE_ENV } from "./fake-forge.mjs";
import { pullEvents } from "./forge-events.mjs";
import { run } from "./pull-request.mjs";

/** A folder of the forge's events that is listened to, removed after `t`: its environment, and `tell(file)`. */
function events(t) {
  const home = mkdtempSync(join(tmpdir(), "forge-events-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const folder = join(home, "forge-events");
  mkdirSync(folder);
  const tell = (file) => writeFileSync(join(folder, file), "");
  tell("listening");
  return { env: { ...FORGE_ENV, XDG_RUNTIME_DIR: home }, folder, tell };
}

/** landed on pull request 1 of `forge`; its clock stands still, and a sleep of its own is a failure. */
async function landed(forge, env, sleep = () => assert.fail("it slept on the clock")) {
  let text = "";
  const out = { write: (part) => (text += part) };
  const status = await run({
    argv: ["landed", "#1"],
    env,
    fetch: forge.fetch,
    stdout: out,
    stderr: out,
    readText: () => "",
    sleep,
    now: () => 0,
  });
  return [status, text];
}

test("landed sleeps until the forge tells of its pull request, and of no other", async (t) => {
  const { env, tell } = events(t);
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  let reads = 0;
  const counted = { fetch: (...args) => ((reads += 1), forge.fetch(...args)) };
  setTimeout(() => tell("pull-11"), 100);
  setTimeout(() => {
    const merge = { state: "closed", merged: true, merge_commit_sha: "c".repeat(40) };
    Object.assign(forge.state.pulls[0], merge);
    tell("pull-1");
  }, 500);
  assert.deepEqual(await landed(counted, env), [0, `#1 merged as ${"c".repeat(40)}\n`]);
  assert.equal(reads, 2);
});

test("landed reads on a clock again once nothing tells any more, and a closed answer soon", async (t) => {
  const { env, folder } = events(t);
  const forge = fakeForge({ pulls: [{ number: 1, title: "Say a" }] });
  const sleeps = [];
  setTimeout(() => rmSync(join(folder, "listening")), 200);
  const ended = await landed(forge, env, async (ms) => {
    sleeps.push(ms);
    forge.state.pulls[0].state = "closed";
  });
  assert.deepEqual(
    [ended, sleeps],
    [
      [1, "#1 closed without landing\n"],
      [30_000, 30_000],
    ],
  );
});

test("what was told before the wait began is not lost, and nothing listens without the forge's tool", async (t) => {
  const { env, folder, tell } = events(t);
  const listener = pullEvents(env, 7);
  t.after(() => listener.close());
  tell("pull-7");
  await new Promise((done) => setTimeout(done, 200));
  await listener.told(60_000);
  await listener.told(1);
  assert.equal(listener.listens(), true);
  rmSync(join(folder, "listening"));
  assert.equal(pullEvents(env, 7), undefined);
  assert.equal(pullEvents(FORGE_ENV, 7), undefined);
});
