import assert from "node:assert/strict";
import test from "node:test";

import type { Program } from "../../src/ast.js";
import { compileProject, compileSource } from "../../src/index.js";
import { parse } from "../../src/parser.js";

const BY_INDENTATION =
  /^A '\}' is missing\. If the indentation is right, close the '\{' on line (\d+) with a '\}' on a line of its own below line (\d+)\.$/u;
const NAMES_NONE = /any block inside it/u;

/** `program` as JSON without its places. */
function withoutPlaces(program: Program): string {
  return JSON.stringify(program, (key, value: unknown) =>
    /span$/iu.test(key) ? undefined : value,
  );
}

/** A script, and what is left of it without the line of its `}` marked with `§`. */
function lose(marked: string): { meant: string; slip: string } {
  return { meant: marked.replace("§", ""), slip: marked.replace(/\n[ \t]*\}§/u, "") };
}

test("a lost '}' names the block that the indentation shows, and who follows it gets the script that was meant", () => {
  for (const [name, marked, block, below] of [
    [
      "a block inside",
      'repeat 3 {\n  if true {\n    say "a"\n  }§\n  say "b"\n}\nsay "c"\nexit\n',
      2,
      3,
    ],
    [
      "the block around it, which ends before other code",
      'repeat 3 {\n  if true {\n    say "a"\n  }\n  say "b"\n}§\nsay "c"\nexit\n',
      1,
      5,
    ],
    [
      "a block that ends with the file, whose last line has a comment and no line break",
      "f()\nexit\nfunction f {\n  if true { wait 1 s } // rest\n}§",
      3,
      4,
    ],
    [
      "the block of an 'else', behind a block of the same statement",
      'let n = randomInteger(1..=2)\nif n > 1 {\n  say "a"\n} else {\n  for x in [1, 2] {\n    say x\n  }§\n}\nexit\n',
      5,
      6,
    ],
    [
      "a block with an 'else' below the block around it",
      'let n = randomInteger(1..=2)\nrepeat 2 {\n  if n > 1 {\n    for x in [1, 2] {\n      say x\n    }§\n  }\n  else {\n    say "b"\n  }\n}\nexit\n',
      4,
      5,
    ],
    [
      "lines that go on at any depth, in a list and after an operator",
      'repeat 2 {\n  let xs = [\n      1,\n    2\n  ]\n  let y = xs.length +\n        2\n  if y > 3 {\n    say y\n  }§\n  say "b"\n}\nexit\n',
      8,
      9,
    ],
    [
      "a text over lines at the margin, right before the place",
      'repeat 2 {\n  if true {\n    say """\nfar } left {\n"""\n  }§\n  say "b"\n}\nexit\n',
      2,
      5,
    ],
    [
      "a comment behind the last line, and one below it",
      'repeat 2 {\n  if true {\n    say "a" // }\n    // {\n  }§\n  say "b"\n}\nexit\n',
      2,
      3,
    ],
    ["tabs alone", 'repeat 3 {\n\tif true {\n\t\tsay "a"\n\t}§\n\tsay "b"\n}\nexit\n', 2, 3],
    [
      "a comment over two lines behind the last line",
      'repeat 3 {\n  if true {\n    say "a" /* later:\n    say "b" */\n  }§\n  say "c"\n}\nexit\n',
      2,
      4,
    ],
    [
      "a 'return' and a 'break' that keep their function and loop",
      'global function f {\n  repeat 2 {\n    say "a"\n  }§\n  for x in [1, 2] {\n    if x > 1 { break }\n  }\n  return 1\n}\nf()\nexit\n',
      2,
      3,
    ],
    [
      "a statement over lines right after the block",
      'function f {\n  if true {\n    say "a"\n  }\n}§\nlet xs = [\n  1\n]\nexit\n',
      1,
      4,
    ],
  ] as const) {
    const { meant, slip } = lose(marked);
    const read = compileSource(slip);
    assert.equal(read.diagnostics.length, 1, name);
    const [, line, place] = BY_INDENTATION.exec(read.diagnostics[0]!.message) ?? [];
    assert.deepEqual([line, place].map(Number), [block, below], name);
    const lines = slip.split("\n");
    lines.splice(Number(place), 0, "}");
    const followed = compileSource(lines.join("\n"));
    assert.deepEqual(followed.diagnostics, [], name);
    assert.equal(withoutPlaces(followed.program), withoutPlaces(parse(meant).program), name);
  }
});

