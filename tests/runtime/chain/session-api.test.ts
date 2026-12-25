import assert from "node:assert/strict";
import baseTest from "node:test";

import type { CompileOptions } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  type GeneratedBuild,
  loadBuild,
  type ProgramFunction,
} from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRunResult,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { AMSTERDAM } from "../../helpers/runtime/temporal-fixtures.js";
import { skipping } from "../../helpers/core-refusals.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";

const test = skipping(baseTest, import.meta.url);

// What a session of generated code publishes and accepts (docs/runtime/EXECUTION.md#runtime-sessions): frozen results
// and projections, sessions only from the factories, no operation inside another, step work that does not grow with
// unchanged state, deep values, a fork's host functions, the listed host operations' outcomes, and the call stack and
// presentation a host reads.

const IMMEDIATE = { seed: 5, baseDelayMs: 0, delayPerWordMs: 0, delayPerCharacterMs: 0 } as const;

const CHOICE_LOOP = `let rounds = 0
while rounds < 100 {
    let picked = askChoice "left", "right"
    rounds += 1
    say "Round \${rounds}: \${picked}", instant
    wait 1 s
}
exit
`;

/** The build the generator makes of `source`, which gives `warnings`. */
async function generated(
  source: string,
  options: CompileOptions = {},
  warnings: readonly string[] = [],
): Promise<GeneratedBuild<GeneratedLibrary>> {
  const plan = compileValidPlan(source, options, warnings);
  const { module, table } = generateJavaScript(plan);
  const imported: unknown = await import(
    `data:text/javascript;base64,${Buffer.from(module).toString("base64")}`
  );
  assert.ok(typeof imported === "object" && imported !== null && "default" in imported);
  // EVIDENCE: `PROGRAM_HEAD` writes `program(rt)` as the module's default export.
  return loadBuild(plan, table, imported.default as ProgramFunction<GeneratedLibrary>);
}

/** A fresh session of `source`'s build; `source` gives `warnings`. */
async function fresh(
  source: string,
  options: FreshRuntimeOptions = IMMEDIATE,
  compile: CompileOptions = {},
  builtins?: Parameters<typeof createFreshGeneratedSession>[2],
  warnings: readonly string[] = [],
): Promise<GeneratedRuntimeSession> {
  return createFreshGeneratedSession(await generated(source, compile, warnings), options, builtins);
}

function choiceRequest(session: GeneratedRuntimeSession, optionIndex: number) {
  const action = session.view().foregroundAction;
  assert.equal(action?.kind, "interaction");
  return {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "selectedOption", optionIndex },
  };
}

const said = (result: GeneratedRunResult) =>
  result.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));

const EVERY_OUTPUT = `let note = say "# Plan\\n- **first** step\\n- [docs](https://example.com)\\n> keep \`calm\`", instant
showPermanentButton "Add one" {
    note.text = "*pressed*"
}
let music = playAudio async "music.mp3"
let clip = playVideo async repeat "clip.mp4"
timer async 2 s {
    music.stop()
}
say "Read this slowly", 1 s
let picked = askChoice "left", "right", "up"
if picked == "right" {
    note.text = "picked \${picked}"
}
wait 5 s
exit
`;

function objectsOf(root: unknown): Set<object> {
  const seen = new Set<object>();
  const pending = [root];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value !== "object" || value === null || seen.has(value)) continue;
    seen.add(value);
    pending.push(...Object.values(value));
  }
  return seen;
}

