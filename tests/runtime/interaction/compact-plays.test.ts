import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { MAX_INTERACTION_AGGREGATE_UTF8_BYTES } from "../../../src/interaction-limits.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { createXorShift32State, nextXorShift32 } from "../../../src/runtime/random/random.js";
import {
  createSerializableList,
  createSerializableObject,
} from "../../../src/runtime/values/serializable-values.js";
import type { PlayTrace } from "../../helpers/expected-play/trace.js";
import type { PlainData } from "../../helpers/generated-play/record.js";
import { eventsOf } from "../entries/hand-written.js";
import {
  answer,
  played,
  RUN,
  said,
  selected,
  stateAt,
  stateOf,
  submitted,
  uiAt,
  variable,
} from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Compact interactions on generated code: what an ask, a choice or a button shows, what it evaluates once, whose it is,
// and where its answer resumes, each play also restored from its save at every stop, the two required equal.

const CHOOSE = { kind: "localizedDefault", key: "chooseOption" };

test("static choice text aligns with direct and prepared interaction UI", async () => {
  const staticChoice = await played(
    'let result = askChoice "sum ${1 + 2}", "${-0}", "${true}", "${null}"\nexit',
  );
  assert.deepEqual(uiAt(staticChoice), {
    kind: "choice",
    options: [
      { text: "sum 3", value: "sum 3" },
      { text: "0", value: "0" },
      { text: "true", value: "true" },
      { text: "null", value: "null" },
    ],
    accessibleName: CHOOSE,
  });
  const dynamicChoice = await played(
    'let value = 3\nlet result = askChoice "sum ${value}", "other"\nexit',
  );
  assert.deepEqual(uiAt(dynamicChoice), {
    kind: "choice",
    options: [
      { text: "sum 3", value: "sum 3" },
      { text: "other", value: "other" },
    ],
    accessibleName: CHOOSE,
  });
});

test("authored payloads evaluate once in source order before pending state", async () => {
  const plays: string[][] = [];
  const trace = await played(
    "let result = askChoice nextText(), nextText()\nexit",
    [RUN, answer("choice", selected(1))],
    {
      compile: { builtins: ["nextText"] },
      warnings: ["TSV078", "TSV078"],
      host: () => {
        const calls: string[] = [];
        plays.push(calls);
        return {
          nextText: () => {
            const value = calls.length === 0 ? "First" : "Second";
            calls.push(value);
            return value;
          },
        };
      },
    },
  );
  assert.equal(stateAt(trace, 0).status, "waiting");
  assert.deepEqual(uiAt(trace, 0), {
    kind: "choice",
    options: [
      { text: "First", value: "First" },
      { text: "Second", value: "Second" },
    ],
    accessibleName: CHOOSE,
  });
  // EVIDENCE: invariant: a trace's outcome is the operation's projected outcome record.
  assert.equal((trace.operations[1]!.outcome as { kind: string }).kind, "completed");
  // The plain play and the restored one each call them once, in order; the answer calls neither again.
  assert.deepEqual(plays, [
    ["First", "Second"],
    ["First", "Second"],
  ]);
});

