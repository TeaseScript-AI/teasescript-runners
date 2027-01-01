// A prefix's whole stores, which every key below it shares, and the copy rings that cut them.

import type { PlaceId } from "../../../graph.js";
import {
  type CanonicalKey,
  isKeyId,
  keptKeyBelowIn,
  keyDepthIn,
  keyStepsIn,
  someStep,
  stepsArray,
  stepsPrefixText,
} from "../key-ids.js";
import { dictList } from "../../method-categories.js";
import { keepText, keptSteps, keptText } from "../../budget.js";
import type { Contract } from "../../contract.js";
import { keyOf, keyOfText, keyPlace, type Definition, type Key } from "../../definitions.js";
import { firstWriter, REASON } from "../../items.js";
import { copyOnly, testedRead } from "../identity.js";
import { ingressLeafOf } from "../ingress.js";
import { holderAt } from "../marks.js";
import type {
  EntryDraft,
  IdentityWork,
  PrefixEntry,
  PrefixFrame,
  PrefixStores,
  SubLayer,
} from "../model.js";
import { aliasLayer, projectedLayer } from "./layers.js";
import { amend, Retained, retainedModule } from "../../retained/retained.js";

/**
 * Each contract's copy-ring stops: per copy-only place its copies reach, whether it is a stop of a cycle of whole copies
 * (`ringStop`); kept as long as the contract (a pass's).
 */
const RINGS = retainedModule<Contract, Map<PlaceId, boolean>>("stores.RINGS", "weakMap");

function copyRingsOf(contract: Contract): Map<PlaceId, boolean> {
  let rings = RINGS().get(contract);
  if (rings === undefined) RINGS().set(contract, (rings = Retained.map("stores.rings")));
  return rings;
}

/** The root a store copies whole, where the copy is followed into its source's stores; `null` for any other store. */
function copiedRoot(contract: Contract, d: Definition): PlaceId | null {
  const { program, lists, guards } = contract.pass;
  if (!lists.kept(d) || d.kind !== "whole" || d.how === "parameter default") return null;
  if (d.how === "argument") {
    const parameter = program.place(d.place).kind;
    if (
      parameter.kind === "parameter" &&
      parameter.written === null &&
      !contract.pass.summaries.singleSite(d.fn)
    )
      return null;
  }
  const copied = contract.copiedKey(d.value!);
  if (copied === null || keyDepthIn(contract, copied) > 0 || guards.guardedRead(d.value!))
    return null;
  return copyOnly(contract, keyPlace(copied)) ? keyPlace(copied) : null;
}

/**
 * Whether `place` is a stop of a cycle of whole copies, whose copy is an entry of its key: Tarjan's components over the
 * copies `copiedRoot` follows, on an explicit stack, each place once per pass. In a cycle a member with one kept store at
 * its root (the copy of another member) is a link, every other a stop: the cut every entry into the cycle takes at once.
 */
