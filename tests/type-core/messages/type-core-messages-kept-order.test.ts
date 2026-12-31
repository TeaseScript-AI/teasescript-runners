// Advice that keeps a value in a new variable stands as it is only where the line before the statement gives the script
// the same values, and a list's 'add' only in the place of a '+=' of a value that changes nothing. A warning names a
// call once, without a cause of a place that changes, and a 'for' loop's gives its way out only where the value's types
// are all known (#8079).

import assert from "node:assert/strict";
import test from "node:test";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { main, reported } from "../../helpers/type-core/type-core-messages-setup.js";

/** The one message of a script whose text holds `part`. */
function messageWith(source: string, part: string): string {
  const messages = reported(main(`${source}\nexit`)).map(({ message }) => message);
  const found = messages.filter((message) => message.includes(part));
  assert.equal(found.length, 1, `${source}\n${messages.join("\n") || "no diagnostic"}`);
  return found[0]!;
}

const BOXES = "let boxes = [4, 7, null]\nlet at = 0\n";
const NEXT = "function next {\nat = at + 1\nreturn at\n}\n";
const DRAWN = "let at = 0\nfunction draw {\nat = at + 1\nreturn [4, null].first\n}\n";

test("a value kept in a new variable is read where the script reads it now (#8079)", () => {
  for (const [name, source, inOrder] of [
    // (followed before the line, it says "1 5" where the script means "1 8")
    ["after a call", `${BOXES}${NEXT}say "\${next()} \${boxes[at] + 1}"`, true],
    ["after a condition", `${BOXES}if at < boxes.length and boxes[at] + 1 > 3 { say "x" }`, true],
    [
      "in a comment's line",
      `${BOXES}${NEXT}say "\${next()} \${boxes[at /* the box */] + 1}"`,
      true,
    ],
    ["in a loop's test", `${BOXES}while boxes[at] + 1 < 6 { at = at + 1 }`, true],
    [
      "in an else if",
      `${BOXES}if at > 3 {\nsay "x"\n} else if boxes[at] + 1 < 6 {\nsay "y"\n}`,
      true,
    ],
    ["its own call, after a read", `${DRAWN}say "\${at} \${draw() + 1}"`, true],
    ["its own call, after the target of '+='", `${DRAWN}at += draw()`, true],
    [
      "its own call, after a selected place",
      `${DRAWN}let guests = [{points: 1}]\nguests.last.points = draw() + 1`,
      true,
    ],
    // (the property is read after the argument, whose call changes it)
    [
      "before its method's argument",
      'let me = {tag: ["abc", null].first}\nfunction next {\nme.tag = "xyz"\nreturn "x"\n}\nsay "${me.tag.startsWith(next())}"',
      true,
    ],
    ["its own call, first", `${DRAWN}let total = draw() + 1`, false],
    // (whatever stands before a value that draws or changes something itself, its moment is said)
    ["its own call, after a written number", `${DRAWN}let total = -1 + draw()`, true],
    [
      "a draw, after a list the text draws from",
      'let points = [2, 3, 4, null]\nsay "${[10, 20, 30]} ${points.random() + 1}"',
      true,
    ],
    ["a draw, first", "let points = [4, null]\nlet total = points.random() + 1", false],
    // (a draw changes nothing that is read after it)
    ["after a draw", `${BOXES}say "\${boxes.random()} \${boxes[at] + 1}"`, false],
    ["a condition alone", `${BOXES}if boxes[at] + 1 > 3 {\nsay "x"\n}`, false],
    ["after a read", `${BOXES}let pair = [at, boxes[at] + 1]`, false],
  ] as const) {
    const message = messageWith(source, "ive a fallback");
    // (the fallback stays in its place, where the line before may give another value)
    assert.equal(!message.includes("in a new variable"), inOrder, `${name}: ${message}`);
  }
  // (a type has no fallback)
  messageWith(
    'say "${[10, 20, 30]} ${hostValue.random() + 1}"',
    " Keep the value in a new variable only when the script gets to it, and check that it is a number first.",
  );
  const typed = `let at = 0\n${NEXT}say "\${next()} \${hostValue[at] + 1}"`;
  messageWith(
    typed,
    " Keep the value in a new variable only when the script gets to it, and check that it is a number first.",
  );
  messageWith(
    typed.replace("${next()} ", ""),
    " Keep the value in a new variable, as in 'let value = hostValue[at]', and check it, ",
  );
});

