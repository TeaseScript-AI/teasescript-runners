import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import {
  loadPlay,
  type PlayStep,
  type PlayTrace,
  playTrace,
} from "../helpers/expected-play/trace.js";
import {
  closing,
  Compared,
  eventLines,
  type Expected,
  fault,
  linesHolding,
  moved,
  observedAfter,
  says,
  stack,
  waited,
  wrongLines,
  wrongTrace,
  placedSamples,
} from "./played.js";
import { list, type State } from "../helpers/expected-play/expected-state.js";
import type { PlainData } from "../helpers/generated-play/record.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// `played.ts`'s reader is total over its table of what this family's plays give (#3778): a part, an
// event kind or a field the table does not place, at any depth it lists, throws with its path, as does a field the
// table expires only for its one value at the base when it has another. Each case plants one into a real play.

const SOURCE = "global gs = [1]\nfunction f {\n  wait 1 s\n}\nf()\nsay gs, instant\nexit";

/** A play of `SOURCE`: its first operation stops in `f` at the wait, a global in its state; then it says and exits. */
async function play(): Promise<PlayTrace> {
  const plan = compileProject([{ path: "main.tease", source: SOURCE }]).plan!;
  return playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [
      { kind: "run" },
      { kind: "observeTime", nowMs: 1000, reports: [] },
      { kind: "run" },
    ],
  });
}

/** The lines of `SOURCE`'s play. */
const LINES = [
  waited(1000)[0],
  stack(["f", "f()"]),
  ...waited(1000).slice(1),
  ...says("[1]"),
  closing(),
  "stack",
] as const;

/** A copy of `trace` with `value` at `path`: an operation's position, then keys and list positions, by `.`. */
function planted(trace: PlayTrace, path: string, value: unknown): PlayTrace {
  // EVIDENCE: test fixture: a trace is plain data (`projectRecord`), so its JSON copy is the same trace.
  const copy = JSON.parse(JSON.stringify(trace)) as PlayTrace;
  const keys = path.split(".");
  let at: unknown = copy.operations;
  for (const key of keys.slice(0, -1)) {
    // EVIDENCE: test fixture: each key but the last leads to an object or list of the record, as the cases give it.
    const holder = at as { readonly [key: string]: unknown };
    at = holder[key];
  }
  // EVIDENCE: test fixture: the last key's holder is an object or list of the record.
  const holder = at as { [key: string]: unknown };
  holder[keys.at(-1)!] = value;
  return copy;
}

/** `path` as a pattern of the start of the error that names it. */
const named = (path: string, then: string) =>
  new RegExp(`^Error: ${path.replace(/[.[\]]/gu, "\\$&")} ${then}`, "u");

/** A span from `start` to `end` on line 0. */
const spanOf = (start: number, end: number) => ({
  start: { offset: start, line: 0, column: start },
  end: { offset: end, line: 0, column: end },
});

test("the reader of a play throws on an event kind, a field, a part's field or a state key the table does not place", async () => {
  const trace = await play();
  const files = { "main.tease": SOURCE };
  assert.equal(wrongLines(trace, files, LINES), null);
  for (const [path, value, reported] of [
    ["0.events.1", { kind: "planted" }, "event planted"],
    ["0.events.0.planted", 1, "event actionRequested.planted"],
    ["0.events.0.action.planted", 1, "event actionRequested.action.planted"],
    ["2.events.1.span.planted", 1, "event exit.span.planted"],
    ["1.outcome", { kind: "observed", currentSessionTimeMs: 1000, planted: 1 }, "outcome.planted"],
    ["0.calls.0.planted", 1, "calls[].planted"],
    ["0.calls.0.callSiteSpan.planted", 1, "calls[].callSiteSpan.planted"],
    ["0.state.planted", 1, "state.planted"],
    ["0.state.globals.0.planted", 1, "state.globals[].planted"],
  ] as const)
    assert.throws(
      () => eventLines(planted(trace, path, value)),
      named(reported, "is not in the table"),
      path,
    );
});

