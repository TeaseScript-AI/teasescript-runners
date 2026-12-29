import { ref, shallowRef, watch } from "vue";
import type { WorkerLoss } from "../session/activation/workerLoss.js";
import type { StopFacts } from "./useLeftFault.js";

/**
 * One stop, with all the stop dialog says of it. `occurrence` tells it from a later stop of its kind. A further kind is
 * a case here, in the shell's `standing` and in the dialog's words, which all fail the type check without it.
 */
export type Stop = { readonly occurrence: unknown } & (
  | {
      /** The shown session failed: by a script error, or a fault of ours (`isOwnFault`). */
      readonly kind: "failure";
      readonly facts: StopFacts;
      /** Whether the Debug panel can show the failure. */
      readonly debugAvailable: boolean;
    }
  | {
      /** The report of a fault of ours whose session the player left. */
      readonly kind: "left";
      readonly facts: StopFacts;
    }
  | {
      /** The engine's connection was lost, and the page offers a recovery. */
      readonly kind: "loss";
      readonly offer: "start" | "continue";
      /** The error the loss reported. */
      readonly error: { readonly name: string; readonly message: string };
      /** A restart that showed its session, or the Playroom's own restart that failed (#5955), which it came after. */
      readonly after: "restart" | "failedRestart" | null;
      readonly workerLoss: WorkerLoss | null;
      readonly sessionShown: boolean;
    }
  | {
      /** The Playroom itself threw. */
      readonly kind: "playroom";
      /** The exception's name. */
      readonly exception: string;
      /** What was known of a lost Worker that offers no recovery. */
      readonly workerLoss: WorkerLoss | null;
      readonly sessionShown: boolean;
    }
);
export type StopKind = Stop["kind"];
/** One opening of the stop dialog: a dialog of its own (`key`), which tells its one stop until it is gone. */
export interface StopOpening {
  readonly key: number;
  readonly stop: Stop;
}

/**
 * Which stop the one stop dialog tells. Each opener names the stop it opens (`ask`), and the dialog keeps to it from
 * its opening through its fade; a stop asked for meanwhile waits, and opens a dialog of its own once this one is gone.
 */
export function useStopDialog(host: {
  /** The stop of a kind that stands now, with its newest facts, or `null`. */
  standing(kind: StopKind): Stop | null;
  /** The dialog opened or closed, told at once. */
  opened(open: boolean): void;
  /** The player closed the dialog of `stop`, which still stands. */
  dismissed(stop: Stop): void | Promise<void>;
  /** The dialog the player closed is gone, and none follows. One that its stop ended leaves the focus to play. */
  gone(): void;
}) {
  const opening = shallowRef<StopOpening | null>(null);
  const open = ref(false);
  let openings = 0;
  let waiting: StopKind | null = null;
  /** `stop` as it stands now, or `null` once it ended or a later one of its kind took its place. */
  function still(stop: Stop): Stop | null {
    const now = host.standing(stop.kind);
    return now?.occurrence === stop.occurrence ? now : null;
  }
  /** Opens the dialog of the stop of `kind` that stands, or lets it wait for the dialog that is there. */
  function ask(kind: StopKind) {
    const stop = host.standing(kind);
    if (stop === null) return;
    const told = opening.value?.stop;
    if (told === undefined) {
      openings += 1;
      opening.value = { key: openings, stop };
      open.value = true;
    } else if (!open.value || told.kind !== kind || told.occurrence !== stop.occurrence)
      waiting = kind;
  }
  watch(open, host.opened, { flush: "sync" });
  // An open dialog takes the facts of its failure that arrive later, such as its calls, and closes when its stop ends.
  watch(
    () => (opening.value !== null && open.value ? still(opening.value.stop) : undefined),
    () => {
      const told = opening.value;
      if (told === null || !open.value) return;
      const now = still(told.stop);
      if (now === null) open.value = false;
      else if ("facts" in now && "facts" in told.stop && now.facts !== told.stop.facts)
        opening.value = { key: told.key, stop: now };
    },
  );
  /** The dialog `key` is gone; `handedOver` when an action of it goes on elsewhere, which leaves its stop alone. */
  async function closed(key: number, handedOver: boolean) {
    const told = opening.value;
    if (told === null || told.key !== key) return;
    const next = waiting;
    opening.value = null;
    waiting = null;
    open.value = false;
    const stop = handedOver ? null : still(told.stop);
    const dismissal = stop === null ? undefined : host.dismissed(stop);
    if (next !== null) ask(next);
    await dismissal;
    if (opening.value === null && stop !== null) host.gone();
  }
  return { opening, open, ask, closed };
}
