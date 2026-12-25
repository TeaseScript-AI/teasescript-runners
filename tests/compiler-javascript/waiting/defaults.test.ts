import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProjectWithBackend } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { planNames } from "../../../src/plan/names.js";
import { regionSlots } from "../../../src/plan/slot-order.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/runtime/host-data/script-storage.js";
import { CORE_BACKEND } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { canonicalText } from "../../helpers/runtime-state-comparison.js";
import { closing, type Expected, fault, says, stack, waited, warning } from "../played.js";
import { type Row, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A default, a fallback or a repair that runs instructions, on generated code: it runs only where its value is needed,
// across its stops (V30 §16 "Reading an element with a default", V30 §18, V30 §25), played as it is, restored at each stop and
// forked. Each ask is answered by its control (`asked`, `played-rows.ts`): a number with 1.

/** `ask` of `prompt` (`askInteger`, `askNumber`), said before its request (V30 §20), answered 1. */
function number(prompt: string, integer = true): string[] {
  const ui = {
    kind: "number",
    hint: null,
    ...(integer ? { integer: true } : {}),
    accessibleName: { kind: "localizedDefault", key: "number" },
  };
  return [
    ...says(prompt),
    `request interaction interactionKind="number" expectedResult="number" target="standardChat" ui=${canonicalText(ui, { sortKeys: true })}`,
    'complete interaction number {"kind":"submittedText","submittedText":"1"}',
    'transcript standardChat "1"',
    'completed interaction completed interactionKind="number" result=1 transcriptText="1"',
  ];
}

/** A wait in `f`, called as `call`, the stack shown at its request. */
const waitedIn = (name: string, call: string, deadlineMs = 1000): Expected[] => [
  waited(deadlineMs)[0],
  stack([name, call]),
  ...waited(deadlineMs).slice(1),
];

/** The stack after a call returned to the root. */
const EMPTY = "stack";

/** The storage `entries` hold, by key. */
const stored = (entries: readonly RuntimeScriptStorageEntrySnapshot[]) =>
  Object.fromEntries(entries.map(({ key, value }) => [key, value]));

/** A row with no stop to restore or fork at: a default not chosen, or a check that fails before any stop. */
const PLAIN = ["-"] as const;
const WAYS = ["-", "R", "A"] as const;

// [name, source, the stored entries, the lines, the ways]
const LOADS: readonly (readonly [
  string,
  string,
  readonly RuntimeScriptStorageEntrySnapshot[],
  readonly Expected[],
  readonly Row["ways"][number][],
])[] = [
  [
    "a default that asks, chosen",
    'say load("k", default: askInteger("D?")), instant',
    [],
    [...number("D?"), ...says("1"), closing()],
    [...WAYS],
  ],
  [
    "a default that asks, not chosen",
    'say load("k", default: askInteger("D?")), instant',
    [{ key: "k", value: 3 }],
    [...says("3"), closing()],
    [...PLAIN],
  ],
  // A stored value of another type is treated as absent, with a warning, and stays stored (ADR 0021 rule 6.5, TSW016).
  [
    "a stored value of another type, its warning once",
    'say load("k", default: askInteger("D?")), instant',
    [{ key: "k", value: "text" }],
    [
      warning("TSW016", 'load("k", default: askInteger("D?"))'),
      ...number("D?"),
      ...says("1"),
      closing(),
    ],
    [...WAYS],
  ],
  [
    "in a loop, chosen in one round",
    'for x in [1, 2] {\n  say load("k${x}", default: askInteger("D?")), instant\n}',
    [{ key: "k1", value: 3 }],
    [...says("3"), ...number("D?"), ...says("1"), closing()],
    [...WAYS],
  ],
  [
    "in a function",
    'function f {\n  return load("k", default: askInteger("D?"))\n}\nsay f(), instant',
    [],
    [
      ...number("D?").slice(0, 2),
      stack(["f", "f()"]),
      ...number("D?").slice(2),
      ...says("1"),
      closing(),
      EMPTY,
    ],
    [...WAYS],
  ],
  // The key is evaluated once; the default's write is stored before its wait, so the next load reads it.
  [
    "a key evaluated once, its default saving that key",
    'function keyForLoad {\n  say "key", instant\n  return "k"\n}\nfunction fallback {\n  save 99 as "k"\n  wait 1 s\n  return 7\n}\nsay load(keyForLoad(), default: fallback()), instant\nsay load("k", default: 0), instant',
    [],
    [
      ...says("key"),
      'request storageWrite key="k" value=99',
      stack(["fallback", "fallback()"]),
      'complete storageWrite {"kind":"stored"}',
      'completed storageWrite completed key="k" outcome="stored"',
      ...waited(1000),
      ...says("7", "99"),
      closing(),
      EMPTY,
    ],
    [...WAYS],
  ],
  // `ys[0]`, chosen by the first answer, is copied where the default is stored: the later `removeFirst` changes `ys`
  // only (V30 §18).
  [
    "a chosen default copied at its store (V30 §18)",
    'let ys = [[7, 8]]\nlet result = load("k", default: ys[askInteger("I?") - 1]) + [ys[0].removeFirst() + askInteger("After?") - 1]\nsay toJson(result, files: false), instant',
    [],
    [...number("I?"), ...number("After?"), ...says("[7,8,7]"), closing()],
    [...WAYS],
  ],
];

test("a load's default that runs instructions runs only where nothing fitting is stored, plain, restored at each stop and forked", async () => {
  for (const [name, source, scriptStorage, lines, ways] of LOADS)
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        fresh: { seed: 7, persistentScriptStorage: true, scriptStorage },
        lines,
        stores: { storage: name.includes("saving") ? { k: 99 } : stored(scriptStorage) },
        ways,
      }),
      null,
      name,
    );
});

