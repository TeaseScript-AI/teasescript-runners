import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan, TypePlan } from "../../../src/plan/model.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { storeContracts } from "../../../src/type-inference/core/check-result/check-result.js";
import {
  ContractDescriptors,
  type ContractReader,
} from "../../../src/type-inference/core/contract-descriptors.js";
import { createSerializableList as list } from "../../../src/runtime/values/serializable-values.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { runGlobals } from "../../helpers/type-core-route.js";

/*
 * The contract proof/descriptor service (#1526 phase A): a store's required contract is one descriptor per
 * distinct contract, shared by reference whatever the receiving place's name; built on a task stack; and a level whose
 * proof a stop cut is lost, never complete or open.
 */

const GLOBALS = ["hostValue", "hostOther"];

/** The type checks of a plan's instructions, in order. */
function checks(plan: InstructionPlan | null): { type: TypePlan; place: string }[] {
  return (plan?.instructions ?? []).flatMap((instruction) =>
    "typeCheck" in instruction && instruction.typeCheck !== undefined
      ? [instruction.typeCheck]
      : [],
  );
}

test("equal contracts are one descriptor, whatever place receives them", () => {
  const source =
    "let a = [[1]]\nlet b = [[2]]\nlet c = [3]\na = hostValue\nb = hostValue\nc = hostValue\nexit\n";
  const { plan } = compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND);
  const [a, b, c] = checks(plan);
  assert.deepEqual(
    [a?.place, b?.place, c?.place],
    ["'a'", "'b'", "'c'"],
    "each store names its own place",
  );
  const nested = { kind: "list", element: { kind: "list", element: { kind: "integer" } } };
  assert.deepEqual(a!.type, nested);
  assert.equal(a!.type, b!.type, "a and b receive one contract: one descriptor");
  assert.deepEqual(c!.type, { kind: "list", element: { kind: "integer" } });
  assert.notEqual(c!.type, a!.type);
  // (a part is a contract of its own: the integer below `a`'s lists is `c`'s element)
  assert.ok(a!.type.kind === "list" && a!.type.element?.kind === "list");
  assert.ok(c!.type.kind === "list");
  assert.equal(a!.type.element.element, c!.type.element);
  assert.ok(Object.isFrozen(a!.type), "a descriptor is immutable");
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
  const results = [...storeContracts(analyseCore(request), request).values()];
  assert.deepEqual(
    results.map((result) => result.state),
    ["complete", "complete", "complete"],
  );
  const [first, second] = results;
  assert.ok(first?.state === "complete" && second?.state === "complete");
  assert.equal(first.ref, second.ref);
});

test("a copy's lazily decided level is complete with its whole contract (#1556)", () => {
  const source =
    'let a = {f: [[1]]}\nlet b = a\nsay "BEFORE"\nb.f = hostValue\nsay "AFTER"\nexit\n';
  const request = coreRequest([{ path: "main.tease", source }], GLOBALS)!;
  const site = `0:${source.indexOf("b.f")}:${source.indexOf("\nsay", source.indexOf("b.f"))}`;
  // (what `b.f` receives: a copy of `a.f`, a list of lists of whole numbers, ADR 0021 1.3)
  const whole = { kind: "list", element: { kind: "list", element: { kind: "integer" } } };
  for (const mode of HELD_MODES) {
    const natural = mode.run(() => storeContracts(analyseCore(request), request)).get(site);
    assert.ok(natural?.state === "complete", `${mode.name}: unstopped, the contract is complete`);
    assert.deepEqual(natural.ref, whole);
  }
});

test("a contract deeper than the native stack is assembled on the task stack", () => {
  // (a synthetic reader: an object whose one property is an object, `depth` levels deep, an integer at the bottom)
  const depth = 10_000;
  const reader: ContractReader = {
    level: (_place, path) =>
      path.length < depth
        ? { by: "decided", tags: ["object"], inherited: false, unfinished: false }
        : { by: "decided", tags: ["integer"], inherited: false, unfinished: false },
    properties: () => new Set(["p"]),
  };
  const descriptors = new ContractDescriptors<null>(
    reader,
    () => ({ elements: null, field: () => null, order: (names) => [...names] }),
    1,
    Number.POSITIVE_INFINITY,
  );
  const result = descriptors.result(0, [], null, () => assert.fail("no level is too deep"));
  assert.ok(result.state === "complete");
  let levels = 0;
  let at: TypePlan = result.ref;
  for (; at.kind === "object"; levels += 1) {
    assert.equal(at.properties.length, 1);
    assert.equal(at.properties[0]!.name, "p");
    at = at.properties[0]!.type;
  }
  assert.equal(levels, depth);
  assert.deepEqual(at, { kind: "integer" });
});

