import assert from "node:assert/strict";
import test from "node:test";

import type { ProjectDiagnostic } from "../../../src/compiler.js";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { spanIn } from "../../helpers/type-core-answer-pairs.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// A dict's `keys` and `values` on the candidate route (#4502, #4582): V30 §40 gives every dict both, each a new list,
// `keys` of text and `values` of the dict's values as its stores leave them, as strict as the dict's. Each row states
// its answer before the route runs; the route answers alike in the four modes, and each plan plays alike on both
// engines.

/** What a row gives: a plan and what its run says or where it fails, or a compile error at a span. */
type Expect =
  | { readonly said: readonly string[] }
  | { readonly fails: string; readonly at: string; readonly said?: readonly string[] }
  | { readonly error: string; readonly at: string };

interface Row {
  readonly source: string;
  /** The route's answer: V30's, or where its comment names an issue, that issue's. */
  readonly expect: Expect;
  readonly globals?: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly storage?: readonly { readonly key: string; readonly value: SerializableRuntimeValue }[];
  /** A read the route gives no diagnostic at: a dict's list is a list whatever value fills the dict. */
  readonly quiet?: string;
}

const dict = (entries: Record<string, SerializableRuntimeValue>): SerializableRuntimeValue => ({
  kind: "dict",
  entries: Object.entries(entries).map(([key, value]) => ({ key, value })),
});

