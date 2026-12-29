import assert from "node:assert/strict";
import type { Instruction, InstructionPlan } from "../../../src/plan/model.js";
import { field, matched, Written } from "./written.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";

// Message handles in hand-written generated code, each play checked against its expected row (recorded once from
// the interpreter): a say used as a value gives its handle, and a store into it, a read and a call fail as they did
// there. Every
// handle stays in a top-level variable, so no record goes unreached and none is dropped.

const test = expectedTest(import.meta.url);

/** The `n`th say, used as a value, of the literal `text`. */
function shown(w: Written, n: number, text: string): string {
  const { index, instruction } = w.at("say", n);
  const K = w.K({
    selective: true,
    pacing: "instant",
    skipPolicy: null,
    literal: true,
    text: w.place(index, instruction.value),
    speaker: null,
    prepared: false,
    presentation: false,
    preparedText: false,
    handle: true,
  });
  return `rt.say(${K}, ${w.place(index)}, () => ${JSON.stringify(text)})`;
}

/** The first `let`, of `name` to the code `value`. */
function bind(w: Written, name: string, value: string): string[] {
  const { index } = w.at("declareBinding");
  return [
    `rt.declare(${w.K({ name })}, ${w.place(index)});`,
    `a.bindings.set(${JSON.stringify(name)}, ${value});`,
  ];
}

/** A store of `value` through the first prepared reference, rooted at the top-level variable `root`. */
function store(w: Written, root: string, keys: string[], value: string): string[] {
  const validate = w.target("validateAssignmentTarget");
  const stored = w.target("assign");
  return [
    ...w.prepare("h", 0, field(root), keys),
    `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
    `rt.storeProperty(${stored.K}, ${stored.P}, h, ${value});`,
    "rt.release(h);",
  ];
}

test("a store of a value that is no text into a message's text fails as today's, named by its reference", async () => {
  // A stored plan without the store's type check, which a compilation gives it: `TSV041` names `m.text`, and a
  // reference with an index step names no receiver.
  for (const [source, root, keys] of [
    ['let m = say "x", instant\nm.text = hostValue\nexit', "m", []],
    ['let l = [(say "x", instant)]\nl[0].text = hostValue\nexit', "l", ["0"]],
  ] as const) {
    // (V30's warning: the compiler cannot show that `hostValue` is text, #6684)
    const w = new Written(source, {
      warnings: ["TSV041"],
      change: (plan) => ({
        ...plan,
        instructions: plan.instructions.map((each) => {
          if (each.kind !== "assign") return each;
          const { typeCheck: _, ...unchecked } = each;
          return unchecked;
        }),
      }),
    });
    const { index, instruction } = w.at("declareBinding");
    const value =
      root === "m"
        ? shown(w, 0, "x")
        : `rt.list(null, ${w.place(index, instruction.value)}, [${shown(w, 0, "x")}])`;
    const body = [
      ...bind(w, root, value),
      ...store(w, root, [...keys], w.hostValue("assign")),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body, 5)), "failed");
    assert.equal(matched(await w.compare(body, "y")), "halted");
  }
});

/** A stored plan no compilation gives: `source`'s with the name of each node `pick` finds in it set to `name`. */
function renamed(
  pick: (instruction: Instruction) => object | null,
  name: string,
): (plan: InstructionPlan) => InstructionPlan {
  return (plan) => {
    for (const instruction of plan.instructions) {
      const node = pick(instruction);
      if (node !== null) Object.assign(node, { name });
    }
    return plan;
  };
}

test("a member a stored plan names that a message handle lacks fails as today's: a store, a read and a call", async () => {
  const source = 'let m = say "x", instant\nm.text = "y"\nsay m.text, instant\nm.remove()\nexit';
  // `TSV043` at the store, `TSR017` at the read, `TSR016` at the call; unchanged, it halts.
  const cases: readonly [string, ((plan: InstructionPlan) => InstructionPlan) | undefined][] = [
    ["none", undefined],
    [
      "store",
      renamed(
        (i) =>
          (i.kind === "validateAssignmentTarget" || i.kind === "assign") &&
          i.target.kind === "property"
            ? i.target
            : null,
        "color",
      ),
    ],
    [
      "read",
      renamed((i) => (i.kind === "say" && i.value.kind === "property" ? i.value : null), "color"),
    ],
    [
      "call",
      renamed(
        (i) => (i.kind === "evaluate" && i.expression.kind === "call" ? i.expression.callee : null),
        "hide",
      ),
    ],
  ];
  for (const [name, change] of cases) {
    const w = new Written(source, change === undefined ? {} : { change });
    const read = w.at("say", 1);
    assert.ok(read.instruction.value.kind === "property");
    const property = w.K({
      name: read.instruction.value.name,
      object: w.facts(read.index, read.instruction.value.object),
    });
    const call = w.at("evaluate");
    assert.ok(
      call.instruction.expression.kind === "call" &&
        call.instruction.expression.callee.kind === "property",
    );
    const method = w.K({
      name: call.instruction.expression.callee.name,
      names: [],
      labels: [],
      index: null,
      indexCheck: false,
      receiver: { label: "m" },
    });
    const body = [
      ...bind(w, "m", shown(w, 0, "x")),
      ...store(w, "m", [], '"y"'),
      w.say(
        1,
        `rt.property(${property}, ${w.place(read.index, read.instruction.value)}, a.bindings.get("m"))`,
      ),
      `rt.method(${method}, ${w.place(call.index, call.instruction.expression)}, a.bindings.get("m"), []);`,
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), name === "none" ? "halted" : "failed", name);
  }
});
