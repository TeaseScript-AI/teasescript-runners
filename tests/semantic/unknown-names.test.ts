import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../src/compiler.js";
import { likelyName, nearestName } from "../../src/nearest-name.js";
import { misspelledPropertyHint } from "../../src/object-properties.js";
import { skipping } from "../helpers/core-refusals.js";
import { playValid } from "../helpers/runtime/emitted-play.js";

const test = skipping(baseTest, import.meta.url);

/** The files of a project written in one text, each but `main.tease` after a line `-- path`. */
function filesOf(text: string): { path: string; source: string }[] {
  const [main, ...others] = text.split(/^-- /mu);
  return [
    { path: "main.tease", source: main! },
    ...others.map((part) => {
      const end = part.indexOf("\n");
      return { path: part.slice(0, end), source: part.slice(end + 1) };
    }),
  ];
}

function diagnosticsOf(text: string): string[] {
  return compileProject(filesOf(text)).diagnostics.map(({ code, message }) => `${code} ${message}`);
}

const HALL = '\n-- rooms/hall.tease\nsay "hall"\nexit\n';
const ROOT = 'Paths start at the package root, such as "rooms/hall.tease".';

/** A slip, what its first error asks, the script with the name it asks about, and what that script then says. */
const ASKED: readonly (readonly [
  name: string,
  slip: string,
  asks: string,
  meant: string,
  said: string,
])[] = [
  [
    "a label, before how to add one, also beside a variable of exactly the name",
    'let finsih = false\ngoto finsih\nlabel finish\nsay "there"\nexit',
    "TSV051 This file has no label 'finsih'. Did you mean the label 'finish'? 'finsih' is a variable. If it holds the path of a file, write it in 'script', as in 'goto script(path)'. If it holds a script reference, write it in parentheses, as in 'goto (next)'. A label cannot be kept in a variable. To choose between labels, write an 'if' with a 'goto' for each.",
    'let finsih = false\ngoto finish\nlabel finish\nsay "there"\nexit',
    "there",
  ],
  [
    "a label in quotes",
    'goto "again"\nlabel again\nsay "there"\nexit',
    "TSV057 'again' is not a package file path: the path does not name a .tease file. Did you mean the label 'again'? A label is written without quotes.",
    'goto again\nlabel again\nsay "there"\nexit',
    "there",
  ],
  [
    "a file without its folder",
    `goto "hall.tease"${HALL}`,
    "TSV057 The project has no file 'hall.tease'. Did you mean the file 'rooms/hall.tease'?",
    `goto "rooms/hall.tease"${HALL}`,
    "hall",
  ],
  [
    "a file whose name lacks a letter and its extension",
    `goto "rooms/hal"${HALL}`,
    "TSV057 'rooms/hal' is not a package file path: the path does not name a .tease file. Did you mean the file 'rooms/hall.tease'?",
    `goto "rooms/hall.tease"${HALL}`,
    "hall",
  ],
  [
    "a variable in a store, not a function as near",
    'let points = 3\nfunction pont { return 5 }\npoint = pont()\nsay "${points}"\nexit',
    "TSV003 Cannot assign to unknown variable 'point'. Did you mean the variable 'points'? For a new variable, write 'let' before its name once, with a start value after '=', on a line that runs before every use. Each time that line runs, the variable gets its start value again. Declared with 'global' instead, the variable keeps its value. A variable declared with 'let' inside a block or function is known only there.",
    'let points = 3\nfunction pont { return 5 }\npoints = pont()\nsay "${points}"\nexit',
    "5",
  ],
  [
    "a variable of the script before a value of the engine",
    'let nulls = 3\nsay "${nuls}"\nexit',
    "TSV002 Unknown variable 'nuls'. Did you mean the variable 'nulls'?",
    'let nulls = 3\nsay "${nulls}"\nexit',
    "3",
  ],
  [
    "a function read as a variable, which may need values",
    'function greeting(who) { return "Hi ${who}" }\nsay greting\nexit',
    "TSV002 Unknown variable 'greting'. Did you mean the function 'greeting'?",
    'function greeting(who) { return "Hi ${who}" }\nsay greeting("Bo")\nexit',
    "Hi Bo",
  ],
  [
    "a value of the engine",
    'let ready = flase\nsay "${ready}"\nexit',
    "TSV002 Unknown variable 'flase'. Did you mean the value 'false'?",
    'let ready = false\nsay "${ready}"\nexit',
    "false",
  ],
  [
    "a function in a call, not a variable as near",
    'let opnDoors = 1\nfunction openDoor { say "open" }\nopnDoor()\nexit',
    "TSV018 Unknown function 'opnDoor'. Did you mean the function 'openDoor'?",
    'let opnDoors = 1\nfunction openDoor { say "open" }\nopenDoor()\nexit',
    "open",
  ],
  [
    "a function of the engine",
    'say "${rond(2.4)}"\nexit',
    "TSV018 Unknown function 'rond'. Did you mean the function 'round'?",
    'say "${round(2.4)}"\nexit',
    "2",
  ],
  [
    "a speaker, not a variable as near",
    'global speaker mistressVera {\n  displayName: "Vera"\n}\nlet mistresVer = 1\nsay as mistresVera "Hi"\nexit',
    "TSV005 Unknown speaker 'mistresVera'. Did you mean the speaker 'mistressVera'?",
    'global speaker mistressVera {\n  displayName: "Vera"\n}\nlet mistresVer = 1\nsay as mistressVera "Hi"\nexit',
    "Hi",
  ],
  [
    "a speaker's property",
    'global speaker vera {\n  displayName: "Vera"\n  mood: "calm"\n}\nsay vera.mod\nexit',
    "TSV043 Speaker 'vera' has no property 'mod'. Its only custom property is 'mood'. Did you mean 'mood'?",
    'global speaker vera {\n  displayName: "Vera"\n  mood: "calm"\n}\nsay vera.mood\nexit',
    "calm",
  ],
  [
    "a global in a start value",
    'global points = 3\nglobal total = pionts\nsay "${total}"\nexit',
    "TSV002 Unknown variable 'pionts'. Did you mean the variable 'points'?",
    'global points = 3\nglobal total = points\nsay "${total}"\nexit',
    "3",
  ],
];

