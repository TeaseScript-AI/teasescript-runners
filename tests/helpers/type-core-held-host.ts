import { createSerializableObject } from "../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { analyseCore } from "../../src/type-inference/core/answers.js";
import {
  withTestAllowance,
  withTestDemandAllowance,
} from "../../src/type-inference/core/budget.js";
import { coreRequest } from "./type-core-analysis.js";
import { inMode } from "./type-core-oracles-modes.js";

/*
 * long-comment -- which issue each holder and read comes from and why each case sorts its own host values
 * Host data a script place holds through its stores (#1432, #1415): a generated family over the holder: a list's
 * element, an object's property, a host property, a chain of copies, copies inside objects, a selection, a `get`
 * default, a property's store, a parameter, a parameter's default, a loop variable, a function's result, an add, an
 * `addAll` (and seven fixed `addAll` texts), a dictionary's values list through a copy and an object's own
 * `values` property (#1452), the copy graph's topology (a ring, two places copying each other, a ring with a tail), and
 * the read's other sources (a typed parse, a written type, an unrestricted written type, its dictionary's values list and
 * a copy projecting below it: #1450), and reads of values no place holds (a dictionary literal's values, a list
 * literal's element, an object literal's property, a fallback, a `get`'s default: #1491, #1502). The other axes are its
 * depth; the consumer (an interpolation, a `say`, a repeat count, an arithmetic operand, a fallback's left in
 * requirement mode, a written store); and the stores around the read (none, a replacement before it, one after it). Each
 * case runs with independent host globals whose values its own predicate sorts (`needs` and the holder's literal),
 * never the checker's. The families runner reads the family, the four modes (`HELD_MODES`) and its stop search
 * (`heldStops`, which goes with the runner's stop modes).
 */

/** A holder at a depth: the lines that store the host data, the read's text, and what its literal requires of the data. */
interface Holder {
  readonly lines: readonly string[];
  readonly read: string;
  /** The lines the consumer's own stand in (a function's body, a loop's), where the read is there. */
  readonly around?: (body: readonly string[]) => readonly string[];
  /** The type the literal around the host data gives it (a list's other element, a receiver's), or none. */
  readonly integer: boolean;
  /** The value the read gives for the host data's, where it is another (a fallback's for `null`). */
  readonly gives?: (value: SerializableRuntimeValue) => SerializableRuntimeValue;
}

const nest = (
  depth: number,
  inner: string,
  wrap: (text: string, level: number) => string,
): string => {
  let text = inner;
  for (let level = 0; level < depth; level += 1) text = wrap(text, level);
  return text;
};

const fields = (depth: number, name = "f"): string =>
  Array.from({ length: depth }, (_, i) => `.${name}${depth - 1 - i}`).join("");

