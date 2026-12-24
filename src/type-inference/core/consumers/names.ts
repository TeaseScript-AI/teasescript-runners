import type { Expression } from "../../../ast.js";
import type { PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { isExternal, isOpaque } from "../admission.js";
import { joinSteps } from "../budget.js";
import type { Consumers } from "../consumers.js";
import { heldReference, REFERENCE } from "../contract.js";
import { labelBelow, labelRoot, labelText, type Label } from "../contract/labels.js";
import { termAt, writtenOf } from "../contract/terms.js";
import { keptKey, keptKeyBelow, keyPath, keyPlace, type Key } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import { onStack, WAITING } from "../explicit-stack.js";
import type { FlowNode } from "../flow-graph.js";
import { inItsOrder, makeItem, REASON, type Item, type ItemTag } from "../items.js";
import { kindsIn, OUTSIDE, SUMMED, UNKNOWN } from "../moments/values.js";
import { siteKey } from "../program.js";
import { baseStep, dictListOf, writtenName } from "../projection-steps.js";
import { elementStep } from "../result.js";
import { Retained } from "../retained/retained.js";

// Two jobs. The names obligations use: a read's key (`readKey`), an operand's span, a key's label and its text, a
// chain's derived or anonymous start, an index projection's owner. And a value's kinds as consumers read them
// (`kindsOf`, `receiverKinds`, `quietKinds`, `domainItems`, `unlistedObject`, the written number type).

/**
 * The names' memos: per value read, its key (`readKey`), `null` for none; what a label's walk up a projection chain
 * asks, once per value (the element step below each owner, and whether each chain passes a derived list or starts at
 * no place); and each index step's owner by its site (`indexOwner`), made at its first ask.
 */
interface NameMemos {
  readonly readKeys: Map<PlaceId, Key | null>;
  readonly elementSteps: Map<PlaceId, string>;
  readonly derivedChains: Map<PlaceId, boolean>;
  readonly anonymousChains: Map<PlaceId, boolean>;
  indexProjections: Map<string, PlaceId> | null;
}

/** Each walk's memos, kept as long as the walk. */
const memos = new WeakMap<Consumers, NameMemos>();

function memosOf(walk: Consumers): NameMemos {
  let known = memos.get(walk);
  if (known === undefined)
    memos.set(
      walk,
      (known = {
        readKeys: new Map(),
        elementSteps: new Map(),
        derivedChains: new Map(),
        anonymousChains: new Map(),
        indexProjections: null,
      }),
    );
  return known;
}

/**
 * A read's key: its binding's root and path, then a step per projection, each value's kept once and made from its
 * owner's by its step; `null` where a loop's element or no binding is read.
 */
function readKey(walk: Consumers, value: PlaceId): Key | null {
  const { program } = walk.pass;
  const { readKeys } = memosOf(walk);
  const chain: PlaceId[] = [];
  let at = value;
  for (
    let projection = program.projOf.get(at);
    projection !== undefined && !readKeys.has(at);
    projection = program.projOf.get(at)
  ) {
    chain.push(at);
    at = projection.owner;
  }
  let key = readKeys.get(at);
  if (key === undefined) {
    program.work.charge("checks");
    const binding = program.occurrenceOf.get(at);
    const target = binding === undefined ? null : program.targetRoot(binding);
    key = target === null ? null : keptKey(program.work, target.root, target.path);
    readKeys.set(at, key);
  }
  for (const next of chain.reverse()) {
    program.work.charge("checks");
    const step = program.projOf.get(next)!.step;
    key =
      key === null || step.op === "iteration" ? null : keptKeyBelow(program.work, key, [step.key]);
    readKeys.set(next, key);
  }
  return key;
}

/** An operand's own span, the site of its diagnostic. */
export function ownSpan(walk: Consumers, value: PlaceId, fallback: SourceSite): SourceSite {
  return walk.pass.program.ownPlaces[value]?.site ?? fallback;
}

/**
 * An obligation's target as a label's recipe (`contract/labels.ts`): the key path a value reads in the
 * contract's vocabulary (`box.n`, every selection or index `xs.element`, a dict's `d.entry`, a parameter `use.data`, a
 * result `f.result`), else its text. One recipe per value, kept, each one step below its owner's.
 */
export function keyLabel(walk: Consumers, value: PlaceId): Label {
  const { program, contract } = walk.pass;
  // (up the chain to a value whose recipe is kept or that starts one, each step spelled on the way, in the order the
  // label once asked its questions; then each recipe one step below its owner's)
  const below: [PlaceId, string][] = [];
  let at = value;
  let label = walk.labels.get(at);
  while (label === undefined) {
    const binding = program.occurrenceOf.get(at);
    const projection =
      binding === undefined
        ? (program.projOf.get(at) ??
          (walk.getOf.has(at) ? { owner: walk.getOf.get(at)!, step: INDEX } : undefined))
        : undefined;
    const site = program.ownPlaces[at]?.site ?? null;
    if (binding !== undefined) label = labelRoot(contract, binding);
    else if (projection === undefined) {
      const result = walk.resultOfCall.get(at);
      label = result !== undefined ? labelRoot(contract, result) : ownLabel(walk, site);
    }
    // an anonymous target, a read below a value no place holds (a literal's, an operation's) or through a dict's
    // `values` or `keys` (a new list each read), is named by its own text
    else if ((derived(walk, at) || anonymous(walk, at)) && site !== null)
      label = ownLabel(walk, site);
    else {
      below.push([
        at,
        projection.step.key === "element" && projection.step.op !== "element"
          ? elementStepOf(walk, projection.owner)
          : writtenName(projection.step).text,
      ]);
      at = projection.owner;
      label = walk.labels.get(at);
      continue;
    }
    walk.labels.set(at, label);
  }
  for (let index = below.length - 1; index >= 0; index -= 1) {
    const [next, step] = below[index]!;
    label = labelBelow(label, step);
    walk.labels.set(next, label);
  }
  return label;
}

/** A recipe named by a value's own text, or `the value` where it has none (`keyLabel`). */
export function ownLabel(walk: Consumers, site: SourceSite | null): Label {
  const text = site === null ? "the value" : walk.pass.program.textAt(site);
  // (#1072 1b: a record, as the contract's recipes are, since a recipe below it is one: `labelBelow`)
  return Retained.record<Label>("Label", { parent: null, step: "", text, below: null });
}

/** A label's text where a check or a diagnostic shows it: made there once per recipe and charged (`labelText`). */
export function shownLabel(walk: Consumers, label: Label): () => string {
  return () => labelText(walk.pass.contract, label);
}

/** A label's step below an owner an index or a selection reads: an element, or a dict's value; once per owner. */
function elementStepOf(walk: Consumers, owner: PlaceId): string {
  const { elementSteps } = memosOf(walk);
  let step = elementSteps.get(owner);
  if (step === undefined) {
    step = elementStep(withoutEmpty(ownerKinds(walk, owner)).map((item) => item.tag));
    elementSteps.set(owner, step);
  }
  return step;
}

/**
 * The kinds a label's step reads of an owner: its contract. The one route for an owner's kinds, both for its element
 * step (`elementStepOf`) and for whether a chain passes a derived list (`derivedChain`), so the two rest on one proof
 * (#1687).
 */
function ownerKinds(walk: Consumers, owner: PlaceId): readonly Item[] {
  return walk.run(walk.pass.contract.contractOfValue(owner));
}

/** Whether a projection chain passes a dict's `values` or `keys`: a derived list, which no place holds (once each). */
function derived(walk: Consumers, value: PlaceId): boolean {
  const { derivedChains } = memosOf(walk);
  let derived = derivedChains.get(value);
  if (derived === undefined) derivedChains.set(value, (derived = derivedChain(walk, value)));
  return derived;
}

function derivedChain(walk: Consumers, value: PlaceId): boolean {
  const { program } = walk.pass;
  let at: PlaceId = value;
  for (let depth = 0; depth < 256; depth += 1) {
    const projection =
      program.projOf.get(at) ??
      (walk.getOf.has(at) ? { owner: walk.getOf.get(at)!, step: INDEX } : undefined);
    if (projection === undefined) return false;
    if (
      dictListOf(projection.step) !== undefined &&
      ownerKinds(walk, projection.owner).some((item) => item.tag === "dict")
    )
      return true;
    at = projection.owner;
  }
  return false;
}

/** Whether a projection chain starts at a value no place holds: no variable's read, no call's result (once each). */
function anonymous(walk: Consumers, value: PlaceId): boolean {
  const { anonymousChains } = memosOf(walk);
  let anonymous = anonymousChains.get(value);
  if (anonymous === undefined)
    anonymousChains.set(value, (anonymous = anonymousChain(walk, value)));
  return anonymous;
}

function anonymousChain(walk: Consumers, value: PlaceId): boolean {
  const { program } = walk.pass;
  let at: PlaceId = value;
  for (let depth = 0; depth < 256; depth += 1) {
    const projection =
      program.projOf.get(at) ??
      (walk.getOf.has(at) ? { owner: walk.getOf.get(at)!, step: "index" } : undefined);
    if (projection === undefined)
      return !program.occurrenceOf.has(at) && !walk.resultOfCall.has(at);
    at = projection.owner;
  }
  return false;
}

/**
 * What a content-specific check reads of `value` at `rest` (ADR 0021 1.8, 1.10): its answer's items, and where they
 * hold what the core cannot know, the kinds its contract admits there instead, else the admitted type of the place it
 * reads (a written host collection, a copy of one, a typed load or parse), each possible: a domain constrains what the
 * value may hold and proves nothing of it, a collection it admits may be empty, so a misfit there owes the use's check,
 * never an error.
 */
export function domainItems(
  walk: Consumers,
  value: PlaceId,
  node: FlowNode | null,
  rest: readonly string[],
): Item[] {
  const items = withoutEmpty(walk.valueItems(value, node, rest));
  if (!items.some((item) => item.tag === "unknown")) return items;
  const domain = quietKinds(walk, value, rest) ?? admittedKinds(walk, value, rest);
  return domain === null
    ? items
    : [
        ...items.filter((item) => item.tag !== "unknown"),
        ...domain.map((tag) => makeItem(tag, null, { cert: "pos" })),
      ];
}

/** The admitted type at `rest` of the place a read reads (a copy's of a written type), `null` with an unknown. */
function admittedKinds(walk: Consumers, value: PlaceId, rest: readonly string[]): ItemTag[] | null {
  const key = readKey(walk, value);
  if (key === null) return null;
  const tags = walk.admission
    .admitted(keyPlace(key), joinSteps(keyPath(key), rest))
    .filter((tag) => tag !== "empty");
  return tags.length === 0 || tags.includes("unknown") ? null : tags;
}

/** The kinds a read's copy of a written type takes at `rest`, through the reads it is an element of; else `null`. */
export function copiedCheckKinds(
  walk: Consumers,
  value: PlaceId,
  rest: readonly string[],
): ItemTag[] | null {
  let rootValue = value;
  let depth = 0;
  for (
    let owner = walk.getOf.get(rootValue);
    owner !== undefined;
    owner = walk.getOf.get(rootValue)
  ) {
    walk.pass.program.work.charge("checks");
    rootValue = owner;
    depth += 1;
  }
  const key = readKey(walk, rootValue);
  if (key === null) return null;
  const path = joinSteps(keyPath(key), Array<string>(depth).fill("element"), rest);
  const root = keyPlace(key);
  if (!walk.admission.inheritsWritten(root, path)) return null;
  const kinds = walk.admission.admitted(root, path);
  return kinds.length === 0 || kinds.includes("unknown") ? null : kinds;
}

/**
 * #1173: a value's written type where it is `number` or a written union with it (`number?`), or the kinds a copy of a
 * written number takes (V30 §12, #4262), else `null`. The written type a value carries (`writtenTermOf`) is its own
 * written type alone, so no decision and no charged key is asked for a value that has one; a value without one asks its
 * read's key once (`copiedCheckKinds`).
 */
export function writtenNumber(walk: Consumers, value: PlaceId): TypeTerm | null {
  const term = writtenTermOf(walk, value);
  if (term !== null) return isNumber(term) ? term : null;
  const kinds = copiedCheckKinds(walk, value, []);
  return kinds?.includes("number") === true && !kinds.includes("integer")
    ? { kind: "atom", name: "number" }
    : null;
}

/** Whether a written term is `number` or a union with it, once per term (a written type is read at every use). */
const IS_NUMBER = new WeakMap<TypeTerm, boolean>();
function isNumber(term: TypeTerm): boolean {
  const known = IS_NUMBER.get(term);
  if (known !== undefined) return known;
  if (term.kind !== "union") {
    const found = term.kind === "atom" && term.name === "number";
    IS_NUMBER.set(term, found);
    return found;
  }
  const frames: { readonly union: Extract<TypeTerm, { kind: "union" }>; next: number }[] = [
    { union: term, next: 0 },
  ];
  return onStack(frames, (frame, below: boolean | undefined) => {
    let found = below === true;
    while (!found && frame.next < frame.union.members.length) {
      const member = frame.union.members[frame.next++]!;
      const memo = IS_NUMBER.get(member);
      if (memo !== undefined) found = memo;
      else if (member.kind === "union") {
        frames.push({ union: member, next: 0 });
        return null;
      } else {
        found = member.kind === "atom" && member.name === "number";
        IS_NUMBER.set(member, found);
      }
    }
    IS_NUMBER.set(frame.union, found);
    return found;
  });
}

/**
 * The binding a value reads, below any property, element or loop steps of the read; `null` for any other value (a call,
 * an operation, a literal).
 */
export function readRootOf(walk: Consumers, value: PlaceId): PlaceId | null {
  const { program } = walk.pass;
  let at = value;
  for (let step = program.projOf.get(at); step !== undefined; step = program.projOf.get(at))
    at = step.owner;
  return program.occurrenceOf.get(at) ?? null;
}

/**
 * The written type a value carries through each read form of a written place: a binding's, parameter's or call's
 * result its written type; a property, element or selection its owner's at that step; a `get` or a removed element its
 * receiver's element; else `null`. Each term's step projection is made once (`below`), the `number` test once per term
 * (`isNumber`), so a use walks its own read's steps.
 */
export function writtenTermOf(walk: Consumers, asked: PlaceId): TypeTerm | null {
  const { program } = walk.pass;
  // (the recursion's order: the step nearest `asked` is taken last)
  const steps: ((term: TypeTerm | null) => TypeTerm | null)[] = [];
  let term: TypeTerm | null;
  for (let value = asked; ;) {
    // (a call's result reads its function's written result type, as a binding read its binding's)
    const result = walk.resultOfCall.get(value);
    if (result !== undefined) {
      term = writtenOf(program.place(result).kind);
      break;
    }
    const element = walk.getOf.get(value);
    if (element !== undefined) {
      steps.push((inner) => below(inner, "element"));
      value = element;
      continue;
    }
    // (a removal gives the element it removed, a `remove` only from a dict, its value: a list's or set's gives `null`)
    const removal = walk.removedOf.get(value);
    if (removal !== undefined) {
      steps.push((inner) => removedTerm(inner, removal.always));
      value = removal.receiver;
      continue;
    }
    const projection = program.projOf.get(value);
    if (projection !== undefined) {
      const step = projection.step.op === "iteration" ? "element" : projection.step.key;
      steps.push((inner) => below(inner, step));
      value = projection.owner;
      continue;
    }
    const binding = program.occurrenceOf.get(value);
    term = binding === undefined ? null : writtenOf(program.place(binding).kind);
    break;
  }
  for (let index = steps.length - 1; index >= 0; index -= 1) term = steps[index]!(term);
  return term;
}

/**
 * What a removal removes from a receiver of written type `term`, per member as a projection distributes (`termAt`): a
 * collection's element where the removal always gives it (`removeFirst()`, `removeAt(i)`), else (`remove`) a dict's
 * value and nothing from a list or set; nothing from `null` (the receiver's own check) or another kind; the members'
 * results as one union. Once per term and kind of removal, so a union receiver's result keeps its identity.
 */
const REMOVED = new WeakMap<TypeTerm, Map<boolean, TypeTerm | null>>();
export function removedTerm(term: TypeTerm | null, always: boolean): TypeTerm | null {
  if (term === null) return null;
  const memoOf = (at: TypeTerm): Map<boolean, TypeTerm | null> => {
    let known = REMOVED.get(at);
    if (known === undefined) REMOVED.set(at, (known = new Map()));
    return known;
  };
  const own = (at: TypeTerm): TypeTerm | null =>
    at.kind === "dict" || (always && (at.kind === "list" || at.kind === "set")) ? at.element : null;
  const kinds = memoOf(term);
  const first = kinds.get(always);
  if (first !== undefined) return first;
  if (term.kind !== "union") {
    const found = own(term);
    kinds.set(always, found);
    return found;
  }
  const frames: {
    readonly union: Extract<TypeTerm, { kind: "union" }>;
    readonly kinds: Map<boolean, TypeTerm | null>;
    readonly members: TypeTerm[];
    next: number;
  }[] = [{ union: term, kinds, members: [], next: 0 }];
  return onStack(
    frames,
    (frame, below: TypeTerm | null | undefined) => {
      if (below !== undefined && below !== null) frame.members.push(below);
      while (frame.next < frame.union.members.length) {
        const member = frame.union.members[frame.next++]!;
        const memo = memoOf(member);
        let found = memo.get(always);
        if (found === undefined && member.kind === "union") {
          frames.push({ union: member, kinds: memo, members: [], next: 0 });
          return WAITING;
        }
        if (found === undefined) memo.set(always, (found = own(member)));
        if (found !== null) frame.members.push(found);
      }
      const { members } = frame;
      const found: TypeTerm | null =
        members.length === 0
          ? null
          : members.length === 1
            ? members[0]!
            : { kind: "union", members };
      frame.kinds.set(always, found);
      return found;
    },
    WAITING,
  );
}

/** A written type's term one step below, or `null`: once per term and step, so a projected union keeps its identity. */
const BELOW = new WeakMap<TypeTerm, Map<string, TypeTerm | null>>();
export function below(term: TypeTerm | null, step: string): TypeTerm | null {
  if (term === null) return null;
  let steps = BELOW.get(term);
  if (steps === undefined) BELOW.set(term, (steps = new Map()));
  let found = steps.get(step);
  if (found === undefined) steps.set(step, (found = termAt(term, [step])));
  return found;
}

/** The quiet path: a value's contract kinds, asked before any read is evaluated; `null` with an unknown. */
export function quietKinds(
  walk: Consumers,
  value: PlaceId | undefined,
  rest: readonly string[] = [],
): ItemTag[] | null {
  return quietItems(walk, value, rest)?.map((item) => item.tag) ?? null;
}

/**
 * `quietKinds`' items, each with its marks: a store's quiet path reads whether a kind is possible only through external
 * data (`Item.extOnly`, #2727).
 */
export function quietItems(
  walk: Consumers,
  value: PlaceId | undefined,
  rest: readonly string[] = [],
): Item[] | null {
  if (value === undefined) return null;
  const items = withoutEmpty(walk.run(walk.pass.contract.contractOfValueAt(value, rest)));
  // (a kind a type test proved of external data still owes its ingress's boundary, which the value's read asks, #1073)
  return items.length === 0 ||
    items.some((item) => item.tag === "unknown" || item.fromExternal === true)
    ? null
    : items;
}

/**
 * A property step no literal lists: no property's name is `#`. A load or parse answers it as its default does where its
 * reader fills the default's properties (`expectedOf`): each property its object may hold beside them owes its own
 * check (#1459, #1470).
 */
const UNLISTED: readonly string[] = Object.freeze(["#"]);

/**
 * The reasons of an unknown there from an object the analysis cannot list: host data, an unmodelled value, a stop. A
 * literal's `missing` is none, nor a parameter's `deferred`, whose call sites' arguments answer for it.
 */
const UNLISTING = REASON.external | REASON.opaque | REASON.budget;

/**
 * ADR 0021 1.4, 1.8 (#1436): an object `value` may hold whose properties the analysis cannot list (host data, a load or
 * a parse, a written or tested `object`), as the item that explains a member's presence check; `null` where each it may
 * hold is a literal's. What the value holds at a property no literal lists says it: each literal's `missing`, an object
 * the analysis cannot list more, as at every property. Without a `read`, the contract's answer (the quiet path's); else
 * the read's at its node, where an opaque or external receiver kind or a reference among its `kinds` owes the access's
 * member check itself (`memberChecks`), for whatever object it may be, and nothing is asked.
 */
export function unlistedObject(
  walk: Consumers,
  value: PlaceId,
  read: { readonly node: FlowNode; readonly kinds: readonly Item[] } | null,
): Item | null {
  if (
    read !== null &&
    read.kinds.some((item) => isOpaque(item) || isExternal(item) || REFERENCE.has(item.tag))
  )
    return null;
  const items =
    read === null
      ? walk.run(walk.pass.contract.contractOfValueAt(value, UNLISTED))
      : walk.valueItems(value, read.node, UNLISTED);
  return (
    withoutEmpty(items).find(
      (item) => item.tag !== "unknown" || (item.reasons & UNLISTING) !== 0,
    ) ?? null
  );
}

/** A value's items at a node, without `empty`. */
export function kindsOf(walk: Consumers, value: PlaceId, node: FlowNode | null): Item[] {
  return speakerKinds(walk, value) ?? withoutEmpty(walk.valueItems(value, node, []));
}

/** A speaker field's type also holds at an access through a second name. */
export function speakerKinds(walk: Consumers, value: PlaceId): Item[] | undefined {
  const { program } = walk.pass;
  if (!program.speakerPlaces.has(value) && !program.projOf.has(value) && !program.occurrenceOf.has(value))
    return undefined;
  const moments = walk.speakerMoments();
  if (moments === undefined) return undefined;
  const { calls, views } = moments;
  const held = calls.fields.held(value, views.shared);
  if (held === undefined || held.kinds === 0 || (held.marks & (OUTSIDE | SUMMED | UNKNOWN)) !== 0) return undefined;
  const kinds = kindsIn(held.kinds);
  return kinds.map((tag) => makeItem(tag, null, { cert: kinds.length === 1 ? "def" : "pos" }));
}

/**
 * A member's or a method's receiver: its kinds at the node and, where they hold no reference kind, the receiver's
 * reference test (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44): where the shared
 * decision on the receiver's contract holds a reference the exact value lacks, its reference kinds too, whose members
 * the consumer's member obligations cover, the two in their one order (`inItsOrder`, #1398).
 */
export function receiverKinds(walk: Consumers, value: PlaceId, node: FlowNode | null): Item[] {
  const kinds = kindsOf(walk, value, node);
  if (kinds.some((item) => REFERENCE.has(item.tag))) return kinds;
  const contract = walk.run(walk.pass.contract.valueReceiver(value));
  return heldReference(contract)
    ? inItsOrder([...kinds, ...contract.filter((item) => REFERENCE.has(item.tag))])
    : kinds;
}

/** The owner of the index projection at a span. */
export function indexProjection(
  walk: Consumers,
  span: Expression["span"],
  file: number,
): PlaceId | undefined {
  return indexOwner(walk, { file, start: span.start.offset, end: span.end.offset });
}

/** The owner of the index projection at a site. A loop's variable steps into the list or dict at that list's own site. */
export function indexOwner(walk: Consumers, site: SourceSite): PlaceId | undefined {
  const known = memosOf(walk);
  if (known.indexProjections === null) {
    known.indexProjections = new Map();
    const { constraints, projOf } = walk.pass.program;
    for (const c of constraints)
      if (c.kind === "project" && projOf.get(c.into)!.step.op === "index")
        known.indexProjections.set(siteKey(c.site), c.owner);
  }
  return known.indexProjections.get(siteKey(site));
}

/** A `get`'s result read as an index projection of its receiver (`getOf`). */
const INDEX = baseStep("index");
