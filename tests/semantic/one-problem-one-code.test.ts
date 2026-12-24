import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource, type CompileOptions } from "../../src/compiler.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { RuntimeFault } from "../../src/runtime/errors.js";
import { temporalNow } from "../../src/runtime/host-data/temporal-captures.js";
import { temporalMethod } from "../../src/runtime/values/temporal-operations.js";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";
import { DEFAULT_TEMPORAL_CONTEXT } from "../../src/temporal.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { firstStop } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// One problem gets one code and one text, whichever pass, path, or form of the source finds it, and two problems get a
// code each (IMPLEMENTATION-AND-REVIEW.md, "One home for each language rule").

/** The code and message of each diagnostic of `source`. */
function diagnostics(source: string, options?: CompileOptions): (readonly [string, string])[] {
  return compileSource(`${source}\nexit`, options).diagnostics.map(({ code, message }) => [
    code,
    message,
  ]);
}

test("problems that shared a code have one each", () => {
  for (const [source, code] of [
    ["debugMode = true", "TSV004"],
    ["function f {\n    return { n: 1 }\n}\nf().n = 5", "TSV067"],
    ["timer 10 s {\n    say 1\n}", "TSV033"],
  ])
    assert.deepEqual(
      diagnostics(source!).map(([found]) => found),
      [code],
      source,
    );
  const plan = validateInstructionPlan({ format: "teasescript-instruction-plan", version: 1 });
  assert.equal(plan.errors[0]?.code, "TSC010");
  assert.equal(plan.errors[0]?.path, "$.version");
});

test("a tag with two different numbers is TST004 with one text in a header, an image, and takePhoto", () => {
  const text = "The tag 'level' has two different numbers, 1 and 2. Keep one, such as 'level: 1'.";
  assert.deepEqual(diagnostics("---\ntags: level: 1, level: 2\n---"), [["TST004", text]]);
  assert.deepEqual(diagnostics('let photo = takePhoto(tags: ["level: 1", "level: 2"])'), [
    ["TST004", text],
  ]);
  // A single-file compile gives an image's diagnostics no path, so the text names the image.
  assert.deepEqual(
    diagnostics("", { images: [{ path: "a.jpg", keywords: ["level: 1", "level: 2"] }] }),
    [
      [
        "TST004",
        "The tag 'level' of the image 'a.jpg' has two different numbers, 1 and 2. Keep one, such as 'level: 1'.",
      ],
    ],
  );
});

test("a missing speaker after 'as' is TSP029 in every form", () => {
  for (const source of [
    'say as "Hello"',
    "let s = say as",
    'showButton as "Go"',
    'let name = askText as "Name?"',
    'let pick = askChoice as "a", "b"',
  ])
    assert.deepEqual(
      diagnostics(source),
      [["TSP029", "Expected a speaker identifier after 'as'."]],
      source,
    );
  assert.deepEqual(diagnostics("speaker")[0]?.[0], "TSP003");
  // The parser rejects a choice without options before the name pass runs.
  assert.deepEqual(diagnostics("let pick = askChoice"), [
    ["TSP030", "Expected at least one choice option."],
  ]);
});

test("a name that a literal gives twice has one text in both passes", () => {
  const property = (owner: string, name: string) =>
    `Duplicate ${owner} property '${name}'. Each property may appear only once. Remove one of the entries.`;
  const key = 'Duplicate dict key "a". Each key may appear only once. Remove one of the entries.';
  assert.deepEqual(diagnostics("speaker vera {\n    mood: 1\n    mood: 2\n}"), [
    ["TSV007", property("speaker", "mood")],
  ]);
  assert.deepEqual(diagnostics("let o = { a: 1, a: 2 }"), [["TSV007", property("object", "a")]]);
  assert.deepEqual(diagnostics('let d = dict{ a: 1, "a": 2, ["${"a"}"]: 3 }'), [
    ["TSV007", key],
    ["TSV007", key],
  ]);
});

