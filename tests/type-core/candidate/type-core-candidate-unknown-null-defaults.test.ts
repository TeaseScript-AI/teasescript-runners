import assert from "node:assert/strict";
import test from "node:test";

import { everyStopResumed, saidTexts } from "../../helpers/type-core/emitted-build.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// A `default: null` beside no known kind is the unknown value's own (#5910, V30 §13): an untyped parse's, a `get`'s on
// it, and a default it is passed on as where nothing types the result (ADR 0021 rule 7.4); its use warns and is checked
// when it runs. A written `T?`, a known dict's `get` or a written fallback keeps the route rule's error (V30 §18).

function route(source: string) {
  const each = MODES.map((mode) =>
    inMode(mode, () => publishedRoute([{ path: "main.tease", source }], ["hostValue"])),
  );
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `the four modes publish apart: ${source}`,
  );
  return each[0]!;
}

const PARSED = "let data = fromJson(hostValue, default: null)\n";
const TEXTS = {
  dict: '{"color":"0x0"}',
  other: '{"other":1}',
  list: "[1]",
  text: '"0x1"',
  malformed: "nope",
} as const;
// (a run's said texts, or the line its check stops it at)
type Run = readonly string[] | number;
type Runs = readonly (readonly [input: keyof typeof TEXTS, run: Run])[];

test("a use of an untyped parse's or its lookup's null default, also passed on as another default, compiles with warnings, and runs or stops at its check, also restored", () => {
  // (`use`: the use's line, where its warning stands; `other`: a dict without the key, the lookup's default; a list
  // or no dict stops at the lookup)
  const part: Runs = [
    ["text", ["true"]],
    ["dict", 4],
    ["malformed", 4],
  ];
  // (a passed-on default's use on line `use`: the parse's text, or its `null` stopping there; a later parse or an
  // `otherwise` selects the default only where its own text is malformed)
  const passed = (use: number): Runs => [
    ["text", ["true"]],
    ["malformed", use],
  ];
  const second = (setup: string, producer: string): string =>
    `${setup}let second = ${producer}\nsay second.startsWith("0x")`;
  const rows: Readonly<Record<string, readonly [body: string, use: number, runs: Runs]>> = {
    "a lookup with a null default on it": [
      'say data.get("color", default: null).startsWith("0x")',
      2,
      [
        ["dict", ["true"]],
        ["other", 2],
        ["list", 2],
        ["malformed", 2],
      ],
    ],
    "the lookup kept in a variable": [
      'let color = data.get("color", default: null)\nsay color.startsWith("0x")',
      3,
      [
        ["dict", ["true"]],
        ["other", 3],
        ["list", 2],
        ["malformed", 2],
      ],
    ],
    "a store into it": [
      'data["other"] = "value"\nsay data["other"]',
      2,
      [
        ["dict", ["value"]],
        ["list", 2],
        ["malformed", 2],
      ],
    ],
    "a part of an otherwise's selected fallback": [
      'let box = {inner: data}\nlet picked = null otherwise box\nsay picked.inner.startsWith("0x")',
      4,
      part,
    ],
    "a part of a lookup's default": [
      'let box = {inner: data}\nlet picked = dict{}.get("k", default: box)\nsay picked.inner.startsWith("0x")',
      4,
      part,
    ],
    // (ADR 0021 rule 7.4: #5929's forms taking the parse as their default, an `otherwise` whose left side is a parse of
    // malformed text selecting it for every input; a computed key's load gives outside data)
    "a later untyped parse": [second("", "fromJson(hostValue, default: data)"), 3, passed(3)],
    "a load under a literal key without a declared type": [
      second("", 'load("unset.key", default: data)'),
      3,
      passed(3),
    ],
    "a lookup on a list whose element type nothing decides": [
      second("let xs = []\n", "xs.get(0, default: data)"),
      4,
      passed(4),
    ],
    "a lookup on a dict whose element type nothing decides": [
      second("let d = dict{}\n", 'd.get("k", default: data)'),
      4,
      passed(4),
    ],
    "an otherwise whose left side has no known type": [
      second("", 'fromJson("bad", default: null) otherwise data'),
      3,
      passed(3),
    ],
    // (a direct value keeps the base's answer, a later store into its holder's property included: #6024)
    "a holder's property stored after the use": [
      'let box = {p: data}\nsay box.p.startsWith("0x")\nbox.p = "go"',
      3,
      [],
    ],
  };
  for (const [name, [body, use, runs]] of Object.entries(rows)) {
    const source = `${PARSED}${body}\nexit\n`;
    const answer = route(source);
    const { plan } = answer;
    assert.ok(plan !== null && plan !== "outside", `${name}: no plan`);
    assert.deepEqual(
      answer.diagnostics.filter((d) => d.severity === "error"),
      [],
      `${name}: an error`,
    );
    assert.ok(
      answer.diagnostics.some(
        (d) =>
          d.severity === "warning" &&
          d.span.start.line + 1 === use &&
          d.message.includes("may be null here"),
      ),
      `${name}: no null warning at the use`,
    );
    for (const [input, run] of runs) {
      const played = everyStopResumed(plan, { globals: { hostValue: TEXTS[input] } });
      const got =
        played.status === "failed"
          ? (played.failure?.span.start.line ?? -1) + 1
          : saidTexts(played.events);
      assert.deepEqual(got, run, `${name}, ${input}`);
    }
  }
});

