// `probe.mjs --play` (`play.mjs`' header) without a build: its cases files, the names --check refuses, and that a case
// costs only its own answer, over a stand-in tree whose compiler does what a case's source says. Its plays:
// `tests/language-tooling/probe-play-tool.test.ts`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import ts from "typescript";

import { keptLines } from "./play-kept.mjs";
import { readCases } from "./play-cases.mjs";
import { formWay, takenHere } from "./play-way.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const STAND_IN = {
  "index.js": `import { writeSync } from "node:fs";
export const captureTemporalContext = null, DEFAULT_TEMPORAL_CONTEXT = null, runtimeTimedWork = null;
export function compileProject([{ source }]) {
  if (source.startsWith("half")) writeSync(1, '{"index":2,"diagnostics":[["err');
  if (/^(end|half)/.test(source)) process.exit(3);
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

/** A built tree of `modules` with the cases file `cases.txt`. */
function treeOf(t, modules, cases) {
  const tree = mkdtempSync(join(tmpdir(), "probe-play-"));
  t.after(() => rmSync(tree, { recursive: true, force: true }));
  for (const [path, source] of Object.entries(modules)) {
    const file = join(tree, "dist/src", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, source);
  }
  writeFileSync(join(tree, "package.json"), '{ "type": "module" }');
  writeFileSync(join(tree, "cases.txt"), cases);
  return tree;
}

function played(t, cases, ...options) {
  const tree = treeOf(t, STAND_IN, cases);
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

/** Builds in `tree` the modules of this checkout's source that --check reads, each with those it imports. */
function buildNames(tree) {
  const options = { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext };
  const source = fileURLToPath(new URL("../../src", import.meta.url));
  const built = join(tree, "dist/src");
  const paths = new Set(["parser.js", "project-paths.js", "semantic.js", "language-facts.js"]);
  for (const path of paths) {
    const text = readFileSync(join(source, path.replace(/\.js$/, ".ts")), "utf8");
    const { outputText } = ts.transpileModule(text, { compilerOptions: options });
    mkdirSync(dirname(join(built, path)), { recursive: true });
    writeFileSync(join(built, path), outputText);
    for (const { fileName } of ts.preProcessFile(outputText).importedFiles)
      if (fileName.startsWith(".")) paths.add(join(dirname(path), fileName));
  }
  writeFileSync(join(tree, "package.json"), '{ "type": "module" }');
  // (the packages those modules import)
  symlinkSync(join(source, "../node_modules"), join(tree, "node_modules"));
  // (only looked for: the compiler, which a build has and --check does not read)
  writeFileSync(join(built, "index.js"), "");
}

test("--check refuses a case with a name that is protected or in use, in --syntax's words, and passes it renamed or with TSV001 expected, by the source's rules or a built tree's alike", (t) => {
  const folder = mkdtempSync(join(tmpdir(), "probe-play-check-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const file = join(folder, "cases.txt");
  const checked = (cases, ...tree) => {
    writeFileSync(file, cases);
    return spawnSync(process.execPath, [probe, "--play", "--check", ...tree, file], {
      encoding: "utf8",
    });
  };
  const inUse = '=== in use\n@@ globals {"mood": 4}\nglobal mood = 1\nexit\n';
  const refusedCases = `=== protected\n@@ expect it plays\nlet say = 1\nexit\n${inUse}`;
  // (another compile error, parentheses without parameters, is the play's to tell)
  const passedCases =
    "=== renamed\n@@ expect it plays\nlet sayValue = 1\nexit\n=== asked\n@@ expect TSV001 at 1:5\nlet say = 1\nexit\n=== other error\nfunction run() {\n}\nexit\n";
  const unbuilt = checked(passedCases, "--tree", folder);
  assert.equal(unbuilt.status, 2);
  assert.match(unbuilt.stderr, /^No build at .*dist\/src\./);
  buildNames(folder);
  for (const tree of [[], ["--tree", folder]]) {
    const refused = checked(refusedCases, ...tree);
    assert.equal(refused.status, 1, refused.stderr);
    assert.deepEqual(refused.stderr.split("\n").slice(0, 2), [
      `${file}: "protected": main.tease:1:5 error TSV001 Declaration 'say' conflicts with a protected TeaseScript name. Choose another name, such as 'sayValue'.`,
      `${file}: "in use": main.tease:1:8 error TSV001 'mood' is already a global that the host gives every script. Choose another name.`,
    ]);
    const passed = checked(passedCases, ...tree);
    assert.equal(passed.status, 0, passed.stderr);
    assert.equal(passed.stderr, "");
  }
  rmSync(join(folder, "dist/src/semantic.js"));
  const incomplete = checked(passedCases, "--tree", folder);
  assert.equal(incomplete.status, 2);
  assert.match(incomplete.stderr, /has no semantic\.js/);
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
  assert.equal(takenHere({ ui: { kind: "popup", buttonText: "OK" } }), '; taken here: "OK"');
  assert.equal(takenHere({ ui: { kind: "export" } }), '; taken here: {"kind": "close"}');
  assert.equal(takenHere({ kind: "lock" }), "");
});

test("a module the build lacks ends the call with exit 2 and its name, not as a case's own fault", (t) => {
  const ran = played(t, "=== first\none\n=== checked\n@@ checks\nplan\n=== last\ntwo\n");
  assert.equal(ran.status, 2);
  assert.match(ran.stderr, /has no plan-checks\.js/);
  assert.doesNotMatch(ran.stdout, /STOPPED/);
});

test("--play goes on after a case that ends the player's process, halfway a line of its output too, and blames that case alone", (t) => {
  // (the first's record is larger than a pipe holds: the case after it ends the process before a slow write is done)
  const long = "x".repeat(300_000);
  const ran = played(
    t,
    `=== first\n${long}\n=== ends\nend\n=== ends halfway\nhalf\n=== last\ntwo\n`,
  );
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(ran.stdout.split("\n"), [
    "=== first",
    `  error TST001 at 1:1: ${long}`,
    "=== ends",
    "  STOPPED: ended the player's process",
    "=== ends halfway",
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

/** A built tree whose engine says it is `version`, and does what each line of a case's source says. */
const engineSaying = (version) => ({
  "index.js": `export const captureTemporalContext = null, DEFAULT_TEMPORAL_CONTEXT = null;
