import assert from "node:assert/strict";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
} from "../../../src/runtime/chain/session.js";
import type { FreshRuntimeOptions } from "../../../src/runtime/snapshot/state.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { expectedTest } from "../../helpers/expected-play/expected-play.js";
import { playFixture } from "./hand-written.js";

// `playerProfile.<field>` and `player.copyFrom(playerProfile)` (V30 §37) in a session of generated code: the waiting
// fixture, played and checked against its expected rows, also saved and restored at each stop.

const test = expectedTest(import.meta.url);

const FULL: FreshRuntimeOptions = {
  seed: 7,
  playerProfile: {
    firstName: "Sam",
    lastName: "Lee",
    gender: "female",
    petNames: ["kitten", "pet", "toy"],
  },
};

const NO_LAST_NAME: FreshRuntimeOptions = {
  seed: 7,
  playerProfile: { firstName: "Sam", gender: "male", petNames: ["pup"] },
};

/** A fresh session of the fixture with the full profile, its says' texts, and `player`'s properties in `rename`. */
async function played() {
  const fixture = await waitingFixture("player-profile");
  const running: GeneratedRuntimeSession = createFreshGeneratedSession(
    loadBuild(fixture.plan, fixture.table, fixture.program),
    FULL,
  );
  const said: string[] = [];
  let copied: unknown = null;
  for (let turn = 0; turn < 5; turn += 1) {
    for (const event of running.run().events) if (event.kind === "say") said.push(event.text);
    if (running.view().status !== "waiting") break;
    if (running.inspectState().chain.length === 2)
      copied = running
        .inspectState()
        .state.speakers[0]?.properties.map(({ name, value }) => [name, value]);
    const action = running.view().foregroundAction;
    assert.ok(action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"));
    running.observeTime(action.deadlineMs);
  }
  return { said, copied };
}

test("a profile's fields read and copied into the player match today's engine, also saved and restored at each stop", async () => {
  for (const [fresh, ended] of [
    [FULL, "halted"],
    [NO_LAST_NAME, "failed"],
  ] as const) {
    const trace = await playFixture("player-profile", fresh, {
      record: { answers: 5 },
      continued: true,
    });
    assert.equal(trace.ending, ended);
  }
});

test("a read gives the profile's field as a speaker reads its own; the copy replaces only the player's person fields", async () => {
  const { said, copied } = await played();
  // Its derived name, a term from its gender, the copy's derived name, its name list, its last name.
  assert.deepEqual(said, ["Sam Lee", "she", "Sam Lee", '["kitten", "pet", "toy"]', "Lee"]);
  // `mood` stays first; `alias`, which the profile lacks, is gone; the profile's fields follow in their order.
  assert.deepEqual(copied, [
    ["mood", "calm"],
    ["firstName", "Sam"],
    ["lastName", "Lee"],
    ["gender", "female"],
    ["petNames", { kind: "list", items: ["kitten", "pet", "toy"] }],
  ]);
});
