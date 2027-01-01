import assert from "node:assert/strict";
import baseTest from "node:test";

import { normalizeColor } from "../../../src/color.js";
import { MAX_INTERACTION_AGGREGATE_UTF8_BYTES } from "../../../src/interaction-limits.js";
import { compileSource } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  type GeneratedEvent,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import {
  createSerializableList,
  createSerializableObject,
  createSerializableSet,
} from "../../../src/runtime/values/serializable-values.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { onFork } from "./interaction-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Choices on generated code. Each completion below runs on a fork of the session it is given, so a test may take each
// button from one stop; sessions compare by their saves.

const OFFENSES = [
  'let offenses = [{ value: "spank", text: "Spanking", background: "seagreen" }, { text: "Corner" }]',
  'let answer = askChoice back: "Back", offenses, "Lines"',
  "say [answer]",
  "exit",
].join("\n");

const NO_BUTTON =
  "A choice needs at least one button, but every list, set or dict given to it is empty.";

const dictOf = (
  ...entries: readonly (readonly [key: string, value: SerializableRuntimeValue])[]
): SerializableRuntimeValue => ({
  kind: "dict",
  entries: entries.map(([key, value]) => ({ key, value })),
});

/** A build's restore of a save. */
type Form = { readonly restore: (text: string) => GeneratedRuntimeSession };

/**
 * `source`'s generated session, with no reading times and `fresh`'s options, run to its first stop (`pending`), and
 * its build (`plan`). The source compiles knowing the host's `globals`, with no diagnostic but its `warnings`.
 */
async function start(
  source: string,
  fresh: FreshRuntimeOptions = {},
  globals: readonly string[] = [],
  warnings: readonly string[] = [],
) {
  const compiled = compileValidPlan(source, { globals }, warnings);
  const build = await loadPlay(compiled, generateJavaScript(compiled));
  const session = createFreshGeneratedSession(build, {
    ...fresh,
    baseDelayMs: 0,
    delayPerWordMs: 0,
    delayPerCharacterMs: 0,
  });
  const { events } = session.run();
  const plan: Form = { restore: (text) => restoreGeneratedSession(build, text) };
  return { plan, pending: { session, events } };
}

function stateOf(session: GeneratedRuntimeSession) {
  return session.inspectState().state;
}

function buttons(session: GeneratedRuntimeSession) {
  const action = stateOf(session).foregroundAction;
  assert.ok(action?.kind === "interaction" && action.ui.kind === "choice");
  return action.ui.options;
}

function sayTexts(result: { readonly events: readonly GeneratedEvent[] }): string[] {
  return result.events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
}

/** Completes `request` on a fork of `session`. */
function completeAction(
  _plan: Form,
  session: GeneratedRuntimeSession,
  request: Parameters<GeneratedRuntimeSession["completeAction"]>[0],
) {
  return onFork(session, (fork) => fork.completeAction(request));
}

/** Selects the rendered button at `optionIndex` and runs on. */
function select(plan: Form, session: GeneratedRuntimeSession, optionIndex: number) {
  return answer(plan, session, { kind: "selectedOption", optionIndex });
}

function answer(plan: Form, session: GeneratedRuntimeSession, payload: unknown) {
  const action = stateOf(session).foregroundAction;
  assert.ok(action?.kind === "interaction");
  const completed = completeAction(plan, session, {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload,
  });
  assert.equal(completed.outcome.kind, "completed");
  const transcript = completed.events.find((event) => event.kind === "playerTranscript");
  const { events } = completed.session.run();
  return {
    transcript: transcript?.kind === "playerTranscript" ? transcript.text : null,
    finished: { session: completed.session, events },
  };
}

/** `session`'s save, read back on `plan`'s build, which must save as the original. */
function roundTrip(plan: Form, session: GeneratedRuntimeSession): GeneratedRuntimeSession {
  const restored = plan.restore(session.exportSave());
  assert.equal(restored.exportSave(), session.exportSave());
  return restored;
}

/** Completing each button of a started choice, uninterrupted and after a save, gives the same result and transcript. */
function assertEachButtonResumes(
  { plan, pending }: Awaited<ReturnType<typeof start>>,
  expected: readonly (readonly [string, string])[],
) {
  assert.equal(pending.session.view().status, "waiting");
  assert.deepEqual(
    pending.events.filter((event) => event.kind === "developerWarning"),
    [],
  );
  const restored = roundTrip(plan, pending.session);
  expected.forEach(([text, said], index) => {
    const uninterrupted = select(plan, pending.session, index);
    const resumed = select(plan, restored, index);
    assert.equal(uninterrupted.transcript, text, `button ${index}`);
    assert.equal(resumed.transcript, text, `restored button ${index}`);
    assert.deepEqual(sayTexts(uninterrupted.finished), [said], `button ${index}`);
    assert.equal(
      resumed.finished.session.exportSave(),
      uninterrupted.finished.session.exportSave(),
    );
    assert.deepEqual(resumed.finished.events, uninterrupted.finished.events);
  });
}

test("choose is now askChoice: the earlier name is a compile error that names the fix, and is read as askChoice", () => {
  const source = "let rounds = choose as mistress 5 10\nexit";
  const start = source.indexOf("choose");
  assert.deepEqual(
    compileSource(source).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.message,
      diagnostic.span.start.offset,
      diagnostic.span.end.offset,
    ]),
    [
      [
        "TSP032",
        "'choose' is now called 'askChoice', like the other asks that wait for the player's answer. Write 'askChoice' instead.",
        start,
        start + "choose".length,
      ],
      // The options after it are read as those of an askChoice, so a missing comma is reported too.
      [
        "TSP031",
        "Expected ',' or the end of the statement after a choice option.",
        source.indexOf("10"),
        source.indexOf("10") + 2,
      ],
    ],
  );
  // Names that only start with the word stay ordinary identifiers.
  assert.deepEqual(
    compileSource('let chooseOne = askChoice "A", "B"\nsay chooseOne\nexit').diagnostics,
    [],
  );
});

test("a list option gives one button per element, mixed with options with and without a written value", async () => {
  const choice = await start(OFFENSES);
  const { plan, pending } = choice;
  assert.deepEqual(buttons(pending.session), [
    { text: "Back", value: "back" },
    { text: "Spanking", value: "spank", background: normalizeColor("seagreen") },
    { text: "Corner", value: "Corner" },
    { text: "Lines", value: "Lines" },
  ]);
  assertEachButtonResumes(choice, [
    ["Back", '["back"]'],
    ["Spanking", '["spank"]'],
    ["Corner", '["Corner"]'],
    ["Lines", '["Lines"]'],
  ]);

  // Typed text completes the option whose button shows exactly that text.
  const typed = answer(plan, pending.session, { kind: "submittedText", submittedText: "Spanking" });
  assert.deepEqual(sayTexts(typed.finished), ['["spank"]']);
});

test("a list joined with + gives one button per element, in order", async () => {
  const source = [
    'let options = ["Red", "Blue"]',
    'let answer = askChoice ["Back"] + options',
    "say [answer]",
    "exit",
  ].join("\n");
  const choice = await start(source);
  assert.deepEqual(buttons(choice.pending.session), [
    { text: "Back", value: "Back" },
    { text: "Red", value: "Red" },
    { text: "Blue", value: "Blue" },
  ]);
  assertEachButtonResumes(choice, [
    ["Back", '["Back"]'],
    ["Red", '["Red"]'],
    ["Blue", '["Blue"]'],
  ]);
});

