import assert from "node:assert/strict";
import test from "node:test";
import type { InstructionPlan } from "../../../src/plan/model.js";
import type { InterpreterEvent } from "../../../src/runtime/events.js";
import type { RuntimeScriptStorageEntrySnapshot } from "../../../src/runtime/host-data/script-storage.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playGenerated } from "../../helpers/generated-play/generated-play.js";
import { MODES, inMode, publishedRoute } from "../../helpers/type-core-oracles.js";

// A list's `remove`, `removeAt`, `removeFirst` and `removeLast` on the candidate route (#3706), and a dict's `remove`
// (#4321): each row's answer as V30 and ADR 0021 state it, written before any compiler ran. A store's check reads the
// store's own value, beside a removal or a `clear()` inside it, and the store lands after them (`isOwnStore`, V30 §5).

const GLOBALS = ["hostValue", "hostFlag", "hostOther"];

/** A play's host globals and stored values. */
interface Input {
  readonly globals?: Readonly<Record<string, SerializableRuntimeValue>>;
  readonly stored?: readonly RuntimeScriptStorageEntrySnapshot[];
}
/** A run's end: what it said, then the code it stopped with, if it failed. */
type End = readonly string[];
type Answer =
  | { readonly runs: readonly { readonly input: Input; readonly end: End }[] }
  /** The route's compile errors, exactly, by code. */
  | { readonly errors: readonly string[] }
  /**
   * V30 §13's answer in either of its forms at `line`: the compile error there, or a plan whose run fails there with
   * the runtime's code (TSV041 and TSR058, with no input, unless the row names others).
   */
  | {
      readonly either: {
        readonly line: number;
        readonly error?: string;
        readonly failure?: string;
        readonly input?: Input;
      };
    };

const list = (...items: SerializableRuntimeValue[]): SerializableRuntimeValue => ({
  kind: "list",
  items,
});
const host = (hostValue: SerializableRuntimeValue, more: Input["globals"] = {}): Input => ({
  globals: { hostValue, ...more },
});
const NONE: Input = {};
const runs = (...pairs: (readonly [Input, End])[]): Answer => ({
  runs: pairs.map(([input, end]) => ({ input, end })),
});
/** A row of a value of another type read into `integer` by its last `let`, answered at that read. */
const atRead = (name: string, lines: string): Row =>
  row(name, lines, {
    either: { line: lines.split(" | ").findLastIndex((line) => line.startsWith("let ")) + 1 },
  });
/**
 * A row whose key, condition or operand on `line` is of a known wrong kind, through a method's result the route answers
 * as possible (#4615): TSV043 there, or a plan whose run stops there with `failure` (ruling 49609).
 */
const stops = (name: string, lines: string, line: number, failure: string, input = NONE): Row =>
  row(name, lines, { either: { line, error: "TSV043", failure, input } });
interface Row {
  readonly name: string;
  readonly source: string;
  readonly answer: Answer;
}
/** A row whose source is its lines joined by " | ". */
const row = (name: string, lines: string, answer: Answer): Row => ({
  name,
  source: `${lines.split(" | ").join("\n")}\nexit\n`,
  answer,
});

