// #5272's case family: a read of an unwritten place after a store of outside data the run checks, its expected answers
// derived from V30 §§12–13 and ADR 0021 rules 1.1–1.3, 1.7 and 1.9, never from an engine. The axes are the read's
// forms and the store's crossed with what admission's decision reads: the decider, the widening of `integer` to
// `number` (`admission/decision.ts`) and the null rule (`admission/admitted.ts`).

import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

export const FORMS = [
  "root",
  "list element",
  "dict element",
  "record field",
  "record field, whole record stored",
] as const;
export const KINDS = ["text", "whole number"] as const;
export const DECIDERS = ["inherited copy", "literal"] as const;
export const POSITIONS = ["straight-line", "under a condition", "on both arms"] as const;
/** A later store of a fraction (rule 1.2), which widens a whole-number place only. */
export const WIDENINGS = ["none", "straight-line", "under a condition"] as const;
/** A later `null` store (rule 1.2), or a copied written type that admits `null` (V30 §12), an inherited copy's only. */
export const NULLS = ["none", "a later null store", "the copied type admits null"] as const;
export const CONSUMERS = [
  "named cell",
  "plain copy",
  "decided variable",
  "written variable",
  "list literal",
  "unguarded use",
  "use under a null test",
] as const;

export interface FamilyAxes {
  readonly form: (typeof FORMS)[number];
  readonly kind: (typeof KINDS)[number];
  readonly decider: (typeof DECIDERS)[number];
  readonly position: (typeof POSITIONS)[number];
  readonly widening: (typeof WIDENINGS)[number];
  readonly nulls: (typeof NULLS)[number];
  readonly consumer: (typeof CONSUMERS)[number];
}

export interface FamilyInput {
  readonly label: string;
  readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
  /** What the run says before it exits, or the line where it fails. */
  readonly end: readonly string[] | { readonly failedAt: number };
}

export interface FamilyCase {
  readonly name: string;
  readonly axes: FamilyAxes;
  readonly source: string;
  /**
   * `null` where the script compiles; else the line of its one compile error, where a plan whose runs end as `inputs`
   * say, each wrong value stopped at that line by its check, is also right (ADR 0021 rule 1.10).
   */
  readonly errorAt: number | null;
  /** Each run's end where the script compiles. */
  readonly inputs: readonly FamilyInput[];
}

/** Whether a combination of axes is a case: a fraction widens only a whole number, and only a copy brings a type. */
function applies(axes: Omit<FamilyAxes, "consumer">): boolean {
  if (axes.kind === "text" && axes.widening !== "none") return false;
  return !(axes.decider === "literal" && axes.nulls === "the copied type admits null");
}

export function familyCases(): FamilyCase[] {
  const cases: FamilyCase[] = [];
  for (const form of FORMS)
    for (const kind of KINDS)
      for (const decider of DECIDERS)
        for (const position of POSITIONS)
          for (const widening of WIDENINGS)
            for (const nulls of NULLS) {
              const axes = { form, kind, decider, position, widening, nulls };
              if (!applies(axes)) continue;
              for (const consumer of CONSUMERS) cases.push(familyCase({ ...axes, consumer }));
            }
  return cases;
}

/** The combinations whose answer another cause decides, each with the issue that holds it: no case asserts them. */
export const LEFT_OUT: readonly {
  readonly issue: number;
  readonly matches: (axes: FamilyAxes) => boolean;
}[] = [
  {
    // the read of a whole-number place stays raw: a test's narrowing and widening meet it there
    issue: 5445,
    matches: (axes) => axes.kind === "whole number",
  },
  {
    // a copy of an optional written result is strict, so its own later fraction is refused
    issue: 5437,
    matches: (axes) =>
      axes.kind === "whole number" &&
      axes.nulls === "the copied type admits null" &&
      axes.widening !== "none",
  },
  {
    // with no type test in the program, an unguarded member read of a maybe-null place is refused
    issue: 5436,
    matches: (axes) =>
      axes.kind === "text" && axes.nulls !== "none" && axes.consumer === "unguarded use",
  },
];

