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
import { formWay, takenHere } from "./play-way.mjs";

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

test("an object given to a form is told as its answers field by field, with what the form still needs, a choice stepped from where it stands; a refused text is told a few that are taken (Q-853)", () => {
  const named = (texts) => texts.map((text) => ({ text }));
  const options = [
    { text: "Low", value: 1 },
    { text: "Mid", value: 2 },
    { text: "High", value: 3 },
  ];
  const yesFirst = [
    { text: "Yes", value: true },
    { text: "No", value: false },
  ];
  const action = {
    ui: {
      kind: "form",
      fields: [
        { id: "lead", text: "Who leads", kind: "text" },
        { id: "on", text: "on", kind: "boolean", options: null },
        { id: "level", text: "level", kind: "cycle", options },
        { id: "size", text: "size", kind: "integer", optional: true, min: 10, max: null },
        { id: "late", text: "late", kind: "boolean", options: yesFirst },
      ],
      submit: { text: "Send" },
      cancel: null,
    },
    form: { values: [null, true, 1, null, false] },
  };
  const way = (given) => /\[.*\]/u.exec(formWay(action, given))[0];
  assert.equal(
    formWay(action, { "Who leads": "Bo" }),
    'a form is answered field by field: ["Who leads", "Bo", "Send"]',
  );
  // (`on` stands right, and `level` goes round from its second option to its first)
  assert.equal(
    way({ lead: 7, on: true, level: "Low" }),
    '["Who leads", "7", "level", "level", "Send"]',
  );
  assert.equal(way({ on: false, size: null }), '["Who leads", "Bo", "on", "Send"]');
  assert.equal(way({ lead: "Al", late: false }), '["Who leads", "Al", "Send"]');
  assert.equal(way({ lead: "Al", late: true }), '["Who leads", "Al", "late", "Send"]');
  assert.equal(way(["Bo"]), '["Who leads", "Bo", "on", "level", "size", "10", "late", "Send"]');
  assert.equal(
    takenHere(action),
    '; taken here: "Send", "Who leads", "on", "level", "size", "late"',
  );
  const choice = (...texts) => takenHere({ ui: { kind: "choice", options: named(texts) } });
  assert.equal(choice(..."abcdefgh"), '; taken here: "a", "b", "c", "d", "e", "f", and 2 more');
  assert.equal(choice("Yes", "No", "No"), '; taken here: "Yes"');
  assert.equal(takenHere({ ui: { kind: "popup" } }), '; taken here: {"kind": "activate"}');
  assert.equal(takenHere({ kind: "lock" }), "");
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
