// A store through a speaker's name into a built-in field (#2819), judged by the field's domain (V30 §37 and §16, ADR
// 0018), on the research route and the candidate route (`…-speaker-stores` holds that route's product). Each row states
// its answers before either compiler runs (`type-core-answer-pairs.ts`): the constructed rows by their tables, the
// others as written.

import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject, compileProjectWithBackend } from "../../../src/compiler.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { SPEAKER_FIELD_DOMAINS } from "../../../src/speaker-terms.js";
import { coreOutcome } from "../../../src/type-inference/core/backend.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import {
  answer,
  changes,
  differences,
  type Answer,
  type Sides,
} from "../../helpers/type-core-answer-pairs.js";
import {
  observed,
  routed,
  routedAnswer,
  stated,
  type ProjectFiles,
  type Written,
  type WrittenRefusal,
} from "../../helpers/type-core-speaker-route.js";
import { MODES, inMode } from "../../helpers/type-core-oracles-modes.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/**
 * A row's answers: `research`, the research route's (`coreOutcome(request, "past")`) in every mode; `today`, today's
 * checker gives the same; the candidate route gives the research route's, but its own refusal where `candidate` states
 * one and none here for `product`. `runs`: host values, each run's failure (`code@line`) or `null` and messages
 * (`shownAs`); the candidate's alike.
 */
interface Row {
  readonly name: string;
  readonly source: readonly string[];
  readonly research: readonly Written[] | WrittenRefusal;
  readonly today?: true;
  readonly runs?: readonly (readonly [
    SerializableRuntimeValue,
    string | null,
    readonly string[],
  ])[];
  readonly product?: true;
  readonly candidate?: WrittenRefusal;
}

const DIES = ["function die {", "  exit", "}"];

const UNION_READ = "this read of a written union";
/** Whether `field` takes listed kinds, which give its place a written type that takes a union's read. */
const writtenPlace = (field: string): boolean => SPEAKER_FIELD_DOMAINS.get(field)?.kind === "takes";
const LIST_NAME =
  'A list cannot be the speaker\'s firstName. Select one element with "${list}" or list.random.';
const OUTSIDE = "comes from outside the script, so its type is known only when the script runs.";

/** How a value of two known kinds reaches the store (F8); each form gives its kinds another certainty or mark. */
type Form =
  "through branches" | "through a written parameter" | "through a narrowing" | "under a guard";

/** The stored value's text in each form. */
const VALUE_OF: Readonly<Record<Form, string>> = {
  "through branches": "x",
  "through a written parameter": "v",
  "through a narrowing": "x",
  "under a guard": "relay(x)",
};

/**
 * A value of two known kinds `a` and `b` (of the union `type`) stored into `field`: through two branches, a written
 * parameter's one call (`contract.md#r4-458`), a narrowing that tests a third kind `c` (of `tested`) away, and a
 * written result under that test (`contract.md#section-3-2-guarded`); each with its first union type's place, or
 * `null`. The written forms take `written`'s kinds where `kinds` are not all spelled (an `object` leaves members open).
 */
