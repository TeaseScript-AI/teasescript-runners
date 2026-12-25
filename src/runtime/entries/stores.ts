import { previewCanonical } from "../chain/variable-previews.js";
import type { EntryTrace } from "../chain/trace-hooks.js";
import { DICT_ACCESS } from "../../dict-operations.js";
import type { ConstantWrite } from "../../constant-rules.js";
import { hasAssignableProperties, handleKindOf } from "../../handle-members.js";
import { PLAYER, SPEAKER_FIELD_DOMAINS } from "../../speaker-terms.js";
import type { CallCheckPlan, PlanSourceLocation, TypeCheckPlan } from "../../plan/model.js";
import { checkIndexTarget, type IndexStoreContext } from "../native/operations/access.js";
import { refuseConstantWrite } from "../native/operations/constant-writes.js";
import { noValueYet, undeclaredName } from "../expression-rules/bindings.js";
import {
  type BindingsRecord,
  finishReference,
  isSpeakerReference,
  type PendingReference,
  prepareAgain,
  prepareIndex,
  prepareStep,
  type PreparationRoot,
  observedRead,
  passedValue,
  type PropertyRead,
  type ReferenceState,
  referenceLabel,
  resolveAgain,
  resolvePendingReference,
  SlotRoot,
  startReference,
} from "../native/operations/prepared-references.js";
import { toCanonical } from "../native/values/codec.js";
import { copyNativeValue } from "../native/values/copy.js";
import {
  isNativeComposite,
  NativeDict,
  NativeObject,
  type NativeValue,
} from "../native/values/native-value.js";
import { missingObjectProperty, noAssignablePropertiesValue } from "../values/access-rules.js";
import { collectionTooLong, MAX_COLLECTION_LENGTH } from "../values/collection-size.js";
import { listHasPosition } from "../values/collection-operations.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import { warn } from "./calls.js";
import { isCameraViewValue } from "./captures.js";
import { isMediaHandleValue, storeMedia } from "./media.js";
import { isMessageHandleValue, storeMessage } from "./messages.js";
import { isTimerHandleValue, storeTimer } from "./timers.js";
import { RoundRecorder } from "../operations/timer-lifecycle.js";
import { append, atPlace, draw } from "./support.js";
import { writeCameraProperty } from "../expression-rules/handles.js";
import { referencedSpeaker, setSpeakerProperty } from "../native/operations/speakers.js";
import { type OperandFacts, propertyReads } from "./values.js";
import { createScopeRecord, type ScopeRecord } from "../snapshot/save-records.js";
import { holdNameList } from "../expression-rules/held-name-lists.js";
import { checkAddedToNativeList } from "../native/operations/speakers.js";
import { checkValue } from "./checks.js";

/**
 * The entries of a store over native values, failing at `P`'s span unless a member says otherwise. A pending
 * reference is used where its path leads when the store runs (V30 §5, "A path is resolved
 * once and used where it leads"), and a store's failure names its receiver by the reference (`referenceLabel`).
 */
