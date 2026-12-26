import assert from "node:assert/strict";
import test from "node:test";

import type { Program } from "../../src/ast.js";
import { compileProject, compileSource, type ProjectSourceFile } from "../../src/index.js";
import { parse } from "../../src/parser.js";

// After a lost comma, or a `=` where `:` belongs, a creator gets one error at the slip and none on a line that is right
// (#1147). Each script is written as it was meant, with the slips made in it.

type Slip = readonly [from: string, to: string];

function withSlips(meant: string, slips: readonly Slip[]): string {
  let source = meant;
  for (const [from, to] of slips) {
    assert.equal(source.split(from).length, 2, `${from} stands once in ${source}`);
    source = source.replace(from, () => to);
  }
  return source;
}

function errors(source: string): [place: string, message: string][] {
  return compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, span, message }) => [
      `${code} ${span.start.line + 1}:${span.start.column + 1}`,
      message,
    ]);
}

const places = (source: string) => errors(source).map(([place]) => place);

/** The project with each line that a message shows in place of the line of its error, or `null` where none shows one. */
function pasted(files: readonly ProjectSourceFile[]): ProjectSourceFile[] | null {
  const parts = new Map(files.map(({ path, source }) => [path, source.split(/(\r?\n)/u)]));
  let shows = false;
  for (const { path, message, span } of compileProject(files).diagnostics) {
    const line = / Write '(.*?)'\.(?: To compare two values, write '=='\.)?$/u.exec(message)?.[1];
    if (line === undefined) continue;
    parts.get(path)![span.start.line * 2] = line;
    shows = true;
  }
  return shows ? files.map(({ path }) => ({ path, source: parts.get(path)!.join("") })) : null;
}

function shape(program: Program): string {
  return JSON.stringify(program, (key, value: unknown) =>
    /span$/iu.test(key) ? undefined : value,
  );
}

const TOY = `let toy = {
  name: "Black plug",
  size: 4,
  worn: false
}
say toy.name
exit
`;

/** Each with the place of its error. */
const SINGLE: readonly (readonly [meant: string, slip: Slip, place: string])[] = [
  // A comma.
  [TOY, ['plug",', 'plug"'], "TSP017 2:21"],
  [`let v = [1, 2]\nexit\n`, ["1, 2", "1 2"], "TSP017 1:12"],
  [
    `let toys = dict{\n  "tea": 2, // cups\n  "cake": 1\n}\nexit\n`,
    ["2, //", "2 //"],
    "TSP017 2:19",
  ],
  // Read as an index of the list before it.
  [`let board = [[1, 2], [3, 4]]\nexit\n`, ["], [", "] ["], "TSP017 1:21"],
  [
    `showPopup(\n  message: "Done",\n  buttonText: "Go"\n)\nexit\n`,
    ['"Done",', '"Done"'],
    "TSP017 2:18",
  ],
  [
    `function greet(name, title) {\n  say name\n}\nexit\n`,
    ["name, title", "name title"],
    "TSP017 1:21",
  ],
  [
    `let stock = dict{ "tea": 2 }\nfor name, count in stock {\n  say name\n}\nexit\n`,
    ["name, count", "name count"],
    "TSP017 2:10",
  ],
  // A name that is a command starts no statement before its `:`.
  [`let step = {\n  size: 1,\n  wait: 4\n}\nexit\n`, ["size: 1,", "size: 1"], "TSP017 2:10"],
  // The spaces at the start of the line belong to the text.
  [`say """\nabc\n  def""".substring(0, 8)\nexit\n`, ["(0, 8", "(0 8"], "TSP017 3:22"],
  // `=` for `:`.
  [TOY, ["size: 4", "size = 4"], "TSP005 3:8"],
  [`let toys = dict{ "tea": 2, "cake": 1 }\nexit\n`, ['"tea": 2', '"tea"=2'], "TSP005 1:23"],
  [
    `let key = "tea"\nlet toys = dict{ [key]: 2, "cake": 1 }\nexit\n`,
    ["[key]:", "[key] ="],
    "TSP005 2:24",
  ],
  [
    `function make {\n  let t = timer(duration: 4 s, async: true) {\n    say "Go."\n  }\n  wait 5 s\n}\nexit\n`,
    ["duration: 4", "duration = 4"],
    "TSP005 2:26",
  ],
  [
    `let answer = askChoice stay: "Stay", leave: "Leave", prefill: "stay"\nexit\n`,
    ["prefill:", "prefill ="],
    "TSP005 1:62",
  ],
];

