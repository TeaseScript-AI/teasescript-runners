import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { parseMessageMarkup } from "../../../src/message-markup.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { interpreterEventProblem } from "../../../src/runtime/event-validation.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { onFork } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Forms on generated code. The operation helpers below each run on a fork of the session they are given, so a test may
// take several ways from one stop; a stop reads the session's state, and stops compare by their saves.

/** A script's generated build: a fresh session of it with no reading times, and the restore of a save on it. */
type Plan = {
  readonly fresh: () => GeneratedRuntimeSession;
  readonly restore: (text: string) => GeneratedRuntimeSession;
};

/** `source`'s build, which compiles with no diagnostic but `warnings`. */
async function compiled(source: string, warnings: readonly string[] = []): Promise<Plan> {
  const plan = compileValidPlan(source, {}, warnings);
  const build = await loadPlay(plan, generateJavaScript(plan));
  return {
    fresh: () =>
      createFreshGeneratedSession(build, {
        baseDelayMs: 0,
        delayPerWordMs: 0,
        delayPerCharacterMs: 0,
      }),
    restore: (text) => restoreGeneratedSession(build, text),
  };
}

/** A session at a stop, read as the state it holds. */
class Stop {
  constructor(readonly session: GeneratedRuntimeSession) {}
  get chain() {
    return this.session.inspectState().chain;
  }
  get foregroundAction() {
    return this.session.inspectState().state.foregroundAction;
  }
  get lastSettlement() {
    return this.session.inspectState().state.lastSettlement;
  }
  get status() {
    return this.session.view().status;
  }
  get failure() {
    return this.session.view().failure;
  }
}

/** `operate` on a fork of `stop`'s session: its outcome and events, and the stop it leaves. */
function forked<Outcome>(
  stop: Stop,
  operate: (fork: GeneratedRuntimeSession) => {
    outcome: Outcome;
    events: readonly GeneratedEvent[];
  },
) {
  const { outcome, events, session } = onFork(stop.session, operate);
  return { outcome, events, snapshot: new Stop(session) };
}

/** A fresh session of `plan`, not yet run. */
function fresh(plan: Plan): Stop {
  return new Stop(plan.fresh());
}

function run(_plan: Plan, stop: Stop) {
  return forked(stop, (fork) => ({ outcome: null, events: fork.run().events }));
}

function observeTime(_plan: Plan, stop: Stop, nowMs: number) {
  return forked(stop, (fork) => fork.observeTime(nowMs, []));
}

function completeAction(
  _plan: Plan,
  stop: Stop,
  request: Parameters<GeneratedRuntimeSession["completeAction"]>[0],
) {
  return forked(stop, (fork) => fork.completeAction(request));
}

function updateInteraction(
  _plan: Plan,
  stop: Stop,
  request: Parameters<GeneratedRuntimeSession["updateInteraction"]>[0],
) {
  return forked(stop, (fork) => fork.updateInteraction(request));
}

/** `stop`'s save, read back on `plan`'s build, which must save as the original. */
function roundTrip(plan: Plan, stop: Stop): Stop {
  const restored = plan.restore(stop.session.exportSave());
  assert.equal(restored.exportSave(), stop.session.exportSave());
  return new Stop(restored);
}

const SPEAKER = 'speaker mistress {\n  displayName: "Mistress"\n}\n';

function opened(plan: Plan) {
  const result = run(plan, fresh(plan));
  const action = result.snapshot.foregroundAction;
  const ui = action?.kind === "interaction" ? action.ui : null;
  assert.ok(
    ui?.kind === "form",
    result.snapshot.failure?.message ?? `expected a form, got ${action?.kind}`,
  );
  return { ...result, actionId: action!.actionId, ui };
}

function select(plan: Plan, snapshot: Stop, fieldId: string, optionIndex: number) {
  const actionId = snapshot.foregroundAction!.actionId;
  const result = updateInteraction(plan, snapshot, {
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "select", fieldId, optionIndex },
  });
  assert.equal(result.outcome.kind, "updated");
  return result.snapshot;
}

function submitted(plan: Plan, snapshot: Stop) {
  const result = completeAction(plan, snapshot, {
    actionId: snapshot.foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "submit" },
  });
  assert.equal(result.outcome.kind, "completed");
  return { ...result, finished: run(plan, result.snapshot) };
}

function said(events: readonly GeneratedEvent[]): string[] {
  return events.flatMap((event) =>
    event.kind === "say"
      ? [`${event.presentation.kind} ${event.speaker?.identifier ?? "nobody"}: ${event.text}`]
      : event.kind === "actionRequested"
        ? ["form opens"]
        : [],
  );
}

const SETTINGS = `askForm as mistress "Adjust your settings", hint: "Change values", fields: {
    enabled: { value: false, description: "Turn it on" },
    intensity: [{ text: "Low", background: "seagreen" }, { text: "High", background: "red" }],
    level: { options: [{ text: "Low", value: 1 }, { text: "High", value: 3 }], value: 3, description: "How *hard*" }
}, submit: "Continue", outro: "Then press Continue."`;

