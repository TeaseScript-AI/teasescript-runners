import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileSource, type CompileOptions } from "../../../src/compiler.js";
import type { ProjectImageFile } from "../../../src/image-catalog.js";
import { parse } from "../../../src/parser.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import type { GeneratedRandomOptions } from "../../../src/runtime/chain/session.js";
import { freshPlay, playContinued } from "../../helpers/runtime/emitted-play.js";
import { firstStop, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const images: readonly ProjectImageFile[] = [
  { path: "images/hall.jpg", keywords: ["hall"] },
  { path: "images/bedroom-soft.jpg", keywords: ["Bedroom", "punishment: 1"] },
  { path: "images/bedroom-strict.jpg", keywords: ["bedroom", "punishment: 4", "punishment"] },
  { path: "images/bathroom.jpg", keywords: ["bathroom", "punishment"] },
  { path: "images/garden.jpg", keywords: ["bedroom", "outdoor", "punishment: 5"] },
];
const options: CompileOptions = { images };

function compiled(source: string, compileOptions: CompileOptions = options): InstructionPlan {
  const result = compileSource(source, compileOptions);
  assert.deepEqual(result.diagnostics, [], source);
  assert.ok(result.plan, source);
  return result.plan;
}

/** A host that picks the item at each of `picks` in turn, then the first, and counts its draws in `drawn`. */
function picking(picks: readonly number[] = [], drawn = { count: 0 }): GeneratedRandomOptions {
  return {
    randomControl: {
      decide: () => ({
        kind: "choose",
        outcome: { kind: "index", index: picks[drawn.count++] ?? 0 },
      }),
    },
  };
}

/** `plan` run on its generated code to its first stop, the host picking by `picks`. */
const played = (plan: InstructionPlan, picks: readonly number[] = [], drawn = { count: 0 }) =>
  firstStop(plan, {}, picking(picks, drawn));

const stageImage = (play: ReturnType<typeof played>) =>
  play.session.inspectState().state.stageImage;

function says(source: string, picks: readonly number[] = []): string[] {
  const { status, events } = played(compiled(source), picks);
  assert.equal(status, "halted", source);
  return saidTexts(events);
}

function matches(where: string): string[] {
  return JSON.parse(says(`say findImages(where: ${where})\nexit`)[0]!);
}

function errors(source: string, compileOptions: CompileOptions = options): [string, string][] {
  return compileSource(source, compileOptions)
    .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
    .map((diagnostic) => [diagnostic.code, diagnostic.message]);
}

test("the image catalog holds every image once, in path order, with its keywords as tags", () => {
  const result = compileProject([{ path: "main.tease", source: "exit" }], {
    images: [
      ...images,
      { path: "images/camera.jpg", keywords: ["Canon EOS", "long session", "people|anna", "red"] },
    ],
  });
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code, diagnostic.severity]),
    [["images/camera.jpg", "TST003", "warning"]],
  );
  assert.match(result.diagnostics[0]!.message, /'Canon EOS', 'long session', 'people\|anna'/u);
  assert.deepEqual(result.plan!.images, [
    {
      path: "images/bathroom.jpg",
      tags: [
        { name: "bathroom", value: null },
        { name: "punishment", value: null },
      ],
    },
    {
      path: "images/bedroom-soft.jpg",
      tags: [
        { name: "bedroom", value: null },
        { name: "punishment", value: 1 },
      ],
    },
    {
      path: "images/bedroom-strict.jpg",
      tags: [
        { name: "bedroom", value: null },
        { name: "punishment", value: 4 },
      ],
    },
    { path: "images/camera.jpg", tags: [{ name: "red", value: null }] },
    {
      path: "images/garden.jpg",
      tags: [
        { name: "bedroom", value: null },
        { name: "outdoor", value: null },
        { name: "punishment", value: 5 },
      ],
    },
    { path: "images/hall.jpg", tags: [{ name: "hall", value: null }] },
  ]);
  assert.equal(validateInstructionPlan(result.plan).valid, true);
  // A script without a catalog has an empty one.
  assert.deepEqual(compiled("exit", {}).images, []);
});

