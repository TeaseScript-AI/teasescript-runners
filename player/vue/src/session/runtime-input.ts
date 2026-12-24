import type { DebugAnswerInput } from "../../../debug/debug-export-file.js";
import type { CarryingOp } from "../../../engine-bridge/observed-ops.js";
import type { OpArgs, OpResult, SessionOp } from "../../../engine-bridge/op-catalogue.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";
import type { RequestOrigin } from "../../../runtime/player-bridge.js";
import type { SectionWork } from "./useRuntimeSceneClock.js";

// The links the Playroom accepted to open by itself, by session lineage: it tries each once (`useAnswerSubmission`).
// Each is `true` once the dispatch of its attempt ended, after the input section that ran or dropped it (#6635).
const linksTried = new WeakMap<object, Map<number, boolean>>();
/** Whether the Playroom accepted its one attempt to open the link of `actionId` by itself in `session`'s lineage. */
export function linkTried(session: PlayerSession, actionId: number): boolean {
  return linksTried.get(session.lineage)?.has(actionId) ?? false;
}
/** Whether that attempt's dispatch also ended, the attempt run or dropped, so the Playroom opens the link no more. */
export function linkSettled(session: PlayerSession, actionId: number): boolean {
  return linksTried.get(session.lineage)?.get(actionId) === true;
}
/** Records the Playroom's one attempt at the link of `actionId` in `session`'s lineage, `settled` once dispatched. */
export function markLinkTried(session: PlayerSession, actionId: number, settled: boolean): void {
  const tried = linksTried.get(session.lineage) ?? new Map<number, boolean>();
  linksTried.set(session.lineage, tried.set(actionId, settled));
}

/*
 * The player's input over the engine's bridge: the op each control answers with (`intents`), and an answer's chain in
 * one section of the shown session (`runInput`), under the clock's `inputAnswer` row, whose observation the op itself
 * carries and the host makes first, skipped while the clock is paused. Once the op is posted, the host may run it even
 * if the session then loses the UI.
 */

/** The catalogue's non-null input-op outcomes; `null` means the op answered nothing. */
export type InputOutcome = NonNullable<OpResult<InputOp>>;

/** What `send` resolves with when the section's session no longer owns the UI, or the host refused it as stopped. */
export const RETIRED: unique symbol = Symbol("retired");

/** A section of the shown session, for input (`usePlayerSession`'s `inputSection`). */
export interface InputSection {
  /** Whether the section's session still owns the UI. */
  owned(): boolean;
  /**
   * Posts one op of the session while it owns the UI, from `origin`; its publication shows as the Playroom's
   * publications do.
   */
  send<O extends SessionOp>(
    ...call: O extends unknown ? [op: O, args: OpArgs<O>, origin: RequestOrigin] : never
  ): Promise<OpResult<O> | typeof RETIRED>;
  /** The session's latest publication. */
  readonly session: PlayerSession;
}

/** The clock's section rows (`SectionWork`) that input sections run under. */
export type InputWork = Extract<
  SectionWork,
  "inputAnswer" | "permanentPress" | "inputDraft" | "storageEdit" | "storageWriteDone"
>;

/**
 * Runs `body` in an input section of the shown session that the clock opens for `work`, with the clock's observation
 * for that row: the session at its now, `null` once it no longer owns the UI (replaced, stopped, unmounted), or the
 * section's session for a row that observes nothing or whose op carries the observation (`inputAnswer`). `null`
 * without a session, or once a Playroom error stopped it.
 */
export type InputSectionHost = <T>(
  work: InputWork,
  body: (section: InputSection, observed: PlayerSession | null) => Promise<T>,
) => Promise<T | null>;

/**
 * An op a control answers with: a session op that takes the presented action's `actionId` and carries the observation
 * of its section's turn.
 */
export type InputOp = {
  [O in CarryingOp]: OpArgs<O> extends { readonly actionId: number } ? O : never;
}[CarryingOp];

/** An input op's arguments but the `actionId` and the observation the send inserts (`runInput`). */
export type InputArgs<O extends InputOp> = Omit<OpArgs<O>, "actionId" | "observe">;

/**
 * What a control answers on the section's session, before the observation its op carries: its op and arguments but
 * `actionId`, each op with its own; or `null` when it answers nothing there.
 */