const ROWS: Readonly<Record<string, Row>> = {
  // a literal, each a new list: a later store into either list leaves the dict as it was
  "a literal's values, its keys and a later store into each": {
    source:
      'let d = dict{ a: 1, bb: 2 }\nlet xs = d.values\nlet ks = d.keys\nxs[0] = 9\nks[1] = "z"\nsay d["a"]\nsay d.keys.last\nsay xs.first\nsay ks.last\nsay d.values.length',
    expect: { said: ["1", "bb", "9", "z", "2"] },
  },
  "a loop over a literal's values and its keys": {
    source:
      "let d: dict[string, integer] = dict{ a: 1, bb: 2 }\nlet total = 0\nfor v in d.values {\ntotal = total + v\n}\nfor k in d.keys {\nsay k.length\n}\nsay total",
    expect: { said: ["1", "2", "3"] },
  },
  "a nested value list is a copy (ADR 0014)": {
    source: 'let d = dict{ a: [1] }\nlet xs = d.values\nxs[0][0] = 5\nsay d["a"][0]\nsay xs[0][0]',
    expect: { said: ["1", "5"] },
  },
  // a written dict filled by outside data: checked where it enters, its lists read from the dict
  "a written dict filled by outside data": {
    source: "let d: dict[string, integer] = hostValue\nsay d.values.first + 1\nsay d.keys.first",
    expect: { said: ["4", "a"] },
    globals: { hostValue: dict({ a: 3 }) },
    quiet: "d.values.first",
  },
  "a written dict filled by outside data of another type stops where it enters": {
    source: "let d: dict[string, integer] = hostValue\nsay d.values.first",
    expect: { fails: "TSR058", at: "hostValue" },
    globals: { hostValue: dict({ a: "x" }) },
  },
  // an empty dict: no element to select
  "an empty dict's values and keys": {
    source: "let d: dict[string, integer] = dict{}\nsay d.values.length\nsay d.keys.first",
    expect: { said: ["0"], fails: "TSR018", at: "d.keys.first" },
  },
  // a bare dict's value at an integer place, from outside and from storage: checked there
  "a bare dict's value from outside data, stored into an integer": {
    source: "let w: dict = hostValue\nfor v in w.values {\nlet n: integer = v\nsay n\n}",
    expect: { fails: "TSR058", at: "integer = «v»" },
    globals: { hostValue: dict({ a: "x" }) },
  },
  "a bare dict's value from storage, stored into an integer": {
    source: 'let w: dict = load("k", default: dict{})\nlet n: integer = w.values.first\nsay n',
    expect: { fails: "TSR058", at: "w.values.first" },
    storage: [{ key: "k", value: dict({ a: { kind: "list", items: [1] } }) }],
  },
  // the element types: text for keys, the dict's value type for values (V30 §40), each as strict as the dict's own
  // (V30 §12 and V30 §16)
  "a key into an integer": {
    source: "let d = dict{ a: 1 }\nlet n: integer = d.keys.first",
    expect: { error: "TSV041", at: "d.keys.first" },
  },
  "a whole number into a list of keys": {
    source: "let d = dict{ a: 1 }\nlet ks = d.keys\nks[0] = 5",
    expect: { error: "TSV041", at: "5" },
  },
  // (the list copies the values, not their strictness: V30 §12, #4262)
  "a number into a list of a dict[string, integer]'s values": {
    source: "let d: dict[string, integer] = dict{ a: 1 }\nlet xs = d.values\nxs[0] = 1.5",
    expect: { said: [] },
  },
  // (planned with its warning, the values read as the run reaches them: #4398, #5691)
  "a tested outside dict's values": {
    source: "if hostValue is dict[string, integer] {\nsay hostValue.values.first\n}",
    expect: { said: ["4"] },
    globals: { hostValue: dict({ a: 4 }) },
  },
  // filled entry by entry (#4582): the values as the entry stores leave them, read whole, by an element, of a result
  "a dict filled from empty": {
    source:
      'let d = dict{}\nd["a"] = 1\nd["b"] = 2\nlet ys: list[integer] = d.values\nsay d.values.first\nsay ys.length',
    expect: { said: ["1", "2"] },
  },
  "a call's result filled entry by entry": {
    source: 'function g {\nlet e = dict{}\ne["a"] = 1\nreturn e\n}\nsay g().values.first',
    expect: { said: ["1"] },
  },
  // widened by an entry store: caught where the read by key is, whole, by index, and through a holder, a copied
  // holder, a list element, a loop variable, another entry and a result: a warning and a check, as `d[key]` gets. The
  // late TSR058 is the fallback while #4583's compile-time diagnostic is deferred, not a V30 requirement
  "the whole values after a store widens an entry": {
    source: 'let d = dict{ a: 1 }\nd["b"] = 2.5\nlet ys: list[integer] = d.values\nsay ys.first',
    expect: { fails: "TSR058", at: "d.values" },
  },
  "an element of the values by index after a store widens a new key": {
    source: 'let d = dict{ a: 1 }\nd["b"] = 2.5\nlet n: integer = d.values[1]\nsay n',
    expect: { fails: "TSR058", at: "d.values[1]" },
  },
  // the control by key: a copy of `d[key]` takes its key's entry where a store stands at the dict's element
  "a list read by key after a store into its entry": {
    source: 'let d = dict{ a: [1] }\nd["a"] = [2.5]\nlet ns: list[integer] = d["a"]\nsay ns.first',
    expect: { fails: "TSR058", at: 'list[integer] = «d["a"]»' },
  },
  "a list in the values after a store into an entry of a holder's dict": {
    source:
      'let o = { d: dict{ a: [1] } }\no.d["a"] = [2.5]\nlet zs: list[integer] = o.d.values.first',
    expect: { fails: "TSR058", at: "o.d.values.first" },
  },
  "a list in the values of a copied holder's dict after a store into it": {
    source:
      'let h = { d: dict{ a: [1] } }\nlet g = h\ng.d["a"] = [2.5]\nlet zs: list[integer] = g.d.values.first',
    expect: { fails: "TSR058", at: "g.d.values.first" },
  },
  "a list in the values of a list's dict after a store into it": {
    source:
      'let L = [dict{ a: [1] }]\nL[0]["a"] = [2.5]\nlet zs: list[integer] = L[0].values.first',
    expect: { fails: "TSR058", at: "L[0].values.first" },
  },
  "a list in the values of a loop variable's dict after a store into it": {
    source:
      'let L = [dict{ a: [1] }]\nfor e in L {\ne["a"] = [2.5]\nlet zs: list[integer] = e.values.first\n}',
    expect: { fails: "TSR058", at: "e.values.first" },
  },
  "a list the values bring into another entry": {
    source:
      'let d = dict{ a: [1] }\nd["a"] = [2.5]\nd["b"] = d.values.first\nlet zs: list[integer] = d.values.last',
    expect: { fails: "TSR058", at: "d.values.last" },
  },
  "a call's result widened by an entry store": {
    source:
      'function g {\nlet e = dict{ a: 1 }\ne["a"] = 2.5\nreturn e\n}\nlet n: integer = g().values.first',
    expect: { fails: "TSR058", at: "g().values.first" },
  },
  // a literal's values hold one type (V30 §40), here its known value's, as outside data settles none: `values` loses
  // the cell, so #4461 checks it as the literal is built: the literal's values are whole numbers, as `dict{…}["b"]` is
  // checked
  "a literal's value from outside data of another type": {
    source: 'let out = dict{ a: 1, b: hostValue }.values[1]\nsay "AFTER"',
    expect: { fails: "TSR058", at: "hostValue" },
    globals: { hostValue: "text" },
  },
  "a store into a copy leaves the dict as it was": {
    source:
      'let d = dict{ a: 1 }\nlet e = d\ne["a"] = 2.5\nlet ys: list[integer] = d.values\nsay ys.length',
    expect: { said: ["1"] },
  },
};

