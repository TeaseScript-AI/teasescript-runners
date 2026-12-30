/** A script compiled with the new type checker and played, live or with a save restored at every wait. */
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
import type { TypeAnalysisBackend } from "../../../src/type-inference/backend.js";
import { CHECKER_BACKEND } from "../../../src/type-inference/checker/index.js";
import { isOwnFault } from "../../../src/runtime/errors.js";
import type { Answer, Globals, Play, Said } from "./scripts.js";

export interface Compiled {
  readonly said: readonly Said[];
  /** Null where a message is an error. */
  readonly plan: InstructionPlan | null;
}

export function compiled(
  source: string,
  globals: readonly string[] = [],
  {
    backend = CHECKER_BACKEND,
    workLimit,
  }: { readonly backend?: TypeAnalysisBackend; readonly workLimit?: number } = {},
): Compiled {
  const { files, plan } = compileProjectWithBackend(
    [{ path: "main.tease", source }],
    {
      globals: [...globals],
      ...(workLimit === undefined ? {} : { typeAnalysisWorkLimit: workLimit }),
    },
    backend,
  );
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

export interface Played {
  readonly says: readonly string[];
  /** Where the Tease stopped with an error. */
  readonly stop: { readonly line: number; readonly code: string; readonly message: string } | null;
  /** `halted` where it ended, and else what it was waiting for, `long`, or `loops` where it never came to a wait. */
  readonly end: string;
}
export type Program = Awaited<ReturnType<typeof programOf>>;

export async function programOf(plan: InstructionPlan) {
  const { module, table } = generateJavaScript(plan, {});
  // EVIDENCE: invariant: the generated module's default export is the program that its table describes.
  const loaded = (await import(
    `data:text/javascript;charset=utf-8,${encodeURIComponent(module)}`
  )) as { default: Parameters<typeof loadBuild>[2] };
  return loadBuild(plan, JSON.parse(JSON.stringify(table)), loaded.default);
}

const MOST_STEPS = 600;

/** A script may loop without an end, which only a limit on the time of the whole step ends. */
const inTime = createContext({ operate: null });
const operate = new Code("operate()");
function within<T>(work: () => T): T | "loops" {
  inTime["operate"] = work;
  try {
    // EVIDENCE: invariant: the code calls `work` and gives what it gave.
    return operate.runInContext(inTime, { timeout: 500 }) as T;
  } catch (error) {
    // (the error is of the other context, so it is no `Error` here)
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ERR_SCRIPT_EXECUTION_TIMEOUT"
    )
      return "loops";
    throw error;
  }
}

/** Plays a program. `answer` gives what the player does at each wait: null where time is to pass, or nobody answers. */
export function played(
  program: Program,
  globals: Globals,
  answer: (asks: boolean, buttons: readonly string[]) => Answer | null,
  isRestored: boolean,
): Played {
  let session: GeneratedRuntimeSession = createFreshGeneratedSession(
    program,
    { baseDelayMs: 1, delayPerWordMs: 0, delayPerCharacterMs: 0, globals },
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
      take(
        session.completeAction(
          { actionId, actionKind, interactionKind, payload: route.payload },
          {},
        ),
      );
      continue;
    }
    const now = view.currentSessionTimeMs;
    const next = Math.min(
      ...runtimeTimedWork(view).map(({ deadlineMs }) => Math.max(deadlineMs, now)),
    );
    if (next === Infinity) return { says, stop, end: "waits for nothing" };
    take(session.observeTime(next, []));
  }
  return { says, stop, end: "long" };
}
/** The answers one after the other: a text where the script asks, a press once its button is there. */
function inTurn(answers: readonly Answer[]): {
  readonly answer: (asks: boolean, buttons: readonly string[]) => Answer | null;
  readonly left: () => number;
} {
  let next = 0;
  return {
    answer: (asks, buttons) => {
      const answer = answers[next];
      const isTime =
        typeof answer === "string" ? asks : answer !== undefined && buttons.includes(answer.press);
      if (!isTime) return null;
      next += 1;
      return answer!;
    },
    left: () => answers.length - next,
  };
}
/** What is wrong with a play. `warned` are the lines where a warning of the checker stands. */
export function faultsOfPlay(
  program: Program,
  { answers, globals, says: words, stops }: Play,
  isRestored: boolean,
  warned: readonly number[],
): readonly string[] {
  const player = inTurn(answers);
  const { says, stop, end } = played(program, globals, player.answer, isRestored);
  const where = stop === null ? "nowhere" : `at line ${stop.line} with ${stop.code}`;
  // (a stop that is our own fault is never the one that an answer names)
  if (stop !== null && isOwnFault(stop)) return [`stops ${where}, our own fault`];
  const faults: string[] = [];
  if (words === null) {
    if (stop !== null && !warned.includes(stop.line)) faults.push(`stops ${where} unwarned`);
  } else {
    if (JSON.stringify(says) !== JSON.stringify(words)) faults.push(`says ${JSON.stringify(says)}`);
    const isRight =
      stop === null ? stops === null : stops?.code === stop.code && stops.lines.includes(stop.line);
    if (!isRight) faults.push(`stops ${where} (${stop?.message ?? "it ends"})`);
  }
  if (stop === null && end !== "halted") faults.push(`does not end: ${end}`);
  if (player.left() > 0) faults.push(`never takes the last ${player.left()} answers`);
  return faults;
}