test("the reader of a play throws on a value of a kind the table does not give its field", async () => {
  const trace = await play();
  const files = { "main.tease": SOURCE };
  for (const [path, value, reported, then] of [
    ["0.calls.0.interruption", "wait ing", "calls[].interruption", "is "],
    ["0.state.debugMode", true, "state.debugMode", "is "],
    ["0.state", null, "state", "is null"],
    ["0.interrupt", null, "interrupt", "is null"],
    ["0.state.globals", null, "state.globals", "is null"],
    [
      "0.events.0.action.deadlineMs",
      { at: 1000 },
      "event actionRequested.action.deadlineMs",
      "holds ",
    ],
    // A play's status and failure follow its lines: no fault stood at the first stop, and its exit ran by the end.
    [
      "0.state.failure",
      { code: "TSR061", message: "m", path: "main.tease", span: spanOf(0, 1) },
      "state.failure",
      "is ",
    ],
    ["0.state.status", "halted", "state.status", "is "],
    ["2.state.status", "waiting", "state.status", "is "],
    // A shown span's line and column stand at its offset in the row's source.
    ["2.events.1.span.start.line", 5, "event exit.span.start", "is line 5"],
    ["0.calls.0.callSiteSpan.start.column", 9, "calls[].span.start", "is line"],
    // The time observation leaves the stack as it was, so it has no stack line; its call site is checked too.
    ["1.calls.0.callSiteSpan.start.column", 9, "calls[].span.start", "is line"],
  ] as const)
    assert.throws(
      () => wrongLines(planted(trace, path, value), files, LINES),
      named(reported, then),
      path,
    );
});

test("a fault's row holds the part of its message it names whole, and fails where the message lacks it", async () => {
  const source = 'let d = dict{ "a": 1 }\nsay d["z"], instant\nexit';
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [{ kind: "run" }],
  });
  const files = { "main.tease": source };
  const faulted = (message: string) => [fault("TSR061", "read", 'd["z"]', { message })];
  assert.equal(wrongLines(trace, files, faulted('d.contains("z")')), null);
  for (const wrong of ['d.contains("q")', 'contains("z")'])
    assert.match(wrongLines(trace, files, faulted(wrong)) ?? "", / lacks /u, wrong);
  // A label with a prefix holds the part, but not whole.
  const label = 'Dictionary has no key "z". Check xd.contains("z") first.';
  const prefixed = planted(
    planted(trace, "0.events.0.message", label),
    "0.state.failure.message",
    label,
  );
  assert.match(wrongLines(prefixed, files, faulted('d.contains("z")')) ?? "", / lacks /u);
  // The state's failure holds the fault's message.
  assert.throws(
    () => wrongLines(planted(trace, "0.events.0.message", label), files, faulted("Check")),
    named("state.failure", "is "),
  );
  // A fault's span is placed by its fields.
  assert.throws(
    () => eventLines(planted(trace, "0.events.0.span.planted", 1)),
    named("event runtimeFailure.span.planted", "is not in the table"),
  );
  // The state's failure stands where the fault does, its line and column too.
  assert.throws(
    () =>
      wrongLines(
        planted(trace, "0.state.failure.span.start.line", 0),
        files,
        faulted('d.contains("z")'),
      ),
    named("state.failure", "is "),
  );
});

