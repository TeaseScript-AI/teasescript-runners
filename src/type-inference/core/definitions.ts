import type {
  Expression,
  ForStatement,
  FunctionDeclaration,
  FunctionParameter,
} from "../../ast.js";
import type { PlaceId, SourceSite, TypeTerm } from "../graph.js";
import {
  joinSteps,
  keep,
  keepText,
  keptArray,
  keptSlice,
  keptSteps,
  keptText,
  pathTextLength,
  type WorkCounter,
  type WorkLedger,
} from "./budget.js";
import { isHandleKind } from "../../handle-members.js";
import type { Callable, CallSite, FlowLoop, FlowNode, FunctionRegion } from "./flow-graph.js";
import {
  makeItem,
  writerKey,
  type ContextWord,
  type Item,
  type ItemTag,
  type Writer,
} from "./items.js";
import { spellsEveryPart, termAt, typeTags, writtenOf, writtenSteps } from "./contract/terms.js";
import { conversionCategory, methodCategory } from "./method-categories.js";
import { withTransfer, type Transfer } from "./result.js";
import { siteKey } from "./program.js";
import type { KeyStep } from "./projection-steps.js";
import { restingOnDeadCode } from "./indexes/dead-stores.js";
import type { AnalysisInput } from "./region/input.js";
import { amend, Retained } from "./retained/retained.js";

/*
 * The definitions of the coarse core: every store, add, clear, removal, binding and return as a definition of a key at
 * its node, and the indexes the exact path asks of them. Nothing here evaluates a value.
 */

/**
 * A key: a place and a path of steps below it (`state.party.element.hp`), written `place|steps`. The collector's place
 * and the path are its identity; the place's label only shows it. A key, its path or its prefixes that a structure
 * keeps are made through the kept helpers below (`keptKey`, `keptPath`, …), which charge their text first;
 * `keyOf` and its kin make the ones a step only looks up or passes on. A key of a wrapper's family is its cursor
 * instead (`place#id`, `contract/key-ids.ts`), never its text; the helpers here read a key's text alone and refuse a
 * cursor (`barOf`), except `keyPlace`, which reads both.
 */
export type Key = string;

/**
 * A key the text helpers read (`barOf`): any text, never one whose type admits a cursor (`place#id`,
 * `contract/key-ids.ts`), so the compiler names a reader that passes a key in its identity (`CanonicalKey`) unnarrowed.
 */
export type TextKey<K extends Key> = [Extract<K, `${number}#${number}`>] extends [never]
  ? K
  : never;

export function keyOf(place: PlaceId, path: readonly KeyStep[]): Key {
  return `${place}|${path.join(".")}`;
}

/** `keyOf` of a path one `step` longer, from the key of its first `depth` steps: that key and the step's text. */
export function keyStep(key: Key, depth: number, step: KeyStep): Key {
  return depth === 0 ? `${key}${step}` : `${key}.${step}`;
}

/** The code unit of `.`, which joins a key's steps. */
const DOT = 46;

/** Where a key's text puts its `|`; a cursor has none, and is refused: its path is the arena's (`key-ids.ts`). */
function barOf(key: Key): number {
  const bar = key.indexOf("|");
  if (bar < 0) throw new Error(`The key cursor '${key}' was read as a key's text.`);
  return bar;
}

/** Whether a key is a cursor (`place#id`, `contract/key-ids.ts`), not a key's text. */
export function isCursor(key: Key): boolean {
  return key.indexOf("|") < 0;
}

/** A key's place: a text's up to its `|`, a cursor's up to its `#`. */
export function keyPlace(key: Key): PlaceId {
  const bar = key.indexOf("|");
  return Number(key.slice(0, bar < 0 ? key.indexOf("#") : bar));
}

export function keyPath<K extends Key>(key: TextKey<K>): string[] {
  const steps = key.slice(barOf(key) + 1);
  return steps === "" ? [] : steps.split(".");
}

/**
 * The path steps of a choice object's button value (V30 §19), per record alternative: a record's
 * `value` where it has the key (`SELECTED_VALUE`), its `text` where it has none (`SELECTED_TEXT`), answered where the
 * path meets the records (a literal's objects). No property's step has a `#`.
 */
export const SELECTED_VALUE = "#value";
export const SELECTED_TEXT = "#text";

/**
 * A key as the record keys its selection steps read, for the tests of those keys: a test of `o.value` marks the
 * button values that are `o`'s values, as it marks a read of `o.value`.
 */
export function recordKey(key: Key): Key {
  return key.includes("#") ? keyOf(keyPlace(key), recordPath(keyPath(key))) : key;
}

export function recordPath(path: readonly string[]): readonly string[] {
  return path.some((step) => step === SELECTED_VALUE || step === SELECTED_TEXT)
    ? path.map((step) =>
        step === SELECTED_VALUE ? "value" : step === SELECTED_TEXT ? "text" : step,
      )
    : path;
}

/** The prefixes of a key, the nearest first: `a|b.c` has `a|b` and `a|`. */
export function prefixesOf(key: Key): Key[] {
  const place = keyPlace(key);
  const path = keyPath(key);
  const prefixes: Key[] = [];
  for (let length = path.length - 1; length >= 0; length -= 1)
    prefixes.push(keyOf(place, path.slice(0, length)));
  return prefixes;
}

/** A node of a `KeyTrie`: a key's step below its parent's, and the key ending there, if one does. */
interface TrieNode {
  readonly children: Map<string, TrieNode>;
  key: Key | null;
}

/**
 * A set of keys as a trie of their steps per place, so a key's prefixes among them are found by one walk down
 * the key's own steps as far as the trie holds them (each step a visit, charged to `counter`), never by a key made per
 * prefix of its path: a long key of a place keyed only near its root is asked in a step or two. Built on its first
 * question, the program's (`WorkLedger.shared`).
 */
export class KeyTrie {
  /** Its trie, built on its first question (#1072 1b: a record, the one thing it fills later). */
  readonly #built = Retained.record<{ roots: Map<PlaceId, TrieNode> | null }>("KeyTrie.built", {
    roots: null,
  });

  public constructor(
    readonly work: WorkLedger,
    readonly counter: WorkCounter,
    readonly keys: () => Iterable<Key>,
  ) {
    Retained.owner(this, "KeyTrie");
  }

  /** The trie, built on its first question. */
  #rooted(): Map<PlaceId, TrieNode> {
    if (this.#built.roots !== null) return this.#built.roots;
    amend(this);
    this.#built.roots = this.work.shared(() => this.#build());
    return this.#built.roots;
  }

  /** The keys of the set at or above `key`, the nearest first; `self`: the key itself too. */
  public above(key: Key, self: boolean): Key[] {
    const roots = this.#rooted();
    let node = roots.get(keyPlace(key));
    const found: Key[] = [];
    if (node === undefined) return found;
    const steps = key.slice(barOf(key) + 1);
    this.work.charge(this.counter);
    if (node.key !== null && (self || steps !== "")) found.push(node.key);
    for (let at = 0; at < steps.length && node !== undefined;) {
      const dot = steps.indexOf(".", at);
      const end = dot < 0 ? steps.length : dot;
      node = node.children.get(steps.slice(at, end));
      at = end + 1;
      if (node === undefined) break;
      this.work.charge(this.counter);
      if (node.key !== null && (self || end < steps.length)) found.push(node.key);
    }
    return found.reverse();
  }

  /**
   * The keys of the set along a place's path of `steps` (the path's own key too where `self`), the shortest first, each
   * with its depth: one walk down the steps as far as the trie holds them.
   */
  public along(
    place: PlaceId,
    steps: { readonly length: number; at(index: number): string | undefined },
    self: boolean,
  ): { readonly key: Key; readonly depth: number }[] {
    const roots = this.#rooted();
    let node = roots.get(place);
    const found: { key: Key; depth: number }[] = [];
    if (node === undefined) return found;
    this.work.charge(this.counter);
    if (node.key !== null && (self || steps.length > 0)) found.push({ key: node.key, depth: 0 });
    for (let depth = 1; depth <= steps.length; depth += 1) {
      node = node.children.get(steps.at(depth - 1)!);
      if (node === undefined) break;
      this.work.charge(this.counter);
      if (node.key !== null && (self || depth < steps.length)) found.push({ key: node.key, depth });
    }
    return found;
  }

  /**
   * The keys of the set one step aside from a place's path: per step the other one `aside` names there, if any. One walk
   * down the path as far as the trie holds it, and no text for a key the set lacks.
   */
  public beside(
    place: PlaceId,
    steps: readonly string[],
    aside: readonly (string | null)[],
  ): Key[] {
    let node = this.#rooted().get(place);
    const found: Key[] = [];
    for (let depth = 0; depth < steps.length && node !== undefined; depth += 1) {
      this.work.charge(this.counter);
      const other = aside[depth] ?? null;
      const key = other === null ? null : (node.children.get(other)?.key ?? null);
      if (key !== null) found.push(key);
      node = node.children.get(steps[depth]!);
    }
    return found;
  }

  /** Whether a key of the set stands above `key`. */
  public any(key: Key): boolean {
    return this.above(key, false).length > 0;
  }

  #build(): Map<PlaceId, TrieNode> {
    const roots = Retained.map<PlaceId, TrieNode>("KeyTrie.roots");
    for (const key of this.keys()) {
      this.work.charge("indexSteps");
      const place = keyPlace(key);
      let node: TrieNode | undefined = roots.get(place);
      if (node === undefined)
        roots.set(place, (node = { children: Retained.map("KeyTrie.children"), key: null }));
      for (const step of keyPath(key)) {
        this.work.charge("indexSteps");
        let child: TrieNode | undefined = node.children.get(step);
        if (child === undefined) {
          keep(this.work, 2);
          node.children.set(
            step,
            (child = { children: Retained.map("KeyTrie.children"), key: null }),
          );
        }
        node = child;
      }
      node.key = key;
    }
    return roots;
  }
}

