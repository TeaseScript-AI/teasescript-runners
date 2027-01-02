import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import type { TypeCheckResult } from "../../../src/type-inference/backend.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { analyzeTypes } from "../../../src/type-inference/index.js";
import { toMonacoMarkers } from "../../../src/editor/monaco-mapping.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { NOT_WHOLE } from "../../helpers/type-core-route.js";
import { REFUSED_SENTENCE, refusedExpression } from "../../helpers/type-core/refused-marker.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import {
  OPTIONS,
  candidate,
  sited,
  inBothOrders,
  runWith,
} from "../../helpers/type-core/type-core-candidate-setup.js";

// The coarse core on its route: source, compile, plan, runtime.

test("the type analysis hears of each file it walks", () => {
  const request = coreRequest([
    { path: "main.tease", source: "let first = 1\nexit\n" },
    { path: "other.tease", source: "let other = 2\nexit\n" },
  ]);
  assert.ok(request !== null);
  const files: number[] = [];
  analyzeTypes({ ...request, onFile: (file) => files.push(file) });
  assert.deepEqual(files, [0, 1]);
});

test("a program outside the slice throws at its first construct outside it", () => {
  for (const [source, offset] of [
    // an expression outside the slice
    [`let total = 0\nlet c = ${refusedExpression()}\nexit\n`, 22],
    // a written list type as deep as the facts' walk (256 levels); an inferred one is the value depth's `TSC012`
    // (refused at its innermost list)
    [
      `let a: ${"list[".repeat(256)}integer${"]".repeat(256)} = []\nexit\n`,
      7 + 255 * "list[".length,
    ],
  ] as const) {
    assert.throws(
      () => candidate(source),
      (error) =>
        error instanceof CandidateOutsideSlice &&
        error.path === "main.tease" &&
        error.site.file === 0 &&
        error.site.start === offset,
      source,
    );
  }
});

test("the candidate's side outputs follow the flow graph's literal facts and the kept checks", () => {
  const source =
    'if true {\n  say "a"\n} else {\n  say "b"\n}\nrepeat 0 {\n  say "c"\n}\nrepeat 1 {\n  exit\n}\nsay "d"\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null);
  const checked: TypeCheckResult = CORE_BACKEND.analyze(request).checked;
  assert.deepEqual(
    [...checked.ways.paths].map(([statement, ways]) => [statement.span.start.offset, ...ways]),
    [
      [0, true, false],
      [41, false, true],
      [64, true, false],
    ],
  );
  assert.deepEqual(
    [...checked.unreachable]
      .map((statement) => `${statement.kind}@${statement.span.start.offset}`)
      .sort(),
    ["exitStatement@92", "sayStatement@31", "sayStatement@54", "sayStatement@84"],
  );
  // the kept checks the slice reaches: a known repeat count the runtime cannot count, a message's markup colour
  const large = candidate("let n = 9007199254740992\nrepeat n {}\nexit\n");
  assert.deepEqual(sited(large), ["error TSV011@32"]);
  assert.match(large.diagnostics[0]!.message, /Use a smaller count\.$/);
  assert.deepEqual(sited(candidate('say "[color=bad]x[/color]"\nexit\n')), ["error TSC008@4"]);
});

test("static errors keep their spans beside a checked host store (#1072)", () => {
  const source =
    'let n = toInteger("-2", default: 0)\nlet m: number = hostValue\nrepeat n {}\nsay toNumber("1,5")\nexit\n';
  const { diagnostics, plan } = inBothOrders(() => compileSource(source, OPTIONS));
  assert.equal(plan, null);
  const compiled = diagnostics.map(({ severity, code, span }) => [
    severity,
    code,
    span.start.offset,
    span.end.offset,
  ]);
  const at = (text: string, from = 0): readonly [number, number] => {
    const start = source.indexOf(text, from);
    return [start, start + text.length];
  };
  assert.deepEqual(compiled, [
    ["warning", "TSV041", ...at("hostValue")],
    ["error", "TSV011", ...at("n", source.indexOf("repeat"))],
    ["error", "TSV043", ...at('"1,5"')],
  ]);
  const messages = diagnostics.map((d) => d.message);
  assert.equal(
    messages[1],
    "A repeat count must be a whole number (integer) of at least 0, but this is -2. Check that it is at least 0 first.",
  );
  assert.match(
    messages[2]!,
    /^toNumber\(\.\.\.\) cannot convert text \(string\) "1,5" to a number/,
  );
  const valid = source.replace('"-2"', '"2"').replace('"1,5"', '"1.5"');
  const twin = compileSource(valid, OPTIONS);
  assert.ok(twin.plan);
  assert.deepEqual(runWith(twin.plan, 2.5), { status: "halted", failure: null, says: ["1.5"] });
  const host = valid.indexOf("hostValue");
  for (const bad of NOT_WHOLE.filter((value) => value !== 2.5))
    assert.deepEqual(runWith(twin.plan, bad), {
      status: "failed",
      failure: `TSR058@${host}:${host + "hostValue".length}`,
      says: [],
    });
});

