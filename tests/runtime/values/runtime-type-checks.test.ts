import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import baseTest from "node:test";

import type { InstructionPlan } from "../../../src/index.js";
import { listHasPosition } from "../../../src/runtime/values/collection-operations.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { GeneratedRuntimeSession } from "../../../src/runtime/chain/session.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import {
  freshPlay,
  playContinued,
  playValid,
  type PlayOptions,
} from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The script's own identity function; the compiler types its result from its argument (V30).
const PICK = "function pick(value) {\n    return value\n}\n";

/** A host function that gives back its argument, so `pick(...)` gives a value that comes from the host. */
function host(warnings: readonly string[]): PlayOptions {
  return { builtins: { pick: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

function failure(source: string, options: PlayOptions = {}) {
  const fault = playValid(source, options).failure;
  return fault === null
    ? null
    : [fault.code, fault.message, source.slice(fault.span.start.offset, fault.span.end.offset)];
}

test("a stop in a start value advises what works there: a call in the story, or 'otherwise' (#8504)", () => {
  const round = "Round the number with the floor, round or ceil function";
  const story = "in the story: a start value cannot call a function.";
  const global = `${story} If 'p' is a 'global const', change that to 'global' first.`;
  const cell = "speaker shop {\n  p: [1, hostValue]\n}\nexit";
  // (no warning announces a built-in field's stop, #8089)
  const field = "speaker shop {\n  gender: hostValue\n}\nexit";
  const typed = "global p: integer = hostValue\nexit";
  const fallback =
    "global n: integer? = null\nspeaker shop {\n  p: [1, n otherwise hostValue]\n}\nexit";
  for (const [source, hostValue, advice] of [
    [cell, 2.5, `${round} ${story}`],
    [cell, "5", `Convert the text with the toInteger function ${story}`],
    [cell, null, "Give a value to use instead of null with 'otherwise'."],
    [field, null, "Give a value to use instead of null with 'otherwise'."],
    [cell.replace("1", "1.5"), "5", `Convert the text with the toNumber function ${story}`],
    [cell.replace("1", "true"), "true", `Convert the text with the toBoolean function ${story}`],
    [typed, 2.5, `${round} ${global}`],
    [typed.replace("global", "global const"), 2.5, `${round} ${global}`],
    [fallback, 2.5, `${round} ${story}`],
    ['global p: integer = load("k", default: hostValue)\nexit', 2.5, `${round} ${global}`],
    ["let p: integer = hostValue\nexit", 2.5, `${round} first.`],
  ] as const) {
    const warnings = source === field ? [] : (["TSV041"] as const);
    const fault = failure(source, { globals: { hostValue }, warnings });
    assert.equal(fault?.[0], "TSR058", source);
    assert.ok(fault[1]!.endsWith(`. ${advice}`), `${source}: ${fault[1]}`);
  }
});

test("each typed place rejects a value of another type that the compiler cannot know", () => {
  for (const [statements, message, span] of [
    [
      'let count: integer = pick("x")',
      `'count' holds a whole number (integer), so it cannot take text (string) "x".`,
      'pick("x")',
    ],
    [
      'let count: integer = pick("3")',
      `'count' holds a whole number (integer), so it cannot take text (string) "3". Convert the text with the toInteger function.`,
      'pick("3")',
    ],
    [
      "let count = 1\ncount = pick(2.5)",
      "'count' holds a whole number (integer), so it cannot take 2.5. Round the number with the floor, round or ceil function first.",
      "pick(2.5)",
    ],
    [
      'let items = [1, 2]\nitems[1] = pick("x")',
      `An element of 'items' holds a whole number (integer), so it cannot take text (string) "x".`,
      'pick("x")',
    ],
    [
      'let door = { locked: true }\ndoor.locked = pick("no")',
      `'door.locked' holds true or false (boolean), so it cannot take text (string) "no".`,
      'pick("no")',
    ],
    [
      'let items = [1]\nitems.add(pick("x"))',
      `An element of 'items' holds a whole number (integer), so it cannot take text (string) "x".`,
      'pick("x")',
    ],
    [
      'let tags = set["a"]\ntags.add(pick(1))',
      "An element of 'tags' holds text (string), so it cannot take 1. To use the value as text, put the value into a text with interpolation.",
      "pick(1)",
    ],
    [
      // (an element `addAll` adds takes no fix hint, #1683)
      'let items = [1]\nitems.addAll(pick(["3"]))',
      `An element of 'items' holds a whole number (integer), so it cannot take text (string) "3".`,
      'pick(["3"])',
    ],
    [
      'function rest(seconds: number = pick("long")) {\n    return seconds\n}\nrest()',
      `Parameter 'seconds' of 'rest' holds a number, so it cannot take text (string) "long".`,
      'pick("long")',
    ],
    [
      "function score(base): integer {\n    return pick(base)\n}\nscore(2.5)",
      "The result of 'score' holds a whole number (integer), so it cannot take 2.5. Round the number with the floor, round or ceil function first.",
      "pick(base)",
    ],
  ] as const) {
    assert.deepEqual(
      failure(`${statements}\nexit`, host(["TSV041"])),
      ["TSR058", message, span],
      statements,
    );
  }
  // A default does not type its parameter (ADR 0021 rule 1.5), so a number given by name passes.
  assert.equal(
    failure(
      "function shout(times = 1) {\n    return times\n}\nshout(times: pick(0.5))\nexit",
      host([]),
    ),
    null,
  );
});

test("a compound store of a number into a variable that held a whole number is checked when it runs", () => {
  // A value from outside: the script's own `pick(0.5)` would make 'count' a number (V30 §12).
  assert.deepEqual(
    failure("let count = 1\ncount += half\nexit", {
      globals: { half: 0.5 },
      warnings: ["TSV041", "TSV043"],
    }),
    [
      "TSR058",
      "'count' holds a whole number (integer), so it cannot take 1.5. Round the number with the floor, round or ceil function first.",
      "count += half",
    ],
  );
});

test("a return of a host value leaves an inferred result unknown, so the receiving place checks it", () => {
  const source =
    'function level(known: boolean) {\n    if known {\n        return 1\n    }\n    return pick("high")\n}\nlet count: integer = level(false)\nexit';
  assert.deepEqual(failure(source, host(["TSV041"])), [
    "TSR058",
    `'count' holds a whole number (integer), so it cannot take text (string) "high".`,
    "level(false)",
  ]);
});

test("an arithmetic operand that is not a number names the operand, the value, and the fix", () => {
  for (const [statements, message, span, warnings] of [
    [
      "function share(total, count) {\n    return total / count\n}\nsay share(10, pick(null))",
      "'total / count' needs a number for 'count', but received null. Check that 'count' is not null before using it.",
      "count",
      ["TSV043"],
    ],
    [
      'say 2 * pick("3")',
      "'*' needs a number on its right side, but received text (string) \"3\". Convert the text with the toNumber function.",
      'pick("3")',
      ["TSV043"],
    ],
    [
      'let level = pick("high")\nsay -level',
      "'-level' needs a number for 'level', but received text (string) \"high\". Use a number instead.",
      "level",
      ["TSV043"],
    ],
    [
      "let last = pick(null)\nfor step in 1..last {\n}",
      "'1..last' needs a number for 'last', but this is null. Check that 'last' is not null before using it.",
      "last",
      ["TSV010"],
    ],
  ] as const) {
    assert.deepEqual(
      failure(`${statements}\nexit`, host(warnings)),
      ["TSR027", message, span],
      statements,
    );
  }
});

test("a condition, comparison, or loop value of the wrong kind names the value and the fix", () => {
  for (const [statements, code, message, span, warnings] of [
    [
      "let ready = pick(null)\nif ready {\n}",
      "TSR026",
      "A condition must be true or false (boolean), but 'ready' is null. Compare it instead, such as 'ready == true'.",
      "ready",
      ["TSV043"],
    ],
    [
      "let count = pick(3)\nwhile count {\n}",
      "TSR026",
      "A condition must be true or false (boolean), but 'count' is 3. Compare it instead, such as 'count > 0'.",
      "count",
      ["TSV043"],
    ],
    [
      'let answer = pick("yes")\nsay true and answer',
      "TSR026",
      `'and' needs true or false (boolean) values, but 'answer' is text (string) "yes". Compare it instead, such as 'answer != ""'.`,
      "answer",
      ["TSV043"],
    ],
    [
      "let level = pick(1)\nsay level or pick(2) > 1",
      "TSR026",
      "'or' needs true or false (boolean) values, but 'level' is 1. Compare it instead, such as 'level > 0'.",
      "level",
      ["TSV043", "TSV043"],
    ],
    [
      "let score = pick(null)\nsay score < 10",
      "TSR009",
      "'<' compares two numbers, two texts, two durations, two calendar durations, or two angles, but these are null and 10. Check that 'score' is not null first.",
      "score < 10",
      ["TSV043"],
    ],
    [
      "let times = pick(2.5)\nrepeat times {\n}",
      "TSR043",
      "A repeat count must be a whole number (integer) of at least 0, but 'times' is 2.5. Round the number with the floor, round or ceil function first.",
      "times",
      ["TSV011"],
    ],
    [
      "let items = pick(5)\nfor item in items {\n}",
      "TSR044",
      "A 'for' loop goes through a list, set, dict, or range, but 'items' is 5. To count up to it, write a range, such as '1..=items'.",
      "items",
      ["TSV012"],
    ],
    [
      "let last = pick(2.5)\nfor step in 1..last {\n}",
      "TSR045",
      "A 'for' loop needs a range of whole numbers, but this range is 1..2.5. Round the bounds with the floor, round or ceil function first.",
      "1..last",
      ["TSV010"],
    ],
  ] as const) {
    assert.deepEqual(
      failure(`${statements}\nexit`, host(warnings)),
      [code, message, span],
      statements,
    );
  }
});

test("a runtime rule has one text whether its expression runs lazily or through instructions", async () => {
  // A user function call or an ask in an expression lowers it to instructions, which keep the operands before it in
  // temporaries. The runtime still names the operand, and the operator of 'and' and 'or', as for the same failure
  // without the call.
  // 'v', 's' and 'n' are the host's; 'pick' keeps its argument in a variable, which the type checker covers.
  const call = "function pick(value) {\n    let kept = value\n    return kept\n}\n";
  const globals = { v: 5, s: "x", n: null };
  const families: readonly (readonly [
    code: string,
    message: string,
    subject: string | null,
    forms: readonly string[],
    warning: string,
  ])[] = [
    [
      "TSR026",
      "'and' needs true or false (boolean) values, but 'v' is 5. Compare it instead, such as 'v > 0'.",
      "v",
      [
        "say true and v",
        "say pick(true) and v",
        "say v and pick(true)",
        "say (pick(true) and v) or true",
        "say pick(null) otherwise (pick(true) and v)",
        "say [pick(true) and v]",
        "if pick(true) and v {\n}",
        "repeat 2 {\n    say pick(true) and v\n}",
        "function check(ready = pick(true) and v) {\n}\ncheck()",
      ],
      "TSV043",
    ],
    [
      "TSR026",
      "'or' needs true or false (boolean) values, but 'v' is 5. Compare it instead, such as 'v > 0'.",
      "v",
      [
        "say false or v",
        "say pick(false) or v",
        "say v or pick(false)",
        "say not (pick(false) or v)",
        "say true and (pick(false) or v)",
        "while pick(false) or v {\n}",
      ],
      "TSV043",
    ],
    [
      "TSR027",
      `'-' needs a number for 's', but received text (string) "x". Use a number instead.`,
      "s",
      ["say s - (1 + 0)", "say s - pick(1)", "say pick(1) - s"],
      "TSV043",
    ],
    [
      "TSR009",
      "'<' compares two numbers, two texts, two durations, two calendar durations, or two angles, but these are null and 1. Check that 'n' is not null first.",
      null,
      ["say n < (1 + 0)", "say n < pick(1)"],
      "TSV043",
    ],
    [
      "TSR027",
      `A range needs a number for 's', but this is text (string) "x". Use a number instead.`,
      "s",
      ["for i in s..(2 + 1) {\n}", "for i in s..pick(3) {\n}"],
      "TSV010",
    ],
  ];
  for (const [code, message, subject, forms, warning] of families) {
    for (const form of forms) {
      const source = `${call}${form}\nexit`;
      const [failedCode, failedMessage, span] =
        failure(source, { globals, warnings: [warning] }) ?? [];
      assert.deepEqual([failedCode, failedMessage], [code, message], form);
      if (subject !== null) assert.equal(span, subject, form);
    }
  }
  // An ask lowers its expression the same way, and the check runs when the answer resumes the script.
  for (const [form, message] of [
    [
      'say (askNumber "How many?") > 0 and v',
      "'and' needs true or false (boolean) values, but 'v' is 5. Compare it instead, such as 'v > 0'.",
    ],
    [
      'say (askNumber "How many?") < 0 or v',
      "'or' needs true or false (boolean) values, but 'v' is 5. Compare it instead, such as 'v > 0'.",
    ],
  ] as const) {
    const { session } = await freshPlay(`${call}${form}\nexit`, { globals, warnings: ["TSV043"] });
    session.run();
    answer(session, "2");
    const fault = session.view().failure;
    assert.deepEqual([fault?.code, fault?.message], ["TSR026", message], form);
  }
});

test("an index or member that a value does not have names the value, its bounds, and the fix", () => {
  for (const [statements, code, message, span] of [
    [
      "let items = [1, 2, 3]\nlet i = pick(3)\nsay items[i]",
      "TSR025",
      "Cannot read 'items[i]': 'i' is 3, and 'items' has 3 elements, so its indexes run from 0 through 2. Check the index against 'items.length' first.",
      "i",
    ],
    [
      "let items = [1, 2]\nitems[pick(5)] = 1",
      "TSR025",
      "Cannot assign to index 5: 'items' has 2 elements, so its indexes run from 0 through 1. Check the index against 'items.length' first.",
      "pick(5)",
    ],
    [
      "let items = pick([])\nsay items[0]",
      "TSR025",
      "Cannot read 'items[0]': 'items' is empty. Check 'items.length' first.",
      "0",
    ],
  ] as const) {
    assert.deepEqual(failure(`${PICK}${statements}\nexit`), [code, message, span], statements);
  }
  // A value the script's own `pick` would give is typed from its argument, so these come from the host.
  for (const [statements, code, message, span, warnings] of [
    [
      "let items = [1]\nlet i = pick(1.5)\nsay items[i]",
      "TSR024",
      "A list index must be a whole number (integer), but 'i' is 1.5. Round the number with the floor, round or ceil function first.",
      "i",
      ["TSV043"],
    ],
    [
      "let tags = pick(set[1])\nsay tags[0]",
      "TSR004",
      "Only a list or a dict can be indexed, but 'tags' is a set. Copy it into a list with toList() first.",
      "tags[0]",
      ["TSV043"],
    ],
    [
      "let level = pick(5)\nsay level[0]",
      "TSR008",
      "Only a list or a dict can be indexed, but 'level' is 5.",
      "level[0]",
      ["TSV043"],
    ],
    [
      "let level = pick(5)\nlevel.name = 1",
      "TSR003",
      "Only objects, speakers, camera views, and handles for timers, media, and messages have assignable properties, but 'level' is 5.",
      "level.name",
      ["TSV043"],
    ],
    [
      "let door = pick({ open: true, code: 1 })\nsay door.lock",
      "TSR017",
      "'door' has no property 'lock'. Its properties are 'open' and 'code'.",
      "door.lock",
      ["TSV043"],
    ],
    [
      "let empty = pick({})\nsay empty.lock",
      "TSR017",
      "'empty' has no properties, so it has no 'lock'.",
      "empty.lock",
      ["TSV043"],
    ],
    [
      "let wide = pick({ a: 1, b: 1, c: 1, d: 1, e: 1, f: 1, g: 1, h: 1, i: 1, j: 1, k: 1, l: 1 })\nsay wide.lock",
      "TSR017",
      "'wide' has no property 'lock'. Its properties are 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', and 2 more.",
      "wide.lock",
      ["TSV043"],
    ],
    [
      'let items = pick([1])\nsay items["1"]',
      "TSR024",
      'A list index must be a whole number (integer), but this is text (string) "1". Convert the text with the toInteger function.',
      '"1"',
      // The second warning names the literal '"1"' as a value that may be text (#6398).
      ["TSV043", "TSV043"],
    ],
    [
      "let items = pick([1])\nsay items.size",
      "TSR017",
      "Lists have no property 'size'. Use length, first, last, or random().",
      "items.size",
      ["TSV043"],
    ],
    // Which speaker the read reaches is known only when the script runs (V30 §37): it warns, then fails there.
    [
      "speaker vera {}\nspeaker anna { mood: 1 }\nlet who = anna\nif pick(1) == 1 { who = vera }\nsay who.mood",
      "TSR017",
      "Speaker 'vera' has no property 'mood'.",
      "who.mood",
      ["TSV043"],
    ],
  ] as const) {
    assert.deepEqual(
      failure(`${statements}\nexit`, host(warnings)),
      [code, message, span],
      statements,
    );
  }
});

test("an index whose own evaluation removes the element the path selects fails when the path is used", () => {
  const statements = "let a = [[[1]], [[2], [3]]]\na[1][a.removeLast().length - 1].add(4)";
  assert.deepEqual(failure(`${statements}\nexit`), [
    "TSR025",
    "Position 1 of the list this path uses no longer exists: something in the same statement removed it or replaced the list. Make that change in a separate statement.",
    "a[1][a.removeLast().length - 1]",
  ]);
});

test("a number that is no position of a list stays a number, so its index message is type-checked (#2019)", () => {
  // Typed, never called: the original predicate made the numeric failure branch never.
  const typed = (value: SerializableRuntimeValue) => {
    if (typeof value === "number" && listHasPosition(1, value)) return;
    if (typeof value === "number") {
      // @ts-expect-error -- a rejected position is still a number.
      const nothing: never = value;
      return nothing;
    }
  };
  assert.equal(typeof typed, "function");
});

test("a value with unknown parts is checked part by part", () => {
  for (const [statements, message] of [
    [
      "let values: list[integer] = [pick(1), pick(true)]",
      // The literal's cell is checked where the literal is built (#5758), before the store.
      "This literal cell holds a whole number (integer), so it cannot take true (boolean).",
    ],
    [
      'let grid = [[1]]\ngrid = pick([[1], [2, pick("x")]])',
      `'grid' holds a list (list[list[integer]]), so it cannot take a list with text (string) "x" at [1][1].`,
    ],
    [
      'let door = { locked: true, code: 1 }\ndoor = pick({ code: 2, locked: "no" })',
      `'door' holds an object, so it cannot take an object with text (string) "no" at .locked.`,
    ],
    [
      "let door = { locked: true }\ndoor = pick([true])",
      "'door' holds an object, so it cannot take a list.",
    ],
    [
      "let doors = [{ locked: true }]\ndoors.add(pick({ locked: 1 }))",
      "An element of 'doors' holds an object, so it cannot take an object with a whole number (integer) 1 at .locked.",
    ],
    [
      "let best = null\nbest = 1\nbest = pick(2.5)",
      "'best' holds a whole number (integer) or null, so it cannot take 2.5. Round the number with the floor, round or ceil function first.",
    ],
  ] as const) {
    assert.deepEqual(
      failure(`${statements}\nexit`, host(["TSV041"]))?.slice(0, 2),
      ["TSR058", message],
      statements,
    );
  }
});

test("a value of type object is checked against the known properties of its place where it is stored", () => {
  const bad = 'text (string) "bad" at';
  for (const [setup, store, value, message, warnings] of [
    [
      "let os = [{ v: 0 }]",
      "os.add(x)",
      "x",
      `An element of 'os' holds an object, so it cannot take an object with ${bad} .v.`,
      ["TSV041"],
    ],
    [
      "let o = { v: 0 }\nfunction give(y: object) {\n    return y\n}",
      "o = give(x)",
      "give(x)",
      `'o' holds an object, so it cannot take an object with ${bad} .v.`,
      ["TSV041", "TSV041"],
    ],
  ] as const) {
    const source = `${setup}\nfunction put(x: object) {\n    ${store}\n}\nput(pick({ v: "bad" }))\nexit`;
    assert.deepEqual(failure(source, host(warnings)), ["TSR058", message, value], source);
  }
  // A default does not type its parameter (ADR 0021 rule 1.5), so the host's object reaches 'say'.
  const used = playValid(
    'function use(o = { v: 0 }) {\n    say o.v\n}\nfunction put(x: object) {\n    use(x)\n}\nput(pick({ v: "bad" }))\nexit',
    host(["TSV043", "TSV041"]),
  );
  assert.deepEqual([used.failure, used.said], [null, ["bad"]]);
  // A value that a test found to be an object.
  assert.deepEqual(
    failure(
      'let o = { v: 0 }\nfunction put(x) {\n    if x is object {\n        o = x\n    }\n}\nput(pick({ v: "bad" }))\nexit',
      host(["TSV041"]),
    ),
    ["TSR058", `'o' holds an object, so it cannot take an object with ${bad} .v.`, "x"],
  );
  // A load with an object default takes a field of another type from it, and TSW016 names the field (ADR 0021 rule 6.5).
  const loaded = playValid(
    'let d: object = load("key", default: {})\nsave { v: "bad" } as "key"\nlet o = { v: 0 }\no = load("key", default: { v: 0 })\nexit',
  );
  const repaired = loaded.events.flatMap((event) =>
    event.kind === "developerWarning" ? [[event.code, event.message.includes("'v'")]] : [],
  );
  assert.deepEqual([loaded.failure, repaired], [null, [["TSW016", true]]]);
  // An object fits when the known properties that it has fit, and a place of type object takes any object.
  // `say o.v + 1` warns twice: the '+' operand repeats the receiver's cause (#6398), and 'o' may hold an object
  // without 'v' (V30 §15).
  const result = playValid(
    [
      "let o = { v: 0 }",
      "let any: object = { a: 1 }",
      "function put(x: object) {",
      "    o = x",
      "}",
      "function keep(x: object) {",
      "    any = x",
      "}",
      'put({ v: 5, w: "extra" })',
      "say o.v + 1",
      'put({ w: "no v" })',
      'keep({ v: "any value" })',
      'say "stored"',
      "exit",
    ].join("\n"),
    { warnings: ["TSV043", "TSV043"] },
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["6", "stored"]);
});

/**
 * A host object with text at `.v` that `put` stores into an object place whose `v` is a whole number. It warns TSV041
 * twice: at the store, whose check is of the place's known part, and at the call, for the parameter's written `object`.
 */
function storedObject(setup: string, store: string, message: string, value: string) {
  const source = `${setup}\nfunction put(x: object) {\n    ${store}\n}\nput(pick({ v: "bad" }))\nexit`;
  assert.deepEqual(failure(source, host(["TSV041", "TSV041"])), ["TSR058", message, value]);
}

test("a host object stored into a variable is checked against its known properties", () => {
  storedObject(
    "let o = { v: 0 }",
    "o = x",
    `'o' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
    "x",
  );
});

test("a host object stored into a property is checked against its known properties", () => {
  storedObject(
    "let h = { inner: { v: 0 } }",
    "h.inner = x",
    `'h.inner' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
    "x",
  );
});

test("a host object inside a new object is checked against the known properties of its place", () => {
  storedObject(
    "let h = { inner: { v: 0 } }",
    "h = { inner: x }",
    `'h' holds an object, so it cannot take an object with text (string) "bad" at .inner.v.`,
    "{ inner: x }",
  );
});

test("a host object stored into a list element is checked against its known properties", () => {
  storedObject(
    "let os = [{ v: 0 }]",
    "os[0] = x",
    `An element of 'os' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
    "x",
  );
});

test("a host object stored into a dictionary value is checked against its known properties", () => {
  storedObject(
    "let d = dict{ a: { v: 0 } }",
    'd["a"] = x',
    `A value of 'd' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
    "x",
  );
});

test("a host object inside a new list is checked against the known properties of its place", () => {
  storedObject(
    "let os = [{ v: 0 }]",
    "os = [x]",
    `'os' holds a list (list[object]), so it cannot take a list with text (string) "bad" at [0].v.`,
    "[x]",
  );
});

test("a speaker's custom property is checked where a value the compiler cannot know is stored in it", () => {
  const level = `'vera.level' holds a whole number (integer), so it cannot take text (string) "bad".`;
  const element = `An element of 'vera.items' holds a whole number (integer), so it cannot take text (string) "bad".`;
  for (const [setup, store, message, span] of [
    ["speaker vera { level: 0 }", 'vera.level = pick("bad")', level, 'pick("bad")'],
    [
      "speaker vera { data: { v: 0 } }",
      'vera.data.v = pick("bad")',
      `'vera.data.v' holds a whole number (integer), so it cannot take text (string) "bad".`,
      'pick("bad")',
    ],
    ["speaker vera { items: [0] }", 'vera.items[0] = pick("bad")', element, 'pick("bad")'],
    [
      "speaker vera { scores: dict{ a: 0 } }",
      'vera.scores["a"] = pick("bad")',
      `A value of 'vera.scores' holds a whole number (integer), so it cannot take text (string) "bad".`,
      'pick("bad")',
    ],
    ["speaker vera { items: [0] }", 'vera.items.add(pick("bad"))', element, 'pick("bad")'],
    ["speaker vera { items: [0] }", 'vera.items.addAll(pick(["bad"]))', element, 'pick(["bad"])'],
    [
      "speaker vera { level: 0 }",
      'vera.level = fromJson("\\"bad\\"", default: null)',
      `'vera.level' holds a whole number (integer) or null, so it cannot take text (string) "bad".`,
      'fromJson("\\"bad\\"", default: null)',
    ],
    [
      'speaker vera { level: 0 }\nlet n = 1\nsave "bad" as "level1"',
      'vera.level = load("level${n}", default: 0)',
      level,
      'load("level${n}", default: 0)',
    ],
    [
      "speaker vera { level: 0 }\nfunction put(x) {\n    vera.level = x\n}",
      'put(pick("bad"))',
      level,
      "x",
    ],
  ] as const) {
    const source = `${setup}\n${store}\nexit`;
    assert.deepEqual(failure(source, host(["TSV041"])), ["TSR058", message, span], source);
  }
  // A value of type object is checked against the properties the place knows (V30 §13).
  assert.deepEqual(
    failure(
      'speaker vera { data: { v: 0 } }\nfunction put(x: object) {\n    vera.data = x\n}\nput(pick({ v: "bad" }))\nexit',
      host(["TSV041", "TSV041"]),
    ),
    [
      "TSR058",
      `'vera.data' holds an object, so it cannot take an object with text (string) "bad" at .v.`,
      "x",
    ],
  );
  // Values that fit pass: a number widens a property that took whole numbers, an object needs only the properties it
  // has, and two speakers keep their own types for a property of the same name.
  const result = playValid(
    [
      "speaker vera {",
      "    level: 0",
      "    data: { v: 0 }",
      "    items: [0]",
      "}",
      'speaker cora { level: "high" }',
      "vera.level = vera.level * 1.5",
      "vera.level = pick(2)",
      'vera.data = pick({ w: "other" })',
      "vera.items.add(pick(4))",
      'cora.level = pick("low")',
      'say "${vera.level == 2} ${vera.items[1] == 4} ${cora.level == "low"}"',
      "exit",
    ].join("\n"),
    host(["TSV041", "TSV041", "TSV041", "TSV041"]),
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["true true true"]);
});

test("a speaker's custom property that a store may reach unchecked is checked where a known place reads it", () => {
  // A speaker that the compiler cannot tell apart may be any speaker, so what it stores is not checked against one.
  const message = `'n' holds a whole number (integer), so it cannot take text (string) "bad".`;
  for (const [setup, store, read] of [
    ['function put(s: speaker) {\n    s.level = "bad"\n}', "put(vera)", "vera.level"],
    ['function put(s: speaker) {\n    s.data.v = "bad"\n}', "put(vera)", "vera.data.v"],
    ["speaker vera", 'say "${speaker.items.add("bad")}"', "vera.items[1]"],
  ] as const) {
    const source = `speaker vera {\n    level: 0\n    data: { v: 0 }\n    items: [0]\n}\n${setup}\n${store}\nlet n: integer = ${read}\nexit`;
    assert.deepEqual(failure(source), ["TSR058", message, read], source);
  }
  // Each property here keeps no type only once the one before it keeps none, through a copy of it, so finding them
  // takes more checks than storage key types may change in; the key that a load of the last one types has none then.
  const steps = Array.from({ length: 8 }, (_, step) => 7 - step);
  const result = playValid(
    [
      "speaker vera {",
      ...Array.from({ length: 9 }, (_, index) => `    p${index}: { v: 0 }`),
      "}",
      "function chain {",
      ...steps.map(
        (index) => `    let t${index} = vera.p${index}\n    t${index}.p${index + 1} = 0`,
      ),
      "}",
      "function seed(s: speaker) {",
      "    s.p0 = 0",
      "}",
      ...Array.from(
        { length: 9 },
        (_, index) => `let x${index} = load("k${index}", default: vera.p${index}.v)`,
      ),
      'save "bad" as "k8"',
      'say load("k8", default: vera.p8.v)',
      "exit",
    ].join("\n"),
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["bad"]);
});

test("values that fit their place pass the runtime check unchanged", () => {
  const result = playValid(
    [
      // A whole number is an integer however it was written; an integer is also a number.
      "let count: integer = pick(2.0)",
      "let ratio: number = pick(3)",
      "let none: list[integer] = pick([])",
      "let maybe: integer? = pick(null)",
      // An object type checks only the properties the value has.
      "let door = { locked: true }",
      "door = pick({ open: 1 })",
      // The place's type is decided after this check by the later first value.
      "let best = null",
      "best = pick(4)",
      "best = 5",
      "function shout(times = 1) {\n    return times\n}",
      "let shouted = shout(pick(3))",
      'say "${count} ${ratio} ${none.length} ${maybe} ${best} ${shouted}"',
      "exit",
    ].join("\n"),
    host(["TSV041", "TSV041", "TSV041", "TSV041", "TSV041", "TSV041", "TSV042"]),
  );
  assert.equal(result.failure, null);
  assert.deepEqual(result.said, ["2 3 0 null 5 3"]);
});

test("checked programs resume equivalently from a save at every stop", async () => {
  await playContinued(
    [
      "function slow(value) {",
      "    wait 1 s",
      "    return value",
      "}",
      "function shout(times: integer = slow(2)) {",
      "    return times",
      "}",
      "function rank(first: boolean): integer {",
      "    if first {",
      "        return 1",
      "    }",
      "    return slow(2)",
      "}",
      'let count: integer = load "count", default: slow(1)',
      "count += slow(3)",
      "let items = [count]",
      "items.add(slow(5))",
      "items[0] = slow(6)",
      "let door = { locked: true }",
      "door.locked = slow(false)",
      "let total = shout() + shout(slow(4)) + rank(false)",
      'say "${count} ${items[0]} ${items[1]} ${door.locked} ${total}"',
      "exit",
    ].join("\n"),
  );
});

test("a checked value from an interaction is checked when the answer resumes the script", async () => {
  const { session, restore } = await freshPlay(
    'let count: integer = pick(askNumber "How many?")\nsay "${count}"\nexit',
    host(["TSV041"]),
  );
  session.run();
  assert.equal(session.view().status, "waiting");
  const save = session.exportSave();
  for (const [submittedText, outcome] of [
    ["3", "3"],
    [
      "2.5",
      "'count' holds a whole number (integer), so it cannot take 2.5. Round the number with the floor, round or ceil function first.",
    ],
  ] as const) {
    const [direct, resumed] = [session.fork(), restore(save)];
    const events = answer(direct, submittedText);
    assert.deepEqual(answer(resumed, submittedText), events, submittedText);
    assert.deepEqual(resumed.inspectState(), direct.inspectState(), submittedText);
    const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
    assert.equal(direct.view().failure?.message ?? said.join(""), outcome, submittedText);
  }
});

/** Answers the number ask `session` waits at with `submittedText` and runs on: the completion's and run's events. */
function answer(session: GeneratedRuntimeSession, submittedText: string) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  const completed = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "number",
    payload: { kind: "submittedText", submittedText },
  });
  assert.equal(completed.outcome.kind, "completed");
  return [...completed.events, ...session.run().events];
}

