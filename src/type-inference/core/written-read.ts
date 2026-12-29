// A variable's written type at a read the exact path answers (#4452): the one rule, as closed rows, for when such a read
// answers with the variable's written kind and not with the answer of the value stored into it. V30 §12: a variable
// keeps its declared type, and every store into it is checked against that type, so each value it holds is of that kind.
import type { StoreKind, TypeTerm } from "../graph.js";
import type { ValueKind } from "../../values/value-kinds.js";
import type { CorePass } from "./answers.js";
import { keyStepsIn, type CanonicalKey } from "./contract/key-ids.js";
import { typeKinds } from "./contract/terms.js";
import { keyPlace, type Definition } from "./definitions.js";
import type { FlowNode } from "./flow-graph.js";
import {
  firstContext,
  ownContext,
  REASON,
  type ContextWord,
  type Item,
  type ItemTag,
} from "./items.js";
import { retainedModule } from "./retained/retained.js";
import type { Work } from "./solver.js";

/**
 * The stores into a variable's own root, a global's start value among them (`StoreKind`'s others store below it, or
 * into a parameter or a loop's variable).
 */
const STORES: ReadonlySet<string> = new Set<StoreKind>(["initializer", "assignment", "compound"]);

/** The variables the rule reads: a `let` or a `global` (a binding's other forms are a parameter's, a loop's, a host's). */
const DECLARED: ReadonlySet<string> = new Set(["let", "global"]);

/** The written terms of one kind (a union, an optional among them, `never`, `dynamic`, `restricted` and `ref` are not). */
const ONE_KIND: ReadonlySet<TypeTerm["kind"]> = new Set(["atom", "list", "set", "dict", "object"]);

/**
 * The atoms the rule admits, every value kind decided by name: `number` keeps the stored value's answer, which may be
 * the narrower `integer` (#4397's scope); a kind outside this record, as a later one, is not admitted until a row
 * decides it.
 */
const ATOMS: Readonly<Record<ValueKind, boolean>> = {
  integer: true,
  number: false,
  string: true,
  boolean: true,
  duration: true,
  calendarDuration: true,
  angle: true,
  date: true,
  time: true,
  datetime: true,
  absoluteDateTime: true,
  script: true,
  regex: true,
  range: true,
  list: true,
  set: true,
  dict: true,
  object: true,
  speaker: true,
  timer: true,
  media: true,
  camera: true,
  permanentButton: true,
  messageHandle: true,
  null: true,
};

/** Reasons of outside data alone (`REASON`'s `external` and `opaque`): such a value's store owes its check. */
const OUTSIDE = REASON.external | REASON.opaque;

/** The one kind of a written term the rule admits, or `null`. */
function writtenKind(term: TypeTerm): ItemTag | null {
  if (!ONE_KIND.has(term.kind)) return null;
  if (term.kind === "atom" && ATOMS[term.name] !== true) return null;
  return typeKinds(term)[0] ?? null;
}

/**
 * Each written union's kinds (`writtenUnion`), made at its first read: once per written type, not at each read (#5869).
 */
const UNIONS = retainedModule<TypeTerm, readonly ItemTag[] | null>(
  "written-read.UNIONS",
  "weakMap",
);

/**
 * A written union of one-kind terms (`number?`, `string | integer`): its kinds, `number` among them, which a read
 * answers only where each stored item is outside data or an untyped parameter's value, whatever its kind, each
 * checked by its store (`writtenUnionRead`); else `null`.
 */
function writtenUnion(term: TypeTerm & { readonly kind: "union" }): readonly ItemTag[] | null {
  let kinds = UNIONS().get(term);
  if (kinds === undefined) {
    kinds = term.members.every(
      (member) =>
        ONE_KIND.has(member.kind) &&
        (member.kind !== "atom" || ATOMS[member.name] === true || member.name === "number"),
    )
      ? typeKinds(term)
      : null;
    UNIONS().set(term, kinds);
  }
  return kinds;
}

