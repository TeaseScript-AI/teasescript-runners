import assert from "node:assert/strict";
import baseTest from "node:test";

import {
  checkSlotWrites,
  LOCAL_SLOTS,
  OperandLabels,
} from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import { expressionPlanChildren } from "../../src/plan/expression-children.js";
import { instructionExpressions } from "../../src/plan/instruction-expressions.js";
import { loweredOperand, operandLabel, planLabel } from "../../src/operand-labels.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { OPERATOR_ROWS } from "../../src/type-inference/core/operator-table.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { expectedCalls } from "./expected-calls.js";
import { compiled, LITERALS, SHOWN, WRITTEN } from "./literals.js";
import { closing, Compared, type Expected, fault, says, wrongLines } from "./played.js";
import { EXIT, recordProgram } from "./recording-runtime.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The expressions the stage admits (`expressions.ts`), over a family generated from the language's tables: each
// program's calls are checked against the runtime entries' convention by `expectedCalls`, which states each kind's
// calls as the values the entry is called with, in today's evaluation order.

/** The sign a unary operator of the table is written with: `neg` a unary `-`, `pos` a unary `+`. */
const SIGNS: Partial<Record<string, string>> = { neg: "-", pos: "+" };

/** The family's expressions, by group: each is shown by `say …, instant` and the program ends with `exit`. */
function family(): ReadonlyMap<string, readonly string[]> {
  const groups = new Map<string, string[]>();
  const add = (group: string, source: string): void => {
    groups.set(group, [...(groups.get(group) ?? []), source]);
  };
  for (const { kind, literal } of WRITTEN) add(`literal ${kind}`, literal);
  for (const row of OPERATOR_ROWS) {
    const operands = row.operands.map((kind) => LITERALS[kind]);
    if (operands.some((operand) => operand === null)) continue;
    const sign = SIGNS[row.operator];
    if (sign !== undefined) add(`unary ${sign}`, `${sign}${operands[0]!}`);
    else add(`binary ${row.operator}`, `${operands[0]!} ${row.operator} ${operands[1]!}`);
  }
  for (const operator of ["==", "!="])
    for (const left of WRITTEN)
      for (const right of WRITTEN)
        add(`binary ${operator}`, `${left.literal} ${operator} ${right.literal}`);
  for (const { literal } of WRITTEN) {
    add("unary +", `+${literal}`);
    add("unary not", `not ${literal}`);
    add("template", `"<\${${literal}}>"`);
    add("template", `"\${${literal}}\${${literal}}"`);
    add("template", `"a\${${literal}}b\${-1}c"`);
    add("list", `[${literal}, (${literal})]`);
    add("list", `[${literal}, [${literal}][0]]`);
    add("list", `[[${literal}], ([${literal}])]`);
    add("set", `set[${literal}, -1]`);
    add("object", `{ a: ${literal}, b: [${literal}][0] }`);
    add("dict", `dict{ k: ${literal}, ["j" + "k"]: (${literal}) }`);
    add("index", `[${literal}][0]`);
    add("index", `dict{ k: ${literal} }["k"]`);
    add("property", `{ a: ${literal} }.a`);
    add("type test", `${literal} is integer`);
    add("type test", `${literal} is not string`);
  }
  for (const source of [
    "[]",
    "set[]",
    "dict{}",
    "{ }",
    '""',
    '"plain"',
    "[[1, [2]], [], set[[1]]]",
    "[-1, -2, -3][1 + 1]",
    '"ab".length',
    "[1, 2].length",
    "(1 + 1) s",
    "(2) calendar days",
    "(1 + 44) deg",
    "1..(2 + 1)",
    "(1 + 1)..=5",
  ])
    add("other", source);
  // Sources whose faults only the runtime checks (the compiler refuses mixed lists and constant arithmetic faults): their
  // calls up to the fault, which `STATED` plays; two of these sources do not fault.
  for (const source of [
    "[1][5]",
    "[1, 2][1 + 1]",
    "[1][1 - 1] / ([1][0] - 1)",
    "[1e308][0] * 10",
    '"${[[1]][0]}"',
    "([1][0] / 0.3) calendar days",
    "(1 / 3) s",
    "playerProfile.firstName",
  ])
    add("fault", source);
  return groups;
}