test("buttons may return the same value, and each button completes as itself", async () => {
  const source = [
    'let answer = askChoice win: "Open a door", lose: "Open a door", lose: "Open a door"',
    "say [answer]",
    "exit",
  ].join("\n");
  const choice = await start(source);
  assertEachButtonResumes(choice, [
    ["Open a door", '["win"]'],
    ["Open a door", '["lose"]'],
    ["Open a door", '["lose"]'],
  ]);

  // The same text on several buttons cannot be typed; the player selects a button.
  const { plan, pending } = choice;
  const action = stateOf(pending.session).foregroundAction;
  assert.ok(action?.kind === "interaction");
  const typed = completeAction(plan, pending.session, {
    actionId: action.actionId,
    actionKind: "interaction",
    interactionKind: "choice",
    payload: { kind: "submittedText", submittedText: "Open a door" },
  });
  assert.equal(typed.outcome.kind, "invalidPayload");

  // Values that only turn out equal at runtime are allowed as well.
  const computed = await start(
    'let none = null\nlet answer = askChoice [{ text: "A", value: none }, { text: "B", value: none }]\nexit',
  );
  assert.equal(computed.pending.session.view().status, "waiting");
  assert.deepEqual(
    computed.pending.events.filter((event) => event.kind === "developerWarning"),
    [],
  );
});

test("a value written before a list option is the value of every button from that list", async () => {
  const source = [
    'let answer = askChoice win: "Open a door", lose: ["Open a door", "Open a door"]',
    "say [answer]",
    "exit",
  ].join("\n");
  const choice = await start(source);
  assert.deepEqual(buttons(choice.pending.session), [
    { text: "Open a door", value: "win" },
    { text: "Open a door", value: "lose" },
    { text: "Open a door", value: "lose" },
  ]);
  assertEachButtonResumes(choice, [
    ["Open a door", '["win"]'],
    ["Open a door", '["lose"]'],
    ["Open a door", '["lose"]'],
  ]);

  // Choice objects in the list take the written value too, and an empty list adds no buttons.
  const objects = await start(
    'let empty = []\nlet answer = askChoice k: [{ text: "A", background: "gold" }], k: "B", none: empty\nexit',
  );
  assert.deepEqual(
    buttons(objects.pending.session).map((option) => [option.text, option.value]),
    [
      ["A", "k"],
      ["B", "k"],
    ],
  );
});

test("a set option gives one button per member, in insertion order, like a list", async () => {
  const source = [
    'let tags = set["b", "a", "b"]',
    'tags.add("c")',
    "let none = set[]",
    "let answer = askChoice tags, key: set[1, 2], gone: none",
    "say [answer]",
    "exit",
  ].join("\n");
  const choice = await start(source);
  assert.deepEqual(
    buttons(choice.pending.session).map((option) => [option.text, option.value]),
    [
      ["b", "b"],
      ["a", "a"],
      ["c", "c"],
      ["1", "key"],
      ["2", "key"],
    ],
  );
  assertEachButtonResumes(choice, [
    ["b", '["b"]'],
    ["a", '["a"]'],
    ["c", '["c"]'],
    ["1", '["key"]'],
    ["2", '["key"]'],
  ]);

  const result = compileSource("let x = askChoice set[]");
  assert.deepEqual(
    result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
    [["TSV029", NO_BUTTON]],
  );
});

test("a dict option gives one button per entry, in entry order, and each returns its key", async () => {
  // (a replaced entry keeps its place; an entry is any text a button shows, or a button object)
  const choice = await start(
    [
      'let toys: string dict = dict{ "rope": "Band", "soft cuffs": "Cuffs" }',
      'toys["cane"] = "Cane"',
      'toys["rope"] = "Rope"',
      "let none: string dict = dict{}",
      'let answer = askChoice back: "Back", toys, none, dict{ "five": 5 }, dict{ "gold": { text: "Gold", background: "gold" } }, "Rope"',
      "say [answer]",
      "exit",
    ].join("\n"),
  );
  assert.deepEqual(
    buttons(choice.pending.session).map(({ text, background }) => [text, background !== undefined]),
    [
      ["Back", false],
      ["Rope", false],
      ["Cuffs", false],
      ["Cane", false],
      ["5", false],
      ["Gold", true],
      ["Rope", false],
    ],
  );
  assertEachButtonResumes(choice, [
    ["Back", '["back"]'],
    ["Rope", '["rope"]'],
    ["Cuffs", '["soft cuffs"]'],
    ["Cane", '["cane"]'],
    ["5", '["five"]'],
    ["Gold", '["gold"]'],
    ["Rope", '["Rope"]'],
  ]);
});

test("an option returns its value with its own type", async () => {
  const cases = [
    ["let n = askChoice [5, 10, 15]", 1, "10", "[10]"],
    ["let n = askChoice 5, 10", 1, "10", "[10]"],
    ["let n = askChoice [1 min, 90 seconds]", 1, "1 minute 30 seconds", "[1 minute 30 seconds]"],
    ["let n = askChoice [90 deg, pi rad]", 1, "180°", "[180°]"],
    ["let n = askChoice 90 deg, pi rad", 1, "180°", "[180°]"],
    ["let n = askChoice true, false", 1, "false", "[false]"],
    ["let n = askChoice [null]", 0, "null", "[null]"],
    ['let n = askChoice [{ text: 5, background: "gold" }]', 0, "5", "[5]"],
    ['let n = askChoice [{ text: "Five", value: 5 }]', 0, "Five", "[5]"],
    ['let n = askChoice [{ text: "Nothing", value: null }]', 0, "Nothing", "[null]"],
  ] as const;
  for (const [source, index, text, said] of cases) {
    const { plan, pending } = await start(`${source}\nsay [n]\nexit`);
    const selected = select(plan, pending.session, index);
    assert.equal(selected.transcript, text, source);
    assert.deepEqual(sayTexts(selected.finished), [said], source);
    roundTrip(plan, selected.finished.session);
  }
});

test("an empty option list contributes no buttons, and a choice without buttons is an error", async () => {
  const { pending } = await start('let none = []\nlet answer = askChoice none, "Only"\nexit');
  assert.deepEqual(buttons(pending.session), [{ text: "Only", value: "Only" }]);

  for (const source of ["let answer = askChoice []", 'let answer = askChoice [], []\nsay "x"']) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
      [["TSV029", NO_BUTTON]],
      source,
    );
  }

  const empty = await start(
    "let none = []\nlet keys: string dict = dict{}\nlet answer = askChoice none, keys\nexit",
  );
  assert.equal(empty.pending.session.view().status, "failed");
  assert.deepEqual(
    [empty.pending.session.view().failure?.code, empty.pending.session.view().failure?.message],
    ["TSR052", NO_BUTTON],
  );
});

const errors = (source: string) =>
  compileSource(`${source}\nexit`, { globals: ["hostValue"] })
    .diagnostics.filter(({ severity }) => severity === "error")
    .map(({ code, message }) => [code, message]);