test("an image with two numbers for one tag, or a path outside the package, leaves no plan", () => {
  const result = compileProject([{ path: "main.tease", source: "exit" }], {
    images: [
      { path: "a.jpg", keywords: ["punishment: 3", "punishment: 4"] },
      { path: "../b.jpg", keywords: [] },
      { path: "c.jpg", keywords: [] },
      { path: "c.jpg", keywords: [] },
    ],
  });
  assert.equal(result.plan, null);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.path, diagnostic.code]),
    [
      ["a.jpg", "TST004"],
      ["../b.jpg", "TSC009"],
      ["c.jpg", "TSC009"],
    ],
  );
});

test("a wrong image hides no other mistake of the script, and makes none", () => {
  const twoNumbers = { path: "a.jpg", keywords: ["level: 4", "level: 5"] };
  const badPath = { path: "a*.jpg", keywords: ["cat"] };
  const rooms = [
    { path: "rooms/a.tease", source: 'goto "main.tease"' },
    { path: "rooms/b*.tease", source: "exit" },
  ];
  for (const [source, image, expected, others] of [
    ['showImage "a.jpg"\nsay "x"', twoNumbers, ["a.jpg TST004", "main.tease:2 TSV052"], []],
    ["exit\nsay 1", twoNumbers, ["a.jpg TST004", "main.tease:2 TSV065"], []],
    // The image left out for its path may be the one a query means; a tag that no image has keeps its warning.
    ['showImage tagged "cat"\nexit', badPath, ["a*.jpg TSC009"], []],
    ['showImage tagged "dog"\nexit', badPath, ["a*.jpg TSC009", "main.tease:1 TST002"], []],
    // The file left out for its path holds the exit, so that none is reached is not told beside it.
    ['goto "rooms/*.tease"', twoNumbers, ["rooms/b*.tease TSC009", "a.jpg TST004"], rooms],
  ] as const) {
    const { plan, diagnostics } = compileProject([{ path: "main.tease", source }, ...others], {
      images: [image],
    });
    assert.equal(plan, null, source);
    assert.deepEqual(
      diagnostics.map(({ path, code, span }) =>
        path === "main.tease" ? `${path}:${span.start.line + 1} ${code}` : `${path} ${code}`,
      ),
      expected,
      source,
    );
  }
});

test("findImages lists the matching images in catalog order", () => {
  assert.deepEqual(matches(`"bedroom"`), [
    "images/bedroom-soft.jpg",
    "images/bedroom-strict.jpg",
    "images/garden.jpg",
  ]);
  assert.deepEqual(matches(`("bedroom" or "bathroom") and not "outdoor"`), [
    "images/bathroom.jpg",
    "images/bedroom-soft.jpg",
    "images/bedroom-strict.jpg",
  ]);
  // A valued tag also counts as present.
  assert.deepEqual(matches(`"punishment" and "bedroom"`), [
    "images/bedroom-soft.jpg",
    "images/bedroom-strict.jpg",
    "images/garden.jpg",
  ]);
  assert.deepEqual(matches(`"punishment" > 3`), ["images/bedroom-strict.jpg", "images/garden.jpg"]);
  // A tag without a number makes every comparison false, also !=; not applies afterwards.
  assert.deepEqual(matches(`"punishment" != 4`), ["images/bedroom-soft.jpg", "images/garden.jpg"]);
  assert.deepEqual(matches(`not ("punishment" >= 4) and "punishment"`), [
    "images/bathroom.jpg",
    "images/bedroom-soft.jpg",
  ]);
  assert.deepEqual(matches(`"Hall"`), ["images/hall.jpg"]);

  assert.deepEqual(
    says(
      [
        'let wanted = ["bedroom"]',
        'let found = findImages(all: wanted, none: ["outdoor"], any: [])',
        "say found.length",
        'say findImages(where: "attic").length',
        "say findImages().length",
        'say findImages(any: ["hall", "bathroom"])',
        "exit",
      ].join("\n"),
    ),
    ["2", "0", "5", `["images/bathroom.jpg", "images/hall.jpg"]`],
  );
});

