// docs/specifications/type-inference-accepted-record/contract.md#r4-484 (#5412): a declared key's `load` with a
// literal default types the fallback or `get` default after its read by the declaration. Rows cross literal kinds by
// depth, consumer, declaring load, fallback kind and stored data, each answer from V30 §§18 and 25 (main's where V30
// does not decide), in the four held modes.

import assert from "node:assert/strict";
import test from "node:test";

import type { Expression } from "../../../src/ast.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { LOAD_DEFAULT_FORMS } from "../../../src/type-inference/core/consumers/operations/fallback-source.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { HELD_MODES } from "../../helpers/type-core-held-host.js";
import { publishedRoute } from "../../helpers/type-core-oracles.js";
import { firstStop } from "../../helpers/type-core/emitted-build.js";
import { summary } from "../../helpers/type-core/type-core-discharge-runtime-setup.js";

/** A scalar literal at the read's leaf: its declared kind, a fallback of another kind and one of its own, stored data. */
interface Leaf {
  readonly name: string;
  readonly type: string;
  readonly literal: string;
  /** What `say` shows for the literal, `null` for the literal `null`. */
  readonly shown: string | null;
  readonly right: string;
  readonly stored: SerializableRuntimeValue;
}

const LEAVES: readonly Leaf[] = [
  { name: "null", type: "integer", literal: "null", shown: null, right: "7", stored: 8 },
  { name: "a whole number", type: "integer", literal: "1", shown: "1", right: "7", stored: 8 },
  {
    name: "a boolean",
    type: "boolean",
    literal: "true",
    shown: "true",
    right: "false",
    stored: false,
  },
  { name: "a text", type: "string", literal: '"s"', shown: "s", right: '"x"', stored: "t" },
];
/** A fraction: of another kind than each leaf's declared one, and of the whole number's family (V30 §12, rule 1.2). */
const WRONG = "2.5";

/** A shape around the leaf: its declared type, its literal, the read, a `get` on its last step, and data. */
interface Shape {
  readonly name: string;
  readonly declared: (type: string) => string;
  readonly literal: (leaf: string) => string;
  readonly read: string;
  /** The `get` after the receiver's own steps, of the leaf's entry and of a missing one; `null` without a `get`. */
  readonly get: {
    readonly receiver: string;
    readonly key: string;
    readonly missing: string;
  } | null;
  readonly stored: (leaf: SerializableRuntimeValue) => SerializableRuntimeValue;
}

const list = (item: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "list",
  items: [item],
});
const set = (item: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "set",
  items: [item],
});
const dict = (value: SerializableRuntimeValue): SerializableRuntimeValue => ({
  kind: "dict",
  entries: [{ key: "a", value }],
});
const inList = { receiver: "", key: "0", missing: "1" };
const inDict = { receiver: "", key: '"a"', missing: '"b"' };

