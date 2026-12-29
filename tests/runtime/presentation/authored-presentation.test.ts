import assert from "node:assert/strict";
import baseTest from "node:test";
import { isMessagePresentation } from "../../../src/message-presentation.js";
import { compileSource } from "../../../src/compiler.js";
import { normalizeColor, isNormalizedColor } from "../../../src/color.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import {
  createFreshGeneratedSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import { loadPlay } from "../../helpers/expected-play/trace.js";
import { freshPlay, playValid } from "../../helpers/runtime/emitted-play.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

/** `source`'s fresh session at its default reading times, run to its first stop, and the restore of a save. */
async function paced(source: string) {
  const plan = compileValidPlan(source);
  const build = await loadPlay(plan, generateJavaScript(plan));
  const session = createFreshGeneratedSession(build, {});
  session.run();
  return { session, restore: (text: string) => restoreGeneratedSession(build, text) };
}

/** `source`'s fresh session at no reading time, run to its first stop, and the restore of a save. */
async function started(source: string) {
  const { session, restore } = await freshPlay(source);
  session.run();
  return { session, restore };
}

test("accepts concrete CSS colour notations and preserves out-of-gamut coordinates", () => {
  for (const color of [
    "red",
    "#f00",
    "#ff0000",
    "rgb(255,0,0)",
    "rgb(255 0 0)",
    "hsl(0 100% 50%)",
    "hwb(0 0% 0%)",
  ])
    assert.equal(normalizeColor(color), normalizeColor("red"), color);
  for (const color of ["lab(50% 20 30)", "lch(50% 40 30)", "oklab(50% .1 .1)", "oklch(.5 .1 30)"])
    assert.ok(isNormalizedColor(normalizeColor(color)), color);
  // Out-of-gamut and tiny chroma coordinates are retained without gamut mapping.
  for (const [color, coordinates] of [
    ["oklch(.5 .8 20)", [0.5, 0.8, 20]],
    ["oklch(.5 1e-14 20)", [0.5, 1e-14, 20]],
  ] as const) {
    const normalized = normalizeColor(color);
    assert.ok(normalized !== null && isNormalizedColor(normalized), color);
    assert.deepEqual(oklchCoordinates(normalized), coordinates, color);
  }
  for (const color of [
    "oops",
    "currentColor",
    "var(--color)",
    "color(srgb-linear 1 0 0)",
    "red;display:none",
    "url(x)",
    "rgb(1 2)",
    "#12345",
  ])
    assert.equal(normalizeColor(color), null, color);
});

test("inherits speaker presentation, overrides one message and keeps prose backgrounds separate", () => {
  const result = playValid(
    `
speaker vera {
  displayName: "Vera"
  presentation: "prose"
  color: "red"
  font: "Georgia"
  bubble: { background: "blue" }
  prose: { align: "left" }
}
speaker vera
say "inherited"
say bubble(color: "white", font: "serif") "override"
say "inherited again"
vera.prose = { background: "ivory", align: "right" }
say prose(background: "linen") "background override"
say "paper"
exit
`,
  );
  assert.equal(result.status, "halted");
  const messages = result.events.filter((event) => event.kind === "say");
  assert.deepEqual(messages[0]!.presentation, {
    kind: "prose",
    position: null,
    align: "left",
    font: "Georgia",
    color: normalizeColor("red"),
    background: null,
  });
  assert.equal(messages[1]!.presentation.kind, "bubble");
  assert.equal(messages[1]!.presentation.position, null);
  assert.equal(messages[1]!.presentation.align, null);
  assert.equal(messages[1]!.presentation.background, normalizeColor("blue"));
  assert.equal(messages[1]!.presentation.color, normalizeColor("white"));
  assert.equal(messages[1]!.presentation.font, "serif");
  assert.deepEqual(messages[2]!.presentation, messages[0]!.presentation);
  assert.equal(messages[3]!.presentation.background, normalizeColor("linen"));
  assert.equal(messages[4]!.presentation.background, normalizeColor("ivory"));
});

