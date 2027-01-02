import assert from "node:assert/strict";
import type { ExpressionPlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest, lastFailure } from "../../helpers/expected-play/expected-play.js";
import { field, global, matched, slot, Written, type Root } from "./written.js";

// The store entries in hand-written generated code, checked against `expected/stores.json`: prepared references, stores
// through one, the notice before a variable's store, and joins in place; what a program stored shows in a `say` or in
// `hostValue`. A play with an author function plays the compiler's output (`Written.compiled`): the production session
// runs no callee's place in main's region.

const test = expectedTest(import.meta.url);

const OBJECT = (names: string[]) => ({ names });

/** Host values. */
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});
const object = (
  properties: Record<string, SerializableRuntimeValue> = {},
): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});
const dict = (): SerializableRuntimeValue => ({ kind: "dict", entries: [] });

/** `o.x = hostValue` through a prepared reference, written by hand. */
function preparedPropertyStore(): Written & { body: string[] } {
  const w = new Written("let o = { x: 1 }\no.x = hostValue\nsay o, instant\nexit", {
    warnings: ["TSV041"],
  });
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const { index, instruction: assigned } = w.at("assign");
  assert.ok(assigned.typeCheck !== undefined);
  const body = [
    `a.bindings.set("o", rt.object(${w.K(OBJECT(["x"]))}, 0, [1]));`,
    ...w.prepare("h", 0, field("o")),
    `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
    `const v = ${w.hostValue("assign")};`,
    `rt.typeCheck(${w.K(assigned.typeCheck)}, ${w.place(index, assigned.value)}, v);`,
    `rt.storeProperty(${store.K}, ${store.P}, h, v);`,
    "rt.release(h);",
    "if (rt.pending !== 0) throw new Error('pending');",
    w.say(0, 'a.bindings.get("o")'),
    w.exit(),
  ];
  return Object.assign(w, { body });
}

test("a property store through a prepared reference stores a copy, as today's", async () => {
  const w = preparedPropertyStore();
  assert.equal(matched(await w.compare(w.body, 2)), "halted");
});

test("a property store through a prepared reference that does not fit fails, as today's", async () => {
  const w = preparedPropertyStore();
  assert.equal(matched(await w.compare(w.body, "text")), "failed");
});

/** `hostValue.x = hostValue`, written by hand. */
function globalPropertyStore(): Written & { body: string[] } {
  const w = new Written("hostValue.x = hostValue\nexit", { warnings: ["TSV043"] });
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const body = [
    ...w.prepare("h", 0, global("hostValue")),
    `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
    `rt.storeProperty(${store.K}, ${store.P}, h, ${w.hostValue("assign")});`,
    "rt.release(h);",
    w.exit(),
  ];
  return Object.assign(w, { body });
}

test("a property store into a global's value that has no such property fails and adds nothing (V30 §15)", async () => {
  const w = globalPropertyStore();
  assert.equal(lastFailure(await w.compare(w.body, object({ y: 1 })))?.code, "TSR017");
});

test("a property store into a global's value stores a copy of the value it reads, itself included", async () => {
  const w = globalPropertyStore();
  const { body } = w;
  assert.equal(matched(await w.compare(body, object({ x: 1 }))), "halted");
  // TSR003 at the target, for the listed receivers that cannot take a property store
  for (const value of [5, "text", null, list(), set(), dict()])
    assert.equal(matched(await w.compare(body, value)), "failed");
  // the global the host did not supply: today's TSR006 at the root's read
  assert.equal(matched(await w.compare(body)), "failed");
});

