import test from "node:test";

import { checkSlip, type Slip } from "../../../helpers/slips.js";

// The everyday slips whose messages #8114 repaired, each with the words that carry its advice.
// A wrong form stops the Tease only at play: `form-runtime.test.ts` and `form-messages.test.ts` hold its messages.
const SLIPS: readonly Slip[] = [
  {
    name: "a block without its '}' inside another block",
    slip: `let n = 1
repeat 2 {
  if n < 2 {
    say "Small"
  n += 1
}
say "Done"
exit`,
    hears: "close the '{' on line 3 with a '}' on a line of its own below line 4",
    line: 8,
    errors: 1,
    from: `if n < 2 {
    say "Small"`,
    to: `if n < 2 {
    say "Small"
  }`,
    meant: `let n = 1
repeat 2 {
  if n < 2 { say "Small" }
  n += 1
}
say "Done"
exit`,
    comesOut: ["Small", "Done"],
  },
  {
    name: "a curly closing quote before a pacing",
    slip: `say "Kneel”, 2 s
say "Good"
exit`,
    hears: ["does not close a text", "write one '\"' in place of all that was to close it"],
    line: 1,
    errors: 1,
    from: "Kneel”",
    to: 'Kneel"',
    meant: `say "Kneel", 2 s
say "Good"
exit`,
    comesOut: ["Kneel", "Good"],
  },
  {
    name: "a variable's name of two words",
    slip: `let pet name = "Bo"
say "Down, Bo"
exit`,
    hears: "A name is one word, without a space",
    line: 1,
    errors: 1,
    from: "pet name",
    to: "petName",
    meant: `let petName = "Bo"
say "Down, Bo"
exit`,
    comesOut: ["Down, Bo"],
  },
  {
    name: "a name that TeaseScript keeps, with one error for all its uses",
    slip: `let date = "Monday"
say date
exit`,
    hears: "Choose another name, such as 'dateValue'",
    line: 1,
    errors: 1,
    from: `date = "Monday"
say date`,
    to: `dateValue = "Monday"
say dateValue`,
    meant: `let day = "Monday"
say day
exit`,
    comesOut: ["Monday"],
  },
  {
    name: "a goto to a variable that holds a file's path",
    slip: { "main.tease": 'let room = "hall.tease"\ngoto room', "hall.tease": 'say "Hall"\nexit' },
    hears: "If it holds the path of a file, write it in 'script', as in 'goto script(path)'",
    line: 2,
    errors: 1,
    from: "goto room",
    to: "goto script(room)",
    takes: "goto script(",
    meant: { "main.tease": 'goto "hall.tease"', "hall.tease": 'say "Hall"\nexit' },
    comesOut: ["Hall"],
  },
  {
    name: "a call of another file's function",
    slip: {
      "main.tease": 'openDoor()\ngoto "rooms.tease"',
      "rooms.tease": 'function openDoor { say "The door opens" }\nsay "Hall"\nexit',
    },
    hears: "declare it there as a 'global function' with a name that no other",
    line: 1,
    errors: 1,
    from: "function openDoor",
    to: "global function openDoor",
    meant: {
      "main.tease": 'openDoor()\ngoto "rooms.tease"',
      "rooms.tease": 'global function openDoor { say "The door opens" }\nsay "Hall"\nexit',
    },
    comesOut: ["The door opens", "Hall"],
  },
  {
    name: "a sum with a call that counts and may give null",
    slip: `let turns = 0
function draw {
  turns += 1
  return [6, null].first
}
say "\${turns} \${draw() + 1}"
exit`,
    hears: "Give a fallback, as in '(draw() otherwise 0)'",
    line: 6,
    errors: 1,
    from: "draw() + 1",
    to: "(draw() otherwise 0) + 1",
    meant: `let turns = 0
function draw {
  turns += 1
  return 6
}
say "\${turns} \${draw() + 1}"
exit`,
    comesOut: ["0 7"],
  },
  {
    name: "a list sorted into itself",
    slip: `let names = ["Cy", "Al"]
names = names.sort()
say names[0]
exit`,
    hears: "on line 2 gives null, as the sort method changes the list it is called on",
    line: 3,
    errors: 1,
    from: "names = names.sort()",
    to: "names.sort()",
    meant: `let names = ["Cy", "Al"]
names.sort()
say names[0]
exit`,
    comesOut: ["Al"],
  },
  {
    name: "a find as a condition",
    slip: `let name = "Bella"
if name.find(/e/) { say "With an e" }
exit`,
    hears: "Compare it with null instead, as in 'name.find(/e/) != null'",
    line: 2,
    errors: 1,
    from: "name.find(/e/)",
    to: "name.find(/e/) != null",
    meant: `let name = "Bella"
if name.contains("e") { say "With an e" }
exit`,
    comesOut: ["With an e"],
  },
  {
    name: "a sum with a typed answer",
    slip: `let n = askText("How many?")
say "\${n + 1}"
exit`,
    hears: "To add numbers, ask with askInteger",
    line: 2,
    errors: 1,
    from: "askText",
    to: "askInteger",
    takes: "askInteger",
    meant: `let n = askInteger("How many?")
say "\${n + 1}"
exit`,
    comesOut: ["How many?", ["number", "integer: true"], "2"],
  },
  {
    name: "a loop over a number",
    slip: `for i in 3 { say "\${i}" }
exit`,
    hears: "To count, write a range of whole numbers: '1..=5' counts from 1 to 5",
    line: 1,
    errors: 1,
    from: "in 3",
    to: "in 1..=3",
    takes: "1..=",
    meant: `for i in 1..4 { say "\${i}" }
exit`,
    comesOut: ["1", "2", "3"],
  },
  {
    name: "a loop's range with three dots",
    slip: `for i in 1...3 { say "\${i}" }
exit`,
    hears: ["Three dots are read as", "Write two dots", "'1..=3', which includes 3"],
    line: 1,
    errors: 1,
    from: "1...3",
    to: "1..=3",
    meant: `for i in 1..4 { say "\${i}" }
exit`,
    comesOut: ["1", "2", "3"],
  },
  {
    name: "a photo that a speaker asks for, without parentheses",
    slip: `speaker vera { displayName: "Vera" }
let photo = askImage as vera "Show me"
say "Good"
exit`,
    hears: "in parentheses after 'as vera', as in 'askImage as vera (\"Show me\")'",
    line: 2,
    errors: 1,
    from: 'askImage as vera "Show me"',
    to: 'askImage as vera ("Show me")',
    meant: `speaker vera { displayName: "Vera" }
let photo = askImage as vera ("Show me")
say "Good"
exit`,
    comesOut: [
      ["say as", "vera", "Show me"],
      ["image", "question: Show me", "allowCamera: true", "allowFile: true", "allowSkip: false"],
      "Good",
    ],
  },
  {
    name: "a button's timeout behind its parentheses",
    slip: `showButton("Go"), timeout: 5 s
say "Good"
exit`,
    hears:
      "takes everything inside its parentheses, as in 'showButton(\"Continue\", timeout: 5 s)'",
    line: 1,
    errors: 1,
    from: '"Go"), timeout: 5 s',
    to: '"Go", timeout: 5 s)',
    takes: ", timeout: 5 s)",
    meant: `showButton "Go", timeout: 5 s
say "Good"
exit`,
    comesOut: [["button", "buttonLabel: Go"], "Good"],
  },
  {
    name: "'=' for a question's option",
    slip: `let name = askText "Name?", prefill = "Bo"
say "Hi \${name}"
exit`,
    hears: "In the options of a question, ':' stands between a name and its value, not '='",
    line: 1,
    errors: 1,
    from: "prefill =",
    to: "prefill:",
    meant: `let name = askText("Name?", prefill: "Bo")
say "Hi \${name}"
exit`,
    comesOut: ["Name?", ["text", "prefill: Bo"], "Hi test"],
  },
  {
    name: "a choice's text before its value",
    slip: `let speed = askChoice "Slow": 1, "Fast": 2
say "\${speed}"
exit`,
    hears:
      "the value of a button stands first, then ':' and then its text, as in 'askChoice 1: \"Slow\", 2: \"Fast\"'",
    line: 1,
    errors: 1,
    from: 'askChoice "Slow": 1, "Fast": 2',
    to: 'askChoice 1: "Slow", 2: "Fast"',
    meant: `let speed = askChoice { value: 1, text: "Slow" }, { value: 2, text: "Fast" }
say "\${speed}"
exit`,
    comesOut: [["choice", "Slow", "Fast"], "1"],
  },
  {
    name: "a range after 'is'",
    slip: `let score = 3
if score is 2..4 { say "in" }
exit`,
    hears: "compare it with both ends, as in '(score >= 2 and score < 4)'",
    line: 2,
    errors: 1,
    from: "score is 2..4",
    to: "(score >= 2 and score < 4)",
    meant: `let score = 3
if score >= 2 and score < 4 { say "in" }
exit`,
    comesOut: ["in"],
  },
  {
    name: "'empty' after 'is'",
    slip: `let names = ["Ann"]
if names is empty { say "none" } else { say "some" }
exit`,
    hears: "is empty when its length is 0, as in 'names.length == 0'",
    line: 2,
    errors: 1,
    from: "names is empty",
    to: "names.length == 0",
    meant: `let names = ["Ann"]
if names.length > 0 { say "some" } else { say "none" }
exit`,
    comesOut: ["some"],
  },
  {
    name: "a decimal comma",
    slip: `let box = { size: 1,5 }
say "\${box.size}"
exit`,
    hears: "a decimal has a dot, as in '1.5'",
    line: 1,
    errors: 1,
    from: "1,5",
    to: "1.5",
    meant: `let box = { size: 1.5 }
say "\${box.size}"
exit`,
    comesOut: ["1.5"],
  },
  {
    name: "a block's variable used below the block",
    slip: `let score = 3
if score > 2 {
  let mood = "happy"
}
say mood
exit`,
    hears: "'mood' is declared on line 3, and only the block, loop or function around it knows it",
    line: 5,
    errors: 1,
    from: `if score > 2 {
  let mood`,
    to: `let mood = "calm"
if score > 2 {
  mood`,
    meant: `let score = 3
let mood = "calm"
if score > 2 { mood = "happy" }
say mood
exit`,
    comesOut: ["happy"],
  },
  {
    name: "'let' for a variable that is there",
    slip: `let points = 1
let points = 2
say "\${points}"
exit`,
    hears: ["already declared on line 1", "To give it another value, leave out 'let'"],
    line: 2,
    errors: 1,
    from: "let points = 2",
    to: "points = 2",
    meant: `let points = 1
points = 2
say "\${points}"
exit`,
    comesOut: ["2"],
  },
  {
    name: "a conversion's default that the question took",
    slip: `let age = toInteger(askText "Age?", default: 18)
say "\${age}"
exit`,
    hears: [
      "askText has no 'default:'",
      "If the default is for what stands around the question, such as a conversion",
      "write it after the question's own parentheses",
      "'toInteger(askText(\"Age?\"), default: 18)'",
    ],
    line: 1,
    errors: 1,
    from: 'askText "Age?"',
    to: 'askText("Age?")',
    takes: 'askText("Age?")',
    meant: `let age = toInteger(askText("Age?"), default: 18)
say "\${age}"
exit`,
    comesOut: ["Age?", ["text"], "18"],
  },
  {
    name: "a length of time before a moment",
    slip: `let start = toAbsoluteDateTime("2026-10-05T14:00:00Z")
let finishAt = 90 min + start
if finishAt == toAbsoluteDateTime("2026-10-05T15:30:00Z") { say "Half past three" }
exit`,
    hears: "Write the absolute date and time first, as in 'getAbsoluteDateTime() + 90 min'",
    line: 2,
    errors: 1,
    from: "90 min + start",
    to: "start + 90 min",
    takes: "+ 90 min",
    meant: `let start = toAbsoluteDateTime("2026-10-05T14:00:00Z")
let finishAt = start + 90 min
if finishAt == toAbsoluteDateTime("2026-10-05T15:30:00Z") { say "Half past three" }
exit`,
    comesOut: ["Half past three"],
  },
  {
    name: "a date plus a number without a unit",
    slip: `let party = toDate("2026-10-05")
say "\${party + 3}"
exit`,
    hears: "A date moves only by calendar units, as in 'getDate() + 3 calendar days'",
    line: 2,
    errors: 1,
    from: "party + 3",
    to: "party + 3 calendar days",
    takes: "+ 3 calendar days",
    meant: `let party = toDate("2026-10-08")
say "\${party}"
exit`,
    comesOut: ["2026-10-08"],
  },
  {
    name: "a load that gives null to a text",
    slip: `let title: string = load("title", default: null)
if title == null { say "None yet" }
exit`,
    hears:
      "To allow null, declare 'title' as 'let title: string? = load(\"title\", default: null)'",
    line: 1,
    errors: 1,
    from: "title: string = load",
    to: "title: string? = load",
    takes: "title: string? = load",
    meant: `let title: string? = load("title", default: null)
if title == null { say "None yet" }
exit`,
    comesOut: ["None yet"],
  },
  {
    name: "a number in a variable that holds text",
    slip: `let reward = "a long break"
reward = 10
say "Your reward: \${reward}"
exit`,
    hears: [
      "To show '10' as text, write '\"${10}\"'",
      "To keep different types in one variable, list them where you declare it, as in 'let answer: string | integer = \"yes\"'",
    ],
    line: 2,
    errors: 1,
    from: "let reward =",
    to: "let reward: string | integer =",
    takes: ": string | integer =",
    meant: `let reward: string | integer = "a long break"
reward = 10
say "Your reward: \${reward}"
exit`,
    comesOut: ["Your reward: 10"],
  },
  {
    name: "an answer compared without parentheses",
    slip: `if askText "Name?" == "Bo" { say "Hi Bo" } else { say "Who?" }
exit`,
    hears: 'Put the ask in parentheses, as in \'(askText "Name?") == "Ada"\'',
    line: 1,
    errors: 1,
    from: 'askText "Name?"',
    to: '(askText "Name?")',
    takes: '(askText "Name?")',
    meant: `if askText("Name?") == "Bo" { say "Hi Bo" } else { say "Who?" }
exit`,
    comesOut: ["Name?", ["text"], "Who?"],
  },
  {
    name: "a header between lines of four hyphens",
    slip: `----
title: "Strict punishment"
----
say "ok"
exit`,
    hears: ["Write this line as ---", "again on the line below the header's last field"],
    line: 1,
    errors: 3,
    from: `----
title: "Strict punishment"
----`,
    to: `---
title: "Strict punishment"
---`,
    meant: `---
title: "Strict punishment"
---
say "ok"
exit`,
    comesOut: ["ok"],
  },
];

for (const row of SLIPS) test(row.name, () => checkSlip(row));