export interface StoreEntries {
  /**
   * How many prepared references the session holds, each from its root call to its release, through stops and calls:
   * at `YIELD` and `CALL` a frame keeps each in a reference slot, and a restore or a fork gives it handles on the
   * restored or copied owners; `exit` and a fault drop them all.
   */
  readonly pending: number;
  /**
   * A reference rooted at the variable `K.name` of `record`: a top-level variable (its activation's field) or a variable
   * a block shares (its scope record's field); before its `let` ran, `TSR070`, never a global of that name (V30 §29).
   */
  prepareField(
    constant: PrepareConstant & { readonly name: string },
    place: PlaceId,
    record: BindingsRecord,
  ): PendingReference;
  /**
   * long-comment -- The slot root's ruling, the caller's precondition and what it gives the handles, is this entry's.
   * A reference rooted at slot `K.slot`'s variable `K.name`, `value` itself its live root in a `SlotRoot`, in place of
   * a live binding's lookup. The caller's precondition: only its own activation writes that variable, never a store
   * through a reference, and never before the last read of a reference rooted at it; the instruction that reads it
   * last may write it afterwards, before `release` (`v = v[f()]`). Each call's root is its own, shared by its
   * `prepareFrom` extensions. A slot's store gives no notice; a join is `appendSlot`'s.
   */
  prepareSlot(
    constant: PrepareConstant & { readonly slot: number; readonly name: string },
    place: PlaceId,
    value: NativeValue,
  ): PendingReference;
  /** A reference rooted at the global `K.name`; `TSR006` when the session lacks it. */
  prepareGlobal(
    constant: PrepareConstant & { readonly name: string },
    place: PlaceId,
  ): PendingReference;
  /**
   * A reference to a copy of `value` (`copyNativeValue`), detached, which no variable holds; a speaker reference or a
   * session's handle in the copy still names the shared speaker or record, which a change through it reaches.
   */
  prepareValue(constant: PrepareConstant, place: PlaceId, value: NativeValue): PendingReference;
  /**
   * A reference that extends `earlier` as it leads now, walked at `P` as `referenceValue` reads it but keeping the last
   * speaker the walk crosses as its start (`resolveAgain`), its root, path and speaker copied and its copy shared; its
   * failures where `earlier` leads nowhere are `referenceValue`'s. An `earlier` whose path has not ended is a defect.
   */
  prepareFrom(
    constant: PrepareConstant,
    place: PlaceId,
    earlier: PendingReference,
  ): PendingReference;
  /**
   * The property step `K.name` of `target`'s path (`prepareStep`): on the value the path has reached, a list's `first`,
   * `last` or `random` (drawn here) an index step; a set's a copy of the member and a message handle's text, both
   * detached; else the property, a speaker's or a handle's as the `property` entry reads it. An empty list's or set's
   * element and the property rules fail at `P`.
   */
  prepareProperty(constant: PropertyStep, place: PlaceId, target: PendingReference): void;
  /**
   * A place kept in the emitted order, before an index step's key is evaluated, that checks nothing of the receiver:
   * it is checked when its key has been evaluated (V30 §5), by `prepareIndex`.
   */
  prepareReceiver(constant: IndexStep, place: PlaceId, target: PendingReference): void;
  /**
   * `target`'s path so far walked again at `P` as `prepareFrom` walks `earlier` (`prepareAgain`): after a key that may
   * have changed a value, the next step goes on from what the path leads to then; its failures are `referenceValue`'s.
   */
  prepareAgain(
    constant: Readonly<Record<string, never>>,
    place: PlaceId,
    target: PendingReference,
  ): void;
  /**
   * The index step at `key` of `target`'s path (`prepareIndex`), going on from the list's element or the dict's value
   * itself: a receiver that is neither `TSR004` for a set and `TSR008` for another, at `P`; a list's position, no whole
   * number or out of range failing at `K.index.place`, or a dict's key, one that is no dict key failing there and a
   * missing one at `P`. Each call builds its labels' object, as `storeIndex` and an index target's `validateTarget` do.
   */
  prepareIndex(
    constant: IndexStep,
    place: PlaceId,
    target: PendingReference,
    key: NativeValue,
  ): void;
  /**
   * Ends `target`'s registration, where the plan clears its temporary; one the session does not hold is a defect. At a
   * return or `GOTO` the driver releases the departing frame's handles, slotted or not, and those of the frames the
   * transfer removes or resets (`../chain/README.md`, "The driver", which says what else is a defect).
   */
  release(target: PendingReference): void;
  /**
   * A new empty record of the variables blocks share, branded as `ScopeRecord`: generated code opens a scope block's at
   * its `enterScope` and a loop round's once the round is admitted (`../chain/README.md`, "Shared variables"). It needs
   * no constant or place and never fails.
   */
  scope(): ScopeRecord;
  /**
   * The value itself `target` leads to now, as a use of a prepared reference reads it
   * (`resolvePendingReference`): from the last speaker its path reached, else its root, else its copy. At `P` it fails
   * as `stalePathStepFault` says, with `TSR053`, or as a replayed property step's read (`propertyValue`). A `target`
   * whose path has not ended is a defect, as at every use below.
   */
  referenceValue(
    constant: Readonly<Record<string, never>>,
    place: PlaceId,
    target: PendingReference,
  ): NativeValue;
  /**
   * Checks by `K.check` the value `K.back` steps before the end of `target`'s path so far, as the path leads now, for
   * `kind`, the frame's kind of call where the check has several; nothing where no walk reads that value again
   * (`passedValue`). It is no read of the script's, so the value trace holds none.
   */
  checkPath(
    constant: { readonly back: number; readonly check: TypeCheckPlan | CallCheckPlan },
    place: PlaceId,
    target: PendingReference,
    kind?: number,
  ): void;
  /**
   * A store's target, checked before the value is evaluated: what `target` leads to now, walked at `K.object` as
   * `prepareAgain` walks it, then a property target's object, speaker or handle with assignable properties (`TSR003` at
   * `P`), or an index target's receiver a list or dict (`checkIndexTarget`: `TSR004`, `TSR005` at `P`), then its
   * position to assign or dict key `key`, whose failures are at `K.index.place`.
   */
  validateTarget(
    constant: PropertyTarget | IndexTarget,
    place: PlaceId,
    target: PendingReference,
    key?: NativeValue,
  ): void;
  /**
   * What `target` leads to now, read at `K.object`; with `K.constantWrite` its check (`refuseConstantWrite`, at `P`),
   * then with `K.requireExisting` an object without the property `TSR017`; then a copy of `value` in an object's
   * property, else by the receiver's rule (`setSpeakerProperty`, `storeMessage`, `writeCameraProperty`, `storeTimer`,
   * `storeMedia`); a handle that takes no store is a defect, any other value `TSR003`.
   */
  storeProperty(
    constant: PropertyTarget,
    place: PlaceId,
    target: PendingReference,
    value: NativeValue,
  ): void;
  /**
   * What `target` leads to now, read at `K.object`, `K.constantWrite` as in `storeProperty`, then `key` as
   * `validateTarget` checks it, and a dict's new key past the size limit (`TSR088`); then a copy of `value` there, a
   * new dict key last.
   */
  storeIndex(
    constant: IndexTarget,
    place: PlaceId,
    target: PendingReference,
    key: NativeValue,
    value: NativeValue,
  ): void;
  /** `left + right` joined in place into the list the record field `K.name` holds now (`AppendFacts`). */
  appendField(
    constant: AppendFacts & { readonly name: string },
    place: PlaceId,
    record: BindingsRecord,
    left: NativeValue,
    right: NativeValue,
  ): boolean;
  /**
   * `left + right` joined in place into the list in slot `K.slot` (`AppendFacts`). The caller's
   * precondition: `left` is the list itself the slot holds, not a copy, and nothing changed it in place since it was
   * read.
   */
  appendSlot(
    constant: AppendFacts & { readonly slot: number },
    place: PlaceId,
    left: NativeValue,
    right: NativeValue,
  ): boolean;
  /**
   * `left + right` joined in place into the list at the property `K.property` of what `target` leads to, read at
   * `K.object` after the right side as a store reads it: an object's property or a speaker's own; else `false`.
   */
  appendProperty(
    constant: AppendFacts & { readonly property: string; readonly object: PlaceId },
    place: PlaceId,
    target: PendingReference,
    left: NativeValue,
    right: NativeValue,
  ): boolean;
  /**
   * `left + right` joined in place into the list at `selector` of what `target` leads to, read at `K.object` after the
   * right side as a store reads it: by the receiver's kind a list's element or a dict's value; else `false`.
   */
  appendIndex(
    constant: AppendFacts & { readonly index: OperandFacts; readonly object: PlaceId },
    place: PlaceId,
    target: PendingReference,
    selector: NativeValue,
    left: NativeValue,
    right: NativeValue,
  ): boolean;
}

