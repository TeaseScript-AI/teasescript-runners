import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { RuntimeCapabilityCall } from "../../src/runtime/values/builtin-calls.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import {
  dict,
  list,
  object,
  set,
  speaker,
  type Stores,
} from "../helpers/expected-play/expected-state.js";
import { closing, Compared, type Expected, fault, says, wrongTrace } from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// An operand is read when it is evaluated (V30 §5): generated code copies one that something else holds where it
// holds it while a later operand of the same expression or instruction, or of its parent through a returned alias, may
// change it; a path's value, once read, is the operand held. One row per plan kind that holds an operand while another
// runs, with programs that change it and what each says on generated code.

/**
 * A program's main.tease, without its closing `exit`, the stores it leaves, the texts it says, and, where it stops before
 * its exit, its fault.
 */
type Program = readonly [source: string, left: Stores, ...said: (string | Expected)[]];

/** The stores a program leaves: its root variables, and `rest`. */
const left = (variables: Readonly<Record<string, unknown>>, rest: Stores = {}): Stores => ({
  variables,
  ...rest,
});

interface Row {
  readonly programs?: readonly Program[];
  /** Reads through a path, from a variable or on from a speaker: each key resolved when it is evaluated, then the read
   * along the resolved keys in the values as they are then (V30 §5). */
  readonly path?: readonly Program[];
}

/** A speaker whose list a later operand changes through a variable that holds the same speaker. */
const SPEAKER_PATH = "speaker announcer { samples: [3, 9, 17] }\nlet other = announcer\n";
/** What a program on `SPEAKER_PATH` leaves: `other` and the global `announcer` name the speaker, its list without `3`. */
const SPEAKER_LEFT = left(
  { other: speaker("announcer") },
  {
    globals: { announcer: speaker("announcer") },
    speakers: { announcer: { samples: list(9, 17) } },
  },
);
/** The change in place and through a function, each with what declares it: either takes `3`, so the key is `1`. */
const SPEAKER_CHANGES = [
  [SPEAKER_PATH, "other.samples.removeFirst()"],
  [`${SPEAKER_PATH}function take {\n    return other.samples.removeFirst()\n}\n`, "take()"],
] as const;
/** `lead`, whose `matrix` is `matrix`, a second name for it, and the list `key`, then the say of `read`. */
const LEAD = (matrix: string, read: string): string =>
  `speaker lead { matrix: ${matrix} }\nlet alias = lead\nlet key = [0]\nsay ${read.replace("MOVE", "alias.matrix.removeFirst().length - 1")}, instant`;
/**
 * Reads through a speaker's nested list after a later key shifts its rows, through `first`, an index, `last`, a found
 * `get` root and a dict entry: each step resolved when its key has been evaluated, in the values as they are then, so
 * the second row's `22` (V30 §5). Once the key removes the only row: a step that is gone when the path is used is the
 * index error then (V30 §16).
 */
/** What a program on `LEAD` leaves: `alias` and the global `lead` name the speaker, `matrix` and `key` as they are left. */
const LEAD_LEFT = (matrix: unknown, key: unknown): Stores =>
  left(
    { alias: speaker("lead"), key },
    { globals: { lead: speaker("lead") }, speakers: { lead: { matrix } } },
  );
/** The two rows' matrix once the first is removed: the second, `[[[22]]]`, alone; each read took `key`'s `0`. */
const MOVED = LEAD_LEFT(list(list(list(list(22)))), list());
const NESTED_PATHS: readonly Program[] = [
  ...[".first", "[0]", ".last"].map((step): Program => [
    LEAD(
      "[[[[11]]], [[[22]]]]",
      `(null otherwise [lead])[0].matrix[0][MOVE]${step}[key.removeFirst()]`,
    ),
    MOVED,
    "22",
  ]),
  [
    LEAD(
      "[[[[11]]], [[[22]]]]",
      "[lead].get(0, default: lead).matrix[0][MOVE].first[key.removeFirst()]",
    ),
    MOVED,
    "22",
  ],
  [
    LEAD(
      "[[[[11]]], [[[22]]]]",
      '(null otherwise dict { who: lead })["who"].matrix[0][MOVE].first[key.removeFirst()]',
    ),
    MOVED,
    "22",
  ],
  [
    LEAD("[[[[11]]]]", "(null otherwise [lead])[0].matrix[0][MOVE].first[key.removeFirst()]"),
    // RECORDED: #4013, 4, the state a failing instruction leaves: none of its changes, so the row and `key`'s `0` stay.
    LEAD_LEFT(list(list(list(list(11)))), list(0)),
    // RECORDED: #4013, 2, the fault's place: V30 §5 gives TSR025, not where it stands.
    fault(
      "TSR025",
      "use",
      "(null otherwise [lead])[0].matrix[0][alias.matrix.removeFirst().length - 1]",
    ),
  ],
];
/** Receivers that reach that speaker from a value: a list's element and `first`, an object's, a dict's, a set's, and
 * from a calculated root, also one level deeper. Each goes on from the speaker after its key, to `samples[1]`, `17`. */
