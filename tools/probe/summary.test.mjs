// The lines of `probe.mjs --summary` (`summary.mjs`' header), on records of both forms.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { summaryOf } from "./summary.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const check = {
  field: "typeCheck",
  path: "main.tease",
  line: 5,
  offset: 90,
  end: 103,
  type: "integer",
  place: "'n'",
};
const failed = {
  input: "2.5",
  status: "failed",
  summary: "failed",
  events: [
    "say at 1000 ms: one",
    "requested: text",
    "say at 1500 ms: two",
    "runtime failure TSR058 at room one.tease:5:5: 'n' holds a whole number (integer).",
  ],
};
// (a run that completes, whose said lines together pass `SAID_LENGTH`, 200 characters)
const halted = {
  input: "3",
  status: "halted",
  summary: "halted",
  events: ["say: a", `say: ${"b".repeat(300)}`, "exit"],
};
const routeRecord = {
  name: "written",
  globals: ["hostValue"],
  route: {
    forward: {
      outcome: "errors",
      diagnostics: [
        { severity: "error", code: "TSV041", message: "…", at: "main.tease:5:5", text: "n" },
      ],
    },
    reversed: {
      outcome: "plan",
      diagnostics: [],
      checks: [check, { ...check, offset: 95, part: ".name[]" }],
      runs: [
        failed,
        halted,
        { input: "4", status: "halted", summary: "halted", events: ["say: ", "exit"] },
        { input: "x", threw: "Error: y" },
      ],
    },
    "forward, unshared": {
      outcome: "refused",
      refusal: {
        what: "this written type",
        at: "main.tease:3:9",
        text: "integer |\nnumber",
        limit: false,
      },
      items: [{ kind: "expression", route: "contract" }],
    },
    "reversed, unshared": { outcome: "threw", error: "TypeError: x" },
  },
  modes: [["forward"], ["reversed"], ["forward, unshared"], ["reversed, unshared"]],
};

test("a route line per group of modes gives the outcome, codes, places, checks with their parts, run ends, what runs said and refusals", () => {
  const lines = [
    '"written" | route forward | errors; diagnostics error TSV041 main.tease:5:5',
    `"written" | route reversed | plan; diagnostics none; checks main.tease:5 typeCheck integer 'n', main.tease:5 typeCheck integer 'n' .name[]; runs 2.5: failed TSR058 room one.tease:5:5 «'n' holds a whole number (integer).» said 1000 ms: one + 1500 ms: two, 3: halted said a + ${"b".repeat(196)}…, 4: halted said , x: threw Error: y`,
    '"written" | route forward, unshared | refused: this written type at main.tease:3:9 «integer |\\nnumber»; items [{"kind":"expression","route":"contract"}]',
    '"written" | route reversed, unshared | threw: TypeError: x',
  ];
  assert.deepEqual(summaryOf(routeRecord), lines);
  // (a record written before #5759 holds the published compile's answer and each run's differences from it: no line
  // shows them)
  const reversed = routeRecord.route.reversed;
  const earlier = {
    ...routeRecord,
    today: { outcome: "plan", diagnostics: [], checks: [check], runs: [failed] },
    route: {
      ...routeRecord.route,
      reversed: {
        ...reversed,
        runs: reversed.runs.map((run) => ({ ...run, differs: ["events"] })),
      },
    },
  };
  assert.deepEqual(summaryOf(earlier), lines);
  // (a refusal's reason, where the record gives one, follows its text)
  const refusal = routeRecord.route["forward, unshared"].refusal;
  const because = {
    ...routeRecord,
    route: { forward: { outcome: "refused", refusal: { ...refusal, because: "(none named)" } } },
    modes: [["forward"]],
  };
  assert.deepEqual(summaryOf(because), [
    '"written" | route forward | refused: this written type at main.tease:3:9 «integer |\\nnumber», because (none named)',
  ]);
});

