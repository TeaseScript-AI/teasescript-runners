import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

const tool = resolve("tests/families/receiving.mjs");

interface Summary {
  readonly summary: true;
  readonly case: string;
  readonly class: string;
  readonly termsAgree: boolean;
}
interface Call {
  readonly call: true;
  readonly case: string;
  readonly mode: number;
  readonly result: number;
  readonly levels: readonly {
    readonly rest: string;
    readonly w0: string;
    readonly alts: readonly string[];
  }[];
}

/** This tree's records for `cases` (each `[name, source]`): the exit status and the output's lines. */
function run(cases: readonly (readonly [string, string])[]): {
  status: number | null;
  lines: Record<string, unknown>[];
} {
  const dir = mkdtempSync(join(tmpdir(), "receiving-"));
  try {
    const file = join(dir, "cases.jsonl");
    const out = join(dir, "out.jsonl");
    writeFileSync(
      file,
      cases.map(([name, source]) => JSON.stringify({ name, source })).join("\n") + "\n",
    );
    const ran = spawnSync(process.execPath, [tool, resolve("."), file, "--out", out], {
      encoding: "utf8",
    });
    assert.equal(ran.stderr, "");
    const lines = readFileSync(out, "utf8")
      .split("\n")
      .filter((line) => line !== "")
      .map((line) => {
        // EVIDENCE: the tool writes each output line as one JSON object (its header's output contract).
        return JSON.parse(line) as Record<string, unknown>;
      });
    return { status: ran.status, lines };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** Each mode's alternates of the calls of `name`, as `rest:w0->alternate`. */
function alternates(lines: readonly Record<string, unknown>[], name: string): string[][] {
  return lines
    .filter(
      (line): line is Call & Record<string, unknown> =>
        line["call"] === true && line["case"] === name,
    )
    .map((call) =>
      call.levels.flatMap((level) => level.alts.map((alt) => `${level.rest}:${level.w0}->${alt}`)),
    );
}

// #1072, the cyclic class: a typed call inside a literal whose destination a later
// written copy decides. The call's level is `b.element`, and `number` is a second fixed point there beside none.
const WITNESS =
  "let a: list[number] = [0]\nlet b = [fromJson(hostValue, default: 0)]\nb = a\nsay b[0]\nexit\n";
// The same with an unrelated written binding, which put `number` among root-only candidates.
const CONTROL = `let witness: number = 0\n${WITNESS}`;
// A copy of a written binding decides the destination first: its A4 proof never reads the call.
const NEGATIVE =
  "let lives: integer = 3\nlet copy = lives\ncopy = fromJson(hostValue, default: 0)\nsay copy\nexit\n";

test("receiving.mjs finds the witness's second fixed point, unchanged by an unrelated written binding", () => {
  const { status, lines } = run([
    ["witness", WITNESS],
    ["control", CONTROL],
    ["negative", NEGATIVE],
  ]);
  assert.equal(status, 0);
  const summaries = lines.filter(
    (line): line is Summary & Record<string, unknown> => line["summary"] === true,
  );
  assert.deepEqual(
    summaries.map((s) => [s.case, s.class, s.termsAgree]),
    [
      ["witness", "L", true],
      ["control", "L", true],
      ["negative", "A", true],
    ],
  );
  // (in every mode, at the call's root level, whose destination is `b.element`: `number` and its optional form)
  assert.deepEqual(
    alternates(lines, "witness"),
    Array(4).fill([":none->number", ':none->{"kind":"union","members":[number,null]}']),
  );
  assert.deepEqual(alternates(lines, "control"), alternates(lines, "witness"));
  // (every evaluation is a line: the analysis's and each query's)
  const queries = new Set(lines.filter((line) => "ev" in line).map((line) => line["query"]));
  assert.ok(["analysis", "w0", "w1"].every((query) => queries.has(query)));
  assert.deepEqual(lines.at(-1), {
    totals: {
      cases: 3,
      unparsed: 0,
      threw: 0,
      calls: 3,
      modeDiffering: 0,
      A: 1,
      R: 0,
      "R+": 0,
      L: 2,
      I: 0,
    },
  });
});

// A second fixed point that is a projection of the copied source (`a.first`), not of the destination's path; the
// unrelated written binding must not be what finds it.
const PROJECTED =
  "let a: list[number] = [0]\nlet b = fromJson(hostValue, default: 0)\nb = a.first\nsay b\nexit\n";
// The constructor computes the call's contract (the receiver test of `b.first`) before the A4 proof reads it: the
// proof's read of a memoised answer is a read all the same.
const CONSTRUCTED =
  "let a: list[number] = [0]\nlet b = fromJson(hostValue, default: [0])\nb = a\nlet c = b.first\nsay c\nexit\n";
// The same projection 33 levels down a written type: a candidate is a sub-term at any depth.
const DEEP =
  `let a: ${"list[".repeat(33)}number${"]".repeat(33)} = ${"[".repeat(33)}0${"]".repeat(33)}\n` +
  `let b = fromJson(hostValue, default: 0)\nb = a${".first".repeat(33)}\nsay b\nexit\n`;
// Calls that land through fallbacks (`otherwise`): 33 deep, and 4,096 deep, where a landing walk by recursion
// overflows the stack.
const fallbacks = (n: number, copy: boolean): string =>
  `${copy ? "let a: number = 0\n" : ""}let b = fromJson(hostValue, default: 0)${" otherwise null".repeat(n)}\n` +
  `${copy ? "b = a\n" : ""}say b\nexit\n`;

test("receiving.mjs finds a fixed point through a deep projection or landing, and a read the constructor memoised", () => {
  const cases: [string, string][] = [
    ["projected", PROJECTED],
    ["projected-control", `let witness: number = 0\n${PROJECTED}`],
    ["constructed", CONSTRUCTED],
    ["deep", DEEP],
    ["deep-control", `let witness: number = 0\n${DEEP}`],
    ["fallbacks", fallbacks(33, true)],
    ["fallbacks-long", fallbacks(4096, false)],
  ];
  const { status, lines } = run(cases);
  assert.equal(status, 0);
  assert.deepEqual(
    lines
      .filter((line): line is Summary & Record<string, unknown> => line["summary"] === true)
      .map((s) => [s.case, s.class]),
    [
      ["projected", "L"],
      ["projected-control", "L"],
      ["constructed", "L"],
      ["deep", "L"],
      ["deep-control", "L"],
      ["fallbacks", "L"],
      ["fallbacks-long", "R"],
    ],
  );
  // (a `number` call is never null, so its fallbacks never run (#3976): `number` is a fixed point, and `number?`, under
  // which the call may give null and `otherwise null` joins it)
  assert.deepEqual(
    alternates(lines, "fallbacks"),
    Array(4).fill([":none->number", ':none->{"kind":"union","members":[number,null]}']),
  );
  // (every case's calls are recorded, so the checks below read some)
  for (const [name] of cases) assert.ok(alternates(lines, name).length > 0, name);
  for (const name of ["projected", "deep"]) {
    for (const each of alternates(lines, name)) assert.ok(each.includes(":none->number"));
    assert.deepEqual(alternates(lines, `${name}-control`), alternates(lines, name));
  }
  for (const each of alternates(lines, "constructed"))
    assert.ok(each.includes(':none->{"kind":"list","element":number}'));
});

// Two loads in one literal: with sharing on, one class's keys answer some of their levels, so the modes ask different
// levels; their terms are compared on the levels every mode asked.
const SHARED =
  "let i: integer = 1\nlet seed = [{f0: i, f1: i}]\nlet wide = seed\n" +
  'wide = [load("k", default: hostValue), load("k", default: hostValue)]\n' +
  "let first = wide[0]\nlet a0: integer = first.f0\nlet a1: integer = first.f1\nexit\n";

test("receiving.mjs compares the modes on the levels each asked", () => {
  const { status, lines } = run([["shared", SHARED]]);
  assert.equal(status, 0);
  // (one call's records, one per mode, ask different levels)
  const byCall = new Map<number, string[]>();
  for (const call of lines.filter(
    (line): line is Call & Record<string, unknown> => line["call"] === true,
  ))
    byCall.set(call.result, [
      ...(byCall.get(call.result) ?? []),
      call.levels.map((level) => level.rest).join(","),
    ]);
  assert.ok(
    [...byCall.values()].some((asked) => asked.length === 4 && new Set(asked).size > 1),
    "no call's modes ask different levels: the case no longer shows the difference",
  );
  const summaries = lines.filter(
    (line): line is Summary & Record<string, unknown> => line["summary"] === true,
  );
  assert.ok(summaries.length > 0 && summaries.every((s) => s.termsAgree));
});

test("receiving.mjs refuses a case with a field it does not know, before any record", () => {
  const dir = mkdtempSync(join(tmpdir(), "receiving-"));
  try {
    const file = join(dir, "cases.jsonl");
    const out = join(dir, "out.jsonl");
    // after a case that would record its calls: refused at its own line, and nothing is written
    const valid = JSON.stringify({ name: "v", source: fallbacks(33, true) });
    const unknown = JSON.stringify({ name: "x", source: "exit\n", runs: [] });
    writeFileSync(file, `${valid}\n${unknown}\n`);
    const ran = spawnSync(process.execPath, [tool, resolve("."), file, "--out", out], {
      encoding: "utf8",
    });
    assert.equal(ran.status, 2);
    assert.match(
      ran.stderr,
      /cases\.jsonl:2: a case is \{name, source \| files, globals\?\}, not runs/u,
    );
    assert.equal(existsSync(out), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