const filesOf = (source: string) => [{ path: "main.tease", source }];
const at = (source: string, text: string): readonly [number, number] => {
  const { start, end } = spanIn(source, text);
  return [start, end];
};
const errors = (diagnostics: readonly ProjectDiagnostic[]) =>
  diagnostics.filter((d) => d.severity === "error");

/** A play of the generated code: what it said, and its one failure where it fails. */
async function played(plan: InstructionPlan, row: Row) {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: { seed: 7, globals: row.globals ?? {}, scriptStorage: row.storage ?? [] },
    play: "first",
    events,
  });
  const faults = events.flatMap((e) => (e.kind === "runtimeFailure" ? [e] : []));
  const said = events.flatMap((e) => (e.kind === "say" ? [e.text] : []));
  if (faults.length > 0) {
    assert.equal(faults.length, 1);
    assert.equal(ended, "failed");
    return {
      said,
      fails: faults[0]!.code,
      at: [faults[0]!.span.start.offset, faults[0]!.span.end.offset],
    };
  }
  assert.equal(ended, "halted");
  return { said };
}

async function check(
  name: string,
  source: string,
  row: Row,
  expect: Expect,
  result: {
    plan: InstructionPlan | null | "outside";
    diagnostics?: readonly ProjectDiagnostic[];
    outside?: string;
    at?: { start: number; end: number };
  },
) {
  assert.notEqual(result.plan, "outside", `${name}: ${result.outside}`);
  if ("error" in expect) {
    assert.equal(result.plan, null, name);
    assert.ok(
      errors(result.diagnostics ?? []).some(
        (d) =>
          d.code === expect.error &&
          d.span.start.offset === at(source, expect.at)[0] &&
          d.span.end.offset === at(source, expect.at)[1],
      ),
      `${name}: ${JSON.stringify(errors(result.diagnostics ?? []))}`,
    );
    return;
  }
  assert.ok(result.plan !== null && result.plan !== "outside", name);
  const run = await played(result.plan, row);
  assert.deepEqual(
    run,
    "fails" in expect
      ? { said: expect.said ?? [], fails: expect.fails, at: at(source, expect.at) }
      : { said: expect.said },
    name,
  );
}

test("a dict's keys and values plan as V30 §40 gives them", async () => {
  for (const [name, row] of Object.entries(ROWS)) {
    const source = `${row.source}\nexit\n`;
    const globals = Object.keys(row.globals ?? {});
    const each = MODES.map((mode) => inMode(mode, () => publishedRoute(filesOf(source), globals)));
    assert.ok(
      each.every((one) => one.text === each[0]!.text),
      `the four modes publish apart: ${name}`,
    );
    await check(`route: ${name}`, source, row, row.expect, each[0]!);
    if (row.quiet !== undefined) {
      const [start, end] = at(source, row.quiet);
      assert.deepEqual(
        (each[0]!.diagnostics ?? []).filter(
          (d) => d.span.start.offset === start && d.span.end.offset === end,
        ),
        [],
        name,
      );
    }
  }
});
