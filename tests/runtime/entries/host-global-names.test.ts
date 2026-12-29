import assert from "node:assert/strict";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import { globalAtEnd, ownEnding } from "./hand-written.js";
import { matched, Written } from "./written.js";

// A host global the compiler was not told of, named as a parameter or as a top-level variable a function uses before its
// `let`: that use is `TSR070`, never the global of its name (V30 §29, #3706), and a parameter of its name fails
// (`host-calls.test.ts`: without the global). Each function is a region of its own, so each play runs the compiler's
// output, which must call the entries named.

const test = expectedTest(import.meta.url);

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const object = (
  properties: Record<string, SerializableRuntimeValue>,
): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});

/** `w`'s plan, its host global `t` given only at the start: no name at compile time. */
const program = (source: string) => new Written(source, { globals: [] });

test("a parameter named like a host global fails as today's when it is bound", async () => {
  const w = program("function f(x) {\n  say x, instant\n}\nf(2)\nexit");
  const entries = ["declareParameter", "call", "say"];
  assert.equal(matched(await w.compiled(entries, undefined, 7, { x: 9 })), "failed");
  assert.equal(matched(await w.compiled(entries)), "halted");
});

test("a join before the let is TSR070, never a store into the host global of its name", async () => {
  // `appendField` finds no field and gives way to the join, whose read of `t` is `unset`'s TSR070; the globals are in
  // the row, the host's `t` as given.
  const w = program("function grow {\n  t += [3]\n}\ngrow()\nlet t = [0]\nexit");
  const entries = ["unset", "appendField", "binary", "unsetStore", "declare", "call"];
  assert.equal(matched(await w.compiled(entries, undefined, 7, { t: list(1, 2) })), "failed");
});

test("an assignment before the let is TSR070, never a store into the host global of its name", async () => {
  const w = program("function put {\n  t = [3]\n}\nput()\nlet t = [0]\nexit");
  const trace = await w.compiled(["unsetStore", "declare", "call"], undefined, 7, { t: list(1) });
  assert.match(ownEnding(trace), /^TSR070 /u);
  assert.deepEqual(globalAtEnd(trace, "t"), list(1));
});

test("a change of a top-level variable before its let is TSR070 and leaves the host global of its name", async () => {
  // The receiver's preparation finds no binding: TSR070 at `t`, and the host's `t` is as given.
  const w = program("function grow {\n  t.add(3)\n}\ngrow()\nlet t = [0]\nexit");
  const trace = await w.compiled(["unset", "method", "declare", "call"], undefined, 7, {
    t: list(1),
  });
  assert.match(ownEnding(trace), /^TSR070 /u);
  assert.deepEqual(globalAtEnd(trace, "t"), list(1));
});

test("a store through a reference rooted at a variable before its let is TSR070, with or without a host global of its name", async () => {
  const w = program("function store {\n  t.x = 5\n}\nstore()\nlet t = { x: 1 }\nexit");
  const entries = ["prepareField", "validateTarget", "storeProperty", "release", "declare", "call"];
  // TSR070 at the root in both plays; the host's `t` keeps its `x`.
  assert.equal(matched(await w.compiled(entries, undefined, 7, { t: object({ x: 0 }) })), "failed");
  assert.equal(matched(await w.compiled(entries)), "failed");
});