test("evaluates option functions in source order exactly once", () => {
  const result = playValid(
    `
let calls = ""
function option(value) {
  calls = "\${calls}\${value}"
  return value
}
say prose(color: option("red"), align: option("left")) option("text"), 0 s
say calls, instant
exit
`,
    // The compiler cannot check here yet the type of `option`'s answer at `align:`, as its calls share one answer.
    { warnings: ["TSV078"] },
  );
  assert.equal(result.status, "halted");
  const messages = result.events.filter((event) => event.kind === "say");
  assert.equal(messages[0]!.presentation.color, normalizeColor("red"));
  assert.equal(messages[1]!.text, "redlefttext");
});

test("keeps contextual identifiers usable as ordinary say values", () => {
  const result = playValid(
    'let prose = "prose value"\nlet bubble = "bubble value"\nsay prose, instant\nsay bubble, instant\nexit',
  );
  assert.deepEqual(
    result.events.filter((event) => event.kind === "say").map((event) => event.text),
    ["prose value", "bubble value"],
  );
});

test("rejects invalid constant colours and presentation options at compile time", () => {
  for (const [source, code, located] of [
    ['say prose(color: "not-a-color") "x"', "TSC008", '"not-a-color"'],
    ['speaker vera { color: "not-a-color" }', "TSC008", '"not-a-color"'],
    ['speaker vera { prose: { background: "not-a-color" } }', "TSC008", '"not-a-color"'],
    ['say "[color=not-a-color]x[/color]"', "TSC008", '"[color=not-a-color]x[/color]"'],
    ['let text = "[color=not-a-color]x[/color]"\nsay text', "TSC008", "text"],
    ['let a = askText "[color=not-a-color]x[/color]"', "TSC008", '"[color=not-a-color]x[/color]"'],
    ['let a = askBoolean(message: "[bg=not-a-color]x[/bg]")', "TSC008", '"[bg=not-a-color]x[/bg]"'],
    [
      'let a = askImage("[color=not-a-color]x[/color]")',
      "TSC008",
      '"[color=not-a-color]x[/color]"',
    ],
    [
      'let a = askForm "Q", fields: { f: { type: "text", description: "[bg=not-a-color]x[/bg]" } }',
      "TSC008",
      '"[bg=not-a-color]x[/bg]"',
    ],
    [
      'let a = askForm "Q", fields: { f: false }, outro: "[bg=not-a-color]x[/bg]"',
      "TSC008",
      '"[bg=not-a-color]x[/bg]"',
    ],
    [
      'let k = "k"\nlet a = askForm "Q", fields: dict { [k]: { value: true }, "f": { value: true, description: "[bg=not-a-color]x[/bg]" }, "g": { value: true } }',
      "TSC008",
      '"[bg=not-a-color]x[/bg]"',
    ],
    [
      'let k = "k"\nlet a = askForm "Q", fields: dict { [k]: { value: true, description: "[bg=not-a-color]x[/bg]" } }',
      "TSC008",
      '"[bg=not-a-color]x[/bg]"',
    ],
    [
      'let line = say "x"\nline.text = "[color=not-a-color]x[/color]"',
      "TSC008",
      '"[color=not-a-color]x[/color]"',
    ],
    ['say prose(align: "diagonal") "x"', "TSC008", '"diagonal"'],
    ['say prose(align: "left", align: "right") "x"', "TSP004", "align"],
    ['say prose(unknown: "x") "x"', "TSP004", "unknown"],
  ] as const) {
    assertLocatedRejection(source, code, located);
  }
  assert.notEqual(compileSource('say "`[color=invalid]literal[/color]`"\nexit').plan, null);
});

/** A form of each way the compiler reads a mode's options, the mode at `_`. */
const MODE_FORMS = [
  'say _ "a"',
  'let m = say _ ("a", instant)',
  'let r = askText _ "Q?"',
  'let r = askForm _ ("Q?", fields: { n: { type: "text" } })',
  'let r = askBooleans _ "Q?", texts: ["a", "b"], prefill: [true, false]',
  'let r = askImage _ ("Q?")',
];

