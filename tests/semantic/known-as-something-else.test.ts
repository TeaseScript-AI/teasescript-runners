import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, type ProjectSourceFile } from "../../src/compiler.js";
import { skipping } from "../helpers/core-refusals.js";
import { playValid } from "../helpers/runtime/emitted-play.js";
import { project } from "../helpers/runtime/file-transfers-host.js";

const test = skipping(baseTest, import.meta.url);

function firstError(files: ProjectSourceFile[]): string {
  const [first] = compileProject(files).diagnostics;
  return `${first!.code} ${first!.message}`;
}

const NEW_VARIABLE =
  "For a new variable, write 'let' before its name once, with a start value after '=', on a line that runs before every use. Each time that line runs, the variable gets its start value again. Declared with 'global' instead, the variable keeps its value. A variable declared with 'let' inside a block or function is known only there.";
const TAG_BESIDE = `TST001 Write a tag name in quotes, as in "bedroom". The value of a variable cannot be a tag name here.`;
const OTHER_VARIABLE =
  "'room.tease' has a variable 'visits' of its own, which no other file can use. To use that variable here, declare it there with 'global' and a name that no other variable, parameter, function or speaker in the project uses. A 'global' gets its start value once, when the session starts. A value that 'room.tease' sets each time it runs needs an assignment there, and other files read that value only after the assignment has run.";
const HALL = { "hall.tease": 'say "hall"\nexit' };
const TAG_IN_VARIABLE = `TST001 Write a tag name in quotes, as in "bedroom". For a tag name in a variable, use the option 'all:', as in 'showImage tagged all: [place]' or 'findImages(all: [place])'. The option 'all:' asks for every tag in the list, and 'any:' for at least one, but an empty list leaves nothing out. A variable that already holds a list of tag names stands there without brackets.`;

function targetVariable(name: string, keyword: "goto" | "call"): string {
  return `'${name}' is a variable. If it holds the path of a file, write it in 'script', as in '${keyword} script(path)'. If it holds a script reference, write it in parentheses, as in '${keyword} (next)'. A label cannot be kept in a variable.`;
}

const FOLLOWED: readonly (readonly [
  name: string,
  slip: ProjectSourceFile[],
  says: string,
  followed: ProjectSourceFile[],
  said: readonly string[],
])[] = [
  [
    "a new variable stored in a loop",
    project('for n in 1..4 { total = total + n }\nsay "${total}"\nexit'),
    `TSV003 Cannot assign to unknown variable 'total'. ${NEW_VARIABLE}`,
    project('let total = 0\nfor n in 1..4 { total = total + n }\nsay "${total}"\nexit'),
    ["6"],
  ],
  [
    "a new variable that counts the visits of a file",
    project('call "room.tease"\ncall "room.tease"\nexit', {
      "room.tease": 'visits += 1\nsay "${visits}"\nend',
    }),
    `TSV003 Cannot assign to unknown variable 'visits'. ${NEW_VARIABLE}`,
    project('call "room.tease"\ncall "room.tease"\nexit', {
      "room.tease": 'global visits = 0\nvisits += 1\nsay "${visits}"\nend',
    }),
    ["1", "2"],
  ],
  [
    "a function that returns nothing",
    project('function run { say "done" }\nsay run\nexit'),
    "TSV028 'run' is a function, not a value, so nothing can hold the function to run later. To run the function at this place and use what it returns, write parentheses directly after its name, with the values it takes between them. If the function ends without returning a value, the call gives null. To run it only for what it does, write the call on a line of its own.",
    project('function run { say "done" }\nrun()\nexit'),
    ["done"],
  ],
  [
    "a function of another file",
    project("openDoor()\nexit", {
      "room.tease": 'function openDoor { say "open" }\nopenDoor()\nexit',
    }),
    "TSV018 Unknown function 'openDoor'. 'room.tease' has a function 'openDoor' of its own, which no other file can call. To call that function here, declare it there as a 'global function' with a name that no other variable, parameter, function or speaker in the project uses. It cannot use the variables and functions that only its own file has.",
    project('openDoor()\ncall "room.tease"\nexit', {
      "room.tease": 'global function openDoor { say "open" }\nopenDoor()\nend',
    }),
    ["open", "open"],
  ],
  [
    "a variable that another file sets each time it runs",
    project('call "room.tease"\ncall "room.tease"\nsay "${visits}"\nexit', {
      "room.tease": "let visits = 0\nvisits += 1\nend",
    }),
    `TSV002 Unknown variable 'visits'. ${OTHER_VARIABLE}`,
    project('call "room.tease"\ncall "room.tease"\nsay "${visits}"\nexit', {
      "room.tease": "global visits = 0\nvisits = 0\nvisits += 1\nend",
    }),
    ["1"],
  ],
  [
    "a variable after goto",
    project('let room = script("hall.tease")\ngoto room', HALL),
    `TSV051 This file has no label 'room'. ${targetVariable("room", "goto")} To choose between labels, write an 'if' with a 'goto' for each.`,
    project('let room = script("hall.tease")\ngoto (room)', HALL),
    ["hall"],
  ],
  [
    "a variable after call",
    project('let room = script("hall.tease")\ncall room\nexit', HALL),
    `TSV057 A 'call' starts another file, at its top. ${targetVariable("room", "call")}`,
    project('let room = script("hall.tease")\ncall (room)\nexit', HALL),
    ["hall"],
  ],
  [
    "a function after goto",
    project('function pick { return script("hall.tease") }\ngoto pick', HALL),
    "TSV051 This file has no label 'pick'. 'pick' is a function. To run the function, write its name and parentheses without 'goto', with the values it takes between them. When the function returns, the script goes on after that call. To use a script reference that the function returns as the target, put the call in parentheses, as in 'goto (pick())'.",
    project('function pick { return script("hall.tease") }\ngoto (pick())', HALL),
    ["hall"],
  ],
  [
    "a label that is called",
    project('rest()\nsay "after"\nexit\nlabel rest\nsay "rest"\nexit'),
    "TSV018 Unknown function 'rest'. 'rest' is a label of this file. A 'goto' with only the name of the label, without quotes or parentheses, continues there and does not come back. For a part that comes back, use a function.",
    project('goto rest\nlabel rest\nsay "rest"\nexit'),
    ["rest"],
  ],
];