/**
 * The kept cases: one per combination of the axes but the consumer, each consumer in turn, and a combination
 * `LEFT_OUT` names left out.
 */
export function keptCases(): FamilyCase[] {
  return sampled(familyCases(), LEFT_OUT);
}

/** Of `all`, whose combinations each give one case per consumer in `CONSUMERS`' order, the cut `keptCases` names. */
function sampled<Axes, Case extends { readonly axes: Axes }>(
  all: readonly Case[],
  leftOut: readonly { readonly matches: (axes: Axes) => boolean }[],
): Case[] {
  const kept: Case[] = [];
  for (let at = 0; at < all.length; at += CONSUMERS.length) {
    const found = all[at + ((at / CONSUMERS.length) % CONSUMERS.length)]!;
    if (!leftOut.some((left) => left.matches(found.axes))) kept.push(found);
  }
  return kept;
}

const LHS: Record<FamilyAxes["form"], string> = {
  root: "p",
  "list element": "p[0]",
  "dict element": 'p["a"]',
  "record field": "p.a",
  "record field, whole record stored": "p.a",
};

/** A value a run takes: one the script holds, or a record's member the outside value leaves out. */
type Held = SerializableRuntimeValue | "missing";

const record = (a: Held): SerializableRuntimeValue => ({
  kind: "object",
  properties: a === "missing" ? [] : [{ name: "a", value: a }],
});

