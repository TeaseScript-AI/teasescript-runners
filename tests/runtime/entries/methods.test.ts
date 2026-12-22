import assert from "node:assert/strict";
import { changesEntries, DICT_METHODS } from "../../../src/dict-operations.js";
import {
  LIST_METHODS,
  listMethod,
  receiverChangingMethodNames,
} from "../../../src/list-methods.js";
import { planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan, InstructionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  callOf,
  corePlan,
  defaultConstant,
  ending,
  facts,
  first,
  HOST,
  moduleText,
  named,
  ownEnding,
  playModule,
  program,
  say,
} from "./hand-written.js";

// `rt.method` in generated code written by hand: `say hostValue.<method>(…), instant` with the receiver and arguments
// read from the host's globals or written as literals, each play checked against its expected row (recorded once from
// the interpreter), its own ending named.

const test = expectedTest(import.meta.url);

const GLOBALS = { globals: ["hostValue", "hostOther"] };

/** How a list index is named in a message, as the generator's `writtenIndex` names it. */
function writtenIndex(expression: ExpressionPlan, plan: InstructionPlan): string | null {
  if (expression.kind === "literal")
    return typeof expression.value === "number" ? String(expression.value) : null;
  return planLabel(expression, plan);
}

/**
 * `say <call>, instant` and `exit`, `call` a method of `hostValue`, played for the host's globals:
 * the play's ending and its own (`halted`, or the failure's code and message). `changing` passes an argument that
 * adds `null` to the receiver in place while it is evaluated, as `hostValue.add(null)` does. `selected`, JavaScript over
 * the native receiver `r`, is the element a defaulted call must give itself; generated code throws when it gives another.
 */
async function compared(
  call: string,
  hostValue: SerializableRuntimeValue,
  {
    hostOther = null,
    changing = false,
    selected,
    warnings = [],
  }: {
    readonly hostOther?: SerializableRuntimeValue;
    readonly changing?: boolean;
    readonly selected?: string;
    readonly warnings?: readonly string[];
  } = {},
): Promise<{ readonly verdict: string; readonly own: string }> {
  const { plan, table } = program(`say ${call}, instant\nexit`, GLOBALS, warnings);
  const name = /\.(\w+)\(/u.exec(call)![1]!;
  const { index, call: expression } = callOf(plan, name);
  assert.ok(expression.callee.kind === "property");
  const constants: unknown[] = [];
  const pool = (value: unknown): string => `K[${constants.push(value) - 1}]`;
  const read = (operand: ExpressionPlan): string => {
    const place = table.place(index, operand.span);
    if (operand.kind === "identifier")
      return `rt.global(${pool({ name: operand.name })}, ${place})`;
    if (operand.kind === "literal") return JSON.stringify(operand.value);
    assert.ok(changing && operand.kind === "call");
    return `(rt.global(${pool({ name: "hostValue" })}, ${place}).push(null), null)`;
  };
  const written = expression.arguments.filter(
    (argument) => !(argument.kind === "named" && argument.name === "default"),
  );
  const firstPositional = written.find((argument) => argument.kind === "positional")?.value;
  const defaulted = written.length < expression.arguments.length;
  const methodConstant = pool({
    name,
    names: written.map((argument) => (argument.kind === "named" ? argument.name : null)),
    labels: written.map((argument) => planLabel(argument.value, plan)),
    index:
      firstPositional === undefined
        ? null
        : {
            place: table.place(index, firstPositional.span),
            label: writtenIndex(firstPositional, plan),
            name: planLabel(firstPositional, plan),
            literal: firstPositional.kind === "literal",
          },
    indexCheck: expression.indexCheck === true,
    receiver: { label: planLabel(expression.callee.object, plan) },
    ...(defaulted ? { defaulted: true } : {}),
  });
  const receiver = selected === undefined ? read(expression.callee.object) : "r";
  const callCode = `rt.method(${methodConstant}, ${table.place(index, expression.span)}, ${receiver}, [${written.map((argument) => read(argument.value)).join(", ")}])`;
  let text = callCode;
  const shownValue = first(plan, "say").instruction.value;
  if (shownValue.kind === "property") {
    const object = pool({ name: shownValue.name, object: facts(plan, table, index, expression) });
    text = `rt.property(${object}, ${table.place(index, shownValue.span)}, ${callCode})`;
  }
  if (defaulted) {
    const ended = defaultConstant(plan, expression, "get");
    const fallback = expression.arguments.find(
      (argument) => argument.kind === "named" && argument.name === "default",
    )!.value;
    const at = table.place(ended.instruction === -1 ? index : ended.instruction, ended.span);
    // With `selected`, the receiver is read once into `r`, and the selection must be its element itself.
    const [head, check] =
      selected === undefined
        ? ["", ""]
        : [
            `const r = ${read(expression.callee.object)}; `,
            `if (owed || v !== ${selected}) throw new Error("get gave no element of its receiver."); `,
          ];
    text = `(() => { ${head}let [v, owed] = ${callCode}; ${check}if (owed) v = rt.acceptDefault(${pool(ended.constant)}, ${at}, v, ${read(fallback)}); return v; })()`;
  }
  const shown = say(plan, table, 0, text, constants.length);
  constants.push(shown.constant);
  const exit = `return rt.exit(null, ${table.place(first(plan, "exit").index)});`;
  const fresh = { seed: 7, globals: { hostValue, hostOther } };
  const trace = await playModule(
    plan,
    table,
    moduleText(`${shown.code} ${exit}`, constants),
    fresh,
  );
  return { verdict: ending(trace), own: ownEnding(trace) };
}

const halted = { verdict: "halted", own: "halted" };
const failed = (result: { verdict: string; own: string }, code: RegExp) => {
  assert.equal(result.verdict, "failed");
  assert.match(result.own, code);
};

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});

