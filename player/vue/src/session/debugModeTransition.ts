import type { SessionSection } from "../../../runtime/player-bridge.js";
import type { PlayerSession } from "../../../runtime/runtime-view.js";

/**
 * One Debug setting of a session that runs or waits, in a section of its queue (DEBUGGER.md "Execution modes", #3027):
 * at its turn the mode is set where it differs; turned off, a session then at a statement stop or with Step armed runs
 * on (`debugRun`) before its later work; once `owned` fails, nothing more is sent. A refusal at a waiting random draw
 * (`randomDrawPending`) goes to `refused`, sent again once the draw is resolved. Whether it changed the session.
 */
export async function debugModeTransition(
  section: SessionSection,
  on: boolean,
  owned: () => boolean,
  publish?: (next: PlayerSession) => void,
  refused?: () => void,
): Promise<boolean> {
  if (!owned()) return false;
  const { status, debugMode } = section.session.state;
  if (status !== "running" && status !== "waiting") return false;
  const options =
    publish === undefined
      ? {}
      : {
          publish: (next: PlayerSession) => {
            if (owned()) publish(next);
          },
        };
  const outcome = debugMode === on ? null : await section.send("setDebugMode", { on }, options);
  if (outcome?.kind === "randomDrawPending") refused?.();
  const changed = outcome?.kind === "set";
  if (!owned() || on) return changed;
  return (await runPastStop(section, owned, options)) || changed;
}

/**
 * With Debug off in the session itself, not only asked for, a session at a statement stop or with Step armed runs on
 * (`debugRun`) while `owned` holds; at a waiting draw the host keeps Debug on, so no Run goes then. Whether it sent it.
 */
export async function runPastStop(
  section: SessionSection,
  owned: () => boolean,
  options: { readonly publish?: (next: PlayerSession) => void } = {},
): Promise<boolean> {
  if (!owned() || section.session.state.debugMode) return false;
  const steps = section.session.facts.steps;
  if (steps == null || (steps.stop?.kind !== "statement" && !steps.stepping)) return false;
  await section.send("debugRun", null, options);
  return true;
}
