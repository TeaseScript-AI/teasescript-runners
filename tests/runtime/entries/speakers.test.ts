import assert from "node:assert/strict";
import { testPlace } from "../../helpers/resume-place.js";
import { compileProject } from "../../../src/compiler.js";
import { ProgramTable } from "../../../src/compiler/javascript/places.js";
import { validatedPlanSha256 } from "../../../src/runtime/debug/source-sidecar.js";
import { planLabel } from "../../../src/operand-labels.js";
import type { ExpressionPlan, InstructionPlan } from "../../../src/plan/model.js";
import { PLAYER } from "../../../src/speaker-terms.js";
import { continuationAnalysis } from "../../../src/plan/continuation-analysis.js";
import { sayStagesSelectively } from "../../../src/plan/say-staging.js";
import { speakerTemporaries } from "../../../src/plan/speaker-temporaries.js";
import { normalizeColor } from "../../../src/color.js";
import { RuntimeFault } from "../../../src/runtime/errors.js";
import { fromCanonical, toCanonical } from "../../../src/runtime/native/values/codec.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import type { SayConstant } from "../../../src/runtime/entries/say.js";
import type { RuntimeBuiltinFunction } from "../../../src/runtime/values/builtin-calls.js";
import { canonicalSpeaker } from "../../../src/runtime/native/operations/speakers.js";
import { NativeObject } from "../../../src/runtime/native/values/native-value.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { directState } from "../../helpers/expected-play/direct-state.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import {
  compareModule,
  ending,
  facts,
  fieldAtEnd,
  HOST,
  host,
  internalFault,
  named,
  ownEnding,
  program,
} from "./hand-written.js";

// The speaker entries and a `say` with a speaker and a presentation, in generated code written by hand for each
// instruction of a plan in order, played and checked against their expected rows, the play's own ending named so that
// a match is the case it means; and called directly where no valid plan reaches a failure.

const test = expectedTest(import.meta.url);