test("askForm says its question, then its descriptions and outro as prose, and returns typed answers", async () => {
  const plan = await compiled(
    `${SPEAKER}let settings = ${SETTINGS}\nlet next: integer = settings.level + 1\nlet on: boolean = settings.enabled\nlet name: string = settings.intensity\nexit`,
  );
  const { snapshot, events, ui } = opened(plan);
  assert.deepEqual(said(events), [
    "bubble mistress: Adjust your settings",
    "prose mistress: enabled: Turn it on\nlevel: How hard\n\nThen press Continue.",
    "form opens",
  ]);
  // The prose is its descriptions and outro parsed as markup, as a say would show them.
  const prose = events.find((event) => event.kind === "say" && event.presentation.kind === "prose");
  assert.ok(prose?.kind === "say");
  assert.deepEqual(
    prose.content,
    parseMessageMarkup("enabled: Turn it on\nlevel: How *hard*\n\nThen press Continue."),
  );
  assert.equal(prose.text, prose.content.visibleText);
  assert.equal(ui.hint, "Change values");
  assert.deepEqual(ui.submit, { text: "Continue" });
  assert.deepEqual(
    ui.fields.map((field) => [field.id, field.kind]),
    [
      ["enabled", "boolean"],
      ["intensity", "cycle"],
      ["level", "cycle"],
    ],
  );
  // The question and prose are not said again after a restore.
  const restored = roundTrip(plan, snapshot);
  const edited = select(plan, select(plan, restored, "enabled", 1), "intensity", 1);
  const { events: settled, finished } = submitted(plan, edited);
  assert.deepEqual(
    settled.flatMap((event) => (event.kind === "playerTranscript" ? [event.text] : [])),
    ["✓ enabled, intensity: High, level: High"],
  );
  assert.deepEqual(said(finished.events), []);
  const bindings = new Map(
    finished.snapshot.chain[0]!.bindings.map((binding) => [binding.name, binding.value]),
  );
  assert.equal(bindings.get("next"), 4);
  assert.equal(bindings.get("on"), true);
  assert.equal(bindings.get("name"), "High");
});

test("the compact and parenthesized forms mean the same, and evaluate their arguments once in written order", async () => {
  const source = (form: string) =>
    `${SPEAKER}let order: string[] = []\nfunction mark(name: string): string {\n  order.add(name)\n  return name\n}\nlet answers = ${form}\nexit`;
  const compact = await compiled(
    source(
      `askForm as mistress mark("Question"), submit: mark("Go"), fields: { on: mark("x") == "x" }, hint: mark("Help")`,
    ),
  );
  const bounded = await compiled(
    source(
      `askForm as mistress (mark("Question"), submit: mark("Go"), fields: { on: mark("x") == "x" }, hint: mark("Help"))`,
    ),
  );
  for (const plan of [compact, bounded]) {
    const { snapshot, ui, events } = opened(plan);
    assert.deepEqual(said(events), ["bubble mistress: Question", "form opens"]);
    assert.equal(ui.hint, "Help");
    assert.deepEqual(ui.submit, { text: "Go" });
    const order = snapshot.chain[0]!.bindings.find((binding) => binding.name === "order")!.value;
    assert.deepEqual(order, { kind: "list", items: ["Question", "Go", "x", "Help"] });
  }
  // Without a question, descriptions, or outro, nothing is said before the form opens.
  const silent = await compiled("let answers = askForm fields: { on: false }\nexit");
  assert.deepEqual(said(opened(silent).events), ["form opens"]);
});

test("askForm reports what the compiler can see is wrong", () => {
  const cases: readonly (readonly [string, string])[] = [
    ['askForm "Q"', "askForm needs its fields, as in 'fields: { enabled: false }'."],
    ['askForm "Q", fields: { on: false }, submt: "Go"', "Unknown askForm option 'submt'"],
    [
      'askForm fields: { level: { type: "intger" } }',
      "askForm field 'level': unknown type 'intger' (use 'integer').",
    ],
    [
      'askForm fields: { on: { value: false, label: "On" } }',
      "askForm field 'on': unknown property 'label'.",
    ],
    ["askForm fields: 5", "'fields:' takes an object or dict of fields"],
    // An optional answer may be null, so it needs a place that takes null.
    [
      'askForm fields: { n: { type: "integer", optional: true } }\nlet m: integer = answers.n',
      "cannot start as a whole number (integer) or null",
    ],
    ['askForm fields: { on: false }, hint: ["a"]', "A list cannot be an input hint."],
    // At the time limit the answers are submitted as they stand, so each written field starts with one.
    [
      'askForm fields: { n: { type: "integer" } }, timeout: 1 s, onTimeout: "submit"',
      `askForm field 'n': onTimeout: "submit" needs a value in every field. Give it 'value:'.`,
    ],
    [
      'askForm fields: dict { n: { type: "integer" } }, timeout: 1 s, onTimeout: "submit"',
      `askForm field 'n': onTimeout: "submit" needs a value in every field. Give it 'value:'.`,
    ],
  ];
  for (const [form, message] of cases) {
    const diagnostics = compileSource(`let answers = ${form}\nexit`).diagnostics;
    assert.ok(
      diagnostics.some((diagnostic) => diagnostic.message.includes(message)),
      `${form}: ${JSON.stringify(diagnostics.map((diagnostic) => diagnostic.message))}`,
    );
  }
});

/** Opens and commits typed fields through their editor, as the composer does. */
function edit(plan: Plan, snapshot: Stop, fieldId: string, text: string) {
  let current = snapshot;
  for (const update of [
    { kind: "edit", fieldId },
    { kind: "draft", fieldId, text },
    { kind: "commit", fieldId },
  ]) {
    const result = updateInteraction(plan, current, {
      actionId: current.foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      update,
    });
    if (result.outcome.kind !== "updated" && result.outcome.kind !== "unchanged")
      return { refused: result.outcome, snapshot: current };
    current = result.snapshot;
  }
  return { refused: null, snapshot: current };
}

