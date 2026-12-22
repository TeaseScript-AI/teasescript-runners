import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, type ProjectSourceFile } from "../../src/compiler.js";
import type { Instruction, InstructionPlan, PlanSourceLocation } from "../../src/plan/model.js";
import { planStructure, regionStructure, type Construct } from "../../src/plan/structure.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** Every construct of a tree, outermost first, with the instruction ranges each sequence covers. */
function constructs(tree: readonly Construct[]): Construct[] {
  const all: Construct[] = [];
  const pending: (readonly Construct[])[] = [tree];
  while (pending.length > 0) {
    for (const construct of pending.pop()!) {
      all.push(construct);
      if (construct.kind === "if") {
        pending.push(construct.whenTrue);
        if (construct.whenFalse !== null) pending.push(construct.whenFalse);
      } else if (construct.kind === "loop") pending.push(construct.head, construct.body);
      else if (construct.kind !== "run") pending.push(construct.body);
    }
  }
  return all;
}

/** A sequence covers its range in order, without a gap, and no run stands next to another. */
function covered(sequence: readonly Construct[], from: number, to: number): void {
  let at = from;
  sequence.forEach((construct, index) => {
    assert.equal(construct.from, at);
    if (construct.kind === "run") assert.notEqual(sequence[index - 1]?.kind, "run");
    at = construct.to;
  });
  assert.equal(at, to);
}

function regions(plan: InstructionPlan): { start: number; end: number }[] {
  return [
    ...plan.files.map((file) => ({ start: file.startInstruction, end: file.rootEndInstruction })),
    ...plan.functions.map((definition) => ({
      start: definition.entryInstruction,
      end: definition.endInstruction,
    })),
  ];
}

const SOURCE = [
  "let a = true",
  "let n = 0",
  "function pick(x: integer, y: integer = 2): integer {",
  "  if x > y { return x } else if x == y { return 0 } else { return y }",
  "}",
  "function count { n += 1\n return n }",
  "switch n {",
  "  case 0 { n = 1 }",
  "  case 1, 2 { n = 2 }",
  "  default { n = 3 }",
  "}",
  "while count() < 3 and a { if n == 2 { continue }\n n += 0 }",
  "repeat 2 { for i in 0..3 { if i == 1 { break } } }",
  "let b = (a or count() > 0) and n > 0",
  "let c = pick(1)",
  'say "${b} ${c}", instant',
  "exit",
].join("\n");

test("a lowered plan reads back as its source's constructs, each sequence covering its range in order", () => {
  // The switch runs once, while `n` is 0, so its `case 1, 2` and its `default` never run.
  const plan = compileValidPlan(SOURCE, {}, ["TSV065", "TSV065"]);
  const all: Construct[] = [];
  for (const region of regions(plan)) {
    const tree = planStructure(plan.instructions, region);
    covered(tree, region.start, region.end);
    for (const construct of constructs(tree)) {
      all.push(construct);
      if (construct.kind === "if") {
        covered(construct.whenTrue, construct.at + 1, construct.elseJump ?? construct.to);
        if (construct.whenFalse !== null)
          covered(construct.whenFalse, construct.elseJump! + 1, construct.to);
      } else if (construct.kind === "loop") {
        covered(construct.head, construct.from, construct.at);
        covered(construct.body, construct.at + 1, construct.to);
      } else if (construct.kind === "default")
        covered(construct.body, construct.at + 1, construct.to);
      else if (construct.kind === "scope")
        covered(construct.body, construct.from + 1, construct.to - 1);
    }
  }
  const count = (predicate: (construct: Construct) => boolean): number =>
    all.filter(predicate).length;
  // pick's if, else if, else: two ifs with a false way; the switch's two cases with a false way; `or`'s right side.
  assert.equal(
    count((c) => c.kind === "if" && c.whenFalse !== null),
    5,
  );
  // The while, the repeat and the for.
  assert.equal(
    count((c) => c.kind === "loop"),
    3,
  );
  // Only the while runs instructions in its condition, again each round.
  assert.equal(
    count((c) => c.kind === "loop" && c.head.length > 0),
    1,
  );
  // One for each of pick's parameters; only y's default runs instructions.
  assert.equal(
    count((c) => c.kind === "default"),
    2,
  );
  assert.equal(
    count((c) => c.kind === "default" && c.body.length > 0),
    1,
  );
  assert.ok(count((c) => c.kind === "scope") > 0);
});