function familyCase(axes: FamilyAxes): FamilyCase {
  const text = axes.kind === "text";
  const lhs = LHS[axes.form];
  const whole = axes.form === "record field, whole record stored";
  const optional = axes.nulls === "the copied type admits null";
  const scalar = `${text ? "string" : "integer"}${optional ? "?" : ""}`;
  const seed = text ? '"seed"' : "9";
  const lines: string[] = [];
  if (axes.decider === "inherited copy") {
    const result =
      axes.form === "list element"
        ? [`${scalar}[]`, `[${seed}]`]
        : axes.form === "dict element"
          ? [`${scalar} dict`, `dict{a: ${seed}}`]
          : [scalar, seed];
    lines.push(`function calc: ${result[0]} { return ${result[1]} }`);
    lines.push(axes.form.startsWith("record") ? "let p = {a: calc()}" : "let p = calc()");
  } else
    lines.push(
      axes.form === "list element"
        ? `let p = [${seed}]`
        : axes.form === "dict element"
          ? `let p = dict{a: ${seed}}`
          : axes.form.startsWith("record")
            ? `let p = {a: ${seed}}`
            : `let p = ${seed}`,
    );
  const ingress = `${whole ? "p" : lhs} = replacement`;
  const ingressLines: number[] = [];
  const store = (): void => {
    lines.push(ingress);
    ingressLines.push(lines.length);
  };
  if (axes.position === "straight-line") store();
  else {
    lines.push("if flag {");
    store();
    if (axes.position === "on both arms") {
      lines.push("} else {");
      store();
    }
    lines.push("}");
  }
  if (axes.consumer === "decided variable") lines.push(`let m = ${text ? '"other"' : "9"}`);
  // the first line that reads the place, and the consumer's own
  const readLine = lines.length + 1;
  const consumerLine = pushConsumer(lines, axes.consumer, lhs, {
    written: text ? "string" : "integer",
    other: text ? "integer" : "number",
    use: text ? `${lhs}.length` : `${lhs} + 1`,
  });
  if (axes.widening === "straight-line") lines.push(`${lhs} = 1.5`);
  if (axes.widening === "under a condition") lines.push("if late {", `${lhs} = 1.5`, "}");
  const laterStores = axes.widening === "straight-line" || axes.nulls === "a later null store";
  const laterStore = lines.length + (axes.widening === "straight-line" ? 0 : 1);
  if (axes.nulls === "a later null store") lines.push(`${lhs} = null`);
  lines.push('say "after"', "exit");
  const source = lines.join("\n") + "\n";

  // The place's type (ADR 0021 rules 1.1–1.3): its decider's kind, widened to `number` by a fraction anywhere, optional
  // where a `null` can reach it.
  const widened = axes.widening !== "none";
  const nullable = axes.nulls !== "none";
  // ADR 0021 rule 1.9: a possibly null value where its non-null type is required; rule 1.2: a `number` into a written
  // `integer` place. Each is the script's one compile error, at the line that uses the value.
  const errorAt =
    (axes.consumer === "unguarded use" && nullable) ||
    (axes.consumer === "written variable" && !text && widened)
      ? consumerLine
      : null;

  const good = text ? "next" : 8;
  const values: { readonly label: string; readonly replacement: Held; readonly flag: boolean }[] = [
    { label: "valid", replacement: good, flag: true },
    { label: "wrong ingress", replacement: text ? 8 : "x", flag: true },
    { label: "null ingress", replacement: null, flag: true },
    // (the path that skips the store, or takes its other arm, only where the store is branched)
    ...(axes.position === "straight-line"
      ? []
      : [{ label: "nonstoring path", replacement: good, flag: false }]),
    ...(text ? [] : [{ label: "fraction", replacement: 1.5, flag: true }]),
    ...(whole ? [{ label: "missing member", replacement: "missing" as const, flag: true }] : []),
  ];
  const inputs = values.map(({ label, replacement, flag }): FamilyInput => {
    const globals = {
      replacement: whole || replacement === "missing" ? record(replacement) : replacement,
      flag,
      late: false,
    };
    const stores = axes.position !== "under a condition" || flag;
    const at = axes.position === "on both arms" && !flag ? ingressLines[1]! : ingressLines[0]!;
    const value: Held = stores ? replacement : text ? "seed" : 9;
    // the store's check: the place's kind, `number` once widened, `null` where optional; a missing member is the read's
    const fits =
      value === "missing" ||
      (value === null
        ? nullable
        : text
          ? typeof value === "string"
          : typeof value === "number" && (widened || Number.isInteger(value)));
    if (!fits) return { label, globals, end: { failedAt: at } };
    if (value === "missing") {
      // (`is` answers for a missing member, ADR 0021 rule 4.6; any other read and a store of it fail, V30 §15)
      if (axes.consumer === "unguarded use" || axes.consumer === "use under a null test")
        return { label, globals, end: { failedAt: readLine } };
      return { label, globals, end: laterStores ? { failedAt: laterStore } : ["after"] };
    }
    const said: string[] = [];
    if (axes.consumer === "unguarded use" || axes.consumer === "use under a null test") {
      if (value === null) {
        if (axes.consumer === "unguarded use")
          return { label, globals, end: { failedAt: consumerLine } };
      } else said.push(String(typeof value === "string" ? value.length : Number(value) + 1));
    } else if (typeof value === "number") {
      // a text place never holds a whole number, so its test is false; a number passes `is number`, and a written
      // `integer` takes only a whole one
      if (axes.consumer === "written variable" && !Number.isInteger(value))
        return { label, globals, end: { failedAt: consumerLine } };
      if (!text) said.push(String(value));
    }
    said.push("after");
    return { label, globals, end: said };
  });
  const name = Object.values(axes).join(", ");
  return { name, axes, source, errorAt, inputs };
}

/**
 * The ways a place's decision and its read may meet a checked read's proof (ruling 69689, 2b): `computeDecided`'s early
 * paths (`the scan` none; `plain stores`, the outside value stored only once tested; `no kind`, no store deciding),
 * crossed with a test's narrowing on the read's way, for the kinds a checked read takes, nullable and not.
 */
const PATH_FORMS = ["root", "record field"] as const;
const PATH_KINDS = ["text", "truth value"] as const;
const PATH_NULLS = ["none", "a later null store"] as const;
const EARLY_PATHS = ["the scan", "plain stores", "no kind"] as const;
const NARROWINGS = ["none", "a guard", "a proof", "a loop exit"] as const;