/** `keyOf`, its text charged before it is made (`keepText`). */
export function keptKey(work: WorkLedger, place: PlaceId, path: readonly string[]): Key {
  keepText(work, String(place).length + 1 + pathTextLength(path));
  return keyOf(place, path);
}

/** The number of steps of a key's path (`keyPath(key).length`), made nothing. */
export function keyDepth<K extends Key>(key: TextKey<K>): number {
  const bar = barOf(key);
  if (bar === key.length - 1) return 0;
  let depth = 1;
  for (let at = key.indexOf(".", bar + 1); at >= 0; at = key.indexOf(".", at + 1)) depth += 1;
  return depth;
}

/** `keyPath`, its steps charged by the key's text before they are made (`keepText`). */
export function keptPath<K extends Key>(work: WorkLedger, key: TextKey<K>): string[] {
  keepText(work, key.length);
  return keyPath(key);
}

/** The key `rest` below `key` (what `keyOf(keyPlace(key), [...keyPath(key), ...rest])` gives). */
export function keyBelow<K extends Key>(key: TextKey<K>, rest: readonly string[]): Key {
  barOf(key);
  if (rest.length === 0) return key;
  return key.endsWith("|") ? `${key}${rest.join(".")}` : `${key}.${rest.join(".")}`;
}

/** `keyBelow`, charged before it is made (`keepText`). */
export function keptKeyBelow(work: WorkLedger, key: Key, rest: readonly string[]): Key {
  if (rest.length > 0) keepText(work, key.length + 1 + pathTextLength(rest));
  return keyBelow(key, rest);
}

/** `keyOfText`, its text charged before it is made (`keepText`). */
export function keptKeyOfText(work: WorkLedger, place: PlaceId, text: string): Key {
  keepText(work, String(place).length + 1 + text.length);
  return keyOfText(place, text);
}

/** The key of a path given by its text below `key`: what `keyBelow` makes of the path's steps. */
export function keyBelowText<K extends Key>(key: TextKey<K>, text: string): Key {
  barOf(key);
  if (text === "") return key;
  return key.endsWith("|") ? `${key}${text}` : `${key}.${text}`;
}

/** `keyBelowText`, charged before it is made (`keepText`). */
export function keptKeyBelowText<K extends Key>(
  work: WorkLedger,
  key: TextKey<K>,
  text: string,
): Key {
  if (text !== "") keepText(work, key.length + 1 + text.length);
  return keyBelowText(key, text);
}

/** A key's path as text (what `keyPath(key).join(".")` gives). */
export function keyPathText<K extends Key>(key: TextKey<K>): string {
  return key.slice(barOf(key) + 1);
}

/** `keyPathText`, charged before it is made (`keepText`). */
export function keptPathText<K extends Key>(work: WorkLedger, key: TextKey<K>): string {
  keepText(work, key.length);
  return keyPathText(key);
}

/** The key of `place` and a path already written as text (`keyOf(place, text.split("."))`). */
export function keyOfText(place: PlaceId, text: KeyStep): Key {
  return `${place}|${text}`;
}

/**
 * The key one step above `key`, its last step and the dot before it gone (`place|` above a first step), its text charged
 * before it is made; `null` at a place's own key.
 */
export function keptParent<K extends Key>(work: WorkLedger, key: TextKey<K>): Key | null {
  const bar = barOf(key);
  if (bar === key.length - 1) return null;
  const dot = key.lastIndexOf(".");
  const end = dot > bar ? dot : bar + 1;
  keepText(work, end);
  return key.slice(0, end);
}

/** `prefixesOf`, each prefix's text charged before it is made (`keepText`). */
export function keptPrefixes(work: WorkLedger, key: Key): Key[] {
  const steps = keptPath(work, key);
  // (a prefix is the key without its last step and the dot before it, `place|` the last)
  for (let length = steps.length - 1, size = key.length; length >= 0; length -= 1) {
    size -= steps[length]!.length + (length > 0 ? 1 : 0);
    keepText(work, size);
  }
  return prefixesOf(key);
}

/**
 * What a definition does to its key: a whole store (an argument, a default and a return too); an `add` or `addAll`; a
 * `clear`; a removal, which leaves every element possible (`weaken`); a change that may stand there instead (`possible`,
 * `#possible`); or a fixed value (`const`: a parameter's fully written type, which answers its reads instead of its
 * arguments, `answeredTransfer`; a function's `null` where its body ends; a dict loop's text key).
 */
export type DefinitionKind = "whole" | "add" | "clear" | "weaken" | "possible" | "const";

export interface Definition {
  /** Its index in the order definitions were made, for memo keys. */
  readonly uid: number;
  readonly kind: DefinitionKind;
  /** A store or mutator through an element step: weak, never the exact path's definition. */
  readonly weak: boolean;
  readonly key: Key;
  readonly place: PlaceId;
  readonly path: readonly string[];
  /** The stored or added value, for a whole store and an add. */
  readonly value?: PlaceId;
  readonly node: FlowNode;
  /** The store's kind (`initializer`, `assignment`, `element`, `elements`, ...), `return`, `argument`, a method. */
  readonly how: string;
  /** Where its diagnostics sit: the stored value, the argument, the returned value. */
  readonly site: SourceSite;
  /** The function of an argument, a parameter default or a return. */
  readonly fn?: number;
  /** The place a store writes into, whose projection's owner is the store's receiver. */
  readonly into?: PlaceId;
  /** The key of the receiver a store through a member or an add changes, for the receiver rule (`certain`). */
  readonly recv: Key | null;
  /** Where that receiver is prepared (`certain`), or `null`. */
  readonly prep: FlowNode | null;
  /** A fixed value's items. */
  readonly items?: readonly Item[];
  /** A loop's exit definition: the add it stands for, and its loop. */
  readonly orig?: Definition;
  readonly loop?: ForLoopFacts;
}

/**
 * A statement's own store: a whole or an add. The `clear` and `weaken` definitions `#removal` makes at the same node
 * are its value's, made before the store lands (V30 §5, #3706). It guards only its two readers, `statementStores` and
 * `DefinitionLists.#atNode`: a reader over `byKey` or `storeDefs` that picks or orders one node's definitions goes
 * round it.
 */
function isOwnStore(d: Definition): boolean {
  return d.kind === "whole" || d.kind === "add";
}

/**
 * Each statement node's own store definition of `storeDefs`, where a statement's check reads its destination: its own
 * store (`isOwnStore`) before a definition its value makes, a kept one before one admission rejected, else the
 * earliest.
 */
export function statementStores(
  storeDefs: readonly Definition[],
  kept: (d: Definition) => boolean,
): Map<FlowNode, Definition> {
  const stores = new Map<FlowNode, Definition>();
  for (const takes of [(d: Definition) => isOwnStore(d) && kept(d), isOwnStore, kept, () => true])
    for (const d of storeDefs) if (!stores.has(d.node) && takes(d)) stores.set(d.node, d);
  return stores;
}

/**
 * ADR 0021 rule 7.3: the written type an added value lands in: the receiver's element for an `add`, the receiver's own
 * for an `addAll`'s list; `null` where the receiver's element type is not written.
 */
export function writtenInsertion(program: AnalysisInput, d: Definition): TypeTerm | null {
  if (d.kind !== "add" || d.value === undefined) return null;
  const written = writtenOf(program.place(d.place).kind);
  const receiver = written === null ? null : termAt(written, d.path);
  const element = receiver === null ? null : termAt(receiver, ["element"]);
  if (element === null || typeTags(element).includes("unknown")) return null;
  return d.how === "elements" ? receiver : element;
}

/** A definition's destination: a store's own path; an add's, the element of the collection it adds to. */
export function destinationOf(d: Definition): readonly string[] {
  return d.kind === "add" ? joinSteps(d.path, ["element"]) : d.path;
}

/**
 * The definition that binds a formal: a whole store of `value` into the parameter place `formal` at `node`, an
 * argument's or a default's, its diagnostics at `site`.
 */
function boundTransfer(
  work: WorkLedger,
  formal: PlaceId,
  value: PlaceId,
  node: FlowNode,
  site: SourceSite,
  how: "argument" | "parameter default",
  fn: number,
): Omit<Definition, "uid"> {
  return {
    kind: "whole",
    weak: false,
    key: keptKey(work, formal, []),
    place: formal,
    path: [],
    value,
    node,
    how,
    site,
    fn,
    recv: null,
    prep: null,
  };
}

/** A value's site as the source writes it. */
function writtenSite(file: number, value: Expression): SourceSite {
  return { file, start: value.span.start.offset, end: value.span.end.offset };
}

/**
 * A transfer's site, its record kept on it under a symbol no projection, JSON or ordering key reads: one fixed record of
 * references, its assembly a step and its keeping a unit.
 */
function transferSite(work: WorkLedger, site: SourceSite, transfer: Transfer): SourceSite {
  work.charge("indexSteps");
  keep(work, 1);
  return withTransfer(site, transfer);
}

/** A parameter place's declaration in `fn`, by its index. */
function parameterOf(
  program: AnalysisInput,
  fn: FunctionDeclaration,
  place: PlaceId,
): FunctionParameter | undefined {
  const kind = program.ownPlaces[place]?.kind;
  return kind?.kind === "parameter" ? fn.parameters[kind.index] : undefined;
}

/**
 * Where a function ends without a value (V30 §17), each a diagnostic's site as today's checker gives it: a live bare
 * `return` at its statement, the end of the body at the function's name, each with its kind; the whole function, with
 * none, where neither is found.
 */
