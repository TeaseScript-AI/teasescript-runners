import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { settled } from "../../../src/compiler/javascript/reference-paths.js";
import { evaluatedChildren } from "../../../src/plan/effect-facts.js";
import { instructionExpressions } from "../../../src/plan/instruction-expressions.js";
import { lazyDefaultArgumentIndex } from "../../../src/plan/expression-children.js";
import type { ExpressionPlan, InstructionPlan } from "../../../src/plan/model.js";
import { projectEvents } from "../../helpers/generated-play/record.js";
import {
  assertStatedPlays,
  FORKED,
  lines,
  played,
  type StatedPlay,
  statedSide,
} from "./stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Paths whose key, argument or right side may change a value in place, or follows a part the plan lifts out: a read, a
// store, a `+=`, a changing and a read-only method. Each row's says and ending are stated from V30 §5 ("A path is
// resolved once and used where it leads") and the error codes of `docs/runtime/ERRORS.md`.

/** A say of `value` as JSON. */
const json = (value: string): string => `say toJson(${value}, files: false), instant`;
/** `g`: runs `body`, then returns `k`. */
const returning = (k: number, ...body: readonly string[]): string =>
  lines("function g {", ...body.map((line) => `    ${line}`), `    return ${String(k)}`, "}");
/** A timer whose block says `tick` at 0.5 s: before a later say only if the play waits there (V30 §27). */
const TICK = lines("timer async hidden 500 ms {", '    say "tick", instant', "}");
/** The key `x.removeFirst().length - 1`, which removes `x`'s first element and gives its length less one. */
const KEY = "x.removeFirst().length - 1";

