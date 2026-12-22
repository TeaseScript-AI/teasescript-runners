import type { PlaceId, TypeTerm } from "../../graph.js";
import type { Admission } from "../admission.js";
import { joinParts, keep, keepText } from "../budget.js";
import { typeTags, writtenOf } from "../contract.js";
import { keyOf, keyPath, keyPlace, type Definition, type Key } from "../definitions.js";
import {
  canonicalKey,
  type CanonicalKey,
  isKeyId,
  keptKeyAt,
  keptKeyAtRef,
  keyIdAt,
  keyIdFirst,
  keyIdOf,
  keyIdPath,
  keyIdPlace,
  prefixId,
  spanRef,
} from "../contract/key-ids.js";
import { keyLane } from "../contract/lanes.js";
import { passThrough, passThroughKey } from "../admission/landings/landed.js";
import type { Frontier, Inheriting, Stop, Stops, WaitingAnswer } from "../admission/model.js";
import { permittedAt } from "../admission/permitted.js";
import { inputsAt, inputsOf, scanAt } from "../admission/scan.js";
import { inheritedInto, join, settleCycles, settleCyclesIfForgotten } from "./waiting.js";
import { isRead, read, type Read, type Reads } from "./reads.js";
import type { Proof, ProofDemand, Proven, Work } from "../solver.js";
import type { WorkLedger } from "../budget.js";
import { copySources, stopsOfRead } from "../admission/walk.js";
import { wholeOf } from "../admission/eligibility.js";
import { positions } from "../positions.js";

/**
 * A copied written type as a place's own decision admits it: with its `null` where the decision is nullable beside the
 * copy (a `null` before the written decider, a literal's `null` element), so a copy of the place keeps that too
 * (#1049).
 */
export function optionalOf(term: TypeTerm | null, nullable: boolean): TypeTerm | null {
  if (term === null || !nullable || typeTags(term).includes("null")) return term;
  return { kind: "union", members: [term, { kind: "atom", name: "null" }] };
}

/**
 * Inheritance through copies (ADR 0021 1.3: a copy of a binding with a written type keeps that type, so a copy of that
 * copy does too), from every definition's stores: the unwritten places a copy of a written binding lands in, then those
 * a copy of such a place lands in, at any path (`inheriting`). Only their copies carry an inherited type.
 */
export function copyGraph(admission: Admission): void {
  const { program, definitions } = admission.pass;
  const work = program.work;
  const targets = new Set(program.occurrenceOf.values());
  const edges = new Map<PlaceId, PlaceId[]>();
  const seeds: PlaceId[] = [];
  for (const list of definitions.byKey.values())
    for (const d of list) {
      work.charge("indexSteps");
      if (d.value === undefined) continue;
      if (!targets.has(d.place) || writtenOf(program.place(d.place).kind) !== null) continue;
      for (const { binding } of copySources(admission, d.value)) {
        work.charge("indexSteps");
        if (writtenOf(program.place(binding).kind) !== null) seeds.push(d.place);
        else {
          const out = edges.get(binding);
          if (out === undefined) edges.set(binding, [d.place]);
          else out.push(d.place);
        }
      }
    }
  const queue = [...new Set(seeds)];
  for (const place of queue) admission.inheriting.add(place);
  for (let index = 0; index < queue.length; index += 1)
    for (const next of edges.get(queue[index]!) ?? []) {
      work.charge("indexSteps");
      if (admission.inheriting.has(next)) continue;
      admission.inheriting.add(next);
      queue.push(next);
    }
}

