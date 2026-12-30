import type { PlanSourceLocation } from "../../../plan/model.js";
import type { SourceSpan as RichSourceSpan } from "../../../source.js";
import { ownFault } from "../../errors.js";
import {
  stalePathStepFault,
  type PathSpeaker,
  type PreparedReferenceStep,
} from "../../scopes/prepared-references.js";
import { copyNativeValue } from "../values/copy.js";
import { NativeSet } from "../values/native-set.js";
import { NativeDict, type NativeValue, type NativeView } from "../values/native-value.js";
import {
  type DrawnProperty,
  type ElementProperty,
  isDrawnProperty,
  listProperty,
} from "../../../list-methods.js";
import {
  detachesPropertyStep,
  emptyCollection,
  listPositionValue,
  type Missing,
  missingKeyValue,
} from "../../values/access-rules.js";
import { dictKeyValue } from "../../values/literal-rules.js";
import { toCanonical } from "../values/codec.js";
import {
  checkIndexable,
  type IndexContext,
  memberAt,
  propertyValue,
  type PropertyReads,
  validateDrawReceiver,
} from "./access.js";

// Native prepared-reference correspondence and check order: src/runtime/native/README.md, duplication table.

type SourceSpan = RichSourceSpan | PlanSourceLocation;

/** A record whose `bindings` hold variables by name: a file's activation record, or a sharing scope's record. */
export interface BindingsRecord {
  readonly bindings: Map<string, NativeValue>;
}

/**
 * A variable in a slot of its own region, as a reference rooted at it holds it: the value generated code passed, which
 * nothing writes before the reference's last read, so the reference keeps it as its root instead of reading the slot
 * again.
 */
export class SlotRoot {
  constructor(readonly value: NativeValue) {}
}

/** Where a variable lives: a record by name, the session's globals (a `Map`) by name, or a slot of its own. */
export type RootOwner = BindingsRecord | Map<string, NativeValue> | SlotRoot;

/**
 * A prepared reference (V30 §5, "A path is resolved once and used where it leads"): the variable its path starts from,
 * by its owner and key (`null` for a value no variable holds, whose copy `capturedRoot` is then, `detached`), the
 * evaluated steps, and the last speaker it reached. Nothing changes it between the end of its path and its use. While
 * its steps are prepared, `preparing` holds the value they have reached; `null` once its last step is.
 */
export interface PendingReference {
  owner: RootOwner | null;
  key: string | number | null;
  /** The root variable's name, which a message names the receiver by; `null` without an owner. */
  name: string | null;
  path: PreparedReferenceStep[];
  capturedRoot: NativeValue | undefined;
  detached: boolean;
  speaker: PathSpeaker | null;
  preparing: { value: NativeValue } | null;
}

/**
 * What the references read of a session: its globals, its speakers and handles, whose properties a path steps into
 * (`PropertyReads`), and a draw for a list's `random` at the place `at`, which a draw that fails names.
 */
export interface ReferenceState extends PropertyReads {
  readonly globals: Map<string, NativeValue>;
  pick(
    count: number,
    at: number,
    candidates: Iterable<NativeView>,
    select: (index: number) => NativeValue,
    name: DrawnProperty,
  ): number;
}

type SpeakerReference = Extract<NativeValue, { readonly kind: "speakerReference" }>;

/** What a walk of a stored path reads: no picker, as the walk selects nothing (`NO_PICK`). */
type WalkState = Omit<ReferenceState, "pick">;

/**
 * What a traced walk is told of each property step, before it reads it: the value it steps from and the property's
 * name, as a read of a speaker's or a handle's state is recorded (#4738).
 */
type PropertyStepObserver = (value: NativeValue, property: string) => void;

/** How a property step is read: `propertyValue` itself, or, traced only, `observedRead`'s. */
export type PropertyRead = typeof propertyValue;

/** `propertyValue`, telling `observe` of each step before its read. */
export function observedRead(observe: PropertyStepObserver): PropertyRead {
  return (state, value, name, owner, span, pick, missing, steps) => {
    observe(value, name);
    return propertyValue(state, value, name, owner, span, pick, missing, steps);
  };
}

