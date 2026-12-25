// pins: one capture total | line /^\s*assert\.equal\(budget\.total,/u
import assert from "node:assert/strict";
import test from "node:test";

import { compileSource, compileSourceWithBackend } from "../../../src/compiler.js";
import { createSerializableList } from "../../../src/runtime/values/serializable-values.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CandidateOutsideSlice, CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { storeContracts } from "../../../src/type-inference/core/check-result/check-result.js";
import { outsideSyntax } from "../../../src/type-inference/core/slice-syntax.js";
import type { SourceSite } from "../../../src/type-inference/graph.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import {
  capturedWithin,
  planChecks,
  storeRunProblems,
  type Span,
} from "../../helpers/type-core/stop/type-core-contract-knowledge.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { NOT_WHOLE, hostValuesBut } from "../../helpers/type-core-route.js";

/*
 * The contracts of stable admission (#1526 phase B; #1556): once admission settled, before the walk, the
 * contract of each store owing a check is captured while the solver still runs.
 */

const GLOBALS = ["hostValue", "hostOther"];
const spanOf = (source: string, text: string): Span => {
  const start = source.indexOf(text);
  return { start, end: start + text.length };
};

test("the candidate route's decline and the capture's skip read one syntax rule", () => {
  // (whether a program is inside the slice's syntax is the slice's: the route declines before its analysis exactly where
  // the capture requests nothing, at the same construct; `true`: a form the slice takes, `false`: one it may not take yet)
  const programs: readonly (readonly [string, boolean])[] = [
    ['let a = {f: [[1]]}\nlet b = a\nb.f = hostValue\nsay "AFTER"\nexit\n', true],
    ['let a = {f: [[1]], g: ["s"]}\nlet b = a\nb = hostValue\nexit\n', true],
    // (a type test, every comparison and a compound assignment are inside since #2688, an element's since #3706)
    [
      'let a = {f: [[1]]}\nlet b = a\nif hostValue is integer {say "x"}\nb.f = hostValue\nexit\n',
      true,
    ],
    ['let a = {f: [[1]]}\nlet b = a\nif hostValue < 1 {say "x"}\nb.f = hostValue\nexit\n', true],
    // (a type test's operand walked, its written type the slice's)
    [
      'let a = {f: [[1]]}\nlet b = a\nif (hostValue < 1) is boolean {say "x"}\nb.f = hostValue\nexit\n',
      true,
    ],
    // (a type test's union of V30's scalar names but `number`, or `object`, is inside since #3965, others outside)
    [
      'let a = {f: [[1]]}\nlet b = a\nif hostValue is integer | string {say "x"}\nb.f = hostValue\nexit\n',
      true,
    ],
    [
      'let a = {f: [[1]]}\nlet b = a\nif hostValue is integer | range {say "x"}\nb.f = hostValue\nexit\n',
      false,
    ],
    ['let a = {f: [[1]]}\nlet b = a\nif hostValue < null {say "x"}\nb.f = hostValue\nexit\n', true],
    // (a member of a literal that is no object is outside by its shape; an object literal's member, an index and a
    // method stay inside)
    ["let a = {f: [[1]]}\nlet b = a\nsay [1].first\nb.f = hostValue\nexit\n", false],
    ['let a = {f: [[1]]}\nlet b = a\nsay ("ab").length\nb.f = hostValue\nexit\n', false],
    ["let a = {f: [[1]]}\nlet b = a\nsay {g: 1}.g\nb.f = hostValue\nexit\n", true],
    ["let a = {f: [[1]]}\nlet b = a\nsay [1][0]\nb.f = hostValue\nexit\n", true],
    ['let a = {f: [[1]]}\nlet b = a\nsay ["a"].join(",")\nb.f = hostValue\nexit\n', true],
    ['let a = {f: [[1]]}\nlet b = a\nb.f = hostValue\nsay "${hostOther}"\nexit\n', true],
    ["let n = 1\nn += hostOther\nlet a = {f: [[1]]}\nlet b = a\nb.f = hostValue\nexit\n", true],
    [
      "let xs = [1]\nxs[0] += hostOther\nlet a = {f: [[1]]}\nlet b = a\nb.f = hostValue\nexit\n",
      true,
    ],
  ];
  for (const [source, inside] of programs) {
    const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
    const outside = outsideSyntax(request.files, new Set(GLOBALS));
    if (inside) assert.equal(outside, null, source);
    let declined: CandidateOutsideSlice | null = null;
    try {
      compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND);
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      declined = error;
    }
    if (outside !== null) {
      assert.equal(declined?.what, outside.what, source);
      assert.equal(declined.site.start, outside.span.start.offset, source);
    }
    // (every program here owes a store's check: captured inside the syntax, nothing outside)
    assert.equal(analyseCore(request).contracts.length > 0, outside === null, source);
  }
});

