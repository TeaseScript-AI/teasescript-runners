// #2486's solver oracle (`withMonotoneOracle`): it names a run that loses a kind, a reason or an unknown's word, and
// stays quiet on runs that only add.
import assert from "node:assert/strict";
import test from "node:test";

import { analyseCore, type Answers } from "../../../src/type-inference/core/answers.js";
import { withTestAllowance } from "../../../src/type-inference/core/budget.js";
import { withoutSharing } from "../../../src/type-inference/core/sharing.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { makeItem, REASON, type Item } from "../../../src/type-inference/core/items.js";
import { Solver, type Work } from "../../../src/type-inference/core/solver.js";
import { regressionCase } from "../../helpers/regression-case.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { itemScope } from "../../helpers/type-core-items.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import {
  judgeRun,
  unreasoned,
  withMonotoneOracle,
} from "../../helpers/type-core/type-core-monotone.js";

const unknown = (reasons: number, context: Item["context"] = null): Item =>
  makeItem("unknown", null, { reasons, context, cert: "pos" });
const integer = makeItem("integer");

test("the oracle names a lost kind, a lost reason and an unknown's word moved later", () => {
  const kinds = (violations: ReturnType<typeof judgeRun>): string[] =>
    violations.map((violation) => `${violation.kind} ${violation.tag}`);
  assert.deepEqual(kinds(judgeRun("m", [integer, unknown(4)], [integer])), ["kind lost unknown"]);
  assert.deepEqual(
    kinds(judgeRun("m", [unknown(REASON.deferred | REASON.external)], [unknown(4)])),
    ["reason lost unknown"],
  );
  assert.deepEqual(
    kinds(judgeRun("m", [unknown(5, "deferred-parameter")], [unknown(5, "unknown")])),
    ["unknown's word later unknown"],
  );
  // (an `integer` replaced by `number` widens and is kept; one lost with no `number` beside it is not)
  assert.deepEqual(judgeRun("m", [integer], [makeItem("number"), makeItem("string")]), []);
  assert.deepEqual(kinds(judgeRun("m", [integer], [makeItem("string")])), ["kind lost integer"]);
  // (the widened `number` keeps the integer's reasons: an external reason lost while another number stays is a loss)
  const external = makeItem("integer", null, { reasons: REASON.external });
  const opaque = makeItem("number", null, { reasons: REASON.opaque });
  assert.deepEqual(kinds(judgeRun("m", [external, opaque], [opaque])), ["reason lost integer"]);
  // (what only grows: a kind, a reason, a word earlier in the order or following a new reason)
  assert.deepEqual(
    judgeRun(
      "m",
      [unknown(1, "unknown")],
      [integer, unknown(5, "deferred-parameter"), makeItem("empty")],
    ),
    [],
  );
  assert.deepEqual(judgeRun("m", [unknown(4, "deferred-parameter")], [unknown(5, "unknown")]), []);
});

test("the oracle judges a known item's reasons' word as it judges an unknown's (r4-457)", () => {
  const list = (context: "unmodelled" | "unknown") =>
    makeItem("list", null, { reasons: REASON.external | REASON.opaque, context });
  // (reasons 3 give `unknown`: `unmodelled` beside them is a word a merge kept from reasons that no longer stand alone)
  assert.deepEqual(
    unreasoned("m", [list("unmodelled")]).map((violation) => violation.kind),
    ["word not its reasons'"],
  );
  assert.deepEqual(unreasoned("m", [list("unknown")]), []);
  assert.deepEqual(
    judgeRun("m", [list("unknown")], [list("unmodelled")]).map((violation) => violation.kind),
    [],
  );
  assert.deepEqual(
    judgeRun("m", [list("unmodelled")], [list("unknown")]).map((violation) => violation.kind),
    ["known word later"],
  );
  // (an acyclic demand's answer is memoised without a member run: the oracle judges it among the finished answers)
  const { record } = withMonotoneOracle(() => {
    const solver = new Solver(itemScope());
    solver.run(
      (function* (): Work<readonly Item[]> {
        return yield {
          key: "acyclic",
          kind: "value",
          file: 0,
          offset: 0,
          *make() {
            return [list("unmodelled")];
          },
        };
      })(),
    );
  });
  assert.equal(record.runs, 0);
  assert.equal(record.answers, 1);
  assert.deepEqual(
    record.first.map((violation) => [violation.kind, violation.key]),
    [["word not its reasons'", "acyclic"]],
  );
});