test("dynamic interaction UI converts scalars once and selects from a list only through interpolation", async () => {
  const number = await played("showButton 12.5\nexit");
  // EVIDENCE: invariant: a pending button's UI holds its shown label.
  assert.equal((uiAt(number) as { buttonLabel: string }).buttonLabel, "12.5");

  // Each interpolated list draws once and shows the element its draw selects: from this seed, `xorshift32-v1` draws
  // pick the second element of `left`, then the first of `right`.
  // The lists come from outside the script, so each text checks its list when it runs.
  const lists = 'let result = askChoice "${left}", "${right}"\nexit';
  const outside = {
    compile: { globals: ["left", "right"] },
    warnings: ["TSV042", "TSV042"],
    fresh: {
      seed: 1364229357,
      globals: {
        left: createSerializableList(["left", 2]),
        right: createSerializableList(["right", 3]),
      },
    },
  };
  const first = await played(lists, [RUN], outside);
  // EVIDENCE: invariant: a pending choice's UI holds its options.
  assert.deepEqual((uiAt(first) as { options: PlainData[] }).options, [
    { text: "2", value: "2" },
    { text: "right", value: "right" },
  ]);
  const random = createXorShift32State(1364229357);
  nextXorShift32(random);
  nextXorShift32(random);
  assert.deepEqual(stateAt(first).rng, { ...random });
  // The same seed shows the same and leaves the generator the same.
  const second = await played(lists, [RUN], outside);
  assert.deepEqual(stateAt(second).foregroundAction, stateAt(first).foregroundAction);
  assert.deepEqual(stateAt(second).rng, stateAt(first).rng);

  // Lists the compiler cannot see fail before the action opens and without drawing.
  for (const source of ["showButton labels\nexit", "let answer = askText labels\nexit"]) {
    const rejected = await played(source, [RUN], {
      compile: { globals: ["labels"] },
      warnings: ["TSV078"],
      fresh: { globals: { labels: createSerializableList(["a", "b"]) } },
    });
    const start = stateOf(rejected.start);
    assert.equal(rejected.failure?.code, "TSR021", source);
    assert.equal(stateAt(rejected).foregroundAction, null, source);
    assert.equal(stateAt(rejected).nextActionId, start.nextActionId, source);
    assert.deepEqual(stateAt(rejected).rng, start.rng, source);
  }
});

test("static compact interactions compile long mixed unary numeric labels without native recursion", async () => {
  const source = `showButton ${"-+".repeat(12_000)}-1\nexit`;
  assert.deepEqual(compileSource(source).diagnostics, []);
  const trace = await played(source);
  // EVIDENCE: invariant: a pending button's UI holds its shown label.
  assert.equal((uiAt(trace) as { buttonLabel: string }).buttonLabel, "-1");
});

test("dynamic interaction UI commits prepared text and serialized RNG only after full validation", async () => {
  const cases = [
    {
      name: "a nested list in a list option",
      source: 'let result = askChoice "first", options\nexit',
      globals: { options: createSerializableList(["a", createSerializableList(["b"])]) },
      code: "TSR052",
    },
    {
      name: "an aggregate overflow across options",
      source: "let result = askChoice first, second\nexit",
      globals: {
        first: "a".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES / 2),
        second: "b".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES / 2 + 1),
      },
      code: "TSR052",
    },
    {
      name: "only empty option lists",
      source: "let result = askChoice first, second\nexit",
      globals: { first: createSerializableList([]), second: createSerializableList([]) },
      code: "TSR052",
    },
    {
      name: "an oversized scalar button label",
      source: "showButton payload\nexit",
      globals: { payload: "x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES + 1) },
      code: "TSR052",
    },
    {
      name: "a list element with its own value under a written value",
      source: 'let result = askChoice "first", key: second\nexit',
      globals: {
        second: createSerializableList([
          createSerializableObject([
            { name: "text", value: "second" },
            { name: "value", value: "own" },
          ]),
        ]),
      },
      code: "TSR052",
    },
    {
      name: "a list as the text of a choice object",
      source: 'let result = askChoice "first", second\nexit',
      globals: {
        second: createSerializableObject([
          { name: "text", value: createSerializableList(["second"]) },
        ]),
      },
      code: "TSR021",
    },
  ] as const;
  for (const scenario of cases) {
    // Nothing asks or draws before the interaction, so the fresh state is the state just before it.
    const trace = await played(scenario.source, [RUN], {
      compile: { globals: Object.keys(scenario.globals) },
      warnings: Object.keys(scenario.globals).map(() => "TSV078"),
      fresh: { globals: scenario.globals, seed: 1591436852 },
    });
    const before = stateOf(trace.start);
    const failed = stateAt(trace);
    assert.equal(failed.failure?.code, scenario.code, scenario.name);
    assert.equal(failed.foregroundAction, null, scenario.name);
    assert.equal(failed.nextActionId, before.nextActionId, scenario.name);
    // The failure event takes its one number; no request or transcript number is taken.
    assert.equal(failed.nextEventSequence, before.nextEventSequence + 1, scenario.name);
    assert.deepEqual(failed.rng, before.rng, scenario.name);
    assert.equal(failed.lastSettlement, null, scenario.name);
    assert.deepEqual(
      eventsOf(trace).map((event) => event.kind),
      ["runtimeFailure"],
      scenario.name,
    );
  }
});