test("the only option of askChoice is a list, set or dict, and the error for another says what to write instead", () => {
  const rule = "The only option of askChoice must be a list, set or dict of buttons, but";
  const alone = `To ask a yes or no question, write it after 'message:', as in 'askChoice message: "Ready?"'. For one button to go on, use showButton.`;
  const asked = `Remove it to show Yes and No, or give both buttons a text, as in 'true: "Sure!", false: "No, thanks"'.`;
  for (const [ask, message] of [
    ["askChoice 5", `${rule} '5' is a whole number (integer). ${alone}`],
    ['askChoice go: "Go"', `${rule} '"Go"' is text (string). ${alone}`],
    ['askChoice "Hi " + "Bo"', `${rule} '"Hi " + "Bo"' is text (string). ${alone}`],
    ["askChoice null", `${rule} 'null' is null. ${alone}`],
    // (one error, whatever the button itself has wrong)
    [
      'askChoice { text: "Go", value: [1, 2], background: 5 }',
      `${rule} '{ text: "Go", value: [1, 2], background: 5 }' is an object. ${alone}`,
    ],
    ['askChoice "Go", message: "Ready?"', `${rule} '"Go"' is text (string). ${asked}`],
    ['askChoice true: "Sure", message: "Ready?"', `${rule} '"Sure"' is text (string). ${asked}`],
    [
      "askChoice hostValue",
      `${rule} the type of 'hostValue' is known only when the script runs. If it is the question, write 'askChoice message: hostValue'. If it gives the buttons, write their type where you get them, as in 'let choices: string[] = ["Stay", "Go"]', and then 'askChoice choices'.`,
    ],
  ])
    assert.deepEqual(errors(`let a = ${ask}`), [["TSV029", message]], ask);
  // Outside data of no known type is an error beside a list too.
  assert.match(
    errors('let a = askChoice hostValue otherwise ["Go"]')[0]![1]!,
    /^The only option of askChoice .* is known only when the script runs\./u,
  );
  // A type that allows text beside a list or set, with no test before the ask: the test to write names the type.
  const text =
    "Text is the question, as in 'if choices is string { let answer = askChoice message: choices }'.";
  const followed = (type: string, sentence: string) => {
    const example = /'(if [^']*)'/u.exec(sentence)![1]!;
    assert.deepEqual(errors(`let choices: ${type} = hostValue\n${example}`), [], example);
  };
  followed("string | string[]", text);
  for (const [type, kind, test] of [
    ["string | string[]", "a list", "A list gives the buttons, as in 'if choices is string[] {"],
    ["string | integer[]", "a list", "A list gives the buttons, as in 'if choices is integer[] {"],
    [
      "string | integer?[]",
      "a list",
      "A list gives the buttons, as in 'if choices is integer?[] {",
    ],
    ["string | set", "a set", "A set gives the buttons, as in 'if choices is set {"],
    ["string | string dict", "a dict", "A dict gives the buttons, as in 'if choices is dict {"],
  ] as const) {
    assert.deepEqual(errors(`let x: ${type} = hostValue\nsay askChoice x`), [
      [
        "TSV029",
        `${rule} 'x' is text (string) or ${kind}. Check its type first. ${test} let picked = askChoice choices }'. ${text}`,
      ],
    ]);
    followed(type, `${test} let picked = askChoice choices }'`);
  }
  // A condition written after the question, which an ask without parentheses takes into it.
  for (const [rest, more] of [
    [' == "Yes"', []],
    [" and true", ["TSV043"]],
  ] as const)
    assert.deepEqual(
      errors(`if askChoice "Ready?"${rest} { say "x" }`).filter(([code]) => code !== more[0]),
      [
        [
          "TSV029",
          `${rule} '"Ready?"${rest}' is true or false (boolean). An ask without parentheses takes the rest of the expression. Put the ask in parentheses, as in '(askChoice message: "Ready?") == true'.`,
        ],
      ],
    );
  // The hint also stands where the answer is the result of a function without written types.
  assert.match(
    errors("function show(items) { return askChoice items }\nlet a = show(hostValue)")[0]![1]!,
    /If it is the question, write 'askChoice message: items'\./u,
  );
  // A set of one, a list of one from a function, a text with a value in it as the question, and lists, sets and dicts
  // from outside the script that were checked for `null`.
  for (const source of [
    "let a = askChoice set[5]",
    'function options { return ["Go"] }\nlet a = askChoice options()',
    'let who = "Bo"\nlet a: boolean = askChoice "Ready, ${who}?"',
    "let c: string[]? = hostValue\nif c != null { let a = askChoice c }",
    "let c: string dict? = hostValue\nif c != null { let a = askChoice c }",
    'let c: string[]? = hostValue\nlet a = askChoice go: c otherwise ["Go"]',
    "let c: set? = hostValue\nif c != null {\n    let d = c\n    let a = askChoice d\n}",
    'function show(items) { return askChoice items otherwise ["No"] }\nlet a = show(["Go"])\nlet b = show(["Stay"])',
    'let c: string[] = hostValue\nfunction show(items) { return askChoice items otherwise ["No"] }\nlet a = show(c)\nlet b = show(c)',
  ])
    assert.deepEqual(errors(source), [], source);
});

test("the compiler takes a dict's buttons as texts, its keys, and counts those that surely differ", () => {
  const keys = (count: number) =>
    Array.from({ length: count }, (_, index) => `"k${index}": "A"`).join(", ");
  for (const [source, expected] of [
    ['let n: integer = askChoice dict{ "a": 5 }', ["error TSV041"]],
    ['let d = dict{ "a": 5 }\nlet n: integer = askChoice d', ["error TSV041"]],
    ['let x = askChoice dict{ "a": 5 }, 5', ["error TSV044"]],
    ['let d = dict{ "a": "A" }\nlet x: string = askChoice d, "B"', []],
    ['let n: integer[] = askChoices dict{}, 5: "Five"', []],
    [`let x = askChoice dict{ ${keys(4097)} }`, ["error TSV029"]],
    // (a computed key may be one of the others, and a computed dict may be empty)
    [
      `let k = "k0"\nlet d: string dict = dict{}\nlet x = askChoice dict{ ${keys(4096)}, [k]: "A" }, d`,
      [],
    ],
  ] as const)
    assert.deepEqual(
      compileSource(`${source}\nexit`).diagnostics.map(
        ({ code, severity }) => `${severity} ${code}`,
      ),
      expected,
      source.slice(0, 80),
    );
  // A button object that is not written in the ask, with a text no button can show: the button never opens.
  assert.notDeepEqual(errors('let d = dict{ "a": { text: ["A"] } }\nlet x = askChoice d'), []);
});

