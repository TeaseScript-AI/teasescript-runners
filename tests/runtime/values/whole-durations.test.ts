import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { admitScriptStorageEntries } from "../../../src/runtime/host-data/script-storage.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import {
  admitExternalValue,
  validateCapturedSerializableValue,
} from "../../../src/runtime/values/serializable-values.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A duration is whole milliseconds when it is made (#4130): what a host, a built-in or a store hands the runtime is made
// whole when it comes in.

const FRESH = { seed: 7, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 };

/** Data as a host or a store gives it: plain JSON, which may hold a fractional duration. */
type Data = PlainData;
const duration = (milliseconds: number): Data => ({ kind: "duration", milliseconds });
const calendar = (days: number, milliseconds: number): Data => ({
  kind: "calendarDuration",
  months: 0,
  days,
  milliseconds,
});
const list = (...items: Data[]): Data => ({ kind: "list", items });
const set = (...items: Data[]): Data => ({ kind: "set", items });
const dict = (...entries: [string, Data][]): Data => ({
  kind: "dict",
  entries: entries.map(([key, value]) => ({ key, value })),
});

type Session = ReturnType<typeof createFreshGeneratedSession>;
/** A host's built-in function. */
type Builtin = NonNullable<Parameters<typeof createFreshGeneratedSession>[2]>[string];

/** What `source` says, given `fresh` options and host built-ins. */
async function said(
  source: string,
  fresh: { readonly globals?: Record<string, Data>; readonly scriptStorage?: Data },
  builtins: Record<string, Builtin> = {},
  operate: (session: Session) => void = () => undefined,
): Promise<string[]> {
  const plan = compileValidPlan(source, {
    builtins: Object.keys(builtins),
    globals: Object.keys(fresh.globals ?? {}),
  });
  const build = await loadPlay(plan, generateJavaScript(plan));
  // EVIDENCE: test: a host's data as plain JSON, which may hold a fraction the runtime admits.
  const options = JSON.parse(JSON.stringify({ ...FRESH, ...fresh })) as FreshRuntimeOptions;
  const session = createFreshGeneratedSession(build, options, builtins);
  const events = [...session.run().events];
  operate(session);
  events.push(...session.run().events);
  return events.flatMap((event) =>
    event.kind === "say"
      ? [event.text]
      : event.kind === "runtimeFailure"
        ? [`${event.code}: ${event.message}`]
        : [],
  );
}

test("a host's global and a built-in's result are made whole as they come in", async () => {
  const source = [
    "say toJson(hostDuration), instant",
    "say toJson(hostList()), instant",
    "say toJson(hostSet()), instant",
    "exit",
  ].join("\n");
  const texts = await said(
    source,
    { globals: { hostDuration: duration(0.6) } },
    {
      // EVIDENCE: test: a host function may return any data; the runtime admits it.
      hostList: (() => list(duration(1.5), duration(-0.5))) as Builtin,
      // EVIDENCE: test: as above.
      hostSet: (() => set(duration(0.6), duration(2), duration(1))) as Builtin,
    },
  );
  const expected = ["1", "[2,-1]", "[1,2]"];
  assert.deepEqual(texts, expected);
});

test("stored and edited values are made whole as they come in", async () => {
  const source = [
    'say toJson(load "kept", default: 0 ms), instant',
    "wait 1 ms",
    'say toJson(load "edited", default: 0 ms), instant',
    "exit",
  ].join("\n");
  const texts = await said(
    source,
    { scriptStorage: [{ key: "kept", value: duration(0.6) }] },
    {},
    (session) => {
      session.applyExternalStorageEdit({ key: "edited", value: duration(2.5) });
      session.observeTime(1, []);
    },
  );
  assert.deepEqual(texts, ["1", "3"]);
  // What was refused before stays refused: an invalid key first.
  assert.equal(
    admitScriptStorageEntries([{ key: 1, value: { kind: "duration" } }], "entries"),
    "entries[0].key must be a string.",
  );
});