const RECEIVER =
  'let mapping = dict{a: 5}\nfunction receiver {\n  say "receiver", instant\n  return mapping\n}\nfunction fallback {\n  mapping["missing"] = 99\n  wait 1 s\n  return 7\n}';

/** [name, source, the host values, the lines, the ways]; the source declares `h` and `g`. */
type Hosted = readonly [
  name: string,
  source: string,
  hosts: Readonly<Record<string, SerializableRuntimeValue>>,
  lines: readonly Expected[],
  ways: readonly Row["ways"][number][],
];

const CALLS: readonly Hosted[] = [
  [
    "a list's get, chosen",
    'say [3].get(h, default: askInteger("D?")), instant',
    { h: 5 },
    [...number("D?"), ...says("1"), closing()],
    WAYS,
  ],
  [
    "a list's get, not chosen",
    'say [3].get(h, default: askInteger("D?")), instant',
    { h: 0 },
    [...says("3"), closing()],
    PLAIN,
  ],
  [
    "a dict's get, chosen",
    'say dict{a: 3}.get(h, default: askInteger("D?")), instant',
    { h: "b" },
    [...number("D?"), ...says("1"), closing()],
    WAYS,
  ],
  [
    "a dict's get, not chosen",
    'say dict{a: 3}.get(h, default: askInteger("D?")), instant',
    { h: "a" },
    [...says("3"), closing()],
    PLAIN,
  ],
  [
    "a conversion, chosen",
    'say toNumber(h, default: askNumber("D?")), instant',
    { h: "x" },
    [...number("D?", false), ...says("1"), closing()],
    WAYS,
  ],
  [
    "a conversion of a call's value, not chosen",
    'say toNumber(toString(h), default: askNumber("D?")), instant',
    { h: 4 },
    [...says("4"), closing()],
    PLAIN,
  ],
  // The receiver is evaluated once; the default runs after its dict lacked the key, so the entry it adds stays.
  [
    "a receiver evaluated once, its default adding the entry",
    `${RECEIVER}\nsay receiver().get("missing", default: fallback()), instant\nsay mapping["missing"], instant`,
    {},
    [
      ...says("receiver"),
      ...waitedIn("fallback", "fallback()"),
      ...says("7", "99"),
      closing(),
      EMPTY,
    ],
    WAYS,
  ],
  [
    "the dict read itself, its default adding the entry",
    `${RECEIVER}\nlet result = mapping.get("missing", default: fallback())\nsay result, instant\nsay mapping["missing"], instant`,
    {},
    [...waitedIn("fallback", "fallback()"), ...says("7", "99"), closing(), EMPTY],
    WAYS,
  ],
  // A found entry is copied where it is probed: the later `removeFirst` changes the collection only (V30 §18).
  [
    "a list's found entry copied at the probe",
    'let ys = [[7, 8]]\nlet result = ys.get(h, default: [askInteger("D?")]) + [ys[0].removeFirst() + askInteger("After?") - 1]\nsay toJson(result, files: false), instant',
    { h: 0 },
    [...number("After?"), ...says("[7,8,7]"), closing()],
    WAYS,
  ],
  [
    "a dict's found entry copied at the probe",
    'let mapping = dict{a: [7, 8]}\nlet result = mapping.get(h, default: [askInteger("D?")]) + [mapping["a"].removeFirst() + askInteger("After?") - 1]\nsay toJson(result, files: false), instant',
    { h: "a" },
    [...number("After?"), ...says("[7,8,7]"), closing()],
    WAYS,
  ],
  [
    "a call's chosen default copied at its store",
    'let ys = [[7, 8]]\nlet result = ys.get(h, default: ys[askInteger("Choose?") - 1]) + [ys[0].removeFirst() + askInteger("After?") - 1]\nsay toJson(result, files: false), instant',
    { h: 1 },
    [...number("Choose?"), ...number("After?"), ...says("[7,8,7]"), closing()],
    WAYS,
  ],
  [
    "a default the conversion refuses (TSR058)",
    "function fallback {\n  wait 1 s\n  return g\n}\nsay toNumber(h, default: fallback()), instant",
    { h: "bad-number", g: "wrong" },
    [...waitedIn("fallback", "fallback()"), fault("TSR058", "default", "fallback()"), EMPTY],
    WAYS,
  ],
];