test("a lost '}' names no block where a line or another mistake speaks against the one the indentation shows", () => {
  const inner = (body: string, after = "") =>
    `let n = 1\nrepeat 3 {\n  if n > 0 {\n${body}  say "b"\n}\n${after}exit\n`;
  for (const [name, slip] of [
    ["the lines of the block stand no deeper than it", inner('  say "a"\n')],
    ["two lines of one block at two depths", inner('    say "a"\n      say "deeper"\n')],
    [
      "a '}' that stands deeper than the line of its block",
      'repeat 3 {\n  repeat 2 {\n    say "a"\n    }\n  say "b"\nexit\n',
    ],
    [
      "a line that has left two blocks, which start on one line",
      'let n = 1\nrepeat 3 { if n > 0 {\n  say "a"\nsay "b"\n}\nexit\n',
    ],
    [
      "an 'else' that would lose its 'if'",
      'let n = 1\nrepeat 3 {\n  if n > 0 {\n    say "a"\n}\nelse {\n  say "b"\n}\nexit\n',
    ],
    [
      "a '}' at the margin, and the rest of the block below it",
      'let n = 1\nif n > 0 {\n  if n > 2 {\n    say "a"\n}\n  say "b"\nsay "c"\nexit\n',
    ],
    [
      "a second '}' lost, in a statement further down",
      'repeat 3 {\n  if true {\n    say "a"\n  say "b"\n}\nrepeat 2 {\n  say "c"\nexit\n',
    ],
    [
      "a line indented with tabs among lines with spaces",
      inner('    say "a"\n\t\tsay "deeper at every width"\n'),
    ],
    [
      "a variable that would be out of reach",
      'for breath in [2 s] {\n  say "Inhale"\nwait breath\nrepeat 2 {\n  say "Exhale"\n}\nexit\n',
    ],
    ["a '}' too many above", `}\n${inner('    say "a"\n')}`],
    ["a quote lost further down", inner('    say "a"\n', 'say "c\n')],
    ["another mistake in the statement", inner('    say "a"\n    let = 5\n')],
  ] as const) {
    const messages = compileSource(slip).diagnostics.map(({ message }) => message);
    assert.ok(
      messages.some((message) => NAMES_NONE.test(message)),
      name,
    );
    assert.ok(!messages.some((message) => BY_INDENTATION.test(message)), name);
  }
});

test("a '}' lost before an 'else' or a clause behind a '}' is told at its block where the script compiles with it", () => {
  for (const [marked, place, block, below] of [
    [
      'let lucky = true\nrepeat 2 {\n  if lucky {\n    for toy in ["rope", "ball"] {\n      say toy\n    }§\n  } else {\n    say "Nothing"\n  }\n}\nexit\n',
      "5:14",
      4,
      5,
    ],
    [
      'let size = 1\nswitch size {\n  case 1 {\n    if size > 0 {\n      say "a"\n    }§\n  } case 2 {\n    say "b"\n  } default {\n    say "c"\n  }\n}\nexit\n',
      "5:14",
      4,
      5,
    ],
  ] as const) {
    const { meant, slip } = lose(marked);
    const { diagnostics } = compileSource(slip);
    assert.deepEqual(
      diagnostics.map(({ code, message, span: { start } }) => [
        `${code} ${start.line + 1}:${start.column + 1}`,
        BY_INDENTATION.exec(message)?.slice(1).map(Number),
      ]),
      [[`TSP007 ${place}`, [block, below]]],
      slip,
    );
    const followed = slip.split("\n").toSpliced(below, 0, "}").join("\n");
    assert.equal(
      withoutPlaces(compileSource(followed).program),
      withoutPlaces(parse(meant).program),
    );
  }
});

