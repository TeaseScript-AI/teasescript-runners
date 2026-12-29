import type { Variable } from "../../plan/names.js";
import type { ConstantPool } from "./entries.js";
import type { PlaceId } from "./model.js";
import { declared, type TraceSite } from "./trace-declarations.js";

// The debug form's value-trace hooks (#3027): every hook string is built here, each for the site
// that emits it, which its row must declare (`trace-declarations.ts`). A region reads `t` once at its entry; each hook
// stands behind `t !== null`. The release form has none of them.

/** Whose variable a hook names: a global, a file's top-level one, a block-shared record's field, a slot's. */
export interface OwnerCode {
  readonly owner: "global" | "root" | "record" | "slot";
  /** A slot variable's scope opener (`kind:at`). */
  readonly opener?: string;
  /** The JavaScript name of a block-shared variable's record. */
  readonly record?: string;
}

/** A slot variable's owner. */
export function slotOwner(variable: Variable): OwnerCode {
  return { owner: "slot", opener: `${variable.scope.kind}:${variable.scope.at}` };
}

/** The line a debug form's region function begins with after `a`: its trace for the operation, or `null`. */
export const TRACE_LOCAL = "const t = d === undefined ? null : (d.trace ?? null);";

/**
 * The statement at a dynamic scope opening of the debug form, traced or not (`d.scope`): with the opening's shared
 * record, created just before it, where the scope has one (#3027).
 */
export function scopeOpening(site: TraceSite, place: PlaceId, record?: string): string {
  declared(site, "scope");
  return record === undefined ? `d?.scope?.(${place});` : `d?.scope?.(${place}, ${record});`;
}

/**
 * How generated code hands each temporary operand to the code that reads it (#3027): `hook` where
 * generated code opens the frame and reads the slot, so it emits `t.temporary` there; `raw` where the entry opens the
 * collector or makes the checked read and records it (the runtime's `EntryTrace.handed`), or where the slot is transport
 * that no one reads. `rt.take(R)` is bare as well: its entry records the read of the await's destination.
 */
export const HANDED = {
  /** `STEPS.temporary`: an expression frame's read, so also a pacing callback's, a capture's tags, a walked index's. */
  expression: "hook",
  sayText: "raw",
  sayPresentation: "raw",
  saySpeaker: "raw",
  contextualSpeaker: "raw",
  interactionSpeaker: "raw",
  interactionPayload: "raw",
  targetIndex: "raw",
} as const satisfies Record<string, "hook" | "raw">;

/** Temporary `id`'s `slot` as generated code hands it as `operand` (`HANDED`); `place` is asked for only where hooked. */
export function handedOperand(
  site: TraceSite,
  operand: keyof typeof HANDED,
  traced: boolean,
  id: number,
  place: () => PlaceId,
  slot: string,
): string {
  if (!traced || HANDED[operand] === "raw") return slot;
  declared(site, "temporary");
  return `(t === null ? ${slot} : t.temporary(${id}, ${place()}, ${slot}))`;
}

/** The visit of the instruction of `place`, at each execution. */
export function visit(site: TraceSite, place: PlaceId): string {
  declared(site, "at");
  return `if (t !== null) t.at(${place});`;
}

/** The visit of the `prepareParameterDefault` of `place`, before its test: a resume past it (`p >= 0`) does not visit. */
export function defaultVisit(site: TraceSite, place: PlaceId): string {
  declared(site, "at");
  return `if (t !== null && p < 0) t.at(${place});`;
}

/** A `repeat`'s or `for`'s attempt at its `loopStart` of `place` (`t.round`). */
export function roundVisit(site: TraceSite, place: PlaceId): string {
  declared(site, "round");
  return `if (t !== null) t.round(${place});`;
}

/** A frame's opening at walk depth `depth`, named by `place` (`t.open`). */
export function frameOpen(site: TraceSite, depth: number, place: PlaceId): string {
  declared(site, "open");
  return `if (t !== null) t.open(${depth}, ${place});`;
}

/** A frame's close at walk depth `depth` into its parent (`t.close`). */
export function frameClose(site: TraceSite, depth: number): string {
  declared(site, "close");
  return `if (t !== null) t.close(${depth});`;
}

function constantOf(pool: ConstantPool, name: string, owner: OwnerCode, kind?: string): string {
  return pool({
    name,
    owner: owner.owner,
    ...(owner.opener === undefined ? {} : { opener: owner.opener }),
    ...(kind === undefined ? {} : { kind }),
  });
}

const recordArgument = (owner: OwnerCode) =>
  owner.record === undefined ? "" : `, ${owner.record}`;

/** A read of a variable whose value `read` gives, as an expression that gives the same value. */
export function tracedRead(
  site: TraceSite,
  pool: ConstantPool,
  place: PlaceId,
  name: string,
  owner: OwnerCode,
  read: string,
): string {
  declared(site, "read");
  return `(t === null ? ${read} : t.read(${constantOf(pool, name, owner)}, ${place}, ${read}${recordArgument(owner)}))`;
}

