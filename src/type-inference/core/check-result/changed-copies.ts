import type {
  Expression,
  IndexExpression,
  PropertyAccessExpression,
  Statement,
} from "../../../ast.js";
import { changedCopyMessage, computedCopyMessage } from "../../../changed-copy-messages.js";
import { changesEntries } from "../../../dict-operations.js";
import { hasListMethod, listMethod } from "../../../list-methods.js";
import { rootName } from "../../../operation-checks.js";
import { hasIdentity } from "../../../values/value-kinds.js";
import { changesCollection } from "../../collector.js";
import type { PlaceId, SourceSite } from "../../graph.js";
import type { Answers } from "../answers.js";
import { withoutEmpty } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { REASON, type Item } from "../items.js";
import { diagnosticSites } from "./diagnostic-sites.js";
import { type SliceIndex, unwrap } from "./slice-index.js";

/** TSV067's errors, each with today's sentence, and the changes the candidate route refuses (`outsideAnswers`). */
export interface ChangedCopies {
  readonly errors: readonly {
    readonly at: Expression;
    readonly site: SourceSite;
    readonly message: string;
  }[];
  /**
   * In source order: a change lost only if an unknown of the program's own on the way is a plain value, and one of a
   * value that can only be null where the analysis gives no compile error inside the changed value or at a method's call.
   */
  readonly refused: readonly { readonly site: SourceSite; readonly what: string }[];
}

/** `walk`'s and `lostChange`'s two outcomes that are no sentence: the candidate route refuses them, with their `what`. */
const UNPROVED = "a change the analysis cannot show reaches a value a variable holds";
const NULL_ONLY = "a change of a value that can only be null";

const COPIES = new WeakMap<Answers, ChangedCopies>();

/** `copiesOf`, once per analysis. */
export function changedCopies(answers: Answers, index: SliceIndex): ChangedCopies {
  let found = COPIES.get(answers);
  if (found === undefined) COPIES.set(answers, (found = copiesOf(answers, index)));
  return found;
}

/**
 * V30 §16 (#2590): a change of a value that no variable holds is lost with it. A store into a part, or a statement that
 * calls a method changing its receiver, walks its receiver's chain from the changed value to its root; a link that may
 * be a speaker, a handle or external data takes the change, as in today's checker, but an add's own receiver (#4142).
 */
function copiesOf(answers: Answers, index: SliceIndex): ChangedCopies {
  const errors: ChangedCopies["errors"][number][] = [];
  const refused: { readonly site: SourceSite; readonly what: string }[] = [];
  for (const statement of index.statements) {
    const start = changedStart(statement);
    if (start === null || !mayLoseChange(answers, index, start)) continue;
    const change = changeOf(answers, index, statement);
    if (change === null) continue;
    const plain = (): string | null => {
      const found = walk(answers, index, change.changed, change.start, "plain", null);
      return found === null || found === NULL_ONLY ? found : UNPROVED;
    };
    const found = change.sure
      ? lostChange(
          answers,
          index,
          change.changed,
          change.start,
          change.adds === true ? unwrap(change.changed) : null,
        )
      : plain();
    if (found === null) continue;
    // (a compile error the analysis gives inside the changed value or, for a method, at its call stands for the null's)
    if (
      found === NULL_ONLY &&
      (diagnosticSites(answers).erredWithin(index.site(change.changed)) ||
        (change.call !== undefined &&
          diagnosticSites(answers)
            .at(index.site(change.call))
            .some((diagnostic) => diagnostic.class === "compile-error")))
    )
      continue;
    const site = index.site(change.changed);
    if (found === UNPROVED || found === NULL_ONLY) refused.push({ site, what: found });
    else errors.push({ at: change.changed, site, message: found });
  }
  return { errors, refused };
}

/** Where a statement's change of a part starts its chain by syntax: a store's object, a method call's receiver. */
function changedStart(statement: Statement): Expression | null {
  if (statement.kind === "assignmentStatement")
    return statement.target.kind === "propertyAccessExpression" ||
      statement.target.kind === "indexExpression"
      ? statement.target.object
      : null;
  if (statement.kind !== "expressionStatement") return null;
  const call = unwrap(statement.expression);
  if (call.kind !== "callExpression") return null;
  const callee = unwrap(call.callee);
  return callee.kind === "propertyAccessExpression" ? callee.object : null;
}

