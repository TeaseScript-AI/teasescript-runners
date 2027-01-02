// A store of outside data as admission's decisions class it (#2727, `admission/outside-stores.ts`): an operation over
// host data itself (P) keeps its place's decided kind and owes its check; a store a decision reads that brings a marked
// kind into a place its stores decide, and is not P (R), leaves the candidate route by name; the others keep the base's
// answer (B), a written place's and a defaulted argument's by their own rules. Generated over the stored value's making
// × the stored base × a type test × the place: no plan lets a marked kind in unchecked.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSourceWithBackend } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { type SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import {
  CandidateOutsideSlice,
  coreGates,
  coreOutcome,
} from "../../src/type-inference/core/backend.js";
import type { TypeAnalysisBackend } from "../../src/type-inference/backend.js";
import type { SourceSite } from "../../src/type-inference/graph.js";
import { compactAnalysis, coreRequest } from "../helpers/type-core-analysis.js";
import { inMode, MODES } from "../helpers/type-core-oracles.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const NAME = "a store of outside data that the analysis cannot show fits its place";
const OPTIONS = { globals: ["hostValue"] };
// (the candidate route past its syntax check alone: the answers' refusals, R's among them, are kept, unlike the
// research route's `"past"`; `main`'s route refuses each operator by its syntax before R can be met)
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
type Class = "P" | "B" | "R";

/** Each place: the lines before the store, the place as a store's target (`null`: a return), and the lines after. */
const PLACES: Record<Place, { pre: string; target: string | null; post: string }> = {
  variable: { pre: "let n = 1\n", target: "n", post: 'say "${n}"\n' },
  property: { pre: "let o = {a: 1}\n", target: "o.a", post: 'say "${o.a}"\n' },
  // (a whole object stored with the value as its property: a store above the property's key)
  object: { pre: "let o = {a: 1}\n", target: "o.a", post: 'say "${o.a}"\n' },
  element: { pre: "let xs = [1]\n", target: "xs[0]", post: 'say "${xs[0]}"\n' },
  parameter: { pre: "function f(p) {\n", target: "p", post: '  say "${p}"\n}\nf(1)\n' },
  // (the result read by no store: a store of a call's result is R, a call's own making)
  result: {
    pre: "function f(c) {\n  if c {\n    return 1\n  }\n",
    target: null,
    post: '  return 0\n}\nif f(false) > 0 {\n  say "positive"\n}\n',
  },
  // (decided by its later whole number: `let m = …` then `m = 2`)
  later: { pre: "", target: "m", post: 'say "after"\nm = 2\nsay "${m}"\n' },
  // (a written type: each store is checked against it, as before)
  writtenVariable: { pre: "let n: integer = 1\n", target: "n", post: 'say "${n}"\n' },
  writtenElement: {
    pre: "let xs: list[integer] = [1]\n",
    target: "xs[0]",
    post: 'say "${xs[0]}"\n',
  },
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
/** Each place's store check as the core names its target. */
const TARGETS: Record<Place, string> = {
  variable: "n",
  property: "o.a",
  object: "o.a",
  element: "xs.element",
  parameter: "f.p",
  result: "f.result",
  later: "m",
  writtenVariable: "n",
  writtenElement: "xs.element",
  writtenParameter: "f.p",
  writtenResult: "f.result",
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
 * but R as a property of a whole object stored; any other making of a marked kind is R.
 */
function classOf(place: Place, making: Making, base: Base, proof: Proof): Class {
  // (a written place's stores are checked against its type, as before, ADR 0021 rule 1.7: none decides it)
  if (place.startsWith("written")) return "B";
  if (base !== "marked" || making === "read" || making === "fallback") return "B";
  if (proof === "before" && making !== "call") return "B";
  // (a whole object's store is above its property's key, whatever makes the property's value)
  return making === "operation" && place !== "object" ? "P" : "R";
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
              expected: classOf(place, making, base, proof),
            });
          }
  return out;
}

/**
 * The R stores of the candidate route's own analysis of `source` (`Answers.unprovedOutsideStores`): each one's text,
 * and its census lines, each a reason with where the store lands.
 */
