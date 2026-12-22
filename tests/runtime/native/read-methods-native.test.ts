import assert from "node:assert/strict";
import test from "node:test";
import {
  readCollection,
  readNativeCollection,
} from "../../../src/runtime/values/collection-operations.js";
import type { NativeSetView } from "../../../src/runtime/native/values/native-value.js";
import type { SerializableRuntimeValue } from "../../../src/values/value-shapes.js";
import { playToEnd, playValid } from "../../helpers/runtime/emitted-play.js";

// #6038: reading methods borrow native operands. V30 gives the keeper its own value ("List assignment uses copy
// semantics", `take` and the others "return a new collection"). Sets find members by `==` through one key
// ("`set[[1, 2], [1, 2]]` has one member"). Each expected text is written from those sentences.

test("a reading method's result shares no part with its receiver or argument", () => {
  const { status, said } = playValid(`function change(rows) {
  rows[0][0] = 5
}
let grid = [[1], [2]]
change(grid.take(1))
let top = grid.take(1)
top[0][0] = 9
let tail = grid.takeLast(1)
tail[0][0] = 8
let extra = [[3]]
let both = grid.union(extra)
both[2][0] = 7
say "\${grid == [[1], [2]]} \${top == [[9]]} \${tail == [[8]]} \${extra == [[3]]} \${both == [[1], [2], [7]]}"
let groups = set[[1], [2]]
let listed = groups.toList()
listed[0][0] = 5
let pairs = [[1], [1], [4]]
let kept = pairs.toSet()
say "\${groups.contains([1])} \${groups.contains([5])} \${pairs == [[1], [1], [4]]} \${kept.contains([1])} \${kept.toList().length}"
let second = grid.get(1, default: [0])
let before = second == [2]
second[0] = 4
say "\${before} \${grid == [[1], [2]]}"
exit`);
  assert.equal(status, "halted");
  assert.deepEqual(said, ["true true true true true", "true false true true 2", "true true"]);
});

// V30 §5: an operand is read when it is evaluated. The results below are used only after a later operand waits and then
// changes, in place, the list they were read from; each keeps what it read. Played across the wait, and restored and
// forked there.
test("a reading method's result used after a later wait and change keeps what it read", async () => {
  const { said } = await playToEnd(`let grid = [[1], [2]]
function later {
  wait 1 s
  grid[0][0] = grid[0][0] + 1
  return 0
}
let read = { top: grid.take(1), unique: grid.toSet(), joined: grid.union([[5]]), first: grid.get(0, default: [0]), n: later() }
say "\${read.top == [[1]]} \${read.unique == set[[1], [2]]} \${read.joined == [[1], [2], [5]]} \${read.first == [1]}"
say "\${grid.take(1)[0]} \${later()} \${grid[0]}"
exit`);
  assert.deepEqual(said, ["true true true true", "2 0 3"]);
});

test("sets find members by == through one key, short or hashed", () => {
  const { status, said } =
    playValid(`let long = "a name longer than the exact key length of thirty-two"
let objects = set[{ a: 1, b: [2, 3] }, { b: [2, 3], a: 1 }, { a: 1, b: [3, 2] }]
let named = set[{ name: long, n: 1 }, { n: 1, name: long }]
let nested = set[set[1, 2], set[2, 1], set[3]]
let keyed = set[dict{ "x": [0] }, dict{ "x": [-0] }]
say "\${objects.toList().length} \${named.toList().length} \${named.contains({ n: 1, name: long })} \${nested.toList().length} \${keyed.toList().length} \${[set[2, 1]].indexOf(set[1, 2])} \${[[1], [2]].count([2])}"
let shared = objects.intersection([{ b: [3, 2], a: 1 }, { a: 2, b: [9] }])
say "\${shared.toList().length} \${objects.difference(shared).toList().length}"
exit`);
  assert.equal(status, "halted");
  assert.deepEqual(said, ["2 1 true 2 1 0 1", "1 1"]);
});

// V30 §35: `sort` orders numbers, text, durations, angles or date and time values; a list that holds a list at run time
// stops with the rule the compiler states.
test("sort stops on a list that holds a list at run time", () => {
  const { status, failure } = playValid("let xs = [hostValue]\nxs.sort()\nexit", {
    globals: { hostValue: { kind: "list", items: [1] } },
    warnings: ["TSV043"],
  });
  assert.equal(status, "failed");
  assert.equal(failure?.code, "TSV043");
  assert.equal(
    failure?.message,
    "sort() sorts numbers, text, durations, angles, or date and time values, not a list.",
  );
});

