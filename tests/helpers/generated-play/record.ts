import type { RuntimeSnapshot } from "../../../src/runtime/snapshot/state.js";
import { placedKind } from "./placed-kinds.js";

/**
 * What a session gives after an operation: its semantic outcome (`null` for `run`) and events, and the state in today's
 * snapshot shape with the block a running expiry block suspended. The session result's execution count and instruction
 * trace were the interpreter's, so no record holds them.
 */
export interface SideRecord {
  readonly outcome: unknown;
  readonly events: readonly unknown[];
  readonly snapshot: RuntimeSnapshot;
  /** `view()`'s `suspendedAction` and `suspendedAtMs`, which live in the call frames the projection drops. */
  readonly interrupt: { readonly action: unknown; readonly atMs: number | null };
}

/**
 * Where the interpreter kept its own place, which generated code does not have. The projection removes these and
 * nothing else, so a field nobody listed stays in the record.
 */
const INTERPRETER_TOP_LEVEL = new Set([
  "nextInstruction",
  "frames",
  "loopFrames",
  "temporaries",
  "callFrames",
  "retainedScopes",
  "nextScopeId",
  "nextCallFrameId",
]);
const INTERPRETER_ANY_RECORD = new Set([
  "owningInstruction",
  "continuationInstruction",
  "ownerCallFrameId",
  "scopeDepth",
  "loopDepth",
  "rootScopeId",
  "destinationTemporary",
  "captures",
]);
/** Only in a media record, which `mediaId` and `cues` mark. */
const INTERPRETER_MEDIA = "handlerRootScopeId";
/**
 * The owner a record of `PLACED_KINDS` keeps, as an action, a request, a settlement or a handoff: the instruction it
 * belongs to, which generated code gives through its await's resume place, so a wrong owner shows. A timer's action
 * and settlement keep it too: the session names the `startTimer` that made it; so does background media, its play.
 */
const PLACED_OWNER = "owningInstruction";

/** Plain data, as the projection copies it. */
export type PlainData =
  null | boolean | number | string | PlainData[] | { [key: string]: PlainData };

export interface ProjectedRecord {
  readonly outcome: PlainData;
  readonly events: PlainData;
  readonly state: PlainData;
  readonly interrupt: { readonly action: PlainData; readonly atMs: number | null };
}

/**
 * The record without the interpreter's place, except the instruction a record of `PLACED_KINDS`, a timer or
 * background media belongs to. Plan block IDs (`handlerFunctionId`, cues' `functionId`, `finishFunctionId`) stay: they
 * name blocks, so routing to another block differs. The projected `interactionResultHandoff` is `{ actionKind,
 * actionId, result }`, the result an answer leaves for its instruction.
 */
export function projectRecord(record: SideRecord): ProjectedRecord {
  return {
    outcome: project(record.outcome, false),
    events: project(record.events, false),
    state: project(record.snapshot, true),
    interrupt: { action: project(record.interrupt.action, false), atMs: record.interrupt.atMs },
  };
}

/** An operation's events as `projectRecord` projects them. */
export function projectEvents(events: readonly unknown[]): PlainData[] {
  return events.map((event) => project(event, false));
}

type Container = PlainData[] | { [key: string]: PlainData };

/** A projected copy, built without recursion on the JavaScript call stack, so deep values do not exhaust it. */
function project(value: unknown, topLevel: boolean): PlainData {
  const work: Array<readonly [object, Container, boolean]> = [];
  const root = shell(value, topLevel, work);
  while (work.length > 0) {
    const [from, into, top] = work.pop()!;
    const drops = droppedBy(from, top);
    for (const [key, item] of Object.entries(from)) {
      if (drops(key)) continue;
      const copied = shell(item, false, work);
      if (Array.isArray(into)) into.push(copied);
      // Defined, not assigned, so that a key such as `__proto__` stays an own key of the copy.
      else
        Object.defineProperty(into, key, {
          value: copied,
          enumerable: true,
          writable: true,
          configurable: true,
        });
    }
  }
  return root;
}