const HOLDERS: Readonly<Record<string, (depth: number) => Holder>> = {
  list: (depth) => ({
    lines: [`let xs = ${nest(depth - 1, "[hostValue, 4]", (text) => `[${text}]`)}`],
    read: `xs${"[0]".repeat(depth)}`,
    integer: true,
  }),
  record: (depth) => ({
    lines: [`let root = ${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}`],
    read: `root${fields(depth)}`,
    integer: false,
  }),
  member: (depth) => ({
    lines: [`let root = ${nest(depth, "hostValue.n", (text, i) => `{f${i}: ${text}}`)}`],
    read: `root${fields(depth)}`,
    integer: false,
  }),
  copies: (depth) => ({
    lines: [
      "let root = {f: hostValue}",
      ...Array.from({ length: depth }, (_, i) => `let c${i + 1} = ${i === 0 ? "root" : `c${i}`}`),
    ],
    read: `c${depth}.f`,
    integer: false,
  }),
  wrappers: (depth) => ({
    lines: [
      "let root = {f: hostValue}",
      ...Array.from(
        { length: depth },
        (_, i) => `let w${i + 1} = {q: ${i === 0 ? "root" : `w${i}`}, spare: {k: ${i + 1}}}`,
      ),
    ],
    read: `w${depth}${".q".repeat(depth)}.f`,
    integer: false,
  }),
  selection: (depth) => ({
    lines: [`let root = {f: ${nest(depth, "hostValue", (text) => `[${text}, 7][0]`)}}`],
    read: "root.f",
    integer: true,
  }),
  getDefault: (depth) => ({
    lines: [
      "let items = [1]",
      `let root = ${nest(depth - 1, "{f: items.get(4, default: hostValue)}", (text, i) => `{g${i}: ${text}}`)}`,
    ],
    read: `root${fields(depth - 1, "g")}.f`,
    integer: true,
  }),
  field: (depth) => ({
    lines: [
      `let root = ${nest(depth, "1", (text, i) => `{f${i}: ${text}}`)}`,
      `root${fields(depth)} = hostValue`,
    ],
    read: `root${fields(depth)}`,
    integer: true,
  }),
  add: (depth) => ({
    lines: [
      `let xs = ${nest(depth - 1, "[4]", (text) => `[${text}]`)}`,
      `xs${"[0]".repeat(depth - 1)}.add(hostValue)`,
    ],
    read: `xs${"[0]".repeat(depth - 1)}[1]`,
    integer: true,
  }),
  parameter: (depth) => ({
    lines: [],
    read: `v${fields(depth)}`,
    around: (body) => [
      "function show(v) {",
      ...body.map((line) => `  ${line}`),
      "}",
      `show(${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)})`,
    ],
    integer: false,
  }),
  default: (depth) => ({
    lines: [],
    read: `v${fields(depth)}`,
    around: (body) => [
      `function show(v = ${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}) {`,
      ...body.map((line) => `  ${line}`),
      "}",
      "show()",
    ],
    integer: false,
  }),
  loop: (depth) => ({
    lines: [],
    read: `e${fields(depth)}`,
    around: (body) => [
      `for e in [${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}] {`,
      ...body.map((line) => `  ${line}`),
      "}",
    ],
    integer: false,
  }),
  result: (depth) => ({
    lines: [
      "function build(seed) {",
      `  return ${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}`,
      "}",
      "let r = build(1)",
    ],
    read: `r${fields(depth)}`,
    integer: false,
  }),
  // the copy graph's topology: a ring of copies, two places copying each other, a ring with a tail of copies
  ring: (depth) => ({
    lines: [
      ...Array.from({ length: depth + 1 }, (_, i) => `let c${i} = {f: hostValue}`),
      ...Array.from({ length: depth + 1 }, (_, i) => `c${i} = c${(i + 1) % (depth + 1)}`),
    ],
    read: "c0.f",
    integer: false,
  }),
  twoWay: (depth) => ({
    lines: [
      `let a = ${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}`,
      "let b = a",
      "a = b",
    ],
    read: `a${fields(depth)}`,
    integer: false,
  }),
  ringTail: (depth) => ({
    lines: [
      "let r0 = {f: hostValue}",
      "let r1 = r0",
      "r0 = r1",
      ...Array.from({ length: depth }, (_, i) => `let t${i + 1} = ${i === 0 ? "r1" : `t${i}`}`),
    ],
    read: `t${depth}.f`,
    integer: false,
  }),
  // the finishing read's other sources: a typed parse (F18) and a written type
  typed: (depth) => ({
    lines: [
      `let root = fromJson(hostValue, default: ${nest(depth, "2", (text, i) => `{f${i}: ${text}}`)})`,
    ],
    read: `root${fields(depth)}`,
    integer: true,
  }),
  written: (depth) => ({
    lines: [
      `let xs: ${"list[".repeat(depth) + "integer" + "]".repeat(depth)} = ${nest(depth - 1, "[hostValue, 4]", (text) => `[${text}]`)}`,
    ],
    read: `xs${"[0]".repeat(depth)}`,
    integer: true,
  }),
  // (an unrestricted written element, which admits every kind: its read holds the host data, and its store owes no
  // boundary by the literal beside it, #1450)
  writtenList: (depth) => ({
    lines: [
      `let xs: ${"list[".repeat(depth - 1)}list${"]".repeat(depth - 1)} = ${nest(depth - 1, "[hostValue, 4]", (text) => `[${text}]`)}`,
    ],
    read: `xs${"[0]".repeat(depth)}`,
    integer: false,
  }),
  // (an unrestricted written dictionary's values list, a list of its elements, #1487)
  writtenDictValues: (depth) => ({
    lines: [
      `let xs: ${"list[".repeat(depth - 1)}dict${"]".repeat(depth - 1)} = ${nest(depth - 1, "dict {a: hostValue, b: 4}", (text) => `[${text}]`)}`,
    ],
    read: `xs${"[0]".repeat(depth - 1)}.values[0]`,
    integer: false,
  }),
  // (a copy projecting below an unrestricted written part, its nearest written prefix admitting every kind, and the
  // object twin, #1487)
  writtenListBelow: (depth) => ({
    lines: [
      `let xs: list = [${nest(depth, "hostValue", (text, i) => `{f${i}: ${text}}`)}]`,
      `let ys = xs[0]${fields(depth)}`,
    ],
    read: "ys",
    integer: false,
  }),
  writtenObjectBelow: (depth) => ({
    lines: [
      `let root: object = ${nest(depth, "[hostValue, 4]", (text, i) => `{f${i}: ${text}}`)}`,
      `let ys = root${fields(depth)}`,
    ],
    read: "ys[0]",
    integer: false,
  }),
  // (a dictionary's values list, read through a copy, whose element is the dictionary's, #1452; and an object's own
  // `values` property beside it)
  dictValues: (depth) => ({
    lines: [
      `let xs = ${nest(depth - 1, "dict {a: hostValue, b: 4}", (text) => `dict {a: ${text}}`)}`,
      "let root = {f: xs.values}",
    ],
    read: `root.f[0]${".values[0]".repeat(depth - 1)}`,
    integer: true,
  }),
  objectValues: (depth) => ({
    lines: [
      `let o = ${nest(depth, "[hostValue, 4]", (text) => `{values: ${text}}`)}`,
      "let root = {f: o.values}",
    ],
    read: `root.f${".values".repeat(depth - 1)}[0]`,
    integer: true,
  }),
  addAll: (depth) => ({
    lines: [
      `let xs = ${nest(depth - 1, "[4]", (text) => `[${text}]`)}`,
      `xs${"[0]".repeat(depth - 1)}.addAll([hostValue])`,
    ],
    read: `xs${"[0]".repeat(depth - 1)}[1]`,
    integer: true,
  }),
  // (reads of values no place holds, nested to the depth: a dictionary literal's values list, a list literal's element,
  // an object literal's property, a fallback and a `get`'s default, #1491, #1502; a literal no store holds, and a
  // fallback's left, leave the host data's type open, a `get`'s default fits the list's element)
  literalValues: (depth) => ({
    lines: [],
    read: nest(depth, "hostValue", (text) => `(dict {a: ${text}, b: 4}).values[0]`),
    integer: false,
  }),
  literalElement: (depth) => ({
    lines: [],
    read: nest(depth, "hostValue", (text) => `[${text}, 4][0]`),
    integer: false,
  }),
  literalProperty: (depth) => ({
    lines: [],
    read: nest(depth, "hostValue", (text) => `({f: ${text}, g: 4}).f`),
    integer: false,
  }),
  fallbackRead: (depth) => ({
    lines: ["let root = {f: hostValue}"],
    read: nest(depth, "root.f", (text) => `(${text} otherwise 2)`),
    integer: false,
    gives: (value) => value ?? 2,
  }),
  getRead: (depth) => ({
    lines: ["let items = [1]"],
    read: nest(depth, "hostValue", (text) => `items.get(4, default: ${text})`),
    integer: true,
  }),
  // (the fixed `addAll` texts of #1445, at depth 1 alone: host data stored below the source list's element, in a field,
  // a deeper field, a nested list and an object copied into the list, and the controls of a replaced element, an inline
  // literal and a single `add`)
  addAllField: () => ({
    lines: [
      "let source = [{n: 0}]",
      "source[0].n = hostValue",
      "let xs = [{n: 0}]",
      "xs.addAll(source)",
    ],
    read: "xs[1].n",
    integer: true,
  }),
  addAllDeeper: () => ({
    lines: [
      "let source = [{m: {n: 0}}]",
      "source[0].m.n = hostValue",
      "let xs = [{m: {n: 0}}]",
      "xs.addAll(source)",
    ],
    read: "xs[1].m.n",
    integer: true,
  }),
  addAllNested: () => ({
    lines: [
      "let source = [[0]]",
      "source[0][0] = hostValue",
      "let xs = [[0]]",
      "xs.addAll(source)",
    ],
    read: "xs[1][0]",
    integer: true,
  }),
  addAllCopied: () => ({
    lines: [
      "let item = {n: 0}",
      "item.n = hostValue",
      "let source = [item]",
      "let xs = [{n: 0}]",
      "xs.addAll(source)",
    ],
    read: "xs[1].n",
    integer: true,
  }),
  addAllReplaced: () => ({
    lines: [
      "let source = [{n: 0}]",
      "source[0] = {n: hostValue}",
      "let xs = [{n: 0}]",
      "xs.addAll(source)",
    ],
    read: "xs[1].n",
    integer: true,
  }),
  addAllLiteral: () => ({
    lines: ["let xs = [{n: 0}]", "xs.addAll([{n: hostValue}])"],
    read: "xs[1].n",
    integer: true,
  }),
  addSingle: () => ({
    lines: ["let item = {n: 0}", "item.n = hostValue", "let xs = [{n: 0}]", "xs.add(item)"],
    read: "xs[1].n",
    integer: true,
  }),
};

