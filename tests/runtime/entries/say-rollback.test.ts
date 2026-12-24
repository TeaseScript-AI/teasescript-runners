import assert from "node:assert/strict";
import { planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan, InstructionPlan } from "../../../src/plan/model.js";
import { sayStagesSelectively } from "../../../src/plan/say-staging.js";
import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import type { SlotView } from "../../../src/runtime/chain/chain.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import { ending, first, moduleText, ownEnding, playModule, program } from "./hand-written.js";
import type { ProgramTable } from "../../../src/compiler/javascript/places.js";

// A `say` whose text or pacing changes a global in place, in generated code written by hand, each play checked against
// its expected row (recorded once from the interpreter): a failed `say` leaves every global as it was, and one that
// succeeds keeps the change. Every case also holds `hostOther`, a nested list no `say` touches, which the row holds too.

const test = expectedTest(import.meta.url);

const GLOBALS = { globals: ["hostValue", "hostOther", "hostPacing"] };

/** The globals' start values: a list to change, a nested list no `say` touches, and a pacing. */
function fresh(pacing: SerializableRuntimeValue) {
  return {
    seed: 7,
    globals: {
      hostValue: { kind: "list", items: [1] },
      hostOther: { kind: "list", items: [{ kind: "list", items: ["a"] }] },
      hostPacing: pacing,
    } satisfies Record<string, SerializableRuntimeValue>,
  };
}

/**
 * Generated code for `expression`, which `say`'s callbacks evaluate: a read of a global, a literal, `<global>.add(n)` as
 * an in-place push that gives `null`, or a built-in's call.
 */
function code(
  plan: InstructionPlan,
  table: ProgramTable,
  index: number,
  expression: ExpressionPlan,
  constants: unknown[],
): string {
  const place = table.place(index, expression.span);
  switch (expression.kind) {
    case "identifier":
      constants.push({ name: expression.name });
      return `rt.global(K[${constants.length - 1}], ${place})`;
    case "literal":
      return JSON.stringify(expression.value);
    case "call": {
      const args = expression.arguments.map((argument) =>
        code(plan, table, index, argument.value, constants),
      );
      if (expression.callee.kind === "property") {
        assert.equal(expression.callee.name, "add");
        const receiver = code(plan, table, index, expression.callee.object, constants);
        return `(${receiver}.push(${args.join(", ")}), null)`;
      }
      assert.ok(expression.callee.kind === "identifier");
      constants.push({
        name: expression.callee.name,
        names: expression.arguments.map(() => null),
        labels: expression.arguments.map((argument) => planLabel(argument.value, plan)),
      });
      return `rt.builtin(K[${constants.length - 1}], ${place}, [${args.join(", ")}])`;
    }
    default:
      throw new Error(`No generated code for a ${expression.kind}.`);
  }
}

/** `source`'s one `say` and `exit` in generated code, played: its ending and its own. */
async function compared(
  source: string,
  pacing: SerializableRuntimeValue = 1,
  warnings: readonly string[] = [],
): Promise<{ readonly verdict: string; readonly own: string }> {
  const { plan, table } = program(`${source}\nexit`, GLOBALS, warnings);
  const { index, instruction } = first(plan, "say");
  const constants: unknown[] = [];
  const pacingPlan =
    typeof instruction.pacing === "object" && instruction.pacing !== null
      ? instruction.pacing
      : null;
  const paced = pacingPlan !== null;
  constants.push({
    selective: sayStagesSelectively(instruction),
    pacing: paced ? "value" : "instant",
    ...(paced ? { resume: 2 * index + 1 } : {}),
    skipPolicy: instruction.skipPolicy,
    literal: instruction.value.kind === "literal",
    text: table.place(index, instruction.value.span),
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  });
  const text = code(plan, table, index, instruction.value, constants);
  const pacingCode =
    pacingPlan !== null ? `, () => ${code(plan, table, index, pacingPlan, constants)}` : "";
  const say = `rt.say(K[0], ${table.place(index)}, () => ${text}${pacingCode});`;
  const exit = `return rt.exit(null, ${table.place(first(plan, "exit").index)});`;
  const options = fresh(pacing);
  const trace = await playModule(plan, table, moduleText(`${say} ${exit}`, constants), options);
  return { verdict: ending(trace), own: ownEnding(trace) };
}

/** The warning an add on the outside value gives, checked when the script runs (V30 §13). */
const ADD = ["TSV043"];

const failed = (result: { verdict: string; own: string }, code: RegExp) => {
  assert.equal(result.verdict, "failed");
  assert.match(result.own, code);
};

test("a say that fails leaves a global its text changed as today's", async () => {
  // The text adds to a list, the pacing then fails.
  failed(
    await compared("say hostValue.add(2), hostPacing", "bad", [...ADD, "TSV078"]),
    /^TSR050 /u,
  );
});

test("a say that fails leaves a global its pacing changed as today's", async () => {
  failed(await compared("say hostOther, hostValue.add(2)"), /^TS[RV]\d{3} /u);
});

test("a say that fails leaves a global a call's argument changed as today's", async () => {
  // The text adds to a list inside a built-in's argument, the pacing then fails.
  failed(
    await compared("say toString(hostValue.add(2)), hostPacing", "bad", [...ADD, "TSV078"]),
    /^TSR050 /u,
  );
});

test("a say that succeeds keeps the change its text made, as today's", async () => {
  assert.deepEqual(await compared("say hostValue.add(2), instant", 1, ADD), {
    verdict: "halted",
    own: "halted",
  });
});

