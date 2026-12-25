// A written scalar root union on the candidate route (#3965), a `let`'s or a function result's: each read at an
// admitted position and each way out of its place answered as V30 says (decision 90254), or refused by its form's limit.
// Each row's V30 answer is stated before either compiler runs: V30's error gets the route's error, or its warning
// (#4194) with a run that stops a value of a kind the use does not take at the read; V30's none a plan.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { calendarDuration, wholeDuration } from "../../../src/duration.js";
import { parse } from "../../../src/parser.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import { syntaxRefusals } from "../../../src/type-inference/core/slice-syntax.js";
import type { ConditionShape } from "../../../src/type-inference/narrowing-shapes.js";
import { conditionShape } from "../../../src/type-inference/narrowing-shapes.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { candidateAnswer, type Answer } from "../../helpers/type-core-answer-pairs.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { runGlobals } from "../../helpers/type-core-route.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";

/** The route's own limits a way out meets: a literal's cell (decision 90254) and a built-in's argument. */
const CELL_READ = "this read of a written union into a collection literal";
const BUILT_IN = "an argument that its built-in checks";
const EVERY = ["integer", "string", "null"];
/** A read at no consumer and no written receiving place, held by name (design report 90610 clause 4, ruling 90626). */
const HELD = { sentence: "this read of a written union", kinds: EVERY, held: true } as const;
/** A read in a literal's cell that lands in no written place, held by #5945's sentence. */
const CELL_HELD = { sentence: CELL_READ, kinds: EVERY, held: true } as const;

/**
 * The admitted forms: two non-null scalars but `number` (ADR 0021 rules 1.2 and 5.2), with or without `null`, in both
 * member orders, one form per other admitted scalar, and the three spellings that repeat a leaf, each holding its
 * distinct members (V30 §13, #4183): a name twice, a `?` beside `null`, two `?` (`repeated`). Each holds `hostValue`,
 * checked at its store (V30 §18).
 */
const FORMS: readonly {
  readonly type: string;
  readonly members: readonly string[];
  readonly repeated?: true;
}[] = [
  ...[
    ["integer", "string"],
    ["string", "integer"],
    ["integer", "string", "null"],
    ["string", "integer", "null"],
    ["boolean", "integer"],
    ["integer", "boolean"],
    ["duration", "integer"],
    ["integer", "duration"],
    ["angle", "integer"],
    ["calendarDuration", "integer"],
    ["date", "integer"],
    ["time", "integer"],
    ["datetime", "string"],
    ["absoluteDateTime", "integer"],
  ].map((members) => ({ type: members.join(" | "), members })),
  { type: "integer | string | integer", members: ["integer", "string"], repeated: true },
  { type: "(string | integer | null)?", members: ["string", "integer", "null"], repeated: true },
  { type: "(integer | string)??", members: ["integer", "string", "null"], repeated: true },
];

const ALL = "every kind" as const;

/**
 * An admitted position: its parent kind or form, operator, code with the read `R`, declarations before the root, and the
 * kinds it takes (V30: another kind reaching it is the error); `only` its one root, `first` the first form alone.
 * `refusal`: the refusal the route may give, where V30 errs or, with `kinds`, one of them reaches; `held`, the one it
 * gives there.
 */
interface Position {
  readonly parent: string;
  readonly operator?: string;
  readonly code: string;
  readonly pre?: string;
  readonly takes: readonly string[] | typeof ALL;
  readonly only?: "let" | "result";
  readonly first?: true;
  readonly refusal?: {
    readonly sentence: string;
    readonly kinds?: readonly string[];
    readonly held?: true;
  };
}

const GATE = { sentence: "an operand its instruction does not take" };

const POSITIONS: readonly Position[] = [
  { parent: "operand set", code: "delete R", takes: ["string"], refusal: GATE },
  { parent: "operand set", code: 'say "${R}"', takes: ALL },
  // (a read is judged in its outermost parentheses)
  ...["==", "!="].map((operator) => ({
    parent: "binaryExpression",
    operator,
    code: `if ${operator === "==" ? "R" : "(R)"} ${operator} 7 {\n  say "a"\n}`,
    takes: ALL,
  })),
  ...["<", "<=", ">", ">="].map((operator) => ({
    parent: "binaryExpression",
    operator,
    code: `if R ${operator} 3 {\n  say "a"\n}`,
    takes: ["integer"],
  })),
  ...["and", "or"].map((operator) => ({
    parent: "binaryExpression",
    operator,
    code: `if R ${operator} hostValue == 1 {\n  say "a"\n}`,
    takes: ["boolean"],
  })),
  { parent: "unaryExpression", code: 'if not R {\n  say "a"\n}', takes: ["boolean"] },
  {
    parent: "indexExpression",
    code: 'let xs = [1, 2, 3, 4, 5, 6, 7, 8]\nsay "${xs[R]}"',
    takes: ["integer"],
  },
  { parent: "typeTestExpression", code: 'if R is integer {\n  say "a"\n}', takes: ALL },
  {
    parent: "switchStatement",
    code: 'switch R {\n  case is integer {\n    say "a"\n  }\n}',
    takes: ALL,
  },
  { parent: "ifStatement", code: 'if R {\n  say "a"\n}', takes: ["boolean"] },
  { parent: "whileStatement", code: "while R {\n  exit\n}", takes: ["boolean"] },
  { parent: "repeatStatement", code: 'repeat R {\n  say "a"\n}', takes: ["integer"] },
  // (a conversion's value, whose text may not convert: the warning at the use, V30 §13)
  { parent: "callExpression", code: 'say "${toInteger(R)}"', takes: ["integer"], first: true },
  { parent: "sayStatement", code: "say R", takes: ALL },
  // (a say value's shown text, as the statement's, whose rows cover its kinds)
  {
    parent: "sayExpression",
    code: "let line = say R, instant",
    takes: ALL,
    only: "result",
    first: true,
  },
  { parent: "saveStatement", code: 'save R as "k"', takes: ALL },
  { parent: "letStatement", code: 'let n: integer = R\nsay "${n}"', takes: ["integer"] },
  { parent: "assignmentStatement", code: "R = hostValue", takes: ALL, only: "let" },
  {
    parent: "assignmentStatement",
    code: 'n = R\nsay "${n}"',
    pre: "let n: integer = 0\n",
    takes: ["integer"],
  },
  {
    parent: "assignmentStatement",
    code: 'n = R\nsay "${n}"',
    pre: "global n: integer = 0\n",
    takes: ["integer"],
  },
  {
    parent: "returnStatement",
    code: 'function g: integer {\n  return R\n}\nsay "${g()}"',
    takes: ["integer"],
    only: "result",
  },
  {
    parent: "callExpression",
    code: "g(R)",
    pre: 'function g(p: integer) {\n  say "${p}"\n}\n',
    takes: ["integer"],
  },
  {
    parent: "callExpression",
    code: "g(p: R)",
    pre: 'function g(p: integer) {\n  say "${p}"\n}\n',
    takes: ["integer"],
  },
  { parent: "expressionStatement", code: "R", takes: ALL, only: "result" },
];

