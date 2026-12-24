import { createApp, h } from "vue";
import { playerBuildIdentity } from "../../build-identity.js";
import { openEngineWorker } from "../../engine-bridge/browser-client.js";
import { openRecoveryWorker } from "../../debug/recovery-worker/recovery-client.js";
import { openIndexedDbMediaRepository } from "../../media/indexeddb-media-repository.js";
import {
  browserScriptStorage,
  memoryKeptRoomStore,
  memoryKeptSessionStore,
  openIndexedDbKeptRoomStore,
  openIndexedDbKeptSessionStore,
} from "../../persistence/kept-sessions.js";
import { browserSavedData } from "../../persistence/saved-data.js";
import { PageRecorder } from "../../persistence/debug-recording/page-recorder.js";
import { browserRecordingEnvironment } from "../../persistence/debug-recording/recording-database.js";
import { MissingTease, prepareHostedScript, type ScriptHost } from "./hostedScript";
import { developmentPackageHost } from "./packageHost";
import { parentStores } from "./parentHost";
import { parentInput } from "./parentInput";
import PlayerApp from "./shell/PlayerApp.vue";
import { hostedRoom } from "./shell/hostedRoom";
import { browserStorage } from "./shell/usePlayerPreference";
import { usePlayerSession } from "./session/usePlayerSession";
import { offeredRelease } from "./session/persistence/useKeptSession";
import "./style.css";

const query = new URLSearchParams(window.location.search);
// Fixtures and labs live in a separate chunk: always on the development server, and in a build only after the
// explicit `?dev` opt-in. The default build plays `?package=<id>`, a package of the server's development package root,
// by the generated build the server makes of its files (#1695), so that the page compiles nothing; the development
// preview plays it the same way, with its development tools.
const developmentPreview = import.meta.env.DEV || query.has("dev");
const packageId = query.get("package");
const room = query.get("room") === "debug" ? "debug" : "normal";
// Read once the stores below opened, before the host loads (#6334).
let keptRelease: () => Promise<{ readonly release: string | null } | null> = () =>
  Promise.resolve(null);
const packageHost =
  packageId === null ? null : developmentPackageHost(packageId, () => keptRelease());
let host: ScriptHost =
  packageHost === null
    ? // An address that names no package opens none: the card says the Tease could not be found, with no reason.
      {
        storageScope: "no-package",
        resolveAsset: () => null,
        load: () => Promise.reject(new MissingTease("")),
      }
    : packageHost;
// Debug's recording of the sessions of this page's script (docs/DEBUGGER.md "Recording"), which hears each engine
// connection the page opens; the preview's development scenarios are not recorded.
const recorder = new PageRecorder(
  browserRecordingEnvironment(),
  host.storageScope,
  playerBuildIdentity,
);
// The engine's module Worker, started before the page's IndexedDB opens so that its fetch and start overlap them: the
// first backend of this page, given to whichever view it shows. A Worker that cannot start rejects it, possibly before
// the page is built; the page shows that failure once it is, so the rejection is observed here and not reported as
// unhandled.
const bridge = openEngineWorker(recorder.connection());
bridge.catch(() => {});
// Framed by its host's parent page, a package's Playroom keeps its session, saved values and photos in the parent's
// database (docs/DATA-AND-API.md "The parent's port"); one it cannot reach opens no Tease.
// A Clear's owed recordings are marked in their own databases, beside them (`owed-deletion.ts`).
const hosted =
  packageId === null
    ? null
    : await parentStores(host.storageScope, {
        mark: (clearId, savedRevision) => recorder.mark(clearId, savedRevision),
        settle: (clearIds, pending) => recorder.settleOwed(clearIds, pending),
      });
