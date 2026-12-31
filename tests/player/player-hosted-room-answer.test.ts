import assert from "node:assert/strict";
import test, { before, type TestContext } from "node:test";
import { effectScope, type Ref } from "vue";

import type { PackageBuild } from "../../player/engine-bridge/player-ops.js";
import type * as ClientModule from "../../player/engine-bridge/client.js";
import { keptBuildIdentityText } from "../../player/persistence/kept-build-identity.js";
import {
  memoryKeptSessionStore,
  type KeptSessionStore,
  type StoredKeptSession,
} from "../../player/persistence/kept-sessions.js";
import type { ScriptStorageProvider } from "../../player/persistence/script-storage.js";
import type { PublishedBuild } from "../../player/publication/manifest.js";
import type { Entry, RoomPrepared } from "../../player/persistence/player-data/contract.js";
import type { PlayerBridge } from "../../player/runtime/player-bridge.js";
import { loadPlayerModule } from "../helpers/player-modules.js";
import { browser, replies } from "../helpers/player/debug-steps-page.js";
import {
  buildId,
  generatedBuildOf,
  heldBuildOf,
  saveOf,
} from "../helpers/player/generated-builds.js";
import {
  inProcessBackend,
  inProcessLoss,
  loadTopology,
  until,
} from "../helpers/player/worker-topology.js";
import { rewrittenSave } from "../helpers/runtime/rewritten-save.js";

/*
 * What a hosted room answers its parent (`teasescript-frame-prepared`), by the real composable over an in-process
 * engine host: `refused` for a kept session its own reader refuses, and for nothing else (201281 on #6047), as the
 * hallway then offers Start, which replaces the session.
 */

const SCRIPT = 'say "One.", instant\nlet next = askChoice "Next"\nsay "Two.", instant\nexit\n';
const RELEASE = generatedBuildOf(SCRIPT);
const DEBUG = generatedBuildOf(SCRIPT, "debug");
const SCOPE = "tease-a";
/** A module whose program throws when a session is made with it. */
const BROKEN = 'export default () => { throw new TypeError("Broken program."); };';

/** The composable's session, which the room's preparation and answer take. */
interface Player {
  readonly activation: Readonly<Ref<"start" | "continue" | null>>;
  readonly boundRead: Readonly<Ref<string | null>>;
}
type Failure = Readonly<Ref<{ readonly title: string } | null>>;
let usePlayerSession: (options: {
  readonly bridge: Promise<PlayerBridge>;
  readonly keptSessions: KeptSessionStore;
  readonly scriptStorage: ScriptStorageProvider;
  readonly savedDataSettings: "parent";
  readonly openParentTransfer: () => Promise<boolean>;
  readonly showParentTheme: () => Promise<void>;
}) => Player;
let prepareHostedScript: (
  player: Player,
  host: {
    readonly storageScope: string;
    resolveAsset(path: string): string | null;
    load(): Promise<{
      readonly generated: {
        readonly identity: { readonly title: null; readonly author: null };
        readonly source: () => Promise<null>;
        readonly packageId: string;
        readonly named: PublishedBuild;
        readonly build: string;
      };
    }>;
  },
) => { readonly failure: Failure };
let hostedRoom: (
  stores: {
    readonly entry: Entry;
    readonly exit: () => void;
    readonly room: {
      readonly prepared: (outcome: RoomPrepared) => void;
      readonly onBegin: () => void;
      readonly onMagnified: () => void;
    };
  },
  player: Player,
  failure: Failure,
) => void;
let BridgeLostError: typeof ClientModule.BridgeLostError;

before(async () => {
  const [session, script, room, client] = await Promise.all([
    loadPlayerModule("player/vue/src/session/usePlayerSession.ts"),
    loadPlayerModule("player/vue/src/hostedScript.ts"),
    loadPlayerModule("player/vue/src/shell/hostedRoom.ts"),
    loadPlayerModule("player/engine-bridge/client.ts"),
  ]);
  // EVIDENCE: validation: the bundle's own module, whose export this is.
  usePlayerSession = session.usePlayerSession as typeof usePlayerSession;
  // EVIDENCE: validation: as above.
  prepareHostedScript = script.prepareHostedScript as typeof prepareHostedScript;
  // EVIDENCE: validation: as above.
  hostedRoom = room.hostedRoom as typeof hostedRoom;
  // EVIDENCE: validation: as above.
  BridgeLostError = client.BridgeLostError as typeof BridgeLostError;
  await loadTopology();
});

/** The session of `SCRIPT` as its room keeps it: waiting at its choice, or in Debug at its second statement's stop. */
async function kept(form: "release" | "debug" = "release") {
  const held = await heldBuildOf(form === "debug" ? DEBUG : RELEASE, form);
  const runner = held.fresh({ debugMode: form === "debug" });
  const events =
    form === "debug"
      ? [runner.step(), runner.run(), runner.step()].flatMap((moved) => moved.events)
      : runner.run().events;
  return {
    planJson: held.identity,
    snapshotJson: saveOf(runner),
    events,
    marks: { editedWhileDebugging: null, rewoundWhileDebugging: null },
  } satisfies StoredKeptSession;
}

interface Room {
  readonly entry?: Entry;
  /** The parent's answer to the room's read of the selection. */
  readonly session: () => Promise<StoredKeptSession | null>;
  /** What the engine's host serves. */
  readonly packageBuild?: (form?: "release" | "debug") => Promise<PackageBuild>;
  readonly bridge?: Promise<PlayerBridge>;
}

