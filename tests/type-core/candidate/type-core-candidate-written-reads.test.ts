// A read of a variable written with one kind on the candidate route (#4452, `written-read.ts`): kinds × fillers × uses,
// each answer V30's (V30 §12: a variable keeps its declared type; V30 §13: certainly wrong is an error), plans played.

import assert from "node:assert/strict";
import test from "node:test";

import { wholeDuration } from "../../../src/duration.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  assertRuns,
  candidate,
  inBothOrders,
  sited,
} from "../../helpers/type-core/type-core-candidate-setup.js";

/** A written kind: two values in source, a use it makes certainly wrong, a use it takes and what that says. */
interface Kind {
  readonly name: string;
  readonly values: readonly [string, string];
  /** Where its values are no literal a global's start value takes on the route (a unit's, #4156). */
  readonly noGlobalStart?: true;
  readonly wrong: string;
  readonly right: string;
  /** What `right` says for each source value, in order. */
  readonly says: readonly [string, string];
  /** Host values of the kind, the first one that fits, each with what `right` says or the read's own failure. */
  readonly host: readonly (readonly [SerializableRuntimeValue, string])[];
  readonly other: SerializableRuntimeValue;
  /** Where the kind takes `+=` of outside data: host values, each with what `right` says or where the run fails. */
  readonly compound?: readonly (readonly [SerializableRuntimeValue, string])[];
}

const object = (a: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "object",
  properties: [{ name: "a", value: a }],
});

const KINDS: readonly Kind[] = [
  {
    name: "string",
    values: ['"a"', '"b"'],
    wrong: "m + 1",
    right: 'say m + "x"',
    says: ["ax", "bx"],
    host: [["s", "says sx"]],
    other: 0,
    compound: [
      ["s", "says asx"],
      [0, "fails TSR009 at STORE"],
    ],
  },
  {
    name: "integer",
    values: ["1", "2"],
    wrong: 'm + "x"',
    right: "say m + 1",
    says: ["2", "3"],
    host: [[4, "says 5"]],
    other: "s",
    // (a fraction makes the sum a `number`, which the store into the written `integer` refuses)
    compound: [
      [4, "says 6"],
      [1.5, "fails TSR058 at STORE"],
      ["s", "fails TSR009 at STORE"],
    ],
  },
  {
    name: "boolean",
    values: ["true", "false"],
    wrong: "m + 1",
    right: "say not m",
    says: ["false", "true"],
    host: [[true, "says false"]],
    other: 0,
  },
  {
    name: "list",
    values: ["[1]", "[2]"],
    wrong: "m + 1",
    right: "say m[0]",
    says: ["1", "2"],
    host: [
      [{ kind: "list", items: [7] }, "says 7"],
      [{ kind: "list", items: [] }, "fails TSR025 at 0"],
    ],
    other: 0,
  },
  {
    name: "dict",
    values: ["dict{ a: 1 }", "dict{ a: 2 }"],
    wrong: "m + 1",
    right: 'say m["a"]',
    says: ["1", "2"],
    host: [
      [{ kind: "dict", entries: [{ key: "a", value: 7 }] }, "says 7"],
      [{ kind: "dict", entries: [] }, 'fails TSR061 at m["a"]'],
    ],
    other: 0,
  },
  {
    name: "object",
    values: ["{ a: 1 }", "{ a: 2 }"],
    wrong: "m + 1",
    right: "say m.a",
    says: ["1", "2"],
    host: [
      [object(7), "says 7"],
      [{ kind: "object", properties: [] }, "fails TSR017 at m.a"],
    ],
    other: 0,
  },
  {
    name: "duration",
    values: ["1 s", "2 s"],
    noGlobalStart: true,
    wrong: "m + 1",
    right: "let k: duration = m + 1 s\nsay 1",
    says: ["1", "1"],
    host: [[wholeDuration(1000), "says 1"]],
    other: 0,
    compound: [
      [wholeDuration(1000), "says 1"],
      [0, "fails TSR009 at STORE"],
    ],
  },
  {
    name: "set",
    values: ["set[7]", "set[1]"],
    wrong: "m + 1",
    right: "say m.contains(7)",
    says: ["true", "false"],
    host: [
      [{ kind: "set", items: [7] }, "says true"],
      [{ kind: "set", items: [] }, "says false"],
    ],
    other: 0,
  },
];

/**
 * How a value reaches the variable `m` written `kind`, with `USE` in its scope, `null` where the kind has no such form;
 * and the text of the store that checks a value of another kind (`STORE` in an outcome).
 */
interface Filler {
  readonly make: (kind: Kind) => string | null;
  readonly store: string;
}

