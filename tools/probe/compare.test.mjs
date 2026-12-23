// `probe.mjs --compare-route` (`compare.mjs`' header): what fails, what is listed, and outputs it refuses.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { comparePairs, compareRoute, UnreadableOutput } from "./compare.mjs";
import { judgeJoined } from "./judge-join.mjs";
import { judgeRoute } from "./judge.mjs";
import { matrixOf } from "./matrix.mjs";

const probe = fileURLToPath(new URL("../probe.mjs", import.meta.url));
const MODES = ["forward", "reversed", "forward, unshared", "reversed, unshared"];
const ALL = MODES.join(" / ");
const check = (line, type) => ({
  field: "typeCheck",
  path: "main.tease",
  line,
  offset: line * 10,
  end: line * 10 + 3,
  type,
  place: "'n'",
});
const warning = {
  severity: "warning",
  code: "TSV046",
  message: "m",
  at: "main.tease:2:5",
  text: "n",
};
const error = { severity: "error", code: "TSV041", message: "e", at: "main.tease:3:1", text: "n" };
const plan = (fields) => ({ outcome: "plan", diagnostics: [], checks: [], ...fields });
const refused = {
  outcome: "refused",
  refusal: { what: "this written type", at: "main.tease:1:9", text: "integer", limit: false },
};
const run = (input) => ({ input, status: "halted", summary: "halted", events: ["say: 1"] });
/** A record whose modes give `answer`, but those `apart` names. */
const record = (name, answer, apart = {}) => ({
  name,
  globals: [],
  route: Object.fromEntries(MODES.map((mode) => [mode, apart[mode] ?? answer])),
  modes: [MODES],
});
const output = (...records) => records.map((each) => `${JSON.stringify(each)}\n`).join("");
/** `probe --compare-route` run on two outputs' texts, with `flags` before the files. */
function compare(base, head, ...flags) {
  const folder = mkdtempSync(join(tmpdir(), "probe-compare-"));
  try {
    writeFileSync(join(folder, "base.jsonl"), base);
    writeFileSync(join(folder, "head.jsonl"), head);
    return spawnSync(
      process.execPath,
      [probe, "--compare-route", ...flags, join(folder, "base.jsonl"), join(folder, "head.jsonl")],
      { encoding: "utf8" },
    );
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}

test("a check the head loses and a run whose status, summary or threw changed fail, named before the differences that do not fail, a run's script time among them", () => {
  const kept = record("kept", plan({ checks: [check(1, "integer")] }));
  const timed = (ms) => ({
    ...run("timed"),
    scriptTimeMs: ms,
    summary: `halted, script time ${ms} ms`,
  });
  const base = plan({
    diagnostics: [warning],
    checks: [check(1, "integer"), check(2, "string")],
    runs: [run("whole"), timed(5), run("thrown")],
  });
  const head = plan({
    diagnostics: [{ ...warning, message: "m2" }, error],
    checks: [check(2, "string"), check(3, "number")],
    runs: [
      { ...run("whole"), status: "failed", events: ["say: 1", "runtime failure TSR058"] },
      timed(7),
      { input: "thrown", threw: "TypeError: x" },
    ],
  });
  assert.deepEqual(
    compareRoute(
      output(kept, record("changed", base)),
      output(kept, record("changed", head, { reversed: { ...head, checks: base.checks } })),
    ),
    {
      lines: [
        `"changed" [forward / forward, unshared / reversed, unshared]: - check main.tease:1 typeCheck integer 'n' (10-13)`,
        `"changed" [${ALL}]: run whole: status "halted" → "failed"`,
        `"changed" [${ALL}]: run thrown: status "halted" → none; summary "halted" → none; threw none → "TypeError: x"`,
        `"changed" [${ALL}]: + diagnostic error TSV041 main.tease:3:1`,
        `"changed" [${ALL}]: diagnostic warning TSV046 main.tease:2:5: message "m" → "m2"`,
        `"changed" [forward / forward, unshared / reversed, unshared]: + check main.tease:3 typeCheck number 'n' (30-33)`,
        `"changed" [${ALL}]: run whole: event 2 none → "runtime failure TSR058"`,
        `"changed" [${ALL}]: run timed: scriptTimeMs 5 → 7`,
        `"changed" [${ALL}]: run thrown: events ["say: 1"] → none`,
        "1 of 2 cases differ, 1 fail",
      ],
      failed: true,
    },
  );
});

test("a mode the base plans and the head refuses, gives errors for or throws on fails with each check lost; a refusal turned plan does not, and lists what it gains", () => {
  const checked = plan({ diagnostics: [warning], checks: [check(1, "integer")] });
  const stops = record("stops", checked, {
    forward: refused,
    reversed: { outcome: "errors", diagnostics: [error] },
    "forward, unshared": { outcome: "threw", error: "TypeError: x" },
  });
  assert.deepEqual(
    compareRoute(
      output(record("stops", checked), record("starts", refused)),
      output(stops, record("starts", checked)),
    ),
    {
      lines: [
        `"stops" [forward]: plan → refused: this written type at main.tease:1:9 «integer»`,
        `"stops" [forward / reversed / forward, unshared]: - check main.tease:1 typeCheck integer 'n' (10-13)`,
        `"stops" [reversed]: plan → errors`,
        `"stops" [forward, unshared]: plan → threw: TypeError: x`,
        `"stops" [forward / reversed / forward, unshared]: - diagnostic warning TSV046 main.tease:2:5`,
        `"stops" [reversed]: + diagnostic error TSV041 main.tease:3:1`,
        `"starts" [${ALL}]: refused: this written type at main.tease:1:9 «integer» → plan`,
        `"starts" [${ALL}]: + diagnostic warning TSV046 main.tease:2:5`,
        `"starts" [${ALL}]: + check main.tease:1 typeCheck integer 'n' (10-13)`,
        "2 of 2 cases differ, 1 fail",
      ],
      failed: true,
    },
  );
});

test("a case, a mode or a run (by its input) in one output and not the other fails", () => {
  const two = plan({ runs: [run("first"), run("second"), run("third")] });
  const both = record("both", two);
  const { forward: _, ...threeModes } = record("both", two, {
    reversed: plan({ runs: [run("first"), run("third")] }),
    "forward, unshared": plan({ runs: [run("first"), run("fourth"), run("third")] }),
  }).route;
  assert.deepEqual(
    compareRoute(
      output(both, record("base only", two)),
      output({ ...both, route: threeModes }, record("head only", two)),
    ),
    {
      lines: [
        `"both" [forward]: only in base`,
        `"both" [reversed / forward, unshared]: run second: only in base`,
        `"both" [forward, unshared]: run fourth: only in head`,
        `"base only": only in base`,
        `"head only": only in head`,
        "3 of 3 cases differ, 3 fail",
      ],
      failed: true,
    },
  );
});

test("a refusal that moved and an error the head plans fail; --by-outcome lists them and exits 0", () => {
  const errors = { outcome: "errors", diagnostics: [error] };
  const moved = { ...refused, refusal: { ...refused.refusal, at: "main.tease:2:9" } };
  const base = output(record("moved", refused), record("planned", errors));
  const head = output(record("moved", refused, { reversed: moved }), record("planned", plan({})));
  const printed = (fail) =>
    [
      `"moved" [reversed]: refusal: at "main.tease:1:9" → "main.tease:2:9"`,
      `"planned" [${ALL}]: errors → plan`,
      `"planned" [${ALL}]: - diagnostic error TSV041 main.tease:3:1`,
      `2 of 2 cases differ, ${fail} fail`,
      "",
    ].join("\n");
  const failing = compare(base, head);
  assert.deepEqual([failing.status, failing.stdout], [1, printed(2)], failing.stderr);
  const byOutcome = compare(base, head, "--by-outcome");
  assert.deepEqual([byOutcome.status, byOutcome.stdout], [0, printed(0)], byOutcome.stderr);
});

test("probe --compare-route --plans-kept counts the modes the base plans that the head keeps, names each it does not with what moved (its outcome, a check, a warning, the mode itself), and fails on those alone, not on a refusal that moved or became a plan", () => {
  const planned = plan({
    diagnostics: [warning],
    checks: [check(1, "integer")],
    runs: [run("whole")],
  });
  const moved = { ...refused, refusal: { ...refused.refusal, at: "main.tease:2:9" } };
  const base = output(
    record("plan", planned),
    record("starts", refused),
    record("refusal moved", refused),
    record("lost", planned),
  );
  const unread = [record("starts", planned), record("refusal moved", refused, { reversed: moved })];
  const changed = compare(
    base,
    output(
      record("plan", planned, {
        forward: refused,
        reversed: { ...planned, checks: [{ ...check(1, "integer"), offset: 11, end: 14 }] },
        "forward, unshared": {
          ...planned,
          diagnostics: [warning, { ...warning, at: "main.tease:4:5" }],
        },
      }),
      ...unread,
    ),
    "--plans-kept",
  );
  assert.deepEqual(
    [changed.status, changed.stdout],
    [
      1,
      [
        `"plan" [forward]: plan → refused: this written type at main.tease:1:9 «integer»`,
        `"plan" [forward]: - diagnostic warning TSV046 main.tease:2:5`,
        `"plan" [forward / reversed]: - check main.tease:1 typeCheck integer 'n' (10-13)`,
        `"plan" [reversed]: + check main.tease:1 typeCheck integer 'n' (11-14)`,
        `"plan" [forward, unshared]: + diagnostic warning TSV046 main.tease:4:5`,
        `"lost" [${ALL}]: only in base`,
        "8 case-modes the base plans: 1 kept at head, 7 moved",
        "",
      ].join("\n"),
    ],
    changed.stderr,
  );
  const head = output(record("plan", planned), ...unread, record("lost", planned));
  const kept = compare(base, head, "--plans-kept");
  assert.deepEqual(
    [kept.status, kept.stdout],
    [0, "8 case-modes the base plans: 8 kept at head, 0 moved\n"],
    kept.stderr,
  );
});

test("a refusal's reason alone is no difference, an output without reasons beside one with them included; --reasons fails on a changed one", () => {
  const reasoned = (because) => ({ ...refused, refusal: { ...refused.refusal, because } });
  const base = output(record("a", refused), record("b", reasoned("a call's result")));
  const head = output(record("a", reasoned("(none named)")), record("b", reasoned("a fallback")));
  const plain = compare(base, head);
  assert.deepEqual(
    [plain.status, plain.stdout],
    [0, "0 of 2 cases differ, 0 fail\n"],
    plain.stderr,
  );
  const reasons = compare(base, head, "--reasons");
  assert.deepEqual(
    [reasons.status, reasons.stdout],
    [
      1,
      [
        `"a" [${ALL}]: refusal: because none → "(none named)"`,
        `"b" [${ALL}]: refusal: because "a call's result" → "a fallback"`,
        "2 of 2 cases differ, 2 fail",
        "",
      ].join("\n"),
    ],
    reasons.stderr,
  );
});

test("probe --compare-route exits 1 where something fails and 2 on outputs it does not read whole, which the comparison refuses", () => {
  const base = output(record("a", plan({ checks: [check(1, "integer")] })));
  const lost = compare(base, output(record("a", plan({}))));
  assert.equal(lost.status, 1, lost.stderr);
  const refused = compare(base, output(record("a", { ...plan({}), today: {} })));
  assert.equal(refused.status, 2, refused.stdout);
  assert.match(refused.stderr, /head, line 1, forward: a field today /);
  for (const [head, message] of [
    [output(record("a", plan({})), record("a", plan({}))), /head, line 2: the case "a" a second/],
    [output(record("a", plan({ checks: [check(1, "integer")], runs: [] }))), /--run's runs/],
    [output({ ...record("a", plan({})), workLimit: 0 }), /head, line 1: not a record/],
  ])
    assert.throws(
      () => compareRoute(base, head),
      (error) => error instanceof UnreadableOutput && message.test(error.message),
    );
});

test("an error beside a refusal in one output is listed where the other holds what stands beside its refusals too, and fails nothing (#7834)", () => {
  const head = output(record("a", { ...refused, shown: [error] }));
  for (const [shown, said] of [
    [
      { shown: [] },
      `"a" [${ALL}]: + diagnostic error TSV041 main.tease:3:1\n1 of 1 cases differ, 0 fail\n`,
    ],
    [{}, "0 of 1 cases differ, 0 fail\n"],
  ]) {
    const run = compare(output(record("a", { ...refused, ...shown })), head);
    assert.deepEqual([run.status, run.stdout], [0, said], run.stderr);
  }
});

test("probe --compare-route --pairs compares each pair's second case with its first in one output, a span moved by the pair's shift or not at all, a place's column so, and equal checks kept as far as any pairing allows", () => {
  const span = (line, offset, end) => ({ ...check(line, "string"), offset, end });
  const twin = (shift, moved) =>
    plan({
      diagnostics: [{ ...warning, at: `main.tease:2:${5 + shift}` }],
      checks: [check(1, "integer"), span(3, 20, 30 + shift), span(4, 40 + moved, 50 + moved)],
    });
  const at = (column) => ({
    ...refused,
    refusal: { ...refused.refusal, at: `main.tease:1:${column}` },
  });
  // (round 1's case: the first check's only fit is the second's unmoved partner, so first-fit loses one)
  const sorted = (...spans) => plan({ checks: spans.map(([offset, end]) => span(1, offset, end)) });
  // (the helper's first file is the pairs file, its second the one output)
  const compared = compare(
    JSON.stringify([
      ["plain-0", "plain-1", 4],
      ["plain-0", "plain-2", 4],
      ["refused-0", "refused-1", 4],
      ["sorted-0", "sorted-1", 4],
      ["plain-0", "absent"],
      ["absent", "missing"],
    ]),
    output(
      record("plain-0", twin(0, 0)),
      record("plain-1", twin(4, 4)),
      record("plain-2", twin(4, 3)),
      record("refused-0", at(9)),
      record("refused-1", at(13)),
      record("sorted-0", sorted([10, 20], [10, 24])),
      record("sorted-1", sorted([10, 24], [14, 24])),
    ),
    "--pairs",
  );
  assert.deepEqual(
    [compared.status, compared.stdout.split("\n")],
    [
      1,
      [
        `"plain-0" ~ "plain-2" [${ALL}]: - check main.tease:4 typeCheck string 'n' (40-50)`,
        `"plain-0" ~ "absent": only in the first`,
        `"absent" ~ "missing": in neither`,
        `"plain-0" ~ "plain-2" [${ALL}]: + check main.tease:4 typeCheck string 'n' (43-53)`,
        "3 of 6 pairs differ, 3 fail",
        "",
      ],
    ],
    compared.stderr,
  );
});

test("probe --compare-route --pairs with a twin's places pairs its checks across moved source by every field but the place, and fails on one dropped, added, misplaced, or changed in type or multiplicity, or at a place with no counterpart", () => {
  const checks = (...list) => plan({ checks: list.map(([line, type]) => check(line, type)) });
  const places = { places: { "main.tease:6": "main.tease:7", "main.tease:8": "main.tease:11" } };
  const twin = (name) => ["moved-0", name, places];
  const records = output(
    record("moved-0", checks([1, "integer"], [6, "integer"], [8, "string"])),
    record("moved-1", checks([1, "integer"], [7, "integer"], [11, "string"])),
    record("dropped", checks([1, "integer"], [7, "integer"])),
    record("added", checks([1, "integer"], [7, "integer"], [11, "string"], [7, "string"])),
    record("retyped", checks([1, "integer"], [7, "integer"], [11, "number"])),
    record("misplaced", checks([1, "integer"], [7, "integer"], [12, "string"])),
    record("twice", checks([1, "integer"], [7, "integer"], [7, "integer"], [11, "string"])),
    record("stray-0", checks([7, "integer"])),
    record("stray-1", checks([6, "integer"])),
  );
  const compared = compare(
    JSON.stringify([
      twin("moved-1"),
      ["moved-0", "moved-1"],
      twin("dropped"),
      twin("added"),
      twin("retyped"),
      twin("misplaced"),
      twin("twice"),
      ["stray-0", "stray-1", places],
    ]),
    records,
    "--pairs",
  );
  const lost8 = "- check main.tease:8 typeCheck string 'n' (80-83), none at main.tease:11";
  assert.deepEqual(
    [compared.status, compared.stdout.split("\n")],
    [
      1,
      [
        `"moved-0" ~ "moved-1" [${ALL}]: - check main.tease:6 typeCheck integer 'n' (60-63)`,
        `"moved-0" ~ "moved-1" [${ALL}]: - check main.tease:8 typeCheck string 'n' (80-83)`,
        `"moved-0" ~ "dropped" [${ALL}]: ${lost8}`,
        `"moved-0" ~ "added" [${ALL}]: + check main.tease:7 typeCheck string 'n' (70-73)`,
        `"moved-0" ~ "retyped" [${ALL}]: ${lost8}`,
        `"moved-0" ~ "retyped" [${ALL}]: + check main.tease:11 typeCheck number 'n' (110-113)`,
        `"moved-0" ~ "misplaced" [${ALL}]: ${lost8}`,
        `"moved-0" ~ "misplaced" [${ALL}]: + check main.tease:12 typeCheck string 'n' (120-123)`,
        `"moved-0" ~ "twice" [${ALL}]: + check main.tease:7 typeCheck integer 'n' (70-73)`,
        `"stray-0" ~ "stray-1" [${ALL}]: - check main.tease:7 typeCheck integer 'n' (70-73): no place in the second corresponds`,
        `"stray-0" ~ "stray-1" [${ALL}]: + check main.tease:6 typeCheck integer 'n' (60-63): no place in the first corresponds`,
        `"moved-0" ~ "moved-1" [${ALL}]: + check main.tease:7 typeCheck integer 'n' (70-73)`,
        `"moved-0" ~ "moved-1" [${ALL}]: + check main.tease:11 typeCheck string 'n' (110-113)`,
        "7 of 8 pairs differ, 7 fail",
        "",
      ],
    ],
    compared.stderr,
  );
  const twoToOne = { places: { "main.tease:6": "main.tease:7", "main.tease:8": "main.tease:7" } };
  assert.throws(
    () => comparePairs(JSON.stringify([["moved-0", "moved-1", twoToOne]]), records),
    UnreadableOutput,
  );
});

test("a record --route writes with host functions or a work limit reads in the comparison, the judge, their join and the matrix", () => {
  const withHost = (hostFunctions) => output({ ...record("host", plan({})), hostFunctions });
  const [base, head] = [withHost(["f"]), withHost(["f", "g"])];
  const compared = compareRoute(base, head);
  assert.equal(compared.failed, false);
  assert.match(compared.lines.join("\n"), /host functions \["f"\] → \["f","g"\]/u);
  const expected = JSON.stringify({ host: { plan: true } });
  assert.equal(judgeRoute(expected, head).failed, false);
  assert.equal(judgeJoined(expected, base, head).failed, false);
  const cases = JSON.stringify([{ name: "host", source: "exit\n", axes: { r: "x", c: "y" } }]);
  const fail = (message) => assert.fail(message);
  assert.equal(matrixOf("r:c", cases, head, fail)[2], "| x | P |");
  const stopped = { outcome: "errors", diagnostics: [error] };
  const limited = output({ ...record("host", stopped), workLimit: 100 });
  const changed = compareRoute(output(record("host", stopped)), limited);
  assert.equal(changed.failed, false);
  assert.match(changed.lines.join("\n"), /"host": work limit none → 100/u);
  assert.equal(judgeRoute(JSON.stringify({ host: { errors: ["TSV041"] } }), limited).failed, false);
});

test("runs played on paths are matched by input and path, so a forked run that differs from the base's fails, named with its path", () => {
  const onPaths = (forked) =>
    output(
      record(
        "a",
        plan({
          runs: ["restore", "fork"].map((continuation) => ({
            ...run(0),
            build: "debug",
            continuation,
            ...(continuation === "fork" ? forked : {}),
          })),
        }),
      ),
    );
  assert.equal(compareRoute(onPaths({}), onPaths({})).failed, false);
  assert.deepEqual(compareRoute(onPaths({}), onPaths({ status: "failed" })).lines, [
    `"a" [${ALL}]: run 0 (debug fork): status "halted" → "failed"`,
    "1 of 1 cases differ, 1 fail",
  ]);
  const forkOnly = output(
    record("a", plan({ runs: [{ ...run(0), build: "debug", continuation: "fork" }] })),
  );
  assert.deepEqual(compareRoute(onPaths({}), forkOnly).lines, [
    `"a" [${ALL}]: run 0 (debug restore): only in base`,
    "1 of 1 cases differ, 1 fail",
  ]);
});

test("probe --compare-route --pairs with two outputs compares each pair's first case in the base with its second in the head", () => {
  const folder = mkdtempSync(join(tmpdir(), "probe-pairs-"));
  try {
    const file = (name, text) => {
      writeFileSync(join(folder, name), text);
      return join(folder, name);
    };
    const pairs = file("pairs.json", JSON.stringify([["row", "twin"]]));
    const base = file("base.jsonl", output(record("row", plan({ checks: [check(1, "integer")] }))));
    const run = (head) =>
      spawnSync(
        process.execPath,
        [probe, "--compare-route", "--pairs", pairs, base, file("head.jsonl", head)],
        { encoding: "utf8" },
      );
    const same = run(output(record("twin", plan({ checks: [check(1, "integer")] }))));
    assert.deepEqual([same.status, same.stdout], [0, "0 of 1 pairs differ, 0 fail\n"], same.stderr);
    // (a twin that loses the row's check fails; the row's own name in the head is not read)
    const lost = run(
      output(record("row", plan({ checks: [check(1, "integer")] })), record("twin", plan({}))),
    );
    assert.equal(lost.status, 1, lost.stderr);
    assert.match(lost.stdout, /^"row" ~ "twin" \[[^\]]+\]: - check /mu);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
