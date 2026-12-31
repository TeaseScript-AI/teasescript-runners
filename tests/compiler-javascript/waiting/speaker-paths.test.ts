import assert from "node:assert/strict";
import baseTest from "node:test";

import { compileProject } from "../../../src/compiler.js";
import { generateJavaScript } from "../../../src/compiler/javascript/generate.js";
import { projectEvents } from "../../helpers/generated-play/record.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { assertStatedPlays, FORKED, lines, type StatedPlay, statedSide } from "./stated-plays.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// Paths that go on through a speaker's name past its property: a store, a join, a checked store and a changing method.
// Each row's says and ending are stated from V30 §5 ("A path is resolved once and used where it leads") and the error
// codes of `docs/runtime/ERRORS.md`.

/** `speaker dom` with each property line. */
const dom = (...properties: readonly string[]): string =>
  lines("speaker dom {", ...properties.map((property) => `    ${property}`), "}");
/** A say of `value` as JSON. */
const json = (value: string): string => `say toJson(${value}, files: false), instant`;
/** Each speaker's global, as `stated-plays.ts` projects it. */
const speakers = (...names: readonly string[]) =>
  Object.fromEntries(names.map((name) => [name, { kind: "speakerReference", identifier: name }]));
const DOM = speakers("dom");
/** `host`, whose `friends` holds `dom`, beside it. */
const HOST = lines(dom("items: [1]", "n: 0"), "speaker host {", "    friends: [dom]", "}");
const HOSTS = speakers("dom", "host");
/** `g`: empties `host.friends`, then returns `k`. */
const emptying = (k: number): string =>
  lines("function g {", "    host.friends = []", `    return ${String(k)}`, "}");
/** A timer whose block says `tick` at 0.5 s: before a later say only if the play waits there (V30 §27). */
const TICK = lines("timer async hidden 500 ms {", '    say "tick", instant', "}");

