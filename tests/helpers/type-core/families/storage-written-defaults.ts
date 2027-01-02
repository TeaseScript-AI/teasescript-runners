// The family of #4913: a save under a key whose one load's default is a variable or parameter with a written type
// (ADR 0021 rule 6.2, "A default that is a variable with a written type, … gives that written type"; V30 §25), each
// answer from the language text.
import type { TypeTerm } from "../../../../src/type-inference/graph.js";
import type { SerializableRuntimeValue } from "../../../../src/values/value-shapes.js";

/** A written type with a default, a saved value it takes beyond the default's own type, and one it does not take. */
interface WrittenRow {
  readonly written: string;
  readonly fallback: string;
  /** A value of the written type outside the default's own type, as source and as outside data; `null` for none. */
  readonly fits: { readonly source: string; readonly host: SerializableRuntimeValue } | null;
  readonly misfit: { readonly source: string; readonly host: SerializableRuntimeValue };
  /** A read of a part of the loaded value, and what it gives after a save of `fits`; `null` for none. */
  readonly part: { readonly read: string; readonly gives: string } | null;
  /** Whether the load repairs a saved `fits` from the default (V30 §25: an object default works per field). */
  readonly repairs: boolean;
  /** Whether a copy of the written variable takes `fits` (ADR 0021 1.3: the type each value has in its source). */
  readonly copyTakes: boolean;
  /** The issue under which a whole read of a saved `fits` is held, the route refusing it; absent for none. */
  readonly wholeHeldBy?: string;
}

const object = (fields: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "object",
  properties: Object.entries(fields).map(([name, value]) => ({ name, value })),
});
const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const set = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "set",
  items,
});
const dict = (entries: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});
const FIVE = { source: '{amount: "five"}', host: object({ amount: "five" }) };
const TEXT = { source: '"x"', host: "x" };

/**
 * The written types, one row per `TypeTerm` kind a written type takes and per open level: an atom, a union, an
 * optional, `object`, each collection over an atom and nested, and the open levels (an unwritten element, an `object`
 * in each collection's element, #4923).
 */
const WRITTEN_ROWS: readonly WrittenRow[] = [
  {
    written: "integer",
    fallback: "1",
    fits: null,
    misfit: TEXT,
    part: null,
    repairs: false,
    copyTakes: false,
  },
  {
    written: "number",
    fallback: "1",
    fits: { source: "2.5", host: 2.5 },
    misfit: TEXT,
    part: null,
    repairs: false,
    copyTakes: true,
  },
  {
    written: "integer | string",
    fallback: "1",
    fits: TEXT,
    misfit: { source: "true", host: true },
    part: null,
    repairs: false,
    copyTakes: false,
  },
  {
    written: "object",
    fallback: "{amount: 3}",
    fits: FIVE,
    misfit: TEXT,
    part: { read: ".amount", gives: "3" },
    repairs: true,
    copyTakes: false,
  },
  {
    written: "object?",
    fallback: "{amount: 3}",
    fits: FIVE,
    misfit: TEXT,
    part: null,
    repairs: true,
    copyTakes: false,
  },
  {
    written: "list[number]",
    fallback: "[1]",
    fits: { source: "[2.5]", host: list(2.5) },
    misfit: { source: '["x"]', host: list("x") },
    part: { read: "[0]", gives: "2.5" },
    repairs: false,
    copyTakes: true,
  },
  {
    written: "list[integer | string]",
    fallback: "[1]",
    fits: { source: '["x"]', host: list("x") },
    misfit: { source: "[true]", host: list(true) },
    part: { read: "[0]", gives: "x" },
    repairs: false,
    copyTakes: false,
  },
  {
    written: "set[number]",
    fallback: "set[1]",
    fits: { source: "set[2.5]", host: set(2.5) },
    misfit: { source: 'set["x"]', host: set("x") },
    part: { read: ".length", gives: "1" },
    repairs: false,
    copyTakes: true,
  },
  {
    written: "dict[string, number]",
    fallback: 'dict{"a": 1}',
    fits: { source: 'dict{"a": 2.5}', host: dict({ a: 2.5 }) },
    misfit: { source: 'dict{"a": "x"}', host: dict({ a: "x" }) },
    part: { read: '["a"]', gives: "2.5" },
    repairs: false,
    copyTakes: true,
  },
  {
    written: "list[list[number]]",
    fallback: "[[1]]",
    fits: { source: "[[2.5]]", host: list(list(2.5)) },
    misfit: { source: '[["x"]]', host: list(list("x")) },
    part: { read: "[0][0]", gives: "2.5" },
    repairs: false,
    copyTakes: true,
  },
  {
    written: "list",
    fallback: "[1]",
    fits: { source: '["a"]', host: list("a") },
    misfit: TEXT,
    part: { read: "[0]", gives: "a" },
    repairs: false,
    copyTakes: false,
  },
  {
    written: "set",
    fallback: "set[1]",
    fits: { source: 'set["a"]', host: set("a") },
    misfit: TEXT,
    part: { read: ".length", gives: "1" },
    repairs: false,
    copyTakes: false,
  },
  {
    written: "dict",
    fallback: 'dict{"a": 1}',
    fits: { source: 'dict{"a": "x"}', host: dict({ a: "x" }) },
    misfit: TEXT,
    part: { read: '["a"]', gives: "x" },
    repairs: false,
    copyTakes: false,
  },
  {
    written: "list[object]",
    fallback: "[{amount: 3}]",
    fits: { source: '[{amount: "five"}]', host: list(object({ amount: "five" })) },
    misfit: TEXT,
    part: { read: "[0].amount", gives: "five" },
    repairs: false,
    copyTakes: false,
    wholeHeldBy: "#5086",
  },
  {
    written: "dict[string, object]",
    fallback: 'dict{"a": {amount: 3}}',
    fits: { source: 'dict{"a": {amount: "five"}}', host: dict({ a: object({ amount: "five" }) }) },
    misfit: TEXT,
    part: { read: '["a"].amount', gives: "five" },
    repairs: false,
    copyTakes: false,
    wholeHeldBy: "#5086",
  },
  {
    written: "set[object]",
    fallback: "set[{amount: 3}]",
    fits: { source: 'set[{amount: "five"}]', host: set(object({ amount: "five" })) },
    misfit: TEXT,
    part: { read: ".length", gives: "1" },
    repairs: false,
    copyTakes: false,
    wholeHeldBy: "#5086",
  },
  {
    written: "list[list[object]]",
    fallback: "[[{amount: 3}]]",
    fits: { source: '[[{amount: "five"}]]', host: list(list(object({ amount: "five" }))) },
    misfit: TEXT,
    part: { read: "[0][0].amount", gives: "five" },
    repairs: false,
    copyTakes: false,
    wholeHeldBy: "#5086",
  },
];