function unprovedStores(
  source: string,
  route: boolean,
): { readonly text: string; readonly census: readonly string[] }[] {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const leftSlice = (site: SourceSite): never => {
    throw new Error(`left the slice at ${site.start}`);
  };
  const answers = analyseCore(route ? { ...request, leftSlice } : request);
  return answers.unprovedOutsideStores.map(({ site, because }) => ({
    text: source.slice(site.start, site.end),
    census: because.split("; "),
  }));
}

const unproved = (source: string, route: boolean): string[] =>
  unprovedStores(source, route).map((store) => store.text);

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
  "later|operation|marked|none|-": "failed (check failed): ",
  "variable|operation|marked|before|-": "halted: -1.5",
};
const ABOVE = "a store above or below the key";
// (an index read, as an identifier's, has no constraint that makes its value)
const READ = "a literal, a read or a copy";
const OPERAND = "an operation with an operand neither host data nor an unmarked integer";
/**
 * The census's reasons over the R rows' stores, by what makes the row's value (`outsideClass`, #6900); the object
 * place's whole store is above its property's key, whatever the making.
 */
const CENSUS_REASONS: Readonly<Record<string, readonly string[]>> = {
  call: ["a call's result", ABOVE],
  copy: [READ, ABOVE],
  element: [READ, ABOVE],
  get: ["a part of a value", ABOVE],
  literal: [READ, ABOVE],
  method: [ABOVE, "an operation with a receiver or a named operand"],
  nested: [ABOVE, OPERAND],
  nonwhole: [ABOVE, OPERAND],
  operation: [ABOVE],
};
/** Where the R rows' stores land, by the row's place (`outsideCensus`, #6900). */
const CENSUS_DESTINATIONS: Readonly<Record<string, readonly string[]>> = {
  element: ["element into let binding part"],
  later: ["initializer into let binding"],
  object: ["assignment into let binding part"],
  parameter: ["assignment into parameter"],
  property: ["property into let binding part"],
  result: ["return into result"],
  variable: ["assignment into let binding"],
};

test("each store of outside data is of the class its making gives: P checked, B the base's, R refused by name (#2727)", () => {
  const counts = { P: 0, B: 0, R: 0 };
  const differing: string[] = [];
  const pinned: Record<string, string> = {};
  // (#6900: the census's reasons by what makes the value, and where the stores land by the place)
  const reasons: Partial<Record<Making, Set<string>>> = {};
  const destinations: Partial<Record<Place, Set<string>>> = {};
  for (const row of rows()) {
    counts[row.expected] += 1;
    const stores = unprovedStores(row.source, true);
    assert.equal(
      stores.length > 0,
      row.expected === "R",
      `${row.name}: R stores ${stores.map((store) => store.text).join(", ")}`,
    );
    if (row.expected === "R") {
      for (const line of stores.flatMap((store) => store.census)) {
        const [, reason, destination] = /^(.*) \((.*)\)$/.exec(line)!;
        (reasons[row.making] ??= new Set()).add(reason!);
        (destinations[row.place] ??= new Set()).add(destination!);
      }
      // (the core's own analysis records none: its work and records stay as they were)
      assert.deepEqual(unproved(row.source, false), [], row.name);
      let what: string | null = null;
      try {
        compileSourceWithBackend(row.source, OPTIONS, ROUTE);
      } catch (error) {
        if (!(error instanceof CandidateOutsideSlice)) throw error;
        what = error.what;
      }
      // (an operand the slice refuses comes before R, and with a function, since #2688 admits the operators' operands, a
      // refusal of that function's checks)
      assert.ok(
        what === NAME ||
          what === "this operand" ||
          (what !== null && FUNCTION_REFUSALS.has(what) && /function/.test(row.source)),
        `${row.name}: refused as ${what}`,
      );
      continue;
    }
    // P and B: planned past the answers' refusals, and the pinned rows run with a non-whole host value
    if (row.expected === "P") {
      // (its store's own check: a P row's place keeps its whole number)
      const checks = compactAnalysis(coreRequest([{ path: "main.tease", source: row.source }])!)
        .checks.filter((check) => check.kind === "copy-type")
        .map((check) => `${check.target}<${check.against.join("|")}`);
      assert.ok(
        checks.includes(`${TARGETS[row.place]}<integer`),
        `${row.name}: ${checks.join(", ")}`,
      );
    }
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
    if (row.name in PINNED) pinned[row.name] = ran(route, 2.5);
  }
  assert.ok(counts.P > 0 && counts.B > 0 && counts.R > 0, JSON.stringify(counts));
  assert.deepEqual(pinned, PINNED);
  assert.deepEqual(differing, []);
  const sorted = (sets: Partial<Record<string, Set<string>>>) =>
    Object.fromEntries(Object.entries(sets).map(([name, set]) => [name, [...set!].sort()]));
  assert.deepEqual(sorted(reasons), CENSUS_REASONS);
  assert.deepEqual(sorted(destinations), CENSUS_DESTINATIONS);
});

