import baseTest from "node:test";

import { assertStatedPlays, lines, type StatedPlay } from "./stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A file `call`. Each row's says, ending and globals are stated from V30 §29 and §30: the call keeps its position, also
// in a function, loop or block, and resumes after it when the called file reaches `end`, also from its function or
// block; each entry starts with fresh top-level variables.

/** A called file that says `x` and ends. */
const X = 'say "x", instant\nend';

const ROWS: Readonly<Record<string, StatedPlay>> = {
  // A place inside a construct after the call is reached through the dispatch, which the call's case leaves. First:
  // where that case leaves `p` set, later rows' loops never end, and this row fails instead.
  "a call in an if, then an if holding a wait": {
    files: {
      "main.tease": lines(
        "global n = 0",
        'say "start", instant',
        "if n == 0 {",
        '    call "x.tease"',
        '    say "in if", instant',
        "}",
        "if n == 0 {",
        "    wait 1 s",
        '    say "waited", instant',
        "}",
        "exit",
      ),
      "x.tease": X,
    },
    says: ["start", "x", "in if", "waited"],
    ending: "halted",
    globals: { n: 0 },
  },
  // The same through a computed call's case, in a function called twice.
  "a computed call in an if, then an if holding a wait, in a function": {
    files: {
      "main.tease": lines(
        "function visit(file) {",
        '    if file == script("x.tease") {',
        "        call (file)",
        "    }",
        '    if file == script("x.tease") {',
        "        wait 1 s",
        '        say "second way", instant',
        "    }",
        '    return "return"',
        "}",
        "repeat 2 {",
        '    say "${visit(script("x.tease"))}", instant',
        "}",
        "exit",
      ),
      "x.tease": X,
    },
    says: ["x", "second way", "return", "x", "second way", "return"],
    ending: "halted",
  },
  plain: {
    files: {
      "main.tease": lines('say "a", instant', 'call "x.tease"', 'say "back", instant', "exit"),
      "x.tease": X,
    },
    says: ["a", "x", "back"],
    ending: "halted",
  },
  // One draw per call from the session's generator: seed 7's first three of two are 0, 0, 1.
  picked: {
    files: {
      "main.tease": lines(
        "for i in [1, 2, 3] {",
        '    call "p-*.tease"',
        "}",
        'say "back", instant',
        "exit",
      ),
      "p-a.tease": 'say "a", instant\nend',
      "p-b.tease": 'say "b", instant\nend',
    },
    says: ["a", "a", "b", "back"],
    ending: "halted",
  },
  "computed, from script()": {
    files: {
      "main.tease": lines(
        'let room = "x"',
        'say "a", instant',
        'call script("${room}.tease")',
        'say "back", instant',
        "exit",
      ),
      "x.tease": X,
    },
    says: ["a", "x", "back"],
    ending: "halted",
  },
  tagged: {
    files: {
      "main.tease": lines('say "a", instant', 'call tagged "t"', 'say "back", instant', "exit"),
      "t.tease": '---\ntags: "t"\n---\nsay "t", instant\nend',
    },
    says: ["a", "t", "back"],
    ending: "halted",
  },
  // The function's frame is kept: its `return` runs after the called file ends.
  "from a function": {
    files: {
      "main.tease": lines(
        "function f(k) {",
        '    say "in f", instant',
        '    call "x.tease"',
        "    return k + 1",
        "}",
        'say "${f(1)}", instant',
        "exit",
      ),
      "x.tease": X,
    },
    says: ["in f", "x", "2"],
    ending: "halted",
  },
  "in a loop": {
    files: {
      "main.tease": lines(
        "for i in [1, 2] {",
        '    say "i ${i}", instant',
        '    call "x.tease"',
        "}",
        "exit",
      ),
      "x.tease": X,
    },
    says: ["i 1", "x", "i 2", "x"],
    ending: "halted",
  },
  "the called file waits": {
    files: {
      "main.tease": lines('say "a", instant', 'call "w.tease"', 'say "back", instant', "exit"),
      "w.tease": 'wait 1 s\nsay "late", instant\nend',
    },
    says: ["a", "late", "back"],
    ending: "halted",
  },
  // A file called from a block returns into that block.
  "from a timer's block": {
    files: {
      "main.tease": lines(
        "timer async 1 s {",
        '    say "block", instant',
        '    call "x.tease"',
        '    say "block back", instant',
        "}",
        "wait 2 s",
        'say "main", instant',
        "exit",
      ),
      "x.tease": X,
    },
    says: ["block", "x", "block back", "main"],
    ending: "halted",
  },
  "from a button's block": {
    files: {
      "main.tease": lines(
        'showPermanentButton "Go" {',
        '    say "pressed", instant',
        '    call "x.tease"',
        '    say "button back", instant',
        "}",
        "wait 2 s",
        "exit",
      ),
      "x.tease": X,
    },
    says: ["pressed", "x", "button back"],
    ending: "halted",
    presses: [1],
  },
  // A `goto` of a file replaces the called file; the call waits on, and the file it went to ends it.
  "the called file goes to a file that ends": {
    files: {
      "main.tease": lines('say "m", instant', 'call "a.tease"', 'say "back", instant', "exit"),
      "a.tease": 'say "a", instant\ngoto "b.tease"',
      "b.tease": 'say "b", instant\nend',
    },
    says: ["m", "a", "b", "back"],
    ending: "halted",
  },
  nested: {
    files: {
      "main.tease": lines('say "m", instant', 'call "a.tease"', 'say "back", instant', "exit"),
      "a.tease": 'say "a", instant\ncall "b.tease"\nsay "a back", instant\nend',
      "b.tease": 'say "b", instant\nend',
    },
    says: ["m", "a", "b", "a back", "back"],
    ending: "halted",
  },
  "end in the called file's function": {
    files: {
      "main.tease": lines('say "m", instant', 'call "c.tease"', 'say "back", instant', "exit"),
      "c.tease": lines(
        "function fin {",
        '    say "fin", instant',
        "    end",
        "}",
        "fin()",
        'say "not reached", instant',
        "end",
      ),
    },
    says: ["m", "fin", "back"],
    ending: "halted",
  },
  "end in the called file's timer's block": {
    files: {
      "main.tease": lines('say "m", instant', 'call "c.tease"', 'say "back", instant', "exit"),
      "c.tease": lines(
        "timer async 1 s {",
        '    say "block end", instant',
        "    end",
        "}",
        "wait 5 s",
        'say "late", instant',
        "end",
      ),
    },
    says: ["m", "block end", "back"],
    ending: "halted",
  },
  // Each entry starts with fresh top-level variables.
  "a called file's record is fresh at each call": {
    files: {
      "main.tease": lines('say "m", instant', 'call "c.tease"', 'call "c.tease"', "exit"),
      "c.tease": 'let k = 0\nk += 1\nsay "k ${k}", instant\nend',
    },
    says: ["m", "k 1", "k 1"],
    ending: "halted",
  },
  "the called file's function reads its let before it runs": {
    files: {
      "main.tease": lines('say "m", instant', 'call "c.tease"', "exit"),
      "c.tease": lines("function f {", '    say "${v}", instant', "}", "f()", "let v = 1", "end"),
    },
    says: ["m"],
    ending: "TSR070 at c.tease:2",
  },
  // main calls a; a's computed call is one too deep, refused before its destination, which would fail, is evaluated.
  "a computed call past the depth limit": {
    files: {
      "main.tease": lines("global n = 5", 'say "m", instant', 'call "a.tease"', "exit"),
      "a.tease": lines('say "a", instant', 'call script(["x.tease"][n])', "end"),
      "x.tease": X,
    },
    says: ["m", "a"],
    ending: "TSR047 at a.tease:2",
    globals: { n: 5 },
    fresh: { maxCallDepth: 1 },
  },
  // The same for a tag query, which matches no file: the depth check comes first.
  "a tagged call past the depth limit": {
    files: {
      "main.tease": lines('call "d.tease"', "exit"),
      "d.tease": lines(
        "let threshold = 2",
        'say "d", instant',
        'call tagged "rank" > threshold',
        "end",
      ),
      "rank.tease": '---\ntags: rank: 1\n---\nsay "rank", instant\nend',
    },
    says: ["d"],
    ending: "TSR047 at d.tease:3",
    fresh: { maxCallDepth: 1 },
  },
  "a computed call of the running file": {
    files: {
      "main.tease": lines('say "m", instant', 'call "a.tease"', "exit"),
      "a.tease": lines('let me = "a"', 'say "a", instant', 'call script("${me}.tease")', "end"),
    },
    says: ["m", "a"],
    ending: "TSR069 at a.tease:3",
  },
  // The label's case and the completed call's are one place.
  "a label right after a call": {
    files: {
      "main.tease": lines(
        "global n = 0",
        'say "start", instant',
        "label top",
        "n += 1",
        'call "x.tease"',
        "label after",
        'say "after ${n}", instant',
        "if n == 1 {",
        "    goto top",
        "}",
        "if n == 2 {",
        "    n += 1",
        "    goto after",
        "}",
        "exit",
      ),
      "x.tease": X,
    },
    says: ["start", "x", "after 1", "x", "after 2", "after 3"],
    ending: "halted",
    globals: { n: 3 },
  },
};

test("a file call runs as V30 §29 and §30 say, from wherever it stands, also restored at each stop", async () => {
  await assertStatedPlays(ROWS);
});
