import assert from "node:assert/strict";
import test from "node:test";

import type { Program } from "../../src/ast.js";
import { compileSource } from "../../src/index.js";
import { parse } from "../../src/parser.js";

const COMPARES = "'=' gives a variable a value. Write '==' to compare two values.";
const NEEDS_NO_THEN = "The '{' of a block needs no 'then' before it, as in 'if score > 3 {'.";
const NEEDS_NO_DO = "The '{' of a block needs no 'do' before it, as in 'while score < 3 {'.";
const NEEDS_NO_TIMES = "The '{' of a block needs no 'times' before it, as in 'repeat 3 {'.";
const NO_BLOCK = "Expected '{' to start the block.";
const CLOSE_YOURS =
  "Write '}' on its own line after the last line of the block you meant to close.";

/** The errors of a source or its parse, each as `CODE line:column: message`. */
function errors(source: string | Pick<ReturnType<typeof parse>, "diagnostics">): string[] {
  return (typeof source === "string" ? parse(source) : source).diagnostics.map(
    ({ code, message, span }) =>
      `${code} ${span.start.line + 1}:${span.start.column + 1}: ${message}`,
  );
}

/** `program` as JSON without its places. */
function withoutPlaces(program: Program): string {
  return JSON.stringify(
    program,
    (key, value: unknown) => (/span$/iu.test(key) ? undefined : value),
    1,
  );
}

test("a slip at the start of a block gives one error, and who follows it gets the script as it was read", () => {
  for (const [slip, expected, followed] of [
    [
      'let x = 5\nif x > 3 then { say "big" }\nexit',
      [`TSP018 2:10: ${NEEDS_NO_THEN}`],
      'let x = 5\nif x > 3 { say "big" }\nexit',
    ],
    // Here `then` is a name, with an `and` forgotten before it: the words hold for that too.
    [
      'let ready = true\nlet then = false\nif ready then { say "go" }\nexit',
      [`TSP018 3:10: ${NEEDS_NO_THEN}`],
      'let ready = true\nlet then = false\nif ready { say "go" }\nexit',
    ],
    [
      'let x = 5\nif x > 3 then\n{\n  say "big"\n}\nexit',
      [`TSP018 2:10: ${NEEDS_NO_THEN}`],
      'let x = 5\nif x > 3\n{\n  say "big"\n}\nexit',
    ],
    [
      'repeat 3 times { say "a" }\nexit',
      [`TSP018 1:10: ${NEEDS_NO_TIMES}`],
      'repeat 3 { say "a" }\nexit',
    ],
    [
      "let x = 5\nwhile x > 3 do {\n  x -= 1\n}\nexit",
      [`TSP018 2:13: ${NEEDS_NO_DO}`],
      "let x = 5\nwhile x > 3 {\n  x -= 1\n}\nexit",
    ],
    [
      'let x = 1\nswitch x do {\n  case 1 then { say "one" }\n}\nexit',
      [`TSP018 2:10: ${NEEDS_NO_DO}`, `TSP018 3:10: ${NEEDS_NO_THEN}`],
      'let x = 1\nswitch x {\n  case 1 { say "one" }\n}\nexit',
    ],
    [
      'playAudio "a.mp3" {\n  at 2 s do { say "two" }\n}\nexit',
      [`TSP018 2:10: ${NEEDS_NO_DO}`],
      'playAudio "a.mp3" {\n  at 2 s { say "two" }\n}\nexit',
    ],
    [
      'let name = "Bo"\nif name = "Bo" {\n  say "Hi"\n}\nexit',
      [`TSP018 2:9: ${COMPARES}`],
      'let name = "Bo"\nif name == "Bo" {\n  say "Hi"\n}\nexit',
    ],
    [
      'let x = 5\nif x > 7 { say "a" } else if x = 5 { say "b" } else { say "c" }\nexit',
      [`TSP018 2:32: ${COMPARES}`],
      'let x = 5\nif x > 7 { say "a" } else if x == 5 { say "b" } else { say "c" }\nexit',
    ],
    // The value of each comparison stays its own, on both sides of the `and`.
    [
      'let a = 1\nlet x = 5\nwhile a = 1 and x = 5\n{\n  say "Hi"\n  x -= 1\n}\nexit',
      [`TSP018 3:9: ${COMPARES}`, `TSP018 3:19: ${COMPARES}`],
      'let a = 1\nlet x = 5\nwhile a == 1 and x == 5\n{\n  say "Hi"\n  x -= 1\n}\nexit',
    ],
    [
      'let box = { size: 1 }\nif not (box = { size: 1 }) { say "other" }\nexit',
      [`TSP017 2:13: ${COMPARES}`],
      'let box = { size: 1 }\nif not (box == { size: 1 }) { say "other" }\nexit',
    ],
  ] as const) {
    const read = parse(slip);
    const meant = compileSource(followed);
    assert.deepEqual(errors(read), expected, slip);
    assert.equal(withoutPlaces(read.program), withoutPlaces(meant.program), slip);
    assert.deepEqual(meant.diagnostics, [], followed);
  }
});

