import { familyOf, type ValueKind } from "../../../values/value-kinds.js";
import { isHandleKind, kindsWithProperty, type HandleKind } from "../../../handle-members.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import { joinParts } from "../budget.js";
import type { Contract } from "../contract.js";
import {
  keyOf,
  keyPath,
  keyPlace,
  SELECTED_TEXT,
  SELECTED_VALUE,
  type Key,
} from "../definitions.js";
import {
  canonicalKey,
  isKeyId,
  isPathSteps,
  keyAt,
  keyBelowIn,
  keyBelowRef,
  keyDepthIn,
  keyLastIn,
  keyParentIn,
  keyPrefixIn,
  keyStepsIn,
  keyWalk,
  restFrom,
  restPart,
  restSteps,
  restTo,
  someStepOf,
  stepIndex,
  stepsArray,
  stepsFrom,
  stepsJoin,
  stepsRest,
  type CanonicalKey,
  type KeyWalk,
  type Rest,
  type Steps,
} from "./key-ids.js";
import { withoutEmpty, withWriter } from "../exact-path.js";
import type { FlowNode } from "../flow-graph.js";
import { marked } from "../indexes/guards.js";
import {
  EMPTY,
  makeItem,
  marksOf,
  mergeItems,
  reasonContext,
  REASON,
  reasonsWord,
  spelledBy,
  STOPPED,
  type ContextWord,
  type Item,
} from "../items.js";
import { placeMarked } from "../untyped-mark.js";
import type { Decision, EarlierStep, Work } from "../solver.js";
import { heldAsIs, type FlowSink } from "./contributions.js";
import { pushedRead, pushedValueSlot } from "./frontier.js";
import type { ReadRoute } from "../values.js";
import {
  HELD_HANDLES,
  HELD_MESSAGE,
  HELD_REFERENCE,
  handlePropertyKind,
  heldHandles,
  heldMessage,
  heldReference,
  holdsBelow,
  hostAt,
  REFERENCE,
  unknownItem,
} from "./kinds.js";
import { propertyName } from "../projection-steps.js";
import {
  entryGroups,
  groupRead,
  groupsAt,
  prefixLevels,
  propertyItems,
  provedBelow,
} from "./levels.js";
import { marksAt } from "./marks.js";
import type { PrefixEntry } from "./model.js";
import { positionable, positioned, positionOf } from "./positions.js";
import { summaryCount, summaryItems } from "./prefix-index/summaries.js";
import { termAt, typeAtPath, typeKinds, writtenOf } from "./terms.js";
import { members } from "./value-kinds.js";
import { Retained, retainedModule } from "../retained/retained.js";
import { CUT } from "../indexes/nesting.js";

// The contract of a key: its demand, its stores' and prefixes' contracts, its receivers, a read's contract.

/** `severalElements`'s answer as its demand's items: one item for several, none for fewer. */
const SEVERAL: readonly Item[] = Object.freeze([HELD_REFERENCE]);

/**
 * #5305: the several question's answer where its count reached a growing copy cycle (`grows`), whatever else it
 * counted: a count cut short there depends on where the cut fell, so it proves nothing. Told apart from `SEVERAL` by
 * its item's identity, and by its certainty in the solver's signature of a component's results.
 */
const GROWTH: Item = Object.freeze(
  makeItem("unknown", null, { reasons: REASON.opaque, cert: "pos" }),
);
export const GROWING: readonly Item[] = Object.freeze([GROWTH]);

/** The several question's answer: proved several sources, a count that reached a growing cycle, or fewer. */
export type Several = "several" | "growing" | "fewer";

/**
 * #5305: a keyed count edge, the provenance of a several question asked from another's count: the prefix its walk
 * read (`from`), the entry whose key replaced it, the steps after that prefix it keeps (`tail`), and the question's
 * key (`at`, normalised through its first element step) with its place and path.
 */
interface SeveralEdge {
  readonly key: string;
  readonly at: CanonicalKey;
  readonly from: CanonicalKey;
  readonly entry: PrefixEntry;
  readonly tail: number;
  readonly place: PlaceId;
  readonly path: KeyWalk["path"];
}

/**
 * The receiver decision (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44): a receiver's
 * kinds (the input) and the choice, on its completed kinds, whether it holds a reference kind, whose members are
 * opaque: `HELD_REFERENCE` beside its kinds where it does. Inside a component it is made once on the completed open
 * solve, in which every receiver is read as a record (a prefix that holds only reference kinds holds nothing a step
 * below), and held for the second; so a receiver whose reference comes only round its own cycle is a reference's.
 */
const RECEIVER: Decision = {
  choose: (input) => {
    const references = input.filter((item) => REFERENCE.has(item.tag));
    if (references.length === 0) return "other";
    // handles alone but for `null`: `HELD_HANDLES` too, so a property of one type on each is read as that type
    // (`handleMember`, docs/specifications/type-inference-accepted-record/contract.md#r4-529); a parameter's mark of
    // several call sites alone (`REASON.deferred`) is no kind, since each call's argument stands beside it
    if (
      input.every(
        (item) =>
          item.tag === "null" ||
          item.tag === "empty" ||
          isHandleKind(item.tag) ||
          (item.tag === "unknown" && item.reasons === REASON.deferred),
      )
    )
      return "handles";
    // message handles alone among the references: `HELD_MESSAGE` too, so a message's `text` is read as text
    // (`handleMember`, docs/specifications/type-inference-accepted-record/contract.md#r4-467)
    return references.every((item) => item.tag === "messageHandle") ? "messages" : "reference";
  },
  answer: (choice, input) =>
    choice === "reference"
      ? [...input, HELD_REFERENCE]
      : choice === "handles"
        ? [...input, HELD_REFERENCE, HELD_HANDLES]
        : choice === "messages"
          ? [...input, HELD_REFERENCE, HELD_MESSAGE]
          : input,
};

