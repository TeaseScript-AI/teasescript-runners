// The families of kinds `run.mjs` can plant. A family is data: a new one is an entry here, and its kinds are read from
// its union in the source. `plant.mjs` reads `model` to `aloud`, `play.mjs` the rest, with `runtime`'s in place of its
// own fields where it plays the runtime alone.

/** The field that tells an expression from an instruction or a part of one, where they share a kind's name. */
const EXPRESSION_FIELD = {
  text: "value",
  list: "elements",
  set: "elements",
  object: "properties",
  dict: "entries",
  duration: "milliseconds",
  property: "object",
  index: "object",
  call: "callee",
};

/** The variable each prepared reference was prepared from alone, by its temporary. */
const preparedFrom = (plan) =>
  new Map(
    plan.instructions.flatMap((one) =>
      one.kind === "prepareReference" && one.expression.kind === "identifier"
        ? [[one.destinationTemporary, one.expression.name]]
        : [],
    ),
  );
/** A name no script has. */
const OTHER = "zz";

const expressions = {
  name: "expressions",
  /** The union whose members' `key` is the kind, and its file. */
  model: "src/plan/model.ts",
  union: "ExpressionPlan",
  key: "kind",
  /**
   * Twins beside the one of each kind, with the fields each adds, by type, and the ways to fill them:
   * `named_reference` is a second prepared reference that also has a name, its own variable's or another.
   */
  further: [
    {
      as: "named_reference",
      of: "preparedReference",
      adds: { name: "string" },
      fills: {
        own: (plan) => {
          const names = preparedFrom(plan);
          return ({ temporaryId }) => ({ name: names.get(temporaryId) ?? OTHER });
        },
        other: () => () => ({ name: OTHER }),
      },
    },
  ],
  /** The functions that only word a message, by file. */
  words: [
    { file: "src/operand-labels.ts", names: ["loweredOperands", "loweredOperand", "planLabel"] },
    { file: "src/compiler/javascript/expressions.ts", names: ["#path"] },
  ],

  /** The parts of a plan that hold the family's nodes, and what is one. */
  within: ["instructions"],
  isNode: (value) =>
    "span" in value &&
    typeof value.kind === "string" &&
    (EXPRESSION_FIELD[value.kind] === undefined || EXPRESSION_FIELD[value.kind] in value),
  /**
   * Where a node stands, by the kind that holds it (`of`) or the place that one stands at (`under`); anywhere else it is
   * a `node`. `null` is not planted: the generator refuses any other kind there aloud.
   */
  places: [
    { of: ["assign", "validateAssignmentTarget"], field: "target", place: "stored" },
    { under: "stored", field: "object", kind: "preparedReference", place: "held" },
    { under: "stored", field: "index", kind: "temporary", place: null },
    { of: ["call"], field: "callee", place: "called" },
    { of: ["validateCallReceiver"], field: "receiver", place: null },
    { of: ["say"], field: "presentation", place: null },
  ],
  /** The kinds whose twins are planted at each place, `null` for every one, `{ except }` for every other one. */
  planted: {
    node: null,
    stored: ["property", "index"],
    called: ["identifier", "property"],
    held: ["preparedReference"],
  },
  /**
   * The planting of every node at once, each as the last twin of its kind: not of the kinds that the generator refuses
   * aloud there, which would end every play.
   */
  every: { fill: "own", except: [{ kind: "temporary" }, { kind: "identifier", place: "stored" }] },
};

/** What a construct is read from: another kind there ends the generator aloud, and no play is left to judge. */
const CONSTRUCTS = [
  "enterScope",
  "leaveScope",
  "jumpIfFalse",
  "jump",
  "loopStart",
  "loopControl",
  "prepareParameterDefault",
];

