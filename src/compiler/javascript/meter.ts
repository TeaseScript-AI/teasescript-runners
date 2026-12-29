/**
 * What the counted form tells its host, `m` in `program(rt, m)`: each instruction that runs, by its index in the plan,
 * and the way each condition took. The module keeps no count of its own (ADR 0028 point 2). A throw ends the session's
 * operation, as any throw in one does.
 */
export interface Meter {
  at(instruction: number): void;
  /** `holds`: a `jumpIfFalse`'s true way, or a round of a loop taken. */
  way(instruction: number, holds: boolean): void;
}

const [AT, WAY]: readonly [keyof Meter, keyof Meter] = ["at", "way"];

/** The count of a run of instruction `index`. */
export function countVisit(index: number): string {
  return `m.${AT}(${index});`;
}

/** The count of the way the condition of instruction `index` took, `holds` its checked value. */
export function countWay(index: number, holds: string): string {
  return `m.${WAY}(${index}, ${holds});`;
}