test("a comparison reads an ordinary expression, evaluated once in written order before matching, each operand read when it is evaluated", () => {
  assert.deepEqual(
    says(
      [
        "let minimum = 2",
        'say findImages(where: "punishment" > minimum + 1)',
        'function first { say "first"\nreturn ["bedroom"] }',
        'function second { say "second"\nreturn 4 }',
        'say findImages(all: first(), where: "punishment" >= second()).length',
        'let tags = ["hall", "bathroom"]',
        'say findImages(any: tags, none: [tags.removeFirst() + "s"])',
        "exit",
      ].join("\n"),
    ),
    [
      `["images/bedroom-strict.jpg", "images/garden.jpg"]`,
      "first",
      "second",
      "2",
      `["images/bathroom.jpg", "images/hall.jpg"]`,
    ],
  );
});

test("showImage tagged picks one matching image with one draw from the session random generator", async () => {
  const source = 'showImage tagged "bedroom", "punishment" > 3, none: ["outdoor"]\nexit';
  assert.deepEqual(says(`${source.replace("\nexit", "")}\nsay "done"\nexit`), ["done"]);
  assert.equal(stageImage(played(compiled(source))), "images/bedroom-strict.jpg");

  const many = compiled('showImage tagged "bedroom"\nexit');
  const picked = [0, 1, 2].map((index) => stageImage(played(many, [index])));
  assert.deepEqual(picked, [
    "images/bedroom-soft.jpg",
    "images/bedroom-strict.jpg",
    "images/garden.jpg",
  ]);

  // Without a host's choice, the draw comes from the session's seeded generator and advances it once.
  const seeded = async () => {
    const { session } = await freshPlay('showImage tagged "bedroom"\nexit', { images, seed: 7 });
    const before = session.inspectState().state.rng;
    session.run();
    return {
      image: session.inspectState().state.stageImage,
      before,
      after: session.inspectState().state.rng,
    };
  };
  const first = await seeded();
  const again = await seeded();
  assert.equal(first.image, again.image);
  assert.notDeepEqual(first.after, first.before);
});

test("restoring a save inside or after a query never evaluates or draws again", async () => {
  const source = [
    'function minimum { wait 1 ms\nsay "asked"\nreturn 3 }',
    'showImage tagged "bedroom", "punishment" >= minimum()',
    "wait 1 ms",
    'say "shown"',
    "exit",
  ].join("\n");
  const { said, session } = await playContinued(source, { images, seed: 0x5eed });
  assert.deepEqual(said, ["asked", "shown"]);
  assert.ok(
    ["images/bedroom-strict.jpg", "images/garden.jpg"].includes(
      session.inspectState().state.stageImage!,
    ),
  );
});

