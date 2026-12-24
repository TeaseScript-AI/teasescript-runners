// A store through a speaker's name into a built-in field on the candidate route (#2819): each row states today's
// answer and the candidate's before either compiler runs (`type-core-answer-pairs.ts`), the product's by its tables
// (both by the field's domain, `judged`, but a refused one, which today's checker answers as it does), the others as
// written.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { DiagnosticSeverity } from "../../../src/diagnostics.js";
import { coreOutcome } from "../../../src/type-inference/core/backend.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import {
  answer,
  differences,
  sideDifferences,
  type Pair,
} from "../../helpers/type-core-answer-pairs.js";
import { MODES, inMode } from "../../helpers/type-core-oracles-modes.js";
import {
  observed,
  routed,
  routedAnswer,
  stated,
  type ProjectFiles,
  type Written,
  type WrittenRefusal,
} from "../../helpers/type-core-speaker-route.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const OWN = "a store into a speaker's own property";

/**
 * The kinds of value a store in the product takes: the lines before the store, the stored expression, its kind (a
 * value the compiler cannot know is `unknown`), whether it shows a host value in its text (`${…}`), which the
 * route's C11 rule warns about as it does in any text (`ROUTE_OPERAND_RULES`, `shown`), and how a colour's error names a
 * value the compiler knows (`shown`): a scalar by its quoted text, another value by its kind ("Authored colours", V30 §37).
 */
const VALUES: readonly {
  readonly name: string;
  readonly before: readonly string[];
  readonly value: string;
  readonly kind: string;
  readonly interpolated?: true;
  readonly shown?: string;
}[] = [
  { name: "text", before: [], value: '"Ann"', kind: "string", shown: '"Ann"' },
  { name: "a whole number", before: [], value: "3", kind: "integer", shown: '"3"' },
  { name: "a boolean", before: [], value: "true", kind: "boolean", shown: '"true"' },
  { name: "null", before: [], value: "null", kind: "null" },
  { name: "a list of text", before: [], value: '["Ann"]', kind: "string[]", shown: "a list" },
  { name: "a list of whole numbers", before: [], value: "[3]", kind: "integer[]", shown: "a list" },
  { name: "an object", before: [], value: "{a: 1}", kind: "object" },
  { name: "a host value", before: [], value: "hostValue", kind: "unknown" },
  {
    name: "text showing a host value",
    before: [],
    value: '"A${hostValue}"',
    kind: "string",
    interpolated: true,
  },
  {
    name: "a variable's text",
    before: ['let t = "Ann"'],
    value: "t",
    kind: "string",
    shown: '"Ann"',
  },
  { name: "a load of text", before: [], value: 'load "k", default: "Ann"', kind: "string" },
];

/**
 * A store of `kind` into `field` by its domain, one field per class: it `fits`, or it is the error of a name or title
 * that cannot show it or of the skip default (`today's error`), V30 §37's error that the field takes other kinds,
 * `null` included (`takes`), or a warning that the runtime checks it (`checked`, ADR 0021 rule 1.10). A colour takes
 * every value ("Authored colours").
 */
function judged(field: string, kind: string): "fits" | "today's error" | "takes" | "checked" {
  const shows = ["string", "integer", "boolean", "null"].includes(kind);
  switch (field) {
    case "firstName":
      return shows ? "fits" : kind === "unknown" ? "checked" : "today's error";
    case "defaultSaySkippable":
      return kind === "boolean" ? "fits" : kind === "unknown" ? "checked" : "today's error";
    case "color":
      return "fits";
    case "alias":
    case "gender":
    case "heShe":
    case "petNames":
    case "bubble": {
      const fitting = {
        alias: ["string"],
        gender: ["string"],
        heShe: ["string"],
        petNames: ["string[]"],
        bubble: ["object", "null"],
      }[field];
      if (kind === "unknown") return "checked";
      return fitting.includes(kind) ? "fits" : "takes";
    }
    default:
      throw new Error(`no domain class for ${field}`);
  }
}

