import assert from "node:assert/strict";
import baseTest from "node:test";

import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import { freshPlay } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SEED = { seed: 5 } as const;

/**
 * V8 refuses an array past 134,217,728 elements and a `Set` or `Map` past 16,777,216 entries, which take seconds and
 * gigabytes to reach. Each case makes the native that its operation grows with fail the same way past `CAP` instead.
 */
const CAP = 1_000;

type GrowingNative = "push" | "concat" | "Array.from" | "Set.add" | "Map.set";

/** Makes `native` fail as V8 does past its limit, past `CAP` instead, until the returned function restores it. */
function failPastCap(native: GrowingNative): () => void {
  switch (native) {
    case "push": {
      const push = Array.prototype.push;
      return replace(Array.prototype, "push", function (this: unknown[], ...items: unknown[]) {
        if (this.length + items.length > CAP) throw new RangeError("Invalid array length");
        return push.call(this, ...items);
      });
    }
    case "concat": {
      const concat = Array.prototype.concat;
      return replace(Array.prototype, "concat", function (this: unknown[], ...parts: unknown[]) {
        const joined = concat.call(this, ...parts);
        if (joined.length > CAP) throw new RangeError("Invalid array length");
        return joined;
      });
    }
    case "Array.from": {
      const from = Array.from;
      // EVIDENCE: test: `split("")` calls `Array.from` with one iterable, which this replacement passes on.
      return replace(Array, "from", ((source: Iterable<unknown>) => {
        const made = from(source);
        if (made.length > CAP) throw new RangeError("Invalid array length");
        return made;
      }) as typeof Array.from);
    }
    case "Set.add": {
      const add = Set.prototype.add;
      return replace(Set.prototype, "add", function (this: Set<unknown>, value: unknown) {
        if (!this.has(value) && this.size >= CAP) throw new RangeError("Set maximum size exceeded");
        return add.call(this, value);
      });
    }
    case "Map.set": {
      const set = Map.prototype.set;
      return replace(
        Map.prototype,
        "set",
        function (this: Map<unknown, unknown>, key: unknown, value: unknown) {
          if (!this.has(key) && this.size >= CAP) throw new RangeError("Map maximum size exceeded");
          return set.call(this, key, value);
        },
      );
    }
  }
}

/** Replaces a method; `node:test` mocks no method of `Array.prototype`, which is an array. */
function replace<T extends object, K extends keyof T>(
  object: T,
  name: K,
  method: T[K],
): () => void {
  const original = Object.getOwnPropertyDescriptor(object, name)!;
  Object.defineProperty(object, name, { ...original, value: method });
  return () => Object.defineProperty(object, name, original);
}

const CASES: readonly (readonly [GrowingNative, string, number])[] = [
  ["push", "let xs = [1]\nrepeat 11 {\n  xs = xs + xs\n}\nexit", 3],
  ["push", "let xs = [1]\nrepeat 11 {\n  xs += xs\n}\nexit", 3],
  ["push", "let xs = [1]\nrepeat 11 {\n  xs.addAll(xs)\n}\nexit", 3],
  ["concat", "let xs = (1..=600).toList()\nlet ys = xs + xs\nexit", 2],
  ["Array.from", 'let text = "x".repeat(1500)\nlet parts = text.split("")\nexit', 2],
  ["push", 'let text = ",".repeat(1500)\nlet parts = text.split(",")\nexit', 2],
  [
    "push",
    'let text = "[" + "0,".repeat(1500) + "0]"\nlet read = fromJson(text, default: null)\nexit',
    2,
  ],
  [
    "Map.set",
    'let keys = (1..=1500).toList()\nlet text = "{\\"k" + keys.join("\\": 0, \\"k") + "\\": 0}"\nlet read = fromJson(text, default: null)\nexit',
    3,
  ],
  ["Set.add", "let xs = (1..=1500).toList()\nlet members = xs.toSet()\nexit", 2],
  [
    "Set.add",
    "let xs = (1..=800).toList()\nlet ys = (801..=1600).toList()\nlet both = xs.union(ys)\nexit",
    3,
  ],
];

