// `probe.mjs --play` (`play.mjs`' header) without a build: its cases files, and that a case costs only its own answer,
// over a stand-in tree whose compiler does what a case's source says. Its plays: `tests/language-tooling/probe-play-tool.test.ts`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { readCases } from "./play-cases.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const STAND_IN = {
  "index.js": `export const captureTemporalContext = null, DEFAULT_TEMPORAL_CONTEXT = null, runtimeTimedWork = null;
export function compileProject([{ source }]) {
  if (source.startsWith("end")) process.exit(3);
  while (source.startsWith("hang"));
  const span = { start: { line: 0, column: 0 } };
  if (source.startsWith("plan")) return { plan: {}, diagnostics: [] };
  return { plan: null, diagnostics: [{ severity: "error", code: "TST001", span, message: source.trim() }] };
}`,
  "compiler/javascript/generate.js": "export const generateJavaScript = null;",
  "runtime/chain/build.js": "export const loadBuild = null;",
  "runtime/chain/session.js":
    "export const createFreshGeneratedSession = null, restoreGeneratedSession = null;",
  "interaction-completion.js": "export const routeComposerText = null;",
};

function played(t, cases, ...options) {
  const tree = mkdtempSync(join(tmpdir(), "probe-play-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  for (const [path, source] of Object.entries(STAND_IN)) {
    const file = join(tree, "dist/src", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  writeFileSync(join(tree, "package.json"), '{ "type": "module" }');
  writeFileSync(join(tree, "cases.txt"), cases);
  return spawnSync(
    process.execPath,
    [probe, "--play", "--tree", tree, ...options, join(tree, "cases.txt")],
    { encoding: "utf8", timeout: 60_000 },
  );
}

test("a cases file gives each case its files and values, and each malformed line by its place", () => {
  const { cases, faults } = readCases(
    '# note\n=== a\n@@ expect one\nsay "x"\n@@ answers ["4"]\nexit\n\n=== b\n@@ file main.tease\nexit\n@@ file part.tease\nlet n = 1\n',
    "c.txt",
  );
  assert.deepEqual(faults, []);
  assert.deepEqual(cases, [
    {
      name: "a",
      expect: ["one"],
      answers: ["4"],
      files: [{ path: "main.tease", source: 'say "x"\nexit\n' }],
    },
    {
      name: "b",
      expect: [],
      files: [
        { path: "main.tease", source: "exit\n" },
        { path: "part.tease", source: "let n = 1\n" },
      ],
    },
  ]);
  const wrong = readCases(
    'say 1\n=== a\n@@ answer 4\n@@ storage [\n@@ clock noon\n@@ answers "42"\n',
    "c.txt",
  );
  assert.deepEqual(
    wrong.faults.map((fault) => fault.split(" ").slice(0, 3).join(" ")),
    [
      "c.txt:1 text before",
      "c.txt:3 unknown @@",
      "c.txt:4 @@ storage:",
      "c.txt:5 @@ clock",
      "c.txt:6 @@ answers",
    ],
  );
});

test("a module the build lacks ends the call with exit 2 and its name, not as a case's own fault", (t) => {
  const ran = played(t, "=== first\none\n=== checked\n@@ checks\nplan\n=== last\ntwo\n");
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /has no plan-checks\.js/);
  assert.doesNotMatch(ran.stdout, /STOPPED/);
});

test("--play goes on after a case that ends the player's process, and blames that case alone", (t) => {
  const ran = played(t, "=== first\none\n=== ends\nend\n=== last\ntwo\n");
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(ran.stdout.split("\n"), [
    "=== first",
    "  error TST001 at 1:1: one",
    "=== ends",
    "  STOPPED: ended the player's process",
    "=== last",
    "  error TST001 at 1:1: two",
    "",
  ]);
});

test("--limit ends a case that never ends, keeps the answers before it and names what did not play", (t) => {
  const ran = played(
    t,
    "=== first\none\n=== hangs\nhang\n=== last\ntwo\n",
    "--limit",
    "5",
    "--json",
  );
  assert.equal(ran.status, 1, ran.stderr);
  assert.deepEqual(
    ran.stdout
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line).name),
    ["first"],
  );
  assert.match(ran.stderr, /limit of 5 s, at the case hangs: it and 1 after it did not play/);
});
