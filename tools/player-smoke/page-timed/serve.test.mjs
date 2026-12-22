import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FIXTURES, PACKAGE, playedPackage } from "./serve.mjs";

test("a pass plays its own fixture, or the package in --package's folder served from that folder's parent", (t) => {
  assert.deepEqual(playedPackage(undefined), {
    root: FIXTURES,
    name: PACKAGE,
    address: "/player/?package=page-timed",
  });
  const scratch = mkdtempSync(join(tmpdir(), "pass-package-"));
  t.after(() => rmSync(scratch, { recursive: true, force: true }));
  const name = "page-timed#100 + &x=%20";
  const dir = join(scratch, name);
  mkdirSync(dir);
  assert.throws(() => playedPackage(dir), /no main\.tease/u);
  writeFileSync(join(dir, "main.tease"), "exit\n");
  const { root, address } = playedPackage(dir);
  assert.equal(root, scratch);
  // The Playroom reads the id as `main.ts` does.
  assert.equal(new URL(address, "http://pass").searchParams.get("package"), name);
});
