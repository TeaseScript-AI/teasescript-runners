import type { PlaceId } from "../../graph.js";
import type { Admission } from "../admission.js";
import { withoutEmpty } from "../exact-path.js";
import { fallbackSelection, getProof } from "../values.js";
import { methodCategory } from "../method-categories.js";
import type { Via } from "./model.js";
import type { Reads } from "../inherited/reads.js";

// The rules a decider reads of one operation and one value, shared by the stop scan (`scan.ts`) and the carriers'
// transfers (`transfers/`): whether an operation gives an operand, whether a value runs, what snapshot it reads.

/**
 * Whether one operation gives the operand the walk took (`chosen`'s rule for a link), or `surely` gives it; its value
 * read a read (`Read`, #1072).
 */
export function* chooses(
  admission: Admission,
  level: Pick<Via, "value" | "node" | "operand">,
  surely: boolean,
): Reads<boolean> {
  const { program, values } = admission.pass;
  const c = program.opOf.get(level.value);
  const at = c === undefined ? level.node : (program.exprAt(c.site) ?? level.node);
  if (c?.kind === "fallback") {
    const { left: value, fallback: absent } = fallbackSelection(
      yield* admission.runRead(() => values.valueItems(c.left, at, [])),
    );
    if (level.operand === c.left) return value && !(surely && absent);
    return level.operand !== c.right || (absent && !(surely && value));
  }
  // (a removal surely gives the element it removes, or fails, #4615: a list's `removeAt`, `removeFirst` and
  // `removeLast`, and a dict's `remove(key)` where the receiver is only a dict, a list's or a set's `remove(value)`
  // giving `null`)
  if (
    c?.kind === "operation" &&
    c.contract.family === "method" &&
    c.receiver !== null &&
    level.operand === c.receiver
  ) {
    const gives = methodCategory(c.contract.name)?.gives;
    if (gives?.kind === "removed") {
      if (gives.fromList === "element") return true;
      const receiver = withoutEmpty(
        yield* admission.runRead(() => values.valueItems(c.receiver!, at, [])),
      );
      if (receiver.length > 0 && receiver.every((item) => item.tag === "dict")) return true;
    }
  }
  if (c?.kind !== "get") return !surely;
  const { reached, only } = getProof(program, c, at);
  if (level.operand === c.receiver) return surely ? !reached : !only;
  return level.operand !== c.fallback || (surely ? only : reached);
}

/** Whether a value's own expression is live: its flow node is (an operand no operation selects is not), or it has none. */
export function liveValue(admission: Admission, value: PlaceId): boolean {
  const { program } = admission.pass;
  const site = program.ownPlaces[value]?.site ?? null;
  const node = site === null ? null : program.exprAt(site);
  return node === null || program.live(node);
}

/** The snapshot a value reads (`Contract.readSnapshot`), or a call's by its identity; `null` for any other. */
export function snapshotOf(admission: Admission, value: PlaceId): string | null {
  const { contract } = admission.pass;
  return (
    contract.readSnapshot(value) ??
    (contract.resultKey(value) === null ? null : `c${contract.identityOf(value).id}`)
  );
}