/** What a step below an unknown holds: an unknown for the same reasons, from the same ingress. */
function belowUnknown(item: Item): Item {
  return makeItem("unknown", item.writer, {
    cert: item.cert,
    reasons: item.reasons,
    context: item.context,
    ...(item.ingress === undefined ? {} : { ingress: item.ingress }),
    ...(item.loose === true ? { loose: true } : {}),
    ...marksOf([item]),
  });
}

/** How a literal's value at a path is read: by the contract past an element step over a copy, else exactly. */
export function literalRoute(
  contract: Contract,
  literal: PlaceId,
  rest: readonly string[],
  node: FlowNode | null,
): ReadRoute {
  return contract.overCopy.has(joinParts(literal, rest, node?.id ?? "-")) ? "contract" : "exact";
}

/** The contract of a key: a demand, once per key and pass. */
export function* contractOf(
  contract: Contract,
  asked: Key,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  // (a key in its family's identity, a wrapper's its cursor: one demand per key, whoever made it)
  const key = canonicalKey(contract, asked);
  // (#2768: an environment's own function's result over all calls, which its bound parameters narrow to one call's)
  const binding = contract.pass.summaries.binding;
  if (binding !== null && keyPlace(key) === binding.result) binding.decline();
  if (contract.keyStopped(key)) {
    flow?.opaque("stopped");
    return STOPPED;
  }
  if (contract.cutAt(key)) {
    flow?.opaque("cut");
    return CUT;
  }
  const site = contract.pass.program.ownPlaces[keyPlace(key)]?.site ?? null;
  const slot = joinParts("c", key);
  // (#1668: the key's answer included by the caller that passed `flow`, whether it is computed now or was before)
  flow?.include(slot, "contract");
  return yield {
    key: slot,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the demand's own run: its frame's flow, taken as it starts
    make: () => contractOfMade(contract, key),
  };
}

/** A key's contract, made where `contractOf`'s demand makes it, or by an environment's pass for its result (`resultOf`). */
export function* contractOfMade(contract: Contract, key: Key): Work<readonly Item[]> {
  const { program } = contract.pass;
  // (#1668: this run's flow, where the pass records one; the reads below include into it)
  const flow = contract.pass.solver.sink();
  const place = keyPlace(key);
  const found = program.ownPlaces[place];
  if (found === undefined) return [unknownItem(REASON.external)];
  // (a host's keys are text: its steps an array, no copy)
  if (program.isHost(place)) return hostAt(stepsArray(keyStepsIn(contract, key)));
  if (program.speakerPlaces.has(place)) return [unknownItem(REASON.opaque)];
  const path = isKeyId(key) ? null : keyPath(key);
  if (positionable(contract, key, path)) {
    const demand = positioned(contract, key, path);
    flow?.include(demand.key, "position");
    return yield demand;
  }
  // a key through a member a built-in value answers by itself (a copy of `d.values`, of `date.year`)
  const through = flow?.child() ?? null;
  const items = yield* contract.keyThrough(key, 0, through);
  if (through !== null)
    if (found.kind.kind === "parameter" || found.kind.kind === "result")
      flow!.attach(through, "called");
    else flow!.attach(through);
  // a parameter's and a result's kinds come through their calls: marked so, as the guard mark travels
  return found.kind.kind === "parameter" || found.kind.kind === "result"
    ? items.map((item) => (item.tag === "empty" ? item : { ...item, called: true }))
    : items;
}

/** `keyThrough` at the step `at`, the first of the key's path from its `from` on that a built-in value answers. */
export function* keyMemberAt(
  contract: Contract,
  key: Key,
  at: number,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  // (one prefix, found once per length, and the key read again as it is: a member chain reads each key at each of its
  // steps, so neither its prefixes are climbed nor the key rebuilt per step)
  const prefix = keyPrefixIn(contract, key, at);
  // (#1668: the receiver decision's answer, its unknowns included where the answer holds them as they are)
  const kinds = flow?.child() ?? null;
  const receiver = yield* contract.receiverKinds(prefix, kinds);
  if (heldReference(receiver)) return yield* keyContract(contract, key, flow);
  const path = keyStepsIn(contract, key);
  let unknowns = false;
  // #1668: each member read it makes takes the flow (`keyThrough`)
  const items = yield* members(
    contract,
    path,
    at,
    receiver,
    (along, start, sink) =>
      contract.keyThrough(
        along === path ? key : keyBelowIn(contract, prefix, stepsFrom(along, at)),
        start,
        sink,
      ),
    () => (unknowns = true),
    flow,
  );
  if (kinds !== null && unknowns) flow!.attach(kinds, "unknown");
  return items;
}