/** Whether a chain can lose its change: its root is no variable, or a step may compute a copy. */
export function mayLoseChange(answers: Answers, index: SliceIndex, start: Expression): boolean {
  const links: (PropertyAccessExpression | IndexExpression)[] = [];
  let root = unwrap(start);
  for (
    ;
    root.kind === "propertyAccessExpression" || root.kind === "indexExpression";
    root = unwrap(root.object)
  )
    links.push(root);
  if (rootName(root) === null) return true;
  links.reverse();
  if (!links.some((link) => link.kind === "propertyAccessExpression" && computes(answers, link)))
    return false;
  // (a bound from the variable's place over the program, which holds every value `walk` reads at this statement: a
  // step only an owner that may be a set, a dict or the program's own unknown computes; a long chain's work, #2590)
  const node = answers.graph.expressionAt(index.site(root));
  const read = node === undefined ? null : answers.at(node);
  if (read === null || read.place === null) return true;
  let kinds: readonly Item[] = withoutEmpty(read.items);
  const path = [...read.place.path];
  for (const link of links) {
    if (
      link.kind === "propertyAccessExpression" &&
      computes(answers, link) &&
      kinds.some((item) => item.tag === "set" || item.tag === "dict" || ownUnknown(item))
    )
      return true;
    path.push(stepOf(answers, link, kinds));
    kinds = placeKinds(answers, read.place.id, path);
    if (kinds.length === 0) return true;
  }
  return false;
}

/** A link's step on a path below a value of `kinds`: a list's or a set's selection its element. */
function stepOf(
  answers: Answers,
  link: PropertyAccessExpression | IndexExpression,
  kinds: readonly Item[],
): string {
  if (link.kind === "indexExpression") return "element";
  const step = answers.accessStep(link);
  return step.op === "selection" && kinds.every((item) => item.tag === "list" || item.tag === "set")
    ? "element"
    : step.stored;
}

/** Per analysis, a place's kinds at each path asked, over the program. */
const PLACES = new WeakMap<Answers, Map<string, readonly Item[]>>();

/** A place's kinds at a path over the program, each asked once per analysis. */
function placeKinds(answers: Answers, id: PlaceId, path: readonly string[]): readonly Item[] {
  let places = PLACES.get(answers);
  if (places === undefined) PLACES.set(answers, (places = new Map()));
  const key = `${id}\u0000${path.join("\u0000")}`;
  let kinds = places.get(key);
  if (kinds === undefined) places.set(key, (kinds = answers.place(id, path).contract.kinds));
  return kinds;
}

/** Whether a property read is one a dict or a set computes when read, a copy: a dict's list or a selection. */
function computes(answers: Answers, link: PropertyAccessExpression): boolean {
  const { op } = answers.accessStep(link);
  return op === "keys" || op === "values" || op === "selection";
}

