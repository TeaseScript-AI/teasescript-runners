import assert from "node:assert/strict";
import test from "node:test";

import { compileProject, languageProjectOverview } from "../../src/index.js";
import { validateInstructionPlan } from "../../src/plan/validation.js";
import { listedNumberRule } from "../../src/tag-query.js";
import { playContinued } from "../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../helpers/type-core/emitted-build.js";

// A tag with its lasting ID where nothing but a tag can stand (V30 §41). The places stand in
// `written-path-sites.test.ts`.

interface Project {
  /** The tags of `room.tease`, as its header writes them; without them there is no such file. */
  readonly header?: string;
  readonly keywords?: readonly string[];
}

function compiled(main: string, { header, keywords }: Project = {}) {
  const files = [
    { path: "main.tease", source: `${main}\nexit\n` },
    ...(header === undefined
      ? []
      : [{ path: "room.tease", source: `---\ntags: ${header}\n---\nsay "Here"\nexit\n` }]),
  ];
  const images = keywords === undefined ? [] : [{ path: "a.jpg", keywords }];
  const { plan, diagnostics } = compileProject(files, { images });
  // (TSV065: no line goes to the room)
  const told = diagnostics.filter(({ code }) => code !== "TSV065");
  const roomRuns = told.length === diagnostics.length;
  const codes = told.map(({ code, path }) => `${code} ${path}`);
  return { main, plan, told, codes, roomRuns };
}

const said = ({ main, plan, codes }: ReturnType<typeof compiled>) => {
  assert.ok(plan !== null, `${main}: ${codes.join()}`);
  assert.deepEqual(validateInstructionPlan(plan).errors, [], main);
  const { status, events, session } = firstStop(plan);
  assert.equal(status, "halted", `${main}: ${session.view().failure?.message}`);
  return saidTexts(events);
};

/** Says of each query how many pictures it finds, and the other whether it finds `room.tease`. */
const countPictures = (queries: readonly string[]) =>
  queries.map((query) => `say findImages(${query}).length`).join("\n");
const countRooms = (queries: readonly string[]) =>
  queries.map((query) => `say findScripts(from: "room.tease", ${query}).length`).join("\n");

// [the tag that is asked for, the tag that is there, whether they are the same]
const RELATIONS = [
  ["bedroom~q4r8s", "bedroom", true],
  ["bedroom", "bedroom~q4r8s", true],
  ["bedroom~q4r8s", "bedroom~q4r8s", true],
  ["slaapkamer~q4r8s", "bedroom~q4r8s", true],
  ["bedroom~q4r8s", "kitchen", false],
  ["bedroom", "kitchen~q4r8s", false],
  ["bedroom~q4r8s", "kitchen~w5n3c", false],
] as const;

test("two tags are the same by their IDs, and by their names where one of them has none, when a query is compiled and when it is played", async () => {
  for (const [asked, has, same] of RELATIONS) {
    const keywords = [`${has}: 4`];
    const queries = [
      `where: "${asked}"`,
      `where: "${asked}" > 3`,
      `any: ["other", "${asked}"]`,
      `none: ["${asked}"]`,
    ];
    const found = same ? ["1", "1", "1", "0"] : ["0", "0", "0", "1"];
    const context = `${asked} beside ${has}`;
    assert.deepEqual(said(compiled(countPictures(queries), { keywords })), found, context);
    const rooms = compiled(countRooms(queries), { header: keywords[0]! });
    assert.deepEqual(said(rooms), found, context);
    // What the compile proves of a pick is what the play does.
    for (const pick of [`showImage tagged "${asked}"`, `showImage tagged all: ["${asked}"]`]) {
      const { plan, codes } = compiled(pick, { keywords });
      assert.equal(codes.includes("TST002 main.tease"), !same, pick);
      const { stageImage } = firstStop(plan!).session.inspectState().state;
      assert.equal(stageImage, same ? "a.jpg" : null, pick);
    }
    for (const call of [
      `call tagged "${asked}", from: "room.tease"`,
      `const wanted = ["${asked}"]\ncall tagged all: wanted, from: "room.tease"`,
    ]) {
      const { plan, roomRuns } = compiled(call, { header: keywords[0]! });
      assert.deepEqual([plan !== null, roomRuns], [true, same], `${call}, ${has}`);
    }
  }
  // Two picks of one name, which only the ID tells apart.
  const picks = 'showImage tagged "old"\nshowImage tagged "old~q4r8s"';
  const { told } = compiled(picks, { keywords: ["new~q4r8s"] });
  assert.deepEqual(
    told.map(({ code, span }) => [code, span.start.line]),
    [
      ["TST009", 1],
      ["TST002", 0],
    ],
  );
  // Saved at a wait before the pick, and restored.
  const play = await playContinued(
    'wait 1 s\nsay findImages(where: "bedroom~q4r8s", any: ["old~w5n3c"]).length\nexit',
    { images: [{ path: "a.jpg", keywords: ["bedroom~q4r8s", "new~w5n3c"] }], warnings: ["TST009"] },
  );
  assert.deepEqual(play.said, ["1"]);
});

