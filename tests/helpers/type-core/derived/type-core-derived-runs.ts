// A run of a source by the rules (`evaluate`): how it ends, the checks it evaluates, and the transfer that ends a file.

import type { Expression, GlobalStatement, Statement } from "../../../../src/ast.js";
import {
  booleanFromText,
  CONVERSIONS,
  isConversion,
  numberFromText,
} from "../../../../src/conversions.js";
import { dictMethod } from "../../../../src/dict-operations.js";
import { expressionChildren } from "../../../../src/expression-children.js";
import { hasListMethod, listMethod, listProperty } from "../../../../src/list-methods.js";
import {
  hasTemporalField,
  hasTemporalMethod,
  isCalendarDurationPart,
  isClockFunction,
} from "../../../../src/temporal-builtins.js";
import { isDictKey } from "../../../../src/values/value-kinds.js";
import {
  DEFAULT_TEMPORAL_CONTEXT,
  isoWeek,
  isoWeekdayNumber,
  parseIsoDate,
  parseIsoDateTime,
  parseIsoTime,
  parseIsoTimestamp,
  weekdayName,
} from "../../../../src/temporal.js";
import { binaryFromBase64 } from "../../../../src/runtime/values/base64.js";
import { binaryFromDataUrl } from "../../../../src/runtime/host-data/stored-files.js";
import { RuntimeFault } from "../../../../src/runtime/errors.js";
import type { RuntimeErrorCode } from "../../../../src/diagnostic-codes.js";
import { jsonText } from "../../../../src/runtime/values/json-base64.js";
import {
  readCollection,
  readDict,
  sortOrder,
} from "../../../../src/runtime/values/collection-operations.js";
import {
  callStringMethod,
  regexFromText,
} from "../../../../src/runtime/values/string-operations.js";
import {
  isDict,
  isList as isRuntimeList,
  isRange,
  isSet,
  isTemporal,
  isAnyDuration,
} from "../../../../src/values/value-predicates.js";
import { durationLiteralValue, isCalendar, wholeDuration } from "../../../../src/duration.js";
import { isDelayLength } from "../../../../src/delay-rules.js";
import { validSessionTime } from "../../../../src/runtime/snapshot/state.js";
import { isVisibleScalar, joinedText } from "../../../../src/runtime/values/value-text.js";
import { serializableEquals } from "../../../../src/runtime/values/serializable-values.js";
import type {
  SerializableRuntimeDictEntry,
  SerializableRuntimeValue,
} from "../../../../src/values/value-shapes.js";
import {
  allStatements,
  Underivable,
  type DerivedStore,
  type DerivedContent,
  site,
  type Syntax,
  derivedElementStore,
  storeOf,
  unwrap,
  writtenType,
  fallbackOf,
} from "./type-core-derived.js";
import { copied, fitsType, jsonValue, readJson, shown } from "./type-core-derived-values.js";
import { askEnd } from "./derived-asks.js";
import { Break, Continue, round, runSwitch, runWhile } from "./derived-loops.js";
import { functionCalls, type ProjectFile } from "./derived-functions.js";
import { angleOf, binaryValue, unaryValue } from "./derived-operators.js";

// ------------------------------------------------------------------------------------------------- the evaluator

/** A run's end as the engine reports it: its status, its failure `CODE@start:end`, and what it said, with offsets. */
export interface PredictedRun {
  readonly status: "halted" | "failed";
  readonly failure: string | null;
  readonly said: readonly { readonly text: string; readonly at: number }[];
}

/** One check a run evaluates: its discharge's site, whether the value fits, and the host globals the value came from. */
export interface CheckEvent {
  readonly site: string;
  /** The code the check fails with, or `null` for a typed parse's or load's reading, which gives its default. */
  readonly code: string | null;
  readonly fits: boolean;
  readonly from: ReadonlySet<string>;
  /** Where two checks at one site fail with one code (`${…}` of a list: `empty`, then `shown`), which this one is. */
  readonly check?: "empty" | "shown";
}

interface Value {
  readonly v: SerializableRuntimeValue;
  readonly from: ReadonlySet<string>;
}

/**
 * A file's variables beside the project's globals: a global's name reads and stores the project's one binding, which
 * every file shares and none redeclares (V30 §12 "Global variables", V30 §14); any other name is the file's own.
 */
class FileVariables extends Map<string, Value> {
  public constructor(private readonly globals: Map<string, Value>) {
    super();
  }
  public override get(name: string): Value | undefined {
    return this.globals.has(name) ? this.globals.get(name) : super.get(name);
  }
  public override set(name: string, value: Value): this {
    if (this.globals.has(name)) this.globals.set(name, value);
    else super.set(name, value);
    return this;
  }
  public override has(name: string): boolean {
    return this.globals.has(name) || super.has(name);
  }
  public override delete(name: string): boolean {
    return !this.globals.has(name) && super.delete(name);
  }
}

/** The project's globals: their values, and the declarations whose start values an evaluation sets first. */
export interface Globals {
  readonly values: Map<string, Value>;
  readonly start: readonly GlobalStatement[];
}

/** A date or time value's field or a calendar duration's part (V30 §35), as the runtime reads it; none of another kind. */
function temporalMember(
  value: Exclude<SerializableRuntimeValue, null | string | number | boolean>,
  name: string,
): SerializableRuntimeValue | undefined {
  if (value.kind === "calendarDuration") {
    if (!isCalendarDurationPart(name)) return undefined;
    return name === "exactOffset" ? wholeDuration(value.milliseconds) : value[name];
  }
  if (value.kind !== "date" && value.kind !== "time" && value.kind !== "datetime") return undefined;
  if (!hasTemporalField(value.kind, name)) return undefined;
  // (a field the value holds as it is, by its name)
  const held = Object.entries(value).find(([key]) => key === name)?.[1];
  if (value.kind === "time") return held;
  switch (name) {
    case "weekday":
      return weekdayName(value);
    case "weekdayNumber":
      return isoWeekdayNumber(value);
    case "weekNumber":
      return isoWeek(value).weekNumber;
    case "weekYear":
      return isoWeek(value).weekYear;
    default:
      return held;
  }
}

/**
 * The `global` statements of the files in project order, each file's in source order at any depth the derived evaluator
 * handles: the order a session sets their start values in (ADR 0022 §6.3).
 */