const ROWS: readonly Row[] = [
  // the results V30 §16 gives, as a value and as a statement, in operand order (V30 §5)
  row(
    "removals as statements",
    'let xs = [1, 2, 3, 4] | xs.removeAt(1) | xs.removeFirst() | xs.removeLast() | say "${xs.join()}"',
    runs([NONE, ["3"]]),
  ),
  row(
    "remove gives null and takes the first equal element",
    'let xs = [1, 2, 1] | let r = xs.remove(1) | say "${r == null} ${xs.join()}"',
    runs([NONE, ["true 2, 1"]]),
  ),
  row(
    "an operand read before a later removal",
    'let x = [7, 8] | let y = x + [x.removeFirst()] | say "${y.join()}"',
    runs([NONE, ["7, 8, 7"]]),
  ),
  // a store's check is the removed element's, not the receiver's: at an element of a written list, by a loaded position
  // or key
  row(
    "a host list's removed element into a list[integer] element",
    'let xs = hostValue | let ys: list[integer] = [0] | ys[0] = xs.removeFirst() | say "${ys[0]}"',
    runs([host(list(5)), ["5"]], [host(list("a")), ["TSR058"]]),
  ),
  row(
    "a written `list`'s removed element into a list[integer] element",
    'let xs: list = hostValue | let ys: list[integer] = [0] | ys[0] = xs.removeLast() | say "${ys[0]}"',
    runs([host(list(5)), ["5"]], [host(list("a")), ["TSR058"]]),
  ),
  row(
    "a removeAt whose position is loaded",
    'let xs = [1, 2] | let v = xs.removeAt(load("i", default: 0)) | say "${v}"',
    runs([NONE, ["1"]], [{ stored: [{ key: "i", value: 1 }] }, ["2"]]),
  ),
  row(
    "a dict's remove of a loaded key",
    'let d = dict{ a: 1, b: 2 } | let v = d.remove(load("k", default: "a")) | say "${v} ${d.length}"',
    runs([NONE, ["1 1"]], [{ stored: [{ key: "k", value: "b" }] }, ["2 1"]]),
  ),
  // a `clear()` inside a stored value: the store is checked as the value beside it, a valid run completes and an outside
  // value is checked
  row(
    "a clear() beside a host value into a list[integer] element",
    'let xs = [1] | let ys: list[integer] = [0] | ys[0] = [hostValue, xs.clear()][0] | say "${ys[0]} ${xs.length}"',
    runs([host(5), ["5 0"]], [host("a"), ["TSR058"]]),
  ),
  row(
    "a host set's clear() beside a host value into a list[integer] element",
    'let xs = hostOther | let ys: list[integer] = [0] | ys[0] = [hostValue, xs.clear()][0] | say "${ys[0]}"',
    runs(
      [host(5, { hostOther: { kind: "set", items: [1] } }), ["5"]],
      [host("a", { hostOther: { kind: "set", items: [1] } }), ["TSR058"]],
    ),
  ),
  // positions (V30 §12, §16): a known negative one is TSV045, a `number` TSV043 alone; any other the runtime's
  row("a negative position", "let xs = [1, 2] | xs.removeAt(-1)", { errors: ["TSV045"] }),
  row("a held negative position", "let i = -1 | let xs = [1, 2] | xs.removeAt(i)", {
    errors: ["TSV045"],
  }),
  row("a negative number position", "let xs = [1, 2] | xs.removeAt(-1.5)", { errors: ["TSV043"] }),
  row(
    "a host position, checked at the call",
    'let xs = [1, 2] | let v = xs.removeAt(hostValue) | say "${v}"',
    runs([host(1), ["2"]], [host(2.5), ["TSR024"]], [host(-1), ["TSV045"]], [host(5), ["TSR025"]]),
  ),
  row(
    "a host list's removed element into a written integer",
    'let xs = hostValue | let n: integer = xs.removeFirst() | say "${n}"',
    runs([host(list(1)), ["1"]], [host(list("a")), ["TSR058"]], [host(list()), ["TSR018"]]),
  ),
  // a removal keeps no proof that the list is not empty, also on one branch
  row(
    "a selection after a removal",
    'let xs = [1] | xs.removeFirst() | say "${xs.first}"',
    runs([NONE, ["TSR018"]]),
  ),
  row(
    "a selection after a removal on one branch",
    'let xs = [1] | if hostFlag { |   xs.removeFirst() | } | say "${xs.first}"',
    runs([{ globals: { hostFlag: true } }, ["TSR018"]], [{ globals: { hostFlag: false } }, ["1"]]),
  ),
  // a dict's remove (V30 §40)
  row(
    "a dict's remove",
    'let d = dict{ a: 1, b: 2 } | let v = d.remove("a") | say "${v} ${d.length}" | d.remove("z")',
    runs([NONE, ["1 1", "TSR061"]]),
  ),
  // a host key's removal keeps the dict's value type and its other entries (V30 §40)
  row(
    "a store after a host key's removal",
    'let d = dict{ a: "x" } | d.remove(hostValue) | d["a"] = 5',
    { errors: ["TSV041"] },
  ),
  row(
    "a dict's remove of a host key, and the values after it",
    'let d = dict{ a: 1, b: 2 } | d.remove(hostValue) | let n: integer = d.values[0] | say "${n}"',
    runs([host("a"), ["2"]], [host("b"), ["1"]], [host("z"), ["TSR061"]], [host(5), ["TSR062"]]),
  ),
  row(
    "a read of a store after a host key's removal",
    'let d: dict = dict{} | d["a"] = 1 | d.remove(hostValue) | d["a"] = "x" | let n: integer = d["a"] | say "${n}"',
    { either: { line: 5, input: host("a") } },
  ),
  // a key, condition or operand of a known wrong kind, from a removal's or a default's value
  stops(
    "a removal's value as a key",
    'let d = dict{ a: 1 } | let e = dict{ x: 1 } | e.remove(d.remove("a"))',
    3,
    "TSR062",
  ),
  stops(
    "a held removal's value as a key",
    'let d = dict{ a: 1 } | let v = d.remove("a") | let e = dict{ x: 1 } | e.remove(v)',
    4,
    "TSR062",
  ),
  stops(
    "a default's value as a key",
    'let e = dict{ x: 1 } | e.remove(e.get("x", default: 0))',
    2,
    "TSR062",
  ),
  stops(
    "a removeAt's value as a key",
    "let xs = [1] | let e = dict{ x: 1 } | e.remove(xs.removeAt(0))",
    3,
    "TSR062",
  ),
  stops(
    "a removeFirst's value as a key",
    "let xs = [1] | let e = dict{ x: 1 } | e.remove(xs.removeFirst())",
    3,
    "TSR062",
  ),
  stops(
    "a held host key's removal as a key",
    "let d = dict{ a: 1 } | let e = dict{ x: 1 } | let v = d.remove(hostValue) | e.remove(v)",
    4,
    "TSR062",
    host("a"),
  ),
  stops(
    "a host dict's removal as a key",
    'let d: dict[string, integer] = hostValue | let e = dict{ x: 1 } | e.remove(d.remove("a"))',
    3,
    "TSR062",
    host({ kind: "dict", entries: [{ key: "a", value: 1 }] }),
  ),
  stops(
    "a host key's removal as a key",
    "let d = dict{ a: 1 } | let e = dict{ x: 1 } | e.remove(d.remove(hostValue))",
    3,
    "TSR062",
    host("a"),
  ),
  stops(
    "a host key's removal as a condition",
    'let d = dict{ a: 1 } | if d.remove(hostValue) { |   say "yes" | }',
    2,
    "TSR026",
    host("a"),
  ),
  stops(
    "a host key's removal as a literal's key",
    'let d = dict{ a: 1 } | let e = dict{ [d.remove(hostValue)]: 1 } | say "${e.length}"',
    2,
    "TSR062",
    host("a"),
  ),
  stops(
    "a host key's text removal times a number",
    'let d = dict{ a: "x" } | let n = d.remove(hostValue) * 2',
    2,
    "TSR027",
    host("a"),
  ),
  // a store whose value clears or removes from the place it stores into lands after them (V30 §5): the read gets the
  // stored `null` or 2.5, for each store form, beside a removal and a `clear()`
  atRead(
    "a whole store beside a removal of itself",
    'let xs = [1, 2, 3] | xs = [xs.removeFirst(), 2.5] | let n: integer = xs[1] | say "${n}"',
  ),
  atRead(
    "a whole store beside a clear() of itself",
    'let xs: list[integer?] = [1, 2, 3] | xs = [xs.clear(), null] | let n: integer = xs[1] | say "${n}"',
  ),
  atRead(
    "a whole store beside a clear() of itself, in a loop",
    'let xs = [1, 2, 3] | repeat 1 { |   xs = [xs.clear(), null] | } | let n: integer = xs[1] | say "${n}"',
  ),
  atRead(
    "an element store beside a removal of its list",
    'let xs = [1, 2, 3] | xs[0] = [xs.removeLast(), null][1] | let n: integer = xs[0] | say "${n}"',
  ),
  atRead(
    "a property store beside a removal of itself",
    'let o = { xs: [1, 2, 3] } | o.xs = [o.xs.removeAt(0), null] | let n: integer = o.xs[1] | say "${n}"',
  ),
  atRead(
    "a property store beside a clear() of itself",
    'let o = { xs: [1, 2, 3] } | o.xs = [o.xs.clear(), 2.5] | let n: integer = o.xs[1] | say "${n}"',
  ),
  atRead(
    "a store of the object beside a removal of its property",
    'let o = { xs: [1, 2, 3] } | o = { xs: [o.xs.removeFirst(), null] } | let n: integer = o.xs[1] | say "${n}"',
  ),
  atRead(
    "a dict store beside its remove",
    'let d = dict{ a: 1, b: 2 } | d = dict{ x: d.remove("a"), y: null } | let n: integer = d["y"] | say "${n}"',
  ),
  atRead(
    "a dict store beside its clear()",
    'let d: dict[string, integer?] = dict{ a: 1, b: 2 } | d = dict{ x: d.clear(), y: null } | let n: integer = d["y"] | say "${n}"',
  ),
  atRead(
    "a dict entry store beside its remove",
    'let d = dict{ a: 1, b: 2 } | d["b"] = [d.remove("a"), 2.5][1] | let n: integer = d["b"] | say "${n}"',
  ),
  atRead(
    "a dict entry store beside its clear()",
    'let d: dict[string, integer?] = dict{ a: 1, b: 2 } | d["b"] = [d.clear(), null][1] | let n: integer = d["b"] | say "${n}"',
  ),
  atRead(
    "a dict entry store beside its clear(), the dict read whole",
    'let d = dict{ a: 1, b: 2 } | d["b"] = [d.clear(), 2.5][1] | let e: dict[string, integer] = d | say "${e["b"]}"',
  ),
  atRead(
    "a compound store beside a removal of itself",
    'let xs = [1, 2, 3] | xs += [xs.remove(1), null] | let n: integer = xs[4] | say "${n}"',
  ),
  atRead(
    "a compound store beside a clear() of itself",
    'let xs = [1, 2, 3] | xs += [xs.clear(), null] | let n: integer = xs[4] | say "${n}"',
  ),
];

