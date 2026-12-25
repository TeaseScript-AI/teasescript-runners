import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import type { TypeCheckResult } from "../../../src/type-inference/backend.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { checkedResult } from "../../../src/type-inference/core/check-result/check-result.js";
import { coreRecord } from "../../../src/type-inference/core/result.js";
import { analyzeTypes } from "../../../src/type-inference/index.js";
import { toMonacoMarkers } from "../../../src/editor/monaco-mapping.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { REFUSED_SENTENCE, refusedExpression } from "../../helpers/type-core/refused-marker.js";
import { inMode, MODES } from "../../helpers/type-core-oracles.js";
import {
  OPTIONS,
  candidate,
  sited,
  inBothOrders,
  inBothOrdersAs,
  runWith,
  checksOf,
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
    [`let a: integer${"[]".repeat(256)} = []\nexit\n`, 7],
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
  // the checks after the plan read them as they read the production default's: the same warnings
  assert.deepEqual(sited(candidate(source)), sited(compileSource(source, OPTIONS)));

  // the kept checks the slice reaches: a known repeat count the runtime cannot count, a message's markup colour
  const large = candidate("let n = 9007199254740992\nrepeat n {}\nexit\n");
  assert.deepEqual(sited(large), ["error TSV011@32"]);
  assert.match(large.diagnostics[0]!.message, /Use a smaller count\.$/);
  assert.deepEqual(sited(candidate('say "[color=bad]x[/color]"\nexit\n')), ["error TSC008@4"]);
});

/**
 * #1072: a check that owes the runtime nothing is a diagnostic of its own kind,
 * published in the core's record with its site alone and no obligation, its sentence composed from its rule, and read
 * alike by the record and the compiler: the record's every diagnostic is the compiler's, at the same span and severity,
 * with the sentence `coreMessage` gives it; a warning with a runtime check beside it keeps its obligation and its check.
 */
test("a check that owes the runtime nothing is published in the record and by the compiler alike, with no obligation (decision 3 on #1072)", () => {
  const source =
    'let n = toInteger("-2", default: 0)\nlet m: number = hostValue\nrepeat n {}\nsay toNumber("1,5")\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }], ["hostValue"]);
  assert.ok(request !== null);
  const { record, compiled } = inBothOrdersAs(
    () => ({
      record: coreRecord(checkedResult(analyseCore(request), request), ["main.tease"]),
      compiled: candidate(source),
    }),
    ({ record, compiled }) => ({
      record,
      compiled: compiled.diagnostics.map((d) => [
        d.severity,
        d.code,
        d.span.start.offset,
        d.span.end.offset,
      ]),
    }),
  )[1];
  const at = (text: string, from = 0): readonly [number, number] => {
    const start = source.indexOf(text, from);
    return [start, start + text.length];
  };
  assert.equal(record.outcome, "compile-error");
  assert.deepEqual(
    record.diagnostics.map((d) => [d.class, d.kind, d.site.offset, d.site.end, "obligation" in d]),
    [
      // (the analysis's own diagnostics first, then the checks that owe nothing, each in its source order)
      ["warning-runtime-check", "written-target", ...at("hostValue"), true],
      ["compile-error", "static", ...at("n", source.indexOf("repeat")), false],
      ["compile-error", "static", ...at('"1,5"'), false],
    ],
  );
  assert.deepEqual(
    record.runtimeChecks.map((check) => [
      check.kind,
      check.target,
      check.boundary === true,
      check.site.offset,
    ]),
    [
      ["copy-type", "m", false, source.indexOf("hostValue")],
      ["copy-type", "m", true, source.indexOf("hostValue")],
    ],
  );
  assert.deepEqual(compiled, [
    ["warning", "TSV041", ...at("hostValue")],
    ["error", "TSV011", ...at("n", source.indexOf("repeat"))],
    ["error", "TSV043", ...at('"1,5"')],
  ]);
  const messages = candidate(source).diagnostics.map((d) => d.message);
  assert.equal(
    messages[1],
    "A repeat count must be a whole number (integer) of at least 0, but this is -2. Check that it is at least 0 first.",
  );
  assert.match(
    messages[2]!,
    /^toNumber\(\.\.\.\) cannot convert text \(string\) "1,5" to a number/,
  );
});

/**
 * The seam's ordinary warning (decision 3 on #1072): a check that owes the runtime nothing but warns, here V30 §6's
 * written range that holds no number, is a warning in the record and the compiler alike, the outcome `warning` alone and
 * a runtime check's warning beside it the worse; it owes no check, so the plan's checks are the other warning's, and the
 * editor marks it a warning as any other.
 */