for (const [name, slip, asks, meant, said] of ASKED)
  test(`asked about: ${name}`, () => {
    assert.equal(diagnosticsOf(slip)[0], asks);
    assert.deepEqual(playValid(filesOf(meant)).said, [said]);
  });

/** Scripts whose first error asks nothing, says more than the name, or asks about what a case above plays. */
const FIRST_ERRORS: readonly (readonly [name: string, script: string, says: string])[] = [
  [
    "a label of a series",
    "label roomA\ngoto roomB",
    "TSV051 This file has no label 'roomB'. Add 'label roomB' in the outer level of the file.",
  ],
  [
    "a file in a folder of a series, with a slip in its name besides",
    'goto "intro/roomB/en/hal.tease"\n-- intro/roomA/en/hall.tease\nsay "A"\nexit\n',
    `TSV057 The project has no file 'intro/roomB/en/hal.tease'. ${ROOT}`,
  ],
  [
    "a file with a slip in its folder and another in its name",
    `goto "room/hal.tease"${HALL}`,
    "TSV057 The project has no file 'room/hal.tease'. Did you mean the file 'rooms/hall.tease'?",
  ],
  [
    "a file as near to one by its folder as to another by its name",
    'goto "room/hall.tease"\n-- rooms/hall.tease\nsay "a"\nexit\n-- room/halls.tease\nsay "b"\nexit\n',
    `TSV057 The project has no file 'room/hall.tease'. ${ROOT}`,
  ],
  [
    "a file nearest to another of its series, not to a stranger further on",
    'goto "level1/hall.tease"\n-- level2/hall.tease\nsay "a"\nexit\n-- levelsX1/hall.tease\nsay "b"\nexit\n',
    `TSV057 The project has no file 'level1/hall.tease'. ${ROOT}`,
  ],
  [
    "a goto near a file that only declares, where it cannot go",
    'goto "helper.tease"\n-- helpers.tease\nglobal function hi { say "Hi" }\n',
    `TSV057 The project has no file 'helper.tease'. ${ROOT}`,
  ],
  [
    "a call near the running file, which it cannot start",
    'call "mian.tease"\nexit',
    `TSV057 The project has no file 'mian.tease'. ${ROOT}`,
  ],
  [
    "a call in a global function, which does not know the running file",
    'go()\nexit\n-- library.tease\nglobal function go { call "mian.tease" }\n',
    `TSV057 The project has no file 'mian.tease'. ${ROOT}`,
  ],
  [
    "a file in script(...), where no label can stand",
    'let next = script("again")\nlabel again\nexit',
    "TSV057 'again' is not a package file path: the path does not name a .tease file.",
  ],
  [
    "a tie, which no name of the engine breaks",
    "let playerA = 1\nlet playerB = 2\nsay playerC\nexit",
    "TSV002 Unknown variable 'playerC'.",
  ],
  [
    "a tie of speakers, which the built-in player does not break",
    'global speaker playerJo {\n  displayName: "Jo"\n}\nglobal speaker playerBo {\n  displayName: "Bo"\n}\nsay as player "Hi"\nsay as playerX "Hi"\nexit',
    "TSV005 Unknown speaker 'playerX'.",
  ],
  [
    "a method spelt right",
    'let names = ["Bo", "Anna"]\nsay sort(names)\nexit',
    "TSV018 Unknown function 'sort'.",
  ],
  [
    "a start value near a variable of the file, which it cannot read",
    'let points = 3\nglobal total = pionts\nsay "${total}"\nexit',
    "TSV002 Unknown variable 'pionts'.",
  ],
  [
    "a start value near a function, which it cannot call",
    'function total { return 3 }\nglobal amount = totl()\nsay "${amount}"\nexit',
    "TSV018 Unknown function 'totl'.",
  ],
  [
    "an earlier name of a function, before what the file has by it",
    'function askAccountChange { say "a" }\nglobal function reset { askAccountChange() }\nreset()\nexit',
    "TSV018 Unknown function 'askAccountChange'. Use 'askProfileChange'.",
  ],
  [
    "a command that gives no value",
    'let page = exportTxt("report")\nexit',
    "TSV018 Unknown function 'exportTxt'. Did you mean the command 'exportText'? It gives no value, so it stands on a line of its own.",
  ],
  [
    "the player profile",
    "say playerProflie.firstName\nexit",
    "TSV002 Unknown variable 'playerProflie'. Did you mean the profile 'playerProfile'? A script reads one of its fields, as in 'playerProfile.firstName'.",
  ],
];

