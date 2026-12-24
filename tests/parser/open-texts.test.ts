import assert from "node:assert/strict";
import test from "node:test";

import { compileSource } from "../../src/compiler.js";
import { classifyTokens } from "../../src/language-tooling/token-classification.js";

/** The errors of `source` in source order, each as `CODE line:column`, and their sentences. */
function errorsOf(source: string): { readonly places: readonly string[]; readonly said: string } {
  const errors = compileSource(source)
    .diagnostics.filter(({ severity }) => severity === "error")
    .sort((left, right) => left.span.start.offset - right.span.start.offset);
  return {
    places: errors.map(
      ({ code, span }) => `${code} ${span.start.line + 1}:${span.start.column + 1}`,
    ),
    said: errors.map(({ message }) => message).join("\n"),
  };
}

function check(cases: readonly (readonly [source: string, places: readonly string[]])[]): void {
  for (const [source, places] of cases) assert.deepEqual(errorsOf(source).places, places, source);
}

test("a script that is right keeps its reading, whatever quotes stand in its texts, regexes and comments", () => {
  check([
    ['let prose = 6\nsay "${prose / 2}" // half the score\nexit', []],
    ['let bubble = 6\nsay """${bubble / 2}""" /* units */\nexit', []],
    ['let unskippable = 6\nsay "${unskippable / 2}" + "/7"\nexit', []],
    ['let prose = 6\nsay prose / "a".replace(/"/, "").length\nexit', []],
    ['say prose /"abc/ // matches "abc\nexit', []],
    ['save ""as "label" // 5"\nexit', []],
    ['say ""=="" // 5"\nexit', []],
    ['say "Hello” // 5"\nsay "Next"\nexit', []],
  ]);
  // And beside a mistake the right lines have none.
  check([
    [
      'say "Wait\nlet prose = 6\nsay "${prose / 2}" // half\nlet = 5\nexit',
      ["TSL003 1:5", "TSP013 4:5"],
    ],
    ['say "Wait\nsave ""as "label" // 5"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['say "Wait\nsave ""as"label" // 5"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['say "Wait\nlet x = askText prose /"abc/\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['say "Wait\nsay "${[say"🏆"].length}"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['say "Wait\nsay prose /"abc/\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    // The first reading takes these `/` for divisions, in a text from the line above and behind the end of one.
    ['say "Hi ${1\nsay prose /"abc/\nlet = 5\nexit', ["TSL005 1:9", "TSP013 3:5"]],
    ['say "Hi\nsay "${(say prose() /g ,h/).text}"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['let x = askText prose /"abc/\nsay "Wait\nlet = 5\nexit', ["TSL003 2:5", "TSP013 3:5"]],
    [
      'say "Wait\nsay "${[timer async 5 s "/" { say "-" }].length}"\nlet = 5\nexit',
      ["TSL003 1:5", "TSP013 3:5"],
    ],
    // A text right behind its command begins there, on the lines above and below.
    [
      'say "${[say "A", say"-"].length}"\nsay "Wait\nsay "${[say prose skippable"-"].length}"\nlet = 5\nexit',
      ["TSL003 2:5", "TSP013 4:5"],
    ],
    ['say "Wait\nsay"Go"\nsay "// heading"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 4:5"]],
  ]);
});

test("a text between the quotes of another program is read as a text, with one error at its first quote", () => {
  const cases = [
    ["say'Kneel'\nlet = 5\nexit", ["TSL001 1:4", "TSP013 2:5"]],
    ["say 'She said \"kneel\" to you'\nexit", ["TSL001 1:5"]],
    ["let name = \"Bo\"\nsay 'Don't stop ${name}'s dog'\nexit", ["TSL001 2:5"]],
    ["say 'It’s 𝒳's turn'\nexit", ["TSL001 1:5"]],
    ['say “She said "now" to you”\nexit', ["TSL001 1:5"]],
    [
      "let xs = [“Hi”, „Hello”, ‘Hello’, “a\", 'b']\nsay xs.length\nexit",
      ["TSL001 1:11", "TSL001 1:17", "TSL001 1:26", "TSL001 1:35", "TSL001 1:40"],
    ],
    ["let name: string? = null\nsay \"Hi ${name otherwise 'pet'}\"\nexit", ["TSL001 2:26"]],
    // Without its closing quote it ends at its line too.
    ["say 'Kneel\nlet = 5\nexit", ["TSL001 1:5", "TSP013 2:5"]],
    ['say (\'Kneel)\nsay "b"\nexit', ["TSL001 1:6"]],
  ] as const;
  for (const [source, places] of cases) {
    const heard = errorsOf(source);
    assert.deepEqual(heard.places, places, source);
    assert.match(heard.said, /^A text begins and ends with a straight double quote\./u, source);
  }
  // An apostrophe in a word begins no text.
  assert.deepEqual(errorsOf("say Don't stop\nlet = 5\nexit").places.at(-1), "TSP013 2:5");
});

test("a text without its closing quote ends at its line, and the lines below are read as written", () => {
  check([
    ['say "Stand up\r\nsay "Sit down"\r\nexit', ["TSL003 1:5"]],
    // The next mistake is still reported, another lost quote too.
    ['say "Stand up\nsay "Sit down"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    ['say "a\nsay "b\nsay "c"\nexit', ["TSL003 1:5", "TSL003 2:5"]],
    ['say "Stand up\n// about 5"\nlet = 5\nexit', ["TSL003 1:5", "TSP013 3:5"]],
    // What the next text begins with is not taken for what stands behind a text.
    ['let x = "a\nlet y = ""\nsay y\nexit', ["TSL003 1:9"]],
    ['say "a\nsay ", and then"\nexit', ["TSL003 1:5"]],
    ['say "a\nsay """\n  Hello\n"""\nexit', ["TSL003 1:5"]],
    ['let name = "Bo"\nsay "Hi ${name\nsay "c"\nexit', ["TSL005 2:9"]],
    ['let name = "Bo"\nsay "Hi ${name}\nsay "c"\nexit', ["TSL003 2:5"]],
    ['say "a ${"b\nsay "c"\nexit', ["TSL003 1:10"]],
    ['save ""as"label\nsay "c"\nexit', ["TSL003 1:10"]],
    // The next quote ends no text over several lines: one can begin there, or a line between assigns.
    ['let a = askChoice "Yes,\n  no:"No"\nsay a\nexit', ["TSL003 1:19"]],
    [
      'let x = ["a"]\nsay "Wait\nx = [\n  one",\n  "two"\n]\nsay x.length\nexit',
      ["TSL003 2:5", "TSL003 4:6"],
    ],
  ]);
});

test("a text without its closing quote gives back the signs around it that it swallowed", () => {
  check([
    ['let xs = [\n  "one,\n  "two"\n]\nsay xs.length\nexit', ["TSL003 2:3"]],
    ['let a = askText("Name?)\nsay "b"\nexit', ["TSL003 1:17"]],
    ['let x = 4\nif x > 3 { say "hi }\nsay "b"\nexit', ["TSL003 2:16"]],
    ['showPermanentButton "Tick {\n  say "b"\n}\nexit', ["TSL003 1:21"]],
    ['let a = "x"\nif a == "x { // first\n  say "b"\n}\nexit', ["TSL003 2:9"]],
    ['let a = askChoice "Yes,\n  "No"\nsay a\nexit', ["TSL003 1:19"]],
    ['let o = {\n  name: "Bo,\n  // how old\n  age: 5\n}\nsay "${o.age}"\nexit', ["TSL003 2:9"]],
    // In a block text the prose behind the `}` of a value goes on.
    [
      'let n: string? = null\nsay """\n  Hi ${n otherwise "you}, sit.\n  Don\'t move.\n"""\nexit',
      ["TSL003 3:20"],
    ],
    // Signs of the text itself stay in it.
    ['let a = askText("Name (or nick)\n)\nsay "b"\nexit', ["TSL003 1:17"]],
    ['let x = 4\nif x > 3 {\n  say "Good :}\n}\nexit', ["TSL003 3:7"]],
    ['let x = 4\nif x > 3 {\n  say "Stand up,\n  say "b"\n}\nexit', ["TSL003 3:7"]],
    ['let a = askText("See https://a.example?)\nsay a\nexit', ["TSL003 1:17"]],
    // A comment that ends on the line stands behind the text; a file pattern with no later `*/` on it stays in the text.
    ['say ("Wait) /* 1 */\nlet = 1\nexit', ["TSL003 1:6", "TSP013 2:5"]],
    ['say "Choose images/*.jpg\nlet = 1\nsay 2*/*c*/3\nexit', ["TSL003 1:5", "TSP013 2:5"]],
  ]);
});

test("a text over several lines has one error, which names the block form", () => {
  const cases = [
    ['say "Stand up\nand sit down"\nsay "b"\nexit', "TSL008 1:14"],
    ['say "Stand up,\nturn around\nand sit down."\nsay "b"\nexit', "TSL008 1:15"],
    ['say "\n  Stand up\n"\nsay "b"\nexit', "TSL008 1:6"],
    ['let a = askText("What is\nyour name?", prefill: "Bo")\nsay "b"\nexit', "TSL008 1:25"],
    ['say "Kneel\nand say \\"yes\\""\nsay "b"\nexit', "TSL008 1:11"],
    ['save "Stand\nup" as "k"\nexit', "TSL008 1:12"],
    ['let a = "x"\nsay "Kneel\n${a.replace("x", "y")} now" // 5" long\nexit', "TSL008 2:11"],
    ['say "a ${"""\n  b\n"""} c"\nsay "d"\nexit', "TSL008 1:13"],
  ] as const;
  for (const [source, place] of cases) {
    const { places, said } = errorsOf(source);
    assert.deepEqual(places, [place], source);
    assert.match(said, /between '"""' and '"""'/u, source);
  }
  // A pasted `\"` ends no text, so the lines of such a paste are not one text.
  const pasted = errorsOf('say \\"Hello\\"\nsay \\"b\\"\nexit').places;
  assert.ok(!pasted.some((place) => place.startsWith("TSL008")), pasted.join());
});

test("a quote that no text begins with is reported, and the lines below it stay readable", () => {
  const unclear = /^Unterminated string literal\.$/mu;
  const noPartner = /no partner/u;
  const cases = [
    ['say "Hello""\nsay "b"\nexit', ["TSL003 1:12"], unclear],
    ['say "Hello" "\nsay "b"\nexit', ["TSL003 1:13"], unclear],
    ['let xs = ["a"", "b"]\nsay xs.length\nexit', ["TSL003 1:14"], unclear],
    // The quote in the comment makes their number even.
    ['let xs = ["a"", "b!"] // 5"\nsay xs.length\nexit', ["TSL003 1:14"], unclear],
    ['let x = 4\nif x > 3 { say "hi"" }\nsay "b"\nexit', ["TSL003 2:20"], unclear],
    [
      'say Stand up"\nsay Sit down"\nexit',
      ["TSP002 1:11", "TSL003 1:13", "TSP002 2:9", "TSL003 2:13"],
      noPartner,
    ],
    ['let xs = [\n  one",\n  "two"\n]\nsay xs.length\nexit', ["TSL003 2:6"], noPartner],
    ['say ""Hello"\nsay "b"\nexit', ["TSL003 1:5"], unclear],
    ['let n = 1\nsay ""${n} left"\nsay "b"\nexit', ["TSL003 2:5"], unclear],
    ['say """She said "hi""""\nsay "b"\nexit', ["TSL003 1:23"], /closes the text/u],
    // A word of the text is no command, but behind a command a text begins.
    ['say The end"\nsay "b"\nexit', ["TSP002 1:9", "TSL003 1:12"], noPartner],
    ['say Kneel and"\nsay "b"\nexit', ["TSL003 1:14", "TSP012 2:1"], noPartner],
    // The quote of a text that is just being typed is one that begins a text.
    ['say"\nsay "b"\nexit', ["TSL003 1:4"], /stands on one line/u],
    // Another sign at the end of the line stands for the closing quote.
    ['say "Hello”\r\nsay "b"\nexit', ["TSL003 1:5"], /^A '”' does not close a text/u],
    ['showImage "images\\"\nsay "b"\nexit', ["TSL003 1:11"], /'\\\\' for a backslash/u],
  ] as const;
  for (const [source, places, sentence] of cases) {
    const heard = errorsOf(source);
    assert.deepEqual(heard.places, places, source);
    assert.match(heard.said, sentence, source);
  }
  // Nor does any of these say which quote of the line is wrong.
  for (const list of [
    '[Hello", ""]',
    '["a""b", "c]',
    '["a""b]',
    '["a""b""d", "c]',
    '["a""b"[0], "c]',
    '["a"", ""b", "c]',
    '["a"", " + b, "c]',
    '[""b, "c]',
    '["a"", please]',
    '["a""//hello]',
    '[""b, ", please]',
    '["" "b", "c]',
  ])
    assert.match(errorsOf(`let xs = ${list}\nsay "b"\nexit`).said, unclear, list);
});

test("a mistake inside an interpolation is not taken for its missing brace", () => {
  const closed = (source: string) => {
    const { places } = errorsOf(source);
    assert.ok(places.length > 0 && !places.some((place) => place.startsWith("TSL")), source);
  };
  closed('let won = true\nsay "You ${if won then "win" else "lose"}"\nexit');
  closed('let won = true\nsay "You ${if won then "🏆" else " or not"}"\nexit');
  check([['let name = "Bo"\nsay "Hi ${name "x"} there"\nexit', ["TSP009 2:16"]]]);
  // The value lacks a quote, and its brace is there.
  for (const value of ['n.replace("a, "b")', 'n.replace("a, "🏆")', 'n.replace("a, "")'])
    assert.match(
      errorsOf(`let n = "Bo"\nsay "It is ${"${"}${value}}!"\nexit`).said,
      /^A text in this/u,
    );
  // Where the line has a brace that something in the value took, which of the two is wrong stays open.
  for (const rest of [
    '"you}"',
    '"a".contains("b)}"',
    '"Hello ${1}"',
    '"a}b"',
    "1 /* } */",
    '1 // }"',
  ])
    for (const end of ["", "\nexit"])
      assert.match(errorsOf(`say "${"${"}${rest}${end}`).said, /^Unterminated string/mu, rest);
  // In a block text the brace may be taken on a line below.
  assert.match(errorsOf('say """${\n1 /* note}"""\nexit').said, /^Unterminated string interp/mu);
  const unclosed = errorsOf('let n = "Bo"\nsay "Hi ${n "x"} there\nsay "c"\nexit').places;
  assert.deepEqual(
    unclosed.filter((place) => place.startsWith("TSL")),
    ["TSL003 2:5"],
  );
  // An unclosed regex in the value takes the quotes behind it, which are not missing then.
  const regex = errorsOf('say "${"a".contains(/a)}"\nexit').places;
  assert.deepEqual(
    regex.filter((place) => place.startsWith("TSL")),
    ["TSL009 1:21"],
  );
  // Here the brace is missing, whatever a text further on the line holds.
  const open = 'let n = "Bo"\nlet a = askChoice yes: "A ${n", no: "B ${n}"\nsay a\nexit';
  assert.deepEqual(errorsOf(open).places, ["TSL005 2:27"]);
  // Which quote is wrong stays open where a list in the value is open too; the next text's brace closes nothing here.
  const list = errorsOf('let n = 1\nsay "${[n" + (1 + ) + "}"\nexit');
  assert.deepEqual(list.places, ["TSL005 2:6", "TSP017 2:10", "TSP012 2:19"]);
  assert.match(list.said, /^Check the quotes/u);
});

test("while a text is being typed, the lines below keep their colours", () => {
  const below = 'let name = "Bo"\nshowButton "Go ${name}"\nsay "Hi", instant\nexit';
  const colours = (source: string) =>
    classifyTokens(source).map(({ kind, span }) => [kind, span.start.offset - source.length]);
  const expected = colours(below);
  for (const typed of ['say "', 'say "Sta', 'let a = askText("Na', 'say "Hi ${na']) {
    assert.deepEqual(colours(`${typed}\n${below}`).slice(-expected.length), expected, typed);
  }
});