test("an interpolated list selection is fixed before a restore and is never reevaluated", async () => {
  const plays: number[] = [];
  const trace = await played(
    'showButton "${values()}"\nexit',
    [RUN, answer("button", { kind: "activate" }), RUN],
    {
      compile: { builtins: ["values"] },
      // The host function's answer comes from outside the script, so the text checks it when it runs.
      warnings: ["TSV042"],
      fresh: { seed: 1364229357 },
      host: () => {
        plays.push(0);
        const index = plays.length - 1;
        return {
          values: () => {
            plays[index]! += 1;
            return createSerializableList(["left", 2]);
          },
        };
      },
    },
  );
  // The plain play and the one restored at the button each call the host once: the label and the generator are saved.
  assert.deepEqual(plays, [1, 1]);
  // EVIDENCE: invariant: a pending button's UI holds its shown label.
  assert.ok(["left", "2"].includes((uiAt(trace, 0) as { buttonLabel: string }).buttonLabel));
  assert.equal(trace.ending, "halted");
});

test("static compact interactions use the default speaker at the instruction boundary", async () => {
  const trace = await played(
    [
      "speaker first {}",
      "speaker second {}",
      "speaker first",
      'say as second "Context", instant',
      'showButton "Continue"',
      "exit",
    ].join("\n"),
  );
  const state = stateAt(trace);
  assert.equal(state.status, "waiting");
  const first = state.speakers.find((speaker) => speaker.identifier === "first");
  assert.equal(state.defaultSpeaker, first?.id);
  assert.equal(state.contextualSpeaker, null);
  assert.equal(state.foregroundAction?.speakerId, first?.id);
});

test("compact interactions use narrator provenance when no speaker is available", async () => {
  const trace = await played('let answer = askText "Type here"\nexit', [
    RUN,
    answer("text", submitted("answer")),
  ]);
  assert.equal(stateAt(trace, 0).foregroundAction?.speakerId, null);
  // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
  const [transcript] = trace.operations[1]!.events as {
    kind: string;
    requestingSpeakerId: number | null;
  }[];
  assert.equal(transcript?.kind, "playerTranscript");
  assert.equal(transcript.requestingSpeakerId, null);
});

test("requesting speaker is captured before payload side effects change the default speaker", async () => {
  const trace = await played(
    [
      "speaker first {}",
      "speaker second {}",
      "speaker first",
      "function changeDefault {",
      "speaker second",
      'return "Hint"',
      "}",
      "let answer = askText changeDefault()",
      "exit",
    ].join("\n"),
  );
  const state = stateAt(trace);
  const id = (name: string) => state.speakers.find((speaker) => speaker.identifier === name)?.id;
  assert.equal(state.foregroundAction?.speakerId, id("first"));
  assert.equal(state.defaultSpeaker, id("second"));
});

test("fixed-seed payload RNG is prepared once and a restore does not reevaluate it", async () => {
  const trace = await played(
    'let result = askChoice "A ${random()}", "B ${random()}"\nexit',
    [RUN, answer("choice", selected(1)), RUN],
    { fresh: { seed: 1364229357 } },
  );
  const pending = stateAt(trace, 0);
  assert.notDeepEqual(pending.rng, stateOf(trace.start).rng);
  // EVIDENCE: invariant: a pending choice's UI holds its options' texts.
  const chosen = (pending.foregroundAction!.ui as { options: { text: string }[] }).options[1]!.text;
  assert.equal(trace.ending, "halted");
  assert.equal(variable(trace, "result"), chosen);
  // The answer and the end draw nothing more.
  assert.deepEqual(stateAt(trace, 1).rng, pending.rng);
  assert.deepEqual(stateAt(trace).rng, pending.rng);
});

