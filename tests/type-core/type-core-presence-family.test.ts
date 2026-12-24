import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import type { InstructionPlan, TypePlan } from "../../src/plan/model.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import type { ValueRoute } from "../../src/type-inference/core/contract/value-kinds.js";
import { REASON } from "../../src/type-inference/core/items.js";
import { propertyStep } from "../../src/type-inference/core/program.js";
import { coreRequest } from "../helpers/type-core-analysis.js";

/*
 * #5087 (ADR 0021 rule 1.4, comments 86961 and 86974): a typed load's property is `maybeAbsent` where a record the
 * read's own source proves to reach the default lacks it, `unproved` where that source is not proved or a dict place
 * stands above it (ruling 88022), else required. The oracle reads each row's own records, never the compiler; the
 * query stands beside the core's read rule, and a mark the read rule holds surely present is a fault.
 */

/** A value as data: a record, a list, set or dict of values, a number or `null`. */
type Data =
  | { readonly record: Readonly<Record<string, Data>> }
  | { readonly list: readonly Data[] }
  | { readonly set: readonly Data[] }
  | { readonly dict: Readonly<Record<string, Data>> }
  | number
  | null;

const rec = (fields: Readonly<Record<string, Data>>): Data => ({ record: fields });
const WITH = rec({ n: 1, m: 1 });
const ALSO = rec({ n: 2, m: 2 });
const WITHOUT = rec({ m: 3 });

/** `data` in source. */
function text(data: Data): string {
  if (data === null || typeof data === "number") return String(data);
  if ("record" in data)
    return `{${Object.entries(data.record)
      .map(([name, value]) => `${name}: ${text(value)}`)
      .join(", ")}}`;
  if ("list" in data) return `[${data.list.map(text).join(", ")}]`;
  if ("set" in data) return `set[${data.set.map(text).join(", ")}]`;
  return `dict {${Object.entries(data.dict)
    .map(([key, value]) => `${key}: ${text(value)}`)
    .join(", ")}}`;
}

/** The records `data` holds at a plan path (`[]` an element step, `.name` a field). */
function recordsAt(data: Data, path: string): readonly Readonly<Record<string, Data>>[] {
  let at: readonly Data[] = [data];
  for (const step of path.match(/\[\]|\.[a-z]+/g) ?? [])
    at = at.flatMap((value): Data[] => {
      if (value === null || typeof value === "number") return [];
      if (step === "[]")
        return "list" in value
          ? [...value.list]
          : "set" in value
            ? [...value.set]
            : "dict" in value
              ? Object.values(value.dict)
              : [];
      if (!("record" in value)) return [];
      const field = value.record[step.slice(1)];
      return field === undefined ? [] : [field];
    });
  return at.flatMap((value) =>
    value !== null && typeof value === "object" && "record" in value ? [value.record] : [],
  );
}

type Container = "list" | "set" | "dict";

/** How a form brings the default's records to the load: as the read's own source proves them, or not proved. */
interface Form {
  readonly disposition: "admitted" | "unresolved";
  readonly route: ValueRoute;
  /** Why the form is refused at depth 2, where it is. */
  readonly refusedBelow?: string;
  /**
   * The source before the load, the default's text, and the source after it, for the current and a stale value, the
   * default's outer container and an element a store puts into it; `null` where that container has no such store.
   */
  readonly wrap: (
    current: Data,
    stale: Data,
    container: Container,
    element: Data,
  ) => { readonly before: string; readonly fallback: string; readonly after?: string } | null;
}