test("a pick that finds no image clears the Stage and goes on; with known images, one whose literal tags match none is a compile warning", () => {
  // A list may be empty.
  compiled('let none = findImages(where: "attic")\nexit');

  // Comparisons and computed lists involve values, so only running the pick shows that nothing matches. The same holds
  // when the compilation is not given the images.
  for (const [source, compileOptions, warned] of [
    ['showImage tagged "attic"\nexit', options, 'tagged "attic"'],
    [
      'showImage tagged "bedroom", none: ["bedroom"]\nexit',
      options,
      'tagged "bedroom", none: ["bedroom"]',
    ],
    [
      'showImage tagged "bedroom", none: set["bedroom"]\nexit',
      options,
      'tagged "bedroom", none: set["bedroom"]',
    ],
    ['showImage tagged "bedroom"\nexit', { images: [] }, 'tagged "bedroom"'],
    ['showImage tagged "hall", "punishment" > 0\nexit', options, null],
    ['let minimum = 9\nshowImage tagged "punishment" > minimum\nexit', options, null],
    ['let names = ["attic"]\nshowImage tagged "bedroom", all: names\nexit', options, null],
    ['showImage tagged "bedroom"\nexit', {}, null],
  ] as const) {
    const shown = `showImage "images/hall.jpg"\n${source}`;
    const { plan, diagnostics } = compileSource(shown, compileOptions);
    assert.deepEqual(
      diagnostics.map(({ severity, code, message }) => [severity, code, message]),
      warned === null
        ? []
        : [
            [
              "warning",
              "TST002",
              `No photo in the package matches '${warned}' yet. Until you add one, showImage shows no image here and the script goes on.`,
            ],
          ],
      source,
    );
    const drawn = { count: 0 };
    const play = played(plan!, [], drawn);
    assert.equal(play.status, "halted", source);
    assert.equal(stageImage(play), null, source);
    assert.equal(drawn.count, 0, source);
  }
});

test("tag lists and bounds are checked for their types, and runtime values are validated", () => {
  assert.deepEqual(
    errors('say findImages(where: "punishment" > "3")\nexit').map(([code]) => code),
    ["TSV043"],
  );
  assert.deepEqual(
    errors("say findImages(all: 3)\nexit").map(([code]) => code),
    ["TSV043"],
  );
  assert.deepEqual(
    errors("say findImages(none: [1])\nexit").map(([code]) => code),
    ["TSV043"],
  );

  for (const [source, code] of [
    ['let names = load "names", default: ["Bed Room"]\nsay findImages(all: names)\nexit', "TSR081"],
    [
      'let bound = load "bo" + "und", default: "high"\nsay findImages(where: "punishment" > bound)\nexit',
      "TSR080",
    ],
  ] as const) {
    assert.equal(played(compiled(source)).session.view().failure?.code, code, source);
  }
});

