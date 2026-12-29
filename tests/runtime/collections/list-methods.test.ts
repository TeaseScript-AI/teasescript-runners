import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  LIST_METHODS,
  LIST_PROPERTIES,
  type ListKind,
  type ListMethod,
  type ListMethodName,
  type ListParameterKind,
} from "../../../src/list-methods.js";
import type { RuntimeCapabilityCall } from "../../../src/runtime/values/builtin-calls.js";
import { type PlayOptions, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

function errors(source: string): [string, string][] {
  return compileSource(source)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => [diagnostic.code, diagnostic.message]);
}

function failure(
  source: string,
  options: PlayOptions = {},
): [string | undefined, string | undefined] {
  const failed = playValid(source, options).failure;
  return [failed?.code, failed?.message];
}

/** A host function that gives back its argument, so `dynamic(...)` gives a value that comes from the host. */
function host(...warnings: string[]): PlayOptions {
  return { builtins: { dynamic: (call: RuntimeCapabilityCall) => call.positional[0]! }, warnings };
}

/** A script identity: the compiler follows its calls (V30 §11), so it knows what one gives, unlike a host value. */
const DYNAMIC = "function dynamic(value) {\n    return value\n}\n";

const LITERALS: Readonly<Record<ListKind, string>> = {
  list: "[3, 1, 2, 5, 4, 9, 7, 8, 6]",
  set: "set[3, 1, 2, 5, 4, 9, 7, 8, 6]",
};

const ARGUMENTS: Readonly<Record<ListMethodName, string>> = {
  add: "10",
  addAll: "[10]",
  remove: "1",
  removeAt: "0",
  removeFirst: "",
  removeLast: "",
  clear: "",
  sort: "",
  shuffle: "",
  reverse: "",
  contains: "1",
  indexOf: "1",
  lastIndexOf: "1",
  count: "1",
  get: "0, default: 0",
  join: '"-"',
  intersection: "[1]",
  union: "[10]",
  difference: "[1]",
  take: "1",
  takeLast: "1",
  toSet: "",
  toList: "",
};

const NAMES = Object.values(LIST_METHODS).map((method) => method.name);
const contract = (name: ListMethodName): ListMethod => LIST_METHODS[name];
const KINDS: readonly ListKind[] = ["list", "set"];

/** The warnings a method call on a host value gives; get's arguments also warn as a dict's (#6398). */
const hostCall = (name: ListMethodName): PlayOptions =>
  name === "get" ? host("TSV043", "TSV043", "TSV043") : host("TSV043");

/** The methods a list or set has whose call the compiler refuses on a literal (`LITERAL_REFUSED`), or on what a script
 * call gives (`CALL_REFUSED`): held below. */
const LITERAL_REFUSED: readonly ListMethodName[] = ["add", "addAll"];
const CALL_REFUSED: readonly ListMethodName[] = ["add", "addAll", "clear"];

test("a list or set runs the methods of its kind, also one a script's call gives", () => {
  for (const name of NAMES)
    for (const kind of contract(name).receivers) {
      const call = `${name}(${ARGUMENTS[name]})`;
      if (!LITERAL_REFUSED.includes(name))
        assert.deepEqual(
          errors(`let xs = ${LITERALS[kind]}\nsay xs.${call}\nexit`),
          [],
          `${kind} ${call}`,
        );
      if (CALL_REFUSED.includes(name)) continue;
      const [code, message] = failure(`${DYNAMIC}say dynamic(${LITERALS[kind]}).${call}\nexit`);
      assert.equal(code, undefined, `${kind} ${call}: ${message}`);
    }
});

test("a list or set runs the methods of its kind, and fails without one with the compiler's text", () => {
  for (const name of NAMES)
    for (const kind of KINDS) {
      const has = contract(name).receivers.includes(kind);
      if (has && !CALL_REFUSED.includes(name)) continue;
      const call = `${name}(${ARGUMENTS[name]})`;
      const compiled = errors(`let xs = ${LITERALS[kind]}\nsay xs.${call}\nexit`);
      // A method the kind lacks is a compile error by V30 through the script identity, so it takes a host value; a
      // method it has keeps the identity, whose call the analysis refuses.
      const [code, message] = has
        ? failure(`${DYNAMIC}say dynamic(${LITERALS[kind]}).${call}\nexit`)
        : failure(`say dynamic(${LITERALS[kind]}).${call}\nexit`, hostCall(name));
      if (has) {
        if (LITERAL_REFUSED.includes(name)) assert.deepEqual(compiled, [], `${kind} ${call}`);
        assert.equal(code, undefined, `${kind} ${call}: ${message}`);
      } else {
        assert.equal(compiled.length, 1, `${kind} ${call}`);
        assert.deepEqual([code, message], ["TSR016", compiled[0]![1]], `${kind} ${call}`);
      }
    }
});