test("a dict's key beside another type warns and stops where it is stored, unless the dict is surely empty", async () => {
  const ask = 'let n = askChoice d, 5: "Five"';
  const filled = 'let d = dict{ "a": "A" }';
  for (const [source, warnings] of [
    [`${filled}\nd.remove("a")\n${ask}`, []],
    [`${filled}\nlet e = d\ne.clear()\nd = e\n${ask}`, []],
    [`let d = dict{}\nif load("b", default: true) {\nd["a"] = "A"\nd.remove("a")\n}\n${ask}`, []],
    [`let d = dict{}\nrepeat 2 {\nd["a"] = "A"\nd.clear()\n}\n${ask}`, []],
    [
      `function none {\nlet own = dict{ "a": "A" }\nown.clear()\nreturn own\n}\nlet d = none()\n${ask}`,
      [],
    ],
    [`function pick(d) {\nlet m = askChoice d, 5: "Five"\nreturn m\n}\nlet n = pick(dict{})`, []],
    [`let d = dict{ "a": "A", "b": "B" }\nd.remove("a")\n${ask}`, ["TSV041"]],
    [`let d = dict{}\nif load("b", default: true) { d["a"] = "A" }\n${ask}`, ["TSV041"]],
    [`let d = dict{}\nrepeat 2 { d["a"] = "A" }\n${ask}`, ["TSV041"]],
    [`function some { return dict{ "a": "A" } }\nlet d = some()\n${ask}`, ["TSV041"]],
    [`let d = dict{}\nfunction fill { d["a"] = "A" }\nfill()\n${ask}`, ["TSV041"]],
    [`let d: string dict = load("d", default: dict{ "a": "A" })\n${ask}`, ["TSV041"]],
  ] as const) {
    // (a later use of the number tells nothing again)
    const { plan, pending } = await start(`${source}\nsay "\${n + 1}"\nexit`, {}, [], warnings);
    const ends = buttons(pending.session).map((_, index) => {
      const { finished } = select(plan, pending.session, index);
      return finished.session.view().failure?.code ?? sayTexts(finished);
    });
    assert.deepEqual(ends, warnings.length === 0 ? [["6"]] : ["TSR058", ["6"]], source);
  }
  // What a round leaves in the dict reaches the next one's ask, as does what stood there before the first; a filled dict
  // of one call says nothing of another's; and a parameter without a type keeps the key, as no store checks it there,
  // but not one that a variable's store has checked.
  for (const [source, warnings] of [
    [`let d = dict{}\nrepeat 2 {\n${ask}\nsay n\nd["a"] = "A"\n}`, ["TSV041"]],
    [`let d = dict{}\nrepeat 2 {\n${ask}\nsay n\nd["a"] = "A"\nd.clear()\n}`, []],
    [`${filled}\nrepeat 2 {\n${ask}\nsay n\nd.clear()\n}`, ["TSV041"]],
    [`function show(n: integer) { say n }\n${filled}\nshow(askChoice(d, 5: "Five"))`, ["TSV041"]],
    [`function pick(d: string dict) { ${ask} }\npick(dict{})\npick(dict{ "a": "A" })`, ["TSV041"]],
    [
      `function show(n) {\nlet m: integer = n\nsay m\n}\n${filled}\nshow(askChoice(d, 5: "Five"))\nshow(3)`,
      ["TSV041"],
    ],
    [
      `function show(p) {\nlet m: integer = p\nsay m\n}\n${filled}\n${ask}\nshow(n)\nshow(3)`,
      ["TSV041"],
    ],
    [
      `${filled}\nlet n: integer[] = askChoices d, 5: "Five"\nlet m: integer[] = n\nsay m`,
      ["TSV041"],
    ],
  ] as const)
    compileValidPlan(`${source}\nexit`, {}, warnings);
  // A helper's parameters as the buttons, and a variable of a function called above its line, have no store to follow.
  compileValidPlan(
    'function pick(a, b) { return askChoice a, b }\nlet n = pick("A", "B")\nsay n\nexit',
  );
  compileValidPlan(`let n = pick()\n${filled}\nfunction pick { return askChoice d }\nsay n\nexit`);
});

test("a dict's entry is judged as a button by whether a later entry takes its place", () => {
  const old = '{ text: "Old", value: 1 }';
  for (const [entries, expected] of [
    [`"a": ${old}, [known]: { text: "New" }`, []],
    [`"a": ${old}, [hostValue]: { text: "New" }`, ["warning TSV029"]],
    [`"b": { text: "New" }, [hostValue]: ${old}`, ["error TSV029"]],
    [`[loaded]: ${old}, [loaded]: { text: "New" }`, []],
  ] as const)
    assert.deepEqual(
      compileSource(
        `let known = "a"\nlet loaded: string = load("k", default: "a")\nlet x = askChoice dict{ ${entries} }\nexit`,
        { globals: ["hostValue"] },
      )
        .diagnostics.filter(({ code }) => code === "TSV029")
        .map(({ code, severity }) => `${severity} ${code}`),
      expected,
      entries,
    );
  // A wrong entry is one error, however many choices take its dict, and nothing is told of a removed one.
  const held = `let o = ${old}\nlet d = dict{ "a": o }\n`;
  assert.equal(errors(`${held}let x = askChoice d\nlet y = askChoice d, "B"`).length, 1);
  for (const entry of ['["A"]', '{ text: ["A"] }'])
    compileValidPlan(
      `let d = dict{ "a": ${entry} }\nd.remove("a")\nlet y = askChoice d, "B"\nexit`,
    );
});

test("the tests before an askChoice say what its only option may be", () => {
  // A test before the ask that leaves only a list or set: no warning at the ask either.
  for (const source of [
    "let c: set? = hostValue\nif c != null { let a = askChoice c }",
    "let c: string | string[] = hostValue\nif c is not string { let a = askChoice c }",
    "let c: string | set = hostValue\nif c is string { exit }\nlet a = askChoice c",
    "let c: string | string[] = hostValue\nif c is not string {\n    let d: string | string[] = c\n    let a = askChoice d\n}",
  ])
    assert.deepEqual(
      compileSource(`${source}\nexit`, { globals: ["hostValue"] })
        .diagnostics.filter(({ code }) => code !== "TSV041")
        .map(({ code }) => code),
      [],
      source,
    );
  const codes = (source: string) => errors(source).map(([code]) => code);
  // A test of more than one type, a value put in place of a text, and a test that leaves only `null`, or no known type.
  for (const source of [
    "let x = hostValue\nif x is string[] or x is set { let a = askChoice x }",
    'let x: string | string[] = hostValue\nif x is string { x = ["Go"] }\nlet a = askChoice go: x',
    "function show(x: set?) { if x is not set { return askChoice x } }\nshow(hostValue)",
    'let x = hostValue otherwise "text"\nif x is not string and x is not number and x is not boolean and x is not null { let a = askChoice x }',
  ])
    assert.deepEqual(codes(source), [], source);
  // Of two calls, the text that the test excludes: a warning, and the menu plays.
  assert.deepEqual(
    compileSource(
      'function show(x) {\n    if x is not string {\n        let y = x\n        return askChoice go: y\n    }\n    return "other"\n}\nsay show(["Go"])\nsay show("skip")\nexit',
    ).diagnostics.map(({ code, severity }) => [code, severity]),
    [["TSV078", "warning"]],
  );
  // What a test on the way leaves proves no error, a test that a function's caller makes included: a warning that says why.
  for (const source of [
    "let x = hostValue\nif x is not null { let a = askChoice x }",
    "let x = hostValue\nif x is string[] or x is string { let a = askChoice x }",
    'function show(title) { return askChoice hostValue, message: title }\nif hostValue is string[] { say show("Which?") }',
    'function show(x) { if x is string[] or x is set { return askChoice go: x }\nreturn "other" }\nfunction pass(x) { return show(x) }\nsay pass(hostValue)\nsay pass("skip")',
    "let x: string[]? = hostValue\nif x is null { exit }\nlet a = askChoice x otherwise hostValue",
  ]) {
    assert.deepEqual(codes(source), [], source);
    const warned = compileSource(`${source}\nexit`, { globals: ["hostValue"] }).diagnostics;
    assert.match(
      warned.find(({ code }) => code === "TSV078")!.message,
      /comes from outside the script, so its type is known only when the script runs\.$/u,
    );
  }
  // A written type with `null`, not checked before the ask, also in a `return`.
  for (const [type, body] of [
    ["string[]?", "let a = askChoice x"],
    ["set?", "let a = askChoice x"],
    ["set?", "return askChoice x"],
  ] as const)
    assert.deepEqual(
      codes(`function show(x: ${type}) { ${body} }\nshow(hostValue)`),
      ["TSV043"],
      `${type} ${body}`,
    );
  // A text that one of two calls gives: an error where that call comes to the ask, none where it may not.
  const calls = 'say show("text", false)\nsay show(["Go"], true)';
  assert.deepEqual(codes(`function show(x, ask) { return askChoice x }\n${calls}`), ["TSV029"]);
  const guarded =
    'function show(x, ask) {\n    if not ask { return "other" }\n    return askChoice x\n}\n';
  assert.ok(!codes(guarded + calls).includes("TSV029"));
});