export interface PathAxes {
  readonly form: (typeof PATH_FORMS)[number];
  readonly kind: (typeof PATH_KINDS)[number];
  readonly nulls: (typeof PATH_NULLS)[number];
  readonly early: (typeof EARLY_PATHS)[number];
  readonly narrowing: (typeof NARROWINGS)[number];
  readonly consumer: (typeof CONSUMERS)[number];
}

export interface PathCase {
  readonly name: string;
  readonly axes: PathAxes;
  readonly source: string;
  /** As `FamilyCase.errorAt`. */
  readonly errorAt: number | null;
  readonly inputs: readonly FamilyInput[];
}

export function pathCases(): PathCase[] {
  const cases: PathCase[] = [];
  for (const form of PATH_FORMS)
    for (const kind of PATH_KINDS)
      for (const nulls of PATH_NULLS)
        for (const early of EARLY_PATHS)
          for (const narrowing of NARROWINGS)
            for (const consumer of CONSUMERS)
              cases.push(pathCase({ form, kind, nulls, early, narrowing, consumer }));
  return cases;
}

/** The path combinations another cause decides, with the issue that holds each. */
export const PATH_LEFT_OUT: readonly {
  readonly issue: number;
  readonly matches: (axes: PathAxes) => boolean;
}[] = [
  {
    // an unguarded member read of a maybe-null place that a tested outside value reaches is refused
    issue: 5436,
    matches: (axes) =>
      axes.kind === "text" &&
      axes.nulls !== "none" &&
      axes.consumer === "unguarded use" &&
      axes.narrowing === "none" &&
      axes.early === "plain stores",
  },
];

/** The kept path cases, cut as `keptCases` cuts the family. */
export function keptPathCases(): PathCase[] {
  return sampled(pathCases(), PATH_LEFT_OUT);
}

/** Pushes `consumer`'s lines, its type test for `other`, and returns the consumer's own first line. */
function pushConsumer(
  lines: string[],
  consumer: (typeof CONSUMERS)[number],
  lhs: string,
  { written, other, use }: Readonly<Record<"written" | "other" | "use", string>>,
): number {
  if (consumer === "unguarded use") return lines.push(`say ${use}`);
  if (consumer === "use under a null test")
    return lines.push(`if ${lhs} != null {`, `say ${use}`, "}") - 1;
  const insides: Record<string, string[]> = {
    "named cell": [`let n = {copy: ${lhs}}`, "say n.copy"],
    "plain copy": [`let n = ${lhs}`, "say n"],
    "decided variable": [`m = ${lhs}`, "say m"],
    "written variable": [`let m: ${written} = ${lhs}`, "say m"],
    "list literal": [`let n = [${lhs}]`, "say n[0]"],
  };
  const inside = insides[consumer]!;
  lines.push(`if ${lhs} is ${other} {`, ...inside, "}");
  return lines.length - inside.length;
}