test("no store asks again what one before it asked, whatever part of the contract its literal needs", () => {
  // (many sparse stores into one wide object asked every field each time, past the work allowance, #7071; a synthetic
  // reader of an object with three fields, each an object of one number)
  const names = new Set(["p0", "p1", "p2"]);
  const asked: string[] = [];
  const reader: ContractReader = {
    level: (_place, path) => {
      asked.push(path.join("."));
      const tag = path.length < 2 ? "object" : "integer";
      return { by: "decided", tags: [tag], inherited: false, unfinished: false };
    },
    properties: (_place, path) => (path.length === 0 ? names : new Set(["n"])),
  };
  // (a store's literal, as the one field it writes with a part)
  const descriptors = new ContractDescriptors<string | null>(
    reader,
    (kept) => ({
      elements: null,
      field: () => null,
      order: (found) => [...found],
      written: kept === null ? null : { parted: new Set([kept]) },
    }),
    1,
  );
  for (const kept of ["p0", "p0", "p1", "p0"])
    descriptors.result(0, [], kept, () => assert.fail("no level is too deep"));
  assert.deepEqual(
    asked.filter((path, index) => asked.indexOf(path) !== index),
    [],
  );
});

test("a written contract deeper than the native stack is one node, made on an explicit stack", () => {
  // (a list of lists `depth` deep with a whole number at the bottom, built and read without recursion)
  const depth = 12_000;
  const build = (): TypePlan => {
    let plan: TypePlan = { kind: "integer" };
    for (let level = 0; level < depth; level += 1) plan = { kind: "list", element: plan };
    return plan;
  };
  const descriptors = new ContractDescriptors<null>(
    { level: () => assert.fail("a written term reads no level"), properties: () => new Set() },
    () => ({ elements: null, field: () => null, order: (names) => [...names] }),
    1,
  );
  const first = descriptors.written(build(), 0, []);
  const second = descriptors.written(build(), 1, []);
  assert.ok(first.state === "complete" && second.state === "complete");
  assert.equal(first.ref, second.ref, "an equal written contract is the same node");
  let levels = 0;
  let at: TypePlan | null = first.ref;
  for (; at?.kind === "list"; levels += 1) {
    assert.ok(Object.isFrozen(at));
    at = at.element;
  }
  assert.equal(levels, depth);
  assert.deepEqual(at, { kind: "integer" });
});

test("lists that hold themselves compile under the nesting cut, warned and checked when the script runs (#1646, #2764)", () => {
  // (each nests its lists without end, #1646. The nesting cut (#2764) knows `l`, and `a.f`, two levels deep (`[[1]]`'s),
  // so the store of `[l]` meets a level the compiler cannot know: the analysis's three warnings, and a check at each
  // store, of which the one at `[l]` fails whatever the host gives, as the warning says it may. Today's checker gives a
  // TSV041 error at `[l]` instead: a compile error the new analysis does not give, #2720)
  for (const [source, place, at] of [
    ['let l=[[1]]\nl=[l]\nl=hostValue\nsay "AFTER"\nexit\n', "'l'", 14],
    ["let a={f:[[1]]}\na.f=[a.f]\na.f=hostValue\nexit\n", "'a.f'", 20],
  ] as const) {
    const { plan, diagnostics } = compileSourceWithBackend(
      source,
      { globals: GLOBALS },
      CORE_BACKEND,
    );
    assert.ok(plan !== null, source);
    assert.deepEqual(
      diagnostics.map((d) => `${d.span.start.line + 1} ${d.severity} ${d.code}`),
      ["2 warning TSV041", "2 warning TSV041", "3 warning TSV041"],
      source,
    );
    assert.deepEqual(
      planCheckList(plan).map(({ line, type, place: checked }) => ({ line, type, place: checked })),
      [
        { line: 2, type: "list<list<integer>>", place },
        { line: 3, type: "list<list<integer>>", place },
      ],
      source,
    );
    for (const host of [list([list([list([1])])]), "s"]) {
      const run = runGlobals(plan, { hostValue: host });
      assert.equal(run.failure?.startsWith(`TSR058@${at}:`), true, `${source}: ${run.failure}`);
      assert.deepEqual(run.said, [], source);
    }
  }
});

test("a store whose contract's lists nest past the slice's depth stops at the value depth with TSC012 (#1646, #6874)", () => {
  // (found on main by #1652's generated family, 57 of its first 1,300 seeds: `a.q=[a]` nests the lists below `a.q`
  // without end, and the lowering's walk of the store `a=a.q` threw past the slice's depth from its own `levelWalk`,
  // failing the compile; it now stops at that store's value, as its depth cut below an object or a collection does)
  const { plan, diagnostics } = compileSourceWithBackend(
    "let a={}\na=a.q\na.q=[a]\na.f=hostValue\nexit\n",
    { globals: GLOBALS },
    CORE_BACKEND,
  );
  assert.equal(plan, null);
  assert.deepEqual(
    diagnostics.map(({ code, span }) => `${code}@${span.start.offset}`),
    ["TSC012@11"],
  );
});