const SHAPES: readonly Shape[] = [
  {
    name: "no collection",
    declared: (t) => `${t}?`,
    literal: (l) => l,
    read: "",
    get: null,
    stored: (v) => v,
  },
  {
    name: "a list",
    declared: (t) => `list[${t}?]`,
    literal: (l) => `[${l}]`,
    read: "[0]",
    get: inList,
    stored: list,
  },
  {
    name: "a dict",
    declared: (t) => `dict[string, ${t}?]`,
    literal: (l) => `dict{a: ${l}}`,
    read: '["a"]',
    get: inDict,
    stored: dict,
  },
  {
    // (a dict's keys type no value: a computed one leaves the default a literal)
    name: "a dict with a computed key",
    declared: (t) => `dict[string, ${t}?]`,
    literal: (l) => `dict{["a" + ""]: ${l}}`,
    read: '["a"]',
    get: inDict,
    stored: dict,
  },
  {
    name: "a set",
    declared: (t) => `set[${t}?]`,
    literal: (l) => `set[${l}]`,
    read: ".first",
    get: null,
    stored: set,
  },
  {
    name: "a list in a list",
    declared: (t) => `list[list[${t}?]]`,
    literal: (l) => `[[${l}]]`,
    read: "[0][0]",
    get: { ...inList, receiver: "[0]" },
    stored: (v) => list(list(v)),
  },
  {
    name: "a list in a dict",
    declared: (t) => `dict[string, list[${t}?]]`,
    literal: (l) => `dict{a: [${l}]}`,
    read: '["a"][0]',
    get: { ...inList, receiver: '["a"]' },
    stored: (v) => dict(list(v)),
  },
  {
    name: "a dict in a list",
    declared: (t) => `list[dict[string, ${t}?]]`,
    literal: (l) => `[dict{a: ${l}}]`,
    read: '[0]["a"]',
    get: { ...inDict, receiver: "[0]" },
    stored: (v) => list(dict(v)),
  },
  {
    name: "a set in a list",
    declared: (t) => `list[set[${t}?]]`,
    literal: (l) => `[set[${l}]]`,
    read: "[0].first",
    get: null,
    stored: (v) => list(set(v)),
  },
  {
    name: "a list in parentheses, its leaf too",
    declared: (t) => `list[${t}?]`,
    literal: (l) => `([(${l})])`,
    read: "[0]",
    get: inList,
    stored: list,
  },
];

const CONSUMERS = ["otherwise", "get", "get of a missing entry", "get, then otherwise"] as const;
const DECLARATIONS = ["this load", "an earlier load", "a later load", "none"] as const;
const FALLBACKS = ["another kind", "its own kind"] as const;
const STORAGE = ["absent", "held"] as const;

interface Row {
  readonly name: string;
  readonly source: string;
  readonly stored: SerializableRuntimeValue | null;
  /** TSV041 at the fallback, its line and offsets, where V30 gives it; else what the run says. */
  readonly answer:
    | { readonly error: number; readonly start: number; readonly end: number }
    | { readonly said: string };
}

/** The family's rows, each answer from V30 §§18 and 25 (main's where V30 does not decide). */
function family(): readonly Row[] {
  const rows: Row[] = [];
  for (const leaf of LEAVES)
    for (const shape of SHAPES)
      for (const consumer of CONSUMERS)
        for (const declaration of DECLARATIONS)
          for (const fallback of FALLBACKS)
            for (const storage of STORAGE) {
              const name = `${leaf.name} in ${shape.name}, ${consumer}, declared by ${declaration}, a fallback of ${fallback}, ${storage}`;
              // (left out: a set's `first` and a scalar have no get; a load a fallback reads declares nothing (ADR 0021
              // rule 6.2); `default: null` without a declared key is its own error (V30 §25); stored data under a
              // default of only null, which the route takes as any (#5636))
              if (
                (shape.get === null && consumer !== "otherwise") ||
                declaration === "this load" ||
                (declaration === "none" &&
                  leaf.shown === null &&
                  (shape.read === "" || storage === "held"))
              )
                continue;
              const value = fallback === "another kind" ? WRONG : leaf.right;
              const load = `load("k", default: ${shape.literal(leaf.literal)})`;
              const get = (key: string) =>
                `${load}${shape.get?.receiver ?? ""}.get(${key}, default:`;
              const read =
                consumer === "otherwise"
                  ? `${load}${shape.read} otherwise ${value}`
                  : consumer === "get"
                    ? `${get(shape.get!.key)} ${value})`
                    : consumer === "get of a missing entry"
                      ? `${get(shape.get!.missing)} ${value})`
                      : `${get(shape.get!.key)} null) otherwise ${value}`;
              const declaring = `let seed: ${shape.declared(leaf.type)} = load("k", default: ${shape.literal("null")})`;
              const said = `say ${read}`;
              const lines =
                declaration === "an earlier load"
                  ? [declaring, said]
                  : declaration === "a later load"
                    ? [said, declaring]
                    : [said];
              const source = `${lines.join("\n")}\nexit\n`;
              const start = source.indexOf(said) + said.lastIndexOf(value);
              const stored = storage === "held" ? shape.stored(leaf.stored) : null;
              // the read's own value: none for a missing entry, else stored data, which fits each load's type here,
              // else the default's leaf; a `get` keeps a present `null` (V30 §18)
              const found =
                consumer === "get of a missing entry"
                  ? null
                  : stored !== null
                    ? String(leaf.stored)
                    : leaf.shown;
              const shown =
                found !== null
                  ? found
                  : consumer === "get" && leaf.shown === null
                    ? "null"
                    : value.replace(/^"|"$/g, "");
              // a declared key types the load (V30 §25): a fallback of another kind is TSV041 (V30 §18). Undeclared, the
              // default's type: a fraction joins a whole number's family (rule 1.2) and differs from a boolean or a text;
              // after a read of only `null`, which V30 leaves open, main's family answer plays it
              const error =
                fallback === "another kind" &&
                (declaration !== "none" || leaf.type === "boolean" || leaf.type === "string");
              rows.push({
                name,
                source,
                stored,
                answer: error
                  ? { error: lines.indexOf(said) + 1, start, end: start + value.length }
                  : { said: shown },
              });
            }
  return rows;
}

