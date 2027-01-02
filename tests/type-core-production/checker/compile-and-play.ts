/** A script compiled with a given checker and played, live or with a save restored at every wait. */
import { createContext, Script as Code } from "node:vm";

import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { compileProjectWithBackend } from "../../../src/compiler.js";
import { runtimeTimedWork } from "../../../src/index.js";
import { routeComposerText } from "../../../src/interaction-completion.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import type { TypeAnalysisBackend } from "../../../src/type-inference/backend.js";

export interface Said {
  readonly severity: string;
  readonly line: number;
  readonly code: string;
  readonly message: string;
}
/** What the player does at a wait: an answer, a press of a button, or null where time passes. */
export type Answer = string | { readonly press: string } | null;

export function compiled(
  source: string,
  backend: TypeAnalysisBackend,
): { readonly said: readonly Said[]; readonly plan: InstructionPlan | null } {
  const { files, plan } = compileProjectWithBackend([{ path: "main.tease", source }], {}, backend);
  const said = files.flatMap(({ diagnostics }) =>
    diagnostics.map(({ severity, code, message, span }): Said => ({
      severity,
      line: span.start.line + 1,
      code,
      message,
    })),
  );
  return { said, plan };
}

export type Program = Awaited<ReturnType<typeof programOf>>;
export async function programOf(plan: InstructionPlan) {
  const { module, table } = generateJavaScript(plan, {});
  // EVIDENCE: invariant: the generated module's default export is the program that its table describes.
  const loaded = (await import(
    `data:text/javascript;charset=utf-8,${encodeURIComponent(module)}`
  )) as { default: Parameters<typeof loadBuild>[1] };
  return loadBuild(JSON.parse(JSON.stringify(table)), loaded.default);
}

export interface Played {
  readonly says: readonly string[];
  /** Where the Tease stopped with an error. */
  readonly stop: { readonly line: number; readonly code: string; readonly message: string } | null;
  /** `halted` where it ended, `failed` where it stopped, and else what it was waiting for, `long` or `loops`. */
  readonly end: string;
}
const MOST_STEPS = 600;

/** A script may call itself without an end, which only a limit on the time of the whole step ends. */
const inTime = createContext({ operate: null });
const operate = new Code("operate()");
function within<T>(work: () => T): T | "loops" {
  inTime["operate"] = work;
  try {
    // EVIDENCE: invariant: the code calls `work` and gives what it gave.
    return operate.runInContext(inTime, { timeout: 500 }) as T;
  } catch (error) {
    // (the error is of the other context, so it is no `Error` here)
    const isTime =
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT";
    if (isTime) return "loops";
    throw error;
  }
}

/** Plays a program. `answer` gives what the player does at each wait, and `world` what the host holds at the start. */
export function played(
  program: Program,
  answer: (asks: boolean, buttons: readonly string[]) => Answer,
  isRestored: boolean,
  world: Pick<FreshRuntimeOptions, "globals" | "scriptStorage"> = {},
): Played {
  let session: GeneratedRuntimeSession = createFreshGeneratedSession(
    program,
    { baseDelayMs: 1, delayPerWordMs: 0, delayPerCharacterMs: 0, globals: {}, ...world },
    {},
  );
  const says: string[] = [];
  let stop: Played["stop"] = null;
  const take = ({ events }: { readonly events: readonly GeneratedEvent[] }): void => {
    for (const event of events)
      if (event.kind === "say") says.push(event.text);
      // (a question says its words too, and they are no line of the story)
      else if (event.kind === "actionRequested" && event.action.kind === "interaction") says.pop();
      else if (event.kind === "runtimeFailure")
        stop = { line: event.span.start.line + 1, code: event.code, message: event.message };
  };
  for (let step = 0; step < MOST_STEPS; step += 1) {
    const ran = within(() => session.run());
    if (ran === "loops") return { says, stop, end: ran };
    take(ran);
    if (session.view().status !== "waiting") return { says, stop, end: session.view().status };
    if (isRestored) session = restoreGeneratedSession(program, session.exportSave(), {});
    const view = session.view();
    const action = view.foregroundAction;
    const buttons = session.permanentButtonProjection().filter(({ busy }) => !busy);
    const asks = action?.kind === "interaction";
    const given = answer(
      asks,
      buttons.map(({ text }) => text),
    );
    if (given !== null && typeof given !== "string") {
      const button = buttons.find(({ text }) => text === given.press);
      if (button === undefined) return { says, stop, end: `no button "${given.press}"` };
      take(session.pressPermanentButton(button.buttonId));
      continue;
    }
    if (asks) {
      if (given === null) return { says, stop, end: "waits for an answer" };
      const route = routeComposerText(action, given);
      if (route?.kind !== "complete") return { says, stop, end: `takes no "${given}"` };
      const { actionId, kind: actionKind, interactionKind } = action;
      const { payload } = route;
      take(session.completeAction({ actionId, actionKind, interactionKind, payload }, {}));
      continue;
    }
    if (given !== null) return { says, stop, end: `asks nothing for "${given}"` };
    const now = view.currentSessionTimeMs;
    const next = Math.min(
      ...runtimeTimedWork(view).map(({ deadlineMs }) => Math.max(deadlineMs, now)),
    );
    if (next === Infinity) return { says, stop, end: "waits for nothing" };
    take(session.observeTime(next, []));
  }
  return { says, stop, end: "long" };
}
