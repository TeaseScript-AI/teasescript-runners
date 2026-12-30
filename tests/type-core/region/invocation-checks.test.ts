// The publisher of functions answered per call (#2768, `publishInvocations`): over a declaration's outputs, an entry
// every output gives is kept at the root's node beside every base check, and one that differs, between the outputs or
// from the base's, is the sentence; a diagnostic or refusal keeps the base's answer.

import assert from "node:assert/strict";
import test from "node:test";

import { createDiagnostic, type Diagnostic, DiagnosticSeverity } from "../../../src/diagnostics.js";
import { parse } from "../../../src/parser.js";
import { createSourcePosition, createSourceSpan } from "../../../src/source.js";
import { ledgerFor } from "../../../src/type-inference/core/budget.js";
import type { TypeCheckPlan } from "../../../src/plan/model.js";
import {
  NO_CORE_CHECKS,
  NO_NAMES,
  type RuntimeCheckSite,
  type TypeCheckResult,
} from "../../../src/type-inference/backend.js";
import {
  type Answered,
  publishInvocations,
  type RegionOutput,
} from "../../../src/type-inference/core/check-result/invocation-checks.js";

// (the declaration stands after 8 characters; a request's own parse holds it at 0, a statement past it the generated
// call's place)
const SOURCE =
  'say "a"\nfunction f(p) {\n  let n: integer = p\n  say n\n}\nlet top: integer = 1\nxs.add(1)\n';
const [, DECLARATION, TOP, ADD] = parse(SOURCE).program.statements;
assert.ok(DECLARATION?.kind === "functionDeclaration" && TOP?.kind === "letStatement");
const START = DECLARATION.span.start.offset;
const LENGTH = DECLARATION.span.end.offset - START;
const [STORE] = DECLARATION.body.statements;
assert.ok(STORE?.kind === "letStatement");
const OWN = `${SOURCE.slice(START, START + LENGTH)}\nlet past: integer = 2\n`;
const [REGIONAL, PAST] = parse(OWN).program.statements;
assert.ok(REGIONAL?.kind === "functionDeclaration" && PAST?.kind === "letStatement");
const [REGIONAL_STORE] = REGIONAL.body.statements;
assert.ok(REGIONAL_STORE?.kind === "letStatement");
assert.ok(ADD?.kind === "expressionStatement");
const ADD_CALL = ADD.expression;
assert.ok(ADD_CALL.kind === "callExpression");

const INTEGER: TypeCheckPlan = { type: { kind: "integer" }, place: "'n'" };
const NUMBER: TypeCheckPlan = { type: { kind: "number" }, place: "'n'" };

const at = (from: number, to: number) =>
  createSourceSpan(createSourcePosition(from, 1, 0), createSourcePosition(to, 1, 0));

function result(
  checks: readonly (readonly [RuntimeCheckSite, TypeCheckPlan])[] = [],
  diagnostics: readonly Diagnostic[] = [],
): TypeCheckResult {
  return {
    diagnostics: [diagnostics],
    runtimeChecks: new Map(checks),
    formShapes: new Map(),
    ways: { paths: new Map(), operands: new Map(), cannotRun: new Set() },
    unreachable: new Set(),
    speakerFlow: { reads: new Map(), stores: new Map(), defaults: new Map() },
    storageTypes: [],
    known: () => undefined,
    names: NO_NAMES,
    coreChecks: NO_CORE_CHECKS,
  };
}

const output = (
  checks: readonly (readonly [RuntimeCheckSite, TypeCheckPlan])[] = [],
  diagnostics: readonly Diagnostic[] = [],
  refusals: RegionOutput["refusals"] = [],
): RegionOutput => ({ checked: result(checks, diagnostics), refusals });

const answered = (...outputs: RegionOutput[]): Answered[] => [
  { declaration: DECLARATION, file: 0, outputs },
];
const warning = (from: number, to: number): Diagnostic =>
  createDiagnostic(DiagnosticSeverity.Warning, "TSV041", "a warning", at(from, to));
const never = (): boolean => false;
const publish = (
  base: TypeCheckResult,
  functions: readonly Answered[],
  refused: (file: number, diagnostic: Diagnostic) => boolean,
) => publishInvocations(base, functions, refused, ledgerFor(0));
const BASE = result([[TOP, INTEGER]]);

