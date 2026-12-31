import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import { createFreshGeneratedSession } from "../../../src/runtime/chain/session.js";
import {
  expectedTest,
  fieldOf,
  playedEvents,
  playFixture,
} from "../../helpers/expected-play/expected-play.js";
import { generatedFixture, waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { compileValidPlan } from "../../helpers/compile-valid-plan.js";
import type { GeneratedLibrary } from "../../../src/runtime/entries/library.js";

// Timers' blocks that share their creator's variables in generated code (#3017, V30 §14): played as their rows state,
// also restored and forked at every stop, the generated modules holding the entries' contract
// (`src/runtime/chain/README.md`, "Shared variables"); what a play says shows the sharing the row is for.

const test = expectedTest(import.meta.url);
const FRESH = { seed: 7 };

const ROWS: readonly (readonly [
  name: string,
  what: string,
  ticksMs: readonly number[] | null,
  ended: string,
  said: readonly string[],
])[] = [
  [
    "shared-both-ways",
    "a block and its creator see each other's writes of a shared local, also after the creator returned and across a reading time in the block",
    null,
    "halted",
    ["block 2", "creator 2", "block 101"],
  ],
  [
    "shared-ask",
    "a block that asks parks its creator's ask, and a store through a reference rooted in a shared record goes where its name leads when the answer comes",
    [1000],
    "halted",
    ["First?", "Block?", "test 1 test"],
  ],
  [
    "shared-fault",
    "a store through a reference rooted in a shared record fails where a block took its index away, the reference held in the failed frame",
    [1000],
    "failed",
    ["Second?"],
  ],
  [
    "shared-order",
    "a save at a block's stop numbers a lower frame's records first, also one the block's captures name before another",
    [1000],
    "halted",
    ["b 1", "b 1 a 1"],
  ],
  [
    "shared-pair",
    "a block shares two variables of one round, which hold one record",
    null,
    "halted",
    ["1 2"],
  ],
  [
    "shared-closed",
    "blocks of two returned creators run one after the other, the first waiting while the other's timer stays active",
    [1000],
    "halted",
    ["y 2", "x 1"],
  ],
  [
    "shared-parameters",
    "a block shares its creator's parameters, a supplied one and a defaulted one, each call with a record of its own",
    null,
    "halted",
    ["n 6", "after 6", "n 9", "after 9"],
  ],
  [
    "shared-nested",
    "a block's block shares a local of the block's creator and one of the block's own, which outlives the block",
    null,
    "halted",
    ["inner 1 0", "inner 2 1"],
  ],
  [
    "shared-identity",
    "blocks of one creator share one record, and each loop round's blocks the record of that round",
    null,
    "halted",
    ["a 1", "b 11", "k 1", "k 2", "m 1 c 2", "m 2 c 2", "f 11 2"],
  ],
  [
    "shared-append",
    "a join whose right side asks while a block changes its shared left, in place or by a new list, joins the left as it was read",
    [1000, 2000],
    "halted",
    ["W?", "X?", "Y?", "Z?", "a,b,test a,b,test a,b,test a,b,test"],
  ],
  [
    "shared-many",
    "rounds' blocks each share the creator's record and their round's",
    null,
    "halted",
    ["total 55"],
  ],
  [
    "shared-retention",
    "a creator's shared locals outlive it while a block names them",
    null,
    "halted",
    ["x 3", "between", "y kept"],
  ],
];

for (const [name, what, ticksMs, ended, said] of ROWS)
  test(`${what}, also restored and forked at every stop`, async () => {
    const played = await playFixture(name, {
      fresh: FRESH,
      record: { answers: 100, ...(ticksMs === null ? {} : { clock: { ticksMs } }) },
      continued: true,
    });
    assert.equal(played.ending, ended);
    assert.deepEqual(
      playedEvents(played).flatMap((event) =>
        fieldOf(event, "kind") === "say" ? [fieldOf(event, "text")] : [],
      ),
      said,
    );
  });

/** The parts of a save's state the rows below read and edit, as this runtime writes them. */
interface State {
  chain: { slots: unknown[]; captures?: number[] }[];
  scopes: { bindings: { name: string; value: unknown }[] }[];
  backgroundActions: { timer?: { captures: number[] } }[];
  settledTimers: unknown[];
  pendingTimerHandlers: { captures: number[] }[];
}

/** The session of fixture `name` loaded fresh, run and observed at each of `steps` (a time) in turn. */
async function at(name: string, steps: readonly number[], runLast = true) {
  const fixture = await waitingFixture(name);
  const build = loadBuild(fixture.plan, fixture.table, fixture.program);
  const session = createFreshGeneratedSession(build, FRESH);
  session.run();
  steps.forEach((step, index) => {
    session.observeTime(step);
    if (runLast || index < steps.length - 1) session.run();
  });
  const save = session.exportSave();
  // EVIDENCE: test-only: a save this runtime wrote, which holds its state.
  const { state } = JSON.parse(save) as { state: State };
  return { build, save, state };
}

test("a save numbers each shared record once, in a frame's slot, a block's captures and a reference's root", async () => {
  // At 1 s the block runs and asks, `p`'s ask parked below it with a reference rooted at `xs` prepared.
  const { state } = await at("shared-ask", [1000]);
  assert.deepEqual(
    [state.chain[1]!.slots.slice(0, 2), state.chain[2]!.captures, state.scopes.length],
    [
      [{ scope: 0 }, { reference: { root: { scope: 0, name: "xs" }, path: [], detached: false } }],
      [0, 0],
      1,
    ],
  );
});

test("once a function's loops are done, its rounds' records are held by their timers alone", async () => {
  // `f` waits, its loops done: its rounds' records are held by their timers alone.
  const identity = await at("shared-identity", []);
  assert.deepEqual(
    [identity.state.chain[1]!.slots, identity.state.scopes.length],
    [[{ scope: 0 }, { unset: true }, { unset: true }, { unset: true }, { unset: true }], 5],
  );
});

test("a record keeps the fields a block may still read: after the first block only `y`", async () => {
  // At 1 s `make` has returned and the block naming `x` has run; the one naming `y` waits.
  const { state } = await at("shared-retention", [1000]);
  assert.deepEqual(state.scopes, [{ bindings: [{ name: "y", value: "kept" }] }]);
});

test("after N rounds' blocks have run, a save keeps only the creator's record, whatever N", async () => {
  const source = readFileSync("tests/helpers/generated-waiting/modules/shared-many.tease", "utf8");
  assert.ok(source.includes("1..=10"));
  const figures: unknown[][] = [];
  for (const rounds of [10, 1000]) {
    const fixture = await generatedFixture(
      compileValidPlan(source.replace("1..=10", `1..=${rounds}`)),
    );
    const session = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, fixture.program),
      FRESH,
    );
    const said: string[] = [];
    for (let stops = 0; !said.some((text) => text.startsWith("total")); stops += 1) {
      assert.ok(stops <= 2 * rounds + 2, "the rounds end");
      const action = session.view().foregroundAction;
      const events = [
        ...(action !== null && "deadlineMs" in action && action.deadlineMs !== null
          ? session.observeTime(action.deadlineMs).events
          : []),
        ...session.run().events,
      ];
      for (const event of events) if (event.kind === "say") said.push(event.text);
    }
    const save = session.exportSave();
    // EVIDENCE: test-only: a save this runtime wrote, which holds its state.
    const { state } = JSON.parse(save) as { state: State };
    figures.push([
      said.at(-1),
      state.scopes.length,
      state.backgroundActions.length +
        state.settledTimers.length +
        state.pendingTimerHandlers.length,
      save.length,
    ]);
  }
  const sizes = figures.map((figure) => Number(figure.pop()));
  assert.deepEqual(figures, [
    ["total 55", 1, 0],
    ["total 500500", 1, 0],
  ]);
  // Its numbers' digits alone: fewer characters than the 990 rounds more, so no round leaves anything behind.
  assert.ok(sizes[1]! - sizes[0]! < 990, `${sizes.join(", ")}`);
});

