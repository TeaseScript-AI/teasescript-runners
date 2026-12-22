import assert from "node:assert/strict";
import baseTest from "node:test";

import { playContinued } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Calls that wait at a real stop, played on generated code and restored from their save and forked at each stop
// (`playContinued`): recursion, and the order of a statement's operands around a call that waits. Defaults, returns
// and loops through a wait are the waiting families'; a deep call chain through a wait is
// `tests/runtime/chain/deep-chain.test.ts`'s.

test("direct and mutual recursion that waits in each call goes on as it was after a restore or fork at each wait", async () => {
  const direct = await playContinued(
    [
      "function factorial(value) {",
      "  wait 1 s",
      "  if value <= 1 { return 1 }",
      "  return value * factorial(value - 1)",
      "}",
      "say factorial(3)",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(direct.said, ["6"]);
  const mutual = await playContinued(
    [
      "function even(value) { wait 1 s\nif value == 0 { return true }\nreturn odd(value - 1) }",
      "function odd(value) { wait 1 s\nif value == 0 { return false }\nreturn even(value - 1) }",
      "say even(3)",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(mutual.said, ["false"]);
});

test("calls that wait among a statement's operands keep their order and the values before them across a restore or fork", async () => {
  const { said } = await playContinued(
    [
      "let order = []",
      "let items = [0]",
      'function indexFunction { wait 1 s\norder.add("index")\nreturn 0 }',
      'function valueFunction { wait 1 s\norder.add("value")\nreturn 7 }',
      "items[indexFunction()] = valueFunction()",
      "let first = { nested: [0] }",
      "let second = { nested: [0] }",
      "let target = first",
      "function mark(value) { wait 1 s\norder.add(value)\nreturn value }",
      'function counted(value) { wait 1 s\norder.add("${value}")\nreturn value }',
      "function retarget { wait 1 s\ntarget = second\nreturn 7 }",
      'let listValue = [randomInteger(1..=1), mark("list")]',
      'let templateValue = "${randomInteger(5..=5)}:${mark("template")}"',
      "let binaryValue = randomInteger(1..=1) + counted(2)",
      "target.nested[0] = retarget()",
      "target.nested.add(counted(8))",
      'say order.join(",")',
      "say items[0]",
      'say listValue.join(",")',
      "say templateValue",
      "say binaryValue",
      'say target.nested.join(",")',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(said, [
    "index,value,list,template,2,8",
    "7",
    "1,list",
    "5:template",
    "3",
    "7,8",
  ]);
});
