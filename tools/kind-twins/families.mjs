// The families of kinds `run.mjs` can plant. A family is data: a new one is an entry here, and its kinds are read from
// its union in the source. `plant.mjs` reads `model` to `words`, `play.mjs` the rest.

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
  /** The kinds whose twins are planted at each place, `null` for every one. */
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

export const FAMILIES = { expressions };