test("a lost comma or a '=' for ':' gives one error, which shows the line as it should be", () => {
  for (const [meant, slip, place] of SINGLE) {
    const source = withSlips(meant, [slip]);
    assert.deepEqual(places(source), [place], source);
    // The parser keeps all that was meant, and who writes that line has a script that compiles.
    const [read, right] = [parse(source), parse(meant)];
    assert.deepEqual(shape(read.program), shape(right.program), source);
    assert.equal(read.statementRanges.length, right.statementRanges.length, source);
    assert.deepEqual(errors(meant), [], meant);
    for (const end of ["\n", "\r\n"]) {
      const [wrote, wanted] = [source, meant].map((text) => text.replaceAll("\n", end));
      const project = [{ path: "main.tease", source: wrote! }];
      assert.deepEqual(pasted(project), [{ path: "main.tease", source: wanted }]);
    }
  }
});

test("a line is shown only where the script compiles with it, and else the rule with an example", () => {
  const announce = "let score = 2\nfunction announce(ok) { say ok }\n";
  for (const [source, place, rule] of [
    // The parameter is `ok`: here `==` was meant.
    [`${announce}announce(score = 2)\nexit\n`, "TSP005 3:16", "To compare two values, write '=='."],
    // `round` takes its second value by name.
    ["let x = round(3.2 1)\nexit\n", "TSP017 1:19", "as in 'greet(\"Bo\", 3)'."],
    // Another error stays, as a missing '}'.
    ["let box = { size = 1\nexit\n", "TSP005 1:18", "as in '{ size: 1 }'."],
    [
      `let long = { first: "a long text of some words" second: "and another long text of more words" }\nexit\n`,
      "TSP017 1:49",
      "as in '{ size: 1, weight: 4 }'.",
    ],
  ] as const) {
    const [[at, message] = ["", ""]] = errors(source);
    assert.equal(at, place, source);
    assert.ok(message.includes(rule) && !message.includes(" Write '"), message);
  }
});

test("a project shows every line that makes it right, or none", () => {
  const main = 'let v = [1 2]\ngoto "room.tease"\n';
  const room = "let box = { size /* cm */ = 4 }\nsay box.size\nexit\n";
  const project = (source: string, path: string, other: string) => [
    { path: "main.tease", source },
    { path, source: other },
  ];
  // A comment stays.
  assert.deepEqual(
    pasted(project(main, "room.tease", room)),
    project(main.replace("1 2", "1, 2"), "room.tease", room.replace("*/ =", "*/ :")),
  );
  for (const files of [
    // One slip has two repairs, in the same file or in another.
    project(`let a = 1\nlet b = 2\nlet both = [a b]\n${room}`, "room.tease", "exit\n"),
    project(`let a = 1\nlet b = 2\nlet both = [a b]\n${main}`, "room.tease", room),
    // The list of files has an error of its own.
    project(room, "../room.tease", "exit\n"),
  ])
    assert.equal(pasted(files), null, files[0]!.source);
  // The source of a host's file is read once, as it may read otherwise the next time.
  let reads = 0;
  const { diagnostics } = compileProject([
    {
      path: "main.tease",
      get source() {
        reads += 1;
        return "let sizes = [1 2]\nexit\n";
      },
    },
  ]);
  assert.match(diagnostics[0]!.message, / Write 'let sizes = \[1, 2\]'\.$/u);
  assert.equal(reads, 1);
});