test("the block after any other word is read, with one error that names no word", () => {
  for (const [source, place] of [
    ['let b = true\nlet a = { label: true }\nif b a.label { say "both" }\nexit', "3:6"],
    ['let x = 5\nif x equals max({ a: 5 }.a, 2)\n{\n  say "five"\n}\nexit', "2:6"],
    // For at least and for not equal, so the '=' has no word about comparing.
    ['let x = 5\nif x => 5 {\n  say "big"\n}\nexit', "2:6"],
    ['let x = 5\nif x =! 5 {\n  say "other"\n}\nexit', "2:6"],
    // No value to compare with, and a question whose own value the '=' would compare.
    ['if true = {\n  say "big"\n}\nexit', "1:9"],
    ['if askText "Name?" = "Bo" {\n  say "Hi"\n}\nexit', "1:20"],
    // A text can start a statement as well as an entry of a dict.
    ['let x = 5\nif x > 3, {\n  " a ".trim()\n}\nexit', "2:9"],
    ['let x = 5\nif (x > 3)) {\n  say "big"\n}\nexit', "2:11"],
    ['let n = 3\nrepeat n = 3 {\n  say "a"\n}\nexit', "2:10"],
  ] as const)
    assert.deepEqual(errors(source), [`TSP018 ${place}: ${NO_BLOCK}`], source);
});

test("the search for a block's '{' takes no other one", () => {
  // The `{` of the `else`, of a timer, of an object, and of the next clause: taking it would add
  // the errors of its content, or lose the second `default`.
  for (const [source, first, later] of [
    ["let x = 5\nif x > 3 then greet() else { let = 5 }\nexit", `TSP018 2:10: ${NO_BLOCK}`, []],
    ["let x = 5\nif x > 3\n  timer async 1 s { let = 5 }\nexit", `TSP018 3:3: ${NO_BLOCK}`, []],
    [
      "let x = 5\nlet o = { a: 0 }\nif x > 3\n  o = { a: 1 }\nsay o.a\nexit",
      `TSP018 4:3: ${NO_BLOCK}`,
      [],
    ],
    [
      'let x = 2\nswitch x {\n  case 1\n  default { say "a" }\n  default { say "b" }\n}\nexit',
      `TSP018 4:3: ${NO_BLOCK}`,
      ["TSP038 5:3"],
    ],
  ] as const) {
    const found = errors(source);
    assert.equal(found[0], first, source);
    // (the same place may hold a second error)
    assert.deepEqual(
      found
        .map((error) => error.split(": ")[0]!)
        .filter((error) => !error.endsWith(` ${first.split(" ")[1]!.slice(0, -1)}`)),
      later,
      source,
    );
  }
  // `==` alone would not do: after a value with an error of its own, beside an `otherwise` or a second comparison, and
  // in the assignment below a condition that was not finished.
  for (const head of [
    "5 m = 5 {}",
    "5 = 5 m {}",
    "y otherwise 0 = 0 {}",
    "0 = y otherwise 0 {}",
    "true = y > 0 {}",
    "true and\n  y = 2",
    "(true and\n  y = 2",
    "(true or not\n  y = 2",
  ])
    assert.ok(!errors(`let y = 1\nif ${head}\nexit`).some((error) => error.includes("'=='")), head);
  // A '{' that may start an object or dict is no block, so the 'then' before one has no word about it.
  for (const literal of ["{}", "{ a: 1 }", '{ "a": 1 }', "{ [k]: 1 }"])
    assert.equal(
      errors(`let k = "a"\nlet o = {}\nif o then ${literal} {\n  say "yes"\n}\nexit`)[0],
      `TSP018 3:6: ${NO_BLOCK}`,
      literal,
    );
  // A permanent button takes no `{` on the next line, so the error is about the '{' and not the 'then' above it.
  assert.deepEqual(errors('showPermanentButton "Stop" then\n{\n  exit\n}\nwait 1 s\nexit'), [
    "TSP018 1:28: Expected '{' with what the button does when clicked, such as 'showPermanentButton \"Stop\" { goto stopped }'.",
  ]);
});

test("a forgotten '}' names the line of the block that is open", () => {
  const atEnd = (line: number) =>
    `The block that starts on line ${line} is still open at the end of the file. Write its '}' after the last line that belongs to the block.`;
  const nested = (what: string, line: number) =>
    `A '}' is missing. Check the ${what} that starts on line ${line} and any block inside it. ${CLOSE_YOURS}`;
  for (const [source, expected] of [
    ['let n = 3\nif n > 2 {\n  let o = [1]\n\nsay "Next"\nexit\n', [`TSP007 7:1: ${atEnd(2)}`]],
    // The `}` of line 5 closes the `if` for the parser, though the `if` may lack it for the creator. Without
    // indentation nothing shows which block does.
    [
      'function greet(x) {\nif x > 3 {\nsay "big"\nsay "done"\n}\ngreet(5)\nexit\n',
      [`TSP007 8:1: ${nested("block", 1)}`],
    ],
    [
      'function greet(x) {\n  if x > 3 {\n    say "big"\ngreet(5)\n',
      [`TSP007 5:1: ${atEnd(2)}`, `TSP007 5:1: ${nested("block", 1)}`],
    ],
    ['let n = 1\nswitch n {\ncase 1 { say "one" }\n', [`TSP007 4:1: ${nested("switch", 2)}`]],
  ] as const)
    assert.deepEqual(errors(source), expected, source);
});