/**
 * Inheritance through copies (ADR 0021 1.3, (1a)): the written type an unwritten place's own decision copies at a path,
 * through whatever copy of a written binding it comes (a chain of copies, a projection, a selected carrier, a literal,
 * a parameter's default), at every collection level: `scanAt`'s copied type, with the place's own `null` where its
 * decision is nullable beside the copy (`optionalOf`), `null` where a value decides the path or nothing does. A copy of
 * the place carries that type there. Once per place and path, iteratively: a scan that needs another place's type first
 * is suspended where it stands (`Inheriting`) and goes on from there once that type is known, so a chain of copies
 * never deepens the native stack and a scanned prefix is never scanned again for a sibling resolved later (#1049). A
 * scan that needs the very place and path whose own scan is waiting closes a cycle of copies: those waiting from there
 * on are joined (`cycles`), and a copy between two of them carries no written type (`cut`): a cycle of copies decides
 * nothing written, whichever of its places is asked first. A scan whose own cycle grew while it waited is taken again
 * from its start, since the cut may now drop a copy it already read; nothing else changes what it read. A place at
 * another path is no cycle (`a.q = a`: `a.q.p` needs `a.p`). Past the deepest path a written type reaches (`reach`) a
 * place inherits only what its path's prefix there leaves below it (an unrestricted part), so a copy nesting a place in
 * itself never deepens without end.
 */
// DEPTH: two calls: the inner call's path is at most admission.reach steps, which does not recurse
export function inheritedAt(
  admission: Admission,
  place: PlaceId,
  path: readonly string[],
): TypeTerm | null {
  const { contract } = admission.pass;
  if (path.length > 0 && keyLane(contract, place, path[0]!) === "cursor")
    return inheritedAtKey(admission, keyIdOf(contract, place, path));
  if (path.length > admission.reach) {
    const above = inheritedAt(admission, place, path.slice(0, admission.reach));
    return above === null ? null : permittedAt(above, path.slice(admission.reach));
  }
  return resolveInherited(admission, keyOf(place, path));
}

/**
 * `inheritedAt` of a key in its identity: a text key's by its place and path; a cursor's past the deepest path a
 * written type reaches as its prefix there leaves it (`prefixId`, its rest a span), else resolved by its cursor.
 */
// DEPTH: two calls: the inner key's path is admission.reach deep, which does not recurse
function inheritedAtKey(admission: Admission, key: Key): TypeTerm | null {
  if (!isKeyId(key)) return inheritedAt(admission, keyPlace(key), keyPath(key));
  const { contract } = admission.pass;
  const path = keyIdPath(key);
  if (contract.pathDepths[path]! > admission.reach) {
    const prefix = prefixId(contract, path, admission.reach);
    const above = inheritedAtKey(
      admission,
      prefix === 0 ? keyOf(keyIdPlace(key), []) : keyIdAt(keyIdPlace(key), prefix),
    );
    return above === null ? null : permittedAt(above, spanRef(contract, path, admission.reach));
  }
  return resolveInherited(admission, key);
}

/**
 * A key's inherited written type (ADR 0021 1.3) as a solver proof (#1072):
 * its term, optional where its decision is nullable beside the copy (`optionalOf`), or none; and whether the deciding
 * copy reads its written type at its own root (#1901). Its signature spells both, so a changed type or level reruns its
 * readers whatever its items.
 */
export class InheritedProof implements Proof {
  public constructor(
    readonly term: TypeTerm | null,
    readonly own: boolean,
    readonly valueTyped: boolean,
    readonly work: WorkLedger,
  ) {}

  public signature(): string {
    const text = JSON.stringify([this.term, this.own, this.valueTyped]);
    keepText(this.work, text.length);
    return text;
  }
}

/**
 * A key's inherited proof (#1072): one demand per canonical key, made when asked and asking nothing until it runs.
 * A key that is a member of a component still being solved, its own included, is a copy the scan's cycle cuts: joined
 * to it (`join`) and read as none, as a copy between two places that wait on each other is read.
 */
function inheritedProof(admission: Admission, key: CanonicalKey): ProofDemand<InheritedProof> {
  const site = admission.pass.program.ownPlaces[keyPlace(key)]?.site ?? null;
  return {
    key: proofKey(key),
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    proves: true,
    make: () => inheritedRun(admission, key),
  };
}

/**
 * A key's inherited proof's demand key: `a4|` and the key, a cursor as its token, so a replay's names carry it as they
 * carry every cursor (`importNames`).
 */
function proofKey(key: CanonicalKey): string {
  return joinParts("a4", key);
}

/** A key's proof by its demand's key (`proofKey`, after its `a4|`), for a replay of the demands a pass settled. */
export function inheritedProofOf(admission: Admission, key: Key): ProofDemand<InheritedProof> {
  return inheritedProof(admission, canonicalKey(admission.pass.contract, key));
}