// From source, run by generated code: a whole-stage `say` whose text or pacing changes a value in place and then fails
// leaves the failing frames' lists, sets, dicts and objects (bindings and slots), and the globals, as they were before
// the say, each stated below.

const HOSTED = { globals: ["h", "g"] };
const START: SerializableRuntimeValue = { kind: "list", items: [10, 20] };

/** A value in a short notation: a list `[..]`, a set `set[..]`, a dict `{k: v}`, an object `(k: v)`, a scalar as JSON. */
function shown(value: SerializableRuntimeValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  switch (value.kind) {
    case "list":
      return `[${value.items.map(shown).join(", ")}]`;
    case "set":
      return `set[${value.items.map(shown).join(", ")}]`;
    case "dict":
      return `{${value.entries.map((entry) => `${entry.key}: ${shown(entry.value)}`).join(", ")}}`;
    case "object":
      return `(${value.properties.map((field) => `${field.name}: ${shown(field.value)}`).join(", ")})`;
    default:
      return value.kind;
  }
}

/** Whether a frame's value or slot is a list, a set, a dict or an object. */
const composite = (value: SlotView): value is SerializableRuntimeValue =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  ["list", "set", "dict", "object"].includes(value.kind);

/**
 * What generated code shows of `source`'s run with `h` the text "bad": its failure's code, sorted renderings of the
 * lists, sets, dicts and objects its frames hold (activation records and slots), and
 * renderings of its globals and its speakers' properties.
 */
async function failedStates(source: string) {
  const compiled = compileProject([{ path: "main.tease", source: `${source}\nexit` }], HOSTED);
  assert.ok(
    compiled.plan !== null,
    compiled.diagnostics.map((diagnostic) => diagnostic.message).join("; "),
  );
  const plan = compiled.plan;
  const options = { seed: 7, globals: { h: "bad", g: START } };
  const generated = generateJavaScript(plan);
  // EVIDENCE: invariant: the module `generateJavaScript` writes exports its program function as its default.
  const module = (await import(
    `data:text/javascript;base64,${Buffer.from(generated.module).toString("base64")}`
  )) as { default: Parameters<typeof loadBuild>[2] };
  const session = createFreshGeneratedSession(
    loadBuild(plan, generated.table, module.default),
    options,
  );
  session.run();
  const view = session.inspectState();
  const speakers = (
    all: readonly { properties: readonly { name: string; value: SerializableRuntimeValue }[] }[],
  ) => all.map((speaker) => speaker.properties.map((p) => `${p.name}=${shown(p.value)}`).join(" "));
  const globals = (all: readonly { name: string; value: SerializableRuntimeValue }[]) =>
    all.map((binding) => `${binding.name}=${shown(binding.value)}`);
  // Frames that share an activation record show its one view: each view counts once.
  const records = new Set(view.chain.map((frame) => frame.bindings));
  return {
    failure: view.state.failure?.code ?? null,
    frames: [
      ...[...records].flatMap((bindings) => bindings.map((binding) => binding.value)),
      ...view.chain.flatMap((frame) => frame.slots),
    ]
      .filter(composite)
      .map(shown)
      .sort(),
    globals: globals(view.globals),
    speakers: speakers(view.state.speakers),
  };
}

/**
 * `source` fails at its say's pacing (`h`), leaving the frames' values `frames` lists and the globals `globals` lists as
 * they started, and no speaker.
 */
async function leaves(
  source: string,
  frames: readonly string[],
  globals: readonly string[] = ["g=[10, 20]"],
): Promise<void> {
  const generated = await failedStates(source);
  assert.equal(generated.failure, "TSR050");
  assert.deepEqual(generated.frames, [...frames].sort());
  for (const global of globals) assert.ok(generated.globals.includes(global), global);
  assert.deepEqual(generated.speakers, []);
}

test("a failed say leaves a file variable, a loop variable and a declared global its text or pacing changed, as today's", async () => {
  await leaves("let x = [1, 2]\nsay x.removeFirst() + g.removeFirst(), h", ["[1, 2]"]);
  await leaves("for item in [[1, 2]] {\n  say item.removeFirst() + g.removeFirst(), h\n}", [
    "[1, 2]",
  ]);
  await leaves(
    'global k = [10, 20]\nlet x = [1, 2]\nsay "a", [h][x.removeFirst() + k.removeFirst() - 11]',
    ["[1, 2]"],
    ["g=[10, 20]", "k=[10, 20]"],
  );
});

test("a failed say gives a value changed twice, a set and a dict their contents back", async () => {
  // The contents before the first change come back, not those before the second.
  await leaves("let x = [[1, 2, 3]]\nsay x[0].removeFirst() + x[0].removeFirst(), h", [
    "[[1, 2, 3]]",
  ]);
  // A member the text adds goes again, and one it removes comes back.
  await leaves('let s = [1, 2].toSet()\nsay "${s.add(3)}", h', ["set[1, 2]"]);
  await leaves("let s = [1, 2].toSet()\nsay s.remove(1), h", ["set[1, 2]"]);
  // A dict's entries come back in their order.
  await leaves('let d = dict {}\nd["a"] = 1\nd["b"] = 2\nsay d.remove("a"), h', ["{a: 1, b: 2}"]);
  await leaves('let d = dict {}\nd["a"] = 1\nsay "${d.clear()}", h', ["{a: 1}"]);
});
