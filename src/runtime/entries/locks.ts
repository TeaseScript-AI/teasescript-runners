import { type ResumePlace, startedPlace } from "../../plan/instruction-places.js";
import type { SiteOf } from "../../plan/program-facts.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import { decrypts } from "../../lock-rules.js";
import { copySpan } from "../../plan/source-location.js";
import {
  type LockOperands,
  lockAnswer,
  nextLockStep,
  requestedLock,
  startLock,
} from "../actions/lock.js";
import type { GeneratedBuild } from "../chain/build.js";
import { actionRequested } from "../events.js";
import type { GeneratedState, PlaceOwner } from "../chain/chain.js";
import type { WaitingFamily } from "../chain/waiting-kinds.js";
import { USE_DEFAULT } from "../expression-rules/support.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { settleLock } from "../operations/lock-completion.js";
import { currentTemporalContext } from "../snapshot/state.js";
import { fieldText } from "../values/value-text.js";
import type { DefaultPair } from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";
import { type Yield, YIELD } from "./yield.js";

/**
 * The entry of a lock, for a session of generated code that waits (`../chain/`): `encryptText`, `decryptText`,
 * `encryptFile` and `decryptFile`, each a run of the `lock` instruction at its re-entry through its rules
 * (`startLock`, `nextLockStep`, `requestedLock`: `../actions/lock.ts`; its completion `settleLock`,
 * `../operations/lock-completion.ts`). The player's typed password is never in a request, an action, a save or an event.
 */
export interface LockEntries {
  /**
   * long-comment -- A lock's defects, its run's checks and steps in their order and its two outcomes are its own.
   * One run of `P`'s `lock` instruction, the first and each after a completion alike, with the same
   * operands, `undefined` for one the plan does not write. `hint` is the password field's `hint:`, `undefined` where
   * the field has none or the call no field; the entry knows the field from the plan at `P`, not from the argument.
   * Defects first: not six operands after `P`, or no `value`; a `K.resume` that is not `P`'s re-entry; an operand given
   * that the plan does not write or missing where it does; a pending foreground action; a handoff of another action.
   * Then, each check at `P`'s instruction's span: `hint` converted as text in the current temporal context on every run
   * (`fieldText`); with the handoff of its own step, that answer decoded (`lockAnswer`) and applied by `nextLockStep`
   * (a result, the default owed, a fault, or another step), else its first step by `startLock`. A step to take (work,
   * the dialog, a submitted password), by `requestedLock` (`TSR051`): the action owned by the re-entry at `K.resume` (a
   * next step a new action ID, `resumes: 0`, `dialogActionId` the answered dialog's or field's where the step works
   * with what was typed there, else `null`, the old handoff cleared), the foreground action, the status `"waiting"`, an
   * `actionRequested` event at `P`'s instruction's span, and `rt.YIELD`. Else the result as `fileStore`'s: a native
   * copy, or `[value, needed]` with a `defaultTemporary`.
   */
  lock(
    constant: LockConstant,
    place: PlaceId,
    value: NativeValue,
    password: NativeValue | undefined,
    publicKey: NativeValue | undefined,
    key: NativeValue | undefined,
    timeLock: NativeValue | undefined,
    hint: NativeValue | undefined,
  ): Yield | NativeValue | DefaultPair;
}

/** A lock's constant: its re-entry, `2i + 1` of its instruction `i`. */
export interface LockConstant {
  readonly resume: ResumePlace;
}

/** The operands of the lock the plan writes, by the name a defect gives them, and those the call was given. */
function writtenOperands(
  lock: SiteOf<"lock">,
  given: Readonly<Record<string, NativeValue | undefined>>,
): readonly (readonly [string, boolean, boolean])[] {
  // An encryption writes each of its openers or none (V30 §13).
  const openers = !decrypts(lock.call.kind) && lock.password !== null;
  return [
    ["password", lock.password === "written", given.password !== undefined],
    ["publicKey", openers, given.publicKey !== undefined],
    ["key", "key" in lock.call && lock.call.key, given.key !== undefined],
    ["timeLock", openers, given.timeLock !== undefined],
    ["hint", lock.password === "hintedField", given.hint !== undefined],
  ];
}