/** The contract of a key from its stores and its prefixes'. */
export function* keyContract(
  contract: Contract,
  asked: Key,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  const { program } = contract.pass;
  // (a key in its identity: the levels and the prefixes its walk reads are held by it)
  const key = canonicalKey(contract, asked);
  const walk = keyWalk(contract, key);
  const { place, path } = walk;
  const found = program.place(place);
  if (program.cellOwner.has(place) || program.hasOf.has(place))
    return yield* contract.contractOfLiteral(place, stepsRest(path), flow);
  // a reference's member is opaque, whatever is stored through it, but for a handle's property of one type
  // (`handleMember`)
  const receiver = yield* receiverWalk(contract, walk, flow);
  if (receiver.reference) {
    const member = yield* handleMember(contract, key);
    return [member === undefined ? unknownItem(REASON.opaque) : makeItem(member)];
  }
  const written = writtenOf(found.kind);
  // the written type is the contract; the stores keep their marks and emptiness: it fixes the kinds, never removes the
  // mark of what is stored. An unrestricted written domain (`list`'s element) says what may be held, not what is: its
  // unknown is opaque, so every consumer owes its check (#1501,
  // docs/specifications/type-inference-accepted-record/contract.md#r4-215)
  if (written !== null) {
    const at = termAt(written, path);
    if (at !== null) {
      // #1668: its stores read for their marks and emptiness alone: never included
      const stored = yield* writtenStores(contract, key);
      // (the written kinds are the place's own: a kind a test proved of external data owes its ingress's boundary at
      // the store, never at a read of the place, #1073)
      const { fromExternal: _external, ...marks } = marksOf(stored);
      // (each kind with the written type's spelling, #1398)
      const kinds = typeKinds(at);
      const spelled = spelledBy(kinds);
      const open = openParts(at);
      const tags = kinds.map((tag) =>
        makeItem(tag, null, {
          ...marks,
          ...(tag === "unknown"
            ? { reasons: REASON.opaque, ...(open ? { openPart: true } : {}) }
            : spelled),
          ...(marks.guarded === true ? { cert: "pos" } : {}),
        }),
      );
      return path.at(-1) === "element" && stored.some((item) => item.tag === "empty")
        ? [...tags, EMPTY]
        : tags;
    }
  }
  const along = yield* contractAlong(contract, place, path, 0, receiver.floor, walk.prefix, flow);
  // (#3844: below a whole outside value every store of the nearest prefix at or above the floor that holds any proves a
  // kind of, the proofs, not its unknown: a copy of the value, or a literal holding it)
  const storing =
    receiver.floor >= 0 && receiver.below.length > 0
      ? nearestStoring(contract, walk, receiver.floor)
      : -1;
  const proved =
    storing < 0
      ? null
      : // #1668: a type test's proof, the value side's narrowed read: its includer records `opaque`
        yield* provedBelow(
          contract,
          contract.prefixStores(walk.prefix(storing)),
          restFrom(stepsRest(path), storing),
        );
  if (proved?.every === true) {
    flow?.opaque("exact");
    return mergeItems([...along, ...proved.items], program.scope);
  }
  // below a prefix without a structure, what its unknowns and references hold there
  if (receiver.kept !== null) flow!.attach(receiver.kept, "belowReceiver");
  // (#4006: the stores that prove a kind there bring it beside the unknown of those that do not)
  if (proved !== null) flow?.opaque("exact");
  return mergeItems([...along, ...receiver.below, ...(proved?.items ?? [])], program.scope);
}

/**
 * The proof decision of a written place's stores
 * (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-465): a proved kind is no kind of the
 * place's, so where a store holds one its read keeps its guard (#3844). A merge drops a proof as a same-kind
 * contribution joins: inside a component the choice waits for the completed open solve (#4210).
 */
const WRITTEN_PROOF: Decision = {
  choose: (input) => (input.some((item) => item.proved === true) ? "proved" : "plain"),
  answer: (choice, input) =>
    input.map((item) => {
      const { proved: _proof, ...own } = item;
      return choice === "proved" && item.tag !== "empty" ? { ...own, guarded: true as const } : own;
    }),
};

/** A written place's stores, read for their marks and emptiness alone: a demand with the proof decision. */
export function* writtenStores(contract: Contract, asked: Key): Work<readonly Item[]> {
  const key = canonicalKey(contract, asked);
  const site = contract.pass.program.ownPlaces[keyPlace(key)]?.site ?? null;
  // #1668: the written place's stores' demand: never included
  return yield {
    key: joinParts("wp", key),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the stores' demand's own run: never included
    make: () => writtenStoresMade(contract, key),
    decision: WRITTEN_PROOF,
  };
}

function* writtenStoresMade(contract: Contract, key: CanonicalKey): Work<readonly Item[]> {
  const walk = keyWalk(contract, key);
  // #1668: the floor of the stores' walk, as the key's contract reads it: never included
  const receiver = yield* receiverWalk(contract, walk);
  // #1668: the stores' marks and emptiness alone: never included
  return yield* contractAlong(contract, walk.place, walk.path, 0, receiver.floor, walk.prefix);
}

const STORING = retainedModule<Contract, Map<CanonicalKey, number>>(
  "key-contract.STORING",
  "weakMap",
);

/**
 * The longest prefix of `walk`'s path at most `from` steps long that holds a store, `-1` for none (#3844), each prefix's
 * answer once per pass: the prefixes of a deep path ask it at every length, a walk of its own at each would be quadratic.
 */
