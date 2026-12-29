import { isRecord } from "../../../src/values/records.js";
import { type HeldSave, sessionKey, thinned } from "./thinning.js";

/** What stands in a thinned save's payload row: the save is no longer whole (#3040 comment 81737). */
export interface ThinnedRow {
  readonly ordinal: number;
  readonly kind: "thinned";
  readonly descriptor: number;
}

/** A save held whole, with its payload's row. */
interface Held extends HeldSave {
  readonly payload: number;
}

const stubOf = (save: { readonly payload: number; readonly descriptor: number }): ThinnedRow => ({
  ordinal: save.payload,
  kind: "thinned",
  descriptor: save.descriptor,
});

/** A work figure a save row may carry: a finite number of ms, not negative. */
const isWork = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * The text a recording holds, in UTF-16 units, and its saves still whole, from its rows in order (#3040 comment
 * 94112): those a journal admits, or those a Continue read through its cut. Each save's descriptor moves its session's
 * work position on by its `work`, a stub's too; the payload right after it makes the save one thinning may take. Rows
 * read are external: what it cannot read counts as text only.
 */
export class HeldText {
  #units = 0;
  #saves: Held[] = [];
  readonly #positions = new Map<string, number>();
  // The descriptor of the row before, which its payload may follow.
  #pending: {
    readonly descriptor: number;
    readonly session: string;
    readonly position: number;
    readonly closing: number;
  } | null = null;

  get units(): number {
    return this.#units;
  }

  /** Counts row `row`, whose JSON takes `units`. */
  add(row: unknown, units: number): void {
    this.#units += units;
    const pending = this.#pending;
    this.#pending = null;
    if (!isRecord(row) || typeof row["ordinal"] !== "number") return;
    const { receipt, session, work, closing, descriptor } = row;
    if (
      row["kind"] === "save" &&
      isRecord(receipt) &&
      typeof receipt["connection"] === "string" &&
      typeof session === "string" &&
      isWork(work) &&
      isWork(closing)
    ) {
      const key = sessionKey(receipt["connection"], session);
      const position = (this.#positions.get(key) ?? 0) + work;
      this.#positions.set(key, position);
      this.#pending = { descriptor: row["ordinal"], session: key, position, closing };
    } else if (
      row["kind"] === "savePayload" &&
      pending !== null &&
      pending.descriptor === descriptor
    ) {
      const payload = row["ordinal"];
      const stub = JSON.stringify(stubOf({ payload, descriptor: pending.descriptor })).length;
      this.#saves.push({ ...pending, payload, units: units - stub });
    }
  }

  /**
   * Thins where `row` more units would pass `budget`: to an eighth below it, or, where the saves that may go do not free
   * that much, by what the row needs, or not at all where they do not free even that. Gives the stubs for the payloads
   * dropped and whether the row now fits.
   */
  fit(
    row: number,
    budget: number,
  ): { readonly stubs: readonly ThinnedRow[]; readonly fits: boolean } {
    const over = this.#units + row - budget;
    if (over <= 0) return { stubs: [], fits: true };
    const { drop, freed, held } = thinned(this.#saves, over + budget / 8, over);
    this.#saves = [...held];
    this.#units -= freed;
    return { stubs: drop.map(stubOf), fits: freed >= over };
  }
}