test("each expression of the generated family calls the entries its row names, in today's order, at its places", async (t) => {
  const groups = family();
  const compiledCounts: Record<string, number> = {};
  for (const [group, sources] of groups) {
    for (const expression of sources) {
      const plan = compiled(`say ${expression}, instant\nexit`);
      if (plan === null) continue;
      compiledCounts[group] = (compiledCounts[group] ?? 0) + 1;
      let program: GeneratedProgram;
      try {
        program = generateJavaScript(plan);
      } catch (error) {
        assert.fail(`${expression}: ${String(error)}`);
      }
      const { calls, returned } = await recordProgram(program);
      assert.equal(returned, EXIT, expression);
      assert.deepEqual(
        calls.map(({ entry, constant, place, values }) => ({ entry, constant, place, values })),
        expectedCalls(plan, program),
        expression,
      );
    }
  }
  t.diagnostic(`compiled programs by group: ${JSON.stringify(compiledCounts)}`);
  // Every group, and every operator of the runtime's operator table, keeps a program the compiler accepts.
  for (const group of groups.keys()) assert.ok((compiledCounts[group] ?? 0) > 0, group);
  for (const row of OPERATOR_ROWS)
    assert.ok(
      (compiledCounts[
        SIGNS[row.operator] === undefined
          ? `binary ${row.operator}`
          : `unary ${SIGNS[row.operator]}`
      ] ?? 0) > 0,
      row.operator,
    );
});

test("the generator's operand labels are the shared rules' for every node, names and lowered operands too", () => {
  // Programs with names and calls: their plans are only read here, not generated.
  let resolved = 0;
  for (const source of [
    "let o = { a: { b: [1] } }\nsay (o.a).b[0] + toInteger(o.a.b[0]), instant\nexit",
    'let t = "ab"\nsay "${t.length} ${(t)} ${"x"}", instant\nexit',
    "let n = 2\nsay -n + (n) * toInteger(2.5) / (5), instant\nexit",
    // `f()` runs instructions, so the lowering keeps `(n)` in a temporary that `loweredOperand` resolves.
    "function f { return 1 }\nlet n = 2\nsay (n) + f(), instant\nexit",
  ]) {
    const plan = compiled(source);
    assert.ok(plan !== null, source);
    const labels = new OperandLabels(plan);
    for (const instruction of plan.instructions) {
      const pending = [...instructionExpressions(instruction)];
      while (pending.length > 0) {
        const node = pending.pop()!;
        const lowered = loweredOperand(plan, node);
        if (lowered !== node) resolved += 1;
        assert.equal(labels.label(node), operandLabel(node, plan), source);
        assert.equal(labels.name(node), planLabel(node, plan), source);
        assert.equal(
          labels.condition(node),
          lowered.kind === "literal" ? null : planLabel(node, plan),
          source,
        );
        pending.push(...expressionPlanChildren(node));
      }
    }
  }
  // At least one operand was resolved through the lowering's temporaries.
  assert.ok(resolved > 0);
});