/** Generated code for `plan`'s instructions in plan order, and its constants: the forms these tests use. */
function written(
  plan: InstructionPlan,
  table: ProgramTable,
): { body: string; constants: unknown[] } {
  const constants: unknown[] = [];
  const K = (value: unknown) => `K[${constants.push(value) - 1}]`;
  const speakers = new Set(
    plan.instructions.flatMap((each) => (each.kind === "declareSpeaker" ? [each.name] : [])),
  );
  // The temporaries that hold a prepared message's speaker, and those that hold a prepared reference.
  const contextual = speakerTemporaries(plan);
  const handles = new Set<number>();
  const code = (index: number, expression: ExpressionPlan): string => {
    const place = table.place(index, expression.span);
    switch (expression.kind) {
      case "literal":
        return JSON.stringify(expression.value);
      case "identifier":
        return expression.name === "speaker" && !speakers.has("speaker")
          ? `rt.contextualSpeaker(null, ${place})`
          : `rt.global(${K({ name: expression.name })}, ${place})`;
      case "temporary":
        return contextual.has(expression.temporaryId)
          ? `rt.contextualSpeaker(null, ${place}, t[${expression.temporaryId}])`
          : `t[${expression.temporaryId}]`;
      case "object": {
        const names = expression.properties.map((property) => property.name);
        const values = expression.properties.map((property) => code(index, property.value));
        return `rt.object(${K({ names })}, ${place}, [${values.join(", ")}])`;
      }
      case "property": {
        const constant = {
          name: expression.name,
          object: facts(plan, table, index, expression.object),
        };
        return `rt.property(${K(constant)}, ${place}, ${code(index, expression.object)})`;
      }
      case "call": {
        assert.ok(expression.callee.kind === "identifier");
        const constant = {
          name: expression.callee.name,
          names: expression.arguments.map((argument) =>
            argument.kind === "named" ? argument.name : null,
          ),
          labels: expression.arguments.map((argument) => planLabel(argument.value, plan)),
        };
        const args = expression.arguments.map((argument) => code(index, argument.value));
        return `rt.builtin(${K(constant)}, ${place}, [${args.join(", ")}])`;
      }
      default:
        throw new Error(`These tests write no code for a ${expression.kind}.`);
    }
  };
  const lines = ["const t = [];"];
  for (const [index, instruction] of plan.instructions.entries()) {
    const at = table.place(index);
    switch (instruction.kind) {
      case "declareSpeaker": {
        const constant = {
          name: instruction.name,
          properties: instruction.properties.map((property) => ({
            name: property.name,
            place: table.place(index, property.span),
          })),
        };
        const values = instruction.properties.map(
          (property) => `() => ${code(index, property.value)}`,
        );
        lines.push(`rt.declareSpeaker(${K(constant)}, ${at}, [${values.join(", ")}]);`);
        break;
      }
      case "declareGlobal": {
        const check = { name: instruction.name, check: instruction.typeCheck ?? null };
        const value = table.place(index, instruction.value.span);
        lines.push(
          `rt.beginGlobal(${K({ name: instruction.name })}, ${at});`,
          `rt.declareGlobal(${K(check)}, ${value}, ${code(index, instruction.value)});`,
        );
        break;
      }
      case "setDefaultSpeaker":
        lines.push(`rt.setDefaultSpeaker(${K({ name: instruction.name })}, ${at});`);
        break;
      case "prepareSaySpeaker": {
        const speaker = K({ speaker: instruction.speaker });
        lines.push(
          `t[${instruction.destinationTemporary}] = rt.prepareSaySpeaker(${speaker}, ${at});`,
        );
        break;
      }
      case "prepareSayContextualSpeaker": {
        const prepared = `t[${instruction.speakerTemporary}]`;
        lines.push(
          `t[${instruction.destinationTemporary}] = rt.prepareSayContextualSpeaker(null, ${at}, ${prepared});`,
        );
        break;
      }
      case "storeTemporary":
        lines.push(`t[${instruction.temporaryId}] = ${code(index, instruction.value)};`);
        break;
      case "say": {
        assert.equal(instruction.pacing, "instant");
        const constant = {
          selective: sayStagesSelectively(instruction),
          pacing: "instant",
          skipPolicy: instruction.skipPolicy,
          literal: instruction.value.kind === "literal",
          text: table.place(index, instruction.value.span),
          speaker: instruction.speaker,
          prepared: instruction.speakerTemporary !== undefined,
          presentation: instruction.presentation !== null,
          preparedText: false,
        };
        const presentation =
          instruction.presentation === null ? "undefined" : code(index, instruction.presentation);
        const speaker =
          instruction.speakerTemporary === undefined
            ? "undefined"
            : `t[${instruction.speakerTemporary}]`;
        const text = `() => ${code(index, instruction.value)}`;
        lines.push(
          `rt.say(${K(constant)}, ${at}, ${text}, undefined, ${presentation}, ${speaker});`,
        );
        break;
      }
      case "prepareReference": {
        const root = instruction.expression;
        assert.ok(root.kind === "identifier", "a reference these tests prepare is a global's");
        const keepsRoot =
          continuationAnalysis(plan).preparedReferenceTemporaries.get(
            instruction.destinationTemporary,
          ) === true;
        const constant = K({ name: root.name, keepsRoot, last: true });
        handles.add(instruction.destinationTemporary);
        lines.push(
          `t[${instruction.destinationTemporary}] = rt.prepareGlobal(${constant}, ${table.place(index, root.span)});`,
        );
        break;
      }
      case "validateAssignmentTarget":
      case "assign": {
        const target = instruction.target;
        assert.ok(target.kind === "property" && target.object.kind === "preparedReference");
        const constant = K({
          property: target.name,
          object: table.place(index, target.object.span),
          requireExisting: instruction.kind === "assign" && instruction.requireExisting === true,
        });
        const handle = `t[${target.object.temporaryId}]`;
        const at = table.place(index, target.span);
        if (instruction.kind === "validateAssignmentTarget") {
          lines.push(`rt.validateTarget(${constant}, ${at}, ${handle});`);
          break;
        }
        assert.equal(instruction.typeCheck, undefined);
        assert.equal(instruction.partChecks, undefined);
        lines.push(
          `rt.storeProperty(${constant}, ${at}, ${handle}, ${code(index, instruction.value)});`,
        );
        break;
      }
      case "clearTemporary":
      case "clearTemporaries":
        for (const id of instruction.kind === "clearTemporary"
          ? [instruction.temporaryId]
          : instruction.temporaryIds)
          if (handles.delete(id)) lines.push(`rt.release(t[${id}]);`);
        break;
      case "exit":
        lines.push(`return rt.exit(null, ${at});`);
        return { body: lines.join(" "), constants };
      default:
        throw new Error(`These tests write no code for a ${instruction.kind}.`);
    }
  }
  throw new Error("The plan has no exit.");
}

/**
 * The play's ending for `source` with the host's `hostValue`, and its own: its status, or its failure; `warnings`, those
 * its compile gives.
 */
async function compared(
  source: string,
  hostValue?: SerializableRuntimeValue,
  warnings: readonly string[] = [],
) {
  return comparedPlan(program(`${source}\nexit`, undefined, warnings), hostValue);
}

