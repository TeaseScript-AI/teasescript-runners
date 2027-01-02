import assert from "node:assert/strict";
import test from "node:test";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { planCheckList } from "../../helpers/plan-checks.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// A removal's holder on the candidate route (#4615, docs/specifications/type-inference-accepted-record/contract.md#r4-468)
// takes the receiver's written element type, as its selection twin's does (V30 §12). Each row asks the removal and
// its twin, both unrefused and alike in four modes and as generated code, for the same diagnostics (severity, code,
// line), checks (field, line, type) and run (speech, ending, failure codes): ruling 47734.

interface Row {
  readonly name: string;
  readonly removals: readonly string[];
  readonly twin: string;
}
/**
 * A row whose sources are their lines joined by " ¦ ", `@R` standing for a removal (one or several, each against the
 * one twin) or its selection twin.
 */
const row = (
  name: string,
  lines: string,
  removal: string | readonly string[],
  twin: string,
): Row => {
  const source = (value: string): string =>
    `${lines.replaceAll("@R", value).split(" ¦ ").join("\n")}\nexit\n`;
  return {
    name,
    removals: (typeof removal === "string" ? [removal] : removal).map(source),
    twin: source(twin),
  };
};

const ROWS: readonly Row[] = [
  // a later store of another kind the written element type takes is valid
  row(
    "a union dict's holder takes an integer",
    'let d: dict[string, integer | string] = dict{ a: "x" } ¦ let v = @R ¦ v = 2 ¦ say "${v}"',
    'd.remove("a")',
    'd["a"]',
  ),
  row(
    // (a bare list's or dict's holder is typed as its value, V30 §12, #4262: another kind is a compile error)
    "a bare list's first, last and indexed holders take no integer",
    'let xs: list = ["a"] ¦ let v = @R ¦ v = 2 ¦ say "${v}"',
    ["xs.removeFirst()", "xs.removeLast()", "xs.removeAt(0)"],
    "xs[0]",
  ),
  row(
    "a bare list's holder with no later store, played",
    'let xs: list = ["a", "b"] ¦ let v = @R ¦ say "${v}"',
    "xs.removeFirst()",
    "xs[0]",
  ),
  row(
    "a bare dict's holder takes no text",
    'let d: dict = dict{ a: true } ¦ let v = @R ¦ v = "s" ¦ say "${v}"',
    'd.remove("a")',
    'd["a"]',
  ),
  row(
    "a bare dict's holder with no later store, played",
    'let d: dict = dict{ a: true } ¦ let v = @R ¦ say "${v}"',
    'd.remove("a")',
    'd["a"]',
  ),
  row(
    "a union dict's holder after a store of the other member",
    'let d: dict[string, integer | string] = dict{ a: "x" } ¦ d["a"] = 2 ¦ let v = @R ¦ v = "s" ¦ say "${v}"',
    'd.remove("a")',
    'd["a"]',
  ),
  row(
    "a holder through a load default",
    'let d = load("k", default: dict{ a: 1 }) ¦ let v = @R ¦ v = 2 ¦ say "${v}"',
    'd.remove("a")',
    'd["a"]',
  ),
  row(
    "a holder in a function of a written parameter",
    'function f(e: dict[string, integer | string]) { ¦ let v = @R ¦ v = 2 ¦ say "${v}" ¦ } ¦ f(dict{ a: "x" })',
    'e.remove("a")',
    'e["a"]',
  ),
  // (a written integer list's holder widens to a number by its own store, V30 §12, #4262)
  row(
    "an integer list's holder widens to a number",
    "let xs: list[integer] = [1] ¦ let v = @R ¦ v = 2.5",
    "xs.removeFirst()",
    "xs[0]",
  ),
];

/** A play's global values, by name. */
type Globals = Readonly<Record<string, SerializableRuntimeValue>>;

/** A play of the generated code with `globals`' values: what it said and how it ended. */
async function played(plan: InstructionPlan, globals: Globals): Promise<string> {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals, scriptStorage: [] },
    play: "first",
    events,
  });
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const faults = events.flatMap((event) => (event.kind === "runtimeFailure" ? [event.code] : []));
  return `said ${JSON.stringify(said)}, ended ${ended} ${faults.join(" ")}`;
}