function nearestStoring(contract: Contract, walk: KeyWalk, from: number): number {
  let memo = STORING().get(contract);
  if (memo === undefined) STORING().set(contract, (memo = Retained.map("key-contract.storing")));
  const walked: CanonicalKey[] = [];
  let answer = -1;
  for (let length = from; length >= 0; length -= 1) {
    contract.pass.program.work.charge("invSteps");
    const prefix = walk.prefix(length);
    const known = memo.get(prefix);
    if (known !== undefined) {
      answer = known;
      break;
    }
    walked.push(prefix);
    const stores = contract.prefixStores(prefix);
    if (stores.list.length > 0 || stores.subs !== null || stores.also.length > 0) {
      answer = length;
      break;
    }
  }
  for (const prefix of walked) {
    contract.pass.program.work.charge("invSteps");
    memo.set(prefix, answer);
  }
  return answer;
}

/**
 * Whether several element-contributing sources, or a literal with several elements, meet at the key's first element
 * step (a single exact contribution does not). Over the collection's own stores and every prefix's, as its contract
 * reads them; a copy's own elements by the same question; once per element step. A count that reaches a growing copy
 * cycle answers `growing` (#5305).
 */
export function* severalElements(
  contract: Contract,
  asked: Key,
  edge?: SeveralEdge,
): Work<Several> {
  const normal = edge ?? severalKey(contract, asked);
  if (normal === null) return "fewer";
  const { at, place } = normal;
  const site = contract.pass.program.ownPlaces[place]?.site ?? null;
  // a demand per element step, so a chain of collections read from collections (a function's result returning
  // another's) is followed on the solver's explicit stack, and a copy cycle is solved as its component, or cut where
  // it grows (`grows`)
  // #1668: the several demand counts; nothing of it included
  const several = yield {
    key: joinParts("s", at),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // (bound: a closure here would share its scope with `grows`' and keep `edge` alive with the demand's node)
    make: severalWork.bind(undefined, contract, at),
    ...(edge === undefined
      ? {}
      : {
          growth: {
            edge,
            of: [edge.from, edge.entry] as const,
            rank: edge.tail,
            answer: (earlier: Iterable<EarlierStep>) => grows(contract, earlier, edge),
          },
        }),
  };
  return severalAnswer(several);
}

/** The several question's answer from its demand's items: by the item, as a component's run again copies the array. */
export function severalAnswer(items: readonly Item[]): Several {
  return items[0] === GROWTH ? "growing" : items.length > 0 ? "several" : "fewer";
}

/** The several question's key for `asked`: its prefix through its first element step, with its place; none without. */
function severalKey(
  contract: Contract,
  asked: Key,
): { readonly at: CanonicalKey; readonly place: PlaceId } | null {
  const walk = keyWalk(contract, canonicalKey(contract, asked));
  const step = stepIndex(walk.path, "element");
  return step < 0 ? null : { at: walk.prefix(step + 1), place: walk.place };
}

/**
 * The edge from the prefix `from` read by a count, through `entry`'s key, to the several question at `next`, which
 * keeps all of `below`, so `next`'s first element step is its last; `null` where the entry's own key holds one, whose
 * normalisation cuts the tail.
 */
function severalEdge(
  contract: Contract,
  from: CanonicalKey,
  entry: PrefixEntry,
  below: Rest,
  next: Key,
): SeveralEdge | null {
  const at = canonicalKey(contract, next);
  const { place, path } = keyWalk(contract, at);
  contract.pass.program.work.charge("invSteps", path.length);
  if (stepIndex(path, "element") !== path.length - 1) return null;
  return { key: joinParts("s", at), at, from, entry, tail: below.length, place, path };
}

/**
 * #5305: whether `edge`'s fresh question continues a growing round trip of the contiguous count edges below it: an
 * earlier edge from the same prefix through the same entry (`earlier`, its class's, the nearest first) whose question,
 * less the tail every edge since keeps, the new one's extends by steps before its element step, as each lap does again.
 */
function grows(
  contract: Contract,
  earlier: Iterable<EarlierStep>,
  edge: SeveralEdge,
): { readonly items: readonly Item[]; readonly witness: string } | null {
  const { work } = contract.pass.program;
  for (const step of earlier) {
    // EVIDENCE: the solver hands back the edges `severalElements` gave it (`Demand.growth.edge`), each a `SeveralEdge`.
    const before = step.edge as SeveralEdge;
    work.charge("invSteps");
    if (before.place !== edge.place) continue;
    // (the steps every edge since keeps: the least of theirs and the new one's)
    const tail = step.least(edge.tail);
    const first = before.path.length - tail;
    const second = edge.path.length - tail;
    let same = first >= 0 && second > first;
    for (let at = 0; same && at < second; at += 1) {
      work.charge("invSteps");
      same = at < first ? before.path.at(at) === edge.path.at(at) : edge.path.at(at) !== "element";
    }
    if (same) return { items: GROWING, witness: before.key };
  }
  return null;
}