const ROWS: Readonly<Record<string, StatedPlay>> = {
  "a store whose first key shifts the root": {
    files: lines("let x = [[[1]], [[2]]]", `x[${KEY}][0][0] = 9`, json("x"), "exit"),
    says: ["[[[9]]]"],
    ending: "halted",
  },
  "a += read after the key, before the right side": {
    files: lines("let x = [[1], [2]]", `x[${KEY}][0] += 10`, json("x"), "exit"),
    says: ["[[12]]"],
    ending: "halted",
  },
  "a store whose right side waits": {
    files: lines(
      "let x = [[1], [2]]",
      returning(5, "wait 1 s"),
      TICK,
      `x[${KEY}][0] = g()`,
      json("x"),
      "exit",
    ),
    says: ["tick", "[[5]]"],
    ending: "halted",
  },
  "a key that leaves no position is that error then": {
    files: lines("let x = [[1]]", `x[${KEY}][0] = 5`, json("x"), "exit"),
    says: [],
    ending: "TSR025 at main.tease:2",
  },
  "a global's path": {
    files: lines("global x = [[1], [2]]", `x[${KEY}][0] = 3`, json("x"), "exit"),
    says: ["[[3]]"],
    ending: "halted",
    globals: { x: { kind: "list", items: [{ kind: "list", items: [3] }] } },
  },
  "a function's local": {
    files: lines(
      "function f {",
      "    let x = [[1], [2]]",
      `    x[${KEY}][0] = 4`,
      `    ${json("x")}`,
      "}",
      "f()",
      "exit",
    ),
    says: ["[[4]]"],
    ending: "halted",
  },
  "in a timer's block": {
    files: lines(
      "let x = [[1], [2]]",
      "timer async hidden 1 s {",
      `    x[${KEY}][0] = 8`,
      "}",
      "wait 2 s",
      json("x"),
      "exit",
    ),
    says: ["[[8]]"],
    ending: "halted",
  },
  "a last selector after the key resolves in the list as it is then": {
    files: lines(
      "let x = [[[1], [2]], [[3], [4]]]",
      "x[x.removeFirst().length - 2].last[0] = 9",
      json("x"),
      "exit",
    ),
    says: ["[[[3],[9]]]"],
    ending: "halted",
  },
  "a += whose right side replaces the list, stored where the path leads after": {
    files: lines(
      "let x = [[1], [2]]",
      returning(5, "x = [[10], [20]]"),
      `x[${KEY}][0] += g()`,
      json("x"),
      "exit",
    ),
    says: ["[[7],[20]]"],
    ending: "halted",
  },
  "an add whose first key shifts the root": {
    files: lines("let x = [[1], [2]]", `x[${KEY}].add(5)`, json("x"), "exit"),
    says: ["[[2,5]]"],
    ending: "halted",
  },
  "an add whose argument waits": {
    files: lines(
      "let x = [[1], [2]]",
      returning(5, "wait 1 s"),
      TICK,
      `x[${KEY}].add(g())`,
      json("x"),
      "exit",
    ),
    says: ["tick", "[[2,5]]"],
    ending: "halted",
  },
  "an add a step after the key": {
    files: lines("let x = [[[1]], [[2], [3]]]", `x[${KEY}][1].add(9)`, json("x"), "exit"),
    says: ["[[[2],[3,9]]]"],
    ending: "halted",
  },
  "an add in a loop whose second round's position is gone": {
    files: lines(
      "let x = [[1], [2], [3]]",
      "for k in [1, 2] {",
      `    x[${KEY}].add(k)`,
      "}",
      json("x"),
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:3",
  },
  "a read-only method: the key, then the root as it is": {
    files: lines("let x = [[1], [2]]", `say x[${KEY}].contains(2), instant`, "exit"),
    says: ["true"],
    ending: "halted",
  },
  "a read-only method whose key is nested": {
    files: lines("let x = [[1], [2]]", `say x[[0][${KEY}]].contains(2), instant`, "exit"),
    says: ["true"],
    ending: "halted",
  },
  "a read-only method whose key is in an otherwise": {
    files: lines(
      "let x = [[1], [2]]",
      `say x[null otherwise (${KEY})].contains(2), instant`,
      "exit",
    ),
    says: ["true"],
    ending: "halted",
  },
  "a read-only method whose key is a lazy default": {
    files: lines(
      "let x = [[1], [2]]",
      `say x[[0].get(5, default: ${KEY})].contains(2), instant`,
      "exit",
    ),
    says: ["true"],
    ending: "halted",
  },
};

test("a path whose first key may change a value is used where it leads, as V30 §5 says, also restored at each stop", async () => {
  await assertStatedPlays(ROWS);
});

/** `x`, three rows whose first starts with 11: the key `x.removeFirst().first - 11` removes it and gives 0. */
const ELEVEN = "[[11], [22], [33]]";
const FIRST = "x.removeFirst().first - 11";

// A position resolved before a stop and gone when the path is used after it; an assignment's type check.
const AT_USE: Readonly<Record<string, StatedPlay>> = {
  // V30 §5: "A step that was there and is gone when the path is used is the same error then"; the say after it
  // does not run.
  "a right side that empties the list after a stop, the position gone at use": {
    files: lines(
      `let x = ${ELEVEN}`,
      returning(91, "wait 1 s", "x = []"),
      `x[${FIRST}][0] = g()`,
      'say "after", instant',
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:7",
  },
  // `x` is `list[list[integer]]` and the host's `unknownValue` is text: the store's check fails (`TSR058`), nothing
  // stored.
  "a value that does not fit the element's type": {
    files: lines(
      `global x: list[list[integer]] = ${ELEVEN}`,
      `x[${FIRST}][0] = unknownValue`,
      'say "after", instant',
      "exit",
    ),
    fresh: { globals: { unknownValue: "bad" } },
    says: [],
    ending: "TSR058 at main.tease:2",
    globals: {
      x: {
        kind: "list",
        items: [
          { kind: "list", items: [22] },
          { kind: "list", items: [33] },
        ],
      },
      unknownValue: "bad",
    },
  },
};

test("such a path is checked where it is used, plainly, restored, forked and forked at each stop", async () => {
  await assertStatedPlays(AT_USE, FORKED);
});

// V30 §5: each step is checked when its key has been evaluated, so a receiver that cannot be indexed fails after its key
// ran. `let`, not `say`: a failing say gives back what its expression changed.
const KEY_FIRST: Readonly<Record<string, StatedPlay>> = {
  "a read's key runs before its receiver fails": {
    files: lines("global k = [0, 1]", "let result = external[k.removeFirst()]", "exit"),
    fresh: { globals: { external: 0 } },
    says: [],
    ending: "TSR008 at main.tease:2",
    globals: { k: { kind: "list", items: [1] }, external: 0 },
  },
  "a read-only method's receiver key runs before the receiver fails": {
    files: lines(
      "global k = [0, 1]",
      "let result = external[k.removeFirst()].contains(22)",
      "exit",
    ),
    fresh: { globals: { external: 0 } },
    says: [],
    ending: "TSR008 at main.tease:2",
    globals: { k: { kind: "list", items: [1] }, external: 0 },
  },
  "a key that fails is its own fault, not its receiver's": {
    files: lines("let result = external[missing[0]]", "exit"),
    fresh: { globals: { external: 0, missing: { kind: "list", items: [] } } },
    says: [],
    ending: "TSR025 at main.tease:1",
    globals: { external: 0, missing: { kind: "list", items: [] } },
  },
};

test("an index's receiver is checked after its key, as V30 §5 says, also restored", async () => {
  await assertStatedPlays(KEY_FIRST);
});

test("a store's random key draws before its receiver fails, as one written draw does", async () => {
  const states: unknown[] = [];
  for (const source of [
    "external[randomInteger(0..=1)][0] = 91",
    "let one = randomInteger(0..=1)",
  ]) {
    const plan = compileProject([{ path: "main.tease", source: `${source}\nexit` }], {
      globals: ["external"],
    }).plan!;
    const side = await statedSide(
      generateJavaScript(plan),
      plan,
      { seed: 7, globals: { external: 0 } },
      {},
      { restoreAtStops: false, forkRestored: false, forkAtStops: false },
    );
    side.run();
    const { rng, failure } = side.state().snapshot;
    states.push(rng);
    assert.equal(failure?.code ?? null, states.length === 1 ? "TSR008" : null);
  }
  assert.deepEqual(states[0], states[1]);
});

test("a random selector after such a key draws once, as one written draw does", async () => {
  // V30 §5: `random()` draws once when the path is resolved; the number drawn next is the same as after one written
  // draw from a range of two.
  const said: string[][] = [];
  for (const head of [
    "let x = [[[1], [1]], [[2], [2]]]\nx[x.removeFirst().length - 2].random()[0] = 0",
    "let one = randomInteger(0..=1)",
  ]) {
    const source = lines(head, "say randomInteger(0..=1000000), instant", "exit");
    const plan = compileProject([{ path: "main.tease", source }]).plan!;
    const side = await statedSide(
      generateJavaScript(plan),
      plan,
      { seed: 7 },
      {},
      { restoreAtStops: false, forkRestored: false, forkAtStops: false },
    );
    said.push(
      projectEvents(side.run().events).flatMap((event) =>
        typeof event === "object" && event !== null && !Array.isArray(event) && event.kind === "say"
          ? [String(event.text)]
          : [],
      ),
    );
  }
  assert.equal(said[0]!.length, 1);
  assert.deepEqual(said[0], said[1]);
});

const SPEAKER = lines("speaker dom {", "    tags: [[[1]], [[2]]]", "}");
/** `lead`, whose `matrix` is `m`, a second name for it, and the list `key`, as #3620's comment 30675 sets them. */
const LEAD = (m: string): string =>
  lines("speaker lead {", `    matrix: ${m}`, "}", "let alias = lead", "let key = [0]");
/** `alias.matrix.removeFirst().length - 1`: removes `lead.matrix`'s first row, gives 0. */
const MOVE = "alias.matrix.removeFirst().length - 1";
const ITEMS = (items: string): string =>
  lines("speaker dom {", `    items: ${items}`, "}", "let owner = dom");
/** `k[0][k.removeFirst().length - 1]` on `k = [[0], [1]]`: removes `[0]`, then reads `k[0]` as it is, `1`. */
const NESTED = lines("let x = [[1], [2]]", "let k = [[0], [1]]");
const NESTED_KEY = "k[0][k.removeFirst().length - 1]";
/** `source`, then `exit`, saying `says` and halting; its globals are the speakers it declares. */
const said = (source: string, ...says: readonly string[]): StatedPlay => ({
  files: lines(source, "exit"),
  says,
  ending: "halted",
  globals: Object.fromEntries(
    [...source.matchAll(/^speaker (\w+) \{$/gmu)].map(([, name]) => [
      name!,
      { kind: "speakerReference", identifier: name! },
    ]),
  ),
});

// Each step resolved when its key has been evaluated, in the values as they are then; the path used after the rest of
// its statement, from its root or the last speaker it reached (V30 §5, #3620).
const AFTER_STEP: Readonly<Record<string, StatedPlay>> = {
  "a read whose later key shifts an earlier step": said(
    lines("let x = [[11], [22]]", "say x[0][x.removeFirst().length - 1], instant"),
    "22",
  ),
  "a read-only method whose argument shifts its receiver": said(
    lines("let a = [[7], [20], [39]]", "say a[1].contains(a.removeFirst().first + 13), instant"),
    "false",
  ),
  "a read-only method whose argument shifts its receiver, from the first row": said(
    lines("let x = [[20], [39]]", "say x[0].contains(x.removeFirst().first), instant"),
    "false",
  ),
  "a read through a speaker's property whose later key shifts it": said(
    lines(
      "speaker lead {",
      "    matrix: [[11], [22]]",
      "}",
      "say lead.matrix[0][lead.matrix.removeFirst().length - 1], instant",
    ),
    "22",
  ),
  // "A step that was there and is gone ... is the same error then": the row `[MOVE]` goes on from is gone when it is
  // resolved; a `let` keeps what the key did, which a failing say gives back.
  "a read whose only row the key removes is that error then": {
    files: lines(
      LEAD("[[[[11]]]]").replace("let key", "global key"),
      `let result = (null otherwise [lead])[0].matrix[0][${MOVE}].first[key.removeFirst()]`,
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:6",
    globals: {
      lead: { kind: "speakerReference", identifier: "lead" },
      key: { kind: "list", items: [0] },
    },
  },
  // "`keys` and `values` are read where the path is used, as any property is."
  "a dict's keys as a receiver read after the argument": said(
    lines(
      'let d = dict { a: ["a"], b: ["b"] }',
      'say d.keys.contains(d.remove("a").first), instant',
    ),
    "false",
  ),
  "a dict's values as a receiver read after the argument": said(
    lines("let d = dict { a: [10], b: [20] }", 'say d.values.contains(d.remove("a")), instant'),
    "false",
  ),
  "a group around the earlier step": said(
    lines("let x = [[11], [22]]", "say (x[0])[x.removeFirst().length - 1], instant"),
    "22",
  ),
  "a set's member that is a speaker, its property after the key": said(
    lines(
      "speaker lead {",
      "    m: [[[10]], [[20]]]",
      "}",
      json("set[lead].first.m[0][lead.m.removeFirst().length - 1]"),
    ),
    "[20]",
  ),
  // #3369: a calculated root is a copy; a speaker it holds is gone on from live.
  "a calculated root holding a speaker, its list after the key": said(
    lines(
      SPEAKER,
      "say ([dom] otherwise [])[0].tags.first[[dom][0].tags.removeFirst().length - 1].contains(1), instant",
    ),
    "false",
  ),
  "a calculated root of lists, a copy when it is evaluated": said(
    lines("let x = [[1], [2]]", `say (x otherwise [])[${KEY}].contains(1), instant`),
    "true",
  ),
  "a calculated root holding a speaker, a found default as the key": said(
    lines(
      "speaker dom {",
      "    tags: [[[[1]]], [[[2]]]]",
      "}",
      "say ([dom] otherwise [])[0].tags.first[[[dom][0].tags.removeFirst().length - 1].get(0, default: 0)].first.contains(1), instant",
    ),
    "false",
  ),
  "a contextual speaker's selector before a lazy default that shifts it": said(
    lines(
      SPEAKER,
      "say as dom speaker.tags.first[abs([0].get(5, default: speaker.tags.removeFirst().length - 1))].contains(1), instant",
    ),
    "false",
  ),
  "a changing method from the contextual speaker, a selector before the key": said(
    lines(
      SPEAKER,
      "say as dom speaker.tags.first[speaker.tags.removeFirst().length - 1].removeFirst(), instant",
    ),
    "2",
  ),
  "a read-only method, an index before the key": said(
    lines("let x = [[[1]], [[2]]]", `say x[0][${KEY}].contains(1), instant`),
    "false",
  ),
  "a read-only method, a selector before the key": said(
    lines("let x = [[[1]], [[2]]]", `say x.first[${KEY}].contains(1), instant`),
    "false",
  ),
  "a store, a field before the key": said(
    lines("let a = { b: [[1], [2]] }", "a.b[a.b.removeFirst().length - 1][0] = 5", json("a")),
    '{"b":[[5]]}',
  ),
  "a store, an index and last after the key": said(
    lines("let x = [[[[10]]], [[[20], [30]]]]", `x[0][${KEY}].last[0] = 99`, json("x")),
    "[[[[20],[99]]]]",
  ),
  "a +=, the key's row read after it": said(
    lines("let x = [[[1]], [[2], [3]]]", "x[0][x.removeFirst().length][0] += 5", json("x")),
    "[[[2],[8]]]",
  ),
  "an add, an index before the key": said(
    lines("let x = [[[1]], [[2], [3]]]", "x[0][x.removeFirst().length].add(9)", json("x")),
    "[[[2],[3,9]]]",
  ),
  "an add, a speaker's name and its property before the key": said(
    lines(SPEAKER, "dom.tags[dom.tags.removeFirst().length - 1].add([5])", json("dom.tags")),
    "[[[2],[5]]]",
  ),
  "a store from a call's result holding a speaker": said(
    lines(
      SPEAKER,
      "function pick {",
      "    return [dom]",
      "}",
      "pick()[0].tags[dom.tags.removeFirst().length - 1][0][0] = 5",
      json("dom.tags"),
    ),
    "[[[5]]]",
  ),
  "an add whose argument shifts its receiver through a second name": said(
    lines(
      ITEMS("[[1], [2]]"),
      "dom.items[0].add(owner.items.removeFirst().length)",
      json("dom.items"),
    ),
    "[[2,1]]",
  ),
  "an add whose argument shifts its receiver, from a variable": said(
    lines("let a = [[1], [2]]", "a[0].add(a.removeFirst().length)", json("a")),
    "[[2,1]]",
  ),
  "an add whose argument removes its receiver's only row is that error at use": {
    files: lines(
      ITEMS("[[1]]"),
      "dom.items[0].add(owner.items.removeFirst().length)",
      json("dom.items"),
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:5",
    globals: { dom: { kind: "speakerReference", identifier: "dom" } },
  },
  "an add after a called key, its argument shifting the receiver": said(
    lines(
      ITEMS("[[1], [2]]"),
      "function firstKey {",
      "    return 0",
      "}",
      "dom.items[firstKey()].add(owner.items.removeFirst().length)",
      json("dom.items"),
    ),
    "[[2,1]]",
  ),
  // The host's `[5, [10]]`: `x[0]` is no list before the key and is one after it, checked then.
  "a key that leaves the receiver a list where it was none": {
    files: lines("let x = h", "say x[0][x.removeFirst() - 5], instant", "exit"),
    fresh: { globals: { h: { kind: "list", items: [5, { kind: "list", items: [10] }] } } },
    says: ["10"],
    ending: "halted",
    globals: { h: { kind: "list", items: [5, { kind: "list", items: [10] }] } },
  },
  // A read nested in another path's key gives that path the position V30 §5 gives it (#3620's comment 2026-11-22).
  "a key that is such a read": said(lines(NESTED, `say ${NESTED_KEY}, instant`), "1"),
  "a terminal index whose key is such a read": said(
    lines(NESTED, `x[${NESTED_KEY}] = [9]`, json("x")),
    "[[1],[9]]",
  ),
  "a read whose key is such a read": said(lines(NESTED, json(`x[${NESTED_KEY}]`)), "[2]"),
  "a right side that is such a read": said(
    lines(NESTED, `x[1] = [${NESTED_KEY}]`, json("x")),
    "[[1],[1]]",
  ),
  "a prepared prefix whose key is such a read": said(
    lines(NESTED, `x[${NESTED_KEY}][0] = 9`, json("x")),
    "[[1],[9]]",
  ),
  // A step before a later key that removes its row is that error when the later step is resolved, before the next key.
  "a step before the key gone when the next step is resolved": {
    files: lines(
      "let x = [[[[1]], [[2]]], [[[3]]]]",
      "global effects = [0]",
      "x[0][x.removeFirst().length - 1][effects.removeFirst()][0] = 9",
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:3",
    globals: { effects: { kind: "list", items: [0] } },
  },
};

test("a path whose later key or argument changes an earlier step is used where it leads, as V30 §5 says, also restored", async () => {
  await assertStatedPlays(AFTER_STEP);
});

/** `rhs()`: says `rhs`, waits 1 s and returns 9. */
const RHS = lines("function rhs {", '    say "rhs", instant', "    wait 1 s", "    return 9", "}");

// The same across a stop: a right side or an argument that waits, a key whose called part waits.
const ACROSS_STOPS: Readonly<Record<string, StatedPlay>> = {
  "a store whose right side waits, last after the key": said(
    lines("let x = [[[[10]]], [[[20], [30]]]]", RHS, `x[0][${KEY}].last[0] = rhs()`, json("x")),
    "rhs",
    "[[[[20],[9]]]]",
  ),
  "a store whose right side waits, the key's row after it": said(
    lines("let x = [[[1]], [[2], [3]]]", RHS, "x[0][x.removeFirst().length][0] = rhs()", json("x")),
    "rhs",
    "[[[2],[9]]]",
  ),
  "an add whose argument waits, an index before the key": said(
    lines(
      "let x = [[[1]], [[2], [3]]]",
      returning(9, "wait 1 s"),
      "x[0][x.removeFirst().length].add(g())",
      json("x"),
    ),
    "[[[2],[3,9]]]",
  ),
  "an add whose argument waits, then shifts its receiver": said(
    lines(
      ITEMS("[[1], [2]]"),
      "function waitValue {",
      "    wait 1 s",
      "    return 0",
      "}",
      "dom.items[0].add(waitValue() + owner.items.removeFirst().length)",
      json("dom.items"),
    ),
    "[[2,1]]",
  ),
  "a store whose called key waits, then its rest shifts the root": said(
    lines(
      "let x = [[1], [2]]",
      "function p {",
      "    wait 1 s",
      "    return 0",
      "}",
      `x[p() + (${KEY})][0] = 9`,
      json("x"),
    ),
    "[[9]]",
  ),
};

test("such a path across a stop is used where it leads, plainly, restored and forked", async () => {
  await assertStatedPlays(ACROSS_STOPS, FORKED);
});

/** A function `name` of `body`. */
const fn = (name: string, ...body: readonly string[]): string =>
  lines(`function ${name} {`, ...body.map((line) => `    ${line}`), "}");
const DRAW = "randomInteger(0..=1)";

/**
 * A part the lowering lifts out of a key or an argument, for the collection `c`: it empties `c` and gives 0; `settles`
 * where the part alone is a value already evaluated (`settled`).
 */
interface Lifted {
  readonly head: readonly string[];
  readonly part: string;
  readonly presses?: readonly number[];
  readonly settles: boolean;
}

/**
 * One part per schedule the lowering's lifted parts hand their consumer (`src/compiler/lowering`): instructions within
 * the instant (an author call; a lazy default, whose task runs only when the lookup owes it); a stop in the part itself
 * (an author call that waits; an ask, as a storage write or a waiting say stops, here after an operand stored before
 * it); another block run during that stop (a button's, a timer's, a media's finish block).
 */
const LIFTED = (c: string): Readonly<Record<string, Lifted>> => ({
  "an author call": {
    head: [fn("emptied", `${c}.clear()`, "return 0")],
    part: "emptied()",
    settles: true,
  },
  "a lazy default's task": {
    head: [fn("emptied", `${c}.clear()`, "return 0")],
    part: "[0].get(1, default: emptied())",
    settles: true,
  },
  "an author call that waits": {
    head: [fn("emptied", `${c}.clear()`, "wait 1 s", "return 0")],
    part: "emptied()",
    settles: true,
  },
  "an ask after a stored operand": {
    head: [],
    part: `(${c}.clear() otherwise 0) + (askInteger "Row?")`,
    settles: false,
  },
  "a button pressed during an ask": {
    head: [`showPermanentButton "Clear" {\n    ${c}.clear()\n}`],
    part: '(askInteger "Row?")',
    presses: [1],
    settles: true,
  },
  "a timer's block during a wait": {
    head: [`timer async hidden 500 ms {\n    ${c}.clear()\n}`, fn("later", "wait 1 s", "return 0")],
    part: "later()",
    settles: true,
  },
  "a media's finish block during a wait": {
    head: [fn("later", "wait 6 s", "return 0")],
    part: `({ sound: playAudio async "a.mp3" {\n    finish {\n        ${c}.clear()\n    }\n}, key: later() }).key`,
    settles: false,
  },
});

/**
 * Whether the keys and eager arguments `plan` leaves after a prepared reference are values already evaluated (a lazy
 * `default:` is not one), or `null` where no step or call consumes one.
 */
function consumedSettled(plan: InstructionPlan): boolean | null {
  let found: boolean | null = null;
  for (const instruction of plan.instructions) {
    const pending = [...instructionExpressions(instruction)];
    for (let node = pending.pop(); node !== undefined; node = pending.pop()) {
      pending.push(...evaluatedChildren(node));
      let consumed: readonly ExpressionPlan[] | null = null;
      if (node.kind === "index" && node.object.kind === "preparedReference")
        consumed = [node.index];
      else if (
        node.kind === "call" &&
        node.callee.kind === "property" &&
        node.callee.object.kind === "preparedReference"
      ) {
        const lazy = lazyDefaultArgumentIndex(node);
        consumed = node.arguments.filter((_, at) => at !== lazy).map((argument) => argument.value);
      }
      if (consumed !== null) found = (found ?? true) && consumed.every(settled);
    }
  }
  return found;
}

/** A play's says, its fault's code or `halted`, and its generator's state. */
interface Ended {
  readonly says: readonly unknown[];
  readonly ending: string;
  readonly rng: unknown;
}

/** `source`, then `exit`, compiled once and played on generated code in each of `ways` at seed 7. */
async function playedWays(
  source: string,
  presses: readonly number[] = [],
  ways: Partial<typeof FORKED> = FORKED,
): Promise<{ readonly plan: InstructionPlan; readonly plays: Readonly<Record<string, Ended>> }> {
  const result = compileProject([{ path: "main.tease", source: `${source}\nexit` }]);
  assert.deepEqual(
    result.diagnostics.filter((diagnostic) => diagnostic.severity === "error"),
    [],
    source,
  );
  const plan = result.plan!;
  const program = generateJavaScript(plan);
  const plays: Record<string, Ended> = {};
  for (const [suffix, way] of Object.entries(ways)) {
    const side = await statedSide(program, plan, { seed: 7 }, {}, way);
    const { says, ending } = played(side, { presses });
    plays[suffix] = { says, ending: ending.split(" ")[0]!, rng: side.state().snapshot.rng };
  }
  return { plan, plays };
}

test("a prepared part is consumed after the work its step or call still owes, and no later, for every lifted part", async () => {
  // V30 §5: the path was resolved while its row existed; what the key or the eager arguments still owe after the lifted
  // part (a draw) runs before the path is walked again or used, which then fails; a control owing no draw leaves the
  // generator as it was, through the settled branch where its part `settles`. An outer key's draw stays after the inner
  // read, and a lazy default after the lookup, which it follows only when the lookup owes it.
  const plain = { "": FORKED[""] };
  const once = (await playedWays(`say ${DRAW}, instant`, [], plain)).plays[""]!;
  const fresh = (await playedWays("let none = 0", [], plain)).plays[""]!.rng;
  const drawn = once.rng;
  const rows: [
    name: string,
    source: string,
    presses: readonly number[],
    settles: boolean,
    Ended,
  ][] = [];
  // An ask says its prompt before the play faults.
  const fault = (rng: unknown, says: readonly string[] = []): Ended => ({
    says,
    ending: "TSR025",
    rng,
  });
  for (const [kind, { head, part, presses = [], settles }] of Object.entries(LIFTED("x"))) {
    const prompt = part.includes("askInteger") ? ["Row?"] : [];
    for (const [consumer, data, use] of [
      ["an index read", "global x = [[11]]", (k: string) => `let result = x[0][${k}]`],
      ["a path extended from it", "global x = [[[11]]]", (k: string) => `x[0][${k}][0] = 9`],
      ["a method's receiver", "global x = [[11]]", (k: string) => `x[0].add(${k})`],
    ] as const) {
      const source = (k: string) => lines(data, ...head, use(k));
      rows.push([
        `${consumer}, ${kind}, owing a draw`,
        source(`${part} + ${DRAW}`),
        presses,
        false,
        fault(drawn, prompt),
      ]);
      rows.push([
        `${consumer}, ${kind}, owing no draw`,
        source(part),
        presses,
        settles,
        fault(fresh, prompt),
      ]);
    }
    const outer = lines("global x = [[[11]]]", ...head, `let result = x[0][${part}][${DRAW}]`);
    rows.push([
      `an outer key's inner read, ${kind}`,
      outer,
      presses,
      settles,
      fault(fresh, prompt),
    ]);
  }
  for (const [kind, { head, part, presses = [], settles }] of Object.entries(LIFTED("w"))) {
    const prompt = part.includes("askInteger") ? ["Row?"] : [];
    const source = (later: string) =>
      lines('global w = ["abc"]', ...head, `let result = w[0].substring(${part}, ${later})`);
    rows.push([
      `a later eager argument, ${kind}, owing a draw`,
      source(DRAW),
      presses,
      false,
      fault(drawn, prompt),
    ]);
    rows.push([
      `a later eager argument, ${kind}, owing a literal`,
      source("1"),
      presses,
      settles,
      fault(fresh, prompt),
    ]);
  }
  // The lookup in a `let`, so that a failing one rolls nothing back; its value said after it.
  const lookup = (head: string, at: string) =>
    lines(
      "global g = [[20]]",
      head,
      `let result = g[0].get(${at}, default: ${DRAW})`,
      "say result, instant",
    );
  const position = fn("position", "wait 1 s", "return 0");
  const emptied = fn("emptied", "g.clear()", "return 0");
  rows.push(
    [
      "a lazy default the lookup does not owe, after a bare position",
      lookup(position, "position()"),
      [],
      true,
      { says: ["20"], ending: "halted", rng: fresh },
    ],
    [
      "a lazy default the lookup does not owe",
      lookup(position, "position() + 0"),
      [],
      false,
      { says: ["20"], ending: "halted", rng: fresh },
    ],
    [
      "a lazy default the lookup owes",
      lookup(position, "position() + 1"),
      [],
      false,
      { ...once, ending: "halted" },
    ],
    [
      "a lazy default after a lifted part removed the row",
      lookup(emptied, "emptied() + 0"),
      [],
      false,
      fault(fresh),
    ],
  );
  for (const [name, source, presses, settles, expected] of rows) {
    const { plan, plays } = await playedWays(source, presses);
    assert.equal(consumedSettled(plan), settles, `${name}: the branch its key takes`);
    for (const [suffix, play] of Object.entries(plays))
      assert.deepEqual(play, expected, `${name}${suffix}`);
  }
});