const FORMS: Readonly<Record<string, Form>> = {
  literal: {
    disposition: "admitted",
    route: "literal",
    wrap: (e) => ({ before: "", fallback: text(e) }),
  },
  binding: {
    disposition: "admitted",
    route: "binding",
    wrap: (e) => ({ before: `let d = ${text(e)}\n`, fallback: "d" }),
  },
  // (read time against a store: replaced before the load, replaced after it, replaced in a loop the load follows)
  replaced: {
    disposition: "admitted",
    route: "binding",
    wrap: (e, s) => ({ before: `let d = ${text(s)}\nd = ${text(e)}\n`, fallback: "d" }),
  },
  "stored after": {
    disposition: "admitted",
    route: "binding",
    wrap: (e, s) => ({ before: `let d = ${text(e)}\n`, fallback: "d", after: `d = ${text(s)}\n` }),
  },
  "replaced in a loop": {
    disposition: "admitted",
    route: "binding",
    wrap: (e, s) => ({
      before: `let d = ${text(s)}\nrepeat 2 {\n  d = ${text(e)}\n}\n`,
      fallback: "d",
    }),
  },
  // (the source's snapshot through a copy, its source replaced after the copy)
  copy: {
    disposition: "admitted",
    route: "binding",
    wrap: (e, s) => ({ before: `let a = ${text(e)}\nlet d = a\na = ${text(s)}\n`, fallback: "d" }),
  },
  property: {
    disposition: "admitted",
    route: "projection",
    wrap: (e) => ({ before: `let w = {d: ${text(e)}}\n`, fallback: "w.d" }),
  },
  // (a typed load's value by its default, whose reader gives each record what all its default's records have, outside
  // a dict place)
  "typed load": {
    disposition: "admitted",
    route: "operation",
    wrap: (e) => ({ before: "", fallback: `load("d", default: ${text(e)})` }),
  },
  // (control flow: one arm or every arm replaces it)
  "one arm": {
    disposition: "unresolved",
    route: "binding",
    wrap: (e, s) => ({
      before: `let d = ${text(e)}\nif hostValue == 1 {\n  d = ${text(s)}\n}\n`,
      fallback: "d",
    }),
  },
  "every arm": {
    disposition: "unresolved",
    route: "binding",
    wrap: (e, s) => ({
      before: `let d = ${text(s)}\nif hostValue == 1 {\n  d = ${text(e)}\n} else {\n  d = ${text(e)}\n}\n`,
      fallback: "d",
    }),
  },
  // (transfers into it: an add, an element or a key replaced, a removal)
  add: {
    disposition: "unresolved",
    route: "binding",
    refusedBelow: "an add to a list not started empty, of a collection",
    wrap: (e, _s, c, one) =>
      c === "dict" ? null : { before: `let d = ${text(e)}\nd.add(${text(one)})\n`, fallback: "d" },
  },
  "element replaced": {
    disposition: "unresolved",
    route: "binding",
    wrap: (e, _s, c, one) =>
      c === "set"
        ? null
        : {
            before: `let d = ${text(e)}\nd[${c === "dict" ? '"a"' : "0"}] = ${text(one)}\n`,
            fallback: "d",
          },
  },
  removal: {
    disposition: "unresolved",
    route: "binding",
    wrap: (e, _s, c, one) => ({
      before: `let d = ${text(e)}\nd.${c === "list" ? "removeAt(0)" : c === "dict" ? 'remove("a")' : `remove(${text(one)})`}\n`,
      fallback: "d",
    }),
  },
  // (selection: a selected cell, a `get`, an `otherwise`)
  "selected cell": {
    disposition: "unresolved",
    route: "projection",
    wrap: (e, s) => ({ before: `let ds = [${text(e)}, ${text(s)}]\n`, fallback: "ds[0]" }),
  },
  get: {
    disposition: "unresolved",
    route: "composite",
    wrap: (e) => ({
      before: `let ds = [${text(e)}]\n`,
      fallback: `ds.get(0, default: ${text(e)})`,
    }),
  },
  otherwise: {
    disposition: "unresolved",
    route: "composite",
    wrap: (e, s) => ({
      before: `let d = ${text(e)}\nif hostValue == 1 {\n  d = null\n}\n`,
      fallback: `d otherwise ${text(s)}`,
    }),
  },
  call: {
    disposition: "unresolved",
    route: "call",
    wrap: (e) => ({ before: `function f {\n  return ${text(e)}\n}\n`, fallback: "f()" }),
  },
  host: {
    disposition: "unresolved",
    route: "opaque",
    wrap: () => ({ before: "", fallback: "hostValue" }),
  },
};

/** Every `ValueRoute`: a new one fails to compile here until a form brings records by it or `UNPLAYED` names it. */
const ROUTES: Record<ValueRoute, true> = {
  speaker: true,
  binding: true,
  projection: true,
  call: true,
  literal: true,
  choice: true,
  composite: true,
  operation: true,
  opaque: true,
};

/** The routes no form plays, each with why: a source that brings records by it is refused today (ruling 88161). */
const UNPLAYED: Readonly<Partial<Record<ValueRoute, string>>> = {
  choice: "an ask's option values as a default: TSC014 `this operand`, #5691",
  speaker: "a store into the player's own property: TSC014, #2819",
};