/** What one row's route gives in one mode that its answer does not: each a line. */
function departures(row: Row, route: ReturnType<typeof publishedRoute>): string[] {
  if (route.plan === "outside") return [`refused: ${route.outside}`];
  const errors = route.diagnostics.filter((d) => d.severity === "error");
  if ("error" in row.answer) {
    const { error, start, end } = row.answer;
    return route.plan === null &&
      errors.some(
        (d) => d.code === "TSV041" && d.span.start.offset === start && d.span.end.offset === end,
      )
      ? []
      : [
          `no TSV041 at the fallback on line ${error} (${errors.map((d) => `${d.code}@${d.span.start.line + 1}`).join(", ") || "a plan"})`,
        ];
  }
  if (route.plan === null)
    return [`no plan: ${errors.map((d) => `${d.code}@${d.span.start.line + 1}`).join(", ")}`];
  const plan: InstructionPlan = route.plan;
  const result = firstStop(plan, {
    scriptStorage: row.stored === null ? [] : [{ key: "k", value: row.stored }],
  });
  const ran = summary(result.events, result.status);
  return JSON.stringify(ran.said) === JSON.stringify([row.answer.said]) && ran.failure === null
    ? []
    : [`said ${JSON.stringify(ran.said)}, failed ${ran.failure}`];
}

test("a declared key's load with a literal default types its fallback by the declaration, in the four held modes (#5412)", () => {
  const found: string[] = [];
  // (rows that differ only in stored data share one compile, and a compile error is checked once)
  const bySource = new Map<string, Row[]>();
  for (const row of family()) bySource.set(row.source, [...(bySource.get(row.source) ?? []), row]);
  for (const [source, rows] of bySource)
    for (const mode of HELD_MODES) {
      const route = mode.run(() => publishedRoute([{ path: "main.tease", source }], []));
      for (const row of "error" in rows[0]!.answer ? rows.slice(0, 1) : rows)
        for (const line of mode.run(() => departures(row, route)))
          found.push(`${row.name} [${mode.name}]: ${line}`);
    }
  assert.deepEqual(found, []);
});

test("a load's default walks the eight admitted kinds, and names every other kind of expression inferred (#5412)", () => {
  const admitted: readonly Expression["kind"][] = [
    "booleanLiteral",
    "nullLiteral",
    "numberLiteral",
    "stringLiteral",
    "listLiteral",
    "setLiteral",
    "dictLiteral",
    "parenthesizedExpression",
  ];
  assert.deepEqual(
    Object.entries(LOAD_DEFAULT_FORMS)
      .filter(([, form]) => form !== "inferred")
      .map(([kind]) => kind)
      .sort(),
    [...admitted].sort(),
  );
});