test("a header takes an ID behind every form of a tag's name, and the plan has the ID beside the name", () => {
  const header =
    '" Bedroom~q4r8s ", corner-time~a7k2p: 4, level-2~k3x9m: -1.5, if~4r8sq: 2,\nversion~w5n3c: 1';
  const { plan, codes } = compiled("say 1", { header });
  assert.deepEqual(codes, ["TSH019 room.tease"]);
  assert.deepEqual(plan!.files[1]!.tags, [
    { name: "bedroom", lastingId: "q4r8s", value: null },
    { name: "corner-time", lastingId: "a7k2p", value: 4 },
    { name: "if", lastingId: "4r8sq", value: 2 },
    { name: "level-2", lastingId: "k3x9m", value: -1.5 },
    { name: "version", lastingId: "w5n3c", value: 1 },
  ]);
  const text = "---\ntags: bedroom~q4r8s: 4\n---\nexit\n";
  const [overview] = languageProjectOverview([{ path: "main.tease", text }]);
  assert.deepEqual(overview!.diagnostics, []);
  assert.deepEqual(overview!.header!.tags, [{ name: "bedroom", lastingId: "q4r8s", value: 4 }]);
});

test("a tag with and without its ID in one script or picture is one tag, with the ID and the number", () => {
  const both = [{ name: "punishment", lastingId: "a7k2p", value: 4 }];
  const { plan, codes } = compiled("say 1", {
    header: '"punishment~a7k2p", punishment: 4',
    keywords: ["punishment: 4", "punishment~a7k2p"],
  });
  assert.deepEqual(codes, ["TSH011 room.tease"]);
  assert.deepEqual([plan!.files[1]!.tags, plan!.images[0]!.tags], [both, both]);
});

const orders = ([a, b, c]: readonly [string, string, string]) => [
  [a, b, c],
  [a, c, b],
  [b, a, c],
  [b, c, a],
  [c, a, b],
  [c, b, a],
];

test("a tag with two names in one script or picture is found by both, with one number, in every order", () => {
  const answers = ['where: "old" == 4', 'where: "new" == 4', 'none: ["old"]', 'none: ["new"]'];
  for (const tags of orders(["old~q4r8s: 4", '"new~q4r8s"', '"old"'])) {
    const keywords = tags.map((tag) => tag.replaceAll('"', ""));
    const found = ["1", "1", "0", "0"];
    assert.deepEqual(said(compiled(countPictures(answers), { keywords })), found, keywords.join());
    const rooms = compiled(countRooms(answers), { header: tags.join() });
    assert.deepEqual(said(rooms), found, tags.join());
  }
  // A tag apart that has only the name: the ID goes first.
  const apart = compiled('say findImages(where: "new~q4r8s" == 4).length', {
    keywords: ["old~q4r8s: 4", "new: 5"],
  });
  assert.deepEqual(said(apart), ["1"]);
});

