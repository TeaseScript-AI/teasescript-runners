// A store of outside data as admission's decisions class it (#2727, `admission/outside-stores.ts`): an operation over
// host data itself (P) keeps its place's decided kind and owes its check; the others keep the base's answer (B), a
// written place's and a defaulted argument's by their own rules. Generated over the stored value's making × the stored
// base × a type test × the place. What else brings a kind from outside is the walk's to judge.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSourceWithBackend } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { type SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { CandidateOutsideSlice, coreOutcome } from "../../src/type-inference/core/backend.js";
import type { TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OPTIONS = { globals: ["hostValue"] };
// (the candidate route past its syntax check alone, unlike the research route's `"past"`)
const ROUTE: TypeAnalysisBackend = { name: "core", analyze: (request) => coreOutcome(request) };
// (past the answers' refusals too, to run a P or B source the slice's operand refusal stops)
const PAST: TypeAnalysisBackend = {
  name: "core",
  analyze: (request) => coreOutcome(request, "past"),
};
const VALUES: readonly SerializableRuntimeValue[] = [2, 2.5, "x", null];

const PLACE_NAMES = [
  "variable",
  "property",
  "object",
  "element",
  "parameter",
  "result",
  "later",
  "writtenVariable",
  "writtenElement",
  "writtenParameter",
  "writtenResult",
] as const;
type Place = (typeof PLACE_NAMES)[number];
const MAKING_NAMES = [
  "operation",
  "nested",
  "copy",
  "read",
  "fallback",
  "element",
  "literal",
  "method",
  "get",
  "call",
  "nonwhole",
] as const;
type Making = (typeof MAKING_NAMES)[number];
const BASE_NAMES = ["marked", "number", "integer"] as const;
type Base = (typeof BASE_NAMES)[number];
type Proof = "none" | "before" | "after";
type Class = "P" | "B";

/** Each place: the lines before the store, the place as a store's target (`null`: a return), and the lines after. */
const PLACES: Record<Place, { pre: string; target: string | null; post: string }> = {
  variable: { pre: "let n = 1\n", target: "n", post: 'say "${n}"\n' },
  property: { pre: "let o = {a: 1}\n", target: "o.a", post: 'say "${o.a}"\n' },
  // (a whole object stored with the value as its property: a store above the property's key)
  object: { pre: "let o = {a: 1}\n", target: "o.a", post: 'say "${o.a}"\n' },
  element: { pre: "let xs = [1]\n", target: "xs[0]", post: 'say "${xs[0]}"\n' },
  parameter: { pre: "function f(p) {\n", target: "p", post: '  say "${p}"\n}\nf(1)\n' },
  // (the result read by no store: a store of a call's result has a call's own making)
  result: {
    pre: "function f(c) {\n  if c {\n    return 1\n  }\n",
    target: null,
    post: '  return 0\n}\nif f(false) > 0 {\n  say "positive"\n}\n',
  },
  // (decided by its later whole number: `let m = …` then `m = 2`)
  later: { pre: "", target: "m", post: 'say "after"\nm = 2\nsay "${m}"\n' },
  // (a written type: each store is checked against it, as before)
  writtenVariable: { pre: "let n: integer = 1\n", target: "n", post: 'say "${n}"\n' },
  writtenElement: { pre: "let xs: integer[] = [1]\n", target: "xs[0]", post: 'say "${xs[0]}"\n' },
  writtenParameter: {
    pre: "function f(p: integer) {\n",
    target: "p",
    post: '  say "${p}"\n}\nf(1)\n',
  },
  writtenResult: {
    pre: "function f(c): integer {\n  if c {\n    return 1\n  }\n",
    target: null,
    post: '  return 0\n}\nif f(false) > 0 {\n  say "positive"\n}\n',
  },
};
const BASES: Record<Base, string> = { marked: "hostValue", number: "2.5", integer: "2" };

/** An operation of the place's read `read` and the base `v`: `read - v`, or `v / 7`. */
const operation = (read: string, v: string, operator: "-" | "/") =>
  operator === "-" ? `${read} - ${v}` : `${v} / 7`;
/** Each making: the lines before the store and the stored value. */
const MAKINGS: Record<
  Making,
  (read: string, v: string, operator: "-" | "/") => readonly [readonly string[], string]
> = {
  operation: (r, v, o) => [[], operation(r, v, o)],
  nested: (r, v, o) => [[], `(${operation(r, v, o)}) + 1`],
  copy: (r, v, o) => [[`let k = ${operation(r, v, o)}`], "k"],
  read: (_, v) => [[], v],
  fallback: (_, v) => [[], `${v} otherwise 1`],
  element: (r, v, o) => [[], `[${operation(r, v, o)}][0]`],
  literal: (r, v, o) => [[], `{a: ${operation(r, v, o)}}.a`],
  // (a receiver's method with the host value as its argument: no operation over host data itself)
  method: (r, v, o) => [[], `[${operation(r, v, o)}].removeAt(${v === "hostValue" ? v : 0})`],
  get: (r, v, o) => [[], `[${operation(r, v, o)}].get(0, default: 1)`],
  call: (r) => [[], `g(${r})`],
  // (a non-whole number of the program's beside host data)
  nonwhole: (_, v) => [[], `${v} - 0.5`],
};

interface Row {
  readonly name: string;
  readonly place: Place;
  readonly making: Making;
  readonly source: string;
  readonly expected: Class;
}

/**
 * The class each row asserts, by what makes the stored value: no marked kind but through host data in an operation (an
 * unmarked base, host data read whole or as a fallback's side, an external unknown) is B; a type test before the store
 * proves the kinds the program's own (B), but not inside a function it calls; an operation over host data itself is P,
 * but not as a property of a whole object stored. Any other making of a marked kind is of neither class (`null`).
 */
function classOf(place: Place, making: Making, base: Base, proof: Proof): Class | null {
  // (a written place's stores are checked against its type, as before, ADR 0021 rule 1.7: none decides it)
  if (place.startsWith("written")) return "B";
  if (base !== "marked" || making === "read" || making === "fallback") return "B";
  if (proof === "before" && making !== "call") return "B";
  // (a whole object's store is above its property's key, whatever makes the property's value)
  return making === "operation" && place !== "object" ? "P" : null;
}

function rows(): Row[] {
  const out: Row[] = [];
  for (const place of PLACE_NAMES)
    for (const making of MAKING_NAMES)
      for (const base of BASE_NAMES)
        for (const proof of ["none", "before", "after"] as const)
          for (const operator of ["read", "fallback", "nonwhole"].includes(making)
            ? (["-"] as const)
            : (["-", "/"] as const)) {
            const expected = classOf(place, making, base, proof);
            if (expected === null) continue;
            const p = PLACES[place];
            // (a test after the store reads the place; the later place's store is its declaration)
            if (proof === "after" && (p.target === null || place === "later")) continue;
            if (proof === "before" && place === "later") continue;
            const read = p.target === null || place === "later" ? "1" : p.target;
            const [lines, value] = MAKINGS[making](read, BASES[base], operator);
            const g =
              making === "call"
                ? `function g(x) {\n  return ${operation("x", BASES[base], operator)}\n}\n`
                : "";
            const store =
              p.target === null
                ? `return ${value}`
                : place === "later"
                  ? `let m = ${value}`
                  : place === "object"
                    ? `o = {a: ${value}}`
                    : `${p.target} = ${value}`;
            const inner = [...lines, store];
            let block =
              proof === "before"
                ? ["if hostValue is number {", ...inner.map((line) => `  ${line}`), "}"]
                : inner;
            if (proof === "after")
              block = [...block, `if ${read} is number {`, '  say "number"', "}"];
            const indent = /parameter|result/i.test(place) ? "  " : "";
            const body = block.map((line) => `${indent}${line}\n`).join("");
            out.push({
              name: `${place}|${making}|${base}|${proof}|${operator}`,
              place,
              making,
              source: `${g}${p.pre}${body}${p.post}exit\n`,
              expected,
            });
          }
  return out;
}

/** A plan's run with the host value, which ends: its status, what it said, and whether a runtime check failed. */
function ran(plan: InstructionPlan, hostValue: SerializableRuntimeValue): string {
  const result = firstStop(plan, { globals: { hostValue } });
  assert.ok(result.status === "halted" || result.status === "failed", result.status);
  const failed = result.events.some((event) => event.kind === "runtimeFailure");
  const said = result.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  return `${result.status}${failed ? " (check failed)" : ""}: ${said.join(", ")}`;
}

/** The slice's refusals of a function's checks and diagnostics, which a P or B row with a function may meet. */
const FUNCTION_REFUSALS: ReadonlySet<string> = new Set([
  "a check or a diagnostic at a function's parameter or result without a written type",
  "a diagnostic that depends on an answer taken from a function's transfers",
]);

/**
 * Rows whose runs with 2.5 V30 states: a call's non-whole result makes its place a number (ADR 0021 rule 1.2); a place
 * a later whole number decides keeps it, and an operation over host data is checked where it is stored (rules 1.1, 1.7);
 * an operation over a value a type test proved a number stores into a number.
 */
const PINNED: Readonly<Record<string, string>> = {
  "variable|call|number|none|-": "halted: -1.5",
  // (a value from outside decides nothing, so the later whole number only stands after it: V30 §12)
  "later|operation|marked|none|-": "halted: after, 2",
  "variable|operation|marked|before|-": "halted: -1.5",
};

test("each store of outside data is of the class its making gives: P checked, B the base's (#2727)", () => {
  const counts = { P: 0, B: 0 };
  const differing: string[] = [];
  const pinned: Record<string, string> = {};
  for (const row of rows()) {
    counts[row.expected] += 1;
    let route: InstructionPlan | null;
    try {
      route = compileSourceWithBackend(row.source, OPTIONS, PAST).plan;
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      // (the slice takes no check at an untyped parameter or result, no diagnostic taken from a function's transfers
      // and no error at a returned value, its own or the called `g`'s: such a row is held by its class and its store
      // check alone; the written places' answers are the base's, the core's records equal to `main`'s)
      if (!FUNCTION_REFUSALS.has(error.what) || !/function/.test(row.source))
        differing.push(`sliced ${row.name}: ${error.what}`);
      continue;
    }
    if (route === null) continue;
    const with2 = ran(route, 2.5);
    // (a P row's place keeps its whole number: its store's check stops the fraction)
    if (row.expected === "P" && row.place !== "later")
      assert.match(with2, /^failed \(check failed\)/, row.name);
    if (row.name in PINNED) pinned[row.name] = with2;
  }
  assert.ok(counts.P > 0 && counts.B > 0, JSON.stringify(counts));
  assert.deepEqual(pinned, PINNED);
  assert.deepEqual(differing, []);
});

test("a proved number's B stores, into a written place or beside a default (#2727, #3844)", () => {
  // (a call's result a type test proves inside it: a number at each store)
  const g =
    "function g {\n  if hostValue is number {\n    return hostValue / 7\n  }\n  return 1\n}\n";
  const seen: string[] = [];
  // B: checked against the written type (ADR 0021 rule 1.7), or typed by rule 1.5 beside the default: each row's
  // warnings and its runs with each value
  for (const source of [
    `let n: integer = 1\nn = g()\nsay "\${n}"`,
    `let n: number = 1\nn = g()\nsay "\${n}"`,
    `let n: number = g()\nsay "\${n}"`,
    `let xs: number[] = [1]\nxs[0] = g()\nsay "\${xs[0]}"`,
    `function f(p: number) {\n  p = g()\n  say "\${p}"\n}\nf(1)`,
    `function f: number {\n  return g()\n}\nsay "\${f()}"`,
    `function f(p = 1) {\n  say "\${p}"\n}\nf(g())`,
  ].map((body) => `${g}${body}\nexit\n`)) {
    let compiled: ReturnType<typeof compileSourceWithBackend>;
    try {
      compiled = compileSourceWithBackend(source, OPTIONS, ROUTE);
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      seen.push(`${source}: refused as ${error.what}`);
      continue;
    }
    const route = compiled.plan;
    if (route === null) {
      seen.push(`${source}: no plan`);
      continue;
    }
    const warned = compiled.diagnostics.map(
      (diagnostic) => `${diagnostic.severity} ${diagnostic.code}`,
    );
    seen.push(`${warned.join(", ")}: ${VALUES.map((value) => ran(route, value)).join(" | ")}`);
  }
  // (the call's result, a quotient, into the written `integer`: V30 §12's compile error, given as a warning with the
  // check at the store, #6552; the defaulted parameter is a `number` by rule 1.5, as an argument can be non-whole)
  const quotients =
    ": halted: 0.2857142857142857 | halted: 0.35714285714285715 | halted: 1 | halted: 1";
  assert.deepEqual(seen, [
    "warning TSV041: failed (check failed):  | failed (check failed):  | halted: 1 | halted: 1",
    ...Array.from({ length: 6 }, () => quotients),
  ]);
});