/** Which of `from`'s keys the projection drops, a record's: the interpreter's own, `top` for a state's fields. */
function droppedBy(from: unknown, top: boolean): (key: string) => boolean {
  if (typeof from !== "object" || from === null || Array.isArray(from)) return () => false;
  const media = "mediaId" in from && "cues" in from;
  const placed =
    ownedKind(Object.getOwnPropertyDescriptor(from, "kind")?.value) ||
    ownedKind(Object.getOwnPropertyDescriptor(from, "actionKind")?.value);
  return (key) =>
    (INTERPRETER_ANY_RECORD.has(key) && !(placed && key === PLACED_OWNER)) ||
    (top && INTERPRETER_TOP_LEVEL.has(key)) ||
    (media && key === INTERPRETER_MEDIA);
}

/** The keys of `value` (a state's when `topLevel`) the projection drops, each by its path. */
export function droppedKeys(value: unknown, topLevel: boolean): string[] {
  const found: string[] = [];
  const work: Array<readonly [unknown, string, boolean]> = [[value, "$", topLevel]];
  while (work.length > 0) {
    const [from, path, top] = work.pop()!;
    if (typeof from !== "object" || from === null) continue;
    const drops = droppedBy(from, top);
    for (const [key, item] of Object.entries(from)) {
      if (drops(key)) found.push(`${path}.${key}`);
      else work.push([item, `${path}.${key}`, false]);
    }
  }
  return found;
}

/**
 * `value` as it is when it holds nothing, else an empty copy queued on `work` to be filled. Plain data is `null`, text,
 * numbers, booleans, and the containers `isPlainContainer` admits. Anything else (`undefined`, a function, a sparse
 * array, a class instance, a `Map`, a `Date`, ...) is a defect of the side that gave it, not something to compare.
 */
function shell(
  value: unknown,
  top: boolean,
  work: Array<readonly [object, Container, boolean]>,
): PlainData {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  )
    return value;
  if (typeof value !== "object" || !isPlainContainer(value))
    throw new TypeError(`A record holds a value outside plain data (${describe(value)}).`);
  const copy: Container = Array.isArray(value) ? [] : {};
  work.push([value, copy, top]);
  return copy;
}

/**
 * Whether `value` is a container of plain data: an array whose own keys are exactly its indices and `length`, or an
 * object of this realm's `Object.prototype` or `null` with text keys; each an enumerable data property, so the copy
 * holds everything. An array's prototype is not checked: snapshots give arrays of their own captured-array prototype
 * (`src/external-data-capture.ts`). Another realm's object is refused, as `captureExternalData` refuses it.
 */
function isPlainContainer(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  const keys = Reflect.ownKeys(value);
  if (Array.isArray(value)) {
    if (keys.length !== value.length + 1) return false;
    for (let index = 0; index < value.length; index += 1)
      if (!isPlainProperty(Reflect.getOwnPropertyDescriptor(value, String(index)))) return false;
    return true;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return false;
  return keys.every(
    (key) =>
      typeof key === "string" && isPlainProperty(Reflect.getOwnPropertyDescriptor(value, key)),
  );
}

function isPlainProperty(descriptor: PropertyDescriptor | undefined): boolean {
  return descriptor !== undefined && descriptor.enumerable === true && "value" in descriptor;
}

function describe(value: unknown): string {
  if (typeof value !== "object" || value === null) return typeof value;
  if (Array.isArray(value))
    return "an array with holes, other keys, or hidden or accessor elements";
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null
    ? "an object with symbol keys, or hidden or accessor properties"
    : "an object of another prototype";
}

/** Whether a record of `kind` keeps its `owningInstruction`: a placed kind's, a timer's or background media's. */
function ownedKind(kind: unknown): boolean {
  return placedKind(kind) || kind === "timer" || kind === "media";
}