function* severalWork(contract: Contract, at: Key): Work<readonly Item[]> {
  const walk = keyWalk(contract, at);
  // (the path ends with its element step: a record's below each prefix its view; an array's sliced)
  const whole = stepsRest(walk.path);
  let count = 0;
  // (#5305: past two, the walk goes on through the keyed entries alone, so a growing cycle below is found in every
  // order: it absorbs the count)
  for (let length = walk.path.length - 1; length >= 0; length -= 1) {
    contract.pass.program.work.charge("invSteps");
    const from = walk.prefix(length);
    const stored = contract.prefixStores(from);
    // (made where an entry or the layers need it: past two, only for a keyed entry, its steps charged)
    let below: Rest | null = null;
    for (const entry of stored.list) {
      if (count >= 2 && entry.key === undefined) {
        contract.pass.program.work.charge("invSteps");
        continue;
      }
      if (below === null) {
        if (count >= 2) contract.pass.program.work.charge("invSteps", whole.length - length);
        below = restFrom(whole, length);
      }
      const counted = yield* elementsOf(contract, entry, below, from);
      if (counted < 0) return GROWING;
      count += counted;
    }
    if (count >= 2) continue;
    below ??= restFrom(whole, length);
    // (the prefix's layers' distinct sources with elements, counted to two by their summary, #1466; each by itself
    // where it declines)
    const several = yield* summaryCount(contract, stored, below);
    if (several !== null) count += several;
    else
      for (const sub of contract.relevantSubs(stored, below)) {
        if (count >= 2) break;
        contract.pass.program.work.charge("invSteps");
        // #1668: a count
        if (withoutEmpty(yield* contract.subAt(sub.key, below)).length > 0) count += 1;
      }
  }
  return count >= 2 ? SEVERAL : [];
}

/**
 * The elements one source entry gives at `below` (which ends with an element step), counted to two; `-1` where its
 * count reached a growing copy cycle (`grows`).
 */
function* elementsOf(
  contract: Contract,
  entry: PrefixEntry,
  below: Rest,
  from: CanonicalKey,
): Work<number> {
  const { program, definitions } = contract.pass;
  program.work.charge("invSteps");
  // #1668: a count
  if (withoutEmpty(yield* contract.entryAt(entry, below)).length === 0) return 0;
  if (entry.key !== undefined) {
    const next = keyBelowRef(contract, entry.key, below);
    // #1668: a count
    const several = yield* contract.severalElements(
      next,
      severalEdge(contract, from, entry, below, next) ?? undefined,
    );
    return several === "several" ? 2 : several === "growing" ? -1 : 1;
  }
  if (entry.value === undefined || entry.elem !== undefined || !program.hasOf.has(entry.value))
    return 1;
  // a literal: its elements at the step, through its own fields and elements; a value it holds counts once
  // (the entry's own steps, then `below`'s, read by position: no copy of a record's steps)
  const own = entry.at ?? [];
  const length = own.length + below.length;
  let values: readonly PlaceId[] = [entry.value];
  let count = 0;
  for (let index = 0; index < length; index += 1) {
    const step = index < own.length ? own[index]! : below.at(index - own.length)!;
    const next: PlaceId[] = [];
    for (const value of values) {
      program.work.charge("invSteps");
      const types = program.hasOf.get(value);
      if (types === undefined) {
        count += 1;
        continue;
      }
      for (const has of types) {
        const at = typeAtPath(has.type, [step]);
        if (at === null || !("place" in at)) continue;
        const cells = definitions.cellDefs.get(at.place) ?? [];
        if (index === length - 1) count += cells.length;
        else for (const d of cells) next.push(d.value!);
      }
    }
    if (count >= 2) return 2;
    values = next;
  }
  return Math.min(count, 2);
}

/**
 * The definite-read condition on where a read stands (`contractRead`): in live code a parameter, a result, or a place
 * whose live declaration is reached and dominates the read; in dead code a declared place.
 */
export function declaredBefore(contract: Contract, place: PlaceId, node: FlowNode): boolean {
  const { program, definitions, lists } = contract.pass;
  const kind = program.place(place).kind.kind;
  const declaration = definitions.declOf.get(place);
  return program.live(node)
    ? kind === "parameter" ||
        kind === "result" ||
        (declaration !== undefined &&
          lists.live(declaration) &&
          program.reached(declaration.node) &&
          program.dom.dominates(declaration.node, node))
    : declaration !== undefined;
}

/**
 * A read's kinds of one family, with or without a `null` (ADR 0021 rule 2.1 by `familyOf`: a whole number and a number
 * are one), or `null` where they hold an unknown, two families or no kind beside `null`.
 */
function oneFamily(kinds: readonly Item[]): readonly Item[] | null {
  let family: ValueKind | null = null;
  const own: Item[] = [];
  for (const item of kinds) {
    if (item.tag === "null") continue;
    if (item.tag === "unknown" || item.tag === "empty") return null;
    const of = familyOf(item.tag);
    if (family !== null && of !== family) return null;
    family = of;
    own.push(item);
  }
  return own.length > 0 ? own : null;
}

/**
 * A key's contract as a read's answer: its items, each definite where the conditions below hold (one known, unguarded
 * kind or family, with or without a `null`, `declaredBefore`, in dead code no kind through a call, every selection on
 * the way holding an element), else possible, each with the read's word, an unknown's from its reasons. At a whole
 * list's element step, `domainOnly` records the agreed declared kind where only its presence is possible (r4-470).
 */