test("the route refuses the first R store in source order, in four modes (#2727)", () => {
  // (an element of an operation over host data, stored twice: each store is R, and the route names the first; a store
  // into a written place is never R, so it never comes first, the mixed source below. A call's result a type test
  // proves inside it, this test's earlier source, is no R store, #3844)
  const source =
    'let b = [[hostValue / 7][0]][0]\nlet a = [hostValue / 7][0]\nsay "${a} ${b}"\nexit\n';
  const first = source.indexOf("[[hostValue / 7][0]][0]");
  for (const [index, mode] of MODES.entries())
    inMode(mode, () => {
      assert.deepEqual(
        unproved(source, true),
        ["[[hostValue / 7][0]][0]", "[hostValue / 7][0]"],
        `mode ${index}`,
      );
      assert.throws(
        () => compileSourceWithBackend(source, OPTIONS, ROUTE),
        (error) =>
          error instanceof CandidateOutsideSlice &&
          error.what === NAME &&
          error.site.start === first,
        `mode ${index}`,
      );
    });
  // (#6900: the census reads each R store's reason and where it lands as its gate's `because`)
  const request = coreRequest([{ path: "main.tease", source }], ["hostValue"])!;
  assert.deepEqual(
    coreGates(request)
      .gates.filter((gate) => gate.stage === "outside data")
      .map((gate) => gate.because?.()),
    [`${READ} (initializer into let binding)`, `${READ} (initializer into let binding)`],
  );
});

test("a proved number's B stores, into a written place or beside a default, and the first R store first (#2727, #3844)", () => {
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
    `let xs: list[number] = [1]\nxs[0] = g()\nsay "\${xs[0]}"`,
    `function f(p: number) {\n  p = g()\n  say "\${p}"\n}\nf(1)`,
    `function f: number {\n  return g()\n}\nsay "\${f()}"`,
    `function f(p = 1) {\n  say "\${p}"\n}\nf(g())`,
  ].map((body) => `${g}${body}\nexit\n`)) {
    const stores = unproved(source, true);
    let compiled: ReturnType<typeof compileSourceWithBackend>;
    try {
      compiled = compileSourceWithBackend(source, OPTIONS, ROUTE);
    } catch (error) {
      if (!(error instanceof CandidateOutsideSlice)) throw error;
      seen.push(`${source}: refused as ${error.what}`);
      continue;
    }
    const route = compiled.plan;
    if (stores.length > 0 || route === null) {
      seen.push(`${source}: R ${stores.join()}, a plan ${route !== null}`);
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
  // (a written store is never R: before an inferred one's, the inferred store is the first R store in source order; an
  // element of an operation over host data, as the call's result a type test proves is no R store, #3844)
  const value = "[hostValue / 7][0]";
  const mixed = `let b: number = 1\nb = ${value}\nlet a = 1\na = ${value}\nsay "\${a} \${b}"\nexit\n`;
  for (const [index, mode] of MODES.entries())
    inMode(mode, () => {
      assert.deepEqual(unproved(mixed, true), [value], `mode ${index}`);
      assert.throws(
        () => compileSourceWithBackend(mixed, OPTIONS, ROUTE),
        (error) =>
          error instanceof CandidateOutsideSlice &&
          error.what === NAME &&
          error.site.start === mixed.indexOf(`a = ${value}`) + 4,
        `mode ${index}`,
      );
    });
});
