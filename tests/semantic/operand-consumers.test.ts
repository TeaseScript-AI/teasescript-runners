import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { compileValidPlan } from "../helpers/compile-valid-plan.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// ADR 0021 rule 1.8 (#552): an operand whose type the compiler knows, and that the operation can never take, is a
// compile error instead of a runtime failure. Together the groups exercise representative operand sources, valid and
// unknown controls, and public compilation and execution.

/** The error codes of a source with the source text each one marks. */
function errors(source: string): [string, string][] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => [
      diagnostic.code,
      source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
    ]);
}

/** A source that compiles and runs to its first stop without a failure, with what it says. */
function says(source: string, warnings: readonly string[] = []): string[] {
  const result = playValid(source, { warnings });
  assert.equal(result.failure, null, JSON.stringify(result.failure));
  return result.said;
}

/** A source that opens one choice, run to its end after its first button is selected, with what it says then. */
function saysAfterChoice(source: string, warnings: readonly string[] = []): string[] {
  const plan = compileValidPlan(source, {}, warnings);
  const { session } = firstStop(plan);
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction", source);
  const completed = session.completeAction({
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex: 0 },
  });
  assert.equal(completed.outcome.kind, "completed", source);
  const finished = session.run();
  const { failure } = session.view();
  assert.equal(failure, null, JSON.stringify(failure));
  return saidTexts(finished.events);
}

/** The operand sources: a statement that uses `@` becomes a program that gives `@` the value another way. */
const SOURCES: readonly ((value: string, use: string) => string)[] = [
  (value, use) => `${use.replaceAll("@", value)}\nexit`,
  (value, use) => `let held = ${value}\n${use.replaceAll("@", "held")}\nexit`,
  (value, use) => `function make {\n    return ${value}\n}\n${use.replaceAll("@", "make()")}\nexit`,
  (value, use) => `let items = [${value}]\n${use.replaceAll("@", "items[0]")}\nexit`,
  (value, use) => `let box = { part: ${value} }\n${use.replaceAll("@", "box.part")}\nexit`,
];

/** The sources of {@link SOURCES} that a start value may use: a speaker is set up before the story (ADR 0022 §6). */
const START_SOURCES: readonly ((value: string, use: string) => string)[] = [
  (value, use) => use.replaceAll("@", value),
  (value, use) => `global held = ${value}\n${use.replaceAll("@", "held")}`,
  (value, use) => `global items = [${value}]\n${use.replaceAll("@", "items[0]")}`,
  (value, use) => `global box = { part: ${value} }\n${use.replaceAll("@", "box.part")}`,
];

test("built-ins with fixed arguments check their number and names", () => {
  for (const [source, codes] of [
    ["say chance()\nexit", ["TSV020"]],
    ["say chance(1, 2)\nexit", ["TSV020"]],
    // `chance` takes numbers as a numeric function does: a name, and then the number of arguments without one.
    ["say chance(percent: 5)\nexit", ["TSV022", "TSV020"]],
    ["say randomInteger()\nexit", ["TSV020"]],
    ['say escapeMarkup("a", "b")\nexit', ["TSV020"]],
    ["say random(1)\nexit", ["TSV020"]],
  ] as const)
    assert.deepEqual(
      errors(source).map(([found]) => found),
      codes,
      source,
    );
  assert.equal(
    says('let roll = randomInteger(1..=6)\nsay "${chance(50) or roll > 0}"\nexit').length,
    1,
  );
});

test("a computed choice object's text that cannot be shown is an error", () => {
  // The object may lack any other property when the choice opens, which the runtime checks (ADR 0021 rule 1.8); a text
  // of a known type that cannot be shown fails whether it is there or missing.
  for (const source of SOURCES.slice(1).map((wrap) =>
    wrap("{ text: [1], value: 1 }", 'let answer = askChoice @, { text: "Other", value: 2 }'),
  )) {
    const found = errors(source);
    assert.ok(
      found.some(([code]) => code === "TSV040"),
      `${source}\n${JSON.stringify(found)}`,
    );
  }
  assert.deepEqual(
    errors("let options = [{ text: [1], value: 1 }]\nlet answer = askChoice options\nexit").map(
      ([code]) => code,
    ),
    ["TSV040"],
  );
  assert.deepEqual(
    errors('let options = [{ text: "A", value: 1 }]\nlet answer = askChoice options\nexit'),
    [],
  );
  // A text that may still be null may give a button, also where the only other value never runs.
  for (const [source, warnings] of [
    [
      'let options = [{ text: null }, { text: [1] }]\noptions.removeAt(1)\nlet answer = askChoice options\nsay "done"\nexit',
      [],
    ],
    [
      'let option = { text: null }\nif false {\n    option.text = [1]\n}\nlet answer = askChoice option, "Other"\nsay "done"\nexit',
      ["TSV065"],
    ],
  ] as const)
    assert.deepEqual(saysAfterChoice(source, warnings), ["done"], source);
});

test("join checks the element type of a computed list", () => {
  for (const value of ["{ x: 1 }", "[1]"])
    for (const source of SOURCES.slice(1).map((wrap) => wrap(`[${value}]`, 'say @.join(", ")')))
      assert.deepEqual(
        errors(source).map(([code]) => code),
        ["TSV042"],
        source,
      );
  assert.deepEqual(says('let names = ["a", "b"]\nsay names.join(", ")\nexit'), ["a, b"]);
});