export function* contractRead(
  contract: Contract,
  asked: Key,
  node: FlowNode,
  context: ContextWord,
  later = false,
  // (in place of the key's contract: a call's environment's result, `appliedResult`)
  given?: readonly Item[],
): Work<readonly Item[]> {
  const key = canonicalKey(contract, asked);
  const { program } = contract.pass;
  // #1668: a reader's word on the contract, no contract slot's answer
  const items = given ?? (yield* contract.contractOf(key));
  const kinds = withoutEmpty(items);
  const walk = keyWalk(contract, key);
  const { place, path } = walk;
  // (one kind, or one family with or without a `null`, which stays possible: A8, as `alternatives` merges them)
  const known = kinds.length === 1 ? kinds : oneFamily(kinds);
  // definite only for those kinds, not unknown, from no guarded source, where the root's declaration dominates it.
  // Dominance is a flow fact that dead code drops: there a declared place's one known kind stays known, so an intrinsic
  // violation stays the error it is in live code, unless the kind came through a call (a parameter's, a result's, a
  // copy of one: `called`), whose marks a dead call's binding would give and does not: that one stays possible
  let definite =
    known !== null &&
    known.every(
      (item) =>
        item.tag !== "unknown" &&
        item.guarded !== true &&
        (program.live(node) || item.called !== true),
    ) &&
    declaredBefore(contract, place, node);
  // Every selection on the way holds an element. Keep a domain proof at a root list's element step only while
  // every contribution to its whole contract agrees. Other prefixes can lose an alternative during projection.
  let domainOnly = false;
  for (let length = 1; length <= path.length && definite; length += 1)
    if (path.at(length - 1) === "element") {
      // #1668: a definiteness test
      const elements = yield* contract.contractOf(walk.prefix(length));
      if (
        elements.length === 0 ||
        elements.some((item) => item.tag === "empty" || item.tag === "unknown")
      ) {
        domainOnly =
          length === 1 &&
          path.length === 1 &&
          elements.some((item) => item.tag === "empty") &&
          elements.every(
            (item) => item.tag !== "unknown" && (item.tag !== "empty" || item.declared === true),
          );
        definite = false;
      }
    }
  if (domainOnly) {
    // #1668: a definiteness test
    const roots = yield* contract.contractOf(walk.prefix(0));
    program.work.charge("invSteps", roots.length + 1);
    domainOnly =
      roots.length > 0 &&
      kinds.length === 1 &&
      roots.every((root) => root.tag === "list" && root.declaredList === kinds[0]!.tag);
  }
  // an unknown's reason word comes before any context word of the exact path's conditions: its own, and a deferred
  // parameter's every item's
  const deferred = kinds.some(
    (item) => item.tag === "unknown" && (item.reasons & REASON.deferred) !== 0,
  );
  // the word is the read's first failing condition; where `context` is a later condition's or the value's arrival
  // (`later`), an element read the contract answers fails the exactness condition before it
  const word: ContextWord = deferred
    ? "deferred-parameter"
    : // #1668: a count
      later &&
        stepIndex(path, "element") >= 0 &&
        // (#5305: a count that reached a growing cycle proves no meeting: the read keeps its word)
        (yield* contract.severalElements(key)) === "several"
      ? "member"
      : context;
  return items.map((item) =>
    item.tag === "empty"
      ? item
      : {
          ...item,
          cert: definite && known!.includes(item) ? "def" : "pos",
          context:
            item.tag === "unknown"
              ? reasonContext(item.reasons)
              : // (an environment's widened item keeps the parameter's word, `widened`)
                given !== undefined && item.context === "deferred-parameter"
                ? item.context
                : reasonsWord(item.reasons, word),
          ...(domainOnly ? { domainOnly: true } : {}),
        },
  );
}

/**
 * A handle's property at a key: the type its last step has on each handle kind of the key's parent
 * (`handlePropertyKind`) where the parent's receiver decision chose handles alone but for `null`
 * (docs/specifications/type-inference-accepted-record/contract.md#r4-529), or a message's `text` where it chose
 * messages alone among the references (contract.md#r4-467); `undefined` otherwise, where F19a keeps it opaque.
 */
export function* handleMember(contract: Contract, asked: Key): Work<ValueKind | undefined> {
  const key = canonicalKey(contract, asked);
  const step = keyLastIn(contract, key);
  // (a step no handle kind has asks no receiver decision)
  if (step === null || kindsWithProperty(propertyName(step)).length === 0) return undefined;
  // #1668: a receiver decision
  const items = yield* contract.receiverKinds(keyParentIn(contract, key)!);
  // (a message's `text` where the references are messages alone, whatever else the receiver may hold, r4-467)
  if (heldMessage(items)) return handlePropertyKind(["messageHandle"], step);
  if (!heldHandles(items)) return undefined;
  const kinds = new Set<HandleKind>();
  for (const item of items) if (isHandleKind(item.tag)) kinds.add(item.tag);
  return handlePropertyKind(kinds, step);
}

/** Whether a receiver on the key's path holds a reference kind in its contract (one object behind every alias). */
export function* refReceiver(contract: Contract, asked: Key): Work<boolean> {
  const key = canonicalKey(contract, asked);
  const path = isKeyId(key) ? null : keyPath(key);
  const depth = path === null ? keyDepthIn(contract, key) : path.length;
  if (depth > 1 && positionable(contract, key, path)) {
    const parent =
      path === null ? keyParentIn(contract, key)! : keyOf(keyPlace(key), path.slice(0, -1));
    const from = yield* positionOf(contract, { key: parent, length: depth - 1 });
    // #1668: a receiver decision
    if (from !== null) return !from.noRef || heldReference(yield* contract.receiverKinds(parent));
  }
  return (yield* receiverWalk(contract, keyWalk(contract, key))).reference;
}

/**
 * One walk of a key's receivers (its prefixes, each a `RECEIVER` demand): whether one is decided a reference's, and
 * else the longest prefix whose kinds hold nothing a step below can be read from (none yet, or
 * only scalars, `null`, reference kinds and unknowns: no record or collection, `holdsBelow`), -1 for none, and what
 * a path below it holds instead (`below`: each unknown's own, `belowUnknown`, and a reference's member, the
 * runtime's). A path below such a value holds nothing else, so the contract asks no shorter prefix's stores: the
 * stores through a prefix are followed only for its record and collection alternatives, so a recursive projection is
 * not followed below a receiver without one (inside a component the open solve reads every receiver as a record,
 * `RECEIVER`); the read reruns when the prefix gains a kind with a structure (the member-access check reports a member
 * read the kinds lack).
 */