/**
 * Each way a union leaves its written place, `R` its read, as a position: what its use takes (V30 §16, §18: `+` joins
 * two values of one kind, `/` gives a number, `indexOf` finds by `==`, which values of different kinds never are, a
 * `default:` of another type is an error where no written union receives it) and the limit by name the route meets: a
 * held read (`HELD`), or the base's own refusal of the form.
 */
const WAYS_OUT: readonly Position[] = [
  { parent: "an untyped let", code: 'let y = R\nsay "${y}"', takes: ALL, refusal: HELD },
  {
    parent: "a store into an untyped variable",
    code: 'let y = null\ny = R\nsay "${y}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "a store into an untyped global",
    code: 'global y = null\ny = R\nsay "${y}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "a store into an untyped parameter",
    code: 'function h(p) {\n  p = R\n  say "${p}"\n}\nh(1)',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "a store into a name a `for` declares too",
    code: 'for k, n in dict{ "a": 1 } {\n  say "${n}"\n}\nlet n: integer = 0\nn = R',
    takes: ["integer"],
  },
  {
    parent: "a return without a written result",
    code: 'function h {\n  return R\n}\nsay "${h()}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "an untyped parameter used only in interpolation",
    code: 'function h(p) {\n  say "${p}"\n}\nh(R)',
    takes: ALL,
  },
  {
    parent: "otherwise's left",
    code: 'let y = R otherwise 1\nsay "${y}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "otherwise's right",
    code: 'let y = hostValue otherwise R\nsay "${y}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "a method's argument",
    code: 'let xs = ["a"]\nsay "${xs.indexOf(R)}"',
    takes: ALL,
    refusal: HELD,
  },
  {
    parent: "a built-in function's argument",
    code: 'say "${floor(R)}"',
    takes: ["integer"],
    refusal: { sentence: BUILT_IN, kinds: EVERY },
  },
  {
    parent: "a conversion's default",
    code: 'say "${toInteger("!", default: R)}"',
    takes: ["integer"],
  },
  ...[
    ["a list's cell", 'let q = ["a", R]\nsay "${q[0]}"'],
    ["a nested list's cell", 'let q = [["a"], [R]]\nsay "${q[0][0]}"'],
    ["an object's cell", 'let q = [{ x: "a" }, { x: R }]\nsay "${q[0].x}"'],
    ["a dict's value", 'let q = dict{ "k": R }\nsay "${q.length}"'],
  ].map(([parent, code]) => ({ parent: parent!, code: code!, takes: ALL, refusal: CELL_HELD })),
  { parent: "a choice's option", code: 'say "${askChoice R, 4}"', takes: ALL, refusal: HELD },
  ...["-", "*"].map((operator) => ({
    parent: `${operator}'s operand`,
    code: `let n: integer = R ${operator} 2`,
    takes: ["integer"],
  })),
  // (a `+` takes a read whose operator error stands, V30's, else holds it: its sum may carry the union on, #3965)
  {
    parent: "+'s operand",
    code: "let n: integer = R + 2",
    takes: ["integer"],
    refusal: { sentence: HELD.sentence },
  },
  { parent: "%'s operand", code: "let n: integer = R % 2", takes: ["integer"], refusal: HELD },
  { parent: "/'s operand", code: "let n: number = R / 2", takes: ["integer"], refusal: HELD },
  ...["-", "+"].map((operator) => ({
    parent: `unary ${operator}`,
    code: `let n: integer = ${operator}R`,
    takes: ["integer"],
    refusal: HELD,
  })),
  { parent: "a member's receiver", code: "let n: integer = R.length", takes: ["string"] },
  {
    parent: "a method's receiver",
    code: 'let t: string = R.trim()\nsay "${t}"',
    takes: ["string"],
  },
  { parent: "an element's receiver", code: 'let t: string = R[0]\nsay "${t}"', takes: ["string"] },
  { parent: "+=", code: "R += 1", takes: ["integer"], only: "let" },
  { parent: "+='s value", code: "let n: integer = 0\nn += R", takes: ["integer"] },
  { parent: "-='s value", code: "let n: integer = 0\nn -= R", takes: ["integer"], refusal: HELD },
  { parent: "-=", code: "R -= 1", takes: ["integer"], only: "let", refusal: HELD },
  // (a callee: V30 §16 calls a function alone, the error before any hold)
  { parent: "a value callee", code: "R()", takes: [], only: "let" },
];

/** Where the union is written, read as `r` or as the call `f()`. */
const ROOTS = {
  let: { head: (type: string) => `let r: ${type} = hostValue\n`, read: "r" },
  result: { head: (type: string) => `function f: ${type} {\n  return hostValue\n}\n`, read: "f()" },
} as const;

const indent = (code: string): string =>
  code
    .split("\n")
    .map((line) => `  ${line}`)
    .join("\n");

interface Row {
  readonly id: string;
  readonly source: string;
  /** V30's error at the read. */
  readonly error: boolean;
  /** The read's offset in `source`. */
  readonly at: number;
  /** The refusal the route may answer with instead, or with `held` must. */
  readonly refusal?: string;
  readonly held?: true;
  /** A kind reaching the read that its use does not take, where V30 errs. */
  readonly outsider?: string;
}

/** A row's source: the position's declarations, the root, and its code with the read, under a guard if any. */
function row(
  id: string,
  pre: string,
  head: string,
  body: string,
  read: string,
  error: boolean,
): Row {
  const marked = body.replace(/\bR\b/u, "\u0000").replace(/\bR\b/gu, read);
  const before = `${pre}${head}`;
  const at = before.length + marked.indexOf("\u0000");
  return { id, source: `${before}${marked.replace("\u0000", read)}\nexit\n`, error, at };
}

