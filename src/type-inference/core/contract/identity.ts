import type { PlaceId } from "../../graph.js";
import { keepText, keptSteps, pathText } from "../budget.js";
import type { Contract } from "../contract.js";
import { keptKey, keyOf, keyPath, keyPlace, type Key } from "../definitions.js";
import {
  type CanonicalKey,
  isKeyId,
  keptKeyBelowIn,
  keyBelowIn,
  keyStepsIn,
  stepsArray,
} from "./key-ids.js";
import { methodCategory } from "../method-categories.js";
import type { AnalysisInput } from "../region/input.js";
import { holderAt, holderOfKey, newHolder } from "./marks.js";
import type { Identity, IdentityWork, PrefixEntry, StoredChoiceKeys } from "./model.js";
import { writtenOf } from "./terms.js";
import { Retained, retainedModule } from "../retained/retained.js";

// The one identity function: the key a value copies, a key's and a value's source identity, structures.

interface IdentityMemos {
  readonly aliases: Map<PlaceId, { readonly key: Key; readonly guarded: boolean }>;
  /** A carrier value's identity by its shape (`identityWork`), interned. */
  readonly carrierIds: Map<string, string>;
  placeKeys: Map<PlaceId, Key[]> | null;
  storedChoiceKeys: StoredChoiceKeys | null;
  subFirst: Map<PlaceId, Set<string>> | null;
  /** Per projection, the key it copies, or `null` (`copiedKey`). */
  readonly copiedKeys: Map<PlaceId, CanonicalKey | null>;
  /** Per proved entry, its proofs' signature, interned (`proofSignature`). */
  readonly signatures: Map<PrefixEntry, string>;
}

const IDENTITY_MEMOS = retainedModule<Contract, IdentityMemos>(
  "identity.IDENTITY_MEMOS",
  "weakMap",
);

function identityMemosOf(contract: Contract): IdentityMemos {
  let memos = IDENTITY_MEMOS().get(contract);
  if (memos === undefined)
    IDENTITY_MEMOS().set(
      contract,
      (memos = Retained.record<IdentityMemos>("identity.IDENTITY_MEMOS[]", {
        aliases: Retained.map("identity.aliases"),
        carrierIds: Retained.map("identity.carrierIds"),
        placeKeys: null,
        storedChoiceKeys: null,
        subFirst: null,
        copiedKeys: Retained.map("identity.copiedKeys"),
        signatures: Retained.map("identity.signatures"),
      })),
    );
  return memos;
}

/** The key a value copies, through its projections: `seed.f0` reads `seed|f0`; `null` for no read. */
export function copiedKey(contract: Contract, value: PlaceId): CanonicalKey | null {
  const { copiedKeys } = identityMemosOf(contract);
  const { program } = contract.pass;
  const binding = program.occurrenceOf.get(value);
  if (binding !== undefined) return contract.keyAt(binding, []);
  // (a projection's key is its owner's and its step, once per projection, never its whole chain again)
  const known = copiedKeys.get(value);
  if (known !== undefined) return known;
  const pending: PlaceId[] = [];
  let current = value;
  let below: CanonicalKey | null = null;
  for (;;) {
    const projection = program.projOf.get(current);
    if (projection === undefined || projection.step.op === "iteration") {
      below = null;
      break;
    }
    program.work.charge("invSteps");
    pending.push(current);
    const owner = program.occurrenceOf.get(projection.owner);
    const memo = owner === undefined ? copiedKeys.get(projection.owner) : undefined;
    if (owner !== undefined || memo !== undefined) {
      below = owner !== undefined ? contract.keyAt(owner, []) : memo!;
      break;
    }
    current = projection.owner;
  }
  for (let index = pending.length - 1; index >= 0; index -= 1) {
    const at = pending[index]!;
    // (a wrapper's family's key its owner's cursor's child: `keyBelowIn`)
    if (below !== null) below = keptKeyBelowIn(contract, below, [program.projOf.get(at)!.step.key]);
    contract.keep(1);
    copiedKeys.set(at, below);
  }
  return pending.length === 0 ? null : (copiedKeys.get(value) ?? null);
}