test("an empty range warns and skips the body while a later host store still checks its value (#1072)", () => {
  const alone = "for i in 3..1 {\n  say i\n}\nexit\n";
  const empty = inBothOrders(() => compileSource(alone, OPTIONS));
  assert.deepEqual(sited(empty), ["warning TSV046@9"]);
  assert.equal(empty.diagnostics[0]!.span.end.offset, 13);
  assert.ok(empty.plan);
  assert.deepEqual(runWith(empty.plan, "bad"), { status: "halted", says: [], failure: null });
  const beside = `${alone.replace("exit\n", "")}let m: integer = hostValue\nsay "after"\nexit\n`;
  const compiled = inBothOrders(() => compileSource(beside, OPTIONS));
  assert.deepEqual(sited(compiled), [
    "warning TSV046@9",
    `warning TSV041@${beside.indexOf("hostValue")}`,
  ]);
  assert.equal(
    compiled.diagnostics[0]!.message,
    "This range contains no numbers, so the loop never runs: a range never counts down. Write '1..3' to count up.",
  );
  assert.ok(compiled.plan);
  const at = beside.indexOf("hostValue");
  for (const bad of NOT_WHOLE)
    assert.deepEqual(runWith(compiled.plan, bad), {
      status: "failed",
      says: [],
      failure: `TSR058@${at}:${at + "hostValue".length}`,
    });
  assert.deepEqual(runWith(compiled.plan, 2), { status: "halted", says: ["after"], failure: null });
  assert.deepEqual(
    toMonacoMarkers(compiled.diagnostics, { Error: 8, Warning: 4, Info: 2 }).map(
      (marker) => `${marker.code} ${marker.severity}`,
    ),
    ["TSV046 4", "TSV041 4"],
  );
});

test("the candidate's facts list every binding, read and value of the program with the core's types", () => {
  const request = coreRequest([
    {
      path: "main.tease",
      source: "let n: integer = 1\nlet xs = [1, 2.5]\nrepeat xs[0] {}\nexit\n",
    },
  ]);
  assert.ok(request !== null);
  const facts = CORE_BACKEND.analyze(request).facts();
  const at = (start: number, end: number) => ({ file: 0, start, end });
  assert.deepEqual(facts.bindings, [
    { site: at(0, 18), kind: "letStatement", name: "n", type: "integer" },
    // A3: the settled family of the elements
    { site: at(19, 36), kind: "letStatement", name: "xs", type: "list<number>" },
  ]);
  assert.deepEqual(facts.reads, [{ site: at(44, 46), name: "xs", binding: at(19, 36) }]);
  assert.deepEqual(
    facts.values.map((value) => [value.site.start, value.kind, value.type]),
    [
      [17, "numberLiteral", "integer"],
      [28, "listLiteral", "list<number>"],
      [29, "numberLiteral", "integer"],
      [32, "numberLiteral", "number"],
      [44, "identifier", "list<number>"],
      // F12: an element read takes the element's contract, the family of both
      [44, "indexExpression", "number"],
      [47, "numberLiteral", "integer"],
    ],
  );
  assert.deepEqual(
    [facts.functions, facts.speakers, facts.uncheckedProperties, facts.storage],
    [[], [], [], []],
  );

  // one level less than the walk: complete to the element kind
  const deep = coreRequest([
    { path: "main.tease", source: `let a = ${"[".repeat(255)}1${"]".repeat(255)}\nexit\n` },
  ]);
  assert.ok(deep !== null);
  assert.equal(
    CORE_BACKEND.analyze(deep).facts().bindings[0]!.type,
    `${"list<".repeat(255)}integer${">".repeat(255)}`,
  );

  // parentheses, nested element reads and a kind without parts keep their whole types
  const shapes = coreRequest([
    {
      path: "main.tease",
      source:
        "let a = (1)\nlet b = [(2)]\nlet c = [[[[3]]]][0]\nlet r: range = hostValue\nlet q: range = r\nexit\n",
    },
  ]);
  assert.ok(shapes !== null);
  const shaped = CORE_BACKEND.analyze(shapes);
  assert.deepEqual(sited({ diagnostics: shaped.checked.diagnostics.flat() }), [
    "warning TSV041@62",
  ]);
  const typed = shaped.facts();
  assert.deepEqual(
    typed.bindings.map((binding) => `${binding.name}: ${binding.type}`),
    ["a: integer", "b: list<integer>", "c: list<list<list<integer>>>", "r: range", "q: range"],
  );
  assert.deepEqual(
    typed.values
      .filter((value) =>
        ["parenthesizedExpression", "indexExpression", "identifier"].includes(value.kind),
      )
      .map((value) => `${value.site.start} ${value.kind} ${value.type}`),
    [
      "8 parenthesizedExpression integer",
      "21 parenthesizedExpression integer",
      "34 indexExpression list<list<list<integer>>>",
      "62 identifier unknown",
      "87 identifier range",
    ],
  );
});