/** How the core's diagnostics name each kind of `VALUES` (a list without its element type, #2819). */
const CORE_WORDS: Readonly<Record<string, string>> = {
  string: "text (string)",
  integer: "a whole number (integer)",
  boolean: "true or false (boolean)",
  null: "null",
  "string[]": "a list",
  "integer[]": "a list",
  object: "an object",
};
const OUTSIDE =
  "'hostValue' comes from outside the script, so its type is known only when the script runs.";
/** C11's warning for a `${hostValue}` (`ROUTE_OPERAND_RULES`, `shown`). */
const SHOWN_HOST = `'\${hostValue}' shows its value as text, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. ${OUTSIDE}`;
/** The warning of a store whose value the runtime checks (`checked`), by the field. */
const checkedAt = (rule: string) =>
  `${rule}, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. ${OUTSIDE}`;
const CHECKED: Readonly<Record<string, string>> = {
  firstName: checkedAt("The speaker's firstName shows its value as text"),
  defaultSaySkippable: checkedAt("defaultSaySkippable is true or false (boolean)"),
  alias: checkedAt("The speaker's alias takes text (string)"),
  gender: checkedAt("The speaker's gender takes text (string)"),
  heShe: checkedAt("The speaker's heShe takes text (string)"),
  petNames: checkedAt("The speaker's petNames is a list of text (string[])"),
  bubble: checkedAt("The speaker's bubble takes an object or null"),
};

/**
 * The error of a store of `kind` into a name or title that cannot show it, or into the skip default, at the value
 * (`at`), in `words`.
 */
function textOrSkipError(field: string, kind: string, at: string, words = CORE_WORDS): Written[] {
  if (field === "firstName" && kind.endsWith("[]"))
    return [
      [
        "error",
        "TSV040",
        at,
        'A list cannot be the speaker\'s firstName. Select one element with "${list}" or list.random.',
      ],
    ];
  if (field === "firstName" && kind === "object")
    return [["error", "TSV042", at, "The speaker's firstName cannot be an object."]];
  if (field === "defaultSaySkippable" && kind !== "boolean" && kind !== "unknown")
    return [
      [
        "error",
        "TSV043",
        at,
        `defaultSaySkippable is true or false (boolean), but this is ${words[kind]!}.`,
      ],
    ];
  return [];
}

/** V30 §37's error of a field that takes other kinds (`takes`), by the core's words. */
function takesOther(field: string, kind: string): string {
  const rule =
    field === "petNames"
      ? "The speaker's petNames is a list of text (string[])"
      : field === "bubble"
        ? "The speaker's bubble takes an object or null"
        : `The speaker's ${field} takes text (string)`;
  // (a name list's error names its elements where they are known; a term's names the list)
  return kind === "integer[]" && field === "petNames"
    ? `${rule}, but its elements are whole numbers.`
    : `${rule}, but this is ${CORE_WORDS[kind]!}.${field === "alias" && kind === "null" ? ' Use text, or "" for no alias.' : ""}`;
}

/**
 * Both routes use the field's domain; a colour a known scalar's text is not is the error its declaration gets
 * (`knownPresentationDiagnostics`).
 */
function productPair(
  files: ProjectFiles,
  field: string,
  value: (typeof VALUES)[number],
  receiver: string,
): Pair {
  const at = `${receiver}.${field} = «${value.value}»`;
  const verdict = judged(field, value.kind);
  const checked: Written[] =
    verdict === "checked" ? [["warning", "TSV043", at, CHECKED[field]!]] : [];
  const own: Written[] =
    verdict === "takes"
      ? [["error", "TSV043", at, takesOther(field, value.kind)]]
      : [...textOrSkipError(field, value.kind, at, CORE_WORDS), ...checked];
  const colour: Written[] =
    field === "color" && value.shown !== undefined
      ? [
          [
            "error",
            "TSC008",
            at,
            `A message's color must be a CSS colour, such as "#336699", not ${value.shown}.`,
          ],
        ]
      : [];
  const shown: Written[] =
    value.interpolated === true
      ? [["warning", "TSV042", `${receiver}.${field} = "A\${«hostValue»}"`, SHOWN_HOST]]
      : [];
  const candidate = stated(files, [...own, ...colour, ...shown]);
  return { today: candidate, candidate };
}

