import assert from "node:assert/strict";
import { receiverChangingMethodNames } from "../../../src/list-methods.js";
import { planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan } from "../../../src/plan/model.js";
import type { MethodConstant } from "../../../src/runtime/entries/methods.js";
import type { PendingReference } from "../../../src/runtime/native/operations/prepared-references.js";
import { fromCanonical, toCanonical } from "../../../src/runtime/native/values/codec.js";
import { NativeSet } from "../../../src/runtime/native/values/native-set.js";
import type { NativeValue, NativeView } from "../../../src/runtime/native/values/native-value.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { expectedTest, type ExpectedTrace } from "../../helpers/expected-play/expected-play.js";
import { callOf, defaultConstant, globalAtEnd, ownEnding, warningCodes } from "./hand-written.js";
import { field, from, global, matched, slot, Written } from "./written.js";

// The methods that change their receiver in hand-written generated code, played and checked against their expected
// rows: each change and its failures, the copy the receiver takes of what it adopts, a prepared receiver and its check,
// the prepared references a change moves or freezes, and `+=`'s fallback when its right side changes the variable. A
// row holds each event (what each `say` shows, failures with their spans, warnings) and the state after each operation.

const test = expectedTest(import.meta.url);

type CallPlan = Extract<ExpressionPlan, { kind: "call" }>;

/** The arguments generated code passes: `default:` left out. */
const passed = (call: CallPlan) =>
  call.arguments.filter((argument) => !(argument.kind === "named" && argument.name === "default"));

/**
 * `rt.method(…)` of `call`, at instruction `index`, its receiver and arguments the given code; `handle` a prepared one's;
 * `fallback` the code of its `default:`, evaluated only when the call is owed it.
 */
function methodCall(
  w: Written,
  index: number,
  call: CallPlan,
  receiver: string,
  args: readonly string[],
  handle?: string,
  fallback?: string,
): string {
  assert.ok(call.callee.kind === "property");
  const written = passed(call);
  const firstPositional = written.find((argument) => argument.kind === "positional")?.value;
  const object = call.callee.object;
  const K = w.K({
    ...(fallback === undefined ? {} : { defaulted: true }),
    name: call.callee.name,
    names: written.map((argument) => (argument.kind === "named" ? argument.name : null)),
    labels: written.map((argument) => planLabel(argument.value, w.plan)),
    index: firstPositional === undefined ? null : w.indexFacts(index, firstPositional),
    indexCheck: call.indexCheck === true,
    receiver:
      object.kind === "preparedReference" ? "reference" : { label: planLabel(object, w.plan) },
    ...(call.typeCheck === undefined || call.callee.name === "get"
      ? {}
      : { typeCheck: call.typeCheck }),
  });
  const value = `rt.method(${K}, ${w.place(index, call)}, ${receiver}, [${args.join(", ")}]${handle === undefined ? "" : `, ${handle}`})`;
  if (fallback === undefined) return value;
  const owed = defaultConstant(w.plan, call, call.callee.name);
  const at = w.table.place(owed.instruction === -1 ? index : owed.instruction, owed.span);
  return `((pair) => (pair[1] ? rt.acceptDefault(${w.K(owed.constant)}, ${at}, pair[0], ${fallback}) : pair[0]))(${value})`;
}

/**
 * The receiver of a changing method that is no variable alone, selected as a store selects its target
 * (`MethodEntries.method`): generated code's own handle `s`, its root a global, a top-level variable (`locals` gives it
 * as `a.bindings.get(…)`), the plan's prepared reference it extends (`prepareFrom`) or a value of its own
 * (`prepareValue`), one entry per step; read before the arguments, named by its label, released after the call.
 */
function selected(
  w: Written,
  index: number,
  call: CallPlan,
  next: (child: ExpressionPlan) => string,
  args: () => readonly string[],
  locals: Readonly<Record<string, string>>,
  fallback?: string,
): string {
  assert.ok(call.callee.kind === "property");
  const steps: Extract<ExpressionPlan, { kind: "property" | "index" }>[] = [];
  let root = call.callee.object;
  while (root.kind === "property" || root.kind === "index") {
    steps.unshift(root);
    root = root.object;
  }
  const at = (last: boolean) =>
    w.K({ keepsRoot: false, last, ...(root.kind === "identifier" ? { name: root.name } : {}) });
  const P = `${at(steps.length === 0)}, ${w.place(index, root)}`;
  let start =
    root.kind === "preparedReference"
      ? `rt.prepareFrom(${P}, h${root.temporaryId})`
      : `rt.prepareValue(${P}, ${next(root)})`;
  if (root.kind === "identifier") {
    const local = locals[root.name];
    assert.ok(
      local === undefined || local.startsWith("a.bindings"),
      "a slot root is written elsewhere",
    );
    start = local === undefined ? `rt.prepareGlobal(${P})` : `rt.prepareField(${P}, a)`;
  }
  const lines = [`const s = ${start};`];
  for (const [position, step] of steps.entries()) {
    const object =
      step.object.kind === "preparedReference"
        ? "reference"
        : { label: planLabel(step.object, w.plan) };
    const facts = { object, last: position === steps.length - 1 };
    const P = w.place(index, step);
    if (step.kind === "property")
      lines.push(`rt.prepareProperty(${w.K({ ...facts, name: step.name })}, ${P}, s);`);
    else {
      const K = w.K({ ...facts, index: w.indexFacts(index, step.index) });
      lines.push(
        `rt.prepareReceiver(${K}, ${P}, s);`,
        `rt.prepareIndex(${K}, ${P}, s, ${next(step.index)});`,
      );
    }
  }
  const x = `rt.referenceValue(${w.K({})}, ${w.place(index, call.callee.object)}, s)`;
  return `(() => { ${lines.join(" ")} const x = ${x}; const v = ${methodCall(w, index, call, "x", args(), undefined, fallback)}; rt.release(s); return v; })()`;
}