test("a row's stated stores are compared whole at its play's end, and a changed value under one fails", async () => {
  const source = [
    "global gs = [1]",
    'speaker guide {\n    firstName: "Ann"\n}',
    'speaker host {\n    firstName: "Hal"\n}',
    'save 7 as "k"',
    "let x = 2",
    'say as guide "${x}", instant',
    'let a = askText as guide "q"',
    "exit",
  ].join("\n");
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [
      { kind: "run" },
      (before) => {
        // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the open ask.
        const { foregroundAction } = before.at(-1)!.state as {
          foregroundAction: { actionId: number };
        };
        return {
          kind: "completeAction",
          request: {
            actionId: foregroundAction.actionId,
            actionKind: "interaction",
            interactionKind: "text",
            payload: { kind: "submittedText", submittedText: "Bo" },
          },
        };
      },
      { kind: "run" },
    ],
  });
  const files = { "main.tease": source };
  const reference = (identifier: string) => ({ kind: "speakerReference", identifier });
  const stores = {
    variables: { x: 2, a: "Bo" },
    globals: {
      gs: { kind: "list", items: [1] },
      guide: reference("guide"),
      host: reference("host"),
    },
    speakers: { guide: { firstName: "Ann" }, host: { firstName: "Hal" } },
    storage: { k: 7 },
    persistent: false,
    messages: [],
  };
  const lines = [
    'say "2" as guide "Ann"',
    'say "q" as guide "Ann"',
    'request interaction interactionKind="text" expectedResult="string" target="standardChat" speakerId=1 ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
    'complete interaction text {"kind":"submittedText","submittedText":"Bo"}',
    'transcript standardChat "Bo" by 1',
    'completed interaction completed interactionKind="text" result="Bo" transcriptText="Bo"',
    closing(),
  ];
  assert.equal(wrongLines(trace, files, lines, stores), null);
  // EVIDENCE: test fixture: the play's last state is a projected snapshot with its stores as lists.
  const end = trace.operations[2]!.state as Readonly<
    Record<string, readonly Record<string, unknown>[]>
  >;
  const [guide] = end.speakers!;
  // EVIDENCE: test fixture: a projected speaker's properties are a list of `{ name, value }`.
  const properties = guide!.properties as readonly unknown[];
  // The final review's four plants under a store's `"store"` mark; a reference to another speaker, or with a field
  // more; a changed stored value; and the speaker's display and the transcript's speaker, which their lines show.
  for (const [path, value, wrong] of [
    ["2.state.globals.0.value", 5, "globals"],
    ["2.state.globals.0.value.planted", 1, "globals"],
    ["2.state.speakers.0.properties", [], "speakers"],
    // The reference to `guide` no longer names a speaker of that identifier, so the globals differ first.
    ["2.state.speakers.0.identifier", "other", "globals"],
    ["2.state.globals.1.value.speakerId", 2, "globals"],
    ["2.state.globals.1.value.planted", 1, "globals"],
    ["2.state.scriptStorage.0.value", 8, "storage"],
    ["2.state.liveMessages", [{ messageId: 1, sourceText: "q" }], "messages"],
    ["2.state.scriptStoragePersistent", true, "persistent"],
    ["0.events.0.speaker.displayName", "Zed", "\\["],
    ["0.events.0.speaker.color", "red", "\\["],
    ["1.events.0.requestingSpeakerId", 2, "\\["],
  ] as const)
    assert.match(
      wrongLines(planted(trace, path, value), files, lines, stores) ?? "",
      new RegExp(`^${wrong}`, "u"),
      path,
    );
  // The final review's collisions: a say's or a transcript's speaker taken away and written into its text instead.
  for (const [event, text, speaker] of [
    ["0.events.0", '2 as guide "Ann"', "speaker"],
    ["1.events.0", "Bo by 1", "requestingSpeakerId"],
  ] as const)
    assert.match(
      wrongLines(
        planted(planted(trace, `${event}.text`, text), `${event}.${speaker}`, null),
        files,
        lines,
        stores,
      ) ?? "",
      /^\[/u,
      event,
    );
  // A state that lacks a store fails by its field (`check`).
  // EVIDENCE: test fixture: the play's last state is a projected snapshot, an object of its fields.
  const { scriptStorage: _, ...withoutStorage } = trace.operations[2]!.state as Record<
    string,
    unknown
  >;
  assert.throws(
    () => wrongLines(planted(trace, "2.state", withoutStorage), files, lines, { storage: {} }),
    /^Error: state lacks scriptStorage, which the table requires/u,
  );
  // A store that holds a name twice, ahead of the one stated, throws.
  for (const [path, value, store] of [
    ["2.state.globals", [{ name: "gs", value: 9 }, ...end.globals!], "globals"],
    ["2.state.speakers", [{ ...guide, properties: [] }, ...end.speakers!], "speakers"],
    [
      "2.state.speakers.0.properties",
      [{ name: "firstName", value: "Zed" }, ...properties],
      "speaker guide",
    ],
    ["2.state.scriptStorage", [{ key: "k", value: 8 }, ...end.scriptStorage!], "storage"],
  ] as const)
    assert.throws(
      () => wrongLines(planted(trace, path, value), files, lines, stores),
      new RegExp(`^Error: ${store} holds `, "u"),
      path,
    );
  // EVIDENCE: test fixture: the play's root variables are a projected list of `{ name, value }`.
  const variables = trace.variables as PlayTrace["variables"][];
  assert.match(
    wrongLines(
      { ...trace, variables: [{ name: "x", value: 3 }, variables[1]!] },
      files,
      lines,
      stores,
    ) ?? "",
    /^variables /u,
  );
  assert.throws(
    () =>
      wrongLines(
        { ...trace, variables: [{ name: "x", value: 3 }, ...variables] },
        files,
        lines,
        stores,
      ),
    /^Error: variables holds x twice/u,
  );
});

test("an exit's position is checked in the file the row names, not in another of its files", async () => {
  const files = { "main.tease": 'call "b.tease"\nexit', "b.tease": 'say "x", instant\nend' };
  const plan = compileProject(
    Object.entries(files).map(([path, source]) => ({ path, source })),
  ).plan!;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [{ kind: "run" }],
  });
  const lines = [...says("x"), closing()];
  assert.equal(wrongLines(trace, files, lines), null);
  // The exit's offsets 15-19 given `b.tease`'s lines and columns there.
  const elsewhere = planted(
    planted(trace, "0.events.1.span.start", { offset: 15, line: 0, column: 15 }),
    "0.events.1.span.end",
    { offset: 19, line: 1, column: 2 },
  );
  assert.throws(
    () => wrongLines(elsewhere, files, lines),
    named("event exit.span.start", "is line 0"),
  );
});