test("typed fields take their answers in the composer, with their numeric kind, bounds, and optional null", async () => {
  const plan = await compiled(
    [
      "let level = 5",
      "level = level + 0.5",
      "let details = askForm fields: {",
      '  impact: { value: 5, min: 1, max: 10, hint: "1 to 10" }, weight: 5.0, level: level,',
      '  note: { type: "text", optional: true }, day: { type: "date" }',
      "}",
      "let impact: integer = details.impact",
      "let weight: number = details.weight",
      "let note: string? = details.note",
      "let day: date = details.day",
      "exit",
    ].join("\n"),
  );
  const { snapshot, ui } = opened(plan);
  // `5.0`, and a variable that a later assignment makes a number, give number fields.
  assert.deepEqual(
    ui.fields.map((field) => [field.id, field.kind]),
    [
      ["impact", "integer"],
      ["weight", "number"],
      ["level", "number"],
      ["note", "text"],
      ["day", "date"],
    ],
  );
  assert.deepEqual(edit(plan, snapshot, "impact", "2.5").refused, {
    kind: "invalidPayload",
    message: "That is wrong. I asked for a whole number.",
  });
  assert.equal(edit(plan, snapshot, "impact", "11").refused?.kind, "invalidPayload");
  let current = edit(plan, snapshot, "impact", "7").snapshot;
  current = edit(plan, current, "weight", "2.5").snapshot;
  current = edit(plan, current, "day", "2026-10-05").snapshot;
  // A committed field opened again starts from its answer, also after a save, so a submit gives that answer.
  const reopened = updateInteraction(plan, edit(plan, current, "note", "Later").snapshot, {
    actionId: current.foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "edit", fieldId: "note" },
  }).snapshot;
  const restored = roundTrip(plan, reopened);
  assert.equal(restored.session.exportSave(), reopened.session.exportSave());
  const { finished } = submitted(plan, restored);
  const bindings = new Map(
    finished.snapshot.chain[0]!.bindings.map((binding) => [binding.name, binding.value]),
  );
  assert.equal(bindings.get("impact"), 7);
  assert.equal(bindings.get("weight"), 2.5);
  assert.equal(bindings.get("note"), "Later");
  assert.deepEqual(bindings.get("day"), { kind: "date", year: 2026, month: 10, day: 5 });
});

test("typed fields whose starts are null or blank open empty, say why where it is written so, and restore empty", async () => {
  const fields = [
    ["integer", "integer", "7", 7],
    ["number", "number", "2.5", 2.5],
    ["text", "string", '"Owl"', "Owl"],
    ["date", "date", 'toDate("2026-10-05")', { kind: "date", year: 2026, month: 10, day: 5 }],
  ] as const;
  /** The answers of a form with these four fields, submitted as it opened, played on and restored at the form. */
  const answered = async (
    prelude: string,
    start: (type: string) => string,
    warnings: readonly string[],
  ) => {
    const written = fields.map(
      ([type]) => `  f_${type}: { type: "${type}", optional: true, value: ${start(type)} }`,
    );
    const reads = fields.map(([type]) => `let a_${type} = r.f_${type}`);
    const plan = await compiled(
      `${prelude}let r = askForm fields: {\n${written.join(",\n")}\n}\n${reads.join("\n")}\nexit`,
      warnings,
    );
    const { snapshot } = opened(plan);
    const [live, restored] = [snapshot, roundTrip(plan, snapshot)].map((stop) => {
      const { bindings } = submitted(plan, stop).finished.snapshot.chain[0]!;
      return fields.map(([type]) => bindings.find(({ name }) => name === `a_${type}`)!.value);
    });
    assert.deepEqual(restored, live);
    return live;
  };
  const empty = fields.map(() => null);
  for (const start of ["null", '""', '" \\n"'])
    assert.deepEqual(
      await answered(
        "",
        () => start,
        fields.map(() => "TSV039"),
      ),
      empty,
      start,
    );
  // Each start is what a first play's `load` gives, or a value the script stored.
  const loads = fields
    .map(([type, written]) => `let last_${type}: ${written}? = load("${type}", default: null)\n`)
    .join("");
  const saves = fields.map(([type, , fit]) => `save ${fit} as "${type}"\n`).join("");
  assert.deepEqual(await answered(loads, (type) => `last_${type}`, []), empty);
  assert.deepEqual(
    await answered(saves + loads, (type) => `last_${type}`, []),
    fields.map(([, , , value]) => value),
  );

  const messages = (source: string) =>
    compileSource(source).diagnostics.map(({ severity, message }) => `${severity}: ${message}`);
  // A form that submits by itself stops the script at an empty field, so there the advice is a start value.
  for (const [options, written, known] of [
    [
      "",
      "null, so the field starts empty, as without 'value:'. Remove 'value:', or fill it in.",
      "Remove 'value:' to start with an empty field.",
    ],
    [
      ', timeout: 1 s, onTimeout: "submit"',
      'null, but onTimeout: "submit" needs a value in every field, so the Tease stops with an error at this line. Give the field a start value.',
      'Give the field a start value, because onTimeout: "submit" needs one in every field.',
    ],
  ] as const) {
    const form = (value: string) =>
      `let r = askForm fields: { pet: { type: "text", value: ${value} } }${options}\nexit`;
    assert.deepEqual(messages(form("null")), [
      `warning: The value of askForm field 'pet' is ${written}`,
    ]);
    assert.deepEqual(messages(`let last: string? = null\n${form("last")}`), [
      `error: askForm field 'pet' cannot start from 'last', which holds null. ${known}`,
    ]);
  }
});

