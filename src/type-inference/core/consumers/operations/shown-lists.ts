import type { PlaceId, SourceSite } from "../../../graph.js";
import type { Consumers } from "../../consumers.js";
import { withoutEmpty } from "../../exact-path.js";
import type { FlowNode } from "../../flow-graph.js";
import { type Item, type ItemTag, REASON } from "../../items.js";
import { tagBits } from "../../narrowing/kind-bits.js";
import { provedParts, provedThroughParts, type ProofParts } from "../../narrowing/proof-query.js";
import { dictListOf } from "../../projection-steps.js";
import type { DiagnosticRule } from "../../result.js";
import { SHOWN, unsettledItem } from "../kinds.js";
import { ownSpan, writtenTermOf } from "../names.js";
import { error } from "../reports/diagnostics.js";
import { consume } from "./operands.js";
import { selection } from "./projections.js";

/**
 * C11's list at `${…}` (V30 §16): an empty literal is an error, else #5112's answer at a
 * literal's element or a held list, less the kinds the read's proof rules out, which plans where only shown ones remain
 * (#5107). A held list's shown kinds beside unshown ones, or an `unproved` program: refused (ruling 62995).
 */
export function shownList(walk: Consumers, value: PlaceId, node: FlowNode, site: SourceSite): void {
  const place = walk.pass.program.ownPlaces[value]?.kind;
  if (place?.kind === "value" && place.node === "listLiteral") {
    const written = walk.admission.literalChildren(value, "element");
    if (written.length === 0)
      error(walk, "operator", ownSpan(walk, value, site), rule("empty"), ["empty"]);
    for (const d of written) {
      if (d.value === undefined) continue;
      const read = readKinds(walk, d.value, node, []);
      // (`null` left aside; the proof asked only where an error is in view)
      const unshown = (tags: readonly ItemTag[]) =>
        tags.some((tag) => tag !== "null" && !shows(tag));
      const proof = unshown(read.tags) ? proofOf(walk, d.value) : NONE;
      const kinds = within(read, proof, () => true);
      const tags = kinds.tags.filter((tag) => tag !== "null");
      const failing = tags.filter((tag) => !shows(tag));
      if (failing.length === 0) consume(walk, d.value, node, d.site, ELEMENT);
      else if (unproved(walk)) error(walk, "operator", d.site, rule("partly"), failing);
      // (no error of this change's own: a declaration may lend an element kinds no stored item holds, ruling 62995)
      else error(walk, "operator", d.site, rule(baseRule(read.tags, read.open)), read.tags);
    }
    return;
  }
  const read = readKinds(walk, value, node, []);
  // (a read that cannot be a list asks no proof; a whole-kind proof rules out a written `list[K]?`'s `null` or its list,
  // as `is not list` does, and tells nothing of the list's elements)
  if (!read.tags.includes("list")) return;
  const proof = proofOf(walk, value);
  const { tags } = within(read, proof, (tag) => LIST_OR_NULL.has(tag));
  if (!tags.includes("list")) return;
  const elements = readKinds(walk, value, node, ["element"]);
  // (a known member that is no list, `null` included, is a way it is shown, one `${…}` cannot show the operand row's
  // refusal; at the operand as written)
  const others = tags.filter((tag) => tag !== "list");
  const failing = elements.tags.filter((tag) => !shows(tag));
  const shown = elements.tags.filter(shows);
  if (failing.length === 0) {
    if (walk.valueItems(value, node, []).some((item) => item.tag === "list"))
      consume(walk, value, node, site, { ...ELEMENT, rest: ["element"] });
  } else if (unproved(walk)) error(walk, "operator", site, rule("partly"), failing);
  else if (inPlay([read, elements])) {
    const base = [...read.tags.filter((tag) => tag !== "list"), ...elements.tags];
    error(walk, "operator", site, rule(baseRule(base, read.open || elements.open)), failing);
  } else if (
    others.length === 0 &&
    shown.length === 0 &&
    !read.open &&
    !elements.open &&
    decided(walk, value, [read, elements])
  )
    error(walk, "operator", site, rule("unshown"), failing);
  // (a held list's shown kinds beside them: its element kinds may be lent by a declaration no stored item holds)
  else error(walk, "operator", site, rule("partly"), failing);
  selection(walk, value, node, site, "${...}");
}

