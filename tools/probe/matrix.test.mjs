// `probe.mjs --matrix` (`matrix.mjs`' header): an output laid out by its case file's axes, with no build.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { matrixOf } from "./matrix.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
const source = "exit\n";
const plan = (diagnostics = [], runs) => ({
  outcome: "plan",
  diagnostics,
  checks: [],
  ...(runs === undefined ? {} : { runs }),
});
const warning = {
  severity: "warning",
  code: "TSV046",
  message: "m",
  at: "main.tease:1:1",
  text: "x",
};
const refused = (what) => ({
  outcome: "refused",
  refusal: { what, at: "main.tease:1:1", text: "x", limit: false },
});
/** An errors answer copied from a `--route` output (#7071's evidence). */
const nullRead = {
  outcome: "errors",
  diagnostics: [
    {
      severity: "error",
      code: "TSV043",
      message:
        "'picked.next' must be checked for null before it is used here. Keep 'picked.next' in a new variable and check that it is not null first, or give a fallback of the same type with 'otherwise'.",
      at: "main.tease:5:4",
      text: "picked.next.next",
    },
  ],
};
const errors = (...codes) => ({
  outcome: "errors",
  diagnostics: [warning, ...codes.map((code) => ({ ...warning, severity: "error", code }))],
});
/** A record whose modes give `answer`, but those `apart` names. */
const record = (name, answer, apart = {}) => ({
  name,
  globals: [],
  route: Object.fromEntries(MODES.map((mode) => [mode, apart[mode] ?? answer])),
  modes: [MODES],
});

