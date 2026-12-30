// What a play with `run.mjs --runtime` compares: the runtime's own reading of a plan. The code is the plan's as
// compiled, and the plan beside it a planted copy, so whatever differs is what `src/runtime/` forgot, or a shared answer
// it asks. A plan is played in the release form as `run.mjs` plays it, and in the debug form as the value trace's
// recorder plays a case (`recordTrace`): each check's digest of the trace and the variables' previews, the records at
// each stop, the last observation, and every event stop's view. The plan's random sites are compared beside them.
import path from "node:path";
import { pathToFileURL } from "node:url";

/**
 * How the debug form is played where a case names no modes of `recordTrace` itself. A case can also name `stepRun`,
 * which runs on from a step, and `attach`, which begins the trace later.
 */
const TRACED = ["run", "step", "event", "restore", "pause", "choose"];
const sourcesOf = (cases) => Object.entries(cases).map(([name, { files }]) => ({ name, files }));
/** The repository's cases of the value trace and of the event holds, each file's as a trace case. */
const TRACE_CASES = {
  "tests/runtime/chain/value-trace/cases": ({ TRACE_CASES }) => TRACE_CASES,
  "tests/runtime/chain/value-trace/decided-cases": ({ DECIDED_CASES }) => DECIDED_CASES,
  "tests/runtime/chain/event-holds.cases": ({ CASES }) => sourcesOf(CASES),
  "tests/runtime/chain/transfer-cleanup-holds.cases": ({ NAMED }) => sourcesOf(NAMED),
};

const importing = (tree) => (file) => import(pathToFileURL(path.join(tree, "dist", file)).href);

/** The cases of `TRACE_CASES` in `tree`, each `{ item, from }`. */
export async function traceCasesOf(tree) {
  const at = importing(tree);
  const found = [];
  for (const [file, listed] of Object.entries(TRACE_CASES))
    for (const item of listed(await at(`${file}.js`)))
      found.push({ item, from: `${file}.ts ${item.name}` });
  return found;
}

/** What of `tree`'s build these plays need; `text` writes a result down, `releases` are the release form's plays. */
export async function runtimeOf(tree, text, releases) {
  const at = importing(tree);
  const { generateJavaScript } = await at("src/compiler/javascript/generate.js");
  const { validatedPlanSha256 } = await at("src/runtime/debug/source-sidecar.js");
  const { loadBuild } = await at("src/runtime/chain/build.js");
  const { GeneratedRuntimeSession } = await at("src/runtime/chain/session.js");
  const { listRandomSites } = await at("src/runtime/random/random-control.js");
  const { playGenerated } = await at("tests/helpers/generated-play/generated-play.js");
  const { recordTrace } = await at("tests/helpers/value-trace/trace-parity.js");
  let stops = [];
  const { eventStop } = GeneratedRuntimeSession.prototype;
  GeneratedRuntimeSession.prototype.eventStop = function () {
    const stop = eventStop.call(this);
    if (stop !== null) stops.push(stop);
    return stop;
  };
  const generated = async (plan, options) => {
    const { module, table } = generateJavaScript(plan, options);
    const loaded = await import(
      `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
    );
    return { program: loaded.default, table };
  };
  const failed = (error) => `!${error.name}: ${error.message}`;
  return {
    /** The two forms of `plan`'s code. */
    codeOf: async (plan) => ({
      release: await generated(plan),
      debug: await generated(plan, { form: "debug" }),
    }),
    /** What each play of `plan` with `code` gives, as text by its name; `item` is what a trace case says beside its source. */
    plays: async (plan, code, item) => {
      const own = ({ program, table }) => ({
        program,
        table: { ...table, planSha256: validatedPlanSha256(plan) },
      });
      const given = {};
      const give = async (name, work) => {
        try {
          given[name] = text(await work());
        } catch (error) {
          given[name] = failed(error);
        }
      };
      await give("sites", () => listRandomSites(plan));
      for (const [name, how] of Object.entries(releases)) {
        const events = [];
        await give(name, async () => {
          const generate = () => ({ fixture: own(code.release) });
          const { ended } = await playGenerated({
            plan,
            events,
            generate,
            end: { answers: 60 },
            ...how,
          });
          return [ended, events];
        });
        if (given[name].startsWith("!")) given[name] += ` after ${text(events)}`;
      }
      const load = ({ program, table }) => loadBuild(plan, table, program);
      for (const mode of item.modes ?? TRACED) {
        stops = [];
        await give(`traced ${mode}`, () => [
          recordTrace(
            { presses: true, ...item },
            mode,
            load(own(code.debug)),
            load(own(code.release)),
          ),
          stops,
        ]);
      }
      return given;
    },
  };
}