test("a '}' forgotten before an 'else', a clause of a switch or a media cue is missing there, and what follows is read", () => {
  const before = (line: number, word: string) =>
    `The block that starts on line ${line} has no '}' before this '${word}'.`;
  for (const [slip, place, line, word] of [
    ['let n = 3\nif n > 2 {\n  say "a"\n@else {\n  say "b"\n}\nexit', "4:1", 2, "else"],
    [
      'function f(n) {\n  if n > 2 {\n    say "a"\n  @else if n > 1 {\n    say "b"\n  }\n}\nf(3)\nexit',
      "4:3",
      2,
      "else",
    ],
    [
      'let n = 1\nswitch n {\n  case 1 {\n    say "a"\n  @case 2 { say "b" }\n}\nexit',
      "5:3",
      3,
      "case",
    ],
    [
      'let n = 1\nswitch n {\n  case 1 {\n    say "a"\n  @default { say "b" }\n}\nexit',
      "5:3",
      3,
      "default",
    ],
    // The clauses that could go on from a name, as `case(2)` and `case - 2` do.
    ...(["case (2)", "case -2", "case is integer"] as const).map(
      (clause) =>
        [
          `let n = 1\nswitch n {\n  case 1 {\n    say "a"\n  @${clause} { say "b" }\n}\nexit`,
          "5:3",
          3,
          "case",
        ] as const,
    ),
    [
      'playAudio "a.mp3" {\n  at 1 s {\n    say "a"\n  @beforeEnd (2 s) { say "b" }\n}\nexit',
      "4:3",
      2,
      "beforeEnd",
    ],
    [
      'playAudio "a.mp3" {\n  at 2 s {\n    say "a"\n  @finish { say "b" }\n}\nexit',
      "4:3",
      2,
      "finish",
    ],
  ] as const) {
    const source = slip.replace("@", "");
    const read = parse(source);
    const meant = compileSource(slip.replace("@", "}\n"));
    const told = `TSP001 ${place}: ${before(line, word)}`;
    assert.deepEqual(errors(read), [
      `${told} Every '{' needs its own '}', as in 'if true { exit }'.`,
    ]);
    // Who asks for a compile is told where to write it, as the project compiles with it there.
    assert.deepEqual(errors(compileSource(source)), [
      `${told} Write '}' on a line of its own before '${word}'.`,
    ]);
    assert.equal(withoutPlaces(read.program), withoutPlaces(meant.program), source);
    assert.notEqual(meant.plan, null, source);
  }
  // The line is as the others end.
  const windows = "if true {\r\n  exit\r\n@  else { exit }\r\n";
  assert.equal(parse(windows.replace("@", "")).repair?.source, windows.replace("@", "}\r\n"));
  // The `if` lacks its `}` for the creator and has taken that of the case, which would change the script in its place.
  assert.deepEqual(
    errors(
      'let n = 1\nswitch n {\ncase 1 {\nif n > 0 {\nn += 1\nsay "a"\n}\ncase 2 { say "b" }\n}\nexit',
    ),
    [
      `TSP001 8:1: Check the block that starts on line 3 and any block inside it. A '}' is missing before this 'case'. ${CLOSE_YOURS}`,
    ],
  );
  for (const source of [
    // An index, a call, an assignment, a difference and a value with a unit may start with the word of a clause or cue.
    ...["case [2] { exit }", "case(2)", "case = 2", "case calendar { exit }"].map(
      (statement) => `switch 1 {\n  case 1 {\n    say "a"\n    ${statement}\n}\nexit`,
    ),
    'playAudio "a.mp3" {\n  at 1 s {\n    say "a"\n  at -2 s { say "b" }\n}\nexit',
    'let y = 2 s\nplayAudio "a.mp3" {\n  at 1 s {\n    say "a"\n  beforeEnd y { say "b" }\n}\nexit',
    // The braces around each `else` all close, so none is missing there: it stands apart from its `if`, also below a
    // forgotten `)`.
    'let n = 3\nif n > 2 {\n  if n > 5 { say "a" }\n  say "b"\n  else { say "c" }\n}\nif n > 1 {\n  say "d"\nexit',
    'function f(x) {\n  let y = round(2.5\n  if x > 3 {\n    say "big"\n    else { say "small" }\n  }\n}\nf(5)\nexit',
  ])
    assert.ok(!errors(source).some((error) => error.includes("before this '")), source);
});

test("right scripts keep their blocks: words such as 'then' as names, and an '=' that gives a value", () => {
  for (const source of [
    'let then = 1\nlet do = 3\nlet times = 2\nif then == 1\n{\n  say "a"\n}\nrepeat times { say "b" }\nwhile do == 3 { do = (4) }\nexit',
    'let xs = [showPermanentButton "Stop" { exit }, showPermanentButton "Go" { say "go" }]\nexit',
  ])
    assert.deepEqual(compileSource(source).diagnostics, [], source);
});
