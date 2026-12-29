import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../src/compiler.js";
import { playContinued, playValid } from "../helpers/runtime/emitted-play.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The terms of V30 §37 in the order of its three tables, with their male and female defaults.
const TERMS = [
  ["maleFemale", "male", "female"],
  ["manWoman", "man", "woman"],
  ["boyGirl", "boy", "girl"],
  ["heShe", "he", "she"],
  ["himHer", "him", "her"],
  ["hisHer", "his", "her"],
  ["himselfHerself", "himself", "herself"],
  ["penisVagina", "penis", "vagina"],
  ["cockPussy", "cock", "pussy"],
  ["penisClitoris", "penis", "clitoris"],
  ["cockClit", "cock", "clit"],
  ["glansClitoris", "glans", "clitoris"],
  ["ballsLabia", "balls", "labia"],
  ["scrotumVulva", "scrotum", "vulva"],
  ["foreskinClitoralHood", "foreskin", "clitoral hood"],
  ["chestBreasts", "chest", "breasts"],
  ["nippleBreast", "nipple", "breast"],
  ["hardWet", "hard", "wet"],
  ["strokeRub", "stroke", "rub"],
  ["strokingRubbing", "stroking", "rubbing"],
  ["wankRub", "wank", "rub"],
  ["wankingRubbing", "wanking", "rubbing"],
  ["strokedRubbed", "stroked", "rubbed"],
  ["wankedRubbed", "wanked", "rubbed"],
  ["strokerMasturbator", "stroker", "masturbator"],
] as const;

function mismatches(source: string): [string, string, string][] {
  return compileSource(source).diagnostics.map((diagnostic) => [
    diagnostic.code,
    diagnostic.message,
    source.slice(diagnostic.span.start.offset, diagnostic.span.end.offset),
  ]);
}

test("a speaker gets the defaults its gender supplies, and explicit terms win (V30 §37)", async () => {
  const all = TERMS.map(([term]) => `\${vera.${term}}`).join("|");
  for (const [gender, column] of [
    ["male", 1],
    ["female", 2],
  ] as const) {
    const result = playValid(
      `speaker vera {\n    displayName: "Vera"\n    gender: "${gender}"\n}\nsay "${all}"\nexit`,
    );
    assert.equal(result.failure, null);
    assert.deepEqual(result.said, [TERMS.map((term) => term[column]).join("|")], gender);
  }
  // Nonbinary gives only the pronouns a word (ADR 0035), live and restored.
  const nonbinary = await playContinued(
    'speaker vera {\n    gender: "nonbinary"\n}\nwait 1 ms\nsay "${vera.heShe} ${vera.himHer} ${vera.hisHer} ${vera.himselfHerself}"\nexit',
  );
  assert.deepEqual(nonbinary.said, ["they them their themself"]);
  // Changing the gender changes only the terms that were not set; a term set in the declaration or later wins.
  const source = [
    "speaker vera {",
    '    displayName: "Vera"',
    '    gender: "female"',
    '    heShe: "they"',
    "}",
    'say "${vera.heShe} ${vera.himHer} ${vera.cockClit}"',
    'vera.gender = "male"',
    'vera.cockClit = "clit"',
    'say "${vera.heShe} ${vera.himHer} ${vera.cockClit}"',
    'say as vera "${speaker.boyGirl}"',
    "exit",
  ].join("\n");
  const played = playValid(source);
  assert.equal(played.status, "halted");
  assert.deepEqual(played.said, ["they her clit", "they him clit", "boy"]);
  // The state holds only what the script set: a default is read from the gender.
  assert.deepEqual(
    played.session.inspectState().state.speakers[0]!.properties.map((property) => property.name),
    ["displayName", "gender", "heShe", "cockClit"],
  );
});