test("a cycle answer has the type of every option it may return", () => {
  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  // One option returns its value and another its text, so the answer may be 2.5.
  assert.notDeepEqual(
    errors(
      "let answers = askForm fields: { x: [{ text: 1, value: 7 }, { text: 2.5 }] }\nlet n: integer = answers.x",
    ),
    [],
  );
  // Options held by a name are typed as those written in place: each here has its value.
  assert.deepEqual(
    errors(
      'let options = [{ text: "One", value: 1 }]\nlet answers = askForm fields: { x: options }\nlet n: integer = answers.x',
    ),
    [],
  );
  assert.deepEqual(
    errors(
      'let answers = askForm fields: { x: [{ text: "One", value: 1 }, { text: "Two", value: 2 }] }\nlet n: integer = answers.x',
    ),
    [],
  );
  // A field whose kind only the runtime knows may be a cycle of durations, so a duration stays possible.
  assert.deepEqual(
    errors(
      'let tag = "cycle"\nlet answers = askForm fields: { x: { type: tag, options: [1 s, 2 s] } }\nlet value = answers.x\nif value is duration { say value }',
    ),
    [],
  );
  assert.notDeepEqual(
    errors(
      'let tag = "cycle"\nlet answers = askForm fields: { x: { type: tag, options: [1 s, 2 s] } }\nlet value = answers.x\nif value is boolean | string | date | time | datetime | null {} else {\n  let n: number = value + 1\n}',
    ),
    [],
  );
});

test("a form checks when it opens that each field answers within the type the compiler gave it", async () => {
  /** Runs the script, submitting each form as it opens, until it ends or fails. */
  const outcome = async (source: string, warnings: readonly string[] = []) => {
    const plan = await compiled(source, warnings);
    let current = run(plan, fresh(plan)).snapshot;
    while (current.status === "waiting" && current.foregroundAction?.kind === "interaction")
      current = run(plan, submitted(plan, current).snapshot).snapshot;
    return current;
  };
  const failure = async (source: string) => {
    const ended = await outcome(source);
    assert.equal(ended.status, "failed", source);
    return [ended.failure?.code, ended.failure?.message];
  };
  // A descriptor cannot gain `type:` later: a store that adds a property is an error (V30 §15, ADR 0021 rule 4).
  assert.deepEqual(
    compileSource('let f = { value: 1 }\nlet a = askForm fields: { x: f }\nf.type = "number"\nexit')
      .diagnostics.filter((diagnostic) => diagnostic.severity === "error")
      .map((diagnostic) => diagnostic.code),
    ["TSV043"],
  );
  // A parameter may bring properties its default does not show, so its field's answer is checked where it is stored
  // (V30 §20), and a whole answer passes.
  assert.equal(
    (
      await outcome(
        'function ask(desc = { value: 1 }) {\n  let a = askForm fields: { x: desc }\n  let n: integer = a.x\n}\nask({ value: 1, type: "number" })\nexit',
        ["TSV041"],
      )
    ).status,
    "halted",
  );
  // A cycle that becomes a text field, and a choice object that brings a value its type does not show.
  assert.equal(
    (
      await failure(
        'let f = { x: { options: [1, 2] } }\nfor i in [1, 2] {\n  let a = askForm fields: f\n  let n: integer = a.x\n  repeat n {}\n  f.x = { value: "Ada" }\n}\nexit',
      )
    )[0],
    "TSR058",
  );
  assert.equal(
    (
      await failure(
        'function edit(opt = { text: "One" }) {\n  let a = askForm fields: { x: [opt] }\n  let n: string = a.x\n  say n.length, instant\n}\nedit({ text: "One", value: 1 })\nexit',
      )
    )[0],
    "TSR058",
  );
  // A field whose kind only the runtime knows may be a cycle of any choice value: durations, calendar durations, or
  // angles.
  for (const [options, answer] of [
    ["[1 s, 2 s]", "1 second"],
    ["[1 calendar day, 2 calendar days]", "1 calendar day"],
    ["[90 deg, pi rad]", "90°"],
  ] as const) {
    const plan = await compiled(
      `let tag = "cycle"\nlet answers = askForm fields: { x: { type: tag, options: ${options} } }\nsay answers.x\nexit`,
    );
    const opened = run(plan, fresh(plan)).snapshot;
    assert.equal(opened.foregroundAction?.kind, "interaction", opened.failure?.message);
    const answered = submitted(plan, opened).finished;
    assert.deepEqual(
      answered.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      [answer],
      options,
    );
  }
  // Data that matches what the compiler saw opens and answers as typed.
  const matching = await outcome(
    'let f = { value: false, text: "Owned" }\nlet a = askForm fields: { x: f, y: [{ text: "One", value: 1 }, { text: "Two", value: 2 }] }\nlet owned: boolean = a.x\nlet n: integer = a.y\nexit',
  );
  assert.equal(matching.status, "halted", matching.failure?.message);
  // A computed choice object in a written list may return its value or its text.
  assert.deepEqual(
    compileSource(
      'let option = { text: "One", value: 1 }\nlet answers = askForm fields: { x: [option] }\nlet n: integer | string = answers.x\nexit',
    ).diagnostics,
    [],
  );
  // A parenthesized `optional: false` is still false, and an integer field does not start with a decimal number.
  assert.deepEqual(
    compileSource(
      'let a = askForm fields: { x: { type: "text", value: "A", optional: (false) } }\nlet n: string = a.x\nexit',
    ).diagnostics,
    [],
  );
  assert.deepEqual(
    compileSource(
      'let a = askForm fields: { x: { type: "integer", value: 5.0 } }\nexit',
    ).diagnostics.map((diagnostic) => diagnostic.message),
    ["askForm field 'x': an integer field starts with a whole number (integer), not a number."],
  );
});

