import type { Debit, WorkLedger } from "../budget.js";

/**
 * The compile's ledger as a region's parent (`WorkLedger`'s `debit`): each unit a region charges charged there as
 * `regionWork`, the first stop that raises kept, so `rethrow` and every later debit raise it (that debit's units carried,
 * never charged); finishing work carried, raising nothing. Called once per regional charge: outside the charging lint's
 * modules, whose entry charge would count each unit twice.
 */
export function regionalDebit(work: WorkLedger): {
  readonly debit: Debit;
  readonly rethrow: () => void;
} {
  let stop: unknown = null;
  const rethrow = (): void => {
    if (stop !== null) throw stop;
  };
  const debit = (units: number, finishing = false): void => {
    if (finishing) {
      work.carry(units);
      return;
    }
    if (stop !== null) {
      work.carry(units);
      throw stop;
    }
    try {
      work.charge("regionWork", units);
    } catch (error) {
      stop = error;
      throw error;
    }
  };
  return { debit, rethrow };
}