test("a position, align or font whose every value is of a kind it does not take is one compile error in each form (V30 §37)", () => {
  const side = (name: string) => `A message's ${name} must be "left", "center", or "right".`;
  const font = "A message's font must be text (string).";
  for (const [form, mode, value, message] of [
    // (a handle, which no known value shows, so that the operand's row alone gives the error)
    ...MODE_FORMS.map(
      (form) => [form, "prose(align: _)", "timer async 1 s", side("align")] as const,
    ),
    [MODE_FORMS[0]!, "prose(position: _)", "[1]", side("position")],
    [MODE_FORMS[0]!, "prose(align: _)", "5", side("align")],
    [MODE_FORMS[0]!, "bubble(font: _)", "5", font],
    [MODE_FORMS[0]!, "bubble(font: _)", '["Georgia"]', font],
  ] as const) {
    const source = `${form.replace("_", mode.replace("_", value))}\nexit`;
    assert.deepEqual(
      compileSource(source).diagnostics.map((d) => [
        d.severity,
        d.code,
        d.message,
        d.span.start.offset,
      ]),
      [["error", "TSC008", message, source.indexOf(value)]],
      source,
    );
  }
});

test("in code that cannot run, an option of a wrong kind is one warning (ADR 0021 rule 1.11)", () => {
  for (const mode of ["prose(align: 5)", "bubble(font: 5)"]) {
    const { plan, diagnostics } = compileSource(`say "ok", instant\nexit\nsay ${mode} "a"`);
    assert.notEqual(plan, null, mode);
    assert.deepEqual(
      diagnostics.map(({ severity, code }) => `${severity} ${code}`).sort(),
      ["warning TSC008", "warning TSV065"],
      mode,
    );
  }
});

test("an option of a wrong kind that a function hands on has one diagnostic, at the call (V30 §37)", () => {
  const relay = "function relay(v) { return v }";
  for (const [use, severity, options] of [
    ['say prose(align: relay(6)) "a"', "error", ["align"]],
    ['say prose(align: relay(6), position: relay(7)) "a"', "error", ["align", "position"]],
    ['function unused { say prose(align: relay(6)) "a" }', "warning", ["align"]],
  ] as const) {
    const source = `${relay}\n${use}\nexit`;
    assert.deepEqual(
      compileSource(source)
        .diagnostics.filter(({ code }) => code === "TSC008")
        .map((d) => [d.severity, d.span.start.offset]),
      options.map((name) => [severity, source.indexOf(`${name}: relay(`) + name.length + 2]),
      source,
    );
  }
});