/**
 * Generated code for `plan` at instruction `index`: literals, globals, temporaries, prepared references, groups,
 * properties, indexes, binary operators, list literals and method calls of them; `locals` gives a variable's code where
 * it is no global. A prepared reference `t<n>` is the handle `h<n>`; as a method's receiver it is read at the call and
 * passed as the call's handle too.
 */
function code(
  w: Written,
  index: number,
  plan: ExpressionPlan,
  locals: Readonly<Record<string, string>> = {},
  temporaries: Readonly<Record<number, string>> = {},
  straight = false,
): string {
  const next = (child: ExpressionPlan) => code(w, index, child, locals, temporaries, straight);
  switch (plan.kind) {
    case "literal":
      return JSON.stringify(plan.value);
    case "identifier":
      return locals[plan.name] ?? `rt.global(${w.K({ name: plan.name })}, ${w.place(index, plan)})`;
    case "temporary":
      return temporaries[plan.temporaryId] ?? `t${plan.temporaryId}`;
    case "preparedReference":
      return w.referenceValue(`h${plan.temporaryId}`, index, plan);
    case "group":
      return next(plan.expression);
    case "property":
      return `rt.property(${w.K({ name: plan.name, object: w.facts(index, plan.object) })}, ${w.place(index, plan)}, ${next(plan.object)})`;
    case "index":
      return `rt.index(${w.K({ object: w.facts(index, plan.object), index: w.indexFacts(index, plan.index) })}, ${w.place(index, plan)}, ${next(plan.object)}, ${next(plan.index)})`;
    case "binary":
      // `otherwise` is generated code's own: its right side only for a null left (a literal here).
      if (plan.operator === "otherwise")
        return `((left) => (left === null ? ${next(plan.right)} : left))(${next(plan.left)})`;
      return `rt.binary(${w.K({ operator: plan.operator, left: w.facts(index, plan.left), right: w.facts(index, plan.right) })}, ${w.place(index, plan)}, ${next(plan.left)}, ${next(plan.right)})`;
    case "list":
      return `rt.list(null, ${w.place(index, plan)}, [${plan.elements.map(next).join(", ")}])`;
    case "call": {
      assert.ok(plan.callee.kind === "property");
      const object = plan.callee.object;
      const args = () => passed(plan).map((argument) => next(argument.value));
      const owed = plan.arguments.find(
        (argument) => argument.kind === "named" && argument.name === "default",
      );
      const fallback = owed === undefined ? undefined : next(owed.value);
      if (
        !straight &&
        object.kind !== "preparedReference" &&
        object.kind !== "identifier" &&
        receiverChangingMethodNames().includes(plan.callee.name)
      )
        return selected(w, index, plan, next, args, locals, fallback);
      return methodCall(
        w,
        index,
        plan,
        next(object),
        args(),
        object.kind === "preparedReference" ? `h${object.temporaryId}` : undefined,
        fallback,
      );
    }
    default:
      throw new Error(`The test writes no code for a '${plan.kind}'.`);
  }
}

const GLOBALS = ["hostValue", "hostOther"];

/**
 * `source`, the top level of a program over the globals `hostValue` and `hostOther` (method calls, `say`s, `let`s,
 * prepared references and their checks, calls of author functions, temporaries), in generated code, played for those
 * values and checked against its row: its own ending (status, or failure code and message; with the warnings' codes),
 * and `hostValue` at its end. An author function is a JavaScript function returning `returns[name]` (`0` by default).
 */
async function compared(
  source: string,
  hostValue: SerializableRuntimeValue,
  hostOther: SerializableRuntimeValue = null,
  returns: Readonly<Record<string, string>> = {},
  warnings: readonly string[] = [],
): Promise<string> {
  return (await generated(source, hostValue, hostOther, returns, warnings)).ending;
}

async function generated(
  source: string,
  hostValue: SerializableRuntimeValue,
  hostOther: SerializableRuntimeValue,
  returns: Readonly<Record<string, string>>,
  warnings: readonly string[] = [],
): Promise<{
  readonly ending: string;
  readonly after: PlainData | undefined;
  readonly trace: ExpectedTrace;
}> {
  const { w, body } = written(source, returns, false, warnings);
  const trace = await w.compare(body, hostValue, 7, { hostOther });
  const shown = warningCodes(trace);
  return {
    ending: `${ownEnding(trace)}${shown.length === 0 ? "" : ` [${shown.join(" ")}]`}`,
    after: globalAtEnd(trace, "hostValue"),
    trace,
  };
}

