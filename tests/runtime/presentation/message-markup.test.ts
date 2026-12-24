import { normalizeColor } from "../../../src/color.js";
import assert from "node:assert/strict";
import test from "node:test";

import {
  escapeMarkup,
  messageMarkupVisibleText,
  parseMessageMarkup,
  type MessageMarkup,
  type MessageMarkupSpan,
} from "../../../src/message-markup.js";

test("parses exact line-start block forms and preserves line endings", () => {
  const markup = parseMessageMarkup(
    "plain\n# Head\r\n> quote\n- one\n- two\n1. first\n27. second\n#### literal\n # indented",
  );

  assert.deepEqual(
    markup.blocks.map((block) => block.kind),
    ["paragraph", "heading", "quote", "list", "list", "paragraph"],
  );
  assert.equal(markup.blocks[1]?.kind, "heading");
  if (markup.blocks[1]?.kind !== "heading") throw new Error("Expected a heading.");
  assert.equal(markup.blocks[1].level, 1);
  assert.equal(markup.blocks[3]?.kind, "list");
  if (markup.blocks[3]?.kind !== "list") throw new Error("Expected an unordered list.");
  assert.equal(markup.blocks[3].ordered, false);
  assert.equal(markup.blocks[3].items.length, 2);
  assert.equal(markup.blocks[4]?.kind, "list");
  if (markup.blocks[4]?.kind !== "list") throw new Error("Expected an ordered list.");
  assert.deepEqual(
    markup.blocks[4].items.map((item) => item.ordinal),
    ["1", "27"],
  );
  assert.equal(
    markup.visibleText,
    "plain\nHead\r\nquote\none\ntwo\nfirst\nsecond\n#### literal\n # indented",
  );
  assert.equal(messageMarkupVisibleText(markup), markup.visibleText);
});

test("only a line feed ends a line, and a carriage return before it belongs to the ending", () => {
  const lines = (text: string) =>
    parseMessageMarkup(text).blocks.flatMap((block) =>
      (block.kind === "heading"
        ? [block.line]
        : block.kind === "list"
          ? block.items.map((item) => item.line)
          : block.lines
      ).map((line) => [line.text, line.ending]),
    );
  assert.deepEqual(lines(""), [["", ""]]);
  assert.deepEqual(lines("\n"), [
    ["", "\n"],
    ["", ""],
  ]);
  assert.deepEqual(lines("a\rb\r"), [["a\rb\r", ""]]);
  assert.deepEqual(lines("\r\r\n\r\n"), [
    ["\r", "\r\n"],
    ["", "\r\n"],
    ["", ""],
  ]);
  assert.deepEqual(lines("a\n\nb\r\nc\n"), [
    ["a", "\n"],
    ["", "\n"],
    ["b", "\r\n"],
    ["c", "\n"],
    ["", ""],
  ]);
});

test("requires exact block marker spelling and separates adjacent block kinds", () => {
  const markup = parseMessageMarkup(
    [
      "#Heading",
      "#### Heading",
      ">quote",
      "-item",
      "0. zero",
      "01. zero",
      "# ",
      "> ",
      "- ",
      "1. ",
    ].join("\n"),
  );

  assert.deepEqual(
    markup.blocks.map((block) => block.kind),
    ["paragraph", "heading", "quote", "list", "list"],
  );
  assert.equal(
    markup.visibleText,
    ["#Heading", "#### Heading", ">quote", "-item", "0. zero", "01. zero", "", "", "", ""].join(
      "\n",
    ),
  );
});

test("recognizes a delimiter form or a bare link on a line that holds nothing else of markup", () => {
  const forms: [source: string, visibleText: string, spans: MessageMarkupSpan["kind"][]][] = [
    ["an *x* here", "an x here", ["italic"]],
    ["an ~~x~~ here", "an x here", ["strikethrough"]],
    ["an `x` here", "an x here", ["code"]],
    ["see http://example.com here", "see http://example.com here", ["link"]],
    ["see HTTPS://example.com here", "see HTTPS://example.com here", ["link"]],
  ];
  for (const [source, visibleText, spans] of forms) {
    const markup = parseMessageMarkup(source);
    assert.equal(markup.visibleText, visibleText, source);
    assert.deepEqual(spanKinds(markup), spans, source);
  }
});

