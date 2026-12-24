import {
  isStatistic,
  LIST_FUNCTION_CONTRACTS,
  listValueKind,
  type StatisticName,
} from "../../list-function-rules.js";
import { LIST_FUNCTIONS, NUMERIC_FUNCTIONS } from "../../language-facts.js";
import {
  isWidestFunction,
  NUMERIC_CONTRACTS,
  type WidestFunctionName,
} from "../../numeric-functions.js";
import { ordersWith, VALUE_KIND_NAMES, type ValueKind } from "../../values/value-kinds.js";
import type { SourceSite } from "../graph.js";
import {
  fanIdentity,
  firstContext,
  firstWriter,
  makeItem,
  computedMarks,
  mergeItems,
  ownContext,
  REASON,
  type ContextWord,
  type Item,
  type ItemScope,
  type ItemTag,
  type Writer,
} from "./items.js";

/*
 * The runtime's operator table (F16, C4): for each operator, the operand kinds the runtime accepts and the kind of the
 * result. The runtime is the authority.
 */

export type Operator = "+" | "-" | "*" | "/" | "%" | "neg" | "pos" | "<" | "<=" | ">" | ">=";

export interface OperatorRow {
  readonly operator: Operator;
  /** The operand kinds: left and right, or the one operand of `neg` or `pos`. */
  readonly operands: readonly ValueKind[];
  readonly result: ValueKind;
  /**
   * Whether the runtime takes these kinds only for some values: a calendar duration scaled or divided to whole parts, a
   * date moved by a calendar duration without an exact offset, two calendar durations of one family divided or ordered.
   * The result is then a possibility with an `operand` check, which the runtime owns (F16).
   */
  readonly byValue: boolean;
}

const CALCULATIONS = ["+", "-", "*", "/", "%", "neg", "pos"] as const;

/** The comparisons: each gives true or false, whatever it compares. */
export const COMPARISONS = ["<", "<=", ">", ">="] as const;

/** The operators whose second operand divides: a zero there gives no result (TSR036). */
export const DIVISIONS = ["/", "%"] as const;

const DURATIONS = [
  "duration duration duration",
  "duration calendarDuration calendarDuration",
  "calendarDuration duration calendarDuration",
  "calendarDuration calendarDuration calendarDuration",
  "angle angle angle",
].join("|");

/**
 * Arithmetic and negation as the runtime has them (`src/runtime/values/operator-rules.ts`). One row per `|`: the operand
 * kinds, then the result. `N` stands for `integer` and for `number`; as a result it is `integer` when every operand is
 * an integer and `number` otherwise (V30 §4). A `?` after the result marks a row the runtime takes by value.
 */
const ARITHMETIC: Readonly<Record<(typeof CALCULATIONS)[number], string>> = {
  "+": `N N N|string string string|list list list|${DURATIONS}|date calendarDuration date?|datetime calendarDuration datetime?|absoluteDateTime duration absoluteDateTime`,
  "-": `N N N|${DURATIONS}|date calendarDuration date?|date date calendarDuration|datetime calendarDuration datetime?|absoluteDateTime duration absoluteDateTime|absoluteDateTime absoluteDateTime duration`,
  "*": "N N N|N duration duration|N calendarDuration calendarDuration?|N angle angle|duration N duration|calendarDuration N calendarDuration?|angle N angle",
  "/": "N N number|duration N duration|duration duration number|calendarDuration N calendarDuration?|calendarDuration calendarDuration number?|angle N angle|angle angle number",
  "%": "N N N",
  neg: "N N|duration duration|calendarDuration calendarDuration|angle angle",
  // (V30 §3: a unary `+` gives its operand unchanged, of the kinds unary `-` takes)
  pos: "N N|duration duration|calendarDuration calendarDuration|angle angle",
};

const NUMBERS: readonly ValueKind[] = ["integer", "number"];