/** The value a statement changes in place and where its chain starts, or `null` for no such statement. */
function changeOf(
  answers: Answers,
  index: SliceIndex,
  statement: Statement,
): {
  readonly changed: Expression;
  readonly start: Expression;
  readonly sure: boolean;
  readonly adds?: true;
  readonly call?: Expression;
} | null {
  if (statement.kind === "assignmentStatement") {
    const target = statement.target;
    if (target.kind !== "propertyAccessExpression" && target.kind !== "indexExpression")
      return null;
    return { changed: target, start: target.object, sure: true };
  }
  if (statement.kind !== "expressionStatement") return null;
  const call = unwrap(statement.expression);
  if (call.kind !== "callExpression") return null;
  const callee = unwrap(call.callee);
  if (callee.kind !== "propertyAccessExpression") return null;
  const method = callee.property.name;
  const receiver = kindsAt(answers, index, callee.object);
  if (receiver === null) return null;
  const changing = changesCollection(method);
  // (a receiver that can only be null, called with a method of the name that changes one: `walk` gives `NULL_ONLY`)
  if (changing && onlyNull(receiver))
    return { changed: callee.object, start: callee.object, sure: true, call };
  // (only a list's or a set's contract has an add's method, `LIST_METHODS`: no speaker's (`copyFrom`, V30 §37), handle's
  // (`HANDLE_MEMBERS`) or other kind's; so a receiver of no known kind takes no change itself, a link above it may)
  if (listMethod(method)?.changes === "adds" && receiver.some((item) => item.tag === "unknown"))
    return { changed: callee.object, start: callee.object, sure: true, adds: true };
  const changes = receiver.some((item) =>
    item.tag === "dict"
      ? changesEntries(method)
      : (item.tag === "list" || item.tag === "set") &&
        hasListMethod(item.tag, method) &&
        listMethod(method)!.changes !== undefined,
  );
  if (changes) return { changed: callee.object, start: callee.object, sure: true };
  // (a receiver the program's own unknown may be: changed where a list's, a set's or a dict's method of the name is)
  const may = changing && receiver.some(ownUnknown);
  return may ? { changed: callee.object, start: callee.object, sure: false } : null;
}

/** Whether kinds hold a value and it can only be `null`. */
const onlyNull = (kinds: readonly Item[]): boolean =>
  kinds.length > 0 && kinds.every((item) => item.tag === "null");

/**
 * The kinds the analysis gives an expression's value (a parenthesized one's inner), or `null` where it answers none.
 * A link of a store's target is no read, which the core answers as unmodelled: its kinds are the path's below the
 * value of the nearest link the core reads, at that read, where that path holds any.
 */
export function kindsAt(
  answers: Answers,
  index: SliceIndex,
  expression: Expression,
): Item[] | null {
  const own = readKinds(answers, index, expression);
  if (own === null || !unmodelled(own)) return own;
  const below = belowRead(answers, index, unwrap(expression));
  return below === null || below.kinds.length === 0 ? own : [...below.kinds];
}

/** A link below the nearest read: that read's node, the path's steps from it, and the kinds there. */
interface Below {
  readonly node: FlowNode;
  readonly path: readonly string[];
  readonly kinds: readonly Item[];
}

/** Per analysis, each link's `Below`, so a chain's links are each found once. */
const FOUND = new WeakMap<Answers, Map<Expression, Below | null>>();

/** A link's `Below`, from the nearest read up its chain, or `null` where none is read. */
function belowRead(answers: Answers, index: SliceIndex, start: Expression): Below | null {
  let found = FOUND.get(answers);
  if (found === undefined) FOUND.set(answers, (found = new Map()));
  const pending: (PropertyAccessExpression | IndexExpression)[] = [];
  let from: Below | null = null;
  for (let link = start; ;) {
    if (found.has(link)) {
      from = found.get(link)!;
      break;
    }
    if (link.kind !== "propertyAccessExpression" && link.kind !== "indexExpression") break;
    pending.push(link);
    const object = unwrap(link.object);
    const node = answers.graph.expressionAt(index.site(object));
    const read = node === undefined ? null : answers.at(node);
    if (node !== undefined && read !== null && !unmodelled(withoutEmpty(read.items))) {
      from = { node, path: [], kinds: withoutEmpty(read.items) };
      break;
    }
    link = object;
  }
  for (const link of pending.reverse()) {
    if (from !== null && from.kinds.length > 0) {
      const path = [...from.path, stepOf(answers, link, from.kinds)];
      from = { ...from, path, kinds: withoutEmpty(answers.valueAt(from.node, path).items) };
    }
    found.set(link, from);
  }
  return from;
}

/** The kinds the analysis answers at an expression's own node, or `null`. */
function readKinds(answers: Answers, index: SliceIndex, expression: Expression): Item[] | null {
  const node = answers.graph.expressionAt(index.site(unwrap(expression)));
  if (node === undefined) return null;
  const answer = answers.at(node);
  return answer === null ? null : withoutEmpty(answer.items);
}