test("a colour error names the rejected value and why, and each example it offers compiles there", () => {
  // Written values by what is wrong with them: no CSS colour, a CSS colour that is see-through, or nothing.
  const values = [
    ["nope", "invalid"],
    ["inherit", "invalid"],
    ["transparent", "seeThrough"],
    ["#33669980", "seeThrough"],
    ["rgb(255 0 0 / 0.5)", "seeThrough"],
    ["rebeccapurple", "valid"],
  ] as const;
  const colourErrors = (source: string) =>
    compileSource(`${source}\nexit`)
      .diagnostics.filter((diagnostic) => diagnostic.code === "TSC008")
      .map((diagnostic) => diagnostic.message);
  const compiles = (source: string) => compileSource(`${source}\nexit`).plan !== null;
  // A valid colour compiles, and so does the example that a rejected one offers.
  const accepted = (source: string, problem: string, example: string) =>
    assert.ok(problem === "valid" ? compiles(source) : compiles(example), source);
  // Every place a presentation option takes a colour, with the value written there or held by a variable.
  const options = [
    ['say bubble(color: #) "x"', "color"],
    ['say prose(background: #) "x"', "background"],
    ["speaker vera { color: # }", "color"],
    ["speaker vera { prose: { background: # } }", "background"],
    ["speaker vera {}\nlet lead = vera\nlead.color = #", "color"],
    [
      "speaker vera {}\nspeaker nora {}\nlet lead = vera\nif chance(50) { lead = nora }\nlead.bubble = { background: # }",
      "background",
    ],
    ['let a = askBoolean prose(color: #) "Sure?"', "color"],
  ] as const;
  for (const [site, name] of options)
    for (const [value, problem] of values)
      for (const [before, written] of [
        ["", `"${value}"`],
        // A speaker is declared for the whole script, so it reads a global.
        [`${site.startsWith("speaker") ? "global" : "let"} shade = "${value}"\n`, "shade"],
      ] as const) {
        const source = `${before}${site.replace("#", written)}`;
        const expected = {
          invalid: [`A message's ${name} must be a CSS colour, such as "#336699", not "${value}".`],
          seeThrough: [
            `A message's ${name} must be opaque, not "${value}", which is see-through. Use an opaque colour, such as "#336699".`,
          ],
          valid: [],
        }[problem];
        assert.deepEqual(colourErrors(source), expected, source);
        accepted(source, problem, site.replace("#", '"#336699"'));
      }
  // A colour tag of markup, also before or after a tag that is text (in a code span, escaped, or never closed) or
  // valid.
  const around = [
    ["", ""],
    ["`[color=nope]literal[/color]` ", ""],
    ["", " `[color=nope]literal[/color]`"],
    ["", " \\\\[color=nope]x"],
    ["\\\\[color=nope]x ", ""],
    ["[color=nope]open ", ""],
    ["[bg=#336699]ok[/bg] ", ""],
    ["", " [bg=#336699]ok[/bg]"],
    ["", " [color=nope]open"],
  ] as const;
  for (const name of ["color", "bg"])
    for (const [value, problem] of values)
      for (const [before, after] of around) {
        const tag = `[${name}=${value}]`;
        const said = (opener: string) => `say "${before}${opener}x[/${name}]${after}"`;
        const source = said(tag);
        const expected = {
          invalid: [
            `'${tag}' does not name a CSS colour. Use a CSS colour, as in '[${name}=#336699]'.`,
          ],
          seeThrough: [
            `'${tag}' names a see-through colour, but a colour in markup must be opaque. Use an opaque colour, as in '[${name}=#336699]'.`,
          ],
          valid: [],
        }[problem];
        assert.deepEqual(colourErrors(source), expected, source);
        accepted(source, problem, said(`[${name}=#336699]`));
      }
  // The opacity `none` is see-through, no unknown colour.
  assert.match(
    colourErrors('say bubble(color: "oklch(60% 0.1 50 / none)") "x"').join(),
    /^A message's color must be opaque, not /u,
  );
  // The value a variable holds, and a known null, which keeps the default colour.
  assert.deepEqual(colourErrors('let line = "[color=inherit]Kneel.[/color]"\nsay line'), [
    "'[color=inherit]' does not name a CSS colour. Use a CSS colour, as in '[color=#336699]'.",
  ]);
  assert.notEqual(
    compileSource('let c: string? = null\nsay bubble(color: c) "x"\nexit').plan,
    null,
  );
  // A setting that its own test keeps out of the question is no fault (V30 §13).
  assert.deepEqual(
    colourErrors(
      'let accent = "none"\nif accent != "none" {\n  let a = askText "[color=${accent}]x[/color]"\n}',
    ),
    [],
  );
  // A field that a later equal key replaces is never said (V30 §40).
  for (const keys of [
    ['"size"', "[k]"],
    ["[k]", '"size"'],
  ]) {
    const source = `let k = "size"\nlet a = askForm "Q", fields: dict { ${keys[0]}: { value: false, description: "[bg=nope]x[/bg]" }, ${keys[1]}: { value: true } }`;
    assert.ok(compiles(source), source);
  }
});

test("a presentation option without a value is reported instead of dropped", () => {
  for (const [source, offset] of [
    ['say prose(background:) "Text"', 21],
    ['say prose(background:\n) "Text", 0', 22],
  ] as const) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    assert.deepEqual(
      result.parserDiagnostics.map((diagnostic) => [
        diagnostic.code,
        diagnostic.message,
        diagnostic.span.start.offset,
      ]),
      [["TSP012", "Expected an expression.", offset]],
      source,
    );
  }
  assert.notEqual(
    compileSource('say prose(\n    background:\n        "ivory"\n) "Text"\nexit').plan,
    null,
  );
});