test("a get's or a conversion's default that runs instructions runs only where its value is needed, plain, restored at each stop and forked", async () => {
  for (const [name, source, globals, lines, ways] of CALLS)
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        fresh: { seed: 7, globals },
        declared: ["h", "g"],
        lines,
        ways,
      }),
      null,
      name,
    );
});

/**
 * `source`'s plan on the type core's candidate route, the only one that gives an `otherwise` or a call's default a
 * fallback check.
 */
function candidate(source: string): InstructionPlan {
  const { plan } = compileProjectWithBackend(
    [{ path: "main.tease", source: `${source}\nexit` }],
    { globals: ["h", "g"] },
    CORE_BACKEND,
  );
  assert.ok(plan !== null, source);
  return plan;
}

const WAITS =
  "function f {\n  wait 1 s\n  return h\n}\nlet item: integer? = g\nsay item otherwise f(), instant";
const ASKS_AFTER =
  'function f {\n  return h\n}\nlet item: integer? = g\nsay (item otherwise f()) + askInteger("N?"), instant';
const WAITING_F = "function f {\n  wait 1 s\n  return h\n}\n";
const DEFAULT_ASKS_AFTER =
  'function f {\n  return h\n}\nsay dict{a: 1}.get("b", default: f()) + askInteger("N?"), instant';

/** The lines of a source whose `f()` waits and gives what fits, said as `said`. */
const fitting = (said: string) => [...waitedIn("f", "f()"), ...says(said), closing(), EMPTY];

// A fallback or a call's default that calls `f`, so lowering checks it at its own store: `h`, unless `null`, must fit
// `item`'s integer, the list's or dict's integers or the file's text (V30 §18); `toInteger` requires a whole number
// for its default and rejects `null` (V30 §13, ruling 66346 on #4189).
const FALLBACKS: readonly Hosted[] = [
  ["a fallback that waits, fitting", WAITS, { h: 5, g: null }, fitting("5"), WAYS],
  [
    "a fallback that waits, not fitting (TSR058)",
    WAITS,
    { h: "x", g: null },
    [...waitedIn("f", "f()"), fault("TSR058", "fallback", "f()"), EMPTY],
    WAYS,
  ],
  [
    "a fallback's result used after an ask",
    ASKS_AFTER,
    { h: 5, g: null },
    [...number("N?"), ...says("6"), closing()],
    WAYS,
  ],
  [
    "a fallback's result not fitting, before the ask (TSR058)",
    ASKS_AFTER,
    { h: "x", g: null },
    [fault("TSR058", "fallback", "f()")],
    PLAIN,
  ],
  [
    "a list's checked default that waits, fitting",
    `${WAITING_F}say [1].get(g, default: f()), instant`,
    { h: 5, g: 5 },
    fitting("5"),
    WAYS,
  ],
  [
    "a list's checked default that waits, not fitting (TSR058)",
    `${WAITING_F}say [1].get(g, default: f()), instant`,
    { h: "x", g: 5 },
    [...waitedIn("f", "f()"), fault("TSR058", "default", "f()"), EMPTY],
    WAYS,
  ],
  [
    "a dict's checked default used after an ask",
    DEFAULT_ASKS_AFTER,
    { h: 5 },
    [...number("N?"), ...says("6"), closing()],
    WAYS,
  ],
  [
    "a dict's checked default not fitting, before the ask (TSR058)",
    DEFAULT_ASKS_AFTER,
    { h: "x" },
    [fault("TSR058", "default", "f()")],
    PLAIN,
  ],
  [
    "a conversion's default, null, after a wait (TSR058)",
    `${WAITING_F}say toInteger(g, default: (f())), instant`,
    { h: null, g: "x" },
    [...waitedIn("f", "f()"), fault("TSR058", "default", "f()"), EMPTY],
    WAYS,
  ],
  [
    "a file's checked default that waits",
    `${WAITING_F}say fileFromBase64(g, default: f()), instant`,
    { h: "abc", g: "x" },
    fitting("abc"),
    WAYS,
  ],
];