function noValueSites(
  program: AnalysisInput,
  region: FunctionRegion,
  whole: SourceSite,
): { readonly site: SourceSite; readonly kind: "bare" | "end" | null }[] {
  const sites: { readonly site: SourceSite; readonly kind: "bare" | "end" | null }[] = [];
  let end = false;
  for (const exit of program.flow.predecessors(region.void)) {
    program.work.charge("indexSteps");
    if (!program.liveWay(exit, region.void)) continue;
    const statement = exit.statement;
    if (statement?.kind === "returnStatement" && exit.span !== null)
      sites.push({
        site: { file: exit.file, start: exit.span.start.offset, end: exit.span.end.offset },
        kind: "bare",
      });
    else end = true;
  }
  if (end) sites.push({ site: writtenSite(region.file, region.declaration.name), kind: "end" });
  return sites.length === 0 ? [{ site: whole, kind: null }] : sites;
}

/** The facts of a `for` loop with a held iterable whose body ends with an add, for its exit definition. */
export interface ForLoopFacts {
  readonly loop: FlowLoop;
  /** The ways back to the head from the body: the body's end, a `continue`. */
  readonly backs: readonly FlowNode[];
  /** The iterable's value place and node. */
  readonly value: PlaceId;
  readonly node: FlowNode;
}

/** The number of comparisons a sort of `count` elements is charged. */
export function sortCost(count: number): number {
  return count <= 1 ? count : count * Math.ceil(Math.log2(count));
}