test("a method changes the list or set it is called on exactly when its contract says so", () => {
  for (const name of NAMES)
    for (const kind of contract(name).receivers) {
      const call = `${name}(${ARGUMENTS[name]})`;
      const changes = contract(name).changes !== undefined;
      // A copy compares equal to the list or set until one of them changes.
      assert.deepEqual(
        playValid(
          `let xs = ${LITERALS[kind]}\nlet before = xs\nxs.${call}\nsay xs == before\nexit`,
          { seed: 7 },
        ).said,
        [String(!changes)],
        `${kind} ${call}`,
      );
    }
});

// A change to a list or set that no variable holds would be lost with the copy.
for (const name of NAMES)
  for (const kind of contract(name).receivers)
    test(`a ${kind} returned by a call rejects ${name} only if it changes the receiver`, () => {
      const call = `${name}(${ARGUMENTS[name]})`;
      const changes = contract(name).changes !== undefined;
      const lost = errors(
        `function things {\n    return ${LITERALS[kind]}\n}\nthings().${call}\nexit`,
      );
      assert.deepEqual(
        lost.map(([code]) => code),
        changes ? ["TSV067"] : [],
        `${kind} ${call}`,
      );
    });

/** Values that a count, a list, or a collection parameter does not take, which both passes describe alike. */
const INVALID: Readonly<Partial<Record<ListParameterKind, readonly string[]>>> = {
  count: ['"a"', "null", "(1..=2)", "-1", "1 - 3"],
  list: ['"a"', "null", "(1..=2)"],
  collection: ['"a"', "null", "(1..=2)"],
};

test("a count, list, or collection argument the compiler can see fails as it fails at runtime, whatever the receiver", () => {
  for (const name of NAMES) {
    const parameter = contract(name).parameters[0];
    if (parameter === undefined) continue;
    for (const value of INVALID[parameter.kind] ?? []) {
      const call = `${name}(${value})`;
      // A negative count compiles through the script identity, and addAll keeps the same refused script (#3706); the
      // other values are compile errors by V30 through it, so they come from the host.
      const fromHost = name !== "addAll" && !["-1", "1 - 3"].includes(value);
      const [code, message] = fromHost
        ? failure(
            `let xs = ${LITERALS.list}\nsay xs.${name}(dynamic(${value}))\nexit`,
            host("TSV043"),
          )
        : failure(`${DYNAMIC}let xs = ${LITERALS.list}\nsay xs.${name}(dynamic(${value}))\nexit`);
      assert.equal(code, "TSV043", call);
      assert.deepEqual(
        errors(`let xs = ${LITERALS.list}\nsay xs.${call}\nexit`),
        [["TSV043", message]],
        call,
      );
      assert.deepEqual(
        errors(`function f(xs) {\n    return xs.${call}\n}\nexit`),
        [["TSV043", message]],
        `unknown receiver: ${call}`,
      );
    }
  }
});

const ELEMENT_PROPERTIES = Object.values(LIST_PROPERTIES).filter(
  (property) => property.gives !== "length",
);

test("a property of an empty list or set from the host fails as its contract says", () => {
  for (const property of ELEMENT_PROPERTIES)
    for (const kind of KINDS)
      assert.equal(
        failure(
          `say dynamic(${kind === "list" ? "[]" : "set[]"}).${property.name}\nexit`,
          host("TSV043"),
        )[0],
        property.empty,
        `empty ${kind} .${property.name}`,
      );
});

test("the length of a list of lists and of a set", () => {
  for (const property of Object.values(LIST_PROPERTIES).filter((each) => each.gives === "length"))
    assert.deepEqual(
      playValid(`say [[1], [2]].${property.name}\nsay set[1, 1].${property.name}\nexit`).said,
      ["2", "1"],
    );
});

// A change through a list's element reaches the list; one through a set's member would be lost with the copy.
const change = (kind: ListKind, name: string) =>
  `let xs = ${kind === "list" ? "[[1], [2]]" : "set[[1], [2]]"}\nxs.${name}.add(5)\nsay xs.first.length + xs.last.length\nexit`;

for (const { name } of ELEMENT_PROPERTIES) {
  test(`a change through a list's ${name} element reaches the list`, () => {
    assert.deepEqual(playValid(change("list", name), { seed: 7 }).said, ["3"]);
  });

  test(`a change through a set's ${name} member is a compile error`, () => {
    assert.deepEqual(
      errors(change("set", name)).map(([code]) => code),
      ["TSV067"],
    );
  });
}

test("a property of lists and sets reads an element of a list in place and a copy of a set's member", () => {
  // A property that lists and sets do not have fails alike in both passes.
  for (const kind of KINDS) {
    const compiled = errors(`let xs = ${LITERALS[kind]}\nsay xs.size\nexit`);
    assert.deepEqual(failure(`say dynamic(${LITERALS[kind]}).size\nexit`, host("TSV043")), [
      "TSR017",
      compiled[0]?.[1],
    ]);
  }
});