function arrivals(
  field: string,
  kinds: readonly [string, string, string],
  [tested, c]: readonly [string, string],
  written: readonly [string, string, string] = kinds,
): readonly (readonly [form: Form, source: readonly string[], union: WrittenRefusal | null])[] {
  const sources = ([type, a, b]: readonly [string, string, string]) => {
    const branches = [`let x: ${type} = ${a}`, "if hostValue == 1 {", `  x = ${b}`, "}"];
    const narrowing = [
      `let x: ${type} | ${tested} = ${a}`,
      ...branches.slice(1),
      "if hostValue == 2 {",
      `  x = ${c}`,
      "}",
      `if x is ${tested} {`,
      '  say "tested"',
      "} else {",
      `  player.${field} = x`,
      "}",
    ];
    return { type, branches, narrowing };
  };
  const own = sources(kinds);
  const spelled = sources(written);
  // (the screen refuses a union of other names at the union itself, a list's element union inside its parentheses, and
  // takes one of `UNION_NAMES`, whose read the store holds where the field is no written place, #3965 clause 4)
  const union = (
    form: Form,
    type: string,
    before: string,
    after: string,
  ): WrittenRefusal | null => {
    if (!type.includes("|")) return null;
    if (named(type, before === "let x: ") && !writtenPlace(field))
      return { refused: UNION_READ, at: storedAt(field, VALUE_OF[form]) };
    if (named(type, before === "let x: ")) return null;
    const inner = /^\((.*)\)\[\]$/u.exec(type)?.[1];
    return {
      refused: "this written type",
      at: inner === undefined ? `${before}«${type}»${after}` : `${before}(«${inner}»)[]${after}`,
    };
  };
  return [
    [
      "through branches",
      [...own.branches, `player.${field} = x`],
      union("through branches", own.type, "let x: ", " ="),
    ],
    [
      "through a written parameter",
      [
        `function put(v: ${spelled.type}) {`,
        `  player.${field} = v`,
        "}",
        ...spelled.branches,
        "put(x)",
      ],
      union("through a written parameter", spelled.type, "put(v: ", ")"),
    ],
    // (a narrowing writes the union of the kinds with the tested one)
    [
      "through a narrowing",
      own.narrowing,
      union("through a narrowing", `${own.type} | ${tested}`, "let x: ", " ="),
    ],
    [
      "under a guard",
      [
        `function relay(v: ${spelled.type}): ${spelled.type} {`,
        "  return v",
        "}",
        ...spelled.narrowing.slice(0, -2),
        `  player.${field} = relay(x)`,
        "}",
      ],
      union("under a guard", spelled.type, "relay(v: ", ")")!,
    ],
  ];
}

/**
 * The names a written union may hold beside `null` (#3965): V30 §13's scalar names but `number` (#6140); at a `let`,
 * `object` too.
 */
const UNION_NAMES = new Set([
  "string",
  "boolean",
  "integer",
  "date",
  "time",
  "datetime",
  "absoluteDateTime",
  "duration",
  "calendarDuration",
  "angle",
]);

/**
 * Whether each name of a written type, through its parentheses and `[]`, is `null` or one of `UNION_NAMES` (at a `let`,
 * `object` too).
 */
function named(type: string, atLet: boolean): boolean {
  return type
    .replaceAll(/[()[\]]/gu, " ")
    .split("|")
    .map((name) => name.trim())
    .every((name) => name === "null" || UNION_NAMES.has(name) || (atLet && name === "object"));
}

/** A value of all kinds `kinds` gives, through two branches (`arrivals`), with the candidate route's refusal if any. */
function throughBranches(
  field: string,
  kinds: readonly [string, string, string],
): { readonly source: readonly string[]; readonly candidate?: WrittenRefusal } {
  const [, source, union] = arrivals(field, kinds, ["null", "null"])[0]!;
  return { source, ...(union === null ? {} : { candidate: union }) };
}

/** A field that shows its value as text or is checked where it is set, as its diagnostics word it. */
const SPOKEN: Readonly<Record<string, { rule: string; check: string; fits: string }>> = {
  firstName: {
    rule: "The speaker's firstName shows its value as text",
    check: "string",
    fits: "text (string)",
  },
  defaultSaySkippable: {
    rule: "defaultSaySkippable is true or false (boolean)",
    check: "boolean",
    fits: "true or false (boolean)",
  },
  alias: {
    rule: "The speaker's alias takes text (string)",
    check: "string",
    fits: "text (string)",
  },
  heShe: {
    rule: "The speaker's heShe takes text (string)",
    check: "string",
    fits: "text (string)",
  },
  gender: {
    rule: "The speaker's gender takes text (string)",
    check: "string",
    fits: "text (string)",
  },
  petNames: {
    rule: "The speaker's petNames is a list of text (string[])",
    check: "string[]",
    fits: "a list of text (string[])",
  },
  lovingNames: {
    rule: "The speaker's lovingNames is a list of text (string[])",
    check: "string[]",
    fits: "a list of text (string[])",
  },
};
/** The warning that `value` may be of `kind`, which the field cannot show or take. */
const may = (field: string, value: string, kind: string): string =>
  `${SPOKEN[field]!.rule}, but '${value}' may be ${kind} here. If it is, the Tease stops with an error at this line.`;