/** The index of the first of the sorted positions at least `target`: a binary search, each comparison charged. */
function lowerBound(work: WorkLedger, positions: readonly number[], target: number): number {
  work.charge("eventSteps");
  let low = 0;
  let high = positions.length;
  while (low < high) {
    work.charge("eventSteps");
    const middle = (low + high) >> 1;
    if (positions[middle]! < target) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** A range of dominator positions, both ends included. */
export type PositionRange = readonly [number, number];

/**
 * Live call sites outside block code: their call-ins' and call-outs' dominator positions, sorted, as `sitePositions`
 * holds every site's; and where each call ends in its file's text (an operand region's calls: a call enters after its
 * arguments), by file, sorted. One callee's sites (or those that name none), made once on its first read and shared, so
 * a site with several callees stands in each of their lists; a set's short lists merged; or every site.
 */
export interface CallList {
  readonly positions: readonly number[];
  readonly texts: ReadonlyMap<number, readonly number[]>;
}

/** The call sites that may run a set of callables (`DefinitionIndex.callEvents`), as the shared lists that hold them. */
export type CallEvents = readonly CallList[];

/**
 * A callee's list is shared as it is where it holds more positions than this, and merged with the set's other short
 * lists otherwise: a query reads one list per such callee, and a set's merge reads at most this many positions per
 * callee.
 */
const SHARED_SITES = 64;

/**
 * The steps one set's call events may take (its callables, the callers it walks, the lists it reads and the short lists'
 * positions it merges); past them, every call site is its event: V30 §13's analysis limit.
 */
const CALL_STEPS = 64;

/** The definitions of a program, made once. */
export class DefinitionIndex {
  readonly byKey = Retained.map<Key, Definition[]>("DefinitionIndex.byKey");
  /** The stores into a literal's own cells and properties, by the cell or property place. */
  readonly cellDefs = Retained.map<PlaceId, Definition[]>("DefinitionIndex.cellDefs");
  /** The stores into each destination key (an add at its element), with the path below the key they reach. */
  readonly candidates = Retained.map<
    Key,
    { readonly d: Definition; readonly at: readonly string[] }[]
  >("DefinitionIndex.candidates");
  /** The stores and adds into places; and the returns, arguments and parameter defaults (`transferDefs`). */
  readonly storeDefs: Definition[] = [];
  /** The `possible` definitions beside them, which no statement's check reads for its destination. */
  readonly #possibleDefs: Definition[] = [];
  /**
   * The stores into or below a property of a play's own handle in its blocks (V30 §22): that name's place holds its
   * kind by itself, so no reader of `storeDefs` may take them for what a variable is given.
   * None in a script that holds a type test (r4-577).
   */
  readonly ownHandleStores: Definition[] = [];
  readonly transferDefs: Definition[] = [];
  /** A dead call's arguments for written parameters, by the parameter's key: candidates, never definitions. */
  readonly deadArguments = Retained.map<Key, Definition[]>("DefinitionIndex.deadArguments");
  /** A binding's declaration: its initializer or its loop binding. */
  readonly declOf = Retained.map<PlaceId, Definition>("DefinitionIndex.declOf");
  /** A loop's exit definition per collection key. */
  readonly loopAdds = Retained.map<Key, Definition[]>("DefinitionIndex.loopAdds");
  /** The definitions storing each value, literal cells included. */
  readonly byValue = Retained.map<PlaceId, Definition[]>("DefinitionIndex.byValue");
  /** The operation a fallback operand or a default belongs to: it lands where the operation's result lands. */
  readonly fallbackOf = Retained.map<PlaceId, PlaceId>("DefinitionIndex.fallbackOf");
  /** The values external data enters by (a syntactic set: where each lands is admission's landing index). */
  readonly ingress = Retained.set<PlaceId>("DefinitionIndex.ingress");
  /** Each ingress by the key of its leaf (`ingressLeaf`): the value its own expression's writer names. */
  readonly ingressAt = Retained.map<string, PlaceId>("DefinitionIndex.ingressAt");
  /** The keys below each key that have definitions. */
  readonly #keysBelow = Retained.map<Key, Key[]>("DefinitionIndex.#keysBelow");
  readonly #foreignAt = Retained.set<Key>("DefinitionIndex.#foreignAt");
  readonly #foreignBelow = Retained.set<Key>("DefinitionIndex.#foreignBelow");
  /**
   * The callables of `#foreignAt`'s stores, by the key stored (`#storersAt`), and by that key and each of its prefixes
   * (`#storersBelow`).
   */
  readonly #storersAt = Retained.map<Key, Callable[]>("DefinitionIndex.#storersAt");
  readonly #storersBelow = Retained.map<Key, Callable[]>("DefinitionIndex.#storersBelow");
  /** Each callable's callers by a live call or transfer outside a block's own code (`#ordinaryCallables`' edges). */
  readonly #callers = Retained.map<Callable, Callable[]>("DefinitionIndex.#callers");
  /**
   * The sites `sitePositions` holds, by each callee they name, `null` for those that name none (`#sitesInto`), and as
   * `CallList`s, made on a callee's first read (`#callsInto`).
   */
  readonly #sitesInto = Retained.map<Callable | null, CallSite[]>("DefinitionIndex.#sitesInto");
  readonly #callsInto = Retained.map<Callable | null, CallList>("DefinitionIndex.#callsInto");
  readonly #heldSites = Retained.array<CallSite>("DefinitionIndex.#heldSites");
  /** Every site `sitePositions` holds, as one list made on its first read: the call events of a set past `CALL_STEPS`. */
  readonly #allCalls = Retained.array<CallList>("DefinitionIndex.#allCalls");
  /** `callEvents` per set of callables, by their regions' ids. */
  readonly #callEvents = Retained.map<string, CallEvents>("DefinitionIndex.#callEvents");
  /** `restingOnDeadCode`, made on its first read: one set. */
  readonly #resting = Retained.array<ReadonlySet<PlaceId>>("DefinitionIndex.#resting");
  /** `callEventsOf` per key. */
  readonly #callEventsOf = Retained.map<Key, CallEvents>("DefinitionIndex.#callEventsOf");
  /** The keys with a definition or a loop's exit definition, and those another callable stores, as tries. */
  readonly stored: KeyTrie;
  readonly foreign: KeyTrie;
  /** The sites of each asked holder's own writers (`hasWriter`), gathered on its first question. */
  readonly #writerSites = Retained.map<Key, ReadonlySet<string>>("DefinitionIndex.#writerSites");
  /** Each parameter's default (`defaultOf`), kept as `#parameterDefaults` makes it. */
  readonly #defaultOf = Retained.map<PlaceId, Definition>("DefinitionIndex.#defaultOf");
  /** The dominator positions of every live call site's call-in and call-out outside block code, sorted. */
  readonly sitePositions: readonly number[];
  /**
   * The callables ordinary code may run, whose stores `ownedAway` and `storersOf` count (a callable holding an
   * invalidation of a collection counts for it too).
   */
  readonly ordinary: ReadonlySet<Callable>;
  /**
   * Its definitions' serial, counted as they are made, and whether some cell has two elements or more (`manyCells`)
   * (#1072 1b: a record).
   */
  readonly #count = Retained.record("DefinitionIndex.count", { serial: 0, manyCells: false });

  /** #2289: whether some cell has two elements or more, so a literal's cell can decide a path (`literalRoute`). */
  public get manyCells(): boolean {
    return this.#count.manyCells;
  }

  public constructor(
    readonly program: AnalysisInput,
    /** The stores into or below a dict's `values` or `keys`, and the removals from it: no definition is made (#2378). */
    readonly unstored: ReadonlySet<PlaceId> = Retained.set("DefinitionIndex.unstored"),
  ) {
    const work = program.work;
    this.stored = new KeyTrie(
      work,
      "rdWalk",
      // (#1072 R26: captures `this`, an owner)
      Retained.closure("DefinitionIndex.stored", () => [
        ...this.byKey.keys(),
        ...this.loopAdds.keys(),
      ]),
    );
    this.foreign = new KeyTrie(
      work,
      "ownerSteps",
      // (#1072 R26: captures `this`, an owner)
      Retained.closure("DefinitionIndex.foreign", () => this.#foreignAt),
    );
    const parameterDefaults = new Map<
      PlaceId,
      { readonly value: PlaceId; readonly site: SourceSite }
    >();
    for (const constraint of program.constraints) {
      work.charge("indexSteps");
      for (const operand of [
        constraint.kind === "fallback" ? constraint.left : undefined,
        constraint.kind === "fallback" ? constraint.right : undefined,
        constraint.kind === "get" || constraint.kind === "load" ? constraint.fallback : undefined,
        "named" in constraint
          ? constraint.named.find((argument) => argument.name === "default")?.value
          : undefined,
      ])
        if (typeof operand === "number" && "result" in constraint)
          this.fallbackOf.set(operand, constraint.result);
      if (constraint.kind === "store" && constraint.how === "parameter default") {
        parameterDefaults.set(constraint.into, { value: constraint.value, site: constraint.site });
        continue;
      }
      if (constraint.kind === "store") this.#store(constraint);
      else if (constraint.kind === "return") this.#return(constraint);
      else if (constraint.kind === "call") this.#arguments(constraint);
      else if (
        constraint.kind === "operation" &&
        constraint.contract.family === "method" &&
        typeof constraint.receiver === "number"
      ) {
        const effect = methodCategory(constraint.contract.name)?.receiver;
        if (effect !== undefined)
          this.#removal(constraint.receiver, constraint.contract.name, effect, constraint.site);
      }
    }
    this.#parameterDefaults(parameterDefaults);
    this.#ingress();
    this.#loopAdds();
    this.#constants();
    for (const definitions of [...this.byKey.values(), ...this.cellDefs.values()])
      for (const d of definitions)
        if (d.value !== undefined) {
          work.charge("indexSteps");
          append(this.byValue, d.value, d);
        }
    const ordinary = this.#ordinaryCallables();
    this.ordinary = ordinary;
    for (const d of [...this.storeDefs, ...this.#possibleDefs]) {
      work.charge("ownerSteps", d.path.length + 1);
      const owner = program.callableAt(d.node);
      if (
        !program.live(d.node) ||
        owner === null ||
        program.flow.regions[d.node.region]!.kind === "handler" ||
        owner === this.declaringCallable(d.place) ||
        !ordinary.has(owner)
      )
        continue;
      this.#foreignAt.add(d.key);
      this.#foreignBelow.add(d.key);
      appendNew(this.#storersAt, d.key, owner);
      appendNew(this.#storersBelow, d.key, owner);
      for (const prefix of keptPrefixes(this.program.work, d.key)) {
        this.#foreignBelow.add(prefix);
        appendNew(this.#storersBelow, prefix, owner);
      }
    }
    const sites = new Set<number>();
    for (const site of program.flow.sites) {
      let held = false;
      for (const node of [site.callIn, site.callOut])
        if (program.live(node) && !program.inBlockCode(node)) {
          sites.add(program.position(node));
          held = true;
        }
      if (!held) continue;
      this.#heldSites.push(site);
      work.charge("ownerSteps", 1 + site.callees.length);
      if (site.callees.length === 0) append(this.#sitesInto, null, site);
      for (const callee of site.callees) append(this.#sitesInto, callee, site);
    }
    this.sitePositions = [...sites].sort((a, b) => a - b);
    work.charge("eventSteps", 2 * program.flow.sites.length + sortCost(this.sitePositions.length));
    for (const [key] of this.byKey) {
      const place = keyPlace(key);
      const path = keyPath(key);
      for (let length = 0; length < path.length; length += 1) {
        work.charge("indexSteps");
        append(this.#keysBelow, keptKey(this.program.work, place, path.slice(0, length)), key);
      }
    }
    Retained.owner(this, "DefinitionIndex");
  }

  /**
   * The callables ordinary code may run: each one no block runs, and each one a live call or transfer outside block
   * code in one of them, or in the startup, enters; a worklist over those edges, each once.
   */
  #ordinaryCallables(): ReadonlySet<Callable> {
    const { flow, work } = this.program;
    const ordinary = Retained.set(
      "DefinitionIndex.ordinary",
      flow.callables.filter((callable) => !flow.blockCalled.has(callable)),
    );
    const queue = [...ordinary];
    const reach = (callable: Callable): void => {
      work.charge("ownerSteps");
      if (ordinary.has(callable)) return;
      ordinary.add(callable);
      queue.push(callable);
    };
    const onward = new Map<Callable, Callable[]>();
    const started: Callable[] = [];
    for (const { node, from, into } of flow.entrances) {
      work.charge("ownerSteps");
      if (!this.program.live(node) || this.program.handlerOf(node) !== null) continue;
      for (const callee of into)
        if (from === null) started.push(callee);
        else {
          append(onward, from, callee);
          appendNew(this.#callers, callee, from);
        }
    }
    for (const callable of started) reach(callable);
    while (queue.length > 0) for (const callee of onward.get(queue.pop()!) ?? []) reach(callee);
    return ordinary;
  }

  /** Sites as a `CallList`: a step per site and its sorts; `positions` where they are known sorted. */
  #callList(sites: readonly CallSite[], positions?: readonly number[]): CallList {
    const { program } = this;
    const work = program.work;
    const found = new Set<number>();
    const texts = Retained.map<number, number[]>("DefinitionIndex.#callList.texts");
    for (const site of sites) {
      work.charge("ownerSteps");
      if (positions === undefined)
        for (const node of [site.callIn, site.callOut])
          if (program.live(node) && !program.inBlockCode(node)) found.add(program.position(node));
      const at = site.callIn;
      if (program.live(at) && !program.inBlockCode(at) && at.span !== null)
        append(texts, at.file, at.span.end.offset);
    }
    for (const offsets of texts.values()) {
      work.charge("ownerSteps", sortCost(offsets.length));
      offsets.sort((a, b) => a - b);
    }
    if (positions !== undefined) return { positions, texts };
    const sorted = Retained.array("DefinitionIndex.#callList.positions", [...found]);
    sorted.sort((a, b) => a - b);
    work.charge("ownerSteps", sortCost(sorted.length));
    return { positions: sorted, texts };
  }

  /** `callee`'s `CallList` (`null`: the sites that name none), made on its first read; `undefined` with no sites. */
  #listOf(callee: Callable | null): CallList | undefined {
    const known = this.#callsInto.get(callee);
    if (known !== undefined) return known;
    const sites = this.#sitesInto.get(callee);
    if (sites === undefined) return undefined;
    const made = this.#callList(sites);
    this.#callsInto.set(callee, made);
    return made;
  }

  /** Whether a place's type may rest on code that cannot run (`restingOnDeadCode`). */
  public restsOnDeadCode(place: PlaceId): boolean {
    if (this.#resting.length === 0) this.#resting.push(restingOnDeadCode(this.program, this));
    return this.#resting[0]!.has(place);
  }

  /** `#allCalls`, made on its first read from `sitePositions` and the held sites' texts. */
  #everyCall(): CallEvents {
    if (this.#allCalls.length === 0)
      this.#allCalls.push(this.#callList(this.#heldSites, this.sitePositions));
    return this.#allCalls;
  }

  #add(d: Omit<Definition, "uid">, cell = false): Definition {
    const made: Definition = { uid: this.#count.serial++, ...d };
    if (cell) {
      append(this.cellDefs, made.place, made);
      this.#count.manyCells ||= this.cellDefs.get(made.place)!.length > 1;
    } else {
      append(this.byKey, made.key, made);
      this.program.work.charge("defs");
    }
    return made;
  }

  #candidate(d: Definition, key: Key, at: readonly string[] = []): void {
    append(this.candidates, key, { d, at });
  }

  /** Where the receiver of a store or a mutator is prepared: its read's node (the receiver rule, `certain`). */
  #receiverNode(value: PlaceId): FlowNode | null {
    return this.program.occNode.get(value) ?? this.program.projOf.get(value)?.node ?? null;
  }

  #store(constraint: Extract<AnalysisInput["constraints"][number], { kind: "store" }>): void {
    const program = this.program;
    // (#2378: a store into or below a dict's `values` or `keys`, a list nothing holds, goes into nothing: no definition)
    if (this.unstored.has(constraint.into)) return;
    const target = program.targetRoot(constraint.into, true);
    const projection = program.projOf.get(constraint.into);
    const add =
      ["element", "elements", "entry"].includes(constraint.how) &&
      projection !== undefined &&
      projection.step.op !== "index";
    // an add takes effect at its call, in the order the lowering evaluates the arguments; what a read of several fields
    // gives (`speakerProperties`) stands from the session's start
    const node =
      constraint.how === "start value"
        ? program.flow.startup.entry
        : constraint.how === "loop variable"
          ? (program.flow.loopBindingAt(constraint.site) ?? program.effectNode(constraint.site))
          : add && projection.node !== null && projection.node.expression?.kind === "callExpression"
            ? projection.node
            : program.effectNode(constraint.site);
    // (the definition keeps its path: an add's receiver path made here, or the target's, which `targetRoot` made fresh)
    const path = add
      ? keptSlice(this.program.work, target.path, 0, target.path.length - 1)
      : keptArray(this.program.work, target.path);
    const key = keptKey(this.program.work, target.root, path);
    const cell = program.cellOwner.has(target.root) || program.hasOf.has(target.root);
    if (node === null) return;
    const d = this.#add(
      {
        kind: add ? "add" : "whole",
        weak: constraint.among === true || path.includes("element"),
        key,
        place: target.root,
        path,
        value: constraint.value,
        node,
        how: constraint.how,
        site: constraint.site,
        into: constraint.into,
        recv: add
          ? key
          : path.length > 0
            ? keptKey(this.program.work, target.root, path.slice(0, -1))
            : null,
        prep: add
          ? this.#receiverNode(projection.owner)
          : node.prepared !== undefined
            ? node.prepared
            : null,
      },
      cell,
    );
    if (cell) {
      const kinds = program.hasOf.get(target.root) ?? [];
      if (
        !program.holdsTypeTest &&
        !add &&
        path.length > 0 &&
        program.place(target.root).kind.kind === "binding" &&
        kinds.some(({ type }) => type.kind === "atom" && isHandleKind(type.name))
      )
        this.ownHandleStores.push(d);
      return;
    }
    if (
      constraint.how === "initializer" ||
      constraint.how === "start value" ||
      constraint.how === "loop variable"
    )
      this.declOf.set(target.root, d);
    this.storeDefs.push(d);
    this.#possible(d, constraint.into);
    this.#candidate(
      d,
      add ? keptKey(this.program.work, target.root, target.path) : key,
      add && constraint.how === "elements" ? ["element"] : [],
    );
  }

  #return(constraint: Extract<AnalysisInput["constraints"][number], { kind: "return" }>): void {
    if (constraint.value === null) return;
    const program = this.program;
    const fn = program.functionOf(constraint.fn);
    const node =
      program.flow.statementAt(constraint.site) ?? program.effectNode(constraint.site) ?? null;
    if (node === null) return;
    const written = node.statement?.kind === "returnStatement" ? node.statement.value : null;
    const declaration = program.functionRegion(constraint.fn)?.declaration;
    // its diagnostics sit on the returned value as written, its parentheses included (#4016)
    const site =
      written === null
        ? (program.ownPlaces[constraint.value]?.site ?? constraint.site)
        : writtenSite(constraint.site.file, written);
    const d = this.#add({
      kind: "whole",
      weak: false,
      key: keptKey(this.program.work, fn.result, []),
      place: fn.result,
      path: [],
      value: constraint.value,
      node,
      how: "return",
      site:
        written === null || declaration === undefined
          ? site
          : transferSite(program.work, site, {
              kind: "returned",
              fn: declaration,
              place: fn.result,
              value: written,
            }),
      fn: constraint.fn,
      recv: null,
      prep: null,
    });
    this.#candidate(d, d.key);
    this.transferDefs.push(d);
  }

  /**
   * Each argument is a whole store into its parameter at the parameter's binding node in the callee. A dead call binds
   * nothing, but its argument for a written parameter is still checked against that type, as a known-type error stays
   * one in unreachable code: a candidate at the dead call, and no definition, so no contract, exact path or event of
   * the parameter holds it.
   */
  #arguments(constraint: Extract<AnalysisInput["constraints"][number], { kind: "call" }>): void {
    const program = this.program;
    const call = program.exprAt(constraint.site);
    const dead = call !== null && !program.live(call) ? call : null;
    const site = program.callSites.get(constraint.result)!;
    // (asked before any argument, so a call of no function is refused even with none)
    site.callee();
    const region = program.functionRegion(constraint.fn);
    // (each argument's value as written, its parentheses included: the view's identity call keeps the call's span)
    const bind = (
      kind: "positional" | "named",
      parameter: PlaceId | undefined,
      argument: PlaceId,
      value: Expression | undefined,
    ): void => {
      if (parameter === undefined || region === undefined) return;
      const place = program.ownPlaces[parameter];
      if (place?.kind.kind !== "parameter" || (dead !== null && place.kind.written === null))
        return;
      const declared = region.declaration.parameters[place.kind.index];
      // its diagnostics sit on the argument as written (#4016), its transfer recorded where the source writes it
      const at =
        value === undefined
          ? (program.ownPlaces[argument]?.site ?? constraint.site)
          : writtenSite(constraint.site.file, value);
      const binding = boundTransfer(
        program.work,
        parameter,
        argument,
        dead ?? region.parameters.get(place.kind.name) ?? region.entry,
        value === undefined || declared === undefined
          ? at
          : transferSite(program.work, at, {
              kind,
              fn: region.declaration,
              place: parameter,
              parameter: declared,
              value,
            }),
        "argument",
        constraint.fn,
      );
      const d = dead === null ? this.#add(binding) : { uid: this.#count.serial++, ...binding };
      this.#candidate(d, d.key);
      if (dead === null) this.transferDefs.push(d);
      else append(this.deadArguments, d.key, d);
    };
    site.eachArgument(bind, () => program.work.charge("indexSteps"));
  }

  #removal(receiver: PlaceId, name: string, effect: "clears" | "removes", site: SourceSite): void {
    // (#2378: a removal from a dict's `values` or `keys`, a list nothing holds, changes nothing: no definition)
    if (this.unstored.has(receiver)) return;
    const program = this.program;
    const target = program.targetRoot(program.occurrenceOf.get(receiver) ?? receiver);
    const node = program.effectNode(site);
    if (node === null || program.cellOwner.has(target.root) || program.hasOf.has(target.root))
      return;
    const key = keptKey(this.program.work, target.root, target.path);
    // (the definition keeps the target's path, which `targetRoot` made fresh)
    const path = keptArray(this.program.work, target.path);
    this.storeDefs.push(
      this.#add({
        kind: effect === "clears" ? "clear" : "weaken",
        weak: path.includes("element"),
        key,
        place: target.root,
        path,
        node,
        how: name,
        site,
        recv: key,
        prep: this.#receiverNode(receiver),
      }),
    );
  }

  /**
   * Where a step above the last of a store's destination `into` is `first` or `last`, the store stands at the element,
   * and the object's own field of the name may be what changed (r4-581): per such step a definition of that field, down
   * to the next such step, that says only that.
   */
  #possible(d: Definition, into: PlaceId): void {
    const { program } = this;
    let at = into;
    let depth = d.kind === "add" ? d.path.length : d.path.length - 1;
    let end = d.path.length;
    for (let projection = program.projOf.get(at); projection !== undefined;) {
      program.work.charge("indexSteps");
      const { op, stored, draws } = projection.step;
      if (op === "selection" && !draws && at !== into) {
        const path = keptArray(program.work, [
          ...d.path.slice(0, depth),
          stored,
          ...d.path.slice(depth + 1, end),
        ]);
        const { place, node, how, site } = d;
        const key = keptKey(program.work, place, path);
        this.#possibleDefs.push(
          this.#add({
            kind: "possible",
            weak: true,
            key,
            place,
            path,
            node,
            how,
            site,
            recv: null,
            prep: null,
          }),
        );
        end = depth;
      }
      depth -= 1;
      at = program.occurrenceOf.get(projection.owner) ?? projection.owner;
      projection = program.projOf.get(at);
    }
  }

  /**
   * A parameter's default is a whole store into the parameter where the default runs, a transfer indexed like an
   * argument: one ingress, one boundary.
   */
  #parameterDefaults(
    defaults: ReadonlyMap<PlaceId, { readonly value: PlaceId; readonly site: SourceSite }>,
  ): void {
    const program = this.program;
    for (const fn of program.functions) {
      const region = program.functionRegion(fn.id);
      if (region === undefined) continue;
      for (const parameter of fn.parameters) {
        const given = defaults.get(parameter);
        const node = given === undefined ? null : program.exprAt(given.site);
        if (given === undefined || node === null) continue;
        const declared = parameterOf(program, region.declaration, parameter);
        const value = declared?.defaultValue ?? null;
        const d = this.#add(
          boundTransfer(
            program.work,
            parameter,
            given.value,
            node,
            declared === undefined || value === null
              ? given.site
              : transferSite(program.work, given.site, {
                  kind: "default",
                  fn: region.declaration,
                  place: parameter,
                  parameter: declared,
                  value,
                }),
            "parameter default",
            fn.id,
          ),
        );
        this.#candidate(d, d.key);
        this.transferDefs.push(d);
        this.program.work.charge("indexSteps");
        this.#defaultOf.set(parameter, d);
      }
    }
  }

  /** The values external data enters by: a load, `fromJson`, a read of a host global; each by its leaf's key. */
  #ingress(): void {
    const program = this.program;
    for (const constraint of program.constraints)
      if (
        constraint.kind === "load" ||
        (constraint.kind === "operation" &&
          constraint.contract.family === "conversion" &&
          conversionCategory(constraint.contract.name)?.kind === "parses")
      )
        this.ingress.add(constraint.result);
    for (const [occurrence, binding] of program.occurrenceOf)
      if (program.isHost(binding)) this.ingress.add(occurrence);
    for (const value of this.ingress) {
      const site = program.ownPlaces[value]?.site;
      if (site !== null && site !== undefined)
        this.ingressAt.set(writerKey(ingressLeaf(program, site)), value);
    }
  }

  /**
   * A `for` loop whose body holds no `break` and no `goto` runs its body to the end at least once on every
   * run that reaches its exit when its iterable is held. An add of the loop's own body (not of an inner loop) that
   * lies on every way back to the head, with no clear, removal or whole store of its key or a prefix after it in the
   * body, is also a definition at the loop's exit.
   */
  #loopAdds(): void {
    const program = this.program;
    const work = program.work;
    const ownDefinitions = new Map<FlowNode, Definition[]>();
    const anyDefinitions = new Map<FlowNode, Definition[]>();
    for (const d of this.storeDefs)
      if (d.node.loops.length > 0) {
        append(ownDefinitions, d.node.loops.at(-1)!, d);
        work.charge("defs", d.node.loops.length);
        for (const head of d.node.loops) append(anyDefinitions, head, d);
      }
    for (const loop of program.flow.loops) {
      if (loop.statement.kind !== "forStatement") continue;
      const body = ownDefinitions.get(loop.head);
      if (
        body === undefined ||
        loop.head.dead ||
        program.flow.leftBy.has(loop.head) ||
        !body.some((d) => d.kind === "add")
      )
        continue;
      // per key, the dominator positions of the body's clears, removals and whole stores
      const resets = new Map<Key, number[]>();
      for (const e of anyDefinitions.get(loop.head) ?? [])
        if (e.kind !== "add" && program.reached(e.node)) {
          work.charge("defs");
          append(resets, e.key, program.position(e.node));
        }
      for (const [, positions] of resets) {
        work.charge("defs", sortCost(positions.length));
        positions.sort((a, b) => a - b);
      }
      const backs = program.flow
        .predecessors(loop.head)
        .filter((node) => node.loops.includes(loop.head) && program.live(node));
      const iterable = (loop.statement satisfies ForStatement).iterable;
      const site: SourceSite = {
        file: loop.head.file,
        start: iterable.span.start.offset,
        end: iterable.span.end.offset,
      };
      const value = program.placeBySite.get(siteKey(site));
      const node = program.exprAt(site);
      if (value === undefined || node === null) continue;
      const facts: ForLoopFacts = { loop, backs, value, node };
      for (const d of body) {
        work.charge("defs", backs.length + 1);
        if (
          d.kind !== "add" ||
          !program.reached(d.node) ||
          !backs.every((back) => program.dom.dominates(d.node, back))
        )
          continue;
        const covers = [d.key, ...prefixesOf(d.key)];
        if (
          covers.some((key) => {
            const positions = resets.get(key);
            return (
              positions !== undefined &&
              positionsWithin(
                positions,
                program.position(d.node),
                program.positionEnd(d.node),
                program,
              ) > 0
            );
          })
        )
          continue;
        append(this.loopAdds, d.key, {
          ...d,
          uid: this.#count.serial++,
          node: loop.exit,
          orig: d,
          loop: facts,
        });
      }
    }
  }

  /**
   * Whether a parameter's reads in its body are answered by its written type (ADR 0021 rule 1.1; #2806): inside the
   * body, a read of a parameter whose written type is spelled at every part (a scalar, a nullable, a list's elements,
   * an object's written properties) is answered by that type, narrowed only by the body's own flow, never by the
   * function's calls or its default. Where the written type leaves a part open (an `object`'s members, the elements
   * of a `list` without an element type, `unknown`, a named type), the parameter's reads are answered by its
   * transfers, as a whole.
   */
  #answeredByType(parameter: PlaceId): boolean {
    let known = this.#typed.get(parameter);
    if (known === undefined)
      this.#typed.set(parameter, (known = this.#typedPaths(parameter) !== null));
    return known;
  }

  readonly #typed = Retained.map<PlaceId, boolean>("DefinitionIndex.#typed");

  /**
   * An argument or a default of a parameter its written type answers (`#answeredByType`): it stays a transfer, checked
   * against that type, but a read in the body never finds it as its nearest definition; the written type's (`#constants`)
   * answers there. The place's contract still joins it, which adds nothing: a transfer that fits lies within the written
   * type, and one that does not declines the program.
   */
  public answeredTransfer(d: Definition): boolean {
    return (d.how === "argument" || d.how === "parameter default") && this.#answeredByType(d.place);
  }

  /** A written parameter's paths with their kinds, its root first; `null` where a part is open or unwritten. */
  #typedPaths(parameter: PlaceId): { path: string[]; tags: ItemTag[] }[] | null {
    const kind = this.program.ownPlaces[parameter]?.kind;
    const written = kind === undefined || kind.kind !== "parameter" ? null : writtenOf(kind);
    if (written === null || !spellsEveryPart(written)) return null;
    const out: { path: string[]; tags: ItemTag[] }[] = [];
    const pending: { path: string[]; term: TypeTerm }[] = [{ path: [], term: written }];
    for (let at = pending.pop(); at !== undefined; at = pending.pop()) {
      out.push({ path: at.path, tags: typeTags(at.term) });
      for (const step of writtenSteps(at.term)) {
        const below = termAt(at.term, [step]);
        if (below !== null)
          pending.push({ path: keptSteps(this.program.work, at.path, [step]), term: below });
      }
    }
    return out;
  }

  /** The `const` definitions: a parameter's fully written type, a function's result `null`, a dict loop's text key. */
  #constants(): void {
    const program = this.program;
    for (const fn of program.functions) {
      const region = program.functionRegion(fn.id);
      if (region === undefined) continue;
      for (const parameter of fn.parameters) {
        const kind = program.ownPlaces[parameter]?.kind;
        const paths = this.#typedPaths(parameter);
        if (kind?.kind !== "parameter" || paths === null) continue;
        const node = region.parameters.get(kind.name);
        const site = program.ownPlaces[parameter]?.site;
        if (node === undefined || site === undefined || site === null) continue;
        const writer = program.writer("parameter", site);
        for (const { path, tags } of paths)
          this.#add({
            kind: "const",
            weak: false,
            key: keptKey(this.program.work, parameter, path),
            place: parameter,
            path,
            node,
            how: "parameter",
            site,
            recv: null,
            prep: null,
            items: tags.map((tag) => makeItem(tag, writer)),
          });
      }
    }
    program.work.charge("indexSteps", 2 * program.functions.length);
    for (const fn of program.functions) {
      const region = program.functionRegion(fn.id);
      if (region === undefined || region.void.dead) continue;
      // (one definition for each way to end without a value, each sited as its own diagnostic; one writer, so their
      // items are one null)
      for (const { site, kind } of noValueSites(program, region, fn.site)) {
        const d = this.#add({
          kind: "const",
          weak: false,
          key: keptKey(this.program.work, fn.result, []),
          place: fn.result,
          path: [],
          node: region.void,
          how: "no-value",
          site:
            kind === null
              ? site
              : transferSite(program.work, site, {
                  kind,
                  fn: region.declaration,
                  place: fn.result,
                }),
          recv: null,
          prep: null,
          items: [makeItem("null", program.writer("no-value", fn.site))],
        });
        this.#candidate(d, d.key);
      }
    }
    for (const place of program.ownPlaces)
      if (
        place.kind.kind === "binding" &&
        place.kind.declared === "loop" &&
        !this.declOf.has(place.id) &&
        place.site !== null
      ) {
        const node = program.flow.loopBindingAt(place.site);
        if (node === undefined) continue;
        this.declOf.set(
          place.id,
          this.#add({
            kind: "const",
            weak: false,
            key: keptKey(this.program.work, place.id, []),
            place: place.id,
            path: [],
            node,
            how: "loop variable",
            site: place.site,
            recv: null,
            prep: null,
            items: [makeItem("string", program.writer("loop variable", place.site))],
          }),
        );
      }
  }

  /** The keys below a key that have definitions. */
  public keysBelow(key: Key): readonly Key[] {
    return this.#keysBelow.get(key) ?? [];
  }

  /**
   * The activation that owns a binding: a parameter's function, a `let`'s or a loop variable's function or file;
   * a `global` has none, so every callable that stores it is in its owner set.
   */
  public declaringCallable(place: PlaceId): Callable | null {
    const kind = this.program.ownPlaces[place]?.kind;
    if (kind?.kind === "parameter") return this.program.functionRegion(kind.fn) ?? null;
    if (kind?.kind === "binding" && (kind.declared === "let" || kind.declared === "loop")) {
      const d = this.declOf.get(place);
      return d === undefined ? null : this.program.flow.callableOf(d.node.region);
    }
    return null;
  }

  /** Whether some callable other than the key's declaring one stores the key, a prefix or a key below it. */
  public ownedAway(key: Key): boolean {
    if (this.#foreignBelow.has(key)) return true;
    return this.foreign.any(key);
  }

  /**
   * The callables `ownedAway` finds: those that store the key, a prefix or a key below it, other than its declaring one;
   * `null` past `CALL_STEPS` of them.
   */
  public storersOf(key: Key): readonly Callable[] | null {
    const work = this.program.work;
    work.charge("ownerSteps");
    const found: Callable[] = [];
    for (const storer of this.#storersBelow.get(key) ?? []) {
      work.charge("ownerSteps");
      if (found.length >= CALL_STEPS) return null;
      found.push(storer);
    }
    for (const above of this.foreign.above(key, false))
      for (const storer of this.#storersAt.get(above) ?? []) {
        work.charge("ownerSteps");
        if (found.length >= CALL_STEPS) return null;
        found.push(storer);
      }
    return found;
  }

  /**
   * The live call sites outside block code that may run one of `callables` (V30 §13: a call drops a check unless it
   * cannot change the path), as the shared lists of each callee that may reach one through calls and transfers
   * (`#callers`), and, where `callables` holds one, of the sites that name no callee; every site for `null` (callables
   * not known) or a set past `CALL_STEPS`, where `callables` is read no further. Once per set.
   */
  public callEvents(callables: Iterable<Callable> | null): CallEvents {
    const work = this.program.work;
    work.charge("ownerSteps");
    if (callables === null) return this.#everyCall();
    const reach = new Set<Callable>();
    for (const callable of callables) {
      work.charge("ownerSteps");
      if (reach.size >= CALL_STEPS) return this.#everyCall();
      reach.add(callable);
    }
    if (reach.size === 0) return [];
    const ids = [...reach].map((callable) => callable.id).sort((a, b) => a - b);
    work.charge("ownerSteps", sortCost(ids.length));
    const memo = ids.join(",");
    keepText(work, memo.length);
    const known = this.#callEvents.get(memo);
    if (known !== undefined) return known;
    const made = this.#reached(reach);
    keep(work, made.length);
    this.#callEvents.set(memo, made);
    return made;
  }

  /** `callEvents` of a set not yet asked, `#allCalls` where its steps pass `CALL_STEPS`. */
  #reached(reach: Set<Callable>): CallEvents {
    const work = this.program.work;
    let taken = reach.size;
    const queue = [...reach];
    while (queue.length > 0)
      for (const caller of this.#callers.get(queue.pop()!) ?? []) {
        work.charge("ownerSteps");
        if (++taken > CALL_STEPS) return this.#everyCall();
        if (reach.has(caller)) continue;
        reach.add(caller);
        queue.push(caller);
      }
    const made = Retained.array<CallList>("DefinitionIndex.callEvents[]");
    const short: CallList[] = [];
    for (const list of this.#listsOf(reach)) {
      work.charge("ownerSteps");
      if (list.positions.length > SHARED_SITES) {
        if (++taken > CALL_STEPS) return this.#everyCall();
        made.push(list);
      } else {
        taken += 1 + list.positions.length;
        if (taken > CALL_STEPS) return this.#everyCall();
        short.push(list);
      }
    }
    if (short.length === 1) made.push(short[0]!);
    else if (short.length > 1) made.push(this.#merged(short));
    return made;
  }

  /** The sites that name no callee, and the lists of the callables in `reach` that have sites, a step each. */
  *#listsOf(reach: ReadonlySet<Callable>): Generator<CallList> {
    for (const callable of [null, ...reach]) {
      this.program.work.charge("ownerSteps");
      const list = this.#listOf(callable);
      if (list !== undefined) yield list;
    }
  }

  /** Short lists as one, a step per position and offset and the sorts. */
  #merged(lists: readonly CallList[]): CallList {
    const work = this.program.work;
    const positions = new Set<number>();
    const texts = Retained.map<number, number[]>("DefinitionIndex.#merged.texts");
    for (const list of lists) {
      for (const position of list.positions) {
        work.charge("ownerSteps");
        positions.add(position);
      }
      for (const [file, offsets] of list.texts)
        for (const offset of offsets) {
          work.charge("ownerSteps");
          append(texts, file, offset);
        }
    }
    const sorted = Retained.array("DefinitionIndex.#merged.positions", [...positions]);
    sorted.sort((a, b) => a - b);
    work.charge("ownerSteps", sortCost(sorted.length));
    for (const offsets of texts.values()) {
      work.charge("ownerSteps", sortCost(offsets.length));
      offsets.sort((a, b) => a - b);
    }
    return { positions: sorted, texts };
  }

  /**
   * `callEvents` of `storersOf(key)`, once per key: the call sites that may store the key, a prefix or a key below. A
   * key no other callable stores, and a later ask, are reads, uncharged as `ownedAway` is.
   */
  public callEventsOf(key: Key): CallEvents {
    if (!this.ownedAway(key)) return [];
    const known = this.#callEventsOf.get(key);
    if (known !== undefined) return known;
    this.program.work.charge("ownerSteps");
    const made = this.callEvents(this.storersOf(key));
    keepText(this.program.work, key.length);
    this.#callEventsOf.set(key, made);
    return made;
  }

  /** The writer of a whole store or an add: its kind and the site its diagnostics sit at. */
  public writerOf(d: Definition): Writer | null {
    return d.kind === "whole" || d.kind === "add" ? this.program.writer(d.how, d.site) : null;
  }

  /**
   * Whether `writer` is the writer of one of `holder`'s own stores (`writerOf`), matched by its site, since a writer is
   * made fresh for each ask: a step per question, and on a holder's first question its writers' sites, a step per
   * definition, kept for the pass.
   */
  public hasWriter(holder: Key, writer: SourceSite): boolean {
    const work = this.program.work;
    work.charge("indexSteps");
    let sites = this.#writerSites.get(holder);
    if (sites === undefined) {
      const mine = this.byKey.get(holder);
      if (mine === undefined) return false;
      work.charge("indexSteps", mine.length);
      keepText(work, holder.length);
      const made = Retained.set<string>("DefinitionIndex.#writerSites[]");
      for (const d of mine) {
        const own = this.writerOf(d);
        if (own !== null) made.add(siteKey(own));
      }
      this.#writerSites.set(holder, (sites = made));
    }
    return sites.has(siteKey(writer));
  }

  /**
   * A parameter's default, the one definition `#parameterDefaults` makes for it (its `defaults` hold one per
   * parameter), or `undefined` where it has none: a step per question.
   */
  public defaultOf(parameter: PlaceId): Definition | undefined {
    this.program.work.charge("indexSteps");
    return this.#defaultOf.get(parameter);
  }
}

