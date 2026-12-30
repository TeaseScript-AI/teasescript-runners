import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";

const TOOL = fileURLToPath(new URL("./base-head-play.mjs", import.meta.url));
const scratch = mkdtempSync(path.join(tmpdir(), "base-head-play-"));
after(() => rmSync(scratch, { recursive: true, force: true }));

/**
 * A stand-in tree's `dist/src`: a source is one statement a line (`say T`, `wait`, `ask A|B`, `fail CODE`;
 * `error T` gives a compile error), played by a session that says `prefix` before each text, refuses a global `bad`,
 * and whose restore and fork skip `skips` statements. Its saves name `generator`, and the next statement as `field`.
 */
function treeOf(name, { prefix = "", skips = 0, generator = 92, field = "pc" } = {}) {
  const root = path.join(scratch, name);
  const write = (file, text) => {
    mkdirSync(path.dirname(path.join(root, "dist/src", file)), { recursive: true });
    writeFileSync(path.join(root, "dist/src", file), text);
  };
  write(
    "compiler.js",
    `export function compileSource(source) {
  const lines = source.split("\\n");
  const diagnostics = lines.flatMap((line, at) => line.startsWith("error ")
    ? [{ severity: "error", code: "TS0", message: line.slice(6), span: { start: { line: at, column: 0 } } }] : []);
  return { plan: diagnostics.length > 0 ? null : { lines }, diagnostics };
}`,
  );
  write(
    "compiler/javascript/generate.js",
    `export const generateJavaScript = (plan) => ({ module: "export default 1;", table: plan });`,
  );
  write("runtime/chain/build.js", `export const loadBuild = (table) => ({ plan: table });`);
  write(
    "runtime/operations/timed-work.js",
    `export const runtimeTimedWork = (view) => view.deadline === null ? [] : [{ kind: "delay", deadlineMs: view.deadline }];`,
  );
  write(
    "runtime/chain/session.js",
    `import { createHash } from "node:crypto";
class Session {
  constructor(build, state) { this.lines = build.plan.lines; this.state = state; }
  view() {
    const { status, failure, action, deadline } = this.state;
    return { status, failure, foregroundAction: action, deadline, randomDraw: null };
  }
  run() {
    const s = this.state;
    const events = [];
    while (s.status === "ready" && s.pc < this.lines.length) {
      const [op, ...rest] = this.lines[s.pc].split(" ");
      const arg = rest.join(" ");
      s.pc += 1;
      if (op === "say") events.push({ kind: "say", text: ${JSON.stringify(prefix)} + arg });
      if (op === "wait") [s.status, s.deadline] = ["waiting", s.time + 1000];
      if (op === "ask") [s.status, s.action] = ["waiting", { kind: "interaction", interactionKind: "choice", actionId: s.pc, ui: { options: arg.split("|") } }];
      if (op === "fail") [s.status, s.failure] = ["failed", { code: arg, message: "a planted failure" }];
    }
    if (s.status === "ready") s.status = "halted";
    return { events };
  }
  observeTime(ms) {
    Object.assign(this.state, { time: ms, deadline: null, status: "ready" });
    return { events: [] };
  }
  completeAction({ payload }) {
    const text = "chose " + this.state.action.ui.options[payload.optionIndex];
    Object.assign(this.state, { action: null, status: "ready" });
    return { events: [{ kind: "say", text }] };
  }
  exportSave() {
    const { pc, ...state } = this.state;
    const code = { plan: "sha256:0", generator: ${generator}, runtimeAbi: 1 };
    const covered = JSON.stringify({ format: "teasescript-save", version: 1, code, state: { ...state, ${field}: pc } }).slice(0, -1);
    return covered + ',"checksum":"sha256:' + createHash("sha256").update(covered).digest("hex") + '"}';
  }
  fork() {
    const state = structuredClone(this.state);
    return new Session({ plan: { lines: this.lines } }, { ...state, pc: state.pc + ${skips} });
  }
}
export function createFreshGeneratedSession(build, fresh) {
  if (fresh.globals?.bad !== undefined) throw new TypeError("globals.bad is not a JSON-safe runtime value");
  return new Session(build, { pc: 0, time: 0, status: "ready", failure: null, action: null, deadline: null });
}
export function restoreGeneratedSession(build, save) {
  const { ${field}: pc, ...state } = JSON.parse(save).state;
  return new Session(build, { ...state, pc: pc + ${skips} });
}`,
  );
  return root;
}

function casesFile(name, cases) {
  const file = path.join(scratch, `${name}.json`);
  writeFileSync(file, JSON.stringify(cases));
  return file;
}

const run = (args, env = process.env) =>
  spawnSync(process.execPath, [TOOL, ...args], { encoding: "utf8", env });
const lines = (result) => result.stdout.trim().split("\n");

const CASES = [
  {
    name: "waits-and-asks",
    want: ["one", "chose b", "two"],
    answers: [1],
    source: "say one\nask a|b\nwait\nsay two",
  },
  { name: "fails", want: ["one"], wantFailure: "TSR001", source: "say one\nfail TSR001" },
];