const changed = (value: string): string =>
  ` '${value}' may be changed by a function or a file the script calls before this line.`;
/** The place of the value a row stores into `field`. */
const storedAt = (field: string, value: string): string => `player.${field} = «${value}»`;

/**
 * One rule for every domain class (F8), whatever each kind's certainty. Every kind outside: the domain's error; under a
 * guard, its warning. Some outside: its "may be" warning, an error (#1073) where a route without a check brings the
 * kind. Every kind inside: admitted. An unknown kind: its warning.
 */
const DOMAIN_TABLE: readonly {
  readonly field: string;
  readonly outside: readonly [readonly [string, string, string], readonly [string, string]];
  readonly some: readonly [readonly [string, string, string], readonly [string, string]];
  readonly inside: readonly [string, string, string];
  readonly unknown: string;
  /** The `outside` kinds the written forms take, where those of `outside` are not all spelled. */
  readonly outsideWritten?: readonly [string, string, string];
  /** How the diagnostics name the kinds: outside (own, written forms'), under a guard, of `some`, of `unknown`. */
  readonly words?: {
    readonly outside: readonly [own: string, spelled: string];
    readonly guard: string;
    readonly some: string;
    readonly unknown: string;
  };
}[] = [
  {
    field: "firstName",
    outside: [
      ["object | range", "{a: 1}", "1..3"],
      ["string", '"c"'],
    ],
    // (`object` leaves its members open, so the written forms take two spelled kinds a text field cannot show either)
    outsideWritten: ["range | timer", "1..3", "timer async hidden 1 s {}"],
    some: [
      ["string | range", '"a"', "1..3"],
      ["boolean", "true"],
    ],
    inside: ["string | integer", '"a"', "3"],
    unknown: "(hostValue otherwise {a: 1})",
    words: {
      outside: ["an object", "a range"],
      guard: "a range",
      some: "a range",
      unknown: "an object",
    },
  },
  {
    field: "defaultSaySkippable",
    outside: [
      ["string | integer", '"review"', "3"],
      ["boolean", "true"],
    ],
    some: [
      ["boolean | string", "true", '"review"'],
      ["integer", "3"],
    ],
    inside: ["boolean", "true", "false"],
    unknown: '(hostValue otherwise "review")',
    words: {
      outside: [
        "text (string) or a whole number (integer)",
        "text (string) or a whole number (integer)",
      ],
      guard: "text (string)",
      some: "text (string)",
      unknown: "text (string)",
    },
  },
  {
    field: "alias",
    outside: [
      ["integer | boolean", "3", "true"],
      ["string", '"c"'],
    ],
    some: [
      ["string | integer", '"a"', "3"],
      ["boolean", "true"],
    ],
    inside: ["string", '"a"', '"b"'],
    unknown: "(hostValue otherwise 3)",
    words: {
      outside: [
        "a whole number (integer) or true or false (boolean)",
        "a whole number (integer) or true or false (boolean)",
      ],
      guard: "a whole number (integer)",
      some: "a whole number (integer)",
      unknown: "a whole number (integer)",
    },
  },
];

/** A text field's error that a value cannot be shown, or the skip default's that it is of another kind. */
function outsideError(field: string, at: string, kinds: string): Written {
  return field === "firstName"
    ? ["error", "TSV042", at, `The speaker's firstName cannot be ${kinds}.`]
    : ["error", "TSV043", at, `${SPOKEN[field]!.rule}, but this is ${kinds}.`];
}

/**
 * The "may be" outcome of a value only some of whose kinds the field takes, by its form, in `field`'s words (`SPOKEN`),
 * stored into `stored`.
 */
function someOutcome(field: string, form: Form, kind: string, stored = field): Written {
  const value = VALUE_OF[form];
  const at = storedAt(stored, value);
  const { check, fits } = SPOKEN[field]!;
  const example = `'if ${value} is ${check} { player.${stored} = ${value} }'`;
  if (form === "through branches" || form === "through a narrowing")
    return [
      "error",
      "TSV043",
      at,
      `'${value}' can be ${kind} here because of line ${form === "through branches" ? 3 : 6}. Check '${value}' first, as in ${example}.`,
    ];
  if (form === "through a written parameter")
    return [
      "warning",
      "TSV043",
      at,
      `${may(field, value, kind)} Check '${value}' first, as in ${example}.`,
    ];
  return [
    "warning",
    "TSV043",
    at,
    `${may(field, value, kind)} Keep '${value}' in a new variable and check that it is ${fits} first.${changed(value)}`,
  ];
}

