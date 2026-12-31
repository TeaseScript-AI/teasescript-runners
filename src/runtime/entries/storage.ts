import type { ResumePlace } from "../../plan/instruction-places.js";
import type { TypeCheckPlan, TypePlan } from "../../plan/model.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import type { GeneratedBuild } from "../chain/build.js";
import type { GeneratedState } from "../chain/chain.js";
import type { WaitingFamily } from "../chain/waiting-kinds.js";
import {
  acceptedLoadDefault,
  repairedLoad,
  storedForLoad,
} from "../expression-rules/storage-load.js";
import { storageKey, storageKeyPlace, storageKeyType } from "../host-data/script-storage.js";
import { storageSlots } from "../../storage-slots.js";
import { requestStorageWrite, storageWriteRequested } from "../statement-rules/storage-write.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { settleStorageWrite } from "../operations/storage-write-completion.js";
import { assertValueType, type StoreChecks } from "../values/value-types.js";
import { type DefaultPair, warn } from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entries of script storage, for a session of generated code that waits (`../chain/`): a `load` and its default's
 * check and repair, which give a value of their own (`../expression-rules/storage-load.ts`), and a `save` or `delete`
 * (`requestStorageWrite`), which waits at its await when storage is persistent. A key that cannot be one fails at
 * `K.key`'s span (`storageKey`).
 */
export interface StorageEntries {
  /**
   * A `load` of `key`: the key (`storageKey`); the stored value if it fits `K.type` (`K.repair`: by field), else
   * `TSW016` at `P`'s span where its default does not repair it, the value kept stored (`storedForLoad`). Gives a
   * native copy of it, or `null`; with `K.defaulted`, `[value, false]`, or `[record, true]` where the default is
   * needed, `record` the stored value a repair keeps, else `null`.
   */
  storageLoad(
    constant: StorageLoadConstant,
    place: PlaceId,
    key: NativeValue,
  ): NativeValue | DefaultPair;
  /**
   * An expression default `fallback` its load `K` was owed, at its place `P`: it fits `K.type` or is `null`
   * (`acceptedLoadDefault`, `TSR058` at `P`'s span, naming `key`); a new native value, the load's `record` repaired
   * from it, each `TSW016` at `K.load`'s span, or a copy of `fallback`. A `key` that is no text, or a `record` from a
   * load that repairs none, is a defect.
   */
  storageDefault(
    constant: StorageDefaultConstant,
    place: PlaceId,
    key: NativeValue,
    record: NativeValue,
    fallback: NativeValue,
  ): NativeValue;
  /**
   * The value of a default that runs instructions, `K` the last `storeTemporary`'s check and repair and `P` its value's
   * place: `fallback`, a canonical copy, checked by `K.typeCheck` when present (`assertValueType`) at `P`'s span; then
   * a new native value, with `K.repair` the repaired value when the default can repair it (`record`, the one its load
   * of `K.key` gave), each `TSW016` at `K.load`'s span (`acceptedLoadDefault`), else a copy of `fallback`.
   */
  storageLoadedDefault(
    constant: LoadedDefaultConstant,
    place: PlaceId,
    record: NativeValue,
    fallback: NativeValue,
  ): NativeValue;
  /**
   * long-comment -- A storage write's defects, checks in their order and two outcomes are this entry's alone.
   * A `save` of `value` or a `delete` (`value` `null`) under `key`, by `requestStorageWrite`. Defects first: a
   * `K.resume` that is not `P`'s own await, `2i + 1` of `P`'s instruction `i` (condition 2 of `README.md`'s `P`), and
   * a delete given a `value` other than `null`. Then the key; a value a save cannot keep,
   * `TSV043` at `P`'s instruction's span; the value against the type its key stores, `TSR058` at `K.value`'s span.
   * Session-local storage then changes at once; persistent storage gets a write, owned by `state.execution.requestOwner`
   * for `K.resume`'s await, frozen in a snapshot's key order as the foreground action, the status `"waiting"`, and an
   * `actionRequested` event with a copy, its request's checks and event at `P`'s instruction's span. `value` is the
   * value it had before `key` was evaluated (V30 §5), which `storageWriteCode` copies where the key could change it.
   */
  storageWrite(
    constant: StorageWriteConstant,
    place: PlaceId,
    value: NativeValue,
    key: NativeValue,
  ): void;
}

