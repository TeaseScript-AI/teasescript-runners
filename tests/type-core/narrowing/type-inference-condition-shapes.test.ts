import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "../../../src/parser.js";
import { conditionShape } from "../../../src/type-inference/narrowing-shapes.js";

// The recognizer of a condition's shape: each written form once, with the shape V30 §13 gives it, a null or a type
// test's tested expression as the source writes it.
const SIDES = ["v != null", "v is integer", "v == 1", "w", "h()", "true", "false"];
const SHAPES: readonly (readonly [condition: string, shape: string])[] = [
  ["true", "literal true"],
  ["false", "literal false"],
  ["v != (null)", "not null: v"],
  ["(null) == v", "null: v"],
  ["null == (null)", "null: null"],
  ["(null) == null", "null: (null)"],
  ["not true", "not"],
  ["v == null or w", "or"],
  ["(((v != null)))", "not null: v"],
  ["(((v is integer)))", "type integer: v"],
  ["((v and w))", "and"],
  ["(true)", "literal true"],
  ["v == 1", "other"],
  ["1 != v", "other"],
  ["v == w", "other"],
  ["v < 1", "other"],
  ["v otherwise null", "other"],
  ["v", "other"],
  ["-v", "other"],
  ["h()", "other"],
  ["false and 1", "and"],
  ["true or 1", "or"],
  ["w and 1", "and"],
  ["v == null or h()", "or"],
  ["1 == v", "other"],
  ["v != w", "other"],
  ["v == n", "other"],
  ["n == v", "other"],
  ["v otherwise 1", "other"],
  ["-1", "other"],
  ["null == null", "null: null"],
  ["(v != null)", "not null: v"],
  ["(((((v != null)))))", "not null: v"],
  ["(v is integer)", "type integer: v"],
  ["(((((v is integer)))))", "type integer: v"],
  ["(v != null and v is integer)", "and"],
  ["(((((v != null and v is integer)))))", "and"],
  ["(v != null) and v is integer", "and"],
  ["v != null and (v is integer)", "and"],
  // (every null and type test on every form of tested expression)
  ...["v", "(v)", "o.p", "xs[0]", "h()"].flatMap((tested) => [
    [`${tested} == null`, `null: ${tested}`] as const,
    [`${tested} != null`, `not null: ${tested}`] as const,
    [`null == ${tested}`, `null: ${tested}`] as const,
    [`null != ${tested}`, `not null: ${tested}`] as const,
    ...["integer", "integer?", "null", "integer | string", "list[integer]"].flatMap((type) => [
      [`${tested} is ${type}`, `type ${type}: ${tested}`] as const,
      [`${tested} is not ${type}`, `not type ${type}: ${tested}`] as const,
    ]),
  ]),
  // (`not`, `and` and `or` keep their own shape whatever their operands are)
  ...SIDES.map((side) => [`not (${side})`, "not"] as const),
  ...SIDES.flatMap((left) =>
    SIDES.flatMap((right) =>
      (["and", "or"] as const).map((word) => [`${left} ${word} ${right}`, word] as const),
    ),
  ),
];

test("the recognizer gives every row's condition its declared shape", () => {
  for (const [condition, expected] of SHAPES) {
    const source = `if ${condition} { }\nexit\n`;
    const { program, diagnostics } = parse(source);
    assert.deepEqual(diagnostics, [], condition);
    const [statement] = program.statements;
    assert.ok(statement?.kind === "ifStatement", condition);
    const shape = conditionShape(statement.condition);
    const text = ({ span }: { readonly span: typeof statement.span }): string =>
      source.slice(span.start.offset, span.end.offset);
    const said =
      shape.kind === "literal"
        ? `literal ${shape.node.value}`
        : shape.kind === "null"
          ? `${shape.negated ? "not " : ""}null: ${text(shape.tested)}`
          : shape.kind === "type"
            ? `${shape.negated ? "not " : ""}type ${text(shape.node.type)}: ${text(shape.tested)}`
            : shape.kind;
    assert.equal(said, expected, condition);
  }
});