test("the oracle hears a component's runs, in both worklist orders", () => {
  // (a helper with two call sites, whose result a variable updates through one operation: a component of the variable's
  // contract and the operation, which settles)
  const source = [
    "global function passOn(value) {",
    "  return value",
    "}",
    "let a = passOn(1)",
    'let n = passOn(fromJson(askText("v?"), default: 0))',
    "n = n + 1",
    'say "${n}"',
    "exit",
    "",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request);
  for (const reversed of [false, true]) {
    const { record } = withMonotoneOracle((): void => void analyseCore(request), reversed);
    assert.ok(record.compared > 0, `runs compared (${reversed ? "reversed" : "canonical"})`);
    assert.equal(record.violations, 0, JSON.stringify(record.first));
  }
});

/** A variable set from a pass-through helper with two call sites and updated from itself (#2486's reproduction). */
const passThrough = (argument: string, update: string): string =>
  [
    "global function passOn(value) {",
    "  return value",
    "}",
    "let a = passOn(1)",
    `let n = passOn(${argument})`,
    update,
    'say "${n}"',
    "exit",
    "",
  ].join("\n");

/**
 * The converter's integer loader called with a variable as its default, in two functions that each add a parameter with
 * several call sites to their variable (#2486's reduction of a package's ring, where only an unknown's word moved).
 */
const loaderRing = (): string => {
  const update = (name: string, key: string): string =>
    [
      `function ${name}(count) {`,
      "  let p = 0",
      `  let saved: integer? = load "${key}", default: null`,
      "  if saved == null {",
      "    p = 0",
      "  } else {",
      `    p = loadWhole("${key}", p)`,
      "  }",
      "  if floor(count) >= 1 {",
      "    p += floor(count)",
      "  }",
      `  save p as "${key}"`,
      "}",
      `${name}(1)`,
      `${name}(randomInteger(1..3))`,
    ].join("\n");
  return [
    "global function passOn(value) {",
    "  return value",
    "}",
    "global function loadWhole(key, whenMissing = null) {",
    "  let value = load key, default: null",
    "  if value == null {",
    "    return whenMissing",
    "  }",
    "  return passOn(toInteger(value))",
    "}",
    update("punish", "k.punish"),
    update("reward", "k.reward"),
    "exit",
    "",
  ].join("\n");
};

const SETTLING: readonly (readonly [string, string])[] = [
  [
    "outside data",
    passThrough('fromJson(askText("v?"), default: 0)', "n = n + 1 + randomInteger(0..3)"),
  ],
  ["a constant", passThrough("0", "n = n + 1 + randomInteger(0..3)")],
  ["a typed load", passThrough('load "k", default: 0', "n = n + 1 + randomInteger(0..3)")],
  ["a compound update", passThrough("0", "n += randomInteger(0..4) + 1")],
  [
    "the update in a loop",
    passThrough("0", 'while askChoice("again?") {\n  n = n + 1 + randomInteger(0..3)\n}'),
  ],
  ["the loader's ring", loaderRing()],
];

test("a component of a pass-through helper's variable settles, its runs only growing (#2486)", () => {
  for (const [name, source] of SETTLING) {
    const request = coreRequest([{ path: "main.tease", source }]);
    assert.ok(request, name);
    for (const reversed of [false, true]) {
      let exhausted: ReturnType<typeof analyseCore>["budget"]["exhausted"] | "not run" = "not run";
      const { record } = withMonotoneOracle((): void => {
        exhausted = analyseCore(request).budget.exhausted;
      }, reversed);
      assert.equal(exhausted, null, `${name}: the analysis finishes inside its allowance`);
      assert.equal(record.violations, 0, `${name}: ${JSON.stringify(record.first)}`);
    }
  }
});

test("a type test hands an unknown's condition word to the kind it proves (#2486)", () => {
  const source = [
    "let n = 1",
    "function change { if hostFlag { n = hostValue } }",
    "if n is integer {",
    "  change()",
    "  let merged = [n, n].first",
    "  if merged is number {",
    "    repeat merged {}",
    "  }",
    "}",
    "exit",
    "",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }], ["hostValue", "hostFlag"]);
  assert.ok(request);
  const words = checkedResult(analyseCore(request), request).diagnostics.flatMap((d) =>
    d.class === "warning-runtime-check" && d.kind === "integer-use" ? [d.provenance.context] : [],
  );
  // (the repeat count's number came through a call that may change `n`: its sentence says so)
  assert.deepEqual(words, ["call"]);
});

