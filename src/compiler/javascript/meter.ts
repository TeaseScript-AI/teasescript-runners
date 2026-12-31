/**
 * What the counted form tells its host, `m` in `program(rt, m)`: each instruction that runs, by its index in the plan,
 * and the way each condition took. The module keeps no count of its own (ADR 0028 point 2). A throw ends the session's
 * operation, as any throw in one does.
 */
export interface Meter {
  at(instruction: number): void;
  /** `holds`: a `jumpIfFalse`'s true way, or a round of a loop taken. */
  way(instruction: number, holds: boolean): void;
  /**
   * Instruction `instruction` puts `value`, checked, into a variable that held `old`, or `undefined` where the variable
   * begins there: a store, a parameter's binding, or a round of a `for`, which tells its `variable` as 0 and its
   * `valueVariable` as 1. What goes into a global or a part of a value goes through the library's entries.
   */
  write(instruction: number, old: unknown, value: unknown, nth?: number): void;
  /** The value an expression has left where it stands, `look` its number among the program's `looks`. */
  value(look: number, value: unknown): void;
}

/** The names of the calls, which nothing else in a module of the counted form has. */
export const METER_CALLS = [
  "at",
  "way",
  "write",
  "value",
] as const satisfies readonly (keyof Meter)[];
const [AT, WAY, WRITE, VALUE] = METER_CALLS;

/** The count of a run of instruction `index`. */
export function countVisit(index: number): string {
  return `m.${AT}(${index});`;
}

/** The count of the way the condition of instruction `index` took, `holds` its checked value. */
export function countWay(index: number, holds: string): string {
  return `m.${WAY}(${index}, ${holds});`;
}

/** The word that instruction `index` puts `value` into a variable, `old` the code that reads what it holds. */
export function countWrite(index: number, old: string, value: string, nth = 0): string {
  return `m.${WRITE}(${index}, ${old}, ${value}${nth === 0 ? "" : `, ${nth}`});`;
}

/** The word that the expression with number `look` left its value in `code`. */
export function countValue(look: number, code: string): string {
  return `m.${VALUE}(${look}, ${code});`;
}
