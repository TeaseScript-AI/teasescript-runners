import assert from "node:assert/strict";
import test from "node:test";

import { storageSlots } from "../../../src/storage-slots.js";
import { playValid, type PlayOptions } from "../../helpers/runtime/emitted-play.js";

// A key with a lasting ID is stored under the ID (V30 §14): each case is what one release's play says and leaves over
// what earlier plays stored.

type Stored = Readonly<Record<string, number>>;

const load = (key: string, name: string) => `let ${name} = load("${key}", default: 0)\n`;

function played(source: string, stored: Stored, options: PlayOptions = {}) {
  const scriptStorage = Object.entries(stored).map(([key, value]) => ({ key, value }));
  return playValid(source, { ...options, scriptStorage });
}

/** What a `load` whose key is worked out in play is told: only the play knows what it holds. */
const UNKNOWN = "TSV042";

const POINTS = `${load("points~k3x9m", "a")}say "\${a}"\nexit`;
const SCORE = POINTS.replace("points", "score");
const DISH = `let who = "Jo"\n${load("dish~m4q8t.${who}", "a")}say "\${a}"\nexit`;

test("a Start finds each stored value under its ID, or under the name, which is newer", () => {
  for (const [source, stored, says, left, warnings = []] of [
    [POINTS, { points: 7 }, "7", { "~k3x9m": 7 }],
    // Where the release between two names was never played, the old name is unknown.
    [SCORE, { points: 7 }, "0", { points: 7 }],
    // A session of a release without the ID saved once more.
    [POINTS, { points: 12, "~k3x9m": 8 }, "12", { "~k3x9m": 12 }],
    [
      DISH,
      { "dish.Ann": 6, "dish.Jo": 4, dishes: 1 },
      "4",
      { "Ann~m4q8t": 6, "Jo~m4q8t": 4, dishes: 1 },
      [UNKNOWN],
    ],
    [DISH.replace("dish", "bowl"), { "Jo~m4q8t": 4 }, "4", { "Jo~m4q8t": 4 }, [UNKNOWN]],
    // The ID was a family's before: what stood under a member has no key now.
    [POINTS, { "Jo~k3x9m": 4 }, "0", { "Jo~k3x9m": 4 }],
    // Two keys trade their names.
    [
      `${load("right~k3x9m", "a")}${load("left~m4q8t", "b")}say "\${a} \${b}"\nexit`,
      { "~k3x9m": 1, "~m4q8t": 2 },
      "1 2",
      { "~k3x9m": 1, "~m4q8t": 2 },
    ],
    // The longest family has a key, and a whole key goes before every family.
    [
      `let k = "c"\n${load("a~k3x9m.${k}", "a")}${load("a.b~m4q8t.${k}", "b")}${load("a.b.z~h2v7d", "c")}say "\${a} \${b} \${c}"\nexit`,
      { "a.b.c": 1, "a.x": 2, "a.b.z": 3 },
      "0 1 3",
      { "c~m4q8t": 1, "x~k3x9m": 2, "~h2v7d": 3 },
      [UNKNOWN, UNKNOWN],
    ],
    // One of a family gets an ID of its own later: its value moves from the family's, and a plain name's wins again.
    ...(
      [
        [{ "Jo~m4q8t": 4 }, 4],
        [{ "Jo~m4q8t": 4, "dish.Jo": 9 }, 9],
      ] as const
    ).map(
      ([before, value]) =>
        [
          DISH.replace("Jo", "Ann")
            .replace("say", `${load("dish.Jo~h2v7d", "b")}say`)
            .replace("{a}", "{b}"),
          before,
          `${value}`,
          { "~h2v7d": value },
        ] as const,
    ),
    // A release without IDs leaves the row of one as it is.
    [
      `${load("x~k3x9", "a")}say "\${a}"\nexit`,
      { "x~k3x9": 1, "y~k3x9m": 2 },
      "1",
      { "x~k3x9": 1, "y~k3x9m": 2 },
    ],
  ] as const) {
    const { said, session } = played(source, stored, { warnings });
    assert.deepEqual(said, [says], source);
    const { scriptStorage } = session.inspectState().state;
    assert.deepEqual(
      Object.fromEntries(scriptStorage.map(({ key, value }) => [key, value])),
      left,
      source,
    );
  }
});