/** A call's result read further (`snapshot()`, `snapshot().data`): the callee's result key, else `null`. */
export function resultKey(contract: Contract, value: PlaceId): Key | null {
  const { program } = contract.pass;
  const steps: string[] = [];
  let current = value;
  for (let projection = program.projOf.get(current); projection !== undefined;) {
    if (projection.step.op === "iteration") return null;
    program.work.charge("invSteps");
    steps.push(projection.step.key);
    current = projection.owner;
    projection = program.projOf.get(current);
  }
  return contract.pass.invocations.site(current) !== undefined
    ? keyOf(contract.pass.invocations.resultOf(current), steps.reverse())
    : null;
}

/** A place that only copies hold: no host, speaker or literal place. */
export function copyOnly(contract: Contract, place: PlaceId): boolean {
  const { program } = contract.pass;
  return (
    program.ownPlaces[place] !== undefined &&
    !program.isHost(place) &&
    !program.speakerPlaces.has(place) &&
    !program.cellOwner.has(place) &&
    !program.hasOf.has(place)
  );
}

/**
 * Per key, whether a store goes below a property named `value`, and one named `text` (a choice object changed after it
 * is made): then a held choice object's button value is read by that key, not per record (V30 §19).
 */
export function choiceKeysStored(contract: Contract): StoredChoiceKeys {
  const memos = identityMemosOf(contract);
  if (memos.storedChoiceKeys === null) {
    let value = false;
    let text = false;
    for (const [key] of contract.pass.definitions.byKey) {
      contract.pass.program.work.charge("invSteps");
      const path = keyPath(key);
      value ||= path.includes("value");
      text ||= path.includes("text");
      if (value && text) break;
    }
    memos.storedChoiceKeys = Retained.held(memos, { value, text });
  }
  return memos.storedChoiceKeys;
}

/** The keys of a place that have definitions. */
function keysOfPlace(contract: Contract, place: PlaceId): readonly Key[] {
  const memos = identityMemosOf(contract);
  if (memos.placeKeys === null) {
    memos.placeKeys = Retained.held(memos, Retained.map("identity.placeKeys"));
    for (const [key] of contract.pass.definitions.byKey) {
      contract.pass.program.work.charge("invSteps");
      const list = memos.placeKeys.get(keyPlace(key));
      if (list === undefined) memos.placeKeys.set(keyPlace(key), [key]);
      else list.push(key);
    }
  }
  return memos.placeKeys.get(place) ?? [];
}

/** Per place, the first steps of its live stores below the root (a preset's changed field). */
export function subFirstOf(contract: Contract, place: PlaceId): ReadonlySet<string> {
  const memos = identityMemosOf(contract);
  if (memos.subFirst === null) {
    memos.subFirst = Retained.held(memos, Retained.map("identity.subFirst"));
    for (const [key, list] of contract.pass.definitions.byKey) {
      const path = keyPath(key);
      contract.pass.program.work.charge("invSteps");
      if (path.length > 0 && list.some((d) => contract.pass.lists.live(d))) {
        let steps = memos.subFirst.get(keyPlace(key));
        if (steps === undefined)
          memos.subFirst.set(keyPlace(key), (steps = Retained.set("identity.subFirst[]")));
        steps.add(path[0]!);
      }
    }
  }
  return memos.subFirst.get(place) ?? NO_STEPS;
}

/**
 * The key a place is an alias of: one whole store of a copy or of a call's result, no store below it, no written
 * type, its aliases followed, with the guard bit along the chain. A cycle of aliases stops at itself. A loop up
 * the chain to a place answered or no alias, then each link answered from the top.
 */