const parent = hosted instanceof Error ? null : hosted;
// A deletion a Clear still owes, as when the browser closed before it ended or a recording was held, runs at this open.
void parent?.resumeDeletion().catch(() => {});
if (hosted instanceof Error) {
  const reason = hosted;
  host = { ...host, load: () => Promise.reject(reason) };
} else if (hosted !== null && packageId !== null) {
  // The frame plays the build its parent bound or opens no Tease (the engine's host compares it before Start): an edit
  // of the package between the loads costs a reload, never a session the parent does not keep. It plays the package
  // itself, as its parent binds it.
  const own = developmentPackageHost(packageId, null);
  const { load, openRelease: _unbound, ...bound } = own;
  host = {
    ...bound,
    async load() {
      const loaded = await load();
      return "generated" in loaded
        ? { generated: { ...loaded.generated, build: hosted.build } }
        : loaded;
    },
  };
}
// The page's own stores, or the parent's: durable captured and chosen media, which stays session media when IndexedDB
// is unavailable, and kept sessions, which outlive a reload and a closed browser, or last as long as the page without it.
// A hosted frame's Debug room is its parent's, also where the parent could not be reached: the store of its own from
// before #6097 is opened only by a frame no parent hosts. The page's databases open together (#7694).
const [stores, debugRooms] = await Promise.all([
  parent === null ? ownStores() : ({ hosted: true, ...parent } as const),
  hosted === null
    ? openIndexedDbKeptRoomStore().catch(() => memoryKeptRoomStore())
    : memoryKeptRoomStore(),
]);
async function ownStores() {
  const [capturedMedia, keptSessions] = await Promise.all([
    openIndexedDbMediaRepository().catch(() => null),
    openIndexedDbKeptSessionStore().catch(() => memoryKeptSessionStore()),
  ]);
  return { hosted: false, capturedMedia, keptSessions } as const;
}
const capturedMediaRepository = stores.capturedMedia;
// A hosted Playroom takes input only on its parent's grant, from before its shell mounts.
const input = stores.hosted ? parentInput(stores.input) : undefined;
// For the styles alone (`index.html`, `style.css`).
if (stores.hosted)
  stores.room.onMagnified((magnified) =>
    document.documentElement.toggleAttribute("data-parent-magnified", magnified),
  );
// The direct page's script storage, with the session imports of its kept sessions.
const directStorage =
  stores.hosted || packageId === null
    ? null
    : browserScriptStorage(browserStorage(), host.storageScope, stores.keptSessions);
// The normal room's keep, which the preview's is too, as its Continue reads it: an import's stage the values selected
// while its finish is owed included (`offeredRelease`). The direct Debug room's names no release (#6334).
if (directStorage !== null && (room === "normal" || developmentPreview)) {
  const { sessionImports } = directStorage;
  keptRelease = async () =>
    offeredRelease(await sessionImports.observe(host.storageScope, "offer"));
}
const app = developmentPreview
  ? createApp((await import("./development/DevelopmentPreview.vue")).default, {
      bridge,
      capturedMediaRepository,
      keptSessions: stores.hosted ? memoryKeptSessionStore() : stores.keptSessions,
      packageHost: packageId === null ? null : host,
      recorder,
    })
  : // The session host lives in a component scope, so unmounting stops its media, clock and listeners.
    createApp({
      setup: () => {
        const player = usePlayerSession({
          bridge,
          // After a lost connection, the Playroom's own restart or the player's click opens a fresh engine Worker, which
          // the Playroom ends when it is done with it; the bridge's client ended the first one, from `openEngineWorker()`
          // above, at the loss.
          nextConnection: () => openEngineWorker(recorder.connection()),
          recorder,
          // Debug's recovery after a lost engine Worker reads the recording in a Worker of its own.
          recoveryWorker: openRecoveryWorker,
          resolveAsset: host.resolveAsset,
          // The release the host opened, which the page's keeps name; a hosted frame's parent keeps the frame's.
          ...(stores.hosted || packageHost === null ? {} : { release: packageHost.release }),
          // An image the script saves a reference to stays in this browser for later runs.
          capturedMedia: { repository: capturedMediaRepository },
          // Export and import of saved data cover every script this browser has played; a hosted Playroom's parent owns
          // them, with Clear.
          ...(stores.hosted
            ? {
                savedDataSettings: "parent" as const,
                openParentTransfer: stores.openTransfer,
                showParentTheme: stores.showTheme,
                toDebugRoom: stores.toDebugRoom,
                // Debug only where the parent's launch offers it.
                debug: stores.debug,
                ...(input === undefined ? {} : { parentInput: input }),
              }
            : {
                savedData: browserSavedData(
                  browserStorage(),
                  capturedMediaRepository,
                  stores.keptSessions,
                ),
              }),
          keptSessions: stores.keptSessions,
          debugRooms,
          // `room=debug` opens the script's debug room only where Debug is offered (DEBUGGER.md "Debug room").
          room,
          // Debug identifies the script by its storage scope across releases.
          debugPackage: { id: host.storageScope, version: null },
          // Outside the preview, the built Playroom grants itself the camera capability on a package address of the
          // development server, for playtests of Teases that take photos (#3038). Only a package has script storage.
          ...(packageId === null
            ? {}
            : {
                // Its whole-values replacements go through the session imports of the kept sessions; a hosted Playroom
                // makes none, as its parent owns them.
                ...(stores.hosted ? { scriptStorage: stores.scriptStorage } : directStorage!),
                capabilities: { camera: true },
              }),
        });
        const { failure, identity } = prepareHostedScript(player, host);
        const exit = stores.hosted ? hostedRoom(stores, player, failure) : null;
        return () =>
          h(PlayerApp, {
            player,
            failure: failure.value,
            title: identity.value.title ?? "",
            author: identity.value.author ?? "",
            packageName: host.name ?? "",
            exit,
          });
      },
    });
app.mount("#app");
