import assert from "node:assert/strict";
import baseTest from "node:test";

import { canonicalText } from "../../helpers/runtime-state-comparison.js";
import { closing, type Expected, fault, says, stack, warning } from "../played.js";
import { type Row, wrongRow } from "./played-rows.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Asks on generated code (`askCode` in `generate.ts`), each answered by its control (`asked`, `played-rows.ts`): its
// request, its answer and the value's consumer (V30 §20). A request's control (`ui`) is made from the plan's
// (`src/plan/model.ts`) and its operands, a choice's options expanded and a link normalized; its accessible name is the
// lowering's default (`src/compiler/lowering/asks.ts`).

/** A control, a payload or a result as plain data. */
type Plain = Readonly<Record<string, unknown>>;

/** An accessible name of the lowering's defaults. */
const named = (key: string) => ({ kind: "localizedDefault", key });

/** The request of an ask of `kind` that gives `result`, with its control `ui`; `more`, its speaker or its form. */
const request = (kind: string, result: string, ui: Plain, more = "") =>
  `request interaction interactionKind="${kind}" expectedResult="${result}" target="standardChat"${more} ui=${canonicalText(ui, { sortKeys: true })}`;

/** An ask's question, said before its request (V30 §20), and the request. */
const question = (kind: string, result: string, ui: Plain, text = "Q?"): string[] => [
  ...says(text),
  request(kind, result, ui),
];

/** The answer `payload` to an ask of `kind`, its transcript `shown` if any, and its completion giving `result`. */
function answered(
  kind: string,
  payload: Plain,
  result: unknown,
  shown: string | null,
  by = "",
): string[] {
  return [
    `complete interaction ${kind} ${JSON.stringify(payload)}`,
    ...(shown === null ? [] : [`transcript standardChat ${JSON.stringify(shown)}${by}`]),
    `completed interaction completed interactionKind="${kind}" result=${JSON.stringify(result)}${shown === null ? "" : ` transcriptText=${JSON.stringify(shown)}`}`,
  ];
}

/** `showButton text`, activated. */
const button = (text: string) => [
  request("button", "none", {
    kind: "button",
    buttonLabel: text,
    accessibleName: named("continue"),
  }),
  ...answered("button", { kind: "activate" }, null, text),
];

/** `askChoice` of `options`, its first chosen. */
const choice = (...options: string[]) => [
  request("choice", "choice", {
    kind: "choice",
    options: options.map((text) => ({ text, value: text })),
    accessibleName: named("chooseOption"),
  }),
  ...answered("choice", { kind: "selectedOption", optionIndex: 0 }, options[0], options[0]!),
];

/** `askText "Q?"` with `hint` and its other prepared fields, answered `test`. */
const text = (hint: string | null, prepared: Plain = {}) => [
  ...question("text", "string", {
    kind: "text",
    hint,
    ...prepared,
    accessibleName: named("answer"),
  }),
  ...answered("text", { kind: "submittedText", submittedText: "test" }, "test", "test"),
];

test("a static ask in a top sequence, as a statement or a value, is requested, answered and its value used, restored at each stop", async () => {
  const rows: readonly (readonly [string, string, readonly Expected[]])[] = [
    ["a statement", 'showButton "Go"\nexit', [...button("Go"), closing()]],
    [
      "in a function",
      'function pick {\n  let a = askChoice "Yes", "No"\n  return a\n}\nsay pick(), instant\nexit',
      [
        choice("Yes", "No")[0]!,
        stack(["pick", "pick()"]),
        ...choice("Yes", "No").slice(1),
        ...says("Yes"),
        closing(),
        "stack",
      ],
    ],
    // A speaker's ask names its speaker in the request and the transcript; one with no name shows its identifier and
    // warns once (TSW001, `docs/runtime/VALUES-AND-STORAGE.md`).
    [
      "by a speaker",
      'speaker dom {}\nlet a = askText as dom "Q?"\nsay a, instant\nexit',
      [
        warning("TSW001", 'askText as dom "Q?"'),
        'say "Q?" as dom "dom"',
        request(
          "text",
          "string",
          { kind: "text", hint: null, accessibleName: named("answer") },
          " speakerId=1",
        ),
        ...answered(
          "text",
          { kind: "submittedText", submittedText: "test" },
          "test",
          "test",
          " by 1",
        ),
        ...says("test"),
        closing(),
      ],
    ],
  ];
  // A speaker's global holds its speaker reference (`docs/runtime/VALUES-AND-STORAGE.md`).
  const globals = { dom: { kind: "speakerReference", identifier: "dom" } };
  for (const [name, source, lines] of rows)
    assert.equal(
      await wrongRow({
        files: source,
        lines,
        stores: name === "by a speaker" ? { globals } : {},
        ways: ["R"],
      }),
      null,
      name,
    );
});