test("a malformed tag query names the accepted form", () => {
  const quotedNumber = `Write only the name in the quotes, with its ID if it has one, then '==' and the same number, as in '"speed~q4r8s" == 2'.`;
  const wrongId =
    "A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. Put the tag's own ID back, or leave out just '~bad' to go by the name alone, which can match other tags.";
  const comparedTwice = `has a number in its quotes, and a comparison stands behind it. The number goes outside the quotes. Which comparison did you mean? One is, for example, '"speed" == 2'.`;
  const joins: Record<string, string> = {
    all: "Join several comparisons with 'and'. Tags without a number stay in 'all:'.",
    none: "Put 'not' before each comparison, and join several with 'and'. Tags without a number stay in 'none:'.",
    any: "The condition replaces the whole list: join all its tags with 'or', also those without a number.",
  };
  const general = (option: string, example: string) =>
    `Only tag names go in '${option}:'. Compare a number in a condition, ${example.startsWith("where:") ? "in 'where:'" : "right behind 'tagged'"}: the tag's full name in quotes, with its ID if it has one, then '==' and the same number. ${joins[option]} If there is a condition already, put both in parentheses and join them with 'and'. If a name changes, a single fixed comparison cannot stand for it: write a condition for each name. A whole condition is, for example, '${example}'.`;
  const comparedAll = general(
    "all",
    'where: ("night" or "dusk") and ("rating" == 4 and "speed" == 2)',
  );
  const cases: [string, string][] = [
    [
      "showImage tagged intensity > 3",
      `Write a tag name in quotes, as in "bedroom". The value of a variable cannot be a tag name here.`,
    ],
    [
      'showImage tagged 3 < "punishment"',
      'Write the quoted tag name before the comparison, such as "punishment" > 3.',
    ],
    [
      'showImage tagged "punishment: 4"',
      'Compare the tag\'s number instead, such as "punishment" == 4.',
    ],
    [
      'showImage tagged "corner time"',
      "'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'showImage tagged "room-${1}"',
      `Only a fixed tag name goes in a condition. A number can be worked out, outside the quotes, as in '"speed" == level'. The options all:, none: and any: take computed names, but test only whether the tag is there. To compare the number of a name that changes, write a condition for each name.`,
    ],
    [
      'showImage tagged "a" + "b"',
      'Inside a tag query, write tags in quotes and combine them with and, or, not, and comparisons such as "punishment" > 3.',
    ],
    [
      'showImage tagged none: ["outdoor"], "bedroom"',
      "Write the tags before all:, none:, or any:.",
    ],
    [
      'showImage tagged "bedroom", source: "local"',
      "Unknown option 'source'. tagged takes all:, none:, and any:.",
    ],
    [
      'showImage tagged "bedroom", none: ["a"], none: ["b"]',
      "The option 'none' appears more than once.",
    ],
    ["showImage tagged", "Expected a tag after 'tagged', such as '\"bedroom\"'."],
    [
      'say findImages("bedroom")',
      "findImages takes named arguments: where:, all:, none:, and any:.",
    ],
    [
      'say findImages(where: "a", where: "b")',
      "The option 'where' appears more than once. Combine the tags with 'and'.",
    ],
    [
      'say findImages(from: "images/*")',
      "Unknown option 'from'. findImages takes where:, all:, none:, and any:.",
    ],
    ['say findImages(where: "punishment~a7k2p: 4")', quotedNumber],
    ['say findImages(where: "punishment~bad: 4")', `${wrongId} ${quotedNumber}`],
    [
      'say findImages(where: "corner time: 4")',
      `'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens. ${quotedNumber}`,
    ],
    ['say findImages(where: "punishment: 4" > 2)', `'punishment: 4' ${comparedTwice}`],
    [
      'say findImages(where: "punishment~bad: 4" > 2)',
      `${wrongId} 'punishment~bad: 4' ${comparedTwice}`,
    ],
    [
      'say findImages(all: ["corner time~a7k2p"])',
      "'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'say findImages(where: "mood: high")',
      "'mood: high' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'say findImages(all: ["bedroom", "corner time"])',
      "'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'say findImages(all: ["mood: high"])',
      "'mood: high' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'say findImages(all: ["corner time: 4"])',
      `'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens. ${comparedAll}`,
    ],
    [
      'say findImages(any: set["corner " + "${1 + 1}"])',
      "'corner 2' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'let kind = "time"\nsay findImages(all: [("corner ${kind} day")])',
      "'corner ${kind} day' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'let kind = "time"\nsay findImages(all: ["corner_" + kind])',
      "'\"corner_\" + kind' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'let kind = "time"\nsay findImages(all: ["corner${kind + "!"}"])',
      "'corner${kind + \"!\"}' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'let wanted = ["bedroom"]\nsay findImages(all: wanted + ["corner time"] + wanted)',
      "'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens.",
    ],
    [
      'let kind = "time"\nsay findImages(all: ["${kind}~"])',
      "'${kind}~' is not a tag name. A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. A name with an ID looks like 'night~q4r8s'.",
    ],
    [
      'showImage tagged none: ["punishment: 4", "bedroom"]',
      `A list takes tag names only. Write 'tagged not "punishment" == 4, none: ["bedroom"]' in place of 'tagged none:' and its list.`,
    ],
    [
      'say findImages(all: set["bedroom", "punishment: 4"])',
      `A list takes tag names only. Write 'where: "punishment" == 4, all: set["bedroom"]' in place of 'all:' and its list.`,
    ],
    [
      'say findImages(where: "bedroom", none: ["punishment: 4"])',
      general("none", 'where: ("night" or "dusk") and (not "rating" == 4 and not "speed" == 2)'),
    ],
    [
      'let level = 4\nsay findImages(all: ["punishment: ${level}"])',
      `If a number stands behind the ':', it has to be compared. ${comparedAll}`,
    ],
    ['say findImages(all: ["punishment~a7k2p: 4"])', comparedAll],
    ['say findImages(all: ["punishment: 4", "bedroom~q4r8s"])', comparedAll],
    ['say findScripts(all: ["punishment: 4"], from: "main.tease")', comparedAll],
    [
      'let place = "bedroom"\nsay findImages(any: [place, "punishment: 4"])',
      general("any", 'where: ("night" or "dusk") and ("beach" or "rating" == 4)'),
    ],
    [
      'showImage tagged any: ["bedroom", "punishment: 4"]',
      general("any", 'tagged ("night" or "dusk") and ("beach" or "rating" == 4)'),
    ],
    [
      'goto tagged all: ["punishment: 4"]',
      general("all", 'tagged ("night" or "dusk") and ("rating" == 4 and "speed" == 2)'),
    ],
  ];
  for (const [line, message] of cases) {
    const diagnostics = compileSource(`${line}\nexit`, options).diagnostics;
    assert.deepEqual(
      diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
      [["TST001", message]],
      line,
    );
  }
  // (the edit for one of two numbers would leave the other out, and a list that is not written out has one place, so one
  // error)
  for (const [query, messages] of [
    ['all: ["punishment: 4", "intensity: 2"]', [comparedAll, comparedAll]],
    [
      'all: ["punishment" + "~bad: 4"]',
      [
        `'punishment~bad: 4' is not a tag name. A lasting ID needs five signs after '~', each a digit or a small letter other than i, l, o and u. A name with an ID looks like 'night~q4r8s'. ${comparedAll}`,
      ],
    ],
    [
      'all: "corner time,bed room".split(",")',
      ["'corner time' is not a tag name: use lowercase letters a–z, digits, and hyphens."],
    ],
  ] as const) {
    const { diagnostics } = compileSource(`say findImages(${query})\nexit`, options);
    assert.deepEqual(
      diagnostics.filter(({ code }) => code === "TST001").map(({ message }) => message),
      messages,
      query,
    );
  }
  // (each is a tag name with the right `rest`)
  compiled('let rest = ""\nsay findImages(all: ["corner ${rest}", "${rest}~a7k2${rest}"])\nexit');
  assert.deepEqual(
    compileSource("let tagged = 1\nexit").diagnostics.length > 0 &&
      compileSource("function findImages { }\nexit").diagnostics.length > 0,
    true,
  );
});