test("a dict of fields keeps its keys and order, labels its buttons by text, and types its answers", async () => {
  const plan = await compiled(
    [
      'let toyIds = ["12", "3", "x"]',
      'let names = dict { "12": "Rope", "3": "Cuffs", "x": "Gag" }',
      "let toys = dict {}",
      "for id in toyIds {",
      '  let owned: boolean = load "toys.${id}", default: false',
      "  toys[id] = { value: owned, text: names[id] }",
      "}",
      'let selected = askForm "Which toys do you own?", fields: toys',
      'let rope: boolean = selected["12"]',
      "let levels = dict {}",
      'for category in ["pain", "speed"] { levels[category] = { value: 5, min: 1, max: 10 } }',
      'let ratings = askForm("Set levels", fields: levels)',
      'let pain: integer = ratings["pain"]',
      "exit",
    ].join("\n"),
    // The stored value and the two answers come from outside the script, so the typed places check them when it runs.
    ["TSV041", "TSV041", "TSV041"],
  );
  const first = opened(plan);
  // The keys identify the fields, in the dict's order; `text:` only labels them.
  assert.deepEqual(
    first.ui.fields.map((field) => [field.id, field.text]),
    [
      ["12", "Rope"],
      ["3", "Cuffs"],
      ["x", "Gag"],
    ],
  );
  const toys = submitted(plan, select(plan, first.snapshot, "3", 1)).finished.snapshot;
  const binding = (snapshot: Stop, name: string) =>
    snapshot.chain[0]!.bindings.find((candidate) => candidate.name === name)?.value;
  assert.deepEqual(binding(toys, "selected"), {
    kind: "dict",
    entries: [
      { key: "12", value: false },
      { key: "3", value: true },
      { key: "x", value: false },
    ],
  });
  // The compiler knows the dict's numbers are integers, so a level is a whole number within its bounds.
  assert.deepEqual(edit(plan, toys, "pain", "2.5").refused, {
    kind: "invalidPayload",
    message: "That is wrong. I asked for a whole number.",
  });
  const rated = submitted(plan, edit(plan, toys, "pain", "7").snapshot).finished.snapshot;
  assert.equal(binding(rated, "pain"), 7);
});

test("a loop goes through the answers of a dict of fields where the form is asked, as through any dict", async () => {
  const plan = await compiled(
    [
      'for id, owned in askForm "Which toys do you own?", fields: dict { "rope": false, "gag": false } {',
      '  say "${id}: ${owned}"',
      "}",
      "exit",
    ].join("\n"),
  );
  const first = opened(plan);
  const { finished } = submitted(plan, select(plan, first.snapshot, "gag", 1));
  assert.deepEqual(said(finished.events), [
    "bubble nobody: rope: false",
    "bubble nobody: gag: true",
  ]);
  // A form of object fields returns an object, which a loop does not go through.
  const messages = compileSource(
    'for id in askForm("Which?", fields: { rope: false }) { say id }\nexit',
  ).diagnostics.map((diagnostic) => diagnostic.message);
  assert.equal(messages.length, 1);
  assert.match(
    messages[0]!,
    /^A 'for' loop goes through a list, set, dict, or range, but .* is an object\.$/,
  );
});

test("fields the compiler cannot know open the form with the shape of their value", async () => {
  const ask = (argument: string, use: string) =>
    compiled(
      `function ask(fields) {\n    let answers = askForm fields: fields\n    ${use}\n}\nask(${argument})\nexit`,
    );
  const restored = (plan: Plan, snapshot: Stop) => roundTrip(plan, snapshot);

  // A dict opens a dict form, whose answers a loop goes through, and an object still opens an object form, also when
  // the open form and the settled one are restored.
  for (const [argument, use, shape, said] of [
    [
      'dict { "rope": false, "gag": true }',
      "for key in answers { say key, instant }",
      "dict",
      ["rope", "gag"],
    ],
    ["{ rope: true }", "say answers.rope, instant", "object", ["true"]],
  ] as const) {
    const plan = await ask(argument, use);
    const { snapshot, ui } = opened(plan);
    assert.equal(ui.shape, shape);
    const { finished } = submitted(plan, restored(plan, snapshot));
    assert.deepEqual(
      finished.events.flatMap((event) => (event.kind === "say" ? [event.text] : [])),
      said,
    );
    restored(plan, finished.snapshot);
  }

  // Any other value fails when the form would open.
  const number = await ask("5", "say answers, instant");
  const failure = run(number, fresh(number)).snapshot.failure;
  assert.deepEqual(
    [failure?.code, failure?.message],
    [
      "TSR052",
      "askForm fields: must be an object or a dict of fields, not a whole number (integer).",
    ],
  );
});