const DOMAIN_ROWS: readonly Row[] = DOMAIN_TABLE.flatMap(
  ({ field, outside, some, inside, unknown, outsideWritten, words }) => {
    const written = (union: WrittenRefusal | null) => (union === null ? {} : { candidate: union });
    return [
      ...arrivals(field, ...outside, outsideWritten).map(([form, source, union]): Row => {
        const at = storedAt(field, VALUE_OF[form]);
        const own = form === "through branches" || form === "through a narrowing";
        return {
          name: `every kind outside ${field}'s domain ${form}`,
          source,
          ...written(union),
          ...(form === "under a guard"
            ? {
                research: [
                  [
                    "warning",
                    "TSV043",
                    at,
                    `${may(field, VALUE_OF[form], words!.guard)}${changed(VALUE_OF[form])}`,
                  ],
                ],
              }
            : {
                research: [outsideError(field, at, words!.outside[own ? 0 : 1])],
                today: true as const,
              }),
        };
      }),
      ...arrivals(field, ...some).map(([form, source, union]): Row => ({
        name: `some kinds outside ${field}'s domain ${form}`,
        source,
        ...written(union),
        research: [someOutcome(field, form, words!.some)],
      })),
      {
        name: `every kind inside ${field}'s domain through branches`,
        ...throughBranches(field, inside),
        research: [],
        today: true,
      },
      {
        name: `an unknown kind among known ones in ${field}`,
        source: [`player.${field} = ${unknown}`],
        research: [
          ["warning", "TSV043", storedAt(field, unknown), may(field, unknown, words!.unknown)],
        ],
      },
    ];
  },
);

/**
 * Text and a name list's `string[]` (V30 §37, #7690), checked at the store. Every kind outside, `null` alone included:
 * the error; under a guard, the warning. Some outside, or an unknown kind: the warning, an error (#1073) where a route
 * without a check brings the kind; an unknown's ends with a text field's fix (`unknownFix`). A list judged by its
 * elements (`byElements`) is guarded under the narrowing too.
 */
const FIXED_TABLE: readonly {
  readonly field: string;
  readonly outside: readonly [readonly [string, string, string], readonly [string, string]];
  readonly outsideWords: string;
  readonly guardWord: string;
  readonly some?: readonly [readonly [string, string, string], readonly [string, string]];
  readonly someWord?: string;
  readonly inside: readonly [string, string, string];
  readonly unknownFix?: true;
  readonly byElements?: true;
  /** The written forms, where not all. */
  readonly forms?: readonly Form[];
}[] = [
  {
    field: "heShe",
    outside: [
      ["integer | boolean", "3", "true"],
      ["string", '"c"'],
    ],
    outsideWords: "this is a whole number (integer) or true or false (boolean)",
    guardWord: "a whole number (integer)",
    some: [
      ["string | integer", '"a"', "3"],
      ["boolean", "true"],
    ],
    someWord: "a whole number (integer)",
    inside: ["string", '"a"', '"b"'],
    unknownFix: true,
  },
  // (`gender` holds text as a term does, #7690)
  {
    field: "gender",
    outside: [
      ["integer | boolean", "3", "true"],
      ["string", '"c"'],
    ],
    outsideWords: "this is a whole number (integer) or true or false (boolean)",
    guardWord: "a whole number (integer)",
    some: [
      ["string | integer", '"a"', "3"],
      ["boolean", "true"],
    ],
    someWord: "a whole number (integer)",
    inside: ["string", '"male"', '"female"'],
    unknownFix: true,
  },
  {
    field: "petNames",
    // (no `some`: its union would hold a whole list beside a scalar, a form this table does not write)
    outside: [
      ["integer | boolean", "3", "true"],
      ["string", '"c"'],
    ],
    outsideWords: "this is a whole number (integer) or true or false (boolean)",
    guardWord: "a whole number (integer)",
    inside: ["string[]", '["a"]', '["b"]'],
  },
  // (a list whose elements the list does not take, judged by its elements)
  {
    field: "lovingNames",
    outside: [
      ["(integer | boolean)[]", "[1]", "[true]"],
      ["string", '"c"'],
    ],
    outsideWords: "its elements are whole numbers or true or false values",
    guardWord: "an element that is not text (string)",
    byElements: true,
    forms: ["through branches", "through a written parameter"],
    some: [
      ["(string | integer)[]", '["a"]', "[3]"],
      ["boolean", "true"],
    ],
    inside: ["string[]", "[]", '["b"]'],
  },
];