/** Whether kinds are the core's answer at a node it does not model and nothing else. */
const unmodelled = (kinds: readonly Item[]): boolean =>
  kinds.length > 0 &&
  kinds.every((item) => item.tag === "unknown" && item.reasons === REASON.opaque);

/**
 * The two readings of an unknown that is the program's own (no `external` reason): one that takes the change, as a
 * speaker might, and one that is a plain value and may compute a copy. External data takes the change, but at an add's
 * own receiver (`plainAt`).
 */
type OwnUnknown = "takes" | "plain";

/** The program's own unknown: an unknown item none of whose reasons is `external`. */
const ownUnknown = (item: Item): boolean =>
  item.tag === "unknown" && (item.reasons & REASON.external) === 0;

/**
 * TSV067's sentence where the change is lost whatever the program's own unknowns on the way are; `UNPROVED` where it
 * is lost only if such an unknown is a plain value; `NULL_ONLY` (`walk`); else `null`.
 */
function lostChange(
  answers: Answers,
  index: SliceIndex,
  changed: Expression,
  start: Expression,
  plainAt: Expression | null,
): string | null {
  const sure = walk(answers, index, changed, start, "takes", plainAt);
  if (sure !== null) return sure;
  return walk(answers, index, changed, start, "plain", plainAt) === null ? null : UNPROVED;
}

/**
 * The changed-copy walk over the core's kinds: the sentence, `NULL_ONLY` at a link that can only be null, or `null`. At
 * `plainAt`, an add's receiver, no unknown takes the change.
 */
function walk(
  answers: Answers,
  index: SliceIndex,
  changed: Expression,
  start: Expression,
  own: OwnUnknown,
  plainAt: Expression | null,
): string | null {
  let computed: PropertyAccessExpression | undefined;
  for (let node = unwrap(start); ;) {
    const kinds = kindsAt(answers, index, node);
    // (no value reaches it; a null has nothing to change, and today's TSV043)
    if (kinds === null || kinds.length === 0) return null;
    if (onlyNull(kinds)) return NULL_ONLY;
    if (
      kinds.some(
        (item) =>
          (item.tag === "unknown" && node !== plainAt && (own === "takes" || !ownUnknown(item))) ||
          (item.tag !== "unknown" && item.tag !== "empty" && hasIdentity(item.tag)),
      )
    )
      break;
    if (node.kind === "propertyAccessExpression" || node.kind === "indexExpression") {
      if (
        node.kind === "propertyAccessExpression" &&
        computedCopy(answers, index, node, kinds, own)
      )
        computed ??= node;
      node = unwrap(node.object);
    } else {
      if (rootName(node) === null) return changedCopyMessage(changed, node);
      break;
    }
  }
  if (computed === undefined) return null;
  const owner = (kindsAt(answers, index, computed.object) ?? []).find(
    (item) => item.tag !== "null",
  );
  return computedCopyMessage(computed, owner?.tag === "set" ? "set" : "dict");
}

/**
 * Whether a property read is a collection or an object its owner computes when it is read (a dict's `keys` and
 * `values`, a set's `first`, `last` and `random()`), so a change of it changes a copy.
 */
function computedCopy(
  answers: Answers,
  index: SliceIndex,
  read: PropertyAccessExpression,
  kinds: readonly Item[],
  own: OwnUnknown,
): boolean {
  const plain = (item: Item): boolean => own === "plain" && ownUnknown(item);
  const changeable = kinds.some(
    (item) =>
      item.tag === "list" ||
      item.tag === "set" ||
      item.tag === "dict" ||
      item.tag === "object" ||
      plain(item),
  );
  if (!changeable) return false;
  const owners = (kindsAt(answers, index, read.object) ?? []).filter((item) => item.tag !== "null");
  // (the read's step as the pass resolves it: a set's selection or length, a dict's length or list, an owned field none)
  const { op } = answers.accessStep(read);
  return (
    owners.length > 0 &&
    owners.every((item) =>
      plain(item)
        ? computes(answers, read)
        : item.tag === "set"
          ? op === "selection" || op === "length"
          : item.tag === "dict" && (op === "length" || op === "keys" || op === "values"),
    )
  );
}
