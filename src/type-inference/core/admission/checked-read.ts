import type { PlaceId, StoreKind } from "../../graph.js";
import type { Admission } from "../admission.js";
import { joinParts, keepText, keptArray, keptParts, type WorkLedger } from "../budget.js";
import { isKeyId, stepsArray, stepsRest, type CanonicalKey } from "../contract/key-ids.js";
import { keyPath, keyPlace, type Definition } from "../definitions.js";
import { withoutEmpty } from "../exact-path.js";
import { isRead } from "../inherited/reads.js";
import type { Item, ItemTag } from "../items.js";
import type { Obligation, RequiredKind } from "../result.js";
import type { Proof, ProofDemand, Proven, Work } from "../solver.js";
import { requiredKind } from "./boundaries.js";
import { concrete, family, isExternal, nullAdmitted, SCALAR } from "./kinds.js";
import type { Inputs } from "./model.js";
import { inputsAt, scanAt, scanNullable } from "./scan.js";

/**
 * The text or truth-value kind every store of outside data into a root with two kept stores or more is checked against,
 * where a read of the root takes it (`Values.#receivingItems`), with whether `null` is part of it; `null` where none is
 * proved (docs/specifications/type-inference-accepted-record/contract.md#r4-487).
 */
export class CheckedRead implements Proof {
  constructor(
    readonly tag: ItemTag | null,
    readonly nullable: boolean,
    readonly work: WorkLedger,
  ) {}

  signature(): string {
    const text = this.tag === null ? "-" : `${this.tag}${this.nullable ? "?" : ""}`;
    keepText(this.work, text.length);
    return text;
  }
}

/**
 * The kinds a checked read takes: `integer` and `number` stay raw, their reads meeting a test's narrowing and widening
 * this read does not follow (#5272, ruling 69689).
 */
const KINDS: ReadonlySet<ItemTag> = new Set(["string", "boolean"]);

/** The forms of a store of the key itself this read counts as checked against its decision: whole, field or element. */
const COVERED: ReadonlySet<string> = new Set<StoreKind>([
  "initializer",
  "assignment",
  "element",
  "property",
]);

/** A key's checked read as one pass-local demand (`a6`), asked by a read of a root with two kept stores or more. */
export function checkedReadProof(
  admission: Admission,
  key: CanonicalKey,
): ProofDemand<CheckedRead> {
  const site = admission.pass.program.ownPlaces[keyPlace(key)]?.site;
  const demand = joinParts("a6", key);
  return {
    key: demand,
    kind: "contract",
    file: site?.file ?? -1,
    offset: site?.start ?? -1,
    proves: true,
    make: () => checkedRead(admission, key, demand),
  };
}

/**
 * The key's source-ordered decision of one of `KINDS`, with admission's null rule (`nullAdmitted`: a copied written type
 * with `null`, or a decision that admits one and a contract that holds one); a proof only where admission's decision
 * takes that scan (`takesScan`) and each store that may bring outside data to the key is one it checks against it.
 */