test("a prepared ask in a top sequence is requested with its prepared operands, restored at each stop", async () => {
  const rows: readonly (readonly [string, Row])[] = [
    [
      "a hint and a prefill",
      {
        files: 'let t = "hint"\nlet a = askText "Q?", hint: t, prefill: "p"\nsay a, instant\nexit',
        fresh: { seed: 7, globals: { h: null } },
        lines: [...text("hint", { prefill: "p" }), ...says("test"), closing()],
        ways: ["R"],
      },
    ],
    // `TSR021`: a list is no question, by the field's rule.
    [
      "a list as the question",
      {
        files: "let a = askText h\nexit",
        fresh: { seed: 7, globals: { h: { kind: "list", items: ["a"] } } },
        lines: [fault("TSR021", "store", "askText «h»")],
        ways: ["R"],
      },
    ],
  ];
  for (const [name, row] of rows) assert.equal(await wrongRow(row), null, name);
});

/** An ask inside an if way, a scope block or a loop's body, played restored, and in a loop's rounds every way. */
const NESTED: readonly (readonly [
  name: string,
  source: string,
  lines: readonly Expected[],
  every: boolean,
])[] = [
  [
    "the ways of an if",
    [
      "let n = 1",
      "if n > 0 {",
      '  showButton "Go"',
      '  let a = askChoice "Y", "N"',
      "  say a, instant",
      "} else {",
      '  showButton "No"',
      "}",
      "if n < 0 {",
      '  say "t", instant',
      "} else {",
      '  let b = askChoice "P", "Q"',
      "  say b, instant",
      "}",
      "exit",
    ].join("\n"),
    [
      ...button("Go"),
      ...choice("Y", "N"),
      ...says("Y"),
      ...choice("P", "Q"),
      ...says("P"),
      closing(),
    ],
    false,
  ],
  [
    "a scope block, prepared",
    [
      'let t = "hint"',
      "let n = 1",
      "switch n {",
      "  default {",
      '    let a = askText "Q?", hint: t, prefill: "p"',
      "    say a, instant",
      "    showButton t",
      "  }",
      "}",
      "exit",
    ].join("\n"),
    [...text("hint", { prefill: "p" }), ...says("test"), ...button("hint"), closing()],
    false,
  ],
  [
    "a repeat whose second round asks again",
    ["repeat 2 {", '  let a = askChoice "Y", "N"', "  say a, instant", "}", "exit"].join("\n"),
    [...choice("Y", "N"), ...says("Y"), ...choice("Y", "N"), ...says("Y"), closing()],
    false,
  ],
  // `"h{x}"` is no interpolation (V30 §8: `${…}`), so each round's hint is that text.
  [
    "an if in a for, prepared",
    [
      "for x in [1, 2, 3] {",
      "  if x > 1 {",
      '    let t = "h{x}"',
      '    let a = askText "Q?", hint: t',
      "    say a, instant",
      "  }",
      "}",
      "exit",
    ].join("\n"),
    [...text("h{x}"), ...says("test"), ...text("h{x}"), ...says("test"), closing()],
    true,
  ],
  [
    "a while's body",
    ["let i = 0", "while i < 2 {", "  i = i + 1", '  showButton "Go"', "}", "exit"].join("\n"),
    [...button("Go"), ...button("Go"), closing()],
    false,
  ],
  [
    "an if in a loop in a function",
    [
      "function pick(xs) {",
      "  for x in xs {",
      "    if x > 0 {",
      '      let a = askChoice "Y", "N"',
      "      say a, instant",
      "    }",
      "  }",
      "}",
      "pick([1])",
      "exit",
    ].join("\n"),
    [
      choice("Y", "N")[0]!,
      stack(["pick", "pick([1])"]),
      ...choice("Y", "N").slice(1),
      ...says("Y"),
      closing(),
      "stack",
    ],
    false,
  ],
  // Each of the eleven prepared UI kinds, prepared by a variable operand, in an if way of a loop's rounds; the say of
  // `"{a} {b} {c} {d} {e}"` is that text (V30 §8).
  [
    "every prepared UI kind",
    [
      'let t = "x"',
      'let u = "https://example.com"',
      "for n in [1, 2] {",
      "  if n > 0 {",
      "    showButton t",
      '    let a = askText "Q?", hint: t',
      '    let b = askNumber "Q?", hint: t',
      '    let c = askDate "Q?", hint: t',
      '    let d = askPassword "Q?", hint: t',
      '    let e = askChoice t, "N"',
      '    say "{a} {b} {c} {d} {e}", instant',
      "    showPopup t",
      "    openUrl(u, buttonText: t)",
      "    exportText(t, title: t)",
      '    let f = askImage("Q?", hint: t)',
      '    let g = askForm "Q?", fields: { rope: false }, hint: t',
      "    say g, instant",
      "  }",
      "}",
      "exit",
    ].join("\n"),
    [...everyKind(1), ...everyKind(2), closing()],
    true,
  ],
  // An ask last in a way, a scope block and a loop's body: its consumer and the release still precede the construct's
  // end.
  [
    "last in a way, a scope block and a loop's body",
    [
      "let n = 1",
      "if n > 0 {",
      '  let a = askChoice "Y", "N"',
      "}",
      "switch n {",
      "  default {",
      '    let b = askChoice "Y", "N"',
      "  }",
      "}",
      "repeat 2 {",
      '  let c = askChoice "Y", "N"',
      "}",
      "exit",
    ].join("\n"),
    [...choice("Y", "N"), ...choice("Y", "N"), ...choice("Y", "N"), ...choice("Y", "N"), closing()],
    false,
  ],
];

