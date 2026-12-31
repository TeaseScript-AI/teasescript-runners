import assert from "node:assert/strict";
import test, { before } from "node:test";

import type { KeptSessionUpdate } from "../../player/persistence/kept-sessions.js";
import { buildId } from "../helpers/player/generated-builds.js";
import {
  browser,
  formsOf,
  loadDebugStepsPage,
  page,
  pause,
  replies,
  says,
  SCOPE,
  stores,
  type Stores,
} from "../helpers/player/debug-steps-page.js";
import { until, withinHostTime } from "../helpers/player/worker-topology.js";
import { holdClocks } from "../helpers/player/page-clocks.js";

// Debug's random control follows the plan and the Worker as well as the settings (DEBUGGER.md "Random draws", #4671).

before(loadDebugStepsPage);

async function keptDraw({ debugRooms }: Stores) {
  for (const within = withinHostTime(); ; await pause(5)) {
    const kept = await debugRooms.session(SCOPE);
    if (typeof kept?.snapshotJson === "string" && kept.snapshotJson.includes("drawId")) return kept;
    assert.ok(within(), "kept at the first draw");
  }
}

test("Debug off during automatic restart settles the next draw and runs past the statement stop", async (context) => {
  const surface = browser(context);
  const forms = formsOf(
    'let both = chance(50) == chance(50)\nsay "Run mode ${debugMode}", instant\nlet finish = askChoice "End"\nexit',
  );
  const fresh = replies();
  const repositories = stores();
  const { player, debug, view, lose } = await page(
    context,
    repositories,
    forms.debug,
    true,
    forms.release,
    { next: [{ wire: fresh }] },
  );
  await until(() => view()?.step === "offered", "the debug form", "host");
  debug.random.value!.enabled.value = true;
  debug.steps.value!.step();
  await player.activate();
  debug.steps.value!.step();
  await until(() => player.randomDraw.value !== null, "the first draw", "host");
  surface.hideAndShow();
  await keptDraw(repositories);

  const held = fresh.hold("resolveDraw");
  lose();
  const release = await held;
  debug.active.value = false;
  release();
  await until(() => player.session.value?.state.foregroundAction != null, "the End choice", "host");
  assert.deepEqual(says(player), ["Run mode false"]);
});

test("Continue of a kept draw after another loaded plan ran on the same Worker: the draws after it ask", async (context) => {
  browser(context);
  const first = formsOf(
    'let both = chance(50) == chance(50)\nsay "tail ${both}", instant\nwait 60 s\nexit',
  );
  const second = formsOf('say "second plan", instant\nwait 61 s\nexit');
  const other = buildId(second.release);
  const wire = replies();
  const repositories = stores();
  const shown = await page(context, repositories, first.debug, true, first.release, {
    wire,
    builds: (id, form) =>
      id === other ? (form === "debug" ? second.debug : second.release) : undefined,
  });
  const { player, debug, bridge } = shown;
  await until(() => debug.random.value?.available.value === true, "the first plan's form", "host");
  debug.random.value!.enabled.value = true;
  await player.activate();
  await until(() => player.randomDraw.value !== null, "the first draw asks", "host");
  const kept = await keptDraw(repositories);
  for (let draw = 0; draw < 2; draw += 1)
    await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");

  const prepared = await player.prepareGeneratedPackage(other, second.release.named);
  assert.equal(prepared.result.kind, "prepared");
  const held = {
    plan: prepared.result.plan!,
    issuer: bridge,
    options: () => ({ ...player.scriptStorageOptions(), wallClockMs: 0 }),
  };
  await player.prepareScript(held.plan, held);
  await until(
    () => player.statementSteps.formOf(held)?.kind === "available",
    "the second plan's form",
    "host",
  );
  await player.activate();
  assert.equal(player.session.value?.planToken, held.plan);
  // The control must have been issued for the second plan before the first is continued.
  debug.random.value!.enabled.value = false;
  debug.random.value!.enabled.value = true;

  await repositories.debugRooms.discardSession(SCOPE);
  const { planJson, snapshotJson } = kept;
  assert.ok(typeof planJson === "string" && typeof snapshotJson === "string", "the room's record");
  await repositories.debugRooms.publish(SCOPE, {
    planJson,
    snapshotJson,
    // EVIDENCE: fixture: the events and marks the room itself stored for this record, written back unchanged.
    events: kept.events as KeptSessionUpdate["events"],
    // EVIDENCE: fixture: as above.
    marks: kept.marks as KeptSessionUpdate["marks"],
    eventsFrom: 0,
    eventsJson: kept.events.map((event) => JSON.stringify(event)),
    values: { rows: [], changed: [], at: repositories.debugRooms.placeSeen(SCOPE) },
  });
  await shown.prepare();
  assert.equal(player.activation.value, "continue");
  const from = wire.posts.length;
  await player.activate();
  await until(
    () => player.randomDraw.value !== null,
    "the second draw of the first plan asks",
    "host",
  );
  const ops = wire.posts
    .slice(from)
    .map((post) => post.op)
    .filter((op) => ["adoptRandom", "releaseRandom", "resolveDraw", "continue"].includes(op));
  assert.deepEqual(
    [ops.slice(0, 3), ops.includes("releaseRandom")],
    [["adoptRandom", "resolveDraw", "continue"], false],
    "adopted before the kept draw goes on, and never released",
  );
});

test("a sleep while a draw waits is not lost: the moment is right once the session goes on (#8560)", async (context) => {
  browser(context);
  const forms = formsOf(
    'let one = chance(50)\nwait 100 ms\nsay getAbsoluteDateTime().toISO(), instant\nlet finish = askChoice "End"\nexit',
  );
  const { player, debug } = await page(context, stores(), forms.debug, true, forms.release);
  await until(() => debug.random.value?.available.value === true, "the plan's form", "host");
  debug.random.value!.enabled.value = true;
  await player.activate();
  await until(() => player.randomDraw.value !== null, "the draw asks", "host");
  holdClocks(context, performance.now.bind(performance)).sleep(8 * 3_600_000);
  await player.resolveRandomDraw(player.randomDraw.value!.drawId, "natural");
  await until(() => says(player).length > 0, "the moment said", "host");
  // The harness starts its sessions at the epoch.
  assert.match(says(player)[0]!, /^1970-01-01T08:0/u);
});
