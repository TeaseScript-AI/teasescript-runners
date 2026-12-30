import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import type { DebugPlace } from "../../../src/plan/instruction-places.js";
import { captureExternalData } from "../../../src/external-data-capture.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramParts,
  type Region,
} from "../../../src/runtime/chain/build.js";
import type { EventHolds } from "../../../src/runtime/debug/event-holds.js";
import type { ChainFrame, SlotValue } from "../../../src/runtime/chain/chain.js";
import type { StatementStop, StatementStops } from "../../../src/runtime/debug/statement-stops.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import { emittedEntries, missingFrom } from "../../helpers/generated-play/emitted-calls.js";

/**
 * Which marks a play stops at: `absent`, a debug play without the capability; `never`, one whose `ask` is always
 * false; `every`, at every mark; or the listed marks.
 */
export type StopPolicy = "absent" | "never" | "every" | ReadonlySet<number>;

/** A build of one form of a plan, and what its play records. */
export interface SteppedBuild {
  readonly build: GeneratedBuild<GeneratedLibrary>;
  /** The marks the play stopped at, in order. */
  readonly stops: number[];
  /** The unit rows the play stood at (`units` `"every"`), in order, each by its index in `debug.units`. */
  readonly unitStops: number[];
  /**
   * With `record`, in order: each call of a library member the module reads, its name and its arguments' shapes
   * (`shapeOf`), but `load`'s, `["load"]`; each `d.ask(M)` as `["ask", M]`, each `d.unit(U)` as `["unit", U]`; and
   * each entry of a region, `["enter"]`.
   */
  readonly calls: unknown[];
}

/** What a region of the debug form returns at a stop: this helper's, recognized by identity. */
// EVIDENCE: `StatementStop` is an opaque brand; this object is the one value the stepped capability returns as it.
const STOPPED = Object.freeze({}) as StatementStop;

/**
 * The most stops one build's plays make, far above any play's visits (the substitution sweep's included): more is a
 * mark that stops again without going on.
 */
const STOP_LIMIT = 1_000_000;

/**
 * The build of `plan`'s release form (`policy` `null`) or debug form, through `loadPlay`'s text path's checks, then
 * `loadBuild` as its fixture path calls it. The debug form's capability asks by `policy` and stops as
 * `StatementStops.stop` says; at a unit row it answers `units === "every"` and stands there as a stop does (#3027).
 * Each region is wrapped so that a stop enters it again at once, in the same driver turn.
 */