const FIXED_ROWS: readonly Row[] = FIXED_TABLE.flatMap(
  ({
    field,
    outside,
    outsideWords,
    guardWord,
    some,
    someWord,
    inside,
    unknownFix,
    byElements,
    forms,
  }) => {
    const { rule } = SPOKEN[field]!;
    const warned = (value: string, kind: string, after: string): Written => [
      "warning",
      "TSV043",
      storedAt(field, value),
      `${rule}, but '${value}' may be ${kind} here. If it is, the Tease stops with an error at this line.${after}`,
    ];
    const unknown = `(hostValue otherwise ${inside[1]})`;
    const unknownAfter =
      unknownFix === true
        ? ` Keep '${unknown}' in a new variable, as in 'let value = ${unknown}', and check it, as in 'if value is string { player.${field} = value }'. '${unknown}' ${OUTSIDE}`
        : ` '${unknown}' ${OUTSIDE}`;
    const written = (union: WrittenRefusal | null) => (union === null ? {} : { candidate: union });
    const taken = ([form]: readonly [Form, ...unknown[]]) =>
      forms === undefined || forms.includes(form);
    return [
      ...arrivals(field, ...outside)
        .filter(taken)
        .map(([form, source, union]): Row => {
          const at = storedAt(field, VALUE_OF[form]);
          return {
            name: `every kind outside ${field}'s fixed type ${form}`,
            source,
            ...written(union),
            research:
              form === "under a guard" || (byElements === true && form === "through a narrowing")
                ? [warned(VALUE_OF[form], guardWord, changed(VALUE_OF[form]))]
                : [["error", "TSV043", at, `${rule}, but ${outsideWords}.`]],
          };
        }),
      // (a list judged by its elements: the warning names them, whose check the runtime makes)
      ...(some === undefined ? [] : arrivals(field, ...some).filter(taken)).map(
        ([form, source, union]): Row => ({
          name: `some kinds outside ${field}'s fixed type ${form}`,
          source,
          ...written(union),
          research: [
            byElements === true
              ? [
                  "warning",
                  "TSV043",
                  storedAt(field, VALUE_OF[form]),
                  `${rule}, but '${VALUE_OF[form]}' may hold an element that is not text (string) here. If it does, the Tease stops with an error at this line.${form === "through branches" ? ` '${VALUE_OF[form]}' is set inside an 'if' or another branch, so which value reaches this line depends on which branch runs.` : ""}`,
                ]
              : someOutcome(field, form, someWord!),
          ],
        }),
      ),
      {
        name: `every kind inside ${field}'s fixed type through branches`,
        ...throughBranches(field, inside),
        research: [],
        today: true,
      },
      {
        name: `an unknown kind among known ones in ${field}`,
        source: [`player.${field} = ${unknown}`],
        research: [warned(unknown, "a value of another type", unknownAfter)],
      },
      {
        name: `null in ${field}`,
        source: [`player.${field} = null`],
        research: [["error", "TSV043", storedAt(field, "null"), `${rule}, but this is null.`]],
      },
    ];
  },
);