const PRODUCT_FIELDS = [
  "firstName",
  "defaultSaySkippable",
  "alias",
  "color",
  "gender",
  "heShe",
  "petNames",
  "bubble",
];
const VERA = ["speaker vera {", '  firstName: "Vera"', "}"];
const indented = (lines: readonly string[]) => lines.map((line) => `  ${line}`);

/** Where a store stands: its receiver and the source around its lines. */
const POSITIONS: readonly {
  readonly name: string;
  readonly receiver: string;
  readonly around: (lines: readonly string[]) => readonly string[];
}[] = [
  { name: "at top level", receiver: "player", around: (lines) => lines },
  {
    name: "in a function",
    receiver: "player",
    around: (lines) => ["function f {", ...indented(lines), "}", "f()"],
  },
  {
    name: "in a function called twice",
    receiver: "player",
    around: (lines) => ["function f {", ...indented(lines), "}", "f()", "f()"],
  },
  {
    name: "in an if",
    receiver: "player",
    around: (lines) => ["if hostValue == 1 {", ...indented(lines), "}"],
  },
  {
    name: "in an else-if link",
    receiver: "player",
    around: (lines) => [
      "if hostValue == 1 {",
      '  say "one"',
      "} else if hostValue == 2 {",
      ...indented(lines),
      "}",
    ],
  },
  {
    name: "in a for loop",
    receiver: "player",
    around: (lines) => ["for i in [1, 2] {", ...indented(lines), "}"],
  },
  { name: "through a declared speaker", receiver: "vera", around: (lines) => [...VERA, ...lines] },
  {
    name: "through a declared speaker, in a function",
    receiver: "vera",
    around: (lines) => [...VERA, "function f {", ...indented(lines), "}", "f()"],
  },
];

const HOST = ["hostValue"];
const main = (lines: readonly string[]): ProjectFiles => [
  { path: "main.tease", source: `${lines.join("\n")}\nsay "done"\nexit\n` },
];

/** Today's answer and the candidate's for `files` under `globals`. */
function real(files: ProjectFiles, globals: readonly string[] = HOST): Pair {
  const options = { globals };
  return {
    today: answer(() => compileProject(files, options), files),
    candidate: routedAnswer(files, options),
  };
}

/** The product's rows of `field`: every value at top level, and at each other position one value of each verdict. */
function productRows(field: string): { name: string; files: ProjectFiles; pair: Pair }[] {
  const verdicts = new Map<string, (typeof VALUES)[number]>();
  for (const value of VALUES) {
    const verdict = judged(field, value.kind);
    const key = `${verdict} ${value.interpolated === true}`;
    if (!verdicts.has(key)) verdicts.set(key, value);
  }
  return POSITIONS.flatMap((position) =>
    (position === POSITIONS[0] ? VALUES : [...verdicts.values()]).map((value) => {
      const files = main(
        position.around([...value.before, `${position.receiver}.${field} = ${value.value}`]),
      );
      return {
        name: `${field} = ${value.name} ${position.name}`,
        files,
        pair: productPair(files, field, value, position.receiver),
      };
    }),
  );
}

for (const field of PRODUCT_FIELDS)
  test(`a store through a speaker's name into ${field} gives its row's pair, stated before either compiler runs`, () => {
    const failures: string[] = [];
    for (const row of productRows(field)) {
      const actual = real(row.files);
      const found = differences(row.pair, actual);
      // differences compares a multiset. The skip default's error precedes its interpolation warning.
      if ("items" in row.pair.today && row.pair.today.items.length > 1)
        assert.deepEqual(actual, row.pair, row.name);
      if (found.length > 0) failures.push(`${row.name}: ${found.join("; ")}`);
    }
    // (each mode at top level: the screen is the same in every mode, the analysis is not)
    for (const mode of MODES)
      for (const value of VALUES) {
        const files = main([...value.before, `player.${field} = ${value.value}`]);
        const found = sideDifferences(
          "candidate",
          productPair(files, field, value, "player").candidate,
          inMode(mode, () => routedAnswer(files, { globals: HOST })),
        );
        if (found.length > 0)
          failures.push(`${field} = ${value.name} in ${JSON.stringify(mode)}: ${found.join("; ")}`);
      }
    // (through a parameter without a written type, a store that fits: no diagnostic on either; a colour's is one)
    if (judged(field, "string") === "fits")
      for (const [receiver, before] of [
        ["player", []],
        ["vera", VERA],
      ] as const) {
        const files = main([
          ...before,
          "function f(v) {",
          `  ${receiver}.${field} = v`,
          "}",
          field === "color" ? 'f("#336699")' : 'f("Ann")',
        ]);
        const found = differences(
          { today: stated(files, []), candidate: stated(files, []) },
          real(files),
        );
        if (found.length > 0)
          failures.push(`${field} through ${receiver}'s untyped parameter: ${found.join("; ")}`);
      }
    assert.deepEqual(failures, []);
  });