/** The rows of `positions` over `forms`, with a type-tested read's row (`under`) for the first form and each repeated. */
function positionRows(positions = POSITIONS, forms = FORMS, under = true): Row[] {
  const made: Row[] = [];
  for (const [index, { type, members, repeated }] of forms.entries()) {
    const first = members[0]!;
    for (const [root, { head, read }] of Object.entries(ROOTS))
      for (const position of positions) {
        if (position.only !== undefined && position.only !== root) continue;
        if (position.first === true && index !== 0) continue;
        // (a repeated spelling: one representative read at each root, and its guarded read)
        if (repeated === true && position.parent !== "sayStatement") continue;
        const name = `${type} / ${root} / ${position.parent} ${position.operator ?? ""}: ${position.code}`;
        const takes = (kinds: readonly string[]): boolean =>
          position.takes === ALL || kinds.every((kind) => position.takes.includes(kind));
        // (the base's refusal: where V30 errs, or where a kind it names reaches)
        const refused = (kinds: readonly string[]): Partial<Row> => {
          const { sentence, kinds: when, held } = position.refusal ?? {};
          const applies =
            when === undefined ? !takes(kinds) : kinds.some((kind) => when.includes(kind));
          return sentence !== undefined && applies
            ? { refusal: sentence, ...(held === true ? { held } : {}) }
            : {};
        };
        const outsider = (kinds: readonly string[]): Partial<Row> => {
          const kind = kinds.find((each) => !takes([each]));
          return kind === undefined ? {} : { outsider: kind };
        };
        made.push({
          ...row(name, position.pre ?? "", head(type), position.code, read, !takes(members)),
          ...refused(members),
          ...outsider(members),
        });
        // (V30 §13: a type test narrows `r` to the tested member in its arm)
        if (
          under &&
          (index === 0 || repeated === true) &&
          root === "let" &&
          position.parent !== "assignmentStatement"
        )
          made.push({
            ...row(
              `${name} (under is ${first})`,
              position.pre ?? "",
              head(type),
              `if r is ${first} {\n${indent(position.code)}\n}`,
              read,
              !takes([first]),
            ),
            ...refused([first]),
            ...outsider([first]),
          });
      }
  }
  return made;
}

/** Whether an answer has an error or a warning whose span holds the read at `at`. */
const flaggedAt = (answer: Answer, at: number, read: string): boolean =>
  "items" in answer &&
  answer.items.some(
    (item) => item.severity !== "info" && item.start <= at && item.end >= at + read.length,
  );

/** A host value of each kind a form names (`createFreshGeneratedState` takes each). */
const DATE = { year: 2026, month: 11, day: 25 };
const TIME = { hour: 12, minute: 0, second: 0, millisecond: 0 };
const HOST: Readonly<Record<string, SerializableRuntimeValue>> = {
  integer: 7,
  string: "x",
  boolean: true,
  null: null,
  duration: wholeDuration(2000),
  calendarDuration: calendarDuration({ months: 1, days: 0, milliseconds: 0 }),
  angle: { kind: "angle", degrees: 30 },
  date: { kind: "date", ...DATE },
  time: { kind: "time", ...TIME },
  datetime: { kind: "datetime", ...DATE, ...TIME },
  absoluteDateTime: { kind: "absoluteDateTime", epochMilliseconds: 0 },
};

/**
 * Whether `source`'s plan, run with a host value of `kind`, a kind the read's use does not take, fails on the read's
 * line: a warning stands for V30's error only where the run stops the value there (#4194), by a check or by the
 * operation's own.
 */
function stoppedAt(source: string, at: number, kind: string): boolean {
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  const offset = Number(
    /@(\d+)/u.exec(runGlobals(plan!, { hostValue: HOST[kind]! }).failure ?? "")?.[1],
  );
  const lineStart = source.lastIndexOf("\n", at - 1) + 1;
  const lineEnd = source.indexOf("\n", at);
  return offset >= lineStart && offset < lineEnd;
}

/** The rows whose candidate answer is not their V30 answer or the limit they may meet. */
function wrongAnswers(rows: readonly Row[]): string[] {
  const wrong: string[] = [];
  for (const each of rows) {
    const read = each.source.startsWith("f()", each.at) ? "f()" : "r";
    const candidate = candidateAnswer(each.source);
    if ("refused" in candidate) {
      if (candidate.refused !== each.refusal || (each.held === true && candidate.start !== each.at))
        wrong.push(`${each.id}: refused ${candidate.refused} at ${candidate.start}`);
    } else if (each.held === true) wrong.push(`${each.id}: not held`);
    else if (each.error ? !flaggedAt(candidate, each.at, read) : !candidate.plan)
      wrong.push(`${each.id}: ${each.error ? "nothing at the read" : "no plan"}`);
    else if (each.error && candidate.plan && !stoppedAt(each.source, each.at, each.outsider!))
      wrong.push(`${each.id}: a warning whose run lets ${each.outsider} through`);
  }
  return wrong;
}

test("a written scalar root union's read at each admitted position answers as V30 says", () => {
  assert.deepEqual(wrongAnswers(positionRows()), []);
});

test("every way a written scalar root union's read leaves its place answers as V30 says, or meets its form's limit by name", () => {
  assert.deepEqual(wrongAnswers(positionRows(WAYS_OUT, [FORMS[0]!], false)), []);
});

test("every admitted position and fixed-result operator of the screen has a row", () => {
  const screen = readFileSync("src/type-inference/core/slice-syntax/union-reads.ts", "utf8");
  const admitted = /^function unionReadAdmitted\([\s\S]*?^\}/mu.exec(screen)?.[0] ?? "";
  const operators = /^const FIXED_RESULT_OPERATORS[\s\S]*?\]\);/mu.exec(screen)?.[0] ?? "";
  const cases = [...admitted.matchAll(/case "(\w+)"/gu)].map((match) => match[1]!);
  assert.ok(cases.length > 0 && admitted.includes("operandSet(parent, reads).has(read)"));
  assert.deepEqual(
    [...new Set(["operand set", ...cases])].sort(),
    [...new Set(POSITIONS.map((position) => position.parent))].sort(),
  );
  assert.deepEqual(
    [...operators.matchAll(/^ {2}"([^"]+)"/gmu)].map((match) => match[1]).sort(),
    POSITIONS.flatMap((position) => position.operator ?? []).sort(),
  );
});

