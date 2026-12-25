import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProjectWithBackend, compileSourceWithBackend } from "../../../src/compiler.js";
import type { InstructionPlan, TypePlan } from "../../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  CandidateOutsideSlice,
  CORE_BACKEND,
  coreOutcome,
} from "../../../src/type-inference/core/backend.js";
import { CHECKED_SAVED_FORMS } from "../../../src/type-inference/core/check-result/storage.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { storageWrittenDefaultMembers } from "../../helpers/type-core/families/storage-written-defaults.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Saves on the candidate route, compiled and run: a saved value against every load of its key (ADR 0021 rules 6.4 and
// 6.5) and what storage holds after the run (V30 §25). Every candidate-route source in the four modes, but the
// generated family's (#4913): the first member of each written type and default form in the four, the others in one.

/** A compile on the candidate route: its plan, or its diagnostics as `code@line`, or `refused` with the words. */
type Compiled =
  | { readonly plan: InstructionPlan }
  | { readonly errors: readonly string[] }
  | { readonly refused: string };

function compiledIn(source: string): Compiled {
  let result;
  try {
    result = compileProjectWithBackend(
      [{ path: "main.tease", source }],
      { globals: ["hostValue"] },
      CORE_BACKEND,
    );
  } catch (error) {
    if (error instanceof CandidateOutsideSlice) return { refused: error.message };
    throw error;
  }
  if (result.plan !== null) return { plan: result.plan };
  return { errors: result.diagnostics.map((d) => `${d.code}@${(d.span?.start.line ?? -1) + 1}`) };
}

/** `compiledIn` in each mode, every outcome, its whole plan included, alike. */
function compiled(source: string): Compiled {
  const each = MODES.map((mode) => inMode(mode, () => compiledIn(source)));
  for (const other of each.slice(1))
    assert.deepEqual(
      "plan" in other ? JSON.stringify(other.plan) : other,
      "plan" in each[0]! ? JSON.stringify(each[0].plan) : each[0],
      "the four modes differ",
    );
  return each[0]!;
}

function planOf(source: string): InstructionPlan {
  const outcome = compiled(source);
  assert.ok("plan" in outcome, `${source}\n${JSON.stringify(outcome)}`);
  return outcome.plan;
}

/** The same plan and diagnostics in each mode, with both `severity code` and `code@line` for assertions. */
function plannedWith(source: string): {
  readonly plan: InstructionPlan;
  readonly diagnostics: readonly string[];
  readonly warnings: readonly string[];
} {
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute([{ path: "main.tease", source }], ["hostValue"])),
  );
  for (const other of each.slice(1))
    assert.equal(other.text, each[0]!.text, "the four modes differ");
  const { plan, diagnostics } = each[0]!;
  assert.ok(plan !== null && plan !== "outside", `${source}\n${each[0]!.text}`);
  return {
    plan,
    diagnostics: diagnostics.map(({ severity, code }) => `${severity} ${code}`),
    warnings: diagnostics.map((d) => `${d.code}@${(d.span?.start.line ?? -1) + 1}`),
  };
}

interface Ran {
  readonly said: readonly string[];
  readonly failure: string | null;
  /** The failure's start offset. */
  readonly at: number | null;
  /** Script storage after the run, as JSON. */
  readonly storage: string;
}

type Entry = { readonly key: string; readonly value: SerializableRuntimeValue };

function ran(
  plan: InstructionPlan,
  hostValue: SerializableRuntimeValue,
  stored: readonly Entry[],
): Ran {
  const { status, events, session } = firstStop(plan, {
    globals: { hostValue },
    scriptStorage: stored.map((entry) => ({ ...entry })),
  });
  const after = session.view();
  const failure = status === "failed" ? (after.failure?.code ?? "failed") : null;
  if (failure === null) assert.equal(status, "halted");
  return {
    said: events.flatMap((event) =>
      event.kind === "say" ? [event.text] : event.kind === "developerWarning" ? [event.code] : [],
    ),
    failure,
    at: after.failure?.span.start.offset ?? null,
    storage: JSON.stringify(session.inspectState().state.scriptStorage),
  };
}

const ABSENT: readonly Entry[] = [];
const SEVEN: readonly Entry[] = [{ key: "k", value: 7 }];

test('6.5, "A saved value that the compiler cannot know is checked when the script runs against the type every load of its key accepts", also under a computed key (V30 §25): a wrong one raises TSR058 at the save, nothing after it runs, and storage stays as it was', () => {
  for (const key of ['"k"', "key"]) {
    const source = `let v = load("k", default: 0)\nlet key = "k"\nsave hostValue as ${key}\nsay "after"\nexit\n`;
    const plan = planOf(source);
    for (const stored of [ABSENT, SEVEN]) {
      assert.deepEqual(
        ran(plan, "wrong", stored),
        {
          said: [],
          failure: "TSR058",
          at: source.indexOf("hostValue as"),
          storage: JSON.stringify(stored),
        },
        `${key}, ${JSON.stringify(stored)}`,
      );
      assert.deepEqual(
        ran(plan, 4, stored),
        {
          said: ["after"],
          failure: null,
          at: null,
          storage: JSON.stringify([{ key: "k", value: 4 }]),
        },
        `${key}, ${JSON.stringify(stored)}`,
      );
    }
  }
  // (each key's own entry: `count` too)
  const counted = 'let v = load("count", default: 0)\nsave hostValue as "count"\nexit\n';
  const kept = [{ key: "count", value: 7 }];
  assert.deepEqual(ran(planOf(counted), "wrong", kept), {
    said: [],
    failure: "TSR058",
    at: counted.indexOf("hostValue as"),
    storage: JSON.stringify(kept),
  });
});