for (const [name, script, says] of FIRST_ERRORS)
  test(`the first error of ${name}`, () => {
    assert.equal(diagnosticsOf(script)[0], says);
  });

const GONE =
  "TSV018 TeaseScript writes a website as a link in a message instead of 'openUrl'. Write ";

const ENCODE =
  "percent-encode what a link cannot hold, for example a '(' or ')' without its pair as '%28' or '%29'.";
const VALUE = ` with your own address. A value goes in the address as '\${name}'. In that value, ${ENCODE}`;
const NOT_HELD = ` with your own address. In it, ${ENCODE}`;

/** An `openUrl` call, the link its one error says to write instead (ADR 0034), and the address that link opens. */
const LINKS: readonly (readonly [call: string, link: string, target: string])[] = [
  ['openUrl("https://a.example/b?c=d")', "https://a.example/b?c=d", "https://a.example/b?c=d"],
  // The options of the form that is gone are no error of their own.
  [
    'openUrl("https://a.example/", buttonText: "Go", alwaysButton: true)',
    "https://a.example/",
    "https://a.example/",
  ],
  ['let shown = openUrl("https://a.example")', "https://a.example", "https://a.example/"],
  ['openUrl("https://a.example/a (b)")', "https://a.example/a (b)", "https://a.example/a%20(b)"],
  [
    'openUrl("https://a.example/guide(2)/intro?search=map%28")',
    "https://a.example/guide(2)/intro?search=map%28",
    "https://a.example/guide(2)/intro?search=map%28",
  ],
  // An address that markup reads otherwise as it is written: its canonical form.
  ['openUrl("https://a.example/b\\\\c")', "https://a.example/b/c", "https://a.example/b/c"],
  // A block string and a join, each in one line.
  ['openUrl("""\nhttps://a.example/c\n""")', "https://a.example/c", "https://a.example/c"],
  [
    'openUrl("https://a.example/a/path/longer/than/a/message/shows/of/a/value/" + "d")',
    "https://a.example/a/path/longer/than/a/message/shows/of/a/value/d",
    "https://a.example/a/path/longer/than/a/message/shows/of/a/value/d",
  ],
  // No address of a website: an example.
  ['openUrl("a.example")', "https://example.com", "https://example.com/"],
  ['openUrl("https://a b.example/")', "https://example.com", "https://example.com/"],
  ["openUrl(42)", "https://example.com", "https://example.com/"],
  ["openUrl()", "https://example.com", "https://example.com/"],
];