test("two numbers for one tag and two IDs for one name are each told as what they are, in every order of a list", () => {
  const conflict = ["TST004"];
  const stopOf = (tags: readonly string[]) => {
    const main = `function shoot(tags) { let photo = takePhoto(tags: tags) }\nshoot(["${tags.join('", "')}"])`;
    const { failure } = firstStop(compiled(main).plan!).session.view();
    return `${failure!.code} ${failure!.message}`;
  };
  const twoIds = /^TSR083 'a~.*' and 'a~.*' are two tags with one name\./u;
  for (const [listed, written, ordinary, stop] of [
    [["old~q4r8s: 4", '"new~q4r8s"', "new: 5"], conflict, conflict, /^TSR083 The tag .* numbers/u],
    [["a~q4r8s: 4", '"a~w5n3c"', "b~w5n3c: 5"], ["TST008"], ["TST005"], twoIds],
    [["a~q4r8s: 4", "a~w5n3c: 5", "a: 4"], ["TST008"], ["TST005"], twoIds],
  ] as const)
    for (const tags of orders(listed)) {
      const keywords = tags.map((tag) => tag.replaceAll('"', ""));
      const errorsOf = (main: string, project?: Project) => {
        const { told, plan } = compiled(main, project);
        assert.equal(plan, null, `${main}, ${tags.join()}`);
        return [
          ...new Set(told.filter(({ severity }) => severity === "error").map(({ code }) => code)),
        ];
      };
      const photo = (before: string) =>
        `let photo = takePhoto(tags: [${keywords.map((tag) => `${before}"${tag}"`).join()}])`;
      assert.deepEqual(errorsOf("say 1", { keywords }), written, tags.join());
      assert.deepEqual(errorsOf("say 1", { header: tags.join() }), written, tags.join());
      assert.deepEqual(errorsOf(photo("")), written, tags.join());
      assert.deepEqual(errorsOf(photo('"" + ')), ordinary, tags.join());
      assert.match(stopOf(keywords), stop);
    }
  // Where a list has both, the play tells of the numbers.
  // What a text says of its tag counts also where its number is worked out, and two IDs are told of once.
  const level = "let level = randomInteger(1..=5)";
  for (const [list, code] of [
    ['"a: 4", "a~q4r8s: ${level}", "b~q4r8s: 5"', "TST004"],
    ['"a" + "~q4r8s", "a~w5n3c: ${level}"', "TST005"],
    ['"a" + "~q4r8s: 4", "a~q4r8s", "a~w5n3c"', "TST008"],
  ] as const) {
    const { told } = compiled(`${level}\nlet photo = takePhoto(tags: [${list}])`);
    const errors = told.filter(({ severity }) => severity === "error");
    assert.deepEqual(
      errors.map((each) => each.code),
      [code],
      list,
    );
  }
  assert.match(stopOf(["a~w5n3c", "a~q4r8s: 4", "b~q4r8s: 5"]), /^TSR083 The tag 'b'/u);
  const hint = (header: string) => compiled("say 1", { header }).told.at(-1)!.message;
  assert.match(hint("old~q4r8s: 4, old: 5"), /Keep one, such as 'old~q4r8s: 4'\.$/u);
});

test("one name with two IDs is an error, and one ID with two names a warning, which name the other place and are told once", () => {
  const header = '"piano~q4r8s"';
  const messages = (main: string, project: Project) => {
    const { told, plan } = compiled(main, project);
    return { told: told.map(({ path, message }) => `${path}: ${message}`), plan: plan !== null };
  };
  const twoTags =
    "are two tags with one name. If they are one tag, write the same ID at both. If not, give one of them another name.";
  const list = (tag: string) => `if false { say findImages(all: ["${tag}", "${tag}"]).length }`;
  assert.deepEqual(messages(list("piano~w5n3c"), { header }), {
    told: [`room.tease: 'piano~q4r8s' and 'piano~w5n3c' on line 1 of main.tease ${twoTags}`],
    plan: false,
  });
  assert.deepEqual(messages(list("piano~w5n3c"), { keywords: ["piano~q4r8s: 2"] }), {
    told: [`main.tease: 'piano~w5n3c' and 'piano~q4r8s' of the image 'a.jpg' ${twoTags}`],
    plan: false,
  });
  assert.deepEqual(messages("say 1", { keywords: ["piano~q4r8s", "piano~w5n3c"] }).plan, false);
  assert.deepEqual(messages(list("piano~q4r8s"), { header }), { told: [], plan: true });
  assert.deepEqual(messages(list("piano"), { header }), { told: [], plan: true });
  assert.deepEqual(messages(list("organ~q4r8s"), { header }), {
    told: [
      "room.tease: 'piano~q4r8s' has the ID of 'organ~q4r8s' on line 1 of main.tease, so the two count as one tag. Was the tag renamed? Then write one name at both. If 'piano' is another tag, it needs its own ID.",
    ],
    plan: true,
  });
});

