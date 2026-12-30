import {
  debugAddress,
  type DebugPlace,
  insidePosition,
  markPosition,
} from "../../plan/instruction-places.js";
import type { DebugTable } from "../../plan/generated-table.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { StatementUnit } from "../../plan/statement-units.js";
import type { Slots } from "../../plan/table-slots.js";
import type { DebugMarkRow, DebugUnitRow } from "../debug/statement-stops.js";

export interface DebugMarks {
  readonly marks: readonly DebugMarkRow[];
  readonly byPlace: ReadonlyMap<DebugPlace, number>;
  /** The table's unit rows (#3027); a save stands at one only paused at a draw of its unit. */
  readonly units: readonly DebugUnitRow[];
  /** Each unit row's index by its `place`. */
  readonly unitsByPlace: ReadonlyMap<DebugPlace, number>;
  /** The unit each mark and then each unit row starts, `null` where its instruction cannot draw. */
  readonly starts: readonly (StatementUnit | null)[];
  /** The reads of a prepared reference that a method is called on (`receiverKey`). */
  readonly receivers: ReadonlySet<string>;
}

/** A read of temporary `temporary` at the table's place `place`. */
export function receiverKey(place: number, temporary: number): string {
  return `${place} ${temporary}`;
}

/**
 * The marks and unit rows of `debug`, a table's, each with its place, which one row alone may have and none in
 * `main.tease`'s startup, which has no stop; and its receivers. `debugEvents` gives the event rows.
 */
export function debugMarks(
  facts: ProgramFacts,
  temporaries: Slots["temporaries"],
  debug: DebugTable,
): DebugMarks {
  const placeOf = placesByRow(facts);
  const marks: DebugMarkRow[] = [];
  const units: DebugUnitRow[] = [];
  const starts: (StatementUnit | null)[] = [];
  debug.marks.forEach((mark, at) => {
    if (mark.kind === "rounds" && facts.sites[mark.round]!.kind !== "loopStart")
      throw new TypeError(`A generated table's debug.marks[${at}].round names no loop.`);
    for (const { phase, instruction, inside, unit } of stopsOf(mark)) {
      const place = placeOf(`.marks[${at}]`, instruction, inside);
      marks.push({ phase, instruction, span: mark.span, place });
      starts.push(unit === null ? null : { instruction, ...unit });
    }
  });
  debug.units.forEach(({ instruction, unit }, at) => {
    units.push({ instruction, place: placeOf(`.units[${at}]`, instruction, false) });
    starts.push(unit === null ? null : { instruction, ...unit });
  });
  return {
    marks,
    byPlace: new Map(marks.map(({ place }, at) => [place, at])),
    units,
    unitsByPlace: new Map(units.map(({ place }, at) => [place, at])),
    starts,
    receivers: methodReceivers(facts, temporaries, debug.receivers),
  };
}

/**
 * The receivers of `rows`, by the instructions of their places in the order the instructions stand in, each read once
 * and of a prepared reference of its instruction's region.
 */
function methodReceivers(
  { places, regions }: ProgramFacts,
  temporaries: Slots["temporaries"],
  rows: DebugTable["receivers"],
): ReadonlySet<string> {
  const receivers = new Set<string>();
  let last = 0;
  rows.forEach(({ at, temporary }, row) => {
    const refuse = (wanted: string): never => {
      throw new TypeError(`A generated table's debug.receivers[${row}]${wanted}.`);
    };
    const { instruction } = places[at]!;
    if (instruction < last) refuse(" must not be of an instruction before the last one's");
    const found = temporaries.get(temporary);
    if (found?.region !== regions[instruction]! || found.holds !== "preparedReference")
      refuse(".temporary names no prepared reference of its region");
    const key = receiverKey(at, temporary);
    if (receivers.has(key)) refuse(" repeats one before it");
    receivers.add(key);
    last = instruction;
  });
  return receivers;
}

/**
 * Gives the place of a row's instruction, at it or `inside` the loop whose head it starts, and refuses one that has no
 * stop or is given already.
 */
function placesByRow({ files }: ProgramFacts) {
  const main = files[0]!;
  const taken = new Map<DebugPlace, string>();
  return (row: string, instruction: number, inside: boolean): DebugPlace => {
    if (instruction >= main.startInstruction && instruction < main.entryInstruction)
      throw new TypeError(
        `A generated table's debug${row} stands in main.tease's startup, which has no stop.`,
      );
    const place = debugAddress(inside ? insidePosition(instruction) : markPosition(instruction));
    const other = taken.get(place);
    if (other !== undefined)
      throw new TypeError(`A generated table's debug${row} stands where debug${other} does.`);
    taken.set(place, row);
    return place;
  };
}

/** The stops of one of the table's marks: one, or a loop's two, at its entry and at each round. */
function stopsOf(
  mark: DebugTable["marks"][number],
): readonly (Pick<DebugMarkRow, "phase" | "instruction"> & {
  readonly inside: boolean;
  readonly unit: DebugTable["units"][number]["unit"];
})[] {
  const { unit } = mark;
  if (mark.kind === "rounds")
    return [
      { phase: "entry", instruction: mark.entry, inside: false, unit },
      { phase: "round", instruction: mark.round, inside: true, unit: null },
    ];
  const { kind: phase, instruction } = mark;
  return [{ phase, instruction, inside: mark.kind === "test" && mark.inside, unit }];
}
