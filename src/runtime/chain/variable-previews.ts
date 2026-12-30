import { instructionOfPlace } from "../../plan/instruction-places.js";
import { callsFunction } from "../../plan/instruction-roles.js";
import type { ProgramFacts } from "../../plan/program-facts.js";
import type { Variable } from "../../plan/names.js";
import type { RegionSlot } from "../../plan/slot-order.js";
import { runtimeDebugPreview } from "../debug/debug-preview.js";
import { RUNTIME_DEBUG_TRACE_LIMITS } from "../debug/debug-trace-limits.js";
import { NativeSet } from "../native/values/native-set.js";
import { NativeDict, NativeObject, type NativeValue } from "../native/values/native-value.js";
import type {
  RuntimeSessionCall,
  RuntimeSessionScopePreview,
  RuntimeSessionVariablePreview,
  RuntimeSessionVariablePreviews,
} from "../debug/session-views.js";
import type { ActivationRecord, ScopeRecord } from "../snapshot/save-records.js";
import type { RuntimeLiveMessageSnapshot } from "../snapshot/state.js";
import { copyPlainData } from "../values/plain-data.js";
import type {
  SerializableRuntimeDictEntry,
  SerializableRuntimeProperty,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import { type GeneratedBuild, regionFacts } from "./build.js";
import type { ChainFrame } from "./chain.js";
import type { Creator, Creators } from "./creators.js";
import { generatedCallStack } from "./host-operations.js";

// Debug's Variables view of a session of generated code: its previews and active calls, read on demand from the
// chain, the creators and the globals, changing nothing.

/** What the Variables view lists of a session: its variables' previews and its active calls with their identity. */
export interface GeneratedVariables {
  readonly variables: RuntimeSessionVariablePreviews;
  readonly calls: readonly RuntimeSessionCall[];
}

/** What a group's key names: a root's activation, a chain frame, or a kept activation or record. */
export type VariableOwner = ChainFrame | ActivationRecord | ScopeRecord;
type Owner = VariableOwner;

/** An owner's identity: its number, given at its first read, and its nested scopes' numbers by opener. */
interface Identity {
  id: number | null;
  readonly scopes: Map<string, number>;
}

/**
 * The identity of each owner a read met or a fork copied: a root's activation, a chain frame, a kept activation or
 * record. Numbers come from one counter per realm, never reused, so a group's key names one owner while it lives;
 * another session's equal number is told apart by its issuer on the page (`PlayerBridge.debugView`).
 */
const identities = new WeakMap<Owner, Identity>();
let lastNumber = 0;

/**
 * The number of each frame's latest opening of each dynamic scope by its opener (`kind:at`), set
 * at the opening (`openScope`). Outside every save: a restored frame has none, and its scopes are numbered at their
 * first read. A fork's and a unit's copy of a frame copy it (`shareVariableIdentity`), so a unit's undo puts it back.
 */
const openings = new WeakMap<Owner, Map<string, number>>();

/** The number after `last`; past `Number.MAX_SAFE_INTEGER` none, so that no two owners can share one. */
export function nextOwnerNumber(last: number): number {
  if (last >= Number.MAX_SAFE_INTEGER)
    throw new RangeError(
      "Debug's Variables view has numbered as many owners as a number can tell apart.",
    );
  return last + 1;
}

function newNumber(): number {
  lastNumber = nextOwnerNumber(lastNumber);
  return lastNumber;
}

function identityOf(owner: Owner): Identity {
  let identity = identities.get(owner);
  if (identity === undefined) {
    identity = { id: null, scopes: new Map() };
    identities.set(owner, identity);
  }
  return identity;
}

function numberOf(owner: Owner): number {
  const identity = identityOf(owner);
  identity.id ??= newNumber();
  return identity.id;
}

function scopeNumber(owner: Owner, opener: string): number {
  const opened = openings.get(owner)?.get(opener);
  if (opened !== undefined) return opened;
  const { scopes } = identityOf(owner);
  let number = scopes.get(opener);
  if (number === undefined) {
    number = newNumber();
    scopes.set(opener, number);
  }
  return number;
}

/**
 * Gives `copy`, a fork's copy of `original`, the original's identity, so that a key stays across an adopted fork
 * whichever of the two a read meets first.
 */
export function shareVariableIdentity<O extends Owner>(original: O, copy: O): void {
  identities.set(copy, identityOf(original));
  const opened = openings.get(original);
  if (opened !== undefined) openings.set(copy, new Map(opened));
}

/**
 * `frame` opened the scope `opener` names again: its variables there have a new number from now on, and so has
 * `record`, the opening's shared record, which keeps it after the opening (a block's capture, a creator's).
 */
export function openScope(frame: ChainFrame, opener: string, record?: ScopeRecord): void {
  const number = opening(frame, opener);
  if (record !== undefined) identityOf(record).id = number;
}

/**
 * Binds each scope whose record a live slot of `frame` holds to one opening, the frame's, else the record's number
 * (#3027 step 7), at a region's entry, a restore and a fork, so that a slot-backed and a captured variable
 * of one opening read one number. A scope with no record slot needs none: its slot-backed variables read one number of
 * the frame's (`scopeNumber`). `scopes` are the frame's region's (`regionOpenings`).
 */
export function bindOpenings(scopes: readonly RegionOpening[], frame: ChainFrame): void {
  for (const { opener, record: at } of scopes) {
    // EVIDENCE: invariant: a set record slot holds its scope's record (`chain.ts`, `SlotValue`).
    const record = frame.slots[at] as ScopeRecord | undefined;
    if (record === undefined) continue;
    const identity = identityOf(record);
    const number = openings.get(frame)?.get(opener) ?? identity.id ?? newNumber();
    setOpening(frame, opener, number);
    identity.id ??= number;
  }
}

/** A scope whose record a region's slot holds: its opener (`kind:at`) and the slot's index. */
export interface RegionOpening {
  readonly opener: string;
  readonly record: number;
}

/** The scopes whose records `slots` (one region's, `regionSlots`) hold, in slot order: what `bindOpenings` binds. */
export function regionOpenings(slots: readonly RegionSlot[]): readonly RegionOpening[] {
  return slots.flatMap((slot, record) =>
    slot.kind === "record" ? [{ opener: openerOf(slot.scope), record }] : [],
  );
}

/** A new number for `frame`'s variables of the scope `opener` names, from now on. */
function opening(frame: ChainFrame, opener: string): number {
  const number = newNumber();
  setOpening(frame, opener, number);
  return number;
}

function setOpening(frame: ChainFrame, opener: string, number: number): void {
  let opened = openings.get(frame);
  if (opened === undefined) {
    opened = new Map();
    openings.set(frame, opened);
  }
  opened.set(opener, number);
}

/**
 * The call ID the trace attributes a frame's work to (#3027 step 7, `traceCallNumber`): the Variables view's frame
 * number of the innermost function or block frame at or below it (`calls`), 0 for none. Kept with the frame once found.
 */
const callNumbers = new WeakMap<ChainFrame, number>();

/**
 * The running frame's call ID (`callNumbers`). A frame met first is given its call ID from the frames below it, the
 * unnumbered ones numbered from the bottom, so running calls have increasing IDs, the running one the highest; a visit
 * after that looks the ID up.
 */
export function traceCallNumber(chain: readonly ChainFrame[]): number {
  const top = chain[chain.length - 1];
  if (top === undefined) return 0;
  const known = callNumbers.get(top);
  if (known !== undefined) return known;
  // The frames up to the highest that has its call ID, then each above it from the bottom.
  let from = chain.length - 1;
  while (from > 0 && !callNumbers.has(chain[from - 1]!)) from -= 1;
  let call = from === 0 ? 0 : callNumbers.get(chain[from - 1]!)!;
  for (let index = from; index < chain.length; index += 1) {
    const frame = chain[index]!;
    if (frame.kind !== "root") call = numberOf(frame);
    callNumbers.set(frame, call);
  }
  return call;
}

/**
 * The scope and call IDs a session still has, as numbered so far, read from what each owner holds now as the
 * Variables view reads it: the global scope, the root call 0, each frame's call, activation, slot variables' scopes and
 * records, a block's shared records, and the creators' activations and records. Reads no value.
 */
export function liveTraceOwners(
  build: Pick<GeneratedBuild<unknown>, "facts">,
  chain: readonly ChainFrame[],
  creators: Creators,
  globalScope: number,
): { readonly scopes: ReadonlySet<number>; readonly calls: ReadonlySet<number> } {
  const scopes = new Set([globalScope]);
  const calls = new Set([0]);
  const numbered = (owner: Owner) => {
    const id = identities.get(owner)?.id;
    if (id !== undefined && id !== null) scopes.add(id);
  };
  for (const frame of chain) {
    const id = identities.get(frame)?.id;
    if (id !== undefined && id !== null && frame.kind !== "root") calls.add(id);
    numbered(frame.activation);
    const kinds = regionFacts(build, frame).list;
    kinds.forEach((kind, index) => {
      const value = frame.slots[index];
      if (value === undefined) return;
      if (kind.kind === "variable") {
        const opener = openerOf(kind.variable.scope);
        const number =
          openings.get(frame)?.get(opener) ?? identities.get(frame)?.scopes.get(opener);
        if (number !== undefined) scopes.add(number);
      } else if (kind.kind === "record")
        // EVIDENCE: invariant: a set record slot holds its scope's record (`chain.ts`, `SlotValue`).
        numbered(value as ScopeRecord);
    });
    if (frame.kind === "block") for (const record of frame.captures) numbered(record);
  }
  for (const table of creatorTables(creators))
    for (const { activation, captures } of table.values()) {
      if (activation !== null) numbered(activation);
      for (const { record } of captures) numbered(record);
    }
  return { scopes, calls };
}

/** The scope number the Variables view gives `activation`, which a trace keys its variables by. */
export function ownerScopeNumber(activation: ActivationRecord): number {
  return numberOf(activation);
}

/** The scope number the Variables view gives the variables of `frame` that scope `opener` opens (`kind:at`). */
export function frameScopeNumber(frame: ChainFrame, opener: string): number {
  return scopeNumber(frame, opener);
}

/** A variable's scope as the key of its opening (`kind:at`), which `d.scope` and `openScope` name. */
function openerOf(scope: Variable["scope"]): string {
  return `${scope.kind}:${scope.at}`;
}

/**
 * The scope number of `record`'s variables while `frame` holds it in the record slot of `scope`, which the record keeps
 * once no frame holds it (a block's, a creator's): its opening's (`openScope`), or, for a record no opening numbered
 * (an opening without `d.scope`, a restored frame's), a new opening of the scope there, which the frame's other
 * variables of it take too. Each round's record so has a number of its own.
 */
function heldRecordNumber(
  frame: ChainFrame,
  scope: Variable["scope"],
  record: ScopeRecord,
): number {
  const identity = identityOf(record);
  identity.id ??= opening(frame, openerOf(scope));
  return identity.id;
}

/**
 * The scope number of the variables `record` holds, as the Variables view gives it and the trace keys them by: once
 * numbered, its own; else, where a frame of `chain` holds it in a record slot, that frame's opening of its scope
 * (`heldRecordNumber`); else a number of its own.
 */
export function recordScopeNumber(
  build: Pick<GeneratedBuild<unknown>, "facts">,
  chain: readonly ChainFrame[],
  record: ScopeRecord,
): number {
  const known = identities.get(record)?.id;
  if (known !== undefined && known !== null) return known;
  for (let index = chain.length - 1; index >= 0; index -= 1) {
    const frame = chain[index]!;
    const slot = frame.slots.indexOf(record);
    const kind = slot === -1 ? undefined : regionFacts(build, frame).list[slot];
    if (kind?.kind === "record") return heldRecordNumber(frame, kind.scope, record);
  }
  return numberOf(record);
}

/**
 * The scope number of the variable in slot `slot` of `frame`, the running frame (a slot root's: `rt.prepareSlot`, or
 * one a restore or a copy made): its scope's opening in the frame, read from the region's slot list; `null` where the
 * slot holds no variable.
 */
export function slotScopeNumber(
  build: Pick<GeneratedBuild<unknown>, "facts">,
  frame: ChainFrame,
  slot: number,
): number | null {
  const kind = regionFacts(build, frame).list[slot];
  return kind?.kind === "variable" ? scopeNumber(frame, openerOf(kind.variable.scope)) : null;
}

/** A value's bounded canonical form, as the Variables view previews it. */
export function previewCanonical(value: NativeValue): SerializableRuntimeValue {
  return boundedCanonical(value, PREVIEW_MEMBERS);
}

/** The creator tables in the order the view lists the scopes they keep; a new kind fails to compile until it is placed. */
function creatorTables(creators: Creators): readonly ReadonlyMap<number, Creator>[] {
  return Object.values({
    timers: creators.timers,
    buttons: creators.buttons,
    media: creators.media,
  } satisfies Record<keyof Creators, ReadonlyMap<number, Creator>>);
}

/** At most this many members are copied of a value: past them its notation is longer than any preview shows. */
const PREVIEW_MEMBERS = RUNTIME_DEBUG_TRACE_LIMITS.maxPreviewCharacters + 1;

/**
 * The session's variables and active calls as the Variables view reads them: the globals; each chain frame's scopes,
 * a root frame's activation first, then the set variables by scope; the scopes only creators still keep; the live
 * messages. Detached and frozen.
 */
export function generatedVariables(
  build: Pick<GeneratedBuild<unknown>, "facts">,
  globals: ReadonlyMap<string, NativeValue>,
  liveMessages: readonly RuntimeLiveMessageSnapshot[],
  chain: readonly ChainFrame[],
  creators: Creators,
): GeneratedVariables {
  const facts = build.facts;
  const paths = generatedCallStack(facts, chain);
  const frames: RuntimeSessionScopePreview[] = [];
  const calls: RuntimeSessionCall[] = [];
  const open = new Set<object>();
  for (const [index, frame] of chain.entries()) {
    if (index > 0)
      calls.push({ ...paths[index - 1]!, id: numberOf(frame), scopeBaseDepth: frames.length });
    if (frame.kind === "root") {
      open.add(frame.activation);
      frames.push(activationScope(frame.activation));
    }
    const scopes = new Map<string, { readonly opener: Variable["scope"]; bound: Bound[] }>();
    // A scope whose record the frame holds is numbered as the record is (`heldRecordNumber`).
    const recordNumbers = new Map<string, number>();
    const bind = (variable: Variable, value: NativeValue) => {
      const opener = openerOf(variable.scope);
      let scope = scopes.get(opener);
      if (scope === undefined) {
        scope = { opener: variable.scope, bound: [] };
        scopes.set(opener, scope);
      }
      scope.bound.push({ variable, value });
    };
    const slots = regionFacts(build, frame).list;
    for (const [slotIndex, slot] of slots.entries()) {
      const value = frame.slots[slotIndex];
      if (value === undefined) continue;
      if (slot.kind === "record") {
        // EVIDENCE: invariant: a set record slot holds its scope's record (`chain.ts`, `SlotValue`).
        const record = value as ScopeRecord;
        recordNumbers.set(openerOf(slot.scope), heldRecordNumber(frame, slot.scope, record));
      }
      walkSlot(slot, value, bind, open);
    }
    const supplied = suppliedParameters(facts, chain, index);
    for (const [opener, { bound }] of [...scopes].sort(([, a], [, b]) =>
      openerOrder(a.opener, b.opener),
    )) {
      bound.sort(
        (a, b) =>
          bindingRank(a.variable, supplied) - bindingRank(b.variable, supplied) ||
          a.variable.id - b.variable.id,
      );
      frames.push({
        id: recordNumbers.get(opener) ?? scopeNumber(frame, opener),
        file: null,
        variables: bound.map(({ variable, value }) => preview(variable.name, value)),
      });
    }
  }
  const retainedScopes: RuntimeSessionScopePreview[] = [];
  const keep = (record: ActivationRecord | ScopeRecord, file: number | null) => {
    if (open.has(record)) return;
    open.add(record);
    retainedScopes.push({
      id: numberOf(record),
      file,
      variables: [...record.bindings].map(([name, value]) => preview(name, value)),
    });
  };
  for (const table of creatorTables(creators))
    for (const { activation, captures } of byId(table)) {
      if (activation !== null) keep(activation, activation.file);
      for (const { record } of captures) keep(record, null);
    }
  return copyPlainData(
    {
      variables: {
        globals: [...globals].map(([name, value]) => preview(name, value)),
        frames,
        retainedScopes,
        liveMessages,
      },
      calls,
    },
    "publish",
  );
}

interface Bound {
  readonly variable: Variable;
  readonly value: NativeValue;
}

/** A set slot's variables: a variable slot's own, or each field a record slot's record holds; other slots hold none. */
function walkSlot(
  slot: RegionSlot,
  value: unknown,
  bind: (variable: Variable, value: NativeValue) => void,
  open: Set<object>,
): void {
  switch (slot.kind) {
    case "variable":
      // EVIDENCE: invariant: a set variable slot holds the variable's native value (`chain.ts`, `SlotValue`).
      bind(slot.variable, value as NativeValue);
      return;
    case "record": {
      // EVIDENCE: invariant: a set record slot holds its scope's record (`chain.ts`, `SlotValue`).
      const record = value as ScopeRecord;
      open.add(record);
      for (const field of slot.fields)
        if (record.bindings.has(field.name)) bind(field, record.bindings.get(field.name)!);
      return;
    }
    case "temporary":
    case "loop":
      return;
    default:
      return slot satisfies never;
  }
}

/** A root frame's activation as one scope, its variables in the order they were declared. */
function activationScope(activation: ActivationRecord): RuntimeSessionScopePreview {
  return {
    id: numberOf(activation),
    file: activation.file,
    variables: [...activation.bindings].map(([name, value]) => preview(name, value)),
  };
}

/** Outermost first: by the instruction that opens it, a region's record before a scope's opened there. */
function openerOrder(a: Variable["scope"], b: Variable["scope"]): number {
  return a.at - b.at || Number(b.kind === "region") - Number(a.kind === "region");
}

/**
 * The parameter names the call of chain frame `index` supplies, which bind before the defaulted ones; none for a frame
 * no `callFunction` pushed.
 */
function suppliedParameters(
  facts: ProgramFacts,
  chain: readonly ChainFrame[],
  index: number,
): ReadonlySet<string> {
  if (index === 0 || chain[index]!.kind !== "function") return new Set();
  const call = facts.sites[instructionOfPlace(chain[index - 1]!.place)];
  if (!callsFunction(call)) return new Set();
  const { parameters } = facts.functions[call.functionId - 1]!;
  return new Set(call.arguments.map((parameter) => parameters[parameter]!));
}

/** Supplied parameters first, then defaulted ones, then the other variables. */
function bindingRank(variable: Variable, supplied: ReadonlySet<string>): number {
  if (variable.kind !== "parameter") return 2;
  return supplied.has(variable.name) ? 0 : 1;
}

/** A creator table's entries by ID, whatever order a restore inserted them in. */
function byId(table: ReadonlyMap<number, Creator>): Creator[] {
  return [...table].sort(([a], [b]) => a - b).map(([, creator]) => creator);
}

/** A variable's preview, copying at most `PREVIEW_MEMBERS` members. */
function preview(name: string, value: NativeValue): RuntimeSessionVariablePreview {
  const canonical = boundedCanonical(value, PREVIEW_MEMBERS);
  const { text, truncated } = runtimeDebugPreview(canonical);
  return {
    name,
    preview: text,
    truncated,
    messageId:
      typeof canonical === "object" && canonical !== null && canonical.kind === "messageHandle"
        ? canonical.messageId
        : null,
  };
}

/**
 * The canonical value of `value` with at most `members` collection members, taken depth first in the order the value
 * notation writes them (`valueNotationPrefix`). Each member writes at least one character before the next, so where the
 * copy stops the notation is already longer than `members - 1` characters, and those are the whole value's.
 */
function boundedCanonical(value: NativeValue, members: number): SerializableRuntimeValue {
  type Target = Exclude<SerializableRuntimeValue, null | string | number | boolean>;
  type Work = {
    readonly children: Iterator<readonly [string | null, NativeValue]>;
    readonly add: (key: string | null, child: SerializableRuntimeValue) => void;
  };
  const work: Work[] = [];
  const convert = (source: NativeValue): SerializableRuntimeValue => {
    if (source === null || typeof source !== "object") return source;
    let target: Target;
    let children: Iterable<readonly [string | null, NativeValue]>;
    let add: Work["add"];
    if (Array.isArray(source) || source instanceof NativeSet) {
      const items: SerializableRuntimeValue[] = [];
      target = Array.isArray(source) ? { kind: "list", items } : { kind: "set", items };
      children = unkeyed(source);
      add = (_key, child) => items.push(child);
    } else if (source instanceof NativeObject) {
      const properties: SerializableRuntimeProperty[] = [];
      target = { kind: "object", properties };
      children = source.properties;
      add = (key, child) => properties.push({ name: key!, value: child });
    } else if (source instanceof NativeDict) {
      const entries: SerializableRuntimeDictEntry[] = [];
      target = { kind: "dict", entries };
      children = source.entries;
      add = (key, child) => entries.push({ key: key!, value: child });
    } else return { ...source };
    work.push({ children: children[Symbol.iterator](), add });
    return target;
  };
  const root = convert(value);
  let copied = 0;
  while (work.length > 0 && copied < members) {
    const top = work.at(-1)!;
    const next = top.children.next();
    if (next.done === true) {
      work.pop();
      continue;
    }
    copied += 1;
    const [key, child] = next.value;
    top.add(key, convert(child));
  }
  return root;
}

/** A list's or set's members, each without a key, taken one at a time. */
function* unkeyed(items: Iterable<NativeValue>): Generator<readonly [null, NativeValue]> {
  for (const item of items) yield [null, item];
}
