import type { PlaceId, SourceSite } from "../../graph.js";
import type { Admission } from "../admission.js";
import type { CorePass } from "../answers.js";
import { joinSteps, keepText, keptParts } from "../budget.js";
import { type Definition } from "../definitions.js";
import type { IngressNode, Item, ItemTag } from "../items.js";
import type { Obligation, RequiredKind } from "../result.js";
import { concrete, isExternal } from "./kinds.js";
import { typedCallKinds, landingIndex, leafIngress, typedIngress } from "./ingress-landings.js";
import { elementsBelow } from "./structure.js";
import { keptKeyAt } from "../contract/key-ids.js";

/**
 * The resolution of a provenance node, once per node and pass: each leaf's ingress sends its store's boundary, or its
 * own read's check, once; the answer is whether some ingress below the node no walk reached, whose consumer checks it.
 * The nodes of a cycle through a cell reach the same ingresses, so they are answered together once their component
 * closes (Tarjan's), each node entered once (#1364).
 */
function resolve(admission: Admission, root: IngressNode): boolean {
  const known = admission.resolved.get(root);
  if (known !== undefined) return known;
  const { program } = admission.pass;
  const index = landingIndex(admission);
  // (each node entered and not yet answered, with its entry's number: its component is still open)
  const open = new Map<IngressNode, number>();
  const members: IngressNode[] = [];
  let entered = 0;
  const frames: {
    readonly node: IngressNode;
    readonly parts: readonly IngressNode[];
    next: number;
    unreached: boolean;
    low: number;
  }[] = [];
  const enter = (node: IngressNode): void => {
    const number = entered++;
    open.set(node, number);
    members.push(node);
    const parts =
      "parts" in node
        ? node.parts
        : !("ingress" in node) && node.contents !== null
          ? [node.contents]
          : [];
    frames.push({ node, parts, next: 0, unreached: false, low: number });
  };
  enter(root);
  let answer = false;
  while (frames.length > 0) {
    const frame = frames.at(-1)!;
    program.work.charge("checks");
    if (frame.next < frame.parts.length) {
      const part = frame.parts[frame.next++]!;
      const done = admission.resolved.get(part);
      if (done !== undefined) frame.unreached ||= done;
      else {
        // (a node of the open component: what it reaches, the component collects where it closes)
        const number = open.get(part);
        if (number !== undefined) frame.low = Math.min(frame.low, number);
        else enter(part);
      }
      continue;
    }
    frames.pop();
    if ("ingress" in frame.node) {
      let ingress = leafIngress(admission, frame.node.ingress);
      let found = ingress === null ? undefined : index.byIngress.get(ingress);
      // (a typed default's data is its call's: the call's landing checks it)
      const covered = found?.call !== undefined && found.stores.size === 0 && !found.own;
      if (covered) {
        ingress = found!.call!;
        found = index.byIngress.get(ingress);
      }
      if (found !== undefined && found.stores.size > 0)
        for (const d of found.stores) boundaryAt(admission, d);
      else if (found?.own === true) boundaryAtRead(admission, ingress!);
      else {
        // (a typed call no store brings is checked where it runs: its own check validates its default's data too)
        const call = covered ? program.opOf.get(ingress!) : undefined;
        frame.unreached =
          ingress !== null &&
          (call === undefined || unstoredTypedCallKinds(admission, call) === null);
      }
    }
    // (a component closes at the node it was entered by: every member's answer is what the component reaches)
    if (frame.low === open.get(frame.node)) {
      let member: IngressNode;
      do {
        member = members.pop()!;
        open.delete(member);
        admission.resolved.set(member, frame.unreached);
      } while (member !== frame.node);
    }
    const parent = frames.at(-1);
    if (parent === undefined) answer = frame.unreached;
    else {
      parent.unreached ||= frame.unreached;
      parent.low = Math.min(parent.low, frame.low);
    }
  }
  return answer;
}

/** The boundary check of an ingress store, once, against its destination's admitted type when it is published. */
export function boundaryAt(admission: Admission, d: Definition): void {
  admission.pending.set(d.uid, d);
}

/** Host data in a fallback or a default is checked at its own read, against its own unknown contract. */
function boundaryAtRead(admission: Admission, value: PlaceId): void {
  if (admission.readSeen.has(value)) return;
  admission.readSeen.add(value);
  const operation = admission.pass.program.opOf.get(value);
  // (a typed `load`'s or `fromJson`'s own check is the boundary)
  if (operation !== undefined && unstoredTypedCallKinds(admission, operation) !== null) return;
  const site = admission.pass.program.place(value).site;
  if (site === null) return;
  const label = admission.pass.program.textAt(site);
  admission.readChecks.push(
    boundaryCheck(
      site,
      label,
      ["unknown"],
      `validate external data entering ${label} against its own unknown contract`,
    ),
  );
}