test("a receiver on a speaker's property is read where its path leads after its argument changed the speaker", async () => {
  // V30 §5: the receiver of `replace` is read after its argument changes the speaker, as a term through `gender` or a
  // title through the other one; a term the new gender gives none of is the missing property then. The receiver comes
  // through the speaker's name, an alias, `speaker` in a message, or a function result; the play is restored from its
  // save and forked at every stop, also while the function waits.
  const female = 'gender: "female"';
  for (const [declaration, change, message, said] of [
    [female, 'vera.gender = "other"', 'say vera.heShe.replace("s", suffix())', "TSR017"],
    [female, 'vera.gender = "male"', 'say vera.heShe.replace("s", suffix())', "he"],
    [female, 'vera.gender = "male"', 'say current.himHer.replace("h", suffix())', "!im"],
    [
      female,
      'vera.gender = "other"',
      'say as vera "${speaker.heShe.replace("s", suffix())}"',
      "TSR017",
    ],
    [female, 'vera.gender = "other"', 'say selected().heShe.replace("s", suffix())', "TSR017"],
    ['shortTitle: "Miss"', 'vera.shortTitle = "Ms"', 'say vera.title.replace("M", suffix())', "!s"],
    ['title: "Miss"', 'vera.title = "Ms"', 'say current.shortTitle.replace("M", suffix())', "!s"],
    [
      'shortTitle: "Miss"',
      'vera.shortTitle = "Ms"',
      'say as vera "${speaker.title.replace("M", suffix())}"',
      "!s",
    ],
    [
      'firstName: "Vera"',
      'selected().firstName = "Xena"',
      'say as vera "${speaker.firstName.replace("V", suffix())}"',
      "Xena",
    ],
  ] as const) {
    const source = [
      `speaker vera {\n    displayName: "Vera"\n    ${declaration}\n}`,
      "let current = vera",
      "function selected {\n    return vera\n}",
      `function suffix {\n    ${change}\n    wait 1 ms\n    return "!"\n}`,
      message,
      "exit",
    ].join("\n");
    const fails = said === "TSR017";
    const played = await playContinued(source, { ending: fails ? "failed" : "halted" });
    if (fails) assert.equal(played.failure?.code, said, source);
    else assert.deepEqual(played.said, [said], source);
  }
  // A speaker that another speaker's property holds, reached through a function result, stays the speaker the path goes
  // on from when that property changes.
  for (const terms of ["", '\n    heShe: "she"']) {
    const source = [
      `speaker anna {\n    displayName: "Anna"\n    gender: "female"${terms}\n}`,
      `speaker ben {\n    displayName: "Ben"\n    gender: "other"${terms === "" ? "" : '\n    heShe: "he"'}\n}`,
      'speaker vera {\n    displayName: "Vera"\n    friend: anna\n}',
      "function selected {\n    return vera\n}",
      'function change {\n    vera.friend = ben\n    wait 1 ms\n    return "!"\n}',
      'say selected().friend.heShe.replace("s", change())',
      "exit",
    ].join("\n");
    assert.deepEqual((await playContinued(source)).said, ["!he"], source);
  }
});

