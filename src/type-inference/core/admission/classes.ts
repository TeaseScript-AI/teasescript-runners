import { unwrap } from "../../../expression-children.js";
import type { PlaceId, TypeTerm } from "../../graph.js";
import type { Contract } from "../contract.js";
import {
  isKeyId,
  isSteps,
  keptKeyBelowIn,
  keyBelowRef,
  restRef,
  type Rest,
} from "../contract/key-ids.js";
import type { Admission } from "../admission.js";
import type { CorePass } from "../answers.js";
import { joinSteps, keepText, keptParts, keptSplit, keptText, pathText } from "../budget.js";
import { keptKey, prefixesOf, recordKey, type Definition, type Key } from "../definitions.js";
import type { FlowNode } from "../flow-graph.js";
import type { ResolvedStep } from "../projection-steps.js";
import { sharing } from "../sharing.js";
import type { Alias, ChainEnd } from "./model.js";
import { permittedAt } from "./permitted.js";
import { writtenSourceRead } from "./walk.js";
import { testedRead } from "../contract/identity.js";
import type { Reads } from "../inherited/reads.js";

/**
 * For the tests: while `withoutChains` runs, no chain of copies is resolved, so a class is a read's own; the published
 * records, their writers included, are the same either way (the oracle sets a link's writer aside).
 */
let chainsOff = false;

export function withoutChains<T>(callback: () => T): T {
  const before = chainsOff;
  chainsOff = true;
  try {
    return callback();
  } finally {
    chainsOff = before;
  }
}

/** The path below an add's added value for a path below its list (an `addAll`'s value stands for the list's elements). */
export function addRest(d: Definition, rest: readonly string[]): readonly string[];
export function addRest(d: Definition, rest: Rest): Rest;
export function addRest(d: Definition, rest: Rest): Rest {
  if (d.how === "elements") return rest;
  return isSteps(rest) ? rest.slice(1) : rest.from(1);
}

/** The key an alias's read stands for at `rest` below its store; `null` beside or above its cell, where no read is. */
export function aliasKeyAt(contract: Contract, alias: Alias, asked: Rest): Key | null {
  const rest = restRef(contract, asked);
  if (rest.length < alias.at.length || alias.at.some((step, index) => rest.at(index) !== step))
    return null;
  return keyBelowRef(contract, alias.source, rest.from(alias.at.length));
}

/**
 * A key's whole stores, or its adds, by alias class (`aliasKey`), once per pass, in the key's own list (`wholeOf`):
 * their earliest as the representative, the later ones its members (`members`).
 */
export function* grouped(admission: Admission, list: readonly Definition[]): Reads<Definition[]> {
  const out: Definition[] = [];
  const first = new Map<string, Definition>();
  for (const d of list) {
    admission.pass.program.work.charge("indexSteps");
    const key = yield* aliasKey(admission, d);
    const representative = key === null ? undefined : first.get(key);
    if (representative === undefined) {
      if (key !== null) {
        keepText(admission.work, key.length);
        first.set(key, d);
      }
      out.push(d);
      continue;
    }
    admission.representative.set(d, representative);
    const members = admission.members.get(representative);
    if (members === undefined) admission.members.set(representative, [d]);
    else members.push(d);
  }
  return out;
}

/**
 * The class a whole store's value, or an add's added value (its class by its mode, an element or an `addAll`'s
 * elements), is an alias in: where it is a stable source path (`stablePath`), or a literal whose one
 * read cell is one and whose other cells are terms, at that cell's path, the literal's identity beside it (no
 * guard in it). The path, with the read's exact-path signature (`aliasSignature`), the handlers' facts at its node and
 * the written type the copy is decided by: stores of one class bring equal answers below the path, their own guards
 * apart (a literal's only below its cell, `covers`); `null` for any other store (an own entry).
 */