/** A `load`'s constant: its key's place, the type it reads and whether it repairs by it, and whether it has a default. */
export interface StorageLoadConstant {
  readonly key: PlaceId;
  readonly type: TypePlan | null;
  readonly repair?: true;
  readonly defaulted?: true;
}

/** A `load`'s constant where its expression default is accepted: with the load's place, where its `TSW016` stands. */
export interface StorageDefaultConstant extends StorageLoadConstant {
  readonly load: PlaceId;
}

/**
 * The last `storeTemporary` of a load's default that runs instructions: its check, and with the type it repairs by, the
 * load's key and place, where its `TSW016` stands.
 */
export type LoadedDefaultConstant = { readonly typeCheck?: TypeCheckPlan } & (
  | { readonly repair?: undefined }
  | { readonly repair: TypePlan; readonly key: string; readonly load: PlaceId }
);

/** A `save`'s or `delete`'s constant: its key's place, its value's (`null` for `delete`), and its await `2i + 1`. */
export interface StorageWriteConstant {
  readonly key: PlaceId;
  readonly value: PlaceId | null;
  readonly resume: ResumePlace;
}

/**
 * Whether the load at `place` is a lowered default's probe: the value of a `storeTemporary` with `defaultTemporary`,
 * which runs the load without its default (`StoreTemporaryInstruction`); its miss is recorded there.
 */
function loadProbe(
  build: Pick<GeneratedBuild<unknown>, "facts" | "places">,
  place: PlaceId,
): boolean {
  const site = build.places[place];
  const instruction = site === undefined ? undefined : build.facts.sites[site.instruction];
  const probe = instruction !== undefined && "probe" in instruction ? instruction.probe : null;
  return probe === place;
}

/**
 * The checks a rescued load of `key` has to pass (`repairedLoad`): a `save`'s under the key, and those of the
 * instruction that stores the result as it is. That is the one of `place`, the load's, or with `ran` the one after
 * `place`'s, the last step of this load's own default. No other use of the result is checked here.
 */
function rescuedStores(
  build: Pick<GeneratedBuild<unknown>, "facts" | "places">,
  key: string,
  place: PlaceId,
  ran: boolean,
): readonly StoreChecks[] {
  const stores: StoreChecks[] = [];
  const type = storageKeyType(build.facts, key);
  if (type !== undefined) stores.push({ typeCheck: { type, place: storageKeyPlace(key) } });
  const site = build.places[place]!;
  const at = build.facts.sites[site.instruction]!;
  let checks = null;
  if (ran) checks = "checks" in at ? at.checks : null;
  else if ("loaded" in at && at.loaded?.load === place) checks = at.loaded.checks;
  if (checks !== null) {
    const { typeCheck, partChecks } = checks;
    stores.push({
      ...(typeCheck === null ? {} : { typeCheck }),
      ...(partChecks === null ? {} : { partChecks }),
    });
  }
  return stores;
}

