import {
  answerPlayerRuntimeCapture,
  answerPlayerRuntimeFileStore,
  answerPlayerRuntimeLock,
  type PlayerCaptureAnswer,
  type PlayerCompletionOutcome,
  type PlayerFileStoreAnswer,
  type PlayerLockAnswer,
  type PlayerRuntimeControlResult,
  type PlayerRuntimeSession,
} from "../../runtime/runtime-adapter.js";
import type { CapturedMediaAdmission } from "../../../src/playback.js";
import { exactly, isRecord } from "../argument-checks.js";
import { admissionOf, isHeldMedia, type HeldMedia } from "../held-media.js";
import type { PlayerOpsContext } from "../player-ops.js";
import type { BridgeOps } from "../worker-host.js";
import { publishing, sessionOp } from "./session.js";

/** What an answer op takes: the action it answers, the answer, and what the Playroom's store holds of its references. */
export interface AnswerArguments<A> {
  readonly actionId: number;
  readonly answer: A;
  /** `null` for an answer the Playroom gives without its store, as the fallback answers. */
  readonly held: HeldMedia | null;
}

/** A capture answer as `isCaptureAnswer` admits it: the engine decides the reason. */
type CaptureAnswerShape =
  | { readonly kind: "captured"; readonly reference: string }
  | { readonly kind: "unavailable"; readonly reason: string };

/**
 * A capture answer, exactly: the adapter turns any other kind into an unavailable camera and drops other keys, so the
 * engine could not refuse it. The engine still decides which references and reasons it admits.
 */
const isCaptureAnswer = (answer: Record<string, unknown>): answer is CaptureAnswerShape =>
  (answer.kind === "captured" &&
    exactly(answer, ["kind", "reference"]) &&
    typeof answer.reference === "string") ||
  (answer.kind === "unavailable" &&
    exactly(answer, ["kind", "reason"]) &&
    typeof answer.reason === "string");

/**
 * An op that answers a pending action with `answer` and continues on success. It first ends a pending catch-up; a
 * refusal then keeps the live state and the earlier basis accepted. File store and lock answers reach the engine as
 * their payload, which it validates.
 */
function answerOp<A extends C, C extends Record<string, unknown> = Record<string, unknown>>(
  checkAnswer: ((answer: Record<string, unknown>) => answer is C) | (() => true),
  answer: (
    session: PlayerRuntimeSession,
    actionId: number,
    answer: A,
    capturedMedia: CapturedMediaAdmission | undefined,
  ) => PlayerRuntimeControlResult<PlayerCompletionOutcome>,
) {
  return sessionOp<AnswerArguments<C>, PlayerCompletionOutcome, AnswerArguments<A>>(
    (args): args is AnswerArguments<C> =>
      isRecord(args) &&
      exactly(args, ["actionId", "answer", "held"]) &&
      typeof args.actionId === "number" &&
      Number.isSafeInteger(args.actionId) &&
      args.actionId >= 0 &&
      isRecord(args.answer) &&
      checkAnswer(args.answer) &&
      (args.held === null || isHeldMedia(args.held)),
    (held, args) => {
      // EVIDENCE: validation: the engine validates the answer, which the check admits in shape only.
      const { actionId, answer: given, held: media } = args as AnswerArguments<A>;
      held.endCatchUp();
      const result = answer(
        held.sessionForOperation(),
        actionId,
        given,
        media === null ? undefined : admissionOf(media),
      );
      return publishing(held, result.session, result.outcome);
    },
  );
}

/** The resource ops (the engine's move into its Worker): capture, file store and lock answers. */
export function resourceOps(_context: PlayerOpsContext) {
  return {
    answerCapture: answerOp<PlayerCaptureAnswer, CaptureAnswerShape>(
      isCaptureAnswer,
      answerPlayerRuntimeCapture,
    ),
    answerFileStore: answerOp<PlayerFileStoreAnswer>(
      (): true => true,
      answerPlayerRuntimeFileStore,
    ),
    answerLock: answerOp<PlayerLockAnswer>((): true => true, answerPlayerRuntimeLock),
  } satisfies BridgeOps;
}