test("a checked otherwise's fallback or call's default that runs instructions runs only where its value is needed and is checked at its store, plain, restored at each stop and forked", async () => {
  for (const [name, source, globals, lines, ways] of FALLBACKS)
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        plan: candidate(source),
        fresh: { seed: 7, globals },
        lines,
        ways,
      }),
      null,
      name,
    );
  // The check fails at the value, before its store: the result's slot holds `null` (for the call, the probe's record).
  for (const source of [ASKS_AFTER, DEFAULT_ASKS_AFTER]) {
    const plan = candidate(source);
    const store = plan.instructions.find(
      (each) => each.kind === "storeTemporary" && each.value.cellCheck !== undefined,
    );
    assert.ok(store?.kind === "storeTemporary");
    const slot = regionSlots(plan, planNames(plan), { kind: "root", file: 0 }).findIndex(
      (each) => each.kind === "temporary" && each.id === store.temporaryId,
    );
    assert.ok(slot >= 0);
    const session = createFreshGeneratedSession(await loadPlay(plan, generateJavaScript(plan)), {
      seed: 7,
      globals: { h: "x", g: null },
    });
    session.run();
    assert.equal(session.view().status, "failed", source);
    assert.equal(session.inspectState().chain[0]?.slots[slot], null, source);
  }
});