test("plan validation accepts a lowered plan and refuses one whose jumps do not nest, naming the instruction", () => {
  // The same nested ifs in a file's root region and in a function's.
  for (const source of [
    "let a = true\nif a { if a { a = false } }\nexit",
    'function f(a) { if a { if a { say "f", instant } }\n say "g", instant\n say "h", instant }\nf(true)\nexit',
  ]) {
    const plan = compileValidPlan(source);
    assert.deepEqual(validateInstructionPlan(plan).errors, []);
    const [outer, inner] = plan.instructions.flatMap((instruction, index) =>
      instruction.kind === "jumpIfFalse" ? [{ index, target: instruction.target }] : [],
    );
    assert.ok(outer !== undefined && inner !== undefined && inner.target < outer.target);
    // The inner if's false way now goes past the outer if's end, still inside the region.
    const instructions = plan.instructions.map((instruction, index): Instruction =>
      index === inner.index && instruction.kind === "jumpIfFalse"
        ? { ...instruction, target: outer.target + 1 }
        : instruction,
    );
    assert.deepEqual(
      validateInstructionPlan({ ...plan, instructions }).errors.map(({ code, message, path }) => ({
        code,
        message,
        path,
      })),
      [
        {
          code: "TSC002",
          message:
            "Jumps must nest: this jumpIfFalse's target lies outside the construct around it.",
          path: `$.instructions[${inner.index}]`,
        },
      ],
    );
  }
});

test("a plan that fails an earlier check gets no nesting error on top", () => {
  const plan = compileValidPlan("let a = true\nif a { a = false }\nexit");
  const at = plan.instructions.findIndex((instruction) => instruction.kind === "jumpIfFalse");
  const instructions = plan.instructions.map((instruction, index): Instruction =>
    index === at && instruction.kind === "jumpIfFalse"
      ? { ...instruction, target: plan.instructions.length + 5 }
      : instruction,
  );
  const validation = validateInstructionPlan({ ...plan, instructions });
  assert.equal(validation.valid, false);
  assert.deepEqual(
    validation.errors
      .filter((error) => error.path === `$.instructions[${at}].target`)
      .map((error) => error.code),
    ["TSC002"],
  );
  assert.deepEqual(
    validation.errors.filter((error) => error.message.startsWith("Jumps must nest")),
    [],
  );
});

// Fixtures over a small list of instructions, one for each way jumps can fail to nest. Every target lies inside the
// region, as the other plan checks require.
const SPAN: PlanSourceLocation = { so: 0, sl: 0, sc: 0, eo: 0, el: 0, ec: 0 };
const TRUE = { kind: "literal", value: true, span: SPAN } as const;
const step: Instruction = { kind: "evaluate", expression: TRUE, span: SPAN };
const ifFalse = (target: number): Instruction => ({
  kind: "jumpIfFalse",
  condition: TRUE,
  target,
  span: SPAN,
});
const jump = (target: number): Instruction => ({ kind: "jump", target, span: SPAN });
const loop = (continueTarget: number, target: number): Instruction => ({
  kind: "loopStart",
  loopKind: "while",
  loopId: 1,
  expression: TRUE,
  continueTarget,
  target,
  span: SPAN,
});
const skipDefault = (target: number): Instruction => ({
  kind: "prepareParameterDefault",
  functionId: 1,
  parameterIndex: 0,
  target,
  span: SPAN,
});
const enter: Instruction = { kind: "enterScope", span: SPAN };
const leave: Instruction = { kind: "leaveScope", span: SPAN };