test("a dict of fields of different kinds says each type, and answers in the union to narrow", async () => {
  const menu = [
    'let settingId = "impact"',
    "let menu: object dict = dict {}",
    'menu[settingId] = { type: "number", value: 2.5, min: 1, max: 10 }',
    'menu["enabled"] = { type: "boolean", value: false, text: "Enabled" }',
    'menu["intensity"] = { type: "cycle", options: ["Low", "High"] }',
    'menu["day"] = { type: "date", optional: true }',
  ];
  const plan = await compiled(
    [
      ...menu,
      "let answers = askForm(fields: menu)",
      "let answer = answers[settingId]",
      "let next: number = 0",
      "if answer is number { next = answer + 1 }",
      "exit",
    ].join("\n"),
  );
  const { snapshot, ui } = opened(plan);
  assert.deepEqual(
    ui.fields.map((field) => [field.id, field.kind]),
    [
      ["impact", "number"],
      ["enabled", "boolean"],
      ["intensity", "cycle"],
      ["day", "date"],
    ],
  );
  const { finished } = submitted(plan, snapshot);
  assert.equal(
    finished.snapshot.chain[0]!.bindings.find((binding) => binding.name === "next")?.value,
    3.5,
  );
  // Values of different shapes in one dict do not prove one kind: a field may be a number or a cycle here.
  const merged =
    'let levels = dict {}\nlevels["a"] = { value: 5 }\nlevels["b"] = { options: ["x", "y"] }\nlet r = askForm fields: levels\n';
  assert.deepEqual(compileSource(`${merged}exit`).diagnostics, []);
  assert.deepEqual(
    compileSource(`${merged}let n: integer = r["a"]\nexit`).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.span.start.line,
    ]),
    [["TSV041", 4]],
  );
  // A start's number kind is the type the compiler gives the dict's starts: `number` where one may be a number, so a
  // whole start opens a number field (V30 §20, ADR 0021 1.2).
  const widened = await compiled(
    [
      ...menu,
      'menu["level"] = { value: 5 }',
      "let answers = askForm(fields: menu)",
      'let level = answers["level"]',
      "exit",
    ].join("\n"),
  );
  const levelOpen = opened(widened);
  assert.deepEqual(levelOpen.ui.fields.find((field) => field.id === "level")?.kind, "number");
  assert.equal(
    submitted(widened, levelOpen.snapshot).finished.snapshot.chain[0]!.bindings.find(
      (binding) => binding.name === "level",
    )?.value,
    5,
  );
});

test("a written dict of fields types each entry by what it shows", async () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  // A written `optional: false` keeps the answers required, and a written type decides the kind.
  assert.deepEqual(
    diagnostics(
      'let r = askForm fields: dict { "n": { value: 1, optional: false } }\nlet n: integer = r["n"]',
    ),
    [],
  );
  const plan = await compiled(
    'let r = askForm fields: dict { "n": { type: "number", value: 1 }, "m": { type: "number", value: 2 } }\nlet n: number = r["n"]\nexit',
  );
  assert.deepEqual(
    opened(plan).ui.fields.map((field) => [field.id, field.kind]),
    [
      ["n", "number"],
      ["m", "number"],
    ],
  );
  // A cycle of numbers takes no number in the composer, so it does not share the dict's number kind.
  assert.deepEqual(
    diagnostics(
      'let r = askForm fields: dict { "cycle": { options: [1.5, 2.5], value: 1.5 }, "level": { value: 2 } }',
    ),
    [],
  );
  // One dict has one number kind for fields without `type:`: whole and decimal starts combine to `number` (V30 §20).
  assert.deepEqual(
    diagnostics('let r = askForm fields: dict { "a": 1, "b": 2.5 }\nlet n: number = r["a"]'),
    [],
  );
});

test("a dict of fields proves its answers only by metadata its values have when the form opens", async () => {
  const diagnostics = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  // A toggle and a cycle of text in one dict answer in the generic union.
  assert.equal(
    diagnostics(
      'let d = dict {}\nd["a"] = { value: false }\nd["b"] = { options: ["x", "y"] }\nlet r = askForm fields: d\nlet n: boolean = r["b"]',
    ).length,
    1,
  );
  // Values that do not prove one kind (an `integer` start, then `type: "number"`) answer as outside data, which the
  // typed place checks when the script runs (V30 §20), and a whole answer passes.
  const plan = await compiled(
    'let d = dict {}\nd["a"] = { value: 1 }\nfor i in [1, 2] {\n  let r = askForm fields: d\n  let n: integer = r["a"]\n  repeat n {}\n  d["a"] = { type: "number", value: 1 }\n}\nexit',
    ["TSV041"],
  );
  let current = run(plan, fresh(plan)).snapshot;
  while (current.status === "waiting" && current.foregroundAction?.kind === "interaction")
    current = run(plan, submitted(plan, current).snapshot).snapshot;
  assert.equal(current.status, "halted", current.failure?.message);
});

test("askForm with cancel: may return null, which the script checks before reading an answer", async () => {
  const plan = await compiled(
    [
      'let answers = askForm "Settings?", fields: { on: false }, cancel: "Back"',
      'let state = "cancelled"',
      'if answers != null { state = "${answers.on}" }',
      "exit",
    ].join("\n"),
  );
  const { snapshot, actionId, ui } = opened(plan);
  assert.deepEqual(ui.cancel, { text: "Back" });
  const cancelled = completeAction(plan, snapshot, {
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "cancel" },
  });
  const finished = run(plan, cancelled.snapshot).snapshot;
  assert.equal(
    finished.chain[0]!.bindings.find((binding) => binding.name === "state")?.value,
    "cancelled",
  );
  // (a cancellable form's answer may be `null`, so reading a field of it unchecked is an error, V30 §18, §20)
  const unchecked = compileSource(
    'let a = askForm fields: { on: false }, cancel: "Back"\nlet b: boolean = a.on\nexit',
  );
  assert.equal(unchecked.plan, null);
  assert.ok(unchecked.diagnostics.some((diagnostic) => diagnostic.severity === "error"));
});

