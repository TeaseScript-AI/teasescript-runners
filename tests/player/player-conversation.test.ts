import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import baseTest from "node:test";
import {
  activatePlayerRuntimeButton,
  selectPlayerRuntimeChoice,
  submitPlayerRuntimeComposer,
  type PlayerRuntimeControlResult,
} from "../../player/runtime/runtime-adapter.js";
import {
  playerRuntimeForeground,
  playerRuntimeMedia,
  playerRuntimeTimers,
} from "../../player/runtime/runtime-view.js";
import { harness } from "../helpers/player/media/player-media.js";
import { skipping } from "../helpers/core-refusals.js";

const test = skipping(baseTest, import.meta.url);

// The test package `conversation`, which the browser smoke also plays; its two sounds last 0.8 s and 1 s.
const packageRoot = resolve(process.cwd(), "tests/fixtures/packages/conversation");
const source = readFileSync(join(packageRoot, "main.tease"), "utf8");
const soundSeconds: Readonly<Record<string, number>> = {
  "sounds/bell.wav": 0.8,
  "sounds/ambience.wav": 1,
};

test("the conversation package plays to its end through the Playroom's runtime and media path", async () => {
  const player = await harness(source, (path) =>
    existsSync(join(packageRoot, path)) ? `package:${path}` : null,
  );
  const act = (result: PlayerRuntimeControlResult | null) => {
    assert.equal(result?.outcome.kind, "completed");
    player.update(result.session);
  };
  const stageImages: Array<string | null> = [];
  const timers = new Map<string, Set<string>>();
  let ambiencePausedDuringCountdown = false;
  let namePrompts = 0;

  player.start();
  for (let step = 0; step < 1000 && player.session.state.status !== "halted"; step++) {
    for (const element of player.elements) {
      const sound = element.src.slice("package:".length);
      if (Number.isNaN(element.duration) && sound in soundSeconds)
        element.metadata(soundSeconds[sound]!);
    }
    const state = player.session.state;
    const image = playerRuntimeMedia(state).stage.image;
    if (stageImages.at(-1) !== image) stageImages.push(image);
    for (const timer of playerRuntimeTimers(state, state.observedSessionTimeMs)) {
      const kinds = timers.get(timer.name ?? "") ?? new Set();
      timers.set(timer.name ?? "", kinds.add(timer.kind));
      if (timer.name === "Stay still") {
        const ambience = player.elements.find((element) => element.src.endsWith("ambience.wav"));
        ambiencePausedDuringCountdown ||= ambience?.paused === true;
      }
    }

    const foreground = playerRuntimeForeground(player.session);
    if (foreground?.kind === "ask-text") {
      // Leave the first prompt unanswered so the hidden timer's expiry block interrupts it.
      if (namePrompts++ === 0) player.tick(13_000);
      else act(submitPlayerRuntimeComposer(player.session, "Sam"));
    } else if (foreground?.kind === "choose") {
      const right = foreground.options.find((option) => option.label === "Go right");
      act(selectPlayerRuntimeChoice(player.session, right!.id));
    } else if (foreground?.kind === "show-button") {
      act(activatePlayerRuntimeButton(player.session));
    } else {
      player.tick(250);
    }
  }

  assert.equal(player.session.state.status, "halted", "the package reaches its exit");
  assert.deepEqual(
    player.session.events.flatMap((event) =>
      event.kind === "developerWarning" ? [event.code] : [],
    ),
    [],
    "no handle operation reaches an already settled timer or media instance",
  );
  assert.ok(
    player.loads.every(([, report]) => report.kind === "loaded"),
    "every authored media reference resolves and loads",
  );
  const guide = Object.values(player.session.speakers).find(
    (speaker) => speaker.identityId === "guide",
  );
  assert.equal(guide?.avatarImage, "avatars/guide.svg");
  assert.deepEqual(stageImages, ["images/garden.svg", "images/bench.svg", null]);
  // The hidden timer that interrupts the first question is never presented.
  assert.deepEqual(Object.fromEntries([...timers].map(([name, kinds]) => [name, [...kinds]])), {
    Rest: ["visible"],
    "My timer": ["mystery", "visible"],
    "Stay still": ["visible"],
  });
  assert.ok(ambiencePausedDuringCountdown, "the script's pause reaches the playing element");
  const texts = player.texts();
  for (const expected of [
    "Too slow. Let's try again.",
    "Sam. Nice to meet you.",
    "Right it is. Follow me.",
    "That was the bell.",
    "Twenty seconds less.",
    "You may see mine too. I took thirty seconds off it.",
    "That's all for now.",
  ]) {
    assert.ok(texts.includes(expected), `missing message: ${expected}`);
  }
});