test("the analysis stops with TSC012 where its capture meets the value depth, at the store whose contract passes it, and a deep program still plans (#1073, #6874)", () => {
  // (graph/251 of the corpus behind a store whose contract the capture finds first: the capture's second request leaves
  // the slice's depth at the store `a=b`, where the route now refuses, about 28 million units in, before the walk; the
  // lowering would have refused at `let b=foreign`'s read after the whole analysis, about 58 million. In the first mode
  // alone in CI: every mode is #1920's queue evidence)
  const source =
    'let n:integer=1\nn=hostValue\nlet typed:object={x:1}\nlet num:integer=1\nlet text:string="x"\nlet root={f:typed,g:num}\nlet foreign={f:hostValue,g:text}\nlet a=root\nlet b=foreign\nlet c=root\na.q=b\nif hostValue is integer {a=b}\nb=a\nb=a\nlet out={p:c}\nexit\n';
  const stopped = candidate(source);
  assert.equal(stopped.plan, null);
  assert.deepEqual(
    stopped.diagnostics.map(({ code, span }) => `${code}@${span.start.offset}`),
    [`TSC012@${source.indexOf("a=b}") + 2}`],
  );
  // (no refusal at a work count: the deep control, a type 64 lists deep, plans far past any proportional cap of its
  // size, in every mode, with `out` written or not: since #2801 no demand allowance of its own
  // stops a read, which in reverse order had stopped the analysis at its work allowance)
  const deep = `if hostValue is integer {}\nlet typed:${"list[".repeat(64)}integer${"]".repeat(64)}=hostValue\nlet out=typed\n${"out=typed\n".repeat(8)}out=hostValue\nexit\n`;
  const written = deep.replace(
    "let out=",
    `let out:${"list[".repeat(64)}integer${"]".repeat(64)}=`,
  );
  for (const mode of MODES)
    for (const source of [deep, written])
      assert.notEqual(inMode(mode, () => candidate(source)).plan, null, JSON.stringify(mode));
});

// The gate and the slice index judge an expression's parts in evaluation order, so a program's first refusal is at its
// first refused part.
test("a program's first refusal is at its first refused part: a unit's operand, an index's receiver, a list's first", () => {
  const refusal = (source: string): string | null => {
    try {
      candidate(source);
      return null;
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      return `${error.what} @${error.site.start}-${error.site.end}`;
    }
  };
  for (const source of [
    `let d = (${refusedExpression()}) s\nexit\n`,
    `let x = [${refusedExpression()}][${refusedExpression("b")}]\nexit\n`,
    `let x = [${refusedExpression()}, ${refusedExpression("b")}]\nexit\n`,
  ]) {
    const start = source.indexOf(refusedExpression());
    const site = `${start}-${start + refusedExpression().length}`;
    assert.equal(refusal(source), `${REFUSED_SENTENCE} @${site}`, source);
  }
  // (past the screen: a list of units plans, and a refusal of the answers follows the slice index's order, as long as
  // the route refuses this join, #6048)
  for (const list of ["[[m][0] s, [m][0] s]", "[[m][0] s, 1 s]"])
    assert.equal(refusal(`let m: integer = hostValue\nlet d = ${list}\nexit\n`), null, list);
  const joins = "let a = [{n: 1}]\nlet d = [a + a, (a + a)]\nexit\n";
  const at = joins.indexOf("a + a");
  const joined = refusal(joins);
  if (joined !== null)
    assert.equal(joined, `this join of lists of objects @${at}-${at + 5}`, joins);
});