/** The refusal a source meets on the candidate route, or `plan`, or `no plan` for its errors. */
const refusalOf = (source: string): string => {
  const candidate = candidateAnswer(source);
  return "refused" in candidate ? candidate.refused : candidate.plan ? "plan" : "no plan";
};

test("a union holding a number keeps the base's refusal: its written type but a let's or a result's own number beside other families, and a root union's read where the base refused it (ruling 92040 point 7, #6140)", () => {
  for (const source of [
    "let r: integer | number = hostValue",
    "let r: (number | string)[] = hostValue",
    'function f(v: number | string) {\n  say "${v}"\n}',
  ])
    assert.equal(refusalOf(`${source}\nexit\n`), "this written type", source);
  // (a root union the base takes, whose collection holds a number)
  const root = "let r: number[] | string = hostValue\n";
  for (const code of ["let copy = r", 'say "${pow(-2, r[0] * 1)}"'])
    assert.equal(refusalOf(`${root}${code}\nexit\n`), "this read of a written union", code);
  // (V30 §16: a list holds one type, so no part of `r` stands beside a whole number)
  assert.equal(refusalOf(`${root}let cell = [1, r]\nexit\n`), "no plan");
  // (and a copy of a union without one into an open place, clause 3)
  assert.equal(
    refusalOf('let choices: (integer | string)[] = [1, "a"]\nlet copied: list = choices\nexit\n'),
    "this read of a written union",
  );
});

/** A `let` written `number` beside other families (#6140, r4-537), read by `uses`. */
const besideNumber = (type: string, ...uses: string[]): string =>
  [`let u: ${type} = hostValue`, ...uses, "exit", ""].join("\n");
/** A function whose result is written `number` beside other families (#6140), its value the host's, read by `uses`. */
const resultBesideNumber = (type: string, ...uses: string[]): string =>
  [`function setting: ${type} {`, "  return hostValue", "}", ...uses, "exit", ""].join("\n");
/** A saved setting that may be text or a number, or missing (#7118). */
const SETTING = "string | number | null";

test("a let's or a result's number beside one or more of string, boolean and list, with null or without, passes the screen, and every other spelling keeps the base's written type (#6140, r4-537)", () => {
  for (const type of [
    "number | string",
    "string | number | null",
    "boolean | number",
    "null | number | boolean",
    "number | list",
    "list | null | number",
    "(number | string)",
    "number | string | boolean",
    "list | null | boolean | string | number",
  ])
    assert.equal(refusalOf(besideNumber(type, "say u")), "plan", type);
  for (const type of [
    "number | number | string",
    "integer | number | string",
    "string | number?",
    "number | object",
    "number | duration",
    "number | string | duration",
  ])
    assert.equal(refusalOf(besideNumber(type, "say u")), "this written type", type);
  // (a result's own type, the screen's one predicate at its second site)
  const result = (type: string): string => refusalOf(resultBesideNumber(type, "say setting()"));
  assert.equal(result("list | null | boolean | string | number"), "plan");
  assert.equal(result("number | string | duration"), "this written type");
});

test("each use that finishes such a read shows, compares, tests or converts the value V30 says, and a read one step outside keeps the refusal (#6140, r4-537)", () => {
  const uses = [
    "say u",
    "let m = say u",
    'say "L ${u}"',
    'if u == 4 { say "four" }',
    'if (u) != 4 { say "not four" }',
    'if u is integer { say "whole" }',
    'switch u {\n  case 4 { say "case four" }\n  default { say "case other" }\n}',
    "let k: integer = toInteger(u, default: -1)\nsay k",
  ];
  const source = besideNumber("string | number | null", ...uses);
  assert.equal(refusalOf(source), "plan");
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan);
  // (V30 §13: `toInteger` keeps the whole part, and gives its default for text that is no number and for `null`)
  assert.deepEqual(
    [4, 2.5, "high", null].map((hostValue) =>
      runGlobals(plan, { hostValue }).said.map((said) => said.text),
    ),
    [
      ["4", "4", "L 4", "four", "whole", "case four", "4"],
      ["2.5", "2.5", "L 2.5", "not four", "case other", "2"],
      ["high", "high", "L high", "not four", "case other", "-1"],
      ["null", "null", "L null", "not four", "case other", "-1"],
    ],
  );
  // (one step outside: a read that passes its value on, through arithmetic too, a conversion whose default the
  // known-value fold cannot know, a list's `${…}`, which selects an element, V30 §16; each but the last could carry a
  // whole `number` into an integer)
  for (const [type, use] of [
    ["string | number | null", "let copy = u\nsay copy"],
    ["string | number | null", 'repeat u { say "r" }'],
    ["string | number | null", 'repeat u * 1 { say "r" }'],
    [
      "string | number | null",
      "let d: number = 4.5\nd = 4\nlet k: integer = toInteger(u, default: d)\nsay k",
    ],
    ["number | list", 'say "${u}"'],
  ] as const)
    assert.equal(refusalOf(besideNumber(type, use)), "this read of a written union", use);
  // (V30 §13: the written type at the store has no text and no `null`, whatever carries the value there)
  for (const use of [
    "function same(x) {\n  return x\n}\nlet k: integer = same(u)\nsay k",
    'let k: integer = toInteger("x", default: u)\nsay k',
  ])
    assert.equal(refusalOf(besideNumber("string | number | null", use)), "no plan", use);
});

test("a call of such a result finishes where a let's read does, a call statement drops its value, and a call one step outside keeps the refusal (#6140)", () => {
  const uses = [
    "setting()",
    'say "after"',
    "say setting()",
    'say "L ${setting()}"',
    'if setting() == 4 { say "four" }',
    'if setting() is integer { say "whole" }',
    'switch setting() {\n  case 4 { say "case four" }\n  default { say "case other" }\n}',
    "let k: integer = toInteger(setting(), default: -1)\nsay k",
  ];
  const source = resultBesideNumber(SETTING, ...uses);
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan);
  assert.deepEqual(
    [4, 2.5, "high", null].map((hostValue) =>
      runGlobals(plan, { hostValue }).said.map((said) => said.text),
    ),
    [
      ["after", "4", "L 4", "four", "whole", "case four", "4"],
      ["after", "2.5", "L 2.5", "case other", "2"],
      ["after", "high", "L high", "case other", "-1"],
      ["after", "null", "L null", "case other", "-1"],
    ],
  );
  // (the returned value is checked against the written result, also where the call drops it, V30 §§12, 17)
  const misfit = runGlobals(plan, { hostValue: true });
  assert.match(misfit.failure ?? "", /^TSR058@/u);
  assert.deepEqual(misfit.said, []);
  for (const use of [
    "let copy = setting()\nsay copy",
    'repeat setting() * 1 { say "r" }',
    "function same(x) {\n  return x\n}\nsame(setting())",
  ])
    assert.equal(refusalOf(resultBesideNumber(SETTING, use)), "this read of a written union", use);
});

