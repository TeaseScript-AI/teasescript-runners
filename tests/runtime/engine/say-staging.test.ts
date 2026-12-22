import assert from "node:assert/strict";
import baseTest from "node:test";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { ExpressionPlan, InstructionPlan, SayInstruction } from "../../../src/plan/model.js";
import { withRegexWorkLimit } from "../../../src/regex-engine.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { sayStagesSelectively } from "../../../src/plan/say-staging.js";
import { CLOCK_CONTRACTS, TEMPORAL_METHODS } from "../../../src/temporal-builtins.js";
import { TEXT_METHODS } from "../../../src/text-operations.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/*
 * A say whose expressions only read state stages on copies of the few parts it changes in place instead of a deep copy
 * of the whole state. Which says may, and that a say rejected after its expressions ran keeps nothing, on a session of
 * generated code.
 */

const DECLARATIONS = [
  'let items = ["a", "b", "c"]',
  'let lookup = dict { "a": 1, "b": 2 }',
  'let person = { name: "Ann", age: 30 }',
  "let count = 3",
  "let done = false",
  "let pause = 1 s",
  'let tint = "blue"',
  'let mixed: (integer | string)[] = [1, "a"]',
  "let durations = [1 s, 2 s]",
  "function twice(value) {\n  return value * 2\n}",
  'function grow {\n  items.add("d")\n  return 1\n}',
];

function says(plan: InstructionPlan): SayInstruction[] {
  return plan.instructions.filter((instruction) => instruction.kind === "say");
}

function staging(
  lines: readonly string[],
  builtins: readonly string[] = [],
  warnings: readonly string[] = [],
): boolean[] {
  const plan = compileValidPlan(
    [...DECLARATIONS, ...lines, "exit"].join("\n"),
    { builtins },
    warnings,
  );
  return says(plan).map(sayStagesSelectively);
}

test("a say whose expressions only read, compute, and draw stages selectively", () => {
  const lines = [
    "say count",
    "say person.name",
    "say items[0]",
    'say lookup["b"]',
    'say "${person.name} has ${count * 2 + 1} of ${items.length}, ${count > 2}, ${-count}, ${not done}"',
    "say (count)",
    "say mixed[0] is integer",
    'say [count, 2]\nsay { a: count }\nsay set[1, count]\nsay dict { "k": count }',
    "say 2 s\nsay count s",
    'say items.random\nsay "${items}"\nsay random()\nsay randomInteger(1..=6)',
    'say person.name.uppercase()\nsay items.join(", ")\nsay items.take(2)\nsay items.contains("a")',
    'say lookup.get("z", default: 0)\nsay lookup.keys\nsay toString(count)\nsay max(count, 5)',
    // JSON and Base64 without files, and hashText, only read their arguments.
    'say toJson(lookup, files: false)\nsay "${fromJson(toJson(person, files: false), default: null, files: false)}"',
    'say toBase64(person.name)\nsay fromBase64("QW5u", default: "")\nsay hashText(person.name)',
    'say (load "k", default: count)',
    // A user function runs in instructions before the say, which reads its result.
    'say "${twice(count)}"',
    'say "x", pause\nsay "x", 2 s\nsay prose(color: tint) "x"',
    // Regex searches only read their text and regex, and a regex is a plain value (V30 §8).
    "say /a+/i\nsay toRegex(tint, default: null)\nsay tint.matches(/b.*/)\nsay tint.contains(/u/)",
    "say tint.find(/[aeiou]/)\nsay tint.capture(/(b)(l)?/)\nsay tint.indexOf(/e/)",
    'say tint.findAll(/[aeiou]/)\nsay tint.split(/u/)\nsay tint.replace(/(b)/, "$1$1")\nsay tint.lastIndexOf(/e/)',
  ];
  // (the parse's value may be a dict, which `${...}` cannot show: its one warning, V30 §13 "JSON and Base64")
  const results = staging(lines, [], ["TSV042"]);
  assert.equal(results.length, 46);
  assert.deepEqual(
    results.flatMap((admitted, index) => (admitted ? [] : [index])),
    [],
  );
});