test("parses inline styles, recursive nesting, and triple asterisk runs deterministically", () => {
  const markup = parseMessageMarkup(
    "*italic* **bold [u]under[/u]** ~~strike~~ ***both*** [spoiler]secret[/spoiler]",
  );

  assert.deepEqual(spanKinds(markup), [
    "italic",
    "bold",
    "underline",
    "strikethrough",
    "bold",
    "italic",
  ]);
  assert.equal(markup.visibleText, "italic bold under strike both [spoiler]secret[/spoiler]");
  assert.deepEqual(allSpans(markup).slice(4, 6), [
    { kind: "bold", start: 25, end: 29, depth: 0 },
    { kind: "italic", start: 25, end: 29, depth: 1 },
  ]);
});

test("parses inline code atomically and suppresses nested markup", () => {
  const valid = parseMessageMarkup("`**literal** https://example.com \\*` **active**");
  assert.deepEqual(spanKinds(valid), ["code", "bold"]);
  assert.equal(valid.visibleText, "**literal** https://example.com * active");

  const invalid = parseMessageMarkup("`` ` **not bold** ` **bold** `unmatched");
  assert.deepEqual(spanKinds(invalid), ["bold"]);
  assert.equal(invalid.visibleText, "`` ` **not bold** ` bold `unmatched");
});

test("accepts every constrained extension value and normalizes hex colors", () => {
  const weights = ["thin", "light", "normal", "medium", "semibold", "bold", "black"];
  const sizes = ["small", "normal", "large", "x-large"];
  const source = [
    "[u]u[/u]",
    "[color=#Aa00Ff]c[/color]",
    "[bg=#123456]b[/bg]",
    ...weights.map((value) => `[weight=${value}]w[/weight]`),
    ...sizes.map((value) => `[size=${value}]s[/size]`),
    "[spoiler]p[/spoiler]",
    "[u][/u]",
  ].join(" ");
  const spans = allSpans(parseMessageMarkup(source));

  assert.deepEqual(
    spans.flatMap((span) => (span.kind === "weight" ? [span.value] : [])),
    weights,
  );
  assert.deepEqual(
    spans.flatMap((span) => (span.kind === "size" ? [span.value] : [])),
    sizes,
  );
  assert.equal(spans.filter((span) => span.kind === "underline").length, 2);
  assert.deepEqual(
    spans.flatMap((span) =>
      span.kind === "color" || span.kind === "backgroundColor" ? [span.value] : [],
    ),
    [normalizeColor("#aa00ff"), normalizeColor("#123456")],
  );
});

test("recovers invalid, unknown, unmatched, and crossed extensions literally", () => {
  const invalid = parseMessageMarkup(
    "[unknown=red]**x**[/unknown] [weight=heavy]y[/weight] [b]z[/b] [u]open",
  );
  assert.equal(
    invalid.visibleText,
    "[unknown=red]x[/unknown] [weight=heavy]y[/weight] [b]z[/b] [u]open",
  );
  assert.deepEqual(spanKinds(invalid), ["bold"]);

  const crossed = parseMessageMarkup("[u][spoiler]x[/u][/spoiler]");
  assert.equal(crossed.visibleText, "[spoiler]x[/spoiler]");
  assert.deepEqual(spanKinds(crossed), ["underline"]);
  // Two recognized tags crossed: [/u] does not match the open [bg], so it stays literal, as its unclosed [u] does;
  // the later [/bg] still closes its span, over the literal [/u] too.
  const recognized = parseMessageMarkup("[u][bg=#123456]x[/u][/bg]");
  assert.equal(
    recognized.visibleText,
    "[u]x[/u]",
    "crossed recognized tags: the unclosed [u] and the mismatched [/u] stay literal",
  );
  assert.deepEqual(
    allSpans(recognized).map(({ kind, start, end }) => ({ kind, start, end })),
    [{ kind: "backgroundColor", start: 3, end: 8 }],
    "crossed recognized tags: the later [/bg] completes one background span over x[/u]",
  );
});

test("keeps unmatched delimiters literal while retaining complete nested spans", () => {
  const markup = parseMessageMarkup("*outer **inner** and ~~open");
  assert.equal(markup.visibleText, "*outer inner and ~~open");
  assert.deepEqual(spanKinds(markup), ["bold"]);
  assert.equal(parseMessageMarkup("~~~literal~~~").visibleText, "~~~literal~~~");
});