/** A play's steps: a run, then each of `times` observed and run on. */
const observing = (...times: readonly number[]): PlayStep[] => [
  { kind: "run" },
  ...times.flatMap((nowMs): PlayStep[] => [
    { kind: "observeTime", nowMs, reports: [] },
    { kind: "run" },
  ]),
];

/** The index of the operation that observes `nowMs` in `trace`. */
const observed = (trace: PlayTrace, nowMs: number): number =>
  trace.operations.findIndex(
    ({ operation }) => operation.kind === "observeTime" && operation.nowMs === nowMs,
  );

test("a line moved to another observation fails its row, and two observations of one time are two lines", async () => {
  // A one-shot timer observed before, at and after its end: what follows the observation at 1000 happens there
  // (V30 §27). Its completion carries no deadline; the step lines alone place it. The shifts of each other timed kind
  // die in the rows that play them (the body's mutants).
  const timer = 'timer async hidden 1 s {\n  say "t", instant\n}\nwait 2 s\nexit';
  const timed = [
    'request timer timer(roundDurationMs=1000 display="hidden")',
    waited(2000)[0],
    "observe 500",
    "observe 1000",
    "completed timer finished",
    ...says("t"),
    "observe 1500",
    ...waited(2000).slice(1),
    closing(),
  ];
  const timerPlan = compileProject([{ path: "main.tease", source: timer }]).plan!;
  const timerTrace = playTrace({
    build: await loadPlay(timerPlan, generateJavaScript(timerPlan)),
    fresh: { seed: 7 },
    operations: observing(500, 1000, 1500, 2000),
  });
  const timerFiles = { "main.tease": timer };
  assert.equal(wrongLines(timerTrace, timerFiles, timed), null);
  // What the observation at 1000 and its run gave, given by the observation before's run, then by the next observation.
  const from = observed(timerTrace, 1000);
  for (const [to, way] of [
    [from - 1, "earlier"],
    [from + 2, "later"],
  ] as const)
    assert.notEqual(
      wrongLines(moved(timerTrace, [from, from + 1], to), timerFiles, timed),
      null,
      way,
    );
  // Two observations of one time are two lines; `observedAfter` gives the one the row's lines do not state.
  const waiting = "wait 1 s\nexit";
  const waitingPlan = compileProject([{ path: "main.tease", source: waiting }]).plan!;
  const twice = observing(1000, 1000);
  const twiceTrace = playTrace({
    build: await loadPlay(waitingPlan, generateJavaScript(waitingPlan)),
    fresh: { seed: 7 },
    operations: twice,
  });
  assert.equal(
    wrongLines(
      twiceTrace,
      { "main.tease": waiting },
      observedAfter([...waited(1000), closing()], twice),
    ),
    null,
  );
  // A step made from the trace may observe; `observedAfter` cannot know, so it refuses it.
  assert.throws(
    () =>
      observedAfter(
        [...waited(1000), closing()],
        [...observing(1000), () => ({ kind: "observeTime", nowMs: 2000, reports: [] })],
      ),
    /state its observation in the row/u,
  );
});