test("each way jumps can fail to nest is refused at the instruction that breaks it", () => {
  const cases: readonly (readonly [string, readonly Instruction[], number, string])[] = [
    [
      "an if's false way leaves the if around it",
      [ifFalse(3), ifFalse(4), step, step, step],
      1,
      "this jumpIfFalse's target lies outside the construct around it",
    ],
    [
      "an if's false way goes back",
      [step, ifFalse(0), step],
      1,
      "this jumpIfFalse's target lies outside the construct around it",
    ],
    [
      "a jump that ends no true way",
      [step, jump(3), step, step],
      1,
      "this jump does not end an if's true way",
    ],
    [
      "a jump inside a true way, not at its end",
      [ifFalse(4), jump(4), step, step, step],
      1,
      "this jump does not end an if's true way",
    ],
    [
      "a jump past a false way that leaves the if around it",
      [ifFalse(5), ifFalse(3), jump(6), step, step, step, step],
      2,
      "this jump past an if's false way lands outside the construct around it",
    ],
    [
      "a loop that ends outside the if around it",
      [ifFalse(3), loop(1, 4), step, step, step],
      1,
      "this loopStart's target lies outside the construct around it",
    ],
    [
      "a loop whose rounds start before the if around it",
      [step, ifFalse(4), loop(0, 4), step, step],
      2,
      "this loop's rounds start outside its sequence or inside another construct",
    ],
    [
      "a loop whose rounds start inside another construct",
      [ifFalse(2), step, step, loop(1, 5), step, step],
      3,
      "this loop's rounds start outside its sequence or inside another construct",
    ],
    [
      "a loop whose rounds start after it",
      [step, loop(3, 4), step, step, step],
      1,
      "this loop's rounds start outside its sequence or inside another construct",
    ],
    [
      "a parameter default that ends outside the if around it",
      [ifFalse(3), skipDefault(4), step, step, step],
      1,
      "this parameter default's target lies outside the construct around it",
    ],
    [
      "a block that ends after the if around it",
      [ifFalse(3), enter, step, leave, step],
      1,
      "this enterScope's block ends outside the construct around it",
    ],
    [
      "a block that is not left",
      [enter, step, step],
      0,
      "this enterScope's block ends outside the construct around it",
    ],
    [
      "a block left inside an if it was not entered in",
      [enter, ifFalse(3), leave, step],
      2,
      "this leaveScope closes no enterScope inside the construct around it",
    ],
  ];
  for (const [name, instructions, instruction, message] of cases)
    assert.deepEqual(
      regionStructure(instructions, { start: 0, end: instructions.length }),
      { instruction, message },
      name,
    );
  // The same shapes, nested correctly, are accepted.
  const nested: readonly (readonly Instruction[])[] = [
    [ifFalse(3), ifFalse(3), step, step],
    [ifFalse(3), step, jump(5), step, step, step],
    [step, step, loop(1, 5), step, step, step],
    [enter, ifFalse(3), step, leave, step],
    [skipDefault(2), step, step],
  ];
  for (const instructions of nested)
    assert.ok(
      "constructs" in regionStructure(instructions, { start: 0, end: instructions.length }),
    );
});

test("a region nested deeper than the call stack reaches is read", () => {
  // 100,000 nested blocks: no recursion on depth.
  const depth = 100_000;
  const instructions: Instruction[] = [];
  for (let level = 0; level < depth; level += 1) instructions.push(enter);
  instructions.push(step);
  for (let level = 0; level < depth; level += 1) instructions.push(leave);
  const tree = planStructure(instructions, { start: 0, end: instructions.length });
  assert.equal(constructs(tree).filter((construct) => construct.kind === "scope").length, depth);
});

function compiledPlan(
  files: readonly ProjectSourceFile[],
  options: { readonly globals?: readonly string[] } = {},
  warnings: readonly string[] = [],
): InstructionPlan {
  const result = compileProject(files, options);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => `${diagnostic.severity} ${diagnostic.code}`),
    warnings.map((code) => `warning ${code}`),
  );
  return result.plan!;
}