const ROWS: readonly Row[] = [
  { name: "a gender as text", source: ['player.gender = "female"'], research: [], today: true },
  {
    name: "a gender in both branches",
    source: [
      "if hostValue == 1 {",
      '  player.gender = "male"',
      "} else {",
      '  player.gender = "female"',
      "}",
    ],
    research: [],
    today: true,
  },
  {
    name: "a first name from a load typed by its default, in a function",
    source: [
      "function intro {",
      '  player.firstName = load "intro.name", default: "friend"',
      "}",
      "intro()",
    ],
    research: [],
    today: true,
  },
  {
    name: "a first name from a load of a number",
    source: ['player.firstName = load "intro.age", default: 30'],
    research: [],
    today: true,
  },
  {
    name: "a first name as a number",
    source: ["player.firstName = 3"],
    research: [],
    today: true,
    product: true,
  },
  {
    name: "a first name as a list",
    source: ["player.firstName = [3]"],
    research: [["error", "TSV040", "[3]", LIST_NAME]],
    today: true,
    product: true,
  },
  {
    name: "a first name as an object",
    source: ["player.firstName = {a: 1}"],
    research: [["error", "TSV042", "{a: 1}", "The speaker's firstName cannot be an object."]],
    today: true,
    product: true,
  },
  // (today's code for a value that may be one the field cannot show; the core's own sentence, which names the route)
  {
    name: "a first name that may be an object",
    source: [
      'let x: string | object = "a"',
      "if hostValue == 1 {",
      "  x = {a: 1}",
      "}",
      "player.firstName = x",
    ],
    candidate: { refused: UNION_READ, at: storedAt("firstName", "x") },
    research: [
      [
        "error",
        "TSV043",
        storedAt("firstName", "x"),
        "'x' can be an object here because of line 3. Check 'x' first, as in 'if x is string { player.firstName = x }'.",
      ],
    ],
  },
  {
    name: "a first name from a growing cycle",
    source: ["function wrap(x) {", "  return [x]", "}", "player.firstName = wrap(wrap(1))"],
    research: [["error", "TSV040", "wrap(wrap(1))", LIST_NAME]],
    today: true,
  },
  // (V30 §16: an unknown value in a text field is checked when it is shown, ADR 0021 rule 1.10: and warned)
  {
    name: "a first name from a host value",
    source: ["player.firstName = hostValue", 'say as player "me"'],
    research: [
      [
        "warning",
        "TSV043",
        "hostValue",
        `${may("firstName", "hostValue", "a value of another type")} 'hostValue' ${OUTSIDE}`,
      ],
    ],
    runs: [
      ["Ana", null, ['me (player "", bubble)', "done (no speaker, bubble)"]],
      [3, null, ['me (player "", bubble)', "done (no speaker, bubble)"]],
    ],
  },
  {
    name: "a declared speaker's title from a host value, shown",
    source: [
      "speaker guide {",
      '  firstName: "Gale"',
      "}",
      "guide.title = hostValue",
      'say as guide "hi"',
    ],
    research: [
      [
        "warning",
        "TSV043",
        "hostValue",
        `The speaker's title shows its value as text, but 'hostValue' may be a value of another type here. If it is, the Tease stops with an error at this line. 'hostValue' ${OUTSIDE}`,
      ],
    ],
    runs: [
      ["Boss", null, ['hi (guide "Boss Gale", bubble)', "done (no speaker, bubble)"]],
      [7, null, ['hi (guide "7 Gale", bubble)', "done (no speaker, bubble)"]],
      [{ kind: "list", items: [1] }, "TSR058@4", []],
    ],
  },
  { name: "a term as text", source: ['player.heShe = "they"'], research: [], today: true },
  {
    name: "a term as a number",
    source: ["player.heShe = 3"],
    research: [
      [
        "error",
        "TSV043",
        "3",
        "The speaker's heShe takes text (string), but this is a whole number (integer).",
      ],
    ],
    product: true,
  },
  {
    name: "a gender from a host value",
    source: ["player.gender = hostValue"],
    research: [
      [
        "warning",
        "TSV043",
        "hostValue",
        `${may("gender", "hostValue", "a value of another type")} 'hostValue' ${OUTSIDE}`,
      ],
    ],
    product: true,
  },
  { name: "a name list", source: ['player.petNames = ["pup"]'], research: [], today: true },
  {
    name: "presentation options",
    source: ['player.bubble = {color: "#336699"}'],
    research: [],
    today: true,
  },
  {
    name: "the skip default as text",
    source: ['player.defaultSaySkippable = "harbor"'],
    research: [
      [
        "error",
        "TSV043",
        '"harbor"',
        "defaultSaySkippable is true or false (boolean), but this is text (string).",
      ],
    ],
    today: true,
  },
  // (ADR 0018: the runtime checks it where it is set; ADR 0021 rule 1.10: warned)
  {
    name: "the skip default from a host value",
    source: ["player.defaultSaySkippable = hostValue"],
    research: [
      [
        "warning",
        "TSV043",
        "hostValue",
        `${may("defaultSaySkippable", "hostValue", "a value of another type")} 'hostValue' ${OUTSIDE}`,
      ],
    ],
    runs: [
      [true, null, ["done (no speaker, bubble)"]],
      ["harbor", "TSR050@1", []],
    ],
  },
  { name: "an alias as text", source: ['player.alias = "pup"'], research: [], today: true },
  {
    name: "an alias as a number",
    source: ["player.alias = 3"],
    research: [
      [
        "error",
        "TSV043",
        "3",
        "The speaker's alias takes text (string), but this is a whole number (integer).",
      ],
    ],
    product: true,
  },
  { name: "a colour as text", source: ['player.color = "#336699"'], research: [], today: true },
  {
    name: "an alias that may be a number",
    source: [
      'let x: string | integer = "a"',
      "if hostValue == 1 {",
      "  x = 3",
      "}",
      "player.alias = x",
    ],
    research: [someOutcome("alias", "through branches", "a whole number (integer)")],
  },
  // (a colour the runtime cannot read falls back to the next default: no store owes a check, "Authored colours")
  {
    name: "a colour that may be a number",
    source: [
      'let x: string | integer = "a"',
      "if hostValue == 1 {",
      "  x = 3",
      "}",
      "player.color = x",
    ],
    research: [],
    candidate: { refused: UNION_READ, at: storedAt("color", "x") },
  },
  // (a store of no value, as from a call that never returns, decides nothing)
  {
    name: "presentation options from a call that never returns",
    source: [...DIES, "player.bubble = die()"],
    research: [],
    today: true,
  },
  {
    name: "a name list from a call that never returns",
    source: [...DIES, "player.petNames = die()"],
    research: [],
    today: true,
  },
  ...DOMAIN_ROWS,
  ...FIXED_ROWS,
];

