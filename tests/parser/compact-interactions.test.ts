import assert from "node:assert/strict";
import test from "node:test";

import { parse } from "../../src/parser.js";

// The compact interaction forms as the parser reads them: commands, speakers, labels, options, separators and
// spans, and recovery at the next statement.

test("compact interaction forms preserve immutable command, speaker, button label, choice value, separator, option, and construct spans", () => {
  const source =
    'showButton as mistress "Ready"\nlet result = askChoice as mistress first: "Mystery",  second: "Again"';
  const parsed = parse(source);
  assert.deepEqual(parsed.diagnostics, []);
  const button = parsed.program.statements[0]!;
  assert.equal(button.kind, "showButtonStatement");
  assert.deepEqual(button.commandSpan, {
    start: { offset: 0, line: 0, column: 0 },
    end: { offset: 10, line: 0, column: 10 },
  });
  assert.deepEqual(button.asSpan, {
    start: { offset: 11, line: 0, column: 11 },
    end: { offset: 13, line: 0, column: 13 },
  });
  assert.deepEqual(button.speaker?.span, {
    start: { offset: 14, line: 0, column: 14 },
    end: { offset: 22, line: 0, column: 22 },
  });
  assert.deepEqual(button.label.span, {
    start: { offset: 23, line: 0, column: 23 },
    end: { offset: 30, line: 0, column: 30 },
  });
  assert.deepEqual(button.span, {
    start: { offset: 0, line: 0, column: 0 },
    end: { offset: 30, line: 0, column: 30 },
  });

  const declaration = parsed.program.statements[1]!;
  assert.equal(declaration.kind, "letStatement");
  assert.equal(declaration.initializer.kind, "interactionExpression");
  const choice = declaration.initializer;
  assert.deepEqual(choice.commandSpan, {
    start: { offset: 44, line: 1, column: 13 },
    end: { offset: 53, line: 1, column: 22 },
  });
  assert.deepEqual(choice.asSpan, {
    start: { offset: 54, line: 1, column: 23 },
    end: { offset: 56, line: 1, column: 25 },
  });
  assert.equal(choice.options.length, 2);
  assert.deepEqual(choice.options[0]!.value?.span, {
    start: { offset: 66, line: 1, column: 35 },
    end: { offset: 71, line: 1, column: 40 },
  });
  assert.deepEqual(choice.options[0]!.colonSpan, {
    start: { offset: 71, line: 1, column: 40 },
    end: { offset: 72, line: 1, column: 41 },
  });
  assert.deepEqual(choice.options[0]!.separatorSpan, {
    start: { offset: 82, line: 1, column: 51 },
    end: { offset: 83, line: 1, column: 52 },
  });
  assert.equal(choice.span.end.offset, source.length);
  assert.equal(Object.isFrozen(choice), true);
  assert.equal(Object.isFrozen(choice.options), true);
  assert.equal(Object.isFrozen(choice.options[0]), true);
});

// Accepted compact forms are enumerated with their spans by the variant matrix below.
test("malformed compact interaction forms recover at the next statement", () => {
  for (const source of [
    "showButton",
    "let x = askChoice",
    'let x = askChoice "A",',
    "let x = askText as",
  ]) {
    const result = parse(`${source}\nsay "recovered"`);
    assert.ok(result.diagnostics.length > 0, source);
    assert.equal(result.program.statements.at(-1)?.kind, "sayStatement", source);
  }
});