/**
 * Every call that prepares a reference: `keepsRoot`, which this runtime no longer reads (a path keeps no copy of its
 * root), and whether this call is the path's last, which ends it. The caller uses, extends or stores through a
 * reference only once its path ended; a step after its last is a defect.
 */
export interface PrepareConstant {
  readonly keepsRoot: boolean;
  readonly last: boolean;
}

/**
 * How a step's failures name its receiver: as `planLabel` spells its object, or, where its object is the earlier
 * reference `prepareFrom` extends, by that reference as it stands (`"reference"`).
 */
export type StepReceiver = Pick<OperandFacts, "label"> | "reference";

/** A property step: its property and receiver. `P` is the place of its property expression. */
export interface PropertyStep {
  readonly name: string;
  readonly object: StepReceiver;
  readonly last: boolean;
}

/**
 * An index step: its receiver and index's facts, `K.index.place` its key's own place. The caller calls
 * `prepareReceiver` before the key is evaluated and `prepareIndex` after, `prepareAgain` before it after a key that may
 * change a value, each at the access's `P`, the whole `d[k]`; the first step of a `prepareFrom` whose key runs before
 * it has neither `prepareReceiver` nor `prepareAgain`.
 */
export interface IndexStep {
  readonly object: StepReceiver;
  readonly index: OperandFacts;
  readonly last: boolean;
}