test("an 'else' behind a '}' keeps its error where nothing proves which block lacks its '}'", () => {
  const lost = 'if true {\n  repeat 2 {\n    say "a"\n} else {\n  say "c"\n}\n';
  const errorsOf = (files: Readonly<Record<string, string>>) =>
    compileProject(Object.entries(files).map(([path, source]) => ({ path, source })))
      .diagnostics.filter(({ severity }) => severity === "error")
      .map(({ code }) => code);
  for (const [name, source] of [
    [
      "a variable would be out of reach",
      'if true {\n  for card in ["A", "B"] {\n    say "First"\n    repeat 2 {\n      say card\n  }\n  say card\n} else {\n  say "c"\n}\nexit\n',
    ],
    [
      "a 'break' would leave another loop",
      'repeat 2 {\n  if true {\n    while true {\n      say "a"\n    break\n  } else {\n    say "c"\n  }\n}\nexit\n',
    ],
    [
      "the 'else' is a loop's, and the block around it is open",
      'repeat 3 {\n  if true {\n    repeat 2 {\n      say "a"\n  } else {\n      say "c"\n    }\n  }\n  break\nexit\n',
    ],
    ["there is no indentation", `${lost.replaceAll(/^ +/gmu, "")}exit\n`],
    [
      "the lines contradict each other, below a property named as an operator",
      'let breath = { in: 1 s }\nif true {\n  repeat 2 {\n    say "Inhale"\n  wait breath.in\n    say "Exhale"\n} else {\n  say "c"\n}\nexit\n',
    ],
  ] as const)
    assert.deepEqual(errorsOf({ "main.tease": source }), ["TSP002"], name);
  // Another error of the project, also one that can be repaired with it.
  for (const [room, others] of [
    ["exit\n", []],
    ["say unknown\nexit\n", ["TSV002"]],
    ["let sizes = [1 2]\nexit\n", ["TSP017"]],
  ] as const)
    assert.deepEqual(
      errorsOf({ "main.tease": `${lost}goto "room.tease"\n`, "room.tease": room }),
      others.length === 0 ? ["TSP007"] : ["TSP002", ...others],
      room,
    );
});

test("a lost '}' names its block beside another file that lost one or lacks the names of this file, and not beside another mistake", () => {
  const lost = 'repeat 3 {\n  if true {\n    say "a"\n  say "b"\n}\n';
  const messages = (room: string) =>
    compileProject([
      {
        path: "main.tease",
        source: `${lost}goto "room.tease"\nglobal function greet {\n  say "Hi"\n}\n`,
      },
      { path: "room.tease", source: room },
    ]).diagnostics.map(({ message }) => message);
  const blocks = (room: string) =>
    messages(room).map((message) => BY_INDENTATION.exec(message)?.slice(1));
  assert.deepEqual(blocks(`${lost}exit\n`), [
    ["2", "3"],
    ["2", "3"],
  ]);
  assert.deepEqual(blocks("greet()\nexit\n"), [["2", "3"], undefined]);
  assert.match(messages("say toy\nexit\n")[0]!, NAMES_NONE);
});

test("a lost '}' names its block beside the errors that it alone causes", () => {
  const { diagnostics } = compileSource(
    'playAudio async "a.mp3" {\n  finish {\n    say "a"\n}\nsay "b"\nexit\n',
  );
  const messages = diagnostics.map(({ message }) => message);
  assert.ok(messages.some((message) => !BY_INDENTATION.test(message)));
  assert.deepEqual(BY_INDENTATION.exec(messages.at(-1)!)?.slice(1), ["2", "3"]);
});