test("startTimer refuses one scope's variables given in two records, and two scopes' in one, as a defect of the code that starts it", async () => {
  type Records = Parameters<GeneratedLibrary["startTimer"]>[5];
  /** Fixture `name`'s generated code, its first timer of two records started with them `change`d, fails with `message`. */
  const refused = async (
    name: string,
    change: (rt: GeneratedLibrary, records: Records) => Records,
    message: RegExp,
  ) => {
    const fixture = await waitingFixture(name);
    let changed = false;
    const program = (rt: GeneratedLibrary) => {
      const library: GeneratedLibrary = Object.create(rt);
      return fixture.program(
        Object.assign(library, {
          startTimer: (
            ...[constant, place, duration, display, label, records]: Parameters<
              GeneratedLibrary["startTimer"]
            >
          ) => {
            const given = records.length === 2 && !changed ? change(rt, records) : records;
            changed ||= given !== records;
            return rt.startTimer(constant, place, duration, display, label, given);
          },
        }),
      );
    };
    const session = createFreshGeneratedSession(
      loadBuild(fixture.plan, fixture.table, program),
      FRESH,
    );
    assert.throws(() => session.run(), message);
    assert.ok(changed, name);
  };
  // The round's `q` in a record of its own, which binds it.
  await refused(
    "shared-pair",
    (rt, [record]) => {
      const other = rt.scope();
      other.bindings.set("q", 2);
      return [record!, other];
    },
    /The timer at place \d+ gives at 1 for 'q' another record than for its scope's other variables/,
  );
  // `f`'s `a` in the round's record, which binds it too.
  await refused(
    "shared-order",
    (_rt, [inner]) => {
      inner!.bindings.set("a", 1);
      return [inner!, inner!];
    },
    /The timer at place \d+ gives at 1 for 'a' another record than for its scope's other variables, or one another scope's has/,
  );
});
