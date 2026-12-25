import type { ResumePlace } from "../../plan/instruction-places.js";
import type { ExpressionPlan, PlanSourceLocation, ReaderPlan } from "../../plan/model.js";
// The generator's output is calls to the runtime library's entries, so their interface is imported, types only, and
// `entryCode` checks a call against it, within the bound its comment states.
import type { GeneratedLibrary } from "../../runtime/entries/library.js";
import type { EventHolds } from "../../runtime/debug/event-holds.js";
import type { StatementStops } from "../../runtime/debug/statement-stops.js";
import type { PlaceId } from "./model.js";

/**
 * Every entry generated code can call. This file is the only one of the folder whose strings name the library, `rt`
 * (`entries.test.ts`).
 */
const ENTRIES = [
  "say",
  "regex",
  "duration",
  "calendarDuration",
  "unary",
  "binary",
  "textPart",
  "list",
  "set",
  "object",
  "dictKey",
  "dict",
  "property",
  "receiver",
  "index",
  "unit",
  "angle",
  "rangeStart",
  "range",
  "typeTest",
  "exit",
  "end",
  "gotoFile",
  "gotoLabel",
  "beginCallFile",
  "callFile",
  "interaction",
  "prepareInteractionSpeaker",
  "prepareSayText",
  "wait",
  "timer",
  "startTimer",
  "showPermanentButton",
  "storageWrite",
  "playMedia",
  "stopAudio",
  "showCamera",
  "hideCamera",
  "capture",
  "fileStore",
  "lock",
  "unset",
  "unsetStore",
  "declareParameter",
  "timerDisplay",
  "timerLabel",
  "global",
  "beginGlobal",
  "declareGlobal",
  "assignGlobal",
  "declare",
  "typeCheck",
  "checkByCall",
  "readByCall",
  "fallbackCheck",
  "partChecks",
  "notBoolean",
  "repeatCount",
  "forSource",
  "builtin",
  "acceptDefault",
  "host",
  "storageLoad",
  "storageDefault",
  "storageLoadedDefault",
  "method",
  "validateReceiver",
  "tagQuery",
  "showImage",
  "hideImage",
  "declareSpeaker",
  "setDefaultSpeaker",
  "prepareSaySpeaker",
  "prepareSayContextualSpeaker",
  "contextualSpeaker",
  "playerProfileField",
  "copyPlayerProfile",
  "prepareGlobal",
  "prepareField",
  "prepareSlot",
  "prepareValue",
  "prepareFrom",
  "prepareProperty",
  "prepareReceiver",
  "prepareAgain",
  "prepareIndex",
  "checkPath",
  "referenceValue",
  "validateTarget",
  "storeProperty",
  "storeIndex",
  "appendField",
  "appendSlot",
  "appendGlobal",
  "appendProperty",
  "appendIndex",
  "copy",
  "release",
  "scope",
  "debugMode",
] as const satisfies readonly (keyof GeneratedLibrary)[];

/** An entry called as `rt.<entry>(K, P, values…)`. */
export type Entry = Exclude<(typeof ENTRIES)[number], "copy" | "release" | "scope" | "debugMode">;

/** Entry `N`'s constant, as its own first parameter declares it. */
export type Constant<N extends Entry> = Parameters<GeneratedLibrary[N]>[0];

/** One code string for each parameter in `P`. */
type Codes<P extends readonly unknown[]> = { readonly [I in keyof P]: string };

/** The code of each of entry `N`'s values, the parameters after its constant and place. */
type Values<N extends Entry> =
  Parameters<GeneratedLibrary[N]> extends readonly [unknown, unknown, ...infer V]
    ? Codes<V>
    : never;

/** `N` when it names one member of `Of`; `never` for a union of names, whose arguments could fit another member's entry. */
type One<N extends Of, Of extends string> = { [M in Of]: [N] extends [M] ? N : never }[Of];

/**
 * Whether `C`, one member of a constant's type, fits a member of `T` and has no field that member does not declare, as
 * `keyof C` shows `C`'s fields: a field the type does not show, such as a class's `private` one, is not seen.
 */
type FitsMember<C, T> = T extends unknown
  ? [C] extends [T]
    ? [Exclude<keyof C, keyof T>] extends [never]
      ? true
      : never
    : never
  : never;

/** `unknown` when every member of `C` passes `FitsMember` against `T`, else `never`. */
type Exact<C, T> = false extends (
  C extends unknown ? ([FitsMember<C, T>] extends [never] ? false : true) : never
)
  ? never
  : unknown;

/** What adds a JSON-safe constant to the module's pool and gives the code that reads it, `K[n]`. */
export type ConstantPool = (value: unknown) => string;