function* aliasKey(admission: Admission, d: Definition): Reads<string | null> {
  const { program, lists, handlers, contract } = admission.pass;
  if ((d.kind !== "whole" && d.kind !== "add") || d.value === undefined || !sharing()) return null;
  program.work.charge("aliasSteps");
  let alias: Alias | null = null;
  let shape = "";
  let written = "";
  const whole = stablePath(admission, d.value, d.node);
  if (whole !== null) {
    alias = { source: whole.source, read: whole.read, at: [], value: d.value };
    written = whole.written;
  } else if (program.hasOf.has(d.value)) {
    const cell = contract.loneRead(d.value);
    if (cell === null) return null;
    const path = pathText(cell.steps);
    const read = stablePath(admission, cell.value, d.node);
    if (read === null) return null;
    alias = {
      source: read.source,
      read: read.read,
      at: keptSplit(admission.work, path),
      value: cell.value,
    };
    written = read.written;
    shape = `${contract.identityOf(d.value).id}@${path}`;
  }
  // (a read a test may prove a kind of answers by itself: its proof is no class's, #3844)
  if (alias === null || testedRead(contract, alias.value)) return null;
  admission.aliases.set(d, alias);
  // (chains: the class of the read its clean copy's source is, to the chain's end; a member whose own source a test
  // touches keeps that source in its class, so one key's tests guard each class's members)
  const end = chainEnd(admission, alias.source, alias.read);
  if (end !== null) alias.chained = true;
  const read = end ?? { ...alias, written };
  return [
    d.kind === "add" ? `add:${d.how === "elements" ? "elements" : "element"}` : "",
    shape,
    end === null || untested(admission, alias.source) ? "" : alias.source,
    read.source,
    read.written,
    lists.aliasSignature(admission.pass.contract.keyText(read.source), read.read),
    handlers.afterSomeCreation(read.read) ? "h" : "",
    // (the member's own copied binding's written type at its read, which decides the copy, whatever its chain resolves
    // to: `let b: integer[] = raw` is no `let a = raw`,
    // docs/specifications/type-inference-accepted-record/sharing.md#r4-72)
    yield* writtenDomainKey(admission, alias),
    admission.pass.values.narrowingMark(alias.value),
  ].join("|");
}

interface ClassMemos {
  /**
   * The written types' names in the alias keys (`writtenDomainKey`): per written type and path into it, the name of its
   * spelling; and the name of each spelling, by the spelling, equal spellings one name (`w` and its order).
   */
  readonly writtenNames: Map<TypeTerm, Map<string, string>>;
  readonly spellings: Map<string, string>;
  /** Per read (its source and node), its chain's end (`chainEnd`), `null` where it is its own. */
  readonly chains: Map<string, ChainEnd | null>;
}

/** Each admission's class memos, kept as long as the admission (a pass's). */
const CLASS_MEMOS = new WeakMap<Admission, ClassMemos>();

function classMemosOf(admission: Admission): ClassMemos {
  let known = CLASS_MEMOS.get(admission);
  if (known === undefined)
    CLASS_MEMOS.set(
      admission,
      (known = { writtenNames: new Map(), spellings: new Map(), chains: new Map() }),
    );
  return known;
}

/**
 * The written type an alias's read copies at its path (a copy of a written binding is decided by it), as the class
 * key holds it: the name of the type's spelling, or the unwritten place whose own decision it copies with the path
 * into it (`inheritedAt`), `null` where the copied binding has none; the member's own, never its chain's end's
 * (docs/specifications/type-inference-accepted-record/sharing.md#r4-72).
 */
function* writtenDomainKey(admission: Admission, alias: Alias): Reads<string> {
  const written = yield* writtenSourceRead(admission, alias.value, []);
  if (written === null) return "null";
  if (written.from !== null)
    return `inherits ${written.from} ${keptText(admission.work, written.strip)}`;
  // (by its spelling's interned name, spelled once per written type and path: k copies of one long written type keep
  // k short names, never k spellings, #1255)
  const { writtenNames, spellings } = classMemosOf(admission);
  let byPath = writtenNames.get(written.term!);
  if (byPath === undefined) writtenNames.set(written.term!, (byPath = new Map()));
  const path = keptText(admission.work, written.strip);
  let name = byPath.get(path);
  if (name === undefined) {
    const spelling = JSON.stringify(permittedAt(written.term!, written.strip));
    name = spellings.get(spelling);
    if (name === undefined) {
      keepText(admission.work, spelling.length);
      name = `w${spellings.size}`;
      spellings.set(spelling, name);
    }
    byPath.set(path, name);
  }
  return name;
}

/**
 * Identity and chains: where a read's exact path is clean (the exact-path tests pass: its reaching definition reaches
 * every path below it, with no event between) and that definition's value is itself a stable source path, read where no
 * test of its keys holds it, the read stands for that read, its rest after it; followed to the chain's end, once per
 * read and pass, each link charged once. `null` where the read is its own end.
 */
