import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { test } from "node:test";
import { removeReverse } from "./engines.mjs";

/** Stands in for adb, which notes each command in `calls()`, and for Chrome's DevTools, which `answer(path)` gives. */
function standIn(t, answer) {
  const dir = mkdtempSync(join(tmpdir(), "gate-reverse-"));
  const log = join(dir, "log");
  writeFileSync(log, "");
  writeFileSync(join(dir, "adb"), `#!/bin/sh\necho "$@" >> "${log}"\n`, { mode: 0o755 });
  const { PATH } = process.env;
  process.env.PATH = `${dir}${delimiter}${PATH}`;
  t.after(() => {
    process.env.PATH = PATH;
    rmSync(dir, { recursive: true });
  });
  t.mock.method(globalThis, "fetch", async (url) => new Response(answer(new URL(url).pathname)));
  return () => readFileSync(log, "utf8");
}

test("a reverse goes only once Chrome lists no tab on its port, one the run did not open included", async (t) => {
  let tabs = [
    { id: "other", type: "page", url: "http://localhost:1111/" },
    { id: "stale", type: "page", url: "http://localhost:2222/player/" },
  ];
  // A closing tab is still listed once.
  let listed = tabs;
  const calls = standIn(t, (path) => {
    assert.equal(calls(), "", "the reverse went before its tab");
    if (path === "/json/list") {
      listed = tabs;
      tabs = tabs.filter(({ closing }) => !closing);
      return JSON.stringify(listed);
    }
    tabs = tabs.map((tab) => (path === `/json/close/${tab.id}` ? { ...tab, closing: true } : tab));
    return "Target is closing";
  });
  await removeReverse("stand-in", 2222);
  assert.deepEqual(
    listed.map(({ id }) => id),
    ["other"],
    "the last list before the reverse went",
  );
  assert.equal(calls(), "-s stand-in reverse --remove tcp:2222\n");
});

test("a reverse stays where Chrome gives no list", async (t) => {
  const calls = standIn(t, () => {
    throw new Error("no DevTools");
  });
  await assert.rejects(removeReverse("stand-in", 2222), /no DevTools/u);
  assert.equal(calls(), "");
});