test("a key's rows are its slot and each place it had before, the newest last, and none is another key's", () => {
  const DISH_KEYS = [{ name: "dish.", lastingId: "m4q8t", family: true }] as const;
  const { rowsOf, nameOf, moves } = storageSlots([
    { name: "a.", lastingId: "k3x9m", family: true },
    { name: "a.b.", lastingId: "m4q8t", family: true },
    { name: "a.b.c", lastingId: "h2v7d" },
  ]);
  const rows = ["~h2v7d", "c~m4q8t", "b.c~k3x9m", "a.b.c"] as const;
  assert.deepEqual(rowsOf("a.b.c"), rows);
  assert.deepEqual(rowsOf("a.b.d"), ["d~m4q8t", "b.d~k3x9m", "a.b.d"]);
  assert.deepEqual(rowsOf("points"), ["points"]);
  // In the order of the rows, whatever that of the store is.
  const [to, ...others] = rows;
  for (const stored of [rows, rows.toReversed()])
    assert.deepEqual(
      moves(stored),
      others.map((from) => ({ from, to })),
    );
  // The row of an ID that this release does not know, or that is no family's here, is no key's, nor is one that no
  // release writes.
  for (const row of ["x~w5n3c", "x~h2v7d", "x~"]) assert.equal(nameOf(row), undefined, row);
  // A text that ends as a row of an ID does, or on a '~', gets one more '~', also where the release has no IDs.
  for (const release of [[], DISH_KEYS]) {
    const slots = storageSlots(release);
    for (const text of ["Jo~m4q8t", "a~", "a~~", "a~k3x9m~", "Jo~x"]) {
      const [row] = slots.rowsOf(text);
      assert.equal(row, text === "Jo~x" ? text : `${text}~`);
      assert.equal(slots.nameOf(row), text);
    }
  }
  // So a member of a family that a player's text makes end so has no row of another member.
  const member = storageSlots(DISH_KEYS);
  assert.equal(member.rowsOf("dish.dish.Jo")[0], "dish.Jo~m4q8t");
  assert.deepEqual(member.rowsOf("dish.Jo~m4q8t"), ["Jo~m4q8t~m4q8t", "dish.Jo~m4q8t~"]);
});

test("a key worked out in play finds the slot too, and one that holds an ID stops the play", () => {
  const working = 'let key = "poi" + "nts"\nsave 5 as key\n';
  const { said, session } = played(working + POINTS, {});
  assert.deepEqual(said, ["5"]);
  assert.deepEqual(session.inspectState().state.scriptStorage, [{ key: "~k3x9m", value: 5 }]);
  assert.deepEqual(played(`delete "poi" + "nts"\n${POINTS}`, { points: 7 }).said, ["0"]);
  // A family's own ID comes last, so what a player gives it may end on any sign.
  const typed = 'let who = "x~k3x9m"\nsave 3 as "dish.${who}"\n';
  const family = played(`${typed}${load("dish~m4q8t.${who}", "b")}${POINTS}`, {});
  assert.deepEqual(family.session.inspectState().state.scriptStorage, [
    { key: "x~k3x9m~m4q8t", value: 3 },
  ]);
  for (const [use, ...warnings] of [
    ['say "${load(key, default: 0)}"', UNKNOWN],
    ["save 1 as key"],
    ["delete key"],
  ] as const) {
    const source = `let key = "points" + "~k3x9m"\n${use}\n${POINTS}`;
    const { failure } = played(source, {}, { warnings });
    assert.equal(failure?.code, "TSR089", use);
    assert.equal(
      failure.message,
      "This key ends on a lasting ID, '~k3x9m', and only a key written as text at a load or a save has one. Use the whole name that the key has there now, without the lasting ID. For a key with '${', that is the text with its values filled in.",
    );
  }
});

test("a warning and a missing name say the key as the script has it", () => {
  const failed = played(
    `save 5 as "points"\n${POINTS}`,
    {},
    { persistentScriptStorage: true },
  ).session;
  const write = failed.view().foregroundAction!;
  assert.ok(write.kind === "storageWrite" && write.key === "~k3x9m");
  const { events } = failed.completeAction({
    actionId: write.actionId,
    actionKind: "storageWrite",
    payload: { kind: "failed" },
  });
  assert.deepEqual(
    events.flatMap((event) => (event.kind === "developerWarning" ? [event.message] : [])),
    ['save could not persist "points", so the previous value is kept.'],
  );
  const asked = played(
    `let mood = load("mood~h2v7d", default: 0)\nlet key = "moood"\nlet a = load(key, default: 0)\nexit`,
    { "~h2v7d": 1 },
    { debugMode: true },
  ).session;
  assert.deepEqual(
    asked.missingNames().map(({ name, near }) => [name, near]),
    [["moood", "mood"]],
  );
  // A row is no name to give, nor a name that would stop the next load.
  for (const [row, key] of [
    ["Jo~w5n3c", "Jo~w5n3c "],
    ["x~h2v7d~", "x~h2v7d "],
  ] as const) {
    const { session } = played(
      `let mood = load("mood~h2v7d", default: 0)\nlet key = "${key}"\nlet a = load(key, default: 0)\nexit`,
      { [row]: 1 },
      { debugMode: true },
    );
    const { name, near } = session.missingNames().at(-1)!;
    assert.deepEqual([name, near], [key, null]);
  }
});