test("a property store that must find its property fails before it changes anything, as today's", async () => {
  // The type core asks for the check where a store's receiver may lack the property; the flag is the plan's, set here.
  const w = new Written("let o = hostValue\no.n = 1\nsay o, instant\nexit", {
    change: (plan) => ({
      ...plan,
      instructions: plan.instructions.map((instruction) =>
        instruction.kind === "assign"
          ? { ...instruction, requireExisting: true as const }
          : instruction,
      ),
    }),
    warnings: ["TSV043"],
  });
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  assert.match(JSON.stringify(w.constants.at(-1)), /"requireExisting":true/);
  const body = [
    `a.bindings.set("o", rt.copy(${w.hostValue("declareBinding")}));`,
    ...w.prepare("h", 0, field("o")),
    `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
    `rt.storeProperty(${store.K}, ${store.P}, h, 1);`,
    "rt.release(h);",
    w.say(0, 'a.bindings.get("o")'),
    w.exit(),
  ];
  assert.equal(matched(await w.compare(body, object({ n: 2 }))), "halted");
  for (const value of [object(), object({ m: 2 }), 5, "text"])
    assert.equal(matched(await w.compare(body, value)), "failed");
});

test("an index store into a list or a dict checks its target and key as today's, and stores a copy", async () => {
  const cases: [string, string[], [SerializableRuntimeValue, string][]][] = [
    [
      "let xs = [1, 2]\nxs[hostValue] = 5\nsay xs, instant\nexit",
      ["TSV043"],
      [
        [0, "halted"],
        [1, "halted"],
        [2, "failed"],
        [-1, "failed"],
        [1.5, "failed"],
        ["1", "failed"],
        [null, "failed"],
      ],
    ],
    [
      "let xs = dict{ a: 1, b: 2 }\nxs[hostValue] = 5\nsay xs, instant\nexit",
      ["TSV043"],
      [
        ["a", "halted"],
        ["c", "halted"],
        [3, "failed"],
        [null, "failed"],
      ],
    ],
  ];
  for (const [source, warnings, values] of cases) {
    const w = new Written(source, { warnings });
    const validate = w.target("validateAssignmentTarget");
    const store = w.target("assign");
    const isDict = source.includes("dict");
    const body = [
      isDict
        ? `a.bindings.set("xs", rt.dict(null, 0, ["a", 1, "b", 2]));`
        : `a.bindings.set("xs", [1, 2]);`,
      ...w.prepare("h", 0, field("xs")),
      `const k = ${w.hostValue("storeTemporary")};`,
      `rt.validateTarget(${validate.K}, ${validate.P}, h, k);`,
      `rt.storeIndex(${store.K}, ${store.P}, h, k, 5);`,
      "rt.release(h);",
      w.say(0, 'a.bindings.get("xs")'),
      w.exit(),
    ];
    for (const [value, expected] of values)
      assert.equal(matched(await w.compare(body, value)), expected);
  }
});

test("a store keeps a copy of its value, and its target is checked before the value is evaluated", async () => {
  {
    const w = new Written(
      "let xs = [1]\nlet o = { x: [0] }\nlet ys = [[0]]\no.x = xs\nys[0] = xs\nxs += [2]\nsay o, instant\nsay ys, instant\nexit",
    );
    const property = w.target("assign", 0);
    const element = w.target("assign", 1);
    const join = w.at("assign", 2);
    const body = [
      'a.bindings.set("xs", [1]);',
      `a.bindings.set("o", rt.object(${w.K(OBJECT(["x"]))}, 0, [[0]]));`,
      'a.bindings.set("ys", [[0]]);',
      ...w.prepare("h", 0, field("o")),
      `rt.storeProperty(${property.K}, ${property.P}, h, a.bindings.get("xs"));`,
      "rt.release(h);",
      ...w.prepare("g", 1, field("ys")),
      `rt.storeIndex(${element.K}, ${element.P}, g, 0, a.bindings.get("xs"));`,
      "rt.release(g);",
      `if (!rt.appendField(${w.K({ typeCheck: null, name: "xs" })}, ${w.place(join.index, join.instruction.value)}, a, a.bindings.get("xs"), [2])) throw new Error("no join in place");`,
      w.say(0, 'a.bindings.get("o")'),
      w.say(1, 'a.bindings.get("ys")'),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  for (const source of [
    "hostValue.x = hostValue.missing\nexit",
    "hostValue[0] = hostValue.missing\nexit",
  ]) {
    // a number has neither: the target's check fails first, not the value's read
    const w = new Written(source, { warnings: ["TSV043", "TSV043"] });
    const validate = w.target("validateAssignmentTarget");
    const store = w.target("assign");
    const { index, instruction } = w.at("assign");
    const value = instruction.value;
    assert.ok(value.kind === "property");
    const property = source.includes("[0]");
    const body = [
      ...w.prepare("h", 0, global("hostValue")),
      ...(property ? ["const k = 0;"] : []),
      `rt.validateTarget(${validate.K}, ${validate.P}, h${property ? ", k" : ""});`,
      `const v = rt.property(${w.K({ name: "missing", object: w.facts(index, value.object) })}, ${w.place(index, value)}, ${w.host(index, value.object)});`,
      property
        ? `rt.storeIndex(${store.K}, ${store.P}, h, k, v);`
        : `rt.storeProperty(${store.K}, ${store.P}, h, v);`,
      "rt.release(h);",
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body, 5)), "failed");
  }
});

test("an index store into what is no list or dict fails as today's, a set by its own rule", async () => {
  const w = new Written("hostValue[0] = 1\nexit", { warnings: ["TSV043"] });
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const body = [
    ...w.prepare("h", 0, global("hostValue")),
    "const k = 0;",
    `rt.validateTarget(${validate.K}, ${validate.P}, h, k);`,
    `rt.storeIndex(${store.K}, ${store.P}, h, k, 1);`,
    "rt.release(h);",
    w.exit(),
  ];
  assert.equal(matched(await w.compare(body, list(0))), "halted");
  for (const value of [5, "text", set(0), object(), dict(), list()])
    assert.equal(matched(await w.compare(body, value)), "failed");
});

/** A store into `hostValue` along a prepared path of `source`, written by hand. */
function walkedStore(source: string, warnings: string[]): Written & { body: string[] } {
  const w = new Written(source, { warnings });
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const keys = source.startsWith("hostValue[1]") ? ["1"] : [];
  const body = [
    ...w.prepare("h", 0, global("hostValue"), keys),
    ...(source.includes("b[0]")
      ? [
          `rt.validateTarget(${validate.K}, ${validate.P}, h, 0);`,
          `rt.storeIndex(${store.K}, ${store.P}, h, 0, 2);`,
        ]
      : [
          `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
          `rt.storeProperty(${store.K}, ${store.P}, h, 2);`,
        ]),
    "rt.release(h);",
    w.exit(),
  ];
  return Object.assign(w, { body });
}