function rootOfPlace(
  contract: Contract,
  place: PlaceId,
): { readonly key: Key; readonly guarded: boolean } {
  const { aliases } = identityMemosOf(contract);
  const known = aliases.get(place);
  if (known !== undefined) return known;
  const { definitions, lists, program, guards } = contract.pass;
  const chain: { readonly place: PlaceId; readonly up: Key; readonly guarded: boolean }[] = [];
  let at = place;
  let top: { readonly key: Key; readonly guarded: boolean };
  for (;;) {
    const unaliased = { key: keptKey(contract.work, at, []), guarded: false };
    aliases.set(at, unaliased);
    program.work.charge("invSteps");
    const stores = (definitions.byKey.get(keyOf(at, [])) ?? []).filter((d) => lists.live(d));
    const one =
      stores.length === 1 &&
      stores[0]!.kind === "whole" &&
      keysOfPlace(contract, at).length === 1 &&
      copyOnly(contract, at) &&
      writtenOf(program.place(at).kind) === null;
    // (a read a test may prove a kind of stands as itself, never as its source's alias, #3844)
    const copied =
      one && !testedRead(contract, stores[0]!.value!)
        ? contract.copiedKey(stores[0]!.value!)
        : null;
    const up = copied ?? (one ? contract.resultKey(stores[0]!.value!) : null);
    if (up === null) {
      top = unaliased;
      break;
    }
    chain.push({
      place: at,
      up,
      guarded: copied !== null && guards.guardedRead(stores[0]!.value!),
    });
    const answered = aliases.get(keyPlace(up));
    if (answered !== undefined) {
      top = answered;
      break;
    }
    at = keyPlace(up);
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const link = chain[index]!;
    top = {
      key: keptKeyBelowIn(contract, top.key, keyStepsIn(contract, link.up)),
      guarded: top.guarded || link.guarded,
    };
    aliases.set(link.place, top);
  }
  return aliases.get(place)!;
}

/**
 * A key's source identity: the key itself through its aliases, and a place of whole copies of one source followed
 * to that source; with its holder. A loop along those places, then each answered from the last.
 */
export function keyIdentity(contract: Contract, asked: Key): Identity {
  const key = contract.canonicalKey(asked);
  if (!contract.keys.has(key)) contract.settle(keyIdentityWork(contract, key));
  return contract.keys.get(key)!;
}

export function* keyIdentityWork(contract: Contract, key: CanonicalKey): IdentityWork {
  if (contract.keys.has(key)) return;
  const { program } = contract.pass;
  const chain: {
    readonly key: CanonicalKey;
    readonly rooted: Key;
    readonly guarded: boolean;
    readonly sig: string;
  }[] = [];
  let at = key;
  let last: Identity;
  for (;;) {
    // a copy cycle stops here (each identity's id, a key's text, charged as kept)
    const placeholder = `k${at}`;
    keepText(contract.work, placeholder.length);
    contract.keys.set(at, {
      id: placeholder,
      key: at,
      guarded: false,
      holder: holderOfKey(contract, at),
    });
    program.work.charge("invSteps");
    const top = rootOfPlace(contract, keyPlace(at));
    // (a cursor of a place that is no alias is its own rooted key; any other key's steps below its place's root)
    const rooted =
      isKeyId(at) && top.key === keyOf(keyPlace(at), [])
        ? at
        : keptKeyBelowIn(contract, top.key, keyStepsIn(contract, at));
    keepText(contract.work, rooted.length + 1);
    let identity: Identity = {
      id: `k${rooted}`,
      key: rooted,
      guarded: top.guarded,
      holder: holderOfKey(contract, rooted),
    };
    const place = keyPlace(rooted);
    let inner: CanonicalKey | null = null;
    if (
      top.key === keyOf(place, []) &&
      copyOnly(contract, place) &&
      writtenOf(program.place(place).kind) === null
    ) {
      // (a prefix under discovery whose own stores already hold more than copies has no single entry, whatever the rest
      // bring: so answered, never discovered again from its start, so a chain of k calls of one helper discovers its
      // parameter once, not once per link, #1257)
      const prefix = contract.keyAt(place, []);
      const stores =
        contract.discovering.get(prefix)?.other === true
          ? null
          : yield* contract.needPrefix(prefix);
      const sole =
        stores !== null && !stores.other && stores.subs === null && stores.also.length === 0
          ? yield* soleSource(contract, stores.list)
          : null;
      const entry = sole?.entry ?? null;
      const path = keyStepsIn(contract, rooted);
      if (entry !== null && entry.key !== undefined) {
        inner = keyBelowIn(contract, entry.key, path);
        chain.push({ key: at, rooted, guarded: identity.guarded || entry.guarded, sig: sole!.sig });
      } else if (entry !== null && entry.value !== undefined) {
        // (the lifted holder's reference keeps it as its shift, charged as kept)
        const within = keptSteps(contract.work, entry.at ?? [], stepsArray(path));
        const source = yield* contract.needValue(entry.value);
        identity = {
          id: contract.kept(
            `${source.id}@${pathText(within)}${sole!.sig === "" ? "" : `~${sole!.sig}`}`,
          ),
          key: rooted,
          guarded: identity.guarded || entry.guarded,
          holder: holderAt(contract, source.holder, within),
        };
      }
    }
    if (inner === null) {
      contract.keys.set(at, identity);
      last = identity;
      break;
    }
    const answered = contract.keys.get(inner);
    if (answered !== undefined) {
      last = answered;
      break;
    }
    at = inner;
  }
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const link = chain[index]!;
    last = {
      // (#3844: a link's proofs and every deeper link's distinguish the copies they prove from their source; interned,
      // so a chain of k proved copies names each by its source's short identity, never by the chain's expansion)
      id:
        link.sig === ""
          ? last.id
          : contract.internStructure(contract.kept(`p(${last.id}~${link.sig})`)),
      key: link.rooted,
      guarded: link.guarded || last.guarded,
      holder: last.holder,
    };
    contract.keys.set(link.key, last);
  }
}

