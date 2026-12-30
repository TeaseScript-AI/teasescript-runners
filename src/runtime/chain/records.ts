import type { VariableScope } from "../../plan/names.js";
import type { RecordSlot, RegionSlotFacts } from "../../plan/table-slots.js";
import type { ScopeRecord } from "../snapshot/save-records.js";
import type { ChainFrame } from "./chain.js";
import type { Creators, SharedCapture } from "./creators.js";

// The records of the variables blocks share, in a session of generated code (`README.md`, "Shared variables"): which
// fields they keep.

/** Where a record stands open: the frame and the record slot that hold it, and that slot's scope and fields. */
interface OpenRecord {
  readonly frame: number;
  readonly slot: number;
  readonly kind: RecordSlot;
}

/** Each record a set record slot of `chain` holds, with where. */
function openRecords(
  chain: readonly ChainFrame[],
  factsOf: (frame: ChainFrame) => RegionSlotFacts,
): Map<ScopeRecord, OpenRecord> {
  const open = new Map<ScopeRecord, OpenRecord>();
  chain.forEach((frame, index) => {
    for (const [slot, kind] of factsOf(frame).records) {
      // EVIDENCE: invariant: a record slot holds a scope record when set.
      const record = frame.slots[slot] as ScopeRecord | undefined;
      if (record === undefined) continue;
      open.set(record, { frame: index, slot, kind });
    }
  });
  return open;
}

/**
 * The fields nothing may read any more, each with its record: of every record no frame holds open, each binding no
 * creator names among its captures (a creator stays while its timer or media is active or its button shown, a block
 * of it is queued or one runs). Why an operation's end is soon enough: the chain README's "Shared
 * variables".
 */
function unnamedFields(
  chain: readonly ChainFrame[],
  factsOf: (frame: ChainFrame) => RegionSlotFacts,
  creators: Creators,
): [ScopeRecord, string][] {
  const named = new Map<ScopeRecord, Set<string>>();
  for (const { captures } of [
    ...creators.timers.values(),
    ...creators.buttons.values(),
    ...creators.media.values(),
  ])
    for (const { variable, record } of captures) {
      let names = named.get(record);
      if (names === undefined) named.set(record, (names = new Set()));
      names.add(variable.name);
    }
  if (named.size === 0) return [];
  const open = openRecords(chain, factsOf);
  const unnamed: [ScopeRecord, string][] = [];
  for (const [record, names] of named)
    if (!open.has(record))
      for (const name of record.bindings.keys()) if (!names.has(name)) unnamed.push([record, name]);
  return unnamed;
}

/** Drops the fields `unnamedFields` lists, at an operation's end, before what nothing reaches any more is collected. */
export function pruneRecords(
  chain: readonly ChainFrame[],
  factsOf: (frame: ChainFrame) => RegionSlotFacts,
  creators: Creators,
): void {
  for (const [record, name] of unnamedFields(chain, factsOf, creators))
    record.bindings.delete(name);
}

/** What a record slot of a saved frame must bind and must not, by the frame's row: by name. */
export interface RecordNeeds {
  readonly bound: readonly string[];
  readonly unbound: readonly string[];
  /** The fields that must hold a media handle: a media block's own handle (`BlockRegion.self`). */
  readonly handles: readonly string[];
}

/**
 * The index of the first of `captures` that breaks one list's relation of scopes and records, the variables of one
 * scope in one record and each other scope's in another, or `null`: the rule `startTimer` keeps.
 */
export function scopeRecordBreak(captures: readonly SharedCapture[]): number | null {
  const byScope = new Map<string, ScopeRecord>();
  const scopes = new Map<ScopeRecord, string>();
  for (const [index, { variable, record }] of captures.entries()) {
    const scope = scopeKey(variable.scope);
    if ((byScope.get(scope) ?? record) !== record || (scopes.get(record) ?? scope) !== scope)
      return index;
    byScope.set(scope, record);
    scopes.set(record, scope);
  }
  return null;
}

function scopeKey(scope: VariableScope): string {
  return `${scope.kind} ${scope.at}`;
}