/** `compared` for a compiled plan and its table. */
async function comparedPlan(
  { plan, table }: { plan: InstructionPlan; table: ProgramTable },
  hostValue?: SerializableRuntimeValue,
) {
  const { body, constants } = written(plan, table);
  const trace = await compareModule(plan, table, body, constants, host(hostValue));
  const failure = fieldAtEnd(trace, "failure");
  const path =
    typeof failure === "object" && failure !== null && !Array.isArray(failure)
      ? failure.path
      : null;
  return { verdict: ending(trace), own: ownEnding(trace), path };
}

const halted = { verdict: "halted", own: "halted", path: null };

/** That `result` is a play's failure with `code`, whose message starts with `message`. */
function failed(result: { verdict: string; own: string }, code: string, message = ""): void {
  assert.equal(result.verdict, "failed", result.own);
  assert.ok(result.own.startsWith(`${code} ${message}`), result.own);
}

const EMPTY: SerializableRuntimeValue = { kind: "list", items: [] };

test("declared speakers show in says by name, by default and as the player, with their presentation", async () => {
  // A speaker without a name of its own warns once, at the first say that shows it, prepared or not.
  assert.deepEqual(
    await compared(
      'speaker dom {}\nspeaker dom\nsay prose "a", instant\nsay prose "b", instant\nsay "c", instant',
    ),
    halted,
  );
  assert.deepEqual(
    await compared(
      [
        "speaker ann {",
        '  title: "Mistress"',
        '  color: "red"',
        '  presentation: "prose"',
        '  bubble: { background: "blue" }',
        "}",
        "speaker bob {",
        '  firstName: "Bob"',
        '  lastName: "Brown"',
        '  font: "serif"',
        "}",
        "speaker ann",
        'say as bob "x", instant',
        'say "y", instant',
        'say bubble "z", instant',
        'say as bob prose(color: "white") "w", instant',
        'say as player "me", instant',
        'say as player prose "me again", instant',
        "speaker bob",
        'say prose "v", instant',
        "speaker player",
        'say "mine", instant',
      ].join("\n"),
    ),
    halted,
  );
});

test("a say's speaker fails where today's does, and a prepared speaker's warning outlives its say's failure", async () => {
  // The prepared speaker warns before the presentation, or the text, fails; a plain say's warning goes with its stage.
  failed(
    await compared('speaker dom {}\nspeaker dom\nsay prose(font: hostValue) "a", instant', 7, [
      "TSV078",
    ]),
    "TSR050",
  );
  failed(
    await compared("speaker dom {}\nsay as dom prose hostValue.first, instant", EMPTY, ["TSV043"]),
    "TSR018",
  );
  failed(
    await compared("speaker dom {}\nsay as dom hostValue.first, instant", EMPTY, ["TSV043"]),
    "TSR018",
  );
  // A speaker's own name, as a say shows it.
  const shown = 'speaker dom {\n  displayName: hostValue\n}\nsay as dom "a", instant';
  failed(await compared(shown, ""), "TSR022");
  assert.deepEqual(await compared(shown, 7), halted);
});

test("a speaker's declaration fails at its property and leaves no part of itself", async () => {
  const declared = [
    "speaker ann {",
    '  title: "A"',
    "}",
    "speaker dom {",
    '  firstName: "D"',
    "  title: hostValue.first",
    "}",
    'say as ann "a", instant',
  ].join("\n");
  failed(await compared(declared, EMPTY, ["TSV043"]), "TSR018");
  assert.deepEqual(await compared(declared, { kind: "list", items: ["T"] }, ["TSV043"]), halted);
  const skippable = 'speaker dom {\n  defaultSaySkippable: hostValue\n}\nsay as dom "a", instant';
  failed(await compared(skippable, 1), "TSR050", "Speaker property 'defaultSaySkippable'");
  assert.deepEqual(await compared(skippable, false), halted);
});

test("a speaker declared in a second file fails at its property in that file, as today's", async () => {
  const { plan, diagnostics } = compileProject(
    [
      { path: "main.tease", source: 'say as dom "a", instant\nexit' },
      { path: "cast.tease", source: "speaker dom {\n  title: hostValue.first\n}" },
    ],
    HOST,
  );
  assert.ok(plan !== null, JSON.stringify(diagnostics));
  const table = new ProgramTable(plan, validatedPlanSha256(plan));
  named(
    plan,
    'main.tease: say as dom "a", instant / cast.tease: speaker dom { title: hostValue.first }',
  );
  const result = await comparedPlan({ plan, table }, EMPTY);
  failed(result, "TSR018");
  // The row holds the failure's file too: the declaring file.
  assert.equal(result.path, "cast.tease");
  assert.deepEqual(await comparedPlan({ plan, table }, { kind: "list", items: ["T"] }), halted);
});