for (const [name, slip, says, followed, said] of FOLLOWED)
  test(`says what the name is: ${name}`, () => {
    assert.equal(firstError(slip), says);
    assert.deepEqual(playValid(followed).said, said);
  });

const FIRST_ERRORS: readonly (readonly [
  name: string,
  script: ProjectSourceFile[],
  says: string,
])[] = [
  [
    "a new variable with a protected name",
    project("round = 1\nexit"),
    `TSV003 Cannot assign to unknown variable 'round'. 'round' is a protected TeaseScript name, so a new variable needs another name. ${NEW_VARIABLE}`,
  ],
  [
    "a new variable that another file has for itself",
    project("visits = 0\nexit", { "room.tease": 'let visits = 0\nsay "${visits}"\nexit' }),
    `TSV003 Cannot assign to unknown variable 'visits'. ${OTHER_VARIABLE} ${NEW_VARIABLE}`,
  ],
  [
    "a name read before the file declares it, not explained with another file's",
    project('say "${visits}"\nlet visits = 1\nexit', {
      "room.tease": 'let visits = 0\nsay "${visits}"\nexit',
    }),
    "TSV002 Unknown variable 'visits'. 'visits' is declared on line 2, below this line. Only what stands below its declaration knows it.",
  ],
  [
    "a call of a name that a loop of the file declares, not explained with another file's function",
    project("rest()\nfor rest in 1..3 { wait 1 s }\nexit", {
      "room.tease": 'function rest { say "rest" }\nrest()\nexit',
    }),
    "TSV018 Unknown function 'rest'.",
  ],
  [
    "a read of a label of the file, not explained with another file's function",
    project("say rest\nexit\nlabel rest\nexit", {
      "room.tease": 'function rest { say "rest" }\nrest()\nexit',
    }),
    "TSV002 Unknown variable 'rest'. 'rest' is a label of this file. A 'goto' with only the name of the label, without quotes or parentheses, continues there and does not come back. For a part that comes back, use a function.",
  ],
  [
    "a read of a function of another file",
    project("say rest\nexit", { "room.tease": 'function rest { say "rest" }\nrest()\nexit' }),
    "TSV002 Unknown variable 'rest'. 'room.tease' has a function 'rest' of its own, which no other file can call. To call that function here, declare it there as a 'global function' with a name that no other variable, parameter, function or speaker in the project uses. It cannot use the variables and functions that only its own file has.",
  ],
  [
    "a built-in function",
    project("let start = getTime\nexit"),
    "TSV028 'getTime' is a built-in function, not a value, so nothing can hold the function to run later. To run the function at this place and use what it gives, write parentheses directly after its name, with the values it takes between them.",
  ],
  [
    "a command that gives no value",
    project("let page = exportText\nexit"),
    "TSV028 'exportText' is a command, not a value. It gives no value, so it stands on a line of its own.",
  ],
  [
    "a function in a start value, which can call none",
    project("function score { return 3 }\nglobal total = score\nexit"),
    "TSV028 Function 'score' is not a first-class runtime value.",
  ],
  [
    "a label and a function of another file in a start value, which can use neither",
    project("global total = rest\nexit\nlabel rest\nexit", {
      "room.tease": "function rest { return 3 }\nrest()\nexit",
    }),
    "TSV002 Unknown variable 'rest'.",
  ],
  [
    "a parameter after goto in a global function, where no label is offered",
    project("global function leave(place) { goto place }\nexit"),
    `TSV051 This file has no label 'place'. ${targetVariable("place", "goto")}`,
  ],
  [
    "a label called in a global function, which cannot go there",
    project("global function leave { rest() }\nexit\nlabel rest\nexit"),
    "TSV018 Unknown function 'rest'.",
  ],
  [
    "a call of a name that is a label and a variable",
    project("let done = false\ncall done\nexit\nlabel done\nexit"),
    "TSV057 A call only starts a file, at its top, so 'call done' cannot go to label 'done' of this file. Write 'goto done' to continue at the label, which does not come back. For a part that comes back, use a function.",
  ],
  [
    "a call of a label in a global function, which can neither go there nor call a function of the file",
    project("global function leave { call rest }\nexit\nlabel rest\nexit"),
    "TSV057 A global function can run in any file, so it cannot go to label 'rest' of 'main.tease'. A 'goto' to a file starts it at the top and does not come back. For work that comes back, call a global function that returns.",
  ],
  [
    "a bare name as the only tag",
    project('let mood = "bedroom"\nshowImage tagged (mood)\nexit'),
    TAG_IN_VARIABLE,
  ],
  [
    "a bare name as the only part of a search",
    project('let mood = "bedroom"\nlet found = findImages(where: mood)\nexit'),
    TAG_IN_VARIABLE,
  ],
  [
    "a bare name that 'or' joins to another tag, where a list would match other pictures",
    project('let mood = "bedroom"\nshowImage tagged "outdoor" or mood\nexit'),
    TAG_BESIDE,
  ],
  [
    "a bare name before another test, which a list would follow",
    project('let mood = "bedroom"\nshowImage tagged mood, "stars" > 3\nexit'),
    TAG_BESIDE,
  ],
  [
    "a bare name after another test",
    project('let mood = "bedroom"\nshowImage tagged "stars" > 3, mood\nexit'),
    TAG_BESIDE,
  ],
  [
    "a bare name beside an option of a search",
    project('let mood = "bedroom"\nlet found = findImages(where: mood, none: ["blurry"])\nexit'),
    TAG_BESIDE,
  ],
];

