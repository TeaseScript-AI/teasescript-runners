// A type decided by the first value: a variable that starts as null, an empty list or set, an object's and a speaker's
// properties.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import {
  mismatches,
  codes,
  sayTexts,
  stated,
  worded,
} from "../../helpers/type-core/type-enforcement-setup.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

test("a variable that starts as null takes the type of its first non-null value and names both places", () => {
  assert.deepEqual(worded('let best = null\nbest = "Ada"\nbest = null\nbest = 5\nexit'), [
    [
      "error",
      "TSV041",
      "'best', declared on line 1, holds text (string) or null since line 2, so it cannot take a whole number (integer). To show '5' as text, write '\"${5}\"'. To allow both, declare 'best' as 'let best: string | integer | null = null'.",
      "5",
    ],
  ]);
  // A value the compiler cannot know decides nothing; the first known value does. The load is checked when it runs.
  assert.deepEqual(
    stated('let best = null\nbest = load "be" + "st", default: null\nbest = 2\nbest = "x"\nexit'),
    [
      ["warning", "TSV041", 'load "be" + "st", default: null'],
      ["error", "TSV041", '"x"'],
    ],
  );
  // The first value in source order decides, also when it is assigned inside a function (ADR 0021 rule 1.6).
  assert.deepEqual(stated('let best = null\nfunction keep {\n    best = 5\n}\nbest = "x"\nexit'), [
    ["error", "TSV041", '"x"'],
  ]);
  // A read before that value in source order, here of an element in a function body, sees the decided type too.
  assert.deepEqual(
    sayTexts(
      'let marks = [null]\nfunction doubled {\n    let mark = marks[0]\n    if mark != null {\n        return mark * 2\n    }\n    return 0\n}\nsay "${doubled()}"\nmarks[0] = 4\nsay "${doubled()}"\nexit',
    ),
    ["0", "8"],
  );
  // The same store decides it, so a later store of another type is reported as without the read.
  const conflicting = (read: string) =>
    worded(`let box = { best: null }\n${read}\nbox.best = 5\nbox.best = "a"\nexit`);
  assert.deepEqual(conflicting("let seen = box.best"), [
    [
      "error",
      "TSV041",
      "'box.best' holds a whole number (integer) or null since line 3, so it cannot take text (string). Use a separate property for a value of another type.",
      '"a"',
    ],
  ]);
  assert.deepEqual(conflicting("let seen = 0"), conflicting("let seen = box.best"));
  // A value from outside the script decides nothing: a read before it is not narrowed to null, and a known place checks
  // it when the store runs.
  const unknownStore = (argument: string) =>
    `let box = { t: null }\nfunction setT(t) {\n    box.t = t\n}\nfunction show {\n    let v = box.t\n    let o = 0\n    if v != null {\n        o = v\n    }\n    say "\${o}"\n}\nshow()\nsetT(${argument})\nshow()\nexit`;
  assert.deepEqual(sayTexts(unknownStore("5")), ["0", "5"]);
  assert.equal(
    // #6398: the say warns again about the value the store checks.
    playValid(unknownStore("level"), { globals: { level: "high" }, warnings: ["TSV041", "TSV042"] })
      .failure?.code,
    "TSR058",
  );
  // Also when the value replaces the whole object, or arrives through a function's result, alone or joined with a
  // known value.
  for (const [store, read] of [
    ["box = t", "box.t"],
    ["box.t = t", "get()"],
    ["box.t = t", "known(true)"],
    ["box.t = t", "[box.t, 9][0]"],
  ] as const) {
    const argument = store === "box = t" ? "{ t: 5 }" : "5";
    assert.deepEqual(sayTexts(throughResult(store, read, argument)), ["0", "5"], read);
  }
  for (const read of ["get()", "known(true)"])
    assert.equal(
      playValid(throughResult("box.t = t", read, "level"), {
        globals: { level: "high" },
        warnings: ["TSV078", "TSV041"],
      }).failure?.code,
      "TSR058",
      read,
    );
});

const throughResult = (store: string, read: string, argument: string) =>
  `let box = { t: null }\nfunction setT(t) {\n    ${store}\n}\nfunction get {\n    return box.t\n}\nfunction known(flag) {\n    if flag {\n        return box.t\n    }\n    return 9\n}\nfunction show {\n    let v = ${read}\n    let o: integer = 0\n    if v != null {\n        o = v\n    }\n    say o\n}\nshow()\nsetT(${argument})\nshow()\nexit`;