/**
 * The rows written out: speakers declared elsewhere in the project (V30 §37: a declaration names its speaker in the
 * whole project, wherever it stands), a host value named `player`, the grouped receivers that keep the base's operand
 * refusal, the written transfer whose argument check the plan keeps, and the gate past the screen. `globals` is
 * `hostValue` alone where it is left out.
 */
interface Witness {
  readonly name: string;
  readonly files: ProjectFiles;
  readonly globals?: readonly string[];
  readonly today: readonly Written[];
  readonly candidate: readonly Written[] | WrittenRefusal;
  /** The candidate's route: past the screen, with the answers' gate (`coreOutcome(request)`). */
  readonly pastScreen?: true;
  /** Each host value's run of the route's plan: the failure it stops at (`code@line`) or `null`, and the texts it says. */
  readonly runs?: readonly (readonly [
    SerializableRuntimeValue,
    string | null,
    readonly string[],
  ])[];
}

/** A project of these files, `main.tease` first, as the compiler takes it. */
const project = (files: readonly (readonly [string, string])[]): ProjectFiles =>
  [...files]
    .sort(([a], [b]) => (a === "main.tease" ? -1 : b === "main.tease" ? 1 : 0))
    .map(([path, source]) => ({ path, source }));
const DECLARED_AT: readonly (readonly [string, readonly (readonly [string, string])[]])[] = [
  ["in an if", [["main.tease", 'if hostValue == 1 {\n  speaker vera { firstName: "Vera" }\n}\n']]],
  [
    "in a switch arm",
    [
      [
        "main.tease",
        'switch hostValue {\n  case 1 {\n    speaker vera { firstName: "Vera" }\n  }\n}\n',
      ],
    ],
  ],
  [
    "in a function of another file",
    [
      ["cast.tease", 'function cast {\n  speaker vera { firstName: "Vera" }\n}\n'],
      ["main.tease", ""],
    ],
  ],
];
/** The error of a compound store's read of a field no way gave before it (V30 §37); its own store names no source. */
const NOT_YET: Readonly<Record<string, string>> = {
  firstName:
    "Speaker 'player' has no 'firstName' yet here: nothing copies the player profile or assigns 'firstName' before this line runs. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.firstName' first.",
  defaultSaySkippable:
    "Speaker 'player' has no 'defaultSaySkippable' yet here: nothing assigns 'defaultSaySkippable' before this line runs. Assign it before this line, as in 'player.defaultSaySkippable = ...'.",
};
const PLUS_HOST = `'+' needs a number, text (string), a duration, a calendar duration, an angle, or a list, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. ${OUTSIDE}`;
const MINUS_HOST = `'-' needs a number, a duration, a calendar duration, an angle, a date, or an absolute date and time, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'hostValue' is a number, a duration, a calendar duration, an angle, a date, or an absolute date and time first. ${OUTSIDE}`;
/** A compound store of the host value into `player.firstName` before any store, the read's place as `target` marks it. */
const compoundFirstName = (target: string): readonly Written[] => [
  ["warning", "TSV043", "+= «hostValue»", PLUS_HOST],
  ["warning", "TSV043", "+= «hostValue»", CHECKED["firstName"]!],
  ["error", "TSV043", target, NOT_YET["firstName"]!],
];
const HOST_PLAYER = ["player", "hostValue"];
const TITLE_MAY_LACK =
  "'vera' may not have property 'title' here. If it does not, the Tease stops with an error at this line. Assign 'vera.title' before this line. 'vera' is a speaker, whose properties are known only when the script runs.";