/** Seeds whose first draws differ: a small seed's first xorshift step is small, so it draws index 0. */
const SEEDS = [20260713, 123456789, 987654321];

test("a prepared path walks its steps as today's: properties, indexes, a list's first, last and random, a set's copy", async () => {
  const xs = [1, 2, 3].map((x) => object({ x }));
  const cases: [string, string[], [SerializableRuntimeValue, string][]][] = [
    [
      "hostValue.a.b[0] = 2\nexit",
      ["TSV043", "TSV043", "TSV043"],
      [
        [object({ a: object({ b: list(1) }) }), "halted"],
        [object(), "failed"],
        [object({ a: 5 }), "failed"],
        [object({ a: dict() }), "failed"],
      ],
    ],
    [
      "hostValue[1].x = 2\nexit",
      ["TSV043", "TSV043"],
      [
        [list(), "failed"],
        [dict(), "failed"],
        [set(), "failed"],
        [5, "failed"],
      ],
    ],
    ...["first", "last", "random()"].map(
      (element): [string, string[], [SerializableRuntimeValue, string][]] => [
        `hostValue.${element}.x = 2\nexit`,
        ["TSV043", "TSV043"],
        [
          [list(...xs), "halted"],
          [set(...xs), "halted"],
          [list(), "failed"],
          [set(), "failed"],
        ],
      ],
    ),
  ];
  for (const [source, warnings, values] of cases) {
    const w = walkedStore(source, warnings);
    for (const seed of SEEDS)
      for (const [value, expected] of values)
        assert.equal(matched(await w.compare(w.body, value, seed)), expected);
  }
});

test("a prepared path's property store into an element that has no such property fails and adds nothing (V30 §15)", async () => {
  const w = walkedStore("hostValue[1].x = 2\nexit", ["TSV043", "TSV043"]);
  assert.equal(lastFailure(await w.compare(w.body, list(object(), object())))?.code, "TSR017");
});

// The plays below run the compiler's output: their author functions are callees, which the production session runs as
// regions of their own, so a hand-written body in main's region cannot call them. Each names the entries its claim is
// about, which the output must call.

/** The entries a caller's store through its pending reference, after a callee's own store, calls. */
const CALLER_STORE = ["prepareField", "validateTarget", "storeIndex", "call", "release"];