test("a term that a speaker's gender gives no word is an error, or stops the Tease where a run decides (V30 §37)", () => {
  // Nonbinary gives only the pronouns a word (ADR 0035).
  const pronouns = ["heShe", "himHer", "hisHer", "himselfHerself"];
  const others = TERMS.map(([term]) => term).filter((term) => !pronouns.includes(term));
  const reads = TERMS.map(([term]) => `say vera.${term}\n`).join("");
  assert.deepEqual(
    mismatches(`speaker vera {\n    gender: "nonbinary"\n}\n${reads}exit`),
    others.map((term) => [
      "TSV043",
      `Speaker 'vera' has no '${term}' here: only a gender of "male" or "female" gives one, and 'vera' has neither at this line. Assign 'vera.${term}' before this line.`,
      term,
    ]),
  );
  assert.deepEqual(mismatches('speaker vera {}\nvera.gender = "robot"\nsay vera.heShe\nexit'), [
    [
      "TSV043",
      "Speaker 'vera' has no 'heShe' here: only a gender of \"male\", \"female\", or \"nonbinary\" gives one, and 'vera' has none of them at this line. Assign 'vera.heShe' before this line.",
      "heShe",
    ],
  ]);
  // In a default, where only one of the calls that take it comes after that gender, in either order of the source.
  for (const calls of [
    'if load("k", default: false) { praise() }\nvera.gender = "nonbinary"\npraise(times: 2)',
    'if load("k", default: false) {\nvera.gender = "nonbinary"\npraise()\n} else { praise(times: 2) }',
  ])
    assert.deepEqual(
      mismatches(
        `global speaker vera { displayName: "Vera" }\nfunction praise(word: string = vera.boyGirl, times: integer = 1) { say "\${word} \${times}" }\n${calls}\nexit`,
      ),
      [
        [
          "TSV043",
          "Speaker 'vera' has no 'boyGirl' here: only a gender of \"male\" or \"female\" gives one, and 'vera' has neither at this line. Assign 'vera.boyGirl' before this line.",
          "boyGirl",
        ],
      ],
      calls,
    );
  // After another gender the run decides: the pronouns need no warning, the other terms get one.
  const changed = (gender: string) =>
    `speaker vera {\n    gender: "female"\n}\nvera.gender = "${gender}"\n`;
  for (const [source, said, term, gender, giving] of [
    [
      `${changed("nonbinary")}say vera.heShe\nsay vera.boyGirl\nexit`,
      ["they"],
      "boyGirl",
      "nonbinary",
      '"male" and "female"',
    ],
    [
      `${changed("woman")}say vera.heShe\nexit`,
      [],
      "heShe",
      "woman",
      '"male", "female", and "nonbinary"',
    ],
  ] as const) {
    const result = playValid(source, { warnings: ["TSV043"] });
    assert.deepEqual(result.said, said);
    assert.equal(result.failure?.code, "TSR017");
    assert.equal(
      result.failure.message,
      `Speaker 'vera' has no '${term}': its gender is "${gender}", and only the genders ${giving} give '${term}' a word. When this line reads '${term}', 'vera' needs one of these genders or a '${term}' of its own.`,
    );
  }
  // After a copy of the player profile too: the copy takes explicit terms and the gender that supplies defaults.
  assert.deepEqual(
    compileSource(
      'player.copyFrom(playerProfile)\nsay player.heShe\nplayer.gender = askChoice "male", "other"\nsay player.heShe\nexit',
    ).diagnostics.map(({ code, span }) => [code, span.start.line]),
    [["TSV043", 3]],
  );
});

test("a nonbinary player and player profile are they, live and restored (ADR 0035)", async () => {
  const played = await playContinued(
    [
      'player.gender = "nonbinary"',
      "wait 1 ms",
      "say player.heShe",
      'player.gender = "male"',
      "player.copyFrom(playerProfile)",
      "wait 1 ms",
      'say "${player.himHer} ${playerProfile.hisHer}"',
      "exit",
    ].join("\n"),
    { playerProfile: { gender: "nonbinary" } },
  );
  assert.deepEqual(played.said, ["they", "them their"]);
});

test("a copy of the player profile takes away a term given before it (V30 §37)", () => {
  const given = 'player.heShe = "xe"\n';
  const copy = "player.copyFrom(playerProfile)\n";
  const other = 'player.gender = "robot"\n';
  const read = "say player.heShe, instant\n";
  const maybe = `if load("copy", default: false) { ${copy.trim()} }\n`;
  for (const [source, warned] of [
    [`${given}${copy}${other}${read}`, true],
    [`${given}${maybe}${other}${read}`, true],
    // (on every way to the read the term is given again)
    [`${copy}${given}${other}${read}`, false],
    [`${given}if load("copy", default: false) {\n${copy}${given}}\n${other}${read}`, false],
    // In a function, before a block that was created earlier runs, and in a block that interrupts.
    [
      `function give {\n${given}return 1\n}\nfunction reset(n = give()) { ${copy.trim()} }\nreset()\n${other}${read}`,
      true,
    ],
    [`function reset { ${copy.trim()} }\n${given}reset()\n${other}${read}`, true],
    [`${given}timer async 1 s { ${read.trim()} }\n${copy}${other}wait 2 s\n`, true],
    [`timer async 1 s { ${copy.trim()} }\n${given}wait 2 s\n${other}${read}`, true],
    [`${given}timer async 1 s { ${read.trim()} }\n${other}wait 2 s\n`, false],
  ] as const)
    assert.deepEqual(
      mismatches(`${source}exit`).map(([code, , place]) => [code, place]),
      warned ? [["TSV043", "player.heShe"]] : [],
      source,
    );
});

