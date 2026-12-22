import { playerBuildIdentity } from "../build-identity.js";
import { PlayerBridge } from "../runtime/player-bridge.js";
import { BridgeStartupError, connectBridge, type ClientPort, type WireJournal } from "./client.js";

// The engine's module Worker in a browser (#2321): the Playroom's one production backend, which the page starts
// (`player/vue/src/main.ts`). Its Node counterpart for tests is `node-client.ts`.

/** The parts of a browser's dedicated Worker this client uses. */
interface EngineWorker {
  postMessage(message: unknown): void;
  addEventListener(
    type: "message" | "error" | "messageerror",
    listener: (event: { readonly data?: unknown; readonly message?: unknown }) => void,
  ): void;
  terminate(): void;
}

// The browser's `Worker`, typed by the parts this client uses, which is all a test's stand-in provides. Only the type is
// declared; the call below is the browser's own constructor, written in the literal form Vite bundles as a module Worker.
declare const Worker: new (url: URL, options: { readonly type: "module" }) => EngineWorker;

/**
 * Starts the engine's module Worker; resolves with its bridge once ready and of this build. One that cannot start
 * (script blocked or missing, a policy, no module Workers, an opaque origin) rejects with a `BridgeStartupError` with the
 * browser's message: thrown by `new Worker`, its `error` event before `ready`, or a `ready` of another build. After
 * `ready`, those events are the bridge's loss (`client.ts`). `journal` hears its wire for Debug's recording.
 */
export function openEngineWorker(journal?: WireJournal): Promise<PlayerBridge> {
  let worker: EngineWorker;
  try {
    worker = new Worker(new URL("./engine.worker.ts", import.meta.url), { type: "module" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return Promise.reject(new BridgeStartupError(`The engine Worker failed: ${message}`));
  }
  const port: ClientPort = {
    post: (message) => worker.postMessage(message),
    listen: (listener) => worker.addEventListener("message", (event) => listener(event.data)),
    onFailure: (listener) => {
      // An `error` event of a script that failed to load carries no message.
      worker.addEventListener("error", (event) =>
        listener(
          new Error(
            typeof event.message === "string" && event.message !== ""
              ? event.message
              : "its script could not be loaded or run",
          ),
        ),
      );
      worker.addEventListener("messageerror", () =>
        listener(new Error("it sent a message the page cannot receive")),
      );
    },
    terminate: () => worker.terminate(),
  };
  return connectBridge(port, playerBuildIdentity, journal).then(
    (client) => new PlayerBridge(client),
  );
}
