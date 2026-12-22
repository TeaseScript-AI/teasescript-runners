import { checkedDebugPlace, type DebugPlace } from "../../plan/instruction-places.js";
import type { InstructionPlan } from "../../plan/model.js";
import type { DebugMarkRow, DebugUnitRow } from "../debug/statement-stops.js";
import { hasKeys, isIndex } from "../snapshot/save-values.js";
import { hasExactKeys } from "../../values/records.js";
import { isPlainRecord } from "../values/plain-data.js";

export interface DebugMarks {
  readonly marks: readonly DebugMarkRow[];
  readonly byPlace: ReadonlyMap<DebugPlace, number>;
  /** Whether the table's `debug` carries `transferCleanup: true`, which admits its driver-only rows (#4476). */
  readonly transferCleanup: boolean;
  /** Whether the table's `debug` ends in `trace: true` (#3027): its regions tell a value trace, which a command may give. */
  readonly trace: boolean;
  /** The table's unit rows (#3027), empty without `units`; a save stands at one only paused at a draw of its unit. */
  readonly units: readonly DebugUnitRow[];
  /** Each unit row's index by its `place`. */
  readonly unitsByPlace: ReadonlyMap<DebugPlace, number>;
}

const PHASES: ReadonlySet<unknown> = new Set<DebugMarkRow["phase"]>([
  "statement",
  "test",
  "entry",
  "round",
]);
const ROW_KEYS = ["phase", "instruction", "span", "place"];
const SPAN_KEYS = ["so", "sl", "sc", "eo", "el", "ec"] as const;
/** The four key lists a table's `debug` may have, in their order (#4476, #3027). */
const DEBUG_KEYS = ["marks", "events"];
const CLEANUP_KEYS = ["marks", "events", "transferCleanup"];
const UNIT_KEYS = ["marks", "events", "transferCleanup", "units"];
const TRACE_KEYS = ["marks", "events", "transferCleanup", "units", "trace"];
const UNIT_ROW_KEYS = ["instruction", "place"];

/**
 * The marks and unit rows of a table's `debug` (`null` without one), its key lists checked first; `debugEvents` checks
 * the event rows. Each row by name: its keys, an instruction outside `main.tease`'s startup, a negative place no other
 * row has; a mark's phase and span; one unit row an instruction. Which instructions have a unit row it does not decide.
 */
export function debugMarks(plan: InstructionPlan, debug: unknown): DebugMarks | null {
  if (debug === undefined) return null;
  const shape =
    "A generated table's debug must be { marks, events }, { marks, events, transferCleanup: true }, { marks, events, transferCleanup: true, units } or { marks, events, transferCleanup: true, units, trace: true }.";
  if (!isPlainRecord(debug)) throw new TypeError(shape);
  const trace = hasKeys(debug, TRACE_KEYS);
  if (trace && debug.trace !== true) throw new TypeError(shape);
  const withUnits = trace || hasKeys(debug, UNIT_KEYS);
  const transferCleanup =
    (hasKeys(debug, CLEANUP_KEYS) || withUnits) && debug.transferCleanup === true;
  if (!hasKeys(debug, DEBUG_KEYS) && !transferCleanup) throw new TypeError(shape);
  if (!Array.isArray(debug.marks))
    throw new TypeError("A generated table's debug marks must be a list.");
  const main = plan.files[0]!;
  const byPlace = new Map<DebugPlace, number>();
  // `Array.from` visits a list's holes too, which the row check refuses.
  const marks = Array.from(debug.marks, (row: unknown, mark): DebugMarkRow => {
    const named = `A generated table's debug mark ${mark}`;
    if (!isPlainRecord(row) || !hasExactKeys(row, ROW_KEYS))
      throw new TypeError(`${named} must be { ${ROW_KEYS.join(", ")} }.`);
    const { phase, instruction, span } = row;
    if (!PHASES.has(phase))
      throw new TypeError(`${named}'s phase must be one of ${[...PHASES].join(", ")}.`);
    if (!isIndex(instruction) || instruction >= plan.instructions.length)
      throw new TypeError(`${named} names no instruction of the plan.`);
    if (instruction >= main.startInstruction && instruction < main.entryInstruction)
      throw new TypeError(`${named} stands in main.tease's startup, which has no stop.`);
    if (
      !isPlainRecord(span) ||
      !hasExactKeys(span, SPAN_KEYS) ||
      !SPAN_KEYS.every((key) => isIndex(span[key]))
    )
      throw new TypeError(
        `${named}'s span must be six whole numbers from 0: ${SPAN_KEYS.join(", ")}.`,
      );
    // EVIDENCE: validation: the span has exactly the six keys, each checked a whole number from 0 just above.
    const { so, sl, sc, eo, el, ec } = span as Record<(typeof SPAN_KEYS)[number], number>;
    if (!(so < eo && (sl < el || (sl === el && sc < ec))))
      throw new TypeError(`${named}'s span must end after it starts.`);
    const place = checkedDebugPlace(row.place);
    if (place === undefined)
      throw new TypeError(`${named}'s place must be a negative whole number.`);
    if (byPlace.has(place))
      throw new TypeError(`${named}'s place ${place} is mark ${byPlace.get(place)!}'s too.`);
    byPlace.set(place, mark);
    // EVIDENCE: validation: the phase is one of `PHASES`, which lists `DebugMarkRow`'s.
    const checked = phase as DebugMarkRow["phase"];
    return Object.freeze({
      phase: checked,
      instruction,
      span: Object.freeze({ so, sl, sc, eo, el, ec }),
      place,
    });
  });
  const listed: unknown = withUnits ? debug.units : [];
  if (!Array.isArray(listed))
    throw new TypeError("A generated table's debug units must be a list.");
  const unitsByPlace = new Map<DebugPlace, number>();
  const unitAt = new Map<number, number>();
  const units = Array.from(listed, (row: unknown, unit): DebugUnitRow => {
    const named = `A generated table's debug unit row ${unit}`;
    if (!isPlainRecord(row) || !hasExactKeys(row, UNIT_ROW_KEYS))
      throw new TypeError(`${named} must be { ${UNIT_ROW_KEYS.join(", ")} }.`);
    const { instruction } = row;
    if (!isIndex(instruction) || instruction >= plan.instructions.length)
      throw new TypeError(`${named} names no instruction of the plan.`);
    if (instruction >= main.startInstruction && instruction < main.entryInstruction)
      throw new TypeError(`${named} stands in main.tease's startup, which has no stop.`);
    if (unitAt.has(instruction))
      throw new TypeError(
        `${named}'s instruction ${instruction} is unit row ${unitAt.get(instruction)!}'s too.`,
      );
    const place = checkedDebugPlace(row.place);
    if (place === undefined)
      throw new TypeError(`${named}'s place must be a negative whole number.`);
    if (byPlace.has(place))
      throw new TypeError(`${named}'s place ${place} is mark ${byPlace.get(place)!}'s.`);
    if (unitsByPlace.has(place))
      throw new TypeError(
        `${named}'s place ${place} is unit row ${unitsByPlace.get(place)!}'s too.`,
      );
    unitAt.set(instruction, unit);
    unitsByPlace.set(place, unit);
    return Object.freeze({ instruction, place });
  });
  return {
    marks: Object.freeze(marks),
    byPlace,
    transferCleanup,
    trace,
    units: Object.freeze(units),
    unitsByPlace,
  };
}