test("an event moved before the press or the answer that gave it fails its row", async () => {
  // A press's moved events fail by their lines; an answer's completion, moved from its own operation, by its outcome.
  const pressing = 'showPermanentButton "Add" {\n  say "p", instant\n}\nwait 1 s\nexit';
  const asking = 'let a = askText "q"\nsay a, instant\nexit';
  const inputs: readonly (readonly [
    what: string,
    source: string,
    steps: PlayStep[],
    lines: Expected[],
    refusal: RegExp | null,
  ])[] = [
    [
      "a press",
      pressing,
      [
        { kind: "run" },
        (before) => {
          // EVIDENCE: invariant: the first run's first event is the button's request, a projected `actionRequested`.
          const [{ action }] = before[0]!.events as [{ action: { button: { buttonId: number } } }];
          return { kind: "pressPermanentButton", buttonId: action.button.buttonId };
        },
        { kind: "observeTime", nowMs: 1000, reports: [] },
        { kind: "run" },
      ],
      [
        'request permanentButton button(text="Add")',
        waited(1000)[0],
        'button "Add" shown',
        "press",
        'pressed "Add"',
        // The click's block starts at the next runtime entry, before the wait's completion (`TIME-AND-MEDIA.md`).
        "observe 1000",
        ...says("p"),
        "completed delay completed deadlineMs=1000",
        closing(),
        // Every permanent button disappears on `exit` (V30 §28).
        'button "Add" removed',
      ],
      null,
    ],
    [
      "an answer",
      asking,
      [
        { kind: "run" },
        (before) => {
          // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the open ask.
          const { foregroundAction } = before.at(-1)!.state as {
            foregroundAction: { actionId: number };
          };
          return {
            kind: "completeAction",
            request: {
              actionId: foregroundAction.actionId,
              actionKind: "interaction",
              interactionKind: "text",
              payload: { kind: "submittedText", submittedText: "Bo" },
            },
          };
        },
        { kind: "run" },
      ],
      [
        ...says("q"),
        'request interaction interactionKind="text" expectedResult="string" target="standardChat" ui={"accessibleName":{"key":"answer","kind":"localizedDefault"},"hint":null,"kind":"text"}',
        'complete interaction text {"kind":"submittedText","submittedText":"Bo"}',
        'transcript standardChat "Bo"',
        'completed interaction completed interactionKind="text" result="Bo" transcriptText="Bo"',
        ...says("Bo"),
        closing(),
      ],
      /^Error: a completion's outcome settlement is not its actionCompleted event's/u,
    ],
  ];
  for (const [what, source, steps, lines, refusal] of inputs) {
    const plan = compileProject([{ path: "main.tease", source }]).plan!;
    const trace = playTrace({
      build: await loadPlay(plan, generateJavaScript(plan)),
      fresh: { seed: 7 },
      operations: steps,
    });
    const files = { "main.tease": source };
    assert.equal(wrongLines(trace, files, lines), null, what);
    const early = () => wrongLines(moved(trace, [1], 0), files, lines);
    if (refusal === null) assert.notEqual(early(), null, `${what}, moved before it`);
    else assert.throws(early, refusal, `${what}, moved before it`);
  }
});

test("a host step no row plays yet throws, so the row that first plays one places its line", async () => {
  const trace = await play();
  const operation = {
    kind: "completeAction",
    request: { actionId: 1, actionKind: "delay" },
    admission: ["image"],
  };
  assert.throws(
    () => eventLines(planted(trace, "1.operation", operation)),
    /place it in its step line/u,
  );
});

/**
 * Every part an event's line shows, by kind and path, with how it shows it: as JSON (`line`) or as it is (`word`): the
 * held leaf paths of the plan's Appendix A (`/home/agent/work/evidence/i3778/rounds/plan-r4.md`), less the event kind,
 * which leads each line, and a fault's message, which a row's part checks. A permanent button's, a medium's, a form's
 * values and shown options, and a request's control (`ui`) are new since.
 */