test('1.7, a store "rejects at compile time a value none of whose possible types fits", and 6.5, "A saved value that the compiler cannot know is checked when the script runs": an operation whose kinds only an external operand gives, one of them fitting the key, is checked at the save', () => {
  const checked: readonly (readonly [string, string, SerializableRuntimeValue])[] = [
    // [the load's default, the saved value, what the save stores for hostValue = 2]
    ["0", "hostValue + 1", 3],
    ["0", "hostValue - 1", 1],
    ["0", "hostValue * 2", 4],
    ["[0]", "[hostValue + 1]", { kind: "list", items: [3] }],
    ["{n: 0}", "{n: hostValue + 1}", { kind: "object", properties: [{ name: "n", value: 3 }] }],
  ];
  const sources: (readonly [string, string, SerializableRuntimeValue])[] = checked.map(
    ([fallback, value, two]) => [
      `let v = load("k", default: ${fallback})\nsave ${value} as "k"\nsay "after"\nexit\n`,
      value,
      two,
    ],
  );
  sources.push([
    'let v = load("k", default: 0)\nlet s = hostValue + 1\nsave s as "k"\nsay "after"\nexit\n',
    "s",
    3,
  ]);
  for (const [source, value, two] of sources) {
    const plan = planOf(source);
    assert.deepEqual(ran(plan, 2, ABSENT), {
      said: ["after"],
      failure: null,
      at: null,
      storage: JSON.stringify([{ key: "k", value: two }]),
    });
    // (2.25 gives a fraction an integer place does not take)
    assert.deepEqual(ran(plan, 2.25, ABSENT), {
      said: [],
      failure: "TSR058",
      at: source.indexOf(`${value} as`),
      storage: "[]",
    });
  }
  // (a whole number the compiler knows beside a number only the external operand gives: 1.5 makes it whole)
  const mixed = 'let v = load("k", default: [0])\nsave [3, hostValue + 0.5] as "k"\nexit\n';
  const both = planOf(mixed);
  assert.equal(
    ran(both, 1.5, ABSENT).storage,
    JSON.stringify([{ key: "k", value: { kind: "list", items: [3, 2] } }]),
  );
  assert.equal(ran(both, 1, ABSENT).failure, "TSR058");
  // every possible type a number, whatever the host gives (`+` with a fraction, `/`), a number the compiler knows, and
  // no possible type text: the compile error
  for (const [fallback, value] of [
    ["0", "hostValue + 1.5"],
    ["0", "hostValue / 2"],
    ["0", "1.5 + 1"],
    ['"a"', "hostValue * 2"],
  ]) {
    const outcome = compiled(
      `let v = load("k", default: ${fallback})\nsave ${value} as "k"\nexit\n`,
    );
    assert.ok(
      "errors" in outcome && outcome.errors.includes("TSV041@2"),
      `${value}: ${JSON.stringify(outcome)}`,
    );
  }
});

test('6.4, "A saved value of known type fits the type of every load of its key, or the save is an error that names the load it does not fit": before or after the load, in a called function, and against the narrower of two loads that agree', () => {
  const misfits: readonly (readonly [string, number, number])[] = [
    // [source, the save's line, the line of the load the error names]
    ['save "wrong" as "k"\nlet v = load("k", default: 0)\nexit\n', 1, 2],
    ['function f {\n  save "wrong" as "k"\n}\nf()\nlet v = load("k", default: 0)\nexit\n', 2, 5],
    // (`number` and `integer` agree, rule 6.3; `2.5` fits the first load only)
    [
      'let a = load("k", default: 1.5)\nlet b = load("k", default: 0)\nsave 2.5 as "k"\nexit\n',
      3,
      2,
    ],
    ['let v = load("k", default: {n: 0})\nsave {n: "x"} as "k"\nexit\n', 2, 1],
    // (a known element beside one from outside the script)
    ['let v = load("k", default: [0])\nsave ["x", hostValue] as "k"\nexit\n', 2, 1],
    ['let v: integer = load("k", default: 0)\nsave 2.5 as "k"\nexit\n', 2, 1],
  ];
  for (const [source, line, load] of misfits) {
    const outcome = compiled(source);
    assert.deepEqual(outcome, { errors: [`TSV041@${line}`] }, source);
    const message = compileSourceWithBackend(source, { globals: ["hostValue"] }, CORE_BACKEND)
      .diagnostics[0]!.message;
    assert.match(message, new RegExp(`line ${load}\\b`), source);
  }
  const fits: readonly (readonly [string, string])[] = [
    ['let a = load("k", default: 1.5)\nlet b = load("k", default: 0)\nsave 2 as "k"\nexit\n', "2"],
    ['let v = load("k", default: {n: 0})\nsave {n: 2, m: "x"} as "k"\nexit\n', ""],
  ];
  for (const [source, value] of fits) {
    const after = ran(planOf(source), 7, ABSENT);
    assert.equal(after.failure, null, source);
    if (value !== "") assert.equal(after.storage, JSON.stringify([{ key: "k", value: 2 }]));
  }
});

test('6.4, "A key that no load reads is not checked", nor one whose loads read a value of unknown type (6.2); V30 §25, "Saving `null` removes the key, like `delete`"', () => {
  const unread = planOf('save 1 as "u"\nexit\n');
  assert.deepEqual(unread.storageTypes, []);
  assert.equal(ran(unread, 7, ABSENT).storage, JSON.stringify([{ key: "u", value: 1 }]));
  const external = 'let v = load("k", default: hostValue)\nsave "x" as "k"\nexit\n';
  assert.deepEqual(planOf(external).storageTypes, []);
  assert.equal(
    ran(planOf(external), 7, ABSENT).storage,
    JSON.stringify([{ key: "k", value: "x" }]),
  );
  // (null deletes, also from a place that may hold null or a value that fits)
  const removed = 'let v = load("k", default: 0)\nsave null as "k"\nexit\n';
  assert.equal(ran(planOf(removed), 7, SEVEN).storage, "[]");
  const optional =
    'let v = load("k", default: 0)\nlet x: integer? = null\nif hostValue == 1 {\n  x = 3\n}\nsave x as "k"\nexit\n';
  const plan = planOf(optional);
  assert.equal(ran(plan, 1, SEVEN).storage, JSON.stringify([{ key: "k", value: 3 }]));
  assert.equal(ran(plan, 2, SEVEN).storage, "[]");
});

test('6.2, "as does a key computed at runtime": a computed save key is never typed when compiled, though its value is known, and is checked when the script runs', () => {
  const source =
    'let v = load("k", default: 0)\nlet key = "k"\nsave "wrong" as key\nsay "after"\nexit\n';
  assert.deepEqual(ran(planOf(source), 7, SEVEN), {
    said: [],
    failure: "TSR058",
    at: source.indexOf('"wrong" as'),
    storage: JSON.stringify(SEVEN),
  });
});

/** The core past the candidate route's syntax (`coreOutcome(request, "past")`). */
const RESEARCH = {
  name: "core" as const,
  analyze: (request: Parameters<typeof coreOutcome>[0]) => coreOutcome(request, "past"),
};

