import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, nextTick, ref, shallowRef } from "vue";

import { sourceLine } from "../../player/debug/random-draw-code.js";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";
import type { Stop, StopKind } from "../../player/vue/src/start-and-end/useStopDialog.js";

// What the stop dialog tells of a failure beside its words: the line it stopped at, the report of a fault of ours, and
// how long the page keeps that fault once its session is left.

let useStoppedLine: typeof import("../../player/vue/src/start-and-end/useStoppedLine.js").useStoppedLine;
let useLeftFault: typeof import("../../player/vue/src/start-and-end/useLeftFault.js").useLeftFault;
let useStopDialog: typeof import("../../player/vue/src/start-and-end/useStopDialog.js").useStopDialog;
let faultReport: typeof import("../../player/vue/src/start-and-end/fault-report.js").faultReport;
before(async () => {
  const load = (name: string) => loadPlayerModule(`player/vue/src/start-and-end/${name}.ts`);
  // EVIDENCE: validation: Vite loaded the real source module; this is its export.
  ({ useStoppedLine } = (await load("useStoppedLine")) as {
    useStoppedLine: typeof useStoppedLine;
  });
  // EVIDENCE: validation: as above.
  ({ useLeftFault } = (await load("useLeftFault")) as { useLeftFault: typeof useLeftFault });
  // EVIDENCE: validation: as above.
  ({ faultReport } = (await load("fault-report")) as { faultReport: typeof faultReport });
  // EVIDENCE: validation: as above.
  ({ useStopDialog } = (await load("useStopDialog")) as { useStopDialog: typeof useStopDialog });
});

const SOURCE = 'say """\n    You get ${1 / zero} points for that.\n    """';
const at = SOURCE.indexOf("1 / zero");
const FAILURE = {
  code: "TSR036",
  message: "Division by zero.",
  path: "main.tease",
  span: createSourceSpan(
    createSourcePosition(at, 1, 14),
    createSourcePosition(at + "1 / zero".length, 1, 22),
  ),
};

test("the line a session stopped at shows at once, then in its file's colours, marked at a script error alone", async (context) => {
  for (const marked of [true, false]) {
    const scope = effectScope();
    context.after(() => scope.stop());
    const shown = ref(false);
    const asked: unknown[] = [];
    // EVIDENCE: fixture: the composable sends its one request and nothing else.
    const engine = {
      request: async (op: string, args: { source: string; line: number }) => {
        asked.push(op);
        return { result: sourceLine(args.source, args.line) };
      },
    } as never;
    const line = scope.run(() =>
      useStoppedLine({
        failure: () => FAILURE,
        source: () => SOURCE,
        marked: () => marked,
        engine: () => engine,
        shown: () => shown.value,
      }),
    )!;
    const marks = () => line.value!.segments.filter(({ mark }) => mark).map(({ text }) => text);
    const text = () => line.value!.segments.map((segment) => segment.text).join("");
    assert.equal(text(), "You get ${1 / zero} points for that.");
    assert.deepEqual(marks().join(""), marked ? "1 / zero" : "");
    assert.deepEqual(asked, [], "the closed details asked the engine for colours");
    shown.value = true;
    await nextTick();
    await nextTick();
    assert.equal(text(), "You get ${1 / zero} points for that.");
    assert.deepEqual(marks().join(""), marked ? "1 / zero" : "");
    // Alone the line would read as code, with a name first.
    assert.deepEqual(line.value!.segments[0], { text: "You get ", kind: "string", mark: false });
  }
});

const FACTS = { failure: FAILURE, calls: [], tease: "evening", source: SOURCE };

test("a report names the Tease, the place and the error, and says when the build is unknown", () => {
  const build = { commit: null, dirty: null, mode: null, appVersion: null };
  assert.equal(
    faultReport("The Playroom ran into an error", FACTS, build),
    [
      "The Playroom ran into an error",
      "Tease: evening",
      "Stopped at main.tease, line 2",
      "TSR036: Division by zero.",
      "Build: unknown",
    ].join("\n"),
  );
});