test("results and projections are deeply frozen and stay as published after later operations", async () => {
  const session = await fresh(EVERY_OUTPUT);
  // Deeply frozen output cannot share a mutable object with the session's state, which later operations change.
  const held: [unknown, string][] = [];
  const hold = (value: unknown) => {
    for (const object of objectsOf(value)) assert.ok(Object.isFrozen(object));
    held.push([value, JSON.stringify(value)]);
  };
  const eventKinds = new Set<string>();
  const publish = <R extends GeneratedRunResult>(result: R): R => {
    hold(result);
    hold(session.stageProjection());
    hold(session.mediaPlaybackProjection());
    hold(session.permanentButtonProjection());
    hold(session.view());
    for (const event of result.events)
      eventKinds.add(
        event.kind === "actionRequested" ? `request ${event.action.kind}` : event.kind,
      );
    return result;
  };
  const observe = (nowMs: number) => {
    const reports = session
      .view()
      .backgroundActions.flatMap((action) =>
        action.kind === "media" && action.media.loaded && action.media.state === "running"
          ? [{ mediaId: action.media.mediaId, segment: action.media.segment, progressMs: nowMs }]
          : [],
      );
    publish(session.observeTime(nowMs, reports));
  };
  const load = (mediaId: number, durationMs: number) =>
    publish(session.reportMediaLoad(mediaId, { kind: "loaded", durationMs }));
  const run = () => publish(session.run());

  run();
  load(1, 10_000);
  run();
  load(2, 4_000);
  run();
  observe(1_000);
  run();
  publish(session.pressPermanentButton(1));
  run();
  observe(2_500);
  run();
  const completed = publish(session.completeAction(choiceRequest(session, 1)));
  // The outcome and its event hold equal settlements.
  const completion = completed.events.find((event) => event.kind === "actionCompleted");
  assert.ok(completion?.kind === "actionCompleted" && completed.outcome.kind === "completed");
  assert.deepEqual(completed.outcome.settlement, completion.settlement);
  run();
  observe(8_000);
  run();
  assert.equal(session.view().status, "halted");
  assert.deepEqual([...eventKinds].sort(), [
    "actionCompleted",
    "exit",
    "messageUpdated",
    "permanentButtonPressed",
    "playerTranscript",
    "request chatPacingGate",
    "request delay",
    "request interaction",
    "request media",
    "request mediaPlayback",
    "request permanentButton",
    "request timer",
    "say",
  ]);
  for (const [value, json] of held) assert.equal(JSON.stringify(value), json);
});

test("a session comes only from the factories", async () => {
  const session = await fresh(CHOICE_LOOP);
  assert.throws(() => Reflect.construct(session.constructor, [Symbol("GeneratedRuntimeSession")]), {
    name: "TypeError",
    message: /createFreshGeneratedSession/,
  });
});

test("an operation cannot start while another operation of its session runs", async () => {
  const holder: { session: GeneratedRuntimeSession | null } = { session: null };
  const reenter = () => {
    holder.session!.view();
    return 1;
  };
  holder.session = await fresh(
    "let value = reenter()\nsay value\nexit",
    IMMEDIATE,
    { builtins: ["reenter"] },
    { reenter },
  );
  const ran = holder.session.run();
  // The host function's call into its own session is refused, which fails the script with TSR012, and nothing after it
  // runs.
  const failure = holder.session.view().failure;
  assert.equal(failure?.code, "TSR012");
  assert.match(failure.message, /cannot start while another one runs/);
  assert.deepEqual(said(ran), []);
});

test("an ordinary session step captures and validates only its new input", async () => {
  // Diagnostic scale evidence, not a capacity contract: the work of one step must not grow with unchanged state.
  const work = async (width: number) => {
    const session = await fresh(
      `let payload = []\nfor index in 1..=${width} {\n    payload.add({ index: index, text: "item \${index}" })\n}\n${CHOICE_LOOP}`,
    );
    session.run();
    const request = choiceRequest(session, 1);
    return withValidationTestStatistics((statistics) => {
      session.completeAction(request);
      session.run();
      session.observeTime(1_000, []);
      session.run();
      return statistics().counts;
    });
  };
  const narrow = await work(4);
  assert.equal(narrow.continuationAnalyses ?? 0, 0);
  assert.deepEqual(await work(2_000), narrow);
});