const SHOWN = [
  "say.text line",
  "say.speaker.identifier word",
  "say.speaker.displayName line",
  "say.speaker.avatar line",
  "say.speaker.color line",
  "say.speaker.font line",
  "say.presentation.kind word",
  "say.presentation.position line",
  "say.presentation.align line",
  "say.presentation.font line",
  "say.presentation.color line",
  "say.presentation.background line",
  "permanentButtonPressed.text line",
  "messageUpdated.messageId word",
  "messageUpdated.text line",
  "messageRemoved.messageId word",
  "exit.span.start.offset word",
  "exit.span.start.line word",
  "exit.span.start.column word",
  "exit.span.end.offset word",
  "exit.span.end.line word",
  "exit.span.end.column word",
  "developerWarning.code word",
  "developerWarning.severity word",
  "developerWarning.span.start.offset word",
  "developerWarning.span.start.line word",
  "developerWarning.span.start.column word",
  "developerWarning.span.end.offset word",
  "developerWarning.span.end.line word",
  "developerWarning.span.end.column word",
  "playerTranscript.target word",
  "playerTranscript.text line",
  "playerTranscript.requestingSpeakerId word",
  "playerTranscript.presentation.kind word",
  "playerTranscript.presentation.position line",
  "playerTranscript.presentation.align line",
  "playerTranscript.presentation.font line",
  "playerTranscript.presentation.color line",
  "playerTranscript.presentation.background line",
  "runtimeFailure.code word",
  "runtimeFailure.path word",
  "runtimeFailure.span.start.offset word",
  "runtimeFailure.span.start.line word",
  "runtimeFailure.span.start.column word",
  "runtimeFailure.span.end.offset word",
  "runtimeFailure.span.end.line word",
  "runtimeFailure.span.end.column word",
  "actionRequested.action.kind word",
  "actionRequested.action.deadlineMs line",
  "actionRequested.action.display line",
  "actionRequested.action.interactionKind line",
  "actionRequested.action.expectedResult line",
  "actionRequested.action.target line",
  "actionRequested.action.label line",
  "actionRequested.action.speakerId line",
  "actionRequested.action.skippable line",
  "actionRequested.action.timeoutMs line",
  "actionRequested.action.timer.repeat line",
  "actionRequested.action.timer.persist line",
  "actionRequested.action.timer.label line",
  "actionRequested.action.timer.roundDurationMs line",
  "actionRequested.action.timer.repeatDurationMs line",
  "actionRequested.action.timer.range line",
  "actionRequested.action.timer.display line",
  "actionRequested.action.button.text line",
  "actionRequested.action.button.persist line",
  "actionRequested.action.capture word",
  "actionRequested.action.tags line",
  "actionRequested.action.key line",
  "actionRequested.action.value line",
  "actionRequested.action.operation word",
  "actionRequested.action.files line",
  "actionRequested.action.references line",
  "actionRequested.action.call word",
  "actionRequested.action.phase word",
  "actionRequested.action.password line",
  "actionRequested.action.timeLockMs line",
  "actionRequested.action.choices line",
  "actionRequested.action.publicKeys line",
  "actionRequested.action.passwordField.hint line",
  "actionRequested.action.notice line",
  "actionRequested.action.resumes line",
  "actionRequested.action.media.media word",
  "actionRequested.action.media.source line",
  "actionRequested.action.media.state word",
  "actionRequested.action.media.loaded line",
  "actionRequested.action.media.durationMs line",
  "actionRequested.action.media.startAtMs line",
  "actionRequested.action.media.endAtMs line",
  "actionRequested.action.media.volume line",
  "actionRequested.action.media.repeat line",
  "actionRequested.action.media.cues line",
  "actionRequested.action.media.positionMs line",
  "actionRequested.action.media.elapsedMs line",
  "actionRequested.action.until line",
  "actionRequested.action.form line",
  "actionRequested.action.ui line",
  "actionCompleted.settlement.actionKind word",
  "actionCompleted.settlement.settlementKind word",
  "actionCompleted.settlement.deadlineMs line",
  "actionCompleted.settlement.interactionKind line",
  "actionCompleted.settlement.result line",
  "actionCompleted.settlement.transcriptText line",
  "actionCompleted.settlement.shownOptions line",
  "actionCompleted.settlement.key line",
  "actionCompleted.settlement.references line",
  "actionCompleted.settlement.file line",
  "actionCompleted.settlement.outcome line",
  "actionCompleted.settlement.capture word",
  "actionCompleted.settlement.unavailableReason line",
];

