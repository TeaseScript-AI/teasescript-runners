import type { Statement } from "../../../ast.js";
import type { CorePass } from "../answers.js";
import type { WorkLedger } from "../budget.js";
import { each, some } from "../charged-iteration.js";
import type { FlowNode, NamingNode } from "../flow-graph.js";
import type { ContextWord } from "../items.js";
import type { Work } from "../solver.js";
import { EVERY, tagBits, type Allowed } from "./kind-bits.js";
import { peel, readsElement, selectionStoreKeys, type Narrowing } from "./narrowings.js";
import { NarrowingProofs } from "./proofs.js";

/**
 * #4545: the scalar literals whose own kinds a store that reaches a read alone gives it (`provedThrough`), a
 * text without an interpolation only (`storesInterpolation`).
 */
const SCALAR_LITERALS: ReadonlySet<string> = new Set([
  "numberLiteral",
  "stringLiteral",
  "booleanLiteral",
  "nullLiteral",
]);

/**
 * #4545: whether a `let`'s or an assignment's value, its parentheses aside, is a text with an interpolation, which runs
 * code as it is stored (`provedThrough`); a statement of another kind counts as one.
 */
function storesInterpolation(statement: Statement | undefined, work: WorkLedger): boolean {
  work.charge("eventSteps");
  const stored =
    statement?.kind === "letStatement"
      ? statement.initializer
      : statement?.kind === "assignmentStatement"
        ? statement.value
        : null;
  if (stored === null) return true;
  const text = peel(stored, work);
  if (text.kind !== "stringLiteral") return false;
  return some(work, "eventSteps", text.parts, (part) => part.kind !== "stringText");
}

/** A proof query's answer with its status (`provedParts`): unreadable, no part holding, or held parts. */
export type ProofParts =
  | { readonly kind: "unread" }
  | { readonly kind: "none" }
  | { readonly kind: "held"; readonly allowed: Allowed };
const UNREAD: ProofParts = { kind: "unread" };
const NO_PART: ProofParts = { kind: "none" };

/**
 * #4545: where no part of a read's own proof holds (`provedAllowed`), the kinds of the value that the whole store of
 * its exact location reaching it alone stores (`NarrowingEvents.reachingStore`), where evaluating that value runs no
 * code: a scalar literal's kinds, or a tested binding's read proved where the store copies it. Only `provedFits`
 * asks, telling whether the place's contract kinds hold a `number` (`number`).
 */
export function* provedThrough(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
  number: boolean,
): Work<Allowed | null> {
  pass.program.work.charge("eventSteps");
  const parts = yield* provedThroughParts(pass, read, rest, number);
  return parts.kind === "held" ? parts.allowed : null;
}

/** `provedThrough` with the status of its answer (`ProofParts`): `unread` where it cannot read the path. */
export function* provedThroughParts(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
  number: boolean,
): Work<ProofParts> {
  pass.program.work.charge("eventSteps");
  const { program, guards, lists } = pass;
  const index = guards.narrowing;
  const path = index.pathAt(read, rest);
  if (
    path === null ||
    some(program.work, "eventSteps", path.steps, (step) => step.kind === "element")
  )
    return UNREAD;
  for (const key of each(program.work, "eventSteps", selectionStoreKeys(path, program.work)))
    if (lists.eventList(key).length > 0) return UNREAD;
  const at = program.flow.usedAt(read);
  const store = yield* guards.narrowings(pass).events.reachingStore(path, at);
  if (store === null || store.word !== null) return NO_PART;
  const d = store.def;
  // (a place a `number` decides keeps it: an assignment never narrows a `number` to `integer`, V30 §13. Only a `let`
  // without a written type that is its binding's one store takes its start value's type, V30 §12: the copied read's.
  // Its stores are every definition the index holds of its key, wherever it stands, the flow reaching it or not)
  if (number) {
    const root = program.ownPlaces[path.root]?.kind;
    const { key } = index.dependenciesOf(path);
    const { definitions } = pass;
    const stores =
      (definitions.byKey.get(key)?.length ?? 0) + (definitions.loopAdds.get(key)?.length ?? 0);
    if (
      d.node.statement?.kind !== "letStatement" ||
      root?.kind !== "binding" ||
      root.written !== null ||
      stores !== 1
    )
      return NO_PART;
  }
  const value = d.value!;
  const kind = program.ownPlaces[value]?.kind;
  // (the store applies at the target's selectors as read before its value, V30 §5, and `reachingStore` judges the way
  // from the store on: a value that runs code could move them in between, so it keeps the base's answer, ruling
  // 47631. A copied read runs none: `provedAllowed` takes only a stable path, a binding with properties and literal
  // or variable selectors)
  if (kind?.kind === "value" && SCALAR_LITERALS.has(kind.node)) {
    if (storesInterpolation(d.node.statement, program.work)) return NO_PART;
    let bits = 0;
    const items = yield* pass.values.valueItems(value, d.node, []);
    for (const item of each(program.work, "eventSteps", items)) bits |= tagBits(item.tag);
    return bits === 0 ? NO_PART : { kind: "held", allowed: bits };
  }
  const binding = pass.values.stableBinding(value);
  const source = pass.values.provedRead(value);
  if (source === null || binding === null || !guards.narrowing.tests(binding)) return NO_PART;
  return yield* provedParts(pass, source, []);
}