test("a global's start value reads a speaker declared before it, and toJson reads a speaker's properties", async () => {
  assert.deepEqual(
    await compared(
      'speaker dom {\n  title: "T"\n}\nglobal holder = { who: dom }\nsay toJson(holder, files: false), instant',
    ),
    halted,
  );
});

/** Five instant says of literals: places 0 to 4 are says that stage selectively, place 5 is the exit. */
const SAYS = `${["a", "b", "c", "d", "e"].map((text) => `say "${text}", instant`).join("\n")}\nexit`;

/** An instant say whose text calls the host's `same`: place 0 is a say that stages the whole state. */
const WHOLE = 'say same("x"), instant\nexit';

/**
 * One session's library over a fresh state of `source` with `globals` and the host's functions `builtins`, and its
 * state: a say a test calls stands at a place of its plan's say of the same staging (`SAYS`, `WHOLE`).
 */
function direct(
  globals: Record<string, SerializableRuntimeValue> = {},
  source = SAYS,
  builtins?: Readonly<Record<string, RuntimeBuiltinFunction>>,
) {
  const plan = compileValidPlan(
    source,
    builtins === undefined ? undefined : { builtins: Object.keys(builtins) },
  );
  return directState(plan, { globals, ...(builtins === undefined ? {} : { builtins }) });
}

/** Whether `error` is today's fault `code` with `message` at `place`. */
function isFault(error: unknown, code: string, message: string, place: number): boolean {
  return (
    error instanceof RuntimeFault &&
    error.code === code &&
    error.message === message &&
    error.place === place
  );
}

const DOM = { name: "dom", properties: [] };

test("a declaration of a name the globals hold, or of a property twice, is today's internal fault and changes nothing", () => {
  const { rt, state } = direct();
  rt.declareSpeaker(DOM, 0, []);
  const before = JSON.stringify(state.snapshot);
  assert.throws(
    () => rt.declareSpeaker(DOM, 3, []),
    (error) => isFault(error, "TSR001", internalFault("The plan sets up speaker 'dom' twice."), 3),
  );
  const twice = {
    name: "ann",
    properties: [
      { name: "title", place: 4 },
      { name: "title", place: 5 },
    ],
  };
  let calls = 0;
  const value = () => {
    calls += 1;
    return "T";
  };
  assert.throws(
    () => rt.declareSpeaker(twice, 3, [value, value]),
    (error) =>
      isFault(
        error,
        "TSR007",
        internalFault("The plan gives speaker 'ann' the property 'title' twice."),
        5,
      ),
  );
  // The second property's value is not evaluated, and neither the speaker nor its global stays.
  assert.equal(calls, 1);
  assert.equal(JSON.stringify(state.snapshot), before);
  assert.deepEqual(
    state.speakers.map((speaker) => speaker.identifier),
    ["dom"],
  );
  assert.deepEqual([...state.globals.keys()], ["dom"]);
  assert.equal(state.startValue, null);
});

test("a property's own fault keeps its place, its start value is the speaker's, and it reads the speaker itself", () => {
  const { rt, state } = direct();
  const constant = { name: "dom", properties: [{ name: "title", place: 4 }] };
  // A draw in a start value is today's TSR067, at the drawing entry's place.
  const pick = { name: "random", object: { place: 6, label: null, name: null, literal: false } };
  assert.throws(
    () => rt.declareSpeaker(constant, 3, [() => rt.property(pick, 6, ["a", "b"])!]),
    (error) => error instanceof RuntimeFault && error.code === "TSR067" && error.place === 6,
  );
  assert.equal(state.startValue, null);
  assert.deepEqual(state.speakers, []);
  assert.equal(state.snapshot.nextSpeakerId, 1);
  assert.deepEqual([...state.globals.keys()], []);
  let called = 0;
  rt.declareSpeaker(constant, 3, [
    () => {
      called += 1;
      assert.deepEqual(state.startValue, { kind: "speaker", name: "dom" });
      assert.equal(state.snapshot.contextualSpeaker, 1);
      assert.deepEqual(rt.global({ name: "dom" }, 6), {
        kind: "speakerReference",
        speakerId: 1,
        identifier: "dom",
      });
      return "T";
    },
  ]);
  assert.equal(called, 1);
  assert.equal(state.snapshot.contextualSpeaker, null);
  assert.deepEqual(state.speakers.map(canonicalSpeaker), [
    { id: 1, identifier: "dom", properties: [{ name: "title", value: "T" }] },
  ]);
});