test("compact askChoice follows V30 continuation and enclosing-terminator boundaries", () => {
  const commaNewline = parse('let result = askChoice "A",\n    "B"');
  assert.deepEqual(commaNewline.diagnostics, []);
  const newlineChoice = commaNewline.program.statements[0];
  assert.equal(newlineChoice?.kind, "letStatement");
  assert.equal(newlineChoice?.initializer.kind, "interactionExpression");
  assert.deepEqual(
    newlineChoice?.initializer.options.map((option) => option.expression.kind),
    ["stringLiteral", "stringLiteral"],
  );

  const block = parse('function pick { return askChoice "A", "B" }\nlet result = pick()');
  assert.deepEqual(block.diagnostics, []);
  assert.deepEqual(
    block.program.statements.map((statement) => statement.kind),
    ["functionDeclaration", "letStatement"],
  );

  const grouped = parse('let result = (askChoice "A", "B")');
  assert.deepEqual(grouped.diagnostics, []);
  const groupedInitializer = grouped.program.statements[0];
  assert.equal(groupedInitializer?.kind, "letStatement");
  assert.equal(groupedInitializer?.initializer.kind, "parenthesizedExpression");
  assert.equal(groupedInitializer?.initializer.expression.kind, "interactionExpression");

  const list = parse('let choices = [askChoice "A", "B"]');
  assert.deepEqual(list.diagnostics, []);
  const listInitializer = list.program.statements[0];
  assert.equal(listInitializer?.kind, "letStatement");
  assert.equal(listInitializer?.initializer.kind, "listLiteral");
  assert.equal(listInitializer?.initializer.elements[0]?.kind, "interactionExpression");

  const interpolation = parse(`let message = "Selected: \${askChoice "A", "B"}"`);
  assert.deepEqual(interpolation.diagnostics, []);
  const messageInitializer = interpolation.program.statements[0];
  assert.equal(messageInitializer?.kind, "letStatement");
  assert.equal(messageInitializer?.initializer.kind, "stringLiteral");
  assert.equal(messageInitializer?.initializer.parts[1]?.kind, "stringInterpolation");
  assert.equal(messageInitializer?.initializer.parts[1]?.expression.kind, "interactionExpression");
});

test("compact askChoice reports a missing continued option and recovers at the following statement", () => {
  const parsed = parse('let result = askChoice "A",\n\nsay "recovered"');
  assert.deepEqual(
    parsed.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP030"],
  );
  assert.deepEqual(
    parsed.program.statements.map((statement) => statement.kind),
    ["letStatement", "sayStatement"],
  );
});

test("compact choice keys continue across a newline after ':'", () => {
  const options = (source: string) => {
    const parsed = parse(source);
    assert.deepEqual(parsed.diagnostics, []);
    const statement = parsed.program.statements[0];
    assert.equal(statement?.kind, "letStatement");
    assert.equal(statement?.initializer.kind, "interactionExpression");
    return statement?.initializer.options.map((option) => [
      option.value?.kind === "identifier" ? option.value.name : null,
      option.expression.kind === "stringLiteral" &&
      option.expression.parts[0]?.kind === "stringText"
        ? option.expression.parts[0].value
        : null,
    ]);
  };
  const singleLine = options('let r = askChoice coast: "Stay", b: "B"');
  assert.deepEqual(singleLine, [
    ["coast", "Stay"],
    ["b", "B"],
  ]);
  assert.deepEqual(options('let r = askChoice coast:\n    "Stay", b: "B"'), singleLine);
  assert.deepEqual(
    options('let r = askChoice coast:\n\n    // why\n    "Stay", b:\n    "B"'),
    singleLine,
  );
});

test("nested compact choices report missing options once per affected invocation", () => {
  const insertionDiagnostics = (source: string) =>
    parse(source).diagnostics.map((diagnostic) => [
      diagnostic.code,
      diagnostic.span.start.offset,
      diagnostic.span.end.offset,
    ]);

  // The inner invocation reports its missing option at the token that ends it.
  const nestedOnly = "let result = askChoice [askChoice]";
  const closing = nestedOnly.indexOf("]");
  assert.deepEqual(insertionDiagnostics(nestedOnly), [["TSP030", closing, closing]]);

  // The inner invocation ends at the separator; the outer one then misses its next option at the end.
  const nestedAndOuter = "let result = askChoice askChoice,";
  const separator = nestedAndOuter.indexOf(",");
  assert.deepEqual(insertionDiagnostics(nestedAndOuter), [
    ["TSP030", separator, separator],
    ["TSP030", nestedAndOuter.length, nestedAndOuter.length],
  ]);

  const continued = parse('let result = askChoice first: askChoice "A",\nsay "recovered"');
  assert.deepEqual(
    continued.diagnostics.map((diagnostic) => diagnostic.code),
    ["TSP030"],
  );
  assert.deepEqual(
    continued.program.statements.map((statement) => statement.kind),
    ["letStatement", "sayStatement"],
  );
});