const OPTIONS = { globals: ["hostValue"] };
const filesOf = (row: Row): ProjectFiles => [
  { path: "main.tease", source: `${row.source.join("\n")}\nsay "done"\nexit\n` },
];
const research = (files: ProjectFiles): Answer =>
  answer(
    () =>
      compileProjectWithBackend(files, OPTIONS, {
        name: "core",
        analyze: (request) => coreOutcome(request, "past"),
      }),
    files,
  );

/** A row's answers as it states them: the research route's, today's where alike, and the candidate route's. */
function expectedOf(row: Row, files: ProjectFiles): Sides {
  const own = stated(files, row.research);
  return {
    research: own,
    ...(row.today === true ? { today: own } : {}),
    ...(row.product === true
      ? {}
      : { candidate: row.candidate === undefined ? own : stated(files, row.candidate) }),
  };
}

/** A row's real answers on the sides it states, in `mode`. */
function actualOf(row: Row, files: ProjectFiles, mode: (typeof MODES)[number]): Sides {
  return {
    research: inMode(mode, () => research(files)),
    ...(row.today === true ? { today: answer(() => compileProject(files, OPTIONS), files) } : {}),
    ...(row.product === true
      ? {}
      : { candidate: inMode(mode, () => routedAnswer(files, OPTIONS)) }),
  };
}

/** A message `observed` wrote as its text, its speaker by identifier and shown name, and its presentation (#5165). */
function shownAs(message: string): string {
  // EVIDENCE: fixture: `observed` writes each message as the JSON of its text, speaker and presentation.
  const { text, speaker, presentation } = JSON.parse(message) as {
    text: string;
    speaker: { identifier: string; displayName: string } | null;
    presentation: { kind: string };
  };
  const by = speaker === null ? "no speaker" : `${speaker.identifier} "${speaker.displayName}"`;
  return `${text} (${by}, ${presentation.kind})`;
}