/** `probe --matrix spec` over `cases` and the records `records`. */
function matrix(t, spec, cases, records = []) {
  const folder = mkdtempSync(join(tmpdir(), "probe-matrix-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const [casesFile, outputFile] = [join(folder, "cases.json"), join(folder, "output.jsonl")];
  writeFileSync(casesFile, JSON.stringify(cases));
  writeFileSync(outputFile, records.map((each) => `${JSON.stringify(each)}\n`).join(""));
  return spawnSync(process.execPath, [probe, "--matrix", spec, "--cases", casesFile, outputFile], {
    encoding: "utf8",
  });
}

test("probe --matrix lays each case's code out by its row and column axes, the other axes within a cell", (t) => {
  const at = (name, use, type, value) => ({ name, source, axes: { use, type, value } });
  const ran = matrix(
    t,
    "use:type",
    [
      at("warned", "get", "U", "a"),
      at("errors", "get", "U", "b"),
      at("refused", "get", "N", "a"),
      at("split", "get", "N", "b"),
      at("failed", "set", "U", "a"),
      at("unsettled", "set", "U", "b"),
      at("threw", "set", "N", "a"),
      at("unrecorded", "put", "U", "a"),
      at("changed", "put", "U", "b"),
      at("both", "put", "N", "a"),
    ],
    [
      record("warned", plan([warning], [{ status: "halted" }, { status: "waiting" }])),
      record("errors", nullRead),
      record("refused", refused("this written type")),
      record("split", refused("this unit expression"), { forward: plan() }),
      record("failed", plan([], [{ status: "halted" }, { status: "failed" }])),
      record("unsettled", plan([], [{ status: "running" }, { threw: "Error: x" }])),
      record("threw", { outcome: "threw", error: "Error: x" }),
      record("changed", errors("TSV067", "TSV067")),
      record("both", errors("TSV067", "TSV043"), { forward: nullRead }),
      record("stray", plan()),
    ],
  );
  assert.equal(ran.status, 0, ran.stderr);
  assert.deepEqual(ran.stdout.split("\n"), [
    "| use \\ type | U | N |",
    "| --- | --- | --- |",
    "| get | W E1 | R1 P/R2/R2/R2 |",
    "| set | P! P!~ | T - |",
    "| put | ? E2 | E1/E3/E3/E3 - |",
    "",
    "En errors of a code set below, W a plan with a warning, P a plan with none, Rn a refusal below, T threw; after " +
      "a plan, ! a run failed or threw, ~ a run neither ended nor waits; ? no record, - no case.",
    "In a cell, a code per value: a b.",
    `Where modes disagree, a code per mode: ${MODES.join(" / ")}.`,
    "E1: TSV043",
    "E2: TSV067",
    "E3: TSV043, TSV067",
    "R1: this written type",
    "R2: this unit expression",
    '"stray": no case',
    "10 cases in 3 rows and 2 columns; 0 left out; 1 without a record; 1 records without a case",
    "",
  ]);
});

test("probe --matrix keys a table whose cases hold no errors as one without error codes", () => {
  const cases = [{ name: "a", source, axes: { use: "get", type: "U" } }];
  const lines = matrixOf(
    "use:type",
    JSON.stringify(cases),
    JSON.stringify(record("a", plan())),
    () => assert.fail("refused"),
  );
  assert.deepEqual(lines, [
    "| use \\ type | U |",
    "| --- | --- |",
    "| get | P |",
    "",
    "E errors, W a plan with a warning, P a plan with none, Rn a refusal below, T threw; after a plan, ! a run failed " +
      "or threw, ~ a run neither ended nor waits; ? no record, - no case.",
    "1 cases in 1 rows and 1 columns; 0 left out; 0 without a record; 0 records without a case",
  ]);
});

test("probe --matrix lays out the cases that give its axes and names each other with its code and the axes it lacks", () => {
  const fail = () => assert.fail("refused");
  const lines = matrixOf(
    "use:type",
    JSON.stringify([
      { name: "grid get", source, axes: { use: "get", type: "U" } },
      { name: "control", source },
      { name: "grid set", source, axes: { use: "set", type: "U" } },
      { name: "half", source, axes: { use: "get", note: "x" } },
    ]),
    [
      record("grid get", plan()),
      record("control", nullRead),
      record("grid set", plan([warning])),
      record("half", refused("this written type")),
    ]
      .map((each) => JSON.stringify(each))
      .join("\n"),
    fail,
  );
  assert.deepEqual(lines, [
    "| use \\ type | U |",
    "| --- | --- |",
    "| get | P |",
    "| set | W |",
    "",
    "En errors of a code set below, W a plan with a warning, P a plan with none, Rn a refusal below, T threw; after " +
      "a plan, ! a run failed or threw, ~ a run neither ended nor waits; ? no record, - no case.",
    "E1: TSV043",
    "R1: this written type",
    '"control": E1, left out: no axis use, type',
    '"half": R1, left out: no axis type',
    "2 cases in 2 rows and 1 columns; 2 left out; 0 without a record; 0 records without a case",
  ]);
  const cases = [
    { name: "a", source, axes: { use: "x", type: "U", value: "1" } },
    { name: "b", source, axes: { use: "x", type: "U" } },
  ];
  assert.equal(
    matrixOf("use:type", JSON.stringify(cases), "", fail).at(-2),
    '"b": ?, left out: no axis value',
  );
});

test("probe --matrix refuses equal axes, malformed axes and a malformed ROWS:COLUMNS", (t) => {
  const refusals = [
    [
      "use:type",
      [
        { name: "a", source, axes: { use: "x", type: "U" } },
        { name: "b", source, axes: { type: "U", use: "x" } },
      ],
      /the cases "a" and "b" give equal axes\./u,
    ],
    ["use:type", [{ name: "a", source, axes: { use: 4 } }], /case 0: axes are a JSON object/u],
    ["use:type", [{ name: "a", source, axes: { "u:se": "x" } }], /case 0: axes are a JSON object/u],
    ["use", [], /--matrix takes ROWS:COLUMNS/u],
    ["use:use", [], /--matrix takes ROWS:COLUMNS/u],
  ];
  const fail = (message) => {
    throw new Error(message);
  };
  for (const [spec, cases, message] of refusals.slice(1))
    assert.throws(() => matrixOf(spec, JSON.stringify(cases), "", fail), message);
  const [spec, cases, message] = refusals[0];
  const ran = matrix(t, spec, cases);
  assert.equal(ran.status, 2, ran.stdout);
  assert.match(ran.stderr, message);
});

test("probe --matrix writes a name or value that would read as another, or break its line, as a JSON string", () => {
  const cases = [
    { name: "a", source, axes: { "a b": "x/y", c: "z", d: "1" } },
    { name: "b", source, axes: { "a b": "x", c: "y/z", d: "2 3" } },
    { name: "c", source, axes: { "a b": "p\nq|", c: "z", d: "1" } },
    { name: "e", source, axes: { c: "z" } },
  ];
  const lines = matrixOf("a b,c:d", JSON.stringify(cases), "", () => assert.fail("refused"));
  assert.deepEqual(lines.slice(0, 5), [
    '| "a b"/c \\ d | 1 | "2 3" |',
    "| --- | --- | --- |",
    '| "x/y"/z | ? | - |',
    '| x/"y/z" | - | ? |',
    '| "p\\nq\\|"/z | ? | - |',
  ]);
  assert.equal(lines.at(-2), '"e": ?, left out: no axis "a b", d');
});
