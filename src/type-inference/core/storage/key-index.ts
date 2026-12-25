import type { Constraint, PlaceId, SourceSite, TypeTerm } from "../../graph.js";
import { literalNull } from "../contract/terms.js";
import type { FlowGraph } from "../flow-graph.js";
import type { AnalysisFlow, AnalysisInput } from "../region/input.js";
import { Retained, retainedModule } from "../retained/retained.js";

// The loads of each storage key written as one string literal (ADR 0021 rule 6.2), by the collector's load constraints
// alone: which loads read a key, and which declares its type. Saves are not here: they never decide a key's type (6.3).

/** A load constraint. */
export type LoadConstraint = Extract<Constraint, { readonly kind: "load" }>;

/**
 * One load of a key written as one string literal without `${...}`, also in parentheses (the collector's
 * `staticText`): its constraint, whose `receiver` is the written type of the variable it starts or is assigned to.
 */
export interface KeyLoad {
  readonly constraint: LoadConstraint;
  readonly site: SourceSite;
}

/**
 * A key's loads in every file, function and handler, reachable or not, in source order (ADR 0021 rule 1.6: files in
 * project order, the request's, then by offset), and the first of them that declares the key's type, or `null`.
 */
export interface StorageKey {
  readonly loads: readonly KeyLoad[];
  readonly declaration: KeyLoad | null;
}

/** The literal storage keys of a program, each with its loads. */
export type StorageKeyIndex = ReadonlyMap<string, StorageKey>;

/** Each analysed program's index, by its flow graph's nodes, which its answers keep (`Answers.graph`). */
const INDEXES = retainedModule<AnalysisFlow["nodes"], StorageKeyIndex>(
  "key-index.INDEXES",
  "weakMap",
);

/**
 * The program's literal storage keys, made once per program with a unit charged for each load indexed; the consumers'
 * first stage makes it (`operations`), before a load's default is checked against its key's declaration.
 */
export function storageKeyIndex(program: AnalysisInput): StorageKeyIndex {
  const made = INDEXES().get(program.flow.nodes);
  if (made !== undefined) return made;
  const loads = new Map<string, KeyLoad[]>();
  for (const constraint of program.constraints) {
    if (constraint.kind !== "load" || constraint.key === null) continue;
    program.work.charge("indexSteps");
    const entry = { constraint, site: constraint.site };
    const known = loads.get(constraint.key);
    if (known === undefined) loads.set(constraint.key, [entry]);
    else known.push(entry);
  }
  const index = Retained.map<string, StorageKey>("key-index.index");
  for (const [key, list] of loads) {
    list.sort((a, b) => a.site.file - b.site.file || a.site.start - b.site.start);
    index.set(key, {
      loads: list,
      declaration: list.find((load) => load.constraint.receiver !== null) ?? null,
    });
  }
  INDEXES().set(program.flow.nodes, index);
  return index;
}

/** The index the analysis of the program of `graph` made (`storageKeyIndex`). */
export function analysedKeyIndex(graph: FlowGraph): StorageKeyIndex {
  const index = INDEXES().get(graph.nodes);
  if (index === undefined) throw new Error("The analysis made no index of its storage keys.");
  return index;
}

/**
 * The written type that declares `c`'s key: the receiver of the key's first load in source order that has one (ADR 0021
 * rule 6.2); `null` for a computed key or a key no load declares.
 */
export function keyDeclaration(program: AnalysisInput, c: LoadConstraint): TypeTerm | null {
  if (c.key === null) return null;
  return storageKeyIndex(program).get(c.key)?.declaration?.constraint.receiver ?? null;
}

/**
 * Whether `fallback` is, in the analysis's view (r4-452: an identity call is its argument in parentheses), the literal
 * `null` as a load's default whose key is a string literal no load declares: a form `storageKeyDiagnostics` rejects
 * whatever the answers (rule 6.2), so its `null` reaches no later use (rule 1.1) and no accepted program loses one.
 */
export function rejectedNullDefault(program: AnalysisInput, fallback: PlaceId): boolean {
  if (!literalNull(program, fallback)) return false;
  for (const consumer of program.consumersOf.get(fallback) ?? []) {
    const c = consumer.kind === "part" ? program.opOf.get(consumer.result) : undefined;
    if (c?.kind === "load" && c.fallback === fallback)
      return c.key !== null && keyDeclaration(program, c) === null;
  }
  return false;
}