export function* receiverWalk(
  contract: Contract,
  walk: KeyWalk,
  flow: FlowSink | null = null,
): Work<{
  readonly reference: boolean;
  readonly floor: number;
  readonly below: readonly Item[];
  readonly kept: FlowSink | null;
}> {
  const { path } = walk;
  let floor = -1;
  let below: readonly Item[] = [];
  // (#1668: each prefix's receiver decision read to decide; the floor's, whose unknowns `below` holds for the path
  // below it, staged where it holds one (`kept`), for a reader that includes `below`)
  let kept: FlowSink | null = null;
  for (let length = 0; length < path.length; length += 1) {
    contract.pass.program.work.charge("invSteps");
    const staged = flow?.child() ?? null;
    const items = yield* contract.receiverKinds(walk.prefix(length), staged);
    if (heldReference(items)) return { reference: true, floor, below, kept: null };
    if (!items.some(holdsBelow)) {
      floor = length;
      below = [
        ...items.filter(heldAsIs).map(belowUnknown),
        ...(items.some((item) => REFERENCE.has(item.tag)) ? [unknownItem(REASON.opaque)] : []),
      ];
      kept = items.some(heldAsIs) ? staged : null;
    }
  }
  return { reference: false, floor, below, kept };
}

/**
 * A receiver's contract as a demand of its own, with the receiver decision (`RECEIVER`) whether it is a reference's
 * (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44).
 */
export function* receiverKinds(
  contract: Contract,
  asked: Key,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  const key = canonicalKey(contract, asked);
  const site = contract.pass.program.ownPlaces[keyPlace(key)]?.site ?? null;
  // (#1668: included only by a reader whose answer holds its unknowns as they are; its run's answer is the key's)
  const slot = joinParts("rc", key);
  flow?.include(slot, "receiver");
  return yield {
    key: slot,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the demand's own run: its frame's flow, taken as it starts
    make: () => receiverRun(contract, key),
    decision: RECEIVER,
  };
}

/** A receiver decision's run (`receiverKinds`): the key's contract, its run's flow taken as it starts. */
function* receiverRun(contract: Contract, key: Key): Work<readonly Item[]> {
  return yield* contractOf(contract, key, contract.pass.solver.sink());
}

/**
 * A value's contract as a receiver (a method's, a length's owner), a demand of its own with the receiver decision
 * (docs/specifications/type-inference-accepted-record/solver-and-work.md#r4-44): the one decision both sides take
 * before an exact answer or a transfer's alternatives.
 */
export function* valueReceiver(contract: Contract, receiver: PlaceId): Work<readonly Item[]> {
  const site = contract.pass.program.ownPlaces[receiver]?.site ?? null;
  // #1668: the value receiver decision's demand: never included
  return yield {
    key: joinParts("cv", receiver),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the receiver demand's run: never included
    make: () => contract.contractOfValue(receiver),
    decision: RECEIVER,
  };
}

/**
 * The definitions of a key and of its prefixes from the prefix of length `from` on (0: every one, the key's contract;
 * 1: a replaced source's own stores below its root, which `prefixStores` keeps apart from the root's whole stores),
 * none at or below `floor`, the longest prefix that holds nothing below it (`receiverWalk`).
 */