test('V30 §25, "Timer, media, and message handles and speaker references … cannot be saved, including when nested inside lists or objects (TSV043)"', () => {
  // (the research route, past the candidate route's syntax, which does not take a `say` as a value yet)
  for (const value of ["m", "[m]", "{h: m}", "held"]) {
    const source = `let m = say "hi"\nlet held = {h: m}\nsave ${value} as hostValue\nexit\n`;
    const codes = compileSourceWithBackend(
      source,
      { globals: ["hostValue"] },
      RESEARCH,
    ).diagnostics.map((d) => [d.code, d.span?.start.offset] as const);
    assert.deepEqual(codes, [["TSV043", source.indexOf(`save ${value}`) + 5]], source);
  }
});

test('6.2, "reads the stored value as the declared type of the variable it starts or is assigned to": a key declared `object` takes a saved object whose field its default types otherwise (V30 §25, "the properties the object default names are checked, and every other property is kept")', () => {
  const source =
    'save {n: "x"} as "k"\nlet v: object = load("k", default: {n: 0})\nsay v.n\nexit\n';
  const plan = planOf(source);
  assert.deepEqual(plan.storageTypes, [{ key: "k", type: { kind: "object", properties: [] } }]);
  // (the next load repairs the field from its default, TSW016, and the stored value stays)
  assert.deepEqual(ran(plan, 7, ABSENT), {
    said: ["TSW016", "0"],
    failure: null,
    at: null,
    storage: JSON.stringify([
      { key: "k", value: { kind: "object", properties: [{ name: "n", value: "x" }] } },
    ]),
  });
});

test('6.2, "A default that is a variable with a written type gives that written type, whatever value the variable holds at that line", for a save (6.4, 6.5) under the key of a load whose default is a variable or parameter with a written type: every member of the family, the first of each written type and default form in each mode (#4913, #4923)', () => {
  const refusals = new Map<string, string[]>();
  const crossed = new Set<string>();
  for (const { name, source, hostValue, answer, heldBy } of storageWrittenDefaultMembers()) {
    if (heldBy !== null) continue;
    // (the modes at the first member of each written type and default form; a save or a read changes no rule of them)
    const row = name.split("/").slice(0, 2).join("/");
    const outcome = crossed.has(row) ? compiledIn(source) : compiled(source);
    crossed.add(row);
    if ("refused" in outcome) {
      refusals.set(outcome.refused, [...(refusals.get(outcome.refused) ?? []), name]);
      continue;
    }
    if ("error" in answer) {
      assert.deepEqual(outcome, { errors: [`${answer.error}@${answer.line}`] }, name);
      continue;
    }
    assert.ok("plan" in outcome, `${name}: ${JSON.stringify(outcome)}`);
    const after = ran(outcome.plan, hostValue, ABSENT);
    assert.deepEqual(
      { said: after.said, failure: after.failure },
      { said: answer.said, failure: "fails" in answer ? answer.fails : null },
      name,
    );
  }
  // (a refusal is one of the route's older limits, which stop a member before the storage rules)
  const older = [
    "a typed parse or load into a copy of a written type",
    "this written type",
    "this read of a written union",
    "a diagnostic that depends on an answer taken from a function's transfers",
  ];
  for (const [reason, names] of refusals)
    assert.ok(
      older.some((what) => reason.includes(what)),
      `${reason}: ${names.join(", ")}`,
    );
  // (the issue's written `object` reaches the rule in every form)
  for (const names of refusals.values())
    assert.ok(
      !names.some((name) => /^object\??\/(let|global|parameter)\//.test(name)),
      names.join(", "),
    );
});

test('V30 §25, "Only `save` creates or changes a stored value": a save of a load whose default is written with a level the written type says nothing about stores the saved value that fits the written type, never that default (#4913, #4923)', () => {
  const item = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "list",
    items: [value],
  });
  const five: SerializableRuntimeValue = {
    kind: "object",
    properties: [{ name: "amount", value: "five" }],
  };
  const dict = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "dict",
    entries: [{ key: "a", value }],
  });
  const set = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
    kind: "set",
    items: [value],
  });
  // (the key's type is the written one without its `null`, 6.2 and 6.5)
  const open = (kind: "list" | "set" | "dict", element: TypePlan | null = null): TypePlan => ({
    kind,
    element,
  });
  for (const [written, fallback, saved, before, key] of [
    ["list", "[1]", item("new"), item(99), open("list")],
    ["list?", "[1]", item("new"), item(99), open("list")],
    [
      "object[]",
      "[{amount: 3}]",
      item(five),
      item(99),
      open("list", { kind: "object", properties: [] }),
    ],
    ["set", "set[1]", set("new"), set(99), open("set")],
    ["dict", 'dict{"a": 1}', dict("new"), dict(99), open("dict")],
  ] as const) {
    const source = `let fallback: ${written} = ${fallback}\nsave hostValue as "k"\nsave load("k", default: fallback) as "k"\nsay "done"\nexit\n`;
    const plan = planOf(source);
    assert.deepEqual(plan.storageTypes, [{ key: "k", type: key }], written);
    const after = ran(plan, saved, [{ key: "k", value: before }]);
    assert.deepEqual(
      after,
      {
        said: ["done"],
        failure: null,
        at: null,
        storage: JSON.stringify([{ key: "k", value: saved }]),
      },
      written,
    );
  }
});

test("6.3, \"of two load types, one accepts every value of the other\", where one is a default's written `object` (6.2): the loads agree, and the key's type is the narrower (#4913)", () => {
  const source =
    'let fallback: object = {n: 3}\nlet a = load("k", default: fallback)\nlet b = load("k", default: {n: "x"})\nexit\n';
  assert.deepEqual(planOf(source).storageTypes, [
    { key: "k", type: { kind: "object", properties: [{ name: "n", type: { kind: "string" } }] } },
  ]);
  assert.deepEqual(
    planOf('let fallback: object = {n: 3}\nlet a = load("k", default: fallback)\nexit\n')
      .storageTypes,
    [{ key: "k", type: { kind: "object", properties: [] } }],
  );
});

