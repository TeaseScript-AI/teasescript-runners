import assert from "node:assert/strict";
import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  COMPARING_TESTS,
  SOURCE_READER_TESTS,
  sourceReaderTestFiles,
} from "./source-reader-tests.mjs";
import { pathsNamedIn } from "./test-uses.mjs";

const root = new URL("../../", import.meta.url);
const EVERY = [
  "player/player-main-realm.test.js",
  "type-core/candidate/type-core-pass-rows.test.js",
];

test("a changed path selects each listed test that reads it or is it, and those every change reads; a listed file missing fails the selection", () => {
  const selected = (path) =>
    sourceReaderTestFiles([path], fileURLToPath(root)).map((file) =>
      file.replace(/^dist\/tests\//u, ""),
    );
  const codes = "semantic/diagnostic-codes.test.js";
  const names = "language-tooling/ask-names.test.js";
  const trace = "runtime/chain/trace-inventory.test.js";
  const durations = "type-core/candidate/type-core-candidate-durations.test.js";
  const rewording = "type-core/candidate/type-core-rewording.test.js";
  assert.deepEqual(
    selected("src/runtime/chain/driver.ts"),
    ["plan/handle-operations.test.js", ...EVERY, codes, names, trace].sort(),
  );
  // (a module of the runtime that the compiler loads, and one of the compiler's that nothing loads but by type)
  for (const path of ["src/runtime/values/operator-rules.ts", "src/diagnostic-codes.ts"])
    assert.ok(selected(path).includes(rewording), path);
  assert.ok(selected("src/runtime/entries/values.ts").includes(durations));
  // (trace-inventory's checker reads the src/ modules session.ts imports, and the program's configuration: #5249)
  for (const path of [
    "src/values/value-shapes.ts",
    "tsconfig.json",
    "package.json",
    "pnpm-lock.yaml",
  ])
    assert.ok(selected(path).includes(trace), path);
  assert.deepEqual(
    selected("player/engine-bridge/worker-part.ts"),
    [
      "bridge/player-engine-bridge-protocol.test.js",
      "bridge/player-bridge-delivery-census.test.js",
      "bridge/player-bridge-generated-variables.test.js",
      "player/player-random-control.test.js",
      "player/player-session-marks.test.js",
      ...EVERY,
    ].sort(),
  );
  // (#5250's rows: a file two tests read alone selects them, beside a test that reads its folder)
  const clock = selected("player/vue/src/session/useRuntimeSceneClock.ts");
  for (const reader of [
    "player/player-clock-observations.test.js",
    "player/player-clock-work.test.js",
    "player/player-persistence-operations-source.test.js",
  ])
    assert.ok(clock.includes(reader), reader);
  // (a documentation path selects only the tests that list it, not those every change reads: #4432)
  assert.deepEqual(sourceReaderTestFiles([], fileURLToPath(root), ["docs/runtime/FORMATS.md"]), [
    `dist/tests/${codes}`,
  ]);
  assert.deepEqual(sourceReaderTestFiles([], fileURLToPath(root), ["README.md"]), []);
  assert.deepEqual(selected("tests/plan/handle-operations.test.ts"), [
    "plan/handle-operations.test.js",
    ...EVERY,
  ]);
  for (const path of ["playground/package-catalog.ts", "tools/compiler-replay/facts.mjs"])
    assert.deepEqual(selected(path), [...EVERY].sort(), path);
  assert.deepEqual(selected("tests/fixtures/x.ts"), [
    ...EVERY,
    "type-core/type-inference-graph.test.js",
  ]);
  // (the version check's tests, by the modules the compilation and the generator import, `model.ts`'s type-only
  // import of `event-holds.ts` aside)
  for (const part of ["", "-2", "-3"])
    assert.deepEqual(
      [
        "src/compiler/javascript/generate.ts",
        "tests/helpers/core-refusals.ts",
        "tests/compiler-javascript/generator-version.test.ts",
        "tests/compiler-javascript/generator-version-parts.ts",
        "src/runtime/chain/driver.ts",
        "src/runtime/debug/event-holds.ts",
      ].map((path) =>
        selected(path).includes(`compiler-javascript/generator-version${part}.test.js`),
      ),
      [true, true, true, true, false, false],
    );
  const empty = mkdtempSync(join(tmpdir(), "source-readers-"));
  try {
    mkdirSync(join(empty, "tests"));
    assert.throws(
      () => sourceReaderTestFiles(["src/a.ts"], empty),
      /not under tests\/: plan\/handle-operations\.test\.ts/u,
    );
  } finally {
    rmSync(empty, { recursive: true, force: true });
  }
});

test("a change to either part that a listed test compares selects it, each path stands, and each test that plays through flow-differential.ts is listed", () => {
  const folder = fileURLToPath(root);
  for (const [name, { reads }] of Object.entries(COMPARING_TESTS))
    for (const path of reads) {
      assert.ok(existsSync(join(folder, path)), `${name}: ${path}`);
      assert.ok(
        sourceReaderTestFiles([path.endsWith("/") ? `${path}a.ts` : path], folder).includes(
          `dist/tests/${name.replace(/ts$/u, "js")}`,
        ),
        `${name}: ${path}`,
      );
    }
  const playing = globSync("**/*.test.ts", { cwd: join(folder, "tests") }).filter((name) =>
    readFileSync(join(folder, "tests", name), "utf8").includes('/flow-differential.js"'),
  );
  assert.ok(playing.length > 0);
  assert.deepEqual(
    playing.filter((name) => !Object.hasOwn(COMPARING_TESTS, name)),
    [],
  );
});

test("each repository or tests/ path a listed test with its own paths names, its imports aside, lies under what its entry reads or holds a file it reads", () => {
  for (const [name, { reads, documents = [] }] of Object.entries(SOURCE_READER_TESTS)) {
    if (reads === "every" || typeof reads === "function") continue;
    const { repository, data } = pathsNamedIn(fileURLToPath(root), `tests/${name}`);
    // (a folder at the top named alone, as `join(root, "player")`, is a part of a path, not one)
    const named = [...repository, ...data.filter((path) => path.startsWith("tests/"))].filter(
      (path) => path.includes("/") || path.includes("."),
    );
    assert.ok(named.length > 0, name);
    assert.deepEqual(
      named.filter(
        (path) =>
          ![...reads, ...documents].some(
            (read) => path.startsWith(read) || read === `${path}/` || read.startsWith(`${path}/`),
          ),
      ),
      [],
      name,
    );
  }
});