/**
 * The one entry a copy-only place's identity follows, with its proofs' tests (`proofSignature`), or `null`: its sole
 * entry, so copies proved by one test under one environment share an identity and others never do (#3844); or, of
 * two, the plain one where the other is the same source's entry with proofs (`provedAt` reads them beside it), named
 * by those (`+`): it answers apart from its source at a proved path, so no group shares it with a plain copy.
 */
function* soleSource(
  contract: Contract,
  list: readonly PrefixEntry[],
): Generator<
  () => IdentityWork,
  { readonly entry: PrefixEntry; readonly sig: string } | null,
  void
> {
  if (list.length === 1)
    return {
      entry: list[0]!,
      sig: list[0]!.proofs === undefined ? "" : proofSignature(contract, list[0]!),
    };
  if (list.length !== 2) return null;
  const first = list[0]!;
  const second = list[1]!;
  const [plain, proved] = first.proofs === undefined ? [first, second] : [second, first];
  if (plain.proofs !== undefined || proved.proofs === undefined || proved.key === undefined)
    return null;
  // (the same source: the plain entry is the proved key's own sole entry, inherited, or that key itself)
  if (plain.key !== undefined)
    return (yield* contract.needKey(plain.key)).id === (yield* contract.needKey(proved.key)).id
      ? { entry: plain, sig: `+${proofSignature(contract, proved)}` }
      : null;
  const source = yield* contract.needPrefix(proved.key);
  const own = source.list.length === 1 ? source.list[0]! : null;
  return own !== null &&
    own.value !== undefined &&
    own.value === plain.value &&
    pathText(own.at ?? []) === pathText(plain.at ?? [])
    ? { entry: plain, sig: `+${proofSignature(contract, proved)}` }
    : null;
}

/**
 * An entry's proofs as the tests they come from: each indexed path with its reads' proving tests (`provingTest`: the
 * narrowing's site and the read's mark, so another test or a write between two reads parts them), sorted (#3844), once
 * per entry and interned, so every identity naming it, a place's of k proofs too, carries a short id.
 */
function proofSignature(contract: Contract, entry: PrefixEntry): string {
  const { signatures } = identityMemosOf(contract);
  const known = signatures.get(entry);
  if (known !== undefined) return known;
  const { values, program } = contract.pass;
  const parts: string[] = [];
  for (const [path, reads] of entry.proofs!)
    for (const read of reads) {
      program.work.charge("invSteps");
      parts.push(`${path}=${values.provingTest(read, path === "" ? [] : path.split("."))}`);
    }
  const signature = contract.internStructure(contract.kept(parts.sort().join(",")));
  signatures.set(entry, signature);
  return signature;
}

/**
 * A value's source identity: the key a read copies, its callee's result key for a call, a literal's structure, or the
 * value itself; the read's guard an annotation, each with its mark holder.
 */
export function identityOf(contract: Contract, value: PlaceId): Identity {
  if (!contract.identities.has(value)) {
    if (contract.indexing.has(value)) return contract.own(value);
    contract.settle(identityWork(contract, value));
  }
  return contract.identities.get(value)!;
}