/** The statement after a store into a variable, `readBack` the variable's read, which gives the value just stored. */
export function tracedWrite(
  site: TraceSite,
  pool: ConstantPool,
  place: PlaceId,
  kind: "declaration" | "assignment" | "parameter",
  name: string,
  owner: OwnerCode,
  readBack: string,
): string {
  declared(site, "write");
  return `if (t !== null) t.write(${constantOf(pool, name, owner, kind)}, ${place}, ${readBack}${recordArgument(owner)});`;
}

/** The statement after a temporary's store (`t.writeTemporary`). */
export function temporaryWrite(
  site: TraceSite,
  id: number,
  place: PlaceId,
  slot: string,
  copy: boolean,
): string {
  declared(site, "writeTemporary");
  return `if (t !== null) t.writeTemporary(${id}, ${place}, ${slot}, ${copy});`;
}

/**
 * A `for` round's bind of `name` (key or value) from the loop's source slot `source` at its position slot `position`
 * (`t.loopValue`).
 */
export function tracedLoopValue(
  site: TraceSite,
  pool: ConstantPool,
  place: PlaceId,
  name: string,
  owner: OwnerCode,
  readBack: string,
  source: string,
  position: string,
): string {
  declared(site, "loopValue");
  return `if (t !== null) t.loopValue(${constantOf(pool, name, owner)}, ${place}, ${readBack}, ${source}, ${position}${recordArgument(owner)});`;
}

/** A lowered test's decision, its checked value `checked` (`t.branch`). */
export function tracedBranch(site: TraceSite, place: PlaceId, checked: string): string {
  declared(site, "branch");
  return `if (t !== null) t.branch(${place}, ${checked});`;
}

/** A supplied parameter's bind of `name`, on its supplied arm only (`bound`), `readBack` the bound value. */
export function suppliedParameter(
  site: TraceSite,
  pool: ConstantPool,
  place: PlaceId,
  name: string,
  owner: OwnerCode,
  bound: string,
  readBack: string,
): string {
  declared(site, "suppliedParameter");
  return `if (t !== null && ${bound}) t.suppliedParameter(${constantOf(pool, name, owner)}, ${place}, ${readBack}${recordArgument(owner)});`;
}

/**
 * A read of a variable that is the receiver of the method call at `method`: the read and the call's receipt, on the
 * path that read it, as an expression that gives the value.
 */
export function tracedReceiverRead(
  site: TraceSite,
  pool: ConstantPool,
  method: PlaceId,
  place: PlaceId,
  name: string,
  owner: OwnerCode,
  read: string,
): string {
  declared(site, "methodReceiver");
  declared(site, "read");
  const constant = constantOf(pool, name, owner);
  const record = recordArgument(owner);
  return `(t === null ? ${read} : t.methodReceiver(${method}, ${constant}, t.read(${constant}, ${place}, ${read}${record})${record}))`;
}

/** The statement before `rt.method` at `method` whose receiver is a value no variable holds. */
export function valueReceipt(site: TraceSite, method: PlaceId, value: string): string {
  declared(site, "methodReceiver");
  return `if (t !== null) t.methodReceiver(${method}, null, ${value});`;
}

/** The statement before `rt.method` at `method` whose receiver a prepared reference leads to. */
export function referenceReceipt(site: TraceSite, method: PlaceId, handle: string): string {
  declared(site, "methodReference");
  return `if (t !== null) t.methodReference(${method}, ${handle});`;
}

/** The read of the prepared reference in temporary `id`, `handle` its slot, as an expression that gives the handle. */
export function tracedReference(
  site: TraceSite,
  id: number,
  place: PlaceId,
  handle: string,
): string {
  declared(site, "reference");
  return `(t === null ? ${handle} : t.reference(${id}, ${place}, ${handle}))`;
}

/** The same read as a statement, where it stands apart from the entry that takes the handle (`t.reference`). */
export function referenceRead(site: TraceSite, id: number, place: PlaceId, handle: string): string {
  declared(site, "reference");
  return `if (t !== null) t.reference(${id}, ${place}, ${handle});`;
}

/** The statement after a reference rooted at a slot variable is started into `handle`. */
export function slotRootCode(
  site: TraceSite,
  pool: ConstantPool,
  place: PlaceId,
  name: string,
  owner: OwnerCode,
  handle: string,
): string {
  declared(site, "slotRoot");
  return `if (t !== null) t.slotRoot(${constantOf(pool, name, owner)}, ${place}, ${handle});`;
}

/** Before a call's source argument: its own collector (`t.openArgument`). */
export function argumentOpen(site: TraceSite, place: PlaceId): string {
  declared(site, "openArgument");
  return `if (t !== null) t.openArgument(${place});`;
}

/** After a call's source argument `ordinal`, bound to parameter `parameter`, is copied: parked for the driver. */
export function argumentPark(
  site: TraceSite,
  place: PlaceId,
  ordinal: number,
  parameter: number,
): string {
  declared(site, "parkArgument");
  return `if (t !== null) t.parkArgument(${place}, ${ordinal}, ${parameter});`;
}

/** Last in a `prepareReference`'s code: temporary `id`'s record of the value the path reached (`t.writeReference`). */
export function referenceWrite(
  site: TraceSite,
  id: number,
  place: PlaceId,
  handle: string,
  copy: boolean,
): string {
  declared(site, "writeReference");
  return `if (t !== null) t.writeReference(${id}, ${place}, ${handle}, ${copy});`;
}