test("plan validation rejects malformed type checks at their paths", () => {
  // `pick` from the host, so that each store keeps its check: the script's own `pick` proves them (ADR 0021 rule 1.5).
  const compiled = compileValidPlan(
    [
      "let maybe: integer? = pick(1)",
      "let items = [1]",
      "items.add(pick(2))",
      'let door = { locked: true, name: "x" }',
      "door = pick(door)",
      "exit",
    ].join("\n"),
    { builtins: ["pick"] },
    ["TSV041", "TSV041", "TSV041"],
  );
  type Mutable = Record<string, unknown>;
  const isMutable = (value: unknown): value is Mutable =>
    typeof value === "object" && value !== null && !Array.isArray(value);
  const locate = (plan: unknown, path: string): Mutable => {
    let current = plan;
    for (const step of path.slice(2).split(/[.[\]]+/u)) {
      if (step === "") continue;
      if (Array.isArray(current)) current = current[Number(step)];
      else if (isMutable(current)) current = current[step];
      else assert.fail(path);
    }
    assert.ok(isMutable(current), path);
    return current;
  };

  const instruction = (plan: InstructionPlan, kind: string, name?: string): string =>
    `$.instructions[${plan.instructions.findIndex(
      (candidate) =>
        candidate.kind === kind &&
        (name === undefined || ("name" in candidate && candidate.name === name)),
    )}]`;
  const maybe = instruction(compiled, "declareBinding", "maybe");
  const door = `${instruction(compiled, "assign")}.typeCheck`;
  const add = `${instruction(compiled, "evaluate")}.expression`;
  for (const [description, path, mutate, expected] of [
    [
      "unknown type kind",
      `${maybe}.typeCheck.type.members[0]`,
      (type: Mutable) => (type.kind = "whole"),
      `${maybe}.typeCheck.type.members[0].kind`,
    ],
    [
      "empty union",
      `${maybe}.typeCheck.type`,
      (type: Mutable) => (type.members = []),
      `${maybe}.typeCheck.type.members`,
    ],
    [
      "missing place",
      `${maybe}.typeCheck`,
      (check: Mutable) => delete check.place,
      `${maybe}.typeCheck.place`,
    ],
    [
      "empty place",
      `${maybe}.typeCheck`,
      (check: Mutable) => (check.place = ""),
      `${maybe}.typeCheck.place`,
    ],
    [
      "missing element",
      `${add}.typeCheck.type`,
      (type: Mutable) => (type.kind = "list"),
      `${add}.typeCheck.type.element`,
    ],
    [
      "duplicate property",
      `${door}.type`,
      (type: Mutable) => {
        assert.ok(Array.isArray(type.properties));
        type.properties = [...type.properties, type.properties[0]];
      },
      `${door}.type.properties[2].name`,
    ],
    [
      "property field",
      `${door}.type.properties[0]`,
      (property: Mutable) => (property.optional = true),
      `${door}.type.properties[0].optional`,
    ],
    [
      "check on another call",
      `${add}.callee`,
      (callee: Mutable) => (callee.name = "contains"),
      `${add}.typeCheck`,
    ],
    // The runtime reads the checked element's location from the one argument of `add`.
    ["add without its argument", add, (call: Mutable) => (call.arguments = []), `${add}.typeCheck`],
  ] as const) {
    // (a copy as JSON, as a plan is stored: the compiled plan may share one type between checks)
    const plan: unknown = JSON.parse(JSON.stringify(compiled));
    mutate(locate(plan, path));
    const errors = validateInstructionPlan(plan).errors.map((error) => [error.code, error.path]);
    assert.deepEqual(errors, [["TSC002", expected]], description);
  }
});

