import { type ResumePlace, startedPlace } from "../../plan/instruction-places.js";
import type { TypePlan } from "../../plan/model.js";
import { awaitResumePlace } from "../../plan/resume-rows.js";
import { copySpan } from "../../plan/source-location.js";
import {
  type FileStoreAnswer,
  fileStoreAnswer,
  fileStoreStep,
  filesOperand,
  requestedFileStore,
} from "../actions/file-store.js";
import type { GeneratedBuild } from "../chain/build.js";
import { actionRequested } from "../events.js";
import type { GeneratedState, PlaceOwner } from "../chain/chain.js";
import type { WaitingFamily } from "../chain/waiting-kinds.js";
import { speakerWithId } from "../expression-rules/speakers.js";
import { canonicalSpeaker } from "../native/operations/speakers.js";
import { fromCanonical, toCanonical } from "../native/values/codec.js";
import type { NativeValue } from "../native/values/native-value.js";
import { settleFileStore } from "../operations/file-store-completion.js";
import { type Yield, YIELD } from "./yield.js";
import { type DefaultPair, warn } from "./calls.js";
import type { PlaceId, SessionState } from "./library.js";
import { atPlace } from "./support.js";

/**
 * The entry of a file conversion, for a session of generated code that waits (`../chain/`): `fileFromBase64`,
 * `fileToBase64`, `hashFile`, and `toJson` and `fromJson` with files, each a run of the `fileStore` instruction at
 * its re-entry through its rules (`fileStoreStep`, `requestedFileStore`: `../actions/file-store.ts`; its completion
 * `settleFileStore`, `../operations/file-store-completion.ts`).
 */
export interface FileStoreEntries {
  /**
   * long-comment -- A file conversion's defects, its run's checks in their order and its two outcomes are its own.
   * One run of `P`'s `fileStore` instruction, the first and each after a completion alike, with the same
   * operands: `value`, and `files`, its written `files:` (`undefined` without one). Defects first: a `K.resume` that is
   * not `P`'s re-entry, a `files` the plan does not write or a missing one it does, a pending foreground action, and a
   * handoff of another action. Then, each check and warning at `P`'s instruction's span: `files` a Boolean
   * (`filesOperand`, `TSV043`; without it `true`); then, with the handoff of its own step, that answer decoded
   * (`fileStoreAnswer`) and applied by `fileStoreStep` (a failed store `TSW019` and the default; a failed read or hash
   * `TSR085`), else its first step (`TSR059`, `TSV043`, `TSR084`; a text that is no Base64 owes the
   * default). Files to store, read or hash (`requestedFileStore`, `TSR051`): the action owned by the re-entry at
   * `K.resume`, the foreground action, the status `"waiting"`, an `actionRequested` event at `P`'s instruction's span,
   * and `rt.YIELD`. Else the result, a native copy, `fromJson` read as its expected type, `reader` where the call
   * chose it (`TSW020`): the value, or where the instruction has a `defaultTemporary` `[value, needed]`; when `needed`
   * is `true`, `value` is the repairable record or `null`. It evaluates no default.
   */
  fileStore(
    constant: FileStoreConstant,
    place: PlaceId,
    value: NativeValue,
    files?: NativeValue,
    reader?: TypePlan,
  ): Yield | NativeValue | DefaultPair;
}

/** A file conversion's constant: its re-entry, `2i + 1` of its instruction `i`. */
export interface FileStoreConstant {
  readonly resume: ResumePlace;
}

/** The file conversion entry of the session `state` is: `build` gives its plan, its table's places and its re-entries. */
function fileStoreEntries(
  state: SessionState<GeneratedState>,
  build: Pick<GeneratedBuild<unknown>, "plan" | "places" | "reentries">,
): FileStoreEntries {
  return {
    fileStore: (constant, place, value, files, reader) =>
      atPlace(state, place, () => {
        const index = build.places[place]?.instruction;
        const instruction = index === undefined ? undefined : build.plan.instructions[index];
        if (
          instruction?.kind !== "fileStore" ||
          startedPlace(index!) !== constant.resume ||
          !build.reentries.has(constant.resume)
        )
          throw new Error(
            `The file conversion at place ${place} names the resume place ${constant.resume}, not its own re-entry.`,
          );
        if ((instruction.files === null) !== (files === undefined))
          throw new Error(
            `The file conversion at place ${place} is given ${files === undefined ? "no" : "a"} files: its plan ${instruction.files === null ? "does not write" : "writes"}.`,
          );
        const snapshot = state.snapshot;
        // The driver enters a frame at its re-entry only once its step settled.
        if (snapshot.foregroundAction !== null)
          throw new Error(`The file conversion at place ${place} runs while an action waits.`);
        const handoff = snapshot.interactionResultHandoff;
        if (
          handoff !== null &&
          (handoff.actionKind !== "fileStore" || handoff.place !== constant.resume)
        )
          throw new Error(
            `The answer held is the ${handoff.actionKind}'s at ${handoff.place}, not the file conversion's at ${constant.resume}.`,
          );
        const span = state.instructionSpan(place);
        const operands = {
          value: toCanonical(value),
          files:
            files === undefined ? true : filesOperand(instruction.call, toCanonical(files), span),
        };
        const answer: FileStoreAnswer | undefined =
          handoff === null ? undefined : fileStoreAnswer(handoff.result, span);
        const { expected, ...rest } = instruction;
        const type = expected !== undefined && "byCall" in expected ? reader : expected;
        if (expected !== undefined && type === undefined)
          throw new Error(`The file conversion at place ${place} is given no type to read as.`);
        const step = fileStoreStep(
          type === undefined ? rest : { ...rest, expected: type },
          operands,
          answer,
          {
            storedFiles: snapshot.storedFiles,
            speakerProperties: (speaker, at) =>
              canonicalSpeaker(speakerWithId(state.speakers, speaker.speakerId, at)).properties,
            // Each of the rules' warnings is at the instruction's span.
            warn: (code, message) => warn(state, code, message, span),
          },
        );
        if ("work" in step) {
          const action = requestedFileStore<PlaceOwner>(
            snapshot,
            step.work,
            () => ({ place: awaitResumePlace(constant.resume) }),
            () => state.execution.parkedActions(snapshot),
            span,
          );
          snapshot.foregroundAction = action;
          snapshot.status = "waiting";
          state.events.push(actionRequested(action, span));
          return YIELD;
        }
        const result = fromCanonical(step.value);
        return instruction.defaultTemporary === null ? result : [result, step.needed];
      }),
  };
}

/**
 * The file conversion's row of the waiting-kinds table (`../chain/waiting-kinds.ts`): its entry, its completion, the
 * stored files its records make a save hold, and its answer's handoff, which its instruction runs again with at its
 * re-entry.
 */
export const FILE_STORE: WaitingFamily<"fileStore", FileStoreEntries> = {
  kind: "fileStore",
  admitted: true,
  names: { plural: "file conversions", singular: "a file conversion" },
  entries: ({ state, build }) => fileStoreEntries(state, build),
  complete: (active, request, { state, reentries, parked, capturedMedia }) => {
    const owner = reentries.get(active.place);
    if (owner === undefined)
      throw new Error(`The place ${active.place} is no re-entry of the plan.`);
    return settleFileStore(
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