test("admission keeps the first of members that become equal, refuses what was refused before, and keeps prints in step", () => {
  const admitted = (value: Data) => admitExternalValue(value, null);
  // The first of two members that become equal stays: an outer set compares its inner sets once each is deduplicated.
  assert.deepEqual(admitted(set(duration(0.6), duration(1), duration(2))), {
    value: set(duration(1), duration(2)),
    failure: null,
  });
  assert.deepEqual(
    admitted(set(set(duration(0.6), duration(2)), set(duration(2), duration(1)))).value,
    set(set(duration(1), duration(2))),
  );
  // A set's prints are dropped with its members, so the outer set sees its two inner sets as equal.
  assert.deepEqual(
    admitted(
      set(
        set(list(duration(1)), list(duration(0.6)), list(duration(2))),
        set(list(duration(1)), list(duration(2))),
      ),
    ).value,
    set(set(list(duration(1)), list(duration(2)))),
  );
  // Nested values and a calendar duration's offset are made whole, a half away from zero: -0.5 is -1 and -0.4 is 0.
  assert.deepEqual(
    admitted(dict(["a", list(calendar(1, 0.6), calendar(1, -0.5), duration(-0.4))])).value,
    dict(["a", list(calendar(1, 1), calendar(1, -1), duration(0))]),
  );
  // What was refused before stays refused, with its message: a duplicate, a malformed record.
  assert.equal(
    admitted(set(duration(0.6), duration(2), duration(2))).failure,
    "$.items contains a duplicate member.",
  );
  assert.equal(
    admitted({ kind: "duration", milliseconds: 0.6, unit: "ms" }).failure,
    "$ contains a malformed duration.",
  );
  // A session's own data is never made whole: it is refused.
  assert.equal(
    validateCapturedSerializableValue(calendar(1, 0.6)),
    "$ contains a calendar duration that is not a whole number of milliseconds.",
  );
});

/** Admission's deterministic work: print parts, exact key length and member moves. */
type Work = { parts: number; keys: number; moves: number };

/** Admission's deterministic work on `value`, which it must accept. */
function admissionWork(value: Data): Work {
  return withValidationTestStatistics((finish) => {
    assert.equal(admitExternalValue(value, null).failure, null);
    const counts = finish().counts;
    return {
      parts: counts["setValidationPrintParts"] ?? 0,
      keys: counts["setValidationExactKeyLength"] ?? 0,
      moves: counts["admissionMemberMoves"] ?? 0,
    };
  });
}

/**
 * A set of `width` members, `drops` of them later ones that round to an earlier one's amount, each a duration or a dict
 * of `size` entries holding it beside entries of one length, below `depth - 1` sets of one member.
 */
function droppingSet(width: number, drops: number, depth: number, size: number): Data {
  const kept = width - drops;
  const amounts = [
    ...Array.from({ length: kept }, (_, index) => index + 1),
    ...Array.from(
      { length: drops },
      (_, index) => (index % kept) + 1 + (0.4 * (index + 1)) / (drops + 1),
    ),
  ];
  const member = (amount: number): Data =>
    size === 0
      ? duration(amount)
      : dict(
          ["a", duration(amount)],
          ...Array.from({ length: size - 1 }, (_, index): [string, Data] => [
            String(index).padStart(4, "0"),
            duration(1),
          ]),
        );
  let value = set(...amounts.map(member));
  for (let level = 1; level < depth; level += 1) value = set(value);
  return value;
}

// Admission's work is the base's validation of the value as given, a second walk of the same kind over the value made
// whole, and one compaction pass over each changed set (#4130). The second walk's exact keys are not linear: one
// `valueKey` of each member of a print that two or more of a set's members share, which sorts its parts (the next
// test). Every other term is linear, which this one measures on members whose parts are already in order.
test("admission's linear work grows no faster than its value: by width, depth, member size, and the members dropped", () => {
  const ratio = (larger: number, smaller: number) => (smaller === 0 ? larger : larger / smaller);
  // Each count of work at twice the width, or twice the member size, is at most about twice as large.
  const doubling = (label: string, smaller: Work, larger: Work) => {
    for (const count of ["parts", "keys", "moves"] as const)
      assert.ok(ratio(larger[count], smaller[count]) <= 2.1, `${label}: ${count}`);
  };
  for (const depth of [1, 8])
    for (const size of [0, 4])
      for (const drops of ["none", "one", "half", "all but one"] as const) {
        const dropped = (width: number) =>
          drops === "none" ? 0 : drops === "one" ? 1 : drops === "half" ? width / 2 : width - 1;
        const [smaller, larger] = [128, 256].map((width) =>
          admissionWork(droppingSet(width, dropped(width), depth, size)),
        );
        doubling(`depth ${depth}, size ${size}, drops ${drops}`, smaller!, larger!);
      }
  // A member's size: its print and its exact key grow with it.
  const [smaller, larger] = [8, 16].map((size) => admissionWork(droppingSet(128, 64, 1, size)));
  doubling("member size", smaller!, larger!);
});