test("each argument rule has one text in both passes", () => {
  const F =
    "function f(a) {\n    return a\n}\nfunction g {\n    return 1\n}\nfunction h(a, b = 1) {\n    return a\n}\n";
  for (const [source, code, message] of [
    // The number of arguments: of a script's function, by the name pass; of a method or built-in, by the type checker.
    [`${F}say g(1)`, "TSV020", "g() takes no arguments, received 1."],
    ['say "a".trim(1)', "TSV020", "trim() takes no arguments, received 1."],
    [`${F}say f(1, 2)`, "TSV020", "f() takes 1 argument (a), received 2."],
    ["say sqrt(1, 2)", "TSV020", "sqrt() takes 1 argument (value), received 2."],
    // A name the callee does not take.
    [`${F}say g(x: 1)`, "TSV022", "g() takes no arguments. Remove 'x:'."],
    // A method takes its arguments without names, also one that takes none, as the runtime says (TSR015).
    ['say "a".trim(x: 1)', "TSV022", "trim() takes its arguments without names. Remove 'x:'."],
    ["say sqrt(1, x: 1)", "TSV022", "sqrt() takes its arguments without names. Remove 'x:'."],
    [`${F}say f(1, b: 2)`, "TSV022", "f() has no parameter 'b'. Its only named argument is 'a:'."],
    [
      'say toInteger("1", b: 2)',
      "TSV022",
      "toInteger() has no parameter 'b'. Its only named argument is 'default:'.",
    ],
    [
      "let photo = takePhoto(labels: [])",
      "TSV022",
      "takePhoto() has no parameter 'labels'. Its only named argument is 'tags:'.",
    ],
    // A call without the `default:` it needs.
    [
      'let x = load "k"',
      "TSV020",
      `'load("k", default: value)' needs a 'default:' for a key that has not been saved. Add one, such as 'default: 0', or 'default: null' to check for a missing value with '!= null'.`,
    ],
    [
      'let x = fromJson("1")',
      "TSV020",
      "'fromJson(text, default: value)' needs a 'default:' for text that is not valid JSON. Add one, such as 'default: null'.",
    ],
    // A value the callee needs, which named arguments leave out.
    [
      `${F}say h(b: 2)`,
      "TSV024",
      "h() needs a value for 'a'. Give that value by name, with 'a:' in front of it.",
    ],
    [
      'showPopup(buttonText: "Go")',
      "TSV024",
      `showPopup() needs a message. Give it first, as in 'showPopup "Task completed"'.`,
    ],
  ] as const)
    assert.deepEqual(diagnostics(source), [[code, message]], source);
});

test("a date or time call with arguments has the compiler's text where the runtime checks it", () => {
  // The runtime checks the calls of a plan that this compiler did not check.
  const span = createSourceSpan(createSourcePosition(0, 0, 0), createSourcePosition(1, 0, 1));
  const capture = {
    boundaryMs: 0,
    sinceEventSequence: 0,
    epochMs: null,
    context: DEFAULT_TEMPORAL_CONTEXT,
  };
  const day = { kind: "date", year: 2026, month: 10, day: 4 } as const;
  const fault = (run: () => void): readonly [string, string] => {
    try {
      run();
    } catch (error) {
      if (error instanceof RuntimeFault) return [error.code, error.message];
      throw error;
    }
    assert.fail("The call did not fail.");
  };
  for (const [source, run, code, compiledCode = "TSV020", expectedText = ""] of [
    [
      "say getDate(1)",
      () => temporalNow("getDate", [1], {}, capture, 0, span),
      "TSR028",
      "TSV020",
      "getDate() takes no arguments, received 1.",
    ],
    // A name is an unknown named argument, as for any other built-in.
    [
      "say getDate(foo: 1)",
      () => temporalNow("getDate", [], { foo: 1 }, capture, 0, span),
      "TSR028",
      "TSV022",
    ],
    [
      'say toDate("2026-10-04").formatDate(locale: "de")',
      () => temporalMethod(day, "formatDate", [], { locale: "de" }, DEFAULT_TEMPORAL_CONTEXT, span),
      "TSR015",
      "TSV022",
    ],
    [
      'say toDate("2026-10-04").toISO(1)',
      () => temporalMethod(day, "toISO", [1], {}, DEFAULT_TEMPORAL_CONTEXT, span),
      "TSR015",
    ],
    [
      'say toDate("2026-10-04").formatDate(1)',
      () => temporalMethod(day, "formatDate", [1], {}, DEFAULT_TEMPORAL_CONTEXT, span),
      "TSR015",
    ],
  ] as const) {
    const compiled = diagnostics(source);
    assert.equal(compiled.length, 1, source);
    assert.equal(compiled[0]![0], compiledCode, source);
    if (expectedText !== "") assert.equal(compiled[0]![1], expectedText, source);
    assert.deepEqual(fault(run), [code, compiled[0]![1]], source);
  }
});