export type InputAnswer<O extends InputOp = InputOp> = O extends unknown
  ? {
      readonly op: O;
      readonly args: InputArgs<O>;
      /** Whether the player's act sends it, or the Playroom's own work, such as a tab opened at once. */
      readonly origin: RequestOrigin;
      /**
       * The main side's work between the checks and the op, such as opening a URL's tab: synchronous, before the
       * observation the op carries, only while the session owns the UI. `false` sends nothing.
       */
      readonly effect?: () => boolean;
      /** Settles what the answer took along, with the op's outcome, or `null` when it was not posted or was refused. */
      readonly settle?: (outcome: InputOutcome | null) => void;
    }
  : never;
export type InputIntent = (current: PlayerSession) => InputAnswer | null;

export type InputResult =
  /** The session no longer owns the UI, or the host refused the op as stopped: nothing to show, no feedback. */
  | { readonly kind: "retired" }
  /** Another action is presented than the one the player acted on, before the observation the op would carry. */
  | { readonly kind: "unavailable" }
  /** The control answers nothing there: a text that matches no button, a blocked tab. */
  | { readonly kind: "unanswered" }
  | { readonly kind: "answered"; readonly session: PlayerSession; readonly outcome: InputOutcome };

/** The fields of an input op's arguments that `answer`'s `args` gives: all but `actionId` and `input`. */
type AnswerFields<O extends InputOp> = Omit<InputArgs<O>, "input">;

/**
 * `answer`'s call for each input op, distributed so that an op and its arguments stay paired: `args` where the op has
 * fields besides `actionId` and `input`, and `input` where its arguments require one.
 */
export type AnswerCall<O extends InputOp> = O extends unknown
  ? Record<never, never> extends AnswerFields<O>
    ? InputArgs<O> extends { readonly input: unknown }
      ? [op: O, args: undefined, input: InputArgs<O>["input"]]
      : [op: O, args?: undefined]
    : InputArgs<O> extends { readonly input: unknown }
      ? [op: O, args: () => AnswerFields<O>, input: InputArgs<O>["input"]]
      : [op: O, args: () => AnswerFields<O>]
  : never;

/**
 * The op `op` from `origin`, with `args` read when the intent runs; `input` added when given. The call (`AnswerCall`)
 * requires `args` and `input` where the op's arguments do.
 */
const answer = <O extends InputOp>(
  origin: RequestOrigin,
  ...[op, args, input]: AnswerCall<O>
): InputIntent => {
  return () => {
    const fields = args === undefined ? {} : args();
    // EVIDENCE: invariant: `op`'s arguments, paired by `AnswerCall`, unseen in `args()` and `input` for a generic `O`.
    return { op, args: input === undefined ? fields : { ...fields, input }, origin } as InputAnswer;
  };
};

/**
 * The op each of the Playroom's controls answers with; `input` is how the player answered. A form field's step,
 * dismissal and clearing and the pacing skip are the Playroom's own work, not the player's answer.
 */
export const intents = {
  // The values a control submits are those of the click or key, which the intent holds whatever the composer shows next.
  composer: (text: string, input: DebugAnswerInput) =>
    answer("player", "submitComposer", () => ({ text }), input),
  /** A choice's option, or the button of `showButton` for `null`. */
  choice: (optionId: string | null, input: DebugAnswerInput) =>
    optionId === null
      ? answer("player", "activateButton", undefined, input)
      : answer("player", "selectChoice", () => ({ optionId }), input),
  formStep: (fieldId: string, draft: string | undefined) =>
    answer("automatic", "stepFormField", () => ({ fieldId, draft: draft ?? null })),
  formSubmit: (draft: string | undefined, input: DebugAnswerInput) =>
    answer("player", "submitForm", () => ({ draft: draft ?? null }), input),
  formCancel: (input: DebugAnswerInput) => answer("player", "cancelForm", undefined, input),
  formDismiss: answer("automatic", "dismissFormField"),
  formClear: answer("automatic", "clearFormField"),
  imageSkip: (input: DebugAnswerInput) => answer("player", "skipImage", undefined, input),
  popupClose: (input: DebugAnswerInput) => answer("player", "closePopup", undefined, input),
  exportClose: (input: DebugAnswerInput) => answer("player", "closeExport", undefined, input),
  importText: (text: string, input: DebugAnswerInput) =>
    answer("player", "importText", () => ({ text }), input),
  importCancel: (input: DebugAnswerInput) => answer("player", "cancelImport", undefined, input),
  /**
   * `openUrl`: `open` opens the tab, and the op settles the request only if it did. Without `input` it is the tab the
   * Playroom opens at once, no answer of the player's.
   */
  url:
    (open: (session: PlayerSession) => boolean, input: DebugAnswerInput | null): InputIntent =>
    (observed) => ({
      op: "openUrl",
      args: { input },
      origin: input === null ? "automatic" : "player",
      effect: () => open(observed),
    }),
  /** The pacing gate's skip, which takes no `input`. */
  pacing: answer("automatic", "skipPacing"),
} as const;

