import { tryOnScopeDispose } from "@vueuse/core";
import { computed, watch } from "vue";
import type { DebugFormReply } from "../../../engine-bridge/ops/statement-steps.js";
import type { PlayerSessionHost } from "../session/usePlayerSession";

const PHASE_WORDS = {
  statement: "the statement",
  test: "the condition",
  entry: "the loop",
  round: "the next round",
} as const;

export interface DebugStepsView {
  readonly line: string;
  /** The stop's place, `PATH:LINE:COLUMN`, which follows the stop's words in the same line; `null` away from a stop. */
  readonly place: string | null;
  readonly reason: string | null;
  readonly step: "offered" | "waiting" | null;
  readonly run: boolean;
}

/**
 * Debug's Step and Run of generated code (#3027, DEBUGGER.md "Execution modes") and the Steps section's state, read from
 * the host's last answer about the held plan's debug form (`formOf`), which a later load can replace. Step arms a
 * prepared Start to stop before its first statement and Run disarms it, on a session both act on it; once its scope
 * ends, its buttons do nothing.
 */
export function useDebugSteps(player: PlayerSessionHost) {
  const steps = player.statementSteps;
  let retired = false;
  tryOnScopeDispose(() => {
    retired = true;
  });
  // `null` before the host answered, or without a plan.
  const form = computed((): DebugFormReply | null => {
    const held = steps.plan.value;
    return held === null ? null : steps.formOf(held);
  });
  watch(
    steps.plan,
    (held) => {
      if (held !== null && steps.formOf(held) === null) void steps.form(held);
    },
    { immediate: true },
  );
  const step = (): "offered" | "waiting" =>
    form.value?.kind === "available" ? "offered" : "waiting";
  const view = computed((): DebugStepsView | null => {
    if (player.stopped.value || steps.plan.value === null) return null;
    if (player.activation.value === "start")
      return steps.startStepping.value
        ? {
            line: "The session will stop before its first statement when you start. Run cancels this.",
            place: null,
            reason: null,
            step: null,
            run: true,
          }
        : (unavailable() ?? {
            line: "Choose Step to stop before the first statement when you start.",
            place: null,
            reason: null,
            step: step(),
            run: false,
          });
    const session = player.session.value;
    if (
      session === null ||
      (session.state.status !== "running" && session.state.status !== "waiting")
    )
      return null;
    const facts = session.facts.steps;
    if (facts?.stop?.kind === "statement") {
      const { phase, path, line, column } = facts.stop;
      return {
        line: `Stopped before ${PHASE_WORDS[phase]}`,
        place: `${path}:${line}:${column}`,
        reason: null,
        step: "offered",
        run: true,
      };
    }
    if (facts?.stepping === true)
      return {
        line: "Step stops before the next statement.",
        place: null,
        reason: null,
        step: null,
        run: true,
      };
    return (
      unavailable() ?? { line: "Stepping off", place: null, reason: null, step: step(), run: false }
    );
  });
  function unavailable(): DebugStepsView | null {
    return form.value?.kind === "unavailable"
      ? {
          line: "Stepping is not available for this Tease.",
          place: null,
          reason: form.value.reason,
          step: null,
          run: false,
        }
      : null;
  }

  return {
    view,
    /** Whether the host loaded the held plan's debug form, which a session under Debug's random control runs. */
    formLoaded: computed(() => form.value?.kind === "available"),
    step() {
      if (retired) return;
      if (player.activation.value === "start") steps.startStepping.value = true;
      else void steps.step();
    },
    run() {
      if (retired) return;
      if (player.activation.value === "start") steps.startStepping.value = false;
      else void steps.run();
    },
  };
}

export type DebugSteps = ReturnType<typeof useDebugSteps>;