const declaredTitleReads: readonly Written[] = [
  [
    "warning",
    "TSV043",
    "«vera.title» +=",
    "'+' needs text (string), but 'vera.title' may be a value of another type here. If it is, the Tease stops with an error at this line. Check that 'vera.title' is text (string) first. The type of 'vera.title' is known only when the script runs.",
  ],
  ["warning", "TSV043", "«vera.title» +=", TITLE_MAY_LACK],
  [
    "warning",
    "TSV042",
    "${«vera.title»}",
    "'${vera.title}' shows its value as text, but 'vera.title' may be a value of another type here. If it is, the Tease stops with an error at this line. The type of 'vera.title' is known only when the script runs.",
  ],
  ["warning", "TSV043", "${«vera.title»}", TITLE_MAY_LACK],
];

const directStore: readonly Written[] = [
  ["warning", "TSV043", "= «hostValue»", CHECKED["firstName"]!],
];
const forwardedStore: readonly Written[] = [
  [
    "warning",
    "TSV041",
    "forward(«hostValue»)",
    `'v' is declared as text (string), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. Check 'hostValue' first, as in 'if hostValue is string { forward(hostValue) }'. ${OUTSIDE}`,
  ],
];

const WITNESSES: readonly Witness[] = [
  ...DECLARED_AT.flatMap(([name, files]): Witness[] => {
    const withStore = (store: string) =>
      project(
        files.map(([path, source]) => [
          path,
          path === "main.tease" ? `${source}${store}\nsay as vera "shown"\nexit\n` : source,
        ]),
      );
    return [
      {
        name: `a store through a speaker declared ${name}`,
        files: withStore('vera.title = "Dr"'),
        today: [],
        candidate: [],
        runs: [[1, null, ["shown"]]],
      },
      {
        name: `a store into its own property, the speaker declared ${name}`,
        files: withStore("vera.score = 2"),
        today: [],
        candidate: { refused: OWN, at: "vera.score" },
      },
    ];
  }),
  // (the screen reads the name as the speaker's, so a store into its own property is refused by name, where the base
  // walked it as the host value's: the stated exception of #2819 cut 1)
  {
    name: "a host value named player leaves a store into the speaker's own property refused",
    files: main(["player.score = 4"]),
    globals: HOST_PLAYER,
    today: [],
    candidate: { refused: OWN, at: "player.score" },
  },
  // (a compound store reads the field first, which no way gave it here, V30 §37; a grouped name is the bare one)
  {
    name: "a compound store through a grouped name with no store before",
    files: main(["(player).firstName += hostValue"]),
    globals: HOST_PLAYER,
    today: compoundFirstName("(player).«firstName»"),
    candidate: compoundFirstName("(player).«firstName»"),
  },
  {
    name: "a compound skip default through a grouped name with no store before",
    files: main(["(player).defaultSaySkippable -= hostValue"]),
    globals: HOST_PLAYER,
    today: [
      ["warning", "TSV043", "-= «hostValue»", MINUS_HOST],
      ["warning", "TSV043", "-= «hostValue»", CHECKED["defaultSaySkippable"]!],
      ["error", "TSV043", "(player).«defaultSaySkippable»", NOT_YET["defaultSaySkippable"]!],
    ],
    candidate: [
      ["warning", "TSV043", "-= «hostValue»", MINUS_HOST],
      ["warning", "TSV043", "-= «hostValue»", CHECKED["defaultSaySkippable"]!],
      ["error", "TSV043", "(player).«defaultSaySkippable»", NOT_YET["defaultSaySkippable"]!],
    ],
  },
  {
    name: "a misfit through a grouped name",
    files: main(["(player).firstName = {a: 1}"]),
    globals: HOST_PLAYER,
    today: [["error", "TSV042", "{a: 1}", "The speaker's firstName cannot be an object."]],
    candidate: [["error", "TSV042", "{a: 1}", "The speaker's firstName cannot be an object."]],
  },
  {
    name: "a host value through the bare name, beside the grouped forms",
    files: main(["player.firstName = hostValue"]),
    globals: HOST_PLAYER,
    today: directStore,
    candidate: directStore,
  },
  // (a compound store reads the value a declaration gave and stores the result by the field's domain; its read and the
  // message's are warned as any read of a declared speaker's field is, which the run's value settles)
  {
    name: "a compound store into a title a declaration gave",
    files: main([
      'speaker vera { title: "Mistress" }',
      'vera.title += " Vera"',
      'say "${vera.title}"',
    ]),
    today: declaredTitleReads,
    candidate: declaredTitleReads,
    runs: [[1, null, ["Mistress Vera", "done"]]],
  },
  {
    name: "a bare store before a grouped one: each judged as the bare store is",
    files: main(["player.firstName = hostValue", "(player).title = {a: 1}"]),
    globals: HOST_PLAYER,
    today: [
      ...directStore,
      ["error", "TSV042", "{a: 1}", "The speaker's title cannot be an object."],
    ],
    candidate: [
      ...directStore,
      ["error", "TSV042", "{a: 1}", "The speaker's title cannot be an object."],
    ],
  },
  // (a store admitted through two written parameters: the plan keeps the outer one's argument check, TSR058)
  {
    name: "a store through a written parameter forwarded by another",
    files: main([
      "function writer(v: string) { player.firstName = v }",
      "function forward(v: string) { writer(v) }",
      "forward(hostValue)",
    ]),
    today: forwardedStore,
    candidate: forwardedStore,
    runs: [
      ["Ann", null, ["done"]],
      [3, "TSR058@3", []],
    ],
  },
  // (past the screen: the gate takes a compound store's field diagnostic as the screen takes the store, `speakerStore`)
  {
    name: "past the screen, the gate takes a compound store's field diagnostic",
    files: [{ path: "main.tease", source: "player.firstName += hostValue\nexit\n" }],
    today: compoundFirstName("player.«firstName»"),
    candidate: compoundFirstName("player.«firstName»"),
    pastScreen: true,
  },
];