/**
 * The program of `source` and its body in generated code (`generated`); `straight`, a changing method's receiver is
 * passed as its expression gives it instead of being selected; `warnings`, those its compile gives.
 */
function written(
  source: string,
  returns: Readonly<Record<string, string>>,
  straight = false,
  warnings: readonly string[] = [],
) {
  const w = new Written(source, { globals: GLOBALS, warnings });
  const locals: Record<string, string> = {};
  const of = (index: number, plan: ExpressionPlan) => code(w, index, plan, locals, {}, straight);
  const body = w.plan.functions.map(
    (definition) => `function ${definition.name}() { return ${returns[definition.name] ?? "0"}; }`,
  );
  const prepared = new Set<number>();
  let says = 0;
  let prepares = 0;
  for (const [index, instruction] of w.plan.instructions.entries()) {
    if (instruction.kind === "end") break;
    switch (instruction.kind) {
      case "evaluate":
        body.push(`${of(index, instruction.expression)};`);
        break;
      case "say":
        body.push(w.say(says++, of(index, instruction.value)));
        break;
      case "exit":
        body.push(w.exit());
        break;
      case "prepareReference": {
        // Rooted at a global or an earlier handle; an index step's key is evaluated between its two calls.
        const keys: string[] = [];
        let root = instruction.expression;
        while (root.kind === "index" || root.kind === "property") {
          if (root.kind === "index") keys.unshift(of(index, root.index));
          root = root.object;
        }
        const name = `h${instruction.destinationTemporary}`;
        if (root.kind === "preparedReference")
          body.push(...w.prepare(name, prepares++, from(`h${root.temporaryId}`), keys));
        else {
          assert.ok(root.kind === "identifier");
          const rooted = locals[root.name] === undefined ? global(root.name) : field(root.name);
          body.push(...w.prepare(name, prepares++, rooted, keys));
        }
        prepared.add(instruction.destinationTemporary);
        break;
      }
      case "validateCallReceiver": {
        assert.ok(instruction.receiver.kind === "preparedReference");
        body.push(
          `rt.validateReceiver(${w.K({ method: instruction.method })}, ${w.place(index)}, h${instruction.receiver.temporaryId});`,
        );
        break;
      }
      case "callFunction": {
        const callee = w.plan.functions.find(
          (definition) => definition.id === instruction.functionId,
        )!;
        body.push(`const t${instruction.destinationTemporary} = ${callee.name}();`);
        break;
      }
      case "storeTemporary":
        body.push(`const t${instruction.temporaryId} = ${of(index, instruction.value)};`);
        break;
      case "declareBinding": {
        // A top-level variable without parts to check; its declared type holds for the literal it is given here.
        assert.ok(instruction.partChecks === undefined);
        const name = JSON.stringify(instruction.name);
        body.push(`a.bindings.set(${name}, ${of(index, instruction.value)});`);
        locals[instruction.name] = `a.bindings.get(${name})`;
        break;
      }
      case "clearTemporary":
        if (prepared.delete(instruction.temporaryId))
          body.push(`rt.release(h${instruction.temporaryId});`);
        break;
      case "prepareSaySpeaker":
      case "prepareSayContextualSpeaker":
        break;
      default:
        throw new Error(`The test writes no code for a '${instruction.kind}'.`);
    }
  }
  return { w, body };
}

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});
const dict = (entries: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});
const SHOWN = "\nsay hostValue, instant\nexit";

test("a list's changes give today's results, list, failures and warning", async () => {
  const numbers = () => list(1, 2, 3);
  assert.equal(await compared(`hostValue.add(4)${SHOWN}`, numbers()), "halted");
  assert.equal(
    await compared(`hostValue.addAll(hostOther)${SHOWN}`, numbers(), list(4, 5)),
    "halted",
  );
  assert.equal(await compared(`hostValue.addAll(hostValue)${SHOWN}`, numbers()), "halted");
  assert.match(
    await compared(`hostValue.addAll(hostOther)${SHOWN}`, numbers(), set(4)),
    /^TSV043 /u,
  );
  assert.equal(await compared(`hostValue.remove(2)${SHOWN}`, numbers()), "halted");
  assert.equal(await compared(`hostValue.remove(7)${SHOWN}`, numbers()), "halted [TSW002]");
  assert.equal(
    await compared(`hostValue.remove(hostOther)${SHOWN}`, list(list(1), list(2)), list(2)),
    "halted",
  );
  const removeAt = `say hostValue.removeAt(hostOther), instant${SHOWN}`;
  assert.equal(await compared(removeAt, numbers(), 1), "halted");
  assert.match(await compared(removeAt, numbers(), 5), /^TSR025 .*'hostValue'/u);
  assert.match(await compared(removeAt, numbers(), 1.5), /^TSR024 /u);
  for (const name of ["removeFirst", "removeLast"]) {
    assert.equal(await compared(`say hostValue.${name}(), instant${SHOWN}`, numbers()), "halted");
    assert.match(await compared(`say hostValue.${name}(), instant${SHOWN}`, list()), /^TSR018 /u);
  }
  assert.equal(await compared(`hostValue.clear()${SHOWN}`, numbers()), "halted");
  assert.equal(await compared(`hostValue.sort()${SHOWN}`, list(3, 1, 2)), "halted");
  assert.equal(await compared(`hostValue.sort()${SHOWN}`, list("b", "a")), "halted");
  assert.match(await compared(`hostValue.sort()${SHOWN}`, list(1, "a")), /^TSR\d{3} /u);
  // One draw, the seed's, as today's.
  assert.equal(await compared(`hostValue.shuffle()${SHOWN}`, list(1, 2, 3, 4, 5, 6)), "halted");
  assert.equal(await compared(`hostValue.reverse()${SHOWN}`, numbers()), "halted");
  // Another receiver: a text's own `reverse`, a number's none.
  assert.equal(await compared(`say hostValue.reverse(), instant${SHOWN}`, "abc"), "halted");
  assert.match(await compared(`hostValue.add(1)${SHOWN}`, 3), /^TSR016 /u);
});

