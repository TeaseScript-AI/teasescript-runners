import assert from "node:assert/strict";
import { test } from "node:test";
import { coverage, owedList } from "./owed.mjs";
import { slotIn } from "./results.mjs";

/** An owed list of three sources over two shards, as an owed job writes one, each line replaceable. */
const list = ({ head = {}, shards, end = {} } = {}) => [
  { owed: { part: "packages", listed: 3, modes: ["m", "n"], sources: [a, b, c], ...head } },
  ...(shards ?? [
    { shard: { at: "0/2", sources: [a, c] } },
    { shard: { at: "1/2", sources: [b] } },
  ]),
  { end: { shards: 2, sources: 3, ...end } },
];
/** The ids of four packages, as the owed list holds them. */
const [a, b, c, d] = ["a", "b", "c", "d"].map((name) => JSON.stringify([0, name]));

test("owed: a whole list gives each source's units and each shard's sources", () => {
  const owed = owedList(list());
  assert.equal(owed.listed, 3);
  assert.deepEqual(
    [...owed.sources],
    [
      [a, [`${a}\tm`, `${a}\tn`]],
      [b, [`${b}\tm`, `${b}\tn`]],
      [c, [`${c}\tm`, `${c}\tn`]],
    ],
  );
  assert.deepEqual(
    [...owed.shards],
    [
      ["0/2", [a, c]],
      ["1/2", [b]],
    ],
  );
});

test("owed: a list missing, cut short or not whole is refused, never read as nothing owed", () => {
  const whole = list();
  // (cut at every line, its end gone, or any one line lost)
  for (let at = 0; at < whole.length; at += 1) {
    assert.ok(owedList(whole.slice(0, at)).refused !== undefined, `cut at ${at}`);
    assert.ok(owedList(whole.toSpliced(at, 1)).refused !== undefined, `line ${at} lost`);
  }
  const refused = (lines) => owedList(lines).refused;
  assert.equal(refused([]), "no owed list");
  assert.equal(refused(whole.slice(1)), "no owed list");
  // (its head first, its end last, nothing but shards between: a second head or end, or an end before a shard)
  assert.equal(refused([...whole.slice(0, 1), ...whole]), "line 2 of the owed list is no shard");
  assert.equal(refused([...whole, whole.at(-1)]), "line 4 of the owed list is no shard");
  assert.equal(
    refused([whole[0], whole[1], whole.at(-1), whole[2], whole.at(-1)]),
    "line 3 of the owed list is no shard",
  );
  // (each source owes a run, and each once: an empty or repeated mode list)
  assert.equal(refused(list({ head: { modes: [] } })), `the owed list owes ${a} no run`);
  assert.equal(
    refused(list({ head: { modes: ["m", "m"] } })),
    `the owed list owes a run of ${a} twice`,
  );
  assert.equal(
    refused(list({ head: { sources: [], listed: 0 }, shards: [], end: { sources: 0, shards: 0 } })),
    "the owed list holds no source",
  );
  assert.equal(refused(list({ head: { sources: [a, b, a] } })), `the owed list holds ${a} twice`);
  assert.equal(
    refused(list({ end: { sources: 4 } })),
    "the owed list holds 3 of the 4 its end names",
  );
  // (the count by the other route differs from the enumeration: owed N of M listed)
  assert.equal(refused(list({ head: { listed: 4 } })), "owed 3 of 4 listed");
  assert.equal(
    refused(list({ end: { shards: 3 } })),
    "the owed list holds 2 of the 3 shards its end names",
  );
  const shards = (...given) => given.map(([at, sources]) => ({ shard: { at, sources } }));
  assert.equal(
    refused(list({ shards: shards(["0/2", [a, c]], ["0/2", [b]]) })),
    "shard 0/2 is listed twice",
  );
  assert.equal(
    refused(list({ shards: shards(["0/2", [a, c, d]], ["1/2", [b]]) })),
    `shard 0/2 owes ${d}, which the part does not hold`,
  );
  assert.equal(
    refused(list({ shards: shards(["0/2", [a, c]], ["1/2", [b, a]]) })),
    `shards 0/2 and 1/2 both owe ${a}`,
  );
  assert.equal(refused(list({ shards: shards(["0/2", [a]], ["1/2", [b]]) })), `no shard owes ${c}`);
});

test("owed: a shard's units against those it owes, as sets: each missing, twice or foreign named, whatever the totals", () => {
  assert.deepEqual(coverage(["a", "b"], ["b", "a"]), { missing: [], twice: [], foreign: [] });
  // (as many units as it owes, one twice and one missing; one foreign for one missing)
  assert.deepEqual(coverage(["a", "b"], ["a", "a"]), { missing: ["b"], twice: ["a"], foreign: [] });
  assert.deepEqual(coverage(["a", "b"], ["a", "c"]), { missing: ["b"], twice: [], foreign: ["c"] });
  assert.deepEqual(coverage([], ["c", "c"]), { missing: [], twice: ["c"], foreign: ["c"] });
  assert.deepEqual([slotIn("type-core-2of5"), slotIn("checks")], ["2/5", null]);
});