test("6.2, a declared type governs \"every load\" of its key: a save's error and two loads' disagreement suggest a union only where every load of the key accepts it, and none holding a whole list, set or dict (#4795)", () => {
  const rows: readonly (readonly [string, readonly (readonly [number, boolean])[]])[] = [
    [
      'let a = load("k", default: 0)\nlet b = load("k", default: "x")\nsave "x" as "k"\nexit\n',
      [
        [1, true],
        [2, true],
      ],
    ],
    [
      'let a = load("k", default: [0])\nlet b = load("k", default: ["x"])\nsave ["x"] as "k"\nexit\n',
      [
        [1, false],
        [2, false],
      ],
    ],
    // (the save's error is against the narrower `integer`; `integer | string` would refuse the first load's 1.5)
    [
      'let a = load("k", default: 1.5)\nlet b = load("k", default: 0)\nlet c = load("k", default: "x")\nsave "x" as "k"\nexit\n',
      [
        [2, true],
        [3, false],
      ],
    ],
  ];
  for (const [source, expected] of rows) {
    const { diagnostics } = compileSourceWithBackend(source, { globals: ["hostValue"] }, RESEARCH);
    assert.deepEqual(
      diagnostics.map((d) => [d.span?.start.line, d.message.includes(" To allow ")]),
      expected,
      diagnostics.map((d) => d.message).join("\n"),
    );
  }
});

test("6.5: a save under a key whose one load reads a type the analysis did not settle leaves the slice by name; without a save that can write the key, the load is planned", () => {
  const load = 'function f(p) {\n  let v = load("k", default: p)\n}\nf(1)\nf("x")\n';
  for (const save of ['save hostValue as "k"\n', 'let key = "j"\nsave hostValue as key\n']) {
    const outcome = compiled(`${load}${save}exit\n`);
    assert.ok(
      "refused" in outcome &&
        outcome.refused.includes("a storage key whose load's type the analysis did not settle"),
      JSON.stringify(outcome),
    );
  }
  planOf(`${load}save hostValue as "j"\nexit\n`);
});

test("6.5: a load whose default reads a speaker's or a handle's property is planned beside a save of its key (#6851)", () => {
  planOf(
    'speaker vera {\n  name: "Vera"\n}\nlet v = load("k", default: vera.name)\nsave "x" as "k"\nexit\n',
  );
  planOf(
    'let t = timer async 1 min\nlet v = load("k", default: t.remaining)\nsave 1 s as "k"\nexit\n',
  );
});

test("6.5 under a limit: a compile at its least work limit publishes the key types of the compile without one, and below it gives TSC012 alone", () => {
  const sources = [
    'let v = load("k", default: 0)\nlet key = "k"\nsave hostValue as key\nsay "after"\nexit\n',
    'let a = load("k", default: {n: 1.5})\nlet b = load("k", default: {n: 0})\nlet c = load("k", default: {n: 0, m: "t"})\nsave hostValue as "k"\nexit\n',
    'let v = load("k", default: [{n: 0}])\nlet w = [{n: hostValue}]\nsave w as "k"\nexit\n',
  ];
  for (const source of sources) {
    const compileWithin = (limit: number) =>
      compileProjectWithBackend(
        [{ path: "main.tease", source }],
        { globals: ["hostValue"], typeAnalysisWorkLimit: limit },
        CORE_BACKEND,
      );
    const natural = planOf(source).storageTypes;
    assert.equal(natural.length, 1);
    let [least, high] = [1, 2 ** 22];
    while (least < high) {
      const middle = Math.floor((least + high) / 2);
      if (compileWithin(middle).plan !== null) high = middle;
      else least = middle + 1;
    }
    assert.deepEqual(compileWithin(least).plan!.storageTypes, natural, `${source} at ${least}`);
    // (every program from the first unit on by doublings; the storage check runs after the analysis, in the last stretch
    // before the least limit: the first program at each limit of it)
    const limits = [least - 1];
    for (let limit = 1; limit < least; limit *= 2) limits.push(limit);
    if (source === sources[0])
      for (let limit = Math.floor(least / 2); limit < least; limit += 1) limits.push(limit);
    for (const limit of limits) {
      const { plan, diagnostics } = compileWithin(limit);
      assert.deepEqual(
        { planned: plan !== null, codes: diagnostics.map(({ code }) => code) },
        { planned: false, codes: ["TSC012"] },
        `${source} at ${limit}`,
      );
    }
  }
});

test("6.5: a saved value that the compiler cannot know in part is checked at that part (TSR058); a field read that one record lacks fails at the read, before the save", () => {
  const nested = 'let v = load("k", default: {n: 0})\nsave {n: hostValue} as "k"\nexit\n';
  const nestedPlan = planOf(nested);
  const { session } = firstStop(nestedPlan, { globals: { hostValue: "x" } });
  const { failure } = session.view();
  assert.deepEqual(
    [failure?.code, failure?.span.start.offset, session.inspectState().state.scriptStorage],
    ["TSR058", nested.indexOf("{n: hostValue}"), []],
  );
  assert.match(failure!.message, / at \.n\.$/);
  const missing =
    'let os = [{a: 1}, {b: "x"}]\nlet v = load("k", default: 0)\nsave os[hostValue].a as "k"\nexit\n';
  const plan = planOf(missing);
  assert.equal(ran(plan, 0, SEVEN).storage, JSON.stringify([{ key: "k", value: 1 }]));
  const lacking = ran(plan, 1, SEVEN);
  assert.equal(lacking.failure, "TSR017");
  assert.equal(lacking.storage, JSON.stringify(SEVEN));
});

/**
 * A leaf: a live call of it in a file's own statements, its argument one the binding admits, is answered in its own
 * environment (#2768 step 3a).
 */
const CARRY = "function carry(a) {\n  let copy = a\n  return copy\n}\n";
/**
 * A function answered over all its calls, which joins them (`deferred`): ADR 0021 rule 1.5 types each call, the core
 * all of them together; a list argument binds no environment (#2768 step 3a binds scalars).
 */
const JOINED = "function carry(a) {\n  return a[0]\n}\n";

type PlayRecord = NonNullable<Parameters<typeof playGenerated>[0]["records"]>[number];

type Fields = { readonly [key: string]: PlayRecord["state"] };
const fieldsOf = (data: PlayRecord["state"] | undefined): Fields =>
  data !== null && typeof data === "object" && !Array.isArray(data) ? data : {};

/** Script storage in a play's record, as JSON. */
const storageIn = ({ state }: PlayRecord): string =>
  JSON.stringify(fieldsOf(state)["scriptStorage"]);