test("every text a line shows is quoted, so that none passes for a part its line can show after it", () => {
  // The table shows the parts stated above, each as stated.
  const shown = new Map(linesHolding("Hello").map(([path, use, line]) => [`${path} ${use}`, line]));
  assert.deepEqual([...shown.keys()].sort(), [...SHOWN].sort());
  // Each shows what it holds: a text it can show, quoted where it is shown as JSON. A span's line and column are not
  // shown: the reader checks them against its offsets in the row's source.
  for (const each of SHOWN.filter((path) => !/\.span\.(start|end)\.(line|column) /u.test(path)))
    assert.ok(shown.get(each)?.includes(each.endsWith(" line") ? '"Hello"' : "Hello"), each);
  // Each part a line can show after a text: a say's speaker and its fields, a presentation, a transcript's speaker, a
  // request's or a completion's field and a part's own fields, a frame's call site and a fault's place.
  const after = [
    ' as guide "Ann"',
    ' avatar="a.png"',
    " [prose]",
    " by 1",
    " deadlineMs=5",
    ' timer(repeat=true label="x")',
    "@0-1",
    ":0-1",
  ];
  // Each stated part shown as JSON shows the text quoted; each shown as it is refuses it.
  const wrong: string[] = [];
  for (const part of after) {
    const text = `Hello${part}`;
    const lines = new Map(linesHolding(text).map(([path, use, line]) => [`${path} ${use}`, line]));
    for (const shown of SHOWN) {
      const line = lines.get(shown);
      if (
        shown.endsWith(" line")
          ? line === null || line === undefined || !line.includes(JSON.stringify(text))
          : line !== null
      )
        wrong.push(`${shown}: ${line}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("a storage write's request shows its value whole, so a save of false is no delete", async () => {
  const plan = compileProject([
    { path: "main.tease", source: 'save false as "k"\ndelete "k"\nexit' },
  ]).plan!;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7, persistentScriptStorage: true },
    operations: [
      { kind: "run" },
      (before) => {
        // EVIDENCE: invariant: `projectRecord`'s state is a projected snapshot, whose `foregroundAction` is the one waited for.
        const { foregroundAction } = before.at(-1)!.state as {
          foregroundAction: { actionId: number };
        };
        return {
          kind: "completeAction",
          request: {
            actionId: foregroundAction.actionId,
            actionKind: "storageWrite",
            payload: { kind: "stored" },
          },
        };
      },
      { kind: "run" },
    ],
  });
  assert.deepEqual(eventLines(trace), [
    'request storageWrite key="k" value=false',
    'complete storageWrite {"kind":"stored"}',
    'completed storageWrite completed key="k" outcome="stored"',
    'request storageWrite key="k" value=null',
  ]);
});

test("a declared row not compared, or compared twice, or a row not declared, is named", () => {
  const one: readonly string[] = ["a"];
  const two: readonly string[] = ["b"];
  const compared = (...added: readonly (readonly string[])[]) => {
    const each = new Compared<readonly string[]>([
      [one, "one"],
      [two, "two"],
    ]);
    for (const key of added) each.add(key);
    return each.wrong();
  };
  assert.equal(compared(one, two), null);
  assert.equal(compared(one), "two: compared 0 times");
  assert.equal(compared(one, two, two), "two: compared 2 times");
  assert.equal(compared(one, two, ["c"]), 'a row the table does not declare: ["c"]');
});

/** Whether `checked` throws on `record`. */
const throws = (checked: () => void): boolean => {
  try {
    checked();
  } catch {
    return true;
  }
  return false;
};

test("each record the reader places, at any depth, holds its fields and no other: without one, or with one more, it fails", () => {
  const wrong: string[] = [];
  for (const [name, record, nodes, checked] of placedSamples()) {
    if (throws(() => checked(record))) wrong.push(`${name}: its sample fails`);
    for (const [path, optional] of nodes) {
      const own = recordAt(record, path);
      const planted = (fields: Readonly<Record<string, PlainData>>) =>
        throws(() => checked(replaced(record, path, fields)));
      for (const field of Object.keys(own)) {
        const { [field]: _, ...without } = own;
        if (planted(without) === optional.includes(field))
          wrong.push(
            `${name} ${path.join(".")} without ${field}: ${optional.includes(field) ? "fails" : "passes"}`,
          );
      }
      if (!planted({ ...own, planted: 1 }))
        wrong.push(`${name} ${path.join(".")} with planted: passes`);
    }
  }
  assert.deepEqual(wrong, []);
});

/** The record at `path` in `data`, by field and list position. */
function recordAt(
  data: PlainData,
  path: readonly (string | number)[],
): Readonly<Record<string, PlainData>> {
  // EVIDENCE: test fixture: each part on a node's path is a list or an object `sample` made, the last an object.
  const own = data as Readonly<Record<string, PlainData>>;
  const [field, ...rest] = path;
  return field === undefined ? own : recordAt(own[String(field)]!, rest);
}

/** `data` with `value` at `path` (`recordAt`). */
function replaced(
  data: PlainData,
  path: readonly (string | number)[],
  value: PlainData,
): PlainData {
  const [field, ...rest] = path;
  if (field === undefined) return value;
  // EVIDENCE: test fixture: each part on a node's path is a list or an object `sample` made.
  const own = data as Readonly<Record<string, PlainData>>;
  const item = replaced(own[String(field)]!, rest, value);
  return Array.isArray(data)
    ? data.map((each, at) => (at === field ? item : each))
    : { ...own, [field]: item };
}

test("a play of several operations is read in its operations' slices, and its whole state from its start to its end", async () => {
  const source =
    'global gs = [1]\nglobal hs = 2\nsave 7 as "k"\nsave 8 as "b"\nlet x = 2\nwait 1 s\nsay "${x}", instant\nexit';
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const trace = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: observing(1000),
  });
  const files = { "main.tease": source };
  // The run to the wait, the observation that ends it, and the run on: the say and the exit in the third slice.
  const lines = [...waited(1000), "run", ...says("2"), closing()];
  const stored = { b: 8, k: 7 };
  const state: State = {
    way: "plain",
    variables: { x: 2 },
    globals: { gs: list(1), hs: 2 },
    storage: stored,
    views: [stored, stored, stored],
  };
  assert.equal(wrongTrace(trace, files, lines, state), null);
  const { storage: _storage, ...unstated } = state;
  const { views: _views, ...viewless } = state;
  // EVIDENCE: test fixture: the play's states are projected snapshots, objects of their fields.
  const end = trace.operations[2]!.state as Readonly<Record<string, readonly unknown[]>>;
  // EVIDENCE: test fixture: the play's start is a projected snapshot, an object of its fields.
  const start = trace.start as Readonly<Record<string, unknown>>;
  for (const [name, wrongly, expected] of [
    // The lines without their slices, and the say and exit moved into the observation's slice.
    [
      "flat",
      () => wrongTrace(trace, files, [...waited(1000), ...says("2"), closing()], state),
      /^\[/u,
    ],
    ["moved", () => wrongTrace(moved(trace, [2], 1), files, lines, state), /^\[/u],
    // The envelope against the last state, and the root variables against the way.
    ["ending", () => wrongTrace({ ...trace, ending: "running" }, files, lines, state), /^ending /u],
    [
      "failure",
      () =>
        wrongTrace({ ...trace, failure: { code: "TSR001", message: "m" } }, files, lines, state),
      /^failure /u,
    ],
    [
      "no variables",
      () => wrongTrace({ ...trace, variables: null }, files, lines, state),
      /^variables /u,
    ],
    [
      "restored",
      () => wrongTrace(trace, files, lines, { ...state, way: "restored" }),
      /^variables /u,
    ],
    // The start's stores are its inputs'.
    [
      "start",
      () =>
        wrongTrace(
          { ...trace, start: { ...start, scriptStorage: [{ key: "z", value: 1 }] } },
          files,
          lines,
          state,
        ),
      /^at the start, storage /u,
    ],
    // Each store whole at the end, an unstated one its input's, and the ordered ones in their order.
    ["unstated", () => wrongTrace(trace, files, lines, unstated), /^at the end, storage /u],
    [
      "storage order",
      () =>
        wrongTrace(
          planted(trace, "2.state.scriptStorage", [...end.scriptStorage!].reverse()),
          files,
          lines,
          state,
        ),
      /^at the end, storage in the order /u,
    ],
    [
      "globals order",
      () =>
        wrongTrace(
          planted(trace, "2.state.globals", [...end.globals!].reverse()),
          files,
          lines,
          state,
        ),
      /^at the end, globals in the order /u,
    ],
    // After each operation, its storage the row's and every other store its end's.
    [
      "view",
      () => wrongTrace(trace, files, lines, { ...state, views: [stored, { k: 7 }, stored] }),
      /^after operation 1, storage /u,
    ],
    [
      "global between",
      () =>
        wrongTrace(
          planted(trace, "1.state.globals", [...end.globals!, { name: "extra", value: 1 }]),
          files,
          lines,
          state,
        ),
      /^after operation 1, globals /u,
    ],
  ] as const)
    assert.match(wrongly() ?? "", expected, name);
  assert.throws(() => wrongTrace(trace, files, lines, viewless), /states its storage after each/u);
  assert.throws(() => {
    // EVIDENCE: test fixture: a trace with one field more than its own, which the reader refuses.
    const planted = { ...trace, planted: 1 } as PlayTrace;
    return wrongTrace(planted, files, lines, state);
  }, /^Error: trace\.planted /u);
});

test("a play is ready until its first run, and waits only on a foreground action of a placed kind whose id is a request's with no completion", async () => {
  // An observation before the first run leaves the session ready.
  const source = 'say "hi", instant\nexit';
  const plan = compileProject([{ path: "main.tease", source }]).plan!;
  const early = playTrace({
    build: await loadPlay(plan, generateJavaScript(plan)),
    fresh: { seed: 7 },
    operations: [{ kind: "observeTime", nowMs: 10, reports: [] }, { kind: "run" }],
  });
  const lines = ["observe 10", "run", ...says("hi"), closing()];
  assert.equal(
    wrongTrace(early, { "main.tease": source }, lines, { way: "plain", views: [{}, {}] }),
    null,
  );
  assert.throws(
    () => eventLines(planted(early, "0.state.status", "running")),
    named("state.status", "is "),
  );
  // A timer's block whose `goto` drops the wait it suspended, unsettled (`docs/runtime/TIME-AND-MEDIA.md`): once the
  // room's wait completes at 4000, the session runs on, waiting for none.
  const files = ["main.tease", "room.tease"].map((path) => ({
    path,
    source: readFileSync(`tests/helpers/generated-waiting/modules/block-goto/${path}`, "utf8"),
  }));
  const goto = compileProject(files).plan!;
  const dropped = playTrace({
    build: await loadPlay(goto, generateJavaScript(goto)),
    fresh: { seed: 7 },
    operations: [
      { kind: "run" },
      ...[1000, 3000].flatMap((nowMs): PlayStep[] => [
        { kind: "observeTime", nowMs, reports: [] },
        { kind: "run" },
      ]),
      { kind: "observeTime", nowMs: 4000, reports: [] },
    ],
  });
  assert.doesNotThrow(() => eventLines(dropped));
  // EVIDENCE: test fixture: a projected state is an object with its `status`.
  assert.equal((dropped.operations[5]!.state as { status: unknown }).status, "running");
  assert.throws(
    () => eventLines(planted(dropped, "5.state.status", "waiting")),
    named("state.status", "is "),
  );
});
