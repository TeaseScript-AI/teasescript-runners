import assert from "node:assert/strict";
import { planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  callOf,
  corePlan,
  defaultConstant,
  ending,
  facts,
  first,
  moduleText,
  ownEnding,
  playModule,
  program,
  say,
  warningCodes,
} from "./hand-written.js";

// A conversion's `default:` in generated code written by hand, in the form the generator emits:
// `[v, owed] = rt.builtin(K, P, args); if (owed) v = rt.acceptDefault(K2, P2, v, <fallback>)`, each play checked against
// its expected row (recorded once from the interpreter), its own ending and warnings named.

const test = expectedTest(import.meta.url);

const GLOBALS = { globals: ["hostValue", "hostOther"] };

/**
 * `source`, a call of `name` with a `default:` whose result a `say` shows (as `say <call>` or, when `property`, as the
 * property `name` of the `let p` it is stored in), in generated code: its fallback a global's value or, for an object
 * literal, `rt.object`; with `property`, `p` holds the result, as its `let` binds it. The play's ending, and its own
 * with its warnings' codes.
 */
async function compared(
  source: string,
  name: string,
  globals: Record<string, SerializableRuntimeValue>,
  property = false,
  warnings: readonly string[] = [],
): Promise<{ readonly verdict: string; readonly own: string }> {
  // Only the type core's backend gives `fromJson` the type its default implies; production's leaves it out.
  const { plan, table } = property
    ? corePlan(`${source}\nexit`, GLOBALS)
    : program(`${source}\nexit`, GLOBALS, warnings);
  if (property)
    assert.ok(
      JSON.stringify(plan.instructions).includes('"expected"'),
      "the plan reads JSON as a type",
    );
  const { index, call } = callOf(plan, name);
  const constants: unknown[] = [];
  const pool = (value: unknown): string => `K[${constants.push(value) - 1}]`;
  const read = (expression: ExpressionPlan, at: number): string => {
    if (expression.kind === "identifier")
      return `rt.global(${pool({ name: expression.name })}, ${table.place(at, expression.span)})`;
    if (expression.kind === "literal") return JSON.stringify(expression.value);
    assert.ok(expression.kind === "object");
    const values = expression.properties.map((part) => read(part.value, at));
    const names = pool({ names: expression.properties.map((part) => part.name) });
    return `rt.object(${names}, ${table.place(at, expression.span)}, [${values.join(", ")}])`;
  };
  const written = call.arguments.filter(
    (argument) => !(argument.kind === "named" && argument.name === "default"),
  );
  const callConstant = pool({
    name,
    names: written.map((argument) => (argument.kind === "named" ? argument.name : null)),
    labels: written.map((argument) => planLabel(argument.value, plan)),
    defaulted: true,
    ...(call.expected === undefined ? {} : { expected: call.expected }),
  });
  const args = written.map((argument) => read(argument.value, index));
  const fallback = call.arguments.find(
    (argument) => argument.kind === "named" && argument.name === "default",
  )!.value;
  const ended = defaultConstant(plan, call, name);
  const defaultPlace = table.place(
    ended.instruction === -1 ? index : ended.instruction,
    ended.span,
  );
  const value = [
    `let [v, owed] = rt.builtin(${callConstant}, ${table.place(index, call.span)}, [${args.join(", ")}]);`,
    `if (owed) v = rt.acceptDefault(${pool({ ...ended.constant, call: table.place(index, call.span) })}, ${defaultPlace}, v, ${read(fallback, index)});`,
  ].join(" ");
  const sayIndex = first(plan, "say").index;
  const shownValue = first(plan, "say").instruction.value;
  let text = "v";
  if (property) {
    assert.ok(shownValue.kind === "property");
    const object = pool({ name: "name", object: facts(plan, table, sayIndex, shownValue.object) });
    text = `rt.property(${object}, ${table.place(sayIndex, shownValue.span)}, v)`;
  }
  const sayK = constants.length;
  const shown = say(plan, table, 0, text, sayK);
  constants.push(shown.constant);
  const exit = `return rt.exit(null, ${table.place(first(plan, "exit").index)});`;
  const bound = property ? 'a.bindings.set("p", v);' : "";
  const trace = await playModule(
    plan,
    table,
    moduleText(`${value} ${bound} ${shown.code} ${exit}`, constants),
    { seed: 7, globals },
  );
  return { verdict: ending(trace), own: `${ownEnding(trace)} [${warningCodes(trace).join(" ")}]` };
}

const JSON_DEFAULT = `let p = fromJson(hostValue, default: {count: 0, name: "d"}, files: false)\nsay p.name, instant`;

test("fromJson gives the JSON that reads whole, and its default for text that is no JSON, as today's", async () => {
  assert.deepEqual(
    await compared(
      "say fromJson(hostValue, default: hostOther, files: false), instant",
      "fromJson",
      { hostValue: "[1, 2]", hostOther: "none" },
    ),
    { verdict: "halted", own: "halted []" },
  );
  assert.deepEqual(
    await compared(
      "say fromJson(hostValue, default: hostOther, files: false), instant",
      "fromJson",
      { hostValue: "nope", hostOther: "none" },
    ),
    { verdict: "halted", own: "halted []" },
  );
});

test("fromJson read as its expected type warns and repairs from its default as today's", async () => {
  assert.deepEqual(
    await compared(JSON_DEFAULT, "fromJson", { hostValue: '{"count": 3, "name": "j"}' }, true),
    { verdict: "halted", own: "halted []" },
  );
  // A field of another type: TSW020, the default's field in its place, and the JSON's other field kept.
  assert.deepEqual(
    await compared(JSON_DEFAULT, "fromJson", { hostValue: '{"count": "x", "name": "j"}' }, true),
    { verdict: "halted", own: "halted [TSW020]" },
  );
  // JSON of another kind: TSW020, and the default.
  assert.deepEqual(await compared(JSON_DEFAULT, "fromJson", { hostValue: "[1]" }, true), {
    verdict: "halted",
    own: "halted [TSW020]",
  });
});

test("a conversion's default is checked as today's checks it", async () => {
  // (the default comes from the host, so the call warns: V30 §13)
  const source = "say toNumber(hostValue, default: hostOther), instant";
  assert.deepEqual(
    await compared(source, "toNumber", { hostValue: "x", hostOther: 7 }, false, ["TSV078"]),
    { verdict: "halted", own: "halted []" },
  );
  const wrong = await compared(source, "toNumber", { hostValue: "x", hostOther: "seven" }, false, [
    "TSV078",
  ]);
  assert.equal(wrong.verdict, "failed");
  assert.match(wrong.own, /^TS[RV]\d{3} /u);
});