test("a differential record's modes are grouped by equal lines, a refused mode and a core that threw included", () => {
  const diagnostic = {
    severity: "warning",
    code: "TSV041",
    path: "main.tease",
    line: 5,
    column: 7,
    message: "…",
  };
  const answer = {
    diagnostics: [diagnostic],
    plan: { hash: "h", checks: [check] },
    runs: [
      {
        globals: { hostValue: 3 },
        status: "halted",
        failure: null,
        said: [{ text: "3", at: 110 }],
      },
      { globals: { hostValue: 4 }, threw: "Error: z" },
    ],
  };
  const record = {
    name: "case",
    case: {},
    candidate: {
      agree: false,
      modes: [
        { mode: "forward", ...answer },
        { mode: "reversed", outside: "this written type" },
        { mode: "forward, unshared", ...answer },
        { mode: "reversed, unshared", outside: "this written type" },
      ],
    },
    core: { threw: "Error: x" },
  };
  const lines = [
    '"case" | route forward / forward, unshared | plan; diagnostics warning TSV041 main.tease:5:7; checks main.tease:5 typeCheck integer \'n\'; runs {"hostValue":3} halted said 3, {"hostValue":4} threw Error: z',
    '"case" | route reversed / reversed, unshared | refused: this written type',
    '"case" | core | threw: Error: x',
  ];
  assert.deepEqual(summaryOf(record), lines);
  // (a record written before #5759 holds the published compile's answer, which no line shows)
  assert.deepEqual(summaryOf({ ...record, checker: { diagnostics: [], plan: null } }), lines);
});

test("probe --summary prints records' lines whole through a pipe, drops a line of the published compile from a file of lines, and refuses a file of neither form", () => {
  const directory = mkdtempSync(join(tmpdir(), "probe-summary-"));
  const path = (name) => join(directory, name);
  const run = (...args) =>
    spawnSync(process.execPath, [probe, ...args], { encoding: "utf8", maxBuffer: 1 << 26 });
  // (more than one pipe buffer of lines, read by a reader that starts late, so an exit before the pipe takes them
  // would cut them off)
  const records = Array.from({ length: 300 }, (_, index) => ({
    ...routeRecord,
    name: `same | ${index}\nline`,
  }));
  writeFileSync(
    path("base.jsonl"),
    records.map((record) => `${JSON.stringify(record)}\n`).join(""),
  );
  const summarized = spawnSync(
    "bash",
    [
      "-c",
      '"$0" "$1" --summary "$2" | { sleep 0.5; cat; }',
      process.execPath,
      probe,
      path("base.jsonl"),
    ],
    { encoding: "utf8", maxBuffer: 1 << 26 },
  );
  assert.equal(summarized.status, 0, summarized.stderr);
  assert.equal(summarized.stdout, `${records.flatMap(summaryOf).join("\n")}\n`);
  // (a summary written before #5759 also holds the published compile's line, `today` or `checker`, read and dropped)
  writeFileSync(
    path("base.txt"),
    `"same | 0\\nline" | today | plan\n${summarized.stdout}"same | 1\\nline" | checker | plan\n`,
  );
  const reread = run("--summary", path("base.txt"));
  assert.deepEqual([reread.status, reread.stdout], [0, summarized.stdout], reread.stderr);
  for (const [name, text] of [
    ["empty-record.jsonl", "{}\n"],
    ["broken-line.txt", "broken | line\n"],
    [
      "bad-diagnostics.jsonl",
      `${JSON.stringify({ ...routeRecord, route: { ...routeRecord.route, forward: { outcome: "plan", diagnostics: {} } } })}\n`,
    ],
  ]) {
    writeFileSync(path(name), text);
    const refused = run("--summary", path(name));
    assert.equal(refused.status, 2, name);
    assert.match(refused.stderr, /holds neither records nor summary lines/u, name);
  }
});

test("a run played on a path is named by its input, build and continuation", () => {
  const onPath = { ...halted, events: ["exit"], build: "debug", continuation: "fork" };
  const [line] = summaryOf({
    ...routeRecord,
    route: { forward: { ...routeRecord.route.reversed, checks: [], runs: [onPath] } },
    modes: [["forward"]],
  });
  assert.match(line, /3 \(debug fork\): halted/u);
});
