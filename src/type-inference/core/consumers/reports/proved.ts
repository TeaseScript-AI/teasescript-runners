import { VALUE_KINDS } from "../../../../values/value-kinds.js";
import type { PlaceId } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import type { ItemTag } from "../../items.js";
import { KINDS, kindBits, NULL, tagBits, type Allowed } from "../../narrowing/kind-bits.js";
import { provedAllowed, provedThrough } from "../../narrowing/proof-query.js";
import { withoutEmpty } from "../../exact-path.js";

/** The kinds a value the proof query proves may be, for a discharge: the scalars and `null`. */
const DISCHARGEABLE: Allowed = KINDS.reduce(
  (bits, kind) =>
    VALUE_KINDS[kind].type === "scalar" || kind === "null" ? bits | kindBits(kind) : bits,
  0,
);

/**
 * #4440, V30 §13: whether the proof query proves the value a use reads at `value` (`rest` below it) fits `need`
 * (`nullable`: `null` too): the parts that hold (`provedAllowed`), else the store reaching the read alone
 * (#4545, `provedThrough`), allow some kind, each a scalar or `null` the use takes, for a read `provedRead` admits.
 * A yes discharges that use's own kind warning, check or error alone.
 */
export function provedFits(
  walk: Consumers,
  value: PlaceId,
  rest: readonly string[],
  need: readonly ItemTag[],
  nullable = false,
): boolean {
  const read = walk.pass.values.provedRead(value);
  if (read === null) return false;
  let allowed = walk.solve(provedAllowed(walk.pass, read, rest));
  // (#4545: else the store that reaches the read alone, told whether the place's contract kinds hold a `number`)
  if (allowed === null) {
    const number = withoutEmpty(walk.run(walk.pass.contract.contractOfValueAt(value, rest))).some(
      (item) => item.tag === "number",
    );
    allowed = walk.solve(provedThrough(walk.pass, read, rest, number));
  }
  if (allowed === null || allowed === 0 || (allowed & ~DISCHARGEABLE) !== 0) return false;
  let takes = nullable ? NULL : 0;
  for (const tag of need) takes |= tagBits(tag);
  return (allowed & ~takes) === 0;
}