test("a caller's pending reference is used where its path leads after a callee's store replaced its root or a value on its path", async () => {
  // The caller's store lands in what the variable, or the value the callee stored, holds then (V30 §5); a store
  // elsewhere leaves the path as it was.
  const sources: [string, string[]][] = [
    // The variable at the reference's root, and another variable's store
    [
      "let xs = [1]\nfunction f {\n    xs = [7]\n    return 5\n}\nxs[0] = f()\nsay xs, instant\nexit",
      [],
    ],
    [
      "let xs = [1]\nlet ys = [1]\nfunction f {\n    ys = [7]\n    return 5\n}\nxs[0] = f()\nsay xs, instant\nexit",
      [],
    ],
    // The property on its path, and a sibling property
    ...["x", "y"].map((property): [string, string[]] => [
      `let o = { x: [1], y: [1] }\nfunction f {\n    o.${property} = [8]\n    return 2\n}\no.x[0] = f()\nsay o, instant\nexit`,
      ["prepareProperty", "storeProperty"],
    ]),
    // The element on its path, and a sibling element
    ...[0, 1].map((element): [string, string[]] => [
      `let xs = [[1], [1]]\nfunction f {\n    xs[${element}] = [8]\n    return 2\n}\nxs[0][0] = f()\nsay xs, instant\nexit`,
      ["prepareIndex"],
    ]),
    // The dict value on its path, and another key's
    ...["k", "j"].map((key): [string, string[]] => [
      `let d = dict{ k: [1], j: [1] }\nfunction f {\n    d["${key}"] = [8]\n    return 2\n}\nd["k"][0] = f()\nsay d, instant\nexit`,
      ["prepareIndex"],
    ]),
    // A join in place into the variable at the reference's root
    [
      "let xs = [1]\nfunction f {\n    xs += [2]\n    return 0\n}\nxs[0] = f()\nsay xs, instant\nexit",
      ["appendField"],
    ],
  ];
  for (const [source, entries] of sources)
    assert.equal(
      matched(await new Written(source).compiled([...CALLER_STORE, ...entries])),
      "halted",
    );
});

test("a path that extends an earlier prepared reference walks it from its variable after the call that ran in between", async () => {
  // `o.a` is prepared before `key()` runs; the target extends that reference after it, so a call that replaces `o.a`
  // has the store change the new list, and one that does not leaves it leading into `o.a` as it was.
  for (const inner of ["o.a = [[1]]", "o.b = 1"]) {
    const w = new Written(
      `let o = hostValue\nfunction key {\n    ${inner}\n    return 0\n}\no.a[key()][0] = 4\nsay o, instant\nexit`,
      { warnings: ["TSV043", "TSV043", "TSV043", "TSV043"] },
    );
    // `prepareFrom` is the extension the title is about.
    const entries = [
      "prepareField",
      "prepareProperty",
      "prepareFrom",
      "prepareIndex",
      "validateTarget",
      "storeIndex",
      "storeProperty",
      "call",
      "release",
    ];
    assert.equal(matched(await w.compiled(entries, object({ a: list(list(0)), b: 0 }))), "halted");
    // A key the earlier reference's list does not have fails at the extending step, and so does a receiver that is no
    // list, named by the earlier reference, unless the call gave `o.a` a list that has the key.
    const bad = inner === "o.b = 1" ? "failed" : "halted";
    assert.equal(matched(await w.compiled(entries, object({ a: list(), b: 0 }))), bad);
    assert.equal(matched(await w.compiled(entries, object({ a: 5, b: 0 }))), bad);
  }
});

test("a caller's pending reference rooted at a global is used in the value an assignment to the global gave it", async () => {
  const w = new Written(
    "global g = [1]\nfunction f {\n    g = [7]\n    return 5\n}\ng[0] = f()\nsay g, instant\nexit",
  );
  const entries = [
    "declareGlobal",
    "assignGlobal",
    "prepareGlobal",
    "validateTarget",
    "storeIndex",
    "call",
    "release",
  ];
  assert.equal(matched(await w.compiled(entries)), "halted");
});