test("an expression slot read before its expression writes it, on some way to the read, fails generation", () => {
  const passes = (statements: readonly string[], value: string | null = null): boolean => {
    try {
      checkSlotWrites(statements, value, 0);
      return true;
    } catch (error) {
      assert.match(String(error), /reads expression slot|not its innermost/u);
      return false;
    }
  };
  assert.ok(passes(["e0 = 1;", "e1 = rt.x(K[0], 0, e0);", "s[0] = e1;", "e0 = s[0];"], "e0"));
  // Text in a string literal is no read.
  assert.ok(passes(['e0 = "e5 s[1]";'], "e0"));
  assert.ok(!passes(["e1 = rt.x(K[0], 0, e0);"]));
  assert.ok(!passes(["e0 = s[1];"]));
  assert.ok(!passes(["e0 = 1;"], "e1"));
  assert.ok(!passes(["e0 = 1;", "rt.receiver(K[0], 0, e2);"]));
  // A slot written before a block's first way out counts after it; one written only on the way that does not leave
  // early does not.
  const chain = ["B1: {", "e0 = 1;", "if (e0) break B1;", "e1 = 2;", "e0 = e1;", "}"];
  assert.ok(passes([...chain, "e2 = rt.x(K[0], 0, e0);"], "e2"));
  assert.ok(!passes([...chain, "e2 = rt.x(K[0], 0, e1);"]));
  // Inner blocks drop what they wrote after their first way out; a way out past the innermost block is refused.
  assert.ok(
    passes(
      [
        "e0 = 1;",
        "B1: {",
        "B2: {",
        "e1 = e0;",
        "if (e1) break B2;",
        "e2 = 1;",
        "}",
        "e3 = e1;",
        "}",
      ],
      "e3",
    ),
  );
  assert.ok(
    !passes(["B1: {", "B2: {", "e1 = 1;", "if (e1) break B2;", "e2 = 1;", "}", "e3 = e2;", "}"]),
  );
  assert.ok(!passes(["B1: {", "B2: {", "if (true) break B1;", "e0 = 1;", "}", "}", "e1 = e0;"]));
});

test("two compilations of one source with expressions give the same module and table", () => {
  const source = 'say { a: [1, 2][0] + 1, b: dict{ k: 2 s }, c: "${-1}" }, instant\nexit';
  const plan = compiled(source);
  const again = compiled(source);
  assert.ok(plan !== null && again !== null);
  const output = (from: InstructionPlan) => {
    const program = generateJavaScript(from);
    return [program.module, writeJson(program.table)];
  };
  assert.deepEqual(output(again), output(plan));
  assert.deepEqual(output(plan), output(plan));
});

test("slots above the local ones are elements of one array", async () => {
  // A right-nested sum whose left operands each hold a slot: one slot per level.
  const levels = LOCAL_SLOTS + 10;
  const source = `${"(-1) + (".repeat(levels)}1${")".repeat(levels)}`;
  const plan = compiled(`say ${source}, instant\nexit`)!;
  const program = generateJavaScript(plan);
  assert.ok(program.module.includes("const s = [];"));
  assert.ok(
    program.module.includes(
      `let ${Array.from({ length: LOCAL_SLOTS }, (_, at) => `e${at}`).join(", ")};`,
    ),
  );
  const { calls } = await recordProgram(program);
  assert.deepEqual(
    calls.map(({ entry, constant, place, values }) => ({ entry, constant, place, values })),
    expectedCalls(plan, program),
  );
});

/**
 * The family's expressions that no rule of `ruled` states, with the text `say` shows for the value or the fault V30
 * gives (V30 §4, §5, §13, §16, §35, §37: arithmetic, comparisons, angles, lists, durations and their display, the
 * player profile); codes from `docs/runtime/ERRORS.md`. A row marked `RECORDED` holds what both engines show where V30
 * does not say: #3951's numbered case, or #1132's display of a third of a duration, made whole since #4130.
 */