test("the only option of askChoice is an error where the script's own code shows a wrong value with no test before it", () => {
  const codes = (source: string) => errors(source).map(([code]) => code);
  // Written at the ask, stored or copied before it, or given by a call, also beside a call that gives a list.
  for (const source of [
    'let who = "Bo"\nlet a = askChoice "Hi " + who',
    'let x = "Go"\nlet y = x\nlet a = askChoice go: y',
    "let x = null\nlet a = askChoice x",
    "let x = hostValue\nlet y = x\nlet a = askChoice y",
    'function show { let x = "Go"\nreturn askChoice go: x }\nsay show()',
    'function show(x) { return askChoice go: x }\nsay show("Go")\nsay show(hostValue)',
    'function show(x) { return askChoice go: x }\nsay show(["Go"])\nsay show("Go")',
    "function show(x) { let y = x\nreturn askChoice go: y }\nsay show(hostValue)",
    "function show(x) { return askChoice go: x }\nsay show(null)",
    'function show(x) { return askChoice go: x }\nsay show(null)\nsay show("Go")',
  ])
    assert.deepEqual(codes(source), ["TSV029"], source);
  // Two values a variable holds when a function that reads it is called, and what stands in for a `null`.
  for (const source of [
    'let x: string | string[] = "Go"\nfunction show { return askChoice go: x }\nif hostValue == 1 {\n    x = ["Go"]\n    say show()\n} else {\n    x = ["Stay"]\n    say show()\n}',
    "let x: string[]? = null\nlet a = askChoice go: x otherwise hostValue",
  ])
    assert.ok(!codes(source).includes("TSV029"), source);
  // Of values that several calls bring, a test leaves the menu, whatever the compiler still knows of it.
  const tests = [
    "x is string[]",
    "x is string[] or x is set",
    "not (x is not string[] and x is not set)",
  ];
  for (const test of tests)
    for (const skipped of ['"skip"', "4", "false"])
      for (const menu of ["hostValue", '["North","South"]'])
        for (const use of [
          "return askChoice road: x",
          "return askChoice x",
          "say askChoice road: x",
          "let y = x\nreturn askChoice road: y",
        ])
          for (const calls of [
            [skipped, menu],
            [menu, skipped],
          ]) {
            const source = `function show(x) {\n    if ${test} {\n        ${use}\n    }\n    return "other"\n}\n${calls.map((value) => `say show(${value})`).join("\n")}`;
            assert.ok(!codes(source).includes("TSV029"), source);
          }
  // A test whose answer is kept, one in another function, and an earlier exit.
  for (const [before, after] of [
    ["let ok = x is string[]\n    if ok {", "}"],
    ["if menu(x) {", "}"],
    ['if x is not string[] { return "other" }', ""],
  ])
    assert.deepEqual(
      codes(
        `function menu(x) { return x is string[] }\nfunction show(x) {\n    ${before}\n    return askChoice go: x\n    ${after}\n    return "other"\n}\nsay show("skip")\nsay show(hostValue)`,
      ).filter((code) => code === "TSV029"),
      [],
      before,
    );
});

test("an only option that brings null stops the script", async () => {
  const source = "let c: set? = hostValue\nlet d = c\nlet a = askChoice d\nexit";
  const { pending } = await start(
    source,
    { globals: { hostValue: null } },
    ["hostValue"],
    ["TSV041", "TSV078"],
  );
  const { failure } = pending.session.view();
  assert.deepEqual(
    [failure?.code, failure?.message],
    [
      "TSR052",
      "The only option of askChoice must be a list, set or dict of buttons, but this is null.",
    ],
  );
});

test("a retained choice settlement keeps the values its plan wrote", async () => {
  const source = [
    'let text = "Keep"',
    'let more = ["A", "B"]',
    "let pick = askChoice keep: text, more: more",
    "wait 1 s",
    "exit",
  ].join("\n");
  const { plan, pending } = await start(source);
  const done = select(plan, pending.session, 0).finished.session;
  const { foregroundAction, lastSettlement } = stateOf(done);
  assert.equal(foregroundAction?.kind, "delay");
  assert.ok(lastSettlement?.actionKind === "interaction" && lastSettlement.ui.kind === "choice");
  assert.deepEqual(
    lastSettlement.ui.options.map((option) => option.value),
    ["keep", "more", "more"],
  );
  roundTrip(plan, done);
});

test("a computed choice counts a value equal to its button text once", async () => {
  const { pending } = await start(
    'let x = askChoice option, "B"\nexit',
    { globals: { option: "x".repeat(MAX_INTERACTION_AGGREGATE_UTF8_BYTES / 2 + 1) } },
    ["option"],
    ["TSV078"],
  );
  assert.equal(pending.session.view().failure, null);
  assert.equal(pending.session.view().status, "waiting");
});

test("list elements with interpolation select with a fixed seed, and a resume from a save matches", async () => {
  const source = [
    'let pets = ["pet", "toy", "puppy"]',
    'let replies = ["Yes, ${pets}", "No, ${pets}"]',
    'let answer = askChoice replies, "Maybe"',
    "say [answer]",
    "exit",
  ].join("\n");
  const seed = 0x1234_5678;
  const first = await start(source, { seed });
  const again = await start(source, { seed });
  assert.equal(again.pending.session.exportSave(), first.pending.session.exportSave());
  const options = buttons(first.pending.session);
  assert.equal(options.length, 3);
  assert.deepEqual(options[2], { text: "Maybe", value: "Maybe" });

  const restored = roundTrip(first.plan, first.pending.session);
  for (const index of [0, 2]) {
    const uninterrupted = select(first.plan, first.pending.session, index);
    const resumed = select(first.plan, restored, index);
    assert.equal(
      resumed.finished.session.exportSave(),
      uninterrupted.finished.session.exportSave(),
    );
    assert.deepEqual(resumed.finished.events, uninterrupted.finished.events);
    if (index === 2) assert.deepEqual(sayTexts(uninterrupted.finished), ['["Maybe"]']);
  }
});