test("openUrl gets one error with the link to write, which the message then shows", () => {
  const linkTo = (address: string) => `say "[Open link](${address})"`;
  for (const [call, address] of LINKS)
    assert.deepEqual(diagnosticsOf(`${call}\nexit`), [`${GONE}'${linkTo(address)}'.`], call);
  // An address that no link keeps exactly: an example, and words.
  for (const address of ["guide(2)/intro?search=map(", "b)", "b\\\\)", "?q=a\\\\b"])
    assert.deepEqual(
      diagnosticsOf(`openUrl("https://a.example/${address}")\nexit`),
      [`${GONE}'${linkTo("https://example.com")}'${NOT_HELD}`],
      address,
    );
  // An address with a value in it: an example, and words.
  for (const address of [
    "name",
    "[name][0]",
    '"https://a.example/${name}"',
    '"https://a.example/" + name',
    '"https://a.example/" + (name otherwise "index")',
  ])
    assert.deepEqual(
      diagnosticsOf(`let name = "x"\nopenUrl(${address})\nexit`),
      [`${GONE}'${linkTo("https://example.com")}'${VALUE}`],
      address,
    );
  for (const [address, target] of new Map(LINKS.map(([, address, target]) => [address, target]))) {
    const { events } = playValid(filesOf(`${linkTo(address)}\nexit`));
    const said = events.flatMap((event) => (event.kind === "say" ? [event.content] : []));
    const span = { kind: "link", target, start: 0, end: 9, depth: 0 };
    const line = { text: "Open link", spans: [span], ending: "" };
    const blocks = [{ kind: "paragraph", lines: [line] }];
    assert.deepEqual(said, [{ kind: "messageMarkup", blocks, visibleText: "Open link" }], address);
  }
});

test("a script that declares a function openUrl calls it", () => {
  for (const kind of ["", "global "])
    assert.deepEqual(
      playValid(
        filesOf(
          `${kind}function openUrl(url) {\n  say url\n}\nopenUrl("https://a.example/")\nexit`,
        ),
      ).said,
      ["https://a.example/"],
    );
  assert.match(
    diagnosticsOf(
      'openUrl("a")\nexit\n-- room.tease\nfunction openUrl(url) {\n  say url\n}\nend',
    )[0]!,
    /^TSV018 Unknown function 'openUrl'\. 'room\.tease' has a function 'openUrl' of its own/u,
  );
  assert.match(
    diagnosticsOf('function openURL(url) {\n  say url\n}\nopenUrl("https://a.example/")\nexit')[0]!,
    /'say "\[Open link\]\(https:\/\/a\.example\/\)"'\. Did you mean the function 'openURL'\?$/u,
  );
});

test("a method of a timer spelt right is no slip for a function of the host", () => {
  const source = 'let clock = timer async 1 s { say "a" }\nstop(clock)\nstpe(3)\nexit';
  const { diagnostics } = compileProject([{ path: "main.tease", source }], { builtins: ["step"] });
  assert.deepEqual(
    diagnostics.map(({ message }) => message),
    ["Unknown function 'stop'.", "Unknown function 'stpe'. Did you mean the function 'step'?"],
  );
});

test("a name declared after a first question is asked about too", () => {
  assert.deepEqual(diagnosticsOf("say pionts\nlet points = 3\nsay pionts\nexit"), [
    "TSV002 Unknown variable 'pionts'.",
    "TSV002 Unknown variable 'pionts'. Did you mean the variable 'points'?",
  ]);
});

test("a name is near by its slips, for its length, and never beside another as near", () => {
  const cases: readonly [
    name: string,
    known: readonly string[],
    near: string | null | undefined,
  ][] = [
    ["nmae", ["name"], "name"],
    ["HP", ["hp"], "hp"],
    ["hb", ["hp"], undefined],
    ["pints", ["points"], "points"],
    ["pits", ["points"], undefined],
    ["punishmnt", ["punishments"], "punishments"],
    ["roms", ["rooms", "roams"], null],
    ["roms", ["rooms", "rooms"], "rooms"],
    ["kitchem", ["kitchen"], "kitchen"],
    ["bedrom2", ["bedroom1", "bedroom2"], "bedroom2"],
    ["photo-1-03", ["photos-1-03"], "photos-1-03"],
    ["bedrom3", ["bedroom1"], null],
    ["day12", ["day1"], null],
    ["kitchen2", ["kitchen", "kichens2"], null],
    ["kichen2", ["kitchen2", "kichen3"], null],
    ["part_b", ["part_a"], null],
    ["teamBScore", ["teamAScore"], null],
    ["rooma", ["roomA"], "roomA"],
  ];
  assert.deepEqual(
    cases.map(([name, known]) => [name, known, nearestName(name, known)]),
    cases,
  );
  assert.deepEqual(
    cases.map(([name, known]) => likelyName(name, known)),
    cases.map(([, , near]) => near ?? null),
  );
});

test("a property's hint also finds a short name, but none of two letters", () => {
  assert.equal(misspelledPropertyHint("mod", ["mood", "level"]), " Did you mean 'mood'?");
  assert.equal(misspelledPropertyHint("hght", ["height", "width"]), " Did you mean 'height'?");
  assert.equal(misspelledPropertyHint("card3", ["card1", "card2"]), "");
  assert.equal(misspelledPropertyHint("xp", ["hp"]), "");
});