export function globalDeclarations(files: readonly Syntax[]): GlobalStatement[] {
  return files.flatMap((file) =>
    allStatements(file.statements).filter(
      (statement): statement is GlobalStatement => statement.kind === "globalStatement",
    ),
  );
}

class Stop {
  public constructor(readonly failure: string | null) {}
}

/** A run that waits for an ask's answer (`derived-asks.ts`) or a wait's time, which the oracle does not give. */
class Waiting {}

/** Where a file's evaluation ends by a `goto`: the statement, and the value of its `script(…)` path or its quoted path. */
export interface TransferEnd {
  readonly statement: Extract<Statement, { kind: "gotoStatement" }>;
  readonly path: SerializableRuntimeValue;
}

class Transfer {
  public constructor(readonly end: TransferEnd) {}
}

/** The name a compound element store's current element is read by, which no source can write. */
const ELEMENT = " element";

/** Whether `expression` is a name or a chain of properties of one, grouped or not, with no subscript to keep. */
function namesOnly(expression: Expression): boolean {
  return (
    expression.kind === "identifier" ||
    (expression.kind === "parenthesizedExpression" && namesOnly(expression.expression)) ||
    (expression.kind === "propertyAccessExpression" && namesOnly(expression.object))
  );
}

/** Whether `expression` holds a call, run or not, which may change what a path before it names. */
function calls(expression: Expression): boolean {
  const pending = [expression];
  for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
    if (at.kind === "callExpression") return true;
    pending.push(...expressionChildren(at));
  }
  return false;
}

/** Whether `expression` is a path from a name: a receiver that a call or a literal gives is a value, read at once. */
function startsAtName(expression: Expression): boolean {
  let at = unwrap(expression);
  while (at.kind === "propertyAccessExpression" || at.kind === "indexExpression")
    at = unwrap(at.object);
  return at.kind === "identifier";
}

/** Whether a property of `expression`'s path could be a list's `first`, `last` or `random()`, which reads a position. */
function selects(expression: Expression): boolean {
  return (
    (expression.kind === "parenthesizedExpression" && selects(expression.expression)) ||
    (expression.kind === "propertyAccessExpression" &&
      (listProperty(expression.property.name)?.gives === "element" || selects(expression.object)))
  );
}

/**
 * A run of the source by the rules, with `inputs` the host globals' values: a checked store (`stores`) fails with TSR058
 * at its value when it does not fit its type, a `repeat` count that is no whole number of at least 0 with TSR043, a list
 * index with TSR024 or TSR025 at the index. With `through`, a failing check is recorded and the run goes on, so a later
 * check's value is still seen (a preempted discharge).
 */