test("a problem that the compiler and the runtime both find has the compiler's code and text in both", () => {
  // The runtime finds it in a value whose type or value the compiler does not know.
  const D = "function dynamic(value) {\n    return value\n}\n";
  for (const [known, unknown] of [
    ["say hashText(5)", `${D}say hashText(dynamic(5))`],
    ['say [dict{ "a": 1 }].join()', `${D}say dynamic([dict{ "a": 1 }]).join()`],
    ['say "${1..2}"', `${D}say "\${dynamic(1..2)}"`],
    [
      'let t = timer async 10 s\nsave t as "k"',
      `${D}let t = timer async 10 s\nsave dynamic(t) as "k"`,
    ],
    [
      "let items = [1, 2, 3]\nlet i = -1\nsay items[i]",
      `${D}let items = [1, 2, 3]\nlet i = dynamic(-1)\nsay items[i]`,
    ],
    [
      'let h = timer async 10 s\nh.remaining = "wrong"',
      `${D}let t = timer async 10 s\nlet h = dynamic(t)\nh.remaining = "wrong"`,
    ],
    // A collection is named by its kind, which the runtime knows too.
    [
      "let h = timer async 10 s\nh.remaining = [1]",
      `${D}let t = timer async 10 s\nlet h = dynamic(t)\nh.remaining = [1]`,
    ],
    ['say "abc".split([1])', `${D}say "abc".split(dynamic([1]))`],
    ["say [1].take([1])", `${D}say [1].take(dynamic([1]))`],
    ["let xs = [1]\nxs.addAll(set[2])", `${D}let xs = [1]\nxs.addAll(dynamic(set[2]))`],
    ["let xs = [[1]]\nxs.sort()", `${D}let xs = dynamic([[1]])\nxs.sort()`],
    [
      'let r = encryptText("hi", password: ["p"], publicKey: false, timeLock: false)',
      `${D}let r = encryptText("hi", password: dynamic(["p"]), publicKey: false, timeLock: false)`,
    ],
    // A predict line checked in the compiler's order: x first, then a property that is null or missing.
    [
      "let n = predict({ slope: null, intercept: 0, start: 0 }, 1)",
      `${D}let n = predict(dynamic({ slope: null, intercept: 0, start: 0 }), 1)`,
    ],
    ['let n = predict(5, "a")', `${D}let n = predict(dynamic(5), dynamic("a"))`],
    // Then a start that decides x's kind, also one predict cannot use, before the values the compiler does not check.
    [
      "let n = predict({ slope: 1, intercept: 0, start: 1 s }, 1)",
      `${D}let n = predict(dynamic({ slope: 1, intercept: 0, start: 1 s }), dynamic(1))`,
    ],
    [
      'let n = predict({ slope: "bad", intercept: 0, start: 0 }, toDate("2026-01-01"))',
      `${D}let n = predict(dynamic({ slope: "bad", intercept: 0, start: 0 }), dynamic(toDate("2026-01-01")))`,
    ],
    // Of several problems, the one the compiler reports first, and one it checks before one only the runtime checks.
    [
      "let r = encryptText(5, password: 5, publicKey: 5, timeLock: false)",
      `${D}let r = encryptText(dynamic(5), password: dynamic(5), publicKey: dynamic(5), timeLock: false)`,
    ],
    [
      "let r = encryptText(5, password: false, publicKey: [], timeLock: false)",
      `${D}let r = encryptText(dynamic(5), password: false, publicKey: dynamic([]), timeLock: false)`,
    ],
    ["say [1].take(1.5)", `${D}say [1].take(dynamic(1.5))`],
    // An argument is not an index written in brackets, so neither names it.
    [
      "let items = [1, 2]\nlet i = -2\nitems.removeAt(i)",
      `${D}let items = [1, 2]\nlet i = dynamic(-2)\nitems.removeAt(i)`,
    ],
    // Of several values that exist only in the session, the first as written.
    [
      'let t = timer async 10 s\nlet m = say "Hi", instant\nsave { a: t, b: m } as "k"',
      `${D}let t = timer async 10 s\nlet m = say "Hi", instant\nsave dynamic({ a: t, b: m }) as "k"`,
    ],
  ]) {
    const compiled = diagnostics(known!);
    // Of several, the runtime gives the one the compiler reports first.
    assert.ok(compiled.length > 0, known);
    assert.deepEqual(runtimeFailure(compileValidPlan(`${unknown}\nexit`)), compiled[0], unknown);
  }
});