/** A play of the generated code: what it said, then its one failure's code (with its line, `@3`, where `lines` asks). */
async function played(plan: InstructionPlan, input: Input, lines = false): Promise<End | string> {
  const events: InterpreterEvent[] = [];
  const { ended } = await playGenerated({
    plan,
    fresh: {
      seed: 7,
      globals: { hostValue: null, hostFlag: true, hostOther: null, ...input.globals },
      scriptStorage: input.stored ?? [],
    },
    play: "first",
    events,
  });
  const said = events.flatMap((event) => (event.kind === "say" ? [event.text] : []));
  const faults = events.flatMap((event) =>
    event.kind !== "runtimeFailure"
      ? []
      : [lines ? `${event.code}@${event.span.start.line + 1}` : event.code],
  );
  if (ended === "halted" && faults.length === 0) return said;
  if (ended === "failed" && faults.length === 1) return [...said, faults[0]!];
  return `ended ${ended}, failed ${faults.join(" ")}`;
}

/** What the route answered a row: the answer's form, or what went otherwise. */
type Answered =
  | Answer
  | { readonly runs: readonly { readonly input: Input; readonly end: End | string }[] }
  | string;

/** The route's answer to a row, alike in the four modes, its plan played as the row's runs say. */
async function answered(source: string, expected: Answer): Promise<Answered> {
  const files = [{ path: "main.tease", source }];
  const each = MODES.map((mode) => inMode(mode, () => publishedRoute(files, GLOBALS)));
  if (each.some((one) => one.text !== each[0]!.text)) return "the four modes publish apart";
  const { plan, diagnostics, outside } = each[0]!;
  const errors = diagnostics.filter((d) => d.severity === "error").map((d) => d.code);
  if (plan === "outside") return `refused: ${outside}`;
  if ("either" in expected) {
    const { line: at, error = "TSV041", failure = "TSR058", input = NONE } = expected.either;
    if (plan === null) {
      const sited = diagnostics
        .filter((d) => d.severity === "error")
        .map((d) => `${d.code}@${d.span.start.line + 1}`);
      return sited.join() === `${error}@${at}` ? expected : { errors: sited };
    }
    const end = await played(plan, input, true);
    return JSON.stringify(end) === JSON.stringify([`${failure}@${at}`])
      ? expected
      : { runs: [{ input, end }] };
  }
  if (plan === null) return { errors };
  if (!("runs" in expected)) return "a plan";
  const ended = [];
  for (const { input } of expected.runs) ended.push({ input, end: await played(plan, input) });
  return { runs: ended };
}

test("each row of a removal, and of a clear() beside a store, as V30 states it", async () => {
  for (const { name, source, answer } of ROWS)
    assert.deepEqual(await answered(source, answer), answer, name);
});
