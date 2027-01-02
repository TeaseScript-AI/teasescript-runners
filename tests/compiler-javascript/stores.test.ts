import assert from "node:assert/strict";
import baseTest from "node:test";
import { compileProject } from "../../src/compiler.js";
import { NATIVE_BINDINGS } from "../../src/compiler/javascript/expressions.js";
import { generateJavaScript } from "../../src/compiler/javascript/generate.js";
import type { GeneratedProgram } from "../../src/compiler/javascript/model.js";
import type { InstructionPlan } from "../../src/plan/model.js";
import type { SerializableRuntimeValue } from "../../src/values/value-shapes.js";
import {
  type Continuation,
  loadPlay,
  type PlayOperation,
  playTrace,
} from "../helpers/expected-play/trace.js";
import { moduleBindings } from "./bindings.js";
import {
  closing,
  Compared,
  declaredCases,
  type Expected,
  exit,
  fault,
  observedAfter,
  says,
  type Step,
  stack,
  waited,
  wrongLines,
} from "./played.js";
import { releasing } from "./releasing.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Stores into a property or an element through a prepared reference: each root (a top-level variable, a local, a loop
// variable, a global, a value) and each target (a property, an element) once, with property and index steps, a checked
// store and the two compound assignments. Each program states its lines (`played.ts`) as V30 §5 gives them, with the
// operand its fault's message names, and ends at the `exit` appended to it.