/** A property store's target: the property, the place of its prepared object, and whether the property must exist. */
export interface PropertyTarget {
  readonly property: string;
  readonly object: PlaceId;
  readonly requireExisting: boolean;
  /** `AssignInstruction.constantWrite`, where the plan has one. */
  readonly constantWrite?: ConstantWrite;
}

/** An index store's target: its index's facts and the place of its prepared object. */
export interface IndexTarget {
  readonly index: OperandFacts;
  readonly object: PlaceId;
  /** As `PropertyTarget`'s. */
  readonly constantWrite?: ConstantWrite;
}

/**
 * A join in place's type check of `right`'s view, if any; it gives the values the fallback would give. An
 * append entry gives `false` while traced, before any lookup or resolution, changing nothing; else it is `append`'s.
 * Where an append gives `false`, the caller joins `left` and `right` with `binary`, checks and stores the join.
 */
export interface AppendFacts {
  readonly typeCheck: TypeCheckPlan | null;
}

export function storeEntries<S extends EntryState<S>>(
  state: SessionState<S>,
): Omit<StoreEntries, "pending"> {
  // The timer arm's recorder of the round its `remaining = 0` ends (#3027 step 7): its own row, once per session.
  const expireTimer = RoundRecorder.of(
    "storeProperty.timerExpiry",
    () => state.trace?.draws() ?? null,
    () => state.randomControl,
  );
  const references: ReferenceState = {
    globals: state.globals,
    speakers: state.speakers,
    heldNameLists: state.heldNameLists,
    // A getter: a say's or a declaration's stage is the state while it runs.
    get snapshot() {
      return state.snapshot;
    },
    pick: (count, at, candidates, select) =>
      draw(state, count, "random", at, candidates, (index) => previewCanonical(select(index))),
    handleProperty: propertyReads(state).handleProperty,
  };
  /** A traced walk's property step: its read of a speaker's or a handle's property recorded first (#4738). */
  const tracedRead = (trace: EntryTrace): PropertyRead =>
    observedRead((value, name) => trace.propertyRead(value, name, state.speakers));
  /**
   * A traced `walk` of `target`'s stored path, as a use of a prepared reference reads it (#4738): a handed
   * reference's variable (`takeReference`) before its walk where it is a method call's receiver and after it otherwise,
   * and the properties the walk steps through. A handle used where its path was prepared, or walked again after the
   * statement's own key, records no read of its own (#4836).
   */
  const walked = <V>(
    trace: EntryTrace,
    target: PendingReference,
    walk: (read?: PropertyRead) => V,
  ): V => {
    const handoff = trace.handoffOf(target);
    if (handoff === "receiver") trace.takeReference(target);
    const value = walk(handoff === null ? undefined : tracedRead(trace));
    trace.takeReference(target);
    return value;
  };
  const resolve = (target: PendingReference, object: PlaceId) => {
    if (target.preparing !== null)
      throw new Error("Generated code used a prepared reference before its path ended.");
    const trace = state.trace;
    return trace === null
      ? resolvePendingReference(references, target, state.span(object))
      : walked(trace, target, (read) =>
          resolvePendingReference(references, target, state.span(object), read),
        );
  };
  /**
   * A reference started from `root`, registered, and ended at `place` when its path has no steps; an earlier
   * reference's walk again reads its property steps by `read`.
   */
  const start = (
    { last }: PrepareConstant,
    place: PlaceId,
    root: () => PreparationRoot,
    read?: PropertyRead,
  ): PendingReference =>
    atPlace(state, place, () => {
      const reference = startReference(references, root(), read);
      state.references.push(reference);
      if (last) {
        state.trace?.referenceReached(reference, reference.preparing!.value);
        finishReference(reference);
      }
      return reference;
    });
  /** `work`, a step of `target`'s path at `place`, which ends the path when `last` says it is its last. */
  const step = (last: boolean, place: PlaceId, target: PendingReference, work: () => void) =>
    atPlace(state, place, () => {
      work();
      if (last) {
        state.trace?.referenceReached(target, target.preparing!.value);
        finishReference(target);
      }
    });
  const receiver = (object: StepReceiver, target: PendingReference) =>
    object === "reference" ? referenceLabel(target) : object.label;
  const storeSpeakerProperty = (
    reference: Extract<NativeValue, { readonly kind: "speakerReference" }>,
    name: string,
    value: NativeValue,
    span: PlanSourceLocation,
  ): void => setSpeakerProperty(referencedSpeaker(references, reference, span), name, value, span);
  /** The root of a reference at the global `name`; a name the host did not supply is `TSR006`. */
  const globalRoot = (name: string, place: PlaceId): PreparationRoot => {
    const value = state.globals.get(name);
    if (value === undefined) throw undeclaredName(name, state.span(place));
    return { owner: state.globals, key: name, name, value };
  };
  return {
    prepareField: (constant, place, record) => {
      const reference = start(constant, place, () => {
        const value = record.bindings.get(constant.name);
        if (value !== undefined)
          return { owner: record, key: constant.name, name: constant.name, value };
        throw noValueYet(constant.name, state.span(place));
      });
      // The read of the variable it starts from, the field's (#3027 step 7); before its `let` ran, `TSR070` (V30 §29).
      state.trace?.referenceRoot(reference);
      return reference;
    },
    prepareSlot: (constant, place, value) =>
      start(constant, place, () => ({
        owner: new SlotRoot(value),
        key: constant.slot,
        name: constant.name,
        value,
      })),
    prepareGlobal: (constant, place) => {
      const reference = start(constant, place, () => globalRoot(constant.name, place));
      state.trace?.referenceRoot(reference);
      return reference;
    },
    prepareValue: (constant, place, value) => start(constant, place, () => ({ captured: value })),
    prepareFrom: (constant, place, earlier) => {
      // Handed over, the earlier reference's own read, then its walk's (#4738); a deferred one's read was taken
      // before its key, and its walk again after the key records no read (#4836).
      const trace = state.trace;
      const read =
        trace !== null && trace.handoffOf(earlier) !== null ? tracedRead(trace) : undefined;
      return start(
        constant,
        place,
        () => {
          if (earlier.preparing !== null)
            throw new Error("Generated code extended a prepared reference before its path ended.");
          trace?.takeReference(earlier);
          return { reference: earlier, span: state.span(place) };
        },
        read,
      );
    },
    prepareProperty: ({ name, object, last }, place, target) =>
      step(last, place, target, () =>
        prepareStep(
          references,
          target,
          name,
          receiver(object, target),
          state.span(place),
          place,
          state.trace === null ? undefined : tracedRead(state.trace),
        ),
      ),
    prepareReceiver: (_constant, place) => atPlace(state, place, () => {}),
    prepareAgain: (_constant, place, target) =>
      // A walk again after the statement's own key records no read (#4836).
      atPlace(state, place, () => prepareAgain(references, target, state.span(place))),
    prepareIndex: ({ object, index, last }, place, target, key) =>
      step(last, place, target, () =>
        prepareIndex(references, target, key, {
          owner: receiver(object, target),
          index: index.label,
          key: index.name,
          indexSpan: state.span(index.place),
          span: state.span(place),
        }),
      ),
    scope: () => createScopeRecord(),
    release: (target) => {
      const pending = state.references;
      const at = pending.lastIndexOf(target);
      if (at < 0)
        throw new Error("Generated code released a prepared reference the session does not hold.");
      for (let index = at + 1; index < pending.length; index += 1)
        pending[index - 1] = pending[index]!;
      pending.pop();
    },
    referenceValue: (_constant, place, target) =>
      atPlace(state, place, () => resolve(target, place)),
    checkPath: ({ back, check }, place, target, kind) =>
      atPlace(state, place, () => {
        const span = state.span(place);
        const value = passedValue(references, target, back, span);
        if (value !== undefined) checkValue(check, span, kind, value);
      }),
    validateTarget: (constant, place, target, key) =>
      atPlace(state, place, () => {
        if (target.preparing !== null)
          throw new Error("Generated code used a prepared reference before its path ended.");
        const trace = state.trace;
        const object =
          trace === null
            ? resolveAgain(references, target, state.span(constant.object))
            : walked(trace, target, (read) =>
                resolveAgain(references, target, state.span(constant.object), read),
              );
        if ("property" in constant) {
          if (!(object instanceof NativeObject) && !isSpeakerReference(object)) {
            const handle = isNativeComposite(object) ? null : handleKindOf(toCanonical(object));
            if (handle === null || !hasAssignableProperties(handle))
              throw noAssignableProperties(target, object, state.span(place));
          }
          return;
        }
        checkIndexTarget(
          object,
          key ?? null,
          new IndexTargetContext(state, constant, place, target),
        );
      }),
    storeProperty: (constant, place, target, value) =>
      atPlace(state, place, () => {
        const { property, requireExisting, constantWrite } = constant;
        const object = resolve(target, constant.object);
        // both before anything changes, prepared references included
        if (constantWrite !== undefined)
          refuseConstantWrite(constantWrite, object, target, state.span(place));
        if (requireExisting && object instanceof NativeObject && !object.properties.has(property))
          throw missingObjectProperty(
            referenceLabel(target),
            property,
            [...object.properties.keys()],
            state.span(place),
          );
        // A speaker keeps its properties as the session's state, which every name for it reads.
        if (isSpeakerReference(object)) {
          // V30 §37: only `player` takes a property its declaration does not give
          if (requireExisting && !SPEAKER_FIELD_DOMAINS.has(property)) {
            const speaker = referencedSpeaker(references, object, state.span(place));
            if (speaker.identifier !== PLAYER && !speaker.properties.has(property))
              throw missingObjectProperty(
                referenceLabel(target),
                property,
                [...speaker.properties.keys()],
                state.span(place),
              );
          }
          storeSpeakerProperty(object, property, value, state.span(place));
          state.trace?.stateWritten(object, property, value, state.span(place), { property });
          return;
        }
        if (object instanceof NativeObject) {
          object.properties.set(property, copyNativeValue(value));
          state.trace?.storedThrough(place, target);
          return;
        }
        if (isMessageHandleValue(object)) {
          storeMessage(state, object, property, value, state.span(place), () =>
            referenceLabel(target),
          );
          return;
        }
        // The camera view keeps its placement as the session's state, which every handle to it reads.
        if (isCameraViewValue(object)) {
          writeCameraProperty(
            state.snapshot.cameraView,
            property,
            toCanonical(value),
            state.span(place),
            () => referenceLabel(target),
            (message) => warn(state, "TSW010", message, state.span(place)),
          );
          state.trace?.stateWritten(object, property, value, state.span(place), { property });
          return;
        }
        if (isTimerHandleValue(object)) {
          storeTimer(
            state,
            object,
            property,
            value,
            state.span(place),
            () => referenceLabel(target),
            expireTimer,
          );
          state.trace?.stateWritten(object, property, value, state.span(place), { property });
          return;
        }
        if (isMediaHandleValue(object)) {
          storeMedia(state, object, property, value, state.span(place), () =>
            referenceLabel(target),
          );
          state.trace?.stateWritten(object, property, value, state.span(place), { property });
          return;
        }
        // A permanent button has no assignable property, as no other value here has (`TSR003`).
        throw noAssignableProperties(target, object, state.span(place));
      }),
    storeIndex: (constant, place, target, key, value) =>
      atPlace(state, place, () => {
        const object = resolve(target, constant.object);
        if (constant.constantWrite !== undefined)
          refuseConstantWrite(constant.constantWrite, object, target, state.span(place));
        const checked = checkIndexTarget(
          object,
          key,
          new IndexTargetContext(state, constant, place, target),
        );
        if (checked.kind === "dict") {
          // A new key is added at the end; an existing key keeps its position.
          if (
            checked.dict.entries.size >= MAX_COLLECTION_LENGTH &&
            !checked.dict.entries.has(checked.key)
          )
            throw collectionTooLong(
              "dict",
              DICT_ACCESS.store.grows,
              state.span(place),
              checked.dict.entries.size + 1,
            );
          checked.dict.entries.set(checked.key, copyNativeValue(value));
          state.trace?.storedThrough(place, target);
          return;
        }
        checkAddedToNativeList(state, checked.list, [value], state.span(place), false);
        checked.list[checked.index] = copyNativeValue(value);
        state.trace?.storedThrough(place, target);
      }),
    appendField: (constant, place, record, left, right) =>
      atPlace(state, place, () => {
        if (state.traced) return false;
        return append(state, constant, place, record.bindings.get(constant.name), left, right);
      }),
    appendSlot: (constant, place, left, right) =>
      atPlace(state, place, () => {
        if (state.traced) return false;
        // `left` is the slot's value itself, which nothing writes while it is staged.
        return append(state, constant, place, left, left, right);
      }),
    appendProperty: (constant, place, target, left, right) =>
      atPlace(state, place, () => {
        if (state.traced) {
          state.trace?.dropReference(target);
          return false;
        }
        const object = resolve(target, constant.object);
        // A speaker's own list.
        if (isSpeakerReference(object)) {
          const speaker = referencedSpeaker(references, object, state.span(place));
          const held = speaker.properties.get(constant.property);
          if (Array.isArray(held))
            holdNameList(state.heldNameLists, held, speaker, constant.property);
          return append(state, constant, place, held, left, right);
        }
        if (!(object instanceof NativeObject)) return false;
        return append(
          state,
          constant,
          place,
          object.properties.get(constant.property),
          left,
          right,
        );
      }),
    appendIndex: (constant, place, target, selector, left, right) =>
      atPlace(state, place, () => {
        // Traced, the fallback stores through the reference handed over again; this one is dropped (#4738).
        if (state.traced) {
          state.trace?.dropReference(target);
          return false;
        }
        const held = elementAt(resolve(target, constant.object), selector);
        return append(state, constant, place, held, left, right);
      }),
  };
}

