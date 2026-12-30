import assert from "node:assert/strict";
import test, { before } from "node:test";
import { nextTick, shallowRef } from "vue";

import {
  browser,
  formsOf,
  loadDebugStepsPage,
  page,
  stores,
} from "../helpers/player/debug-steps-page.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { until } from "../helpers/player/worker-topology.js";

before(loadDebugStepsPage);

const FORMS = formsOf(
  [
    String.raw`let game = fromJson("{\"mood\": \"calm\", \"front door\": \"locked\"}", default: dict{})`,
    'if game["moood"] is string { say "There is a mood.", instant } else { say "No mood yet.", instant }',
    "wait 60 s",
    'say game.get("feeling", default: "none") + game.get("front  door", default: "open"), instant',
    "wait 60 s",
    "exit",
  ].join("\n"),
);
const FIRST = ["main.tease:2 · There was no 'moood' here. There was a 'mood'."];
const ALL = [
  "main.tease:4 · There was no 'front  door' here. There was a 'front door'. Only the spaces differ.",
  "main.tease:4 · There was no 'feeling' here.",
  ...FIRST,
];

test("the Debug log says which line asked for a name that is not there, once each, also after another session was shown and after the menu was off and on", async (context) => {
  browser(context);
  const { player, debug, scope } = await page(context, stores(), FORMS.debug, true, FORMS.release);
  const shown = shallowRef(player.session.value);
  const module = await loadPlayerModule("player/vue/src/debug/usePlayerDebug.ts");
  // EVIDENCE: validation: the bundle's module, whose composable the page helper calls alike.
  const { usePlayerDebug } = module as {
    usePlayerDebug(
      host: typeof player,
      initial: { menu: boolean; autoSkip: boolean },
    ): typeof debug;
  };
  const beside = scope.run(() =>
    usePlayerDebug({ ...player, session: shown }, { menu: true, autoSkip: false }),
  )!;
  const missing = (of = debug) =>
    (of.log.value?.lines.value ?? []).flatMap(({ text }) =>
      text.includes("There was no") ? [text] : [],
    );
  await player.activate();
  await until(() => player.session.value?.state.status === "waiting", "the first wait", "host");
  assert.deepEqual(missing(), FIRST);
  await debug.time.value!.advanceBy(60_000);
  assert.deepEqual(missing(), ALL);
  // As Debug's rewind does: the live session, one it goes back to, and the live one again.
  const live = player.session.value!;
  for (const session of [live, { ...live, lineage: {}, missingNames: [] }, live]) {
    shown.value = session;
    await nextTick();
  }
  assert.deepEqual(missing(beside), ALL);
  debug.menu.value = false;
  debug.menu.value = true;
  assert.deepEqual(missing(), ALL);
});