/** An element's check at `${…}` where it holds no kind `${…}` cannot show: an unknown's, which the run makes. */
const ELEMENT = {
  need: new Set(SHOWN),
  against: SHOWN,
  what: "an element in ${...}",
  rule: { rule: "shown", element: true, property: null, elements: [] },
} as const;

const rule = (list: "empty" | "unshown" | "partly"): DiagnosticRule => ({
  rule: "shown",
  element: true,
  property: null,
  elements: [],
  list,
});

const shows = (tag: ItemTag): boolean => SHOWN.some((shown) => shown === tag);

const LIST_OR_NULL: ReadonlySet<ItemTag> = new Set(["list", "null"]);
const NONE: ProofParts = { kind: "none" };

/** The kinds at a read, as `readKinds` gives them. */
type Kinds = ReturnType<typeof readKinds>;

/**
 * The read's own proof (ADR 0021 rules 4, 5): its parts that hold (`provedParts`), else the store that reaches it
 * alone (`provedThroughParts`); unread where the query cannot read the path. A guard mark at a read
 * the query cannot name (a computed index) gives no part; its guarded item puts a test in play (`inPlay`).
 */
function proofOf(walk: Consumers, value: PlaceId): ProofParts {
  const { values } = walk.pass;
  const at = values.provedRead(value);
  if (at === null) return NONE;
  const own = walk.solve(provedParts(walk.pass, at, []));
  return own.kind === "none" ? walk.solve(provedThroughParts(walk.pass, at, [], false)) : own;
}

/** `kinds` less those of `applies` a held proof rules out. */
function within(kinds: Kinds, proof: ProofParts, applies: (tag: ItemTag) => boolean): Kinds {
  if (proof.kind !== "held") return kinds;
  const { allowed } = proof;
  return {
    ...kinds,
    tags: kinds.tags.filter((tag) => !applies(tag) || (allowed & tagBits(tag)) !== 0),
  };
}

/**
 * Whether an item at a level judged is restored under a test (ruling 61976), as a guard mark does without a narrowing
 * definition. A read's own proof finds a part only in an `unproved` program, which refuses first.
 */
function inPlay(levels: readonly Kinds[]): boolean {
  return levels.some((level) => level.guarded);
}

/**
 * The stack's base answer (#5112) to kinds `${…}` cannot show: only such kinds, TSV042; else refused by name.
 */
const baseRule = (tags: readonly ItemTag[], open: boolean): "unshown" | "partly" =>
  !open && tags.every((tag) => !shows(tag)) ? "unshown" : "partly";

/**
 * Whether the program, its files together, makes a type or null test: a narrowing definition or a `while`'s falsity.
 * Its effect may reach a list read where C11 does not follow it (a kind it cannot remove whole, a copy, a fallback's
 * contract, an arm a subject cannot take), so C11 then withholds its errors of element kinds `${…}` cannot show, which
 * the route refuses; an empty literal keeps TSV042 (rulings 62322, 62556, #5140).
 */
function unproved(walk: Consumers): boolean {
  const { guards } = walk.pass;
  return !guards.testless && guards.narrowing.all.length > 0;
}

/**
 * Whether a read's kinds are decided at each level an error rests on (#5107, report 61473): each its own items' or
 * supplied by an independently decided written type (`supplied`).
 */
function decided(walk: Consumers, value: PlaceId, levels: readonly Kinds[]): boolean {
  return levels.every((level) => !level.borrowed) || supplied(walk, value, false);
}