/** What storing a draft gave: `taken` once the action holds the text, and the session it published once it `updated`. */
interface StoredDraft {
  readonly session: PlayerSession | null;
  readonly taken: boolean;
}

/**
 * Stores a draft by `op`, as the draft timer does: without an observation, and only while the session owns the UI. It
 * is `taken` once the action holds the text (`updated`, or `unchanged` when it held it already).
 */
async function storeDraft(
  section: InputSectionHost,
  ...call:
    [op: "draftForm", args: OpArgs<"draftForm">] | [op: "draftImport", args: OpArgs<"draftImport">]
): Promise<StoredDraft> {
  const drafted = await section("inputDraft", async (input) => {
    if (!input.owned()) return null;
    const outcome = await input.send(...call, "automatic" as const);
    if (outcome === RETIRED || !input.owned()) return null;
    return {
      session: outcome?.kind === "updated" ? input.session : null,
      taken: outcome?.kind === "updated" || outcome?.kind === "unchanged",
    };
  });
  return drafted ?? { session: null, taken: false };
}

/** Stores `text` as the draft of the form field `target`. */
export function draftInput(
  section: InputSectionHost,
  target: { readonly actionId: number; readonly fieldId: string },
  text: string,
): Promise<StoredDraft> {
  return storeDraft(section, "draftForm", { ...target, text });
}

/** Stores `text` as the draft of the `importText` `actionId`; a reload restores the draft of the last finished keep. */
export function importDraftInput(
  section: InputSectionHost,
  actionId: number,
  text: string,
): Promise<StoredDraft> {
  return storeDraft(section, "draftImport", { actionId, text });
}

/**
 * An answer's chain in one section (`useAnswerSubmission`): ownership, `presented` still `target`'s, the intent, its
 * effect, then the op with that action's ID and the section's observation, which the host makes first (`staleAction`
 * or nothing where it ended the action). `admit` is asked before the effect and the op: an answer it refuses runs
 * neither and is retired; one it admits may have been run by the host from then on.
 */
export async function runInput(
  section: InputSectionHost,
  presented: number | undefined,
  target: (session: PlayerSession) => number | undefined,
  intent: InputIntent,
  admit?: () => boolean,
): Promise<InputResult> {
  const result = await section("inputAnswer", async (input, current) => {
    if (current === null || !input.owned()) return { kind: "retired" } as const;
    if (target(current) !== presented) return { kind: "unavailable" } as const;
    const chosen = presented === undefined ? null : intent(current);
    if (chosen === null) return { kind: "unanswered" } as const;
    if (!input.owned() || (admit !== undefined && !admit())) {
      chosen.settle?.(null);
      return { kind: "retired" } as const;
    }
    if (chosen.effect !== undefined && !chosen.effect()) {
      chosen.settle?.(null);
      return { kind: "unanswered" } as const;
    }
    // `chosen` pairs its op with its arguments but `actionId` (`InputAnswer`), which TypeScript does not see once
    // inserted; the assertion drops only that pairing, and the result stays the input ops' own (`OpResult<InputOp>`).
    // EVIDENCE: invariant: the pair `chosen` holds, with the presented action's ID.
    const outcome = await (
      input as {
        send(
          op: InputOp,
          args: unknown,
          origin: RequestOrigin,
        ): Promise<OpResult<InputOp> | typeof RETIRED>;
      }
    ).send(chosen.op, { ...chosen.args, actionId: presented }, chosen.origin);
    chosen.settle?.(outcome === RETIRED ? null : outcome);
    if (outcome === RETIRED || !input.owned()) return { kind: "retired" } as const;
    if (outcome === null) return { kind: "unanswered" } as const;
    return { kind: "answered", session: input.session, outcome } as const;
  });
  return result ?? { kind: "retired" };
}