test("an ordering of such a read tested to a number compares it, and an untested one is V30's error that names the test, never a plan (#6140)", () => {
  const source = besideNumber(
    SETTING,
    'if u is number {\n  if u > 3 {\n    say "high"\n  } else {\n    say "low"\n  }\n}',
    'if u is number and 3 <= u {\n  say "at least three"\n}',
    'if u is not number {\n  exit\n}\nif u < 3 {\n  say "below three"\n}',
  );
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan);
  assert.deepEqual(
    [4, 2.5, "high", null].map((hostValue) =>
      runGlobals(plan, { hostValue }).said.map((said) => said.text),
    ),
    [["high", "at least three"], ["low", "below three"], [], []],
  );
  const untested = candidateAnswer(
    'let u: number | string = load("level", default: 0)\nif u > 3 {\n  say "high"\n}\nexit\n',
  );
  assert.ok(!("refused" in untested) && !untested.plan);
  assert.deepEqual(
    untested.items.flatMap((item) => (item.severity === "error" ? [item.code] : [])),
    ["TSV043"],
  );
  assert.match(
    untested.items.find((item) => item.severity === "error")?.sentence ?? "",
    /Check that 'u' is a number first/u,
  );
  // (outside data, which the core checks only when the script runs)
  assert.notEqual(
    refusalOf(besideNumber("number | string", 'if u > 3 {\n  say "high"\n}')),
    "plan",
  );
});

test("such a read stored whole into a let's or a result's equal or wider union plans, and a place without one of its members, or that place's own read at another use, is never a plan (#6140)", () => {
  const source = resultBesideNumber(
    SETTING,
    "function wider: boolean | string | number | null {\n  return setting()\n}",
    "let same: number | null | string = setting()",
    "say same",
    "let kept: string | number | null = null",
    "kept = setting()",
    'say "kept ${kept}"',
    "say wider()",
  );
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan);
  assert.deepEqual(
    [4, 2.5, "high", null].map((hostValue) =>
      runGlobals(plan, { hostValue }).said.map((said) => said.text),
    ),
    [
      ["4", "kept 4", "4"],
      ["2.5", "kept 2.5", "2.5"],
      ["high", "kept high", "high"],
      ["null", "kept null", "null"],
    ],
  );
  assert.equal(
    refusalOf(besideNumber(SETTING, "let w: null | string | number = u", "say w")),
    "plan",
  );
  // (V30 §13: a place without a member is the error that names the test, though the value comes from outside; a
  // whole-number use of the place too; and V30 §12: a `number` never reaches an integer, also through a `number` place)
  for (const use of [
    "let n: number = setting()\nsay n",
    "let n: number? = setting()\nsay n",
    "let w: number | boolean | null = setting()\nsay w",
    'let w: number | string | null = setting()\nrepeat w {\n  say "r"\n}',
  ])
    assert.notEqual(refusalOf(resultBesideNumber(SETTING, use)), "plan", use);
  const whole = "u = 4.0\nlet n: number = u\nlet k: integer = n\nsay k";
  assert.notEqual(refusalOf(besideNumber(SETTING, whole)), "plan");
});

test("where one literal key has a union receiver and a load without a written receiver, such a let keeps its written type but the base's number | string, which keeps its text's ${…} (#6140, #7118)", () => {
  const twice = (type: string, use: string): string =>
    [
      `let u: ${type} = load("level", default: null)`,
      use,
      'let mood: integer | string = load("mood", default: 0)',
      'let again = load("mood", default: 0)',
      "say again",
      "exit",
      "",
    ].join("\n");
  assert.equal(refusalOf(twice("string | number | null", "say u")), "this written type");
  assert.equal(refusalOf(twice("number | string | null", 'say "${u}"')), "this written type");
  assert.equal(refusalOf(twice("number | string", 'say "${u}"').replace("null)", '"a")')), "plan");
  assert.equal(
    refusalOf(twice("number | string", "say u").replace("null)", '"a")')),
    "this read of a written union",
  );
  // (ADR 0021 rule 6.2: a load without a receiver reads the key's declared union, whichever load comes first)
  assert.equal(
    refusalOf(
      `let q = load("level", default: 0)\nrepeat q { say "r" }\nlet level: ${SETTING} = load("level", default: null)\nsay level\nexit\n`,
    ),
    "this written type",
  );
  // (a result's finishing read stays held there; a call statement still drops its value)
  const held =
    'let mood: integer | string = load("mood", default: 0)\nlet again = load("mood", default: 0)\nsay again\n';
  assert.equal(
    refusalOf(held + resultBesideNumber(SETTING, "say setting()")),
    "this read of a written union",
  );
  assert.equal(refusalOf(held + resultBesideNumber(SETTING, "setting()")), "plan");
});

test("where every load of a key has a written receiver, such a let finishes its reads: a setting read twice and a reload after a save plan, as does a plain key loaded twice beside it (#7118)", () => {
  const level = `let level: ${SETTING} = load("level", default: null)`;
  for (const source of [
    `${level}\nsay level\nfunction scene {\n  let again: ${SETTING} = load("level", default: null)\n  say again\n}\nscene()\nexit\n`,
    `${level}\nsay level\nsave 3 as "level"\nlevel = load("level", default: null)\nsay level\nexit\n`,
    `${level}\nsay level\nlet a = load("plain", default: 0)\nlet b = load("plain", default: 1)\nsay a + b\nexit\n`,
  ])
    assert.deepEqual(candidateAnswer(source), { plan: true, items: [] }, source);
});