test("blocking interactions resume through ordinary expression contexts and parameter defaults never fail internally", async () => {
  // Rejecting a blocking interaction in a parameter default (currently TSV032) is a provisional implementation
  // restriction, not TeaseScript semantics. The default must yield a valid plan or diagnostics located inside the
  // default, never an internal failure: the compiled-plan validation backstop (TSC006) or native stack exhaustion
  // (TSC007).
  const defaultSource = "function prompt(value = askText) { return value }\nlet result = prompt()";
  const defaultResult = compileSource(defaultSource);
  if (defaultResult.plan === null) {
    assert.notEqual(defaultResult.diagnostics.length, 0);
    const defaultStart = defaultSource.indexOf("askText");
    for (const diagnostic of defaultResult.diagnostics) {
      assert.ok(!["TSC006", "TSC007"].includes(diagnostic.code), diagnostic.code);
      assert.ok(diagnostic.span.start.offset >= defaultStart, diagnostic.code);
      assert.ok(diagnostic.span.end.offset <= defaultStart + "askText".length, diagnostic.code);
    }
  } else {
    assert.equal(validateInstructionPlan(defaultResult.plan).valid, true);
  }

  const pair = await played("let pair: (string | number)[] = [askText, askNumber]\nexit", [
    RUN,
    answer("text", submitted("alpha")),
    RUN,
    answer("number", submitted("2.5")),
    RUN,
  ]);
  assert.equal(stateAt(pair, 0).foregroundAction?.interactionKind, "text");
  assert.equal(stateAt(pair, 2).foregroundAction?.interactionKind, "number");
  assert.equal(pair.ending, "halted");
  assert.deepEqual(variable(pair, "pair"), { kind: "list", items: ["alpha", 2.5] });

  // The ask on the right of `and` warns that it runs only when the left side is true (TSV077).
  const shortCircuit = await played('let value = false and askText == "yes"\nexit', [RUN], {
    warnings: ["TSV077"],
  });
  assert.equal(shortCircuit.ending, "halted");
  assert.equal(stateAt(shortCircuit).foregroundAction, null);
});

test("interaction results resume through assignment and loop-owned source contexts", async () => {
  const assignment = await played(
    'let answer = "before"\nanswer = askText\nsay answer, instant\nexit',
    [RUN, answer("text", submitted("after")), RUN],
  );
  assert.equal(assignment.ending, "halted");
  assert.deepEqual(said(assignment), ["after"]);

  const loop = await played(
    [
      "let count = 0",
      "repeat 1 {",
      "  let answer = askText",
      "  say answer, instant",
      "  count = count + 1",
      "}",
      "say count, instant",
      "exit",
    ].join("\n"),
    [RUN, answer("text", submitted("ok")), RUN],
  );
  assert.equal(stateAt(loop, 0).status, "waiting");
  assert.equal(loop.ending, "halted");
  assert.deepEqual(said(loop), ["ok", "1"]);
});