test("askChoice reads its question and its options the same way in both forms, and names what is wrong", () => {
  const parts = (source: string) => {
    const parsed = parse(`let answer = ${source}\nsay "after"`);
    assert.deepEqual(parsed.diagnostics, [], source);
    const [statement, after] = parsed.program.statements;
    assert.equal(after?.kind, "sayStatement", source);
    assert.ok(statement?.kind === "letStatement", source);
    const ask = statement.initializer;
    assert.ok(ask.kind === "interactionExpression", source);
    const text = (at: typeof ask.question) =>
      at?.kind === "stringLiteral" && at.parts[0]?.kind === "stringText" ? at.parts[0].value : null;
    return [
      ask.speaker?.name ?? null,
      ask.options.map(({ value, expression }) => [
        value?.kind === "identifier" ? value.name : null,
        text(expression),
      ]),
      text(ask.question),
      text(ask.prefill),
    ];
  };
  const both = [
    "mistress",
    [
      ["a", "A"],
      [null, "B"],
    ],
    "Which?",
    "B",
  ];
  for (const source of [
    'askChoice as mistress a: "A", "B", message: "Which?", prefill: "B"',
    'askChoice as mistress message: "Which?", a: "A", "B", prefill: "B"',
    'askChoice as mistress a: "A", "B",\n  prefill: "B",\n  message: "Which?"',
    'askChoice as mistress (a: "A", "B", message: "Which?", prefill: "B")',
    'askChoice as mistress (\n  message: "Which?",\n  a: "A"\n  , "B",\n  prefill: "B"\n)',
  ])
    assert.deepEqual(parts(source), both, source);

  const ONE = `askChoice takes one 'message:', before or after all its options, as in 'askChoice "Soft", "Hard", message: "How?"'.`;
  for (const [source, code, at, message] of [
    ['askChoice "A", "B", message: "One", message: "Two"', "TSP032", 'message: "Two"', ONE],
    ['askChoice "A", message: "One", "B"', "TSP032", ', "B"', ONE],
    ['askChoice("A", message: "One", "B")', "TSP032", ', "B"', ONE],
    ['askChoice "A", message:', "TSP028", null, "Expected the question after 'message:'."],
    ['askChoice prose "A", message:', "TSP028", null, "Expected the question after 'message:'."],
    [
      'askChoice "A", message: , prefill: "A"',
      "TSP028",
      null,
      "Expected the question after 'message:'.",
    ],
    [
      'askChoice "A", message: "One" "B"',
      "TSP031",
      '"B"',
      "Expected ',' or the end of the statement after the question.",
    ],
    [
      'askChoice "A", message: "One",',
      "TSP032",
      ",",
      "Remove this ',', or write 'prefill:' after it. To add a button, write it before 'message:'.",
    ],
    [
      'askChoice "A", message: "One", prefill: "A",',
      "TSP032",
      ",",
      "Remove this ',': askChoice takes nothing more here. To add a button, write it before 'message:'.",
    ],
    ['askChoice(1, message: "One",\n  -3,\n  4)', "TSP032", ",\n  -3", ONE],
    // The name of the next setting is offered only where no command before the comma would take it.
    [
      'askChoice "A", message: askText("Name?"),',
      "TSP032",
      ",",
      "Remove this ',', or write 'prefill:' after it. To add a button, write it before 'message:'.",
    ],
    [
      'askChoice "A", message: askText "Name?",',
      "TSP032",
      ",",
      "Remove this ','. For another choice setting, put parentheses around the inner command first. To add a button, write it before 'message:'.",
    ],
    [
      'askChoice "A", message: askText "Name?", b: "B"',
      "TSP032",
      ', b: "B"',
      "A button with the value 'b' stands beside the other buttons. For another choice setting, put parentheses around the inner command first.",
    ],
    [
      'askChoice prose "A", prefill: "A",',
      "TSP032",
      ",",
      "This mode needs a question. Write it after 'message:' here. To add a button, write it before 'prefill:'.",
    ],
    [
      'askChoice prose "A", prefill: showPopup "Which?",',
      "TSP032",
      ",",
      "This mode needs a question. Put parentheses around the inner command before adding the question to the choice. To add a button, write it before 'prefill:'.",
    ],
    [
      'askChoice "A", message: "One", as vera',
      "TSP032",
      "as vera",
      "The 'as speaker' clause must appear immediately after 'askChoice'.",
    ],
    [
      'askChoice "A", message: "One", b: "B"',
      "TSP032",
      ', b: "B"',
      "Only 'prefill:' may follow here. A button with the value 'b' stands beside the other buttons.",
    ],
    ['askChoice "A", , "B"', "TSP030", ', "B"', "Expected a choice option after ','."],
    ['"${askChoice "A", message: "One", "B"}"', "TSP032", ', "B"', ONE],
    ['"${askChoice "A", message: "One", ["B"}"', "TSP032", ', ["B"', ONE],
    [
      '"${askChoice "A", { text: "B"}"',
      "TSL005",
      null,
      "This '${' has no closing '}'. Write '}' after the value.",
    ],
    ['askChoice("A", "B",)', "TSP030", ")", "Expected a choice option after ','."],
    ['askChoice("A", "B"', "TSP017", null, "Expected ')' after the options of askChoice."],
  ] as const) {
    const parsed = parse(`${source}\nsay "after"`.replace(/^/u, "let answer = "));
    const found = parsed.diagnostics.map((each) => [each.code, each.message]);
    assert.deepEqual(found, [[code, message]], source);
    if (at !== null)
      assert.equal(
        parsed.diagnostics[0]!.span.start.offset,
        "let answer = ".length + source.lastIndexOf(at),
        source,
      );
    assert.equal(parsed.program.statements.at(-1)?.kind, "sayStatement", source);
  }
  // Without its `)` the choice ends before the next statement, also behind a part it refuses, and a bracket left open in
  // that part ends with the text around the choice.
  for (const source of [
    'askChoice("A", message: "One", message: "Two"',
    '"${askChoice "A", message: "One", message: f("Two"}"',
    '"${askChoice "A", message: "One", { text: "B"}"',
    '"${askChoice "A", message: "One", ["B", ("C"}"',
  ])
    assert.equal(
      parse(`let a = ${source}\nsay "after"`).program.statements.at(-1)?.kind,
      "sayStatement",
      source,
    );
  // A slip on another line leaves the advice as it is, and one in the choice before the comma comes first.
  for (const [source, message] of [
    [
      'let a = [1, 2\nlet b = askChoice "A", message: "One",\nexit',
      "Remove this ',', or write 'prefill:' after it. To add a button, write it before 'message:'.",
    ],
    [
      'let a = askChoice "A", prefill: "A", message: askText "Name?", hint:,\nexit',
      "Finish the part before this ',' first.",
    ],
  ] as const)
    assert.equal(parse(source).diagnostics.at(-1)?.message, message, source);
});