function* inheritedRun(admission: Admission, key: CanonicalKey): Work<Proven<InheritedProof>> {
  const steps = scanOf(admission, key);
  let step = steps.next();
  while (step.done !== true) {
    const yielded = step.value;
    step = steps.next(
      isRead(yielded) ? yield* yielded.work() : yield* waitOn(admission, key, yielded),
    );
  }
  const answer: WaitingAnswer = step.value;
  keepText(admission.work, String(key).length);
  const term = answer === null ? null : optionalOf(answer.copied, answer.nullable);
  return {
    items: [],
    proof: new InheritedProof(
      term,
      term !== null && answer?.own === true,
      term !== null && answer?.valueTyped === true,
      admission.work,
    ),
  };
}

/** The term a scan of `reader` waits on: `key`'s proof's, none where the two wait on each other (`join`). */
function* waitOn(
  admission: Admission,
  reader: CanonicalKey,
  key: CanonicalKey,
): Work<TypeTerm | null> {
  const { proof, open } = yield* admission.pass.solver.proven(inheritedProof(admission, key));
  if (open) {
    join(admission, proofKey(reader), reader, key);
    return null;
  }
  if (proof !== null) admission.inheritedOwn.set(key, proof.own);
  if (proof?.valueTyped === true) admission.inheritedValueTyped.add(key);
  return proof?.term ?? null;
}

/**
 * `inheritedAt`'s resolution of a key within the deepest path a written type reaches: its inherited proof's term, read
 * as one top-level run (#1072), and the proof's own-level bit recorded for the scans that read it (#1901).
 */
function resolveInherited(admission: Admission, asked: Key): TypeTerm | null {
  const key = canonicalKey(admission.pass.contract, asked);
  settleCyclesIfForgotten(admission);
  let proof: InheritedProof | null;
  try {
    ({ proof } = admission.run(admission.pass.solver.proven(inheritedProof(admission, key))));
  } catch (error) {
    // (a run that stopped leaves its unfinished proofs forgotten: their joins with them)
    settleCycles(admission);
    throw error;
  }
  if (proof !== null) admission.inheritedOwn.set(key, proof.own);
  if (proof?.valueTyped === true) admission.inheritedValueTyped.add(key);
  return proof?.term ?? null;
}

/**
 * A key's own scan, an inherited proof's run (`inheritedProof`): past a wrapper what the wrapper's read does below it
 * (`wrapped`), through a copy above it that copy's place's answer (`answerOf`), else its inputs' scan (`scanAt`);
 * `null` where no store reaches it.
 */
function* scanOf(admission: Admission, next: CanonicalKey): Inheriting<WaitingAnswer> {
  const { contract } = admission.pass;
  const place = keyPlace(next);
  const cursor = isKeyId(next) ? next : null;
  const path = isKeyId(next) ? null : keyPath(next);
  const id = (): number => (cursor !== null ? keyIdPath(cursor) : contract.pathIdOf(path!));
  const first = cursor !== null ? keyIdFirst(contract, cursor) : (path![0] ?? null);
  const frontier = positions() ? yield* wrappedFrontier(admission, place, id, first) : null;
  const scan =
    frontier !== null
      ? wrapped(admission, next, place, path ?? id(), first!, frontier, () =>
          ownScanOf(admission, next),
        )
      : ownScanOf(admission, next);
  return scan === null ? null : yield* scan;
}

/** `scanOf` past every wrapper: a copy above it, else its inputs' scan (`scanAt`). */
function ownScanOf(admission: Admission, next: CanonicalKey): Inheriting<WaitingAnswer> | null {
  const { contract } = admission.pass;
  const place = keyPlace(next);
  if (isKeyId(next)) {
    // (a cursor's place answers through no copy above it unless its forest says so: then its steps made)
    const through = passThroughKey(admission, place, next);
    if (through !== place)
      return answerOf(
        admission,
        keptKeyAtRef(contract, through, spanRef(contract, keyIdPath(next))),
      );
    const inputs = inputsAt(admission, { root: place, key: next });
    return inputs === null ? null : scanAt(admission, inputs.direct, inputs.prefixes, next);
  }
  const path = keyPath(next);
  // (a place that answers through a copy above it asks that copy's place, nothing scanned)
  const through = passThrough(admission, place, path);
  if (through !== place) return answerOf(admission, keptKeyAt(contract, through, path));
  const inputs = inputsOf(admission, place, path);
  return inputs === null ? null : scanAt(admission, inputs.direct, inputs.prefixes, next);
}