const NO_LABEL = { label: null };

/**
 * The selection picker of a property step that cannot select: a walk of a stored path, whose element properties fault
 * above, and a step past `prepareStep`'s element arm. Only that arm draws, through `ReferenceState.pick`.
 */
const NO_PICK = (): number => {
  throw new Error("A property step that selects no collection member drew.");
};

/** The value `key` names in `owner`, if it holds one. */
function rootValue(
  owner: RootOwner,
  key: string | number,
): { readonly found: boolean; readonly value: NativeValue } {
  if (owner instanceof SlotRoot) return { found: true, value: owner.value };
  const value =
    typeof key !== "string"
      ? undefined
      : owner instanceof Map
        ? owner.get(key)
        : owner.bindings.get(key);
  return value === undefined ? { found: false, value: null } : { found: true, value };
}

/**
 * The value `reference` leads to now, at `span`: from its last speaker, else its variable, else its copy, along the
 * steps after it; where the value before a step cannot take it, `stalePathStepFault`'s error, through `missing` for a
 * position, a key or a property that is gone.
 */
export function resolvePendingReference<M extends undefined>(
  state: WalkState,
  reference: PendingReference,
  span: SourceSpan,
  missing: Missing<M>,
  read: PropertyRead = propertyValue,
): NativeValue | M {
  return walk(state, reference, span, false, missing, read);
}

/**
 * `resolvePendingReference`'s value for a walk that is part of resolving `reference`'s path (V30 §5): each speaker it
 * crosses becomes the path's start, as a new step's does (`reached`), so the last one stays it whatever later happens.
 */
export function resolveAgain<M extends undefined>(
  state: WalkState,
  reference: PendingReference,
  span: SourceSpan,
  missing: Missing<M>,
  read: PropertyRead = propertyValue,
): NativeValue | M {
  return walk(state, reference, span, true, missing, read);
}

function walk<M extends undefined>(
  state: WalkState,
  reference: PendingReference,
  span: SourceSpan,
  resolving: boolean,
  missing: Missing<M>,
  read: PropertyRead,
): NativeValue | M {
  let value: NativeValue;
  let steps = reference.path;
  let depth = 0;
  if (reference.speaker !== null) {
    const speaker = state.globals.get(reference.speaker.name);
    if (speaker === undefined || !isSpeakerReference(speaker))
      throw ownFault(
        "TSR053",
        "A prepared reference points to a speaker that no longer exists.",
        span,
      );
    value = speaker;
    depth = reference.speaker.depth;
    steps = steps.slice(depth);
  } else if (!reference.detached && reference.owner !== null && reference.key !== null) {
    const root = rootValue(reference.owner, reference.key);
    if (!root.found) {
      throw ownFault(
        "TSR053",
        "A prepared reference points to a variable that no longer exists.",
        span,
      );
    }
    value = root.value;
  } else {
    // EVIDENCE: `startReference` gives every detached or rootless reference a captured root.
    value = reference.capturedRoot!;
  }
  for (const step of steps) {
    if (resolving) hold(reference, value, depth, state.globals);
    depth += 1;
    const after = reference.path.length - depth;
    const holder = Array.isArray(value)
      ? "list"
      : value instanceof NativeSet
        ? "set"
        : value instanceof NativeDict
          ? "dict"
          : "other";
    if (step.kind === "property") {
      if ((holder === "list" || holder === "set") && listProperty(step.name)?.gives === "element")
        throw stalePathStepFault(step, holder, span);
      const next = read(state, value, step.name, NO_LABEL, span, NO_PICK, missing, after);
      if (next === undefined) return next;
      value = next;
      continue;
    }
    if (step.kind === "key") {
      if (!(value instanceof NativeDict)) throw stalePathStepFault(step, holder, span);
      const entry = value.entries.get(step.key);
      if (entry === undefined)
        return missing(
          () => stalePathStepFault(step, "dict", span),
          step.key,
          value.entries,
          after,
        );
      value = entry;
      continue;
    }
    if (!Array.isArray(value)) throw stalePathStepFault(step, holder, span);
    if (step.index < 0 || step.index >= value.length)
      return missing(() => stalePathStepFault(step, "list", span));
    value = value[step.index]!;
  }
  if (resolving) hold(reference, value, depth, state.globals);
  return value;
}