test("a '}' lost before an 'else' is told at its block, and the 'else' is right", () => {
  const inIf = (inner: string) => `if true {\n${inner}\n} else {\n  say "c"\n}\nexit\n`;
  const lost =
    'let lucky = true\nrepeat 2 {\n  if lucky {\n    for toy in ["rope", "ball"] {\n      say toy\n  } else {\n    say "Nothing"\n  }\n}\nexit\n';
  for (const [source, place, says, below] of [
    [
      lost,
      "TSP007 5:14",
      "close the '{' on line 4 with a '}' on a line of its own below line 5.",
      5,
    ],
    // The indentation shows the block outside or inside, wherever the braces put it.
    [inIf("  repeat 2 {\n    while true {\n      break\n    }"), "TSP007 5:6", "'{' on line 2 ", 5],
    [inIf("  repeat 2 {\n    while true {\n      break\n  }"), "TSP007 5:4", "'{' on line 3 ", 4],
    [
      'let size = 1\nswitch size {\n  case 1 {\n    if true {\n      say "a"\n  } case 2 {\n    say "b"\n  }\n}\nexit\n',
      "TSP007 5:14",
      "'{' on line 4 ",
      5,
    ],
    // Without it only one block can lack its '}', or several can.
    [inIf('repeat 2 {\nsay "a"'), "TSP007 3:8", "The '{' on line 2 lacks its own '}'", 3],
    [
      inIf('repeat 2 {\nwhile true {\nbreak\n}\nsay "a"'),
      "TSP007 6:8",
      "Check the block that starts on line 2 and any block inside it.",
      6,
    ],
  ] as const) {
    const [[at, message] = ["", ""], ...others] = errors(source);
    assert.deepEqual([at, others], [place, []], source);
    assert.ok(message.includes(says), message);
    assert.deepEqual(errors(source.split("\n").toSpliced(below, 0, "}").join("\n")), []);
  }
  // A comma lost in that block has its own error.
  assert.deepEqual(places(inIf("  repeat 2 {\n    let v = [1 2]")), ["TSP017 3:16", "TSP007 3:18"]);
  // Every '{' has its '}', so the 'else' of the loop is the mistake. A '}' lost further down, or before an 'else' above,
  // changes nothing.
  const loop = 'if true {\n  repeat 2 {\n    say "a"\n  } else {\n    say "c"\n  }\n}\n';
  for (const source of [`${loop}exit\n`, `${loop}repeat 2 {\n  say "a"\nexit\n`])
    assert.equal(places(source)[0], "TSP002 4:5", source);
  const above = 'if true {\n  repeat 2 {\n    say "a"\n} else {\n  say "b"\n}\n';
  assert.deepEqual(places(`${above}${loop}exit\n`).slice(0, 2), ["TSP007 3:12", "TSP002 10:5"]);
  assert.deepEqual(places(`while true {\n${above}${loop}break\n}\nexit\n`).slice(0, 2), [
    "TSP007 4:12",
    "TSP002 11:5",
  ]);
});

test("a slip may stand on another line than the first error that follows from it", () => {
  for (const [source, expected] of [
    // The second list was read as an index of the first, up to its comma.
    ["let board = [[1, 2] [\n  3, 4]]\nexit\n", ["TSP017 1:21"]],
    // The parentheses seemed to end after the question.
    ['let on = (askBoolean "Go?",\n  yesText = "Sure")\nexit\n', ["TSP005 2:11"]],
    // The first speaker lacks its '}', which stays the first error.
    [
      'speaker ann {\n  firstName: "Ann"\n\nspeaker dom {\n  items = [{ v: 1 }, { v: 2 }]\n  size: 4\n}\nexit\n',
      ["TSP007 4:1", "TSP005 5:9"],
    ],
  ] as const)
    assert.deepEqual(places(source), expected, source);
});

test("a name that an ask refuses keeps the error that says so", () => {
  const source = 'let code = askPassword "Code?", prefill = "x"\nexit\n';
  const [[place, message] = ["", ""]] = errors(source);
  assert.equal(place, "TSP002 1:31");
  assert.ok(message.includes("askPassword takes only 'hint:'"));
});

test("a slip that repeats gives one error for each, and a mistake below keeps its own", () => {
  for (const [slips, expected] of [
    [
      [
        ["name: ", "name = "],
        ["size: ", "size = "],
        ["worn: ", "worn = "],
      ],
      ["TSP005 2:8", "TSP005 3:8", "TSP005 4:8"],
    ],
    [
      [
        ['plug",', 'plug"'],
        ["4,", "4"],
      ],
      ["TSP017 2:21", "TSP017 3:10"],
    ],
    [
      [
        ['plug",', 'plug"'],
        ["say toy.name", "let = 5"],
      ],
      ["TSP017 2:21", "TSP013 6:5"],
    ],
    [
      [
        ["size: ", "size = "],
        ["say toy.name", "say max(1, 2"],
      ],
      ["TSP005 3:8", "TSP017 6:13"],
    ],
    // A '}' too many still closes nothing.
    [
      [
        ['plug",', 'plug"'],
        ["exit", "}\nexit"],
      ],
      ["TSP017 2:21", "TSP001 7:1"],
    ],
    // A number too large, in a part that was not read before, is an error of its own: all errors stay as they were.
    [
      [
        ['plug",', 'plug"'],
        ["size: 4", `size: ${"9".repeat(400)}`],
      ],
      ["TSP017 2:21", "TSP001 3:3", "TSP001 4:3", "TSP001 5:1"],
    ],
  ] as const)
    assert.deepEqual(places(withSlips(TOY, slips)), expected, JSON.stringify(slips));
});