test("a list's checked value is declared in code only where the line before gives the same one (#8079)", () => {
  const advice = (use: string): string[] => {
    const source = `let h = hostValue\nlet on = true\n${use}\nexit\n`;
    return publishedRoute(main(source), ["hostValue"]).diagnostics.flatMap(({ message }) =>
      message.includes("than this list holds") ? [message.split(". ")[2]!] : [],
    );
  };
  assert.deepEqual(advice("let y = [h, 2.5][0]\nsay y, instant"), [
    "Give it a type first, as in 'let checked: number = h', and use 'checked' here",
  ]);
  assert.deepEqual(advice("if on and [h, 2.5][0] > 1 { say on }"), [
    "Keep 'h' in a new variable declared with the type 'number' only when the script gets to it, and use that variable here",
  ]);
});

test("an add to a list is offered only for a '+=' of a value that changes nothing itself (#8079)", () => {
  const lists =
    'let rooms = ["a"]\nlet extra = "b"\nfunction move {\nrooms = ["b"]\nreturn "c"\n}\n';
  for (const [use, add] of [
    ["rooms += extra", "rooms.add(extra)"],
    ['rooms += "b"', 'rooms.add("b")'],
    // (added before the line, the text would say "2 2")
    ['say "${(rooms + extra).length} ${rooms.length}"', null],
    // (`+=` reads the list before the call sets it, an add after it: "a,c" and "b,c")
    ["rooms += move()", null],
    ['rooms += "${move()}"', null],
  ] as const) {
    const message = messageWith(`${lists}${use}`, "for a new list");
    if (add === null) assert.ok(!/add method|\.add\(/.test(message), message);
    else assert.ok(message.includes(`'${add}' on a line of its own`), message);
  }
});

test("a value of a message's speaker is not kept in a new variable, which no line before can give it (#8079)", () => {
  const message = messageWith(
    'global speaker anna {\ntitle: hostValue\n}\nsay as anna "${speaker.title + "!"}"',
    "'speaker.title'",
  );
  assert.ok(!message.includes("in a new variable"), message);
});

test("a warning at a call names it once, gives a way out, and says nothing of a place that changes (#8079)", () => {
  // (the converted scripts' form: a function's result whose text its other result splits)
  const letters =
    'global function letters(value) {\nif value is string { return value.split("") }\nreturn value otherwise []\n}\n' +
    'global function plain(value) { return "${value}".replace("*", "") }\n' +
    'function show(message) {\nfor part in letters(plain(message)) { say part }\n}\nshow("Hey")';
  assert.equal(
    messageWith(letters, "'for'"),
    "A 'for' loop goes through a list, set, dict, or range, but 'letters(plain(message))' may be text (string) here. " +
      "If it is, the Tease stops with an error at this line. Keep the value in a new variable and check that it is " +
      "not text (string) first.",
  );
  // (only where every type is known: `let items = hostValue otherwise 1` would take whole numbers alone; and where no
  // second wrong type is left, as text beside a whole number)
  for (const [source, warnings] of [
    ["for item in hostValue otherwise 1 { say item }", 1],
    [
      'function either(a, b) { return a otherwise b }\nfor item in either(either(hostValue, 1), ["a"]) { say item }',
      1,
    ],
    [
      'function pick(value, other) {\nif value is string { return value.split("") }\nreturn value otherwise other\n}\n' +
        'for item in pick("ab", 1) { say item }',
      2,
    ],
  ] as const) {
    const messages = reported(main(`${source}\nexit`)).filter(({ message }) =>
      message.startsWith("A 'for' loop goes through"),
    );
    assert.equal(messages.length, warnings, source);
    for (const { message } of messages) assert.ok(!message.includes("in a new variable"), message);
  }
  assert.match(
    messageWith('function lookup { return hostValue }\nsay "${lookup().x}"', "as text"),
    /^'\$\{lookup\(\)\.x\}' shows its value as text, but the value may be /,
  );
  assert.match(
    messageWith(
      "function lookup { return hostValue }\nlet scores = [2, null]\nsay scores.first otherwise lookup()",
      "stands in for",
    ),
    /^The fallback 'lookup\(\)' stands in for [^,']*, but the value may be /,
  );
  // (a variable does change)
  messageWith(
    "global score: integer? = null\nfunction change { score = 4 }\nchange()\nlet n: integer = score",
    " 'score' may be changed by a function or a file the script calls before this line.",
  );
});