/**
 * Where a prepared path starts: a variable, by its owner, key and name; a value no variable holds; or an earlier
 * prepared reference, which the path extends, read at `span`.
 */
export type PreparationRoot =
  | {
      readonly owner: RootOwner;
      readonly key: string | number;
      readonly name: string;
      readonly value: NativeValue;
    }
  | { readonly captured: NativeValue }
  | { readonly reference: PendingReference; readonly span: SourceSpan };

/**
 * A reference at the start of its path: a value's root is a copy, and an earlier reference, which a call may have
 * changed the values of since its path ended, is walked again from its start (`resolveAgain`). Its steps follow
 * (`prepareStep`, `prepareAgain`,
 * `prepareIndex`), then `finishReference`. Only a step of an earlier reference can be `missing`.
 */
export function startReference<M extends undefined>(
  state: ReferenceState,
  root: PreparationRoot,
  missing: Missing<M>,
  read: PropertyRead = propertyValue,
): PendingReference | M {
  if ("captured" in root) {
    const value = copyNativeValue(root.captured);
    return reached({ ...detachedAt(value), preparing: { value } }, state.globals);
  }
  if ("reference" in root) {
    const earlier = root.reference;
    const reference: PendingReference = {
      owner: earlier.owner,
      key: earlier.key,
      name: earlier.name,
      path: [...earlier.path],
      capturedRoot: earlier.capturedRoot,
      detached: earlier.detached,
      speaker: earlier.speaker,
      preparing: null,
    };
    const value = resolveAgain(state, reference, root.span, missing, read);
    if (value === undefined) return value;
    reference.preparing = { value };
    return reference;
  }
  return reached(
    {
      owner: root.owner,
      key: root.key,
      name: root.name,
      path: [],
      capturedRoot: undefined,
      detached: false,
      speaker: null,
      preparing: { value: root.value },
    },
    state.globals,
  );
}

/**
 * `reference`, which has just reached the value it is preparing, held from that value when it is a speaker: a path
 * that reaches a speaker goes on from it. A speaker's own global (`globals`), never rebound, needs no such hold.
 */
function reached(reference: PendingReference, globals: Map<string, NativeValue>): PendingReference {
  hold(reference, preparation(reference).value, reference.path.length, globals);
  return reference;
}

/** `reference` held from `value`, reached after `depth` of its steps, when it is a speaker but its root's own global. */
function hold(
  reference: PendingReference,
  value: NativeValue,
  depth: number,
  globals: Map<string, NativeValue>,
): void {
  if (!isSpeakerReference(value)) return;
  const own = depth === 0 && reference.owner === globals && reference.key === value.identifier;
  if (!own) reference.speaker = { name: value.identifier, depth };
}

/**
 * The property step `name` of `reference`, at `span` (`at`, its place), its receiver named `object`: a list's `first`,
 * `last` or `random` becomes an index step, a set's a copy of the member, which detaches the reference. Gives whether
 * the step was there, `missing` having decided what follows where it was not.
 */
export function prepareStep<M extends undefined>(
  state: ReferenceState,
  reference: PendingReference,
  name: string,
  object: string | null,
  span: SourceSpan,
  at: number,
  missing: Missing<M>,
  read: PropertyRead = propertyValue,
): boolean {
  const preparing = preparation(reference);
  const value = preparing.value;
  const element = listProperty(name)?.gives === "element" ? name : undefined;
  if ((Array.isArray(value) || value instanceof NativeSet) && element !== undefined) {
    const kind = Array.isArray(value) ? "list" : "set";
    const length = Array.isArray(value) ? value.length : value.size;
    if (length === 0) {
      // EVIDENCE: invariant: the properties that give an element are the names of `ElementProperty`.
      const property = element as ElementProperty;
      missing(() => emptyCollection(property, kind, object, span));
      return false;
    }
    const select = memberAt(value);
    const index =
      element === "first"
        ? 0
        : isDrawnProperty(element)
          ? state.pick(length, at, value, select, element)
          : length - 1;
    if (value instanceof NativeSet) {
      // A set member is read as a copy: changing it must not change the set or its uniqueness.
      const member = copyNativeValue(select(index));
      Object.assign(reference, detachedAt(member));
      preparing.value = member;
    } else {
      reference.path.push({ kind: "index", index });
      preparing.value = select(index);
    }
    reached(reference, state.globals);
    return true;
  }
  if (element !== undefined) validateDrawReceiver(value, element, span);
  const next = read(state, value, name, { label: object }, span, NO_PICK, missing);
  if (next === undefined) return false;
  if (detachesPropertyStep(value)) Object.assign(reference, detachedAt(next));
  else reference.path.push({ kind: "property", name });
  preparing.value = next;
  reached(reference, state.globals);
  return true;
}

