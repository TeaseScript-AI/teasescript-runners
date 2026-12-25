import assert from "node:assert/strict";
import test from "node:test";

import type { CallExpression, Expression } from "../../../src/ast.js";
import { compileSource } from "../../../src/compiler.js";
import { lazyDefaultArgument } from "../../../src/lazy-defaults.js";
import { analyseCore } from "../../../src/type-inference/core/answers.js";
import type { Obligation } from "../../../src/type-inference/core/result.js";
import { coreRequest } from "../../helpers/type-core-analysis.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { readFixture } from "../../helpers/type-core/type-core-fixture.js";

/**
 * The discharge map of the port plan's S3 note ("Completeness"): every check the core emits has a row, which names
 * the runtime check that discharges it: the runtime's own, or plan content only the core emits (S7, the map's "new"
 * rows, run through the candidate route in `discharge/type-core-discharge-runtime-*.test.ts`). A check is placed in
 * its row by its kind and by where it stands in the source: a store's value, an argument or a return (C1, C7), an
 * insertion's argument, a fallback's or a default's operand (C10), a use (C2–C6, C11–C13).
 */
const ROWS = [
  ["C1, C7: a store, an argument or a return", "the destination's TypeCheckPlan"],
  ["C1: an insertion", "the call's typeCheck (add, addAll) or the assignment's (a dict entry)"],
  ["C1, C7: a possible null into a destination that holds none", "the destination's TypeCheckPlan"],
  [
    "C9: a boundary against the destination's contract",
    "the destination's TypeCheckPlan or the load's",
  ],
  ["C9: a boundary against unknown", "the runtime's validation of representable external data"],
  [
    "F18: a fromJson's expected type where it is read",
    "expected on the conversion or the file store",
  ],
  ["C2, C5a: a null at a use", "the runtime's check at the use"],
  ["C5b, C5c: a member at a read or a call", "the runtime's check at the access"],
  ["C5c: a property's presence at a store", "requireExisting on the store"],
  ["C2: a whole number at a use", "the runtime's check at the use"],
  ["C2: the index of a list's get", "indexCheck on the get"],
  ["C3, C4, C11, C12, C13: an operand", "the runtime's check at the operation"],
  ["C6: an element selection", "the runtime's check at the selection"],
  ["C10: a get's, a conversion's or a load's default", "the call's fallbackCheck, the load's type"],
  ["C10: an otherwise's fallback", "fallbackCheck on the otherwise or its final instruction"],
  [
    "C10: the lazy default of fileFromBase64, decryptText or decryptFile",
    "fallbackCheck on the instruction that selects it",
  ],
] as const;

type Row = (typeof ROWS)[number][0];

/** The expressions that contain a site, outermost first. */
function enclosing(program: unknown, start: number, end: number): Expression[] {
  const found: Expression[] = [];
  const pending: unknown[] = [program];
  while (pending.length > 0) {
    const node = pending.pop();
    if (typeof node !== "object" || node === null) continue;
    if (Array.isArray(node)) {
      pending.push(...node);
      continue;
    }
    // EVIDENCE: invariant: a parsed node is a plain object, read here by key.
    const fields = node as Readonly<Record<string, unknown>>;
    // EVIDENCE: invariant: a parsed node's `span`, where it has one, is its source span.
    const span = fields["span"] as
      | { readonly start: { readonly offset: number }; readonly end: { readonly offset: number } }
      | undefined;
    if (span !== undefined && typeof fields["kind"] === "string") {
      if (span.start.offset > start || span.end.offset < end) continue;
      // EVIDENCE: invariant: a node with a kind and a span is an AST node; expressions are told by their kind below.
      found.push(node as Expression);
    }
    for (const [key, value] of Object.entries(fields)) if (key !== "span") pending.push(value);
  }
  return found.sort(
    (a, b) => a.span.start.offset - b.span.start.offset || b.span.end.offset - a.span.end.offset,
  );
}

