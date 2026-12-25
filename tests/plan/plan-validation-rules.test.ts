import assert from "node:assert/strict";
import baseTest from "node:test";

import type {
  CallExpressionPlan,
  ExpressionPlan,
  Instruction,
  InstructionPlan,
  TypePlan,
} from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { compileValidPlan as plan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";
import { planByCall } from "../helpers/kinds-of-call.js";

const test = skipping(baseTest, import.meta.url);

// #2934's rules: each refuses a plan no compilation gives, made from a compiled one by one edit.

function edited(
  compiled: InstructionPlan,
  at: number,
  change: (instruction: Instruction) => object,
): InstructionPlan {
  const copy = structuredClone(compiled);
  // EVIDENCE: test fixture: the edit gives a plan no compilation gives, which validation is to refuse.
  (copy.instructions as unknown[])[at] = change(copy.instructions[at]!);
  return copy;
}

function errors(built: InstructionPlan): readonly (readonly string[])[] {
  return validateInstructionPlan(built).errors.map(({ code, path, message }) => [
    code,
    path,
    message,
  ]);
}

function at(compiled: InstructionPlan, kind: Instruction["kind"]): number {
  const found = compiled.instructions.findIndex((instruction) => instruction.kind === kind);
  assert.ok(found >= 0, kind);
  return found;
}

function objectOf(value: ExpressionPlan): Extract<ExpressionPlan, { kind: "object" }> {
  assert.ok(value.kind === "object", value.kind);
  return value;
}

test("only a handler has a level, and only the higher one is written", () => {
  const compiled = plan("function f { }\nf()\ntimer async 1 s { }\nwait 2 s\nexit");
  for (const [handler, higherLevel] of [
    ["timer", false],
    [null, true],
  ] as const) {
    const index = compiled.functions.findIndex((each) => each.handler === handler);
    const functions = compiled.functions.map((each, at) =>
      at === index ? { ...each, higherLevel } : each,
    );
    // EVIDENCE: test fixture: a level no compilation gives, which validation is to refuse.
    assert.deepEqual(errors({ ...compiled, functions } as InstructionPlan), [
      ["TSC002", `$.functions[${index}]`, "Only a handler gives higherLevel, as true."],
    ]);
  }
});

test("an object and a speaker give each property name once", () => {
  const object = plan("let o = { a: 1, b: 2 }\nexit");
  const twice = edited(object, 0, (instruction) => {
    assert.ok(instruction.kind === "declareBinding");
    const value = objectOf(instruction.value);
    return {
      ...instruction,
      value: {
        ...value,
        properties: [value.properties[0], { ...value.properties[1]!, name: "a" }],
      },
    };
  });
  assert.deepEqual(errors(twice), [
    [
      "TSC002",
      "$.instructions[0].value.properties[1].name",
      "An object gives each property name once.",
    ],
  ]);

  const speaker = plan('speaker vera {\n  title: "A"\n  mood: "B"\n}\nexit');
  const repeated = edited(speaker, 0, (instruction) => {
    assert.ok(instruction.kind === "declareSpeaker");
    return {
      ...instruction,
      properties: [instruction.properties[0], { ...instruction.properties[1]!, name: "title" }],
    };
  });
  assert.deepEqual(errors(repeated), [
    ["TSC002", "$.instructions[0].properties[1].name", "A speaker gives each property name once."],
  ]);
});

test("a load repairs by any type it reads, and never without one (#5087)", () => {
  const compiled = plan('let v = load("k", default: 1)\nexit');
  const declared = at(compiled, "declareBinding");
  const typed = (type: TypePlan | null) =>
    edited(compiled, declared, (instruction) => {
      assert.ok(instruction.kind === "declareBinding" && instruction.value.kind === "storageLoad");
      return { ...instruction, value: { ...instruction.value, type, repair: true } };
    });
  const record: TypePlan = {
    kind: "object",
    properties: [{ name: "n", type: { kind: "integer" } }],
  };
  for (const type of [
    { kind: "list", element: record },
    { kind: "set", element: record },
    { kind: "dict", element: record },
    { kind: "integer" },
  ] satisfies TypePlan[])
    assert.deepEqual(errors(typed(type)), [], JSON.stringify(type));
  assert.deepEqual(errors(typed(null)), [
    [
      "TSC002",
      `$.instructions[${declared}].value.repair`,
      "Only a load with a type repairs by it.",
    ],
  ]);
});

test("a duration, a calendar duration and a load take a cell's check, and need each of their own fields (#8056)", () => {
  for (const source of ["5 s", "2 calendar mo", 'load("k", default: 1)']) {
    const compiled = plan(`let v = ${source}\nexit`);
    const declared = at(compiled, "declareBinding");
    const withValue = (change: (value: ExpressionPlan) => object) =>
      edited(compiled, declared, (instruction) => {
        assert.ok(instruction.kind === "declareBinding");
        return { ...instruction, value: change(instruction.value) };
      });
    const checked = (kind: string) =>
      withValue((value) => ({
        ...value,
        cellCheck: { type: { kind }, place: "this literal cell" },
      }));
    assert.deepEqual(errors(checked("integer")), [], source);
    assert.deepEqual(
      errors(checked("nothing")).map(([, path]) => path),
      [`$.instructions[${declared}].value.cellCheck.type.kind`],
      source,
    );
    const built = compiled.instructions[declared]!;
    assert.ok(built.kind === "declareBinding");
    // (without a load's `repair`, whose own rule would refuse a missing `type`)
    const own = Object.entries(built.value).filter(([name]) => name !== "repair");
    assert.deepEqual(errors(withValue(() => Object.fromEntries(own))), [], source);
    for (const [field] of own) {
      const lacking = Object.fromEntries(own.filter(([name]) => name !== field));
      assert.notDeepEqual(errors(withValue(() => lacking)), [], `${source} without ${field}`);
    }
  }
});

test("a property of an object type has a presence of maybeAbsent or unproved alone (#5087)", () => {
  const compiled = plan('let v = load("k", default: 1)\nexit');
  const declared = at(compiled, "declareBinding");
  const marked = (presence: unknown) =>
    edited(compiled, declared, (instruction) => {
      assert.ok(instruction.kind === "declareBinding" && instruction.value.kind === "storageLoad");
      const property = { name: "n", type: { kind: "integer" }, presence };
      // oxlint-disable-next-line anti-slop/no-chained-type-assertions -- EVIDENCE: fixture: a property row as a plan's JSON may hold it, its mark of any value.
      const type = { kind: "object", properties: [property] } as unknown as TypePlan;
      return { ...instruction, value: { ...instruction.value, type, repair: true } };
    });
  for (const wrong of [true, "required", null])
    assert.deepEqual(errors(marked(wrong)), [
      [
        "TSC002",
        `$.instructions[${declared}].value.type.properties[0].presence`,
        'Object type property presence must be "maybeAbsent" or "unproved".',
      ],
    ]);
});

test("a call names each named argument once", () => {
  const compiled = plan("say toJson(1, files: false), instant\nexit");
  const say = at(compiled, "say");
  const twice = edited(compiled, say, (instruction) => {
    assert.ok(instruction.kind === "say" && instruction.value.kind === "call");
    const { arguments: given } = instruction.value;
    return { ...instruction, value: { ...instruction.value, arguments: [...given, given[1]] } };
  });
  assert.deepEqual(errors(twice), [
    [
      "TSC002",
      `$.instructions[${say}].value.arguments[2].name`,
      "A call names each named argument once.",
    ],
  ]);
});

test("an assignment cannot replace a speaker's name, while an alias's stays valid", () => {
  const compiled = plan(
    'speaker vera { title: "A" }\nlet alias: speaker? = vera\nalias = null\nexit',
  );
  const assign = at(compiled, "assign");
  const replaced = edited(compiled, assign, (instruction) => {
    assert.ok(instruction.kind === "assign" && instruction.target.kind === "identifier");
    return { ...instruction, target: { ...instruction.target, name: "vera" } };
  });
  assert.deepEqual(errors(replaced), [
    [
      "TSC002",
      `$.instructions[${assign}].target`,
      "An assignment cannot replace a speaker's name.",
    ],
  ]);
});

test("the right operand of an in is a range, grouping allowed", () => {
  const compiled = plan(
    'let n = 3\nswitch n {\n  case 1..3 {\n    say "in", instant\n  }\n}\nexit',
  );
  const test0 = compiled.instructions.findIndex(
    (instruction) =>
      instruction.kind === "jumpIfFalse" &&
      instruction.condition.kind === "binary" &&
      instruction.condition.operator === "in",
  );
  assert.ok(test0 >= 0);
  const right = (change: (range: ExpressionPlan) => ExpressionPlan): InstructionPlan =>
    edited(compiled, test0, (instruction) => {
      assert.ok(instruction.kind === "jumpIfFalse" && instruction.condition.kind === "binary");
      const { condition } = instruction;
      return { ...instruction, condition: { ...condition, right: change(condition.right) } };
    });
  assert.deepEqual(errors(right((range) => ({ kind: "literal", value: 2, span: range.span }))), [
    ["TSC002", `$.instructions[${test0}].condition.right`, "The right operand of 'in' is a range."],
  ]);
  const grouped = (expression: ExpressionPlan): ExpressionPlan => ({
    kind: "group",
    expression,
    span: expression.span,
  });
  assert.deepEqual(errors(right((range) => grouped(grouped(range)))), []);
});

test("a prepared reference has one producer among every instruction that stores a temporary", () => {
  const compiled = plan("let l = [1]\nl[0] += 1\nexit");
  const reference = at(compiled, "prepareReference");
  const prepared = compiled.instructions[reference]!;
  assert.ok(prepared.kind === "prepareReference");
  const store = at(compiled, "storeTemporary");
  const second = edited(compiled, store, (instruction) => ({
    ...instruction,
    temporaryId: prepared.destinationTemporary,
  }));
  assert.deepEqual(errors(second), [
    [
      "TSC002",
      `$.instructions[${reference}].destinationTemporary`,
      "Prepared-reference temporary is produced more than once.",
    ],
  ]);
});

test("a prepared interaction's temporaries have one producer each, of the kind its compilation writes", () => {
  const SPEAKER = "A prepared interaction's speaker has one producer, a prepareInteractionSpeaker.";
  const REQUEST = "A prepared request has one producer, an object store of the request's keys.";
  const OPTIONS =
    "A prepared options list has one producer, a list store of one element per value.";
  const interaction = (compiled: InstructionPlan): number => at(compiled, "interaction");
  const request = (
    compiled: InstructionPlan,
    change: (properties: readonly { readonly name: string }[], span: unknown) => unknown[],
  ): InstructionPlan => {
    const asked = compiled.instructions[interaction(compiled)]!;
    assert.ok(
      asked.kind === "interaction" &&
        "preparedUi" in asked &&
        "requestTemporary" in asked.preparedUi,
    );
    const { requestTemporary } = asked.preparedUi;
    const store = compiled.instructions.findIndex(
      (each) => each.kind === "storeTemporary" && each.temporaryId === requestTemporary,
    );
    return edited(compiled, store, (instruction) => {
      assert.ok(instruction.kind === "storeTemporary");
      const value = objectOf(instruction.value);
      return {
        ...instruction,
        value: { ...value, properties: change(value.properties, value.span) },
      };
    });
  };
  const requestPath = (compiled: InstructionPlan): string =>
    `$.instructions[${interaction(compiled)}].preparedUi.requestTemporary`;

  const image = plan("let a = askImage()\nexit");
  assert.deepEqual(
    errors(
      request(image, (_, span) => [
        { name: "allow", value: { kind: "literal", value: true, span }, span },
      ]),
    ),
    [["TSC002", requestPath(image), REQUEST]],
  );
  const speakerAt = at(image, "prepareInteractionSpeaker");
  const stored = edited(image, speakerAt, (instruction) => {
    assert.ok(instruction.kind === "prepareInteractionSpeaker");
    return {
      kind: "storeTemporary",
      temporaryId: instruction.destinationTemporary,
      value: { kind: "literal", value: null, span: instruction.span },
      expectBoolean: false,
      span: instruction.span,
    };
  });
  assert.deepEqual(errors(stored), [
    ["TSC002", `$.instructions[${interaction(image)}].speakerTemporary`, SPEAKER],
  ]);
  // A speaker temporary that nothing stores, which the interpreter met as TSR046.
  const unstored = edited(image, speakerAt, (instruction) => ({
    kind: "evaluate",
    expression: { kind: "literal", value: null, span: instruction.span },
    span: instruction.span,
  }));
  assert.deepEqual(errors(unstored), [
    ["TSC002", `$.instructions[${interaction(image)}].speakerTemporary`, SPEAKER],
  ]);
  // The request's object, set by another kind of instruction than a store, which has no say to consume it either.
  const byText = edited(image, at(image, "storeTemporary"), (instruction) => {
    assert.ok(instruction.kind === "storeTemporary");
    return {
      kind: "prepareSayText",
      value: instruction.value,
      destinationTemporary: instruction.temporaryId,
      span: instruction.span,
    };
  });
  assert.deepEqual(errors(byText), [
    [
      "TSC002",
      `$.instructions[${at(image, "storeTemporary")}]`,
      "Prepared say instruction must have one matching consuming say instruction.",
    ],
    ["TSC002", requestPath(image), REQUEST],
  ]);

  const form = plan("let f = askForm fields: { on: false }\nexit");
  assert.deepEqual(errors(request(form, () => [])), [["TSC002", requestPath(form), REQUEST]]);
  assert.deepEqual(
    errors(request(form, (properties) => [...properties, { ...properties[0]!, name: "texts" }])),
    [["TSC002", requestPath(form), REQUEST]],
  );

  const booleans = plan('let b = askBooleans texts: ["a"], prefill: [true]\nexit');
  assert.deepEqual(
    errors(
      request(booleans, (properties) =>
        properties.map((each) => ({
          ...each,
          name: each.name === "defaults" ? "prefill" : each.name,
        })),
      ),
    ),
    [["TSC002", requestPath(booleans), REQUEST]],
  );
  for (const required of ["texts", "defaults"])
    assert.deepEqual(
      errors(
        request(booleans, (properties) => properties.filter((each) => each.name !== required)),
      ),
      [["TSC002", requestPath(booleans), REQUEST]],
      required,
    );

  const choice = plan('let x = "One"\nlet a = askChoice x, "Two"\nexit');
  const asked = choice.instructions[interaction(choice)]!;
  assert.ok(
    asked.kind === "interaction" && "preparedUi" in asked && asked.preparedUi.kind === "choice",
  );
  const { optionsTemporary } = asked.preparedUi;
  const options = choice.instructions.findIndex(
    (each) => each.kind === "storeTemporary" && each.temporaryId === optionsTemporary,
  );
  const shorter = edited(choice, options, (instruction) => {
    assert.ok(instruction.kind === "storeTemporary" && instruction.value.kind === "list");
    return {
      ...instruction,
      value: { ...instruction.value, elements: instruction.value.elements.slice(1) },
    };
  });
  const optionsPath = `$.instructions[${interaction(choice)}].preparedUi.optionsTemporary`;
  assert.deepEqual(errors(shorter), [["TSC002", optionsPath, OPTIONS]]);
  const set = edited(choice, options, (instruction) => {
    assert.ok(instruction.kind === "storeTemporary" && instruction.value.kind === "list");
    return { ...instruction, value: { ...instruction.value, kind: "set" } };
  });
  assert.deepEqual(errors(set), [["TSC002", optionsPath, OPTIONS]]);
  const result = choice.instructions.findLastIndex((each) => each.kind === "storeTemporary");
  const twice = edited(choice, result, (instruction) => ({
    ...instruction,
    temporaryId: optionsTemporary,
  }));
  assert.deepEqual(errors(twice), [["TSC002", optionsPath, OPTIONS]]);
});

test("a request or options producer is the lowering's plain store, field for field", () => {
  // One edit per guard: the Boolean check, and a field the plain store does not have.
  const flags: readonly object[] = [
    { expectBoolean: true },
    { repair: { kind: "object", properties: [] } },
  ];
  const cases = [
    [
      "let a = askImage()\nexit",
      "requestTemporary",
      "A prepared request has one producer, an object store of the request's keys.",
    ],
    [
      'let x = "One"\nlet a = askChoice x, "Two"\nexit',
      "optionsTemporary",
      "A prepared options list has one producer, a list store of one element per value.",
    ],
  ] as const;
  for (const [source, field, message] of cases) {
    const compiled = plan(source);
    assert.deepEqual(errors(compiled), [], source);
    const asked = at(compiled, "interaction");
    const ui = compiled.instructions[asked]!;
    assert.ok(ui.kind === "interaction" && "preparedUi" in ui);
    const prepared = ui.preparedUi;
    const temporaryId =
      prepared.kind === "image"
        ? prepared.requestTemporary
        : prepared.kind === "choice"
          ? prepared.optionsTemporary
          : assert.fail(prepared.kind);
    const store = compiled.instructions.findIndex(
      (each) => each.kind === "storeTemporary" && each.temporaryId === temporaryId,
    );
    for (const flag of flags)
      assert.deepEqual(
        errors(edited(compiled, store, (instruction) => ({ ...instruction, ...flag }))),
        [["TSC002", `$.instructions[${asked}].preparedUi.${field}`, message]],
        `${source}: ${JSON.stringify(flag)}`,
      );
  }
});

const DECLARED = "A variable's name is already declared where it is declared.";

/**
 * Two root timers, both detached from their blocks; the second's block creates the first's, listed before it, and
 * shares its `n` with it, which the first block declares again.
 */
function childFirst(): InstructionPlan {
  const compiled = plan(
    "timer async 1 s {\n  let n = 1\n  timer async 1 s { say n, instant }\n}\ntimer async 1 s {\n  let n = 2\n  timer async 1 s\n}\nexit",
  );
  const rootEnd = compiled.files[0]!.rootEndInstruction;
  const instructions = compiled.instructions.map((instruction, index) => {
    if (instruction.kind !== "startTimer") return instruction;
    if (index < rootEnd) return { ...instruction, handlerFunctionId: null, captures: [] };
    if (instruction.handlerFunctionId === null)
      return { ...instruction, handlerFunctionId: 1, captures: ["n"] };
    return instruction;
  });
  return { ...compiled, instructions };
}

test("a variable is not declared under a name already declared where it stands", () => {
  const renamed = (compiled: InstructionPlan, at: number, name: string): InstructionPlan =>
    edited(compiled, at, (instruction) => ({ ...instruction, name }));
  // In the same scope.
  const lets = plan("let a = 1\nlet b = 2\nexit");
  const twice = renamed(lets, 1, "a");
  assert.deepEqual(errors(twice), [["TSC002", "$.instructions[1].name", DECLARED]]);
  // A parameter named like its file's top-level variable, written after the function.
  const parameter = structuredClone(
    plan("function f(a) { return a }\nlet x = 1\nlet y = f(2)\nexit"),
  );
  // EVIDENCE: test fixture: the parameter renamed, which no compilation gives.
  (parameter.functions[0]!.parameters[0] as { name: string }).name = "x";
  const call = parameter.instructions[1]!;
  assert.ok(call.kind === "callFunction");
  // EVIDENCE: test fixture: the call names the renamed parameter, as its function now does.
  (call.arguments[0] as { parameterName: string }).parameterName = "x";
  assert.deepEqual(errors(parameter), [["TSC002", "$.functions[0].parameters[0].name", DECLARED]]);
  // A block's own `let` named like a variable it shares.
  const block = plan(
    "function f {\n  let n = 1\n  timer async 1 s {\n    let m = 2\n    say n, instant\n  }\n  return 1\n}\nlet r = f()\nwait 2 s\nexit",
  );
  const own = block.instructions.findLastIndex(
    (instruction) => instruction.kind === "declareBinding",
  );
  assert.deepEqual(errors(renamed(block, own, "n")), [
    ["TSC002", `$.instructions[${own}].name`, DECLARED],
  ]);
  // The same, for a block listed before the block that creates it.
  const detached = childFirst();
  const again = detached.functions[0]!.bodyEntryInstruction;
  assert.deepEqual(errors(detached), [["TSC002", `$.instructions[${again}].name`, DECLARED]]);
  // A `for` loop's variables named like a variable around them.
  const pairs = plan('let n = 2\nfor k, v in dict { "a": 1 } {}\nexit');
  const loop = at(pairs, "loopStart");
  for (const field of ["variable", "valueVariable"])
    assert.deepEqual(
      errors(edited(pairs, loop, (instruction) => ({ ...instruction, [field]: "n" }))),
      [["TSC002", `$.instructions[${loop}].${field}`, DECLARED]],
    );
  // A refused inner `let` hides the outer variable in its scope only: a block still shares it after, and a later `let`
  // of its name is refused too.
  const hiding = plan(
    "if true {\n  let x = 1\n  if true { let y = 2 }\n  timer async 1 s { say x, instant }\n  let z = 3\n}\nexit",
  );
  const [inner, later] = ["y", "z"].map((name) =>
    hiding.instructions.findIndex(
      (instruction) => instruction.kind === "declareBinding" && instruction.name === name,
    ),
  );
  assert.deepEqual(errors(renamed(renamed(hiding, inner!, "x"), later!, "x")), [
    ["TSC002", `$.instructions[${inner}].name`, DECLARED],
    ["TSC002", `$.instructions[${later}].name`, DECLARED],
  ]);
  // A global, a speaker, a global function, and a function of the file.
  const project = plan(
    'global g = 1\nspeaker vera { title: "A" }\nglobal function gf {\n  return 1\n}\nfunction lf {\n  return 1\n}\nif true {\n  let a = 1\n}\nexit',
  );
  const local = at(project, "declareBinding");
  for (const name of ["g", "vera", "gf", "lf"])
    assert.deepEqual(errors(renamed(project, local, name)), [
      ["TSC002", `$.instructions[${local}].name`, DECLARED],
    ]);
  // What compiles stays valid: a global function's local named like a function of the file, sibling and closed
  // scopes that reuse a name, and a top-level `let` after a closed scope's of the same name.
  plan(
    "function collision { return 1 }\nglobal function g {\n  let collision = 2\n  return collision\n}\nexit",
  );
  plan("if true {\n  let x = 1\n}\nif true {\n  let x = 2\n}\nlet x = 3\nexit");
});

test("a block shares only a variable below its file's top level, visible where it is created", () => {
  const SHARES =
    "A block shares only a local, parameter, loop or shared variable visible where it is created.";
  const rooted = plan("let n = 1\ntimer async 1 s {\n  say n, instant\n}\nwait 2 s\nexit");
  const rootTimer = at(rooted, "startTimer");
  // An absent name, and a root variable, which a block reads from the file's top level without sharing it.
  for (const name of ["absent", "n"])
    assert.deepEqual(
      errors(edited(rooted, rootTimer, (instruction) => ({ ...instruction, captures: [name] }))),
      [["TSC002", `$.instructions[${rootTimer}].captures[0]`, SHARES]],
    );
  // A media instruction's blocks share one list, refused once whatever the number of cues.
  const media = plan('playAudio async "a.mp3" {\n  at 0 s {}\n  at 1 s {}\n}\nexit');
  const playing = at(media, "playMedia");
  assert.deepEqual(
    errors(edited(media, playing, (instruction) => ({ ...instruction, captures: ["absent"] }))),
    [["TSC002", `$.instructions[${playing}].captures[0]`, SHARES]],
  );
  // A block listed before the one that creates it still shares what its creator shares.
  const detached = childFirst();
  const own = detached.functions[0]!.bodyEntryInstruction;
  assert.deepEqual(
    errors(edited(detached, own, (instruction) => ({ ...instruction, name: "m" }))),
    [],
  );
});

test("the blocks form a forest by creation", () => {
  const FOREST =
    "A block is created neither from inside itself nor from inside a block it creates, directly or through other blocks.";
  const creators = (compiled: InstructionPlan): number[] =>
    compiled.instructions.flatMap((instruction, index) =>
      instruction.kind === "startTimer" || instruction.kind === "playMedia" ? [index] : [],
    );
  /** `compiled` with its timers and single-cue plays, in plan order, made to create `blocks` instead. */
  const recreated = (compiled: InstructionPlan, blocks: readonly number[]): InstructionPlan => {
    assert.equal(creators(compiled).length, blocks.length);
    return creators(compiled).reduce(
      (built, index, nth) =>
        edited(built, index, (instruction) =>
          instruction.kind === "startTimer"
            ? { ...instruction, handlerFunctionId: blocks[nth] }
            : instruction.kind === "playMedia"
              ? { ...instruction, cues: [{ ...instruction.cues[0]!, functionId: blocks[nth] }] }
              : assert.fail(instruction.kind),
        ),
      compiled,
    );
  };
  // A block that creates itself: the outer creator creates the inner block, and the inner creator its own block.
  const timers = plan("timer async 1 s {\n  timer async 1 s {}\n}\nexit");
  const media = plan(
    'playAudio async "a.mp3" {\n  at 0 s {\n    playAudio async "b.mp3" {\n      at 0 s {}\n    }\n  }\n}\nexit',
  );
  for (const compiled of [timers, media])
    assert.deepEqual(errors(recreated(compiled, [2, 1])), [
      ["TSC002", `$.instructions[${creators(compiled)[1]}]`, FOREST],
    ]);
  // A cycle through a second block: the first block creates the second, which creates the first.
  const three = plan(
    "timer async 1 s {\n  timer async 1 s {\n    timer async 1 s {}\n  }\n}\nexit",
  );
  assert.deepEqual(errors(recreated(three, [3, 2, 1])), [
    ["TSC002", `$.instructions[${creators(three)[1]}]`, FOREST],
    ["TSC002", `$.instructions[${creators(three)[2]}]`, FOREST],
  ]);
  // At most one creator: a block that no instruction creates stays valid.
  const detached = edited(timers, creators(timers)[0]!, (instruction) => ({
    ...instruction,
    handlerFunctionId: null,
    captures: [],
  }));
  assert.deepEqual(errors(detached), []);
});

test("a loop control names its innermost loop, and a while condition declares and loops nothing", () => {
  // The inner loop's `break` made the outer loop's, at the outer loop's own break target.
  const nested = plan("repeat 2 {\n  repeat 2 {\n    break\n  }\n}\nexit");
  const outer = nested.instructions[0]!;
  const outerEnd = nested.instructions.findLastIndex((each) => each.kind === "loopControl") + 1;
  assert.ok(outer.kind === "loopStart" && nested.instructions[2]!.kind === "loopControl");
  const outward = edited(nested, 2, (instruction) => ({
    ...instruction,
    loopId: outer.loopId,
    target: outerEnd,
  }));
  assert.deepEqual(errors(outward), [
    ["TSC002", "$.instructions[2].loopId", "A loop control names the innermost loop it is in."],
  ]);
  // The inner while's head made to start earlier, at what stands before it, which each round then runs again.
  const HEAD = "A while condition declares no variable and starts or controls no loop.";
  const headFrom = (compiled: InstructionPlan, to: number): InstructionPlan => {
    const inner = compiled.instructions.findLastIndex((each) => each.kind === "loopStart");
    const start = compiled.instructions[inner]!;
    assert.ok(start.kind === "loopStart" && start.loopKind === "while");
    const moved = edited(compiled, inner, (instruction) => ({
      ...instruction,
      continueTarget: to,
    }));
    const closing = compiled.instructions.findIndex(
      (each, index) =>
        index > inner &&
        each.kind === "loopControl" &&
        each.action === "continue" &&
        each.loopId === start.loopId,
    );
    return edited(moved, closing, (instruction) => ({ ...instruction, target: to }));
  };
  // A `let`, an outer loop's `continue` under an `if`, and a loop.
  const before = (body: string): InstructionPlan =>
    plan(`let i = 0\nwhile i < 3 {\n${body}\n  while i < 3 {\n    i += 1\n  }\n}\nexit`);
  const withLet = before("  i += 1\n  let prior = 10");
  const letAt = withLet.instructions.findLastIndex((each) => each.kind === "declareBinding");
  assert.deepEqual(errors(headFrom(withLet, letAt)), [
    ["TSC002", `$.instructions[${letAt}]`, HEAD],
  ]);
  const withControl = before("  if i > 5 {\n    continue\n  }");
  const control = at(withControl, "loopControl");
  assert.deepEqual(errors(headFrom(withControl, at(withControl, "jumpIfFalse"))), [
    ["TSC002", `$.instructions[${control}]`, HEAD],
  ]);
  const withLoop = before("  repeat 1 {\n    i += 1\n  }");
  const loop = withLoop.instructions.findIndex(
    (each) => each.kind === "loopStart" && each.loopKind === "repeat",
  );
  assert.deepEqual(errors(headFrom(withLoop, loop)), [["TSC002", `$.instructions[${loop}]`, HEAD]]);
});

const subject = (after = ""): InstructionPlan =>
  // `n` is 2 at the switch, so its `case 1` never runs.
  plan(`let n = 2\nswitch n {\n  case 1 {\n    say "one", instant\n  }\n}\n${after}exit`, {}, [
    "TSV065",
  ]);

/** The switch's subject evaluated where it is stored: its test reads a temporary that nothing stores. */
function unstoredSubject(compiled: InstructionPlan): InstructionPlan {
  return edited(compiled, at(compiled, "storeTemporary"), (instruction) => {
    assert.ok(instruction.kind === "storeTemporary");
    return { kind: "evaluate", expression: instruction.value, span: instruction.span };
  });
}

test("no temporary is read where some path leaves it unset", () => {
  const switched = subject();
  const unstored = unstoredSubject(switched);
  assert.deepEqual(errors(unstored), [
    ["TSC002", "$.instructions[2]", "A temporary is read where some path leaves it unset."],
  ]);
  // With a loop control of an outer loop as well, only that is reported: the later checks read the compiler's paths.
  const loops = unstoredSubject(subject("repeat 2 {\n  repeat 2 {\n    break\n  }\n}\n"));
  const outer = loops.instructions[at(loops, "loopStart")]!;
  assert.ok(outer.kind === "loopStart");
  const outward = edited(loops, at(loops, "loopControl"), (instruction) => ({
    ...instruction,
    loopId: outer.loopId,
    target: outer.target,
  }));
  assert.deepEqual(errors(outward), [
    [
      "TSC002",
      `$.instructions[${at(loops, "loopControl")}].loopId`,
      "A loop control names the innermost loop it is in.",
    ],
  ]);
});

test("a constant is named by a store into a value or a changing method alone, with its declaration", () => {
  const compiled = plan("let xs = [1]\nxs[0] = 2\nxs = []\nxs.clear()\nexit");
  const write = { path: "xs[0]", name: "xs", line: 1, file: null };
  const marked = (index: number, constantWrite: Readonly<Record<string, unknown>>) =>
    errors(
      edited(compiled, index, (instruction) =>
        instruction.kind === "evaluate"
          ? { ...instruction, expression: { ...instruction.expression, constantWrite } }
          : { ...instruction, constantWrite },
      ),
    );
  const stores = compiled.instructions.flatMap(({ kind }, index) =>
    kind === "assign" ? [index] : [],
  );
  assert.deepEqual(marked(stores[0]!, write), []);
  assert.deepEqual(marked(at(compiled, "evaluate"), { ...write, file: "setup.tease" }), []);
  const path = `$.instructions[${stores[0]!}].constantWrite`;
  assert.deepEqual(marked(stores[0]!, { ...write, line: 0 }), [
    ["TSC002", `${path}.line`, "Expected a positive safe integer."],
  ]);
  const alone = "Only a change in place names the constant it may reach.";
  assert.deepEqual(marked(stores[0]!, { ...write, kind: "let" }), [["TSC002", path, alone]]);
  assert.deepEqual(marked(stores[1]!, write), [
    ["TSC002", `$.instructions[${stores[1]!}].constantWrite`, alone],
  ]);
});

type Fields = Record<string, unknown>;

/** The `nth` choice by the kind of a call that `plan` holds in a field `field`, with what holds it. */
function choice(plan: InstructionPlan, field: string, nth = 0): { holder: Fields; group: Fields } {
  const found: { holder: Fields; group: Fields }[] = [];
  JSON.stringify(plan.instructions, function (this: Fields, key: string, value: unknown) {
    if (key === field && typeof value === "object" && value !== null && "byCall" in value) {
      // EVIDENCE: test fixture: each choice of the plan below has a group.
      const [group] = value.byCall as [Fields];
      found.push({ holder: this, group });
    }
    return value;
  });
  assert.ok(found[nth] !== undefined, `${field} ${nth}`);
  return found[nth];
}

test("a plan whose kinds of call its functions do not have, or whose choice names one twice, is refused", () => {
  const integer = { kind: "integer" } as const;
  const string = { kind: "string" } as const;
  const compiled = planByCall(
    `function g(x) {
  say x, instant
}
function f(v, w) {
  timer async hidden 1 s { g(v) }
  let a = fromJson(w, files: false, default: v)
  let b = fromJson(w, default: v)
  let c = load("k", default: b)
  w = "3"
}
timer async hidden 1 s { say "top", instant }
f(1, "2")
exit`,
    {
      counts: { g: 2, f: 3 },
      kinds: { "g(v)": [0, 1, 1], 'f(1, "2")': 2 },
      checks: { "say «x», instant": [integer, null] },
      readers: {
        "fromJson(w, files: false, default: v)": [integer, string],
        "fromJson(w, default: v)": [integer, string],
      },
    },
  );
  assert.deepEqual(errors(compiled), []);
  const [count, call, block, groups, kinds, once, field, beyond] = [
    "Expected a positive integer.",
    "A call names one of its function's call kinds, or one for each of those it is made from.",
    "A block has the call kinds of the function it is in.",
    "A choice by the call has one group or more.",
    "A group names one kind of call or more.",
    "A kind of call is a number from 0, in one group.",
    "Field is not defined by the current instruction-plan version.",
    "A check chosen by the call names a kind its function does not have.",
  ];
  type Part = (plan: InstructionPlan) => object;
  const fn =
    (name: string): Part =>
    (plan) =>
      plan.functions.find((each) => each.name === name)!;
  const blocks =
    (nth: number): Part =>
    (plan) =>
      plan.functions.filter(({ handler }) => handler !== null)[nth]!;
  const callOf =
    (name: string): Part =>
    (plan) =>
      plan.instructions.find(
        (each) =>
          each.kind === "callFunction" && plan.functions[each.functionId - 1]!.name === name,
      )!;
  const holder =
    (field: string, nth = 0): Part =>
    (plan) =>
      choice(plan, field, nth).holder;
  const first =
    (field: string, nth = 0): Part =>
    (plan) =>
      choice(plan, field, nth).group;
  const target: Part = (plan) => {
    const store = plan.instructions.find((each) => each.kind === "assign");
    assert.ok(store !== undefined);
    return store.target;
  };
  const rows: readonly (readonly [Part, object, string])[] = [
    [fn("g"), { callKinds: 0 }, count],
    [fn("g"), { callKinds: undefined }, call],
    [blocks(0), { callKinds: 3 }, block],
    [blocks(1), { callKinds: undefined }, block],
    [callOf("f"), { callKind: undefined }, call],
    [callOf("f"), { callKind: 3 }, call],
    [callOf("g"), { callKind: [0, 1] }, call],
    [callOf("g"), { callKind: [0, 1, 2] }, call],
    [first("cellCheck"), { kinds: [2] }, beyond],
    [target, { cellCheck: { byCall: [{ kinds: [3], check: null }] } }, beyond],
    [first("expected"), { kinds: [0, 3] }, beyond],
    [first("expected", 1), { kinds: [0, 3] }, beyond],
    [first("repair"), { kinds: [0, 3] }, beyond],
    [holder("cellCheck"), { cellCheck: { byCall: [] } }, groups],
    [first("cellCheck"), { kinds: [] }, kinds],
    [first("cellCheck"), { kinds: [0, 1] }, once],
    [first("cellCheck"), { kinds: [-1] }, once],
    [first("cellCheck"), { check: undefined }, "A type check must be an object."],
    [first("cellCheck"), { type: integer }, field],
    [first("expected"), { type: null }, "A type must be an object."],
    [holder("repair"), { defaultOf: "toInteger" }, "Unknown type kind."],
  ];
  const handedIn = (plan: InstructionPlan) => {
    // EVIDENCE: test fixture: a plan as a host hands it in, with no object at two places, which validation may refuse.
    return JSON.parse(JSON.stringify(plan)) as InstructionPlan;
  };
  const wrong = rows.flatMap(([part, change, message], row) => {
    const copy = handedIn(compiled);
    Object.assign(part(copy), change);
    const said = errors(handedIn(copy)).map(([, , text]) => text);
    return said.includes(message) ? [] : [[row, message, said]];
  });
  assert.deepEqual(wrong, []);
});

test("an add's check against its list's items stands on a list add or addAll of one argument alone (#3706)", () => {
  const compiled = plan(
    'function put(v) {\nlet xs = []\nxs.add(v)\n}\nlet a = load("k", default: 1)\nput(a)\nput("x")\nexit',
  );
  assert.deepEqual(errors(compiled), []);
  const index = compiled.instructions.findIndex(
    (instruction) =>
      instruction.kind === "evaluate" &&
      instruction.expression.kind === "call" &&
      instruction.expression.typeCheck !== undefined &&
      "first" in instruction.expression.typeCheck,
  );
  assert.ok(index >= 0, "the add carries a check against its list's items");
  const checkAt = `$.instructions[${index}].expression.typeCheck`;
  const withCall = (change: (call: CallExpressionPlan) => object): InstructionPlan =>
    edited(compiled, index, (instruction) => {
      assert.ok(instruction.kind === "evaluate" && instruction.expression.kind === "call");
      return { ...instruction, expression: change(instruction.expression) };
    });
  assert.deepEqual(
    errors(withCall((call) => ({ ...call, typeCheck: { ...call.typeCheck, first: false } }))),
    [["TSC002", `${checkAt}.first`, "An add check's first must be true."]],
  );
  const elsewhere =
    "Only a list 'add' or 'addAll' call with one argument checks its items against the list's.";
  for (const changed of [
    withCall((call) => ({ ...call, callee: { ...call.callee, name: "remove" } })),
    withCall((call) => ({ ...call, arguments: [...call.arguments, call.arguments[0]] })),
  ])
    assert.ok(
      errors(changed).some(([, path, message]) => path === checkAt && message === elsewhere),
    );
  const extra = withCall((call) => ({ ...call, typeCheck: { ...call.typeCheck, kind: "list" } }));
  assert.ok(errors(extra).some(([, path]) => path === `${checkAt}.kind`));
  // (a receiver the plan gives as a set or a dict, for add and addAll alike; one given by name is the runtime's guard's)
  const set = { kind: "set", elements: [] };
  for (const [name, receiver, kind] of [
    ["add", (span: unknown) => ({ ...set, span }), "set"],
    ["add", (span: unknown) => ({ kind: "dict", entries: [], span }), "dict"],
    ["addAll", (span: unknown) => ({ ...set, span }), "set"],
    ["addAll", (span: unknown) => ({ kind: "dict", entries: [], span }), "dict"],
    ["add", (span: unknown) => ({ kind: "group", expression: { ...set, span }, span }), "set"],
  ] as const) {
    const changed = withCall((call) => {
      assert.ok(call.callee.kind === "property");
      return {
        ...call,
        callee: { ...call.callee, name, object: receiver(call.callee.object.span) },
      };
    });
    assert.deepEqual(errors(changed), [
      [
        "TSC002",
        `$.instructions[${index}].expression.callee.object`,
        `An add check's receiver must be a list, not a ${kind} value.`,
      ],
    ]);
  }
});