/** `TSR003` for a property store into `object`, which `target` leads to. */
function noAssignableProperties(
  target: PendingReference,
  object: NativeValue,
  span: PlanSourceLocation,
) {
  return noAssignablePropertiesValue(referenceLabel(target), toCanonical(object), span);
}

/**
 * An index store's labels and places: its receiver named by the prepared reference, read only for a failure; and the
 * trace's read of the index generated code hands raw (#3027 step 7).
 */
class IndexTargetContext implements IndexStoreContext {
  readonly #target: PendingReference;
  readonly #state: Pick<SessionState, "trace">;
  readonly #place: PlaceId;
  readonly index: string | null;
  readonly key: string | null;
  readonly indexSpan: PlanSourceLocation;
  readonly span: PlanSourceLocation;
  constructor(
    state: Pick<SessionState, "span" | "trace">,
    constant: IndexTarget,
    place: PlaceId,
    target: PendingReference,
  ) {
    this.#target = target;
    this.#state = state;
    this.#place = place;
    this.index = constant.index.label;
    this.key = constant.index.name;
    this.indexSpan = state.span(constant.index.place);
    this.span = state.span(place);
  }
  get owner(): string | null {
    return referenceLabel(this.#target);
  }
  read(key: NativeValue): void {
    this.#state.trace?.handed(this.#place, "index", key);
  }
}

/** The value at `selector` of a list or dict; `undefined` for any other receiver, or no such element or key. */
function elementAt(object: NativeValue, selector: NativeValue): NativeValue | undefined {
  if (object instanceof NativeDict)
    return typeof selector === "string" ? object.entries.get(selector) : undefined;
  if (Array.isArray(object))
    return typeof selector === "number" && listHasPosition(object.length, selector)
      ? object[selector]
      : undefined;
  return undefined;
}