function pathCase(axes: PathAxes): PathCase {
  const text = axes.kind === "text";
  const lhs = axes.form === "root" ? "p" : "p.a";
  const kindName = text ? "string" : "boolean";
  // (the consumers' test is of a kind the decided place never holds, as the family's is)
  const other = text ? "integer" : "string";
  const seed = text ? '"seed"' : "true";
  const nullable = axes.nulls !== "none";
  const lines: string[] = [];
  const at = (value: string): string => (axes.form === "root" ? value : `{a: ${value}}`);
  lines.push(`let p = ${at(axes.early === "no kind" ? "replacement" : seed)}`);
  let storeLine = 0;
  if (axes.early === "plain stores")
    lines.push("let q = replacement", `if q is ${kindName} {`, `${lhs} = q`, "}");
  else {
    lines.push(`${lhs} = replacement`);
    storeLine = lines.length;
  }
  if (axes.narrowing === "a proof") lines.push(`if ${lhs} is not ${kindName} {`, "exit", "}");
  if (axes.narrowing === "a loop exit")
    lines.push(`while ${lhs} is not ${kindName} {`, `${lhs} = ${seed}`, "}");
  if (axes.narrowing === "a guard") lines.push(`if ${lhs} != null {`);
  if (axes.consumer === "decided variable") lines.push(`let m = ${seed}`);
  const consumerLine = pushConsumer(lines, axes.consumer, lhs, {
    written: kindName,
    other,
    use: text ? `${lhs}.length` : `${lhs} == true`,
  });
  if (axes.narrowing === "a guard") lines.push("}");
  if (nullable) lines.push(`${lhs} = null`);
  lines.push('say "after"', "exit");
  const source = lines.join("\n") + "\n";

  // The place's decision (ADR 0021 rules 1.1–1.3, V30 §12): its literal's kind, also over an earlier outside store
  // where the loop's store is the only literal (`no kind`), optional where a `null` store reaches it; with `no kind`
  // and no loop, nothing decides it and nothing is checked.
  const decided = axes.early !== "no kind" || axes.narrowing === "a loop exit";
  const narrowsNull = axes.narrowing !== "none";
  // rule 1.9: a possibly null value where its non-null type is required; rule 1.1: a value a test proved of another
  // kind stored into a place of the decided kind
  const errorAt =
    (text && axes.consumer === "unguarded use" && nullable && !narrowsNull) ||
    (!decided && (axes.consumer === "written variable" || axes.consumer === "decided variable"))
      ? consumerLine
      : null;
  const isKind = (value: SerializableRuntimeValue): boolean =>
    text ? typeof value === "string" : typeof value === "boolean";
  const values: { readonly label: string; readonly replacement: SerializableRuntimeValue }[] = [
    { label: "valid", replacement: text ? "next" : false },
    { label: "wrong ingress", replacement: text ? 8 : "x" },
    { label: "null ingress", replacement: null },
  ];
  const inputs = values.map(({ label, replacement }): FamilyInput => {
    const globals = { replacement };
    const fail = (line: number): FamilyInput => ({ label, globals, end: { failedAt: line } });
    const fits = isKind(replacement) || (replacement === null && nullable);
    // the stores: a decided place checks each outside store (a `no kind` place's first one, its initializer, first)
    if (decided && axes.early !== "plain stores" && !fits)
      return fail(axes.early === "no kind" ? 1 : storeLine);
    let value: SerializableRuntimeValue =
      axes.early === "plain stores"
        ? isKind(replacement)
          ? replacement
          : text
            ? "seed"
            : true
        : replacement;
    if (axes.narrowing === "a proof" && !isKind(value)) return { label, globals, end: [] };
    if (axes.narrowing === "a loop exit" && !isKind(value)) value = text ? "seed" : true;
    const said: string[] = [];
    const runs = axes.narrowing !== "a guard" || value !== null;
    if (runs) {
      const used = (): FamilyInput | null => {
        if (!text) said.push(String(value === true));
        else if (typeof value === "string") said.push(String(value.length));
        else return fail(consumerLine);
        return null;
      };
      if (axes.consumer === "unguarded use") {
        const failed = used();
        if (failed !== null) return failed;
      } else if (axes.consumer === "use under a null test") {
        if (value !== null) {
          const failed = used();
          if (failed !== null) return failed;
        }
      } else {
        // the consumers' test is true only for an undecided place's outside value
        const tested =
          text && typeof value === "number"
            ? String(value)
            : !text && typeof value === "string"
              ? value
              : null;
        if (tested !== null) {
          if (axes.consumer === "written variable" || axes.consumer === "decided variable")
            return fail(consumerLine);
          said.push(tested);
        }
      }
    }
    said.push("after");
    return { label, globals, end: said };
  });
  return { name: Object.values(axes).join(", "), axes, source, errorAt, inputs };
}