/** What stands at `n` of the default's records: the two records at depth 1 or 2 (`null`: no row there). */
interface Step {
  readonly name: string;
  readonly records: (depth: 1 | 2) => readonly [Data, Data] | null;
}
const inner = (...records: Data[]): Data => rec({ items: { list: records } });
const STEPS: readonly Step[] = [
  { name: "present", records: (d) => (d === 1 ? [WITH, ALSO] : [inner(WITH), inner(ALSO)]) },
  { name: "absent", records: (d) => (d === 1 ? [WITH, WITHOUT] : [inner(WITH), inner(WITHOUT)]) },
  {
    name: "absent parent",
    records: (d) => (d === 1 ? null : [rec({ items: { list: [WITH] }, k: 1 }), rec({ k: 2 })]),
  },
  {
    name: "absent beside an absent parent",
    records: (d) =>
      d === 1 ? null : [rec({ items: { list: [WITH, WITHOUT] }, k: 1 }), rec({ k: 2 })],
  },
  {
    name: "null parent",
    records: (d) => (d === 1 ? [WITH, null] : [inner(WITH), rec({ items: null })]),
  },
  {
    name: "empty collection",
    records: (d) => (d === 1 ? null : [inner(WITH), rec({ items: { list: [] } })]),
  },
  {
    name: "another kind",
    records: (d) => (d === 1 ? [WITH, 5] : [inner(WITH), rec({ items: 5 })]),
  },
];

/** The records as the default: in a container at depth 1, in a list of one such container at depth 2. */
function holding(records: readonly Data[], container: Container, depth: 1 | 2): Data {
  const held: Data =
    container === "dict"
      ? {
          dict: Object.fromEntries(
            records.map((record, index) => [String.fromCharCode(97 + index), record]),
          ),
        }
      : container === "set"
        ? { set: records }
        : { list: records };
  return depth === 1 ? held : { list: [held] };
}

/** The property paths records in `data` give (`[]` an element step), each record's own names at its path. */
function listedPaths(data: Data, at = "", out = new Set<string>()): Set<string> {
  if (data === null || typeof data === "number") return out;
  if ("record" in data)
    for (const [name, value] of Object.entries(data.record)) {
      out.add(`${at}.${name}`);
      listedPaths(value, `${at}.${name}`, out);
    }
  else
    for (const value of "list" in data
      ? data.list
      : "set" in data
        ? data.set
        : Object.values(data.dict))
      listedPaths(value, `${at}[]`, out);
  return out;
}

/**
 * Each property of the plan's first load of `k` with its presence, as `path=presence` (`required` without one);
 * `null` where the plan has no such load with a type.
 */
function presences(plan: InstructionPlan): string[] | null {
  let found: TypePlan | null = null;
  JSON.stringify(plan, (_key, value: { kind?: string; key?: unknown; type?: TypePlan } | null) => {
    if (
      found === null &&
      value?.kind === "storageLoad" &&
      JSON.stringify(value.key ?? null).includes('"k"')
    )
      found = value.type ?? null;
    return value;
  });
  const out: string[] = [];
  const walk = (type: TypePlan, at: string): void => {
    if (type.kind === "object")
      for (const property of type.properties) {
        out.push(`${at}.${property.name}=${property.presence ?? "required"}`);
        walk(property.type, `${at}.${property.name}`);
      }
    else if (type.kind === "union") for (const member of type.members) walk(member, at);
    else if (
      (type.kind === "list" || type.kind === "set" || type.kind === "dict") &&
      type.element !== null
    )
      walk(type.element, `${at}[]`);
  };
  if (found === null) return null;
  walk(found, "");
  return [...new Set(out)].sort();
}

/**
 * The plan's presences, `refused` where it gives no plan or throws; once per source (a form that ignores the axes, as
 * `host`, gives one source for many rows).
 */
function planPresences(source: string): readonly string[] | null | "refused" {
  const known = PLAN_PRESENCES.get(source);
  if (known !== undefined) return known;
  let plan: InstructionPlan | null;
  try {
    plan = compileSource(source, { globals: ["hostValue"] }).plan;
  } catch {
    plan = null;
  }
  const found = plan === null ? "refused" : presences(plan);
  PLAN_PRESENCES.set(source, found);
  return found;
}
const PLAN_PRESENCES = new Map<string, readonly string[] | null | "refused">();

/** A plan path's core steps (`[]` an element step). */
function coreSteps(path: string): string[] {
  return (path.match(/\[\]|\.[a-z]+/g) ?? []).map((step) =>
    step === "[]" ? "element" : propertyStep(step.slice(1)),
  );
}

/** For each listed `path=presence`, the query's answer and the read rule's (maybe or surely present) at the default. */
function columns(
  source: string,
  fallback: { start: number; end: number },
  listed: readonly string[],
) {
  const request = coreRequest([{ path: "main.tease", source }]);
  assert.ok(request !== null, source);
  const answers = analyseCore(request);
  const node = answers.graph.expressionAt({ file: 0, ...fallback });
  assert.ok(node !== undefined, source);
  return listed.map((entry) => {
    const path = entry.split("=")[0]!;
    const cut = path.lastIndexOf(".");
    const property = propertyStep(path.slice(cut + 1));
    const steps = coreSteps(path.slice(0, cut));
    const items = answers.valueAt(node, [...steps, property]).items;
    const maybe = items.some(
      (item) => item.tag === "unknown" && (item.reasons & REASON.missing) !== 0,
    );
    return { entry, query: answers.presence(node, steps, property), maybe };
  });
}