/**
 * The route's answer to a source, alike in the four modes: its diagnostics and checks by line (a check's place is the
 * expression's own text, so it is left out), each diagnostic with its span's text where `spans` asks it, and its plan's
 * run with each of `plays`' globals; or its refusal.
 */
async function answered(
  source: string,
  plays: readonly Globals[] = [{}],
  spans = false,
): Promise<string> {
  const files = [{ path: "main.tease", source }];
  const globals = Object.keys(plays[0]!);
  const each = MODES.map((mode) => inMode(mode, () => publishedRoute(files, globals)));
  assert.ok(
    each.every((one) => one.text === each[0]!.text),
    `the four modes publish apart: ${source}`,
  );
  const { plan, diagnostics, outside } = each[0]!;
  if (plan === "outside") return `refused: ${outside}`;
  const said = diagnostics.map(
    (d) =>
      `${d.severity} ${d.code}@${d.span.start.line + 1}` +
      (spans ? ` ${source.slice(d.span.start.offset, d.span.end.offset)}` : ""),
  );
  if (plan === null) return `no plan: ${said.join(", ")}`;
  const checks = planCheckList(plan).map(
    (check) => `${check.field}@${check.line} ${check.type ?? ""}`,
  );
  const runs: string[] = [];
  for (const values of plays) runs.push(await played(plan, values));
  return `${said.join(", ")} | checks ${checks.join(", ")} | ${runs.join(" / ")}`;
}

test("a removal's holder answers as its selection twin's, both played (#4615)", async () => {
  for (const { name, removals, twin } of ROWS) {
    const expected = await answered(twin);
    for (const removal of removals) {
      const got = await answered(removal);
      assert.ok(!got.startsWith("refused: "), `${name}: ${got}`);
      assert.equal(got, expected, `${name}: ${removal}`);
    }
  }
});

// (ruling 50642: the holder follows its twin wherever the removal stands, in a list or an object literal or beside a
// fallback, on a bare receiver typed as its value: a store of text is the compile error at the store)
test("a removal's holder inside a literal or beside a fallback answers as its twin's, its store of another kind an error (#4615)", async () => {
  for (const [receiver, removals, twin] of [
    ["let xs: list = [1]", ["xs.removeFirst()", "xs.removeLast()", "xs.removeAt(0)"], "xs[0]"],
    ["let xs: dict = dict{ a: 1 }", ['xs.remove("a")'], 'xs["a"]'],
  ] as const)
    for (const [wrap, field, answer] of [
      ["[@R]", "v[0]", "no plan: error TSV041@3"],
      ["{n: @R}", "v.n", "no plan: error TSV041@3"],
      // (a fallback beside a value never `null` gets the unused-fallback warning, TSV062)
      ["@R otherwise 3", "v", "no plan: warning TSV062@2, error TSV041@3"],
    ] as const) {
      const { removals: sources, twin: selection } = row(
        `${receiver}, ${wrap}`,
        `${receiver} ¦ let v = ${wrap} ¦ ${field} = "bad"`,
        removals,
        twin,
      );
      for (const source of [selection, ...sources])
        assert.equal(await answered(source), answer, source);
    }
});

test("a removal's holder inside a literal checks a later host store as its twin does (#4615)", async () => {
  const { removals, twin } = row(
    "a host store",
    'let xs: list = [1] ¦ let v = [@R] ¦ v[0] = input ¦ if v[0] is string { ¦ say "TEXT" ¦ } ¦ say "AFTER"',
    "xs.removeFirst()",
    "xs[0]",
  );
  const stopped = "said [], ended failed TSR058";
  for (const source of [twin, ...removals])
    assert.equal(
      await answered(source, [{ input: 7 }, { input: "bad" }, { input: null }]),
      `warning TSV041@3 | checks typeCheck@3 integer | said ["AFTER"], ended halted  / ${stopped} / ${stopped}`,
      source,
    );
});