test("signs that are no lasting ID are an error in a header, also beside an error of the syntax, and leave a keyword out", () => {
  const photo = 'let level = 2\nlet photo = takePhoto(tags: ["bedroom~q4r8: ${level}"])';
  assert.deepEqual(compiled(photo).codes, ["TSV083 main.tease"]);
  for (const signs of ["q4r8", "q4r8st", "Q4R8S", "q4r8i", "", "q4r8s~w5n3c"]) {
    const { codes, plan } = compiled("say 1", { header: `"bedroom~${signs}"` });
    assert.deepEqual([codes, plan], [["TSV083 room.tease"], null], signs);
    const query = 'say findImages(where: "bedroom").length';
    const keyword = compiled(query, { keywords: [`bedroom~${signs}`] });
    assert.deepEqual([keyword.codes, said(keyword)], [["TST003 a.jpg"], ["0"]], signs);
  }
  const { codes } = compiled("say 1", { header: "bedroom~q4r8: 4, level: high" });
  assert.deepEqual(codes, ["TSH010 room.tease", "TSV083 room.tease"]);
  // A right ID beside a number that is none is not told to be wrong.
  const [ignored] = compiled("say 1", { keywords: ["bedroom~q4r8s: high"] }).told;
  assert.doesNotMatch(ignored!.message, /lasting ID/u);
  // (the lexer refuses these signs, and has no token for them)
  for (const name of ["bedroom~", "1easy~q4r8s~", "title~", "title~q4r8s@"])
    assert.deepEqual(
      compiled("say 1", { header: `${name}: 4` }).codes,
      ["TSV083 room.tease"],
      name,
    );
  assert.deepEqual(compiled("say 1", { header: "bedroom@: 4" }).codes, ["TSL001 room.tease"]);
  // Before the `~` they make the name wrong, also that of a field, and the next field is read.
  for (const name of ["version@~", "bedroom@~q4r8s"]) {
    const source = `---\ntags: "first",\n${name}: 4\nauthor: "After"\n---\n`;
    const [file] = languageProjectOverview([{ path: "main.tease", text: source }]);
    const { diagnostics, header } = file!;
    const errors = new Set(diagnostics.map(({ code }) => code));
    assert.deepEqual([...errors].sort(), ["TSH009", "TSL001"], name);
    assert.deepEqual([header!.tags, header!.author], [[{ name: "first", value: null }], "After"]);
  }
  const [hint] = compiled("say 1", { header: "bedroom~q4r8s" }).told;
  assert.equal(hint!.message, 'Write a tag without a number in quotes: "bedroom~q4r8s".');
});

test("a tag query understands an ordinary text with an ID, with a warning where its value is known", () => {
  const project = { keywords: ["bedroom~q4r8s"] };
  const pick = "say findImages(all: wanted).length";
  for (const [main, warned] of [
    [`let wanted = ["bedroom~q4r8s"]\n${pick}`, true],
    ['say findImages(all: ["bed" + "room~q4r8s"]).length', true],
    ['const id = "q4r8s"\nsay findImages(all: ["bedroom~${id}"]).length', true],
    ['function f(tag) { return findImages(all: [tag]).length }\nsay f("bedroom~q4r8s")', false],
    [`let wanted = ["bedroom"]\n${pick}`, false],
    ['say findImages(all: ["bedroom~q4r8s"]).length', false],
  ] as const) {
    const query = compiled(main, project);
    assert.deepEqual(query.codes, warned ? ["TST010 main.tease"] : [], main);
    if (warned)
      assert.match(
        query.told[0]!.message,
        /If the tag is fixed and its name has this ID everywhere in the Tease, write the same name and ID in the list right here, beside any other tags, to keep finding the tag after a rename\. Leave '~q4r8s' out only to find the tag by its name alone\.$/u,
      );
    assert.deepEqual(said(query), ["1"], main);
  }
  // One that the compile does not know is judged in play, where another ID than the picture's is another tag.
  const pass = (tag: string) =>
    `function f(tag) { return findImages(all: [tag]).length }\nsay f("${tag}")`;
  assert.deepEqual(said(compiled(pass("bedroom~w5n3c"), project)), ["0"]);
  const { failure } = firstStop(compiled(pass("bedroom~q4r8"), project).plan!).session.view();
  assert.deepEqual(
    [failure!.code, failure!.message],
    [
      "TSR081",
      "'bedroom~q4r8' is not a tag. A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. Put the tag's own ID back, or leave out just '~q4r8' to go by the name alone, which can match other tags.",
    ],
  );
});