test("a kept settled media or timer handle does not make a session step walk unrelated values", async () => {
  // Diagnostic scale evidence, not a capacity contract: the work of one step must not grow with the size of a large
  // value walked beside the handle, nor with the number of values or retained scopes after the variable that holds it.
  const work = async (source: string, globals: NonNullable<FreshRuntimeOptions["globals"]>) => {
    const session = await fresh(
      source,
      { ...IMMEDIATE, globals },
      { globals: Object.keys(globals) },
    );
    session.run();
    if (session.view().backgroundActions.some((action) => action.kind === "media")) {
      session.reportMediaLoad(1, { kind: "loaded", durationMs: 1_000 });
      session.run();
    }
    return withValidationTestStatistics((statistics) => {
      session.observeTime(1);
      session.run();
      const { settledMedia, settledTimers } = session.inspectState().state;
      assert.equal(settledMedia.length + settledTimers.length, 1);
      return statistics().counts;
    });
  };
  const payload = (width: number) => ({
    payload: { kind: "list" as const, items: Array.from({ length: width }, (_, index) => index) },
  });
  const separate = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, index) => [`value${index}`, index]));
  for (const start of ['playAudio async "a.mp3"', "timer async 5 s"]) {
    const inList = `global keeper: list = []\nkeeper.add(${start})\nkeeper[0].stop()\nwait 1000 s\nexit`;
    const narrow = await work(inList, payload(4));
    assert.ok((narrow.recordReachVisits ?? 0) > 0);
    assert.deepEqual(await work(inList, payload(2_000)), narrow);
    const inVariable = `let keeper = ${start}\nkeeper.stop()\nwait 1000 s\nexit`;
    assert.deepEqual(await work(inVariable, separate(2_000)), await work(inVariable, separate(4)));
  }
  // Each pending timer keeps the scope of the call that started it.
  const retained = (count: number) =>
    [
      "function register(n: integer) {",
      "  let captured = n",
      "  timer async 1000 s {",
      "    let seen = captured",
      "  }",
      "}",
      'let keeper = playAudio async "a.mp3"',
      "keeper.stop()",
      "let i = 0",
      `while i < ${count} {`,
      "  register(i)",
      "  i += 1",
      "}",
      "wait 1000 s",
      "exit",
    ].join("\n");
  assert.equal(
    (await work(retained(2_000), {})).recordReachVisits,
    (await work(retained(4), {})).recordReachVisits,
  );
});

test("a host value nested 1,500 levels deep is published in its storage request, saved and forked", async () => {
  const depth = 1_500;
  // (from the host: a value the script saves nests no deeper than `compiler.core-value-depth`, a host value's any depth)
  let incoming: SerializableRuntimeValue = 1;
  for (let level = 0; level < depth; level += 1)
    incoming = { kind: "object", properties: [{ name: "item", value: incoming }] };
  const session = await fresh(
    'save incoming as "deep"\nexit',
    { ...IMMEDIATE, persistentScriptStorage: true, globals: { incoming } },
    { globals: ["incoming"] },
  );
  // The persistent save waits for the host's acknowledgement.
  const ran = session.run();
  assert.deepEqual(
    ran.events.map((event) => (event.kind === "actionRequested" ? event.action.kind : event.kind)),
    ["storageWrite"],
  );
  assert.equal(session.view().foregroundAction?.kind, "storageWrite");
  // The request holds the whole value, walked here without recursion.
  const request = ran.events[0]!;
  assert.ok(request.kind === "actionRequested" && request.action.kind === "storageWrite");
  let value: unknown = request.action.value;
  for (let level = 0; level < depth; level += 1) {
    // EVIDENCE: invariant: a published object value is `{ kind: "object", properties: [{ name, value }] }`.
    const object = value as {
      kind: string;
      properties: readonly { name: string; value: unknown }[];
    };
    assert.ok(object.kind === "object" && object.properties[0]?.name === "item", `level ${level}`);
    value = object.properties[0].value;
  }
  assert.equal(value, 1);
  // Compared as save text: node:assert itself recurses through nested values.
  assert.equal(session.fork().exportSave(), session.exportSave());
});

test("a fork calls its parent's host functions", async () => {
  // The host function's answer comes from outside the script, so the say checks it when it runs.
  const parent = await fresh(
    'wait 1 s\nlet value = answer()\nsay "${value}", instant\nexit',
    IMMEDIATE,
    { builtins: ["answer"] },
    { answer: () => 42 },
    ["TSV042"],
  );
  parent.run();
  for (const session of [parent.fork(), parent]) {
    session.observeTime(1_000);
    assert.deepEqual(said(session.run()), ["42"]);
  }
});