/** The holders taken at depth 1 alone (fixed texts). */
const FIXED_HOLDERS = new Set([
  "addAllField",
  "addAllDeeper",
  "addAllNested",
  "addAllCopied",
  "addAllReplaced",
  "addAllLiteral",
  "addSingle",
]);

/** A consumer of the read: its lines, whether the candidate route takes it, and the value it needs and says. */
interface Consumer {
  readonly lines: (read: string) => readonly string[];
  readonly slice: boolean;
  readonly needs: (value: SerializableRuntimeValue) => boolean;
  readonly says: (value: SerializableRuntimeValue) => readonly string[];
}

const whole = (value: SerializableRuntimeValue): value is number =>
  typeof value === "number" && Number.isInteger(value);

/** A value a consumer says: the family's values are these alone. */
const said = (value: SerializableRuntimeValue): value is number | string | boolean | null =>
  ["number", "string", "boolean"].includes(typeof value) || value === null;

const text = (value: SerializableRuntimeValue): string => {
  if (!said(value))
    throw new Error(`a consumer says only a number, text, boolean or null: ${typeof value}`);
  return String(value);
};

const CONSUMERS: Readonly<Record<string, Consumer>> = {
  interpolation: {
    lines: (read) => [`say "\${${read}}"`],
    slice: false,
    needs: said,
    says: (value) => [text(value)],
  },
  say: {
    lines: (read) => [`say ${read}`],
    slice: true,
    needs: (value) => value !== null && said(value),
    says: (value) => [text(value)],
  },
  repeat: {
    lines: (read) => [`repeat ${read} {say "ok"}`],
    slice: true,
    needs: (value) => whole(value) && value >= 0,
    says: (value) => Array.from({ length: Number(value) }, () => "ok"),
  },
  arithmetic: {
    lines: (read) => [`let total = ${read} + 1`, "say total"],
    slice: false,
    needs: (value) => typeof value === "number",
    says: (value) => [String(Number(value) + 1)],
  },
  // (an operation a later statement reads, which a stop leaves to the finishing walk, #1448)
  laterOperation: {
    lines: (read) => ['repeat 2 {say "x"}', `say "\${${read} * 2}"`],
    slice: false,
    needs: (value) => typeof value === "number",
    says: (value) => ["x", "x", String(Number(value) * 2)],
  },
  fallback: {
    // (a fallback's left is read in requirement mode: its kinds give the requirement its right meets, C10)
    lines: (read) => [`let w = ${read} otherwise 1`, "say w"],
    slice: false,
    needs: said,
    says: (value) => [text(value ?? 1)],
  },
  written: {
    lines: (read) => [`let n: integer = ${read}`, "say n"],
    slice: true,
    needs: whole,
    says: (value) => [text(value)],
  },
};

