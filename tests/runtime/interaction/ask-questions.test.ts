import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import { validateInstructionPlan } from "../../../src/plan/validation.js";
import { withValidationTestStatistics } from "../../../src/validation-testing.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay, type PlayTrace } from "../../helpers/expected-play/trace.js";
import { playValid } from "../../helpers/runtime/emitted-play.js";
import { AMSTERDAM } from "../../helpers/runtime/temporal-fixtures.js";
import { eventsOf } from "../entries/hand-written.js";
import { answer, played, RUN, stateAt, submitted, unchanged } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

const SPEAKERS = 'speaker mistress {\n  displayName: "Mistress"\n}\nspeaker guide {}\n';

/** Each basic ask with a prefill it accepts. */
const ASKS = [
  ["askText", '"Ada"'],
  ["askNumber", "2.5"],
  ["askInteger", "3"],
  ["askDate", 'toDate("2026-10-05")'],
  ["askTime", 'toTime("12:00")'],
  ["askDateTime", 'toDateTime("2026-10-05T12:00")'],
] as const;

/**
 * The events up to the open field: each said text with its speaker, then the field's speaker and hint; `source` gives
 * `warnings`.
 */
function openField(source: string, warnings: readonly string[] = []): string[] {
  const { events, session } = playValid(source, { temporalContext: AMSTERDAM, warnings });
  const { state } = session.inspectState();
  assert.equal(state.foregroundAction?.kind, "interaction", source);
  const speakerName = (id: number | null | undefined) =>
    state.speakers.find((speaker) => speaker.id === id)?.identifier ?? "nobody";
  return events.flatMap((event) => {
    if (event.kind === "say")
      return [`say ${event.speaker?.identifier ?? "nobody"}: ${event.text}`];
    if (event.kind === "actionRequested" && event.action.kind === "interaction") {
      const ui = event.action.ui;
      return [`field ${speakerName(event.action.speakerId)}: ${"hint" in ui ? ui.hint : ""}`];
    }
    return [];
  });
}

test("a basic ask says its question as its speaker, then opens its field with the hint", () => {
  for (const [command, fallback] of ASKS) {
    for (const [ask, expected] of [
      // The named speaker says the question and asks; `hint:` only labels the field.
      [
        `${command} as mistress "Question?", hint: "Help", prefill: ${fallback}`,
        ["say mistress: Question?", "field mistress: Help"],
      ],
      [
        `${command} as mistress ("Question?", prefill: ${fallback}, hint: "Help")`,
        ["say mistress: Question?", "field mistress: Help"],
      ],
      // Without one, the default speaker does both, here after `speaker guide`.
      [`${command}("Question?")`, ["say guide: Question?", "field guide: null"]],
      // Without a question nothing is said.
      [`${command} hint: "Help"`, ["field guide: Help"]],
      [`${command}()`, ["field guide: null"]],
    ] as const) {
      const source = `${SPEAKERS}speaker guide\nlet answer = ${ask}\nexit`;
      assert.deepEqual(openField(source), expected, source);
    }
  }
});

/** Every ask that takes a question, written with `mode` before it, or with its question `message:` named. */
function asksWithQuestion(mode: string): readonly string[] {
  const before = mode === "" ? "" : `${mode} `;
  // Before the parentheses of an ask, a mode is written with its own parentheses, as for a `say` value.
  const beforeParentheses = mode === "" || mode.endsWith(")") ? before : `${mode}() `;
  return [
    ...ASKS.flatMap(([command]) => [
      `${command} as mistress ${before}"Question?"`,
      `${command} ${beforeParentheses}("Question?", hint: "Help")`,
    ]),
    `askChoice ${before}"Question?"`,
    `askChoice ${beforeParentheses}(message: "Question?")`,
    `askForm ${before}"Question?", fields: { level: 5 }`,
    `askForm ${beforeParentheses}(fields: { level: 5 }, message: "Question?")`,
    `askChoice ${beforeParentheses}("A", "B", prefill: "B", message: "Question?")`,
    `askChoices ${before}"A", "B", message: "Question?"`,
    `askChoices ${beforeParentheses}("A", "B", message: "Question?")`,
    `askImage ${before}("Question?", hint: "Help")`,
    `askImage ${before}(message: "Question?")`,
    `askImage as mistress ${before}("Question?")`,
  ];
}