test("a default of a name that is no speaker, and a prepared speaker that is not one, are today's internal faults", () => {
  const { rt, state } = direct({ hostValue: 1 });
  assert.throws(
    () => rt.setDefaultSpeaker({ name: "hostValue" }, 2),
    (error) => isFault(error, "TSR023", internalFault("'hostValue' is not a declared speaker."), 2),
  );
  assert.equal(state.snapshot.defaultSpeaker, null);
  assert.equal(rt.prepareSaySpeaker({ speaker: null }, 2), null);
  assert.equal(rt.prepareSayContextualSpeaker(null, 2, null), null);
  assert.throws(
    () => rt.prepareSayContextualSpeaker(null, 2, "dom"),
    (error) =>
      isFault(error, "TSR053", internalFault("The prepared speaker of a say is invalid."), 2),
  );
});

test("a say whose operands do not match its constant, and a declaration without a value per property, are defects", () => {
  const { rt } = direct();
  const constant = {
    selective: true,
    pacing: "instant",
    skipPolicy: null,
    literal: true,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  } as const;
  assert.throws(() => rt.say({ ...constant, presentation: true }, 0, () => "a"), /presentation/);
  assert.throws(() => rt.say(constant, 0, () => "a", undefined, undefined, null), /speaker/);
  assert.throws(() => rt.declareSpeaker(DOM, 0, [() => 1]), /values/);
});

/**
 * `dom` declared with a list `names`, a dict `moods`, an object `options` and `kept`, no value yet, and the names it is
 * read by; its says stage as `selective` ones.
 */
function declaredDom(selective = true) {
  const { rt, state } = direct({}, selective ? SAYS : WHOLE, {
    same: ({ positional }) => positional[0]!,
  });
  rt.declareSpeaker(
    {
      name: "dom",
      properties: [
        { name: "names", place: 0 },
        { name: "moods", place: 0 },
        { name: "options", place: 0 },
        { name: "kept", place: 0 },
      ],
    },
    0,
    [
      () => [["a"], "b"],
      () => fromCanonical({ kind: "dict", entries: [{ key: "calm", value: 1 }] }),
      () => fromCanonical({ kind: "object", properties: [{ name: "tone", value: "a" }] }),
      () => null,
    ],
  );
  const dom = rt.global({ name: "dom" }, 0);
  const object = { place: 0, label: "dom", name: "dom", literal: false };
  const read = (name: string) => rt.property({ name, object }, 0, dom)!;
  /** The speaker's properties, canonical. */
  const held = () =>
    Object.fromEntries(
      state.speakers[0]!.properties.entries().map(([name, value]) => [name, toCanonical(value)]),
    );
  return { rt, state, dom, read, held };
}

const ARGUMENT = { place: 0, label: null, name: null, literal: false };
/** A call of the changing method `name` with `count` positional arguments of a receiver named `xs`. */
const change = (name: string, count: number) => ({
  name,
  names: Array.from({ length: count }, () => null),
  labels: Array.from({ length: count }, () => null),
  index: count === 0 ? null : ARGUMENT,
  indexCheck: false,
  receiver: { label: "xs" },
});

test("a speaker's property is its own value: a store, a join and a changing method through its name or an alias change the speaker, and a copy does not", () => {
  const { rt, dom, read, held } = declaredDom();
  // Another name for the speaker, as `let s = dom` gives it, reads the same value.
  const s = rt.copy(dom);
  const object = { place: 0, label: "s", name: "s", literal: false };
  const names = read("names");
  assert.equal(rt.property({ name: "names", object }, 0, s), names);
  // A store below the property through a path from the speaker's name.
  const h = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: false }, 0);
  rt.prepareProperty({ name: "names", object: { label: "dom" }, last: true }, 0, h);
  const index = { place: 0, label: "0", name: null, literal: true };
  rt.storeIndex({ index, object: 0 }, 0, h, 1, "c");
  rt.release(h);
  // A changing method of the value read through `s`, of its nested list, and of the dict.
  rt.method(change("add", 1), 0, rt.property({ name: "names", object }, 0, s)!, ["d"]);
  assert.ok(Array.isArray(names));
  rt.method(change("add", 1), 0, names[0]!, ["e"]);
  rt.method(change("remove", 1), 0, read("moods"), ["calm"]);
  // A store into the object, through a path from `s`.
  const o = rt.prepareSlot({ slot: 0, name: "s", keepsRoot: false, last: false }, 0, s);
  rt.prepareProperty({ name: "options", object: { label: "s" }, last: true }, 0, o);
  rt.storeProperty({ property: "tone", object: 0, requireExisting: true }, 0, o, "b");
  rt.release(o);
  // A join into the speaker's own list, which is `left` itself, joins in place; with a `left` it does not hold, nothing.
  const j = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: true }, 0);
  const append = { typeCheck: null, property: "names", object: 0 };
  assert.equal(rt.appendProperty(append, 0, j, rt.copy(names), ["x"]), false);
  assert.equal(rt.appendProperty(append, 0, j, names, ["f"]), true);
  rt.release(j);
  assert.equal(read("names"), names);
  // A copy is the program's own: changing it, or what a store took from it, leaves the speaker as it is.
  const own = rt.copy(names);
  rt.method(change("add", 1), 0, own, ["g"]);
  const k = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: true }, 0);
  const stored = ["h"];
  rt.storeProperty({ property: "kept", object: 0, requireExisting: false }, 0, k, stored);
  rt.release(k);
  stored.push("i");
  assert.deepEqual(held(), {
    names: { kind: "list", items: [{ kind: "list", items: ["a", "e"] }, "c", "d", "f"] },
    moods: { kind: "dict", entries: [] },
    options: { kind: "object", properties: [{ name: "tone", value: "b" }] },
    kept: { kind: "list", items: ["h"] },
  });
});