const instructions = {
  name: "instructions",
  model: "src/plan/model.ts",
  union: "Instruction",
  key: "kind",
  /**
   * The questions of `tsc` that no test of the value answers, by hand. The checker builds an instruction's parts from a
   * statement's kind, so its one kind with a pacing stands there by name. A play's facts have the kinds of a plan's
   * instructions with fields of their own, so what is asked of both alike names no instruction: a twin is its own kind
   * there. `of` is the kind an answer is for; without it, every.
   */
  answers: [
    {
      of: "say",
      file: "src/type-inference/core/invocations/arrivals.ts",
      from: 'instructionWaits(kind === "say" ?',
      to: 'instructionWaits(kind === "say" || kind === "t_say" ?',
    },
    {
      of: "declareGlobal",
      file: "src/plan/model.ts",
      from: 'type DeclarationKind = "declareGlobal"',
      to: 'type DeclarationKind = "declareGlobal" | "t_declareGlobal"',
    },
    {
      of: "declareSpeaker",
      file: "src/plan/model.ts",
      from: '| "declareSpeaker";',
      to: '| "declareSpeaker" | "t_declareSpeaker";',
    },
    {
      file: "src/plan/model.ts",
      from: 'const kind: Instruction["kind"] = step.kind;',
      to: 'const kind = step.kind.replace("t_", "") as Exclude<Instruction["kind"], `t_${string}`>;',
    },
    {
      file: "src/plan/instruction-draws.ts",
      from: '"wait" | "startTimer" | "transfer"> }',
      to: '"wait" | "startTimer" | "transfer" | `t_${string}`> }',
    },
    {
      file: "src/plan/instruction-draws.ts",
      from: "function entryStep(instruction: Instruction)",
      to: "function entryStep(instruction: Exclude<Instruction, { readonly kind: `t_${string}` }>)",
    },
    {
      file: "src/plan/instruction-draws.ts",
      from: "entryDraws(entryStep(instruction),",
      to: 'entryDraws(entryStep({ ...instruction, kind: instruction.kind.replace("t_", "") } as Exclude<Instruction, { readonly kind: `t_${string}` }>),',
    },
    {
      file: "src/plan/read-program-facts.ts",
      from: "entryDraws(site, spanOf)",
      to: 'entryDraws({ ...site, kind: site.kind.replace("t_", "") } as never, spanOf)',
    },
    // (a place that refuses any other kind aloud, as `aloud` lists them, but tests it where it reads it)
    {
      of: "exit",
      file: "src/runtime/entries/await.ts",
      from: 'build.facts.sites[index]?.kind === "exit"',
      to: '["exit", "t_exit"].includes(build.facts.sites[index]?.kind ?? "")',
    },
    {
      file: "tests/helpers/generated-waiting/waiting-side.ts",
      from: "this.#plan.instructions[instruction]?.kind !== kind",
      to: '![kind, `t_${kind}`].includes(this.#plan.instructions[instruction]?.kind ?? "")',
    },
  ],
  /**
   * The functions that end a play, or its trace, aloud where an instruction is not of the kind they are for, by file: a
   * new kind cannot be forgotten there unseen, and a twin is given as its kind, so that the play goes on. A function
   * whose caller goes on where it finds no such instruction is not one.
   */
  aloud: [
    { file: "src/plan/read-program-facts.ts", names: ["heldHandles", "resumeRows"] },
    { file: "src/plan/table-regions.ts", names: ["number"] },
    { file: "src/plan/table-slots.ts", names: ["checkTemporaries"] },
    { file: "src/runtime/chain/build.ts", names: ["loadBuild"] },
    { file: "src/runtime/chain/driver.ts", names: ["fileCallAt"] },
    { file: "src/runtime/chain/host-operations.ts", names: ["generatedCallStack"] },
    {
      file: "src/runtime/chain/trace-hooks.ts",
      names: ["handed", "taken", "branch", "called", "returned", "#loopStart"],
    },
    { file: "src/runtime/entries/buttons.ts", names: ["buttonEntries"] },
    { file: "src/runtime/entries/file-store.ts", names: ["fileStoreEntries"] },
    { file: "src/runtime/entries/locks.ts", names: ["lockEntries"] },
    { file: "src/runtime/entries/media.ts", names: ["mediaEntries"] },
    { file: "src/runtime/entries/timers.ts", names: ["timerEntries"] },
    { file: "src/runtime/entries/transfers.ts", names: ["transferEntries", "transferAt"] },
    { file: "tests/helpers/generated-waiting/waiting-side.ts", names: ["#destination"] },
  ],
  within: ["instructions"],
  // (no part of an instruction has the kind of one)
  isNode: (value) => "span" in value,
  places: [],
  planted: { node: { except: CONSTRUCTS } },
  every: { except: CONSTRUCTS.map((kind) => ({ kind })) },
  // The code is of the plan as compiled, so a construct can be planted too, but the two that open a scope: a session
  // ends aloud there (`SessionStops.scope`).
  runtime: {
    planted: { node: { except: ["enterScope", "loopStart"] } },
    every: { except: [{ kind: "enterScope" }, { kind: "loopStart" }] },
  },
};

export const FAMILIES = { expressions, instructions };