/** The mode, alignment, and text of each message said before the ask opens, and the kind of its input. */
function questionShown(ask: string): string[] {
  const source = `${SPEAKERS}speaker guide\nlet answer = ${ask}\nexit`;
  const { events, session } = playValid(source, { temporalContext: AMSTERDAM });
  const action = session.inspectState().state.foregroundAction;
  assert.ok(action?.kind === "interaction", source);
  return [
    ...events.flatMap((event) =>
      event.kind === "say"
        ? [`${event.presentation.kind} ${event.presentation.align ?? "-"}: ${event.text}`]
        : [],
    ),
    `opens ${action.ui.kind}`,
  ];
}

test("an ask's question may be shown as prose or a bubble, as by say, and stays a bubble by default", () => {
  for (const [mode, shown] of [
    ["", "bubble -"],
    ["prose", "prose -"],
    ['prose(align: "center")', "prose center"],
    ["bubble", "bubble -"],
  ] as const) {
    for (const ask of asksWithQuestion(mode)) {
      const said = questionShown(ask);
      assert.deepEqual(said.slice(0, -1), [`${shown}: Question?`], ask);
    }
  }
  // The question is said once, in its mode, and the input opens with it, also inside interpolation.
  assert.deepEqual(questionShown('askNumber prose "How many?", prefill: 2'), [
    "prose -: How many?",
    "opens number",
  ]);
  assert.deepEqual(questionShown('askChoice prose "A", "B", message: "Which?"'), [
    "prose -: Which?",
    "opens choice",
  ]);
  assert.deepEqual(questionShown('askChoice as mistress prose message: "Which?", a: "A", b: "B"'), [
    "prose -: Which?",
    "opens choice",
  ]);
  // Before a list or an object the word is the mode where it cannot be a value, as for `say`.
  assert.deepEqual(questionShown('askChoice prose ["A", "B"], message: "Which?"'), [
    "prose -: Which?",
    "opens choice",
  ]);
  assert.deepEqual(questionShown('"${askText as mistress prose(align: "center") "Name?"}"'), [
    "prose center: Name?",
    "opens text",
  ]);
  // Also when an option is a string with its own interpolation, which may hold another such ask, asked first.
  assert.deepEqual(questionShown('"${askText prose(align: "${"cen" + "ter"}") "Name?"}"'), [
    "prose center: Name?",
    "opens text",
  ]);
  assert.deepEqual(
    questionShown('"${askText prose(font: "${askText prose(align: "right") "Font?"}") "Name?"}"'),
    ["prose right: Font?", "opens text"],
  );
});

test("an ask without a question says nothing and opens its input, in every kind of ask", () => {
  for (const ask of [
    // `command()` and `command hint: "Help"` are checked to say nothing by the basic-ask test above.
    ...ASKS.map(([command]) => command),
    "askChoice",
    'askChoice(true: "Sure", false: "No")',
    'askChoice "A", "B"',
    "askForm fields: { level: 5 }",
    'askChoices "A", "B"',
    "askImage()",
    'askImage(hint: "Help")',
  ]) {
    const said = questionShown(ask);
    assert.equal(said.length, 1, `${ask}: ${said.join(", ")}`);
    assert.match(said[0]!, /^opens /u, ask);
  }
});

test("a mode needs a question, and parentheses after the mode hold its options", () => {
  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map(
      (diagnostic) =>
        `${diagnostic.code} ${diagnostic.span.start.column}-${diagnostic.span.end.column} ${diagnostic.message}`,
    );
  assert.deepEqual(errors('let name = askText prose hint: "Help"'), [
    "TSP032 19-24 'prose' shows the question, but this askText has none. Write the question after 'prose', or leave 'prose' out.",
  ]);
  assert.deepEqual(errors("let answers = askForm bubble() (fields: { level: 5 })"), [
    "TSP032 22-30 'bubble' shows the question, but this askForm has none. Write the question after 'bubble', or leave 'bubble' out.",
  ]);
  assert.deepEqual(errors('let picture = askImage prose (hint: "Help")'), [
    "TSP032 23-28 'prose' shows the question, but this askImage has none. Write the question after 'prose', or leave 'prose' out.",
  ]);
  assert.deepEqual(errors('let picture = askImage prose "Show me"'), [
    `TSP017 29-29 askImage takes its question in parentheses after 'prose', as in 'askImage prose ("Show me")'.`,
  ]);
  assert.deepEqual(errors('let pick = askChoice prose "A", "B"'), [
    `TSP032 21-26 'prose' shows the question, but this askChoice has none. Write the question as 'message:', as in 'askChoice prose "Soft", "Hard", message: "How?"', or leave 'prose' out.`,
  ]);
  // As for `say`, parentheses right after the word that nothing follows make the question a call.
  assert.deepEqual(errors('let name = askText prose ("Your name?")'), [
    `TSV018 19-24 Unknown function 'prose'. To show the question as prose, write the question after 'prose' without parentheses around it, as in 'prose "Name?"', or give 'prose' its own parentheses first, as in 'prose() ("Name?")'.`,
  ]);
  assert.deepEqual(errors('let pick = askChoice prose("A", "B", message: "Which?")'), [
    `TSV018 21-26 Unknown function 'prose'. To show the question as prose, give 'prose' its own parentheses first, as in 'askChoice prose() ("Soft", "Hard", message: "How?")'.`,
  ]);
  // A variable of that name is still a question, and an unknown option is reported as for `say`.
  assert.deepEqual(errors('let prose = "Your name?"\nlet name = askText prose, hint: "Help"'), []);
  assert.deepEqual(errors('let prose = ["A"]\nlet pick = askChoice prose[0], b: "B"'), []);
  assert.deepEqual(
    errors(
      'switch askChoice prose { text: "A" }, "B", message: "Which?" {\n  default { say "x" }\n}',
    ),
    [],
  );
  assert.deepEqual(errors('let name = askText prose(size: 3) "Your name?"'), [
    "TSP004 29-29 Unknown prose presentation option 'size'.",
  ]);
});