/** A stored object of `fields`. */
function record(
  fields: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue {
  return {
    kind: "object",
    properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
  };
}

const LOADED = `${WAITING_F}let p = load("p", default: {a: 1, b: f()})\nsay p.a, instant\nsay p.b, instant`;
const LOADED_OBJECT = `${WAITING_F}let p: object = load("p", default: f())\nsay p.n, instant`;
/** `fromJson` of `g` as a call (`files: false`) or as a file store, its default repairing the record. */
const fromJson = (files: string) =>
  `${WAITING_F}let p = fromJson(g${files}, default: {a: 1, b: f()})\nsay p.a, instant\nsay p.b, instant`;
const fromJsonObject = (files: string) =>
  `${WAITING_F}let p: object = fromJson(g${files}, default: f())\nsay p.n, instant`;

/** The lines of a repair whose default ran: a whole value's warning, if any, the default's wait, then the says. */
const repaired = (code: string | null, at: string, ...said: string[]): Expected[] => [
  ...(code === null ? [] : [warning(code, at)]),
  ...waitedIn("f", "f()"),
  ...says(...said),
  closing(),
  EMPTY,
];

/** The lines of a field repair: the default's wait, then the warning naming the field, at the call or the load (#5087). */
const repairedField = (code: string, at: string, ...said: string[]): Expected[] => [
  ...waitedIn("f", "f()"),
  warning(code, at),
  ...says(...said),
  closing(),
  EMPTY,
];

// A default that repairs the record its `load` or `fromJson` left (ADR 0021 rules 2.6 and 6.5): a missing or misfit field
// takes the default's, a load keeps stored fields its default lacks, and no record gives the whole default; a record that
// fits runs no default. Each row's lines are stated whole.
type Repair = readonly [
  name: string,
  source: string,
  hosts: Readonly<Record<string, SerializableRuntimeValue>>,
  stored: readonly RuntimeScriptStorageEntrySnapshot[],
  lines: readonly Expected[],
];

/** `fromJson`'s rows, as a call or a file store (`way`); `wrongKind` is text that gives no record, warning `wrongCode`. */
function fromJsonRows(
  files: string,
  way: string,
  wrongKind: string,
  wrongCode: string | null,
): Repair[] {
  const source = fromJson(files);
  const at = `fromJson(g${files}, default: {a: 1, b: f()})`;
  return [
    [
      `a fromJson ${way} lacking a field`,
      source,
      { h: "x", g: '{"a": 5}' },
      [],
      repaired(null, at, "5", "x"),
    ],
    [
      `a fromJson ${way}'s misfit field`,
      source,
      { h: "x", g: '{"a": "bad", "b": "y"}' },
      [],
      repairedField("TSW020", at, "1", "y"),
    ],
    [
      `a fromJson ${way} of ${wrongKind}`,
      source,
      { h: "x", g: wrongKind },
      [],
      repaired(wrongCode, at, "1", "x"),
    ],
    [
      `a fromJson ${way} that fits, its default not run`,
      source,
      { h: "x", g: '{"a": 2, "b": "q"}' },
      [],
      [...says("2", "q"), closing()],
    ],
  ];
}

const LOAD_AT = 'load("p", default: {a: 1, b: f()})';

const REPAIRS: readonly Repair[] = [
  [
    "a load's repaired default, nothing stored",
    LOADED,
    { h: "x", g: null },
    [],
    repaired(null, LOAD_AT, "1", "x"),
  ],
  [
    "a stored record's misfit field",
    LOADED,
    { h: "x", g: null },
    [{ key: "p", value: record({ a: "bad", b: "y" }) }],
    repairedField("TSW016", LOAD_AT, "1", "y"),
  ],
  [
    "a stored value that is no record",
    LOADED,
    { h: "x", g: null },
    [{ key: "p", value: "zzz" }],
    repaired("TSW016", LOAD_AT, "1", "x"),
  ],
  [
    "a stored record that fits, its default not run",
    LOADED,
    { h: "x", g: null },
    [{ key: "p", value: record({ a: 2, b: "q" }) }],
    [...says("2", "q"), closing()],
  ],
  [
    "a nested record lacking a field, the stored fields its default lacks kept",
    `${WAITING_F}let p = load("p", default: {inner: {a: 1, b: f()}})\nsay toJson(p, files: false), instant`,
    { h: "x", g: null },
    [{ key: "p", value: record({ outerExtra: 9, inner: record({ innerExtra: 8, a: 5 }) }) }],
    repairedField(
      "TSW016",
      'load("p", default: {inner: {a: 1, b: f()}})',
      '{"outerExtra":9,"inner":{"innerExtra":8,"a":5,"b":"x"}}',
    ),
  ],
  [
    "a load's default not fitting (TSR058)",
    LOADED_OBJECT,
    { h: 3, g: null },
    [],
    [...waitedIn("f", "f()"), fault("TSR058", "default", "f()"), EMPTY],
  ],
  [
    "a load's null default, which the let refuses (TSR058)",
    LOADED_OBJECT,
    { h: null, g: null },
    [],
    [...waitedIn("f", "f()"), fault("TSR058", "store", 'load("p", default: f())'), EMPTY],
  ],
  ...fromJsonRows(", files: false", "call", "bad", null),
  [
    "a fromJson's default not fitting (TSR058)",
    fromJsonObject(", files: false"),
    { h: 3, g: "bad" },
    [],
    [...waitedIn("f", "f()"), fault("TSR058", "default", "f()"), EMPTY],
  ],
  ...fromJsonRows("", "file store", "[1]", "TSW020"),
];

test("a load's or a fromJson's default that repairs a record runs only where the record needs it, plain, restored at each stop and forked", async () => {
  for (const [name, source, globals, scriptStorage, lines] of REPAIRS) {
    const plan = candidate(source);
    assert.ok(
      plan.instructions.some((each) => each.kind === "storeTemporary" && each.repair !== undefined),
      name,
    );
    assert.equal(
      await wrongRow({
        files: `${source}\nexit`,
        plan,
        fresh: { seed: 7, globals, persistentScriptStorage: true, scriptStorage },
        lines,
        stores: { storage: stored(scriptStorage) },
        ways: name.endsWith("not run") ? PLAIN : WAYS,
      }),
      null,
      name,
    );
  }
});