/**
 * An external item a consumer meets brings the boundary check of each ingress store it came in by, whichever
 * consumer asks first; host data that no ingress store brought is checked at the consumer (`here`) against `unknown`
 * (the kinds the consumer needs are its own obligation). A consumer may pass `here` as its recipe, made only once
 * the check is owed here, so a declined boundary shows no label (#1483: a shown label is charged, #1475).
 */
export function boundaryFor(
  admission: Admission,
  item: Item,
  owed: Obligation | (() => Obligation) | null,
): void {
  // (also a kind a type test proved of external data: the test proves the kind, never the ingress, #1073)
  if (!isExternal(item) && item.fromExternal !== true) return;
  // the landing index: an ingress's store's boundary, its own read's check, or the consumer's check
  const unreached = item.ingress !== undefined && resolve(admission, item.ingress);
  if (item.ingress !== undefined && item.loose !== true && !unreached) return;
  if (owed === null) return;
  // (the key needs the target's text: made here, for a check this consumer owes unless one is kept there already)
  const here = typeof owed === "function" ? owed() : owed;
  const at = keptParts(admission.work, here.target, `${here.site.file}:${here.site.start}`);
  if (admission.hostSeen.has(at)) return;
  admission.hostSeen.add(at);
  admission.readChecks.push({
    ...here,
    kind: "copy-type",
    against: ["unknown"],
    on: `validate external data ${here.target}`,
    boundary: true,
  });
}

export function boundariesAt(
  admission: Admission,
  items: readonly Item[],
  here: Obligation | null,
): void {
  for (const item of items) boundaryFor(admission, item, here);
}

/** A load or `fromJson` with an expected type that no store takes in is checked where it runs, against that type. */
function unstoredTypedCallKinds(
  admission: Admission,
  c: CorePass["program"]["constraints"][number],
): { readonly label: string; readonly tags: readonly ItemTag[] } | null {
  if (!("result" in c) || !typedIngress(c)) return null;
  const found = landingIndex(admission).byIngress.get(c.result);
  return found === undefined || found.stores.size === 0 ? typedCallKinds(admission, c) : null;
}

/** The checks of loads and `fromJson` calls that no store brings in, where they run. */
export function ingressStores(admission: Admission): void {
  for (const c of admission.pass.program.constraints) {
    const found = unstoredTypedCallKinds(admission, c);
    if (found === null) continue;
    admission.readChecks.push(
      boundaryCheck(
        c.site,
        found.label,
        found.tags.map(requiredKind),
        `validate external data entering ${found.label} against ${found.tags.join("|")}`,
      ),
    );
  }
}

/**
 * The kinds an ingress store's boundary check is against: the destination's admitted type; for an argument beside an
 * unannotated parameter's default, which that default's decision never constrains (ADR 0021 1.5), the argument's own
 * kinds at the boundary's path (a record carrying the ingress its record, a typed ingress its expected kinds, with
 * their `null`), none for external data alone (`unknown`: the runtime's validation of it).
 */
function againstOf(admission: Admission, d: Definition, path: readonly string[]): ItemTag[] {
  if (!admission.besideDefault(d)) {
    const tags = admission.admitted(d.place, path);
    // (an unrestricted destination, a copy's as the written part's, owes no boundary: every kind fits, V30 §13)
    return tags.includes("unknown") ? [] : tags;
  }
  const items = admission.valueAt(d, path);
  const tags: ItemTag[] = [
    ...new Set(items.filter((item) => concrete(item)).map((item) => item.tag)),
  ];
  return tags.length > 0 && items.some((item) => item.tag === "null") ? [...tags, "null"] : tags;
}

/**
 * Once every place is decided: one boundary per owed ingress store, at the record level a whole record is stored at
 * (the longest common prefix of its non-own ingress stops' paths), against the admitted type there; then every check a
 * checked read reserved (`ReceivingDomain.reserved`).
 */