/** The code and message that the runtime fails `plan` with. */
function runtimeFailure(plan: InstructionPlan): readonly [string, string] {
  const failure = firstStop(plan).session.view().failure;
  assert.notEqual(failure, null, "The plan did not fail.");
  return [failure!.code, failure!.message];
}

test("a value of a type the compiler does not know fails with the compiler's text for its type", () => {
  const D = "function dynamic(value) {\n    return value\n}\n";
  const LINE = 'let line = say "Hi", instant\n';
  // (a list and a handle into one parameter: the checker types the copy as either, V30 §37; an identity call such as
  // `dynamic` is read as its argument, r4-452)
  const EITHER =
    "function either(value) {\n    let kept = value\n    return kept\n}\nsay either([1]).length\n";
  for (const [unknown, known, warnings] of [
    // A message takes 'remove()', a list 'remove(value)', so the compiler accepts either for an unknown receiver.
    ['let l = load "l" + "", default: [1]\nl.remove()', "let l = [1]\nl.remove()", ["TSV043"]],
    // (TSV043: the list's `length`, which the handle lacks; TSV020: `remove(1)`, which the list's takes)
    [`${EITHER}${LINE}either(line).remove(1)`, `${LINE}line.remove(1)`, ["TSV043", "TSV020"]],
    [
      `${D}say randomWeighted(dynamic(dict{ "a": 1 }), weight: "w")`,
      'say randomWeighted(dict{ "a": 1 }, weight: "w")',
    ],
    [`${D}say randomWeighted(dynamic([{ w: 1 }]))`, "say randomWeighted([{ w: 1 }])"],
    [`${D}say randomWeighted(dynamic(5))`, "say randomWeighted(5)"],
    [`${D}say randomWeighted(dynamic(set[1]))`, "say randomWeighted(set[1])"],
    [`${D}say randomWeighted(dynamic(/x/))`, "say randomWeighted(/x/)"],
    // A start value, which may not select at random, of a key that the compiler cannot read.
    ['global pick = (load "pi" + "cks", default: [1, 2]).random', "global pick = [1, 2].random"],
    ['global shown = "${load "pi" + "cks", default: [1, 2]}"', 'global shown = "${[1, 2]}"'],
    [
      'speaker anna { mood: (load "pi" + "cks", default: [1, 2]).random }',
      "speaker anna { mood: [1, 2].random }",
    ],
    // Tags from a value that the compiler does not know.
    [
      'let names = load "names", default: ["level: 1", "level: 2"]\nlet photo = takePhoto(tags: names)',
      'let photo = takePhoto(tags: ["level: 1", "level: 2"])',
    ],
    [
      'let names = load "names", default: ["Bed Room"]\nlet photo = takePhoto(tags: names)',
      'let photo = takePhoto(tags: ["Bed Room"])',
    ],
  ] as const satisfies readonly (readonly [string, string, (readonly string[])?])[]) {
    const compiled = diagnostics(known);
    assert.equal(compiled.length, 1, known);
    assert.equal(
      runtimeFailure(compileValidPlan(`${unknown}\nexit`, {}, warnings ?? []))[1],
      compiled[0]![1],
      unknown,
    );
  }
});