test("plan validation keeps the startup at the start of main.tease and calls of other files to global functions", () => {
  const plan = compiledPlan([
    {
      path: "main.tease",
      source: "global a = 1\nglobal b = 2\nlocal()\nshared()\nexit\nfunction local { }",
    },
    {
      path: "lib.tease",
      source: "function helper { }\nglobal function shared {\n  timer async 1 s { }\n}",
    },
  ]);
  assert.equal(validateInstructionPlan(plan).valid, true);
  const errors = (changed: unknown): string[] =>
    validateInstructionPlan(changed).errors.map((error) => `${error.path} ${error.message}`);
  const withInstruction = (index: number, change: Record<string, unknown>) => ({
    ...plan,
    instructions: plan.instructions.map((instruction, at) =>
      at === index ? { ...instruction, ...change } : instruction,
    ),
  });
  const withFunction = (id: number, change: Record<string, unknown>) => ({
    ...plan,
    functions: plan.functions.map((definition) =>
      definition.id === id ? { ...definition, ...change } : definition,
    ),
  });
  const id = (name: string) => plan.functions.find((definition) => definition.name === name)!.id;

  assert.deepEqual(errors(withInstruction(1, { name: "a" })), [
    "$.instructions[1].name Each global and speaker is set up once.",
  ]);
  assert.deepEqual(errors(withInstruction(0, { file: 2 })), [
    "$.instructions[0].file The source file of a start value is invalid.",
  ]);
  const moved = {
    ...plan,
    instructions: [plan.instructions[1], plan.instructions[2], plan.instructions[0]],
  };
  assert.ok(
    errors({
      ...moved,
      instructions: [...moved.instructions, ...plan.instructions.slice(3)],
    }).includes(
      "$.instructions[2] Globals and speakers are set up only at the start of main.tease.",
    ),
  );
  assert.deepEqual(errors(withFunction(id("helper"), { global: "yes" })), [
    `$.functions[${id("helper") - 1}].global Function global must be a boolean.`,
  ]);

  // main.tease may call a global function of another file, but no other function of it.
  const call = (name: string) =>
    plan.instructions.findIndex(
      (instruction) => instruction.kind === "callFunction" && instruction.functionId === id(name),
    );
  assert.deepEqual(errors(withInstruction(call("shared"), { functionId: id("helper") })), [
    `$.instructions[${call("shared")}] An instruction refers to a function of another file.`,
  ]);
  // A global function calls only global functions, and its timer block is global with it.
  const sharedEntry = plan.functions.find((definition) => definition.id === id("shared"))!;
  const helperCall = { ...plan.instructions[call("local")]!, functionId: id("helper") };
  assert.ok(
    errors({
      ...plan,
      instructions: plan.instructions.map((instruction, index) =>
        index === sharedEntry.bodyEntryInstruction
          ? { ...helperCall, returnInstruction: index + 1 }
          : instruction,
      ),
    }).includes(
      `$.instructions[${sharedEntry.bodyEntryInstruction}] A global function calls a function that is not global.`,
    ),
  );
  const handler = plan.functions.find((definition) => definition.handler === "timer")!;
  assert.equal(handler.global, true);
  const start = plan.instructions.findIndex((instruction) => instruction.kind === "startTimer");
  assert.deepEqual(errors(withFunction(handler.id, { global: false })), [
    `$.instructions[${start}] A handler is global exactly when the code that registers it is.`,
  ]);
});

interface ExternalPlan {
  instructions: ExternalInstruction[];
  readonly [field: string]: unknown;
}

interface ExternalInstruction {
  value?: unknown;
  properties?: { value: unknown }[];
  readonly [field: string]: unknown;
}

function externalPlan(plan: InstructionPlan): ExternalPlan {
  // EVIDENCE: fixture: a JSON round trip of a compiled plan keeps its instructions and their properties as objects.
  return JSON.parse(JSON.stringify(plan)) as ExternalPlan;
}