test("the narrower hold rests on a second written type of the key being an error, and on an identity call's store into a string | number | null let, whose declaration the screen admits by #3965's names alone, keeping its written type (#7118)", () => {
  const level = `let level: ${SETTING} = load("level", default: null)\nsay level\n`;
  const conflict = candidateAnswer(
    `${level}let w: integer = load("level", default: 0)\nsay w\nexit\n`,
  );
  assert.ok(!("refused" in conflict), "a refusal, not rule 6.2's error");
  assert.deepEqual(
    conflict.items.map(({ severity, code }) => `${severity} ${code}`),
    ["error TSV041"],
  );
  assert.equal(
    refusalOf(
      `function same(x) {\n  return x\n}\n${level}let w: ${SETTING} = same(load("level", default: null))\nsay w\nexit\n`,
    ),
    "this written type",
  );
});

test("a store an identity call would make its load's key declaration keeps its written type (design report 90610 clause 5)", () => {
  const pass = "function pass(given) {\n  return given\n}\n";
  for (const store of [
    'let score: integer | string | boolean = pass(load("score", default: 9))',
    'let score: integer | string | boolean = 1\nscore = pass(load("score", default: 9))',
  ])
    assert.equal(refusalOf(`${pass}${store}\nexit\n`), "this written type", store);
  // (a parameter's union, asked at its own root, as the reads' clauses ask it; a key in parentheses is a literal key)
  assert.equal(
    refusalOf(
      `${pass}function f(v: integer | string) {\n  v = pass(load("score", default: 9))\n  say "\${v}"\n}\nf(1)\nexit\n`,
    ),
    "this written type",
  );
  assert.equal(
    refusalOf(
      `${pass}let score: integer | string | boolean = pass(load(("score"), default: 9))\nexit\n`,
    ),
    "this written type",
  );
  assert.equal(
    refusalOf(
      'let score: integer | string | boolean = load("score", default: 9)\nsay "${score}"\nexit\n',
    ),
    "plan",
  );
  // (an interpolated key is computed, V30 §25: no declaration)
  assert.equal(
    refusalOf(
      `${pass}let k = "score"\nlet score: integer | string | boolean = pass(load("\${k}", default: 9))\nexit\n`,
    ),
    "plan",
  );
});

test("a judged union read as an index key gives the fitting member's element and stops a misfit at the key", () => {
  const source =
    'function f(k: integer | string) {\n  let xs = [10, 20]\n  say "${xs[k]}"\n}\nf(hostValue)\nexit\n';
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan);
  assert.deepEqual(
    runGlobals(plan, { hostValue: 1 }).said.map((said) => said.text),
    ["20"],
  );
  const key = source.indexOf("k]");
  assert.equal(runGlobals(plan, { hostValue: "a" }).failure, `TSR024@${key}:${key + 1}`);
});

test("a read the base's screen admits keeps the base's answer, and a narrowed or defaulted use warns of none (ruling 91623)", () => {
  const uses = (source: string): string[] => {
    const candidate = candidateAnswer(source);
    assert.ok(!("refused" in candidate) && candidate.plan, source);
    return candidate.items.filter((item) => item.code === "TSV078").map((item) => item.code);
  };
  for (const source of [
    'showPermanentButton "Try" {\n  let r: integer | string = 1\n  let copy = r\n  say "${copy}"\n}\nexit\n',
    'let loudness: integer | string = 1\nplayAudio(file: "tone.mp3", volume: loudness)\nexit\n',
    'let key: string | integer = "score"\ndelete key\nexit\n',
    'let r: integer | string = hostValue\nsay "${toString(r)}"\nexit\n',
    'let r: integer | string = hostValue\nsay "${toInteger(r, default: 10)}"\nexit\n',
    'let b: integer | boolean = true\nsay "${toInteger(b, default: 10)}"\nexit\n',
    'let r: integer | string | boolean = hostValue\nif r is string {\n  say "${toString(r)} ${r.length}"\n}\nexit\n',
    "let key: integer | string | boolean = hostValue\nif key is string {\n  delete key\n}\nexit\n",
  ])
    assert.deepEqual(uses(source), [], source);
  assert.deepEqual(uses('let r: integer | string = hostValue\nsay "${toInteger(r)}"\nexit\n'), [
    "TSV078",
  ]);
});

test("a selection of a function's written union result is the result's read: held where no written place takes it, and a call statement drops the result (design report 90610 clause 1, #6140)", () => {
  const make = 'function make: (integer | string)[] {\n  return [1, "second"]\n}\n';
  assert.equal(refusalOf(`${make}let copy = make()[1]\nexit\n`), "this read of a written union");
  assert.equal(refusalOf(`${make}let cell = [1, make()[1]]\nexit\n`), CELL_READ);
  assert.equal(refusalOf(`${make}say "\${make()[1]}"\nexit\n`), "plan");
  // (a call statement drops the result: no use meets it, #6140)
  assert.equal(refusalOf(`${make}make()\nexit\n`), "plan");
});

test("an identity call's argument is no written place: a tested read through it is held, its twin plans; an untested one is the error its twin is (design report 90610 clause 3)", () => {
  const root = "let r: integer | string = hostValue\n";
  const pass = "function pass(given) {\n  return given\n}\n";
  const tested = (value: string): string =>
    `${pass}${root}if r is integer {\n  let n: integer = ${value}\n  say n\n}\nexit\n`;
  assert.equal(refusalOf(tested("pass(r)")), "this read of a written union");
  assert.equal(refusalOf(tested("r")), "plan");
  // (V30 §13: an operation on a union is allowed when every member supports it)
  for (const value of ["pass(r)", "r"])
    assert.equal(refusalOf(`${pass}${root}let n: integer = ${value}\nexit\n`), "no plan", value);
});

test("a judged union's read plans as a say's shown value, in either form, and stays held at its pacing and through an identity call (V30 §16)", () => {
  const relay = "function relay(given) {\n  return given\n}\n";
  for (const source of [
    'function f(x: integer | string) {\n  say x\n}\nf(1)\nf("a")',
    'let xs: (integer | string)[] = [1, "a"]\nsay xs[1]',
    'let x: object | string = "a"\nlet m = say x',
    `${relay}let x: object | string = "a"\nsay load("palette", default: relay(x))`,
  ])
    assert.equal(refusalOf(`${source}\nexit\n`), "plan", source);
  assert.equal(
    refusalOf('let x: object | string = "a"\nsay "b", x\nexit\n'),
    "an operand its instruction does not take",
  );
  assert.equal(
    refusalOf(`${relay}let x: object | string = "a"\nsay relay(x)\nexit\n`),
    "this read of a written union",
  );
});