/** The warning a host value's method call gets, and a `get` with a default's three. */
const ONE = { warnings: ["TSV043"] };
const GET = ["TSV043", "TSV043", "TSV043"];

test("a text, date or range receiver's method runs today's rule", async () => {
  assert.deepEqual(await compared('hostValue.split(",")', "a,b", ONE), halted);
  failed(await compared("hostValue.take(1)", "a", ONE), /^TSR016 /u);
  const date: SerializableRuntimeValue = { kind: "date", year: 2026, month: 11, day: 16 };
  assert.deepEqual(await compared("hostValue.toISO()", date, ONE), halted);
  const range: SerializableRuntimeValue = { kind: "range", start: 1, end: 3, inclusive: true };
  assert.deepEqual(await compared("hostValue.toList()", range, ONE), halted);
  // Another value has no method the library calls.
  failed(await compared("hostValue.contains(1)", 3, ONE), /^TSR016 /u);
});

test("a list's reads run today's rule on a copy, and its get reads the list itself", async () => {
  const numbers = list(3, 1, 2);
  assert.deepEqual(await compared("hostValue.indexOf(2)", numbers, ONE), halted);
  assert.deepEqual(await compared('hostValue.join(", ")', numbers, ONE), halted);
  assert.deepEqual(await compared("hostValue.take(2)", numbers, ONE), halted);
  failed(await compared('hostValue.split(",")', numbers, ONE), /^TSR016 /u);
  assert.deepEqual(
    await compared('hostValue.get(0, default: "none")', numbers, { warnings: GET }),
    halted,
  );
  // A read's result is a native value of its own, which a property reads as one.
  assert.deepEqual(await compared("hostValue.take(2).length", numbers, ONE), halted);
  assert.deepEqual(
    await compared('hostValue.get(7, default: "none")', numbers, { warnings: GET }),
    halted,
  );
  assert.deepEqual(
    await compared('hostValue.get(0, default: "none")', list(list(1), 2), {
      selected: "r[0]",
      warnings: GET,
    }),
    halted,
  );
});

test("a list's get of an index that is no whole number gives its default, as today's", async () => {
  assert.deepEqual(
    await compared('hostValue.get(hostOther, default: "none")', list(3, 1, 2), {
      hostOther: "x",
      warnings: GET,
    }),
    halted,
  );
});

/**
 * The type core's plan of a `get` whose index's kind the compiler cannot know, which checks its index (`indexCheck`), in
 * generated code, played for `hostValue` as the index: the play's ending and its own.
 */