test("choice options the compiler can see are checked when compiling", () => {
  const cases = [
    [
      'let x = askChoice [["a"]]\nexit',
      "TSV029",
      "A choice list element must be a value or a choice object { value?, text, background? }, not a list or set.",
    ],
    [
      'let x = askChoice a: { text: "A", value: "b" }, "C"',
      "TSV029",
      "This choice option has two values, one before ':' and one in its value property. Keep one.",
    ],
    [
      'let x = askChoice a: [{ text: "A", value: "b" }]',
      "TSV029",
      "This choice option has two values, one before ':' and one in its value property. Keep one.",
    ],
    [
      'let x = askChoice [{ text: "A", value: ["b"] }]\nexit',
      "TSV029",
      "A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value.",
    ],
    [
      'let x = askChoice [{ text: "A", color: "red" }]',
      "TSV029",
      "A choice object can only have 'value', 'text', and 'background', but this one has 'color'. Did you mean 'background'?",
    ],
    [
      "let x = askChoice [{ value: 1 }]",
      "TSV029",
      "A choice object needs a 'text' property to label its button.",
    ],
    [
      'let x = askChoice [{ text: "A", value: 1..2 }]\nexit',
      "TSV029",
      "A choice value must be text, a number, true, false, null, a duration, an angle, or a date or time value.",
    ],
    [
      "let x = askChoice [{ text: {} }]\nexit",
      "TSV042",
      "The text of a choice option cannot be an object.",
    ],
    [
      'let x = askChoice [{ text: "A", background: ["red"] }]\nexit',
      "TSV029",
      'A button background must be an opaque CSS colour, such as "#336699", but this is a list (string[]).',
    ],
    [
      "let x = askChoice [1..2]\nexit",
      "TSV029",
      "A choice option must be a value, a choice object { value?, text, background? }, a list, or a set.",
    ],
    [
      `let x = askChoice [${Array.from({ length: 4097 }, (_, index) => index).join(", ")}]\nexit`,
      "TSV029",
      "A choice can show at most 4096 buttons.",
    ],
    [
      `let x = askChoice [${Array.from({ length: 4096 }, (_, index) => index).join(", ")}], 4096 + 1\nexit`,
      "TSV029",
      "A choice can show at most 4096 buttons.",
    ],
    [
      `let extra: integer? = 1\nlet x = askChoice [${Array.from({ length: 4096 }, (_, index) => index).join(", ")}], extra\nexit`,
      "TSV029",
      "A choice can show at most 4096 buttons.",
    ],
    [
      "speaker vera {}\nlet x = askChoice [vera]\nexit",
      "TSV029",
      "A choice option must be a value, a choice object { value?, text, background? }, a list, or a set.",
    ],
    [
      "speaker vera {}\nlet x = askChoice [{ text: vera }]\nexit",
      "TSV042",
      "The text of a choice option cannot be a speaker.",
    ],
    [
      'let names = ["a"]\nlet x = askChoice [names]\nexit',
      "TSV029",
      "A choice list element must be a value or a choice object { value?, text, background? }, not a list or set.",
    ],
    [
      'let x = askChoice [{ text: "A", background: 1 second }]',
      "TSV029",
      'A button background must be an opaque CSS colour, such as "#336699", but this is a duration.',
    ],
    [
      'let shade: duration? = 1 s\nshowButton "Go", background: shade\nexit',
      "TSV029",
      'A button background must be an opaque CSS colour, such as "#336699", but this is a duration.',
    ],
    [
      'speaker vera {}\nlet x = askChoice as vera speaker, "B"\nexit',
      "TSV029",
      "A choice option must be a value, a choice object { value?, text, background? }, a list, or a set.",
    ],
    [
      'let x = askChoice [set["B"]]\nexit',
      "TSV029",
      "A choice list element must be a value or a choice object { value?, text, background? }, not a list or set.",
    ],
  ] as const;
  for (const [source, code, message] of cases) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.message]),
      [[code, message]],
      source,
    );
  }
});

test("a choice of durations is a duration where the compiler checks numbers and durations", () => {
  assert.deepEqual(
    compileSource('playAudio(file: "x.mp3", startAt: (askChoice [{ text: 1 second }]))\nexit')
      .diagnostics,
    [],
  );
  for (const source of [
    "let x = (askChoice [{ text: -1 s }])..3\nexit",
    'let x = (askChoice [{ text: "A", value: 1 s + 2 s }])..3\nexit',
  ]) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    // A duration is no range bound.
    assert.deepEqual(
      result.diagnostics.map((diagnostic) => diagnostic.code),
      ["TSV010"],
      source,
    );
  }
  assert.deepEqual(compileSource("let x = (askChoice 4 s / 2 s, 3)..5\nexit").diagnostics, []);
});

test("choice options known only at runtime are checked before the choice opens", async () => {
  // A list `o` from outside the script is checked when the choice opens (V30 §11: an identity call would type it).
  const outside = 'let x = askChoice o, "B"\nexit';
  const cases: readonly (readonly [
    source: string,
    ending: string,
    o?: SerializableRuntimeValue,
    warnings?: readonly string[],
  ])[] = [
    [
      outside,
      "A choice list element must be a choice value or a choice object { value?, text, background? }, not a list, set or dict.",
      createSerializableList(["a", createSerializableList(["b"])]),
    ],
    ['let o = { text: "A", value: "a" }\nlet x = askChoice k: o, "B"\nexit', "Keep one."],
    [
      'function options {\n    return [{ text: "A", value: "a" }]\n}\nlet x = askChoice k: options()\nexit',
      "Keep one.",
    ],
    [
      'let o = [{ value: "a" }]\nlet x = askChoice o\nexit',
      "A choice object needs a 'text' property to label its button.",
    ],
    [outside, "not a list, set or dict.", createSerializableList([createSerializableSet([1])])],
    [
      outside,
      "A choice option must be a choice value, a choice object { value?, text, background? }, a list, a set, or a dict.",
      createSerializableList([{ kind: "range", start: 1, end: 2, inclusive: false }]),
    ],
    [
      'let x = askChoice k: o, "B"\nexit',
      "Remove the value, or use the dict's 'values' to give every button that value.",
      dictOf(["a", "A"]),
    ],
    [
      outside,
      "Dict entry 'b': Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but this is a list.",
      dictOf(["a", "A"], ["b", createSerializableList(["B"])]),
    ],
    [
      outside,
      "Dict entry 'a': Each entry of a dict of buttons must be a button's text or a button object { text, background? }, but this is a list.",
      dictOf([
        "a",
        createSerializableObject([{ name: "text", value: createSerializableList(["A"]) }]),
      ]),
    ],
    [
      outside,
      "Dict entry 'a': This button of a dict has two values, its key and one in its value property. Remove the value property to return the key. To return the object's value instead, put the button object in a list.",
      dictOf([
        "a",
        createSerializableObject([
          { name: "text", value: "A" },
          { name: "value", value: 1 },
        ]),
      ]),
    ],
    [
      'say askChoice [{ text: "A", value: o }]\nexit',
      "or a date or time value.",
      createSerializableList(["a"]),
      ["TSV029"],
    ],
  ];
  for (const [source, ending, o, warnings] of cases) {
    const { pending } = await start(
      source,
      o === undefined ? {} : { globals: { o } },
      o === undefined ? [] : ["o"],
      warnings ?? (o === undefined ? [] : ["TSV078"]),
    );
    assert.equal(pending.session.view().status, "failed", source);
    assert.equal(pending.session.view().failure?.code, "TSR052", source);
    assert.ok(pending.session.view().failure?.message.endsWith(ending), source);
    assert.equal(stateOf(pending.session).foregroundAction, null, source);
  }

  const many = Array.from({ length: 4095 }, (_, index) => index);
  for (const [o, fits] of [
    [createSerializableList([...many, 4095, 4096]), false],
    [dictOf(...many.map((index) => [`${index}`, index] as const)), true],
    [dictOf(...[...many, 4095].map((index) => [`${index}`, index] as const)), false],
  ] as const) {
    const { session } = (await start(outside, { globals: { o } }, ["o"], ["TSV078"])).pending;
    const { failure } = session.view();
    assert.deepEqual(
      failure === null ? null : [failure.code, failure.message],
      fits ? null : ["TSR052", "A choice can show at most 4096 buttons."],
    );
  }
});