test("a variable's union read whole as a literal key's load default, also through an identity call, is judged at the load's consumer by its written kinds (rulings 92346, 92481)", () => {
  const same = "function same(value) {\n  return value\n}\n";
  const root = "let r: boolean | string | null = true\n";
  const compiled = (code: string) => {
    const source = `${same}${root}${code}\nexit\n`;
    return { source, refusal: refusalOf(source) };
  };
  // (ADR 0021 rule 6.2: the default gives the variable's written type, whatever it holds at that line, so the key holds
  // each member and a saved text fits; a stored value outside it is absent, V30 §25)
  for (const code of [
    'r = "${load("k", default: same(r))}"\nsay "${r}"',
    'let s: boolean | string | null = load("k", default: same(r))\nsay "${s}"',
  ]) {
    const { source, refusal } = compiled(code);
    assert.equal(refusal, "plan", code);
    const { plan } = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: [] },
      CORE_BACKEND,
    );
    assert.deepEqual(
      [undefined, "x", false, 4].map((value) =>
        runGlobals(plan!, {}, value === undefined ? [] : [{ key: "k", value }]).said.map(
          (said) => said.text,
        ),
      ),
      [["true"], ["x"], ["false"], ["true"]],
      code,
    );
  }
  for (const code of [
    'r = "${load("k", default: r)}"\nsay "${r}"',
    'save "x" as "k"\nsay "${load("k", default: same(r))}"',
  ])
    assert.equal(compiled(code).refusal, "plan", code);
  // (a declaration elsewhere the default does not fit, and a save outside its type: V30 §25, ADR 0021 rules 6.4, 7.3)
  for (const code of [
    'let n: integer = load("k", default: 0)\nsay "${load("k", default: same(r))}"',
    'save 4 as "k"\nsay "${load("k", default: same(r))}"',
  ])
    assert.equal(compiled(code).refusal, "no plan", code);
  // (held: an untyped receiver, a computed key, a load handed to an untyped parameter, an element's read, which is no
  // variable (rule 6.2); and a run-checked row some written member fails, narrowed at that line or not)
  for (const code of [
    'let s = load("k", default: same(r))\nsay "${s}"',
    'let i = 1\nsay "${load("k${i}", default: same(r))}"',
    'function f(v) {\n  say "${v}"\n}\nf(load("k", default: r))',
    'let xs: (boolean | string)[] = [true]\nsay "${load("k", default: xs[0])}"',
  ])
    assert.equal(compiled(code).refusal, "this read of a written union", code);
  for (const code of [
    'let r: integer | string = 1\nif r is integer {\n  say "${toInteger(load("k", default: r))}"\n}',
    'let r: integer | string = load("seed", default: 1)\nsay "${toInteger(load("k", default: r))}"',
  ])
    assert.equal(refusalOf(`${code}\nexit\n`), "this read of a written union", code);
});

test("a function result's union of three kinds plans with its members' check", () => {
  // (#3965's names, decision 90254; V30 §18: outside data is checked at its store against the written type)
  for (const [type, members] of [
    ["integer | string | boolean", "boolean|integer|string"],
    ["integer | string | boolean?", "boolean|integer|null|string"],
  ]) {
    const { plan } = compileProjectWithBackend(
      [{ path: "main.tease", source: `${ROOTS.result.head(type!)}say f()\nexit\n` }],
      { globals: ["hostValue"] },
      CORE_BACKEND,
    );
    assert.deepEqual(
      plan === null ? null : planCheckList(plan).map((check) => check.type),
      [members],
      type,
    );
  }
});

test("a written union that repeats a leaf plans with its distinct members' check", () => {
  // (V30 §13: a repeated member adds no value; V30 §18: outside data is checked at its store against the written type)
  const checks = [
    ["integer | string | integer", "integer|string"],
    ["(integer | string | null)?", "integer|null|string"],
    ["(integer | string)??", "integer|null|string"],
  ].flatMap(([type, distinct]) =>
    Object.values(ROOTS).map(({ head, read }) => {
      const { plan } = compileProjectWithBackend(
        [{ path: "main.tease", source: `${head(type!)}say ${read}\nexit\n` }],
        { globals: ["hostValue"] },
        CORE_BACKEND,
      );
      return [
        type,
        plan === null ? null : planCheckList(plan).map((check) => check.type),
        distinct,
      ];
    }),
  );
  assert.deepEqual(
    checks.map(([type, found]) => [type, found]),
    checks.map(([type, , distinct]) => [type, [distinct]]),
  );
});

test("a storage key a repeated written union declares is loaded again as its distinct members", () => {
  // (ADR 0021 §6.2: a typed `let` whose initializer is a literal key's load declares the key's type, here the distinct
  // members, V30 §13; a second load of the key checks the stored value against it)
  const source = `let seed: integer | string | integer = load("tower", default: 1)\nsay load("tower", default: 2)\nsay "\${seed}"\nexit\n`;
  const candidate = candidateAnswer(source);
  assert.ok(
    !("refused" in candidate) &&
      candidate.plan &&
      candidate.items.every((item) => item.severity !== "error"),
    JSON.stringify(candidate),
  );
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.deepEqual(
    planCheckList(plan!).flatMap((check) =>
      check.field === "storageLoad.type" ? [[check.line, check.type]] : [],
    ),
    [
      [1, "integer|string"],
      [2, "integer|string"],
    ],
  );
});

test("a written union of 200,000 repeated leaves, stored and copied, plans", () => {
  // (a union this wide passes V8's argument limit where its members are passed as arguments to one call)
  const type = Array.from({ length: 200_000 }, (_, at) =>
    at % 2 === 0 ? "integer" : "string",
  ).join(" | ");
  const { plan, diagnostics } = compileProjectWithBackend(
    [
      {
        path: "main.tease",
        source: `let x: ${type} = hostValue\nlet c: integer | string = x\nsay "\${c}"\nexit\n`,
      },
    ],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(plan !== null, diagnostics.map((each) => each.code).join(", "));
});

test("a guarded use of a written union's outside data runs the member and stops an outsider at the ingress", () => {
  const source = `let x: integer | string = hostValue\nif x is integer {\n  let narrowed: integer = x\n  say "\${narrowed}"\n}\nexit\n`;
  const result = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    { globals: ["hostValue"] },
    CORE_BACKEND,
  );
  assert.ok(result.plan !== null);
  assert.deepEqual(
    runGlobals(result.plan, { hostValue: 7 }).said.map((said) => said.text),
    ["7"],
  );
  const outsider = runGlobals(result.plan, { hostValue: { kind: "list", items: [] } });
  assert.equal(outsider.status, "failed");
  assert.match(outsider.failure ?? "", /^TSR058@/);
});

