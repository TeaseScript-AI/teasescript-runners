import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { moduleBindings } from "./bindings.js";
import {
  closing,
  Compared,
  declaredCases,
  type Expected,
  fault,
  type Files,
  stack,
  type Stores,
  warning,
  wrongLines,
} from "./played.js";
import { releasing } from "./releasing.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Speakers in main.tease's root region: their declarations, the default speaker, a say's prepared and contextual
// speaker, a say with a speaker or a presentation, and the reads of the contextual speaker and of a speaker's name. Each
// program states what each value of the host's `h` gives (V30 §37), played on generated code, and its names are the
// plan's.

const HOST = { globals: ["h", "g"] };

/** A play of the program: the host's `h` (its `g` is 1), its lines, and the stores it states at its end. */
type Case = readonly [h: SerializableRuntimeValue, lines: readonly Expected[], stores?: Stores];

/** A program of `main.tease`, to which the test appends `exit`, and its plays. */
type Row = readonly [source: string, ...cases: Case[]];

/** The developer warning of a speaker with no name to show, at the say that first shows it (`docs/runtime/VALUES-AND-STORAGE.md`). */
const NAMELESS = (say: string) => warning("TSW001", say);

const PROGRAMS: readonly Row[] = [
  // A speaker without a name of its own shows its identifier and warns once, at the first say that shows it, prepared
  // or not.
  [
    'speaker dom {}\nspeaker dom\nsay prose "a", instant\nsay prose "b", instant\nsay "c", instant',
    [
      1,
      [
        NAMELESS('say prose "a", instant'),
        'say "a" as dom "dom" [prose]',
        'say "b" as dom "dom" [prose]',
        'say "c" as dom "dom"',
        closing(),
      ],
    ],
  ],
  // A property's start value checked at its own place; a say as the speaker, its name the joined `title`.
  [
    'speaker dom {\n  title: "T"\n  defaultSaySkippable: h\n}\nsay as dom "a", instant',
    [true, ['say "a" as dom "T"', closing()]],
    [3, [fault("TSR050", "setting", "defaultSaySkippable: h")]],
  ],
  // A presentation from the host, with the default speaker and with a named one.
  [
    'speaker dom {}\nspeaker dom\nsay prose(font: h) "a", instant',
    [
      "serif",
      [
        NAMELESS('say prose(font: h) "a", instant'),
        'say "a" as dom "dom" [prose font="serif"]',
        closing(),
      ],
    ],
  ],
  [
    "speaker dom {}\nsay as dom prose h, instant",
    ["x", [NAMELESS("say as dom prose h, instant"), 'say "x" as dom "dom" [prose]', closing()]],
  ],
  // The contextual speaker: of a say, of a prepared say, of a declaration.
  [
    "speaker dom {\n  title: h\n}\nsay as dom speaker.title, instant",
    ["T", ['say "T" as dom "T"', closing()]],
  ],
  [
    "speaker dom {\n  title: h\n}\nsay as dom prose speaker.title, instant",
    ["T", ['say "T" as dom "T" [prose]', closing()]],
  ],
  [
    'speaker dom {\n  title: h\n  displayName: speaker.title\n}\nsay as dom "a", instant',
    ["T", ['say "a" as dom "T"', closing()]],
  ],
  // A presentation's own read of `speaker`, through the temporary that holds the prepared message's speaker; without a
  // default speaker it has none.
  [
    'speaker dom {\n  title: h\n}\nsay as dom prose(font: speaker.title) "a", instant',
    ["serif", ['say "a" as dom "serif" [prose font="serif"]', closing()]],
  ],
  [
    'speaker dom {\n  title: "serif"\n}\nif h {\n  speaker dom\n}\nsay prose(font: speaker.title) "a", instant',
    [true, ['say "a" as dom "serif" [prose font="serif"]', closing()]],
    [false, [fault("TSR071", "read", "font: «speaker».title")]],
  ],
  // A speaker's name read as a global, and its property, also through a variable (V30 §16: `<speaker dom>`).
  [
    "speaker dom {\n  title: h\n}\nsay dom.title, instant\nsay dom, instant",
    ["T", ['say "T"', 'say "<speaker dom>"', closing()]],
  ],
  [
    "speaker dom {\n  title: h\n}\nlet who = dom\nsay who.displayName, instant",
    ["T", ['say "T"', closing()]],
  ],
  // A store into a speaker's property through its name, checked at the store, also in a construct.
  [
    "speaker dom {}\ndom.defaultSaySkippable = h\nsay dom, instant",
    [
      false,
      ['say "<speaker dom>"', closing()],
      { speakers: { dom: { defaultSaySkippable: false } } },
    ],
    [3, [fault("TSR050", "property", "dom.defaultSaySkippable")]],
  ],
  [
    'speaker dom {\n  title: "T"\n}\nif h {\n  dom.title = "U"\n}\nsay dom.title, instant',
    [true, ['say "U"', closing()], { speakers: { dom: { title: "U" } } }],
    [false, ['say "T"', closing()], { speakers: { dom: { title: "T" } } }],
  ],
  // An alias is always text (#4299): one nothing gives reads "", and a value of another kind fails where it is stored,
  // as a start value and through a receiver the compiler cannot know.
  ['speaker dom {\n  title: "T"\n}\nsay "[${dom.alias}]", instant', [1, ['say "[]"', closing()]]],
  [
    'speaker dom {\n  title: "T"\n  alias: h\n}\nsay dom.alias, instant',
    ["pup", ['say "pup"', closing()]],
    [3, [fault("TSR058", "setting", "alias: h")]],
  ],
  [
    'speaker dom {\n  title: "T"\n}\nfunction rename(s) {\n  s.alias = h\n}\nrename(dom)\nsay dom.alias, instant',
    ["x", ['say "x"', closing()]],
    [null, [fault("TSR058", "property", "s.alias"), stack(["rename", "rename(dom)"])]],
  ],
];