test("what is said of a tag's ID keeps the number behind it, or says that a query compares a number in a condition", () => {
  const wrongId = (signs: string) =>
    `A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. Put the tag's own ID back, or leave out just ${signs} to go by the name alone, which can match other tags.`;
  const ordinary = (advice: string) =>
    `'rating~a7k2p: 4' comes from an ordinary text, which shows the lasting ID wherever the script says it. ${advice}`;
  const compare = (rule: string) =>
    ordinary(
      `${rule} If the name has this ID everywhere in the Tease, keep '~a7k2p' behind it there, to find the tag after a rename too. Leave '~a7k2p' out only to find the tag by its name alone.`,
    );
  // (the words of the rule stand in `image-tags.test.ts`)
  const all = listedNumberRule({ select: "list" }, "all");
  const any = listedNumberRule({ select: "list" }, "any");
  const none = listedNumberRule({ select: "list" }, "none");
  const wanted = 'const wanted = "rating~a7k2p: 4"';
  const cases: readonly (readonly [string, Project, ...string[]])[] = [
    ['say findImages(all: ["rating~bad: 4"])', {}, `TSV083 ${wrongId("'~bad'")} ${all}`],
    [
      'let level = 4\nshowImage tagged none: ["rating~bad: ${level}"]',
      {},
      `TSV083 ${wrongId("'~bad'")} ${listedNumberRule({ select: "random" }, "none")}`,
    ],
    ['say findImages(all: ["rating~bad"])', {}, `TSV083 ${wrongId("'~bad'")}`],
    ['let photo = takePhoto(tags: ["rating~bad: 4"])', {}, `TSV083 ${wrongId("'~bad'")}`],
    ["say 1", { header: "rating~bad: 4" }, `TSV083 ${wrongId("'~bad'")}`],
    [
      "say 1",
      { keywords: ["rating~bad: 4", "night~", "dusk~bad"] },
      `TST003 Keywords of 'a.jpg' that are not tags are ignored: 'rating~bad: 4', 'night~', 'dusk~bad'. A tag uses lowercase letters a–z, digits, and hyphens, with an optional number, such as 'punishment: 4'. ${wrongId("'~bad' and '~'")}`,
    ],
    [
      `${wanted}\nlet photo = takePhoto(tags: [wanted])`,
      {},
      `TST010 ${ordinary("If the tag is fixed and its name has this ID everywhere in the Tease, write the same name, ID and number in 'tags:' right here, beside any other tags. The photo keeps the names and numbers.")}`,
    ],
    // Of several texts it speaks of the one with a number.
    [
      'let wanted = ["night~q4r8s", "rating~a7k2p: 4"]\nsay findImages(any: wanted)',
      {},
      `TST010 ${compare(any)}`,
      `TSR081 'any:' holds 'rating~a7k2p: 4'. ${any}`,
    ],
    [
      'say findImages(all: "corner time,rating~a7k2p: 4".split(","))',
      {},
      `TST010 ${compare(all)}`,
      "TST001 'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    // No other message says it where the brackets are forgotten.
    ['say findImages(none: "rating~a7k2p: 4")', {}, `TST010 ${compare(none)}`],
    [
      'function f(tag) { return findImages(all: [tag]).length }\nsay f("rating~bad: 4")',
      {},
      `TSR081 'rating~bad: 4' is not a tag. ${wrongId("'~bad'")} ${all}`,
    ],
  ];
  for (const [main, project, ...messages] of cases) {
    const { told, plan } = compiled(main, project);
    const failure = plan === null ? null : firstStop(plan).session.view().failure;
    assert.deepEqual(
      [...told, ...(failure ? [failure] : [])]
        .filter(({ code }) => !["TSV043", "TSV078"].includes(code))
        .map(({ code, message }) => `${code} ${message}`),
      messages,
      main,
    );
  }
});

test("a photo taken in play keeps the names and the number of its tags, and not their IDs", () => {
  const taken = (number: string) => {
    const source = `function shoot(tag) { let photo = takePhoto(tags: ["old~q4r8s: 2", tag, "b~a7k2p"]) }\nshoot("new~q4r8s${number}")`;
    return firstStop(compiled(source).plan!).session.view();
  };
  const action = taken("").foregroundAction;
  assert.ok(action?.kind === "capture");
  assert.deepEqual(action.tags, [
    { name: "b", value: null },
    { name: "new", value: 2 },
    { name: "old", value: 2 },
  ]);
  const { failure } = taken(": 5");
  assert.deepEqual(
    [failure!.code, failure!.message],
    [
      "TSR083",
      "The tag 'new' has two different numbers, 2 and 5. Keep one, such as 'new~q4r8s: 2'.",
    ],
  );
});