function append<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else list.push(value);
}

/** `append`, but not the value the list took last: a repeat left apart only counts more steps against `CALL_STEPS`. */
function appendNew<K, V>(map: Map<K, V[]>, key: K, value: V): void {
  const list = map.get(key);
  if (list === undefined) map.set(key, [value]);
  else if (list[list.length - 1] !== value) list.push(value);
}

/** How many of the sorted positions lie in [low, high], by two binary searches. */
function positionsWithin(
  positions: readonly number[],
  low: number,
  high: number,
  program: AnalysisInput,
): number {
  return lowerBound(program.work, positions, high + 1) - lowerBound(program.work, positions, low);
}

/** A key's live definitions in dominator order, with their parents in the dominator tree and a lifting table. */
interface SortedDefinitions {
  readonly list: readonly Definition[];
  readonly positions: readonly number[];
  /** `up[j][i]`: the 2^j-th dominating ancestor of definition i among the list, or -1. */
  readonly up: readonly Int32Array[];
  /** The positions of the definitions outside block code that are no loop-exit copies (the key's own events). */
  readonly eventPositions: readonly number[];
}

/** The reaching definition of a key at a node: the definition and the path below its key the read asks for. */
export interface Reaching {
  readonly def: Definition;
  readonly rest: readonly string[];
}