// The rows above show it at the top level. In the head of a block that opens on the same line it does not hold (#9614).
test("one comma too many after a choice inside a block leaves the statements below it as they are", () => {
  const read = (source: string) => {
    const { diagnostics, statementRanges } = parse(source);
    return { codes: diagnostics.map(({ code }) => code), statements: statementRanges.length };
  };
  for (const [start, end] of [
    ["if true {", "}"],
    ["repeat 2 {", "}"],
    ["function demo {", "}"],
  ])
    for (const setting of [
      'prefill: "B"',
      'message: "Q"',
      'message: "Q", prefill: "B"',
      'message: askText "Q"',
    ])
      for (const below of [
        "let later = 17",
        'say "Next"',
        "n = 2",
        "n += 2",
        'if true { say "done" }',
        'showButton "Next"',
        'askBooleans "Pick", texts: ["a", "b"], prefill: [true, false]',
        "exit",
      ]) {
        const script = (comma: string) =>
          `let n = 0\n${start}\n  let r = askChoice "A", "B", ${setting}${comma}\n  ${below}\n  say n\n${end}\nexit`;
        const right = read(script(""));
        assert.deepEqual(right.codes, [], script(""));
        assert.deepEqual(read(script(",")), { ...right, codes: ["TSP032"] }, script(","));
      }
});

test("another argument after a button's text is refused at its comma, not dropped", () => {
  // The comma after the button text is reserved for the button's named options.
  const extra = 'showButton "Continue", "Extra"';
  const parsed = parse(`${extra}\nsay "recovered"`);
  const comma = extra.indexOf(",");
  const diagnostic = parsed.diagnostics[0];
  assert.deepEqual(
    diagnostic === undefined
      ? null
      : [diagnostic.code, diagnostic.span.start.offset, diagnostic.span.end.offset],
    ["TSP032", comma, comma + 1],
  );
  assert.equal(parsed.program.statements.at(-1)?.kind, "sayStatement");
});