test("a speaker's defaultSaySkippable is true or false where it is declared or set", () => {
  // A null element or property is a slot that a later value decides, so it is not known to be null (rule 1.4).
  for (const [value, wraps, startWraps] of [
    ["1", SOURCES, START_SOURCES],
    ['"no"', SOURCES, START_SOURCES],
    ["[true]", SOURCES, START_SOURCES],
    ["null", SOURCES.slice(0, 3), START_SOURCES.slice(0, 2)],
  ] as const) {
    for (const wrap of wraps) {
      const set = wrap(value, 'speaker guide { firstName: "a" }\nguide.defaultSaySkippable = @');
      assert.equal(errors(set)[0]?.[0], "TSV043", set);
    }
    for (const wrap of startWraps) {
      const declared = wrap(
        value,
        "global flag = @\nspeaker guide {\n    defaultSaySkippable: flag\n}",
      );
      assert.equal(errors(declared)[0]?.[0], "TSV043", declared);
    }
  }
  assert.deepEqual(
    says(
      'speaker guide {\n    defaultSaySkippable: true\n}\nguide.defaultSaySkippable = false\nsay as guide "hi"\nexit',
    ),
    ["hi"],
  );
  // A value the compiler cannot know is checked when the script runs.
  const plan = compileSource("speaker guide {\n    defaultSaySkippable: flag\n}\nexit", {
    globals: ["flag"],
  }).plan;
  assert.notEqual(plan, null);
});

test("null beside an operand of unknown type is an impossible operand", () => {
  for (const [source, code] of [
    ["function f(other) {\n    say null + other\n}\nf(1)\nexit", "TSV043"],
    ["function f(other) {\n    say null < other\n}\nf(1)\nexit", "TSV043"],
    ["function f(other) {\n    let total = null\n    total += other\n}\nf(1)\nexit", "TSV043"],
  ] as const)
    assert.deepEqual(
      errors(source).map(([found]) => found),
      [code],
      source,
    );
  assert.deepEqual(says("function f(other) {\n    say 1 + other\n}\nf(2)\nexit"), ["3"]);
});

test("a place that held only null is an impossible operand also where a loop or a block may have stored in it", () => {
  // Once a loop body or a shared block may store in `v`, the checker no longer knows that it is null; while every store
  // is null, it still is, so the operation always fails.
  for (const [source, code, marked] of [
    ["let v = null\nrepeat 2 {\n    say v + 1\n    v = null\n}\nexit", "TSV043", "v"],
    [
      "let v = null\nlet t = timer async 1 s {\n    v = null\n}\nwait 2 s\nsay v + 1\nexit",
      "TSV043",
      "v",
    ],
    ["let v = null\nrepeat 2 {\n    v += 1\n    v = null\n}\nexit", "TSV043", "v"],
    ["let xs = [null]\nsay xs[0] + 1\nexit", "TSV043", "xs[0]"],
    ["let v = 1\nlet xs = [null]\nv += xs[0]\nexit", "TSV043", "xs[0]"],
  ] as const)
    assert.deepEqual(errors(source), [[code, marked]], source);
  // A store of another value anywhere decides the place, and then only a missing null check is reported.
  assert.deepEqual(errors("let v = null\nrepeat 2 {\n    say v + 1\n    v = 5\n}\nexit"), [
    ["TSV043", "v"],
  ]);
  // A test that rules null out leaves only the warning that its branch never runs.
  assert.deepEqual(
    says(
      "let v = null\nrepeat 2 {\n    if v != null {\n        say v + 1\n    }\n    v = null\n}\nexit",
      ["TSV065"],
    ),
    [],
  );
  // A copy of a place that a value the compiler cannot know reaches after the copy is checked has no error either.
  assert.deepEqual(
    says(
      "function pick(value) {\n    return value\n}\nlet a = null\nfunction f {\n    let v = a\n    say v + 1\n}\nfunction g {\n    a = pick(2)\n}\ng()\nf()\nexit",
      ["TSV043"],
    ),
    ["3"],
  );
});

test("a use that a flag skips in the first round still needs its null check", () => {
  // V30 §13, "Compile errors, warnings, and checks when the script runs": a use with no check on some route is an
  // error, also where two conditions exclude each other; a value the compiler knows removes no route (r4-451).
  const source =
    "function pick(value) {\n    return value\n}\nlet v = null\nlet first = true\nrepeat 2 {\n    if not first {\n        say v + 1\n    }\n    first = false\n    v = pick(2)\n}\nexit";
  assert.deepEqual(
    compileSource(source)
      .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
      .map(({ code, span }) => `${code} ${span.start.line + 1}:${span.start.column + 1}`),
    ["TSV043 8:13"],
  );
});

test("a set operation's argument that may be null names the check", () => {
  const maybe = "function others: list[integer]? {\n    return [2]\n}\nlet other = others()\n";
  assert.deepEqual(errors(`${maybe}say [1].union(other)\nexit`), [["TSV043", "other"]]);
  assert.deepEqual(says(`${maybe}if other != null {\n    say [1].union(other)\n}\nexit`), [
    "[1, 2]",
  ]);
});

test("on a union with a dict, contains and remove take a text key", () => {
  for (const method of ["contains", "remove"])
    assert.deepEqual(
      errors(
        `function f(value: list[string] | dict[string, integer]) {\n    say value.${method}(1)\n}\nexit`,
      ),
      [["TSV043", "1"]],
      method,
    );
  assert.deepEqual(
    errors(
      'function f(value: list[string] | dict[string, integer]) {\n    say value.contains("a")\n}\nexit',
    ),
    [],
  );
});