/**
 * #4440: the kinds the proof query allows a read's value (`provedRead`, `rest` below it): the parts that hold at the
 * read (`NarrowingProofs.partsAt`, `holds`, no store preserving) conjoined; `null` where none holds or a step reads an
 * element no step names (a computed index, `.random`), or where a live store outside block code writes a
 * selection-named step as a property (`o.last = …`), which no event of the path's key holds (`provedFits`, #4960).
 */
export function* provedAllowed(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
): Work<Allowed | null> {
  pass.program.work.charge("eventSteps");
  const parts = yield* provedParts(pass, read, rest);
  return parts.kind === "held" ? parts.allowed : null;
}

/**
 * #5107: `provedAllowed` with the status of its parts: `unread` where it cannot read the path, `none` where no part
 * holds, else their conjoined mask. The parts are those at `read`, the node naming the read, each checked where it must
 * hold, `at`: where the read is used, or for a typed call's default its call's snapshot (`validity`, #7239).
 */
export function* provedParts(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
  at: FlowNode = pass.program.flow.usedAt(read),
): Work<ProofParts> {
  pass.program.work.charge("eventSteps");
  const { program, guards, lists } = pass;
  const index = guards.narrowing;
  const path = index.pathAt(read, rest);
  if (
    path === null ||
    some(program.work, "eventSteps", path.steps, (step) => step.kind === "element")
  )
    return UNREAD;
  for (const key of each(program.work, "eventSteps", selectionStoreKeys(path, program.work)))
    if (lists.eventList(key).length > 0) return UNREAD;
  return yield* heldParts(pass, read, rest, at, false);
}

/** The parts of a read's proof that hold at `at` (`provedParts`), and with `lost` those that may (`mayHold`). */
function* heldParts(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
  at: FlowNode,
  lost: boolean,
): Work<ProofParts> {
  pass.program.work.charge("eventSteps");
  const { program, guards } = pass;
  const index = guards.narrowing;
  const proofs = NarrowingProofs.of(index);
  const events = guards.narrowings(pass).events;
  let allowed = EVERY;
  let held = false;
  for (const g of each(program.work, "eventSteps", proofs.partsAt(read, rest))) {
    const word = yield* events.holds(g, at, null);
    if (word !== null && !(lost && mayHold(g, word, program.work))) continue;
    allowed &= proofs.allows(g);
    held = true;
  }
  return held ? { kind: "held", allowed } : NO_PART;
}

/**
 * Whether a test that `holds` fails may hold all the same: one that only a timer, button or media block may undo (its
 * word `handler`, #2506); one of an element of a list, a set or an object, which a store at another index or key fails
 * too, and a join's proof, which an earlier test's part fails though a later one suffices (#7993).
 */
function mayHold(g: Narrowing, word: ContextWord, work: WorkLedger): boolean {
  work.charge("eventSteps");
  return (
    word === "handler" ||
    g.meets !== undefined ||
    some(work, "eventSteps", g.path.steps, (step) => readsElement(step, work))
  );
}

/**
 * #5754: the kinds that the tests covering a read (`rest` below it, a list's elements too) allow, a lost one that may
 * hold included (`mayHold`); `null` where none covers it.
 */
export function* testedKinds(
  pass: CorePass,
  read: NamingNode,
  rest: readonly string[],
): Work<Allowed | null> {
  pass.program.work.charge("eventSteps");
  const parts = yield* heldParts(pass, read, rest, pass.program.flow.usedAt(read), true);
  return parts.kind === "held" ? parts.allowed : null;
}