test("the question, hint, and prefill are evaluated once in written order before the question is said", () => {
  for (const [ask, order] of [
    [
      'askText mark("question"), hint: mark("hint"), prefill: mark("prefill")',
      "question hint prefill",
    ],
    [
      'askText(mark("question"), prefill: mark("prefill"), hint: mark("hint"))',
      "question prefill hint",
    ],
    [
      'askChoice(message: mark("question"), mark("option"), "B", prefill: mark("prefill"))',
      "question option prefill",
    ],
    [
      'askChoice mark("option"), "B", prefill: mark("prefill"), message: mark("question")',
      "option prefill question",
    ],
  ] as const) {
    const source = [
      'let order = ""',
      "function mark(text: string): string {",
      '    order = "${order} ${text}".trim()',
      '    say "marked ${text}"',
      "    return text",
      "}",
      `let answer = ${ask}`,
      "exit",
    ].join("\n");
    const said = openField(source).filter((event) => event.startsWith("say"));
    assert.deepEqual(
      said,
      [...order.split(" ").map((text) => `say nobody: marked ${text}`), "say nobody: question"],
      source,
    );
  }
});

test("a question is text: a list is rejected, and a scalar is shown as text", () => {
  assert.deepEqual(
    compileSource('let answer = askText ["Name?"]\nexit').diagnostics.map(({ code }) => code),
    ["TSV040"],
  );
  assert.deepEqual(openField("let answer = askNumber 5\nexit"), [
    "say nobody: 5",
    "field nobody: null",
  ]);
  // A list the compiler cannot see fails before anything is said or asked.
  const failed = playValid(
    'save ["Name?"] as "q"\nlet answer = askText(load("" + "q", default: null))\nexit',
  );
  assert.equal(failed.failure?.code, "TSR021");
  assert.deepEqual(
    failed.events.filter((event) => event.kind === "say" || event.kind === "actionRequested"),
    [],
  );
});

test("a question has no reading time of its own, so it opens with its field even where no pause fits", async () => {
  // Near the end of scene time, a paced message could not pause; the question needs no pause.
  const plan = compileValidPlan('wait 9007199254740 s\nlet answer = askText "Name?"\nexit');
  // The session's own reading times, not a test's zero ones.
  const session = createFreshGeneratedSession(await loadPlay(plan, generateJavaScript(plan)), {});
  session.run();
  assert.equal(session.observeTime(9_007_199_254_740_000, []).outcome.kind, "observed");
  assert.deepEqual(
    session.run().events.map((event) => (event.kind === "say" ? event.text : event.kind)),
    ["Name?", "actionRequested"],
  );
  const { state } = session.inspectState();
  assert.equal(state.foregroundAction?.kind, "interaction");
  assert.deepEqual(state.backgroundActions, []);
});

const TEXT = (text: string) => answer("text", submitted(text));