test("a written T?, its copies, a lookup's null default beside a known kind, a later fallback whose written type decides it taking the parse, and a later store that settles either value keep the route rule's error", () => {
  // (a written `string?` takes the value: its `null` is the place's own, and a copy of it is optional, V30 §12, r4-496)
  const optional = (arrival: string, use: string): string =>
    `let o: string? = ${arrival}\nlet c = o\n${use}\nexit\n`;
  // (a known receiver's lookup or a written left's `otherwise` takes the parse's `null` as its fallback's own, a
  // `string?`, used where it is made, with no variable whose type could decide it: V30 §§16, 18, r4-496)
  const taken = (setup: string, fallback: string): string =>
    `${PARSED}${setup}\nsay (${fallback}).length\nexit\n`;
  // (a store after the use settles the parse's or the passed-on value's type, a `string?` before it too: ADR 0021
  // rule 1.1, V30 §12; rule 7.4 passes on only a value of unknown type)
  const settled = (setup: string, producer: string, place: string): string =>
    `${PARSED}${setup}let b = ${producer}\nsay b.length\n${place} = "go"\nexit\n`;
  const forms: readonly (readonly [setup: string, producer: string])[] = [
    ["", "fromJson(hostValue, default: data)"],
    ["let xs = []\n", "xs.get(0, default: data)"],
    ["let d = dict{}\n", 'd.get("k", default: data)'],
    ["let left = fromJson(hostValue, default: null)\n", "left otherwise data"],
    ["", 'load("unset.key", default: data)'],
  ];
  for (const source of [
    "let data: string? = fromJson(hostValue, default: null)\nsay data.length\nexit\n",
    'let d = dict{"a": "x"}\nsay d.get("b", default: null).length\nexit\n',
    // (the text stored in the parsed dict is a known kind beside the default's null: a `string?`, V30 §12)
    `${PARSED}data["a"] = "v"\nsay data.get("a", default: null).length\nexit\n`,
    optional("fromJson(hostValue, default: null)", "say c.length"),
    `${PARSED}${optional('data.get("k", default: null)', "say c.length")}`,
    optional("load(hostValue, default: null)", "say c.length"),
    optional("fromJson(hostValue, default: null)", "let c2 = c\nsay c2.length"),
    taken("let xs: list[string] = []", "xs.get(0, default: data)"),
    taken("let d: dict[string, string] = dict{}", 'd.get("k", default: data)'),
    taken("let s: string? = null", "s otherwise data"),
    ...forms.flatMap(([setup, producer]) => [
      settled(setup, producer, "data"),
      settled(setup, producer, "b"),
    ]),
    // (the parse's value copied, the copy settled after the use)
    settled("let source = data\n", "fromJson(hostValue, default: source)", "source"),
  ]) {
    const answer = route(source);
    assert.deepEqual(
      answer.diagnostics.filter((d) => d.severity === "error").map((d) => d.code),
      ["TSV043"],
      source,
    );
    assert.equal(answer.plan, null, source);
  }
});

