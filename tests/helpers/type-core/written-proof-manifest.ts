// #4210's family of a written place's proof guard: each group's axes and values, the tuples they cross to, the named
// rows and the four modes. Kept apart from the generator (`written-proof-family.ts`), whose emitted rows
// `type-core-candidate-written-proof.test.ts` checks are exactly these.

/** The held modes' names (`HELD_MODES`) every row runs in. */
export const WRITTEN_PROOF_MODES: readonly string[] = [
  "forward",
  "reversed",
  "forward, unshared",
  "reversed, unshared",
];

/** Each group's axes, crossed whole but for `EXCLUDED`. */
const WRITTEN_PROOF_AXES: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
  // where the tested value comes from × its tested kind and `f`'s parameter × the use where an answer lands
  landing: {
    source: [
      "scalar",
      "list",
      "dict",
      "property",
      "loop",
      "pairLoop",
      "filtered",
      "negative",
      "null",
      "untested",
    ],
    kinds: ["integer/integer", "integer/number", "number/number"],
    use: [
      "say",
      "integer",
      "string",
      "condition",
      "repeat",
      "compound",
      "index",
      "narrowed",
      "divide",
      "argument",
    ],
  },
  // the call that feeds the value back × its parameter and result
  calls: {
    feedback: ["once", "twice", "selected", "copied", "optional", "recursive"],
    parameter: ["integer", "number", "untyped"],
    result: ["inferred", "written"],
    kind: ["integer", "number"],
    use: ["say", "integer"],
  },
  // the cycle's call beside a second one, or beside one that widens an untyped parameter (alone: `calls`)
  sites: {
    sites: ["surviving", "widening"],
    parameter: ["integer", "number", "untyped"],
    kind: ["integer", "number"],
    use: ["say", "integer"],
  },
  // a store after the cycle, on one route
  later: {
    later: ["none", "fit", "wrong", "null"],
    kind: ["integer", "number"],
    result: ["inferred", "written"],
    use: ["integer", "boundary", "fallback"],
  },
  // the store's target (`AssignmentTarget`): a property, an index of a list or of a dict; a name's is every other group's
  targets: {
    target: ["property", "element", "entry"],
    kinds: ["integer/integer", "integer/number", "number/number"],
    feedback: ["once", "twice"],
    use: ["say", "integer", "string"],
  },
  // an optional call's fallback of another kind, into an unwritten local or a written union
  fallbacks: {
    fallback: ["other", "union"],
    kind: ["integer", "number"],
    result: ["inferred", "written"],
  },
  // a parameter's default from a function whose result the cycle gives
  defaults: { kind: ["integer", "number"], result: ["inferred", "integer", "number"] },
};

/** The tuples no row has, each with its reason. */
const EXCLUDED: readonly (readonly [
  group: string,
  out: (tuple: Readonly<Record<string, string>>) => boolean,
])[] = [
  // an untested value and the `null` test's have no tested kind: their rows cross the uses once
  [
    "landing",
    (tuple) => ["untested", "null"].includes(tuple.source!) && tuple.kinds !== "integer/integer",
  ],
  // the fallback is the `null` store's use
  ["later", (tuple) => tuple.use === "fallback" && tuple.later !== "null"],
];

/** The named rows: #4210's witnesses, the plan's deciding cases, #4238's and #4242's rows and the work limit's row. */
export const WRITTEN_PROOF_NAMED: readonly string[] = [
  "I01",
  "I02",
  "I03",
  "I04",
  ...Array.from({ length: 20 }, (_, i) => `A${String(i + 1).padStart(2, "0")}`),
  ...Array.from({ length: 9 }, (_, i) => `B0${i + 1}`),
  "C01",
  "C02",
  "C03",
  "C04",
  "D01",
  "D02",
  "D03",
  "E01",
  "E02",
  "E03",
  "E04",
  "E05",
  "E06",
  "F01",
  "F02",
  "F03",
  ...Array.from({ length: 13 }, (_, i) => `G${String(i + 1).padStart(2, "0")}`),
  "T01",
  "T02",
  "L01",
  "L02",
  "L03",
  "L04",
  "N01",
  "N02",
  "N03",
  "N04",
  "W01",
];

/** Every tuple's name, `group/value/…` in the axes' order. */
export function manifestTuples(): string[] {
  const names: string[] = [];
  for (const [group, axes] of Object.entries(WRITTEN_PROOF_AXES)) {
    let tuples: Record<string, string>[] = [{}];
    for (const [axis, values] of Object.entries(axes))
      tuples = tuples.flatMap((tuple) => values.map((value) => ({ ...tuple, [axis]: value })));
    for (const tuple of tuples)
      if (!EXCLUDED.some(([at, out]) => at === group && out(tuple)))
        names.push([group, ...Object.values(tuple)].join("/"));
  }
  return names;
}