test("a say that calls a method of text stages selectively, unless a list's method of that name changes the list", () => {
  const argument = {
    text: '"b"',
    textOrRegex: '"b"',
    regex: "/b/",
    position: "0",
    count: "1",
  } as const;
  const lines = Object.entries(TEXT_METHODS).map(
    ([name, method]) =>
      `say tint.${name}(${method.parameters.map((parameter) => argument[parameter.kind]).join(", ")})`,
  );
  // Every method of text only reads, but `reverse` reverses a list in place, and the plan does not know the receiver.
  assert.deepEqual(
    staging(lines),
    Object.keys(TEXT_METHODS).map((name) => name !== "reverse"),
  );
});
test("a say that reads the clock or calls a method of a date or time value stages selectively", () => {
  // A clock read reads the session clock, and a method of a date or time value only reads it (see `ClockFunction` and
  // `TemporalMethod`); neither changes a value.
  const clock = Object.keys(CLOCK_CONTRACTS).map((name) => `say ${name}()`);
  const value = {
    date: "getDate()",
    time: "getTime()",
    datetime: "getDateTime()",
    absoluteDateTime: "getAbsoluteDateTime()",
  } as const;
  const methods = Object.entries(TEMPORAL_METHODS).flatMap(([name, method]) =>
    method.receivers.map((kind) => `say ${value[kind]}.${name}()`),
  );
  const results = staging([...clock, ...methods]);
  assert.equal(results.length, clock.length + methods.length);
  assert.ok(results.every(Boolean));
});

test("a say whose expressions may change state, or whose calls are unknown, stages deeply", () => {
  const lines = [
    "say items.removeFirst()",
    "say items.removeLast()",
    "say items.removeAt(0)",
    'say lookup.remove("a")',
    'say "${count} ${items.removeFirst()}"',
    "say items.join(items.removeFirst())",
    // The call after it prepares a reference to the receiver.
    "say items.join(toString(grow()))",
    'say "x", durations.removeFirst()',
    "say host(count)",
  ];
  assert.deepEqual(
    staging(lines, ["host"]),
    lines.map(() => false),
  );

  // Each method that changes a collection or a handle, called in place of a read; a say can show few of their results.
  const [say] = says(compileValidPlan(`${DECLARATIONS.join("\n")}\nsay items\nexit`));
  const receiver = say!.value;
  const span = receiver.span;
  const withValue = (value: ExpressionPlan): SayInstruction => ({ ...say!, value });
  const method = (name: string): ExpressionPlan => ({
    kind: "call",
    callee: { kind: "property", object: receiver, name, span },
    arguments: [],
    span,
  });
  for (const name of [
    "add",
    "addAll",
    "remove",
    "removeAt",
    "removeFirst",
    "removeLast",
    "clear",
    "sort",
    "shuffle",
    "reverse",
    "pause",
    "resume",
    "stop",
  ])
    assert.equal(sayStagesSelectively(withValue(method(name))), false, name);
  assert.equal(sayStagesSelectively(withValue(method("join"))), true, "join reads");
  assert.equal(
    sayStagesSelectively(withValue({ kind: "preparedReference", temporaryId: 1, span })),
    false,
    "a prepared reference",
  );
  // EVIDENCE: JSON gives a node of a kind that no plan has, which stands for a kind added later.
  const unknownKind = JSON.parse(JSON.stringify({ kind: "unknown", span })) as ExpressionPlan;
  assert.equal(sayStagesSelectively(withValue(unknownKind)), false, "an unknown kind");
});

/**
 * `source` played on its generated code at zero reading time with `seed` to its end, failing; inside `within` when
 * given: its events, its view and its state; `source` gives `warnings`, with the host functions `builtins`.
 */