test("the listed host operations are refused or accepted with their outcomes", async () => {
  const start = 1_700_000_000_000;
  const session = await fresh(
    `let count = 0
showPermanentButton "Add one" {
    count += 1
    say "count \${count}"
}
let beat = playAudio(file: "beat.mp3", async: true)
let settings = askForm "Settings", fields: {
    enabled: { value: false, description: "Turn it on" },
    intensity: ["Low", "High"]
}, submit: "Continue"
say "level \${settings.intensity}"
exit
`,
    { ...IMMEDIATE, wallClockMs: start },
  );
  const outcomes: string[] = [];
  const outcome = (result: { readonly outcome: { readonly kind: string } }) =>
    outcomes.push(result.outcome.kind);
  const form = () => session.view().foregroundAction!.actionId;
  const update = (fieldId: string, optionIndex: number) => ({
    actionId: form(),
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "select", fieldId, optionIndex },
  });

  // The script waits for its audio to load; a click before the form opens must wait for execution.
  session.run();
  outcome(session.reportMediaLoad(99, { kind: "loaded", durationMs: 1 }));
  outcome(session.reportMediaLoad(1, { kind: "loaded", durationMs: 5_000 }));
  outcome(session.pressPermanentButton(1));
  session.run();
  outcome(session.pressPermanentButton(99));
  outcome(session.pressPermanentButton(1));
  session.run();
  outcome(session.updateInteraction(update("missing", 0)));
  outcome(session.updateInteraction(update("intensity", 1)));
  outcome(session.applyExternalStorageEdit({ key: "" }));
  outcome(session.applyExternalStorageEdit({ key: "level", value: 7 }));
  outcome(session.recordContinueCapture({ wallClockMs: "soon" }));
  outcome(session.recordContinueCapture({ wallClockMs: start + 60_000 }));
  outcome(
    session.completeAction({
      actionId: form(),
      actionKind: "interaction",
      interactionKind: "form",
      payload: { kind: "submit" },
    }),
  );
  outcome(session.observeTime(1_000, [{ mediaId: 1, segment: 0, progressMs: 1_000 }]));
  session.run();
  assert.equal(session.view().status, "halted");
  // The listed refusals and accepted outcomes, in call order.
  assert.deepEqual(outcomes, [
    "unknownMedia",
    "accepted",
    "executionPending",
    "unknownButton",
    "pressed",
    "invalidPayload",
    "updated",
    "invalidEdit",
    "applied",
    "invalidCapture",
    "recorded",
    "completed",
    "observed",
  ]);
});

test("the call stack, Variables view, queued blocks and date presentation a host reads are the session's", async () => {
  const session = await fresh(
    `global level = 2
let names = ["a", "b"]
let note = say "Waiting", instant
function hold(seconds) {
    timer async 1 s {
        note.text = "Tick"
        wait 5 s
    }
    wait seconds s
    return seconds
}
let held = hold(10)
exit
`,
    { ...IMMEDIATE, temporalContext: AMSTERDAM, wallClockMs: 1_700_000_000_000 },
  );
  session.run();
  session.observeTime(1_000);
  assert.equal(session.view().queuedBlocks, 1);
  session.run();

  // A block interrupted the function's wait: the stack is the function, then the timer block.
  assert.deepEqual(
    session.callStack().map((call) => [call.kind, call.functionName, call.interruption]),
    [
      ["function", "hold", null],
      ["function", "timer expiry", "timer"],
    ],
  );
  assert.equal(session.view().interruptions[0]?.suspendedAction?.kind, "delay");

  // Each variable with its bounded preview; a message handle names its message, whose current text is listed.
  const { variables, calls } = session.variables();
  assert.deepEqual(
    calls.map((call) => call.functionName),
    ["hold", "timer expiry"],
  );
  assert.deepEqual(variables.globals, [
    { name: "level", preview: "2", truncated: false, messageId: null },
  ]);
  const root = variables.frames.flatMap((frame) => frame.variables);
  assert.deepEqual(
    root.find((variable) => variable.name === "names"),
    { name: "names", preview: '["a", "b"]', truncated: false, messageId: null },
  );
  const note = root.find((variable) => variable.name === "note");
  assert.ok(note !== undefined && note.messageId !== null);
  assert.deepEqual(
    variables.liveMessages.map((message) => [message.messageId, message.sourceText]),
    [[note.messageId, "Tick"]],
  );
  assert.equal(Reflect.set(variables.globals[0]!, "name", "changed"), false);
  assert.deepEqual(session.temporalPresentation(), AMSTERDAM.presentation);
  assert.deepEqual(session.view().queuedBlocks, 0);
});