const STATED: readonly (readonly [string, string | Expected])[] = [
  ["3 + 2.5", "5.5"], // RECORDED: #3951, 1
  ["2.5 + 3", "5.5"], // RECORDED: #3951, 1
  ["2.5 + 2.5", "5"], // RECORDED: #3951, 1
  // V30 §16: a list joins with another, keeping duplicates.
  ["[1, 2] + [1, 2]", "[1, 2, 1, 2]"],
  // V30 §35: a calendar duration stays one in a sum with a duration, its calendar parts before the exact offset.
  ["2 s + 1 calendar month", "1 calendar month 2 seconds"],
  ["3 - 2.5", "0.5"], // RECORDED: #3951, 1
  ["2.5 - 3", "-0.5"], // RECORDED: #3951, 1
  ["2.5 - 2.5", "0"], // RECORDED: #3951, 1
  ["2 s - 1 calendar month", "-1 calendar month 2 seconds"],
  ["1 calendar month - 1 calendar month", "0 calendar days"],
  ["3 * 2.5", "7.5"], // RECORDED: #3951, 1
  ["2.5 * 3", "7.5"], // RECORDED: #3951, 1
  ["2.5 * 2.5", "6.25"], // RECORDED: #3951, 1
  ["3 * 2 s", "6 seconds"],
  ["2.5 * 2 s", "5 seconds"],
  ["2.5 * 90 deg", "225°"],
  ["2 s * 2.5", "5 seconds"],
  ["1 calendar month * 3", "3 calendar months"],
  ["90 deg * 2.5", "225°"],
  // V30 §4: dividing numbers gives a number, also when it is whole.
  ["3 / 2.5", "1.2"], // RECORDED: #3951, 1
  ["2.5 / 3", "0.8333333333333334"], // RECORDED: #3951, 1
  ["2.5 / 2.5", "1"], // RECORDED: #3951, 1
  ["2 s / 3", "667 milliseconds"], // RECORDED: #1132, made whole by #4130
  ["2 s / 2.5", "800 milliseconds"],
  ["90 deg / 2.5", "36°"],
  // V30 §4: a remainder has the dividend's sign.
  ["3 % 2.5", "0.5"], // RECORDED: #3951, 1
  ["2.5 % 3", "2.5"], // RECORDED: #3951, 1
  ["2.5 % 2.5", "0"], // RECORDED: #3951, 1
  ["-2.5", "-2.5"], // RECORDED: #3951, 1
  ["-1 calendar month", "-1 calendar month"],
  // V30 §5 and V30 §16: numbers order as one kind, text by code point, durations by length, angles by size.
  ["3 < 2.5", "false"],
  ["2.5 < 3", "true"],
  ["2.5 < 2.5", "false"],
  ['"ab" < "ab"', "false"],
  ["2 s < 2 s", "false"],
  ["1 calendar month < 1 calendar month", "false"],
  ["3 <= 2.5", "false"],
  ["2.5 <= 3", "true"],
  ["2.5 <= 2.5", "true"],
  ['"ab" <= "ab"', "true"],
  ["2 s <= 2 s", "true"],
  ["1 calendar month <= 1 calendar month", "true"],
  ["90 deg <= 90 deg", "true"],
  ["3 > 2.5", "true"],
  ["2.5 > 3", "false"],
  ["2.5 > 2.5", "false"],
  ['"ab" > "ab"', "false"],
  ["2 s > 2 s", "false"],
  ["1 calendar month > 1 calendar month", "false"],
  ["90 deg > 90 deg", "false"],
  ["3 >= 3", "true"],
  ["3 >= 2.5", "true"],
  ["2.5 >= 3", "false"],
  ["2.5 >= 2.5", "true"],
  ['"ab" >= "ab"', "true"],
  ["1 calendar month >= 1 calendar month", "true"],
  ["90 deg >= 90 deg", "true"],
  // V30 §4, §13, §35: the operators on values of one kind, and an integer with a duration or an angle. A calendar
  // duration shows its calendar parts before its exact offset; exact and calendar durations divide to a number.
  ["3 + 3", "6"],
  ['"ab" + "ab"', "abab"],
  ["2 s + 2 s", "4 seconds"],
  ["1 calendar month + 2 s", "1 calendar month 2 seconds"],
  ["1 calendar month + 1 calendar month", "2 calendar months"],
  ["90 deg + 90 deg", "180°"],
  ["3 - 3", "0"],
  ["2 s - 2 s", "0 seconds"],
  ["1 calendar month - 2 s", "1 calendar month -2 seconds"],
  ["90 deg - 90 deg", "0°"],
  ["3 * 3", "9"],
  ["3 * 1 calendar month", "3 calendar months"],
  ["3 * 90 deg", "270°"],
  ["2 s * 3", "6 seconds"],
  ["90 deg * 3", "270°"],
  ["3 / 3", "1"], // RECORDED: #3951, 1
  ["2 s / 2 s", "1"], // RECORDED: #3951, 1
  ["1 calendar month / 1 calendar month", "1"], // RECORDED: #3951, 1
  ["90 deg / 3", "30°"],
  ["90 deg / 90 deg", "1"], // RECORDED: #3951, 1
  ["3 % 3", "0"],
  ["-3", "-3"],
  ["-2 s", "-2 seconds"],
  ["-90 deg", "-90°"],
  ["3 < 3", "false"],
  ["90 deg < 90 deg", "false"],
  ["3 <= 3", "true"],
  ["3 > 3", "false"],
  ["2 s >= 2 s", "true"],
  ["+3", "3"], // RECORDED: #3951, 4
  ["+2.5", "2.5"], // RECORDED: #3951, 4
  ["+2 s", "2 seconds"], // RECORDED: #3951, 4
  ["+1 calendar month", "1 calendar month"], // RECORDED: #3951, 4
  ["+90 deg", "90°"], // RECORDED: #3951, 4
  ["not true", "false"],
  // V30 §16's example `say []`; a set shows like a list.
  ["[]", "[]"],
  ["set[]", "[]"],
  ["dict{}", "dict{}"], // RECORDED: #3951, 2
  ["{ }", "{}"], // RECORDED: #3951, 2
  ['""', ""],
  ['"plain"', "plain"],
  ["[-1, -2, -3][1 + 1]", "-3"],
  ['"ab".length', "2"],
  ["[1, 2].length", "2"],
  ["(1 + 1) s", "2 seconds"],
  ["(2) calendar days", "2 calendar days"],
  ["(1 + 44) deg", "45°"],
  ["1..(2 + 1)", "1..3"], // RECORDED: #3951, 3
  ["(1 + 1)..=5", "2..=5"], // RECORDED: #3951, 3
  // V30 §16: interpolating a list selects one element, and `[1]` has one.
  ['"${[[1]][0]}"', "1"],
  ["(1 / 3) s", "333 milliseconds"], // RECORDED: #1132, made whole by #4130
  // V30 §16: an index past the end is an error; V30 §4: a result too large, or a division by zero, has none.
  ["[1][5]", fault("TSR025", "key", "5")],
  ["[1, 2][1 + 1]", fault("TSR025", "key", "1 + 1")],
  ["[1][1 - 1] / ([1][0] - 1)", fault("TSR036", "operation", "[1][1 - 1] / ([1][0] - 1)")],
  ["[1e308][0] * 10", fault("TSR036", "operation", "[1e308][0] * 10")],
  // V30 §35: a calendar part is whole (TSR009, `docs/runtime/ERRORS.md`).
  ["([1][0] / 0.3) calendar days", fault("TSR009", "unit", "([1][0] / 0.3) calendar days")],
  // V30 §37: `firstName`, which the profile lacks, fails when the script reads it.
  ["playerProfile.firstName", fault("TSR017", "read", "playerProfile.firstName")],
];