test("a set's and a dict's changes give today's results, receiver and failures", async () => {
  assert.equal(await compared(`hostValue.add(3)${SHOWN}`, set(1, 2)), "halted");
  assert.equal(await compared(`hostValue.add(hostOther)${SHOWN}`, set(1, 2), 1), "halted");
  assert.equal(await compared(`hostValue.remove(2)${SHOWN}`, set(1, 2)), "halted");
  assert.equal(await compared(`hostValue.clear()${SHOWN}`, set(1, 2)), "halted");
  assert.match(await compared(`hostValue.removeAt(0)${SHOWN}`, set(1, 2)), /^TSR016 /u);
  const entries = () => dict({ a: list(1), b: null });
  assert.equal(await compared(`say hostValue.remove("a"), instant${SHOWN}`, entries()), "halted");
  assert.match(
    await compared(`say hostValue.remove("z"), instant${SHOWN}`, entries()),
    /^TSR061 .*hostValue/u,
  );
  assert.match(
    await compared(`say hostValue.remove(hostOther), instant${SHOWN}`, entries(), 3),
    /^TSR062 /u,
  );
  assert.equal(await compared(`hostValue.clear()${SHOWN}`, entries()), "halted");
});

test("a receiver takes a copy of what it adopts, and a read of it in the call's own arguments is today's", async () => {
  // A change of the added value afterwards does not reach the receiver's element or member.
  const after = "\nhostOther.add(9)\nsay hostValue, instant\nsay hostOther, instant\nexit";
  assert.equal(
    await compared(`hostValue.add(hostOther)${after}`, list(list(1)), list(2)),
    "halted",
  );
  assert.equal(
    await compared(`hostValue.addAll(hostOther)${after}`, list(list(1)), list(list(2))),
    "halted",
  );
  assert.equal(await compared(`hostValue.add(hostOther)${after}`, set(list(1)), list(2)), "halted");
  // An adopted list's items are the receiver's own: a change of one leaves the added list as it was.
  assert.equal(
    await compared(
      "hostValue.addAll(hostOther)\nhostValue[1].add(9)\nsay hostOther, instant\nexit",
      list(list(1)),
      list(list(2)),
    ),
    "halted",
  );
  assert.equal(await compared(`hostValue.add(hostValue.length)${SHOWN}`, list(1, 2)), "halted");
  assert.equal(await compared(`hostValue.addAll(hostValue)${SHOWN}`, list(list(1))), "halted");
});

/** A program whose call's receiver, `hostValue`, is prepared, its argument `f()`: generated code with `validateReceiver`. */
async function prepared(source: string, hostValue: SerializableRuntimeValue): Promise<string> {
  const w = new Written(source);
  const validate = w.at("validateCallReceiver");
  const name = validate.instruction.method;
  const { index, call } = callOf(w.plan, name);
  assert.ok(call.callee.kind === "property");
  const leaf = call.callee.object;
  assert.ok(leaf.kind === "preparedReference");
  const receiver = w.referenceValue("h", index, leaf);
  const value = methodCall(w, index, call, receiver, ["k"], "h");
  const say = w.at("say");
  const shown = say.instruction.value;
  const body = [
    "function f() {",
    "  return 1;",
    "}",
    ...w.prepare("h", 0, global("hostValue")),
    `rt.validateReceiver(${w.K({ method: name })}, ${w.place(validate.index)}, h);`,
    "const k = f();",
    shown.kind === "call" ? `const r = ${value};` : `${value};`,
    "rt.release(h);",
    w.say(0, shown.kind === "call" ? "r" : w.host(say.index, shown)),
    w.exit(),
  ];
  return matched(await w.compare(body, hostValue));
}

test("a prepared receiver is checked before the arguments run, read at the call, and named by its handle", async () => {
  const fn = "function f {\n    return 1\n}\n";
  const add = `${fn}hostValue.add(f())\nsay hostValue, instant\nexit`;
  assert.equal(await prepared(add, list(1)), "halted");
  assert.equal(await prepared(add, "text"), "failed");
  assert.equal(await prepared(add, 3), "failed");
  assert.equal(await prepared(add, dict({})), "failed");
  // A set has no removeAt: today's check fails before the argument runs, at the check's span.
  assert.match(await compared(`${fn}hostValue.removeAt(f())${SHOWN}`, set(1, 2)), /^TSR016 /u);
  const removeAt = `${fn}say hostValue.removeAt(f()), instant\nexit`;
  assert.equal(await prepared(removeAt, list(1, 2)), "halted");
  // The position's failure names the receiver by its handle.
  assert.equal(await prepared(removeAt, list(1)), "failed");
});