for (const [name, script, says] of FIRST_ERRORS)
  test(`the first error of ${name}`, () => {
    assert.equal(firstError(script), says);
  });

test("a use of a name that the file declares, where that is refused, is not sent to the built-in function", () => {
  for (const declaration of [
    "let round = 1",
    "global round = 1",
    "if true { const round = 1 }",
    "timer async 1 s { let round = 1 }",
    "let clock = timer async 1 s { let round = 1 }",
    'let go = askChoice(message: "Go?", true: (timer async 1 s { let round = 1 }).state, false: "No")',
    'let go = askChoice(message: "Go?", true: (timer async 1 s { let on = askChoice(message: "On?", true: "Yes", false: (timer async 1 s { let round = 1 }).state) }).state, false: "No")',
    "for round in 1..3 { wait 1 s }",
    'for round, prize in dict { "a": 1 } { wait 1 s }',
    'for prize, round in dict { "a": 1 } { wait 1 s }',
    "function play(round) { wait 1 s }",
    "function round { wait 1 s }",
    'speaker round { name: "Bo" }',
    "label round",
  ]) {
    const { diagnostics } = compileProject(project(`say round\n${declaration}\nexit`));
    assert.deepEqual(
      diagnostics.flatMap(({ code, message }) => (code === "TSV028" ? [message] : [])),
      ["Builtin 'round' is not a first-class runtime value."],
      declaration,
    );
  }
});
