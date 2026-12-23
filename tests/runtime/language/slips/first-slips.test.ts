import test from "node:test";

import {
  checkKnownSlip,
  checkRightScript,
  type KnownSlip,
  type RightScript,
} from "../../../helpers/slips.js";

// The first slips of the table (#8114). A change that improves an answer takes `poor` out of its row here and brings
// its new rows in a file of its own beside this one, with `checkSlip`, where every answer must be good. No `poor` is
// added: `rg "poor:"` in this file lists the answers still to repair, and that list only shrinks.
const SLIPS: readonly KnownSlip[] = [
  {
    name: "a label with a letter missing",
    poor: "#8114 steps 3a and 3b",
    slip: `let rounds = 0
label beginning
say "a"
rounds += 1
if rounds < 2 { goto begining }
say "done"
exit`,
    hears: "Did you mean 'beginning'?",
    line: 5,
    errors: 1,
    from: "goto begining",
    to: "goto beginning",
    meant: `let rounds = 0
label beginning
say "a"
rounds += 1
if rounds < 2 { goto beginning }
say "done"
exit`,
    comesOut: ["a", "a", "done"],
  },
  {
    name: "a label still to be written, beside one that differs in its number",
    slip: `label room1
say "Room 1"
goto room2
say "Room 2"
exit`,
    hears: "no label 'room2'. Add 'label room2'",
    line: 3,
    errors: 1,
    from: 'say "Room 2"',
    to: `label room2
say "Room 2"`,
    meant: `label room1
say "Room 1"
goto room2
label room2
say "Room 2"
exit`,
    comesOut: ["Room 1", "Room 2"],
  },
  {
    name: "a variable without its last letter, near a word of another tool",
    poor: "#8114 step 3a",
    slip: `let inputs = ["a", "b"]
for one in input { say one }
exit`,
    hears: "Did you mean 'inputs'?",
    line: 2,
    errors: 1,
    from: "in input",
    to: "in inputs",
    meant: `let inputs = ["a", "b"]
for one in inputs { say one }
exit`,
    comesOut: ["a", "b"],
  },
  {
    name: "a text without its closing quote",
    poor: "#8114 step 2a",
    slip: `say "Stand up
say "Sit down"
exit`,
    hears: "closing",
    line: 1,
    errors: 1,
    from: '"Stand up',
    to: '"Stand up"',
    meant: `say "Stand up"
say "Sit down"
exit`,
    comesOut: ["Stand up", "Sit down"],
  },
  {
    name: "a text over two lines",
    poor: "#8114 step 2a",
    slip: `say "Stand up
and sit down"
say "Good"
exit`,
    hears: '"""',
    line: 1,
    errors: 1,
    from: `"Stand up
and sit down"`,
    to: `"""
Stand up
and sit down
"""`,
    meant: `say """Stand up
and sit down"""
say "Good"
exit`,
    comesOut: ["Stand up\nand sit down", "Good"],
  },
  {
    name: "a text with two closing quotes",
    poor: "#8114 step 2a",
    slip: `say "Hello""
say "Good"
exit`,
    hears: "too many",
    line: 1,
    errors: 1,
    from: '"Hello""',
    to: '"Hello"',
    meant: `say "Hello"
say "Good"
exit`,
    comesOut: ["Hello", "Good"],
  },
  {
    name: "'then' before the block",
    poor: "#8114 step 2b",
    slip: `let x = 5
if x > 3 then {
  say "big"
}
exit`,
    hears: ["'then'", "Leave"],
    line: 2,
    errors: 1,
    from: "then {",
    to: "{",
    meant: `let x = 5
if x > 3 {
  say "big"
}
exit`,
    comesOut: ["big"],
  },
  {
    name: "'then' with the block on the next line",
    poor: "#8114 step 2b",
    slip: `let x = 5
if x > 3 then
{
  say "big"
}
exit`,
    hears: ["'then'", "Leave"],
    line: 2,
    errors: 1,
    from: " then\n",
    to: "\n",
    meant: `let x = 5
if x > 3 {
  say "big"
}
exit`,
    comesOut: ["big"],
  },
  {
    name: "'then' and a statement in place of the first of two blocks",
    poor: "#8114 step 2c",
    slip: `let x = 5
if x > 3 then say "big" else { say "small" }
exit`,
    hears: "'{'",
    line: 2,
    errors: 1,
    from: 'then say "big"',
    to: '{ say "big" }',
    meant: `let x = 5
if x > 3 { say "big" } else { say "small" }
exit`,
    comesOut: ["big"],
  },
  {
    name: "a property's name between quotes",
    poor: "#1147",
    slip: `let room = {
  "name": "hall",
  size: 3
}
say room.name
exit`,
    hears: ["property name", "quotes"],
    line: 2,
    errors: 1,
    from: '"name"',
    to: "name",
    meant: `let room = {
  name: "hall",
  size: 3
}
say room.name
exit`,
    comesOut: ["hall"],
  },
  {
    name: "a variable without '='",
    slip: `let y 5
say "\${y}"
exit`,
    hears: "Expected '='",
    line: 1,
    errors: 1,
    from: "y 5",
    to: "y = 5",
    meant: `let y = 5
say "\${y}"
exit`,
    comesOut: ["5"],
  },
  {
    name: "two units in one duration",
    slip: `wait 1 min 30 s
say "Up"
exit`,
    hears: ["Add the parts of a duration", "'+'"],
    line: 1,
    errors: 1,
    from: "1 min 30 s",
    to: "1 min + 30 s",
    meant: `wait 90 s
say "Up"
exit`,
    comesOut: [["wait", 90], "Up"],
  },
  {
    name: "a unit of another tool",
    slip: `wait 2 sec
say "Up"
exit`,
    hears: "write '2 s'",
    line: 1,
    errors: 1,
    from: "2 sec",
    to: "2 s",
    meant: `wait 2 s
say "Up"
exit`,
    comesOut: [["wait", 2], "Up"],
  },
  {
    name: "a type of another tool",
    slip: `let n: int = 5
say "\${n}"
exit`,
    hears: ["'int' is not a type", "integer"],
    line: 1,
    errors: 1,
    from: "int",
    to: "integer",
    takes: "integer",
    meant: `let n: integer = 5
say "\${n}"
exit`,
    comesOut: ["5"],
  },
  {
    name: "'elif' for a second condition",
    slip: `let x = 5
if x == 1 { say "one" } elif x == 5 { say "five" }
exit`,
    hears: "'else if' instead of 'elif'",
    line: 2,
    errors: 1,
    from: "elif",
    to: "else if",
    meant: `let x = 5
if x == 1 { say "one" } else if x == 5 { say "five" }
exit`,
    comesOut: ["five"],
  },
  {
    name: "a loop with 'of'",
    slip: `let items = ["a", "b"]
for item of items { say item }
exit`,
    hears: "Expected 'in' after the loop variable",
    line: 2,
    errors: 1,
    from: "of",
    to: "in",
    meant: `let items = ["a", "b"]
for item in items { say item }
exit`,
    comesOut: ["a", "b"],
  },
  {
    name: "'else' in a switch",
    slip: `let x = load("x", default: 5)
switch x {
  case 4 { say "four" }
  else { say "other" }
}
exit`,
    hears: "'default'",
    line: 4,
    errors: 1,
    from: "else",
    to: "default",
    meant: `let x = load("x", default: 5)
switch x {
  case 4 { say "four" }
  default { say "other" }
}
exit`,
    comesOut: ["other"],
  },
  {
    name: "a block that is not closed",
    slip: `let n = 1
if n < 2 {
  say "Small"

say "Next"
exit`,
    hears: "Expected '}' to close the block",
    line: 6,
    errors: 1,
    from: `"Small"
`,
    to: `"Small"
}`,
    meant: `let n = 1
if n < 2 {
  say "Small"
}
say "Next"
exit`,
    comesOut: ["Small", "Next"],
  },
  {
    name: "a call that is not closed",
    slip: `function greet(name) { say "Hi \${name}" }
greet("Bo"
exit`,
    hears: "Expected ')'",
    line: 2,
    errors: 1,
    from: 'greet("Bo"',
    to: 'greet("Bo")',
    meant: `function greet(name) { say "Hi \${name}" }
greet("Bo")
exit`,
    comesOut: ["Hi Bo"],
  },
  {
    name: "a comma after a list of properties",
    slip: `let box = {
  size: 1,
  weight: 2,
}
say "\${box.size}"
exit`,
    hears: "Expected an object property after ','",
    line: 4,
    errors: 1,
    from: "2,",
    to: "2",
    meant: `let box = {
  size: 1,
  weight: 2
}
say "\${box.size}"
exit`,
    comesOut: ["1"],
  },
  {
    name: "'=' for a property",
    slip: `let box = { size = 1 }
say "\${box.size}"
exit`,
    hears: "Expected ':'",
    line: 1,
    errors: 1,
    from: "size =",
    to: "size:",
    meant: `let box = { size: 1 }
say "\${box.size}"
exit`,
    comesOut: ["1"],
  },
  {
    name: "two choices without a comma",
    slip: `let a = askChoice "Yes" "No"
say a
exit`,
    hears: "Expected ','",
    line: 1,
    errors: 1,
    from: '"Yes" "No"',
    to: '"Yes", "No"',
    meant: `let a = askChoice "Yes", "No"
say a
exit`,
    comesOut: [["choice", "Yes", "No"], "Yes"],
  },
  {
    name: "a permanent button's goto without a block",
    slip: `showPermanentButton "Stop" goto stopped
say "Go"
exit
label stopped
say "Stopped"
exit`,
    hears: "Expected '{' with what the button does when clicked",
    line: 1,
    errors: 1,
    from: "goto stopped",
    to: "{ goto stopped }",
    meant: `showPermanentButton "Stop" { goto stopped }
say "Go"
exit
label stopped
say "Stopped"
exit`,
    comesOut: [["permanent button", "Stop"], "Go"],
  },
  {
    name: "a value saved 'to' its key",
    slip: `let level = 1
save level to "level"
say "Saved"
exit`,
    hears: "Expected 'as' and a storage key",
    line: 2,
    errors: 1,
    from: 'to "level"',
    to: 'as "level"',
    meant: `let level = 1
save level as "level"
say "Saved"
exit`,
    comesOut: ["Saved"],
  },
  {
    name: "a load's default without its name",
    slip: `let level = load("level", 3)
say "\${level}"
exit`,
    hears: "'default:'",
    line: 1,
    errors: 1,
    from: ", 3",
    to: ", default: 3",
    meant: `let level = load("level", default: 3)
say "\${level}"
exit`,
    comesOut: ["3"],
  },
  {
    name: "a sound's option cut short",
    slip: `playAudio(file: "bell.mp3", vol: 0.5)
say "Up"
exit`,
    hears: ["'vol'", "volume"],
    line: 1,
    errors: 1,
    from: "vol:",
    to: "volume:",
    takes: "volume",
    meant: `playAudio(file: "bell.mp3", volume: 0.5)
say "Up"
exit`,
    comesOut: [["audio", "bell.mp3", "volume: 0.5"], "Up"],
  },
  {
    name: "an object's property with two letters swapped",
    slip: `let pet = { name: "Rex", age: 4 }
say pet.nmae
exit`,
    hears: "Did you mean 'name'?",
    line: 2,
    errors: 1,
    from: "nmae",
    to: "name",
    meant: `let pet = { name: "Rex", age: 4 }
say pet.name
exit`,
    comesOut: ["Rex"],
  },
  {
    name: "a text's method without parentheses",
    slip: `let name = " Bo "
say name.trim
exit`,
    hears: "Write 'name.trim()' with parentheses",
    line: 2,
    errors: 1,
    from: "say name.trim",
    to: "say name.trim()",
    meant: `let name = " Bo "
say name.trim()
exit`,
    comesOut: ["Bo"],
  },
  {
    name: "a number joined to a text",
    slip: `let score = 5
say "Score: " + score
exit`,
    hears: "Put the value in the text as '${score}'",
    line: 2,
    errors: 1,
    from: '"Score: " + score',
    to: '"Score: ${score}"',
    meant: `let score = 5
say "Score: \${score}"
exit`,
    comesOut: ["Score: 5"],
  },
  {
    name: "a number as a condition",
    slip: `let points = 5
if points { say "Some" }
exit`,
    hears: "'points > 0'",
    line: 2,
    errors: 1,
    from: "if points",
    to: "if points > 0",
    meant: `let points = 5
if points != 0 { say "Some" }
exit`,
    comesOut: ["Some"],
  },
  {
    name: "a call to a label",
    slip: `call rest
label rest
say "Rest"
exit`,
    hears: "Write 'goto rest' to continue at a label",
    line: 1,
    errors: 1,
    from: "call rest",
    to: "goto rest",
    meant: `goto rest
label rest
say "Rest"
exit`,
    comesOut: ["Rest"],
  },
  {
    name: "a file's path with a backslash, in another file",
    slip: {
      "main.tease": 'goto "rooms/hall.tease"',
      "rooms/hall.tease": 'say "Hall"\ngoto "rooms\\\\attic.tease"',
      "rooms/attic.tease": 'say "Attic"\nexit',
    },
    hears: "folders are separated with '/'",
    line: 2,
    file: "rooms/hall.tease",
    errors: 1,
    from: "rooms\\\\attic",
    to: "rooms/attic",
    meant: {
      "main.tease": 'goto "rooms/hall.tease"',
      "rooms/hall.tease": 'say "Hall"\ngoto "rooms/attic.tease"',
      "rooms/attic.tease": 'say "Attic"\nexit',
    },
    comesOut: ["Hall", "Attic"],
  },
];

/** Right scripts at which a repair of an answer could wrongly speak (#8114). */
const RIGHT: readonly RightScript[] = [
  {
    name: "a list of variables called Wait and Exit, each on a line of its own",
    right: `let Wait = 1
let Exit = 2
let numbers = [
  Wait,
  Exit
]
say "\${numbers.length}"
exit`,
    comesOut: ["2"],
  },
  {
    name: "a call's 'volume:' behind a sound played in it",
    right: `function start(sound, volume: number) { say "At \${volume}" }
start(playAudio async "a.mp3", volume: 0.5)
exit`,
    comesOut: [["audio", "a.mp3", "volume: 1"], "At 0.5"],
  },
  {
    name: "a negative number stored without spaces",
    right: `let x = 5
x=-1
say "\${x}"
exit`,
    comesOut: ["-1"],
  },
];

for (const row of SLIPS)
  test(row.poor === undefined ? row.name : `${row.name} (still poor: ${row.poor})`, () =>
    checkKnownSlip(row),
  );

for (const row of RIGHT) test(`right: ${row.name}`, () => checkRightScript(row));