/** Whether a play's record stops at a pacing gate: a paced say waiting its reading time (ADR 0018). */
const paced = ({ events }: PlayRecord): boolean =>
  Array.isArray(events) &&
  events.some(
    (event) =>
      fieldsOf(event)["kind"] === "actionRequested" &&
      fieldsOf(fieldsOf(event)["action"])["kind"] === "chatPacingGate",
  );

/**
 * Each form of `CHECKED_SAVED_FORMS` saving a call a joined answer leaves unsettled, alone or beside outside data, and
 * its key's load default (`0` unless named). Outside data stands inside the call for a name, an element read and a
 * call, and beside `carry([5])` for the other forms: inside the call, their own check of it reads a function's
 * transfers, which another rule refuses, as unary `-` over a part holding both does, so it has no outside cell (`null`).
 */
type Saved = {
  readonly other?: string;
  readonly reader?: string;
  readonly before: string;
  readonly value: string;
};
const beside =
  (value: (part: string) => string, reader?: string) =>
  (_: string, outside: boolean): Saved => ({
    other: "carry([3])",
    ...(reader === undefined ? {} : { reader }),
    before: "",
    value: value(outside ? "hostValue" : "1"),
  });
const SAVED: Readonly<Record<string, (call: string, outside: boolean) => Saved | null>> = {
  identifier: (call) => ({ before: `let v = ${call}\n`, value: "v" }),
  indexExpression: (call) => ({ before: `let vs = [${call}]\nlet i = 0\n`, value: "vs[i]" }),
  callExpression: (call) => ({ before: "", value: call }),
  methodCall: beside((part) => `[carry([5]), ${part}].get(1, default: 0)`),
  propertyAccessExpression: beside((part) => `{n: carry([5]), m: carry([5]) + ${part}}.m`),
  listLiteral: beside((part) => `[carry([5]), ${part}]`, "[0]"),
  setLiteral: beside((part) => `set[carry([5]), ${part}]`, "set[0]"),
  objectLiteral: beside((part) => `{n: carry([5]), m: ${part}}`, "{n: 0, m: 0}"),
  dictLiteral: beside((part) => `dict{a: carry([5]), b: ${part}}`, "dict{a: 0}"),
  "binaryExpression +": beside((part) => `carry([5]) + ${part}`),
  "binaryExpression -": beside((part) => `carry([5]) - ${part}`),
  "binaryExpression *": beside((part) => `carry([5]) * ${part}`),
  // (a quotient is a number, ADR 0021 rule 2.2)
  "binaryExpression /": beside((part) => `carry([5]) / ${part}`, "0.5"),
  "binaryExpression %": beside((part) => `${part} % carry([5])`),
  "binaryExpression otherwise": beside((part) => `${part} otherwise carry([5])`),
  // (a comparison's answer is a boolean whatever its operands, V30 §5; `"bad"` or `null` stops at the operator)
  "binaryExpression <": beside((part) => `carry([5]) < ${part}`, "true"),
  "binaryExpression <=": beside((part) => `carry([5]) <= ${part}`, "true"),
  "binaryExpression >": beside((part) => `carry([5]) > ${part}`, "true"),
  "binaryExpression >=": beside((part) => `carry([5]) >= ${part}`, "true"),
  "unaryExpression -": (_, outside) =>
    outside ? null : { other: "carry([3])", before: "", value: "-carry([5])" },
};

/** #4461's two refusals: a cell's check with no place in its expression's order, and a cell of no settled type. */
const CELL_REFUSED = [
  "an expression whose order leaves a literal cell's check no place",
  "a literal cell whose complete type is not established",
].map((what) => `The candidate type analysis does not cover ${what} yet`);
/** #4266's forms, under each stored input; a later form changes the plan, not the store's instruction: `SEVEN` alone. */
const FIRST_FORMS = new Set([
  "identifier",
  "indexExpression",
  "callExpression",
  "binaryExpression +",
]);

/** A comparison's other operators: their run is the operator's, which the store's instruction does not see. */
const ONE_KEY = new Set(["binaryExpression <=", "binaryExpression >", "binaryExpression >="]);

test("#4266: a save whose value a function's joined answer leaves unsettled, in each form the rule takes but one whose literal cell #4461 loses, under each key form, is published with the store's own check", () => {
  assert.deepEqual([...CHECKED_SAVED_FORMS].sort(), Object.keys(SAVED).sort());
  // [the other call, the saved call, outside data beside the joined answer]
  const sources = [
    ["carry([3])", "carry([5])", false],
    ["carry([hostValue])", "carry([hostValue])", true],
  ] as const;
  const keys = [
    ["", '"k"'],
    ["", '"u"'],
    ['let key = "k"\n', "key"],
  ] as const;
  for (const [form, saved] of Object.entries(SAVED))
    for (const [other, call, outside] of sources)
      for (const [declared, key] of ONE_KEY.has(form) ? keys.slice(0, 1) : keys) {
        const cell = saved(call, outside);
        if (cell === null) continue;
        const { before, value, other: own, reader = "0" } = cell;
        const source = `${JOINED}let ignored = ${own ?? other}\nlet old = load("k", default: ${reader})\n${declared}${before}save ${value} as ${key}\nsay "after"\nexit\n`;
        // (#4461: the `get` selects the other cell, so `carry([5])`'s cell is lost beside an author call, refused by
        // name (#4542); beside outside data the cell's peer states no type, #4551. A form that plans is held as any other)
        const outcome = compiled(source);
        if ("refused" in outcome) {
          assert.ok(
            form === "methodCall" &&
              CELL_REFUSED.some((sentence) => outcome.refused.startsWith(`${sentence} (`)),
            `${source}\n${outcome.refused}`,
          );
          continue;
        }
        const plan = planOf(source);
        for (const stored of FIRST_FORMS.has(form)
          ? [ABSENT, SEVEN, [{ key: "k", value: "wrong" }]]
          : [SEVEN])
          // (a joined answer alone reads no host value)
          for (const hostValue of outside ? ([4, 0.5, "bad", null] as const) : [4]) {
            const route = ran(plan, hostValue, stored);
            // (the store's own check: a fraction under an integer reader)
            if (hostValue === 0.5 && key !== '"u"' && reader !== "0.5" && reader !== "true")
              assert.deepEqual(
                [route.failure, route.at, route.storage],
                ["TSR058", source.indexOf(`${value} as`), JSON.stringify(stored)],
                source,
              );
          }
      }
});