/** The stores around the read: none, a replacement of the holder's root with `hostOther` before it, or one after it. */
const VARIANTS = ["plain", "overwritten", "laterStore"] as const;

/** The values each case is run with, both globals holding the same one; `say` takes only these three. */
const VALUES: readonly SerializableRuntimeValue[] = [2, 0, 2.5, -1, "bad", true, null];
const SAID: readonly SerializableRuntimeValue[] = [2, "t", true];

export interface HeldCase {
  readonly name: string;
  readonly source: string;
  /** Whether the candidate route compiles it (else it is judged at the analysis). */
  readonly slice: boolean;
  /**
   * Each run's host globals, the read's one holding a value and the other a fitting one apart from it (a host object for
   * a host property), with what the run says where the value fits (`null`: rejected before the consumer's effect).
   */
  readonly values: readonly {
    readonly globals: Readonly<Record<string, SerializableRuntimeValue>>;
    readonly says: readonly string[] | null;
  }[];
}

/** A host object as the runtime takes it, its `n` the value. */
function hostObject(value: SerializableRuntimeValue): SerializableRuntimeValue {
  return createSerializableObject([{ name: "n", value }]);
}

/**
 * The family: every holder at depths 1, 2 and 4 with every consumer, and at depth 1 the replacements before and after
 * the read. `few`: the depth 1 cases of the repeat count and the interpolation, as the anchors.
 *
 * @public (the families runner reads it from a built tree, not by an import)
 */