// (#8583, V30 §13: outside data a store keeps where only a known value beside it types the place is checked when the
// script runs, so it gets the warning that a written type gives, once, at its read)
test("outside data kept where only a known value types the place warns at its read (#8583)", async () => {
  const stops = (kind: string, line: number, value = "incoming"): string =>
    `warning TSV041@${line} ${value} | checks typeCheck@${line} ${kind} | said ["AFTER"], ended halted  / said [], ended failed TSR058`;
  for (const [lines, plays, answer] of [
    ['let v = incoming otherwise "a"', ["b", 5], stops("string", 1)],
    ['global v = incoming otherwise "a"', ["b", 5], stops("string", 1)],
    ['let v = ["a"].removeFirst() ¦ v = incoming', ["b", 5], stops("string", 2)],
    ["let v = [[1]].removeFirst() ¦ v[0] = incoming", [2, "x"], stops("integer", 2)],
    ["let v = [{n: 1}].removeFirst() ¦ v.n = incoming", [2, "x"], stops("integer", 2)],
  ] as const)
    assert.equal(
      await answered(
        `${lines.replaceAll(" ¦ ", "\n")}\nsay "AFTER"\nexit\n`,
        plays.map((incoming) => ({ incoming })),
        true,
      ),
      answer,
      lines,
    );
});

// (#6130, V30 §13: a value of no known kind an add brings to a removal's holder without a written type is checked when
// the script runs, so it gets the warning its selection twin's add gets, at the value: inside an `otherwise` at its own
// read, and a named one once; a record's one warning stands for its fields)
test("an add of outside data to a removal's holder without a written type warns at the value, as its twin's (#6130)", async () => {
  const scalar: readonly Globals[] = [{ incoming: 2 }, { incoming: "x" }];
  const batch: readonly Globals[] = [
    { incoming: { kind: "list", items: [2] } },
    { incoming: { kind: "list", items: ["x"] } },
  ];
  const runs = 'said ["2"], ended halted  / said [], ended failed TSR058';
  for (const [lines, removal, twin, plays, line, value] of [
    ["let dest = @R ¦ dest.add(incoming)", "src.removeFirst()", "src.first", scalar, 3, "incoming"],
    ["let dest = @R ¦ dest.add(incoming)", "src.removeLast()", "src.last", scalar, 3, "incoming"],
    ["let dest = @R ¦ dest.add(incoming)", "src.removeAt(0)", "src[0]", scalar, 3, "incoming"],
    [
      "let taken = @R ¦ let dest = taken ¦ dest.add(incoming)",
      "src.removeFirst()",
      "src.first",
      scalar,
      4,
      "incoming",
    ],
    [
      "let dest = @R ¦ dest.addAll(incoming)",
      "src.removeFirst()",
      "src.first",
      batch,
      3,
      "incoming",
    ],
    [
      "let dest = @R ¦ dest.add(incoming otherwise 0)",
      "src.removeFirst()",
      "src.first",
      scalar,
      3,
      "incoming",
    ],
    [
      "let value = incoming ¦ let dest = @R ¦ dest.add(value)",
      "src.removeFirst()",
      "src.first",
      scalar,
      4,
      "value",
    ],
  ] as const) {
    const { removals, twin: selection } = row(
      removal,
      `let src = [[1]] ¦ ${lines} ¦ say "\${dest.length}"`,
      removal,
      twin,
    );
    for (const source of [selection, ...removals]) {
      assert.equal(
        await answered(source, plays, true),
        `warning TSV041@${line} ${value} | checks typeCheck@${line} integer | ${runs}`,
        source,
      );
    }
  }
  const record = (n: SerializableRuntimeValue): Globals => ({
    incoming: { kind: "object", properties: [{ name: "n", value: n }] },
  });
  assert.equal(
    await answered(
      'let src = [[{n: 1}]]\nlet dest = src.removeFirst()\ndest.add(incoming otherwise {n: 2})\nsay "${dest.length}"\nexit\n',
      [record(2), record("x")],
      true,
    ),
    `warning TSV041@3 incoming | checks typeCheck@3 {n: integer} | ${runs}`,
  );
});