function* contractAlong(
  contract: Contract,
  place: PlaceId,
  path: Steps,
  from: number,
  floor = -1,
  prefixOf: (length: number) => Key = (length) =>
    isPathSteps(path)
      ? keyAt(contract, place, path.to(length))
      : keyOf(place, path.slice(0, length)),
  flow: FlowSink | null = null,
): Work<Item[]> {
  const { program, definitions, lists } = contract.pass;
  const out: Item[] = [];
  const whole: Rest = stepsRest(path);
  const parameter = program.ownPlaces[place]?.kind;
  const untypedRoot = parameter?.kind === "parameter" && parameter.written === null;
  // (#2768: in an environment's pass, the parameter's input from its call, in place of its arguments, `Binding`)
  const bound = untypedRoot ? contract.pass.summaries.bound(place) : undefined;
  for (let length = path.length; length >= from && length > floor; length -= 1) {
    const prefix = prefixOf(length);
    const rest = restFrom(whole, length);
    if (rest.length > 0) {
      const stores = contract.prefixStores(prefix);
      // (a path below a property of a prefix of closed objects from its holders alone, #1456, #1948)
      const property = yield* propertyItems(contract, prefix, stores, rest, flow);
      if (property !== null) for (const item of property) out.push(item);
      else if (someStepOf(rest, (step) => step === SELECTED_VALUE || step === SELECTED_TEXT))
        for (const entry of stores.list)
          for (const item of yield* contract.entryAt(entry, rest, flow)) out.push(item);
      else {
        const levels = prefixLevels(contract, prefix, stores);
        for (const group of entryGroups(contract, levels)) {
          const lead = flow?.child() ?? null;
          const first = yield* contract.entryAt(group.entries[0]!, rest, lead);
          // (an unknown's ingress stores are each entry's own: there every entry answers by itself)
          if (
            group.entries.length > 1 &&
            !first.some((item) => item.tag === "unknown" || item.fan !== undefined)
          ) {
            // (#1668: its first entry read for the group, the group's writer on it)
            if (lead !== null) flow!.attach(lead, "groupFirst", "writer");
            for (const item of withWriter(first, group.w)) out.push(item);
            continue;
          }
          if (lead !== null) flow!.attach(lead);
          for (const item of first) out.push(item);
          for (const entry of group.entries.slice(1))
            for (const item of yield* contract.entryAt(entry, rest, flow)) out.push(item);
        }
        if (levels.base.length > 0)
          for (const group of groupsAt(contract, prefix, levels.base, rest))
            for (const item of yield* groupRead(contract, group, rest, flow)) out.push(item);
      }
      // a replaced source's own stores below the prefix, only where they lie: its layers' summary, their sources'
      // answers merged in order (#1466); where it declines, each source by itself, marked as its copies' entries are
      // (a guarded read of a copy of it is a mark of its holder)
      const summary = yield* summaryItems(contract, stores, rest, flow);
      if (summary !== null) for (const item of summary) out.push(item);
      else
        for (const sub of contract.relevantSubs(stores, rest)) {
          const source = flow?.child() ?? null;
          const items = yield* contract.subAt(sub.key, rest, source);
          const marks = marksAt(contract, contract.keyIdentity(sub.key).holder, rest);
          if (source !== null) flow!.attach(source, ...(marks ? (["marked"] as const) : []));
          out.push(...(marks ? marked(items) : items));
        }
      continue;
    }
    if (length === 0 && bound !== undefined && bound !== null)
      out.push(...withWriter(bound, program.writer("parameter", program.ownPlaces[place]!.site!)));
    for (const d of definitions.byKey.get(prefix) ?? []) {
      program.work.charge("invSteps");
      if (!lists.live(d)) continue;
      if (d.kind === "const") {
        out.push(...(d.items ?? []));
        continue;
      }
      // an add, a clear or a removal leaves the collection's kind unchanged
      if (d.kind !== "whole") continue;
      const untyped = (d.how === "argument" || d.how === "parameter default") && untypedRoot;
      if (untyped && bound === undefined && !contract.pass.summaries.singleSite(d.fn))
        out.push(unknownItem(REASON.deferred, definitions.writerOf(d)));
      const whole = flow?.child() ?? null;
      // #1655: a chain of property reads of a binding in a copy cycle through a projection, read one step at a time
      // below the writing edge (`frontier.ts`)
      const pushed = pushedValueSlot(contract, d.value!);
      out.push(
        ...withWriter(
          pushed !== null
            ? yield* pushedRead(contract, pushed, d.value!, whole)
            : yield* contract.contractOfValueAt(d.value!, [], whole),
          definitions.writerOf(d),
        ),
      );
      if (whole !== null) flow!.attach(whole, "writer");
    }
  }
  // (what a parameter without a written type holds, at any path below it, depends on it: no unused-fallback warning,
  // V30 §18; every read of its key is marked alike, `Values.#keyRead`; and the mark stops at a written type)
  return placeMarked(parameter, () => path, out);
}

/**
 * A projected source's stores below its path start after the path: a demand, once per source and path, whatever
 * number of its copies read there.
 */
export function* subAt(
  contract: Contract,
  asked: Key,
  rest: Rest,
  flow: FlowSink | null = null,
): Work<readonly Item[]> {
  const sub = canonicalKey(contract, asked);
  const site = contract.pass.program.ownPlaces[keyPlace(sub)]?.site ?? null;
  const slot = joinParts("s", sub, restPart(rest));
  flow?.include(slot, "sub");
  return yield {
    key: slot,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    // #1668: the demand's own run: its frame's flow, taken as it starts
    make: () => subAtMade(contract, sub, rest),
  };
}

function* subAtMade(contract: Contract, sub: Key, rest: Rest): Work<readonly Item[]> {
  const { program } = contract.pass;
  const flow = contract.pass.solver.sink();
  program.work.charge("invSteps");
  if (!isKeyId(sub)) {
    const base = keyPath(sub);
    return mergeItems(
      yield* contractAlong(
        contract,
        keyPlace(sub),
        stepsJoin(base, restSteps(rest)),
        base.length + 1,
        -1,
        undefined,
        flow,
      ),
      program.scope,
    );
  }
  // (a cursor's keys below it its children, never a text: `keyBelowRef`; its path and the rest's joined, a record's
  // steps, `stepsJoin`)
  const walk = keyWalk(contract, sub);
  const base = walk.path;
  return mergeItems(
    yield* contractAlong(
      contract,
      walk.place,
      stepsJoin(base, restSteps(rest)),
      base.length + 1,
      -1,
      (length) => keyBelowRef(contract, sub, restTo(contract, rest, length - base.length)),
      flow,
    ),
    program.scope,
  );
}

/** Whether every unknown a written type gives is a written container's open part (`unwritten parts`, `typeTags`). */
function openParts(term: TypeTerm): boolean {
  const pending: TypeTerm[] = [term];
  for (let at = pending.pop(); at !== undefined; at = pending.pop())
    if (at.kind === "union") for (const member of at.members) pending.push(member);
    else if (at.kind === "dynamic" ? at.why !== "unwritten parts" : !TAGGED.has(at.kind))
      return false;
  return true;
}

/** The terms `typeTags` gives a kind of its own rather than `unknown`. */
const TAGGED: ReadonlySet<TypeTerm["kind"]> = new Set(["atom", "list", "set", "dict", "object"]);
