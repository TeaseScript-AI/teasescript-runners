import type { Answers } from "../../../src/type-inference/core/answers.js";

/**
 * The programs of `tests/type-core/type-core-native.test.ts`'s spread regressions, one per list it makes source-sized: a text
 * per size, which the test's narrow-stack child analyses, and where needed a fact of its answers beside the outcome.
 */
export interface SpreadCase {
  readonly source: (size: number) => string;
  readonly extra?: (answers: Answers) => number;
}

const repeat = (size: number, line: string): string =>
  Array.from({ length: size }, () => line).join("\n");

export const SPREAD_CASES: Readonly<Record<string, SpreadCase>> = {
  // a literal's stores at a step (`Admission.literalChildren`): a literal of k elements beside a host value
  literal: {
    source: (size) =>
      `let xs: list[integer] = [${Array.from({ length: size }, () => "1").join(",")}, hostValue]\nexit`,
  },
  // a key's definitions below another (`DefinitionLists`): stores to one property
  stores: {
    source: (size) =>
      `let root = {n: 0}\n${repeat(size, "root.n = 1")}\nlet box = [root, root, root]\nrepeat box[0].n {}\nexit`,
  },
  // the exact-path forest's copies of a source (`ExactPath.#walkTrees`): copies of a root replaced once
  copies: {
    source: (size) =>
      [
        "let root = {n: [1, hostValue][1]}",
        "let box = root",
        "root = {n: [1, hostValue][1]}",
        repeat(size, "box = root"),
        "repeat box.n {}",
        "exit",
      ].join("\n"),
  },
  // a key's own events with its prefixes' (`DefinitionLists.ownEvents`): a root stored whole, its place's
  // stores at its property counted
  wholes: {
    source: (size) =>
      [
        "let root = {n: 0}",
        "let shared = {n: 1}",
        repeat(size, "root = shared"),
        "let box = root",
        "repeat box.n {}",
        "exit",
      ].join("\n"),
    extra: (answers) => {
      const declaration = answers.graph.nodes.find(
        (node) => node.kind === "statement" && node.span?.start.offset === 0,
      );
      const root = declaration === undefined ? null : answers.at(declaration)?.place;
      return root ? answers.place(root.id, ["n"]).definitions.events.stores.length : -1;
    },
  },
  // a place's operand regions merged per file (`GuardIndex.#placeOperands`, S6c): one test of a field, k of another
  guards: {
    source: (size) =>
      [
        "let root = {a: 1, b: 1, n: [1, hostValue][1]}",
        `let ok = root.a is integer and ${Array.from({ length: size }, () => "root.b is integer").join(" and ")} and true`,
        "let box = root",
        "repeat box.n {}",
        "exit",
      ].join("\n"),
  },
  // a solver component abandoned when a rerun finds an earlier dependency (`Solver.#abandon`, S6c): k mutually
  // recursive results beside one returning their length
  solver: {
    source: (size) =>
      [
        'let flagHost = askChoice "flag"',
        "let out = outer().length",
        'function outer: string | integer { if flagHost { return "ok" }\nreturn get0().length }',
        ...Array.from(
          { length: size },
          (_, i) =>
            `function get${i}${i === 0 ? ": object | string | integer" : ""} {\n${
              i === 0 ? "  if flagHost { return {length: outer()} }\n" : ""
            }  return ${i + 1 < size ? `get${i + 1}()` : "get0().length"}\n}`,
        ),
        "exit",
      ].join("\n"),
  },
  // a choice's button values at a selection step (`Contract.indexItems`, S6c): a list of k choice records
  records: {
    source: (size) =>
      `let picked: integer = askChoice [${Array.from({ length: size }, () => "{text: 1}").join(",")}]\nexit`,
  },
  // a choice record's selected property (`selectedAt`, S6c): its value a list of k host values, each its own
  // item there (values of one class would answer as one)
  property: {
    source: (size) =>
      [
        `let choice = {text: "A", value: [${Array.from({ length: size }, () => "hostValue").join(",")}]}`,
        "let picked: integer = (askChoice [choice]).first",
        "exit",
      ].join("\n"),
  },
  // a choice's class by its options (`Contract.classOf`): a choice of k labels as another's option's value
  choiceClass: {
    source: (size) =>
      `let result: string = askChoice [{text: "outer", value: (askChoice ${Array.from({ length: size }, () => '"A"').join(", ")})}]\nexit`,
  },
  // an operation's class by its operands (`Contract.classOf`): a call of k arguments as an option's value
  operationClass: {
    source: (size) =>
      `let result: integer = askChoice [{text: "outer", value: (max(${Array.from({ length: size }, () => "1").join(", ")}))}]\nexit`,
  },
};