test("#4266: a list save uses the result of its own call (ADR 0021 rule 1.5)", () => {
  const source = `${JOINED}let ignored = carry(["text"])\nlet old = load("k", default: [0])\nlet v = [carry([5])]\nsave v as "k"\nexit\n`;
  const outcome = compiled(source);
  assert.ok("plan" in outcome, `${source}\n${JSON.stringify(outcome)}`);
});

test("#4266: an object save with a joined result and a property the analysis cannot settle plan with warnings", () => {
  for (const [source, expected] of [
    [
      `${JOINED}let ignored = carry(["text"])\nlet old = load("k", default: {n: 0, m: 0})\nlet v = {n: 2, m: carry([5])}\nsave v as "k"\nexit\n`,
      ["warning TSV078"],
    ],
    [
      // The save keeps its run-time check (#6048). The literal owns first despite the property warning (#5346).
      'let old = load("k", default: 0)\nsave {first: "x"}.first as "k"\nexit\n',
      ["warning TSV078", "warning TSV043"],
    ],
  ] as const) {
    assert.deepEqual(plannedWith(source).diagnostics, expected, source);
  }
});

/** A function's list parameter read at its first element. */
const FIRST = "function first(xs: list) {\n  return xs[0]\n}\n";

test("#4286, ADR 0021 rule 1.7: a written `list`'s or `dict`'s open part, a value the compiler cannot know, is published under a key a load reads with the store's own check, through each producer, also mixed with a part the analysis does not model (#6048) or beside a known kind that does not fit the key, with the save's warning (#6093)", () => {
  // [source, its saved value (what the store checks), the key's reader, the host values, whether each fits it]
  const published: readonly (readonly [
    string,
    string,
    string,
    readonly (readonly [SerializableRuntimeValue, boolean])[],
  ])[] = [
    [FIRST, "first([5])", "0", [[4, true]]],
    [FIRST, 'first(["a"])', "0", [[4, false]]],
    [FIRST, "[first([5])]", "[0]", [[4, true]]],
    [
      FIRST,
      "[first([5]), hostValue]",
      "[0]",
      [
        [4, true],
        [0.5, false],
        ["bad", false],
      ],
    ],
    [`${FIRST}${CARRY}let ignored = carry(3)\n`, "[first([5]), carry(5)]", "[0]", [[4, true]]],
    // (two open parts in one value: a join of branches and a fallback)
    [
      `${FIRST}let v = first([5])\nif hostValue == 1 {\n  v = first(["a"])\n}\n`,
      "v",
      "0",
      [
        [4, true],
        [1, false],
      ],
    ],
    [FIRST, 'first([null]) otherwise first(["a"])', "0", [[4, false]]],
    // (a form the list does not name: the open part is taken in any form, as outside data is)
    [FIRST, 'load("j", default: first([5]))', "0", [[4, true]]],
    ["let xs: list = [5]\nxs[0] = 3\n", "xs[0]", "0", [[4, true]]],
    ['let xs: list = [5]\nxs[0] = "a"\n', "xs[0]", "0", [[4, false]]],
    ['function pick(d: dict) {\n  return d["a"]\n}\n', 'pick(dict{a: "x"})', "0", [[4, false]]],
    ['let d: dict = dict{a: 5}\nd["a"] = 3\n', 'd.get("a", default: 0)', "0", [[4, true]]],
    ['function make: list {\n  return ["a"]\n}\n', "make()[0]", "0", [[4, false]]],
    [
      "function first(xs: list?) {\n  if xs != null {\n    return xs[0]\n  }\n  return null\n}\n",
      "first([5])",
      "0",
      [[4, true]],
    ],
  ];
  for (const [before, value, reader, runs] of published) {
    const source = `${before}let old = load("k", default: ${reader})\nsave ${value} as "k"\nsay "after"\nexit\n`;
    const plan = planOf(source);
    for (const [hostValue, fits] of runs) {
      const route = ran(plan, hostValue, SEVEN);
      // (V30 §25: a value that does not fit stops at the save and storage stays as it was)
      assert.deepEqual(
        [route.failure, route.at, route.storage === JSON.stringify(SEVEN)],
        fits ? [null, null, false] : ["TSR058", source.indexOf(`${value} as`), true],
        `${source}\n${hostValue}`,
      );
    }
  }
  // (an object's own `first`, a value the analysis does not model, beside an open part: the save's check takes both when
  // it runs, and the text stops there, storage as it was, #6048)
  const branch = 'let v = first([5])\nif hostValue == 1 {\n  v = {first: "x"}.first\n}\n';
  for (const [before, value, reader] of [
    [branch, "v", "0"],
    ["", '[first([5]), {first: "x"}.first]', "[0]"],
    ["", '[{first: "x"}.first, first([5])]', "[0]"],
  ] as const) {
    const source = `${FIRST}let old = load("k", default: ${reader})\n${before}save ${value} as "k"\nsay "after"\nexit\n`;
    const plan = planOf(source);
    const failed = ran(plan, 1, SEVEN);
    assert.deepEqual(
      [failed.failure, failed.at, failed.storage],
      ["TSR058", source.indexOf(`${value} as`), JSON.stringify(SEVEN)],
      source,
    );
    if (before !== "")
      assert.equal(ran(plan, 0, SEVEN).storage, JSON.stringify([{ key: "k", value: 5 }]));
  }
  // (a known text beside an open part, which need not be the value's: no compile error, the save's warning, and the
  // value's check when it runs, #6093)
  for (const source of [
    'let xs: list = [5]\nxs[0] = 3\nlet old = load("k", default: 0)\nfor x in xs {\n  save x otherwise "x" as "k"\n}\nexit\n',
    'let d: dict = dict{a: 5}\nd["a"] = 3\nlet old = load("k", default: 0)\nsave d.get("a", default: "x") as "k"\nexit\n',
  ]) {
    const { plan, warnings } = plannedWith(source);
    assert.ok(
      warnings.includes(`TSV078@${source.includes("for x") ? 5 : 4}`),
      `${source}\n${warnings}`,
    );
    assert.equal(ran(plan, 0, SEVEN).storage, JSON.stringify([{ key: "k", value: 3 }]), source);
  }
});

