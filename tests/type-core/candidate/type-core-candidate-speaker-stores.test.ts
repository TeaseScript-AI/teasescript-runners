// A store through a speaker's name into a built-in field on the candidate route (#2819, cut 1): each row states today's
// answer and the candidate's before either compiler runs (`type-core-answer-pairs.ts`), the product's by its tables
// (today's as today's checker gives it, the candidate's by the field's domain, `judged`), the others as written.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import { FIXED_NULL, FIXED_UNKNOWN } from "../../../src/speaker-terms.js";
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

const GENDER_OPEN = "a store into a speaker's gender that is not known text (#2819)";
const NOT_TAKEN = "a store into a speaker's field that it may not take";
const OWN = "a store into a speaker's own property";
const OPERAND = "this operand";

/**
 * The kinds of value a store in the product takes: the lines before the store, the stored expression, its kind (a
 * value the compiler cannot know is `unknown`) and whether it shows a host value in its text (`${…}`), which the
 * route's C11 rule warns about as it does in any text (`ROUTE_OPERAND_RULES`, `shown`).
 */
const VALUES: readonly {
  readonly name: string;
  readonly before: readonly string[];
  readonly value: string;
  readonly kind: string;
  readonly interpolated?: true;
}[] = [
  { name: "text", before: [], value: '"Ann"', kind: "string" },
  { name: "a whole number", before: [], value: "3", kind: "integer" },
  { name: "a boolean", before: [], value: "true", kind: "boolean" },
  { name: "null", before: [], value: "null", kind: "null" },
  { name: "a list of text", before: [], value: '["Ann"]', kind: "string[]" },
  { name: "a list of whole numbers", before: [], value: "[3]", kind: "integer[]" },
  { name: "an object", before: [], value: "{a: 1}", kind: "object" },
  { name: "a host value", before: [], value: "hostValue", kind: "unknown" },
  {
    name: "text showing a host value",
    before: [],
    value: '"A${hostValue}"',
    kind: "string",
    interpolated: true,
  },
  { name: "a variable's text", before: ['let t = "Ann"'], value: "t", kind: "string" },
  { name: "a load of text", before: [], value: 'load "k", default: "Ann"', kind: "string" },
];

/**
 * What a store of a value of `kind` into `field` is, by the field's domain: it `fits`, or it is today's error (`today's
 * error`: a name or title that cannot show it, V30 §16; a skip default of another kind, ADR 0018), V30 §37's error
 * that a term holds text and a name list a `string[]` (`fixed type`), a warning that the runtime checks it (`checked`:
 * ADR 0021 rule 1.10), or refused by its reason. One field per domain class of `SPEAKER_FIELD_DOMAINS`.
 */
function judged(
  field: string,
  kind: string,
): "fits" | "today's error" | "fixed type" | "checked" | { readonly refused: string } {
  const shows = ["string", "integer", "boolean", "null"].includes(kind);
  switch (field) {
    case "firstName":
      return shows ? "fits" : kind === "unknown" ? "checked" : "today's error";
    case "defaultSaySkippable":
      return kind === "boolean" ? "fits" : kind === "unknown" ? "checked" : "today's error";
    case "alias":
      return kind === "string" ? "fits" : { refused: NOT_TAKEN };
    case "color":
      return kind === "string" || kind === "null" ? "fits" : { refused: NOT_TAKEN };
    case "gender":
      return kind === "string" ? "fits" : { refused: GENDER_OPEN };
    case "heShe":
    case "petNames": {
      const fitting = field === "heShe" ? "string" : "string[]";
      if (kind === "null") return { refused: FIXED_NULL };
      if (kind === "unknown") return { refused: FIXED_UNKNOWN };
      return kind === fitting ? "fits" : "fixed type";
    }
    case "bubble":
      return { refused: "a store into a speaker's presentation options" };
    default:
      throw new Error(`no domain class for ${field}`);
  }
}

/** The kind names differ from CORE_WORDS only in giving the element type of a list (#2819). */
const TODAY_WORDS: Readonly<Record<string, string>> = {
  string: "text (string)",
  integer: "a whole number (integer)",
  boolean: "true or false (boolean)",
  null: "null",
  "string[]": "a list (string[])",
  "integer[]": "a list (integer[])",
  object: "an object",
};
const CORE_WORDS: Readonly<Record<string, string>> = {
  ...TODAY_WORDS,
  "string[]": "a list",
  "integer[]": "a list",
};
const OUTSIDE =
  "'hostValue' comes from outside the script, so its type is known only when the script runs.";
/** C11's warning for a `${hostValue}` (`ROUTE_OPERAND_RULES`, `shown`). */
const SHOWN_HOST = `'\${hostValue}' shows its value as text, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. ${OUTSIDE}`;
/** The warning of a store whose value the runtime checks (`checked`), by the field. */
const CHECKED: Readonly<Record<string, string>> = {
  firstName: `The speaker's firstName shows its value as text, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error where a message shows the speaker's firstName. ${OUTSIDE}`,
  defaultSaySkippable: `defaultSaySkippable is true or false (boolean), but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. ${OUTSIDE}`,
};