/**
 * The family's expressions a rule of V30 states for each written literal: the literal itself, read back by an index, a
 * key and a property, held by a list, a set, an object and a dict, tested, interpolated, and compared.
 */
function ruled(): [string, string][] {
  const rows: [string, string][] = [];
  for (const { kind, literal } of WRITTEN) {
    // V30 §16: in a collection's notation text is quoted, and every other written value shows as it does alone.
    const { said, nested } = SHOWN[kind]!;
    rows.push(
      [literal, said],
      [`[${literal}][0]`, said],
      [`dict{ k: ${literal} }["k"]`, said],
      [`{ a: ${literal} }.a`, said],
      [`[${literal}, (${literal})]`, `[${nested}, ${nested}]`],
      [`[${literal}, [${literal}][0]]`, `[${nested}, ${nested}]`],
      [`[[${literal}], ([${literal}])]`, `[[${nested}], [${nested}]]`],
      [`{ a: ${literal}, b: [${literal}][0] }`, `{ a: ${nested}, b: ${nested} }`],
      [
        `dict{ k: ${literal}, ["j" + "k"]: (${literal}) }`,
        `dict{ "k": ${nested}, "jk": ${nested} }`,
      ],
      // V30 §13: `is integer` holds for a whole number, which 2.5 is not; `is not string` for all but text.
      [`${literal} is integer`, String(kind === "integer")],
      [`${literal} is not string`, String(kind !== "string")],
    );
    // A set of `L` and -1 compiles only where they share a type.
    if (kind === "integer" || kind === "number" || kind === "null")
      rows.push([`set[${literal}, -1]`, `[${nested}, -1]`]);
    // V30 §8: `${...}` shows a value as alone; a range, set, dict or object is refused; a list's draw is in `DRAWN`.
    if (!["range", "set", "dict", "object", "list"].includes(kind))
      rows.push(
        [`"<\${${literal}}>"`, `<${said}>`],
        [`"\${${literal}}\${${literal}}"`, `${said}${said}`],
        [`"a\${${literal}}b\${-1}c"`, `a${said}b-1c`],
      );
    // A written literal equals itself (V30 per kind), values of different kinds are never equal (V30 §16, §35, §40),
    // and integers and numbers compare as numbers (V30 §4, §13), so 3 is not 2.5.
    for (const right of WRITTEN) {
      const equal = right.kind === kind;
      rows.push(
        [`${literal} == ${right.literal}`, String(equal)],
        [`${literal} != ${right.literal}`, String(!equal)],
      );
    }
  }
  return rows;
}