test("reading a field, term, or name list that no declaration or assignment gives a speaker is a compile error", () => {
  // Through the speaker's name, also by a compound assignment, an index, a method, and as `speaker` where `as` names it.
  assert.deepEqual(
    mismatches(
      [
        "speaker vera {",
        '    displayName: "Vera"',
        "}",
        "say vera.petNames",
        "say vera.lastName",
        "say vera.heShe",
        "say vera.color",
        'vera.title += "!"',
        'vera.lovingNames[0] = "dear"',
        'vera.degradingNames.add("toy")',
        'say as vera "${speaker.boyGirl}"',
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV043",
        "Speaker 'vera' has no 'petNames': no declaration or assignment gives it one. Give 'petNames' a start value in the 'global speaker vera' block, or assign it before this line.",
        "petNames",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'lastName': no declaration or assignment gives it one. Give 'lastName' a start value in the 'global speaker vera' block, or assign it before this line.",
        "lastName",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'heShe': no declaration or assignment gives it 'heShe' or 'gender'. Give it a gender, as in 'global speaker vera { gender: \"female\" }', or assign 'vera.heShe' before this line.",
        "heShe",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'color': no declaration or assignment gives it one. Give 'color' a start value in the 'global speaker vera' block, or assign it before this line.",
        "color",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'title': no declaration or assignment gives it 'title' or 'shortTitle'. Give 'title' a start value in the 'global speaker vera' block, or assign it before this line.",
        "title",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'lovingNames': no declaration or assignment gives it one. Give 'lovingNames' a start value in the 'global speaker vera' block, or assign it before this line.",
        "lovingNames",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'degradingNames': no declaration or assignment gives it one. Give 'degradingNames' a start value in the 'global speaker vera' block, or assign it before this line.",
        "degradingNames",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no 'boyGirl': no declaration or assignment gives it 'boyGirl' or 'gender'. Give it a gender, as in 'global speaker vera { gender: \"female\" }', or assign 'vera.boyGirl' before this line.",
        "boyGirl",
      ],
    ],
  );
  // Through a speaker the compiler cannot tell apart: an alias, a parameter, or the default speaker, when no speaker
  // gets the field; one that another speaker gets is checked when the script runs.
  const none =
    "No speaker has 'lastName': no declaration or assignment gives a speaker one. Give 'lastName' a start value in a 'global speaker' block, or assign it before this line.";
  assert.deepEqual(
    mismatches(
      [
        'speaker vera {\n    displayName: "Vera"\n}',
        "speaker vera",
        "function show(s: speaker) {",
        "    say s.lastName",
        "}",
        "show(vera)",
        "let current = vera",
        "say current.lastName",
        'say "${speaker.lastName}"',
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV043", none, "lastName"],
      ["TSV043", none, "lastName"],
      ["TSV043", none, "lastName"],
    ],
  );
  const other = playValid(
    'speaker vera {\n    displayName: "Vera"\n}\nspeaker anna {\n    lastName: "Gray"\n}\nlet current = vera\nsay current.lastName\nexit',
  );
  assert.equal(other.failure?.code, "TSR017");
});

test("a field that some declaration or store may give a speaker compiles, also through its sources", () => {
  // `shortTitle` gives `title`, `gender` gives a term, a part of the name gives `displayName`, and stores through the
  // name, an alias, or a parameter give the field; the runtime reads them.
  const result = playValid(
    [
      "speaker vera {",
      '    shortTitle: "Miss"',
      '    gender: "female"',
      '    displayName: "Vera"',
      "}",
      'speaker anna {\n    firstName: "Anna"\n}',
      "function later(s: speaker) {",
      '    s.alias = "pet"',
      "}",
      "let current = vera",
      'current.lastName = "Black"',
      'vera.petNames = ["dear"]',
      "later(vera)",
      'say "${vera.title} ${vera.heShe} ${vera.lastName} ${vera.alias} ${vera.petNames} ${vera.displayName}"',
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(result.said, ["Miss she Black pet dear Vera"]);
  // A part of the name lets a read of `displayName` compile, whether or not the read joins the parts.
  assert.deepEqual(
    mismatches('speaker anna {\n    firstName: "Anna"\n}\nsay anna.displayName\nexit'),
    [],
  );
});

test("a speaker without a displayName of its own reads the name its messages show (V30 §37)", () => {
  // Its non-empty title, else shortTitle, then firstName and lastName, joined by spaces: read through the speaker's name,
  // a parameter, and `speaker` in its own message, which shows the same name. A store into a field changes it, and a
  // displayName of its own replaces it.
  const result = playValid(
    [
      'speaker vera {\n    title: "Mistress"\n    firstName: "Vera"\n}',
      'speaker anna {\n    shortTitle: "Miss"\n    firstName: ""\n    lastName: "Gray"\n}',
      "function name(s: speaker) {\n    return s.displayName\n}",
      "say vera.displayName",
      "say name(anna)",
      'say as vera "${speaker.displayName}"',
      'vera.lastName = "Black"',
      "say vera.displayName",
      'vera.displayName = "V"',
      "say vera.displayName",
      "exit",
    ].join("\n"),
    // (a parameter's speaker is known only when the script runs)
    { warnings: ["TSV043"] },
  );
  assert.deepEqual(result.said, [
    "Mistress Vera",
    "Miss Gray",
    "Mistress Vera",
    "Mistress Vera Black",
    "V",
  ]);
  assert.deepEqual(
    result.events.flatMap((event) =>
      event.kind === "say" && event.speaker !== null ? [event.speaker.displayName] : [],
    ),
    ["Mistress Vera"],
  );
  // A speaker that only some paths give a field is checked when the script reads the name.
  const unnamed = playValid(
    'speaker vera {\n    color: "red"\n}\nspeaker anna {\n    firstName: "Anna"\n}\nlet current = anna\nsay current.displayName\nif load("vera", default: true) { current = vera }\nsay current.displayName\nexit',
    { warnings: ["TSV043"] },
  );
  assert.deepEqual(unnamed.said, ["Anna"]);
  assert.equal(unnamed.failure?.message, "Speaker 'vera' has no property 'displayName'.");
});

test("a receiver on a speaker's displayName reads the name its fields give after its argument changed one", async () => {
  // V30 §5: the receiver of `replace` is read after its argument changes a name field, also one the speaker did not
  // have; the play is restored from its save and forked at every stop, also while the function waits.
  for (const [declaration, change, replaced, renamed] of [
    ['firstName: "Vera"', 'vera.firstName = "Xena"', "Xena", "Xena"],
    ['shortTitle: "Vera"', 'current.shortTitle = "Xena"', "Xena", "Xena"],
    ['lastName: "Vera"', 'vera.title = "Xena"', "Xena !era", "Xena Vera"],
  ] as const) {
    const source = [
      `speaker vera {\n    ${declaration}\n}`,
      "let current = vera",
      `function suffix {\n    ${change}\n    wait 1 ms\n    return "!"\n}`,
      'say vera.displayName.replace("V", suffix())',
      "say vera.displayName",
      "exit",
    ].join("\n");
    assert.deepEqual((await playContinued(source)).said, [replaced, renamed], source);
  }
});