test("an unknown value that replaces the whole object is checked at the store", () => {
  assert.equal(
    playValid(throughResult("box = t", "box.t", '{ t: "high" }')).failure?.code,
    "TSR058",
  );
});

test("an unknown value joined with a known one is checked at the store", () => {
  // (`level` comes from outside: `setT("high")` would type `t` as text, V30 §11, and the literal would mix kinds)
  assert.equal(
    playValid(throughResult("box.t = t", "[box.t, 9][0]", "level"), {
      globals: { level: "high" },
      warnings: ["TSV078", "TSV041"],
    }).failure?.code,
    "TSR058",
  );
});

test("a store of a place that still holds only null decides nothing, so the first other store decides (V30 §12)", () => {
  assert.deepEqual(
    codes(
      'let o = { a: null, b: null, c: null }\nlet first = o.a\no.a = o.b\no.b = o.c\no.c = 5\no.a = "x"\nexit',
    ),
    [],
  );
});

test("a decided part brings what later stores widen in it, also for a copy taken before", () => {
  // #6639: the copy is read in a function a later call runs again, so the read still gets a warning.
  assert.deepEqual(
    stated(
      "let a = []\nfunction f {\n    let b = a\n    if b.length > 0 {\n        let k: integer = b[0].n\n        say k\n    }\n}\nf()\na.add({ n: 1 })\na[0].n = 0.5\nf()\nexit",
    ),
    [["warning", "TSV041", "b[0].n"]],
  );
});

// A first value that still leaves a part undecided, such as a property that only took null, decides the place for an
// earlier read too, in either call order: also after a value the compiler cannot know, and for a copy of another
// variable. #6511: the null check around the uses still warns that the variable may be null.
test("a first value that leaves a property undecided decides it for an earlier null check", () => {
  const profile = (calls: string) =>
    `let profile = null\nfunction stats {\n    if profile != null {\n        profile.images = []\n        let images = profile.images\n        if images != null {\n            say "\${images.length}"\n        }\n    }\n}\nfunction create {\n    profile = { images: null }\n}\n${calls}\nexit`;
  for (const calls of ["stats()\ncreate()\nstats()", "create()\nstats()"]) {
    const { failure, said } = playValid(profile(calls), { warnings: ["TSV043", "TSV043"] });
    assert.deepEqual([failure, said], [null, ["0"]], calls);
  }
  const loaded = (calls: string) =>
    `let id = load "id", default: ""\nlet me = null\nfunction stats {\n    me = load "p-\${id}", default: null\n    if me != null {\n        me.images = []\n        let images = me.images\n    }\n}\nfunction create {\n    let map = { images: null, name: null }\n    me = map\n}\n${calls}\nexit`;
  // The load's own warnings are for outside data; the two 'may be null' warnings are #6511's.
  for (const calls of ["stats()\ncreate()", "create()\nstats()"])
    assert.deepEqual(
      stated(loaded(calls)),
      [
        ["warning", "TSV041", 'load "p-${id}", default: null'],
        ["warning", "TSV043", "me.images"],
        ["warning", "TSV043", "me.images"],
        ["warning", "TSV043", "me.images"],
        ["warning", "TSV043", "me.images"],
      ],
      calls,
    );
});

test("a place that holds itself is never decided further, also through another place, so the check ends", () => {
  assert.deepEqual(
    codes(
      "let a = []\na.add(a)\nlet b = { n: null }\nlet c = b.n\nb.n = b\nlet p = []\nlet q = []\nlet x = p\nlet y = q\np.add(q)\nq.add(p)\nexit",
    ),
    [],
  );
});

test("an empty list or set takes its element type from the first element, and null elements make it optional", () => {
  assert.deepEqual(mismatches('let items = []\nitems.add(1)\nitems.add("x")\nexit'), [
    [
      "TSV041",
      "'items', declared on line 1, holds whole numbers (integer[]) since line 2, so it cannot contain text (string). To allow both, declare it as 'let items: (integer | string)[] = []'.",
      '"x"',
    ],
  ]);
  assert.deepEqual(codes('let items = []\nitems = ["a"]\nitems[0] = 2\nexit'), [["TSV041", "2"]]);
  assert.deepEqual(codes('let tags = set[]\ntags.add("a")\ntags.add(true)\nexit'), [
    ["TSV041", "true"],
  ]);
  assert.deepEqual(codes('let marks = [null, 1]\nmarks.add(null)\nmarks.add("x")\nexit'), [
    ["TSV041", '"x"'],
  ]);
  assert.deepEqual(
    codes("let marks = [null]\nmarks.add(1)\nmarks.add(null)\nmarks.add(true)\nexit"),
    [["TSV041", "true"]],
  );
});