export function* identityWork(contract: Contract, value: PlaceId): IdentityWork {
  if (contract.identities.has(value)) return;
  contract.pass.program.work.charge("invSteps");
  let identity: Identity;
  const copied = contract.copiedKey(value);
  if (copied !== null) {
    const source = yield* contract.needKey(copied);
    identity = {
      // an ingress occurrence is fresh, so no identity merge shares it (its leaf stays its own), and so is a read a type
      // test of its own path may prove a kind of, whose answer is its own (#3844; one tested below it keeps its
      // source's, its proofs read where its copies' entries hold them, `provedAt`)
      id:
        contract.pass.definitions.ingress.has(value) || provedRead(contract, value)
          ? `v${value}`
          : source.id,
      key: source.key,
      guarded: source.guarded || contract.pass.guards.guardedRead(value),
      holder: source.holder,
    };
  } else {
    const result = contract.resultKey(value);
    if (result !== null) {
      const source = yield* contract.needKey(result);
      identity = { id: source.id, key: result, guarded: false, holder: source.holder };
    } else if (contract.pass.program.hasOf.has(value)) {
      const id = yield* contract.needSignature(value);
      identity = {
        id,
        key: null,
        guarded: false,
        holder: contract.holders.get(id) ?? newHolder(contract, id),
      };
    } else {
      // a computed value (an operation's result): its own holder, so a guarded read of a copy of it is a mark there;
      // a value a carrier gives (`otherwise`, `get`, a copy of the elements, a removal, a list's `+`, a projection of
      // a computed value) by what it takes, so k such values of one source are one entry, as k copies are
      // (interned: an identity names its inputs by their own short identities, never by their expansions)
      const carried = carriedBy(contract, value, false);
      let id = `v${value}`;
      if (carried !== null) {
        const parts: string[] = [];
        for (const input of carried.of)
          parts.push(input === null ? "" : (yield* contract.needValue(input)).id);
        // (a value carrying a fresh one is fresh itself, never shared across its occurrences)
        if (!parts.some((part) => part.startsWith("v"))) {
          const shape = `${carried.name}(${parts.join(",")})`;
          const { carrierIds } = identityMemosOf(contract);
          id = carrierIds.get(shape) ?? `c${carrierIds.size}`;
          carrierIds.set(shape, id);
        }
      }
      identity = {
        id,
        key: null,
        guarded: false,
        holder: contract.holders.get(id) ?? newHolder(contract, id),
      };
    }
  }
  contract.identities.set(value, identity);
}

/**
 * Whether a read may be proved of a kind (#3844): a type test names a path of its binding, and the read lies under a
 * test of its path or of a path below it.
 */
export function testedRead(contract: Contract, value: PlaceId): boolean {
  const { guards, program } = contract.pass;
  const binding = program.occurrenceOf.get(readRoot(program, value));
  return (
    binding !== undefined &&
    !guards.testless &&
    guards.narrowing.typeTests(binding) &&
    (guards.guardedRead(value) || guards.guardedBelowRead(value).length > 0)
  );
}

/** `testedRead` where a test of the read's own path guards it, asked without the tests below it. */
function provedRead(contract: Contract, value: PlaceId): boolean {
  const { guards, program } = contract.pass;
  const binding = program.occurrenceOf.get(readRoot(program, value));
  return (
    binding !== undefined &&
    !guards.testless &&
    guards.narrowing.typeTests(binding) &&
    guards.guardedRead(value)
  );
}

/** A read's root below its projections. */
function readRoot(program: AnalysisInput, value: PlaceId): PlaceId {
  let at = value;
  for (let projection = program.projOf.get(at); projection !== undefined;) {
    program.work.charge("invSteps");
    at = projection.owner;
    projection = program.projOf.get(at);
  }
  return at;
}

/**
 * What a carrier's value takes, by the carrier (`identityWork`), or only what its result reads (`structural`: a
 * `get`'s receiver and default, never its key); `null` for any other computed value.
 */
