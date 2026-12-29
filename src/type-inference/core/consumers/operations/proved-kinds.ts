// The kinds an operator's operand can have where the code that produces it proves them (#4455): the closed list of
// forms whose kinds, where no row of the operator takes any of them on that side, prove the compile error of V30 §13
// and ADR 0021 rule 1.8 from that operand alone.
import type { PlaceId } from "../../../graph.js";
import { isConstantAt } from "../../constant-at.js";
import type { Consumers } from "../../consumers.js";
import { termAt, typeTags } from "../../contract.js";
import { writtenOf } from "../../contract/terms.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import type { Item, ItemTag } from "../../items.js";
import { getProof } from "../../values.js";

/** An item whose kind the code that produces it settles: not a call's actual's, a guard's or a failed test's. */
const settles = (item: Item): boolean =>
  item.tag !== "unknown" &&
  item.tag !== "empty" &&
  item.untypedParameter !== true &&
  item.guarded !== true &&
  item.tested !== true;

/** The literals that give their own kind whatever their parts hold, as a constant (`isConstantAt`) gives its own. */
const BUILT: ReadonlySet<string> = new Set([
  "stringLiteral",
  "listLiteral",
  "setLiteral",
  "dictLiteral",
  "objectLiteral",
]);

/**
 * The kinds an operand's form proves (#4455), else `null`: a literal, a read of a variable or parameter, a property or
 * element read, each with definite, settled items; a read of a place with a written type in code a run reaches, every
 * kind the type spells; a `get` that may give its default, its elements' kinds (definite, or as a read receiver's
 * written type spells them in code a run reaches) and its default's, the default of one of the other forms.
 */
// DEPTH: two calls: a `get`'s default is read with `nested`, which reads no further `get`
export function provedKinds(
  walk: Consumers,
  value: PlaceId,
  items: readonly Item[],
  node: FlowNode,
  nested = false,
): readonly ItemTag[] | null {
  const { program } = walk.pass;
  program.work.charge("operatorSteps", 1 + items.length);
  if (items.length === 0 || !items.every(settles)) return null;
  const place = program.ownPlaces[value]?.kind;
  const form =
    place?.kind === "value" || place?.kind === "target" ? `${place.kind} ${place.node}` : null;
  const definite = items.every((item) => item.cert === "def");
  // (a property or element that holds null is a nullable read, whose own rule asks for its check at the read)
  if (
    (form === "target propertyAccessExpression" || form === "target indexExpression") &&
    items.some((item) => item.tag === "null")
  )
    return null;
  if (
    definite &&
    form !== null &&
    (form === "value identifier" ||
      form === "target propertyAccessExpression" ||
      form === "target indexExpression" ||
      (place?.kind === "value" && (BUILT.has(place.node) || isConstantAt(program, value))))
  )
    return items.map((item) => item.tag);
  if (form === "value identifier")
    return program.live(node) ? writtenKinds(walk, value, [], items) : null;
  const c = program.opOf.get(value);
  const at = c === undefined ? null : program.exprAt(c.site);
  if (nested || c?.kind !== "get" || at === null) return null;
  const { fallbackAt, reached } = getProof(program, c, at);
  if (!reached || fallbackAt === null) return null;
  const elements = withoutEmpty(walk.valueItems(c.receiver, at, ["element"]));
  program.work.charge("operatorSteps", elements.length);
  // (the receiver's elements as their items settle them, or as a written type of a read receiver spells them)
  const receiver = program.ownPlaces[c.receiver]?.kind;
  const selected = !elements.every(settles)
    ? null
    : elements.every((item) => item.cert === "def")
      ? elements.map((item) => item.tag)
      : receiver?.kind === "value" && receiver.node === "identifier" && program.live(at)
        ? writtenKinds(walk, c.receiver, ["element"], elements)
        : null;
  const fallback = provedKinds(
    walk,
    c.fallback,
    withoutEmpty(walk.valueItems(c.fallback, fallbackAt, [])),
    fallbackAt,
    true,
  );
  return fallback !== null && selected !== null ? [...selected, ...fallback] : null;
}

/**
 * The kinds a read's written type spells at `steps` below the read place (its variable's or parameter's), where the
 * items read there are among them; `null` where it has none, or spells an unknown.
 */
function writtenKinds(
  walk: Consumers,
  value: PlaceId,
  steps: readonly string[],
  items: readonly Item[],
): readonly ItemTag[] | null {
  const { program } = walk.pass;
  const binding = program.occurrenceOf.get(value);
  const written = binding === undefined ? null : writtenOf(program.place(binding).kind);
  const term = written === null ? null : termAt(written, steps);
  const kinds = term === null ? [] : typeTags(term);
  program.work.charge("operatorSteps", kinds.length);
  return kinds.length > 0 &&
    !kinds.includes("unknown") &&
    items.every((item) => kinds.includes(item.tag))
    ? kinds
    : null;
}