const FILLERS: Readonly<Record<string, Filler>> = {
  parameter: {
    make: ({ name, values }) =>
      `function f(v) {\n    let m: ${name} = v\n    USE\n}\nf(${values[0]})\nf(${values[1]})\n`,
    store: "v",
  },
  outside: { make: ({ name }) => `let m: ${name} = hostValue\nUSE\n`, store: "hostValue" },
  result: {
    make: ({ name }) => `function g(v) {\n    return v\n}\nlet m: ${name} = g(hostValue)\nUSE\n`,
    store: "g(hostValue)",
  },
  assignment: {
    make: ({ name, values }) => `let m: ${name} = ${values[0]}\nm = hostValue\nUSE\n`,
    store: "hostValue",
  },
  global: {
    make: ({ name, values, noGlobalStart }) =>
      noGlobalStart === true ? null : `global m: ${name} = ${values[0]}\nm = hostValue\nUSE\n`,
    store: "hostValue",
  },
  // (`+=` is sampled for text, a whole number and a duration; a boolean takes none, and a collection's, as V30 §5's
  // list `+=` a list, is the same compound store at the root, which the matrix leaves out)
  compound: {
    make: ({ name, values, compound }) =>
      compound === undefined ? null : `let m: ${name} = ${values[0]}\nm += hostValue\nUSE\n`,
    store: "m += hostValue",
  },
};

/**
 * Every cell the families form, named apart from the fillers' `make`: each kind with each filler, but a `+=` of a kind
 * without `compound` and a global's start of a duration (a unit, #4156).
 */
const CELLS: readonly string[] = KINDS.flatMap((kind) =>
  Object.keys(FILLERS)
    .filter(
      (filler) =>
        !(filler === "compound" && kind.compound === undefined) &&
        !(filler === "global" && kind.name === "duration"),
    )
    .map((filler) => `${kind.name}/${filler}`),
);

/** The sources of `use` for each cell a filler forms, in `KINDS` order, with the cell's kind and filler. */
function* sourcesOf(use: (kind: Kind) => string) {
  for (const kind of KINDS)
    for (const [name, filler] of Object.entries(FILLERS)) {
      const shape = filler.make(kind);
      if (shape !== null)
        yield {
          kind,
          filler: name,
          store: filler.store,
          source: shape.replace("USE", use(kind)) + "exit\n",
        };
    }
}

/**
 * Plays `plan` with `value` against `outcome`: `says …`, or `fails CODE at TEXT`, the run's failure at `TEXT`'s last
 * place in `source`, or at the filler's store's first for `STORE`, as `assertRuns` reads it.
 */
function plays(
  plan: Parameters<typeof assertRuns>[0],
  source: string,
  store: string,
  value: SerializableRuntimeValue,
  outcome: string,
): void {
  const failed = /^fails (\w+) at (.+)$/su.exec(outcome);
  if (failed === null) {
    assertRuns(plan, source, outcome.replace(/^says /u, "").split(" "), [[value, null]]);
    return;
  }
  const text = failed[2] === "STORE" ? store : failed[2]!;
  const start = text === store ? source.indexOf(text) : source.lastIndexOf(text);
  assert.ok(start >= 0, `${text} in ${source}`);
  assertRuns(plan, source, [], [[value, `${failed[1]}@${start}:${start + text.length}`]]);
}

test("a use the written kind makes certainly wrong is a compile error at the use, whatever filled the variable", () => {
  const ran: string[] = [];
  for (const { kind, filler, source } of sourcesOf((kind) => `say ${kind.wrong}`)) {
    ran.push(`${kind.name}/${filler}`);
    const result = inBothOrders(() => {
      const compiled = candidate(source);
      return { errors: sited(compiled).filter((d) => d.startsWith("error")), plan: compiled.plan };
    });
    // (`m + 1` of a duration: a number beside a duration)
    const code = kind.name === "duration" ? "TSV035" : "TSV043";
    assert.deepEqual(result.errors, [`error ${code}@${source.indexOf(kind.wrong)}`], source);
    assert.equal(result.plan, null, source);
  }
  assert.deepEqual([...ran].sort(), [...CELLS].sort());
});

test("a use the written kind takes plans and plays, a value of another kind failing at the store's check", () => {
  for (const { kind, filler, store, source } of sourcesOf((kind) => kind.right)) {
    const { plan, diagnostics } = inBothOrders(() => {
      const compiled = candidate(source);
      return { plan: compiled.plan, diagnostics: sited(compiled) };
    });
    assert.ok(plan !== null, source);
    assert.ok(!diagnostics.some((d) => d.startsWith("error")), source);
    if (filler === "parameter") {
      plays(plan, source, store, null, `says ${kind.says.join(" ")}`);
      continue;
    }
    // (a missing member or index fails at the read whatever filled the variable: played on outside data alone)
    const hosts =
      filler === "compound"
        ? kind.compound!
        : filler === "outside"
          ? kind.host
          : kind.host.slice(0, 1);
    assert.ok(
      hosts.some(([, outcome]) => outcome.startsWith("says")),
      source,
    );
    for (const [value, outcome] of hosts) plays(plan, source, store, value, outcome);
    if (filler !== "compound") plays(plan, source, store, kind.other, "fails TSR058 at STORE");
  }
});

test("valid sources beside the rule plan: a provably constant test, ==", () => {
  const host = "let m: string = hostValue\n";
  for (const source of [
    // V30 §13: a test provably always true or false is a warning, never an error; V30 §5: `==` compares any values
    host + "if m is integer {\n    say m + 1\n}\n",
    host + 'if m is string {\n    say "t"\n}\n',
    host + 'if m == 1 {\n    say "one"\n}\n',
  ]) {
    const compiled = candidate(source + "exit\n");
    assert.ok(
      compiled.plan !== null && !sited(compiled).some((d) => d.startsWith("error")),
      source,
    );
  }
});