/**
 * A store into `v[1][f()]` (or the given target) whose right side changes `v`, with `v` a field (top level) or a slot
 * (in a block): generated code, played against its row. `rhs` is the right side's method call on `v`.
 */
async function storedAcross(
  where: "field" | "slot",
  target: string,
  rhs: string,
  initial = "[[1, 2], [3, 4]]",
): Promise<string> {
  const fn = "function f {\n    return 0\n}\n";
  const statements = `let v = ${initial}\n${target} = ${rhs}\nsay v, instant`;
  const source =
    where === "field"
      ? `${fn}${statements}\nexit`
      : `${fn}if true {\n${statements
          .split("\n")
          .map((line) => `    ${line}`)
          .join("\n")}\n}\nexit`;
  const w = new Written(source);
  const declare = w.at("declareBinding");
  const store = w.target("assign");
  const validate = w.target("validateAssignmentTarget");
  const right = w.at("assign");
  const variable = where === "field" ? 'a.bindings.get("v")' : "v";
  const locals = { v: variable };
  const initialValue = code(w, declare.index, declare.instruction.value, locals);
  // The prepared target's steps: its index keys are literals here.
  const keys: string[] = [];
  let object = w.at("prepareReference").instruction.expression;
  while (object.kind === "index") {
    assert.ok(object.index.kind === "literal");
    keys.unshift(JSON.stringify(object.index.value));
    object = object.object;
  }
  const body = [
    "function f() {",
    "  return 0;",
    "}",
    where === "field" ? `a.bindings.set("v", ${initialValue});` : `let v = ${initialValue};`,
    ...w.prepare("h", 0, where === "field" ? field("v") : slot(0, "v", "v"), keys),
    "const k = f();",
    `rt.validateTarget(${validate.K}, ${validate.P}, h, k);`,
    // The right side, which changes `v` while the handle is held, is the store's value, evaluated after the check.
    `rt.storeIndex(${store.K}, ${store.P}, h, k, ${code(w, right.index, right.instruction.value, locals)});`,
    "rt.release(h);",
    w.say(0, variable),
    w.exit(),
  ];
  return matched(await w.compare(body));
}

test("a store target's handle is used at its positions after the right side changed the list, for a field and a slot root, as today's", async () => {
  for (const where of ["field", "slot"] as const) {
    // an earlier item's removal: position 1 is past the end now
    assert.equal(await storedAcross(where, "v[1][f()]", "v.removeAt(0).length"), "failed", where);
    // with a third item, position 1 holds the one that followed
    const three = "[[1, 2], [3, 4], [5, 6]]";
    assert.equal(
      await storedAcross(where, "v[1][f()]", "v.removeAt(0).length", three),
      "halted",
      where,
    );
  }
});

/**
 * A store into `hostValue[0][f()]` (`target`) whose right side changes `hostValue` (`rhs`): through a global root, its
 * compile giving `warnings`.
 */
async function storedIntoHost(
  target: string,
  rhs: string,
  hostValue: SerializableRuntimeValue,
  warnings: readonly string[],
): Promise<string> {
  const source = `function f {\n    return 0\n}\n${target} = ${rhs}\nexit`;
  const w = new Written(source, { warnings });
  const store = w.target("assign");
  const validate = w.target("validateAssignmentTarget");
  const right = w.at("assign");
  const keys: string[] = [];
  let object = w.at("prepareReference").instruction.expression;
  while (object.kind === "index") {
    assert.ok(object.index.kind === "literal");
    keys.unshift(JSON.stringify(object.index.value));
    object = object.object;
  }
  const body = [
    "function f() {",
    "  return 0;",
    "}",
    ...w.prepare("h", 0, global("hostValue"), keys),
    "const k = f();",
    `rt.validateTarget(${validate.K}, ${validate.P}, h, k);`,
    `rt.storeIndex(${store.K}, ${store.P}, h, k, ${code(w, right.index, right.instruction.value)});`,
    "rt.release(h);",
    w.exit(),
  ];
  return matched(await w.compare(body, hostValue));
}

test("a handle is used at its position or key after a reorder, a clear or a dict's remove: a position or key gone is the error, as today's", async () => {
  const lists = () => list(list(1), list(2), list(3));
  const listWarnings = ["TSV043", "TSV043", "TSV043"];
  for (const change of ["reverse()", "shuffle()"])
    assert.equal(
      await storedIntoHost(
        "hostValue[0][f()]",
        `hostValue.${change}`,
        list(list(3), list(1), list(2)),
        listWarnings,
      ),
      "halted",
      change,
    );
  assert.equal(
    await storedIntoHost("hostValue[2][f()]", "hostValue.clear()", lists(), listWarnings),
    "failed",
  );
  assert.equal(
    await storedIntoHost("hostValue[0][f()]", "hostValue.removeFirst()", lists(), listWarnings),
    "halted",
  );
  const entries = () => dict({ k: list(1), j: list(2) });
  const dictWarnings = ["TSV043", "TSV043", "TSV043", "TSV043"];
  assert.equal(
    await storedIntoHost('hostValue["k"][f()]', 'hostValue.remove("k")', entries(), dictWarnings),
    "failed",
  );
  assert.equal(
    await storedIntoHost('hostValue["j"][f()]', 'hostValue.remove("k")', entries(), dictWarnings),
    "halted",
  );
  assert.equal(
    await storedIntoHost('hostValue["k"][f()]', "hostValue.clear()", entries(), dictWarnings),
    "failed",
  );
});