test("askBooleans asks with one toggle per text and returns their states in order, or null when cancelled", async () => {
  const plan = await compiled(
    [
      'let selected = askBooleans(message: "Choose all that apply", texts: ["A", "B", "A"], prefill: [true, false, false])',
      "let last: boolean = selected[2]",
      'let again = askBooleans("Again?", texts: ["X"], prefill: [false], cancel: "Back")',
      "exit",
    ].join("\n"),
  );
  const { snapshot, ui, events } = opened(plan);
  assert.deepEqual(said(events), ["bubble nobody: Choose all that apply", "form opens"]);
  // Repeated texts are separate toggles, numbered in order.
  assert.deepEqual(
    ui.fields.map((field) => [field.id, field.text, field.kind]),
    [
      ["0", "A", "boolean"],
      ["1", "B", "boolean"],
      ["2", "A", "boolean"],
    ],
  );
  const first = submitted(plan, select(plan, snapshot, "2", 1));
  assert.deepEqual(
    first.events.flatMap((event) => (event.kind === "playerTranscript" ? [event.text] : [])),
    ["✓ A, ✗ B, ✓ A"],
  );
  const binding = (state: Stop, name: string) =>
    state.chain[0]!.bindings.find((candidate) => candidate.name === name)?.value;
  assert.deepEqual(binding(first.finished.snapshot, "selected"), {
    kind: "list",
    items: [true, false, true],
  });
  const second = first.finished.snapshot;
  const cancelled = completeAction(plan, second, {
    actionId: second.foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "cancel" },
  });
  assert.equal(binding(run(plan, cancelled.snapshot).snapshot, "again"), null);

  const errors = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((diagnostic) => diagnostic.message);
  assert.deepEqual(errors('let a = askBooleans(texts: ["A", "B"], prefill: [true])'), [
    "askBooleans has 2 texts but 1 prefill value. Give one prefill value for each text.",
  ]);
  assert.deepEqual(errors('let a = askBooleans("Q", texts: ["A"])'), [
    `askBooleans needs prefill:, as in 'askBooleans "Choose", texts: ["A", "B"], prefill: [true, false]'.`,
  ]);
  assert.deepEqual(
    errors(
      'let a = askBooleans(texts: ["A"], prefill: [true], cancel: "Back")\nlet b: boolean[] = a',
    ),
    [
      "'a' must be checked for null before it is used here: 'askBooleans' on line 1 can give null. Check that 'a' is not null first, or give a fallback of the same type with 'otherwise'.",
    ],
  );
  // Lists of different lengths that the compiler cannot see fail when the form opens.
  const computed = await compiled(
    'let texts = ["A", "B"]\nlet saved = [true]\nlet a = askBooleans(texts: texts, prefill: saved)\nexit',
  );
  const failure = run(computed, fresh(computed)).snapshot.failure;
  assert.deepEqual(
    [failure?.code, failure?.message],
    [
      "TSR058",
      "askBooleans has 2 texts but 1 prefill value. Give one prefill value for each text.",
    ],
  );
  // A host cannot configure the engine's name as its own.
  for (const option of ["builtins", "globals"] as const)
    assert.ok(
      compileSource('let a = askBooleans(texts: ["A"], prefill: [true])\nexit', {
        [option]: ["askBooleans"],
      }).diagnostics.some((diagnostic) => diagnostic.code === "TSV001"),
      option,
    );
});

test("a form with a time limit settles by itself, with its answers as they stand or with null", async () => {
  const source = (onTimeout: string) =>
    [
      `let answers = askForm fields: { on: false, level: { value: 5, min: 1, max: 10 } }, timeout: 30 s, onTimeout: "${onTimeout}"`,
      ...(onTimeout === "submit"
        ? ['let state = "${answers.on} ${answers.level}"']
        : [
            'let state = "none"',
            'if answers != null { state = "${answers.on} ${answers.level}" }',
          ]),
      "exit",
    ].join("\n");
  const state = (snapshot: Stop) =>
    snapshot.chain[0]!.bindings.find((binding) => binding.name === "state")?.value;
  for (const [onTimeout, expected] of [
    ["submit", "true 7"],
    ["cancel", "none"],
  ] as const) {
    const plan = await compiled(source(onTimeout));
    const { snapshot } = opened(plan);
    assert.equal(
      snapshot.foregroundAction?.kind === "interaction" && snapshot.foregroundAction.timeoutMs,
      30_000,
    );
    // The answers as they stand, without the text still being edited.
    let current = edit(plan, select(plan, snapshot, "on", 1), "level", "7").snapshot;
    current = updateInteraction(plan, current, {
      actionId: current.foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      update: { kind: "edit", fieldId: "level" },
    }).snapshot;
    current = updateInteraction(plan, current, {
      actionId: current.foregroundAction!.actionId,
      actionKind: "interaction",
      interactionKind: "form",
      update: { kind: "draft", fieldId: "level", text: "9" },
    }).snapshot;
    assert.equal(
      current.foregroundAction?.kind === "interaction" &&
        current.foregroundAction.form?.editor?.text,
      "9",
    );
    current = roundTrip(plan, current);
    const early = run(plan, observeTime(plan, current, 29_999).snapshot);
    assert.equal(early.snapshot.foregroundAction?.kind, "interaction");
    const observed = observeTime(plan, early.snapshot, 30_000);
    const late = run(plan, observed.snapshot);
    const events = [...observed.events, ...late.events];
    assert.deepEqual(
      events.flatMap((event) => (event.kind === "playerTranscript" ? [event.text] : [])),
      [],
    );
    const settled = events.find((event) => event.kind === "actionCompleted");
    assert.ok(settled?.kind === "actionCompleted");
    assert.equal(
      settled.settlement.actionKind === "interaction" && settled.settlement.settlementKind,
      "timedOut",
    );
    // A form that returns its answers records the options it showed, here of no cycle; one that returns null none.
    assert.deepEqual(
      settled.settlement.actionKind === "interaction" ? settled.settlement.shownOptions : undefined,
      onTimeout === "submit" ? [null, null] : null,
    );
    assert.equal(state(run(plan, late.snapshot).snapshot), expected, onTimeout);
  }
  // A field the form cannot see from the start must still have a value when the form opens.
  const computed = await compiled(
    'let level = dict {}\nlevel["x"] = { type: "integer" }\nlet a = askForm fields: level, timeout: 5 s, onTimeout: "submit"\nexit',
  );
  assert.equal(
    run(computed, fresh(computed)).snapshot.failure?.message,
    `askForm field 'x': onTimeout: "submit" needs a value in every field, but it has none.`,
  );
});