function ringStop(contract: Contract, place: PlaceId): boolean {
  const rings = copyRingsOf(contract);
  const known = rings.get(place);
  if (known !== undefined) return known;
  if (!copyOnly(contract, place)) {
    rings.set(place, false);
    return false;
  }
  const { definitions, lists } = contract.pass;
  const work = contract.pass.program.work;
  const index = new Map<PlaceId, number>();
  const low = new Map<PlaceId, number>();
  const held = new Set<PlaceId>();
  const order: PlaceId[] = [];
  const frames: { readonly at: PlaceId; readonly to: readonly PlaceId[]; next: number }[] = [];
  const rootsOf = (at: PlaceId): PlaceId[] => {
    const to: PlaceId[] = [];
    for (const d of definitions.byKey.get(keyOf(at, [])) ?? []) {
      work.charge("invSteps");
      const root = copiedRoot(contract, d);
      if (root !== null) to.push(root);
    }
    return to;
  };
  const visit = (at: PlaceId): void => {
    const number = index.size;
    index.set(at, number);
    low.set(at, number);
    held.add(at);
    order.push(at);
    frames.push({ at, to: rootsOf(at), next: 0 });
  };
  visit(place);
  while (frames.length > 0) {
    const top = frames.at(-1)!;
    if (top.next < top.to.length) {
      const to = top.to[top.next++]!;
      work.charge("invSteps");
      if (rings.has(to)) continue;
      if (!index.has(to)) visit(to);
      else if (held.has(to)) low.set(top.at, Math.min(low.get(top.at)!, index.get(to)!));
      continue;
    }
    frames.pop();
    const lowest = low.get(top.at)!;
    if (frames.length > 0) {
      const parent = frames.at(-1)!.at;
      low.set(parent, Math.min(low.get(parent)!, lowest));
    }
    if (lowest !== index.get(top.at)) continue;
    const members: PlaceId[] = [];
    for (;;) {
      const member = order.pop()!;
      held.delete(member);
      members.push(member);
      if (member === top.at) break;
    }
    const stops = new Set<PlaceId>();
    if (members.length > 1 || top.to.includes(top.at)) {
      // (a link has one kept store at its root, the copy of another member; every other member is a stop)
      for (const member of members) {
        let kept = 0;
        for (const d of definitions.byKey.get(keyOf(member, [])) ?? []) {
          work.charge("invSteps");
          if (lists.kept(d)) kept += 1;
        }
        if (kept !== 1) stops.add(member);
      }
    }
    for (const member of members) rings.set(member, stops.has(member));
  }
  return rings.get(place)!;
}

const FEEDING = retainedModule<Contract, Set<PlaceId>>("stores.FEEDING", "weakMap");

/**
 * #3844: whether a value stored into `place` may reach a cycle of copies (`p = p.q` joins `p` to itself; a copy into a
 * part, `p.q = r`, joins `r` to `p`): such a cycle's reads are pushed or cut (`frontier.ts`, `ringStop`), which hold no
 * proof, so a tested copy into such a place stays its source's key entry and its test's guard (V30 §12's first direct
 * use). The places that do, once per pass: Tarjan's components over the copies, then the places reaching a cyclic one.
 */
function feedsCycle(contract: Contract, place: PlaceId): boolean {
  let feeding = FEEDING().get(contract);
  if (feeding === undefined) {
    FEEDING().set(contract, (feeding = Retained.set("stores.feeding")));
    const { definitions, lists } = contract.pass;
    const work = contract.pass.program.work;
    const into = new Map<PlaceId, PlaceId[]>();
    const from = new Map<PlaceId, PlaceId[]>();
    for (const list of definitions.byKey.values())
      for (const d of list) {
        work.charge("invSteps");
        if (!lists.kept(d) || d.kind !== "whole" || d.value === undefined) continue;
        const copied = contract.copiedKey(d.value);
        if (copied === null) continue;
        const source = keyPlace(copied);
        (into.get(source) ?? into.set(source, []).get(source)!).push(d.place);
        (from.get(d.place) ?? from.set(d.place, []).get(d.place)!).push(source);
      }
    const index = new Map<PlaceId, number>();
    const low = new Map<PlaceId, number>();
    const held = new Set<PlaceId>();
    const order: PlaceId[] = [];
    const cyclic: PlaceId[] = [];
    for (const start of into.keys()) {
      if (index.has(start)) continue;
      const frames: { readonly at: PlaceId; next: number }[] = [];
      const visit = (at: PlaceId): void => {
        index.set(at, index.size);
        low.set(at, index.get(at)!);
        held.add(at);
        order.push(at);
        frames.push({ at, next: 0 });
      };
      visit(start);
      while (frames.length > 0) {
        const top = frames.at(-1)!;
        const to = into.get(top.at) ?? [];
        if (top.next < to.length) {
          const next = to[top.next++]!;
          work.charge("invSteps");
          if (!index.has(next)) visit(next);
          else if (held.has(next)) low.set(top.at, Math.min(low.get(top.at)!, index.get(next)!));
          continue;
        }
        frames.pop();
        if (frames.length > 0) {
          const parent = frames.at(-1)!.at;
          low.set(parent, Math.min(low.get(parent)!, low.get(top.at)!));
        }
        if (low.get(top.at) !== index.get(top.at)) continue;
        // (a component's members one at a time, each charged: a wide one spread into a call overflows the stack)
        const members: PlaceId[] = [];
        for (;;) {
          work.charge("invSteps");
          const member = order.pop()!;
          held.delete(member);
          members.push(member);
          if (member === top.at) break;
        }
        if (members.length > 1 || to.includes(top.at))
          for (const member of members) {
            work.charge("invSteps");
            cyclic.push(member);
          }
      }
    }
    // (the places a cyclic one is reached from, it included)
    for (const at of cyclic) feeding.add(at);
    for (let next = 0; next < cyclic.length; next += 1)
      for (const source of from.get(cyclic[next]!) ?? []) {
        work.charge("invSteps");
        if (feeding.has(source)) continue;
        feeding.add(source);
        cyclic.push(source);
      }
  }
  return feeding.has(place);
}