/** The lock entry of the session `state` is: `build` gives its facts, its table's places and its re-entries. */
function lockEntries(
  state: SessionState<GeneratedState>,
  build: Pick<GeneratedBuild<unknown>, "facts" | "places" | "reentries">,
): LockEntries {
  return {
    lock: (...call: Parameters<LockEntries["lock"]>) =>
      atPlace(state, call[1], () => {
        const [constant, place, value, password, publicKey, key, timeLock, hint] = call;
        // All six operands come, `undefined` for one the plan does not write; `value` is always written.
        if (call.length !== 8 || value === undefined)
          throw new Error(
            `The lock at place ${place} is not given its value and five more operands.`,
          );
        const index = build.places[place]?.instruction;
        const instruction = index === undefined ? undefined : build.facts.sites[index];
        if (
          instruction?.kind !== "lock" ||
          startedPlace(index!) !== constant.resume ||
          !build.reentries.has(constant.resume)
        )
          throw new Error(
            `The lock at place ${place} names the resume place ${constant.resume}, not its own re-entry.`,
          );
        for (const [name, written, given] of writtenOperands(instruction, {
          password,
          publicKey,
          key,
          timeLock,
          hint,
        }))
          if (written !== given)
            throw new Error(
              `The lock at place ${place} is given ${given ? "a" : "no"} ${name}: its plan ${written ? "writes" : "does not write"} one.`,
            );
        const snapshot = state.snapshot;
        // The driver enters a frame at its re-entry only once its step settled.
        if (snapshot.foregroundAction !== null)
          throw new Error(`The lock at place ${place} runs while an action waits.`);
        const handoff = snapshot.interactionResultHandoff;
        if (
          handoff !== null &&
          (handoff.actionKind !== "lock" || handoff.place !== constant.resume)
        )
          throw new Error(
            `The answer held is the ${handoff.actionKind}'s at ${handoff.place}, not the lock's at ${constant.resume}.`,
          );
        const span = state.instructionSpan(place);
        const operand = (given: NativeValue | undefined) =>
          given === undefined ? undefined : toCanonical(given);
        const operands: LockOperands = {
          value: toCanonical(value),
          password: operand(password),
          passwordField:
            instruction.password === null || instruction.password === "written"
              ? null
              : {
                  hint:
                    hint === undefined
                      ? null
                      : fieldText(toCanonical(hint), span, currentTemporalContext(snapshot)),
                },
          publicKey: operand(publicKey),
          key: operand(key),
          timeLock: operand(timeLock),
        };
        const step =
          handoff === null
            ? startLock(instruction, operands, snapshot)
            : nextLockStep(
                instruction,
                operands,
                lockAnswer(handoff.result, span),
                handoff.actionId,
                snapshot,
              );
        if (!("result" in step)) {
          const action = requestedLock<PlaceOwner>(
            snapshot,
            instruction.call.kind,
            step,
            () => ({ place: awaitResumePlace(constant.resume) }),
            () => state.execution.parkedActions(snapshot),
            span,
          );
          snapshot.foregroundAction = action;
          snapshot.status = "waiting";
          // The answered step's answer is used: the next step waits without it.
          snapshot.interactionResultHandoff = null;
          state.events.push(actionRequested(action, span));
          return YIELD;
        }
        const needed = step.result === USE_DEFAULT;
        const result = fromCanonical(needed ? null : step.result);
        return decrypts(instruction.call.kind) ? [result, needed] : result;
      }),
  };
}

/**
 * The lock's row of the waiting-kinds table (`../chain/waiting-kinds.ts`): its entry, its completion, the stored files
 * its records make a save hold, and its answer's handoff, which its instruction runs again with at its re-entry.
 */
export const LOCK: WaitingFamily<"lock", LockEntries> = {
  kind: "lock",
  admitted: true,
  names: { plural: "locks", singular: "a lock" },
  entries: ({ state, build }) => lockEntries(state, build),
  complete: (active, request, { state, reentries, parked, capturedMedia }) => {
    const owner = reentries.get(active.place);
    if (owner === undefined)
      throw new Error(`The place ${active.place} is no re-entry of the plan.`);
    return settleLock(
      state,
      active,
      request,
      capturedMedia,
      { owner: { place: active.place }, span: copySpan(owner.span), parked },
      () => undefined,
    );
  },
  fields: ["storedFiles"],
  handoff: true,
};