test("the capture ends at the first store whose contract leaves the slice's depth", () => {
  // (a cyclic store between two stores of host data: the first contract deeper than the slice follows takes the program
  // out of the slice, so the contract before it is captured and none after it, and the analysis runs to its end)
  const source =
    "let s=[1]\ns=hostValue\nlet a={}\na=a.q\na.q=[a]\na.f=hostValue\nlet t=[1]\nt=hostValue\nexit\n";
  const left: string[] = [];
  // (recorded and passed over, where the candidate route refuses the program there)
  const leftSlice = ({ start, end }: SourceSite): never => {
    left.push(source.slice(start, end));
    // EVIDENCE: the analysis goes on past a callback that returns, as this test asserts below.
    return undefined as never;
  };
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
  const { budget, contracts } = HELD_MODES[0]!.run(() => analyseCore({ ...request, leftSlice }));
  assert.equal(budget.exhausted, null);
  assert.equal(budget.stoppedIn, null);
  assert.deepEqual(
    contracts.map(({ site }) => source.slice(site.start, site.end)),
    ["hostValue"],
  );
  assert.equal(contracts[0]!.site.start, source.indexOf("hostValue"));
  assert.deepEqual(left, ["a.q"]);
  // (the exact total of this construction's analysis, a regression oracle: a change that moves it states in its pull
  // request the units it adds or removes)
  assert.equal(budget.total, 9_579_900);
});

test("each analysis's captured contracts are its own final pass's", () => {
  // (a store A6 rejects starts a second pass: the contracts are that pass's)
  const sources = [
    'let a = {f: [[1]]}\nlet b = a\nb.f = hostValue\nb.f = [["s"]]\nsay "AFTER"\nexit\n',
    'let xs = [1]\nxs = hostValue\nsay "AFTER"\nexit\n',
  ];
  for (const source of sources) {
    const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
    const answers = analyseCore(request);
    const lowered = [...storeContracts(answers, request).values()];
    assert.equal(answers.contracts.length, 1, source);
    const result = answers.contracts[0]?.result;
    assert.ok(result?.state === "complete" && lowered[0]?.state === "complete", source);
    assert.equal(result.epoch, answers.epoch, source);
    assert.deepEqual(result.ref, lowered[0].ref, source);
  }
});

test("a store through a chain of copies is captured with its whole contract (#1526)", () => {
  const storeText = "w2.entry.shell.entry.f=hostValue";
  const source = `let root={f:[[1]], extra:42}\nlet w0={entry:root}\nlet w1={shell:w0}\nlet w2={entry:w1}\nlet old=w2.entry.shell.entry\nsay "BEFORE"\n${storeText}\nsay "AFTER"\nexit\n`;
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
  for (const mode of HELD_MODES) {
    const [captured] = capturedWithin(
      mode.run(() => analyseCore(request)),
      spanOf(source, storeText),
    );
    assert.ok(captured?.result.state === "complete", mode.name);
    // (a list of lists of whole numbers, what `root.f` holds)
    assert.deepEqual(captured.result.ref, {
      kind: "list",
      element: { kind: "list", element: { kind: "integer" } },
    });
  }
});

const storeText = "b = {a: hostOther, z: hostValue}";
const source = `let a = {z: [[1]], a: ["s"]}\nlet b = a\nsay "BEFORE"\n${storeText}\nsay "AFTER"\nexit\n`;
const store = spanOf(source, storeText);

test("the captured contract of both host fields reaches the same store in the plan", () => {
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
  for (const mode of HELD_MODES) {
    const [captured] = capturedWithin(
      mode.run(() => analyseCore(request)),
      store,
    );
    assert.ok(captured?.result.state === "complete", mode.name);
    const plan = mode.run(
      () => compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND).plan,
    );
    assert.deepEqual(planChecks(plan), [captured.result.ref], mode.name);
  }
});

test("a whole stored object literal checks both independent host values before the next effect", () => {
  const L = (...items: Parameters<typeof createSerializableList>[0]) =>
    createSerializableList(items);
  for (const mode of HELD_MODES) {
    const { plan, diagnostics } = mode.run(() => compileSource(source, { globals: GLOBALS }));
    assert.ok(plan, mode.name);
    assert.deepEqual(
      diagnostics.map((d) => [d.severity, d.code, d.span.start.offset, d.span.end.offset]),
      ["hostOther", "hostValue"].map((name) => [
        "warning",
        "TSV041",
        source.indexOf(name),
        source.indexOf(name) + name.length,
      ]),
      mode.name,
    );
    // (a fitting value reaches AFTER; every other kind, for a host value or an element, fails at the store, after BEFORE)
    assert.deepEqual(
      storeRunProblems(
        plan,
        store,
        [{ hostValue: L(L(2)), hostOther: L("t") }],
        [
          ...hostValuesBut("list").flatMap((wrong) => [
            { hostValue: wrong, hostOther: L("t") },
            { hostValue: L(wrong), hostOther: L("t") },
            { hostValue: L(L(2)), hostOther: wrong },
          ]),
          ...NOT_WHOLE.map((wrong) => ({ hostValue: L(L(wrong)), hostOther: L("t") })),
          ...hostValuesBut("string").map((wrong) => ({ hostValue: L(L(2)), hostOther: L(wrong) })),
        ],
      ),
      [],
      mode.name,
    );
  }
});

test("a genuinely open part stays open past the capture", () => {
  for (const [name, source] of [
    ["host element", 'let a = {f: [hostOther]}\nlet b = a\nb.f = hostValue\nsay "AFTER"\nexit\n'],
    ["empty list", 'let a = {f: []}\nlet b = a\nb.f = hostValue\nsay "AFTER"\nexit\n'],
  ] as const) {
    const store = spanOf(source, "b.f = hostValue");
    const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
    const natural = capturedWithin(analyseCore(request), store)[0]?.result;
    assert.ok(natural?.state === "complete", name);
    assert.deepEqual(natural.ref, { kind: "list", element: null });
  }
});