/** What the code of a value's check is written with. */
export interface CheckContext {
  readonly pool: ConstantPool;
  /** The region's frame slots by what they hold, `callKind` the kind of its call. */
  readonly frameSlots: ReadonlyMap<string, string>;
  /** How often the check of an expression is written so far, which generation compares with the plan at its end. */
  readonly checksWritten: Map<ExpressionPlan, number>;
  place(span: PlanSourceLocation): PlaceId;
}

/** The statement that checks `value`, which holds `expression`'s value: none where the plan lays no check on it. */
export function valueCheckCode(
  context: CheckContext,
  expression: ExpressionPlan,
  value: string,
): readonly string[] {
  const { cellCheck: check, span } = expression;
  if (check === undefined) return [];
  countCheck(context, expression);
  const { pool, frameSlots } = context;
  const place = context.place(span);
  return "byCall" in check
    ? [`${entryCode(pool, "checkByCall", check, place, callKindSlot(frameSlots), value)};`]
    : [`${entryCode(pool, "typeCheck", check, place, value)};`];
}

/** Counts the check of `expression` as written (`CheckContext.checksWritten`). */
export function countCheck({ checksWritten }: CheckContext, expression: ExpressionPlan): void {
  checksWritten.set(expression, (checksWritten.get(expression) ?? 0) + 1);
}

/** The argument that gives a JSON read or repair its type where the call chose it; a fixed type is in the constant. */
export function readerArgument(
  context: Pick<CheckContext, "pool" | "frameSlots">,
  reader: ReaderPlan | undefined,
  place: PlaceId,
): [] | [string] {
  if (reader === undefined || !("byCall" in reader)) return [];
  return [entryCode(context.pool, "readByCall", reader, place, callKindSlot(context.frameSlots))];
}

/** The frame's slot that holds its call's kind, which validation gives each region that chooses by it. */
export function callKindSlot(frameSlots: ReadonlyMap<string, string>): string {
  const slot = frameSlots.get("callKind");
  if (slot === undefined) throw new Error("regionSlots lists no slot for the call's kind.");
  return slot;
}

/**
 * `rt.<name>(K, P, values…)`, without its `;`: the constant from `pool`, a `null` one written as `null`, the place,
 * then the code of each value, which may span lines the caller splits.
 */
export function entryCode<N extends Entry, C extends Constant<N>>(
  pool: ConstantPool,
  name: N & One<N, Entry>,
  constant: C & Exact<C, Constant<N>>,
  place: PlaceId,
  ...values: Values<N>
): string {
  const written = constant === null ? "null" : pool(constant);
  return `rt.${name}(${[written, String(place), ...values].join(", ")})`;
}

/** `rt.copy(value)`, an entry without a constant and a place. */
export function copyCode(...value: Codes<Parameters<GeneratedLibrary["copy"]>>): string {
  return `rt.copy(${value.join(", ")})`;
}

/** `rt.release(handle)`, which ends a prepared reference's registration, also without a constant and a place. */
export function releaseCode(...handle: Codes<Parameters<GeneratedLibrary["release"]>>): string {
  return `rt.release(${handle.join(", ")})`;
}

/** `rt.scope()`, a new record of a scope's shared variables, also without a constant and a place. */
export function scopeCode(): string {
  return "rt.scope()";
}

/** `rt.debugMode()`, a read of the session's flag, also without a constant and a place. */
export function debugModeCode(): string {
  return "rt.debugMode()";
}

/**
 * `rt.unadmitted(K, P)`, without its `;`, under `generateJavaScript`'s `unadmitted: "stop"`: an entry only a build loaded
 * for a test has.
 */
export function unadmittedCode(
  pool: ConstantPool,
  constant: Parameters<NonNullable<GeneratedLibrary["unadmitted"]>>[0],
  place: PlaceId,
): string {
  return `rt.unadmitted(${pool(constant)}, ${String(place)})`;
}

/**
 * The check that `value` is true or false: `TSR026` at `place`, naming the broken rule by its key and the operand by
 * `label`.
 */
export function booleanCheck(
  pool: ConstantPool,
  rule: Constant<"notBoolean">["rule"],
  label: string | null,
  place: PlaceId,
  value: string,
): string {
  return `if (typeof ${value} !== "boolean") ${entryCode(pool, "notBoolean", { rule, label }, place, value)};`;
}

/** The line that opens the module's function of one session's library, the only name by which its code reaches it. */
export const PROGRAM_HEAD = "export default function program(rt) {";

/** The debug form's: `d`, the session's statement stops and event holds or `undefined`, beside the library. */
export const DEBUG_PROGRAM_HEAD = "export default function program(rt, d) {";

/** The counted form's: `m`, the host's `Meter`, beside the library. */
export const COUNTED_PROGRAM_HEAD = "export default function program(rt, m) {";

/** The capability's members the debug form calls: the only writer of their names (`markEntryCode`). */
const [ASK, STOP]: readonly [keyof StatementStops, keyof StatementStops] = ["ask", "stop"];