export function publish(admission: Admission): void {
  const { definitions, lists, program } = admission.pass;
  const index = landingIndex(admission);
  const stores = new Set(definitions.storeDefs);
  const elements = elementsBelow;
  for (const [d, stops] of index.byStore) {
    program.work.charge("checks");
    if (stops.length === 0) continue;
    const destination = admission.destPath(d);
    // (a store or a parameter default of an ingress or carrying a typed one; an argument or a return carrying a typed
    // one)
    const typedIngress = stops.some((stop) => {
      const operation = program.opOf.get(stop.ingress);
      return operation !== undefined && typedCallKinds(admission, operation) !== null;
    });
    const typed =
      d.kind === "whole" &&
      ((stores.has(d) || d.how === "parameter default"
        ? definitions.ingress.has(d.value!)
        : false) ||
        (typedIngress &&
          (stores.has(d) ||
            d.how === "parameter default" ||
            d.how === "argument" ||
            d.how === "return")));
    const owed =
      admission.pending.has(d.uid) ||
      (typed
        ? againstOf(admission, d, destination).length > 0
        : lists.live(d) &&
          stops.some(
            (stop) =>
              againstOf(admission, d, joinSteps(destination, elements(d, stop.path))).length > 0,
          ));
    if (!owed) continue;
    const record = elements(d, stops[0]!.recordPath);
    let common = record.length;
    for (const stop of stops) {
      const other = elements(d, stop.recordPath);
      let length = 0;
      while (length < common && length < other.length && other[length] === record[length])
        length += 1;
      common = length;
    }
    const path = joinSteps(destination, record.slice(0, common));
    const tags = againstOf(admission, d, path);
    const label = admission.pathLabel(d.place, path);
    const against: RequiredKind[] = tags.length > 0 ? tags.map(requiredKind) : ["unknown"];
    const key = keptKeyAt(admission.pass.contract, d.place, path);
    const message = `validate external data entering ${label} against ${against.join("|")}`;
    // (the check keeps its label and its message, each about the path's text)
    keepText(admission.work, label.length);
    keepText(admission.work, message.length);
    const check = boundaryCheck(stops[0]!.site, label, against, message);
    const list = admission.boundaries.get(key);
    if (list === undefined) admission.boundaries.set(key, [check]);
    else list.push(check);
  }
  // (each check a checked read's proof relies on, at its store against the proof's kind at the key's path, which the
  // record's own boundary above may leave open: `ReceivingDomain.reserved`, r4-487)
  const domain = admission.pass.receivingDomain;
  for (const { place, path, against, at } of domain.reserved.values()) {
    program.work.charge("checks", at.size);
    const label = admission.pathLabel(place, path);
    const message = `validate external data entering ${label} against ${against.join("|")}`;
    keepText(admission.work, label.length);
    keepText(admission.work, message.length);
    const key = keptKeyAt(admission.pass.contract, place, path);
    let list = admission.boundaries.get(key);
    if (list === undefined) admission.boundaries.set(key, (list = []));
    for (const { d, below } of at.values()) {
      const check = boundaryCheck(d.site, label, against, message);
      list.push(check);
      // (the label is the message's; the steps travel as steps, never read back from it)
      domain.reservedChecks.push({ obligation: check, below });
    }
  }
}

/** A boundary check: `copy-type` against the destination's own contract. */
function boundaryCheck(
  site: SourceSite,
  target: string,
  against: readonly RequiredKind[],
  on: string,
): Obligation {
  return {
    kind: "copy-type",
    target,
    against,
    on,
    site: { file: site.file, start: site.start, end: site.end },
    boundary: true,
  };
}

/**
 * Every derivation of admission's that creates an obligation, with its exits. Every method here that creates an
 * obligation, and every `Admission` method that a consumer method creating one calls, is an entry here or a read it
 * lists with why (`check-obligation-inventory`).
 *
 * @public (read by that check from the syntax tree, not imported)
 */
export const OBLIGATION_SITES = [
  {
    method: "decide",
    runs: "admittedStores",
    published: "a store check against the written type at a store's path",
    undecided: "a store into an inferred place, marked (storeMark)",
    declined: "an unrestricted destination; a multi-site argument, which decides nothing",
  },
  {
    method: "literalElements",
    runs: "literalElements",
    published: "a mixed element's TSV044 where its elements' own kinds decide it (ADR 0021 1.3)",
    undecided:
      "a named element, one source identity's too (its test comes first): every definition holding its literal, or the literal, marked (markHolder)",
    declined:
      "elements of one source identity, in a settled pass; a literal landing in a written place, which its store check covers",
  },
  {
    method: "joinElements",
    runs: "joinElements",
    published:
      "a list join's mixed operand's TSV044 where its operands' own kinds decide it (ADR 0021 1.3, V30 §16, #1272)",
    undecided:
      "a join with an operand that reads a place (a variable, a property, a call's result, a `+=`'s target) or holds a source: every definition holding it, or the join, marked (#markValue)",
    declined:
      "a join of values that are no lists; a join landing in a written place that holds both, which its store check covers",
  },
  {
    method: "boundaryAtRead",
    runs: "the walk",
    published: "an own read's boundary check of external data",
    undecided: "none: ingress is structural",
    declined: "none",
  },
  {
    method: "boundaryFor",
    runs: "the walk",
    published: "an item's ingress boundary check",
    undecided: "none: ingress is structural",
    declined: "an ingress the store owns (`ownIngress`)",
  },
  {
    method: "ingressStores",
    runs: "ingressStores",
    published:
      "a typed `load`'s or `fromJson`'s own boundary no store takes in, its type its syntax's or its default's",
    undecided: "none: a typed call's type is its syntax's or its default's, or none",
    declined: "a typed call no type reaches: the runtime's validation alone",
  },
  {
    method: "publish",
    runs: "publish",
    published: "an ingress store's boundary against a written destination",
    undecided: "an ingress store into an inferred place, marked (storeMark)",
    declined: "an unrestricted destination (V30 §13)",
  },
] as const;

/** A required kind as an obligation names it. */
export function requiredKind(tag: ItemTag): RequiredKind {
  if (tag === "empty") throw new Error("The emptiness mark is no kind a check requires.");
  return tag;
}