test("a plan sets up its globals once, with start values of the accepted kinds", () => {
  const plan = compiledPlan([
    {
      path: "main.tease",
      source: 'global items = [1]\nspeaker vera { firstName: "V" }\nglobal level = 2\nexit',
    },
  ]);
  const rejected = (changed: ExternalPlan): string[] =>
    validateInstructionPlan(changed).errors.map((error) => `${error.path} ${error.message}`);
  const span = plan.instructions[0]!.span;
  const call = (callee: unknown, args: unknown[] = []) => ({
    kind: "call",
    callee,
    arguments: args,
    span,
  });
  const bump = call({ kind: "identifier", name: "bump", span });
  const changed = (index: number, change: (instruction: ExternalInstruction) => void) => {
    const copy = externalPlan(plan);
    change(copy.instructions[index]!);
    return copy;
  };
  const startValue =
    "A start value uses only literals, globals set up before it, operators, and load.";

  // No control flow returns into the startup, which would set a global up again.
  const loop = externalPlan(plan);
  loop.instructions[3] = { kind: "jump", target: 0, span };
  assert.deepEqual(rejected(loop), [
    "$.instructions[3].target Control flow cannot lead back into the start of main.tease, which sets up the globals once.",
  ]);
  // A start value calls nothing: no host builtin, and no method that changes an earlier global.
  assert.deepEqual(
    rejected(
      changed(0, (instruction) => {
        instruction.value = bump;
      }),
    ),
    [`$.instructions[0].value ${startValue}`],
  );
  const add = call(
    { kind: "property", object: { kind: "identifier", name: "items", span }, name: "add", span },
    [{ kind: "positional", value: { kind: "literal", value: 2, span }, span }],
  );
  assert.deepEqual(
    rejected(
      changed(2, (instruction) => {
        instruction.value = add;
      }),
    ),
    [`$.instructions[2].value ${startValue}`],
  );
  // The same holds for speaker properties and for the lazy default of a load.
  assert.deepEqual(
    rejected(
      changed(1, (instruction) => {
        instruction.properties![0]!.value = bump;
      }),
    ),
    [`$.instructions[1].properties[0].value ${startValue}`],
  );
  assert.deepEqual(
    rejected(
      changed(2, (instruction) => {
        instruction.value = {
          kind: "storageLoad",
          key: { kind: "literal", value: "level", span },
          default: bump,
          type: null,
          span,
        };
      }),
    ),
    [`$.instructions[2].value ${startValue}`],
  );
  const findImages = {
    kind: "tagQuery",
    catalog: "images",
    from: null,
    select: "list",
    operands: [],
    steps: [],
    span,
  };
  assert.deepEqual(
    rejected(
      changed(0, (instruction) => {
        instruction.value = findImages;
      }),
    ),
    [`$.instructions[0].value ${startValue}`],
  );
  // A start value reads only globals set up before it; a speaker's properties may read the speaker.
  assert.deepEqual(
    rejected(
      changed(0, (instruction) => {
        instruction.value = { kind: "identifier", name: "level", span };
      }),
    ),
    [`$.instructions[0].value ${startValue}`],
  );
  const self = changed(1, (instruction) => {
    instruction.properties![0]!.value = { kind: "identifier", name: "vera", span };
  });
  assert.deepEqual(validateInstructionPlan(self).errors, []);

  // A label and a goto of main.tease stand after the startup.
  const labelled = compiledPlan(
    [{ path: "main.tease", source: "global g = 1\nlabel again\nif false { goto again }\nexit" }],
    {},
    ["TSV065"],
  );
  const goto = labelled.instructions.findIndex((instruction) => instruction.kind === "goto");
  const back = externalPlan(labelled);
  back.instructions[goto] = { ...back.instructions[goto]!, target: 0 };
  assert.ok(
    rejected(back).includes(
      `$.instructions[${goto}].target Control flow cannot lead back into the start of main.tease, which sets up the globals once.`,
    ),
  );
  const early = externalPlan(labelled);
  // EVIDENCE: fixture: the JSON copy of a compiled plan keeps its file table with each file's labels.
  const files = early.files as { labels: { instruction: number }[] }[];
  files[0]!.labels[0]!.instruction = 0;
  assert.ok(
    rejected(early).includes(
      "$.files[0].labels A label cannot stand in the start of main.tease, which sets up the globals once.",
    ),
  );
});