test("a typed load's property is maybeAbsent where a record its read's own source proves lacks it, unproved where that source is not proved or under a dict place (#5087)", () => {
  const wrong: string[] = [];
  // (each axis tuple once, with what became of it: a row, or a form without that store)
  const seen = new Map<string, string>();
  for (const [formName, form] of Object.entries(FORMS))
    for (const container of ["list", "set", "dict"] as const)
      for (const depth of [1, 2] as const)
        for (const step of STEPS) {
          const records = step.records(depth);
          if (records === null) continue;
          for (const order of [0, 1]) {
            const current = holding(
              order === 0 ? records : [records[1], records[0]],
              container,
              depth,
            );
            // (at depth 2 a store puts a container into the outer list)
            const stale = holding([WITHOUT], container, depth);
            const inserted = depth === 1 ? rec({ m: 9 }) : holding([rec({ m: 9 })], container, 1);
            const wrapped = form.wrap(current, stale, depth === 1 ? container : "list", inserted);
            const tuple = `${formName}|${container}|${depth}|${step.name}|${order}`;
            if (wrapped === null) {
              seen.set(tuple, "no such store");
              continue;
            }
            seen.set(tuple, "row");
            const { before, fallback, after = "" } = wrapped;
            const load = `load("k", default: ${fallback})`;
            const source = `${before}let v = ${load}\n${after}say toJson(v, files: false)\nexit\n`;
            const name = `${formName} ${container} depth ${depth} ${step.name} order ${order}`;
            // (the paths the current records give must be listed; a stale or stored record's may be too)
            const required = form.route === "opaque" ? new Set<string>() : listedPaths(current);
            const allowed = new Set([...required, ...listedPaths(stale), ...listedPaths(inserted)]);
            for (const got of [planPresences(source)]) {
              const side = "plan";
              if (got === "refused") {
                // (a collection of records and another kind needs a declared union)
                if (
                  step.name !== "another kind" &&
                  (depth === 1 || form.refusedBelow === undefined)
                )
                  wrong.push(`${name} ${side}: refused`);
                continue;
              }
              if (got === null) {
                if (required.size > 0) wrong.push(`${name} ${side}: no typed load`);
                continue;
              }
              const paths = new Set(got.map((entry) => entry.split("=")[0]!));
              if (step.name !== "another kind")
                for (const path of required)
                  if (!paths.has(path)) wrong.push(`${name} ${side}: ${path} not listed`);
              for (const path of paths)
                if (!allowed.has(path))
                  wrong.push(`${name} ${side}: ${path} listed, no record has it`);
              // (each listed property by the oracle: the current records at its path, or every one unproved; every
              // one under a dict place, ruling 88022)
              const expected = got.map((entry) => {
                const path = entry.split("=")[0]!;
                const cut = path.lastIndexOf(".");
                const lack = (data: Data): boolean =>
                  recordsAt(data, path.slice(0, cut)).some(
                    (record) => !(path.slice(cut + 1) in record),
                  );
                const presence =
                  form.disposition === "unresolved" || container === "dict"
                    ? "unproved"
                    : lack(current)
                      ? "maybeAbsent"
                      : "required";
                return `${path}=${presence}`;
              });
              if (JSON.stringify(got) !== JSON.stringify(expected))
                wrong.push(`${name} ${side}: ${got.join(",")}, expected ${expected.join(",")}`);
              const start = source.indexOf(load) + 'load("k", default: '.length;
              const end = start + fallback.length;
              for (const { entry, query, maybe } of columns(source, { start, end }, got)) {
                if (query === "absent" && !maybe)
                  wrong.push(`${name} ${entry}: marked, read surely present`);
                // (under a dict place the plan says `unproved` whatever the query, which reads the records)
                if (container !== "dict" && (query === "absent") !== entry.endsWith("=maybeAbsent"))
                  wrong.push(`${name} ${entry}: query ${query}`);
              }
            }
          }
        }
  // (every route has a form or is named unplayed, and every tuple of the axes its row or its form's missing store)
  for (const route of Object.keys(ROUTES))
    assert.ok(
      Object.values(FORMS).some((form) => form.route === route) !== route in UNPLAYED,
      route,
    );
  const stepRows = STEPS.flatMap((step) =>
    ([1, 2] as const).filter((depth) => step.records(depth) !== null),
  );
  assert.equal(seen.size, Object.keys(FORMS).length * 3 * stepRows.length * 2);
  for (const formName of Object.keys(FORMS))
    assert.ok(
      [...seen].some(([tuple, what]) => tuple.startsWith(`${formName}|`) && what === "row"),
      formName,
    );
  assert.deepEqual(wrong, []);
});
