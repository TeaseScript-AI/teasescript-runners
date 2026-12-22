import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import { loadPlay, playTrace } from "../helpers/expected-play/trace.js";
import { checkNamesAgainstPlan } from "../helpers/plan-names-check.js";
import { moduleBindings } from "./bindings.js";
import {
  closing,
  Compared,
  declaredCases,
  type Expected,
  fault,
  says,
  stack,
  type Stores,
  wrongLines,
} from "./played.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Method calls in main.tease's root region (`callStep` in `expression-steps.ts`): each shape the stage writes, played on
// generated code with what V30 gives it; the methods' own rules are the runtime's (`tests/runtime/entries/methods.test.ts`,
// `changing-methods.test.ts`).

const HOST = { globals: ["h", "g"], builtins: ["hostThing"] };

/** A host list of `items`. */
function list(...items: SerializableRuntimeValue[]): SerializableRuntimeValue {
  return { kind: "list", items };
}

/** Lines a play may give one of, where an open issue settles which. */
interface OneOf {
  readonly oneOf: readonly (readonly Expected[])[];
}

/** A play: the host's `h` and `g`, its lines (or the ones it may give), and the stores it states at its end. */
type Case = readonly [
  h: SerializableRuntimeValue,
  g: SerializableRuntimeValue,
  lines: readonly Expected[] | OneOf,
  stores?: Stores,
];

/** A fault at a method's call, the call with its arguments (`use`). */
const atCall = (code: string, call: string, message?: string) =>
  fault(code, "use", call, message === undefined ? {} : { message });