test("misplaced interaction speaker clauses receive the focused compact-form diagnostic", () => {
  for (const source of [
    'showButton "Continue" as mistress',
    'let answer = askText "Type here" as mistress',
    'let amount = askNumber "Enter a number" as mistress',
    'let result = askChoice "A" as mistress, "B"',
  ]) {
    const parsed = parse(`${source}\nsay "recovered"`);
    const diagnostic = parsed.diagnostics[0];
    const asOffset = source.indexOf(" as ") + 1;
    assert.equal(diagnostic?.code, "TSP032", source);
    assert.deepEqual(
      diagnostic === undefined ? null : [diagnostic.span.start.offset, diagnostic.span.end.offset],
      [asOffset, asOffset + 2],
      source,
    );
    assert.equal(parsed.program.statements.at(-1)?.kind, "sayStatement", source);
  }
});

test("every accepted compact interaction variant carries exact command and construct spans", () => {
  const expressions = [
    "askText",
    'askText "Type here"',
    "askText as mistress",
    'askText as mistress "Type here"',
    "askNumber",
    'askNumber "Enter a number"',
    "askNumber as mistress",
    'askNumber as mistress "Enter a number"',
    'askChoice "Bratty", "Very submissive"',
    'askChoice as mistress "Bratty", "Very submissive"',
    'askChoice bratty: "Bratty", submissive: "Very submissive"',
    'askChoice as mistress first: "Mystery", second: "Mystery"',
    'askChoice 1: "Open the door", 2: "Walk away"',
  ];
  for (const expressionSource of expressions) {
    const source = `let result = ${expressionSource}`;
    const parsed = parse(source);
    assert.deepEqual(parsed.diagnostics, [], expressionSource);
    const declaration = parsed.program.statements[0]!;
    assert.equal(declaration.kind, "letStatement");
    assert.equal(declaration.initializer.kind, "interactionExpression");
    const interaction = declaration.initializer;
    const command = expressionSource.startsWith("askText")
      ? "askText"
      : expressionSource.startsWith("askNumber")
        ? "askNumber"
        : "askChoice";
    const commandStart = source.indexOf(command);
    assert.deepEqual(interaction.commandSpan, {
      start: { offset: commandStart, line: 0, column: commandStart },
      end: {
        offset: commandStart + command.length,
        line: 0,
        column: commandStart + command.length,
      },
    });
    assert.equal(interaction.span.start.offset, commandStart);
    assert.equal(interaction.span.end.offset, source.length);
    const asStart = source.indexOf(" as ");
    assert.equal(interaction.asSpan?.start.offset ?? -1, asStart < 0 ? -1 : asStart + 1);
    assert.equal(interaction.speaker?.span.start.offset ?? -1, asStart < 0 ? -1 : asStart + 4);
    for (const option of interaction.options) {
      assert.ok(option.span.start.offset >= interaction.commandSpan.end.offset);
      assert.ok(option.span.end.offset <= interaction.span.end.offset);
      if (option.value === null) assert.equal(option.colonSpan, null);
      else assert.notEqual(option.colonSpan, null);
    }
  }

  for (const source of ['showButton "Continue"', 'showButton as mistress "Ready"']) {
    const parsed = parse(source);
    assert.deepEqual(parsed.diagnostics, []);
    const button = parsed.program.statements[0]!;
    assert.equal(button.kind, "showButtonStatement");
    assert.deepEqual(button.commandSpan, {
      start: { offset: 0, line: 0, column: 0 },
      end: { offset: 10, line: 0, column: 10 },
    });
    assert.equal(button.span.start.offset, 0);
    assert.equal(button.span.end.offset, source.length);
  }
});

test("compact choices diagnose a missing separator at the next option and recover", () => {
  const cases = [
    { source: 'let result = askChoice "One" "Two"', span: [29, 30] },
    { source: 'let result = askChoice first: "One" second: "Two"', span: [36, 42] },
  ];
  for (const scenario of cases) {
    const parsed = parse(`${scenario.source}\nsay "recovered"`);
    assert.deepEqual(
      parsed.diagnostics.map((diagnostic) => diagnostic.code),
      ["TSP031"],
    );
    assert.deepEqual(
      [parsed.diagnostics[0]!.span.start.offset, parsed.diagnostics[0]!.span.end.offset],
      scenario.span,
    );
    assert.equal(parsed.program.statements.at(-1)?.kind, "sayStatement");
  }
});