async function failedPlay(
  source: string,
  within: (play: () => GeneratedRuntimeSession) => GeneratedRuntimeSession = (play) => play(),
  warnings: readonly string[] = [],
  builtins: NonNullable<Parameters<typeof createFreshGeneratedSession>[2]> = {},
) {
  const names = Object.keys(builtins);
  const plan = compileValidPlan(source, names.length === 0 ? {} : { builtins: names }, warnings);
  const build = await loadPlay(plan, generateJavaScript(plan));
  let events: readonly GeneratedEvent[] = [];
  const session = within(() => {
    const played = createFreshGeneratedSession(
      build,
      { seed: 77, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 },
      names.length === 0 ? undefined : builtins,
    );
    events = played.run().events;
    return played;
  });
  assert.equal(session.view().status, "failed");
  return { events, view: session.view(), state: session.inspectState().state };
}

// Both stagings agreeing is the build's choice per place (`entries/prepared-say-text`, "a build takes each place's say
// staging once"); what a failed say gives back, against today's, is `entries/say-rollback`'s.

const [ITEMS, LOOKUP, , COUNT, , , TINT] = DECLARATIONS;

test("a say rejected after its expressions ran keeps nothing", async () => {
  // The failing pacing and index come from the host, so that the compiler cannot know them.
  const host = { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! };
  const pacing = "let pacing: duration = dynamic(-1 s)";
  // [the source, its warnings]
  for (const [source, warnings] of [
    // Draws and a dict lookup, then a pacing that fails.
    [
      [ITEMS, LOOKUP, pacing, 'say "${items.random} ${random()} ${lookup["a"]}", pacing'],
      ["TSV041"],
    ],
    // A draw, then an index that fails; an index from outside gets the warning of V30 §13.
    [[ITEMS, 'say "${random()} ${items[dynamic(3)]}"'], ["TSV043"]],
    // A speaker warning, then a pacing that fails.
    [["speaker vera { }", COUNT, pacing, 'say as vera "${count}", pacing'], ["TSV041"]],
    // A message handle, then a pacing that fails.
    [[COUNT, pacing, 'let line = say "${count}", pacing'], ["TSV041"]],
  ] as const) {
    const { events, state } = await failedPlay(
      [...source, "exit"].join("\n"),
      undefined,
      warnings,
      host,
    );
    assert.deepEqual(
      events.map((event) => event.kind),
      ["runtimeFailure"],
    );
    assert.equal(state.rng.state, 77);
    assert.deepEqual(state.warnedSpeakerIds, []);
    assert.deepEqual(state.liveMessages, []);
  }
  // A draw, then a regex operation that needs too much work (V30 §8).
  const { view, state } = await failedPlay(
    [TINT, 'say "${random()} ${tint.findAll(/./)}"', "exit"].join("\n"),
    (play) => withRegexWorkLimit(100, play),
  );
  assert.equal(view.failure?.code, "TSR087");
  assert.equal(state.rng.state, 77);
});

test("a say rejected for 'speaker' without a speaker keeps nothing", async () => {
  // The default speaker is set only on a path that does not run, so the say has none. The compile warns at each read of
  // the speaker's title, a speaker's property known only when the script runs, and at that path (TSV065).
  const unset = ['speaker vera { title: "Miss" }', "if done {\n  speaker vera\n}"];
  const reads = [
    ['say "${random()} ${speaker.title}"', ["TSV042", "TSV043", "TSV065"]],
    [
      'let line = say "${items.random} ${speaker.title.uppercase()}"',
      ["TSV043", "TSV043", "TSV065"],
    ],
  ] as const;
  assert.deepEqual(
    staging(
      [...unset, ...reads.map(([read]) => read)],
      [],
      ["TSV042", "TSV043", "TSV043", "TSV043", "TSV065"],
    ),
    [true, true],
  );
  for (const [read, warnings] of reads) {
    const { events, view, state } = await failedPlay(
      [...DECLARATIONS, ...unset, read, "exit"].join("\n"),
      undefined,
      warnings,
    );
    assert.deepEqual(
      events.map((event) => event.kind),
      ["runtimeFailure"],
    );
    assert.equal(view.failure?.code, "TSR071");
    assert.equal(state.rng.state, 77);
    assert.equal(state.contextualSpeaker, null);
    assert.deepEqual(state.liveMessages, []);
  }
});