/**
 * `V += <rhs>` whose right side changes `V` and calls `g()`, with `V` a field or a slot, through the fallback the
 * generator gives it (`binary` of the eager current value and the right side, its check, the store), played against its row.
 */
async function joinedAcross(where: "field" | "slot", rhs: string): Promise<string> {
  const fn = "function g {\n    return 0\n}\n";
  const statements = `let V = [1, 2, 3]\nV += ${rhs}\nsay V, instant`;
  const source =
    where === "field"
      ? `${fn}${statements}\nexit`
      : `${fn}if true {\n${statements
          .split("\n")
          .map((line) => `    ${line}`)
          .join("\n")}\n}\nexit`;
  const w = new Written(source);
  const declare = w.at("declareBinding");
  const assign = w.at("assign");
  const value = assign.instruction.value;
  assert.ok(value.kind === "binary" && value.left.kind === "preparedReference");
  const variable = where === "field" ? 'a.bindings.get("V")' : "V";
  const locals = { V: variable };
  // The right side's temporaries, in the plan's order: a method call's value, and the call of `g`.
  const temporaries: Record<number, string> = {};
  const lines: string[] = [];
  for (const [index, instruction] of w.plan.instructions.entries()) {
    if (instruction.kind === "storeTemporary") {
      lines.push(
        `const t${instruction.temporaryId} = ${code(w, index, instruction.value, locals)};`,
      );
      temporaries[instruction.temporaryId] = `t${instruction.temporaryId}`;
    }
    if (instruction.kind === "callFunction" && instruction.destinationTemporary !== undefined) {
      lines.push(`const t${instruction.destinationTemporary} = g();`);
      temporaries[instruction.destinationTemporary] = `t${instruction.destinationTemporary}`;
    }
  }
  const binary = w.K({
    operator: "+",
    left: w.facts(assign.index, value.left),
    right: w.facts(assign.index, value.right),
  });
  const at = w.place(assign.index, value);
  const joined = `rt.binary(${binary}, ${at}, current, ${code(w, assign.index, value.right, locals, temporaries)})`;
  const body = [
    "function g() {",
    "  return 0;",
    "}",
    where === "field"
      ? `a.bindings.set("V", ${code(w, declare.index, declare.instruction.value)});`
      : `let V = ${code(w, declare.index, declare.instruction.value)};`,
    // The current value is an eager copy, taken where the plan prepares it.
    `const current = rt.copy(${variable});`,
    ...lines,
    `const joined = ${joined};`,
    ...(assign.instruction.typeCheck === undefined
      ? []
      : [`rt.typeCheck(${w.K(assign.instruction.typeCheck)}, ${at}, joined);`]),
    where === "field" ? 'a.bindings.set("V", joined);' : "V = joined;",
    w.say(0, variable),
    w.exit(),
  ];
  return matched(await w.compare(body));
}

test("a slot's += whose right side changes the slot's list gives today's list through the fallback", async () => {
  for (const where of ["field", "slot"] as const) {
    assert.equal(await joinedAcross(where, "[V.removeLast(), g()]"), "halted", where);
    assert.equal(await joinedAcross(where, "[g(), V.removeLast()]"), "halted", where);
  }
});

/** Listed receivers and changing methods, some whose argument reads the receiver, and what the interpreter left. */
const NAMED: readonly {
  readonly call: string;
  readonly receiver: SerializableRuntimeValue;
  readonly after: SerializableRuntimeValue | null;
}[] = [
  { call: "add(X.length)", receiver: list(3, 1, 2), after: list(3, 1, 2, 3) },
  { call: "addAll(X)", receiver: list(3, 1, 2), after: list(3, 1, 2, 3, 1, 2) },
  { call: "remove(X.first)", receiver: list(3, 1, 2), after: list(1, 2) },
  { call: "removeAt(X.length - 1)", receiver: list(3, 1, 2), after: list(3, 1) },
  { call: "removeFirst()", receiver: list(3, 1, 2), after: list(1, 2) },
  { call: "removeLast()", receiver: list(3, 1, 2), after: list(3, 1) },
  { call: "clear()", receiver: list(3, 1, 2), after: list() },
  { call: "sort()", receiver: list(3, 1, 2), after: list(1, 2, 3) },
  // The seed's order, compared with today's.
  { call: "shuffle()", receiver: list(3, 1, 2), after: null },
  { call: "reverse()", receiver: list(3, 1, 2), after: list(2, 1, 3) },
  { call: "add(X.length)", receiver: set(10, 20), after: set(10, 20, 2) },
  { call: "remove(X.first)", receiver: set(10, 20), after: set(20) },
  { call: "clear()", receiver: set(10, 20), after: set() },
  {
    call: "remove(X.keys[0])",
    receiver: dict({ k: "value", j: "other" }),
    after: dict({ j: "other" }),
  },
  { call: "clear()", receiver: dict({ k: "value", j: "other" }), after: dict({}) },
];