test("parses labeled and bare HTTP links with deterministic boundaries", () => {
  const markup = parseMessageMarkup(
    "[**Docs**](https://example.com/a?q=1) (HTTP://example.com/path_(x)). " +
      "**https://example.org/bold** abchttps://example.net https://example.test/end!,",
  );
  const links = allSpans(markup).filter((span) => span.kind === "link");

  assert.deepEqual(
    links.map((link) => link.target),
    [
      "https://example.com/a?q=1",
      "http://example.com/path_(x)",
      "https://example.org/bold",
      "https://example.test/end",
    ],
  );
  assert.equal(
    markup.visibleText,
    "Docs (HTTP://example.com/path_(x)). https://example.org/bold " +
      "abchttps://example.net https://example.test/end!,",
  );
  assert.deepEqual(spanKinds(markup).slice(0, 2), ["link", "bold"]);
});

test("trims bare-link terminal punctuation after ports and paths", () => {
  for (const hasPort of [false, true]) {
    for (const hasPath of [false, true]) {
      for (const wrapper of ["comma", "parentheses"] as const) {
        const path = hasPath ? "/path" : "";
        const url = `https://example.com${hasPort ? ":443" : ""}${path}`;
        const source = wrapper === "comma" ? `${url},` : `(${url})`;
        const start = wrapper === "comma" ? 0 : 1;
        const markup = parseMessageMarkup(source);

        assert.equal(markup.visibleText, source, source);
        assert.deepEqual(
          allSpans(markup),
          [
            {
              kind: "link",
              start,
              end: start + url.length,
              depth: 0,
              target: `https://example.com${path || "/"}`,
            },
          ],
          source,
        );
      }
    }
  }
});

test("bounds malformed bare-link work and recovers a later URL in the same run", () => {
  const invalidPrefix = "http://?";
  const validLink = "https://example.com";
  const source = `${invalidPrefix.repeat(512)}${validLink}`;
  const nativeUrl = globalThis.URL;
  let validatedCharacters = 0;
  class CountingUrl extends nativeUrl {
    constructor(url: string | URL, base?: string | URL) {
      if (typeof url === "string") validatedCharacters += url.length;
      super(url, base);
    }
  }

  Object.defineProperty(globalThis, "URL", { configurable: true, value: CountingUrl });
  let markup: MessageMarkup;
  try {
    markup = parseMessageMarkup(source);
  } finally {
    Object.defineProperty(globalThis, "URL", { configurable: true, value: nativeUrl });
  }

  assert.equal(markup.visibleText, source);
  assert.deepEqual(allSpans(markup), [
    {
      kind: "link",
      start: invalidPrefix.length * 512,
      end: source.length,
      depth: 0,
      target: "https://example.com/",
    },
  ]);
  // Regression bound for linear validation work, not a product limit: re-validating the rest of the run from each
  // invalid prefix would validate about 250 times the source length. The counter only sees `new URL`, so it must be
  // non-zero for the bound to mean anything.
  assert.ok(validatedCharacters > 0, "URL validation is not observed");
  assert.ok(validatedCharacters <= source.length * 2, `${validatedCharacters} URL characters`);
});

test("finds labeled-link closers after brackets owned by label markup", () => {
  const markup = parseMessageMarkup(
    "[[u]under[/u]](https://example.com) [label `]` code](https://example.org)",
  );

  assert.equal(markup.visibleText, "under label ] code");
  assert.deepEqual(spanKinds(markup), ["link", "underline", "link", "code"]);
  assert.deepEqual(
    allSpans(markup).map((span) => span.depth),
    [0, 1, 0, 1],
  );
});