export async function steppedBuild(
  plan: InstructionPlan,
  policy: StopPolicy | null,
  record = false,
  units: "never" | "every" = "never",
): Promise<SteppedBuild> {
  const { module, table } = generateJavaScript(plan, policy === null ? {} : { form: "debug" });
  const captured = captureExternalData(table, "table");
  if (!captured.ok)
    throw new TypeError(`A generated table must be plain data: ${captured.failure.kind}.`);
  const names = emittedEntries(module);
  if (!names.has("fault"))
    throw new TypeError("The module is not in the waiting form: it reads no rt.fault.");
  const loaded: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  if (
    typeof loaded !== "object" ||
    loaded === null ||
    !("default" in loaded) ||
    typeof loaded.default !== "function"
  )
    throw new TypeError("A generated module's default export must be its program function.");
  // EVIDENCE: a function, checked above; `emittedEntries` admits only `program(rt)` and `program(rt, d)` to read `rt`.
  const program = loaded.default as (
    rt: GeneratedLibrary,
    d?: StatementStops & EventHolds,
  ) => ProgramParts;
  const stops: number[] = [];
  const unitStops: number[] = [];
  const calls: unknown[] = [];
  const marks = table.debug?.marks ?? [];
  const unitRows = table.debug?.units ?? [];
  /** Writes `values` into the frame's slots as `rt.save` does, and stands it at `place`, a mark's or a unit row's. */
  const stand = (frame: ChainFrame, place: DebugPlace, values: readonly SlotValue[]): void => {
    for (let index = 0; index < values.length; index += 1)
      if (index in values) frame.slots[index] = values[index];
    frame.place = place;
    if (stops.length + unitStops.length === STOP_LIMIT)
      throw new Error(`A play stopped more than ${STOP_LIMIT} times.`);
  };
  // A stepped play takes no event hold: `event` answers no, so `hold` is never reached.
  const capability: StatementStops & EventHolds = {
    ask: (mark) => {
      if (record) calls.push(["ask", mark]);
      return policy === "every" || (policy instanceof Set && policy.has(mark));
    },
    stop(frame, mark, values) {
      const row = marks[mark];
      if (row === undefined) throw new Error(`No mark ${mark} in the table.`);
      stand(frame, row.place, values);
      stops.push(mark);
      return STOPPED;
    },
    unit: (unit) => {
      if (record) calls.push(["unit", unit]);
      return units === "every";
    },
    keep(frame, unit, values) {
      const row = unitRows[unit];
      if (row === undefined) throw new Error(`No unit row ${unit} in the table.`);
      stand(frame, row.place, values);
      unitStops.push(unit);
      return STOPPED;
    },
    event: () => false,
    hold: () => {
      throw new Error("A stepped play takes no event hold.");
    },
  };
  // A region of the debug form also returns `d.stop`'s value, which `Region` does not list.
  const wrapped =
    (region: Region): Region =>
    (frame) => {
      const entered = (): ReturnType<Region> | StatementStop => {
        if (record) calls.push(["enter"]);
        return region(frame);
      };
      let result = entered();
      while (result === STOPPED) result = entered();
      // EVIDENCE: invariant: past the loop, the result is no stop, so one of `Region`'s own results.
      return result as ReturnType<Region>;
    };
  const regions = (byId: Readonly<Record<number, Region>>): Record<number, Region> =>
    Object.fromEntries(Object.entries(byId).map(([id, region]) => [id, wrapped(region)]));
  // EVIDENCE: validation: the captured table, an object checked by `loadBuild`, which reads each field it uses.
  const build = loadBuild(
    plan,
    captured.value as Parameters<typeof loadBuild>[1],
    (rt: GeneratedLibrary) => {
      const missing = missingFrom(names, new Map(Object.entries(rt)));
      if (missing.length > 0)
        throw new TypeError(
          `The module reads what the runtime library does not have: ${missing.join(", ")}.`,
        );
      const library = record ? recorded(rt, names, calls) : rt;
      if (policy === null && !record) return program(library);
      const parts = program(
        library,
        policy === null || policy === "absent" ? undefined : capability,
      );
      return {
        files: parts.files.map(wrapped),
        functions: regions(parts.functions),
        ...(parts.blocks === undefined ? {} : { blocks: regions(parts.blocks) }),
      };
    },
  );
  return { build, stops, unitStops, calls };
}

/**
 * `rt` with each member the module calls (`names`) recording its call into `calls` before it runs: its name and its
 * arguments' shapes, but `load`'s, which a region calls on every entry with its own frame, as `["load"]`.
 */
function recorded(
  rt: GeneratedLibrary,
  names: ReadonlyMap<string, boolean>,
  calls: unknown[],
): GeneratedLibrary {
  const library = { ...rt };
  for (const [name, entry] of Object.entries(rt)) {
    if (names.get(name) !== true || typeof entry !== "function") continue;
    const call = (...args: unknown[]) => {
      calls.push(name === "load" ? ["load"] : [name, ...args.map((arg) => shapeOf(arg, 4))]);
      return Function.prototype.apply.call(entry, rt, args);
    };
    Object.defineProperty(library, name, { value: call, enumerable: true });
  }
  return library;
}

/** What a call list holds of a value (`shapeOf`). */
type Shape =
  string | number | boolean | symbol | null | readonly Shape[] | { readonly [key: string]: Shape };

/**
 * A value as a call list compares it, `depth` levels down: a primitive itself; a function `"function"`; an array and a
 * plain object by their members; a frame, which each play has its own of, and any other object by name.
 */
function shapeOf(value: unknown, depth: number): Shape {
  if (value === undefined) return "undefined";
  if (typeof value === "function") return "function";
  if (typeof value === "bigint") return `${value}n`;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "symbol"
  )
    return value;
  if (typeof value !== "object") return String(value);
  if ("activation" in value && "slots" in value) return "frame";
  if (depth === 0) return "…";
  if (Array.isArray(value))
    return Array.from({ length: value.length }, (_, at) =>
      at in value ? shapeOf(value[at], depth - 1) : "hole",
    );
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null)
    return typeof prototype === "object" &&
      "constructor" in prototype &&
      typeof prototype.constructor === "function"
      ? `[${prototype.constructor.name}]`
      : "[object]";
  return Object.fromEntries(
    Object.entries(value).map(([key, member]) => [key, shapeOf(member, depth - 1)]),
  );
}