for (const row of ROWS)
  test(`a store into a speaker's built-in field on the research route and the candidate route: ${row.name}`, () => {
    const files = filesOf(row);
    const source = files[0]!.source;
    const expected = expectedOf(row, files);
    for (const mode of MODES) {
      const where = `${row.name} in ${JSON.stringify(mode)}`;
      assert.deepEqual(differences(expected, actualOf(row, files, mode)), [], where);
      if ("refused" in row.research || row.research.some(([severity]) => severity === "error"))
        continue;
      const compiled = inMode(mode, () =>
        compileProjectWithBackend(files, OPTIONS, {
          name: "core",
          analyze: (request) => coreOutcome(request, "past"),
        }),
      );
      const real =
        row.product === true || row.candidate !== undefined
          ? null
          : inMode(mode, () => routed(files, OPTIONS));
      const plan = compiled.plan!;
      const candidate = real !== null && "plan" in real ? real.plan : null;
      // (a field's domain is the runtime's own check: the store owes the plan none, on either route; a load keeps its own,
      // its type and its repair by it)
      const stores = (of: typeof plan) =>
        planCheckList(of).filter(
          (check) =>
            check.field !== "storageLoad.type" &&
            check.field !== "storageTypes" &&
            check.field !== "repair",
        );
      assert.deepEqual(stores(plan), [], where);
      if (candidate !== null) assert.deepEqual(stores(candidate), [], where);
      for (const [value, failure, said] of row.runs ?? []) {
        const ran = observed(plan, source, value);
        assert.deepEqual(
          [ran.failure, ran.said.map(shownAs)],
          [failure, said],
          `${where} with ${JSON.stringify(value)}`,
        );
        // (the candidate route's plan runs as the research route's: each message's text, speaker and presentation)
        if (candidate !== null)
          assert.deepEqual(
            observed(candidate, source, value),
            ran,
            `${where} with ${JSON.stringify(value)}`,
          );
      }
    }
  });

// (the error names what the field takes: a term's text, a name list's list of text, by its elements where it is a list)
test("a store of another kind into a term or a name list names the field's fixed type", () => {
  for (const [field, value, sentence] of [
    [
      "heShe",
      "3",
      "The speaker's heShe takes text (string), but this is a whole number (integer).",
    ],
    [
      "petNames",
      "3",
      "The speaker's petNames is a list of text (string[]), but this is a whole number (integer).",
    ],
    [
      "petNames",
      "[1]",
      "The speaker's petNames is a list of text (string[]), but its elements are whole numbers.",
    ],
  ] as const) {
    const files = [{ path: "main.tease", source: `player.${field} = ${value}\nexit\n` }];
    assert.deepEqual(
      differences(
        { research: stated(files, [["error", "TSV043", storedAt(field, value), sentence]]) },
        { research: research(files) },
      ),
      [],
      `${field} = ${value}`,
    );
  }
});

test("a row's answers take their real ones and reject each change of one part of any side, and a side left out or added", () => {
  // every written row, and the first constructed row of each name's start (each class of the tables)
  const seen = new Set<string>();
  const chosen = ROWS.filter((row) => {
    const constructed = DOMAIN_ROWS.includes(row) || FIXED_ROWS.includes(row);
    const key = constructed ? row.name.split(" ").slice(0, 3).join(" ") : row.name;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  for (const row of chosen) {
    const files = filesOf(row);
    const expected = expectedOf(row, files);
    const actual = actualOf(row, files, MODES[0]!);
    assert.deepEqual(differences(expected, actual), [], row.name);
    for (const [name, side] of Object.entries(actual))
      for (const other of changes(side))
        assert.notDeepEqual(
          differences(expected, { ...actual, [name]: other }),
          [],
          `${row.name}: ${name}`,
        );
    const [first] = Object.keys(actual);
    const { [first!]: _left, ...rest } = actual;
    assert.notDeepEqual(differences(expected, rest), [], `${row.name}: no ${first}`);
    assert.notDeepEqual(
      differences(expected, { ...actual, other: actual[first!]! }),
      [],
      `${row.name}: another side`,
    );
  }
});