/**
 * A stored value's item against the written kind: `fits` (that kind, definite, from no parameter without a written
 * type), `checked` (its store is checked: a parameter's value, whose check the store keeps; outside data, which the
 * store's warning or boundary checks; another kind, an error or a warning with its check), or `null`.
 */
function classOf(item: Item, kind: ItemTag): "fits" | "checked" | null {
  if (item.untypedParameter === true) return "checked";
  if (item.tag === kind && item.cert === "def") return "fits";
  if (
    item.reasons !== 0 &&
    (item.reasons & ~OUTSIDE) === 0 &&
    (item.tag === "unknown" || item.tag === kind)
  )
    return "checked";
  return item.tag !== "unknown" && item.tag !== kind ? "checked" : null;
}

/**
 * The answer of a read of `key` the exact path answers by `d` at `rest`, where the rule's rows hold: the variable's
 * contract, the answer a join gives it, when that is one definite unguarded item of the written kind; else `null`, and
 * the read keeps `items`, the stored value's answer.
 */
export function* writtenRead(
  pass: CorePass,
  key: CanonicalKey,
  d: Definition,
  rest: readonly string[],
  items: readonly Item[],
  node: FlowNode,
): Work<readonly Item[] | null> {
  const { program, contract } = pass;
  if (d.kind !== "whole" || !STORES.has(d.how) || d.path.length > 0 || rest.length > 0) return null;
  const place = program.place(keyPlace(key)).kind;
  if (place.kind !== "binding" || !DECLARED.has(place.declared) || place.written === null)
    return null;
  if (keyStepsIn(contract, key).length > 0) return null;
  const kind = writtenKind(place.written);
  if (kind === null) return null;
  program.work.charge("mergeItems", items.length);
  let checked = false;
  let word: ContextWord | null = null;
  for (const item of items) {
    if (item.tag === "empty") continue;
    const found = classOf(item, kind);
    if (found === null) return null;
    if (found === "checked") checked = true;
    word = firstContext(word, ownContext(item));
  }
  if (!checked) return null;
  const read = yield* contract.contractRead(key, node, word ?? "unknown");
  const only = read.length === 1 ? read[0]! : null;
  return only !== null && only.tag === kind && only.cert === "def" && only.guarded !== true
    ? read
    : null;
}

/**
 * As `writtenRead`, of a variable with a written union (`writtenUnion`) whose stored values are each checked by their
 * store (outside data, a parameter's value): its contract's unguarded items, all of the union's kinds; else `null`. A
 * side answer, which changes no item: only an operand's kind decision asks for it (`Answers.writtenUnionAt`, ruling
 * 81796 on #5869).
 */
export function* writtenUnionRead(
  pass: CorePass,
  key: CanonicalKey,
  d: Definition,
  rest: readonly string[],
  items: readonly Item[],
  node: FlowNode,
): Work<readonly Item[] | null> {
  const { program, contract } = pass;
  if (d.kind !== "whole" || !STORES.has(d.how) || d.path.length > 0 || rest.length > 0) return null;
  const place = program.place(keyPlace(key)).kind;
  if (place.kind !== "binding" || !DECLARED.has(place.declared) || place.written?.kind !== "union")
    return null;
  if (keyStepsIn(contract, key).length > 0) return null;
  program.work.charge("mergeItems", items.length);
  let word: ContextWord | null = null;
  for (const item of items) {
    if (item.tag === "empty") continue;
    // (only outside data or a parameter's value, each checked by its store: a stored kind keeps its own answer)
    const checked =
      item.untypedParameter === true ||
      (item.tag === "unknown" && item.reasons !== 0 && (item.reasons & ~OUTSIDE) === 0);
    if (!checked) return null;
    word = firstContext(word, ownContext(item));
  }
  const union = writtenUnion(place.written);
  if (union === null) return null;
  const read = yield* contract.contractRead(key, node, word ?? "unknown");
  return read.length > 0 && read.every((item) => union.includes(item.tag) && item.guarded !== true)
    ? read
    : null;
}