test("an add of a nested list checks its element type", () => {
  assert.deepEqual(codes("let groups = [[], [1]]\ngroups.add([2])\ngroups.add([true])\nexit"), [
    ["TSV041", "true"],
  ]);
});

test("object properties keep their first type and assignments cannot add missing properties", () => {
  // #6410: the color message also infers a type from a failed store.
  assert.deepEqual(
    mismatches(
      'let door = { locked: true }\ndoor.locked = "yes"\ndoor.color = "red"\ndoor.color = 5\nexit',
    ),
    [
      [
        "TSV043",
        "This object has no property 'color', so 'door.color' on line 3 cannot set 'color'. Its only property is 'locked'. Add 'color' to this object.",
        "{ locked: true }",
      ],
      [
        "TSV043",
        "This object has no property 'color', so 'door.color' on line 4 cannot set 'color'. Its only property is 'locked'. Add 'color' to this object.",
        "{ locked: true }",
      ],
      [
        "TSV041",
        "'door.locked' holds true or false (boolean) since line 1, so it cannot take text (string). Use a separate property for a value of another type.",
        '"yes"',
      ],
      [
        "TSV041",
        "'door.color' holds text (string) since line 3, so it cannot take a whole number (integer). To show '5' as text, write '\"${5}\"'.",
        "5",
      ],
    ],
  );
  assert.deepEqual(codes('let door = { owner: null }\ndoor.owner = "Ada"\ndoor.owner = 3\nexit'), [
    ["TSV041", "3"],
  ]);
  assert.deepEqual(
    worded('let door = { owner: null }\ndoor.owner = [null, 1][0]\ndoor.owner = "Ada"\nexit').map(
      ([severity, code, message]) => [severity, code, message],
    ),
    [
      [
        "error",
        "TSV041",
        "'door.owner' holds a whole number (integer) or null since line 2, so it cannot take text (string). Use a separate property for a value of another type.",
      ],
    ],
  );
  assert.deepEqual(codes('let door = { locked: true }\ndoor = { locked: "no", open: 1 }\nexit'), [
    ["TSV041", '"no"'],
  ]);
  assert.deepEqual(
    mismatches('let kept = []\nkept.add({ name: "Ada" })\nkept.add({ name: 1 })\nexit')[0]?.[1],
    "'name' of an element of 'kept' holds text (string) since line 2, so it cannot take a whole number (integer). Use a separate property for a value of another type.",
  );
  assert.deepEqual(
    mismatches(
      'let kept = [{ name: "Ada" }]\nlet other = { name: 1 }\nkept.add(other)\nexit',
    )[0]?.[1],
    "'name' of an element of 'kept' holds text (string) since line 1, so it cannot take a whole number (integer). Use a separate property for a value of another type.",
  );
});

test("a list in an object property keeps its element type", () => {
  assert.deepEqual(codes('let door = { keys: [1] }\ndoor.keys.add("x")\nexit'), [
    ["TSV041", '"x"'],
  ]);
});

test("stores of a missing property on an object and its copy are each a compile error (V30 §15)", () => {
  assert.deepEqual(stated('let a = { x: 1 }\nlet b = a\nb.y = "b"\na.y = 2\nexit'), [
    ["error", "TSV043", "{ x: 1 }"],
    ["error", "TSV043", "{ x: 1 }"],
  ]);
});

test("a speaker's custom property keeps the type of its first value (V30 §37)", () => {
  assert.deepEqual(
    mismatches(
      'speaker vera { level: 0 }\nvera.level = "high"\nvera.mood = "calm"\nvera.mood = 5\nexit',
    ),
    [
      [
        "TSV041",
        "'vera.level' holds a whole number (integer) since line 1, so it cannot be set to text (string). Use a separate property for a value of another type.",
        '"high"',
      ],
      [
        "TSV041",
        "'vera.mood' holds text (string) since line 3, so it cannot be set to a whole number (integer). To show it as text, write \"${5}\".",
        "5",
      ],
    ],
  );
});