/**
 * The plays of `files` on `generate`'s code with each case's `h` that do not give their lines and stores; each case
 * compared is added to `compared`.
 */
async function wrongOf(
  files: Files,
  cases: readonly Case[],
  compared: Compared<Case>,
  generate: typeof releasing = releasing,
): Promise<string[]> {
  const project = Object.entries(files).map(([path, source]) => ({ path, source }));
  const label = JSON.stringify(files);
  const result = compileProject(project, HOST);
  const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
  if (result.plan === null || errors.length > 0)
    return [`${label}: ${errors.map((error) => error.code).join(", ")}`];
  const plan = result.plan;
  const wrong: string[] = [];
  if (moduleBindings(generateJavaScript(plan).module).most > NATIVE_BINDINGS)
    wrong.push(`${label}: native bindings`);
  const names = checkNamesAgainstPlan(plan);
  if (names.length > 0) wrong.push(`${label}: names ${names.join("; ")}`);
  const build = await loadPlay(plan, generate(plan));
  for (const row of cases) {
    const [h, lines, stores] = row;
    const trace = playTrace({
      build,
      fresh: { seed: 7, globals: { h, g: 1 } },
      operations: [{ kind: "run" }],
    });
    const message = wrongLines(trace, files, lines, stores);
    if (message !== null) wrong.push(`${label} (${JSON.stringify(h)}): ${message}`);
    compared.add(row);
  }
  return wrong;
}

test("each program with speakers gives the says, speakers, warnings and faults V30 §37 gives, and its names are the plan's", async () => {
  const wrong: string[] = [];
  const compared = new Compared(declaredCases<Case>(PROGRAMS, 1));
  for (const [source, ...cases] of PROGRAMS)
    wrong.push(...(await wrongOf({ "main.tease": `${source}\nexit` }, cases, compared)));
  assert.deepEqual(wrong, []);
  // Each play of each program as declared was compared, once.
  assert.equal(compared.wrong(), null);
});

test("a message inside another one reads its own speaker, in its text and its pacing, and the outer one its own after it", async () => {
  const files = {
    "main.tease":
      'speaker mia {\n  title: "M"\n  pace: 0 s\n}\nspeaker rex {\n  title: h\n}\nsay as rex "${say as mia ("I am ${speaker.title}", speaker.pace).text}, says ${speaker.title}", instant\nexit',
  };
  const cases: readonly Case[] = [
    ["R", ['say "I am M" as mia "M"', 'say "I am M, says R" as rex "R"', closing()]],
  ];
  const compared = new Compared(declaredCases<Case>([["main.tease", ...cases]], 1));
  assert.deepEqual(await wrongOf(files, cases, compared), []);
  assert.equal(compared.wrong(), null);
});

test("a declaration in another file runs at the startup at its own file's place, its region a stub under the option", async () => {
  // The session sets a speaker up at its start in the globals' order, `main.tease` first, then the other files (V30 §37,
  // V30 §12); `.first` of an empty list fails (V30 §16).
  const files = {
    "main.tease": 'say as dom "a", instant\nexit',
    "cast.tease": "speaker dom {\n  title: h.first\n}",
  };
  const cases: readonly Case[] = [
    [{ kind: "list", items: [1] }, ['say "a" as dom "1"', closing()]],
    [{ kind: "list", items: [] }, [fault("TSR018", "read", "h.first", { file: "cast.tease" })]],
  ];
  const compared = new Compared(declaredCases<Case>([["cast.tease", ...cases]], 1));
  assert.deepEqual(
    await wrongOf(files, cases, compared, (plan) =>
      generateJavaScript(plan, { unadmitted: "stop" }),
    ),
    [],
  );
  assert.equal(compared.wrong(), null);
});
