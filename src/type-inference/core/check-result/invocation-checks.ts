import type { FunctionDeclaration, Statement } from "../../../ast.js";
import { type Diagnostic, DiagnosticSeverity } from "../../../diagnostics.js";
import { type CoreRuntimeChecks, NO_CORE_CHECKS, type TypeCheckResult } from "../../backend.js";
import type { WorkLedger } from "../budget.js";

/**
 * Whether an answer lacks a key of `keyed`, itself one of `given` and asked in their order: once every answer has the
 * first's keys, one that some answer lacks is one the first lacks, so the work grows with the keys, not their square.
 */
function lacked(
  given: readonly ReadonlyMap<string, unknown>[],
  keyed: ReadonlyMap<string, unknown>,
  key: string,
): boolean {
  const first = given[0]!;
  return keyed === first ? given.some((other) => !other.has(key)) : !first.has(key);
}

/** The fields of a result the publisher reads. */
type ReadFields = Pick<TypeCheckResult, "diagnostics" | "runtimeChecks" | "coreChecks">;

/** What one regional request gave, in its own positions (the driver's `RegionalOutput`). */
export interface RegionOutput {
  readonly checked: ReadFields;
  readonly refusals: readonly { readonly start: number; readonly end: number }[];
}

/**
 * One answered function or root statement (#2768, form 4): its node as the source holds it, where it stands, and its
 * requests' outputs.
 */
export interface Answered {
  readonly declaration: FunctionDeclaration | Statement;
  readonly file: number;
  readonly outputs: readonly RegionOutput[];
  /** The callees its requests publish after it, each with where it starts in a request. */
  readonly callees?: readonly {
    readonly declaration: FunctionDeclaration | Statement;
    readonly file: number;
    readonly at: number;
  }[];
}

/** The publisher's verdict for the answered functions together. */
export type Publication =
  | { readonly kind: "lifted"; readonly checked: TypeCheckResult }
  /** An entry some outputs give and others do not, or give otherwise: a difference, at its root site. */
  | {
      readonly kind: "differs";
      readonly file: number;
      readonly start: number;
      readonly end: number;
    }
  /** A diagnostic or refusal every output gives, or an entry the publisher does not merge: the base's answer stands. */
  | { readonly kind: "base" };

/**
 * The fields of checks the publisher merges: `TypeCheckResult`'s `runtimeChecks` and six of `CoreRuntimeChecks`
 * (`../../backend.ts`); the result's other fields, and `Kept`, stay the base's.
 */
const MERGED = [
  "runtimeChecks",
  "requireExisting",
  "indexChecks",
  "fallbackChecks",
  "expected",
  "repairs",
  "partChecks",
] as const satisfies readonly ("runtimeChecks" | keyof CoreRuntimeChecks)[];
type Merged = (typeof MERGED)[number];

/** The fields of `CoreRuntimeChecks` the publisher neither compares nor merges: the base's stand. */
type Kept = Extract<
  keyof CoreRuntimeChecks,
  "cellChecks" | "addChecks" | "chosenChecks" | "calls" | "constantWrites"
>;

// Every field of `CoreRuntimeChecks` is merged or kept by name: a new field needs its place in one of the two. A merged
// field also needs its read (`entriesOf`) and its write (`merged`), each of which fails the type check without it.
type UnnamedCoreField = Exclude<keyof CoreRuntimeChecks, Exclude<Merged, "runtimeChecks"> | Kept>;
const everyCoreFieldNamed: [UnnamedCoreField] extends [never] ? true : UnnamedCoreField = true;
void everyCoreFieldNamed;

/** Each merged field's value in a result, an optional one included. */
type MergedValues = {
  readonly [F in Merged]-?: (Pick<TypeCheckResult, "runtimeChecks"> & CoreRuntimeChecks)[F];
};

interface Node {
  readonly kind: string;
  readonly span: {
    readonly start: { readonly offset: number };
    readonly end: { readonly offset: number };
  };
}

/**
 * The root's one publisher of answered functions and root statements (`../region/README.md`, "Publication"): an entry
 * every output gives is kept at its root node; one some give, or another payload, is a difference; a diagnostic or
 * refusal keeps the base's answer. Of the answers' first failures the base's comes first, else the earliest difference.
 */