/**
 * The family's lists in `${...}`, each with the texts it may show: V30 §16, a list's interpolation shows one element,
 * which the session's generator draws, once for each `${...}`.
 */
const DRAWN: readonly (readonly [string, readonly string[]])[] = [
  ['"<${[1, 2]}>"', ["<1>", "<2>"]],
  ['"${[1, 2]}${[1, 2]}"', ["11", "12", "21", "22"]],
  ['"a${[1, 2]}b${-1}c"', ["a1b-1c", "a2b-1c"]],
];

test("each compiled program of the generated family gives on generated code what its row states", async () => {
  // Each row is its allowed plays, each the lines of `say <expression>, instant` and its closing `exit`, or of the
  // fault that ends it.
  const rows = new Map<string, readonly (readonly Expected[])[]>();
  for (const [expression, expected] of [...STATED, ...ruled()]) {
    assert.ok(!rows.has(expression), expression);
    rows.set(expression, [
      typeof expected === "string" ? [...says(expected), closing()] : [expected],
    ]);
  }
  for (const [expression, texts] of DRAWN) {
    assert.ok(!rows.has(expression), expression);
    rows.set(
      expression,
      texts.map((text) => [...says(text), closing()]),
    );
  }
  const compared = new Compared(
    [...rows.keys()].map((expression) => [expression, expression] as const),
  );
  const wrong: string[] = [];
  for (const sources of family().values())
    for (const expression of sources) {
      const source = `say ${expression}, instant\nexit`;
      const plan = compiled(source);
      if (plan === null) continue;
      const plays = rows.get(expression);
      if (plays === undefined) {
        wrong.push(`${expression}: no row`);
        continue;
      }
      const trace = playTrace({
        build: await loadPlay(plan, generateJavaScript(plan)),
        fresh: { seed: 7 },
        operations: [{ kind: "run" }],
      });
      const messages = plays.map((lines) => wrongLines(trace, { "main.tease": source }, lines));
      if (!messages.includes(null)) wrong.push(`${expression}: ${messages.join("; or ")}`);
      compared.add(expression);
    }
  assert.deepEqual(wrong, []);
  // Each row was credited once, where a comparison ran under its key (that the comparison played that row's input is
  // #3936's).
  assert.equal(compared.wrong(), null);
});
