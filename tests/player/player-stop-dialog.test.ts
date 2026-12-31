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
let useFailingSource: typeof import("../../player/vue/src/start-and-end/useStoppedLine.js").useFailingSource;
let useLeftFault: typeof import("../../player/vue/src/start-and-end/useLeftFault.js").useLeftFault;
let useStopDialog: typeof import("../../player/vue/src/start-and-end/useStopDialog.js").useStopDialog;
let faultReport: typeof import("../../player/vue/src/start-and-end/fault-report.js").faultReport;
before(async () => {
  const load = (name: string) => loadPlayerModule(`player/vue/src/start-and-end/${name}.ts`);
  // EVIDENCE: validation: Vite loaded the real source module; this is its export.
  ({ useStoppedLine, useFailingSource } = (await load("useStoppedLine")) as {
    useStoppedLine: typeof useStoppedLine;
    useFailingSource: typeof useFailingSource;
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
    const colours = line.value;
    for (const shows of [false, true]) {
      shown.value = shows;
      await nextTick();
      await nextTick();
      assert.deepEqual([line.value, asked], [colours, ["sourceLine"]], "folding lost the colours");
    }
  }
});

const FACTS = { failure: FAILURE, calls: [], tease: "evening", source: async () => SOURCE };

test("the failing file's text is asked for as the dialog opens; one that comes while its details are open shows the next time they are opened (#6047)", async (context) => {
  const settled = () => new Promise<void>((resolve) => setImmediate(resolve));
  for (const late of [false, true]) {
    const [open, detailsOpen] = [ref(false), ref(false)];
    const answer = Promise.withResolvers<string | null>();
    let asked = 0;
    const facts = { ...FACTS, source: () => ((asked += 1), answer.promise) };
    const scope = effectScope();
    context.after(() => scope.stop());
    const source = scope.run(() =>
      useFailingSource(() => (open.value ? facts : null), detailsOpen),
    )!;
    assert.equal(asked, 0);
    open.value = true;
    await nextTick();
    assert.equal(asked, 1, "asked before the details are opened");
    detailsOpen.value = late;
    answer.resolve(SOURCE);
    await settled();
    assert.equal(source.value, late ? null : SOURCE);
    detailsOpen.value = !late;
    assert.equal(source.value, SOURCE);
    detailsOpen.value = true;
    assert.equal(source.value, SOURCE);
  }
});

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
  const { opening, open, ask, closed } = dialog;
  const shown = () => opening.value && { stop: opening.value.stop, open: open.value };
  /** Lets the dialog that shows begin to close, and gives its key, with which `closed` says that it is gone. */
  const close = () => {
    open.value = false;
    return opening.value!.key;
  };
  return { ask, close, closed, set, shown, told };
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
  const { ask, close, closed, set, shown, told } = stopDialog(context);
  const first = lost("first");
  await set({ left: LEFT });
  ask("left");
  await set({ loss: first });
  ask("loss");
  assert.deepEqual(shown(), { stop: LEFT, open: true });
  await closed(close(), false);
  assert.deepEqual(shown(), { stop: first, open: true });
  // Start again ends the offer; the attempt fails while the dialog fades, with the same error and then a new one.
  const retried = close();
  await set({ loss: null });
  assert.equal(shown()?.stop, first, "the fading dialog lost its stop");
  await set({ loss: first });
  ask("loss");
  const second = lost("second");
  await set({ loss: second });
  ask("loss");
  assert.equal(shown()?.stop, first, "the fading dialog took another stop");
  await closed(retried, true);
  assert.deepEqual(shown(), { stop: second, open: true });
  // What the gone dialog still says reaches no other.
  await closed(retried, false);
  assert.deepEqual(shown(), { stop: second, open: true });
  // An offer the player dismissed stays the page's.
  await closed(close(), false);
  ask("left");
  const fading = close();
  ask("left");
  await closed(fading, false);
  assert.deepEqual(shown(), { stop: LEFT, open: true }, "asked for as it fades, a stop stays shut");
  const again = close();
  assert.notEqual(again, fading, "the stop did not open a dialog of its own");
  await closed(again, false);
  assert.equal(shown(), null);
  assert.deepEqual(
    told.filter((entry) => entry !== "open" && entry !== "closed"),
    ["dismissed left", "dismissed loss", "gone", "dismissed left", "dismissed left", "gone"],
  );
});

test("an open stop dialog takes its failure's later facts; one that its stop ended or that handed over dismisses nothing", async (context) => {
  const { ask, close, closed, set, shown, told } = stopDialog(context);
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
  assert.deepEqual(shown(), { stop: failure(1, later), open: true });
  await set({ failure: failure(2) });
  ask("failure");
  assert.deepEqual(shown(), { stop: failure(1, later), open: false });
  await closed(close(), false);
  assert.deepEqual(shown(), { stop: failure(2), open: true });
  await closed(close(), true);
  assert.deepEqual([shown(), told], [null, ["open", "closed", "open", "closed"]]);
  ask("failure");
  await set({ failure: null });
  await closed(close(), false);
  assert.deepEqual([shown(), told.slice(4)], [null, ["open", "closed"]]);
});