export function publishInvocations(
  base: TypeCheckResult,
  functions: readonly Answered[],
  refused: (file: number, diagnostic: Diagnostic) => boolean,
  work: WorkLedger,
): Publication {
  const added = new Map<Merged, Map<Node, unknown>>(MERGED.map((field) => [field, new Map()]));
  const held = new Map<Merged, ReadonlyMap<Node, unknown>>();
  for (const field of MERGED) {
    const entries = new Map<Node, unknown>();
    for (const [node, value] of entriesOf(base, field)) {
      work.charge("regionSteps");
      entries.set(node, value);
    }
    held.set(field, entries);
  }
  const dropped = new Set<Diagnostic>();
  // (each file's diagnostics by start, sorted once: a function walks those from its declaration's start alone)
  const sorted = base.diagnostics.map((file) => {
    work.charge("regionSteps", file.length * Math.ceil(Math.log2(file.length + 2)));
    return [...file].sort((a, b) => a.span.start.offset - b.span.start.offset);
  });
  let failure: Publication | null = null;
  const fail = (verdict: Publication): void => {
    if (failure?.kind === "base") return;
    if (verdict.kind === "base" || failure === null) failure = verdict;
    else if (verdict.kind === "differs" && failure.kind === "differs") {
      const order =
        verdict.file - failure.file || verdict.start - failure.start || verdict.end - failure.end;
      if (order < 0) failure = verdict;
    }
  };
  // (each answer's entries, root node by root node, once it passes on its own: merged across the answers after)
  const pending: {
    readonly field: Merged;
    readonly node: Node;
    readonly value: unknown;
    readonly at: Publication;
  }[] = [];
  for (const fn of functions) {
    const verdict = judged(fn);
    if (verdict !== null) fail(verdict);
  }
  if (failure === null)
    for (const { field, node, value, at } of pending) {
      work.charge("regionSteps");
      // (a node two answers reach, a callee's and a root statement's, takes one payload)
      const known = held.get(field)!.has(node) ? held.get(field)! : added.get(field)!;
      if (!known.has(node)) added.get(field)!.set(node, value);
      else if (JSON.stringify(known.get(node)) !== JSON.stringify(value)) fail(at);
    }
  if (failure !== null) return failure;
  return { kind: "lifted", checked: merged(base, added, dropped) };

  /** One answer's failure on its own, else `null` with its entries in `pending`. */
  function judged(fn: Answered): Publication | null {
    // (the published parts, in request order: an entry in one is published at that part's root node)
    const parts = [
      { declaration: fn.declaration, file: fn.file, at: 0 },
      ...(fn.callees ?? []),
    ].map((part) => ({
      ...part,
      start: part.declaration.span.start.offset,
      length: part.declaration.span.end.offset - part.declaration.span.start.offset,
    }));
    const last = parts[parts.length - 1]!;
    const copied = last.at + last.length;
    // (the copy holding a request position, by a binary search: the copies stand in order of `at`)
    const partOf = (from: number): (typeof parts)[number] | undefined => {
      work.charge("regionSteps", Math.ceil(Math.log2(parts.length + 2)));
      let low = 0;
      for (let high = parts.length; low < high;) {
        const middle = (low + high) >> 1;
        if (parts[middle]!.at + parts[middle]!.length <= from) low = middle + 1;
        else high = middle;
      }
      const part = parts[low];
      return part !== undefined && part.at <= from ? part : undefined;
    };
    const differs = (from: number, to: number): Publication => {
      const part = partOf(from) ?? parts[0]!;
      return {
        kind: "differs",
        file: part.file,
        start: part.start + from - part.at,
        end: part.start + to - part.at,
      };
    };
    // (diagnostics and refusals)
    let outside = false;
    const said = fn.outputs.map((output) => {
      const keys = new Map<string, readonly [number, number]>();
      // (without its words, whose length would be work: where they alone differ, too, no answer is lifted)
      const note = (said: string, from: number, to: number): void => {
        work.charge("regionSteps");
        if (from < copied) keys.set(`${said}|${from}|${to}`, [from, to]);
      };
      // (a warning past the published parts, in a stub, an outer `let` or the generated call, is not the answer's to
      // give: the base's stands there)
      for (const diagnostic of output.checked.diagnostics.flat()) {
        if (
          diagnostic.span.start.offset >= copied &&
          diagnostic.severity !== DiagnosticSeverity.Warning
        )
          outside = true;
        note(
          `${diagnostic.code}|${diagnostic.severity}`,
          diagnostic.span.start.offset,
          diagnostic.span.end.offset,
        );
      }
      for (const refusal of output.refusals) {
        if (refusal.start >= copied) outside = true;
        note("refusal", refusal.start, refusal.end);
      }
      return keys;
    });
    for (const keys of said)
      for (const [key, [from, to]] of keys) if (lacked(said, keys, key)) return differs(from, to);
    if (outside || said.some((keys) => keys.size > 0)) return { kind: "base" };
    for (const part of parts) {
      const inFile = sorted[part.file] ?? [];
      work.charge("regionSteps", Math.ceil(Math.log2(inFile.length + 2)));
      let low = 0;
      for (let high = inFile.length; low < high;) {
        const middle = (low + high) >> 1;
        if (inFile[middle]!.span.start.offset < part.start) low = middle + 1;
        else high = middle;
      }
      for (
        let i = low;
        i < inFile.length && inFile[i]!.span.start.offset <= part.start + part.length;
        i += 1
      ) {
        work.charge("regionSteps");
        const diagnostic = inFile[i]!;
        if (diagnostic.span.end.offset > part.start + part.length) continue;
        if (!refused(part.file, diagnostic)) return { kind: "base" };
        dropped.add(diagnostic);
      }
    }
    // (the checks, field by field)
    const nodes = new Map(parts.map((part) => [part, nodesOf(part.declaration, work)]));
    for (const field of MERGED) {
      const given = fn.outputs.map((output) => {
        const keyed = new Map<
          string,
          { readonly from: number; readonly to: number; readonly value: unknown }
        >();
        for (const [node, value] of entriesOf(output.checked, field)) {
          const from = node.span.start.offset;
          const to = node.span.end.offset;
          const key = `${node.kind}@${from}:${to}|${JSON.stringify(value)}`;
          work.charge("regionSteps", key.length);
          if (from < copied) keyed.set(key, { from, to, value });
        }
        return keyed;
      });
      for (const keyed of given)
        for (const [key, { from, to, value }] of keyed) {
          if (lacked(given, keyed, key)) return differs(from, to);
          const part = partOf(from);
          if (part === undefined) return { kind: "base" };
          const shift = part.start - part.at;
          const node = nodes
            .get(part)!
            .get(`${key.slice(0, key.indexOf("@"))}@${from + shift}:${to + shift}`);
          if (node === undefined || node === null) return { kind: "base" };
          pending.push({ field, node, value, at: differs(from, to) });
        }
    }
    return null;
  }
}