/** The row of a check, by its kind and where it stands; `null` where none fits (F18's stands in the plan alone). */
function rowOf(
  check: Pick<Obligation, "kind" | "site" | "target" | "against" | "on" | "boundary">,
  program: unknown,
): Row | null {
  const unknown = check.against.length === 1 && check.against[0] === "unknown";
  if (check.boundary)
    return unknown
      ? "C9: a boundary against unknown"
      : "C9: a boundary against the destination's contract";
  const chain = enclosing(program, check.site.start, check.site.end);
  const site = chain.findLast(
    (node) =>
      node.span.start.offset === check.site.start && node.span.end.offset === check.site.end,
  );
  const parentOf = (node: Expression): Expression | undefined => chain[chain.indexOf(node) - 1];
  switch (check.kind) {
    case "copy-type": {
      if (site === undefined) return null;
      const parent = parentOf(site);
      // a fallback's or a default's own operand
      for (const call of chain.filter(
        (node): node is CallExpression => node.kind === "callExpression",
      )) {
        const lazy = lazyDefaultArgument(call);
        const own = call.arguments.find(
          (argument) => argument.kind === "namedArgument" && argument.name.name === "default",
        );
        if (own?.value === site)
          return lazy?.operation === "fileFromBase64" ||
            lazy?.operation === "decryptText" ||
            lazy?.operation === "decryptFile"
            ? "C10: the lazy default of fileFromBase64, decryptText or decryptFile"
            : "C10: a get's, a conversion's or a load's default";
      }
      if (
        parent?.kind === "binaryExpression" &&
        parent.operator === "otherwise" &&
        parent.right === site
      )
        return "C10: an otherwise's fallback";
      // an insertion's argument
      if (
        chain.some(
          (node) =>
            node.kind === "callExpression" &&
            node.callee.kind === "propertyAccessExpression" &&
            (node.callee.property.name === "add" || node.callee.property.name === "addAll") &&
            node.arguments.some(
              (argument) =>
                argument.value.span.start.offset <= check.site.start &&
                check.site.end <= argument.value.span.end.offset,
            ),
        )
      )
        return "C1: an insertion";
      return "C1, C7: a store, an argument or a return";
    }
    case "null-check":
      if (!(check.against.length === 1 && check.against[0] === "non-null"))
        return "C1, C7: a possible null into a destination that holds none";
      if (
        check.on.endsWith("before the store") &&
        !check.on.endsWith("is not null before the store")
      )
        return "C5c: a property's presence at a store";
      return check.on.includes(" has ") || check.on.includes(" with .")
        ? "C5b, C5c: a member at a read or a call"
        : "C2, C5a: a null at a use";
    case "integer-check":
      return chain.some(
        (node) =>
          node.kind === "callExpression" &&
          node.callee.kind === "propertyAccessExpression" &&
          node.callee.property.name === "get" &&
          node.arguments[0]?.kind === "positionalArgument" &&
          node.arguments[0].value === site,
      )
        ? "C2: the index of a list's get"
        : "C2: a whole number at a use";
    case "operand":
      return "C3, C4, C11, C12, C13: an operand";
    case "empty-check":
      return "C6: an element selection";
  }
}

/**
 * Programs beside the set for the rows its records do not reach: the set's lazy file and lock defaults are all `null`,
 * and its null at a use came only through an identity function's result, which the analysis reads as its argument.
 */
const BESIDE = [
  'let file = fileFromBase64("!", default: hostValue)\nexit',
  "function pass(p: string?) {\n  return p\n}\nlet n = null\nif n != null { say pass(n).length }\nexit",
];

test("every check the core emits has a row of the discharge map, which names its runtime check (S3)", () => {
  const witnessed = new Map<Row, number>();
  const unplaced: string[] = [];
  const records = [
    ...readFixture(),
    ...BESIDE.map((source) => ({ name: source, files: [{ path: "main.tease", source }] })),
  ];
  for (const record of records) {
    const request = coreRequest(record.files);
    assert.ok(request !== null, record.name);
    const answers = analyseCore(request);
    // (a value that a store, a default or a fallback takes has its check from the verdict on the stores)
    const stores = answers
      .judged()
      .flatMap(({ word, site }) =>
        word === "owed"
          ? [
              {
                kind: "copy-type",
                site,
                target: "a store",
                against: [],
                on: "",
                boundary: false,
              } as const,
            ]
          : [],
      );
    for (const check of [...answers.checks, ...stores]) {
      const row = rowOf(check, request.files[check.site.file]!.program);
      if (row === null)
        unplaced.push(`${record.name}: ${check.kind} ${check.target} @${check.site.start}`);
      else witnessed.set(row, (witnessed.get(row) ?? 0) + 1);
    }
  }
  assert.deepEqual(unplaced, []);
  const { plan } = compileSource("let n: integer = fromJson(hostValue, default: 0)\nexit", {
    globals: ["hostValue"],
  });
  assert.ok(
    planCheckList(plan!).some(({ field, type }) => field === "expected" && type === "integer"),
  );
  witnessed.set("F18: a fromJson's expected type where it is read", 1);
  // every row has a record of the set that emits its check
  assert.deepEqual(
    ROWS.map(([row]) => row).filter((row) => !witnessed.has(row)),
    [],
  );
});