/** `parts` labels, in a fixed shuffled order, or reversed. */
function shuffledLabels(parts: number, reversed: boolean): string[] {
  let seed = 713;
  const labels = Array.from({ length: parts }, (_, index) => index.toString(16).padStart(4, "0"));
  for (let index = labels.length - 1; index > 0; index -= 1) {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    const other = seed % (index + 1);
    [labels[index], labels[other]] = [labels[other]!, labels[index]!];
  }
  return reversed ? labels.reverse() : labels;
}

/** A member of `parts` parts in shuffled (or reversed) order, its first label holding `amount` ms, by `kind`. */
function sortedMember(
  kind: "dict" | "object" | "lists",
  amount: number,
  reversed: boolean,
  parts = 64,
): Data {
  const labels = shuffledLabels(parts, reversed);
  const part = (label: string): Data => (label === "0000" ? duration(amount) : "value");
  if (kind === "dict") return dict(...labels.map((label): [string, Data] => [label, part(label)]));
  if (kind === "object")
    return { kind: "object", properties: labels.map((name) => ({ name, value: part(name) })) };
  return set(
    ...labels.map((label) =>
      list(label === "0000" ? duration(amount) : duration(parseInt(label, 16) + 9)),
    ),
  );
}

/** The parts `valueKey` sorts in `value`: each dict's entries, object's properties and set's members, at every depth. */
function sortedParts(value: Data): number {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return 0;
  const children = (items: Data): Data[] => (Array.isArray(items) ? items : []);
  switch (value["kind"]) {
    case "list":
      return children(value["items"]!).reduce<number>((sum, item) => sum + sortedParts(item), 0);
    case "set":
      return children(value["items"]!).reduce<number>(
        (sum, item) => sum + 1 + sortedParts(item),
        0,
      );
    case "dict":
    case "object": {
      const parts = children(value[value["kind"] === "dict" ? "entries" : "properties"]!);
      return parts.reduce<number>((sum, part) => {
        const inner =
          typeof part === "object" && part !== null && !Array.isArray(part) ? part["value"] : null;
        return sum + 1 + sortedParts(inner ?? null);
      }, 0);
    }
    default:
      return 0;
  }
}

/** The exact-key work of validating `value` by `validate`. */
function exactKeyWork(validate: () => void): { keys: number; length: number; sorted: number } {
  return withValidationTestStatistics((finish) => {
    validate();
    const counts = finish().counts;
    return {
      keys: counts["setValidationExactKeys"] ?? 0,
      length: counts["setValidationExactKeyLength"] ?? 0,
      sorted: counts["setValidationExactKeySorted"] ?? 0,
    };
  });
}