export function heldFamily(few = false): HeldCase[] {
  const cases: HeldCase[] = [];
  for (const [holderName, holder] of Object.entries(HOLDERS))
    for (const depth of few || FIXED_HOLDERS.has(holderName) ? [1] : [1, 2, 4])
      for (const [consumerName, consumer] of Object.entries(CONSUMERS)) {
        if (few && consumerName !== "repeat" && consumerName !== "interpolation") continue;
        // (of the fixed texts, the anchors take `addAllField` alone; of the reads no place holds, the issues')
        if (few && FIXED_HOLDERS.has(holderName) && holderName !== "addAllField") continue;
        if (few && ["literalElement", "literalProperty", "getRead"].includes(holderName)) continue;
        const held = holder(depth);
        // (a fallback's read starts with its parenthesis)
        const root = held.read.replace(/^\(+/, "").split(/[.[]/)[0]!;
        const declared = held.lines.find((line) => line.startsWith(`let ${root} = `)) ?? "";
        // (a replacement only of a declaration holding the host data: one of a store below it would drop the data)
        const variants =
          depth === 1 && !few && declared.includes("hostValue") ? VARIANTS : ["plain"];
        for (const variant of variants) {
          const replacement = `${root} = ${declared.slice(`let ${root} = `.length).replace("hostValue", "hostOther")}`;
          const lines = [
            ...held.lines,
            ...(variant === "overwritten" ? [replacement] : []),
            'say "BEFORE"',
            ...(held.around ?? ((body) => body))(consumer.lines(held.read)),
            ...(variant === "laterStore" ? [replacement] : []),
            'say "AFTER"',
            "exit",
          ];
          // (an add, a function, a loop, a dictionary and a typed parse of host text are judged at the analysis: outside
          // the candidate route, or a value the predicate does not model)
          const slice =
            consumer.slice &&
            ![
              "add",
              "addAll",
              "parameter",
              "default",
              "loop",
              "result",
              "typed",
              "dictValues",
              "writtenDictValues",
              "literalValues",
            ].includes(holderName) &&
            !FIXED_HOLDERS.has(holderName);
          // (the read's global holds the value; the other one, independent of it, a value every holder takes)
          const read = variant === "overwritten" ? "hostOther" : "hostValue";
          const other = read === "hostValue" ? "hostOther" : "hostValue";
          const host =
            holderName === "member" ? hostObject : (value: SerializableRuntimeValue) => value;
          cases.push({
            name: `${holderName}-${depth}-${consumerName}-${variant}`,
            source: `${lines.join("\n")}\n`,
            slice,
            values: (consumerName === "say" ? SAID : VALUES).map((value) => {
              const given = held.gives?.(value) ?? value;
              return {
                globals: { [read]: host(value), [other]: host(3) },
                says:
                  consumer.needs(given) && (!held.integer || whole(given))
                    ? ["BEFORE", ...consumer.says(given), "AFTER"]
                    : null,
              };
            }),
          });
        }
      }
  return cases;
}

/** An order of the analysis: the consumers' and the solver's worklists forward or reversed, the sharing on or off. */
export interface HeldMode {
  readonly name: string;
  readonly run: <T>(make: () => T) => T;
}

export const HELD_MODES: readonly HeldMode[] = [true, false].flatMap((sharing) =>
  [false, true].map((reversed): HeldMode => ({
    name: `${reversed ? "reversed" : "forward"}${sharing ? "" : ", unshared"}`,
    run: <T>(make: () => T): T => inMode({ reversed, unshared: !sharing }, make),
  })),
);

const GLOBALS = ["hostValue", "hostOther"];

/**
 * A mode's settled phases, each with its lowest and highest stopping allowance, found by bisection: below the analysis's
 * total `phaseOf` (an analysis stopped at the allowance: its phase where admission had settled, else `null`) names
 * contiguous ranges, the publication's above the walk's, down to the first stop that is not settled. A phase found twice
 * is not contiguous and throws.
 */
function phaseEnds(
  total: number,
  phaseOf: (allowance: number) => string | null,
): Map<string, readonly [number, number]> {
  const ends = new Map<string, readonly [number, number]>();
  for (let high = total - 1; high > 0;) {
    const phase = phaseOf(high);
    if (phase === null) break;
    if (ends.has(phase)) throw new Error(`${phase} again below ${high + 1}`);
    let low = 1;
    for (let top = high; low < top;) {
      const middle = (low + top) >> 1;
      if (phaseOf(middle) === phase) top = middle;
      else low = middle + 1;
    }
    ends.set(phase, [low, high]);
    high = low - 1;
  }
  return ends;
}

/**
 * A case's settled stops in a mode: every `step`th allowance of each settled phase from its lowest, and its highest.
 *
 * @public (the families runner reads it from a built tree, not by an import)
 */
export function heldStops(
  c: HeldCase,
  mode: HeldMode,
  step = 1,
  demand?: number,
): { allowance: number; phase: string }[] {
  const request = coreRequest([{ path: "main.tease", source: c.source }], GLOBALS)!;
  const capped = <T>(make: () => T): T =>
    demand === undefined ? make() : withTestDemandAllowance(demand, make);
  const total = mode.run(() => capped(() => analyseCore(request))).budget.total;
  const stops: { allowance: number; phase: string }[] = [];
  for (const [phase, [low, high]] of phaseEnds(total, (allowance) => {
    const { stoppedIn, settled } = mode.run(() =>
      withTestAllowance(allowance, () => capped(() => analyseCore(request))),
    ).budget;
    return settled ? stoppedIn : null;
  }))
    for (let allowance = low; allowance <= high; allowance += 1)
      if ((allowance - low) % step === 0 || allowance === high) stops.push({ allowance, phase });
  return stops;
}