/** The family, by group: each source, to which the test appends `exit`, with its plays. */
const FAMILY: readonly (readonly [group: string, body: string, ...cases: Case[]])[] = [
  // A method that only reads, of a host value, a list literal, a call's result and a range, chained (V30 §8, §16, §6).
  [
    "reads",
    "say h.trim().uppercase(), instant",
    [" ab ", 1, [...says("AB"), closing()]],
    [3, 1, [atCall("TSR016", "h.trim()")]],
  ],
  [
    "reads",
    "say h.contains(g), instant\nsay h.take(1), instant",
    [list(1, 2), 2, [...says("true", "[1]"), closing()]],
  ],
  [
    "reads",
    "say [3, h].toSet().contains(3), instant\nsay (1..3).toList(), instant",
    [3, 1, [...says("true", "[1, 2]"), closing()]],
  ],
  // A `get`'s `default:`, evaluated only when the call needs it; a non-whole index of unknown type still gives the
  // default (V30 §16, Reading an element with a default).
  [
    "defaults",
    "say h.get(g, default: 0), instant",
    [list(5, 6), 1, [...says("6"), closing()]],
    [list(5), 4, [...says("0"), closing()]],
    [list(5), "x", [...says("0"), closing()]],
  ],
  // Changing methods of a variable alone: a top-level variable (with `add`'s element check), a global, a local and a
  // loop variable (V30 §16).
  [
    "changes",
    "let v = [1, 2]\nv.add(h)\nsay v.removeAt(0), instant\nsay v, instant",
    [3, 1, [...says("1", "[2, 3]"), closing()]],
    ["x", 1, [fault("TSR058", "store", "v.add(«h»)")]],
  ],
  [
    "changes",
    "global gv = [1]\ngv.add(h)\ngv.removeLast()\nsay gv, instant",
    [2, 1, [...says("[1]"), closing()], { globals: { h: 2, g: 1, gv: list(1) } }],
  ],
  [
    "changes",
    "if h > 0 {\n  let w = [h]\n  w.add(2)\n  say w.removeFirst(), instant\n}\nfor x in [[1], [2]] {\n  x.add(h)\n  say x, instant\n}",
    [4, 1, [...says("4", "[1, 4]", "[2, 4]"), closing()]],
  ],
  // `remove(value)` removes the first equal element (V30 §16).
  [
    "changes",
    "let r = [1, 2, 1]\nr.remove(h)\nsay r, instant",
    [1, 1, [...says("[2, 1]"), closing()]],
  ],
  // Changing methods of a receiver generated code selects: a top-level variable's path of both step kinds, a local's
  // index step, and a value alone.
  [
    "selects",
    "let o = { l: [[1], [2]] }\no.l[g].add(h)\nsay o, instant",
    [3, 1, [...says("{ l: [[1], [2, 3]] }"), closing()]],
  ],
  [
    "selects",
    "if h > 0 {\n  let w = [[1], [2]]\n  w[0].add(h)\n  say w, instant\n}",
    [4, 1, [...says("[[1, 4], [2]]"), closing()]],
  ],
  ["selects", "say [h, 2].removeFirst(), instant", [5, 1, [...says("5"), closing()]]],
  // A path through a list to a message handle's text, which has no such method, and to a speaker's list property.
  [
    "selects",
    'let m = say "x", instant\nlet a = [h, m]\na[1].text.remove()',
    [0, 1, [...says("x"), atCall("TSR016", "a[1].text.remove()")]],
  ],
  [
    "selects",
    "speaker dom {\n  tags: [1]\n}\nlet a = [dom]\na[0].tags.add(h)\nsay dom.tags, instant",
    [2, 1, [...says("[1, 2]"), closing()], { speakers: { dom: { tags: list(1, 2) } } }],
  ],
  // A local's index step in an author function's region, and a failure that names the receiver.
  [
    "selects",
    "function f(n) {\n  let w = [[1], [2]]\n  w[0].add(n)\n  say w, instant\n  w[1].removeAt(n)\n}\nf(h)",
    [0, 1, [...says("[[1, 0], [2]]"), closing()]],
    [5, 1, [...says("[[1, 5], [2]]"), atCall("TSR025", "w[1].removeAt(n)"), stack(["f", "f(h)"])]],
  ],
  // A receiver the plan prepares, since an argument says a message: read through its handle, also extended past a key,
  // and failures naming it. A missing method fails at its path; whether its argument's `say "f"` runs first is #3792's,
  // so the play may give either, its fault and failed ending the same.
  [
    "prepared",
    'say h.removeAt((say "f", instant).text.length - 1), instant',
    [list(5, 6), 1, [...says("f", "5"), closing()]],
    [
      0,
      1,
      {
        oneOf: [
          [fault("TSR016", "call", "h.removeAt")],
          [...says("f"), fault("TSR016", "call", "h.removeAt")],
        ],
      },
    ],
  ],
  [
    "prepared",
    'say [{ x: [1] }][(say "a", instant).text.length - 1].x.removeAt((say "b", instant).text.length - 1 + h), instant',
    [0, 1, [...says("a", "b", "1"), closing()]],
    [
      5,
      1,
      [
        ...says("a", "b"),
        atCall(
          "TSR025",
          '[{ x: [1] }][(say "a", instant).text.length - 1].x.removeAt((say "b", instant).text.length - 1 + h)',
        ),
      ],
    ],
  ],
  // A receiver prepared in an `and`'s right operand, which runs only when the left is true (V30 §5).
  [
    "prepared",
    'say h > 0 and [1].contains((say "x", instant).text), instant',
    [0, 1, [...says("false"), closing()]],
    [1, 1, [...says("x", "false"), closing()]],
  ],
  // An extension that reaches a speaker's property through a list.
  [
    "prepared",
    'speaker dom {\n  title: "Hi"\n}\nsay [dom][(say "a", instant).text.length - 1].title.contains((say "H", instant).text), instant',
    [0, 1, [...says("a", "H", "true"), closing()]],
  ],
  // Failures at the call: a position out of range.
  [
    "fails",
    "let v = [h]\nsay v.removeAt(g), instant",
    [1, 0, [...says("1"), closing()]],
    [1, 5, [atCall("TSR025", "v.removeAt(g)")]],
  ],
  // V30 §16: `removeLast()` on an empty list is an error (TSR018); V30 §40: so is a dict's `remove` of a missing key
  // (TSR061).
  [
    "fails",
    "let e = [h]\ne.clear()\nsay e.removeLast(), instant",
    [1, 1, [atCall("TSR018", "e.removeLast()")]],
  ],
  [
    "fails",
    'let d = dict{ "a": 1 }\nd.remove(h)\nsay d, instant',
    ["a", 1, [...says("dict{}"), closing()]], // RECORDED: #3951, 2
    ["b", 1, [atCall("TSR061", "d.remove(h)")]],
  ],
  // A handle method of a value that is no timer handle.
  ["fails", "h.pause()", [list(1), 1, [atCall("TSR016", "h.pause()")]]],
  // A selected receiver's index step fails at its access, its index's own check at the index.
  [
    "fails",
    "h[g].add(1)",
    [0, 1, [fault("TSR008", "read", "h[g]")]],
    [list(1), 4, [fault("TSR025", "key", "h[«g»]")]],
    [list(1), "a", [fault("TSR024", "key", "h[«g»]")]],
  ],
  // The receiver is used after the arguments, so a change an argument makes to it is seen; `+`'s left operand is read
  // when it is evaluated, and an index read evaluates its key first (V30 §5).
  [
    "order",
    "let v = [1, 2, 3]\nsay v.contains(v.removeLast()), instant\nsay v + [v.removeLast()], instant",
    [1, 1, [...says("false", "[1, 2, 2]"), closing()]],
  ],
  ["order", "let v = [5, 6, 1]\nsay v[v.removeLast()], instant", [1, 1, [...says("6"), closing()]]],
  // An argument and `==`'s and `!=`'s left operand are read when evaluated, before a later one changes them (V30 §5);
  // the host's function gives the JSON of the host values it was given, a list as `list` writes one.
  [
    "copies",
    "let v = [h, 2]\nsay hostThing(v, v.removeLast()), instant\nlet u = [1, 1]\nsay u == [u.removeLast()], instant\nsay u != [u.removeLast()], instant",
    [1, 1, [...says('[{"kind":"list","items":[1,2]},2]', "false", "false"), closing()]],
  ],
  // A say whose text changes a global: the text is built first, then shown; an interpolated list shows one of its
  // elements (V30 §16, Lists in text).
  [
    "say",
    'global gs = [1, 2]\nsay "${gs.removeLast()} ${gs}", instant',
    [1, 1, [...says("2 1"), closing()], { globals: { h: 1, g: 1, gs: list(1) } }],
  ],
];