test("interaction expressions preserve function-argument source order across suspension", async () => {
  const source = [
    "function middle(first, second, third) { return second }",
    'let answer = middle(mark("before"), "received ${askText}", mark("after"))',
    "say answer, instant",
    "exit",
  ].join("\n");
  /** Each play's marks, by host call. */
  const plays: string[][] = [];
  const host = () => {
    const marks: string[] = [];
    plays.push(marks);
    return {
      mark: (call: { readonly positional: readonly unknown[] }) => {
        const [value] = call.positional;
        assert.equal(typeof value, "string");
        // EVIDENCE: the immediately preceding assertion narrows this recorded positional value to string.
        const text = value as string;
        marks.push(text);
        return text;
      },
    };
  };
  const compile = { builtins: ["mark"] };
  // Up to the ask, only the argument before it has run.
  await played(source, [RUN], { compile, host });
  assert.deepEqual(plays.splice(0), [["before"], ["before"]]);
  const trace = await played(source, [RUN, answer("text", submitted("answer")), RUN], {
    compile,
    host,
  });
  assert.deepEqual(plays, [
    ["before", "after"],
    ["before", "after"],
  ]);
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["received answer"]);

  // Author calls on both sides of a direct interaction argument keep the same order, a file-scope list they append to
  // keeps its entry from before the wait, and the call returns its value.
  const user = await played(
    [
      "let order = []",
      "function mark(value) { order.add(value)\nsay value, instant\nreturn value }",
      'function send(first, answer, third) { say "${first}:${answer}:${third}", instant\nreturn "${third}:${answer}:${first}" }',
      'let sent = send(mark("before"), askText, mark("after"))',
      'say "${sent}|${order[0]}|${order[1]}", instant',
      "exit",
    ].join("\n"),
    [RUN, answer("text", submitted("answer")), RUN],
    // The compiler cannot check here yet the reads of the elements of `mark`'s list.
    { warnings: ["TSV078", "TSV078"] },
  );
  const saidAt = (index: number) => {
    // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
    const events = user.operations[index]!.events as { kind: string; text: string }[];
    return events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  };
  assert.deepEqual(saidAt(0), ["before"]);
  assert.deepEqual(saidAt(1), []);
  assert.deepEqual(saidAt(2), ["after", "before:answer:after", "after:answer:before|before|after"]);
  assert.equal(user.ending, "halted");
});

test("real source completes, retries invalid input, records provenance, and resumes at top level", async () => {
  const trace = await played(
    'speaker mistress { name: "Mistress" }\nlet answer = askText as mistress "Type here"\nsay answer, instant\nexit',
    [RUN, answer("text", submitted(" \t")), answer("text", submitted("ok\r\nnow")), RUN],
  );
  const speakerId = stateAt(trace, 0).foregroundAction?.speakerId;
  assert.notEqual(speakerId, null);
  // EVIDENCE: invariant: a trace's outcome is the operation's projected outcome record.
  assert.equal((trace.operations[1]!.outcome as { kind: string }).kind, "invalidPayload");
  assert.deepEqual(stateAt(trace, 1), stateAt(trace, 0));
  // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
  const events = trace.operations[2]!.events as {
    kind: string;
    requestingSpeakerId: number | null;
  }[];
  assert.deepEqual(
    events.map((event) => event.kind),
    ["playerTranscript", "actionCompleted"],
  );
  assert.equal(events[0]!.requestingSpeakerId, speakerId);
  assert.equal(trace.ending, "halted");
  // The ask's text is said once, by its speaker, also across the refused answer; the answer is said after it.
  assert.deepEqual(said(trace), ["Type here", "ok\nnow"]);
  // EVIDENCE: invariant: a trace's events are projected event records, a say event with its speaker record.
  const asked = trace.operations[0]!.events as { kind: string; speaker: { identifier: string } }[];
  assert.equal(asked.find((event) => event.kind === "say")?.speaker.identifier, "mistress");
});

test("an authored empty hint remains distinct from an omitted hint", async () => {
  const textUi = (trace: PlayTrace) => {
    // EVIDENCE: invariant: a pending text ask's UI holds its hint and accessible name.
    const ui = uiAt(trace) as { hint: string | null; accessibleName: PlainData };
    return ui;
  };
  const empty = textUi(await played('let answer = askText hint: ""\nexit'));
  assert.equal(empty.hint, "");
  assert.deepEqual(empty.accessibleName, { kind: "localizedDefault", key: "answer" });
  assert.equal(textUi(await played("let answer = askText\nexit")).hint, null);
});