test("plan validation rejects a malformed image catalog or tag query", () => {
  const plan = compiled('say findImages(where: "bedroom" and "punishment" > 1)\nexit');
  const cases: [string, (plan: MutablePlan) => void, string][] = [
    ["images out of path order", (mutable) => mutable.images.reverse(), "$.images[1].path"],
    [
      "a non-canonical tag",
      (mutable) => (mutable.images[0]!.tags[0]!.name = "Bathroom"),
      "$.images[0].tags[0]",
    ],
    [
      "a step without operands",
      (mutable) => (tagQuery(mutable).steps = [{ kind: "and" }]),
      ".steps[0]",
    ],
    [
      "two predicates left over",
      (mutable) => {
        const query = tagQuery(mutable);
        query.steps = Array.isArray(query.steps) ? query.steps.slice(0, -1) : [];
      },
      ".steps",
    ],
    ["a missing operand", (mutable) => (tagQuery(mutable).operands = []), ".operands"],
  ];
  for (const [name, mutate, path] of cases) {
    const mutable: MutablePlan = JSON.parse(JSON.stringify(plan));
    mutate(mutable);
    const validation = validateInstructionPlan(mutable);
    assert.equal(validation.valid, false, name);
    assert.ok(
      validation.errors.some((error) => error.path.endsWith(path)),
      `${name}: ${JSON.stringify(validation.errors)}`,
    );
  }
});

