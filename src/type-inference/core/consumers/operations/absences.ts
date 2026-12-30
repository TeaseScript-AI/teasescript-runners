import type { PlaceId } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { isMissing, REASON, type Item } from "../../items.js";
import { unsettledItem } from "../kinds.js";
import { quietKinds, unlistedObject } from "../names.js";

// A property that the objects a use reads may lack: a member read's (`projections.ts`), a sort's field (`signatures.ts`).

/** What a value holds at a path below it. */
interface At {
  readonly value: PlaceId;
  readonly rest: readonly string[];
}

/** Why an object may lack a property, and whether `every` one the analysis knows does (ADR 0021 rule 1.4). */
interface Lack {
  readonly item: Item;
  readonly every: boolean;
}

/** What the objects at `owner`, of these kinds, may lack of the property whose value stands at `read`, else `null`. */
export function lacksProperty(
  walk: Consumers,
  owner: At,
  read: At,
  owners: readonly Item[],
  node: FlowNode,
): Lack | null {
  const value = walk.valueItems(read.value, node, read.rest);
  const missing = value.find(isMissing);
  const sources = withoutEmpty(
    walk.run(walk.pass.contract.contractOfValueAt(read.value, read.rest)),
  );
  const quiet = quietKinds(walk, owner.value, owner.rest) ?? [];
  if (missing !== undefined)
    return {
      item: missing,
      every:
        sources.length > 0 &&
        sources.every((item) => item.tag === "unknown" && item.reasons === REASON.missing) &&
        quiet.length > 0 &&
        quiet.every((tag) => tag === "object") &&
        !owners.some((item) => item.guarded === true),
    };
  // (a member read a stop left unsettled is no proof of the property either: its check stands, as a selection's; nor
  // is an unknown one of an object the analysis cannot list, a written or tested `object` included: ADR 1.8, #1436)
  const open =
    value.find(unsettledItem) ??
    (value.some((item) => item.tag === "unknown")
      ? unlistedObject(walk, owner.value, { node, kinds: owners }, owner.rest)
      : null);
  return open === null ? null : { item: open, every: false };
}