function valueKind(name: string): ValueKind {
  const kind = VALUE_KIND_NAMES.find((candidate) => candidate === name);
  if (kind === undefined) throw new Error(`The operator table names no value kind '${name}'.`);
  return kind;
}

function transcribed(operator: Operator, rows: string): OperatorRow[] {
  return rows.split("|").flatMap((row) => {
    const names = row.split(" ");
    const written = names.pop()!;
    const byValue = written.endsWith("?");
    const result = byValue ? written.slice(0, -1) : written;
    let combinations: ValueKind[][] = [[]];
    for (const name of names)
      combinations = combinations.flatMap((done) =>
        (name === "N" ? NUMBERS : [valueKind(name)]).map((kind) => [...done, kind]),
      );
    return combinations.map((operands) => ({
      operator,
      operands,
      result:
        result === "N"
          ? operands.every((kind) => kind === "integer")
            ? "integer"
            : "number"
          : valueKind(result),
      byValue,
    }));
  });
}

/**
 * `<`, `<=`, `>` and `>=` order two values of one family that has an order, as `ordersWith` tells the runtime (V30 §5,
 * §35); two calendar durations only when their nonzero parts are of one family, which the runtime checks by value.
 */
function compared(operator: Operator): OperatorRow[] {
  return VALUE_KIND_NAMES.flatMap((left) =>
    VALUE_KIND_NAMES.filter((right) => ordersWith(left, right)).map((right) => ({
      operator,
      operands: [left, right],
      result: "boolean" as const,
      byValue: left === "calendarDuration",
    })),
  );
}

/** Every row, by operator. */
const ROWS: ReadonlyMap<Operator, readonly OperatorRow[]> = new Map<Operator, OperatorRow[]>([
  ...CALCULATIONS.map((operator): [Operator, OperatorRow[]] => [
    operator,
    transcribed(operator, ARITHMETIC[operator]),
  ]),
  ...COMPARISONS.map((operator): [Operator, OperatorRow[]] => [operator, compared(operator)]),
]);

export const OPERATOR_ROWS: readonly OperatorRow[] = Object.freeze([...ROWS.values()].flat());

const rowKey = (operator: Operator, operands: readonly ItemTag[]): string =>
  `${operator} ${operands.join(" ")}`;

const BY_OPERANDS: ReadonlyMap<string, OperatorRow> = new Map(
  OPERATOR_ROWS.map((row) => [rowKey(row.operator, row.operands), row]),
);

/** The row of `operator` for these operand kinds, or `undefined` when the runtime rejects them. */
export function operatorRow(
  operator: Operator,
  operands: readonly ItemTag[],
): OperatorRow | undefined {
  return BY_OPERANDS.get(rowKey(operator, operands));
}

/** For each operator, per operand position, the kinds some row of it takes there, a `byValue` row's too. */
const SIDES: ReadonlyMap<Operator, readonly ReadonlySet<ItemTag>[]> = new Map(
  [...ROWS].map(([operator, rows]): [Operator, ReadonlySet<ItemTag>[]] => [
    operator,
    rows[0]!.operands.map((_, index) => new Set(rows.map((row) => row.operands[index]!))),
  ]),
);

/**
 * Whether some row of `operator` takes `kind` as its operand `index`, whatever the other operands are; `null` for an
 * operator or a position no row has. A kind no row takes on its side fails whatever the other side holds (#4455).
 */
export function takesOnSide(operator: Operator, index: number, kind: ItemTag): boolean | null {
  const side = SIDES.get(operator)?.[index];
  return side === undefined ? null : side.has(kind);
}

/** The items of an operator's result from its operands' items, by its rows (`rowItems`, F16). */
export function operationItems(
  operator: Operator,
  operands: readonly (readonly Item[])[],
  scope: ItemScope,
  operation: SourceSite,
): Item[] {
  const numberDivided =
    operator === "/" &&
    operands[0]!.length > 0 &&
    operands[0]!.every(
      (item) => (item.tag === "integer" || item.tag === "number") && item.cert === "def",
    );
  return rowItems(ROWS.get(operator) ?? [], operands, scope, operation, numberDivided);
}

