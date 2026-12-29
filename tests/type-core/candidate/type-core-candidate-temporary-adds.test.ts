// An `add` or `addAll` on a value no name holds on the candidate route (#4142): the family of shapes, kinds, methods and
// arguments and one source per receiver root, each with V30's errors written first (`temporary-adds-family.ts`), in
// the four held modes.

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression } from "../../../src/ast.js";
import { dictMethod } from "../../../src/dict-operations.js";
import { isAnyHandleMethod } from "../../../src/handle-members.js";
import { LIST_METHODS, listMethod } from "../../../src/list-methods.js";
import { parse } from "../../../src/parser.js";
import { isTemporalMethod } from "../../../src/temporal-builtins.js";
import { isTextMethod } from "../../../src/text-operations.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import {
  GET_RESULT_ROW,
  type Owed,
  ROOT_ROWS,
  temporaryAddRows,
} from "../../helpers/type-core/temporary-adds-family.js";

const GLOBALS = ["hostValue"];

type Answer = readonly string[] | { readonly refused: string; readonly at: string } | "a plan";

/** The route's answer in each mode: its errors as code and marked text, else its refusal's sentence and text. */
function answers(source: string): Answer[] {
  return MODES.map((mode) => {
    const { plan, diagnostics, outside, at } = inMode(mode, () =>
      publishedRoute([{ path: "main.tease", source }], GLOBALS),
    );
    if (plan === "outside") return { refused: outside!, at: source.slice(at!.start, at!.end) };
    if (plan !== null) return "a plan";
    return diagnostics
      .filter((d) => d.severity === "error")
      .map((d) => `${d.code} ${source.slice(d.span.start.offset, d.span.end.offset)}`);
  });
}

/** Whether every owed error is among an answer's. */
const holds = (answer: Answer, owed: readonly Owed[]): boolean =>
  Array.isArray(answer) && owed.every((error) => answer.includes(`${error.code} ${error.at}`));

test("each shape, kind, method and argument of an add on a value no name holds gives V30's errors, never a plan", () => {
  const rows = temporaryAddRows();
  // (each combination of the axes as declared here, once)
  const declared = ["element", "member", "result"].flatMap((shape) =>
    [
      "list",
      "set",
      "outside",
      "outside or list",
      "outside or text",
      "text",
      "object",
      "null",
    ].flatMap((kind) =>
      ["add", "addAll"].flatMap((method) =>
        ["fits", "error"].map((argument) => [shape, kind, method, argument].join(" ")),
      ),
    ),
  );
  assert.deepEqual(rows.map((row) => row.axes.join(" ")).sort(), declared.sort());
  for (const { axes, source, errors, before } of rows) {
    const each = answers(source);
    assert.ok(
      each.every(
        (answer) =>
          holds(answer, errors) ||
          (before !== undefined &&
            typeof answer === "object" &&
            "refused" in answer &&
            answer.refused === before.what &&
            answer.at === before.at),
      ),
      `${axes.join(" ")}: ${JSON.stringify(each)}`,
    );
  }
});

test("each expression kind as an add's receiver root gives V30's errors, or its own construct's refusal", () => {
  for (const [kind, row] of Object.entries(ROOT_ROWS)) {
    if (row === null) continue;
    const source = `${row.source}\nexit\n`;
    const statements = parse(source).program!.statements;
    const add = statements.at(-2)!;
    assert.ok(add.kind === "expressionStatement" && add.expression.kind === "callExpression");
    assert.ok(add.expression.callee.kind === "propertyAccessExpression");
    let root: Expression = add.expression.callee.object;
    while (
      root.kind === "parenthesizedExpression" ||
      root.kind === "indexExpression" ||
      root.kind === "propertyAccessExpression"
    )
      root = root.kind === "parenthesizedExpression" ? root.expression : root.object;
    assert.equal(root.kind, kind);
    for (const answer of answers(source))
      assert.ok(
        holds(answer, row.errors) ||
          (row.refused !== undefined &&
            typeof answer === "object" &&
            "refused" in answer &&
            answer.refused === row.refused.what &&
            answer.at === row.refused.at),
        `${kind}: ${JSON.stringify(answer)}`,
      );
  }
});

test("a copying call as an add's root, take's or get's, gives TSV067 at the receiver, and an argument's error its own (#4142, #3706)", () => {
  // (V30 §16 and the family's rules)
  const source = 'let xs = [[1]]\n((xs.take(1)))[0].add(1 * "wrong")\nexit\n';
  for (const answer of answers(source))
    assert.ok(
      holds(answer, [
        { code: "TSV067", at: "((xs.take(1)))[0]" },
        { code: "TSV043", at: '"wrong"' },
      ]),
      JSON.stringify(answer),
    );
  for (const answer of answers(`${GET_RESULT_ROW.source}\nexit\n`))
    assert.ok(holds(answer, GET_RESULT_ROW.errors), JSON.stringify(answer));
});

test("among the method registries, an add's method is a list's and a set's alone (a speaker's is V30 §37's)", () => {
  const adds = Object.keys(LIST_METHODS).filter((name) => listMethod(name)?.changes === "adds");
  assert.deepEqual(adds.sort(), ["add", "addAll"]);
  for (const name of adds)
    assert.ok(
      !isAnyHandleMethod(name) &&
        dictMethod(name) === undefined &&
        !isTextMethod(name) &&
        !isTemporalMethod(name),
      name,
    );
});