/**
 * Which `TypeTerm` kinds a written type takes, each with the rows that show it: a new kind fails `tsc` here until it has
 * rows or is named as one no written type takes.
 */
const TERM_KINDS = {
  atom: ["integer", "number"],
  union: ["integer | string", "object?"],
  object: ["object"],
  list: ["list[number]", "list", "list[object]"],
  set: ["set[number]", "set", "set[object]"],
  dict: ["dict[string, number]", "dict", "dict[string, object]"],
  never: null,
  dynamic: null,
  restricted: null,
  ref: null,
} as const satisfies Record<TypeTerm["kind"], readonly string[] | null>;

/**
 * How the load's default is written: the default itself, a variable or parameter it reads, an element of a written
 * list holding it (`holder[0]`), or a written optional's fallback (`fallback otherwise …`, ADR 0021 rule 7.1).
 */
type DefaultForm =
  "literal" | "inferred" | "copy" | "let" | "global" | "parameter" | "element" | "otherwise";
const DEFAULT_FORMS: readonly DefaultForm[] = [
  "literal",
  "inferred",
  "copy",
  "let",
  "global",
  "parameter",
  "element",
  "otherwise",
];
/** The forms whose default is a variable or parameter with a written type (rule 6.2). */
const WRITTEN_FORMS: ReadonlySet<DefaultForm> = new Set(["let", "global", "parameter"]);
/** The forms whose default reads a written place other than a whole variable: typed by it, which #4926 holds. */
const PLACE_FORMS: ReadonlySet<DefaultForm> = new Set(["element", "otherwise"]);
/** The saved value: the row's `fits` or `misfit`, or, under an element default, the default's own value. */
type Saved = "fits" | "misfit" | "own";
type SaveForm = "literal" | "variable" | "outside";
const SAVE_FORMS: readonly SaveForm[] = ["literal", "variable", "outside"];
/** A read of the loaded value: whole, by the row's part, or by a collection's length. */
type Read = "whole" | "part" | "length";

/** The language text's answer: a compile error's code and 1-based line, or the run's says and warnings, or a failure. */
type Answer =
  | { readonly error: string; readonly line: number }
  | { readonly said: readonly string[] }
  | { readonly fails: string; readonly said: readonly string[] };

interface Member {
  readonly name: string;
  readonly source: string;
  readonly hostValue: SerializableRuntimeValue;
  readonly answer: Answer;
  /** The issue under which the member is held, its answer stated and not checked; `null` for a checked member. */
  readonly heldBy: string | null;
}