test("a fault whose session was left stays until a session shows or the Playroom itself fails", () => {
  // EVIDENCE: fixture: only whether a session shows is read.
  const shown = {} as PlayerSession;
  for (const next of ["session", "error"]) {
    const session = shallowRef<PlayerSession | null>(shown);
    const hostError = ref<string | null>(null);
    const left = useLeftFault(session, hostError);
    left.value = FACTS;
    session.value = null;
    assert.equal(left.value, FACTS, "leaving the session took its report");
    if (next === "session") session.value = shown;
    else hostError.value = "TypeError";
    assert.equal(left.value, null);
  }
});

/** The one stop dialog over a page whose standing stops the test sets, with what the page was told. */
function stopDialog(context: TestContext) {
  type Standing = Partial<Record<StopKind, Stop | null>>;
  const standing = shallowRef<Standing>({});
  const told: string[] = [];
  const scope = effectScope();
  context.after(() => scope.stop());
  const dialog = scope.run(() =>
    useStopDialog({
      standing: (kind) => standing.value[kind] ?? null,
      opened: (open) => told.push(open ? "open" : "closed"),
      dismissed: (stop) => void told.push(`dismissed ${stop.kind}`),
      gone: () => told.push("gone"),
    }),
  )!;
  const set = async (stops: Standing) => {
    standing.value = { ...standing.value, ...stops };
    await nextTick();
  };
  return { ...dialog, set, told };
}
const lost = (message: string): Stop => {
  const error = { name: "Error", message };
  return {
    kind: "loss",
    occurrence: error,
    error,
    offer: "start",
    after: null,
    workerLoss: null,
    sessionShown: false,
  };
};
const LEFT: Stop = { kind: "left", occurrence: FACTS, facts: FACTS };

test("the stop dialog keeps to the stop its opener named until it is gone; one asked for meanwhile opens its own", async (context) => {
  const { opening, open, ask, closed, set, told } = stopDialog(context);
  const first = lost("first");
  await set({ left: LEFT });
  ask("left");
  await set({ loss: first });
  ask("loss");
  assert.deepEqual([opening.value, open.value], [{ key: 1, stop: LEFT }, true]);
  open.value = false;
  await closed(1, false);
  assert.deepEqual([opening.value, open.value], [{ key: 2, stop: first }, true]);
  // Start again ends the offer; the attempt fails while the dialog fades, with the same error and then a new one.
  open.value = false;
  await set({ loss: null });
  assert.equal(opening.value?.stop, first, "the fading dialog lost its stop");
  await set({ loss: first });
  ask("loss");
  const second = lost("second");
  await set({ loss: second });
  ask("loss");
  assert.equal(opening.value?.stop, first, "the fading dialog took another stop");
  await closed(2, true);
  assert.deepEqual([opening.value, open.value], [{ key: 3, stop: second }, true]);
  // What the gone dialog still says reaches no other.
  await closed(2, false);
  assert.equal(opening.value?.key, 3);
  // An offer the player dismissed stays the page's.
  open.value = false;
  await closed(3, false);
  ask("left");
  open.value = false;
  ask("left");
  await closed(4, false);
  assert.equal(opening.value?.key, 5, "asked for again as it fades, a stop does not open");
  open.value = false;
  await closed(5, false);
  assert.equal(opening.value, null);
  assert.deepEqual(
    told.filter((entry) => entry !== "open" && entry !== "closed"),
    ["dismissed left", "dismissed loss", "gone", "dismissed left", "dismissed left", "gone"],
  );
});

test("an open stop dialog takes its failure's later facts; one that its stop ended or that handed over dismisses nothing", async (context) => {
  const { opening, open, ask, closed, set, told } = stopDialog(context);
  const failure = (occurrence: number, facts = FACTS): Stop => ({
    kind: "failure",
    occurrence,
    facts,
    debugAvailable: false,
  });
  await set({ failure: failure(1) });
  ask("failure");
  const later = { ...FACTS, tease: "with its calls" };
  await set({ failure: failure(1, later) });
  assert.deepEqual(opening.value, { key: 1, stop: failure(1, later) });
  await set({ failure: failure(2) });
  ask("failure");
  assert.equal(open.value, false, "the dialog went on to a later failure");
  assert.deepEqual(opening.value?.stop, failure(1, later));
  await closed(1, false);
  assert.deepEqual(opening.value, { key: 2, stop: failure(2) });
  open.value = false;
  await closed(2, true);
  assert.deepEqual([opening.value, told], [null, ["open", "closed", "open", "closed"]]);
});