test("two names side by side may lack a comma or an operator, so no line is shown", () => {
  const [[place, message] = ["", ""]] = errors("let low = max(score bonus, 2)\nexit\n");
  assert.equal(place, "TSP017 1:21");
  assert.ok(message.startsWith("A ',' or an operator is missing between 'score' and 'bonus'."));
  assert.doesNotMatch(message, / Write '/u);
});

test("a line below the slip belongs to the group only where the group's own closer stands below it", () => {
  // `log = 2` stands in the object, which its `}` closes.
  const closed = "let box = { size = 1,\nlog = 2\n}\nexit\n";
  assert.deepEqual(places(closed), ["TSP005 1:18", "TSP005 2:5"]);
  for (const [source, line] of [
    // The `}` is the block's, so `score = 2` is a statement, and the object is not closed.
    [
      "let score = 1\nif score == 1 {\n  let box = { size = 1,\n  score = 2\n}\nexit\n",
      "score = 2",
    ],
    // The `)` of the line itself is missing, so the `}` may close anything.
    ["let box = { size = 1,\nlog = max(1\n}\nexit\n", "log = max(1"],
  ] as const) {
    const { statementRanges } = parse(source);
    const start = source.indexOf(line);
    assert.ok(
      statementRanges.some((range) => range.kind === "statement" && range.start === start),
      source,
    );
  }
  // `let = 5` lacks its name, also in an object that is closed.
  assert.ok(
    places("if true {\n  let toy = {\n    size = 4,\n    let = 5\n  }\n}\nexit\n").includes(
      "TSP013 4:9",
    ),
  );
  // In a call, a bare word on the next line is as likely a statement.
  const call = errors('music.pause(\ntimer 3 s "Still"\nmusic.resume)\nexit\n');
  assert.ok(call.every(([, message]) => !message.includes("A ',' is missing here")));
});

test("a reading with more errors than the script had is not taken", () => {
  // One error now, and the next one once it is repaired.
  assert.deepEqual(places("let toy = { size=1,weight=2 }\nexit\n"), ["TSP005 1:17"]);
  // That keeps no other statement from its repair.
  const [, [, message] = ["", ""]] = errors(
    "let toy = { size = 1 weight = 2 }\nlet v = [1 2]\nexit\n",
  );
  assert.ok(message.startsWith("A ',' is missing here."), message);
  // The line that starts with `exit` ends both groups, and an error that only the repaired file has is not taken.
  assert.deepEqual(places("let v = [\n{ size = 1,\nexit\n]\nexit\n"), [
    "TSP005 2:8",
    "TSP017 2:11",
    "TSP017 2:12",
    "TSP001 4:1",
  ]);
});

test("a wrong unit in a list keeps its own error, which names its repair", () => {
  assert.deepEqual(places("let v = [2 s, 5 mins]\nexit\n"), ["TSP033 1:17"]);
  assert.deepEqual(places("let v = [2 s, 90s]\nexit\n"), ["TSP033 1:17"]);
  assert.deepEqual(places("let v = [2 s, 1 h 30 min]\nexit\n"), ["TSP033 1:19"]);
});

test("a file with a text that is not closed keeps its errors", () => {
  const source = 'let v = [1 2]\nsay "open\nexit\n';
  assert.ok(errors(source).every(([, message]) => !message.includes("A ',' is missing here")));
});

test("a repair does not hide that a word has a capital too many", () => {
  // With the comma alone the line still starts with `Let`.
  assert.ok(places("Let m = [1 2]\nWait 1 s\nexit\n").length > 2);
});