function chainEnd(admission: Admission, source: Key, read: FlowNode): ChainEnd | null {
  if (chainsOff) return null;
  const first = keptParts(admission.work, source, read.id);
  const { chains } = classMemosOf(admission);
  const known = chains.get(first);
  if (known !== undefined) return known;
  const { program, exact, guards } = admission.pass;
  const links = new Set<string>([first]);
  let end: ChainEnd | null = null;
  let current = { source, read };
  for (;;) {
    program.work.charge("aliasSteps");
    const answer = exact.exactPath(admission.pass.contract.keyText(current.source), current.read);
    if ("fail" in answer || answer.def.kind !== "whole" || answer.def.value === undefined) break;
    const value = answer.def.value;
    const next = stablePath(admission, value, answer.def.node);
    if (next === null || guards.guardedRead(value) || guards.guardedBelowRead(value).length > 0)
      break;
    current = {
      source: keptKeyBelowIn(admission.pass.contract, next.source, answer.rest),
      read: next.read,
    };
    end = {
      ...current,
      written: keptText(
        admission.work,
        joinSteps([next.written], answer.rest).filter((x) => x !== ""),
      ),
    };
    const key = keptParts(admission.work, current.source, current.read.id);
    const known = chains.get(key);
    if (known !== undefined) {
      end = known ?? end;
      break;
    }
    // (a cycle of copies ends where it closes)
    if (links.has(key)) break;
    links.add(key);
  }
  for (const key of links) chains.set(key, end);
  return end;
}

/** Whether no test touches a source key: none of it, of a prefix of it, or of a key below it. */
function untested(admission: Admission, source: Key): boolean {
  // (a cursor's binding no test names: its family's shape requires it)
  if (isKeyId(source)) return true;
  const { guards, program } = admission.pass;
  const key = recordKey(source);
  if (guards.belowTested.has(key)) return false;
  for (const each of [key, ...prefixesOf(key)]) {
    program.work.charge("aliasSteps");
    if (tested(guards, each)) return false;
  }
  return true;
}

/**
 * Whether a class answers as one at `rest` below its stores: a copy's everywhere, a literal's below its alias
 * cell only (beside or above it each literal's own terms stand, with their own writers).
 */
export function covers(admission: Admission, representative: Definition, asked: Rest): boolean {
  const at = admission.aliases.get(representative)?.at ?? [];
  const rest = restRef(admission.pass.contract, asked);
  return rest.length >= at.length && at.every((step, index) => rest.at(index) === step);
}

/**
 * The stable source path a value reads: a binding (no host global) and property steps or literal indexes, the node
 * it is read at, and the path as written (distinct literal indexes are distinct paths, one key's `element`).
 */
function stablePath(
  admission: Admission,
  value: PlaceId,
  node: FlowNode,
): { readonly source: Key; readonly read: FlowNode; readonly written: string } | null {
  const { program } = admission.pass;
  const steps: string[] = [];
  const written: string[] = [];
  let at = value;
  let reading = node;
  for (let projection = program.projOf.get(at); projection !== undefined;) {
    program.work.charge("aliasSteps");
    const index = projection.step.op === "index" ? literalIndex(projection.node) : null;
    if (!stableSourceStep(projection.step) && index === null) return null;
    steps.push(projection.step.key);
    written.push(index === null ? projection.step.key : `[${index}]`);
    reading = projection.node ?? reading;
    at = projection.owner;
    projection = program.projOf.get(at);
  }
  const binding = program.occurrenceOf.get(at);
  if (binding === undefined || program.isHost(binding)) return null;
  return {
    source: keptKey(admission.work, binding, steps.reverse()),
    read: program.occNode.get(at) ?? reading,
    written: keptText(admission.work, written.reverse()),
  };
}

/** Whether a test of exactly `key` guards a branch or an operand region anywhere. */
export function tested(guards: CorePass["guards"], key: Key): boolean {
  return guards.branchCallables(key) !== undefined || guards.operandCallables(key) !== undefined;
}

/** The integer literal an index projection's expression selects by (`root.items[0]`), else `null`. */
function literalIndex(node: FlowNode | null): string | null {
  const expression = node?.expression;
  if (expression?.kind !== "indexExpression") return null;
  const index = unwrap(expression.index);
  return index.kind === "numberLiteral" && index.numericType === "integer" ? index.raw : null;
}

/**
 * Whether a projection's step extends a stable source path: a property's read (a declared member's included) or the
 * collector's element step; a literal index is taken apart by its caller.
 */
function stableSourceStep(step: ResolvedStep): boolean {
  return step.op === "property" || step.op === "declared" || step.op === "element";
}