/** Who said what in `trace`, each as `speaker: text`, with `presentation`'s mode and alignment when asked for. */
function saidBy(trace: PlayTrace, presentation = false): string[] {
  // EVIDENCE: invariant: a trace's events are projected event records, a say event with its speaker and presentation.
  const events = eventsOf(trace) as readonly {
    kind: string;
    text?: string;
    speaker?: { identifier: string } | null;
    presentation?: { kind: string; align?: string | null };
  }[];
  return events.flatMap((event) => {
    if (event.kind !== "say") return [];
    const shown = presentation
      ? ` ${event.presentation!.kind} ${event.presentation!.align ?? "-"}`
      : "";
    return [`${event.speaker?.identifier ?? "nobody"}${shown}: ${event.text}`];
  });
}

test("a question resumes from a save at every stop as without one, and is said once", async () => {
  // Each field is first answered blank, which is refused, then with "Bo" when its hint is "Type it", or else "Ada".
  const trace = await played(
    [
      SPEAKERS,
      'say "Listen", 2 s',
      'let name = askText as mistress ("Name ${1 + 1}?", prefill: askText("Default?"), hint: "Type it")',
      'say "Hello ${name}", instant',
      "exit",
    ].join("\n"),
    [
      RUN,
      { kind: "observeTime", nowMs: 2000, reports: [] },
      RUN,
      TEXT("  "),
      TEXT("Ada"),
      RUN,
      TEXT("  "),
      TEXT("Bo"),
      RUN,
    ],
  );
  // The prefill's own question is said before the field's; a refused answer says nothing again.
  assert.deepEqual(saidBy(trace), [
    "nobody: Listen",
    "nobody: Default?",
    "mistress: Name 2?",
    "nobody: Hello Bo",
  ]);
  unchanged(trace, 3, "invalidPayload");
  unchanged(trace, 6, "invalidPayload");
  assert.equal(trace.ending, "halted");
});

test("a prose question keeps its mode from a save at every stop, also while its question asks first", async () => {
  // The mode's options are evaluated before the question, so they are kept while the ask in the question waits.
  const trace = await played(
    [
      SPEAKERS,
      'let name = askText as mistress prose(align: "center") ("Name ${askText("Inner?")}?", hint: "Type it")',
      'say "Hello ${name}", instant',
      "exit",
    ].join("\n"),
    [RUN, TEXT("  "), TEXT("Ada"), RUN, TEXT("  "), TEXT("Bo"), RUN],
  );
  assert.deepEqual(saidBy(trace, true), [
    "nobody bubble -: Inner?",
    "mistress prose center: Name Ada?",
    "nobody bubble -: Hello Bo",
  ]);
  assert.equal(trace.ending, "halted");
});

test("hint: and prefill: each follow a comma once, and a mistake names its fix", () => {
  for (const [ask, error] of [
    ['askText "Q", hint: "a", hint: "b"', "TSP032 0:32 Duplicate askText option 'hint'."],
    ['askText "Q" hint: "a"', "TSP017 0:20 Expected ',' before 'hint:'."],
    ['askText "Q", prefill: "d" hint: "a"', "TSP017 0:34 Expected ',' before 'hint:'."],
    ['askText "Q", hint:', "TSP028 1:0 Expected hint text after 'hint:'."],
  ] as const) {
    // The error of the next statement shows that parsing recovered there.
    assert.deepEqual(
      compileSource(`let a = ${ask}\nlet = 1\nexit`).diagnostics.map(
        (item) => `${item.code} ${item.span.start.line}:${item.span.start.column} ${item.message}`,
      ),
      [error, "TSP013 1:4 Expected a variable identifier after 'let'."],
      ask,
    );
  }
});

test("a pending ask with a long question restores from its save", async () => {
  // The question appears in its text preparation and in its say; restore reads the two without native recursion.
  const trace = await played(
    `let q = "Q"\nlet answer = askText(${Array(8000).fill("q").join(" + ")})\nexit`,
  );
  assert.equal(stateAt(trace).foregroundAction?.kind, "interaction");
});

test("validating nested asking prefills takes work in proportion to the plan", () => {
  // Each question's preparation spans its nested prefills; the clear and bypass checks must not walk each span.
  const work = (asks: number) => {
    const plan = compileValidPlan(
      `let answer = ${'askText("Q", prefill: '.repeat(asks - 1)}askText("Q")${")".repeat(asks - 1)}\nexit`,
    );
    return withValidationTestStatistics((finish) => {
      assert.equal(validateInstructionPlan(JSON.parse(JSON.stringify(plan))).valid, true);
      return finish().counts.preparedSayRangeSteps!;
    });
  };
  // A scoped regression oracle for the indexed checks: doubling the nesting at most about doubles the steps.
  const large = work(400);
  const small = work(200);
  assert.ok(large <= 2.2 * small, `${large} steps for 400 asks, ${small} for 200`);
});