test("a list, set, or dict that grows past what V8 holds fails with TSR088, and the session stays usable", async () => {
  for (const [native, source, line] of CASES) {
    const { session, restore } = await freshPlay(source, SEED);
    const uncap = failPastCap(native);
    try {
      session.run();
    } finally {
      uncap();
    }
    const failure = session.view().failure;
    assert.deepEqual(
      [failure?.code, failure === null ? null : failure.span.start.line + 1, failure?.message],
      [
        "TSR088",
        line,
        "Collection too large: this line would make a list, set, or dict larger than this browser can hold. Build a smaller one.",
      ],
      source,
    );
    assert.deepEqual(restore(session.exportSave()).view().failure, failure);
  }
});

/*
 * A list holds at most 1,000,000 elements, a set 1,000,000 members, and a dict 1,000,000 keys, and an operation that
 * would make one longer is runtime error `TSR088` (owner decision, 2026-10-17). Each case makes a collection of exactly
 * the limit through an operation, says its length, and makes it one longer through the same operation.
 */

const list = (operation: string, length: string): string =>
  `List too long: ${operation} would make a list of ${length} elements, but a list can hold at most 1,000,000. Build a shorter list.`;
const set = (operation: string, length: string): string =>
  `Set too long: ${operation} would make a set of ${length} members, but a set can hold at most 1,000,000. Build a shorter set.`;
const dict = (operation: string, length: string): string =>
  `Dict too long: ${operation} would make a dict of ${length} keys, but a dict can hold at most 1,000,000. Build a shorter dict.`;

const jsonKeys = (count: number): string =>
  `let keys = (1..=${count}).toList()\nlet text = "{\\"k" + keys.join("\\": 0, \\"k") + "\\": 0}"`;

function ranUntilFailure(
  session: GeneratedRuntimeSession,
  source: string,
): [string[], [string, string, string] | null] {
  const said = session.run().events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const failure = session.view().failure;
  return [
    said,
    failure === null
      ? null
      : [
          failure.code,
          failure.message,
          source.slice(failure.span.start.offset, failure.span.end.offset),
        ],
  ];
}

