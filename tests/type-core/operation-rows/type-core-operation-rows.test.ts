// What a built-in operation gives has one row (`operation-rows/gives.ts`), which both dispatches read. That a new family
// or a new word for a result stops the build is the compiler's to say; this says that a new list method's result is
// typed from its contract alone.

import assert from "node:assert/strict";
import test from "node:test";

import { LIST_METHODS, type ListMethod } from "../../../src/list-methods.js";
import { MODES } from "../../helpers/type-core-oracles-modes.js";
import { checkedByLine } from "../../helpers/type-core-oracles-wrap.js";

/** Runs `body` with `method` among the list methods of the language. */
function planted(method: ListMethod, body: () => void): void {
  const table: Record<string, ListMethod> = LIST_METHODS;
  table[method.name] = method;
  try {
    body();
  } finally {
    delete table[method.name];
  }
}

test("a new method of lists is typed from its contract alone, straight on, out of a function and in a loop", () => {
  const shapes = (call: string, wrong: string): string[] => [
    `let v = [1, 2].${call}\nlet t: ${wrong} = v`,
    `let v = [1, 2].${call}\nlet t: string = v[0]`,
    `function f(p) {\n  return p.${call}\n}\nlet v = f([1, 2])\nlet t: string = v[0]`,
    `let v = [1, 2]\nrepeat 2 {\n  v = v.${call}\n}\nlet n: integer = v[0]`,
  ];
  const errors = [["main.tease:2 TSV041"], ["main.tease:2 TSV041"], ["main.tease:5 TSV041"], []];
  const said = (source: string): readonly string[] =>
    checkedByLine([{ path: "main.tease", source: `${source}\nexit\n` }], MODES[0]!)!.errors;
  planted({ ...LIST_METHODS.take, name: "everyNth" }, () =>
    assert.deepEqual(shapes("everyNth(1)", "string").map(said), errors),
  );
  planted({ ...LIST_METHODS.union, name: "with" }, () =>
    assert.deepEqual(shapes("with([1])", "string").map(said), errors),
  );
});