/**
 * long-comment -- invariant: the entries a prefix's whole stores make, and where a cycle of copies is cut
 * The whole stores of a prefix, which every key below it shares (`state = preset` stored k times and read at k fields
 * is k stores, not k × k): one entry per source identity; a copied place that holds nothing but whole stores and has at
 * most one entry (an alias) is replaced by that entry; an add is an entry of its element, a clear or a removal one of
 * emptiness; an argument of an unwritten parameter without one live non-recursive call site (`singleSite`) is a
 * deferred unknown. An explicit stack, memoised per pass. A cycle of whole copies is cut at its stops at once
 * (`ringStop`): a copy of a stop stays an entry of its key, which the solver's fixpoint then closes, so each member's
 * stores are one answer, whichever place entered the cycle; any other key still open (a copy cycle through a
 * projection) stays an entry, cut there.
 */
export function prefixStores(contract: Contract, asked: Key): PrefixStores {
  const prefix = contract.canonicalKey(asked);
  if (!contract.prefix.has(prefix)) contract.settle(prefixWork(contract, prefix));
  return contract.prefix.get(prefix)!;
}

export function* prefixWork(contract: Contract, prefix: CanonicalKey): IdentityWork {
  if (contract.prefix.has(prefix)) return;
  const { program, definitions, lists, guards } = contract.pass;
  const work = program.work;
  const frame = (pk: CanonicalKey): PrefixFrame =>
    Retained.record<PrefixFrame>("Contract.discovering", {
      pk,
      defs: definitions.byKey.get(pk) ?? [],
      i: 0,
      out: Retained.array("Contract.discovering.out"),
      seen: Retained.map("Contract.discovering.seen"),
      w: null,
      d: null,
      inherit: null,
      inheritedBy: Retained.set("Contract.discovering.inheritedBy"),
      also: Retained.map("Contract.discovering.also"),
      ck: null,
      proj: null,
      inner: undefined,
      other: false,
      cut: false,
    });
  const entryId = (e: EntryDraft): string =>
    e.key !== undefined
      ? contract.keyIdentity(e.key).id
      : e.unk !== undefined
        ? `u${e.unk}`
        : e.empty === true
          ? e.keptType === true
            ? "k"
            : "e"
          : e.elem !== undefined
            ? `a${contract.structureOf(e.elem)}@${keptText(contract.work, e.at ?? [])}`
            : `${contract.structureOf(e.value!)}@${keptText(contract.work, e.at ?? [])}`;
  const add = (f: PrefixFrame, e: EntryDraft): void => {
    work.charge("invSteps");
    // (#3844: the copies a type test may prove a kind of, one entry per source apart from its other stores)
    const proved = e.proof !== undefined || e.proofs !== undefined;
    const id = proved ? `${entryId(e)}#proved` : entryId(e);
    const w = e.w !== undefined ? e.w : f.w;
    const value = e.elem ?? e.value;
    const leaf =
      (value !== undefined && e.at === undefined) || e.elem !== undefined
        ? ingressLeafOf(contract, value!)
        : undefined;
    const ingress = leaf === undefined ? e.ingress : program.scope.ingress.union(e.ingress, leaf);
    const index = f.seen.get(id);
    if (index === undefined) {
      f.seen.set(id, f.out.length);
      contract.facts.prefixEntries += 1;
      // its marks: its identity's holder; a stored value at a path is that value's holder lifted there
      const holder =
        e.key !== undefined
          ? contract.keyIdentity(e.key).holder
          : e.elem !== undefined
            ? contract.identityOf(e.elem).holder
            : e.value !== undefined
              ? holderAt(contract, contract.identityOf(e.value).holder, e.at ?? [])
              : null;
      f.out.push(
        Retained.record<PrefixEntry>("Contract.prefix.entry", {
          ...(e.key !== undefined ? { key: e.key } : {}),
          ...(e.unk !== undefined ? { unk: e.unk } : {}),
          ...(e.empty === true ? { empty: true as const } : {}),
          ...(e.keptType === true ? { keptType: true as const } : {}),
          ...(e.elem !== undefined ? { elem: e.elem } : {}),
          ...(e.value !== undefined ? { value: e.value } : {}),
          ...(e.at !== undefined ? { at: e.at } : {}),
          w,
          ds: Retained.set("Contract.prefix.entry.ds", [f.d]),
          holder,
          guarded: e.guarded === true,
          ingress,
        }),
      );
    } else {
      const entry = f.out[index]!;
      entry.ds.add(f.d);
      entry.w = firstWriter(entry.w, w);
      if (e.guarded === true) entry.guarded = true;
      if (ingress !== undefined)
        entry.ingress = program.scope.ingress.union(entry.ingress, ingress);
    }
    if (proved) {
      const entry = f.out[f.seen.get(id)!]!;
      amend(entry);
      entry.among = (entry.among ?? 0) + (e.among ?? 1);
      if (e.proof !== undefined) {
        if (guards.guardedRead(e.proof)) prove(entry, "", e.proof);
        for (const path of guards.guardedBelowRead(e.proof)) prove(entry, path, e.proof);
      }
      for (const [path, reads] of e.proofs ?? [])
        for (const read of reads) prove(entry, path, read);
    }
  };
  // #3844: a read a type test may prove a kind of, indexed at a path below its entry that a test of it guards
  const prove = (entry: PrefixEntry, path: string, read: PlaceId): void => {
    work.charge("invSteps");
    const proofs = (entry.proofs ??= Retained.held(
      entry,
      Retained.map<string, PlaceId[]>("Contract.prefix.entry.proofs"),
    ));
    const reads = proofs.get(path);
    if (reads === undefined)
      proofs.set(path, Retained.array("Contract.prefix.entry.proofs[]", [read]));
    else reads.push(read);
  };
  // an entry with the identities it reads computed first
  const adding = function* (contract: Contract, f: PrefixFrame, e: EntryDraft): IdentityWork {
    yield* contract.ready(e);
    add(f, e);
  };
  // an inherited layer is shared, never copied; a further one, a join of two copies, is referenced beside it with the
  // stores that brought it, never flattened per destination
  const addSubs = (f: PrefixFrame, layer: SubLayer | null): void => {
    if (layer === null) return;
    work.charge("invSteps");
    if (f.inherit === null || f.inherit === layer) {
      f.inherit = layer;
      f.inheritedBy.add(f.d);
      return;
    }
    let defs = f.also.get(layer);
    if (defs === undefined) {
      f.also.set(layer, (defs = Retained.set("Contract.discovering.also[]")));
      contract.facts.prefixEntries += 1;
    }
    defs.add(f.d);
  };
  const open = new Set<CanonicalKey>([prefix]);
  const stack: PrefixFrame[] = [];
  const push = (f: PrefixFrame): void => {
    stack.push(f);
    if (!contract.discovering.has(f.pk)) contract.discovering.set(f.pk, f);
  };
  push(frame(prefix));
  while (stack.length > 0) {
    const f = stack.at(-1)!;
    if (f.inner !== undefined && f.proj !== null) {
      // a projected copy (`state.stats = preset7.stats`): an alias root is replaced by its target at the path, its
      // own stores below the path kept apart, so k such copies are one entry, not k entries asked at every property
      const inner = f.inner;
      const projection = f.proj;
      f.inner = undefined;
      f.proj = null;
      const copiedPlace = keyPlace(f.ck!);
      // the root's own stores below it only (rescanned below at the path), no source inherited through the alias
      const ownSubsOnly =
        inner.also.length === 0 &&
        (inner.subs === null || inner.subs.only === keyOf(copiedPlace, []));
      const e = inner.list.length === 1 && !inner.other && ownSubsOnly ? inner.list[0]! : null;
      if (e === null || (e.key === undefined && e.value === undefined))
        yield* adding(contract, f, { key: f.ck! });
      else {
        yield* adding(contract, f, {
          ...(e.key !== undefined
            ? { key: keptKeyBelowIn(contract, e.key, projection) }
            : {
                value: e.value!,
                at: keptSteps(contract.work, e.at ?? [], stepsArray(projection)),
              }),
          ...(e.guarded ? { guarded: true } : {}),
          ingress: e.ingress,
        });
        // a source's own stores below the path, listed once per source and path and shared by every prefix that
        // copies it there
        addSubs(f, projectedLayer(contract, copiedPlace, projection));
      }
      continue;
    }
    // an alias (at most one entry) is replaced, with its own stores below the root kept apart by their first step
    // (a preset changed in one field); a longer list stays one entry, so copies of it do not copy it
    if (f.inner !== undefined) {
      const inner = f.inner;
      f.inner = undefined;
      if (inner.list.length > 1 || inner.other) yield* adding(contract, f, { key: f.ck! });
      else {
        // the copied entries keep their identity, so their marks are their holders: nothing to carry
        for (const e of inner.list) {
          work.charge("invSteps");
          yield* adding(contract, f, { ...e, w: f.w, guarded: e.guarded, ingress: e.ingress });
        }
        // the source's own stores below its root over the layers it inherits and joins, one layer per source shared
        // by its copies (k copies of a source edited at k fields are k inheritances, not k × k listings)
        addSubs(f, aliasLayer(contract, inner, keyPlace(f.ck!)));
      }
    }
    if (f.i < f.defs.length) {
      const d = f.defs[f.i++]!;
      work.charge("invSteps");
      if (!lists.kept(d)) continue;
      f.w = definitions.writerOf(d);
      f.d = d;
      if (d.kind === "const" || d.kind === "possible") {
        f.other = true;
        yield* adding(contract, f, { unk: REASON.opaque });
        continue;
      }
      if (d.kind === "add") {
        f.other = true;
        // an add's marks stand below the inserted value
        const source = yield* contract.needValue(d.value!);
        yield* adding(contract, f, {
          elem: d.value!,
          at: d.how === "elements" ? ["element"] : [],
          guarded: source.guarded,
        });
        continue;
      }
      if (d.kind !== "whole") {
        f.other = true;
        yield* adding(contract, f, {
          empty: true,
          ...(d.kind === "weaken" ? { keptType: true as const } : {}),
        });
        continue;
      }
      if (d.how === "argument" || d.how === "parameter default") {
        const parameter = program.place(d.place).kind;
        const deferred =
          parameter.kind === "parameter" &&
          parameter.written === null &&
          !contract.pass.summaries.singleSite(d.fn);
        // a single non-recursive call's binding is exact, its argument's and its default's alike; an exact argument
        // that copies a record is a copy of it, as a `let` is, shared by every field below it
        if (d.how === "parameter default" || deferred || contract.copiedKey(d.value!) === null) {
          f.other = true;
          if (deferred) yield* adding(contract, f, { unk: REASON.deferred });
          const source = yield* contract.needValue(d.value!);
          yield* adding(contract, f, { value: d.value!, guarded: source.guarded });
          continue;
        }
      }
      const copied = contract.copiedKey(d.value!);
      if (copied === null) {
        // a call's result is its callee's result key: k stores of one function's result, one entry
        const result = contract.resultKey(d.value!);
        yield* adding(contract, f, result !== null ? { key: result } : { value: d.value! });
        continue;
      }
      // (a read a type test may prove a kind of, at its path or below it, is its source's key entry with the read as
      // its proof: the entry answers a path a test of the read guards with what the test proves, #3844), unless the
      // place may reach a cycle of copies (`feedsCycle`) or is a parameter or a result: a call's transfer keeps its
      // guard (the transfer cut)
      const kind = program.place(keyPlace(prefix)).kind.kind;
      if (
        kind !== "parameter" &&
        kind !== "result" &&
        testedRead(contract, d.value!) &&
        !feedsCycle(contract, keyPlace(prefix))
      ) {
        const source = yield* contract.needValue(d.value!);
        yield* adding(contract, f, {
          key: source.key ?? copied,
          guarded: guards.guardedRead(d.value!),
          proof: d.value!,
        });
        continue;
      }
      if (guards.guardedRead(d.value!)) {
        const source = yield* contract.needValue(d.value!);
        yield* adding(contract, f, { key: source.key!, guarded: true });
        continue;
      }
      // (#4007, clause 1: an index read's entry stays the read, not its literal's aggregate, so its valuation can take
      // the selected cell, `Values.indexedCell`)
      if (contract.pass.values.canReadIndexedCell(d.value!)) {
        yield* adding(contract, f, { value: d.value! });
        continue;
      }
      // a copy of a record with a tested key below it is a mark of its source's holder
      // (collected once), looked up at the read of each path; the entry stays its source's
      const path = keyStepsIn(contract, copied);
      if (path.length > 0) {
        const root = contract.keyAt(keyPlace(copied), []);
        let direct = false;
        // (a cursor's keys below its place's own key hold no definition: its family's shape requires it)
        for (let length = 1; length <= path.length && !direct && !isKeyId(copied); length += 1) {
          work.charge("invSteps");
          if (
            (
              definitions.byKey.get(keyOfText(keyPlace(copied), stepsPrefixText(path, length))) ??
              []
            ).length > 0
          )
            direct = true;
        }
        // (a copy of a cycle's stop is its key's entry wherever the cycle is entered, never a cut)
        // (a copy through a `values` step, a dict's or an object's own, is its key's entry: a dict's entry stores
        // define its elements, `d.element`, never `d.values.element`, so a store below the path is never found by its
        // spelling)
        const stop = ringStop(contract, keyPlace(copied));
        if (
          direct ||
          stop ||
          open.has(root) ||
          !copyOnly(contract, keyPlace(copied)) ||
          someStep(path, (step) => dictList(step) === "values")
        ) {
          if (open.has(root) && !stop) f.cut = true;
          yield* adding(contract, f, { key: copied });
          continue;
        }
        f.ck = copied;
        // (the frame keeps the copied key's path while its source's layer is walked, charged as kept)
        keepText(contract.work, copied.length);
        f.proj = path;
        const memoised = contract.prefix.get(root);
        if (memoised !== undefined) {
          f.inner = memoised;
          continue;
        }
        open.add(root);
        push(frame(root));
        continue;
      }
      const stop = ringStop(contract, keyPlace(copied));
      if (stop || open.has(copied) || !copyOnly(contract, keyPlace(copied))) {
        if (open.has(copied) && !stop) f.cut = true;
        yield* adding(contract, f, { key: copied });
        continue;
      }
      f.ck = copied;
      const memoised = contract.prefix.get(copied);
      if (memoised !== undefined) {
        f.inner = memoised;
        continue;
      }
      open.add(copied);
      push(frame(copied));
      continue;
    }
    stack.pop();
    open.delete(f.pk);
    if (contract.discovering.get(f.pk) === f) contract.discovering.delete(f.pk);
    const stores: PrefixStores = {
      list: f.out,
      subs: f.inherit,
      other: f.other,
      inheritedBy: f.inheritedBy,
      also: [...f.also].map(([layer, defs]) => ({ layer, defs })),
      cut: f.cut,
    };
    // a result cut at an open copy cycle (a cycle through a projection, or of links alone) depends on where the query
    // entered it: kept only for its own query, so every order gives one answer
    if (!stores.cut || stack.length === 0) contract.prefix.set(f.pk, stores);
    else stack.at(-1)!.cut = true;
    if (stack.length > 0) stack.at(-1)!.inner = stores;
  }
}