/** A hosted room that prepares `entry` over what its parent keeps: the answers it gave, which grow as it gives them. */
function opened(
  context: TestContext,
  {
    entry = "continue",
    session,
    packageBuild = async (form) => (form === "debug" ? DEBUG : RELEASE),
    bridge = inProcessBackend({ packageBuild: async (_id, form) => packageBuild(form) }),
  }: Room,
): readonly RoomPrepared[] {
  browser(context);
  const answers: RoomPrepared[] = [];
  const scope = effectScope();
  context.after(() => scope.stop());
  bridge.then(
    ({ client }) => context.after(() => client.terminate()),
    () => {},
  );
  scope.run(() => {
    const player = usePlayerSession({
      bridge,
      keptSessions: { ...memoryKeptSessionStore(), session },
      scriptStorage: {
        scope: SCOPE,
        load: async () => [],
        write: async () => {},
        replace: async () => {},
        clear: async () => {},
      },
      savedDataSettings: "parent",
      openParentTransfer: async () => false,
      showParentTheme: async () => {},
    });
    const { failure } = prepareHostedScript(player, {
      storageScope: SCOPE,
      resolveAsset: () => null,
      load: async () => ({
        generated: {
          identity: { title: null, author: null },
          source: async () => null,
          packageId: buildId(RELEASE),
          named: RELEASE.named,
          build: keptBuildIdentityText(RELEASE.named.code),
        },
      }),
    });
    hostedRoom(
      {
        entry,
        exit: () => {},
        room: {
          prepared: (outcome) => void answers.push(outcome),
          onBegin: () => {},
          onMagnified: () => {},
        },
      },
      player,
      failure,
    );
  });
  return answers;
}

const answerOf = async (context: TestContext, room: Room): Promise<RoomPrepared> => {
  const answers = opened(context, room);
  await until(() => answers.length > 0, "the room answers", "host");
  assert.equal(answers.length, 1);
  return answers[0]!;
};

test("a hosted room answers refused at Continue for a kept session its reader refuses, and ready for one it reads or where the player begins anew", async (context) => {
  const right = await kept();
  const edited = (edit: (state: Record<string, unknown>) => void) => ({
    ...right,
    snapshotJson: rewrittenSave(right.snapshotJson, edit),
  });
  const undecodable = edited((state) => (state.globals = null));
  const cases: [string, StoredKeptSession, RoomPrepared][] = [
    ["as it was kept", right, "ready"],
    [
      "a state that decodes and that no session comes of",
      edited((state) => (state.foregroundAction = 1)),
      "refused",
    ],
    ["an event this Playroom does not read", { ...right, events: [{ kind: "none" }] }, "refused"],
    ["a state the reader cannot decode", undecodable, "refused"],
  ];
  for (const [label, stored, expected] of cases)
    assert.equal(await answerOf(context, { session: async () => stored }), expected, label);
  for (const stored of [right, undecodable])
    for (const entry of ["start", "restart"] as const)
      assert.equal(await answerOf(context, { entry, session: async () => stored }), "ready", entry);
});

test("a session at a debug stop is ready with Debug's form, and failed, not refused, where that form does not load or is of other files; Restart begins anew without it", async (context) => {
  const stopped = await kept("debug");
  const at = (debug: () => Promise<PackageBuild>, entry: Entry = "continue") =>
    answerOf(context, {
      entry,
      session: async () => stopped,
      packageBuild: async (form) => (form === "debug" ? debug() : RELEASE),
    });
  assert.equal(await at(async () => DEBUG), "ready");
  assert.equal(await at(() => Promise.reject(new Error("HTTP 503"))), "failed");
  assert.equal(await at(() => Promise.reject(new Error("HTTP 503")), "restart"), "ready");
  assert.equal(await at(async () => generatedBuildOf('say "Other."\nexit\n', "debug")), "failed");
  assert.equal(await at(async () => ({ ...DEBUG, module: BROKEN })), "failed");
});

test("every other end of a Continue is failed, never refused: the engine, the table, a program that throws when it is made, the read and the connection", async (context) => {
  const right = await kept();
  const session = async () => right;
  assert.equal(
    await answerOf(context, { session, bridge: Promise.reject(new Error("No engine.")) }),
    "failed",
    "the engine did not load",
  );
  assert.equal(
    await answerOf(context, { session, packageBuild: () => Promise.reject(new Error("HTTP 503")) }),
    "failed",
    "the table did not load",
  );
  assert.equal(
    await answerOf(context, {
      session,
      packageBuild: async () => ({ ...RELEASE, module: BROKEN }),
    }),
    "failed",
    "the program threw",
  );
  assert.equal(await answerOf(context, { session: async () => null }), "failed", "no session");
  for (const entry of ["continue", "restart", "start"] as const)
    assert.equal(
      await answerOf(context, {
        entry,
        session: () => Promise.reject(new Error("The storage failed.")),
      }),
      "failed",
      `the read refused, ${entry}`,
    );
  // The engine's reply to the restore does not come: no answer, and the parent's deadline ends the room. Its connection
  // lost meanwhile: failed.
  const wire = replies();
  const bridge = await inProcessBackend({
    wrapPort: wire.wrapPort,
    packageBuild: async () => RELEASE,
  });
  const lose = inProcessLoss(bridge, BridgeLostError);
  const restored = wire.hold("restoreKept");
  const answers = opened(context, { session, bridge: Promise.resolve(bridge) });
  await restored;
  assert.deepEqual(answers, []);
  lose();
  await until(() => answers.length > 0, "the room answers the loss", "host");
  assert.deepEqual(answers, ["failed"]);
});