/** A host's object of `properties`. */
function object(
  properties: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue {
  return {
    kind: "object",
    properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
  };
}

/** A host's list of `items`. */
function hostList(...items: SerializableRuntimeValue[]): SerializableRuntimeValue {
  return { kind: "list", items };
}

/** A host's set of `items`. */
function hostSet(...items: SerializableRuntimeValue[]): SerializableRuntimeValue {
  return { kind: "set", items };
}

/** A host's dict of `entries`. */
function hostDict(
  entries: Readonly<Record<string, SerializableRuntimeValue>>,
): SerializableRuntimeValue {
  return { kind: "dict", entries: Object.entries(entries).map(([key, value]) => ({ key, value })) };
}

/** A fault, its message naming `named`, the operand as the source writes it. */
const failed = (code: string, step: Step, text: string, named?: string): Expected =>
  fault(code, step, text, named === undefined ? {} : { message: named });

/** A `wait 1 s` that ends at `deadlineMs`, the play stopped in `frames` (innermost last) where it is in a function. */
function waitIn(deadlineMs: number, ...frames: readonly (readonly [string, string])[]): Expected[] {
  const [request, ...completed] = waited(deadlineMs);
  return frames.length === 0 ? [request, ...completed] : [request, stack(...frames), ...completed];
}

/** The wait of `rhs()`, called at the program's start. */
const RHS = waitIn(1000, ["rhs", "rhs()"]);

/**
 * The reading time of a paced `say "x"` at 0 on a fresh session, 1500 + max(300, 30) ms by the platform's pacing
 * defaults (`docs/runtime/INTERACTIONS.md`, smart-autoplay session settings), and the observations up to its end
 * (`SERVED`).
 */
const PACED = [
  "request chatPacingGate deadlineMs=1800 skippable=true",
  "observe 1000",
  "observe 2000",
  "completed chatPacingGate completed deadlineMs=1800",
];

/**
 * A play: the host's `h` (its `g` is 1), and its lines. A play with a fault fails; one with no `exit` of its own halts at
 * the appended `exit`. One that stopped in a function and left it ends with the bare `stack`, the stack emptied; one whose
 * fault leaves a function on the stack ends with that stack.
 */
type Case = readonly [h: SerializableRuntimeValue, lines: readonly Expected[]];

/** A program of `main.tease` and its plays. */
type Row = readonly [source: string, ...cases: Case[]];

/** How a play continues at each stop: as it runs, saved and restored, or forked (`waitingSide`). */
type Way = "plain" | "restored" | "forked";
const CONTINUED: Readonly<Record<Way, Continuation | undefined>> = {
  plain: undefined,
  restored: { restoreAtStops: true },
  forked: { forkAtStops: true },
};

/** Each wait of a second reached served: three seconds observed in turn. */
const SERVED: readonly PlayOperation[] = [
  { kind: "run" },
  ...[1000, 2000, 3000].flatMap((nowMs): PlayOperation[] => [
    { kind: "observeTime", nowMs, reports: [] },
    { kind: "run" },
  ]),
];

/** The plays of `rows` on generated code, each played each of `ways`, that do not give their lines and ending whole. */
async function wrongOf(
  rows: readonly Row[],
  ways: readonly Way[],
  generate: (plan: InstructionPlan) => GeneratedProgram = releasing,
): Promise<string[]> {
  const wrong: string[] = [];
  // Each play is credited by its row and its input's continuation (that the play used them is #3936's).
  const compared = new Compared(
    declaredCases<Case>(rows, 1),
    ways.map((way) => JSON.stringify(CONTINUED[way] ?? null)),
  );
  for (const [source, ...cases] of rows) {
    const files = { "main.tease": `${source}\nexit` };
    const result = compileProject(
      Object.entries(files).map(([path, text]) => ({ path, source: text })),
      { globals: ["h", "g"] },
    );
    const errors = result.diagnostics.filter((diagnostic) => diagnostic.severity === "error");
    if (result.plan === null || errors.length > 0) {
      wrong.push(`${source}: ${errors.map((error) => error.code).join(", ")}`);
      continue;
    }
    const plan = result.plan;
    if (moduleBindings(generateJavaScript(plan).module).most > NATIVE_BINDINGS)
      wrong.push(`${source}: native bindings`);
    const build = await loadPlay(plan, generate(plan));
    for (const row of cases) {
      const [h, lines] = row;
      const kinds = new Set(lines.map((line) => (typeof line === "string" ? "line" : line.kind)));
      const ending = kinds.has("fault") ? "failed" : "halted";
      const last = lines.at(-1);
      const lastKind = typeof last === "object" ? last.kind : "line";
      const expected = observedAfter(
        [
          ...(kinds.has("fault") || kinds.has("exit") ? lines : [...lines, closing()]),
          ...(kinds.has("stack") && lastKind !== "stack" ? ["stack"] : []),
        ],
        SERVED,
      );
      for (const way of ways) {
        const continued = CONTINUED[way];
        const input = {
          build,
          fresh: { seed: 7, globals: { h, g: 1 } },
          operations: SERVED,
          ...(continued === undefined ? {} : { continued }),
        };
        const trace = playTrace(input);
        const lineWrong = wrongLines(trace, files, expected);
        if (lineWrong !== null || trace.ending !== ending)
          wrong.push(
            `${source} (${JSON.stringify(h)}, ${way}): ${trace.ending}, ${lineWrong ?? "lines met"}`,
          );
        compared.add(row, JSON.stringify(input.continued ?? null));
      }
    }
  }
  // Each play of `rows` as given was compared, once in each way.
  const missed = compared.wrong();
  if (missed !== null) wrong.push(missed);
  return wrong;
}

/** Programs of `main.tease`, each with its plays. */
const PROGRAMS: readonly Row[] = [
  // A top-level variable's elements: a checked store, then a `-=` at a key from the host, also out of range.
  [
    "let x: list[integer] = [1, 2]\nx[1] = h\nx[h] -= 1\nsay x, instant",
    [0, says("[0, 0]")],
    [5, [failed("TSR025", "key", "x[«h»]", "'x[h]'")]],
    ["s", [failed("TSR058", "store", "= «h»", "'x'")]],
  ],
  // A local's path, its property joined with `+=`.
  [
    "if h {\n  let y = { l: { m: [1] } }\n  y.l.m += [2]\n  say y.l, instant\n}",
    [true, says("{ m: [1, 2] }")],
  ],
  // A loop variable's path; a host's value whose step fails, then one whose target is no object, both before the value.
  [
    "for i in [h, { a: { b: { c: 1 } } }] {\n  i.a.b.c = h.d\n  say i.a, instant\n}",
    [
      object({ a: object({ b: object({ c: 2 }) }), d: 5 }),
      says("{ b: { c: 5 } }", "{ b: { c: 5 } }"),
    ],
    [3, [failed("TSR017", "read", "«i.a».b.c")]],
    [object({ a: object({ b: 3 }) }), [failed("TSR003", "target", "i.a.b.c", "'i.a.b'")]],
  ],
  // A global's path through a named step and an index step; seed 7 draws `random()`'s first position (recorded).
  [
    "global gg = { l: [{ a: 1 }, { a: 2 }] }\ngg.l.random().a = h\ngg.l[g].a -= 1\nsay gg.l, instant",
    [7, says("[{ a: 7 }, { a: 1 }]")],
  ],
  // A join whose right side runs an instruction that is no author call, its current value prepared before it.
  [
    'global gs = ["a"]\ngs += [(say h, instant).text]\nsay gs, instant',
    ["x", says("x", '["a", "x"]')],
  ],
  // A join's read of its target through the handle names the receiver: a missing property, a dict's missing key; a plain
  // read of the same path by its label.
  ["h.missing += 1", [object({ a: 1 }), [failed("TSR017", "read", "h.missing", "'h'")]]],
  ["say h.missing, instant", [object({ a: 1 }), [failed("TSR017", "read", "h.missing", "'h'")]]],
  [
    'let inventory = dict{ "a": 1 }\ninventory["fir"] += 1',
    [0, [failed("TSR061", "read", 'inventory["fir"]', 'inventory.contains("fir")')]],
  ],
  // A step's receiver that is no list or dict, and a dict's missing key, fail at the access; a key that is no dict key,
  // and a list's position out of range or no whole number, at the key.
  ["h[g].x = 2", [0, [failed("TSR008", "read", "h[g]", "'h'")]]],
  [
    'let d = dict{ "a": { x: 1 } }\nd[h].x = 2\nsay d, instant',
    ["a", says('dict{ "a": { x: 2 } }')],
    ["b", [failed("TSR061", "read", "d[h]", "d.contains(h)")]],
    [true, [failed("TSR062", "key", "d[«h»]")]],
  ],
  [
    "let x = [{ y: 1 }]\nx[h].y = 2",
    [5, [failed("TSR025", "key", "x[«h»]", "'x[h]'")]],
    [1.5, [failed("TSR024", "key", "x[«h»]", "'h'")]],
  ],
  // A read's handle the plan clears again (a loop's head, each round and after it), and one a skipped operand never
  // prepared.
  [
    'repeat [h][(say "", instant).text.length] {\n  say "in", instant\n}',
    [2, says("", "in", "in")],
  ],
  ['say [false][0] and [h][(say "", instant).text.length], instant', [true, says("false")]],
  // A join whose right side changes its current value in place adds to the value read before it, which copies a
  // prepared left operand first: a local, a parameter, a loop variable, a global, a file's variable, the spelled-out
  // form, and the change carried by a paced say, a lazy default, an `otherwise` and a method argument.
  [
    'function f {\n  let x = [1, 2]\n  x += [(say "x", instant).text.length + x.removeFirst()]\n  say x, instant\n}\nf()',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'function f(x) {\n  x += [(say "x", instant).text.length + x.removeFirst()]\n  say x, instant\n}\nf([1, 2])',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'for x in [[1, 2]] {\n  x += [(say "x", instant).text.length + x.removeFirst()]\n  say x, instant\n}',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'global x = [1, 2]\nx += [(say "x", instant).text.length + x.removeFirst()]\nsay x, instant',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'let x = [1, 2]\nx += [(say "x", instant).text.length + x.removeFirst()]\nsay x, instant',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'let x = [1, 2]\nx = x + [(say "x", instant).text.length + x.removeFirst()]\nsay x, instant',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'let x = [1, 2]\nx += [(say "x").text.length + x.removeFirst()]\nsay x, instant',
    [null, [...says("x"), ...PACED, ...says("[1, 2, 2]")]],
  ],
  [
    'let x = [1, 2]\nx += [(say "x", instant).text.length + x.get(5, default: x.removeFirst())]\nsay x, instant',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'let x = [1, 2]\nx += [(say "x", instant).text.length + (h otherwise x.removeFirst())]\nsay x, instant',
    [null, says("x", "[1, 2, 2]")],
  ],
  [
    'let x = [1, 2]\nx += [(say "x", instant).text.length + [5, 6].get(x.removeFirst(), default: 0)]\nsay x, instant',
    [null, says("x", "[1, 2, 7]")],
  ],
  // The same join through a path the plan extends from a prepared reference: a property, an index and a dict key.
  [
    'let gg = { n: [1, 2] }\ngg.n += [(say "x", instant).text.length + gg.n.removeFirst()]\nsay gg, instant',
    [null, says("x", "{ n: [1, 2, 2] }")],
  ],
  [
    'let gg = [[1, 2]]\ngg[0] += [(say "x", instant).text.length + gg[0].removeFirst()]\nsay gg, instant',
    [null, says("x", "[[1, 2, 2]]")],
  ],
  [
    'let gg = dict{ "a": [1, 2] }\ngg["a"] += [(say "x", instant).text.length + gg["a"].removeFirst()]\nsay gg, instant',
    [null, says("x", 'dict{ "a": [1, 2, 2] }')],
  ],
  // A value's path: a speaker in a list.
  ["speaker dom {}\n[dom][0].title = h\nsay dom.title, instant", ["T", says("T")]],
];

/**
 * Programs in an author function's region: a store and a join through a local's path, one failing by the receiver's
 * name; a store through a file's top-level variable before and after its `let`.
 */
const IN_FUNCTIONS: readonly Row[] = [
  [
    "function f(n) {\n  let w = { a: [1], o: h }\n  w.a[0] = n\n  w.a[0] += n\n  say w.a, instant\n  w.o.missing += 1\n}\nf(2)",
    [
      object({ a: 1 }),
      [...says("[4]"), failed("TSR017", "read", "w.o.missing", "'w.o'"), stack(["f", "f(2)"])],
    ],
    [object({ missing: 1 }), says("[4]")],
  ],
  [
    'function f(n) {\n  let d = dict{ "a": 1 }\n  d[h] += n\n  say d, instant\n}\nf(2)',
    ["a", says('dict{ "a": 3 }')],
    ["b", [failed("TSR061", "read", "d[h]", "d.contains(h)"), stack(["f", "f(2)"])]],
  ],
  [
    "function k {\n  t[0] = h\n}\nk()\nlet t = [1]\nsay t, instant",
    [5, [failed("TSR070", "read", "«t»[0]", "'t'"), stack(["k", "k()"])]],
  ],
  ["let t = [1]\nfunction k {\n  t[0] = h\n}\nk()\nsay t, instant", [5, says("[5]")]],
];

test("each program of stores through a prepared reference says what V30 §5 gives it, or fails at its step before its value", async () => {
  assert.deepEqual(await wrongOf(PROGRAMS, ["plain"]), []);
});

test("stores and joins through a prepared reference in a function's region say and fail as at the top level", async () => {
  assert.deepEqual(await wrongOf(IN_FUNCTIONS, ["plain"]), []);
});

/**
 * A handle into a global read after an author call that changes its path in place, which tells the handles: a prepared
 * receiver's, a store's, an extended reference's once and twice; and a function's local held across a call that waits.
 */
const HELD_ACROSS_CALLS: readonly Row[] = [
  [
    "function f {\n  wait 1 s\n  gg.l.removeFirst()\n  return 0\n}\nglobal gg = { l: [1] }\ngg.l.add(f())\nsay gg, instant",
    [null, [...waitIn(1000, ["f", "f()"]), ...says("{ l: [0] }")]],
  ],
  [
    "function f {\n  gg.l.removeFirst()\n  return 0\n}\nglobal gg = { l: [{ x: 1 }, { x: 2 }] }\ngg.l[f()].x = 2\nsay gg, instant",
    [null, says("{ l: [{ x: 2 }] }")],
  ],
  [
    'global gg = [[1]]\nfunction grow {\n  gg[0].removeFirst()\n  return 3\n}\ngg[(say "x", instant).text.length - 1].add(grow())\nsay gg, instant',
    [null, says("x", "[[3]]")],
  ],
  [
    'global gg = [[[1]]]\nfunction grow {\n  gg[0][0].removeFirst()\n  return 3\n}\ngg[(say "x", instant).text.length - 1][(say "y", instant).text.length - 1].add(grow())\nsay gg, instant',
    [null, says("x", "y", "[[[3]]]")],
  ],
  [
    "function idx {\n  wait 1 s\n  return h\n}\nfunction item {\n  let xs = [7]\n  return xs[idx()]\n}\nsay item(), instant",
    [0, [...waitIn(1000, ["item", "item()"], ["idx", "idx()"]), ...says("7")]],
    [
      3,
      [
        ...waitIn(1000, ["item", "item()"], ["idx", "idx()"]),
        failed("TSR025", "key", "idx()", "'xs'"),
        stack(["item", "item()"]),
      ],
    ],
  ],
];

/**
 * A reference to an item of a list held across a call that joins into that list: an object's property, a list's
 * element, a dict's value, a speaker's own property (joined into first through a `let` and a container that hold it), a
 * global.
 */
const HELD_ACROSS_JOINS: readonly Row[] = [
  [
    "global gg = { l: [[1]] }\nfunction grow {\n  gg.l += [[5]]\n  return 3\n}\ngg.l[0].add(grow())\nsay gg, instant",
    [null, says("{ l: [[1, 3], [5]] }")],
  ],
  [
    "global gg = [[[1]]]\nfunction grow {\n  gg[0] += [[5]]\n  return 3\n}\ngg[0][0].add(grow())\nsay gg, instant",
    [null, says("[[[1, 3], [5]]]")],
  ],
  [
    'global gg = dict{ "a": [[1]] }\nfunction grow {\n  gg["a"] += [[5]]\n  return 3\n}\ngg["a"][0].add(grow())\nsay gg, instant',
    [null, says('dict{ "a": [[1, 3], [5]] }')],
  ],
  [
    "speaker dom { l: [[1]] }\nfunction grow(s) {\n  s.l += [[5]]\n  return 3\n}\nfunction main(t) {\n  t.l[0].add(grow(t))\n}\nlet alias = dom\nalias.l += [[h]]\nlet box = { s: dom }\nbox.s.l += [[h]]\nmain(alias)\nsay dom.l, instant",
    [null, says("[[1, 3], [null], [null], [5]]")],
  ],
  [
    "global gg = [[1]]\nfunction grow {\n  gg += [[5]]\n  return 3\n}\ngg[0].add(grow())\nsay gg, instant",
    [null, says("[[1, 3], [5]]")],
  ],
];

/**
 * A method's receiver through a speaker's list into a second speaker, held across a call that joins into the list through
 * a global holding the first speaker, then replaces the list through its own name, a wait between.
 * The base answered otherwise: its whole store froze the receiver, which the replacement alone does not (#3516).
 */
const SPEAKER_REPLACED =
  "speaker child { items: [[1]] }\nspeaker other { items: [[10]] }\nspeaker lead { cast: [] }\nlead.cast = [child]\nglobal alias = lead\nfunction grow {\n  alias.cast += [child]\n  wait 1 s\n  lead.cast = [other]\n  return 5\n}\nalias.cast[0].items[0].add(grow())\nsay child.items, instant\nsay other.items, instant";

/**
 * A method's receiver into a global's list, through a speaker the list holds, held across a call that joins into the
 * global and then replaces its list, a wait between.
 */
const GLOBAL_CROSSING =
  "speaker child { items: [[1]] }\nspeaker other { items: [[10]] }\nglobal gs = [child]\nfunction grow {\n  gs += [child]\n  wait 1 s\n  gs = [other]\n  return 5\n}\ngs[0].items[0].add(grow())\nsay child.items, instant\nsay other.items, instant";

test("a handle read after an author call that changes its path in place is used where the path leads, also saved at each stop", async () => {
  assert.deepEqual(await wrongOf(HELD_ACROSS_CALLS, ["plain", "restored"]), []);
  assert.deepEqual(await wrongOf(HELD_ACROSS_JOINS, ["plain"]), []);
  const grown = [...waitIn(1000, ["grow", "grow()"]), ...says("[[1, 5]]", "[[10]]")];
  assert.deepEqual(
    await wrongOf(
      [
        [SPEAKER_REPLACED, [null, grown]],
        [GLOBAL_CROSSING, [null, grown]],
      ],
      ["plain", "restored", "forked"],
    ),
    [],
  );
});

const TOP_REPEAT = "let xs = [1]\nrepeat 3 {\n  xs += [h]\n}\nwait 1 s\nsay xs, instant";
const LOCAL_REPEAT =
  "function f {\n  let xs = [1]\n  repeat 3 {\n    xs += [h]\n  }\n  wait 1 s\n  return xs\n}\nsay f(), instant";
/** `+` stores the generator offers to no entry: a left reading another variable, a changing right. */
const OTHER_LEFT =
  "function f {\n  let ys = [1]\n  let xs = [0]\n  xs = ys + [h]\n  wait 1 s\n  say ys, instant\n  return xs\n}\nsay f(), instant";
const LOOP_ITEM =
  "let xs = [[1], [2]]\nfor x in xs {\n  x += [h]\n  wait 1 s\n  say x, instant\n}\nsay xs, instant";
const CHANGING_RIGHT =
  "function f {\n  let xs = [1, 2]\n  xs += [xs.removeLast()]\n  wait 1 s\n  return xs\n}\nsay f(), instant";
// Into an object's property, a list's element and a dict's value whose list `a` held before: joined to itself, then,
// after a wait, to `[h]`; `a` said too.
const PROPERTY_JOIN =
  "let a = [1]\nlet o = { items: a }\no.items += o.items\nwait 1 s\no.items += [h]\nsay a, instant\nsay o, instant";
const ELEMENT_JOIN =
  "let a = [1]\nlet rows: list[list[integer]] = [[0], a]\nrows[1] += rows[1]\nwait 1 s\nrows[1] += [h]\nsay a, instant\nsay rows, instant";
const DICT_JOIN =
  'let a = [1]\nlet d = dict{ "a": a }\nd["a"] += d["a"]\nwait 1 s\nd["a"] += [h]\nsay a, instant\nsay d, instant';
const GLOBAL_JOIN =
  "global gs = [1]\nlet a = gs\ngs += gs\nwait 1 s\ngs += [h]\nsay a, instant\nsay gs, instant";
const GLOBAL_CHANGING = "global gs = [1, 2]\ngs += [gs.removeFirst()]\nsay gs, instant";
// `=` whose right side joins to another property, element or object than the target.
const OTHER_PATH = "let o = { items: [1], other: [2] }\no.items = o.other + [h]\nsay o, instant";
const OTHER_INDEX = "let rows = [[1], [2]]\nrows[0] = rows[1] + [h]\nsay rows, instant";
const OTHER_OBJECT =
  "let o = { items: [1] }\nlet p = { items: [2] }\no.items = p.items + [h]\nsay o, instant";
// `+=` whose right side changes the target's list, or shifts the list holding it.
const PROPERTY_CHANGING =
  "let o = { items: [1, 2] }\no.items += [o.items.removeFirst()]\nsay o, instant";
const CONTAINER_CHANGING =
  "let rows = [[1], [2]]\nrows[0] += [rows.removeFirst().length]\nsay rows, instant";
/** `+=` by a key that changes a list. */
const KEY_CHANGING =
  "let ks = [1, 0]\nlet rows = [[1], [2]]\nrows[ks.removeFirst()] += [h]\nsay rows, instant\nsay ks, instant";
const SAYING_KEY = "function k(n) {\n  say n, instant\n  return n\n}\n";
const LOOP_CHANGING = "for x in [[1, 2]] {\n  x += [x.removeFirst()]\n  say x, instant\n}";
const LOOP_CHANGING_IN_FUNCTION =
  "function f {\n  for x in [[1, 2]] {\n    x += [x.removeFirst()]\n    say x, instant\n  }\n}\nf()";

/** `+=` into a variable, restored at each stop or not: a top-level variable's, a local's, and after a store through `xs[0]`. */
const RESTORED_JOINS: readonly Row[] = [
  [TOP_REPEAT, [3, [...waitIn(1000), ...says("[1, 3, 3, 3]")]]],
  [LOCAL_REPEAT, [3, [...waitIn(1000, ["f", "f()"]), ...says("[1, 3, 3, 3]")]]],
  [
    "let xs = [1]\nxs[0] = h\nxs += [2]\nwait 1 s\nsay xs, instant",
    [3, [...waitIn(1000), ...says("[3, 2]")]],
  ],
];

/** `+=` into a property, an element, a dict's value and a global, played as it runs, restored and forked. */
const WAITED_JOINS: readonly Row[] = [
  [PROPERTY_JOIN, [3, [...waitIn(1000), ...says("[1]", "{ items: [1, 1, 3] }")]]],
  [ELEMENT_JOIN, [3, [...waitIn(1000), ...says("[1]", "[[0], [1, 1, 3]]")]]],
  [DICT_JOIN, [3, [...waitIn(1000), ...says("[1]", 'dict{ "a": [1, 1, 3] }')]]],
  [GLOBAL_JOIN, [3, [...waitIn(1000), ...says("[1]", "[1, 1, 3]")]]],
];

/** More `+` stores into a variable, each run once. */
const JOINS: readonly Row[] = [
  [
    "function f(xs) {\n  xs += [h]\n  wait 1 s\n  return xs\n}\nlet l = [1]\nsay f(l), instant\nsay l, instant",
    [3, [...waitIn(1000, ["f", "f(l)"]), ...says("[1, 3]", "[1]")]],
  ],
  [
    "let xs = [1]\nfunction f {\n  xs += [h]\n}\nf()\nwait 1 s\nsay xs, instant",
    [3, [...waitIn(1000), ...says("[1, 3]")]],
  ],
  [CHANGING_RIGHT, [3, [...waitIn(1000, ["f", "f()"]), ...says("[1, 2, 2]")]]],
  // A loop variable: the outer loop's, joined from an inner loop over an element of its item; one joined with `ys`, which
  // is then changed in place, and `x` said to show the join copied it.
  [
    "for x in [[[1]], [[2]]] {\n  for y in x {\n    y += [h]\n    x += [y]\n  }\n  say x, instant\n}",
    [3, says("[[1], [1, 3]]", "[[2], [2, 3]]")],
  ],
  [
    "let ys = [[1]]\nfor x in [[[0]]] {\n  x += ys\n  ys[0].add(9)\n  say x, instant\n}",
    [3, says("[[0], [1]]")],
  ],
  // A typed loop variable given a value outside its type.
  [
    "let xs: list[list[integer]] = [[1]]\nfor x in xs {\n  x += [h]\n  say x, instant\n}",
    [3, says("[1, 3]")],
    ["s", [failed("TSR058", "join", "x += [h]", "'x'")]],
  ],
  // A list a join reads from itself; one another variable copied before the join.
  [
    "let xs = [1, 2]\nxs += xs\nwait 1 s\nsay xs, instant",
    [3, [...waitIn(1000), ...says("[1, 2, 1, 2]")]],
  ],
  [
    "let xs = [1]\nlet ys = xs\nxs += [h]\nwait 1 s\nsay ys, instant\nsay xs, instant",
    [3, [...waitIn(1000), ...says("[1]", "[1, 3]")]],
  ],
  // A typed list, the added one passing its check or not; a text; a host's value, a list or not.
  [
    "let xs: list[integer] = [1]\nxs += [h]\nwait 1 s\nsay xs, instant",
    [3, [...waitIn(1000), ...says("[1, 3]")]],
    ["s", [failed("TSR058", "join", "xs += [h]", "'xs'")]],
  ],
  ['let s = "a"\ns += h\nwait 1 s\nsay s, instant', ["b", [...waitIn(1000), ...says("ab")]]],
  [
    "let v = h\nv += [1]\nwait 1 s\nsay v, instant",
    [hostList(2), [...waitIn(1000), ...says("[2, 1]")]],
    ["a", [failed("TSR009", "join", "v += [1]")]],
  ],
  // A text operand that reads like a slot.
  ['let v = h\nv += "e999"\nsay v, instant', ["a", says("ae999")]],
  // Before its `let` ran, in a function (`TSR070`).
  [
    "function f {\n  xs += [h]\n}\nf()\nlet xs = [1]",
    [3, [failed("TSR070", "read", "«xs» +=", "'xs'"), stack(["f", "f()"])]],
  ],
  [OTHER_LEFT, [3, [...waitIn(1000, ["f", "f()"]), ...says("[1]", "[1, 3]")]]],
  // An object's property and a list's element: with a right side reading the container; with `ys`, then
  // changed in place and the target said; typed, given a text; by a key or a path whose evaluation says or changes
  // something, once.
  [
    "let o = { items: [1] }\no.items += [o.items.length]\nsay o, instant",
    [3, says("{ items: [1, 1] }")],
  ],
  ["let rows = [[1], [2]]\nrows[0] += rows[1]\nsay rows, instant", [3, says("[[1, 2], [2]]")]],
  [
    "let ys = [[1]]\nlet o = { items: [[0]] }\no.items += ys\nys[0].add(9)\nsay o, instant",
    [3, says("{ items: [[0], [1]] }")],
  ],
  [
    "let o = { items: [1] }\no.items += [h]\nsay o, instant",
    ["s", [failed("TSR058", "join", "o.items += [h]", "'o.items'")]],
  ],
  [
    "let rows: list[list[integer]] = [[1]]\nrows[0] += [h]\nsay rows, instant",
    ["s", [failed("TSR058", "join", "rows[0] += [h]", "'rows'")]],
  ],
  [KEY_CHANGING, [3, says("[[1], [2, 3]]", "[0]")]],
  [
    'let rows = [[1], [2]]\nrows[(say "x", instant).text.length - 1] += [h]\nsay rows, instant',
    [3, says("x", "[[1, 3], [2]]")],
  ],
  [
    `${SAYING_KEY}function f {\n  let rows = [[1], [2]]\n  rows[k(1)] += [h]\n  return rows\n}\nsay f(), instant`,
    [3, says("1", "[[1], [2, 3]]")],
  ],
  [
    `${SAYING_KEY}function f {\n  let rows = [{ items: [1] }]\n  rows[k(0)].items += [h]\n  return rows\n}\nsay f(), instant`,
    [3, says("0", "[{ items: [1, 3] }]")],
  ],
  [
    "global gs: list[integer] = [1]\ngs += [h]\nsay gs, instant",
    ["s", [failed("TSR058", "join", "gs += [h]", "'gs'")]],
  ],
  [OTHER_PATH, [3, says("{ items: [2, 3], other: [2] }")]],
  [OTHER_INDEX, [3, says("[[2, 3], [2]]")]],
  [OTHER_OBJECT, [3, says("{ items: [2, 3] }")]],
];

test("a list joined with += into a variable, a property or an element calls the entry the generator routes it to, or none, and gives the join of the value read before its right side, restored or forked at each stop or not", async () => {
  assert.deepEqual(await wrongOf(RESTORED_JOINS, ["plain", "restored"]), []);
  assert.deepEqual(await wrongOf(WAITED_JOINS, ["plain", "restored", "forked"]), []);
  assert.deepEqual(await wrongOf(JOINS, ["plain"]), []);
  for (const [source, entry] of [
    [TOP_REPEAT, "appendField"],
    [LOCAL_REPEAT, "appendSlot"],
    [LOOP_ITEM, "appendSlot"],
    [OTHER_LEFT, null],
    [CHANGING_RIGHT, null],
    [LOOP_CHANGING, null],
    [PROPERTY_JOIN, "appendProperty"],
    [ELEMENT_JOIN, "appendIndex"],
    [DICT_JOIN, "appendIndex"],
    [OTHER_PATH, null],
    [OTHER_INDEX, null],
    [OTHER_OBJECT, null],
    [PROPERTY_CHANGING, null],
    [CONTAINER_CHANGING, null],
    [KEY_CHANGING, "appendIndex"],
    [GLOBAL_JOIN, "appendGlobal"],
    [GLOBAL_CHANGING, null],
  ] as const) {
    const plan = compileProject([{ path: "main.tease", source: `${source}\nexit` }], {
      globals: ["h", "g"],
    }).plan!;
    const module = generateJavaScript(plan).module;
    if (entry === null) assert.doesNotMatch(module, /rt\.append\w*\(/u, source);
    else assert.match(module, new RegExp(`rt\\.${entry}\\(`, "u"), source);
  }
});

/**
 * `+=` whose right side changes the target's list, or the list holding it, in place. The same changes of a top-level
 * variable, a local and a global are held-append's "same root" rows.
 */
const CHANGING_JOINS: readonly Row[] = [
  [
    "let xs = [1, 2]\nfunction f {\n  xs += [xs.removeFirst()]\n}\nf()\nsay xs, instant",
    [1, says("[1, 2, 1]")],
  ],
  [
    "function f(xs) {\n  xs += [xs.removeFirst()]\n  return xs\n}\nlet l = [1, 2]\nsay f(l), instant\nsay l, instant",
    [1, says("[1, 2, 1]", "[1, 2]")],
  ],
  [LOOP_CHANGING, [1, says("[1, 2, 1]")]],
  [LOOP_CHANGING_IN_FUNCTION, [1, says("[1, 2, 1]")]],
  [PROPERTY_CHANGING, [1, says("{ items: [1, 2, 1] }")]],
  [CONTAINER_CHANGING, [1, says("[[1, 1]]")]],
  // The key's change before the right side's.
  [
    "let ks = [1, 0]\nlet rows = [[1], [2]]\nrows[ks.removeFirst()] += [ks.removeFirst()]\nsay rows, instant\nsay ks, instant",
    [1, says("[[1], [2, 0]]", "[]")],
  ],
];

test("a list joined with += into a variable, a property or an element whose right side changes that list or its container in place keeps the value read before its right side", async () => {
  assert.deepEqual(await wrongOf(CHANGING_JOINS, ["plain"]), []);
});

/**
 * Each construct on a path `a.b[1]` (`=`, `-=`, a property, a dict key, a changing and a reading method) and each change
 * `rhs()` makes: the value of V30 §5, "A path is resolved once and used where it leads", on generated code plain,
 * restored and forked, the change before or after a wait. `+=` with a call is in `JOINS_ACROSS_CALLS`, V30's own example
 * among them.
 */
const CONSTRUCTS = {
  assign: { element: (v: number) => `${v}`, statement: (p: string) => `${p} = rhs()` },
  minus: { element: (v: number) => `${v}`, statement: (p: string) => `${p} -= rhs()` },
  property: { element: (v: number) => `{ c: ${v} }`, statement: (p: string) => `${p}.c = rhs()` },
  dictKey: {
    element: (v: number) => `dict{ y: ${v} }`,
    statement: (p: string) => `${p}["y"] = rhs()`,
  },
  add: { element: (v: number) => `[${v}]`, statement: (p: string) => `${p}.add(rhs())` },
  contains: {
    element: (v: number) => `[${v}]`,
    statement: (p: string) => `say ${p}.contains(rhs()), instant`,
  },
} as const;

type Construct = keyof typeof CONSTRUCTS;

/**
 * A change of `rhs()`: its setup, the path, the change, what is shown, and per construct what is said, or its fault;
 * `inChange`, what the change itself says.
 */
interface PathCase {
  readonly setup: (list: (values: readonly number[]) => string) => readonly string[];
  readonly path: string;
  readonly change: (list: (values: readonly number[]) => string, construct: Construct) => string;
  readonly inChange?: readonly string[];
  readonly shown: readonly string[];
  readonly said: Readonly<Record<Construct, readonly string[] | Expected>>;
}

const OLD = [10, 20, 30];
const NEW = [100, 200, 300];
const ordinary = (list: (values: readonly number[]) => string) => [
  `global a = { b: ${list(OLD)} }`,
];
/** The index error of V30 §16 where the path leads: at the key for the store's own last step, else at the step where the path is used. */
const TOO_SHORT_KEY = (operator: string): Expected =>
  failed("TSR025", "key", `a.b[«1»] ${operator}`, "'a.b[1]'");
const TOO_SHORT_USED = failed("TSR025", "use", "a.b[1]");
/** What each construct says where its path leads into `NEW`, the list its change puts there: `NEW[1]` changed. */
const REPLACED: PathCase["said"] = {
  assign: ["[100, 5, 300]"],
  minus: ["[100, 15, 300]"],
  property: ["[{ c: 100 }, { c: 5 }, { c: 300 }]"],
  dictKey: ['[dict{ "y": 100 }, dict{ "y": 5 }, dict{ "y": 300 }]'],
  add: ["[[100], [200, 5], [300]]"],
  contains: ["false", "[[100], [200], [300]]"],
};
const PATH_CASES: Readonly<Record<string, PathCase>> = {
  // V30 §5's fenced example (V30:623–632).
  "the right side replaces the list": {
    setup: ordinary,
    path: "a.b[1]",
    change: (list) => `a.b = ${list(NEW)}`,
    shown: ["a.b"],
    said: REPLACED,
  },
  "the right side rebinds the variable": {
    setup: ordinary,
    path: "a.b[1]",
    change: (list) => `a = { b: ${list(NEW)} }`,
    shown: ["a.b"],
    said: REPLACED,
  },
  "the right side replaces the element at the position": {
    setup: ordinary,
    path: "a.b[1]",
    change: (_, construct) => `a.b[1] = ${CONSTRUCTS[construct].element(200)}`,
    shown: ["a.b"],
    said: {
      assign: ["[10, 5, 30]"],
      minus: ["[10, 15, 30]"],
      property: ["[{ c: 10 }, { c: 5 }, { c: 30 }]"],
      dictKey: ['[dict{ "y": 10 }, dict{ "y": 5 }, dict{ "y": 30 }]'],
      add: ["[[10], [200, 5], [30]]"],
      contains: ["false", "[[10], [200], [30]]"],
    },
  },
  "the right side removes an element before the position": {
    setup: ordinary,
    path: "a.b[1]",
    change: () => "a.b.removeAt(0)",
    shown: ["a.b"],
    said: {
      assign: ["[20, 5]"],
      minus: ["[20, 15]"],
      property: ["[{ c: 20 }, { c: 5 }]"],
      dictKey: ['[dict{ "y": 20 }, dict{ "y": 5 }]'],
      add: ["[[20], [30, 5]]"],
      contains: ["false", "[[20], [30]]"],
    },
  },
  "the right side removes the element at the position": {
    setup: ordinary,
    path: "a.b[1]",
    change: () => "a.b.removeAt(1)",
    shown: ["a.b"],
    said: {
      assign: ["[10, 5]"],
      minus: ["[10, 15]"],
      property: ["[{ c: 10 }, { c: 5 }]"],
      dictKey: ['[dict{ "y": 10 }, dict{ "y": 5 }]'],
      add: ["[[10], [30, 5]]"],
      contains: ["false", "[[10], [30]]"],
    },
  },
  // V30:640: a position that no longer exists where the path leads is the index error of V30 §16.
  "the right side leaves the list too short": {
    setup: ordinary,
    path: "a.b[1]",
    change: (list) => `a.b = ${list([100])}`,
    shown: ["a.b"],
    said: {
      assign: TOO_SHORT_KEY("="),
      minus: TOO_SHORT_KEY("-="),
      property: TOO_SHORT_USED,
      dictKey: TOO_SHORT_USED,
      add: TOO_SHORT_USED,
      contains: TOO_SHORT_USED,
    },
  },
  "the right side changes nothing on the path": {
    setup: ordinary,
    path: "a.b[1]",
    change: () => 'say "g", instant',
    inChange: ["g"],
    shown: ["a.b"],
    said: {
      assign: ["[10, 5, 30]"],
      minus: ["[10, 15, 30]"],
      property: ["[{ c: 10 }, { c: 5 }, { c: 30 }]"],
      dictKey: ['[dict{ "y": 10 }, dict{ "y": 5 }, dict{ "y": 30 }]'],
      add: ["[[10], [20, 5], [30]]"],
      contains: ["true", "[[10], [20], [30]]"],
    },
  },
  "a key that counts its calls, before the right side replaces the list": {
    setup: (list) => [
      ...ordinary(list),
      "global calls = 0",
      "function key {\n  calls += 1\n  return 1\n}",
    ],
    path: "a.b[key()]",
    change: (list) => `a.b = ${list(NEW)}`,
    shown: ["a.b", "calls"],
    said: {
      assign: ["[100, 5, 300]", "1"],
      minus: ["[100, 15, 300]", "1"],
      property: ["[{ c: 100 }, { c: 5 }, { c: 300 }]", "1"],
      dictKey: ['[dict{ "y": 100 }, dict{ "y": 5 }, dict{ "y": 300 }]', "1"],
      add: ["[[100], [200, 5], [300]]", "1"],
      contains: ["false", "[[100], [200], [300]]", "1"],
    },
  },
  "the right side gives the variable that holds the speaker another speaker": {
    setup: (list) => [
      `speaker lead { b: ${list(OLD)} }`,
      `speaker other { b: ${list(NEW)} }`,
      "global a = lead",
    ],
    path: "a.b[1]",
    change: () => "a = other",
    shown: ["lead.b", "other.b"],
    said: {
      assign: ["[10, 5, 30]", "[100, 200, 300]"],
      minus: ["[10, 15, 30]", "[100, 200, 300]"],
      property: ["[{ c: 10 }, { c: 5 }, { c: 30 }]", "[{ c: 100 }, { c: 200 }, { c: 300 }]"],
      dictKey: [
        '[dict{ "y": 10 }, dict{ "y": 5 }, dict{ "y": 30 }]',
        '[dict{ "y": 100 }, dict{ "y": 200 }, dict{ "y": 300 }]',
      ],
      add: ["[[10], [20, 5], [30]]", "[[100], [200], [300]]"],
      contains: ["true", "[[10], [20], [30]]", "[[100], [200], [300]]"],
    },
  },
  "the right side replaces the speaker's list through another name": {
    setup: (list) => [
      `speaker lead { b: ${list(OLD)} }`,
      "global a = lead",
      "global second = lead",
    ],
    path: "a.b[1]",
    change: (list) => `second.b = ${list(NEW)}`,
    shown: ["lead.b"],
    said: REPLACED,
  },
  // #3516: the path reached `child` through `lead`'s list, which a store through `lead`'s own name replaces.
  "the right side replaces the list a second speaker was reached through": {
    setup: (list) => [
      `speaker child { b: ${list(OLD)} }`,
      `speaker other { b: ${list(NEW)} }`,
      "speaker lead { cast: [] }",
      "lead.cast = [child]",
      "global alias = lead",
    ],
    path: "alias.cast[0].b[1]",
    change: () => "lead.cast = [other]",
    shown: ["child.b", "other.b"],
    said: {
      assign: ["[10, 5, 30]", "[100, 200, 300]"],
      minus: ["[10, 15, 30]", "[100, 200, 300]"],
      property: ["[{ c: 10 }, { c: 5 }, { c: 30 }]", "[{ c: 100 }, { c: 200 }, { c: 300 }]"],
      dictKey: [
        '[dict{ "y": 10 }, dict{ "y": 5 }, dict{ "y": 30 }]',
        '[dict{ "y": 100 }, dict{ "y": 200 }, dict{ "y": 300 }]',
      ],
      add: ["[[10], [20, 5], [30]]", "[[100], [200], [300]]"],
      contains: ["true", "[[10], [20], [30]]", "[[100], [200], [300]]"],
    },
  },
};

/** `name`'s program with `rhs()`'s change before or after its wait. */
function pathProgram(name: string, construct: Construct, waitFirst: boolean): string {
  const { setup, path, change, shown } = PATH_CASES[name]!;
  const { element, statement } = CONSTRUCTS[construct];
  const list = (values: readonly number[]) => `[${values.map(element).join(", ")}]`;
  const changed = change(list, construct)
    .split("\n")
    .map((line) => `  ${line}`);
  const returned = construct === "contains" ? 20 : 5;
  return [
    ...setup(list),
    "function rhs {",
    ...(waitFirst ? ["  wait 1 s", ...changed] : [...changed, "  wait 1 s"]),
    `  return ${returned}`,
    "}",
    statement(path),
    ...shown.map((value) => `say ${value}, instant`),
  ].join("\n");
}

test("a store, a -= and a method through a path are applied where the path leads after the right side and the arguments ran", async () => {
  const rows: Row[] = [];
  for (const [name, { inChange = [], said }] of Object.entries(PATH_CASES))
    // EVIDENCE: test fixture: `Construct` is the type of `CONSTRUCTS`' keys.
    for (const construct of Object.keys(CONSTRUCTS) as Construct[])
      for (const waitFirst of [true, false]) {
        const changed = says(...inChange);
        const called = waitFirst ? [...RHS, ...changed] : [...changed, ...RHS];
        const after = said[construct];
        // EVIDENCE: test fixture: `said` is a list of texts or one fault (`PathCase`).
        const ended = Array.isArray(after)
          ? says(...(after as readonly string[]))
          : [after as Expected];
        rows.push([pathProgram(name, construct, waitFirst), [null, [...called, ...ended]]]);
      }
  assert.deepEqual(await wrongOf(rows, ["plain", "restored", "forked"]), []);
});

/**
 * A selector on a path is resolved to a position when the path is resolved, and the path is used at that position
 * (V30 §5); `keys` and `values` are read where it is used, and a speaker reached through a set or `values` stays. Each
 * `[setup, change, statement, shown, lines]`, the change in `rhs()`, which returns `returned`.
 */
const SELECTOR_PATHS: readonly (readonly [
  string,
  string,
  string,
  string,
  readonly Expected[],
  string?,
])[] = [
  [
    "global a = { b: [{ c: 10 }, { c: 20 }, { c: 30 }] }",
    "a.b.removeFirst()",
    "a.b.last.c -= rhs()",
    "a.b",
    [...RHS, failed("TSR025", "use", "a.b.last")],
  ],
  [
    "global a = { b: [{ c: 10 }, { c: 20 }, { c: 30 }] }",
    "a.b.removeFirst()\n  a.b.add({ c: 99 })",
    "a.b.last.c -= rhs()",
    "a.b",
    [...RHS, ...says("[{ c: 20 }, { c: 30 }, { c: 25 }]")],
  ],
  [
    "global a = { b: [[10], [20], [30]] }\nfunction key: integer {\n  a.b.removeFirst()\n  return 0\n}",
    'say "unused", instant',
    "say a.b.last[key()], instant",
    "a.b",
    [failed("TSR025", "use", "a.b.last")],
  ],
  [
    "global a = { b: [[10], [20]] }",
    "a.b = [[100], [200]]",
    "a.b.first.add(rhs())",
    "a.b",
    [...RHS, ...says("[[100, 5], [200]]")],
  ],
  [
    "global a = { b: [[10], [20]] }",
    "a.b = [[100], [200], [300]]",
    "a.b.last.add(rhs())",
    "a.b",
    [...RHS, ...says("[[100], [200, 5], [300]]")],
  ],
  [
    "speaker lead { b: [10] }\nspeaker other { b: [20] }\nglobal s = set[lead, other]",
    "s.remove(other)",
    "s.last.b.add(rhs())",
    "other.b",
    [...RHS, ...says("[20, 5]")],
  ],
  [
    "speaker lead { b: [10] }\nspeaker other { b: [20] }\nglobal d = dict{ a: lead, b: other }",
    'd.remove("a")',
    "d.values.first.b.add(rhs())",
    "lead.b",
    [...RHS, ...says("[10, 5]")],
  ],
  [
    "global d = dict{ a: [1] }",
    "d = dict{ b: [2] }",
    "say d.values.first.contains(rhs()), instant",
    "d",
    [...RHS, ...says("true", 'dict{ "b": [2] }')],
    "2",
  ],
  [
    "global d = dict{ a: 1, b: 2 }",
    'd.remove("b")',
    "say d.keys.last.contains(rhs()), instant",
    "d",
    [...RHS, failed("TSR025", "use", "d.keys.last")],
    '"a"',
  ],
];

test("a selector on a path is used at the position it was resolved to, and keys and values are read where the path is used", async () => {
  // The wait after the change: a restore there holds the path that the change moved.
  const rows = SELECTOR_PATHS.map(
    ([setup, change, statement, shown, lines, returned = "5"]): Row => [
      `${setup}\nfunction rhs {\n  ${change}\n  wait 1 s\n  return ${returned}\n}\n${statement}\nsay ${shown}, instant`,
      [null, lines],
    ],
  );
  assert.deepEqual(await wrongOf(rows, ["plain", "restored", "forked"]), []);
});

test("a detached path through two speakers goes on from the last one, also restored after its argument emptied the first", async () => {
  // `finn` is reached through `proxy`'s team, which `spend` empties: the save after that holds a copy whose path through
  // `proxy` leads nowhere, and is used from `finn` (V30 §5).
  const roots = [
    ["", "[proxy][0]"],
    ["global shuttle = set[proxy]\n", "shuttle.first"],
    ["function owner {\n  return proxy\n}\n", "owner()"],
  ] as const;
  const rows = roots.map(([setup, root]): Row => [
    `speaker finn { kit: [9] }\nspeaker reed { kit: [70] }\nspeaker proxy { team: [finn] }\n${setup}function spend {\n  proxy.team = []\n  finn.kit = [22]\n  wait 1 s\n  return 4\n}\n${root}.team[0].kit.add(spend())\nsay finn.kit, instant\nsay reed.kit, instant`,
    [null, [...waitIn(1000, ["spend", "spend()"]), ...says("[22, 4]", "[70]")]],
  ]);
  assert.deepEqual(await wrongOf(rows, ["plain", "restored", "forked"]), []);
});

/**
 * A path's saved step meeting a value of another kind where it is used (V30 §5): `cargo` starts as `start`, and
 * `spend()`, the argument or right side, makes `change`. A failing row's code is resolving's on `control`, a start of
 * the final kind (in `as`, or the same source): the path fails there before the argument, at its own step
 * (`controlFault`). A position or key that is gone has no such start; the rest say `said`.
 */
interface SavedStep {
  readonly statement: string;
  readonly start: SerializableRuntimeValue;
  readonly change: string;
  readonly setup?: string;
  readonly shown?: string;
  readonly control?: SerializableRuntimeValue;
  readonly as?: string;
  readonly fault?: readonly [code: string, step: Step, at: string, named?: string];
  readonly controlFault?: readonly [step: Step, at: string, named?: string];
  readonly said?: readonly string[];
}

const KIT = "[proxy][0].team[0].kit";
const ANCHORED = { setup: "finn.kit = h\n", shown: "finn.kit" } as const;
const SAVED_STEPS: readonly SavedStep[] = [
  // `length` is read as any property, also on the list or set that replaced the object.
  {
    statement: "cargo.length.add(spend())",
    start: object({ length: hostList(7) }),
    change: "cargo = [7]",
    control: hostList(7),
    fault: ["TSR016", "use", "cargo.length.add(spend())"],
    controlFault: ["call", "cargo.length.add"],
  },
  {
    statement: "cargo.length.add(spend())",
    start: object({ length: hostList(7) }),
    change: "cargo = set[7]",
    control: hostSet(7),
    fault: ["TSR016", "use", "cargo.length.add(spend())"],
    controlFault: ["call", "cargo.length.add"],
  },
  {
    statement: "cargo.length[0].add(spend())",
    start: object({ length: hostList(hostList(7)) }),
    change: "cargo = [7]",
    control: hostList(7),
    fault: ["TSR008", "use", "cargo.length[0]"],
    controlFault: ["read", "cargo.length[0]", "'cargo.length'"],
  },
  // A position or a key on what has none of that kind.
  {
    statement: 'cargo["q"].add(spend())',
    start: hostDict({ q: hostList(7) }),
    change: "cargo = set[10]",
    control: hostSet(10),
    fault: ["TSR004", "use", 'cargo["q"]'],
    controlFault: ["read", 'cargo["q"]', "'cargo'"],
  },
  {
    statement: "cargo[0].add(spend())",
    start: hostList(hostList(7)),
    change: "cargo = set[10]",
    control: hostSet(10),
    fault: ["TSR004", "use", "cargo[0]"],
    controlFault: ["read", "cargo[0]", "'cargo'"],
  },
  {
    statement: "cargo[0].add(spend())",
    start: hostList(hostList(7)),
    change: "cargo = dict{ a: [1] }",
    control: hostDict({ a: hostList(1) }),
    fault: ["TSR062", "use", "cargo[0]"],
    controlFault: ["key", "cargo[«0»]"],
  },
  {
    statement: 'cargo["q"].add(spend())',
    start: hostDict({ q: hostList(7) }),
    change: "cargo = [[1]]",
    control: hostList(hostList(1)),
    fault: ["TSR024", "use", 'cargo["q"]'],
    controlFault: ["key", 'cargo[«"q"»]'],
  },
  {
    statement: 'cargo["q"].add(spend())',
    start: hostDict({ q: hostList(7) }),
    change: "cargo = 10",
    control: 10,
    fault: ["TSR008", "use", 'cargo["q"]'],
    controlFault: ["read", 'cargo["q"]', "'cargo'"],
  },
  {
    statement: "cargo[0].add(spend())",
    start: hostList(hostList(7)),
    change: "cargo = 10",
    control: 10,
    fault: ["TSR008", "use", "cargo[0]"],
    controlFault: ["read", "cargo[0]", "'cargo'"],
  },
  // A field named like a selector is no position of the list or set that replaced its object: resolving gives a
  // property that a list or set does not have that code. A speaker's field of that name is read.
  {
    statement: "cargo.first.add(spend())",
    start: object({ first: hostList(7) }),
    change: "cargo = [[10]]",
    control: hostList(hostList(10)),
    as: "cargo.flag.add(spend())",
    fault: ["TSR017", "use", "cargo.first"],
    controlFault: ["read", "cargo.flag"],
  },
  {
    statement: "cargo.first.add(spend())",
    start: object({ first: hostList(7) }),
    change: "cargo = set[[10]]",
    control: hostSet(hostList(10)),
    as: "cargo.flag.add(spend())",
    fault: ["TSR017", "use", "cargo.first"],
    controlFault: ["read", "cargo.flag"],
  },
  {
    statement: "cargo.first.add(spend())",
    start: object({ first: hostList(7) }),
    change: "cargo = finn",
    shown: "finn.first",
    said: ["[10, 4]"],
  },
  // Past the speaker reached, from that speaker.
  {
    ...ANCHORED,
    statement: `${KIT}[0].add(spend())`,
    start: hostList(hostList(7)),
    change: "proxy.team = [reed]\n  finn.kit = set[10]",
    control: hostSet(10),
    fault: ["TSR004", "use", `${KIT}[0]`],
    controlFault: ["read", `${KIT}[0]`],
  },
  {
    ...ANCHORED,
    statement: `${KIT}["q"].add(spend())`,
    start: hostDict({ q: hostList(7) }),
    change: "proxy.team = [reed]\n  finn.kit = [[1]]",
    control: hostList(hostList(1)),
    fault: ["TSR024", "use", `${KIT}["q"]`],
    controlFault: ["key", `${KIT}[«"q"»]`],
  },
  {
    ...ANCHORED,
    statement: `${KIT}.first.add(spend())`,
    start: object({ first: hostList(7) }),
    change: "proxy.team = [reed]\n  finn.kit = set[10]",
    control: hostSet(10),
    as: `${KIT}.flag.add(spend())`,
    fault: ["TSR017", "use", `${KIT}.first`],
    controlFault: ["read", `${KIT}.flag`],
  },
  {
    ...ANCHORED,
    statement: `${KIT}[0].add(spend())`,
    start: hostList(hostList(7)),
    change: "proxy.team = [reed]\n  finn.kit = [[10]]",
    said: ["[[10, 4]]"],
  },
  // A selector's position on what has no positions.
  {
    statement: "cargo.first.add(spend())",
    start: hostList(hostList(7), hostList(8)),
    change: "cargo = set[10]",
    control: hostSet(10),
    as: "cargo[0].add(spend())",
    fault: ["TSR004", "use", "cargo.first"],
    controlFault: ["read", "cargo[0]", "'cargo'"],
  },
  {
    statement: "cargo.random().add(spend())",
    start: hostList(hostList(7), hostList(8)),
    change: "cargo = dict{ a: [1] }",
    control: hostDict({ a: hostList(1) }),
    as: "cargo[0].add(spend())",
    fault: ["TSR062", "use", "cargo.random()"],
    controlFault: ["key", "cargo[«0»]"],
  },
  // A position or key that is gone.
  {
    statement: "cargo[1].add(spend())",
    start: hostList(hostList(7), hostList(8)),
    change: "cargo.removeLast()",
    fault: ["TSR025", "use", "cargo[1]"],
  },
  {
    statement: 'cargo["q"].add(spend())',
    start: hostDict({ q: hostList(7) }),
    change: 'cargo.remove("q")',
    fault: ["TSR061", "use", 'cargo["q"]'],
  },
  // The target's last step is the store's, checked where the path leads.
  {
    statement: "cargo[0] = spend()",
    start: hostList(7),
    change: "cargo = 10",
    control: 10,
    fault: ["TSR005", "target", "cargo[0]", "'cargo'"],
    controlFault: ["target", "cargo[0]", "'cargo'"],
  },
  {
    statement: "cargo[0] = spend()",
    start: hostList(7),
    change: "cargo = set[10]",
    control: hostSet(10),
    fault: ["TSR004", "target", "cargo[0]", "'cargo'"],
    controlFault: ["target", "cargo[0]", "'cargo'"],
  },
  {
    statement: "cargo[0] = spend()",
    start: hostList(7),
    change: "cargo = dict{ p: 9 }",
    control: hostDict({ p: 9 }),
    fault: ["TSR062", "key", "cargo[«0»]"],
    controlFault: ["key", "cargo[«0»]"],
  },
  {
    statement: 'cargo["q"] = spend()',
    start: hostDict({ p: 9, q: 1 }),
    change: 'cargo.remove("q")',
    said: ['dict{ "p": 9, "q": 4 }'],
  },
];

/** `row`'s program, `as` its statement where given. */
function savedStepProgram(row: SavedStep, statement = row.statement): string {
  return `speaker finn {\n  kit: []\n  first: [10]\n}\nspeaker reed { kit: [[90]] }\nspeaker proxy { team: [finn] }\nglobal cargo = h\n${row.setup ?? ""}function spend {\n  ${row.change}\n  say "spent", instant\n  wait 1 s\n  return 4\n}\n${statement}\nsay ${row.shown ?? "cargo"}, instant`;
}

test("a saved step meets the value it finds where the path is used, failing there as resolving fails on that value", async () => {
  const spent = [...says("spent"), ...waitIn(1000, ["spend", "spend()"])];
  const rows = SAVED_STEPS.map((row): Row => {
    if (row.fault === undefined)
      return [savedStepProgram(row), [row.start, [...spent, ...says(...row.said!)]]];
    const [code, step, at, named] = row.fault;
    return [savedStepProgram(row), [row.start, [...spent, failed(code, step, at, named)]]];
  });
  // A control fails with the row's code at its step before `spend()` and its wait, so a restore there adds nothing.
  const controls = SAVED_STEPS.flatMap((row): Row[] => {
    if (row.control === undefined) return [];
    const [step, at, named] = row.controlFault!;
    return [
      [savedStepProgram(row, row.as), [row.control, [failed(row.fault![0], step, at, named)]]],
    ];
  });
  assert.deepEqual(await wrongOf(rows, ["plain", "restored"]), []);
  assert.deepEqual(await wrongOf(controls, ["plain"]), []);
});

/** `setup`; `rhs`, which makes `change`, waits a second and returns `value`; `statement`; a `say` of each of `shown`. */
function acrossCall(
  setup: string,
  change: string,
  statement: string,
  shown: readonly string[],
  value = "5",
): string {
  const said = shown.map((each) => `\nsay ${each}, instant`).join("");
  return `${setup}\nfunction rhs {\n  ${change}\n  wait 1 s\n  return ${value}\n}\n${statement}${said}`;
}

/**
 * A path rooted at a top-level variable, held across a call that waits, used as V30 §5 says: each row another way it
 * was resolved (a binding, a kept key, a speaker reached, a copy).
 */
const ROOTS_ACROSS_CALLS: readonly Row[] = [
  // The variable replaced, the list on its path replaced, its element shifted, the list cut short.
  [
    acrossCall("let a = { b: [10, 20, 30] }", "a = { b: [100, 200, 300] }", "a.b[1] = rhs()", [
      "a.b",
    ]),
    [null, [...RHS, ...says("[100, 5, 300]")]],
  ],
  [
    acrossCall("let a = { b: [10, 20, 30] }", "a.b.removeAt(0)", "a.b[1] = rhs()", ["a.b"]),
    [null, [...RHS, ...says("[20, 5]")]],
  ],
  [
    acrossCall("let a = { b: [10, 20, 30] }", "a.b = [100]", "a.b[1] = rhs()", ["a.b"]),
    [null, [...RHS, TOO_SHORT_KEY("=")]],
  ],
  [
    acrossCall(
      "let a = { b: [[10], [20]] }",
      "a.b = [[100], [200], [300]]",
      "a.b.last.add(rhs())",
      ["a.b"],
    ),
    [null, [...RHS, ...says("[[100], [200, 5], [300]]")]],
  ],
  // In a function's region, the caller's activation.
  [
    acrossCall(
      "let m = [10, 20, 30]",
      "m = [100, 200, 300]",
      "function f {\n  m.add(rhs())\n}\nf()",
      ["m"],
    ),
    [null, [...waitIn(1000, ["f", "f()"], ["rhs", "rhs()"]), ...says("[100, 200, 300, 5]")]],
  ],
  // A speaker the path reached, the variable rebound; an extension across a key's call that rebinds it.
  [
    acrossCall(
      "speaker lead { b: [10] }\nspeaker other { b: [100] }\nlet a = lead",
      "a = other",
      "a.b.add(rhs())",
      ["lead.b", "other.b"],
    ),
    [null, [...RHS, ...says("[10, 5]", "[100]")]],
  ],
  [
    acrossCall(
      "speaker lead { b: [[10]] }\nspeaker other { b: [[100]] }\nlet a = lead\nfunction key {\n  a = other\n  wait 1 s\n  return 0\n}",
      "lead.b = [[20]]",
      "a.b[key()].add(rhs())",
      ["lead.b", "other.b"],
    ),
    [
      null,
      [
        ...waitIn(1000, ["key", "key()"]),
        ...waitIn(2000, ["rhs", "rhs()"]),
        ...says("[[20, 5]]", "[[100]]"),
      ],
    ],
  ],
  // A set's member, a copy; a dict's key gone where the path is used.
  [
    acrossCall(
      "let a = set[[10], [20]]",
      "a = set[[100], [200]]",
      "say a.first.contains(rhs()), instant",
      [],
      "10",
    ),
    [null, [...RHS, ...says("true")]],
  ],
  [
    acrossCall('let a = dict{ "k": [10] }', 'a.remove("k")', 'a["k"].add(rhs())', ["a"]),
    [null, [...RHS, failed("TSR061", "use", 'a["k"]')]],
  ],
];

test("a path rooted at a top-level variable is used where it leads after a call that changed it, also saved at the call's stop", async () => {
  assert.deepEqual(await wrongOf(ROOTS_ACROSS_CALLS, ["plain", "restored", "forked"]), []);
});

/**
 * A `+=` across a call that waits: it adds to the value read before the call and stores where the path leads after it
 * (V30 §5), the value copied where it was read, failing where it is read. Each takes another way through the copy.
 */
const JOINS_ACROSS_CALLS: readonly Row[] = [
  // The operand's own list changed in place, then shifted away from the target's position.
  [
    acrossCall(
      "global cargo = { rows: [[7], [10]] }",
      "cargo.rows[0].add(90)\n  cargo.rows.removeFirst()",
      "cargo.rows[0] += rhs()",
      ["cargo.rows"],
      "[4]",
    ),
    [null, [...RHS, ...says("[[7, 4]]")]],
  ],
  // The target's position gone after the call; a top-level list changed in place, and an element of it.
  [
    acrossCall("let a = { b: [10, 20, 30] }", "a.b = [100]", "a.b[1] += rhs()", ["a.b"]),
    [null, [...RHS, TOO_SHORT_KEY("+=")]],
  ],
  [
    acrossCall("let xs = [10, 20]", "xs.add(7)", "xs += [rhs()]", ["xs"]),
    [null, [...RHS, ...says("[10, 20, 5]")]],
  ],
  [
    acrossCall("let xs = [[1], [2]]", "xs[0].add(9)", "xs += rhs()", ["xs"], "[[3]]"),
    [null, [...RHS, ...says("[[1], [2], [3]]")]],
  ],
  // A key gone after the call is added again, last (V30 §40).
  [
    acrossCall(
      'let a = dict{ "k": [10], "q": [20] }',
      'a.remove("k")',
      'a["k"] += rhs()',
      ["a"],
      "[5]",
    ),
    [null, [...RHS, ...says('dict{ "q": [20], "k": [10, 5] }')]],
  ],
  // V30 §5's example (V30:626): the list replaced by the right side, the sum of the value read before it stored in the new
  // list.
  [
    acrossCall("global a = { b: [10, 20, 30] }", "a.b = [100, 200, 300]", "a.b[1] += rhs()", [
      "a.b",
    ]),
    [null, [...RHS, ...says("[100, 25, 300]")]],
  ],
  // The spelled-out join, a message's text, a speaker reached through a list, a function's region.
  [
    acrossCall("let a = [10]", "a.add(20)", "a = a + rhs()", ["a"], "[5]"),
    [null, [...RHS, ...says("[10, 5]")]],
  ],
  [
    acrossCall(
      'let line = say "old", instant\nlet alias = line',
      'alias.text = "new"',
      "line.text += rhs()",
      ["line.text"],
      '"!"',
    ),
    [null, [...says("old"), 'updated 1 "new"', ...RHS, 'updated 1 "old!"', ...says("old!")]],
  ],
  [
    acrossCall(
      "speaker child { b: [10, 20, 30] }\nspeaker other { b: [100, 200, 300] }\nspeaker lead { cast: [] }\nlead.cast = [child]\nglobal alias = lead",
      "lead.cast = [other]",
      "alias.cast[0].b[1] += rhs()",
      ["child.b", "other.b"],
    ),
    [null, [...RHS, ...says("[10, 25, 30]", "[100, 200, 300]")]],
  ],
  [
    acrossCall(
      "let a = { b: [[10], [20]] }",
      "a.b[1].add(99)",
      "function f {\n  a.b[1] += rhs()\n}\nf()",
      ["a.b"],
      "[5]",
    ),
    [null, [...waitIn(1000, ["f", "f()"], ["rhs", "rhs()"]), ...says("[[10], [20, 5]]")]],
  ],
];

/** A `+=` whose right side's callee exits after a wait: the copy is saved and the join never runs. */
const JOINS_LEFT_BY_EXIT: readonly Row[] = [
  // An operand `+` would refuse, and a speaker, the copy anchored there.
  [
    'function rhs: list[integer] {\n  say "rhs", instant\n  wait 1 s\n  exit\n}\nh.n += rhs()',
    [
      object({ n: hostDict({ k: 10 }) }),
      [...says("rhs"), ...waitIn(1000, ["rhs", "rhs()"]), exit("«exit»\n}")],
    ],
  ],
  [
    "speaker lead { n: 1 }\nfunction prepare {\n  h.n = lead\n}\nfunction rhs: list[integer] {\n  wait 1 s\n  exit\n}\nprepare()\nh.n += rhs()",
    [object({ n: null }), [...waitIn(1000, ["rhs", "rhs()"]), exit("«exit»\n}")]],
  ],
];

test("a += across a call adds to the value read before it, stored where the path leads after it, also saved at the call's stop", async () => {
  assert.deepEqual(await wrongOf(JOINS_ACROSS_CALLS, ["plain", "restored", "forked"]), []);
  assert.deepEqual(
    await wrongOf(JOINS_LEFT_BY_EXIT, ["plain", "restored", "forked"], generateJavaScript),
    [],
  );
  // A key or property missing when read fails before the call, so before its stop.
  const missing: Row[] = [
    [
      acrossCall('global d = dict{ "a": 1 }', 'say "rhs ran", instant', 'd["z"] += rhs()', ["d"]),
      [null, [failed("TSR061", "read", 'd["z"]', 'd.contains("z")')]],
    ],
    [
      acrossCall("", 'say "rhs ran", instant', "h.missing += rhs()", ["h"]),
      [object({ a: 1 }), [failed("TSR017", "read", "h.missing", "'h'")]],
    ],
  ];
  assert.deepEqual(await wrongOf(missing, ["plain"]), []);
  // A change inside the statement before the join, with no call: no stop.
  const said =
    'let xs = [4, 9]\nxs += [(say "${xs.removeFirst()}", instant).text.length]\nsay xs, instant';
  assert.deepEqual(await wrongOf([[said, [null, says("4", "[4, 9, 1]")]]], ["plain"]), []);
  // A change inside the statement, after the call: no stop.
  const inside =
    'let xs = [7, 8]\nfunction f {\n  return 5\n}\nxs += [f(), (say "${xs.removeFirst()}", instant).text.length]\nsay xs, instant';
  assert.deepEqual(await wrongOf([[inside, [null, says("7", "[7, 8, 5, 1]")]]], ["plain"]), []);
});
