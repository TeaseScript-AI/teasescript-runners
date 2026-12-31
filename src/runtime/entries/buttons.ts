import type { PlanSourceLocation } from "../../plan/model.js";
import { copySpan } from "../../plan/source-location.js";
import type { GeneratedBuild } from "../chain/build.js";
import type { GeneratedState } from "../chain/chain.js";
import type { Creators } from "../chain/creators.js";
import { callPermanentButton, readHandleProperty } from "../expression-rules/handles.js";
import { buttonRequest } from "../statement-rules/show-permanent-button.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import type { EntryState } from "../operations/catch-up-state.js";
import type { ScopeRecord } from "../snapshot/save-records.js";
import { currentTemporalContext } from "../snapshot/state.js";
import { buttonFace, buttonValues } from "../actions/buttons.js";
import type {
  SerializablePermanentButtonHandle,
  SerializableRuntimeValue,
} from "../../values/value-shapes.js";
import type { ChainCalls } from "./await.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";
import { sharedCaptures } from "./timers.js";

// Permanent buttons in generated code, by the rules of `../statement-rules/show-permanent-button.ts`,
// `../expression-rules/handles.ts` and `../background/permanent-buttons.ts`. A press is the
// session's (`../chain/session.ts`), and the block a press queues runs as a timer's (`../chain/README.md`).

/** The entry that shows a permanent button (`../chain/README.md`, "Permanent buttons"). */
export interface ButtonEntries {
  /**
   * `showPermanentButton` by `buttonRequest`, with one record per name of its `captures`, checked as `startTimer`'s
   * (`sharedCaptures`); it faults at `P`'s instruction span and gives a frozen handle of a button of the running
   * frame's activation. Defects first: `atPlace`'s, no frame or place, a `P` no own place of `K.block`'s show with
   * `K.persist`, a `K` of other own keys.
   */
  showPermanentButton(
    constant: ShowButtonConstant,
    place: PlaceId,
    text: NativeValue,
    background: NativeValue | undefined,
    captures: readonly ScopeRecord[],
  ): NativeValue;
}

/** A `showPermanentButton`'s constant: its plan's `persist` and its block, the plan's `handlerFunctionId`. */
export interface ShowButtonConstant {
  readonly persist: boolean;
  readonly block: number;
}

/**
 * The button entries of the session `state` is: `build` gives its table's places, `calls` its chain, whose top frame
 * runs, and `creators` who showed each of its buttons.
 */
export function buttonEntries(
  state: SessionState<GeneratedState>,
  build: Pick<GeneratedBuild<unknown>, "places" | "facts" | "captured">,
  calls: ChainCalls,
  creators: Creators,
): ButtonEntries {
  return {
    showPermanentButton: (constant, place, text, background, captures) =>
      atPlace(state, place, () => {
        const frame = calls.chain.at(-1);
        const at = build.places[place];
        if (frame === undefined || at === undefined)
          throw new Error(`A button shown at place ${place} with no frame or place of the build.`);
        const instruction = build.facts.sites[at.instruction];
        if (
          instruction?.kind !== "showPermanentButton" ||
          at.span.so !== instruction.span.so ||
          at.span.eo !== instruction.span.eo ||
          Reflect.ownKeys(constant).length !== 2 ||
          !Object.hasOwn(constant, "persist") ||
          !Object.hasOwn(constant, "block") ||
          instruction.block !== constant.block ||
          instruction.persist !== constant.persist
        )
          throw new Error(
            `The place ${place} is no showPermanentButton's own of the block ${constant.block} with persist ${String(constant.persist)}, or its constant has other keys.`,
          );
        const shared = sharedCaptures(
          build,
          frame,
          build.captured.get(constant.block) ?? [],
          captures,
          place,
          "button",
        );
        const snapshot = state.snapshot;
        const span = copySpan(state.instructionSpan(place));
        const face = buttonFace(
          buttonValues(
            "showPermanentButton",
            toCanonical(text),
            background === undefined ? undefined : toCanonical(background),
            span,
          ),
          span,
          currentTemporalContext(snapshot),
        );
        const action = buttonRequest(
          snapshot,
          {
            creator: () => ({}),
            created: ({ button }) =>
              creators.buttons.set(button.buttonId, {
                activation: frame.activation,
                captures: shared,
              }),
          },
          { face, persist: constant.persist, handlerFunctionId: constant.block },
          at.instruction,
          span,
          state.events,
          state.timers.parkedActions(snapshot),
        );
        return fromCanonical({ kind: "permanentButtonHandle", buttonId: action.button.buttonId });
      }),
  };
}

/** Whether a native value is a button handle's frozen record. */
export function isButtonHandleValue(
  value: NativeValue,
): value is SerializablePermanentButtonHandle {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    value.kind === "permanentButtonHandle"
  );
}

/** A read of a button handle's property `name`: it has none, so `TSR017` (`readHandleProperty`). */
export function readButton(name: string, span: PlanSourceLocation): never {
  const property: never = readHandleProperty("permanentButton", name, span);
  throw new Error(`Permanent button property '${String(property)}' has no implementation.`);
}

/**
 * A call of `handle`'s method `name`, its arguments canonical (`callPermanentButton`): `remove()` (`handleMethodName`,
 * `TSR016`, `TSR028`), then the button and its queued click go, `removed` at `span`, a gone button nothing. It gives
 * `null`.
 */
export function callButtonMethod<S extends EntryState<S>>(
  state: SessionState<S>,
  handle: SerializablePermanentButtonHandle,
  name: string,
  positional: readonly SerializableRuntimeValue[],
  named: Readonly<Record<string, SerializableRuntimeValue>>,
  span: PlanSourceLocation,
): null {
  return callPermanentButton(
    state.snapshot,
    state.timers,
    state.events,
    handle,
    name,
    positional,
    named,
    span,
  );
}