export const runtimeTimedWork = ({ currentSessionTimeMs }) => [{ deadlineMs: currentSessionTimeMs + 1 }];
export const compileProject = ([{ source }]) => ({ plan: { source }, diagnostics: [] });`,
  "compiler/javascript/generate.js": `export const generateJavaScript = ({ source }, { form = "release" }) => ({
  module: "export default null",
  table: { source, form },
});`,
  "runtime/chain/build.js": `export function loadBuild(table, run) {
  if (${version} === 2 && table.source.startsWith("unread")) throw new Error("a table of version 1");
  return table;
}`,
  "runtime/chain/session.js": `class Session {
  constructor(build, state) { Object.assign(this, { build, ...state }); }
  run() {
    const events = [];
    const say = (text) => events.push({ kind: "say", text });
    for (const lines = this.build.source.trim().split("\\n"); ; this.at += 1, this.passed = false) {
      const line = lines[this.at];
      this.status = line === undefined ? "halted" : "waiting";
      if (line === undefined || (/^(wait|unsaved)/.test(line) && !this.passed)) return { events };
      if (line === "version") say("version ${version}");
      if (line === "form") say(this.build.form);
      if (line === "restored") say(String(this.restored));
      if (line === "throw" && ${version} === 2) throw new Error("no such entry");
    }
  }
  view() { return { status: this.status, foregroundAction: null, currentSessionTimeMs: this.time }; }
  observeTime(time) {
    Object.assign(this, { time, passed: true });
    return { events: [], outcome: { kind: "observed" } };
  }
  exportSave() {
    const line = this.build.source.split("\\n")[this.at];
    if (line === "unsaved") throw Object.assign(new Error("a photo"), { name: "SaveNotAdmitted" });
    return JSON.stringify({ at: this.at, time: this.time, line });
  }
  stageProjection() { return null; }
  inspectState() { return { state: { scriptStorage: [] } }; }
}
export const createFreshGeneratedSession = (build) => new Session(build, { at: 0, time: 0, restored: false });
export function restoreGeneratedSession(build, save) {
  const { at, time, line } = JSON.parse(save);
  if (${version} === 2 && line === "wait refused") throw new Error("a save of version 1");
  return new Session(build, { at, time, restored: true });
}`,
  "interaction-completion.js": "export const routeComposerText = null;",
});

test("--saves-from goes on with each save of the first build by the second's engine, in both forms, and says which part, whether by the restore itself, and which do not go on", (t) => {
  const cases = `=== same