test("pairs each labeled link with its own bracket boundary", async (context) => {
  const cases = [
    {
      name: "extension followed by link",
      source: "[u]under[/u] [label](https://example.com)",
      visibleText: "under label",
      kinds: ["underline", "link"],
      depths: [0, 0],
    },
    {
      name: "link nested in extension",
      source: "[u][label](https://example.com)[/u]",
      visibleText: "label",
      kinds: ["underline", "link"],
      depths: [0, 1],
    },
    {
      name: "unknown bracket text followed by link",
      source: "[first] ordinary [label](https://example.com)",
      visibleText: "[first] ordinary label",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "balanced literal brackets inside label",
      source: "[a [b] c](https://example.com)",
      visibleText: "a [b] c",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "escaped literal brackets inside label",
      source: "[a \\[b\\] c](https://example.com)",
      visibleText: "a [b] c",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "unmatched earlier bracket followed by link",
      source: "[broken ordinary [label](https://example.com)",
      visibleText: "[broken ordinary label",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "invalid complete link followed by valid link",
      source: "[bad](javascript:alert) [good](https://example.com)",
      visibleText: "[bad](javascript:alert) good",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "unmatched target opener followed by valid link",
      source: "[broken](no close [label](https://example.com)",
      visibleText: "[broken](no close label",
      kinds: ["link"],
      depths: [0],
    },
    {
      name: "code atom followed by link",
      source: "`[` [label](https://example.com)",
      visibleText: "[ label",
      kinds: ["code", "link"],
      depths: [0, 0],
    },
  ] as const;

  for (const example of cases) {
    await context.test(example.name, () => {
      const markup = parseMessageMarkup(example.source);
      const spans = allSpans(markup);
      assert.equal(markup.visibleText, example.visibleText);
      assert.deepEqual(
        spans.map((span) => span.kind),
        example.kinds,
      );
      assert.deepEqual(
        spans.map((span) => span.depth),
        example.depths,
      );
    });
  }
});

test("a labeled link's address holds balanced parentheses and spaces, and ends at its own parenthesis", () => {
  for (const [source, visible, targets] of [
    [
      "(see [Page](https://example.com/a_((b)_c)), then [Next](https://example.com/?q=(d) e)).",
      "(see Page, then Next).",
      ["https://example.com/a_((b)_c)", "https://example.com/?q=(d)%20e"],
    ],
    ["[Page](https://example.com/a)b)", "Pageb)", ["https://example.com/a"]],
    [
      '[Quote](https://example.com/a "b" c) [Inch](https://example.com/a 5") [Lone](https://example.com/a ")',
      "Quote Inch Lone",
      [
        "https://example.com/a%20%22b%22%20c",
        "https://example.com/a%205%22",
        "https://example.com/a%20%22",
      ],
    ],
  ] as const) {
    const markup = parseMessageMarkup(source);
    assert.equal(markup.visibleText, visible);
    assert.deepEqual(
      allSpans(markup).flatMap((span) => (span.kind === "link" ? [span.target] : [])),
      targets,
    );
  }
});

test("keeps rejected complete labeled links atomic and non-activatable", () => {
  for (const source of [
    "[parentheses](javascript:alert(1))",
    "[data](data:text/plain,hello)",
    "[no-break space](https://example.com/a\u00a0b)",
    '[title](https://example.com/a "Title (one)" )',
    "[title](https://example.com/a '')",
    "[host](https://example.com (the site))",
    "[empty](https://)",
  ]) {
    const markup = parseMessageMarkup(source);
    assert.equal(markup.visibleText, source, source);
    assert.equal(
      allSpans(markup).some((span) => span.kind === "link"),
      false,
      source,
    );
  }
});

test("renders raw HTML-like input as literal text", () => {
  const source = '<script>alert("x")</script><b>bold</b>';
  const markup = parseMessageMarkup(source);
  assert.equal(markup.visibleText, source);
  assert.deepEqual(allSpans(markup), []);
});

test("escapeMarkup round trips every syntax-significant construct as literal text", () => {
  const inputs = [
    "*italic* **bold** ~~strike~~ `code`",
    "[u]under[/u] [color=#ff3344]red[/color]",
    "# heading\n> quote\r\n- item\n12. ordered",
    "[label](https://example.com) https://example.org/path",
    "\\ * ~ ` [ ] ( ) # > - . :",
    "Unicode 👩🏽‍💻 café 日本語",
  ];

  for (const input of inputs) {
    const parsed = parseMessageMarkup(escapeMarkup(input));
    assert.equal(parsed.visibleText, input, input);
    assert.equal(messageMarkupVisibleText(parsed), input, input);
    assert.deepEqual(allSpans(parsed), [], input);
  }

  const once = escapeMarkup("**x**");
  const twice = escapeMarkup(once);
  assert.notEqual(twice, once);
  assert.equal(parseMessageMarkup(twice).visibleText, once);
});