/** A row without its operator: an operator's, or a kinded call's (`callItems`). */
type Row = Pick<OperatorRow, "operands" | "result" | "byValue">;

/**
 * long-comment -- the rules by which operand items become result items, one a bullet, which the loop below spreads over its branches
 * The items of an operation's result, from the items of its operands, one combination of operand items at a time (F16):
 * - a combination `rows` has no row for fails at runtime and gives nothing (C4 reports an operator's);
 * - an `unknown` operand gives, as possibilities, the results of every row the other operands' kinds allow (`x / 4`
 *   with `x` unknown: number, duration, calendar duration, angle), and these items stand for that one operand
 *   (`fan`), explained by its writer and reason; a combination of unknowns only stays unknown, unless `callRows`, and
 *   an unknown operand with the reason `deferred` (a parameter with several call sites) gives an unknown too, beside
 *   the rows where it has another reason as well, so the result only grows as the operand's reasons do;
 * - a result kind is definite when no operand is unknown, every operand item is definite, and every combination that
 *   succeeds gives that kind by a row that needs no check by value; with `numberDivided` (a `/` whose left operand's
 *   every item is a definite `integer` or `number`) each `number` is definite and without `extOnly` whatever its right
 *   operand (ADR 0021 rule 1.7, #3477).
 * The reasons and the first context word of a combination's items go to its result, an unknown bringing its reason's
 * word (`ownContext`), an unknown result its reasons' word through the merge (`mergeItems`); a guarded operand marks it
 * (`computedMarks`).
 * `operation` is the operation's site, the identity of an unknown operand without a writer.
 */
function rowItems(
  rows: readonly Row[],
  operands: readonly (readonly Item[])[],
  scope: ItemScope,
  operation: SourceSite,
  numberDivided: boolean,
  callRows = false,
): Item[] {
  const results: Item[] = [];
  // per result kind, the combinations that give it by a row needing no check by value
  const definite = new Map<ItemTag, number>();
  let succeeded = 0;
  let unsure = false;
  let combinations: (readonly Item[])[] = [[]];
  for (const items of operands)
    combinations = combinations.flatMap((done) =>
      items.filter((item) => item.tag !== "empty").map((item) => [...done, item]),
    );
  for (const combination of combinations) {
    scope.work.charge("operatorSteps", rows.length + 1);
    const reasons = combination.reduce((all, item) => all | item.reasons, 0);
    // an unknown operand brings its reasons' word (`ownContext`): `hostValue / divisor()` says `unknown`, not `call`
    const context = combination.reduce<ContextWord | null>(
      (first, item) => firstContext(first, ownContext(item)),
      null,
    );
    // (a computed row: never external data a test refined, `computedMarks`)
    const shared = { reasons, context, cert: "pos" as const, ...computedMarks(combination) };
    const external = combination.some(
      (item) =>
        item.extOnly === true || (item.tag === "unknown" && (item.reasons & REASON.external) !== 0),
    );
    const known = external && !numberDivided ? { ...shared, extOnly: true as const } : shared;
    const explained = combination.reduce<Writer | null>(
      (first, item) => firstWriter(first, item.writer),
      null,
    );
    const unknowns = combination.filter((item) => item.tag === "unknown");
    // (a kinded call's rows give each result to unknowns alone too: a call that succeeds gives one of them, as it
    // checks its arguments when it runs, #3264; an operator's unknowns alone stay unknown)
    if (unknowns.length === combination.length && !callRows) {
      results.push(makeItem("unknown", explained, shared));
      unsure = true;
      continue;
    }
    // (#2486: a deferred parameter's part stays unknown and any other reason merged with it fans, each reason giving what
    // it gives, so the result only grows as the operand's reasons do and a solver component settles)
    if (unknowns.some((item) => (item.reasons & REASON.deferred) !== 0)) {
      results.push(makeItem("unknown", explained, shared));
      unsure = true;
      if (unknowns.every((item) => (item.reasons & ~REASON.deferred) === 0)) continue;
    }
    // the unknown operand these results stand for, when the combination holds exactly one, and the earliest writer of
    // the items that carry it, so that `+` and `*` explain alike in either order
    const carriers = combination.filter((item) => item.tag === "unknown" || item.fan !== undefined);
    const fans = new Set(
      carriers.map((item) =>
        item.tag === "unknown" || item.fan === undefined
          ? fanIdentity(item.writer, operation)
          : item.fan,
      ),
    );
    const fan = fans.size === 1 ? [...fans][0] : undefined;
    const fanWriter = carriers.reduce<Writer | null>(
      (first, item) => firstWriter(first, item.writer),
      null,
    );
    for (const row of rows) {
      if (
        row.operands.length !== combination.length ||
        !row.operands.every(
          (kind, index) =>
            combination[index]!.tag === "unknown" || combination[index]!.tag === kind,
        )
      )
        continue;
      results.push(
        fan === undefined
          ? makeItem(row.result, explained, known)
          : makeItem(row.result, fanWriter, { ...known, fan }),
      );
      if (unknowns.length > 0) {
        unsure = true;
        continue;
      }
      succeeded += 1;
      if (!row.byValue) definite.set(row.result, (definite.get(row.result) ?? 0) + 1);
      // a combination of known kinds has one row
      break;
    }
  }
  const sure =
    !unsure &&
    succeeded > 0 &&
    operands.every((items) => items.every((item) => item.cert === "def"));
  return mergeItems(results, scope).map((item) =>
    (sure && definite.get(item.tag) === succeeded) || (numberDivided && item.tag === "number")
      ? { ...item, cert: "def" }
      : item,
  );
}