// The compiler reads a known list or set through `readCollection`, on canonical values as they are (V30 §16: `get`
// gives the item at its index, its default where there is none).
test("the compiler's reader gives get(1)'s item, owes get(2)'s default, and finds a known set's member", () => {
  const span = { so: 0, sl: 0, sc: 0, eo: 0, el: 0, ec: 0 };
  const rows = {
    kind: "list" as const,
    items: [
      { kind: "list" as const, items: [1] },
      { kind: "list" as const, items: [2] },
    ],
  };
  assert.deepEqual(readCollection(rows, "get", [1], {}, true, span, String), {
    kind: "list",
    items: [2],
  });
  assert.equal(readCollection(rows, "get", [2], {}, true, span, String), undefined);
  const members = { kind: "set" as const, items: rows.items };
  assert.equal(
    readCollection(members, "contains", [{ kind: "list", items: [2] }], {}, false, span, String),
    true,
  );
});

// #6038's reading rule (96751): once a receiver and its arguments are known, a read does only the work its method calls
// for: `take` and `takeLast` read the rows they select, a search stops at its match, and `==` rejects a row of another
// length before reading its items. The rows between count each item read: 16 of 64 items and one of one.
test("the compiler's reader reads no item of a row its method neither selects nor compares", () => {
  const span = { so: 0, sl: 0, sc: 0, eo: 0, el: 0, ec: 0 };
  let reads = 0;
  const counted = (length: number): { kind: "list"; items: number[] } => {
    const items: number[] = [];
    for (let index = 0; index < length; index += 1)
      Object.defineProperty(items, index, {
        enumerable: true,
        get: () => {
          reads += 1;
          return 3;
        },
      });
    return { kind: "list", items };
  };
  const first = { kind: "list" as const, items: [1] };
  const last = { kind: "list" as const, items: [2] };
  const between = [...Array.from({ length: 16 }, () => counted(64)), counted(1)];
  const rows = { kind: "list" as const, items: [first, ...between, last] };
  const read = (
    name: string,
    argument: number | typeof first,
  ): SerializableRuntimeValue | undefined =>
    readCollection(rows, name, [argument], {}, false, span, String);
  assert.deepEqual(read("take", 1), { kind: "list", items: [first] });
  assert.deepEqual(read("takeLast", 1), { kind: "list", items: [last] });
  assert.equal(read("contains", { kind: "list", items: [1] }), true);
  assert.equal(read("lastIndexOf", { kind: "list", items: [2] }), 18);
  assert.equal(reads, 0);
  // `count` compares every row: the one-item row between is compared, its item read once.
  assert.equal(read("count", { kind: "list", items: [2] }), 1);
  assert.equal(reads, 1);
});

test("a list search skips sets beside a shallow mismatch and indexes a matching query once per call", () => {
  const span = { so: 0, sl: 0, sc: 0, eo: 0, el: 0, ec: 0 };
  let lookups = 0;
  let visits = 0;
  // A set of one tag that counts its membership tests and its iterations.
  const tags = (): NativeSetView => ({
    kind: "set" as const,
    size: 1,
    has: (): boolean => {
      lookups += 1;
      return true;
    },
    *[Symbol.iterator](): Generator<string> {
      visits += 1;
      yield "x";
    },
  });
  const rows = [
    [[1], tags()],
    [[2], tags()],
  ];
  const needle = [[1, 2], tags()];
  for (const [name, answer] of [
    ["contains", false],
    ["indexOf", null],
    ["lastIndexOf", null],
    ["count", 0],
  ] as const)
    assert.equal(readNativeCollection(rows, name, [needle], {}, false, span, String), answer);
  assert.equal(lookups, 0);
  assert.equal(visits, 0);
  for (const [name, answer] of [
    ["contains", true],
    ["indexOf", 1],
    ["lastIndexOf", 1],
    ["count", 1],
  ] as const)
    assert.equal(readNativeCollection([tags(), "x"], name, ["x"], {}, false, span, String), answer);
  assert.equal(visits, 0);
  const query = tags();
  const matches = [tags(), tags()];
  for (let call = 1; call <= 2; call += 1) {
    assert.equal(readNativeCollection(matches, "count", [query], {}, false, span, String), 2);
    // Both rows and the query once per call. The query's own index stays cold.
    assert.equal(visits, 3 * call);
    assert.equal(lookups, 0);
  }
});