async function checkedGet(hostValue: SerializableRuntimeValue) {
  // The type core's own test of the check, its `say` instant as the hand-written one is.
  const source =
    'let xs = [1, 2]\nlet v = xs.get(hostValue, default: 0)\nsay "AFTER", instant\nexit';
  const { plan, table } = corePlan(source, HOST);
  named(plan, `${source} (the type core's plan)`);
  const { index, call } = callOf(plan, "get");
  assert.equal(call.indexCheck, true);
  assert.ok(call.callee.kind === "property" && call.callee.object.kind === "identifier");
  const literal = plan.instructions.findIndex((instruction) =>
    JSON.stringify(instruction).includes('"kind":"list"'),
  );
  const listSpan = JSON.parse(JSON.stringify(plan.instructions[literal])).value.span;
  const argument = call.arguments.find((part) => part.kind === "positional")!.value;
  const ended = defaultConstant(plan, call, "get");
  const constants: unknown[] = [
    {
      name: "get",
      names: [null],
      labels: [planLabel(argument, plan)],
      index: {
        place: table.place(index, argument.span),
        label: writtenIndex(argument, plan),
        name: planLabel(argument, plan),
        literal: false,
      },
      indexCheck: true,
      receiver: { label: planLabel(call.callee.object, plan) },
      defaulted: true,
    },
    { name: "hostValue" },
    ended.constant,
  ];
  const at = table.place(ended.instruction === -1 ? index : ended.instruction, ended.span);
  const shown = say(plan, table, 0, '"AFTER"', constants.length);
  constants.push(shown.constant);
  const body = [
    `const xs = rt.list(null, ${table.place(literal, listSpan)}, [1, 2]);`,
    `let [v, owed] = rt.method(K[0], ${table.place(index, call.span)}, xs, [rt.global(K[1], ${table.place(index, argument.span)})]);`,
    `if (owed) v = rt.acceptDefault(K[2], ${at}, v, 0);`,
    shown.code,
    `return rt.exit(null, ${table.place(first(plan, "exit").index)});`,
  ].join(" ");
  const fresh = { seed: 7, globals: { hostValue } };
  const trace = await playModule(plan, table, moduleText(body, constants), fresh);
  return { verdict: ending(trace), own: ownEnding(trace) };
}

test("a list's get that checks its index fails as today's for one that is no whole number", async () => {
  // A whole number the list does not have still selects the default.
  assert.deepEqual(await checkedGet(1), halted);
  assert.deepEqual(await checkedGet(7), halted);
  for (const index of [1.5, "1", null]) failed(await checkedGet(index), /^TSR024 /u);
});

test("the names the generator refuses are those of every method that changes its receiver in today's rules", () => {
  const names = receiverChangingMethodNames();
  assert.deepEqual([...names].sort(), [
    "add",
    "addAll",
    "clear",
    "remove",
    "removeAt",
    "removeFirst",
    "removeLast",
    "reverse",
    "shuffle",
    "sort",
  ]);
  // Whether a call changes its receiver, by the method tables.
  for (const name of new Set([...Object.keys(LIST_METHODS), ...Object.keys(DICT_METHODS)]))
    assert.equal(
      names.includes(name),
      listMethod(name)?.changes !== undefined || changesEntries(name),
      name,
    );
});

test("a set's and a dict's reads give today's results and failures", async () => {
  const set: SerializableRuntimeValue = { kind: "set", items: [1, "two"] };
  assert.deepEqual(await compared('hostValue.contains("two")', set, ONE), halted);
  assert.deepEqual(await compared("hostValue.toList()", set, ONE), halted);
  const dict: SerializableRuntimeValue = { kind: "dict", entries: [{ key: "a", value: null }] };
  assert.deepEqual(await compared('hostValue.contains("a")', dict, ONE), halted);
  assert.deepEqual(
    await compared('hostValue.get("a", default: "none")', dict, { warnings: GET }),
    halted,
  );
  assert.deepEqual(
    await compared('hostValue.get("b", default: "none")', dict, { warnings: GET }),
    halted,
  );
  failed(
    await compared('hostValue.get(hostOther, default: "none")', dict, {
      hostOther: 3,
      warnings: GET,
    }),
    /^TSR062 /u,
  );
  const nested: SerializableRuntimeValue = {
    kind: "dict",
    entries: [{ key: "a", value: list(1) }],
  };
  assert.deepEqual(
    await compared('hostValue.get("a", default: "none")', nested, {
      selected: 'r.entries.get("a")',
      warnings: GET,
    }),
    halted,
  );
});

test("the receiver is passed as it is: a change an argument makes to it is seen by the method", async () => {
  assert.deepEqual(
    await compared("hostValue.contains(hostValue.add(null))", list(1), {
      changing: true,
      warnings: ["TSV043", "TSV043"],
    }),
    halted,
  );
});