/**
 * A list `+`'s operand that admission rejects from its join (`joinElements`) is kept with the rejected stores, by
 * a number no definition has (definitions count from 0).
 */
export function joinedOperand(operand: PlaceId): number {
  return -1 - operand;
}

/** The definition lists of one pass. */
export class DefinitionLists {
  readonly #sorted = Retained.map<Key, SortedDefinitions>("DefinitionLists.#sorted");
  readonly #below = Retained.map<Key, SortedDefinitions>("DefinitionLists.#below");
  readonly #events = Retained.map<Key, number[]>("DefinitionLists.#events");
  readonly #certain = Retained.map<Definition, boolean>("DefinitionLists.#certain");
  readonly #singleSite = Retained.map<number, boolean>("DefinitionLists.#singleSite");

  public constructor(
    readonly index: DefinitionIndex,
    /** Whether a store takes part: not rejected by admission. One in code that cannot run may take part too. */
    readonly kept: (d: Definition) => boolean,
    /**
     * Whether a list `+`'s operand gives the join its elements: not rejected by admission (`joinElements`); by default
     * every operand (#1072 R26: captures nothing).
     */
    readonly joined: (operand: PlaceId) => boolean = Retained.closure(
      "DefinitionLists.joined",
      () => true,
    ),
  ) {
    Retained.owner(this, "DefinitionLists");
  }