test('#4266 with V30 §25, "With an object default, `load` works per field": a lifted save beside an object load runs as V30 says, each good field kept and every other property kept in storage, also played with reading time, where storage holds the old value at each stop before the save', async () => {
  const objectOf = (
    fields: Record<string, SerializableRuntimeValue>,
  ): SerializableRuntimeValue => ({
    kind: "object",
    properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
  });
  const makers = [
    ["let v = {n: carry(hostValue), m: 1}\n", "v", CARRY],
    ["", "make(hostValue)", "function make(a) {\n  let copy = {n: a, m: 1}\n  return copy\n}\n"],
  ] as const;
  const saved = objectOf({ n: 4, m: 1 });
  // [stored `k`, what the load says: V30's run, stated beforehand]
  const rows: readonly (readonly [Entry[], readonly string[]])[] = [
    [[{ key: "k", value: objectOf({ n: 7, m: "bad", extra: "keep" }) }], ["TSW016", "7", "0"]],
    [[{ key: "k", value: objectOf({ n: 7 }) }], ["TSW016", "7", "0"]],
    [[{ key: "k", value: "wrong" }], ["TSW016", "0", "0"]],
    [[], ["0", "0"]],
  ];
  for (const [before, value, functions] of makers)
    for (const [declared, key, written] of [
      ["", '"k"', "k"],
      ["", '"u"', "u"],
      ['let key = "k"\n', "key", "k"],
    ] as const) {
      const other = value === "v" ? "carry(hostValue)" : "make(hostValue)";
      const source = `${functions}let ignored = ${other}\nlet old = load("k", default: {n: 0, m: 0})\nsay old.n\nsay old.m\n${declared}${before}save ${value} as ${key}\nexit\n`;
      const plan = planOf(source);
      for (const [stored, said] of rows) {
        const after = stored.filter((entry) => entry.key !== written);
        after.push({ key: written, value: saved });
        after.sort((a, b) => (a.key < b.key ? -1 : 1));
        assert.deepEqual(
          ran(plan, 4, stored),
          { said, failure: null, at: null, storage: JSON.stringify(after) },
          `${source}\n${JSON.stringify(stored)}`,
        );
        // (one play with reading time, ADR 0018: each of the two paced says before the save stops the play at its gate,
        // storage as it was there; the play then ends with the saved value)
        if (value === "v" && key === "key" && stored === rows[0]![0]) {
          const records: PlayRecord[] = [];
          const { ended } = await playGenerated({
            plan,
            fresh: {
              seed: 7,
              globals: { hostValue: 4 },
              scriptStorage: stored.map((e) => ({ ...e })),
            },
            records,
          });
          assert.equal(ended, "halted", source);
          assert.deepEqual(
            [...records.filter(paced), records.at(-1)!].map(storageIn),
            [JSON.stringify(stored), JSON.stringify(stored), JSON.stringify(after)],
            source,
          );
        }
      }
    }
});

test("#4266 beside #4270: a function whose result is computed from its untyped parameter (an operation, a `get` with a typed default, a comparison, an interpolation, also through a copy), saved under a reader of another type, is published alike in the four modes", () => {
  const producers: readonly (readonly [string, string])[] = [
    ["return a + 1", '""'],
    ["return [7].get(a, default: 8)", '""'],
    ["return a < 2", "0"],
    ['return "${a}"', "0"],
    ["let copy = [7].get(a, default: 8)\n  return copy", '""'],
    ["let copy = a < 2\n  return copy", "0"],
  ];
  const calls = [
    ["f(3)", "f(5)"],
    ['f("t")', "f(5)"],
    ["f(hostValue)", "f(hostValue)"],
  ] as const;
  const forms: readonly ((call: string) => readonly [string, string])[] = [
    (call) => ["", call],
    (call) => [`let v = ${call}\n`, "v"],
    (call) => [`let vs = [${call}]\nlet i = 0\n`, "vs[i]"],
    (call) => ["", `${call} + 1`],
  ];
  for (const [body, fallback] of producers)
    for (const [other, call] of calls)
      for (const form of forms) {
        const [before, value] = form(call);
        const source = `function f(a) {\n  ${body}\n}\nlet ignored = ${other}\nlet old = load("k", default: ${fallback})\n${before}save ${value} as "k"\nexit\n`;
        compiled(source);
      }
});

test('6.5 with V30 §13 and §25, "A saved value that the compiler cannot know … must fit the type every load of that key accepts": a value the analysis does not model is saved with the warning and checked when the save runs, at a literal and a computed key; a key no load reads has neither (#6048)', () => {
  for (const key of ['"k"', "key", '"other"']) {
    const source = `let old = load("k", default: 0)\nlet v = {first: 9}.first\nif hostValue == 1 {\n  v = {first: "wrong"}.first\n}\nlet key = "k"\nsave v as ${key}\nsay "after"\nexit\n`;
    const read = key !== '"other"';
    const each = MODES.map((mode) =>
      inMode(mode, () =>
        compileProjectWithBackend(
          [{ path: "main.tease", source }],
          { globals: ["hostValue"] },
          CORE_BACKEND,
        ),
      ),
    );
    for (const [at, { plan, diagnostics }] of each.entries()) {
      assert.equal(
        JSON.stringify(plan),
        JSON.stringify(each[0]!.plan),
        `${key}: the four modes differ`,
      );
      assert.deepEqual(
        diagnostics.map((d) => `${d.code}@${(d.span?.start.line ?? -1) + 1}`),
        // (each `.first` read's own warning that the member may be missing, and the save's where a load reads its key)
        ["TSV043@2", "TSV043@4", ...(read ? ["TSV078@7"] : [])],
        `${key} [${MODES[at]}]`,
      );
    }
    const plan = each[0]!.plan!;
    if (read) {
      assert.deepEqual(ran(plan, 0, SEVEN).storage, JSON.stringify([{ key: "k", value: 9 }]), key);
      assert.deepEqual(
        ran(plan, 1, SEVEN),
        { said: [], failure: "TSR058", at: source.indexOf("v as"), storage: JSON.stringify(SEVEN) },
        key,
      );
    } else
      assert.deepEqual(ran(plan, 1, SEVEN), {
        said: ["after"],
        failure: null,
        at: null,
        storage: JSON.stringify([...SEVEN, { key: "other", value: "wrong" }]),
      });
  }
  // (a value read at the save itself: the read's own warning stands at the value, and the save's at its statement)
  for (const key of ['"k"', "key"]) {
    const direct = `let old = load("k", default: 0)\nlet key = "k"\nsave {first: "wrong"}.first as ${key}\nsay "after"\nexit\n`;
    const each = MODES.map((mode) =>
      inMode(mode, () =>
        compileProjectWithBackend([{ path: "main.tease", source: direct }], {}, CORE_BACKEND),
      ),
    );
    for (const [at, { plan, diagnostics }] of each.entries()) {
      assert.equal(
        JSON.stringify(plan),
        JSON.stringify(each[0]!.plan),
        `${key}: the four modes differ`,
      );
      assert.deepEqual(
        diagnostics.map((d) => `${d.code}@${d.span?.start.line}:${d.span?.start.column}`).sort(),
        ["TSV043@2:5", "TSV078@2:0"],
        `${key} ${JSON.stringify(MODES[at])}`,
      );
    }
    assert.deepEqual(ran(each[0]!.plan!, 0, SEVEN), {
      said: [],
      failure: "TSR058",
      at: direct.indexOf("{first"),
      storage: JSON.stringify(SEVEN),
    });
  }
  // (a field wrong by itself beside such a value: the save's compile error, and no warning that promises a check)
  const wrong = compiled(
    'let old = load("k", default: {level: 0, name: ""})\nsave {level: "high", name: {first: "Ada"}.first} as "k"\nexit\n',
  );
  assert.ok(
    "errors" in wrong && wrong.errors.includes("TSV041@2") && !wrong.errors.includes("TSV078@2"),
    JSON.stringify(wrong),
  );
});