/** A written row's pair, and its real answers. */
function witnessPairs(row: Witness): { expected: Pair; actual: Pair } {
  const globals = row.globals ?? HOST;
  const expected = {
    today: stated(row.files, row.today),
    candidate: stated(row.files, row.candidate),
  };
  if (row.pastScreen !== true) return { expected, actual: real(row.files, globals) };
  const options = { globals };
  return {
    expected,
    actual: {
      today: answer(() => compileProject(row.files, options), row.files),
      candidate: answer(
        () =>
          compileProjectWithBackend(row.files, options, {
            name: "core",
            analyze: (request) => coreOutcome(request),
          }),
        row.files,
      ),
    },
  };
}

for (const row of WITNESSES)
  test(`a written row gives its pair: ${row.name}`, () => {
    const { expected, actual } = witnessPairs(row);
    assert.deepEqual(differences(expected, actual), [], row.name);
    if (row.runs === undefined) return;
    const route = routed(row.files, { globals: row.globals ?? HOST });
    assert.ok("plan" in route && route.plan !== null, row.name);
    const source = row.files[0]!.source;
    for (const [value, failure, said] of row.runs) {
      const ran = observed(route.plan, source, value);
      assert.deepEqual(
        [ran.failure, ran.said.map((message) => JSON.parse(message).text)],
        [failure, said],
        `${row.name} with ${JSON.stringify(value)}`,
      );
    }
  });

// (`gender` holds text, which the runtime checks where it is set, V30 §37 and #7690; its diagnostics are the product's)
test("a host value stored into gender runs as text and fails as another value where it is set", () => {
  const files = main(["player.gender = hostValue"]);
  const route = routed(files, { globals: HOST });
  assert.ok("plan" in route && route.plan !== null);
  for (const [value, failure, said] of [
    ["female", null, ["done"]],
    [3, "TSR058@1", []],
  ] as const) {
    const ran = observed(route.plan, files[0]!.source, value);
    const texts = ran.said.map((message) => JSON.parse(message).text);
    assert.deepEqual([ran.failure, texts], [failure, said], JSON.stringify(value));
  }
});