/** The built-ins whose result's kind their arguments' kinds decide (V30 §13, §16; #3264, #5779). */
export type KindedCall = WidestFunctionName | "min" | "max" | StatisticName;

/**
 * A function whose result is as wide as its numbers (`abs`, `mod`, `clamp`) as rows: each combination of whole and other
 * numbers, whole where all are.
 */
function widestRows(name: WidestFunctionName): Row[] {
  let combinations: ValueKind[][] = [[]];
  for (let index = 0; index < NUMERIC_CONTRACTS[name].parameters.length; index += 1)
    combinations = combinations.flatMap((done) => NUMBERS.map((kind) => [...done, kind]));
  return combinations.map((operands) => ({
    operands,
    result: operands.every((kind) => kind === "integer") ? "integer" : "number",
    byValue: false,
  }));
}

/** The kinds `min` and `max` compare (`LIST_FUNCTION_CONTRACTS`), each with the others of its family. */
const COMPARED: readonly (readonly ValueKind[])[] = LIST_FUNCTION_CONTRACTS.min.values.map(
  (family) => VALUE_KIND_NAMES.filter((kind) => listValueKind(kind) === family),
);

/**
 * `min` and `max` as rows of `arity` operands (V30 §13, §16): values of one family each, integers giving an integer and
 * numbers a number, any other family its own kind; calendar durations only of one family of parts, which the runtime
 * checks by value.
 */
function minMaxRows(arity: 1 | 2): Row[] {
  return COMPARED.flatMap((family) => {
    let combinations: ValueKind[][] = [[]];
    for (let index = 0; index < arity; index += 1)
      combinations = combinations.flatMap((done) => family.map((kind) => [...done, kind]));
    return combinations.map((operands) => ({
      operands,
      result:
        family.length > 1
          ? operands.every((kind) => kind === "integer")
            ? LIST_FUNCTION_CONTRACTS.min.integers
            : "number"
          : family[0]!,
      byValue: family[0] === "calendarDuration",
    }));
  });
}

/**
 * Rows of one operand, a value of one of `values`' kinds (V30 §16): integers give `integers`, any other kind a value of
 * that kind.
 */