test("a computed list of choice objects returns their values, and a literal option list holds one type", async () => {
  // The objects may return their value or their text, so the result type is not known here.
  const { plan, pending } = await start(
    'let options = [{ text: "One", value: 1 }]\nlet result: integer = askChoice options\nsay [result]\nexit',
  );
  assert.deepEqual(sayTexts(select(plan, pending.session, 0).finished), ["[1]"]);
  // A literal list or set of options mixes types like any other literal (ADR 0021 rule 1.3).
  for (const source of [
    'let result = askChoice [1, "A"]\nexit',
    'let result = askChoice set[1, "A"]\nexit',
    'let result = askChoice key: [1, "A"]\nexit',
  ])
    assert.deepEqual(
      compileSource(source).diagnostics.map((diagnostic) => diagnostic.code),
      ["TSV044"],
      source,
    );
});

test("a choice that returns text and numbers needs a place declared with a union type", async () => {
  // A declared union keeps every button's value, with its type (#511).
  const source = 'let rounds: integer | string = askChoice "None", [5, 10]\nsay [rounds]\nexit';
  const rounds = await start(source);
  for (const [index, said] of [
    [0, '["None"]'],
    [1, "[5]"],
  ] as const) {
    assert.deepEqual(sayTexts(select(rounds.plan, rounds.pending.session, index).finished), [said]);
  }
  assert.deepEqual(
    compileSource(
      'function take(value: integer | string) {\n    say "x"\n}\ntake(askChoice "None", 5)\nexit',
    ).diagnostics,
    [],
  );
  // Without a declared union, the message names the annotation to write.
  const message = (source: string) =>
    compileSource(source).diagnostics.map((d) => [d.code, d.message]);
  assert.deepEqual(message('let rounds = askChoice "None", [5, 10]\nexit'), [
    [
      "TSV044",
      "This askChoice returns text (string) or a whole number (integer). A place keeps one type. To keep both, declare a union type, as in 'let rounds: string | integer = askChoice ...'.",
    ],
  ]);
  assert.deepEqual(message('function pick {\n    return askChoice "None", 5\n}\nexit'), [
    [
      "TSV044",
      "This askChoice returns text (string) or a whole number (integer). A place keeps one type. To keep both, declare the result type, as in 'function pick: string | integer'.",
    ],
  ]);
  assert.deepEqual(
    message('function take(value) {\n    say "x"\n}\ntake(askChoice "None", 5)\nexit'),
    [
      [
        "TSV044",
        "This askChoice returns text (string) or a whole number (integer). A place keeps one type. To keep both, declare the parameter as 'value: string | integer'.",
      ],
    ],
  );
  assert.deepEqual(
    compileSource('let rounds = 5\nrounds = askChoice "None", 5\nexit').diagnostics.map(
      (d) => d.code,
    ),
    ["TSV041"],
  );
  // A property has no declared type, and an option that already holds a union mixes its result as well.
  const spans = (source: string) =>
    compileSource(source).diagnostics.map((d) => [
      d.code,
      source.slice(d.span.start.offset, d.span.end.offset),
    ]);
  assert.deepEqual(spans('let box = { answer: askChoice "a", 1 }\nexit'), [
    ["TSV044", 'askChoice "a", 1'],
  ]);
  const choices = 'let choices: (string | integer)[] = ["a", 1]\n';
  assert.deepEqual(spans(`${choices}let answer = askChoice choices\nexit`), [
    ["TSV044", "askChoice choices"],
  ]);
  assert.deepEqual(spans(`${choices}let answer: string | integer = askChoice choices\nexit`), []);
  // A copy of a value of a union type keeps the plain union, not the button values.
  const answer = 'let answer: string | integer = askChoice "a", 1\n';
  assert.deepEqual(spans(`${answer}let copy = answer\ncopy = "z"\nexit`), []);
  assert.deepEqual(spans(`${answer}let copies = [answer]\ncopies.add("z")\nexit`), []);
  // Values of one union type join, whatever values each may be.
  assert.deepEqual(
    spans(
      `${answer}let other: string | integer = askChoice "b", 2\nlet both = [answer, other]\nexit`,
    ),
    [],
  );
  // A place whose type is not written needs a written union, also when it already holds a union, and options of
  // unknown type do not hide the known ones.
  assert.deepEqual(message(`${answer}let copied = answer\ncopied = askChoice "b", 2\nexit`), [
    [
      "TSV044",
      "This askChoice returns text (string) or a whole number (integer). A place keeps one type. To keep both, put the type before '=' in the declaration, as in ': string | integer'.",
    ],
  ]);
  // A parameter without a type, also where a test narrowed it, a value of unknown type, and a property of an `object`
  // have no written type either; the caller's declared union does not declare the parameter.
  const values = 'let values: (string | integer)[] = ["old"]\n';
  for (const source of [
    `function probe(p) {\n    if p is (string | integer)[] {\n        p.add(askChoice "new", 2)\n    }\n}\n${values}probe(values)\nexit`,
    `function probe(p) {\n    if p is (string | integer)[][] {\n        p.first.add(askChoice "new", 2)\n    }\n}\nexit`,
    `function probe(p) {\n    p.add(askChoice "new", 2)\n}\n${values}probe(values)\nexit`,
    `function probe(p) {\n    p[0] = askChoice "new", 2\n}\nexit`,
    `function probe(p) {\n    p.answer = askChoice "new", 2\n}\nexit`,
    `${values}let box: object = { values: values }\nbox.values.add(askChoice "new", 2)\nexit`,
    'function probe(p: speaker | object) {\n    p.firstName = askChoice "new", 2\n}\nexit',
  ])
    assert.deepEqual(spans(source), [["TSV044", 'askChoice "new", 2']], source);
  // A function called before the speaker it stores into is declared is checked once the speaker is, so the store goes to
  // a speaker, which shows the value as text.
  const early =
    'function change(active = false) {\n    if active {\n        voice.firstName = askChoice "new", 2\n    }\n}\nchange()\nspeaker voice { firstName: "Old" }\nchange(true)\nsay voice.firstName\nexit';
  assert.deepEqual(spans(early), []);
  const changed = await start(early);
  for (const [index, said] of [
    [0, "new"],
    [1, "2"],
  ] as const) {
    assert.deepEqual(sayTexts(select(changed.plan, changed.pending.session, index).finished), [
      said,
    ]);
  }
  // A speaker shows its text property as text.
  assert.deepEqual(
    spans(
      'function probe(p: speaker | object) {\n    if p is speaker {\n        p.firstName = askChoice "new", 2\n    }\n}\nexit',
    ),
    [],
  );
  assert.deepEqual(
    spans(
      `function probe(p: (string | integer)[]) {\n    p.add(askChoice "new", 2)\n}\n${values}probe(values)\nexit`,
    ),
    [],
  );
  for (const options of ['v, "a", 1', '"a", v, 1', '"a", 1, v'])
    assert.deepEqual(
      message(`function pick(v) {\n    let answer = askChoice ${options}\n}\nexit`),
      [
        [
          "TSV044",
          "This askChoice returns text (string) or a whole number (integer). A place keeps one type. To keep both, declare a union type, as in 'let answer: string | integer = askChoice ...'.",
        ],
      ],
      options,
    );
});