test("deep values and types are checked without exhausting the native stack", async () => {
  const depth = 2048;
  // A deep written type, where a literal this deep is past the analysis limit (TSC012, V30 §13); the store of a value
  // of unknown type there gets its warning and is checked when the script runs.
  const source = `let value: ${"list[".repeat(depth)}integer${"]".repeat(depth)} = []\nvalue = load "k" + "", default: value\nexit`;
  const moduleUrl = new URL("../../helpers/runtime/emitted-play.js", import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import * as m from ${JSON.stringify(moduleUrl)};
    const depth = ${depth};
    const deep = (leaf) => {
      let value = leaf;
      for (let level = 0; level < depth; level++) value = { kind: 'list', items: [value] };
      return value;
    };
    const source = ${JSON.stringify(source)};
    const failures = [deep(2), deep('x')].map((stored) => {
      const { failure, session } = m.playValid(source, {
        scriptStorage: [{ key: 'k', value: stored }],
        warnings: ['TSV041'],
      });
      session.exportSave();
      return failure;
    });
    assert.equal(failures[0], null);
    assert.equal(failures[1].code, 'TSR058');
    assert.ok(failures[1].message.endsWith('so it cannot take a list with text (string) "x" at ' + '[0]'.repeat(depth) + '.'));
  `;
  const child = spawnSync(
    process.execPath,
    ["--stack-size=256", "--input-type=module", "-e", script],
    { encoding: "utf8", timeout: 60_000 },
  );
  assert.equal(child.status, 0, child.stderr || String(child.error));
  // A save holding a deep stored value restores. The test's loader of a build, which a restore needs, decodes a data
  // URL, which a 256 KB stack cannot, so the restore runs here, on the test's stack.
  let stored: SerializableRuntimeValue = 2;
  for (let level = 0; level < depth; level++) stored = { kind: "list", items: [stored] };
  const { session, restore } = await freshPlay(source, {
    scriptStorage: [{ key: "k", value: stored }],
    warnings: ["TSV041"],
  });
  assert.equal(restore(session.exportSave()).exportSave(), session.exportSave());
});