function* checkedRead(
  admission: Admission,
  key: CanonicalKey,
  demand: string,
): Work<Proven<CheckedRead>> {
  const { contract, values, exact, program } = admission.pass;
  const work = admission.work;
  const no = { items: [], proof: new CheckedRead(null, false, work) };
  contract.remember(demand);
  if (isKeyId(key) || !values.canProveReceivingDecision(key) || contract.keyStopped(key)) return no;
  const inputs = inputsAt(admission, { root: keyPlace(key), path: keyPath(key) });
  if (inputs === null) return no;
  const held = yield* contract.contractOf(key);
  program.work.charge("mergeItems", held.length);
  if (!(yield* takesScan(admission, key, keyPath(key).length, inputs.direct, held))) return no;
  const steps = scanAt(admission, inputs.direct, inputs.prefixes, key);
  let step = steps.next();
  while (!step.done) {
    if (!isRead(step.value)) {
      steps.return(null);
      return no;
    }
    step = steps.next(yield* step.value.work());
  }
  const scan = step.value;
  // (a test's proof deciding the key is the receiving decision's, #4006: its reads carry the proof's marks to the copies
  // it lands in, which a projection here would drop)
  if (
    scan === null ||
    scan.stopped === true ||
    scan.proved === true ||
    scan.host === true ||
    scan.unsettledCopies !== undefined ||
    scan.openCopies !== undefined ||
    scan.open !== undefined ||
    scan.tags.length !== 1
  )
    return no;
  const first = scan.tags[0]!;
  if (!KINDS.has(first)) return no;
  // (each store that may bring outside data: a whole store of the key itself of a `COVERED` form, which admission checks
  // against the key's decision, or a whole initializer or assignment above it whose value is an ingress, whose check at
  // the key's path is reserved below)
  const covered = (d: Definition, own: boolean): boolean =>
    d.kind === "whole" &&
    (own
      ? COVERED.has(d.how)
      : (d.how === "initializer" || d.how === "assignment") &&
        d.value !== undefined &&
        admission.pass.definitions.ingress.has(d.value));
  const outside = (items: readonly Item[]): boolean =>
    items.some((item) => item.tag === "unknown" && isExternal(item));
  // (each whole store above the key the proof counts: its check at the key's path is reserved, below)
  const above: Definition[] = [];
  work.charge("checks", inputs.direct.length + inputs.prefixes.length);
  for (const { d, at } of inputs.direct) {
    const rest = stepsArray(at);
    if (!admission.pass.lists.kept(d)) continue;
    if (!outside(yield* exact.defVal(d, rest))) continue;
    if (!covered(d, rest.length === 0)) return no;
    if (rest.length > 0) above.push(d);
  }
  for (const { key: prefix, rest: ref } of inputs.prefixes) {
    const rest = ref.kind === "span" ? ref : stepsRest(ref.steps());
    const stores = contract.prefixStores(prefix);
    // (a layer a copy joins to the prefix is not walked here: its stores may bring outside data unchecked)
    if (stores.subs !== null || stores.also.length > 0) return no;
    // (an ingress above the key counts only where the prefix has the program's own concrete kind, as a record literal
    // gives: round 1's narrower claim, 70983)
    let decided: boolean | undefined;
    for (const entry of stores.list) {
      work.charge("checks", entry.ds.size);
      if (!outside(yield* contract.entryAt(entry, rest))) continue;
      for (const d of entry.ds) if (d === null || !covered(d, false)) return no;
      decided ??= (yield* contract.contractOf(prefix)).some(
        (item) => concrete(item) && item.extOnly !== true && item.fromExternal !== true,
      );
      if (!decided) return no;
      for (const d of entry.ds) if (d !== null) above.push(d);
    }
  }
  const nullable = nullAdmitted(scan.permitsNull, scanNullable(scan), held);
  // (the proof relies on each store above the key checking the key's part against its kind, which the record's own
  // check may leave open: reserved, so `publish` makes that check and a plan without it is refused, round 2 71164)
  const path = keptArray(work, keyPath(key));
  const against = [requiredKind(first), ...(nullable ? [requiredKind("null")] : [])];
  work.charge("checks", above.length);
  // (the key's steps below each store's destination, canonical: a property named like a path step stays quoted; a
  // store not into the key's root, or not above its path, leaves the read raw)
  const root = keyPlace(key);
  const below = (d: Definition): number => {
    const at = admission.destPath(d);
    return at.length < path.length && at.every((step, index) => step === path[index])
      ? at.length
      : -1;
  };
  if (above.some((d) => d.place !== root || below(d) < 0)) return no;
  // (one description per key and kind, shared by its stores: #5272, round 4 72193)
  const id = keptParts(work, key, against.join("|"));
  const { reserved } = admission.pass.receivingDomain;
  let reserving = reserved.get(id);
  if (reserving === undefined)
    reserved.set(id, (reserving = { place: root, path, against, at: new Map() }));
  for (const d of above)
    if (!reserving.at.has(d.uid))
      reserving.at.set(d.uid, { d, below: keptArray(work, path.slice(below(d))) });
  return { items: [], proof: new CheckedRead(first, nullable, work) };
}

/**
 * The checks a checked read's proof relies on: at the key's root and path against the proof's kind, one at each whole
 * store above the key (`at`, by its `uid`), with the key's canonical steps below the store's destination (`below`).
 */
export interface Reserved {
  readonly place: PlaceId;
  readonly path: readonly string[];
  readonly against: readonly RequiredKind[];
  readonly at: Map<number, { readonly d: Definition; readonly below: readonly string[] }>;
}

/** A reserved check as `publish` made it: its obligation, and the canonical steps it checks below its store. */
export interface ReservedCheck {
  readonly obligation: Obligation;
  readonly below: readonly string[];
}

/**
 * Whether admission's decision of the key may take its scan: `false`, the read raw, wherever one of
 * `computeDecided`'s early paths may decide it instead, each tested more widely than there (ruling 69689, 2a): a reference
 * receiver below a root, a contract of one family with no unknown below a root (its settled path), a root whose every
 * direct store is plain scalar kinds (its plain-scalar path), or a contract with no concrete kind (its no-kind path).
 */
function* takesScan(
  admission: Admission,
  key: CanonicalKey,
  depth: number,
  direct: Inputs["direct"],
  held: readonly Item[],
): Work<boolean> {
  const { contract } = admission.pass;
  if (!held.some(concrete)) return false;
  if (depth > 0) {
    if (yield* contract.refReceiver(key)) return false;
    const kinds = withoutEmpty(held);
    return !(
      kinds.every((item) => item.tag !== "unknown") && family(kinds.map((item) => item.tag))
    );
  }
  for (const { d, at } of direct) {
    admission.work.charge("checks");
    // (an argument's store, which that path may pass over, counts as plain)
    if (d.how === "argument") continue;
    if (at.length > 0 || d.value === undefined) return true;
    const kinds = withoutEmpty(yield* contract.contractOfValueAt(d.value, []));
    if (kinds.length === 0 || !kinds.every((item) => SCALAR.has(item.tag) || item.tag === "null"))
      return true;
  }
  return false;
}
