import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, nextTick, shallowRef, type ComputedRef, type Ref } from "vue";

import {
  PlayerNotices,
  playerNotices,
  type PlayerNotice,
} from "../../player/presentation/notices.js";
import { loadPlayerModule } from "../helpers/player-modules.js";

interface Notification {
  readonly notice: PlayerNotice;
  readonly sequence: number;
}
interface Notifications {
  notifications: ComputedRef<readonly Notification[]>;
  seenSequence: ComputedRef<number>;
  attentionCount: ComputedRef<number>;
  markSeen(): void;
}
interface ToastSink {
  show(id: string, notice: PlayerNotice): void;
  dismiss(id: string): void;
}
let usePlayerNotifications: (
  notices: Readonly<Ref<readonly PlayerNotice[]>>,
  debugShown: Readonly<Ref<boolean>>,
) => Notifications;
let usePlayerToasts: (
  notifications: Readonly<Ref<readonly Notification[]>>,
  seenSequence: Readonly<Ref<number>>,
  sink: ToastSink,
) => void;

// Load the real Vue composables through the existing build tool, like the Playroom session host tests.
before(async () => {
  const module: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/notifications/usePlayerNotifications.ts",
  );
  const toasts: Record<string, unknown> = await loadPlayerModule(
    "player/vue/src/notifications/usePlayerToasts.ts",
  );
  assert.equal(typeof module.usePlayerNotifications, "function");
  assert.equal(typeof toasts.usePlayerToasts, "function");
  // EVIDENCE: validation: Vite loaded the real source modules and the exports are callable; this is their tested API.
  usePlayerNotifications = module.usePlayerNotifications as typeof usePlayerNotifications;
  // EVIDENCE: validation: the toast export was checked callable just above, from the same real source build.
  usePlayerToasts = toasts.usePlayerToasts as typeof usePlayerToasts;
});

function setup(context: TestContext) {
  const channel = new PlayerNotices();
  const list = shallowRef<readonly PlayerNotice[]>([]);
  const debugShown = shallowRef(false);
  channel.subscribe((current) => (list.value = current));
  const scope = effectScope();
  context.after(() => scope.stop());
  // The toasts a player sees, in stack order with the newest in front, by toast id.
  const toasts: { id: string; notice: PlayerNotice }[] = [];
  // Every toast shown, in order, also one dismissed since.
  const shown: string[] = [];
  const notifications = scope.run(() => {
    const result = usePlayerNotifications(list, debugShown);
    usePlayerToasts(result.notifications, result.seenSequence, {
      show: (id, notice) => {
        shown.push(notice.message);
        toasts.unshift({ id, notice });
      },
      dismiss: (id) =>
        toasts.splice(0, toasts.length, ...toasts.filter((toast) => toast.id !== id)),
    });
    return result;
  })!;
  const keys = () => notifications.notifications.value.map((entry) => entry.notice.key);
  return { channel, notifications, keys, toasts, shown, debugShown };
}

// Lets watchers and the one-render-apart toast queue run.
async function settle() {
  for (let tick = 0; tick < 10; tick += 1) await nextTick();
}

test("seeing the panel clears attention except for a notice the player must act on", async (context) => {
  const { channel, notifications } = setup(context);
  channel.publish(playerNotices.keepRefused());
  channel.publish(playerNotices.audioBlocked(() => {}));
  await nextTick();
  assert.equal(notifications.attentionCount.value, 2);
  notifications.markSeen();
  assert.equal(notifications.attentionCount.value, 1);
});

test("a notice for Debug shows, toasts and counts only while the debug room is shown", async (context) => {
  const { channel, notifications, keys, shown, debugShown } = setup(context);
  channel.publish(playerNotices.recordingStopped());
  channel.publish(playerNotices.keepRefused());
  await settle();
  assert.deepEqual(keys(), ["keep-refused"]);
  assert.equal(notifications.attentionCount.value, 1);
  assert.deepEqual(shown, [
    "We can't save your session right now. Free up disk space on this device to keep saving.",
  ]);
  notifications.markSeen();
  debugShown.value = true;
  await settle();
  assert.deepEqual(keys(), ["recording-stopped", "keep-refused"]);
  assert.equal(notifications.attentionCount.value, 1);
  assert.equal(shown.length, 2);
  debugShown.value = false;
  await settle();
  assert.deepEqual(keys(), ["keep-refused"]);
});