test("min or max of one value that is not a list fails at run time with the compiler's rule and text", () => {
  // The compiler takes a value of a type it does not know as maybe a list; one that is not a list breaks the rule of the
  // arguments' names and number (TSV020, TSV022), which the runtime checks under TSR028.
  const D = "function dynamic(value) {\n    return value\n}\n";
  for (const [unknown, known, code] of [
    [`${D}say min(dynamic(5))`, "say min(5)", "TSV020"],
    [`${D}say max(dynamic(1..3))`, "say max(1..3)", "TSV020"],
    [`${D}say min(dynamic(5), by: "w")`, 'say min(5, by: "w")', "TSV022"],
    [`${D}say max(dynamic("a"), by: "w")`, 'say max("a", by: "w")', "TSV022"],
  ] as const) {
    const compiled = diagnostics(known);
    assert.deepEqual(
      compiled.map(([found]) => found),
      [code],
      known,
    );
    assert.deepEqual(
      runtimeFailure(compileValidPlan(`${unknown}\nexit`)),
      ["TSR028", compiled[0]![1]],
      unknown,
    );
  }
});

test("a speaker property that a read may miss has one text", () => {
  // No declaration or assignment gives it, on a way that may run: the type checker.
  assert.deepEqual(diagnostics('speaker anna { }\nif askBoolean("Talk?") { say anna.mood }'), [
    [
      "TSV043",
      "'anna' may not have property 'mood' here. If it does not, the Tease stops with an error at this line. Assign 'anna.mood' before this line. 'anna' is a speaker, whose properties are known only when the script runs.",
    ],
  ]);
  const copy =
    "'player' may not have property 'firstName' here. If it does not, the Tease stops with an error at this line. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.firstName' first. 'player' is a speaker, whose properties are known only when the script runs.";
  const asked = 'if askBoolean("Talk?") { say player.firstName }';
  assert.deepEqual(diagnostics(asked), [["TSV043", copy]]);
  assert.deepEqual(diagnostics(`${asked}\nplayer.firstName = "Sam"`), [["TSV043", copy]]);
});

test("a speaker property that only a later assignment gives has the speaker flow's text", () => {
  const fix =
    "Give 'mood' a start value in the 'global speaker anna' block, or assign it before this line.";
  // Only a later assignment gives it: the speaker flow.
  assert.deepEqual(diagnostics("speaker anna { }\nsay anna.mood\nanna.mood = 1"), [
    [
      "TSV043",
      `Speaker 'anna' has no 'mood' yet here: nothing assigns it before this line runs. Line 3 assigns it, but only later. ${fix}`,
    ],
  ]);
});

test("a start value problem has one text in both passes", () => {
  const H = "function h {\n    return 1\n}\n";
  const global = "The start value of global 'g' cannot";
  const speaker = "The properties of speaker 'anna' cannot";
  const set = "it is set at the start of the session, before the story runs.";
  const setUp = "a speaker is set up at the start of the session, before the story runs.";
  const plain =
    "Use literals, globals declared before it, operators, and 'load' with a 'default:'.";
  const assigned =
    "Give 'g' a start value that suits every place that reads it before its new value comes. Declare it with that value, as in 'global score = 0', and assign the new value on a later line, as in 'score = points'. A value that is chosen once needs a line that runs once. Null suits only where the type allows it and those places handle null.";
  const pick = "Pick the element in the story instead.";
  for (const [source, message] of [
    // A call, by the name pass; a random selection, which needs the value's type, by the type checker.
    [`${H}global g = h()`, `${global} call a function: ${set} ${assigned}`],
    [
      "global g = [1, 2].random",
      `${global} select a random element with '.random': ${set} ${pick}`,
    ],
    [`${H}speaker anna { mood: h() }`, `${speaker} call a function: ${setUp} ${plain}`],
    [
      "speaker anna { mood: [1, 2].random }",
      `${speaker} select a random element with '.random': ${setUp} ${pick}`,
    ],
  ])
    assert.deepEqual(diagnostics(source!), [["TSV055", message]], source);
});
