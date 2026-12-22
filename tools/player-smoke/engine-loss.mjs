// A lost engine Worker for the browser smoke's scenarios, as an uncaught error reports one: its `error` event, which the
// Playroom reads as the loss and on which it ends the Worker (`openBridge`'s `lose`, player/engine-bridge/client.ts).
// The loss then checks that no lost Worker answers a request it would answer at once, so that no scenario's check can
// pass on a lost Worker's answer.
import { evaluate } from "./driver.mjs";

// A running engine Worker answers a malformed request with a refusal, in arrival order after any op it awaits
// (`worker-host.ts`); an ended one never answers.
const ANSWER_MS = 500;

/** For a `Worker` subclass's constructor, after `super`: records `this` where page expression `url` names the engine. */
export const recordEngine = (url) =>
  `if (String(${url}).includes('engine.worker')) (window.__smokeEngines ??= []).push(this);`;

/** How many engine Workers the page has made since `recordEngine`'s script was installed. */
export const ENGINES = "(window.__smokeEngines ?? []).length";

/**
 * Loses every engine Worker `recordEngine` recorded, the earlier ones too (a second loss of one is no loss); throws
 * when there is none, or when one posts anything within `ANSWER_MS` of a request posted to it after its loss.
 */
export async function loseEngines(cdp, message = "lost by the smoke") {
  const outcome = await evaluate(
    cdp,
    `const lost = [...(window.__smokeEngines ?? [])];
    if (lost.length === 0) return { none: true };
    for (const worker of lost) worker.dispatchEvent(new ErrorEvent('error', { message: ${JSON.stringify(message)} }));
    return new Promise((resolve) => {
      const answers = [];
      const listeners = lost.map((worker, index) => {
        const heard = ({ data }) => answers.push({ index, kind: data?.kind ?? typeof data });
        worker.addEventListener('message', heard);
        worker.postMessage({ id: Number.MAX_SAFE_INTEGER });
        return heard;
      });
      setTimeout(() => {
        lost.forEach((worker, index) => worker.removeEventListener('message', listeners[index]));
        resolve({ answers });
      }, ${ANSWER_MS});
    });`,
  );
  if (outcome?.none)
    throw new Error("No engine Worker to lose: the page made none since its recorder");
  if (!Array.isArray(outcome?.answers))
    throw new Error(`The loss gave no outcome: ${JSON.stringify(outcome)}`);
  if (outcome.answers.length > 0)
    throw new Error(`A lost engine Worker still answered: ${JSON.stringify(outcome.answers)}`);
}