const LIMIT_CASES: readonly (readonly [
  string,
  readonly string[],
  string,
  string,
  warnings?: readonly string[],
])[] = [
  [
    "let half = (1..=500000).toList()\nlet xs = half + half\nsay xs.length\nlet ys = xs + [0]",
    ["1000000"],
    list("joining with +", "1,000,001"),
    "xs + [0]",
  ],
  [
    "let xs = (1..=500000).toList()\nxs += xs\nsay xs.length\nxs += [0]",
    ["1000000"],
    list("joining with +", "1,000,001"),
    "xs += [0]",
  ],
  [
    "let xs = (1..=999999).toList()\nxs.add(0)\nsay xs.length\nxs.add(0)",
    ["1000000"],
    list("add(...)", "1,000,001"),
    "xs.add(0)",
  ],
  [
    "let xs = (1..=999998).toList()\nxs.addAll([0, 0])\nsay xs.length\nxs.addAll(xs)",
    ["1000000"],
    list("addAll(...)", "2,000,000"),
    "xs.addAll(xs)",
  ],
  // A character of two UTF-16 code units is one part.
  [
    'let text = "\u{1F600}".repeat(1000000)\nsay text.split("").length\nlet parts = (text + "x").split("")',
    ["1000000"],
    list("split(...)", "1,000,001"),
    '(text + "x").split("")',
  ],
  [
    'let text = ",".repeat(999999)\nsay text.split(",").length\nlet parts = (text + ",").split(",")',
    ["1000000"],
    list("split(...)", "1,000,001"),
    '(text + ",").split(",")',
  ],
  // Text that is not JSON gives the default, however long its arrays are.
  [
    'let text = "[" + "0,".repeat(999999) + "0]"\nsay fromJson(text, default: null).length\nsay fromJson(text + "]", default: "not JSON")\nlet read = fromJson("[0," + text.substring(1), default: null)',
    ["1000000", "not JSON"],
    list("fromJson(...)", "1,000,001"),
    'fromJson("[0," + text.substring(1), default: null)',
    ["TSV043", "TSV043"],
  ],
  // The pure conversion's refusal, at the call's span and not its default; the row above reads exactly the limit.
  [
    'let text = "[" + "0,".repeat(999999) + "0]"\nlet read = fromJson("[0," + text.substring(1), default: null, files: false)',
    [],
    list("fromJson(...)", "1,000,001"),
    'fromJson("[0," + text.substring(1), default: null, files: false)',
  ],
  [
    "let low = (1..=600000).toList()\nlet xs = low.union((400001..=1000000).toList())\nsay xs.length\nlet ys = xs.union([0])",
    ["1000000"],
    list("union(...)", "1,000,001"),
    "xs.union([0])",
  ],
  // Adding a member the set has already makes it no longer.
  [
    "let members = (1..=999999).toList().toSet()\nmembers.add(0)\nmembers.add(5)\nsay members.length\nmembers.add(-1)",
    ["1000000"],
    set("add(...)", "1,000,001"),
    "members.add(-1)",
  ],
  [
    "let members = (1..=1000000).toList().toSet()\nsay members.length\nlet more = members.union([0, -1])",
    ["1000000"],
    set("union(...)", "1,000,002"),
    "members.union([0, -1])",
  ],
  // Assigning to a key the dict has already makes it no longer.
  [
    `${jsonKeys(999999)}\nlet scores = fromJson(text, default: null)\nscores["new"] = 1\nscores["k5"] = 2\nsay scores.length\nscores["other"] = 1`,
    ["1000000"],
    dict("assigning to a new key", "1,000,001"),
    'scores["other"]',
    // #6398: each literal key gets a list-index warning beside the receiver checks.
    Array<string>(11).fill("TSV043"),
  ],
  // A repeated key keeps its first position, so it makes the dict no longer.
  [
    `${jsonKeys(1000000)}\nsay fromJson(text.substring(0, text.length - 1) + ", \\"k1\\": 1}", default: null).length\nlet read = fromJson("{\\"k0\\": 0, " + text.substring(1), default: null)`,
    ["1000000"],
    dict("fromJson(...)", "1,000,001"),
    'fromJson("{\\"k0\\": 0, " + text.substring(1), default: null)',
    ["TSV043", "TSV043"],
  ],
];

test("each operation makes a list, set, or dict of exactly the limit and refuses one longer with TSR088", async () => {
  for (const [lines, said, message, marked, warnings = []] of LIMIT_CASES) {
    const source = `${lines}\nexit`;
    const { session } = await freshPlay(source, { ...SEED, warnings });
    assert.deepEqual(ranUntilFailure(session, source), [said, ["TSR088", message, marked]], source);
  }
});

test("a host's list longer than the limit keeps working until something would make it longer", async () => {
  const source = [
    "let xs = hostList",
    "xs.addAll([])",
    "xs += []",
    "let copy = xs + []",
    "say copy.length",
    "say xs.union([]).length",
    "xs.add(0)",
    "exit",
  ].join("\n");
  const items = Array.from({ length: 1_000_001 }, (_, index) => index);
  const { session } = await freshPlay(source, {
    ...SEED,
    globals: { hostList: { kind: "list", items } },
  });
  assert.deepEqual(ranUntilFailure(session, source), [
    ["1000001", "1000001"],
    ["TSR088", list("add(...)", "1,000,002"), "xs.add(0)"],
  ]);
});