/**
 * Every member: rows × default forms × saved value × save forms × reads (whole only where the load takes the value). An
 * element's or a fallback's type is the written place's (rule 6.2, "its default's type"), which the route does not read
 * yet: their `fits` members are held under #4926, every member of a fallback too (the route warns that `fallback` is
 * never `null`), and an element's own value, saved, is checked instead.
 */
export function storageWrittenDefaultMembers(): Member[] {
  for (const rows of Object.values(TERM_KINDS))
    for (const written of rows ?? [])
      if (!WRITTEN_ROWS.some((row) => row.written === written))
        throw new Error(`TERM_KINDS names ${written}, which no row writes.`);
  const members: Member[] = [];
  for (const row of WRITTEN_ROWS)
    for (const form of DEFAULT_FORMS)
      for (const saved of ["fits", "misfit", "own"] as const) {
        if (saved === "own" && form !== "element") continue;
        const value =
          saved === "fits"
            ? row.fits
            : saved === "misfit"
              ? row.misfit
              : { source: row.fallback, host: null };
        if (value === null) continue;
        const takes =
          saved === "own" ||
          (saved === "fits" &&
            (WRITTEN_FORMS.has(form) ||
              PLACE_FORMS.has(form) ||
              (form === "copy" && row.copyTakes)));
        const collection = /^(\[|set\[|dict\{)/.test(row.fallback);
        // (a value the load does not take is read only as a whole, or by a collection's length, which a whole
        // collection's copy into a variable, the route's older limit, does not stop)
        const reads: readonly Read[] =
          takes && saved === "fits"
            ? row.part === null
              ? ["whole"]
              : ["whole", "part"]
            : [collection ? "length" : "whole"];
        for (const save of SAVE_FORMS)
          if (saved !== "own" || save !== "outside")
            for (const read of reads)
              members.push(member(row, form, saved, value, save, read, takes));
      }
  return members;
}

function member(
  row: WrittenRow,
  form: DefaultForm,
  saved: Saved,
  value: { readonly source: string; readonly host: SerializableRuntimeValue },
  save: SaveForm,
  read: Read,
  takes: boolean,
): Member {
  const before: string[] = [];
  if (form === "inferred") before.push(`let fallback = ${row.fallback}`);
  if (form === "copy")
    before.push(`let written: ${row.written} = ${row.fallback}`, "let fallback = written");
  if (form === "let") before.push(`let fallback: ${row.written} = ${row.fallback}`);
  if (form === "global") before.push(`global fallback: ${row.written} = ${row.fallback}`);
  if (form === "element")
    before.push(
      `let holder: list[${/[ |?]/.test(row.written) ? `(${row.written})` : row.written}] = [${row.fallback}]`,
    );
  if (form === "otherwise")
    before.push(
      `let fallback: ${row.written.endsWith("?") ? row.written : /[ |]/.test(row.written) ? `(${row.written})?` : `${row.written}?`} = ${row.fallback}`,
    );
  if (save === "variable") before.push(`let saved = ${value.source}`);
  const savedText = save === "literal" ? value.source : save === "variable" ? "saved" : "hostValue";
  before.push(`save ${savedText} as "k"`);
  const saveLine = before.length;
  const fallback =
    form === "literal"
      ? row.fallback
      : form === "parameter"
        ? "p"
        : form === "element"
          ? "holder[0]"
          : form === "otherwise"
            ? `fallback otherwise ${row.fallback}`
            : "fallback";
  const loaded = `load("k", default: ${fallback})`;
  const body =
    read === "whole"
      ? [`let v = ${loaded}`, 'say "done"']
      : [`let n = ${loaded}${read === "part" ? row.part!.read : ".length"}`, "say n"];
  const lines =
    form === "parameter"
      ? [
          ...before,
          `function f(p: ${row.written}) {`,
          ...body.map((line) => `  ${line}`),
          "}",
          `f(${row.fallback})`,
        ]
      : [...before, ...body];
  const answer: Answer = takes
    ? {
        said: [
          ...(row.repairs && saved === "fits" ? ["TSW016"] : []),
          read === "whole" ? "done" : read === "part" ? row.part!.gives : "1",
        ],
      }
    : save === "outside"
      ? { fails: "TSR058", said: [] }
      : { error: "TSV041", line: saveLine };
  return {
    name: `${row.written}/${form}/${saved}/${save}/${read}`,
    source: `${lines.join("\n")}\nexit\n`,
    hostValue: save === "outside" ? value.host : 0,
    answer,
    heldBy:
      form === "otherwise" || (form === "element" && saved === "fits")
        ? "#4926"
        : WRITTEN_FORMS.has(form) && saved === "fits" && read === "whole"
          ? (row.wholeHeldBy ?? null)
          : null,
  };
}