test("a changing method changes the value it is given, not the property as it stands at the call", () => {
  const { rt, read, held } = declaredDom();
  const receiver = read("names");
  // An argument replaced the property before the call, as `dom.names.add(f())` lets `f` do.
  const h = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: true }, 0);
  rt.storeProperty({ property: "names", object: 0, requireExisting: false }, 0, h, []);
  rt.release(h);
  rt.method(change("add", 1), 0, receiver, ["x"]);
  assert.deepEqual(held().names, { kind: "list", items: [] });
});

test("a store through a value that holds a speaker changes the speaker, and a pending path through it leads to the change", () => {
  const { rt, dom, read } = declaredDom();
  // `dom.names[1]` prepared, held while a store through a value no variable holds, `{ who: dom }.who.names[1]`, changes
  // it.
  const kept = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: false }, 0);
  rt.prepareProperty({ name: "names", object: { label: "dom" }, last: false }, 0, kept);
  const position = { place: 0, label: "1", name: null, literal: true };
  const indexStep = { object: { label: "dom.names" }, index: position, last: true };
  rt.prepareReceiver(indexStep, 0, kept);
  rt.prepareIndex(indexStep, 0, kept, 1);
  const holder = rt.object({ names: ["who"] }, 0, [dom]);
  const detached = rt.prepareValue({ keepsRoot: true, last: false }, 0, holder);
  rt.prepareProperty({ name: "who", object: { label: null }, last: false }, 0, detached);
  rt.prepareProperty({ name: "names", object: { label: null }, last: true }, 0, detached);
  const index = { place: 0, label: "1", name: null, literal: true };
  rt.storeIndex({ index, object: 0 }, 0, detached, 1, "z");
  rt.release(detached);
  // The speaker changed; the held path is walked where it is used (V30 §5), so it reads the stored value.
  assert.deepEqual(toCanonical(read("names")), {
    kind: "list",
    items: [{ kind: "list", items: ["a"] }, "z"],
  });
  assert.equal(rt.referenceValue({}, 0, kept), "z");
  rt.release(kept);
});

test("a failed say puts back the speaker's list and dict, so pending paths through them lead where they led before", () => {
  const { rt, read, held } = declaredDom(false);
  // A caller's `dom.names[1] = f()` pending while `f`'s say removes the first item, then fails.
  const kept = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: false }, 0);
  rt.prepareProperty({ name: "names", object: { label: "dom" }, last: false }, 0, kept);
  const position = { place: 0, label: "1", name: null, literal: true };
  const indexStep = { object: { label: "dom.names" }, index: position, last: true };
  rt.prepareReceiver(indexStep, 0, kept);
  rt.prepareIndex(indexStep, 0, kept, 1);
  // And a receiver `dom.moods` pending, as `dom.moods.remove(g())` gives it, whose entry the say removes.
  const receiver = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: false }, 0);
  rt.prepareProperty({ name: "moods", object: { label: "dom" }, last: true }, 0, receiver);
  const before = held();
  const say: SayConstant = {
    selective: false,
    pacing: "instant",
    skipPolicy: null,
    literal: false,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  assert.throws(
    () =>
      rt.say(say, 0, () => {
        rt.method(change("removeFirst", 0), 0, read("names"), []);
        rt.method(change("remove", 1), 0, rt.referenceValue({}, 0, receiver)!, ["calm"]);
        return rt.notBoolean({ rule: "condition", label: null }, 0, 1);
      }),
    (error) => error instanceof RuntimeFault && error.code === "TSR026",
  );
  assert.deepEqual(held(), before);
  assert.equal(rt.referenceValue({}, 0, kept), "b");
  assert.deepEqual(toCanonical(rt.referenceValue({}, 0, receiver)!), {
    kind: "dict",
    entries: [{ key: "calm", value: 1 }],
  });
  rt.release(receiver);
  rt.release(kept);
});