test("escapeMarkup escapes a long text exactly, also where a surrogate pair or an escape meets a chunk's end", () => {
  // The contract: a backslash before every backslash and every syntax-significant character, nothing else changed.
  const expected = (text: string) => text.replace(/[\\*~`[\]()#>\-.:]/g, "\\$&");
  // `Ī` (U+012A) is not escaped, although its low byte is that of `*`.
  const unit = "a-😀\uD800[b]\uDC00:Ī";
  for (const length of [0, 1, 8191, 8192, 8193, 16_384, 50_001]) {
    for (const offset of [0, 1, 2]) {
      const text = unit
        .repeat(Math.ceil((length + offset) / unit.length))
        .slice(offset, offset + length);
      assert.equal(escapeMarkup(text), expected(text), `length ${length}, offset ${offset}`);
    }
  }
  // A first chunk of 8192 units of the text, or of the escaped text, ends inside a surrogate pair, after a lone high
  // surrogate, on a lone low surrogate, and before one.
  for (const lead of [8189, 8187, 8183, 8184, 8188, 8186, 8180, 8181]) {
    const text = "a".repeat(lead) + "a-😀\uD800[b]\uDC00:";
    assert.equal(escapeMarkup(text), expected(text), `lead ${lead}`);
  }
  const long = "*".repeat(100_000) + "x";
  assert.equal(escapeMarkup(long), "\\*".repeat(100_000) + "x");
  assert.equal(parseMessageMarkup(escapeMarkup(long)).visibleText, long);
});

test("retains unknown backslash pairs and never exposes protected syntax in a second pass", () => {
  const markup = parseMessageMarkup("\\q \\*x\\* https\\://example.com");
  assert.equal(markup.visibleText, "\\q *x* https://example.com");
  assert.deepEqual(allSpans(markup), []);
});

test("returns frozen flat JSON-safe data and handles input-sized nesting iteratively", () => {
  const depth = 5_000;
  const markup = parseMessageMarkup(`${"[u]".repeat(depth)}x${"[/u]".repeat(depth)}`);
  assert.equal(markup.visibleText, "x");
  assert.equal(messageMarkupVisibleText(markup), "x");
  assert.equal(Object.isFrozen(markup), true);
  assert.equal(Object.isFrozen(markup.blocks), true);
  assert.doesNotThrow(() => JSON.stringify(markup));

  const spans = allSpans(markup);
  assert.equal(spans.length, depth);
  assert.equal(
    spans.every((span) => span.kind === "underline"),
    true,
  );
  assert.equal(spans.every(Object.isFrozen), true);
  assert.deepEqual(spans[0], { kind: "underline", start: 0, end: 1, depth: 0 });
  assert.deepEqual(spans.at(-1), { kind: "underline", start: 0, end: 1, depth: depth - 1 });

  const unmatchedSource = "[u]x".repeat(depth);
  const unmatched = parseMessageMarkup(unmatchedSource);
  assert.equal(unmatched.visibleText, unmatchedSource);
  assert.deepEqual(allSpans(unmatched), []);
  assert.doesNotThrow(() => JSON.stringify(unmatched));
});

test("uses UTF-16 ranges and depth to distinguish nested and adjacent empty spans", () => {
  const empty = parseMessageMarkup("[u][u][/u][/u][u][/u]");
  assert.deepEqual(allSpans(empty), [
    { kind: "underline", start: 0, end: 0, depth: 0 },
    { kind: "underline", start: 0, end: 0, depth: 1 },
    { kind: "underline", start: 0, end: 0, depth: 0 },
  ]);

  const unicode = parseMessageMarkup("[u]👩🏽‍💻[/u]");
  assert.equal(unicode.visibleText.length, 7);
  assert.deepEqual(allSpans(unicode), [{ kind: "underline", start: 0, end: 7, depth: 0 }]);
});

function spanKinds(markup: MessageMarkup): MessageMarkupSpan["kind"][] {
  return allSpans(markup).map((span) => span.kind);
}

function allSpans(markup: MessageMarkup): MessageMarkupSpan[] {
  const spans: MessageMarkupSpan[] = [];
  for (const block of markup.blocks) {
    if (block.kind === "paragraph" || block.kind === "quote") {
      for (const line of block.lines) spans.push(...line.spans);
    } else if (block.kind === "heading") {
      spans.push(...block.line.spans);
    } else {
      for (const item of block.items) spans.push(...item.line.spans);
    }
  }
  return spans;
}
