import assert from "node:assert/strict";
import test, { before } from "node:test";
import { effectScope, nextTick, ref, shallowRef } from "vue";

import { sourceLine } from "../../player/debug/random-draw-code.js";
import { createSourcePosition, createSourceSpan } from "../../src/source.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import type { PlayerSession } from "../../player/runtime/runtime-view.js";

// What the stop dialog tells of a failure beside its words: the line it stopped at, the report of a fault of ours, and
// how long the page keeps that fault once its session is left.

let useStoppedLine: typeof import("../../player/vue/src/start-and-end/useStoppedLine.js").useStoppedLine;
let useLeftFault: typeof import("../../player/vue/src/start-and-end/useLeftFault.js").useLeftFault;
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

test("a report names the package of a Tease without a title and says when the build is unknown", () => {
  const fault = {
    title: "The Playroom ran into an error",
    tease: "evening",
    failure: FAILURE,
    callPath: null,
    build: { commit: null, dirty: null, mode: null, appVersion: null },
  };
  assert.equal(
    faultReport(fault),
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
    left.value = { failure: FAILURE, calls: [] };
    session.value = null;
    assert.equal(left.value.failure, FAILURE, "leaving the session took its report");
    if (next === "session") session.value = shown;
    else hostError.value = "TypeError";
    assert.equal(left.value, null);
  }
});