test("a declaration whose property's callback changes a global in place, then fails, gives the global its contents back", () => {
  const start: SerializableRuntimeValue = { kind: "list", items: [1] };
  const { rt, state } = direct({ hostValue: start });
  // Called as no compiled plan calls it (TSV055 refuses a call in a property): a start value that changes a global, then
  // one that fails.
  assert.throws(
    () =>
      rt.declareSpeaker(
        {
          name: "dom",
          properties: [
            { name: "names", place: 0 },
            { name: "defaultSaySkippable", place: 0 },
          ],
        },
        0,
        [
          () => {
            rt.method(change("add", 1), 0, rt.global({ name: "hostValue" }, 0), [2]);
            assert.deepEqual(toCanonical(state.globals.get("hostValue")!), {
              kind: "list",
              items: [1, 2],
            });
            return "a";
          },
          () => "not a boolean",
        ],
      ),
    (error) => error instanceof RuntimeFault && error.code === "TSR050",
  );
  assert.deepEqual(toCanonical(state.globals.get("hostValue")!), start);
});

test("a say reads its speaker's skip default after its text, as today's", () => {
  // Its say stages the whole state, and requests its reading time at its own await place, `2 * 0 + 1`.
  const { rt, state } = direct({}, 'say same("x")\nexit', {
    same: ({ positional }) => positional[0]!,
  });
  rt.declareSpeaker({ name: "dom", properties: [{ name: "defaultSaySkippable", place: 0 }] }, 0, [
    () => true,
  ]);
  rt.setDefaultSpeaker({ name: "dom" }, 0);
  const constant: SayConstant = {
    selective: false,
    pacing: "smart",
    resume: testPlace(1),
    skipPolicy: null,
    literal: false,
    text: 0,
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
  };
  rt.say(constant, 0, () => {
    const h = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: true }, 0);
    rt.storeProperty(
      { property: "defaultSaySkippable", object: 0, requireExisting: false },
      0,
      h,
      false,
    );
    rt.release(h);
    return "x";
  });
  const action = state.snapshot.foregroundAction;
  assert.ok(action?.kind === "chatPacingGate");
  assert.equal(action.skippable, false);
});

test("built-in and host functions read copies of their arguments: what they give is not the speaker's", () => {
  const { rt, read, held } = declaredDom();
  const names = read("names");
  const fromHost = rt.host({ name: "same", names: [null], callee: 0 }, 0, [names]);
  assert.ok(Array.isArray(fromHost));
  fromHost.push("host");
  const h = rt.prepareGlobal({ name: "dom", keepsRoot: false, last: true }, 0);
  const ranked = fromCanonical({
    kind: "list",
    items: [{ kind: "object", properties: [{ name: "v", value: 2 }] }],
  });
  rt.storeProperty({ property: "kept", object: 0, requireExisting: false }, 0, h, ranked);
  rt.release(h);
  // `randomWeighted` gives one of its first argument's items.
  const fromBuiltin = rt.builtin(
    { name: "randomWeighted", names: [null, "weight"], labels: [null, null] },
    0,
    [read("kept"), "v"],
  );
  assert.ok(fromBuiltin instanceof NativeObject);
  fromBuiltin.properties.set("v", 9);
  assert.deepEqual(held().names, { kind: "list", items: [{ kind: "list", items: ["a"] }, "b"] });
  assert.deepEqual(held().kept, {
    kind: "list",
    items: [{ kind: "object", properties: [{ name: "v", value: 2 }] }],
  });
});

test("a store gives the player any property (V30 §37)", () => {
  const { rt, state } = direct();
  rt.declareSpeaker({ name: PLAYER, properties: [] }, 0, []);
  const h = rt.prepareGlobal({ name: PLAYER, keepsRoot: false, last: true }, 0);
  rt.storeProperty({ property: "points", object: 0, requireExisting: false }, 0, h, 7);
  rt.release(h);
  assert.deepEqual([...state.speakers[0]!.properties], [["points", 7]]);
});

test("a read of a property a speaker lacks is today's TSR017", () => {
  const { rt } = direct();
  rt.declareSpeaker(DOM, 0, []);
  const object = { place: 0, label: "dom", name: "dom", literal: false };
  assert.throws(
    () => rt.property({ name: "mood", object }, 2, rt.global({ name: "dom" }, 0)),
    (error) => isFault(error, "TSR017", "Speaker 'dom' has no property 'mood'.", 2),
  );
});