const SPEAKER_RECEIVERS = [
  "[announcer][0]",
  "[announcer].first",
  "{ who: announcer }.who",
  'dict { who: announcer }["who"]',
  "set[announcer].first",
  "(null otherwise [announcer])[0]",
  "(null otherwise { cast: [announcer] }).cast[0]",
];

/** A host function `probe` that returns its first argument, and two images, of which the tag query finds one. */
const OPTIONS = {
  builtins: ["probe"],
  images: [
    { path: "hall.jpg", keywords: ["hall", "punishment: 1"] },
    { path: "garden.jpg", keywords: ["garden", "punishment: 1"] },
  ],
};
const HOST = () => ({ probe: ({ positional }: RuntimeCapabilityCall) => positional[0] ?? null });

const EXPRESSIONS: Readonly<Record<string, Row>> = {
  // The left operand of every operator but `and`, `or` and `otherwise`, also a found `get` entry and an `otherwise`'s
  // value, chosen or found, in a chain; a join's current value read through a prepared reference (the joins of
  // `stores.test.ts` whose right side changes it in place); `x += …`, whose current value the join reads.
  binary: {
    programs: [
      ["let x = [1, 2]\nsay x == [x.removeFirst(), 2], instant", left({ x: list(2) }), "true"],
      ["let x = [1, 2]\nsay x != [x.removeFirst(), 2], instant", left({ x: list(2) }), "false"],
      ["let x = [1, 2]\nsay x + [x.removeFirst()], instant", left({ x: list(2) }), "[1, 2, 1]"],
      [
        "let x = [[1, 2]]\nsay (x + []) + [[x[0].removeFirst()]], instant",
        left({ x: list(list(2)) }),
        "[[1, 2], [1]]",
      ],
      [
        "let x = { items: [7, 8] }\nsay x.items + [x.items.removeFirst()], instant",
        left({ x: object({ items: list(8) }) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [[7, 8]]\nsay x[0] + [x[0].removeFirst()], instant",
        left({ x: list(list(8)) }),
        "[7, 8, 7]",
      ],
      [
        'let d = dict { "a": [7, 8] }\nsay d.get("a", default: [0]) + [d["a"].removeFirst()], instant',
        left({ d: dict(["a", list(8)]) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nsay (x otherwise [0]) + [x.removeFirst()], instant",
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nsay (null otherwise x) + [x.removeFirst()], instant",
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nsay (null otherwise null otherwise x) + [x.removeFirst()], instant",
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nsay (null otherwise (x otherwise [0])) + [x.removeFirst()], instant",
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nx += [x.removeFirst()]\nsay x, instant",
        left({ x: list(7, 8, 7) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [7, 8]\nx = x + [x.removeFirst()]\nsay x, instant",
        left({ x: list(7, 8, 7) }),
        "[7, 8, 7]",
      ],
      [
        "global x = [7, 8]\nx += [x.removeFirst()]\nsay x, instant",
        { globals: { x: list(7, 8, 7) } },
        "[7, 8, 7]",
      ],
      [
        "let o = { items: [7, 8] }\no.items += [o.items.removeFirst()]\nsay o, instant",
        left({ o: object({ items: list(7, 8, 7) }) }),
        "{ items: [7, 8, 7] }",
      ],
    ],
  },
  // A host's argument before a later one, a calculated receiver before the arguments, also through a value the call
  // returns to its parent, and a lazy default; a variable receiver and a list path from one borrow, places used after
  // the arguments ran. A weight of 0 is never chosen (V30 §4).
  call: {
    programs: [
      ["let x = [1, 2]\nsay probe(x, x.removeFirst()), instant", left({ x: list(2) }), "[1, 2]"],
      [
        'let x = [{ weight: 1, v: 1 }, { weight: 0, v: 2 }]\nsay randomWeighted(x, weight: ["weight"][x.removeFirst().v - 1]).v, instant',
        left({ x: list(object({ weight: 0, v: 2 })) }),
        "1",
      ],
      [
        "let x = [1, 2]\nsay (x otherwise [0]).get(x.removeFirst() - 1, default: 9), instant",
        left({ x: list(2) }),
        "1",
      ],
      [
        "let x = [1, 2]\nsay (x otherwise [0]).contains(x.removeFirst()), instant",
        left({ x: list(2) }),
        "true",
      ],
      [
        "let x = [[1, 2]]\nsay x.get(0, default: [0]).contains(x[0].removeFirst()), instant",
        left({ x: list(list(2)) }),
        "true",
      ],
      [
        'let d = dict { "a": [1, 2] }\nsay d.get("a", default: [0]).contains(d["a"].removeFirst()), instant',
        left({ d: dict(["a", list(2)]) }),
        "true",
      ],
      [
        'let d = dict { "a": [[1, 2]] }\nsay d.get("a", default: [[0]])[0].contains(d["a"][0].removeFirst()), instant',
        left({ d: dict(["a", list(list(2))]) }),
        "true",
      ],
      [
        'let d = dict { "a": 1 }\nsay (d otherwise dict { "z": 0 }).contains(["a"][d.remove("a") - 1]), instant',
        left({ d: dict() }),
        "true",
      ],
      [
        "let x = [[1, 2]]\nsay (x otherwise [[0]]).get(0, default: [9]) + [x[0].removeFirst()], instant",
        left({ x: list(list(2)) }),
        "[1, 2, 1]",
      ],
      [
        'let d = dict { "a": [1, 2] }\nsay (d otherwise dict { "a": [0] }).get("a", default: [9]) + [d["a"].removeFirst()], instant',
        left({ d: dict(["a", list(2)]) }),
        "[1, 2, 1]",
      ],
      [
        "let x = [7, 8]\nsay [[0]].get(5, default: x) + [x.removeFirst()], instant",
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        "let x = [[1, 2]]\nsay x[0].contains(x[0].removeFirst()), instant",
        left({ x: list(list(2)) }),
        "false",
      ],
      ["let x = [1, 2]\nsay (x).contains(x.removeFirst()), instant", left({ x: list(2) }), "false"], // RECORDED: #4013, 1
      [
        "let x = [[1, 2]]\nsay x.get(0, default: [9]) + [x[0].removeFirst()], instant",
        left({ x: list(list(2)) }),
        "[1, 2, 1]",
      ],
      // A chosen default is a calculated receiver: a changing method on it changes the copy.
      [
        "let x = [7, 8]\nsay (null otherwise x).removeFirst(), instant\nsay x, instant",
        left({ x: list(7, 8) }),
        "7",
        "[7, 8]",
      ],
      [
        'let x = [7, 8]\nsay load("k", default: x).removeFirst(), instant\nsay x, instant',
        left({ x: list(7, 8) }),
        "7",
        "[7, 8]",
      ],
    ],
  },
  dict: {
    // Each key before its value (V30 §40).
    programs: [
      [
        'let x = [1, 2]\nsay dict { "a": x, "${x.removeFirst()}": [9] }, instant',
        left({ x: list(2) }),
        'dict{ "a": [1, 2], "1": [9] }',
      ],
    ],
  },
  // A receiver whose root the expression calculated, also an `otherwise`'s chosen or found value and a found `get`
  // entry: that root is copied where it is written; single-step speaker receivers go on from the speaker as a path.
  index: {
    programs: [
      [
        'let x = dict { a: 7, b: 8 }\nsay ((null otherwise x))[["a"][x.remove("a") - 7]], instant',
        left({ x: dict(["b", 8]) }),
        "7",
      ],
      [
        "let x = [1, 2]\nsay (x otherwise [0])[x.removeFirst() - 1], instant",
        left({ x: list(2) }),
        "1",
      ],
      [
        "let x = [[7, 8]]\nsay x.get(0, default: [0])[x[0].removeFirst() - 7], instant",
        left({ x: list(list(8)) }),
        "7",
      ],
      [
        "let m = [[7, 8]]\nsay (null otherwise m)[0][m[0].removeFirst() - 7], instant",
        left({ m: list(list(8)) }),
        "7",
      ],
    ],
    path: [
      ["let x = [1, 2]\nsay x[x.removeFirst() - 1], instant", left({ x: list(2) }), "2"],
      [
        "let o = { items: [1, 2] }\nsay o.items[o.items.removeFirst() - 1], instant",
        left({ o: object({ items: list(2) }) }),
        "2",
      ],
      ...SPEAKER_RECEIVERS.flatMap((receiver) =>
        SPEAKER_CHANGES.map(([setup, key]): Program => [
          `${setup}say ${receiver}.samples[${key} - 2], instant`,
          SPEAKER_LEFT,
          "17",
        ]),
      ),
      ...NESTED_PATHS,
    ],
  },
  list: {
    programs: [
      [
        "let x = [1, 2]\nsay [x, [x.removeFirst()]], instant",
        left({ x: list(2) }),
        "[[1, 2], [1]]",
      ],
    ],
  },
  object: {
    programs: [
      [
        "let x = [1, 2]\nsay { a: x, b: x.removeFirst() }, instant",
        left({ x: list(2) }),
        "{ a: [1, 2], b: 1 }",
      ],
    ],
  },
  property: {
    // A dict's `values` is read where the path is used, after its index (V30 §5): `[2]`'s list.
    programs: [
      [
        'let d = dict { "a": [1, 2] }\nsay d.values[d["a"].removeFirst() - 1], instant',
        left({ d: dict(["a", list(2)]) }),
        "[2]",
      ],
      // A set's first, last or random member under a read-only call: a change through it takes its own copy (V30 §5).
      [
        "let s = set[[1, 2]]\nsay s.first.contains(s.first.removeFirst()), instant\nsay s, instant",
        left({ s: set(list(1, 2)) }),
        "true",
        "[[1, 2]]",
      ],
      [
        "let s = set[[[1, 2]]]\nsay s.first[0].contains(s.first[0].removeFirst()), instant",
        left({ s: set(list(list(1, 2))) }),
        "true",
      ],
    ],
  },
  // A set shows like a list (V30 §16).
  set: {
    programs: [
      [
        "let x = [1, 2]\nsay set[x, [x.removeFirst()]], instant",
        left({ x: list(2) }),
        "[[1, 2], [1]]",
      ],
    ],
  },
  // Its key is text; generated code's `rt.storageLoad` and `rt.storageDefault` give a copy of their own.
  storageLoad: {
    programs: [
      [
        'let x = [7, 8]\nsay load("k", default: x) + [x.removeFirst()], instant',
        left({ x: list(8) }),
        "[7, 8, 7]",
      ],
      [
        'let x = dict { a: 7, b: 8 }\nsay (load("k", default: x))[["a"][x.remove("a") - 7]], instant',
        left({ x: dict(["b", 8]) }),
        "7",
      ],
    ],
  },
  // Both images match; they are given in path order (V30 §41).
  tagQuery: {
    programs: [
      [
        'let tags = ["hall", "garden"]\nsay findImages(any: tags, where: "punishment" > tags.removeFirst().length - 4), instant',
        left({ tags: list("garden") }),
        '["garden.jpg", "hall.jpg"]',
      ],
      [
        'let tags = ["hall", "garden"]\nsay findImages(any: tags, none: [tags.removeFirst() + "s"]), instant',
        left({ tags: list("garden") }),
        '["garden.jpg", "hall.jpg"]',
      ],
    ],
  },
};

const INSTRUCTIONS: Readonly<Record<string, Row>> = {
  callFunction: {
    programs: [
      [
        "function f(a, b) {\n  say a, instant\n  say b, instant\n}\nlet x = [1, 2]\nf(x, x.removeFirst())",
        left({ x: list(2) }),
        "[1, 2]",
        "1",
      ],
    ],
  },
  // The value before the key (V30 §25).
  storageWrite: {
    programs: [
      [
        'let x = [1, 2]\nsave x as "${x.removeFirst()}"\nsay load("1", default: [0]), instant',
        left({ x: list(2) }, { storage: { "1": list(1, 2) } }),
        "[1, 2]",
      ],
    ],
  },
};

/** Each row's programs, by its kind. */
const WITNESSES = [...Object.entries(EXPRESSIONS), ...Object.entries(INSTRUCTIONS)].map(
  ([kind, row]): readonly [string, readonly Program[]] => [
    kind,
    [...(row.programs ?? []), ...(row.path ?? [])],
  ],
);

test("each operand witness says on generated code what V30 gives it, and ends at its exit or its stated fault", async (t) => {
  const wrong: string[] = [];
  const compared = new Compared(
    WITNESSES.flatMap(([kind, programs]) =>
      programs.map((program) => [program, `${kind}: ${program[0]}`] as const),
    ),
  );
  for (const [kind, programs] of WITNESSES)
    for (const program of programs) {
      const [body, stores, ...said] = program;
      const source = `${body}\nexit`;
      const plan = compileProject([{ path: "main.tease", source }], OPTIONS).plan;
      if (plan === null) {
        wrong.push(`${kind}: ${body}: no plan`);
        continue;
      }
      const trace = playTrace({
        build: await loadPlay(plan, generateJavaScript(plan)),
        fresh: { seed: 7 },
        operations: [{ kind: "run" }],
        host: HOST,
      });
      const ending = said.at(-1);
      const lines =
        typeof ending === "object"
          ? [...says(...said.slice(0, -1).map(String)), ending]
          : [...says(...said.map(String)), closing()];
      const message = wrongTrace(trace, { "main.tease": source }, lines, {
        way: "plain",
        ...stores,
      });
      if (message !== null) wrong.push(`${kind}: ${body}: ${message}`);
      compared.add(program);
    }
  t.diagnostic(`plays: ${WITNESSES.reduce((count, [, programs]) => count + programs.length, 0)}`);
  assert.deepEqual(wrong, []);
  // Each declared witness was played, once.
  assert.equal(compared.wrong(), null);
});