/**
 * A round of "every prepared UI kind": each control prepared with `x` (`u`, the link), answered as `asked` answers it; the
 * image the round's fresh reference, held among the files; the form's one field selected at its first option, which it holds already.
 */
function everyKind(round: number): string[] {
  const password = "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08";
  const form = {
    kind: "form",
    shape: "object",
    fields: [{ id: "rope", text: "rope", kind: "boolean", options: null }],
    hint: "x",
    submit: { text: "OK" },
    cancel: null,
    timeout: null,
    accessibleName: named("answer"),
  };
  const image = `test-image-${round}`;
  return [
    ...button("x"),
    ...text("x"),
    ...question("number", "number", { kind: "number", hint: "x", accessibleName: named("number") }),
    ...answered("number", { kind: "submittedText", submittedText: "1" }, 1, "1"),
    ...question("temporal", "temporal", {
      kind: "temporal",
      temporalKind: "date",
      hint: "x",
      accessibleName: named("answer"),
    }),
    ...answered(
      "temporal",
      { kind: "submittedText", submittedText: "2026-07-13" },
      { kind: "date", year: 2026, month: 7, day: 13 },
      "2026-07-13",
    ),
    ...question("password", "string", {
      kind: "password",
      hint: "x",
      accessibleName: named("password"),
    }),
    ...answered("password", { kind: "submittedPassword", hash: password }, password, null),
    ...choice("x", "N"),
    ...says("{a} {b} {c} {d} {e}"),
    request("popup", "none", {
      kind: "popup",
      message: "x",
      buttonText: "OK",
      accessibleName: named("continue"),
    }),
    ...answered("popup", { kind: "activate" }, null, null),
    request("url", "none", {
      kind: "url",
      url: "https://example.com/",
      buttonText: "x",
      alwaysButton: false,
      accessibleName: named("continue"),
    }),
    ...answered("url", { kind: "opened" }, null, null),
    request("export", "none", {
      kind: "export",
      text: "x",
      title: "x",
      fileName: "text.txt",
      accessibleName: named("continue"),
    }),
    ...answered("export", { kind: "close" }, null, null),
    ...question("image", "string", {
      kind: "image",
      question: "Q?",
      hint: "x",
      allowCamera: true,
      allowFile: true,
      allowSkip: false,
      types: null,
      mime: null,
      accessibleName: named("answer"),
    }),
    ...answered("image", { kind: "image", reference: image }, image, "Image"),
    // The image is held among the session's files (V30 §33), each round's after the last's.
    `files ${JSON.stringify(Array.from({ length: round }, (_, at) => `test-image-${at + 1}`))}`,
    ...says("Q?"),
    request("form", "form", form, ' form={"values":[false],"editor":null}'),
    'update form {"kind":"select","fieldId":"rope","optionIndex":0}',
    "unchanged",
    'complete interaction form {"kind":"submit"}',
    'transcript standardChat "✗ rope"',
    `completed interaction completed interactionKind="form" result=${JSON.stringify({ kind: "object", properties: [{ name: "rope", value: false }] })} transcriptText="✗ rope" shownOptions=[null]`,
    ...says("{ rope: false }"),
  ];
}

test("an ask in the if ways, scope blocks and loop bodies of a file's root or a function's region, as a statement or a value, static or prepared, is requested and answered restored at each stop, and in a loop also as it is and forked", async () => {
  for (const [name, source, lines, every] of NESTED)
    assert.equal(
      await wrongRow({ files: source, lines, ways: every ? ["-", "R", "RF", "A"] : ["R"] }),
      null,
      name,
    );
});