test("admission keys each member of a shared print once, and sorts at most twice the parts of the members it drops", () => {
  // One pair made equal costs what strict validation pays to refuse the same pair as an existing duplicate: two keys,
  // each sorting its member's 64 parts.
  for (const kind of ["dict", "object", "lists"] as const) {
    const admitting = exactKeyWork(() =>
      admitExternalValue(set(sortedMember(kind, 1, false), sortedMember(kind, 0.75, true)), null),
    );
    assert.deepEqual(
      admitting,
      exactKeyWork(() =>
        validateCapturedSerializableValue(
          set(sortedMember(kind, 1, false), sortedMember(kind, 1, true)),
        ),
      ),
      kind,
    );
    assert.deepEqual(
      [admitting.keys, admitting.sorted],
      [2, 2 * sortedParts(sortedMember(kind, 1, false))],
      kind,
    );
  }
  // Two pairs, a print of three members made equal, a pair of lists' sets, and a nested pair: the inner pair collapses,
  // and then its set equals the outer one beside it.
  const dropped = [
    sortedMember("dict", 0.75, true),
    sortedMember("object", 0.75, true),
    sortedMember("object", 3.4, true),
    sortedMember("object", 2.6, false),
    sortedMember("lists", 0.75, true),
    set(sortedMember("dict", 5, true)),
  ];
  const value = set(
    sortedMember("dict", 1, false),
    dropped[0]!,
    sortedMember("object", 1, false),
    dropped[1]!,
    sortedMember("object", 3, false),
    dropped[2]!,
    dropped[3]!,
    sortedMember("lists", 1, false),
    dropped[4]!,
    set(sortedMember("dict", 5, false), sortedMember("dict", 4.6, true)),
    dropped[5]!,
  );
  const admitted = admitExternalValue(value, null);
  assert.equal(admitted.failure, null);
  // EVIDENCE: test: an admitted set's value is a set record.
  assert.equal((admitted.value as { items: unknown[] }).items.length, 5);
  const work = exactKeyWork(() => admitExternalValue(value, null));
  // The shared prints: 2 + 2 + 3 + 2 at the top, 2 inside the nested set, then the outer pair of sets: 2.
  assert.equal(work.keys, 13);
  // The inner set's later member is dropped too, before its set is compared.
  const droppedParts = dropped.reduce<number>((sum, member) => sum + sortedParts(member), 0) + 64;
  assert.ok(
    work.sorted <= 2 * droppedParts,
    `${work.sorted} parts sorted, ${droppedParts} dropped`,
  );
});
test("a number written apart from its unit is made whole: a wait or a one-shot timer made 0 takes a written 0's path", async () => {
  // A wait of 1.6 ms waits 2 ms; one of 0.4 ms continues at once; a one-shot timer of 0.4 ms expires at once.
  const plan = compileValidPlan(
    'function pick(value) {\n    return value\n}\nlet x = pick(1.6)\nwait x ms\nsay "waited", instant\nlet y = pick(0.4)\nwait y ms\nsay "at once", instant\ntimer async y ms { say "tick", instant }\nsay "body", instant\nwait 1 ms\nexit',
  );
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, FRESH);
  const sayings = (events: readonly ({ kind: string } & Partial<{ text: string }>)[]) =>
    events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const steps = [sayings(session.run().events)];
  for (const nowMs of [1.9, 2, 3])
    steps.push(sayings([...session.observeTime(nowMs, []).events, ...session.run().events]));
  assert.deepEqual(steps, [[], [], ["waited", "at once", "tick", "body"], []]);
});

test("work due at one scene time keeps its order once lengths are whole", async () => {
  const pick = "function pick(value) {\n    return value\n}\n";
  for (const [source, expected] of [
    // A 0.9 ms timer and a 0.6 ms wait are both 1 ms: the timer, requested first, runs first.
    [
      `${pick}let a = pick(0.9)\nlet b = pick(0.6)\ntimer async a ms { say "timer", instant }\nwait b ms\nsay "after", instant\nwait 5 ms\nexit`,
      ["timer", "after"],
    ],
    // A timer made 0 expires before the statement after it: the test above.
    // Two timers made in one statement run in the order they were made.
    [
      'function first { timer async 1 ms { say "first", instant }\n return 1 }\nfunction second { timer async 1 ms { say "second", instant }\n return 2 }\nlet pair = first() + second()\nwait 1 ms\nsay "after", instant\nwait 5 ms\nexit',
      ["first", "second", "after"],
    ],
  ] as const) {
    const plan = compileValidPlan(source);
    const build = await loadPlay(plan, generateJavaScript(plan));
    const session = createFreshGeneratedSession(build, FRESH);
    const events = [...session.run().events, ...session.observeTime(1, []).events];
    events.push(...session.run().events);
    const texts = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    assert.deepEqual(texts, expected, source);
  }
});