export function evaluate(
  { statements }: Syntax,
  stores: readonly DerivedStore[],
  inputs: Readonly<Record<string, SerializableRuntimeValue>>,
  through = false,
  content: DerivedContent = {
    requireExisting: [],
    indexes: [],
    fallbacks: [],
    expected: [],
    loads: [],
  },
  /** The project's files, whose `global function`s the file's calls may name (`derived-functions.ts`). */
  project: readonly ProjectFile[] = [],
  /** The project's globals (`derived-transfers.ts`); alone, the file's own, whose start values it sets first. */
  globals: Globals = { values: new Map(), start: globalDeclarations([{ source: "", statements }]) },
): {
  readonly run: PredictedRun;
  readonly events: readonly CheckEvent[];
  /** Where the file ends by a transfer (`derived-transfers.ts` runs the next file). */
  readonly transfer: TransferEnd | null;
} {
  // (a host global is one binding of the session, which a store may change: its input's copy, set once per run)
  for (const [name, input] of Object.entries(inputs))
    if (!globals.values.has(name))
      globals.values.set(name, { v: copied(input), from: new Set([name]) });
  for (const declaration of globals.start)
    globals.values.set(declaration.name.name, { v: null, from: new Set() });
  const env = new FileVariables(globals.values);
  const said: { text: string; at: number }[] = [];
  /** Each say value's message text, by its handle's ID less one. */
  const messages: string[] = [];
  const events: CheckEvent[] = [];
  let first: string | null = null;
  const fail = (
    code: string,
    start: number,
    end: number,
    from: ReadonlySet<string>,
    fits: boolean,
    check?: CheckEvent["check"],
  ): void => {
    events.push({
      site: `${start}:${end}`,
      code,
      fits,
      from,
      ...(check === undefined ? {} : { check }),
    });
    if (fits) return;
    const failure = `${code}@${start}:${end}`;
    first ??= failure;
    if (!through) throw new Stop(failure);
  };
  const functions = functionCalls({
    own: statements,
    stores,
    content,
    project,
    env,
    value: (e) => value(e),
    run: (b) => run(b),
    fail,
  });
  const checkedFallback = (owner: Expression, fallback: Expression): Value => {
    const selected = value(fallback);
    const check = content.fallbacks.find((entry) => entry.owner === site(unwrap(owner)));
    if (check !== undefined)
      fail(
        "TSR058",
        unwrap(fallback).span.start.offset,
        unwrap(fallback).span.end.offset,
        selected.from,
        selected.v === null || fitsType(selected.v, check.type),
      );
    return selected;
  };
  // (a literal's part, copied at the step that evaluates it, so a later store changes neither it nor its source: ADR 0014)
  const captured = (expression: Expression): Value => {
    const read = value(expression);
    return { v: copied(read.v), from: read.from };
  };
  const value = (expression: Expression): Value => {
    const result = readValue(expression);
    const type =
      expression.kind === "loadExpression"
        ? content.loads.find((entry) => entry.owner === site(expression))?.type
        : content.expected.find((entry) => entry.owner === site(expression))?.type;
    // Expected reading filters/repairs at the ingress; its selected default has its own failure site.
    if (type !== null && type !== undefined)
      events.push({
        site: site(expression),
        code: null,
        fits: result.v === null || fitsType(result.v, type),
        from: result.from,
      });
    return result;
  };
  const readValue = (expression: Expression): Value => {
    switch (expression.kind) {
      case "numberLiteral":
      case "booleanLiteral":
      case "nullLiteral":
        return { v: expression.value, from: new Set() };
      case "stringLiteral": {
        // (each `${…}` value as `interpolationTextOf` shows it, at the operand its parentheses unwrapped, where the
        // runtime fails: a value shown, or a list not empty, its elements each shown, one drawn, derived where it has one)
        const from = new Set<string>();
        let text = "";
        for (const part of expression.parts) {
          if (part.kind === "stringText") {
            text += part.value;
            continue;
          }
          const held = value(part.expression);
          for (const origin of held.from) from.add(origin);
          const list = held.v;
          const { start, end } = unwrap(part.expression).span;
          if (typeof list === "object" && list !== null && list.kind === "list") {
            fail("TSV042", start.offset, end.offset, held.from, list.items.length > 0, "empty");
            const each = list.items.every(isVisibleScalar);
            fail("TSV042", start.offset, end.offset, held.from, each, "shown");
            // (a draw only where both checks fit; past a failed one, as `through` reads on, the text of no element)
            if (each && list.items.length > 1)
              throw new Underivable("a random selection from several elements");
            const one = each ? (list.items[0] ?? null) : null;
            text += joinedText(one, part.span, DEFAULT_TEMPORAL_CONTEXT);
          } else {
            const shown = isVisibleScalar(list);
            fail("TSV042", start.offset, end.offset, held.from, shown, "shown");
            text += joinedText(shown ? list : null, part.span, DEFAULT_TEMPORAL_CONTEXT);
          }
        }
        return { v: text, from };
      }
      case "parenthesizedExpression":
        return value(expression.expression);
      case "identifier": {
        const bound = env.get(expression.name);
        if (bound === undefined)
          throw new Underivable(`a read of ${expression.name} before its store`);
        return bound;
      }
      case "listLiteral": {
        const items = expression.elements.map(captured);
        return {
          v: { kind: "list", items: items.map((item) => item.v) },
          from: new Set(items.flatMap((item) => [...item.from])),
        };
      }
      case "setLiteral": {
        // (V30 §16: the first of members that are equal, in insertion order)
        const items = expression.elements.map(captured);
        const members: SerializableRuntimeValue[] = [];
        for (const item of items)
          if (!members.some((member) => serializableEquals(member, item.v))) members.push(item.v);
        return {
          v: { kind: "set", items: members },
          from: new Set(items.flatMap((item) => [...item.from])),
        };
      }
      case "regexLiteral":
        return {
          v: { kind: "regex", source: expression.source, flags: expression.flags },
          from: new Set(),
        };
      case "rangeExpression": {
        // (a range of whole-number bounds; any other is the runtime's to reject)
        const [start, end] = [value(expression.start), value(expression.end)];
        if (!Number.isInteger(start.v) || !Number.isInteger(end.v))
          throw new Underivable("a range of other bounds");
        return {
          v: {
            kind: "range",
            start: Number(start.v),
            end: Number(end.v),
            inclusive: expression.inclusive,
          },
          from: new Set([...start.from, ...end.from]),
        };
      }
      case "objectLiteral": {
        const properties = expression.properties.map((property) => ({
          name: property.name.name,
          value: captured(property.value),
        }));
        return {
          v: {
            kind: "object",
            properties: properties.map((property) => ({
              name: property.name,
              value: property.value.v,
            })),
          },
          from: new Set(properties.flatMap((property) => [...property.value.from])),
        };
      }
      case "dictLiteral": {
        // (V30 §40: each key, then its value, in source order; a key that is not text fails, TSR062; a key shown again
        // replaces the value in its first entry's place)
        const entries: SerializableRuntimeDictEntry[] = [];
        const from = new Set<string>();
        for (const entry of expression.entries) {
          const key = value(entry.key);
          const { start, end } = unwrap(entry.key).span;
          fail("TSR062", start.offset, end.offset, key.from, isDictKey(key.v));
          const held = captured(entry.value);
          for (const name of [...key.from, ...held.from]) from.add(name);
          // (evaluated through its checks, a run goes on without the entry of a key that is not text)
          if (!isDictKey(key.v)) continue;
          const text = key.v;
          const earlier = entries.find((each) => each.key === text);
          if (earlier !== undefined) earlier.value = held.v;
          else entries.push({ key: text, value: held.v });
        }
        return { v: { kind: "dict", entries }, from };
      }
      case "propertyAccessExpression": {
        const object = value(expression.object);
        const name = expression.property.name;
        if (
          object.v !== null &&
          typeof object.v === "object" &&
          (object.v.kind === "list" || object.v.kind === "set")
        ) {
          const property = listProperty(name);
          if (property?.gives === "length") return { v: object.v.items.length, from: object.from };
          if (property?.gives === "element") {
            fail(
              property.empty,
              expression.span.start.offset,
              expression.span.end.offset,
              object.from,
              object.v.items.length > 0,
            );
            if (property.draws !== undefined && object.v.items.length > 1)
              throw new Underivable("a random selection from several elements");
            return {
              v: object.v.items[property.name === "last" ? object.v.items.length - 1 : 0] ?? null,
              from: object.from,
            };
          }
        }
        let held: SerializableRuntimeValue | undefined;
        // (a message's `text`, as its say wrote it, V30 §37)
        if (
          object.v !== null &&
          typeof object.v === "object" &&
          object.v.kind === "messageHandle"
        ) {
          if (name !== "text") throw new Underivable(`a message's ${name}`);
          return { v: messages[object.v.messageId - 1]!, from: object.from };
        }
        if (object.v !== null && typeof object.v === "object" && object.v.kind === "object")
          held = object.v.properties.find((property) => property.name === name)?.value;
        else if (typeof object.v === "string" && name === "length") held = [...object.v].length;
        else if (object.v !== null && typeof object.v === "object" && object.v.kind === "dict") {
          // (a dict's `length`, and its `keys` and `values` as new lists, V30 §40)
          if (name === "length") held = object.v.entries.length;
          else if (name === "keys" || name === "values")
            held = {
              kind: "list",
              items: object.v.entries.map((entry) =>
                name === "keys" ? entry.key : copied(entry.value),
              ),
            };
        } else if (object.v !== null && typeof object.v === "object")
          held = temporalMember(object.v, name);
        fail(
          "TSR017",
          expression.span.start.offset,
          expression.span.end.offset,
          object.from,
          held !== undefined,
        );
        return { v: held ?? null, from: object.from };
      }
      case "binaryExpression": {
        // (the narrowing's null tests, `x != null` and `x == null`: whether the other side is `null`, #1073 PR 2)
        if (
          (expression.operator === "!=" || expression.operator === "==") &&
          (unwrap(expression.left).kind === "nullLiteral" ||
            unwrap(expression.right).kind === "nullLiteral")
        ) {
          const other = value(
            unwrap(expression.left).kind === "nullLiteral" ? expression.right : expression.left,
          );
          return { v: (other.v === null) === (expression.operator === "=="), from: other.from };
        }
        if (expression.operator !== "otherwise") return binaryValue(expression, value, fail);
        const left = value(expression.left);
        return left.v !== null ? left : checkedFallback(expression, expression.right);
      }
      case "unaryExpression":
        return unaryValue(expression, value, fail);
      case "durationLiteral": {
        const duration = durationLiteralValue(expression);
        if (typeof duration === "string")
          throw new Underivable("a calendar amount that is not whole");
        return { v: duration, from: new Set() };
      }
      case "angleExpression":
        return angleOf(expression, value, fail);
      case "typeTestExpression": {
        // (`x is T`: whether its value fits T, as a store of it would; `is not` the opposite, #1073 PR 2)
        const tested = value(expression.value);
        return {
          v: fitsType(tested.v, writtenType(expression.type)) !== expression.negated,
          from: tested.from,
        };
      }
      case "loadExpression": {
        const key = value(expression.key);
        if (typeof key.v !== "string") throw new Underivable("a load key that is not text");
        if (expression.defaultValue === null) return { v: null, from: new Set() };
        const fallback = value(expression.defaultValue);
        const type = content.loads.find((entry) => entry.owner === site(expression))?.type;
        if (type !== null && type !== undefined)
          fail(
            "TSR058",
            unwrap(expression.defaultValue).span.start.offset,
            unwrap(expression.defaultValue).span.end.offset,
            fallback.from,
            fallback.v === null || fitsType(fallback.v, type),
          );
        return fallback;
      }
      case "callExpression": {
        const authored = functions.call(expression);
        if (authored !== undefined) return authored;
        const callee = unwrap(expression.callee);
        const receiver = callee.kind === "propertyAccessExpression" ? value(callee.object) : null;
        const operands = expression.arguments
          .filter(
            (argument) => argument.kind !== "namedArgument" || argument.name.name !== "default",
          )
          .map((argument) => ({ argument, value: value(argument.value) }));
        const positional = operands
          .filter((operand) => operand.argument.kind === "positionalArgument")
          .map((operand) => operand.value);
        const named = (name: string): Value | undefined =>
          operands.find(
            (operand) =>
              operand.argument.kind === "namedArgument" && operand.argument.name.name === name,
          )?.value;
        const fallback = fallbackOf(expression);
        const useDefault = (): Value => {
          if (fallback === null) throw new Underivable("a call without its default");
          return checkedFallback(expression, fallback);
        };
        if (callee.kind === "propertyAccessExpression") {
          const method = callee.property.name;
          const from = new Set([
            ...receiver!.from,
            ...positional.flatMap((operand) => [...operand.from]),
          ]);
          // (V30 §5: a method is applied where a path of names leads after its arguments ran, one that only reads its
          // receiver too; a selector's resolved position is not kept here, as at a store)
          const moved =
            namesOnly(callee.object) &&
            (listMethod(method)?.changes !== undefined ||
              operands.some(({ argument }) => calls(argument.value)));
          if (moved && selects(callee.object))
            throw new Underivable(
              "a change through a selector, whose position this oracle does not keep",
            );
          const target = moved ? value(callee.object).v : receiver!.v;
          const values = positional.map((operand) => operand.v);
          const { span } = expression;
          // (the runtime's own check of the call fails at its site; one that passes is TSV043's and the member's)
          const called = (make: () => SerializableRuntimeValue | undefined): Value => {
            let made: SerializableRuntimeValue | undefined;
            try {
              made = make();
            } catch (error) {
              if (!(error instanceof RuntimeFault)) throw error;
              fail(error.code, error.span.start.offset, error.span.end.offset, from, false);
              return { v: null, from };
            }
            fail("TSV043", span.start.offset, span.end.offset, from, true);
            fail("TSR016", span.start.offset, span.end.offset, from, true);
            return made === undefined ? useDefault() : { v: made, from };
          };
          const fault = (code: RuntimeErrorCode, at: Expression["span"] = span): never => {
            throw new RuntimeFault(code, "", at);
          };
          // a method of the slice (S9b) by receiver kind, as the runtime: text's; a date or time value's own;
          // a dict's `contains`, `get`, `remove` (TSR062 at the key; TSR061), `clear`; a list's or set's (TSR028):
          // a read, or `sort`, `reverse`, `clear`, a removal in place, `shuffle` of under two (more: the
          // session's draws, not derived); else the member check (TSR016)
          if (typeof target === "string" && method !== "get")
            return called(() => callStringMethod(target, method, values, span));
          if (target !== null && isTemporal(target)) {
            // (a temporal value's own methods are outside the slice's evaluation; one it lacks fails the member check)
            if (hasTemporalMethod(target.kind, method))
              throw new Underivable(`the method ${method} of a ${target.kind}`);
            return called(() => fault("TSR016"));
          }
          if (target !== null && isDict(target)) {
            const contract = dictMethod(method);
            if (contract?.changes !== undefined && method !== "clear" && method !== "remove")
              throw new Underivable(`the method ${method}, which changes its receiver`);
            return called(() => {
              if (contract === undefined) return fault("TSR016");
              if (values.length !== contract.parameters.length) return fault("TSR028");
              if (method === "clear") {
                target.entries.splice(0);
                return null;
              }
              const key = values[0]!;
              if (!isDictKey(key)) return fault("TSR062", expression.arguments[0]!.value.span);
              if (method === "remove") {
                const at = target.entries.findIndex((entry) => entry.key === key);
                if (at < 0) return fault("TSR061");
                return target.entries.splice(at, 1)[0]!.value;
              }
              return readDict(target, method === "get" ? "get" : "contains", key);
            });
          }
          if (method !== "get") {
            if (target !== null && isRange(target) && method === "toList")
              throw new Underivable("a range's toList");
            const collection =
              target !== null && (isRuntimeList(target) || isSet(target)) ? target : null;
            const kind = collection === null ? null : collection.kind;
            const contract = listMethod(method);
            if (
              contract?.changes !== undefined &&
              !["sort", "reverse", "clear", "shuffle"].includes(method) &&
              contract.changes !== "removes" &&
              !(contract.changes === "adds" && kind === "list") &&
              kind !== null
            )
              throw new Underivable(`the method ${method}, which changes its receiver`);
            return called(() => {
              if (
                collection === null ||
                kind === null ||
                contract === undefined ||
                !hasListMethod(kind, method)
              )
                return fault("TSR016");
              const required = contract.parameters.filter(
                (parameter) => !("optional" in parameter && parameter.optional === true),
              ).length;
              if (values.length < required || values.length > contract.parameters.length)
                return fault("TSR028");
              if (method === "sort") {
                if (expression.arguments.length > 0)
                  throw new Underivable("a sort by a field or the highest first");
                const items = [...collection.items];
                const order = sortOrder(items, span);
                collection.items.splice(0, items.length, ...order.map((index) => items[index]!));
                return null;
              }
              // (a removal as `changeList` and `changeSet` make it: `remove` of the first equal element, a list's
              // `removeAt` at a position `listPositionValue` takes (TSR024, TSV045, TSR025), `removeFirst` and
              // `removeLast` of a list not empty (TSR018))
              if (method === "remove") {
                const at = readCollection(
                  { kind: "list", items: collection.items },
                  "indexOf",
                  values,
                  {},
                  false,
                  span,
                  () => "",
                );
                if (typeof at === "number") collection.items.splice(at, 1);
                return null;
              }
              if (method === "removeAt") {
                const at = listPosition(collection.items, positional[0]!, span);
                // (past a failed check, as a run read through: no element)
                return at === null ? null : collection.items.splice(at, 1)[0]!;
              }
              if (method === "removeFirst" || method === "removeLast") {
                const has = collection.items.length > 0;
                fail("TSR018", span.start.offset, span.end.offset, from, has);
                return has
                  ? collection.items.splice(method === "removeFirst" ? 0 : -1, 1)[0]!
                  : null;
              }
              if (method === "reverse" || method === "clear") {
                if (method === "reverse") collection.items.reverse();
                else collection.items.splice(0);
                return null;
              }
              // (an add appends a copy of its value, an `addAll` of each element of its list, TSV043 for no list)
              if (method === "add" || method === "addAll") {
                const added = copied(values[0]!);
                // (an add's element check, which the plan's call carries: TSR058 at its value, before the add, of each
                // element an `addAll` adds)
                const checked = stores.find(
                  (candidate) =>
                    candidate.so === span.start.offset &&
                    candidate.eo === span.end.offset &&
                    candidate.target.startsWith("an element of "),
                );
                const list =
                  added !== null &&
                  typeof added === "object" &&
                  "kind" in added &&
                  added.kind === "list"
                    ? added
                    : null;
                if (checked !== undefined && (method === "add" || list !== null))
                  fail(
                    "TSR058",
                    checked.valueSo,
                    checked.valueEo,
                    positional[0]!.from,
                    list === null || method === "add"
                      ? fitsType(values[0]!, checked.type)
                      : list.items.every((item) => fitsType(item, checked.type)),
                  );
                if (method === "add") collection.items.push(added);
                else if (list !== null) collection.items.push(...list.items);
                else return fault("TSV043");
                return null;
              }
              if (method === "shuffle") {
                if (collection.items.length > 1)
                  throw new Underivable(
                    "a shuffle of several elements, whose order the session's draws decide",
                  );
                return null;
              }
              return readCollection(collection, method, values, {}, false, span, (item) =>
                joinedText(item, span, DEFAULT_TEMPORAL_CONTEXT),
              );
            });
          }
          const index = positional[0]!;
          const list = { v: target, from: receiver!.from };
          const isList = typeof list.v === "object" && list.v !== null && list.v.kind === "list";
          fail(
            "TSR016",
            expression.span.start.offset,
            expression.span.end.offset,
            list.from,
            isList,
          );
          if (!isList || list.v === null || typeof list.v !== "object" || list.v.kind !== "list")
            return useDefault();
          const whole = typeof index.v === "number" && Number.isInteger(index.v);
          if (content.indexes.includes(site(expression))) {
            const operand = unwrap(expression.arguments[0]!.value);
            fail("TSR024", operand.span.start.offset, operand.span.end.offset, index.from, whole);
          }
          return whole && Number(index.v) >= 0 && Number(index.v) < list.v.items.length
            ? { v: list.v.items[Number(index.v)]!, from: list.from }
            : useDefault();
        }
        if (callee.kind !== "identifier") throw new Underivable("a non-name call");
        const name = callee.name;
        // a clock read (V30 §35): these runs start with no clock, so it fails at the call (TSR064)
        if (isClockFunction(name)) {
          fail(
            "TSR064",
            expression.span.start.offset,
            expression.span.end.offset,
            new Set(),
            false,
          );
          return { v: null, from: new Set() };
        }
        const input = positional[0] ?? named("value") ?? named("text");
        if (input === undefined) throw new Underivable(`the argument of ${name}`);
        // (a script reference of a text path, V30 §29; any other value TSR058 at the call, as `scriptReference` runs)
        if (name === "script") {
          const path = typeof input.v === "string" ? input.v : null;
          fail(
            "TSR058",
            expression.span.start.offset,
            expression.span.end.offset,
            input.from,
            path !== null,
          );
          return { v: path === null ? null : { kind: "script", path }, from: input.from };
        }
        if (name === "toJson") {
          // (the runtime's own writing, and its own check of what it writes, TSV043 at the call)
          let written: string | null = null;
          try {
            written = jsonText(input.v, () => [], expression.span);
          } catch (error) {
            if (!(error instanceof RuntimeFault)) throw error;
          }
          fail(
            "TSV043",
            expression.span.start.offset,
            expression.span.end.offset,
            input.from,
            written !== null,
          );
          return { v: written, from: input.from };
        }
        if (name === "fromJson") {
          if (typeof input.v !== "string") return useDefault();
          let parsed: SerializableRuntimeValue;
          try {
            parsed = jsonValue(JSON.parse(input.v));
          } catch (error) {
            if (error instanceof SyntaxError) return useDefault();
            throw error;
          }
          const type = content.expected.find((entry) => entry.owner === site(expression))?.type;
          if (type === undefined) return { v: parsed, from: input.from };
          const read = readJson(parsed, type);
          if (read !== undefined) return { v: read, from: input.from };
          const supplied = useDefault();
          return {
            v: readJson(parsed, type, supplied.v) ?? supplied.v,
            from: new Set([...input.from, ...supplied.from]),
          };
        }
        let converted: SerializableRuntimeValue | undefined;
        if (name === "toNumber" || name === "toInteger") {
          const number =
            typeof input.v === "number"
              ? input.v
              : typeof input.v === "string"
                ? numberFromText(input.v)
                : undefined;
          converted =
            number === undefined ? undefined : name === "toInteger" ? Math.trunc(number) : number;
        } else if (name === "toBoolean")
          converted =
            typeof input.v === "boolean"
              ? input.v
              : typeof input.v === "string"
                ? booleanFromText(input.v)
                : undefined;
        else if (["toDate", "toTime", "toDateTime", "toAbsoluteDateTime"].includes(name)) {
          const kind =
            name === "toDate"
              ? "date"
              : name === "toTime"
                ? "time"
                : name === "toDateTime"
                  ? "datetime"
                  : "absoluteDateTime";
          if (typeof input.v === "string") {
            if (kind === "date") {
              const parsed = parseIsoDate(input.v);
              if (parsed.ok) converted = { kind, ...parsed.value };
            } else if (kind === "time") {
              const parsed = parseIsoTime(input.v);
              if (parsed.ok) converted = { kind, ...parsed.value };
            } else if (kind === "datetime") {
              const parsed = parseIsoDateTime(input.v);
              if (parsed.ok) converted = { kind, ...parsed.value };
            } else {
              const parsed = parseIsoTimestamp(input.v);
              if (parsed.ok) converted = { kind, epochMilliseconds: parsed.value };
            }
          } else if (input.v !== null && typeof input.v === "object") {
            if (input.v.kind === kind) converted = copied(input.v);
            else if (input.v.kind === "datetime" && kind === "date")
              converted = { kind, year: input.v.year, month: input.v.month, day: input.v.day };
            else if (input.v.kind === "datetime" && kind === "time")
              converted = {
                kind,
                hour: input.v.hour,
                minute: input.v.minute,
                second: input.v.second,
                millisecond: input.v.millisecond,
              };
          }
        } else if (name === "toString") {
          // (a scalar as `${…}` shows it, else the default, as the runtime converts; with none, TSR058 at the call)
          if (isVisibleScalar(input.v))
            converted = joinedText(input.v, expression.span, DEFAULT_TEMPORAL_CONTEXT);
          else if (fallback === null) {
            const { start, end } = expression.span;
            fail("TSR058", start.offset, end.offset, input.from, false);
            return { v: null, from: input.from };
          }
        } else if (name === "fileFromBase64") {
          if (
            typeof input.v === "string" &&
            (binaryFromDataUrl(input.v) ?? binaryFromBase64(input.v)) !== undefined
          )
            throw new Underivable("a fileFromBase64 result that needs a host file store");
        } else if (name === "toRegex") {
          // (the runtime's own reading of pattern text, V30 §8: text that is no pattern gives the default)
          converted = regexFromText(input.v);
        } else if (name === "decryptText" || name === "decryptFile") {
          for (const operand of operands)
            fail(
              "TSR059",
              expression.span.start.offset,
              expression.span.end.offset,
              operand.value.from,
              typeof operand.value.v === "string",
            );
          if (name === "decryptFile")
            fail(
              "TSR059",
              expression.span.start.offset,
              expression.span.end.offset,
              input.from,
              false,
            ); // no stored files in this oracle's runs
          if (
            name === "decryptText" &&
            typeof input.v === "string" &&
            binaryFromBase64(input.v) !== undefined
          )
            throw new Underivable("a decryptText result that needs a host lock action");
        } else throw new Underivable(`the conversion ${name}`);
        if (converted !== undefined) return { v: converted, from: input.from };
        const supplied = useDefault();
        if (
          !content.fallbacks.some((entry) => entry.owner === site(expression)) &&
          isConversion(name)
        ) {
          const conversion = CONVERSIONS[name];
          const fits =
            conversion.fallback?.type === "any" ||
            conversion.result === "unknown" ||
            (conversion.fallback?.type === "optional" && supplied.v === null) ||
            fitsType(supplied.v, { kind: "kinds", kinds: [conversion.result] });
          fail(
            "TSR058",
            unwrap(fallback!).span.start.offset,
            unwrap(fallback!).span.end.offset,
            supplied.from,
            fits,
          );
        }
        return supplied;
      }
      case "indexExpression": {
        // (V30 §5: a path is read when its last key has been evaluated, a calculated value before its key. This oracle
        // keeps no earlier key's or selector's position, so it refuses a path with one before a key that holds a call)
        const keyFirst = calls(expression.index) && startsAtName(expression.object);
        if (keyFirst && (!namesOnly(expression.object) || selects(expression.object)))
          throw new Underivable(
            "a path whose last key holds a call after an earlier key or selector",
          );
        const early = keyFirst ? value(expression.index) : null;
        const list = value(expression.object);
        const { start, end } = {
          start: unwrap(expression.index).span.start.offset,
          end: unwrap(expression.index).span.end.offset,
        };
        const collection = list.v !== null && typeof list.v === "object" ? list.v : null;
        const indexable = collection?.kind === "list" || collection?.kind === "dict";
        fail(
          collection?.kind === "set" ? "TSR004" : "TSR008",
          expression.span.start.offset,
          expression.span.end.offset,
          list.from,
          indexable,
        );
        if (!indexable) {
          return { v: null, from: list.from };
        }
        const index = early ?? value(expression.index);
        if (collection.kind === "dict") {
          const key = typeof index.v === "string";
          fail("TSR062", start, end, index.from, key);
          const held = collection.entries.find((entry) => entry.key === index.v)?.value;
          fail(
            "TSR061",
            expression.span.start.offset,
            expression.span.end.offset,
            new Set([...list.from, ...index.from]),
            !key || held !== undefined,
          );
          return { v: held ?? null, from: list.from };
        }
        const position = listPosition(collection.items, index, unwrap(expression.index).span);
        return { v: position === null ? null : collection.items[position]!, from: list.from };
      }
      case "interactionExpression": {
        const end = askEnd(expression, (part) => value(part).v);
        if (end.said !== null) said.push({ text: end.said, at: expression.span.start.offset });
        if (end.failure !== undefined)
          fail(end.failure.code, end.failure.start, end.failure.end, new Set(), false);
        throw new Waiting();
      }
      case "sayExpression": {
        // (a say value shows its text as the statement does and gives its message's handle)
        const text = value(expression.value);
        if (typeof text.v !== "string") throw new Underivable("a say value that shows no text");
        said.push({ text: shown(text.v), at: expression.span.start.offset });
        messages.push(text.v);
        return { v: { kind: "messageHandle", messageId: messages.length }, from: new Set() };
      }
      default:
        throw new Underivable(`a ${expression.kind}`);
    }
  };
  // A list position as the runtime's `listPositionValue` checks it, at `span`: a whole number (TSR024), at least 0
  // (TSV045), one the list has (TSR025); the position, or null where a check failed.
  const listPosition = (
    items: readonly SerializableRuntimeValue[],
    index: Value,
    span: Expression["span"],
  ): number | null => {
    const [start, end] = [span.start.offset, span.end.offset];
    const whole = typeof index.v === "number" && Number.isInteger(index.v);
    fail("TSR024", start, end, index.from, whole);
    const position = Number(index.v);
    fail("TSV045", start, end, index.from, !whole || position >= 0);
    fail("TSR025", start, end, index.from, !whole || position < items.length);
    return whole && position >= 0 && position < items.length ? position : null;
  };
  // A checked store's TSR058 at its value's span, where `stores` holds one at `statement`.
  const checkStore = (statement: Statement, stored: Value): void => {
    const checked = stores.find((candidate) => candidate.so === statement.span.start.offset);
    if (checked !== undefined)
      fail(
        "TSR058",
        checked.valueSo,
        checked.valueEo,
        stored.from,
        fitsType(stored.v, checked.type),
      );
  };
  // An element store of the oracle's forms as `storeIndex` runs it (V30 §5), its path walked once, written in place. A
  // value read before an element store can still be shared after it only as a loop's visit or as an operand held across
  // a call: a `for` visits a copy, a store a call runs is underivable; `let`, a variable's store, a literal's parts,
  // arguments and returns copy.
  const storeElement = (
    statement: Extract<Statement, { kind: "assignmentStatement" }>,
    target: Extract<Expression, { kind: "indexExpression" }>,
  ): void => {
    const outside = derivedElementStore(statement);
    if (outside !== null)
      throw new Underivable(`an element store outside the oracle's forms: ${outside}`);
    if (functions.running())
      throw new Underivable(
        "an element store a call runs, while a caller's operand may hold its list",
      );
    const receiver = value(target.object);
    const index = value(target.index);
    const collection = receiver.v !== null && typeof receiver.v === "object" ? receiver.v : null;
    fail(
      collection?.kind === "set" ? "TSR004" : "TSR005",
      target.span.start.offset,
      target.span.end.offset,
      receiver.from,
      collection?.kind === "list" || collection?.kind === "dict",
    );
    // (the place the store writes, and its value now, which a compound store reads: a list's position, or a dict's key,
    // text (TSR062), whose value `+=` and `-=` read (TSR061) and `=` sets, a new key last)
    let place: {
      readonly held: () => SerializableRuntimeValue;
      write(stored: SerializableRuntimeValue): void;
    } | null = null;
    if (collection?.kind === "list") {
      const { items } = collection;
      const position = listPosition(items, index, target.index.span);
      if (position !== null)
        place = { held: () => items[position]!, write: (stored) => (items[position] = stored) };
    } else if (collection?.kind === "dict") {
      const { entries } = collection;
      const [start, end] = [target.index.span.start.offset, target.index.span.end.offset];
      const key = typeof index.v === "string" ? index.v : null;
      fail("TSR062", start, end, index.from, key !== null);
      if (key !== null)
        place = {
          held: () => {
            const entry = entries.find((each) => each.key === key);
            fail(
              "TSR061",
              target.span.start.offset,
              target.span.end.offset,
              new Set([...receiver.from, ...index.from]),
              entry !== undefined,
            );
            return entry?.value ?? null;
          },
          write: (stored) => {
            const entry = entries.find((each) => each.key === key);
            if (entry !== undefined) entry.value = stored;
            else entries.push({ key, value: stored });
          },
        };
    }
    let stored: Value;
    if (statement.operator === "=" || place === null) stored = value(statement.value);
    else {
      env.set(ELEMENT, { v: place.held(), from: receiver.from });
      stored = value({
        kind: "binaryExpression",
        operator: statement.operator === "-=" ? "-" : "+",
        left: { kind: "identifier", name: ELEMENT, span: target.span },
        right: statement.value,
        operatorSpan: statement.span,
        span: statement.span,
      });
      env.delete(ELEMENT);
    }
    checkStore(statement, stored);
    place?.write(copied(stored.v));
  };
  const run = (block: readonly Statement[]): void => {
    for (const statement of block) {
      // (its start value was set before the story ran)
      if (statement.kind === "globalStatement") {
        if (statement.assignment !== null) throw new Underivable("a global with default:");
        continue;
      }
      const store = storeOf(statement);
      if (store !== null) {
        const target =
          statement.kind === "assignmentStatement" &&
          statement.target.kind === "propertyAccessExpression"
            ? statement.target
            : null;
        const receiver = target === null ? null : value(target.object);
        if (
          receiver !== null &&
          receiver.v !== null &&
          typeof receiver.v === "object" &&
          receiver.v.kind === "messageHandle"
        )
          throw new Underivable("a store into a message's text");
        if (target !== null && receiver !== null)
          fail(
            "TSR003",
            target.span.start.offset,
            target.span.end.offset,
            receiver.from,
            receiver.v !== null && typeof receiver.v === "object" && receiver.v.kind === "object",
          );
        const stored = value(store.value);
        checkStore(statement, stored);
        // V30 §5: after the value's check, a receiver that is a path of names is walked again where the store uses it.
        // A selector in it was resolved to a position, which this oracle does not keep, so such a store is underivable
        // before a second read could select or fail anew.
        if (
          target !== null &&
          receiver !== null &&
          namesOnly(target.object) &&
          selects(target.object)
        )
          throw new Underivable(
            "a store through a selector, whose position this oracle does not keep",
          );
        const at =
          target === null || receiver === null || !namesOnly(target.object)
            ? receiver
            : value(target.object);
        if (target !== null && receiver !== null && at !== null && at !== receiver) {
          fail(
            "TSR003",
            target.span.start.offset,
            target.span.end.offset,
            at.from,
            at.v !== null && typeof at.v === "object" && at.v.kind === "object",
          );
        }
        if (
          target !== null &&
          at !== null &&
          typeof at.v === "object" &&
          at.v !== null &&
          at.v.kind === "object"
        ) {
          const property = at.v.properties.find(
            (property) => property.name === target.property.name,
          );
          if (content.requireExisting.some((entry) => entry.site === site(statement)))
            fail(
              "TSR017",
              target.span.start.offset,
              target.span.end.offset,
              at.from,
              property !== undefined,
            );
          if (property !== undefined) property.value = copied(stored.v);
          else at.v.properties.push({ name: target.property.name, value: copied(stored.v) });
        } else if (target === null) env.set(store.name, { v: copied(stored.v), from: stored.from });
      } else if (
        statement.kind === "assignmentStatement" &&
        statement.target.kind === "indexExpression"
      ) {
        storeElement(statement, statement.target);
      } else if (statement.kind === "repeatStatement") {
        const count = value(statement.count);
        const fits = typeof count.v === "number" && Number.isInteger(count.v) && count.v >= 0;
        fail(
          "TSR043",
          unwrap(statement.count).span.start.offset,
          unwrap(statement.count).span.end.offset,
          count.from,
          fits,
        );
        for (let rounds = 0; rounds < (fits ? Number(count.v) : 0); rounds += 1)
          if (!round(run, statement.body.statements)) break;
      } else if (statement.kind === "ifStatement") {
        // (a condition that is no boolean fails TSR026 at it, recorded only then, so a fitting one feeds no check; a run
        // through every check takes neither branch after it)
        const condition = value(statement.condition);
        if (typeof condition.v !== "boolean") {
          fail(
            "TSR026",
            unwrap(statement.condition).span.start.offset,
            unwrap(statement.condition).span.end.offset,
            condition.from,
            false,
          );
          continue;
        }
        if (condition.v) run(statement.thenBlock.statements);
        else if (statement.elseBlock !== null)
          run(
            statement.elseBlock.kind === "ifStatement"
              ? [statement.elseBlock]
              : statement.elseBlock.statements,
          );
      } else if (statement.kind === "forStatement") {
        // (the loop's own check of its source, TSR044, then each element, key or entry as the loop visits them: of the
        // source as it was when the loop started, V30 §23)
        const source = value(statement.iterable);
        const iterated = copied(source.v);
        const pair = statement.valueVariable !== null;
        const kind = typeof iterated === "object" && iterated !== null ? iterated.kind : null;
        const iterable = pair
          ? kind === "dict"
          : kind === "list" || kind === "set" || kind === "dict" || kind === "range";
        fail(
          "TSR044",
          unwrap(statement.iterable).span.start.offset,
          unwrap(statement.iterable).span.end.offset,
          source.from,
          iterable,
        );
        if (!iterable || typeof iterated !== "object" || iterated === null) continue;
        const visits: [SerializableRuntimeValue, SerializableRuntimeValue | null][] =
          iterated.kind === "list" || iterated.kind === "set"
            ? iterated.items.map((item) => [item, null])
            : iterated.kind === "dict"
              ? iterated.entries.map((entry) => [entry.key, entry.value])
              : iterated.kind === "range"
                ? Array.from(
                    {
                      length: Math.max(
                        0,
                        iterated.end - iterated.start + (iterated.inclusive ? 1 : 0),
                      ),
                    },
                    (_, at) => [iterated.start + at, null],
                  )
                : [];
        for (const [element, entry] of visits) {
          env.set(statement.variable.name, { v: copied(element), from: source.from });
          if (pair) env.set(statement.valueVariable!.name, { v: copied(entry), from: source.from });
          if (!round(run, statement.body.statements)) break;
        }
      } else if (statement.kind === "waitStatement") {
        // (a wait of a length with no unit after it: TSR050 at a value that is no exact duration of at least 0, or whose
        // deadline is past the scene's last time; the scene is at its start, as the first wait of a run ends it unless
        // it is 0, which goes on at once, and a longer one waits, as an ask does)
        if (statement.unit !== null) throw new Underivable("a wait with a unit after its length");
        const length = value(statement.duration);
        if (isAnyDuration(length.v) && isCalendar(length.v))
          throw new Underivable("a wait of a calendar duration");
        fail(
          "TSR050",
          unwrap(statement.duration).span.start.offset,
          unwrap(statement.duration).span.end.offset,
          length.from,
          isAnyDuration(length.v) &&
            isDelayLength(length.v.milliseconds) &&
            validSessionTime(length.v.milliseconds),
        );
        if (isAnyDuration(length.v) && length.v.milliseconds > 0) throw new Waiting();
      } else if (statement.kind === "whileStatement")
        runWhile(statement, run, (expression) => value(expression).v);
      else if (statement.kind === "switchStatement")
        runSwitch(statement, run, (expression) => value(expression).v);
      else if (statement.kind === "breakStatement") throw new Break();
      else if (statement.kind === "continueStatement") throw new Continue();
      else if (statement.kind === "expressionStatement") value(statement.expression);
      else if (statement.kind === "sayStatement") {
        const text = value(statement.value);
        said.push({ text: shown(text.v), at: statement.span.start.offset });
      } else if (statement.kind === "exitStatement") throw new Stop(null);
      else if (statement.kind === "gotoStatement") {
        const { target } = statement;
        const call = target.kind === "scriptTarget" ? target.expression : null;
        const argument = call?.kind === "callExpression" ? call.arguments[0] : undefined;
        const path = target.kind === "fileTarget" ? target.path : null;
        throw new Transfer({
          statement,
          path: argument === undefined ? path : value(argument.value).v,
        });
      } else if (!functions.statement(statement)) throw new Underivable(`a ${statement.kind}`);
    }
  };
  let failure: string | null = null;
  let transfer: TransferEnd | null = null;
  let waiting = false;
  try {
    for (const declaration of globals.start) {
      const start = value(declaration.initial);
      globals.values.set(declaration.name.name, { v: copied(start.v), from: start.from });
    }
    run(statements);
  } catch (stop) {
    if (stop instanceof Transfer) transfer = stop.end;
    else if (stop instanceof Stop) failure = stop.failure;
    // (a run waiting for an answer is no halted one, and has no failure: `runGlobals` reports it so)
    else if (stop instanceof Waiting) waiting = true;
    else throw stop;
  }
  failure ??= first;
  return {
    run: { status: failure === null && !waiting ? "halted" : "failed", failure, said },
    events,
    transfer,
  };
}
