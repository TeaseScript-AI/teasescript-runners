import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { expressionCode, FRAME_LOCALS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import { writeJson } from "../../src/compiler/javascript/json.js";
import type { ExpressionPlan, Instruction, InstructionPlan } from "../../src/plan/model.js";
import { planNames } from "../../src/plan/names.js";
import { regionSlots } from "../../src/plan/slot-order.js";
import { closing, Compared, says } from "./played.js";
import { recordProgram } from "./recording-runtime.js";
import { childTest } from "../helpers/child-bound.js";
import { skipping } from "../helpers/core-refusals.js";
import { type GeneratedModule, wrongPlay, compiledPlan, inSmallStack } from "./growth-helpers.js";

const test = skipping(baseTest, import.meta.url);

// Generation grows with the plan, not with the native stack: deep and wide expressions generate without recursion, and
// their modules import and run, because the code is flat (`expressions.ts`). The sources are deeper than the families
// compile in one test.

const DEPTH = 30_000;

function nested(
  leaf: ExpressionPlan,
  wrap: (inner: ExpressionPlan) => ExpressionPlan,
  depth = DEPTH,
): ExpressionPlan {
  let current = leaf;
  for (let level = 0; level < depth; level += 1) current = wrap(current);
  return current;
}

/** Brackets nested as deep as a creator writes them: no script of the corpus nests deeper than 20 (#5766). */
const NESTED = 20;

test("long, nested and wide expressions generate, and their modules import and make one call per operation", async () => {
  const cases: readonly (readonly [string, string, number])[] = [
    ["a left-nested sum", `${"1 + ".repeat(DEPTH)}1`, DEPTH],
    [
      "a right-nested sum whose left operands hold slots",
      `${"(-1) + (".repeat(NESTED)}1${")".repeat(NESTED)}`,
      2 * NESTED,
    ],
    ["nested lists", `${"[".repeat(NESTED)}1${"]".repeat(NESTED)}`, NESTED],
    // Each element's operation and its copy (an operation's value is copied as today), then the list.
    [
      "a wide list of operations",
      `[${Array.from({ length: DEPTH }, () => "-1").join(", ")}]`,
      2 * DEPTH + 1,
    ],
  ];
  for (const [name, value, operations] of cases) {
    const program = generateJavaScript(compiledPlan(`say ${value}, instant\nexit`));
    const { calls } = await recordProgram(program);
    // The say, its operations and the exit.
    assert.equal(calls.length, operations + 2, name);
    // The code is flat: no line calls more than one entry.
    for (const line of program.module.split("\n"))
      assert.ok(line.split("rt.").length <= 2, `${name}: ${line.slice(0, 80)}`);
  }
});

test("the labels of a deep property chain are found in work linear in its depth", () => {
  // `{ a: { a: … 1 } }.a.a…`: each property's constant names its object, whose label spans the chain below it.
  const plan = compiledPlan("say 1, instant\nexit");
  let reads = 0;
  const leaf = plan.instructions[0]!.kind === "say" ? plan.instructions[0]!.value : null;
  assert.ok(leaf !== null);
  let chain: ExpressionPlan = nested(leaf, (inner) => ({
    kind: "object",
    properties: [{ name: "a", value: inner, span: leaf.span }],
    span: leaf.span,
  }));
  for (let level = 0; level < DEPTH; level += 1) {
    const object = chain;
    // Counts each read of a property node's object: a label's walk reads it, so the walk's cost shows.
    chain = {
      kind: "property",
      get object(): ExpressionPlan {
        reads += 1;
        return object;
      },
      name: "a",
      span: leaf.span,
    };
  }
  const code = expressionCode(chain, {
    plan,
    instruction: 0,
    reads: new Map(),
    inFunction: false,
    frameSlots: new Map(),
    contextualTemporaries: new Set(),
    variableSlots: new Map(),
    handoffs: new Map(),
    handles: new Map(),
    checksWritten: new Map(),
    depth: 0,
    label: () => "B1",
    constant: () => "K[0]",
    place: () => 0,
  });
  assert.ok(code.statements.some((statement) => statement.includes("rt.property(")));
  assert.ok(reads < 10 * DEPTH, `${reads} reads for ${DEPTH} properties`);
});

/** The plan of `unit` repeated `width` times, then `exit`, from source. */
function wide(unit: string, width: number): InstructionPlan {
  const result = compileProject([{ path: "main.tease", source: `${unit.repeat(width)}exit` }]);
  assert.equal(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error").length,
    0,
  );
  return result.plan!;
}

/**
 * Twice the size gives at most this many times the module: about 2 for linear growth (the measured ratios are 2.0 to
 * 2.06), 4 for quadratic. Where the plan itself grows faster than its source, its margin, `LINEAR / 2`, bounds the
 * module's growth per the plan's.
 */
const LINEAR = 2.25;

/** The ratio of the module sizes of `build(size)` at `size` and twice it, with the larger plan and its module. */
function doubling(
  build: (size: number) => InstructionPlan,
  size: number,
): { readonly ratio: number; readonly plan: InstructionPlan; readonly program: GeneratedModule } {
  const small = generateJavaScript(build(size)).module.length;
  const plan = build(2 * size);
  const program = generateJavaScript(plan);
  return { ratio: program.module.length / small, plan, program };
}

test("a wide region's module grows linearly with its width, its native frame locals bounded by FRAME_LOCALS", () => {
  const modules: string[] = [];
  for (const width of [5_000, 10_000]) {
    const { module } = generateJavaScript(wide("repeat 1 {\n}\n", width));
    const declaration = module.split("\n").find((line) => line.trim().startsWith("let [r0,"))!;
    assert.equal(declaration.split(",").length, FRAME_LOCALS, `${width}`);
    modules.push(module);
  }
  const ratio = modules[1]!.length / modules[0]!.length;
  assert.ok(ratio < LINEAR, `twice the width gives ${ratio.toFixed(3)} times the module`);
});

test("a loop's long body and a wide source literal grow its module linearly, and run to their says", async () => {
  const body = (statements: number) =>
    `for item in [1, 2] {\n${"  say item, instant\n".repeat(statements)}}\n`;
  const literal = (elements: number) =>
    `for item in [${Array.from({ length: elements }, (_, at) => at).join(", ")}] {\n}\nsay "done", instant\n`;
  // Each round says its item once per statement (V30 §23); an empty body says nothing.
  const table = [
    [
      "a body of statements",
      body,
      5_000,
      says(...Array<string>(10_000).fill("1"), ...Array<string>(10_000).fill("2")),
    ],
    ["a source literal of elements", literal, 25_000, says("done")],
  ] as const;
  const compared = new Compared(table.map(([name]) => [name, name] as const));
  for (const [name, unit, size, lines] of table) {
    const { ratio, plan, program } = doubling((each) => wide(unit(each), 1), size);
    assert.ok(ratio < LINEAR, `${name}: twice the size gives ${ratio.toFixed(3)} times the module`);
    const source = `${unit(2 * size)}exit`;
    assert.equal(
      await wrongPlay(plan, source, [...lines, closing()], {}, undefined, undefined, program),
      null,
      name,
    );
    compared.add(name);
  }
  assert.equal(compared.wrong(), null);
});

/** An empty pair loop's `instruction` moved to the loop `loops` further on, `offset` instructions later. */
function moved(instruction: Instruction, loops: number, offset: number): Instruction {
  switch (instruction.kind) {
    case "loopStart":
      return {
        ...instruction,
        loopId: instruction.loopId + loops,
        target: instruction.target + offset,
        continueTarget: instruction.continueTarget + offset,
      };
    case "loopControl":
      return {
        ...instruction,
        loopId: instruction.loopId + loops,
        target: instruction.target + offset,
      };
    case "jump":
      return { ...instruction, target: instruction.target + offset };
    default:
      return instruction;
  }
}

/** The plan of `width` empty pair loops, put together from the instructions one of them compiles to. */
function pairLoops(width: number): InstructionPlan {
  const loop = "for k, v in dict{} {\n}\n";
  const one = wide(loop, 1);
  const unit = wide(loop, 2).instructions.length - one.instructions.length;
  const instructions = Array.from({ length: width }, (_, at) =>
    one.instructions.slice(0, unit).map((instruction) => moved(instruction, at, at * unit)),
  ).flat();
  const file = one.files[0]!;
  return {
    ...one,
    instructions: [...instructions, ...one.instructions.slice(unit)],
    files: [{ ...file, rootEndInstruction: file.rootEndInstruction + (width - 1) * unit }],
  };
}

childTest(
  "sibling loops run to their exit in a small stack, and 33,000 of them hold four slots each",
  async () => {
    // Each pair loop has four frame slots: no walk or list of them, nor the module's play, takes them all on the stack.
    // An empty dict gives no round (V30 §23).
    assert.equal(
      await inSmallStack(`
      const source = "for k, v in dict{} {\\n}\\n".repeat(8_000) + "exit";
      const plan = compiledPlan(source);
      const slots = regionSlots(plan, planNames(plan), { kind: "root", file: 0 }).length;
      answer([slots, await wrongPlay(plan, source, [closing()])]);`),
      JSON.stringify([4 * 8_000, null]),
    );
    // (more loop variables than 16 bits number)
    const many = pairLoops(33_000);
    assert.equal(regionSlots(many, planNames(many), { kind: "root", file: 0 }).length, 4 * 33_000);
  },
);

test("the slot-write check works linearly where sums hold slots across short circuits left early", async () => {
  // `(n otherwise 0) + (…)` nested: each `otherwise` is a block left early while the sums above it hold their slots.
  // Copying the slots written so far at each way out made this quadratic; the work is counted
  // by the entries generation adds to sets, which such a copy adds too.
  const text = (depth: number) =>
    `let n = 1\nlet x = ${"(n otherwise 0) + (".repeat(depth)}1${")".repeat(depth)}\nsay x, instant\nexit`;
  const source = (depth: number): InstructionPlan =>
    compileProject([{ path: "main.tease", source: text(depth) }]).plan!;
  const work = (plan: InstructionPlan): { entries: number; program: GeneratedModule } => {
    const add = Set.prototype.add;
    let entries = 0;
    Set.prototype.add = function (this: Set<unknown>, value: unknown): Set<unknown> {
      entries += 1;
      return add.call(this, value);
    };
    try {
      const program = generateJavaScript(plan);
      return { entries, program };
    } finally {
      Set.prototype.add = add;
    }
  };
  const small = source(2_000);
  const measured = work(small);
  const ratio = work(source(4_000)).entries / measured.entries;
  assert.ok(ratio < LINEAR, `twice the depth gives ${ratio.toFixed(3)} times the work`);
  // Each level adds `n`, which is 1, to the inner sum: 2,000 levels over a `1` (V30 §18).
  assert.equal(
    await wrongPlay(
      small,
      text(2_000),
      [...says("2001"), closing()],
      { variables: { n: 1, x: 2001 } },
      undefined,
      undefined,
      measured.program,
    ),
    null,
  );
});

test("sibling global declarations and assignments to a global grow the module linearly, and run to their says", async () => {
  const declarations = (count: number) =>
    `${Array.from({ length: count }, (_, at) => `global g${at} = ${at}\n`).join("")}say g0, instant\n`;
  const assignments = (count: number) =>
    `global n = 0\n${"n = n + 1\n".repeat(count)}say n, instant\n`;
  // Each with the globals its larger program leaves: g0 to g4999, each its index, or `n` counted to 10,000.
  const table = [
    [
      "global declarations",
      declarations,
      2_500,
      "0",
      (count: number) =>
        Object.fromEntries(Array.from({ length: count }, (_, at) => [`g${at}`, at])),
    ],
    ["assignments to a global", assignments, 5_000, "10000", (count: number) => ({ n: count })],
  ] as const;
  const compared = new Compared(table.map(([name]) => [name, name] as const));
  for (const [name, unit, size, said, globals] of table) {
    const { ratio, plan, program } = doubling((each) => wide(unit(each), 1), size);
    assert.ok(
      ratio < LINEAR,
      `${name}: twice the count gives ${ratio.toFixed(3)} times the module`,
    );
    const source = `${unit(2 * size)}exit`;
    assert.equal(
      await wrongPlay(
        plan,
        source,
        [...says(said), closing()],
        { globals: globals(2 * size) },
        undefined,
        undefined,
        program,
      ),
      null,
      name,
    );
    compared.add(name);
  }
  assert.equal(compared.wrong(), null);
});

test("nested checked fallbacks grow the module no faster than their plan, up to the nesting bound", async () => {
  // The type core gives each `otherwise` here a fallback check whose label is its whole enclosing
  // expression, so the labels, and the plan, grow faster than the source (#2941); the module follows the plan.
  const text = (depth: number) =>
    `let item: integer? = g\nsay ${"item otherwise (".repeat(depth)}h${")".repeat(depth)}, instant\nexit`;
  const nested = (depth: number): InstructionPlan => {
    const plan = compileProject([{ path: "main.tease", source: text(depth) }], {
      globals: ["h", "g"],
    }).plan;
    assert.ok(plan !== null, `${depth}`);
    return plan;
  };
  const built = [16, 32, 64].map((depth) => {
    const plan = nested(depth);
    return { plan, program: generateJavaScript(plan) };
  });
  const sizes = built.map(({ plan, program }) => ({
    plan: writeJson(plan).length,
    module: program.module.length,
  }));
  for (const [small, large] of [
    [sizes[0]!, sizes[1]!],
    [sizes[1]!, sizes[2]!],
  ] as const) {
    const ratio = large.module / small.module / (large.plan / small.plan);
    assert.ok(
      ratio < LINEAR / 2,
      `twice the nesting gives ${ratio.toFixed(3)} times the module per times the plan`,
    );
  }
  // `item` is `null`, so each fallback runs down to `h`, 5, which fits an `integer?` (V30 §18).
  assert.equal(
    await wrongPlay(
      built[2]!.plan,
      text(64),
      [...says("5"), closing()],
      { variables: { item: null } },
      { seed: 7, globals: { h: 5, g: null } },
      undefined,
      built[2]!.program,
    ),
    null,
  );
});

test("a call's arguments, nested calls and nested defaults grow the module no faster than their plan", async () => {
  const compiledPlan = (source: string): InstructionPlan => {
    const result = compileProject([{ path: "main.tease", source: `${source}\nexit` }], {
      globals: ["h"],
      builtins: ["hostThing"],
    });
    assert.ok(result.plan !== null);
    return result.plan;
  };
  // Each with what its largest program says, `null` where it is measured only: a chain reuses its slots, so its run is
  // the short one of `methods.test.ts`. The host function gives its argument count; `toString` of text is the text;
  // `toInteger` of `"x"` takes its default each time, down to the innermost `0` (V30 §13).
  const table = [
    [
      "a host call's arguments",
      (n: number) => `say hostThing(${Array.from({ length: n }, () => "h").join(", ")}), instant`,
      [1_000, 2_000, 4_000],
      "4000",
    ],
    [
      "nested conversions",
      (n: number) => `say ${"toString(".repeat(n)}h${")".repeat(n)}, instant`,
      [250, 500, 1_000],
      "x",
    ],
    [
      "a chain of methods",
      (n: number) => `say h${".trim()".repeat(n)}, instant`,
      [250, 500, 1_000],
      null,
    ],
    [
      "nested defaults",
      (n: number) => `say ${"toInteger(h, default: ".repeat(n)}0${")".repeat(n)}, instant`,
      [16, 32, 64],
      "0",
    ],
  ] as const;
  const compared = new Compared(
    table.flatMap(([name, , , said]) => (said === null ? [] : [[name, name] as const])),
  );
  for (const [name, build, sizes, said] of table) {
    const built = sizes.map((size) => {
      const plan = compiledPlan(build(size));
      return { plan, program: generateJavaScript(plan) };
    });
    const measured = built.map(({ plan, program }) => ({
      plan: writeJson(plan).length,
      module: program.module.length,
    }));
    for (const [small, large] of [
      [measured[0]!, measured[1]!],
      [measured[1]!, measured[2]!],
    ] as const) {
      const ratio = large.module / small.module / (large.plan / small.plan);
      assert.ok(
        ratio < LINEAR / 2,
        `${name}: ${ratio.toFixed(3)} times the module per times the plan`,
      );
    }
    if (said === null) continue;
    assert.equal(
      await wrongPlay(
        built[2]!.plan,
        `${build(sizes[2])}\nexit`,
        [...says(said), closing()],
        {},
        { seed: 7, globals: { h: "x" } },
        () => ({ hostThing: (call) => call.positional.length }),
        built[2]!.program,
      ),
      null,
      name,
    );
    compared.add(name);
  }
  assert.equal(compared.wrong(), null);
});

test("a play of 8 cues, each reading one of 8 locals, resolves at most one inherited field per cue", () => {
  // Each block region resolves a shared field when first asked, from its play's one row; materialized per region, the
  // fields grew with cues times names. Counted as each map entry of a `fr.captures[k]` field the generator makes, which
  // the count's lower bound shows is still the form it takes.
  const count = 8;
  const plan = compiledPlan(
    [
      "function scene {",
      ...Array.from({ length: count }, (_, i) => `    let x${String(i)} = ${String(i)}`),
      '    playAudio async "a.mp3" {',
      ...Array.from({ length: count }, (_, i) => `        at 1 s { say x${String(i)}, instant }`),
      "    }",
      "    wait 5 s",
      "}",
      "scene()",
      "exit",
    ].join("\n"),
  );
  let inherited = 0;
  const set = Map.prototype.set;
  Map.prototype.set = function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
    if (
      typeof value === "object" &&
      value !== null &&
      "inherited" in value &&
      "record" in value &&
      value.inherited === true &&
      typeof value.record === "string" &&
      value.record.startsWith("fr.captures[")
    )
      inherited += 1;
    return set.call(this, key, value);
  };
  try {
    generateJavaScript(plan);
  } finally {
    Map.prototype.set = set;
  }
  assert.ok(inherited > 0 && inherited <= count, `${String(inherited)} inherited fields`);
});