/** A field's entries, each node with its payload (`true` for a set's member). */
function entriesOf(checked: ReadFields, field: Merged): Iterable<readonly [Node, unknown]> {
  const core = checked.coreChecks ?? NO_CORE_CHECKS;
  switch (field) {
    case "runtimeChecks":
      return checked.runtimeChecks;
    case "fallbackChecks":
      return core.fallbackChecks;
    case "expected":
      return core.expected;
    case "partChecks":
      return core.partChecks;
    case "requireExisting":
      return members(core.requireExisting);
    case "indexChecks":
      return members(core.indexChecks);
    case "repairs":
      return members(core.repairs);
  }
}

const members = (set: ReadonlySet<Node>): Iterable<readonly [Node, true]> =>
  [...set].map((node) => [node, true] as const);

function merged(
  base: TypeCheckResult,
  added: ReadonlyMap<Merged, ReadonlyMap<Node, unknown>>,
  dropped: ReadonlySet<Diagnostic>,
): TypeCheckResult {
  const diagnostics =
    dropped.size === 0
      ? base.diagnostics
      : base.diagnostics.map((file) => file.filter((diagnostic) => !dropped.has(diagnostic)));
  if ([...added.values()].every((entries) => entries.size === 0)) return { ...base, diagnostics };
  // (`publishInvocations` adds under a field only a root node of a regional entry's kind and span, and its payload)
  const of = <K, V>(field: Merged): ReadonlyMap<K, V> => {
    // EVIDENCE: invariant: an added node and payload are of the field's key and value types (see above).
    return added.get(field) as ReadonlyMap<never, never>;
  };
  const map = <K, V>(field: Merged, from: ReadonlyMap<K, V>): ReadonlyMap<K, V> =>
    new Map([...from, ...of<K, V>(field)]);
  const set = <K>(field: Merged, from: ReadonlySet<K>): ReadonlySet<K> =>
    new Set([...from, ...of<K, true>(field).keys()]);
  const core = base.coreChecks ?? NO_CORE_CHECKS;
  const { runtimeChecks, ...written } = {
    runtimeChecks: map("runtimeChecks", base.runtimeChecks),
    requireExisting: set("requireExisting", core.requireExisting),
    indexChecks: set("indexChecks", core.indexChecks),
    fallbackChecks: map("fallbackChecks", core.fallbackChecks),
    expected: map("expected", core.expected),
    repairs: set("repairs", core.repairs),
    partChecks: map("partChecks", core.partChecks),
  } satisfies MergedValues;
  return { ...base, diagnostics, runtimeChecks, coreChecks: { ...core, ...written } };
}

const isOffset = (value: unknown): value is { readonly offset: number } =>
  typeof value === "object" &&
  value !== null &&
  "offset" in value &&
  typeof value.offset === "number";

const isNode = (value: unknown): value is Node =>
  typeof value === "object" &&
  value !== null &&
  "kind" in value &&
  typeof value.kind === "string" &&
  "span" in value &&
  typeof value.span === "object" &&
  value.span !== null &&
  "start" in value.span &&
  isOffset(value.span.start) &&
  "end" in value.span &&
  isOffset(value.span.end);

/** Each syntax node of a declaration as the source holds it, by kind and span (`null` where two share both). */
function nodesOf(
  declaration: FunctionDeclaration | Statement,
  work: WorkLedger,
): ReadonlyMap<string, Node | null> {
  const nodes = new Map<string, Node | null>();
  const stack: unknown[] = [declaration];
  while (stack.length > 0) {
    work.charge("regionSteps");
    const value = stack.pop();
    if (typeof value !== "object" || value === null) continue;
    if (isNode(value)) {
      const key = `${value.kind}@${value.span.start.offset}:${value.span.end.offset}`;
      nodes.set(key, nodes.has(key) && nodes.get(key) !== value ? null : value);
    }
    for (const member of Object.values(value)) stack.push(member);
  }
  return nodes;
}