test("a passed-on null defers its error to the use's check only where nothing decides the read's type, a later store's kind included", () => {
  // (#6001's design report 2 on #5929: `P`, a second parse of `hostValue` whose default is its first, passes its `null`
  // on; the error stands where the read's snapshot or settled type holds a known kind, ADR 0021 rules 1.1, 1.4,
  // V30 §12; else the use warns and stops at its check when the script runs, rule 7.4, V30 §13)
  const P = "fromJson(hostValue, default: data)";
  const use = (subject: string): string => `say ${subject}.startsWith("0x")`;
  const box = `let box = {p: ${P}}\n`;
  // (the functions a source calls, declared after its end)
  const functions: Readonly<Record<string, string>> = {
    "echo(": "function echo(x) {\n  return x\n}\n",
    "observe(": `function observe(x) {\n  let out = fromJson(hostValue, default: x)\n  ${use("out")}\n}\n`,
  };
  const either = (store: string): string => `if hostValue == "x" {\n  ${store}\n}\n`;
  // (`warn`: the use's line; `runs`: the fitting text's and the malformed one's, a line where its check stops it)
  const rows: Readonly<
    Record<
      string,
      readonly [body: string, answer: "error" | { use: number; runs: readonly [Run, Run] }]
    >
  > = {
    "a direct value settled later": [
      `${use("data")}\ndata = "go"`,
      { use: 2, runs: [["true"], 2] },
    ],
    "a passed-on value settled later": [`let out = ${P}\n${use("out")}\nout = "go"`, "error"],
    "an empty dict's lookup": [
      `let ds = dict{}\n${use('ds.get("absent", default: data)')}`,
      { use: 3, runs: [["true"], 3] },
    ],
    "a written landing": [`let out: string? = ${P}\n${use("out")}`, "error"],
    // (a written `object`'s reader keeps its property's own answer: the base's, design report 2 clause 2)
    "a written object's property": [
      `let out: object = fromJson(hostValue, default: {p: data})\n${use("out.p")}`,
      "error",
    ],
    // (a parse of a text that may be known, constant, copied or held: what it parses to may supply the `null`; a known
    // aggregate default: its parts' `null`s are its own, the base's error either way, ruling 88294; #6024, #6039)
    "a parse of a known text": [
      `let out = fromJson("null", default: data)\n${use("out")}`,
      "error",
    ],
    "a parse of a known text held in a copy that a later store replaces": [
      `let doc = "null"\nlet held = doc\nlet out = fromJson(held, default: data)\n${use("out")}\nheld = hostValue`,
      "error",
    ],
    "a copied part of a parse of a known text": [
      `let box = {p: fromJson("null", default: data)}\nlet copied = box\n${use("copied.p")}`,
      "error",
    ],
    "a parse's known aggregate default": [
      `let out = fromJson(hostValue, default: {a: 42, v: data})\n${use("out.v")}`,
      "error",
    ],
    "a copied part of a parse's known aggregate default": [
      `let out = fromJson(hostValue, default: {a: 42, nested: {v: data}})\nlet copy = out.nested\n${use("copy.v")}`,
      "error",
    ],
    "a load's known aggregate default": [
      `let out = load("i5929.absent", default: {a: 42, v: data})\n${use("out.v")}`,
      "error",
    ],
    "a copied part of a load's known aggregate default": [
      `let out = load("i5929.absent", default: {a: 42, nested: {v: data}})\nlet copy = out.nested\n${use("copy.v")}`,
      "error",
    ],
    // (a stored value is known only when the script runs, V30 §13: a saved key keeps the warning, ruling 88294)
    "a load of a key the script saved": [
      `save "0x2" as "i5929.saved"\nlet out = load("i5929.saved", default: data)\n${use("out")}`,
      { use: 4, runs: [["true"], ["true"]] },
    ],
    "a live arm of an ordinary null": [
      `let out = ${P}\n${either("out = null")}${use("out")}`,
      "error",
    ],
    "a direct value joined with a passed-on one": [
      `let out = data\n${either(`out = ${P}`)}${use("out")}`,
      { use: 6, runs: [["true"], 6] },
    ],
    "two passed-on values joined": [
      `let out = ${P}\n${either(`out = ${P}`)}${use("out")}`,
      { use: 6, runs: [["true"], 6] },
    ],
    "a call's result": [`let out = echo(${P})\n${use("out")}`, { use: 3, runs: [["true"], 3] }],
    "a call's result settled later": [`let out = echo(${P})\n${use("out")}\nout = "go"`, "error"],
    "a holder's property settled later": [`${box}${use("box.p")}\nbox.p = "go"`, "error"],
    "a copy's property settled later": [
      `${box}let copied = box\n${use("copied.p")}\ncopied.p = "go"`,
      "error",
    ],
    // (a missing or deferred answer is no complete fact, design report 2 clause 5: the base's error stays)
    "a holder replaced later without the property": [
      `${box}${use("box.p")}\nbox = {q: null}`,
      "error",
    ],
    "a default passed on in a function called twice": ["observe(data)\nobserve(data)", "error"],
    "a sibling property settled later": [
      `let box = {deep: {p: ${P}, other: null}}\n${use("box.deep.p")}\nbox.deep.other = "go"`,
      { use: 3, runs: [["true"], 3] },
    ],
    "the whole holder settled later": [
      `let box = {deep: {p: ${P}, other: null}}\n${use("box.deep.p")}\nbox = {deep: {p: "go", other: null}}`,
      "error",
    ],
    "a store on one live arm": [`${box}${either('box.p = "go"')}${use("box.p")}`, "error"],
  };
  for (const [name, [body, want]] of Object.entries(rows)) {
    const called = Object.entries(functions).filter(([call]) => body.includes(call));
    const source = `${PARSED}${body}\nexit\n${called.map(([, fn]) => fn).join("")}`;
    const answer = route(source);
    const errors = answer.diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
    if (want === "error") {
      assert.deepEqual(errors, ["TSV043"], `${name}: no error`);
      assert.equal(answer.plan, null, `${name}: a plan`);
      continue;
    }
    const { plan } = answer;
    assert.ok(plan !== null && plan !== "outside", `${name}: no plan`);
    assert.deepEqual(errors, [], `${name}: an error`);
    assert.ok(
      answer.diagnostics.some(
        (d) =>
          d.severity === "warning" && d.code === "TSV043" && d.span.start.line + 1 === want.use,
      ),
      `${name}: no warning at the use`,
    );
    for (const [input, run] of [
      ["text", want.runs[0]],
      ["malformed", want.runs[1]],
    ] as const) {
      const played = everyStopResumed(plan, { globals: { hostValue: TEXTS[input] } });
      const got =
        played.status === "failed"
          ? (played.failure?.span.start.line ?? -1) + 1
          : saidTexts(played.events);
      assert.deepEqual(got, run, `${name}, ${input}`);
    }
  }
  // (a non-null store before the use, a type test and an arm the otherwise never takes: a plan, no warning to keep;
  // the malformed text's `null` alone where it is what the store replaces or the `otherwise` leaves unused)
  for (const [name, body, runs] of [
    [
      "a non-null store before the use",
      `${box}box.p = "go"\nsay box.p.startsWith("g")`,
      [null, ["true"]],
    ],
    [
      "a type test",
      `${box}if box.p is string {\n  ${use("box.p")}\n}\nbox.p = "go"`,
      [["true"], []],
    ],
    [
      "an otherwise that never picks it",
      'say ("go" otherwise data).startsWith("g")',
      [null, ["true"]],
    ],
  ] as const) {
    const answer = route(`${PARSED}${body}\nexit\n`);
    const { plan } = answer;
    assert.ok(plan !== null && plan !== "outside", `${name}: no plan`);
    assert.deepEqual(
      answer.diagnostics.filter((d) => d.severity === "error"),
      [],
      `${name}: an error`,
    );
    for (const [input, run] of [
      ["text", runs[0]],
      ["malformed", runs[1]],
    ] as const) {
      if (run === null) continue;
      const played = everyStopResumed(plan, { globals: { hostValue: TEXTS[input] } });
      assert.deepEqual(
        played.status === "failed" ? "failed" : saidTexts(played.events),
        run,
        `${name}, ${input}`,
      );
    }
  }
});