test("each program of the methods family gives on generated code what its row states, and its names are the plan's", async (t) => {
  const counts: Record<string, number> = {};
  const wrong: string[] = [];
  const compared = new Compared(declaredCases<Case>(FAMILY, 2));
  for (const [group, body, ...cases] of FAMILY) {
    const source = `${body}\nexit`;
    const files = { "main.tease": source };
    const result = compileProject([{ path: "main.tease", source }], HOST);
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null || errors.length > 0) {
      wrong.push(`${source}: ${errors.map((error) => error.code).join(", ")}`);
      continue;
    }
    const plan = result.plan;
    const names = checkNamesAgainstPlan(plan);
    if (names.length > 0) wrong.push(`${source}: names ${names.join("; ")}`);
    if (moduleBindings(generateJavaScript(plan).module).most > NATIVE_BINDINGS)
      wrong.push(`${source}: native bindings`);
    const build = await loadPlay(plan, generateJavaScript(plan));
    for (const row of cases) {
      const [h, g, lines, stores] = row;
      const trace = playTrace({
        build,
        fresh: { seed: 7, globals: { h, g } },
        operations: [{ kind: "run" }],
        host: () => ({ hostThing: (call) => JSON.stringify(call.positional) }),
      });
      const messages = ("oneOf" in lines ? lines.oneOf : [lines]).map((each) =>
        wrongLines(trace, files, each, stores),
      );
      if (!messages.includes(null))
        wrong.push(`${source} (${JSON.stringify([h, g])}): ${messages.join("; or ")}`);
      compared.add(row);
      counts[group] = (counts[group] ?? 0) + 1;
    }
  }
  t.diagnostic(`plays by group: ${JSON.stringify(counts)}`);
  assert.deepEqual(wrong, []);
  // Each play of the family as declared was compared, once.
  assert.equal(compared.wrong(), null);
});