test("invalid computed colours use inherited or theme defaults without failing the story", () => {
  const result = playValid(`
let invalid = load("colour", default: "not a colour")
speaker vera { displayName: "Vera"
  color: "red"
  bubble: { background: "blue" }
}
speaker vera
say bubble(color: invalid, background: invalid) "first", instant
vera.color = load("number", default: 123)
vera.bubble = { background: invalid }
say "second", instant
say "[color=\${invalid}]third[/color]", instant
exit
`);
  assert.equal(result.status, "halted");
  const messages = result.events.filter((event) => event.kind === "say");
  assert.equal(messages[0]!.presentation.color, normalizeColor("red"));
  assert.equal(messages[0]!.presentation.background, normalizeColor("blue"));
  assert.equal(messages[1]!.presentation.color, null);
  assert.equal(messages[1]!.presentation.background, null);
  assert.equal(messages[2]!.text, "third");
  const block = messages[2]!.content.blocks[0];
  if (block?.kind !== "paragraph") throw new Error("Expected paragraph.");
  assert.deepEqual(
    block.lines[0]!.spans.map((span) => [span.kind, "value" in span ? span.value : null]),
    [["color", "inherit"]],
  );
});

test("a message after a restored reading time shows its presentation", async () => {
  const { session, restore } = await paced(
    'say "first"\nsay prose(background: "ivory", align: "left") "letter"\nexit',
  );
  const gate = session.view().foregroundAction;
  assert.equal(gate?.kind, "chatPacingGate");
  const restored = restore(session.exportSave());
  restored.completeAction({
    actionKind: "chatPacingGate",
    actionId: gate!.actionId,
    payload: { kind: "skip" },
  });
  const letter = restored.run().events.find((event) => event.kind === "say");
  assert.equal(letter?.kind === "say" ? letter.text : null, "letter");
  const presentation = letter?.kind === "say" ? letter.presentation : null;
  assert.equal(presentation?.kind, "prose");
  assert.equal(presentation?.background, normalizeColor("ivory"));
  assert.equal(presentation?.align, "left");
});

test("a user-provided colour survives a save at its input and invalid input uses the default", async () => {
  const { session, restore } = await started(
    'say prose(color: askText "Colour") "The story continues.", instant\nexit',
  );
  const action = session.view().foregroundAction;
  if (action?.kind !== "interaction") throw new Error("Expected colour input.");
  const save = session.exportSave();
  for (const text of ["red", "not a colour"]) {
    const restored = restore(save);
    restored.completeAction({
      actionKind: "interaction",
      interactionKind: "text",
      actionId: action.actionId,
      payload: { kind: "submittedText", submittedText: text },
    });
    const { events } = restored.run();
    assert.equal(restored.view().status, "halted");
    const output = events.find((event) => event.kind === "say");
    assert.equal(output?.text, "The story continues.");
    assert.equal(output?.presentation.color, normalizeColor(text));
  }
});

test("null options inherit, and malformed external resolved values are rejected", () => {
  const result = playValid(`
speaker vera { prose: { color: "red", position: "right", align: "left" } }
speaker vera
say prose(color: null, position: null, align: null) "x", instant
exit
`);
  const output = result.events.find((event) => event.kind === "say");
  assert.equal(output?.presentation.color, normalizeColor("red"));
  assert.equal(output?.presentation.position, "right");
  assert.equal(output?.presentation.align, "left");
  assert.equal(isMessagePresentation(output?.presentation), true);
  assert.equal(isMessagePresentation({ ...output?.presentation, align: ["center"] }), false);
  assert.equal(isMessagePresentation({ ...output?.presentation, background: "url(x)" }), false);
});

test("parenthesized null presentation options retain ordinary inheritance semantics", () => {
  const result = playValid(
    `
speaker vera {
  presentation: (null)
  color: ((null))
  bubble: ({ color: "red" })
}
speaker vera
say bubble(color: ((null)), background: (null), font: (null)) "inherited"
exit
`,
  );
  assert.equal(result.status, "halted");
  assert.deepEqual(result.events.find((event) => event.kind === "say")?.presentation, {
    kind: "bubble",
    color: normalizeColor("red"),
    background: null,
    position: null,
    align: null,
    font: null,
  });
  assert.equal(compileSource('say prose(color: ("null")) "invalid"').plan, null);
  assert.equal(compileSource('speaker vera { bubble: ({ color: "invalid" }) }').plan, null);
});