test("real source preserves button transcript and all choice result domains", async () => {
  /** The settlement result and the transcript text of `payload`, the answer to `source`'s interaction. */
  const answered = async (
    source: string,
    interactionKind: string,
    payload: Record<string, unknown>,
  ) => {
    const trace = await played(source, [RUN, answer(interactionKind, payload)]);
    // EVIDENCE: invariant: a completed answer's projected outcome holds its settlement, and its events the transcript.
    const outcome = trace.operations[1]!.outcome as {
      kind: string;
      settlement: { result: PlainData };
    };
    // EVIDENCE: invariant: a trace's events are `projectRecord`'s projected event records.
    const [transcript] = trace.operations[1]!.events as { kind: string; text: string }[];
    assert.equal(outcome.kind, "completed", source);
    assert.equal(transcript?.kind, "playerTranscript", source);
    return [outcome.settlement.result, transcript.text];
  };
  for (const [source, result, text] of [
    ['let result = askChoice "A", "B"\nexit', "B", "B"],
    ['let result = askChoice first: "Same", second: "Same"\nexit', "second", "Same"],
    [
      'let result = askChoice first:\n    "Same", second:\n\n    // continued\n    "Same"\nexit',
      "second",
      "Same",
    ],
    ['let result = askChoice 1: "One", 2: "Two"\nexit', 2, "Two"],
    // An option without a written value returns itself, with its own type.
    ["let result = askChoice 5, 10\nexit", 10, "10"],
  ] as const)
    assert.deepEqual(await answered(source, "choice", selected(1)), [result, text], source);
  assert.equal(
    (await answered('showButton "Continue"\nexit', "button", { kind: "activate" }))[1],
    "Continue",
  );
});

test("interaction expressions resume through a direct function return", async () => {
  const trace = await played(
    [
      "function prompt {",
      "return askText",
      "}",
      "let result = prompt()",
      "say result, instant",
      "exit",
    ].join("\n"),
    [RUN, answer("text", submitted("returned")), RUN],
  );
  assert.equal(stateAt(trace, 0).status, "waiting");
  assert.equal(trace.ending, "halted");
  assert.deepEqual(said(trace), ["returned"]);
});

test("a function-owned interaction result survives a restore at its wait and returns through its call", async () => {
  const trace = await played(
    "function prompt {\nlet value = askNumber\nreturn value\n}\nlet result = prompt()\nsay result, instant\nexit",
    [RUN, answer("number", submitted(" 1.5e2 ")), RUN],
  );
  // The ask waits in `prompt`'s frame.
  // EVIDENCE: invariant: a trace's calls are the projected call stack, a list of frame records.
  assert.equal((trace.operations[0]!.calls as PlainData[]).length, 1);
  assert.deepEqual(said(trace), ["150"]);
  assert.equal(trace.ending, "halted");
});

test("representative static and dynamic root and function choices complete, also restored at their wait", async () => {
  for (const [name, source, binding, expected] of [
    [
      "static-root",
      'let result = askChoice first: "One", second: "Two", third: "Three"\nexit',
      "result",
      "second",
    ],
    [
      "static-function",
      [
        "function prompt {",
        'let result = askChoice first: "One", second: "Two", third: "Three"',
        "return result",
        "}",
        "let output = prompt()",
        "exit",
      ].join("\n"),
      "output",
      "second",
    ],
    [
      "dynamic-root",
      [
        'let prefix = "Option"',
        'let result = askChoice "${prefix} A", "${prefix} B", "${prefix} C"',
        "exit",
      ].join("\n"),
      "result",
      "Option B",
    ],
    [
      "dynamic-function",
      [
        "function prompt(prefix) {",
        'let result = askChoice "${prefix} A", "${prefix} B", "${prefix} C"',
        "return result",
        "}",
        'let output = prompt("Option")',
        "exit",
      ].join("\n"),
      "output",
      "Option B",
    ],
  ] as const) {
    const trace = await played(source, [RUN, answer("choice", selected(1)), RUN]);
    assert.equal(stateAt(trace, 0).foregroundAction?.interactionKind, "choice", name);
    assert.equal(trace.ending, "halted", name);
    assert.equal(variable(trace, binding), expected, name);
  }
});
