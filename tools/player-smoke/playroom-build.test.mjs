import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, test } from "node:test";

import { stalePlayroomBuild } from "./playroom-build.mjs";

const root = mkdtempSync(join(tmpdir(), "playroom-build-"));
after(() => rmSync(root, { recursive: true, force: true }));

/** Writes `text` to `file` under the root with the modification time `seconds`. */
const put = (file, seconds, text = "x") => {
  const path = join(root, file);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  utimesSync(path, seconds, seconds);
};

test("the smoke refuses a missing or incomplete Playroom build and one older than its TypeScript output", () => {
  put("dist/src/plan/model.js", 100);
  const missing = stalePlayroomBuild(root);
  put(
    "dist/player-app/index.html",
    200,
    '<script type="module" src="/player/assets/index.js"></script>',
  );
  const incomplete = stalePlayroomBuild(root);
  put("dist/player-app/assets/index.js", 200);
  const current = stalePlayroomBuild(root);
  // A TypeScript build after the Playroom's (`build:typescript` alone), and a test, which the bundle does not read.
  put("dist/src/plan/model.js", 300);
  put("tests/plan.test.ts", 400);
  const stale = stalePlayroomBuild(root);
  assert.deepEqual(
    [missing, incomplete, current, stale],
    [
      "The Playroom build dist/player-app is missing (it has no index.html): run `pnpm run build:tree`.",
      "The Playroom build dist/player-app is incomplete (its index.html loads assets/index.js, which it lacks): run `pnpm run build:tree`.",
      null,
      "The Playroom build dist/player-app is older than dist/src/plan/model.js: run `pnpm run build:tree`.",
    ],
  );
});