  get #program(): AnalysisInput {
    return this.index.program;
  }

  /**
   * The order of two definitions at one node: a statement's own store (`isOwnStore`) after the definitions its value
   * makes, which it lands after (V30 §5), else the later source position last; negative when `a` comes first.
   */
  static #atNode(a: Definition, b: Definition): number {
    return Number(isOwnStore(a)) - Number(isOwnStore(b)) || a.site.start - b.site.start;
  }

  public definitionsOf(key: Key): SortedDefinitions {
    const known = this.#sorted.get(key);
    if (known !== undefined) return known;
    const mine = [...(this.index.byKey.get(key) ?? []), ...(this.index.loopAdds.get(key) ?? [])];
    this.#program.work.charge("defScan", mine.length);
    const sorted = this.#sort(mine);
    this.#sorted.set(key, sorted);
    return sorted;
  }

  /**
   * Definitions as the nearest-definition search reads them: the live ones, in dominator order, with their parents and
   * a lifting table.
   */
  #sort(mine: readonly Definition[]): SortedDefinitions {
    const program = this.#program;
    const work = program.work;
    const list = mine.filter(
      (d) =>
        this.kept(d.orig ?? d) &&
        !this.index.answeredTransfer(d.orig ?? d) &&
        program.live(d.node) &&
        (d.orig === undefined || this.certain(d.orig)),
    );
    list.sort(
      (a, b) =>
        program.position(a.node) - program.position(b.node) || DefinitionLists.#atNode(a, b),
    );
    work.charge("defSortElements", sortCost(list.length));
    const parent = new Int32Array(list.length);
    const stack: number[] = [];
    list.forEach((d, index) => {
      while (stack.length > 0 && !program.dom.dominates(list[stack.at(-1)!]!.node, d.node)) {
        stack.pop();
        work.charge("parentStackSteps");
      }
      parent[index] = stack.length > 0 ? stack.at(-1)! : -1;
      stack.push(index);
    });
    const up: Int32Array[] = [parent];
    for (let level = 1; 1 << level <= list.length; level += 1) {
      const previous = up[level - 1]!;
      up.push(previous.map((index) => (index < 0 ? -1 : previous[index]!)));
      work.charge("parentStackSteps", list.length);
    }
    return {
      list,
      positions: list.map((d) => program.position(d.node)),
      up,
      eventPositions: list
        .filter((d) => !program.inBlockCode(d.node) && d.orig === undefined)
        .map((d) => program.position(d.node)),
    };
  }

  /** The definitions of every key strictly below `key`, sorted as one list. */
  #subtree(key: Key): SortedDefinitions {
    const known = this.#below.get(key);
    if (known !== undefined) return known;
    const mine: Definition[] = [];
    for (const below of this.index.keysBelow(key)) {
      this.#program.work.charge("defScan");
      // (one by one: a key's definitions grow with the source, past one call's arguments)
      for (const d of this.index.byKey.get(below) ?? []) mine.push(d);
      for (const d of this.index.loopAdds.get(below) ?? []) mine.push(d);
    }
    this.#program.work.charge("defScan", mine.length);
    const sorted = this.#sort(mine);
    this.#below.set(key, sorted);
    return sorted;
  }

  /**
   * What the exact path's conditions read about a read of `source` at `node`, for every key at or below it at once, as
   * one key: two reads with equal signatures have equal exact answers at every path below the source. A prefix's cut is
   * tagged by its depth and asked only of the prefixes with definitions (the trie's walk, #1822): one without has no
   * event, so its cut is the same for every read of the source, and every caller keys the signature with its
   * source; no prefix's text is made. The handlers' facts are the caller's. Without `calls` the call sites are left
   * out: a read's snapshot of a key no other callable stores (`readSignature`).
   */
  public aliasSignature(source: Key, node: FlowNode, calls = true): string {
    const program = this.#program;
    const work = program.work;
    work.charge("exactQueries");
    const reaching = this.reachingDef(source, node);
    const star = this.#nearest(this.#subtree(source), node, false);
    const place = keyPlace(source);
    const declaration = this.index.declOf.get(place);
    const begin = program.position(node);
    const end = program.positionEnd(node) + 1;
    const cut = (positions: readonly number[]): string => {
      return `${lowerBound(work, positions, begin)},${lowerBound(work, positions, end)}`;
    };
    const lists = calls
      ? [this.#eventList(source), this.index.sitePositions]
      : [this.#eventList(source)];
    const cuts = lists.map(cut);
    // (each prefix's depth counted along the source's text, the shallowest first, so the scan goes no further than the
    // deepest prefix the trie's walk reached, each character once; the cuts in the walk's order, the nearest first)
    const prefixes = this.index.stored.above(source, false);
    const bar = barOf(source);
    const tagged: string[] = [];
    let [dots, scanned] = [0, bar + 1];
    for (let index = prefixes.length - 1; index >= 0; index -= 1) {
      const prefix = prefixes[index]!;
      for (; scanned < prefix.length; scanned += 1)
        if (source.charCodeAt(scanned) === DOT) dots += 1;
      const depth = prefix.length === bar + 1 ? 0 : dots + 1;
      tagged.push(`${depth}:${cut(this.definitionsOf(prefix).eventPositions)}`);
    }
    for (let index = tagged.length - 1; index >= 0; index -= 1) cuts.push(tagged[index]!);
    return [
      reaching === null
        ? "-"
        : `${reaching.def.uid}:${keptText(this.#program.work, reaching.rest)}`,
      star === null ? "-" : star.uid,
      program.live(node) ? "l" : "",
      node.dead ? "d" : "",
      program.dom.edom(node)?.id ?? "-",
      node.loops.map((loop) => loop.id).join(","),
      program.blockReachable(node) ? "b" : "",
      declaration !== undefined && program.dom.dominates(declaration.node, node) ? "p" : "",
      cuts.join(";"),
    ].join("|");
  }

  /**
   * A read's snapshot signature: `aliasSignature`, the call sites in it only where another callable
   * stores the source, a key below it or a prefix (`ownedAway`, the owner rule): elsewhere no call is an event of any
   * key at or below the source, so reads a call separates read the same.
   */
  public readSignature(source: Key, node: FlowNode): string {
    return this.aliasSignature(source, node, this.index.ownedAway(source));
  }

  /** The nearest definition of the list dominating `node`; `before`: one at `node` itself does not count. */
  #nearest(sorted: SortedDefinitions, node: FlowNode, before: boolean): Definition | null {
    const program = this.#program;
    const work = program.work;
    const target = program.position(node);
    let low = 0;
    let high = sorted.list.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      work.charge("rdWalk");
      if (sorted.positions[middle]! <= target) low = middle + 1;
      else high = middle;
    }
    let index = low - 1;
    if (before)
      while (index >= 0 && sorted.list[index]!.node === node) {
        index = sorted.up[0]![index]!;
        work.charge("rdWalk");
      }
    let d = index >= 0 ? sorted.list[index] : undefined;
    if (d !== undefined && !program.dom.dominates(d.node, node)) {
      // climb to the first dominating ancestor by binary lifting
      for (let level = sorted.up.length - 1; level >= 0; level -= 1) {
        const ancestor = sorted.up[level]![index]!;
        work.charge("rdWalk");
        if (ancestor >= 0 && !program.dom.dominates(sorted.list[ancestor]!.node, node))
          index = ancestor;
      }
      const ancestor = sorted.up[0]![index]!;
      d = ancestor >= 0 ? sorted.list[ancestor] : undefined;
    }
    return d ?? null;
  }

  /** The deepest nearest dominating definition over the key and each prefix; at one node the later by `#atNode`. */
  public reachingDef(key: Key, node: FlowNode, before = false): Reaching | null {
    const program = this.#program;
    program.work.charge("rdQueries");
    let best: { def: Definition; length: number } | null = null;
    for (const prefix of this.index.stored.above(key, true)) {
      const d = this.#nearest(this.definitionsOf(prefix), node, before);
      if (
        d !== null &&
        (best === null ||
          program.position(d.node) > program.position(best.def.node) ||
          (d.node === best.def.node && DefinitionLists.#atNode(d, best.def) > 0))
      )
        best = { def: d, length: keyDepth(prefix) };
    }
    return best === null ? null : { def: best.def, rest: keyPath(key).slice(best.length) };
  }

  /** The own events of a key, once per key. */
  public eventList(key: Key): readonly number[] {
    return this.#eventList(key);
  }

  /** The own events of a key: its own and its descendants' live definitions outside block code, sorted. */
  #eventList(key: Key): readonly number[] {
    const known = this.#events.get(key);
    if (known !== undefined) return known;
    const program = this.#program;
    const positions: number[] = [];
    for (const below of [key, ...this.index.keysBelow(key)])
      for (const d of this.index.byKey.get(below) ?? []) {
        program.work.charge("eventSteps");
        if (this.kept(d) && program.live(d.node) && !program.inBlockCode(d.node))
          positions.push(program.position(d.node));
      }
    program.work.charge("eventSteps", sortCost(positions.length));
    positions.sort((a, b) => a - b);
    this.#events.set(key, positions);
    return positions;
  }

  /** The span the exact path reads events in from a to b: strictly after a in dominator order, not at or after b. */
  public spanBetween(a: FlowNode, b: FlowNode): readonly PositionRange[] {
    const program = this.#program;
    if (a === b) return [];
    const inA = program.position(a);
    const outA = program.positionEnd(a);
    if (program.dom.dominates(a, b))
      return [
        [inA + 1, program.position(b) - 1],
        [program.positionEnd(b) + 1, outA],
      ];
    return [[inA + 1, outA]];
  }

  /** The first of the sorted positions in a span (its ranges in order), or `Infinity`: one search per range. */
  #firstIn(positions: readonly number[], span: readonly PositionRange[]): number {
    for (const [low, high] of span) {
      if (low > high) continue;
      const first = positions[lowerBound(this.#program.work, positions, low)];
      if (first !== undefined && first <= high) return first;
    }
    return Infinity;
  }

  /**
   * The first own event of a key in a span, by position (the first in evaluation order names the word): a call site
   * that may store it (`callEventsOf`), `call`; a store of the key, a descendant or a prefix, `branch`.
   */
  public eventIn(key: Key, span: readonly PositionRange[]): ContextWord | null {
    let at = Infinity;
    let word: ContextWord | null = null;
    const see = (positions: readonly number[], found: ContextWord): void => {
      const position = this.#firstIn(positions, span);
      if (position < at) {
        at = position;
        word = found;
      }
    };
    for (const list of this.index.callEventsOf(key)) see(list.positions, "call");
    see(this.#eventList(key), "branch");
    // (a prefix with no definitions has no event)
    for (const prefix of this.index.stored.above(key, false))
      see(this.definitionsOf(prefix).eventPositions, "branch");
    return word;
  }

  /**
   * A key's own events as the exact path reads them, by position in the dominator walk: the stores of the key, of
   * the keys below it and of its prefixes outside block code, and the call sites that may store it (`callEventsOf`).
   */
  public ownEvents(key: Key): {
    readonly stores: readonly number[];
    readonly calls: readonly number[];
  } {
    const stores = [...this.#eventList(key)];
    // (one by one: a prefix's events grow with the source, past one call's arguments; the prefixes with definitions
    // alone)
    for (const prefix of this.index.stored.above(key, false))
      for (const position of this.definitionsOf(prefix).eventPositions) stores.push(position);
    this.#program.work.charge("eventSteps", sortCost(stores.length));
    stores.sort((a, b) => a - b);
    const calls: number[] = [];
    for (const list of this.index.callEventsOf(key))
      for (const position of list.positions) calls.push(position);
    this.#program.work.charge("eventSteps", calls.length + sortCost(calls.length));
    calls.sort((a, b) => a - b);
    return {
      stores: stores.filter((position, index) => index === 0 || stores[index - 1] !== position),
      calls: calls.filter((position, index) => index === 0 || calls[index - 1] !== position),
    };
  }

  /** The word of the first own event of a key strictly after `a` and not after `b`, or `null`. */
  public eventBetween(key: Key, a: FlowNode, b: FlowNode): ContextWord | null {
    return this.eventIn(key, this.spanBetween(a, b));
  }

  /**
   * `eventBetween` for a key below a place whose own key is its one prefix with definitions and no definition stands at
   * or below it, no callable but its owner storing it (a wrapper's family's cursor: its shape requires it):
   * the place's own key's stores, a prefix's events.
   */
  public eventBelowRoot(place: PlaceId, a: FlowNode, b: FlowNode): ContextWord | null {
    const span = this.spanBetween(a, b);
    return this.#firstIn(this.definitionsOf(keyOf(place, [])).eventPositions, span) < Infinity
      ? "branch"
      : null;
  }

  /**
   * The receiver rule: a receiver is certain where its preparation dominates the effect and no own event of its key
   * lies between them.
   */
  // DEPTH: two calls: only a loop-exit copy has an orig, and it is made from a store that has none
  public certain(d: Definition): boolean {
    if (d.orig !== undefined) return this.certain(d.orig);
    if (d.recv === null || d.prep === null || !this.#program.reached(d.prep)) return true;
    let certain = this.#certain.get(d);
    if (certain === undefined) {
      certain =
        this.#program.dom.dominates(d.prep, d.node) &&
        this.eventBetween(d.recv, d.prep, d.node) === null;
      this.#certain.set(d, certain);
    }
    return certain;
  }

  /**
   * A function with one live call site and no recursion binds its parameters exactly. Admission counts an argument as a
   * store into its parameter only then: of two live calls, even alike, neither argument decides it.
   */
  public singleSite(fn: number | undefined): boolean {
    if (fn === undefined) return false;
    const known = this.#singleSite.get(fn);
    if (known !== undefined) return known;
    const single = this.#program.singleBinding(fn);
    this.#singleSite.set(fn, single);
    return single;
  }
}

/** The writer an ingress's leaf names: the ingress's own expression. */
export function ingressLeaf(program: AnalysisInput, site: SourceSite): Writer {
  return program.writer("ingress", site);
}