// (V30 §37 "Authored colours": a stored option object's colours as its declaration's, a palette of known texts
// included; its other options, such as an `align` no message takes, are checked at each message that uses it)
test("a colour the compiler knows written into a stored bubble or prose, by name or in parentheses, is the error its declaration gets", () => {
  const notColour = (name: string, value: string) =>
    `A message's ${name} must be a CSS colour, such as "#336699", not ${value}.`;
  for (const [receiver, field] of [
    ["vera", "bubble"],
    ["vera", "prose"],
    ["(vera)", "bubble"],
  ]) {
    const files = main([
      ...VERA,
      'let shade = "blu"',
      'let palette = ["red", "blue"]',
      `${receiver}.${field} = ({ background: shade, color: palette, align: "sideways" })`,
    ]);
    assert.deepEqual(
      compileProject(files, { globals: HOST }).diagnostics.map((d) => [d.code, d.message]),
      [
        ["TSC008", notColour("background", '"blu"')],
        ["TSC008", notColour("color", "a list")],
      ],
      `${receiver}.${field}`,
    );
  }
  const declared = main(["speaker vera {", '  color: ["red", "blue"]', "}"]);
  assert.deepEqual(
    compileProject(declared, { globals: HOST }).diagnostics.map((d) => [d.code, d.message]),
    [["TSC008", notColour("color", "a list")]],
  );
});

// (ADR 0021 rule 1.9: a `null` the script itself can store into a field that takes none is a compile error naming the
// check, also read through parentheses; under that check it fits, and a value from outside keeps the setter's warning)
test("a null the script can store into a field that takes none is rule 1.9's error, and fits under its check", () => {
  for (const [field, start] of [
    ["heShe", '"she"'],
    ["gender", '"female"'],
    ["alias", '"pet"'],
    ["petNames", '["pet"]'],
    ["defaultSaySkippable", "true"],
  ] as const)
    for (const value of field === "heShe" ? ["nick", "(nick)"] : ["nick"]) {
      const lines = [`let nick = ${start}`, "if hostValue == 1 {", "  nick = null", "}"];
      const stored = compileProject(main([...lines, `player.${field} = ${value}`]), {
        globals: HOST,
      });
      assert.deepEqual(
        stored.diagnostics.map((d) => [d.severity, d.code, d.message.split(" or give")[0]]),
        [
          [
            "error",
            "TSV043",
            `'nick' must be checked for null before it is used here: it is set to null on line 3. ${
              value === "nick"
                ? `Check 'nick' first, as in 'if nick != null { player.${field} = nick }',`
                : `Keep '(nick)' in a new variable, as in 'let value = (nick)', and check it, as in 'if value != null { player.${field} = value }',`
            }`,
          ],
        ],
        `${field} = ${value}`,
      );
      const guarded = main([...lines, "if nick != null {", `  player.${field} = ${value}`, "}"]);
      assert.deepEqual(
        compileProject(guarded, { globals: HOST }).diagnostics,
        [],
        `${field} guarded`,
      );
    }
});

// (V30 §37: a field no way gave is an error where it is read; the message names a later store of it, never the
// compound's own, whose operand may run first, as an ask does)
test("a compound store's read of a field no way gave names a later store, never its own, also around an ask", () => {
  const VERA_V = 'speaker vera { displayName: "V" }';
  const NOT_YET_TITLE =
    "Speaker 'vera' has no 'title' yet here: nothing assigns 'title' or 'shortTitle' before this line runs.";
  const LATER = " Line 3 assigns 'title', but only later.";
  for (const [lines, late] of [
    [[VERA_V, 'vera.title += askText "Suffix?"'], false],
    [[VERA_V, 'vera.title += askText "Suffix?"', 'vera.title = "Dr"'], true],
    [[VERA_V, "say vera.title", 'vera.title = "Dr"'], true],
  ] as const) {
    const errors = compileProject(main(lines), { globals: HOST }).diagnostics.filter(
      (d) => d.code === "TSV043" && d.severity === DiagnosticSeverity.Error,
    );
    assert.equal(errors.length, 1, lines.join("; "));
    assert.ok(errors[0]!.message.startsWith(NOT_YET_TITLE), errors[0]!.message);
    if (late) assert.ok(errors[0]!.message.includes(LATER), errors[0]!.message);
    else assert.doesNotMatch(errors[0]!.message, /but only later/u);
  }
});