function valueRows(values: readonly string[], integers: ValueKind): Row[] {
  return VALUE_KIND_NAMES.flatMap((kind) => {
    const family = listValueKind(kind);
    return family === undefined || !values.includes(family)
      ? []
      : [{ operands: [kind], result: kind === "integer" ? integers : kind, byValue: false }];
  });
}

/** A statistic as rows of one operand, a value of its list, by its contract. */
function statisticRows(name: StatisticName): Row[] {
  return valueRows(LIST_FUNCTION_CONTRACTS[name].values, LIST_FUNCTION_CONTRACTS[name].integers);
}

/**
 * A line's parts (V30 §16 "Trends"): its `amount` (slope, intercept, `predict`'s value) of y's kind, numbers giving a
 * number; its `position` (start) of x's kind.
 */
const LINE_ROWS: ReadonlyMap<"amount" | "position", readonly Row[]> = new Map([
  ["amount", valueRows(LIST_FUNCTION_CONTRACTS.linearRegression.values, "number")],
  ["position", valueRows(LIST_FUNCTION_CONTRACTS.linearRegression.positions, "integer")],
]);

/** The items of a line's part from the items it is computed from, as a kinded call's (`callItems`). */
export function lineItems(
  part: "amount" | "position",
  operand: readonly Item[],
  scope: ItemScope,
  call: SourceSite,
): Item[] {
  return rowItems(LINE_ROWS.get(part)!, [operand], scope, call, false, true);
}

const CALL_ROWS: ReadonlyMap<Exclude<KindedCall, "min" | "max"> | "pair" | "list", readonly Row[]> =
  new Map<Exclude<KindedCall, "min" | "max"> | "pair" | "list", readonly Row[]>([
    ...NUMERIC_FUNCTIONS.filter(isWidestFunction).map((name) => [name, widestRows(name)] as const),
    ["pair", minMaxRows(2)],
    ["list", minMaxRows(1)],
    ...LIST_FUNCTIONS.filter(isStatistic).map((name) => [name, statisticRows(name)] as const),
  ]);

/** The kinds a kinded call may give, by its rows over what each argument may be; `null` for any kind. */
export function callResults(
  name: KindedCall,
  sides: readonly (readonly ValueKind[] | null)[],
  charge: () => void,
): readonly ItemTag[] {
  const over = (rows: readonly Row[], operands: readonly (readonly ItemTag[] | null)[]): ItemTag[] => [
    ...new Set(
      rows
        .filter((row) => {
          charge();
          return (
            row.operands.length === operands.length &&
            row.operands.every((kind, at) => operands[at]?.includes(kind) !== false)
          );
        })
        .map((row) => row.result),
    ),
  ];
  if (name !== "min" && name !== "max") return over(CALL_ROWS.get(name)!, sides);
  if (sides.length === 1) return over(CALL_ROWS.get("list")!, sides);
  return sides
    .slice(1)
    .reduce<readonly ItemTag[] | null>((done, side) => over(CALL_ROWS.get("pair")!, [done, side]), sides[0]!) ?? [];
}

/**
 * The items of a kinded call's result from its arguments' items, as an operator's (`operationItems`): `min` and `max` of
 * values two at a time, as each pair's result is compared with the next value, or of one list's elements; a statistic of
 * one list's elements.
 */
export function callItems(
  name: KindedCall,
  operands: readonly (readonly Item[])[],
  scope: ItemScope,
  call: SourceSite,
): Item[] {
  if (name !== "min" && name !== "max")
    return rowItems(CALL_ROWS.get(name)!, operands, scope, call, false, true);
  if (operands.length === 1)
    return rowItems(CALL_ROWS.get("list")!, operands, scope, call, false, true);
  let items: readonly Item[] = operands[0]!;
  for (const next of operands.slice(1))
    items = rowItems(CALL_ROWS.get("pair")!, [items, next], scope, call, false, true);
  return [...items];
}
