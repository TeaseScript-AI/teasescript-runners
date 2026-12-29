// Plays a plan of the armed test: what its runs are given, one run to its end, and which armed sites a wrong value met.
import { createContext, Script } from "node:vm";

import { builtModule } from "../probe/tree.mjs";

const list = (...items) => ({ kind: "list", items });
const object = (o) => ({
  kind: "object",
  properties: Object.entries(o).map(([name, value]) => ({ name, value })),
});
/** What a host may give: each global sees each of them, and so does each stored key but for `null`, which no store holds. */
export const HOST_VALUES = [
  4,
  "red",
  2.5,
  null,
  true,
  list(1, "a"),
  0,
  "",
  object({ n: 1, name: "x" }),
  list(),
  { kind: "dict", entries: [{ key: "a", value: 1 }] },
  false,
];
/** The answers of a run once its script's own are used up; one an ask does not take is passed over. */
const ANSWERS = [
  ["4", "Yes", "a", "4", "Yes", "b"],
  ["No", "red", "2", "No", "2.5", "No", "b"],
  ["Yes", "7", "No", "x", "Yes", "0", "No"],
];
export const MOST_MOVES = 200;
/** Real time, so far past any script that ends: a full machine must not turn one of the lists into an endless one. */
export const MOVE_MS = 20_000;

/**
 * The runs of a script: its own inputs, then the host values mixed over its globals and the `keys` it loads, each run
 * giving every name another one. A script that takes neither plays its three rows of answers.
 */
export function runsOf(inputs, keys) {
  const globals = Object.keys(inputs.globals ?? {});
  const own = { ...inputs, answers: [...(inputs.answers ?? []), ...ANSWERS[0]] };
  const count = globals.length + keys.length === 0 ? ANSWERS.length - 1 : HOST_VALUES.length;
  const value = (run, name) => HOST_VALUES[(run + name) % HOST_VALUES.length];
  return [
    own,
    ...Array.from({ length: count }, (_, run) => ({
      ...inputs,
      answers: ANSWERS[(run + 1) % ANSWERS.length],
      globals: Object.fromEntries(globals.map((name, at) => [name, value(run, at)])),
      storage: keys
        .map((key, at) => ({ key, value: value(run, globals.length + at) }))
        .filter((entry) => entry.value !== null),
    })),
  ];
}

/** What a play takes of a case (`../armed-test.mjs`' header); whether `inputs` give nothing else. */
export const takesInputs = ({ answers = [], ...others }) =>
  answers.every((answer) => typeof answer === "string") &&
  Object.keys(others).every((word) =>
    ["globals", "storage", "profile", "clock", "images"].includes(word),
  );

const limitScript = new Script("operate()");
const limitContext = createContext({ operate: null });
function limited(operate, moveMs) {
  limitContext.operate = operate;
  return limitScript.runInContext(limitContext, { timeout: moveMs });
}

/**
 * `(plan, inputs) => { stop, cut, endless, wrong, reached }` over the build at `dist`: the failure that ended the run,
 * whether it had more to do after `MOST_MOVES` or a move past `moveMs`, a message for each armed site a value did not fit,
 * and the sites whose check was called (a join in place that fits calls none). An armed check never ends the run.
 */
export async function playerOf(dist, armedName, moveMs) {
  const src = `${dist}/src`;
  const { createFreshGeneratedSession } = await builtModule(src, "runtime/chain/session.js");
  const { routeComposerText } = await builtModule(src, "interaction-completion.js");
  const { runtimeTimedWork } = await builtModule(src, "index.js");
  const { emittedBuild } = await builtModule(`${dist}/tests/helpers`, "type-core/emitted-build.js");

  const watched = (plan, wrong, reached) => {
    const build = emittedBuild(plan);
    const program = (rt, stops) => {
      const typeCheck = (check, place, value) => {
        const name = armedName(check);
        if (name === null) return rt.typeCheck(check, place, value);
        reached.add(name);
        try {
          rt.typeCheck(check, place, value);
        } catch (error) {
          if (error?.code !== "TSR058") throw error;
          if (!wrong.has(name)) wrong.set(name, error.message.replace(check.place, "its place"));
        }
        return value;
      };
      return build.program(Object.create(rt, { typeCheck: { value: typeCheck } }), stops);
    };
    return { ...build, program };
  };

  return function play(plan, { answers = [], globals, storage, profile, clock }) {
    const wrong = new Map();
    const reached = new Set();
    const session = createFreshGeneratedSession(watched(plan, wrong, reached), {
      baseDelayMs: 0,
      delayPerWordMs: 0,
      delayPerCharacterMs: 0,
      ...(globals === undefined ? {} : { globals }),
      ...(storage === undefined ? {} : { scriptStorage: storage }),
      ...(profile === undefined ? {} : { playerProfile: profile }),
      ...(clock === undefined ? {} : { wallClockMs: Date.parse(clock) }),
    });
    const left = [...answers];
    const pressed = new Map();
    let stop = null;
    const heard = (moved) => {
      stop ??= moved.events.find(({ kind }) => kind === "runtimeFailure") ?? null;
      return moved;
    };

    /** Gives the ask the next answer it takes; whether one was taken. */
    const answered = (action) => {
      while (action?.kind === "interaction" && left.length > 0) {
        const route = routed(action, left.shift());
        if (route?.kind !== "complete") continue;
        const { actionId, kind: actionKind, interactionKind } = action;
        const reply = { actionId, actionKind, interactionKind, payload: route.payload };
        const done = session.completeAction(reply, { capturedMedia: { holds: () => true } });
        if (heard(done).outcome.kind === "completed") return true;
        if (stop !== null) return true;
      }
      return false;
    };
    const routed = (action, text) => {
      try {
        return routeComposerText(action, text);
      } catch {
        return null; // (an ask no text answers)
      }
    };
    /** Presses a shown button, each twice, so that its block also runs after itself; whether one took the press. */
    const pressedOne = () => {
      const button = session
        .permanentButtonProjection()
        .find(({ busy, buttonId }) => !busy && (pressed.get(buttonId) ?? 0) < 2);
      if (button === undefined) return false;
      pressed.set(button.buttonId, (pressed.get(button.buttonId) ?? 0) + 1);
      return heard(session.pressPermanentButton(button.buttonId)).outcome.kind === "pressed";
    };

    /** One move of the play; whether there is another. */
    const moved = () => {
      heard(limited(() => session.run(), moveMs));
      const view = session.view();
      if (stop !== null || view.status !== "waiting") return false;
      if (answered(view.foregroundAction) || pressedOne()) return stop === null;
      const due = runtimeTimedWork(view).map(({ deadlineMs }) => deadlineMs);
      if (due.length === 0) return false;
      heard(session.observeTime(Math.max(view.currentSessionTimeMs, Math.min(...due)), []));
      return stop === null;
    };
    let moves = 0;
    let endless = false;
    try {
      while (moves < MOST_MOVES && moved()) moves += 1;
    } catch (error) {
      if (error?.code !== "ERR_SCRIPT_EXECUTION_TIMEOUT") throw error;
      endless = true;
    }
    return { stop, cut: moves === MOST_MOVES, endless, wrong, reached };
  };
}