test("a read of the contextual speaker with none is today's TSR071", () => {
  const { rt } = direct();
  const message = (error: unknown) =>
    error instanceof RuntimeFault && error.code === "TSR071" && error.place === 2;
  assert.throws(() => rt.contextualSpeaker(null, 2), message);
  assert.throws(() => rt.contextualSpeaker(null, 2, null), message);
});

test("a prepared say's contextual speaker is a reference to its speaker", () => {
  const { rt } = direct();
  rt.declareSpeaker({ name: "dom", properties: [{ name: "title", place: 0 }] }, 0, [() => "T"]);
  const prepared = rt.prepareSaySpeaker({ speaker: "dom" }, 0);
  assert.deepEqual(rt.prepareSayContextualSpeaker(null, 0, prepared), {
    kind: "speakerReference",
    speakerId: 1,
    identifier: "dom",
  });
});

test("a reading time may be skipped as the say's speaker says, unless the say says otherwise", () => {
  for (const [skipPolicy, flag, skippable] of [
    [null, false, false],
    [null, true, true],
    ["skippable", false, true],
    ["unskippable", true, false],
  ] as const) {
    // The say requests its reading time at its own await place, `2 * 0 + 1`.
    const { rt, state } = direct({}, 'say "first"\nexit');
    const constant = { name: "dom", properties: [{ name: "defaultSaySkippable", place: 0 }] };
    rt.declareSpeaker(constant, 0, [() => flag]);
    rt.setDefaultSpeaker({ name: "dom" }, 0);
    const say = {
      selective: true,
      pacing: "smart",
      resume: testPlace(1),
      skipPolicy,
      literal: true,
      text: 0,
      speaker: null,
      prepared: false,
      presentation: false,
      preparedText: false,
    } as const;
    rt.say(say, 0, () => "first");
    const action = state.snapshot.foregroundAction;
    assert.ok(action?.kind === "chatPacingGate");
    assert.equal(action.skippable, skippable, `${skipPolicy} over ${flag}`);
  }
});

test("the player's prepared say speaker has its font and colour, no name, no avatar and no warning", () => {
  const { rt, state } = direct();
  const names = ["font", "color", "avatar", "displayName"];
  rt.declareSpeaker({ name: "player", properties: names.map((name) => ({ name, place: 0 })) }, 0, [
    () => "serif",
    () => "red",
    () => "me.png",
    () => "Me",
  ]);
  const prepared = toCanonical(rt.prepareSaySpeaker({ speaker: "player" }, 0));
  assert.ok(prepared !== null && typeof prepared === "object" && prepared.kind === "object");
  const shown = Object.fromEntries(prepared.properties.map(({ name, value }) => [name, value]));
  assert.equal(typeof shown.color, "string");
  assert.match(String(shown.color), /^oklch\(/u);
  assert.deepEqual(shown, {
    identifier: "player",
    displayName: "",
    color: normalizeColor("red"),
    font: "serif",
    avatar: null,
    speakerId: 1,
  });
  assert.equal(state.events.length, 0);
});

test("a speaker's properties are read and stored one property deep, through its name and a variable, as today's", async () => {
  assert.deepEqual(
    await compared(
      [
        "speaker dom {",
        '  title: "Mistress"',
        '  gender: "female"',
        "}",
        "say dom.title, instant",
        "say dom.heShe, instant",
        "say dom.displayName, instant",
        'dom.title = "Lady"',
        'dom.firstName = "Ann"',
        'dom.gender = "male"',
        "say dom.heShe, instant",
        "say dom.shortTitle, instant",
        'say as dom "x", instant',
        "global holder = dom",
        'holder.displayName = "D"',
        'say as dom "y", instant',
      ].join("\n"),
    ),
    halted,
  );
  // A store's value is a copy, read before the store.
  assert.deepEqual(
    await compared(
      'speaker dom {\n  title: "T"\n}\ndom.names = hostValue\nsay dom.names, instant',
      { kind: "list", items: ["a", "b"] },
    ),
    halted,
  );
});

test("a speaker's property store fails where today's does", async () => {
  failed(
    await compared(
      'speaker dom {\n  title: "T"\n}\ndom.defaultSaySkippable = hostValue\nsay as dom "a", instant',
      1,
      ["TSV043"],
    ),
    "TSR050",
  );
});

test("the contextual speaker is the say's, the declaration's, or a prepared say's, as today's", async () => {
  assert.deepEqual(
    await compared(
      [
        "speaker dom {",
        '  firstName: "Ann"',
        "  displayName: dom.firstName",
        "  lastName: speaker.firstName",
        "}",
        "say as dom speaker.lastName, instant",
        "say as dom prose speaker.displayName, instant",
        "speaker dom",
        "say speaker.firstName, instant",
      ].join("\n"),
    ),
    halted,
  );
});
