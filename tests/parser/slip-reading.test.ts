import assert from "node:assert/strict";
import test from "node:test";

import type { Program } from "../../src/ast.js";
import type { Diagnostic } from "../../src/diagnostics.js";
import { compileProject, compileSource, type ProjectSourceFile } from "../../src/index.js";
import { parse } from "../../src/parser.js";

// After a lost comma, a `=` where `:` belongs, or a lost or doubled `{` of a block, a creator gets one error at the slip
// and none on a line that is right (#1147). Each script is written as it was meant, with the slips made in it.

type Slip = readonly [from: string, to: string];

function withSlips(meant: string, slips: readonly Slip[]): string {
  let source = meant;
  for (const [from, to] of slips) {
    assert.equal(source.split(from).length, 2, `${from} stands once in ${source}`);
    source = source.replace(from, () => to);
  }
  return source;
}

const found = (source: string) =>
  compileSource(source).diagnostics.filter(({ severity }) => severity === "error");
const placeOf = ({ code, span }: Diagnostic) =>
  `${code} ${span.start.line + 1}:${span.start.column + 1}`;
const errors = (source: string) =>
  found(source).map((each) => [placeOf(each), each.message] as const);
const places = (source: string) => found(source).map(placeOf);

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

/** `source` with the edit of a brace that its error names, made where that stands, or `null` where it names none. */
function braceMended(source: string, { message, span }: Diagnostic): string | null {
  const { offset } = span.start;
  if (message.startsWith("A '{' is missing here."))
    return `${source.slice(0, offset)}{${source.slice(offset)}`;
  if (message.startsWith("This '{' is one too many."))
    return source.slice(0, offset) + source.slice(offset + 1);
  return null;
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
    "TSP017 2:11",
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

/** A '{' of a block, lost or doubled: each with the place of its error. */
const BRACES: readonly (readonly [meant: string, slip: Slip, place: string])[] = [
  // The '}' of the block, an 'else' and what stands in it are right.
  [
    `if true { // now\n  say "a"\n}\nelse if false {\n  say "b"\n} else { say "c" }\nexit\n`,
    ["true {", "true"],
    "TSP018 1:8",
  ],
  [`if true { say "a" } else { say "b" }\nexit\n`, ["else {", "else"], "TSP018 1:25"],
  [`for x in [\n  1,\n  2\n] {\n  say x\n}\nexit\n`, ["] {", "]"], "TSP018 4:2"],
  [`function greet(name) {\n  say name\n}\ngreet("Bo")\nexit\n`, [") {", ")"], "TSP018 1:21"],
  [`switch 2 {\n  case 1 { say "a" }\n}\nexit\n`, ["switch 2 {", "switch 2"], "TSP018 1:9"],
  [
    `switch 2 {\n  case 1 {\n    say "a"\n  }\n  case 2 {\n    say "b"\n  }\n  default { say "c" }\n}\nexit\n`,
    ["case 1 {", "case 1"],
    "TSP018 2:9",
  ],
  [`showPermanentButton "Go" {\n  say "a"\n}\nexit\n`, [`"Go" {`, `"Go"`], "TSP018 1:25"],
  [`if max(2, 1) > 1 {\n  say "a"\n}\nexit\n`, ["> 1 {", "> 1"], "TSP018 1:17"],
  // Above what stands in such a block alone.
  [`speaker bo {\n  name: "Bo"\n}\nexit\n`, ["bo {", "bo"], "TSP018 1:11"],
  [
    `playAudio "a.mp3" {\n  at 5 s {\n    say "a"\n  }\n}\nexit\n`,
    [`"a.mp3" {`, `"a.mp3"`],
    "TSP018 1:18",
  ],
  [
    `playAudio "a.mp3" {\n  at 5 s {\n    say "a"\n  }\n  finish {\n    say "b"\n  }\n}\nexit\n`,
    ["finish {", "finish"],
    "TSP018 5:9",
  ],
  // On the line of its sound, and behind a position over two lines.
  [`playVideo "a.mp4" { finish { say "a" }\n}\nexit\n`, ["finish {", "finish"], "TSP018 1:27"],
  [
    `playAudio "a.mp3" {\n  at 1 s +\n    2 s {\n    say "a"\n  }\n}\nexit\n`,
    ["2 s {", "2 s"],
    "TSP018 3:8",
  ],
  // One too many.
  [`if true {\n  say "a"\n} else {\n  say "b"\n}\nexit\n`, ["else {", "else { {"], "TSP001 3:10"],
  // The '}' behind a head ends an empty block, was typed for the '{', or is one too many before it.
  [`switch 1 {\n  case 1 { }\n  default { exit }\n}\nexit\n`, ["1 { }", "1 }"], "TSP018 2:9"],
  [`if true {\n  say "a"\n}\nexit\n`, ["true {", "true }"], "TSP018 1:8"],
  [
    `if true\n{\n  for k, v in dict{ "a": 1 }\n  {\n    say k\n  }\n}\nexit\n`,
    ["1 }", "1 }}"],
    "TSP018 3:29",
  ],
  // Between blocks with the '{' on a line of its own.
  [
    `if false\n{\n  if true {\n    say "a"\n  }\n}\nelse\n{\n  say "b"\n}\nexit\n`,
    ["true {", "true"],
    "TSP018 3:10",
  ],
  [`switch 2 {\n  case 1 { say "a" }\n}\nexit\n`, ["2 {", "2 {{"], "TSP001 1:11"],
  // The block that lacks its '}' then is told at the end of the file, behind another statement.
  [
    `playVideo "a.mp4" {\n  finish { say "a" }\n}\nexit\n`,
    ["finish {", "finish {{"],
    "TSP001 2:11",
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

test("a lost or a doubled '{' of a block gives one error, at its place", () => {
  for (const [meant, slip, place] of BRACES) {
    const source = withSlips(meant, [slip]);
    const [error, ...rest] = found(source);
    assert.ok(error !== undefined, source);
    assert.deepEqual([placeOf(error), rest], [place, []], source);
    const { message } = error;
    const more = (brace: string) => slip[1].split(brace).length - slip[0].split(brace).length;
    const lost = slip[1].includes("}")
      ? "Expected '{' to start the block"
      : "A '{' is missing here";
    const says = more("{") > 0 ? "This '{' is one too many" : lost;
    assert.ok(message.startsWith(`${says}. `), `${source}: ${message}`);
    assert.match(message, /, as in '/u);
    const [read, right] = [parse(source), parse(meant)];
    assert.deepEqual(shape(read.program), shape(right.program), source);
    assert.deepEqual(errors(meant), [], meant);
    // The parser alone gives the example.
    const general =
      more("{") > 0 ? "Check the two opening braces" : "Expected '{' to start the block";
    assert.ok(read.diagnostics[0]!.message.startsWith(`${general}. `), source);
    // What the compiler proves is the edit that the error names.
    if (!slip[1].includes("}")) assert.equal(read.repair?.source, braceMended(source, error));
  }
  for (const source of ["if true\r\n  exit\r\n}\r\n", "if true {{\r\n  exit\r\n}\r\nexit\r\n"])
    assert.equal(parse(source).repair?.source, braceMended(source, found(source)[0]!), source);
});

test("an edit for a brace is named only where the project compiles with that edit alone", () => {
  for (const [source, ...expected] of [
    // Without the second '{' the block ends at the '}' behind 'speaker bo', and 'x' is unknown below it.
    ["if true {{\nlet x = 1\nspeaker bo }\nsay x\nexit\n", "TSP001 1:10"],
    ["if true {\nlet x = 1\nelse {\nsay x\n}\nexit\n", "TSP001 3:1"],
    // An error that is no parser's.
    ['repeat 2\n  say "a"\n}\nsay nobody\nexit\n', "TSP018 1:9"],
    ['repeat 2 {{\n  say "a"\n}\nsay nobody\nexit\n', "TSP001 1:11"],
    // Two mistakes, of which either edit alone leaves the other.
    ['repeat 2 {{\n  say "a"\n}\nif true\n}\nexit\n', "TSP001 1:11", "TSP018 4:8"],
    // The line of the 'else' starts with a comment, which may stand in the block.
    ['if true {\n  say "a"\n/* b */ else {\n  say "b"\n}\nexit\n', "TSP001 3:9"],
  ] as const) {
    assert.deepEqual(places(source), expected, source);
    for (const { message } of found(source)) {
      assert.doesNotMatch(message, / is missing here\.| is one too many\.| Write '/u);
      assert.match(message, /, as in '/u);
    }
  }
  // The other file of a project has to be right too.
  const project = (room: string) =>
    compileProject([
      { path: "main.tease", source: 'if true\n  say "a"\n}\ngoto "room.tease"\n' },
      { path: "room.tease", source: room },
    ]).diagnostics[0]!.message;
  assert.match(project("exit\n"), /^A '\{' is missing here\./u);
  assert.match(project("say nobody\nexit\n"), /^Expected '\{' to start the block\./u);
  assert.match(project("say )\nexit\n"), /^Expected '\{' to start the block\./u);
  assert.match(project("repeat 2\n  exit\n}\n"), /^Expected '\{' to start the block\./u);
});

test("a lost '{' where a bracket may start the first command is told in words, not at a place", () => {
  for (const [source, place] of [
    ['if true (say "a").remove()\n  say "b"\n}\nexit\n', "TSP018 1:27"],
    ['if true (\n  say "a"\n).remove()\n}\nexit\n', "TSP018 3:11"],
    // Also where a '{' at the end of the line compiles.
    ['let names = ["a"]\nif names [0].startsWith("a")\n  say "b"\n}\nexit\n', "TSP018 2:29"],
    [
      'let names = ["a"]\nif true { exit } else if names [0] == "a" and { a: 1 }.a == 1\n  exit\n}\nexit\n',
      "TSP018 2:62",
    ],
  ] as const) {
    const [[at, message] = ["", ""], ...rest] = errors(source);
    assert.deepEqual([at, rest], [place, []], source);
    assert.match(
      message,
      /^A '\{' is missing on the line .*, before the block's first command, as in '/u,
    );
  }
});

test("a bracket before the head of a block leaves no doubt about its lost '{'", () => {
  for (const [source, place] of [
    // In front of a block that has ended, and of one that is open.
    ['let names = ["a"]\nif names [0] == "a" { exit } else\n  exit\n}\nexit\n', "TSP018 2:34"],
    ['let names = ["a"]\nswitch names [0] { case "a"\n  exit\n}\n}\nexit\n', "TSP018 2:28"],
  ] as const) {
    const [[at, message] = ["", ""], ...rest] = errors(source);
    assert.deepEqual([at, rest], [place, []], source);
    assert.match(message, /^A '\{' is missing here\./u);
  }
});

test("a warning in the header changes nothing that is told of a slip", () => {
  const below = (header: string, source: string) => `---\n${header}\n---\n${source}\nexit\n`;
  for (const source of [
    "if true\n  exit\n}",
    "if true {{\n  exit\n}",
    "let v = [1 2]",
    'playAudio "a.mp3" {\n  at (1 s)\n    say "a"\n  }\n  finish { exit }\n}',
  ]) {
    const right = errors(below('tags: "slow"', source));
    assert.equal(right.length, 1, source);
    assert.deepEqual(errors(below('tags: "slow", "slow"', source)), right, source);
  }
  // An error there leaves the script wrong with the '{' too. Each stands where it stood.
  const told = compileSource(
    below('tags: slow\nkeywords: "a", "a"', "if true\n  exit\n}"),
  ).diagnostics;
  assert.deepEqual(told.map(placeOf), ["TSH008 2:7", "TSH014 3:16", "TSP018 5:8"]);
  assert.match(told[2]!.message, /^Expected '\{' to start the block\./u);
});

const TIMERS = "let i = 0\nlet a = timer async 5 s\nlet b = timer async 6 s\n";

test("a '{' lost before a list, which is no index and no type there, is told at its place", () => {
  for (const [source, place] of [
    ["if i == 0 [a, b][i].stop()\n  wait 1 s\n}", "4:10"],
    ["while i == 1 [\n  a, b][i].stop()\n}", "4:13"],
    ["repeat i [(say [1, 2] [0]), (say 3)][i].remove()\n}", "4:9"],
    // The list that is still open where the parser stops, and not an index in it.
    ["if i == 0 [[a] [0], b][i].stop()\n}", "4:10"],
    // Behind a property with the name of an operator.
    ["let f = { in: true }\nif f.in [a, b][i].stop()\n}", "5:8"],
    // Behind a type, also a list without parts and a list of objects.
    ["if i is number [].get(i, default: a).stop()\n}", "4:15"],
    ["if i is number? [{ of: a }, { of: b }][i].of.stop()\n}", "4:16"],
    // Behind what may stand without a block.
    ['timer async 3 s "Turn" [a, b][i].stop()\n}', "4:23"],
    // With its '}' on the line, one error is there without a repair too.
    ["timer async 3 s [a, b][i].stop() }", "4:16"],
    // In parentheses, where a closer put in on its own would let the statement read.
    ["let d = (timer async 3 s [\n].get(i, default: a).stop()\n  wait 1 s\n})", "4:25"],
    ['playAudio(file: "a.mp3") [a, b][i].stop()\n}', "4:25"],
    // Behind the position of a cue.
    ['playAudio "a.mp3" {\nat 0 s { say "a" }\nat 1 s [a, b][i].stop()\n}\n}', "6:7"],
  ] as const) {
    const [[at, message] = ["", ""], ...rest] = errors(`${TIMERS}${source}\nexit\n`);
    assert.deepEqual([at, rest], [`TSP018 ${place}`, []], source);
    assert.match(message, /^A '\{' is missing here\./u);
  }
  // In a later cue. This one with two commands below it keeps its errors (#9087), and may be told as well.
  const later = (below: string) =>
    places(
      `${TIMERS}playAudio "a.mp3" {\nat 0 s { say "a" }\nat (3 s) [a, b][i].stop()\n${below}}\n}\nexit\n`,
    );
  assert.deepEqual(later('say "b"\n'), ["TSP018 6:9"]);
  assert.match(
    later('say "b"\nwait 1 s\n').join(),
    /^(TSP018 6:9|TSP035 6:1,TSP017 6:12,TSP035 7:1,TSP035 8:1,TSP001 10:1)$/u,
  );
});

test("a '{' lost before a list beside a first cue without its own tells no more errors than without it", () => {
  const timer = "if true {\n  timer async 3 s|[a, b][i].stop()\n}\n";
  const cue = 'playAudio "a.mp3" {\n  at (1 s)|\n    wait 1 s\n  }\n  finish { wait 2 s }\n}\n';
  const read = (first: string, second: string) =>
    places(`${TIMERS}${timer.replace("|", first)}${cue.replace("|", second)}exit\n`);
  assert.deepEqual(read("\n", " {"), []);
  assert.deepEqual(read(" ", " {"), ["TSP017 5:21"]);
  assert.deepEqual(read("\n", ""), ["TSP018 9:3"]);
  assert.deepEqual(read(" ", ""), ["TSP017 5:21", "TSP018 8:3"]);
  // The first error stands at the cue, and its '{' is lost at the end of the statement above.
  const head = 'playAudio "a.mp3"\nat 3 s [a, b][i].stop() }\n}\nexit\n';
  assert.deepEqual(places(`${TIMERS}${head}`), ["TSP018 4:18", "TSP018 5:7"]);
});

test("another file of the project is checked beside a '{' lost before a list as it was", () => {
  const lost = "if i == 0 [timer async 1 s { global score = 1 }, a][i].stop()\n}";
  // A comma lost behind a property with the name of an operator, in whatever words (#9443).
  const comma =
    "let flags = [{ in: a }]\nlet alarms = [flags [0].in timer async 1 s { global score = 1 }]";
  for (const [main, room, ...expected] of [
    [lost, "global score = 2\nexit\n", "TSP018 4:10 Expected '{' to start the block."],
    [comma, "global score = 2\nexit\n", "TSP017 5:28 "],
    // The '{' would declare the name, which only the project with it shows.
    [
      lost,
      "say score\nexit\n",
      "TSP018 4:10 Expected '{' to start the block.",
      "TSV002 1:5 Unknown variable 'score'.",
    ],
    [lost, "exit\n", "TSP018 4:10 A '{' is missing here."],
  ] as const) {
    const told = compileProject([
      { path: "main.tease", source: `${TIMERS}${main}\ngoto "room.tease"\n` },
      { path: "room.tease", source: room },
    ]).diagnostics.map(({ code, message, span: { start } }, at) =>
      `${code} ${start.line + 1}:${start.column + 1} ${message}`.slice(0, expected[at]?.length),
    );
    assert.deepEqual(told, expected, `${main}\n${room}`);
  }
});

test("a '[' apart that starts no block keeps the errors it had", () => {
  const names = 'let names = ["Ana", "Jane"]\n';
  for (const [source, ...expected] of [
    // Read as a list, that of the 'if' would take the '}' of its block, and the 'else' stand alone.
    [
      'if names [0, 1].contains("y") {\n  say "a"\n}\nelse\n  say "b"\n}',
      "TSP017 2:12",
      "TSP018 2:12",
      "TSP018 5:5",
    ],
    ['say names [0, 1]\nif true\n  say "a"\n}', "TSP017 2:13", "TSP002 2:16", "TSP018 3:8"],
    // No list is told here, so the errors of the '(' stay as they are without the '[' too.
    [
      'say names [0, 1]\nif (true\n  say "a"\n}',
      "TSP017 2:13",
      "TSP002 2:16",
      "TSP017 3:9",
      "TSP001 5:1",
    ],
    // Read as a list, that of the sound would take the '}' of the 'if', and as many errors be told.
    [
      'if true {\n  playAudio names [0, 1].add("y")\n  if true\n    wait 1 s\n  }\n}',
      "TSP017 3:21",
      "TSP018 4:10",
    ],
    // One right behind the value belongs to it.
    ["repeat 2[names, names][0].shuffle()\n}", "TSP017 2:15", "TSP018 2:15", "TSP001 3:1"],
    // This one stands apart once the ')' is read as a ']', and the '[' far above it asks for the reading.
    [
      "say names [0]\nwait 1 s\nif names[0)[names, names][0].shuffle()\n}",
      "TSP017 4:11",
      "TSP018 4:11",
    ],
    // In the '(' that lacks its ')' the type goes on over the line below, and no more where that is repaired.
    [
      "if true [names, (names][0].shuffle() }\nlet same = 1 is number\n  | string",
      "TSP017 2:15",
      "TSP018 2:15",
    ],
  ] as const)
    assert.deepEqual(places(`${names}${source}\nexit\n`), expected, source);
});

test("a '{' that is lost or doubled beside another mistake", () => {
  for (const [source, ...expected] of [
    // In a bracket behind a head, which starts no first command.
    ['if true [ > 1\n  say "a"\n}', "TSP012 1:11", "TSP018 1:14"],
    // Each block that lacks its own, and a mistake in one.
    [
      'if true\n  repeat 2\n    say "a"\n    wait\n  }\n}',
      "TSP018 1:8",
      "TSP018 2:11",
      "TSP012 4:9",
    ],
    // A comma lost in the same block.
    ["if true\n  let v = [1 2]\n}", "TSP018 1:8", "TSP017 2:14"],
    // Without its '}' as well, nobody can tell where the block ends.
    ['if true\n  say "a"', "TSP018 2:3"],
    // Above and below blocks with the '{' on a line of its own.
    ['if (1 > 2\n{\n  if true\n    say "b"\n  }\n}', "TSP017 1:10", "TSP018 3:10"],
    [
      'if true\n{\n  if (1 > 2\n  {\n    say "a"\n  }\n  if true\n    let v = {\n      a: 1,\n      b: 2\n    }\n  }\n}',
      "TSP017 3:12",
      "TSP018 7:10",
    ],
    // Below a statement with a mistake of its own.
    [
      'let v = [1 2\nplayAudio "a.mp3" {\n  at 5 s\n    say "a"\n  }\n}',
      "TSP017 1:12",
      "TSP018 3:9",
    ],
    // What stands without a block too is told at the '}', which may be one too many.
    ['timer 5 s\n  say "a"\n}', "TSP001 3:1"],
    // On a line of its own.
    ['if true {\n{\n  say "a"\n}', "TSP001 2:1"],
    // Of two repairs that save as many errors, the one that leaves none.
    ['if true {{\n  let x = { name: "Bo"\n} else { exit }', "TSP001 1:10", "TSP017 2:23"],
    // Below a cue without its '{' the '}' under a list is that of the cue, and not the list's closer.
    [
      'switch 1 {\n  case 1 {\n    playAudio "a.mp3" {\n      at 1 s { say "b" }\n      at 3 s\n        let v = [1, 2\n      }\n    }\n  }\n  default { say "q" }\n}',
      "TSP018 5:13",
      "TSP017 6:22",
    ],
    // The '{' of the 'if' is on a line of its own, below a wrong closer, in a function that lacks its '}'.
    ["function outer\n{\nif (true]\n{\n}\nlet o = {a: 1, b: 2\n}", "TSP017 3:9", "TSP007 9:1"],
    // Inside a switch, whose 'case' seemed to end at the '}' of the 'if'.
    [
      'switch 1\n{\ncase 1\n{\n  if (true]\n  {\n    say "a"\n  }\n  wait 1 s\n}\ndefault\n{\n  exit\n}\n}',
      "TSP017 5:11",
    ],
    // The '{' is told at the end of the head, and the error that it explains stood at the '}' below.
    ["repeat 2\n{\nwait\nif true\n} else\n{ exit }\n}", "TSP012 3:5", "TSP018 4:8"],
    // Below a head that lacks a closer, with the '}' of an empty block, which could stand for its '{'.
    ["if ((true)\n{\nif true }", "TSP017 1:11", "TSP018 3:8"],
    ["if true {\nif ((true)\n{\nif true }\n}\n}", "TSP017 2:11", "TSP018 4:8"],
    // Where the '}' behind a head ends the block above it, which another repair needs, and one below a head does not.
    [
      "function f\nif true {\nlet o = {,}\nif true\n}\n}\nrepeat 2 }",
      "TSP018 1:11",
      "TSP004 3:10",
      "TSP018 4:8",
      "TSP018 7:10",
    ],
    // It would tell more in the whole file, whose object closes a block too many.
    [
      "if true {\nif true {\nrepeat 2 }\nlet o = { a 1, b: 2 }\nwait 1 s\n}\nwait 1 s\n}",
      "TSP018 3:9",
      "TSP005 4:13",
      "TSP001 8:1",
    ],
    // It ends an empty block, though to be typed for the '{' would explain more up to the block below.
    ['if true }\nif true\n  say "a"\n}', "TSP018 1:8", "TSP018 2:8"],
    // A meaning that saves nothing keeps none of the statements below it from being read.
    ['if true\nrepeat 2 }\nrepeat 2 }\n{\nsay "a"\n}', "TSP018 2:1", "TSP018 3:9"],
    // Below a mistake that nothing explains, where the '{' of a block may seem an object that lacks its '}'.
    [
      "if true\n{\nif ,,\n{\nif true\nscore = 1\nlet o = { a: 1 b: 2 }\n}\nwait 1 s\n}\n}",
      "TSP012 3:4",
      "TSP016 4:1",
      "TSP017 4:2",
      "TSP018 5:8",
      "TSP017 7:16",
      "TSP001 11:1",
    ],
    // Below an object that lacks its '}', which the braces of the blocks are paired with.
    [
      "function outer\n{\nlet o = {a: 1, b: 2\nswitch 1\n{\ncase 1\n}\ndefault\n{ exit }\n}\n}",
      "TSP017 3:20",
      "TSP018 6:7",
    ],
    // With a '}' too many as well.
    ['if true {{\n  say "a"\n}}', "TSP001 1:10", "TSP002 3:2"],
    // What repairs the line below while the '{' is there may not be what is wrong with it.
    ['if true {{\n  let q = (askText "A", nam: 1)\n}', "TSP001 1:10", "TSP032 2:25"],
    // One that is told as too many is not told as open too.
    ["if true {{\n  score = 1\n  let o = { a: 1\n}", "TSP001 1:10", "TSP007 6:1"],
    // A '}' too many is none lost: in a head, and where it ends a 'case' and what follows is skipped.
    ['if true {\n  for k, v in dict{ "a": 1 }} {\n    say k\n  }\n}', "TSP018 2:29"],
    [
      'switch 2 {\n  case 1 {\n    if true { say "a" }}\n    speaker player\n    say "b"\n  }\n}',
      "TSP038 4:5",
      "TSP038 5:5",
      "TSP001 7:1",
    ],
    // A closer that is missing is told as it is without the brace.
    [
      'if true\n{\n  if true\n    if false\n    { say "b" }\n    let v = [1, 2\n  }\n}',
      "TSP018 3:10",
      "TSP017 7:3",
    ],
  ] as const)
    assert.deepEqual(places(`${source}\nexit\n`), expected, source);
  // In a long function, where reading the block as an object would take the work that is left.
  const long = `function play {\n${'  say "a"\n'.repeat(3_000)}`;
  const block = "  if true {{\n    score = 1\n    bonus = 2\n  }\n}\n";
  assert.deepEqual(places(`${long}${block}play()\nexit\n`), ["TSP001 3002:12"]);
  // And where the braces would take it from the comma of a list.
  const lines = `function play {\n${'  say "a"\n'.repeat(400)}`;
  const both = '  if true\n    say "b"\n  }\n  let v = [\n    1 2,\n    3\n  ]\n}\n';
  assert.deepEqual(places(`${lines}${both}play()\nexit\n`), ["TSP018 402:10", "TSP017 406:7"]);
  // What a repair in brackets explained stays so with the '{' repaired as well: both are told, and in their own words.
  const [brace, comma, ...more] = errors(
    'if true {{\n  timer async 5 s {\n    say "b"\n  }\n  let x = {\n    a: 1\n    b: 2\n  }\n}\nexit\n',
  );
  assert.equal(brace?.[0], "TSP001 1:10");
  assert.equal(comma?.[0], "TSP017 6:9");
  assert.match(comma[1], /^A ',' is missing here\./u);
  assert.deepEqual(more, []);
  // Reading each '{' as a block's would tell one more, at the right line 6.
  const right = places("if true {\nelse\n{\nfor\n{\nscore = 1\nlet {}\n} 2, 3]\n}\n}\nexit\n");
  assert.notEqual(right.length, 0);
  assert.ok(!right.some((place) => place.includes(" 6:")), right.join());
  // In a long function a comma that was proved before the braces stays.
  const [first] = errors(
    `function play {\n${'  say "a"\n'.repeat(800)}let v = [1 2]\nif true }\n  say "b"\n}\n}\nplay()\nexit\n`,
  );
  assert.equal(first?.[0], "TSP017 802:12");
  assert.match(first[1], /^A ',' is missing here\./u);
});

test("beside a '}' behind a head no error names an edit for a brace", () => {
  const head = "Expected '{' to start the block. Check which block this '}' closes";
  const lost = "Expected '{' to start the block";
  const doubled = "Check the two opening braces";
  const inVideo = (cues: string) => `playVideo "a.mp4" {\nat 1 s { say 1 }\n${cues}\n}`;
  for (const [source, ...told] of [
    [inVideo("at 5 s }"), `TSP018 3:7 ${head}`],
    [inVideo("beforeEnd 1 s } { say 2 }"), `TSP018 3:14 ${head}`],
    [inVideo("finish }\nsay 2\n}"), `TSP018 3:7 ${head}`],
    ['speaker bo }\n  name: "Bo"\n}', `TSP018 1:11 ${head}`],
    ['speaker bo } {\n  name: "Bo"\n}', `TSP018 1:11 ${head}`],
    // Whose block lacks its '}' too.
    [
      'speaker bo }\n  name: "Bo"',
      `TSP018 1:11 ${head}`,
      "TSP001 2:3 Expected a supported TeaseScript statement.",
    ],
    // It ends the block above, and the braces of the others are still explained.
    [
      "if true\nif true {\nif true }\nif true {{\nsay 1\n}\n}",
      `TSP018 1:8 ${lost}`,
      `TSP018 3:9 ${head}`,
      `TSP001 4:10 ${doubled}`,
    ],
    // One more line explained beside it.
    [
      'speaker bo }\n  name = "Bo"\n}',
      `TSP018 1:11 ${head}`,
      "TSP005 2:8 In a speaker's block, ':' stands between a name and its value, not '='",
    ],
    // The braces of the two heads can be repaired in two ways.
    ["if true }\nrepeat 3 {{\n  exit\n}", `TSP018 1:8 ${head}`, `TSP001 2:11 ${doubled}`],
    ["if true }\nrepeat 3\n}\n  exit\n}", `TSP018 1:8 ${head}`, `TSP018 2:9 ${lost}`],
    // Whose first reading takes the '{' on its own line for an object's.
    ["if true }\n{\nif true\n}", `TSP018 1:8 ${head}`, `TSP018 3:8 ${lost}`],
    // The error stands before the wrong closer that ends the head, and not before the '}'.
    [
      "for k in [1, 2) }\nrepeat 3 {{\n  say k\n}",
      "TSP017 1:15 Expected ']' after the list literal.",
      `TSP018 1:15 ${head}`,
      `TSP001 2:11 ${doubled}`,
    ],
    // No reading repairs the head, whose error is the parser's own.
    [
      "switch 1 {\ncase 1 }\nsay 1\n}\nrepeat 3 {{\nexit\n}",
      `TSP018 2:8 ${head}`,
      "TSP001 4:1 This '}' closes nothing",
      `TSP001 5:11 ${doubled}`,
    ],
    [
      'repeat 3\nsay 1\n}\nplayVideo "a.mp4" {\nat 1 s { say 1 }\nat 5 s }',
      `TSP018 1:9 ${lost}`,
      `TSP018 6:8 ${head}`,
    ],
    [
      'repeat 3\nsay 1\n}\nplayVideo "a.mp4" {\nat 1 s { say 1 }\nfinish }',
      `TSP018 1:9 ${lost}`,
      `TSP018 6:8 ${head}`,
    ],
    [
      "if true\n{\nwhile false\n}\nfor k in [1, 2 }\n}",
      `TSP018 3:12 ${lost}`,
      "TSP017 5:16 Expected ']' after the list literal.",
      `TSP018 5:16 ${head}`,
      "TSP001 6:1 This '}' closes nothing",
    ],
    // One on the next line is not behind the head.
    [
      "function f\n}}\nsay 1\n}",
      "TSP018 2:1 Expected '{' to start the block.",
      "TSP001 4:1 This '}' closes nothing",
    ],
    // Of the '{' behind it, only a second one is a double.
    [inVideo("finish } { say 2 }"), `TSP018 3:7 ${head}`],
    ['speaker bo }\n{\n  name: "Bo"\n}', `TSP018 1:11 ${head}`],
    [inVideo("finish } {{ say 2 }"), `TSP018 3:7 ${head}`, `TSP001 3:11 ${doubled}`],
    [
      'repeat 3 {{\n  say 1\n}\nspeaker bo }\n{\n  name: "Bo"\n}',
      `TSP001 1:11 ${doubled}`,
      `TSP018 4:11 ${head}`,
    ],
    // The one is typed for the '{', the other ends an empty block.
    [inVideo("at 5 s }\nsay 2\n}\nfinish }"), `TSP018 3:7 ${head}`, `TSP018 6:7 ${head}`],
    // Among cues `at (5 s)` is no command either.
    [
      'repeat 3\nsay 1\n}\nplayVideo "a.mp4" {\nat 1 s { say 1 }\nat (5 s) }',
      `TSP018 1:9 ${lost}`,
      `TSP018 6:10 ${head}`,
    ],
  ] as const) {
    const said = errors(`${source}\nexit\n`).map(
      ([place, message]) => `${place} ${message.split(/\. (?:A|If) | \(|, as in '/u)[0]}`,
    );
    assert.deepEqual(said, told, source);
  }
  // Behind a command that is named as a cue the '}' is right.
  const command = 'function at(t) { say "a" }\nplayAudio "a.mp3" { at (1 s) }\nexit\n';
  assert.deepEqual(errors(command), []);
  // Below another command such a word lacks its parentheses, and starts no cue either.
  for (const call of ["finish }", "at 1 s }"])
    assert.deepEqual(places(`playAudio "a.mp3" {\n  say "b"\n  ${call}\nexit\n`), ["TSP001 3:3"]);
});

test("reading a '{' on a line of its own as a block's takes no error of a mistake away", () => {
  for (const [source, ...kept] of [
    // A '{' that is one too many, and an object that is no statement.
    [
      'if true\n{\n{\n  if true\n  {\n    { score: 0 }\n  }\n  if (askBoolean "Next?", yes: "Go")\n  {\n    say "again"\n  }\n}',
      "TSP001 3:1",
      "TSP016 6:5",
    ],
    // A closer that is missing, and not at the '}' below it, which is right.
    [
      'if (askBoolean "Practise?")\n{\n  repeat 2\n    say "Go"\n    say (2 + 3\n  }\n}\nelse\n{\n  say "Skip"\n}',
      "TSP017 5:15",
    ],
    // One that is one too many, which could stand for the one that is missing above it.
    ["if (true\n{\n  let prize = [abs(1, 2]\n]\n}", "TSP001 4:1"],
    [
      'if (askBoolean "Try?")\n{\n  let score = { points: max(1, 2, cost: 0 }\n}\n}\nelse\n{\n  say "No"\n}',
      "TSP001 5:1",
    ],
  ] as const) {
    const told = places(`${source}\nexit\n`);
    for (const place of kept) assert.ok(told.includes(place), `${place} in ${source}`);
  }
  // Nor what it says to write.
  const [first, comma, ...more] = errors(
    'if (askBoolean "See prices?"\n{\n  say "Hello"\n  let prices = [3 2]\n}\nexit\n',
  );
  assert.equal(first?.[0], "TSP017 1:29");
  assert.equal(comma?.[0], "TSP017 4:19");
  assert.match(comma[1], /^A ',' is missing here\./u);
  assert.deepEqual(more, []);
  // For each of several, below a block that lacks its closer in the head.
  const commas = errors(
    'if true\n{\nif (true\n{\nlet p = [3 2]\nlet d = dict{ "a": 1 "b": 2 }\n}\n}\n}\nexit\n',
  ).filter(([, message]) => message.startsWith("A ',' is missing here."));
  assert.deepEqual(
    commas.map(([place]) => place),
    ["TSP017 5:12", "TSP017 6:22"],
  );
  // Nor does the '{' of an empty block above it.
  const [, below] = errors("if true {\n  if true }\n  let x = max(1 2)\n}\nexit\n");
  assert.equal(below?.[0], "TSP017 3:17");
  assert.match(below[1], /^A ',' is missing here\./u);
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

test("a word right behind a number's dot may lack a comma or a closer, so the error has an example of each", () => {
  const units = "let units = 3\n";
  for (const [source, place, comma, property] of [
    ["let r = [1.units]", "2:12", "[3., 4]", "[3].length"],
    ["let r = set[1.units]", "2:15", "set[3., 4]", "set[3].length"],
    ["let r = { a: 1.units", "2:16", "{ size: 3., weight: 4 }", "{ size: 3 }.size"],
    [
      'let r = dict{ "a": 1.units }',
      "2:22",
      'dict{ "tea": 3., "cake": 4 }',
      'dict{ "tea": 3 }.length',
    ],
    ["let r = max(1.units)", "2:15", "max(3., 4)", "toString(3).length"],
    [
      "playAudio(volume: 1.units)",
      "2:21",
      'playAudio(file: "clip.mp3", volume: 1., async: true)',
      'playAudio(file: "clip.mp3", async: true).volume',
    ],
  ] as const) {
    const [[at, message] = ["", ""], ...rest] = errors(`${units}${source}\nexit\n`);
    assert.deepEqual([at, rest], [`TSP017 ${place}`, []], source);
    assert.ok(message.startsWith("The dot in '1.units' ends the number '1.'."), message);
    const examples = [...message.matchAll(/, as in '(.*?)'\./gu)].map(([, example]) => example);
    assert.deepEqual(examples, [comma, property], source);
    for (const example of examples) assert.deepEqual(errors(`let r = ${example}\nexit\n`), []);
  }
  // A line that is sure of its own ',' is not shown either: the script does not compile with it alone.
  const both = errors(`${units}let a = [1 2]\nlet r = [1.units]\nexit\n`);
  assert.deepEqual(
    both.map(([place]) => place),
    ["TSP017 2:12", "TSP017 3:12"],
  );
  assert.ok(both.every(([, message]) => !message.includes(" Write '")));
  // The dot is the number's alone where no word touches it, and a name with its own ':' is the next part.
  for (const [source, line] of [
    ["let r = [1. units]", "let r = [1., units]"],
    ["let r = { a: 1.b: 2 }", "let r = { a: 1.,b: 2 }"],
  ] as const)
    assert.deepEqual(
      errors(`${units}${source}\nexit\n`).map(([, message]) => message),
      [`A ',' is missing here. Write '${line}'.`],
    );
  // An index has no second part.
  assert.deepEqual(errors("let r = [[1]][0.length]\nexit\n"), [
    ["TSP017 1:17", "Expected ']' after the index expression."],
  ]);
  // Nor has a text in parentheses, which was first read as a call.
  assert.deepEqual(errors("say skippable (2.length\nexit\n"), [
    ["TSP017 1:18", "Expected ')' after the expression."],
  ]);
  assert.deepEqual(errors('say skippable ("Wait", 2.delay\nexit\n'), [
    ["TSP017 1:26", "Expected ')' after the text and pacing of 'say'."],
  ]);
  // The object around the list is open too, and says so in its own words.
  const [list, object] = errors("let r = { a: [1, 2.length, b: 3\nexit\n");
  assert.ok(list![1].includes("items of a list"));
  assert.deepEqual(object, ["TSP017 1:20", "Expected '}' after the object literal."]);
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
    // Nor does a closer of another kind close it.
    ["let box = { size = 1,\nscore = 2\n]\nexit\n", "score = 2"],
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

test("a mistake in brackets gives one error, and a second one only where their closer is missing", () => {
  for (const [source, ...expected] of [
    // An option that the command does not have, on a line of its own, and before a closer that stands below.
    ['let r = (askBoolean "Ready?",\n  yes: 1)', "TSP032 2:3"],
    ["playVideo(file: x, repet: 2 times)", "TSP035 1:20"],
    // A value forgotten in the head of a block, and one that is `true` or `false`.
    ['if ({ size: 1 +, weight: 2 }\n) {\n  say "In"\n}', "TSP012 1:16"],
    ["playAudio(file: x, async: , volume: 1)", "TSP012 1:27"],
    // Two mistakes, of which none is the name.
    ["playAudio(file: , async: 1)", "TSP012 1:17", "TSP017 1:17"],
    // The closer that is missing is told on its own line.
    [
      'if (askBoolean "Ready?", yes: { word: "Sure" }.word {\n  say "In"\n}',
      "TSP032 1:26",
      "TSP017 1:53",
    ],
    ["let r = [1][0", "TSP017 1:14"],
    // The name that the list has reported is no statement either.
    ['let r = [askBoolean "Ready?",\n  yes:\nsay("Go").text', "TSP032 2:3", "TSP017 1:30"],
    // Nor is the '{' of a block on a line of its own, in the head of which the mistake stands, or above an 'else'.
    ['if (askBoolean "Start?", yes: "Yes")\n{\n  say "Ready"\n}', "TSP032 1:26"],
    ['if true {\n  let v = {\n    a: 1\n    b: 2\n  }\n} else\n{\n  say "b"\n}', "TSP017 3:9"],
    ['max(1\nif (max(1 2) > 0)\n{\n  say "In"\n}', "TSP017 1:6", "TSP017 2:11"],
    [
      'if (true]\n{\n  say "a"\n}\nelse if false\n{\n  say "b"\n}\nelse\n{\n  say "c"\n}',
      "TSP017 1:9",
    ],
  ] as const)
    assert.deepEqual(places(`${source}\nsay "a"\nexit\n`), expected, source);
  // Nor above a word right behind a number's dot, which has a reading of its own (#9047).
  const beside = places('if (true]\n{\n  say "In"\n}\nlet v = max([1, 2.length, 1)\nexit\n');
  assert.deepEqual(
    beside.filter((place) => / [2-4]:/u.test(place)),
    [],
  );
});

test("a bracket without its closer, or with another one, gives one error that names the bracket", () => {
  for (const [source, place, words] of [
    // Before the comma of the next part, on the line itself, and before the block of a head.
    ["let v = [{ a: 1, { a: 2 }]", "TSP017 1:16", "The '{' on line 1 has no '}'."],
    ["let v = { a: { b: 1, c: 2 }\nlet w = 1", "TSP017 1:28", "Expected '}' after the object"],
    ['if (1 > 2 {\n  say "a"\n}', "TSP017 1:11", "Expected ')' after the expression."],
    [
      'if true {\n  let v = {\n    a: 1\n} else {\n  say "a"\n}',
      "TSP017 3:9",
      "The '{' on line 2 has no '}'.",
    ],
    // Of another kind, also on a line below.
    ["let v = max(1, 2]", "TSP017 1:17", "Expected ')' after the function arguments."],
    ["let v = [random(], 3]", "TSP017 1:17", "The '(' on line 1 ends with ')', not with ']'."],
    ["let v = [1, 2\n)", "TSP017 2:1", "The '[' on line 1 ends with ']', not with ')'."],
    // A '}' in the place of a closer, and one that closes the block behind a closer that is missing.
    ["if true {\n  let v = [1, 2}\n}", "TSP017 2:16", ""],
    ["if true {\n  let v = [1, 2\n}", "TSP017 2:16", "Expected ']' after the list literal."],
    // Or one that may do either.
    [
      "let v = {\n  a: (1\n  }\n}",
      "TSP017 3:3",
      "The '(' on line 2 ends with ')', not with '}'. If this '}' ends a block or an object, the ')' is missing before it.",
    ],
    // Before the index or behind it, so the words name no place.
    [
      "let v = { a: [1, 2[0], b: 3 }",
      "TSP017 1:22",
      "The '[' on line 1 has no ']'. Every '[' needs its own ']', as in '[1, 2]'.",
    ],
  ] as const) {
    const [[at, message] = ["", ""], ...rest] = errors(`${source}\nexit\n`);
    assert.deepEqual([at, rest], [place, []], source);
    assert.ok(message.startsWith(words), `${source}: ${message}`);
    assert.equal(message.includes("If this"), words.includes("If this"), source);
  }
});

test("what is missing at the end of a line is told behind the line's last token, before a comment", () => {
  for (const [source, ...expected] of [
    ["say (3 + 4 // total\nexit\n", "TSP017 1:11"],
    ["say (3 + 4 // total", "TSP017 1:11"],
    ["wait // for the bell\n", "TSP012 1:5"],
    // A comment over two lines holds their line break.
    ["if true {\n  exit\n/* the\n  end */", "TSP007 2:7"],
    // The errors move once the slips are found: a reading is judged by where its errors stand.
    ["if true {\nlet v = [[1, 2\n)\n// last", "TSP017 3:1", "TSP017 3:2", "TSP007 3:2"],
  ] as const)
    assert.deepEqual(places(source), expected, source);
});

test("a mistake beside one in brackets keeps its error", () => {
  for (const [source, ...expected] of [
    // A bracket hears of its closer once.
    [
      "if true {\n  let r = ({ a: 1 5,\n  b: })\n}",
      "TSP017 2:19",
      "TSP017 2:19",
      "TSP001 3:3",
      "TSP002 3:7",
      "TSP001 4:1",
    ],
    // An error does not move to where nothing is missing.
    ["let r = [1][playAudio async ,\n  volume: 1\n]", "TSP012 1:29", "TSP002 2:3", "TSP001 3:1"],
    // Of two readings that save as many errors, the first stands where no '{' of a block is repaired.
    ["f({ a: 1, (1, [2 3))", "TSP017 1:9", "TSP017 1:13", "TSP017 1:18", "TSP017 1:18"],
    // A closer too many does not take the place of one that is right.
    ["let r = max(s[0\n)], 2)", "TSP017 2:1", "TSP002 2:2"],
    ["if true {\n  let r = { a: 1\n]}\n}", "TSP017 2:17", "TSP001 3:1", "TSP001 4:1"],
    // A word right behind a number's dot, and the '[' without its ']', where the '}' is there.
    ["let r = { a: [1, 2.length, b: 3 }", "TSP017 1:20", "TSP017 1:26"],
    ["if true {\n  let r = { a: , b: [1, 2.length] }\n}", "TSP012 2:16", "TSP001 3:1"],
    [
      "let r = [\n { a: [1, , 2.length], b: 0 },\n { a: [1, , 2.length], b: 0 }]",
      "TSP012 2:11",
      "TSP017 2:15",
      "TSP012 3:11",
      "TSP017 3:15",
    ],
    // The ',' tried there stands only where no report outside its statement goes or comes, and where it brings none more.
    [
      "let stages = { points: toString(2.length, cost: 0 }\n}",
      "TSP017 1:35",
      "TSP017 1:35",
      "TSP001 2:1",
    ],
    [
      "if true {\nlet r = { points: toString(2.length, cost: 0 }\nlet room = [1, 2)}",
      "TSP017 2:30",
      "TSP017 2:30",
      "TSP017 3:17",
    ],
    [
      'let stages = { name: , levels: [1, 2.length] }\nif true\n  say "a"\n}',
      "TSP012 1:22",
      "TSP018 2:8",
    ],
    // With a space behind it, the '.' is the number's.
    ["if true {\n  let r = { a: , b: [1. x] }\n}", "TSP012 2:16", "TSP017 2:25"],
  ] as const)
    assert.deepEqual(places(`${source}\nexit\n`), expected, source);
  // A reading with a closer, which the work that is left cuts short, never takes the place of separators that are lost.
  const one = 'if true {\n  let a = askDate "Day?", prefill = 1\n} else ';
  const three = 'if true {\n  let b = askForm("A", fields = { c = 1 }, submit = "Go")\n} else ';
  assert.equal(places(`${(one + three).repeat(3)}${one.slice(0, -6)}\nexit\n`).length, 13);
  // A word behind a number's dot in a long statement has work of its own, and takes none from the statement below it.
  const stages = '{ name: "Stage", levels: [1, 2, 3].length, cost: 1 },\n'.repeat(25);
  const last = '{ name: "Start", levels: [1, 2.length, cost: 0 }]';
  const room = "let room = { points: [1, 2, fee: 5 }";
  const long = `if true\n  say "a"\n}\nlet stages = [${stages}${last}\n${room}\nexit\n`;
  assert.deepEqual(places(long), ["TSP018 1:8", "TSP017 29:32", "TSP017 29:38", "TSP017 30:27"]);
  assert.deepEqual(places(": 1\nexit\n"), ["TSP001 1:1"]);
  // No value is missing between two '{'.
  assert.deepEqual(places("let v = {{ a: 1 }\nexit\n"), ["TSP004 1:10"]);
  assert.deepEqual(places("playAudio(file: 1 +, async: true)\nexit\n"), ["TSP012 1:20"]);
});

test("a line below a mistake keeps the error of its own, unless the bracket around it is closed", () => {
  for (const [source, ...expected] of [
    // A statement that did not parse, whatever it starts with.
    ["let r = [[1 2]\nwait", "TSP017 1:13", "TSP017 1:13", "TSP012 2:5"],
    ["let r = [1\nscore + 1", "TSP017 1:11", "TSP016 2:1"],
    ['let r = [1][askText "A", hint:\nlet = 5', "TSP028 2:1", "TSP017 2:1", "TSP013 2:5"],
    // One that did, whose own ')' would close the call above it.
    ["let r = f(1 2,\nf(,2)", "TSP017 1:13", "TSP012 2:3"],
    ["let r = [1,)\ngoto", "TSP012 1:12", "TSP017 1:13", "TSP039 2:5"],
    // Without a bracket, as the value of an option.
    ['let r = askText "A", hint =\nwait', "TSP002 1:20", "TSP012 2:5"],
    // In a block, also below an option that would be left out with it.
    [
      'if true {\n  let r = xs[(askChoice "A", other:\n  let = 42\n}',
      "TSP030 3:3",
      "TSP017 2:36",
      "TSP013 3:7",
    ],
    ["if true {\n  let r = xs[1,\n    a:\n  wait\n}", "TSP017 2:15", "TSP001 3:5", "TSP012 4:7"],
    // Closed below it, the line is a part of the call, and what stands behind the call is not.
    ["let r = f(1 2,\n  f(,2)\n)\nscore + 1", "TSP017 1:13", "TSP012 2:5", "TSP016 4:1"],
    ['let s = askForm "A" hint: "B", fields = {\n  a: 1\n}', "TSP017 1:21", "TSP005 1:39"],
    ['let s = askText "A" hint: "B", prefill: f(1 2,\n  3\n)', "TSP017 1:21", "TSP017 1:45"],
    // But not behind an error in that bracket, where the reading may have skipped it.
    [
      "let r = f(xs[1, : 2\n  7\n])",
      "TSP017 1:15",
      "TSP012 1:17",
      "TSP017 1:17",
      "TSP016 2:3",
      "TSP001 3:1",
    ],
    // So is a line of the value of an option that is left out, and an error on it.
    ['let r = (askBoolean "Q", yep:\n  wait)', "TSP032 1:26"],
    ["if true {\nlet r = { 1,\nb: 2)\n}\n}", "TSP004 2:11", "TSP001 3:1"],
    // An error that stands where the next line starts may be of the line above.
    ["let r = f(\n* 2)", "TSP012 2:1"],
    ['let r = f(xs[askBoolean "Q", yep: true])\nx =', "TSP032 1:30", "TSP012 3:1"],
    // A 'case' and a '}' that recovery took for statements were none.
    ['switch (askChoice "A" 5, other: "O") {\n  case 1 { let v = 4 }\n}', "TSP017 1:23"],
    // Nor were an 'else' and a 'default' on a line of their own, and what stands in the branch keeps its error.
    [
      'if (askBoolean "Q", yes: "Y") {\n  say "a"\n}\nelse if b { exit }\nelse { exit }',
      "TSP032 1:21",
    ],
    ["if (true] {\n  wait\n}\n\nelse { exit }", "TSP017 1:9", "TSP012 2:7"],
    // The '{' of a block on a line of its own starts none either, and what stands in the block does.
    ['if (true]\n{\n  say "a"\n  wait\n}', "TSP017 1:9", "TSP012 4:7"],
    // That of an object which is no block does.
    ["if (1 > 2\n{\n}\nf(1 2,\n{ wait }", "TSP017 1:10", "TSP017 4:5", "TSP016 5:1", "TSP005 5:8"],
    [
      'switch 2 {\n  case 2 {\n    let v = { a: , b: 6 }\n    say "a"\n  }\n  default { exit }\n}',
      "TSP012 3:18",
    ],
    ["if true {\n  let r = [)\n}\nlet v = 1", "TSP017 2:12"],
    ["for key item in d { x = item\n  y = 2 }", "TSP017 1:9"],
    [
      'if a {\n  let p = askForm "P", fields: { x: true y: 2 }, submit: "C"\n else if b {\n  say "b"\n}',
      "TSP017 2:42",
      "TSP001 3:2",
    ],
  ] as const)
    assert.deepEqual(places(`${source}\nexit\n`), expected, source);
  // The '}' that a block lacks is told where the file ends, behind another error, and no slip accounts for it there.
  const open = "if true {\nlet box = { size = 1\nlog = 2\n}\nlet last = 3\nlet = 5";
  assert.deepEqual(places(open), ["TSP005 2:18", "TSP013 6:5", "TSP007 6:8"]);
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