test("nested and compound speaker stores keep the declared types", () => {
  assert.deepEqual(
    codes(
      [
        "speaker vera {",
        "    data: { v: 0 }",
        "    items: [0]",
        "    scores: dict{ a: 0 }",
        "    level: 0",
        "}",
        "let b: object = { v: 1 }",
        'vera.data.v = "x"',
        'vera.items[0] = "x"',
        'vera.items.add("x")',
        'vera.scores["a"] = "x"',
        'vera.level += "x"',
        "vera.level = b",
        "let shown: string = vera.level",
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV041", '"x"'],
      ["TSV041", '"x"'],
      ["TSV041", '"x"'],
      ["TSV041", '"x"'],
      ["TSV041", '"x"'],
      ["TSV041", "b"],
      ["TSV041", "vera.level"],
    ],
  );
});

test("speaker properties widen independently and accept presentation defaults", () => {
  assert.deepEqual(
    mismatches(
      [
        "speaker vera {",
        "    level: 0",
        '    bubble: { background: "#334455" }',
        "}",
        'speaker cora { level: "high" }',
        "vera.level = 2.5",
        "vera.bubble = null",
        'cora.level = "low"',
        "exit",
      ].join("\n"),
    ),
    [],
  );
});

test("a store through a speaker parameter leaves unrelated properties typed", () => {
  assert.deepEqual(
    codes(
      [
        "speaker vera {",
        "    level: 0",
        "    mood: 0",
        "}",
        "function calm(s: speaker) {",
        '    s.mood = "calm"',
        "}",
        "calm(vera)",
        'vera.level = "high"',
        "exit",
      ].join("\n"),
    ),
    [["TSV041", '"high"']],
  );
});

test("reading a custom property that no declaration or assignment gives a speaker is a compile error (V30 §37)", () => {
  assert.deepEqual(
    mismatches(
      [
        "speaker vera { level: 0 }",
        "say vera.mood",
        "vera.score += 1",
        "vera.items.add(1)",
        "say vera.levle",
        "say vera.firstname",
        "exit",
      ].join("\n"),
    ),
    [
      [
        "TSV043",
        "Speaker 'vera' has no property 'mood'. Its only custom property is 'level'. Give 'mood' a start value in the 'global speaker vera' block, or assign it before this line.",
        "mood",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no property 'score'. Its only custom property is 'level'. Give 'score' a start value in the 'global speaker vera' block, or assign it before this line.",
        "score",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no property 'items'. Its only custom property is 'level'. Give 'items' a start value in the 'global speaker vera' block, or assign it before this line.",
        "items",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no property 'levle'. Its only custom property is 'level'. Did you mean 'level'?",
        "levle",
      ],
      [
        "TSV043",
        "Speaker 'vera' has no property 'firstname'. Its only custom property is 'level'. Did you mean 'firstName'?",
        "firstname",
      ],
    ],
  );
});

test("a speaker without custom properties cannot supply mood", () => {
  assert.deepEqual(mismatches("speaker vera {}\nsay vera.mood\nexit"), [
    [
      "TSV043",
      "Speaker 'vera' has no custom properties, so it has no 'mood'. Give 'mood' a start value in the 'global speaker vera' block, or assign it before this line.",
      "mood",
    ],
  ]);
});

test("a misspelled property names the property stored through a speaker alias", () => {
  assert.deepEqual(mismatches("speaker vera {}\nlet s = vera\ns.mood = 1\nsay vera.mod\nexit"), [
    [
      "TSV043",
      "Speaker 'vera' has no property 'mod'. Its only custom property is 'mood'. Did you mean 'mood'?",
      "mod",
    ],
  ]);
});

test("a reference to speaker in a block or say uses that speaker’s properties", () => {
  assert.deepEqual(
    codes(
      [
        "speaker vera {",
        "    a: 1",
        "    b: speaker.c",
        "}",
        "speaker anna { mood: 1 }",
        'say as vera "${speaker.mood}"',
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV043", "c"],
      ["TSV043", "mood"],
    ],
  );
});

test("no speaker supplies mood through a parameter, alias, list or default speaker", () => {
  const none =
    "No speaker has a property 'mood'. The custom property of speakers is 'level'. Give 'mood' a start value in a 'global speaker' block, or assign it before this line.";
  assert.deepEqual(
    mismatches(
      [
        "speaker vera { level: 0 }",
        "speaker vera",
        "function show(s: speaker) {",
        "    say s.mood",
        "}",
        "show(vera)",
        "let alias = vera",
        "say alias.mood",
        "say [vera][0].mood",
        'say "${speaker.mood}"',
        "exit",
      ].join("\n"),
    ),
    [
      ["TSV043", none, "mood"],
      ["TSV043", none, "mood"],
      ["TSV043", none, "mood"],
      ["TSV043", none, "mood"],
    ],
  );
});

const speakerFiles = (read: string) =>
  compileProject([
    { path: "main.tease", source: `calm()\nsay ${read}\nexit` },
    {
      path: "people.tease",
      source: 'speaker vera {}\nglobal function calm {\n    vera.mood = "calm"\n}',
    },
  ]);

test("a misspelled speaker property in another file names the reading file", () => {
  assert.deepEqual(
    speakerFiles("vera.moood").diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [["main.tease", "TSV043"]],
  );
});

test("a global function can set a speaker property before another file reads it", () => {
  const calm = speakerFiles("vera.mood");
  assert.deepEqual(calm.diagnostics, []);
  const result = firstStop(calm.plan!);
  assert.deepEqual(
    result.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
    ["calm"],
  );
});

test("a speaker's custom property that some store may give it is read when the script runs", () => {
  assert.deepEqual(
    sayTexts(
      [
        "speaker vera {}",
        'speaker anna { mood: "calm" }',
        "function later {",
        '    vera.mood = "later"',
        "}",
        "function name(s: speaker, x) {",
        '    s.nick = "nick"',
        '    x.pet = "pet"',
        "}",
        "function show(s: speaker) {",
        "    say s.mood",
        "}",
        "later()",
        "name(vera, vera)",
        "let holder = { s: vera }",
        'holder.s.tag = "tag"',
        'say "${vera.mood} ${vera.nick} ${vera.pet} ${vera.tag}"',
        "show(anna)",
        "exit",
      ].join("\n"),
    ),
    ["later nick pet tag", "calm"],
  );
});

test("reading a speaker term supplied by gender warns and produces a plan", () => {
  // V30 §37 gives every speaker this term. Its value is checked when the script runs.
  compileValidPlan('speaker vera { gender: "female" }\nsay vera.heShe\nexit', {}, ["TSV043"]);
});

test("a first null makes a place optional", () => {
  assert.deepEqual(codes("let x = null\nx = [null]\nx[0] = 1\nexit"), []);
  assert.deepEqual(
    codes("let items = []\nitems.add(null)\nitems.add(1)\nitems.add(null)\nitems.add(true)\nexit"),
    [["TSV041", "true"]],
  );
  assert.deepEqual(
    codes("let door = { owner: null }\ndoor.owner = null\ndoor.owner = 1\ndoor.owner = null\nexit"),
    [],
  );
});

for (const [empty, other] of [
  ["[]", "[1]"],
  ["set[]", "set[1]"],
] as const) {
  const seen = `let a = ${empty}\na.add(null)\n`;
  test(`a first null in ${empty} survives a join on the left`, () => {
    assert.deepEqual(codes(`${seen}let b = [a, ${other}]\nb[0].add(null)\nexit`), [], empty);
  });
  test(`a first null in ${empty} survives a join on the right`, () => {
    assert.deepEqual(codes(`${seen}let b = [${other}, a]\nb[1].add(null)\nexit`), [], empty);
  });
}

test("a first null in a literal survives a join", () => {
  assert.deepEqual(codes("let a = [null]\nlet b = [[1], a]\nb[1].add(null)\nexit"), []);
});

test("a first null survives a join of function returns", () => {
  assert.deepEqual(
    codes(
      "let a = []\na.add(null)\nfunction f(flag) {\n    if flag {\n        return a\n    }\n    return [1]\n}\nlet r = f(true)\nr.add(null)\nexit",
    ),
    [],
  );
});

test("an empty list contributes no null to a join", () => {
  assert.deepEqual(codes("let a = []\nlet b = [a, [1]]\nb[0].add(null)\nexit"), [
    ["TSV041", "null"],
  ]);
});
