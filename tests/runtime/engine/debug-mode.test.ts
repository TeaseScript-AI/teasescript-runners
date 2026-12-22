import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import { RuntimeDebugContext } from "../../../src/runtime/debug/debug-trace.js";
import { debugBuild, freshPlay } from "../../helpers/runtime/emitted-play.js";
import { saidTexts } from "../../helpers/type-core/emitted-build.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The protected `debugMode` (V30 §38) reads the session's Debug state, which only the host changes, as a recorded
// input between commands. Each read and the switch's refusals: `tests/compiler-javascript/debug-mode.test.ts` and
// `tests/runtime/chain/debug-mode.test.ts`.

function answer(session: GeneratedRuntimeSession, text: string, debugTrace?: RuntimeDebugContext) {
  const action = session.view().foregroundAction;
  assert.ok(action?.kind === "interaction");
  return session.completeAction(
    {
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: "text",
      payload: { kind: "submittedText", submittedText: text },
    },
    debugTrace === undefined ? {} : { debugTrace },
  );
}

// The accepted example: Debug lets a tester past a line they would have to type exactly.
const TYPED_LINE = `let line = "I will follow the instructions."
let completed = false
while not completed {
    say line, instant
    let answer = askText "Type the line exactly"
    if answer == line or debugMode {
        completed = true
    } else {
        say "Try again.", instant
    }
}
say "Line completed.", instant
exit
`;

test("the Debug state starts as the host gives it and survives a save round trip", async () => {
  const source = 'let reply = askText "Anything"\nsay "Debug: ${debugMode}", instant\nexit';
  const { session, restore } = await freshPlay(source, { debugMode: true });
  session.run();
  const restored = restore(session.exportSave());
  assert.equal(restored.view().debugMode, true);
  answer(restored, "x");
  assert.deepEqual(saidTexts(restored.run().events), ["Debug: true"]);
  // Options arrive as external data.
  await assert.rejects(freshPlay(source, JSON.parse('{ "debugMode": "yes" }')), {
    name: "TypeError",
    message: "debugMode must be a boolean.",
  });
});

test("a traced session's switch lets the answer past and keeps the value trace's history", async () => {
  const session = createFreshGeneratedSession(await debugBuild(TYPED_LINE), {});
  const trace = new RuntimeDebugContext();
  session.run({ debugTrace: trace });
  answer(session, "no", trace);
  session.run({ debugTrace: trace });
  // The trace's history before the switch: its epoch and every record it retains.
  const before = trace.status();
  const records = new Map<number, unknown>();
  for (let id = before.firstRecord!; id <= before.lastRecord!; id += 1)
    records.set(id, trace.record(id));
  assert.ok(records.size > 0);

  assert.deepEqual(session.setDebugMode(true), {
    events: [],
    outcome: { kind: "set", enabled: true },
  });
  answer(session, "no", trace);
  assert.deepEqual(saidTexts(session.run({ debugTrace: trace }).events), ["Line completed."]);
  // The trace continues the epoch that Start began, with the records from before the switch.
  assert.equal(trace.status().epoch, before.epoch);
  assert.equal(trace.status().firstRecord, before.firstRecord);
  for (const [id, record] of records) assert.deepEqual(trace.record(id), record, `record ${id}`);
});

function diagnostics(source: string, options: Parameters<typeof compileSource>[1] = {}) {
  return compileSource(source, options).diagnostics.map((diagnostic) => diagnostic.message);
}

test("debugMode is a protected boolean that a script can read but not declare or assign", () => {
  const conflict =
    "Declaration 'debugMode' conflicts with a protected TeaseScript name. Choose another name, such as 'debugModeValue'.";
  assert.deepEqual(diagnostics("let debugMode = true\nexit"), [conflict]);
  assert.deepEqual(diagnostics("function check(debugMode) {\n    return 1\n}\nexit"), [conflict]);
  assert.deepEqual(diagnostics('for debugMode in [1, 2] {\n    say "x"\n}\nexit'), [conflict]);
  assert.deepEqual(diagnostics("debugMode = true\nexit"), [
    "Cannot assign to 'debugMode', which is read-only.",
  ]);
  assert.deepEqual(diagnostics("exit", { globals: ["debugMode"] }), [
    "Configured name 'debugMode' conflicts with a protected TeaseScript name.",
  ]);
  assert.equal(diagnostics("let shown: string = debugMode\nexit").length, 1);
  // A property of that name is an ordinary property.
  assert.deepEqual(
    diagnostics('let settings = { debugMode: 1 }\nsay "${settings.debugMode}"\nexit'),
    [],
  );
});