test("a form's answers are the script's own copy, which the kept settlement and the event never share", async () => {
  const plan = await compiled(
    `let settings = askForm "Settings", fields: { enabled: false, sound: true }, submit: "Go"\nsettings.enabled = true\nexit`,
  );
  // One session submits and runs on, so the script's change could reach the settlement and the event it gave.
  const { snapshot, actionId } = opened(plan);
  const { session } = snapshot;
  const { outcome, events } = session.completeAction({
    actionId,
    actionKind: "interaction",
    interactionKind: "form",
    payload: { kind: "submit" },
  });
  assert.equal(outcome.kind, "completed");
  session.run();
  const finished = new Stop(session);
  const shown = (value: unknown) => JSON.stringify(value);
  const binding = finished.chain[0]!.bindings.find((item) => item.name === "settings")!;
  assert.match(shown(binding.value), /"enabled","value":true/);
  // The settlement the session keeps and the completion event still show the answers as given.
  const settlement = finished.lastSettlement;
  assert.ok(settlement?.actionKind === "interaction");
  const completion = events.find((event) => event.kind === "actionCompleted");
  assert.ok(
    completion?.kind === "actionCompleted" && completion.settlement.actionKind === "interaction",
  );
  for (const result of [settlement.result, completion.settlement.result])
    assert.equal(
      shown(result),
      shown({
        kind: "object",
        properties: [
          { name: "enabled", value: false },
          { name: "sound", value: true },
        ],
      }),
    );
});

test("a form with a time limit restores with its fields as they stand", async () => {
  const plan = await compiled(
    'let answers = askForm fields: { level: { value: 5, min: 1, max: 10 }, note: { type: "text", value: "Soft", optional: true } }, timeout: 30 s, onTimeout: "submit"\nexit',
  );
  const { snapshot } = opened(plan);
  // An optional field may be cleared before the form submits by itself.
  const cleared = updateInteraction(plan, snapshot, {
    actionId: snapshot.foregroundAction!.actionId,
    actionKind: "interaction",
    interactionKind: "form",
    update: { kind: "clear", fieldId: "note" },
  });
  assert.equal(cleared.outcome.kind, "updated");
  roundTrip(plan, cleared.snapshot);
  // A form without a time limit, or one that cancels at it, restores with a required field still empty.
  for (const limit of ["", ', timeout: 30 s, onTimeout: "cancel"']) {
    const open = await compiled(
      `let answers = askForm fields: { n: { type: "integer" } }${limit}\nexit`,
    );
    const unanswered = opened(open).snapshot;
    assert.deepEqual(
      unanswered.foregroundAction?.kind === "interaction" &&
        unanswered.foregroundAction.form?.values,
      [null],
      limit,
    );
    roundTrip(open, unanswered);
  }
});

test("a stored answer event refuses a form UI whose accessible name is not a form's", async () => {
  const plan = await compiled(
    'let a = askForm "Settings", fields: { enabled: false }, submit: "Go"\nexit',
  );
  const { snapshot } = opened(plan);
  const { events } = submitted(plan, snapshot);
  const completion = events.find((event) => event.kind === "actionCompleted");
  assert.ok(completion?.kind === "actionCompleted");
  assert.equal(interpreterEventProblem(JSON.parse(JSON.stringify(completion))), null);
  for (const [name, change] of [
    ["a blank accessible name", { accessibleName: { kind: "text", text: " " } }],
    [
      "another kind's default name",
      { accessibleName: { kind: "localizedDefault", key: "password" } },
    ],
    ["a name without its text", { accessibleName: { kind: "text" } }],
  ] as const) {
    const stored = JSON.parse(JSON.stringify(completion));
    Object.assign(stored.settlement.ui, change);
    assert.equal(
      interpreterEventProblem(stored),
      "The settlement of the 'actionCompleted' event must be a settlement with an action kind and ID, and for an answer its kind, text, and a form's UI and answers.",
      name,
    );
  }
});
