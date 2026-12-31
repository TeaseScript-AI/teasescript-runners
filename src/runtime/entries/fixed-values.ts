import type { PlanSourceLocation } from "../../plan/model.js";
import { tablePlace } from "../chain/places.js";
import { keepMissingName, type MissingName } from "../debug/missing-names.js";
import { RuntimeFault } from "../errors.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import { callEntries, type CallEntries } from "./calls.js";
import { checkEntries, type CheckEntries } from "./checks.js";
import type { PlaceId, SessionState } from "./library.js";
import { valueEntries, type ValueEntries } from "./values.js";

/** A place that the code of a fixed value names, with its file's path. */
export interface FixedPlace {
  readonly span: PlanSourceLocation;
  readonly path: string;
}

/** What the code of a fixed value calls, which reads no variable: its `P` is one of the fixed values' own places. */
export type FixedLibrary = ValueEntries &
  CheckEntries &
  CallEntries &
  Pick<FixedValueEntries, "fixed">;

/** The entries for the plan's fixed values (`InstructionPlan.fixed`), an enum's data. */
export interface FixedValueEntries {
  /** The functions `make` gives, one for each value, over the library their code calls. */
  fixedValues<Values>(make: (rt: FixedLibrary) => Values): Values;
  /**
   * What `value`, one of those functions, works out: new at each use, but for one that only reads a part of it
   * (`isPart`) and so changes nothing in it, which takes the value that an earlier such use worked out. A failure in it
   * stands at its own span, in the declaration, with the use at `P` told in its words; its place is `P`, where the play
   * stops.
   */
  fixed(constant: null, place: PlaceId, value: () => NativeValue, isPart: boolean): NativeValue;
}

/** `places`: the fixed values' own. `missingNames`: the names a play in Debug finds missing (`SessionState.missing`). */
export function fixedValueEntries<S extends EntryState<S>>(
  state: SessionState<S>,
  places: readonly FixedPlace[],
  missingNames: Map<string, MissingName>,
): FixedValueEntries {
  // Read by the uses of a part. A value reads nothing and draws nothing, so working it out again gives the same.
  const kept = new Map<() => NativeValue, NativeValue>();
  return {
    fixedValues: (make) => {
      const span = (place: PlaceId): PlanSourceLocation => tablePlace(places, place).span;
      // The session's state but for its places. Debug's trace shows a use as one value, so none is told how it is made.
      const own: SessionState<S> = Object.assign(Object.create(state), {
        trace: null,
        here: span,
        span,
        instructionSpan: span,
        placeInstruction: () => {
          throw new Error("A fixed value draws nothing.");
        },
        missing:
          state.missing === null
            ? null
            : (place: PlaceId, name: string, there?: Parameters<typeof keepMissingName>[4]) => {
                const at = tablePlace(places, place);
                keepMissingName(missingNames, at.path, at.span, name, there);
              },
      } satisfies Partial<SessionState<S>>);
      return make({
        ...valueEntries(own),
        ...checkEntries(own),
        ...callEntries(own),
        // (one value in another: the use is told once, by the entry that the region calls)
        fixed: (_constant, _place, value) => value(),
      });
    },
    fixed: (_constant, place, value, isPart) => {
      state.here(place);
      const before = isPart ? kept.get(value) : undefined;
      if (before !== undefined) return before;
      try {
        const made = value();
        if (isPart) kept.set(value, made);
        return made;
      } catch (error) {
        if (!(error instanceof RuntimeFault)) throw error;
        const { code, message, span } = error;
        throw new RuntimeFault(
          code,
          `${message} The script uses this value on line ${String(state.span(place).sl + 1)}.`,
          span,
          place,
        );
      }
    },
  };
}
