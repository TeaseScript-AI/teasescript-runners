import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const tool = fileURLToPath(new URL("profile.mjs", import.meta.url));
const profile = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: "utf8" });

function inFolder(files, run) {
  const root = mkdtempSync(join(tmpdir(), "profile-"));
  try {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(join(root, name, ".."), { recursive: true });
      writeFileSync(join(root, name), text);
    }
    run((name) => join(root, name));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

// (two functions of one name on one line: the one of `pairs/` does its work for each pair, the other for each entry)
const STAGES = {
  "work.mjs": `import { visit as one } from "./entries/index.mjs";
import { visit as two } from "./pairs/index.mjs";
export default function run({ size }) {
  let sum = 0;
  for (let at = 0; at < 100 * size; at += 1) sum += one(at);
  for (let at = 0; at < 1000 * size * size; at += 1) sum += two(at);
  if (size > 1) sum += late(sum);
  return sum;
}
function late(sum) { for (let at = 0; at < 1e6; at += 1) sum = (sum * 31 + at) % 1000003; return sum; }
`,
  "entries/index.mjs": "export function visit(at) { return at % 7; }\n",
  "pairs/index.mjs":
    "export function visit(at) { let sum = at; for (let step = 0; step < 500; step += 1) sum = (sum * 31 + step) % 1000003; return sum; }\n",
};

test("a function's share, calls and caller are told apart from one of its name, and only what grows faster than the subject is named", () => {
  inFolder(STAGES, (at) => {
    const { status, stdout, stderr } = profile(
      "--grow",
      `${at("work.mjs")}:1`,
      `${at("work.mjs")}:2`,
    );
    assert.equal(status, 0, stderr);
    const [tables, growth] = stdout.split("\nCalls that grow");
    const costly = tables.slice(tables.indexOf("the functions that cost most"));
    assert.match(
      costly,
      /^ +[\d.]+ +[\d.]+ +[\d.]+ +4000 .* visit {2}pairs\/index\.mjs:1 {3}from run work\.mjs:3 100 %$/mu,
    );
    assert.match(growth, /×4\.0 {2}1000 → 4000 {2}visit {2}pairs\/index\.mjs:1$/mu);
    assert.match(growth, / new {2}0 → 1 {2}late {2}work\.mjs:10$/mu);
    assert.doesNotMatch(growth, /entries/u);
  });
});

test("`--under` tells one function's part alone", () => {
  inFolder(STAGES, (at) => {
    const { stdout } = profile("--under", "late", `${at("work.mjs")}:2`);
    assert.match(stdout, /^below late: [\d.]+ % of the time, [\d.]+ ms; /mu);
    assert.doesNotMatch(stdout, /visit/u);
    assert.equal(profile("--under", "late", "--grow", at("work.mjs")).status, 2);
  });
});

test("the compiles of a file of cases get the globals that a case names, and their ends are counted", () => {
  const compiler = `export const compileProject = (files, { globals }) => globals?.includes("mood")
    ? { plan: {}, diagnostics: [] }
    : { plan: null, diagnostics: [{ severity: "error", code: "TSV002" }] };`;
  const cases = [{ source: "exit\n" }, { source: "exit\n", globals: ["mood"] }];
  const files = {
    "package.json": '{ "type": "module" }',
    "dist/src/compiler.js": compiler,
    "cases.json": JSON.stringify(cases),
  };
  inFolder(files, (at) => {
    const run = (...more) => profile("--tree", at("."), ...more, at("cases.json")).stdout;
    assert.match(run(), /; ended: 1 TSV002, 1 plan$/mu);
    assert.match(run("--globals", "mood"), /; ended: 2 plan$/mu);
  });
});

test("a short run is timed as many together, also where the first one took long", () => {
  // (the first run takes over a second, the second some tens of ms, each after them well under one)
  const slowStart = `const slow = [1500, 25];
export default function run() { const until = performance.now() + (slow.shift() ?? 0.2); while (performance.now() < until); }
`;
  inFolder({ "start.mjs": slowStart }, (at) => {
    const { stdout } = profile(at("start.mjs"));
    assert.doesNotMatch(stdout, /\(0\.000 to /u);
    assert.match(stdout, /^subject 1, size 1: 0\.\d+ ms of CPU a run \(0\./u);
  });
});

test("the help is the header, and a subject or built tree that is not there is told before anything runs", () => {
  const { status, stdout } = profile("--help");
  assert.equal(status, 0);
  assert.match(
    stdout,
    /^Where the time .*\n[^]*every third case[^]*\nExit status: [^]*not there\.\n$/u,
  );
  inFolder({ "one.tease": "exit\n", "work.mjs": "export default function run() {}\n" }, (at) => {
    const none = profile(at("work.mjs"), at("nope.mjs:2"));
    assert.deepEqual([none.status, none.stdout], [2, ""]);
    assert.equal(none.stderr, `profile: no such file or folder: ${at("nope.mjs")}\n`);
    const unbuilt = profile("--tree", at("."), at("one.tease"));
    assert.equal(unbuilt.status, 2);
    assert.match(unbuilt.stderr, /^profile: no built tree, .*--tree\n$/u);
  });
});

test("a run that does not end is stopped and told, and one that returns a promise is refused", () => {
  // (`busy` is small, so V8 puts it into `run` before the profile starts)
  const files = {
    "never.mjs":
      "export default function run() { let sum = 0; for (;;) sum = busy(sum); }\nfunction busy(sum) { for (let at = 0; at < 100; at += 1) sum = (sum * 31 + at) % 1000003; return sum; }\n",
    "later.mjs": "export default async function run() {}\n",
  };
  inFolder(files, (at) => {
    const never = profile("--longest", "4", at("never.mjs"));
    assert.equal(never.status, 1, never.stderr);
    assert.match(never.stdout, /^subject 1: NOT FINISHED after 4 s/u);
    assert.match(never.stdout, / busy {2}never\.mjs:2 /u);
    const later = profile(at("later.mjs"));
    assert.equal(later.status, 1);
    assert.match(later.stderr, /returns a promise/u);
  });
});

test("samples in quick succession count for their time, not their number", () => {
  const frame = (functionName, lineNumber, url = "http://page/app.js") => ({
    callFrame: { functionName, url, lineNumber, columnNumber: 0 },
  });
  const nodes = [
    { id: 1, ...frame("(root)", -1, ""), children: [2, 3] },
    { id: 2, ...frame("steady", 0) },
    { id: 3, ...frame("burst", 9) },
  ];
  // (90 samples a full interval apart, then 60 that V8 added within 1 µs of each other)
  const samples = [...Array(90).fill(2), ...Array(60).fill(3)];
  const timeDeltas = [...Array(90).fill(1000), ...Array(60).fill(1)];
  inFolder({ "page.cpuprofile": JSON.stringify({ nodes, samples, timeDeltas }) }, (at) => {
    const { stdout } = profile(at("page.cpuprofile"));
    assert.match(stdout, /^ +99\.9 +99\.9 +steady /mu);
    assert.match(stdout, /^ +0\.1 +0\.1 +burst /mu);
  });
});