test("a check every output gives is published at the root's node, beside every base check", () => {
  // (the fields the publisher neither compares nor merges stay the base's, #6305)
  const added = { place: "an element of 'xs'", first: true as const };
  const core = {
    ...NO_CORE_CHECKS,
    cellChecks: new Map([[TOP.initializer, INTEGER]]),
    addChecks: new Map([[ADD_CALL, added]]),
  };
  const published = publish(
    { ...BASE, coreChecks: core },
    answered(output([[REGIONAL_STORE, INTEGER]]), output([[REGIONAL_STORE, INTEGER]])),
    never,
  );
  assert.equal(published.kind, "lifted");
  assert.deepEqual(
    [...(published.kind === "lifted" ? published.checked.runtimeChecks : [])],
    [
      [TOP, INTEGER],
      [STORE, INTEGER],
    ],
  );
  const kept = published.kind === "lifted" ? published.checked.coreChecks : undefined;
  assert.deepEqual(kept?.cellChecks?.get(TOP.initializer), INTEGER);
  assert.deepEqual(kept?.addChecks?.get(ADD_CALL), added);
});

test("a check some outputs give, or with another payload, is the sentence at its root site", () => {
  const site = {
    kind: "differs",
    file: 0,
    start: STORE.span.start.offset,
    end: STORE.span.end.offset,
  };
  assert.deepEqual(
    publish(BASE, answered(output([[REGIONAL_STORE, INTEGER]]), output()), never),
    site,
  );
  assert.deepEqual(
    publish(BASE, answered(output(), output([[REGIONAL_STORE, INTEGER]])), never),
    site,
  );
  assert.deepEqual(
    publish(
      BASE,
      answered(output([[REGIONAL_STORE, INTEGER]]), output([[REGIONAL_STORE, NUMBER]])),
      never,
    ),
    site,
  );
  assert.deepEqual(
    publish(result([[STORE, NUMBER]]), answered(output([[REGIONAL_STORE, INTEGER]])), never),
    site,
  );
});

test("an entry past the declaration, the generated call's, is never published", () => {
  const published = publish(BASE, answered(output([[PAST, INTEGER]]), output()), never);
  assert.equal(published.kind, "lifted");
  assert.deepEqual(
    [...(published.kind === "lifted" ? published.checked.runtimeChecks : [])],
    [[TOP, INTEGER]],
  );
});

test("a diagnostic or a refusal keeps the base's answer, in some outputs the sentence", () => {
  const inside = warning(STORE.span.start.offset - START, STORE.span.end.offset - START);
  assert.equal(publish(BASE, answered(output([], [inside]), output()), never).kind, "differs");
  assert.equal(publish(BASE, answered(output(), output([], [inside])), never).kind, "differs");
  assert.equal(
    publish(BASE, answered(output([], [inside]), output([], [inside])), never).kind,
    "base",
  );
  const refusal = { start: 0, end: 4 };
  assert.equal(publish(BASE, answered(output([], [], [refusal]), output()), never).kind, "differs");
  assert.equal(
    publish(BASE, answered(output([], [], [{ ...refusal, start: LENGTH + 1 }])), never).kind,
    "base",
  );
  // (a warning at the generated call is its transfers', which the root's calls own)
  assert.equal(
    publish(BASE, answered(output([], [warning(LENGTH + 1, LENGTH + 2)])), never).kind,
    "lifted",
  );
});

test("a diagnostic's words are neither read nor charged", () => {
  const said = (message: string): Diagnostic =>
    createDiagnostic(DiagnosticSeverity.Error, "TSV043", message, at(0, 4));
  const published = (one: string, other: string): readonly [string, number] => {
    const work = ledgerFor(0);
    const outputs = answered(output([], [said(one)]), output([], [said(other)]));
    return [publishInvocations(BASE, outputs, never, work).kind, work.total];
  };
  const short = published("Short.", "Short.");
  assert.equal(short[0], "base");
  assert.deepEqual(published("Short.", "A sentence that names code elsewhere."), short);
});

test("the base's diagnostics inside the declaration go only where a lifted refusal refused each", () => {
  const inside = warning(STORE.span.start.offset, STORE.span.end.offset);
  const outside = warning(TOP.span.start.offset, TOP.span.end.offset);
  const base = result([], [inside, outside]);
  assert.equal(publish(base, answered(output()), never).kind, "base");
  const published = publish(base, answered(output()), (_, diagnostic) => diagnostic === inside);
  assert.equal(published.kind, "lifted");
  assert.deepEqual(published.kind === "lifted" ? published.checked.diagnostics : [], [[outside]]);
});