/**
 * `reference`'s path so far walked again (`resolveAgain`), at `span`, as the value its next step goes on from: after
 * a key that may have changed a value, the step is resolved in the values as they are then (V30 §5). Gives, as
 * `prepareStep`, whether the path is still there.
 */
export function prepareAgain<M extends undefined>(
  state: WalkState,
  reference: PendingReference,
  span: SourceSpan,
  missing: Missing<M>,
): boolean {
  const preparing = preparation(reference);
  const value = resolveAgain(state, reference, span, missing);
  if (value === undefined) return false;
  preparing.value = value;
  return true;
}

/**
 * The index step of `reference` at `key`, its receiver checked now, after its key (`checkIndexable`), its failures named
 * by `step`. Gives, as `prepareStep`, whether the element was there.
 */
export function prepareIndex<M extends undefined>(
  state: ReferenceState,
  reference: PendingReference,
  key: NativeValue,
  step: IndexContext,
  missing: Missing<M>,
): boolean {
  const preparing = preparation(reference);
  const value = preparing.value;
  checkIndexable(value, step.owner, step.span);
  if (value instanceof NativeDict) {
    const text =
      typeof key === "string" ? key : dictKeyValue(toCanonical(key), step.key, step.indexSpan);
    const entry = value.entries.get(text);
    if (entry === undefined) {
      missing(() => missingKeyValue(text, step.owner, step.key, step.span), text, value.entries);
      return false;
    }
    reference.path.push({ kind: "key", key: text });
    preparing.value = entry;
    reached(reference, state.globals);
    return true;
  }
  if (!Array.isArray(value))
    throw new Error("checkIndexable passed a value that is no list or dict.");
  const index = listPositionValue(
    value.length,
    typeof key === "number" ? key : toCanonical(key),
    "read",
    step,
    step.indexSpan,
    missing,
  );
  if (index === undefined) return false;
  reference.path.push({ kind: "index", index });
  preparing.value = value[index]!;
  reached(reference, state.globals);
  return true;
}

/** The end of `reference`'s path: from here on nothing changes it until it is used. */
export function finishReference(reference: PendingReference): void {
  preparation(reference);
  reference.preparing = null;
}

function preparation(reference: PendingReference): { value: NativeValue } {
  if (reference.preparing === null)
    throw new Error("Generated code prepared a step of a reference whose path had ended.");
  return reference.preparing;
}

/** The fields of a reference that keeps `value`, a copy no variable holds, and no path. */
function detachedAt(value: NativeValue): Omit<PendingReference, "preparing"> {
  return {
    owner: null,
    key: null,
    name: null,
    path: [],
    capturedRoot: value,
    detached: true,
    speaker: null,
  };
}

/**
 * How the source spells a prepared reference's receiver: its root's name and its property steps; `null` once an index
 * or a dict key is on its path, or without a root name (as for a copy).
 */
export function referenceLabel(reference: PendingReference): string | null {
  const names: string[] = [];
  for (const step of reference.path) {
    if (step.kind !== "property") return null;
    names.push(step.name);
  }
  return reference.name === null ? null : [reference.name, ...names].join(".");
}

/** Whether `value` is a speaker reference: a frozen leaf whose properties are the session's state. */
export function isSpeakerReference(value: NativeValue): value is SpeakerReference {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "speakerReference"
  );
}
