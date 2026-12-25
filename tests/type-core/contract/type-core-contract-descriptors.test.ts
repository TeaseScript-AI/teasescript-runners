import assert from "node:assert/strict";
import test from "node:test";

import { compileSourceWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan, TypePlan } from "../../../src/plan/model.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import {
  ContractDescriptors,
  type ContractReader,
} from "../../../src/type-inference/core/contract-descriptors.js";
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

/** What a place without a written type takes from outside: also a `null`, itself and in each part (V30 §12). */
const orNull = (type: TypePlan): TypePlan => ({ kind: "union", members: [type, { kind: "null" }] });
const listOrNull = (element: TypePlan): TypePlan => orNull({ kind: "list", element });
/** The elements that a list which may be `null` takes. */
function elementOf(type: TypePlan): TypePlan {
  const list = type.kind === "union" ? type.members[0]! : type;
  assert.ok(list.kind === "list" && list.element !== null);
  return list.element;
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
  const numbers = listOrNull(orNull({ kind: "integer" }));
  assert.deepEqual(a!.type, listOrNull(numbers));
  assert.equal(a!.type, b!.type, "a and b receive one contract: one descriptor");
  assert.deepEqual(c!.type, numbers);
  // (a part is a contract of its own: what `a`'s elements take is what `c` takes, and so are the integers below)
  assert.equal(elementOf(a!.type), c!.type);
  assert.equal(elementOf(elementOf(a!.type)), elementOf(c!.type));
  assert.ok(Object.isFrozen(a!.type), "a descriptor is immutable");
});

test("a copy's lazily decided level is checked with its whole contract (#1556)", () => {
  const source =
    'let a = {f: [[1]]}\nlet b = a\nsay "BEFORE"\nb.f = hostValue\nsay "AFTER"\nexit\n';
  // (what `b.f` receives: a copy of `a.f`, a list of lists of whole numbers, ADR 0021 1.3)
  const whole = listOrNull(listOrNull(orNull({ kind: "integer" })));
  for (const mode of HELD_MODES) {
    const { plan } = mode.run(() =>
      compileSourceWithBackend(source, { globals: GLOBALS }, CORE_BACKEND),
    );
    assert.deepEqual(checks(plan), [{ type: whole, place: "'b.f'" }], mode.name);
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

test("a store that nests a list in itself is an error there, as its depth was decided (V30 §12, #1646, #2720)", () => {
  // (each nests its lists without end, #1646; `[[1]]` decided how deep they go, so the list stored where it holds a
  // whole number is of another type)
  for (const source of [
    'let l=[[1]]\nl=[l]\nl=hostValue\nsay "AFTER"\nexit\n',
    "let a={f:[[1]]}\na.f=[a.f]\na.f=hostValue\nexit\n",
  ]) {
    const { plan, diagnostics } = compileSourceWithBackend(
      source,
      { globals: GLOBALS },
      CORE_BACKEND,
    );
    assert.equal(plan, null, source);
    assert.deepEqual(
      diagnostics.map((d) => `${d.span.start.line + 1} ${d.severity} ${d.code}`),
      ["2 error TSV041", "3 warning TSV041"],
      source,
    );
  }
});

test("a store that reads what nests without end is judged where it stands, and stops the run there (#1646, #6874)", () => {
  // (found on main by #1652's generated family, 57 of its first 1,300 seeds: `a.q=[a]` nests the lists below `a.q`
  // without end, which the store `a=a.q` once followed past the depth; the walk knows `a` as each line leaves it, so
  // the first run reads a property that the empty object lacks)
  const { plan, diagnostics } = compileSourceWithBackend(
    "let a={}\na=a.q\na.q=[a]\na.f=hostValue\nexit\n",
    { globals: GLOBALS },
    CORE_BACKEND,
  );
  assert.ok(plan !== null);
  assert.ok(diagnostics.some(({ code, span }) => code === "TSV043" && span.start.offset === 11));
  const run = runGlobals(plan, { hostValue: 1 });
  assert.deepEqual([run.failure, run.said], ["TSR017@11:14", []]);
});