test("a function returning text from a type test and an operation on outside data elsewhere is no compile error (#2486, #2493's measurement)", () => {
  const source = [
    "global function pass(value) {",
    "  return value",
    "}",
    "global function first(values) {",
    "  return values[0]",
    "}",
    "global function times(value, count) {",
    "  if count is number {",
    "    let whole = toInteger(count)",
    "    if value is string {",
    "      return value.repeat(whole)",
    "    }",
    "  }",
    "  return value * count",
    "}",
    "let x = first([3])",
    "let a = times(first([hostValue]), 2)",
    "let other = pass(7)",
    'say "${a} ${x} ${other}"',
    "exit",
    "",
  ].join("\n");
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request);
  const lineOf = (offset: number): number => source.slice(0, offset).split("\n").length;
  for (const mode of HELD_MODES) {
    const found = mode
      .run(() => checkedResult(analyseCore(request), request))
      .diagnostics.map((d) => `${d.code} ${d.class} ${lineOf(d.site.start)}`);
    // (V30 §17: a returned value of unknown type makes the result unknown; the product's warnings stay)
    assert.ok(
      !found.some((d) => d.endsWith(" compile-error 14")),
      `${mode.name}: ${found.join("; ")}`,
    );
    assert.ok(
      found.includes("TSV043 warning-runtime-check 14"),
      `${mode.name}: ${found.join("; ")}`,
    );
    assert.ok(
      found.includes("TSV042 warning-runtime-check 19"),
      `${mode.name}: ${found.join("; ")}`,
    );
  }
});

/**
 * #2765: a list an operator makes from an unknown whose reasons grow late (a helper with two call sites, a loaded value
 * that reaches one of them through a stored element) goes round a ring of copies through the `+` that holds it. Each
 * merge gives the list its reasons' word (r4-457), so the ring settles in every mode and order, and no answer holds a
 * word its reasons do not give.
 */
regressionCase(
  "a list made from an unknown whose reasons grow late settles round a ring of copies (#2765)",
  { pr: 2845, atBase: /a ring of copies through `\+`: the analysis settles in .+/ },
  () => {
    const files = [
      {
        path: "main.tease",
        source: [
          "global function itemFrom(values, position) {",
          "  return values[position]",
          "}",
          "global function asListPart(value) {",
          "  if value is list {",
          "    return value",
          "  }",
          "}",
          'if (askChoice 0: "Rounds", 1: "Labels") == 0 {',
          '  goto "rounds.tease"',
          "}",
          'goto "labels.tease"',
          "",
        ].join("\n"),
      },
      {
        path: "labels.tease",
        source: [
          "let labels = []",
          "while true {",
          '  labels = ["one", "two"] + asListPart(labels)',
          "}",
          "",
        ].join("\n"),
      },
      {
        path: "rounds.tease",
        source: [
          "let picked = []",
          "let marks = null",
          "function emptyMarks(entries): list[integer]? {",
          "}",
          "function infoOf(id, which) {",
          "  if id == 0 {",
          "    return marks",
          "  }",
          "}",
          "function partsOf(text) {",
          "  let parts = []",
          "  parts.add(text.substring(1))",
          "  return parts",
          "}",
          "function pickOne(entries, info) {",
          "  let chosen = 0",
          "  let current = null",
          "  let gathered = []",
          "  let entry = null",
          "  let waits = []",
          "  let result = [0, 0]",
          "  let until = 0",
          "  for n in info {",
          "    current = entries[n]",
          "    entry = partsOf(current)",
          "    gathered.addAll(asListPart(entry[2]))",
          "  }",
          '  say prose """',
          "    ${itemFrom(gathered, chosen - 1)}",
          '  """, instant',
          "  until = itemFrom(waits, chosen - 1)",
          "  result[1] = until",
          "  return result",
          "}",
          "function restore(level) {",
          '  marks = load "game.marks", default: null',
          "}",
          "marks = emptyMarks([])",
          "picked = pickOne(infoOf(0, 2), infoOf(0, 1))",
          "if picked[0] >= 0 {",
          "  marks[picked[0]] = picked[1]",
          "}",
          "",
        ].join("\n"),
      },
    ];
    const request = coreRequest(files);
    assert.ok(request);
    for (const shared of [true, false])
      for (const reversed of [false, true]) {
        const mode = `${reversed ? "reversed" : "forward"}${shared ? "" : ", unshared"}`;
        const analyse = (): Answers => withTestAllowance(300_000, () => analyseCore(request));
        const { result, record } = withMonotoneOracle(
          () => (shared ? analyse() : withoutSharing(analyse)),
          reversed,
        );
        assert.equal(
          result.budget.exhausted,
          null,
          `a ring of copies through \`+\`: the analysis settles in ${mode}`,
        );
        assert.deepEqual(record.first, [], mode);
      }
  },
);