function carriedBy(
  contract: Contract,
  value: PlaceId,
  structural: boolean,
): { readonly name: string; readonly of: readonly (PlaceId | null)[] } | null {
  const { program } = contract.pass;
  const projection = program.projOf.get(value);
  if (projection !== undefined && projection.step.op !== "iteration")
    return { name: `.${projection.step.stored}`, of: [projection.owner] };
  const c = program.opOf.get(value);
  if (c?.kind === "fallback") return { name: "otherwise", of: [c.left, c.right] };
  if (c?.kind === "get")
    return {
      name: "get",
      of: structural ? [c.receiver, c.fallback] : [c.receiver, c.key, c.fallback],
    };
  if (c?.kind !== "operation") return null;
  const { family, name } = c.contract;
  const gives =
    family === "method" && c.receiver !== null ? methodCategory(name)?.gives : undefined;
  if (
    gives?.kind === "copy" ||
    gives?.kind === "removed" ||
    (family === "operator" && name === "+")
  )
    return { name: `${family}.${name}`, of: [c.receiver, ...c.arguments] };
  return null;
}

/**
 * A value's structure identity, what its contract reads: a read's key and its guard, a call's
 * result key, a carrier by the structures of the operands its result reads (a `get`'s key apart) and their guards, a
 * literal by its cells' structures; fresh (`v`) where an ingress occurrence stands at a position its result reads,
 * so a structure shared by reference never merges an occurrence the result carries. A key's prefix entries are keyed
 * by it.
 */
export function structureOf(contract: Contract, value: PlaceId): string {
  if (!contract.structures.has(value)) {
    if (contract.indexing.has(value)) return `v${value}`;
    contract.settle(structureWork(contract, value));
  }
  return contract.structures.get(value)!;
}

export function* structureWork(contract: Contract, value: PlaceId): IdentityWork {
  if (contract.structures.has(value)) return;
  const { program, definitions } = contract.pass;
  program.work.charge("structureSteps");
  let id = `v${value}`;
  if (contract.copiedKey(value) !== null || contract.resultKey(value) !== null) {
    if (!definitions.ingress.has(value)) {
      const identity = yield* contract.needValue(value);
      // (a mark no name ends in, so `win` guarded is no `wing`; behind the name, whose first letter tells a fresh one)
      id = identity.guarded ? `${identity.id}(g)` : identity.id;
    }
  } else if (program.hasOf.has(value)) {
    const index = yield* contract.needIndex(value);
    program.work.charge("structureSteps");
    const shape = yield* contract.nodeShape(index.root, "str");
    if (shape.plain) {
      id = contract.internStructure(`l(${shape.name})`);
      if (shape.marked) contract.markedStructures.add(id);
    }
  } else {
    const carried = carriedBy(contract, value, true);
    if (carried !== null) {
      const parts: string[] = [];
      let marked = false;
      for (const input of carried.of) {
        if (input === null) {
          parts.push("");
          continue;
        }
        const part = yield* contract.needStructure(input);
        const below = guardsBelow(contract, input);
        marked ||= below !== "" || contract.markedStructures.has(part);
        parts.push(`${part}${below}`);
      }
      if (!parts.some((part) => part.startsWith("v"))) {
        // (the whole shape charged, its carrier's name with it: a property projection's is the author's name)
        const shape = `${carried.name}(${parts.join(",")})`;
        contract.keepText(shape.length);
        id = contract.internStructure(shape);
        if (marked) contract.markedStructures.add(id);
      }
    }
  }
  contract.structures.set(value, id);
}

/**
 * The tested paths below a carrier's operand read that the read is guarded at, as part of the carrier's structure: no
 * holder records a carrier operand's marks, as a literal's holder records its reads', so two carriers share a structure
 * only where their operand reads are marked alike below them. Each the outermost of nested ones, the guard index's
 * regions holding the read, never each tested path in turn.
 */
export function guardsBelow(contract: Contract, operand: PlaceId): string {
  const { guards, definitions } = contract.pass;
  if (
    contract.copiedKey(operand) === null ||
    definitions.ingress.has(operand) ||
    contract.identityOf(operand).guarded
  )
    return "";
  const marked = guards.guardedBelowRead(operand);
  return marked.length === 0 ? "" : `g[${marked.join(";")}]`;
}

const NO_STEPS: ReadonlySet<string> = new Set();