test("comparing a choice result with a value no button returns is a warning", async () => {
  const warned = (source: string) =>
    compileSource(`${source}\nexit`).diagnostics.map((d) => [
      d.severity,
      d.code,
      `${source}\nexit`.slice(d.span.start.offset, d.span.end.offset),
      d.message,
    ]);
  const pose = 'let pose = askChoice kneel: "Kneel", stand: "Stand"\n';
  const general = "Compare with a value that a button returns.";
  // V30 §19: the values are those of all the buttons of every askChoice stored into the variable, wherever it stands.
  const rows: [source: string, comparison: string, message: string][] = [
    [
      `${pose}let other = "Kneel" != pose`,
      '"Kneel" != pose',
      `'pose' is always "kneel" or "stand", so this comparison is always true. The button "Kneel" returns "kneel": compare with "kneel".`,
    ],
    [
      `${pose}change()\nfunction change {\n    if pose == "Sit" {\n        say "x"\n    }\n    pose = askChoice sit: ["Sit"]\n}`,
      'pose == "Sit"',
      `'pose' is always "kneel", "stand", or "sit", so this comparison is always false. The button "Sit" returns "sit": compare with "sit".`,
    ],
    [
      `${pose.replace("let", "const")}let same = pose == "Kneel"`,
      'pose == "Kneel"',
      `'pose' is always "kneel" or "stand", so this comparison is always false. The button "Kneel" returns "kneel": compare with "kneel".`,
    ],
    [
      'let same = (askChoice 5, 10) == "5"',
      '(askChoice 5, 10) == "5"',
      `This answer is always 5 or 10, so this comparison is always false. The button "5" returns 5: compare with 5.`,
    ],
    // (a button's text names it, also in a list under one value or beside a choice object without a value)
    [
      'let a = askChoice lose: ["Door 2"], [{ value: "low", text: "Low" }, { text: "A" }]\nlet same = a == "Door 2"',
      'a == "Door 2"',
      `'a' is always "lose", "low", or "A", so this comparison is always false. The button "Door 2" returns "lose": compare with "lose".`,
    ],
    [
      'let ok = askChoice true, false\nlet same = ok == "true"',
      'ok == "true"',
      `'ok' is always true or false, so this comparison is always false. The button "true" returns true: compare with true.`,
    ],
    // (the default buttons return a boolean, not their text)
    [
      'let ok = askChoice "Ready?"\nlet same = ok == "Yes"',
      'ok == "Yes"',
      `'ok' is always true or false, so this comparison is always false. The button "Yes" returns true: compare with true.`,
    ],
    // (a written value holds for every button of its option, and for none of an empty list)
    [
      'let texts = ["Again"]\nlet a = askChoice next: texts, none: [], back: "Back"\nlet same = a == "none"',
      'a == "none"',
      `'a' is always "next" or "back", so this comparison is always false. ${general}`,
    ],
    // (no single value to name: two buttons of one text return different ones, or its words are no code)
    [
      'let door = askChoice win: "Open", lose: "Open"\nlet same = door == "Open"',
      'door == "Open"',
      `'door' is always "win" or "lose", so this comparison is always false. ${general}`,
    ],
    [
      'let d = askChoice 1 s, 2 s\nlet same = d == "1 second"',
      'd == "1 second"',
      `'d' is always 1 second or 2 seconds, so this comparison is always false. ${general}`,
    ],
    [
      "let a = askChoice 90 deg, 180 deg\nlet same = a == 90",
      "a == 90",
      `'a' is always 90° or 180°, so this comparison is always false. ${general}`,
    ],
    [
      "let n = askChoice [1, 2, 3, 4, 5, 6, 7]\nlet same = n == 9",
      "n == 9",
      `'n' is always 1, 2, 3, 4, 5, or one of 2 more, so this comparison is always false. ${general}`,
    ],
  ];
  for (const [source, comparison, message] of rows)
    assert.deepEqual(warned(source), [["warning", "TSV046", comparison, message]], source);
  // A text too long for a message is not advised, as its cut form compares with nothing.
  const long = `let a = askChoice [{ value: "${"long ".repeat(300)}", text: "Short" }]\nlet same = a == "Short"`;
  assert.ok(
    String(warned(long)[0]?.[3]).endsWith(`so this comparison is always false. ${general}`),
  );
  // No warning where a button returns the value, where another value is stored into the variable anywhere, or where a
  // button's value is not written in the askChoice.
  for (const source of [
    `${pose}let same = pose == "kneel"`,
    "let a = askChoice 90 deg, pi rad\nlet same = a == 180 deg",
    "let n = askChoice 1, 2\nlet same = n == 3\nn += 1",
    `${pose}let same = pose == "Kneel"\nfunction never {\n    pose = "Kneel"\n}`,
    `function check(pose) {\n    let same = pose == "Kneel"\n    pose = askChoice sit: ["Sit"]\n}`,
    'let first = "Kneel"\nlet pose = askChoice first, "Stand"\nlet same = pose == "Kneel"',
  ])
    assert.deepEqual(warned(source), [], source);
  // The warning does not change what runs.
  const source = 'let answer = askChoice "spank", "lines"\nsay "${answer == "Open"}"\nexit';
  const { plan, pending } = await start(source, {}, [], ["TSV046"]);
  assert.deepEqual(sayTexts(select(plan, pending.session, 0).finished), ["false"]);
});

test("a choice result compared with null, or a case no button returns, is a warning", () => {
  const warned = (source: string) =>
    compileSource(source).diagnostics.map((d) => [
      d.code,
      source.slice(d.span.start.offset, d.span.end.offset),
    ]);
  const answer = 'let answer = askChoice "spank", "lines"\n';
  assert.deepEqual(warned(`${answer}let same = answer == null\nexit`), [
    ["TSV046", "answer == null"],
  ]);
  // A case that some button returns, and a range that holds a button's number, are not warned about.
  assert.deepEqual(
    warned(
      `${answer}switch answer {\n    case "Open" {\n        say "x"\n    }\n    case "spank" {\n        say "y"\n    }\n}\nexit`,
    ),
    [["TSV046", '"Open"']],
  );
  assert.deepEqual(
    warned('let n = askChoice 1, 2\nswitch n {\n    case 1..3 {\n        say "x"\n    }\n}\nexit'),
    [],
  );
});