test("CSS colour channel clamping and grammar agree for static and dynamic source", () => {
  const equivalent = [
    ["rgb(300 -20 0)", "red"],
    ["rgba(120%, -10%, 0%, 200%)", "red"],
    ["hsl(0 200% 50%)", "red"],
    ["hsl(0 100 50)", "red"],
    ["hwb(0 -20 0)", "red"],
    ["rgb(100% 0 0)", "red"],
    ["HSL(0TURN 100% 50%)", "red"],
    ["lab(150% 200% -200%)", "lab(100 250 -250)"],
    ["oklab(-10% .1 -.1)", "oklab(0 .1 -.1)"],
    ["lch(50% -10 30)", "lch(50 0 30)"],
    ["oklch(50% -.1 30)", "oklch(.5 0 30)"],
    ["hwb(400 -10% 200%)", "black"],
  ];
  for (const [input, expected] of equivalent) {
    const result = playValid(`let dynamic = "${input}"
say prose(color: "${input}") "static", instant
say prose(color: dynamic) "dynamic", instant
exit`);
    assert.equal(result.status, "halted");
    const colour = normalizeColor(expected);
    assert.deepEqual(
      result.events.flatMap((event) =>
        event.kind === "say" ? [[event.text, event.presentation.color]] : [],
      ),
      [
        ["static", colour],
        ["dynamic", colour],
      ],
      `${input}: the static and the dynamic message, each in ${colour}; a missing one shows here`,
    );
  }
  for (const input of [
    "rgb(1 2 3 .5)",
    "rgb(1,2,3 / .5)",
    "rgb(100%,0,0)",
    "hsl(0,100,50)",
    "hwb(0,0%,0%)",
    "lab(50%,0,0)",
    "rgb(1;2;3)",
    "rgb(1 2 3 / .5 / .2)",
    "rgb(1deg 2 3)",
    "oklch(.5 .1 20 .5)",
  ]) {
    assert.equal(normalizeColor(input), null, input);
    assert.equal(compileSource(`say prose(color: "${input}") "invalid"`).plan, null, input);
  }
});

test("colours convert once across literals, variables and speaker updates", () => {
  for (const input of ["white", "lab(100 250 -250)"]) {
    const result = playValid(
      `
speaker vera { color: "${input}" }
say as vera "declaration"
let dynamic = "${input}"
say prose(color: "${input}") "literal"
say prose(color: dynamic) "variable"
vera.color = dynamic
say as vera "updated speaker"
say "[color=${input}]markup[/color]"
exit
`,
    );
    assert.equal(result.status, "halted");
    const messages = result.events.filter((event) => event.kind === "say");
    const expected = normalizeColor(input);
    for (const message of messages.slice(0, 4)) assert.equal(message.presentation.color, expected);
    assert.equal(messages[0]!.speaker?.color, expected);
    assert.equal(messages[3]!.speaker?.color, expected);
    const block = messages[4]!.content.blocks[0];
    if (block?.kind !== "paragraph") throw new Error("Expected paragraph.");
    const span = block.lines[0]!.spans[0];
    if (span?.kind !== "color") throw new Error("Expected colour span.");
    assert.equal(span.value, expected);
  }
});

test("an authored colour that shows what is behind it is no colour at all", () => {
  for (const color of ["rgb(255 0 0 / .5)", "#ff000080", "oklch(.5 .1 30 / .2)", "transparent"]) {
    assert.equal(normalizeColor(color), null, color);
    assert.equal(isNormalizedColor(color), false, color);
  }
  for (const color of ["rgb(255 0 0 / 1)", "#ff0000ff", "rgba(255,0,0,100%)"])
    assert.equal(normalizeColor(color), normalizeColor("red"), color);
  for (const source of [
    'say bubble(color: "rgb(255 0 0 / .5)") "x"',
    'say bubble(background: "rgb(255 0 0 / .5)") "x"',
    'speaker vera { color: "#ff000080" }',
    'speaker vera { bubble: { background: "#ff000080" } }',
    'speaker vera { prose: { color: "transparent" } }',
  ]) {
    const result = compileSource(source);
    assert.equal(result.plan, null, source);
    assert.ok(
      result.diagnostics.some((diagnostic) => diagnostic.code === "TSC008"),
      source,
    );
  }
  assert.equal(
    isMessagePresentation({
      kind: "bubble",
      position: null,
      align: null,
      font: null,
      color: "oklch(0.5 0.1 30 / 0.5)",
      background: null,
    }),
    false,
  );
});