test("a change's own arguments read the receiver before it changes, direct and through a prepared receiver, as today's", async () => {
  for (const { call, receiver, after } of NAMED) {
    const direct = await generated(
      `hostValue.${call.replaceAll("X", "hostValue")}\nexit`,
      receiver,
      null,
      {},
    );
    assert.equal(direct.ending, "halted", call);
    if (after !== null) assert.deepEqual(direct.after, after, call);
    // The receiver an element of `hostValue` through an index `g()` runs, the argument a read of the same element.
    const prepared = await generated(
      `function g {\n    return 0\n}\nhostValue[g()].${call.replaceAll("X", "hostValue[0]")}\nexit`,
      list(receiver),
      null,
      {},
    );
    assert.equal(prepared.ending, "halted", `prepared ${call}`);
    if (after !== null) assert.deepEqual(prepared.after, list(after), `prepared ${call}`);
  }
});

test("a receiver that is no variable alone is selected as a store selects its target: a set's member is a value of its own", async () => {
  // Each read of the outside value and its `add` warns, checked when the script runs (V30 §13).
  const warnings = ["TSV043", "TSV043"];
  const cases: readonly (readonly [string, SerializableRuntimeValue, SerializableRuntimeValue])[] =
    [
      // A path rooted at a variable leads to the stored value itself.
      [`hostValue[0].add(9)${SHOWN}`, list(list(1, 2)), list(list(1, 2, 9))],
      [`hostValue.first.add(9)${SHOWN}`, set(list(1, 2)), set(list(1, 2))],
    ];
  const traces: ExpectedTrace[] = [];
  for (const [source, value, after] of cases) {
    const selection = await generated(source, value, null, {}, warnings);
    assert.equal(selection.ending, "halted", source);
    assert.deepEqual(selection.after, after, source);
    traces.push(selection.trace);
  }
  // Passed as the property read gives it, the receiver is the stored element itself: the change reaches it.
  for (const [position, [source, value]] of cases.entries()) {
    if (position === 0) continue;
    const { w, body } = written(source, {}, true, warnings);
    assert.ok(
      await w.differs(body, traces[position]!, "operations.0.state.globals", value, 7, {
        hostOther: null,
      }),
      source,
    );
  }
});

test("an inline receiver is named by its label in a failure, also after a reorder or a clear under it, as today's", async () => {
  for (const [change, warnings] of [
    ["reverse()", ["TSV043", "TSV043", "TSV043", "TSV043", "TSV041"]],
    ["clear()", ["TSV043", "TSV043", "TSV043"]],
  ] as const) {
    const source = `hostValue.first.removeAt(hostValue.${change} otherwise 99)\nexit`;
    const w = new Written(source, { globals: GLOBALS, warnings });
    assert.ok(!w.plan.instructions.some((instruction) => instruction.kind === "prepareReference"));
    assert.match(
      await compared(source, list(list(1), list(2)), null, {}, warnings),
      /^TSR025 .*'hostValue\.first'/u,
      change,
    );
  }
});

/**
 * `call` on a variable alone (`X`): a global, a file's top-level variable or a slot, passed as it is or `prepare`d with
 * no step (its root's entry, `referenceValue`, `release`), in generated code played against its row.
 */
async function alone(
  where: "global" | "field" | "slot",
  prepare: boolean,
  call: string,
): Promise<string> {
  const name = where === "global" ? "hostValue" : "v";
  const lines = [
    ...(where === "global" ? [] : ["let v = [3, 1, 2]"]),
    call.replaceAll("X", name),
    `say ${name}, instant`,
  ];
  const source =
    where === "slot"
      ? `if true {\n${lines.map((line) => `    ${line}`).join("\n")}\n}\nexit`
      : `${lines.join("\n")}\nexit`;
  const w = new Written(source, { globals: GLOBALS });
  const locals: Record<string, string> =
    where === "global" ? {} : { v: where === "field" ? 'a.bindings.get("v")' : "v" };
  const body: string[] = [];
  if (where !== "global") {
    const declare = w.at("declareBinding");
    const value = code(w, declare.index, declare.instruction.value, locals);
    body.push(where === "field" ? `a.bindings.set("v", ${value});` : `let v = ${value};`);
  }
  const { index, instruction } = w.at("evaluate");
  const method = instruction.expression;
  assert.ok(method.kind === "call" && method.callee.kind === "property");
  if (!prepare) body.push(`${code(w, index, method, locals)};`);
  else {
    const K = w.K({ keepsRoot: false, last: true, name, ...(where === "slot" ? { slot: 0 } : {}) });
    const P = w.place(index, method.callee.object);
    const root = {
      global: `rt.prepareGlobal(${K}, ${P})`,
      field: `rt.prepareField(${K}, ${P}, a)`,
      slot: `rt.prepareSlot(${K}, ${P}, v)`,
    }[where];
    const args = passed(method).map((argument) => code(w, index, argument.value, locals));
    body.push(
      `const s = ${root};`,
      `const x = rt.referenceValue(${w.K({})}, ${P}, s);`,
      `${methodCall(w, index, method, "x", args)};`,
      "rt.release(s);",
    );
  }
  const say = w.at("say");
  body.push(w.say(0, code(w, say.index, say.instruction.value, locals)), w.exit());
  return matched(await w.compare(body, list(3, 1, 2), 7, { hostOther: null }));
}