test("a cell a loop rotates keeps the member no route brings to the use, with no error", () => {
  const source = [
    "let c0: integer | string = 0",
    "let c1: integer | string = 0",
    "let c2: integer | string = 0",
    "repeat 3 {",
    "  c0 = c1",
    "  c1 = c2",
    "  c2 = c0",
    '  c0 = "key"',
    "}",
    "let w: integer = c1",
    "exit",
    "",
  ].join("\n");
  const candidate = candidateAnswer(source);
  assert.ok(!("refused" in candidate), source);
  assert.ok(
    candidate.items.every((item) => item.severity !== "error"),
    source,
  );
});

test("a call of a function whose written result is no union is no union's read", () => {
  const candidate = candidateAnswer(
    'function g: integer {\n  return 1\n}\nlet y = [g()]\nsay "${y[0]}"\nexit\n',
  );
  assert.ok(!("refused" in candidate) && candidate.plan);
});

test("a while condition of 130,000 parts is screened without a native stack overflow", () => {
  // (the screen walks a condition's parts for union tests: an argument spread of them overflowed the stack)
  const source = `while [${"1, ".repeat(130_000)}1] == [] {\n  exit\n}\nexit\n`;
  const { program } = parse(source);
  const files = [{ path: "main.tease", source, program, picks: new Map() }];
  assert.deepEqual([...syntaxRefusals(files, new Set())], []);
});

/**
 * The tests the route's narrowing reads from a condition (`conditionShape`, through `not`, `and` and `or`), by shape,
 * each a `while` condition with the read `R`, and one below an operand `expressionChildren` walks from the root.
 */
const WHILE_TESTS: Readonly<
  Record<Exclude<ConditionShape["kind"], "literal" | "other">, readonly string[]>
> = {
  type: ["R is integer", "R is not integer"],
  null: ["R == null", "R != null", "null == R", "(null != R)"],
  not: ["not (R is integer)"],
  and: ["R is integer and hostValue == 1"],
  or: ["hostValue == 1 or R == null"],
};
const BELOW = ["(R is integer) == true"];

test("each test the narrowing reads from a while condition of a written union plans: a test takes any kind (V30 §13)", () => {
  const wrong: string[] = [];
  for (const [shape, conditions] of Object.entries(WHILE_TESTS))
    for (const condition of [...conditions, ...(shape === "type" ? BELOW : [])])
      for (const [root, { head, read }] of Object.entries(ROOTS)) {
        const each = row(
          condition,
          "",
          head("integer | string | null"),
          `while ${condition} {\n  exit\n}`,
          read,
          false,
        );
        const parsed = parse(each.source).program.statements.find(
          (s) => s.kind === "whileStatement",
        );
        const top =
          parsed?.kind === "whileStatement" ? conditionShape(parsed.condition).kind : null;
        if (!BELOW.includes(condition) && top !== shape)
          wrong.push(`${condition}: its shape is ${top}`);
        const candidate = candidateAnswer(each.source);
        if ("refused" in candidate || !candidate.plan)
          wrong.push(`${root} / ${condition}: ${JSON.stringify(candidate)}`);
      }
  assert.deepEqual(wrong, []);
});

/** A run of `plan` that answers its one ask No, or presses its one button, so that a `while` on it ends. */
function answeredRun(plan: InstructionPlan, hostValue: SerializableRuntimeValue) {
  const { events: first, session } = firstStop(plan, { globals: { hostValue } });
  const events = [...first];
  const action = session.view().foregroundAction;
  if (action?.kind === "interaction") {
    const completed = session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      ...(action.interactionKind === "button"
        ? { interactionKind: "button", payload: { kind: "activate" } }
        : { interactionKind: "choice", payload: { kind: "selectedOption", optionIndex: 1 } }),
    });
    events.push(...completed.events, ...session.run().events);
  }
  const failure = events.find((event) => event.kind === "runtimeFailure");
  return {
    line: failure?.kind === "runtimeFailure" ? failure.span.start.line + 1 : null,
    said: events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
  };
}

test("a written union's test inside an ask's or a button's text in a while condition is a read at its own position", () => {
  // (V30 §§13, 20: the condition is the answer, so the loop narrows nothing, and the use after it, which only
  // `integer` fits, is the error; a `let` root warns and stops another kind on the use's line, #4194)
  const carriers = [
    (t: string) => `while askBoolean "Test: \${${t}}" {\n  exit\n}\n`,
    (t: string) => `while (showButton "Test: \${${t}}") == null {\n  exit\n}\n`,
  ];
  const wrong: string[] = [];
  for (const carrier of carriers)
    for (const [root, { head, read }] of Object.entries(ROOTS))
      for (const t of ["R is integer", "R == null", "(null != R)"]) {
        const before = `${head("integer | string | null")}${carrier(t.replace("R", read))}`;
        const source = `${before}let n: integer = ${read}\nsay "\${n}"\nexit\n`;
        const at = before.length + "let n: integer = ".length;
        const line = before.split("\n").length;
        const candidate = candidateAnswer(source);
        const id = `${root} / ${carrier("T").split(" ")[1]} / ${t}`;
        if ("refused" in candidate || !flaggedAt(candidate, at, read))
          wrong.push(`${id}: ${JSON.stringify(candidate)}`);
        else if (root === "result" ? candidate.plan : !candidate.plan)
          wrong.push(`${id}: plan ${candidate.plan}`);
        else if (root === "let") {
          const { plan } = compileProjectWithBackend(
            [{ path: "main.tease", source }],
            { globals: ["hostValue"] },
            CORE_BACKEND,
          );
          const member = answeredRun(plan!, 7);
          const outsider = answeredRun(plan!, "x");
          if (member.line !== null || member.said.at(-1) !== "7")
            wrong.push(`${id}: 7 ${JSON.stringify(member)}`);
          if (outsider.line !== line) wrong.push(`${id}: text ${JSON.stringify(outsider)}`);
        }
      }
  assert.deepEqual(wrong, []);
});