/**
 * Where a key's inherited type stands past wrappers (`Contract.wrapperHop`): the read its path's last wrapper holds,
 * with the path below it, when its first step passes one and each wrapper on the way is one for the earliest
 * contribution's scan too (`scanHop`); `null` where the first step passes none. Once per place and path (by its id),
 * from its parent's.
 */
function* wrappedFrontier(
  admission: Admission,
  place: PlaceId,
  path: () => number,
  first: string | null,
): Reads<Frontier | null> {
  if (first === null || (yield* scanHop(admission, place, first)) === null) return null;
  const { contract } = admission.pass;
  const ids: number[] = [path()];
  // (up to the nearest path known, then each one step below its parent's)
  for (let id = ids[0]!; !admission.frontiers.has(joinParts(place, id)) && id > 0;) {
    id = contract.pathParent(id);
    ids.push(id);
  }
  for (let index = ids.length - 1; index >= 0; index -= 1) {
    const id = ids[index]!;
    const memoKey = joinParts(place, id);
    if (admission.frontiers.has(memoKey)) continue;
    keepText(admission.work, memoKey.length);
    if (id === 0) {
      admission.frontiers.set(memoKey, { place, read: null, rest: 0 });
      continue;
    }
    const above = admission.frontiers.get(joinParts(place, contract.pathParent(id)))!;
    const step = contract.pathLast(id);
    const hop = above.rest === 0 ? yield* scanHop(admission, above.place, step) : null;
    admission.frontiers.set(
      memoKey,
      hop === null
        ? { place: above.place, read: above.read, rest: contract.pathStep(above.rest, step) }
        : { place: hop.binding, read: hop.read, rest: 0 },
    );
  }
  return admission.frontiers.get(joinParts(place, ids[0]!))!;
}

/**
 * A wrapper's step as the earliest contribution's scan reads it (`scanAt`), or `null`: the binding is a wrapper at
 * the step (`Contract.wrapperHop`) whose declaration is its key's one eligible store, no other definition's class, and
 * its literal's stops at the step are the read's own (a written stop where its binding is written or inherits one, and
 * its value), none at the literal's root or below the read. So the scan of a key `place|step·rest` finds the read's
 * written type at the rest first, before its value, and else decides by values: its inherited type is the read's
 * binding's at the rest (`inheritedInto`), optional where the declaration's value there holds `null`. Once per place and
 * step.
 */
function* scanHop(
  admission: Admission,
  place: PlaceId,
  step: string,
): Reads<{ readonly binding: PlaceId; readonly read: PlaceId; readonly decl: Definition } | null> {
  const memoKey = joinParts(place, step);
  const known = admission.scanHops.get(memoKey);
  if (known !== undefined) return known;
  keepText(admission.work, memoKey.length);
  const { program, contract } = admission.pass;
  program.work.charge("checks");
  let found: {
    readonly binding: PlaceId;
    readonly read: PlaceId;
    readonly decl: Definition;
  } | null = null;
  const hop = contract.wrapperHop(place, step);
  const binding = hop === null ? undefined : program.occurrenceOf.get(hop.read);
  if (hop !== null && binding !== undefined) {
    const root = keyOf(place, []);
    const eligible = wholeOf(admission, root, false);
    const stops = yield* stopsOfRead(admission, hop.literal, hop.decl.node);
    const own = (list: readonly Stop[] | undefined): boolean =>
      list === undefined ||
      list.every(
        (stop) =>
          stop.value === hop.read && stop.strip.length === 0 && stop.via === null && !stop.deep,
      );
    const beside = stopSteps(admission, stops);
    if (
      eligible.length === 1 &&
      eligible[0] === hop.decl &&
      !admission.members.has(hop.decl) &&
      !admission.pass.definitions.deadArguments.has(root) &&
      passThrough(admission, place, [step]) === place &&
      own(stops.written.get(step)) &&
      own(stops.values.get(step)) &&
      !beside.root &&
      !beside.deeper.has(step)
    )
      found = { binding, read: hop.read, decl: hop.decl };
  }
  admission.scanHops.set(memoKey, found);
  return found;
}