test("a join in place appends copies to the list a variable holds, itself included, and gives way to the join otherwise", async () => {
  {
    const w = new Written("let xs = [1]\nxs += [2]\nxs += xs\nsay xs, instant\nexit");
    const join = (n: number, right: string) => {
      const { index, instruction } = w.at("assign", n);
      return [
        `{ const l = a.bindings.get("xs"); const r = ${right};`,
        `  if (!rt.appendField(${w.K({ typeCheck: null, name: "xs" })}, ${w.place(index, instruction.value)}, a, l, r)) throw new Error("no join in place"); }`,
      ];
    };
    const body = [
      'a.bindings.set("xs", [1]);',
      ...join(0, "[2]"),
      ...join(1, 'a.bindings.get("xs")'),
      w.say(0, 'a.bindings.get("xs")'),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  {
    // a typed list: an added list of its type joins in place, another value gives way to the join and its check
    const w = new Written("let xs: list[integer] = [1]\nxs += hostValue\nsay xs, instant\nexit", {
      warnings: ["TSV041", "TSV043"],
    });
    const { index, instruction } = w.at("assign");
    assert.ok(instruction.value.kind === "binary" && instruction.typeCheck !== undefined);
    const binary = w.K({
      operator: "+",
      left: w.facts(index, instruction.value.left),
      right: w.facts(index, instruction.value.right),
    });
    const body = [
      'a.bindings.set("xs", [1]);',
      `const l = a.bindings.get("xs"); const r = ${w.host(index, instruction.value.right)};`,
      `if (!rt.appendField(${w.K({ typeCheck: instruction.typeCheck, name: "xs" })}, ${w.place(index, instruction.value)}, a, l, r)) {`,
      `  const v = rt.binary(${binary}, ${w.place(index, instruction.value)}, l, r);`,
      `  rt.typeCheck(${w.K(instruction.typeCheck)}, ${w.place(index, instruction.value)}, v);`,
      '  a.bindings.set("xs", v);',
      "}",
      w.say(0, 'a.bindings.get("xs")'),
      w.exit(),
    ];
    const values: [SerializableRuntimeValue, string][] = [
      [list(2, 3), "halted"],
      [list(), "halted"],
      [list("a"), "failed"],
      [list(1.5), "failed"],
      [5, "failed"],
      ["text", "failed"],
    ];
    for (const [value, expected] of values)
      assert.equal(matched(await w.compare(body, value)), expected);
  }
  {
    // a variable that holds no list: the join gives way, and the binary operator joins the texts
    const w = new Written('let s = "a"\ns += "b"\nsay s, instant\nexit');
    const { index, instruction } = w.at("assign");
    assert.ok(instruction.value.kind === "binary");
    const binary = w.K({
      operator: "+",
      left: w.facts(index, instruction.value.left),
      right: w.facts(index, instruction.value.right),
    });
    const body = [
      'a.bindings.set("s", "a");',
      `const l = a.bindings.get("s"); const r = "b";`,
      `if (rt.appendField(${w.K({ typeCheck: null, name: "s" })}, ${w.place(index, instruction.value)}, a, l, r)) throw new Error("joined in place");`,
      `a.bindings.set("s", rt.binary(${binary}, ${w.place(index, instruction.value)}, l, r));`,
      w.say(0, 'a.bindings.get("s")'),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
});

test("a join in place copies the added lists, gives way when the variable does not hold the left operand, and checks the joined length", async () => {
  {
    // the added list's items are copies: a later change of the list they came from does not reach them
    const w = new Written(
      "let ys = [[1]]\nlet xs = [[0]]\nxs += ys\nys[0][0] = 6\nsay xs, instant\nexit",
    );
    const join = w.at("assign", 0);
    const element = w.target("assign", 1);
    const body = [
      'a.bindings.set("ys", [[1]]);',
      'a.bindings.set("xs", [[0]]);',
      `if (!rt.appendField(${w.K({ typeCheck: null, name: "xs" })}, ${w.place(join.index, join.instruction.value)}, a, a.bindings.get("xs"), a.bindings.get("ys"))) throw new Error("no join in place");`,
      ...w.prepare("g", 0, field("ys"), ["0"]),
      `rt.storeIndex(${element.K}, ${element.P}, g, 0, 6);`,
      "rt.release(g);",
      w.say(0, 'a.bindings.get("xs")'),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  {
    // `xs = ys + [2]` is a join of another variable's list: no join in place into `xs`
    const w = new Written(
      "let xs = [1]\nlet ys = [5]\nxs = ys + [2]\nsay xs, instant\nsay ys, instant\nexit",
    );
    const { index, instruction } = w.at("assign");
    assert.ok(instruction.value.kind === "binary");
    const binary = w.K({
      operator: "+",
      left: w.facts(index, instruction.value.left),
      right: w.facts(index, instruction.value.right),
    });
    const body = [
      'a.bindings.set("xs", [1]);',
      'a.bindings.set("ys", [5]);',
      'const l = a.bindings.get("ys"); const r = [2];',
      `if (!rt.appendField(${w.K({ typeCheck: null, name: "xs" })}, ${w.place(index, instruction.value)}, a, l, r))`,
      `  a.bindings.set("xs", rt.binary(${binary}, ${w.place(index, instruction.value)}, l, r));`,
      w.say(0, 'a.bindings.get("xs")'),
      w.say(1, 'a.bindings.get("ys")'),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  {
    // past the longest list's length and the limit (1,000,000), the join fails at the join's place; up to it, it appends
    const w = new Written("let xs = hostValue\nxs += xs\nsay xs.length, instant\nexit", {
      warnings: ["TSV043", "TSV043", "TSV043"],
    });
    const { index, instruction } = w.at("assign");
    const say = w.at("say");
    assert.ok(say.instruction.value.kind === "property");
    const body = [
      `a.bindings.set("xs", rt.copy(${w.hostValue("declareBinding")}));`,
      'const l = a.bindings.get("xs");',
      `if (!rt.appendField(${w.K({ typeCheck: null, name: "xs" })}, ${w.place(index, instruction.value)}, a, l, l)) throw new Error("no join in place");`,
      w.say(
        0,
        `rt.property(${w.K({ name: "length", object: w.facts(say.index, say.instruction.value.object) })}, ${w.place(say.index, say.instruction.value)}, a.bindings.get("xs"))`,
      ),
      w.exit(),
    ];
    const zeros = (length: number): SerializableRuntimeValue => ({
      kind: "list",
      items: Array.from({ length }, () => 0),
    });
    assert.equal(matched(await w.compare(body, zeros(500_000))), "halted");
    assert.equal(matched(await w.compare(body, zeros(500_001))), "failed");
  }
});

test("a join in place into a slot, a property, a list's element and a dict's value appends to the list held there", async () => {
  {
    const w = new Written(
      "if true {\n    let ys = [1]\n    ys += [2]\n    say ys, instant\n}\nexit",
    );
    const { index, instruction } = w.at("assign");
    const body = [
      "let ys = [1];",
      `if (!rt.appendSlot(${w.K({ typeCheck: null, slot: 0 })}, ${w.place(index, instruction.value)}, ys, [2])) throw new Error("no join in place");`,
      w.say(0, "ys"),
      w.exit(),
    ];
    assert.equal(matched(await w.compare(body)), "halted");
  }
  const cases: [string, "property" | "list" | "dict", number | string | null][] = [
    ["let o = { items: [1] }\no.items += hostValue\nsay o, instant\nexit", "property", null],
    ["let o = [[1], [2]]\no[1] += hostValue\nsay o, instant\nexit", "list", 1],
    ['let o = dict{ k: [1] }\no["k"] += hostValue\nsay o, instant\nexit', "dict", "k"],
  ];
  for (const [source, initial, element] of cases) {
    const w = new Written(source, { warnings: ["TSV041", "TSV043"] });
    const { index, instruction } = w.at("assign");
    const { target } = instruction;
    assert.ok(instruction.value.kind === "binary" && target.kind !== "identifier");
    const store = w.target("assign");
    const value = w.place(index, instruction.value);
    const object = w.place(index, target.object);
    const binary = w.K({
      operator: "+",
      left: w.facts(index, instruction.value.left),
      right: w.facts(index, instruction.value.right),
    });
    const made =
      initial === "property"
        ? `rt.object(${w.K(OBJECT(["items"]))}, 0, [[1]])`
        : initial === "list"
          ? "[[1], [2]]"
          : 'rt.dict(null, 0, ["k", [1]])';
    const selector = target.kind === "index" ? target.index : target.object;
    const appendCall =
      element === null
        ? `rt.appendProperty(${w.K({ typeCheck: null, property: "items", object })}, ${value}, h, l, r)`
        : `rt.appendIndex(${w.K({ typeCheck: null, index: w.indexFacts(index, selector), object })}, ${value}, h, k, l, r)`;
    const left = instruction.value.left;
    const body = [
      `a.bindings.set("o", ${made});`,
      ...w.prepare("h", 0, field("o")),
      ...(element === null ? [] : [`const k = ${JSON.stringify(element)};`]),
      `rt.validateTarget(${w.target("validateAssignmentTarget").K}, ${w.target("validateAssignmentTarget").P}, h${element === null ? "" : ", k"});`,
      // The left operand is the target read through `h`.
      element === null
        ? `const l = rt.property(${w.K({ name: "items", object: w.facts(index, target.object) })}, ${w.place(index, left)}, ${w.referenceValue("h", index, target.object)});`
        : `const l = rt.index(${w.K({ object: w.facts(index, target.object), index: w.indexFacts(index, selector) })}, ${w.place(index, left)}, ${w.referenceValue("h", index, target.object)}, k);`,
      `const r = ${w.host(index, instruction.value.right)};`,
      `if (!${appendCall}) {`,
      `  const v = rt.binary(${binary}, ${value}, l, r);`,
      element === null
        ? `  rt.storeProperty(${store.K}, ${store.P}, h, v);`
        : `  rt.storeIndex(${store.K}, ${store.P}, h, k, v);`,
      "}",
      "rt.release(h);",
      w.say(0, 'a.bindings.get("o")'),
      w.exit(),
    ];
    // a list joins in place; a number fails the join, and a text joins as today's `+` joins it
    const values: [SerializableRuntimeValue, string | null][] = [
      [list(3), "halted"],
      [list(), "halted"],
      [5, "failed"],
      ["x", null],
    ];
    for (const [hostValue, expected] of values) {
      const ended = matched(await w.compare(body, hostValue));
      if (expected !== null) assert.equal(ended, expected);
    }
  }
});

test("a prepared path runs its steps in V30 §5's order: each index's key is evaluated before its receiver is checked, and each step before the next key", async () => {
  const w = new Written("hostValue.xs[hostValue.a][hostValue.b][0] = 1\nexit", {
    warnings: ["TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043"],
  });
  const { index, instruction } = w.at("prepareReference");
  const keys: ExpressionPlan[] = [];
  for (
    let step = instruction.expression;
    step.kind === "index" || step.kind === "property";
    step = step.object
  )
    if (step.kind === "index") keys.unshift(step.index);
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const body = [
    ...w.prepare(
      "h",
      0,
      global("hostValue"),
      keys.map((key) => w.read(index, key)),
    ),
    `rt.validateTarget(${validate.K}, ${validate.P}, h, 0);`,
    `rt.storeIndex(${store.K}, ${store.P}, h, 0, 1);`,
    "rt.release(h);",
    w.exit(),
  ];
  const values: [SerializableRuntimeValue, string][] = [
    [object({ xs: list(list(list(0))), a: 0, b: 0 }), "halted"],
    // the first index fails before the second key, which the host did not supply, is read
    [object({ xs: list(list(list(0))), a: 5 }), "failed"],
    // the key is read before its receiver is checked: the missing key fails, not the receiver that is no list
    [object({ xs: 5 }), "failed"],
    // a receiver that is no list fails once its key is read
    [object({ xs: list(5), a: 0, b: 0 }), "failed"],
  ];
  for (const [value, expected] of values)
    assert.equal(matched(await w.compare(body, value)), expected);
});

test("a prepared path's random step draws at its step, before a later key draws", async () => {
  const w = new Written("hostValue.a.random()[hostValue.b.random()].x = 9\nexit", {
    warnings: ["TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043", "TSV043"],
  });
  const { index, instruction } = w.at("prepareReference");
  assert.ok(instruction.expression.kind === "index");
  const store = w.target("assign");
  const key = w.read(index, instruction.expression.index);
  const tail = [`rt.storeProperty(${store.K}, ${store.P}, h, 9);`, "rt.release(h);", w.exit()];
  const body = [...w.prepare("h", 0, global("hostValue"), [key]), ...tail];
  // the key read first: a body that draws in the other order, whose stored value differs
  const swapped = [`const k = ${key};`, ...w.prepare("h", 0, global("hostValue"), ["k"]), ...tail];
  const row = () => list(object({ x: 0 }), object({ x: 0 }), object({ x: 0 }));
  const value = object({ a: list(row(), row(), row()), b: list(0, 1, 2) });
  let told = false;
  for (const seed of [20260713, 123456789, 987654321]) {
    const right = await w.compare(body, value, seed);
    assert.equal(matched(right), "halted");
    if (await w.differs(swapped, right, "operations.0.state.globals", value, seed)) told = true;
  }
  assert.ok(told, "the draws' order changes what the store changes");
});

test("a store's left operand read through its reference is what the reference leads to, a drawn element included", async () => {
  const cases: [string, string[], Root, SerializableRuntimeValue | undefined][] = [
    ["let o = { x: 1 }\no.x += 1\nsay o, instant\nexit", [], field("o"), undefined],
    [
      "hostValue.random().n += 1\nexit",
      ["TSV043", "TSV043", "TSV043"],
      global("hostValue"),
      list(object({ n: 1 }), object({ n: 2 }), object({ n: 3 })),
    ],
  ];
  for (const [source, warnings, root, host] of cases) {
    const w = new Written(source, { warnings });
    const { index, instruction } = w.at("assign");
    const { target, value } = instruction;
    assert.ok(target.kind === "property" && value.kind === "binary");
    const validate = w.target("validateAssignmentTarget");
    const store = w.target("assign");
    const binary = w.K({
      operator: "+",
      left: w.facts(index, value.left),
      right: w.facts(index, value.right),
    });
    const read = (object: string) =>
      `rt.property(${w.K({ name: target.name, object: w.facts(index, target.object) })}, ${w.place(index, value.left)}, ${object})`;
    const body = (left: string) => [
      ...(root.kind === "Field"
        ? [`a.bindings.set("o", rt.object(${w.K(OBJECT(["x"]))}, 0, [1]));`]
        : []),
      ...w.prepare("h", 0, root),
      `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
      `const l = ${read(left)};`,
      `const v = rt.binary(${binary}, ${w.place(index, value)}, l, 1);`,
      ...(instruction.typeCheck === undefined
        ? []
        : [`rt.typeCheck(${w.K(instruction.typeCheck)}, ${w.place(index, value)}, v);`]),
      `rt.storeProperty(${store.K}, ${store.P}, h, v);`,
      "rt.release(h);",
      ...(root.kind === "Field" ? [w.say(0, 'a.bindings.get("o")')] : []),
      w.exit(),
    ];
    const through = body(w.referenceValue("h", index, target.object));
    const rights = [];
    for (const seed of [20260713, 123456789, 987654321]) {
      const right = await w.compare(through, host, seed);
      assert.equal(matched(right), "halted");
      rights.push([seed, right] as const);
    }
    if (root.kind === "Global") {
      // reading the path again draws again: the generator's state after the play differs
      const prepared = w.at("prepareReference");
      const again = body(w.read(prepared.index, prepared.instruction.expression));
      let told = false;
      for (const [seed, right] of rights)
        if (await w.differs(again, right, "operations.0.state.rng", host, seed)) told = true;
      assert.ok(told, "a second draw changes what the left operand reads");
    }
  }
});

test("a reference rooted at a slot's variable keeps the value generated code passed, which its stores change", async () => {
  const w = new Written(
    "function f {\n    return 0\n}\nif true {\n    let ys = [[1], [2]]\n    ys[1][f()] = 5\n    say ys, instant\n}\nexit",
  );
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const body = [
    "function f() {",
    "  return 0;",
    "}",
    "let ys = [[1], [2]];",
    ...w.prepare("h", 0, slot(0, "ys", "ys"), ["1"]),
    "const k = f();",
    `rt.validateTarget(${validate.K}, ${validate.P}, h, k);`,
    `rt.storeIndex(${store.K}, ${store.P}, h, k, 5);`,
    "rt.release(h);",
    w.say(0, "ys"),
    w.exit(),
  ];
  assert.equal(matched(await w.compare(body)), "halted");
});

test("a reference rooted at a value no variable holds stores into a copy of it", async () => {
  const w = new Written("[hostValue][0].x = 2\nexit");
  const { index, instruction } = w.at("prepareReference");
  let root = instruction.expression;
  while (root.kind === "index" || root.kind === "property") root = root.object;
  assert.equal(root.kind, "list");
  const validate = w.target("validateAssignmentTarget");
  const store = w.target("assign");
  const body = [
    ...w.prepare("h", 0, { kind: "Value", K: {}, operand: `[${w.host(index)}]` }, ["0"]),
    `rt.validateTarget(${validate.K}, ${validate.P}, h);`,
    `rt.storeProperty(${store.K}, ${store.P}, h, 2);`,
    "rt.release(h);",
    w.exit(),
  ];
  // the host's value is unchanged; a number has no property to store
  assert.equal(matched(await w.compare(body, object({ x: 1 }))), "halted");
  assert.equal(matched(await w.compare(body, 5)), "failed");
});

test("release removes the handle it names, wherever it stands, and exit drops the handles held", async () => {
  const w = new Written("let o = { x: 1 }\no.x = 2\nsay o, instant\nexit");
  const store = w.target("assign");
  const prefix = [
    `a.bindings.set("o", rt.object(${w.K(OBJECT(["x"]))}, 0, [1]));`,
    ...w.prepare("h", 0, field("o")),
    ...w.prepare("g", 0, field("o")),
    "if (rt.pending !== 2) throw new Error('two pending');",
    `rt.storeProperty(${store.K}, ${store.P}, h, 2);`,
  ];
  const tail = [w.say(0, 'a.bindings.get("o")'), w.exit()];
  // released out of order: the first prepared first
  assert.equal(
    matched(
      await w.compare([
        ...prefix,
        "rt.release(h);",
        "if (rt.pending !== 1) throw new Error('one pending');",
        "rt.release(g);",
        ...tail,
      ]),
    ),
    "halted",
  );
  await assert.rejects(
    w.runOnce([...prefix, "rt.release(h);", "rt.release(h);", ...tail]),
    /does not hold/,
  );
  // a handle whose path has not ended is used by nothing
  await assert.rejects(
    w.runOnce([
      prefix[0]!,
      `const u = rt.prepareField(${w.K({ name: "o", keepsRoot: false, last: false })}, 0, a);`,
      `rt.storeProperty(${store.K}, ${store.P}, u, 2);`,
    ]),
    /before its path ended/,
  );
  // `exit` may end a statement that holds a reference
  assert.equal(matched(await w.compare([...prefix, "rt.release(h);", ...tail])), "halted");
});
