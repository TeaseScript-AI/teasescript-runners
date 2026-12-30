import assert from "node:assert/strict";
import baseTest from "node:test";

import { loadBuild } from "../../../src/runtime/chain/build.js";
import {
  createFreshGeneratedSession,
  type GeneratedRuntimeSession,
  restoreGeneratedSession,
} from "../../../src/runtime/chain/session.js";
import { waitingFixture } from "../../helpers/generated-waiting/waiting-side.js";
import { skipping } from "../../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// A Tease changes a list or an object it reaches through a speaker's property, through the speaker's name or a variable
// that holds the speaker: the property is the speaker's own value, which a stop, a save, a restore and a fork keep
// (#3026). Their plays, plainly and restored at each stop, are their rows in `expected/fixtures.json`.

const FRESH = { seed: 7 };

/** The fixture `name`'s build and a fresh session of it. */
async function fixture(name: string) {
  const loaded = await waitingFixture(name);
  const build = loadBuild(loaded.plan, loaded.table, loaded.program);
  return { loaded, build, fresh: () => createFreshGeneratedSession(build, FRESH) };
}

/** Runs `session` on to its next stop, past a wait that is due. */
function onward(session: GeneratedRuntimeSession): void {
  const action = session.view().foregroundAction;
  if (action !== null && (action.kind === "delay" || action.kind === "chatPacingGate"))
    session.observeTime(action.deadlineMs);
  session.run();
}

/** The speakers' properties of `session`'s state, by identifier. */
function speakers(session: GeneratedRuntimeSession): Record<string, Record<string, unknown>> {
  return Object.fromEntries(
    session
      .inspectState()
      .state.speakers.map((speaker) => [
        speaker.identifier,
        Object.fromEntries(speaker.properties.map(({ name, value }) => [name, value])),
      ]),
  );
}

const list = (...items: unknown[]) => ({ kind: "list", items });
const object = (properties: Record<string, unknown>) => ({
  kind: "object",
  properties: Object.entries(properties).map(([name, value]) => ({ name, value })),
});

test("a change through a variable that holds a speaker is the speaker's, and a copy of its property is not, before and after a restore", async () => {
  const { build, fresh } = await fixture("speaker-mutations");
  const plain = fresh();
  plain.run();
  // At the first wait: `s.settings.score = 2`, `dom.names.add("b")` and `s.names[0] = "z"` changed `dom`.
  const first = plain.exportSave();
  assert.deepEqual(speakers(plain).dom, {
    names: list("z", "b"),
    settings: object({ score: 2, tags: { kind: "dict", entries: [{ key: "x", value: 1 }] } }),
  });
  for (const session of [plain, restoreGeneratedSession(build, first)]) {
    onward(session);
    // Through `s` and `dom` alike; `own`, a copy of `s.settings`, changed alone.
    assert.deepEqual(speakers(session).dom, {
      names: list("z", "b", "c", "d"),
      settings: object({ score: 2, tags: { kind: "dict", entries: [{ key: "y", value: 2 }] } }),
    });
    const bindings = Object.fromEntries(
      session.inspectState().chain[0]!.bindings.map(({ name, value }) => [name, value]),
    );
    assert.deepEqual(bindings.s, { kind: "speakerReference", speakerId: 1, identifier: "dom" });
    assert.deepEqual(
      bindings.own,
      object({ score: 9, tags: { kind: "dict", entries: [{ key: "y", value: 2 }] } }),
    );
  }
});

test("a fork's speakers are its own: two answers to one ask change only their own session", async () => {
  const { fresh } = await fixture("speaker-mutation-references");
  const original = fresh();
  original.run();
  for (let stop = 0; original.view().foregroundAction?.kind !== "interaction"; stop += 1) {
    assert.ok(stop < 10, "the fixture reaches its ask");
    onward(original);
  }
  const fork = original.fork();
  for (const [session, answer] of [
    [original, "3"],
    [fork, "4"],
  ] as const) {
    const action = session.view().foregroundAction;
    assert.ok(action?.kind === "interaction");
    session.completeAction({
      actionId: action.actionId,
      actionKind: "interaction",
      interactionKind: action.interactionKind,
      payload: { kind: "submittedText", submittedText: answer },
    });
    session.run();
  }
  // The prepared `dom.items[0]` held across the ask stores each session's answer into its own speaker.
  assert.deepEqual(speakers(original).dom?.items, list(object({ v: 3 })));
  assert.deepEqual(speakers(fork).dom?.items, list(object({ v: 4 })));
});

test("two sessions of one loaded build share no speaker", async () => {
  const { fresh } = await fixture("speaker-mutations");
  const first = fresh();
  const second = fresh();
  first.run();
  onward(first);
  second.run();
  assert.deepEqual(speakers(second).dom?.names, list("z", "b"));
  assert.deepEqual(speakers(first).dom?.names, list("z", "b", "c", "d"));
});