test("a stop's notice, which its dialog already says, is in the panel and the bell without a toast", async (context) => {
  const { channel, notifications, keys, shown } = setup(context);
  channel.publish(playerNotices.sessionError("engine", () => {}));
  await settle();
  assert.equal(
    notifications.notifications.value[0]?.notice.message,
    "The Playroom ran into an error.",
    "a fault of ours is told as the Tease's",
  );
  assert.deepEqual(keys(), ["session-error"]);
  assert.equal(notifications.attentionCount.value, 1);
  assert.deepEqual(shown, []);
});

test("publications in one tick are listed newest first", async (context) => {
  const { channel, keys } = setup(context);
  for (const key of ["a", "b", "c", "d"]) channel.publish({ key, level: "info", message: key });
  // Replacing the oldest notice publishes it again, so it is the newest, as is its toast.
  channel.publish({ key: "a", level: "error", message: "a again" });
  await nextTick();
  assert.deepEqual(keys(), ["a", "d", "c", "b"]);
});

test("a replaced notice shows in front with its current level and action", async (context) => {
  const { channel, toasts } = setup(context);
  channel.publish({
    key: "a",
    level: "info",
    message: "A",
    action: { label: "Act", run: () => {} },
  });
  channel.publish({ key: "b", level: "info", message: "B" });
  channel.publish({ key: "c", level: "info", message: "C" });
  channel.publish({ key: "d", level: "info", message: "D" });
  await settle();
  channel.publish({ key: "a", level: "error", message: "A failed" });
  await settle();
  assert.deepEqual(
    toasts.map(({ notice }) => [notice.key, notice.level, notice.action?.label]),
    [
      ["a", "error", undefined],
      ["d", "info", undefined],
      ["c", "info", undefined],
      ["b", "info", undefined],
    ],
  );
});

test("retiring an old toast never removes a newer publication of its notice", async (context) => {
  const { channel, notifications, toasts } = setup(context);
  channel.publish({ key: "a", level: "info", message: "A" });
  await settle();
  channel.dismiss("a");
  await nextTick();
  channel.publish({ key: "a", level: "info", message: "A again" });
  await settle();
  assert.deepEqual(
    toasts.map(({ notice }) => notice.message),
    ["A again"],
  );
  // Seeing the panel retires the toasts; a replacement published right after still shows.
  notifications.markSeen();
  channel.publish({ key: "a", level: "warning", message: "A replaced" });
  await settle();
  assert.deepEqual(
    toasts.map(({ notice }) => notice.message),
    ["A replaced"],
  );
});

test("a publication withdrawn or seen before its toast mounts never shows", async (context) => {
  const { channel, notifications, toasts } = setup(context);
  channel.publish({ key: "a", level: "info", message: "A" });
  channel.publish({ key: "b", level: "info", message: "B" });
  await nextTick();
  channel.dismiss("a");
  notifications.markSeen();
  await settle();
  assert.deepEqual(toasts, []);

  // Withdrawal and the seen status each on their own, for a queued publication: of two publications, the newer one
  // never shows when a withdrawal while it is unseen, or the panel's seen status, comes before its toast mounts.
  const alone = setup(context);
  alone.channel.publish({ key: "c", level: "info", message: "C" });
  alone.channel.publish({ key: "d", level: "info", message: "D" });
  await nextTick();
  alone.channel.dismiss("d");
  await settle();
  assert.deepEqual(alone.shown, ["C"], "the withdrawn publication never shows");
  alone.channel.publish({ key: "e", level: "info", message: "E" });
  alone.channel.publish({ key: "f", level: "info", message: "F" });
  await nextTick();
  alone.notifications.markSeen();
  await settle();
  assert.deepEqual(alone.shown, ["C", "E"], "the seen publication never shows");
});