test("6.4 and 6.5 with ADR 0021 rule 1.5: in a slot, the value or a property reached through properties alone, a known kind beside a joined answer may be another call's, so its misfit is checked when the save runs, with the warning; a field wrong by itself beside one keeps its compile error (#6093)", () => {
  const ITEM_AT = "function itemAt(items, i) {\n  return items[i]\n}\n";
  const OBJECT = '{p: {level: 0, name: ""}}';
  const record = (level: number, name: string): SerializableRuntimeValue => ({
    kind: "object",
    properties: [
      {
        name: "p",
        value: {
          kind: "object",
          properties: [
            { name: "level", value: level },
            { name: "name", value: name },
          ],
        },
      },
    ],
  });
  // [before, the saved value, the key's default, what it stores where this call's value fits, else `null`]
  const slots = [
    // (the converter's form: this call's text beside another call's integer, and the reverse)
    [`${ITEM_AT}let total = itemAt([1, 2], 0)\n`, 'itemAt(["Ada", "Bo"], 1)', '""', "Bo"],
    [`${ITEM_AT}let total = itemAt(["Ada"], 0)\n`, "itemAt([1, 2], 1)", '""', null],
    [
      `${JOINED}let ignored = carry([3])\n`,
      '{p: {level: 1, name: carry(["Ada"])}}',
      OBJECT,
      record(1, "Ada"),
    ],
    [`${JOINED}let ignored = carry(["x"])\n`, "{p: {level: 1, name: carry([3])}}", OBJECT, null],
  ] as const;
  for (const [before, value, fallback, stored] of slots) {
    const source = `${before}let old = load("k", default: ${fallback})\nsave ${value} as "k"\nexit\n`;
    const { plan, warnings } = plannedWith(source);
    assert.deepEqual(warnings, [`TSV078@${before.split("\n").length + 1}`], source);
    assert.deepEqual(
      // (the stored 7 does not fit the load's type, so the load gives its default, V30 §25's `TSW016`)
      ran(plan, 0, SEVEN),
      stored === null
        ? {
            said: ["TSW016"],
            failure: "TSR058",
            at: source.indexOf(`${value} as`),
            storage: JSON.stringify(SEVEN),
          }
        : {
            said: ["TSW016"],
            failure: null,
            at: null,
            storage: JSON.stringify([{ key: "k", value: stored }]),
          },
      source,
    );
  }
  // (a misfit an outside operand alone may bring is that operand's check, as before: no warning at the save)
  const beforeSave = `${JOINED}let ignored = carry([3])\nlet old = load("k", default: 0)\n`;
  const outside = `${beforeSave}save carry([4]) + hostValue as "k"\nexit\n`;
  const saveLine = beforeSave.split("\n").length;
  assert.ok(!plannedWith(outside).warnings.includes(`TSV078@${saveLine}`), outside);
  // (a field wrong by itself, in either order, one level down, beside a joined answer: V30's compile error at the save)
  for (const [before, value, fallback] of [
    [FIRST, '{level: "high", name: first(["Ada"])}', '{level: 0, name: ""}'],
    [FIRST, '{name: first(["Ada"]), level: "high"}', '{level: 0, name: ""}'],
    [`${JOINED}let ignored = carry([3])\n`, '{p: {level: "high", name: carry(["Ada"])}}', OBJECT],
  ] as const) {
    const source = `${before}let old = load("k", default: ${fallback})\nsave ${value} as "k"\nexit\n`;
    const line = before.split("\n").length + 1;
    const outcome = compiled(source);
    assert.ok(
      "errors" in outcome &&
        outcome.errors.includes(`TSV041@${line}`) &&
        !outcome.errors.includes(`TSV078@${line}`),
      `${source}\n${JSON.stringify(outcome)}`,
    );
  }
  // (below an element, a collection's members stand together: a certainly present wrong element or field never plans,
  // and another call's misfit is never a compile error; #6108 gives each V30's answer)
  for (const [before, value, fallback, wrong] of [
    [`${JOINED}let ignored = carry([3])\n`, '["high", carry([5])]', "[0]", true],
    [FIRST, '[{level: "high"}, {level: first(["low"])}]', "[{level: 0}]", true],
    // (also inside a slot that holds a joined answer itself)
    [
      `${JOINED}${FIRST}let ignored = carry([[]])\n`,
      'carry([[{level: "high"}, {level: first([4])}]])',
      "[{level: 0}]",
      true,
    ],
    [`${JOINED}let ignored = carry(["x"])\n`, "{levels: [carry([5])]}", "{levels: [0]}", false],
  ] as const) {
    const outcome = compiled(
      `${before}let old = load("k", default: ${fallback})\nsave ${value} as "k"\nexit\n`,
    );
    assert.ok(!((wrong ? "plan" : "errors") in outcome), `${value}\n${JSON.stringify(outcome)}`);
  }
});