const ROWS: Readonly<Record<string, StatedPlay>> = {
  "a store past the property": {
    files: lines(dom("items: [1, 2]"), "dom.items[0] = 5", json("dom.items"), "exit"),
    says: ["[5,2]"],
    ending: "halted",
    globals: DOM,
  },
  "a store two steps past the property": {
    files: lines(dom("cfg: { a: [1, 2] }"), "dom.cfg.a[1] = 7", json("dom.cfg"), "exit"),
    says: ['{"a":[1,7]}'],
    ending: "halted",
    globals: DOM,
  },
  // V30 §5's examples, `a.b` as a speaker's property: `g()` replaces the list and returns 5.
  ...Object.fromEntries(
    [
      ["a store whose right side replaces the list", "dom.items[1] = g()", "[100,5,300]"],
      [
        "a += whose right side replaces the list, 20 read before",
        "dom.items[1] += g()",
        "[100,25,300]",
      ],
      ["an add whose argument replaces the list", "dom.items.add(g())", "[100,200,300,5]"],
    ].map(([name, statement, said]) => [
      name,
      {
        files: lines(
          dom("items: [10, 20, 30]"),
          "function g {",
          "    dom.items = [100, 200, 300]",
          "    return 5",
          "}",
          statement!,
          json("dom.items"),
          "exit",
        ),
        says: [said!],
        ending: "halted",
        globals: DOM,
      },
    ]),
  ),
  "a changing method on the property": {
    files: lines(dom("items: [1]"), "dom.items.add(2)", json("dom.items"), "exit"),
    says: ["[1,2]"],
    ending: "halted",
    globals: DOM,
  },
  "a join of the property": {
    files: lines(dom("items: [1]"), "dom.items += [2]", json("dom.items"), "exit"),
    says: ["[1,2]"],
    ending: "halted",
    globals: DOM,
  },
  "a join of an element of the property": {
    files: lines(dom("items: [1]"), "dom.items[0] += 4", json("dom.items"), "exit"),
    says: ["[5]"],
    ending: "halted",
    globals: DOM,
  },
  "joins on the speaker's own property": {
    files: lines(dom("n: 0"), "dom.n += 5", "dom.n -= 2", 'say "${dom.n}", instant', "exit"),
    says: ["3"],
    ending: "halted",
    globals: DOM,
  },
  "a checked store on the speaker's own property": {
    files: lines(dom("n: 0"), "dom.n = h", 'say "${dom.n}", instant', "exit"),
    fresh: { globals: { h: 3 } },
    says: ["3"],
    ending: "halted",
    globals: { ...DOM, h: 3 },
  },
  "a checked store past the property": {
    files: lines(dom("items: [1]"), "dom.items[0] = h", json("dom.items"), "exit"),
    fresh: { globals: { h: 3 } },
    says: ["[3]"],
    ending: "halted",
    globals: { ...DOM, h: 3 },
  },
  // The value does not fit `n` after the right side's wait (`TSR058`); only the tick during the wait is said.
  "a checked store whose right side waits, then gives another type": {
    files: lines(
      dom("n: 0"),
      "function rhs {",
      "    wait 1 s",
      "    return h",
      "}",
      TICK,
      "dom.n = rhs()",
      'say "${dom.n}", instant',
      "exit",
    ),
    fresh: { globals: { h: "a" } },
    says: ["tick"],
    ending: "TSR058 at main.tease:11",
    globals: { ...DOM, h: "a" },
  },
  // Each form used after a right side that waits, then replaces the list (or sets `n`) and returns 3.
  ...Object.fromEntries(
    [
      ["a store with a waiting right side", "dom.items[1] = g()", json("dom.items"), "[10,3]"],
      [
        "a += with a waiting right side, 1 read before",
        "dom.items[0] += g()",
        json("dom.items"),
        "[4,20]",
      ],
      ["an add with a waiting argument", "dom.items.add(g())", json("dom.items"), "[10,20,3]"],
      [
        "a join on the own property with a waiting right side, 0 read before",
        "dom.n += g()",
        'say "${dom.n}", instant',
        "3",
      ],
    ].map(([name, statement, say, said]) => [
      name,
      {
        files: lines(
          dom("items: [1, 2]", "n: 0"),
          "function g {",
          "    wait 1 s",
          "    dom.items = [10, 20]",
          "    dom.n = 10",
          "    return 3",
          "}",
          TICK,
          statement!,
          say!,
          "exit",
        ),
        says: ["tick", said!],
        ending: "halted",
        globals: DOM,
      },
    ]),
  ),
  // Per call, round and block: `[1]` gains 1 and 1, then 2 and 2; the timer's block stores 50 and adds 1 to `n`.
  "in a function, a loop's rounds and a timer's block": {
    files: lines(
      dom("items: [1]", "n: 0"),
      "function f(k) {",
      "    dom.items[0] += k",
      "    dom.items.add(k)",
      "}",
      "for x in [1, 2] {",
      "    f(x)",
      "}",
      "timer async hidden 1 s {",
      "    dom.items[1] = 50",
      "    dom.n += 1",
      "}",
      "wait 2 s",
      'say "${toJson(dom.items, files: false)} ${dom.n}", instant',
      "exit",
    ),
    says: ["[4,50,2] 1"],
    ending: "halted",
    globals: DOM,
  },
  // V30 §5: a speaker the path reaches while it is resolved stays the speaker it goes on from, whatever later happens
  // to the list it was reached through.
  "a store past a speaker crossed in the path": {
    files: lines(HOST, emptying(6), "host.friends[0].items[0] = g()", json("dom.items"), "exit"),
    says: ["[6]"],
    ending: "halted",
    globals: HOSTS,
  },
  "an add past a speaker crossed in the path": {
    files: lines(HOST, emptying(7), "host.friends[0].items.add(g())", json("dom.items"), "exit"),
    says: ["[1,7]"],
    ending: "halted",
    globals: HOSTS,
  },
  "a join past a speaker crossed in the path": {
    files: lines(HOST, emptying(2), "host.friends[0].n += g()", 'say "${dom.n}", instant', "exit"),
    says: ["2"],
    ending: "halted",
    globals: HOSTS,
  },
  "a join and a checked store past a crossed speaker": {
    files: lines(
      HOST,
      "host.friends[0].items += [2]",
      "host.friends[0].n = h",
      'say "${toJson(dom.items, files: false)} ${dom.n}", instant',
      "exit",
    ),
    fresh: { globals: { h: 3 } },
    says: ["[1,2] 3"],
    ending: "halted",
    globals: { ...HOSTS, h: 3 },
  },
  // V30 §5: a selector is resolved to a position, or to the speaker it reaches, when the path is resolved.
  "first: a store past the speaker it reaches": {
    files: lines(HOST, emptying(7), "host.friends.first.items[0] = g()", json("dom.items"), "exit"),
    says: ["[7]"],
    ending: "halted",
    globals: HOSTS,
  },
  "last: a join past the speaker it reaches": {
    files: lines(
      HOST,
      emptying(4),
      "host.friends.last.n += g()",
      'say "${dom.n}", instant',
      "exit",
    ),
    says: ["4"],
    ending: "halted",
    globals: HOSTS,
  },
  "random: an add past the speaker it reaches": {
    files: lines(
      HOST,
      emptying(9),
      "host.friends.random().items.add(g())",
      json("dom.items"),
      "exit",
    ),
    says: ["[1,9]"],
    ending: "halted",
    globals: HOSTS,
  },
  "a set's first: the speaker it reaches": {
    files: lines(
      dom("items: [1]", "n: 0"),
      "speaker host {",
      "    members: set[dom]",
      "}",
      "host.members.first.items[0] = 4",
      "host.members.first.items.add(5)",
      "host.members.first.n += 3",
      'say "${toJson(dom.items, files: false)} ${dom.n}", instant',
      "exit",
    ),
    says: ["[4,5] 3"],
    ending: "halted",
    globals: HOSTS,
  },
  // V30 §5: a step that is an error when the path is resolved is that error then, before the right side runs.
  "a position missing when the path is resolved": {
    files: lines(
      dom("items: [1]"),
      "function loud {",
      '    say "ran", instant',
      "    return 1",
      "}",
      "dom.items[5] = loud()",
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:8",
    globals: DOM,
  },
  // V30 §5: a step that was there and is gone when the path is used is the same error then.
  "a position gone when the path is used": {
    files: lines(
      dom("items: [1, 2]"),
      "function g {",
      "    dom.items = [0]",
      "    return 3",
      "}",
      "dom.items[1] = g()",
      "exit",
    ),
    says: [],
    ending: "TSR025 at main.tease:8",
    globals: DOM,
  },
  // The final index is evaluated after `[0]` was resolved, in the list as it then is: `[[2]]`'s first gets 5.
  "a final index that shifts its own list": {
    files: lines(
      dom("items: [[1], [2]]"),
      "let owner = dom",
      "dom.items[0][owner.items.removeFirst().length - 1] = 5",
      json("dom.items"),
      "exit",
    ),
    says: ["[[5]]"],
    ending: "halted",
    globals: DOM,
  },
  // The argument's call removes the first element before the receiver is used: the element now first gains 1.
  "a changing method whose argument's call shifts its receiver": {
    files: lines(
      dom("items: [[1], [2]]"),
      "let owner = dom",
      "function g {",
      "    wait 1 s",
      "    return owner.items.removeFirst().length",
      "}",
      TICK,
      "dom.items[0].add(g())",
      json("dom.items"),
      "exit",
    ),
    says: ["tick", "[[2,1]]"],
    ending: "halted",
    globals: DOM,
  },
  // The runtime coordinator's acceptance list (#1695 cut 9b): facts `tests/runtime/v1/functions-checkpoint.test.ts`
  // held on the interpreter.
  "a store used after a call replaced or shifted what it goes through": {
    files: lines(
      "speaker vera {",
      "    config: { value: 0 }",
      "    items: [{ value: 0 }, { value: 1 }]",
      "}",
      "let alias = vera",
      "function replaceConfig {",
      "    alias.config = { value: 2 }",
      "    return 7",
      "}",
      "function shiftItems {",
      "    alias.items.removeFirst()",
      "    return 9",
      "}",
      "vera.config.value = replaceConfig()",
      "vera.items[0].value = shiftItems()",
      'say "${vera.config.value}:${vera.items[0].value}", instant',
      "exit",
    ),
    says: ["7:9"],
    ending: "halted",
    globals: speakers("vera"),
  },
  "a prepared position used after the call shifted its list": {
    files: lines(
      "let direct = [{ value: 0 }, { value: 1 }, { value: 2 }]",
      "speaker vera {",
      "    items: [{ value: 0 }, { value: 1 }]",
      "}",
      "let alias = vera",
      "function removeMiddle {",
      "    direct.remove({ value: 1 })",
      "    return 8",
      "}",
      "function shiftAlias {",
      "    alias.items.removeFirst()",
      "    return 9",
      "}",
      "let positions = [{ value: 0 }, { value: 1 }, { value: 2 }]",
      "function removePosition {",
      "    positions.removeAt(0)",
      "    return 6",
      "}",
      "direct[1].value = removeMiddle()",
      "vera.items[0].value = shiftAlias()",
      "positions[1].value = removePosition()",
      'say "${direct[1].value}:${vera.items[0].value}:${positions[1].value}", instant',
      "exit",
    ),
    says: ["8:9:6"],
    ending: "halted",
    globals: speakers("vera"),
  },
  ...Object.fromEntries(
    [
      [
        "an add past the speaker reached through a value, its holder replaced",
        "box.who.roles.values[0].items.add(change())",
        "[1,5] [2]",
      ],
      [
        "a store past the speaker reached through a value, its holder replaced",
        "box.who.roles.values[0].items = [change()]",
        "[5] [2]",
      ],
    ].map(([name, statement, said]) => [
      name,
      {
        files: lines(
          "speaker vera {",
          "    items: [1]",
          "}",
          "speaker anna {",
          "    items: [2]",
          "}",
          "speaker dora {",
          "    roles: dict{ boss: vera }",
          "}",
          "let box = { who: dora }",
          "function change {",
          "    box = { who: anna }",
          "    dora.roles.clear()",
          "    wait 1 s",
          "    return 5",
          "}",
          TICK,
          statement!,
          'say "${toJson(vera.items, files: false)} ${toJson(anna.items, files: false)}", instant',
          "exit",
        ),
        says: ["tick", said!],
        ending: "halted",
        globals: speakers("vera", "anna", "dora"),
      },
    ]),
  ),
};

test("paths on through a speaker's name are used where they lead, as V30 §5 says, also restored at each stop", async () => {
  await assertStatedPlays(ROWS);
});

// The same from the contextual `speaker`, which V30 §37 gives in a say as the say's `as` speaker or the default one;
// no store or standalone call can start with it (`TSP003`), so a changing method in a say is its path. Each row is
// stated from V30 §37 and V30 §5.
/** `dom`, whose `items` is `[1, 2]`, `lists` `[[1], [2]]` and `waits` `[0 s, 1 s]`. */
const LISTED = dom("items: [1, 2]", "lists: [[1], [2]]", "waits: [0 s, 1 s]");
/** `g`: waits 1 s, runs `change`, then returns `k`. */
const waiting = (change: string, k: number): string =>
  lines("function g {", "    wait 1 s", `    ${change}`, `    return ${String(k)}`, "}");
const CONTEXTUAL: Readonly<Record<string, StatedPlay>> = {
  "a changing method on the say's speaker's own property": {
    files: lines(
      LISTED,
      "say as dom speaker.items.removeFirst(), instant",
      json("dom.items"),
      "exit",
    ),
    says: ["1", "[2]"],
    ending: "halted",
    globals: DOM,
  },
  "a changing method a step past the property": {
    files: lines(
      LISTED,
      "say as dom speaker.lists[1].removeFirst(), instant",
      json("dom.lists"),
      "exit",
    ),
    says: ["2", "[[1],[]]"],
    ending: "halted",
    globals: DOM,
  },
  "a changing method past a list selector": {
    files: lines(
      LISTED,
      "say as dom speaker.lists.last.removeFirst(), instant",
      json("dom.lists"),
      "exit",
    ),
    says: ["2", "[[1],[]]"],
    ending: "halted",
    globals: DOM,
  },
  "a changing method in the say's text": {
    files: lines(
      LISTED,
      'say as dom "got ${speaker.items.removeFirst()}", instant',
      json("dom.items"),
      "exit",
    ),
    says: ["got 1", "[2]"],
    ending: "halted",
    globals: DOM,
  },
  "the default speaker, set before a wait": {
    files: lines(
      LISTED,
      "speaker dom",
      TICK,
      "wait 1 s",
      "say speaker.items.removeFirst(), instant",
      json("dom.items"),
      "exit",
    ),
    says: ["tick", "1", "[2]"],
    ending: "halted",
    globals: DOM,
  },
  "in a function's body": {
    files: lines(
      LISTED,
      "function f {",
      "    say as dom speaker.lists[0].removeFirst(), instant",
      "}",
      "f()",
      json("dom.lists"),
      "exit",
    ),
    says: ["1", "[[],[2]]"],
    ending: "halted",
    globals: DOM,
  },
  "in a loop": {
    files: lines(
      LISTED,
      "for k in [1, 2] {",
      "    say as dom speaker.items.removeFirst(), instant",
      "}",
      json("dom.items"),
      "exit",
    ),
    says: ["1", "2", "[]"],
    ending: "halted",
    globals: DOM,
  },
  "in a timer's block": {
    files: lines(
      LISTED,
      "timer async hidden 1 s {",
      "    say as dom speaker.lists[1].removeFirst(), instant",
      "}",
      "wait 2 s",
      json("dom.lists"),
      "exit",
    ),
    says: ["2", "[[1],[]]"],
    ending: "halted",
    globals: DOM,
  },
  "through another speaker's list": {
    files: lines(
      HOST,
      "say as host speaker.friends[0].items.removeFirst(), instant",
      json("dom.items"),
      "exit",
    ),
    says: ["1", "[]"],
    ending: "halted",
    globals: HOSTS,
  },
  "through a set's first": {
    files: lines(
      dom("items: [1]"),
      "speaker host {",
      "    members: set[dom]",
      "}",
      "say as host speaker.members.first.items.removeFirst(), instant",
      json("dom.items"),
      "exit",
    ),
    says: ["1", "[]"],
    ending: "halted",
    globals: HOSTS,
  },
  "the player as the say's speaker": {
    files: lines(
      "player.items = [1, 2]",
      "say as player speaker.items.removeFirst(), instant",
      json("player.items"),
      "exit",
    ),
    says: ["1", "[2]"],
    ending: "halted",
    globals: speakers("player"),
  },
  "a position that is not there": {
    files: lines(LISTED, "say as dom speaker.lists[5].removeFirst(), instant", "exit"),
    says: [],
    ending: "TSR025 at main.tease:6",
    globals: DOM,
  },
  "in the say's pacing": {
    files: lines(
      LISTED,
      'say as dom "paced", speaker.waits.removeFirst()',
      "say dom.waits.length, instant",
      "exit",
    ),
    says: ["paced", "1"],
    ending: "halted",
    globals: DOM,
  },
  "a say used as a value": {
    files: lines(
      LISTED,
      "let m = say as dom (speaker.items.removeFirst(), instant)",
      json("dom.items"),
      "exit",
    ),
    says: ["1", "[2]"],
    ending: "halted",
    globals: DOM,
  },
  "no speaker in the message": {
    files: lines(LISTED, "say speaker.items.removeFirst(), instant", "speaker dom", "exit"),
    says: [],
    ending: "TSR071 at main.tease:6",
    globals: DOM,
  },
  "a waiting argument shifts the list after first resolved": {
    files: lines(
      dom("lists: [[1], [2], [3]]"),
      waiting("dom.lists.removeFirst()", 0),
      TICK,
      "say as dom speaker.lists.first.removeAt(g()), instant",
      json("dom.lists"),
      "exit",
    ),
    says: ["tick", "2", "[[],[3]]"],
    ending: "halted",
    globals: DOM,
  },
  "a waiting argument replaces the list": {
    files: lines(
      dom("lists: [[1], [2]]"),
      waiting("dom.lists = [[10], [20, 30]]", 1),
      TICK,
      "say as dom speaker.lists[1].removeAt(g()), instant",
      json("dom.lists"),
      "exit",
    ),
    says: ["tick", "30", "[[10],[20]]"],
    ending: "halted",
    globals: DOM,
  },
  "a speaker crossed, held while a waiting argument clears its holder": {
    files: lines(
      HOST,
      waiting("host.friends.clear()", 0),
      TICK,
      "say as host speaker.friends[0].items.removeAt(g()), instant",
      json("dom.items"),
      "say host.friends.length, instant",
      "exit",
    ),
    says: ["tick", "1", "[]", "0"],
    ending: "halted",
    globals: HOSTS,
  },
  "a random selector before a waiting argument that clears the holder": {
    files: lines(
      HOST,
      waiting("host.friends.clear()", 0),
      TICK,
      "say as host speaker.friends.random().items.removeAt(g()), instant",
      json("dom.items"),
      "exit",
    ),
    says: ["tick", "1", "[]"],
    ending: "halted",
    globals: HOSTS,
  },
};

test("paths on from the contextual speaker are used where they lead, as V30 §37 and V30 §5 say, also restored at each stop", async () => {
  await assertStatedPlays(CONTEXTUAL);
});

/** What each of `heads` says beside `host`, then a draw from a range of a million, played on generated code. */
async function draws(...heads: readonly string[]): Promise<string[][]> {
  const tail = ["say randomInteger(0..=1000000), instant", "exit"];
  const said: string[][] = [];
  for (const head of heads) {
    const source = lines(HOST, head, ...tail);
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
  return said;
}

test("a random selector on a speaker path draws once, as one written draw does", async () => {
  // V30 §5: `random()` draws once when the path is resolved; the number drawn next is the same as after one written
  // draw from a range of two.
  const said = await draws("host.friends.random().items.add(1)", "let one = randomInteger(0..=1)");
  assert.equal(said[0]!.length, 1);
  assert.deepEqual(said[0], said[1]);
});

test("a random selector on a path from the contextual speaker draws once, as one written draw does", async () => {
  const said = await draws(
    "say as host speaker.friends.random().items.removeFirst(), instant",
    "let one = randomInteger(0..=1)\nsay 1, instant",
  );
  assert.equal(said[0]!.length, 2);
  assert.deepEqual(said[0], said[1]);
});

/** The host's `h`: one object whose `b` is `[[7]]`, no speaker. */
const CARGO: SerializableRuntimeValue = {
  kind: "list",
  items: [
    {
      kind: "object",
      properties: [{ name: "b", value: { kind: "list", items: [{ kind: "list", items: [7] }] } }],
    },
  ],
};
const LEAD_OTHER = lines(
  "speaker lead {",
  "    b: [[21]]",
  "}",
  "speaker other {",
  "    b: [[31]]",
  "}",
);
const BOTH = 'say "${toJson(lead.b, files: false)} ${toJson(other.b, files: false)}", instant';
/** A function `name` of `body`. */
const fn = (name: string, ...body: readonly string[]): string =>
  lines(`function ${name} {`, ...body.map((line) => `    ${line}`), "}");
/** `key()` replaces `root` by `[lead]` and returns 0; `rhs()` replaces it by `[other]`, waits and returns 5. */
const replacing = (root: string): string =>
  lines(
    fn("firstKey", "return 0"),
    fn("key", `${root} = [lead]`, "return 0"),
    fn("rhs", `${root} = [other]`, "wait 1 s", "return 5"),
  );
/** `cargo` emptied after the say, so that no global holds a speaker in a list (its ID is the session's own). */
const EMPTIED = { kind: "list", items: [] };
const CARGO_GLOBALS = { ...speakers("lead", "other"), h: CARGO };
const HOST_CARGO = lines(
  LEAD_OTHER,
  "speaker host {",
  "    cargo: h",
  "}",
  replacing("host.cargo"),
);

// V30 §5: "A speaker that the path reaches while it is resolved stays the speaker it goes on from", also one its earlier
// part leads through when it is walked again after a key that changed it (#3643); the right side then replaces the root.
const CROSSED: Readonly<Record<string, StatedPlay>> = {
  "a variable's path that its called key leads through a speaker": {
    files: lines(
      LEAD_OTHER,
      "global cargo = h",
      replacing("cargo"),
      "cargo[0].b[key()].add(rhs())",
      BOTH,
      "cargo = []",
      "exit",
    ),
    fresh: { globals: { h: CARGO } },
    says: ["[[21,5]] [[31]]"],
    ending: "halted",
    globals: { ...CARGO_GLOBALS, cargo: EMPTIED },
  },
  ...Object.fromEntries(
    [
      ["an add", "host.cargo[0].b[key()].add(rhs())", "[[21,5]] [[31]]"],
      [
        "an add after a called first key",
        "host.cargo[firstKey()].b[key()].add(rhs())",
        "[[21,5]] [[31]]",
      ],
      ["a +=", "host.cargo[firstKey()].b[key()] += [rhs()]", "[[21,5]] [[31]]"],
      ["a store past the key", "host.cargo[firstKey()].b[key()][0] = rhs()", "[[5]] [[31]]"],
      ["a store at the key", "host.cargo[0].b[key()] = [rhs()]", "[[5]] [[31]]"],
    ].map(([name, statement, said]) => [
      `${name!} through a speaker's property that its called key leads through a speaker`,
      {
        files: lines(HOST_CARGO, statement!, BOTH, "exit"),
        fresh: { globals: { h: CARGO } },
        says: [said!],
        ending: "halted",
        globals: { ...CARGO_GLOBALS, ...speakers("host") },
      },
    ]),
  ),
  // The two controls: the speaker reached by the key's own step, and one met only where the path is used.
  "a speaker the key's own step reaches": {
    files: lines(
      LEAD_OTHER,
      "global cargo = h",
      fn("key", "cargo = [[lead]]", "return 0"),
      fn("rhs", "cargo = [other]", "wait 1 s", "return 5"),
      "cargo[0][key()].b[0].add(rhs())",
      BOTH,
      "cargo = []",
      "exit",
    ),
    fresh: { globals: { h: CARGO } },
    says: ["[[21,5]] [[31]]"],
    ending: "halted",
    globals: { ...CARGO_GLOBALS, cargo: EMPTIED },
  },
  "a speaker met only where the path is used": {
    files: lines(
      LEAD_OTHER,
      "global cargo = h",
      replacing("cargo"),
      "cargo[0].b[0][0] = rhs()",
      BOTH,
      "cargo = []",
      "exit",
    ),
    fresh: { globals: { h: CARGO } },
    says: ["[[21]] [[5]]"],
    ending: "halted",
    globals: { ...CARGO_GLOBALS, cargo: EMPTIED },
  },
  // An inline key that removes the first element walks the path again, through `lead`: at the store's separate key, and
  // inside the prefix a later step goes on from (#3643's inline witness).
  ...Object.fromEntries(
    [
      ["a store", " = [rhs()]", "[[5]] [[31]]"],
      ["a +=", " += [rhs()]", "[[21,5]] [[31]]"],
      ["a store past the key", "[0] = rhs()", "[[5]] [[31]]"],
    ].map(([name, tail, said]) => [
      `${name!} whose key's inline change leads the path through a speaker`,
      {
        files: lines(
          LEAD_OTHER,
          "global cargo = h",
          "cargo.add(lead)",
          fn("rhs", "cargo = [other]", "wait 1 s", "return 5"),
          `cargo[0].b[cargo.removeFirst().b.length - 1]${tail!}`,
          BOTH,
          "cargo = []",
          "exit",
        ),
        fresh: { globals: { h: CARGO } },
        says: [said!],
        ending: "halted",
        globals: { ...CARGO_GLOBALS, cargo: EMPTIED },
      },
    ]),
  ),
  // The key's called part waits, its inline tail removes `lead`: the path goes on from `other`, not `lead` or `third`.
  "a store whose final key waits, then removes the speaker it first led to": {
    files: lines(
      LEAD_OTHER,
      "speaker third {",
      "    b: [[41]]",
      "}",
      "global cargo = h",
      fn("key", "cargo = [lead, other]", "wait 1 s", "return 0"),
      fn("rhs", "cargo = [third]", "wait 1 s", "return 5"),
      "cargo[0].b[key() + cargo.removeFirst().b.length - 1] = [rhs()]",
      'say "${toJson(lead.b, files: false)} ${toJson(other.b, files: false)} ${toJson(third.b, files: false)}", instant',
      "cargo = []",
      "exit",
    ),
    fresh: { globals: { h: CARGO } },
    says: ["[[21]] [[5]] [[41]]"],
    ending: "halted",
    globals: { ...CARGO_GLOBALS, ...speakers("third"), cargo: EMPTIED },
  },
};

test("a speaker a path crosses while it is resolved stays its start, as V30 §5 says, also restored and forked", async () => {
  await assertStatedPlays(CROSSED, FORKED);
});
