import type { TypeCheckPlan } from "../../plan/model.js";
import { globalSetUpTwice, undeclaredName } from "../expression-rules/bindings.js";
import { assignedSpeaker, assignedUndeclared } from "../expression-rules/assignment.js";
import { copyNativeValue } from "../native/values/copy.js";
import type { NativeValue } from "../native/values/native-value.js";
import { VIEW_TYPES } from "../native/values/type-checks.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { PlaceId, SessionState } from "./library.js";
import type { AppendFacts } from "./stores.js";
import { append, atPlace } from "./support.js";

/**
 * The entries that read, declare and assign the session's globals, their rules failing at `P`'s span; none writes
 * events. A declaration is `beginGlobal`, its start value, then `declareGlobal`; an assignment of a whole value is the
 * value's checks the plan has (`typeCheck`, then `partChecks`), then `assignGlobal`. `beginGlobal` builds the start
 * value's owner; `declareGlobal` and `assignGlobal` copy the value they store.
 */
export interface GlobalEntries {
  /** A global's value, itself, not a copy; a name the session's globals do not hold is `TSR006`. */
  global(constant: { readonly name: string }, place: PlaceId): NativeValue;
  /**
   * The start of global `name`'s declaration, `P` the declaration's, before its start value: `TSR001` when the
   * session's globals hold the name; then `SessionState.startValue` is the global's, so a draw in it fails. Before
   * `declareGlobal`, the caller evaluates only the start value's expression: no statement, so no `say`, runs there, and
   * a fault there ends the session.
   */
  beginGlobal(constant: { readonly name: string }, place: PlaceId): void;
  /**
   * The end of global `name`'s declaration, after its start value ran, `value` that value at `place`:
   * `SessionState.startValue` back to `null`; `value` checked by `check` when there is one (`assertValueType`, `TSR058`,
   * on its view); then a copy of it is the global's value.
   */
  declareGlobal(
    constant: { readonly name: string; readonly check: TypeCheckPlan | null },
    place: PlaceId,
    value: NativeValue,
  ): void;
  /**
   * `name = value` for a global, after the value's checks: `TSR002` when the session's globals do not hold the
   * name, `TSR034` when it holds the speaker of that name, both defects; then a copy of `value` is the global's value.
   */
  assignGlobal(constant: { readonly name: string }, place: PlaceId, value: NativeValue): void;
  /**
   * `left + right` joined in place into the list the global `name` holds: `false` while traced; else the name checked as
   * `assignGlobal` checks it (`TSR002`, `TSR034`, defects: `assignGlobal`), then `append`'s answer.
   */
  appendGlobal(
    constant: AppendFacts & { readonly name: string },
    place: PlaceId,
    left: NativeValue,
    right: NativeValue,
  ): boolean;
}

/** The global entries for the session `state` is. */
export function globalEntries<S extends EntryState<S>>(state: SessionState<S>): GlobalEntries {
  return {
    global: ({ name }, place) =>
      atPlace(state, place, () => {
        const value = state.globals.get(name);
        if (value === undefined) throw undeclaredName(name, state.span(place));
        return value;
      }),
    beginGlobal: ({ name }, place) =>
      atPlace(state, place, () => {
        if (state.globals.has(name)) throw globalSetUpTwice(name, state.span(place));
        state.startValue = { kind: "global", name };
      }),
    declareGlobal: ({ name, check }, place, value) =>
      atPlace(state, place, () => {
        state.startValue = null;
        if (check !== null)
          VIEW_TYPES.assertValueType(value, check, state.span(place), { kind: "global", name });
        state.globals.set(name, copyNativeValue(value));
        // The global's record, of the copy it holds (#3027 step 7).
        state.trace?.globalWritten("declaration", name, state.globals.get(name)!);
      }),
    assignGlobal: ({ name }, place, value) =>
      atPlace(state, place, () => storeGlobal(state, name, place, value)),
    appendGlobal: (constant, place, left, right) =>
      atPlace(state, place, () => {
        if (state.traced) return false;
        const held = assignableGlobal(state, constant.name, place);
        return append(state, constant, place, held, left, right);
      }),
  };
}

/** `assignGlobal`'s work, outside `atPlace`: `name = value` for the global `name`, with its faults at `place`. */
function storeGlobal<S extends EntryState<S>>(
  state: SessionState<S>,
  name: string,
  place: PlaceId,
  value: NativeValue,
): void {
  assignableGlobal(state, name, place);
  state.globals.set(name, copyNativeValue(value));
  state.trace?.globalWritten("assignment", name, state.globals.get(name)!);
}

/** The value of the global `name` an assignment may change, itself; else `TSR002` or `TSR034` at `place`. */
function assignableGlobal<S extends EntryState<S>>(
  state: SessionState<S>,
  name: string,
  place: PlaceId,
): NativeValue {
  const held = state.globals.get(name);
  if (held === undefined) throw assignedUndeclared(name, state.span(place));
  // A speaker's own global names it for the whole session, so the compiler rejects an assignment to it (TSV004).
  if (
    typeof held === "object" &&
    held !== null &&
    !Array.isArray(held) &&
    held.kind === "speakerReference" &&
    held.identifier === name
  )
    throw assignedSpeaker(name, state.span(place));
  return held;
}