/**
 * A walk's written and value stops by their paths' first steps (`scanHop`): whether one stands at the root, and the
 * first steps of the paths of two steps or more. Once per walk.
 */
function stopSteps(
  admission: Admission,
  stops: Stops,
): { readonly root: boolean; readonly deeper: ReadonlySet<string> } {
  const known = admission.pass.receivingDomain.stopSteps.get(stops);
  if (known !== undefined) return known;
  let root = false;
  const deeper = new Set<string>();
  for (const map of [stops.written, stops.values])
    for (const text of map.keys()) {
      admission.pass.program.work.charge("checks");
      if (text === "") root = true;
      else if (text.includes(".")) deeper.add(text.slice(0, text.indexOf(".")));
    }
  keep(admission.work, 1 + deeper.size);
  const found = { root, deeper };
  admission.pass.receivingDomain.stopSteps.set(stops, found);
  return found;
}

/**
 * A key's scan past wrappers (`inheritedAt`): its frontier's written type at the rest (the read's binding's own,
 * or what it inherits there, `inheritedInto`, into the key's decision), optional where the key's declaration's value at
 * the path holds `null`; each wrapper's scan on the way gives what the one below it does, its value's kinds the same at
 * every one of them, which the value side's position through the same wrappers proves (`Values.valuePosition`). Where it
 * does not, the key's own scan (`own`).
 */
function* wrapped(
  admission: Admission,
  key: Key,
  place: PlaceId,
  path: readonly string[] | number,
  first: string,
  frontier: Frontier,
  own: () => Inheriting<WaitingAnswer> | null,
): Inheriting<{
  readonly copied: TypeTerm | null;
  readonly nullable: boolean;
  readonly own?: boolean;
} | null> {
  const { program, values, contract } = admission.pass;
  // (the hop the frontier found, known by then)
  const decl = admission.scanHops.get(joinParts(place, first))!.decl;
  const position = () =>
    typeof path === "number"
      ? values.valuePositionAt(decl.value!, decl.node, path)
      : values.valuePosition(decl.value!, decl.node, path);
  const value = yield* read(() => admission.run(position()), position);
  const at = value.proof;
  if (
    at === null ||
    !at.hopped ||
    at.read !== frontier.read ||
    at.rest !== frontier.rest ||
    frontier.read === null
  ) {
    const steps = own();
    return steps === null ? null : yield* steps;
  }
  const rest = contract.pathSteps(frontier.rest);
  const written = writtenOf(program.place(frontier.place).kind);
  const inherited = { value: false };
  const copied =
    written !== null
      ? permittedAt(written, rest)
      : admission.inheriting.has(frontier.place)
        ? yield* inheritedInto(admission, frontier.place, rest, key, inherited)
        : null;
  if (copied === null) return null;
  return {
    copied,
    nullable: typeTags(copied).includes("null") || value.items.some((item) => item.tag === "null"),
    own: written !== null ? rest.length === 0 : inherited.value,
  };
}

/** A computation run outside a resolution: each inherited type it waits on resolved by `inheritedAt` first. */
export function drive<T>(admission: Admission, steps: Inheriting<T>): T {
  let step: IteratorResult<CanonicalKey | Read, T> = steps.next();
  while (step.done !== true)
    step = steps.next(
      isRead(step.value) ? step.value.now() : inheritedAtKey(admission, step.value),
    );
  return step.value;
}

/** Another key's inherited type as a scan's answer (`inheritedAt`'s `passThrough`), waited on. */
function* answerOf(
  admission: Admission,
  key: CanonicalKey,
): Inheriting<{
  readonly copied: TypeTerm | null;
  readonly nullable: boolean;
  readonly own?: boolean;
} | null> {
  // EVIDENCE: invariant: a key yielded is resumed with its inherited type.
  const term = (yield key) as TypeTerm | null;
  return term === null
    ? null
    : { copied: term, nullable: false, own: admission.inheritedOwn.get(key) === true };
}