/**
 * Today's checker's diagnostics for a store of `kind` into `field`, at the value (`at`), in `words`: for `alias`, a text
 * place's (#4299), through `receiver`, whose value `value` is written.
 */
function todayOf(
  field: string,
  kind: string,
  at: string,
  words = TODAY_WORDS,
  receiver = "",
  value = "",
): Written[] {
  if (field === "alias" && kind !== "string" && kind !== "unknown") {
    const fix =
      kind === "integer" || kind === "boolean"
        ? ` To show it as text, write "\${${value}}".`
        : ' Use text, or "" for no alias.';
    return [
      [
        "error",
        "TSV041",
        at,
        `'${receiver}.alias' holds text (string), so it cannot be set to ${words[kind]!}.${fix}`,
      ],
    ];
  }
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

/** V30 §37's error of a term or name list (`fixed type`), by the core's words. */
function fixedType(field: string, kind: string): string {
  const rule =
    field === "heShe"
      ? "The speaker's heShe takes text (string)"
      : `The speaker's ${field} is a list of text (string[])`;
  // (a name list's error names its elements where they are known; a term's names the list)
  return kind === "integer[]" && field === "petNames"
    ? `${rule}, but its elements are whole numbers.`
    : `${rule}, but this is ${CORE_WORDS[kind]!}.`;
}

/** Both routes use the field's domain for firstName and defaultSaySkippable (#2819). */
function productPair(
  files: ProjectFiles,
  field: string,
  value: (typeof VALUES)[number],
  receiver: string,
): Pair {
  const at = `${receiver}.${field} = «${value.value}»`;
  const today = todayOf(field, value.kind, at, TODAY_WORDS, receiver, value.value);
  const verdict = judged(field, value.kind);
  if (typeof verdict === "object")
    return {
      today: stated(files, today),
      candidate: stated(files, { refused: verdict.refused, at }),
    };
  const checked: Written[] =
    verdict === "checked" ? [["warning", "TSV043", at, CHECKED[field]!]] : [];
  const own: Written[] =
    verdict === "fixed type"
      ? [["error", "TSV043", at, fixedType(field, value.kind)]]
      : [...todayOf(field, value.kind, at, CORE_WORDS), ...checked];
  const shown: Written[] =
    value.interpolated === true
      ? [["warning", "TSV042", `${receiver}.${field} = "A\${«hostValue»}"`, SHOWN_HOST]]
      : [];
  const candidate = stated(files, [...own, ...shown]);
  return {
    today:
      field === "firstName" || field === "defaultSaySkippable" ? candidate : stated(files, today),
    candidate,
  };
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
    const key = `${typeof verdict === "object" ? verdict.refused : verdict} ${value.interpolated === true}`;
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
    // (through a parameter without a written type, a store that fits: no diagnostic on either)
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
          'f("Ann")',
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
const NO_FIELD = (field: string) =>
  `Speaker 'player' has no '${field}': no assignment or copy of the player profile gives it one. Copy the player profile before this line, as in 'player.copyFrom(playerProfile)' at the start of the script, or assign 'player.${field}' first.`;
const HOST_PLAYER = ["player", "hostValue"];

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
  {
    name: "a compound store through a grouped name with no store before",
    files: main(["(player).firstName += hostValue"]),
    globals: HOST_PLAYER,
    today: [["error", "TSV043", "(player).«firstName»", NO_FIELD("firstName")]],
    candidate: { refused: OPERAND, at: "+= «hostValue»" },
  },
  {
    name: "a compound skip default through a grouped name with no store before",
    files: main(["(player).defaultSaySkippable -= hostValue"]),
    globals: HOST_PLAYER,
    today: [["error", "TSV043", "(player).«defaultSaySkippable»", NO_FIELD("defaultSaySkippable")]],
    candidate: { refused: OPERAND, at: "-= «hostValue»" },
  },
  {
    name: "a misfit through a grouped name",
    files: main(["(player).firstName = {a: 1}"]),
    globals: HOST_PLAYER,
    today: [["error", "TSV042", "{a: 1}", "The speaker's firstName cannot be an object."]],
    candidate: { refused: OPERAND, at: "{a: 1}" },
  },
  {
    name: "a host value through the bare name, beside the grouped forms",
    files: main(["player.firstName = hostValue"]),
    globals: HOST_PLAYER,
    today: directStore,
    candidate: directStore,
  },
  // (the bare store is admitted, so the first refusal is the grouped store's, where the base's was the bare one's)
  {
    name: "a bare store before a grouped one: the refusal at the grouped store",
    files: main(["player.firstName = hostValue", "(player).title = {a: 1}"]),
    globals: HOST_PLAYER,
    today: [["error", "TSV042", "{a: 1}", "The speaker's title cannot be an object."]],
    candidate: { refused: OPERAND, at: "{a: 1}" },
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
  // (past the screen, which refuses a compound store first: the gate refuses the field's diagnostic of a store the
  // syntax does not take as one, `speakerStore`)
  {
    name: "past the screen, the gate refuses a compound store's field diagnostic",
    files: [{ path: "main.tease", source: "player.firstName += hostValue\nexit\n" }],
    today: [["error", "TSV043", "player.«firstName»", NO_FIELD("firstName")]],
    candidate: { refused: OPERAND, at: "+= «hostValue»" },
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