test("a variable alone passed as it is equals preparing it with no step, for a global, a top-level variable and a slot", async () => {
  for (const where of ["global", "field", "slot"] as const)
    for (const prepare of [false, true]) {
      const what = `${where} ${prepare}`;
      assert.equal(await alone(where, prepare, "X.add(X.removeFirst())"), "halted", what);
      assert.equal(
        await alone(where, prepare, "X.removeAt(X.clear() otherwise 7)"),
        "failed",
        what,
      );
    }
});

test("an added value's TSR058 falls at its argument, and addAll checks a later item, as today's", async () => {
  for (const method of ["add", "addAll"]) {
    const source = `let xs: list[integer] = [1]\nxs.${method}(hostValue)\nsay xs, instant\nexit`;
    const good = method === "add" ? 8 : list(8, 9);
    assert.equal(await compared(source, good, null, {}, ["TSV041"]), "halted", method);
    const bad = method === "add" ? "bad" : list(8, "bad");
    assert.match(await compared(source, bad, null, {}, ["TSV041"]), /^TSR058 /u, method);
  }
});

/** The library of a fresh session, and a method's constant for `name` with one positional argument. */
function library() {
  const plan = compileValidPlan(
    "let xs: list[integer] = [1]\nxs.addAll(hostValue)\nexit",
    { globals: ["hostValue"] },
    ["TSV041"],
  );
  const { rt } = directState(plan);
  const K = (name: string, extra: Partial<MethodConstant> = {}): MethodConstant => ({
    name,
    names: [null],
    labels: [null],
    index: { place: 0, label: null, name: null, literal: false },
    indexCheck: false,
    receiver: { label: "xs" },
    ...extra,
  });
  return { rt, K, typeCheck: callOf(plan, "addAll").call.typeCheck };
}

test("== skips a set beside a length mismatch, but list removal looks its member up first", () => {
  const { rt, K } = library();
  const facts = { place: 0, label: null, name: null, literal: false };
  let visits = 0;
  let lookups = 0;
  class Tags extends NativeSet {
    override [Symbol.iterator](): IterableIterator<NativeValue> {
      visits += 1;
      return super[Symbol.iterator]();
    }
    override has(value: NativeView): boolean {
      lookups += 1;
      return super.has(value);
    }
  }
  const tags = new Tags();
  tags.add("blue");
  const row = [[1], NativeSet.of(["blue"])];
  const query = [[1, 2], tags];
  assert.equal(rt.binary({ operator: "==", left: facts, right: facts }, 0, row, query), false);
  assert.equal(visits, 0);
  assert.equal(lookups, 0);
  rt.method(K("remove"), 0, [row], [query]);
  assert.equal(lookups, 1);
});

test("addAll with a valid first and a bad later item fails before it changes the receiver", () => {
  const { rt, K, typeCheck } = library();
  assert.ok(typeCheck !== undefined);
  const receiver = fromCanonical(list(1));
  assert.throws(
    () => rt.method(K("addAll", { typeCheck }), 0, receiver, [fromCanonical(list(8, "bad"))]),
    (error: unknown) => error instanceof Error && "code" in error && error.code === "TSR058",
  );
  assert.deepEqual(toCanonical(receiver), list(1));
});

test('a handle is passed exactly with K.receiver "reference", unread on success, and a removal gives the removed item itself', () => {
  const { rt, K } = library();
  const defect = /passes its handle, and only such a call/u;
  assert.throws(
    () => rt.method(K("add", { receiver: "reference" }), 0, fromCanonical(list(1)), [2]),
    defect,
  );
  // EVIDENCE: a stand-in handle; the call refuses it before it could read one.
  const plain = {} as PendingReference;
  assert.throws(() => rt.method(K("add"), 0, fromCanonical(list(1)), [2], plain), defect);
  let reads = 0;
  // EVIDENCE: a stand-in handle that counts every read of it; a successful call reads none.
  const counted = new Proxy({}, { get: () => void (reads += 1) }) as PendingReference;
  const receiver = fromCanonical(list(1));
  rt.method(K("add", { receiver: "reference" }), 0, receiver, [2], counted);
  assert.equal(reads, 0);
  assert.deepEqual(toCanonical(receiver), list(1, 2));
  const items = fromCanonical(list(list(1), list(2), list(3), list(4)));
  // The element itself, as `get` with a default gives it where the call is not owed it.
  const get = (from: typeof items, key: string | number) => {
    const result = rt.method(K("get", { defaulted: true }), 0, from, [key]);
    assert.ok(Array.isArray(result) && result[1] === false);
    return result[0];
  };
  const second = get(items, 1);
  assert.equal(rt.method(K("removeAt"), 0, items, [1]), second);
  const first = get(items, 0);
  assert.equal(
    rt.method(K("removeFirst", { names: [], labels: [], index: null }), 0, items, []),
    first,
  );
  const last = get(items, 1);
  assert.equal(
    rt.method(K("removeLast", { names: [], labels: [], index: null }), 0, items, []),
    last,
  );
  const entries = fromCanonical(dict({ k: list(1) }));
  const held = get(entries, "k");
  assert.equal(rt.method(K("remove"), 0, entries, ["k"]), held);
});