interface MutablePlan {
  images: { path: string; tags: { name: string; value: number | null }[] }[];
  instructions: unknown[];
}

function tagQuery(plan: MutablePlan): Record<string, unknown> {
  const pending: unknown[] = [plan.instructions];
  while (pending.length > 0) {
    const value = pending.pop();
    if (!isRecord(value)) continue;
    if (value.kind === "tagQuery") return value;
    for (const child of Object.values(value)) pending.push(child);
  }
  throw new Error("The plan has no tag query.");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

test("a pick draws exactly once and a list never, also when a bound suspends and the session is restored", async () => {
  for (const [source, expected] of [
    ['showImage tagged "bedroom"\nexit', 1],
    ['say findImages(where: "bedroom")\nexit', 0],
  ] as const) {
    const drawn = { count: 0 };
    played(compiled(source), [], drawn);
    assert.equal(drawn.count, expected, source);
  }

  const drawn = { count: 0 };
  const { session, restore } = await freshPlay(
    'function minimum { wait 1 ms\nreturn 1 }\nshowImage tagged "punishment" > minimum()\nexit',
    { images },
  );
  session.run(picking([], drawn));
  assert.equal(session.view().status, "waiting");
  assert.equal(drawn.count, 0);
  const restored = restore(session.exportSave());
  restored.observeTime(restored.view().observedSessionTimeMs + 1, []);
  restored.run(picking([], drawn));
  assert.equal(restored.view().status, "halted");
  assert.equal(drawn.count, 1);
});

test("findImages may stand alone as a statement, and its bounds still run", () => {
  assert.deepEqual(
    says(
      'function bound { say "called"\nreturn 1 }\nfindImages(where: "punishment" > bound())\nexit',
    ),
    ["called"],
  );
});

test("a grouped tag name before a comparison is still a tag", () => {
  assert.deepEqual(matches(`("punishment") > 3`), [
    "images/bedroom-strict.jpg",
    "images/garden.jpg",
  ]);
});

test("compileSource reports the image catalog's diagnostics, naming the image", () => {
  // An image may share its path with the source file; its diagnostics are still the catalog's.
  const result = compileSource("exit", {
    images: [
      { path: "main.tease", keywords: ["p: 1", "p: 2"] },
      { path: "b.jpg", keywords: ["Long Session"] },
    ],
  });
  assert.equal(result.plan, null);
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.severity]),
    [
      ["TST004", "error"],
      ["TST003", "warning"],
    ],
  );
  assert.match(result.diagnostics[0]!.message, /'main\.tease'/u);
  assert.match(result.diagnostics[1]!.message, /'b\.jpg'.*'Long Session'/u);
});

test("after an incomplete tagged query, a statement on the next line is kept", () => {
  for (const [source, kept] of [
    ['showImage tagged "bedroom", none:\nsay "after"\nexit', "sayStatement"],
    ['showImage tagged "bedroom",\nsay "after"\nexit', "sayStatement"],
    ['showImage tagged "bedroom",\nshowImage "after.jpg"\nexit', "showImageStatement"],
    ['showImage tagged "bedroom",\nhideImage\nexit', "hideImageStatement"],
  ] as const) {
    const result = compileSource(source, options);
    assert.equal(result.diagnostics.length, 1, source);
    assert.deepEqual(
      result.program.statements.map((statement) => statement.kind),
      [kept, "exitStatement"],
      source,
    );
  }
});

test("after an incomplete tag query, a label, goto, call, or end on the next line is kept", () => {
  for (const line of ["label next", "goto next", 'call "b.tease"', "end"]) {
    const parsed = parse(`showImage tagged "bedroom",\n${line}\nexit`);
    assert.equal(parsed.program.statements.length, 2, line);
    assert.notEqual(parsed.program.statements[0]!.kind, "exitStatement", line);
  }
});
