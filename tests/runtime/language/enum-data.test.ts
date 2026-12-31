import assert from "node:assert/strict";
import test from "node:test";

import { playContinued, playValid } from "../../helpers/runtime/emitted-play.js";

// The data of an enum (V30 §15, #9514): a use is worked out where it stands, as its data written there would be.

const lines = (...text: string[]) => `${text.join("\n")}\nexit`;

test("a mistake in an entry's data stops the play where the entry is used, and nowhere else", () => {
  const play = (...story: string[]) => {
    const source = lines(
      "enum E { a { n: 1 }, bad { m: 1, n: [1, 2][5] } }",
      'say "before"',
      ...story,
    );
    const { said, failure } = playValid(source);
    return [said, failure?.code, failure?.message.split(". ").at(-1), failure?.span.start];
  };
  const mistake = { offset: 43, line: 0, column: 43 };
  const used = (line: number) => `The script uses this value on line ${line}.`;
  assert.deepEqual(play('say "${E.a.n}"'), [["before", "1"], undefined, undefined, undefined]);
  // All of the entry is worked out, and of the enum by `toObject()`; a function's line is the use's.
  assert.deepEqual(play('say "${E.bad.m}"'), [["before"], "TSR025", used(3), mistake]);
  assert.deepEqual(play("let m = E.toObject()"), [["before"], "TSR025", used(3), mistake]);
  assert.deepEqual(play('say "${E.toObject().a.n}"'), [["before"], "TSR025", used(3), mistake]);
  assert.deepEqual(play("function f {", "  return E.bad.n", "}", "f()"), [
    ["before"],
    "TSR025",
    used(4),
    mistake,
  ]);
});

test("what a use gives is its own, and the enum keeps its data", () => {
  const { said } = playValid(
    lines(
      "enum E { a { n: 1, xs: [1], rows: [{ k: 5 }] }, none }",
      "global g = E.toObject()",
      "let m = E.toObject()",
      "m.a.n += 1",
      "m.a.xs.add(2)",
      'say "${m.a.n} ${g.a.n} ${E.a.n}, ${m.a.xs.length} ${g.a.xs.length} ${E.a.xs.length}"',
      "let xs = E.a.xs",
      "xs.add(3)",
      "let row = E.a.rows[0]",
      "row.k += 1",
      "for r in E.a.rows { r.k += 1 }",
      'say "${xs.length} ${row.k}, ${E.a.xs.length} ${E.a.rows[0].k}, ${E.toObject().a.n}"',
      'say "${E.toObject().a.xs.removeFirst()} ${E.toObject().a.xs.removeFirst()}"',
    ),
  );
  assert.deepEqual(said, ["2 1 1, 2 1 1", "2 6, 1 5, 1", "1 1"]);
});

test("a use says what its data written out says, across waits, restored and forked", async () => {
  const data = '{ n: 3, t: "x", xs: [1, 2, 3], d: 2 s, room: script("room.tease") }';
  const story = (use: string) =>
    lines(
      "function f(p, q = @.n) { return p + q }",
      'timer async hidden 1 s { say "in a block ${@.n}" }',
      "let total = @.n + f(@.n) * @.xs[1]",
      "wait @.d",
      'say "${total} ${@.t} ${@.xs}"',
      "for x in @.xs {",
      "  wait 1 s",
      '  if x == @.n or @.xs.contains(x + 1) { say "${x}" }',
      "}",
      "call (@.room)",
    ).replaceAll("@", use);
  const room = { path: "room.tease", source: 'say "room"\nend' };
  const said = async (first: string, use: string) =>
    (await playContinued([{ path: "main.tease", source: `${first}\n${story(use)}` }, room])).said;
  const written = await said("// (no enum)", `(${data})`);
  assert.equal(written.at(-1), "room");
  assert.deepEqual(await said(`enum E { a ${data} }`, "E.a"), written);
});