form
wait
wait
=== engine
wait
version
=== restore
wait
restored
=== second refused
wait
wait refused
wait
=== table refused
unread
unsaved
${"wait\n".repeat(21)}=== thrown
wait
throw
=== no wait
form
`;
  const first = treeOf(t, engineSaying(1), cases);
  const second = treeOf(t, engineSaying(2), "");
  const saves = (...options) =>
    spawnSync(
      process.execPath,
      [probe, "--play", "--saves-from", first, ...options, join(first, "cases.txt")],
      { encoding: "utf8", timeout: 60_000 },
    );
  const ran = saves("--tree", second);
  assert.equal(ran.status, 0, ran.stderr);
  const told = Object.fromEntries(
    ran.stdout
      .split("=== ")
      .slice(1)
      .map((text) => text.split("\n"))
      .map(([name, ...lines]) => [
        name,
        lines
          .map((line) => line.trim())
          .filter((line) => /^(release|debug)(:|, saved)|engine from there|^say:/.test(line)),
      ]),
  );
  assert.deepEqual(told, {
    same: [
      "say: release",
      "release, saved at waits 1 to 2 of 2: goes on the same",
      "say: debug",
      "debug, saved at waits 1 to 2 of 2: goes on the same",
    ],
    engine: [
      "say: version 1",
      "release, saved at wait 1 of 1: goes on, and parts at line 1, which the first engine's own restore does not",
      "first engine from there:",
      "say: version 1",
      "second engine from there:",
      "say: version 2",
      "debug: as release",
    ],
    restore: [
      "say: false",
      "release, saved at wait 1 of 1: goes on, and parts at line 1, as the first engine's own restore does",
      "first engine from there:",
      "say: false",
      "second engine from there:",
      "say: true",
      "debug: as release",
    ],
    "second refused": [
      "release, saved at wait 1 of 3: goes on the same",
      "release, saved at wait 2 of 3: DOES NOT GO ON: Error: a save of version 1",
      "release, saved at wait 3 of 3: goes on the same",
      "debug: as release",
    ],
    "table refused": [
      "release, saved at wait 1 of 22: the first engine makes no save there: not saved: a photo",
      "release, saved at waits 2 to 20 of 22: DOES NOT GO ON: Error: a table of version 1",
      "release: no save made at waits 21 to 22, past the limit of saves",
      "debug: as release",
    ],
    thrown: [
      "release, saved at wait 1 of 1: goes on, then THREW: Error: no such entry",
      "debug: as release",
    ],
    "no wait": [
      "say: release",
      "release: no wait to save at",
      "say: debug",
      "debug: no wait to save at",
    ],
  });
  assert.equal(
    ran.stdout.trim().split("\n").at(-1),
    "saves: 8 go on the same, 4 part, 40 do not go on, 2 throw, 2 are not made",
  );
  assert.equal(saves("--check").status, 2);
  const limited = { form: "release", lines: [], limited: "too much work", waits: 2, saves: [] };
  assert.deepEqual(keptLines([limited], () => []).slice(1), [
    "release: no save made at waits 1 to 2, past the limit of a play",
  ]);
});