/**
 * Whether the kinds a read's contract gives are decided by its supplier: a read of a binding, parameter or result with a
 * written type, or of a step of one; a dict's view by its receiver; a binding by the value its one reaching store
 * brings, itself decided (`sourced`). Else the contract is reconstructed from a producer whose proof C11 cannot read (a
 * temporary, a fallback, a copy), and decides nothing.
 */
function supplied(walk: Consumers, value: PlaceId, stored: boolean): boolean {
  const { program } = walk.pass;
  let read = value;
  // (up through a dict's `keys` or `values` view, a new list of its receiver's entries each read; under the base
  // dispatch also an object's own `keys` or `values`)
  for (
    let view = program.projOf.get(read);
    view !== undefined && dictListOf(view.step) !== undefined;
    view = program.projOf.get(read)
  )
    read = view.owner;
  const projection = program.projOf.get(read);
  const written = writtenTermOf(walk, read) !== null;
  // (one store hop with `sourced`: a stored source asks for no further store; a chain of views is the loop above)
  if (stored || projection !== undefined || !program.occurrenceOf.has(read)) return written;
  return sourced(walk, read, written);
}

/**
 * A binding's read by the store that reaches it alone: its value external data checked as it enters, of known kinds at
 * its root and its elements, or itself supplied; a written binding no store reaches alone keeps its written type; an
 * unreadable path decides nothing.
 */
function sourced(walk: Consumers, value: PlaceId, written: boolean): boolean {
  const { program, guards, contract } = walk.pass;
  const read = program.occNode.get(value) ?? null;
  const name = program.nameNode(value);
  const path = name === null ? null : guards.narrowing.pathAt(name, []);
  if (read === null || path === null) return false;
  const store = walk.solve(guards.narrowings(walk.pass).events.reachingStore(path, read));
  if (store === null || store.word !== null || store.def.value === undefined) return written;
  const source = store.def.value;
  const known = (rest: readonly string[]) =>
    !walk.valueItems(source, store.def.node, rest).some((item) => item.tag === "unknown");
  return (
    contract.ingressOf(source) === source ||
    (known([]) && known(["element"])) ||
    supplied(walk, source, true)
  );
}

/**
 * The kinds at a read, `rest` below it: its known items', and its contract's (a written type) below the read, or at it
 * for an unknown, so a read is typed by its value and a list's elements by their written type; `open`, an
 * unknown with no contract naming kinds, or a stop left one unsettled; `borrowed` where an unknown or a kind its items
 * lack comes from the contract; `guarded`, an item restored under a test (of its path, another or a copied source).
 */
function readKinds(walk: Consumers, value: PlaceId, node: FlowNode, rest: readonly string[]) {
  const items = withoutEmpty(walk.valueItems(value, node, rest));
  // (a stop's budget mark, on an unknown or on a fallback's named item)
  let open = items.some(stopped);
  const own = new Set<ItemTag>();
  for (const item of items) if (item.tag !== "unknown") own.add(item.tag);
  const contract = withoutEmpty(walk.run(walk.pass.contract.contractOfValueAt(value, rest)));
  const named =
    contract.length > 0 && !contract.some((item) => item.tag === "unknown" || unsettledItem(item));
  const unknown = items.some((item) => item.tag === "unknown");
  // (the contract's kinds first, in the written order today's sentence names them in)
  const tags = new Set<ItemTag>();
  if (named && (rest.length > 0 || unknown)) for (const item of contract) tags.add(item.tag);
  else if (unknown) open = true;
  for (const tag of own) tags.add(tag);
  if (contract.some(stopped)) open = true;
  return {
    tags: [...tags],
    open,
    borrowed: unknown || tags.size > own.size,
    guarded: items.some((item) => item.guarded === true),
  } as const;
}

const stopped = (item: Item): boolean => (item.reasons & REASON.budget) !== 0;