/**
 * The enter path of mark `mark` (an index into `debug.marks`) in a region: with `d` present, it asks once, and at `true`
 * returns what `d` returns for a stop of the running frame there, its slots as `rt.save` takes them.
 */
export function markEntryCode(mark: number): string {
  return `if (d !== undefined && d.${ASK}(${String(mark)})) return d.${STOP}(fr, ${String(mark)}, V());`;
}

/** The capability's draw-unit members the debug form calls: the only writer of their names (`unitEntryCode`). */
const [UNIT, KEEP]: readonly [keyof StatementStops, keyof StatementStops] = ["unit", "keep"];

/**
 * The enter path of unit row `unit` (an index into `debug.units`) in a region: with `d` present, it asks once, and at
 * `true` returns what `d` returns for the running frame there, its slots as `rt.save` takes them.
 */
export function unitEntryCode(unit: number): string {
  return `if (d !== undefined && d.${UNIT}(${String(unit)})) return d.${KEEP}(fr, ${String(unit)}, V());`;
}

/** The capability's event members the debug form calls: the only writer of their names (`holdCode`). */
const [EVENT, HOLD]: readonly [keyof EventHolds, keyof EventHolds] = ["event", "hold"];

/**
 * The hold at event row `row` (an index into `debug.events`) in a region: with `d` present, it asks once, and at `true`
 * returns what `d` returns for a hold of the running frame there, its slots as `rt.save` takes them.
 */
export function holdCode(row: number): string {
  return `if (d !== undefined && d.${EVENT}(${String(row)})) return d.${HOLD}(fr, ${String(row)}, V());`;
}

/**
 * A region's frame entries: `rt.load(frame)`, `rt.save(frame, place, values)`, `rt.fault(error, frame, values)` and
 * `rt.call(place, args)`.
 */
type FrameEntry = "load" | "save" | "fault" | "call";

/** `rt.<name>(values…)`, without its `;`, for one frame entry: a union of names, as for `entryCode`, fails. */
export function frameCode<N extends FrameEntry>(
  name: N & One<N, FrameEntry>,
  ...values: Codes<Parameters<GeneratedLibrary[N]>>
): string {
  return `rt.${name}(${values.join(", ")})`;
}

/** A function's return without a value; the caller's destination gets `null`. */
export const RETURN_VOID = "return rt.VOID;";

/** After the resume case of `place`, `2i + 1`, save and yield if still waiting (`../../runtime/chain/README.md`). */
export function awaitCode(place: ResumePlace): string[] {
  const at = String(place);
  return yieldIf(`rt.await(${at})`, at);
}

/**
 * After a re-entered entry at resume place `place`, `2i + 1`, whose result is in `result`: save and yield while the host
 * works (`rt.YIELD`); the driver runs the entry again at `place` with its answer (`../../runtime/chain/README.md`).
 */
export function reentryYieldCode(result: string, place: ResumePlace): string[] {
  return yieldIf(`${result} === rt.YIELD`, String(place));
}

/** `rt.take(R)`: the consumer's read of the result the session holds for the await at resume place `R`. */
export function takeCode(resume: ResumePlace): string {
  return `rt.take(${String(resume)})`;
}

/**
 * The boundary at resume place `place`, `2(i + 1)`, after an instruction that may start a block: where one may start,
 * `SAVE(place)` and `rt.YIELD`; the caller writes its case (`../../runtime/chain/README.md`, "A block").
 */
export function dueCode(place: ResumePlace): string[] {
  return dueAt(String(place));
}

/**
 * The boundary of a head whose test left `value`: `dueCode` at `whenTrue` when it is true, else at `whenFalse`, the
 * places its two ways lead to; the walk writes their cases.
 */
export function wayDueCode(value: string, whenTrue: ResumePlace, whenFalse: ResumePlace): string[] {
  return dueAt(`${value} ? ${String(whenTrue)} : ${String(whenFalse)}`);
}

/** `dueCode` at the place `at` gives, a number or an expression of one. */
function dueAt(at: string): string[] {
  return yieldIf(`rt.due(${at})`, at);
}

/**
 * The boundary at resume place `place`, after a handed-off result's consumer: the handoff released, then, where a block
 * may start, `SAVE(place)` and `rt.YIELD`; the caller writes its case (`../../runtime/chain/README.md`, "An ask").
 */
export function releaseHandoffCode(place: ResumePlace): string[] {
  const at = String(place);
  return yieldIf(`rt.releaseHandoff(${at})`, at);
}

function yieldIf(condition: string, at: string): string[] {
  return [
    `if (${condition}) {`,
    `  ${frameCode("save", "fr", at, "V()")};`,
    "  return rt.YIELD;",
    "}",
  ];
}