test("an ordinary warning owes no check: its record, its compile, its plan and its editor marker (decision 3 on #1072)", () => {
  const alone = "for i in 3..1 {\n  say i\n}\nexit\n";
  const request = coreRequest([{ path: "main.tease", source: alone }]);
  assert.ok(request !== null);
  const record = coreRecord(checkedResult(analyseCore(request), request), ["main.tease"]);
  assert.deepEqual(record, {
    outcome: "warning",
    diagnostics: [
      { class: "warning", kind: "static", site: { file: "main.tease", offset: 9, end: 13 } },
    ],
    runtimeChecks: [],
  });
  const beside = `${alone.replace("exit\n", "")}let m: integer = hostValue\nsay "after"\nexit\n`;
  const besideRequest = coreRequest([{ path: "main.tease", source: beside }]);
  assert.ok(besideRequest !== null);
  const both = coreRecord(checkedResult(analyseCore(besideRequest), besideRequest), ["main.tease"]);
  assert.equal(both.outcome, "warning-runtime-check");
  assert.deepEqual(
    both.runtimeChecks.map((check) => `${check.kind} ${check.target}`),
    ["copy-type m", "copy-type m"],
  );
  const compiled = inBothOrders(() => candidate(beside));
  assert.deepEqual(sited(compiled), [
    "warning TSV046@9",
    `warning TSV041@${beside.indexOf("hostValue")}`,
  ]);
  assert.equal(
    compiled.diagnostics[0]!.message,
    "This range contains no numbers, so the loop never runs: a range never counts down. Write '1..3' to count up.",
  );
  assert.deepEqual(checksOf(compiled.plan!), [
    `${beside.indexOf("let m")}:${beside.indexOf("\nsay")} integer`,
  ]);
  assert.deepEqual(runWith(compiled.plan!, 2), {
    status: "halted",
    says: ["after"],
    failure: null,
  });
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

test("a copy cycle that would put its objects ever deeper gets V30's errors or a refusal by name, a list past the value depth TSC012 at its variable, and a deep program still plans (#1073, #6874)", () => {
  // (graph/251 of the corpus: `b.g` is text where `a.g` is a number, so each copy between them is an error, V30 §12)
  const graph = (text: string): string =>
    `let n:integer=1\nn=hostValue\nlet typed:object={x:1}\nlet num:integer=1\nlet text${text}\nlet root={f:typed,g:num}\nlet foreign={f:hostValue,g:text}\nlet a=root\nlet b=foreign\nlet c=root\na.q=b\nif hostValue is integer {a=b}\nb=a\nb=a\nlet out={p:c}\nexit\n`;
  const errors = (source: string): string[] => {
    const { plan, diagnostics } = candidate(source);
    assert.equal(plan, null, source);
    return diagnostics
      .filter(({ severity }) => severity === DiagnosticSeverity.Error)
      .map(({ code, span }) => `${code}@${span.start.offset}`);
  };
  const wrong = graph(':string="x"');
  const [first, second] = [wrong.indexOf("\nb=a") + 3, wrong.lastIndexOf("\nb=a") + 3];
  assert.deepEqual(errors(wrong), [
    `TSV041@${wrong.indexOf("a=b}") + 2}`,
    `TSV041@${first}`,
    `TSV041@${second}`,
  ]);
  // (a number there lets the copies go round, each time a level deeper)
  assert.throws(
    () => candidate(graph(":integer=2")),
    (error) =>
      error instanceof CandidateOutsideSlice &&
      error.what === "a copy cycle that puts a tested part ever deeper",
  );
  const list = `let a=${"[".repeat(255)}1${"]".repeat(255)}\nlet b=[a]\nexit\n`;
  assert.deepEqual(errors(list), [`TSC012@${list.indexOf("b=")}`]);
  // (no refusal at a work count: the deep control, 169 syntax nodes, plans at about 1.4 million units, far past any
  // proportional cap of its size, in every mode, with `out` written or not: since #2801 no demand allowance of its own
  // stops a read, which in reverse order had stopped the analysis at its work allowance)
  const deep = `if hostValue is integer {}\nlet typed:integer${"[]".repeat(128)}=hostValue\nlet out=typed\n${"out=typed\n".repeat(8)}out=hostValue\nexit\n`;
  const written = deep.replace("let out=", `let out:integer${"[]".repeat(128)}=`);
  for (const mode of MODES)
    for (const source of [deep, written])
      assert.notEqual(inMode(mode, () => candidate(source)).plan, null, JSON.stringify(mode));
});

// The gate and the slice index judge an expression's parts in evaluation order, so a program's first refusal is at its
// first refused part: each pair refuses alike, or neither refuses, whatever a later slice admits.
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
  // (a marker's pair refuses at its first marker: neither side's walk of the marker can be lost unseen)
  const atMarker = (source: string): string => {
    const start = source.indexOf(refusedExpression());
    return `${REFUSED_SENTENCE} @${start}-${start + refusedExpression().length}`;
  };
  for (const [source, alike] of [
    [`let d = (${refusedExpression()}) s\nexit\n`, `let d = (${refusedExpression()})\nexit\n`],
    [
      `let x = [${refusedExpression()}][${refusedExpression("b")}]\nexit\n`,
      `let x = [${refusedExpression()}][0]\nexit\n`,
    ],
  ] as const) {
    assert.equal(refusal(source), atMarker(source), source);
    assert.equal(refusal(alike), atMarker(alike), alike);
  }
  for (const [source, alike] of [
    [
      "let m: integer = hostValue\nlet d = [[m][0] s, [m][0] s]\nexit\n",
      "let m: integer = hostValue\nlet d = [[m][0] s, 1 s]\nexit\n",
    ],
  ] as const)
    assert.equal(refusal(source), refusal(alike), source);
});
