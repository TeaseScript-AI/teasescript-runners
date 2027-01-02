// A written union that holds a whole collection beside a scalar or another whole collection (ADR 0029 decision 1,
// #4795): each way a value reaches such a place, played on generated code and restored at every stop, gives what
// V30 §13, V30 §25 and its JSON reading say; a value that fits neither member stops the play at the store.
import baseTest from "node:test";

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  assertStatedPlays,
  type StatedPlay,
} from "../../compiler-javascript/waiting/stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const lines = (...each: readonly string[]): string => each.join("\n");
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const host = (h: SerializableRuntimeValue) => ({ fresh: { globals: { h } }, globals: { h } });
const stored = (value: SerializableRuntimeValue) => ({
  fresh: { scriptStorage: [{ key: "k", value }] },
});
const W = "wait 1 s";
const TESTED = 'if x is list[integer] { say "list", instant } else { say "one", instant }';

const PLAYS: Readonly<Record<string, StatedPlay>> = {
  "a host list": {
    files: lines("let x: integer | list[integer] = h", W, TESTED, "exit"),
    ...host(list(1, 2)),
    says: ["list"],
    ending: "halted",
  },
  "a host whole number": {
    files: lines("let x: integer | list[integer] = h", W, TESTED, "exit"),
    ...host(3),
    says: ["one"],
    ending: "halted",
  },
  "a host list of texts, which fits neither member": {
    files: lines("let x: integer | list[integer] = h", TESTED, "exit"),
    ...host(list("a")),
    says: [],
    ending: "TSR058 at main.tease:1",
  },
  "a stored list": {
    files: lines(
      'let x: string | list[string] = load("k", default: "none")',
      W,
      'if x is list[string] { say "list", instant } else { say "${x}", instant }',
      "exit",
    ),
    ...stored(list("a")),
    says: ["list"],
    ending: "halted",
  },
  "a stored whole number, which fits neither member, so the load gives its default": {
    files: lines(
      'let x: string | list[string] = load("k", default: "none")',
      W,
      'if x is list[string] { say "list", instant } else { say "${x}", instant }',
      "exit",
    ),
    ...stored(7),
    says: ["none"],
    ending: "halted",
  },
  "a save read back by a load after a wait": {
    files: lines(
      'let x: string | list[string] = ["a"]',
      'save x as "k"',
      W,
      'let y: string | list[string] = load("k", default: "none")',
      'if y is list[string] { say "list", instant } else { say "one", instant }',
      "exit",
    ),
    says: ["list"],
    ending: "halted",
  },
  "JSON of a list": {
    files: lines('let x: integer | list[integer] = fromJson("[1, 2]", default: 0)', TESTED, "exit"),
    says: ["list"],
    ending: "halted",
  },
  "a function's written result": {
    files: lines(
      "function all: integer | list[integer] {",
      "  return [1, 2]",
      "}",
      "let x: integer | list[integer] = all()",
      TESTED,
      "exit",
    ),
    says: ["list"],
    ending: "halted",
  },
  "a bare list, whose element a use checks": {
    files: lines(
      "let x: integer | list = h",
      W,
      'if x is list {\n  let l: list = x\n  let n: integer = l[1]\n  say "${n}", instant\n}',
      "exit",
    ),
    ...host(list(7, "a")),
    says: [],
    ending: "TSR058 at main.tease:5",
  },
  "a list and a set of one element type": {
    files: lines(
      "let s: list[integer] | set[integer] = set[1]",
      W,
      'if s is set[integer] { say "set", instant } else { say "list", instant }',
      "s = [2]",
      W,
      'if s is list[integer] { say "list", instant } else { say "set", instant }',
      "exit",
    ),
    says: ["set", "list"],
    ending: "halted",
  },
};

for (const [way, play] of Object.entries(PLAYS))
  test(`a written union with a whole collection takes ${way}, restored at every stop`, async () => {
    await assertStatedPlays({ [way]: play });
  });