test("prose without a background leaves the panel to the Playroom", () => {
  const result = playValid(`
let faded = load("faded", default: "rgb(255 0 0 / .5)")
speaker vera {
  displayName: "Vera"
  color: "blue"
}
speaker vera
say prose "letter", instant
say bubble(color: faded, background: faded) "second", instant
say "[color=\${faded}]third[/color]", instant
exit
`);
  const messages = result.events.filter((event) => event.kind === "say");
  assert.equal(messages[0]!.presentation.kind, "prose");
  assert.equal(messages[0]!.presentation.background, null);
  assert.equal(messages[1]!.presentation.color, normalizeColor("blue"));
  assert.equal(messages[1]!.presentation.background, null);
  const block = messages[2]!.content.blocks[0];
  if (block?.kind !== "paragraph") throw new Error("Expected paragraph.");
  assert.deepEqual(
    block.lines[0]!.spans.map((span) => [span.kind, "value" in span ? span.value : null]),
    [["color", "inherit"]],
  );
  assert.equal(messages[2]!.text, "third");
});

test("bubble syntax and speaker defaults reject authored placement, including null", () => {
  for (const option of ["position", "align"]) {
    for (const value of ['"left"', '"center"', '"right"', "null"]) {
      assertLocatedRejection(`say bubble(${option}: ${value}) "message"`, "TSP004", option);
      assertLocatedRejection(
        `speaker vera { bubble: ({ ${option}: ${value} }) }`,
        "TSC008",
        option,
      );
    }
  }
});

test("prose retains placement inheritance and overrides", () => {
  const result = playValid(`
speaker vera {
  presentation: "prose"
  prose: { position: "right", align: "left" }
  bubble: { background: "gold" }
}
speaker vera
say "inherited"
say prose(position: "center", align: "right") "override"
say prose(position: "left", align: "center") "other side"
say "inherited again"
say bubble "Playroom-owned placement"
exit
`);
  assert.equal(result.status, "halted");
  const presentations = result.events
    .filter((event) => event.kind === "say")
    .map((event) => [
      event.presentation.kind,
      event.presentation.position,
      event.presentation.align,
    ]);
  assert.deepEqual(presentations, [
    ["prose", "right", "left"],
    ["prose", "center", "right"],
    ["prose", "left", "center"],
    ["prose", "right", "left"],
    ["bubble", null, null],
  ]);
});

test("computed bubble defaults cannot bypass placement validation after input restore", async () => {
  for (const option of ["position", "align"]) {
    const { session, restore } = await started(`
speaker vera { displayName: "Vera" }
speaker vera
let side = askText "Side"
vera.bubble = { ${option}: side }
say "must not be emitted", instant
exit
`);
    const action = session.view().foregroundAction;
    if (action?.kind !== "interaction") throw new Error("Expected side input.");
    for (const answering of [session, restore(session.exportSave())]) {
      answering.completeAction({
        actionKind: "interaction",
        interactionKind: "text",
        actionId: action.actionId,
        payload: { kind: "submittedText", submittedText: "right" },
      });
      const { events } = answering.run();
      assert.equal(answering.view().status, "failed");
      assert.equal(answering.view().failure?.code, "TSR050");
      assert.equal(
        events.some((event) => event.kind === "say"),
        false,
      );
    }
    const invalid = playValid(`
global options = { ${option}: null }
speaker vera { bubble: options }
speaker vera
say "must not be emitted", instant
exit
`);
    assert.equal(invalid.status, "failed");
    assert.equal(invalid.failure?.code, "TSR050");
  }
});

function assertLocatedRejection(source: string, code: string, located: string): void {
  const start = source.lastIndexOf(located);
  assert.ok(start >= 0, source);
  const result = compileSource(source);
  assert.equal(result.plan, null, source);
  assert.ok(
    result.diagnostics.some(
      (diagnostic) =>
        diagnostic.code === code &&
        diagnostic.span.start.offset >= start &&
        diagnostic.span.end.offset <= start + located.length,
    ),
    `${source}: ${JSON.stringify(result.diagnostics.map((diagnostic) => [diagnostic.code, diagnostic.span]))}`,
  );
}

function oklchCoordinates(color: string): number[] {
  const match = /^oklch\((.*)\)$/u.exec(color);
  assert.ok(match !== null, color);
  return match[1]!.trim().split(/\s+/u).map(Number);
}