test("a text the head says otherwise is listed per case and way and fails it; the base against itself lists nothing", () => {
  const base = treeOf("base");
  const file = casesFile("texts", CASES);
  const same = run(["play", file, "--base", base, "--head", base]);
  assert.equal(same.status, 0, same.stderr);
  assert.deepEqual(lines(same), ["0 of 2 cases differ or miss their answer, 0 fail"]);

  const changed = run([
    "play",
    file,
    "--base",
    base,
    "--head",
    treeOf("head-texts", { prefix: "x" }),
  ]);
  assert.equal(changed.status, 1, changed.stderr);
  const all = "[plain / restored / forked]";
  assert.deepEqual(lines(changed), [
    `"waits-and-asks" ${all}: the head misses the answer: said ["xone","chose b","xtwo"], want ["one","chose b","two"]`,
    `"fails" ${all}: the head misses the answer: said ["xone"], want ["one"]`,
    `"waits-and-asks" ${all}: said 1 "one" → "xone"`,
    `"fails" ${all}: said 1 "one" → "xone"`,
    "2 of 2 cases differ or miss their answer, 2 fail",
  ]);
});

test("a head whose generator has another number differs in its saves only where they differ besides, and says once that the number moved (Q-754)", () => {
  const base = treeOf("base-92");
  const file = casesFile("number", [...CASES, { name: "base's", source: "say a", want: null }]);
  const moved = run(["play", file, "--base", base, "--head", treeOf("head-96", { generator: 96 })]);
  assert.equal(moved.status, 0, moved.stderr + moved.stdout);
  const said =
    "the generator's number moved, 92 → 96: saves are compared without it and their checksum";
  assert.deepEqual(lines(moved), [said, "0 of 3 cases differ or miss their answer, 0 fail"]);
  const head = treeOf("head-field", { generator: 96, field: "at" });
  const besides = run(["play", file, "--base", base, "--head", head]);
  assert.equal(besides.status, 1, besides.stderr);
  const [first, failure, ...rest] = lines(besides);
  assert.equal(first, said);
  assert.match(
    failure,
    /^"base's" \[plain \/ restored \/ forked\]: save at character \d+ «?.*pc.* → .*at/u,
  );
  assert.equal(rest.at(-1), "3 of 3 cases differ or miss their answer, 1 fail");
});

test("a head whose restore and fork lose a statement fails those plays, at a stop of a wait or an ask", () => {
  const base = treeOf("base-restore");
  const file = casesFile("restore", [
    {
      name: "after-a-wait",
      want: ["one", "two", "three"],
      source: "say one\nwait\nsay two\nsay three",
    },
    { name: "after-an-ask", want: ["chose a", "two"], answers: [0], source: "ask a|b\nsay two" },
  ]);
  const result = run([
    "play",
    file,
    "--base",
    base,
    "--head",
    treeOf("head-restore", { skips: 1 }),
  ]);
  assert.equal(result.status, 1, result.stderr);
  const out = lines(result);
  assert.ok(
    out.includes(
      `"after-a-wait" [restored / forked]: the head's play differs from its plain play: said 2 "two" → "three"`,
    ),
    result.stdout,
  );
  assert.ok(
    out.includes(
      `"after-an-ask" [restored / forked]: the head misses the answer: said ["chose a"], want ["chose a","two"]`,
    ),
    result.stdout,
  );
  assert.equal(out.at(-1), "2 of 2 cases differ or miss their answer, 2 fail");
});

test("a case that does not build is named with its messages and nothing is queued; a case file of another form is refused", () => {
  const tree = treeOf("check");
  const bin = path.join(scratch, "bin");
  const record = path.join(scratch, "submitted.txt");
  mkdirSync(bin, { recursive: true });
  writeFileSync(
    path.join(bin, "sx-job"),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${record}'\necho 0123456789abcd\n`,
  );
  chmodSync(path.join(bin, "sx-job"), 0o755);
  const env = { ...process.env, PATH: `${bin}${path.delimiter}${process.env.PATH}` };
  const submit = (file) =>
    run(
      [
        "submit",
        file,
        "--tree",
        tree,
        "--owner",
        "o",
        "--campaign",
        "c",
        "--base",
        "b0",
        "--head",
        "h0",
      ],
      env,
    );

  const broken = casesFile("broken", [
    ...CASES,
    { name: "broken", want: [], source: "say one\nerror no such name" },
    { name: "bad-global", want: [], globals: { bad: { oops: 42 } }, source: "say one" },
  ]);
  const refused = submit(broken);
  assert.equal(refused.status, 1, refused.stderr);
  assert.deepEqual(lines(refused), [
    '"broken": does not build: error TS0 2:1 «no such name»',
    '"bad-global": does not build: TypeError: globals.bad is not a JSON-safe runtime value',
    "2 of 4 cases build",
  ]);
  assert.equal(existsSync(record), false);
  const played = run(["play", broken, "--base", tree, "--head", tree]);
  assert.equal(played.status, 1);
  assert.match(
    played.stdout,
    /^"broken": neither tree builds it; head: error TS0 2:1 «no such name»$/mu,
  );

  const other = submit(casesFile("other", [{ ...CASES[0], wantfailure: "TSR001" }]));
  assert.equal(other.status, 2);
  assert.match(other.stderr, /case 1: a field wantfailure this tool does not read/u);
  assert.equal(existsSync(record), false);

  const queued = submit(casesFile("builds", CASES));
  assert.equal(queued.status, 0, queued.stderr);
  assert.equal(queued.stdout.trim().split("\n").at(-1), "0123456789abcd");
  const args = readFileSync(record, "utf8").split("\n");
  for (const arg of ["base=b0", "head=h0", "o"]) assert.ok(args.includes(arg), arg);
});
