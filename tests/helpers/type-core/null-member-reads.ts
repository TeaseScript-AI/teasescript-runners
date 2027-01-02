import { DICT_PROPERTIES } from "../../../src/dict-operations.js";
import { HANDLE_MEMBERS } from "../../../src/handle-members.js";
import { LIST_PROPERTIES } from "../../../src/list-methods.js";
import {
  CALENDAR_DURATION_PARTS,
  TEMPORAL_FIELDS,
  TEMPORAL_KINDS,
  hasTemporalField,
} from "../../../src/temporal-builtins.js";

// #4579's listed rows: a property read of a value of one family beside `null` (the members of the answers screen's
// receiver-kind tables: a list's and a set's properties, a dict's, a text's `length`, V30 §35's fields and parts, a
// message's `text`, and an object literal's `title`), crossed with the sources of the `null` each family's syntax writes
// here and with a test of the value before the read or none.

/**
 * A family: its written type, a value of it, and its members; `parameter: false` where a written `T?` parameter meets
 * the function-transfer refusal (an `object?`).
 */
interface Family {
  readonly kind: string;
  readonly type: string | null;
  readonly value: string;
  readonly members: readonly string[];
  readonly parameter?: false;
}

/** A value of each V30 §35 kind. */
const TEMPORAL_VALUES: Readonly<Record<(typeof TEMPORAL_KINDS)[number], string>> = {
  date: "getDate()",
  time: "getTime()",
  datetime: "getDateTime()",
  absoluteDateTime: "getAbsoluteDateTime()",
};

const NULL_READ_FAMILIES: readonly Family[] = [
  { kind: "string", type: "string", value: '"ab"', members: ["length"] },
  { kind: "list", type: "list[string]", value: '["a"]', members: Object.keys(LIST_PROPERTIES) },
  { kind: "set", type: "set[string]", value: 'set["a"]', members: Object.keys(LIST_PROPERTIES) },
  {
    kind: "dict",
    type: "dict[string, integer]",
    value: "dict{ a: 1 }",
    members: Object.keys(DICT_PROPERTIES),
  },
  ...TEMPORAL_KINDS.map((kind) => ({
    kind,
    type: kind,
    value: TEMPORAL_VALUES[kind],
    members: Object.keys(TEMPORAL_FIELDS).filter((name) => hasTemporalField(kind, name)),
  })),
  {
    kind: "calendarDuration",
    type: "calendarDuration",
    value: "1 calendar day",
    members: Object.keys(CALENDAR_DURATION_PARTS),
  },
  {
    kind: "messageHandle",
    type: null,
    value: 'say("A", instant)',
    members: Object.keys(HANDLE_MEMBERS.messageHandle.properties),
  },
  { kind: "object", type: "object", value: '{ title: "A" }', members: ["title"], parameter: false },
];

const NULL_TESTS = ["none", "!= null"] as const;

/** The text producers that may give `null`. */
const PRODUCERS = ["takePhoto()", 'askImage("Q", allowSkip: true)'];

interface NullRead {
  readonly name: string;
  readonly family: string;
  readonly test: (typeof NULL_TESTS)[number];
  readonly text: string;
  /** The offset of the read's receiver `p`. */
  readonly at: number;
}

/**
 * Where a family's `null` comes from: a store on one way (ADR 0021 rule 1.2), a written `T?` set to a value on one way,
 * a written `T?` parameter, a written `T?` of outside data, and for text a producer that may give it.
 */
function sourcesOf(
  family: Family,
): { readonly source: string; readonly head: string; readonly end: string }[] {
  const oneWay = (start: string, stored: string) =>
    `${start}\nif hostValue == 1 {\n  p = ${stored}\n}\n`;
  return [
    { source: "one way", head: oneWay(`let p = ${family.value}`, "null"), end: "" },
    ...(family.type === null
      ? []
      : [
          {
            source: "written, set on one way",
            head: oneWay(`let p: ${family.type}? = null`, family.value),
            end: "",
          },
          ...(family.parameter === false
            ? []
            : [
                {
                  source: "parameter",
                  head: `function f(p: ${family.type}?) {\n`,
                  end: "}\nf(null)\n",
                },
              ]),
          { source: "written outside", head: `let p: ${family.type}? = hostValue\n`, end: "" },
        ]),
    ...(family.kind === "string"
      ? PRODUCERS.map((producer) => ({
          source: `producer ${producer}`,
          head: `let p = ${producer}\n`,
          end: "",
        }))
      : []),
  ];
}

/** The listed rows: each family's members × its sources × each test. */
export function nullReads(): NullRead[] {
  return NULL_READ_FAMILIES.flatMap((family) =>
    family.members.flatMap((member) =>
      sourcesOf(family).flatMap(({ source, head, end }) =>
        NULL_TESTS.map((test) => {
          const read = `let q = p.${member}\n`;
          const body = test === "none" ? read : `if p != null {\n  ${read}}\n`;
          const text = `${head}${body}${end}exit\n`;
          return {
            name: `${family.kind}.${member} | ${source} | ${test}`,
            family: family.kind,
            test,
            text,
            at: text.indexOf(`p.${member}`),
          };
        }),
      ),
    ),
  );
}