/** The storage entries of the session `state` is: `build` gives its facts' storage types and its table's places. */
function storageEntries(
  state: SessionState<GeneratedState>,
  build: Pick<GeneratedBuild<unknown>, "facts" | "places">,
): StorageEntries {
  return {
    storageLoad: (constant, place, key) =>
      atPlace(state, place, () => {
        const { keys } = build.facts;
        const read = storageKey(toCanonical(key), "load", state.span(constant.key), keys);
        const { text } = read;
        const stored = storedForLoad(
          state.snapshot,
          read,
          constant.type,
          constant.repair === true,
          (message) => warn(state, "TSW016", message, state.span(place)),
        );
        if (!stored.fits && stored.missing)
          state.missing?.(place, text, {
            keys: () =>
              state.snapshot.scriptStorage.flatMap((entry) => {
                const slots = storageSlots(keys);
                const name = slots.nameOf(entry.key);
                // (only a name that a load finds the value by)
                return name === undefined || slots.idInText(name) !== null ? [] : [name];
              }),
          });
        // The load record, which replaces the load frame's causes (#3027 step 7): found, missing with no default,
        // or missing at a lowered default's probe, with the record the default repairs; a missing key with an inline
        // default is recorded by `storageDefault`.
        if (stored.fits) state.trace?.load(place, text, true, false, stored.value);
        else if (constant.defaulted !== true) state.trace?.load(place, text, false, false, null);
        else if (state.trace !== null && loadProbe(build, place))
          state.trace.load(place, text, false, false, stored.record);
        else state.trace?.loadOwed(place, text);
        if (constant.defaulted !== true) return stored.fits ? fromCanonical(stored.value) : null;
        // With a default that runs instructions, the caller holds this pair in its slots and, only `if (owed)`, runs the
        // default's instructions, through any stop, and passes its record to `storageLoadedDefault`.
        return stored.fits
          ? [fromCanonical(stored.value), false]
          : [fromCanonical(stored.record), true];
      }),
    storageDefault: (constant, place, key, record, fallback) =>
      atPlace(state, place, () => {
        const text = toCanonical(key);
        if (typeof text !== "string")
          throw new Error("A load's default takes the text key its load read.");
        if (record !== null && constant.repair !== true)
          throw new Error("A load that repairs no record gives its default none.");
        const accepted = acceptedLoadDefault(
          text,
          constant.type,
          record === null ? null : toCanonical(record),
          toCanonical(fallback),
          state.span(place),
          (message) => warn(state, "TSW016", message, state.span(constant.load)),
          () => rescuedStores(build, text, constant.load, false),
          state.startValue,
        );
        // The load frame held its key's and its default's causes; its record replaces them.
        state.trace?.loadDefault(text, accepted);
        return fromCanonical(accepted);
      }),
    storageLoadedDefault: (constant, place, record, fallback) =>
      atPlace(state, place, () => {
        const value = toCanonical(fallback);
        if (constant.typeCheck !== undefined)
          assertValueType(value, constant.typeCheck, state.span(place));
        // `record` is the load's: the caller holds the load's pair in its slots through a stop in the default, and
        // writes what this gives into the load's value slot.
        if (constant.repair === undefined || record === null) return fromCanonical(value);
        const { key, load } = constant;
        return fromCanonical(
          repairedLoad(
            key,
            constant.repair,
            toCanonical(record),
            value,
            (message) => warn(state, "TSW016", message, state.span(load)),
            () => rescuedStores(build, key, place, true),
          ),
        );
      }),
    storageWrite: (constant, place, value, key) =>
      atPlace(state, place, () => {
        state.ownAwait(place, constant.resume);
        if (constant.value === null && value !== null) throw new Error("A delete takes no value.");
        const snapshot = state.snapshot;
        const span = state.instructionSpan(place);
        const stored = toCanonical(value);
        const { key: text, write } = requestStorageWrite(
          snapshot,
          build.facts,
          stored,
          toCanonical(key),
          {
            key: state.span(constant.key),
            value: constant.value === null ? null : state.span(constant.value),
            instruction: span,
          },
          () => state.execution.requestOwner(snapshot, awaitResumePlace(constant.resume)),
          () => state.execution.parkedActions(snapshot),
        );
        // Its record now, or when the host acknowledges a persistent write (#3027 step 7).
        if (write === null) {
          state.trace?.storage(text, stored);
          return;
        }
        snapshot.foregroundAction = write;
        snapshot.status = "waiting";
        state.trace?.awaitStorage(write.actionId, text, stored);
        state.events.push(storageWriteRequested(write, span));
      }),
  };
}

/**
 * The storage write's row of the waiting-kinds table (`../chain/waiting-kinds.ts`): its entries, its acknowledgement,
 * the stored values its records make a save hold; it hands on no result.
 */
export const STORAGE_WRITE: WaitingFamily<"storageWrite", StorageEntries> = {
  kind: "storageWrite",
  admitted: true,
  names: { plural: "storage writes", singular: "a storage write" },
  entries: ({ state, build }) => storageEntries(state, build),
  complete: (active, request, { state, facts, awaits, parked, trace }) => {
    const owner = awaits.get(active.place);
    if (owner === undefined) throw new Error(`The place ${active.place} is no await of the plan.`);
    return settleStorageWrite(
      state,
      active,
      request,
      { owner: { place: active.place }, span: owner.span, parked, keys: facts.keys },
      () => undefined,
      (stored) => trace?.storageAcknowledged(active.place, active.actionId, stored),
    );
  },
  fields: ["scriptStorage"],
  handoff: false,
};
